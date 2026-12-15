"""Blackbox contract tests for backend/admin/env_manifest.json and admin.manifest."""

from __future__ import annotations

import copy
import re
from pathlib import Path

import pytest
from admin.manifest import load_manifest, validate_manifest

BACKEND_DIR = Path(__file__).resolve().parent.parent
ENV_EXAMPLE_PATH = BACKEND_DIR / ".env.example"

REQUIRED_FIELDS = {
    "key",
    "label",
    "help",
    "category",
    "required",
    "secret",
    "validation",
    "default",
}

EXPECTED_CATEGORIES = {
    "Core",
    "Database",
    "External tools",
    "Gateways",
    "Google OAuth",
    "LLM fallbacks",
    "Embeddings",
    "Push",
}

EXPLICIT_SECRET_KEYS = {
    "GOOGLE_API_KEY",
    "VELA_API_KEY",
    "DATABASE_URL",
    "FCM_SERVICE_ACCOUNT_JSON",
}

NON_SECRET_KEYS = {
    "SUPABASE_URL",
    "GOOGLE_REDIRECT_URI",
    "GOOGLE_CLIENT_ID",
    "GOOGLE_DRIVE_FOLDER_ID",
}


def _parse_env_example_keys() -> set[str]:
    keys: set[str] = set()
    for raw_line in ENV_EXAMPLE_PATH.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        match = re.match(r"^([A-Z][A-Z0-9_]*)=", line)
        if match:
            keys.add(match.group(1))
    return keys


def _is_expected_secret(key: str) -> bool:
    if key in EXPLICIT_SECRET_KEYS:
        return True
    return key.endswith(("_TOKEN", "_KEY", "_SECRET"))


def test_manifest_covers_all_env_example_keys() -> None:
    manifest = load_manifest()
    manifest_keys = {entry["key"] for entry in manifest}
    env_example_keys = _parse_env_example_keys()
    missing = sorted(env_example_keys - manifest_keys)
    assert not missing, f"Keys in .env.example missing from env_manifest.json: {missing}"


def test_manifest_entries_have_required_fields_and_types() -> None:
    manifest = load_manifest()
    assert len(manifest) > 0
    for entry in manifest:
        assert REQUIRED_FIELDS.issubset(entry.keys()), f"Missing fields in {entry.get('key')}"
        assert isinstance(entry["key"], str) and entry["key"]
        assert isinstance(entry["label"], str) and entry["label"]
        assert isinstance(entry["help"], str) and entry["help"]
        assert isinstance(entry["category"], str) and entry["category"]
        assert isinstance(entry["required"], bool)
        assert isinstance(entry["secret"], bool)


def test_manifest_secret_keys_are_flagged() -> None:
    manifest = load_manifest()
    by_key = {entry["key"]: entry for entry in manifest}

    for key, entry in by_key.items():
        if _is_expected_secret(key):
            assert entry["secret"] is True, f"{key} must have secret=True"
        if key in NON_SECRET_KEYS:
            assert entry["secret"] is False, f"{key} must have secret=False"


def test_manifest_categories_are_sensible() -> None:
    manifest = load_manifest()
    categories = {entry["category"] for entry in manifest}
    assert categories == EXPECTED_CATEGORIES


def test_validate_manifest_rejects_duplicate_keys() -> None:
    manifest = load_manifest()
    duplicate = copy.deepcopy(manifest[0])
    with pytest.raises(ValueError):
        validate_manifest([*manifest, duplicate])


@pytest.mark.parametrize("missing_field", sorted(REQUIRED_FIELDS))
def test_validate_manifest_rejects_missing_fields(missing_field: str) -> None:
    manifest = copy.deepcopy(load_manifest())
    manifest[0].pop(missing_field)
    with pytest.raises(ValueError):
        validate_manifest(manifest)


def test_validate_manifest_rejects_unknown_validation_kind() -> None:
    manifest = copy.deepcopy(load_manifest())
    manifest[0]["validation"] = "unknown_validation_kind_xyz"
    with pytest.raises(ValueError):
        validate_manifest(manifest)
