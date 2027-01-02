import mimetypes
import os
import re
import time

from utils import config, env_keys
from utils.logger import StructuredLogger
from utils.ulid import generate_ulid

logger = StructuredLogger("storage")

ATTACHMENTS_BUCKET = "chat-attachments"
ALLOWED_MIME_TYPES = {"image/jpeg", "image/png", "image/webp"}
MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024  # 10 MB
DEFAULT_SIGNED_URL_TTL = 900  # 15 minutes (decision 18)

_STORAGE_CLIENT_OVERRIDE = None
_SUPABASE_CLIENT_CACHE: tuple | None = None
# In-memory storage cache for mock/testing or when Supabase credentials are absent
_IN_MEMORY_STORAGE: dict[str, bytes] = {}
_LAST_DEGRADED_REASON: str | None = None


class StorageUnavailableError(RuntimeError):
    """Raised when Supabase Storage is not configured or fails outside test/dev mode."""


def in_memory_storage_allowed() -> bool:
    return (
        config.get(env_keys.VELA_STORAGE_ALLOW_IN_MEMORY, "") == "1"
        or bool(config.get(env_keys.PYTEST_CURRENT_TEST))
    )


def get_storage_status() -> dict:
    client = get_supabase_client()
    if client is not None and _LAST_DEGRADED_REASON is None:
        return {"backend": "supabase", "degraded": False, "in_memory_fallback": False}
    if in_memory_storage_allowed():
        return {
            "backend": "memory",
            "degraded": True,
            "in_memory_fallback": True,
            "reason": _LAST_DEGRADED_REASON or "Supabase Storage is not configured",
        }
    return {
        "backend": "unavailable",
        "degraded": True,
        "in_memory_fallback": False,
        "reason": _LAST_DEGRADED_REASON or "Supabase Storage is not configured",
    }


def set_storage_client(client):
    """Override storage client for tests."""
    global _STORAGE_CLIENT_OVERRIDE
    _STORAGE_CLIENT_OVERRIDE = client


def reset_storage_client():
    """Reset storage client override and clear in-memory cache."""
    global _STORAGE_CLIENT_OVERRIDE, _SUPABASE_CLIENT_CACHE, _LAST_DEGRADED_REASON
    _STORAGE_CLIENT_OVERRIDE = None
    _SUPABASE_CLIENT_CACHE = None
    _IN_MEMORY_STORAGE.clear()
    _LAST_DEGRADED_REASON = None


def get_supabase_client():
    global _SUPABASE_CLIENT_CACHE
    if _STORAGE_CLIENT_OVERRIDE is not None:
        return _STORAGE_CLIENT_OVERRIDE

    supabase_url = config.get(env_keys.SUPABASE_URL)
    supabase_key = config.get(env_keys.SUPABASE_SERVICE_ROLE_KEY) or config.get(env_keys.SUPABASE_KEY)

    if not supabase_url or not supabase_key or supabase_key.startswith("your_"):
        return None

    cache_key = (supabase_url, supabase_key)
    if _SUPABASE_CLIENT_CACHE is not None and _SUPABASE_CLIENT_CACHE[0] == cache_key:
        return _SUPABASE_CLIENT_CACHE[1]

    try:
        from supabase import create_client
        client = create_client(supabase_url, supabase_key)
        _SUPABASE_CLIENT_CACHE = (cache_key, client)
        return client
    except Exception as e:  # noqa: BLE001
        logger.warning("Failed to create Supabase client", error=str(e))
        return None


def get_extension_for_mime(mime_type: str, filename: str | None = None) -> str:
    """Resolve clean file extension based on MIME type and optional filename."""
    mime_lower = mime_type.lower()
    if mime_lower == "image/jpeg":
        return "jpg"
    if mime_lower == "image/png":
        return "png"
    if mime_lower == "image/webp":
        return "webp"

    if filename and "." in filename:
        ext = filename.rsplit(".", 1)[1].lower()
        if ext:
            return ext

    ext = mimetypes.guess_extension(mime_type)
    if ext:
        return ext.lstrip(".")
    return "bin"


