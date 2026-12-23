"""FastAPI routers for the Render self-service admin page and JSON API."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any
from urllib.parse import quote

from cryptography.fernet import InvalidToken
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, field_validator
from sqlalchemy.orm import Session

from admin.bootstrap import (
    RENDER_API_KEY_SETTING,
    store_render_key,
)
from admin.crypto import decrypt, encrypt, reencrypt
from admin.manifest import get_manifest_map, load_manifest, validate_setting_value
from admin.render_api import RenderAPIClient, RenderAPIError, RenderAuthError
from db.client import DBClient
from db.models import SystemSetting
from db.session import get_db_session
from utils import config, env_keys
from utils.logger import StructuredLogger

ADMIN_PENDING_KEYS_SETTING = "admin_pending_keys"
ADMIN_LAST_DEPLOY_SETTING = "admin_last_deploy"
RENDER_API_KEY_PENDING_ROTATION_SETTING = "render_api_key_pending_rotation"
MASKED_VALUE_DISPLAY = "••••••••"
REDACTED_LOG_VALUE = "[REDACTED]"
ADMIN_HTML_PATH = Path(__file__).resolve().parent / "static" / "admin.html"
ADMIN_CSP_HEADER = (
    "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
    "connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'"
)

PLACEHOLDER_ADMIN_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Vela Admin</title>
</head>
<body>
  <main>
    <h1>Vela Admin</h1>
    <p>Admin console is ready. Authenticate with your Vela API key to configure settings.</p>
  </main>
</body>
</html>
"""

logger = StructuredLogger("admin.router")


def require_render_env() -> None:
    """Reject admin API requests with HTTP 503 when not running on Render."""
    if config.get(env_keys.RENDER) != "true":
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Admin API is only available when running on Render (RENDER=true).",
        )


admin_page_router = APIRouter(tags=["admin"])
admin_api_router = APIRouter(
    prefix="/admin/api",
    tags=["admin"],
    dependencies=[Depends(require_render_env)],
)


class SettingValueItem(BaseModel):
    """Single environment variable update item."""

    key: str
    value: str


class SettingsUpdateRequest(BaseModel):
    """Payload for updating one or more environment variables."""

    values: list[SettingValueItem]


class RenderKeyUpdateRequest(BaseModel):
    """Payload for storing or replacing the Render API key."""

    render_api_key: str

    @field_validator("render_api_key")
    @classmethod
    def _validate_non_empty(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            msg = "render_api_key must not be empty."
            raise ValueError(msg)
        return stripped


def _current_vela_api_key() -> str:
    resolved = config.get(env_keys.VELA_API_KEY)
    if not resolved or not resolved.strip() or resolved.startswith("your_"):
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="VELA_API_KEY is not configured on the server.",
        )
    return resolved


def _load_pending_keys(db_client: DBClient) -> list[str]:
    raw = db_client.get_system_setting(ADMIN_PENDING_KEYS_SETTING)
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return []
    if not isinstance(parsed, list):
        return []
    return [str(item) for item in parsed if isinstance(item, str)]


def _save_pending_keys(db_client: DBClient, keys: list[str]) -> None:
    db_client.set_system_setting(ADMIN_PENDING_KEYS_SETTING, json.dumps(keys))


def _append_pending_keys(db_client: DBClient, new_keys: list[str]) -> list[str]:
    existing = _load_pending_keys(db_client)
    seen = set(existing)
    for key in new_keys:
        if key not in seen:
            existing.append(key)
            seen.add(key)
    _save_pending_keys(db_client, existing)
    return existing


def _load_last_deploy(db_client: DBClient) -> dict[str, Any] | None:
    raw = db_client.get_system_setting(ADMIN_LAST_DEPLOY_SETTING)
    if not raw:
        return None
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return None
    return parsed if isinstance(parsed, dict) else None


def _save_last_deploy(db_client: DBClient, deploy_info: dict[str, Any]) -> None:
    db_client.set_system_setting(ADMIN_LAST_DEPLOY_SETTING, json.dumps(deploy_info))


def _clear_pending_rotation(session: Session) -> None:
    session.query(SystemSetting).filter_by(key=RENDER_API_KEY_PENDING_ROTATION_SETTING).delete()


