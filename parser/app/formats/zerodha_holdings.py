"""Zerodha Console holdings export (.xlsx): sheets Equity, Mutual Funds and Combined.

Rows start in whatever column the export uses (the real file is offset by one);
columns are found by header text. Money is integer paise, derived from the
cell's decimal text, never from float arithmetic. Combined is a cross-check only.
"""

import datetime as dt
import re
import weakref
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

from openpyxl import Workbook
from openpyxl.worksheet.worksheet import Worksheet

from app.errors import ParseError
from app.schema import (
    AssetSummary,
    Check,
    Holding,
    HoldingsReconciliation,
    HoldingsResult,
    HoldingsSummary,
)

EQUITY, MUTUAL_FUNDS, COMBINED = "Equity", "Mutual Funds", "Combined"
_AS_ON = re.compile(r"Holdings Statement as on (\d{4}-\d{2}-\d{2})")
_ROW_TOL, _CLASS_TOL = 100, 1000  # paise: 1 rupee per row, at most 10 per class
_REQUIRED = {
    "isin": "ISIN",
    "available": "Quantity Available",
    "discrepant": "Quantity Discrepant",
    "margin": "Quantity Pledged (Margin)",
    "loan": "Quantity Pledged (Loan)",
    "avg": "Average Price",
    "close": "Previous Closing Price",
    "pnl": "Unrealized P&L",
}
_ZERO = Decimal(0)


def _fail() -> ParseError:
    return ParseError("unsupported_format")


def _text(v: Any) -> str:
    return v.strip() if isinstance(v, str) else ""


_ROWS: "weakref.WeakKeyDictionary[Worksheet, list[list[Any]]]" = weakref.WeakKeyDictionary()


def _cells(ws: Worksheet) -> list[list[Any]]:
    """A sheet's rows, materialised once per worksheet (detect and parse share them)."""
    rows = _ROWS.get(ws)
    if rows is None:
        rows = _ROWS[ws] = [list(r) for r in ws.iter_rows(values_only=True)]
    return rows


def _find(rows: list[list[Any]], pred) -> tuple[int, int] | None:  # type: ignore[no-untyped-def]
    for i, r in enumerate(rows):
        for j, v in enumerate(r):
            if pred(_text(v)):
                return i, j
    return None


def _worksheet(wb: Workbook, name: str) -> Worksheet | None:
    """The named sheet if it is a real worksheet (a chartsheet has no cells)."""
    if name not in wb.sheetnames:
        return None
    ws = wb[name]
    return ws if isinstance(ws, Worksheet) else None


def detect(wb: Workbook) -> bool:
    eq_ws, mf_ws = _worksheet(wb, EQUITY), _worksheet(wb, MUTUAL_FUNDS)
    if eq_ws is None or mf_ws is None:
        return False
    rows = _cells(eq_ws)
    return _find(rows, lambda t: t == "Client ID") is not None and _find(
        rows, lambda t: _AS_ON.search(t) is not None
    ) is not None


def _dec(v: Any) -> Decimal:
    """A cell as an exact Decimal; blank or '-' is zero."""
    if v is None or (isinstance(v, str) and v.strip() in ("", "-")):
        return _ZERO
    if isinstance(v, bool) or not isinstance(v, (int, float, str)):
        raise _fail()
    try:
        d = Decimal(str(v).strip())
    except InvalidOperation:
        raise _fail() from None
    if not d.is_finite():
        raise _fail()
    return d


def _minor(d: Decimal) -> int:
    return int((d * 100).quantize(Decimal(1), rounding=ROUND_HALF_UP))


def _qty_str(d: Decimal) -> str:
    return format(d.normalize(), "f") if d else "0"


def _meta(rows: list[list[Any]]) -> tuple[str, dt.date]:
    cid = _find(rows, lambda t: t == "Client ID")
    on = _find(rows, lambda t: _AS_ON.search(t) is not None)
    if cid is None or on is None:
        raise _fail()
    i, j = cid
    ref = next((_text(v) for v in rows[i][j + 1 :] if _text(v)), "")
    m = _AS_ON.search(_text(rows[on[0]][on[1]]))
    if not ref or m is None:
        raise _fail()
    try:
        return ref, dt.date.fromisoformat(m.group(1))
    except ValueError:
        raise _fail() from None


