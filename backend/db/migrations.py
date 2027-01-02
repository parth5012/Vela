"""Single authority for Vela's idempotent raw-SQL migrations.

The FastAPI lifespan (``agent/main.py``) and the CLI runner
(``scripts/migrate.py``) both call these functions, so the two paths cannot
drift. Each concern keeps its own dialect guard, inspector gate and error
boundary. Errors are logged and swallowed by default because app boot must
stay tolerant; ``migrate.py`` passes ``raise_on_error=True`` to fail fast.
"""

import json
from collections.abc import Callable

import sqlalchemy

from utils.logger import StructuredLogger

logger = StructuredLogger("VelaMigrations")

Echo = Callable[[str], None]


def _say(echo: Echo | None, message: str) -> None:
    if echo is not None:
        echo(message)


def migrate_conversations_columns(
    engine, *, raise_on_error: bool = False, echo: Echo | None = None
) -> None:
    """Backfill legacy ``conversations`` columns (agent, active_skill, is_pinned, source)."""
    try:
        columns = [col["name"] for col in sqlalchemy.inspect(engine).get_columns("conversations")]
        if "persona" in columns and "agent" not in columns:
            _say(echo, " - Renaming column 'persona' -> 'agent'")
            logger.info("Database migration: renaming 'persona' column to 'agent'")
            with engine.begin() as conn:
                conn.execute(sqlalchemy.text("ALTER TABLE conversations RENAME COLUMN persona TO agent"))
        elif "agent" not in columns:
            _say(echo, " - Adding column 'agent'")
            logger.info("Database migration: adding 'agent' column to 'conversations' table")
            with engine.begin() as conn:
                conn.execute(sqlalchemy.text("ALTER TABLE conversations ADD COLUMN agent VARCHAR(50) DEFAULT 'personal assistant' NOT NULL"))
        if "active_skill" not in columns:
            _say(echo, " - Adding column 'active_skill'")
            logger.info("Database migration: adding 'active_skill' column to 'conversations' table")
            with engine.begin() as conn:
                conn.execute(sqlalchemy.text("ALTER TABLE conversations ADD COLUMN active_skill VARCHAR(50) DEFAULT NULL"))
        if "is_pinned" not in columns:
            _say(echo, " - Adding column 'is_pinned'")
            logger.info("Database migration: adding 'is_pinned' column to 'conversations' table")
            with engine.begin() as conn:
                conn.execute(sqlalchemy.text("ALTER TABLE conversations ADD COLUMN is_pinned BOOLEAN DEFAULT FALSE NOT NULL"))
        if "source" not in columns:
            _say(echo, " - Adding column 'source'")
            logger.info("Database migration: adding 'source' column to 'conversations' table")
            with engine.begin() as conn:
                conn.execute(sqlalchemy.text("ALTER TABLE conversations ADD COLUMN source VARCHAR(50) DEFAULT 'telegram' NOT NULL"))
    except Exception as exc:
        logger.error("Failed to run conversations table migration", error=str(exc))
        if raise_on_error:
            raise


def migrate_tool_invocations_table(
    engine, *, raise_on_error: bool = False, echo: Echo | None = None
) -> bool:
    """Create the ``tool_invocations`` table when missing."""
    try:
        if "tool_invocations" in sqlalchemy.inspect(engine).get_table_names():
            return False
        _say(echo, " - Creating table 'tool_invocations'")
        logger.info("Database migration: creating 'tool_invocations' table")
        with engine.begin() as conn:
            conn.execute(sqlalchemy.text("""
                CREATE TABLE tool_invocations (
                    request_id VARCHAR(50) PRIMARY KEY,
                    tool_name VARCHAR(100) NOT NULL,
                    status VARCHAR(50) NOT NULL,
                    result TEXT,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                )
            """))
        return True
    except Exception as exc:
        logger.error("Failed to create tool_invocations table", error=str(exc))
        if raise_on_error:
            raise
        return False