def _resolve_active_cipher(db_client: DBClient, vela_api_key: str) -> tuple[str | None, str | None]:
    stored_cipher = db_client.get_system_setting(RENDER_API_KEY_SETTING)
    if not stored_cipher:
        return None, None
    try:
        return decrypt(stored_cipher, vela_api_key), stored_cipher
    except (InvalidToken, ValueError):
        pending_cipher = db_client.get_system_setting(RENDER_API_KEY_PENDING_ROTATION_SETTING)
        if pending_cipher:
            return decrypt(pending_cipher, vela_api_key), pending_cipher
        raise


def _read_render_key(session: Session, vela_api_key: str) -> str | None:
    db_client = DBClient(session)
    try:
        render_key, used_cipher = _resolve_active_cipher(db_client, vela_api_key)
    except (InvalidToken, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Stored Render API key could not be decrypted. Please check or replace your Render API key.",
        ) from exc
    stored_cipher = db_client.get_system_setting(RENDER_API_KEY_SETTING)
    if (
        render_key is not None
        and used_cipher == stored_cipher
        and db_client.get_system_setting(RENDER_API_KEY_PENDING_ROTATION_SETTING)
    ):
        _clear_pending_rotation(session)
    return render_key


def _require_render_key(session: Session, vela_api_key: str) -> str:
    render_key = _read_render_key(session, vela_api_key)
    if not render_key:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Render API key is not configured. Please store your Render API key first.",
        )
    return render_key


def _map_render_error(exc: RenderAPIError, action: str) -> HTTPException:
    if isinstance(exc, RenderAuthError):
        return HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Render API rejected the stored Render API key. Please check or replace your Render API key.",
        )
    return HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail=f"Render API error during {action}: {exc}",
    )


def _build_values_map(
    manifest: list[dict[str, Any]],
    render_env_vars: dict[str, str],
) -> dict[str, dict[str, Any]]:
    values_map: dict[str, dict[str, Any]] = {}
    for entry in manifest:
        key = entry["key"]
        raw_val = render_env_vars.get(key)
        if entry["secret"]:
            is_set = bool(raw_val)
            values_map[key] = {
                "is_set": is_set,
                "masked": MASKED_VALUE_DISPLAY if is_set else None,
                "value": None,
            }
        else:
            resolved = raw_val if raw_val is not None else entry.get("default")
            values_map[key] = {
                "is_set": key in render_env_vars and bool(render_env_vars[key]),
                "masked": None,
                "value": resolved,
            }
    return values_map


def _validate_updates(
    items: list[SettingValueItem],
    manifest_map: dict[str, dict[str, Any]],
) -> list[SettingValueItem]:
    errors: list[str] = []
    normalized_items: list[SettingValueItem] = []
    for item in items:
        entry = manifest_map.get(item.key)
        if entry is None:
            errors.append(f"Unknown setting key: {item.key}")
            continue
        cleaned_value = item.value.strip()
        err = validate_setting_value(entry, cleaned_value)
        if err is not None:
            errors.append(err)
            continue
        normalized_items.append(SettingValueItem(key=item.key, value=cleaned_value))
    if errors:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="; ".join(errors),
        )
    return normalized_items


def _validate_required_after_merge(
    manifest_map: dict[str, dict[str, Any]],
    current_env_vars: dict[str, str],
    updates: list[SettingValueItem],
) -> None:
    merged = dict(current_env_vars)
    for item in updates:
        merged[item.key] = item.value
    missing = [
        key
        for key, entry in manifest_map.items()
        if entry.get("required") and not (merged.get(key) or "").strip()
    ]
    if missing:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Missing required setting(s): {', '.join(missing)}.",
        )


def _persist_partial_pending_keys(written_keys: list[str]) -> None:
    if not written_keys:
        return
    with get_db_session() as partial_session:
        _append_pending_keys(DBClient(partial_session), written_keys)


def _write_env_vars(
    client: RenderAPIClient,
    ordered_items: list[SettingValueItem],
    written_keys: list[str],
) -> None:
    for item in ordered_items:
        client.set_env_var(item.key, item.value)
        written_keys.append(item.key)


def _extract_deploy_payload(
    payload: dict[str, Any],
    fallback_service_id: str,
    fallback_deploy_id: str = "",
) -> dict[str, Any]:
    deploy_obj = payload.get("deploy") if isinstance(payload.get("deploy"), dict) else payload
    deploy_id = str(deploy_obj.get("id") or fallback_deploy_id)
    deploy_status = str(deploy_obj.get("status") or "unknown")
    service_id = str(deploy_obj.get("serviceId") or fallback_service_id)
    logs_url = (
        f"https://dashboard.render.com/web/{quote(service_id, safe='')}/deploys/{quote(deploy_id, safe='')}"
        if service_id and deploy_id
        else None
    )
    return {
        "deploy_id": deploy_id,
        "status": deploy_status,
        "service_id": service_id,
        "logs_url": logs_url,
    }


