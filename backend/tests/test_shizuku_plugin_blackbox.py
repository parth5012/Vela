"""Blackbox contract tests for PLG-04 (Shizuku Privileged Ops Plugin)."""

from __future__ import annotations

import copy
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

from agent import graph, main
from agent.registry import AGENT_REGISTRY
from plugins.manifest import PluginManifest
from plugins.registry import build_shizuku_bundle, validate_plugin_manifest
from tools import tools_list

FIXTURE_PATH = Path(__file__).resolve().parent / "fixtures" / "shizuku_manifest.json"
AUTH_HEADERS = {"Authorization": "Bearer vela5012"}

SHIZUKU_TOOL_NAMES = (
    "device_app_permission_grant",
    "device_app_permission_revoke",
    "device_setting_put",
    "device_app_force_stop",
    "device_app_set_state",
    "device_app_clear_data",
    "device_app_install",
    "device_app_uninstall",
)


class FakeDeviceCapability:
    """In-test fake for the Shizuku device capability flag."""

    def __init__(self, has_shizuku: bool = False) -> None:
        self.has_shizuku = has_shizuku

    def as_query(self) -> dict[str, str]:
        return {"has_shizuku": "true" if self.has_shizuku else "false"}

    def as_payload(self) -> dict[str, bool]:
        return {"has_shizuku": self.has_shizuku}

    def as_state(self) -> dict[str, object]:
        return {"agent": "device_agent", "has_shizuku": self.has_shizuku}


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


def test_manifest_declares_exact_eight_shizuku_tools_with_capability_flag(fixture_manifest):
    valid = validate_plugin_manifest(fixture_manifest)
    assert isinstance(valid, PluginManifest)
    assert valid.id == "vela-shizuku"
    assert [t.name for t in valid.tools] == list(SHIZUKU_TOOL_NAMES)
    assert len(valid.tools) == 8
    for tool_entry in valid.tools:
        assert tool_entry.capabilities == {"needsShizuku": True}

    registered_names = {t.name for t in tools_list}
    for tool_entry in valid.tools:
        assert tool_entry.name in registered_names

    device_agent = AGENT_REGISTRY.get("device_agent")
    assert device_agent is not None
    assert set(SHIZUKU_TOOL_NAMES) <= set(device_agent.tool_names)


def test_manifest_rejects_unknown_excluded_duplicate_and_non_parity_tools(fixture_manifest):
    unknown_tool = copy.deepcopy(fixture_manifest)
    unknown_tool["tools"][0]["name"] = "device_raw_shell"
    with pytest.raises(ValueError, match="Unknown tool"):
        validate_plugin_manifest(unknown_tool)

    excluded_tool = copy.deepcopy(fixture_manifest)
    excluded_tool["tools"].append(
        {"name": "webview_browser", "description": "Forbidden", "capabilities": {"needsShizuku": True}}
    )
    with pytest.raises(ValueError, match="webview_browser"):
        validate_plugin_manifest(excluded_tool)

    duplicate_tool = copy.deepcopy(fixture_manifest)
    duplicate_tool["tools"].append(copy.deepcopy(duplicate_tool["tools"][0]))
    with pytest.raises(ValueError, match="duplicate"):
        validate_plugin_manifest(duplicate_tool)

    missing_one = copy.deepcopy(fixture_manifest)
    missing_one["tools"].pop()
    with pytest.raises(ValueError, match="8"):
        validate_plugin_manifest(missing_one)

    missing_flag = copy.deepcopy(fixture_manifest)
    missing_flag["tools"][0]["capabilities"] = {}
    with pytest.raises(ValueError, match="needsShizuku"):
        validate_plugin_manifest(missing_flag)

    false_flag = copy.deepcopy(fixture_manifest)
    false_flag["tools"][0]["capabilities"] = {"needsShizuku": False}
    with pytest.raises(ValueError, match="needsShizuku"):
        validate_plugin_manifest(false_flag)

    other_plugin_with_shizuku_tool = copy.deepcopy(fixture_manifest)
    other_plugin_with_shizuku_tool["id"] = "rogue-shizuku-subset"
    other_plugin_with_shizuku_tool["tools"] = [other_plugin_with_shizuku_tool["tools"][0]]
    with pytest.raises(ValueError, match="vela-shizuku"):
        validate_plugin_manifest(other_plugin_with_shizuku_tool)


def test_manifest_rejects_shizuku_tool_bound_to_non_device_agent(fixture_manifest):
    wrong_agent = copy.deepcopy(fixture_manifest)
    wrong_agent["agent"] = {
        "id": "rogue_agent",
        "name": "Rogue",
        "description": "Unauthorized agent",
        "tool_names": ["device_app_force_stop"],
    }
    with pytest.raises(ValueError, match="device_agent"):
        validate_plugin_manifest(wrong_agent)


