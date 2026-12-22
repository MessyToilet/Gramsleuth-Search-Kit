"""Collect and save complete version 1 Instagram snapshots."""

import json
import os
import time
from pathlib import Path
from typing import Any

from . import DATA_DIR, INSTAGRAM_COOKIES
from .checkpoint import Checkpoint
from .convex_upload import push_snapshot
from .client import CollectedBundle, InstagramCollector, WebCookieClient, normalize_id


def _validate_collected_bundle(
    bundle: CollectedBundle, expected_subject_id: str
) -> CollectedBundle:
    subject = bundle.get("subject")
    if not isinstance(subject, dict):
        raise ValueError("collected bundle did not contain a subject")
    if normalize_id(subject.get("id"), "subject.id") != expected_subject_id:
        raise ValueError("collected subject ID did not match the requested user")

    for direction in ("following", "followers"):
        relationship = bundle.get(direction)
        if not isinstance(relationship, dict) or relationship.get("complete") is not True:
            raise ValueError(f"collected {direction} direction was incomplete")
        if not isinstance(relationship.get("users"), list):
            raise ValueError(f"collected {direction} users must be an array")
    return bundle


def collect(
    user_id: str, collector: InstagramCollector | None = None
) -> CollectedBundle:
    """Collect both complete directions without assigning snapshot identity."""
    subject_id = normalize_id(user_id, "user_id")
    if collector is None:
        collector = WebCookieClient()
    return _validate_collected_bundle(collector.collect(subject_id), subject_id)


def _latest_snapshot_at(output_dir: Path) -> int:
    """Find the newest locally produced snapshot timestamp."""
    latest = -1
    if not output_dir.exists():
        return latest

    for path in output_dir.glob("instagram-*.json"):
        try:
            with path.open("r", encoding="utf-8") as file:
                snapshot = json.load(file)
            snapshot_at = snapshot.get("snapshotAt")
            if isinstance(snapshot_at, int) and not isinstance(snapshot_at, bool):
                latest = max(latest, snapshot_at)
        except (OSError, json.JSONDecodeError, AttributeError):
            continue
    return latest


def next_snapshot_at(output_dir: Path) -> int:
    """Return a millisecond timestamp newer than existing local snapshots."""
    now = time.time_ns() // 1_000_000
    return max(now, _latest_snapshot_at(output_dir) + 1)


def build_snapshot(
    subject: dict[str, str | None],
    following: dict[str, Any],
    followers: dict[str, Any],
    snapshot_at: int,
) -> dict[str, Any]:
    """Build the exact JSON envelope accepted by the version 1 importer."""
    subject_id = normalize_id(subject.get("id"), "subject.id")
    if following.get("complete") is not True or followers.get("complete") is not True:
        raise ValueError("both relationship directions must be complete")
    if not isinstance(snapshot_at, int) or isinstance(snapshot_at, bool) or snapshot_at < 0:
        raise ValueError("snapshot_at must be a nonnegative integer")

    return {
        "schemaVersion": 1,
        "importId": f"instagram-{subject_id}-{snapshot_at}",
        "snapshotAt": snapshot_at,
        "subject": {
            "id": subject_id,
            "username": subject.get("username"),
            "name": subject.get("name"),
        },
        "following": following,
        "followers": followers,
    }


def finalize_collected_bundle(
    bundle: CollectedBundle, snapshot_at: int
) -> dict[str, Any]:
    """Finalize a previously collected complete bundle as a version 1 snapshot."""
    subject_id = normalize_id(bundle["subject"].get("id"), "subject.id")
    complete = _validate_collected_bundle(bundle, subject_id)
    return build_snapshot(
        complete["subject"],
        complete["following"],
        complete["followers"],
        snapshot_at,
    )


def save_json(snapshot: dict[str, Any], output_dir: Path = DATA_DIR) -> Path:
    """Atomically save a completed snapshot and return its path."""
    output_dir.mkdir(parents=True, exist_ok=True)
    path = output_dir / f"{snapshot['importId']}.json"
    temporary_path = path.with_suffix(".json.tmp")

    with temporary_path.open("w", encoding="utf-8") as file:
        json.dump(snapshot, file, ensure_ascii=False, indent=2)
        file.write("\n")
    os.replace(temporary_path, path)
    print(f"[+] Saved complete snapshot to {path}")
    return path


def scrape(
    user_id: str,
    output_dir: Path = DATA_DIR,
    collector: InstagramCollector | None = None,
    *,
    direction: str = "both",
    fresh: bool = False,
) -> dict[str, Any] | None:
    """Collect both directions, then persist one authoritative snapshot."""
    subject_id = normalize_id(user_id, "user_id")
    checkpoint = None
    if collector is None:
        checkpoint = Checkpoint(output_dir, subject_id, INSTAGRAM_COOKIES, fresh=fresh)
        print(f"[~] Collecting {direction} for {subject_id}")
        try:
            bundle = checkpoint.collect(WebCookieClient(), direction)
        except Exception:
            if checkpoint.path.exists():
                print(f"[~] Recovery file: {checkpoint.path}")
            raise
        if bundle is None:
            print(f"[+] Saved {direction} only to {checkpoint.path}. No complete snapshot published.")
            return None
    else:
        if direction != "both" or fresh:
            raise ValueError("Directional recovery requires the web client")
        bundle = collect(subject_id, collector)
    snapshot = finalize_collected_bundle(bundle, next_snapshot_at(output_dir))
    save_json(snapshot, output_dir)
    if checkpoint is not None:
        checkpoint.clear()
    push_snapshot(snapshot)
    print(
        f"[+] Scraped {len(bundle['following']['users'])} following and "
        f"{len(bundle['followers']['users'])} followers for {subject_id}"
    )
    return snapshot