def _reencrypt_on_vela_key_rotation(
    session: Session,
    db_client: DBClient,
    items: list[SettingValueItem],
    current_vela_key: str,
) -> None:
    new_vela_key = next(
        (item.value for item in items if item.key == env_keys.VELA_API_KEY and item.value.strip()),
        None,
    )
    if not new_vela_key:
        return
    if new_vela_key == current_vela_key:
        pending_cipher = db_client.get_system_setting(RENDER_API_KEY_PENDING_ROTATION_SETTING)
        if pending_cipher:
            db_client.set_system_setting(RENDER_API_KEY_SETTING, pending_cipher)
            _clear_pending_rotation(session)
        return
    _, source_cipher = _resolve_active_cipher(db_client, current_vela_key)
    if not source_cipher:
        return
    rotated_cipher = reencrypt(source_cipher, current_vela_key, new_vela_key)
    db_client.set_system_setting(RENDER_API_KEY_SETTING, rotated_cipher)
    db_client.set_system_setting(RENDER_API_KEY_PENDING_ROTATION_SETTING, source_cipher)


@admin_page_router.get("/admin", response_class=HTMLResponse)
def get_admin_page() -> HTMLResponse:
    """Serve the public admin dashboard shell HTML without any secrets."""
    content = (
        ADMIN_HTML_PATH.read_text(encoding="utf-8")
        if ADMIN_HTML_PATH.is_file()
        else PLACEHOLDER_ADMIN_HTML
    )
    return HTMLResponse(content=content, headers={"Content-Security-Policy": ADMIN_CSP_HEADER})


@admin_api_router.get("/settings")
def get_admin_settings() -> dict[str, Any]:
    """Return the manifest, masked current values, pending keys, and last deploy status."""
    manifest = load_manifest()
    current_vela_key = _current_vela_api_key()
    with get_db_session() as session:
        db_client = DBClient(session)
        render_key = _read_render_key(session, current_vela_key)
        pending_keys = _load_pending_keys(db_client)
        deploy_status = _load_last_deploy(db_client)

    render_env_vars: dict[str, str] = {}
    if render_key:
        try:
            render_env_vars = RenderAPIClient(api_key=render_key).list_env_vars()
        except RenderAPIError as exc:
            raise _map_render_error(exc, "listing environment variables") from exc

    values_map = _build_values_map(manifest, render_env_vars)
    return {
        "manifest": manifest,
        "values": values_map,
        "pending_keys": pending_keys,
        "deploy_status": deploy_status,
        "render_key_configured": bool(render_key),
    }


@admin_api_router.put("/settings")
def update_admin_settings(payload: SettingsUpdateRequest) -> dict[str, Any]:
    """Validate and write environment variable updates to Render and mark them pending."""
    manifest_map = get_manifest_map()
    normalized_items = _validate_updates(payload.values, manifest_map)

    current_vela_key = _current_vela_api_key()
    written_keys: list[str] = []
    try:
        with get_db_session() as session:
            db_client = DBClient(session)
            render_key = _require_render_key(session, current_vela_key)
            try:
                client = RenderAPIClient(api_key=render_key)
                current_env_vars = client.list_env_vars()
            except RenderAPIError as exc:
                raise _map_render_error(exc, "listing environment variables") from exc

            _validate_required_after_merge(manifest_map, current_env_vars, normalized_items)

            ordered_items = [
                *(item for item in normalized_items if item.key != env_keys.VELA_API_KEY),
                *(item for item in normalized_items if item.key == env_keys.VELA_API_KEY),
            ]
            _write_env_vars(client, ordered_items, written_keys)

            _reencrypt_on_vela_key_rotation(session, db_client, normalized_items, current_vela_key)
            updated_keys = [item.key for item in normalized_items]
            pending_keys = _append_pending_keys(db_client, updated_keys)
    except RenderAPIError as exc:
        _persist_partial_pending_keys(written_keys)
        mapped = _map_render_error(exc, "updating environment variables")
        if written_keys:
            joined = ", ".join(written_keys)
            mapped.detail = f"{mapped.detail} (partial update persisted for: {joined})"
        raise mapped from exc

    logged_changes = [
        {
            "key": item.key,
            "value": REDACTED_LOG_VALUE if manifest_map[item.key]["secret"] else item.value,
        }
        for item in normalized_items
    ]
    logger.info("Updated Render settings", updated_keys=updated_keys, changes=logged_changes)
    return {"updated": updated_keys, "pending_keys": pending_keys}


