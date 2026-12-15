"""Blackbox HTTP & bootstrap contract tests for the Render admin control plane."""

from __future__ import annotations

import json
import logging

import pytest
from cryptography.fernet import InvalidToken
from fastapi.testclient import TestClient

from db.client import DBClient
from tests.fakes.fake_render_api import FakeRenderAPI

VELA_KEY = "test-vela-admin-key"
WRONG_VELA_KEY = "wrong-vela-admin-key"
RENDER_KEY = "rnd-test-render-key"
GEMINI_FIXTURE_VAL = "gemini-fixture-value-123"
DB_FIXTURE_URL = "postgresql://user:dbpass@db.example.com:5432/vela"
SERVICE_ID = "srv-test-123"

PROTECTED_ADMIN_ENDPOINTS = [
    ("GET", "/admin/api/settings", None),
    ("PUT", "/admin/api/settings", {"values": [{"key": "TAVILY_API_KEY", "value": "tvly-1"}]}),
    ("POST", "/admin/api/apply", None),
    ("GET", "/admin/api/deploy-status?deploy_id=dep-0001", None),
    ("PUT", "/admin/api/render-key", {"render_api_key": RENDER_KEY}),
]


@pytest.fixture
def fake_render_api():
    initial_env = {
        "GOOGLE_API_KEY": GEMINI_FIXTURE_VAL,
        "VELA_API_KEY": VELA_KEY,
        "DATABASE_URL": DB_FIXTURE_URL,
        "GOOGLE_REDIRECT_URI": "http://localhost:8000/oauth/callback",
    }
    api = FakeRenderAPI(
        expected_api_key=RENDER_KEY,
        service_id=SERVICE_ID,
        initial_env_vars=initial_env,
    )
    with api:
        yield api


@pytest.fixture
def render_env(monkeypatch, fake_render_api):
    monkeypatch.setenv("RENDER", "true")
    monkeypatch.setenv("RENDER_SERVICE_ID", SERVICE_ID)
    monkeypatch.setenv("RENDER_API_BASE_URL", fake_render_api.base_url)
    monkeypatch.setenv("VELA_API_KEY", VELA_KEY)
    monkeypatch.setenv("GOOGLE_API_KEY", GEMINI_FIXTURE_VAL)
    monkeypatch.setenv("DATABASE_URL", "sqlite:///test_vela_backend.db")
    monkeypatch.delenv("RENDER_API_KEY", raising=False)


@pytest.fixture
def admin_client(isolated_db, render_env):
    from agent.main import app

    return TestClient(app, raise_server_exceptions=False)


@pytest.fixture
def auth_headers():
    return {"Authorization": f"Bearer {VELA_KEY}"}


def _seed_render_key(client: TestClient, headers: dict[str, str], key: str = RENDER_KEY) -> None:
    resp = client.put("/admin/api/render-key", json={"render_api_key": key}, headers=headers)
    assert resp.status_code == 200, f"Expected 200 seeding render key, got {resp.status_code}: {resp.text}"


def test_admin_shell_is_public_and_has_no_secrets(admin_client) -> None:
    resp = admin_client.get("/admin")
    assert resp.status_code == 200
    assert "text/html" in resp.headers.get("content-type", "")
    assert VELA_KEY not in resp.text
    assert RENDER_KEY not in resp.text
    assert GEMINI_FIXTURE_VAL not in resp.text


@pytest.mark.parametrize("method,path,payload", PROTECTED_ADMIN_ENDPOINTS)
def test_admin_api_rejects_missing_bearer_token(admin_client, method, path, payload) -> None:
    kwargs = {"json": payload} if payload is not None else {}
    resp = getattr(admin_client, method.lower())(path, **kwargs)
    assert resp.status_code == 403
    assert resp.json()["detail"] == "Not authenticated"


