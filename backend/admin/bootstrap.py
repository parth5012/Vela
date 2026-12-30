"""First-boot Render API key encryption and plaintext env-var cleanup."""

from __future__ import annotations

from sqlalchemy.orm import Session

from admin.crypto import decrypt, encrypt
from admin.render_api import RenderAPIClient, RenderAPIError
from db.client import DBClient
from db.models import SystemSetting
from db.session import get_db_session
from utils import config, env_keys
from utils.logger import StructuredLogger

RENDER_API_KEY_SETTING = "render_api_key_encrypted"
RENDER_BOOTSTRAP_PENDING_DEPLOY_SETTING = "render_bootstrap_pending_deploy"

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


def _try_delete_plaintext(
    client: RenderAPIClient,
    *,
    ignore_not_found: bool,
    warning_message: str,
) -> bool:
    # Deferred to first bootstrap network use; bound before try so the
    # except httpx.HTTPError clause evaluates the real exception type even
    # when a client double raises it directly.
    import httpx

    try:
        client.delete_env_var(env_keys.RENDER_API_KEY)
    except RenderAPIError as exc:
        if ignore_not_found and exc.status_code == 404:
            return True
        logger.warning(
            warning_message,
            error_type=type(exc).__name__,
            status_code=exc.status_code,
        )
        return False
    except httpx.HTTPError as exc:
        logger.warning(
            warning_message,
            error_type=type(exc).__name__,
            status_code=None,
        )
        return False
    return True


def _clear_pending_bootstrap_deploy() -> None:
    with get_db_session() as session:
        session.query(SystemSetting).filter_by(key=RENDER_BOOTSTRAP_PENDING_DEPLOY_SETTING).delete()


def _prepare_bootstrap_state(
    render_api_key: str,
    vela_api_key: str,
    client: RenderAPIClient,
) -> bool:
    with get_db_session() as session:
        db_client = DBClient(session)
        existing_cipher = db_client.get_system_setting(RENDER_API_KEY_SETTING)
        if existing_cipher:
            if db_client.get_system_setting(RENDER_BOOTSTRAP_PENDING_DEPLOY_SETTING) != "1":
                return False
            return _try_delete_plaintext(
                client,
                ignore_not_found=True,
                warning_message="Failed to clean up plaintext RENDER_API_KEY during pending bootstrap retry",
            )

        store_render_key(session, render_api_key, vela_api_key)
        session.flush()
        if get_stored_render_key(session, vela_api_key) != render_api_key:
            session.rollback()
            logger.warning("Failed to verify encrypted Render API key round-trip; aborting bootstrap.")
            return False

        if not _try_delete_plaintext(
            client,
            ignore_not_found=False,
            warning_message="Failed to remove plaintext RENDER_API_KEY from Render; keeping env var for retry",
        ):
            session.rollback()
            return False

        db_client.set_system_setting(RENDER_BOOTSTRAP_PENDING_DEPLOY_SETTING, "1")
        return True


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
    if not _prepare_bootstrap_state(render_api_key, vela_api_key, client):
        return False

    import httpx

    try:
        client.trigger_deploy()
    except (RenderAPIError, httpx.HTTPError) as exc:
        logger.warning(
            "Stored encrypted Render API key, but failed to trigger bootstrap redeploy",
            error_type=type(exc).__name__,
            status_code=getattr(exc, "status_code", None),
        )
        return True

    _clear_pending_bootstrap_deploy()
    return True
