"""Validated HuggingFace model manifest service for Vela backend (HF-06).

Fetches, validates (fail-closed via Pydantic), and caches `manifest.json` from
`parth5012/vela-models` with L1 in-memory TTL caching (single-flight asyncio lock)
and L2 `system_settings` last-known-good persistence.
"""

from __future__ import annotations

import asyncio
import json
import re
import time
from collections.abc import Awaitable, Callable
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from utils import config, env_keys
from utils.logger import StructuredLogger

DEFAULT_HF_MANIFEST_URL = "https://huggingface.co/parth5012/vela-models/resolve/main/manifest.json"
DEFAULT_CACHE_TTL_SECONDS = 300
MIN_CACHE_TTL_SECONDS = 30
MAX_CACHE_TTL_SECONDS = 86400
SYSTEM_SETTING_KEY = "hf_model_manifest_cache"

EXPECTED_REPO = "parth5012/vela-models"
MAX_ARTIFACT_BYTES = 3 * 1024 * 1024 * 1024  # 3 GiB
MIN_REMOTE_GATE_RAM_GB = 6.0
MIN_REMOTE_GATE_STORAGE_GB = 3.0

_MODEL_ID_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*\Z")
_SHA256_RE = re.compile(r"^[a-f0-9]{64}\Z")
_COMMIT_SHA_RE = re.compile(r"^[a-f0-9]{40}\Z")
_SEMVER_TAG_RE = re.compile(r"^v\d+\.\d+\.\d+\Z")

_FORMAT_EXTENSIONS = {
    "gguf": ".gguf",
    "cact": ".cact",
    "litertlm": ".litertlm",
    "task": ".task",
}

logger = StructuredLogger("ModelManifest")


class ModelManifestUnavailableError(RuntimeError):
    """Raised when no valid manifest can be fetched or recovered from cache."""


class ModelManifestEntry(BaseModel):
    """Validated single-model entry from `parth5012/vela-models` manifest.json."""

    model_config = ConfigDict(extra="ignore")

    modelId: str = Field(..., min_length=1, max_length=64)
    name: str = Field(..., min_length=1)
    description: str = Field(..., min_length=1)
    filename: str = Field(..., min_length=1)
    format: Literal["gguf", "cact", "litertlm", "task"]
    quantization: Optional[str] = None
    sizeBytes: int = Field(..., gt=0, le=MAX_ARTIFACT_BYTES)
    sizeLabel: str = Field(..., min_length=1)
    sha256: str
    contextSize: Optional[int] = Field(default=None, gt=0)
    minRamGb: float = Field(..., gt=0)
    minStorageGb: float = Field(..., gt=0)
    recommendedRamGb: float = Field(..., gt=0)
    license: str = Field(..., min_length=1)
    attributionRequired: bool = False
    attributionText: Optional[str] = None
    upstreamRepo: str = Field(..., min_length=1)
    upstreamCommit: str
    upstreamUrl: str
    revision: str
    downloadUrl: str
    legacyFallbackUrl: Optional[str] = None
    deprecated: bool = False
    deprecatedAt: Optional[str] = None
    replacedBy: Optional[str] = None

    @model_validator(mode="after")
    def _validate_invariants(self) -> ModelManifestEntry:
        if not _MODEL_ID_RE.match(self.modelId):
            raise ValueError(f"Invalid modelId slug: {self.modelId!r}")
        if "/" in self.filename or "\\" in self.filename or ".." in self.filename:
            raise ValueError(f"filename must be a plain basename: {self.filename!r}")
        expected_ext = _FORMAT_EXTENSIONS[self.format]
        if not self.filename.lower().endswith(expected_ext):
            raise ValueError(f"filename {self.filename!r} does not match format {self.format!r}")
        if not _SHA256_RE.match(self.sha256):
            raise ValueError(f"Invalid sha256 digest: {self.sha256!r}")
        if not _COMMIT_SHA_RE.match(self.upstreamCommit):
            raise ValueError(f"Invalid upstreamCommit SHA: {self.upstreamCommit!r}")
        if not (_COMMIT_SHA_RE.match(self.revision) or _SEMVER_TAG_RE.match(self.revision)):
            raise ValueError(f"Invalid pinned revision: {self.revision!r}")
        expected_url = (
            f"https://huggingface.co/{EXPECTED_REPO}/resolve/"
            f"{self.revision}/models/{self.modelId}/{self.filename}"
        )
        if "/resolve/main/" in self.downloadUrl or ".." in self.downloadUrl or self.downloadUrl != expected_url:
            raise ValueError(f"downloadUrl must be pinned to {expected_url!r}, got {self.downloadUrl!r}")
        if (
            not self.upstreamUrl.startswith("https://huggingface.co/")
            or ".." in self.upstreamUrl
        ):
            raise ValueError(f"Invalid upstreamUrl: {self.upstreamUrl!r}")
        if self.legacyFallbackUrl is not None and (
            not self.legacyFallbackUrl.startswith("https://")
            or ".." in self.legacyFallbackUrl
        ):
            raise ValueError(f"Invalid legacyFallbackUrl: {self.legacyFallbackUrl!r}")
        if self.attributionRequired and not (self.attributionText or "").strip():
            raise ValueError("attributionText must be non-empty when attributionRequired is True")
        return self


