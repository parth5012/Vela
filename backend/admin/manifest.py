"""Environment variable manifest loader and validator."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

ALLOWED_VALIDATION_KINDS: frozenset[str] = frozenset(
    {"non_empty", "string", "url", "postgres_url", "json"}
)

REQUIRED_FIELDS: frozenset[str] = frozenset(
    {
        "key",
        "label",
        "help",
        "category",
        "required",
        "secret",
        "validation",
        "default",
    }
)

_NON_EMPTY_STR_FIELDS: tuple[str, ...] = (
    "key",
    "label",
    "help",
    "category",
    "validation",
)

_BOOL_FIELDS: tuple[str, ...] = ("required", "secret")

DEFAULT_MANIFEST_PATH = Path(__file__).resolve().parent / "env_manifest.json"


def _validate_entry_fields(entry: dict[str, Any], index: int) -> None:
    missing = sorted(REQUIRED_FIELDS - entry.keys())
    if missing:
        msg = f"Manifest entry at index {index} missing required fields: {missing}"
        raise ValueError(msg)

    for field in _NON_EMPTY_STR_FIELDS:
        val = entry[field]
        if type(val) is not str or not val.strip():
            msg = f"Manifest entry at index {index} field '{field}' must be a non-empty string"
            raise ValueError(msg)

    for field in _BOOL_FIELDS:
        if type(entry[field]) is not bool:
            msg = f"Manifest entry at index {index} field '{field}' must be a boolean"
            raise ValueError(msg)

    default_val = entry["default"]
    if default_val is not None and type(default_val) is not str:
        msg = f"Manifest entry at index {index} field 'default' must be a string or null"
        raise ValueError(msg)

    validation_kind = entry["validation"]
    if validation_kind not in ALLOWED_VALIDATION_KINDS:
        msg = f"Manifest entry '{entry['key']}' has unknown validation kind '{validation_kind}'"
        raise ValueError(msg)


def validate_manifest(entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Validate manifest structure, field types, uniqueness, and validation kinds."""
    if type(entries) is not list:
        msg = "Manifest root must be a list of entry objects"
        raise ValueError(msg)

    seen_keys: set[str] = set()
    for index, entry in enumerate(entries):
        if type(entry) is not dict:
            msg = f"Manifest entry at index {index} must be an object"
            raise ValueError(msg)

        _validate_entry_fields(entry, index)

        key = entry["key"]
        if key in seen_keys:
            msg = f"Duplicate manifest key: '{key}'"
            raise ValueError(msg)
        seen_keys.add(key)

    return entries


def load_manifest(path: Path | None = None) -> list[dict[str, Any]]:
    """Load and validate the environment manifest JSON file."""
    manifest_path = path if path is not None else DEFAULT_MANIFEST_PATH
    raw_text = manifest_path.read_text(encoding="utf-8")
    data = json.loads(raw_text)
    return validate_manifest(data)


def get_manifest_map(entries: list[dict[str, Any]] | None = None) -> dict[str, dict[str, Any]]:
    """Return manifest entries indexed by environment variable key."""
    resolved = load_manifest() if entries is None else validate_manifest(entries)
    return {entry["key"]: entry for entry in resolved}


def validate_setting_value(entry: dict[str, Any], value: str) -> str | None:
    """Validate a candidate setting value against its manifest entry; return error or None."""
    key = entry["key"]
    if type(value) is not str:
        return f"{key} must be a string."

    stripped = value.strip()
    validation_kind = entry.get("validation", "string")
    is_required = bool(entry.get("required"))

    if not stripped:
        if is_required or validation_kind == "non_empty":
            return f"{key} is required and cannot be empty."
        return None

    if validation_kind == "url" and not stripped.startswith(("http://", "https://")):
        return f"{key} must start with http:// or https://."

    if validation_kind == "postgres_url" and not stripped.startswith(
        ("postgres://", "postgresql://")
    ):
        return f"{key} must start with postgres:// or postgresql://."

    if validation_kind == "json":
        try:
            parsed = json.loads(stripped)
        except json.JSONDecodeError:
            return f"{key} must be valid JSON."
        if type(parsed) is not dict:
            return f"{key} must be a JSON object."

    return None
