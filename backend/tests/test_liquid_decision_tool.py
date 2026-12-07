import json
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest

from agent.registry import AGENT_REGISTRY
from tools import tools_list
from tools.liquid_decision import liquid_decision
from utils.liquid_decisions import LiquidDecisionResponse, LiquidDecisionsClient


def test_liquid_decision_registered_in_tools_list_and_registry():
    names = {t.name for t in tools_list}
    assert "liquid_decision" in names
    assert "liquid_decision" in AGENT_REGISTRY.get_tool_names("personal assistant")
    assert "liquid_decision" in AGENT_REGISTRY.get_tool_names("analyst")
    assert "liquid_decision" in AGENT_REGISTRY.get_tool_names("coder")


def test_liquid_decision_executes_all_question_types():
    all_questions = {
        "q_noul": {"type": "noul", "instructions": "Is this urgent?"},
        "q_choice": {
            "type": "choice",
            "instructions": "Select category",
            "criteria": {"billing": "Payment issues", "support": "General help"},
        },
        "q_score": {"type": "score", "instructions": "Rate urgency", "criteria": ["1", "2", "3", "4", "5"]},
        "q_text": {"type": "text", "instructions": "Summarize the issue"},
        "q_number": {"type": "number", "instructions": "Extract amount", "unit": "USD", "range": [0, 1000]},
        "q_date": {"type": "date", "instructions": "Extract due date"},
        "q_spans": {"type": "spans", "instructions": "Highlight clauses", "max": 3},
        "q_box": {"type": "box", "instructions": "Locate signature"},
        "q_boxes": {"type": "boxes", "instructions": "Locate all stamps", "max": 4},
    }

    fake_response = LiquidDecisionResponse(
        model="d1.2",
        answers={
            "q_noul": {"type": "noul", "noul": 0.91},
            "q_choice": {
                "type": "choice",
                "choice": "billing",
                "probabilities": {"billing": 0.88, "support": 0.12},
                "confidence": 0.88,
            },
            "q_score": {
                "type": "score",
                "score": 4.0,
                "confidence": 0.82,
                "probabilities": {"1": 0.02, "2": 0.03, "3": 0.1, "4": 0.75, "5": 0.1},
            },
            "q_text": {"type": "text", "text": "Invoice overdue", "span": [0, 15], "found": 0.99},
            "q_number": {"type": "number", "number": 120.5, "unit": "USD", "text": "$120.50", "found": 0.99},
            "q_date": {"type": "date", "date": "2026-05-01", "text": "May 1, 2026", "span": None, "found": 0.95},
            "q_spans": {
                "type": "spans",
                "spans": [{"text": "overdue", "span": [8, 15], "found": 0.97}],
                "count": 1,
                "at_least": False,
                "presence": [0.97],
            },
            "q_box": {
                "type": "box",
                "box": {"top": 0.1, "left": 0.2, "bottom": 0.3, "right": 0.5},
                "found": 0.95,
                "confidence": 0.92,
            },
            "q_boxes": {
                "type": "boxes",
                "boxes": [
                    {
                        "box": {"top": 0.4, "left": 0.4, "bottom": 0.6, "right": 0.6},
                        "found": 0.9,
                        "confidence": 0.87,
                    }
                ],
                "count": 1,
                "at_least": False,
                "presence": [0.9],
            },
        },
        usage={"input_tokens": 420, "output_tokens": 0, "cost": 0.0001},
    )

    with patch("tools.liquid_decision.LiquidDecisionsClient") as mock_cls:
        mock_instance = MagicMock()
        mock_instance.decide = AsyncMock(return_value=fake_response)
        mock_instance.__aenter__ = AsyncMock(return_value=mock_instance)
        mock_instance.__aexit__ = AsyncMock(return_value=None)
        mock_cls.return_value = mock_instance

        raw = liquid_decision.invoke(
            {
                "questions": json.dumps(all_questions),
                "state": "Invoice overdue by 10 days ($120.50)",
                "model": "d1.2",
                "images": ["data:image/png;base64,iVBORw0KGgo="],
            }
        )

    parsed = json.loads(raw)
    assert parsed["ok"] is True
    assert parsed["mode"] == "cloud"
    assert parsed["model"] == "d1.2"
    assert parsed["estimate"]["estimatedTotalTokens"] > 0
    assert parsed["response"]["answers"]["q_choice"]["choice"] == "billing"
    assert parsed["response"]["answers"]["q_number"]["number"] == 120.5
    mock_instance.decide.assert_awaited_once()


@pytest.mark.asyncio
async def test_liquid_decision_ainvoke_with_real_async_client(monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path.endswith("/v1/systemone")
        return httpx.Response(
            200,
            json={
                "model": "d1.2",
                "answers": {"q_noul": {"type": "noul", "noul": 0.87}},
                "usage": {"input_tokens": 25, "output_tokens": 0, "cost": 0.00001},
            },
        )

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as http_client:
        real_client = LiquidDecisionsClient(api_key="liq_test", http_client=http_client)
        with patch("tools.liquid_decision.LiquidDecisionsClient", return_value=real_client):
            raw = await liquid_decision.ainvoke(
                {
                    "questions": {"q_noul": {"type": "noul", "instructions": "Urgent?"}},
                    "state": "Server offline",
                    "model": "d1.2",
                }
            )

    parsed = json.loads(raw)
    assert parsed["ok"] is True
    assert parsed["model"] == "d1.2"
    assert parsed["response"]["answers"]["q_noul"]["noul"] == 0.87


def test_liquid_decision_blocks_image_limit():
    raw = liquid_decision.invoke(
        {
            "questions": {"ok": {"type": "noul", "instructions": "Valid?"}},
            "images": [f"data:image/png;base64,AQID{i}" for i in range(9)],
        }
    )
    parsed = json.loads(raw)
    assert parsed["ok"] is False
    assert "8" in parsed["error"] or "image" in parsed["error"].lower()


def test_liquid_decision_blocks_audio_duration_limit():
    raw = liquid_decision.invoke(
        {
            "questions": {"ok": {"type": "noul", "instructions": "Clear audio?"}},
            "audio": ["data:audio/wav;base64,UklGRg=="],
            "audio_specs": [{"duration_seconds": 301.0}],
        }
    )
    parsed = json.loads(raw)
    assert parsed["ok"] is False
    assert "300" in parsed["error"] or "audio" in parsed["error"].lower()


def test_liquid_decision_rejects_invalid_json_questions():
    raw = liquid_decision.invoke({"questions": "{bad-json"})
    parsed = json.loads(raw)
    assert parsed["ok"] is False
    assert parsed["error_type"] == "LiquidDecisionError"
