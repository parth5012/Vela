from utils.logger import StructuredLogger
from db.session import get_db_session
from db.client import DBClient

class PostgresDB:
    """Database client proxy that routes requests through SQLAlchemy to avoid DNS/HTTP API failures.

    Transaction rule (wayfinder T3, issue #251): ``get_db_session`` owns
    commit-on-clean-exit, so methods below never call ``session.commit()``
    and DB outages propagate to the caller (fail-loud) instead of returning
    mock IDs that would poison Conversation/Experience foreign keys.
    """

    def __init__(self):
        self.logger = StructuredLogger("PostgresDB")
        self.logger.info("Initialized PostgresDB client wrapper using SQLAlchemy")

    def get_or_create_conversation(self, telegram_chat_id: int) -> str:
        self.logger.info("Fetching conversation via SQLAlchemy", telegram_chat_id=telegram_chat_id)
        try:
            with get_db_session() as session:
                client = DBClient(session)
                conv = client.get_or_create_conversation(telegram_chat_id)
                return conv.id
        except Exception as e:
            self.logger.error("Database query failed", error=str(e), telegram_chat_id=telegram_chat_id)
            raise

    def store_oauth_tokens(self, conversation_id: str, provider: str, token_data: dict) -> bool:
        """Persist OAuth tokens. Returns True on success, raises on failure."""
        self.logger.info("Storing OAuth tokens via SQLAlchemy", conversation_id=conversation_id, provider=provider)
        try:
            with get_db_session() as session:
                client = DBClient(session)
                client.store_oauth_token(conversation_id, provider, token_data)
                self.logger.info("Successfully saved OAuth tokens", conversation_id=conversation_id, provider=provider)
                return True
        except Exception as e:
            self.logger.error("Failed to store OAuth tokens", error=str(e), conversation_id=conversation_id, provider=provider)
            raise

    def get_oauth_tokens(self, conversation_id: str, provider: str) -> dict | None:
        self.logger.info("Retrieving OAuth tokens via SQLAlchemy", conversation_id=conversation_id, provider=provider)
        try:
            with get_db_session() as session:
                client = DBClient(session)
                token_record = client.get_oauth_token(conversation_id, provider)
                tokens = token_record.token if token_record else None
                self.logger.info("OAuth tokens query result", conversation_id=conversation_id, provider=provider, found=tokens is not None)
                return tokens
        except Exception as e:
            self.logger.error("Failed to retrieve OAuth tokens", error=str(e), conversation_id=conversation_id, provider=provider)
            return None

    def store_owner_oauth_tokens(self, provider: str, token_data: dict) -> bool:
        """Persist Owner-scoped OAuth tokens. Returns True on success, raises on failure."""
        self.logger.info("Storing owner OAuth tokens via SQLAlchemy", provider=provider)
        try:
            with get_db_session() as session:
                client = DBClient(session)
                client.store_owner_oauth_tokens(provider, token_data)
                self.logger.info("Successfully saved owner OAuth tokens", provider=provider)
                return True
        except Exception as e:
            self.logger.error("Failed to store owner OAuth tokens", error=str(e), provider=provider)
            raise

    def get_owner_oauth_tokens(self, provider: str) -> dict | None:
        """Read Owner-scoped OAuth token data. Returns None on absence or error."""
        self.logger.info("Retrieving owner OAuth tokens via SQLAlchemy", provider=provider)
        try:
            with get_db_session() as session:
                client = DBClient(session)
                tokens = client.get_owner_oauth_tokens(provider)
                self.logger.info("Owner OAuth tokens query result", provider=provider, found=tokens is not None)
                return tokens
        except Exception as e:  # noqa: BLE001
            self.logger.error("Failed to retrieve owner OAuth tokens", error=str(e), provider=provider)
            return None

    def get_latest_oauth_tokens(self, provider: str) -> dict | None:
        self.logger.info("Retrieving latest OAuth tokens SQLAlchemy", provider=provider)
        try:
            from db.models import OAuthToken
            with get_db_session() as session:
                token_record = session.query(OAuthToken).filter_by(provider=provider).order_by(OAuthToken.updated_at.desc()).first()
                tokens = token_record.token if token_record else None
                self.logger.info("Latest OAuth tokens query result", provider=provider, found=tokens is not None)
                return tokens
        except Exception as e:
            self.logger.error("Failed to retrieve latest OAuth tokens", error=str(e), provider=provider)
            return None

    def get_system_setting(self, key: str) -> str | None:
        self.logger.info("Retrieving system setting", key=key)
        try:
            with get_db_session() as session:
                client = DBClient(session)
                return client.get_system_setting(key)
        except Exception as e:
            self.logger.error("Failed to retrieve system setting", error=str(e), key=key)
            return None

    def set_system_setting(self, key: str, value: str) -> bool:
        self.logger.info("Updating system setting", key=key)
        try:
            with get_db_session() as session:
                client = DBClient(session)
                client.set_system_setting(key, value)
                return True
        except Exception as e:
            self.logger.error("Failed to update system setting", error=str(e), key=key)
            return False

    def get_or_create_discord_conversation(self, discord_channel_id: int) -> str:
        self.logger.info("Fetching Discord conversation via SQLAlchemy", discord_channel_id=discord_channel_id)
        try:
            with get_db_session() as session:
                client = DBClient(session)
                conv = client.get_or_create_discord_conversation(discord_channel_id)
                return conv.id
        except Exception as e:
            self.logger.error("Database query failed", error=str(e), discord_channel_id=discord_channel_id)
            raise

    def save_experience(self, conversation_id: str, user_query: str, agent_response: str) -> str | None:
        self.logger.info("Saving experience via SQLAlchemy", conversation_id=conversation_id)
        try:
            with get_db_session() as session:
                client = DBClient(session)
                exp = client.save_experience(conversation_id, user_query, agent_response)
                return exp.id
        except Exception as e:
            self.logger.error("Failed to save experience", error=str(e), conversation_id=conversation_id)
            return None

    def update_conversation_active_skill(self, conversation_id: str, active_skill: str | None) -> bool:
        self.logger.info("Updating active skill via SQLAlchemy", conversation_id=conversation_id, active_skill=active_skill)
        try:
            with get_db_session() as session:
                client = DBClient(session)
                conv = client.update_conversation_active_skill(conversation_id, active_skill)
                if conv:
                    return True
                return False
        except Exception as e:
            self.logger.error("Failed to update active skill", error=str(e), conversation_id=conversation_id)
            return False

# Backward compatibility alias
SupabaseDB = PostgresDB
