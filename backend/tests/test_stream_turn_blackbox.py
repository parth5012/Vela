"""Blackbox characterization and contract-lock tests for SM-10 ActiveStreamTurn."""

import asyncio
import uuid
from unittest.mock import patch

import pytest
from httpx import ASGITransport, AsyncClient
from langchain_core.messages import AIMessageChunk

import agent.main as m
from agent import concurrency
from db.client import DBClient
from db.models import Conversation, Experience, SyncMessage
from db.session import get_db_session


def _seed_conversation(thread_id: str) -> str:
    norm_id = m.normalize_thread_id(thread_id)
    with get_db_session() as session:
        DBClient(session).create_client_conversation(
            title="Blackbox Turn Test",
            agent="personal assistant",
            conversation_id=norm_id,
            source="android_client",
        )
    return norm_id


def _cleanup_conversation(norm_id: str) -> None:
    for t in list(m.BACKGROUND_TASKS):
        if not t.done():
            t.cancel()
    concurrency._semaphore = None
    with get_db_session() as session:
        session.query(SyncMessage).filter_by(conversation_id=norm_id).delete(synchronize_session=False)
        session.query(Experience).filter_by(conversation_id=norm_id).delete(synchronize_session=False)
        session.query(Conversation).filter_by(id=norm_id).delete(synchronize_session=False)


@pytest.mark.asyncio
async def test_turn_semaphore_never_leaks_on_disconnect_error_and_stop(monkeypatch):
    """Client disconnect, worker crash, and /stop must never leak _semaphore slots."""
    monkeypatch.setenv("VELA_API_KEY", "bb-secret-key")
    monkeypatch.setenv("MAX_CONCURRENT_STREAMS", "1")
    concurrency._semaphore = None
    sem = concurrency.get_stream_semaphore()
    assert sem._value == 1

    headers = {"Authorization": "Bearer bb-secret-key"}
    t_err = f"bb-err-{uuid.uuid4()}"
    t_disc = f"bb-disc-{uuid.uuid4()}"
    t_ok = f"bb-ok-{uuid.uuid4()}"
    norm_err = _seed_conversation(t_err)
    norm_disc = _seed_conversation(t_disc)
    norm_ok = _seed_conversation(t_ok)

    async def crashing_stream(*args, **kwargs):
        yield {
            "event": "on_chat_model_stream",
            "metadata": {"langgraph_node": "chatbot"},
            "data": {"chunk": AIMessageChunk(content="before crash")},
        }
        err_msg = "boom in worker"
        raise RuntimeError(err_msg)

    async def slow_stream(*args, **kwargs):
        yield {
            "event": "on_chat_model_stream",
            "metadata": {"langgraph_node": "chatbot"},
            "data": {"chunk": AIMessageChunk(content="partial before disconnect")},
        }
        await asyncio.sleep(5)

    async def healthy_stream(*args, **kwargs):
        yield {
            "event": "on_chat_model_stream",
            "metadata": {"langgraph_node": "chatbot"},
            "data": {"chunk": AIMessageChunk(content="recovered ok")},
        }

    try:
        async with AsyncClient(transport=ASGITransport(app=m.app), base_url="http://test") as client:
            # 1. Worker crash releases the sole semaphore slot
            with patch.object(m.graph, "astream_events", side_effect=crashing_stream):
                async with client.stream(
                    "POST",
                    "/chat/message",
                    json={"thread_id": t_err, "message": "crash"},
                    headers=headers,
                ) as resp:
                    assert resp.status_code == 200
                    body = [line async for line in resp.aiter_lines() if line]
                    assert any("boom in worker" in line for line in body)
            assert sem._value == 1

            # 2. Client disconnect + /stop releases the sole semaphore slot and persists once
            with patch.object(m.graph, "astream_events", side_effect=slow_stream):
                async with client.stream(
                    "POST",
                    "/chat/message",
                    json={"thread_id": t_disc, "message": "disconnect"},
                    headers=headers,
                ) as resp:
                    assert resp.status_code == 200
                    async for line in resp.aiter_lines():
                        if "partial before disconnect" in line:
                            break
                # Wait briefly for disconnect cleanup; stop any lingering background producer
                await asyncio.sleep(0.1)
                stop_resp = await client.post(f"/chat/threads/{t_disc}/stop", headers=headers)
                assert stop_resp.status_code == 200
                # Calling /stop a second time is idempotent and does not over-release
                stop_resp_2 = await client.post(f"/chat/threads/{t_disc}/stop", headers=headers)
                assert stop_resp_2.status_code == 200
                assert stop_resp_2.json()["status"] == "idle"
            assert sem._value == 1

            # 3. Subsequent turn acquires the recovered slot and succeeds
            with patch.object(m.graph, "astream_events", side_effect=healthy_stream):
                async with client.stream(
                    "POST",
                    "/chat/message",
                    json={"thread_id": t_ok, "message": "recover"},
                    headers=headers,
                ) as resp:
                    assert resp.status_code == 200
                    lines = [line async for line in resp.aiter_lines() if line]
                    assert any("recovered ok" in line for line in lines)
            assert sem._value == 1
    finally:
        _cleanup_conversation(norm_err)
        _cleanup_conversation(norm_disc)
        _cleanup_conversation(norm_ok)


@pytest.mark.asyncio
async def test_active_stream_turn_idempotency_and_phase_contract():
    """Verify ActiveStreamTurn persist_once / release_once idempotency and TurnPhase when present."""
    persist_calls = 0
    release_calls = 0
    persisted = False

    async def fake_worker():
        await asyncio.sleep(0)

    task = asyncio.create_task(fake_worker())
    await task

    async def persist_once(reason: str):
        nonlocal persist_calls, persisted
        if persisted:
            return
        persisted = True
        persist_calls += 1

    def release_once(reason: str):
        nonlocal release_calls
        if release_calls > 0:
            return
        release_calls += 1

    turn = m.ActiveStreamTurn(
        producer_task=task,
        persist_once=persist_once,
        release_once=release_once,
        persisted_getter=lambda: persisted,
        stream_generation=1,
    )

    await turn.persist_once("first")
    await turn.persist_once("duplicate")
    turn.release_once("first")
    turn.release_once("duplicate")

    assert persist_calls == 1
    assert release_calls == 1
    assert turn.is_persisted() is True

    # ISM-04 contract lock: when TurnPhase is introduced, verify phase progression & state guards
    turn_phase_enum = getattr(m, "TurnPhase", None)
    if turn_phase_enum is not None:
        sem = asyncio.Semaphore(1)
        await sem.acquire()
        state_calls = {"persist": 0, "release": 0}

        async def do_persist(_reason: str):
            state_calls["persist"] += 1

        def do_release(_reason: str):
            state_calls["release"] += 1
            sem.release()

        t = asyncio.create_task(asyncio.sleep(0))
        await t
        guarded_turn = m.ActiveStreamTurn(
            producer_task=t,
            persist_once=do_persist,
            release_once=do_release,
            stream_generation=2,
            phase=turn_phase_enum.ACQUIRING,
        )
        guarded_turn.transition_to(turn_phase_enum.PRODUCING)
        guarded_turn.transition_to(turn_phase_enum.FINALIZING)
        await guarded_turn.persist_once("complete")
        await guarded_turn.persist_once("duplicate")
        assert guarded_turn.phase == turn_phase_enum.PERSISTED
        assert state_calls["persist"] == 1
        guarded_turn.release_once("complete")
        guarded_turn.release_once("duplicate")
        assert guarded_turn.phase == turn_phase_enum.RELEASED
        assert state_calls["release"] == 1
        assert sem._value == 1
