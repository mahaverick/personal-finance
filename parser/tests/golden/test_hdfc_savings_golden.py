"""Golden tests against real statements; skipped when the samples are absent.

Real PDFs are never committed; they are read from FINANCE_SAMPLES_DIR.
"""

import datetime as dt

import pdfplumber
import pytest

from app.formats import hdfc_savings

from golden_expected import SAMPLES, expected

E = expected("hdfc_savings") or {}
FULL = SAMPLES / E.get("full_file", "missing-full.pdf")
PARTIAL = SAMPLES / E.get("partial_file", "missing-partial.pdf")


@pytest.mark.skipif(not FULL.exists(), reason="sample statement not available")
def test_full_year_export() -> None:
    with pdfplumber.open(FULL) as pdf:
        r = hdfc_savings.parse(pdf)
    assert len(r.transactions) == E["transactions"]
    assert sum(t.direction == "debit" for t in r.transactions) == E["debits"]
    assert sum(t.direction == "credit" for t in r.transactions) == E["credits"]
    s = r.summary
    keys = ("opening_minor", "debit_total_minor", "credit_total_minor", "closing_minor")
    assert tuple(s[k] for k in keys) == tuple(E[k] for k in keys)
    assert r.reconciliation.ok
    assert r.account_mask == E["account_mask"]
    start, end = (dt.date.fromisoformat(d) for d in E["period"])
    assert (r.period.start, r.period.end) == (start, end)


@pytest.mark.skipif(not PARTIAL.exists(), reason="sample statement not available")
def test_partial_export_reconciles() -> None:
    with pdfplumber.open(PARTIAL) as pdf:
        r = hdfc_savings.parse(pdf)
    assert r.reconciliation.ok
    assert len(r.transactions) == r.summary["debit_count"] + r.summary["credit_count"]


@pytest.mark.skipif(not (FULL.exists() and PARTIAL.exists()), reason="sample statements not available")
def test_overlapping_exports_agree_row_for_row() -> None:
    # The two exports break pages in different places; a row must read the
    # same in both, or the importer's fingerprints differ and the overlap
    # imports twice. The partial export opens after the full one's first row
    # of its start day (its opening balance already includes it).
    with pdfplumber.open(FULL) as pdf:
        full = hdfc_savings.parse(pdf)
    with pdfplumber.open(PARTIAL) as pdf:
        partial = hdfc_savings.parse(pdf)
    opening = partial.summary["opening_minor"]
    start = next(i for i, t in enumerate(full.transactions)
                 if t.date >= partial.period.start and t.balance_minor == opening) + 1

    def key(t):  # type: ignore[no-untyped-def]
        return (t.date, t.description, t.reference, t.amount_minor, t.direction, t.balance_minor)

    assert [key(t) for t in full.transactions[start:]] == [key(t) for t in partial.transactions]
    assert not any("HDFCBANKLIMITED" in t.description.replace(" ", "") for t in full.transactions)
