"""Local recovery state. Only a complete pair may cross the snapshot boundary."""

import hashlib
import json
import os
from pathlib import Path
import tempfile
import time

from .client import WebCookieClient, normalize_id

DIRECTIONS = ("followers", "following")
MAX_AGE_SECONDS = 24 * 60 * 60


class Checkpoint:
    def __init__(self, directory: Path, subject: str, scope: str, *, fresh=False):
        self.subject = normalize_id(subject)
        key = hashlib.sha256(scope.encode()).hexdigest()[:24]
        self.path = directory / ".partial" / f"{self.subject}-{key}.checkpoint"
        self.parts = {}
        if fresh:
            self.clear()
        elif self.path.exists():
            saved = json.loads(self.path.read_text(encoding="utf-8"))
            if saved.get("subjectId") != self.subject:
                raise ValueError("Checkpoint subject mismatch")
            for direction in DIRECTIONS:
                part = saved["parts"].get(direction)
                if part and 0 <= time.time() - part["collectedAt"] < MAX_AGE_SECONDS:
                    if part.get("complete") is not True or not isinstance(part.get("users"), list):
                        raise ValueError("Invalid checkpoint direction")
                    self.parts[direction] = part

    def clear(self):
        self.path.unlink(missing_ok=True)
        self.parts.clear()

    def _save(self, failed=None):
        state = {"subjectId": self.subject, "parts": self.parts, "failedDirection": failed}
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=self.path.parent, delete=False) as temp:
            path = Path(temp.name)
        try:
            path.write_text(json.dumps(state, ensure_ascii=False), encoding="utf-8")
            os.replace(path, self.path)
        finally:
            path.unlink(missing_ok=True)

    def collect(self, client: WebCookieClient, direction="both"):
        if direction not in (*DIRECTIONS, "both"):
            raise ValueError("Invalid relationship direction")
        for name in DIRECTIONS if direction == "both" else (direction,):
            if name in self.parts:
                continue
            fetch = client.fetch_followers if name == "followers" else client.fetch_following
            try:
                result = fetch(self.subject)
                if result.get("complete") is not True or not isinstance(result.get("users"), list):
                    raise ValueError("Incomplete relationship list")
            except Exception:
                self._save(failed=name)
                raise
            self.parts[name] = {"complete": True, "users": result["users"], "collectedAt": time.time()}
            self._save()

        if len(self.parts) != 2:
            return None
        return {
            "subject": {"id": self.subject, "username": None, "name": None},
            **{name: {"complete": True, "users": self.parts[name]["users"]} for name in DIRECTIONS},
        }
