"""Blackbox contract tests for PLG-02 (Skills Pack Plugin)."""

from __future__ import annotations

import asyncio
import copy
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from agent import main
from agent.prompt import build_system_prompt
from db.models import SkillsRegistry
from db.session import get_db_session
from plugins.manifest import PluginManifest, SkillManifestEntry
from plugins.registry import build_skills_bundle, validate_plugin_manifest
from skills import skills as registered_skills
from skills.coding import CodingSkill
from skills.research import ResearchSkill

FIXTURE_PATH = Path(__file__).resolve().parent / "fixtures" / "skills_manifest.json"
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


def _base_state(skill_name: str) -> dict:
    return {
        "messages": [],
        "telegram_chat_id": 12345,
        "db_conv_id": "conv-123",
        "relevant_memories": [],
        "next_node": "",
        "active_skill": skill_name,
    }


def test_skill_routes_require_api_key(api_client):
    assert api_client.get("/api/plugins/skills").status_code in (401, 403)
    assert (
        api_client.put("/api/plugins/skills/BrainstormingSkill", json={"enabled": True}).status_code
        in (401, 403)
    )


def test_manifest_schema_validates_skills_and_rejects_empty_or_stub(fixture_manifest):
    valid = validate_plugin_manifest(fixture_manifest)
    assert isinstance(valid, PluginManifest)
    assert len(valid.skills) == 2
    assert all(isinstance(entry, SkillManifestEntry) for entry in valid.skills)

    empty_prompt = copy.deepcopy(fixture_manifest)
    empty_prompt["skills"][0]["prompt"] = "   "
    with pytest.raises(ValueError, match="non-empty"):
        validate_plugin_manifest(empty_prompt)

    missing_prompt = copy.deepcopy(fixture_manifest)
    del missing_prompt["skills"][0]["prompt"]
    with pytest.raises(ValueError):
        validate_plugin_manifest(missing_prompt)

    empty_name = copy.deepcopy(fixture_manifest)
    empty_name["skills"][0]["name"] = ""
    with pytest.raises(ValueError, match="non-empty"):
        validate_plugin_manifest(empty_name)

    empty_desc = copy.deepcopy(fixture_manifest)
    empty_desc["skills"][0]["description"] = "\n\t"
    with pytest.raises(ValueError, match="non-empty"):
        validate_plugin_manifest(empty_desc)

    duplicate = copy.deepcopy(fixture_manifest)
    duplicate["skills"].append(copy.deepcopy(duplicate["skills"][0]))
    with pytest.raises(ValueError, match="duplicate"):
        validate_plugin_manifest(duplicate)

    stub_coding = copy.deepcopy(fixture_manifest)
    stub_coding["skills"][0]["name"] = "Coding"
    with pytest.raises(ValueError, match=r"excluded|stub"):
        validate_plugin_manifest(stub_coding)

    stub_research = copy.deepcopy(fixture_manifest)
    stub_research["skills"][0]["name"] = "Research"
    with pytest.raises(ValueError, match=r"excluded|stub"):
        validate_plugin_manifest(stub_research)


def test_extractor_reproduces_execute_text_and_excludes_stubs():
    bundled = build_skills_bundle()
    assert bundled.id == "vela-skills"
    assert len(bundled.skills) == len(registered_skills)
    bundled_names = {entry.name for entry in bundled.skills}
    assert "Coding" not in bundled_names
    assert "Research" not in bundled_names

    extracted = build_skills_bundle(skill_instances=[*registered_skills, CodingSkill(), ResearchSkill()])
    extracted_by_name = {entry.name: entry for entry in extracted.skills}
    assert "Coding" not in extracted_by_name
    assert "Research" not in extracted_by_name

    for skill_instance in registered_skills:
        expected_prompt = asyncio.run(skill_instance.execute({})).strip()
        assert skill_instance.name in extracted_by_name
        entry = extracted_by_name[skill_instance.name]
        assert entry.description == skill_instance.description.strip()
        assert entry.prompt == expected_prompt
        bundled_match = next(s for s in bundled.skills if s.name == skill_instance.name)
        assert bundled_match.prompt == expected_prompt


def test_catalog_exposes_skills_pack_plugin(api_client):
    resp = api_client.get("/api/plugins", headers=AUTH_HEADERS)
    assert resp.status_code == 200
    plugins = resp.json()["plugins"]
    skills_pack = next((p for p in plugins if p["id"] == "vela-skills"), None)
    assert skills_pack is not None
    assert isinstance(skills_pack["skills"], list)
    assert len(skills_pack["skills"]) == len(registered_skills)
    for skill in skills_pack["skills"]:
        assert skill["name"]
        assert skill["description"]
        assert skill["prompt"]
        assert skill["name"] not in {"Coding", "Research"}
        assert skill["enabled"] is False

    detail = api_client.get("/api/plugins/vela-skills", headers=AUTH_HEADERS)
    assert detail.status_code == 200
    assert detail.json()["id"] == "vela-skills"
    assert len(detail.json()["skills"]) == len(registered_skills)


