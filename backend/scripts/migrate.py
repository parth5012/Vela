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

from sqlalchemy import inspect  # noqa: E402

from db.migrations import (  # noqa: E402
    ensure_hot_path_indexes,
    migrate_briefings_table,
    migrate_chat_columns_bigint,
    migrate_check_ins_table,
    migrate_conversations_columns,
    migrate_oauth_tokens_composite_pk,
    migrate_owner_oauth_tokens,
    migrate_plugin_tables,
    migrate_sync_messages_table,
    migrate_system_settings_table,
    migrate_tool_invocations_table,
)
from db.session import engine, ensure_prod_schema  # noqa: E402


def run_migrations():
    print(f"Connecting to database: {engine.url.render_as_string(hide_password=True)} ({engine.dialect.name})")

    # T8: idempotent prod DDL guard FIRST — same ensure_prod_schema() the app
    # lifespan calls, so both paths converge on db.models (no drift, no
    # Alembic). This creates all missing tables on a clean DB; the blocks
    # below only backfill legacy columns/constraints.
    ensure_prod_schema(engine, raise_on_error=True)

    inspector = inspect(engine)
    existing_tables = set(inspector.get_table_names())
    print(f"Existing tables before migration: {sorted(existing_tables)}")

    # 1. Conversations table column migrations
    print("\nChecking 'conversations' columns...")
    migrate_conversations_columns(engine, raise_on_error=True, echo=print)
    print("  'conversations' columns up to date.")

    # 2. Tool invocations
    print("\nChecking 'tool_invocations'...")
    if not migrate_tool_invocations_table(engine, raise_on_error=True, echo=print):
        print("  'tool_invocations' exists.")

    # 3. Sync messages
    print("\nChecking 'sync_messages'...")
    if not migrate_sync_messages_table(engine, raise_on_error=True, echo=print):
        print("  'sync_messages' exists.")

    # 4. System settings
    print("\nChecking 'system_settings'...")
    if not migrate_system_settings_table(engine, raise_on_error=True, echo=print):
        print("  'system_settings' exists and is up to date.")

    # 5. Briefings
    print("\nChecking 'briefings'...")
    if not migrate_briefings_table(engine, raise_on_error=True, echo=print):
        print("  'briefings' exists.")

    # 6. OAuth tokens composite PK + Owner-scoped credential seed
    print("\nChecking 'oauth_tokens' primary key...")
    migrate_oauth_tokens_composite_pk(engine, raise_on_error=True, echo=print)
    print("\nChecking 'owner_oauth_tokens'...")
    if not migrate_owner_oauth_tokens(engine, raise_on_error=True, echo=print):
        print("  'owner_oauth_tokens' exists and is up to date.")

    # 7. Conversations chat-ID columns to BIGINT on PostgreSQL (T2)
    print("\nChecking 'conversations' chat-ID column types...")
    migrate_chat_columns_bigint(engine, raise_on_error=True, echo=print)

    print("\nChecking hot-path indexes...")
    ensure_hot_path_indexes(engine)

    # 8. Check-ins (T8 drift fix: lifespan created this table but migrate.py
    # did not — a clean-DB migrate.py run left it missing. Kept in sync with
    # the lifespan block; ensure_prod_schema above already covers it via
    # create_all, this is the legacy backfill for pre-T8 databases.)
    print("\nChecking 'check_ins'...")
    if not migrate_check_ins_table(engine, raise_on_error=True, echo=print):
        print("  'check_ins' exists.")

    migrate_plugin_tables(engine)

    # Verification
    inspector = inspect(engine)
    final_tables = set(inspector.get_table_names())
    print(f"\nMigration complete! Current tables: {sorted(final_tables)}")


if __name__ == "__main__":
    run_migrations()
