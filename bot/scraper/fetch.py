"""
Info:

    Instagrams default MAX is 200 users per page
    Instagrams UI      MAX is 12 user per page

    User of the caller needs to have a relation to target

"""

import requests
import time
import scraper


HEADERS = {
    "User-Agent": scraper.USER_AGENT,
    "Accept": "*/*",
    "X-IG-App-ID": "936619743392459",
    "X-ASBD-ID": "359341",
    "X-Requested-With": "XMLHttpRequest",
    "Cookie": scraper.INSTAGRAM_COOKIES
}

def fetch_username(user_id: str) -> str:
    session = requests.Session()
    session.headers.update({
        "User-Agent": "Instagram 219.0.0.12.117 Android",  # mimic mobile app
        "Cookie": scraper.INSTAGRAM_COOKIES                        # your login cookie
    })

    url      = f"https://i.instagram.com/api/v1/users/{user_id}/info/"
    response = session.get(url)
    data     = response.json()

    return data["user"]["username"]

def fetch_followers(user_id: str) -> dict:
    """
    Scrape followers of a user

    Args:
        user_id   (str) :   Target users instagram ID
    
    Returns:
        scrapped_users (list) : list of JSON-like data entries 
    """

    scraped_users = []
    max_id = None
    params = {"count": 200}
    while True:
        if max_id:
            params["max_id"] = max_id

        url = f"{scraper.BASE_URL}/{user_id}/followers/"
        response = requests.get(url, headers=HEADERS, params=params)
        response.raise_for_status()

        data = response.json()
        for user in data.get("users", []):
            scraped_users.append({
                "pk"              : user.get("pk"),
                "username"        : user.get("username"),
                "full_name"       : user.get("full_name"),
                "profile_pic_url" : user.get("profile_pic_url"),
                "is_private"      : user.get("is_private"),
                "incoming_request": user.get("incoming_request"),
                "outgoing_request": user.get("outgoing_reuqest")
            })
        
        max_id = data.get("next_max_id")
        time.sleep(1)
        if not max_id:
            break

    # print(f"[+] {len(scraped_users)} followers scraped from user_id: {user_id}")
    return {
        "users": scraped_users,
        "next_max_id": max_id
    }

def fetch_following(user_id: str) -> dict:
    """
    Scrape users following

    Args:
        user_id   (str) :   Target users instagram ID
    
    Returns:
        dict : JSON dict containig mergerd users and metadata
    """

    scraped_users = []
    max_id = None
    params = {"count": 200}
    while True:
        if max_id:
            params["max_id"] = max_id

        url = f"{scraper.BASE_URL}/{user_id}/following/"
        response = requests.get(url, headers=HEADERS, params=params)
        response.raise_for_status()

        data = response.json()
        for user in data.get("users", []):
            scraped_users.append({
                "pk"              : user.get("pk"),
                "username"        : user.get("username"),
                "full_name"       : user.get("full_name"),
                "profile_pic_url" : user.get("profile_pic_url"),
                "is_private"      : user.get("is_private"),
                "incoming_request": user.get("incoming_request"),
                "outgoing_request": user.get("outgoing_reuqest")
            })
        
        max_id = data.get("next_max_id")
        time.sleep(1)
        if not max_id:
            break

    print(f"{len(scraped_users)} followings scraped from {user_id}")
    return {
        "users": scraped_users,
        "next_max_id": max_id
    }

