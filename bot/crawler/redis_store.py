"""Redis-backed crawler state plus an equivalent offline in-memory store."""

from __future__ import annotations

import json
import threading
import time
import uuid
from collections import Counter
from dataclasses import asdict
from typing import Any, Protocol

from .models import (
    CrawlRun,
    CrawlTarget,
    FailureCategory,
    ImportClaim,
    JobClaim,
    RunState,
    TargetState,
    WorkerStatus,
)


def unix_milliseconds() -> int:
    return time.time_ns() // 1_000_000


class CrawlerStore(Protocol):
    def create_run(
        self,
        seed_ids: tuple[str, ...],
        max_depth: int,
        *,
        label: str | None = None,
        now: int | None = None,
    ) -> CrawlRun: ...

    def get_run(self, run_id: str) -> CrawlRun | None: ...

    def list_runs(self) -> list[CrawlRun]: ...

    def set_run_state(
        self, run_id: str, state: RunState, *, now: int | None = None
    ) -> CrawlRun: ...

    def enqueue_target(
        self,
        run_id: str,
        target_id: str,
        depth: int,
        parent_id: str | None,
        *,
        now: int | None = None,
    ) -> bool: ...

    def get_target(self, run_id: str, target_id: str) -> CrawlTarget | None: ...

    def list_targets(self, run_id: str) -> list[CrawlTarget]: ...

    def claim_target(
        self,
        worker_id: str,
        lease_seconds: int,
        *,
        now: int | None = None,
    ) -> JobClaim | None: ...

    def renew_lease(
        self, claim: JobClaim, lease_seconds: int, *, now: int | None = None
    ) -> bool: ...

    def stage_target(
        self,
        claim: JobClaim,
        artifact_path: str,
        artifact_checksum: str,
        *,
        now: int | None = None,
    ) -> bool: ...

    def fail_target(
        self,
        claim: JobClaim,
        category: FailureCategory,
        message: str,
        *,
        retry_at: int | None = None,
        now: int | None = None,
    ) -> bool: ...

    def release_due_retries(self, *, now: int | None = None) -> int: ...

    def reclaim_expired_leases(self, *, now: int | None = None) -> int: ...

    def counts(self, run_id: str) -> dict[str, int]: ...

    def retry_target(
        self, run_id: str, target_id: str, *, now: int | None = None
    ) -> CrawlTarget: ...

    def heartbeat_worker(self, status: WorkerStatus) -> None: ...

    def list_workers(self) -> list[WorkerStatus]: ...

    def append_event(self, event: dict[str, object], *, max_events: int = 1_000) -> None: ...

    def recent_events(self, *, limit: int = 50) -> list[dict[str, object]]: ...

    def queue_metrics(self) -> dict[str, int | str | None]: ...

    def acquire_bot_session(
        self,
        bot_pk: str,
        worker_id: str,
        lease_seconds: int,
        *,
        now: int | None = None,
    ) -> bool: ...

    def renew_bot_session(
        self,
        bot_pk: str,
        worker_id: str,
        lease_seconds: int,
        *,
        now: int | None = None,
    ) -> bool: ...

    def release_bot_session(self, bot_pk: str, worker_id: str) -> bool: ...

    def acquire_importer(
        self, coordinator_id: str, lease_seconds: int, *, now: int | None = None
    ) -> bool: ...

    def renew_importer(
        self, coordinator_id: str, lease_seconds: int, *, now: int | None = None
    ) -> bool: ...

    def release_importer(self, coordinator_id: str) -> bool: ...

    def sync_snapshot_clock(self, watermark: int | None) -> int: ...

    def claim_import(
        self, coordinator_id: str, lease_seconds: int, *, now: int | None = None
    ) -> ImportClaim | None: ...

    def reserve_snapshot_identity(
        self, claim: ImportClaim, *, now: int | None = None
    ) -> tuple[str, int]: ...

    def record_final_artifact(self, claim: ImportClaim, final_path: str) -> bool: ...

    def complete_import(
        self,
        claim: ImportClaim,
        payload_hash: str,
        *,
        now: int | None = None,
    ) -> bool: ...

    def fail_import(
        self,
        claim: ImportClaim,
        category: FailureCategory,
        message: str,
        *,
        retry_at: int | None = None,
        now: int | None = None,
    ) -> bool: ...


def _job_member(run_id: str, target_id: str) -> str:
    return f"{run_id}|{target_id}"


def _split_job_member(member: str) -> tuple[str, str]:
    run_id, separator, target_id = member.partition("|")
    if not separator:
        raise ValueError("invalid crawler job member")
    return run_id, target_id


