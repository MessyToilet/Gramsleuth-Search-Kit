"""Feed an SK-02 bundle through the real isolated bridge with fixed identity."""
import json
from pathlib import Path
import sys
import types

root = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(root / "bot"))
sys.modules["requests"] = types.ModuleType("requests")
sys.modules["requests"].HTTPError = Exception
from search_kit import run
from scraper import scrape


class Fixture:
    def __init__(self, *, cookie_header):
        assert cookie_header in {"initial", "removed", "restored", "stale"}
        path = root / "backend/examples/compatibility" / (cookie_header + ".json")
        self.snapshot = json.loads(path.read_text(encoding="utf-8"))
        global snapshot
        snapshot = self.snapshot

    def collect(self, user_id):
        assert self.snapshot["subject"]["id"] == user_id
        return {key: self.snapshot[key] for key in ("subject", "following", "followers")}


original = scrape.finalize_collected_bundle


def finalize(bundle, _clock):
    result = original(bundle, snapshot["snapshotAt"])
    result["importId"] = snapshot["importId"]
    return result


scrape.finalize_collected_bundle = finalize
sys.exit(run(Fixture))
