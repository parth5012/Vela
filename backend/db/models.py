import sys
import uuid
from datetime import datetime, timezone

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    Column,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import declarative_base, validates
from sqlalchemy.types import UserDefinedType

from utils import config, env_keys
from utils.ulid import generate_ulid


class _LazyPgVector(UserDefinedType):
    """Lazy SQLAlchemy type for pgvector's ``Vector`` column type.

    Avoids importing ``pgvector`` (which eagerly pulls ``numpy`` and
    ``sqlalchemy.dialects.postgresql``) on SQLite or during cold module import,
    while preserving ``MemoryVector.vector.cosine_distance(...)`` expression
    building and Postgres ``VECTOR(dim)`` DDL / bind / result processing.
    """

    cache_ok = True

    def __init__(self, dim: int | None = None):
        super().__init__()
        self.dim = dim

    def _resolve_pgvector(self):
        from pgvector.sqlalchemy import Vector

        return Vector(self.dim)

    def get_col_spec(self, **kw):
        return self._resolve_pgvector().get_col_spec(**kw)

    def bind_processor(self, dialect):
        if dialect.name != "postgresql":
            return lambda value: None if value is None else str(value)
        return self._resolve_pgvector().bind_processor(dialect)

    def literal_processor(self, dialect):
        if dialect.name != "postgresql":
            string_literal_processor = String()._cached_literal_processor(dialect)
            return lambda value: string_literal_processor(
                None if value is None else str(value)
            )
        return self._resolve_pgvector().literal_processor(dialect)

    def result_processor(self, dialect, coltype):
        if dialect.name != "postgresql":
            return None
        return self._resolve_pgvector().result_processor(dialect, coltype)

    class comparator_factory(UserDefinedType.Comparator):
        def l2_distance(self, other):
            return self.op("<->", return_type=Float)(other)

        def max_inner_product(self, other):
            return self.op("<#>", return_type=Float)(other)

        def cosine_distance(self, other):
            return self.op("<=>", return_type=Float)(other)

        def l1_distance(self, other):
            return self.op("<+>", return_type=Float)(other)

Base = declarative_base()


def utcnow_naive() -> datetime:
    """Single datetime rule (wayfinder T3, issue #251): naive UTC everywhere.

    All ``DateTime`` columns stay timezone-naive (SQLite-friendly) and every
    default/``onupdate`` plus every ``DBClient``/endpoint timestamp assignment
    uses this helper — never the deprecated ``utcnow`` constructor and never an
    aware ``datetime.now(timezone.utc)``, so naive/aware values can never mix
    in comparisons.
    """
    return datetime.now(timezone.utc).replace(tzinfo=None)

# Single source of truth for the pgvector embedding width.
# Must stay in sync with db/schema.sql `VECTOR(512)` and the
# output_dimensionality used in utils/llm.py:get_embeddings
# (primary Gemini + Voyage/Jina fallbacks are all pinned to 512 there).
EMBEDDING_DIMENSIONS = 512


class Conversation(Base):
    __tablename__ = "conversations"
    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    telegram_chat_id = Column(BigInteger, unique=True, index=True, nullable=True)
    discord_channel_id = Column(BigInteger, unique=True, index=True, nullable=True)
    created_at = Column(DateTime, default=utcnow_naive)
    updated_at = Column(DateTime, default=utcnow_naive)
    title = Column(String(255), default=None)
    agent = Column(String(50), default="personal assistant", nullable=False)
    active_skill = Column(String(50), nullable=True, default=None)
    is_pinned = Column(Boolean, default=False, nullable=False)
    source = Column(String(50), default="telegram", nullable=False)



class OAuthToken(Base):
    __tablename__ = "oauth_tokens"
    # Composite PK: one Conversation holds one row per provider
    # (google + future providers). Legacy single-provider rows migrate
    # cleanly since conversation_id was already unique.
    conversation_id = Column(
        String, ForeignKey("conversations.id", ondelete="CASCADE"), primary_key=True
    )
    provider = Column(String, primary_key=True)
    token = Column("token_data", JSON, nullable=False)
    created_at = Column(DateTime, default=utcnow_naive)
    updated_at = Column(DateTime, default=utcnow_naive)

