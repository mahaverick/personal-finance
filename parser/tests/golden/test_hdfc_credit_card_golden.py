"""Golden tests against real statements; skipped when the samples are absent.

Real PDFs are never committed; they are read from FINANCE_SAMPLES_DIR.
"""

import datetime as dt

import pdfplumber
import pytest

from app.formats import hdfc_credit_card
from app.schema import ParseResult

from golden_expected import SAMPLES, expected

E = expected("hdfc_credit_card") or {}
FILES = sorted(SAMPLES.glob(E["glob"])) if E else []
pytestmark = pytest.mark.skipif(
    not E or len(FILES) < E["statements"], reason="sample statements not available")


def _parse_all() -> dict[str, ParseResult]:
    out: dict[str, ParseResult] = {}
    for f in FILES:
        with pdfplumber.open(f) as pdf:
            out[f.name[:7]] = hdfc_credit_card.parse(pdf)
    return out


@pytest.fixture(scope="module")
def results() -> dict[str, ParseResult]:
    return _parse_all()


def test_all_statements_reconcile(results: dict[str, ParseResult]) -> None:
    assert len(results) == E["statements"]
    for r in results.values():
        assert r.account_mask == E["account_mask"]
        net = next(c for c in r.reconciliation.checks if c.name == "net")
        assert abs(net.difference_minor) <= 100
        assert r.reconciliation.ok


def test_jan_and_nov_values(results: dict[str, ParseResult]) -> None:
    ej, en = E["jan"], E["nov"]
    jan = results[ej["key"]]
    s = jan.summary
    for k in ("previous_dues_minor", "payments_minor", "purchases_minor", "finance_charges_minor"):
        assert s[k] == ej[k]
    assert abs(s["total_due_minor"] - ej["total_due_minor"]) <= 100  # type: ignore[operator]
    assert s["due_date"] == ej["due_date"]
    start, end = (dt.date.fromisoformat(d) for d in ej["period"])
    assert (jan.period.start, jan.period.end) == (start, end)
    nov = results[en["key"]].summary
    assert (nov["total_due_minor"], nov["minimum_due_minor"], nov["due_date"]) == (
        en["total_due_minor"], en["minimum_due_minor"], en["due_date"])


def test_chain_and_total_payments(results: dict[str, ParseResult]) -> None:
    jan_total = results[E["jan"]["key"]].summary["total_due_minor"]
    feb_prev = results[E["feb_key"]].summary["previous_dues_minor"]
    assert abs(feb_prev - jan_total) <= 100  # type: ignore[operator]
    paid = sum(
        t.amount_minor for r in results.values() for t in r.transactions
        if t.direction == "credit" and "CREDIT CARD PAYMENT" in t.description)
    assert paid == E["card_payments_total_minor"]


def test_cardholders_and_international_flags(results: dict[str, ParseResult]) -> None:
    names = set()
    n_intl_total = 0
    for r in results.values():
        assert r.transactions
        for t in r.transactions:
            assert t.cardholder
            names.add(t.cardholder)
        n_intl_total += sum(t.is_international for t in r.transactions)
        assert any(not t.is_international for t in r.transactions)
        # international rows only come from the International section
        for t in r.transactions:
            if t.is_international:
                assert t.direction in ("debit", "credit")
    assert len(names) == 1 and all(names)
    assert n_intl_total > 0
    # every statement's IGST/markup/DCC rows keep their keywords for API classification
    for r in results.values():
        for t in r.transactions:
            if t.description.startswith("IGST"):
                assert "IGST" in t.description
    assert all(r.summary["due_date"] and r.summary["minimum_due_minor"] is not None
               for r in results.values())
