#!/usr/bin/env python3
"""Upload statement PDFs to the household-finance API and wait for each import.

Usage:
    HF_TOKEN=<access token> python3 scripts/backfill.py \\
        --base-url https://finance.example.com --tenant <slug> --dir ~/statements \\
        --account <savings-account-id>='savings-full-year*.pdf' \\
        --account <savings-account-id>='savings-since-april*.pdf' \\
        --account <card-account-id>='card-*.pdf'

HF_TOKEN is an access token from a passkey session (finance routes refuse any
other). On a local dev stack, `pnpm finance:passkey-token -- <email>` in api/
prints one. It is read from the environment only, never from an argument, and
is never printed. Plain http is refused except to this machine.

Files are uploaded one at a time, in the order the --account pairs are given
and in name order within one glob, and each upload is polled until its
statement leaves queued/parsing before the next is sent. Overlapping exports
of one account import only the rows not already stored, so a later export's
row count is its new rows only.

Prints one row per file: name, status, rows imported, period, and whether the
API already held the same file. Exits 0 when every statement is `imported`,
1 otherwise, 2 on a usage error. Uses the standard library only.
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass

PENDING_STATUSES = frozenset({"queued", "parsing"})
LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
MAX_RATE_LIMIT_RETRIES = 5


class BackfillError(Exception):
    """A failure that stops the run, with a message safe to print."""


@dataclass(frozen=True)
class AccountGlob:
    account_id: str
    pattern: str


@dataclass
class Outcome:
    path: str
    status: str
    imported: int | None = None
    period: str = ""
    duplicate: bool = False
    detail: str = ""


def _account_glob(value: str) -> AccountGlob:
    account_id, sep, pattern = value.partition("=")
    if not sep or not account_id.strip() or not pattern.strip():
        raise argparse.ArgumentTypeError(f"expected <account-id>=<glob>, got {value!r}")
    return AccountGlob(account_id.strip(), pattern.strip())


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Upload statement PDFs and wait for each import.")
    parser.add_argument("--base-url", required=True, help="API origin, e.g. https://finance.example.com")
    parser.add_argument("--tenant", required=True, help="household slug")
    parser.add_argument("--dir", default=".", help="folder the globs are read in (default: .)")
    parser.add_argument(
        "--account",
        dest="accounts",
        action="append",
        type=_account_glob,
        required=True,
        metavar="ID=GLOB",
        help="account id and a file glob; repeat, uploaded in the order given",
    )
    parser.add_argument("--timeout", type=float, default=600.0, help="seconds to wait per statement")
    parser.add_argument("--interval", type=float, default=2.0, help="seconds between status polls")
    args = parser.parse_args(argv)
    url = urllib.parse.urlsplit(args.base_url)
    if url.scheme not in ("http", "https") or not url.hostname:
        parser.error("--base-url must be an http(s) origin")
    if url.scheme == "http" and url.hostname not in LOOPBACK_HOSTS:
        parser.error("--base-url must use https unless it is this machine (the token is a bearer secret)")
    if args.timeout <= 0 or args.interval <= 0:
        parser.error("--timeout and --interval must be positive")
    args.base_url = args.base_url.rstrip("/")
    return args


def plan(directory: str, accounts: list[AccountGlob]) -> list[tuple[str, str]]:
    """(account id, path) pairs in argument order, name order within one glob."""
    planned: list[tuple[str, str]] = []
    seen: set[str] = set()
    for entry in accounts:
        matches = sorted(glob.glob(os.path.join(glob.escape(os.path.expanduser(directory)), entry.pattern)))
        matches = [path for path in matches if os.path.isfile(path)]
        if not matches:
            raise BackfillError(f"no file matches {entry.pattern!r} in {directory}")
        for path in matches:
            if path in seen:
                raise BackfillError(f"{os.path.basename(path)} matches more than one --account glob")
            seen.add(path)
            planned.append((entry.account_id, path))
    return planned


# (method, url, headers, body) -> (status, headers, parsed JSON body)
Transport = Callable[[str, str, dict, bytes | None], tuple[int, dict, dict]]


def urllib_transport(method: str, url: str, headers: dict, body: bytes | None) -> tuple[int, dict, dict]:
    request = urllib.request.Request(url, data=body, method=method, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            return response.status, dict(response.headers), _json(response.read())
    except urllib.error.HTTPError as error:
        return error.code, dict(error.headers or {}), _json(error.read())
    except urllib.error.URLError as error:
        raise BackfillError(f"cannot reach the API: {error.reason}") from None


def _json(raw: bytes) -> dict:
    try:
        parsed = json.loads(raw or b"{}")
    except ValueError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


class Client:
    def __init__(
        self,
        base_url: str,
        tenant: str,
        token: str,
        transport: Transport = urllib_transport,
        sleep: Callable[[float], None] = time.sleep,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.root = f"{base_url}/api/v1/tenants/{urllib.parse.quote(tenant, safe='')}/finance"
        self.token = token
        self.transport = transport
        self.sleep = sleep
        self.clock = clock

    def _call(self, method: str, path: str, body: bytes | None = None, content_type: str | None = None) -> tuple[int, dict]:
        headers = {"Authorization": f"Bearer {self.token}", "Accept": "application/json"}
        if content_type:
            headers["Content-Type"] = content_type
        for _ in range(MAX_RATE_LIMIT_RETRIES + 1):
            status, response_headers, payload = self.transport(method, f"{self.root}{path}", headers, body)
            if status != 429:
                return status, payload
            self.sleep(_retry_after(response_headers))
        raise BackfillError(f"{method} {path}: still rate limited after {MAX_RATE_LIMIT_RETRIES} retries")

    def upload(self, account_id: str, data: bytes) -> tuple[dict, bool]:
        path = f"/accounts/{urllib.parse.quote(account_id, safe='')}/statements"
        status, payload = self._call("POST", path, data, "application/pdf")
        if status not in (200, 201) or not isinstance(payload.get("data"), dict):
            raise BackfillError(f"upload refused: HTTP {status} {_message(payload)}")
        statement = payload["data"]
        return statement, bool(statement.get("duplicate"))

    def statement(self, statement_id: str) -> dict:
        status, payload = self._call("GET", f"/statements/{urllib.parse.quote(statement_id, safe='')}")
        if status != 200 or not isinstance(payload.get("data"), dict):
            raise BackfillError(f"status read failed: HTTP {status} {_message(payload)}")
        return payload["data"]

    def wait(self, statement: dict, timeout: float, interval: float) -> dict:
        deadline = self.clock() + timeout
        while statement.get("status") in PENDING_STATUSES:
            if self.clock() >= deadline:
                raise BackfillError(f"statement {statement.get('id')} still {statement.get('status')} after {timeout:.0f}s")
            self.sleep(interval)
            statement = self.statement(str(statement["id"]))
        return statement


def _retry_after(headers: dict) -> float:
    for name, value in headers.items():
        if name.lower() == "retry-after":
            try:
                return max(1.0, float(value))
            except ValueError:
                break
    return 5.0


def _message(payload: dict) -> str:
    message = payload.get("message")
    code = payload.get("code")
    return " ".join(str(part) for part in (code, message) if part)


def run(args: argparse.Namespace, token: str, client: Client | None = None) -> list[Outcome]:
    client = client or Client(args.base_url, args.tenant, token)
    outcomes: list[Outcome] = []
    for account_id, path in plan(args.dir, args.accounts):
        with open(path, "rb") as handle:
            data = handle.read()
        statement, duplicate = client.upload(account_id, data)
        statement = client.wait(statement, args.timeout, args.interval)
        start, end = statement.get("periodStart"), statement.get("periodEnd")
        outcome = Outcome(
            path=path,
            status=str(statement.get("status")),
            imported=statement.get("importedCount"),
            period=f"{start}..{end}" if start and end else "",
            duplicate=duplicate,
            detail=str(statement.get("statusDetail") or ""),
        )
        outcomes.append(outcome)
        print(format_row(outcome), flush=True)
    return outcomes


HEADER = f"{'file':<58} {'status':<16} {'rows':>5}  {'period':<22} dup"


def format_row(outcome: Outcome) -> str:
    name = os.path.basename(outcome.path)
    rows = "" if outcome.imported is None else str(outcome.imported)
    line = f"{name[:58]:<58} {outcome.status:<16} {rows:>5}  {outcome.period:<22} {'yes' if outcome.duplicate else ''}"
    return f"{line}\n    {outcome.detail}" if outcome.status != "imported" and outcome.detail else line


def main(argv: list[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    token = os.environ.get("HF_TOKEN", "").strip()
    if not token:
        print("HF_TOKEN is not set: export an access token from a passkey session.", file=sys.stderr)
        return 2
    print(HEADER, flush=True)
    try:
        outcomes = run(args, token)
    except BackfillError as error:
        print(f"backfill stopped: {error}", file=sys.stderr)
        return 1
    imported = sum(1 for outcome in outcomes if outcome.status == "imported")
    print(f"{imported}/{len(outcomes)} imported, {sum(o.imported or 0 for o in outcomes)} rows")
    return 0 if imported == len(outcomes) else 1


if __name__ == "__main__":
    sys.exit(main())
