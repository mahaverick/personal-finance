import io
import json
from pathlib import Path
import datetime as dt

import pytest
from openpyxl import load_workbook

from app.errors import ParseError
from app.formats import zerodha_holdings as z
from app.xlsx import open_xlsx
from xlsx_fixtures import build, eq, equity_chartsheet, mf, simple, two_of_each


def wb_of(data: bytes):
    return open_xlsx(data, "/unused")


def test_detect_and_as_of() -> None:
    wb = wb_of(simple())
    assert z.detect(wb)
    r = z.parse(wb)
    assert r.kind == "holdings" and r.format == "zerodha_holdings"
    assert r.as_of == dt.date(2026, 11, 30)
    assert r.account_ref == "AB1234"


def test_detect_rejects_other_workbook() -> None:
    from openpyxl import Workbook
    buf = io.BytesIO()
    Workbook().save(buf)
    assert not z.detect(wb_of(buf.getvalue()))


def test_columns_by_header_with_offset() -> None:
    for col in (1, 2, 5):
        r = z.parse(wb_of(simple(col=col)))
        assert [h.symbol for h in r.holdings] == ["TESTCO", "TESTFUND"]
        e = r.holdings[0]
        assert (e.asset_class, e.sector, e.instrument_type) == ("equity", "TESTING", None)
        assert (e.average_price_minor, e.last_price_minor) == (10000, 11000)
        assert (e.invested_minor, e.present_minor, e.pnl_minor) == (100000, 110000, 10000)
        assert e.quantity_long_term is not None
        m = r.holdings[1]
        assert (m.asset_class, m.sector, m.instrument_type) == ("mutual_fund", None, "Equity - TEST")
        assert m.quantity_long_term is None
        assert [h.line_no for h in r.holdings] == [1, 2]
    assert r.summary.total.invested_minor == 200000


def test_columns_matched_by_name_not_position() -> None:
    head = ["Symbol", "Sector", "ISIN", "Quantity Available", "Quantity Discrepant",
            "Quantity Long Term", "Quantity Pledged (Margin)", "Quantity Pledged (Loan)",
            "Average Price", "Previous Closing Price", "Unrealized P&L", "Unrealized P&L Pct."]
    row = ["TESTCO", "TESTING", "INE000000001", 10, 0, 10, 0, 0, 100, 110, 100, 0]
    r = z.parse(wb_of(build([row], [mf("TESTFUND", 100, 10, 12, 200)], (1000, 1100, 100),
                            (1000, 1200, 200), eq_head=head)))
    assert r.holdings[0].isin == "INE000000001" and r.holdings[0].sector == "TESTING"
    assert r.reconciliation.ok


def test_mf_fractional_units_exact() -> None:
    # 123.456 * 10.1234 = 1249.7938... exactly; float drift must not show.
    r = z.parse(wb_of(build(
        [eq("TESTCO", 10, 100, 110, 100)], [mf("TESTFUND", 123.456, 10.1234, 11.0, 108.3)],
        (1000, 1100, 100), (1249.79, 1358.02, 108.30))))
    h = r.holdings[1]
    assert str(h.quantity) == "123.456"
    assert h.invested_minor == 124979  # 1249.7938 -> 1249.79
    assert h.present_minor == 135802  # 123.456*11 = 1358.016
    assert h.average_price_minor == 1012
    assert r.reconciliation.ok
    assert r.model_dump(mode="json")["holdings"][1]["quantity"] == "123.456"


def test_summary_checks_pass_within_tolerance() -> None:
    r = z.parse(wb_of(build([eq("TESTCO", 10, 100, 110, 100)], [mf("TESTFUND", 100, 10, 12, 200)],
                            (1000, 1100, 100), (1000.23, 1200.23, 200.23))))
    assert r.reconciliation.ok
    mf_inv = next(c for c in r.reconciliation.checks if c.name == "mutual_fund_invested")
    assert mf_inv.difference_minor == -23


def test_summary_beyond_tolerance_fails() -> None:
    r = z.parse(wb_of(build([eq("TESTCO", 10, 100, 110, 100)], [mf("TESTFUND", 100, 10, 12, 200)],
                            (1000, 1100, 100), (1000, 1200, 200.0 + 2.5))))
    assert not r.reconciliation.ok


def test_pledged_counts_as_held() -> None:
    r = z.parse(wb_of(build([eq("TESTCO", 10, 100, 110, 150, margin=5)], [],
                            (1500, 1650, 150), (0, 0, 0))))
    h = r.holdings[0]
    assert str(h.quantity) == "15" and str(h.quantity_available) == "10"
    assert h.invested_minor == 150000
    assert r.reconciliation.ok and r.reconciliation.quantity_basis == "held"


