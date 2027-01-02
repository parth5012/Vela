"""Plugin catalog sync, install/uninstall lifecycle, starter persistence, and fallback service."""

from __future__ import annotations

import hashlib
import json
import threading
import time
from collections.abc import Callable, Mapping
from functools import lru_cache
from pathlib import Path
from typing import Any

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from db.models import (
    InstalledPlugin,
    Plugin,
    PluginStarter,
    PluginVersion,
    SkillsRegistry,
    SystemSetting,
    UserPersonaTools,
    utcnow_naive,
)
from db.session import get_db_session
from plugins.manifest import (
    AgentManifestEntry,
    InstallConfig,
    PluginManifest,
    StarterPluginManifest,
)
from plugins.registry import (
    BUNDLED_CHECKIN_PATH,
    BUNDLED_DEVICE_AGENT_PATH,
    BUNDLED_GWORKSPACE_PATH,
    BUNDLED_SHIZUKU_PATH,
    BUNDLED_SKILLS_PATH,
    BUNDLED_UTILITIES_PATH,
    DEVICE_AGENT_PERMISSION_TIER_RANK,
    DEVICE_AGENT_PLUGIN_ID,
    DEVICE_AGENT_TRANSPORT,
    DEVICE_TOOL_RISK_TIERS,
    EXCLUDED_PLUGIN_TOOLS,
    GWORKSPACE_TOOL_SCOPES,
    SHIZUKU_PLUGIN_ID,
    SHIZUKU_TOOL_SET,
    build_checkin_bundle,
    build_device_agent_bundle,
    build_gworkspace_bundle,
    build_personas_bundle,
    build_shizuku_bundle,
    build_skills_bundle,
    build_utilities_bundle,
    validate_plugin_manifest,
)
from plugins.store import (
    PluginStoreClient,
    PluginStoreUnavailableError,
    PluginVerificationError,
)
from utils import config, env_keys
from utils.auth_gate import resolve_oauth_grant_status
from utils.logger import StructuredLogger

BUNDLED_PERSONAS_PATH = Path(__file__).resolve().parent / "bundled_personas.json"
logger = StructuredLogger("PluginService")


class PluginNotFoundError(LookupError):
    """Raised when a requested plugin or plugin version does not exist."""


class PluginCapabilityError(PermissionError):
    """Raised when a plugin requires a device capability that is not granted."""


def validate_permission_tier(permission_tier: str | None) -> str | None:
    """Validate an optional device permission tier ('low', 'medium', or 'high')."""
    if permission_tier is None:
        return None
    normalized = permission_tier.strip().lower()
    if normalized not in DEVICE_AGENT_PERMISSION_TIER_RANK:
        allowed = ", ".join(DEVICE_AGENT_PERMISSION_TIER_RANK)
        msg = f"Invalid permission_tier '{permission_tier}' (expected one of: {allowed})"
        raise ValueError(msg)
    return normalized


def filter_tools_by_permission_tier(
    tool_names: list[str],
    permission_tier: str | None,
) -> list[str]:
    """Filter device tools whose risk tier exceeds permission_tier."""
    normalized = validate_permission_tier(permission_tier)
    if normalized is None:
        return tool_names
    max_rank = DEVICE_AGENT_PERMISSION_TIER_RANK[normalized]
    return [
        name
        for name in tool_names
        if (
            (risk_tier := DEVICE_TOOL_RISK_TIERS.get(name)) is None
            or DEVICE_AGENT_PERMISSION_TIER_RANK[risk_tier] <= max_rank
        )
    ]


def resolve_device_agent_permission_status(
    manifest: PluginManifest,
) -> dict[str, Any]:
    """Build normalized permission tier and core transport status for vela-device-agent."""
    effective_tier = validate_permission_tier(manifest.permission_tier) or "low"
    max_rank = DEVICE_AGENT_PERMISSION_TIER_RANK[effective_tier]
    allowed_tools = [
        name
        for name, tier in DEVICE_TOOL_RISK_TIERS.items()
        if DEVICE_AGENT_PERMISSION_TIER_RANK[tier] <= max_rank
    ]
    return {
        "permission_tier": effective_tier,
        "transport": DEVICE_AGENT_TRANSPORT,
        "shizuku_plugin_id": SHIZUKU_PLUGIN_ID,
        "allowed_tools": allowed_tools,
        "tool_tiers": dict(DEVICE_TOOL_RISK_TIERS),
    }


def resolve_shizuku_capability_status(has_shizuku: bool | None) -> dict[str, Any]:
    """Build normalized capability gate status for Shizuku-gated plugins."""
    granted = bool(has_shizuku)
    return {
        "granted": granted,
        "has_shizuku": granted,
        "required_capability": "needsShizuku",
    }


_SYNTHETIC_ENV_PLACEHOLDERS: dict[str, frozenset[str]] = {
    env_keys.TAVILY_API_KEY: frozenset({"mock_key"}),
}


def resolve_env_requirements(
    manifest: PluginManifest,
    env: Mapping[str, str] | None = None,
) -> dict[str, Any]:
    """Resolve per-key and per-tool availability for a plugin's env_requirements."""
    missing_keys: list[str] = []
    satisfied_keys: list[str] = []
    seen_missing: set[str] = set()
    seen_satisfied: set[str] = set()
    grouped: dict[str, list[Any]] = {}

    for req in manifest.env_requirements:
        raw_value = env.get(req.key, "") if env is not None else config.get(req.key, "")
        cleaned = str(raw_value or "").strip()
        placeholders = _SYNTHETIC_ENV_PLACEHOLDERS.get(req.key, frozenset())
        present = bool(cleaned) and cleaned not in placeholders
        if present:
            if req.key not in seen_satisfied:
                satisfied_keys.append(req.key)
                seen_satisfied.add(req.key)
        elif req.key not in seen_missing:
            missing_keys.append(req.key)
            seen_missing.add(req.key)
        grouped.setdefault(req.tool, []).append((req, present))

    tools: dict[str, dict[str, Any]] = {}
    for tool_name, items in grouped.items():
        tool_missing = [req.key for req, present in items if not present]
        tool_required = [req.key for req, _present in items]
        available = not tool_missing
        relevant_items = items if available else [(req, present) for req, present in items if not present]
        fallback_available = bool(relevant_items) and all(
            req.optional and bool(req.fallback) for req, _present in relevant_items
        )
        fallback = (
            next((req.fallback for req, _present in relevant_items if req.fallback), None)
            if fallback_available
            else None
        )
        tools[tool_name] = {
            "available": available,
            "enabled": available,
            "missing_keys": tool_missing,
            "required_keys": tool_required,
            "fallback_available": fallback_available,
            "fallback_active": (not available) and fallback_available,
            "fallback": fallback,
        }

    return {
        "all_satisfied": not missing_keys,
        "missing_keys": missing_keys,
        "satisfied_keys": satisfied_keys,
        "tools": tools,
    }


@lru_cache(maxsize=2)
def _load_utilities_manifest_cached(
    utilities_path_str: str,
    utilities_mtime_ns: int | None,
) -> PluginManifest:
    if utilities_mtime_ns is not None:
        raw = json.loads(Path(utilities_path_str).read_text(encoding="utf-8"))
        return validate_plugin_manifest(raw)
    return build_utilities_bundle()


