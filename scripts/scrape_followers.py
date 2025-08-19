import sys
from scraper.fetch import fetch_followers
from scraper.parse import parse_users
from scraper.models import Relationship
from scraper.config import DB_BACKEND, DB_PATH
from db.sqlite_backend import SQLiteBackend

def get_storage():
    if DB_BACKEND == "sqlite":
        return SQLiteBackend(DB_PATH)
    # elif DB_BACKEND == "postgres": ...
    # elif DB_BACKEND == "neo4j": ...
    else:
        raise ValueError(f"Unsupported backend: {DB_BACKEND}")

def main(user_id: str):
    storage = get_storage()
    raw = fetch_followers(user_id)
    users = parse_users(raw)

    for u in users:
        storage.insert_user(u)
        storage.insert_relationship(Relationship(src=u.id, dst=user_id, type="follows"))

if __name__ == "__main__":
    main(sys.argv[1])
