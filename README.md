# __Gramsleuth-Search-Kit__

Social Network Analyzer 

# Architecture

```
scraper/          # Core logic
    __init__.py   # Set up data/
                  # Reads cookies, tokens, etc. from .env
    __main__.py   # cli entry point
    fetch.py      # Grabs data from Instagram
    scrape.py     # calls fetch and saves data as json in data/

crawler/
    __init__.py   # setup redis lookup table
    __main__.py   # cli entry point
    redis.py      # redis API
                  # look up users
                  # store users
    logic.py      # determine if user should be scraped
                  # user is public or has been followed by bot
                  # user has not been scraped recently
    crawl.py      # scrape users recursively with scraper package

db/                   # Current storage backend 
    __init__.py
    neo4j_backend.py  

scripts/

.env               # Cookies, tokens, and config
```
## scraper/
Handles:
-  talking to API
- simple parsing
- and saves to `db/`

### \_\_init\_\_.py
- Loads cookies from `.env`
- Creates `data/` 

### \_\_main\_\_.py
- cli entry point for scraper package
- expects `USERNAME` and `RELATIONSHIP TO SCRAPE` as input.

### fetch.py
- Talks to _Instagram_ API
- Returns relavent response data
    - user's ___following___ or ___followers___
    - each ___followee's___:
        - `USER_ID` returned as `pk` by _Instagram_
        - `USERNAME` returned as `username` by _Instagram_
        - `FULL NAME` returned as `full_name` by _Instagram_
        - `PROFILE PIC URL` returned as `full_name` by _Instagram_
        - `USER ACCOUNT PRIVACY` returned as `is_private` by _Instagram_
        - `REQUESTS TO FOLLOW SCRAPER` returned as `incoming_request` by _Instagram_
        - `REQUESTED TO FOLLOW BY SCRAPER` returned as `outgoing_request` by _Instagram_
- Functions:
    - `fetch_username(user_id: str) -> str`
    - `fetch_followers(user_id: str) -> str`
    - `fetch_following(user_id: str) -> str`

### scrape.py
- Calls from `.fetch`
- Saves return as `<USER_ID>_<USERNAME>_<FOLLOWING | FOLLOWERS>.json`
- Functions:
    - `fetch_relationship(user_id: str, relationship: str) -> dict`
    - `scrape(user_id: str, relationship: str)` *wraps `fetch_relationship()`
    - `save_json(user_id: str, username: str, relationship: str, data: dict)`
