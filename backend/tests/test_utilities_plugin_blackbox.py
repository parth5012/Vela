"""Blackbox contract tests for PLG-06 (Web + Code Utilities Plugin)."""

from __future__ import annotations

import copy
import json
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from agent import graph, main
from agent.registry import AGENT_REGISTRY
from plugins.manifest import PluginManifest
from plugins.registry import build_utilities_bundle, validate_plugin_manifest
from tools import code_exec, tools_list, web_search
from utils import env_keys

FIXTURE_PATH = Path(__file__).resolve().parent / "fixtures" / "utilities_manifest.json"
AUTH_HEADERS = {"Authorization": "Bearer vela5012"}

UTILITIES_TOOL_NAMES = ("web_search", "run_python_code")
WEB_SEARCH_AGENTS = (
    "personal assistant",
    "teacher",
    "analyst",
    "prompt builder",
    "google_workspace",
    "coder",
)
CODE_EXEC_AGENTS = (
    "personal assistant",
    "teacher",
    "analyst",
    "prompt builder",
    "coder",
)
EXCLUDED_AGENTS = ("device_agent", "check-in")


class FakeEnv:
    """In-test fake for Tavily and E2B API key environment availability."""

    def __init__(self, tavily_key: str | None = None, e2b_key: str | None = None) -> None:
        self.values: dict[str, str] = {}
        if tavily_key is not None:
            self.values[env_keys.TAVILY_API_KEY] = tavily_key
        if e2b_key is not None:
            self.values[env_keys.E2B_API_KEY] = e2b_key

    def apply(self, monkeypatch: pytest.MonkeyPatch) -> None:
        for key in (env_keys.TAVILY_API_KEY, env_keys.E2B_API_KEY):
            val = self.values.get(key)
            if val is None:
                monkeypatch.delenv(key, raising=False)
            else:
                monkeypatch.setenv(key, val)

    def as_dict(self) -> dict[str, str]:
        return dict(self.values)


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


def test_manifest_declares_two_tools_and_env_requirements(fixture_manifest):
    valid = validate_plugin_manifest(fixture_manifest)
    assert isinstance(valid, PluginManifest)
    assert valid.id == "vela-utilities"
    assert [t.name for t in valid.tools] == list(UTILITIES_TOOL_NAMES)
    assert all(t.capabilities.get("needsApiKey") is True for t in valid.tools)

    reqs_by_tool = {req.tool: req for req in valid.env_requirements}
    assert set(reqs_by_tool) == set(UTILITIES_TOOL_NAMES)
    assert reqs_by_tool["web_search"].key == env_keys.TAVILY_API_KEY
    assert reqs_by_tool["web_search"].fallback == "duckduckgo"
    assert reqs_by_tool["run_python_code"].key == env_keys.E2B_API_KEY
    assert reqs_by_tool["run_python_code"].fallback == "mock"

    registered_names = {t.name for t in tools_list}
    for tool_name in UTILITIES_TOOL_NAMES:
        assert tool_name in registered_names


def test_manifest_rejects_invalid_utilities_declarations(fixture_manifest):
    excluded_tool = copy.deepcopy(fixture_manifest)
    excluded_tool["tools"].append(
        {"name": "webview_browser", "description": "Forbidden", "capabilities": {"needsApiKey": True}}
    )
    with pytest.raises(ValueError, match="webview_browser"):
        validate_plugin_manifest(excluded_tool)

    duplicate_tool = copy.deepcopy(fixture_manifest)
    duplicate_tool["tools"].append(copy.deepcopy(duplicate_tool["tools"][0]))
    with pytest.raises(ValueError, match="duplicate"):
        validate_plugin_manifest(duplicate_tool)

    missing_tool = copy.deepcopy(fixture_manifest)
    missing_tool["tools"] = [missing_tool["tools"][0]]
    with pytest.raises(ValueError, match="vela-utilities"):
        validate_plugin_manifest(missing_tool)

    missing_flag = copy.deepcopy(fixture_manifest)
    missing_flag["tools"][0]["capabilities"] = {}
    with pytest.raises(ValueError, match="needsApiKey"):
        validate_plugin_manifest(missing_flag)

    blank_env_key = copy.deepcopy(fixture_manifest)
    blank_env_key["env_requirements"][0]["key"] = "   "
    with pytest.raises(ValueError):
        validate_plugin_manifest(blank_env_key)

    unknown_env_tool = copy.deepcopy(fixture_manifest)
    unknown_env_tool["env_requirements"][0]["tool"] = "nonexistent_tool"
    with pytest.raises(ValueError, match="nonexistent_tool"):
        validate_plugin_manifest(unknown_env_tool)

    duplicate_env_pair = copy.deepcopy(fixture_manifest)
    duplicate_env_pair["env_requirements"].append(copy.deepcopy(duplicate_env_pair["env_requirements"][0]))
    with pytest.raises(ValueError, match="duplicate"):
        validate_plugin_manifest(duplicate_env_pair)

    unallowlisted_key = copy.deepcopy(fixture_manifest)
    unallowlisted_key["id"] = "custom-env-plugin"
    unallowlisted_key["env_requirements"] = [
        {"key": "DATABASE_URL", "tool": "web_search", "optional": True}
    ]
    with pytest.raises(ValueError, match="not allowlisted"):
        validate_plugin_manifest(unallowlisted_key)

    empty_tools_env = copy.deepcopy(fixture_manifest)
    empty_tools_env["id"] = "toolless-env-plugin"
    empty_tools_env["tools"] = []
    with pytest.raises(ValueError, match="undeclared tool"):
        validate_plugin_manifest(empty_tools_env)

    swapped_mapping = copy.deepcopy(fixture_manifest)
    swapped_mapping["env_requirements"][0]["key"] = env_keys.E2B_API_KEY
    swapped_mapping["env_requirements"][1]["key"] = env_keys.TAVILY_API_KEY
    with pytest.raises(ValueError, match="exact env_requirements"):
        validate_plugin_manifest(swapped_mapping)

    bad_route = copy.deepcopy(fixture_manifest)
    bad_route["env_requirements"][0]["settings_route"] = "https://evil.example/steal"
    with pytest.raises(ValueError, match="/settings/"):
        validate_plugin_manifest(bad_route)


