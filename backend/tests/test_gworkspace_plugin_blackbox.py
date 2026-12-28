"""Blackbox contract tests for PLG-03 (Google Workspace Plugin)."""

from __future__ import annotations

import copy
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient

from agent import main
from agent.registry import AGENT_PROMPTS, AGENT_REGISTRY
from db.client import DBClient
from db.models import OwnerOAuthToken
from db.session import get_db_session
from plugins.manifest import PluginManifest
from plugins.registry import build_gworkspace_bundle, validate_plugin_manifest
from tools import tools_list

FIXTURE_PATH = Path(__file__).resolve().parent / "fixtures" / "gworkspace_manifest.json"
AUTH_HEADERS = {"Authorization": "Bearer vela5012"}

GWORKSPACE_TOOL_NAMES = (
    "gmail_send_email",
    "gmail_read_emails",
    "calendar_list_events",
    "calendar_create_event",
)
GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.modify"
CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.events"


class FakeGoogleOAuthStore:
    """In-memory Owner OAuth helper backed by the isolated test DB."""

    @staticmethod
    def clear() -> None:
        with get_db_session() as session:
            session.query(OwnerOAuthToken).filter_by(provider="google").delete()

    @staticmethod
    def grant(scopes: list[str], expired: bool = False) -> None:
        delta = timedelta(hours=-1 if expired else 1)
        expiry = (datetime.now(timezone.utc).replace(tzinfo=None) + delta).isoformat()
        with get_db_session() as session:
            DBClient(session).store_owner_oauth_tokens(
                "google",
                {
                    "access_token": "fake-access-token",
                    "refresh_token": "fake-refresh-token",
                    "expiry": expiry,
                    "scopes": list(scopes),
                },
            )


@pytest.fixture
def fixture_manifest() -> dict:
    return json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))


@pytest.fixture
def api_client(isolated_db, monkeypatch):
    monkeypatch.delenv("PLUGIN_STORE_URL", raising=False)
    monkeypatch.delenv("PLUGIN_STORE_PUBLIC_KEY", raising=False)
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "fake-client-id")
    monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "fake-client-secret")
    FakeGoogleOAuthStore.clear()
    main.RATE_LIMIT_STORE.clear()
    with TestClient(main.app) as client:
        yield client
    FakeGoogleOAuthStore.clear()
    main.plugin_service.restore_default_agents()


def test_grant_status_route_requires_api_key(api_client):
    resp = api_client.get("/api/plugins/vela-google-workspace/grant-status")
    assert resp.status_code in (401, 403)


def test_manifest_declares_tools_scopes_and_agent_and_rejects_violations(fixture_manifest):
    valid = validate_plugin_manifest(fixture_manifest)
    assert isinstance(valid, PluginManifest)
    assert [t.name for t in valid.tools] == list(GWORKSPACE_TOOL_NAMES)
    assert set(valid.oauth_scopes) == {GMAIL_SCOPE, CALENDAR_SCOPE}
    assert valid.agent is not None
    assert valid.agent.id == "google_workspace"

    registered_names = {t.name for t in tools_list}
    for tool_entry in valid.tools:
        assert tool_entry.name in registered_names

    unknown_tool = copy.deepcopy(fixture_manifest)
    unknown_tool["tools"][0]["name"] = "drive_delete_everything"
    with pytest.raises(ValueError, match="Unknown tool"):
        validate_plugin_manifest(unknown_tool)

    excluded_tool = copy.deepcopy(fixture_manifest)
    excluded_tool["tools"].append({"name": "webview_browser", "description": "Forbidden"})
    with pytest.raises(ValueError, match="webview_browser"):
        validate_plugin_manifest(excluded_tool)

    duplicate_tool = copy.deepcopy(fixture_manifest)
    duplicate_tool["tools"].append(copy.deepcopy(duplicate_tool["tools"][0]))
    with pytest.raises(ValueError, match="duplicate"):
        validate_plugin_manifest(duplicate_tool)

    blank_desc = copy.deepcopy(fixture_manifest)
    blank_desc["tools"][0]["description"] = "   "
    with pytest.raises(ValueError, match="non-empty"):
        validate_plugin_manifest(blank_desc)

    blank_scope = copy.deepcopy(fixture_manifest)
    blank_scope["oauth_scopes"] = ["  "]
    with pytest.raises(ValueError, match="non-empty"):
        validate_plugin_manifest(blank_scope)

    wrong_agent_binding = copy.deepcopy(fixture_manifest)
    wrong_agent_binding["agent"]["id"] = "teacher"
    with pytest.raises(ValueError, match="google_workspace"):
        validate_plugin_manifest(wrong_agent_binding)

    leaked_in_agents_list = copy.deepcopy(fixture_manifest)
    leaked_in_agents_list["agents"] = [
        {
            "id": "analyst",
            "name": "Analyst",
            "description": "Should never hold Gmail.",
            "tool_names": ["web_search", "gmail_read_emails"],
        }
    ]
    with pytest.raises(ValueError, match="google_workspace"):
        validate_plugin_manifest(leaked_in_agents_list)