def test_falls_back_to_available_basis() -> None:
    r = z.parse(wb_of(build([eq("TESTCO", 10, 100, 110, 100, margin=5)], [],
                            (1000, 1100, 100), (0, 0, 0))))
    assert r.reconciliation.quantity_basis == "available"
    assert r.reconciliation.ok
    h = r.holdings[0]
    assert str(h.quantity) == "10" and str(h.quantity_pledged_margin) == "5"
    assert h.invested_minor == 100000


def test_neither_basis_fails() -> None:
    r = z.parse(wb_of(build([eq("TESTCO", 10, 100, 110, 100, margin=5)], [],
                            (5000, 5500, 100), (0, 0, 0))))
    assert not r.reconciliation.ok
    assert r.reconciliation.quantity_basis == "held"


def test_combined_cross_check() -> None:
    r = z.parse(wb_of(simple()))
    assert any(c.name == "combined_invested" for c in r.reconciliation.checks)
    bad = z.parse(wb_of(simple(combined=(5000, 1, 1))))
    assert not bad.reconciliation.ok


def test_missing_symbol_header_raises() -> None:
    head = ["Ticker", "ISIN", "Sector", "Quantity Available", "Quantity Discrepant",
            "Quantity Long Term", "Quantity Pledged (Margin)", "Quantity Pledged (Loan)",
            "Average Price", "Previous Closing Price", "Unrealized P&L", "Unrealized P&L Pct."]
    wb = wb_of(build([], [], (0, 0, 0), (0, 0, 0), eq_head=head))
    with pytest.raises(ParseError) as e:
        z.parse(wb)
    assert e.value.code == "unsupported_format"


def test_missing_required_column_raises() -> None:
    head = ["Symbol", "ISIN", "Sector", "Quantity Discrepant", "Average Price",
            "Previous Closing Price", "Unrealized P&L"]
    with pytest.raises(ParseError) as e:
        z.parse(wb_of(build([], [], (0, 0, 0), (0, 0, 0), eq_head=head)))
    assert e.value.code == "unsupported_format"


def test_unplaceable_row_raises() -> None:
    row = eq("TESTCO", 10, 100, 110, 100)
    row[0] = None  # data without a symbol
    with pytest.raises(ParseError):
        z.parse(wb_of(build([row], [], (1000, 1100, 100), (0, 0, 0))))


def test_mismatched_as_of_between_sheets_raises() -> None:
    from openpyxl import Workbook
    wb = wb_of(simple())
    wb["Mutual Funds"]["B11"] = "Mutual Funds Holdings Statement as on 2026-10-01"
    with pytest.raises(ParseError):
        z.parse(wb)


def test_rows_materialised_once_per_sheet(monkeypatch: pytest.MonkeyPatch) -> None:
    wb = wb_of(simple())
    ws = wb["Equity"]
    calls = 0
    orig = type(ws).iter_rows

    def counting(self, *a, **k):  # type: ignore[no-untyped-def]
        nonlocal calls
        calls += self is ws
        return orig(self, *a, **k)

    monkeypatch.setattr(type(ws), "iter_rows", counting)
    assert z.detect(wb)
    z.parse(wb)
    assert calls == 1


def test_line_numbers_unique_across_sheets() -> None:
    # Equity and MF rows sit on the same sheet rows; the snapshot needs one numbering.
    r = z.parse(wb_of(two_of_each()))
    assert [h.asset_class for h in r.holdings] == ["equity", "equity", "mutual_fund", "mutual_fund"]
    nos = [h.line_no for h in r.holdings]
    assert nos == sorted(set(nos)) and len(set(nos)) == 4


def test_chartsheet_named_equity_is_not_detected() -> None:
    wb = wb_of(equity_chartsheet())
    assert not z.detect(wb)
    with pytest.raises(ParseError) as e:
        z.parse(wb)
    assert e.value.code == "unsupported_format"


API_FIXTURE = Path(__file__).resolve().parents[2] / "api/tests/fixtures/zerodha-holdings-parser-result.json"


def test_api_fixture_is_current_parser_output() -> None:
    # The API's import test feeds this file through the real parser client; it must be
    # exactly what the parser answers for the invented two-of-each workbook.
    got = json.loads(z.parse(wb_of(two_of_each())).model_dump_json())
    assert json.loads(API_FIXTURE.read_text()) == got
