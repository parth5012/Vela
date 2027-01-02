"""Blackbox contract tests for PLG-09 (Persona Tool Configurator)."""

from __future__ import annotations

import copy
import json
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from agent import graph, main
from agent.registry import AGENT_REGISTRY
from db.models import Plugin, PluginVersion, utcnow_naive
from db.session import get_db_session
from plugins.manifest import PluginManifest
from plugins.registry import validate_plugin_manifest

FIXTURE_PATH = Path(__file__).resolve().parent / "fixtures" / "persona_tool_configurator_manifest.json"
AUTH_HEADERS = {"Authorization": "Bearer vela5012"}
BAD_AUTH_HEADERS = {"Authorization": "Bearer wrong-token"}


@pytest.fixture
def fixture_manifest() -> dict:
    return json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))


@pytest.fixture
def api_client(isolated_db, monkeypatch):
    monkeypatch.delenv("PLUGIN_STORE_URL", raising=False)
    monkeypatch.delenv("PLUGIN_STORE_PUBLIC_KEY", raising=False)
    main.RATE_LIMIT_STORE.clear()
    with TestClient(main.app) as client:
        yield client
    main.plugin_service.restore_default_agents()


def _seed_plugin_version(manifest_payload: dict) -> None:
    plugin_id = manifest_payload["id"]
    version = manifest_payload["version"]
    now = utcnow_naive()
    with get_db_session() as session:
        plugin_row = session.query(Plugin).filter_by(id=plugin_id).first()
        if plugin_row is None:
            plugin_row = Plugin(
                id=plugin_id,
                name=manifest_payload["name"],
                description=manifest_payload.get("description", ""),
                author=manifest_payload.get("author", "Vela"),
                latest_version=version,
                capabilities=list(manifest_payload.get("capabilities", [])),
                permissions=list(manifest_payload.get("permissions", [])),
                created_at=now,
                updated_at=now,
            )
            session.add(plugin_row)
        else:
            plugin_row.latest_version = version
            plugin_row.updated_at = now
        session.flush()
        ver_id = f"{plugin_id}@{version}"
        existing_ver = session.query(PluginVersion).filter_by(id=ver_id).first()
        if existing_ver is None:
            session.add(
                PluginVersion(
                    id=ver_id,
                    plugin_id=plugin_id,
                    version=version,
                    min_app_version=manifest_payload.get("minAppVersion", "1.0.0"),
                    sha256="0" * 64,
                    manifest_json=manifest_payload,
                    created_at=now,
                )
            )
        else:
            existing_ver.manifest_json = manifest_payload


def test_manifest_supports_allowed_tools_default_tools_and_capabilities(fixture_manifest):
    valid = validate_plugin_manifest(fixture_manifest)
    assert isinstance(valid, PluginManifest)
    agent = valid.agents[0]
    assert agent.allowed_tools == ["save_user_memory", "web_search", "run_python_code"]
    assert agent.default_tools == ["save_user_memory", "web_search"]
    assert valid.tools[0].capabilities == {"standaloneReady": True}


def test_manifest_rejects_default_tools_outside_allowed_tools(fixture_manifest):
    bad = copy.deepcopy(fixture_manifest)
    bad["agents"][0]["default_tools"] = ["delete_user_memory"]
    with pytest.raises(ValueError, match="default_tools"):
        validate_plugin_manifest(bad)


def test_manifest_rejects_webview_browser_in_allowed_tools(fixture_manifest):
    bad = copy.deepcopy(fixture_manifest)
    bad["agents"][0]["allowed_tools"].append("webview_browser")
    with pytest.raises(ValueError, match="webview_browser"):
        validate_plugin_manifest(bad)


def test_persona_tools_endpoints_require_api_key(api_client):
    get_unauth = api_client.get("/api/personas/coder/tools")
    assert get_unauth.status_code in (401, 403)
    put_unauth = api_client.put("/api/personas/coder/tools", json={"selected_tools": []})
    assert put_unauth.status_code in (401, 403)
    put_bad = api_client.put(
        "/api/personas/coder/tools",
        headers=BAD_AUTH_HEADERS,
        json={"selected_tools": []},
    )
    assert put_bad.status_code in (401, 403)