def resolve_tool_env_availability(
    env: Mapping[str, str] | None = None,
) -> dict[str, dict[str, Any]]:
    """Return resolved env availability keyed by tool name for bundled utility tools."""
    try:
        manifest = _load_utilities_manifest_cached(
            str(BUNDLED_UTILITIES_PATH),
            _file_mtime_ns(BUNDLED_UTILITIES_PATH),
        )
        return resolve_env_requirements(manifest, env=env)["tools"]
    except (OSError, ValueError, TypeError) as exc:
        logger.warning(
            "Unable to resolve utility tool env availability; failing open",
            error=str(exc),
        )
        return {}


def manifest_requires_shizuku(manifest: PluginManifest) -> bool:
    """Return True when the manifest declares Shizuku tools or needsShizuku=true."""
    if manifest.id == SHIZUKU_PLUGIN_ID:
        return True
    if any(
        tool.capabilities.get("needsShizuku") is True or tool.name in SHIZUKU_TOOL_SET
        for tool in manifest.tools
    ):
        return True
    agents = list(manifest.agents)
    if manifest.agent is not None:
        agents.append(manifest.agent)
    return any(tool_name in SHIZUKU_TOOL_SET for agent in agents for tool_name in agent.tool_names)


def _requires_shizuku_for_install(manifest: PluginManifest, trusted_bundled: bool) -> bool:
    if trusted_bundled and manifest.id in {"vela-personas", DEVICE_AGENT_PLUGIN_ID}:
        return False
    return manifest_requires_shizuku(manifest)


def _schedule_setting_key(plugin_id: str) -> str:
    return f"plugin.{plugin_id}.schedule"


def _parse_install_config_value(raw_value: str) -> dict[str, Any] | None:
    try:
        parsed = json.loads(raw_value)
        return InstallConfig.model_validate(parsed).model_dump()
    except (ValueError, TypeError):
        return None


def _read_install_config(session: Session, plugin_id: str) -> dict[str, Any] | None:
    row = session.query(SystemSetting).filter_by(key=_schedule_setting_key(plugin_id)).first()
    if row is None:
        return None
    return _parse_install_config_value(row.value)


def _read_all_install_configs(session: Session) -> dict[str, dict[str, Any]]:
    rows = (
        session.query(SystemSetting)
        .filter(SystemSetting.key.like("plugin.%.schedule"))
        .all()
    )
    configs: dict[str, dict[str, Any]] = {}
    for row in rows:
        if not row.key.startswith("plugin.") or not row.key.endswith(".schedule"):
            continue
        plugin_id = row.key[len("plugin.") : -len(".schedule")]
        parsed = _parse_install_config_value(row.value)
        if parsed is not None:
            configs[plugin_id] = parsed
    return configs


def _write_install_config(session: Session, plugin_id: str, config: InstallConfig) -> dict[str, Any]:
    dumped = config.model_dump()
    encoded = json.dumps(dumped, sort_keys=True)
    key = _schedule_setting_key(plugin_id)
    row = session.query(SystemSetting).filter_by(key=key).first()
    if row is None:
        session.add(SystemSetting(key=key, value=encoded, updated_at=utcnow_naive()))
    else:
        row.value = encoded
        row.updated_at = utcnow_naive()
    return dumped


def _delete_install_config(session: Session, plugin_id: str) -> None:
    session.query(SystemSetting).filter_by(key=_schedule_setting_key(plugin_id)).delete(
        synchronize_session=False
    )


def _manifest_sha256(manifest: PluginManifest) -> str:
    payload = manifest.model_dump(by_alias=True)
    for optional_key in (
        "skills",
        "tools",
        "oauth_scopes",
        "agent",
        "install_config",
        "env_requirements",
        "permission_tier",
    ):
        if not payload.get(optional_key):
            payload.pop(optional_key, None)
    encoded = json.dumps(payload, sort_keys=True).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _serialize_plugin(
    manifest: PluginManifest,
    installed_state: tuple[bool, str] | None,
    skill_enabled_by_name: dict[str, bool] | None = None,
    template: dict[str, Any] | None = None,
    grant_status: dict | None = None,
    capability_status: dict | None = None,
    install_config: dict[str, Any] | None = None,
    env_status: dict[str, Any] | None = None,
    permission_status: dict[str, Any] | None = None,
) -> dict[str, Any]:
    data = dict(template) if template is not None else manifest.model_dump(by_alias=True)
    if installed_state is None:
        data["installed"] = False
        data["installed_version"] = None
    else:
        enabled, version = installed_state
        data["installed"] = bool(enabled)
        data["installed_version"] = version
    if "starter_cards" not in data:
        data["starter_cards"] = []
    data.setdefault("tools", [])
    data.setdefault("oauth_scopes", [])
    data.setdefault("agent", None)
    if install_config is not None:
        data["install_config"] = install_config
    if grant_status is not None:
        data["grant_status"] = grant_status
    if capability_status is not None:
        data["capability_status"] = capability_status
    if env_status is not None:
        data["env_status"] = env_status
    if permission_status is not None:
        data["permission_status"] = permission_status
    enabled_map = skill_enabled_by_name or {}
    skills = data.get("skills")
    if isinstance(skills, list):
        data["skills"] = [
            {**skill, "enabled": bool(enabled_map.get(skill.get("name", ""), False))}
            for skill in skills
        ]
    return data


def _serialize_installed(
    row: InstalledPlugin,
    install_config: dict[str, Any] | None = None,
) -> dict:
    payload = row.manifest_json if isinstance(row.manifest_json, dict) else {}
    result = {
        "plugin_id": row.plugin_id,
        "version": row.version,
        "enabled": bool(row.enabled),
        "installed_at": row.installed_at.isoformat() if row.installed_at else None,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
        "agents": payload.get("agents", []),
        "skills": payload.get("skills", []),
        "tools": payload.get("tools", []),
        "oauth_scopes": payload.get("oauth_scopes", []),
        "agent": payload.get("agent"),
    }
    resolved_config = install_config if install_config is not None else payload.get("install_config")
    if resolved_config is not None:
        result["install_config"] = resolved_config
    return result


def _skill_enabled_map(session: Session) -> dict[str, bool]:
    rows = session.query(SkillsRegistry.name, SkillsRegistry.enabled).all()
    return {name: bool(enabled) for name, enabled in rows}


def _apply_plugin_metadata_update(
    plugin_row: Plugin,
    manifest: PluginManifest,
    now,
) -> bool:
    capabilities = list(manifest.capabilities)
    permissions = list(manifest.permissions)
    if (
        plugin_row.name == manifest.name
        and plugin_row.description == manifest.description
        and plugin_row.author == manifest.author
        and plugin_row.latest_version == manifest.version
        and list(plugin_row.capabilities or []) == capabilities
        and list(plugin_row.permissions or []) == permissions
    ):
        return False
    plugin_row.name = manifest.name
    plugin_row.description = manifest.description
    plugin_row.author = manifest.author
    plugin_row.latest_version = manifest.version
    plugin_row.capabilities = capabilities
    plugin_row.permissions = permissions
    plugin_row.updated_at = now
    return True


