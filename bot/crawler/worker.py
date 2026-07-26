"""Leased crawler worker that collects and atomically stages complete bundles."""

from __future__ import annotations

import json
import random
import threading
import time
from collections.abc import Callable

from bot.scraper.client import CollectionCancelled, InstagramCollector

from .errors import classify_failure
from .models import FailureCategory, JobClaim, RunState, WorkerStatus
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
        request_delay_seconds: float = 1,
        request_jitter_fraction: float = 0.25,
        rate_limit_cooldown_seconds: int = 900,
        proxy_alias: str | None = None,
        proxy_failure: Callable[[str, int], None] | None = None,
        clock: Callable[[], int] = unix_milliseconds,
        sleep: Callable[[float], None] = time.sleep,
        random_value: Callable[[], float] = random.random,
        logger: Callable[[dict[str, object]], None] | None = None,
    ) -> None:
        if lease_seconds < 1 or max_attempts < 1:
            raise ValueError("lease_seconds and max_attempts must be positive")
        if request_delay_seconds < 0 or not 0 <= request_jitter_fraction <= 1:
            raise ValueError("worker delay/jitter configuration is invalid")
        self.store = store
        self.staging = staging
        self.collector_factory = collector_factory
        self.worker_id = worker_id
        self.bot_pk = bot_pk
        self.lease_seconds = lease_seconds
        self.max_attempts = max_attempts
        self.retry_base_seconds = retry_base_seconds
        self.request_delay_seconds = request_delay_seconds
        self.request_jitter_fraction = request_jitter_fraction
        self.rate_limit_cooldown_seconds = rate_limit_cooldown_seconds
        self.proxy_alias = proxy_alias
        self.proxy_failure = proxy_failure
        self.clock = clock
        self.sleep = sleep
        self.random_value = random_value
        self.logger = logger or self._default_logger
        self.disabled = False
        self.cooldown_until = 0
        self._owns_bot_session = False

    @staticmethod
    def _default_logger(event: dict[str, object]) -> None:
        print(json.dumps(event, sort_keys=True, separators=(",", ":")))

    def _emit(self, event: dict[str, object]) -> None:
        complete = {"at": self.clock(), **event}
        self.logger(complete)
        try:
            self.store.append_event(complete)
        except Exception:
            # Event history is diagnostic and must not corrupt a durable state
            # transition that already succeeded.
            pass

    def _record_failure(
        self, claim: JobClaim, error: Exception, started_at: int
    ) -> None:
        decision = classify_failure(error)
        retry_at = None
        if decision.retryable and claim.attempt < self.max_attempts:
            delay_seconds = self.retry_base_seconds * (2 ** (claim.attempt - 1))
            if decision.category is FailureCategory.RATE_LIMITED:
                delay_seconds = max(
                    delay_seconds, float(self.rate_limit_cooldown_seconds)
                )
                self.cooldown_until = self.clock() + int(delay_seconds * 1_000)
            delay_ms = int(delay_seconds * 1_000)
            retry_at = self.clock() + delay_ms
        if (
            decision.category is FailureCategory.TRANSIENT_NETWORK
            and self.proxy_alias is not None
            and self.proxy_failure is not None
        ):
            self.proxy_failure(
                self.proxy_alias,
                self.clock() + int(self.retry_base_seconds * 1_000),
            )
        self.store.fail_target(
            claim,
            decision.category,
            decision.message,
            retry_at=retry_at,
            now=self.clock(),
        )
        self.disabled = self.disabled or decision.disable_worker
        self._emit(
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

    def _acquire_or_renew_bot_session(self) -> bool:
        now = self.clock()
        if self._owns_bot_session:
            owned = self.store.renew_bot_session(
                self.bot_pk,
                self.worker_id,
                self.lease_seconds,
                now=now,
            )
        else:
            owned = self.store.acquire_bot_session(
                self.bot_pk,
                self.worker_id,
                self.lease_seconds,
                now=now,
            )
        self._owns_bot_session = owned
        return owned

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
        if not self._acquire_or_renew_bot_session():
            raise CollectionCancelled("crawler worker lost its bot session lease")
        self._heartbeat("collecting", claim)

    def run_once(self) -> bool:
        if self.disabled:
            self._heartbeat("disabled")
            return False
        if self.clock() < self.cooldown_until:
            self._heartbeat("cooldown")
            return False
        if not self._acquire_or_renew_bot_session():
            self._heartbeat("blocked")
            return False
        self._heartbeat("idle")
        claim = self.store.claim_target(
            self.worker_id, self.lease_seconds, now=self.clock()
        )
        if claim is None:
            return False

        started_at = self.clock()
        self._heartbeat("collecting", claim)
        self._emit(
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
        except Exception as error:
            self._record_failure(claim, error, started_at)
            return True

        # Coordination errors after the artifact is durable intentionally
        # propagate. The lease remains reclaimable and the next worker reuses
        # the checksum-verified file.
        if not self.store.stage_target(
            claim,
            str(artifact.path),
            artifact.checksum,
            now=self.clock(),
        ):
            self._emit(
                {
                    "event": "crawler.target.lease_lost",
                    "runId": claim.run_id,
                    "targetId": claim.target_id,
                    "workerId": self.worker_id,
                }
            )
            self._heartbeat("idle")
            return True
        self._emit(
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

    def run_forever(
        self,
        stop_event: threading.Event,
        *,
        idle_sleep_seconds: float = 1.0,
    ) -> None:
        self._heartbeat("starting")
        try:
            while not stop_event.is_set() and not self.disabled:
                worked = self.run_once()
                if worked and self.request_delay_seconds > 0:
                    jitter = (
                        (self.random_value() * 2 - 1)
                        * self.request_jitter_fraction
                        * self.request_delay_seconds
                    )
                    stop_event.wait(max(0, self.request_delay_seconds + jitter))
                elif not worked:
                    stop_event.wait(idle_sleep_seconds)
            self._heartbeat("disabled" if self.disabled else "stopped")
        finally:
            self.close()

    def close(self) -> None:
        if self._owns_bot_session:
            self.store.release_bot_session(self.bot_pk, self.worker_id)
            self._owns_bot_session = False
