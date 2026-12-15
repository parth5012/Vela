"""Symmetric encryption helpers for storing Render API credentials."""

from __future__ import annotations

import base64
import binascii
import hashlib

from cryptography.fernet import Fernet


def _derive_fernet_key(api_key: str) -> bytes:
    """Derive a deterministic Fernet key from VELA_API_KEY."""
    digest = hashlib.sha256(api_key.encode("utf-8")).digest()
    return base64.urlsafe_b64encode(digest)


def _require_non_empty(value: str, label: str) -> None:
    if not value or not value.strip():
        msg = f"{label} must be a non-empty string."
        raise ValueError(msg)


def encrypt(value: str, api_key: str) -> str:
    """Encrypt a secret string using a Fernet key derived from api_key."""
    _require_non_empty(value, "Value to encrypt")
    _require_non_empty(api_key, "Wrapping API key")
    fernet = Fernet(_derive_fernet_key(api_key))
    return fernet.encrypt(value.encode("utf-8")).decode("ascii")


def decrypt(ciphertext: str, api_key: str) -> str:
    """Decrypt a Fernet ciphertext using a key derived from api_key."""
    _require_non_empty(ciphertext, "Ciphertext")
    _require_non_empty(api_key, "Wrapping API key")
    try:
        token_bytes = ciphertext.encode("ascii")
        raw = base64.urlsafe_b64decode(token_bytes)
    except (UnicodeEncodeError, binascii.Error, ValueError) as exc:
        msg = "Ciphertext is not valid base64."
        raise ValueError(msg) from exc
    if base64.urlsafe_b64encode(raw).decode("ascii") != ciphertext:
        msg = "Ciphertext failed canonical base64 validation."
        raise ValueError(msg)
    fernet = Fernet(_derive_fernet_key(api_key))
    return fernet.decrypt(token_bytes).decode("utf-8")


def reencrypt(ciphertext: str, old_key: str, new_key: str) -> str:
    """Re-encrypt ciphertext from old_key to new_key."""
    plaintext = decrypt(ciphertext, old_key)
    return encrypt(plaintext, new_key)