def _upsert_skill_registry_rows(
    session: Session,
    manifest: PluginManifest,
    enabled: bool,
    preserve_existing_enabled: bool = False,
) -> None:
    if not manifest.skills:
        return
    for skill in manifest.skills:
        row = session.query(SkillsRegistry).filter_by(name=skill.name).first()
        if row is None:
            session.add(
                SkillsRegistry(
                    name=skill.name,
                    description=skill.description,
                    enabled=enabled,
                    created_at=utcnow_naive(),
                )
            )
        else:
            row.description = skill.description
            if not preserve_existing_enabled:
                row.enabled = enabled


@lru_cache(maxsize=1)
def _cached_bundled_skills_map(path_str: str, mtime_ns: int) -> dict[str, str]:
    bundled = build_skills_bundle()
    return {entry.name: entry.prompt for entry in bundled.skills}


def _extract_skill_names(payload: object) -> set[str]:
    if not isinstance(payload, dict):
        return set()
    return {
        skill.get("name")
        for skill in payload.get("skills", [])
        if isinstance(skill, dict) and isinstance(skill.get("name"), str)
    }


def _find_skill_prompt_in_payload(payload: object, skill_name: str) -> str | None:
    if not isinstance(payload, dict):
        return None
    for skill in payload.get("skills", []):
        if isinstance(skill, dict) and skill.get("name") == skill_name:
            prompt = skill.get("prompt")
            if isinstance(prompt, str) and prompt.strip():
                return prompt.strip()
    return None


def get_active_skill_prompt(session: Session, skill_name: str) -> str | None:
    """Return declarative prompt text for an enabled skill, or None if disabled/absent."""
    if not skill_name:
        return None
    registry_row = session.query(SkillsRegistry).filter_by(name=skill_name).first()
    if registry_row is None or not registry_row.enabled:
        return None

    installed_rows = (
        session.query(InstalledPlugin)
        .filter_by(enabled=True)
        .order_by(InstalledPlugin.installed_at.asc())
        .all()
    )
    for row in installed_rows:
        prompt = _find_skill_prompt_in_payload(row.manifest_json, skill_name)
        if prompt is not None:
            return prompt

    version_rows = (
        session.query(PluginVersion)
        .order_by(PluginVersion.created_at.desc())
        .all()
    )
    for version_row in version_rows:
        prompt = _find_skill_prompt_in_payload(version_row.manifest_json, skill_name)
        if prompt is not None:
            return prompt

    if BUNDLED_SKILLS_PATH.is_file():
        return _cached_bundled_skills_map(
            str(BUNDLED_SKILLS_PATH),
            BUNDLED_SKILLS_PATH.stat().st_mtime_ns,
        ).get(skill_name)
    return None


@lru_cache(maxsize=2)
def _load_bundled_manifests_cached(
    personas_path_str: str,
    personas_mtime_ns: int | None,
    skills_path_str: str,
    skills_mtime_ns: int | None,
    gworkspace_path_str: str,
    gworkspace_mtime_ns: int | None,
    shizuku_path_str: str,
    shizuku_mtime_ns: int | None,
    checkin_path_str: str,
    checkin_mtime_ns: int | None,
    utilities_path_str: str,
    utilities_mtime_ns: int | None,
    device_agent_path_str: str,
    device_agent_mtime_ns: int | None,
) -> tuple[PluginManifest, ...]:
    manifests: list[PluginManifest] = []
    if personas_mtime_ns is not None:
        raw = json.loads(Path(personas_path_str).read_text(encoding="utf-8"))
        manifests.append(validate_plugin_manifest(raw))
    else:
        manifests.append(build_personas_bundle())
    if skills_mtime_ns is not None:
        raw_skills = json.loads(Path(skills_path_str).read_text(encoding="utf-8"))
        manifests.append(validate_plugin_manifest(raw_skills))
    if gworkspace_mtime_ns is not None:
        raw_gworkspace = json.loads(Path(gworkspace_path_str).read_text(encoding="utf-8"))
        manifests.append(validate_plugin_manifest(raw_gworkspace))
    else:
        manifests.append(build_gworkspace_bundle())
    if shizuku_mtime_ns is not None:
        raw_shizuku = json.loads(Path(shizuku_path_str).read_text(encoding="utf-8"))
        manifests.append(validate_plugin_manifest(raw_shizuku))
    else:
        manifests.append(build_shizuku_bundle())
    if checkin_mtime_ns is not None:
        raw_checkin = json.loads(Path(checkin_path_str).read_text(encoding="utf-8"))
        manifests.append(validate_plugin_manifest(raw_checkin))
    else:
        manifests.append(build_checkin_bundle())
    if utilities_mtime_ns is not None:
        raw_utilities = json.loads(Path(utilities_path_str).read_text(encoding="utf-8"))
        manifests.append(validate_plugin_manifest(raw_utilities))
    else:
        manifests.append(build_utilities_bundle())
    if device_agent_mtime_ns is not None:
        raw_device_agent = json.loads(Path(device_agent_path_str).read_text(encoding="utf-8"))
        manifests.append(validate_plugin_manifest(raw_device_agent))
    else:
        manifests.append(build_device_agent_bundle())
    return tuple(manifests)


def _file_mtime_ns(path: Path) -> int | None:
    try:
        return path.stat().st_mtime_ns
    except OSError:
        return None


