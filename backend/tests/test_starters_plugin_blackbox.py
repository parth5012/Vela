"""Blackbox contract for the suggestion starters plugin (PLG-08, issue #724).

Public surfaces only: the manifest loader and the /api/plugins routes on the
real FastAPI app. HTTP tests assert shape and ownership behavior instead of
bundled catalog ids, because the catalog snapshot is implementation data; the
JSON fixture drives the loader tests.

RED-first by design: the implementation tickets add ``backend/plugins/`` and
the routes this file exercises.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from agent import main

FIXTURES = Path(__file__).resolve().parent / "fixtures"
PLUGIN_ID = "suggestion-starters"
API_KEY = "plugin-test-key"
WRONG_API_KEY = "wrong-plugin-key"

PROTECTED_PLUGIN_ROUTES = [
    ("GET", "/api/plugins"),
    ("POST", f"/api/plugins/{PLUGIN_ID}/install"),
    ("POST", f"/api/plugins/{PLUGIN_ID}/uninstall"),
]


def _fixture_manifest() -> dict:
    return json.loads((FIXTURES / "starters_plugin.json").read_text(encoding="utf-8"))


def _load_manifest(raw: dict):
    from plugins.manifest import load_manifest

    return load_manifest(raw)


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("VELA_API_KEY", API_KEY)
    test_client = TestClient(main.app, headers={"Authorization": f"Bearer {API_KEY}"})
    yield test_client
    # Leave no starters installed for the next test (no-op while the routes 404).
    catalog = test_client.get("/api/plugins")
    if catalog.status_code == 200:
        for plugin in catalog.json()["plugins"]:
            test_client.post(f"/api/plugins/{plugin['id']}/uninstall")


@pytest.fixture
def anonymous_client(monkeypatch):
    monkeypatch.setenv("VELA_API_KEY", API_KEY)
    return TestClient(main.app)


def _catalog_plugins(client: TestClient) -> list[dict]:
    response = client.get("/api/plugins")
    assert response.status_code == 200
    return response.json()["plugins"]


def _catalog_plugin(client: TestClient) -> dict:
    return next(plugin for plugin in _catalog_plugins(client) if plugin["id"] == PLUGIN_ID)


def _installed_ids(client: TestClient) -> list[str]:
    response = client.get("/api/plugins")
    assert response.status_code == 200
    return [starter["id"] for starter in response.json()["starters"]]


def test_manifest_accepts_the_well_formed_plugin_fixture():
    manifest = _load_manifest(_fixture_manifest())

    assert manifest.id == PLUGIN_ID
    assert manifest.name == "Suggestion Starters"
    assert manifest.version == "1.0.0"
    assert [card.id for card in manifest.starter_cards] == [
        "starter-teach-binary-search",
        "starter-world-cup-analysis",
    ]
    card = manifest.starter_cards[0]
    assert card.label == "Teach Concept"
    assert card.text
    assert card.agent == "teacher"


def test_manifest_rejects_card_with_empty_id():
    raw = _fixture_manifest()
    raw["starter_cards"][0]["id"] = ""

    with pytest.raises(ValueError):
        _load_manifest(raw)


def test_manifest_rejects_card_with_empty_label():
    raw = _fixture_manifest()
    raw["starter_cards"][0]["label"] = ""

    with pytest.raises(ValueError):
        _load_manifest(raw)


def test_manifest_rejects_card_with_empty_text():
    raw = _fixture_manifest()
    raw["starter_cards"][0]["text"] = ""

    with pytest.raises(ValueError):
        _load_manifest(raw)


def test_manifest_rejects_card_without_agent():
    raw = _fixture_manifest()
    del raw["starter_cards"][0]["agent"]

    with pytest.raises(ValueError):
        _load_manifest(raw)


def test_manifest_rejects_card_with_empty_agent():
    raw = _fixture_manifest()
    raw["starter_cards"][0]["agent"] = ""

    with pytest.raises(ValueError):
        _load_manifest(raw)


def test_manifest_rejects_duplicate_card_ids():
    raw = _fixture_manifest()
    raw["starter_cards"][1]["id"] = raw["starter_cards"][0]["id"]

    with pytest.raises(ValueError):
        _load_manifest(raw)


def test_manifest_rejects_non_list_starter_cards():
    raw = _fixture_manifest()
    raw["starter_cards"] = "not-a-list"

    with pytest.raises(ValueError):
        _load_manifest(raw)


def test_manifest_rejects_missing_plugin_identity():
    raw = _fixture_manifest()
    del raw["id"]

    with pytest.raises(ValueError):
        _load_manifest(raw)


@pytest.mark.parametrize("method,url", PROTECTED_PLUGIN_ROUTES)
def test_plugin_route_rejects_missing_credentials(anonymous_client, method, url):
    """No Authorization header -> 403 Not authenticated (fail closed)."""
    response = anonymous_client.request(method, url)

    assert response.status_code == 403, f"{method} {url} returned {response.status_code}"
    assert response.json()["detail"] == "Not authenticated"


@pytest.mark.parametrize("method,url", PROTECTED_PLUGIN_ROUTES)
def test_plugin_route_rejects_wrong_key(anonymous_client, method, url):
    """Wrong Bearer key -> 401 Invalid or missing API key."""
    response = anonymous_client.request(
        method, url, headers={"Authorization": f"Bearer {WRONG_API_KEY}"}
    )

    assert response.status_code == 401, f"{method} {url} returned {response.status_code}"
    assert response.json()["detail"] == "Invalid or missing API key."


def test_catalog_lists_the_plugin_with_well_formed_unique_cards(client):
    plugin = _catalog_plugin(client)

    assert plugin["name"]
    assert plugin["version"]
    cards = plugin["starter_cards"]
    assert cards
    for card in cards:
        assert card["id"]
        assert card["label"]
        assert card["text"]
        assert card["agent"]
    card_ids = [card["id"] for card in cards]
    assert len(card_ids) == len(set(card_ids))


def test_install_is_idempotent_and_returns_installed_starters(client):
    card_ids = {card["id"] for card in _catalog_plugin(client)["starter_cards"]}

    first = client.post(f"/api/plugins/{PLUGIN_ID}/install")
    second = client.post(f"/api/plugins/{PLUGIN_ID}/install")

    assert first.status_code == 200
    assert second.status_code == 200
    first_ids = [starter["id"] for starter in first.json()["starters"]]
    second_ids = [starter["id"] for starter in second.json()["starters"]]
    assert card_ids <= set(first_ids)
    assert set(second_ids) == set(first_ids)
    assert len(second_ids) == len(set(second_ids))


def test_uninstall_removes_only_plugin_owned_cards(client):
    starter_plugins = [plugin for plugin in _catalog_plugins(client) if plugin["starter_cards"]]
    assert len(starter_plugins) >= 2, (
        "catalog needs at least two plugins with starter cards to prove uninstall ownership"
    )
    plugin_a, plugin_b = starter_plugins[0], starter_plugins[1]
    a_ids = {card["id"] for card in plugin_a["starter_cards"]}
    b_ids = {card["id"] for card in plugin_b["starter_cards"]}
    assert not a_ids & b_ids, "catalog plugins must not share starter card ids"

    assert client.post(f"/api/plugins/{plugin_a['id']}/install").status_code == 200
    assert client.post(f"/api/plugins/{plugin_b['id']}/install").status_code == 200
    installed = set(_installed_ids(client))
    assert a_ids <= installed
    assert b_ids <= installed

    response = client.post(f"/api/plugins/{plugin_a['id']}/uninstall")

    assert response.status_code == 200
    assert isinstance(response.json().get("starters"), list)
    after = set(_installed_ids(client))
    assert not a_ids & after, "uninstall must remove the plugin's own cards"
    assert b_ids <= after, "uninstall must not remove another plugin's cards"


@pytest.mark.parametrize("action", ["install", "uninstall"])
def test_unknown_plugin_returns_404(client, action):
    assert client.get("/api/plugins").status_code == 200

    assert client.post(f"/api/plugins/does-not-exist/{action}").status_code == 404
