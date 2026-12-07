"""Tests for Liquid AI Decisions API client (`backend/utils/liquid_decisions.py`)."""

from __future__ import annotations

import base64
import json

import httpx
import pytest

from utils import env_keys
from utils.liquid_decisions import (
    DEFAULT_LIQUID_DECISIONS_BASE_URL,
    MAX_AUDIO_CLIPS_PER_REQUEST,
    MAX_AUDIO_SECONDS_TOTAL,
    MAX_IMAGES_PER_REQUEST,
    MAX_QUESTIONS_PER_REQUEST,
    MAX_REQUEST_BODY_BYTES,
    BoxAnswer,
    BoxesAnswer,
    ChoiceAnswer,
    DateAnswer,
    LiquidDecisionAuthError,
    LiquidDecisionLimitError,
    LiquidDecisionPayloadTooLargeError,
    LiquidDecisionQuotaError,
    LiquidDecisionRateLimitError,
    LiquidDecisionsClient,
    LiquidDecisionServerError,
    LiquidDecisionValidationError,
    LiquidDecisionValidationErrorAdapter,
    MediaSpec,
    NoulAnswer,
    NumberAnswer,
    ScoreAnswer,
    SpansAnswer,
    TextAnswer,
    build_systemone_request,
    encode_media_input,
    estimate_decision_input,
    resolve_decisions_base_url,
)


def test_resolve_decisions_base_url_avoids_v1_collision(monkeypatch):
    monkeypatch.delenv(env_keys.LIQUID_BASE_URL, raising=False)
    assert resolve_decisions_base_url() == DEFAULT_LIQUID_DECISIONS_BASE_URL

    monkeypatch.setenv(env_keys.LIQUID_BASE_URL, "https://api.liquid.ai/v1")
    assert resolve_decisions_base_url() == "https://api.liquid.ai/decisions"

    monkeypatch.setenv(env_keys.LIQUID_BASE_URL, "http://127.0.0.1:9000/openai/v1")
    assert resolve_decisions_base_url() == "http://127.0.0.1:9000/decisions"

    assert resolve_decisions_base_url("https://proxy.example.com/decisions") == (
        "https://proxy.example.com/decisions"
    )


def test_encode_media_input_variants_and_rejections():
    raw_png = b"\x89PNG\r\n\x1a\n"
    data_uri = encode_media_input(raw_png, kind="image", content_type="image/png")
    assert data_uri == f"data:image/png;base64,{base64.b64encode(raw_png).decode('ascii')}"

    assert (
        encode_media_input("data:image/jpg;base64,AAAA", kind="image")
        == "data:image/jpeg;base64,AAAA"
    )
    assert encode_media_input(
        {"content_type": "audio/mp3", "base64": " BBBB "}, kind="audio"
    ) == {"content_type": "audio/mpeg", "base64": "BBBB"}

    with pytest.raises(LiquidDecisionValidationError, match="Remote URLs"):
        encode_media_input("https://example.com/photo.png", kind="image")

    with pytest.raises(LiquidDecisionValidationError, match="Remote URLs"):
        build_systemone_request(
            questions={"q": {"type": "noul"}},
            state=[{"type": "image_url", "image_url": {"url": "https://example.com/photo.png"}}],
        )

    ok_state_payload, _ = build_systemone_request(
        questions={"q": {"type": "noul"}},
        state=[{"type": "image_url", "image_url": {"url": "data:image/jpg;base64,AAAA"}}],
    )
    assert ok_state_payload["state"][0]["image_url"]["url"] == "data:image/jpeg;base64,AAAA"

    with pytest.raises(LiquidDecisionValidationError, match="Unsupported image MIME"):
        encode_media_input("data:image/gif;base64,AAAA", kind="image")

    with pytest.raises(LiquidDecisionValidationError, match="Unsupported audio MIME"):
        encode_media_input("data:audio/aac;base64,AAAA", kind="audio")