class PluginCatalogService:
    """Coordinates catalog caching, DB persistence, and agent overlay lifecycle."""

    def __init__(
        self,
        store_client: PluginStoreClient | None = None,
        apply_agents_fn: Callable[[list[AgentManifestEntry], bool], None] | None = None,
        restore_agents_fn: Callable[[], None] | None = None,
        oauth_status_fn: Callable[[list[str]], dict] | None = None,
    ) -> None:
        self._store_client = store_client or PluginStoreClient()
        self._apply_agents_fn = apply_agents_fn
        self._restore_agents_fn = restore_agents_fn
        self._oauth_status_fn = oauth_status_fn or resolve_oauth_grant_status
        self._cached_manifests: list[PluginManifest] | None = None
        self._cached_source: str = "bundled"
        self._cached_at: float = 0.0
        self._manifest_templates: dict[tuple[str, str], tuple[PluginManifest, dict[str, Any]]] = {}
        self._lock = threading.RLock()

    def clear_cache(self) -> None:
        """Invalidate the in-memory remote catalog TTL cache."""
        with self._lock:
            self._cached_manifests = None
            self._cached_source = "bundled"
            self._cached_at = 0.0
            self._manifest_templates.clear()

    def _manifest_template(self, manifest: PluginManifest) -> dict[str, Any]:
        key = (manifest.id, manifest.version)
        with self._lock:
            cached = self._manifest_templates.get(key)
            if cached is not None and (cached[0] is manifest or cached[0] == manifest):
                return cached[1]
        template = manifest.model_dump(by_alias=True)
        with self._lock:
            self._manifest_templates[key] = (manifest, template)
        return template

    def _bundled_manifests(self) -> list[PluginManifest]:
        return list(
            _load_bundled_manifests_cached(
                str(BUNDLED_PERSONAS_PATH),
                _file_mtime_ns(BUNDLED_PERSONAS_PATH),
                str(BUNDLED_SKILLS_PATH),
                _file_mtime_ns(BUNDLED_SKILLS_PATH),
                str(BUNDLED_GWORKSPACE_PATH),
                _file_mtime_ns(BUNDLED_GWORKSPACE_PATH),
                str(BUNDLED_SHIZUKU_PATH),
                _file_mtime_ns(BUNDLED_SHIZUKU_PATH),
                str(BUNDLED_CHECKIN_PATH),
                _file_mtime_ns(BUNDLED_CHECKIN_PATH),
                str(BUNDLED_UTILITIES_PATH),
                _file_mtime_ns(BUNDLED_UTILITIES_PATH),
                str(BUNDLED_DEVICE_AGENT_PATH),
                _file_mtime_ns(BUNDLED_DEVICE_AGENT_PATH),
            )
        )

    def get_catalog_manifests(self, force_refresh: bool = False) -> tuple[list[PluginManifest], str]:
        """Return validated plugin manifests from cache, remote store, or bundled fallback."""
        if not self._store_client.store_url:
            return self._bundled_manifests(), "bundled"

        now = time.monotonic()
        ttl = self._store_client.cache_ttl_seconds
        with self._lock:
            if (
                not force_refresh
                and self._cached_manifests is not None
                and self._cached_source == "remote"
                and (now - self._cached_at) < ttl
            ):
                return list(self._cached_manifests), self._cached_source

        try:
            remote = self._store_client.fetch_remote_catalog()
            with self._lock:
                self._cached_manifests = list(remote)
                self._cached_source = "remote"
                self._cached_at = time.monotonic()
            return remote, "remote"
        except (PluginStoreUnavailableError, PluginVerificationError) as exc:
            logger.warning("Plugin store fetch failed; using bundled fallback", error=str(exc))

        self.clear_cache()
        return self._bundled_manifests(), "bundled_fallback"

    def _upsert_plugin_row(
        self,
        session: Session,
        manifest: PluginManifest,
        now,
        update_existing: bool = True,
    ) -> None:
        plugin_row = session.query(Plugin).filter_by(id=manifest.id).first()
        if plugin_row is None:
            try:
                with session.begin_nested():
                    plugin_row = Plugin(
                        id=manifest.id,
                        name=manifest.name,
                        description=manifest.description,
                        author=manifest.author,
                        latest_version=manifest.version,
                        capabilities=list(manifest.capabilities),
                        permissions=list(manifest.permissions),
                        created_at=now,
                        updated_at=now,
                    )
                    session.add(plugin_row)
                    session.flush()
                return
            except IntegrityError:
                plugin_row = session.query(Plugin).filter_by(id=manifest.id).first()
        if plugin_row is not None and update_existing:
            capabilities = list(manifest.capabilities)
            permissions = list(manifest.permissions)
            if (
                plugin_row.name == manifest.name
                and plugin_row.description == manifest.description
                and plugin_row.author == manifest.author
                and plugin_row.latest_version == manifest.version
                and list(plugin_row.capabilities or []) == capabilities
                and list(plugin_row.permissions or []) == permissions
            ):
                return
            plugin_row.name = manifest.name
            plugin_row.description = manifest.description
            plugin_row.author = manifest.author
            plugin_row.latest_version = manifest.version
            plugin_row.capabilities = capabilities
            plugin_row.permissions = permissions
            plugin_row.updated_at = now

    def _upsert_version_row(
        self,
        session: Session,
        manifest: PluginManifest,
        now,
    ) -> None:
        version_id = f"{manifest.id}@{manifest.version}"
        payload = manifest.model_dump(by_alias=True)
        digest = _manifest_sha256(manifest)
        version_row = (
            session.query(PluginVersion)
            .filter_by(plugin_id=manifest.id, version=manifest.version)
            .first()
        )
        if version_row is None:
            try:
                with session.begin_nested():
                    session.add(
                        PluginVersion(
                            id=version_id,
                            plugin_id=manifest.id,
                            version=manifest.version,
                            min_app_version=manifest.min_app_version,
                            sha256=digest,
                            manifest_json=payload,
                            created_at=now,
                        )
                    )
                    session.flush()
                return
            except IntegrityError:
                version_row = (
                    session.query(PluginVersion)
                    .filter_by(plugin_id=manifest.id, version=manifest.version)
                    .first()
                )
        if version_row is not None and version_row.sha256 != digest:
            msg = f"Immutable plugin version '{version_id}' conflicts with stored checksum"
            raise PluginVerificationError(msg)

    def sync_catalog_to_db(
        self,
        session: Session,
        manifests: list[PluginManifest],
    ) -> None:
        """Upsert Plugin and immutable PluginVersion catalog rows."""
        with self._lock:
            now = utcnow_naive()
            for manifest in manifests:
                self._upsert_plugin_row(session, manifest, now, update_existing=True)
                self._upsert_version_row(session, manifest, now)
            session.flush()

    def _sync_parent_plugins_only(
        self,
        session: Session,
        manifests: list[PluginManifest],
        update_existing: bool = False,
    ) -> None:
        if not manifests:
            return
        with self._lock:
            now = utcnow_naive()
            manifest_ids = [manifest.id for manifest in manifests]
            if not update_existing:
                existing_ids = {
                    row[0]
                    for row in session.query(Plugin.id).filter(Plugin.id.in_(manifest_ids)).all()
                }
                for manifest in manifests:
                    if manifest.id not in existing_ids:
                        self._upsert_plugin_row(session, manifest, now, update_existing=False)
                        existing_ids.add(manifest.id)
                return

            existing_by_id = {
                row.id: row
                for row in session.query(Plugin).filter(Plugin.id.in_(manifest_ids)).all()
            }
            dirty = False
            for manifest in manifests:
                plugin_row = existing_by_id.get(manifest.id)
                if plugin_row is None:
                    self._upsert_plugin_row(session, manifest, now, update_existing=True)
                    dirty = True
                elif _apply_plugin_metadata_update(plugin_row, manifest, now):
                    dirty = True
            if dirty:
                session.flush()

    def _sync_with_bundled_fallback(
        self,
        session: Session,
        manifests: list[PluginManifest],
        source: str,
    ) -> tuple[list[PluginManifest], str]:
        if source != "remote":
            self._sync_parent_plugins_only(
                session,
                manifests,
                update_existing=(source == "bundled"),
            )
            return manifests, source
        try:
            self.sync_catalog_to_db(session, manifests)
            return manifests, source
        except PluginVerificationError as exc:
            logger.warning(
                "Remote catalog sync verification failed; using bundled fallback",
                error=str(exc),
            )
            bundled = self._bundled_manifests()
            self._sync_parent_plugins_only(session, bundled, update_existing=False)
            return bundled, "bundled_fallback"

    def list_plugins(
        self,
        session: Session,
        force_refresh: bool = False,
        has_shizuku: bool | None = None,
    ) -> dict:
        """Return catalog plugins annotated with local installation state."""
        manifests, source = self.get_catalog_manifests(force_refresh=force_refresh)
        manifests, source = self._sync_with_bundled_fallback(session, manifests, source)
        installed_by_id = {
            plugin_id: (bool(enabled), version)
            for plugin_id, enabled, version in session.query(
                InstalledPlugin.plugin_id,
                InstalledPlugin.enabled,
                InstalledPlugin.version,
            ).all()
        }
        skill_enabled_by_name = _skill_enabled_map(session)
        install_configs_by_id = _read_all_install_configs(session)
        return {
            "source": source,
            "plugins": [
                _serialize_plugin(
                    manifest,
                    installed_by_id.get(manifest.id),
                    skill_enabled_by_name,
                    template=self._manifest_template(manifest),
                    grant_status=(
                        self._oauth_status_fn(manifest.oauth_scopes)
                        if manifest.oauth_scopes
                        else None
                    ),
                    capability_status=(
                        resolve_shizuku_capability_status(has_shizuku)
                        if _requires_shizuku_for_install(manifest, source != "remote")
                        else None
                    ),
                    install_config=(
                        install_configs_by_id.get(manifest.id)
                        or (manifest.install_config.model_dump() if manifest.install_config else None)
                    ),
                    env_status=(
                        resolve_env_requirements(manifest)
                        if manifest.env_requirements
                        else None
                    ),
                    permission_status=(
                        resolve_device_agent_permission_status(manifest)
                        if manifest.id == DEVICE_AGENT_PLUGIN_ID
                        else None
                    ),
                )
                for manifest in manifests
            ],
        }

    def get_permission_status(self, session: Session, plugin_id: str) -> dict[str, Any] | None:
        """Return permission tier and core transport metadata for the device agent plugin."""
        if plugin_id != DEVICE_AGENT_PLUGIN_ID:
            return None
        manifests, source = self.get_catalog_manifests()
        manifests, _ = self._sync_with_bundled_fallback(session, manifests, source)
        manifest = next((item for item in manifests if item.id == plugin_id), None)
        if manifest is None:
            return None
        return {"plugin_id": manifest.id, **resolve_device_agent_permission_status(manifest)}

    def get_env_status(self, session: Session, plugin_id: str) -> dict[str, Any] | None:
        """Return live environment requirement status for a catalog plugin, or None if not found."""
        manifests, source = self.get_catalog_manifests()
        manifests, _ = self._sync_with_bundled_fallback(session, manifests, source)
        manifest = next((item for item in manifests if item.id == plugin_id), None)
        if manifest is None:
            return None
        return {"plugin_id": manifest.id, **resolve_env_requirements(manifest)}

    def get_grant_status(self, session: Session, plugin_id: str) -> dict | None:
        """Return live OAuth grant status for a catalog plugin, or None if not found."""
        manifests, source = self.get_catalog_manifests()
        manifests, _ = self._sync_with_bundled_fallback(session, manifests, source)
        manifest = next((item for item in manifests if item.id == plugin_id), None)
        if manifest is None:
            return None
        status = self._oauth_status_fn(manifest.oauth_scopes)
        return {"plugin_id": manifest.id, **status}

    def list_skills(self, session: Session) -> list[dict]:
        """Return all skills from catalog manifests annotated with SkillsRegistry.enabled."""
        manifests, source = self.get_catalog_manifests()
        manifests, _ = self._sync_with_bundled_fallback(session, manifests, source)
        enabled_map = _skill_enabled_map(session)
        result: list[dict] = []
        seen_names: set[str] = set()
        for manifest in manifests:
            for skill in manifest.skills:
                if skill.name in seen_names:
                    continue
                seen_names.add(skill.name)
                result.append(
                    {
                        "name": skill.name,
                        "description": skill.description,
                        "prompt": skill.prompt,
                        "plugin_id": manifest.id,
                        "enabled": bool(enabled_map.get(skill.name, False)),
                    }
                )
        return result

    def set_skill_enabled(self, session: Session, skill_name: str, enabled: bool) -> dict:
        """Enable or disable a single skill via SkillsRegistry.enabled."""
        manifests, source = self.get_catalog_manifests()
        manifests, _ = self._sync_with_bundled_fallback(session, manifests, source)
        matched_manifest: PluginManifest | None = None
        matched_skill = None
        for manifest in manifests:
            for skill in manifest.skills:
                if skill.name == skill_name:
                    matched_manifest = manifest
                    matched_skill = skill
                    break
            if matched_skill is not None:
                break
        if matched_skill is None or matched_manifest is None:
            if not enabled:
                existing_row = session.query(SkillsRegistry).filter_by(name=skill_name).first()
                if existing_row is not None:
                    existing_row.enabled = False
                    session.flush()
                    return {
                        "name": existing_row.name,
                        "description": existing_row.description,
                        "prompt": "",
                        "plugin_id": None,
                        "enabled": False,
                    }
            msg = f"Skill '{skill_name}' not found in plugin catalog"
            raise PluginNotFoundError(msg)

        row = session.query(SkillsRegistry).filter_by(name=matched_skill.name).first()
        if row is None:
            row = SkillsRegistry(
                name=matched_skill.name,
                description=matched_skill.description,
                enabled=bool(enabled),
                created_at=utcnow_naive(),
            )
            session.add(row)
        else:
            row.description = matched_skill.description
            row.enabled = bool(enabled)
        session.flush()
        return {
            "name": matched_skill.name,
            "description": matched_skill.description,
            "prompt": matched_skill.prompt,
            "plugin_id": matched_manifest.id,
            "enabled": bool(row.enabled),
        }

    def get_plugin(self, session: Session, plugin_id: str) -> dict | None:
        """Return a single plugin catalog entry by ID or None if absent."""
        catalog = self.list_plugins(session)
        return next((item for item in catalog["plugins"] if item["id"] == plugin_id), None)

    def list_installed(self, session: Session) -> list[dict]:
        """Return all installed plugins ordered by install timestamp."""
        rows = (
            session.query(InstalledPlugin)
            .order_by(InstalledPlugin.installed_at.asc())
            .all()
        )
        install_configs_by_id = _read_all_install_configs(session)
        return [
            _serialize_installed(row, install_config=install_configs_by_id.get(row.plugin_id))
            for row in rows
        ]

    def get_install_config(self, session: Session, plugin_id: str) -> dict[str, Any]:
        """Return the active install_config for an installed plugin."""
        row = session.query(InstalledPlugin).filter_by(plugin_id=plugin_id).first()
        if row is None or not row.enabled:
            msg = f"Plugin '{plugin_id}' is not installed"
            raise PluginNotFoundError(msg)
        config = _read_install_config(session, plugin_id)
        if config is None:
            payload = row.manifest_json if isinstance(row.manifest_json, dict) else {}
            raw = payload.get("install_config")
            if raw is None:
                msg = f"Plugin '{plugin_id}' has no install_config"
                raise PluginNotFoundError(msg)
            config = InstallConfig.model_validate(raw).model_dump()
        return {"plugin_id": plugin_id, "install_config": config}

    def update_install_config(
        self,
        session: Session,
        plugin_id: str,
        raw_config: dict[str, Any] | InstallConfig,
    ) -> dict[str, Any]:
        """Validate and persist updated install_config for an installed plugin."""
        row = session.query(InstalledPlugin).filter_by(plugin_id=plugin_id).first()
        if row is None or not row.enabled:
            msg = f"Plugin '{plugin_id}' is not installed"
            raise PluginNotFoundError(msg)
        payload = dict(row.manifest_json) if isinstance(row.manifest_json, dict) else {}
        if payload.get("install_config") is None:
            msg = f"Plugin '{plugin_id}' does not accept install_config"
            raise ValueError(msg)
        validated = (
            raw_config
            if isinstance(raw_config, InstallConfig)
            else InstallConfig.model_validate(raw_config)
        )
        dumped = _write_install_config(session, plugin_id, validated)
        payload["install_config"] = dumped
        row.manifest_json = payload
        row.updated_at = utcnow_naive()
        session.flush()
        return {"plugin_id": plugin_id, "install_config": dumped}

    def _resolve_manifest_for_install(
        self,
        session: Session,
        plugin_id: str,
        version: str | None,
    ) -> tuple[PluginManifest, bool]:
        manifests, source = self.get_catalog_manifests()
        manifests, source = self._sync_with_bundled_fallback(session, manifests, source)
        for manifest in manifests:
            if manifest.id == plugin_id and (version is None or manifest.version == version):
                return manifest, source != "remote"

        if source == "remote":
            msg = f"Plugin '{plugin_id}' not found in catalog"
            raise PluginNotFoundError(msg)

        query = session.query(PluginVersion).filter_by(plugin_id=plugin_id)
        if version is not None:
            query = query.filter_by(version=version)
        version_row = query.order_by(PluginVersion.created_at.desc()).first()
        if version_row is None:
            msg = f"Plugin '{plugin_id}' not found in catalog"
            raise PluginNotFoundError(msg)
        return validate_plugin_manifest(version_row.manifest_json), False

    def sync_installed_agents(self, session: Session) -> None:
        """Restore default agents and overlay all enabled installed plugins."""
        rows = (
            session.query(InstalledPlugin)
            .filter_by(enabled=True)
            .order_by(InstalledPlugin.installed_at.asc())
            .all()
        )
        validated: list[tuple[PluginManifest, bool]] = []
        bundled_hashes = {
            manifest.id: _manifest_sha256(manifest) for manifest in self._bundled_manifests()
        }
        for row in rows:
            try:
                manifest = validate_plugin_manifest(row.manifest_json)
                raw = row.manifest_json if isinstance(row.manifest_json, dict) else {}
                is_trusted = bool(raw.get("_trusted_bundled")) or (
                    bundled_hashes.get(manifest.id) == _manifest_sha256(manifest)
                )
                validated.append((manifest, is_trusted))
            except ValueError as exc:
                logger.warning(
                    "Skipping invalid installed plugin manifest during runtime sync",
                    plugin_id=row.plugin_id,
                    error=str(exc),
                )
        if self._restore_agents_fn is not None:
            self._restore_agents_fn()
        if self._apply_agents_fn is None:
            return
        for manifest, is_trusted_bundled in validated:
            entries = list(manifest.agents)
            if manifest.agent is not None:
                entries.append(manifest.agent)
            self._apply_agents_fn(entries, is_trusted_bundled)

    def restore_default_agents(self) -> None:
        """Restore the runtime agent registry to built-in defaults."""
        if self._restore_agents_fn is not None:
            self._restore_agents_fn()

    def install_plugin(
        self,
        session: Session,
        plugin_id: str,
        version: str | None = None,
        sync_runtime: bool = True,
        device_capabilities: dict[str, bool] | None = None,
        install_config: dict[str, Any] | None = None,
    ) -> dict:
        """Install or upgrade a plugin and apply its validated manifest."""
        manifest, trusted_bundled = self._resolve_manifest_for_install(session, plugin_id, version)
        if _requires_shizuku_for_install(manifest, trusted_bundled) and (
            device_capabilities or {}
        ).get("hasShizuku") is not True:
            msg = (
                f"Plugin '{plugin_id}' requires Shizuku capability (has_shizuku=true). "
                "Complete Shizuku setup in Settings -> Shizuku Setup."
            )
            raise PluginCapabilityError(msg)
        now = utcnow_naive()
        payload = manifest.model_dump(by_alias=True)
        if trusted_bundled:
            payload["_trusted_bundled"] = True
        row = session.query(InstalledPlugin).filter_by(plugin_id=plugin_id).first()
        row_existed = row is not None
        is_upgrade = row_existed and bool(row.enabled)
        resolved_config_dump: dict[str, Any] | None = None
        if manifest.install_config is not None:
            if install_config is not None:
                validated_config = InstallConfig.model_validate(install_config)
            elif is_upgrade and (existing_config := _read_install_config(session, plugin_id)) is not None:
                validated_config = InstallConfig.model_validate(existing_config)
            else:
                validated_config = manifest.install_config
            resolved_config_dump = _write_install_config(session, plugin_id, validated_config)
            payload["install_config"] = resolved_config_dump
        elif install_config is not None:
            msg = f"Plugin '{plugin_id}' does not accept install_config"
            raise ValueError(msg)
        if row is None:
            row = InstalledPlugin(
                plugin_id=plugin_id,
                version=manifest.version,
                manifest_json=payload,
                enabled=True,
                installed_at=now,
                updated_at=now,
            )
            session.add(row)
        else:
            row.version = manifest.version
            row.manifest_json = payload
            row.enabled = True
            row.updated_at = now
        _upsert_skill_registry_rows(
            session,
            manifest,
            enabled=True,
            preserve_existing_enabled=is_upgrade,
        )
        if row_existed:
            revalidate_persona_tool_overlays(session, plugin_id, manifest)
        session.flush()
        if sync_runtime:
            self.sync_installed_agents(session)
        return _serialize_installed(row, install_config=resolved_config_dump)

    def uninstall_plugin(
        self,
        session: Session,
        plugin_id: str,
        sync_runtime: bool = True,
    ) -> dict:
        """Uninstall a plugin and restore defaults for non-overlaid agents."""
        row = session.query(InstalledPlugin).filter_by(plugin_id=plugin_id).first()
        if row is None:
            msg = f"Plugin '{plugin_id}' is not installed"
            raise PluginNotFoundError(msg)
        skill_names = _extract_skill_names(row.manifest_json)
        other_installed_rows = (
            session.query(InstalledPlugin)
            .filter(InstalledPlugin.enabled.is_(True), InstalledPlugin.plugin_id != plugin_id)
            .all()
        )
        still_provided_skills: set[str] = set()
        for other in other_installed_rows:
            still_provided_skills.update(_extract_skill_names(other.manifest_json))
        for skill_name in skill_names:
            if skill_name in still_provided_skills:
                continue
            skill_row = session.query(SkillsRegistry).filter_by(name=skill_name).first()
            if skill_row is not None:
                skill_row.enabled = False
        _delete_install_config(session, plugin_id)
        session.delete(row)
        session.flush()
        if sync_runtime:
            self.sync_installed_agents(session)
        return {"status": "uninstalled", "plugin_id": plugin_id}


