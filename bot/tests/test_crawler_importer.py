import hashlib
import tempfile
import unittest
import unittest.mock
from pathlib import Path
from unittest.mock import Mock

from bot.crawler.backend_client import (
    BackendImportResult,
    BackendRejected,
    BackendUnavailable,
    GramsleuthBackendClient,
    ImportOrderConflict,
)
from bot.crawler.importer import ImportCoordinator
from bot.crawler.models import RunState, TargetState
from bot.crawler.redis_store import InMemoryCrawlerStore
from bot.crawler.scheduler import CrawlScheduler
from bot.crawler.staging import FileStagingStore
from bot.crawler.worker import CrawlerWorker


def bundle(subject_id, following=(), followers=()):
    def user(user_id):
        return {"id": user_id, "username": f"user_{user_id}", "name": None}

    return {
        "subject": user(subject_id),
        "following": {"complete": True, "users": [user(value) for value in following]},
        "followers": {"complete": True, "users": [user(value) for value in followers]},
    }


class MappingCollector:
    def __init__(self, bundles):
        self.bundles = bundles

    def collect(self, user_id):
        return self.bundles[user_id]


class FakeBackend:
    def __init__(self, watermark=None, effects=None):
        self.watermark = watermark
        self.effects = list(effects or [])
        self.snapshots = []

    def ready(self):
        return True

    def get_import_state(self):
        return self.watermark

    def import_snapshot(self, snapshot):
        self.snapshots.append(snapshot)
        if self.effects:
            effect = self.effects.pop(0)
            if isinstance(effect, Exception):
                raise effect
            status = effect
        else:
            status = "imported"
        encoded = repr(snapshot).encode("utf-8")
        return BackendImportResult(
            status=status,
            import_id=snapshot["importId"],
            payload_hash=hashlib.sha256(encoded).hexdigest(),
            request_id="request-1",
        )


@unittest.mock.patch.dict("os.environ", GRAMSLEUTH_CONVEX_SITE_URL="", GRAMSLEUTH_CONVEX_TOKEN="")
class ImportCoordinatorTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.staging = FileStagingStore(Path(self.directory.name))
        self.store = InMemoryCrawlerStore()
        self.scheduler = CrawlScheduler(self.store)
        self.now = 1_000

    def stage_run(self, seeds, max_depth, bundles):
        run = self.scheduler.create_run(seeds, max_depth, now=self.now)
        collector = MappingCollector(bundles)
        worker = CrawlerWorker(
            store=self.store,
            staging=self.staging,
            collector_factory=lambda _claim: collector,
            worker_id="worker",
            bot_pk="999",
            lease_seconds=10,
            clock=lambda: self.now,
            logger=Mock(),
        )
        for _ in seeds:
            self.assertTrue(worker.run_once())
        return run

    def coordinator(self, backend, coordinator_id="importer"):
        return ImportCoordinator(
            store=self.store,
            staging=self.staging,
            backend=backend,
            coordinator_id=coordinator_id,
            lease_seconds=10,
            retry_base_seconds=1,
            clock=lambda: self.now,
            logger=Mock(),
        )

    def test_import_finalizes_monotonically_and_expands_after_success(self):
        run = self.stage_run(
            ["1"],
            1,
            {"1": bundle("1", following=("2",), followers=("3",))},
        )
        backend = FakeBackend(watermark=5_000)
        coordinator = self.coordinator(backend)

        self.assertTrue(coordinator.run_once())

        target = self.store.get_target(run.run_id, "1")
        self.assertEqual(target.state, TargetState.IMPORTED)
        self.assertEqual(target.snapshot_at, 5_001)
        self.assertTrue(Path(target.final_path).exists())
        self.assertEqual(
            [(item.target_id, item.depth) for item in self.store.list_targets(run.run_id)],
            [("1", 0), ("2", 1), ("3", 1)],
        )
        self.assertEqual(self.store.get_run(run.run_id).state, RunState.RUNNING)

    def test_two_staged_targets_receive_strictly_increasing_timestamps(self):
        run = self.stage_run(
            ["1", "2"],
            0,
            {"1": bundle("1"), "2": bundle("2")},
        )
        backend = FakeBackend(watermark=999)
        coordinator = self.coordinator(backend)

        self.assertTrue(coordinator.run_once())
        self.assertTrue(coordinator.run_once())

        self.assertEqual(
            [snapshot["snapshotAt"] for snapshot in backend.snapshots],
            [1_000, 1_001],
        )
        self.assertEqual(self.store.get_run(run.run_id).state, RunState.COMPLETED)

    def test_backend_retry_blocks_later_import_and_reuses_payload(self):
        run = self.stage_run(
            ["1", "2"],
            0,
            {"1": bundle("1"), "2": bundle("2")},
        )
        backend = FakeBackend(
            effects=[BackendUnavailable("timeout after send"), "replayed", "imported"]
        )
        coordinator = self.coordinator(backend)

        self.assertTrue(coordinator.run_once())
        first_target = next(
            target
            for target in self.store.list_targets(run.run_id)
            if target.snapshot_at is not None
        )
        self.assertEqual(first_target.state, TargetState.STAGED)
        self.now = 1_999
        self.assertFalse(coordinator.run_once())
        self.assertEqual(len(backend.snapshots), 1)
        self.now = 2_000
        self.assertTrue(coordinator.run_once())
        self.assertEqual(backend.snapshots[0], backend.snapshots[1])
        self.assertTrue(coordinator.run_once())
        self.assertEqual(
            [snapshot["snapshotAt"] for snapshot in backend.snapshots],
            [1_000, 1_000, 2_000],
        )

    def test_import_conflict_pauses_run(self):
        run = self.stage_run(["1"], 0, {"1": bundle("1")})
        backend = FakeBackend(
            effects=[
                ImportOrderConflict(
                    "not newer than watermark",
                    status=409,
                    code="snapshot_conflict",
                )
            ]
        )
        coordinator = self.coordinator(backend)

        self.assertTrue(coordinator.run_once())

        self.assertEqual(self.store.get_run(run.run_id).state, RunState.PAUSED)
        target = self.store.get_target(run.run_id, "1")
        self.assertEqual(target.state, TargetState.FAILED)
        self.assertEqual(target.last_error_category.value, "import_order_conflict")

    def test_only_one_importer_leader_is_active(self):
        first = self.coordinator(FakeBackend(), "first")
        second = self.coordinator(FakeBackend(), "second")
        self.assertTrue(first.initialize())
        self.assertFalse(second.initialize())
        first.close()
        self.assertTrue(second.initialize())


