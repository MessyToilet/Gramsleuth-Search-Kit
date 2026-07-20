"""Fetch complete Instagram relationship lists and normalize user records."""

import time
from http.cookies import SimpleCookie
from typing import Any

import requests

from . import (
    BASE_URL,
    INSTAGRAM_COOKIES,
    REQUEST_TIMEOUT_SECONDS,
    USER_AGENT,
)


def _cookie_value(name: str) -> str | None:
    cookies = SimpleCookie()
    cookies.load(INSTAGRAM_COOKIES)
    morsel = cookies.get(name)
    return morsel.value if morsel is not None else None


HEADERS = {
    "User-Agent": USER_AGENT,
    "Accept": "*/*",
    "X-IG-App-ID": "936619743392459",
    "X-ASBD-ID": "359341",
    "X-Requested-With": "XMLHttpRequest",
    "Cookie": INSTAGRAM_COOKIES,
    "Referer": "https://www.instagram.com/",
}
if csrf_token := _cookie_value("csrftoken"):
    HEADERS["X-CSRFToken"] = csrf_token


def normalize_id(value: Any, field: str = "user.pk") -> str:
    """Return an Instagram ID as a digit-only string without numeric coercion."""
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        raise ValueError(f"{field} must be a string or integer containing only digits")

    user_id = str(value)
    if not user_id or not user_id.isascii() or not user_id.isdigit():
        raise ValueError(f"{field} must contain only ASCII digits")
    return user_id


def normalize_user(user: dict[str, Any]) -> dict[str, str | None]:
    """Map an Instagram API user to the exact version 1 snapshot user shape."""
    username = user.get("username")
    name = user.get("full_name")

    if username is not None and not isinstance(username, str):
        raise ValueError("user.username must be a string or null")
    if username == "":
        username = None
    if name is not None and not isinstance(name, str):
        raise ValueError("user.full_name must be a string or null")

    return {
        "id": normalize_id(user.get("pk")),
        "username": username,
        "name": name,
    }


def fetch_user(user_id: str) -> dict[str, str | None]:
    """Fetch and normalize the snapshot subject."""
    expected_id = normalize_id(user_id, "user_id")
    url = f"https://www.instagram.com/api/v1/users/{expected_id}/info/"
    response = requests.get(
        url,
        headers=HEADERS,
        timeout=REQUEST_TIMEOUT_SECONDS,
    )
    response.raise_for_status()
    data = response.json()
    raw_user = data.get("user") if isinstance(data, dict) else None
    if not isinstance(raw_user, dict):
        raise ValueError("Instagram user response did not contain a user object")

    subject = normalize_user(raw_user)
    if subject["id"] != expected_id:
        raise ValueError("Instagram user response ID did not match the requested user")
    return subject


def fetch_username(user_id: str) -> str:
    """Fetch a username for callers that only need the mutable handle."""
    username = fetch_user(user_id)["username"]
    if username is None:
        raise ValueError(f"Instagram user {user_id} did not have a username")
    return username


def _fetch_relationship(user_id: str, relationship: str) -> dict[str, Any]:
    subject_id = normalize_id(user_id, "user_id")
    if relationship not in {"followers", "following"}:
        raise ValueError("relationship must be 'followers' or 'following'")

    users: list[dict[str, str | None]] = []
    max_id: str | None = None
    seen_cursors: set[str] = set()

    while True:
        params: dict[str, str | int] = {"count": 200}
        if max_id is not None:
            params["max_id"] = max_id

        url = f"{BASE_URL}/{subject_id}/{relationship}/"
        response = requests.get(
            url,
            headers=HEADERS,
            params=params,
            timeout=REQUEST_TIMEOUT_SECONDS,
        )
        response.raise_for_status()
        data = response.json()
        if (
            not isinstance(data, dict)
            or "users" not in data
            or not isinstance(data["users"], list)
        ):
            raise ValueError("Instagram relationship response had an invalid shape")

        for raw_user in data["users"]:
            if not isinstance(raw_user, dict):
                raise ValueError("Instagram relationship response contained an invalid user")
            users.append(normalize_user(raw_user))

        raw_next_max_id = data.get("next_max_id")
        if raw_next_max_id is None or raw_next_max_id == "":
            return {"complete": True, "users": users}

        next_max_id = str(raw_next_max_id)
        if next_max_id in seen_cursors:
            raise RuntimeError("Instagram pagination returned a repeated cursor")
        seen_cursors.add(next_max_id)
        max_id = next_max_id
        time.sleep(1)


def fetch_followers(user_id: str) -> dict:
    """Fetch every followers page and certify completion at the terminal page."""
    return _fetch_relationship(user_id, "followers")


def fetch_following(user_id: str) -> dict:
    """Fetch every following page and certify completion at the terminal page."""
    return _fetch_relationship(user_id, "following")

