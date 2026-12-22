"""
Manual database migration runner for Vela backend.
Can be executed directly:
    python backend/scripts/migrate.py
or via uv:
    uv run python backend/scripts/migrate.py
"""

import sys
from pathlib import Path
from dotenv import load_dotenv

# Ensure backend root is on sys.path
backend_dir = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(backend_dir))

# Load .env
load_dotenv(backend_dir / ".env", encoding="utf-8")
load_dotenv(backend_dir.parent / ".env", encoding="utf-8")

from db.session import engine, ensure_prod_schema
from sqlalchemy import inspect, text


def run_migrations():
    print(f"Connecting to database: {engine.url.render_as_string(hide_password=True)} ({engine.dialect.name})")

    # T8: idempotent prod DDL guard FIRST — same ensure_prod_schema() the app
    # lifespan calls, so both paths converge on db.models (no drift, no
    # Alembic). This creates all missing tables on a clean DB; the blocks
    # below only backfill legacy columns/constraints.
    ensure_prod_schema(engine)

    inspector = inspect(engine)
    existing_tables = set(inspector.get_table_names())
    print(f"Existing tables before migration: {sorted(existing_tables)}")

    # 1. Conversations table column migrations
    if "conversations" in existing_tables:
        print("\nChecking 'conversations' columns...")
        cols = {c["name"] for c in inspector.get_columns("conversations")}
        with engine.begin() as conn:
            if "persona" in cols and "agent" not in cols:
                print(" - Renaming column 'persona' -> 'agent'")
                conn.execute(text("ALTER TABLE conversations RENAME COLUMN persona TO agent;"))
            elif "agent" not in cols:
                print(" - Adding column 'agent'")
                conn.execute(text("ALTER TABLE conversations ADD COLUMN agent VARCHAR(50) DEFAULT 'personal assistant' NOT NULL;"))

            if "active_skill" not in cols:
                print(" - Adding column 'active_skill'")
                conn.execute(text("ALTER TABLE conversations ADD COLUMN active_skill VARCHAR(50) DEFAULT NULL;"))

            if "is_pinned" not in cols:
                print(" - Adding column 'is_pinned'")
                conn.execute(text("ALTER TABLE conversations ADD COLUMN is_pinned BOOLEAN DEFAULT FALSE NOT NULL;"))

            if "source" not in cols:
                print(" - Adding column 'source'")
                conn.execute(text("ALTER TABLE conversations ADD COLUMN source VARCHAR(50) DEFAULT 'telegram' NOT NULL;"))
            print("  'conversations' columns up to date.")

    # 2. Tool invocations
    print("\nChecking 'tool_invocations'...")
    if "tool_invocations" not in existing_tables:
        print(" - Creating table 'tool_invocations'")
        with engine.begin() as conn:
            conn.execute(text("""
                CREATE TABLE tool_invocations (
                    request_id VARCHAR(50) PRIMARY KEY,
                    tool_name VARCHAR(100) NOT NULL,
                    status VARCHAR(50) NOT NULL,
                    result TEXT,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                );
            """))
    else:
        print("  'tool_invocations' exists.")

    # 3. Sync messages
    print("\nChecking 'sync_messages'...")
    if "sync_messages" not in existing_tables:
        print(" - Creating table 'sync_messages'")
        conv_id_type = "UUID" if engine.dialect.name == "postgresql" else "VARCHAR(255)"
        with engine.begin() as conn:
            conn.execute(text(f"""
                CREATE TABLE sync_messages (
                    id VARCHAR(50) PRIMARY KEY,
                    conversation_id {conv_id_type} NOT NULL,
                    role VARCHAR(50) NOT NULL,
                    content TEXT NOT NULL,
                    provider VARCHAR(50) NOT NULL,
                    created_at BIGINT NOT NULL,
                    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
                );
            """))
    else:
        print("  'sync_messages' exists.")

    # 4. System settings
    print("\nChecking 'system_settings'...")
    if "system_settings" not in existing_tables:
        print(" - Creating table 'system_settings'")
        if engine.dialect.name == "postgresql":
            updated_at_col = "updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL"
        else:
            updated_at_col = "updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL"
        with engine.begin() as conn:
            conn.execute(text(f"""
                CREATE TABLE system_settings (
                    key VARCHAR(100) PRIMARY KEY,
                    value TEXT NOT NULL,
                    {updated_at_col}
                );
            """))
    else:
        cols = {c["name"] for c in inspector.get_columns("system_settings")}
        if "updated_at" not in cols:
            print(" - Adding column 'updated_at' to 'system_settings'")
            with engine.begin() as conn:
                conn.execute(text("ALTER TABLE system_settings ADD COLUMN updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL;"))
        print("  'system_settings' exists and is up to date.")

    # 5. Briefings
    print("\nChecking 'briefings'...")
    if "briefings" not in existing_tables:
        print(" - Creating table 'briefings'")
        created_at_default = "timezone('utc'::text, now())" if engine.dialect.name == "postgresql" else "CURRENT_TIMESTAMP"
        with engine.begin() as conn:
            conn.execute(text(f"""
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
    else:
        print("  'briefings' exists.")

    # 6. OAuth tokens composite PK (T2: multi-provider per conversation)
    print("\nChecking 'oauth_tokens' primary key...")
    migrate_oauth_tokens_composite_pk(engine)

    # 7. Conversations chat-ID columns to BIGINT on PostgreSQL (T2)
    print("\nChecking 'conversations' chat-ID column types...")
    migrate_chat_ids_bigint(engine)

    print("\nChecking hot-path indexes...")
    ensure_hot_path_indexes(engine)

    # 8. Check-ins (T8 drift fix: lifespan created this table but migrate.py
    # did not — a clean-DB migrate.py run left it missing. Kept in sync with
    # the lifespan block; ensure_prod_schema above already covers it via
    # create_all, this is the legacy backfill for pre-T8 databases.)
    print("\nChecking 'check_ins'...")
    inspector = inspect(engine)
    if "check_ins" not in inspector.get_table_names():
        print(" - Creating table 'check_ins'")
        created_at_default = "timezone('utc'::text, now())" if engine.dialect.name == "postgresql" else "CURRENT_TIMESTAMP"
        id_default = "DEFAULT gen_random_uuid()" if engine.dialect.name == "postgresql" else ""
        with engine.begin() as conn:
            conn.execute(text(f"""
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
                );
            """))
    else:
        print("  'check_ins' exists.")

    migrate_plugin_tables(engine)

    # Verification
    inspector = inspect(engine)
    final_tables = set(inspector.get_table_names())
    print(f"\nMigration complete! Current tables: {sorted(final_tables)}")


def migrate_oauth_tokens_composite_pk(engine):
    """Migrate oauth_tokens PK (conversation_id) -> (conversation_id, provider).

    Lets one Conversation hold google + future providers. Existing
    single-provider rows migrate cleanly (conversation_id was unique).
    Returns True if a migration was applied.
    """
    from sqlalchemy import inspect as sa_inspect
    inspector = sa_inspect(engine)
    if "oauth_tokens" not in inspector.get_table_names():
        return False
    pk_cols = set(
        (inspector.get_pk_constraint("oauth_tokens") or {}).get("constrained_columns", [])
    )
    if pk_cols != {"conversation_id"}:
        print("  'oauth_tokens' PK already composite, skipping.")
        return False
    print("  Migrating 'oauth_tokens' PK -> (conversation_id, provider)...")
    if engine.dialect.name == "postgresql":
        with engine.begin() as conn:
            conn.execute(text("ALTER TABLE oauth_tokens DROP CONSTRAINT IF EXISTS oauth_tokens_pkey;"))
            conn.execute(text("ALTER TABLE oauth_tokens ALTER COLUMN provider SET NOT NULL;"))
            conn.execute(text("ALTER TABLE oauth_tokens ADD PRIMARY KEY (conversation_id, provider);"))
    else:
        # SQLite cannot drop PK constraints; rebuild preserving rows.
        with engine.begin() as conn:
            conn.execute(text("ALTER TABLE oauth_tokens RENAME TO oauth_tokens_legacy;"))
            conn.execute(text("""
                CREATE TABLE oauth_tokens (
                    conversation_id VARCHAR(255) NOT NULL,
                    provider VARCHAR(50) NOT NULL,
                    token_data JSON NOT NULL,
                    created_at TIMESTAMP,
                    updated_at TIMESTAMP,
                    PRIMARY KEY (conversation_id, provider),
                    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
                );
            """))
            conn.execute(text("INSERT INTO oauth_tokens SELECT conversation_id, provider, token_data, created_at, updated_at FROM oauth_tokens_legacy;"))
            conn.execute(text("DROP TABLE oauth_tokens_legacy;"))
    print("  'oauth_tokens' PK migration applied.")
    return True


def migrate_chat_ids_bigint(engine):
    """Widen conversations.telegram_chat_id/discord_channel_id to BIGINT on PG.

    models.py declares BigInteger to match schema.sql; pre-existing INTEGER
    columns would reject Discord snowflakes above 2^31-1. SQLite needs no
    change (its INTEGER already stores 64-bit). Idempotent: only alters
    columns whose current type is not already BIGINT/INT8.
    """
    from sqlalchemy import inspect as sa_inspect
    if engine.dialect.name != "postgresql":
        print("  Non-Postgres dialect, skipping BIGINT widen.")
        return False
    inspector = sa_inspect(engine)
    if "conversations" not in inspector.get_table_names():
        print("  'conversations' table missing, skipping BIGINT widen.")
        return False
    cols = {c["name"]: str(c["type"]) for c in inspector.get_columns("conversations")}
    widened = False
    for chat_col in ("telegram_chat_id", "discord_channel_id"):
        col_type = cols.get(chat_col, "")
        if col_type and "BIGINT" not in col_type.upper() and "INT8" not in col_type.upper():
            print(f"  Widening 'conversations.{chat_col}' to BIGINT...")
            with engine.begin() as conn:
                conn.execute(text(f"ALTER TABLE conversations ALTER COLUMN {chat_col} TYPE BIGINT;"))
            widened = True
    if not widened:
        print("  'conversations' chat-ID columns already BIGINT, skipping.")
    else:
        print("  'conversations' chat-ID widen applied.")
    return widened


def migrate_plugin_tables(db_engine):
    """Ensure plugins, plugin_versions, and installed_plugins tables exist."""
    from db.models import Base as models_base

    table_names = ("plugins", "plugin_versions", "installed_plugins")
    plugin_tables = [
        models_base.metadata.tables[name]
        for name in table_names
        if name in models_base.metadata.tables
    ]
    models_base.metadata.create_all(bind=db_engine, tables=plugin_tables)


def ensure_hot_path_indexes(engine):
    """Create the hot-path indexes idempotently on any provisioned database."""
    from db.session import HOT_PATH_INDEX_DDL
    for ddl in HOT_PATH_INDEX_DDL:
        try:
            with engine.begin() as conn:
                conn.execute(text(ddl))
            print(f"  ok: {ddl.split(' ON ')[0].split('IF NOT EXISTS ')[-1]}")
        except Exception as e:
            print(f"  skipped ({e}): {ddl}")


if __name__ == "__main__":
    run_migrations()
