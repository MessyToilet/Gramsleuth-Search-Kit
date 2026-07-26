"""Validated crawler configuration with secret-safe display helpers."""

from __future__ import annotations

import os
import socket
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

from bot.scraper.client import normalize_id


class CrawlerConfigurationError(ValueError):
    """Raised when crawler configuration is missing or unsafe."""


def _positive_int(name: str, value: str, *, minimum: int = 1) -> int:
    try:
        parsed = int(value)
    except ValueError as error:
        raise CrawlerConfigurationError(f"{name} must be an integer") from error
    if parsed < minimum:
        raise CrawlerConfigurationError(f"{name} must be at least {minimum}")
    return parsed


def _nonnegative_float(name: str, value: str) -> float:
    try:
        parsed = float(value)
    except ValueError as error:
        raise CrawlerConfigurationError(f"{name} must be a number") from error
    if parsed < 0:
        raise CrawlerConfigurationError(f"{name} must be nonnegative")
    return parsed


def redact_url(value: str) -> str:
    """Remove URL credentials while retaining useful endpoint context."""
    parsed = urlsplit(value)
    if not parsed.scheme:
        return "[invalid-url]"
    host = parsed.hostname or ""
    if parsed.port is not None:
        host = f"{host}:{parsed.port}"
    return urlunsplit((parsed.scheme, host, parsed.path, "", ""))


