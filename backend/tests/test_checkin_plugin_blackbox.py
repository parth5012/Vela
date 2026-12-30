"""Blackbox contract tests for PLG-05 (Daily Check-in Plugin)."""

from __future__ import annotations

import asyncio
import copy
import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from agent import main
from agent.prompt import build_system_prompt
from agent.registry import AGENT_PROMPTS, AGENT_REGISTRY
from db.models import (
    EMBEDDING_DIMENSIONS,
    CheckIn,
    Conversation,
    MemoryVector,
    SkillsRegistry,
    SystemSetting,
)
from db.session import get_db_session
from plugins.manifest import PluginManifest
from plugins.registry import build_checkin_bundle, validate_plugin_manifest
from skills.checkin import CheckInSkill
from tools import tools_list

FIXTURE_PATH = Path(__file__).resolve().parent / "fixtures" / "checkin_manifest.json"
AUTH_HEADERS = {"Authorization": "Bearer vela5012"}

CHECKIN_PLUGIN_ID = "vela-checkin"
CHECKIN_AGENT_ID = "check-in"
CHECKIN_SKILL_NAME = "CheckInSkill"
CHECKIN_TOOL_NAMES = ("save_user_memory", "send_status_message")
CHECKIN_SCHEDULE_SETTING_KEY = "plugin.vela-checkin.schedule"
UNRELATED_SETTING_KEY = "unrelated.keep_me"


class FakeCheckinSchedule:
    """In-test fake representing valid or custom check-in install_config payloads."""

    def __init__(
        self,
        hour: int = 21,
        minute: int = 0,
        weekdays: list[int] | None = None,
        muted: bool = False,
    ) -> None:
        self.hour = hour
        self.minute = minute
        self.weekdays = list(weekdays) if weekdays is not None else []
        self.muted = muted

    def as_dict(self) -> dict[str, Any]:
        return {
            "hour": self.hour,
            "minute": self.minute,
            "weekdays": list(self.weekdays),
            "muted": self.muted,
        }


@pytest.fixture
def fixture_manifest() -> dict[str, Any]:
    return json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))


@pytest.fixture
def api_client(isolated_db, monkeypatch):
    monkeypatch.delenv("PLUGIN_STORE_URL", raising=False)
    monkeypatch.delenv("PLUGIN_STORE_PUBLIC_KEY", raising=False)
    main.RATE_LIMIT_STORE.clear()
    with TestClient(main.app) as client:
        yield client
    main.plugin_service.restore_default_agents()


def _base_state(agent_id: str = CHECKIN_AGENT_ID, skill_name: str | None = CHECKIN_SKILL_NAME) -> dict[str, Any]:
    return {
        "messages": [],
        "telegram_chat_id": 12345,
        "db_conv_id": "conv-123",
        "relevant_memories": [],
        "next_node": "",
        "agent": agent_id,
        "active_skill": skill_name,
    }


def _read_setting(key: str) -> str | None:
    with get_db_session() as session:
        row = session.query(SystemSetting).filter_by(key=key).first()
        return row.value if row is not None else None


def test_checkin_manifest_declares_agent_skill_exact_tools_and_install_config(fixture_manifest):
    valid = validate_plugin_manifest(fixture_manifest)
    assert isinstance(valid, PluginManifest)
    assert valid.id == CHECKIN_PLUGIN_ID
    assert valid.agent is not None
    assert valid.agent.id == CHECKIN_AGENT_ID
    assert tuple(valid.agent.tool_names) == CHECKIN_TOOL_NAMES
    assert [t.name for t in valid.tools] == list(CHECKIN_TOOL_NAMES)
    assert [s.name for s in valid.skills] == [CHECKIN_SKILL_NAME]
    assert valid.install_config is not None
    assert valid.install_config.model_dump() == FakeCheckinSchedule().as_dict()

    registered_tool_names = {tool.name for tool in tools_list}
    assert set(CHECKIN_TOOL_NAMES) <= registered_tool_names


def test_checkin_manifest_rejects_invalid_install_config(fixture_manifest):
    invalid_cases = [
        {"hour": -1, "minute": 0, "weekdays": [], "muted": False},
        {"hour": 24, "minute": 0, "weekdays": [], "muted": False},
        {"hour": 21, "minute": -1, "weekdays": [], "muted": False},
        {"hour": 21, "minute": 60, "weekdays": [], "muted": False},
        {"hour": 21, "minute": 0, "weekdays": [0], "muted": False},
        {"hour": 21, "minute": 0, "weekdays": [8], "muted": False},
        {"hour": 21, "minute": 0, "weekdays": [2, 2], "muted": False},
        {"hour": True, "minute": 0, "weekdays": [], "muted": False},
        {"hour": 21, "minute": False, "weekdays": [], "muted": False},
        {"hour": 21, "minute": 0, "weekdays": [True], "muted": False},
        {"hour": 21, "minute": 0, "weekdays": [], "muted": "yes"},
    ]
    for bad_config in invalid_cases:
        candidate = copy.deepcopy(fixture_manifest)
        candidate["install_config"] = bad_config
        with pytest.raises(ValueError):
            validate_plugin_manifest(candidate)


