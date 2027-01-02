"""Validation and built-in seed bundle builder for plugin manifests."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Iterable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from plugins.manifest import (
    AgentManifestEntry,
    EnvRequirement,
    InstallConfig,
    PluginManifest,
    SkillManifestEntry,
    ToolManifestEntry,
)
from utils import env_keys

BUNDLED_PERSONAS_PATH = Path(__file__).resolve().parent / "bundled_personas.json"
BUNDLED_SKILLS_PATH = Path(__file__).resolve().parent / "bundled_skills.json"
BUNDLED_GWORKSPACE_PATH = Path(__file__).resolve().parent / "bundled_gworkspace.json"
BUNDLED_SHIZUKU_PATH = Path(__file__).resolve().parent / "bundled_shizuku.json"
BUNDLED_CHECKIN_PATH = Path(__file__).resolve().parent / "bundled_checkin.json"
BUNDLED_UTILITIES_PATH = Path(__file__).resolve().parent / "bundled_utilities.json"
BUNDLED_DEVICE_AGENT_PATH = Path(__file__).resolve().parent / "bundled_device_agent.json"

DEVICE_AGENT_PLUGIN_ID = "vela-device-agent"
DEVICE_AGENT_ID = "device_agent"
DEVICE_AGENT_TRANSPORT = "pending_tasks"
DEVICE_AGENT_PERMISSION_TIER_RANK: dict[str, int] = {
    "low": 0,
    "medium": 1,
    "high": 2,
}
DEVICE_AGENT_TOOL_DESCRIPTIONS: dict[str, str] = {
    "device_screen_read": "Reads the current screen hierarchy and visible text.",
    "device_tap": "Taps an element or coordinate.",
    "device_type": "Types text into a focused field.",
    "device_scroll": "Scrolls in a direction.",
    "device_swipe": "Swipes in a direction.",
    "device_press_key": "Presses a system key (BACK/HOME/ENTER).",
    "device_open_app": "Opens an app by name or package.",
    "device_set_volume": "Sets volume level 0-100.",
    "device_screenshot": "Takes a screenshot.",
    "device_info": "Battery, screen, OS info.",
}
DEVICE_AGENT_TOOL_NAMES: tuple[str, ...] = tuple(DEVICE_AGENT_TOOL_DESCRIPTIONS)
DEVICE_AGENT_TOOL_SET: frozenset[str] = frozenset(DEVICE_AGENT_TOOL_NAMES)
DEVICE_TOOL_RISK_TIERS: dict[str, str] = {
    **{name: "low" for name in DEVICE_AGENT_TOOL_NAMES},
    "device_setting_put": "medium",
    "device_app_clear_data": "high",
    "device_app_permission_grant": "high",
    "device_app_permission_revoke": "high",
    "device_app_force_stop": "high",
    "device_app_set_state": "high",
    "device_app_install": "high",
    "device_app_uninstall": "high",
}
DEVICE_AGENT_AGENT_TOOL_NAMES: tuple[str, ...] = (
    "device_screen_read",
    "device_tap",
    "device_type",
    "device_scroll",
    "device_swipe",
    "device_press_key",
    "device_open_app",
    "device_set_volume",
    "device_info",
    "device_app_permission_grant",
    "device_app_permission_revoke",
    "device_setting_put",
    "device_app_force_stop",
    "device_app_set_state",
    "device_app_clear_data",
    "device_app_install",
    "device_app_uninstall",
)
DEVICE_AGENT_AGENT_TOOL_SET: frozenset[str] = frozenset(DEVICE_AGENT_AGENT_TOOL_NAMES)

UTILITIES_PLUGIN_ID = "vela-utilities"
UTILITIES_TOOL_DESCRIPTIONS: dict[str, str] = {
    "web_search": "Search the web for up-to-date information on a query.",
    "run_python_code": "Executes Python in a sandboxed server environment.",
}
UTILITIES_TOOL_NAMES: tuple[str, ...] = tuple(UTILITIES_TOOL_DESCRIPTIONS)
UTILITIES_TOOL_SET: frozenset[str] = frozenset(UTILITIES_TOOL_NAMES)
UTILITIES_ENV_REQUIREMENTS: tuple[dict[str, Any], ...] = (
    {
        "key": env_keys.TAVILY_API_KEY,
        "tool": "web_search",
        "description": "Required for Tavily web search; falls back to DuckDuckGo when missing.",
        "fallback": "duckduckgo",
        "optional": True,
        "settings_route": "/settings/cloud-providers",
    },
    {
        "key": env_keys.E2B_API_KEY,
        "tool": "run_python_code",
        "description": "Required for E2B Python sandbox execution; falls back to mock output when missing.",
        "fallback": "mock",
        "optional": True,
        "settings_route": "/settings/cloud-providers",
    },
)
ALLOWED_PLUGIN_ENV_KEYS: frozenset[str] = frozenset(
    {env_keys.TAVILY_API_KEY, env_keys.E2B_API_KEY}
)
_EXPECTED_UTILITIES_ENV_TUPLES: frozenset[tuple[str, str, str | None]] = frozenset(
    (item["tool"], item["key"], item["fallback"]) for item in UTILITIES_ENV_REQUIREMENTS
)

CHECKIN_PLUGIN_ID = "vela-checkin"
CHECKIN_AGENT_ID = "check-in"
CHECKIN_TOOL_DESCRIPTIONS: dict[str, str] = {
    "save_user_memory": "Saves distilled user facts to semantic memory.",
    "send_status_message": "Sends a brief status update message to the user.",
}
CHECKIN_TOOL_NAMES: tuple[str, ...] = tuple(CHECKIN_TOOL_DESCRIPTIONS)
CHECKIN_TOOL_SET: frozenset[str] = frozenset(CHECKIN_TOOL_NAMES)
DEFAULT_CHECKIN_INSTALL_CONFIG: dict[str, Any] = {
    "hour": 21,
    "minute": 0,
    "weekdays": [],
    "muted": False,
}

SHIZUKU_PLUGIN_ID = "vela-shizuku"
SHIZUKU_AGENT_ID = "device_agent"
SHIZUKU_TOOL_DESCRIPTIONS: dict[str, str] = {
    "device_app_permission_grant": "Grants runtime permission via Shizuku.",
    "device_app_permission_revoke": "Revokes runtime permission via Shizuku.",
    "device_setting_put": "Writes system/secure/global setting via Shizuku.",
    "device_app_force_stop": "Force-stops an app via Shizuku.",
    "device_app_set_state": "Enables/disables an app via Shizuku.",
    "device_app_clear_data": "Clears app data via Shizuku (destructive).",
    "device_app_install": "Installs APK via Shizuku.",
    "device_app_uninstall": "Uninstalls app via Shizuku (destructive).",
}
SHIZUKU_TOOL_NAMES: tuple[str, ...] = tuple(SHIZUKU_TOOL_DESCRIPTIONS)
SHIZUKU_TOOL_SET: frozenset[str] = frozenset(SHIZUKU_TOOL_NAMES)

GWORKSPACE_AGENT_ID = "google_workspace"
GWORKSPACE_TOOL_SCOPES: dict[str, tuple[str, ...]] = {
    "gmail_send_email": ("https://www.googleapis.com/auth/gmail.modify",),
    "gmail_read_emails": ("https://www.googleapis.com/auth/gmail.modify",),
    "calendar_list_events": ("https://www.googleapis.com/auth/calendar.events",),
    "calendar_create_event": ("https://www.googleapis.com/auth/calendar.events",),
}
GWORKSPACE_TOOL_NAMES: tuple[str, ...] = tuple(GWORKSPACE_TOOL_SCOPES)
GWORKSPACE_OAUTH_SCOPES: tuple[str, ...] = (
    "https://www.googleapis.com/auth/gmail.modify",
    "https://www.googleapis.com/auth/calendar.events",
)
GWORKSPACE_TOOL_DESCRIPTIONS: dict[str, str] = {
    "gmail_send_email": "Sends Gmail via server-side OAuth.",
    "gmail_read_emails": "Reads Gmail via server-side OAuth.",
    "calendar_list_events": "Lists Calendar events via server-side OAuth.",
    "calendar_create_event": "Creates Calendar events via server-side OAuth.",
}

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


def _validate_tool_name(tool_name: str, allowed_tools: frozenset[str], owner: str) -> None:
    if tool_name in EXCLUDED_PLUGIN_TOOLS:
        msg = f"Tool '{tool_name}' is excluded from plugin manifests"
        raise ValueError(msg)
    if tool_name not in allowed_tools:
        msg = f"Unknown tool '{tool_name}' in {owner}"
        raise ValueError(msg)


def _validate_agent_tools(agent: AgentManifestEntry, allowed_tools: frozenset[str]) -> None:
    if not agent.tool_names and not agent.allowed_tools:
        msg = f"Plugin agent '{agent.id}' must declare at least one allowed tool"
        raise ValueError(msg)
    ceiling = agent.allowed_tools or agent.tool_names
    if ceiling and agent.default_tools:
        allowed_set = set(ceiling)
        extra = [name for name in agent.default_tools if name not in allowed_set]
        if extra:
            msg = (
                f"Plugin agent '{agent.id}' default_tools must be a subset of allowed_tools "
                f"(unexpected: {', '.join(extra)})"
            )
            raise ValueError(msg)
    checked_names: list[str] = list(
        dict.fromkeys([*agent.tool_names, *agent.allowed_tools, *agent.default_tools])
    )
    for tool_name in checked_names:
        _validate_tool_name(tool_name, allowed_tools, f"agent '{agent.id}'")
        if tool_name in GWORKSPACE_TOOL_SCOPES and agent.id != GWORKSPACE_AGENT_ID:
            msg = (
                f"Google Workspace tool '{tool_name}' may only be bound to "
                f"'{GWORKSPACE_AGENT_ID}', not '{agent.id}'"
            )
            raise ValueError(msg)
        if tool_name in SHIZUKU_TOOL_SET and agent.id != SHIZUKU_AGENT_ID:
            msg = (
                f"Shizuku tool '{tool_name}' may only be bound to "
                f"'{SHIZUKU_AGENT_ID}', not '{agent.id}'"
            )
            raise ValueError(msg)


def _validate_device_agent_manifest(
    manifest: PluginManifest,
    seen_tool_names: set[str],
) -> None:
    if manifest.id != DEVICE_AGENT_PLUGIN_ID:
        return
    if manifest.agents:
        msg = (
            f"Plugin '{DEVICE_AGENT_PLUGIN_ID}' must declare its persona in 'agent', "
            "not 'agents[]'"
        )
        raise ValueError(msg)
    if manifest.permission_tier is None:
        msg = f"Plugin '{DEVICE_AGENT_PLUGIN_ID}' must declare permission_tier"
        raise ValueError(msg)
    if seen_tool_names != DEVICE_AGENT_TOOL_SET:
        msg = (
            f"Plugin '{DEVICE_AGENT_PLUGIN_ID}' must declare exact 10 non-Shizuku device tools "
            f"(got {len(seen_tool_names)})"
        )
        raise ValueError(msg)
    for tool in manifest.tools:
        if tool.permission_tier != DEVICE_TOOL_RISK_TIERS[tool.name]:
            msg = (
                f"Device tool '{tool.name}' must declare "
                f"permission_tier='{DEVICE_TOOL_RISK_TIERS[tool.name]}'"
            )
            raise ValueError(msg)
        if tool.capabilities.get("deviceAction") is not True:
            msg = f"Device tool '{tool.name}' must declare capabilities.deviceAction=true"
            raise ValueError(msg)
    if manifest.agent is None or manifest.agent.id != DEVICE_AGENT_ID:
        msg = f"Plugin '{DEVICE_AGENT_PLUGIN_ID}' must declare agent with id '{DEVICE_AGENT_ID}'"
        raise ValueError(msg)
    if (
        len(manifest.agent.tool_names) != len(DEVICE_AGENT_AGENT_TOOL_NAMES)
        or set(manifest.agent.tool_names) != DEVICE_AGENT_AGENT_TOOL_SET
    ):
        msg = (
            f"Plugin '{DEVICE_AGENT_PLUGIN_ID}' agent '{DEVICE_AGENT_ID}' must bind exact "
            f"17-tool registry parity (got {len(manifest.agent.tool_names)})"
        )
        raise ValueError(msg)


def _validate_env_requirements(
    manifest: PluginManifest,
    allowed_tools: frozenset[str],
    seen_tool_names: set[str],
) -> None:
    seen_env_pairs: set[tuple[str, str]] = set()
    for req in manifest.env_requirements:
        if req.key not in ALLOWED_PLUGIN_ENV_KEYS:
            msg = (
                f"Env requirement key '{req.key}' is not allowlisted "
                f"in plugin '{manifest.id}'"
            )
            raise ValueError(msg)
        if not req.settings_route.startswith("/settings/"):
            msg = (
                f"Env requirement settings_route '{req.settings_route}' must start with "
                f"'/settings/' in plugin '{manifest.id}'"
            )
            raise ValueError(msg)
        pair = (req.key, req.tool)
        if pair in seen_env_pairs:
            msg = (
                f"Manifest contains duplicate env requirement ({req.key}, {req.tool}) "
                f"in plugin '{manifest.id}'"
            )
            raise ValueError(msg)
        seen_env_pairs.add(pair)
        _validate_tool_name(req.tool, allowed_tools, f"plugin '{manifest.id}' env_requirements")
        if req.tool not in seen_tool_names:
            msg = (
                f"Env requirement '{req.key}' references undeclared tool '{req.tool}' "
                f"in plugin '{manifest.id}'"
            )
            raise ValueError(msg)
    if manifest.id != UTILITIES_PLUGIN_ID:
        return
    if seen_tool_names != UTILITIES_TOOL_SET:
        msg = (
            f"Plugin '{UTILITIES_PLUGIN_ID}' must declare exact tools "
            f"{sorted(UTILITIES_TOOL_SET)} (got {sorted(seen_tool_names)})"
        )
        raise ValueError(msg)
    for tool in manifest.tools:
        if tool.capabilities.get("needsApiKey") is not True:
            msg = f"Utility tool '{tool.name}' must declare capabilities.needsApiKey=true"
            raise ValueError(msg)
    actual_tuples = {(req.tool, req.key, req.fallback) for req in manifest.env_requirements}
    if actual_tuples != _EXPECTED_UTILITIES_ENV_TUPLES:
        msg = (
            f"Plugin '{UTILITIES_PLUGIN_ID}' must declare exact env_requirements "
            f"{sorted(_EXPECTED_UTILITIES_ENV_TUPLES)} (got {sorted(actual_tuples)})"
        )
        raise ValueError(msg)


def validate_plugin_manifest(
    raw: dict[str, Any] | PluginManifest,
    allowed_tools: frozenset[str] = ALLOWED_PLUGIN_TOOLS,
) -> PluginManifest:
    """Validate manifest structure, unique IDs, allowed tools, and excluded stubs."""
    manifest = raw if isinstance(raw, PluginManifest) else PluginManifest.model_validate(raw)
    seen_ids: set[str] = set()
    for agent in manifest.agents:
        if agent.id in seen_ids:
            msg = f"Manifest contains duplicate agent id '{agent.id}' in plugin '{manifest.id}'"
            raise ValueError(msg)
        seen_ids.add(agent.id)
        _validate_agent_tools(agent, allowed_tools)

    if manifest.agent is not None:
        if manifest.agent.id in seen_ids:
            msg = f"Manifest contains duplicate agent id '{manifest.agent.id}' in plugin '{manifest.id}'"
            raise ValueError(msg)
        _validate_agent_tools(manifest.agent, allowed_tools)

    seen_skill_names: set[str] = set()
    for skill in manifest.skills:
        if skill.name in EXCLUDED_SKILL_NAMES:
            msg = f"Skill '{skill.name}' is an excluded stub in plugin manifests"
            raise ValueError(msg)
        if skill.name in seen_skill_names:
            msg = f"Manifest contains duplicate skill name '{skill.name}' in plugin '{manifest.id}'"
            raise ValueError(msg)
        seen_skill_names.add(skill.name)

    seen_tool_names: set[str] = set()
    for tool in manifest.tools:
        if tool.name in seen_tool_names:
            msg = f"Manifest contains duplicate tool name '{tool.name}' in plugin '{manifest.id}'"
            raise ValueError(msg)
        seen_tool_names.add(tool.name)
        _validate_tool_name(tool.name, allowed_tools, f"plugin '{manifest.id}'")
        if tool.name in SHIZUKU_TOOL_SET and tool.capabilities.get("needsShizuku") is not True:
            msg = f"Shizuku tool '{tool.name}' must declare capabilities.needsShizuku=true"
            raise ValueError(msg)
        if tool.name in SHIZUKU_TOOL_SET and manifest.id != SHIZUKU_PLUGIN_ID:
            msg = (
                f"Shizuku tool '{tool.name}' may only be declared in plugin "
                f"'{SHIZUKU_PLUGIN_ID}', not '{manifest.id}'"
            )
            raise ValueError(msg)
    if manifest.id == SHIZUKU_PLUGIN_ID and seen_tool_names != SHIZUKU_TOOL_SET:
        msg = (
            f"Plugin '{SHIZUKU_PLUGIN_ID}' must declare exact 8-entry Shizuku allowlist parity "
            f"(got {len(seen_tool_names)} tools)"
        )
        raise ValueError(msg)
    if manifest.id == CHECKIN_PLUGIN_ID:
        if seen_tool_names != CHECKIN_TOOL_SET:
            msg = (
                f"Plugin '{CHECKIN_PLUGIN_ID}' must bind exact tools "
                f"{sorted(CHECKIN_TOOL_SET)} (got {sorted(seen_tool_names)})"
            )
            raise ValueError(msg)
        declared_agents = list(manifest.agents)
        if manifest.agent is not None:
            declared_agents.append(manifest.agent)
        for agent in declared_agents:
            if set(agent.tool_names) != CHECKIN_TOOL_SET:
                msg = (
                    f"Plugin '{CHECKIN_PLUGIN_ID}' agent '{agent.id}' must bind exact tools "
                    f"{sorted(CHECKIN_TOOL_SET)} (got {sorted(agent.tool_names)})"
                )
                raise ValueError(msg)
    _validate_device_agent_manifest(manifest, seen_tool_names)
    _validate_env_requirements(manifest, allowed_tools, seen_tool_names)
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


def build_utilities_bundle(
    version: str = "1.0.0",
    tool_instances: Iterable[Any] | None = None,
) -> PluginManifest:
    """Build the bundled web + code utilities plugin manifest from snapshot or live core tools."""
    if tool_instances is None:
        raw = json.loads(BUNDLED_UTILITIES_PATH.read_text(encoding="utf-8"))
        if version != raw.get("version"):
            raw["version"] = version
        return validate_plugin_manifest(raw)

    by_name = {tool.name: tool for tool in tool_instances}
    tool_entries: list[ToolManifestEntry] = []
    for tool_name in UTILITIES_TOOL_NAMES:
        if tool_name not in by_name:
            msg = f"Utility tool '{tool_name}' is missing from registered tools_list"
            raise ValueError(msg)
        description = UTILITIES_TOOL_DESCRIPTIONS.get(tool_name) or (
            str(getattr(by_name[tool_name], "description", "")).strip()
        )
        tool_entries.append(
            ToolManifestEntry(
                name=tool_name,
                description=description,
                capabilities={"needsApiKey": True},
            )
        )

    return validate_plugin_manifest(
        PluginManifest(
            id=UTILITIES_PLUGIN_ID,
            version=version,
            name="Web + Code Utilities",
            description="Web search and sandboxed Python code execution tools gated by API keys.",
            author="Vela",
            capabilities=["tools", "env_requirements"],
            permissions=[],
            minAppVersion="1.0.0",
            tools=tool_entries,
            env_requirements=[EnvRequirement.model_validate(item) for item in UTILITIES_ENV_REQUIREMENTS],
        )
    )


def build_device_agent_bundle(
    version: str = "1.0.0",
    tool_instances: Iterable[Any] | None = None,
    agent_config: Any | None = None,
    prompts: dict[str, str] | None = None,
) -> PluginManifest:
    """Build the bundled device agent plugin manifest from snapshot or live core objects."""
    if tool_instances is None and agent_config is None:
        raw = json.loads(BUNDLED_DEVICE_AGENT_PATH.read_text(encoding="utf-8"))
        if version != raw.get("version"):
            raw["version"] = version
        return validate_plugin_manifest(raw)

    if tool_instances is None or agent_config is None:
        msg = "Both tool_instances and agent_config are required when building from live objects"
        raise ValueError(msg)

    by_name = {tool.name: tool for tool in tool_instances}
    tool_entries: list[ToolManifestEntry] = []
    for tool_name in DEVICE_AGENT_TOOL_NAMES:
        if tool_name not in by_name:
            msg = f"Device agent tool '{tool_name}' is missing from registered tools_list"
            raise ValueError(msg)
        description = DEVICE_AGENT_TOOL_DESCRIPTIONS.get(tool_name) or (
            str(getattr(by_name[tool_name], "description", "")).strip()
        )
        tool_entries.append(
            ToolManifestEntry(
                name=tool_name,
                description=description,
                capabilities={"deviceAction": True},
                permission_tier="low",
            )
        )

    prompt_map = prompts or {}
    agent_entry = AgentManifestEntry(
        id=agent_config.identifier,
        name=agent_config.display_name,
        description=agent_config.description,
        icon=PRESET_AGENT_ICONS.get(agent_config.identifier, "📱"),
        system_prompt=prompt_map.get(agent_config.identifier, agent_config.prompt_instructions),
        compact_prompt_instructions=agent_config.compact_prompt_instructions,
        tool_names=[name for name in agent_config.tool_names if name not in EXCLUDED_PLUGIN_TOOLS],
    )

    return validate_plugin_manifest(
        PluginManifest(
            id=DEVICE_AGENT_PLUGIN_ID,
            version=version,
            name="Device Agent",
            description=(
                "On-device Android automation tools and persona routed through "
                "the core pending_tasks mailbox."
            ),
            author="Vela",
            capabilities=["tools", "personas", "permission_tier"],
            permissions=["device:automation"],
            minAppVersion="1.0.0",
            permission_tier="low",
            tools=tool_entries,
            agent=agent_entry,
        )
    )


def build_shizuku_bundle(
    version: str = "1.0.0",
    tool_instances: Iterable[Any] | None = None,
) -> PluginManifest:
    """Build the bundled Shizuku plugin manifest from snapshot or live core tools."""
    if tool_instances is None:
        raw = json.loads(BUNDLED_SHIZUKU_PATH.read_text(encoding="utf-8"))
        if version != raw.get("version"):
            raw["version"] = version
        return validate_plugin_manifest(raw)

    by_name = {tool.name: tool for tool in tool_instances}
    tool_entries: list[ToolManifestEntry] = []
    for tool_name in SHIZUKU_TOOL_NAMES:
        if tool_name not in by_name:
            msg = f"Shizuku tool '{tool_name}' is missing from registered tools_list"
            raise ValueError(msg)
        description = SHIZUKU_TOOL_DESCRIPTIONS.get(tool_name) or (
            str(getattr(by_name[tool_name], "description", "")).strip()
        )
        tool_entries.append(
            ToolManifestEntry(
                name=tool_name,
                description=description,
                capabilities={"needsShizuku": True},
            )
        )

    return validate_plugin_manifest(
        PluginManifest(
            id=SHIZUKU_PLUGIN_ID,
            version=version,
            name="Shizuku Privileged Ops",
            description="Allowlisted privileged Android operations gated by Shizuku.",
            author="Vela",
            capabilities=["tools", "shizuku"],
            permissions=["device:shizuku"],
            minAppVersion="1.0.0",
            tools=tool_entries,
        )
    )


def build_gworkspace_bundle(
    version: str = "1.0.0",
    tool_instances: Iterable[Any] | None = None,
    agent_config: Any | None = None,
    prompts: dict[str, str] | None = None,
) -> PluginManifest:
    """Build the bundled Google Workspace plugin manifest from snapshot or live core objects."""
    if tool_instances is None and agent_config is None:
        raw = json.loads(BUNDLED_GWORKSPACE_PATH.read_text(encoding="utf-8"))
        if version != raw.get("version"):
            raw["version"] = version
        return validate_plugin_manifest(raw)

    if tool_instances is None or agent_config is None:
        msg = "Both tool_instances and agent_config are required when building from live objects"
        raise ValueError(msg)

    by_name = {tool.name: tool for tool in tool_instances}
    tool_entries: list[ToolManifestEntry] = []
    for tool_name in GWORKSPACE_TOOL_NAMES:
        if tool_name not in by_name:
            msg = f"Google Workspace tool '{tool_name}' is missing from registered tools_list"
            raise ValueError(msg)
        description = GWORKSPACE_TOOL_DESCRIPTIONS.get(tool_name) or (
            str(getattr(by_name[tool_name], "description", "")).strip()
        )
        tool_entries.append(
            ToolManifestEntry(
                name=tool_name,
                description=description,
                oauth_scopes=list(GWORKSPACE_TOOL_SCOPES[tool_name]),
            )
        )

    prompt_map = prompts or {}
    agent_entry = AgentManifestEntry(
        id=agent_config.identifier,
        name=agent_config.display_name,
        description=agent_config.description,
        icon=PRESET_AGENT_ICONS.get(agent_config.identifier, "🔑"),
        system_prompt=prompt_map.get(agent_config.identifier, agent_config.prompt_instructions),
        compact_prompt_instructions=agent_config.compact_prompt_instructions,
        tool_names=[name for name in agent_config.tool_names if name not in EXCLUDED_PLUGIN_TOOLS],
    )

    return validate_plugin_manifest(
        PluginManifest(
            id="vela-google-workspace",
            version=version,
            name="Google Workspace",
            description="Gmail and Calendar automation tools gated by Google OAuth.",
            author="Vela",
            capabilities=["tools", "oauth", "personas"],
            permissions=["oauth:google"],
            minAppVersion="1.0.0",
            tools=tool_entries,
            oauth_scopes=list(GWORKSPACE_OAUTH_SCOPES),
            agent=agent_entry,
        )
    )


def build_checkin_bundle(
    version: str = "1.0.0",
    skill_instance: Any | None = None,
    agent_config: Any | None = None,
    prompts: dict[str, str] | None = None,
    default_config: dict[str, Any] | InstallConfig | None = None,
) -> PluginManifest:
    """Build the bundled check-in plugin manifest from snapshot or live core objects."""
    if skill_instance is None and agent_config is None:
        raw = json.loads(BUNDLED_CHECKIN_PATH.read_text(encoding="utf-8"))
        if version != raw.get("version"):
            raw["version"] = version
        if default_config is not None:
            raw["install_config"] = (
                default_config.model_dump()
                if isinstance(default_config, InstallConfig)
                else default_config
            )
        return validate_plugin_manifest(raw)

    if skill_instance is None or agent_config is None:
        msg = "Both skill_instance and agent_config are required when building from live objects"
        raise ValueError(msg)

    skill_entries = extract_skills_from_instances([skill_instance])
    tool_entries = [
        ToolManifestEntry(name=tool_name, description=CHECKIN_TOOL_DESCRIPTIONS[tool_name])
        for tool_name in CHECKIN_TOOL_NAMES
    ]
    prompt_map = prompts or {}
    agent_entry = AgentManifestEntry(
        id=agent_config.identifier,
        name=agent_config.display_name,
        description=agent_config.description,
        icon=PRESET_AGENT_ICONS.get(agent_config.identifier, "📝"),
        system_prompt=prompt_map.get(agent_config.identifier, agent_config.prompt_instructions),
        compact_prompt_instructions=agent_config.compact_prompt_instructions,
        tool_names=[name for name in agent_config.tool_names if name not in EXCLUDED_PLUGIN_TOOLS],
    )
    install_config = (
        default_config
        if isinstance(default_config, InstallConfig)
        else InstallConfig.model_validate(
            DEFAULT_CHECKIN_INSTALL_CONFIG if default_config is None else default_config
        )
    )
    return validate_plugin_manifest(
        PluginManifest(
            id=CHECKIN_PLUGIN_ID,
            version=version,
            name="Daily Check-in",
            description="Gentle daily check-in guide with scheduled reminder config.",
            author="Vela",
            capabilities=["personas", "skills", "tools", "install_config"],
            permissions=["notifications:schedule"],
            minAppVersion="1.0.0",
            skills=skill_entries,
            tools=tool_entries,
            agent=agent_entry,
            install_config=install_config,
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
