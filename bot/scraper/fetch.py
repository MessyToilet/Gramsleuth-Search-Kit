"""Compatibility functions for complete Instagram web collection."""

import time

import requests

from .client import WebCookieClient, normalize_id, normalize_user


def _client() -> WebCookieClient:
    """Build a compatibility client around module-level patchable functions."""
    return WebCookieClient(session=requests, sleep=time.sleep)


def fetch_user(user_id: str) -> dict[str, str | None]:
    """Fetch and normalize the snapshot subject."""
    return _client().fetch_user(user_id)


def fetch_username(user_id: str) -> str:
    """Fetch a username for callers that only need the mutable handle."""
    return _client().fetch_username(user_id)


def fetch_followers(user_id: str) -> dict:
    """Fetch every followers page and certify completion at the terminal page."""
    return _client().fetch_followers(user_id)


def fetch_following(user_id: str) -> dict:
    """Fetch every following page and certify completion at the terminal page."""
    return _client().fetch_following(user_id)
