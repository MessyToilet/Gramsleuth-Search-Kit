"""Stable crawler failure classification and secret-safe messages."""

from __future__ import annotations

import re
from dataclasses import dataclass

import requests

from bot.scraper.client import CollectionCancelled

from .models import FailureCategory
from .staging import StagingError


@dataclass(frozen=True, slots=True)
class FailureDecision:
    category: FailureCategory
    retryable: bool
    disable_worker: bool
    message: str


_CREDENTIAL_URL = re.compile(r"([a-z][a-z0-9+.-]*://)[^/@\s]+@", re.IGNORECASE)


def _safe_message(error: BaseException) -> str:
    text = _CREDENTIAL_URL.sub(r"\1[redacted]@", str(error)).replace("\r", " ").replace("\n", " ")
    return text[:300] or error.__class__.__name__


def classify_failure(error: BaseException) -> FailureDecision:
    if isinstance(error, CollectionCancelled):
        return FailureDecision(FailureCategory.CANCELLED, False, False, "collection cancelled")
    if isinstance(error, requests.Timeout | requests.ConnectionError):
        return FailureDecision(
            FailureCategory.TRANSIENT_NETWORK,
            True,
            False,
            error.__class__.__name__,
        )
    if isinstance(error, requests.HTTPError):
        status = error.response.status_code if error.response is not None else None
        if status == 401:
            return FailureDecision(FailureCategory.AUTH_EXPIRED, False, True, "HTTP 401")
        if status == 403:
            return FailureDecision(
                FailureCategory.CHALLENGE_REQUIRED, False, True, "HTTP 403"
            )
        if status == 404:
            return FailureDecision(
                FailureCategory.TARGET_UNAVAILABLE, False, False, "HTTP 404"
            )
        if status == 429:
            return FailureDecision(FailureCategory.RATE_LIMITED, True, False, "HTTP 429")
        if status is not None and status >= 500:
            return FailureDecision(
                FailureCategory.UPSTREAM_SERVER, True, False, f"HTTP {status}"
            )
        return FailureDecision(
            FailureCategory.INVALID_RESPONSE,
            False,
            False,
            f"HTTP {status}" if status is not None else "HTTP request failed",
        )
    if isinstance(error, StagingError | OSError):
        return FailureDecision(
            FailureCategory.STAGING_ERROR, True, False, _safe_message(error)
        )
    if isinstance(error, RuntimeError) and "repeated cursor" in str(error).lower():
        return FailureDecision(
            FailureCategory.PAGINATION_LOOP, True, False, "pagination cursor repeated"
        )
    if isinstance(error, ValueError):
        return FailureDecision(
            FailureCategory.INVALID_RESPONSE, True, False, _safe_message(error)
        )
    return FailureDecision(
        FailureCategory.INTERNAL, False, False, error.__class__.__name__
    )