@admin_api_router.post("/apply")
def apply_admin_settings() -> dict[str, Any]:
    """Trigger a Render deploy for pending settings changes and clear pending keys."""
    manifest_map = get_manifest_map()
    current_vela_key = _current_vela_api_key()
    with get_db_session() as session:
        db_client = DBClient(session)
        render_key = _require_render_key(session, current_vela_key)
        try:
            client = RenderAPIClient(api_key=render_key)
            current_env_vars = client.list_env_vars()
        except RenderAPIError as exc:
            raise _map_render_error(exc, "verifying required settings") from exc

        _validate_required_after_merge(manifest_map, current_env_vars, [])

        try:
            deploy_payload = client.trigger_deploy()
        except RenderAPIError as exc:
            raise _map_render_error(exc, "triggering deploy") from exc

        deploy_info = _extract_deploy_payload(deploy_payload, client.service_id)
        _save_last_deploy(db_client, deploy_info)
        _save_pending_keys(db_client, [])

    logger.info(
        "Triggered Render deploy from admin API",
        deploy_id=deploy_info["deploy_id"],
        status=deploy_info["status"],
    )
    return {
        "deploy_id": deploy_info["deploy_id"],
        "status": deploy_info["status"],
        "logs_url": deploy_info["logs_url"],
    }


@admin_api_router.get("/deploy-status")
def get_deploy_status(deploy_id: str | None = None) -> dict[str, Any]:
    """Fetch current Render deploy status for deploy_id or the most recent deploy."""
    current_vela_key = _current_vela_api_key()
    with get_db_session() as session:
        db_client = DBClient(session)
        target_deploy_id = deploy_id.strip() if deploy_id else ""
        if not target_deploy_id:
            last_deploy = _load_last_deploy(db_client)
            target_deploy_id = str((last_deploy or {}).get("deploy_id") or "")
        if not target_deploy_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="No deploy_id provided and no previous deploy recorded.",
            )

        render_key = _require_render_key(session, current_vela_key)
        try:
            client = RenderAPIClient(api_key=render_key)
            deploy_payload = client.get_deploy_status(target_deploy_id)
        except RenderAPIError as exc:
            raise _map_render_error(exc, "fetching deploy status") from exc

        deploy_info = _extract_deploy_payload(
            deploy_payload,
            client.service_id,
            fallback_deploy_id=target_deploy_id,
        )
        _save_last_deploy(db_client, deploy_info)

    return {
        "deploy_id": deploy_info["deploy_id"],
        "status": deploy_info["status"],
        "logs_url": deploy_info["logs_url"],
    }


def _store_render_key_with_pending_rotation(
    session: Session,
    db_client: DBClient,
    new_render_key: str,
    current_vela_key: str,
) -> None:
    try:
        current_env_vars = RenderAPIClient(api_key=new_render_key).list_env_vars()
    except RenderAPIError as exc:
        raise _map_render_error(exc, "verifying replacement Render API key") from exc

    pending_vela_key = (current_env_vars.get(env_keys.VELA_API_KEY) or "").strip()
    if pending_vela_key and pending_vela_key != current_vela_key:
        store_render_key(session, new_render_key, pending_vela_key)
        db_client.set_system_setting(
            RENDER_API_KEY_PENDING_ROTATION_SETTING,
            encrypt(new_render_key, current_vela_key),
        )
        return

    store_render_key(session, new_render_key, current_vela_key)
    _clear_pending_rotation(session)


@admin_api_router.put("/render-key")
def update_render_key(payload: RenderKeyUpdateRequest) -> dict[str, str]:
    """Encrypt and store or replace the Render API key in system_settings."""
    current_vela_key = _current_vela_api_key()
    with get_db_session() as session:
        db_client = DBClient(session)
        if db_client.get_system_setting(RENDER_API_KEY_PENDING_ROTATION_SETTING):
            _store_render_key_with_pending_rotation(
                session,
                db_client,
                payload.render_api_key,
                current_vela_key,
            )
        else:
            store_render_key(session, payload.render_api_key, current_vela_key)

    logger.info("Stored encrypted Render API key")
    return {"status": "stored"}