def migrate_sync_messages_table(
    engine, *, raise_on_error: bool = False, echo: Echo | None = None
) -> bool:
    """Create the ``sync_messages`` table when missing."""
    try:
        if "sync_messages" in sqlalchemy.inspect(engine).get_table_names():
            return False
        _say(echo, " - Creating table 'sync_messages'")
        logger.info("Database migration: creating 'sync_messages' table")
        conv_id_type = "UUID" if engine.dialect.name == "postgresql" else "VARCHAR(255)"
        with engine.begin() as conn:
            conn.execute(sqlalchemy.text(f"""
                CREATE TABLE sync_messages (
                    id VARCHAR(50) PRIMARY KEY,
                    conversation_id {conv_id_type} NOT NULL,
                    role VARCHAR(50) NOT NULL,
                    content TEXT NOT NULL,
                    provider VARCHAR(50) NOT NULL,
                    created_at BIGINT NOT NULL,
                    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
                )
            """))
        return True
    except Exception as exc:
        logger.error("Failed to create sync_messages table", error=str(exc))
        if raise_on_error:
            raise
        return False


def migrate_system_settings_table(
    engine, *, raise_on_error: bool = False, echo: Echo | None = None
) -> bool:
    """Create the ``system_settings`` table, or add its ``updated_at`` column."""
    try:
        inspector = sqlalchemy.inspect(engine)
        if "system_settings" not in inspector.get_table_names():
            _say(echo, " - Creating table 'system_settings'")
            logger.info("Database migration: creating 'system_settings' table")
            if engine.dialect.name == "postgresql":
                updated_at_col = "updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL"
            else:
                updated_at_col = "updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL"
            with engine.begin() as conn:
                conn.execute(sqlalchemy.text(f"""
                    CREATE TABLE system_settings (
                        key VARCHAR(100) PRIMARY KEY,
                        value TEXT NOT NULL,
                        {updated_at_col}
                    )
                """))
            return True
        columns = [col["name"] for col in inspector.get_columns("system_settings")]
        if "updated_at" not in columns:
            _say(echo, " - Adding column 'updated_at' to 'system_settings'")
            logger.info("Database migration: adding 'updated_at' column to 'system_settings' table")
            with engine.begin() as conn:
                conn.execute(sqlalchemy.text("ALTER TABLE system_settings ADD COLUMN updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL"))
            return True
        return False
    except Exception as exc:
        logger.error("Failed to create/migrate system_settings table", error=str(exc))
        if raise_on_error:
            raise
        return False


def migrate_briefings_table(
    engine, *, raise_on_error: bool = False, echo: Echo | None = None
) -> bool:
    """Create the ``briefings`` table (and its date index) when missing."""
    try:
        if "briefings" in sqlalchemy.inspect(engine).get_table_names():
            return False
        _say(echo, " - Creating table 'briefings'")
        logger.info("Database migration: creating 'briefings' table")
        created_at_default = "timezone('utc'::text, now())" if engine.dialect.name == "postgresql" else "CURRENT_TIMESTAMP"
        with engine.begin() as conn:
            conn.execute(sqlalchemy.text(f"""
                CREATE TABLE briefings (
                    id VARCHAR(36) PRIMARY KEY,
                    user_id VARCHAR(255),
                    date VARCHAR(10) NOT NULL,
                    summary_text TEXT,
                    sections_json JSON,
                    created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT {created_at_default} NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_briefings_date ON briefings(date);
            """))
        return True
    except Exception as exc:
        logger.error("Failed to create briefings table", error=str(exc))
        if raise_on_error:
            raise
        return False