def test_build_systemone_request_all_9_question_types():
    payload, payload_bytes = build_systemone_request(
        model="d1.2",
        state="Invoice #42 for 1234.50 EUR issued on 2026-11-01.",
        images=["data:image/png;base64,AAAA"],
        audio=["data:audio/wav;base64,AAAA"],
        questions={
            "q_noul": {"type": "noul", "instructions": "Is this an invoice?"},
            "q_choice": {
                "type": "choice",
                "instructions": "Category",
                "criteria": {"billing": "Invoice or receipt", "other": "Anything else"},
            },
            "q_multi": {
                "type": "choice",
                "multiple": True,
                "criteria": {"eur": "Mentions EUR", "usd": "Mentions USD"},
            },
            "q_score": {"type": "score", "criteria": ["Low", "Medium", "High"]},
            "q_text": {"type": "text", "instructions": "Extract invoice ID"},
            "q_num_exact": {"type": "number", "instructions": "Invoice total", "unit": "EUR"},
            "q_num_range": {
                "type": "number",
                "instructions": "Confidence rating",
                "range": (0.0, 100.0),
                "step": 10.0,
            },
            "q_date": {"type": "date", "instructions": "Issue date"},
            "q_spans": {"type": "spans", "instructions": "Currency tokens", "max": 8},
            "q_box": {"type": "box", "instructions": "Locate total"},
            "q_boxes": {"type": "boxes", "instructions": "Locate line items", "max": 4},
        },
    )

    assert payload["model"] == "d1.2"
    assert len(payload["questions"]) == 11
    assert payload_bytes > 0


def test_preflight_hard_blocks():
    # > 8 images
    with pytest.raises(LiquidDecisionLimitError, match="Too many images"):
        build_systemone_request(
            questions={"q": {"type": "noul"}},
            images=["data:image/png;base64,AA"] * (MAX_IMAGES_PER_REQUEST + 1),
        )

    # box/boxes requires exactly 1 image
    with pytest.raises(LiquidDecisionLimitError, match="exactly 1 image"):
        build_systemone_request(
            questions={"q": {"type": "box", "instructions": "find cat"}},
            images=[],
        )
    with pytest.raises(LiquidDecisionLimitError, match="exactly 1 image"):
        build_systemone_request(
            questions={"q": {"type": "boxes", "instructions": "find cats"}},
            images=["data:image/png;base64,AA", "data:image/png;base64,BB"],
        )

    # > 10,000 image patches
    with pytest.raises(LiquidDecisionLimitError, match="patches"):
        build_systemone_request(
            questions={"q": {"type": "noul"}},
            images=["data:image/png;base64,AA"],
            image_specs=[MediaSpec(width=4096, height=4096)],
        )

    # > 8 audio clips
    with pytest.raises(LiquidDecisionLimitError, match="Too many audio clips"):
        build_systemone_request(
            questions={"q": {"type": "noul"}},
            audio=["data:audio/wav;base64,AA"] * (MAX_AUDIO_CLIPS_PER_REQUEST + 1),
        )

    # > 300s audio
    with pytest.raises(LiquidDecisionLimitError, match="audio duration"):
        build_systemone_request(
            questions={"q": {"type": "noul"}},
            audio=["data:audio/wav;base64,AA", "data:audio/wav;base64,BB"],
            audio_specs=[
                MediaSpec(duration_seconds=200.0),
                MediaSpec(duration_seconds=MAX_AUDIO_SECONDS_TOTAL - 199.0),
            ],
        )

    # > 128 questions
    with pytest.raises(LiquidDecisionLimitError, match="128"):
        build_systemone_request(
            questions={f"q{i}": {"type": "noul"} for i in range(MAX_QUESTIONS_PER_REQUEST + 1)},
            state="hello",
        )

    # > 4.5 MB JSON body
    huge_b64 = "A" * (MAX_REQUEST_BODY_BYTES + 100)
    with pytest.raises(LiquidDecisionLimitError, match=r"4\.5 MB"):
        build_systemone_request(
            questions={"q": {"type": "noul"}},
            images=[f"data:image/png;base64,{huge_b64}"],
        )


def test_estimate_decision_input_pricing_and_warnings():
    payload, payload_bytes = build_systemone_request(
        model="d1.2-ultra",
        state="hello world",
        images=["data:image/png;base64,AA"] * 4,
        audio=["data:audio/wav;base64,AA"],
        image_specs=[MediaSpec(width=1024, height=1024)] * 4,
        audio_specs=[MediaSpec(duration_seconds=150.0)],
        questions={"q": {"type": "noul"}},
    )
    est = estimate_decision_input(
        payload=payload,
        payload_bytes=payload_bytes,
        image_specs=[MediaSpec(width=1024, height=1024)] * 4,
        audio_specs=[MediaSpec(duration_seconds=150.0)],
    )
    # 1024x1024 -> 32*32 = 1024 patches -> ceil(1024 * 1.5) = 1536 per image -> 6144
    assert est.estimated_image_tokens == 6144
    assert est.estimated_audio_tokens == 1500
    assert est.is_large_input is True
    assert est.estimated_cost_usd > 0
    assert any("Multiple images" in w for w in est.warnings)
    assert any("Long audio" in w for w in est.warnings)


