"""Explicit dry-run-first cleanup for successfully imported crawler artifacts."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from pathlib import Path

from .models import RunState, TargetState
from .redis_store import CrawlerStore, unix_milliseconds


@dataclass(frozen=True, slots=True)
class CleanupCandidate:
    run_id: str
    target_id: str
    kind: str
    path: str
    size: int

    def as_dict(self) -> dict[str, object]:
        return asdict(self)


class ArtifactRetention:
    def __init__(self, store: CrawlerStore, staging_root: Path) -> None:
        self.store = store
        self.staging_root = staging_root.resolve()

    def _safe_file(self, value: str) -> Path:
        path = Path(value).resolve()
        if self.staging_root not in path.parents:
            raise ValueError("cleanup candidate escaped the crawler staging root")
        return path

    def plan(
        self,
        *,
        older_than_days: int,
        now: int | None = None,
    ) -> list[CleanupCandidate]:
        if older_than_days < 0:
            raise ValueError("older_than_days must be nonnegative")
        timestamp = unix_milliseconds() if now is None else now
        cutoff = timestamp - older_than_days * 86_400_000
        candidates: list[CleanupCandidate] = []
        seen: set[Path] = set()
        for run in self.store.list_runs():
            if (
                run.state is not RunState.COMPLETED
                or run.finished_at is None
                or run.finished_at > cutoff
            ):
                continue
            for target in self.store.list_targets(run.run_id):
                if target.state is not TargetState.IMPORTED:
                    continue
                for kind, value in (
                    ("staged", target.artifact_path),
                    ("final", target.final_path),
                ):
                    if value is None:
                        continue
                    path = self._safe_file(value)
                    if path in seen or not path.is_file():
                        continue
                    seen.add(path)
                    candidates.append(
                        CleanupCandidate(
                            run_id=run.run_id,
                            target_id=target.target_id,
                            kind=kind,
                            path=str(path),
                            size=path.stat().st_size,
                        )
                    )
        return sorted(candidates, key=lambda item: (item.run_id, item.target_id, item.kind))

    def apply(self, candidates: list[CleanupCandidate]) -> dict[str, int]:
        removed = 0
        bytes_removed = 0
        for candidate in candidates:
            path = self._safe_file(candidate.path)
            if not path.is_file():
                continue
            current_size = path.stat().st_size
            path.unlink()
            removed += 1
            bytes_removed += current_size
        return {"removed": removed, "bytesRemoved": bytes_removed}
