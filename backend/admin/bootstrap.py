"""First-boot Render API key encryption and plaintext env-var cleanup."""

from __future__ import annotations

import httpx
from sqlalchemy.orm import Session

from admin.crypto import decrypt, encrypt
from admin.render_api import RenderAPIClient, RenderAPIError
from db.client import DBClient
from db.session import get_db_session
from utils import config, env_keys
from utils.logger import StructuredLogger

RENDER_API_KEY_SETTING = "render_api_key_encrypted"

logger = StructuredLogger("admin.bootstrap")


def get_stored_render_key(db_session: Session, vela_api_key: str) -> str | None:
    """Retrieve and decrypt the stored Render API key, or return None if unset."""
    ciphertext = DBClient(db_session).get_system_setting(RENDER_API_KEY_SETTING)
    if not ciphertext:
        return None
    return decrypt(ciphertext, vela_api_key)


def store_render_key(db_session: Session, render_api_key: str, vela_api_key: str) -> None:
    """Encrypt and store the Render API key in system_settings."""
    ciphertext = encrypt(render_api_key, vela_api_key)
    DBClient(db_session).set_system_setting(RENDER_API_KEY_SETTING, ciphertext)


def bootstrap_render_key() -> bool:
    """On first Render boot, delete plaintext RENDER_API_KEY, store encrypted, and redeploy once."""
    if config.get(env_keys.RENDER) != "true":
        return False

    render_api_key = config.get(env_keys.RENDER_API_KEY)
    if not render_api_key or not render_api_key.strip():
        return False

    vela_api_key = config.get(env_keys.VELA_API_KEY)
    if not vela_api_key or not vela_api_key.strip() or vela_api_key.startswith("your_"):
        logger.warning("Skipping Render API key bootstrap because VELA_API_KEY is not configured.")
        return False

    client = RenderAPIClient(api_key=render_api_key)

    with get_db_session() as session:
        if DBClient(session).get_system_setting(RENDER_API_KEY_SETTING):
            return False

        store_render_key(session, render_api_key, vela_api_key)
        session.flush()
        if get_stored_render_key(session, vela_api_key) != render_api_key:
            session.rollback()
            logger.warning("Failed to verify encrypted Render API key round-trip; aborting bootstrap.")
            return False

        try:
            client.delete_env_var(env_keys.RENDER_API_KEY)
        except (RenderAPIError, httpx.HTTPError) as exc:
            session.rollback()
            logger.warning(
                "Failed to remove plaintext RENDER_API_KEY from Render; keeping env var for retry",
                error_type=type(exc).__name__,
                status_code=getattr(exc, "status_code", None),
            )
            return False

    try:
        client.trigger_deploy()
    except (RenderAPIError, httpx.HTTPError) as exc:
        logger.warning(
            "Stored encrypted Render API key, but failed to trigger bootstrap redeploy",
            error_type=type(exc).__name__,
            status_code=getattr(exc, "status_code", None),
        )

    return True