class OwnerOAuthToken(Base):
    """Owner-scoped OAuth credentials: one row per provider, no conversation.

    Google Workspace is a single-tenant Owner credential, so it must not be
    attached to a Conversation. Legacy rows live in ``oauth_tokens`` until a
    one-time migration copies them here (see db/migrations.py).
    """

    __tablename__ = "owner_oauth_tokens"
    provider = Column(String(50), primary_key=True)
    token = Column("token_data", JSON, nullable=False)
    created_at = Column(DateTime, default=utcnow_naive)
    updated_at = Column(DateTime, default=utcnow_naive, onupdate=utcnow_naive)


class MemoryVector(Base):
    __tablename__ = "memory_vectors"
    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    conversation_id = Column(String, ForeignKey("conversations.id", ondelete="CASCADE"), index=True)
    vector = Column("embedding", _LazyPgVector(EMBEDDING_DIMENSIONS), nullable=False)
    content = Column(String, nullable=False)
    created_at = Column(DateTime, default=utcnow_naive)

    @validates("vector")
    def validate_vector_dimensions(self, key, value):
        if value is not None and len(value) != EMBEDDING_DIMENSIONS:
            raise ValueError(
                f"Embedding dimension mismatch: got {len(value)} dims, "
                f"expected {EMBEDDING_DIMENSIONS} (pgvector VECTOR({EMBEDDING_DIMENSIONS})). "
                "Regenerate the embedding with output_dimensionality="
                f"{EMBEDDING_DIMENSIONS} (see utils/llm.py:get_embeddings)."
            )
        return value

def _experience_unconsolidated_index() -> Index:
    """Build the partial index without triggering Postgres dialect import on SQLite."""
    db_url = config.get(env_keys.DATABASE_URL, "")
    is_testing = (
        "pytest" in sys.modules
        or "unittest" in sys.modules
        or config.get(env_keys.PYTEST_CURRENT_TEST) is not None
    )
    if is_testing or db_url.startswith("sqlite"):
        return Index(
            "ix_experiences_unconsolidated",
            "created_at",
            sqlite_where=text("consolidated = false"),
        )
    return Index(
        "ix_experiences_unconsolidated",
        "created_at",
        postgresql_where=text("consolidated = false"),
        sqlite_where=text("consolidated = false"),
    )


class Experience(Base):
    __tablename__ = "experiences"
    __table_args__ = (
        Index("ix_experiences_conversation_created", "conversation_id", "created_at"),
        _experience_unconsolidated_index(),
    )
    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    conversation_id = Column(String, ForeignKey("conversations.id", ondelete="CASCADE"), index=True)
    user_query = Column(String, nullable=False)
    agent_response = Column(String, nullable=False)
    # Non-deterministic LLM-judge score (informational only; must NOT gate releases).
    eval_score = Column(Float, nullable=True)
    eval_reason = Column(String, nullable=True)
    consolidated = Column(Boolean, default=False)
    created_at = Column(DateTime, default=utcnow_naive)

class SystemPromptFragment(Base):
    __tablename__ = "system_prompt_fragments"
    key = Column(String, primary_key=True)
    content = Column(String, nullable=False)
    updated_at = Column(DateTime, default=utcnow_naive,nullable=False)

class SkillsRegistry(Base):
    __tablename__ = "skills_registry"
    name = Column(String,primary_key=True)
    description = Column(String,nullable=False)
    enabled = Column(Boolean,default=True)
    created_at = Column(DateTime, default=utcnow_naive)

class WebViewAutomationSession(Base):
    __tablename__ = "webview_automation_sessions"
    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    conversation_id = Column(String, ForeignKey("conversations.id", ondelete="CASCADE"), index=True)
    task_description = Column(String, nullable=False)
    status = Column(String(50), default="running")  # running, completed, failed, timeout
    is_success = Column(Boolean, nullable=True)
    # Non-deterministic LLM-judge score (informational only; must NOT gate releases).
    eval_score = Column(Float, nullable=True)
    eval_reason = Column(String, nullable=True)
    created_at = Column(DateTime, default=utcnow_naive)
    updated_at = Column(DateTime, default=utcnow_naive)

