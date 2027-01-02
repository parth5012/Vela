"""Blackbox contract tests for PLG-07 (Device Agent Plugin)."""

from __future__ import annotations

import ast
import copy
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

from agent import graph, main
from agent.registry import AGENT_PROMPTS, AGENT_REGISTRY
from plugins.manifest import PluginManifest
from plugins.registry import build_device_agent_bundle, validate_plugin_manifest
from tools import device_agent as device_agent_module
from tools import tools_list

FIXTURE_PATH = Path(__file__).resolve().parent / "fixtures" / "device_agent_manifest.json"
BACKEND_DIR = Path(__file__).resolve().parent.parent
AUTH_HEADERS = {"Authorization": "Bearer vela5012"}

NON_SHIZUKU_DEVICE_TOOLS = (
    "device_screen_read",
    "device_tap",
    "device_type",
    "device_scroll",
    "device_swipe",
    "device_press_key",
    "device_open_app",
    "device_set_volume",
    "device_screenshot",
    "device_info",
)

SHIZUKU_DEVICE_TOOLS = (
    "device_app_permission_grant",
    "device_app_permission_revoke",
    "device_setting_put",
    "device_app_force_stop",
    "device_app_set_state",
    "device_app_clear_data",
    "device_app_install",
    "device_app_uninstall",
)

MEDIUM_TIER_SHIZUKU_TOOLS = frozenset({"device_setting_put"})
HIGH_TIER_SHIZUKU_TOOLS = frozenset(SHIZUKU_DEVICE_TOOLS) - MEDIUM_TIER_SHIZUKU_TOOLS


class FakePendingTasksTransport:
    """In-test fake replacing wait_for_client_event without touching pending_tasks.py."""

    def __init__(self, status: str = "success", result: str = "ok") -> None:
        self.status = status
        self.result = result
        self.calls: list[dict[str, object]] = []

    async def wait_for_client_event(
        self,
        conversation_id: str,
        action: str | None = None,
        target: str | None = None,
        value: str | None = None,
        **_kwargs: object,
    ) -> tuple[str, str]:
        self.calls.append(
            {
                "conversation_id": conversation_id,
                "action": action,
                "target": target,
                "value": value,
            }
        )
        return self.status, self.result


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


def test_manifest_declares_non_shizuku_device_tools_and_17_agent_tools(fixture_manifest):
    valid = validate_plugin_manifest(fixture_manifest)
    assert isinstance(valid, PluginManifest)
    assert valid.id == "vela-device-agent"
    assert valid.permission_tier == "low"
    assert [t.name for t in valid.tools] == list(NON_SHIZUKU_DEVICE_TOOLS)
    assert len(valid.tools) == 10
    for tool_entry in valid.tools:
        assert tool_entry.permission_tier == "low"
        assert tool_entry.capabilities == {"deviceAction": True}
        assert tool_entry.name not in SHIZUKU_DEVICE_TOOLS

    assert valid.agent is not None
    assert valid.agent.id == "device_agent"
    assert len(valid.agent.tool_names) == 17
    registry_agent = AGENT_REGISTRY.get("device_agent")
    assert registry_agent is not None
    assert valid.agent.tool_names == list(registry_agent.tool_names)
    assert valid.agent.system_prompt == AGENT_PROMPTS["device_agent"]

    registered_names = {t.name for t in tools_list}
    for tool_name in (*NON_SHIZUKU_DEVICE_TOOLS, *SHIZUKU_DEVICE_TOOLS):
        assert tool_name in registered_names


