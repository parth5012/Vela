"""Regression tests for deferred httpx import (W15-4).

Cold importing ``agent.main`` must not load httpx (which pulls
``httpx._main`` -> rich/click/pygments). The import cost lands on the
first OAuth/catalog/store/manifest/render/bootstrap network use, and
every ``except httpx.*`` clause on those paths must still evaluate the
real httpx exception types.
"""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

BACKEND_DIR = Path(__file__).resolve().parents[1]


def test_cold_import_agent_main_leaves_httpx_unloaded(tmp_path):
    """Cold importing agent.main must keep httpx/rich/click/pygments unloaded."""
    db_file = tmp_path / "cold_import_httpx.db"
    env = os.environ.copy()
    env.update(
        {
            "DATABASE_URL": f"sqlite:///{db_file}",
            "VELA_API_KEY": "test-api-key",
            "GOOGLE_API_KEY": "",
            "JWT_SECRET": "test-jwt-secret",
            "PYTHONPATH": str(BACKEND_DIR),
        }
    )
    script = (
        "import json, sys; "
        "import agent.main; "
        "mods = ('httpx', 'rich', 'click', 'pygments'); "
        "print(json.dumps({m: (m in sys.modules) for m in mods}))"
    )
    proc = subprocess.run(
        [sys.executable, "-c", script],
        cwd=str(tmp_path),
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    loaded = json.loads(proc.stdout.strip().splitlines()[-1])
    assert all(not is_loaded for is_loaded in loaded.values()), f"Unexpected eager imports: {loaded}"


def test_bootstrap_try_delete_plaintext_catches_lazy_httpx_error():
    """_try_delete_plaintext still catches a real httpx.HTTPError raised by the client."""
    import httpx

    from admin.bootstrap import _try_delete_plaintext

    def _boom(_key: str) -> None:
        msg = "network down"
        raise httpx.ConnectError(msg)

    fake_client = SimpleNamespace(delete_env_var=_boom)
    assert _try_delete_plaintext(fake_client, ignore_not_found=False, warning_message="test") is False


def test_catalog_load_remote_catches_lazy_httpx_invalid_url(monkeypatch):
    """CatalogService._load_remote still catches httpx.InvalidURL from an injected fetcher."""
    import httpx

    from plugins.catalog import CatalogService
    from plugins.manifest import BUNDLED_CATALOG_PATH
    from utils import env_keys

    def _invalid_url(_url: str) -> bytes:
        msg = "invalid url"
        raise httpx.InvalidURL(msg)

    monkeypatch.setenv(env_keys.VELA_PLUGIN_CATALOG_URL, "https://catalog.example.test/plugins.json")
    monkeypatch.setenv(env_keys.VELA_PLUGIN_CATALOG_SHA256, "ab" * 32)
    service = CatalogService(fetcher=_invalid_url, bundled_path=BUNDLED_CATALOG_PATH)

    assert service.get_catalog().plugins


def test_model_manifest_get_manifest_catches_lazy_httpx_error():
    """ModelManifestService.get_manifest still catches httpx.HTTPError from the fetcher."""
    import httpx

    from utils.model_manifest import ModelManifestService, ModelManifestUnavailableError

    async def _failing_fetch(_url: str) -> dict:
        msg = "network down"
        raise httpx.ConnectError(msg)

    service = ModelManifestService(fetcher=_failing_fetch, setting_getter=lambda _k: None)
    with pytest.raises(ModelManifestUnavailableError):
        asyncio.run(service.get_manifest())


def test_store_single_hop_get_catches_lazy_httpx_error():
    """PluginStoreClient._single_hop_get still converts httpx.HTTPError to PluginStoreUnavailableError."""
    import httpx

    from plugins.store import PluginStoreClient, PluginStoreUnavailableError

    def _stream(*_args, **_kwargs):
        msg = "network down"
        raise httpx.ConnectError(msg)

    fake_client = SimpleNamespace(stream=_stream)
    client = PluginStoreClient(store_url="https://store.example.test/catalog.json", public_key_b64="x")
    with pytest.raises(PluginStoreUnavailableError):
        client._single_hop_get(fake_client, "https://store.example.test/catalog.json")


def test_render_api_request_catches_lazy_httpx_error(monkeypatch):
    """RenderAPIClient._request resolves httpx lazily and wraps transport errors."""
    import httpx

    from admin.render_api import RenderAPIClient, RenderAPIError

    monkeypatch.setenv("RENDER_SERVICE_ID", "svc-123")
    client = RenderAPIClient(api_key="rnd-test", service_id="svc-123", base_url="https://api.example.test/v1")
    msg = "network down"
    with patch("httpx.Client", side_effect=httpx.ConnectError(msg)):
        with pytest.raises(RenderAPIError):
            client._request("GET", "/services/svc-123/env-vars")


def test_catalog_default_fetch_bytes_resolves_lazy_httpx():
    """_default_fetch_bytes still calls httpx.get via the lazily imported module."""
    from plugins.catalog import _default_fetch_bytes

    mock_response = MagicMock()
    mock_response.content = b"payload"
    with patch("httpx.get", return_value=mock_response) as mock_get:
        assert _default_fetch_bytes("https://catalog.example.test/plugins.json") == b"payload"
    mock_get.assert_called_once_with(
        "https://catalog.example.test/plugins.json", timeout=10.0, follow_redirects=True
    )