class InMemoryCrawlerStore:
    """Thread-safe semantic store used by offline tests and local simulations."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._runs: dict[str, CrawlRun] = {}
        self._targets: dict[tuple[str, str], CrawlTarget] = {}
        self._ready: list[tuple[int, str, str]] = []
        self._retry: dict[tuple[str, str], int] = {}
        self._imports_ready: list[tuple[int, str, str]] = []
        self._imports_retry: dict[tuple[str, str], int] = {}
        self._workers: dict[str, WorkerStatus] = {}
        self._sequence = 0
        self._importer_owner: str | None = None
        self._importer_expires_at: int | None = None
        self._snapshot_clock = -1
        self._bot_sessions: dict[str, tuple[str, int]] = {}
        self._events: list[dict[str, object]] = []

    def _next_sequence(self) -> int:
        self._sequence += 1
        return self._sequence

    def create_run(
        self,
        seed_ids: tuple[str, ...],
        max_depth: int,
        *,
        label: str | None = None,
        now: int | None = None,
    ) -> CrawlRun:
        timestamp = unix_milliseconds() if now is None else now
        run = CrawlRun(
            run_id=uuid.uuid4().hex,
            state=RunState.RUNNING,
            seed_ids=seed_ids,
            max_depth=max_depth,
            created_at=timestamp,
            started_at=timestamp,
            updated_at=timestamp,
            label=label,
        )
        with self._lock:
            self._runs[run.run_id] = run
        return run

    def get_run(self, run_id: str) -> CrawlRun | None:
        with self._lock:
            return self._runs.get(run_id)

    def list_runs(self) -> list[CrawlRun]:
        with self._lock:
            return sorted(self._runs.values(), key=lambda run: run.created_at)

    def set_run_state(
        self, run_id: str, state: RunState, *, now: int | None = None
    ) -> CrawlRun:
        timestamp = unix_milliseconds() if now is None else now
        with self._lock:
            run = self._runs.get(run_id)
            if run is None:
                raise KeyError(f"crawl run {run_id} was not found")
            run.state = state
            run.updated_at = timestamp
            if state in {RunState.COMPLETED, RunState.CANCELLED, RunState.FAILED}:
                run.finished_at = timestamp
            if state is RunState.CANCELLED:
                for target in self.list_targets(run_id):
                    if target.state in {
                        TargetState.DISCOVERED,
                        TargetState.QUEUED,
                        TargetState.RETRY_WAIT,
                    }:
                        target.state = TargetState.CANCELLED
                        target.updated_at = timestamp
                self._ready = [entry for entry in self._ready if entry[1] != run_id]
                self._retry = {
                    key: value for key, value in self._retry.items() if key[0] != run_id
                }
            return run

    def enqueue_target(
        self,
        run_id: str,
        target_id: str,
        depth: int,
        parent_id: str | None,
        *,
        now: int | None = None,
    ) -> bool:
        timestamp = unix_milliseconds() if now is None else now
        with self._lock:
            run = self._runs.get(run_id)
            if run is None:
                raise KeyError(f"crawl run {run_id} was not found")
            if run.state not in {RunState.RUNNING, RunState.PAUSED}:
                return False
            key = (run_id, target_id)
            existing = self._targets.get(key)
            if existing is not None:
                if depth < existing.depth:
                    existing.depth = depth
                    existing.parent_id = parent_id
                    existing.updated_at = timestamp
                return False
            target = CrawlTarget(
                run_id=run_id,
                target_id=target_id,
                depth=depth,
                parent_id=parent_id,
                state=TargetState.QUEUED,
                discovered_at=timestamp,
                updated_at=timestamp,
            )
            self._targets[key] = target
            self._ready.append((self._next_sequence(), run_id, target_id))
            return True

    def get_target(self, run_id: str, target_id: str) -> CrawlTarget | None:
        with self._lock:
            return self._targets.get((run_id, target_id))

    def list_targets(self, run_id: str) -> list[CrawlTarget]:
        with self._lock:
            return sorted(
                (target for key, target in self._targets.items() if key[0] == run_id),
                key=lambda target: (target.depth, target.discovered_at, target.target_id),
            )

    def claim_target(
        self,
        worker_id: str,
        lease_seconds: int,
        *,
        now: int | None = None,
    ) -> JobClaim | None:
        timestamp = unix_milliseconds() if now is None else now
        with self._lock:
            self.release_due_retries(now=timestamp)
            self.reclaim_expired_leases(now=timestamp)
            self._ready.sort()
            for index, (_, run_id, target_id) in enumerate(self._ready):
                run = self._runs[run_id]
                target = self._targets[(run_id, target_id)]
                if run.state is not RunState.RUNNING or target.state is not TargetState.QUEUED:
                    continue
                active_depths = [
                    candidate.depth
                    for key, candidate in self._targets.items()
                    if key[0] == run_id
                    and candidate.state
                    in {
                        TargetState.DISCOVERED,
                        TargetState.QUEUED,
                        TargetState.COLLECTING,
                        TargetState.STAGED,
                        TargetState.IMPORTING,
                        TargetState.RETRY_WAIT,
                    }
                ]
                if active_depths and target.depth != min(active_depths):
                    continue
                self._ready.pop(index)
                target.state = TargetState.COLLECTING
                target.attempt_count += 1
                target.worker_id = worker_id
                target.lease_expires_at = timestamp + lease_seconds * 1_000
                target.updated_at = timestamp
                return JobClaim(
                    run_id=run_id,
                    target_id=target_id,
                    depth=target.depth,
                    parent_id=target.parent_id,
                    attempt=target.attempt_count,
                    worker_id=worker_id,
                    lease_expires_at=target.lease_expires_at,
                )
            return None

    def renew_lease(
        self, claim: JobClaim, lease_seconds: int, *, now: int | None = None
    ) -> bool:
        timestamp = unix_milliseconds() if now is None else now
        with self._lock:
            target = self._targets.get((claim.run_id, claim.target_id))
            if (
                target is None
                or target.state is not TargetState.COLLECTING
                or target.worker_id != claim.worker_id
            ):
                return False
            target.lease_expires_at = timestamp + lease_seconds * 1_000
            target.updated_at = timestamp
            claim.lease_expires_at = target.lease_expires_at
            return True

    def stage_target(
        self,
        claim: JobClaim,
        artifact_path: str,
        artifact_checksum: str,
        *,
        now: int | None = None,
    ) -> bool:
        timestamp = unix_milliseconds() if now is None else now
        with self._lock:
            target = self._targets.get((claim.run_id, claim.target_id))
            if (
                target is None
                or target.state is not TargetState.COLLECTING
                or target.worker_id != claim.worker_id
            ):
                return False
            target.state = TargetState.STAGED
            target.artifact_path = artifact_path
            target.artifact_checksum = artifact_checksum
            target.worker_id = None
            target.lease_expires_at = None
            target.updated_at = timestamp
            self._imports_ready.append(
                (self._next_sequence(), claim.run_id, claim.target_id)
            )
            return True

    def fail_target(
        self,
        claim: JobClaim,
        category: FailureCategory,
        message: str,
        *,
        retry_at: int | None = None,
        now: int | None = None,
    ) -> bool:
        timestamp = unix_milliseconds() if now is None else now
        with self._lock:
            target = self._targets.get((claim.run_id, claim.target_id))
            if (
                target is None
                or target.state is not TargetState.COLLECTING
                or target.worker_id != claim.worker_id
            ):
                return False
            target.last_error_category = category
            target.last_error_message = message
            target.worker_id = None
            target.lease_expires_at = None
            target.updated_at = timestamp
            if retry_at is None:
                target.state = (
                    TargetState.CANCELLED
                    if category is FailureCategory.CANCELLED
                    else TargetState.FAILED
                )
            else:
                target.state = TargetState.RETRY_WAIT
                self._retry[(claim.run_id, claim.target_id)] = retry_at
            return True

    def release_due_retries(self, *, now: int | None = None) -> int:
        timestamp = unix_milliseconds() if now is None else now
        released = 0
        with self._lock:
            for key, retry_at in list(self._retry.items()):
                if retry_at > timestamp:
                    continue
                target = self._targets.get(key)
                run = self._runs.get(key[0])
                del self._retry[key]
                if (
                    target is None
                    or run is None
                    or target.state is not TargetState.RETRY_WAIT
                    or run.state not in {RunState.RUNNING, RunState.PAUSED}
                ):
                    continue
                target.state = TargetState.QUEUED
                target.updated_at = timestamp
                self._ready.append((self._next_sequence(), key[0], key[1]))
                released += 1
        return released

    def reclaim_expired_leases(self, *, now: int | None = None) -> int:
        timestamp = unix_milliseconds() if now is None else now
        reclaimed = 0
        with self._lock:
            for target in self._targets.values():
                if (
                    target.state is TargetState.COLLECTING
                    and target.lease_expires_at is not None
                    and target.lease_expires_at <= timestamp
                ):
                    target.state = TargetState.QUEUED
                    target.worker_id = None
                    target.lease_expires_at = None
                    target.updated_at = timestamp
                    self._ready.append(
                        (self._next_sequence(), target.run_id, target.target_id)
                    )
                    reclaimed += 1
        return reclaimed

    def counts(self, run_id: str) -> dict[str, int]:
        counts = Counter(target.state.value for target in self.list_targets(run_id))
        return dict(sorted(counts.items()))

    def retry_target(
        self, run_id: str, target_id: str, *, now: int | None = None
    ) -> CrawlTarget:
        timestamp = unix_milliseconds() if now is None else now
        with self._lock:
            run = self._runs.get(run_id)
            target = self._targets.get((run_id, target_id))
            if run is None or target is None:
                raise KeyError("crawl target was not found")
            if run.state not in {RunState.RUNNING, RunState.PAUSED}:
                raise ValueError("crawl run must be running or paused before retry")
            if target.state not in {
                TargetState.FAILED,
                TargetState.SKIPPED,
                TargetState.CANCELLED,
            }:
                raise ValueError("only failed, skipped, or cancelled targets can be retried")
            target.last_error_category = None
            target.last_error_message = None
            target.updated_at = timestamp
            if target.artifact_path and target.artifact_checksum:
                target.state = TargetState.STAGED
                self._imports_ready.append(
                    (self._next_sequence(), run_id, target_id)
                )
            else:
                target.state = TargetState.QUEUED
                self._ready.append((self._next_sequence(), run_id, target_id))
            return target

    def heartbeat_worker(self, status: WorkerStatus) -> None:
        with self._lock:
            self._workers[status.worker_id] = status

    def list_workers(self) -> list[WorkerStatus]:
        with self._lock:
            return sorted(self._workers.values(), key=lambda worker: worker.worker_id)

    def append_event(self, event: dict[str, object], *, max_events: int = 1_000) -> None:
        if max_events < 1:
            raise ValueError("max_events must be positive")
        with self._lock:
            self._events.append(dict(event))
            if len(self._events) > max_events:
                del self._events[: len(self._events) - max_events]

    def recent_events(self, *, limit: int = 50) -> list[dict[str, object]]:
        if limit < 1 or limit > 1_000:
            raise ValueError("event limit must be between 1 and 1000")
        with self._lock:
            return [dict(event) for event in reversed(self._events[-limit:])]

    def queue_metrics(self) -> dict[str, int | str | None]:
        with self._lock:
            return {
                "collectionReady": len(self._ready),
                "collectionRetry": len(self._retry),
                "importReady": len(self._imports_ready),
                "importRetry": len(self._imports_retry),
                "workers": len(self._workers),
                "importerOwner": self._importer_owner,
                "lastSnapshotAt": self._snapshot_clock if self._snapshot_clock >= 0 else None,
            }

    def acquire_bot_session(
        self,
        bot_pk: str,
        worker_id: str,
        lease_seconds: int,
        *,
        now: int | None = None,
    ) -> bool:
        timestamp = unix_milliseconds() if now is None else now
        with self._lock:
            current = self._bot_sessions.get(bot_pk)
            if current is not None and current[0] != worker_id and current[1] > timestamp:
                return False
            self._bot_sessions[bot_pk] = (
                worker_id,
                timestamp + lease_seconds * 1_000,
            )
            return True

    def renew_bot_session(
        self,
        bot_pk: str,
        worker_id: str,
        lease_seconds: int,
        *,
        now: int | None = None,
    ) -> bool:
        timestamp = unix_milliseconds() if now is None else now
        with self._lock:
            current = self._bot_sessions.get(bot_pk)
            if current is None or current[0] != worker_id:
                return False
            self._bot_sessions[bot_pk] = (
                worker_id,
                timestamp + lease_seconds * 1_000,
            )
            return True

    def release_bot_session(self, bot_pk: str, worker_id: str) -> bool:
        with self._lock:
            current = self._bot_sessions.get(bot_pk)
            if current is None or current[0] != worker_id:
                return False
            del self._bot_sessions[bot_pk]
            return True

    def acquire_importer(
        self, coordinator_id: str, lease_seconds: int, *, now: int | None = None
    ) -> bool:
        timestamp = unix_milliseconds() if now is None else now
        with self._lock:
            if (
                self._importer_owner not in {None, coordinator_id}
                and self._importer_expires_at is not None
                and self._importer_expires_at > timestamp
            ):
                return False
            self._importer_owner = coordinator_id
            self._importer_expires_at = timestamp + lease_seconds * 1_000
            return True

    def renew_importer(
        self, coordinator_id: str, lease_seconds: int, *, now: int | None = None
    ) -> bool:
        timestamp = unix_milliseconds() if now is None else now
        with self._lock:
            if self._importer_owner != coordinator_id:
                return False
            self._importer_expires_at = timestamp + lease_seconds * 1_000
            return True

    def release_importer(self, coordinator_id: str) -> bool:
        with self._lock:
            if self._importer_owner != coordinator_id:
                return False
            self._importer_owner = None
            self._importer_expires_at = None
            return True

    def sync_snapshot_clock(self, watermark: int | None) -> int:
        with self._lock:
            if watermark is not None:
                self._snapshot_clock = max(self._snapshot_clock, watermark)
            return self._snapshot_clock

    def _reclaim_expired_import(self, timestamp: int) -> None:
        for target in self._targets.values():
            if (
                target.state is TargetState.IMPORTING
                and target.lease_expires_at is not None
                and target.lease_expires_at <= timestamp
            ):
                target.state = TargetState.STAGED
                target.worker_id = None
                target.lease_expires_at = None
                target.updated_at = timestamp
                self._imports_retry[(target.run_id, target.target_id)] = timestamp

    def claim_import(
        self, coordinator_id: str, lease_seconds: int, *, now: int | None = None
    ) -> ImportClaim | None:
        timestamp = unix_milliseconds() if now is None else now
        with self._lock:
            if (
                self._importer_owner != coordinator_id
                or self._importer_expires_at is None
                or self._importer_expires_at <= timestamp
            ):
                return None
            self._reclaim_expired_import(timestamp)
            key: tuple[str, str] | None = None
            if self._imports_retry:
                key, retry_at = min(
                    self._imports_retry.items(), key=lambda item: (item[1], item[0])
                )
                if retry_at > timestamp:
                    return None
                del self._imports_retry[key]
            else:
                self._imports_ready.sort()
                while self._imports_ready:
                    _, run_id, target_id = self._imports_ready.pop(0)
                    candidate = self._targets.get((run_id, target_id))
                    run = self._runs.get(run_id)
                    if (
                        candidate is not None
                        and run is not None
                        and candidate.state is TargetState.STAGED
                        and run.state is RunState.RUNNING
                    ):
                        key = (run_id, target_id)
                        break
            if key is None:
                return None
            target = self._targets.get(key)
            run = self._runs.get(key[0])
            if (
                target is None
                or run is None
                or target.state is not TargetState.STAGED
                or run.state is not RunState.RUNNING
                or target.artifact_path is None
                or target.artifact_checksum is None
            ):
                return None
            target.state = TargetState.IMPORTING
            target.worker_id = coordinator_id
            target.lease_expires_at = timestamp + lease_seconds * 1_000
            target.updated_at = timestamp
            return ImportClaim(
                run_id=target.run_id,
                target_id=target.target_id,
                depth=target.depth,
                coordinator_id=coordinator_id,
                lease_expires_at=target.lease_expires_at,
                artifact_path=target.artifact_path,
                artifact_checksum=target.artifact_checksum,
                import_id=target.import_id,
                snapshot_at=target.snapshot_at,
            )

    def reserve_snapshot_identity(
        self, claim: ImportClaim, *, now: int | None = None
    ) -> tuple[str, int]:
        timestamp = unix_milliseconds() if now is None else now
        with self._lock:
            target = self._targets[(claim.run_id, claim.target_id)]
            if (
                target.state is not TargetState.IMPORTING
                or target.worker_id != claim.coordinator_id
            ):
                raise RuntimeError("import coordinator lost its target lease")
            if target.snapshot_at is None or target.import_id is None:
                target.snapshot_at = max(timestamp, self._snapshot_clock + 1)
                target.import_id = f"instagram-{target.target_id}-{target.snapshot_at}"
                target.updated_at = timestamp
                self._snapshot_clock = target.snapshot_at
            claim.snapshot_at = target.snapshot_at
            claim.import_id = target.import_id
            return target.import_id, target.snapshot_at

    def record_final_artifact(self, claim: ImportClaim, final_path: str) -> bool:
        with self._lock:
            target = self._targets.get((claim.run_id, claim.target_id))
            if (
                target is None
                or target.state is not TargetState.IMPORTING
                or target.worker_id != claim.coordinator_id
            ):
                return False
            target.final_path = final_path
            return True

    def complete_import(
        self,
        claim: ImportClaim,
        payload_hash: str,
        *,
        now: int | None = None,
    ) -> bool:
        timestamp = unix_milliseconds() if now is None else now
        with self._lock:
            target = self._targets.get((claim.run_id, claim.target_id))
            if (
                target is None
                or target.state is not TargetState.IMPORTING
                or target.worker_id != claim.coordinator_id
            ):
                return False
            target.state = TargetState.IMPORTED
            target.payload_hash = payload_hash
            target.worker_id = None
            target.lease_expires_at = None
            target.updated_at = timestamp
            return True

    def fail_import(
        self,
        claim: ImportClaim,
        category: FailureCategory,
        message: str,
        *,
        retry_at: int | None = None,
        now: int | None = None,
    ) -> bool:
        timestamp = unix_milliseconds() if now is None else now
        with self._lock:
            target = self._targets.get((claim.run_id, claim.target_id))
            if (
                target is None
                or target.state is not TargetState.IMPORTING
                or target.worker_id != claim.coordinator_id
            ):
                return False
            target.last_error_category = category
            target.last_error_message = message
            target.worker_id = None
            target.lease_expires_at = None
            target.updated_at = timestamp
            if retry_at is None:
                target.state = TargetState.FAILED
            else:
                target.state = TargetState.STAGED
                self._imports_retry[(claim.run_id, claim.target_id)] = retry_at
            return True


class RedisCrawlerStore:
    """Redis implementation using optimistic transactions and leased sorted sets."""

    def __init__(self, client: Any, key_prefix: str) -> None:
        self.client = client
        self.prefix = key_prefix.rstrip(":")

    @classmethod
    def from_url(cls, redis_url: str, key_prefix: str) -> "RedisCrawlerStore":
        try:
            import redis
        except ModuleNotFoundError as error:
            raise RuntimeError(
                "The redis package is required; install bot/requirments.txt"
            ) from error
        client = redis.Redis.from_url(
            redis_url,
            decode_responses=True,
            socket_connect_timeout=5,
            socket_timeout=5,
            health_check_interval=30,
        )
        client.ping()
        return cls(client, key_prefix)

    def _key(self, suffix: str) -> str:
        return f"{self.prefix}:{suffix}"

    def _run_key(self, run_id: str) -> str:
        return self._key(f"run:{run_id}")

    def _target_key(self, run_id: str, target_id: str) -> str:
        return self._key(f"run:{run_id}:target:{target_id}")

    def _target_set_key(self, run_id: str) -> str:
        return self._key(f"run:{run_id}:targets")

    @staticmethod
    def _run_mapping(run: CrawlRun) -> dict[str, str | int]:
        return {
            "run_id": run.run_id,
            "state": run.state.value,
            "seed_ids": json.dumps(run.seed_ids),
            "max_depth": run.max_depth,
            "created_at": run.created_at,
            "started_at": run.started_at or "",
            "updated_at": run.updated_at or "",
            "finished_at": run.finished_at or "",
            "label": run.label or "",
        }

    @staticmethod
    def _run_from_mapping(data: dict[str, str]) -> CrawlRun:
        return CrawlRun(
            run_id=data["run_id"],
            state=RunState(data["state"]),
            seed_ids=tuple(json.loads(data["seed_ids"])),
            max_depth=int(data["max_depth"]),
            created_at=int(data["created_at"]),
            started_at=int(data["started_at"]) if data.get("started_at") else None,
            updated_at=int(data["updated_at"]) if data.get("updated_at") else None,
            finished_at=int(data["finished_at"]) if data.get("finished_at") else None,
            label=data.get("label") or None,
        )

    @staticmethod
    def _target_mapping(target: CrawlTarget) -> dict[str, str | int]:
        data = asdict(target)
        mapping: dict[str, str | int] = {}
        for key, value in data.items():
            if isinstance(value, (TargetState, FailureCategory)):
                mapping[key] = value.value
            elif value is None:
                mapping[key] = ""
            else:
                mapping[key] = value
        return mapping

    @staticmethod
    def _target_from_mapping(data: dict[str, str]) -> CrawlTarget:
        return CrawlTarget(
            run_id=data["run_id"],
            target_id=data["target_id"],
            depth=int(data["depth"]),
            parent_id=data.get("parent_id") or None,
            state=TargetState(data["state"]),
            discovered_at=int(data["discovered_at"]),
            updated_at=int(data["updated_at"]),
            attempt_count=int(data.get("attempt_count", "0")),
            worker_id=data.get("worker_id") or None,
            lease_expires_at=(
                int(data["lease_expires_at"]) if data.get("lease_expires_at") else None
            ),
            last_error_category=(
                FailureCategory(data["last_error_category"])
                if data.get("last_error_category")
                else None
            ),
            last_error_message=data.get("last_error_message") or None,
            artifact_path=data.get("artifact_path") or None,
            artifact_checksum=data.get("artifact_checksum") or None,
            final_path=data.get("final_path") or None,
            import_id=data.get("import_id") or None,
            snapshot_at=int(data["snapshot_at"]) if data.get("snapshot_at") else None,
            payload_hash=data.get("payload_hash") or None,
        )

    def create_run(
        self,
        seed_ids: tuple[str, ...],
        max_depth: int,
        *,
        label: str | None = None,
        now: int | None = None,
    ) -> CrawlRun:
        timestamp = unix_milliseconds() if now is None else now
        run = CrawlRun(
            run_id=uuid.uuid4().hex,
            state=RunState.RUNNING,
            seed_ids=seed_ids,
            max_depth=max_depth,
            created_at=timestamp,
            started_at=timestamp,
            updated_at=timestamp,
            label=label,
        )
        with self.client.pipeline(transaction=True) as pipeline:
            pipeline.hset(self._run_key(run.run_id), mapping=self._run_mapping(run))
            pipeline.sadd(self._key("runs"), run.run_id)
            pipeline.execute()
        return run

    def get_run(self, run_id: str) -> CrawlRun | None:
        data = self.client.hgetall(self._run_key(run_id))
        return self._run_from_mapping(data) if data else None

    def list_runs(self) -> list[CrawlRun]:
        runs = [self.get_run(run_id) for run_id in self.client.smembers(self._key("runs"))]
        return sorted(
            (run for run in runs if run is not None), key=lambda run: run.created_at
        )

    def set_run_state(
        self, run_id: str, state: RunState, *, now: int | None = None
    ) -> CrawlRun:
        timestamp = unix_milliseconds() if now is None else now
        run = self.get_run(run_id)
        if run is None:
            raise KeyError(f"crawl run {run_id} was not found")
        run.state = state
        run.updated_at = timestamp
        if state in {RunState.COMPLETED, RunState.CANCELLED, RunState.FAILED}:
            run.finished_at = timestamp
        self.client.hset(self._run_key(run_id), mapping=self._run_mapping(run))
        if state is RunState.CANCELLED:
            for target in self.list_targets(run_id):
                if target.state in {
                    TargetState.DISCOVERED,
                    TargetState.QUEUED,
                    TargetState.RETRY_WAIT,
                }:
                    target.state = TargetState.CANCELLED
                    target.updated_at = timestamp
                    member = _job_member(run_id, target.target_id)
                    with self.client.pipeline(transaction=True) as pipeline:
                        pipeline.hset(
                            self._target_key(run_id, target.target_id),
                            mapping=self._target_mapping(target),
                        )
                        pipeline.zrem(self._key("jobs:ready"), member)
                        pipeline.zrem(self._key("jobs:retry"), member)
                        pipeline.execute()
        return run

    def enqueue_target(
        self,
        run_id: str,
        target_id: str,
        depth: int,
        parent_id: str | None,
        *,
        now: int | None = None,
    ) -> bool:
        timestamp = unix_milliseconds() if now is None else now
        run = self.get_run(run_id)
        if run is None:
            raise KeyError(f"crawl run {run_id} was not found")
        if run.state not in {RunState.RUNNING, RunState.PAUSED}:
            return False
        target_key = self._target_key(run_id, target_id)
        while True:
            with self.client.pipeline() as pipeline:
                try:
                    pipeline.watch(target_key)
                    existing_data = pipeline.hgetall(target_key)
                    if existing_data:
                        existing = self._target_from_mapping(existing_data)
                        if depth < existing.depth:
                            pipeline.multi()
                            pipeline.hset(
                                target_key,
                                mapping={
                                    "depth": depth,
                                    "parent_id": parent_id or "",
                                    "updated_at": timestamp,
                                },
                            )
                            pipeline.execute()
                        return False
                    target = CrawlTarget(
                        run_id=run_id,
                        target_id=target_id,
                        depth=depth,
                        parent_id=parent_id,
                        state=TargetState.QUEUED,
                        discovered_at=timestamp,
                        updated_at=timestamp,
                    )
                    sequence = int(self.client.incr(self._key("sequence")))
                    pipeline.multi()
                    pipeline.hset(target_key, mapping=self._target_mapping(target))
                    pipeline.sadd(self._target_set_key(run_id), target_id)
                    pipeline.zadd(
                        self._key("jobs:ready"),
                        {_job_member(run_id, target_id): sequence},
                    )
                    pipeline.execute()
                    return True
                except Exception as error:
                    if error.__class__.__name__ == "WatchError":
                        continue
                    raise

    def get_target(self, run_id: str, target_id: str) -> CrawlTarget | None:
        data = self.client.hgetall(self._target_key(run_id, target_id))
        return self._target_from_mapping(data) if data else None

    def list_targets(self, run_id: str) -> list[CrawlTarget]:
        targets = [
            self.get_target(run_id, target_id)
            for target_id in self.client.smembers(self._target_set_key(run_id))
        ]
        return sorted(
            (target for target in targets if target is not None),
            key=lambda target: (target.depth, target.discovered_at, target.target_id),
        )

    def claim_target(
        self,
        worker_id: str,
        lease_seconds: int,
        *,
        now: int | None = None,
    ) -> JobClaim | None:
        timestamp = unix_milliseconds() if now is None else now
        self.release_due_retries(now=timestamp)
        self.reclaim_expired_leases(now=timestamp)
        for member in self.client.zrange(self._key("jobs:ready"), 0, 255):
            run_id, target_id = _split_job_member(member)
            run_key = self._run_key(run_id)
            target_key = self._target_key(run_id, target_id)
            with self.client.pipeline() as pipeline:
                try:
                    pipeline.watch(run_key, target_key, self._key("jobs:ready"))
                    run_data = pipeline.hgetall(run_key)
                    target_data = pipeline.hgetall(target_key)
                    if not run_data or not target_data:
                        pipeline.multi()
                        pipeline.zrem(self._key("jobs:ready"), member)
                        pipeline.execute()
                        continue
                    run = self._run_from_mapping(run_data)
                    target = self._target_from_mapping(target_data)
                    if run.state is not RunState.RUNNING:
                        continue
                    active_depths = [
                        candidate.depth
                        for candidate in self.list_targets(run_id)
                        if candidate.state
                        in {
                            TargetState.DISCOVERED,
                            TargetState.QUEUED,
                            TargetState.COLLECTING,
                            TargetState.STAGED,
                            TargetState.IMPORTING,
                            TargetState.RETRY_WAIT,
                        }
                    ]
                    if active_depths and target.depth != min(active_depths):
                        continue
                    if target.state is not TargetState.QUEUED:
                        pipeline.multi()
                        pipeline.zrem(self._key("jobs:ready"), member)
                        pipeline.execute()
                        continue
                    target.state = TargetState.COLLECTING
                    target.attempt_count += 1
                    target.worker_id = worker_id
                    target.lease_expires_at = timestamp + lease_seconds * 1_000
                    target.updated_at = timestamp
                    pipeline.multi()
                    pipeline.zrem(self._key("jobs:ready"), member)
                    pipeline.zadd(
                        self._key("jobs:processing"),
                        {member: target.lease_expires_at},
                    )
                    pipeline.hset(target_key, mapping=self._target_mapping(target))
                    pipeline.execute()
                    return JobClaim(
                        run_id=run_id,
                        target_id=target_id,
                        depth=target.depth,
                        parent_id=target.parent_id,
                        attempt=target.attempt_count,
                        worker_id=worker_id,
                        lease_expires_at=target.lease_expires_at,
                    )
                except Exception as error:
                    if error.__class__.__name__ == "WatchError":
                        continue
                    raise
        return None

    def renew_lease(
        self, claim: JobClaim, lease_seconds: int, *, now: int | None = None
    ) -> bool:
        timestamp = unix_milliseconds() if now is None else now
        target = self.get_target(claim.run_id, claim.target_id)
        if (
            target is None
            or target.state is not TargetState.COLLECTING
            or target.worker_id != claim.worker_id
        ):
            return False
        target.lease_expires_at = timestamp + lease_seconds * 1_000
        target.updated_at = timestamp
        member = _job_member(claim.run_id, claim.target_id)
        with self.client.pipeline(transaction=True) as pipeline:
            pipeline.hset(
                self._target_key(claim.run_id, claim.target_id),
                mapping=self._target_mapping(target),
            )
            pipeline.zadd(self._key("jobs:processing"), {member: target.lease_expires_at})
            pipeline.execute()
        claim.lease_expires_at = target.lease_expires_at
        return True

    def stage_target(
        self,
        claim: JobClaim,
        artifact_path: str,
        artifact_checksum: str,
        *,
        now: int | None = None,
    ) -> bool:
        timestamp = unix_milliseconds() if now is None else now
        target = self.get_target(claim.run_id, claim.target_id)
        if (
            target is None
            or target.state is not TargetState.COLLECTING
            or target.worker_id != claim.worker_id
        ):
            return False
        target.state = TargetState.STAGED
        target.artifact_path = artifact_path
        target.artifact_checksum = artifact_checksum
        target.worker_id = None
        target.lease_expires_at = None
        target.updated_at = timestamp
        member = _job_member(claim.run_id, claim.target_id)
        sequence = int(self.client.incr(self._key("sequence")))
        with self.client.pipeline(transaction=True) as pipeline:
            pipeline.hset(
                self._target_key(claim.run_id, claim.target_id),
                mapping=self._target_mapping(target),
            )
            pipeline.zrem(self._key("jobs:processing"), member)
            pipeline.zadd(self._key("imports:ready"), {member: sequence})
            pipeline.execute()
        return True

    def fail_target(
        self,
        claim: JobClaim,
        category: FailureCategory,
        message: str,
        *,
        retry_at: int | None = None,
        now: int | None = None,
    ) -> bool:
        timestamp = unix_milliseconds() if now is None else now
        target = self.get_target(claim.run_id, claim.target_id)
        if (
            target is None
            or target.state is not TargetState.COLLECTING
            or target.worker_id != claim.worker_id
        ):
            return False
        target.state = (
            TargetState.RETRY_WAIT
            if retry_at is not None
            else (
                TargetState.CANCELLED
                if category is FailureCategory.CANCELLED
                else TargetState.FAILED
            )
        )
        target.last_error_category = category
        target.last_error_message = message
        target.worker_id = None
        target.lease_expires_at = None
        target.updated_at = timestamp
        member = _job_member(claim.run_id, claim.target_id)
        with self.client.pipeline(transaction=True) as pipeline:
            pipeline.hset(
                self._target_key(claim.run_id, claim.target_id),
                mapping=self._target_mapping(target),
            )
            pipeline.zrem(self._key("jobs:processing"), member)
            if retry_at is not None:
                pipeline.zadd(self._key("jobs:retry"), {member: retry_at})
            pipeline.execute()
        return True

    def release_due_retries(self, *, now: int | None = None) -> int:
        timestamp = unix_milliseconds() if now is None else now
        released = 0
        members = self.client.zrangebyscore(self._key("jobs:retry"), 0, timestamp)
        for member in members:
            run_id, target_id = _split_job_member(member)
            target = self.get_target(run_id, target_id)
            run = self.get_run(run_id)
            if (
                target is None
                or run is None
                or target.state is not TargetState.RETRY_WAIT
                or run.state not in {RunState.RUNNING, RunState.PAUSED}
            ):
                self.client.zrem(self._key("jobs:retry"), member)
                continue
            target.state = TargetState.QUEUED
            target.updated_at = timestamp
            sequence = int(self.client.incr(self._key("sequence")))
            with self.client.pipeline(transaction=True) as pipeline:
                pipeline.hset(
                    self._target_key(run_id, target_id),
                    mapping=self._target_mapping(target),
                )
                pipeline.zrem(self._key("jobs:retry"), member)
                pipeline.zadd(self._key("jobs:ready"), {member: sequence})
                pipeline.execute()
            released += 1
        return released

    def reclaim_expired_leases(self, *, now: int | None = None) -> int:
        timestamp = unix_milliseconds() if now is None else now
        reclaimed = 0
        members = self.client.zrangebyscore(self._key("jobs:processing"), 0, timestamp)
        for member in members:
            run_id, target_id = _split_job_member(member)
            target = self.get_target(run_id, target_id)
            if (
                target is None
                or target.state is not TargetState.COLLECTING
                or target.lease_expires_at is None
                or target.lease_expires_at > timestamp
            ):
                self.client.zrem(self._key("jobs:processing"), member)
                continue
            target.state = TargetState.QUEUED
            target.worker_id = None
            target.lease_expires_at = None
            target.updated_at = timestamp
            sequence = int(self.client.incr(self._key("sequence")))
            with self.client.pipeline(transaction=True) as pipeline:
                pipeline.hset(
                    self._target_key(run_id, target_id),
                    mapping=self._target_mapping(target),
                )
                pipeline.zrem(self._key("jobs:processing"), member)
                pipeline.zadd(self._key("jobs:ready"), {member: sequence})
                pipeline.execute()
            reclaimed += 1
        return reclaimed

    def counts(self, run_id: str) -> dict[str, int]:
        counts = Counter(target.state.value for target in self.list_targets(run_id))
        return dict(sorted(counts.items()))

    def retry_target(
        self, run_id: str, target_id: str, *, now: int | None = None
    ) -> CrawlTarget:
        timestamp = unix_milliseconds() if now is None else now
        run = self.get_run(run_id)
        target = self.get_target(run_id, target_id)
        if run is None or target is None:
            raise KeyError("crawl target was not found")
        if run.state not in {RunState.RUNNING, RunState.PAUSED}:
            raise ValueError("crawl run must be running or paused before retry")
        if target.state not in {
            TargetState.FAILED,
            TargetState.SKIPPED,
            TargetState.CANCELLED,
        }:
            raise ValueError("only failed, skipped, or cancelled targets can be retried")
        target.last_error_category = None
        target.last_error_message = None
        target.updated_at = timestamp
        member = _job_member(run_id, target_id)
        sequence = int(self.client.incr(self._key("sequence")))
        with self.client.pipeline(transaction=True) as pipeline:
            if target.artifact_path and target.artifact_checksum:
                target.state = TargetState.STAGED
                pipeline.zadd(self._key("imports:ready"), {member: sequence})
            else:
                target.state = TargetState.QUEUED
                pipeline.zadd(self._key("jobs:ready"), {member: sequence})
            pipeline.hset(
                self._target_key(run_id, target_id),
                mapping=self._target_mapping(target),
            )
            pipeline.execute()
        return target

    def heartbeat_worker(self, status: WorkerStatus) -> None:
        mapping: dict[str, str | int] = {
            "worker_id": status.worker_id,
            "bot_pk": status.bot_pk,
            "state": status.state,
            "heartbeat_at": status.heartbeat_at,
            "current_run_id": status.current_run_id or "",
            "current_target_id": status.current_target_id or "",
            "proxy_alias": status.proxy_alias or "",
            "metadata": json.dumps(status.metadata, sort_keys=True),
        }
        with self.client.pipeline(transaction=True) as pipeline:
            pipeline.sadd(self._key("workers"), status.worker_id)
            pipeline.hset(self._key(f"worker:{status.worker_id}"), mapping=mapping)
            pipeline.execute()

    def list_workers(self) -> list[WorkerStatus]:
        workers: list[WorkerStatus] = []
        for worker_id in self.client.smembers(self._key("workers")):
            data = self.client.hgetall(self._key(f"worker:{worker_id}"))
            if not data:
                continue
            workers.append(
                WorkerStatus(
                    worker_id=data["worker_id"],
                    bot_pk=data["bot_pk"],
                    state=data["state"],
                    heartbeat_at=int(data["heartbeat_at"]),
                    current_run_id=data.get("current_run_id") or None,
                    current_target_id=data.get("current_target_id") or None,
                    proxy_alias=data.get("proxy_alias") or None,
                    metadata=json.loads(data.get("metadata") or "{}"),
                )
            )
        return sorted(workers, key=lambda worker: worker.worker_id)

    def append_event(self, event: dict[str, object], *, max_events: int = 1_000) -> None:
        if max_events < 1:
            raise ValueError("max_events must be positive")
        encoded = json.dumps(event, sort_keys=True, separators=(",", ":"))
        with self.client.pipeline(transaction=True) as pipeline:
            pipeline.lpush(self._key("events"), encoded)
            pipeline.ltrim(self._key("events"), 0, max_events - 1)
            pipeline.execute()

    def recent_events(self, *, limit: int = 50) -> list[dict[str, object]]:
        if limit < 1 or limit > 1_000:
            raise ValueError("event limit must be between 1 and 1000")
        events: list[dict[str, object]] = []
        for encoded in self.client.lrange(self._key("events"), 0, limit - 1):
            value = json.loads(encoded)
            if isinstance(value, dict):
                events.append(value)
        return events

    def queue_metrics(self) -> dict[str, int | str | None]:
        lock_key = self._key("locks:importer")
        raw_clock = self.client.get(self._key("clock:last_snapshot_at"))
        return {
            "collectionReady": int(self.client.zcard(self._key("jobs:ready"))),
            "collectionRetry": int(self.client.zcard(self._key("jobs:retry"))),
            "importReady": int(self.client.zcard(self._key("imports:ready"))),
            "importRetry": int(self.client.zcard(self._key("imports:retry"))),
            "workers": int(self.client.scard(self._key("workers"))),
            "importerOwner": self.client.get(lock_key),
            "lastSnapshotAt": int(raw_clock) if raw_clock is not None else None,
        }

    def acquire_bot_session(
        self,
        bot_pk: str,
        worker_id: str,
        lease_seconds: int,
        *,
        now: int | None = None,
    ) -> bool:
        del now
        lock_key = self._key(f"locks:bot:{bot_pk}")
        if self.client.set(lock_key, worker_id, nx=True, ex=lease_seconds):
            return True
        if self.client.get(lock_key) == worker_id:
            return bool(self.client.expire(lock_key, lease_seconds))
        return False

    def renew_bot_session(
        self,
        bot_pk: str,
        worker_id: str,
        lease_seconds: int,
        *,
        now: int | None = None,
    ) -> bool:
        del now
        lock_key = self._key(f"locks:bot:{bot_pk}")
        while True:
            with self.client.pipeline() as pipeline:
                try:
                    pipeline.watch(lock_key)
                    if pipeline.get(lock_key) != worker_id:
                        return False
                    pipeline.multi()
                    pipeline.expire(lock_key, lease_seconds)
                    return bool(pipeline.execute()[0])
                except Exception as error:
                    if error.__class__.__name__ == "WatchError":
                        continue
                    raise

    def release_bot_session(self, bot_pk: str, worker_id: str) -> bool:
        lock_key = self._key(f"locks:bot:{bot_pk}")
        while True:
            with self.client.pipeline() as pipeline:
                try:
                    pipeline.watch(lock_key)
                    if pipeline.get(lock_key) != worker_id:
                        return False
                    pipeline.multi()
                    pipeline.delete(lock_key)
                    return bool(pipeline.execute()[0])
                except Exception as error:
                    if error.__class__.__name__ == "WatchError":
                        continue
                    raise

    def acquire_importer(
        self, coordinator_id: str, lease_seconds: int, *, now: int | None = None
    ) -> bool:
        del now
        lock_key = self._key("locks:importer")
        if self.client.set(lock_key, coordinator_id, nx=True, ex=lease_seconds):
            return True
        if self.client.get(lock_key) == coordinator_id:
            return bool(self.client.expire(lock_key, lease_seconds))
        return False

    def renew_importer(
        self, coordinator_id: str, lease_seconds: int, *, now: int | None = None
    ) -> bool:
        del now
        lock_key = self._key("locks:importer")
        while True:
            with self.client.pipeline() as pipeline:
                try:
                    pipeline.watch(lock_key)
                    if pipeline.get(lock_key) != coordinator_id:
                        return False
                    pipeline.multi()
                    pipeline.expire(lock_key, lease_seconds)
                    return bool(pipeline.execute()[0])
                except Exception as error:
                    if error.__class__.__name__ == "WatchError":
                        continue
                    raise

    def release_importer(self, coordinator_id: str) -> bool:
        lock_key = self._key("locks:importer")
        while True:
            with self.client.pipeline() as pipeline:
                try:
                    pipeline.watch(lock_key)
                    if pipeline.get(lock_key) != coordinator_id:
                        return False
                    pipeline.multi()
                    pipeline.delete(lock_key)
                    return bool(pipeline.execute()[0])
                except Exception as error:
                    if error.__class__.__name__ == "WatchError":
                        continue
                    raise

    def sync_snapshot_clock(self, watermark: int | None) -> int:
        clock_key = self._key("clock:last_snapshot_at")
        while True:
            with self.client.pipeline() as pipeline:
                try:
                    pipeline.watch(clock_key)
                    raw_current = pipeline.get(clock_key)
                    current = int(raw_current) if raw_current is not None else -1
                    updated = max(current, watermark) if watermark is not None else current
                    if updated != current:
                        pipeline.multi()
                        pipeline.set(clock_key, updated)
                        pipeline.execute()
                    return updated
                except Exception as error:
                    if error.__class__.__name__ == "WatchError":
                        continue
                    raise

    def _reclaim_expired_imports(self, timestamp: int) -> None:
        processing_key = self._key("imports:processing")
        for member in self.client.zrangebyscore(processing_key, 0, timestamp):
            run_id, target_id = _split_job_member(member)
            target = self.get_target(run_id, target_id)
            if (
                target is not None
                and target.state is TargetState.IMPORTING
                and target.lease_expires_at is not None
                and target.lease_expires_at <= timestamp
            ):
                target.state = TargetState.STAGED
                target.worker_id = None
                target.lease_expires_at = None
                target.updated_at = timestamp
                with self.client.pipeline(transaction=True) as pipeline:
                    pipeline.hset(
                        self._target_key(run_id, target_id),
                        mapping=self._target_mapping(target),
                    )
                    pipeline.zrem(processing_key, member)
                    pipeline.zadd(self._key("imports:retry"), {member: timestamp})
                    pipeline.execute()
            else:
                self.client.zrem(processing_key, member)

    def claim_import(
        self, coordinator_id: str, lease_seconds: int, *, now: int | None = None
    ) -> ImportClaim | None:
        timestamp = unix_milliseconds() if now is None else now
        if self.client.get(self._key("locks:importer")) != coordinator_id:
            return None
        self._reclaim_expired_imports(timestamp)

        retry_items = self.client.zrange(
            self._key("imports:retry"), 0, 0, withscores=True
        )
        source_key = self._key("imports:ready")
        member: str | None = None
        if retry_items:
            retry_member, retry_at = retry_items[0]
            if int(retry_at) > timestamp:
                return None
            member = retry_member
            source_key = self._key("imports:retry")
        else:
            ready = self.client.zrange(source_key, 0, 0)
            if ready:
                member = ready[0]
        if member is None:
            return None

        run_id, target_id = _split_job_member(member)
        run = self.get_run(run_id)
        target = self.get_target(run_id, target_id)
        if (
            run is None
            or target is None
            or run.state is not RunState.RUNNING
            or target.state is not TargetState.STAGED
            or target.artifact_path is None
            or target.artifact_checksum is None
        ):
            if run is None or target is None or target.state is not TargetState.STAGED:
                self.client.zrem(source_key, member)
            return None
        target.state = TargetState.IMPORTING
        target.worker_id = coordinator_id
        target.lease_expires_at = timestamp + lease_seconds * 1_000
        target.updated_at = timestamp
        with self.client.pipeline(transaction=True) as pipeline:
            pipeline.hset(
                self._target_key(run_id, target_id),
                mapping=self._target_mapping(target),
            )
            pipeline.zrem(source_key, member)
            pipeline.zadd(
                self._key("imports:processing"),
                {member: target.lease_expires_at},
            )
            pipeline.execute()
        return ImportClaim(
            run_id=run_id,
            target_id=target_id,
            depth=target.depth,
            coordinator_id=coordinator_id,
            lease_expires_at=target.lease_expires_at,
            artifact_path=target.artifact_path,
            artifact_checksum=target.artifact_checksum,
            import_id=target.import_id,
            snapshot_at=target.snapshot_at,
        )

    def reserve_snapshot_identity(
        self, claim: ImportClaim, *, now: int | None = None
    ) -> tuple[str, int]:
        timestamp = unix_milliseconds() if now is None else now
        target_key = self._target_key(claim.run_id, claim.target_id)
        clock_key = self._key("clock:last_snapshot_at")
        while True:
            with self.client.pipeline() as pipeline:
                try:
                    pipeline.watch(target_key, clock_key)
                    data = pipeline.hgetall(target_key)
                    target = self._target_from_mapping(data)
                    if (
                        target.state is not TargetState.IMPORTING
                        or target.worker_id != claim.coordinator_id
                    ):
                        raise RuntimeError("import coordinator lost its target lease")
                    if target.snapshot_at is not None and target.import_id is not None:
                        claim.snapshot_at = target.snapshot_at
                        claim.import_id = target.import_id
                        return target.import_id, target.snapshot_at
                    raw_clock = pipeline.get(clock_key)
                    current = int(raw_clock) if raw_clock is not None else -1
                    snapshot_at = max(timestamp, current + 1)
                    import_id = f"instagram-{target.target_id}-{snapshot_at}"
                    pipeline.multi()
                    pipeline.set(clock_key, snapshot_at)
                    pipeline.hset(
                        target_key,
                        mapping={
                            "snapshot_at": snapshot_at,
                            "import_id": import_id,
                            "updated_at": timestamp,
                        },
                    )
                    pipeline.execute()
                    claim.snapshot_at = snapshot_at
                    claim.import_id = import_id
                    return import_id, snapshot_at
                except Exception as error:
                    if error.__class__.__name__ == "WatchError":
                        continue
                    raise

    def record_final_artifact(self, claim: ImportClaim, final_path: str) -> bool:
        target = self.get_target(claim.run_id, claim.target_id)
        if (
            target is None
            or target.state is not TargetState.IMPORTING
            or target.worker_id != claim.coordinator_id
        ):
            return False
        self.client.hset(
            self._target_key(claim.run_id, claim.target_id), "final_path", final_path
        )
        return True

    def complete_import(
        self,
        claim: ImportClaim,
        payload_hash: str,
        *,
        now: int | None = None,
    ) -> bool:
        timestamp = unix_milliseconds() if now is None else now
        target = self.get_target(claim.run_id, claim.target_id)
        if (
            target is None
            or target.state is not TargetState.IMPORTING
            or target.worker_id != claim.coordinator_id
        ):
            return False
        target.state = TargetState.IMPORTED
        target.payload_hash = payload_hash
        target.worker_id = None
        target.lease_expires_at = None
        target.updated_at = timestamp
        member = _job_member(claim.run_id, claim.target_id)
        with self.client.pipeline(transaction=True) as pipeline:
            pipeline.hset(
                self._target_key(claim.run_id, claim.target_id),
                mapping=self._target_mapping(target),
            )
            pipeline.zrem(self._key("imports:processing"), member)
            pipeline.execute()
        return True

    def fail_import(
        self,
        claim: ImportClaim,
        category: FailureCategory,
        message: str,
        *,
        retry_at: int | None = None,
        now: int | None = None,
    ) -> bool:
        timestamp = unix_milliseconds() if now is None else now
        target = self.get_target(claim.run_id, claim.target_id)
        if (
            target is None
            or target.state is not TargetState.IMPORTING
            or target.worker_id != claim.coordinator_id
        ):
            return False
        target.state = TargetState.STAGED if retry_at is not None else TargetState.FAILED
        target.last_error_category = category
        target.last_error_message = message
        target.worker_id = None
        target.lease_expires_at = None
        target.updated_at = timestamp
        member = _job_member(claim.run_id, claim.target_id)
        with self.client.pipeline(transaction=True) as pipeline:
            pipeline.hset(
                self._target_key(claim.run_id, claim.target_id),
                mapping=self._target_mapping(target),
            )
            pipeline.zrem(self._key("imports:processing"), member)
            if retry_at is not None:
                pipeline.zadd(self._key("imports:retry"), {member: retry_at})
            pipeline.execute()
        return True
