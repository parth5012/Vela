"""Blackbox tests for signed plugin store fetch, verification, fallback, and client isolation."""

from __future__ import annotations

import base64
import copy
import hashlib
import json
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi.testclient import TestClient

from agent import main
from plugins.store import PluginStoreClient, PluginVerificationError

FIXTURE_PATH = Path(__file__).resolve().parent / "fixtures" / "personas_manifest.json"
REPO_ROOT = Path(__file__).resolve().parents[2]
CLIENT_DIR = REPO_ROOT / "client"
AUTH_HEADERS = {"Authorization": "Bearer vela5012"}


def _canonical_catalog_bytes(catalog_without_sig: dict) -> bytes:
    return json.dumps(catalog_without_sig, sort_keys=True, separators=(",", ":")).encode("utf-8")


def _build_signed_store_payloads(manifest: dict, private_key: Ed25519PrivateKey) -> tuple[bytes, bytes]:
    manifest_bytes = json.dumps(manifest, sort_keys=True).encode("utf-8")
    manifest_sha256 = hashlib.sha256(manifest_bytes).hexdigest()
    catalog_body = {
        "version": 1,
        "generatedAt": "2026-12-15T00:00:00Z",
        "plugins": [
            {
                "id": manifest["id"],
                "version": manifest["version"],
                "name": manifest["name"],
                "description": manifest["description"],
                "capabilities": manifest["capabilities"],
                "permissions": manifest["permissions"],
                "minAppVersion": manifest["minAppVersion"],
                "manifest_url": f"manifests/{manifest['id']}/{manifest['version']}.json",
                "sha256": manifest_sha256,
            }
        ],
    }
    signature = base64.b64encode(private_key.sign(_canonical_catalog_bytes(catalog_body))).decode("ascii")
    signed_catalog = {**catalog_body, "signature": signature}
    return json.dumps(signed_catalog).encode("utf-8"), manifest_bytes


class _FakeStoreServer:
    def __init__(self, routes: dict[str, bytes | tuple[int, dict[str, str], bytes]]):
        self.routes = routes
        self.requested_paths: list[str] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                outer.requested_paths.append(self.path)
                entry = outer.routes.get(self.path)
                if entry is None:
                    self.send_response(404)
                    self.end_headers()
                    return
                if isinstance(entry, tuple):
                    status_code, headers, payload = entry
                    self.send_response(status_code)
                    for key, value in headers.items():
                        self.send_header(key, value)
                    self.send_header("Content-Length", str(len(payload)))
                    self.end_headers()
                    if payload:
                        self.wfile.write(payload)
                    return
                payload = entry
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, format, *args):
                return

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)

    @property
    def base_url(self) -> str:
        host, port = self._server.server_address
        return f"http://{host}:{port}"

    def __enter__(self):
        self._thread.start()
        return self

    def __exit__(self, exc_type, exc, tb):
        self._server.shutdown()
        self._server.server_close()


def _keypair_b64() -> tuple[Ed25519PrivateKey, str]:
    priv = Ed25519PrivateKey.generate()
    pub_raw = priv.public_key().public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )
    return priv, base64.b64encode(pub_raw).decode("ascii")


def test_store_fetch_validates_signature_and_checksums():
    manifest = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
    priv, pub_b64 = _keypair_b64()
    catalog_bytes, manifest_bytes = _build_signed_store_payloads(manifest, priv)

    routes = {
        "/plugins/catalog.json": catalog_bytes,
        f"/plugins/manifests/{manifest['id']}/{manifest['version']}.json": manifest_bytes,
    }
    with _FakeStoreServer(routes) as server:
        client = PluginStoreClient(
            store_url=f"{server.base_url}/plugins/catalog.json",
            public_key_b64=pub_b64,
            cache_ttl_seconds=60,
        )
        result = client.fetch_remote_catalog()
        assert len(result) == 1
        assert result[0].id == manifest["id"]
        assert len(result[0].agents) == len(manifest["agents"])


def test_store_rejects_bad_signature_and_tampered_manifest():
    manifest = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
    priv, pub_b64 = _keypair_b64()
    other_priv, _ = _keypair_b64()
    catalog_bytes, manifest_bytes = _build_signed_store_payloads(manifest, other_priv)

    routes = {
        "/plugins/catalog.json": catalog_bytes,
        f"/plugins/manifests/{manifest['id']}/{manifest['version']}.json": manifest_bytes,
    }
    with _FakeStoreServer(routes) as server:
        client = PluginStoreClient(
            store_url=f"{server.base_url}/plugins/catalog.json",
            public_key_b64=pub_b64,
        )
        with pytest.raises(PluginVerificationError):
            client.fetch_remote_catalog()

    valid_catalog_bytes, _ = _build_signed_store_payloads(manifest, priv)
    tampered_manifest = copy.deepcopy(manifest)
    tampered_manifest["name"] = "Tampered Evil Personas"
    tampered_bytes = json.dumps(tampered_manifest, sort_keys=True).encode("utf-8")

    tampered_routes = {
        "/plugins/catalog.json": valid_catalog_bytes,
        f"/plugins/manifests/{manifest['id']}/{manifest['version']}.json": tampered_bytes,
    }
    with _FakeStoreServer(tampered_routes) as server:
        client = PluginStoreClient(
            store_url=f"{server.base_url}/plugins/catalog.json",
            public_key_b64=pub_b64,
        )
        with pytest.raises(PluginVerificationError):
            client.fetch_remote_catalog()


