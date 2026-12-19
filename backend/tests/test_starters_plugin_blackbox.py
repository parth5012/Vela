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
    test_client.post(f"/api/plugins/{PLUGIN_ID}/uninstall")


def _catalog_plugin(client: TestClient) -> dict:
    response = client.get("/api/plugins")
    assert response.status_code == 200
    return next(plugin for plugin in response.json()["plugins"] if plugin["id"] == PLUGIN_ID)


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


def test_catalog_endpoint_requires_api_key(monkeypatch):
    monkeypatch.setenv("VELA_API_KEY", API_KEY)
    anonymous = TestClient(main.app)

    assert anonymous.get("/api/plugins").status_code in (401, 403)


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
    assert second_ids == first_ids
    assert len(second_ids) == len(set(second_ids))


def test_uninstall_removes_only_plugin_owned_cards(client):
    card_ids = {card["id"] for card in _catalog_plugin(client)["starter_cards"]}
    before = _installed_ids(client)

    client.post(f"/api/plugins/{PLUGIN_ID}/install")
    assert card_ids <= set(_installed_ids(client))

    client.post(f"/api/plugins/{PLUGIN_ID}/uninstall")
    after = _installed_ids(client)

    assert not card_ids & set(after)
    assert after == before


def test_install_unknown_plugin_returns_404(client):
    assert client.get("/api/plugins").status_code == 200

    assert client.post("/api/plugins/does-not-exist/install").status_code == 404
