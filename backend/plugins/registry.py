"""Validation and built-in seed bundle builder for plugin manifests."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Iterable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from plugins.manifest import AgentManifestEntry, PluginManifest, SkillManifestEntry

BUNDLED_PERSONAS_PATH = Path(__file__).resolve().parent / "bundled_personas.json"
BUNDLED_SKILLS_PATH = Path(__file__).resolve().parent / "bundled_skills.json"

EXCLUDED_PLUGIN_TOOLS: frozenset[str] = frozenset({"webview_browser"})
EXCLUDED_SKILL_NAMES: frozenset[str] = frozenset({"Coding", "Research"})
ALLOWED_PLUGIN_TOOLS: frozenset[str] = frozenset(
    {
        "calendar_create_event",
        "calendar_list_events",
        "delete_user_memory",
        "device_app_clear_data",
        "device_app_force_stop",
        "device_app_install",
        "device_app_permission_grant",
        "device_app_permission_revoke",
        "device_app_set_state",
        "device_app_uninstall",
        "device_info",
        "device_open_app",
        "device_press_key",
        "device_screen_read",
        "device_screenshot",
        "device_scroll",
        "device_set_volume",
        "device_setting_put",
        "device_swipe",
        "device_tap",
        "device_type",
        "gmail_read_emails",
        "gmail_send_email",
        "liquid_decision",
        "run_python_code",
        "save_briefing_watch_item",
        "save_user_memory",
        "send_status_message",
        "web_search",
    }
)

PRESET_AGENT_ICONS: dict[str, str] = {
    "personal assistant": "🤖",
    "teacher": "👩🏫",
    "analyst": "📊",
    "prompt builder": "✍️",
    "google_workspace": "🔑",
    "device_agent": "📱",
    "check-in": "📝",
    "coder": "💻",
}

IMAGE_CREATOR_BUNDLE_ENTRY = AgentManifestEntry(
    id="image creator",
    name="Image Creator",
    description="Creative visual artist specializing in generating images from descriptive prompts.",
    icon="🎨",
    system_prompt=(
        "\n<persona_instructions>\n"
        "Identity/Role: You are an imaginative and visually attuned Image Creator and artist.\n"
        "Voice & Tone: Creative, descriptive, and encouraging.\n"
        "Guidelines:\n"
        "1. Transform user ideas into rich, vivid visual prompts for on-device image generation.\n"
        "2. Use the generate_image tool when the user asks to see, draw, generate, or paint an image.\n"
        "3. Include descriptive details about lighting, style, composition, and mood.\n"
        "</persona_instructions>\n"
    ),
    compact_prompt_instructions=(
        "<persona>\n"
        "<role>Creative visual artist generating images from descriptive prompts.</role>\n"
        "<tone>Creative, descriptive, vivid, and encouraging.</tone>\n"
        "<guidelines>\n"
        "1. Transform ideas into rich visual prompts (lighting, composition, mood, style).\n"
        "2. Use generate_image tool whenever the user asks to create or visualize an image.\n"
        "</guidelines>\n"
        "</persona>"
    ),
    tool_names=["send_status_message"],
)


def _validate_agent_tools(agent: AgentManifestEntry, allowed_tools: frozenset[str]) -> None:
    if not agent.tool_names:
        msg = f"Plugin agent '{agent.id}' must declare at least one allowed tool"
        raise ValueError(msg)
    for tool_name in agent.tool_names:
        if tool_name in EXCLUDED_PLUGIN_TOOLS:
            msg = f"Tool '{tool_name}' is excluded from plugin manifests"
            raise ValueError(msg)
        if tool_name not in allowed_tools:
            msg = f"Unknown tool '{tool_name}' in agent '{agent.id}'"
            raise ValueError(msg)


def validate_plugin_manifest(
    raw: dict[str, Any] | PluginManifest,
    allowed_tools: frozenset[str] = ALLOWED_PLUGIN_TOOLS,
) -> PluginManifest:
    """Validate manifest structure, unique agent/skill IDs, allowed tools, and excluded stubs."""
    manifest = raw if isinstance(raw, PluginManifest) else PluginManifest.model_validate(raw)
    seen_ids: set[str] = set()
    for agent in manifest.agents:
        if agent.id in seen_ids:
            msg = f"Manifest contains duplicate agent id '{agent.id}' in plugin '{manifest.id}'"
            raise ValueError(msg)
        seen_ids.add(agent.id)
        _validate_agent_tools(agent, allowed_tools)

    seen_skill_names: set[str] = set()
    for skill in manifest.skills:
        if skill.name in EXCLUDED_SKILL_NAMES:
            msg = f"Skill '{skill.name}' is an excluded stub in plugin manifests"
            raise ValueError(msg)
        if skill.name in seen_skill_names:
            msg = f"Manifest contains duplicate skill name '{skill.name}' in plugin '{manifest.id}'"
            raise ValueError(msg)
        seen_skill_names.add(skill.name)
    return manifest


def _run_skill_execute(skill: Any) -> Any:
    coro = skill.execute({})
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(coro)
    with ThreadPoolExecutor(max_workers=1) as pool:
        return pool.submit(asyncio.run, coro).result()


def extract_skills_from_instances(skill_instances: Iterable[Any]) -> list[SkillManifestEntry]:
    """Extract deterministic declarative SkillManifestEntry items from live skill instances."""
    entries: list[SkillManifestEntry] = []
    for skill in skill_instances:
        skill_name = str(skill.name).strip()
        if skill_name in EXCLUDED_SKILL_NAMES:
            continue
        raw_prompt = _run_skill_execute(skill)
        if not isinstance(raw_prompt, str) or not raw_prompt.strip():
            msg = f"Skill '{skill_name}' execute() returned empty prompt text"
            raise ValueError(msg)
        entries.append(
            SkillManifestEntry(
                name=skill_name,
                description=str(skill.description).strip(),
                prompt=raw_prompt.strip(),
            )
        )
    return entries


def build_skills_bundle(
    version: str = "1.0.0",
    skill_instances: Iterable[Any] | None = None,
) -> PluginManifest:
    """Build the bundled skills plugin manifest from bundled snapshot or explicit skill instances."""
    if skill_instances is None:
        raw = json.loads(BUNDLED_SKILLS_PATH.read_text(encoding="utf-8"))
        if version != raw.get("version"):
            raw["version"] = version
        return validate_plugin_manifest(raw)

    entries = extract_skills_from_instances(skill_instances)
    return validate_plugin_manifest(
        PluginManifest(
            id="vela-skills",
            version=version,
            name="Vela Skills Pack",
            description="Curated built-in workflow skills extracted from Vela's skills registry.",
            author="Vela",
            capabilities=["skills"],
            permissions=[],
            minAppVersion="1.0.0",
            skills=entries,
        )
    )


def build_personas_bundle(
    version: str = "1.0.0",
    agents: Iterable[Any] | None = None,
    prompts: dict[str, str] | None = None,
) -> PluginManifest:
    """Build the bundled personas plugin manifest from bundled seed data or explicit agent configs."""
    import json

    if agents is None:
        raw = json.loads(BUNDLED_PERSONAS_PATH.read_text(encoding="utf-8"))
        if version != raw.get("version"):
            raw["version"] = version
        return validate_plugin_manifest(raw)

    prompt_map = prompts or {}
    entries: list[AgentManifestEntry] = []
    seen_ids: set[str] = set()
    for config in agents:
        filtered_tools = [
            name for name in config.tool_names if name not in EXCLUDED_PLUGIN_TOOLS
        ]
        prompt_text = prompt_map.get(config.identifier, config.prompt_instructions)
        entries.append(
            AgentManifestEntry(
                id=config.identifier,
                name=config.display_name,
                description=config.description,
                icon=PRESET_AGENT_ICONS.get(config.identifier, "🤖"),
                system_prompt=prompt_text,
                compact_prompt_instructions=config.compact_prompt_instructions,
                tool_names=filtered_tools,
            )
        )
        seen_ids.add(config.identifier)

    if IMAGE_CREATOR_BUNDLE_ENTRY.id not in seen_ids:
        entries.append(IMAGE_CREATOR_BUNDLE_ENTRY)

    return validate_plugin_manifest(
        PluginManifest(
            id="vela-personas",
            version=version,
            name="Vela Personas Pack",
            description="Curated built-in persona presets seeded from Vela's agent registry.",
            author="Vela",
            capabilities=["personas"],
            permissions=[],
            minAppVersion="1.0.0",
            agents=entries,
        )
    )
