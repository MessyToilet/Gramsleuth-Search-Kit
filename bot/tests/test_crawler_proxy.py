import unittest

from bot.crawler.proxy import ProxyEndpoint, ProxyPool


class ProxyPoolTests(unittest.TestCase):
    def test_assignment_is_sticky_and_status_redacts_credentials(self):
        pool = ProxyPool(
            [
                ProxyEndpoint("east", "http://user:secret@east.example:8080"),
                ProxyEndpoint("west", "https://west.example:8443"),
            ]
        )

        first = pool.assign("1", now=100)
        repeated = pool.assign("1", now=101)

        self.assertEqual(first, repeated)
        self.assertNotIn("secret", repr(pool.summaries()))
        self.assertNotIn("user", repr(pool.summaries()))

    def test_cooldown_reassigns_without_affecting_other_proxy(self):
        pool = ProxyPool(
            [
                ProxyEndpoint("a", "http://a.example:8080"),
                ProxyEndpoint("b", "http://b.example:8080"),
            ]
        )
        assigned = pool.assign("1", now=100)
        pool.cooldown(assigned.alias, until=500)

        replacement = pool.assign("1", now=101)

        self.assertIsNotNone(replacement)
        self.assertNotEqual(replacement.alias, assigned.alias)
        self.assertEqual(pool.assign("1", now=102), replacement)

    def test_invalid_proxy_scheme_is_rejected(self):
        with self.assertRaises(ValueError):
            ProxyEndpoint("bad", "socks5://proxy.example:1080")


if __name__ == "__main__":
    unittest.main()
