import asyncio
import base64
import json
import os
import secrets
import threading
import time
import urllib.parse
import uuid
from collections import defaultdict
from collections.abc import Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import date as dt_date
from datetime import datetime, timedelta, timezone
from enum import Enum
from typing import TYPE_CHECKING, Any, Literal, Optional
from uuid import UUID

from fastapi import (
    BackgroundTasks,
    Depends,
    FastAPI,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    Response,
    Security,
    UploadFile,
    WebSocket,
    responses,
    status,
)
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import AliasChoices, BaseModel, Field, StrictBool

from admin.bootstrap import bootstrap_render_key
from admin.router import admin_api_router, admin_page_router
from agent.graph import graph
from agent.history_projection import (
    MAX_COMPACT_FINAL_TEXT_BYTES,
    MAX_COMPACT_THREAD_BYTES,
    fold_agent_response,
    normalize_experience_id,
    truncate_text_utf8,
)
from agent.registry import AGENT_REGISTRY, AgentConfig
from cron.consolidate import run_daily_briefing, run_self_improvement
from db.client import DBClient
from db.database import PostgresDB
from db.models import (
    ChatAttachment,
    Conversation,
    Experience,
    SyncMessage,
    ToolInvocation,
    utcnow_naive,
)
from db.session import get_db_session
from db.storage import (
    ALLOWED_MIME_TYPES,
    DEFAULT_SIGNED_URL_TTL,
    MAX_FILE_SIZE_BYTES,
    create_signed_url,
    upload_chat_attachment,
)
from gateway.discord import DiscordGateway
from gateway.omni import handle_omni_session
from gateway.telegram import TelegramGateway
from plugins.catalog import get_catalog_service
from plugins.manifest import AgentManifestEntry
from plugins.router import plugins_router
from plugins.service import PluginCatalogService, PluginNotFoundError, list_installed_starters
from utils import config, env_keys
from utils.helpers import get_title, to_naive_utc
from utils.logger import StructuredLogger
from utils.model_manifest import (
    ModelManifestService,
    ModelManifestUnavailableError,
    filter_manifest,
    project_single_model_config,
)
from utils.ulid import generate_ulid

if TYPE_CHECKING:
    from langchain_core.messages import BaseMessage

# Lazy-loaded on first OAuth request; kept at module scope for test patching.
Flow = None

# Eval-only in-memory conversation history keyed by normalized thread_id.
# Retains multi-turn dialogue state during evaluations without writing to Experience database.
_EVAL_THREAD_HISTORY: "dict[str, list[BaseMessage]]" = {}


def clear_eval_thread_history(thread_id: Optional[str] = None) -> None:
    """Clear in-memory eval thread history for a specific thread or all threads."""
    if thread_id is not None:
        _EVAL_THREAD_HISTORY.pop(thread_id, None)
    else:
        _EVAL_THREAD_HISTORY.clear()

# Import PENDING_TASKS at runtime to avoid module duplication issues
# This ensures we always reference the current module's PENDING_TASKS dict
# rather than a captured reference from import time

def get_pending_tasks():
    """Get the current PENDING_TASKS dict from the pending_tasks module."""
    import tools.pending_tasks
    return tools.pending_tasks.PENDING_TASKS



logger = StructuredLogger("VelaServer")

BACKGROUND_TASKS: set[asyncio.Task] = set()

def create_background_task(coro):
    """Creates an asyncio background task and maintains a strong reference until completion."""
    task = asyncio.create_task(coro)
    BACKGROUND_TASKS.add(task)
    task.add_done_callback(BACKGROUND_TASKS.discard)
    return task


class TurnPhase(str, Enum):
    ACQUIRING = "acquiring"
    PRODUCING = "producing"
    FINALIZING = "finalizing"
    PERSISTED = "persisted"
    RELEASED = "released"
    ERROR = "error"


VALID_TRANSITIONS: dict[TurnPhase, frozenset[TurnPhase]] = {
    TurnPhase.ACQUIRING: frozenset(
        {TurnPhase.PRODUCING, TurnPhase.FINALIZING, TurnPhase.ERROR, TurnPhase.RELEASED}
    ),
    TurnPhase.PRODUCING: frozenset(
        {TurnPhase.FINALIZING, TurnPhase.PERSISTED, TurnPhase.ERROR, TurnPhase.RELEASED}
    ),
    TurnPhase.FINALIZING: frozenset(
        {TurnPhase.PERSISTED, TurnPhase.ERROR, TurnPhase.RELEASED}
    ),
    TurnPhase.PERSISTED: frozenset({TurnPhase.ERROR, TurnPhase.RELEASED}),
    TurnPhase.ERROR: frozenset({TurnPhase.RELEASED}),
    TurnPhase.RELEASED: frozenset(),
}


@dataclass
class ActiveStreamTurn:
    producer_task: asyncio.Task
    persist_once: Callable[[str], Awaitable[None]]
    release_once: Callable[[str], None]
    persisted_getter: Callable[[], bool] | None = None
    stream_generation: int | None = None
    phase: TurnPhase = TurnPhase.PRODUCING
    thread_id: str | None = None
    _persist_impl: Callable[[str], Awaitable[None]] = field(init=False, repr=False)
    _release_impl: Callable[[str], None] = field(init=False, repr=False)
    _persist_task: asyncio.Future | None = field(default=None, init=False, repr=False)

    def __post_init__(self) -> None:
        self._persist_impl = self.persist_once
        self._release_impl = self.release_once
        self.persist_once = self._guarded_persist_once
        self.release_once = self._guarded_release_once

    def transition_to(self, next_phase: TurnPhase, event: str = "transition") -> TurnPhase:
        if self.phase == next_phase:
            return self.phase
        allowed = VALID_TRANSITIONS.get(self.phase, frozenset())
        if next_phase not in allowed:
            msg = f"Illegal ActiveStreamTurn transition: {self.phase.value} -> {next_phase.value}"
            raise ValueError(msg)
        prev_phase = self.phase
        self.phase = next_phase
        logger.info(
            "state_receipt",
            machine="ActiveStreamTurn",
            thread_id=self.thread_id,
            from_phase=prev_phase.value,
            to_phase=next_phase.value,
            event=event,
            ts=datetime.now(timezone.utc).isoformat(),
        )
        return self.phase

    async def _guarded_persist_once(self, reason: str) -> None:
        if self._persist_task is None:
            if self.phase not in (TurnPhase.PRODUCING, TurnPhase.FINALIZING):
                return
            self.transition_to(TurnPhase.PERSISTED, event=f"persist:{reason}")
            self._persist_task = asyncio.ensure_future(self._persist_impl(reason))
        await asyncio.shield(self._persist_task)

    def _guarded_release_once(self, reason: str) -> None:
        if self.phase == TurnPhase.RELEASED:
            return
        self.transition_to(TurnPhase.RELEASED, event=f"release:{reason}")
        self._release_impl(reason)

    def is_persisted(self) -> bool:
        if self.phase == TurnPhase.PERSISTED:
            return True
        if self.persisted_getter is not None:
            try:
                return bool(self.persisted_getter())
            except Exception:
                return False
        return False

    @property
    def task(self) -> asyncio.Task:
        return self.producer_task

    def cancel(self) -> bool:
        return self.producer_task.cancel()

    def done(self) -> bool:
        return self.producer_task.done()

    def __getattr__(self, name: str):
        return getattr(self.producer_task, name)

    def __getitem__(self, key: str):
        if key in ("producer_task", "task"):
            return self.producer_task
        if key == "persist_once":
            return self.persist_once
        if key == "release_once":
            return self.release_once
        if key == "persisted_getter":
            return self.persisted_getter
        if key == "is_persisted":
            return self.is_persisted
        if key == "stream_generation":
            return self.stream_generation
        if key == "phase":
            return self.phase
        raise KeyError(key)


# In-memory registry mapping normalized thread IDs to active producer tasks and turn states.
# Note: last-wins per thread ID — a second POST /chat/message on the same thread
# overwrites the turn (inherent to the design).
ACTIVE_STREAM_TASKS: dict[str, ActiveStreamTurn] = {}
_active_tasks_lock: asyncio.Lock | None = None
_active_tasks_lock_loop = None


def _get_active_tasks_lock() -> asyncio.Lock:
    global _active_tasks_lock, _active_tasks_lock_loop
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        loop = None
    if _active_tasks_lock is None or _active_tasks_lock_loop != loop:
        _active_tasks_lock = asyncio.Lock()
        _active_tasks_lock_loop = loop
    return _active_tasks_lock


def _safe_set_event(task_data: dict) -> None:
    """Safely sets an asyncio.Event across threads using call_soon_threadsafe on its loop."""
    event = task_data.get("event")
    if not event:
        return
    loop = task_data.get("loop")
    if loop and loop.is_running():
        loop.call_soon_threadsafe(event.set)
    else:
        try:
            current_loop = asyncio.get_running_loop()
            current_loop.call_soon_threadsafe(event.set)
        except RuntimeError:
            event.set()

db = PostgresDB()
model_manifest_service = ModelManifestService(
    setting_getter=db.get_system_setting,
    setting_setter=db.set_system_setting,
)
telegram_gateway = TelegramGateway(db=db)
discord_gateway = DiscordGateway(db=db)

_graph_warm_lock = threading.Lock()
_graph_warm_started = False


def _is_graph_warmup_disabled() -> bool:
    raw = config.get(env_keys.VELA_DISABLE_GRAPH_WARMUP, "")
    return str(raw).strip().lower() in ("1", "true", "yes", "on")


def _run_graph_warmup() -> None:
    global _graph_warm_started
    try:
        graph.warm()
    except Exception as exc:  # noqa: BLE001
        logger.warning("Background graph warmup failed", error=str(exc))
        with _graph_warm_lock:
            _graph_warm_started = False


def _start_graph_warmup_once() -> threading.Thread | None:
    global _graph_warm_started
    if _is_graph_warmup_disabled():
        return None
    with _graph_warm_lock:
        if _graph_warm_started:
            return None
        _graph_warm_started = True
    thread = threading.Thread(
        target=_run_graph_warmup,
        name="vela-graph-warm",
        daemon=True,
    )
    try:
        thread.start()
    except RuntimeError as exc:
        logger.warning("Background graph warmup thread start failed", error=str(exc))
        with _graph_warm_lock:
            _graph_warm_started = False
        return None
    return thread


def _schedule_graph_warmup(delay_s: float = 0.05) -> asyncio.TimerHandle | None:
    if _is_graph_warmup_disabled():
        return None
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return None
    return loop.call_later(delay_s, _start_graph_warmup_once)


@asynccontextmanager
async def lifespan(app: FastAPI):
    from db.migrations import run_migrations
    from db.session import engine, ensure_prod_schema

    # T8: idempotent prod DDL guard; the raw-SQL backfills live in db.migrations.
    try:
        ensure_prod_schema(engine)
    except Exception as e:
        logger.error("Failed to ensure prod schema", error=str(e))

    run_migrations(engine)

    try:
        bootstrap_render_key()
    except Exception as exc:  # noqa: BLE001
        logger.warning("Render API key bootstrap failed during startup", error=str(exc))

    try:
        with _plugin_lifecycle_lock:
            with get_db_session() as session:
                plugin_service.sync_installed_agents(session)
    except Exception as exc:  # noqa: BLE001
        logger.warning("Installed plugin sync failed during startup", error=str(exc))

    warm_timer = _schedule_graph_warmup()
    try:
        yield
    finally:
        if warm_timer is not None:
            warm_timer.cancel()

app = FastAPI(title="Vela Server", lifespan=lifespan)


class _JsonGZipMiddleware:
    """Apply gzip compression to JSON/non-streaming HTTP responses without buffering SSE or WS."""

    def __init__(self, app: Any, minimum_size: int = 1024) -> None:
        from starlette.middleware.gzip import GZipMiddleware

        self._raw_app = app
        self._gzip_app = GZipMiddleware(app, minimum_size=minimum_size)

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope.get("type") != "http":
            await self._raw_app(scope, receive, send)
            return
        path = scope.get("path", "")
        if path in ("/chat/message", "/chat/stream", "/ws/omni"):
            await self._raw_app(scope, receive, send)
            return
        for key, value in scope.get("headers", ()):
            if key == b"accept" and b"text/event-stream" in value.lower():
                await self._raw_app(scope, receive, send)
                return
        await self._gzip_app(scope, receive, send)


app.add_middleware(_JsonGZipMiddleware, minimum_size=1024)

SCOPES = [
    "https://www.googleapis.com/auth/gmail.modify",
    "https://www.googleapis.com/auth/calendar.events",
    "https://www.googleapis.com/auth/drive.file"
]

@app.get("/")
def health(background_tasks: BackgroundTasks):
    logger.info("Health check pinged")
    if not _graph_warm_started:
        background_tasks.add_task(_start_graph_warmup_once)
    return {"status": "ok"}

    
security = HTTPBearer(auto_error=False)

def verify_api_key(request: Request, credentials: HTTPAuthorizationCredentials = Security(security)):
    auth_header = request.headers.get("authorization")
    logger.info("Received API key verification request", auth_header_present=auth_header is not None, auth_header_prefix=auth_header[:15] if auth_header else None)
    if credentials is None:
        logger.warning("Authentication failed: No credentials provided.")
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authenticated"
        )
    expected_key = config.get(env_keys.VELA_API_KEY, "vela5012")
    if not expected_key or expected_key.startswith("your_"):
        logger.error("Authentication failed: VELA_API_KEY is not configured on the server.")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="API Key is not configured on the server."
        )
    if credentials.credentials != expected_key:
        logger.warning("Authentication failed: Invalid credentials key mismatch.")
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing API key."
        )
    return credentials.credentials


app.include_router(admin_page_router)
app.include_router(admin_api_router, dependencies=[Depends(verify_api_key)])


@app.get("/health", dependencies=[Depends(verify_api_key)])
def health_check(background_tasks: BackgroundTasks):
    logger.info("Health check pinged")
    if not _graph_warm_started:
        background_tasks.add_task(_start_graph_warmup_once)
    return {"status": "ok", "tool_proxy": "available"}


