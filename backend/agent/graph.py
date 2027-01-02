from __future__ import annotations

import asyncio
import importlib
import json
import re
import threading
from typing import TYPE_CHECKING


from agent.registry import AGENT_REGISTRY
from db.models import Conversation, Experience
from db.session import get_db_session
from utils import config, env_keys
from utils.auth_gate import resolve_oauth_grant_status
from utils.logger import StructuredLogger

if TYPE_CHECKING:
    from agent.state import AgentState

# Deferred so importing agent.graph does not load utils.llm; kept at module
# scope so tests can patch("agent.graph.get_llm").
get_llm = None


def _get_llm(*args, **kwargs):
    if get_llm is not None:
        return get_llm(*args, **kwargs)
    from utils.llm import get_llm as _fn

    return _fn(*args, **kwargs)

logger = StructuredLogger("GraphSupervisor")

async def build_system_prompt(state: AgentState) -> str:
    """Lazy wrapper for ``agent.prompt.build_system_prompt`` (preserves AsyncMock patching)."""
    from agent.prompt import build_system_prompt as _build_system_prompt

    return await _build_system_prompt(state)

_traced_supervisor_node = None
_supervisor_trace_lock = threading.Lock()


def _supervisor_node_impl(state: AgentState) -> dict:  # noqa: C901
    # 1. Load active_skill from database if valid db_conv_id is set
    active_skill = state.get("active_skill")
    db_conv_id = state.get("db_conv_id")
    if db_conv_id and db_conv_id != "conv-123":
        try:
            with get_db_session() as session:
                conv = session.query(Conversation).filter_by(id=db_conv_id).first()
                if conv:
                    active_skill = conv.active_skill
        except Exception:
            pass

    # 2. Format a system classification prompt containing the descriptions of registered skills
    from skills import skills

    skills_with_descriptions = "\n".join([f"- {s.name}: {s.description}" for s in skills])
    skills_list = [s.name for s in skills]

    supervisor_prompt = f"""You are a supervisor that classifies the user's intent regarding skills.
The available skills are:
{skills_with_descriptions}

Currently active skill: {active_skill or 'None'}

Based on the conversation history (with the user's latest input being the last message), decide the user's intent:
1. "activate": The user is asking to start/use/activate one of the available skills. E.g., they ask to brainstorm, start a design, grill them, etc.
2. "deactivate": The user is explicitly asking to stop, exit, cancel, deactivate, or quit the currently active skill. E.g., "stop", "exit", "quit", "cancel".
3. "continue": A skill is currently active, and the user is continuing the conversation within that skill (answering questions, providing feedback for the skill, etc.), and not asking to deactivate or switch skills.
4. "none": No skill is currently active, and the user is not requesting to activate any skill. E.g., they are just having a normal conversation.

You must return ONLY a JSON block containing the fields 'intent' and 'skill_name'. Do not write any explanations or other text.
Allowed intents: "activate", "deactivate", "continue", "none"
Allowed skill_names: {", ".join([f'"{name}"' for name in skills_list])} or null.

Example response format:
{{"intent": "activate", "skill_name": "BrainstormingSkill"}} \n \n
"""

    # 3. Query the LLM
    intent = "none"
    skill_name = None
    parsed = False

    try:
        from langchain_core.messages import SystemMessage

        llm = _get_llm()
        response = llm.invoke([SystemMessage(content=supervisor_prompt)] + list(state["messages"]))
        response_content = response.content.strip()

        # 4. Parse the LLM's response robustly
        json_match = re.search(r"\{.*?\}", response_content, re.DOTALL)
        if json_match:
            data = json.loads(json_match.group(0))
            if "intent" in data:
                intent = data.get("intent")
                skill_name = data.get("skill_name")
                parsed = True
    except RuntimeError as e:
        if (
            "script exhausted" in str(e).lower()
            or type(e).__name__ == "DeterministicE2EError"
            or getattr(e, "is_deterministic_e2e_error", False)
        ):
            raise
        logger.error("Failed to query or parse supervisor LLM classification, falling back to heuristics", error=str(e))
    except Exception as e:
        logger.error("Failed to query or parse supervisor LLM classification, falling back to heuristics", error=str(e))

    # Fallback to heuristic checks if parsing fails or outputs are invalid
    if not parsed or intent not in ["activate", "deactivate", "continue", "none"]:
        from langchain_core.messages import HumanMessage

        user_msg = next((m for m in reversed(state["messages"]) if isinstance(m, HumanMessage)), None)
        user_text = _normalize_content(user_msg.content).lower() if (user_msg and user_msg.content) else ""
        
        if active_skill and any(word in user_text for word in ["stop", "exit", "deactivate", "cancel", "quit"]):
            intent = "deactivate"
            skill_name = None
        else:
            matched_skill = None
            for s in skills:
                name_lower = s.name.lower()
                keyword = s.name.replace("Skill", "").lower()
                if keyword in user_text or name_lower in user_text:
                    matched_skill = s.name
                    break
            
            if matched_skill:
                intent = "activate"
                skill_name = matched_skill
            elif active_skill:
                intent = "continue"
                skill_name = active_skill
            else:
                intent = "none"
                skill_name = None

    # 5. Resolve new_active_skill
    new_active_skill = active_skill
    if intent == "activate":
        new_active_skill = skill_name
    elif intent == "deactivate":
        new_active_skill = None
    elif intent == "none":
        new_active_skill = None
    elif intent == "continue":
        new_active_skill = active_skill

    if new_active_skill not in skills_list:
        new_active_skill = None

    # 6. Update the DB active_skill column if changed
    if db_conv_id and db_conv_id != "conv-123":
        if new_active_skill != active_skill:
            try:
                with get_db_session() as session:
                    conv = session.query(Conversation).filter_by(id=db_conv_id).first()
                    if conv:
                        conv.active_skill = new_active_skill
                        session.commit()
            except Exception:
                pass

    return {"active_skill": new_active_skill, "next_node": "chatbot"}