def list_installed_starters(session: Session) -> list[dict[str, Any]]:
    """Return installed starters ordered by plugin, manifest position, card id."""
    rows = (
        session.query(
            PluginStarter.card_id,
            PluginStarter.label,
            PluginStarter.text,
            PluginStarter.agent,
            PluginStarter.plugin_id,
        )
        .order_by(PluginStarter.plugin_id, PluginStarter.position, PluginStarter.card_id)
        .all()
    )
    return [
        {
            "id": card_id,
            "label": label,
            "text": text,
            "agent": agent,
            "pluginId": plugin_id,
        }
        for card_id, label, text, agent, plugin_id in rows
    ]


def _install_starter_once(manifest: StarterPluginManifest) -> list[dict[str, Any]]:
    with get_db_session() as session:
        card_ids = [card.id for card in manifest.starter_cards]
        for position, card in enumerate(manifest.starter_cards):
            row = session.get(PluginStarter, (manifest.id, card.id))
            if row is None:
                row = PluginStarter(plugin_id=manifest.id, card_id=card.id)
                session.add(row)
            row.label = card.label
            row.text = card.text
            row.agent = card.agent
            row.position = position
        stale = session.query(PluginStarter).filter(PluginStarter.plugin_id == manifest.id)
        if card_ids:
            stale = stale.filter(PluginStarter.card_id.notin_(card_ids))
        stale.delete(synchronize_session=False)
        session.flush()
        return list_installed_starters(session)


