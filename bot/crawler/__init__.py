"""Redis-backed Gramsleuth crawler package."""

import os

from dotenv import load_dotenv

from .config import CrawlerConfigurationError, CrawlerSettings

load_dotenv()

# Temporary compatibility exports for the legacy prototype. Runtime code uses
# CrawlerSettings and CRAWLER_REDIS_URL instead.
HOSTNAME = os.getenv("HOSTNAME", "")
PORT = os.getenv("REDIS_PORT", "")
BOT_PK = os.getenv("BOT_PK")

__all__ = ["BOT_PK", "CrawlerConfigurationError", "CrawlerSettings", "HOSTNAME", "PORT"]