@pytest.mark.parametrize("method,path,payload", PROTECTED_ADMIN_ENDPOINTS)
def test_admin_api_rejects_wrong_vela_api_key(admin_client, method, path, payload) -> None:
    kwargs = {"headers": {"Authorization": f"Bearer {WRONG_VELA_KEY}"}}
    if payload is not None:
        kwargs["json"] = payload
    resp = getattr(admin_client, method.lower())(path, **kwargs)
    assert resp.status_code == 401
    assert resp.json()["detail"] == "Invalid or missing API key."


@pytest.mark.parametrize("method,path,payload", PROTECTED_ADMIN_ENDPOINTS)
def test_admin_api_returns_503_outside_render(
    isolated_db, monkeypatch, fake_render_api, method, path, payload
) -> None:
    monkeypatch.setenv("RENDER", "false")
    monkeypatch.setenv("VELA_API_KEY", VELA_KEY)
    monkeypatch.setenv("RENDER_SERVICE_ID", SERVICE_ID)
    monkeypatch.setenv("RENDER_API_BASE_URL", fake_render_api.base_url)

    from agent.main import app

    client = TestClient(app, raise_server_exceptions=False)
    kwargs = {"headers": {"Authorization": f"Bearer {VELA_KEY}"}}
    if payload is not None:
        kwargs["json"] = payload

    resp = getattr(client, method.lower())(path, **kwargs)
    assert resp.status_code == 503
    detail = resp.json().get("detail", "")
    assert "render" in detail.lower()


def test_put_render_key_stores_encrypted_without_echoing(
    admin_client, auth_headers, isolated_db
) -> None:
    new_render_key = "rnd-fresh-secret-key-987"
    resp = admin_client.put(
        "/admin/api/render-key",
        json={"render_api_key": new_render_key},
        headers=auth_headers,
    )
    assert resp.status_code == 200
    assert new_render_key not in resp.text

    with isolated_db.session() as session:
        stored = DBClient(session).get_system_setting("render_api_key_encrypted")
    assert stored is not None
    assert stored != new_render_key
    assert new_render_key not in stored


def test_get_settings_returns_manifest_and_masks_secrets(
    admin_client, auth_headers, fake_render_api
) -> None:
    _seed_render_key(admin_client, auth_headers)

    resp = admin_client.get("/admin/api/settings", headers=auth_headers)
    assert resp.status_code == 200
    body = resp.json()

    assert "manifest" in body
    assert "values" in body
    assert "pending_keys" in body
    assert "deploy_status" in body

    assert GEMINI_FIXTURE_VAL not in resp.text
    assert VELA_KEY not in resp.text
    assert DB_FIXTURE_URL not in resp.text
    assert RENDER_KEY not in resp.text

    values = body["values"]
    assert "GOOGLE_API_KEY" in values
    assert "http://localhost:8000/oauth/callback" in str(values["GOOGLE_REDIRECT_URI"])


def test_put_settings_writes_render_env_vars_and_marks_pending(
    admin_client, auth_headers, fake_render_api
) -> None:
    _seed_render_key(admin_client, auth_headers)
    fake_render_api.reset_calls()

    tavily_val = "tvly-fixture-new-999"
    redirect_uri = "https://vela-user.onrender.com/oauth/callback"
    resp = admin_client.put(
        "/admin/api/settings",
        json={
            "values": [
                {"key": "TAVILY_API_KEY", "value": tavily_val},
                {"key": "GOOGLE_REDIRECT_URI", "value": redirect_uri},
            ]
        },
        headers=auth_headers,
    )
    assert resp.status_code == 200
    assert tavily_val not in resp.text

    puts = fake_render_api.put_calls
    assert [(c["key"], c["value"]) for c in puts] == [
        ("TAVILY_API_KEY", tavily_val),
        ("GOOGLE_REDIRECT_URI", redirect_uri),
    ]
    assert fake_render_api.deploy_calls == []

    settings_resp = admin_client.get("/admin/api/settings", headers=auth_headers)
    assert settings_resp.status_code == 200
    pending = settings_resp.json()["pending_keys"]
    assert "TAVILY_API_KEY" in pending
    assert "GOOGLE_REDIRECT_URI" in pending
    assert tavily_val not in settings_resp.text