@pytest.mark.asyncio
async def test_install_toggle_and_uninstall_drive_main_prompt(api_client):
    bundled = build_skills_bundle()
    brainstorm = next(s for s in bundled.skills if s.name == "BrainstormingSkill")
    mermaid = next(s for s in bundled.skills if s.name == "MermaidGraphSkill")

    before_prompt = await build_system_prompt(_base_state("BrainstormingSkill"))
    assert brainstorm.prompt not in before_prompt
    assert "# Active Skill Instructions" not in before_prompt

    install_resp = api_client.post(
        "/api/plugins/installed",
        json={"plugin_id": "vela-skills"},
        headers=AUTH_HEADERS,
    )
    assert install_resp.status_code == 200

    with get_db_session() as session:
        rows = {row.name: row for row in session.query(SkillsRegistry).all()}
        assert rows["BrainstormingSkill"].enabled is True
        assert rows["MermaidGraphSkill"].enabled is True

    enabled_prompt = await build_system_prompt(_base_state("BrainstormingSkill"))
    assert "# Active Skill Instructions" in enabled_prompt
    assert brainstorm.prompt in enabled_prompt

    disable_resp = api_client.put(
        "/api/plugins/skills/BrainstormingSkill",
        json={"enabled": False},
        headers=AUTH_HEADERS,
    )
    assert disable_resp.status_code == 200
    assert disable_resp.json()["enabled"] is False

    with get_db_session() as session:
        row = session.query(SkillsRegistry).filter_by(name="BrainstormingSkill").first()
        assert row is not None and row.enabled is False

    disabled_prompt = await build_system_prompt(_base_state("BrainstormingSkill"))
    assert brainstorm.prompt not in disabled_prompt
    assert "# Active Skill Instructions" not in disabled_prompt

    other_prompt = await build_system_prompt(_base_state("MermaidGraphSkill"))
    assert mermaid.prompt in other_prompt

    skills_list_resp = api_client.get("/api/plugins/skills", headers=AUTH_HEADERS)
    assert skills_list_resp.status_code == 200
    listed = {item["name"]: item for item in skills_list_resp.json()}
    assert listed["BrainstormingSkill"]["enabled"] is False
    assert listed["MermaidGraphSkill"]["enabled"] is True

    reenable_resp = api_client.put(
        "/api/plugins/skills/BrainstormingSkill",
        json={"enabled": True},
        headers=AUTH_HEADERS,
    )
    assert reenable_resp.status_code == 200
    assert reenable_resp.json()["enabled"] is True

    reenabled_prompt = await build_system_prompt(_base_state("BrainstormingSkill"))
    assert brainstorm.prompt in reenabled_prompt

    missing_resp = api_client.put(
        "/api/plugins/skills/UnknownSkill",
        json={"enabled": True},
        headers=AUTH_HEADERS,
    )
    assert missing_resp.status_code == 404

    uninstall_resp = api_client.delete(
        "/api/plugins/installed/vela-skills",
        headers=AUTH_HEADERS,
    )
    assert uninstall_resp.status_code == 200

    with get_db_session() as session:
        rows = {row.name: row for row in session.query(SkillsRegistry).all()}
        assert rows["BrainstormingSkill"].enabled is False
        assert rows["MermaidGraphSkill"].enabled is False

    after_prompt = await build_system_prompt(_base_state("BrainstormingSkill"))
    assert brainstorm.prompt not in after_prompt
    assert "# Active Skill Instructions" not in after_prompt


def test_manifest_digest_ignores_empty_skills_for_legacy_compatibility():
    from plugins.service import _manifest_sha256

    legacy_payload = {
        "id": "vela-personas-legacy",
        "version": "1.0.0",
        "name": "Legacy Personas",
        "description": "Pre-PLG-02 remote persona pack.",
        "author": "Vela",
        "capabilities": ["personas"],
        "permissions": [],
        "minAppVersion": "1.0.0",
        "agents": [
            {
                "id": "teacher",
                "name": "Teacher",
                "description": "Teacher preset",
                "icon": "🎓",
                "system_prompt": "<persona_instructions>Teacher</persona_instructions>",
                "compact_prompt_instructions": "<persona><role>Teacher</role></persona>",
                "tool_names": ["web_search"],
            }
        ],
    }
    import hashlib

    legacy_digest = hashlib.sha256(
        json.dumps(legacy_payload, sort_keys=True).encode("utf-8")
    ).hexdigest()
    manifest = validate_plugin_manifest(legacy_payload)
    assert _manifest_sha256(manifest) == legacy_digest

    with_skills = copy.deepcopy(legacy_payload)
    with_skills["skills"] = [
        {
            "name": "BrainstormingSkill",
            "description": "Explore intent.",
            "prompt": "Ask one question at a time.",
        }
    ]
    assert _manifest_sha256(validate_plugin_manifest(with_skills)) != legacy_digest


