"""In-process loopback HTTP fake for Render REST API v1."""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse


class _FakeRenderHTTPServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(
        self,
        server_address: tuple[str, int],
        handler_cls: type[BaseHTTPRequestHandler],
        render_api: FakeRenderAPI,
    ) -> None:
        self.render_api = render_api
        super().__init__(server_address, handler_cls)


class _RenderRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    @property
    def api(self) -> FakeRenderAPI:
        server = self.server
        assert isinstance(server, _FakeRenderHTTPServer)
        return server.render_api

    def log_message(self, format: str, *args: object) -> None:
        return None

    def _send_json(self, status_code: int, payload: Any) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_empty(self, status_code: int) -> None:
        self.send_response(status_code)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _read_json_body(self) -> dict[str, Any] | None:
        raw_len = self.headers.get("Content-Length")
        if not raw_len:
            return {}
        length = int(raw_len)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError:
            return None
        return parsed if isinstance(parsed, dict) else None

    def _check_auth_and_service(self, path: str) -> list[str] | None:
        if not self.api._is_authorized(self.headers.get("Authorization")):
            self.api._record_call(
                {"method": self.command, "path": path, "status": 401}
            )
            self._send_json(401, {"message": "Unauthorized"})
            return None
        parts = [p for p in path.split("/") if p]
        if len(parts) < 4 or parts[0] != "v1" or parts[1] != "services":
            self._send_json(404, {"message": "Not found"})
            return None
        if parts[2] != self.api.service_id:
            self._send_json(404, {"message": "Service not found"})
            return None
        return parts

    def _maybe_fail(self, operation: str, path: str) -> bool:
        code = self.api.fail_endpoints.get(operation)
        if code is None:
            return False
        self.api._record_call(
            {
                "method": self.command,
                "operation": operation,
                "path": path,
                "status": code,
            }
        )
        self._send_json(code, {"message": f"Injected failure for {operation}"})
        return True

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)
        parts = self._check_auth_and_service(path)
        if parts is None:
            return
        if len(parts) == 4 and parts[3] == "env-vars":
            self._handle_list_env_vars(path, query)
            return
        if len(parts) == 5 and parts[3] == "deploys":
            self._handle_get_deploy(path, unquote(parts[4]))
            return
        self._send_json(404, {"message": "Not found"})

    def do_PUT(self) -> None:
        path = urlparse(self.path).path
        parts = self._check_auth_and_service(path)
        if parts is None:
            return
        if len(parts) == 5 and parts[3] == "env-vars":
            self._handle_put_env_var(path, unquote(parts[4]))
            return
        self._send_json(404, {"message": "Not found"})

    def do_DELETE(self) -> None:
        path = urlparse(self.path).path
        parts = self._check_auth_and_service(path)
        if parts is None:
            return
        if len(parts) == 5 and parts[3] == "env-vars":
            self._handle_delete_env_var(path, unquote(parts[4]))
            return
        self._send_json(404, {"message": "Not found"})

    def do_POST(self) -> None:
        path = urlparse(self.path).path
        parts = self._check_auth_and_service(path)
        if parts is None:
            return
        if len(parts) == 4 and parts[3] == "deploys":
            self._handle_create_deploy(path)
            return
        self._send_json(404, {"message": "Not found"})

    def _handle_list_env_vars(self, path: str, query: dict[str, list[str]]) -> None:
        if self._maybe_fail("LIST_ENV_VARS", path):
            return
        limit = int((query.get("limit") or ["20"])[0])
        cursor = (query.get("cursor") or [None])[0]
        with self.api._lock:
            items = sorted(self.api.env_vars.items())
            start_idx = 0
            if cursor is not None:
                for idx, (k, _) in enumerate(items):
                    if k == cursor:
                        start_idx = idx + 1
                        break
            page = items[start_idx : start_idx + limit]
            payload = [
                {"cursor": k, "envVar": {"key": k, "value": v}}
                for k, v in page
            ]
        self.api._record_call(
            {
                "method": "GET",
                "operation": "LIST_ENV_VARS",
                "service_id": self.api.service_id,
                "path": path,
                "status": 200,
            }
        )
        self._send_json(200, payload)

    def _handle_put_env_var(self, path: str, key: str) -> None:
        if self._maybe_fail("PUT_ENV_VAR", path) or self._maybe_fail(f"PUT_ENV_VAR:{key}", path):
            return
        body = self._read_json_body()
        if body is None or "value" not in body or not isinstance(body["value"], str):
            self._send_json(400, {"message": "Expected JSON body with string 'value'"})
            return
        value = body["value"]
        with self.api._lock:
            self.api.env_vars[key] = value
        self.api._record_call(
            {
                "method": "PUT",
                "operation": "PUT_ENV_VAR",
                "service_id": self.api.service_id,
                "key": key,
                "value": value,
                "path": path,
                "status": 200,
            }
        )
        self._send_json(200, {"key": key, "value": value})

    def _handle_delete_env_var(self, path: str, key: str) -> None:
        if self._maybe_fail("DELETE_ENV_VAR", path):
            return
        with self.api._lock:
            existed = key in self.api.env_vars
            self.api.env_vars.pop(key, None)
        if not existed:
            self.api._record_call(
                {
                    "method": "DELETE",
                    "operation": "DELETE_ENV_VAR",
                    "service_id": self.api.service_id,
                    "key": key,
                    "path": path,
                    "status": 404,
                }
            )
            self._send_json(404, {"message": "Env var not found"})
            return
        self.api._record_call(
            {
                "method": "DELETE",
                "operation": "DELETE_ENV_VAR",
                "service_id": self.api.service_id,
                "key": key,
                "path": path,
                "status": 204,
            }
        )
        self._send_empty(204)

    def _handle_create_deploy(self, path: str) -> None:
        if self._maybe_fail("CREATE_DEPLOY", path):
            return
        _ = self._read_json_body()
        with self.api._lock:
            self.api._deploy_counter += 1
            deploy_id = f"dep-{self.api._deploy_counter:04d}"
            deploy = {
                "id": deploy_id,
                "status": self.api.default_deploy_status,
                "serviceId": self.api.service_id,
            }
            self.api.deploys[deploy_id] = deploy
        self.api._record_call(
            {
                "method": "POST",
                "operation": "CREATE_DEPLOY",
                "service_id": self.api.service_id,
                "deploy_id": deploy_id,
                "path": path,
                "status": 201,
            }
        )
        self._send_json(201, dict(deploy))

    def _handle_get_deploy(self, path: str, deploy_id: str) -> None:
        if self._maybe_fail("GET_DEPLOY", path):
            return
        with self.api._lock:
            deploy = self.api.deploys.get(deploy_id)
        if deploy is None:
            self._send_json(404, {"message": "Deploy not found"})
            return
        self.api._record_call(
            {
                "method": "GET",
                "operation": "GET_DEPLOY",
                "service_id": self.api.service_id,
                "deploy_id": deploy_id,
                "path": path,
                "status": 200,
            }
        )
        self._send_json(200, dict(deploy))