def test_persona_tools_unknown_persona_returns_404(api_client):
    resp = api_client.get("/api/personas/does_not_exist/tools", headers=AUTH_HEADERS)
    assert resp.status_code == 404
    assert "persona" in resp.json().get("detail", "").lower()
    put_resp = api_client.put(
        "/api/personas/does_not_exist/tools",
        headers=AUTH_HEADERS,
        json={"selected_tools": ["web_search"]},
    )
    assert put_resp.status_code == 404
    assert "persona" in put_resp.json().get("detail", "").lower()


def test_put_rejects_undeclared_and_excluded_tools(api_client, fixture_manifest):
    _seed_plugin_version(fixture_manifest)
    install_resp = api_client.post(
        "/api/plugins/installed",
        headers=AUTH_HEADERS,
        json={"plugin_id": fixture_manifest["id"], "version": "1.0.0"},
    )
    assert install_resp.status_code == 200

    undeclared = api_client.put(
        "/api/personas/configurable_tester/tools",
        headers=AUTH_HEADERS,
        json={"selected_tools": ["save_user_memory", "delete_user_memory"]},
    )
    assert undeclared.status_code == 400

    excluded = api_client.put(
        "/api/personas/configurable_tester/tools",
        headers=AUTH_HEADERS,
        json={"selected_tools": ["save_user_memory", "webview_browser"]},
    )
    assert excluded.status_code == 400


def test_put_rejects_gated_shizuku_tier_and_oauth_tools(api_client):
    shizuku_denied = api_client.put(
        "/api/personas/device_agent/tools",
        headers=AUTH_HEADERS,
        json={
            "selected_tools": ["device_screen_read", "device_app_install"],
            "has_shizuku": False,
        },
    )
    assert shizuku_denied.status_code == 403

    tier_denied = api_client.put(
        "/api/personas/device_agent/tools",
        headers=AUTH_HEADERS,
        json={
            "selected_tools": ["device_screen_read", "device_app_install"],
            "has_shizuku": True,
            "permission_tier": "low",
        },
    )
    assert tier_denied.status_code == 403

    with patch(
        "utils.auth_gate.resolve_oauth_grant_status",
        return_value={"granted": False, "connected": False, "missing_scopes": ["gmail.modify"]},
    ):
        oauth_denied = api_client.put(
            "/api/personas/google_workspace/tools",
            headers=AUTH_HEADERS,
            json={"selected_tools": ["gmail_send_email"]},
        )
    assert oauth_denied.status_code == 403


def test_overlay_persists_and_drives_graph_tool_resolution(api_client, fixture_manifest):
    _seed_plugin_version(fixture_manifest)
    install_resp = api_client.post(
        "/api/plugins/installed",
        headers=AUTH_HEADERS,
        json={"plugin_id": fixture_manifest["id"], "version": "1.0.0"},
    )
    assert install_resp.status_code == 200

    put_resp = api_client.put(
        "/api/personas/configurable_tester/tools",
        headers=AUTH_HEADERS,
        json={"selected_tools": ["save_user_memory"]},
    )
    assert put_resp.status_code == 200
    body = put_resp.json()
    assert body["selected_tools"] == ["save_user_memory"]
    assert body["effective_tools"] == ["save_user_memory"]
    assert body["allowed_tools"] == ["save_user_memory", "web_search", "run_python_code"]
    assert body["default_tools"] == ["save_user_memory", "web_search"]
    assert body["disabled_tools"] == []

    # Read back via GET
    get_resp = api_client.get(
        "/api/personas/configurable_tester/tools",
        headers=AUTH_HEADERS,
    )
    assert get_resp.status_code == 200
    assert get_resp.json()["selected_tools"] == ["save_user_memory"]

    # Backend runtime resolution reflects overlay strictly
    resolved = graph.resolve_agent_tools("configurable_tester")
    assert [t.name for t in resolved] == ["save_user_memory"]

    # ToolNode blocks deselected tool even if LLM attempts to call it
    from langchain_core.messages import AIMessage
    from langgraph.graph import StateGraph

    from agent.state import AgentState

    graph_builder = StateGraph(AgentState)
    graph_builder.add_node("tools", graph.get_tool_node())
    graph_builder.set_entry_point("tools")
    graph_builder.set_finish_point("tools")
    tool_graph = graph_builder.compile()
    state_payload = {
        "messages": [
            AIMessage(
                content="",
                tool_calls=[
                    {"id": "call-blocked-1", "name": "web_search", "args": {"query": "hello"}}
                ],
            )
        ],
        "agent": "configurable_tester",
    }
    out = tool_graph.invoke(state_payload)
    assert out["messages"]
    payload = json.loads(out["messages"][-1].content)
    assert payload["code"] == "AGENT_NOT_AUTHORIZED"
    assert payload["tool"] == "web_search"


