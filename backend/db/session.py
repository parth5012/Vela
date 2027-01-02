"""
Database session management module.
Configures the SQLAlchemy engine and provides a thread-safe context manager
for handling session scopes, commits, rollbacks, and clean close operations.
"""
import os
import sys
from contextlib import contextmanager

from dotenv import load_dotenv
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session, sessionmaker

from utils import config, env_keys
from utils.logger import get_logger

load_dotenv(encoding="utf-8")

logger = get_logger("VelaDBSession")

DATABASE_URL = config.get(env_keys.DATABASE_URL)
IS_TESTING = "pytest" in sys.modules or "unittest" in sys.modules or config.get(env_keys.PYTEST_CURRENT_TEST) is not None

if IS_TESTING:
    DATABASE_URL = "sqlite:///test_vela_backend.db"

if not DATABASE_URL:
    raise ValueError("DATABASE_URL is not set in the environment variables.")

# Tables safe to create_all on SQLite. pgvector's Vector type has no SQLite
# DDL, so memory_vectors is excluded here (Postgres-only, created via the
# full create_all in ensure_prod_schema or schema.sql).
SQLITE_SAFE_TABLES = [
    "conversations",
    "oauth_tokens",
    "owner_oauth_tokens",
    "experiences",
    "system_prompt_fragments",
    "skills_registry",
    "tool_invocations",
    "sync_messages",
    "system_settings",
    "briefings",
    "check_ins",
    "pending_client_mailbox",
    "chat_attachments",
    "plugins",
    "plugin_versions",
    "installed_plugins",
    "plugin_starters",
    "user_persona_tools",
]

HOT_PATH_INDEX_DDL = (
    "CREATE INDEX IF NOT EXISTS ix_experiences_conversation_created ON experiences (conversation_id, created_at)",
    "CREATE INDEX IF NOT EXISTS ix_experiences_unconsolidated ON experiences (created_at) WHERE consolidated = false",
    "CREATE INDEX IF NOT EXISTS ix_sync_messages_conversation_id ON sync_messages (conversation_id)",
    "CREATE INDEX IF NOT EXISTS ix_conversations_source ON conversations (source)",
)

# Create the engine
if DATABASE_URL.startswith("sqlite"):
    from sqlalchemy.pool import NullPool
    engine = create_engine(DATABASE_URL, poolclass=NullPool)

    @event.listens_for(engine, "connect")
    def set_sqlite_pragma(dbapi_connection, connection_record):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()
        dbapi_connection.isolation_level = None

    @event.listens_for(engine, "begin")
    def do_begin(conn):
        conn.exec_driver_sql("BEGIN")

    from db.models import Base
    sqlite_tables = [
        Base.metadata.tables[name]
        for name in SQLITE_SAFE_TABLES
        if name in Base.metadata.tables
    ]
    Base.metadata.create_all(bind=engine, tables=sqlite_tables)
else:
    engine = create_engine(DATABASE_URL, pool_pre_ping=True)


def ensure_prod_schema(db_engine=None, raise_on_error: bool = False):
    """Idempotent prod DDL guard (wayfinder T8).

    DDL CHOICE: ``Base.metadata.create_all`` (check_first=True), NOT Alembic.
    Rationale: the codebase has no Alembic chain and the lifespan/migrate
    steps are already idempotent inspector-gated raw SQL; a minimal Alembic
    setup would add version-table bootstrap complexity for zero gain on a
    single-tenant backend. ``create_all`` is a no-op when tables exist, so
    calling it on every boot and at the top of ``migrate.py`` cannot drift:
    both paths converge on ``db.models`` as the single source of truth, and
    the inspector-gated ALTERs below/there only backfill legacy columns.

    On Postgres this also ensures the ``vector``/``pgcrypto`` extensions
    (needed by ``memory_vectors.embedding`` and ``gen_random_uuid()``
    defaults) before creating tables. On SQLite only ``SQLITE_SAFE_TABLES``
    are created (pgvector has no SQLite DDL). With the default
    ``raise_on_error=False`` it never raises: boot must not fail on the DDL
    guard, so failures are logged at error level and per-block migrations
    continue. ``scripts/migrate.py`` passes ``raise_on_error=True`` to
    surface divergence instead of hiding it.
    """
    from sqlalchemy import text as _text

    eng = db_engine if db_engine is not None else engine
    try:
        if eng.dialect.name == "postgresql":
            try:
                with eng.begin() as conn:
                    conn.execute(_text("CREATE EXTENSION IF NOT EXISTS vector"))
            except Exception:
                pass
            try:
                with eng.begin() as conn:
                    conn.execute(_text('CREATE EXTENSION IF NOT EXISTS "pgcrypto"'))
            except Exception:
                pass
        from db.models import Base as _Base
        if eng.dialect.name == "postgresql":
            _Base.metadata.create_all(bind=eng)
        else:
            _tables = [
                _Base.metadata.tables[name]
                for name in SQLITE_SAFE_TABLES
                if name in _Base.metadata.tables
            ]
            _Base.metadata.create_all(bind=eng, tables=_tables)
        for ddl in HOT_PATH_INDEX_DDL:
            try:
                with eng.begin() as conn:
                    conn.execute(_text(ddl))
            except Exception:
                pass
    except Exception as exc:
        logger.error("Failed to ensure prod schema: %s", exc)
        if raise_on_error:
            raise

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

@contextmanager
def get_db_session():
    """Context manager for thread-safe SQLAlchemy database sessions.

    TRANSACTION RULE (wayfinder T3, issue #251): this context OWNS the
    transaction — a clean exit commits, any exception rolls back and
    re-raises. Callers MUST NOT call ``session.commit()`` inside the block;
    just mutate (``DBClient`` methods ``flush()`` only, never commit) and let
    the context commit. Several call sites (e.g. briefing/check-in endpoints
    in ``agent/main.py``) rely solely on this exit-commit, so removing it
    would silently drop writes.
    """
    db: Session = SessionLocal()
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()
