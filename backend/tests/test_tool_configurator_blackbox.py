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


def test_no_overlay_enforces_defaults_and_ceiling_in_tool_node_invoke_and_manifest(
    api_client, fixture_manifest
):
    from langchain_core.messages import AIMessage
    from langgraph.graph import StateGraph

    from agent.state import AgentState
    from db.models import Conversation
    from utils.ulid import generate_ulid

    _seed_plugin_version(fixture_manifest)
    assert (
        api_client.post(
            "/api/plugins/installed",
            headers=AUTH_HEADERS,
            json={"plugin_id": fixture_manifest["id"], "version": "1.0.0"},
        ).status_code
        == 200
    )

    with get_db_session() as session:
        session.add(
            Conversation(
                id="conv-no-overlay",
                agent="configurable_tester",
                title="No Overlay Test",
            )
        )

    builder = StateGraph(AgentState)
    builder.add_node("tools", graph.get_tool_node())
    builder.set_entry_point("tools")
    builder.set_finish_point("tools")
    tool_graph = builder.compile()

    for blocked_tool in ("run_python_code", "delete_user_memory"):
        out = tool_graph.invoke(
            {
                "messages": [
                    AIMessage(
                        content="",
                        tool_calls=[
                            {"id": f"call-{blocked_tool}", "name": blocked_tool, "args": {}}
                        ],
                    )
                ],
                "agent": "configurable_tester",
            }
        )
        msg = json.loads(out["messages"][-1].content)
        assert msg["code"] == "AGENT_NOT_AUTHORIZED"
        assert msg["tool"] == blocked_tool

        invoke_resp = api_client.post(
            "/api/tools/invoke",
            headers=AUTH_HEADERS,
            json={
                "conversation_id": "conv-no-overlay",
                "agent_id": "configurable_tester",
                "tool_name": blocked_tool,
                "arguments": {},
                "request_id": generate_ulid(),
            },
        )
        assert invoke_resp.status_code == 200
        assert invoke_resp.json()["status"] == "error"
        assert invoke_resp.json()["error"]["code"] == "AGENT_NOT_AUTHORIZED"

    manifest_resp = api_client.get(
        "/api/tools/manifest?agent_id=configurable_tester",
        headers=AUTH_HEADERS,
    )
    assert manifest_resp.status_code == 200
    names = [t["name"] for t in manifest_resp.json()["tools"]]
    assert "run_python_code" not in names
    assert "save_user_memory" in names

    api_client.put(
        "/api/personas/configurable_tester/tools",
        headers=AUTH_HEADERS,
        json={"selected_tools": ["save_user_memory"]},
    )
    filtered_manifest = api_client.get(
        "/api/tools/manifest?agent_id=configurable_tester",
        headers=AUTH_HEADERS,
    )
    assert filtered_manifest.status_code == 200
    assert [t["name"] for t in filtered_manifest.json()["tools"]] == ["save_user_memory"]


def test_fail_closed_lookup_failure_blocks_unknown_agents_and_tool_node(api_client):
    from langchain_core.messages import AIMessage
    from langgraph.graph import StateGraph

    from agent.state import AgentState

    builder = StateGraph(AgentState)
    builder.add_node("tools", graph.get_tool_node())
    builder.set_entry_point("tools")
    builder.set_finish_point("tools")
    tool_graph = builder.compile()

    with patch.object(
        graph,
        "_load_persona_tool_constraints",
        return_value=(None, None, None, True),
    ):
        assert graph.resolve_agent_tools("coder") == []
        assert graph._effective_agent_tools("unregistered_persona") == []
        out = tool_graph.invoke(
            {
                "messages": [
                    AIMessage(
                        content="",
                        tool_calls=[
                            {"id": "call-fail", "name": "run_python_code", "args": {"code": "1+1"}}
                        ],
                    )
                ],
                "agent": "coder",
            }
        )
        assert json.loads(out["messages"][-1].content)["code"] == "AGENT_NOT_AUTHORIZED"