def _ensure_supervisor_traced():
    """Lazily attach LangSmith tracing to the supervisor node once, thread-safely."""
    global _traced_supervisor_node
    fn = _traced_supervisor_node
    if fn is None:
        with _supervisor_trace_lock:
            fn = _traced_supervisor_node
            if fn is None:
                from langsmith import traceable

                fn = traceable(name="Supervisor")(_supervisor_node_impl)
                _traced_supervisor_node = fn
    return fn


def supervisor_node(state: AgentState) -> dict:
    """Classify user intent for skill activation, lazily attaching LangSmith tracing."""
    return _ensure_supervisor_traced()(state)


def _normalize_content(content) -> str:
    """Normalize LangChain AIMessage content (string, dict, or list of content blocks) to a plain string."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict):
                parts.append(item.get("text", ""))
            elif hasattr(item, "text"):
                parts.append(getattr(item, "text", ""))
            elif hasattr(item, "get") and "text" in item:
                parts.append(item.get("text"))
        return "".join(parts)
    if content is None:
        return ""
    return str(content)


def _filter_gworkspace_tools(allowed_tool_names: list[str], scopes_map: dict[str, tuple[str, ...]]) -> list[str]:
    if not any(name in scopes_map for name in allowed_tool_names):
        return allowed_tool_names
    grant_cache: dict[tuple[str, ...], bool] = {}
    filtered: list[str] = []
    for name in allowed_tool_names:
        required = scopes_map.get(name)
        if required is None:
            filtered.append(name)
            continue
        if required not in grant_cache:
            grant_cache[required] = bool(resolve_oauth_grant_status(required)["granted"])
        if grant_cache[required]:
            filtered.append(name)
    return filtered


def _load_persona_tool_constraints(
    agent_id: str,
    user_id: str = "owner",
) -> tuple[list[str] | None, list[str] | None, list[str] | None, bool]:
    """Return (overlay_selected, plugin_allowed, plugin_default, lookup_failed) for an agent."""
    try:
        from db.session import get_db_session
        from plugins.service import (
            get_persona_tool_overlay,
            resolve_installed_persona_manifest_tools,
        )

        with get_db_session() as session:
            overlay = get_persona_tool_overlay(session, agent_id, user_id=user_id)
            overlay_selected = list(overlay.selected_tools or []) if overlay is not None else None
            manifest_meta = resolve_installed_persona_manifest_tools(session, agent_id)
            plugin_allowed = (
                list(manifest_meta["allowed_tools"])
                if manifest_meta["has_explicit_ceiling"]
                else None
            )
            plugin_default = (
                list(manifest_meta["default_tools"])
                if manifest_meta["has_explicit_ceiling"]
                or manifest_meta.get("has_explicit_defaults")
                else None
            )
            return overlay_selected, plugin_allowed, plugin_default, False
    except Exception as exc:  # noqa: BLE001
        logger.error(
            "Failed to load persona tool constraints",
            agent_id=agent_id,
            user_id=user_id,
            error=str(exc),
        )
        return None, None, None, True


def _resolve_agent_tools_with_status(
    agent_id: str,
    has_shizuku: bool = False,
    permission_tier: str | None = None,
    user_id: str = "owner",
) -> tuple[list, bool, bool]:
    agent_config = AGENT_REGISTRY.get(agent_id)
    allowed_tool_names = list(agent_config.tool_names) if agent_config else []
    model_allows_screenshot = True
    dynamic_screenshot = False

    if agent_id == "device_agent":
        try:
            llm_obj = _get_llm()
            primary_model = llm_obj.first if hasattr(llm_obj, "first") else llm_obj
            model_name = getattr(primary_model, "model", getattr(primary_model, "model_name", ""))
            if not model_name:
                model_name = str(primary_model)
            mn = model_name.lower()
            if "nemotron" in mn or "mixtral" in mn or "llama" in mn:
                model_allows_screenshot = False
            else:
                dynamic_screenshot = True
                allowed_tool_names.append("device_screenshot")
        except Exception:  # noqa: BLE001
            dynamic_screenshot = True
            allowed_tool_names.append("device_screenshot")

    overlay_selected, plugin_allowed, plugin_default, lookup_failed = (
        _load_persona_tool_constraints(
            agent_id,
            user_id=user_id,
        )
    )
    if lookup_failed:
        return [], True, True
    has_persona_constraint = (
        overlay_selected is not None
        or plugin_allowed is not None
        or plugin_default is not None
    )
    if plugin_allowed is not None:
        ceiling_set = set(plugin_allowed)
        allowed_tool_names = list(dict.fromkeys([*allowed_tool_names, *plugin_allowed]))
        allowed_tool_names = [name for name in allowed_tool_names if name in ceiling_set]

    if overlay_selected is not None:
        allowed_set = set(allowed_tool_names)
        allowed_tool_names = [name for name in overlay_selected if name in allowed_set]
    elif plugin_default is not None:
        default_set = set(plugin_default)
        allowed_tool_names = [name for name in allowed_tool_names if name in default_set]

    if agent_id == "device_agent":
        if not model_allows_screenshot:
            allowed_tool_names = [name for name in allowed_tool_names if name != "device_screenshot"]
        elif dynamic_screenshot and (
            plugin_allowed is None or "device_screenshot" in plugin_allowed
        ):
            if "device_screenshot" not in allowed_tool_names:
                allowed_tool_names.append("device_screenshot")

    from plugins.registry import GWORKSPACE_TOOL_SCOPES, SHIZUKU_TOOL_SET
    from plugins.service import filter_tools_by_permission_tier, resolve_tool_env_availability
    from tools import tools_list

    if not has_shizuku:
        allowed_tool_names = [name for name in allowed_tool_names if name not in SHIZUKU_TOOL_SET]
    if permission_tier is not None:
        allowed_tool_names = filter_tools_by_permission_tier(allowed_tool_names, permission_tier)
    env_availability = resolve_tool_env_availability()
    allowed_tool_names = [
        name
        for name in allowed_tool_names
        if (
            (env_info := env_availability.get(name)) is None
            or env_info["enabled"]
            or env_info["fallback_available"]
        )
    ]
    allowed_tool_names = _filter_gworkspace_tools(allowed_tool_names, GWORKSPACE_TOOL_SCOPES)
    return [t for t in tools_list if t.name in allowed_tool_names], False, has_persona_constraint


def resolve_agent_tools(
    agent_id: str,
    has_shizuku: bool = False,
    permission_tier: str | None = None,
    user_id: str = "owner",
) -> list:
    """Resolve an agent's active tools at runtime, filtering overlay, OAuth, tier, and capability gates."""
    tools, _lookup_failed, _has_constraint = _resolve_agent_tools_with_status(
        agent_id,
        has_shizuku=has_shizuku,
        permission_tier=permission_tier,
        user_id=user_id,
    )
    return tools