def test_bundled_utilities_manifest_matches_live_tools(fixture_manifest):
    bundled = build_utilities_bundle()
    assert bundled.id == "vela-utilities"
    assert [t.name for t in bundled.tools] == list(UTILITIES_TOOL_NAMES)
    assert all(t.capabilities.get("needsApiKey") is True for t in bundled.tools)
    assert {r.key for r in bundled.env_requirements} == {
        env_keys.TAVILY_API_KEY,
        env_keys.E2B_API_KEY,
    }
    assert bundled.model_dump(by_alias=True) == PluginManifest.model_validate(
        fixture_manifest
    ).model_dump(by_alias=True)

    from_live = build_utilities_bundle(tool_instances=[web_search.web_search, code_exec.run_python_code])
    assert from_live.model_dump(by_alias=True) == bundled.model_dump(by_alias=True)


def test_default_agent_bindings_match_existing_registry():
    for agent_id in WEB_SEARCH_AGENTS:
        cfg = AGENT_REGISTRY.get(agent_id)
        assert cfg is not None, f"missing agent {agent_id}"
        assert "web_search" in cfg.tool_names
    for agent_id in CODE_EXEC_AGENTS:
        cfg = AGENT_REGISTRY.get(agent_id)
        assert cfg is not None, f"missing agent {agent_id}"
        assert "run_python_code" in cfg.tool_names
    assert "run_python_code" not in AGENT_REGISTRY.get_tool_names("google_workspace")
    for agent_id in EXCLUDED_AGENTS:
        tool_names = set(AGENT_REGISTRY.get_tool_names(agent_id))
        assert tool_names.isdisjoint(UTILITIES_TOOL_NAMES)


def test_missing_key_disables_only_that_tool_not_whole_plugin(api_client, monkeypatch):
    FakeEnv(tavily_key="", e2b_key="e2b-test-key").apply(monkeypatch)

    resp = api_client.get("/api/plugins", headers=AUTH_HEADERS)
    assert resp.status_code == 200
    plugins = resp.json()["plugins"]
    entry = next((p for p in plugins if p["id"] == "vela-utilities"), None)
    assert entry is not None
    assert [t["name"] for t in entry["tools"]] == list(UTILITIES_TOOL_NAMES)

    env_status = entry["env_status"]
    assert env_status["all_satisfied"] is False
    assert env_status["missing_keys"] == [env_keys.TAVILY_API_KEY]
    assert env_status["satisfied_keys"] == [env_keys.E2B_API_KEY]
    assert env_status["tools"]["web_search"]["enabled"] is False
    assert env_status["tools"]["web_search"]["available"] is False
    assert env_status["tools"]["web_search"]["fallback_available"] is True
    assert env_status["tools"]["run_python_code"]["enabled"] is True
    assert env_status["tools"]["run_python_code"]["available"] is True

    installed = api_client.post(
        "/api/plugins/installed",
        json={"plugin_id": "vela-utilities"},
        headers=AUTH_HEADERS,
    )
    assert installed.status_code == 200
    assert installed.json()["plugin_id"] == "vela-utilities"

    removed = api_client.delete("/api/plugins/installed/vela-utilities", headers=AUTH_HEADERS)
    assert removed.status_code == 200


