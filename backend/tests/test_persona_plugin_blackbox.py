"""Blackbox contract tests for PLG-01 (Personas / Preset Agents Plugin)."""

from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from agent import main
from agent.registry import AGENT_REGISTRY
from plugins.manifest import PluginManifest
from plugins.registry import build_personas_bundle, validate_plugin_manifest

FIXTURE_PATH = Path(__file__).resolve().parent / "fixtures" / "personas_manifest.json"
AUTH_HEADERS = {"Authorization": "Bearer vela5012"}


@pytest.fixture
def fixture_manifest() -> dict:
    return json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))


@pytest.fixture
def api_client(isolated_db, monkeypatch):
    monkeypatch.delenv("PLUGIN_STORE_URL", raising=False)
    monkeypatch.delenv("PLUGIN_STORE_PUBLIC_KEY", raising=False)
    with TestClient(main.app) as client:
        yield client
    main.plugin_service.restore_default_agents()


def test_plugins_routes_require_api_key(api_client):
    assert api_client.get("/api/plugins").status_code in (401, 403)
    assert api_client.get("/api/plugins/vela-personas").status_code in (401, 403)
    assert api_client.get("/api/plugins/installed").status_code in (401, 403)
    assert api_client.post("/api/plugins/installed", json={"plugin_id": "vela-personas"}).status_code in (401, 403)
    assert api_client.delete("/api/plugins/installed/vela-personas").status_code in (401, 403)


def test_catalog_includes_personas_plugin_with_agents(api_client):
    resp = api_client.get("/api/plugins", headers=AUTH_HEADERS)
    assert resp.status_code == 200
    body = resp.json()
    plugins = body.get("plugins", body) if isinstance(body, dict) else body
    personas = next((p for p in plugins if p["id"] == "vela-personas"), None)
    assert personas is not None
    assert isinstance(personas["agents"], list)
    assert len(personas["agents"]) >= 4
    agent_ids = {a["id"] for a in personas["agents"]}
    assert {"personal assistant", "teacher", "analyst", "prompt builder"}.issubset(agent_ids)
    for agent in personas["agents"]:
        assert "webview_browser" not in agent.get("tool_names", [])

    detail = api_client.get("/api/plugins/vela-personas", headers=AUTH_HEADERS)
    assert detail.status_code == 200
    assert detail.json()["id"] == "vela-personas"
    assert len(detail.json()["agents"]) == len(personas["agents"])

    missing = api_client.get("/api/plugins/does-not-exist", headers=AUTH_HEADERS)
    assert missing.status_code == 404


def test_manifest_rejects_malformed_duplicate_ids_and_excluded_tools(fixture_manifest):
    valid = validate_plugin_manifest(fixture_manifest)
    assert isinstance(valid, PluginManifest)
    assert len(valid.agents) == 2

    bundled = build_personas_bundle()
    assert bundled.id == "vela-personas"
    assert len(bundled.agents) >= 4

    duplicate = copy.deepcopy(fixture_manifest)
    duplicate["agents"].append(copy.deepcopy(duplicate["agents"][0]))
    with pytest.raises(ValueError, match="duplicate"):
        validate_plugin_manifest(duplicate)

    unknown_tool = copy.deepcopy(fixture_manifest)
    unknown_tool["agents"][0]["tool_names"] = ["nonexistent_magic_tool"]
    with pytest.raises(ValueError, match="tool"):
        validate_plugin_manifest(unknown_tool)

    excluded_tool = copy.deepcopy(fixture_manifest)
    excluded_tool["agents"][0]["tool_names"] = ["webview_browser"]
    with pytest.raises(ValueError, match="webview_browser"):
        validate_plugin_manifest(excluded_tool)

    malformed = copy.deepcopy(fixture_manifest)
    del malformed["name"]
    with pytest.raises(ValueError):
        validate_plugin_manifest(malformed)

    empty_tools_new_agent = copy.deepcopy(fixture_manifest)
    empty_tools_new_agent["agents"][1]["tool_names"] = []
    with pytest.raises(ValueError, match="at least one allowed tool"):
        validate_plugin_manifest(empty_tools_new_agent)

    empty_tools_preset = copy.deepcopy(fixture_manifest)
    empty_tools_preset["agents"][0]["tool_names"] = []
    with pytest.raises(ValueError, match="at least one allowed tool"):
        validate_plugin_manifest(empty_tools_preset)

    overlength_id = copy.deepcopy(fixture_manifest)
    overlength_id["id"] = "p" * 121
    with pytest.raises(ValueError):
        validate_plugin_manifest(overlength_id)

    overlength_name = copy.deepcopy(fixture_manifest)
    overlength_name["name"] = "N" * 201
    with pytest.raises(ValueError):
        validate_plugin_manifest(overlength_name)


