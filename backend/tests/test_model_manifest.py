"""Contract tests for HF-06 backend model manifest endpoints and caching."""

from __future__ import annotations

import copy
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from agent import main
from utils.model_manifest import ModelManifestService

SAMPLE_REVISION = "c70fae661104bab151c0597919a3466cda01ceb8"

SAMPLE_MANIFEST = {
    "version": 1,
    "repo": "parth5012/vela-models",
    "tag": "v1.0.0",
    "generatedAt": "2026-12-04T16:36:29Z",
    "models": [
        {
            "modelId": "needle3-20layer-cact",
            "name": "Needle-3 (20-layer)",
            "description": "On-device device-automation model",
            "filename": "needle3.cact",
            "format": "cact",
            "quantization": None,
            "sizeBytes": 35335380,
            "sizeLabel": "~0.035 GB",
            "sha256": "c9d915eca282ed42d1a09b143b592adb4cc6744ffe2d294adf5cfc5548170c38",
            "contextSize": 8192,
            "minRamGb": 2,
            "minStorageGb": 0.5,
            "recommendedRamGb": 4,
            "license": "Apache-2.0",
            "attributionRequired": False,
            "attributionText": None,
            "upstreamRepo": "Cactus-Compute/needle3",
            "upstreamCommit": "c95d25b4efa1e9601e785d92438e4ade0dbddbf8",
            "upstreamUrl": "https://huggingface.co/Cactus-Compute/needle3/resolve/c95d25b4efa1e9601e785d92438e4ade0dbddbf8/needle3.cact",
            "revision": SAMPLE_REVISION,
            "downloadUrl": (
                f"https://huggingface.co/parth5012/vela-models/resolve/{SAMPLE_REVISION}"
                "/models/needle3-20layer-cact/needle3.cact"
            ),
            "legacyFallbackUrl": "https://huggingface.co/Cactus-Compute/needle3/resolve/main/needle3.cact",
            "deprecated": False,
            "deprecatedAt": None,
            "replacedBy": None,
        },
        {
            "modelId": "llama-3-2-1b-instruct-q4km",
            "name": "Llama 3.2 1B (GGUF)",
            "description": "Compact instruct model",
            "filename": "Llama-3.2-1B-Instruct-Q4_K_M.gguf",
            "format": "gguf",
            "quantization": "Q4_K_M",
            "sizeBytes": 807694464,
            "sizeLabel": "~0.81 GB",
            "sha256": "6f85a640a97cf2bf5b8e764087b1e83da0fdb51d7c9fab7d0fece9385611df83",
            "contextSize": 8192,
            "minRamGb": 4,
            "minStorageGb": 1.5,
            "recommendedRamGb": 6,
            "license": "llama3.2",
            "attributionRequired": True,
            "attributionText": "Built with Llama",
            "upstreamRepo": "bartowski/Llama-3.2-1B-Instruct-GGUF",
            "upstreamCommit": "067b946cf014b7c697f3654f621d577a3e3afd1c",
            "upstreamUrl": "https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF/resolve/067b946cf014b7c697f3654f621d577a3e3afd1c/Llama-3.2-1B-Instruct-Q4_K_M.gguf",
            "revision": SAMPLE_REVISION,
            "downloadUrl": (
                f"https://huggingface.co/parth5012/vela-models/resolve/{SAMPLE_REVISION}"
                "/models/llama-3-2-1b-instruct-q4km/Llama-3.2-1B-Instruct-Q4_K_M.gguf"
            ),
            "legacyFallbackUrl": "https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF/resolve/main/Llama-3.2-1B-Instruct-Q4_K_M.gguf",
            "deprecated": True,
            "deprecatedAt": "2026-12-01T00:00:00Z",
            "replacedBy": None,
        },
    ],
}

HEADERS = {"Authorization": "Bearer vela5012"}


@pytest.fixture
def client():
    return TestClient(main.app)


def test_manifest_endpoints_require_auth(client):
    resp = client.get("/api/models/manifest")
    assert resp.status_code in (401, 403)
    resp_alias = client.get("/api/config/models")
    assert resp_alias.status_code in (401, 403)


