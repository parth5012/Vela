"""Regression tests for post-startup background graph warmup (W14-1)."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

import agent.graph as graph_mod
import agent.main as main_mod
from utils import config, env_keys

BACKEND_DIR = Path(__file__).resolve().parents[1]


def test_cold_import_agent_main_leaves_heavy_modules_unloaded(tmp_path):
    """Cold importing agent.main must keep langchain_core/langgraph/utils.llm unloaded."""
    db_file = tmp_path / "cold_import.db"
    env = os.environ.copy()
    env.update(
        {
            "DATABASE_URL": f"sqlite:///{db_file}",
            "VELA_API_KEY": "test-api-key",
            "GOOGLE_API_KEY": "",
            "JWT_SECRET": "test-jwt-secret",
            "PYTHONPATH": str(BACKEND_DIR),
        }
    )
    script = (
        "import json, sys; "
        "import agent.main; "
        "mods = ('langchain_core', 'langgraph', 'utils.llm', 'langsmith', 'tools', 'skills', 'agent.prompt'); "
        "print(json.dumps({m: (m in sys.modules) for m in mods}))"
    )
    proc = subprocess.run(
        [sys.executable, "-c", script],
        cwd=str(tmp_path),
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    loaded = json.loads(proc.stdout.strip().splitlines()[-1])
    assert all(not is_loaded for is_loaded in loaded.values()), f"Unexpected eager imports: {loaded}"


def test_graph_warmup_triggered_once_post_health_on_daemon_thread(monkeypatch):
    """Health checks trigger background graph warmup exactly once on a daemon thread."""
    monkeypatch.delenv("VELA_DISABLE_GRAPH_WARMUP", raising=False)
    monkeypatch.setattr(main_mod, "_graph_warm_started", False)

    calls: list[tuple[int, bool]] = []
    done = threading.Event()

    def fake_warm():
        t = threading.current_thread()
        calls.append((t.ident or 0, t.daemon))
        done.set()

    monkeypatch.setattr(main_mod.graph, "warm", fake_warm)
    caller_tid = threading.get_ident()

    client = TestClient(main_mod.app)
    r1 = client.get("/")
    assert r1.status_code == 200
    assert done.wait(timeout=2.0), "Background warmup did not run after /"

    r2 = client.get("/health", headers={"Authorization": f"Bearer {config.get(env_keys.VELA_API_KEY, 'vela5012')}"})
    assert r2.status_code == 200
    r3 = client.get("/")
    assert r3.status_code == 200

    assert len(calls) == 1
    warm_tid, is_daemon = calls[0]
    assert warm_tid != caller_tid
    assert is_daemon is True


def test_graph_warmup_triggered_once_via_lifespan_idle_fallback(monkeypatch):
    """Lifespan idle fallback warms the graph even if /health is never called."""
    monkeypatch.delenv("VELA_DISABLE_GRAPH_WARMUP", raising=False)
    monkeypatch.setattr(main_mod, "_graph_warm_started", False)

    calls = 0
    done = threading.Event()

    def fake_warm():
        nonlocal calls
        calls += 1
        done.set()

    monkeypatch.setattr(main_mod.graph, "warm", fake_warm)

    with TestClient(main_mod.app):
        assert done.wait(timeout=2.0), "Lifespan idle fallback did not trigger warmup"

    assert calls == 1


def test_graph_warmup_disabled_via_env_var(monkeypatch):
    """VELA_DISABLE_GRAPH_WARMUP=1 skips background warmup across lifespan and health."""
    monkeypatch.setenv("VELA_DISABLE_GRAPH_WARMUP", "1")
    monkeypatch.setattr(main_mod, "_graph_warm_started", False)

    calls = 0

    def fake_warm():
        nonlocal calls
        calls += 1

    monkeypatch.setattr(main_mod.graph, "warm", fake_warm)

    with TestClient(main_mod.app) as client:
        r1 = client.get("/")
        assert r1.status_code == 200
        r2 = client.get("/health", headers={"Authorization": f"Bearer {config.get(env_keys.VELA_API_KEY, 'vela5012')}"})
        assert r2.status_code == 200
        assert main_mod._start_graph_warmup_once() is None

    assert calls == 0
    assert main_mod._graph_warm_started is False


def test_graph_warmup_failure_logged_and_non_fatal(monkeypatch):
    """Exceptions during background warmup are logged as warnings and do not break the server."""
    monkeypatch.delenv("VELA_DISABLE_GRAPH_WARMUP", raising=False)
    monkeypatch.setattr(main_mod, "_graph_warm_started", False)

    warnings: list[tuple[str, dict]] = []

    def fake_warning(msg, **kwargs):
        warnings.append((msg, kwargs))

    monkeypatch.setattr(main_mod.logger, "warning", fake_warning)
    monkeypatch.setattr(main_mod.graph, "warm", lambda: (_ for _ in ()).throw(RuntimeError("warm-boom")))

    thread = main_mod._start_graph_warmup_once()
    assert thread is not None
    thread.join(timeout=2.0)
    assert not thread.is_alive()

    assert any(
        msg == "Background graph warmup failed" and kw.get("error") == "warm-boom"
        for msg, kw in warnings
    )
    client = TestClient(main_mod.app)
    assert client.get("/").status_code == 200


def test_lazy_graph_warm_is_thread_safe_and_preserves_get_llm():
    """Concurrent warm() calls load once without compiling and leave get_llm as None."""
    lazy = graph_mod._LazyGraph()
    compile_calls = 0
    compile_lock = threading.Lock()
    barrier = threading.Barrier(4)

    def fake_compile():
        nonlocal compile_calls
        with compile_lock:
            compile_calls += 1
        return object()

    with (
        patch.object(graph_mod, "_compile_workflow", side_effect=fake_compile),
        patch.object(graph_mod, "_ensure_supervisor_traced", return_value=lambda s: s),
    ):
        errors: list[BaseException] = []

        def worker():
            try:
                barrier.wait(timeout=2.0)
                lazy.warm()
            except BaseException as exc:  # noqa: BLE001
                errors.append(exc)

        threads = [threading.Thread(target=worker) for _ in range(4)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=5.0)

    assert not errors
    assert compile_calls == 0
    assert lazy._compiled is None
    assert lazy._warmed is True
    assert graph_mod.get_llm is None


def test_warm_leaves_tool_mode_live_for_eval_flags(monkeypatch):
    """warm() must not compile, so eval/dry-run flags set later still take effect."""
    lazy = graph_mod._LazyGraph()
    lazy.warm()
    assert lazy._compiled is None

    monkeypatch.setenv(env_keys.VELA_EVAL_MODE, "1")
    dry_node = graph_mod.get_tool_node()
    assert getattr(dry_node, "__name__", "") == "dry_run_tool_executor"

    monkeypatch.delenv(env_keys.VELA_EVAL_MODE)
    live_node = graph_mod.get_tool_node()
    assert type(live_node).__name__ == "ToolNode"


def test_graph_warmup_failure_allows_background_retry(monkeypatch):
    """A failed background warmup resets the started flag so a later probe retries."""
    monkeypatch.delenv("VELA_DISABLE_GRAPH_WARMUP", raising=False)
    monkeypatch.setattr(main_mod, "_graph_warm_started", False)

    attempts = 0
    done = threading.Event()

    def flaky_warm():
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise RuntimeError("warm-boom")
        done.set()

    monkeypatch.setattr(main_mod.graph, "warm", flaky_warm)

    first = main_mod._start_graph_warmup_once()
    assert first is not None
    first.join(timeout=2.0)
    assert attempts == 1
    assert main_mod._graph_warm_started is False

    second = main_mod._start_graph_warmup_once()
    assert second is not None
    assert done.wait(timeout=2.0), "Retried warmup did not run"
    second.join(timeout=2.0)
    assert attempts == 2


def test_lifespan_exit_before_timer_fires_cancels_warmup(monkeypatch):
    """Exiting lifespan before the 50 ms fallback fires cancels the background warmup."""
    monkeypatch.delenv("VELA_DISABLE_GRAPH_WARMUP", raising=False)
    monkeypatch.setattr(main_mod, "_graph_warm_started", False)

    calls = 0

    def fake_warm():
        nonlocal calls
        calls += 1

    monkeypatch.setattr(main_mod.graph, "warm", fake_warm)

    with TestClient(main_mod.app):
        pass
    time.sleep(0.15)

    assert calls == 0