def test_put_settings_rejects_unknown_keys_and_missing_required_values(
    admin_client, auth_headers, fake_render_api
) -> None:
    _seed_render_key(admin_client, auth_headers)
    fake_render_api.reset_calls()

    unknown_resp = admin_client.put(
        "/admin/api/settings",
        json={"values": [{"key": "UNKNOWN_CUSTOM_ENV_VAR", "value": "abc"}]},
        headers=auth_headers,
    )
    assert unknown_resp.status_code in (400, 422)
    assert fake_render_api.put_calls == []

    missing_req_resp = admin_client.put(
        "/admin/api/settings",
        json={"values": [{"key": "GOOGLE_API_KEY", "value": ""}]},
        headers=auth_headers,
    )
    assert missing_req_resp.status_code in (400, 422)
    assert fake_render_api.put_calls == []


def test_put_settings_masks_secrets_in_logs(
    admin_client, auth_headers, fake_render_api, caplog, capsys
) -> None:
    _seed_render_key(admin_client, auth_headers)
    groq_val = "gsk_super_fixture_val_xyz_42"

    with caplog.at_level(logging.INFO):
        resp = admin_client.put(
            "/admin/api/settings",
            json={"values": [{"key": "GROQ_API_KEY", "value": groq_val}]},
            headers=auth_headers,
        )
    assert resp.status_code == 200

    captured = capsys.readouterr()
    log_blobs = [captured.out, captured.err]
    for record in caplog.records:
        log_blobs.append(record.getMessage())
        extra_data = getattr(record, "extra_data", None)
        if extra_data is not None:
            log_blobs.append(json.dumps(extra_data, default=str))

    combined_logs = "\n".join(log_blobs)
    assert groq_val not in combined_logs
    assert RENDER_KEY not in combined_logs


def test_put_settings_reencrypts_render_key_on_vela_api_key_rotation(
    admin_client, auth_headers, fake_render_api, isolated_db, monkeypatch
) -> None:
    from admin.crypto import decrypt

    _seed_render_key(admin_client, auth_headers)
    with isolated_db.session() as session:
        before_cipher = DBClient(session).get_system_setting("render_api_key_encrypted")
    assert before_cipher is not None

    rotated_vela_key = "rotated-vela-admin-key-777"
    resp = admin_client.put(
        "/admin/api/settings",
        json={"values": [{"key": "VELA_API_KEY", "value": rotated_vela_key}]},
        headers=auth_headers,
    )
    assert resp.status_code == 200
    assert rotated_vela_key not in resp.text

    with isolated_db.session() as session:
        after_cipher = DBClient(session).get_system_setting("render_api_key_encrypted")
    assert after_cipher is not None
    assert after_cipher != before_cipher
    assert decrypt(after_cipher, rotated_vela_key) == RENDER_KEY
    with pytest.raises((InvalidToken, ValueError)):
        decrypt(after_cipher, VELA_KEY)

    monkeypatch.setenv("VELA_API_KEY", rotated_vela_key)
    apply_resp = admin_client.post(
        "/admin/api/apply",
        headers={"Authorization": f"Bearer {rotated_vela_key}"},
    )
    assert apply_resp.status_code == 200


def test_apply_succeeds_before_restart_after_vela_api_key_rotation(
    admin_client, auth_headers, fake_render_api, isolated_db, monkeypatch
) -> None:
    _seed_render_key(admin_client, auth_headers)

    rotated_vela_key = "rotated-vela-admin-key-predeploy"
    save_resp = admin_client.put(
        "/admin/api/settings",
        json={"values": [{"key": "VELA_API_KEY", "value": rotated_vela_key}]},
        headers=auth_headers,
    )
    assert save_resp.status_code == 200

    apply_resp = admin_client.post("/admin/api/apply", headers=auth_headers)
    assert apply_resp.status_code == 200
    assert apply_resp.json().get("deploy_id")

    monkeypatch.setenv("VELA_API_KEY", rotated_vela_key)
    post_restart_resp = admin_client.get(
        "/admin/api/settings",
        headers={"Authorization": f"Bearer {rotated_vela_key}"},
    )
    assert post_restart_resp.status_code == 200
    with isolated_db.session() as session:
        assert DBClient(session).get_system_setting("render_api_key_pending_rotation") is None