def test_checkin_manifest_rejects_non_exact_tool_bindings(fixture_manifest):
    extra_tool = copy.deepcopy(fixture_manifest)
    extra_tool["tools"].append({"name": "web_search", "description": "Extra", "oauth_scopes": [], "capabilities": {}})
    with pytest.raises(ValueError):
        validate_plugin_manifest(extra_tool)

    missing_tool = copy.deepcopy(fixture_manifest)
    missing_tool["tools"] = [missing_tool["tools"][0]]
    with pytest.raises(ValueError):
        validate_plugin_manifest(missing_tool)

    excluded_tool = copy.deepcopy(fixture_manifest)
    excluded_tool["tools"].append({"name": "webview_browser", "description": "Forbidden", "oauth_scopes": [], "capabilities": {}})
    with pytest.raises(ValueError, match="webview_browser"):
        validate_plugin_manifest(excluded_tool)

    extra_agent_tool = copy.deepcopy(fixture_manifest)
    extra_agent_tool["agent"]["tool_names"].append("web_search")
    with pytest.raises(ValueError):
        validate_plugin_manifest(extra_agent_tool)

    missing_agent_tool = copy.deepcopy(fixture_manifest)
    missing_agent_tool["agent"]["tool_names"] = ["save_user_memory"]
    with pytest.raises(ValueError):
        validate_plugin_manifest(missing_agent_tool)


def test_bundled_checkin_bundle_matches_live_skill_and_agent_registry():
    bundled = build_checkin_bundle()
    assert bundled.id == CHECKIN_PLUGIN_ID
    assert bundled.agent is not None
    assert bundled.agent.id == CHECKIN_AGENT_ID
    assert [t.name for t in bundled.tools] == list(CHECKIN_TOOL_NAMES)
    assert [s.name for s in bundled.skills] == [CHECKIN_SKILL_NAME]
    assert bundled.install_config is not None
    assert bundled.install_config.model_dump() == FakeCheckinSchedule().as_dict()

    checkin_skill = CheckInSkill()
    checkin_agent = AGENT_REGISTRY.get(CHECKIN_AGENT_ID)
    assert checkin_agent is not None
    from_live = build_checkin_bundle(
        skill_instance=checkin_skill,
        agent_config=checkin_agent,
        prompts=AGENT_PROMPTS,
        default_config=FakeCheckinSchedule(hour=21, minute=0, weekdays=[], muted=False).as_dict(),
    )
    assert from_live.agent is not None
    assert from_live.agent.system_prompt == AGENT_PROMPTS[CHECKIN_AGENT_ID]
    assert [t.name for t in from_live.tools] == list(CHECKIN_TOOL_NAMES)
    assert from_live.skills[0].name == checkin_skill.name
    assert from_live.install_config is not None
    assert from_live.install_config.model_dump() == FakeCheckinSchedule().as_dict()


def test_install_config_routes_require_api_key(api_client):
    assert (
        api_client.put(
            f"/api/plugins/installed/{CHECKIN_PLUGIN_ID}/install-config",
            json=FakeCheckinSchedule().as_dict(),
        ).status_code
        in (401, 403)
    )
    assert (
        api_client.get(f"/api/plugins/installed/{CHECKIN_PLUGIN_ID}/install-config").status_code
        in (401, 403)
    )


def test_catalog_exposes_checkin_plugin_with_install_config(api_client):
    resp = api_client.get("/api/plugins", headers=AUTH_HEADERS)
    assert resp.status_code == 200
    plugins = resp.json()["plugins"]
    entry = next((p for p in plugins if p["id"] == CHECKIN_PLUGIN_ID), None)
    assert entry is not None
    assert entry["install_config"] == FakeCheckinSchedule().as_dict()
    assert [t["name"] for t in entry["tools"]] == list(CHECKIN_TOOL_NAMES)
    assert entry["agent"]["id"] == CHECKIN_AGENT_ID
    assert [s["name"] for s in entry["skills"]] == [CHECKIN_SKILL_NAME]