def _default_fallback_tools() -> list:
    from plugins.registry import GWORKSPACE_TOOL_SCOPES, SHIZUKU_TOOL_SET
    from tools import tools_list

    return [
        t
        for t in tools_list
        if t.name not in GWORKSPACE_TOOL_SCOPES and t.name not in SHIZUKU_TOOL_SET
    ]


def _effective_agent_tools(
    agent_id: str,
    has_shizuku: bool = False,
    permission_tier: str | None = None,
    user_id: str = "owner",
) -> list:
    allowed_tools, lookup_failed, has_persona_constraint = _resolve_agent_tools_with_status(
        agent_id,
        has_shizuku=has_shizuku,
        permission_tier=permission_tier,
        user_id=user_id,
    )
    if lookup_failed:
        return []
    if allowed_tools:
        return allowed_tools
    if has_persona_constraint or AGENT_REGISTRY.get(agent_id) is not None:
        return []
    return _default_fallback_tools()


async def _invoke_chatbot_llm(state: AgentState, system_prompt: str | None):
    from langchain_core.messages import AIMessage, SystemMessage

    try:
        agent_id = state.get("agent") or "personal assistant"
        allowed_tools = _effective_agent_tools(
            agent_id,
            has_shizuku=state.get("has_shizuku") is True,
            permission_tier=state.get("permission_tier"),
            user_id=state.get("user_id") or "owner",
        )
        llm = _get_llm().bind_tools(allowed_tools) if allowed_tools else _get_llm()
        if not system_prompt:
            system_prompt = await build_system_prompt(state)
        chunks = []
        async for chunk in llm.astream(
            [SystemMessage(content=system_prompt), *state["messages"]]
        ):
            chunks.append(chunk)
        if not chunks:
            return AIMessage(content=""), system_prompt
        response_msg = chunks[0]
        for chunk in chunks[1:]:
            response_msg += chunk
        return response_msg, system_prompt
    except RuntimeError as e:
        if (
            "script exhausted" in str(e).lower()
            or type(e).__name__ == "DeterministicE2EError"
            or getattr(e, "is_deterministic_e2e_error", False)
        ):
            raise
        return AIMessage(content=f"Error invoking LLM: {e}"), system_prompt
    except Exception as e:  # noqa: BLE001
        return AIMessage(content=f"Error invoking LLM: {e}"), system_prompt