@pytest.mark.asyncio
async def test_client_decide_all_9_answer_types_mocked_endpoint():
    captured: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["auth"] = request.headers.get("authorization")
        captured["body"] = json.loads(request.content.decode("utf-8"))
        return httpx.Response(
            200,
            json={
                "model": "d1.2",
                "answers": {
                    "q_noul": {"type": "noul", "noul": 0.91},
                    "q_choice": {
                        "type": "choice",
                        "choice": "billing",
                        "probabilities": {"billing": 0.9, "other": 0.1},
                        "confidence": 0.9,
                    },
                    "q_score": {
                        "type": "score",
                        "score": 1.8,
                        "confidence": 0.85,
                        "probabilities": {"0": 0.1, "1": 0.2, "2": 0.7},
                        "legend": {"0": "Low", "1": "Med", "2": "High"},
                    },
                    "q_text": {
                        "type": "text",
                        "text": "#42",
                        "span": [8, 11],
                        "found": 0.98,
                        "path": "/invoice/id",
                    },
                    "q_number": {
                        "type": "number",
                        "number": 1234.5,
                        "unit": "EUR",
                        "text": "1234.50 EUR",
                        "span": [16, 27],
                        "found": 0.97,
                    },
                    "q_date": {
                        "type": "date",
                        "date": "2026-11-01",
                        "text": "2026-11-01",
                        "span": [38, 48],
                        "found": 0.99,
                    },
                    "q_spans": {
                        "type": "spans",
                        "spans": [{"text": "EUR", "span": [24, 27], "found": 0.95}],
                        "count": 1,
                        "at_least": False,
                        "presence": [0.95, 0.01],
                    },
                    "q_box": {
                        "type": "box",
                        "box": {"top": 0.1, "bottom": 0.2, "left": 0.3, "right": 0.5},
                        "found": 0.94,
                        "confidence": 0.88,
                    },
                    "q_boxes": {
                        "type": "boxes",
                        "boxes": [
                            {
                                "box": {"top": 0.1, "bottom": 0.2, "left": 0.3, "right": 0.5},
                                "found": 0.92,
                                "confidence": 0.86,
                            }
                        ],
                        "count": 1,
                        "at_least": False,
                        "presence": [0.92, 0.02],
                    },
                },
                "usage": {"input_tokens": 512, "output_tokens": 0, "cost": 0.00001024},
            },
        )

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as http_client:
        client = LiquidDecisionsClient(
            api_key="liquid_test_key",
            base_url="https://api.liquid.ai/decisions",
            http_client=http_client,
        )
        res = await client.decide(
            state="Invoice #42 for 1234.50 EUR issued on 2026-11-01.",
            images=["data:image/png;base64,AAAA"],
            questions={
                "q_noul": {"type": "noul", "instructions": "Invoice?"},
                "q_choice": {"type": "choice", "criteria": {"billing": "yes", "other": "no"}},
                "q_score": {"type": "score", "criteria": ["Low", "Med", "High"]},
                "q_text": {"type": "text", "instructions": "ID"},
                "q_number": {"type": "number", "instructions": "Total"},
                "q_date": {"type": "date", "instructions": "Date"},
                "q_spans": {"type": "spans", "instructions": "Currencies"},
                "q_box": {"type": "box", "instructions": "Total"},
                "q_boxes": {"type": "boxes", "instructions": "Rows"},
            },
        )

    assert captured["url"] == "https://api.liquid.ai/decisions/v1/systemone"
    assert captured["auth"] == "Bearer liquid_test_key"
    assert isinstance(res.answers["q_noul"], NoulAnswer)
    assert isinstance(res.answers["q_choice"], ChoiceAnswer)
    assert isinstance(res.answers["q_score"], ScoreAnswer)
    assert isinstance(res.answers["q_text"], TextAnswer)
    assert isinstance(res.answers["q_number"], NumberAnswer)
    assert isinstance(res.answers["q_date"], DateAnswer)
    assert isinstance(res.answers["q_spans"], SpansAnswer)
    assert isinstance(res.answers["q_box"], BoxAnswer)
    assert isinstance(res.answers["q_boxes"], BoxesAnswer)
    assert res.usage.input_tokens == 512
    assert res.usage.output_tokens == 0