def test_install_applies_agent_configs_and_uninstall_restores_defaults(api_client, fixture_manifest, monkeypatch):
    default_teacher = AGENT_REGISTRY.get("teacher")
    assert default_teacher is not None
    default_teacher_prompt = default_teacher.prompt_instructions
    default_teacher_name = default_teacher.display_name

    monkeypatch.setattr(
        main.plugin_service,
        "_bundled_manifests",
        lambda: [validate_plugin_manifest(fixture_manifest)],
    )

    install_resp = api_client.post(
        "/api/plugins/installed",
        headers=AUTH_HEADERS,
        json={"plugin_id": "vela-personas-fixture"},
    )
    assert install_resp.status_code in (200, 201)

    installed_resp = api_client.get("/api/plugins/installed", headers=AUTH_HEADERS)
    assert installed_resp.status_code == 200
    installed_ids = {item["plugin_id"] for item in installed_resp.json()}
    assert "vela-personas-fixture" in installed_ids

    personas_resp = api_client.get("/chat/personas", headers=AUTH_HEADERS)
    assert personas_resp.status_code == 200
    personas_by_id = {p["id"]: p for p in personas_resp.json()}
    assert "research-mentor" in personas_by_id
    assert personas_by_id["teacher"]["name"] == "Teacher (Plugin v1.2)"
    assert AGENT_REGISTRY.get("research-mentor") is not None
    assert AGENT_REGISTRY.get("teacher").prompt_instructions == "<persona_instructions>Plugin Teacher prompt</persona_instructions>"

    uninstall_resp = api_client.delete(
        "/api/plugins/installed/vela-personas-fixture",
        headers=AUTH_HEADERS,
    )
    assert uninstall_resp.status_code == 200

    after_installed = api_client.get("/api/plugins/installed", headers=AUTH_HEADERS).json()
    assert all(item["plugin_id"] != "vela-personas-fixture" for item in after_installed)

    restored_resp = api_client.get("/chat/personas", headers=AUTH_HEADERS)
    assert restored_resp.status_code == 200
    restored_by_id = {p["id"]: p for p in restored_resp.json()}
    assert "research-mentor" not in restored_by_id
    assert restored_by_id["teacher"]["name"] == default_teacher_name
    assert AGENT_REGISTRY.get("teacher").prompt_instructions == default_teacher_prompt


def test_bundled_personas_json_matches_registry_builder():
    bundled_json = json.loads(main.plugin_service._bundled_manifests()[0].model_dump_json(by_alias=True))
    disk_path = Path(main.plugin_service._bundled_manifests.__globals__["BUNDLED_PERSONAS_PATH"])
    assert disk_path.is_file()
    on_disk = json.loads(disk_path.read_text(encoding="utf-8"))
    built = build_personas_bundle().model_dump(by_alias=True)
    assert on_disk == built
    assert bundled_json == built


