import unittest
import uuid

try:
    import fakeredis
except ModuleNotFoundError:
    fakeredis = None

from bot.crawler.models import FailureCategory, RunState, TargetState, WorkerStatus
from bot.crawler.redis_store import RedisCrawlerStore
from bot.crawler.scheduler import CrawlScheduler


@unittest.skipIf(fakeredis is None, "install bot/requirments-dev.txt")
class RedisCrawlerStoreTests(unittest.TestCase):
    def setUp(self):
        client = fakeredis.FakeRedis(decode_responses=True)
        self.store = RedisCrawlerStore(client, f"test:crawler:{uuid.uuid4().hex}")
        self.scheduler = CrawlScheduler(self.store)

    def test_real_adapter_deduplicates_claims_and_reclaims_lease(self):
        run = self.scheduler.create_run(["1"], 0, now=100)
        self.assertFalse(self.store.enqueue_target(run.run_id, "1", 0, None, now=101))
        first = self.store.claim_target("worker-a", 1, now=200)
        self.assertIsNotNone(first)
        self.assertIsNone(self.store.claim_target("worker-b", 1, now=201))
        self.assertEqual(self.store.reclaim_expired_leases(now=1_200), 1)
        second = self.store.claim_target("worker-b", 1, now=1_201)
        self.assertEqual(second.attempt, 2)

    def test_real_adapter_stages_reserves_and_completes_import(self):
        run = self.scheduler.create_run(["1"], 0, now=100)
        claim = self.store.claim_target("worker", 10, now=101)
        self.assertTrue(
            self.store.stage_target(claim, "C:/staged/one.json", "a" * 64, now=102)
        )
        self.assertTrue(self.store.acquire_importer("importer", 10, now=103))
        self.assertEqual(self.store.sync_snapshot_clock(500), 500)
        import_claim = self.store.claim_import("importer", 10, now=104)
        import_id, snapshot_at = self.store.reserve_snapshot_identity(
            import_claim, now=104
        )
        self.assertEqual(snapshot_at, 501)
        self.assertEqual(import_id, "instagram-1-501")
        self.assertTrue(
            self.store.record_final_artifact(import_claim, "C:/final/one.json")
        )
        self.assertTrue(
            self.store.complete_import(import_claim, "b" * 64, now=105)
        )
        self.assertEqual(
            self.store.get_target(run.run_id, "1").state,
            TargetState.IMPORTED,
        )

    def test_real_adapter_retry_bot_lock_events_and_metrics(self):
        run = self.scheduler.create_run(["1"], 0, now=100)
        claim = self.store.claim_target("worker", 10, now=101)
        self.store.fail_target(
            claim,
            FailureCategory.TRANSIENT_NETWORK,
            "timeout",
            retry_at=200,
            now=102,
        )
        self.assertEqual(self.store.release_due_retries(now=199), 0)
        self.assertEqual(self.store.release_due_retries(now=200), 1)
        self.assertTrue(self.store.acquire_bot_session("999", "worker", 10, now=200))
        self.assertFalse(self.store.acquire_bot_session("999", "other", 10, now=201))
        self.assertTrue(self.store.release_bot_session("999", "worker"))
        self.store.heartbeat_worker(
            WorkerStatus("worker", "999", "idle", 200)
        )
        self.store.append_event({"event": "one"}, max_events=2)
        self.store.append_event({"event": "two"}, max_events=2)
        self.store.append_event({"event": "three"}, max_events=2)
        self.assertEqual(len(self.store.recent_events(limit=10)), 2)
        self.assertEqual(self.store.queue_metrics()["workers"], 1)
        self.assertEqual(self.store.get_run(run.run_id).state, RunState.RUNNING)


if __name__ == "__main__":
    unittest.main()