class ModelManifest(BaseModel):
    """Validated root schema v1 for `parth5012/vela-models/manifest.json`."""

    model_config = ConfigDict(extra="ignore")

    version: Literal[1]
    repo: Literal["parth5012/vela-models"]
    tag: str
    generatedAt: str = Field(..., min_length=1)
    models: list[ModelManifestEntry] = Field(..., min_length=1)

    @model_validator(mode="after")
    def _validate_unique_models(self) -> ModelManifest:
        if not _SEMVER_TAG_RE.match(self.tag):
            raise ValueError(f"Invalid semver tag: {self.tag!r}")
        seen_ids: set[str] = set()
        seen_names: set[str] = set()
        for entry in self.models:
            if entry.modelId in seen_ids:
                raise ValueError(f"Duplicate modelId in manifest: {entry.modelId}")
            if entry.name in seen_names:
                raise ValueError(f"Duplicate model name in manifest: {entry.name}")
            seen_ids.add(entry.modelId)
            seen_names.add(entry.name)
        return self


async def _default_fetch_json(url: str) -> dict:
    import httpx

    async with httpx.AsyncClient(timeout=10.0, follow_redirects=True) as client:
        response = await client.get(
            url,
            headers={"Accept": "application/json", "User-Agent": "vela-backend/1.0"},
        )
        response.raise_for_status()
        payload = response.json()
        if not isinstance(payload, dict):
            raise ValueError("Manifest JSON root must be an object")
        return payload


def _read_ttl_seconds() -> int:
    raw = config.get(env_keys.VELA_HF_MODEL_CACHE_TTL_SECONDS)
    if not raw:
        return DEFAULT_CACHE_TTL_SECONDS
    try:
        parsed = int(raw)
    except ValueError:
        return DEFAULT_CACHE_TTL_SECONDS
    return max(MIN_CACHE_TTL_SECONDS, min(MAX_CACHE_TTL_SECONDS, parsed))


