import json
import uuid
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

import agent.main as main_mod
from agent.history_projection import (
    MAX_COMPACT_THREAD_BYTES,
    fold_agent_response,
    normalize_experience_id,
    truncate_text_utf8,
)
from db.models import Conversation, Experience, SyncMessage
from db.session import get_db_session
from utils.ulid import generate_ulid


def _auth_headers(accept_encoding: str = "gzip") -> dict[str, str]:
    key = main_mod.config.get(main_mod.env_keys.VELA_API_KEY) or "test-api-key"
    return {
        "Authorization": f"Bearer {key}",
        "Accept-Encoding": accept_encoding,
    }


def _seed_thread(thread_id: str, turns: list[tuple[str, str]], base_time: datetime | None = None):
    now = base_time or datetime(2026, 12, 10, 12, 0, 0)
    exp_ids: list[str] = []
    with get_db_session() as session:
        session.add(
            Conversation(
                id=thread_id,
                title="Projection test thread",
                agent="personal assistant",
                source="android_client",
                created_at=now - timedelta(hours=1),
                updated_at=now,
            )
        )
        for idx, (uq, ar) in enumerate(turns):
            exp_id = str(uuid.uuid4())
            exp_ids.append(exp_id)
            ts = now - timedelta(minutes=(len(turns) - idx) * 2)
            session.add(
                Experience(
                    id=exp_id,
                    conversation_id=thread_id,
                    user_query=uq,
                    agent_response=ar,
                    created_at=ts,
                )
            )
            session.add(
                SyncMessage(
                    id=generate_ulid(),
                    conversation_id=thread_id,
                    role="assistant",
                    content=ar,
                    provider="cloud",
                    created_at=int(ts.replace(tzinfo=timezone.utc).timestamp() * 1000),
                )
            )
    return exp_ids


def test_fold_agent_response_preserves_tag_structure_and_order():
    search_json = json.dumps(
        {
            "results": [
                {
                    "title": f"Result {i}",
                    "url": f"https://example.com/{i}",
                    "snippet": "Detailed snippet text. " * 25,
                }
                for i in range(10)
            ]
        }
    )
    raw = (
        "<thought>" + ("Reasoning step carefully. " * 30) + "</thought>"
        f'<call:web_search input="{{\\"query\\": \\"vela perf\\"}}">{search_json}</call:web_search>'
        '<call:gmail_list input="{\\"max\\": 5}">' + ("Email body data. " * 40) + "</call:gmail_list>"
        "Final concise answer."
    )
    projected, meta = fold_agent_response(raw)

    assert meta is not None
    assert meta["tool_count"] == 2
    assert meta["tools"] == ["web_search", "gmail_list"]
    assert meta["omitted_bytes"] > 0
    assert projected.endswith("Final concise answer.")
    assert "<call:web_search" in projected
    assert "</call:web_search>" in projected
    assert "<call:gmail_list" in projected
    assert "</call:gmail_list>" in projected
    assert projected.index("<call:web_search") < projected.index("<call:gmail_list")
    # web_search keeps minimal title/url stub capped at 4 entries
    assert "https://example.com/0" in projected
    assert "https://example.com/3" in projected
    assert "https://example.com/4" not in projected
    assert "Detailed snippet text." not in projected
    assert len(projected.encode("utf-8")) < len(raw.encode("utf-8")) * 0.25


def test_fold_agent_response_preserves_code_fences_liquid_decision_and_unclosed():
    fenced = "```xml\n<thought>" + ("keep me " * 40) + "</thought>\n```"
    projected_fenced, meta_fenced = fold_agent_response(fenced)
    assert projected_fenced == fenced
    assert meta_fenced is None

    decision = (
        '<call:liquid_decision input="{\\"executionId\\":\\"exec-1\\"}">'
        + json.dumps({"ok": True, "answers": {"q1": "yes"}, "note": "x" * 400})
        + "</call:liquid_decision>Done."
    )
    projected_dec, meta_dec = fold_agent_response(decision)
    assert projected_dec == decision
    assert meta_dec is None

    unclosed = '<call:device_tap input="{\\"target\\":\\"ok\\"}">' + ("partial " * 40)
    projected_open, meta_open = fold_agent_response(unclosed)
    assert projected_open == unclosed
    assert meta_open is None


