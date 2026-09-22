import unittest
from pathlib import Path

import yaml


ROOT = Path(__file__).resolve().parents[2]


def load_yaml(name: str):
    return yaml.safe_load((ROOT / name).read_text(encoding="utf-8"))


class ContainerConfigurationTests(unittest.TestCase):
    def test_default_compose_topology_keeps_stateful_services_private(self):
        compose = load_yaml("compose.yaml")
        services = compose["services"]

        self.assertEqual(
            set(services),
            {
                "redis",
                "backend",
                "frontend",
                "crawler-importer",
                "crawler-worker",
                "crawler-cli",
            },
        )
        self.assertNotIn("ports", services["redis"])
        self.assertNotIn("ports", services["backend"])
        self.assertEqual(
            services["frontend"]["ports"],
            ["${GRAMSLEUTH_WEB_PORT:-8080}:80"],
        )
        self.assertTrue(compose["networks"]["internal"]["internal"])
        self.assertIn(
            "backend-data:/var/lib/gramsleuth",
            services["backend"]["volumes"],
        )
        self.assertIn(
            "crawler-data:/var/lib/gramsleuth-crawler",
            services["crawler-importer"]["volumes"],
        )

    def test_crawler_profiles_preserve_credentials_and_isolated_hosts(self):
        services = load_yaml("compose.yaml")["services"]
        worker = services["crawler-worker"]
        cli = services["crawler-cli"]

        self.assertEqual(worker["profiles"], ["crawler"])
        self.assertEqual(cli["profiles"], ["tools"])
        self.assertEqual(
            worker["environment"]["CRAWLER_PLAINTEXT_HOST_ALLOWLIST"],
            "redis,backend",
        )
        self.assertEqual(
            worker["environment"]["GRAMSLEUTH_API_BASE_URL"],
            "http://backend:3000",
        )
        self.assertEqual(worker["environment"]["BOT_PK"], "${BOT_PK:-}")

    def test_overrides_and_proxy_template_retain_expected_contracts(self):
        postgres = load_yaml("compose.postgres.yaml")["services"]
        workers = load_yaml("compose.workers.example.yaml")["services"]
        nginx = (ROOT / "frontend" / "nginx.conf.template").read_text(
            encoding="utf-8"
        )

        self.assertIn("postgres", postgres)
        self.assertEqual(
            postgres["backend"]["environment"]["GRAMSLEUTH_DATABASE_PROVIDER"],
            "postgresql",
        )
        self.assertIn("crawler-worker-02", workers)
        self.assertIn("proxy_pass http://backend:3000", nginx)
        self.assertIn('Authorization "Bearer ${GRAMSLEUTH_API_KEY}"', nginx)

    def test_runtime_images_drop_privileges_and_exclude_local_secrets(self):
        backend = (ROOT / "backend" / "Dockerfile").read_text(encoding="utf-8")
        crawler = (ROOT / "bot" / "Dockerfile").read_text(encoding="utf-8")
        frontend = (ROOT / "frontend" / "Dockerfile").read_text(encoding="utf-8")
        dockerignore = (ROOT / ".dockerignore").read_text(encoding="utf-8")

        self.assertIn("USER node", backend)
        self.assertIn("USER crawler", crawler)
        self.assertIn("FROM nginx:1.27-alpine", frontend)
        self.assertIn(".env", dockerignore.splitlines())
        self.assertIn("docker.env", dockerignore.splitlines())
        self.assertNotIn("COPY bot ./bot", crawler)


if __name__ == "__main__":
    unittest.main()