def test_reverting_vela_api_key_before_restart_restores_primary_ciphertext(
    admin_client, auth_headers, fake_render_api, isolated_db
) -> None:
    from admin.bootstrap import get_stored_render_key

    _seed_render_key(admin_client, auth_headers)

    rotate_resp = admin_client.put(
        "/admin/api/settings",
        json={"values": [{"key": "VELA_API_KEY", "value": "temporary-rotated-key"}]},
        headers=auth_headers,
    )
    assert rotate_resp.status_code == 200

    revert_resp = admin_client.put(
        "/admin/api/settings",
        json={"values": [{"key": "VELA_API_KEY", "value": VELA_KEY}]},
        headers=auth_headers,
    )
    assert revert_resp.status_code == 200

    with isolated_db.session() as session:
        assert DBClient(session).get_system_setting("render_api_key_pending_rotation") is None
        assert get_stored_render_key(session, VELA_KEY) == RENDER_KEY


def test_apply_triggers_single_deploy_and_deploy_status_reports_state(
    admin_client, auth_headers, fake_render_api
) -> None:
    _seed_render_key(admin_client, auth_headers)
    save_resp = admin_client.put(
        "/admin/api/settings",
        json={
            "values": [
                {"key": "TAVILY_API_KEY", "value": "tvly-batch-1"},
                {"key": "GROQ_API_KEY", "value": "gsk-batch-2"},
            ]
        },
        headers=auth_headers,
    )
    assert save_resp.status_code == 200
    fake_render_api.reset_calls()

    apply_resp = admin_client.post("/admin/api/apply", headers=auth_headers)
    assert apply_resp.status_code == 200
    apply_body = apply_resp.json()
    deploy_id = apply_body.get("deploy_id")
    assert deploy_id
    assert len(fake_render_api.deploy_calls) == 1

    status_resp = admin_client.get(
        f"/admin/api/deploy-status?deploy_id={deploy_id}",
        headers=auth_headers,
    )
    assert status_resp.status_code == 200
    assert status_resp.json()["status"] == "created"

    fake_render_api.set_deploy_status(deploy_id, "live")
    live_resp = admin_client.get(
        f"/admin/api/deploy-status?deploy_id={deploy_id}",
        headers=auth_headers,
    )
    assert live_resp.status_code == 200
    assert live_resp.json()["status"] == "live"

    fake_render_api.set_deploy_status(deploy_id, "build_failed")
    failed_resp = admin_client.get(
        f"/admin/api/deploy-status?deploy_id={deploy_id}",
        headers=auth_headers,
    )
    assert failed_resp.status_code == 200
    assert failed_resp.json()["status"] == "build_failed"


def test_invalid_render_key_returns_actionable_error(
    admin_client, auth_headers, fake_render_api
) -> None:
    _seed_render_key(admin_client, auth_headers, key="rnd-invalid-expired-key")

    resp = admin_client.get("/admin/api/settings", headers=auth_headers)
    assert resp.status_code in (400, 401, 403, 502)
    detail = resp.json().get("detail", "").lower()
    assert "render" in detail and "key" in detail


