"""Regression tests for lazy imports in utils.helpers.get_title."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

BACKEND_DIR = Path(__file__).resolve().parent.parent


def test_import_helpers_skips_langsmith_and_llm():
    proc = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "import sys; import utils.helpers; "
                "bad = [k for k in sys.modules if k.startswith(('langsmith', 'utils.llm'))]; "
                "assert not bad, bad"
            ),
        ],
        cwd=str(BACKEND_DIR),
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr or proc.stdout


def test_get_title_invokes_llm_with_real_api_key(monkeypatch):
    from utils import config, env_keys, helpers

    fake_llm = MagicMock()
    fake_llm.invoke.return_value = SimpleNamespace(content="Quantum Primer")
    monkeypatch.setattr(
        config,
        "get",
        lambda key, default="": "AIzaRealKey123" if key == env_keys.GOOGLE_API_KEY else default,
    )

    with patch("utils.llm.get_llm", return_value=fake_llm) as mock_get_llm:
        res = helpers.get_title("Explain quantum entanglement simply.")

    assert res.content == "Quantum Primer"
    mock_get_llm.assert_called_once_with()
    fake_llm.invoke.assert_called_once()


def test_get_title_returns_mock_title_without_api_key(monkeypatch):
    from utils import config, env_keys, helpers

    monkeypatch.setattr(
        config,
        "get",
        lambda key, default="": "" if key == env_keys.GOOGLE_API_KEY else default,
    )

    with patch("utils.llm.get_llm") as mock_get_llm:
        res = helpers.get_title("Hello")

    assert res.content == "Mock Title"
    mock_get_llm.assert_not_called()
