"""Golden test against a real Zerodha holdings export; skipped when the sample is absent."""

import pytest

from app.formats import zerodha_holdings
from app.xlsx import open_xlsx

from golden_expected import SAMPLES, expected

E = expected("zerodha_holdings")
FILE = SAMPLES / E["file"] if E else None
pytestmark = pytest.mark.skipif(not E or not FILE or not FILE.exists(),
                                reason="sample holdings export not available")


def test_holdings_reconcile_and_match() -> None:
    assert E and FILE
    wb = open_xlsx(FILE.read_bytes(), "")
    assert zerodha_holdings.detect(wb)
    r = zerodha_holdings.parse(wb)
    assert r.as_of.isoformat() == E["as_of"]
    assert sum(h.asset_class == "equity" for h in r.holdings) == E["equity_rows"]
    assert sum(h.asset_class == "mutual_fund" for h in r.holdings) == E["mf_rows"]
    for key, got in (("equity", r.summary.equity), ("mutual_funds", r.summary.mutual_funds)):
        assert got.invested_minor == E[key]["invested_minor"]
        assert got.present_minor == E[key]["present_minor"]
    assert r.reconciliation.ok
    # Equity and MF rows go into one snapshot keyed by line_no: numbering must not collide.
    nos = [h.line_no for h in r.holdings]
    assert nos == list(range(1, len(nos) + 1))