@app.get("/chat/threads", dependencies=[Depends(verify_api_key)])
def list_threads(
    limit: int = Query(50, ge=1, le=500),
    before_id: Optional[str] = Query(None),
):
    try:
        with get_db_session() as session:
            query = (
                session.query(
                    Conversation.id,
                    Conversation.title,
                    Conversation.agent,
                    Conversation.is_pinned,
                    Conversation.created_at,
                    Conversation.updated_at,
                )
                .filter(
                    Conversation.telegram_chat_id.is_(None),
                    Conversation.discord_channel_id.is_(None),
                )
            )
            if before_id:
                anchor = (
                    session.query(Conversation.updated_at, Conversation.id)
                    .filter_by(id=before_id)
                    .first()
                )
                if anchor and anchor[0] is not None:
                    anchor_ts, anchor_id = anchor
                    query = query.filter(
                        (Conversation.updated_at < anchor_ts)
                        | ((Conversation.updated_at == anchor_ts) & (Conversation.id < anchor_id))
                    )
            rows = (
                query.order_by(Conversation.updated_at.desc(), Conversation.id.desc())
                .limit(limit + 1)
                .all()
            )
            has_more = len(rows) > limit
            if has_more:
                rows = rows[:limit]
            oldest_id = rows[-1][0] if rows else ""
            headers = {
                "X-Has-More": "true" if has_more else "false",
                "X-Oldest-Id": oldest_id,
            }
            return JSONResponse(
                [
                    {
                        "id": conv_id,
                        "title": title or "New Chat",
                        "agent": agent,
                        "is_pinned": is_pinned,
                        "created_at": created_at.isoformat(),
                        "updated_at": updated_at.isoformat(),
                    }
                    for conv_id, title, agent, is_pinned, created_at, updated_at in rows
                ],
                headers=headers,
            )
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


def _apply_plugin_agents(
    entries: list[AgentManifestEntry],
    preserve_builtin_tools: bool = False,
) -> None:
    from plugins.registry import ALLOWED_PLUGIN_TOOLS

    for entry in entries:
        existing = AGENT_REGISTRY.get(entry.id)
        if preserve_builtin_tools and existing is not None:
            tool_names = list(existing.tool_names)
        else:
            tool_names = [name for name in entry.tool_names if name in ALLOWED_PLUGIN_TOOLS]
        AGENT_REGISTRY.register(
            AgentConfig(
                identifier=entry.id,
                display_name=entry.name,
                description=entry.description,
                prompt_instructions=entry.system_prompt,
                compact_prompt_instructions=entry.compact_prompt_instructions,
                tool_names=tool_names,
            )
        )


plugin_service = PluginCatalogService(
    apply_agents_fn=_apply_plugin_agents,
    restore_agents_fn=AGENT_REGISTRY.restore_defaults,
)
_plugin_lifecycle_lock = threading.RLock()


class PluginInstallRequest(BaseModel):
    plugin_id: str
    version: Optional[str] = None
    has_shizuku: Optional[StrictBool] = None
    install_config: Optional[dict[str, Any]] = None


class SkillToggleRequest(BaseModel):
    enabled: bool


def _publish_committed_plugins() -> None:
    from sqlalchemy.exc import SQLAlchemyError

    previous_snapshot = AGENT_REGISTRY.capture_snapshot()
    try:
        with get_db_session() as session:
            plugin_service.sync_installed_agents(session)
    except (SQLAlchemyError, RuntimeError, ValueError, OSError) as exc:
        AGENT_REGISTRY.restore_snapshot(previous_snapshot)
        logger.error("Failed to publish committed plugins to runtime registry", error=str(exc))


@app.get("/chat/personas", dependencies=[Depends(verify_api_key)])
def list_personas(view: Literal["full", "summary"] = Query("full")):
    if view == "summary":
        return JSONResponse(
            content=[
                {
                    "id": cfg.identifier,
                    "name": cfg.display_name,
                    "description": cfg.description,
                }
                for cfg in AGENT_REGISTRY.list_agents()
            ]
        )
    return JSONResponse(
        content=[
            {
                "id": cfg.identifier,
                "name": cfg.display_name,
                "description": cfg.description,
                "compact_prompt_instructions": cfg.compact_prompt_instructions,
            }
            for cfg in AGENT_REGISTRY.list_agents()
        ]
    )


@app.get("/api/plugins", dependencies=[Depends(verify_api_key)])
def list_plugins(
    refresh: bool = Query(False),
    has_shizuku: Optional[bool] = Query(None),
    view: Literal["full", "starters"] = Query("full"),
):
    starter_catalog = get_catalog_service().get_catalog()
    if view == "starters":
        with _plugin_lifecycle_lock:
            with get_db_session() as session:
                starters = list_installed_starters(session)
        return JSONResponse(
            content={
                "source": "bundled",
                "plugins": [
                    {
                        "id": entry.get("id"),
                        "name": entry.get("name"),
                        "version": entry.get("version"),
                        "starter_cards": entry.get("starter_cards", []),
                    }
                    for entry in starter_catalog.as_dicts()
                ],
                "starters": starters,
            }
        )
    with _plugin_lifecycle_lock:
        with get_db_session() as session:
            starters = list_installed_starters(session)
            persona_catalog = plugin_service.list_plugins(
                session,
                force_refresh=refresh,
                has_shizuku=has_shizuku,
            )
    return JSONResponse(
        content={
            "source": persona_catalog["source"],
            "plugins": [*starter_catalog.as_dicts(), *persona_catalog["plugins"]],
            "starters": starters,
        }
    )


@app.get("/api/plugins/installed", dependencies=[Depends(verify_api_key)])
def list_installed_plugins():
    with get_db_session() as session:
        return JSONResponse(content=plugin_service.list_installed(session))


@app.post("/api/plugins/installed", dependencies=[Depends(verify_api_key)])
def install_plugin_route(payload: PluginInstallRequest):
    from plugins.service import PluginCapabilityError

    try:
        with _plugin_lifecycle_lock:
            with get_db_session() as session:
                installed = plugin_service.install_plugin(
                    session,
                    plugin_id=payload.plugin_id,
                    version=payload.version,
                    sync_runtime=False,
                    device_capabilities={"hasShizuku": bool(payload.has_shizuku)},
                    install_config=payload.install_config,
                )
            _publish_committed_plugins()
            return installed
    except PluginCapabilityError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except PluginNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get(
    "/api/plugins/installed/{plugin_id}/install-config",
    dependencies=[Depends(verify_api_key)],
)
def get_plugin_install_config_route(plugin_id: str):
    try:
        with _plugin_lifecycle_lock:
            with get_db_session() as session:
                return plugin_service.get_install_config(session, plugin_id)
    except PluginNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.put(
    "/api/plugins/installed/{plugin_id}/install-config",
    dependencies=[Depends(verify_api_key)],
)
def update_plugin_install_config_route(plugin_id: str, payload: dict[str, Any]):
    try:
        with _plugin_lifecycle_lock:
            with get_db_session() as session:
                return plugin_service.update_install_config(session, plugin_id, payload)
    except PluginNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/plugins/installed/{plugin_id}", dependencies=[Depends(verify_api_key)])
def uninstall_plugin_route(plugin_id: str):
    try:
        with _plugin_lifecycle_lock:
            with get_db_session() as session:
                result = plugin_service.uninstall_plugin(
                    session,
                    plugin_id,
                    sync_runtime=False,
                )
            _publish_committed_plugins()
            return result
    except PluginNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.delete("/api/plugins/installed", dependencies=[Depends(verify_api_key)])
def uninstall_plugin_query_route(plugin_id: str = Query(...)):
    try:
        with _plugin_lifecycle_lock:
            with get_db_session() as session:
                result = plugin_service.uninstall_plugin(
                    session,
                    plugin_id,
                    sync_runtime=False,
                )
            _publish_committed_plugins()
            return result
    except PluginNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


app.include_router(plugins_router, dependencies=[Depends(verify_api_key)])


@app.get("/api/plugins/skills", dependencies=[Depends(verify_api_key)])
def list_plugin_skills():
    with _plugin_lifecycle_lock:
        with get_db_session() as session:
            return JSONResponse(content=plugin_service.list_skills(session))


@app.put("/api/plugins/skills/{skill_name}", dependencies=[Depends(verify_api_key)])
def toggle_plugin_skill(skill_name: str, payload: SkillToggleRequest):
    try:
        with _plugin_lifecycle_lock:
            with get_db_session() as session:
                return plugin_service.set_skill_enabled(session, skill_name, payload.enabled)
    except PluginNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.get("/api/plugins/{plugin_id}/grant-status", dependencies=[Depends(verify_api_key)])
def get_plugin_grant_status(plugin_id: str):
    with _plugin_lifecycle_lock:
        with get_db_session() as session:
            status_payload = plugin_service.get_grant_status(session, plugin_id)
    if status_payload is None:
        raise HTTPException(status_code=404, detail="Plugin not found")
    return status_payload


@app.get("/api/plugins/{plugin_id}/env-status", dependencies=[Depends(verify_api_key)])
def get_plugin_env_status(plugin_id: str):
    with _plugin_lifecycle_lock:
        with get_db_session() as session:
            status_payload = plugin_service.get_env_status(session, plugin_id)
    if status_payload is None:
        raise HTTPException(status_code=404, detail="Plugin not found")
    return status_payload


@app.get("/api/plugins/{plugin_id}/permission-status", dependencies=[Depends(verify_api_key)])
def get_plugin_permission_status(plugin_id: str):
    with _plugin_lifecycle_lock:
        with get_db_session() as session:
            status_payload = plugin_service.get_permission_status(session, plugin_id)
    if status_payload is None:
        raise HTTPException(status_code=404, detail="Plugin not found")
    return status_payload


