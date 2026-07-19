import os
from dotenv import load_dotenv
from pathlib import Path

# make data/
PACKAGE_DIR = Path(__file__).parent 
DATA_DIR = PACKAGE_DIR / "data"
DATA_DIR.mkdir("data", exist_ok=True) 

# handle  .env
load_dotenv()

# DB_BACKEND = os.getenv("DB_BACKEND", "sqlite")   # sqlite | postgres | neo4j
# DB_PATH = os.getenv("DB_PATH", "social_graph.db")

INSTAGRAM_COOKIES = os.getenv("INSTAGRAM_COOKIES", "")
USER_AGENT        = os.getenv("USER_AGENT", "Mozilla/5.0 ...")
BASE_URL          = "https://www.instagram.com/api/v1/friendships"