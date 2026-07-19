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
    path = os.path.join(f"data", f"{user_id}_{username}_{relationship}.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    print(f"[+] Saved raw data to {path}")


def scrape(user_id: str, relationship: str) -> dict:
    """Fetch, save, parse, and insert Instagram relationships into SQLite."""
    if relationship == "followers":
        print(f"[~] Scraping {user_id} followers")
        data = fetch_followers(user_id)
        print(f"[~] Scraping {user_id} following")
    elif relationship == "following":
        data = fetch_following(user_id)
    else:
        raise ValueError("[!] relationship must be 'followers' or 'following'")
    
    username = fetch_username(user_id)
    save_json(user_id, username, relationship, data)
    print(f"[+] Scraped {len(data["users"])} {relationship} for from {username} {user_id}")
    return data

