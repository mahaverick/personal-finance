"""IDFC FIRST Bank savings account statement format. Money is integer paise."""

import datetime as dt
import re

import pdfplumber

from app.errors import ParseError
from app.formats.savings_common import Row, assign_directions, check
from app.money import parse_inr
from app.schema import ParseResult, Period, Reconciliation, Transaction

_AMT = r"[\d,]+\.\d\d"
_DATE = r"\d\d-[A-Za-z]{3}-\d{4}"
_ROW = re.compile(rf"^({_DATE}) {_DATE} (.*) ({_AMT}) ({_AMT})$")
_ROW_START = re.compile(rf"^{_DATE} ")
_ACCOUNT = re.compile(r"ACCOUNT NO\s*:\s*(\d{4,})")
_PERIOD = re.compile(r"STATEMENT PERIOD\s*:\s*(\d{4}-\d\d-\d\d) TO (\d{4}-\d\d-\d\d)")
_SUMMARY_HEAD = "Opening Balance Total Debit Total Credit Closing Balance"
_SUMMARY_VALUES = re.compile(rf"^({_AMT}) ({_AMT}) ({_AMT}) ({_AMT})$")
_OPENING_LINE = re.compile(rf"^Opening Balance {_AMT}$")
_TABLE_HEAD = "Transaction Value Date Particulars Cheque Debit Credit Balance"
_PAGE_NO = re.compile(r"^Page \d+ of \d+$")


def detect(text_first_page: str) -> bool:
    return "STATEMENT OF ACCOUNT" in text_first_page and "IDFC FIRST BANK" in text_first_page


def parse_header(first_page_text: str) -> tuple[str, dt.date, dt.date]:
    acct = _ACCOUNT.search(first_page_text)
    period = _PERIOD.search(first_page_text)
    if not acct or not period:
        raise ParseError("unsupported_format")
    return (
        acct.group(1)[-4:],
        dt.date.fromisoformat(period.group(1)),
        dt.date.fromisoformat(period.group(2)),
    )


def parse_summary(lines: list[str]) -> dict[str, int]:
    for i, ln in enumerate(lines):
        if ln.strip() == _SUMMARY_HEAD and i + 1 < len(lines):
            m = _SUMMARY_VALUES.match(lines[i + 1].strip())
            if m:
                return {
                    "opening_minor": parse_inr(m[1]),
                    "debit_total_minor": parse_inr(m[2]),
                    "credit_total_minor": parse_inr(m[3]),
                    "closing_minor": parse_inr(m[4]),
                }
    raise ParseError("unsupported_format")


def parse_rows(pages: list[list[str]]) -> list[Row]:
    """Transaction rows from per-page text lines, in statement order."""
    rows: list[Row] = []
    for lines in pages:
        in_table = False
        for ln in lines:
            if ln.startswith("IMPORTANT MESSAGE") or "End of the statement" in ln:
                return rows
            # The table opens after the column-header pair on every page and
            # closes at the page footer, so headers and footers never reach a row.
            if ln.startswith(_TABLE_HEAD):
                continue
            if ln == "Date No":
                in_table = True
                continue
            if ln.startswith("REGISTERED OFFICE:") or _PAGE_NO.match(ln):
                in_table = False
                continue
            if not in_table:
                # A row the table header did not open is a layout we do not know.
                if _ROW_START.match(ln):
                    raise ParseError("unsupported_format")
                continue
            if _OPENING_LINE.match(ln):
                continue
            m = _ROW.match(ln)
            if m:
                rows.append(Row(
                    date=dt.datetime.strptime(m[1], "%d-%b-%Y").date(),
                    description=m[2],
                    reference=None,
                    amount_minor=parse_inr(m[3]),
                    balance_minor=parse_inr(m[4]),
                ))
            elif _ROW_START.match(ln) or not rows:
                raise ParseError("unsupported_format")
            else:
                rows[-1].description += " " + ln
    return rows


def build_result(pages: list[list[str]]) -> ParseResult:
    mask, start, end = parse_header("\n".join(pages[0]))
    summary = parse_summary(pages[0])
    rows = parse_rows(pages)
    dirs = assign_directions(rows, summary["opening_minor"])

    txns = [
        Transaction(
            date=r.date, description=r.description, amount_minor=r.amount_minor,
            direction=d, reference=r.reference, balance_minor=r.balance_minor,
            line_no=i,
        )
        for i, (r, d) in enumerate(zip(rows, dirs, strict=True), start=1)
    ]
    debits = sum(r.amount_minor for r, d in zip(rows, dirs, strict=True) if d == "debit")
    credits = sum(r.amount_minor for r, d in zip(rows, dirs, strict=True) if d == "credit")
    # Every row's balance already follows from the one before it (or parsing
    # failed); what is left to verify is that the last one lands on the closing.
    last = rows[-1].balance_minor if rows else summary["opening_minor"]
    broken = int(last != summary["closing_minor"])

    results = [
        check("debit_total", summary["debit_total_minor"], debits),
        check("credit_total", summary["credit_total_minor"], credits),
        check("balance_equation", summary["closing_minor"],
              summary["opening_minor"] - debits + credits),
        check("running_balance", 0, broken, exact=True),
    ]
    return ParseResult(
        format="idfc_savings",
        account_mask=mask,
        period=Period(start=start, end=end),
        summary=dict(summary),
        transactions=txns,
        reconciliation=Reconciliation(
            ok=all(ok for _, ok in results), checks=[c for c, _ in results]),
    )


def parse(pdf: pdfplumber.PDF) -> ParseResult:
    pages = [(p.extract_text() or "").split("\n") for p in pdf.pages]
    if not pages:
        raise ParseError("unreadable_pdf")
    return build_result(pages)