def test_uninstall_keeps_shared_skill_enabled_and_allows_revoking_orphan_skill(api_client):
    from db.models import InstalledPlugin, Plugin, PluginVersion

    skill_entry = {
        "name": "BrainstormingSkill",
        "description": "Shared brainstorm skill.",
        "prompt": "### Shared Brainstorm\nAsk one question.",
    }
    remote_skill_entry = {
        "name": "RemoteStandaloneSkill",
        "description": "Remote-only standalone skill.",
        "prompt": "### Remote Standalone Prompt\nFollow remote rules.",
    }
    with get_db_session() as session:
        session.add(Plugin(id="skills-pack-a", name="Skills Pack A", latest_version="1.0.0"))
        session.add(Plugin(id="skills-pack-b", name="Skills Pack B", latest_version="1.0.0"))
        session.add(Plugin(id="remote-pack", name="Remote Pack", latest_version="2.0.0"))
        session.flush()
        session.add(
            PluginVersion(
                id="remote-pack@2.0.0",
                plugin_id="remote-pack",
                version="2.0.0",
                min_app_version="1.0.0",
                sha256="a" * 64,
                manifest_json={"id": "remote-pack", "skills": [remote_skill_entry]},
            )
        )
        session.add(
            InstalledPlugin(
                plugin_id="skills-pack-a",
                version="1.0.0",
                manifest_json={"id": "skills-pack-a", "skills": [skill_entry]},
                enabled=True,
            )
        )
        session.add(
            InstalledPlugin(
                plugin_id="skills-pack-b",
                version="1.0.0",
                manifest_json={"id": "skills-pack-b", "skills": [skill_entry]},
                enabled=True,
            )
        )
        session.add(
            SkillsRegistry(
                name="BrainstormingSkill",
                description="Shared brainstorm skill.",
                enabled=True,
            )
        )
        session.add(
            SkillsRegistry(
                name="RemoteStandaloneSkill",
                description="Remote-only standalone skill.",
                enabled=True,
            )
        )
        session.add(
            SkillsRegistry(
                name="RetiredSkill",
                description="Skill omitted from current catalog.",
                enabled=True,
            )
        )

    from plugins.service import get_active_skill_prompt

    with get_db_session() as session:
        assert (
            get_active_skill_prompt(session, "RemoteStandaloneSkill")
            == remote_skill_entry["prompt"]
        )

    assert (
        api_client.delete("/api/plugins/installed/skills-pack-a", headers=AUTH_HEADERS).status_code
        == 200
    )
    with get_db_session() as session:
        assert session.query(SkillsRegistry).filter_by(name="BrainstormingSkill").first().enabled is True

    assert (
        api_client.delete("/api/plugins/installed/skills-pack-b", headers=AUTH_HEADERS).status_code
        == 200
    )
    with get_db_session() as session:
        assert session.query(SkillsRegistry).filter_by(name="BrainstormingSkill").first().enabled is False

    revoke_resp = api_client.put(
        "/api/plugins/skills/RetiredSkill",
        json={"enabled": False},
        headers=AUTH_HEADERS,
    )
    assert revoke_resp.status_code == 200
    assert revoke_resp.json()["enabled"] is False
    with get_db_session() as session:
        assert session.query(SkillsRegistry).filter_by(name="RetiredSkill").first().enabled is False


def test_reinstall_upgrade_preserves_disabled_skill_preference(api_client):
    assert (
        api_client.post(
            "/api/plugins/installed",
            json={"plugin_id": "vela-skills"},
            headers=AUTH_HEADERS,
        ).status_code
        == 200
    )
    assert (
        api_client.put(
            "/api/plugins/skills/BrainstormingSkill",
            json={"enabled": False},
            headers=AUTH_HEADERS,
        ).status_code
        == 200
    )
    assert (
        api_client.post(
            "/api/plugins/installed",
            json={"plugin_id": "vela-skills"},
            headers=AUTH_HEADERS,
        ).status_code
        == 200
    )
    with get_db_session() as session:
        assert session.query(SkillsRegistry).filter_by(name="BrainstormingSkill").first().enabled is False
        assert session.query(SkillsRegistry).filter_by(name="MermaidGraphSkill").first().enabled is True
