import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from bot.scraper.client import CollectionCancelled, WebCookieClient
from bot.scraper.fetch import fetch_followers, fetch_user, normalize_id, normalize_user
from bot.scraper.scrape import build_snapshot, collect, scrape


@patch.dict("os.environ", GRAMSLEUTH_CONVEX_SITE_URL="", GRAMSLEUTH_CONVEX_TOKEN="")
class ScraperTests(unittest.TestCase):
    @patch("sys.argv", ["bot.scraper", "123"])
    @patch("bot.scraper.__main__.scrape")
    def test_cli_stops_on_rate_limit(self, run):
        from requests import HTTPError, Response
        from bot.scraper.__main__ import main

        response = Response()
        response.status_code = 429
        run.side_effect = HTTPError(response=response)
        with self.assertRaisesRegex(SystemExit, "No retry time supplied"):
            main()
        run.assert_called_once_with("123", direction="both", fresh=False)
        response.headers["Retry-After"] = "900"
        with self.assertRaisesRegex(SystemExit, "900 seconds"):
            main()

    @patch("sys.argv", ["bot.scraper", "123"])
    @patch("bot.scraper.client.requests.Session")
    @patch("bot.scraper.scrape.save_json")
    def test_cli_identifies_limited_page_without_retry_or_partial_save(self, save, session):
        from requests import Response
        from bot.scraper.__main__ import main

        limited = Response()
        limited.status_code = 429
        limited.url = "https://example.org/?secret=private"
        first = Mock(status_code=200)
        first.json.return_value = {"users": [], "next_max_id": "private"}
        get = session.return_value.get
        get.side_effect = [first, limited]
        with tempfile.TemporaryDirectory() as tmp, patch("sys.argv", ["bot.scraper", "123", tmp]), patch(
            "bot.scraper.scrape.WebCookieClient", return_value=WebCookieClient(page_delay_seconds=0)
        ):
            with self.assertRaises(SystemExit) as stopped:
                main()
        self.assertIn("followers page 2", str(stopped.exception))
        self.assertNotIn("private", str(stopped.exception))
        self.assertEqual(get.call_count, 2)
        save.assert_not_called()

    def test_web_client_reuses_session_and_applies_proxy(self):
        following = Mock()
        following.raise_for_status.return_value = None
        following.json.return_value = {
            "users": [{"pk": "2", "username": "a", "full_name": "A"}]
        }
        followers = Mock()
        followers.raise_for_status.return_value = None
        followers.json.return_value = {
            "users": [{"pk": "3", "username": "b", "full_name": "B"}]
        }
        session = Mock()
        session.get.side_effect = [following, followers]

        client = WebCookieClient(
            cookie_header="csrftoken=csrf-value; sessionid=secret",
            user_agent="test-agent",
            proxy_url="http://proxy.example:8080",
            session=session,
            sleep=Mock(),
            page_delay_seconds=0,
        )
        bundle = client.collect("1")

        self.assertEqual(session.get.call_count, 2)
        self.assertTrue(session.get.call_args_list[0].args[0].endswith("/1/following/"))
        self.assertTrue(session.get.call_args_list[1].args[0].endswith("/1/followers/"))
        self.assertEqual(bundle["subject"]["id"], "1")
        self.assertEqual(bundle["following"]["users"][0]["id"], "2")
        self.assertEqual(bundle["followers"]["users"][0]["id"], "3")
        for call in session.get.call_args_list:
            self.assertEqual(call.kwargs["headers"]["X-CSRFToken"], "csrf-value")
            self.assertEqual(
                call.kwargs["proxies"],
                {
                    "http": "http://proxy.example:8080",
                    "https": "http://proxy.example:8080",
                },
            )

    def test_web_client_checks_cancellation_before_request(self):
        session = Mock()
        client = WebCookieClient(
            session=session,
            cancellation_requested=lambda: True,
        )

        with self.assertRaises(CollectionCancelled):
            client.fetch_user("1")
        session.get.assert_not_called()

    def test_collect_rejects_incomplete_injected_collector(self):
        collector = Mock()
        collector.collect.return_value = {
            "subject": {"id": "1", "username": "subject", "name": "Subject"},
            "following": {"complete": True, "users": []},
            "followers": {"complete": False, "users": []},
        }

        with self.assertRaises(ValueError):
            collect("1", collector)

    def test_normalize_user_emits_only_version_one_fields(self):
        user = normalize_user(
            {
                "pk": 12345678901234567890,
                "username": "person_a",
                "full_name": "Person A",
                "profile_pic_url": "ignored",
                "is_private": False,
            }
        )

        self.assertEqual(
            user,
            {
                "id": "12345678901234567890",
                "username": "person_a",
                "name": "Person A",
            },
        )

    def test_normalize_id_rejects_non_digit_values(self):
        for value in ("12.3", "abc", "", None, True):
            with self.subTest(value=value), self.assertRaises(ValueError):
                normalize_id(value)

    @patch("bot.scraper.fetch.requests.get")
    def test_fetch_user_uses_web_endpoint_and_normalizes_subject(self, request_get):
        response = Mock()
        response.raise_for_status.return_value = None
        response.json.return_value = {
            "status": "ok",
            "user": {
                "pk": "12345678901234567890",
                "username": "subject",
                "full_name": "Subject Name",
            },
        }
        request_get.return_value = response

        subject = fetch_user("12345678901234567890")

        self.assertEqual(
            subject,
            {
                "id": "12345678901234567890",
                "username": "subject",
                "name": "Subject Name",
            },
        )
        self.assertEqual(
            request_get.call_args.args[0],
            "https://www.instagram.com/api/v1/users/12345678901234567890/info/",
        )

    @patch("bot.scraper.fetch.time.sleep")
    @patch("bot.scraper.fetch.requests.get")
    def test_fetch_followers_reaches_terminal_page_before_complete(
        self, request_get, _sleep
    ):
        first = Mock()
        first.raise_for_status.return_value = None
        first.json.return_value = {
            "users": [{"pk": "2", "username": "a", "full_name": "A"}],
            "next_max_id": "cursor-2",
        }
        last = Mock()
        last.raise_for_status.return_value = None
        last.json.return_value = {
            "users": [{"pk": "3", "username": "b", "full_name": "B"}]
        }
        request_get.side_effect = [first, last]

        result = fetch_followers("1")

        self.assertEqual(result["complete"], True)
        self.assertEqual([user["id"] for user in result["users"]], ["2", "3"])
        self.assertEqual(request_get.call_count, 2)
        self.assertEqual(request_get.call_args_list[1].kwargs["params"]["max_id"], "cursor-2")

    def test_build_snapshot_rejects_an_incomplete_direction(self):
        subject = {"id": "1", "username": "subject", "name": "Subject"}
        complete = {"complete": True, "users": []}

        with self.assertRaises(ValueError):
            build_snapshot(subject, {"complete": False, "users": []}, complete, 10)

    @patch.object(WebCookieClient, "fetch_followers")
    @patch.object(WebCookieClient, "fetch_following")
    @patch.object(WebCookieClient, "fetch_user", side_effect=AssertionError("unexpected lookup"))
    def test_scrape_writes_one_importable_snapshot(
        self, fetch_user_mock, fetch_following_mock, fetch_followers_mock
    ):
        fetch_following_mock.return_value = {
            "complete": True,
            "users": [{"id": "2", "username": "a", "name": "A"}],
        }
        fetch_followers_mock.return_value = {
            "complete": True,
            "users": [{"id": "3", "username": "b", "name": "B"}],
        }

        with tempfile.TemporaryDirectory() as directory:
            output_dir = Path(directory)
            snapshot = scrape("12345678901234567890", output_dir)
            files = list(output_dir.glob("*.json"))

            fetch_user_mock.assert_not_called()
            self.assertIsNone(snapshot["subject"]["username"])
            self.assertIsNone(snapshot["subject"]["name"])
            self.assertEqual(len(files), 1)
            self.assertEqual(json.loads(files[0].read_text(encoding="utf-8")), snapshot)
            self.assertEqual(
                set(snapshot),
                {
                    "schemaVersion",
                    "importId",
                    "snapshotAt",
                    "subject",
                    "following",
                    "followers",
                },
            )
            self.assertEqual(snapshot["schemaVersion"], 1)
            self.assertEqual(snapshot["subject"]["id"], "12345678901234567890")
            self.assertIs(snapshot["following"]["complete"], True)
            self.assertIs(snapshot["followers"]["complete"], True)


if __name__ == "__main__":
    unittest.main()
