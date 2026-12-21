"""Runtime factories that wire validated settings to crawler components."""

from __future__ import annotations

from pathlib import Path
from typing import cast

from bot.scraper.checkpoint import Checkpoint

from bot.scraper import INSTAGRAM_COOKIES, USER_AGENT
from bot.scraper.client import CollectedBundle, InstagramCollector, WebCookieClient

from .config import CrawlerConfigurationError, CrawlerSettings
from .models import JobClaim
from .proxy import ProxyEndpoint, ProxyPool
from .redis_store import CrawlerStore
from .staging import FileStagingStore
from .worker import CrawlerWorker


class LeasedWebCollector:
    """One persistent HTTP session rebound to each leased target in sequence."""

    def __init__(
        self,
        *,
        worker_getter,
        recovery_dir: Path,
        cookie_header: str,
        user_agent: str,
        proxy_url: str | None,
        page_delay_seconds: float,
    ) -> None:
        self._claim: JobClaim | None = None
        self._worker_getter = worker_getter
        self._recovery_dir = recovery_dir
        self._client = WebCookieClient(
            cookie_header=cookie_header,
            user_agent=user_agent,
            proxy_url=proxy_url,
            page_delay_seconds=page_delay_seconds,
            cancellation_requested=self._cancelled,
            progress=self._progress,
        )

    def for_claim(self, claim: JobClaim) -> InstagramCollector:
        self._claim = claim
        return cast(InstagramCollector, self)

    def _progress(self) -> None:
        if self._claim is not None:
            self._worker_getter().progress(self._claim)

    def _cancelled(self) -> bool:
        return self._claim is not None and self._worker_getter().cancellation_requested(
            self._claim
        )

    def collect(self, user_id: str) -> CollectedBundle:
        if self._claim is None or self._claim.target_id != user_id:
            raise RuntimeError("web collector was not bound to the claimed target")
        state = Checkpoint(self._recovery_dir, user_id, self._claim.run_id)
        bundle = state.collect(self._client)
        assert bundle is not None
        state.clear()
        return bundle


def build_worker(
    settings: CrawlerSettings,
    store: CrawlerStore,
    *,
    proxy_pool: ProxyPool | None = None,
) -> CrawlerWorker:
    if settings.bot_pk is None:
        raise CrawlerConfigurationError("BOT_PK is required to build a crawler worker")
    if not INSTAGRAM_COOKIES:
        raise CrawlerConfigurationError("INSTAGRAM_COOKIES is required to start a worker")

    endpoint: ProxyEndpoint | None = None
    if proxy_pool is not None:
        endpoint = proxy_pool.assign(settings.bot_pk, now=0)
        if endpoint is None:
            raise CrawlerConfigurationError("no proxy endpoint is currently available")
    proxy_url = endpoint.url if endpoint is not None else settings.proxy_url
    proxy_alias = (
        endpoint.alias
        if endpoint is not None
        else settings.proxy_alias or ("configured" if proxy_url else None)
    )
    holder: dict[str, CrawlerWorker] = {}
    leased_collector = LeasedWebCollector(
        recovery_dir=settings.staging_dir / 'recovery',
        worker_getter=lambda: holder["worker"],
        cookie_header=INSTAGRAM_COOKIES,
        user_agent=USER_AGENT,
        proxy_url=proxy_url,
        page_delay_seconds=settings.request_delay_seconds,
    )

    def proxy_failure(alias: str, until: int) -> None:
        if proxy_pool is not None:
            proxy_pool.cooldown(alias, until=until)

    worker = CrawlerWorker(
        store=store,
        staging=FileStagingStore(settings.staging_dir),
        collector_factory=leased_collector.for_claim,
        worker_id=settings.worker_id,
        bot_pk=settings.bot_pk,
        lease_seconds=settings.lease_seconds,
        max_attempts=settings.max_attempts,
        retry_base_seconds=settings.retry_base_seconds,
        request_delay_seconds=settings.request_delay_seconds,
        request_jitter_fraction=settings.request_jitter_fraction,
        rate_limit_cooldown_seconds=settings.rate_limit_cooldown_seconds,
        proxy_alias=proxy_alias,
        proxy_failure=proxy_failure if proxy_pool is not None else None,
    )
    holder["worker"] = worker
    return worker
