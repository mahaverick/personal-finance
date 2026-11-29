"""Golden tests against real statements; skipped when the samples are absent.

Real PDFs are never committed; they are read from FINANCE_SAMPLES_DIR.
"""

import datetime as dt

import pdfplumber
import pytest

from app.formats import idfc_savings

from golden_expected import SAMPLES, expected

FILES = (expected("idfc_savings") or {}).get("files", [])


@pytest.mark.skipif(not FILES, reason="no expected figures available")
@pytest.mark.parametrize("entry", FILES, ids=[f"file{i}" for i in range(len(FILES))])
def test_statement_matches_expected(entry: dict) -> None:  # type: ignore[type-arg]
    path = SAMPLES / entry["file"]
    if not path.exists():
        pytest.skip("sample statement not available")
    with pdfplumber.open(path) as pdf:
        r = idfc_savings.parse(pdf)
    assert len(r.transactions) == entry["transactions"]
    assert sum(t.direction == "debit" for t in r.transactions) == entry["debits"]
    assert sum(t.direction == "credit" for t in r.transactions) == entry["credits"]
    keys = ("opening_minor", "debit_total_minor", "credit_total_minor", "closing_minor")
    assert tuple(r.summary[k] for k in keys) == tuple(entry[k] for k in keys)
    assert r.account_mask == entry["account_mask"]
    start, end = (dt.date.fromisoformat(d) for d in entry["period"])
    assert (r.period.start, r.period.end) == (start, end)
    assert r.reconciliation.ok