class WebViewAutomationStep(Base):
    __tablename__ = "webview_automation_steps"
    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    session_id = Column(String, ForeignKey("webview_automation_sessions.id", ondelete="CASCADE"), index=True)
    step_number = Column(Integer, nullable=False)
    page_url = Column(String, nullable=True)
    dom_snapshot = Column(JSON, nullable=True)  # Minified DOM
    agent_thoughts = Column(String, nullable=True)
    action = Column(String(50), nullable=False)
    target = Column(String, nullable=True)
    value = Column(String, nullable=True)
    status = Column(String(20), nullable=False)  # success, error, timeout
    observation = Column(String, nullable=True)
    created_at = Column(DateTime, default=utcnow_naive)


class ToolInvocation(Base):
    __tablename__ = "tool_invocations"

    request_id = Column(String(50), primary_key=True)
    tool_name = Column(String(100), nullable=False)
    status = Column(String(50), nullable=False)
    result = Column(String, nullable=True)
    created_at = Column(DateTime, default=utcnow_naive)


class SyncMessage(Base):
    __tablename__ = "sync_messages"

    id = Column(String(50), primary_key=True) # ULID
    conversation_id = Column(String, ForeignKey("conversations.id", ondelete="CASCADE"), nullable=False, index=True)
    role = Column(String(50), nullable=False)
    content = Column(String, nullable=False)
    provider = Column(String(50), nullable=False)
    created_at = Column(BigInteger, nullable=False)


class ChatAttachment(Base):
    __tablename__ = "chat_attachments"

    id = Column(String(50), primary_key=True)  # ULID
    thread_id = Column(String, ForeignKey("conversations.id", ondelete="CASCADE"), nullable=False, index=True)
    message_id = Column(String(50), nullable=False, index=True)
    storage_path = Column(String(500), nullable=False)
    mime_type = Column(String(100), nullable=False)
    size_bytes = Column(BigInteger, nullable=False)
    alt_text = Column(String, nullable=True)
    created_at = Column(BigInteger, nullable=False)


class SystemSetting(Base):
    __tablename__ = "system_settings"

    key = Column(String(100), primary_key=True)
    value = Column(String, nullable=False)
    updated_at = Column(DateTime, default=utcnow_naive, onupdate=utcnow_naive, nullable=False)


class Briefing(Base):
    __tablename__ = "briefings"

    id = Column(String(36), primary_key=True, default=lambda: generate_ulid())
    user_id = Column(String(255), nullable=True)
    date = Column(String(10), index=True, nullable=False)
    summary_text = Column(Text, nullable=True)
    sections_json = Column(JSON, nullable=True)
    created_at = Column(DateTime, default=utcnow_naive, nullable=False)


class CheckIn(Base):
    """Daily check-in row: mood/energy scores plus one win and one carried item.

    A second check-in on the same day replaces the first via the unique
    (conversation_id, date) constraint (same-day upsert).
    """
    __tablename__ = "check_ins"
    __table_args__ = (UniqueConstraint("conversation_id", "date", name="uq_checkins_conversation_date"),)

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    conversation_id = Column(String, ForeignKey("conversations.id", ondelete="CASCADE"), nullable=False, index=True)
    date = Column(String(10), nullable=False, index=True)  # YYYY-MM-DD
    mood = Column(Integer, nullable=False)  # 1-5
    energy = Column(Integer, nullable=False)  # 1-5
    win = Column(Text, nullable=True)
    carrying = Column(Text, nullable=True)
    note = Column(Text, nullable=True)
    source = Column(String(50), default="android_client", nullable=False)
    created_at = Column(DateTime, default=utcnow_naive, nullable=False)
    updated_at = Column(DateTime, default=utcnow_naive, nullable=False)