def install_starter_plugin(manifest: StarterPluginManifest) -> list[dict[str, Any]]:
    """Upsert a starter manifest's cards and drop cards it no longer declares."""
    try:
        return _install_starter_once(manifest)
    except IntegrityError:
        return _install_starter_once(manifest)


def uninstall_starter_plugin(plugin_id: str) -> list[dict[str, Any]]:
    """Remove every starter card owned by one plugin; idempotent."""
    with get_db_session() as session:
        session.query(PluginStarter).filter(PluginStarter.plugin_id == plugin_id).delete(
            synchronize_session=False
        )
        session.flush()
        return list_installed_starters(session)


def has_installed_starters(plugin_id: str) -> bool:
    """Return whether any starter card is still owned by the plugin id."""
    with get_db_session() as session:
        return (
            session.query(PluginStarter.card_id)
            .filter(PluginStarter.plugin_id == plugin_id)
            .first()
            is not None
        )


def _dedupe_tool_names(values: list[str] | tuple[str, ...] | None) -> list[str]:
    if not values:
        return []
    seen: set[str] = set()
    cleaned: list[str] = []
    for raw in values:
        name = str(raw).strip()
        if not name or name in seen:
            continue
        seen.add(name)
        cleaned.append(name)
    return cleaned


def evaluate_persona_tool_gates(
    tool_names: list[str],
    *,
    has_shizuku: bool = False,
    permission_tier: str | None = None,
) -> dict[str, dict[str, str]]:
    """Return capability/auth gate metadata keyed by tool name for currently gated tools."""
    from utils import auth_gate

    normalized_tier = validate_permission_tier(permission_tier)
    tier_allowed = (
        set(filter_tools_by_permission_tier(tool_names, normalized_tier))
        if normalized_tier is not None
        else set(tool_names)
    )
    env_availability = resolve_tool_env_availability()
    grant_cache: dict[tuple[str, ...], bool] = {}
    gated: dict[str, dict[str, str]] = {}

    for name in tool_names:
        if name in EXCLUDED_PLUGIN_TOOLS:
            gated[name] = {"reason": "excluded", "label": "Excluded"}
            continue
        if name in SHIZUKU_TOOL_SET and not has_shizuku:
            gated[name] = {"reason": "shizuku_required", "label": "Shizuku"}
            continue
        if normalized_tier is not None and name not in tier_allowed:
            gated[name] = {
                "reason": "permission_tier_exceeded",
                "label": f"Tier ({normalized_tier})",
            }
            continue
        required_scopes = GWORKSPACE_TOOL_SCOPES.get(name)
        if required_scopes is not None:
            if required_scopes not in grant_cache:
                grant_cache[required_scopes] = bool(
                    auth_gate.resolve_oauth_grant_status(required_scopes).get("granted")
                )
            if not grant_cache[required_scopes]:
                gated[name] = {"reason": "oauth_required", "label": "OAuth"}
                continue
        env_info = env_availability.get(name)
        if (
            env_info is not None
            and not env_info["enabled"]
            and not env_info["fallback_available"]
        ):
            gated[name] = {"reason": "api_key_required", "label": "API Key"}
    return gated