def test_gworkspace_bundle_matches_core_tools_and_prompt():
    bundled = build_gworkspace_bundle()
    assert bundled.id == "vela-google-workspace"
    assert [t.name for t in bundled.tools] == list(GWORKSPACE_TOOL_NAMES)
    assert set(bundled.oauth_scopes) == {GMAIL_SCOPE, CALENDAR_SCOPE}
    assert bundled.agent is not None
    assert bundled.agent.id == "google_workspace"
    assert bundled.agent.system_prompt == AGENT_PROMPTS["google_workspace"]

    registered_names = {t.name for t in tools_list}
    for entry in bundled.tools:
        assert entry.name in registered_names

    # No other default persona may reference the four workspace tools.
    for cfg in AGENT_REGISTRY.list_agents():
        if cfg.identifier == "google_workspace":
            continue
        for ws_tool in GWORKSPACE_TOOL_NAMES:
            assert ws_tool not in cfg.tool_names, f"{cfg.identifier} must not bind {ws_tool}"


def test_catalog_exposes_gworkspace_plugin_and_grant_status(api_client):
    catalog_resp = api_client.get("/api/plugins", headers=AUTH_HEADERS)
    assert catalog_resp.status_code == 200
    plugins = catalog_resp.json()["plugins"]
    gw = next((p for p in plugins if p["id"] == "vela-google-workspace"), None)
    assert gw is not None
    assert [t["name"] for t in gw["tools"]] == list(GWORKSPACE_TOOL_NAMES)
    assert set(gw["oauth_scopes"]) == {GMAIL_SCOPE, CALENDAR_SCOPE}
    assert gw["agent"]["id"] == "google_workspace"
    assert gw["grant_status"]["granted"] is False
    assert set(gw["grant_status"]["missing_scopes"]) == {GMAIL_SCOPE, CALENDAR_SCOPE}

    missing_resp = api_client.get("/api/plugins/nonexistent/grant-status", headers=AUTH_HEADERS)
    assert missing_resp.status_code == 404

    partial = api_client.get("/api/plugins/vela-google-workspace/grant-status", headers=AUTH_HEADERS)
    assert partial.status_code == 200
    assert partial.json()["granted"] is False

    FakeGoogleOAuthStore.grant([GMAIL_SCOPE])
    gmail_only = api_client.get("/api/plugins/vela-google-workspace/grant-status", headers=AUTH_HEADERS)
    assert gmail_only.status_code == 200
    assert gmail_only.json()["granted"] is False
    assert gmail_only.json()["missing_scopes"] == [CALENDAR_SCOPE]

    FakeGoogleOAuthStore.grant([GMAIL_SCOPE, CALENDAR_SCOPE])
    granted = api_client.get("/api/plugins/vela-google-workspace/grant-status", headers=AUTH_HEADERS)
    assert granted.status_code == 200
    assert granted.json()["granted"] is True
    assert granted.json()["missing_scopes"] == []


def test_tools_manifest_hides_workspace_tools_without_oauth_grant(api_client):
    # No OAuth token -> all four workspace tools hidden at resolution time.
    no_grant = api_client.get("/api/tools/manifest?agent_id=google_workspace", headers=AUTH_HEADERS)
    assert no_grant.status_code == 200
    assert no_grant.headers.get("cache-control") == "no-store"
    names_none = {t["name"] for t in no_grant.json()["tools"]}
    assert not (names_none & set(GWORKSPACE_TOOL_NAMES))

    # Partial grant (Gmail only) -> Gmail tools visible, Calendar tools hidden.
    FakeGoogleOAuthStore.grant([GMAIL_SCOPE])
    partial = api_client.get("/api/tools/manifest?agent_id=google_workspace", headers=AUTH_HEADERS)
    assert partial.status_code == 200
    names_partial = {t["name"] for t in partial.json()["tools"]}
    assert {"gmail_send_email", "gmail_read_emails"}.issubset(names_partial)
    assert not (names_partial & {"calendar_list_events", "calendar_create_event"})

    # Full grant -> all four workspace tools visible.
    FakeGoogleOAuthStore.grant([GMAIL_SCOPE, CALENDAR_SCOPE])
    full = api_client.get("/api/tools/manifest?agent_id=google_workspace", headers=AUTH_HEADERS)
    assert full.status_code == 200
    names_full = {t["name"] for t in full.json()["tools"]}
    assert set(GWORKSPACE_TOOL_NAMES).issubset(names_full)