@app.get("/api/plugins/{plugin_id}", dependencies=[Depends(verify_api_key)])
def get_plugin_detail(plugin_id: str):
    with _plugin_lifecycle_lock:
        with get_db_session() as session:
            item = plugin_service.get_plugin(session, plugin_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Plugin not found")
    return item


def _project_compact_turn(
    exp_id: str,
    user_query: str,
    agent_response: str | None,
    created_at: datetime,
    skip_fold: bool,
) -> tuple[dict[str, Any], dict[str, Any]]:
    created_iso = created_at.isoformat()
    raw_response = agent_response or ""
    full_bytes = len(raw_response.encode("utf-8"))
    folded_meta = None
    truncated = False
    if skip_fold:
        projected_content = raw_response
    else:
        projected_content, folded_meta = fold_agent_response(raw_response)
        projected_content, truncated = truncate_text_utf8(
            projected_content, MAX_COMPACT_FINAL_TEXT_BYTES
        )

    usr_msg: dict[str, Any] = {
        "id": f"usr-{exp_id}",
        "role": "user",
        "content": user_query,
        "created_at": created_iso,
    }
    ast_msg: dict[str, Any] = {
        "id": f"ast-{exp_id}",
        "role": "assistant",
        "content": projected_content,
        "created_at": created_iso,
    }
    if folded_meta is not None or truncated:
        ast_msg["folded"] = True
        ast_msg["full_bytes"] = full_bytes
        if folded_meta is not None:
            ast_msg["folded_summary"] = folded_meta
        if truncated:
            ast_msg["truncated"] = True
    return usr_msg, ast_msg


def _build_compact_history(
    rows: list[tuple[Any, Any, Any, Any]],
    is_streaming_thread: bool,
) -> tuple[list[dict[str, Any]], str, bool]:
    kept_pairs: list[tuple[dict[str, Any], dict[str, Any], str]] = []
    total_bytes = 2
    hit_budget = False
    for idx, (exp_id, user_query, agent_response, created_at) in enumerate(rows):
        usr_msg, ast_msg = _project_compact_turn(
            exp_id, user_query, agent_response, created_at, skip_fold=is_streaming_thread and idx == 0
        )
        pair_bytes = len(json.dumps([usr_msg, ast_msg], separators=(",", ":")).encode("utf-8"))
        if kept_pairs and total_bytes + pair_bytes > MAX_COMPACT_THREAD_BYTES:
            hit_budget = True
            break
        total_bytes += pair_bytes
        kept_pairs.append((usr_msg, ast_msg, exp_id))

    kept_pairs.reverse()
    oldest_exp_id = kept_pairs[0][2] if kept_pairs else ""
    messages: list[dict[str, Any]] = []
    for usr_msg, ast_msg, _exp_id in kept_pairs:
        messages.extend((usr_msg, ast_msg))
    return messages, oldest_exp_id, hit_budget


def _build_full_history(rows: list[tuple[Any, Any, Any, Any]]) -> tuple[list[dict[str, Any]], str]:
    oldest_exp_id = rows[0][0] if rows else ""
    messages: list[dict[str, Any]] = []
    for exp_id, user_query, agent_response, created_at in rows:
        created_iso = created_at.isoformat()
        messages.append({
            "id": f"usr-{exp_id}",
            "role": "user",
            "content": user_query,
            "created_at": created_iso,
        })
        messages.append({
            "id": f"ast-{exp_id}",
            "role": "assistant",
            "content": agent_response,
            "created_at": created_iso,
        })
    return messages, oldest_exp_id


@app.get("/chat/threads/{thread_id}", dependencies=[Depends(verify_api_key)])
def get_thread_history(
    thread_id: str,
    limit: Optional[int] = Query(None, ge=1, le=5000),
    before_id: Optional[str] = Query(None),
    view: Literal["full", "compact"] = Query("full"),
):
    normalized_id = normalize_thread_id(thread_id)
    try:
        with get_db_session() as session:
            if session.query(Conversation.id).filter_by(id=normalized_id).first() is None:
                raise HTTPException(status_code=404, detail="Thread not found")

            query = session.query(
                Experience.id,
                Experience.user_query,
                Experience.agent_response,
                Experience.created_at,
            ).filter(Experience.conversation_id == normalized_id)
            normalized_before = normalize_experience_id(before_id)
            if normalized_before:
                anchor = (
                    session.query(Experience.created_at, Experience.id)
                    .filter_by(id=normalized_before, conversation_id=normalized_id)
                    .first()
                )
                if anchor and anchor[0] is not None:
                    anchor_ts, anchor_id = anchor
                    include_anchor = bool(before_id and before_id.strip().startswith("ast-"))
                    id_cmp = (
                        Experience.id <= anchor_id
                        if include_anchor
                        else Experience.id < anchor_id
                    )
                    query = query.filter(
                        (Experience.created_at < anchor_ts)
                        | ((Experience.created_at == anchor_ts) & id_cmp)
                    )
            has_more = False
            if limit:
                rows = (
                    query.order_by(Experience.created_at.desc(), Experience.id.desc())
                    .limit(limit + 1)
                    .all()
                )
                if len(rows) > limit:
                    has_more = True
                    rows = rows[:limit]
            elif view == "compact":
                rows = query.order_by(Experience.created_at.desc(), Experience.id.desc()).all()
            else:
                rows = query.order_by(Experience.created_at.asc(), Experience.id.asc()).all()

            if view == "compact":
                messages, oldest_exp_id, hit_budget = _build_compact_history(
                    rows, normalized_id in ACTIVE_STREAM_TASKS
                )
                has_more = has_more or hit_budget
            else:
                if limit:
                    rows.reverse()
                messages, oldest_exp_id = _build_full_history(rows)

            return JSONResponse(
                messages,
                headers={
                    "X-Has-More": "true" if has_more else "false",
                    "X-Oldest-Id": oldest_exp_id,
                },
            )
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


@app.get("/chat/threads/{thread_id}/messages/{message_id}/full", dependencies=[Depends(verify_api_key)])
def get_thread_message_full(thread_id: str, message_id: str):
    normalized_id = normalize_thread_id(thread_id)
    exp_id = normalize_experience_id(message_id)
    if not exp_id:
        raise HTTPException(status_code=404, detail="Message not found")
    is_user = message_id.startswith("usr-")
    with get_db_session() as session:
        row = (
            session.query(
                Experience.id,
                Experience.user_query,
                Experience.agent_response,
                Experience.created_at,
            )
            .filter(
                Experience.conversation_id == normalized_id,
                Experience.id == exp_id,
            )
            .first()
        )
        if row is None:
            raise HTTPException(status_code=404, detail="Message not found")
        found_id, user_query, agent_response, created_at = row
        return JSONResponse({
            "id": f"usr-{found_id}" if is_user else f"ast-{found_id}",
            "role": "user" if is_user else "assistant",
            "content": user_query if is_user else agent_response,
            "created_at": created_at.isoformat(),
            "folded": False,
        })



class TitlePayload(BaseModel):
    thread_id : str
    title: str

class UpdateThreadPayload(BaseModel):
    title: str | None = None
    is_pinned: bool | None = None

@app.post("/chats/threads", dependencies=[Depends(verify_api_key)])
@app.post("/chat/threads/", dependencies=[Depends(verify_api_key)])
def update_thread_title(payload: TitlePayload):
    normalized_id = normalize_thread_id(payload.thread_id)
    try:
        with get_db_session() as session:
            client = DBClient(session)
            success = client.update_conversation_title(normalized_id, payload.title)
            if not success:
                raise HTTPException(status_code=404, detail="Thread not found")
            return {"status": "success"}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.patch("/chat/threads/{thread_id}", dependencies=[Depends(verify_api_key)])
def update_thread(thread_id: str, payload: UpdateThreadPayload):
    normalized_id = normalize_thread_id(thread_id)
    try:
        with get_db_session() as session:
            client = DBClient(session)
            conv = session.query(Conversation).filter_by(id=normalized_id).first()
            if not conv:
                raise HTTPException(status_code=404, detail="Thread not found")
            if payload.title is not None:
                client.update_conversation_title(normalized_id, payload.title)
            if payload.is_pinned is not None:
                conv.is_pinned = payload.is_pinned
                conv.updated_at = utcnow_naive()
            return {"status": "success", "title": conv.title or "New Chat", "is_pinned": conv.is_pinned}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


class DeviceTokenPayload(BaseModel):
    token: str


@app.post("/api/config/device-token", dependencies=[Depends(verify_api_key)])
async def register_device_token(payload: DeviceTokenPayload):
    try:
        db.set_system_setting("fcm_device_token", payload.token)
        logger.info("Successfully registered/updated FCM device token", token_prefix=payload.token[:12])
        return {"status": "success", "message": "FCM device token registered"}
    except Exception as e:
        logger.error("Failed to register FCM device token", error=str(e))
        raise HTTPException(status_code=500, detail=str(e))


@app.delete("/chat/threads/{thread_id}", dependencies=[Depends(verify_api_key)])
def delete_thread(thread_id: str):
    normalized_id = normalize_thread_id(thread_id)
    turn = ACTIVE_STREAM_TASKS.get(normalized_id)
    if turn is not None:
        try:
            loop = turn.producer_task.get_loop()
        except Exception:
            loop = None

        def _cancel_and_cleanup():
            turn.producer_task.cancel()
            if ACTIVE_STREAM_TASKS.get(normalized_id) is turn:
                ACTIVE_STREAM_TASKS.pop(normalized_id, None)

        if loop and loop.is_running():
            loop.call_soon_threadsafe(_cancel_and_cleanup)
        else:
            _cancel_and_cleanup()

    try:
        with get_db_session() as session:
            client = DBClient(session)
            success = client.delete_conversation(normalized_id)
            if not success:
                raise HTTPException(status_code=404, detail="Thread not found")
            return {"status": "success"}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


def normalize_thread_id(thread_id: str) -> str:
    try:
        uuid.UUID(thread_id)
        return thread_id
    except ValueError:
        # Generate a deterministic UUID from the non-UUID thread_id string
        NAMESPACE_VELA = uuid.UUID('e654936d-9d7a-421b-bb49-853f8018eeb0')
        return str(uuid.uuid5(NAMESPACE_VELA, thread_id))


class BranchPayload(BaseModel):
    parent_thread_id: str
    new_thread_id: str
    upto_message_id: str
    title: str

class TruncatePayload(BaseModel):
    upto_message_id: str


class StopPayload(BaseModel):
    stream_generation: int | None = None
    streamGeneration: int | None = None


class AttachmentPayload(BaseModel):
    id: str | None = None
    path: str | None = None
    storage_path: str | None = Field(default=None, validation_alias=AliasChoices("storage_path", "storagePath"))
    url: str | None = None
    mime_type: str | None = Field(default=None, validation_alias=AliasChoices("mime_type", "mimeType"))
    alt_text: str | None = Field(default=None, validation_alias=AliasChoices("alt_text", "altText"))
    size_bytes: int | None = Field(default=None, validation_alias=AliasChoices("size_bytes", "sizeBytes", "file_size", "fileSize"))


class MessagePayload(BaseModel):
    thread_id: str
    message: str
    agent: str = Field(default="personal assistant", validation_alias=AliasChoices("agent", "persona"))
    google_access_token: str | None = None
    stream_generation: int | None = Field(default=None, validation_alias=AliasChoices("stream_generation", "streamGeneration"))
    attachments: list[AttachmentPayload] = Field(default_factory=list)
    cloud_privacy_consent: bool = Field(default=False, validation_alias=AliasChoices("cloud_privacy_consent", "cloudPrivacyConsent", "privacy_consent"))
    has_shizuku: StrictBool = Field(default=False, validation_alias=AliasChoices("has_shizuku", "hasShizuku"))
    permission_tier: Optional[Literal["low", "medium", "high"]] = Field(
        default=None,
        validation_alias=AliasChoices("permission_tier", "permissionTier"),
    )


from agent.concurrency import get_stream_semaphore  # noqa: E402


def _init_sse_turn_sync(
    normalized_id: str,
    agent: str,
    is_eval: bool,
    initial_message: str,
) -> tuple[str, str | None, str, str | None]:
    """Blocking DB initialization for an SSE turn: find/create conversation and initial experience row.

    Offloaded from the async event loop via asyncio.to_thread to avoid blocking streamed replies.
    """
    with get_db_session() as session:
        client = DBClient(session)
        conv = session.query(Conversation).filter_by(id=normalized_id).first()
        if not conv:
            conv = client.create_client_conversation(agent=agent, conversation_id=normalized_id)
        else:
            if agent != conv.agent:
                conv.agent = agent
        thread_uuid = conv.id
        thread_title = conv.title
        thread_agent = conv.agent

        experience_id = None
        if not is_eval:
            try:
                with session.begin_nested():
                    exp_row = client.save_experience(
                        conversation_id=thread_uuid,
                        user_query=initial_message,
                        agent_response="",
                    )
                    experience_id = exp_row.id
            except Exception as e:  # noqa: BLE001
                logger.error("Failed to create experience row at turn start", error=str(e))
    return thread_uuid, thread_title, thread_agent, experience_id


def _update_thread_title_sync(thread_uuid: str, new_title: str) -> None:
    with get_db_session() as session:
        DBClient(session).update_conversation_title(thread_uuid, new_title)


def _persist_sse_turn_sync(
    experience_id: str | None,
    conversation_id: str | None,
    user_query: str,
    full_response: str,
) -> bool:
    """Blocking turn persistence: update the owned Experience row by ID.

    T6 (issue #254): never queries "latest" rows (no
    ``order_by(created_at.desc()).first()``), so concurrent/tool-call turns
    cannot overwrite each other's history. The SyncMessage write keeps the
    ``conv.source == "android_client"`` gate.

    Runs under ``get_db_session`` (T3 transaction rule: the context owns the
    commit, no inner commits). Returns True when the owned row was found.
    """
    if not experience_id or not conversation_id:
        return False
    with get_db_session() as session:
        conv = session.query(Conversation).filter_by(id=conversation_id).first()
        if conv is None:
            logger.info("Conversation deleted before persist; skipping turn persist", conversation_id=conversation_id)
            return False

        exp = session.query(Experience).filter_by(id=experience_id).first()
        if exp is None:
            # Turn-start row missing — write a replacement so the turn is
            # never silently lost.
            if full_response:
                session.add(Experience(
                    conversation_id=conversation_id,
                    user_query=user_query,
                    agent_response=full_response,
                ))
            found = False
        else:
            if full_response:
                exp.agent_response = full_response
            found = True

        if conv.source == "android_client" and full_response:
            sync_msg = SyncMessage(
                id=generate_ulid(),
                conversation_id=conversation_id,
                role="assistant",
                content=full_response,
                provider="cloud",
                created_at=int(time.time() * 1000)
            )
            session.add(sync_msg)
    return found


@app.post("/chat/attachments", dependencies=[Depends(verify_api_key)])
async def upload_chat_attachment_endpoint(
    file: UploadFile = File(...),  # noqa: B008
    thread_id: str = Form(...),
    message_id: str = Form(...),
    alt_text: str | None = Form(None),
):
    content_type = (file.content_type or "").lower().strip()
    if not content_type or content_type not in ALLOWED_MIME_TYPES:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported image type '{file.content_type}'. Allowed types: {sorted(ALLOWED_MIME_TYPES)}"
        )

    file_bytes = await file.read()
    if len(file_bytes) == 0:
        raise HTTPException(status_code=400, detail="Empty file uploaded.")
    if len(file_bytes) > MAX_FILE_SIZE_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"File too large ({len(file_bytes)} bytes). Maximum allowed size is {MAX_FILE_SIZE_BYTES} bytes (10 MB)."
        )

    normalized_id = normalize_thread_id(thread_id)
    try:
        result = await asyncio.to_thread(
            upload_chat_attachment,
            file_bytes=file_bytes,
            thread_id=normalized_id,
            message_id=message_id,
            content_type=content_type,
            filename=file.filename,
            alt_text=alt_text,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:  # noqa: BLE001
        logger.error("Failed to upload chat attachment", error=str(e))
        raise HTTPException(status_code=500, detail="Failed to upload attachment.")

    try:
        with get_db_session() as session:
            client = DBClient(session)
            conv = session.query(Conversation).filter_by(id=normalized_id).first()
            if not conv:
                conv = client.create_client_conversation(conversation_id=normalized_id)
            att_row = ChatAttachment(
                id=result["id"],
                thread_id=normalized_id,
                message_id=message_id,
                storage_path=result["storage_path"],
                mime_type=result["mime_type"],
                size_bytes=result["size_bytes"],
                alt_text=alt_text,
                created_at=result["created_at"],
            )
            session.add(att_row)
    except Exception as e:  # noqa: BLE001
        logger.warning("Failed to persist attachment metadata to DB", error=str(e))

    return result


@app.get("/chat/attachments/signed-url", dependencies=[Depends(verify_api_key)])
def get_attachment_signed_url(path: str = Query(...)):
    if not path or ".." in path or path.startswith("/"):
        raise HTTPException(status_code=400, detail="Invalid attachment storage path.")
    signed_url = create_signed_url(path, ttl_seconds=DEFAULT_SIGNED_URL_TTL)
    return {
        "path": path,
        "url": signed_url,
        "expires_at": int(time.time()) + DEFAULT_SIGNED_URL_TTL,
    }


@app.post("/chat/message", dependencies=[Depends(verify_api_key)])
async def chat_message(payload: MessagePayload):
    allowed_agents = [config.identifier for config in AGENT_REGISTRY.list_agents()]
    if payload.agent not in allowed_agents:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported agent: '{payload.agent}'. Supported agents are: {allowed_agents}"
        )

    async def sse_generator():
        semaphore = get_stream_semaphore()
        await semaphore.acquire()
        normalized_id = None
        full_response = ""
        initial_message = payload.message or (f"[Attached {len(payload.attachments)} image(s)]" if payload.attachments else "")
        experience_id = None
        persisted = False
        released = False
        producer_task = None
        turn = None

        def _is_persisted() -> bool:
            return persisted

        def _release_once(reason: str) -> None:
            nonlocal released
            if released:
                return
            released = True
            try:
                semaphore.release()
            except ValueError:
                pass
            logger.info("Semaphore released", thread_id=normalized_id, reason=reason)

        persist_future: asyncio.Future | None = None

        async def _persist_once(reason: str) -> None:
            """Shielded exactly-once turn persistence.

            Runs the blocking DB write in a worker thread under
            asyncio.shield(), so a client disconnect (cancel/close) cannot
            drop the Experience/SyncMessage rows: the thread keeps running
            to commit even if the waiter is cancelled.

            The write is tracked via a shared Future so later callers (e.g.
            the /stop endpoint's fallback persist) await the actual
            completion of a write that is already in flight — `persisted`
            True only means the write started, not that it finished.
            """
            nonlocal persisted, persist_future
            if persist_future is None:
                if persisted or not experience_id:
                    return
                persisted = True
                persist_future = asyncio.ensure_future(
                    asyncio.to_thread(
                        _persist_sse_turn_sync,
                        experience_id,
                        normalized_id,
                        initial_message,
                        full_response,
                    )
                )
            try:
                await asyncio.shield(persist_future)
                logger.info("Experience turn persisted", conversation_id=normalized_id, reason=reason)
            except BaseException as e:
                logger.error("Failed to persist experience turn", error=str(e))
                if isinstance(e, asyncio.CancelledError):
                    raise

        try:
            # Retrieve or create thread (offloaded to threadpool)
            normalized_id = normalize_thread_id(payload.thread_id)

            is_eval = config.get(env_keys.VELA_EVAL_MODE) == "1" or str(payload.thread_id).startswith("eval-")
            thread_uuid, thread_title, thread_agent, experience_id = await asyncio.to_thread(
                _init_sse_turn_sync,
                normalized_id,
                payload.agent,
                is_eval,
                initial_message,
            )

            if len(payload.attachments) > 10:
                count_response = "A maximum of 10 image attachments per message is supported."
                full_response = count_response
                yield f"data: {json.dumps({'type': 'content', 'delta': count_response})}\n\n"
                yield f"data: {json.dumps({'type': 'done', 'thread_title': thread_title or 'New Chat', 'agent': thread_agent})}\n\n"
                await _persist_once("too_many_attachments")
                _release_once("too_many_attachments")
                return

            if payload.attachments:
                if not payload.cloud_privacy_consent:
                    consent_response = (
                        "Cloud privacy consent is disabled. Image attachments cannot be sent to cloud AI providers "
                        "without consent. Please enable 'Cloud AI Processing' in Settings to analyze images with cloud models."
                    )
                    full_response = consent_response
                    yield f"data: {json.dumps({'type': 'content', 'delta': consent_response})}\n\n"
                    yield f"data: {json.dumps({'type': 'done', 'thread_title': thread_title or 'New Chat', 'agent': thread_agent})}\n\n"
                    await _persist_once("privacy_consent_required")
                    _release_once("privacy_consent_required")
                    return

                from utils.llm import is_vision_supported
                if not is_vision_supported():
                    unsupported_response = (
                        "The current model does not support image or vision inputs. "
                        "Please switch to a vision-capable model (such as Gemini) in Settings to analyze images."
                    )
                    full_response = unsupported_response
                    yield f"data: {json.dumps({'type': 'content', 'delta': unsupported_response})}\n\n"
                    yield f"data: {json.dumps({'type': 'done', 'thread_title': thread_title or 'New Chat', 'agent': thread_agent})}\n\n"
                    await _persist_once("vision_unsupported")
                    _release_once("vision_unsupported")
                    return

            content_blocks = []
            if payload.message:
                content_blocks.append({"type": "text", "text": payload.message})
            for att in payload.attachments:
                att_path = att.storage_path or att.path
                att_url = att.url
                # Validate storage_path to reject path traversal (..) and invalid local/scheme URIs (e.g. file://)
                if att_path:
                    if ".." in att_path or att_path.startswith(("/", "\\")) or "://" in att_path:
                        logger.warning("Rejected invalid attachment storage_path", path=att_path)
                        continue
                    try:
                        fresh_url = await asyncio.to_thread(create_signed_url, att_path, 900)
                        if fresh_url:
                            att_url = fresh_url
                    except Exception as ex:  # noqa: BLE001
                        logger.warning("Failed to mint fresh signed URL", path=att_path, error=str(ex))
                if att_url:
                    content_blocks.append({
                        "type": "image_url",
                        "image_url": {"url": att_url}
                    })

            from langchain_core.messages import AIMessage, HumanMessage

            if content_blocks:
                human_msg = HumanMessage(content=content_blocks)
            else:
                human_msg = HumanMessage(content=payload.message)

            eval_key = str(payload.thread_id)
            if is_eval:
                prior_messages = _EVAL_THREAD_HISTORY.get(eval_key) or _EVAL_THREAD_HISTORY.get(normalized_id, [])
                initial_messages = list(prior_messages) + [human_msg]
            else:
                initial_messages = [human_msg]

            initial_state = {
                "messages": initial_messages,
                "db_conv_id": None if is_eval else thread_uuid,
                "next_node": "supervisor",
                "agent": thread_agent,
                "has_shizuku": payload.has_shizuku is True,
                "permission_tier": payload.permission_tier,
            }
            if experience_id is not None:
                initial_state["experience_id"] = experience_id

            logger.info("Starting chat message", thread_id=normalized_id, agent=thread_agent)
            # Run graph.astream_events in a background producer task and queue the events.
            # This allows us to periodically yield SSE keep-alive pings to prevent Render timeouts
            # during long-running tool executions.
            queue = asyncio.Queue()
            keepalive_sentinel = object()
            forwarded_events = {"on_chat_model_stream", "on_tool_start", "on_tool_end"}

            async def keepalive():
                while True:
                    await asyncio.sleep(15.0)
                    await queue.put(keepalive_sentinel)

            async def producer():
                from tools.pending_tasks import ACTIVE_SSE_CONVERSATION_ID
                conv_ctx_token = ACTIVE_SSE_CONVERSATION_ID.set(normalized_id)
                try:
                    async for event in graph.astream_events(initial_state, version="v2"):
                        if isinstance(event, dict) and event.get("event") in forwarded_events:
                            await queue.put(event)
                except asyncio.CancelledError:
                    logger.info("Graph execution stream cancelled by client request")
                    await queue.put({"__cancelled__": True})
                    # Do not raise or queue; exit cleanly
                except Exception as e:
                    await queue.put(e)
                finally:
                    ACTIVE_SSE_CONVERSATION_ID.reset(conv_ctx_token)
                    await queue.put(None)
                    # Check and evaluate any active running webview session for this thread
                    try:
                        from db.models import WebViewAutomationSession
                        from tools.webview_browser import evaluate_webview_session
                        with get_db_session() as db_session:
                            active_session = (
                                db_session.query(WebViewAutomationSession)
                                .filter_by(conversation_id=normalized_id, status="running")
                                .first()
                            )
                            if active_session:
                                create_background_task(evaluate_webview_session(active_session.id))
                    except Exception as ex:
                        logger.error("Failed to trigger webview session evaluation", error=str(ex))

            producer_task = create_background_task(producer())
            keepalive_task = create_background_task(keepalive())
            turn = ActiveStreamTurn(
                producer_task=producer_task,
                persist_once=_persist_once,
                release_once=_release_once,
                persisted_getter=_is_persisted,
                stream_generation=payload.stream_generation,
                phase=TurnPhase.PRODUCING,
                thread_id=normalized_id,
            )
            lock = _get_active_tasks_lock()
            async with lock:
                # A second /chat/message on the same thread must cancel the
                # previous unfinished turn before the last-wins overwrite,
                # otherwise the first producer becomes unregistered and can
                # never be stopped (leaks its semaphore slot + token spend).
                previous = ACTIVE_STREAM_TASKS.get(normalized_id)
                if previous is not None and not previous.done():
                    previous.cancel()
                ACTIVE_STREAM_TASKS[normalized_id] = turn

            def _on_task_done(_):
                if ACTIVE_STREAM_TASKS.get(normalized_id) is turn:
                    ACTIVE_STREAM_TASKS.pop(normalized_id, None)

            producer_task.add_done_callback(_on_task_done)

            aborted = False
            try:
                while True:
                    event = await queue.get()
                    if event is keepalive_sentinel:
                        yield ": keep-alive\n\n"
                        continue
                    if event is None:
                        break
                    if isinstance(event, dict) and event.get("__cancelled__"):
                        aborted = True
                        yield f"data: {json.dumps({'type': 'thread_stopped', 'thread_id': payload.thread_id})}\n\n"
                        break
                    if isinstance(event, Exception):
                        logger.error("Error in graph execution stream", error=str(event))
                        yield f"data: {json.dumps({'type': 'error', 'message': str(event)})}\n\n"
                        break

                    kind = event.get("event")
                    node = event.get("metadata", {}).get("langgraph_node")
                    if kind == "on_chat_model_stream":
                        # Only stream tokens from the chatbot node to the client.
                        # Suppress internal supervisor classification JSON or intermediate prompts.
                        if node and node != "chatbot":
                            continue
                        chunk = event.get("data", {}).get("chunk")
                        if chunk and chunk.content:
                            content = chunk.content
                            content_str = ""
                            if isinstance(content, list):
                                for item in content:
                                    if isinstance(item, str):
                                        content_str += item
                                    elif isinstance(item, dict):
                                        content_str += item.get("text", "")
                                    elif hasattr(item, "text"):
                                        content_str += item.text
                                    elif hasattr(item, "get") and "text" in item:
                                        content_str += item.get("text")
                            elif isinstance(content, str):
                                content_str = content
                            else:
                                content_str = str(content)

                            if content_str:
                                full_response += content_str
                                yield f"data: {json.dumps({'type': 'content', 'delta': content_str})}\n\n"
                    elif kind == "on_tool_start":
                        tool_name = event.get("name")
                        tool_input = dict(event.get("data", {}).get("input", {}) or {})
                        if tool_name == "liquid_decision":
                            from tools.liquid_decision import sanitize_liquid_decision_call_input
                            tool_input = sanitize_liquid_decision_call_input(tool_input)
                            run_id = str(event.get("run_id") or "").strip()
                            if normalized_id and run_id:
                                tool_input["conversation_id"] = f"{normalized_id}_ld_{run_id}"
                        elif tool_name == "webview_browser" or tool_name.startswith("device_"):
                            import tools.pending_tasks
                            conv_id = tool_input.get("conversation_id")
                            if conv_id:
                                task_token = str(uuid.uuid4())
                                tools.pending_tasks.LAST_TOOL_START_TOKENS[conv_id] = task_token
                                tool_input["conversation_id"] = f"{conv_id}_{task_token}"
                        try:
                            input_str = json.dumps(tool_input)
                        except Exception:
                            input_str = str(tool_input)
                        escaped_input = (
                            input_str.replace('\\', '\\\\')
                            .replace('"', '\\"')
                            .replace('<', '\\u003c')
                            .replace('>', '\\u003e')
                        )
                        tool_start_tag = f'<call:{tool_name} input="{escaped_input}">'
                        full_response += tool_start_tag
                        yield f"data: {json.dumps({'type': 'content', 'delta': tool_start_tag})}\n\n"
                    elif kind == "on_tool_end":
                        tool_name = event.get("name")
                        tool_output = event.get("data", {}).get("output", "")
                        if not isinstance(tool_output, str):
                            try:
                                tool_output = json.dumps(tool_output)
                            except Exception:
                                tool_output = str(tool_output)
                        # Simulate SSE emission when Google Workspace tool blocked due to auth_required
                        if "Google Workspace not connected" in tool_output or "auth_required" in tool_output:
                            yield f"data:{json.dumps({'type': 'auth_required', 'provider': 'google'})}\n\n"
                        tool_end_tag = f'{tool_output}</call:{tool_name}>'
                        full_response += tool_end_tag
                        yield f"data: {json.dumps({'type': 'content', 'delta': tool_end_tag})}\n\n"
            except asyncio.CancelledError:
                logger.info("SSE generator cancelled by client disconnect. Agent will continue running in the background.")
                # T6: disconnect must not drop the turn — shielded persist
                # before propagating the cancellation.
                await turn.persist_once("client-disconnect")
                raise
            finally:
                # We let the producer_task continue running to completion in the background
                # so the agent can finish processing and write the result to the database.
                logger.info("SSE generator finished", thread_id=normalized_id)
                keepalive_task.cancel()
                # Release semaphore as soon as streaming is complete so new streams
                # can start while post-processing (DB writes, title generation) happens.
                _release_once("streaming-complete")
                if turn.phase == TurnPhase.PRODUCING:
                    turn.transition_to(TurnPhase.FINALIZING)
                if producer_task is not None and producer_task.done() and ACTIVE_STREAM_TASKS.get(normalized_id) is turn:
                    ACTIVE_STREAM_TASKS.pop(normalized_id, None)

            if not aborted:
                # Success path: update the owned Experience row by ID (never the
                # "latest" row). Shielded so a late disconnect cannot drop it.
                await turn.persist_once("stream-complete")
                turn.release_once("stream-complete")

                # Retain turn in eval-only memory store if this is an eval thread
                if is_eval and full_response:
                    turn_pair = [
                        HumanMessage(content=initial_message),
                        AIMessage(content=full_response),
                    ]
                    _EVAL_THREAD_HISTORY.setdefault(eval_key, []).extend(turn_pair)
                    if eval_key != normalized_id:
                        _EVAL_THREAD_HISTORY[normalized_id] = _EVAL_THREAD_HISTORY[eval_key]

                # Generate a dynamic title if thread title is absent
                if not thread_title or thread_title == "New Chat":
                    if is_eval:
                        new_title = payload.message.strip()[:30] or "Chat"
                    else:
                        response = await asyncio.to_thread(get_title, initial_message)
                        new_title = str(response.content) if hasattr(response, "content") else str(response)
                        await asyncio.to_thread(_update_thread_title_sync, thread_uuid, new_title)
                    title_to_send = new_title
                else:
                    title_to_send = thread_title

                # Send final completed event
                yield f"data: {json.dumps({'type': 'done', 'thread_title': title_to_send or 'New Chat', 'agent': thread_agent})}\n\n"
            else:
                await turn.persist_once("owner-abort-consumer")
                turn.release_once("owner-abort-consumer")
        except BaseException:
            # Release the semaphore exactly once if streaming failed before
            # the inner finally above (e.g. setup failure, GeneratorExit on
            # close, or any other unexpected error), and make a best-effort
            # shielded persist attempt on error paths (no-op if the turn was
            # already persisted). Never yields — safe under GeneratorExit.
            _release_once("error-handler")
            try:
                await _persist_once("error-path")
            except BaseException:
                pass
            if turn is not None and turn.phase != TurnPhase.RELEASED:
                if turn.phase != TurnPhase.ERROR:
                    turn.transition_to(TurnPhase.ERROR)
                turn.release_once("error-handler")
            if producer_task is not None and producer_task.done() and ACTIVE_STREAM_TASKS.get(normalized_id) is turn:
                ACTIVE_STREAM_TASKS.pop(normalized_id, None)
            raise

    return StreamingResponse(
        sse_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "Content-Type": "text/event-stream",
            "X-Accel-Buffering": "no",
        },
    )


