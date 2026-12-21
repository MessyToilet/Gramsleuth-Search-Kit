from pathlib import Path
import os

try:
    from dotenv import load_dotenv
except ModuleNotFoundError:
    def load_dotenv() -> bool:
        """Allow defaults and process environment variables without python-dotenv."""
        return False

# Output location for completed version 1 snapshots.
PACKAGE_DIR = Path(__file__).parent
DATA_DIR = PACKAGE_DIR / "data"

if os.getenv('SEARCH_KIT_ISOLATED') != '1':
    load_dotenv()

INSTAGRAM_COOKIES = os.getenv("INSTAGRAM_COOKIES", "")
USER_AGENT = os.getenv("USER_AGENT", "Mozilla/5.0 ...")
BASE_URL = "https://www.instagram.com/api/v1/friendships"
REQUEST_TIMEOUT_SECONDS = float(os.getenv("REQUEST_TIMEOUT_SECONDS", "30"))
