#!/usr/bin/env python3
"""End-to-end validation smoke test for HF-09 (Map #646).

Verifies:
1. Public/ungated HF repository metadata (`parth5012/vela-models`).
2. Live anonymous `manifest.json` (`v1.0.0`) fetch & fail-closed Pydantic schema check.
3. Live anonymous download + byte-size + magic-byte + SHA-256 verification of all
   hosted artifacts (`needle3.cact`, `SmolLM-135M-Instruct.Q4_K_M.gguf`).
4. Size budget compliance across live & full 8-model catalog (`<= 10 GiB` repo, `<= 3 GiB` file).
5. Gated/401 exclusion behavior (`LiquidAI/LFM-1.7B-GGUF`, `LiquidAI/LFM-D1-GGUF`).
6. Live FastAPI `TestClient` -> `ModelManifestService` -> HF `v1.0.0` round-trip.
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

REPO_ID = "parth5012/vela-models"
LIVE_MANIFEST_URL = f"https://huggingface.co/{REPO_ID}/resolve/v1.0.0/manifest.json"
EXCLUDED_REPOS = ("LiquidAI/LFM-1.7B-GGUF", "LiquidAI/LFM-D1-GGUF")
NEEDLE3_MAGIC = b"\x84\x2a\xe1\x05"


def _http_json(url: str, timeout: int = 15) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": "vela-hf09-smoke/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _download_and_verify(url: str, expected_size: int, expected_sha256: str, fmt: str) -> None:
    hasher = hashlib.sha256()
    total = 0
    header = b""
    for attempt in range(4):
        headers = {"User-Agent": "vela-hf09-smoke/1.0"}
        if total > 0:
            headers["Range"] = f"bytes={total}-"
        req = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=120) as resp:
                if total > 0 and resp.status == 200:
                    hasher = hashlib.sha256()
                    total = 0
                    header = b""
                elif resp.status not in (200, 206):
                    raise AssertionError(f"Expected HTTP 200/206 for {url}, got {resp.status}")
                while chunk := resp.read(1024 * 1024):
                    if len(header) < 16:
                        header += chunk[: 16 - len(header)]
                    hasher.update(chunk)
                    total += len(chunk)
        except (urllib.error.URLError, TimeoutError, OSError):
            if attempt == 3:
                raise
        if total >= expected_size:
            break

    digest = hasher.hexdigest()
    assert total == expected_size, f"Size mismatch for {url}: {total} != {expected_size}"
    assert digest == expected_sha256, f"SHA-256 mismatch for {url}: {digest} != {expected_sha256}"
    if fmt == "gguf":
        assert header.startswith(b"GGUF"), f"Bad GGUF magic header: {header[:4]!r}"
    elif fmt == "cact":
        assert header.startswith(NEEDLE3_MAGIC), f"Bad Needle-3 .cact header: {header[:4]!r}"


def _probe_http_status(url: str) -> int:
    req = urllib.request.Request(url, method="GET", headers={"User-Agent": "vela-hf09-smoke/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status
    except urllib.error.HTTPError as exc:
        return exc.code


def run_validation() -> dict:
    sys.path.insert(0, str(ROOT / "backend"))
    sys.path.insert(0, str(ROOT / "scripts"))
    import hf_model_pipeline as pipeline

    repo_meta = _http_json(f"https://huggingface.co/api/models/{REPO_ID}")
    assert repo_meta.get("private") is False, "HF repo must be public"
    assert repo_meta.get("gated") is False, "HF repo must be ungated"
    assert repo_meta.get("disabled") is False, "HF repo must not be disabled"

    manifest = _http_json(LIVE_MANIFEST_URL)
    pipeline.validate_manifest(manifest)
    assert manifest["tag"] == "v1.0.0", f"Expected manifest tag v1.0.0, got {manifest['tag']!r}"

    expected_rollout = {
        "needle3-20layer-cact": "needle3.cact",
        "smollm-135m-instruct-q4km": "SmolLM-135M-Instruct.Q4_K_M.gguf",
    }
    actual_rollout = {m["modelId"]: m["filename"] for m in manifest["models"]}
    for model_id, filename in expected_rollout.items():
        assert actual_rollout.get(model_id) == filename, (
            f"Manifest missing or mismatched rollout artifact {model_id}: "
            f"expected {filename!r}, got {actual_rollout.get(model_id)!r}"
        )

    verified_models = []
    live_total_bytes = 0
    for item in manifest["models"]:
        _download_and_verify(item["downloadUrl"], item["sizeBytes"], item["sha256"], item["format"])
        live_total_bytes += item["sizeBytes"]
        verified_models.append(
            {
                "modelId": item["modelId"],
                "downloadUrl": item["downloadUrl"],
                "filename": item["filename"],
                "format": item["format"],
                "sizeBytes": item["sizeBytes"],
                "sha256": item["sha256"],
            }
        )

    catalog = pipeline.load_catalog()
    catalog_total_bytes = sum(m["sizeBytes"] for m in catalog["models"])
    max_catalog_bytes = max(m["sizeBytes"] for m in catalog["models"])
    assert live_total_bytes <= pipeline.SOFT_REPO_CAP_BYTES
    assert catalog_total_bytes <= pipeline.SOFT_REPO_CAP_BYTES
    assert max_catalog_bytes <= pipeline.MAX_ARTIFACT_BYTES

    excluded_statuses = {
        repo: _probe_http_status(f"https://huggingface.co/api/models/{repo}")
        for repo in EXCLUDED_REPOS
    }
    for repo, code in excluded_statuses.items():
        assert code in (401, 403, 404), f"Expected gated/missing status for {repo}, got {code}"
        assert all(
            m.get("upstreamRepo") != repo and repo not in m.get("downloadUrl", "")
            for m in manifest["models"]
        ), f"Excluded repo {repo} leaked into live manifest"
        assert all(
            m.get("upstreamRepo") != repo and repo not in m.get("upstreamUrl", "")
            for m in catalog["models"]
        ), f"Excluded repo {repo} leaked into local catalog"

    # Exercise live backend ModelManifestService -> HF v1.0.0 -> FastAPI endpoints
    from fastapi.testclient import TestClient

    from utils import config, env_keys

    orig_db_url = config.get(env_keys.DATABASE_URL)
    orig_env = config.get(env_keys.VELA_HF_MODEL_MANIFEST_URL)
    orig_api_key = config.get(env_keys.VELA_API_KEY)
    orig_service = None
    main_mod = None
    try:
        if not orig_db_url:
            os.environ[env_keys.DATABASE_URL] = "sqlite:///:memory:"
        smoke_api_key = "vela-hf09-smoke-test-key"
        os.environ[env_keys.VELA_API_KEY] = smoke_api_key

        from agent import main as main_mod
        from utils.model_manifest import ModelManifestService

        orig_service = main_mod.model_manifest_service
        os.environ[env_keys.VELA_HF_MODEL_MANIFEST_URL] = LIVE_MANIFEST_URL
        main_mod.model_manifest_service = ModelManifestService()

        client = TestClient(main_mod.app)
        unauth = client.get("/api/models/manifest")
        assert unauth.status_code in (401, 403)

        auth_headers = {"Authorization": f"Bearer {smoke_api_key}"}
        resp = client.get("/api/models/manifest", headers=auth_headers)
        assert resp.status_code == 200, f"Backend manifest failed: {resp.status_code} {resp.text}"
        assert resp.headers.get("cache-control") == "max-age=300"
        assert resp.headers.get("etag") == f'"{manifest["tag"]}"'
        backend_models = resp.json()["models"]
        verified_tuples = [
            (m["modelId"], m["downloadUrl"], m["filename"], m["format"], m["sizeBytes"], m["sha256"])
            for m in verified_models
        ]
        backend_tuples = [
            (m["modelId"], m["downloadUrl"], m["filename"], m["format"], m["sizeBytes"], m["sha256"])
            for m in backend_models
        ]
        assert backend_tuples == verified_tuples, "Backend manifest metadata mismatch vs verified downloads"

        single = client.get("/api/config/on-device-model?model_id=smollm-135m-instruct-q4km", headers=auth_headers)
        assert single.status_code == 200
        single_json = single.json()
        expected_smol = next(m for m in verified_models if m["modelId"] == "smollm-135m-instruct-q4km")
        for field in ("modelId", "downloadUrl", "filename", "format", "sizeBytes", "sha256"):
            assert single_json[field] == expected_smol[field], f"Single-model {field} mismatch"
        assert single_json["minRamGb"] >= 6.0
        assert single_json["minStorageGb"] >= 3.0
    finally:
        if main_mod is not None and orig_service is not None:
            main_mod.model_manifest_service = orig_service
        if orig_api_key is None:
            os.environ.pop(env_keys.VELA_API_KEY, None)
        else:
            os.environ[env_keys.VELA_API_KEY] = orig_api_key
        if orig_env is None:
            os.environ.pop(env_keys.VELA_HF_MODEL_MANIFEST_URL, None)
        else:
            os.environ[env_keys.VELA_HF_MODEL_MANIFEST_URL] = orig_env
        if orig_db_url is None:
            os.environ.pop(env_keys.DATABASE_URL, None)
        else:
            os.environ[env_keys.DATABASE_URL] = orig_db_url

    return {
        "status": "ok",
        "repo": REPO_ID,
        "tag": manifest["tag"],
        "liveTotalBytes": live_total_bytes,
        "catalogTotalBytes": catalog_total_bytes,
        "maxCatalogBytes": max_catalog_bytes,
        "verifiedModels": verified_models,
        "excludedRepoStatuses": excluded_statuses,
    }


if __name__ == "__main__":
    summary = run_validation()
    print(json.dumps(summary, indent=2))