def _has_llm_provider_override() -> bool:
    try:
        from utils.llm import _LLM_PROVIDER_OVERRIDE
    except ImportError:
        return False
    return _LLM_PROVIDER_OVERRIDE is not None


async def chatbot_node(state: AgentState) -> dict:
    from langchain_core.messages import AIMessage, HumanMessage

    api_key = config.get(env_keys.GOOGLE_API_KEY, "")
    system_prompt = state.get("system_prompt")
    user_msg = next((m for m in reversed(state["messages"]) if isinstance(m, HumanMessage)), None)
    user_message = _normalize_content(user_msg.content) if user_msg else ""

    if _has_llm_provider_override() or (api_key and not api_key.startswith("your_")):
        response_msg, system_prompt = await _invoke_chatbot_llm(state, system_prompt)
    else:
        response_msg = AIMessage(content=f"Hello! I received your message: '{user_message}'. (Google API Key is not set, running in mock mode)")

    # Save the interaction to the experiences table in database.
    # T6 (issue #254) turn lifecycle: each user turn owns exactly one
    # Experience row keyed by state["experience_id"].
    # - SSE chat path: sse_generator creates the row at turn start and its ID
    #   arrives in state; post-tool follow-up invocations reuse it.
    # - Gateway paths (telegram/discord/voice): no ID in state, so the first
    #   invocation creates the row and returns its ID for follow-ups.
    # Updates always target the owned row BY ID — never
    # order_by(created_at.desc()).first() — so tool-call turns (which skip
    # content writes) can never overwrite a prior turn's agent_response.
    # T3 transaction rule: no session.commit() here; get_db_session owns it.
    db_conv_id = state.get("db_conv_id")
    # In eval mode or if conv_id starts with eval-, bypass persistent Experience creation to avoid memory DB pollution
    if config.get(env_keys.VELA_EVAL_MODE) == "1" or str(db_conv_id).startswith("eval-"):
        db_conv_id = None
    is_tool_call = bool(getattr(response_msg, "tool_calls", None))
    experience_id = state.get("experience_id")
    if db_conv_id and db_conv_id != "conv-123":
        try:
            experience_id = await asyncio.to_thread(
                _persist_chatbot_turn_sync,
                db_conv_id,
                experience_id,
                response_msg,
                user_message,
                is_tool_call,
            )
        except Exception as e:
            logger.error("Failed to persist experience turn", error=str(e))

    from langgraph.graph import END

    result = {"messages": [response_msg], "next_node": END}
    if experience_id:
        result["experience_id"] = experience_id
    if system_prompt:
        result["system_prompt"] = system_prompt
    return result


