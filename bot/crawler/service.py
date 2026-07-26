"""Application service shared by CLI command-and-control and future admin APIs."""

from __future__ import annotations

from dataclasses import asdict
from pathlib import Path
from typing import Any, Iterable

from .models import CrawlRun, CrawlTarget, RunState, TargetState, WorkerStatus
from .redis_store import CrawlerStore
from .scheduler import CrawlScheduler, parse_seed_file


def _serialize(value: Any) -> Any:
    if hasattr(value, "value"):
        return value.value
    if isinstance(value, tuple):
        return list(value)
    if isinstance(value, dict):
        return {key: _serialize(item) for key, item in value.items()}
    return value


def serialize_record(record: CrawlRun | CrawlTarget | WorkerStatus) -> dict[str, Any]:
    return {key: _serialize(value) for key, value in asdict(record).items()}


class CrawlerService:
    def __init__(self, store: CrawlerStore) -> None:
        self.store = store
        self.scheduler = CrawlScheduler(store)

    def create_run(
        self,
        *,
        seed_ids: Iterable[str] = (),
        seed_file: Path | None = None,
        max_depth: int,
        label: str | None = None,
    ) -> dict[str, Any]:
        values = list(seed_ids)
        if seed_file is not None:
            values.extend(parse_seed_file(seed_file))
        run = self.scheduler.create_run(values, max_depth, label=label)
        return self.run_status(run.run_id)

    def list_runs(self) -> list[dict[str, Any]]:
        return [
            {**serialize_record(run), "counts": self.store.counts(run.run_id)}
            for run in self.store.list_runs()
        ]

    def run_status(self, run_id: str) -> dict[str, Any]:
        run = self.store.get_run(run_id)
        if run is None:
            raise KeyError(f"crawl run {run_id} was not found")
        targets = self.store.list_targets(run_id)
        return {
            **serialize_record(run),
            "counts": self.store.counts(run_id),
            "targetCount": len(targets),
        }

    def pause_run(self, run_id: str) -> dict[str, Any]:
        run = self.store.get_run(run_id)
        if run is None:
            raise KeyError(f"crawl run {run_id} was not found")
        if run.state is not RunState.RUNNING:
            raise ValueError("only a running crawl can be paused")
        self.scheduler.pause(run_id)
        return self.run_status(run_id)

    def resume_run(self, run_id: str) -> dict[str, Any]:
        run = self.store.get_run(run_id)
        if run is None:
            raise KeyError(f"crawl run {run_id} was not found")
        if run.state is not RunState.PAUSED:
            raise ValueError("only a paused crawl can be resumed")
        self.scheduler.resume(run_id)
        return self.run_status(run_id)

    def cancel_run(self, run_id: str) -> dict[str, Any]:
        run = self.store.get_run(run_id)
        if run is None:
            raise KeyError(f"crawl run {run_id} was not found")
        if run.state in {RunState.COMPLETED, RunState.CANCELLED, RunState.FAILED}:
            raise ValueError("crawl run is already finished")
        self.scheduler.cancel(run_id)
        return self.run_status(run_id)

    def retry_target(self, run_id: str, target_id: str) -> dict[str, Any]:
        target = self.store.retry_target(run_id, target_id)
        return serialize_record(target)

    def failures(self, run_id: str) -> list[dict[str, Any]]:
        if self.store.get_run(run_id) is None:
            raise KeyError(f"crawl run {run_id} was not found")
        return [
            serialize_record(target)
            for target in self.store.list_targets(run_id)
            if target.state in {TargetState.FAILED, TargetState.SKIPPED}
            or target.last_error_category is not None
        ]

    def workers(self) -> list[dict[str, Any]]:
        return [serialize_record(worker) for worker in self.store.list_workers()]

    def events(self, *, limit: int = 50) -> list[dict[str, object]]:
        return self.store.recent_events(limit=limit)

    def metrics(self) -> dict[str, int | str | None]:
        return self.store.queue_metrics()
