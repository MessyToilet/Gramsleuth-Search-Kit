import os
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from bot.crawler.config import CrawlerConfigurationError, CrawlerSettings
from bot.crawler.models import FailureCategory, RunState, TargetState
from bot.crawler.redis_store import InMemoryCrawlerStore
from bot.crawler.scheduler import CrawlScheduler, normalize_seed_ids, parse_seed_file


def bundle(subject_id: str, following: tuple[str, ...], followers: tuple[str, ...]):
    def user(user_id: str):
        return {"id": user_id, "username": f"user_{user_id}", "name": None}

    return {
        "subject": user(subject_id),
        "following": {"complete": True, "users": [user(value) for value in following]},
        "followers": {"complete": True, "users": [user(value) for value in followers]},
    }


class CrawlerConfigurationTests(unittest.TestCase):
    def test_settings_validate_and_redact_secret_urls(self):
        values = {
            "CRAWLER_REDIS_URL": "rediss://redis-user:redis-pass@example.com:6380/2",
            "CRAWLER_WORKER_ID": "worker-1",
            "BOT_PK": "12345678901234567890",
            "GRAMSLEUTH_API_BASE_URL": "https://api-user:api-pass@example.test",
            "GRAMSLEUTH_API_KEY": "secret-key",
            "CRAWLER_PROXY_URL": "http://proxy-user:proxy-pass@proxy.test:8080",
        }
        with patch.dict(os.environ, values, clear=True):
            settings = CrawlerSettings.from_env(require_worker_credentials=True)

        summary = settings.public_summary()
        serialized = repr(summary)
        self.assertNotIn("redis-pass", serialized)
        self.assertNotIn("api-pass", serialized)
        self.assertNotIn("proxy-pass", serialized)
        self.assertNotIn("secret-key", serialized)
        self.assertEqual(summary["botPk"], "12345678901234567890")

    def test_settings_reject_heartbeat_not_below_lease(self):
        with patch.dict(
            os.environ,
            {
                "CRAWLER_LEASE_SECONDS": "10",
                "CRAWLER_HEARTBEAT_SECONDS": "10",
            },
            clear=True,
        ):
            with self.assertRaises(CrawlerConfigurationError):
                CrawlerSettings.from_env()

    def test_settings_require_tls_for_remote_coordination(self):
        with patch.dict(
            os.environ,
            {"CRAWLER_REDIS_URL": "redis://redis.example:6379/0"},
            clear=True,
        ):
            with self.assertRaises(CrawlerConfigurationError):
                CrawlerSettings.from_env()
        with patch.dict(
            os.environ,
            {
                "CRAWLER_REDIS_URL": "rediss://redis.example:6380/0",
                "GRAMSLEUTH_API_BASE_URL": "http://api.example:3000",
            },
            clear=True,
        ):
            with self.assertRaises(CrawlerConfigurationError):
                CrawlerSettings.from_env()

    def test_settings_allow_explicit_isolated_network_hosts(self):
        with patch.dict(
            os.environ,
            {
                "CRAWLER_REDIS_URL": "redis://redis:6379/0",
                "GRAMSLEUTH_API_BASE_URL": "http://backend:3000",
                "CRAWLER_PLAINTEXT_HOST_ALLOWLIST": "redis,backend",
            },
            clear=True,
        ):
            settings = CrawlerSettings.from_env()

        self.assertEqual(settings.plaintext_host_allowlist, ("backend", "redis"))
        self.assertEqual(
            settings.public_summary()["plaintextHostAllowlist"],
            ["backend", "redis"],
        )

    def test_settings_reject_malformed_plaintext_allowlist(self):
        with patch.dict(
            os.environ,
            {"CRAWLER_PLAINTEXT_HOST_ALLOWLIST": "redis,https://backend"},
            clear=True,
        ):
            with self.assertRaises(CrawlerConfigurationError):
                CrawlerSettings.from_env()


