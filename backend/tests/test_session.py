import pytest
from db.session import get_db_session
from sqlalchemy.orm import Session

def test_get_db_session():
    with get_db_session() as session:
        assert isinstance(session, Session)
        # Run a simple raw SQL query to test connectivity
        from sqlalchemy import text
        result = session.execute(text("SELECT 1")).scalar()
        assert result == 1


def test_savepoint_release_keeps_outer_transaction_open():
    """A nested SAVEPOINT must not commit the outer transaction.

    Regression for the SQLite pysqlite driver silently starting the transaction
    at the first SAVEPOINT: releasing it then committed (and fsynced) every
    operation. With an explicit BEGIN, rollback still discards nested writes.
    The read-only lead-in mirrors the sync endpoints (SELECTs before the first
    SAVEPOINT), where no earlier DML has begun the transaction.
    """
    from db.models import Conversation

    nested_id = "regression-savepoint-nested"
    with get_db_session() as session:
        session.query(Conversation).filter_by(id=nested_id).count()
        with session.begin_nested():
            session.add(Conversation(id=nested_id, title="nested", source="android_client"))
            session.flush()
        session.rollback()

    with get_db_session() as session:
        assert session.query(Conversation).filter_by(id=nested_id).first() is None
