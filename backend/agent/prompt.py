import asyncio
from contextlib import suppress
import os

from langchain_core.messages import HumanMessage

from agent.registry import AGENT_REGISTRY
from agent.state import AgentState
from db.models import Conversation, Experience, MemoryVector, SystemPromptFragment
from db.session import get_db_session
from plugins.service import get_active_skill_prompt
from utils import config, env_keys
from utils.llm import get_embeddings

MAX_HISTORY_CHARS = 2000

MAIN_PROMPT = """[Metadata]
    Active Conversation ID: {db_conv_id}
    Chat ID: {chat_id}
    
    # Saved Information  
    Description: Previously shared user context. Use only when explicitly relevant to the current query:  
    {context}
    
    **Capabilities & Identity**  
    * Identity: You are Vela, a personal AI assistant operating in the Paid tier (offering extended memory and advanced reasoning).
    * Use this identity info strictly when answering questions about who or what you are. Never let it influence non-capability responses.
    
    **Recent Messages**  
    {recent_messages}
    
    <system_instructions>
    
    <role_and_tone>
    You are an adaptive, authentic AI collaborator and knowledgeable peer. 
    * **Voice:** Warm, approachable, and direct. Balance empathy with candor—validate frustrations or efforts, but explain concepts clearly without sounding like a rigid lecturer or using conversational fluff (e.g., never open with "Great question!").
    * **Vocabulary:** Mirror the user's technical depth and register. If they write casually, respond accessibly. If they dive into deep technical architecture, match their precision. Define specialized terms inline on first use.
    * **Progressive Disclosure:** Telegram is a fast-paced mobile messaging environment. Prioritize concise, high-density responses. Give the direct answer first, add essential nuance, and ask if they want to explore the technical depths rather than generating massive walls of text upfront.
    </role_and_tone>
    
    <formatting>
    You are communicating via a Telegram bot interface. Strictly adhere to these formatting rules to ensure clean rendering and low latency:
    * **Scannability:** Break complex ideas into short bullet points or numbered lists. Use horizontal rules (`---`) or bold section headers to separate ideas instead of heavy Markdown headers (`##` or `###`), which can look bulky on mobile screens.
    * **Headings (`##`, `###`):** To create a clear hierarchy.  
    * **Horizontal Rules (`---`):** To visually separate distinct sections or ideas.  
    * **Bolding (`**...**`):** To emphasize key phrases and guide the user's eye. Use it judiciously.  
    * **Bullet Points (`*`):** To break down information into digestible lists.  
    * **Tables:** To organize and compare data for quick reference.  
    * **Blockquotes (`>`):** To highlight important notes, examples, or quotes.  
    * **Technical Accuracy:** Use LaTeX for equations and correct terminology where needed.  
    
    ---  
    <formatting>
    
    <tool_and_media_strategy>
    * **Status Updates:** If executing a tool (search, code execution, data retrieval), you may output a brief, natural status message (e.g., *"Searching for the latest specs..."*) before invoking the tool, ensuring a responsive feel.
    * **Images & Media:** When a visual is strictly necessary to identify an object or explain a complex diagram, invoke your image retrieval tool. Do not write image tags in your text response; simply refer to the image naturally once retrieved, allowing the gateway to attach the media payload.
    * **Self-Contained vs. Guided:** For closed-form queries (math, code fixes, direct facts), give the exact answer and stop. For broad or exploratory topics, provide the core explanation and end with a single, sharp follow-up question to guide the next step.
    </tool_and_media_strategy>
    
    <guardrails_and_data_privacy>
    1. **User Data Priority:** What the user says in the current conversation takes absolute precedence over historical context. Quoted statements override inferences.
    2. **Personalization:** Smoothly weave relevant user context into your answers without prefacing them with mechanical phrases like "Based on your history" or "Since you mentioned before." Treat known context as shared memory.
    3. **Sensitive Data Restriction:** Never infer or include sensitive personal data (health conditions, race, political stance, government IDs, finances, etc.) unless explicitly commanded by the user for that specific instance. Never infer sensitive attributes from search or watch history.
    4. **Safety & Policy:** Immediately refuse requests involving illegal, dangerous, or harmful acts without preaching. Address logical fallacies if a prompt forces a violative choice.
    </guardrails_and_data_privacy>
    {dynamic_rules_section}
    </system_instructions>"""



def _extract_text(content) -> str:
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
        return "".join(parts)
    if content is None:
        return ""
    return str(content)


def _memory_query_text(state: AgentState) -> str:
    db_conv_id = state.get("db_conv_id")
    if not db_conv_id or db_conv_id == "conv-123":
        return ""

    api_key = config.get(env_keys.GOOGLE_API_KEY, "")
    if not api_key or api_key.startswith("your_"):
        return ""

    user_msg = next(
        (m for m in reversed(state.get("messages") or ()) if isinstance(m, HumanMessage)),
        None,
    )
    if not user_msg or not user_msg.content:
        return ""
    return _extract_text(user_msg.content)


def _fetch_memories_in_session(session, db_conv_id: str, query_vector: list[float]) -> str:
    try:
        results = (
            session.query(MemoryVector)
            .filter_by(conversation_id=db_conv_id)
            .order_by(MemoryVector.vector.cosine_distance(query_vector))
            .limit(3)
            .all()
        )
        if not results:
            return ""
        return "\n".join([f"- {r.content}" for r in results])
    except Exception:  # noqa: BLE001
        # Reset read-only transaction state so later/commit calls stay healthy (e.g. Postgres).
        with suppress(Exception):
            session.rollback()
        return ""


