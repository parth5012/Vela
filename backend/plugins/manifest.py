"""Declarative manifest and signed catalog schemas for Vela plugins."""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field, field_validator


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

    @field_validator("id", "name")
    @classmethod
    def _require_non_empty_text(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            msg = "Agent manifest entry id and name must be non-empty"
            raise ValueError(msg)
        return stripped


class PluginManifest(BaseModel):
    """Validated declarative plugin manifest."""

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

    @field_validator("id", "version", "name")
    @classmethod
    def _require_non_empty_header(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            msg = "Plugin manifest id, version, and name must be non-empty"
            raise ValueError(msg)
        return stripped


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