def test_bootstrap_render_key_encrypts_deletes_plaintext_and_is_idempotent(
    isolated_db, monkeypatch, fake_render_api
) -> None:
    from admin.bootstrap import bootstrap_render_key, get_stored_render_key

    bootstrap_key = "rnd-bootstrap-first-boot"
    fake_render_api.expected_api_key = bootstrap_key
    fake_render_api.env_vars["RENDER_API_KEY"] = bootstrap_key

    monkeypatch.setenv("RENDER", "true")
    monkeypatch.setenv("RENDER_SERVICE_ID", SERVICE_ID)
    monkeypatch.setenv("RENDER_API_BASE_URL", fake_render_api.base_url)
    monkeypatch.setenv("RENDER_API_KEY", bootstrap_key)
    monkeypatch.setenv("VELA_API_KEY", VELA_KEY)

    bootstrap_render_key()

    with isolated_db.session() as session:
        assert get_stored_render_key(session, VELA_KEY) == bootstrap_key
    assert [c["key"] for c in fake_render_api.delete_calls] == ["RENDER_API_KEY"]
    assert "RENDER_API_KEY" not in fake_render_api.env_vars
    assert len(fake_render_api.deploy_calls) == 1

    bootstrap_render_key()
    assert len(fake_render_api.delete_calls) == 1
    assert len(fake_render_api.deploy_calls) == 1


def test_bootstrap_render_key_keeps_plaintext_env_var_on_render_failure(
    isolated_db, monkeypatch, fake_render_api
) -> None:
    from admin.bootstrap import bootstrap_render_key

    bootstrap_key = "rnd-bootstrap-fail-delete"
    fake_render_api.expected_api_key = bootstrap_key
    fake_render_api.env_vars["RENDER_API_KEY"] = bootstrap_key
    fake_render_api.fail_endpoints["DELETE_ENV_VAR"] = 500

    monkeypatch.setenv("RENDER", "true")
    monkeypatch.setenv("RENDER_SERVICE_ID", SERVICE_ID)
    monkeypatch.setenv("RENDER_API_BASE_URL", fake_render_api.base_url)
    monkeypatch.setenv("RENDER_API_KEY", bootstrap_key)
    monkeypatch.setenv("VELA_API_KEY", VELA_KEY)

    bootstrap_render_key()

    assert "RENDER_API_KEY" in fake_render_api.env_vars
    assert fake_render_api.deploy_calls == []


def test_bootstrap_render_key_retries_failed_redeploy_on_next_boot(
    isolated_db, monkeypatch, fake_render_api
) -> None:
    from admin.bootstrap import bootstrap_render_key, get_stored_render_key

    bootstrap_key = "rnd-bootstrap-retry-deploy"
    fake_render_api.expected_api_key = bootstrap_key
    fake_render_api.env_vars["RENDER_API_KEY"] = bootstrap_key
    fake_render_api.fail_endpoints["CREATE_DEPLOY"] = 500

    monkeypatch.setenv("RENDER", "true")
    monkeypatch.setenv("RENDER_SERVICE_ID", SERVICE_ID)
    monkeypatch.setenv("RENDER_API_BASE_URL", fake_render_api.base_url)
    monkeypatch.setenv("RENDER_API_KEY", bootstrap_key)
    monkeypatch.setenv("VELA_API_KEY", VELA_KEY)

    assert bootstrap_render_key() is True
    assert "RENDER_API_KEY" not in fake_render_api.env_vars
    with isolated_db.session() as session:
        assert get_stored_render_key(session, VELA_KEY) == bootstrap_key

    fake_render_api.fail_endpoints.pop("CREATE_DEPLOY")
    assert bootstrap_render_key() is True
    assert [c["status"] for c in fake_render_api.deploy_calls] == [500, 201]
    assert bootstrap_render_key() is False
    assert len(fake_render_api.deploy_calls) == 2


