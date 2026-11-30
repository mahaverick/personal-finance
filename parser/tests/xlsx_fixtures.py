"""In-memory invented Zerodha-style workbooks (data offset one column, as in the real export)."""

import io
from typing import Any

from openpyxl import Workbook

EQ_HEAD = ["Symbol", "ISIN", "Sector", "Quantity Available", "Quantity Discrepant",
           "Quantity Long Term", "Quantity Pledged (Margin)", "Quantity Pledged (Loan)",
           "Average Price", "Previous Closing Price", "Unrealized P&L", "Unrealized P&L Pct."]
MF_HEAD = ["Symbol", "ISIN", "Instrument Type", "Quantity Available", "Quantity Discrepant",
           "Quantity Pledged (Margin)", "Quantity Pledged (Loan)", "Average Price",
           "Previous Closing Price", "Unrealized P&L", "Unrealized P&L Pct."]


def _sheet(wb: Workbook, title: str, kind: str, head: list[str], rows: list[list[Any]],
           summary: tuple[float, float, float] | None, col: int = 2,
           client: str = "AB1234", as_of: str = "2026-11-30") -> None:
    ws = wb.create_sheet(title)
    ws.cell(7, col, "Client ID")
    ws.cell(7, col + 1, client)
    ws.cell(11, col, f"{kind} Holdings Statement as on {as_of}")
    ws.cell(13, col, "Summary")
    if summary:
        for i, (label, v) in enumerate(zip(("Invested Value", "Present Value", "Unrealized P&L"), summary)):
            ws.cell(15 + i, col, label)
            ws.cell(15 + i, col + 1, v)
    for j, h in enumerate(head):
        ws.cell(23, col + j, h)
    for i, r in enumerate(rows):
        for j, v in enumerate(r):
            ws.cell(24 + i, col + j, v)


def build(eq_rows: list[list[Any]], mf_rows: list[list[Any]],
          eq_sum: tuple[float, float, float], mf_sum: tuple[float, float, float],
          combined: tuple[float, float, float] | None = None, col: int = 2,
          client: str = "AB1234", as_of: str = "2026-11-30", eq_head: list[str] | None = None) -> bytes:
    wb = Workbook()
    wb.remove(wb.active)
    _sheet(wb, "Equity", "Equity", eq_head or EQ_HEAD, eq_rows, eq_sum, col, client, as_of)
    _sheet(wb, "Mutual Funds", "Mutual Funds", MF_HEAD, mf_rows, mf_sum, col, client, as_of)
    tot = combined or tuple(a + b for a, b in zip(eq_sum, mf_sum))
    _sheet(wb, "Combined", "Combined", EQ_HEAD, [], tot, col, client, as_of)  # type: ignore[arg-type]
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


# available, discrepant, long_term, pledged_margin, pledged_loan, avg, close, pnl
def eq(sym: str, avail: float, avg: float, close: float, pnl: float, margin: float = 0,
       loan: float = 0, isin: str = "INE000000001") -> list[Any]:
    return [sym, isin, "TESTING", avail, 0, avail, margin, loan, avg, close, pnl, 0.0]


def mf(sym: str, units: float, avg: float, close: float, pnl: float,
       isin: str = "INF000000001") -> list[Any]:
    return [sym, isin, "Equity - TEST", units, 0, 0, 0, avg, close, pnl, 0.0]


def simple(**kw: Any) -> bytes:
    """One equity row (10 @ 100, close 110, pnl 100) and one MF row, summaries exact."""
    return build([eq("TESTCO", 10, 100, 110, 100)], [mf("TESTFUND", 100, 10, 12, 200)],
                 (1000, 1100, 100), (1000, 1200, 200), **kw)


def two_of_each() -> bytes:
    """Two equity and two MF rows: both sheets' data start on the same sheet row."""
    return build(
        [eq("TESTCO", 10, 100, 110, 100), eq("TESTCOB", 10, 100, 110, 100, isin="INE000000002")],
        [mf("TESTFUND", 100, 10, 12, 200), mf("TESTFUNDB", 100, 10, 12, 200, isin="INF000000002")],
        (2000, 2200, 200), (2000, 2400, 400))


def equity_chartsheet() -> bytes:
    """A workbook whose "Equity" is a chartsheet (no cells), beside a "Mutual Funds" sheet."""
    from openpyxl.chart import BarChart, Reference
    wb = Workbook()
    wb.remove(wb.active)
    data = wb.create_sheet("Mutual Funds")
    data["A1"], data["A2"] = 1, 2
    cs = wb.create_chartsheet("Equity")
    chart = BarChart()
    chart.add_data(Reference(data, min_col=1, min_row=1, max_row=2))
    cs.add_chart(chart)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