@app.post("/chat/threads/branch", dependencies=[Depends(verify_api_key)])
def branch_thread(payload: BranchPayload):
    try:
        parent_id = normalize_thread_id(payload.parent_thread_id)
        new_id = normalize_thread_id(payload.new_thread_id)
        with get_db_session() as session:
            client = DBClient(session)
            try:
                parent_conv = session.query(Conversation).filter_by(id=parent_id).first()
            except Exception:
                parent_conv = None

            if not parent_conv:
                raise HTTPException(status_code=404, detail="Parent thread not found")
            
            new_conv = Conversation(id=new_id, title=payload.title[:255], agent=parent_conv.agent, source=parent_conv.source)
            session.add(new_conv)
            session.flush()
            
            experiences = client.get_conversation_history(parent_id)
            target_exp_id = payload.upto_message_id.replace("usr-", "").replace("ast-", "")
            
            found_target = False
            for exp in experiences:
                new_exp = Experience(
                    id=str(uuid.uuid4()),
                    conversation_id=new_id,
                    user_query=exp.user_query,
                    agent_response=exp.agent_response,
                    eval_score=exp.eval_score,
                    eval_reason=exp.eval_reason,
                    created_at=exp.created_at,
                    consolidated=exp.consolidated
                )
                session.add(new_exp)
                if str(exp.id) == target_exp_id:
                    found_target = True
                    break
            
            if not found_target:
                raise HTTPException(status_code=404, detail="Message not found in parent thread")
            
            return {"status": "success"}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/chat/threads/{thread_id}/truncate", dependencies=[Depends(verify_api_key)])