def test_unreachable_store_falls_back_to_bundled_snapshot(isolated_db, monkeypatch):
    _, pub_b64 = _keypair_b64()
    with _FakeStoreServer({}) as server:
        dead_url = f"{server.base_url}/plugins/catalog.json"

    monkeypatch.setenv("PLUGIN_STORE_URL", dead_url)
    monkeypatch.setenv("PLUGIN_STORE_PUBLIC_KEY", pub_b64)
    main.plugin_service.clear_cache()

    with TestClient(main.app) as client:
        resp = client.get("/api/plugins", headers=AUTH_HEADERS)
        assert resp.status_code == 200
        payload = resp.json()
        plugins = payload["plugins"] if isinstance(payload, dict) else payload
        assert any(p["id"] == "vela-personas" for p in plugins)


def test_client_never_calls_plugin_store_directly():
    prod_dirs = ("app", "components", "hooks", "store", "utils", "db", "types", "modules")
    forbidden_patterns = (
        re.compile(r"PLUGIN_STORE_URL"),
        re.compile(r"/plugins/catalog\.json"),
        re.compile(r"/api/plugin-store"),
        re.compile(r"cron-system"),
    )
    violations: list[str] = []
    for sub in prod_dirs:
        root = CLIENT_DIR / sub
        if not root.is_dir():
            continue
        for file_path in root.rglob("*"):
            if file_path.suffix not in (".ts", ".tsx", ".js", ".jsx"):
                continue
            text = file_path.read_text(encoding="utf-8")
            for pattern in forbidden_patterns:
                if pattern.search(text):
                    violations.append(f"{file_path.relative_to(CLIENT_DIR)} matched {pattern.pattern}")
    assert not violations, "Client must never call store directly:\n" + "\n".join(violations)


def _sign_catalog_payload(catalog_body: dict, private_key: Ed25519PrivateKey) -> bytes:
    signature = base64.b64encode(private_key.sign(_canonical_catalog_bytes(catalog_body))).decode("ascii")
    return json.dumps({**catalog_body, "signature": signature}).encode("utf-8")


def test_store_rejects_duplicate_ids_cross_origin_redirects_and_bad_urls():
    manifest = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
    priv, pub_b64 = _keypair_b64()
    manifest_bytes = json.dumps(manifest, sort_keys=True).encode("utf-8")
    manifest_sha = hashlib.sha256(manifest_bytes).hexdigest()

    entry = {
        "id": manifest["id"],
        "version": manifest["version"],
        "name": manifest["name"],
        "description": manifest["description"],
        "capabilities": manifest["capabilities"],
        "permissions": manifest["permissions"],
        "minAppVersion": manifest["minAppVersion"],
        "manifest_url": f"manifests/{manifest['id']}/{manifest['version']}.json",
        "sha256": manifest_sha,
    }
    duplicate_catalog = {
        "version": 1,
        "generatedAt": "2026-12-15T00:00:00Z",
        "plugins": [entry, copy.deepcopy(entry)],
    }
    duplicate_bytes = _sign_catalog_payload(duplicate_catalog, priv)
    with _FakeStoreServer({"/plugins/catalog.json": duplicate_bytes}) as server:
        client = PluginStoreClient(
            store_url=f"{server.base_url}/plugins/catalog.json",
            public_key_b64=pub_b64,
        )
        with pytest.raises(PluginVerificationError, match="duplicate plugin id"):
            client.fetch_remote_catalog()

    bad_url_catalog = {
        "version": 1,
        "generatedAt": "2026-12-15T00:00:00Z",
        "plugins": [{**entry, "manifest_url": "http://["}],
    }
    bad_url_bytes = _sign_catalog_payload(bad_url_catalog, priv)
    with _FakeStoreServer({"/plugins/catalog.json": bad_url_bytes}) as server:
        client = PluginStoreClient(
            store_url=f"{server.base_url}/plugins/catalog.json",
            public_key_b64=pub_b64,
        )
        with pytest.raises(PluginVerificationError, match="Malformed manifest URL"):
            client.fetch_remote_catalog()

    valid_catalog_bytes, _ = _build_signed_store_payloads(manifest, priv)
    with _FakeStoreServer({"/evil-target.json": manifest_bytes}) as other_server:
        routes = {
            "/plugins/catalog.json": valid_catalog_bytes,
            f"/plugins/manifests/{manifest['id']}/{manifest['version']}.json": (
                302,
                {"Location": f"{other_server.base_url}/evil-target.json"},
                b"",
            ),
        }
        with _FakeStoreServer(routes) as server:
            client = PluginStoreClient(
                store_url=f"{server.base_url}/plugins/catalog.json",
                public_key_b64=pub_b64,
            )
            with pytest.raises(PluginVerificationError, match="origin"):
                client.fetch_remote_catalog()
            assert other_server.requested_paths == []

    oversized_routes = {
        "/plugins/catalog.json": b"x" * (2 * 1024 * 1024 + 64),
    }
    with _FakeStoreServer(oversized_routes) as server:
        client = PluginStoreClient(
            store_url=f"{server.base_url}/plugins/catalog.json",
            public_key_b64=pub_b64,
        )
        with pytest.raises(PluginVerificationError, match="exceeds"):
            client.fetch_remote_catalog()
