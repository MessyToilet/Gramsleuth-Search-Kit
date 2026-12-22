import os
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
import unittest.mock
from pathlib import Path
from unittest.mock import Mock

import requests

from bot.crawler.backend_client import GramsleuthBackendClient
from bot.crawler.importer import ImportCoordinator
from bot.crawler.models import RunState, TargetState
from bot.crawler.redis_store import InMemoryCrawlerStore
from bot.crawler.scheduler import CrawlScheduler
from bot.crawler.staging import FileStagingStore
from bot.crawler.worker import CrawlerWorker


RUN_INTEGRATION = os.getenv("CRAWLER_RUN_BACKEND_INTEGRATION") == "1"


class Collector:
    def collect(self, user_id):
        return {
            "subject": {"id": user_id, "username": "integration", "name": None},
            "following": {
                "complete": True,
                "users": [{"id": "2", "username": "followed", "name": None}],
            },
            "followers": {"complete": True, "users": []},
        }


@unittest.skipUnless(RUN_INTEGRATION, "set CRAWLER_RUN_BACKEND_INTEGRATION=1")
@unittest.mock.patch.dict("os.environ", GRAMSLEUTH_CONVEX_SITE_URL="", GRAMSLEUTH_CONVEX_TOKEN="")
class CrawlerBackendIntegrationTests(unittest.TestCase):
    def test_staged_bundle_imports_through_real_http_api(self):
        node = shutil.which("node")
        if node is None:
            self.skipTest("Node.js is unavailable")
        repository = Path(__file__).resolve().parents[2]
        server_script = repository / "backend" / "dist" / "http" / "server.js"
        if not server_script.exists():
            self.skipTest("build backend before running crawler integration tests")

        with tempfile.TemporaryDirectory() as directory:
            temporary = Path(directory)
            with socket.socket() as listener:
                listener.bind(("127.0.0.1", 0))
                port = listener.getsockname()[1]
            api_key = "crawler-test-key-1234"
            environment = os.environ.copy()
            environment.update(
                {
                    "GRAMSLEUTH_DATABASE_PROVIDER": "sqlite",
                    "GRAMSLEUTH_DATABASE_PATH": str(temporary / "crawler.sqlite"),
                    "GRAMSLEUTH_HTTP_HOST": "127.0.0.1",
                    "GRAMSLEUTH_HTTP_PORT": str(port),
                    "GRAMSLEUTH_API_KEY": api_key,
                }
            )
            process = subprocess.Popen(
                [node, str(server_script)],
                cwd=repository / "backend",
                env=environment,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
            )
            base_url = f"http://127.0.0.1:{port}"
            try:
                for _ in range(100):
                    try:
                        if requests.get(f"{base_url}/health/ready", timeout=0.2).status_code == 200:
                            break
                    except requests.RequestException:
                        time.sleep(0.05)
                else:
                    output = process.stdout.read() if process.stdout else ""
                    self.fail(f"backend did not become ready: {output}")

                store = InMemoryCrawlerStore()
                scheduler = CrawlScheduler(store)
                run = scheduler.create_run(["1"], 0)
                staging = FileStagingStore(temporary / "crawler-data")
                worker = CrawlerWorker(
                    store=store,
                    staging=staging,
                    collector_factory=lambda _claim: Collector(),
                    worker_id="worker",
                    bot_pk="999",
                    logger=Mock(),
                )
                self.assertTrue(worker.run_once())
                coordinator = ImportCoordinator(
                    store=store,
                    staging=staging,
                    backend=GramsleuthBackendClient(base_url, api_key=api_key),
                    coordinator_id="importer",
                    logger=Mock(),
                )

                self.assertTrue(coordinator.run_once())

                target = store.get_target(run.run_id, "1")
                self.assertEqual(target.state, TargetState.IMPORTED)
                self.assertEqual(store.get_run(run.run_id).state, RunState.COMPLETED)
                response = requests.get(
                    f"{base_url}/api/v1/users/1",
                    headers={"Authorization": f"Bearer {api_key}"},
                    timeout=2,
                )
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()["username"], "integration")
            finally:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)


if __name__ == "__main__":
    unittest.main()