def test_upgrade_disabled_reinstall_preserves_disabled_tools_and_clears_removed_persona(
    api_client, fixture_manifest
):
    from db.models import InstalledPlugin, UserPersonaTools

    _seed_plugin_version(fixture_manifest)
    api_client.post(
        "/api/plugins/installed",
        headers=AUTH_HEADERS,
        json={"plugin_id": fixture_manifest["id"], "version": "1.0.0"},
    )
    api_client.put(
        "/api/personas/configurable_tester/tools",
        headers=AUTH_HEADERS,
        json={"selected_tools": ["save_user_memory", "run_python_code"]},
    )

    with get_db_session() as session:
        row = session.query(InstalledPlugin).filter_by(plugin_id=fixture_manifest["id"]).first()
        row.enabled = False

    v2 = copy.deepcopy(fixture_manifest)
    v2["version"] = "2.0.0"
    v2["tools"] = [t for t in v2["tools"] if t["name"] != "run_python_code"]
    v2["agents"][0]["allowed_tools"] = ["save_user_memory", "web_search"]
    v2["agents"][0]["default_tools"] = ["save_user_memory"]
    v2["agents"][0]["tool_names"] = ["save_user_memory"]
    _seed_plugin_version(v2)

    assert (
        api_client.post(
            "/api/plugins/installed",
            headers=AUTH_HEADERS,
            json={"plugin_id": v2["id"], "version": "2.0.0"},
        ).status_code
        == 200
    )

    after = api_client.get("/api/personas/configurable_tester/tools", headers=AUTH_HEADERS).json()
    assert after["selected_tools"] == ["save_user_memory"]
    assert "run_python_code" in after["disabled_tools"]

    resaved = api_client.put(
        "/api/personas/configurable_tester/tools",
        headers=AUTH_HEADERS,
        json={"selected_tools": ["save_user_memory"]},
    ).json()
    assert "run_python_code" in resaved["disabled_tools"]

    v3 = copy.deepcopy(v2)
    v3["version"] = "3.0.0"
    v3["agents"] = [
        {
            "id": "replacement_tester",
            "name": "Replacement Tester",
            "description": "Replaces configurable_tester.",
            "icon": "🧪",
            "system_prompt": "Replacement.",
            "tool_names": ["save_user_memory"],
            "allowed_tools": ["save_user_memory"],
            "default_tools": ["save_user_memory"],
        }
    ]
    _seed_plugin_version(v3)
    assert (
        api_client.post(
            "/api/plugins/installed",
            headers=AUTH_HEADERS,
            json={"plugin_id": v3["id"], "version": "3.0.0"},
        ).status_code
        == 200
    )

    with get_db_session() as session:
        removed_overlay = (
            session.query(UserPersonaTools)
            .filter_by(persona_id="configurable_tester")
            .first()
        )
        assert removed_overlay is not None
        assert removed_overlay.selected_tools == []
        assert "save_user_memory" in removed_overlay.disabled_tools


def test_device_agent_non_vision_model_does_not_readd_device_screenshot(api_client):
    from types import SimpleNamespace

    manifest = {
        "id": "vela-device-test-ceiling",
        "version": "1.0.0",
        "name": "Device Ceiling Test",
        "description": "Explicit allowed_tools including device_screenshot.",
        "author": "Vela",
        "capabilities": ["personas", "tools"],
        "permissions": [],
        "minAppVersion": "1.0.0",
        "agents": [
            {
                "id": "device_agent",
                "name": "Device Agent",
                "description": "Device agent test.",
                "icon": "📱",
                "system_prompt": "Device agent.",
                "tool_names": ["device_screen_read", "device_screenshot"],
                "allowed_tools": ["device_screen_read", "device_screenshot"],
                "default_tools": ["device_screen_read", "device_screenshot"],
            }
        ],
    }
    _seed_plugin_version(manifest)
    assert (
        api_client.post(
            "/api/plugins/installed",
            headers=AUTH_HEADERS,
            json={"plugin_id": manifest["id"], "version": "1.0.0"},
        ).status_code
        == 200
    )
    fake_llm = SimpleNamespace(model="nvidia/nemotron-3-ultra")
    with patch.object(graph, "_get_llm", return_value=fake_llm):
        resolved = graph.resolve_agent_tools("device_agent", has_shizuku=True)
    names = [t.name for t in resolved]
    assert "device_screen_read" in names
    assert "device_screenshot" not in names