def _summary(rows: list[list[Any]]) -> AssetSummary:
    def value(label: str) -> int:
        at = _find(rows, lambda t: t == label)
        if at is None:
            raise _fail()
        i, j = at
        v = next((c for c in rows[i][j + 1 :] if c is not None and c != ""), None)
        if v is None:
            raise _fail()
        return _minor(_dec(v))

    return AssetSummary(
        invested_minor=value("Invested Value"),
        present_minor=value("Present Value"),
        pnl_minor=value("Unrealized P&L"),
    )


class _Row:
    """One sheet row, parsed once; money is recomputed for each quantity basis."""

    def __init__(self, sheet_cls: str, line_no: int, r: dict[str, Any]) -> None:
        self.cls = sheet_cls
        self.line_no = line_no
        self.symbol = _text(r["symbol"])
        self.isin = _text(r["isin"])
        if not self.symbol or not self.isin:
            raise _fail()
        self.sector = _text(r.get("sector")) or None
        self.itype = _text(r.get("itype")) or None
        self.available = _dec(r["available"])
        self.margin = _dec(r["margin"])
        self.loan = _dec(r["loan"])
        self.discrepant = _dec(r["discrepant"])
        self.long_term = _dec(r["long_term"]) if "long_term" in r else None
        self.avg = _dec(r["avg"])
        self.close = _dec(r["close"])
        self.pnl = _minor(_dec(r["pnl"]))
        if min(self.available, self.margin, self.loan, self.discrepant, self.avg, self.close) < 0:
            raise _fail()

    def qty(self, basis: str) -> Decimal:
        return self.available + self.margin + self.loan if basis == "held" else self.available

    def invested(self, basis: str) -> int:
        return _minor(self.qty(basis) * self.avg)

    def present(self, basis: str) -> int:
        return _minor(self.qty(basis) * self.close)

    def holding(self, basis: str) -> Holding:
        q = self.qty(basis)
        return Holding(
            asset_class=self.cls,  # type: ignore[arg-type]
            symbol=self.symbol,
            isin=self.isin,
            sector=self.sector,
            instrument_type=self.itype,
            quantity=_qty_str(q),  # type: ignore[arg-type]
            quantity_available=_qty_str(self.available),  # type: ignore[arg-type]
            quantity_long_term=None if self.long_term is None else _qty_str(self.long_term),  # type: ignore[arg-type]
            quantity_pledged_margin=_qty_str(self.margin),  # type: ignore[arg-type]
            quantity_pledged_loan=_qty_str(self.loan),  # type: ignore[arg-type]
            quantity_discrepant=_qty_str(self.discrepant),  # type: ignore[arg-type]
            average_price_minor=_minor(self.avg),
            last_price_minor=_minor(self.close),
            invested_minor=self.invested(basis),
            present_minor=self.present(basis),
            pnl_minor=self.pnl,
            line_no=self.line_no,
        )


def _read_rows(sheet_cls: str, rows: list[list[Any]], first_line: int) -> list[_Row]:
    """Data rows numbered from `first_line`, so line_no is unique across both sheets."""
    head = _find(rows, lambda t: t == "Symbol")
    if head is None:
        raise _fail()
    hi, _ = head
    cols = {_text(v): j for j, v in enumerate(rows[hi]) if _text(v)}
    names = {"symbol": "Symbol", **_REQUIRED}
    optional = {"sector": "Sector", "itype": "Instrument Type", "long_term": "Quantity Long Term"}
    if any(n not in cols for n in names.values()):
        raise _fail()
    use = {k: cols[n] for k, n in names.items()}
    use.update({k: cols[n] for k, n in optional.items() if n in cols})
    out: list[_Row] = []
    for i in range(hi + 1, len(rows)):
        r = rows[i]
        if all(v is None or _text(v) == "" for v in r):
            continue
        cells = {k: (r[j] if j < len(r) else None) for k, j in use.items()}
        out.append(_Row(sheet_cls, first_line + len(out), cells))
    return out