def test_normalize_experience_id_strips_message_prefixes():
    assert normalize_experience_id("usr-abc-123") == "abc-123"
    assert normalize_experience_id("ast-xyz-789") == "xyz-789"
    assert normalize_experience_id("raw-uuid") == "raw-uuid"
    assert normalize_experience_id("") is None


def test_truncate_text_utf8_respects_budget():
    big = "word " * 20000
    truncated, did_truncate = truncate_text_utf8(big, max_bytes=4096)
    assert did_truncate is True
    assert len(truncated.encode("utf-8")) < 4200
    assert "[truncated" in truncated


def test_endpoints_compact_full_pagination_and_gzip(monkeypatch):
    monkeypatch.setenv("VELA_API_KEY", "test-api-key")
    client = TestClient(main_mod.app)
    tid = str(uuid.uuid4())
    tool_body = json.dumps(
        {
            "results": [
                {"title": f"Item {i}", "url": f"https://example.org/{i}", "snippet": f"Unique {i} " * 40}
                for i in range(8)
            ]
        }
    )
    turns = [
        (
            f"Question {i}",
            (
                "<thought>" + (f"Thought {i} analysis. " * 25) + "</thought>"
                f'<call:web_search input="{{\\"q\\":\\"{i}\\"}}">{tool_body}</call:web_search>'
                f"Answer {i}."
            ),
        )
        for i in range(6)
    ]
    exp_ids = _seed_thread(tid, turns)

    # Default view=full remains raw and backward-compatible
    full_resp = client.get(f"/chat/threads/{tid}", headers=_auth_headers())
    assert full_resp.status_code == 200
    full_msgs = full_resp.json()
    assert len(full_msgs) == 12
    assert "Unique 0" in full_msgs[1]["content"]
    assert full_resp.headers.get("content-encoding") == "gzip"

    # Compact view folds work traces and returns pagination headers
    compact_resp = client.get(f"/chat/threads/{tid}?view=compact&limit=3", headers=_auth_headers())
    assert compact_resp.status_code == 200
    assert compact_resp.headers.get("x-has-more") == "true"
    oldest_id = compact_resp.headers.get("x-oldest-id")
    compact_msgs = compact_resp.json()
    assert len(compact_msgs) == 6
    assert compact_msgs[-1]["folded"] is True
    assert compact_msgs[-1]["folded_summary"]["tools"] == ["web_search"]
    assert compact_msgs[-1]["content"].endswith("Answer 5.")
    assert "Unique 0" not in compact_msgs[-1]["content"]

    # Pagination accepts prefixed message IDs (usr-/ast-) cleanly with no duplicates
    page2_resp = client.get(
        f"/chat/threads/{tid}?view=compact&limit=3&before_id=usr-{oldest_id}",
        headers=_auth_headers(),
    )
    assert page2_resp.status_code == 200
    assert page2_resp.headers.get("x-has-more") == "false"
    page2_msgs = page2_resp.json()
    page1_ids = {m["id"] for m in compact_msgs}
    page2_ids = {m["id"] for m in page2_msgs}
    assert len(page2_msgs) == 6
    assert page1_ids.isdisjoint(page2_ids)

    # On-demand full fetch returns byte-identical stored content
    target_ast_id = f"ast-{exp_ids[-1]}"
    single_full = client.get(
        f"/chat/threads/{tid}/messages/{target_ast_id}/full",
        headers=_auth_headers(),
    )
    assert single_full.status_code == 200
    assert single_full.json()["folded"] is False
    assert single_full.json()["content"] == turns[-1][1]

    # Cross-thread lookup fails closed with 404
    wrong_tid = str(uuid.uuid4())
    missing = client.get(
        f"/chat/threads/{wrong_tid}/messages/{target_ast_id}/full",
        headers=_auth_headers(),
    )
    assert missing.status_code == 404