@pytest.mark.asyncio
async def test_client_retry_backoff_and_error_mapping():
    attempts = 0
    sleeps: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)

    async def handler_retry(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(
                429,
                headers={"Retry-After": "1.5"},
                json={"error": {"message": "Slow down", "type": "rate_limit_error", "code": "rate_limit_exceeded"}},
            )
        if attempts == 2:
            return httpx.Response(
                503,
                json={"error": {"message": "Overloaded", "type": "service_unavailable_error", "code": "server_is_overloaded"}},
            )
        return httpx.Response(
            200,
            json={
                "model": "d1.2",
                "answers": {"q": {"type": "noul", "noul": 0.5}},
                "usage": {"input_tokens": 10, "output_tokens": 0},
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler_retry)) as http_client:
        client = LiquidDecisionsClient(
            api_key="liquid_test_key",
            http_client=http_client,
            sleep_fn=fake_sleep,
            backoff_base_seconds=0.25,
            max_retries=3,
        )
        res = await client.decide(state="ok", questions={"q": {"type": "noul"}})

    assert attempts == 3
    assert sleeps == [1.5, 0.5]
    assert res.answers["q"].noul == 0.5  # type: ignore[union-attr]

    # Non-retryable error classes must not retry
    error_cases = [
        (401, "authentication_error", LiquidDecisionAuthError),
        (402, "insufficient_quota", LiquidDecisionQuotaError),
        (413, "invalid_request_error", LiquidDecisionPayloadTooLargeError),
        (422, "invalid_request_error", LiquidDecisionValidationErrorAdapter),
    ]
    for status, err_type, exc_cls in error_cases:
        calls = 0

        async def err_handler(request: httpx.Request, s=status, et=err_type) -> httpx.Response:
            nonlocal calls
            calls += 1
            return httpx.Response(
                s,
                json={"error": {"message": f"err {s}", "type": et, "param": "questions", "code": et}},
            )

        async with httpx.AsyncClient(transport=httpx.MockTransport(err_handler)) as http_client:
            client = LiquidDecisionsClient(
                api_key="liquid_test_key",
                http_client=http_client,
                sleep_fn=fake_sleep,
                max_retries=3,
            )
            with pytest.raises(exc_cls) as exc_info:
                await client.decide(state="ok", questions={"q": {"type": "noul"}})
            assert calls == 1
            assert exc_info.value.status_code == status
            if status == 422:
                assert isinstance(exc_info.value, LiquidDecisionValidationError)

    # Exhausted 429 retries raises LiquidDecisionRateLimitError; 503 raises LiquidDecisionServerError
    for status, exc_cls in [(429, LiquidDecisionRateLimitError), (503, LiquidDecisionServerError)]:
        async def always_fail(request: httpx.Request, s=status) -> httpx.Response:
            return httpx.Response(s, json={"error": {"message": "fail", "type": "err"}})

        async with httpx.AsyncClient(transport=httpx.MockTransport(always_fail)) as http_client:
            client = LiquidDecisionsClient(
                api_key="liquid_test_key",
                http_client=http_client,
                sleep_fn=fake_sleep,
                backoff_base_seconds=0.01,
                max_retries=1,
            )
            with pytest.raises(exc_cls):
                await client.decide(state="ok", questions={"q": {"type": "noul"}})


@pytest.mark.asyncio
async def test_client_missing_api_key_and_list_models(monkeypatch):
    monkeypatch.delenv(env_keys.LIQUID_API_KEY, raising=False)

    async def ok_models(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "https://api.liquid.ai/decisions/v1/models"
        return httpx.Response(
            200,
            json={
                "models": [
                    {
                        "name": "d1.2",
                        "description": "Liquid Decision 1.2",
                        "input_modalities": ["text", "image", "audio"],
                    }
                ]
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(ok_models)) as http_client:
        no_key_client = LiquidDecisionsClient(http_client=http_client)
        with pytest.raises(LiquidDecisionAuthError, match="LIQUID_API_KEY"):
            await no_key_client.decide(state="ok", questions={"q": {"type": "noul"}})

        monkeypatch.setenv(env_keys.LIQUID_API_KEY, "liquid_env_key")
        models = await no_key_client.list_models()
        assert len(models) == 1
        assert models[0].name == "d1.2"
        assert "audio" in models[0].input_modalities
