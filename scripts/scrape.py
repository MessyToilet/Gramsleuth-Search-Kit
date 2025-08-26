import sys
import os
import json

from scraper.fetch import fetch_followers, fetch_following
from scraper.parse import parse_users
from scraper.models import Relationship
from scraper.config import DB_BACKEND, DB_PATH
from db.sqlite_backend import SQLiteBackend


def get_storage():
    """Return an instance of the configured storage backend."""
    if DB_BACKEND == "sqlite":
        return SQLiteBackend(DB_PATH)
    raise ValueError(f"Unsupported backend: {DB_BACKEND}")


def save_json(user_id: str, relationship: str, data: dict):
    """Save raw scraped JSON to data/<user_id>_<relationship>.json."""
    os.makedirs("data", exist_ok=True)
    path = os.path.join("data", f"{user_id}_{relationship}.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    print(f"[+] Saved raw data to {path}")


def fetch_relationships(user_id: str, relationship: str) -> dict:
    """Fetch raw JSON for followers or following."""
    if relationship == "followers":
        return fetch_followers(user_id)
    elif relationship == "following":
        return fetch_following(user_id)
    else:
        raise ValueError("relationship must be 'followers' or 'following'")


def insert_relationships(storage: SQLiteBackend, user_id: str, relationship: str, users: list):
    """Insert users and relationships into the SQLite DB."""
    for u in users:
        storage.insert_user(u)
        if relationship == "followers":
            rel = Relationship(src=u.id, dst=user_id, type="follows")
        else:  # following
            rel = Relationship(src=user_id, dst=u.id, type="follows")
        storage.insert_relationship(rel)


def scrape(user_id: str, relationship: str):
    """Fetch, save, parse, and insert Instagram relationships into SQLite."""
    storage = get_storage()

    try:
        raw = fetch_relationships(user_id, relationship)
        save_json(user_id, relationship, raw)
        users = parse_users(raw)
        insert_relationships(storage, user_id, relationship, users)
        print(f"[+] Inserted {len(users)} {relationship} for user {user_id}")
    finally:
        storage.close()  # ensures DB connection is closed even on error


def main():
    if len(sys.argv) != 3:
        print("Usage: python scrape.py <user_id> <followers|following>")
        sys.exit(1)

    user_id = sys.argv[1]
    relationship = sys.argv[2]
    scrape(user_id, relationship)


if __name__ == "__main__":
    main()
