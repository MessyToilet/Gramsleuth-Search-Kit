import io
import json
import unittest

from bot.crawler.cli import main
from bot.crawler.models import FailureCategory, RunState, WorkerStatus
from bot.crawler.redis_store import InMemoryCrawlerStore
from bot.crawler.scheduler import CrawlScheduler


class CrawlerCliTests(unittest.TestCase):
    def setUp(self):
        self.store = InMemoryCrawlerStore()

    def invoke(self, *arguments, confirmation=""):
        output = io.StringIO()
        errors = io.StringIO()
        status = main(
            list(arguments),
            store=self.store,
            output=output,
            error_output=errors,
            input_stream=io.StringIO(confirmation),
        )
        return status, output.getvalue(), errors.getvalue()

    def test_create_list_status_pause_and_resume_json_contract(self):
        status, output, errors = self.invoke(
            "--json",
            "run",
            "create",
            "--seed",
            "001",
            "--seed",
            "2",
            "--depth",
            "1",
            "--label",
            "test-run",
        )
        self.assertEqual(status, 0, errors)
        created = json.loads(output)
        run_id = created["run_id"]
        self.assertEqual(created["seed_ids"], ["001", "2"])
        self.assertEqual(created["counts"], {"queued": 2})

        status, output, _ = self.invoke("--json", "run", "pause", run_id)
        self.assertEqual(status, 0)
        self.assertEqual(json.loads(output)["state"], "paused")
        status, output, _ = self.invoke("--json", "run", "resume", run_id)
        self.assertEqual(json.loads(output)["state"], "running")
        status, output, _ = self.invoke("--json", "run", "list")
        self.assertEqual(json.loads(output)[0]["run_id"], run_id)

    def test_cancel_requires_confirmation(self):
        run = CrawlScheduler(self.store).create_run(["1"], 0)
        status, output, _ = self.invoke("run", "cancel", run.run_id, confirmation="no\n")
        self.assertEqual(status, 2)
        self.assertIn("Cancelled by operator", output)
        self.assertEqual(self.store.get_run(run.run_id).state, RunState.RUNNING)

        status, _, errors = self.invoke("run", "cancel", run.run_id, "--yes")
        self.assertEqual(status, 0, errors)
        self.assertEqual(self.store.get_run(run.run_id).state, RunState.CANCELLED)

    def test_failure_listing_and_explicit_retry(self):
        scheduler = CrawlScheduler(self.store)
        run = scheduler.create_run(["1"], 0)
        claim = self.store.claim_target("worker", 10)
        self.store.fail_target(
            claim,
            FailureCategory.TARGET_UNAVAILABLE,
            "not found",
        )

        status, output, errors = self.invoke(
            "--json", "failures", "list", run.run_id
        )
        self.assertEqual(status, 0, errors)
        self.assertEqual(json.loads(output)[0]["last_error_category"], "target_unavailable")

        status, output, errors = self.invoke(
            "--json",
            "target",
            "retry",
            run.run_id,
            "1",
            "--yes",
        )
        self.assertEqual(status, 0, errors)
        self.assertEqual(json.loads(output)["state"], "queued")

    def test_workers_list_is_machine_readable(self):
        self.store.heartbeat_worker(
            WorkerStatus(
                worker_id="worker-1",
                bot_pk="999",
                state="idle",
                heartbeat_at=100,
                proxy_alias="east",
            )
        )
        status, output, errors = self.invoke("--json", "workers", "list")
        self.assertEqual(status, 0, errors)
        self.assertEqual(json.loads(output)[0]["proxy_alias"], "east")

    def test_events_and_queue_metrics_are_machine_readable(self):
        self.store.append_event({"event": "crawler.test", "at": 100})
        status, output, errors = self.invoke(
            "--json", "events", "list", "--limit", "1"
        )
        self.assertEqual(status, 0, errors)
        self.assertEqual(json.loads(output)[0]["event"], "crawler.test")

        status, output, errors = self.invoke("--json", "metrics")
        self.assertEqual(status, 0, errors)
        self.assertIn("collectionReady", json.loads(output))

    def test_errors_are_returned_without_traceback(self):
        status, _, errors = self.invoke("run", "status", "missing")
        self.assertEqual(status, 1)
        self.assertIn("was not found", errors)


if __name__ == "__main__":
    unittest.main()