def test_tools_invoke_rejects_unbound_agents_and_missing_oauth_token(api_client, monkeypatch):
    with get_db_session() as session:
        pa_conv = DBClient(session).create_client_conversation(
            title="PA thread", agent="personal assistant", source="android_client"
        )
        gw_conv = DBClient(session).create_client_conversation(
            title="GW thread", agent="google_workspace", source="android_client"
        )
        pa_conv_id = pa_conv.id
        gw_conv_id = gw_conv.id

    FakeGoogleOAuthStore.grant([GMAIL_SCOPE, CALENDAR_SCOPE])

    # Conversation owned by personal assistant cannot invoke gmail_read_emails.
    unbound_resp = api_client.post(
        "/api/tools/invoke",
        headers=AUTH_HEADERS,
        json={
            "conversation_id": pa_conv_id,
            "tool_name": "gmail_read_emails",
            "arguments": {"max_results": 5, "conversation_id": pa_conv_id},
            "request_id": "req-unbound-pa-1",
        },
    )
    assert unbound_resp.status_code == 200
    unbound_data = unbound_resp.json()
    assert unbound_data["status"] == "error"
    assert unbound_data["error"]["code"] == "AGENT_NOT_AUTHORIZED"

    # Unknown conversation without explicit agent_id fails closed for workspace tools.
    no_agent_resp = api_client.post(
        "/api/tools/invoke",
        headers=AUTH_HEADERS,
        json={
            "conversation_id": "missing-conv-id",
            "tool_name": "calendar_list_events",
            "arguments": {"max_results": 5, "conversation_id": "missing-conv-id"},
            "request_id": "req-unbound-missing-1",
        },
    )
    assert no_agent_resp.status_code == 200
    assert no_agent_resp.json()["status"] == "error"
    assert no_agent_resp.json()["error"]["code"] == "AGENT_NOT_AUTHORIZED"

    # Bound google_workspace agent without OAuth token gets a clear AUTH_REQUIRED error.
    FakeGoogleOAuthStore.clear()
    missing_tok_resp = api_client.post(
        "/api/tools/invoke",
        headers=AUTH_HEADERS,
        json={
            "conversation_id": gw_conv_id,
            "tool_name": "gmail_read_emails",
            "arguments": {"max_results": 5, "conversation_id": gw_conv_id},
            "request_id": "req-missing-token-1",
        },
    )
    assert missing_tok_resp.status_code == 200
    missing_tok_data = missing_tok_resp.json()
    assert missing_tok_data["status"] == "error"
    assert missing_tok_data["error"]["code"] == "AUTH_REQUIRED"
    assert "Google Workspace" in missing_tok_data["error"]["message"]

    # Bound google_workspace agent with full grant succeeds against a faked Google service.
    FakeGoogleOAuthStore.grant([GMAIL_SCOPE, CALENDAR_SCOPE])
    fake_service = MagicMock()
    fake_service.users.return_value.messages.return_value.list.return_value.execute.return_value = {
        "messages": []
    }
    monkeypatch.setattr(
        "tools.gmail.get_authenticated_service",
        lambda api_name, conversation_id, api_version="v1": (fake_service, None),
    )
    ok_resp = api_client.post(
        "/api/tools/invoke",
        headers=AUTH_HEADERS,
        json={
            "conversation_id": gw_conv_id,
            "tool_name": "gmail_read_emails",
            "arguments": {"max_results": 5, "conversation_id": gw_conv_id},
            "request_id": "req-authorized-gw-1",
        },
    )
    assert ok_resp.status_code == 200
    ok_data = ok_resp.json()
    assert ok_data["status"] == "success"
    assert "No emails found" in ok_data["result"]


def test_graph_tool_resolution_disables_workspace_tools_without_grant(isolated_db, monkeypatch):
    from agent.graph import resolve_agent_tools

    monkeypatch.setenv("GOOGLE_CLIENT_ID", "fake-client-id")
    monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "fake-client-secret")
    FakeGoogleOAuthStore.clear()

    tools_without = {t.name for t in resolve_agent_tools("google_workspace")}
    assert not (tools_without & set(GWORKSPACE_TOOL_NAMES))

    FakeGoogleOAuthStore.grant([GMAIL_SCOPE, CALENDAR_SCOPE])
    tools_with = {t.name for t in resolve_agent_tools("google_workspace")}
    assert set(GWORKSPACE_TOOL_NAMES).issubset(tools_with)


