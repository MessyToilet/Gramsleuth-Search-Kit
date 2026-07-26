import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import Mock

import requests

from bot.crawler.models import TargetState
from bot.crawler.redis_store import InMemoryCrawlerStore
from bot.crawler.scheduler import CrawlScheduler
from bot.crawler.staging import FileStagingStore, StagingError
from bot.crawler.worker import CrawlerWorker


def complete_bundle(subject_id="1"):
    return {
        "subject": {"id": subject_id, "username": "subject", "name": "Subject"},
        "following": {
            "complete": True,
            "users": [{"id": "2", "username": "a", "name": "A"}],
        },
        "followers": {
            "complete": True,
            "users": [{"id": "3", "username": "b", "name": "B"}],
        },
    }


class FakeCollector:
    def __init__(self, result=None, error=None, callback=None):
        self.result = result
        self.error = error
        self.callback = callback
        self.calls = 0

    def collect(self, user_id):
        self.calls += 1
        if self.callback is not None:
            self.callback()
        if self.error is not None:
            raise self.error
        return self.result


class CrawlerWorkerTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.staging = FileStagingStore(Path(self.directory.name))
        self.store = InMemoryCrawlerStore()
        self.scheduler = CrawlScheduler(self.store)
        self.now = 1_000

    def worker(self, collector, **overrides):
        options = {
            "store": self.store,
            "staging": self.staging,
            "collector_factory": lambda _claim: collector,
            "worker_id": "worker-1",
            "bot_pk": "999",
            "lease_seconds": 10,
            "max_attempts": 3,
            "retry_base_seconds": 1,
            "clock": lambda: self.now,
            "logger": Mock(),
        }
        options.update(overrides)
        return CrawlerWorker(**options)

    def test_worker_stages_complete_bundle_and_heartbeat(self):
        run = self.scheduler.create_run(["1"], 0, now=self.now)
        collector = FakeCollector(complete_bundle())
        worker = self.worker(collector)

        self.assertTrue(worker.run_once())

        target = self.store.get_target(run.run_id, "1")
        self.assertEqual(target.state, TargetState.STAGED)
        self.assertTrue(Path(target.artifact_path).exists())
        artifact = self.staging.load(
            Path(target.artifact_path), expected_checksum=target.artifact_checksum
        )
        self.assertEqual(artifact.bundle, complete_bundle())
        self.assertEqual(self.store.list_workers()[0].state, "idle")

    def test_worker_reuses_artifact_after_expired_lease(self):
        run = self.scheduler.create_run(["1"], 0, now=100)
        abandoned = self.store.claim_target("dead-worker", 1, now=100)
        self.assertIsNotNone(abandoned)
        self.staging.stage(abandoned, complete_bundle(), collected_at=101)
        self.now = 1_100
        collector = FakeCollector(error=AssertionError("must not recollect"))

        self.assertTrue(self.worker(collector).run_once())

        self.assertEqual(collector.calls, 0)
        self.assertEqual(
            self.store.get_target(run.run_id, "1").state,
            TargetState.STAGED,
        )

    def test_transient_failure_waits_then_retries(self):
        run = self.scheduler.create_run(["1"], 0, now=self.now)
        worker = self.worker(FakeCollector(error=requests.Timeout("timeout")))

        self.assertTrue(worker.run_once())
        target = self.store.get_target(run.run_id, "1")
        self.assertEqual(target.state, TargetState.RETRY_WAIT)
        self.assertEqual(target.last_error_category.value, "transient_network")
        self.assertEqual(self.store.release_due_retries(now=1_999), 0)
        self.assertEqual(self.store.release_due_retries(now=2_000), 1)

    def test_terminal_attempt_never_stages_incomplete_data(self):
        run = self.scheduler.create_run(["1"], 0, now=self.now)
        incomplete = complete_bundle()
        incomplete["followers"]["complete"] = False
        worker = self.worker(FakeCollector(incomplete), max_attempts=1)

        self.assertTrue(worker.run_once())

        target = self.store.get_target(run.run_id, "1")
        self.assertEqual(target.state, TargetState.FAILED)
        self.assertEqual(target.last_error_category.value, "staging_error")
        self.assertIsNone(self.staging.find(run.run_id, "1"))

    def test_authentication_failure_disables_worker(self):
        run = self.scheduler.create_run(["1"], 0, now=self.now)
        response = requests.Response()
        response.status_code = 401
        error = requests.HTTPError(response=response)
        worker = self.worker(FakeCollector(error=error))

        self.assertTrue(worker.run_once())

        self.assertTrue(worker.disabled)
        self.assertEqual(
            self.store.get_target(run.run_id, "1").last_error_category.value,
            "auth_expired",
        )
        self.assertEqual(self.store.list_workers()[0].state, "disabled")

    def test_cancellation_after_collection_prevents_staging(self):
        run = self.scheduler.create_run(["1"], 0, now=self.now)
        collector = FakeCollector(
            complete_bundle(), callback=lambda: self.scheduler.cancel(run.run_id)
        )
        worker = self.worker(collector)

        self.assertTrue(worker.run_once())

        target = self.store.get_target(run.run_id, "1")
        self.assertEqual(target.state, TargetState.CANCELLED)
        self.assertIsNone(self.staging.find(run.run_id, "1"))

    def test_staging_detects_checksum_tampering(self):
        run = self.scheduler.create_run(["1"], 0, now=self.now)
        claim = self.store.claim_target("worker", 10, now=self.now)
        artifact = self.staging.stage(claim, complete_bundle(), collected_at=self.now)
        artifact.path.write_text("{}", encoding="utf-8")

        with self.assertRaises(StagingError):
            self.staging.load(artifact.path, expected_checksum=artifact.checksum)

    def test_same_bot_session_cannot_be_used_by_two_workers(self):
        run = self.scheduler.create_run(["1", "2"], 0, now=self.now)
        first = self.worker(FakeCollector(complete_bundle("1")))
        second = CrawlerWorker(
            store=self.store,
            staging=self.staging,
            collector_factory=lambda _claim: FakeCollector(complete_bundle("2")),
            worker_id="worker-2",
            bot_pk="999",
            lease_seconds=10,
            clock=lambda: self.now,
            logger=Mock(),
        )

        self.assertTrue(first.run_once())
        self.assertFalse(second.run_once())
        first.close()
        self.assertTrue(second.run_once())
        self.assertEqual(self.store.counts(run.run_id), {"staged": 2})

    def test_rate_limit_places_worker_and_target_in_long_cooldown(self):
        run = self.scheduler.create_run(["1"], 0, now=self.now)
        response = requests.Response()
        response.status_code = 429
        worker = self.worker(
            FakeCollector(error=requests.HTTPError(response=response)),
            rate_limit_cooldown_seconds=900,
        )

        self.assertTrue(worker.run_once())

        target = self.store.get_target(run.run_id, "1")
        self.assertEqual(target.state, TargetState.RETRY_WAIT)
        self.assertEqual(worker.cooldown_until, 901_000)
        self.assertFalse(worker.run_once())

    def test_multiple_workers_collect_distinct_targets_once(self):
        seed_ids = [str(value) for value in range(1, 21)]
        run = self.scheduler.create_run(seed_ids, 0, now=self.now)

        class PerTargetCollector:
            def collect(self, user_id):
                return complete_bundle(user_id)

        workers = [
            CrawlerWorker(
                store=self.store,
                staging=self.staging,
                collector_factory=lambda _claim: PerTargetCollector(),
                worker_id=f"worker-{index}",
                bot_pk=f"99{index}",
                lease_seconds=10,
                clock=lambda: self.now,
                logger=Mock(),
            )
            for index in range(4)
        ]

        def drain(worker):
            completed = 0
            while worker.run_once():
                completed += 1
            worker.close()
            return completed

        with ThreadPoolExecutor(max_workers=4) as executor:
            completed = sum(executor.map(drain, workers))

        self.assertEqual(completed, 20)
        targets = self.store.list_targets(run.run_id)
        self.assertTrue(
            all(target.state is TargetState.STAGED for target in targets),
            [
                (
                    target.target_id,
                    target.state.value,
                    target.last_error_category.value if target.last_error_category else None,
                    target.last_error_message,
                )
                for target in targets
            ],
        )
        self.assertTrue(all(target.attempt_count == 1 for target in targets))


if __name__ == "__main__":
    unittest.main()
