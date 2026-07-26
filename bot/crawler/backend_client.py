"""HTTP client for readiness, import watermark, and snapshot ingestion."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import requests


class BackendClientError(RuntimeError):
    pass


class BackendUnavailable(BackendClientError):
    pass


class BackendRejected(BackendClientError):
    def __init__(
        self,
        message: str,
        *,
        status: int,
        code: str | None = None,
        request_id: str | None = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.request_id = request_id


class ImportOrderConflict(BackendRejected):
    pass


@dataclass(frozen=True, slots=True)
class BackendImportResult:
    status: str
    import_id: str
    payload_hash: str
    request_id: str | None


class GramsleuthBackendClient:
    def __init__(
        self,
        base_url: str,
        *,
        api_key: str | None = None,
        timeout_seconds: float = 30,
        session: Any | None = None,
    ) -> None:
        if timeout_seconds <= 0:
            raise ValueError("backend timeout must be greater than zero")
        self.base_url = base_url.rstrip("/")
        self.timeout_seconds = timeout_seconds
        self.session = session if session is not None else requests.Session()
        self.headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}

    @staticmethod
    def _json(response: Any) -> dict[str, Any]:
        try:
            body = response.json()
        except (ValueError, requests.JSONDecodeError) as error:
            raise BackendUnavailable("backend returned invalid JSON") from error
        if not isinstance(body, dict):
            raise BackendUnavailable("backend returned an invalid JSON object")
        return body

    def _request(self, method: str, path: str, **kwargs: Any) -> Any:
        headers = {**self.headers, **kwargs.pop("headers", {})}
        try:
            return self.session.request(
                method,
                f"{self.base_url}{path}",
                headers=headers,
                timeout=self.timeout_seconds,
                **kwargs,
            )
        except (requests.Timeout, requests.ConnectionError) as error:
            raise BackendUnavailable(error.__class__.__name__) from error

    def _raise_rejected(self, response: Any) -> None:
        body: dict[str, Any] = {}
        try:
            parsed = response.json()
            if isinstance(parsed, dict):
                body = parsed
        except ValueError:
            pass
        code = body.get("code") if isinstance(body.get("code"), str) else None
        message = body.get("message") if isinstance(body.get("message"), str) else None
        request_id = (
            body.get("requestId")
            if isinstance(body.get("requestId"), str)
            else response.headers.get("X-Request-Id")
        )
        error_type = ImportOrderConflict if code == "snapshot_conflict" else BackendRejected
        raise error_type(
            message or f"backend rejected request with HTTP {response.status_code}",
            status=response.status_code,
            code=code,
            request_id=request_id,
        )

    def ready(self) -> bool:
        response = self._request("GET", "/health/ready")
        if response.status_code >= 500:
            raise BackendUnavailable(f"backend readiness returned HTTP {response.status_code}")
        if response.status_code != 200:
            self._raise_rejected(response)
        return self._json(response).get("status") in {"ok", "ready"}

    def get_import_state(self) -> int | None:
        response = self._request("GET", "/api/v1/import-state")
        if response.status_code >= 500:
            raise BackendUnavailable(f"backend returned HTTP {response.status_code}")
        if response.status_code != 200:
            self._raise_rejected(response)
        value = self._json(response).get("lastSnapshotAt")
        if value is None:
            return None
        if isinstance(value, bool) or not isinstance(value, int) or value < 0:
            raise BackendUnavailable("backend import watermark was invalid")
        return value

    def import_snapshot(self, snapshot: dict[str, Any]) -> BackendImportResult:
        response = self._request(
            "POST",
            "/api/v1/snapshots",
            headers={"Content-Type": "application/json"},
            json=snapshot,
        )
        if response.status_code >= 500:
            raise BackendUnavailable(f"backend returned HTTP {response.status_code}")
        if response.status_code != 200:
            self._raise_rejected(response)
        body = self._json(response)
        status = body.get("status")
        import_id = body.get("importId")
        payload_hash = body.get("payloadHash")
        if (
            status not in {"imported", "replayed"}
            or not isinstance(import_id, str)
            or not isinstance(payload_hash, str)
        ):
            raise BackendUnavailable("backend import response had an invalid shape")
        return BackendImportResult(
            status=status,
            import_id=import_id,
            payload_hash=payload_hash,
            request_id=response.headers.get("X-Request-Id"),
        )