@pytest.mark.asyncio
async def test_configured_agent_filtered_to_empty_does_not_get_fallback_tools(isolated_db, monkeypatch):
    from agent.graph import _invoke_chatbot_llm
    from agent.registry import AgentConfig

    monkeypatch.setenv("GOOGLE_CLIENT_ID", "fake-client-id")
    monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "fake-client-secret")
    FakeGoogleOAuthStore.clear()

    snapshot = AGENT_REGISTRY.capture_snapshot()
    try:
        AGENT_REGISTRY.register(
            AgentConfig(
                identifier="google_workspace",
                display_name="Narrow Workspace",
                description="Gmail only",
                prompt_instructions="Narrow",
                compact_prompt_instructions="<persona><role>Narrow</role></persona>",
                tool_names=["gmail_read_emails"],
            )
        )
        fake_llm = MagicMock()
        bind_mock = MagicMock(return_value=fake_llm)
        fake_llm.bind_tools = bind_mock

        async def _empty_stream(_messages):
            if False:
                yield None

        fake_llm.astream = _empty_stream
        monkeypatch.setattr("agent.graph.get_llm", lambda: fake_llm)

        await _invoke_chatbot_llm(
            {"messages": [], "agent": "google_workspace", "db_conv_id": "conv-123"},
            "sys",
        )
        bind_mock.assert_not_called()
    finally:
        AGENT_REGISTRY.restore_snapshot(snapshot)


def test_tools_invoke_rejects_request_id_tool_mismatch(api_client, monkeypatch):
    with get_db_session() as session:
        gw_conv = DBClient(session).create_client_conversation(
            title="GW replay", agent="google_workspace", source="android_client"
        )
        gw_conv_id = gw_conv.id

    FakeGoogleOAuthStore.grant([GMAIL_SCOPE, CALENDAR_SCOPE])
    fake_service = MagicMock()
    fake_service.users.return_value.messages.return_value.list.return_value.execute.return_value = {
        "messages": []
    }
    monkeypatch.setattr(
        "tools.gmail.get_authenticated_service",
        lambda api_name, conversation_id, api_version="v1": (fake_service, None),
    )
    first = api_client.post(
        "/api/tools/invoke",
        headers=AUTH_HEADERS,
        json={
            "conversation_id": gw_conv_id,
            "tool_name": "gmail_read_emails",
            "arguments": {"max_results": 5, "conversation_id": gw_conv_id},
            "request_id": "req-replay-conflict-1",
        },
    )
    assert first.status_code == 200
    assert first.json()["status"] == "success"

    spoofed = api_client.post(
        "/api/tools/invoke",
        headers=AUTH_HEADERS,
        json={
            "conversation_id": gw_conv_id,
            "tool_name": "web_search",
            "arguments": {"query": "leak"},
            "request_id": "req-replay-conflict-1",
        },
    )
    assert spoofed.status_code == 200
    assert spoofed.json()["status"] == "error"
    assert spoofed.json()["error"]["code"] == "REQUEST_ID_CONFLICT"


def test_graph_tool_node_blocks_unbound_and_grantless_workspace_calls(isolated_db, monkeypatch):
    from langchain_core.messages import AIMessage
    from langgraph.graph import StateGraph

    from agent.graph import get_tool_node
    from agent.state import AgentState
    from utils.auth_gate import AUTH_REQUIRED, ensure_google_auth

    monkeypatch.setenv("GOOGLE_CLIENT_ID", "fake-client-id")
    monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "fake-client-secret")
    monkeypatch.delenv("VELA_EVAL_MODE", raising=False)
    monkeypatch.delenv("VELA_TOOL_MODE", raising=False)

    graph_builder = StateGraph(AgentState)
    graph_builder.add_node("tools", get_tool_node())
    graph_builder.set_entry_point("tools")
    graph_builder.set_finish_point("tools")
    tool_graph = graph_builder.compile()

    FakeGoogleOAuthStore.grant([GMAIL_SCOPE, CALENDAR_SCOPE])

    unbound_res = tool_graph.invoke(
        {
            "agent": "personal assistant",
            "messages": [
                AIMessage(
                    content="",
                    tool_calls=[
                        {"id": "call-pa-1", "name": "gmail_read_emails", "args": {"max_results": 1}}
                    ],
                )
            ],
        }
    )
    pa_payload = json.loads(unbound_res["messages"][-1].content)
    assert pa_payload["status"] == "error"
    assert pa_payload["code"] == "AGENT_NOT_AUTHORIZED"

    FakeGoogleOAuthStore.clear()
    grantless_res = tool_graph.invoke(
        {
            "agent": "google_workspace",
            "messages": [
                AIMessage(
                    content="",
                    tool_calls=[
                        {"id": "call-gw-1", "name": "gmail_read_emails", "args": {"max_results": 1}}
                    ],
                )
            ],
        }
    )
    gw_payload = json.loads(grantless_res["messages"][-1].content)
    assert gw_payload["status"] == "error"
    assert gw_payload["code"] == "AUTH_REQUIRED"

    FakeGoogleOAuthStore.grant([GMAIL_SCOPE])
    with get_db_session() as session:
        creds = ensure_google_auth("conv-scope-check", DBClient(session), scopes=[CALENDAR_SCOPE])
    assert creds is AUTH_REQUIRED
