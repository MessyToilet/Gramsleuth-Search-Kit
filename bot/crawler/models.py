"""Typed crawler coordination records."""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import StrEnum


class RunState(StrEnum):
    CREATED = "created"
    RUNNING = "running"
    PAUSED = "paused"
    CANCELLING = "cancelling"
    CANCELLED = "cancelled"
    COMPLETED = "completed"
    FAILED = "failed"


class TargetState(StrEnum):
    DISCOVERED = "discovered"
    QUEUED = "queued"
    COLLECTING = "collecting"
    STAGED = "staged"
    IMPORTING = "importing"
    IMPORTED = "imported"
    RETRY_WAIT = "retry_wait"
    SKIPPED = "skipped"
    FAILED = "failed"
    CANCELLED = "cancelled"


class FailureCategory(StrEnum):
    TRANSIENT_NETWORK = "transient_network"
    RATE_LIMITED = "rate_limited"
    UPSTREAM_SERVER = "upstream_server"
    AUTH_EXPIRED = "auth_expired"
    CHALLENGE_REQUIRED = "challenge_required"
    TARGET_UNAVAILABLE = "target_unavailable"
    INVALID_RESPONSE = "invalid_response"
    PAGINATION_LOOP = "pagination_loop"
    CANCELLED = "cancelled"
    STAGING_ERROR = "staging_error"
    BACKEND_UNAVAILABLE = "backend_unavailable"
    BACKEND_REJECTED = "backend_rejected"
    IMPORT_ORDER_CONFLICT = "import_order_conflict"
    INTERNAL = "internal"


@dataclass(slots=True)
class CrawlRun:
    run_id: str
    state: RunState
    seed_ids: tuple[str, ...]
    max_depth: int
    created_at: int
    started_at: int | None = None
    updated_at: int | None = None
    finished_at: int | None = None
    label: str | None = None


@dataclass(slots=True)
class CrawlTarget:
    run_id: str
    target_id: str
    depth: int
    parent_id: str | None
    state: TargetState
    discovered_at: int
    updated_at: int
    attempt_count: int = 0
    worker_id: str | None = None
    lease_expires_at: int | None = None
    last_error_category: FailureCategory | None = None
    last_error_message: str | None = None
    artifact_path: str | None = None
    artifact_checksum: str | None = None
    final_path: str | None = None
    import_id: str | None = None
    snapshot_at: int | None = None
    payload_hash: str | None = None


@dataclass(slots=True)
class JobClaim:
    run_id: str
    target_id: str
    depth: int
    parent_id: str | None
    attempt: int
    worker_id: str
    lease_expires_at: int


@dataclass(slots=True)
class ImportClaim:
    run_id: str
    target_id: str
    depth: int
    coordinator_id: str
    lease_expires_at: int
    artifact_path: str
    artifact_checksum: str
    import_id: str | None = None
    snapshot_at: int | None = None


@dataclass(slots=True)
class WorkerStatus:
    worker_id: str
    bot_pk: str
    state: str
    heartbeat_at: int
    current_run_id: str | None = None
    current_target_id: str | None = None
    proxy_alias: str | None = None
    metadata: dict[str, str] = field(default_factory=dict)
