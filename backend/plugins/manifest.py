"""Declarative manifest, starter card, and signed catalog schemas for Vela plugins."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictInt,
    field_validator,
    model_serializer,
    model_validator,
)

BUNDLED_CATALOG_PATH = Path(__file__).resolve().parent / "bundled_catalog.json"

PermissionTier = Literal["low", "medium", "high"]


class AgentManifestEntry(BaseModel):
    """Single persona definition inside a declarative plugin manifest."""

    model_config = ConfigDict(populate_by_name=True)

    id: str = Field(..., max_length=120)
    name: str = Field(..., max_length=200)
    description: str = Field(default="", max_length=2000)
    icon: str = Field(default="🤖", max_length=32)
    system_prompt: str = Field(default="", max_length=32000)
    compact_prompt_instructions: str = Field(default="", max_length=16000)
    tool_names: list[str] = Field(default_factory=list, max_length=64)
    allowed_tools: list[str] = Field(default_factory=list, max_length=64)
    default_tools: list[str] = Field(default_factory=list, max_length=64)

    @field_validator("id", "name")
    @classmethod
    def _require_non_empty_text(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            msg = "Agent manifest entry id and name must be non-empty"
            raise ValueError(msg)
        return stripped

    @field_validator("allowed_tools", "default_tools")
    @classmethod
    def _require_non_empty_agent_tool_lists(cls, values: list[str]) -> list[str]:
        return _clean_non_empty_strings(
            values, "Agent manifest entry allowed_tools/default_tools values must be non-empty"
        )

    @model_validator(mode="after")
    def _validate_default_tools_subset(self) -> AgentManifestEntry:
        ceiling = self.allowed_tools or self.tool_names
        if ceiling and self.default_tools:
            allowed_set = set(ceiling)
            extra = [name for name in self.default_tools if name not in allowed_set]
            if extra:
                msg = (
                    f"Agent '{self.id}' default_tools must be a subset of allowed_tools "
                    f"(unexpected: {', '.join(extra)})"
                )
                raise ValueError(msg)
        return self

    @model_serializer(mode="wrap")
    def _omit_empty_tool_config_fields(self, handler: Any) -> dict[str, Any]:
        data: dict[str, Any] = handler(self)
        if not data.get("allowed_tools"):
            data.pop("allowed_tools", None)
        if not data.get("default_tools"):
            data.pop("default_tools", None)
        return data


class SkillManifestEntry(BaseModel):
    """Single skill definition inside a declarative plugin manifest."""

    model_config = ConfigDict(populate_by_name=True)

    name: str = Field(..., max_length=120)
    description: str = Field(..., max_length=2000)
    prompt: str = Field(..., max_length=32000)

    @field_validator("name", "description", "prompt")
    @classmethod
    def _require_non_empty_skill_text(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            msg = "Skill manifest entry name, description, and prompt must be non-empty"
            raise ValueError(msg)
        return stripped


def _clean_non_empty_strings(values: list[str], message: str) -> list[str]:
    cleaned: list[str] = []
    for value in values:
        stripped = value.strip()
        if not stripped:
            raise ValueError(message)
        cleaned.append(stripped)
    return cleaned


class ToolManifestEntry(BaseModel):
    """Single tool definition inside a declarative plugin manifest."""

    model_config = ConfigDict(populate_by_name=True)

    name: str = Field(..., max_length=120)
    description: str = Field(..., max_length=2000)
    oauth_scopes: list[str] = Field(default_factory=list, max_length=32)
    capabilities: dict[str, bool] = Field(default_factory=dict)
    permission_tier: PermissionTier | None = None

    @field_validator("name", "description")
    @classmethod
    def _require_non_empty_tool_text(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            msg = "Tool manifest entry name and description must be non-empty"
            raise ValueError(msg)
        return stripped

    @field_validator("oauth_scopes")
    @classmethod
    def _require_non_empty_tool_scopes(cls, values: list[str]) -> list[str]:
        return _clean_non_empty_strings(values, "Tool manifest entry oauth_scopes values must be non-empty")

    @model_serializer(mode="wrap")
    def _omit_null_permission_tier(self, handler: Any) -> dict[str, Any]:
        data: dict[str, Any] = handler(self)
        if data.get("permission_tier") is None:
            data.pop("permission_tier", None)
        return data


class InstallConfig(BaseModel):
    """Validated install-time reminder schedule configuration for a plugin."""

    model_config = ConfigDict(extra="forbid")

    hour: StrictInt = Field(default=21, ge=0, le=23)
    minute: StrictInt = Field(default=0, ge=0, le=59)
    weekdays: list[StrictInt] = Field(default_factory=list, max_length=7)
    muted: StrictBool = False

    @field_validator("weekdays")
    @classmethod
    def _validate_weekdays(cls, values: list[int]) -> list[int]:
        seen: set[int] = set()
        for day in values:
            if day < 1 or day > 7:
                msg = f"install_config weekdays entries must be between 1 and 7 (got {day})"
                raise ValueError(msg)
            if day in seen:
                msg = f"install_config weekdays contains duplicate day {day}"
                raise ValueError(msg)
            seen.add(day)
        return values


class EnvRequirement(BaseModel):
    """Declarative environment variable requirement for a plugin tool."""

    model_config = ConfigDict(extra="forbid")

    key: str = Field(..., max_length=120)
    tool: str = Field(..., max_length=120)
    description: str = Field(default="", max_length=500)
    fallback: str | None = Field(default=None, max_length=200)
    optional: StrictBool = True
    settings_route: str = Field(default="/settings/cloud-providers", max_length=200)

    @field_validator("key", "tool")
    @classmethod
    def _require_non_empty_env_field(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            msg = "Env requirement key and tool must be non-empty"
            raise ValueError(msg)
        return stripped


class PluginManifest(BaseModel):
    """Validated declarative plugin manifest for personas, skills, and tools."""

    model_config = ConfigDict(populate_by_name=True)

    id: str = Field(..., max_length=120)
    version: str = Field(..., max_length=64)
    name: str = Field(..., max_length=200)
    description: str = Field(default="", max_length=2000)
    author: str = Field(default="Vela", max_length=120)
    capabilities: list[str] = Field(default_factory=list, max_length=32)
    permissions: list[str] = Field(default_factory=list, max_length=32)
    min_app_version: str = Field(default="1.0.0", alias="minAppVersion", max_length=64)
    agents: list[AgentManifestEntry] = Field(default_factory=list, max_length=50)
    skills: list[SkillManifestEntry] = Field(default_factory=list, max_length=50)
    tools: list[ToolManifestEntry] = Field(default_factory=list, max_length=64)
    oauth_scopes: list[str] = Field(default_factory=list, max_length=32)
    agent: AgentManifestEntry | None = None
    install_config: InstallConfig | None = None
    env_requirements: list[EnvRequirement] = Field(default_factory=list, max_length=32)
    permission_tier: PermissionTier | None = None

    @field_validator("id", "version", "name")
    @classmethod
    def _require_non_empty_header(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            msg = "Plugin manifest id, version, and name must be non-empty"
            raise ValueError(msg)
        return stripped

    @field_validator("oauth_scopes")
    @classmethod
    def _require_non_empty_oauth_scopes(cls, values: list[str]) -> list[str]:
        return _clean_non_empty_strings(values, "Plugin manifest oauth_scopes entries must be non-empty")

    @model_serializer(mode="wrap")
    def _omit_null_install_config(self, handler: Any) -> dict[str, Any]:
        data: dict[str, Any] = handler(self)
        if data.get("install_config") is None:
            data.pop("install_config", None)
        if not data.get("env_requirements"):
            data.pop("env_requirements", None)
        if data.get("permission_tier") is None:
            data.pop("permission_tier", None)
        return data


class CatalogEntry(BaseModel):
    """Signed catalog index entry pointing to a plugin manifest."""

    model_config = ConfigDict(populate_by_name=True)

    id: str = Field(..., max_length=120)
    version: str = Field(..., max_length=64)
    name: str = Field(..., max_length=200)
    description: str = Field(default="", max_length=2000)
    capabilities: list[str] = Field(default_factory=list, max_length=32)
    permissions: list[str] = Field(default_factory=list, max_length=32)
    min_app_version: str = Field(default="1.0.0", alias="minAppVersion", max_length=64)
    manifest_url: str = Field(..., max_length=512)
    sha256: str = Field(..., min_length=64, max_length=64, pattern=r"^[0-9a-fA-F]{64}$")

    @field_validator("id", "version", "name", "manifest_url", "sha256")
    @classmethod
    def _require_non_empty_entry(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            msg = "Catalog entry fields id, version, name, manifest_url, and sha256 must be non-empty"
            raise ValueError(msg)
        return stripped


class SignedPluginCatalog(BaseModel):
    """Signed catalog envelope served by the curated plugin store."""

    model_config = ConfigDict(populate_by_name=True)

    version: int = 1
    generated_at: str = Field(default="", alias="generatedAt", max_length=64)
    plugins: list[CatalogEntry] = Field(default_factory=list, max_length=100)
    signature: str = Field(..., max_length=256)

    @field_validator("plugins")
    @classmethod
    def _require_unique_plugin_ids(cls, entries: list[CatalogEntry]) -> list[CatalogEntry]:
        seen_ids: set[str] = set()
        for entry in entries:
            if entry.id in seen_ids:
                msg = f"Signed catalog contains duplicate plugin id '{entry.id}'"
                raise ValueError(msg)
            seen_ids.add(entry.id)
        return entries


class StarterCard(BaseModel):
    """One suggestion starter contributed by a plugin."""

    model_config = ConfigDict(extra="forbid")

    id: str
    label: str
    text: str
    agent: str

    @field_validator("id", "label", "text", "agent")
    @classmethod
    def _non_empty(cls, value: str) -> str:
        if not value.strip():
            msg = "starter card fields must be non-empty strings"
            raise ValueError(msg)
        return value


class StarterPluginManifest(BaseModel):
    """A plugin identity plus the starter cards it owns."""

    model_config = ConfigDict(extra="forbid")

    id: str
    name: str
    version: str
    starter_cards: list[StarterCard]

    @field_validator("id", "name", "version")
    @classmethod
    def _non_empty_identity(cls, value: str) -> str:
        if not value.strip():
            msg = "plugin identity fields must be non-empty strings"
            raise ValueError(msg)
        return value

    @model_validator(mode="after")
    def _unique_card_ids(self) -> StarterPluginManifest:
        card_ids = [card.id for card in self.starter_cards]
        if len(card_ids) != len(set(card_ids)):
            msg = "starter card ids must be unique within a plugin"
            raise ValueError(msg)
        return self


def load_manifest(raw: dict[str, Any] | str) -> StarterPluginManifest:
    """Validate one starter plugin manifest from a mapping or a raw JSON string."""
    data: Any = raw
    if isinstance(raw, str):
        try:
            data = json.loads(raw)
        except json.JSONDecodeError as exc:
            msg = "plugin manifest is not valid JSON"
            raise ValueError(msg) from exc
    if not isinstance(data, dict):
        msg = "plugin manifest must be a JSON object"
        raise TypeError(msg)
    return StarterPluginManifest.model_validate(data)


def load_bundled_catalog(path: Path | None = None) -> list[StarterPluginManifest]:
    """Load and validate every starter plugin in the bundled catalog snapshot."""
    catalog_path = path if path is not None else BUNDLED_CATALOG_PATH
    data = json.loads(catalog_path.read_text(encoding="utf-8"))
    if not isinstance(data, list):
        msg = "bundled catalog must be a JSON list of plugin manifests"
        raise TypeError(msg)
    return [load_manifest(entry) for entry in data]