def test_slim_launch_endpoints_and_byte_budget(monkeypatch):
    monkeypatch.setenv("VELA_API_KEY", "test-api-key")
    client = TestClient(main_mod.app)

    personas_summary = client.get("/chat/personas?view=summary", headers=_auth_headers())
    assert personas_summary.status_code == 200
    for item in personas_summary.json():
        assert "compact_prompt_instructions" not in item

    plugins_full = client.get("/api/plugins", headers=_auth_headers())
    plugins_starters = client.get("/api/plugins?view=starters", headers=_auth_headers())
    assert plugins_full.status_code == 200
    assert plugins_starters.status_code == 200
    assert len(plugins_starters.content) < len(plugins_full.content) * 0.25
    assert "starters" in plugins_starters.json()
    assert "plugins" in plugins_starters.json()

    # Extreme 2 MB tool output turn stays strictly bounded under MAX_COMPACT_THREAD_BYTES
    tid = str(uuid.uuid4())
    giant_tool = '<call:web_search input="{\\"q\\":\\"huge\\"}">' + ("x" * (2 * 1024 * 1024)) + "</call:web_search>Final."
    _seed_thread(tid, [("Huge turn", giant_tool)])
    resp = client.get(f"/chat/threads/{tid}?view=compact", headers=_auth_headers())
    assert resp.status_code == 200
    assert len(resp.content) <= MAX_COMPACT_THREAD_BYTES
    msg = resp.json()[1]
    assert msg["folded"] is True
    assert msg["content"].endswith("Final.")


def test_gzip_middleware_bypasses_sse_requests(monkeypatch):
    monkeypatch.setenv("VELA_API_KEY", "test-api-key")
    client = TestClient(main_mod.app)
    resp = client.get(
        "/chat/threads",
        headers={**_auth_headers(), "Accept": "text/event-stream"},
    )
    assert resp.status_code == 200
    assert resp.headers.get("content-encoding") is None


def test_sync_pull_compact_preserves_cursor_order(monkeypatch):
    monkeypatch.setenv("VELA_API_KEY", "test-api-key")
    client = TestClient(main_mod.app)
    tid = str(uuid.uuid4())
    ar = (
        "<thought>" + ("Deep reasoning trace. " * 30) + "</thought>"
        '<call:gmail_list input="{\\"max\\":10}">' + ("Mail payload " * 60) + "</call:gmail_list>"
        "Inbox summary."
    )
    _seed_thread(tid, [("Check mail", ar)])
    raw_resp = client.get("/api/sync/pull?limit=50", headers=_auth_headers())
    compact_resp = client.get("/api/sync/pull?limit=50&view=compact", headers=_auth_headers())
    assert raw_resp.status_code == 200
    assert compact_resp.status_code == 200
    raw_data = raw_resp.json()
    compact_data = compact_resp.json()
    assert raw_data["cursor"] == compact_data["cursor"]
    assert len(compact_resp.content) < len(raw_resp.content) * 0.5
    folded_ops = [op for op in compact_data["operations"] if op["conversation_id"] == tid]
    assert folded_ops
    assert folded_ops[0]["payload"]["folded"] is True
    assert folded_ops[0]["payload"]["content"].endswith("Inbox summary.")


def test_fold_preserves_nested_calls_and_uppercase_thought_tags():
    nested_search = (
        '<thought>Thinking ' + ("word " * 20)
        + '<call:web_search input="react">{"results":[{"title":"Docs","url":"https://react.dev","snippet":"'
        + ("s" * 300)
        + '"}]}</call:web_search>'
        + '<call:liquid_decision>{"choice":"A","options":["A","B"]}</call:liquid_decision>'
        + "</thought>Done."
    )
    projected, meta = fold_agent_response(nested_search)
    assert meta is not None
    assert meta["tool_count"] == 2
    assert "web_search" in meta["tools"]
    assert "liquid_decision" in meta["tools"]
    assert '<call:liquid_decision>{"choice":"A","options":["A","B"]}</call:liquid_decision>' in projected
    assert "https://react.dev" in projected
    assert projected.endswith("Done.")

    upper = "<THOUGHT>" + ("x" * 200) + "</THOUGHT>Answer"
    projected_upper, meta_upper = fold_agent_response(upper)
    assert projected_upper == upper
    assert meta_upper is None


def test_history_before_id_ast_includes_anchor_experience(monkeypatch):
    monkeypatch.setenv("VELA_API_KEY", "test-api-key")
    client = TestClient(main_mod.app)
    tid = str(uuid.uuid4())
    ids = _seed_thread(tid, [("Q1", "A1"), ("Q2", "A2")])
    resp = client.get(f"/chat/threads/{tid}?before_id=ast-{ids[0]}&limit=5", headers=_auth_headers())
    assert resp.status_code == 200
    msg_ids = [m["id"] for m in resp.json()]
    assert f"usr-{ids[0]}" in msg_ids
    assert f"ast-{ids[0]}" in msg_ids
    assert f"usr-{ids[1]}" not in msg_ids


