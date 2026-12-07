"""Async HTTP client for Liquid AI's Decisions API (`/decisions/v1/systemone`).

Supports all 9 question primitives (`noul`, `choice`, `score`, `text`, `number`,
`date`, `spans`, `box`, `boxes`), base64 image/audio encoding, pre-flight
hard-block validation of API limits, token/cost pre-estimation, retry/backoff
on transient errors (`429`/`502`/`503`/`504`), structured error mapping, and
typed response parsing.

Architecture boundary: lives in `backend/utils/` so both `backend/tools/` and
`backend/agent/` may import it without violating `docs/ARCHITECTURE_CONTRACT.md`.
"""

from __future__ import annotations

import asyncio
import base64
import json
import math
import time
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from typing import Annotated, Any, Literal, Optional, Union
from urllib.parse import urlparse

import httpx
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, ValidationError, model_validator

from utils import config, env_keys
from utils.logger import StructuredLogger

logger = StructuredLogger("liquid_decisions")

DEFAULT_LIQUID_DECISIONS_BASE_URL = "https://api.liquid.ai/decisions"
DECISION_MODELS = ("d1.2", "d1.2-ultra")

# Hard API limits (from Liquid AI d1.2 specification)
MAX_QUESTIONS_PER_REQUEST = 128
MAX_IMAGES_PER_REQUEST = 8
MAX_IMAGE_PATCHES = 10_000
MAX_IMAGE_ASPECT_RATIO = 100.0
MAX_AUDIO_CLIPS_PER_REQUEST = 8
MAX_AUDIO_SECONDS_TOTAL = 300.0
MAX_REQUEST_BODY_BYTES = 4_500_000
MAX_QUESTION_TEXT_BYTES = 250_000
MAX_TOKEN_BUDGET_PER_QUESTION = 65_536

# Large-input warning thresholds (soft warnings before dispatch)
LARGE_INPUT_WARNING_TOKENS = 16_000
LARGE_INPUT_WARNING_BODY_BYTES = 2_000_000
LARGE_INPUT_WARNING_IMAGES = 4
LARGE_INPUT_WARNING_AUDIO_SECONDS = 120.0

SUPPORTED_IMAGE_MIMES = frozenset({"image/jpeg", "image/png", "image/webp"})
SUPPORTED_AUDIO_MIMES = frozenset({"audio/wav", "audio/mpeg", "audio/flac", "audio/ogg"})

# Input-token pricing (USD per 1M input tokens; output_tokens == 0 is free)
MODEL_INPUT_PRICE_PER_MILLION: dict[str, float] = {
    "d1.2": 0.02,
    "d1.2-ultra": 0.042,
}

RETRYABLE_STATUS_CODES = frozenset({429, 502, 503, 504})


# ---------------------------------------------------------------------------
# Logging Observer (mirrors FallbackLoggingHandler pattern)
# ---------------------------------------------------------------------------


class DecisionLoggingHandler:
    """Structured lifecycle logger for Liquid Decision API invocations."""

    def on_decision_start(
        self,
        *,
        model: str,
        question_count: int,
        image_count: int = 0,
        audio_count: int = 0,
    ) -> None:
        logger.info(
            "Attempting Liquid decision invocation",
            model=model,
            question_count=question_count,
            image_count=image_count,
            audio_count=audio_count,
        )

    def on_decision_retry(
        self,
        *,
        model: str,
        attempt: int,
        status_code: int | None,
        delay_seconds: float,
        reason: str,
    ) -> None:
        logger.warning(
            "Liquid decision call retrying after transient failure",
            model=model,
            attempt=attempt,
            status_code=status_code,
            delay_seconds=round(delay_seconds, 3),
            reason=reason,
        )

    def on_decision_error(self, *, model: str, error: Exception) -> None:
        logger.warning(
            "Liquid decision invocation failed",
            model=model,
            error_type=type(error).__name__,
            error=str(error),
        )

    def on_decision_end(
        self,
        *,
        model: str,
        input_tokens: int,
        cost: float | None,
        duration_ms: float,
    ) -> None:
        logger.info(
            "Liquid decision invocation completed",
            model=model,
            input_tokens=input_tokens,
            cost=cost,
            duration_ms=round(duration_ms, 2),
        )


# ---------------------------------------------------------------------------
# Exceptions
# ---------------------------------------------------------------------------


class LiquidDecisionError(RuntimeError):
    """Base error for Liquid decision operations."""


class LiquidDecisionValidationError(LiquidDecisionError):
    """Raised when inputs fail schema or media encoding checks."""


