"""LangChain agent tool for structured decisions via Liquid d1."""

from __future__ import annotations

import asyncio
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Any, Optional, Union

from langchain_core.tools import StructuredTool
from pydantic import BaseModel, Field

from tools.pending_tasks import (
    ACTIVE_SSE_CONVERSATION_ID,
    LAST_TOOL_START_TOKENS,
    wait_for_client_event,
)
from utils.liquid_decisions import (
    LiquidDecisionError,
    LiquidDecisionsClient,
    MediaSpec,
    build_systemone_request,
    estimate_decision_input,
)


class LiquidDecisionArgs(BaseModel):
    """Input schema for the `liquid_decision` agent tool."""

    questions: Union[dict[str, Any], str] = Field(
        ...,
        description=(
            "Map of question IDs to d1 question schemas "
            "(noul, choice, score, text, number, date, spans, box, boxes)."
        ),
    )
    state: Any = Field(
        default=None,
        description="Input text, JSON string, or multimodal content array to evaluate.",
    )
    model: str = Field(
        default="d1.2",
        description="Decision model ID (e.g. 'd1.2' or 'd1.2-ultra').",
    )
    images: Optional[Union[list[Any], str]] = Field(
        default=None,
        description="Optional list of base64 data URIs or {content_type, base64} images (max 8).",
    )
    audio: Optional[Union[list[Any], str]] = Field(
        default=None,
        description="Optional list of base64 data URIs or {content_type, base64} audio clips (max 8, <=300s).",
    )
    image_specs: Optional[Union[list[dict[str, Any]], str]] = Field(
        default=None,
        description="Optional image metadata specs ({width, height}).",
    )
    audio_specs: Optional[Union[list[dict[str, Any]], str]] = Field(
        default=None,
        description="Optional audio metadata specs ({duration_seconds}).",
    )
    decision_consent: bool = Field(
        default=False,
        description=(
            "Explicit per-call consent flag. Must be True for non-interactive invocations "
            "or obtained interactively from the client in server SSE mode."
        ),
    )
    conversation_id: Optional[str] = Field(
        default=None,
        description="Active conversation UUID when running inside server SSE chat.",
    )


def _safe_tool_json(payload: dict[str, Any]) -> str:
    """Serialize JSON with `<`/`>` escaped so SSE `<call:liquid_decision>` tags cannot break."""
    return json.dumps(payload).replace("<", "\\u003c").replace(">", "\\u003e")


def _summarize_state(state: Any) -> Optional[str]:
    if state is None:
        return None
    if isinstance(state, str):
        normalized = " ".join(state.split())
        return f"{normalized[:157]}..." if len(normalized) > 160 else normalized
    if isinstance(state, list):
        return f"Multimodal input ({len(state)} parts)"
    serialized = json.dumps(state)
    return f"{serialized[:157]}..." if len(serialized) > 160 else serialized


def _parse_json_arg(value: Any, field_name: str) -> Any:
    if isinstance(value, str):
        stripped = value.strip()
        if not stripped:
            return None
        try:
            return json.loads(stripped)
        except json.JSONDecodeError as exc:
            raise LiquidDecisionError(f"Invalid JSON for {field_name}: {exc.msg}") from exc
    return value


def _coerce_media_specs(raw: Any, kind: str) -> Optional[list[MediaSpec]]:
    parsed = _parse_json_arg(raw, f"{kind}_specs")
    if parsed is None:
        return None
    if not isinstance(parsed, list):
        raise LiquidDecisionError(f"{kind}_specs must be a list")
    specs: list[MediaSpec] = []
    for item in parsed:
        if isinstance(item, MediaSpec):
            specs.append(item)
        elif isinstance(item, dict):
            normalized = dict(item)
            if "durationSeconds" in normalized and "duration_seconds" not in normalized:
                normalized["duration_seconds"] = normalized.pop("durationSeconds")
            specs.append(MediaSpec(**normalized))
        else:
            raise LiquidDecisionError(f"Each entry in {kind}_specs must be an object")
    return specs