def truncate_thread(thread_id: str, payload: TruncatePayload):
    normalized_id = normalize_thread_id(thread_id)
    try:
        with get_db_session() as session:
            target_exp_id = payload.upto_message_id.replace("usr-", "").replace("ast-", "")
            try:
                target_exp = session.query(Experience).filter_by(id=target_exp_id, conversation_id=normalized_id).first()
            except Exception:
                target_exp = None
            if not target_exp:
                raise HTTPException(status_code=404, detail="Message not found in thread")
            # Capture cutoff before deletes (avoid read-after-delete on expired object).
            target_created_at = target_exp.created_at
            threshold_ms = int(target_created_at.replace(tzinfo=timezone.utc).timestamp() * 1000)

            session.query(Experience).filter(
                Experience.conversation_id == normalized_id,
                Experience.created_at >= target_created_at
            ).delete(synchronize_session=False)

            # Prune sync rows at/after the cut so a later sync_pull cannot
            # resurrect truncated messages (wayfinder T4, issue #252).
            # SyncMessage.created_at is epoch-ms while Experience.created_at
            # is naive UTC datetime (T3 rule), hence the conversion.
            session.query(SyncMessage).filter(
                SyncMessage.conversation_id == normalized_id,
                SyncMessage.created_at >= threshold_ms
            ).delete(synchronize_session=False)

            conv = session.query(Conversation).filter_by(id=normalized_id).first()
            if conv:
                conv.updated_at = utcnow_naive()

            return {"status": "success"}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/chat/threads/{thread_id}/stop", dependencies=[Depends(verify_api_key)])
async def stop_thread(
    thread_id: str,
    payload: StopPayload | None = None,
    stream_generation: int | None = None,
):
    normalized_id = normalize_thread_id(thread_id)

    body_gen = None
    if payload is not None:
        if (
            payload.stream_generation is not None
            and payload.streamGeneration is not None
            and payload.stream_generation != payload.streamGeneration
        ):
            raise HTTPException(status_code=400, detail="Conflicting stream_generation values")
        body_gen = (
            payload.stream_generation
            if payload.stream_generation is not None
            else payload.streamGeneration
        )

    if body_gen is not None and stream_generation is not None and body_gen != stream_generation:
        raise HTTPException(status_code=400, detail="Conflicting stream_generation values")

    target_generation = body_gen if body_gen is not None else stream_generation

    lock = _get_active_tasks_lock()
    async with lock:
        turn = ACTIVE_STREAM_TASKS.get(normalized_id)
        if turn is None or turn.done():
            ACTIVE_STREAM_TASKS.pop(normalized_id, None)
            return {"status": "idle", "thread_id": thread_id}

        if (
            target_generation is not None
            and turn.stream_generation is not None
            and target_generation != turn.stream_generation
        ):
            return {"status": "idle", "thread_id": thread_id}

        ACTIVE_STREAM_TASKS.pop(normalized_id, None)

    turn.cancel()
    try:
        try:
            await asyncio.wait_for(asyncio.shield(turn.producer_task), timeout=10.0)
        except (asyncio.CancelledError, asyncio.TimeoutError):
            pass
        except Exception:
            pass

        poll_interval = 0.05
        max_wait = 3.0
        elapsed = 0.0
        while not turn.is_persisted() and elapsed < max_wait:
            await asyncio.sleep(poll_interval)
            elapsed += poll_interval

        await turn.persist_once("owner-abort")
    finally:
        turn.release_once("owner-abort")

    logger.info("Thread streaming stopped by owner", thread_id=normalized_id)
    return {"status": "stopped", "thread_id": thread_id}


class ClientOAuthPayload(BaseModel):
    conversation_id: str
    access_token: str
    refresh_token: str = ""
    expiry: str = ""
    scopes: list[str] = []

@app.post("/oauth/token", dependencies=[Depends(verify_api_key)])
def store_oauth_token(payload: ClientOAuthPayload):
    """Receives Google OAuth tokens from the mobile app client and stores them.

    Credentials are Owner-scoped (single tenant), so no Conversation row is
    created or needed. The Vela agent tools read the same Owner row to access
    Google Workspace APIs (Gmail, Calendar, Drive) on behalf of the user.
    """
    logger.info("Storing OAuth tokens from mobile client", conversation_id=payload.conversation_id)
    try:
        with get_db_session() as session:
            client = DBClient(session)
            token_data = {
                "access_token": payload.access_token,
                "refresh_token": payload.refresh_token,
                "expiry": payload.expiry,
                "scopes": payload.scopes,
            }
            client.store_owner_oauth_tokens("google", token_data)

        logger.info("OAuth tokens stored successfully")
        return {"status": "success", "provider": "google"}
    except Exception as e:
        logger.error("Failed to store OAuth tokens", error=str(e))
        raise HTTPException(status_code=500, detail=str(e))


class RevokePayload(BaseModel):
    conversation_id: str

@app.post("/oauth/token/revoke", dependencies=[Depends(verify_api_key)])
def revoke_oauth_token(payload: RevokePayload):
    """Revokes Google OAuth credentials for the Owner.

    Clears the Owner row and the legacy conversation-scoped google rows, so
    the one-time migration cannot resurrect revoked credentials on restart.
    """
    logger.info("Revoking OAuth tokens", conversation_id=payload.conversation_id)
    try:
        with get_db_session() as session:
            from db.models import OAuthToken, OwnerOAuthToken
            session.query(OwnerOAuthToken).filter_by(provider="google").delete()
            session.query(OAuthToken).filter_by(provider="google").delete(synchronize_session=False)
        logger.info("OAuth tokens revoked successfully")
        return {"status": "success"}
    except Exception as e:
        logger.error("Failed to revoke OAuth tokens", error=str(e))
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/oauth/token/status", dependencies=[Depends(verify_api_key)])
def get_oauth_status(conversation_id: str = Query(default=None)):
    """Returns Google OAuth connection status for the Owner.

    Credentials are Owner-scoped, so ``conversation_id`` is accepted only for
    client compatibility and does not select the row.

    Returns:
        ``{"connected": true/false}`` plus, when connected:
        ``user`` (name, email, picture), ``access_token``, ``refresh_token``,
        ``id_token``, and ``expires_at``.
    """
    try:
        with get_db_session() as session:
            dbc = DBClient(session)

            token_data = dbc.get_owner_oauth_tokens("google")

            if not token_data:
                return {"connected": False}

            user_info = token_data.get("user_info", {})

            result = {
                "connected": True,
                "user": {
                    "name": user_info.get("name", "Google User"),
                    "email": user_info.get("email", ""),
                    "picture": user_info.get("picture", ""),
                },
                "access_token": "[REDACTED]" if token_data.get("access_token") else "",
                "refresh_token": "[REDACTED]" if token_data.get("refresh_token") else "",
                "id_token": "[REDACTED]" if token_data.get("id_token") else "",
                "expires_at": token_data.get("expiry", ""),
            }
            return result
    except Exception as e:  # noqa: BLE001
        logger.error("Failed to check OAuth token status", error=str(e))
        return {"connected": False}


class OAuthAuthorizeStartPayload(BaseModel):
    redirect_uri: str = "vela-client://oauth/callback"


_DEFAULT_OAUTH_START_PAYLOAD = OAuthAuthorizeStartPayload()
_oauth_request_tokens: dict[str, dict] = {}
_oauth_tokens_lock = threading.Lock()
OAUTH_REQUEST_TOKEN_TTL_SECONDS = 300


def _clean_expired_oauth_tokens(now: float) -> None:
    with _oauth_tokens_lock:
        expired = [
            t
            for t, data in list(_oauth_request_tokens.items())
            if now - data.get("created_at", 0) > OAUTH_REQUEST_TOKEN_TTL_SECONDS
        ]
        for t in expired:
            _oauth_request_tokens.pop(t, None)


@app.post("/oauth/google/authorize/start", dependencies=[Depends(verify_api_key)])
def oauth_google_authorize_start(
    payload: OAuthAuthorizeStartPayload = _DEFAULT_OAUTH_START_PAYLOAD,
):
    """Preflight endpoint to initiate mobile/client OAuth without exposing API key in URL query strings.

    Validates API key via Authorization header, creates a short-lived (5 min) single-use
    opaque request token bound to redirect_uri, and returns the authorize URL embedding that token.
    """
    now = time.time()
    _clean_expired_oauth_tokens(now)
    token = secrets.token_urlsafe(32)
    redirect_uri = payload.redirect_uri or "vela-client://oauth/callback"
    with _oauth_tokens_lock:
        _oauth_request_tokens[token] = {
            "created_at": now,
            "redirect_uri": redirect_uri,
        }
    authorize_url = f"/oauth/google/authorize?request_token={token}"
    return {
        "status": "ok",
        "request_token": token,
        "authorize_url": authorize_url,
    }


@app.get("/oauth/google/authorize")
def oauth_google_authorize(
    request_token: Optional[str] = Query(None),
):
    """Mobile client OAuth entry point.

    Called by the Vela client via ``WebBrowser.openAuthSessionAsync``.
    Consumes single-use opaque request token minted by ``/oauth/google/authorize/start``.
    """
    logger.info("Google OAuth authorize endpoint called")

    if not request_token:
        logger.warning("OAuth authorize called without request_token")
        raise HTTPException(status_code=401, detail="Missing OAuth request token")

    now = time.time()
    _clean_expired_oauth_tokens(now)
    with _oauth_tokens_lock:
        token_data = _oauth_request_tokens.pop(request_token, None)
    if not token_data or (now - token_data.get("created_at", 0) > OAUTH_REQUEST_TOKEN_TTL_SECONDS):
        logger.warning("Invalid or expired OAuth request token")
        raise HTTPException(status_code=401, detail="Invalid or expired OAuth request token")

    redirect_uri = token_data.get("redirect_uri", "vela-client://oauth/callback")

    # Encode state: client redirect_uri only. Credentials are Owner-scoped,
    # so no conversation id belongs in the OAuth state.
    state_data = base64.urlsafe_b64encode(
        json.dumps({
            "ruri": redirect_uri,
        }).encode()
    ).decode()

    client_config = {
        "web": {
            "client_id": config.get(env_keys.GOOGLE_CLIENT_ID, ""),
            "client_secret": config.get(env_keys.GOOGLE_CLIENT_SECRET, ""),
            "auth_uri": "https://accounts.google.com/o/oauth2/auth",
            "token_uri": "https://oauth2.googleapis.com/token",
        }
    }

    backend_redirect_uri = config.get(env_keys.GOOGLE_REDIRECT_URI,
        "http://localhost:8000/oauth/callback",
    )

    # PKCE is disabled on purpose: this is a confidential web-client flow where
    # the server exchanges the code with its client_secret. The callback performs
    # a manual token exchange that never sends a code_verifier, so auto-generating
    # one here would make Google reject the exchange with a 400.
    flow_cls = Flow
    if flow_cls is None:
        from google_auth_oauthlib.flow import Flow as flow_cls
    flow = flow_cls.from_client_config(
        client_config,
        scopes=SCOPES,
        redirect_uri=backend_redirect_uri,
        autogenerate_code_verifier=False,
    )
    authorization_url, _ = flow.authorization_url(
        access_type="offline",
        include_granted_scopes="true",
        state=state_data,
        prompt="consent",
    )

    logger.info("Redirecting to Google OAuth", url=authorization_url[:80] + "...")
    return responses.RedirectResponse(authorization_url)


@app.get("/oauth/login")
def oauth_login(chat_id: int):
    """Legacy Telegram OAuth entry point — kept for backward compatibility."""
    logger.info("Generating Google OAuth login URL (legacy)", chat_id=chat_id)
    client_config = {
        "web": {
            "client_id": config.get(env_keys.GOOGLE_CLIENT_ID, "mock_id"),
            "client_secret": config.get(env_keys.GOOGLE_CLIENT_SECRET, "mock_secret"),
            "auth_uri": "https://accounts.google.com/o/oauth2/auth",
            "token_uri": "https://oauth2.googleapis.com/token"
        }
    }
    flow_cls = Flow
    if flow_cls is None:
        from google_auth_oauthlib.flow import Flow as flow_cls
    flow = flow_cls.from_client_config(
        client_config,
        scopes=SCOPES,
        redirect_uri=config.get(env_keys.GOOGLE_REDIRECT_URI, "http://localhost:8000/oauth/callback"),
        autogenerate_code_verifier=False,
    )
    authorization_url, state = flow.authorization_url(
        access_type="offline",
        include_granted_scopes="true",
        state=str(chat_id)
    )
    return responses.RedirectResponse(authorization_url)


