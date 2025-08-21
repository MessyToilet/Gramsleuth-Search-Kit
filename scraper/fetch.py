import requests
from .config import USER_AGENT, INSTAGRAM_COOKIES, BASE_URL

HEADERS = {
    "User-Agent": USER_AGENT,
    "Accept": "*/*",
    "X-IG-App-ID": "936619743392459",
    "X-ASBD-ID": "359341",
    "X-Requested-With": "XMLHttpRequest",
    "Cookie": INSTAGRAM_COOKIES
}


def fetch_followers(user_id: str) -> dict:
    url = f"{BASE_URL}/{user_id}/followers/"
    res = requests.get(url, headers=HEADERS)
    res.raise_for_status()
    return res.json()

def fetch_following(user_id: str) -> dict:
    url = f"{BASE_URL}/{user_id}/following/"
    res = requests.get(url, headers=HEADERS)
    res.raise_for_status()
    return res.json()
