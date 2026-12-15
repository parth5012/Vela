"""Declarative manifest and signed catalog schemas for Vela plugins."""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field, field_validator


class AgentManifestEntry(BaseModel):
    """Single persona definition inside a declarative plugin manifest."""

    model_config = ConfigDict(populate_by_name=True)

    id: str
    name: str
    description: str = ""
    icon: str = "🤖"
    system_prompt: str = ""
    compact_prompt_instructions: str = ""
    tool_names: list[str] = Field(default_factory=list)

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

    id: str
    version: str
    name: str
    description: str = ""
    author: str = "Vela"
    capabilities: list[str] = Field(default_factory=list)
    permissions: list[str] = Field(default_factory=list)
    min_app_version: str = Field(default="1.0.0", alias="minAppVersion")
    agents: list[AgentManifestEntry] = Field(default_factory=list)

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

    id: str
    version: str
    name: str
    description: str = ""
    capabilities: list[str] = Field(default_factory=list)
    permissions: list[str] = Field(default_factory=list)
    min_app_version: str = Field(default="1.0.0", alias="minAppVersion")
    manifest_url: str
    sha256: str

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
    generated_at: str = Field(default="", alias="generatedAt")
    plugins: list[CatalogEntry] = Field(default_factory=list)
    signature: str
