"""Pydantic schema for declarative plugin manifests and a bundled-catalog loader."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, field_validator, model_validator

BUNDLED_CATALOG_PATH = Path(__file__).resolve().parent / "bundled_catalog.json"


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


class PluginManifest(BaseModel):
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
    def _unique_card_ids(self) -> PluginManifest:
        card_ids = [card.id for card in self.starter_cards]
        if len(card_ids) != len(set(card_ids)):
            msg = "starter card ids must be unique within a plugin"
            raise ValueError(msg)
        return self


def load_manifest(raw: dict[str, Any] | str) -> PluginManifest:
    """Validate one plugin manifest from a mapping or a raw JSON string."""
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
    return PluginManifest.model_validate(data)


def load_bundled_catalog(path: Path | None = None) -> list[PluginManifest]:
    """Load and validate every plugin in the bundled catalog snapshot."""
    catalog_path = path if path is not None else BUNDLED_CATALOG_PATH
    data = json.loads(catalog_path.read_text(encoding="utf-8"))
    if not isinstance(data, list):
        msg = "bundled catalog must be a JSON list of plugin manifests"
        raise TypeError(msg)
    return [load_manifest(entry) for entry in data]