@dataclass(frozen=True)
class CrawlerSettings:
    redis_url: str
    key_prefix: str
    worker_id: str
    bot_pk: str | None
    api_base_url: str
    api_key: str | None
    staging_dir: Path
    lease_seconds: int
    heartbeat_seconds: int
    max_attempts: int
    request_delay_seconds: float
    request_jitter_fraction: float
    retry_base_seconds: float
    rate_limit_cooldown_seconds: int
    proxy_url: str | None
    proxy_alias: str | None
    plaintext_host_allowlist: tuple[str, ...]

    @classmethod
    def from_env(cls, *, require_worker_credentials: bool = False) -> "CrawlerSettings":
        redis_url = os.getenv("CRAWLER_REDIS_URL", "redis://127.0.0.1:6379/0")
        parsed_redis = urlsplit(redis_url)
        if parsed_redis.scheme not in {"redis", "rediss"} or not parsed_redis.hostname:
            raise CrawlerConfigurationError(
                "CRAWLER_REDIS_URL must be a redis:// or rediss:// URL"
            )
        raw_plaintext_hosts = os.getenv("CRAWLER_PLAINTEXT_HOST_ALLOWLIST", "")
        plaintext_host_allowlist = tuple(
            sorted(
                {
                    host.strip().lower()
                    for host in raw_plaintext_hosts.split(",")
                    if host.strip()
                }
            )
        )
        allowed_host_characters = set(
            "abcdefghijklmnopqrstuvwxyz0123456789.-_"
        )
        if any(
            not host.isascii()
            or any(character not in allowed_host_characters for character in host)
            for host in plaintext_host_allowlist
        ):
            raise CrawlerConfigurationError(
                "CRAWLER_PLAINTEXT_HOST_ALLOWLIST must contain comma-separated hostnames"
            )
        plaintext_hosts = {"127.0.0.1", "::1", "localhost", *plaintext_host_allowlist}
        if (
            parsed_redis.hostname.lower() not in plaintext_hosts
            and parsed_redis.scheme != "rediss"
        ):
            raise CrawlerConfigurationError(
                "non-loopback CRAWLER_REDIS_URL must use rediss://"
            )

        key_prefix = os.getenv("CRAWLER_KEY_PREFIX", "gramsleuth:crawler:v1").strip(": ")
        if not key_prefix or any(character.isspace() for character in key_prefix):
            raise CrawlerConfigurationError(
                "CRAWLER_KEY_PREFIX must be nonempty and contain no whitespace"
            )

        worker_id = os.getenv("CRAWLER_WORKER_ID", f"{socket.gethostname()}-{os.getpid()}")
        if not worker_id.strip() or any(character.isspace() for character in worker_id):
            raise CrawlerConfigurationError(
                "CRAWLER_WORKER_ID must be nonempty and contain no whitespace"
            )

        raw_bot_pk = os.getenv("BOT_PK")
        bot_pk = normalize_id(raw_bot_pk, "BOT_PK") if raw_bot_pk else None
        if require_worker_credentials and bot_pk is None:
            raise CrawlerConfigurationError("BOT_PK is required to start a crawler worker")

        api_base_url = os.getenv(
            "GRAMSLEUTH_API_BASE_URL", "http://127.0.0.1:3000"
        ).rstrip("/")
        parsed_api = urlsplit(api_base_url)
        if parsed_api.scheme not in {"http", "https"} or not parsed_api.hostname:
            raise CrawlerConfigurationError(
                "GRAMSLEUTH_API_BASE_URL must be an http:// or https:// URL"
            )
        if (
            parsed_api.hostname.lower() not in plaintext_hosts
            and parsed_api.scheme != "https"
        ):
            raise CrawlerConfigurationError(
                "non-loopback GRAMSLEUTH_API_BASE_URL must use https://"
            )

        lease_seconds = _positive_int(
            "CRAWLER_LEASE_SECONDS", os.getenv("CRAWLER_LEASE_SECONDS", "120")
        )
        heartbeat_seconds = _positive_int(
            "CRAWLER_HEARTBEAT_SECONDS",
            os.getenv("CRAWLER_HEARTBEAT_SECONDS", "15"),
        )
        if heartbeat_seconds >= lease_seconds:
            raise CrawlerConfigurationError(
                "CRAWLER_HEARTBEAT_SECONDS must be less than CRAWLER_LEASE_SECONDS"
            )

        jitter_fraction = _nonnegative_float(
            "CRAWLER_REQUEST_JITTER_FRACTION",
            os.getenv("CRAWLER_REQUEST_JITTER_FRACTION", "0.25"),
        )
        if jitter_fraction > 1:
            raise CrawlerConfigurationError(
                "CRAWLER_REQUEST_JITTER_FRACTION must be between 0 and 1"
            )

        proxy_url = os.getenv("CRAWLER_PROXY_URL") or None
        if proxy_url is not None:
            parsed_proxy = urlsplit(proxy_url)
            if parsed_proxy.scheme not in {"http", "https"} or not parsed_proxy.hostname:
                raise CrawlerConfigurationError(
                    "CRAWLER_PROXY_URL must be an http:// or https:// URL"
                )

        return cls(
            redis_url=redis_url,
            key_prefix=key_prefix,
            worker_id=worker_id,
            bot_pk=bot_pk,
            api_base_url=api_base_url,
            api_key=os.getenv("GRAMSLEUTH_API_KEY") or None,
            staging_dir=Path(
                os.getenv("CRAWLER_STAGING_DIR", "bot/crawler/data")
            ).resolve(),
            lease_seconds=lease_seconds,
            heartbeat_seconds=heartbeat_seconds,
            max_attempts=_positive_int(
                "CRAWLER_MAX_ATTEMPTS", os.getenv("CRAWLER_MAX_ATTEMPTS", "5")
            ),
            request_delay_seconds=_nonnegative_float(
                "CRAWLER_REQUEST_DELAY_SECONDS",
                os.getenv("CRAWLER_REQUEST_DELAY_SECONDS", "1"),
            ),
            request_jitter_fraction=jitter_fraction,
            retry_base_seconds=_nonnegative_float(
                "CRAWLER_RETRY_BASE_SECONDS",
                os.getenv("CRAWLER_RETRY_BASE_SECONDS", "30"),
            ),
            rate_limit_cooldown_seconds=_positive_int(
                "CRAWLER_RATE_LIMIT_COOLDOWN_SECONDS",
                os.getenv("CRAWLER_RATE_LIMIT_COOLDOWN_SECONDS", "900"),
            ),
            proxy_url=proxy_url,
            proxy_alias=os.getenv("CRAWLER_PROXY_ALIAS") or None,
            plaintext_host_allowlist=plaintext_host_allowlist,
        )

    def public_summary(self) -> dict[str, object]:
        """Return configuration suitable for logs and status output."""
        return {
            "redisUrl": redact_url(self.redis_url),
            "keyPrefix": self.key_prefix,
            "workerId": self.worker_id,
            "botPk": self.bot_pk,
            "apiBaseUrl": redact_url(self.api_base_url),
            "apiKeyConfigured": self.api_key is not None,
            "stagingDir": str(self.staging_dir),
            "leaseSeconds": self.lease_seconds,
            "heartbeatSeconds": self.heartbeat_seconds,
            "maxAttempts": self.max_attempts,
            "requestDelaySeconds": self.request_delay_seconds,
            "requestJitterFraction": self.request_jitter_fraction,
            "retryBaseSeconds": self.retry_base_seconds,
            "rateLimitCooldownSeconds": self.rate_limit_cooldown_seconds,
            "proxyAlias": self.proxy_alias,
            "proxy": redact_url(self.proxy_url) if self.proxy_url else None,
            "plaintextHostAllowlist": list(self.plaintext_host_allowlist),
        }
