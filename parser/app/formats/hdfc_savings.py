"""HDFC savings account statement format. Money is integer paise."""

import datetime as dt
import re
from dataclasses import dataclass

import pdfplumber

from app.errors import ParseError
from app.money import parse_inr
from app.schema import Check, ParseResult, Period, Reconciliation, Transaction

TOLERANCE_MINOR = 100

_DATE = r"\d\d/\d\d/\d\d"
_AMT = r"[\d,]+\.\d\d"
_ROW = re.compile(rf"^({_DATE}) (.*) (\S+) {_DATE} ({_AMT}) ({_AMT})$")
_ROW_START = re.compile(rf"^{_DATE} ")
_FOOTER_BANK_NAME = "HDFCBANKLIMITED"
_ACCOUNT = re.compile(r"AccountNo\s*:\s*(\d{4,})")
_PERIOD = re.compile(r"From\s*:\s*(\d\d/\d\d/\d{4})\s+To\s*:\s*(\d\d/\d\d/\d{4})")
_SUMMARY_VALUES = re.compile(
    rf"^({_AMT}) (\d+) (\d+) ({_AMT}) ({_AMT}) ({_AMT})$"
)


@dataclass
class Row:
    date: dt.date
    description: str
    reference: str
    amount_minor: int
    balance_minor: int


def detect(text_first_page: str) -> bool:
    return bool(_ACCOUNT.search(text_first_page)) and "Narration" in text_first_page


def _date(s: str, fmt: str) -> dt.date:
    return dt.datetime.strptime(s, fmt).date()


def parse_header(first_page_text: str) -> tuple[str, dt.date, dt.date]:
    acct = _ACCOUNT.search(first_page_text)
    period = _PERIOD.search(first_page_text)
    if not acct or not period:
        raise ParseError("unsupported_format")
    return (
        acct.group(1)[-4:],
        _date(period.group(1), "%d/%m/%Y"),
        _date(period.group(2), "%d/%m/%Y"),
    )


def parse_rows(pages: list[list[str]]) -> list[Row]:
    """Transaction rows from per-page text lines, in statement order."""
    rows: list[Row] = []
    for lines in pages:
        in_table = False
        for ln in lines:
            if ln.startswith("Date Narration") or "Statementof account" in ln:
                in_table = True
                continue
            if not in_table:
                continue
            # The page footer opens with the bank's name on a line of its own,
            # then the closing-balance note; neither belongs to the last row.
            compact = ln.replace(" ", "")
            if compact == _FOOTER_BANK_NAME or ln.startswith("*Closingbalance") or "STATEMENTSUMMARY" in compact:
                in_table = False
                continue
            m = _ROW.match(ln)
            if m:
                rows.append(Row(
                    date=_date(m[1], "%d/%m/%y"),
                    description=m[2],
                    reference=m[3],
                    amount_minor=parse_inr(m[4]),
                    balance_minor=parse_inr(m[5]),
                ))
            elif _ROW_START.match(ln):
                raise ParseError("unsupported_format")
            elif rows:
                rows[-1].description += " " + ln
    return rows


def parse_summary(pages: list[list[str]]) -> dict[str, int]:
    for lines in pages:
        for i, ln in enumerate(lines):
            if ln.startswith("OpeningBalance") and i + 1 < len(lines):
                m = _SUMMARY_VALUES.match(lines[i + 1].strip())
                if m:
                    return {
                        "opening_minor": parse_inr(m[1]),
                        "closing_minor": parse_inr(m[6]),
                        "debit_total_minor": parse_inr(m[4]),
                        "credit_total_minor": parse_inr(m[5]),
                        "debit_count": int(m[2]),
                        "credit_count": int(m[3]),
                    }
    raise ParseError("unsupported_format")


def assign_directions(rows: list[Row], opening_minor: int) -> list[str]:
    """Direction of each row from the change in running balance."""
    out: list[str] = []
    prev = opening_minor
    for r in rows:
        delta = r.balance_minor - prev
        if delta == r.amount_minor:
            out.append("credit")
        elif delta == -r.amount_minor:
            out.append("debit")
        else:
            raise ParseError("unsupported_format")
        prev = r.balance_minor
    return out


def _check(name: str, expected: int, actual: int, exact: bool = False) -> tuple[Check, bool]:
    diff = actual - expected
    ok = diff == 0 if exact else abs(diff) <= TOLERANCE_MINOR
    return Check(name=name, expected_minor=expected, actual_minor=actual,
                 difference_minor=diff), ok


def build_result(pages: list[list[str]]) -> ParseResult:
    mask, start, end = parse_header("\n".join(pages[0]))
    summary = parse_summary(pages)
    rows = parse_rows(pages)
    dirs = assign_directions(rows, summary["opening_minor"])

    txns = [
        Transaction(
            date=r.date, description=r.description, amount_minor=r.amount_minor,
            direction=d, reference=r.reference, balance_minor=r.balance_minor,  # type: ignore[arg-type]
            line_no=i,
        )
        for i, (r, d) in enumerate(zip(rows, dirs), start=1)
    ]
    debits = sum(r.amount_minor for r, d in zip(rows, dirs) if d == "debit")
    credits = sum(r.amount_minor for r, d in zip(rows, dirs) if d == "credit")
    n_debit = dirs.count("debit")
    n_credit = dirs.count("credit")

    results = [
        _check("debit_total", summary["debit_total_minor"], debits),
        _check("credit_total", summary["credit_total_minor"], credits),
        _check("debit_count", summary["debit_count"], n_debit, exact=True),
        _check("credit_count", summary["credit_count"], n_credit, exact=True),
        # opening - parsed debits + parsed credits = stated closing
        _check("balance_equation", summary["closing_minor"],
               summary["opening_minor"] - debits + credits),
    ]
    return ParseResult(
        format="hdfc_savings",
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