class PendingClientMailbox(Base):
    """Cross-worker fallback for client tool responses (wayfinder T8).

    ``wait_for_client_event`` registers a ``waiting`` row; a response POST
    landing on a *different* worker (no in-memory ``PENDING_TASKS`` entry)
    marks the row ``responded`` instead of 404ing, and the waiting worker
    picks it up via short-interval DB polling. Single-worker fast path
    (in-memory event) is unchanged; this table is only the fallback.
    Rows are deleted on consume/timeout; stale rows (>15 min) are pruned
    opportunistically on register/submit.
    """

    __tablename__ = "pending_client_mailbox"

    key = Column(String(255), primary_key=True)  # registry key: conv or conv_token
    conversation_id = Column(String, nullable=False, index=True)
    state = Column(String(20), nullable=False, default="waiting")  # waiting | responded
    status = Column(String(50), nullable=True)
    result = Column(Text, nullable=True)
    created_at = Column(DateTime, default=utcnow_naive, nullable=False)
    updated_at = Column(DateTime, default=utcnow_naive, onupdate=utcnow_naive, nullable=False)


class Plugin(Base):
    """Catalog metadata for an available Vela plugin."""

    __tablename__ = "plugins"

    id = Column(String(120), primary_key=True)
    name = Column(String(200), nullable=False)
    description = Column(Text, default="", nullable=False)
    author = Column(String(120), default="Vela", nullable=False)
    latest_version = Column(String(64), nullable=False)
    capabilities = Column(JSON, default=list, nullable=False)
    permissions = Column(JSON, default=list, nullable=False)
    created_at = Column(DateTime, default=utcnow_naive, nullable=False)
    updated_at = Column(DateTime, default=utcnow_naive, onupdate=utcnow_naive, nullable=False)


class PluginVersion(Base):
    """Immutable manifest snapshot for a specific plugin version."""

    __tablename__ = "plugin_versions"
    __table_args__ = (UniqueConstraint("plugin_id", "version", name="uq_plugin_versions_plugin_version"),)

    id = Column(String(200), primary_key=True)
    plugin_id = Column(String(120), ForeignKey("plugins.id", ondelete="CASCADE"), nullable=False, index=True)
    version = Column(String(64), nullable=False)
    min_app_version = Column(String(64), default="1.0.0", nullable=False)
    sha256 = Column(String(128), nullable=False)
    manifest_json = Column(JSON, nullable=False)
    created_at = Column(DateTime, default=utcnow_naive, nullable=False)


class InstalledPlugin(Base):
    """Per-instance installed plugin record and active manifest payload."""

    __tablename__ = "installed_plugins"

    plugin_id = Column(String(120), ForeignKey("plugins.id", ondelete="CASCADE"), primary_key=True)
    version = Column(String(64), nullable=False)
    manifest_json = Column(JSON, nullable=False)
    enabled = Column(Boolean, default=True, nullable=False)
    installed_at = Column(DateTime, default=utcnow_naive, nullable=False)
    updated_at = Column(DateTime, default=utcnow_naive, onupdate=utcnow_naive, nullable=False)


class PluginStarter(Base):
    """One installed starter card, owned by the plugin that declared it."""

    __tablename__ = "plugin_starters"

    plugin_id = Column(String(100), primary_key=True)
    card_id = Column(String(100), primary_key=True)
    label = Column(String(255), nullable=False)
    text = Column(Text, nullable=False)
    agent = Column(String(100), nullable=False)
    position = Column(Integer, nullable=False, default=0)
    created_at = Column(DateTime, default=utcnow_naive, nullable=False)
    updated_at = Column(DateTime, default=utcnow_naive, onupdate=utcnow_naive, nullable=False)


class UserPersonaTools(Base):
    """Per-user, per-persona selected tool overlay within plugin allowed_tools."""

    __tablename__ = "user_persona_tools"

    user_id = Column(String(120), primary_key=True, default="owner")
    persona_id = Column(String(120), primary_key=True)
    selected_tools = Column(JSON, default=list, nullable=False)
    disabled_tools = Column(JSON, default=list, nullable=False)
    plugin_id = Column(String(120), nullable=True)
    plugin_version = Column(String(64), nullable=True)
    updated_at = Column(DateTime, default=utcnow_naive, onupdate=utcnow_naive, nullable=False)