def upload_chat_attachment(
    file_bytes: bytes,
    thread_id: str,
    message_id: str,
    content_type: str,
    filename: str | None = None,
    alt_text: str | None = None,
    ttl_seconds: int = DEFAULT_SIGNED_URL_TTL,
) -> dict:
    """Upload attachment to Supabase Storage and return metadata with signed URL.

    Canonical path: {thread_id}/{message_id}/{ulid}.{ext} (decision 18)
    """
    content_type_clean = content_type.lower().strip()
    if content_type_clean not in ALLOWED_MIME_TYPES:
        raise ValueError(
            f"Unsupported image type '{content_type}'. Allowed types: {sorted(ALLOWED_MIME_TYPES)}"
        )

    if len(file_bytes) > MAX_FILE_SIZE_BYTES:
        raise ValueError(
            f"File size {len(file_bytes)} bytes exceeds maximum allowed {MAX_FILE_SIZE_BYTES} bytes (10 MB)"
        )

    if len(file_bytes) == 0:
        raise ValueError("Attachment file cannot be empty")

    clean_thread_id = (thread_id or "").strip()
    clean_message_id = (message_id or "").strip()

    if not clean_thread_id or not re.match(r"^[a-zA-Z0-9_\-]+$", clean_thread_id):
        raise ValueError(f"Invalid thread_id: '{thread_id}'")
    if not clean_message_id or not re.match(r"^[a-zA-Z0-9_\-]+$", clean_message_id):
        raise ValueError(f"Invalid message_id: '{message_id}'")

    attachment_id = generate_ulid()
    ext = get_extension_for_mime(content_type_clean, filename)
    storage_path = f"{clean_thread_id}/{clean_message_id}/{attachment_id}.{ext}"

    client = get_supabase_client()
    signed_url = None
    failure_reason = None

    if client:
        try:
            client.storage.from_(ATTACHMENTS_BUCKET).upload(
                path=storage_path,
                file=file_bytes,
                file_options={"content-type": content_type_clean, "upsert": "true"},
            )
            signed_res = client.storage.from_(ATTACHMENTS_BUCKET).create_signed_url(
                path=storage_path,
                expires_in=ttl_seconds,
            )
            if hasattr(signed_res, "signed_url") and signed_res.signed_url:
                signed_url = signed_res.signed_url
            elif hasattr(signed_res, "signedURL") and signed_res.signedURL:
                signed_url = signed_res.signedURL
            elif isinstance(signed_res, dict):
                signed_url = signed_res.get("signedURL") or signed_res.get("signedUrl")
            if not signed_url:
                signed_url = str(signed_res)
        except Exception as e:  # noqa: BLE001
            failure_reason = f"Supabase Storage upload failed: {e}"
    else:
        failure_reason = "Supabase Storage is not configured"

    if failure_reason is not None:
        global _LAST_DEGRADED_REASON
        _LAST_DEGRADED_REASON = failure_reason
        if not in_memory_storage_allowed():
            logger.error("Attachment storage unavailable", error=failure_reason, path=storage_path)
            raise StorageUnavailableError(failure_reason)
        logger.warning(
            "Using explicit in-memory storage fallback",
            error=failure_reason,
            path=storage_path,
        )
        _IN_MEMORY_STORAGE[storage_path] = file_bytes
        signed_url = f"memory://{ATTACHMENTS_BUCKET}/{storage_path}"

    now_ts = int(time.time() * 1000)
    expires_at = int(time.time()) + ttl_seconds

    return {
        "id": attachment_id,
        "thread_id": thread_id,
        "message_id": message_id,
        "storage_path": storage_path,
        "url": signed_url,
        "mime_type": content_type_clean,
        "size_bytes": len(file_bytes),
        "file_size": len(file_bytes),
        "alt_text": alt_text,
        "expires_at": expires_at,
        "created_at": now_ts,
    }


def create_signed_url(storage_path: str, ttl_seconds: int = DEFAULT_SIGNED_URL_TTL) -> str:
    """Mint a fresh signed URL for an existing canonical storage path (decision 18)."""
    if not storage_path or ".." in storage_path or storage_path.startswith(("/", "\\")):
        raise ValueError(f"Invalid storage_path: '{storage_path}'")
    global _LAST_DEGRADED_REASON
    client = get_supabase_client()
    failure_reason = None
    if client:
        try:
            signed_res = client.storage.from_(ATTACHMENTS_BUCKET).create_signed_url(
                path=storage_path,
                expires_in=ttl_seconds,
            )
            signed_url = None
            if hasattr(signed_res, "signed_url") and signed_res.signed_url:
                signed_url = signed_res.signed_url
            elif hasattr(signed_res, "signedURL") and signed_res.signedURL:
                signed_url = signed_res.signedURL
            elif isinstance(signed_res, dict):
                signed_url = signed_res.get("signedURL") or signed_res.get("signedUrl")
            if signed_url:
                return signed_url
            failure_reason = "Supabase Storage did not return a signed URL"
        except Exception as e:  # noqa: BLE001
            failure_reason = f"Failed to mint signed URL via Supabase client: {e}"
    else:
        failure_reason = "Supabase Storage is not configured"

    _LAST_DEGRADED_REASON = failure_reason
    if in_memory_storage_allowed():
        logger.warning("Using explicit in-memory signed URL fallback", error=failure_reason, path=storage_path)
        return f"memory://{ATTACHMENTS_BUCKET}/{storage_path}"
    logger.error("Attachment signing unavailable", error=failure_reason, path=storage_path)
    raise StorageUnavailableError(failure_reason)


def get_attachment_bytes(storage_path: str) -> bytes | None:
    """Retrieve raw file bytes from in-memory cache or Supabase Storage."""
    if not storage_path or ".." in storage_path or storage_path.startswith(("/", "\\")):
        return None
    if storage_path in _IN_MEMORY_STORAGE:
        return _IN_MEMORY_STORAGE[storage_path]

    client = get_supabase_client()
    if client:
        try:
            return client.storage.from_(ATTACHMENTS_BUCKET).download(storage_path)
        except Exception as e:  # noqa: BLE001
            logger.warning("Failed to download attachment from Supabase Storage", error=str(e), path=storage_path)
            return None

    if in_memory_storage_allowed():
        return None
    raise StorageUnavailableError("Supabase Storage is not configured")