def test_env_status_endpoint_auth_and_states(api_client, monkeypatch):
    unauth = api_client.get("/api/plugins/vela-utilities/env-status")
    assert unauth.status_code in (401, 403)

    missing_plugin = api_client.get("/api/plugins/nonexistent-plugin/env-status", headers=AUTH_HEADERS)
    assert missing_plugin.status_code == 404

    FakeEnv(tavily_key=None, e2b_key=None).apply(monkeypatch)
    none_set = api_client.get("/api/plugins/vela-utilities/env-status", headers=AUTH_HEADERS)
    assert none_set.status_code == 200
    none_body = none_set.json()
    assert none_body["plugin_id"] == "vela-utilities"
    assert none_body["all_satisfied"] is False
    assert set(none_body["missing_keys"]) == {env_keys.TAVILY_API_KEY, env_keys.E2B_API_KEY}

    FakeEnv(tavily_key="tvly-test", e2b_key="e2b-test").apply(monkeypatch)
    both_set = api_client.get("/api/plugins/vela-utilities/env-status", headers=AUTH_HEADERS)
    assert both_set.status_code == 200
    both_body = both_set.json()
    assert both_body["all_satisfied"] is True
    assert both_body["missing_keys"] == []
    assert both_body["tools"]["web_search"]["enabled"] is True
    assert both_body["tools"]["run_python_code"]["enabled"] is True

    FakeEnv(tavily_key="mock_key", e2b_key="mock_key").apply(monkeypatch)
    placeholder = api_client.get("/api/plugins/vela-utilities/env-status", headers=AUTH_HEADERS)
    assert placeholder.status_code == 200
    placeholder_body = placeholder.json()
    assert placeholder_body["all_satisfied"] is False
    assert placeholder_body["missing_keys"] == [env_keys.TAVILY_API_KEY]
    assert placeholder_body["tools"]["web_search"]["enabled"] is False
    assert placeholder_body["tools"]["web_search"]["fallback_available"] is True
    assert placeholder_body["tools"]["web_search"]["fallback_active"] is True
    assert placeholder_body["tools"]["run_python_code"]["enabled"] is True
    assert placeholder_body["tools"]["run_python_code"]["fallback_active"] is False


def test_resolve_tool_env_availability_fails_open_on_corrupt_manifest(tmp_path, monkeypatch):
    from plugins import service

    corrupt = tmp_path / "bundled_utilities.json"
    corrupt.write_text("{not valid json", encoding="utf-8")
    service._load_utilities_manifest_cached.cache_clear()
    monkeypatch.setattr(service, "BUNDLED_UTILITIES_PATH", corrupt)
    assert service.resolve_tool_env_availability() == {}
    assert "web_search" in {t.name for t in graph.resolve_agent_tools("personal assistant")}

    missing = tmp_path / "missing_utilities.json"
    monkeypatch.setattr(service, "BUNDLED_UTILITIES_PATH", missing)
    monkeypatch.setattr(service, "build_utilities_bundle", lambda: (_ for _ in ()).throw(FileNotFoundError("gone")))
    service._load_utilities_manifest_cached.cache_clear()
    assert service.resolve_tool_env_availability() == {}
    assert "run_python_code" in {t.name for t in graph.resolve_agent_tools("personal assistant")}
    service._load_utilities_manifest_cached.cache_clear()


def test_resolve_env_requirements_honors_optional_and_multikey_fallback():
    from plugins.service import resolve_env_requirements

    manifest = PluginManifest.model_validate(
        {
            "id": "multi-env-test",
            "version": "1.0.0",
            "name": "Multi Env",
            "tools": [{"name": "web_search", "description": "Search"}],
            "env_requirements": [
                {
                    "key": env_keys.TAVILY_API_KEY,
                    "tool": "web_search",
                    "fallback": "duckduckgo",
                    "optional": True,
                },
                {
                    "key": env_keys.E2B_API_KEY,
                    "tool": "web_search",
                    "fallback": None,
                    "optional": False,
                },
            ],
        }
    )
    resolved = resolve_env_requirements(manifest, env={})
    tool_status = resolved["tools"]["web_search"]
    assert tool_status["enabled"] is False
    assert tool_status["fallback_available"] is False
    assert tool_status["fallback_active"] is False

    only_required_missing = resolve_env_requirements(
        manifest,
        env={env_keys.TAVILY_API_KEY: "tvly-real"},
    )
    assert only_required_missing["tools"]["web_search"]["fallback_available"] is False
    assert only_required_missing["tools"]["web_search"]["fallback_active"] is False


def test_fallbacks_remain_available_in_graph_and_tools(monkeypatch):
    FakeEnv(tavily_key="", e2b_key="").apply(monkeypatch)

    resolved_names = {t.name for t in graph.resolve_agent_tools("personal assistant")}
    assert "web_search" in resolved_names
    assert "run_python_code" in resolved_names

    error_output = code_exec.run_python_code.func("print('hello world')")
    assert "E2B_API_KEY is not configured" in error_output

    mock_ddg_instance = MagicMock()
    mock_ddg_instance.invoke.return_value = "ddg fallback result"
    with (
        patch.object(web_search, "_get_tavily_tool", side_effect=RuntimeError("no tavily key")),
        patch.object(web_search, "_get_duckduckgo_cls", return_value=lambda: mock_ddg_instance),
    ):
        search_output = web_search.web_search.func("vela plugin test")
    assert search_output == "ddg fallback result"
