"""Single-job bridge for Search Kit. Run as an isolated script with -I -B."""

import contextlib
import json
import os
from pathlib import Path
import sys


def run(collector_factory=None):
    # Keep the wire stream separate even when the collector prints diagnostics.
    wire = sys.stdout.buffer
    with open(os.devnull, "w") as sink, contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
        try:
            os.environ["SEARCH_KIT_ISOLATED"] = "1"
            sys.path.insert(0, str(Path(__file__).resolve().parent))
            from scraper.client import WebCookieClient
            from scraper.scrape import collect, finalize_collected_bundle, next_snapshot_at

            request = json.load(sys.stdin.buffer)
            options = {"cookie_header": request["cookie"]}
            if request.get("userAgent"):
                options["user_agent"] = request["userAgent"]
            collector = (collector_factory or WebCookieClient)(**options)
            recovery = os.getenv("SEARCH_KIT_RECOVERY")
            checkpoint = None
            if recovery and collector_factory is None:
                from scraper.checkpoint import Checkpoint
                checkpoint = Checkpoint(Path(recovery), request["subjectId"], "session")
                bundle = checkpoint.collect(collector)
            else:
                bundle = collect(request["subjectId"], collector)
            snapshot = finalize_collected_bundle(bundle, next_snapshot_at(Path.cwd()))
            if checkpoint is not None:
                checkpoint.clear()
            reply = {"state": "succeeded", "snapshot": snapshot}
        except ModuleNotFoundError:
            return 2
        except ValueError:
            reply = {"state": "failed", "code": "invalid_result"}
        except Exception:
            reply = {"state": "failed", "code": "collection_failed"}
    wire.write(json.dumps(reply, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    return 0


if __name__ == "__main__":
    sys.exit(run())