def test_render_key_replace_recovers_from_revoked_key_and_preserves_rotation(
    admin_client, auth_headers, fake_render_api, isolated_db, monkeypatch
) -> None:
    _seed_render_key(admin_client, auth_headers)
    rotated_key = "rotated-key-recovery-test"

    rotate_resp = admin_client.put(
        "/admin/api/settings",
        json={"values": [{"key": "VELA_API_KEY", "value": rotated_key}]},
        headers=auth_headers,
    )
    assert rotate_resp.status_code == 200

    replacement_render_key = "rnd-replacement-key"
    fake_render_api.expected_api_key = replacement_render_key

    assert admin_client.get("/admin/api/settings", headers=auth_headers).status_code == 502
    assert admin_client.post("/admin/api/apply", headers=auth_headers).status_code == 502

    bad_replace_resp = admin_client.put(
        "/admin/api/render-key",
        json={"render_api_key": "rnd-wrong-replacement"},
        headers=auth_headers,
    )
    assert bad_replace_resp.status_code == 502

    replace_resp = admin_client.put(
        "/admin/api/render-key",
        json={"render_api_key": replacement_render_key},
        headers=auth_headers,
    )
    assert replace_resp.status_code == 200

    from admin.crypto import decrypt

    with isolated_db.session() as session:
        db_client = DBClient(session)
        primary_cipher = db_client.get_system_setting("render_api_key_encrypted")
        pending_cipher = db_client.get_system_setting("render_api_key_pending_rotation")
        assert primary_cipher is not None
        assert pending_cipher is not None
        assert decrypt(primary_cipher, rotated_key) == replacement_render_key
        assert decrypt(pending_cipher, VELA_KEY) == replacement_render_key

    assert admin_client.get("/admin/api/settings", headers=auth_headers).status_code == 200
    assert admin_client.post("/admin/api/apply", headers=auth_headers).status_code == 200

    monkeypatch.setenv("VELA_API_KEY", rotated_key)
    post_restart_resp = admin_client.get(
        "/admin/api/settings",
        headers={"Authorization": f"Bearer {rotated_key}"},
    )
    assert post_restart_resp.status_code == 200
    with isolated_db.session() as session:
        assert DBClient(session).get_system_setting("render_api_key_pending_rotation") is None


def test_render_key_replace_during_pending_rotation_supports_subsequent_revert(
    admin_client, auth_headers, fake_render_api, isolated_db
) -> None:
    _seed_render_key(admin_client, auth_headers)
    rotated_key = "rotated-key-before-revert"

    assert (
        admin_client.put(
            "/admin/api/settings",
            json={"values": [{"key": "VELA_API_KEY", "value": rotated_key}]},
            headers=auth_headers,
        ).status_code
        == 200
    )

    replacement_render_key = "rnd-replacement-before-revert"
    fake_render_api.expected_api_key = replacement_render_key
    assert (
        admin_client.put(
            "/admin/api/render-key",
            json={"render_api_key": replacement_render_key},
            headers=auth_headers,
        ).status_code
        == 200
    )

    revert_resp = admin_client.put(
        "/admin/api/settings",
        json={"values": [{"key": "VELA_API_KEY", "value": VELA_KEY}]},
        headers=auth_headers,
    )
    assert revert_resp.status_code == 200

    from admin.crypto import decrypt

    with isolated_db.session() as session:
        db_client = DBClient(session)
        primary_cipher = db_client.get_system_setting("render_api_key_encrypted")
        assert primary_cipher is not None
        assert decrypt(primary_cipher, VELA_KEY) == replacement_render_key
        assert db_client.get_system_setting("render_api_key_pending_rotation") is None


def test_put_settings_blocks_missing_required_env_var_and_strips_whitespace(
    admin_client, auth_headers, fake_render_api
) -> None:
    _seed_render_key(admin_client, auth_headers)
    fake_render_api.env_vars.pop("GOOGLE_API_KEY", None)
    fake_render_api.reset_calls()

    blocked_resp = admin_client.put(
        "/admin/api/settings",
        json={"values": [{"key": "TAVILY_API_KEY", "value": "tvly-no-gemini"}]},
        headers=auth_headers,
    )
    assert blocked_resp.status_code == 422
    assert fake_render_api.put_calls == []

    padded_resp = admin_client.put(
        "/admin/api/settings",
        json={
            "values": [
                {"key": "GOOGLE_API_KEY", "value": "  gemini-trimmed-123  "},
                {"key": "TAVILY_API_KEY", "value": "  tvly-trimmed-456  "},
            ]
        },
        headers=auth_headers,
    )
    assert padded_resp.status_code == 200
    assert [(c["key"], c["value"]) for c in fake_render_api.put_calls] == [
        ("GOOGLE_API_KEY", "gemini-trimmed-123"),
        ("TAVILY_API_KEY", "tvly-trimmed-456"),
    ]