class CrawlerSchedulerTests(unittest.TestCase):
    def setUp(self):
        self.store = InMemoryCrawlerStore()
        self.scheduler = CrawlScheduler(self.store)

    def test_seed_normalization_and_file_parsing_preserve_string_ids(self):
        self.assertEqual(normalize_seed_ids(["001", "2", "001"]), ("001", "2"))
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "seeds.txt"
            path.write_text("# roots\n001\n\n2\n001\n", encoding="utf-8")
            self.assertEqual(parse_seed_file(path), ("001", "2"))
            path.write_text("Instagram ID\n", encoding="utf-8")
            with self.assertRaises(ValueError):
                parse_seed_file(path)

    def test_concurrent_discovery_enqueues_one_target(self):
        run = self.scheduler.create_run(["1"], 1, now=100)
        with ThreadPoolExecutor(max_workers=8) as executor:
            results = list(
                executor.map(
                    lambda _: self.store.enqueue_target(
                        run.run_id, "2", 1, "1", now=101
                    ),
                    range(32),
                )
            )
        self.assertEqual(sum(results), 1)
        self.assertEqual(len(self.store.list_targets(run.run_id)), 2)

    def test_claim_lease_retry_and_reclaim_are_visible(self):
        run = self.scheduler.create_run(["1"], 0, now=100)
        claim = self.store.claim_target("worker-a", 10, now=200)
        self.assertIsNotNone(claim)
        assert claim is not None
        self.assertIsNone(self.store.claim_target("worker-b", 10, now=201))
        self.assertTrue(self.store.renew_lease(claim, 10, now=205))
        self.assertEqual(self.store.reclaim_expired_leases(now=10_204), 0)
        self.assertEqual(self.store.reclaim_expired_leases(now=10_205), 1)

        reclaimed = self.store.claim_target("worker-b", 10, now=10_206)
        self.assertIsNotNone(reclaimed)
        assert reclaimed is not None
        self.assertEqual(reclaimed.attempt, 2)
        self.assertTrue(
            self.store.fail_target(
                reclaimed,
                FailureCategory.TRANSIENT_NETWORK,
                "temporary",
                retry_at=20_000,
                now=10_207,
            )
        )
        self.assertEqual(self.store.counts(run.run_id), {"retry_wait": 1})
        self.assertEqual(self.store.release_due_retries(now=19_999), 0)
        self.assertEqual(self.store.release_due_retries(now=20_000), 1)
        self.assertEqual(self.store.counts(run.run_id), {"queued": 1})

    def test_depth_discovery_is_bounded_and_deduplicated(self):
        run = self.scheduler.create_run(["1", "2"], 1, now=100)
        added = self.scheduler.discover_from_bundle(
            run.run_id,
            "1",
            0,
            bundle("1", ("2", "3"), ("3", "4")),
            now=101,
        )
        self.assertEqual(added, 2)
        self.assertEqual(
            [(target.target_id, target.depth) for target in self.store.list_targets(run.run_id)],
            [("1", 0), ("2", 0), ("3", 1), ("4", 1)],
        )
        self.assertEqual(
            self.scheduler.discover_from_bundle(
                run.run_id, "3", 1, bundle("3", ("5",), ()), now=102
            ),
            0,
        )

    def test_claims_do_not_cross_a_breadth_first_depth_barrier(self):
        run = self.scheduler.create_run(["1", "2"], 2, now=100)
        first = self.store.claim_target("worker-a", 10, now=101)
        second = self.store.claim_target("worker-b", 10, now=102)
        self.assertEqual({first.target_id, second.target_id}, {"1", "2"})
        self.scheduler.discover_from_bundle(
            run.run_id,
            first.target_id,
            0,
            bundle(first.target_id, ("3",), ()),
            now=103,
        )
        self.store.fail_target(
            first,
            FailureCategory.TARGET_UNAVAILABLE,
            "finished for barrier test",
            now=104,
        )

        self.assertIsNone(self.store.claim_target("worker-c", 10, now=105))

        self.store.fail_target(
            second,
            FailureCategory.TARGET_UNAVAILABLE,
            "finished for barrier test",
            now=106,
        )
        next_depth = self.store.claim_target("worker-c", 10, now=107)
        self.assertIsNotNone(next_depth)
        self.assertEqual(next_depth.target_id, "3")
        self.assertEqual(next_depth.depth, 1)

    def test_pause_resume_cancel_and_completion(self):
        run = self.scheduler.create_run(["1"], 0, now=100)
        self.scheduler.pause(run.run_id, now=101)
        self.assertIsNone(self.store.claim_target("worker", 10, now=102))
        self.scheduler.resume(run.run_id, now=103)
        claim = self.store.claim_target("worker", 10, now=104)
        self.assertIsNotNone(claim)
        assert claim is not None
        self.store.fail_target(
            claim,
            FailureCategory.TARGET_UNAVAILABLE,
            "not available",
            now=105,
        )
        self.assertTrue(self.scheduler.finish_if_idle(run.run_id, now=106))
        self.assertEqual(self.store.get_run(run.run_id).state, RunState.COMPLETED)

        cancelled = self.scheduler.create_run(["2"], 0, now=200)
        self.scheduler.cancel(cancelled.run_id, now=201)
        self.assertEqual(
            self.store.get_target(cancelled.run_id, "2").state,
            TargetState.CANCELLED,
        )

    def test_event_history_is_capped_and_metrics_are_bounded(self):
        self.store.append_event({"event": "one"}, max_events=2)
        self.store.append_event({"event": "two"}, max_events=2)
        self.store.append_event({"event": "three"}, max_events=2)

        self.assertEqual(
            [event["event"] for event in self.store.recent_events(limit=10)],
            ["three", "two"],
        )
        metrics = self.store.queue_metrics()
        self.assertEqual(metrics["workers"], 0)
        self.assertIsNone(metrics["lastSnapshotAt"])


if __name__ == "__main__":
    unittest.main()
