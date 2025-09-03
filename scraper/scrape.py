"""
scrape.py 
    handles api calls
    converting to json
    saving to data
"""

import sys
import os
import json

from .fetch import fetch_followers, fetch_following, fetch_username

def save_json(user_id: str, username: str, relationship: str, data: dict):
    """Save raw scraped JSON to data/<user_id>_<relationship>.json."""
    path = os.path.join("data", f"{user_id}_{username}_{relationship}.json")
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


def scrape(user_id: str, relationship: str):
    """Fetch, save, parse, and insert Instagram relationships into SQLite."""

    raw = fetch_relationships(user_id, relationship)
    username = fetch_username(user_id)
    save_json(user_id, username, relationship, raw)
    print(f"[+] Scraped {len(raw["users"])} {relationship} for from {username} {user_id}")



def main():
    if len(sys.argv) != 3:
        print("[!] Usage: python scrape.py <user_id> <followers|following>")
        sys.exit(1)

    user_id = sys.argv[1]
    relationship = sys.argv[2]
    scrape(user_id, relationship)