def migrate_check_ins_table(
    engine, *, raise_on_error: bool = False, echo: Echo | None = None
) -> bool:
    """Create the ``check_ins`` table when missing."""
    try:
        if "check_ins" in sqlalchemy.inspect(engine).get_table_names():
            return False
        _say(echo, " - Creating table 'check_ins'")
        logger.info("Database migration: creating 'check_ins' table")
        created_at_default = "timezone('utc'::text, now())" if engine.dialect.name == "postgresql" else "CURRENT_TIMESTAMP"
        id_default = "DEFAULT gen_random_uuid()" if engine.dialect.name == "postgresql" else ""
        with engine.begin() as conn:
            conn.execute(sqlalchemy.text(f"""
                CREATE TABLE check_ins (
                    id UUID PRIMARY KEY {id_default},
                    conversation_id UUID REFERENCES conversations(id) ON DELETE CASCADE NOT NULL,
                    date VARCHAR(10) NOT NULL,
                    mood INTEGER NOT NULL CHECK (mood >= 1 AND mood <= 5),
                    energy INTEGER NOT NULL CHECK (energy >= 1 AND energy <= 5),
                    win TEXT,
                    carrying TEXT,
                    note TEXT,
                    source VARCHAR(50) DEFAULT 'android_client' NOT NULL,
                    created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT {created_at_default} NOT NULL,
                    updated_at TIMESTAMP WITHOUT TIME ZONE DEFAULT {created_at_default} NOT NULL,
                    CONSTRAINT uq_checkins_conversation_date UNIQUE (conversation_id, date)
                )
            """))
        return True
    except Exception as exc:
        logger.error("Failed to create check_ins table", error=str(exc))
        if raise_on_error:
            raise
        return False


def migrate_oauth_tokens_composite_pk(
    engine, *, raise_on_error: bool = False, echo: Echo | None = None
) -> bool:
    """Migrate oauth_tokens PK (conversation_id) -> (conversation_id, provider).

    Lets one Conversation hold google + future providers. Existing
    single-provider rows migrate cleanly (conversation_id was unique).
    Returns True if a migration was applied.
    """
    try:
        inspector = sqlalchemy.inspect(engine)
        if "oauth_tokens" not in inspector.get_table_names():
            return False
        pk_cols = set(
            (inspector.get_pk_constraint("oauth_tokens") or {}).get("constrained_columns", [])
        )
        if pk_cols != {"conversation_id"}:
            _say(echo, "  'oauth_tokens' PK already composite, skipping.")
            return False
        _say(echo, "  Migrating 'oauth_tokens' PK -> (conversation_id, provider)...")
        logger.info("Database migration: oauth_tokens PK -> (conversation_id, provider)")
        if engine.dialect.name == "postgresql":
            with engine.begin() as conn:
                conn.execute(sqlalchemy.text("ALTER TABLE oauth_tokens DROP CONSTRAINT IF EXISTS oauth_tokens_pkey"))
                conn.execute(sqlalchemy.text("ALTER TABLE oauth_tokens ALTER COLUMN provider SET NOT NULL"))
                conn.execute(sqlalchemy.text("ALTER TABLE oauth_tokens ADD PRIMARY KEY (conversation_id, provider)"))
        else:
            with engine.begin() as conn:
                conn.execute(sqlalchemy.text("ALTER TABLE oauth_tokens RENAME TO oauth_tokens_legacy"))
                conn.execute(sqlalchemy.text("""
                    CREATE TABLE oauth_tokens (
                        conversation_id VARCHAR(255) NOT NULL,
                        provider VARCHAR(50) NOT NULL,
                        token_data JSON NOT NULL,
                        created_at TIMESTAMP,
                        updated_at TIMESTAMP,
                        PRIMARY KEY (conversation_id, provider),
                        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
                    )
                """))
                conn.execute(sqlalchemy.text("INSERT INTO oauth_tokens SELECT conversation_id, provider, token_data, created_at, updated_at FROM oauth_tokens_legacy"))
                conn.execute(sqlalchemy.text("DROP TABLE oauth_tokens_legacy"))
        _say(echo, "  'oauth_tokens' PK migration applied.")
        return True
    except Exception as exc:
        logger.error("Failed to migrate oauth_tokens primary key", error=str(exc))
        if raise_on_error:
            raise
        return False