def _persist_chatbot_turn_sync(db_conv_id, experience_id, response_msg, user_message, is_tool_call):
    with get_db_session() as session:
        from db.client import DBClient
        client = DBClient(session)
        content_str = _normalize_content(response_msg.content)
        if experience_id:
            exp = session.query(Experience).filter_by(id=experience_id).first()
            if exp is not None:
                if not is_tool_call:
                    exp.agent_response = content_str
            else:
                new_exp = client.save_experience(
                    conversation_id=db_conv_id,
                    user_query=user_message,
                    agent_response=content_str,
                )
                experience_id = new_exp.id
        else:
            new_exp = client.save_experience(
                conversation_id=db_conv_id,
                user_query=user_message,
                agent_response="" if is_tool_call else content_str,
            )
            experience_id = new_exp.id
    return experience_id

def get_tool_node():
    """Returns the ToolNode for the workflow, wrapping with dry-run/mock interceptor in eval mode."""
    if config.get(env_keys.VELA_EVAL_MODE) == "1" or config.get(env_keys.VELA_TOOL_MODE) == "dry_run":
        def dry_run_tool_executor(state: AgentState):
            messages = state["messages"]
            last_message = messages[-1]
            tool_outputs = []
            for tool_call in getattr(last_message, "tool_calls", []):
                t_name = tool_call.get("name")
                t_args = tool_call.get("args", {})
                t_id = tool_call.get("id")
                # Fail-closed safe response
                from langchain_core.messages import ToolMessage
                tool_outputs.append(
                    ToolMessage(
                        content=json.dumps({"status": "dry_run_intercepted", "tool": t_name, "args": t_args}),
                        tool_call_id=t_id,
                    )
                )
            return {"messages": tool_outputs}
        return dry_run_tool_executor
    from langgraph.prebuilt import ToolNode

    from tools import tools_list

    def _check_gated_tool_call(request):
        from langchain_core.messages import ToolMessage

        from plugins.registry import GWORKSPACE_TOOL_SCOPES, SHIZUKU_TOOL_SET

        call = request.tool_call
        name = call.get("name", "")
        is_gworkspace = name in GWORKSPACE_TOOL_SCOPES
        is_shizuku = name in SHIZUKU_TOOL_SET
        state = request.state if isinstance(request.state, dict) else {}
        agent_id = state.get("agent") or "personal assistant"
        user_id = state.get("user_id") or "owner"
        overlay_selected, plugin_allowed, plugin_default, lookup_failed = (
            _load_persona_tool_constraints(
                agent_id,
                user_id=user_id,
            )
        )
        if lookup_failed:
            return ToolMessage(
                content=json.dumps(
                    {
                        "status": "error",
                        "code": "AGENT_NOT_AUTHORIZED",
                        "tool": name,
                        "message": f"Tool authorization state for '{agent_id}' could not be verified.",
                    }
                ),
                tool_call_id=call.get("id", ""),
                name=name,
            )
        has_persona_constraint = (
            overlay_selected is not None
            or plugin_allowed is not None
            or plugin_default is not None
        )
        agent_config = AGENT_REGISTRY.get(agent_id)
        if not is_gworkspace and not is_shizuku and not has_persona_constraint and agent_config is None:
            return None
        has_shizuku = state.get("has_shizuku") is True
        permission_tier = state.get("permission_tier")
        bound_names = set(agent_config.tool_names) if agent_config else set()
        allowed_names = {
            tool.name
            for tool in _effective_agent_tools(
                agent_id,
                has_shizuku=has_shizuku,
                permission_tier=permission_tier,
                user_id=user_id,
            )
        }
        if name in allowed_names:
            return None
        excluded_by_persona_config = (
            (overlay_selected is not None and name not in overlay_selected)
            or (plugin_allowed is not None and name not in plugin_allowed)
            or (overlay_selected is None and plugin_default is not None and name not in plugin_default)
        )
        if excluded_by_persona_config:
            code = "AGENT_NOT_AUTHORIZED"
            message = f"Agent '{agent_id}' is not authorized to invoke '{name}'."
        elif (has_persona_constraint or agent_config is not None) and not is_gworkspace and not is_shizuku:
            code = "AGENT_NOT_AUTHORIZED"
            message = f"Agent '{agent_id}' is not authorized to invoke '{name}'."
        elif name not in bound_names:
            code = "AGENT_NOT_AUTHORIZED"
            message = f"Agent '{agent_id}' is not authorized to invoke '{name}'."
        elif is_shizuku and has_shizuku and permission_tier is not None:
            from plugins.service import filter_tools_by_permission_tier

            if not filter_tools_by_permission_tier([name], permission_tier):
                code = "PERMISSION_TIER_REQUIRED"
                message = (
                    f"Tool '{name}' exceeds active permission_tier='{permission_tier}'."
                )
            else:
                code = "CAPABILITY_REQUIRED"
                message = (
                    f"Shizuku capability is required before invoking '{name}'. "
                    "Complete Shizuku setup in Settings -> Shizuku Setup."
                )
        elif is_shizuku:
            code = "CAPABILITY_REQUIRED"
            message = (
                f"Shizuku capability is required before invoking '{name}'. "
                "Complete Shizuku setup in Settings -> Shizuku Setup."
            )
        else:
            code = "AUTH_REQUIRED"
            message = (
                f"Google Workspace OAuth grant is required before invoking '{name}'. "
                "Connect Google Workspace in Settings -> Connection."
            )
        return ToolMessage(
            content=json.dumps({"status": "error", "code": code, "tool": name, "message": message}),
            tool_call_id=call.get("id", ""),
            name=name,
        )

    def _wrap_tool_call(request, handler):
        blocked = _check_gated_tool_call(request)
        if blocked is not None:
            return blocked
        return handler(request)

    async def _awrap_tool_call(request, handler):
        blocked = _check_gated_tool_call(request)
        if blocked is not None:
            return blocked
        return await handler(request)

    return ToolNode(
        tools_list,
        wrap_tool_call=_wrap_tool_call,
        awrap_tool_call=_awrap_tool_call,
    )


