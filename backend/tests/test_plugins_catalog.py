"""Catalog service behavior: validation, pinning and bundled fallback."""

from __future__ import annotations

import json
from hashlib import sha256
from pathlib import Path

import pytest

from plugins.catalog import CatalogService, load_catalog
from plugins.manifest import BUNDLED_CATALOG_PATH
from utils import env_keys

REMOTE_URL = "https://catalog.example.test/plugins.json"
VALID_PIN = "ab" * 32


def _catalog_payload(plugin_id: str = "remote-plugin") -> bytes:
    return json.dumps(
        [
            {
                "id": plugin_id,
                "name": "Remote Plugin",
                "version": "2.0.0",
                "starter_cards": [
                    {"id": "remote-card", "label": "Remote", "text": "Remote card", "agent": "analyst"}
                ],
            }
        ]
    ).encode()


def _manifest(plugin_id: str, card_ids: list[str]) -> dict:
    return {
        "id": plugin_id,
        "name": plugin_id,
        "version": "1.0.0",
        "starter_cards": [
            {"id": card_id, "label": card_id, "text": card_id, "agent": "analyst"}
            for card_id in card_ids
        ],
    }


def _service(monkeypatch, fetcher) -> CatalogService:
    monkeypatch.setenv(env_keys.VELA_PLUGIN_CATALOG_URL, REMOTE_URL)
    monkeypatch.setenv(env_keys.VELA_PLUGIN_CATALOG_SHA256, VALID_PIN)
    return CatalogService(fetcher=fetcher, bundled_path=BUNDLED_CATALOG_PATH)


def _bundled_ids() -> set[str]:
    return set(load_catalog(json.loads(Path(BUNDLED_CATALOG_PATH).read_text(encoding="utf-8"))).by_id)


def test_load_catalog_rejects_duplicate_plugin_ids():
    with pytest.raises(ValueError):
        load_catalog([_manifest("same", ["card-a"]), _manifest("same", ["card-b"])])


def test_load_catalog_rejects_card_id_shared_across_plugins():
    with pytest.raises(ValueError):
        load_catalog([_manifest("plugin-a", ["shared"]), _manifest("plugin-b", ["shared"])])


def test_catalog_service_accepts_sha256_pinned_remote_catalog(monkeypatch):
    payload = _catalog_payload()
    service = _service(monkeypatch, lambda _url: payload)
    monkeypatch.setenv(env_keys.VELA_PLUGIN_CATALOG_SHA256, sha256(payload).hexdigest())

    assert set(service.get_catalog().by_id) == {"remote-plugin"}


def test_catalog_service_falls_back_to_bundled_on_pin_mismatch(monkeypatch):
    calls: list[str] = []

    def _fetch(url: str) -> bytes:
        calls.append(url)
        return _catalog_payload()

    service = _service(monkeypatch, _fetch)

    assert set(service.get_catalog().by_id) == _bundled_ids()
    assert calls == [REMOTE_URL]


def test_catalog_service_falls_back_to_bundled_on_invalid_url(monkeypatch):
    import httpx

    def _invalid_url(_url: str) -> bytes:
        msg = "invalid url"
        raise httpx.InvalidURL(msg)

    service = _service(monkeypatch, _invalid_url)

    assert set(service.get_catalog().by_id) == _bundled_ids()


def test_catalog_service_falls_back_to_bundled_on_fetch_error(monkeypatch):
    def _boom(_url: str) -> bytes:
        msg = "network down"
        raise OSError(msg)

    service = _service(monkeypatch, _boom)

    assert set(service.get_catalog().by_id) == _bundled_ids()


def test_catalog_service_falls_back_to_bundled_on_non_catalog_json(monkeypatch):
    payload = b'"just-a-string"'
    service = _service(monkeypatch, lambda _url: payload)
    monkeypatch.setenv(env_keys.VELA_PLUGIN_CATALOG_SHA256, sha256(payload).hexdigest())

    assert set(service.get_catalog().by_id) == _bundled_ids()


def test_uninstall_removes_starters_after_the_plugin_left_the_catalog(monkeypatch):
    from fastapi.testclient import TestClient

    from agent import main
    from plugins import catalog as catalog_module

    api_key = "orphan-plugin-key"
    monkeypatch.setenv("VELA_API_KEY", api_key)
    client = TestClient(main.app, headers={"Authorization": f"Bearer {api_key}"})
    target = client.get("/api/plugins").json()["plugins"][0]
    assert client.post(f"/api/plugins/{target['id']}/install").status_code == 200

    service = catalog_module.get_catalog_service()
    remaining = [plugin for plugin in service.get_catalog().plugins if plugin.id != target["id"]]
    monkeypatch.setattr(service, "get_catalog", lambda: catalog_module.Catalog(remaining))

    response = client.post(f"/api/plugins/{target['id']}/uninstall")

    assert response.status_code == 200
    assert all(starter["pluginId"] != target["id"] for starter in response.json()["starters"])
