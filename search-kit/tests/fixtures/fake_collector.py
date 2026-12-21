"""Run the production bridge against an offline collector."""
import os
from pathlib import Path
import sys
import time
import types

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "bot"))
sys.modules["requests"] = types.ModuleType("requests")
sys.modules["requests"].HTTPError = Exception
from search_kit import run


class Fake:
    def __init__(self, *, cookie_header):
        assert cookie_header == "secret-fixture"
        assert cookie_header not in repr(sys.argv)
        assert cookie_header not in repr(os.environ)
        assert "PATH" not in os.environ and "DATABASE_URL" not in os.environ
        assert "GRAMSLEUTH_API_KEY" not in os.environ
        print(cookie_header)
        print(cookie_header, file=sys.stderr)

    def collect(self, user_id):
        Path("unique").touch(exist_ok=False)
        if user_id == "2":
            time.sleep(60)
        if user_id == "3":
            raise RuntimeError("secret-fixture")
        return {
            "subject": {"id": user_id, "name": "José"},
            "following": {"complete": user_id != "4", "users": []},
            "followers": {"complete": True, "users": []},
        }


sys.exit(run(Fake))
