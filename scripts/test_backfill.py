"""Unit tests for backfill.py: argument parsing, upload order, polling, rate limits.

Run: python3 -m unittest discover -s scripts
"""

import os
import tempfile
import unittest
from contextlib import redirect_stderr
from io import StringIO

import backfill


def args(*extra):
    return ["--base-url", "http://127.0.0.1:4041", "--tenant", "home", *extra]


class ParseArgsTest(unittest.TestCase):
    def test_reads_account_pairs_in_order(self):
        parsed = backfill.parse_args(args("--account", "a1=*.pdf", "--account", " b2 = x*.pdf"))
        self.assertEqual(
            parsed.accounts,
            [backfill.AccountGlob("a1", "*.pdf"), backfill.AccountGlob("b2", "x*.pdf")],
        )
        self.assertEqual(parsed.base_url, "http://127.0.0.1:4041")

    def test_strips_trailing_slash(self):
        parsed = backfill.parse_args(["--base-url", "https://f.example.com/", "--tenant", "t", "--account", "a=*"])
        self.assertEqual(parsed.base_url, "https://f.example.com")

    def assert_usage_error(self, argv):
        with redirect_stderr(StringIO()), self.assertRaises(SystemExit) as raised:
            backfill.parse_args(argv)
        self.assertEqual(raised.exception.code, 2)

    def test_refuses_malformed_pairs(self):
        for bad in ("noequals", "=*.pdf", "id=", " = "):
            self.assert_usage_error(args("--account", bad))

    def test_requires_an_account(self):
        self.assert_usage_error(args())

    def test_refuses_plain_http_off_this_machine(self):
        self.assert_usage_error(["--base-url", "http://finance.example.com", "--tenant", "t", "--account", "a=*"])

    def test_refuses_non_positive_timeout(self):
        self.assert_usage_error(args("--account", "a=*", "--timeout", "0"))


class PlanTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        for name in ("b.pdf", "a.pdf", "card-2.pdf", "card-1.pdf"):
            open(os.path.join(self.dir.name, name), "wb").close()

    def tearDown(self):
        self.dir.cleanup()

    def names(self, planned):
        return [(account, os.path.basename(path)) for account, path in planned]

    def test_argument_order_then_name_order(self):
        planned = backfill.plan(
            self.dir.name,
            [backfill.AccountGlob("s", "b.pdf"), backfill.AccountGlob("s", "a.pdf"), backfill.AccountGlob("c", "card-*.pdf")],
        )
        self.assertEqual(self.names(planned), [("s", "b.pdf"), ("s", "a.pdf"), ("c", "card-1.pdf"), ("c", "card-2.pdf")])

    def test_glob_with_no_match_stops(self):
        with self.assertRaisesRegex(backfill.BackfillError, "no file matches"):
            backfill.plan(self.dir.name, [backfill.AccountGlob("s", "missing*.pdf")])

    def test_file_in_two_globs_stops(self):
        with self.assertRaisesRegex(backfill.BackfillError, "more than one"):
            backfill.plan(self.dir.name, [backfill.AccountGlob("s", "*.pdf"), backfill.AccountGlob("c", "a.pdf")])


class FakeApi:
    """Answers uploads with a queued statement and polls from a script of statuses."""

    def __init__(self, statuses, rate_limited=0, upload_status=201, duplicate=False):
        self.statuses = list(statuses)
        self.rate_limited = rate_limited
        self.upload_status = upload_status
        self.duplicate = duplicate
        self.calls = []

    def __call__(self, method, url, headers, body):
        self.calls.append((method, url, headers))
        if self.rate_limited:
            self.rate_limited -= 1
            return 429, {"Retry-After": "3"}, {}
        if method == "POST":
            if self.upload_status >= 400:
                return self.upload_status, {}, {"message": "Not a PDF", "code": "NOT_A_PDF"}
            status = "imported" if self.duplicate else "queued"
            return self.upload_status, {}, {"data": {"id": "st1", "status": status, "duplicate": self.duplicate, "importedCount": 0}}
        status = self.statuses.pop(0)
        return 200, {}, {"data": {"id": "st1", "status": status, "importedCount": 7, "periodStart": "2026-01-01", "periodEnd": "2026-01-31"}}


class ClientTest(unittest.TestCase):
    def client(self, api, now=None):
        self.sleeps = []
        clock = iter(now) if now is not None else None
        return backfill.Client(
            "http://127.0.0.1:4041",
            "home",
            "secret-token",
            transport=api,
            sleep=self.sleeps.append,
            clock=(lambda: next(clock)) if clock else (lambda: 0.0),
        )

    def test_polls_until_terminal(self):
        api = FakeApi(["parsing", "parsing", "imported"])
        client = self.client(api)
        statement, duplicate = client.upload("acc", b"%PDF-1.4")
        final = client.wait(statement, timeout=60, interval=2)
        self.assertEqual(final["status"], "imported")
        self.assertFalse(duplicate)
        self.assertEqual(self.sleeps, [2, 2, 2])
        method, url, headers = api.calls[0]
        self.assertEqual((method, url), ("POST", "http://127.0.0.1:4041/api/v1/tenants/home/finance/accounts/acc/statements"))
        self.assertEqual(headers["Content-Type"], "application/pdf")
        self.assertEqual(headers["Authorization"], "Bearer secret-token")
        self.assertTrue(api.calls[1][1].endswith("/finance/statements/st1"))

    def test_duplicate_needs_no_poll(self):
        api = FakeApi([], upload_status=200, duplicate=True)
        client = self.client(api)
        statement, duplicate = client.upload("acc", b"%PDF")
        self.assertTrue(duplicate)
        self.assertEqual(client.wait(statement, 60, 2)["status"], "imported")
        self.assertEqual(len(api.calls), 1)

    def test_times_out(self):
        api = FakeApi(["parsing"] * 10)
        client = self.client(api, now=[0, 0, 30, 61])
        statement, _ = client.upload("acc", b"%PDF")
        with self.assertRaisesRegex(backfill.BackfillError, "still parsing after 60s"):
            client.wait(statement, timeout=60, interval=2)

    def test_waits_out_rate_limit(self):
        api = FakeApi([], rate_limited=2)
        client = self.client(api)
        client.upload("acc", b"%PDF")
        self.assertEqual(self.sleeps, [3.0, 3.0])

    def test_refused_upload_stops_without_the_token(self):
        api = FakeApi([], upload_status=400)
        client = self.client(api)
        with self.assertRaises(backfill.BackfillError) as raised:
            client.upload("acc", b"nope")
        self.assertIn("HTTP 400 NOT_A_PDF Not a PDF", str(raised.exception))
        self.assertNotIn("secret-token", str(raised.exception))


class MainTest(unittest.TestCase):
    def test_missing_token_is_a_usage_error(self):
        saved = os.environ.pop("HF_TOKEN", None)
        try:
            with redirect_stderr(StringIO()) as err:
                self.assertEqual(backfill.main(args("--account", "a=*")), 2)
            self.assertIn("HF_TOKEN", err.getvalue())
        finally:
            if saved is not None:
                os.environ["HF_TOKEN"] = saved


if __name__ == "__main__":
    unittest.main()
