"""Crawler run creation, bounded discovery, and lifecycle operations."""

from __future__ import annotations

from pathlib import Path
from typing import Iterable

from bot.scraper.client import CollectedBundle, normalize_id

from .models import CrawlRun, RunState, TargetState
from .redis_store import CrawlerStore, unix_milliseconds


def normalize_seed_ids(values: Iterable[str]) -> tuple[str, ...]:
    unique: list[str] = []
    seen: set[str] = set()
    for value in values:
        user_id = normalize_id(value.strip(), "seed ID")
        if user_id not in seen:
            seen.add(user_id)
            unique.append(user_id)
    if not unique:
        raise ValueError("at least one seed ID is required")
    return tuple(unique)


def parse_seed_file(path: Path) -> tuple[str, ...]:
    values: list[str] = []
    with path.open("r", encoding="utf-8") as file:
        for line_number, raw_line in enumerate(file, start=1):
            value = raw_line.strip()
            if not value or value.startswith("#"):
                continue
            try:
                values.append(normalize_id(value, f"seed file line {line_number}"))
            except ValueError as error:
                raise ValueError(f"invalid seed file {path}: {error}") from error
    return normalize_seed_ids(values)


class CrawlScheduler:
    def __init__(self, store: CrawlerStore) -> None:
        self.store = store

    def create_run(
        self,
        seed_ids: Iterable[str],
        max_depth: int,
        *,
        label: str | None = None,
        now: int | None = None,
    ) -> CrawlRun:
        if isinstance(max_depth, bool) or not isinstance(max_depth, int) or max_depth < 0:
            raise ValueError("max_depth must be a nonnegative integer")
        seeds = normalize_seed_ids(seed_ids)
        run = self.store.create_run(seeds, max_depth, label=label, now=now)
        for seed_id in seeds:
            self.store.enqueue_target(run.run_id, seed_id, 0, None, now=now)
        return run

    def discover_from_bundle(
        self,
        run_id: str,
        parent_id: str,
        parent_depth: int,
        bundle: CollectedBundle,
        *,
        now: int | None = None,
    ) -> int:
        run = self.store.get_run(run_id)
        if run is None:
            raise KeyError(f"crawl run {run_id} was not found")
        if run.state is not RunState.RUNNING or parent_depth >= run.max_depth:
            return 0
        discovered_ids: set[str] = set()
        for direction in ("following", "followers"):
            relationship = bundle[direction]
            if relationship.get("complete") is not True:
                raise ValueError(f"cannot discover from incomplete {direction} data")
            for user in relationship["users"]:
                user_id = normalize_id(user.get("id"), f"{direction} user.id")
                if user_id != parent_id:
                    discovered_ids.add(user_id)
        added = 0
        for user_id in sorted(discovered_ids):
            if self.store.enqueue_target(
                run_id,
                user_id,
                parent_depth + 1,
                parent_id,
                now=now,
            ):
                added += 1
        return added

    def pause(self, run_id: str, *, now: int | None = None) -> CrawlRun:
        return self.store.set_run_state(run_id, RunState.PAUSED, now=now)

    def resume(self, run_id: str, *, now: int | None = None) -> CrawlRun:
        return self.store.set_run_state(run_id, RunState.RUNNING, now=now)

    def cancel(self, run_id: str, *, now: int | None = None) -> CrawlRun:
        return self.store.set_run_state(run_id, RunState.CANCELLED, now=now)

    def finish_if_idle(self, run_id: str, *, now: int | None = None) -> bool:
        run = self.store.get_run(run_id)
        if run is None or run.state is not RunState.RUNNING:
            return False
        active_states = {
            TargetState.DISCOVERED,
            TargetState.QUEUED,
            TargetState.COLLECTING,
            TargetState.STAGED,
            TargetState.IMPORTING,
            TargetState.RETRY_WAIT,
        }
        if any(target.state in active_states for target in self.store.list_targets(run_id)):
            return False
        self.store.set_run_state(
            run_id,
            RunState.COMPLETED,
            now=unix_milliseconds() if now is None else now,
        )
        return True