def test_manifest_endpoint_serves_validated_catalog_and_filters(client, monkeypatch):
    calls = 0

    async def fake_fetch(_url: str) -> dict:
        nonlocal calls
        calls += 1
        return copy.deepcopy(SAMPLE_MANIFEST)

    store: dict[str, str] = {}
    service = ModelManifestService(
        fetcher=fake_fetch,
        setting_getter=store.get,
        setting_setter=store.__setitem__,
    )
    monkeypatch.setattr(main, "model_manifest_service", service)

    resp = client.get("/api/models/manifest", headers=HEADERS)
    assert resp.status_code == 200
    assert resp.headers["cache-control"] == "max-age=300"
    assert resp.headers["etag"] == '"v1.0.0"'
    data = resp.json()
    assert data["tag"] == "v1.0.0"
    assert [m["modelId"] for m in data["models"]] == ["needle3-20layer-cact"]

    # Second hit within TTL uses L1 cache without refetching; include_deprecated=true exposes both
    resp_all = client.get("/api/config/models?include_deprecated=true&format=gguf", headers=HEADERS)
    assert resp_all.status_code == 200
    assert calls == 1
    assert [m["modelId"] for m in resp_all.json()["models"]] == ["llama-3-2-1b-instruct-q4km"]
    assert "hf_model_manifest_cache" in store


def test_single_model_config_endpoint_clamps_floors(client, monkeypatch):
    async def fake_fetch(_url: str) -> dict:
        return copy.deepcopy(SAMPLE_MANIFEST)

    service = ModelManifestService(fetcher=fake_fetch)
    monkeypatch.setattr(main, "model_manifest_service", service)

    resp = client.get("/api/config/on-device-model", headers=HEADERS)
    assert resp.status_code == 200
    payload = resp.json()
    assert payload["modelId"] == "needle3-20layer-cact"
    assert payload["minRamGb"] >= 6.0
    assert payload["minStorageGb"] >= 3.0
    assert payload["version"] == "v1.0.0"

    missing = client.get("/api/config/on-device-model?model_id=nonexistent", headers=HEADERS)
    assert missing.status_code == 404


def test_manifest_rejects_moving_main_url_and_falls_back_to_l2(client, monkeypatch):
    bad_manifest = copy.deepcopy(SAMPLE_MANIFEST)
    bad_manifest["models"][0]["downloadUrl"] = (
        "https://huggingface.co/parth5012/vela-models/resolve/main/models/needle3-20layer-cact/needle3.cact"
    )

    async def bad_fetch(_url: str) -> dict:
        return bad_manifest

    store = {"hf_model_manifest_cache": json.dumps(SAMPLE_MANIFEST)}
    service = ModelManifestService(
        fetcher=bad_fetch,
        setting_getter=store.get,
        setting_setter=store.__setitem__,
    )
    monkeypatch.setattr(main, "model_manifest_service", service)

    resp = client.get("/api/models/manifest", headers=HEADERS)
    assert resp.status_code == 200
    assert resp.json()["models"][0]["revision"] == SAMPLE_REVISION


def test_manifest_rejects_newline_tag_and_insecure_urls_and_retries_after_l2_fallback(client, monkeypatch):
    bad_tag_manifest = copy.deepcopy(SAMPLE_MANIFEST)
    bad_tag_manifest["tag"] = "v1.0.0\n"

    bad_fallback_manifest = copy.deepcopy(SAMPLE_MANIFEST)
    bad_fallback_manifest["models"][0]["legacyFallbackUrl"] = "http://insecure.example.com/a.cact"

    calls = 0

    async def recovering_fetch(_url: str) -> dict:
        nonlocal calls
        calls += 1
        if calls == 1:
            return bad_tag_manifest
        if calls == 2:
            return bad_fallback_manifest
        return copy.deepcopy(SAMPLE_MANIFEST)

    store = {"hf_model_manifest_cache": json.dumps(SAMPLE_MANIFEST)}
    service = ModelManifestService(
        fetcher=recovering_fetch,
        setting_getter=store.get,
        setting_setter=store.__setitem__,
    )
    monkeypatch.setattr(main, "model_manifest_service", service)

    # First two requests fail validation and serve L2 without pinning _cached_at as a fresh L1 hit.
    assert client.get("/api/models/manifest", headers=HEADERS).status_code == 200
    assert client.get("/api/models/manifest", headers=HEADERS).status_code == 200
    assert client.get("/api/models/manifest", headers=HEADERS).status_code == 200
    assert calls == 3


def test_manifest_returns_503_when_upstream_and_cache_fail(client, monkeypatch):
    async def failing_fetch(_url: str) -> dict:
        raise httpx.ConnectError("network down")

    service = ModelManifestService(fetcher=failing_fetch, setting_getter=lambda _k: None)
    monkeypatch.setattr(main, "model_manifest_service", service)

    resp = client.get("/api/models/manifest", headers=HEADERS)
    assert resp.status_code == 503
