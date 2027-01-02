"""Read-time projection helpers for folding verbose work traces out of history payloads.

Keeps database rows untouched (Experience.agent_response stays raw) while
reducing wire and client hydration sizes on mobile. Tag grammar mirrors
``client/utils/messageParser.ts`` so tool-call indices and collapsible pills
remain intact.
"""

from __future__ import annotations

import json
import re
from typing import Any

MAX_COMPACT_THREAD_BYTES = 128 * 1024
MAX_COMPACT_INPUT_CHARS = 180
MAX_COMPACT_FINAL_TEXT_BYTES = 64 * 1024
MAX_SEARCH_SOURCES = 4
FOLD_TOOL_INNER_THRESHOLD_BYTES = 160

_CODE_FENCE_RE = re.compile(r"(```[\s\S]*?```|`[^`\n]+`)")
_CALL_TAG_RE = re.compile(
    r'<(call|skill):([a-zA-Z0-9_:]+)((?:\s+input=(?:"(?:[^"\\]|\\.)*"|\'(?:[^\'\\]|\\.)*\'))?\s*)>([\s\S]*?)</\1:\2>'
)
_THOUGHT_TAG_RE = re.compile(r"<(thought|think|intent)>([\s\S]*?)</\1>")
_INPUT_ATTR_RE = re.compile(r'input=(?:"((?:[^"\\]|\\.)*)"|\'((?:[^\'\\]|\\.)*)\')')


def normalize_experience_id(raw_id: str | None) -> str | None:
    if not raw_id:
        return None
    value = raw_id.strip()
    if value.startswith(("usr-", "ast-")):
        return value[4:] or None
    return value or None


def _format_size(num_bytes: int) -> str:
    if num_bytes >= 1024:
        return f"{num_bytes / 1024:.1f} KB"
    return f"{num_bytes} B"


def _compact_input_attr(attr: str) -> tuple[str, int]:
    if not attr or len(attr) <= MAX_COMPACT_INPUT_CHARS:
        return attr, 0
    match = _INPUT_ATTR_RE.search(attr)
    if not match:
        return attr, 0
    raw_val = match.group(1) if match.group(1) is not None else match.group(2)
    if raw_val is None or len(raw_val) <= MAX_COMPACT_INPUT_CHARS:
        return attr, 0
    quote = '"' if match.group(1) is not None else "'"
    trimmed = raw_val[:MAX_COMPACT_INPUT_CHARS]
    if trimmed.endswith("\\"):
        trimmed = trimmed[:-1]
    trimmed = trimmed + "... truncated"
    replaced = attr[: match.start()] + f"input={quote}{trimmed}{quote}" + attr[match.end() :]
    saved = max(0, len(attr.encode("utf-8")) - len(replaced.encode("utf-8")))
    return replaced, saved


def _extract_search_items(parsed: Any) -> tuple[list[Any] | None, str | None]:
    if isinstance(parsed, list):
        return parsed, None
    if isinstance(parsed, dict):
        for key in ("results", "sources", "organic_results", "organic", "matches"):
            if isinstance(parsed.get(key), list):
                return parsed[key], key
    return None, None


def _slim_search_entry(item: Any) -> dict[str, str] | None:
    if not isinstance(item, dict):
        return None
    url = item.get("url") or item.get("link")
    if not isinstance(url, str) or not url.strip():
        return None
    entry: dict[str, str] = {"url": url.strip()}
    title = item.get("title") if isinstance(item.get("title"), str) else item.get("name")
    if isinstance(title, str) and title.strip():
        entry["title"] = title.strip()[:120]
    return entry


def _slim_web_search_body(body: str) -> tuple[str, int] | None:
    cleaned = body.strip()
    if not cleaned or cleaned[0] not in ("{", "["):
        return None
    try:
        parsed = json.loads(cleaned)
    except (ValueError, TypeError):
        return None

    items, container_key = _extract_search_items(parsed)
    if not items:
        return None

    slim_items = [entry for item in items if (entry := _slim_search_entry(item)) is not None][:MAX_SEARCH_SOURCES]
    if not slim_items:
        return None

    stub_payload: Any = {container_key: slim_items} if container_key else slim_items
    stub = json.dumps(stub_payload, separators=(",", ":"))
    orig_bytes = len(body.encode("utf-8"))
    stub_bytes = len(stub.encode("utf-8"))
    if stub_bytes >= orig_bytes:
        return None
    return stub, orig_bytes - stub_bytes


