"""Tests for tools/pending_tasks.py registry behavior.

Focus of the audit fix: each PENDING_TASKS entry now records the event loop
(`loop`) that created it, so server endpoints can wake the waiter safely from
another thread via `loop.call_soon_threadsafe`.
"""

import asyncio
from unittest.mock import AsyncMock, patch

import pytest

import tools.pending_tasks as pt


@pytest.fixture(autouse=True)
def clean_registry():
    """Ensure the shared registries are empty before and after each test."""
    pt.PENDING_TASKS.clear()
    pt.LAST_TOOL_START_TOKENS.clear()
    yield
    pt.PENDING_TASKS.clear()
    pt.LAST_TOOL_START_TOKENS.clear()


@pytest.mark.asyncio
async def test_registry_entry_records_running_loop():
    """A registered wait must record the running loop for cross-thread wakeup."""
    loop = asyncio.get_running_loop()

    async def respond_once():
        await asyncio.sleep(0.01)
        entry = pt.PENDING_TASKS["conv-loop-check"]
        assert entry["event"] is not None
        # The audit fix: the entry carries the creating event loop.
        assert entry["loop"] is loop
        entry["response"] = {"status": "success", "result": "ok"}
        entry["event"].set()

    responder = asyncio.create_task(respond_once())
    status, result = await pt.wait_for_client_event("conv-loop-check", timeout=5)
    await responder

    assert status == "success"
    assert result == "ok"


@pytest.mark.asyncio
async def test_registry_entry_removed_after_response():
    """Successful completion must pop the registry entry (no stale entries)."""
    key = "conv-cleanup-success"

    async def respond_once():
        await asyncio.sleep(0.01)
        pt.PENDING_TASKS[key]["response"] = {"status": "error", "result": "denied"}
        pt.PENDING_TASKS[key]["event"].set()

    responder = asyncio.create_task(respond_once())
    status, result = await pt.wait_for_client_event(key, timeout=5)
    await responder

    assert status == "error"
    assert result == "denied"
    assert key not in pt.PENDING_TASKS


@pytest.mark.asyncio
async def test_timeout_cleans_up_registry_entry():
    """Timing out must remove the entry so late responses don't hit ghosts."""
    status, result = await pt.wait_for_client_event(
        "conv-timeout",
        timeout=0.05,
        timeout_message="timed out!",
    )
    assert status == "timeout"
    assert result == "timed out!"
    assert "conv-timeout" not in pt.PENDING_TASKS


@pytest.mark.asyncio
async def test_task_token_key_namespacing():
    """With a task_token the registry key must be '<conversation>_<token>'."""
    seen_keys = {}

    async def capture_key():
        await asyncio.sleep(0.01)
        seen_keys.update(pt.PENDING_TASKS)
        for entry in pt.PENDING_TASKS.values():
            entry["response"] = {"status": "success", "result": "done"}
            entry["event"].set()

    responder = asyncio.create_task(capture_key())
    status, _ = await pt.wait_for_client_event(
        "conv-abc", task_token="tok-123", timeout=5
    )
    await responder

    assert status == "success"
    assert list(seen_keys.keys()) == ["conv-abc_tok-123"]


@pytest.mark.asyncio
async def test_wait_for_client_event_sends_approval_push_after_delay():
    """#641: When client hasn't responded after approval_delay, send approval push."""
    with patch("tools.notify.send_push_async", new_callable=AsyncMock) as mock_push:
        mock_push.return_value = True
        status, _ = await pt.wait_for_client_event(
            "conv-approval-test",
            timeout=0.15,
            approval_delay=0.04,
        )
        assert status == "timeout"
        mock_push.assert_awaited_once()
        call_kwargs = mock_push.call_args.kwargs
        assert call_kwargs["title"] == "Approval needed"
        assert call_kwargs["data"] == {"type": "approval", "conversation_id": "conv-approval-test"}


@pytest.mark.asyncio
async def test_wait_for_client_event_no_approval_push_when_responded_early():
    """#641: If client responds before approval_delay, no push should be sent."""
    with patch("tools.notify.send_push_async", new_callable=AsyncMock) as mock_push:
        async def fast_reply():
            await asyncio.sleep(0.02)
            entry = pt.PENDING_TASKS.get("conv-fast-reply")
            if entry:
                entry["response"] = {"status": "success", "result": "approved"}
                entry["event"].set()

        responder = asyncio.create_task(fast_reply())
        status, result = await pt.wait_for_client_event(
            "conv-fast-reply",
            timeout=1.0,
            approval_delay=0.5,
        )
        await responder
        assert status == "success"
        assert result == "approved"
        mock_push.assert_not_called()


