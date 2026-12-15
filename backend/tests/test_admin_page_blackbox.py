"""Playwright browser blackbox tests for the /admin settings dashboard."""

from __future__ import annotations

import asyncio
import contextlib
import os
import shutil
import socket
import subprocess
import threading
import time
from pathlib import Path

import httpx
import pytest
import uvicorn

from tests.fakes.fake_render_api import FakeRenderAPI

TESTS_DIR = Path(__file__).resolve().parent
BACKEND_DIR = TESTS_DIR.parent
REPO_ROOT = BACKEND_DIR.parent
PLAYWRIGHT_SCRIPT = TESTS_DIR / "fakes" / "run_admin_playwright.mjs"

VELA_KEY = "test-vela-playwright-key"
RENDER_KEY = "rnd-playwright-render-key"
SERVICE_ID = "srv-test-123"


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _resolve_playwright_node_path() -> str | None:
    node_bin = shutil.which("node")
    if not node_bin:
        return None

    candidates: list[Path] = [REPO_ROOT / "client" / "node_modules"]
    npm_bin = shutil.which("npm")
    if npm_bin:
        proc = subprocess.run(
            [npm_bin, "root", "-g"],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            candidates.append(Path(proc.stdout.strip()))

    for candidate in candidates:
        if not candidate.exists():
            continue
        env = os.environ.copy()
        env["NODE_PATH"] = str(candidate)
        probe = subprocess.run(
            [
                node_bin,
                "-e",
                (
                    "const { chromium } = require('playwright');"
                    "chromium.launch({ headless: true })"
                    ".then((b) => b.close())"
                    ".catch(() => process.exit(2));"
                ),
            ],
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )
        if probe.returncode == 0:
            return str(candidate)
    return None


@contextlib.contextmanager
def _run_uvicorn_server(app, port: int):
    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning")
    server = uvicorn.Server(config)
    server.install_signal_handlers = lambda: None

    def _serve() -> None:
        asyncio.run(server.serve())

    thread = threading.Thread(target=_serve, daemon=True)
    thread.start()
    base_url = f"http://127.0.0.1:{port}"
    deadline = time.monotonic() + 10.0
    try:
        while time.monotonic() < deadline:
            try:
                resp = httpx.get(f"{base_url}/", timeout=0.5)
                if resp.status_code == 200:
                    break
            except httpx.HTTPError:
                time.sleep(0.05)
        yield base_url
    finally:
        server.should_exit = True
        thread.join(timeout=5)


def test_admin_page_end_to_end_with_playwright(isolated_db, monkeypatch) -> None:
    node_path = _resolve_playwright_node_path()
    if node_path is None:
        pytest.skip("Playwright + Chromium browser runner not available")

    initial_env = {
        "GOOGLE_API_KEY": "gemini-browser-secret-123",
        "VELA_API_KEY": VELA_KEY,
        "DATABASE_URL": "postgresql://user:pass@db.example.com:5432/vela",
        "GOOGLE_REDIRECT_URI": "http://localhost:8000/oauth/callback",
    }
    with FakeRenderAPI(
        expected_api_key=RENDER_KEY,
        service_id=SERVICE_ID,
        initial_env_vars=initial_env,
    ) as fake_render_api:
        monkeypatch.setenv("RENDER", "true")
        monkeypatch.setenv("RENDER_SERVICE_ID", SERVICE_ID)
        monkeypatch.setenv("RENDER_API_BASE_URL", fake_render_api.base_url)
        monkeypatch.setenv("VELA_API_KEY", VELA_KEY)
        monkeypatch.setenv("GOOGLE_API_KEY", "gemini-browser-secret-123")
        monkeypatch.setenv("DATABASE_URL", "sqlite:///test_vela_backend.db")
        monkeypatch.delenv("RENDER_API_KEY", raising=False)

        from agent.main import app

        port = _find_free_port()
        with _run_uvicorn_server(app, port) as base_url:
            seed_resp = httpx.put(
                f"{base_url}/admin/api/render-key",
                json={"render_api_key": RENDER_KEY},
                headers={"Authorization": f"Bearer {VELA_KEY}"},
                timeout=2.0,
            )
            assert seed_resp.status_code == 200, (
                f"Expected 200 seeding render key, got {seed_resp.status_code}: {seed_resp.text}"
            )

            env = os.environ.copy()
            env["NODE_PATH"] = node_path

            render_run = subprocess.run(
                [
                    "node",
                    str(PLAYWRIGHT_SCRIPT),
                    "--url",
                    base_url,
                    "--api-key",
                    VELA_KEY,
                    "--mode",
                    "render",
                ],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
            assert render_run.returncode == 0, (
                f"Playwright render flow failed:\nSTDOUT:\n{render_run.stdout}\n"
                f"STDERR:\n{render_run.stderr}"
            )

            monkeypatch.setenv("RENDER", "false")
            non_render_run = subprocess.run(
                [
                    "node",
                    str(PLAYWRIGHT_SCRIPT),
                    "--url",
                    base_url,
                    "--api-key",
                    VELA_KEY,
                    "--mode",
                    "non-render",
                ],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
            assert non_render_run.returncode == 0, (
                f"Playwright non-render 503 flow failed:\nSTDOUT:\n{non_render_run.stdout}\n"
                f"STDERR:\n{non_render_run.stderr}"
            )