def resolve_installed_persona_manifest_tools(
    session: Session,
    persona_id: str,
    fallback_tool_names: list[str] | None = None,
) -> dict[str, Any]:
    """Resolve allowed_tools and default_tools for a persona from enabled plugins or fallback."""
    rows = (
        session.query(InstalledPlugin)
        .filter_by(enabled=True)
        .order_by(InstalledPlugin.installed_at.asc())
        .all()
    )
    matched_entry: dict[str, Any] | None = None
    matched_plugin_id: str | None = None
    matched_version: str | None = None

    for row in rows:
        raw = row.manifest_json if isinstance(row.manifest_json, dict) else {}
        candidates: list[dict[str, Any]] = []
        agents_list = raw.get("agents")
        if isinstance(agents_list, list):
            candidates.extend(item for item in agents_list if isinstance(item, dict))
        single_agent = raw.get("agent")
        if isinstance(single_agent, dict):
            candidates.append(single_agent)
        for entry in candidates:
            if entry.get("id") == persona_id:
                matched_entry = entry
                matched_plugin_id = row.plugin_id
                matched_version = row.version

    if matched_entry is not None:
        raw_allowed = matched_entry.get("allowed_tools") or []
        raw_defaults = matched_entry.get("default_tools") or []
        raw_tool_names = matched_entry.get("tool_names") or []
        has_explicit_ceiling = isinstance(raw_allowed, list) and len(raw_allowed) > 0
        allowed_source = raw_allowed if has_explicit_ceiling else raw_tool_names
        allowed_tools = [
            name for name in _dedupe_tool_names(allowed_source) if name not in EXCLUDED_PLUGIN_TOOLS
        ]
        allowed_set = set(allowed_tools)
        has_explicit_defaults = isinstance(raw_defaults, list) and len(raw_defaults) > 0
        if has_explicit_defaults:
            default_tools = [
                name for name in _dedupe_tool_names(raw_defaults) if name in allowed_set
            ]
        elif raw_tool_names:
            default_tools = [
                name for name in _dedupe_tool_names(raw_tool_names) if name in allowed_set
            ]
        else:
            default_tools = list(allowed_tools)
        return {
            "allowed_tools": allowed_tools,
            "default_tools": default_tools,
            "plugin_id": matched_plugin_id,
            "plugin_version": matched_version,
            "has_explicit_ceiling": has_explicit_ceiling,
            "has_explicit_defaults": has_explicit_defaults,
        }

    fallback = [
        name for name in _dedupe_tool_names(fallback_tool_names) if name not in EXCLUDED_PLUGIN_TOOLS
    ]
    return {
        "allowed_tools": fallback,
        "default_tools": list(fallback),
        "plugin_id": None,
        "plugin_version": None,
        "has_explicit_ceiling": False,
        "has_explicit_defaults": False,
    }


def get_persona_tool_overlay(
    session: Session,
    persona_id: str,
    user_id: str = "owner",
) -> UserPersonaTools | None:
    """Fetch the stored tool overlay row for (user_id, persona_id), if present."""
    return (
        session.query(UserPersonaTools)
        .filter_by(user_id=user_id, persona_id=persona_id)
        .first()
    )