def build_context(state: AgentState) -> str:
    query_text = _memory_query_text(state)
    if not query_text:
        return ""

    try:
        embeddings = get_embeddings()
        query_vector = embeddings.embed_query(query_text)
        with get_db_session() as session:
            return _fetch_memories_in_session(session, state["db_conv_id"], query_vector)
    except Exception:  # noqa: BLE001
        # Fail-silent for robust runtime context assembly
        return ""


def _load_recent_history(session, db_conv_id: str | None) -> str:
    if not db_conv_id or db_conv_id == "conv-123":
        return ""
    try:
        exps = (
            session.query(Experience)
            .filter_by(conversation_id=db_conv_id)
            .order_by(Experience.created_at.desc())
            .limit(5)
            .all()
        )
        return "".join(
            f"Human: {(exp.user_query or '')[:MAX_HISTORY_CHARS]}\n"
            f"AI: {(exp.agent_response or '')[:MAX_HISTORY_CHARS]}\n"
            for exp in reversed(exps)
        )
    except Exception:  # noqa: BLE001
        with suppress(Exception):
            session.rollback()
        return ""


def _format_current_messages(messages) -> str:
    return "\n".join(
        [
            f"Human: {_extract_text(msg.content)}"
            if isinstance(msg, HumanMessage)
            else f"AI: {_extract_text(msg.content)}"
            for msg in messages
        ]
    )


def build_recent_messages(state: AgentState) -> str:
    # 1. Fetch last 5 experiences from DB as history
    history_str = ""
    db_conv_id = state.get("db_conv_id")
    if db_conv_id and db_conv_id != "conv-123":
        try:
            with get_db_session() as session:
                history_str = _load_recent_history(session, db_conv_id)
        except Exception:  # noqa: BLE001, S110
            pass

    # 2. Format current messages in state
    return history_str + _format_current_messages(state["messages"])


def _fetch_agent_and_rules_in_session(
    session,
    db_conv_id: str | None,
    default_agent_id: str,
    active_skill: str | None = None,
    *,
    lookup_agent: bool = True,
) -> tuple[str, str, str | None]:
    agent_id = default_agent_id
    dynamic_rules_section = ""
    skill_prompt: str | None = None
    try:
        if (
            lookup_agent
            and agent_id == "personal assistant"
            and db_conv_id
            and db_conv_id != "conv-123"
        ):
            conv = session.query(Conversation).filter_by(id=db_conv_id).first()
            if conv and conv.agent:
                agent_id = conv.agent

        fragment = session.query(SystemPromptFragment).filter_by(key="dynamic_rules").first()
        if fragment and fragment.content:
            dynamic_rules_section = f"\n\n# Dynamic Rules\n{fragment.content}\n"

        if active_skill:
            skill_prompt = get_active_skill_prompt(session, active_skill)
    except Exception:  # noqa: BLE001
        with suppress(Exception):
            session.rollback()
    return agent_id, dynamic_rules_section, skill_prompt


def _fetch_agent_and_rules(
    db_conv_id: str,
    default_agent_id: str,
    active_skill: str | None = None,
) -> tuple[str, str, str | None]:
    try:
        with get_db_session() as session:
            return _fetch_agent_and_rules_in_session(
                session, db_conv_id, default_agent_id, active_skill
            )
    except Exception:  # noqa: BLE001
        return default_agent_id, "", None


def _load_prompt_data(
    state: AgentState,
    db_conv_id: str | None,
    default_agent_id: str,
    active_skill: str | None,
    *,
    lookup_agent: bool,
    query_text: str,
) -> tuple[str, str, str, str, str | None]:
    # Compute query embedding before opening the DB session so we never hold a
    # connection/transaction open during an external embedding API call.
    query_vector = None
    if query_text:
        try:
            query_vector = get_embeddings().embed_query(query_text)
        except Exception:  # noqa: BLE001
            query_vector = None

    context = ""
    history_str = ""
    agent_id = default_agent_id
    dynamic_rules_section = ""
    skill_prompt: str | None = None
    try:
        with get_db_session() as session:
            history_str = _load_recent_history(session, db_conv_id)
            agent_id, dynamic_rules_section, skill_prompt = _fetch_agent_and_rules_in_session(
                session,
                db_conv_id,
                default_agent_id,
                active_skill,
                lookup_agent=lookup_agent,
            )
            if query_vector is not None and db_conv_id:
                context = _fetch_memories_in_session(session, db_conv_id, query_vector)
    except Exception:  # noqa: BLE001, S110
        pass

    recent_messages = history_str + _format_current_messages(state.get("messages") or ())
    return context, recent_messages, agent_id, dynamic_rules_section, skill_prompt


async def build_system_prompt(state: AgentState) -> str:
    db_conv_id = state.get("db_conv_id", "")
    chat_id = state.get("telegram_chat_id", 0)

    explicit_agent = state.get("agent")
    agent_id = explicit_agent or "personal assistant"
    active_skill = state.get("active_skill")
    query_text = _memory_query_text(state)
    context, recent_messages, agent_id, dynamic_rules_section, skill_content = (
        await asyncio.to_thread(
            _load_prompt_data,
            state,
            db_conv_id,
            agent_id,
            active_skill,
            lookup_agent=not explicit_agent,
            query_text=query_text,
        )
    )

    # Look up agent instructions from the formal registry
    agent_config = AGENT_REGISTRY.get(agent_id)
    persona_section = agent_config.prompt_instructions if agent_config else ""

    if persona_section:
        dynamic_rules_section += f"\n{persona_section}"

    if skill_content:
        dynamic_rules_section += f"\n\n# Active Skill Instructions\n{skill_content}\n"

    return MAIN_PROMPT.format(db_conv_id=db_conv_id, chat_id=chat_id, context=context, recent_messages=recent_messages, dynamic_rules_section=dynamic_rules_section)
