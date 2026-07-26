"""Compatibility export for the former crawler prototype module."""

from .worker import CrawlerWorker

Crawler = CrawlerWorker

__all__ = ["Crawler", "CrawlerWorker"]