def test_manifest_rejects_unknown_excluded_shizuku_and_invalid_tier(fixture_manifest):
    unknown_tool = copy.deepcopy(fixture_manifest)
    unknown_tool["tools"][0]["name"] = "device_teleport"
    with pytest.raises(ValueError, match="Unknown tool"):
        validate_plugin_manifest(unknown_tool)

    excluded_tool = copy.deepcopy(fixture_manifest)
    excluded_tool["tools"].append(
        {
            "name": "webview_browser",
            "description": "Excluded",
            "permission_tier": "low",
            "capabilities": {"deviceAction": True},
        }
    )
    with pytest.raises(ValueError, match="webview_browser"):
        validate_plugin_manifest(excluded_tool)

    shizuku_tool = copy.deepcopy(fixture_manifest)
    shizuku_tool["tools"].append(
        {
            "name": "device_app_force_stop",
            "description": "Owned by PLG-04",
            "permission_tier": "high",
            "capabilities": {"needsShizuku": True},
        }
    )
    with pytest.raises(ValueError, match="vela-shizuku"):
        validate_plugin_manifest(shizuku_tool)

    duplicate_tool = copy.deepcopy(fixture_manifest)
    duplicate_tool["tools"].append(copy.deepcopy(duplicate_tool["tools"][0]))
    with pytest.raises(ValueError, match="duplicate"):
        validate_plugin_manifest(duplicate_tool)

    missing_tool = copy.deepcopy(fixture_manifest)
    missing_tool["tools"].pop()
    with pytest.raises(ValueError, match="10"):
        validate_plugin_manifest(missing_tool)

    invalid_tier = copy.deepcopy(fixture_manifest)
    invalid_tier["permission_tier"] = "root"
    with pytest.raises(ValueError):
        validate_plugin_manifest(invalid_tier)

    invalid_tool_tier = copy.deepcopy(fixture_manifest)
    invalid_tool_tier["tools"][0]["permission_tier"] = "admin"
    with pytest.raises(ValueError):
        validate_plugin_manifest(invalid_tool_tier)

    missing_agent_tool = copy.deepcopy(fixture_manifest)
    missing_agent_tool["agent"]["tool_names"].pop()
    with pytest.raises(ValueError, match="17"):
        validate_plugin_manifest(missing_agent_tool)

    wrong_agent_id = copy.deepcopy(fixture_manifest)
    wrong_agent_id["agent"]["id"] = "other_agent"
    with pytest.raises(ValueError, match="device_agent"):
        validate_plugin_manifest(wrong_agent_id)

    extra_agents = copy.deepcopy(fixture_manifest)
    extra_agents["agents"] = [
        {
            **copy.deepcopy(fixture_manifest["agent"]),
            "id": "extra_agent",
            "tool_names": ["device_screen_read"],
        }
    ]
    with pytest.raises(ValueError, match="agents\\[\\]"):
        validate_plugin_manifest(extra_agents)


def test_build_device_agent_bundle_from_snapshot_and_live_objects(fixture_manifest):
    bundled = build_device_agent_bundle()
    assert bundled.model_dump(by_alias=True) == validate_plugin_manifest(fixture_manifest).model_dump(
        by_alias=True
    )

    live = build_device_agent_bundle(
        version="1.2.3",
        tool_instances=tools_list,
        agent_config=AGENT_REGISTRY.get("device_agent"),
        prompts=AGENT_PROMPTS,
    )
    assert live.version == "1.2.3"
    assert [t.name for t in live.tools] == list(NON_SHIZUKU_DEVICE_TOOLS)
    assert live.agent is not None
    assert len(live.agent.tool_names) == 17
    assert live.agent.system_prompt == AGENT_PROMPTS["device_agent"]

    with pytest.raises(ValueError, match="Both tool_instances and agent_config"):
        build_device_agent_bundle(tool_instances=tools_list)

    with pytest.raises(ValueError, match="device_screen_read"):
        build_device_agent_bundle(
            tool_instances=[t for t in tools_list if t.name != "device_screen_read"],
            agent_config=AGENT_REGISTRY.get("device_agent"),
            prompts=AGENT_PROMPTS,
        )


def test_resolve_agent_tools_respects_permission_tier():
    vision_llm = SimpleNamespace(model="gpt-4o")
    with patch.object(graph, "_get_llm", return_value=vision_llm):
        low_names = {
            t.name
            for t in graph.resolve_agent_tools(
                "device_agent", has_shizuku=True, permission_tier="low"
            )
        }
        assert low_names == set(NON_SHIZUKU_DEVICE_TOOLS)

        med_names = {
            t.name
            for t in graph.resolve_agent_tools(
                "device_agent", has_shizuku=True, permission_tier="medium"
            )
        }
        assert med_names == set(NON_SHIZUKU_DEVICE_TOOLS) | MEDIUM_TIER_SHIZUKU_TOOLS
        assert not (med_names & HIGH_TIER_SHIZUKU_TOOLS)

        high_names = {
            t.name
            for t in graph.resolve_agent_tools(
                "device_agent", has_shizuku=True, permission_tier="high"
            )
        }
        assert high_names == set(NON_SHIZUKU_DEVICE_TOOLS) | set(SHIZUKU_DEVICE_TOOLS)

        with pytest.raises(ValueError, match="permission_tier"):
            graph.resolve_agent_tools("device_agent", has_shizuku=True, permission_tier="root")

        effective_low = {
            t.name
            for t in graph._effective_agent_tools(
                "device_agent", has_shizuku=True, permission_tier="low"
            )
        }
        assert effective_low == set(NON_SHIZUKU_DEVICE_TOOLS)


@pytest.mark.asyncio
async def test_pending_tasks_transport_untouched_via_fake():
    fake = FakePendingTasksTransport(status="success", result="hierarchy-json")
    with patch.object(
        device_agent_module,
        "wait_for_client_event",
        new=AsyncMock(side_effect=fake.wait_for_client_event),
    ):
        output = await device_agent_module.device_screen_read.ainvoke(
            {"conversation_id": "conv-plg-07"}
        )

    assert output == "hierarchy-json"
    assert fake.calls == [
        {"conversation_id": "conv-plg-07", "action": "screen_read", "target": None, "value": None}
    ]

    plugins_dir = BACKEND_DIR / "plugins"
    for py_file in plugins_dir.rglob("*.py"):
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    assert "pending_tasks" not in alias.name
            elif isinstance(node, ast.ImportFrom) and node.module:
                assert "pending_tasks" not in node.module


