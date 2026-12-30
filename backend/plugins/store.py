"""Signed plugin store client with Ed25519 and SHA-256 verification."""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
from typing import TYPE_CHECKING
from urllib.parse import urljoin, urlparse

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from pydantic import ValidationError

from plugins.manifest import CatalogEntry, PluginManifest, SignedPluginCatalog
from plugins.registry import validate_plugin_manifest
from utils import config, env_keys

if TYPE_CHECKING:
    import httpx

MAX_FETCH_BYTES = 2 * 1024 * 1024


class PluginVerificationError(ValueError):
    """Raised when catalog signature, manifest checksum, or schema verification fails."""


class PluginStoreUnavailableError(RuntimeError):
    """Raised when the configured plugin store cannot be reached or returns HTTP errors."""


def canonical_catalog_bytes(catalog_payload: dict) -> bytes:
    """Encode catalog payload (excluding signature) deterministically for signing."""
    unsigned = {key: value for key, value in catalog_payload.items() if key != "signature"}
    return json.dumps(unsigned, sort_keys=True, separators=(",", ":")).encode("utf-8")


def _load_public_key(public_key_b64: str) -> Ed25519PublicKey:
    if not public_key_b64 or not public_key_b64.strip():
        msg = "PLUGIN_STORE_PUBLIC_KEY is required to verify remote plugin catalog"
        raise PluginVerificationError(msg)
    try:
        raw_key = base64.b64decode(public_key_b64.strip(), validate=True)
        return Ed25519PublicKey.from_public_bytes(raw_key)
    except (binascii.Error, ValueError) as exc:
        msg = "Invalid PLUGIN_STORE_PUBLIC_KEY encoding"
        raise PluginVerificationError(msg) from exc


def _verify_catalog_signature(raw_catalog: dict, public_key_b64: str) -> SignedPluginCatalog:
    try:
        catalog = SignedPluginCatalog.model_validate(raw_catalog)
    except ValidationError as exc:
        msg = f"Invalid signed catalog schema: {exc}"
        raise PluginVerificationError(msg) from exc

    public_key = _load_public_key(public_key_b64)
    try:
        sig_bytes = base64.b64decode(catalog.signature, validate=True)
        public_key.verify(sig_bytes, canonical_catalog_bytes(raw_catalog))
    except (binascii.Error, InvalidSignature, ValueError) as exc:
        msg = "Plugin catalog Ed25519 signature verification failed"
        raise PluginVerificationError(msg) from exc
    return catalog


def _parse_and_verify_manifest(entry: CatalogEntry, raw_bytes: bytes) -> PluginManifest:
    digest = hashlib.sha256(raw_bytes).hexdigest()
    if digest != entry.sha256.lower():
        msg = f"Manifest checksum mismatch for '{entry.id}@{entry.version}'"
        raise PluginVerificationError(msg)
    try:
        payload = json.loads(raw_bytes.decode("utf-8"))
        manifest = validate_plugin_manifest(payload)
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
        msg = f"Invalid manifest payload for '{entry.id}@{entry.version}': {exc}"
        raise PluginVerificationError(msg) from exc
    if manifest.id != entry.id or manifest.version != entry.version:
        msg = f"Manifest identity '{manifest.id}@{manifest.version}' does not match catalog entry"
        raise PluginVerificationError(msg)
    return manifest