@app.get("/oauth/callback")
def oauth_callback(code: str, state: str):
    """Google OAuth callback — exchanges auth code for real tokens.

    Handles two state formats:
    1. **Mobile client flow** (new): base64-encoded JSON with ``ruri`` (older
       in-flight states may also carry ``cid``, which is now ignored).
       After storing tokens, redirects to the client's custom scheme URI.
    2. **Telegram flow** (legacy): plain ``chat_id`` integer.
       After storing tokens, renders a success HTML page.
    """
    logger.info("Google OAuth callback received")

    # ── Try to decode state as the new JSON format ──
    conversation_id = None
    redirect_uri = None
    is_client_flow = False
    try:
        decoded = base64.urlsafe_b64decode(state.encode()).decode()
        parsed = json.loads(decoded)
        conversation_id = parsed.get("cid")
        redirect_uri = parsed.get("ruri")
        is_client_flow = True
        logger.info("Decoded mobile client state", conversation_id=conversation_id)
    except Exception:
        logger.info("State is not JSON — treating as legacy telegram chat_id")

    # ── Fallback to legacy Telegram flow ──
    if not is_client_flow:
        try:
            telegram_chat_id = int(state)
            logger.info("Legacy Telegram OAuth callback", chat_id=telegram_chat_id)
            conversation_id = db.get_or_create_conversation(telegram_chat_id)
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid state parameter")

    # ── Exchange the authorization code for real tokens ──
    client_id = config.get(env_keys.GOOGLE_CLIENT_ID)
    client_secret = config.get(env_keys.GOOGLE_CLIENT_SECRET)
    backend_redirect_uri = config.get(env_keys.GOOGLE_REDIRECT_URI,
        "http://localhost:8000/oauth/callback",
    )

    if not client_id or not client_secret:
        logger.error("GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET not configured")
        if redirect_uri:
            return responses.RedirectResponse(
                f"{redirect_uri}?status=error&message=Server+not+configured"
            )
        return responses.HTMLResponse(
            "<html><body><h1>Configuration Error</h1><p>Google OAuth is not configured.</p></body></html>",
            status_code=500,
        )

    # Deferred to first OAuth use: importing httpx at cold start pulls
    # httpx._main -> rich/click/pygments (~200ms+). Cost lands on first
    # OAuth callback only; sys.modules caches it after that.
    import httpx
    from httpx import HTTPStatusError

    try:
        token_response = httpx.post(
            "https://oauth2.googleapis.com/token",
            data={
                "code": code,
                "client_id": client_id,
                "client_secret": client_secret,
                "redirect_uri": backend_redirect_uri,
                "grant_type": "authorization_code",
            },
            timeout=30,
        )
        token_response.raise_for_status()
        google_tokens = token_response.json()
        logger.info("Token exchange successful")
    except HTTPStatusError as e:
        # Include the response body — it carries the real Google error reason
        # (e.g. invalid_grant, redirect_uri_mismatch) that the exception alone hides.
        body = e.response.text if e.response is not None else ""
        logger.error(
            "Token exchange failed",
            error=str(e),
            status_code=e.response.status_code if e.response is not None else None,
            response_body=body[:500],
        )
        if redirect_uri:
            return responses.RedirectResponse(
                f"{redirect_uri}?status=error&message=Token+exchange+failed"
            )
        return responses.HTMLResponse(
            f"<html><body><h1>Token Exchange Failed</h1><p>{str(e)}</p></body></html>",
            status_code=500,
        )
    except Exception as e:
        logger.error("Token exchange failed", error=str(e))
        if redirect_uri:
            return responses.RedirectResponse(
                f"{redirect_uri}?status=error&message=Token+exchange+failed"
            )
        return responses.HTMLResponse(
            f"<html><body><h1>Token Exchange Failed</h1><p>{str(e)}</p></body></html>",
            status_code=500,
        )

    access_token = google_tokens.get("access_token", "")
    refresh_token = google_tokens.get("refresh_token", "")
    expires_in = google_tokens.get("expires_in", 3600)
    id_token_jwt = google_tokens.get("id_token", "")

    # Calculate absolute expiry (normalized to naive UTC)
    expiry = to_naive_utc(datetime.now(timezone.utc) + timedelta(seconds=int(expires_in))).isoformat()

    # ── Fetch user info from Google's userinfo endpoint ──
    user_info = {}
    try:
        user_resp = httpx.get(
            "https://www.googleapis.com/oauth2/v2/userinfo",
            headers={"Authorization": f"Bearer {access_token}"},
            timeout=10,
        )
        if user_resp.status_code == 200:
            user_info = user_resp.json()
            logger.info("Fetched Google user info", email=user_info.get("email"))
    except Exception as e:
        logger.error("Failed to fetch user info", error=str(e))

    # ── Store tokens in database ──
    raw_granted_scope = google_tokens.get("scope")
    granted_scopes = (
        raw_granted_scope.split()
        if isinstance(raw_granted_scope, str) and raw_granted_scope.strip()
        else []
    )
    token_record = {
        "access_token": access_token,
        "refresh_token": refresh_token,
        "expiry": expiry,
        "scopes": granted_scopes,
        "id_token": id_token_jwt,
        "user_info": user_info,
    }

    try:
        stored = db.store_owner_oauth_tokens("google", token_record)
        if stored is False:
            error_message = "store_owner_oauth_tokens returned False"
            raise RuntimeError(error_message)
    except HTTPException:
        raise
    except Exception as e:
        logger.error("Failed to store OAuth tokens", error=str(e))
        raise HTTPException(status_code=500, detail="Failed to store OAuth tokens") from e
    logger.info("OAuth tokens stored")

    # ── Redirect back to client (mobile flow) ──
    if redirect_uri:
        params = urllib.parse.urlencode({
            "status": "success",
        })
        client_redirect = f"{redirect_uri}?{params}"
        logger.info("Redirecting back to mobile client", url=client_redirect)
        return responses.RedirectResponse(client_redirect)

    # ── Legacy Telegram flow: show success HTML ──
    html_content = """
    <html>
        <head>
            <style>
                body { font-family: sans-serif; display: flex; justify-content: center; align-items: center; height: 100vh; background-color: #1e1e2e; color: #cdd6f4; }
                .card { background: #313244; padding: 2rem; border-radius: 12px; box-shadow: 0 4px 6px rgba(0,0,0,0.1); text-align: center; }
                h1 { color: #a6e3a1; }
            </style>
        </head>
        <body>
            <div class="card">
                <h1>Authorization Successful!</h1>
                <p>Gmail and Google Calendar have been successfully linked to Vela.</p>
                <p>You can close this tab now and return to Telegram.</p>
            </div>
        </body>
    </html>
    """
    return responses.HTMLResponse(content=html_content)

@app.post("/webhooks/telegram")
async def telegram_webhook(request: Request, background_tasks: BackgroundTasks):
    logger.info("Telegram webhook endpoint triggered")
    payload = await request.json()
    background_tasks.add_task(telegram_gateway.handle_update, payload)
    return {"status": "processed", "result": "Task scheduled in background"}


@app.post("/webhooks/carbonvoice")
async def carbonvoice_webhook(request: Request):
    logger.info("Carbon Voice webhook endpoint triggered")
    content_type = request.headers.get("content-type", "")
    payload = {}
    audio_bytes = None
    audio_filename = None
    audio_mime_type = None

    if "application/json" in content_type:
        try:
            payload = await request.json()
        except Exception as e:
            logger.error("Failed to parse JSON body", error=str(e))
            raise HTTPException(status_code=400, detail="Invalid JSON body")
    elif "multipart/form-data" in content_type or "application/x-www-form-urlencoded" in content_type:
        try:
            form_data = await request.form()
            for key, value in form_data.items():
                if isinstance(value, str):
                    payload[key] = value
            
            file_field = form_data.get("file") or form_data.get("audio") or form_data.get("media")
            if file_field and hasattr(file_field, "file"):
                audio_bytes = await file_field.read()
                audio_filename = file_field.filename
                audio_mime_type = file_field.content_type
        except Exception as e:
            logger.error("Failed to parse form data", error=str(e))
            raise HTTPException(status_code=400, detail="Invalid form data") from e
    else:
        try:
            raw_body = await request.body()
            payload = {"text": raw_body.decode("utf-8")}
        except Exception:
            pass

    auth_header = request.headers.get("authorization")
    from gateway.carbonvoice import CarbonVoiceGateway
    gateway = CarbonVoiceGateway(db)
    result = await gateway.handle_webhook(
        payload=payload,
        audio_file_bytes=audio_bytes,
        audio_filename=audio_filename,
        audio_mime_type=audio_mime_type,
        auth_header=auth_header
    )
    return result
class WebViewResponsePayload(BaseModel):
    conversation_id: str
    status: str
    result: str

@app.post("/chat/webview/response", dependencies=[Depends(verify_api_key)])
async def submit_webview_response(payload: WebViewResponsePayload):
    # T8 multi-worker: local PENDING_TASKS first, DB mailbox fallback so a
    # response landing on a different worker is accepted (no 404) and picked
    # up by the waiting worker's poll. Still 404s when no waiter exists.
    from tools.pending_tasks import submit_cross_worker_response
    key = await asyncio.to_thread(
        submit_cross_worker_response,
        payload.conversation_id, payload.status, payload.result
    )
    if key:
        pending_tasks = get_pending_tasks()
        if key in pending_tasks:
            _safe_set_event(pending_tasks[key])
        logger.info("Received WebView response for task", conversation_id=payload.conversation_id, status=payload.status)
        return {"status": "accepted"}
    else:
        logger.warning("Received WebView response but no pending task found", conversation_id=payload.conversation_id)
        raise HTTPException(status_code=404, detail="No pending task found for this conversation ID")

class DeviceResponsePayload(BaseModel):
    conversation_id: str
    status: str
    result: str
    task_token: Optional[str] = None

@app.post("/chat/device/response", dependencies=[Depends(verify_api_key)])
async def submit_device_response(payload: DeviceResponsePayload):
    # T8 multi-worker: same local-first + DB mailbox fallback as webview.
    from tools.pending_tasks import submit_cross_worker_response
    key = await asyncio.to_thread(
        submit_cross_worker_response,
        payload.conversation_id, payload.status, payload.result,
        task_token=payload.task_token,
    )
    if key:
        pending_tasks = get_pending_tasks()
        if key in pending_tasks:
            _safe_set_event(pending_tasks[key])
        logger.info("Received Device response for task", conversation_id=payload.conversation_id, status=payload.status)
        return {"status": "accepted"}
    else:
        logger.warning("Received Device response but no pending task found", conversation_id=payload.conversation_id)
        raise HTTPException(status_code=404, detail="No pending task found for this conversation ID")


@app.websocket("/ws/omni")
async def omni_websocket_endpoint(websocket: WebSocket, token: str | None = None):
    """Full-duplex real-time omnimodal stream (audio, video, text) via Liquid LFM-Omni."""
    await handle_omni_session(websocket, token)


@app.post("/consolidate", dependencies=[Depends(verify_api_key)])
def trigger_consolidation():
    logger.info("Triggering nightly self-improvement consolidation loop and daily briefing")
    msg = run_self_improvement()
    briefing_result = run_daily_briefing()
    logger.info("Consolidation loop completed", result=msg, briefing=briefing_result)
    return {"status": "success", "consolidation": msg, "briefing": briefing_result}


# ---------------------------------------------------------------------------
# Daily Briefings & Watch List Endpoints
# ---------------------------------------------------------------------------

class WatchItemPayload(BaseModel):
    text: str
    date_hint: Optional[str] = None


@app.get("/api/briefing/config", dependencies=[Depends(verify_api_key)])
def get_briefing_config():
    with get_db_session() as session:
        client = DBClient(session)
        return client.get_briefing_config()


@app.put("/api/briefing/config", dependencies=[Depends(verify_api_key)])
def update_briefing_config(payload: dict):
    with get_db_session() as session:
        client = DBClient(session)
        return client.update_briefing_config(payload)


@app.post("/api/briefings/watch", dependencies=[Depends(verify_api_key)])
def add_watch_item(payload: WatchItemPayload):
    with get_db_session() as session:
        client = DBClient(session)
        return client.add_watch_item(text=payload.text, date_hint=payload.date_hint)


@app.delete("/api/briefings/watch/{item_id}", dependencies=[Depends(verify_api_key)])
def delete_watch_item(item_id: str):
    with get_db_session() as session:
        client = DBClient(session)
        success = client.delete_watch_item(item_id)
        if not success:
            raise HTTPException(status_code=404, detail="Watch item not found")
        return {"status": "ok", "deleted_id": item_id}


@app.get("/api/briefings", dependencies=[Depends(verify_api_key)])
def get_briefings(days: int = Query(14)):
    with get_db_session() as session:
        client = DBClient(session)
        briefings = client.get_briefing_history(days=days)
        return [
            {
                "id": b.id,
                "user_id": b.user_id,
                "date": b.date,
                "summary_text": b.summary_text,
                "sections_json": b.sections_json,
                "created_at": b.created_at.isoformat() if b.created_at else None,
            }
            for b in briefings
        ]


# ---------------------------------------------------------------------------
# Daily check-ins (wayfinder #115)
# ---------------------------------------------------------------------------

class CheckInPayload(BaseModel):
    conversation_id: UUID
    mood: int = Field(ge=1, le=5)
    energy: int = Field(ge=1, le=5)
    win: Optional[str] = None
    carrying: Optional[str] = None
    note: Optional[str] = None
    date: Optional[dt_date] = None
    source: Optional[str] = "android_client"


def _serialize_checkin(c):
    return {
        "id": c.id,
        "conversation_id": c.conversation_id,
        "date": c.date,
        "mood": c.mood,
        "energy": c.energy,
        "win": c.win,
        "carrying": c.carrying,
        "note": c.note,
        "source": c.source,
        "created_at": c.created_at.isoformat() if c.created_at else None,
        "updated_at": c.updated_at.isoformat() if c.updated_at else None,
    }


def _distill_checkin_memory(conversation_id: str, date: str, win: Optional[str], carrying: Optional[str], note: Optional[str]) -> None:
    """Distills salient check-in facts into semantic memory.

    Numeric-only scores stay local; win/carrying/note are saved verbatim.
    Accesses the tool via module attribute so tests can monkeypatch it.
    """
    facts: list[str] = []
    if win and win.strip():
        facts.append(f"Check-in {date}: win - {win.strip()}")
    if carrying and carrying.strip():
        facts.append(f"Check-in {date}: carrying - {carrying.strip()}")
    if note and note.strip():
        facts.append(f"Check-in {date}: note - {note.strip()}")
    if not facts:
        return
    try:
        import tools.memory as memory_tools

        saver = memory_tools.save_user_memory
        func = getattr(saver, "func", None) or saver
        for fact in facts:
            func(conversation_id, fact)
    except Exception as e:
        logger.error("Failed to distill check-in memory", error=str(e))


@app.post("/api/checkins", dependencies=[Depends(verify_api_key)])
def post_checkin(payload: CheckInPayload):
    conversation_id = str(payload.conversation_id)
    checkin_date = payload.date.isoformat() if payload.date else datetime.now(timezone.utc).strftime("%Y-%m-%d")
    with get_db_session() as session:
        client = DBClient(session)
        if not session.query(Conversation).filter_by(id=conversation_id).first():
            client.create_client_conversation(conversation_id=conversation_id)
        checkin = client.upsert_checkin(
            conversation_id=conversation_id,
            date=checkin_date,
            mood=payload.mood,
            energy=payload.energy,
            win=payload.win,
            carrying=payload.carrying,
            note=payload.note,
            source=payload.source or "android_client",
        )
        result = _serialize_checkin(checkin)
    _distill_checkin_memory(conversation_id, checkin_date, payload.win, payload.carrying, payload.note)
    return result


@app.get("/api/checkins", dependencies=[Depends(verify_api_key)])
def list_checkins(conversation_id: Optional[str] = Query(None), days: int = Query(14, ge=1)):
    with get_db_session() as session:
        client = DBClient(session)
        entries = client.get_checkins(conversation_id=conversation_id, days=days)
        return [_serialize_checkin(e) for e in entries]


