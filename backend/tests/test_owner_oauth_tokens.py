"""Owner-scoped OAuth storage: DBClient round-trip and one-time legacy seed."""

import json
from datetime import datetime

from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

from db.client import DBClient
from db.migrations import LEGACY_GLOBAL_OAUTH_CONVERSATION_ID, migrate_owner_oauth_tokens
from db.models import Base, Conversation, OAuthToken


def _legacy_engine(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'legacy.db'}")
    Base.metadata.create_all(
        bind=engine,
        tables=[
            Base.metadata.tables["conversations"],
            Base.metadata.tables["oauth_tokens"],
        ],
    )
    return engine


def _seed(engine, rows):
    session_local = sessionmaker(bind=engine)
    with session_local() as session:
        for conversation_id, token, updated_at in rows:
            session.add(Conversation(id=conversation_id, title="legacy"))
            session.add(
                OAuthToken(
                    conversation_id=conversation_id,
                    provider="google",
                    token=token,
                    updated_at=updated_at,
                )
            )
        session.commit()


def _owner_rows(engine):
    with engine.connect() as conn:
        rows = conn.execute(text("SELECT provider, token_data FROM owner_oauth_tokens")).fetchall()
    return {
        provider: json.loads(raw) if isinstance(raw, str) else raw
        for provider, raw in rows
    }


def test_migration_creates_table_and_prefers_global_sentinel(tmp_path):
    engine = _legacy_engine(tmp_path)
    _seed(
        engine,
        [
            (LEGACY_GLOBAL_OAUTH_CONVERSATION_ID, {"access_token": "sentinel"}, datetime(2020, 1, 1)),
            ("global", {"access_token": "legacy-global"}, datetime(2025, 1, 1)),
            ("conv-other", {"access_token": "newest"}, datetime(2026, 1, 1)),
        ],
    )

    assert migrate_owner_oauth_tokens(engine, raise_on_error=True) is True

    assert _owner_rows(engine) == {"google": {"access_token": "sentinel"}}


def test_migration_falls_back_to_legacy_global_key(tmp_path):
    engine = _legacy_engine(tmp_path)
    _seed(
        engine,
        [
            ("global", {"access_token": "legacy-global"}, datetime(2020, 1, 1)),
            ("conv-other", {"access_token": "newest"}, datetime(2026, 1, 1)),
        ],
    )

    migrate_owner_oauth_tokens(engine, raise_on_error=True)

    assert _owner_rows(engine) == {"google": {"access_token": "legacy-global"}}


def test_migration_falls_back_to_latest_google_row(tmp_path):
    engine = _legacy_engine(tmp_path)
    _seed(
        engine,
        [
            ("conv-old", {"access_token": "old"}, datetime(2020, 1, 1)),
            ("conv-new", {"access_token": "new"}, datetime(2026, 1, 1)),
        ],
    )

    migrate_owner_oauth_tokens(engine, raise_on_error=True)

    assert _owner_rows(engine) == {"google": {"access_token": "new"}}


def test_migration_is_idempotent_and_keeps_legacy_rows(tmp_path):
    engine = _legacy_engine(tmp_path)
    _seed(engine, [(LEGACY_GLOBAL_OAUTH_CONVERSATION_ID, {"access_token": "first"}, datetime(2025, 1, 1))])

    migrate_owner_oauth_tokens(engine, raise_on_error=True)
    with engine.begin() as conn:
        conn.execute(text("UPDATE oauth_tokens SET token_data = '{\"access_token\": \"second\"}'"))
    migrate_owner_oauth_tokens(engine, raise_on_error=True)

    assert _owner_rows(engine) == {"google": {"access_token": "first"}}
    with engine.connect() as conn:
        assert conn.execute(text("SELECT COUNT(*) FROM oauth_tokens")).scalar() == 1


def test_dbclient_owner_oauth_roundtrip(isolated_db):
    with isolated_db.session() as session:
        client = DBClient(session)
        assert client.get_owner_oauth_tokens("google") is None
        client.store_owner_oauth_tokens("google", {"access_token": "at-1"})

    with isolated_db.session() as session:
        client = DBClient(session)
        assert client.get_owner_oauth_tokens("google") == {"access_token": "at-1"}
        client.store_owner_oauth_tokens("google", {"access_token": "at-2"})

    with isolated_db.session() as session:
        assert DBClient(session).get_owner_oauth_tokens("google") == {"access_token": "at-2"}
