"""LangChain agent tool for structured decisions via Liquid d1."""

from __future__ import annotations

import asyncio
import contextvars
import json
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Iterator, Optional, Union

from langchain_core.callbacks import (
    AsyncCallbackManagerForToolRun,
    CallbackManagerForToolRun,
)
from langchain_core.tools import BaseTool
from pydantic import BaseModel, Field

from tools.pending_tasks import (
    ACTIVE_SSE_CONVERSATION_ID,
    EXPLICIT_DECISION_CONSENT,
    wait_for_client_event,
)
from utils.liquid_decisions import (
    LiquidDecisionError,
    LiquidDecisionsClient,
    MediaSpec,
    build_systemone_request,
    estimate_decision_input,
)


@contextmanager
def grant_decision_consent(granted: bool = True) -> Iterator[None]:
    """Explicitly grant or revoke per-call decision consent outside SSE graph mode."""
    token = EXPLICIT_DECISION_CONSENT.set(bool(granted))
    try:
        yield
    finally:
        EXPLICIT_DECISION_CONSENT.reset(token)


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


def sanitize_liquid_decision_call_input(
    tool_input: dict[str, Any], max_state_chars: int = 512
) -> dict[str, Any]:
    """Strip large media payloads and forgeable fields before emitting `<call:liquid_decision>` SSE tags."""
    sanitized: dict[str, Any] = {}
    for key, value in (tool_input or {}).items():
        if key in ("decision_consent", "conversation_id", "_consentEstimate"):
            continue
        if key == "images":
            parsed_imgs = value
            if isinstance(value, str):
                try:
                    parsed_imgs = json.loads(value)
                except json.JSONDecodeError:
                    parsed_imgs = None
            sanitized[key] = (
                f"[{len(parsed_imgs)} image(s) redacted]"
                if isinstance(parsed_imgs, list)
                else "[images redacted]"
            )
            continue
        if key == "audio":
            parsed_aud = value
            if isinstance(value, str):
                try:
                    parsed_aud = json.loads(value)
                except json.JSONDecodeError:
                    parsed_aud = None
            sanitized[key] = (
                f"[{len(parsed_aud)} audio clip(s) redacted]"
                if isinstance(parsed_aud, list)
                else "[audio redacted]"
            )
            continue
        if key == "state":
            if isinstance(value, str):
                sanitized[key] = (
                    f"{value[:max_state_chars]}...[truncated]"
                    if len(value) > max_state_chars
                    else value
                )
            elif isinstance(value, list):
                redacted_parts: list[Any] = []
                for part in value:
                    if isinstance(part, dict):
                        p = dict(part)
                        if p.get("type") == "image_url" and isinstance(p.get("image_url"), dict):
                            url = str(p["image_url"].get("url") or "")
                            p["image_url"] = {
                                "url": (
                                    "[image_url redacted]"
                                    if url.startswith("data:") or len(url) > 256
                                    else url
                                )
                            }
                        elif p.get("type") == "input_audio":
                            p["input_audio"] = "[audio redacted]"
                        elif p.get("type") == "text" and isinstance(p.get("text"), str):
                            if len(p["text"]) > max_state_chars:
                                p["text"] = f"{p['text'][:max_state_chars]}...[truncated]"
                        redacted_parts.append(p)
                    else:
                        redacted_parts.append(part)
                sanitized[key] = redacted_parts
            else:
                sanitized[key] = value
            continue
        sanitized[key] = value

    try:
        parsed_questions = _parse_json_arg(tool_input.get("questions"), "questions")
        if isinstance(parsed_questions, dict) and parsed_questions:
            raw_state = tool_input.get("state")
            parsed_state = raw_state
            if isinstance(raw_state, str):
                stripped = raw_state.strip()
                if stripped.startswith("[") or stripped.startswith("{"):
                    try:
                        parsed_state = json.loads(stripped)
                    except json.JSONDecodeError:
                        parsed_state = raw_state
            parsed_images = _parse_json_arg(tool_input.get("images"), "images")
            parsed_audio = _parse_json_arg(tool_input.get("audio"), "audio")
            parsed_image_specs = _coerce_media_specs(tool_input.get("image_specs"), "image")
            parsed_audio_specs = _coerce_media_specs(tool_input.get("audio_specs"), "audio")
            payload, payload_bytes = build_systemone_request(
                questions=parsed_questions,
                state=parsed_state,
                model=str(tool_input.get("model") or "d1.2"),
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
            sanitized["_consentEstimate"] = {
                "model": payload["model"],
                "mode": "cloud",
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
                "questionCount": len(payload["questions"]),
                "questionTypes": sorted(
                    {q.get("type", "noul") for q in payload["questions"].values()}
                ),
            }
    except (LiquidDecisionError, ValueError, TypeError):
        pass

    return sanitized


async def _liquid_decision_async(
    questions: Union[dict[str, Any], str],
    state: Any = None,
    model: str = "d1.2",
    images: Optional[Union[list[Any], str]] = None,
    audio: Optional[Union[list[Any], str]] = None,
    image_specs: Optional[Union[list[dict[str, Any]], str]] = None,
    audio_specs: Optional[Union[list[dict[str, Any]], str]] = None,
    run_id: Optional[str] = None,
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

        sse_conv_id = ACTIVE_SSE_CONVERSATION_ID.get()
        if sse_conv_id:
            # Server SSE mode always requires interactive per-call client consent bound to run_id.
            if not run_id:
                return _safe_tool_json(
                    {
                        "ok": False,
                        "blockedByConsent": True,
                        "error": "Missing run correlation ID for interactive decision consent.",
                        "error_type": "ConsentRequiredError",
                    }
                )
            task_token = f"ld_{run_id}"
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
                conversation_id=sse_conv_id,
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
        elif not EXPLICIT_DECISION_CONSENT.get():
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
    run_id: Optional[str] = None,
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
        run_id=run_id,
    )
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(coro)
    ctx = contextvars.copy_context()
    with ThreadPoolExecutor(max_workers=1) as pool:
        return pool.submit(ctx.run, asyncio.run, coro).result()


class LiquidDecisionTool(BaseTool):
    """LangChain BaseTool for `liquid_decision` using callback `run_id` for SSE consent correlation."""

    name: str = "liquid_decision"
    description: str = (
        "Evaluate structured decisions, classification, scoring, extraction, or "
        "grounding using Liquid d1 models. Supports all 9 question types "
        "(noul, choice, score, text, number, date, spans, box, boxes) over text, "
        "images, or audio inputs."
    )
    args_schema: type[BaseModel] = LiquidDecisionArgs

    def _run(
        self,
        questions: Union[dict[str, Any], str],
        state: Any = None,
        model: str = "d1.2",
        images: Optional[Union[list[Any], str]] = None,
        audio: Optional[Union[list[Any], str]] = None,
        image_specs: Optional[Union[list[dict[str, Any]], str]] = None,
        audio_specs: Optional[Union[list[dict[str, Any]], str]] = None,
        run_manager: Optional[CallbackManagerForToolRun] = None,
    ) -> str:
        run_id = str(run_manager.run_id) if run_manager and getattr(run_manager, "run_id", None) else None
        return _liquid_decision_sync(
            questions=questions,
            state=state,
            model=model,
            images=images,
            audio=audio,
            image_specs=image_specs,
            audio_specs=audio_specs,
            run_id=run_id,
        )

    async def _arun(
        self,
        questions: Union[dict[str, Any], str],
        state: Any = None,
        model: str = "d1.2",
        images: Optional[Union[list[Any], str]] = None,
        audio: Optional[Union[list[Any], str]] = None,
        image_specs: Optional[Union[list[dict[str, Any]], str]] = None,
        audio_specs: Optional[Union[list[dict[str, Any]], str]] = None,
        run_manager: Optional[AsyncCallbackManagerForToolRun] = None,
    ) -> str:
        run_id = str(run_manager.run_id) if run_manager and getattr(run_manager, "run_id", None) else None
        return await _liquid_decision_async(
            questions=questions,
            state=state,
            model=model,
            images=images,
            audio=audio,
            image_specs=image_specs,
            audio_specs=audio_specs,
            run_id=run_id,
        )


liquid_decision = LiquidDecisionTool()