def test_put_settings_records_partial_pending_keys_on_mid_batch_failure(
    admin_client, auth_headers, fake_render_api
) -> None:
    _seed_render_key(admin_client, auth_headers)
    fake_render_api.fail_endpoints["PUT_ENV_VAR:GROQ_API_KEY"] = 500
    fake_render_api.reset_calls()

    resp = admin_client.put(
        "/admin/api/settings",
        json={
            "values": [
                {"key": "TAVILY_API_KEY", "value": "tvly-partial-1"},
                {"key": "GROQ_API_KEY", "value": "gsk-partial-fail"},
            ]
        },
        headers=auth_headers,
    )
    assert resp.status_code == 502

    fake_render_api.fail_endpoints.pop("PUT_ENV_VAR:GROQ_API_KEY")
    settings_resp = admin_client.get("/admin/api/settings", headers=auth_headers)
    assert settings_resp.status_code == 200
    assert "TAVILY_API_KEY" in settings_resp.json()["pending_keys"]
    assert "GROQ_API_KEY" not in settings_resp.json()["pending_keys"]


def test_missing_render_service_id_maps_to_502_not_500(
    admin_client, auth_headers, monkeypatch
) -> None:
    _seed_render_key(admin_client, auth_headers)
    monkeypatch.delenv("RENDER_SERVICE_ID", raising=False)

    put_resp = admin_client.put(
        "/admin/api/settings",
        json={"values": [{"key": "TAVILY_API_KEY", "value": "tvly-no-srv"}]},
        headers=auth_headers,
    )
    assert put_resp.status_code == 502

    apply_resp = admin_client.post("/admin/api/apply", headers=auth_headers)
    assert apply_resp.status_code == 502

    status_resp = admin_client.get(
        "/admin/api/deploy-status?deploy_id=dep-0001",
        headers=auth_headers,
    )
    assert status_resp.status_code == 502


def test_list_env_vars_paginates_past_100_items(
    admin_client, auth_headers, fake_render_api
) -> None:
    _seed_render_key(admin_client, auth_headers)
    for idx in range(110):
        fake_render_api.env_vars[f"EXTRA_VAR_{idx:03d}"] = f"val-{idx}"
    fake_render_api.env_vars["Z_TAIL_KEY"] = "tail-value"

    from admin.render_api import RenderAPIClient

    listed = RenderAPIClient(api_key=RENDER_KEY).list_env_vars()
    assert len(listed) >= 115
    assert listed["Z_TAIL_KEY"] == "tail-value"

    resp = admin_client.get("/admin/api/settings", headers=auth_headers)
    assert resp.status_code == 200
    assert resp.json()["values"]["GOOGLE_API_KEY"]["is_set"] is True


def test_admin_page_sets_csp_and_render_yaml_has_no_hardcoded_host(admin_client) -> None:
    from pathlib import Path

    import yaml

    resp = admin_client.get("/admin")
    assert resp.status_code == 200
    assert "Content-Security-Policy" in resp.headers
    assert "frame-ancestors 'none'" in resp.headers["Content-Security-Policy"]

    render_yaml_path = Path(__file__).resolve().parents[2] / "render.yaml"
    data = yaml.safe_load(render_yaml_path.read_text(encoding="utf-8"))
    env_vars = data["services"][0]["envVars"]
    sync_false = [entry["key"] for entry in env_vars if entry.get("sync") is False]
    assert sync_false == ["DATABASE_URL", "RENDER_API_KEY"]
    for entry in env_vars:
        if "value" in entry:
            assert "onrender.com" not in str(entry["value"])
