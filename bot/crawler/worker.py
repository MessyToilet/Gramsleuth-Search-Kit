"""Leased crawler worker that collects and atomically stages complete bundles."""

from __future__ import annotations

import json
import threading
import time
from collections.abc import Callable

from bot.scraper.client import CollectionCancelled, InstagramCollector

from .errors import classify_failure
from .models import JobClaim, RunState, WorkerStatus
from .redis_store import CrawlerStore, unix_milliseconds
from .staging import FileStagingStore


class CrawlerWorker:
    def __init__(
        self,
        *,
        store: CrawlerStore,
        staging: FileStagingStore,
        collector_factory: Callable[[JobClaim], InstagramCollector],
        worker_id: str,
        bot_pk: str,
        lease_seconds: int = 120,
        max_attempts: int = 5,
        retry_base_seconds: float = 30,
        proxy_alias: str | None = None,
        clock: Callable[[], int] = unix_milliseconds,
        sleep: Callable[[float], None] = time.sleep,
        logger: Callable[[dict[str, object]], None] | None = None,
    ) -> None:
        self.store = store
        self.staging = staging
        self.collector_factory = collector_factory
        self.worker_id = worker_id
        self.bot_pk = bot_pk
        self.lease_seconds = lease_seconds
        self.max_attempts = max_attempts
        self.retry_base_seconds = retry_base_seconds
        self.proxy_alias = proxy_alias
        self.clock = clock
        self.sleep = sleep
        self.logger = logger or self._default_logger
        self.disabled = False

    @staticmethod
    def _default_logger(event: dict[str, object]) -> None:
        print(json.dumps(event, sort_keys=True, separators=(",", ":")))

    def _heartbeat(
        self,
        state: str,
        claim: JobClaim | None = None,
    ) -> None:
        self.store.heartbeat_worker(
            WorkerStatus(
                worker_id=self.worker_id,
                bot_pk=self.bot_pk,
                state=state,
                heartbeat_at=self.clock(),
                current_run_id=claim.run_id if claim else None,
                current_target_id=claim.target_id if claim else None,
                proxy_alias=self.proxy_alias,
            )
        )

    def cancellation_requested(self, claim: JobClaim) -> bool:
        run = self.store.get_run(claim.run_id)
        return run is None or run.state in {
            RunState.CANCELLING,
            RunState.CANCELLED,
            RunState.FAILED,
        }

    def progress(self, claim: JobClaim) -> None:
        if self.cancellation_requested(claim):
            raise CollectionCancelled("crawl run was cancelled")
        if not self.store.renew_lease(
            claim, self.lease_seconds, now=self.clock()
        ):
            raise CollectionCancelled("crawler worker lost its target lease")
        self._heartbeat("collecting", claim)

    def run_once(self) -> bool:
        if self.disabled:
            self._heartbeat("disabled")
            return False
        self._heartbeat("idle")
        claim = self.store.claim_target(
            self.worker_id, self.lease_seconds, now=self.clock()
        )
        if claim is None:
            return False

        started_at = self.clock()
        self._heartbeat("collecting", claim)
        self.logger(
            {
                "event": "crawler.target.started",
                "runId": claim.run_id,
                "targetId": claim.target_id,
                "depth": claim.depth,
                "workerId": self.worker_id,
                "attempt": claim.attempt,
            }
        )
        try:
            existing = self.staging.find(claim.run_id, claim.target_id)
            if existing is None:
                collector = self.collector_factory(claim)
                bundle = collector.collect(claim.target_id)
                if self.cancellation_requested(claim):
                    raise CollectionCancelled("crawl run was cancelled")
                artifact = self.staging.stage(
                    claim, bundle, collected_at=self.clock()
                )
            else:
                artifact = existing

            if not self.store.stage_target(
                claim,
                str(artifact.path),
                artifact.checksum,
                now=self.clock(),
            ):
                raise CollectionCancelled("crawler worker lost its target lease")
            self.logger(
                {
                    "event": "crawler.target.staged",
                    "runId": claim.run_id,
                    "targetId": claim.target_id,
                    "depth": claim.depth,
                    "workerId": self.worker_id,
                    "attempt": claim.attempt,
                    "durationMs": self.clock() - started_at,
                }
            )
            self._heartbeat("idle")
            return True
        except Exception as error:
            decision = classify_failure(error)
            retry_at = None
            if decision.retryable and claim.attempt < self.max_attempts:
                delay_ms = int(
                    self.retry_base_seconds * (2 ** (claim.attempt - 1)) * 1_000
                )
                retry_at = self.clock() + delay_ms
            self.store.fail_target(
                claim,
                decision.category,
                decision.message,
                retry_at=retry_at,
                now=self.clock(),
            )
            self.disabled = self.disabled or decision.disable_worker
            self.logger(
                {
                    "event": "crawler.target.failed",
                    "runId": claim.run_id,
                    "targetId": claim.target_id,
                    "depth": claim.depth,
                    "workerId": self.worker_id,
                    "attempt": claim.attempt,
                    "category": decision.category.value,
                    "retryAt": retry_at,
                    "durationMs": self.clock() - started_at,
                }
            )
            self._heartbeat("disabled" if self.disabled else "idle")
            return True

    def run_forever(
        self,
        stop_event: threading.Event,
        *,
        idle_sleep_seconds: float = 1.0,
    ) -> None:
        self._heartbeat("starting")
        while not stop_event.is_set() and not self.disabled:
            worked = self.run_once()
            if not worked:
                stop_event.wait(idle_sleep_seconds)
        self._heartbeat("disabled" if self.disabled else "stopped")
