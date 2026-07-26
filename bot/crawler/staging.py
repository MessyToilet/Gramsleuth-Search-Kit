"""Durable atomic staging for complete crawler collections."""

from __future__ import annotations

import hashlib
import json
import os
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from bot.scraper.client import CollectedBundle, normalize_id
from bot.scraper.scrape import finalize_collected_bundle

from .models import JobClaim


class StagingError(RuntimeError):
    """Raised when a staged artifact is unsafe, corrupt, or conflicting."""


@dataclass(frozen=True, slots=True)
class StagedArtifact:
    path: Path
    checksum: str
    bundle: CollectedBundle


@dataclass(frozen=True, slots=True)
class FinalArtifact:
    path: Path
    checksum: str
    snapshot: dict[str, Any]


class FileStagingStore:
    def __init__(self, root: Path) -> None:
        self.root = root.resolve()

    def _safe_path(self, run_id: str, target_id: str) -> Path:
        if not run_id or any(character not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_" for character in run_id):
            raise StagingError("run ID contains unsafe path characters")
        normalized_target = normalize_id(target_id, "target ID")
        path = self.root / "staged" / run_id / f"{normalized_target}.json"
        if self.root not in path.parents:
            raise StagingError("staging path escaped the configured root")
        return path

    def _safe_final_path(
        self, run_id: str, target_id: str, snapshot_at: int
    ) -> Path:
        self._safe_path(run_id, target_id)
        if snapshot_at < 0:
            raise StagingError("snapshot timestamp must be nonnegative")
        path = (
            self.root
            / "final"
            / run_id
            / f"instagram-{target_id}-{snapshot_at}.json"
        )
        if self.root not in path.parents:
            raise StagingError("final artifact path escaped the configured root")
        return path

    @staticmethod
    def _encode(document: dict[str, Any]) -> bytes:
        return (
            json.dumps(document, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
        ).encode("utf-8")

    @staticmethod
    def _ensure_directory(path: Path) -> None:
        try:
            path.mkdir(parents=True, exist_ok=True)
        except FileExistsError:
            # Windows can report a concurrent parents=True creation even with
            # exist_ok. Accept it only when the final path is now a directory.
            if not path.is_dir():
                raise

    @staticmethod
    def _validate_bundle(bundle: Any, target_id: str) -> CollectedBundle:
        if not isinstance(bundle, dict) or set(bundle) != {
            "subject",
            "following",
            "followers",
        }:
            raise StagingError("staged bundle has an invalid shape")
        subject = bundle.get("subject")
        if not isinstance(subject, dict) or normalize_id(
            subject.get("id"), "subject.id"
        ) != target_id:
            raise StagingError("staged subject ID does not match the target")
        for direction in ("following", "followers"):
            relationship = bundle.get(direction)
            if (
                not isinstance(relationship, dict)
                or relationship.get("complete") is not True
                or not isinstance(relationship.get("users"), list)
            ):
                raise StagingError(f"staged {direction} direction is incomplete")
        return bundle

    def find(self, run_id: str, target_id: str) -> StagedArtifact | None:
        path = self._safe_path(run_id, target_id)
        if not path.exists():
            return None
        return self.load(path)

    def stage(
        self, claim: JobClaim, bundle: CollectedBundle, *, collected_at: int
    ) -> StagedArtifact:
        valid_bundle = self._validate_bundle(bundle, claim.target_id)
        path = self._safe_path(claim.run_id, claim.target_id)
        document = {
            "stagingSchemaVersion": 1,
            "runId": claim.run_id,
            "targetId": claim.target_id,
            "depth": claim.depth,
            "parentId": claim.parent_id,
            "collectedAt": collected_at,
            "bundle": valid_bundle,
        }
        encoded = self._encode(document)
        checksum = hashlib.sha256(encoded).hexdigest()

        existing = self.find(claim.run_id, claim.target_id)
        if existing is not None:
            return existing

        self._ensure_directory(path.parent)
        temporary = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
        try:
            with temporary.open("xb") as file:
                file.write(encoded)
                file.flush()
                os.fsync(file.fileno())
            os.replace(temporary, path)
        finally:
            if temporary.exists():
                temporary.unlink()
        return StagedArtifact(path=path, checksum=checksum, bundle=valid_bundle)

    def load(
        self, path: Path, *, expected_checksum: str | None = None
    ) -> StagedArtifact:
        resolved = path.resolve()
        if self.root not in resolved.parents:
            raise StagingError("artifact path escaped the configured staging root")
        try:
            encoded = resolved.read_bytes()
            checksum = hashlib.sha256(encoded).hexdigest()
            if expected_checksum is not None and checksum != expected_checksum:
                raise StagingError("staged artifact checksum did not match")
            document = json.loads(encoded)
        except (OSError, json.JSONDecodeError) as error:
            raise StagingError("staged artifact could not be read") from error
        if (
            not isinstance(document, dict)
            or document.get("stagingSchemaVersion") != 1
            or not isinstance(document.get("runId"), str)
            or not isinstance(document.get("targetId"), str)
        ):
            raise StagingError("staged artifact envelope is invalid")
        if (
            resolved.parent.name != document["runId"]
            or resolved.stem != document["targetId"]
        ):
            raise StagingError("staged artifact identity does not match its path")
        bundle = self._validate_bundle(document.get("bundle"), document["targetId"])
        return StagedArtifact(path=resolved, checksum=checksum, bundle=bundle)

    def finalize(
        self,
        staged: StagedArtifact,
        *,
        run_id: str,
        target_id: str,
        import_id: str,
        snapshot_at: int,
    ) -> FinalArtifact:
        expected_import_id = f"instagram-{normalize_id(target_id, 'target ID')}-{snapshot_at}"
        if import_id != expected_import_id:
            raise StagingError("reserved import ID did not match its target and timestamp")
        snapshot = finalize_collected_bundle(staged.bundle, snapshot_at)
        if snapshot["importId"] != import_id:
            raise StagingError("final snapshot identity did not match its reservation")
        path = self._safe_final_path(run_id, target_id, snapshot_at)
        encoded = self._encode(snapshot)
        checksum = hashlib.sha256(encoded).hexdigest()
        if path.exists():
            existing = path.read_bytes()
            if existing != encoded:
                raise StagingError("finalized snapshot file conflicts with reserved identity")
            return FinalArtifact(path=path, checksum=checksum, snapshot=snapshot)

        self._ensure_directory(path.parent)
        temporary = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
        try:
            with temporary.open("xb") as file:
                file.write(encoded)
                file.flush()
                os.fsync(file.fileno())
            os.replace(temporary, path)
        finally:
            if temporary.exists():
                temporary.unlink()
        return FinalArtifact(path=path, checksum=checksum, snapshot=snapshot)