def test_apply_plugin_agents_preserves_builtin_tools_and_strips_excluded_from_new():
    from plugins.manifest import AgentManifestEntry

    main._apply_plugin_agents(
        [
            AgentManifestEntry(
                id="personal assistant",
                name="Assistant Upgraded",
                description="Preserves built-in webview_browser capability",
                system_prompt="Upgraded assistant prompt",
                tool_names=["web_search"],
            ),
            AgentManifestEntry(
                id="custom-new-agent",
                name="New Agent Direct",
                description="Direct call without manifest validation",
                system_prompt="Direct prompt",
                tool_names=["web_search", "webview_browser"],
            ),
        ]
    )
    pa = AGENT_REGISTRY.get("personal assistant")
    assert pa is not None
    assert "webview_browser" in pa.tool_names
    new_cfg = AGENT_REGISTRY.get("custom-new-agent")
    assert new_cfg is not None
    assert new_cfg.tool_names == ["web_search"]
    main.plugin_service.restore_default_agents()


def test_checksum_conflict_recovery_and_uncached_store_blip(api_client, isolated_db, monkeypatch):
    from db.models import Plugin, PluginVersion
    from db.session import get_db_session
    from plugins.store import PluginStoreUnavailableError

    with get_db_session() as session:
        session.add(
            Plugin(
                id="vela-personas",
                name="Vela Personas Pack",
                description="Seeded stale parent",
                latest_version="1.0.0",
            )
        )
        session.flush()
        session.add(
            PluginVersion(
                id="vela-personas@1.0.0",
                plugin_id="vela-personas",
                version="1.0.0",
                min_app_version="1.0.0",
                sha256="0" * 64,
                manifest_json={},
            )
        )

    get_resp = api_client.get("/api/plugins", headers=AUTH_HEADERS)
    assert get_resp.status_code == 200
    assert any(p["id"] == "vela-personas" for p in get_resp.json()["plugins"])

    install_resp = api_client.post(
        "/api/plugins/installed",
        headers=AUTH_HEADERS,
        json={"plugin_id": "vela-personas"},
    )
    assert install_resp.status_code == 200
    assert "webview_browser" in AGENT_REGISTRY.get("personal assistant").tool_names
    api_client.delete("/api/plugins/installed/vela-personas", headers=AUTH_HEADERS)

    calls = 0

    def flaky_fetch():
        nonlocal calls
        calls += 1
        if calls == 1:
            raise PluginStoreUnavailableError("transient blip")
        return main.plugin_service._bundled_manifests()

    monkeypatch.setenv("PLUGIN_STORE_URL", "https://store.example/catalog.json")
    monkeypatch.setattr(main.plugin_service._store_client, "fetch_remote_catalog", flaky_fetch)
    main.plugin_service.clear_cache()

    first = api_client.get("/api/plugins", headers=AUTH_HEADERS)
    assert first.status_code == 200
    assert first.json()["source"] == "bundled_fallback"

    second = api_client.get("/api/plugins", headers=AUTH_HEADERS)
    assert second.status_code == 200
    assert second.json()["source"] == "remote"


def test_concurrent_catalog_sync_and_authoritative_empty_remote(api_client, isolated_db, monkeypatch):
    import concurrent.futures

    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        futures = [pool.submit(api_client.get, "/api/plugins", headers=AUTH_HEADERS) for _ in range(4)]
        responses = [f.result() for f in futures]
    assert all(r.status_code == 200 for r in responses)

    monkeypatch.setattr(main.plugin_service, "get_catalog_manifests", lambda force_refresh=False: ([], "remote"))
    empty_resp = api_client.get("/api/plugins", headers=AUTH_HEADERS)
    assert empty_resp.status_code == 200
    assert empty_resp.json() == {"source": "remote", "plugins": []}

    revoked_install = api_client.post(
        "/api/plugins/installed",
        headers=AUTH_HEADERS,
        json={"plugin_id": "vela-personas"},
    )
    assert revoked_install.status_code == 404