@app.get("/api/checkins/summary", dependencies=[Depends(verify_api_key)])
def get_checkins_summary(conversation_id: Optional[str] = Query(None), days: int = Query(14, ge=1)):
    with get_db_session() as session:
        client = DBClient(session)
        entries = client.get_checkins(conversation_id=conversation_id, days=days)
        count = len(entries)
        if count == 0:
            return {"count": 0, "summary": "No check-ins in this window yet.", "avg_mood": None, "avg_energy": None}
        avg_mood = round(sum(e.mood for e in entries) / count, 2)
        avg_energy = round(sum(e.energy for e in entries) / count, 2)
        wins = [e.win for e in entries if e.win]
        carrying = [e.carrying for e in entries if e.carrying]
        lines = [f"{count} check-in(s) in the last {days} days. Avg mood {avg_mood}/5, avg energy {avg_energy}/5."]
        if wins:
            lines.append(f"Wins: {'; '.join(wins[:3])}")
        if carrying:
            lines.append(f"Carrying: {'; '.join(carrying[:3])}")
        return {"count": count, "summary": " ".join(lines), "avg_mood": avg_mood, "avg_energy": avg_energy}


# ---------------------------------------------------------------------------
# Tool Proxy and Sync Endpoints for Local LLM Integration
# ---------------------------------------------------------------------------

RATE_LIMIT_STORE = defaultdict(list)

# Optional Redis backing for the tool-proxy rate limiter (wayfinder T8).
# Flag-guarded: REDIS_URL unset (default) keeps the process-local sliding
# window below with zero new infra. Without Redis each worker enforces
# 10 req/min locally, so the cluster-wide effective limit scales with the
# worker count — deploy behind sticky-affinity (or set REDIS_URL) when exact
# global enforcement matters. Redis failures always fall back to local.
_redis_rate_state = {"attempted": False, "client": None}


def _get_redis_client():
    if _redis_rate_state["attempted"]:
        return _redis_rate_state["client"]
    _redis_rate_state["attempted"] = True
    url = config.get(env_keys.REDIS_URL, "")
    if not url:
        return None
    try:
        import redis
        client = redis.Redis.from_url(url, socket_connect_timeout=2, socket_timeout=2)
        client.ping()
        _redis_rate_state["client"] = client
        logger.info("Tool-proxy rate limiting via Redis")
    except Exception as e:
        logger.warning("Redis unavailable, using local rate-limit fallback", error=str(e))
        _redis_rate_state["client"] = None
    return _redis_rate_state["client"]