def _tolerance(n_rows: int) -> int:
    return min(_ROW_TOL * max(n_rows, 1), _CLASS_TOL)


def _checks(
    classes: dict[str, tuple[list[_Row], AssetSummary]], basis: str
) -> list[Check]:
    checks: list[Check] = []
    for cls, (rows, s) in classes.items():
        for what, actual, expected in (
            ("invested", sum(r.invested(basis) for r in rows), s.invested_minor),
            ("present", sum(r.present(basis) for r in rows), s.present_minor),
            ("pnl", sum(r.pnl for r in rows), s.pnl_minor),
        ):
            checks.append(Check(name=f"{cls}_{what}", expected_minor=expected,
                                actual_minor=actual, difference_minor=actual - expected))
    return checks


def _ok(checks: list[Check], tols: dict[str, int]) -> bool:
    """Each check is named `<class>_<what>`; `combined_*` is held to both classes' tolerance."""
    for c in checks:
        cls = c.name.rsplit("_", 1)[0]
        if abs(c.difference_minor) > tols[cls]:
            return False
    return True


def parse(wb: Workbook) -> HoldingsResult:
    if not detect(wb):
        raise _fail()
    sheets = {n: _worksheet(wb, n) for n in (EQUITY, MUTUAL_FUNDS)}
    raw = {n: _cells(ws) for n, ws in sheets.items() if ws is not None}
    (ref, as_of), (ref2, as_of2) = _meta(raw[EQUITY]), _meta(raw[MUTUAL_FUNDS])
    if (ref, as_of) != (ref2, as_of2):
        raise _fail()
    # One running line number across both sheets (equity first): the API stores
    # them in a single snapshot keyed by line_no.
    eq_rows = _read_rows("equity", raw[EQUITY], 1)
    mf_rows = _read_rows("mutual_fund", raw[MUTUAL_FUNDS], len(eq_rows) + 1)
    eq_sum, mf_sum = _summary(raw[EQUITY]), _summary(raw[MUTUAL_FUNDS])
    classes = {"equity": (eq_rows, eq_sum), "mutual_fund": (mf_rows, mf_sum)}
    tols = {"equity": _tolerance(len(eq_rows)), "mutual_fund": _tolerance(len(mf_rows))}
    tols["combined"] = tols["equity"] + tols["mutual_fund"]

    combined: AssetSummary | None = None
    combined_ws = _worksheet(wb, COMBINED)
    if combined_ws is not None:
        try:
            combined = _summary(_cells(combined_ws))
        except ParseError:
            combined = None

    def evaluate(basis: str) -> tuple[list[Check], bool]:
        checks = _checks(classes, basis)
        if combined is not None:
            actual = sum(r.invested(basis) for r in eq_rows + mf_rows)
            checks.append(Check(name="combined_invested", expected_minor=combined.invested_minor,
                                actual_minor=actual, difference_minor=actual - combined.invested_minor))
        return checks, _ok(checks, tols)

    basis = "held"
    checks, ok = evaluate(basis)
    if not ok:
        alt_checks, alt_ok = evaluate("available")
        if alt_ok:
            basis, checks, ok = "available", alt_checks, True

    return HoldingsResult(
        account_ref=ref,
        as_of=as_of,
        summary=HoldingsSummary(
            equity=eq_sum,
            mutual_funds=mf_sum,
            total=AssetSummary(
                invested_minor=eq_sum.invested_minor + mf_sum.invested_minor,
                present_minor=eq_sum.present_minor + mf_sum.present_minor,
                pnl_minor=eq_sum.pnl_minor + mf_sum.pnl_minor,
            ),
        ),
        holdings=[r.holding(basis) for r in eq_rows + mf_rows],
        reconciliation=HoldingsReconciliation(ok=ok, checks=checks, quantity_basis=basis),  # type: ignore[arg-type]
    )