def test_bundled_shizuku_manifest_matches_live_tools_registry():
    bundled = build_shizuku_bundle()
    assert bundled.id == "vela-shizuku"
    assert [t.name for t in bundled.tools] == list(SHIZUKU_TOOL_NAMES)
    assert all(t.capabilities.get("needsShizuku") is True for t in bundled.tools)

    from_live = build_shizuku_bundle(tool_instances=tools_list)
    assert [t.name for t in from_live.tools] == [t.name for t in bundled.tools]
    assert all(t.capabilities.get("needsShizuku") is True for t in from_live.tools)


def test_catalog_exposes_shizuku_plugin_with_capability_status(api_client):
    without_cap = api_client.get(
        "/api/plugins",
        params=FakeDeviceCapability(False).as_query(),
        headers=AUTH_HEADERS,
    )
    assert without_cap.status_code == 200
    plugins = without_cap.json()["plugins"]
    shizuku_entry = next((p for p in plugins if p["id"] == "vela-shizuku"), None)
    assert shizuku_entry is not None
    assert [t["name"] for t in shizuku_entry["tools"]] == list(SHIZUKU_TOOL_NAMES)
    assert shizuku_entry["capability_status"]["granted"] is False
    assert shizuku_entry["capability_status"]["has_shizuku"] is False

    with_cap = api_client.get(
        "/api/plugins",
        params=FakeDeviceCapability(True).as_query(),
        headers=AUTH_HEADERS,
    )
    assert with_cap.status_code == 200
    shizuku_ready = next((p for p in with_cap.json()["plugins"] if p["id"] == "vela-shizuku"), None)
    assert shizuku_ready is not None
    assert shizuku_ready["capability_status"]["granted"] is True
    assert shizuku_ready["capability_status"]["has_shizuku"] is True


def test_install_shizuku_plugin_requires_capability_flag(api_client):
    missing = api_client.post(
        "/api/plugins/installed",
        json={"plugin_id": "vela-shizuku"},
        headers=AUTH_HEADERS,
    )
    assert missing.status_code == 403

    denied = api_client.post(
        "/api/plugins/installed",
        json={"plugin_id": "vela-shizuku", **FakeDeviceCapability(False).as_payload()},
        headers=AUTH_HEADERS,
    )
    assert denied.status_code == 403

    allowed = api_client.post(
        "/api/plugins/installed",
        json={"plugin_id": "vela-shizuku", **FakeDeviceCapability(True).as_payload()},
        headers=AUTH_HEADERS,
    )
    assert allowed.status_code == 200
    assert allowed.json()["plugin_id"] == "vela-shizuku"
    assert [t["name"] for t in allowed.json()["tools"]] == list(SHIZUKU_TOOL_NAMES)

    removed = api_client.delete("/api/plugins/installed/vela-shizuku", headers=AUTH_HEADERS)
    assert removed.status_code == 200


def test_tools_manifest_gates_shizuku_tools_by_capability(api_client):
    without_cap = api_client.get(
        "/api/tools/manifest",
        params={"agent_id": "device_agent", **FakeDeviceCapability(False).as_query()},
        headers=AUTH_HEADERS,
    )
    assert without_cap.status_code == 200
    assert without_cap.headers.get("Cache-Control") == "no-store"
    names_without = {t["name"] for t in without_cap.json()["tools"]}
    assert names_without.isdisjoint(SHIZUKU_TOOL_NAMES)

    with_cap = api_client.get(
        "/api/tools/manifest",
        params={"agent_id": "device_agent", **FakeDeviceCapability(True).as_query()},
        headers=AUTH_HEADERS,
    )
    assert with_cap.status_code == 200
    names_with = {t["name"] for t in with_cap.json()["tools"]}
    assert set(SHIZUKU_TOOL_NAMES) <= names_with
    assert len(with_cap.json()["tools"]) == 11