def get_persona_tool_config(
    session: Session,
    persona_id: str,
    *,
    fallback_tool_names: list[str] | None = None,
    user_id: str = "owner",
    has_shizuku: bool = False,
    permission_tier: str | None = None,
) -> dict[str, Any]:
    """Build the full persona tool configurator payload including gates and disabled tools."""
    resolved = resolve_installed_persona_manifest_tools(
        session,
        persona_id,
        fallback_tool_names=fallback_tool_names,
    )
    allowed_tools: list[str] = resolved["allowed_tools"]
    default_tools: list[str] = resolved["default_tools"]
    allowed_set = set(allowed_tools)
    row = get_persona_tool_overlay(session, persona_id, user_id=user_id)

    if row is not None:
        raw_selected = _dedupe_tool_names(row.selected_tools)
        selected_tools = [name for name in raw_selected if name in allowed_set]
        stale_removed = [name for name in raw_selected if name not in allowed_set]
        disabled_tools = _dedupe_tool_names([*(row.disabled_tools or []), *stale_removed])
    else:
        selected_tools = list(default_tools)
        disabled_tools = []

    gated_tools = evaluate_persona_tool_gates(
        allowed_tools,
        has_shizuku=has_shizuku,
        permission_tier=permission_tier,
    )
    effective_tools = [name for name in selected_tools if name not in gated_tools]

    return {
        "persona_id": persona_id,
        "user_id": user_id,
        "allowed_tools": allowed_tools,
        "default_tools": default_tools,
        "selected_tools": selected_tools,
        "disabled_tools": disabled_tools,
        "effective_tools": effective_tools,
        "gated_tools": gated_tools,
        "has_overlay": row is not None,
        "plugin_id": resolved["plugin_id"],
        "plugin_version": resolved["plugin_version"],
    }


def save_persona_tool_overlay(
    session: Session,
    persona_id: str,
    selected_tools: list[str],
    *,
    fallback_tool_names: list[str] | None = None,
    user_id: str = "owner",
    has_shizuku: bool = False,
    permission_tier: str | None = None,
) -> dict[str, Any]:
    """Validate and persist a per-user, per-persona tool selection overlay."""
    normalized_tier = validate_permission_tier(permission_tier)
    cleaned = _dedupe_tool_names(selected_tools)

    excluded = [name for name in cleaned if name in EXCLUDED_PLUGIN_TOOLS]
    if excluded:
        msg = f"Excluded tool(s) cannot be enabled for '{persona_id}': {', '.join(excluded)}"
        raise ValueError(msg)

    resolved = resolve_installed_persona_manifest_tools(
        session,
        persona_id,
        fallback_tool_names=fallback_tool_names,
    )
    allowed_tools: list[str] = resolved["allowed_tools"]
    allowed_set = set(allowed_tools)
    undeclared = [name for name in cleaned if name not in allowed_set]
    if undeclared:
        msg = (
            f"Tool(s) not declared in allowed_tools for persona '{persona_id}': "
            f"{', '.join(undeclared)}"
        )
        raise ValueError(msg)

    row = get_persona_tool_overlay(session, persona_id, user_id=user_id)
    prior_selected_set = set(_dedupe_tool_names(row.selected_tools)) if row is not None else set()
    gated = evaluate_persona_tool_gates(
        cleaned,
        has_shizuku=has_shizuku,
        permission_tier=normalized_tier,
    )
    newly_gated = {
        name: meta for name, meta in gated.items() if name not in prior_selected_set
    }
    if newly_gated:
        details = ", ".join(f"{name} ({meta['reason']})" for name, meta in newly_gated.items())
        msg = f"Tool(s) gated for persona '{persona_id}': {details}"
        raise PluginCapabilityError(msg)

    now = utcnow_naive()
    if row is None:
        row = UserPersonaTools(
            user_id=user_id,
            persona_id=persona_id,
            selected_tools=cleaned,
            disabled_tools=[],
            plugin_id=resolved["plugin_id"],
            plugin_version=resolved["plugin_version"],
            updated_at=now,
        )
        session.add(row)
    else:
        preserved_disabled = [
            name for name in _dedupe_tool_names(row.disabled_tools) if name not in allowed_set
        ]
        row.selected_tools = cleaned
        row.disabled_tools = preserved_disabled
        row.plugin_id = resolved["plugin_id"]
        row.plugin_version = resolved["plugin_version"]
        row.updated_at = now
    session.flush()
    return get_persona_tool_config(
        session,
        persona_id,
        fallback_tool_names=fallback_tool_names,
        user_id=user_id,
        has_shizuku=has_shizuku,
        permission_tier=normalized_tier,
    )


def revalidate_persona_tool_overlays(
    session: Session,
    plugin_id: str,
    manifest: PluginManifest,
) -> list[dict[str, Any]]:
    """Revalidate persisted persona overlays when a plugin upgrades, disabling removed tools."""
    entries: list[AgentManifestEntry] = list(manifest.agents)
    if manifest.agent is not None:
        entries.append(manifest.agent)

    summaries: list[dict[str, Any]] = []
    now = utcnow_naive()
    declared_ids = {entry.id for entry in entries}
    for entry in entries:
        effective = resolve_installed_persona_manifest_tools(session, entry.id)
        if effective["plugin_id"] is not None and effective["plugin_id"] != plugin_id:
            continue
        ceiling_source = entry.allowed_tools if entry.allowed_tools else entry.tool_names
        allowed_set = {
            name for name in _dedupe_tool_names(ceiling_source) if name not in EXCLUDED_PLUGIN_TOOLS
        }
        rows = session.query(UserPersonaTools).filter_by(persona_id=entry.id).all()
        for row in rows:
            prior_selected = _dedupe_tool_names(row.selected_tools)
            kept = [name for name in prior_selected if name in allowed_set]
            removed = [name for name in prior_selected if name not in allowed_set]
            prior_disabled = [
                name
                for name in _dedupe_tool_names(row.disabled_tools)
                if name not in allowed_set
            ]
            disabled = _dedupe_tool_names([*prior_disabled, *removed])
            row.selected_tools = kept
            row.disabled_tools = disabled
            row.plugin_id = plugin_id
            row.plugin_version = manifest.version
            row.updated_at = now
            summaries.append(
                {
                    "user_id": row.user_id,
                    "persona_id": row.persona_id,
                    "kept_tools": kept,
                    "disabled_tools": disabled,
                }
            )
    removed_persona_rows = (
        session.query(UserPersonaTools)
        .filter(UserPersonaTools.plugin_id == plugin_id)
        .all()
    )
    for row in removed_persona_rows:
        if row.persona_id in declared_ids:
            continue
        effective = resolve_installed_persona_manifest_tools(session, row.persona_id)
        if effective["plugin_id"] is not None:
            continue
        prior_selected = _dedupe_tool_names(row.selected_tools)
        disabled = _dedupe_tool_names([*(row.disabled_tools or []), *prior_selected])
        row.selected_tools = []
        row.disabled_tools = disabled
        row.plugin_version = manifest.version
        row.updated_at = now
        summaries.append(
            {
                "user_id": row.user_id,
                "persona_id": row.persona_id,
                "kept_tools": [],
                "disabled_tools": disabled,
            }
        )
    if summaries:
        session.flush()
    return summaries