def test_install_creates_agent_skill_and_schedule_and_rejects_bad_config(api_client):
    bad_install = api_client.post(
        "/api/plugins/installed",
        json={
            "plugin_id": CHECKIN_PLUGIN_ID,
            "install_config": FakeCheckinSchedule(hour=25, minute=0).as_dict(),
        },
        headers=AUTH_HEADERS,
    )
    assert bad_install.status_code in (400, 422)
    assert _read_setting(CHECKIN_SCHEDULE_SETTING_KEY) is None

    custom_schedule = FakeCheckinSchedule(hour=8, minute=30, weekdays=[2, 4], muted=True)
    installed = api_client.post(
        "/api/plugins/installed",
        json={"plugin_id": CHECKIN_PLUGIN_ID, "install_config": custom_schedule.as_dict()},
        headers=AUTH_HEADERS,
    )
    assert installed.status_code == 200, installed.text
    body = installed.json()
    assert body["plugin_id"] == CHECKIN_PLUGIN_ID
    assert body["install_config"] == custom_schedule.as_dict()

    setting_value = _read_setting(CHECKIN_SCHEDULE_SETTING_KEY)
    assert setting_value is not None
    assert json.loads(setting_value) == custom_schedule.as_dict()

    with get_db_session() as session:
        skill_row = session.query(SkillsRegistry).filter_by(name=CHECKIN_SKILL_NAME).first()
        assert skill_row is not None
        assert skill_row.enabled is True

    agent_cfg = AGENT_REGISTRY.get(CHECKIN_AGENT_ID)
    assert agent_cfg is not None
    assert tuple(agent_cfg.tool_names) == CHECKIN_TOOL_NAMES

    prompt = asyncio.run(build_system_prompt(_base_state()))
    assert "### Daily Check-in" in prompt

    updated = FakeCheckinSchedule(hour=20, minute=15, weekdays=[1, 3, 5], muted=False)
    update_resp = api_client.put(
        f"/api/plugins/installed/{CHECKIN_PLUGIN_ID}/install-config",
        json=updated.as_dict(),
        headers=AUTH_HEADERS,
    )
    assert update_resp.status_code == 200, update_resp.text
    assert update_resp.json()["install_config"] == updated.as_dict()
    assert json.loads(_read_setting(CHECKIN_SCHEDULE_SETTING_KEY) or "null") == updated.as_dict()

    bad_update = api_client.put(
        f"/api/plugins/installed/{CHECKIN_PLUGIN_ID}/install-config",
        json={"hour": 21, "minute": 0, "weekdays": [9], "muted": False},
        headers=AUTH_HEADERS,
    )
    assert bad_update.status_code in (400, 422)
    assert json.loads(_read_setting(CHECKIN_SCHEDULE_SETTING_KEY) or "null") == updated.as_dict()


def test_uninstall_removes_only_checkin_schedule_and_keeps_memories(api_client):
    with get_db_session() as session:
        MemoryVector.__table__.create(bind=session.get_bind(), checkfirst=True)
        session.add(Conversation(id="conv-123"))
        session.flush()
        session.add(SystemSetting(key=UNRELATED_SETTING_KEY, value="preserve-me"))
        session.add(
            MemoryVector(
                id="mem-keep-1",
                conversation_id="conv-123",
                content="Owner prefers quiet evening check-ins.",
                vector=[0.0] * EMBEDDING_DIMENSIONS,
            )
        )
        session.add(
            CheckIn(
                id="checkin-keep-1",
                conversation_id="conv-123",
                date="2026-01-01",
                mood=4,
                energy=3,
                win="Finished PLG-05 blackbox tests",
                carrying=None,
                note="Keep after uninstall",
                source="android_client",
            )
        )

    install_resp = api_client.post(
        "/api/plugins/installed",
        json={
            "plugin_id": CHECKIN_PLUGIN_ID,
            "install_config": FakeCheckinSchedule(hour=22, minute=0, weekdays=[2]).as_dict(),
        },
        headers=AUTH_HEADERS,
    )
    assert install_resp.status_code == 200
    assert _read_setting(CHECKIN_SCHEDULE_SETTING_KEY) is not None

    uninstall_resp = api_client.delete(
        f"/api/plugins/installed/{CHECKIN_PLUGIN_ID}",
        headers=AUTH_HEADERS,
    )
    assert uninstall_resp.status_code == 200

    assert _read_setting(CHECKIN_SCHEDULE_SETTING_KEY) is None
    assert _read_setting(UNRELATED_SETTING_KEY) == "preserve-me"

    with get_db_session() as session:
        skill_row = session.query(SkillsRegistry).filter_by(name=CHECKIN_SKILL_NAME).first()
        assert skill_row is not None and skill_row.enabled is False
        memory = session.query(MemoryVector).filter_by(id="mem-keep-1").first()
        assert memory is not None
        assert "quiet evening check-ins" in memory.content
        checkin_row = session.query(CheckIn).filter_by(id="checkin-keep-1").first()
        assert checkin_row is not None

    prompt_after = asyncio.run(build_system_prompt(_base_state()))
    assert "### Daily Check-in" not in prompt_after