@pytest.mark.asyncio
async def test_wait_for_client_event_push_failure_is_non_fatal():
    """#641: If sending approval push fails/raises, wait_for_client_event continues."""
    with patch("tools.notify.send_push_async", new_callable=AsyncMock) as mock_push:
        mock_push.side_effect = RuntimeError("push server down")
        status, result = await pt.wait_for_client_event(
            "conv-push-fail",
            timeout=0.15,
            approval_delay=0.04,
            timeout_message="graceful timeout",
        )
        assert status == "timeout"
        assert result == "graceful timeout"
        mock_push.assert_awaited_once()


def test_ld_decision_token_strictly_isolated_from_legacy_fallback():
    """ld_ tokens never fall back to base or unrelated keys, and legacy calls ignore ld_ waiters."""
    import asyncio

    evt_ld = asyncio.Event()
    evt_other = asyncio.Event()
    pt.PENDING_TASKS["conv-iso_ld_run-1"] = {"event": evt_ld, "loop": None, "response": None}
    pt.PENDING_TASKS["conv-iso"] = {"event": evt_other, "loop": None, "response": None}

    # Wrong ld_ token must NOT resolve conv-iso or conv-iso_ld_run-1
    assert pt.submit_cross_worker_response("conv-iso", "error", "wrong", task_token="ld_run-wrong") is None
    assert pt.PENDING_TASKS["conv-iso"]["response"] is None
    assert pt.PENDING_TASKS["conv-iso_ld_run-1"]["response"] is None

    # Exact ld_ token resolves only its own slot
    matched = pt.submit_cross_worker_response("conv-iso", "success", "ok", task_token="ld_run-1")
    assert matched == "conv-iso_ld_run-1"
    assert pt.PENDING_TASKS["conv-iso_ld_run-1"]["response"] == {"status": "success", "result": "ok"}
    assert pt.PENDING_TASKS["conv-iso"]["response"] is None

    # Tokenless legacy call must NEVER hijack a waiting ld_ slot
    pt.PENDING_TASKS.pop("conv-iso")
    pt.PENDING_TASKS["conv-iso_ld_run-2"] = {"event": evt_ld, "loop": None, "response": None}
    assert pt.submit_cross_worker_response("conv-iso", "success", "legacy", task_token=None) is None
    assert pt.PENDING_TASKS["conv-iso_ld_run-2"]["response"] is None


@pytest.mark.asyncio
async def test_mailbox_entry_condition_fast_path_and_state_transitions():
    """ISM-05: asyncio.Condition resolves same-worker responses without 0.5s poll delay."""
    import time

    observed_states = []
    orig_transition = pt.MailboxEntry.transition_to

    def spy_transition(self, next_state):
        result_state = orig_transition(self, next_state)
        observed_states.append(result_state)
        return result_state

    async def responder():
        for _ in range(200):
            entry = pt.PENDING_TASKS.get("conv-cond-fast")
            if isinstance(entry, pt.MailboxEntry) and entry.state == pt.MailboxState.REGISTERED_MAILBOX:
                matched = pt.submit_cross_worker_response("conv-cond-fast", "success", "fast-ok")
                assert matched == "conv-cond-fast"
                return
            await asyncio.sleep(0.005)
        raise AssertionError("Timed out waiting for REGISTERED_MAILBOX")

    with patch.object(pt.MailboxEntry, "transition_to", spy_transition):
        start = time.monotonic()
        task = asyncio.create_task(responder())
        status, result = await pt.wait_for_client_event("conv-cond-fast", timeout=5.0)
        elapsed = time.monotonic() - start
        await task

    assert status == "success"
    assert result == "fast-ok"
    assert elapsed < 0.25
    assert observed_states == [
        pt.MailboxState.REGISTERED_MAILBOX,
        pt.MailboxState.RESPONDED,
        pt.MailboxState.CLEANED_UP,
    ]


def test_mailbox_entry_illegal_transition_raises():
    """ISM-05: Illegal MailboxState transitions fail closed with ValueError."""
    entry = pt.MailboxEntry()
    entry.transition_to(pt.MailboxState.CLEANED_UP)
    with pytest.raises(ValueError, match="Illegal MailboxEntry transition"):
        entry.transition_to(pt.MailboxState.RESPONDED)