def test_stale_overlay_cannot_bypass_direct_invoke_ceiling(api_client, fixture_manifest):
    from db.models import Conversation, UserPersonaTools
    from utils.ulid import generate_ulid

    v2 = copy.deepcopy(fixture_manifest)
    v2["version"] = "2.0.0"
    v2["tools"] = [t for t in v2["tools"] if t["name"] != "run_python_code"]
    v2["agents"][0]["allowed_tools"] = ["save_user_memory", "web_search"]
    v2["agents"][0]["default_tools"] = ["save_user_memory"]
    v2["agents"][0]["tool_names"] = ["save_user_memory"]
    _seed_plugin_version(v2)
    api_client.post(
        "/api/plugins/installed",
        headers=AUTH_HEADERS,
        json={"plugin_id": v2["id"], "version": "2.0.0"},
    )
    with get_db_session() as session:
        session.add(
            Conversation(id="conv-stale", agent="configurable_tester", title="Stale")
        )
        session.add(
            UserPersonaTools(
                user_id="owner",
                persona_id="configurable_tester",
                selected_tools=["save_user_memory", "run_python_code"],
                disabled_tools=[],
                plugin_id=v2["id"],
                plugin_version="1.0.0",
            )
        )
    resp = api_client.post(
        "/api/tools/invoke",
        headers=AUTH_HEADERS,
        json={
            "conversation_id": "conv-stale",
            "agent_id": "configurable_tester",
            "tool_name": "run_python_code",
            "arguments": {},
            "request_id": generate_ulid(),
        },
    )
    assert resp.status_code == 200
    assert resp.json()["status"] == "error"
    assert resp.json()["error"]["code"] == "AGENT_NOT_AUTHORIZED"


def test_removed_persona_empty_overlay_never_falls_back_to_default_tools(api_client):
    from langchain_core.messages import AIMessage
    from langgraph.graph import StateGraph

    from agent.state import AgentState
    from db.models import UserPersonaTools

    with get_db_session() as session:
        session.add(
            UserPersonaTools(
                user_id="owner",
                persona_id="removed_persona",
                selected_tools=[],
                disabled_tools=["save_user_memory"],
                plugin_id="deleted-plugin",
                plugin_version="2.0.0",
            )
        )

    assert graph._effective_agent_tools("removed_persona") == []

    builder = StateGraph(AgentState)
    builder.add_node("tools", graph.get_tool_node())
    builder.set_entry_point("tools")
    builder.set_finish_point("tools")
    tool_graph = builder.compile()
    out = tool_graph.invoke(
        {
            "messages": [
                AIMessage(
                    content="",
                    tool_calls=[
                        {"id": "call-removed", "name": "run_python_code", "args": {"code": "1+1"}}
                    ],
                )
            ],
            "agent": "removed_persona",
        }
    )
    assert json.loads(out["messages"][-1].content)["code"] == "AGENT_NOT_AUTHORIZED"


def test_bundled_persona_invoke_and_vision_screenshot_preserved(api_client):
    from types import SimpleNamespace

    from db.models import Conversation
    from utils.ulid import generate_ulid

    with get_db_session() as session:
        session.add(Conversation(id="conv-checkin", agent="check-in", title="Check-in"))

    denied = api_client.post(
        "/api/tools/invoke",
        headers=AUTH_HEADERS,
        json={
            "conversation_id": "conv-checkin",
            "agent_id": "check-in",
            "tool_name": "run_python_code",
            "arguments": {},
            "request_id": generate_ulid(),
        },
    )
    assert denied.status_code == 200
    assert denied.json()["status"] == "error"
    assert denied.json()["error"]["code"] == "AGENT_NOT_AUTHORIZED"

    put_resp = api_client.put(
        "/api/personas/device_agent/tools",
        headers=AUTH_HEADERS,
        json={"selected_tools": ["device_screen_read"], "has_shizuku": False},
    )
    assert put_resp.status_code == 200
    assert put_resp.json()["has_overlay"] is True

    fake_vision = SimpleNamespace(model="gpt-4o")
    with patch.object(graph, "_get_llm", return_value=fake_vision):
        names = [t.name for t in graph.resolve_agent_tools("device_agent", has_shizuku=False)]
    assert "device_screen_read" in names
    assert "device_screenshot" in names