class BackendClientTests(unittest.TestCase):
    def response(self, status, body, request_id="request-id"):
        response = Mock()
        response.status_code = status
        response.json.return_value = body
        response.headers = {"X-Request-Id": request_id}
        return response

    def test_client_reads_watermark_and_import_result(self):
        session = Mock()
        session.request.side_effect = [
            self.response(200, {"status": "ready", "provider": "sqlite"}),
            self.response(200, {"lastSnapshotAt": 123}),
            self.response(
                200,
                {
                    "status": "imported",
                    "importId": "instagram-1-124",
                    "payloadHash": "a" * 64,
                },
            ),
        ]
        client = GramsleuthBackendClient(
            "http://127.0.0.1:3000", api_key="secret", session=session
        )

        self.assertTrue(client.ready())
        self.assertEqual(client.get_import_state(), 123)
        result = client.import_snapshot({"importId": "instagram-1-124"})
        self.assertEqual(result.status, "imported")
        for call in session.request.call_args_list:
            self.assertEqual(call.kwargs["headers"]["Authorization"], "Bearer secret")

    def test_client_classifies_snapshot_conflict(self):
        session = Mock()
        session.request.return_value = self.response(
            409,
            {
                "code": "snapshot_conflict",
                "message": "not newer than watermark",
                "requestId": "conflict-id",
            },
        )
        client = GramsleuthBackendClient("http://localhost:3000", session=session)

        with self.assertRaises(ImportOrderConflict) as raised:
            client.import_snapshot({})
        self.assertEqual(raised.exception.request_id, "conflict-id")

    def test_client_rejects_body_too_large_without_retrying(self):
        session = Mock()
        session.request.return_value = self.response(
            413, {"code": "body_too_large", "message": "too large"}
        )
        client = GramsleuthBackendClient("http://localhost:3000", session=session)

        with self.assertRaises(BackendRejected) as raised:
            client.import_snapshot({})
        self.assertEqual(raised.exception.status, 413)


if __name__ == "__main__":
    unittest.main()
