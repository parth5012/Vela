"""Architecture boundary tests for the backend/plugins layer (PLG-01)."""

from __future__ import annotations

import ast
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
ALLOWED_PLUGIN_CONSUMERS = {"agent", "plugins"}
IGNORED_PARTS = {".venv", "venv", "tests", "scratch", "ideas", "scripts", "__pycache__"}


def _imported_modules(file_path: Path) -> list[str]:
    try:
        tree = ast.parse(file_path.read_text(encoding="utf-8"), filename=str(file_path))
    except (SyntaxError, OSError, UnicodeDecodeError):
        return []
    modules: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            modules.extend(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            modules.append(node.module)
    return modules


def test_plugins_imported_only_by_agent_layer():
    """backend/plugins/** may only be imported upward by backend/agent/**."""
    violations: list[str] = []
    for py_file in BACKEND_DIR.rglob("*.py"):
        rel = py_file.relative_to(BACKEND_DIR)
        if any(part in IGNORED_PARTS for part in rel.parts):
            continue
        top_pkg = rel.parts[0] if len(rel.parts) > 1 else ""
        if top_pkg in ALLOWED_PLUGIN_CONSUMERS:
            continue
        for imp in _imported_modules(py_file):
            if imp == "plugins" or imp.startswith("plugins."):
                violations.append(f"{rel.as_posix()} imports forbidden '{imp}'")
    assert not violations, "Plugin boundary violations:\n" + "\n".join(violations)


def test_plugins_layer_does_not_import_forbidden_layers():
    """backend/plugins/** must not import gateway, skills, cron, admin, or client."""
    plugins_dir = BACKEND_DIR / "plugins"
    assert plugins_dir.is_dir(), "backend/plugins package must exist"
    forbidden = ("gateway", "skills", "cron", "admin", "client")
    violations: list[str] = []
    for py_file in plugins_dir.rglob("*.py"):
        rel = py_file.relative_to(BACKEND_DIR)
        for imp in _imported_modules(py_file):
            if any(imp == prefix or imp.startswith(f"{prefix}.") for prefix in forbidden):
                violations.append(f"{rel.as_posix()} imports forbidden '{imp}'")
    assert not violations, "Plugin layer dependency violations:\n" + "\n".join(violations)


def test_allowed_plugin_tools_matches_registered_backend_tools():
    """Static plugin tool allowlist stays in lockstep with backend tools minus excluded tools."""
    from plugins.registry import ALLOWED_PLUGIN_TOOLS, EXCLUDED_PLUGIN_TOOLS
    from tools import tools_list

    expected = frozenset(t.name for t in tools_list if t.name not in EXCLUDED_PLUGIN_TOOLS)
    assert ALLOWED_PLUGIN_TOOLS == expected
