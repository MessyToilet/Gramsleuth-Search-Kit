"""Sticky proxy assignment with credential-safe status and cooldown."""

from __future__ import annotations

from dataclasses import dataclass
from urllib.parse import urlsplit

from .config import redact_url


@dataclass(frozen=True, slots=True)
class ProxyEndpoint:
    alias: str
    url: str

    def __post_init__(self) -> None:
        if not self.alias or any(character.isspace() for character in self.alias):
            raise ValueError("proxy alias must be nonempty and contain no whitespace")
        parsed = urlsplit(self.url)
        if parsed.scheme not in {"http", "https"} or not parsed.hostname:
            raise ValueError("proxy URL must use http:// or https://")

    def public_summary(self) -> dict[str, str]:
        return {"alias": self.alias, "url": redact_url(self.url)}


class ProxyPool:
    def __init__(self, endpoints: list[ProxyEndpoint]) -> None:
        aliases = [endpoint.alias for endpoint in endpoints]
        if len(set(aliases)) != len(aliases):
            raise ValueError("proxy aliases must be unique")
        self._endpoints = {endpoint.alias: endpoint for endpoint in endpoints}
        self._assignments: dict[str, str] = {}
        self._cooldowns: dict[str, int] = {}

    def assign(self, bot_pk: str, *, now: int) -> ProxyEndpoint | None:
        assigned_alias = self._assignments.get(bot_pk)
        if assigned_alias is not None and self._cooldowns.get(assigned_alias, 0) <= now:
            return self._endpoints[assigned_alias]
        available = sorted(
            (
                endpoint
                for endpoint in self._endpoints.values()
                if self._cooldowns.get(endpoint.alias, 0) <= now
            ),
            key=lambda endpoint: endpoint.alias,
        )
        if not available:
            return None
        used = set(self._assignments.values())
        endpoint = next(
            (candidate for candidate in available if candidate.alias not in used),
            available[0],
        )
        self._assignments[bot_pk] = endpoint.alias
        return endpoint

    def cooldown(self, alias: str, *, until: int) -> None:
        if alias not in self._endpoints:
            raise KeyError(f"proxy alias {alias} was not found")
        self._cooldowns[alias] = max(self._cooldowns.get(alias, 0), until)
        for bot_pk, assigned in list(self._assignments.items()):
            if assigned == alias:
                del self._assignments[bot_pk]

    def summaries(self) -> list[dict[str, object]]:
        return [
            {
                **endpoint.public_summary(),
                "cooldownUntil": self._cooldowns.get(endpoint.alias),
            }
            for endpoint in sorted(self._endpoints.values(), key=lambda item: item.alias)
        ]