class FakeRenderAPI:
    """Loopback fake for Render service env-vars and deploy endpoints."""

    def __init__(
        self,
        expected_api_key: str | None = None,
        service_id: str = "srv-test-123",
        initial_env_vars: dict[str, str] | None = None,
    ) -> None:
        self.expected_api_key = expected_api_key or "rnd-fake-render-key"
        self.service_id = service_id
        self.env_vars: dict[str, str] = dict(initial_env_vars or {})
        self.deploys: dict[str, dict[str, str]] = {}
        self.calls: list[dict[str, Any]] = []
        self.force_auth_failure: bool = False
        self.fail_endpoints: dict[str, int] = {}
        self.default_deploy_status: str = "created"
        self._deploy_counter: int = 0
        self._lock = threading.Lock()
        self._server: _FakeRenderHTTPServer | None = None
        self._thread: threading.Thread | None = None

    @property
    def port(self) -> int:
        if self._server is None:
            msg = "FakeRenderAPI has not been started"
            raise RuntimeError(msg)
        return int(self._server.server_address[1])

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    @property
    def put_calls(self) -> list[dict[str, Any]]:
        with self._lock:
            return [c for c in self.calls if c["method"] == "PUT"]

    @property
    def delete_calls(self) -> list[dict[str, Any]]:
        with self._lock:
            return [c for c in self.calls if c["method"] == "DELETE"]

    @property
    def deploy_calls(self) -> list[dict[str, Any]]:
        with self._lock:
            return [c for c in self.calls if c.get("operation") == "CREATE_DEPLOY"]

    @property
    def get_calls(self) -> list[dict[str, Any]]:
        with self._lock:
            return [c for c in self.calls if c["method"] == "GET"]

    def reset_calls(self) -> None:
        with self._lock:
            self.calls.clear()

    def set_deploy_status(self, deploy_id: str, status: str) -> None:
        with self._lock:
            if deploy_id in self.deploys:
                self.deploys[deploy_id]["status"] = status
            else:
                self.deploys[deploy_id] = {
                    "id": deploy_id,
                    "status": status,
                    "serviceId": self.service_id,
                }

    def start(self) -> FakeRenderAPI:
        if self._server is not None:
            return self
        server = _FakeRenderHTTPServer(("127.0.0.1", 0), _RenderRequestHandler, self)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self._server = server
        self._thread = thread
        return self

    def stop(self) -> None:
        server = self._server
        self._server = None
        if server is not None:
            server.shutdown()
            server.server_close()
        if self._thread is not None:
            self._thread.join(timeout=2)
            self._thread = None

    def __enter__(self) -> FakeRenderAPI:
        return self.start()

    def __exit__(self, *_args: object) -> None:
        self.stop()

    def _record_call(self, entry: dict[str, Any]) -> None:
        with self._lock:
            self.calls.append(entry)

    def _is_authorized(self, auth_header: str | None) -> bool:
        if self.force_auth_failure or not auth_header:
            return False
        return auth_header == f"Bearer {self.expected_api_key}"