def check_rate_limit(api_key: str) -> bool:
    rc = _get_redis_client()
    if rc is not None:
        try:
            minute = int(time.time() // 60)
            rkey = f"vela:ratelimit:{api_key}:{minute}"
            count = rc.incr(rkey)
            if count == 1:
                rc.expire(rkey, 65)
            return count <= 10
        except Exception:
            pass  # fall through to the local single-worker fallback
    now = time.time()
    RATE_LIMIT_STORE[api_key] = [t for t in RATE_LIMIT_STORE[api_key] if now - t < 60]
    if len(RATE_LIMIT_STORE[api_key]) >= 10:
        return False
    RATE_LIMIT_STORE[api_key].append(now)
    return True


@app.get("/api/tools/manifest", dependencies=[Depends(verify_api_key)])
def get_tools_manifest(
    response: Response,
    agent_id: str = Query(..., description="The ID of the Agent"),
    conversation_id: Optional[str] = Query(None, description="Optional conversation UUID"),
    has_shizuku: bool = Query(False, description="Whether Shizuku capability is granted on client"),
    permission_tier: Optional[str] = Query(
        None,
        description="Optional device permission tier cap: low, medium, or high",
    ),
):
    from plugins.registry import (
        GWORKSPACE_AGENT_ID,
        GWORKSPACE_TOOL_SCOPES,
        SHIZUKU_AGENT_ID,
        SHIZUKU_TOOL_SET,
    )
    from plugins.service import filter_tools_by_permission_tier
    from utils.auth_gate import resolve_oauth_grant_status

    agent_config = AGENT_REGISTRY.get(agent_id)
    if not agent_config:
        raise HTTPException(status_code=400, detail="Unknown agent_id")

    eligible_names: list[str] = []
    eligible_shizuku: list[str] = []
    grant_cache: dict[tuple[str, ...], bool] = {}
    for name in agent_config.tool_names:
        if name in SHIZUKU_TOOL_SET:
            if has_shizuku:
                eligible_shizuku.append(name)
            continue
        required_scopes = GWORKSPACE_TOOL_SCOPES.get(name)
        if required_scopes is not None:
            if required_scopes not in grant_cache:
                grant_cache[required_scopes] = bool(
                    resolve_oauth_grant_status(required_scopes)["granted"]
                )
            if not grant_cache[required_scopes]:
                continue
        eligible_names.append(name)

    try:
        eligible_names = filter_tools_by_permission_tier(eligible_names, permission_tier)
        eligible_shizuku = filter_tools_by_permission_tier(eligible_shizuku, permission_tier)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if agent_id == GWORKSPACE_AGENT_ID:
        tool_names = eligible_names
    elif agent_id == SHIZUKU_AGENT_ID and has_shizuku:
        tool_names = [*eligible_names[:3], *eligible_shizuku]
    else:
        tool_names = eligible_names[:3]

    manifest_tools = []
    from tools import tools_list
    for name in tool_names:
        t = next((tool for tool in tools_list if tool.name == name), None)
        if t:
            manifest_tools.append({
                "name": t.name,
                "description": t.description,
                "parameters": t.args
            })

    response.headers["Cache-Control"] = "no-store"
    return {
        "tools": manifest_tools,
        "max_tools_hint": 3
    }


@app.get("/api/models/manifest", dependencies=[Depends(verify_api_key)])
@app.get("/api/config/models", dependencies=[Depends(verify_api_key)])
async def get_models_manifest(
    response: Response,
    include_deprecated: bool = Query(False),
    model_format: Optional[str] = Query(None, alias="format", pattern="^(gguf|cact|litertlm|task)$"),
    refresh: bool = Query(False),
):
    """Serve the validated HuggingFace local-model catalog with caching."""
    try:
        manifest = await model_manifest_service.get_manifest(force_refresh=refresh)
    except ModelManifestUnavailableError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    response.headers["Cache-Control"] = "max-age=300"
    response.headers["ETag"] = f'"{manifest.tag}"'
    return filter_manifest(
        manifest,
        include_deprecated=include_deprecated,
        model_format=model_format,
    )


@app.get("/api/config/on-device-model", dependencies=[Depends(verify_api_key)])
async def get_on_device_model_config(
    response: Response,
    model_id: Optional[str] = Query(None),
    refresh: bool = Query(False),
):
    """Serve single-model remote config compatible with `fetchRemoteModelConfig`."""
    try:
        manifest = await model_manifest_service.get_manifest(force_refresh=refresh)
    except ModelManifestUnavailableError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    projected = project_single_model_config(manifest, model_id=model_id)
    if projected is None:
        raise HTTPException(status_code=404, detail=f"Unknown model_id: {model_id}")

    response.headers["Cache-Control"] = "max-age=300"
    response.headers["ETag"] = f'"{manifest.tag}"'
    return projected


class ToolInvokePayload(BaseModel):
    conversation_id: str
    tool_name: str
    arguments: dict = Field(default_factory=dict)
    request_id: str
    decision_consent: bool = False
    agent_id: Optional[str] = None
    has_shizuku: StrictBool = False
    permission_tier: Optional[Literal["low", "medium", "high"]] = Field(
        default=None,
        validation_alias=AliasChoices("permission_tier", "permissionTier"),
    )


def _authorize_tool_agent(payload: ToolInvokePayload) -> Optional[dict]:
    with get_db_session() as session:
        conv = session.query(Conversation).filter_by(id=payload.conversation_id).first()
        conv_agent = conv.agent if conv else None
    if conv_agent is not None and payload.agent_id is not None and conv_agent != payload.agent_id:
        return {
            "request_id": payload.request_id,
            "tool_name": payload.tool_name,
            "status": "error",
            "error": {
                "code": "AGENT_NOT_AUTHORIZED",
                "message": (
                    f"Agent '{payload.agent_id}' does not match conversation agent "
                    f"'{conv_agent}'."
                ),
            },
        }
    calling_agent = conv_agent if conv_agent is not None else payload.agent_id
    if not calling_agent or payload.tool_name not in AGENT_REGISTRY.get_tool_names(calling_agent):
        return {
            "request_id": payload.request_id,
            "tool_name": payload.tool_name,
            "status": "error",
            "error": {
                "code": "AGENT_NOT_AUTHORIZED",
                "message": (
                    f"Agent '{calling_agent or 'unknown'}' is not authorized "
                    f"to invoke '{payload.tool_name}'."
                ),
            },
        }
    return None


@app.post("/api/tools/invoke")
async def invoke_tool(
    payload: ToolInvokePayload,
    api_key: str = Depends(verify_api_key)
):
    if not await asyncio.to_thread(check_rate_limit, api_key):
        raise HTTPException(status_code=429, detail="Rate limit exceeded. Max 10 calls/min.")

    from plugins.registry import GWORKSPACE_TOOL_SCOPES, SHIZUKU_TOOL_SET
    from plugins.service import filter_tools_by_permission_tier
    from tools import tools_list
    from utils.auth_gate import resolve_oauth_grant_status

    t = next((tool for tool in tools_list if tool.name == payload.tool_name), None)
    if not t:
        return {
            "request_id": payload.request_id,
            "tool_name": payload.tool_name,
            "status": "error",
            "error": {
                "code": "UNKNOWN_TOOL",
                "message": f"Tool '{payload.tool_name}' not found."
            }
        }

    if payload.tool_name in SHIZUKU_TOOL_SET:
        auth_error = _authorize_tool_agent(payload)
        if auth_error is not None:
            return auth_error
        if not payload.has_shizuku:
            return {
                "request_id": payload.request_id,
                "tool_name": payload.tool_name,
                "status": "error",
                "error": {
                    "code": "CAPABILITY_REQUIRED",
                    "message": (
                        f"Shizuku capability is required before invoking '{payload.tool_name}'. "
                        "Complete Shizuku setup in Settings -> Shizuku Setup."
                    ),
                },
            }

    if payload.permission_tier is not None and not filter_tools_by_permission_tier(
        [payload.tool_name], payload.permission_tier
    ):
        return {
            "request_id": payload.request_id,
            "tool_name": payload.tool_name,
            "status": "error",
            "error": {
                "code": "PERMISSION_TIER_REQUIRED",
                "message": (
                    f"Tool '{payload.tool_name}' exceeds active "
                    f"permission_tier='{payload.permission_tier}'."
                ),
            },
        }

    required_scopes = GWORKSPACE_TOOL_SCOPES.get(payload.tool_name)
    if required_scopes is not None:
        auth_error = _authorize_tool_agent(payload)
        if auth_error is not None:
            return auth_error
        grant_status = resolve_oauth_grant_status(required_scopes)
        if not grant_status["granted"]:
            missing = ", ".join(grant_status["missing_scopes"])
            return {
                "request_id": payload.request_id,
                "tool_name": payload.tool_name,
                "status": "error",
                "error": {
                    "code": "AUTH_REQUIRED",
                    "message": (
                        "Google Workspace OAuth grant is required before invoking "
                        f"'{payload.tool_name}' (missing scopes: {missing}). "
                        "Connect Google Workspace in Settings -> Connection."
                    ),
                },
            }

    with get_db_session() as session:
        existing = session.query(ToolInvocation).filter_by(request_id=payload.request_id).first()
        if existing:
            if existing.tool_name != payload.tool_name:
                return {
                    "request_id": payload.request_id,
                    "tool_name": payload.tool_name,
                    "status": "error",
                    "error": {
                        "code": "REQUEST_ID_CONFLICT",
                        "message": (
                            f"request_id '{payload.request_id}' is already bound to tool "
                            f"'{existing.tool_name}'."
                        ),
                    },
                }
            if existing.status == "success":
                return {
                    "request_id": existing.request_id,
                    "tool_name": existing.tool_name,
                    "status": "success",
                    "result": existing.result
                }
            else:
                return {
                    "request_id": existing.request_id,
                    "tool_name": existing.tool_name,
                    "status": "error",
                    "error": {
                        "code": "EXECUTION_ERROR",
                        "message": existing.result
                    }
                }

    with get_db_session() as session:
        new_inv = ToolInvocation(
            request_id=payload.request_id,
            tool_name=payload.tool_name,
            status="running"
        )
        session.add(new_inv)

    import contextvars

    from fastapi.concurrency import run_in_threadpool

    from tools.liquid_decision import grant_decision_consent

    status_res = "success"
    error_data = None
    result_str = ""
    invoke_args = dict(payload.arguments or {})
    consent_granted = False
    if payload.tool_name == "liquid_decision":
        arg_consent = invoke_args.pop("decision_consent", False) is True
        invoke_args.pop("conversation_id", None)
        consent_granted = bool(payload.decision_consent or arg_consent)

    try:
        with grant_decision_consent(consent_granted):
            if getattr(t, "func", None) is None and getattr(t, "coroutine", None) is not None:
                ans = await asyncio.wait_for(t.ainvoke(invoke_args), timeout=60.0)
            else:
                ctx = contextvars.copy_context()
                ans = await asyncio.wait_for(
                    run_in_threadpool(ctx.run, t.invoke, invoke_args),
                    timeout=60.0
                )
        if isinstance(ans, dict) and "error" in ans:
            status_res = "error"
            err_val = ans["error"]
            if isinstance(err_val, Exception):
                result_str = str(err_val)
            elif isinstance(err_val, dict) and "message" in err_val:
                result_str = err_val["message"]
            else:
                result_str = str(err_val)
            error_data = {
                "code": "EXECUTION_ERROR",
                "message": result_str
            }
        elif isinstance(ans, Exception):
            status_res = "error"
            result_str = str(ans)
            error_data = {
                "code": "EXECUTION_ERROR",
                "message": result_str
            }
        else:
            result_str = str(ans)
    except asyncio.TimeoutError:
        status_res = "error"
        result_str = "Timeout: tool execution exceeded 60 seconds."
        error_data = {
            "code": "TIMEOUT",
            "message": result_str
        }
    except Exception as e:
        status_res = "error"
        result_str = str(e)
        error_data = {
            "code": "EXECUTION_ERROR",
            "message": result_str
        }

    with get_db_session() as session:
        inv = session.query(ToolInvocation).filter_by(request_id=payload.request_id).first()
        if inv:
            inv.status = status_res
            inv.result = result_str

    with get_db_session() as session:
        conv = session.query(Conversation).filter_by(id=payload.conversation_id).first()
        if conv and conv.source == "android_client":
            sync_msg = SyncMessage(
                id=generate_ulid(),
                conversation_id=payload.conversation_id,
                role="tool",
                content=result_str,
                provider="cloud",
                created_at=int(time.time() * 1000)
            )
            session.add(sync_msg)

    if status_res == "success":
        return {
            "request_id": payload.request_id,
            "tool_name": payload.tool_name,
            "status": "success",
            "result": result_str
        }
    else:
        return {
            "request_id": payload.request_id,
            "tool_name": payload.tool_name,
            "status": "error",
            "error": error_data
        }


class SyncOperation(BaseModel):
    id: str  # ULID
    type: str  # "message"
    conversation_id: str
    payload: dict


class SyncPushPayload(BaseModel):
    operations: list[SyncOperation] = Field(default_factory=list)


def _load_sync_maps(
    session, message_ops: list[SyncOperation]
) -> tuple[dict[str, Conversation], dict[str, SyncMessage]]:
    conv_ids = {op.conversation_id for op in message_ops}
    op_ids = [op.id for op in message_ops]
    conv_by_id: dict[str, Conversation] = {}
    msg_by_id: dict[str, SyncMessage] = {}
    if conv_ids:
        conv_by_id = {
            c.id: c
            for c in session.query(Conversation).filter(Conversation.id.in_(conv_ids)).all()
        }
    for start in range(0, len(op_ids), 500):
        batch = op_ids[start:start + 500]
        msg_by_id.update({
            m.id: m
            for m in session.query(SyncMessage).filter(SyncMessage.id.in_(batch)).all()
        })
    return conv_by_id, msg_by_id


def _apply_sync_message_op(
    session,
    op: SyncOperation,
    conv_by_id: dict[str, Conversation],
    msg_by_id: dict[str, SyncMessage],
) -> tuple[bool, Conversation | None, SyncMessage | None]:
    if not op.conversation_id:
        return False, None, None
    conv = conv_by_id.get(op.conversation_id)
    if conv is not None and conv.source != "android_client":
        return False, None, None

    existing = msg_by_id.get(op.id)
    if existing and existing.conversation_id != op.conversation_id:
        # Global PK collision: the caller's ID already belongs
        # to another conversation — reject, never overwrite
        # or misattribute it (coderabbit #260).
        return False, None, None

    created_conv = None
    if conv is None:
        # Auto-create the conversation for local-first offline sync:
        # a thread created entirely on the device has no backend
        # counterpart until its first flush.
        created_conv = Conversation(
            id=op.conversation_id or str(uuid.uuid4()),
            title="Synced Conversation",
            agent="personal assistant",
            source="android_client",
        )
        session.add(created_conv)

    created_msg = None
    if not existing:
        created_at = op.payload.get("created_at")
        if created_at is None:
            created_at = int(time.time() * 1000)
        created_msg = SyncMessage(
            id=op.id,
            conversation_id=op.conversation_id,
            role=op.payload.get("role", ""),
            content=op.payload.get("content", ""),
            provider=op.payload.get("provider", ""),
            created_at=int(created_at),
        )
        session.add(created_msg)
    else:
        for field in ("content", "role", "provider"):
            if field in op.payload and op.payload[field] is not None:
                setattr(existing, field, op.payload[field])
    return True, created_conv, created_msg


def _sync_push_batch(
    session,
    operations: list[SyncOperation],
    conv_by_id: dict[str, Conversation],
    msg_by_id: dict[str, SyncMessage],
) -> tuple[list[str], list[str], str | None]:
    accepted: list[str] = []
    rejected: list[str] = []
    latest_ulid: str | None = None
    batch_convs = dict(conv_by_id)
    batch_msgs = dict(msg_by_id)

    with session.begin_nested():
        for op in operations:
            if op.type != "message":
                rejected.append(op.id)
                continue
            op_ok, created_conv, created_msg = _apply_sync_message_op(
                session, op, batch_convs, batch_msgs
            )
            if not op_ok:
                rejected.append(op.id)
                continue
            if created_conv is not None:
                batch_convs[created_conv.id] = created_conv
            if created_msg is not None:
                batch_msgs[op.id] = created_msg
            accepted.append(op.id)
            latest_ulid = max(latest_ulid, op.id) if latest_ulid else op.id
        session.flush()

    return accepted, rejected, latest_ulid


def _sync_push_per_item(
    session,
    operations: list[SyncOperation],
    conv_by_id: dict[str, Conversation],
    msg_by_id: dict[str, SyncMessage],
) -> tuple[list[str], list[str], str | None]:
    accepted: list[str] = []
    rejected: list[str] = []
    latest_ulid: str | None = None

    for op in operations:
        if op.type != "message":
            rejected.append(op.id)
            continue
        try:
            # Per-item SAVEPOINT (wayfinder T4, issue #252): a poison op
            # rolls back to here without discarding the rest of the batch,
            # and the client can retry just the rejected ids idempotently.
            # This is a SAVEPOINT, not a commit — the outer get_db_session
            # still owns the single final commit (T3 rule, issue #251).
            with session.begin_nested():
                op_ok, created_conv, created_msg = _apply_sync_message_op(
                    session, op, conv_by_id, msg_by_id
                )
                if op_ok:
                    session.flush()
        except HTTPException:
            raise
        except Exception as e:  # noqa: BLE001 - isolate any poison op without dropping siblings
            logger.error("sync_push rejected poisoned op", op_id=op.id, error=str(e))
            rejected.append(op.id)
            continue

        if op_ok:
            if created_conv is not None:
                conv_by_id[created_conv.id] = created_conv
            if created_msg is not None:
                msg_by_id[op.id] = created_msg
            accepted.append(op.id)
            latest_ulid = max(latest_ulid, op.id) if latest_ulid else op.id
        else:
            rejected.append(op.id)

    return accepted, rejected, latest_ulid


@app.post("/api/sync/push", dependencies=[Depends(verify_api_key)])
def sync_push(payload: SyncPushPayload):
    with get_db_session() as session:
        message_ops = [op for op in payload.operations if op.type == "message"]
        if not message_ops:
            return {
                "accepted": [],
                "rejected": [op.id for op in payload.operations],
                "server_cursor": None,
            }
        conv_by_id, msg_by_id = _load_sync_maps(session, message_ops)
        try:
            accepted, rejected, latest_ulid = _sync_push_batch(
                session, payload.operations, conv_by_id, msg_by_id
            )
        except HTTPException:
            raise
        except Exception as e:  # noqa: BLE001 - fall back to per-item savepoints on any batch error
            logger.warning("sync_push batch failed, falling back to per-item savepoints", error=str(e))
            # Re-load maps after savepoint rollback so fallback never sees
            # expired/rolled-back instances from the aborted batch attempt.
            conv_by_id, msg_by_id = _load_sync_maps(session, message_ops)
            accepted, rejected, latest_ulid = _sync_push_per_item(
                session, payload.operations, conv_by_id, msg_by_id
            )

    return {
        "accepted": accepted,
        "rejected": rejected,
        "server_cursor": latest_ulid
    }


@app.get("/api/sync/pull", dependencies=[Depends(verify_api_key)])
def sync_pull(
    cursor: Optional[str] = Query(None, description="The last known server ULID"),
    limit: int = Query(50, ge=1, le=100, description="The maximum number of items to return"),
    view: Literal["full", "compact"] = Query("full"),
):
    with get_db_session() as session:
        query = (
            session.query(
                SyncMessage.id,
                SyncMessage.conversation_id,
                SyncMessage.role,
                SyncMessage.content,
                SyncMessage.provider,
                SyncMessage.created_at,
            )
            .join(Conversation, SyncMessage.conversation_id == Conversation.id)
            .filter(
                Conversation.source == "android_client",
                SyncMessage.provider != "android_client",
            )
        )

        if cursor:
            query = query.filter(SyncMessage.id > cursor)

        rows = query.order_by(SyncMessage.id.asc()).limit(limit + 1).all()

        has_more = len(rows) > limit
        if has_more:
            rows = rows[:limit]

        latest_ulid = rows[-1][0] if rows else cursor

        operations = []
        for msg_id, conv_id, role, content, provider, created_at in rows:
            projected_content = content
            payload_meta: dict[str, Any] = {}
            if view == "compact" and role == "assistant" and isinstance(content, str):
                projected_content, folded_meta = fold_agent_response(content)
                projected_content, truncated = truncate_text_utf8(
                    projected_content, MAX_COMPACT_FINAL_TEXT_BYTES
                )
                if folded_meta is not None or truncated:
                    payload_meta["folded"] = True
                    payload_meta["full_bytes"] = len(content.encode("utf-8"))
                    if folded_meta is not None:
                        payload_meta["folded_summary"] = folded_meta
                    if truncated:
                        payload_meta["truncated"] = True
            operations.append({
                "id": msg_id,
                "type": "message",
                "conversation_id": conv_id,
                "payload": {
                    "role": role,
                    "content": projected_content,
                    "provider": provider,
                    "created_at": created_at,
                    **payload_meta,
                },
            })

    return JSONResponse({
        "operations": operations,
        "cursor": latest_ulid,
        "has_more": has_more
    })

class TaskRunPayload(BaseModel):
    task_id: str
    title: str
    prompt: str
    agent: str = Field(default="personal assistant")
    has_shizuku: StrictBool = Field(default=False, validation_alias=AliasChoices("has_shizuku", "hasShizuku"))
    permission_tier: Optional[Literal["low", "medium", "high"]] = Field(
        default=None,
        validation_alias=AliasChoices("permission_tier", "permissionTier"),
    )


class DeviceStepEvent(BaseModel):
    id: str
    role: str = "assistant"
    content: Optional[str] = None
    tool_name: Optional[str] = None
    target: Optional[str] = None
    value: Optional[str] = None
    status: str = "executed"
    observation: Optional[str] = None
    timestamp: Optional[int] = None


class DeviceStepsSyncPayload(BaseModel):
    conversation_id: str
    client_sync_id: Optional[str] = None
    events: list[DeviceStepEvent] = Field(default_factory=list, max_length=100)


@app.post("/api/sync/device-steps", dependencies=[Depends(verify_api_key)])
def sync_device_steps(payload: DeviceStepsSyncPayload):
    accepted: list[str] = []
    rejected: list[str] = []

    with get_db_session() as session:
        client = DBClient(session)
        conv = session.query(Conversation).filter_by(id=payload.conversation_id).first()
        if not conv:
            conv = client.create_client_conversation(
                title="Synced Device Steps",
                agent="personal assistant",
                conversation_id=payload.conversation_id,
                source="android_client",
            )
        elif conv.source != "android_client":
            # Raised before any writes: get_db_session rolls the untouched
            # transaction back and re-raises, so FastAPI returns a clean 400
            # with no broken-transaction state left behind.
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cannot sync device steps to non-client conversation",
            )

        event_ids = [ev.id for ev in payload.events if ev.id]
        msg_by_id = {
            m.id: m
            for m in session.query(SyncMessage).filter(SyncMessage.id.in_(event_ids)).all()
        } if event_ids else {}
        tool_by_id = {
            t.request_id: t
            for t in session.query(ToolInvocation).filter(ToolInvocation.request_id.in_(event_ids)).all()
        } if event_ids else {}

        for ev in payload.events:
            if not ev.id:
                rejected.append(ev.id or "missing_id")
                continue

            try:
                # Per-item SAVEPOINT (wayfinder T4, issue #252): same contract
                # as sync_push — one poison event must not discard the batch.
                # SAVEPOINT only; final commit stays with get_db_session (T3).
                with session.begin_nested():
                    # 1. Idempotent upsert into SyncMessage
                    msg_content = ev.content or (
                        f"[{ev.status.upper()}] {ev.tool_name or 'action'}: {ev.observation or ''}"
                    )
                    existing_msg = msg_by_id.get(ev.id)
                    if existing_msg and existing_msg.conversation_id != payload.conversation_id:
                        # Global PK collision across conversations — reject via
                        # the per-item savepoint handler (coderabbit #260).
                        raise ValueError("SyncMessage ID belongs to another conversation")
                    if not existing_msg:
                        created_ts = ev.timestamp or int(datetime.now(timezone.utc).timestamp() * 1000)
                        new_msg = SyncMessage(
                            id=ev.id,
                            conversation_id=payload.conversation_id,
                            role=ev.role or "assistant",
                            content=msg_content,
                            provider="android_client",
                            created_at=int(created_ts),
                        )
                        session.add(new_msg)
                        msg_by_id[ev.id] = new_msg
                    else:
                        existing_msg.content = msg_content

                    # 2. Idempotent upsert into ToolInvocation if tool_name is present
                    if ev.tool_name:
                        existing_tool = tool_by_id.get(ev.id)
                        if not existing_tool:
                            tool_inv = ToolInvocation(
                                request_id=ev.id,
                                tool_name=ev.tool_name,
                                status=ev.status or "executed",
                                result=ev.observation,
                                created_at=utcnow_naive(),
                            )
                            session.add(tool_inv)
                            tool_by_id[ev.id] = tool_inv
                        else:
                            existing_tool.status = ev.status or "executed"
                            existing_tool.result = ev.observation
                    session.flush()
            except HTTPException:
                raise
            except Exception as e:
                logger.error("sync_device_steps rejected poisoned event", event_id=ev.id, error=str(e))
                rejected.append(ev.id)
                continue

            accepted.append(ev.id)

    return {
        "status": "ok",
        "conversation_id": payload.conversation_id,
        "accepted": accepted,
        "rejected": rejected,
        "processed": len(accepted),
    }


@app.post("/api/tasks/run", dependencies=[Depends(verify_api_key)])
async def execute_task_run(payload: TaskRunPayload):
    allowed_agents = [config.identifier for config in AGENT_REGISTRY.list_agents()]
    if payload.agent not in allowed_agents:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported agent: '{payload.agent}'. Supported agents are: {allowed_agents}"
        )
    
    from langchain_core.messages import HumanMessage

    initial_state = {
        "messages": [HumanMessage(content=payload.prompt)],
        "next_node": "supervisor",
        "agent": payload.agent,
        "has_shizuku": payload.has_shizuku is True,
        "permission_tier": payload.permission_tier,
    }
    
    full_text = ""
    try:
        async for event in graph.astream_events(initial_state, version="v2"):
            kind = event.get("event")
            if kind == "on_chat_model_stream":
                chunk = event.get("data", {}).get("chunk")
                if chunk and chunk.content:
                    content = chunk.content
                    content_str = ""
                    if isinstance(content, list):
                        for item in content:
                            if isinstance(item, str):
                                content_str += item
                            elif isinstance(item, dict):
                                content_str += item.get("text", "")
                            elif hasattr(item, "text"):
                                content_str += item.text
                    elif isinstance(content, str):
                        content_str = content
                    else:
                        content_str = str(content)
                    
                    if content_str:
                        full_text += content_str
        
        return {"status": "success", "output": full_text}
    except Exception as e:
        logger.error("Error executing background task flow", error=str(e))
        return {"status": "failed", "output": str(e)}