def test_http_catalog_install_permission_status_and_manifest_tier_filter(api_client):
    catalog_res = api_client.get("/api/plugins", headers=AUTH_HEADERS)
    assert catalog_res.status_code == 200
    plugins = catalog_res.json()["plugins"]
    entry = next((item for item in plugins if item["id"] == "vela-device-agent"), None)
    assert entry is not None
    assert entry["permission_tier"] == "low"
    assert len(entry["tools"]) == 10
    assert entry["agent"]["id"] == "device_agent"
    assert len(entry["agent"]["tool_names"]) == 17
    assert entry.get("capability_status") is None
    assert entry["permission_status"]["transport"] == "pending_tasks"
    assert entry["permission_status"]["shizuku_plugin_id"] == "vela-shizuku"

    unauth = api_client.get("/api/plugins/vela-device-agent/permission-status")
    assert unauth.status_code in (401, 403)

    status_res = api_client.get(
        "/api/plugins/vela-device-agent/permission-status", headers=AUTH_HEADERS
    )
    assert status_res.status_code == 200
    status_body = status_res.json()
    assert status_body["plugin_id"] == "vela-device-agent"
    assert status_body["permission_tier"] == "low"
    assert status_body["transport"] == "pending_tasks"
    assert status_body["shizuku_plugin_id"] == "vela-shizuku"
    assert set(status_body["tool_tiers"]) == set(NON_SHIZUKU_DEVICE_TOOLS) | set(
        SHIZUKU_DEVICE_TOOLS
    )

    missing_res = api_client.get("/api/plugins/does-not-exist/permission-status", headers=AUTH_HEADERS)
    assert missing_res.status_code == 404

    unrelated_res = api_client.get(
        "/api/plugins/vela-utilities/permission-status", headers=AUTH_HEADERS
    )
    assert unrelated_res.status_code == 404

    install_res = api_client.post(
        "/api/plugins/installed",
        headers=AUTH_HEADERS,
        json={"plugin_id": "vela-device-agent", "has_shizuku": False},
    )
    assert install_res.status_code == 200
    assert install_res.json()["plugin_id"] == "vela-device-agent"

    low_manifest = api_client.get(
        "/api/tools/manifest?agent_id=device_agent&has_shizuku=true&permission_tier=low",
        headers=AUTH_HEADERS,
    )
    assert low_manifest.status_code == 200
    low_tools = {t["name"] for t in low_manifest.json()["tools"]}
    assert low_tools <= set(NON_SHIZUKU_DEVICE_TOOLS)
    assert not (low_tools & set(SHIZUKU_DEVICE_TOOLS))

    med_manifest = api_client.get(
        "/api/tools/manifest?agent_id=device_agent&has_shizuku=true&permission_tier=medium",
        headers=AUTH_HEADERS,
    )
    assert med_manifest.status_code == 200
    med_tools = {t["name"] for t in med_manifest.json()["tools"]}
    assert MEDIUM_TIER_SHIZUKU_TOOLS <= med_tools
    assert not (med_tools & HIGH_TIER_SHIZUKU_TOOLS)

    high_manifest = api_client.get(
        "/api/tools/manifest?agent_id=device_agent&has_shizuku=true&permission_tier=high",
        headers=AUTH_HEADERS,
    )
    assert high_manifest.status_code == 200
    high_tools = {t["name"] for t in high_manifest.json()["tools"]}
    assert set(SHIZUKU_DEVICE_TOOLS) <= high_tools

    bad_tier = api_client.get(
        "/api/tools/manifest?agent_id=device_agent&permission_tier=root",
        headers=AUTH_HEADERS,
    )
    assert bad_tier.status_code == 400

    blocked_invoke = api_client.post(
        "/api/tools/invoke",
        headers=AUTH_HEADERS,
        json={
            "conversation_id": "conv-tier-low",
            "agent_id": "device_agent",
            "tool_name": "device_app_clear_data",
            "arguments": {"conversation_id": "conv-tier-low", "package": "com.example.app"},
            "request_id": "req-tier-low-clear-data",
            "has_shizuku": True,
            "permission_tier": "low",
        },
    )
    assert blocked_invoke.status_code == 200
    assert blocked_invoke.json()["status"] == "error"
    assert blocked_invoke.json()["error"]["code"] == "PERMISSION_TIER_REQUIRED"

    uninstall_res = api_client.delete(
        "/api/plugins/installed/vela-device-agent", headers=AUTH_HEADERS
    )
    assert uninstall_res.status_code == 200
