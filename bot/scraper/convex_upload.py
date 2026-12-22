"""Optional Convex mirror shared by the scraper and ordered importer."""

from collections.abc import Callable
import hashlib
import json
import os
from urllib.parse import urlsplit

import requests


class UploadError(RuntimeError):
    pass


def push_snapshot(snapshot: dict, *, renew: Callable[[], None] | None = None) -> None:
    site = os.getenv("GRAMSLEUTH_CONVEX_SITE_URL", "").strip().rstrip("/")
    token = os.getenv("GRAMSLEUTH_CONVEX_TOKEN", "").strip()
    if not site and not token:
        return
    url = urlsplit(site)
    if (not token or url.scheme != "https" or not url.hostname or url.username
            or url.path or url.query or url.fragment):
        raise UploadError("Configure a Convex HTTPS site origin and ingestion token")

    digest = hashlib.sha256(json.dumps(snapshot, sort_keys=True).encode()).hexdigest()
    rows = [
        {"direction": direction, "profile": profile}
        for direction in ("following", "followers")
        for profile in snapshot[direction]["users"]
    ]
    size = 100
    with requests.Session() as session:
        for offset in range(0, max(1, len(rows)), size):
            if renew:
                renew()
            body = {
                "importId": snapshot["importId"],
                "snapshotAt": snapshot["snapshotAt"],
                "subject": snapshot["subject"],
                "digest": digest,
                "offset": offset,
                "total": len(rows),
                "rows": rows[offset:offset + size],
            }
            try:
                response = session.post(
                    site + "/snapshots", json=body, timeout=30, allow_redirects=False,
                    headers={"Authorization": f"Bearer {token}"},
                )
                if response.status_code != 200 or response.json() != {"accepted": True}:
                    raise UploadError(f"Convex upload failed (HTTP {response.status_code})")
            except (requests.RequestException, ValueError):
                raise UploadError("Convex upload failed or returned invalid JSON") from None
