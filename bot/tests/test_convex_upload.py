import unittest
from unittest.mock import patch

from bot.scraper.convex_upload import UploadError, push_snapshot


@patch.dict("os.environ", GRAMSLEUTH_CONVEX_SITE_URL="https://example.convex.site",
            GRAMSLEUTH_CONVEX_TOKEN="test")
@patch("bot.scraper.convex_upload.requests.Session")
class UploadTests(unittest.TestCase):
    def test_batches(self, session):
        post = session.return_value.__enter__.return_value.post
        post.return_value.status_code = 200
        post.return_value.json.return_value = {"accepted": True}
        user = {"id": "1", "username": None, "name": None}
        push_snapshot({"importId": "s", "subject": user, "snapshotAt": 1,
                       "following": {"users": [user] * 100}, "followers": {"users": [user]}})
        first, last = [call.kwargs["json"] for call in post.call_args_list]
        self.assertEqual(first["digest"], last["digest"])
        self.assertEqual(last["offset"], 100)
        self.assertEqual(last["rows"][0]["direction"], "followers")
        self.assertFalse(post.call_args.kwargs["allow_redirects"])

    def test_empty_snapshot_failure(self, session):
        post = session.return_value.__enter__.return_value.post
        post.return_value.status_code = 503
        with self.assertRaises(UploadError):
            push_snapshot({"importId": "s", "subject": {}, "snapshotAt": 1,
                           "following": {"users": []}, "followers": {"users": []}})
        self.assertEqual(post.call_args.kwargs["json"]["total"], 0)
