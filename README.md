# Gramsleuth-Search-Kit

scraper/          # Core logic
    __init__.py
    fetch.py      # Grabs data from Instagram
    parse.py      # Extracts useful fields
    storage.py    # Interface for saving data (append-only)
    models.py     # Shared dataclasses/models
    config.py     # Reads cookies, tokens, etc. from .env

db/               # Current storage backend (SQLite/Postgres)
    __init__.py
    sqlite_backend.py
    postgres_backend.py
    neo4j_backend.py  # Future swap-in

scripts/
    scrape_followers.py
    scrape_following.py
    refresh_cookies.py

.env               # Cookies, tokens, and config



