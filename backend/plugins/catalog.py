"""Plugin catalog loading: bundled snapshot, optional pinned remote fetch and TTL cache."""

from __future__ import annotations

import hmac
import json
import re
import threading
import time
from collections.abc import Callable
from hashlib import sha256
from pathlib import Path
from typing import Any

from plugins.manifest import (
    BUNDLED_CATALOG_PATH,
    load_manifest,
)
from plugins.manifest import StarterPluginManifest as PluginManifest
from utils import config, env_keys
from utils.logger import StructuredLogger

DEFAULT_CACHE_TTL_SECONDS = 300
MIN_CACHE_TTL_SECONDS = 30
MAX_CACHE_TTL_SECONDS = 86400
FETCH_TIMEOUT_SECONDS = 10.0
_SHA256_RE = re.compile(r"^[a-f0-9]{64}\Z")

logger = StructuredLogger("plugins.catalog")


def manifest_to_dict(manifest: PluginManifest) -> dict[str, Any]:
    """Project one validated manifest into the public JSON shape."""
    return {
        "id": manifest.id,
        "name": manifest.name,
        "version": manifest.version,
        "starter_cards": [card.model_dump() for card in manifest.starter_cards],
    }


class Catalog:
    """Validated plugin manifests with id lookup and JSON projection."""

    def __init__(self, plugins: list[PluginManifest]) -> None:
        self.plugins = tuple(plugins)
        self.by_id = {plugin.id: plugin for plugin in self.plugins}
        self._dicts = tuple(manifest_to_dict(plugin) for plugin in self.plugins)

    def as_dicts(self) -> list[dict[str, Any]]:
        return [dict(item) for item in self._dicts]


def load_catalog(raw: Any) -> Catalog:
    """Validate a catalog payload (``{"plugins": [...]}`` or a bare list)."""
    entries = raw.get("plugins") if isinstance(raw, dict) else raw
    if not isinstance(entries, list):
        msg = "plugin catalog must be a list or an object with a 'plugins' list"
        raise TypeError(msg)
    manifests = [load_manifest(entry) for entry in entries]
    plugin_ids = [manifest.id for manifest in manifests]
    if len(plugin_ids) != len(set(plugin_ids)):
        msg = "plugin ids must be unique in the catalog"
        raise ValueError(msg)
    owners: dict[str, str] = {}
    for manifest in manifests:
        for card in manifest.starter_cards:
            if card.id in owners:
                msg = (
                    f"starter card id {card.id!r} is owned by both "
                    f"{owners[card.id]!r} and {manifest.id!r}"
                )
                raise ValueError(msg)
            owners[card.id] = manifest.id
    return Catalog(manifests)


def _read_ttl_seconds() -> int:
    raw = config.get(env_keys.VELA_PLUGIN_CATALOG_TTL_SECONDS)
    if not raw:
        return DEFAULT_CACHE_TTL_SECONDS
    try:
        parsed = int(raw)
    except ValueError:
        return DEFAULT_CACHE_TTL_SECONDS
    return max(MIN_CACHE_TTL_SECONDS, min(MAX_CACHE_TTL_SECONDS, parsed))


def _default_fetch_bytes(url: str) -> bytes:
    import httpx

    response = httpx.get(url, timeout=FETCH_TIMEOUT_SECONDS, follow_redirects=True)
    response.raise_for_status()
    return response.content


class CatalogService:
    """TTL-cached catalog: remote pinned catalog first, bundled snapshot as fallback."""

    def __init__(
        self,
        fetcher: Callable[[str], bytes] | None = None,
        bundled_path: Path | None = None,
    ) -> None:
        self._fetcher = fetcher or _default_fetch_bytes
        self._bundled_path = bundled_path or BUNDLED_CATALOG_PATH
        self._catalog: Catalog | None = None
        self._cached_at = float("-inf")
        self._lock = threading.Lock()

    def clear_memory_cache(self) -> None:
        with self._lock:
            self._catalog = None
            self._cached_at = float("-inf")

    def _load_bundled(self) -> Catalog:
        raw = json.loads(self._bundled_path.read_text(encoding="utf-8"))
        return load_catalog(raw)

    def _load_remote(self) -> Catalog | None:
        url = config.get(env_keys.VELA_PLUGIN_CATALOG_URL)
        pin = config.get(env_keys.VELA_PLUGIN_CATALOG_SHA256)
        if not url or not url.startswith("https://") or not pin or not _SHA256_RE.match(pin):
            return None
        # Deferred: httpx must be bound before try so the except tuple below
        # can evaluate httpx.HTTPError/InvalidURL on any fetcher failure,
        # including an injected fetcher that raises them directly.
        import httpx

        try:
            payload = self._fetcher(url)
            if not hmac.compare_digest(sha256(payload).hexdigest(), pin):
                msg = "plugin catalog sha256 does not match the pinned digest"
                raise ValueError(msg)
            return load_catalog(json.loads(payload))
        except (httpx.HTTPError, httpx.InvalidURL, OSError, TypeError, ValueError) as exc:
            logger.warning(
                "Remote plugin catalog unavailable; using cached or bundled catalog",
                url=url,
                error=str(exc),
            )
            return None

    def get_catalog(self) -> Catalog:
        now = time.monotonic()
        ttl = _read_ttl_seconds()
        if self._catalog is not None and (now - self._cached_at) < ttl:
            return self._catalog
        with self._lock:
            now = time.monotonic()
            if self._catalog is not None and (now - self._cached_at) < ttl:
                return self._catalog
            remote = self._load_remote()
            self._catalog = remote or self._catalog or self._load_bundled()
            self._cached_at = time.monotonic()
            return self._catalog

    def get_plugin(self, plugin_id: str) -> PluginManifest | None:
        return self.get_catalog().by_id.get(plugin_id)


_catalog_service: CatalogService | None = None
_catalog_service_lock = threading.Lock()


def get_catalog_service() -> CatalogService:
    global _catalog_service
    with _catalog_service_lock:
        if _catalog_service is None:
            _catalog_service = CatalogService()
        return _catalog_service


def get_plugin(plugin_id: str) -> PluginManifest | None:
    return get_catalog_service().get_plugin(plugin_id)