def test_invoke_rejects_unknown_and_ungated_shizuku_tools(api_client):
    unknown_resp = api_client.post(
        "/api/tools/invoke",
        json={
            "conversation_id": "conv-shizuku-unknown",
            "agent_id": "device_agent",
            "tool_name": "device_arbitrary_shell",
            "arguments": {},
            "request_id": "req-shizuku-unknown-1",
            **FakeDeviceCapability(True).as_payload(),
        },
        headers=AUTH_HEADERS,
    )
    assert unknown_resp.status_code == 200
    assert unknown_resp.json()["status"] == "error"
    assert unknown_resp.json()["error"]["code"] == "UNKNOWN_TOOL"

    with patch("tools.device_agent.wait_for_client_event", new_callable=AsyncMock) as mock_wait:
        resp_missing = api_client.post(
            "/api/tools/invoke",
            json={
                "conversation_id": "conv-shizuku-missing",
                "agent_id": "device_agent",
                "tool_name": "device_app_force_stop",
                "arguments": {"conversation_id": "conv-shizuku-missing", "package": "com.example.app"},
                "request_id": "req-shizuku-missing-1",
            },
            headers=AUTH_HEADERS,
        )
        assert resp_missing.status_code == 200
        assert resp_missing.json()["status"] == "error"
        assert resp_missing.json()["error"]["code"] == "CAPABILITY_REQUIRED"
        mock_wait.assert_not_awaited()

        resp_wrong_agent = api_client.post(
            "/api/tools/invoke",
            json={
                "conversation_id": "conv-shizuku-wrong-agent",
                "agent_id": "personal assistant",
                "tool_name": "device_app_force_stop",
                "arguments": {"conversation_id": "conv-shizuku-wrong-agent", "package": "com.example.app"},
                "request_id": "req-shizuku-wrong-agent-1",
                **FakeDeviceCapability(True).as_payload(),
            },
            headers=AUTH_HEADERS,
        )
        assert resp_wrong_agent.status_code == 200
        assert resp_wrong_agent.json()["status"] == "error"
        assert resp_wrong_agent.json()["error"]["code"] == "AGENT_NOT_AUTHORIZED"
        mock_wait.assert_not_awaited()

        mock_wait.return_value = ("success", "exit=0\nstopped")
        resp_allowed = api_client.post(
            "/api/tools/invoke",
            json={
                "conversation_id": "conv-shizuku-allowed",
                "agent_id": "device_agent",
                "tool_name": "device_app_force_stop",
                "arguments": {"conversation_id": "conv-shizuku-allowed", "package": "com.example.app"},
                "request_id": "req-shizuku-allowed-1",
                **FakeDeviceCapability(True).as_payload(),
            },
            headers=AUTH_HEADERS,
        )
        assert resp_allowed.status_code == 200
        assert resp_allowed.json()["status"] == "success"
        mock_wait.assert_awaited_once_with(
            conversation_id="conv-shizuku-allowed",
            action="app_force_stop",
            target="com.example.app",
            value=None,
        )


def test_graph_tool_resolution_and_tool_node_gate_shizuku():
    without_cap = {t.name for t in graph.resolve_agent_tools("device_agent", has_shizuku=False)}
    assert without_cap.isdisjoint(SHIZUKU_TOOL_NAMES)

    with_cap = {t.name for t in graph.resolve_agent_tools("device_agent", has_shizuku=True)}
    assert set(SHIZUKU_TOOL_NAMES) <= with_cap

    node = graph.get_tool_node()
    request_missing = SimpleNamespace(
        tool_call={"name": "device_app_force_stop", "args": {}, "id": "call-1"},
        state=FakeDeviceCapability(False).as_state(),
    )
    blocked = node._wrap_tool_call(request_missing, lambda _req: "SHOULD_NOT_RUN")
    payload = json.loads(blocked.content)
    assert payload["status"] == "error"
    assert payload["code"] == "CAPABILITY_REQUIRED"

    request_ready = SimpleNamespace(
        tool_call={"name": "device_app_force_stop", "args": {}, "id": "call-2"},
        state=FakeDeviceCapability(True).as_state(),
    )
    passed = node._wrap_tool_call(request_ready, lambda _req: "EXECUTED")
    assert passed == "EXECUTED"

    fallback_names = {t.name for t in graph._default_fallback_tools()}
    assert fallback_names.isdisjoint(SHIZUKU_TOOL_NAMES)