class LiquidDecisionLimitError(LiquidDecisionValidationError):
    """Raised when inputs breach Liquid API hard limits (>8 images, >300s audio, >4.5MB)."""


class LiquidDecisionAPIError(LiquidDecisionError):
    """Structured error mapped from a non-2xx Liquid Decisions HTTP response."""

    def __init__(
        self,
        message: str,
        *,
        status_code: int,
        error_type: str | None = None,
        code: str | None = None,
        param: str | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.error_type = error_type
        self.code = code
        self.param = param


class LiquidDecisionAuthError(LiquidDecisionAPIError):
    """401 / 403 or missing LIQUID_API_KEY."""


class LiquidDecisionQuotaError(LiquidDecisionAPIError):
    """402 insufficient_quota."""


class LiquidDecisionValidationErrorAdapter(LiquidDecisionAPIError, LiquidDecisionValidationError):
    """400 / 404 / 422 API validation error (never retried)."""


class LiquidDecisionPayloadTooLargeError(LiquidDecisionAPIError):
    """413 request_too_large."""


class LiquidDecisionRateLimitError(LiquidDecisionAPIError):
    """429 rate_limit_exceeded."""


class LiquidDecisionServerError(LiquidDecisionAPIError):
    """5xx upstream / overload errors."""


# ---------------------------------------------------------------------------
# Request Question Schemas (all 9 question types)
# ---------------------------------------------------------------------------


class NoulQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["noul"] = "noul"
    instructions: Optional[Union[str, dict[str, Any], list[Any]]] = None
    criteria: Optional[dict[str, Optional[Union[str, dict[str, Any], list[Any]]]]] = None


class ChoiceQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["choice"] = "choice"
    instructions: Optional[Union[str, dict[str, Any], list[Any]]] = None
    criteria: dict[str, Optional[Union[str, dict[str, Any], list[Any]]]]
    multiple: Optional[bool] = None

    @model_validator(mode="after")
    def _validate_criteria(self) -> ChoiceQuestion:
        if not (2 <= len(self.criteria) <= 255):
            raise ValueError("choice criteria must have between 2 and 255 options")
        return self


class ScoreQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["score"] = "score"
    instructions: Optional[Union[str, dict[str, Any], list[Any]]] = None
    criteria: list[str]

    @model_validator(mode="after")
    def _validate_criteria(self) -> ScoreQuestion:
        if not (2 <= len(self.criteria) <= 10):
            raise ValueError("score criteria must have between 2 and 10 levels")
        return self


class TextQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["text"] = "text"
    instructions: str = Field(..., min_length=1)


class NumberQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["number"] = "number"
    instructions: str = Field(..., min_length=1)
    unit: Optional[str] = None
    range: Optional[tuple[float, float]] = None
    step: Optional[float] = None

    @model_validator(mode="after")
    def _validate_range(self) -> NumberQuestion:
        if self.range is not None:
            low, high = self.range
            if not (math.isfinite(low) and math.isfinite(high)) or low >= high:
                raise ValueError("number range [low, high] must satisfy low < high")
            if self.step is not None and (not math.isfinite(self.step) or self.step <= 0):
                raise ValueError("number step must be positive")
        elif self.step is not None:
            raise ValueError("number step requires range")
        return self


class DateQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["date"] = "date"
    instructions: str = Field(..., min_length=1)


class SpansQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["spans"] = "spans"
    instructions: str = Field(..., min_length=1)
    max: Optional[int] = Field(default=None, ge=1, le=64)


class BoxQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["box"] = "box"
    instructions: str = Field(..., min_length=1)


class BoxesQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["boxes"] = "boxes"
    instructions: str = Field(..., min_length=1)
    max: Optional[int] = Field(default=None, ge=1, le=64)


LiquidQuestion = Annotated[
    Union[
        NoulQuestion,
        ChoiceQuestion,
        ScoreQuestion,
        TextQuestion,
        NumberQuestion,
        DateQuestion,
        SpansQuestion,
        BoxQuestion,
        BoxesQuestion,
    ],
    Field(discriminator="type"),
]

_QUESTION_ADAPTER: TypeAdapter[LiquidQuestion] = TypeAdapter(LiquidQuestion)


# ---------------------------------------------------------------------------
# Response Answer Schemas (all 9 question types)
# ---------------------------------------------------------------------------


class BoundingBox(BaseModel):
    model_config = ConfigDict(extra="ignore")

    top: float
    bottom: float
    left: float
    right: float


class SpanItem(BaseModel):
    model_config = ConfigDict(extra="ignore")

    text: str
    span: tuple[int, int]
    found: float


class BoxItem(BaseModel):
    model_config = ConfigDict(extra="ignore")

    box: BoundingBox
    found: float
    confidence: float


class NoulAnswer(BaseModel):
    model_config = ConfigDict(extra="ignore")

    type: Literal["noul"]
    noul: float


class ChoiceAnswer(BaseModel):
    model_config = ConfigDict(extra="ignore")

    type: Literal["choice"]
    choice: Optional[str] = None
    choices: Optional[list[str]] = None
    probabilities: dict[str, float]
    confidence: Optional[float] = None


class ScoreAnswer(BaseModel):
    model_config = ConfigDict(extra="ignore")

    type: Literal["score"]
    score: float
    confidence: float
    probabilities: dict[str, float]
    legend: dict[str, str] = Field(default_factory=dict)


class TextAnswer(BaseModel):
    model_config = ConfigDict(extra="ignore")

    type: Literal["text"]
    text: Optional[str] = None
    span: Optional[tuple[int, int]] = None
    found: float
    path: Optional[str] = None


class NumberAnswer(BaseModel):
    model_config = ConfigDict(extra="ignore")

    type: Literal["number"]
    number: Optional[float] = None
    unit: Optional[str] = None
    text: Optional[str] = None
    span: Optional[tuple[int, int]] = None
    found: Optional[float] = None
    interval: Optional[tuple[float, float]] = None
    path: Optional[str] = None


class DateAnswer(BaseModel):
    model_config = ConfigDict(extra="ignore")

    type: Literal["date"]
    date: Optional[str] = None
    text: Optional[str] = None
    span: Optional[tuple[int, int]] = None
    found: float
    path: Optional[str] = None


class SpansAnswer(BaseModel):
    model_config = ConfigDict(extra="ignore")

    type: Literal["spans"]
    spans: list[SpanItem] = Field(default_factory=list)
    count: int
    at_least: bool
    presence: list[float] = Field(default_factory=list)


class BoxAnswer(BaseModel):
    model_config = ConfigDict(extra="ignore")

    type: Literal["box"]
    box: Optional[BoundingBox] = None
    found: float
    confidence: float


class BoxesAnswer(BaseModel):
    model_config = ConfigDict(extra="ignore")

    type: Literal["boxes"]
    boxes: list[BoxItem] = Field(default_factory=list)
    count: int
    at_least: bool
    presence: list[float] = Field(default_factory=list)


LiquidAnswer = Annotated[
    Union[
        NoulAnswer,
        ChoiceAnswer,
        ScoreAnswer,
        TextAnswer,
        NumberAnswer,
        DateAnswer,
        SpansAnswer,
        BoxAnswer,
        BoxesAnswer,
    ],
    Field(discriminator="type"),
]

_ANSWER_ADAPTER: TypeAdapter[LiquidAnswer] = TypeAdapter(LiquidAnswer)


class DecisionUsage(BaseModel):
    model_config = ConfigDict(extra="ignore")

    input_tokens: int = 0
    output_tokens: int = 0
    cost: Optional[float] = None


class LiquidDecisionResponse(BaseModel):
    model_config = ConfigDict(extra="ignore")

    model: str
    answers: dict[str, Union[LiquidAnswer, dict[str, Any]]]
    usage: DecisionUsage = Field(default_factory=DecisionUsage)


class LiquidDecisionModelInfo(BaseModel):
    model_config = ConfigDict(extra="ignore")

    name: str
    description: str = ""
    release_date: Optional[str] = None
    input_modalities: list[str] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Media Encoding & Cost Estimation Helpers
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class MediaSpec:
    """Optional metadata accompanying a media item for pre-flight validation/estimation."""

    width: Optional[int] = None
    height: Optional[int] = None
    duration_seconds: Optional[float] = None


@dataclass(frozen=True)
class DecisionCostEstimate:
    """Pre-flight input-token and cost estimate for consent/warning gates."""

    model: str
    estimated_text_tokens: int
    estimated_image_tokens: int
    estimated_audio_tokens: int
    estimated_total_tokens: int
    estimated_cost_usd: float
    payload_bytes: int
    is_large_input: bool
    warnings: list[str] = field(default_factory=list)


def resolve_decisions_base_url(configured_base_url: str | None = None) -> str:
    """Derive the Liquid Decisions API base URL without colliding with OpenAI chat `/v1`."""
    raw = (configured_base_url or "").strip().rstrip("/")
    if not raw:
        env_url = config.get(env_keys.LIQUID_BASE_URL, "").strip().rstrip("/")
        raw = env_url
    if not raw:
        return DEFAULT_LIQUID_DECISIONS_BASE_URL

    parsed = urlparse(raw)
    if not parsed.scheme or not parsed.netloc:
        return DEFAULT_LIQUID_DECISIONS_BASE_URL

    path = parsed.path.rstrip("/")
    if path.endswith("/decisions"):
        return f"{parsed.scheme}://{parsed.netloc}{path}"
    if path in ("", "/v1", "/openai/v1", "/openai"):
        return f"{parsed.scheme}://{parsed.netloc}/decisions"
    return f"{parsed.scheme}://{parsed.netloc}{path}"


def _normalize_mime(mime: str, *, kind: Literal["image", "audio"]) -> str:
    cleaned = mime.strip().lower().split(";", 1)[0]
    if kind == "image":
        if cleaned == "image/jpg":
            cleaned = "image/jpeg"
        if cleaned not in SUPPORTED_IMAGE_MIMES:
            raise LiquidDecisionValidationError(
                f"Unsupported image MIME type {mime!r}; expected one of {sorted(SUPPORTED_IMAGE_MIMES)}"
            )
        return cleaned

    if cleaned == "audio/mp3":
        cleaned = "audio/mpeg"
    if cleaned not in SUPPORTED_AUDIO_MIMES:
        raise LiquidDecisionValidationError(
            f"Unsupported audio MIME type {mime!r}; expected one of {sorted(SUPPORTED_AUDIO_MIMES)}"
        )
    return cleaned


def encode_media_input(
    item: Union[str, bytes, bytearray, dict[str, str]],
    *,
    kind: Literal["image", "audio"],
    content_type: str | None = None,
) -> Union[str, dict[str, str]]:
    """Encode an image or audio input into a validated Liquid API data URI or structured dict.

    Rejects remote HTTP/HTTPS URLs because `/decisions/v1/systemone` requires inline base64.
    """
    if isinstance(item, dict):
        ct = item.get("content_type") or content_type
        b64 = item.get("base64", "")
        if not ct or not b64:
            raise LiquidDecisionValidationError(
                f"Structured {kind} object requires non-empty 'content_type' and 'base64'"
            )
        normalized = _normalize_mime(ct, kind=kind)
        return {"content_type": normalized, "base64": b64.strip()}

    if isinstance(item, (bytes, bytearray)):
        if not content_type:
            raise LiquidDecisionValidationError(
                f"content_type is required when encoding raw {kind} bytes"
            )
        normalized = _normalize_mime(content_type, kind=kind)
        encoded = base64.b64encode(bytes(item)).decode("ascii")
        return f"data:{normalized};base64,{encoded}"

    if isinstance(item, str):
        stripped = item.strip()
        if not stripped:
            raise LiquidDecisionValidationError(f"Empty {kind} input")
        if stripped.startswith(("http://", "https://")):
            raise LiquidDecisionValidationError(
                f"Remote URLs are not supported by Liquid Decisions API ({kind}); encode as base64 data URI"
            )
        if stripped.startswith("data:"):
            header, sep, payload = stripped.partition(",")
            if not sep or ";base64" not in header.lower() or not payload:
                raise LiquidDecisionValidationError(f"Malformed base64 data URI for {kind}")
            mime_part = header[5:].split(";", 1)[0]
            normalized = _normalize_mime(mime_part, kind=kind)
            return f"data:{normalized};base64,{payload}"
        if content_type:
            normalized = _normalize_mime(content_type, kind=kind)
            return f"data:{normalized};base64,{stripped}"
        raise LiquidDecisionValidationError(
            f"String {kind} input must be a 'data:<mime>;base64,...' URI or supply content_type"
        )

    raise LiquidDecisionValidationError(f"Unsupported {kind} input type: {type(item).__name__}")


def _validate_question_dict(questions: dict[str, Any]) -> dict[str, dict[str, Any]]:
    if not isinstance(questions, dict) or not (1 <= len(questions) <= MAX_QUESTIONS_PER_REQUEST):
        raise LiquidDecisionLimitError(
            f"questions must be a dict with 1..{MAX_QUESTIONS_PER_REQUEST} entries"
        )
    serialized: dict[str, dict[str, Any]] = {}
    for q_id, raw_q in questions.items():
        if not isinstance(q_id, str) or not q_id.strip():
            raise LiquidDecisionValidationError("Question IDs must be non-empty strings")
        q_model = (
            raw_q
            if isinstance(
                raw_q,
                (
                    NoulQuestion,
                    ChoiceQuestion,
                    ScoreQuestion,
                    TextQuestion,
                    NumberQuestion,
                    DateQuestion,
                    SpansQuestion,
                    BoxQuestion,
                    BoxesQuestion,
                ),
            )
            else _QUESTION_ADAPTER.validate_python(raw_q)
        )
        dumped = q_model.model_dump(exclude_none=True)
        q_bytes = len(json.dumps(dumped, ensure_ascii=False).encode("utf-8"))
        if q_bytes > MAX_QUESTION_TEXT_BYTES:
            raise LiquidDecisionLimitError(
                f"Question {q_id!r} exceeds {MAX_QUESTION_TEXT_BYTES} byte limit ({q_bytes} bytes)"
            )
        serialized[q_id] = dumped
    return serialized


def build_systemone_request(
    *,
    questions: dict[str, Any],
    state: Any = None,
    model: str = "d1.2",
    images: Sequence[Union[str, bytes, bytearray, dict[str, str]]] | None = None,
    audio: Sequence[Union[str, bytes, bytearray, dict[str, str]]] | None = None,
    image_specs: Sequence[MediaSpec] | None = None,
    audio_specs: Sequence[MediaSpec] | None = None,
    image_content_type: str | None = None,
    audio_content_type: str | None = None,
) -> tuple[dict[str, Any], int]:
    """Validate inputs, enforce hard API limits, and return `(payload, payload_bytes)`."""
    if not isinstance(model, str) or not model.strip():
        raise LiquidDecisionValidationError("model must be a non-empty string")

    validated_questions = _validate_question_dict(questions)

    encoded_images = [
        encode_media_input(img, kind="image", content_type=image_content_type)
        for img in (images or ())
    ]
    encoded_audio = [
        encode_media_input(clip, kind="audio", content_type=audio_content_type)
        for clip in (audio or ())
    ]

    # Check and validate OpenAI-style image_url parts inside state
    state_image_parts = 0
    if isinstance(state, list):
        normalized_state: list[Any] = []
        for part in state:
            if isinstance(part, dict) and part.get("type") == "image_url":
                state_image_parts += 1
                img_obj = part.get("image_url")
                raw_url = img_obj.get("url") if isinstance(img_obj, dict) else None
                if not isinstance(raw_url, str):
                    raise LiquidDecisionValidationError(
                        "state image_url part requires an image_url.url string"
                    )
                normalized_uri = encode_media_input(raw_url, kind="image")
                normalized_state.append(
                    {**part, "image_url": {**img_obj, "url": normalized_uri}}
                )
            else:
                normalized_state.append(part)
        if state_image_parts and encoded_images:
            raise LiquidDecisionValidationError(
                "Cannot combine top-level 'images' with image_url parts inside 'state'"
            )
        state = normalized_state

    total_images = len(encoded_images) + state_image_parts
    if total_images > MAX_IMAGES_PER_REQUEST:
        raise LiquidDecisionLimitError(
            f"Too many images ({total_images}); maximum is {MAX_IMAGES_PER_REQUEST} per request"
        )

    has_box_question = any(
        q.get("type") in ("box", "boxes") for q in validated_questions.values()
    )
    if has_box_question and total_images != 1:
        raise LiquidDecisionLimitError(
            f"box/boxes questions require exactly 1 image (got {total_images})"
        )

    if image_specs:
        total_patches = 0
        for idx, spec in enumerate(image_specs):
            if spec.width is not None and spec.height is not None:
                if spec.width <= 0 or spec.height <= 0:
                    raise LiquidDecisionValidationError(
                        f"Image {idx} dimensions must be positive ({spec.width}x{spec.height})"
                    )
                ratio = max(spec.width, spec.height) / min(spec.width, spec.height)
                if ratio > MAX_IMAGE_ASPECT_RATIO:
                    raise LiquidDecisionLimitError(
                        f"Image {idx} aspect ratio {ratio:.1f}:1 exceeds {MAX_IMAGE_ASPECT_RATIO}:1"
                    )
                total_patches += math.ceil(spec.width / 32) * math.ceil(spec.height / 32)
        if total_patches > MAX_IMAGE_PATCHES:
            raise LiquidDecisionLimitError(
                f"Total image patches ({total_patches}) exceed {MAX_IMAGE_PATCHES} limit"
            )

    if len(encoded_audio) > MAX_AUDIO_CLIPS_PER_REQUEST:
        raise LiquidDecisionLimitError(
            f"Too many audio clips ({len(encoded_audio)}); maximum is {MAX_AUDIO_CLIPS_PER_REQUEST}"
        )

    if audio_specs:
        total_audio_seconds = sum(
            spec.duration_seconds for spec in audio_specs if spec.duration_seconds is not None
        )
        if total_audio_seconds > MAX_AUDIO_SECONDS_TOTAL:
            raise LiquidDecisionLimitError(
                f"Total audio duration ({total_audio_seconds:.1f}s) exceeds {MAX_AUDIO_SECONDS_TOTAL}s limit"
            )

    if isinstance(state, str):
        state_bytes = len(state.encode("utf-8"))
        if state_bytes > MAX_QUESTION_TEXT_BYTES:
            raise LiquidDecisionLimitError(
                f"Text state ({state_bytes} bytes) exceeds {MAX_QUESTION_TEXT_BYTES} byte per-question limit"
            )

    payload: dict[str, Any] = {
        "model": model.strip(),
        "questions": validated_questions,
    }
    if state is not None:
        payload["state"] = state
    if encoded_images:
        payload["images"] = encoded_images
    if encoded_audio:
        payload["audio"] = encoded_audio

    raw_bytes = len(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    if raw_bytes > MAX_REQUEST_BODY_BYTES:
        raise LiquidDecisionLimitError(
            f"Request payload ({raw_bytes} bytes) exceeds {MAX_REQUEST_BODY_BYTES} byte (4.5 MB) limit"
        )

    return payload, raw_bytes


def estimate_decision_input(
    *,
    payload: dict[str, Any],
    payload_bytes: int,
    image_specs: Sequence[MediaSpec] | None = None,
    audio_specs: Sequence[MediaSpec] | None = None,
) -> DecisionCostEstimate:
    """Estimate input tokens and USD cost before dispatching a decision request."""
    model = str(payload.get("model", "d1.2"))
    text_sample = json.dumps(
        {"state": payload.get("state"), "questions": payload.get("questions")},
        ensure_ascii=False,
    )
    est_text_tokens = math.ceil(len(text_sample.encode("utf-8")) / 4)

    images = payload.get("images") or []
    est_image_tokens = 0
    for idx, _ in enumerate(images):
        spec = image_specs[idx] if image_specs and idx < len(image_specs) else None
        if spec and spec.width and spec.height:
            patches = math.ceil(spec.width / 32) * math.ceil(spec.height / 32)
            est_image_tokens += math.ceil(patches * 1.5)
        else:
            est_image_tokens += 1500

    audio_items = payload.get("audio") or []
    est_audio_tokens = 0
    total_audio_seconds = 0.0
    for idx, _ in enumerate(audio_items):
        spec = audio_specs[idx] if audio_specs and idx < len(audio_specs) else None
        if spec and spec.duration_seconds is not None:
            total_audio_seconds += spec.duration_seconds
            est_audio_tokens += math.ceil(spec.duration_seconds * 10)
        else:
            est_audio_tokens += 300

    est_total = est_text_tokens + est_image_tokens + est_audio_tokens
    price_per_m = MODEL_INPUT_PRICE_PER_MILLION.get(model, MODEL_INPUT_PRICE_PER_MILLION["d1.2"])
    est_cost = (est_total / 1_000_000) * price_per_m

    warnings: list[str] = []
    if est_total >= LARGE_INPUT_WARNING_TOKENS:
        warnings.append(f"Large input (~{est_total:,} estimated tokens)")
    if payload_bytes >= LARGE_INPUT_WARNING_BODY_BYTES:
        warnings.append(f"Large request payload ({payload_bytes / 1_000_000:.2f} MB)")
    if len(images) >= LARGE_INPUT_WARNING_IMAGES:
        warnings.append(f"Multiple images ({len(images)})")
    if total_audio_seconds >= LARGE_INPUT_WARNING_AUDIO_SECONDS:
        warnings.append(f"Long audio ({total_audio_seconds:.0f}s)")

    return DecisionCostEstimate(
        model=model,
        estimated_text_tokens=est_text_tokens,
        estimated_image_tokens=est_image_tokens,
        estimated_audio_tokens=est_audio_tokens,
        estimated_total_tokens=est_total,
        estimated_cost_usd=est_cost,
        payload_bytes=payload_bytes,
        is_large_input=bool(warnings),
        warnings=warnings,
    )


def parse_systemone_response(data: dict[str, Any]) -> LiquidDecisionResponse:
    """Parse raw JSON from `/decisions/v1/systemone` into typed answer models."""
    raw_answers = data.get("answers")
    if not isinstance(raw_answers, dict):
        raise LiquidDecisionValidationError("Liquid decision response missing 'answers' object")

    parsed_answers: dict[str, Union[LiquidAnswer, dict[str, Any]]] = {}
    for q_id, ans in raw_answers.items():
        if isinstance(ans, dict) and "type" in ans:
            try:
                parsed_answers[q_id] = _ANSWER_ADAPTER.validate_python(ans)
            except (ValidationError, ValueError, TypeError):
                parsed_answers[q_id] = ans
        else:
            parsed_answers[q_id] = ans

    usage_raw = data.get("usage") or {}
    usage = DecisionUsage.model_validate(usage_raw)
    return LiquidDecisionResponse(
        model=str(data.get("model", "")),
        answers=parsed_answers,
        usage=usage,
    )


def map_http_error(response: httpx.Response) -> LiquidDecisionAPIError:
    """Map an HTTP error response from Liquid Decisions API to a typed exception."""
    status = response.status_code
    error_type: str | None = None
    code: str | None = None
    param: str | None = None
    message = f"Liquid Decisions API error ({status})"

    try:
        body = response.json()
        err = body.get("error") if isinstance(body, dict) else None
        if isinstance(err, dict):
            message = str(err.get("message") or message)
            error_type = err.get("type")
            code = err.get("code")
            param = err.get("param")
        elif isinstance(body, dict) and "detail" in body:
            message = str(body["detail"])
    except (ValueError, KeyError, TypeError):
        text = (response.text or "").strip()
        if text:
            message = f"Liquid Decisions API error ({status}): {text[:240]}"

    kwargs = {
        "status_code": status,
        "error_type": error_type,
        "code": code,
        "param": param,
    }
    if status in (401, 403):
        return LiquidDecisionAuthError(message, **kwargs)
    if status == 402:
        return LiquidDecisionQuotaError(message, **kwargs)
    if status == 413:
        return LiquidDecisionPayloadTooLargeError(message, **kwargs)
    if status in (400, 404, 422):
        return LiquidDecisionValidationErrorAdapter(message, **kwargs)
    if status == 429:
        return LiquidDecisionRateLimitError(message, **kwargs)
    if status >= 500:
        return LiquidDecisionServerError(message, **kwargs)
    return LiquidDecisionAPIError(message, **kwargs)


def _parse_retry_after(header_value: str | None) -> float | None:
    if not header_value:
        return None
    try:
        seconds = float(header_value.strip())
        return max(0.0, min(seconds, 60.0))
    except ValueError:
        return None


# ---------------------------------------------------------------------------
# Async Client
# ---------------------------------------------------------------------------


class LiquidDecisionsClient:
    """Async httpx client for Liquid AI `/decisions/v1/*` endpoints.

    Supports ``async with LiquidDecisionsClient(...)`` for connection pooling;
    when an external ``http_client`` is injected, the caller retains ownership
    of its lifecycle.
    """

    def __init__(
        self,
        *,
        api_key: str | None = None,
        base_url: str | None = None,
        timeout_seconds: float = 30.0,
        max_retries: int = 3,
        backoff_base_seconds: float = 0.5,
        http_client: httpx.AsyncClient | None = None,
        sleep_fn: Callable[[float], Awaitable[None]] = asyncio.sleep,
        handler: DecisionLoggingHandler | None = None,
    ) -> None:
        self._explicit_api_key = api_key
        self._base_url = resolve_decisions_base_url(base_url)
        self._timeout_seconds = timeout_seconds
        self._max_retries = max(0, max_retries)
        self._backoff_base_seconds = max(0.0, backoff_base_seconds)
        self._external_client = http_client
        self._managed_client: httpx.AsyncClient | None = None
        self._sleep_fn = sleep_fn
        self._handler = handler or DecisionLoggingHandler()

    async def __aenter__(self) -> LiquidDecisionsClient:
        if self._external_client is None and self._managed_client is None:
            self._managed_client = httpx.AsyncClient(timeout=self._timeout_seconds)
        return self

    async def __aexit__(self, *args: object) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        if self._managed_client is not None:
            await self._managed_client.aclose()
            self._managed_client = None

    def _resolve_api_key(self) -> str:
        key = (self._explicit_api_key or config.get(env_keys.LIQUID_API_KEY, "")).strip()
        if not key:
            raise LiquidDecisionAuthError(
                "LIQUID_API_KEY is not configured",
                status_code=401,
                error_type="authentication_error",
                code="missing_api_key",
            )
        return key

    def _headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self._resolve_api_key()}",
            "Content-Type": "application/json",
        }

    async def _request_with_retry(
        self,
        method: str,
        path: str,
        *,
        model_for_logs: str,
        json_body: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        url = f"{self._base_url}{path}"
        headers = self._headers()
        active_client = self._external_client or self._managed_client
        owns_client = active_client is None
        client = active_client or httpx.AsyncClient(timeout=self._timeout_seconds)

        try:
            attempt = 0
            while True:
                try:
                    resp = await client.request(method, url, headers=headers, json=json_body)
                except (httpx.TimeoutException, httpx.TransportError) as exc:
                    if attempt >= self._max_retries:
                        raise LiquidDecisionServerError(
                            f"Liquid Decisions transport error: {exc}",
                            status_code=503,
                            error_type="service_unavailable_error",
                        ) from exc
                    delay = self._backoff_base_seconds * (2**attempt)
                    self._handler.on_decision_retry(
                        model=model_for_logs,
                        attempt=attempt + 1,
                        status_code=None,
                        delay_seconds=delay,
                        reason=type(exc).__name__,
                    )
                    attempt += 1
                    await self._sleep_fn(delay)
                    continue

                if 200 <= resp.status_code < 300:
                    data = resp.json()
                    if not isinstance(data, dict):
                        raise LiquidDecisionValidationError(
                            "Unexpected non-object JSON response from Liquid Decisions API"
                        )
                    return data

                mapped = map_http_error(resp)
                if resp.status_code in RETRYABLE_STATUS_CODES and attempt < self._max_retries:
                    retry_after = _parse_retry_after(resp.headers.get("Retry-After"))
                    delay = (
                        retry_after
                        if retry_after is not None
                        else self._backoff_base_seconds * (2**attempt)
                    )
                    self._handler.on_decision_retry(
                        model=model_for_logs,
                        attempt=attempt + 1,
                        status_code=resp.status_code,
                        delay_seconds=delay,
                        reason=mapped.code or mapped.error_type or "retryable_http",
                    )
                    attempt += 1
                    await self._sleep_fn(delay)
                    continue

                raise mapped
        finally:
            if owns_client:
                await client.aclose()

    async def decide(
        self,
        *,
        questions: dict[str, Any],
        state: Any = None,
        model: str = "d1.2",
        images: Sequence[Union[str, bytes, bytearray, dict[str, str]]] | None = None,
        audio: Sequence[Union[str, bytes, bytearray, dict[str, str]]] | None = None,
        image_specs: Sequence[MediaSpec] | None = None,
        audio_specs: Sequence[MediaSpec] | None = None,
        image_content_type: str | None = None,
        audio_content_type: str | None = None,
    ) -> LiquidDecisionResponse:
        """Evaluate 1..128 typed questions against `/v1/systemone`."""
        payload, _ = build_systemone_request(
            questions=questions,
            state=state,
            model=model,
            images=images,
            audio=audio,
            image_specs=image_specs,
            audio_specs=audio_specs,
            image_content_type=image_content_type,
            audio_content_type=audio_content_type,
        )

        started = time.monotonic()
        self._handler.on_decision_start(
            model=payload["model"],
            question_count=len(payload["questions"]),
            image_count=len(payload.get("images") or ()),
            audio_count=len(payload.get("audio") or ()),
        )
        try:
            raw = await self._request_with_retry(
                "POST",
                "/v1/systemone",
                model_for_logs=payload["model"],
                json_body=payload,
            )
            parsed = parse_systemone_response(raw)
        except Exception as exc:
            self._handler.on_decision_error(model=payload["model"], error=exc)
            raise

        duration_ms = (time.monotonic() - started) * 1000.0
        self._handler.on_decision_end(
            model=parsed.model or payload["model"],
            input_tokens=parsed.usage.input_tokens,
            cost=parsed.usage.cost,
            duration_ms=duration_ms,
        )
        return parsed

    async def list_models(self) -> list[LiquidDecisionModelInfo]:
        """List available decision models from `GET /v1/models`."""
        raw = await self._request_with_retry("GET", "/v1/models", model_for_logs="models")
        items = raw.get("models")
        if not isinstance(items, list):
            return []
        return [LiquidDecisionModelInfo.model_validate(item) for item in items]
