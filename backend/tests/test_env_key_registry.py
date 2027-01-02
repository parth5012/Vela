"""Enforce a single authoritative vocabulary for backend environment variables.

Call sites keep their own defaults and read timing; only the key names are
centralised in `utils/env_keys.py`.
"""

import re
from pathlib import Path

from utils import env_keys

BACKEND_DIR = Path(__file__).resolve().parents[1]
SKIP_PARTS = {"tests", "scratch", "ideas", "testing", ".venv", "__pycache__"}

LITERAL_READ = re.compile(
    r'os\.(?:getenv|environ\.get|environ\.setdefault)\(\s*["\']([A-Z][A-Z0-9_]*)["\']'
    r'|os\.environ\[\s*["\']([A-Z][A-Z0-9_]*)["\']'
)
REGISTRY_KEYS = {name: value for name, value in vars(env_keys).items() if name.isupper()}


def production_sources():
    for path in BACKEND_DIR.rglob("*.py"):
        if not path.is_file() or any(part in SKIP_PARTS for part in path.parts):
            continue
        if path == BACKEND_DIR / "utils" / "env_keys.py":
            continue
        yield path


def test_no_literal_env_key_reads_outside_registry():
    violations = []
    for path in production_sources():
        text = path.read_text(encoding="utf-8")
        for match in LITERAL_READ.finditer(text):
            key = match.group(1) or match.group(2)
            violations.append(f"{path.relative_to(BACKEND_DIR)}: literal env key '{key}'")
    assert not violations, "Env keys must come from utils/env_keys.py:\n" + "\n".join(violations)


def test_registry_has_no_stale_keys():
    referenced = "\n".join(path.read_text(encoding="utf-8") for path in production_sources())
    stale = sorted(name for name in REGISTRY_KEYS if f"env_keys.{name}" not in referenced)
    assert not stale, f"Registry keys with no production consumer: {stale}"


def test_registry_names_match_values():
    assert all(name == value for name, value in REGISTRY_KEYS.items())


def test_all_env_reads_go_through_config():
    """config.get reads live values on every call; direct os reads would drift."""
    violations = []
    for path in production_sources():
        if path.name == "config.py":
            continue
        text = path.read_text(encoding="utf-8")
        if re.search(r"os\.getenv\(|os\.environ\.get\(", text):
            violations.append(str(path.relative_to(BACKEND_DIR)))
    assert not violations, f"Use config.get(...) in: {sorted(violations)}"

