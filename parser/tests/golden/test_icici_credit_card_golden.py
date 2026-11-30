"""Golden tests against real ICICI card statements; skipped when the samples are absent."""

import pdfplumber
import pytest

from app.formats import icici_credit_card
from app.schema import ParseResult

from golden_expected import SAMPLES, expected

E = expected("icici_credit_card") or {}
FILES = sorted(SAMPLES.glob(E["glob"])) if E else []
pytestmark = pytest.mark.skipif(
    not E or len(FILES) < E["statements"], reason="sample statements not available")


@pytest.fixture(scope="module")
def results() -> dict[str, ParseResult]:
    out: dict[str, ParseResult] = {}
    for f in FILES:
        with pdfplumber.open(f) as pdf:
            r = icici_credit_card.parse(pdf)
        out[r.period.end.isoformat()] = r
    return out


def test_statements_reconcile_and_match(results: dict[str, ParseResult]) -> None:
    assert sorted(results) == sorted(E["files"])
    for end, want in E["files"].items():
        r = results[end]
        assert r.account_mask == E["account_mask"]
        assert len(r.transactions) == want["transactions"]
        for k in ("total_due_minor", "previous_dues_minor", "finance_charges_minor",
                  "credit_limit_minor", "available_limit_minor"):
            assert r.summary[k] == want[k]
        net = next(c for c in r.reconciliation.checks if c.name == "net")
        assert abs(net.difference_minor) <= 100
        assert r.reconciliation.ok
        assert r.summary["due_date"] and r.summary["minimum_due_minor"] is not None


def test_statements_chain(results: dict[str, ParseResult]) -> None:
    first, second = (results[k] for k in sorted(results))
    assert first.summary["total_due_minor"] == second.summary["previous_dues_minor"]