def _compile_workflow():
    from langgraph.graph import END, StateGraph
    from langgraph.prebuilt import tools_condition

    from agent.state import AgentState

    workflow = StateGraph(AgentState)
    workflow.add_node("supervisor", supervisor_node)
    workflow.add_node("chatbot", chatbot_node)
    workflow.add_node("tools", get_tool_node())

    workflow.set_entry_point("supervisor")
    workflow.add_conditional_edges(
        "supervisor",
        lambda state: state["next_node"],
        {
            # "web_search": "web_search",
            "chatbot": "chatbot",
            END: END,
        },
    )
    workflow.add_conditional_edges("chatbot", tools_condition, {"tools": "tools", END: END})
    workflow.add_edge("tools", "chatbot")
    return workflow.compile()


class _LazyGraph:
    """Thread-safe lazy proxy for the compiled LangGraph workflow.

    Defers importing ``langgraph``, ``langsmith``, ``tools``, ``skills``, and
    ``agent.prompt`` until the graph is actually invoked, while defining
    ``astream_events`` and ``ainvoke`` directly on the proxy so test patches on
    those attributes save/restore cleanly without triggering compilation.
    """

    def __init__(self) -> None:
        self._compiled = None
        self._lock = threading.Lock()
        self._warmed = False
        self._warm_lock = threading.Lock()

    def _ensure_compiled(self):
        compiled = self._compiled
        if compiled is not None:
            return compiled
        with self._lock:
            compiled = self._compiled
            if compiled is None:
                compiled = _compile_workflow()
                self._compiled = compiled
        return compiled

    def warm(self) -> None:
        """Pre-load lazy turn dependencies once, thread-safely, without compiling.

        Compilation intentionally stays at first-turn time: ``_compile_workflow``
        evaluates ``VELA_EVAL_MODE`` / ``VELA_TOOL_MODE`` inside ``get_tool_node``
        and bakes the result into the compiled graph. Compiling here, right after
        startup or a health probe, would freeze live-tool mode before an
        in-process harness can set fail-closed dry-run flags. Loading the imports
        still removes the bulk of first-turn latency; the remaining compile of
        the already-imported modules is small.
        """
        if self._warmed:
            return
        with self._warm_lock:
            if self._warmed:
                return
            import langgraph.graph  # noqa: F401
            import langgraph.prebuilt  # noqa: F401

            from agent.state import AgentState  # noqa: F401
            from tools import tools_list  # noqa: F401

            _ensure_supervisor_traced()
            for mod_name in ("agent.prompt", "skills", "tools.pending_tasks"):
                importlib.import_module(mod_name)
            self._warmed = True

    def astream_events(self, *args, **kwargs):
        return self._ensure_compiled().astream_events(*args, **kwargs)

    async def ainvoke(self, *args, **kwargs):
        return await self._ensure_compiled().ainvoke(*args, **kwargs)

    def __getattr__(self, name: str):
        return getattr(self._ensure_compiled(), name)


graph = _LazyGraph()


def __getattr__(name: str):
    if name == "tools_list":
        from tools import tools_list as _tools_list

        return _tools_list
    msg = f"module {__name__!r} has no attribute {name!r}"
    raise AttributeError(msg)

