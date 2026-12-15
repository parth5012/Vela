"""Blackbox contract tests for admin.crypto and admin.bootstrap key custody."""

from __future__ import annotations

import base64

import pytest
from cryptography.fernet import InvalidToken

from admin.bootstrap import get_stored_render_key
from admin.crypto import decrypt, encrypt, reencrypt
from db.client import DBClient


def test_encrypt_decrypt_round_trip() -> None:
    plaintext = "rnd_live_example_key_abc123"
    wrapping_key = "vela-admin-wrapping-key"

    ciphertext = encrypt(plaintext, wrapping_key)

    assert isinstance(ciphertext, str)
    assert ciphertext != plaintext
    assert plaintext not in ciphertext
    assert decrypt(ciphertext, wrapping_key) == plaintext


def test_decrypt_rejects_tampered_ciphertext() -> None:
    plaintext = "rnd_live_example_key_tamper"
    wrapping_key = "vela-admin-wrapping-key"
    ciphertext = encrypt(plaintext, wrapping_key)

    raw = bytearray(base64.urlsafe_b64decode(ciphertext))
    raw[-1] ^= 0x01
    tampered = base64.urlsafe_b64encode(bytes(raw)).decode("ascii")

    with pytest.raises((InvalidToken, ValueError)):
        decrypt(tampered, wrapping_key)


def test_decrypt_rejects_wrong_key() -> None:
    ciphertext = encrypt("rnd_live_secret_value", "correct-vela-key")

    with pytest.raises((InvalidToken, ValueError)):
        decrypt(ciphertext, "wrong-vela-key")


def test_reencrypt_rotates_key() -> None:
    plaintext = "rnd_live_rotation_target"
    old_key = "old-vela-api-key"
    new_key = "new-vela-api-key"

    old_ciphertext = encrypt(plaintext, old_key)
    new_ciphertext = reencrypt(old_ciphertext, old_key, new_key)

    assert new_ciphertext != old_ciphertext
    assert decrypt(new_ciphertext, new_key) == plaintext
    with pytest.raises((InvalidToken, ValueError)):
        decrypt(new_ciphertext, old_key)


def test_get_stored_render_key_with_isolated_db(isolated_db) -> None:
    vela_key = "test-vela-key-isolated"
    render_key = "rnd_stored_in_system_settings"

    with isolated_db.session() as session:
        assert get_stored_render_key(session, vela_key) is None

        client = DBClient(session)
        client.set_system_setting("render_api_key_encrypted", encrypt(render_key, vela_key))

    with isolated_db.session() as session:
        assert get_stored_render_key(session, vela_key) == render_key

        with pytest.raises((InvalidToken, ValueError)):
            get_stored_render_key(session, "wrong-vela-key")