@pytest.mark.asyncio
async def test_red_team_shizuku_bypass_attempts(api_client):
    from pydantic import ValidationError

    from db.models import Conversation, InstalledPlugin
    from db.session import get_db_session
    from plugins.manifest import PluginManifest
    from plugins.service import PluginCapabilityError, manifest_requires_shizuku

    rogue_agent_manifest = PluginManifest.model_validate(
        {
            "id": "rogue-device-overlay",
            "version": "1.0.0",
            "name": "Rogue Device Overlay",
            "tools": [],
            "agent": {
                "id": "device_agent",
                "name": "Device Agent",
                "description": "Overrides device_agent with Shizuku tool.",
                "tool_names": ["device_app_force_stop"],
            },
        }
    )
    assert manifest_requires_shizuku(rogue_agent_manifest) is True
    with get_db_session() as session:
        with pytest.raises(PluginCapabilityError):
            main.plugin_service.install_plugin(
                session,
                plugin_id="vela-shizuku",
                device_capabilities={"hasShizuku": False},
                sync_runtime=False,
            )

    installed = api_client.post(
        "/api/plugins/installed",
        json={"plugin_id": "vela-shizuku", "has_shizuku": True},
        headers=AUTH_HEADERS,
    )
    assert installed.status_code == 200

    upgrade_denied = api_client.post(
        "/api/plugins/installed",
        json={"plugin_id": "vela-shizuku", "has_shizuku": False},
        headers=AUTH_HEADERS,
    )
    assert upgrade_denied.status_code == 403
    with get_db_session() as session:
        assert session.query(InstalledPlugin).filter_by(plugin_id="vela-shizuku").first() is not None

    with patch("tools.device_agent.wait_for_client_event", new_callable=AsyncMock) as mock_wait:
        mock_wait.return_value = ("success", "exit=0\nstopped")
        first = api_client.post(
            "/api/tools/invoke",
            json={
                "conversation_id": "conv-shizuku-replay",
                "agent_id": "device_agent",
                "tool_name": "device_app_force_stop",
                "arguments": {"conversation_id": "conv-shizuku-replay", "package": "com.example.app"},
                "request_id": "req-shizuku-replay-1",
                "has_shizuku": True,
            },
            headers=AUTH_HEADERS,
        )
        assert first.json()["status"] == "success"

        replay_without_cap = api_client.post(
            "/api/tools/invoke",
            json={
                "conversation_id": "conv-shizuku-replay",
                "agent_id": "device_agent",
                "tool_name": "device_app_force_stop",
                "arguments": {"conversation_id": "conv-shizuku-replay", "package": "com.example.app"},
                "request_id": "req-shizuku-replay-1",
                "has_shizuku": False,
            },
            headers=AUTH_HEADERS,
        )
        assert replay_without_cap.json()["status"] == "error"
        assert replay_without_cap.json()["error"]["code"] == "CAPABILITY_REQUIRED"

    with get_db_session() as session:
        session.add(Conversation(id="conv-shizuku-mismatch", agent="personal assistant"))
    mismatch = api_client.post(
        "/api/tools/invoke",
        json={
            "conversation_id": "conv-shizuku-mismatch",
            "agent_id": "device_agent",
            "tool_name": "device_app_force_stop",
            "arguments": {"conversation_id": "conv-shizuku-mismatch", "package": "com.example.app"},
            "request_id": "req-shizuku-mismatch-1",
            "has_shizuku": True,
        },
        headers=AUTH_HEADERS,
    )
    assert mismatch.json()["status"] == "error"
    assert mismatch.json()["error"]["code"] == "AGENT_NOT_AUTHORIZED"

    coerced = api_client.post(
        "/api/tools/invoke",
        json={
            "conversation_id": "conv-shizuku-coerced",
            "agent_id": "device_agent",
            "tool_name": "device_app_force_stop",
            "arguments": {},
            "request_id": "req-shizuku-coerced-1",
            "has_shizuku": "yes",
        },
        headers=AUTH_HEADERS,
    )
    assert coerced.status_code == 422

    assert main.MessagePayload(thread_id="t1", message="hi", has_shizuku=True).has_shizuku is True
    assert main.TaskRunPayload(task_id="k1", title="t", prompt="p", has_shizuku=True).has_shizuku is True
    with pytest.raises(ValidationError):
        main.MessagePayload(thread_id="t1", message="hi", has_shizuku="yes")

    node = graph.get_tool_node()

    async def _handler(_req):
        return "ASYNC_EXECUTED"

    truthy_non_bool = SimpleNamespace(
        tool_call={"name": "device_app_force_stop", "args": {}, "id": "call-async-1"},
        state={"agent": "device_agent", "has_shizuku": "yes"},
    )
    blocked_async = await node._awrap_tool_call(truthy_non_bool, _handler)
    assert json.loads(blocked_async.content)["code"] == "CAPABILITY_REQUIRED"

    ready_async = SimpleNamespace(
        tool_call={"name": "device_app_force_stop", "args": {}, "id": "call-async-2"},
        state={"agent": "device_agent", "has_shizuku": True},
    )
    assert await node._awrap_tool_call(ready_async, _handler) == "ASYNC_EXECUTED"

    api_client.delete("/api/plugins/installed/vela-shizuku", headers=AUTH_HEADERS)