class PluginStoreClient:
    """Fetches and verifies signed plugin catalogs from PLUGIN_STORE_URL."""

    def __init__(
        self,
        store_url: str | None = None,
        public_key_b64: str | None = None,
        cache_ttl_seconds: int | None = None,
        timeout_seconds: float = 10.0,
    ) -> None:
        self._store_url = store_url
        self._public_key_b64 = public_key_b64
        self._cache_ttl_seconds = cache_ttl_seconds
        self._timeout_seconds = timeout_seconds

    @property
    def store_url(self) -> str:
        if self._store_url is not None:
            return self._store_url.strip()
        return (config.get(env_keys.PLUGIN_STORE_URL, "") or "").strip()

    @property
    def public_key_b64(self) -> str:
        if self._public_key_b64 is not None:
            return self._public_key_b64.strip()
        return (config.get(env_keys.PLUGIN_STORE_PUBLIC_KEY, "") or "").strip()

    @property
    def cache_ttl_seconds(self) -> int:
        if self._cache_ttl_seconds is not None:
            return max(1, self._cache_ttl_seconds)
        raw = config.get(env_keys.PLUGIN_STORE_CACHE_TTL_SECONDS, "300") or "300"
        try:
            return max(1, int(raw))
        except ValueError:
            return 300

    def _assert_same_origin(self, store_origin, candidate_url: str) -> None:
        try:
            target_origin = urlparse(candidate_url)
        except ValueError as exc:
            msg = f"Malformed plugin store URL '{candidate_url}': {exc}"
            raise PluginVerificationError(msg) from exc
        if (
            target_origin.scheme != store_origin.scheme
            or target_origin.netloc != store_origin.netloc
        ):
            msg = f"Redirect or manifest URL '{candidate_url}' must share origin with store"
            raise PluginVerificationError(msg)

    def _read_limited_bytes(self, response: httpx.Response, current_url: str) -> bytes:
        content_length = response.headers.get("content-length")
        if content_length is not None:
            try:
                declared = int(content_length)
            except ValueError:
                declared = 0
            if declared > MAX_FETCH_BYTES:
                msg = f"Plugin store response for {current_url} exceeds {MAX_FETCH_BYTES} bytes"
                raise PluginVerificationError(msg)
        chunks = bytearray()
        for chunk in response.iter_bytes():
            chunks.extend(chunk)
            if len(chunks) > MAX_FETCH_BYTES:
                msg = f"Plugin store response for {current_url} exceeds {MAX_FETCH_BYTES} bytes"
                raise PluginVerificationError(msg)
        return bytes(chunks)

    def _single_hop_get(self, client: httpx.Client, current_url: str) -> tuple[str | None, bytes | None]:
        # Deferred to first store fetch; bound before try so both except
        # httpx.HTTPError clauses below evaluate the real exception type.
        import httpx

        try:
            with client.stream("GET", current_url) as response:
                if response.is_redirect:
                    location = response.headers.get("location")
                    if not location:
                        msg = f"Redirect missing Location header for {current_url}"
                        raise PluginStoreUnavailableError(msg)
                    return location, None
                try:
                    response.raise_for_status()
                except httpx.HTTPError as exc:
                    msg = f"Plugin store request failed for {current_url}: {exc}"
                    raise PluginStoreUnavailableError(msg) from exc
                return None, self._read_limited_bytes(response, current_url)
        except httpx.HTTPError as exc:
            msg = f"Plugin store request failed for {current_url}: {exc}"
            raise PluginStoreUnavailableError(msg) from exc

    def _fetch_bytes(self, client: httpx.Client, url: str, store_origin) -> bytes:
        current_url = url
        for _ in range(6):
            self._assert_same_origin(store_origin, current_url)
            location, body = self._single_hop_get(client, current_url)
            if location is not None:
                try:
                    current_url = urljoin(current_url, location)
                except ValueError as exc:
                    msg = f"Malformed redirect URL '{location}': {exc}"
                    raise PluginVerificationError(msg) from exc
                continue
            return body if body is not None else b""
        msg = f"Too many redirects fetching plugin store URL {url}"
        raise PluginStoreUnavailableError(msg)

    def fetch_remote_catalog(self) -> list[PluginManifest]:
        """Fetch, signature-check, checksum-check, and validate remote manifests."""
        url = self.store_url
        if not url:
            msg = "PLUGIN_STORE_URL is not configured"
            raise PluginStoreUnavailableError(msg)
        try:
            store_origin = urlparse(url)
        except ValueError as exc:
            msg = f"Malformed PLUGIN_STORE_URL '{url}': {exc}"
            raise PluginVerificationError(msg) from exc

        import httpx

        with httpx.Client(timeout=self._timeout_seconds, follow_redirects=False) as http_client:
            catalog_bytes = self._fetch_bytes(http_client, url, store_origin)
            try:
                raw_catalog = json.loads(catalog_bytes.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                msg = f"Plugin catalog is not valid JSON: {exc}"
                raise PluginVerificationError(msg) from exc

            if not isinstance(raw_catalog, dict):
                msg = "Plugin catalog payload must be a JSON object"
                raise PluginVerificationError(msg)

            catalog = _verify_catalog_signature(raw_catalog, self.public_key_b64)
            manifests: list[PluginManifest] = []
            for entry in catalog.plugins:
                try:
                    manifest_url = urljoin(url, entry.manifest_url)
                except ValueError as exc:
                    msg = f"Malformed manifest URL '{entry.manifest_url}': {exc}"
                    raise PluginVerificationError(msg) from exc
                manifest_bytes = self._fetch_bytes(http_client, manifest_url, store_origin)
                manifests.append(_parse_and_verify_manifest(entry, manifest_bytes))
            return manifests
