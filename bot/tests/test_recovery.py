import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from requests import Response

from bot.scraper.checkpoint import Checkpoint, MAX_AGE_SECONDS
from bot.scraper.client import RelationshipRateLimit
from bot.scraper.scrape import scrape


def complete(*ids):
    return {"complete": True, "users": [
        {"id": key, "name": None, "username": None} for key in ids
    ]}


@patch.dict("os.environ", GRAMSLEUTH_CONVEX_SITE_URL="", GRAMSLEUTH_CONVEX_TOKEN="")
class RecoveryTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    @patch("bot.scraper.scrape.WebCookieClient")
    def test_throttled_following_resumes_without_replacing_saved_followers(self, factory):
        client = factory.return_value
        client.fetch_followers.return_value = complete("8")
        response = Response()
        response.status_code = 429
        client.fetch_following.side_effect = [
            RelationshipRateLimit("sensitive detail", response=response), complete("9")
        ]
        with self.assertRaises(RelationshipRateLimit):
            scrape("123", self.root)
        self.assertEqual(list(self.root.rglob("*.json")), [])
        path, = self.root.rglob("*.checkpoint")
        saved = json.loads(path.read_text())
        self.assertEqual(saved["failedDirection"], "following")
        self.assertNotIn("sensitive detail", path.read_text())
        self.assertNotIn("following", saved["parts"])
        result = scrape("123", self.root)
        client.fetch_followers.assert_called_once_with("123")
        self.assertEqual(result["followers"], complete("8"))
        self.assertEqual(result["following"], complete("9"))
        self.assertFalse(path.exists())
        self.assertEqual(len(list(self.root.glob("instagram-*.json"))), 1)

    @patch("bot.scraper.scrape.WebCookieClient")
    def test_independent_directions_and_terminal_empty_list(self, factory):
        client = factory.return_value
        client.fetch_following.return_value = complete()
        client.fetch_followers.return_value = complete("5")
        self.assertIsNone(scrape("4", self.root, direction="following"))
        client.fetch_followers.assert_not_called()
        self.assertFalse(list(self.root.glob("*.json")))
        snapshot = scrape("4", self.root, direction="followers")
        self.assertEqual(snapshot["following"], complete())
        client.fetch_following.assert_called_once()

    def test_expiration_isolation_and_fresh(self):
        client = Mock()
        client.fetch_followers.return_value = complete("3")
        state = Checkpoint(self.root, "1", "session")
        state.collect(client, "followers")
        self.assertFalse(Checkpoint(self.root, "2", "session").parts)
        self.assertFalse(Checkpoint(self.root, "1", "other").parts)
        then = state.parts["followers"]["collectedAt"]
        with patch("time.time", return_value=then + MAX_AGE_SECONDS):
            self.assertFalse(Checkpoint(self.root, "1", "session").parts)
        self.assertFalse(Checkpoint(self.root, "1", "session", fresh=True).parts)
        self.assertFalse(state.path.exists())

    def test_failure_on_first_direction_stops_and_never_accepts_partial_page(self):
        client = Mock()
        client.fetch_followers.return_value = {"complete": False, "users": []}
        state = Checkpoint(self.root, "1", "session")
        with self.assertRaises(ValueError):
            state.collect(client)
        client.fetch_following.assert_not_called()
        self.assertEqual(json.loads(state.path.read_text())["parts"], {})