LEGACY_GLOBAL_OAUTH_CONVERSATION_ID = "00000000-0000-0000-0000-000000000001"


def migrate_owner_oauth_tokens(
    engine, *, raise_on_error: bool = False, echo: Echo | None = None
) -> bool:
    """Create ``owner_oauth_tokens`` and seed it once from the best legacy row.

    Google credentials belong to the single Owner, not to a Conversation, so
    they move out of ``oauth_tokens``. The copy is non-destructive: legacy
    rows stay untouched. Seed priority is the legacy global-sentinel row, then
    the legacy ``'global'`` key, then the most recently updated google row.
    Idempotent: an already-populated owner table is never overwritten.
    """
    try:
        inspector = sqlalchemy.inspect(engine)
        created = False
        if "owner_oauth_tokens" not in inspector.get_table_names():
            _say(echo, " - Creating table 'owner_oauth_tokens'")
            logger.info("Database migration: creating 'owner_oauth_tokens' table")
            with engine.begin() as conn:
                conn.execute(sqlalchemy.text("""
                    CREATE TABLE owner_oauth_tokens (
                        provider VARCHAR(50) PRIMARY KEY,
                        token_data JSON NOT NULL,
                        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                    )
                """))
            created = True

        if "oauth_tokens" not in inspector.get_table_names():
            _say(echo, "  'oauth_tokens' table missing, nothing to seed.")
            return created

        with engine.begin() as conn:
            populated = conn.execute(
                sqlalchemy.text("SELECT COUNT(*) FROM owner_oauth_tokens")
            ).scalar()
            if populated:
                _say(echo, "  'owner_oauth_tokens' already populated, skipping seed.")
                return created

            candidates = (
                (
                    sqlalchemy.text(
                        "SELECT token_data FROM oauth_tokens WHERE provider = 'google' "
                        "AND CAST(conversation_id AS TEXT) = :cid "
                        "ORDER BY updated_at DESC NULLS LAST"
                    ),
                    {"cid": LEGACY_GLOBAL_OAUTH_CONVERSATION_ID},
                ),
                (
                    sqlalchemy.text(
                        "SELECT token_data FROM oauth_tokens WHERE provider = 'google' "
                        "AND CAST(conversation_id AS TEXT) = 'global' "
                        "ORDER BY updated_at DESC NULLS LAST"
                    ),
                    {},
                ),
                (
                    sqlalchemy.text(
                        "SELECT token_data FROM oauth_tokens WHERE provider = 'google' "
                        "ORDER BY updated_at DESC NULLS LAST"
                    ),
                    {},
                ),
            )
            for query, params in candidates:
                row = conn.execute(query, params).first()
                if row is None or row[0] is None:
                    continue
                token_data = row[0]
                token_dict = token_data if isinstance(token_data, dict) else json.loads(token_data)
                from db.models import OwnerOAuthToken

                conn.execute(
                    OwnerOAuthToken.__table__.insert().values(
                        provider="google", token_data=token_dict
                    )
                )
                _say(echo, "  Seeded 'owner_oauth_tokens' from a legacy oauth_tokens row.")
                logger.info("Database migration: seeded owner_oauth_tokens from legacy oauth_tokens")
                return True

            _say(echo, "  No legacy google tokens found to seed.")
            return created
    except Exception as exc:
        logger.error("Failed to migrate owner_oauth_tokens", error=str(exc))
        if raise_on_error:
            raise
        return False


