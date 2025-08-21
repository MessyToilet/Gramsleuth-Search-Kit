import sys
from scraper.fetch import fetch_following
from scraper.parse import parse_users
from scraper.models import Relationship
from scraper.config import DB_BACKEND, DB_PATH
from db.sqlite_backend import SQLiteBackend

def get_storage():
    if DB_BACKEND == "sqlite":
        return SQLiteBackend(DB_PATH)
    else:
        raise ValueError(f"Unsupported backend: {DB_BACKEND}")

def main(user_id: str):
    storage = get_storage()
    raw = fetch_following(user_id)
    users = parse_users(raw)

    i = 1
    for u in users:
        storage.insert_user(u)
        storage.insert_relationship(Relationship(src=user_id, dst=u.id, type="follows"))
        print("scrapped ", i, "users")
        i += 1

if __name__ == "__main__":
    main(sys.argv[1])