class ModelManifestService:
    """Single-flight L1 + L2 cached loader for the HF model manifest."""

    def __init__(
        self,
        fetcher: Callable[[str], Awaitable[dict]] | None = None,
        setting_getter: Callable[[str], Optional[str]] | None = None,
        setting_setter: Callable[[str, str], object] | None = None,
    ) -> None:
        self._fetcher = fetcher or _default_fetch_json
        self._setting_getter = setting_getter
        self._setting_setter = setting_setter
        self._cached_manifest: ModelManifest | None = None
        self._cached_at: float = float("-inf")
        self._lock: asyncio.Lock | None = None
        self._lock_loop: asyncio.AbstractEventLoop | None = None

    def _get_lock(self) -> asyncio.Lock:
        loop = asyncio.get_running_loop()
        if self._lock is None or self._lock_loop is not loop:
            self._lock = asyncio.Lock()
            self._lock_loop = loop
        return self._lock

    def clear_memory_cache(self) -> None:
        """Reset L1 cache (primarily for deterministic testing)."""
        self._cached_manifest = None
        self._cached_at = float("-inf")

    async def _load_l2_cache(self) -> ModelManifest | None:
        if self._setting_getter is None:
            return None
        try:
            raw = await asyncio.to_thread(self._setting_getter, SYSTEM_SETTING_KEY)
        except (OSError, RuntimeError, ValueError) as exc:
            logger.warning("Failed reading L2 model manifest cache", error=str(exc))
            return None
        if not raw:
            return None
        try:
            return ModelManifest.model_validate_json(raw)
        except (ValidationError, ValueError) as exc:
            logger.warning("Ignoring corrupt L2 model manifest cache", error=str(exc))
            return None

    async def _save_l2_cache(self, manifest: ModelManifest) -> None:
        if self._setting_setter is None:
            return
        try:
            await asyncio.to_thread(self._setting_setter, SYSTEM_SETTING_KEY, manifest.model_dump_json())
        except (OSError, RuntimeError, ValueError) as exc:
            logger.warning("Failed persisting L2 model manifest cache", error=str(exc))

    async def get_manifest(self, force_refresh: bool = False) -> ModelManifest:
        """Return validated manifest from L1 cache, live HF fetch, or L1/L2 fallback."""
        now = time.monotonic()
        ttl = _read_ttl_seconds()
        if not force_refresh and self._cached_manifest is not None and (now - self._cached_at) < ttl:
            return self._cached_manifest

        async with self._get_lock():
            now = time.monotonic()
            if not force_refresh and self._cached_manifest is not None and (now - self._cached_at) < ttl:
                return self._cached_manifest

            manifest_url = config.get(env_keys.VELA_HF_MODEL_MANIFEST_URL, DEFAULT_HF_MANIFEST_URL) or DEFAULT_HF_MANIFEST_URL
            # Deferred to first manifest fetch; bound before try so the
            # except httpx.HTTPError clause evaluates the real type even
            # when an injected fetcher raises it directly. Cache hits
            # above return without loading httpx.
            import httpx

            try:
                raw_payload = await self._fetcher(manifest_url)
                manifest = ModelManifest.model_validate(raw_payload)
                self._cached_manifest = manifest
                self._cached_at = time.monotonic()
                await self._save_l2_cache(manifest)
                return manifest
            except (httpx.HTTPError, ValidationError, ValueError, TypeError, json.JSONDecodeError) as exc:
                logger.warning(
                    "HF model manifest fetch/validation failed; checking last-known-good cache",
                    manifest_url=manifest_url,
                    error=str(exc),
                )
                if self._cached_manifest is not None:
                    return self._cached_manifest
                l2 = await self._load_l2_cache()
                if l2 is not None:
                    self._cached_manifest = l2
                    self._cached_at = float("-inf")
                    return l2
                raise ModelManifestUnavailableError(
                    "Model manifest unavailable and no valid cached manifest exists"
                ) from exc


def filter_manifest(
    manifest: ModelManifest,
    include_deprecated: bool = False,
    model_format: Optional[str] = None,
) -> dict:
    """Project manifest JSON filtered by deprecation and optional format."""
    models = [
        m.model_dump()
        for m in manifest.models
        if (include_deprecated or not m.deprecated) and (model_format is None or m.format == model_format)
    ]
    return {
        "version": manifest.version,
        "repo": manifest.repo,
        "tag": manifest.tag,
        "generatedAt": manifest.generatedAt,
        "models": models,
    }


def project_single_model_config(manifest: ModelManifest, model_id: Optional[str] = None) -> dict | None:
    """Project one manifest entry into `ModelArtifactConfig` shape for `/api/config/on-device-model`."""
    target: ModelManifestEntry | None = None
    if model_id:
        target = next((m for m in manifest.models if m.modelId == model_id), None)
    else:
        target = next((m for m in manifest.models if not m.deprecated), manifest.models[0])

    if target is None:
        return None

    return {
        "modelId": target.modelId,
        "name": target.name,
        "downloadUrl": target.downloadUrl,
        "filename": target.filename,
        "format": target.format,
        "sizeBytes": target.sizeBytes,
        "sha256": target.sha256,
        "minRamGb": max(target.minRamGb, MIN_REMOTE_GATE_RAM_GB),
        "minStorageGb": max(target.minStorageGb, MIN_REMOTE_GATE_STORAGE_GB),
        "version": manifest.tag,
        "attributionRequired": target.attributionRequired,
        "attributionText": target.attributionText,
        "legacyFallbackUrl": target.legacyFallbackUrl,
    }