async def _liquid_decision_async(
    questions: Union[dict[str, Any], str],
    state: Any = None,
    model: str = "d1.2",
    images: Optional[Union[list[Any], str]] = None,
    audio: Optional[Union[list[Any], str]] = None,
    image_specs: Optional[Union[list[dict[str, Any]], str]] = None,
    audio_specs: Optional[Union[list[dict[str, Any]], str]] = None,
    decision_consent: bool = False,
    conversation_id: Optional[str] = None,
) -> str:
    """Evaluate structured decisions/extractions/grounding using Liquid d1 models."""
    try:
        parsed_questions = _parse_json_arg(questions, "questions")
        if not isinstance(parsed_questions, dict) or not parsed_questions:
            return _safe_tool_json(
                {
                    "ok": False,
                    "error": "questions must be a non-empty object mapping question IDs to schemas.",
                    "error_type": "validation",
                }
            )

        parsed_images = _parse_json_arg(images, "images")
        parsed_audio = _parse_json_arg(audio, "audio")
        parsed_image_specs = _coerce_media_specs(image_specs, "image")
        parsed_audio_specs = _coerce_media_specs(audio_specs, "audio")

        parsed_state = state
        if isinstance(state, str):
            stripped_state = state.strip()
            if stripped_state.startswith("[") or stripped_state.startswith("{"):
                try:
                    parsed_state = json.loads(stripped_state)
                except json.JSONDecodeError:
                    parsed_state = state

        payload, payload_bytes = build_systemone_request(
            questions=parsed_questions,
            state=parsed_state,
            model=model or "d1.2",
            images=parsed_images,
            audio=parsed_audio,
            image_specs=parsed_image_specs,
            audio_specs=parsed_audio_specs,
        )
        estimate = estimate_decision_input(
            payload=payload,
            payload_bytes=payload_bytes,
            image_specs=parsed_image_specs,
            audio_specs=parsed_audio_specs,
        )

        if not decision_consent:
            sse_conv_id = ACTIVE_SSE_CONVERSATION_ID.get()
            effective_conv_id = conversation_id or sse_conv_id
            task_token: Optional[str] = None
            if effective_conv_id:
                task_token = LAST_TOOL_START_TOKENS.pop(effective_conv_id, None)
                if task_token is None and sse_conv_id == effective_conv_id:
                    for _ in range(5):
                        await asyncio.sleep(0.01)
                        task_token = LAST_TOOL_START_TOKENS.pop(effective_conv_id, None)
                        if task_token is not None:
                            break
            if effective_conv_id and (task_token is not None or sse_conv_id == effective_conv_id):
                consent_meta = _safe_tool_json(
                    {
                        "model": payload["model"],
                        "mode": "cloud",
                        "estimate": {
                            "estimatedTotalTokens": estimate.estimated_total_tokens,
                            "estimatedCostUsd": estimate.estimated_cost_usd,
                            "isLargeInput": estimate.is_large_input,
                            "warnings": estimate.warnings,
                        },
                        "questionCount": len(payload["questions"]),
                        "questionTypes": sorted(
                            {q.get("type", "noul") for q in payload["questions"].values()}
                        ),
                    }
                )
                status, result = await wait_for_client_event(
                    conversation_id=effective_conv_id,
                    action="liquid_decision_consent",
                    target=payload["model"],
                    value=consent_meta,
                    task_token=task_token,
                    timeout=60.0,
                    timeout_message="Timed out waiting for decision consent from client.",
                )
                if status != "success":
                    return _safe_tool_json(
                        {
                            "ok": False,
                            "blockedByConsent": True,
                            "error": result or "Per-call decision consent declined by user.",
                            "error_type": "ConsentRequiredError",
                        }
                    )
            else:
                return _safe_tool_json(
                    {
                        "ok": False,
                        "blockedByConsent": True,
                        "error": "Per-call decision consent is required before sending data to Liquid Decisions.",
                        "error_type": "ConsentRequiredError",
                    }
                )

        async with LiquidDecisionsClient() as client:
            response = await client.decide(
                questions=parsed_questions,
                state=parsed_state,
                model=payload["model"],
                images=parsed_images,
                audio=parsed_audio,
                image_specs=parsed_image_specs,
                audio_specs=parsed_audio_specs,
            )

        return _safe_tool_json(
            {
                "ok": True,
                "version": 1,
                "mode": "cloud",
                "model": response.model or payload["model"],
                "estimate": {
                    "model": estimate.model,
                    "estimatedTextTokens": estimate.estimated_text_tokens,
                    "estimatedImageTokens": estimate.estimated_image_tokens,
                    "estimatedAudioTokens": estimate.estimated_audio_tokens,
                    "estimatedTotalTokens": estimate.estimated_total_tokens,
                    "estimatedCostUsd": estimate.estimated_cost_usd,
                    "payloadBytes": estimate.payload_bytes,
                    "isLargeInput": estimate.is_large_input,
                    "warnings": estimate.warnings,
                },
                "questions": payload["questions"],
                "stateSummary": _summarize_state(parsed_state),
                "response": response.model_dump(mode="json", exclude_none=True),
                "executedAt": datetime.now(timezone.utc).isoformat(),
            }
        )
    except (LiquidDecisionError, ValueError, TypeError) as exc:
        return _safe_tool_json(
            {
                "ok": False,
                "error": str(exc),
                "error_type": type(exc).__name__,
            }
        )


def _liquid_decision_sync(
    questions: Union[dict[str, Any], str],
    state: Any = None,
    model: str = "d1.2",
    images: Optional[Union[list[Any], str]] = None,
    audio: Optional[Union[list[Any], str]] = None,
    image_specs: Optional[Union[list[dict[str, Any]], str]] = None,
    audio_specs: Optional[Union[list[dict[str, Any]], str]] = None,
    decision_consent: bool = False,
    conversation_id: Optional[str] = None,
) -> str:
    """Synchronous wrapper for `/api/tools/invoke` threadpool execution."""
    coro = _liquid_decision_async(
        questions=questions,
        state=state,
        model=model,
        images=images,
        audio=audio,
        image_specs=image_specs,
        audio_specs=audio_specs,
        decision_consent=decision_consent,
        conversation_id=conversation_id,
    )
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(coro)
    with ThreadPoolExecutor(max_workers=1) as pool:
        return pool.submit(asyncio.run, coro).result()


liquid_decision = StructuredTool.from_function(
    func=_liquid_decision_sync,
    coroutine=_liquid_decision_async,
    name="liquid_decision",
    description=(
        "Evaluate structured decisions, classification, scoring, extraction, or "
        "grounding using Liquid d1 models. Supports all 9 question types "
        "(noul, choice, score, text, number, date, spans, box, boxes) over text, "
        "images, or audio inputs."
    ),
    args_schema=LiquidDecisionArgs,
)