def _fold_tool_body(tool_name: str, body: str) -> tuple[str, int]:
    body_bytes = len(body.encode("utf-8"))
    if body_bytes <= FOLD_TOOL_INNER_THRESHOLD_BYTES:
        return body, 0
    if tool_name == "web_search":
        slimmed = _slim_web_search_body(body)
        if slimmed is not None:
            return slimmed
    placeholder = f"[omitted {_format_size(body_bytes)}]"
    placeholder_bytes = len(placeholder.encode("utf-8"))
    if placeholder_bytes >= body_bytes:
        return body, 0
    return placeholder, body_bytes - placeholder_bytes


def _fold_plain_segment(text: str) -> tuple[str, int, list[str]]:
    omitted_bytes = 0
    tools: list[str] = []

    def replace_thought(match: re.Match[str]) -> str:
        nonlocal omitted_bytes
        tag = match.group(1)
        body = match.group(2)
        if "<call:" in body or "<skill:" in body:
            return match.group(0)
        body_bytes = len(body.encode("utf-8"))
        placeholder = f"[omitted {_format_size(body_bytes)}]"
        if body_bytes == 0 or len(placeholder.encode("utf-8")) >= body_bytes:
            return match.group(0)
        omitted_bytes += body_bytes - len(placeholder.encode("utf-8"))
        return f"<{tag}>{placeholder}</{tag}>"

    def replace_call(match: re.Match[str]) -> str:
        nonlocal omitted_bytes
        tag_kind, tool_name, attr, body = match.group(1), match.group(2), match.group(3), match.group(4)
        tools.append(tool_name)
        if tool_name == "liquid_decision":
            return match.group(0)
        new_attr, attr_saved = _compact_input_attr(attr)
        new_body, body_saved = _fold_tool_body(tool_name, body)
        if attr_saved == 0 and body_saved == 0:
            return match.group(0)
        omitted_bytes += attr_saved + body_saved
        return f"<{tag_kind}:{tool_name}{new_attr}>{new_body}</{tag_kind}:{tool_name}>"

    projected = _THOUGHT_TAG_RE.sub(replace_thought, text)
    projected = _CALL_TAG_RE.sub(replace_call, projected)
    return projected, omitted_bytes, tools


def fold_agent_response(raw: str | None) -> tuple[str, dict[str, Any] | None]:
    """Fold verbose thought/intent/tool bodies while preserving tag structure.

    Returns ``(projected_text, meta)``. ``meta`` is ``None`` when no bytes were
    removed. Unclosed tags and fenced/inline code spans are preserved untouched.
    """
    if not raw or not isinstance(raw, str):
        return raw or "", None

    if "<" not in raw:
        return raw, None

    parts = _CODE_FENCE_RE.split(raw)
    total_omitted = 0
    all_tools: list[str] = []
    rebuilt: list[str] = []

    for idx, part in enumerate(parts):
        if idx % 2 == 1:
            rebuilt.append(part)
        else:
            projected, omitted, tools = _fold_plain_segment(part)
            rebuilt.append(projected)
            total_omitted += omitted
            all_tools.extend(tools)

    result = "".join(rebuilt)
    if total_omitted <= 0 or len(result.encode("utf-8")) >= len(raw.encode("utf-8")):
        return raw, None

    seen_tools: list[str] = []
    for name in all_tools:
        if name not in seen_tools:
            seen_tools.append(name)

    return result, {
        "omitted_bytes": total_omitted,
        "tools": seen_tools,
        "tool_count": len(all_tools),
    }


def truncate_text_utf8(text: str, max_bytes: int = MAX_COMPACT_FINAL_TEXT_BYTES) -> tuple[str, bool]:
    encoded = text.encode("utf-8")
    if len(encoded) <= max_bytes:
        return text, False
    truncated = encoded[:max_bytes].decode("utf-8", errors="ignore")
    return truncated + "\n\n[truncated — tap to load full response]", True
