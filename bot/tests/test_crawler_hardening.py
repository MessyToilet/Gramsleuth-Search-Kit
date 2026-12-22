import tempfile
import unittest
import unittest.mock
from pathlib import Path
from unittest.mock import Mock

from bot.crawler.backend_client import BackendImportResult
from bot.crawler.importer import ImportCoordinator
from bot.crawler.models import RunState, TargetState
from bot.crawler.redis_store import InMemoryCrawlerStore
from bot.crawler.retention import ArtifactRetention
from bot.crawler.scheduler import CrawlScheduler
from bot.crawler.staging import FileStagingStore
from bot.crawler.worker import CrawlerWorker


def bundle(subject_id="1"):
    return {
        "subject": {"id": subject_id, "username": f"user_{subject_id}", "name": None},
        "following": {"complete": True, "users": []},
        "followers": {"complete": True, "users": []},
    }


class Collector:
    def collect(self, user_id):
        return bundle(user_id)


class FakeBackend:
    def __init__(self):
        self.snapshots = []

    def ready(self):
        return True

    def get_import_state(self):
        return None

    def import_snapshot(self, snapshot):
        self.snapshots.append(snapshot)
        return BackendImportResult(
            status="imported",
            import_id=snapshot["importId"],
            payload_hash="a" * 64,
            request_id="request",
        )


class CoordinationFailureStore(InMemoryCrawlerStore):
    def stage_target(self, *args, **kwargs):
        raise ConnectionError("Redis unavailable")


class DiskFailureStaging(FileStagingStore):
    def stage(self, *args, **kwargs):
        raise OSError("disk full")


@unittest.mock.patch.dict("os.environ", GRAMSLEUTH_CONVEX_SITE_URL="", GRAMSLEUTH_CONVEX_TOKEN="")
class CrawlerHardeningTests(unittest.TestCase):
    def test_coordination_outage_leaves_durable_artifact_and_lease(self):
        with tempfile.TemporaryDirectory() as directory:
            store = CoordinationFailureStore()
            run = CrawlScheduler(store).create_run(["1"], 0, now=100)
            staging = FileStagingStore(Path(directory))
            worker = CrawlerWorker(
                store=store,
                staging=staging,
                collector_factory=lambda _claim: Collector(),
                worker_id="worker",
                bot_pk="999",
                lease_seconds=10,
                clock=lambda: 100,
                logger=Mock(),
            )

            with self.assertRaises(ConnectionError):
                worker.run_once()

            self.assertIsNotNone(staging.find(run.run_id, "1"))
            self.assertEqual(
                store.get_target(run.run_id, "1").state,
                TargetState.COLLECTING,
            )

    def test_disk_failure_is_visible_and_retryable(self):
        with tempfile.TemporaryDirectory() as directory:
            store = InMemoryCrawlerStore()
            run = CrawlScheduler(store).create_run(["1"], 0, now=100)
            worker = CrawlerWorker(
                store=store,
                staging=DiskFailureStaging(Path(directory)),
                collector_factory=lambda _claim: Collector(),
                worker_id="worker",
                bot_pk="999",
                lease_seconds=10,
                retry_base_seconds=1,
                clock=lambda: 100,
                logger=Mock(),
            )

            self.assertTrue(worker.run_once())

            target = store.get_target(run.run_id, "1")
            self.assertEqual(target.state, TargetState.RETRY_WAIT)
            self.assertEqual(target.last_error_category.value, "staging_error")

    def test_importer_takeover_reuses_reserved_identity(self):
        with tempfile.TemporaryDirectory() as directory:
            now = 100
            store = InMemoryCrawlerStore()
            run = CrawlScheduler(store).create_run(["1"], 0, now=now)
            staging = FileStagingStore(Path(directory))
            worker = CrawlerWorker(
                store=store,
                staging=staging,
                collector_factory=lambda _claim: Collector(),
                worker_id="worker",
                bot_pk="999",
                lease_seconds=1,
                clock=lambda: now,
                logger=Mock(),
            )
            self.assertTrue(worker.run_once())
            first_backend = FakeBackend()
            first = ImportCoordinator(
                store=store,
                staging=staging,
                backend=first_backend,
                coordinator_id="first",
                lease_seconds=1,
                clock=lambda: now,
                logger=Mock(),
            )
            self.assertTrue(first.initialize())
            claim = store.claim_import("first", 1, now=now)
            import_id, snapshot_at = store.reserve_snapshot_identity(claim, now=now)
            staged = staging.load(
                Path(claim.artifact_path), expected_checksum=claim.artifact_checksum
            )
            finalized = staging.finalize(
                staged,
                run_id=run.run_id,
                target_id="1",
                import_id=import_id,
                snapshot_at=snapshot_at,
            )
            store.record_final_artifact(claim, str(finalized.path))

            now = 1_100
            second_backend = FakeBackend()
            second = ImportCoordinator(
                store=store,
                staging=staging,
                backend=second_backend,
                coordinator_id="second",
                lease_seconds=1,
                clock=lambda: now,
                logger=Mock(),
            )
            self.assertTrue(second.run_once())

            self.assertEqual(second_backend.snapshots[0]["importId"], import_id)
            self.assertEqual(second_backend.snapshots[0]["snapshotAt"], snapshot_at)
            self.assertEqual(store.get_target(run.run_id, "1").state, TargetState.IMPORTED)

    def test_retention_is_dry_run_first_and_only_removes_imported_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            store = InMemoryCrawlerStore()
            scheduler = CrawlScheduler(store)
            run = scheduler.create_run(["1", "2"], 0, now=100)
            imported = store.get_target(run.run_id, "1")
            pending = store.get_target(run.run_id, "2")
            imported.state = TargetState.IMPORTED
            pending.state = TargetState.FAILED
            imported_file = root / "final" / run.run_id / "one.json"
            pending_file = root / "staged" / run.run_id / "two.json"
            imported_file.parent.mkdir(parents=True)
            pending_file.parent.mkdir(parents=True)
            imported_file.write_text("imported", encoding="utf-8")
            pending_file.write_text("pending", encoding="utf-8")
            imported.final_path = str(imported_file)
            pending.artifact_path = str(pending_file)
            store.set_run_state(run.run_id, RunState.COMPLETED, now=200)
            retention = ArtifactRetention(store, root)

            candidates = retention.plan(older_than_days=0, now=201)

            self.assertEqual([item.path for item in candidates], [str(imported_file)])
            self.assertTrue(imported_file.exists())
            result = retention.apply(candidates)
            self.assertEqual(result["removed"], 1)
            self.assertFalse(imported_file.exists())
            self.assertTrue(pending_file.exists())


if __name__ == "__main__":
    unittest.main()
