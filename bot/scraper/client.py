"""Transport-neutral Instagram collection client used by scraper and crawler."""

from __future__ import annotations

import time
from http.cookies import SimpleCookie
from typing import Any, Callable, Protocol, TypedDict

import requests

from . import (
    BASE_URL,
    INSTAGRAM_COOKIES,
    REQUEST_TIMEOUT_SECONDS,
    USER_AGENT,
)


class SnapshotUser(TypedDict):
    id: str
    username: str | None
    name: str | None


class CompleteRelationshipList(TypedDict):
    complete: bool
    users: list[SnapshotUser]


class CollectedBundle(TypedDict):
    subject: SnapshotUser
    following: CompleteRelationshipList
    followers: CompleteRelationshipList


class InstagramCollector(Protocol):
    """Collector boundary shared by web and future mobile transports."""

    def collect(self, user_id: str) -> CollectedBundle:
        """Collect a subject plus complete relationship lists."""


class CollectionCancelled(RuntimeError):
    """Raised between requests when an operator cancels collection."""


class HttpSession(Protocol):
    def get(self, url: str, **kwargs: Any) -> Any:
        """Perform one GET request."""


def normalize_id(value: Any, field: str = "user.pk") -> str:
    """Return an Instagram ID as a digit-only string without numeric coercion."""
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        raise ValueError(f"{field} must be a string or integer containing only digits")

    user_id = str(value)
    if not user_id or not user_id.isascii() or not user_id.isdigit():
        raise ValueError(f"{field} must contain only ASCII digits")
    return user_id


def normalize_user(user: dict[str, Any]) -> SnapshotUser:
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


def _cookie_value(cookie_header: str, name: str) -> str | None:
    cookies = SimpleCookie()
    cookies.load(cookie_header)
    morsel = cookies.get(name)
    return morsel.value if morsel is not None else None


def build_headers(cookie_header: str, user_agent: str) -> dict[str, str]:
    """Build browser-consistent request headers without logging credentials."""
    headers = {
        "User-Agent": user_agent,
        "Accept": "*/*",
        "X-IG-App-ID": "936619743392459",
        "X-ASBD-ID": "359341",
        "X-Requested-With": "XMLHttpRequest",
        "Cookie": cookie_header,
        "Referer": "https://www.instagram.com/",
    }
    if csrf_token := _cookie_value(cookie_header, "csrftoken"):
        headers["X-CSRFToken"] = csrf_token
    return headers


class RelationshipRateLimit(requests.HTTPError):
    """Only include non-sensitive collection progress in the message."""


class WebCookieClient:
    """Authenticated web collector with injectable transport and pacing."""

    def __init__(
        self,
        *,
        cookie_header: str = INSTAGRAM_COOKIES,
        user_agent: str = USER_AGENT,
        base_url: str = BASE_URL,
        request_timeout_seconds: float = REQUEST_TIMEOUT_SECONDS,
        proxy_url: str | None = None,
        session: HttpSession | None = None,
        sleep: Callable[[float], None] = time.sleep,
        cancellation_requested: Callable[[], bool] | None = None,
        progress: Callable[[], None] | None = None,
        page_delay_seconds: float = 1.0,
    ) -> None:
        if request_timeout_seconds <= 0:
            raise ValueError("request_timeout_seconds must be greater than zero")
        if page_delay_seconds < 0:
            raise ValueError("page_delay_seconds must be nonnegative")

        self._session = session if session is not None else requests.Session()
        self._headers = build_headers(cookie_header, user_agent)
        self._base_url = base_url.rstrip("/")
        self._request_timeout_seconds = request_timeout_seconds
        self._sleep = sleep
        self._cancellation_requested = cancellation_requested or (lambda: False)
        self._progress = progress or (lambda: None)
        self._page_delay_seconds = page_delay_seconds
        self._proxies = (
            {"http": proxy_url, "https": proxy_url} if proxy_url is not None else None
        )

    def _check_cancelled(self) -> None:
        if self._cancellation_requested():
            raise CollectionCancelled("Instagram collection was cancelled")

    def _get(self, url: str, *, params: dict[str, str | int] | None = None) -> Any:
        self._check_cancelled()
        self._progress()
        kwargs: dict[str, Any] = {
            "headers": self._headers,
            "timeout": self._request_timeout_seconds,
        }
        if params is not None:
            kwargs["params"] = params
        if self._proxies is not None:
            kwargs["proxies"] = self._proxies
        response = self._session.get(url, **kwargs)
        self._progress()
        return response

    def fetch_user(self, user_id: str) -> SnapshotUser:
        expected_id = normalize_id(user_id, "user_id")
        url = f"https://www.instagram.com/api/v1/users/{expected_id}/info/"
        response = self._get(url)
        response.raise_for_status()
        data = response.json()
        raw_user = data.get("user") if isinstance(data, dict) else None
        if not isinstance(raw_user, dict):
            raise ValueError("Instagram user response did not contain a user object")

        subject = normalize_user(raw_user)
        if subject["id"] != expected_id:
            raise ValueError("Instagram user response ID did not match the requested user")
        return subject

    def fetch_username(self, user_id: str) -> str:
        username = self.fetch_user(user_id)["username"]
        if username is None:
            raise ValueError(f"Instagram user {user_id} did not have a username")
        return username

    def _fetch_relationship(
        self, user_id: str, relationship: str
    ) -> CompleteRelationshipList:
        subject_id = normalize_id(user_id, "user_id")
        if relationship not in {"followers", "following"}:
            raise ValueError("relationship must be 'followers' or 'following'")

        users: list[SnapshotUser] = []
        max_id: str | None = None
        seen_cursors: set[str] = set()

        page = 0
        while True:
            page += 1
            params: dict[str, str | int] = {"count": 200}
            if max_id is not None:
                params["max_id"] = max_id

            url = f"{self._base_url}/{subject_id}/{relationship}/"
            response = self._get(url, params=params)
            if response.status_code == 429:
                raise RelationshipRateLimit(
                    f"HTTP 429 fetching {relationship} page {page}", response=response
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
                    raise ValueError(
                        "Instagram relationship response contained an invalid user"
                    )
                users.append(normalize_user(raw_user))

            raw_next_max_id = data.get("next_max_id")
            if raw_next_max_id is None or raw_next_max_id == "":
                return {"complete": True, "users": users}

            next_max_id = str(raw_next_max_id)
            if next_max_id in seen_cursors:
                raise RuntimeError("Instagram pagination returned a repeated cursor")
            seen_cursors.add(next_max_id)
            max_id = next_max_id
            self._check_cancelled()
            self._sleep(self._page_delay_seconds)

    def fetch_followers(self, user_id: str) -> CompleteRelationshipList:
        return self._fetch_relationship(user_id, "followers")

    def fetch_following(self, user_id: str) -> CompleteRelationshipList:
        return self._fetch_relationship(user_id, "following")

    def collect(self, user_id: str) -> CollectedBundle:
        subject_id = normalize_id(user_id, "user_id")
        subject: SnapshotUser = {"id": subject_id, "username": None, "name": None}
        following = self.fetch_following(subject_id)
        followers = self.fetch_followers(subject_id)
        return {
            "subject": subject,
            "following": following,
            "followers": followers,
        }
