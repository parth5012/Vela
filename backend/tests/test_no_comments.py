"""No-comments ratchet for backend prod code, mirroring client vela/no-comments.

Baseline lives in backend/no_comments_baseline.json keyed by relative path
with a comment count per file. Counts may only shrink: adding a comment, or
deleting one without pruning the baseline, fails this test. Exempt: shebang,
encoding cookies, noqa directives, type-ignore directives, a first-comment
license header, and sole-content comments inside except-pass suites.
"""

import ast
import io
import json
import tokenize
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
BASELINE_PATH = BACKEND_ROOT / "no_comments_baseline.json"
EXCLUDED_DIRS = {"tests", "scratch", ".venv", "__pycache__", ".pytest_cache"}
LICENSE_MARKERS = ("copyright", "license", "@license")
DIRECTIVE_MARKERS = ("noqa", "type: ignore", "type:ignore")


def _except_pass_lines(source: str) -> set[int]:
    lines: set[int] = set()
    try:
        tree = ast.parse(source)
    except SyntaxError:
        return lines
    for node in ast.walk(tree):
        if isinstance(node, ast.ExceptHandler) and len(node.body) == 1 and isinstance(node.body[0], ast.Pass):
            lines.update(range(node.lineno, (node.end_lineno or node.lineno) + 1))
    return lines


def count_comments(path: Path) -> int:
    raw = path.read_bytes()
    source = raw.decode("utf-8", errors="replace")
    pass_lines = _except_pass_lines(source)
    count = 0
    tokens = [tok for tok in tokenize.tokenize(io.BytesIO(raw).readline) if tok.type == tokenize.COMMENT]
    for index, tok in enumerate(tokens):
        text = tok.string
        lowered = text.lower()
        if index == 0 and text.startswith("#!"):
            continue
        if "coding:" in lowered[:30] or "coding=" in lowered[:30]:
            continue
        if any(marker in lowered for marker in DIRECTIVE_MARKERS):
            continue
        if index == 0 and any(marker in lowered for marker in LICENSE_MARKERS):
            continue
        if tok.start[0] in pass_lines:
            continue
        count += 1
    return count


def _try_count(path: Path) -> int | None:
    try:
        return count_comments(path)
    except (tokenize.TokenError, SyntaxError, UnicodeDecodeError):
        return None


def collect_counts() -> dict[str, int]:
    counts: dict[str, int] = {}
    for path in sorted(BACKEND_ROOT.rglob("*.py")):
        rel = path.relative_to(BACKEND_ROOT)
        if any(part in EXCLUDED_DIRS for part in rel.parts):
            continue
        n = _try_count(path)
        if n:
            counts[rel.as_posix()] = n
    return counts


def test_no_new_backend_comments():
    baseline = json.loads(BASELINE_PATH.read_text())
    actual = collect_counts()
    problems = []
    for rel in sorted(set(actual) | set(baseline)):
        got = actual.get(rel, 0)
        want = baseline.get(rel, 0)
        if got > want:
            problems.append(f"{rel}: {got} comments > baseline {want} (new comments fail; encode the constraint in code)")
        elif got < want:
            problems.append(f"{rel}: {got} comments < baseline {want} (prune no_comments_baseline.json)")
    assert not problems, "no-comments baseline drift:\n" + "\n".join(problems)
