"""Singleton coordinator for monotonic snapshot finalization and import."""

from __future__ import annotations

import json
import threading
import time
from collections.abc import Callable
from pathlib import Path

from bot.scraper.convex_upload import UploadError, push_snapshot

from .backend_client import (
    BackendRejected,
    BackendUnavailable,
    GramsleuthBackendClient,
    ImportOrderConflict,
)
from .models import FailureCategory, ImportClaim, RunState
from .redis_store import CrawlerStore, unix_milliseconds
from .scheduler import CrawlScheduler
from .staging import FileStagingStore, StagingError


class ImportCoordinator:
    def __init__(
        self,
        *,
        store: CrawlerStore,
        staging: FileStagingStore,
        backend: GramsleuthBackendClient,
        coordinator_id: str,
        lease_seconds: int = 120,
        retry_base_seconds: float = 30,
        clock: Callable[[], int] = unix_milliseconds,
        logger: Callable[[dict[str, object]], None] | None = None,
    ) -> None:
        self.store = store
        self.staging = staging
        self.backend = backend
        self.coordinator_id = coordinator_id
        self.lease_seconds = lease_seconds
        self.retry_base_seconds = retry_base_seconds
        self.clock = clock
        self.logger = logger or self._default_logger
        self._initialized = False

    @staticmethod
    def _default_logger(event: dict[str, object]) -> None:
        print(json.dumps(event, sort_keys=True, separators=(",", ":")))

    def _emit(self, event: dict[str, object]) -> None:
        complete = {"at": self.clock(), **event}
        self.logger(complete)
        try:
            self.store.append_event(complete)
        except Exception:
            pass

    def initialize(self) -> bool:
        now = self.clock()
        if not self.store.acquire_importer(
            self.coordinator_id, self.lease_seconds, now=now
        ):
            return False
        try:
            if not self.backend.ready():
                raise BackendUnavailable("backend was not ready")
            watermark = self.backend.get_import_state()
            self.store.sync_snapshot_clock(watermark)
            self._initialized = True
            self._emit(
                {
                    "event": "crawler.importer.ready",
                    "coordinatorId": self.coordinator_id,
                    "backendWatermark": watermark,
                }
            )
            return True
        except Exception:
            self.store.release_importer(self.coordinator_id)
            raise

    def _renew(self) -> None:
        if not self.store.renew_importer(
            self.coordinator_id, self.lease_seconds, now=self.clock()
        ):
            self._initialized = False
            raise RuntimeError("import coordinator lost leadership")

    def _handle_failure(self, claim: ImportClaim, error: Exception) -> None:
        now = self.clock()
        if isinstance(error, ImportOrderConflict):
            category = FailureCategory.IMPORT_ORDER_CONFLICT
            retry_at = None
            self.store.set_run_state(claim.run_id, state=RunState.PAUSED, now=now)
        elif isinstance(error, (BackendUnavailable, UploadError)):
            category = FailureCategory.BACKEND_UNAVAILABLE
            retry_at = now + int(self.retry_base_seconds * 1_000)
        elif isinstance(error, BackendRejected):
            category = FailureCategory.BACKEND_REJECTED
            retry_at = None
        elif isinstance(error, StagingError):
            category = FailureCategory.STAGING_ERROR
            retry_at = None
        else:
            category = FailureCategory.INTERNAL
            retry_at = None
        message = str(error)[:300] or error.__class__.__name__
        self.store.fail_import(
            claim,
            category,
            message,
            retry_at=retry_at,
            now=now,
        )
        self._emit(
            {
                "event": "crawler.import.failed",
                "runId": claim.run_id,
                "targetId": claim.target_id,
                "coordinatorId": self.coordinator_id,
                "category": category.value,
                "retryAt": retry_at,
                "requestId": getattr(error, "request_id", None),
            }
        )

    def run_once(self) -> bool:
        if not self._initialized and not self.initialize():
            return False
        self._renew()
        claim = self.store.claim_import(
            self.coordinator_id, self.lease_seconds, now=self.clock()
        )
        if claim is None:
            return False
        started_at = self.clock()
        try:
            staged = self.staging.load(
                Path(claim.artifact_path),
                expected_checksum=claim.artifact_checksum,
            )
            import_id, snapshot_at = self.store.reserve_snapshot_identity(
                claim, now=self.clock()
            )
            final = self.staging.finalize(
                staged,
                run_id=claim.run_id,
                target_id=claim.target_id,
                import_id=import_id,
                snapshot_at=snapshot_at,
            )
            if not self.store.record_final_artifact(claim, str(final.path)):
                raise RuntimeError("import coordinator lost its target lease")
            self._renew()
            result = self.backend.import_snapshot(final.snapshot)
            if result.import_id != import_id:
                raise BackendUnavailable("backend returned a different import ID")

            push_snapshot(final.snapshot, renew=self._renew)
            scheduler = CrawlScheduler(self.store)
            scheduler.discover_from_bundle(
                claim.run_id,
                claim.target_id,
                claim.depth,
                staged.bundle,
                now=self.clock(),
            )
            if not self.store.complete_import(
                claim, result.payload_hash, now=self.clock()
            ):
                raise RuntimeError("import coordinator lost its target lease")
            scheduler.finish_if_idle(claim.run_id, now=self.clock())
            self._emit(
                {
                    "event": "crawler.import.succeeded",
                    "runId": claim.run_id,
                    "targetId": claim.target_id,
                    "coordinatorId": self.coordinator_id,
                    "status": result.status,
                    "snapshotAt": snapshot_at,
                    "requestId": result.request_id,
                    "durationMs": self.clock() - started_at,
                }
            )
            return True
        except Exception as error:
            self._handle_failure(claim, error)
            return True

    def close(self) -> None:
        self.store.release_importer(self.coordinator_id)
        self._initialized = False

    def run_forever(
        self,
        stop_event: threading.Event,
        *,
        idle_sleep_seconds: float = 1,
    ) -> None:
        try:
            while not stop_event.is_set():
                worked = self.run_once()
                if not worked:
                    stop_event.wait(idle_sleep_seconds)
        finally:
            self.close()