def migrate_chat_columns_bigint(
    engine, *, raise_on_error: bool = False, echo: Echo | None = None
) -> bool:
    """Widen conversations.telegram_chat_id/discord_channel_id to BIGINT on PG.

    models.py declares BigInteger to match schema.sql; pre-existing INTEGER
    columns would reject Discord snowflakes above 2^31-1. SQLite needs no
    change (its INTEGER already stores 64-bit). Idempotent: only alters
    columns whose current type is not already BIGINT/INT8.
    """
    try:
        if engine.dialect.name != "postgresql":
            _say(echo, "  Non-Postgres dialect, skipping BIGINT widen.")
            return False
        inspector = sqlalchemy.inspect(engine)
        if "conversations" not in inspector.get_table_names():
            _say(echo, "  'conversations' table missing, skipping BIGINT widen.")
            return False
        cols = {c["name"]: str(c["type"]) for c in inspector.get_columns("conversations")}
        widened = False
        for chat_col in ("telegram_chat_id", "discord_channel_id"):
            col_type = cols.get(chat_col, "")
            if col_type and "BIGINT" not in col_type.upper() and "INT8" not in col_type.upper():
                _say(echo, f"  Widening 'conversations.{chat_col}' to BIGINT...")
                logger.info(f"Database migration: widening conversations.{chat_col} to BIGINT")
                with engine.begin() as conn:
                    conn.execute(sqlalchemy.text(f"ALTER TABLE conversations ALTER COLUMN {chat_col} TYPE BIGINT"))
                widened = True
        if not widened:
            _say(echo, "  'conversations' chat-ID columns already BIGINT, skipping.")
        else:
            _say(echo, "  'conversations' chat-ID widen applied.")
        return widened
    except Exception as exc:
        logger.error("Failed to widen conversations chat-ID columns to BIGINT", error=str(exc))
        if raise_on_error:
            raise
        return False


def migrate_plugin_tables(
    engine, *, raise_on_error: bool = False, echo: Echo | None = None
) -> None:
    """Ensure the plugin tables exist (models own their definitions)."""
    try:
        from db.models import Base as models_base

        table_names = ("plugins", "plugin_versions", "installed_plugins", "user_persona_tools")
        plugin_tables = [
            models_base.metadata.tables[name]
            for name in table_names
            if name in models_base.metadata.tables
        ]
        models_base.metadata.create_all(bind=engine, tables=plugin_tables)
        _say(echo, "  Plugin tables ensured.")
    except Exception as exc:
        logger.error("Failed to migrate plugin tables", error=str(exc))
        if raise_on_error:
            raise


def ensure_hot_path_indexes(
    engine, *, raise_on_error: bool = False, echo: Echo | None = None
) -> None:
    """Create the hot-path indexes idempotently on any provisioned database."""
    from db.session import HOT_PATH_INDEX_DDL

    for ddl in HOT_PATH_INDEX_DDL:
        try:
            with engine.begin() as conn:
                conn.execute(sqlalchemy.text(ddl))
            _say(echo, f"  ok: {ddl.split(' ON ')[0].split('IF NOT EXISTS ')[-1]}")
        except Exception as exc:
            _say(echo, f"  skipped ({exc}): {ddl}")
            logger.error("Failed to create hot-path index", error=str(exc))
            if raise_on_error:
                raise


def run_migrations(engine, *, raise_on_error: bool = False) -> None:
    """Run every idempotent migration once, in the lifespan's historical order.

    The oauth PK rebuild and the chat-ID BIGINT widen keep their original boot
    boundary: they abort startup on failure. The other blocks log and continue
    unless ``raise_on_error`` is set (migrate.py passes True for all of them).
    """
    migrate_conversations_columns(engine, raise_on_error=raise_on_error)
    migrate_tool_invocations_table(engine, raise_on_error=raise_on_error)
    migrate_sync_messages_table(engine, raise_on_error=raise_on_error)
    migrate_system_settings_table(engine, raise_on_error=raise_on_error)
    migrate_briefings_table(engine, raise_on_error=raise_on_error)
    migrate_check_ins_table(engine, raise_on_error=raise_on_error)
    migrate_oauth_tokens_composite_pk(engine, raise_on_error=True)
    migrate_owner_oauth_tokens(engine, raise_on_error=raise_on_error)
    migrate_chat_columns_bigint(engine, raise_on_error=True)
    ensure_hot_path_indexes(engine, raise_on_error=raise_on_error)
    migrate_plugin_tables(engine, raise_on_error=raise_on_error)
