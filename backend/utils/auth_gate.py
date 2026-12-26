"""Authentication gate for Google Workspace tools.

Provides a single reusable helper that any credentialed Google tool
(Gmail, Calendar, Drive) calls before executing. It checks the Owner's
OAuth tokens, refreshes them if expired, and signals when the user needs
to authenticate via the Vela client app.
"""
from __future__ import annotations

import os
from datetime import datetime
from typing import TYPE_CHECKING

from utils import config, env_keys
from utils.helpers import to_naive_utc
from utils.logger import StructuredLogger

if TYPE_CHECKING:
    from google.oauth2.credentials import Credentials as GoogleCredentials

# Lazy-loaded on first use to avoid eager google.* import memory/latency;
# kept at module scope so tests can patch utils.auth_gate.{Credentials,Request,build}.
Credentials = None
Request = None
build = None


def _credentials_cls():
    if Credentials is not None:
        return Credentials
    from google.oauth2.credentials import Credentials as google_credentials

    return google_credentials


def _request_cls():
    if Request is not None:
        return Request
    from google.auth.transport.requests import Request as google_request

    return google_request


def _build_fn():
    if build is not None:
        return build
    from googleapiclient.discovery import build as google_build

    return google_build

logger = StructuredLogger("AuthGate")

DEFAULT_SCOPES = [
    "https://www.googleapis.com/auth/gmail.modify",
    "https://www.googleapis.com/auth/calendar.events",
    "https://www.googleapis.com/auth/drive.file",
]

def resolve_google_token_data(db) -> dict | None:
    """Resolve Google OAuth token data from the Owner-scoped store.

    Google Workspace credentials belong to the single Owner, not to a
    Conversation, so lookups no longer take a conversation id. Legacy rows
    are copied once into ``owner_oauth_tokens`` by db/migrations.py.
    """
    return db.get_owner_oauth_tokens("google")


# Sentinel value returned when no valid credentials exist.
# Tools check for this and surface the auth-required message to the user.
AUTH_REQUIRED = {"status": "auth_required", "provider": "google"}

_AUTH_MSG = (
    "Google Workspace is not connected for this conversation. "
    "Please authenticate using the Google OAuth button in the Vela app, "
    "then try again."
)


def ensure_google_auth(
    conversation_id: str,
    db,
    scopes: list[str] | None = None,
) -> GoogleCredentials | dict:
    """Verify or refresh Google OAuth credentials for a conversation.

    Args:
        conversation_id: The conversation UUID (used for logging only).
        db: Database client with ``get_owner_oauth_tokens`` /
            ``store_owner_oauth_tokens``.
        scopes: Optional Google API scopes (defaults to Gmail + Calendar + Drive).

    Returns:
        *   ``google.oauth2.credentials.Credentials`` when the Owner has
            valid (or freshly-refreshed) tokens.
        *   ``{"status": "auth_required", "provider": "google"}`` when no
            tokens are available — the caller should tell the user to
            authenticate via the OAuth button in the Vela client app.
    """
    resolved_scopes = scopes or DEFAULT_SCOPES
    logger.info("Running auth gate", conversation_id=conversation_id)

    # 1. Read Owner-scoped tokens (single-tenant Workspace credentials).
    token_data = resolve_google_token_data(db)
    if not token_data:
        logger.info("No OAuth tokens found, auth required", conversation_id=conversation_id)
        return AUTH_REQUIRED

    # 2. Build Credentials object
    client_id = config.get(env_keys.GOOGLE_CLIENT_ID)
    client_secret = config.get(env_keys.GOOGLE_CLIENT_SECRET)

    if not client_id or not client_secret:
        logger.error("GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET not set")
        return AUTH_REQUIRED

    expiry = _parse_expiry(token_data.get("expiry"))

    try:
        creds = _credentials_cls()(
            token=token_data.get("access_token"),
            refresh_token=token_data.get("refresh_token"),
            token_uri="https://oauth2.googleapis.com/token",
            client_id=client_id,
            client_secret=client_secret,
            scopes=token_data.get("scopes", resolved_scopes),
            expiry=expiry,
        )

        # 3. Auto-refresh expired credentials
        if creds.expired and creds.refresh_token:
            logger.info("Access token expired, refreshing", conversation_id=conversation_id)
            creds.refresh(_request_cls()())
            _persist_tokens(db, creds, resolved_scopes)
            logger.info("Refreshed tokens persisted", conversation_id=conversation_id)

        return creds

    except Exception as e:
        logger.error("Auth gate failed", error=str(e), conversation_id=conversation_id)
        return AUTH_REQUIRED


# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------

def _parse_expiry(expiry_str: str | None) -> datetime | None:
    return to_naive_utc(expiry_str)


def _persist_tokens(db, creds: GoogleCredentials, scopes: list[str]) -> None:
    """Write refreshed credentials back to the Owner row, merging existing metadata."""
    existing = db.get_owner_oauth_tokens("google") or {}
    expiry_naive = to_naive_utc(creds.expiry) if creds.expiry else None
    updated = {
        **existing,
        "access_token": creds.token,
        "refresh_token": creds.refresh_token,
        "expiry": expiry_naive.isoformat() if expiry_naive else None,
        "scopes": creds.scopes or scopes,
    }
    updated.pop("client_secret", None)
    db.store_owner_oauth_tokens("google", updated)


def get_authenticated_service(
    api_name: str,
    conversation_id: str,
    api_version: str = "v1",
) -> tuple:
    """Run the auth gate and build an authenticated Google API service.

    Convenience wrapper used by credentialed tools (Gmail, Calendar, etc.)
    to reduce duplication of the auth-check → service-build pattern.

    Args:
        api_name: Google API service name (e.g. ``"gmail"``, ``"calendar"``).
        conversation_id: The conversation UUID.
        api_version: API version string (default ``"v1"``).

    Returns:
        ``(service, None)`` on success, or ``(None, error_string)`` when
        authentication is required.
    """
    from db.database import PostgresDB

    db = PostgresDB()
    creds = ensure_google_auth(conversation_id, db)
    if creds is AUTH_REQUIRED:
        return None, _AUTH_MSG
    service = _build_fn()(api_name, api_version, credentials=creds)
    return service, None
