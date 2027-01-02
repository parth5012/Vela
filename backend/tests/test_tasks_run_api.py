"""Deterministic API tests for POST /api/tasks/run (task execution endpoint).

Scope: task-run behavior (validation, agent gating, deterministic output mapping,
and failure surfacing). No external network, no sleeps, fixed IDs/inputs.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

import agent.main as main_module
from agent.main import app

API_KEY = "test-tasks-run-api-key"
AUTH_HEADERS = {"Authorization": f"Bearer {API_KEY}"}
TASK_URL = "/api/tasks/run"
FIXED_TASK_ID = "task_run_fixed_001"
FIXED_TITLE = "Deterministic task title"
FIXED_PROMPT = "Run deterministic task prompt"


@pytest.fixture
def api_client(monkeypatch):
    monkeypatch.setenv("VELA_API_KEY", API_KEY)
    return TestClient(app)


class _Chunk:
    def __init__(self, content):
        self.content = content


class _FakeGraph:
    def __init__(self, events=None, *, raise_exc: Exception | None = None):
        self._events = events or []
        self._raise_exc = raise_exc
        self.calls: list[dict] = []

    def astream_events(self, initial_state, version="v2"):
        self.calls.append({"initial_state": initial_state, "version": version})

        async def _gen():
            if self._raise_exc is not None:
                raise self._raise_exc
            for event in self._events:
                yield event

        return _gen()


def _post_task(api_client, **overrides):
    payload = {
        "task_id": FIXED_TASK_ID,
        "title": FIXED_TITLE,
        "prompt": FIXED_PROMPT,
        "agent": "personal assistant",
    }
    payload.update(overrides)
    return api_client.post(TASK_URL, json=payload, headers=AUTH_HEADERS)


def test_tasks_run_rejects_unsupported_agent_deterministically(api_client):
    response = _post_task(api_client, agent="not-a-real-agent")

    assert response.status_code == 400
    detail = response.json()["detail"]
    assert detail.startswith("Unsupported agent: 'not-a-real-agent'. Supported agents are: ")
    # Ensure the message is stable/informative and includes known agents.
    assert "personal assistant" in detail
    assert "check-in" in detail


def test_tasks_run_accepts_supported_agent_and_returns_deterministic_output(api_client, monkeypatch):
    fake_graph = _FakeGraph(
        events=[
            {"event": "on_chat_model_start", "data": {}},
            {"event": "on_chat_model_stream", "data": {"chunk": _Chunk("hello ")}},
            {"event": "on_chat_model_stream", "data": {"chunk": _Chunk("world")}},
            {"event": "on_chat_model_end", "data": {}},
        ]
    )
    monkeypatch.setattr(main_module, "graph", fake_graph)

    response = _post_task(api_client, agent="personal assistant", task_id="task_fixed_success")

    assert response.status_code == 200
    assert response.json() == {"status": "success", "output": "hello world"}
    assert len(fake_graph.calls) == 1
    call = fake_graph.calls[0]
    assert call["version"] == "v2"
    state = call["initial_state"]
    assert state["next_node"] == "supervisor"
    assert state["agent"] == "personal assistant"
    assert state["has_shizuku"] is False
    assert len(state["messages"]) == 1
    assert state["messages"][0].content == FIXED_PROMPT


def test_tasks_run_maps_chunk_content_shapes_deterministically(api_client, monkeypatch):
    # Covers str, list[str|dict|object], and non-str fallback branches.
    class _TextObj:
        def __init__(self, text):
            self.text = text

    fake_graph = _FakeGraph(
        events=[
            {"event": "on_chat_model_stream", "data": {"chunk": _Chunk("A")}},
            {"event": "on_chat_model_stream", "data": {"chunk": _Chunk(["B", {"text": "C"}, _TextObj("D")])}},
            {"event": "on_chat_model_stream", "data": {"chunk": _Chunk({"k": "v"})}},  # non-str/list fallback -> str(content)
            {"event": "on_chat_model_stream", "data": {"chunk": _Chunk("")}},  # ignored
            {"event": "on_chat_model_stream", "data": {"chunk": None}},  # ignored
        ]
    )
    monkeypatch.setattr(main_module, "graph", fake_graph)

    response = _post_task(api_client, task_id="task_fixed_shapes")

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "success"
    # Dict content falls back to str(content), which is deterministic for this literal.
    assert body["output"] == "ABCD{'k': 'v'}"


def test_tasks_run_returns_failed_status_on_graph_exception(api_client, monkeypatch):
    fake_graph = _FakeGraph(raise_exc=RuntimeError("graph boom"))
    monkeypatch.setattr(main_module, "graph", fake_graph)

    response = _post_task(api_client, task_id="task_fixed_error")

    assert response.status_code == 200
    assert response.json() == {"status": "failed", "output": "graph boom"}


def test_tasks_run_rejects_non_boolean_has_shizuku(api_client):
    # StrictBool rejects truthy/falsy non-bool values deterministically (422).
    response = _post_task(api_client, has_shizuku="yes")

    assert response.status_code == 422
    body = response.json()
    assert body["detail"][0]["type"] == "bool_type"
    assert body["detail"][0]["loc"][-1] == "has_shizuku"
