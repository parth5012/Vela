"""Thin HTTP client for the Render REST API v1."""

from __future__ import annotations

from typing import Any
from urllib.parse import quote

from utils import config, env_keys
from utils.logger import StructuredLogger

DEFAULT_RENDER_API_BASE_URL = "https://api.render.com/v1"

logger = StructuredLogger("admin.render_api")


class RenderAPIError(Exception):
    """Error raised when a Render API operation fails."""

    def __init__(self, message: str, status_code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code


class RenderAuthError(RenderAPIError):
    """Error raised when the Render API rejects authentication (401 or 403)."""


def _normalize_base_url(raw_url: str) -> str:
    trimmed = raw_url.rstrip("/")
    if not trimmed.endswith("/v1"):
        return f"{trimmed}/v1"
    return trimmed


def _parse_env_vars_payload(payload: Any) -> dict[str, str]:
    if isinstance(payload, dict):
        return {str(k): "" if v is None else str(v) for k, v in payload.items()}
    if not isinstance(payload, list):
        msg = "Unexpected Render env-vars response payload."
        raise RenderAPIError(msg)
    result: dict[str, str] = {}
    for item in payload:
        if not isinstance(item, dict):
            logger.warning(
                "Ignoring non-dict item in Render env-vars response",
                item_type=type(item).__name__,
            )
            continue
        env_var = item.get("envVar") if isinstance(item.get("envVar"), dict) else item
        key = env_var.get("key")
        if key is not None:
            val = env_var.get("value")
            result[str(key)] = "" if val is None else str(val)
    return result


class RenderAPIClient:
    """Synchronous Render REST API client scoped to one Render service."""

    def __init__(
        self,
        api_key: str,
        service_id: str | None = None,
        base_url: str | None = None,
        timeout: float = 15.0,
    ) -> None:
        if not api_key or not api_key.strip():
            msg = "Render API key is missing."
            raise RenderAuthError(msg)

        resolved_service_id = service_id or config.get(env_keys.RENDER_SERVICE_ID)
        if not resolved_service_id or not resolved_service_id.strip():
            msg = "RENDER_SERVICE_ID is not configured."
            raise RenderAPIError(msg)

        resolved_base = (
            base_url
            or config.get(env_keys.RENDER_API_BASE_URL, DEFAULT_RENDER_API_BASE_URL)
            or DEFAULT_RENDER_API_BASE_URL
        )

        self.api_key = api_key
        self.service_id = resolved_service_id.strip()
        self.base_url = _normalize_base_url(resolved_base)
        self.timeout = timeout

    def _service_path(self, suffix: str) -> str:
        encoded_service = quote(self.service_id, safe="")
        return f"/services/{encoded_service}{suffix}"

    def _request(
        self,
        method: str,
        path: str,
        json_body: dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> Any:
        url = f"{self.base_url}{path}"
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Accept": "application/json",
        }
        # Deferred to first Render API request; bound before try so the
        # except httpx.HTTPError clause evaluates the real exception type.
        import httpx

        try:
            with httpx.Client(timeout=self.timeout) as client:
                response = client.request(
                    method, url, headers=headers, json=json_body, params=params
                )
        except httpx.HTTPError as exc:
            logger.warning(
                "Render API HTTP transport error",
                method=method,
                path=path,
                error_type=type(exc).__name__,
            )
            msg = f"Render API request failed ({type(exc).__name__})."
            raise RenderAPIError(msg) from exc

        if response.status_code in (401, 403):
            logger.warning(
                "Render API authentication rejected",
                method=method,
                path=path,
                status_code=response.status_code,
            )
            msg = "Render API authentication failed; check or replace the stored Render API key."
            raise RenderAuthError(msg, status_code=response.status_code)

        if response.status_code >= 400:
            logger.warning(
                "Render API returned error response",
                method=method,
                path=path,
                status_code=response.status_code,
            )
            msg = f"Render API returned HTTP {response.status_code}."
            raise RenderAPIError(msg, status_code=response.status_code)

        if response.status_code == 204 or not response.content:
            return None

        try:
            return response.json()
        except ValueError as exc:
            msg = "Render API returned invalid JSON."
            raise RenderAPIError(msg, status_code=response.status_code) from exc

    def list_env_vars(self) -> dict[str, str]:
        """List all environment variables configured on the Render service."""
        env_vars: dict[str, str] = {}
        cursor: str | None = None
        seen_cursors: set[str] = set()
        page_limit = 100

        while True:
            params: dict[str, Any] = {"limit": page_limit}
            if cursor is not None:
                params["cursor"] = cursor
            payload = self._request("GET", self._service_path("/env-vars"), params=params)
            env_vars.update(_parse_env_vars_payload(payload))
            if not isinstance(payload, list) or len(payload) < page_limit:
                break
            last_item = payload[-1] if payload else None
            next_cursor = last_item.get("cursor") if isinstance(last_item, dict) else None
            if not isinstance(next_cursor, str) or not next_cursor or next_cursor in seen_cursors:
                break
            seen_cursors.add(next_cursor)
            cursor = next_cursor

        return env_vars

    def set_env_var(self, key: str, value: str) -> dict[str, Any]:
        """Create or update a single environment variable on the Render service."""
        encoded_key = quote(key, safe="")
        payload = self._request(
            "PUT",
            self._service_path(f"/env-vars/{encoded_key}"),
            json_body={"value": value},
        )
        return payload if isinstance(payload, dict) else {}

    def delete_env_var(self, key: str) -> None:
        """Delete a single environment variable from the Render service."""
        encoded_key = quote(key, safe="")
        self._request("DELETE", self._service_path(f"/env-vars/{encoded_key}"))

    def trigger_deploy(self) -> dict[str, Any]:
        """Trigger a new deploy for the Render service."""
        payload = self._request("POST", self._service_path("/deploys"), json_body={})
        return payload if isinstance(payload, dict) else {}

    def get_deploy_status(self, deploy_id: str) -> dict[str, Any]:
        """Fetch status details for a specific Render deploy."""
        encoded_deploy_id = quote(deploy_id, safe="")
        payload = self._request("GET", self._service_path(f"/deploys/{encoded_deploy_id}"))
        return payload if isinstance(payload, dict) else {}