def test_upgrade_revalidation_disables_removed_tools(api_client, fixture_manifest):
    _seed_plugin_version(fixture_manifest)
    install_v1 = api_client.post(
        "/api/plugins/installed",
        headers=AUTH_HEADERS,
        json={"plugin_id": fixture_manifest["id"], "version": "1.0.0"},
    )
    assert install_v1.status_code == 200

    put_resp = api_client.put(
        "/api/personas/configurable_tester/tools",
        headers=AUTH_HEADERS,
        json={"selected_tools": ["save_user_memory", "run_python_code"]},
    )
    assert put_resp.status_code == 200
    assert put_resp.json()["selected_tools"] == ["save_user_memory", "run_python_code"]

    # Upgrade plugin to v2.0.0 which drops run_python_code from allowed_tools
    v2 = copy.deepcopy(fixture_manifest)
    v2["version"] = "2.0.0"
    v2["tools"] = [t for t in v2["tools"] if t["name"] != "run_python_code"]
    v2["agents"][0]["allowed_tools"] = ["save_user_memory", "web_search"]
    v2["agents"][0]["default_tools"] = ["save_user_memory"]
    v2["agents"][0]["tool_names"] = ["save_user_memory"]
    _seed_plugin_version(v2)

    upgrade_resp = api_client.post(
        "/api/plugins/installed",
        headers=AUTH_HEADERS,
        json={"plugin_id": v2["id"], "version": "2.0.0"},
    )
    assert upgrade_resp.status_code == 200

    get_after = api_client.get(
        "/api/personas/configurable_tester/tools",
        headers=AUTH_HEADERS,
    )
    assert get_after.status_code == 200
    data = get_after.json()
    assert data["selected_tools"] == ["save_user_memory"]
    assert "run_python_code" in data["disabled_tools"]
    assert "run_python_code" not in data["allowed_tools"]
    assert data["effective_tools"] == ["save_user_memory"]

    resolved = graph.resolve_agent_tools("configurable_tester")
    assert [t.name for t in resolved] == ["save_user_memory"]


def test_chat_personas_exposes_ceiling_without_overwriting_overlay(api_client, fixture_manifest):
    _seed_plugin_version(fixture_manifest)
    api_client.post(
        "/api/plugins/installed",
        headers=AUTH_HEADERS,
        json={"plugin_id": fixture_manifest["id"], "version": "1.0.0"},
    )
    api_client.put(
        "/api/personas/configurable_tester/tools",
        headers=AUTH_HEADERS,
        json={"selected_tools": ["save_user_memory"]},
    )
    personas_resp = api_client.get("/chat/personas", headers=AUTH_HEADERS)
    assert personas_resp.status_code == 200
    rows = {row["id"]: row for row in personas_resp.json()}
    assert "configurable_tester" in rows
    tester = rows["configurable_tester"]
    assert tester["allowed_tools"] == ["save_user_memory", "web_search", "run_python_code"]
    assert tester["default_tools"] == ["save_user_memory", "web_search"]
    assert "selected_tools" not in tester
    assert AGENT_REGISTRY.get("configurable_tester") is not None