def test_tool_node_returns_agent_not_authorized_when_default_excludes_shizuku_tool(api_client):
    from langchain_core.messages import AIMessage
    from langgraph.graph import StateGraph

    from agent.state import AgentState

    manifest = {
        "id": "vela-device-default-narrow",
        "version": "1.0.0",
        "name": "Narrow Device Default",
        "description": "Excludes device_app_install from default_tools.",
        "author": "Vela",
        "capabilities": ["personas", "tools"],
        "permissions": [],
        "minAppVersion": "1.0.0",
        "agents": [
            {
                "id": "device_agent",
                "name": "Device Agent",
                "description": "Device agent.",
                "icon": "📱",
                "system_prompt": "Device agent.",
                "tool_names": ["device_screen_read"],
                "allowed_tools": ["device_screen_read", "device_app_install"],
                "default_tools": ["device_screen_read"],
            }
        ],
    }
    _seed_plugin_version(manifest)
    api_client.post(
        "/api/plugins/installed",
        headers=AUTH_HEADERS,
        json={"plugin_id": manifest["id"], "version": "1.0.0"},
    )

    builder = StateGraph(AgentState)
    builder.add_node("tools", graph.get_tool_node())
    builder.set_entry_point("tools")
    builder.set_finish_point("tools")
    tool_graph = builder.compile()
    out = tool_graph.invoke(
        {
            "messages": [
                AIMessage(
                    content="",
                    tool_calls=[
                        {"id": "call-shz", "name": "device_app_install", "args": {}}
                    ],
                )
            ],
            "agent": "device_agent",
            "has_shizuku": True,
            "permission_tier": "high",
        }
    )
    assert json.loads(out["messages"][-1].content)["code"] == "AGENT_NOT_AUTHORIZED"


def test_device_screenshot_invoke_and_explicit_ceiling_honored(api_client):
    from types import SimpleNamespace

    from db.models import Conversation
    from utils.ulid import generate_ulid

    manifest = {
        "id": "vela-device-explicit-screenshot",
        "version": "1.0.0",
        "name": "Explicit Screenshot Ceiling",
        "description": "Declares device_screenshot explicitly in allowed_tools.",
        "author": "Vela",
        "capabilities": ["personas", "tools"],
        "permissions": [],
        "minAppVersion": "1.0.0",
        "agents": [
            {
                "id": "device_agent",
                "name": "Device Agent",
                "description": "Device agent.",
                "icon": "📱",
                "system_prompt": "Device agent.",
                "tool_names": ["device_screen_read"],
                "allowed_tools": ["device_screen_read", "device_screenshot"],
                "default_tools": ["device_screen_read"],
            }
        ],
    }
    _seed_plugin_version(manifest)
    api_client.post(
        "/api/plugins/installed",
        headers=AUTH_HEADERS,
        json={"plugin_id": manifest["id"], "version": "1.0.0"},
    )
    with get_db_session() as session:
        session.add(Conversation(id="conv-device-ss", agent="device_agent", title="Device SS"))

    with patch.object(graph, "_get_llm", return_value=SimpleNamespace(model="gpt-4o")):
        names = [t.name for t in graph.resolve_agent_tools("device_agent", has_shizuku=True)]
        assert "device_screenshot" not in names
        denied_vision = api_client.post(
            "/api/tools/invoke",
            headers=AUTH_HEADERS,
            json={
                "conversation_id": "conv-device-ss",
                "agent_id": "device_agent",
                "tool_name": "device_screenshot",
                "arguments": {},
                "request_id": generate_ulid(),
            },
        )
        assert denied_vision.status_code == 200
        assert denied_vision.json()["error"]["code"] == "AGENT_NOT_AUTHORIZED"

    with patch.object(
        graph, "_get_llm", return_value=SimpleNamespace(model="nvidia/nemotron-3-ultra")
    ):
        denied_non_vision = api_client.post(
            "/api/tools/invoke",
            headers=AUTH_HEADERS,
            json={
                "conversation_id": "conv-device-ss",
                "agent_id": "device_agent",
                "tool_name": "device_screenshot",
                "arguments": {},
                "request_id": generate_ulid(),
            },
        )
        assert denied_non_vision.status_code == 200
        assert denied_non_vision.json()["error"]["code"] == "AGENT_NOT_AUTHORIZED"
