"""HDFC credit card (Infinia) statement format. Money is integer paise."""

import datetime as dt
import re
from dataclasses import dataclass

import pdfplumber

from app.errors import ParseError
from app.money import parse_inr
from app.schema import Check, ParseResult, Period, Reconciliation, Transaction

TOLERANCE_MINOR = 100

_AMT = r"[\d,]+\.\d\d"
_CARD = re.compile(r"Credit Card No\.\s*\d{6}X+(\d{4})")
_PERIOD = re.compile(r"Billing Period\s+(\d\d \w+, \d{4})\s*-\s*(\d\d \w+, \d{4})")
_SUMMARY = re.compile(rf"^C({_AMT}) C({_AMT}) \+ C({_AMT}) \+ C({_AMT}) =$")
_TOTAL = re.compile(rf"^(?:_ )?C({_AMT})$")
_DUE = re.compile(rf"\bC({_AMT}) (\d\d \w+, \d{{4}})")
_LIMITS = re.compile(r"\bC([\d,]+) C([\d,]+) C([\d,]+)$")
_TX = re.compile(
    rf"^(\d\d/\d\d/\d{{4}}) ?\| ?(\d\d:\d\d) ?(.*?) ?(\+ )?C ?({_AMT}) l$"
)
_REWARD_TAIL = re.compile(r" [+-] \d+$")
_NAME = re.compile(r"^([A-Z]+(?: [A-Z]+)+)(?: \[CKYC ID\s*:\s*\d+\s*\])?$")
_PENDING = re.compile(r"^(IGST|CGST|SGST|CONSOLIDATED)")
_TABLE_END = ("*transaction time", "rewards program", "gst summary")
_COLUMN_HEADER = "date & time"


@dataclass
class Row:
    date: dt.date
    time: dt.time
    description: str
    amount_minor: int
    credit: bool
    international: bool
    cardholder: str | None


def detect(text_first_page: str) -> bool:
    return bool(_CARD.search(text_first_page)) and "Billing Period" in text_first_page


def _date(s: str, fmt: str) -> dt.date:
    return dt.datetime.strptime(s, fmt).date()


def parse_header(first_page_text: str) -> tuple[str, dt.date, dt.date]:
    card = _CARD.search(first_page_text)
    period = _PERIOD.search(first_page_text)
    if not card or not period:
        raise ParseError("unsupported_format")
    try:
        return (card.group(1), _date(period.group(1), "%d %b, %Y"),
                _date(period.group(2), "%d %b, %Y"))
    except ValueError:
        raise ParseError("unsupported_format") from None


def parse_summary(first_page_text: str) -> dict[str, int | str | None]:
    """Core fields are required; due date, minimum due and limits are null if not found."""
    lines = [ln.strip() for ln in first_page_text.split("\n")]
    idx = next((i for i, ln in enumerate(lines) if _SUMMARY.match(ln)), None)
    if idx is None or idx == 0:
        raise ParseError("unsupported_format")
    m = _SUMMARY.match(lines[idx])
    total = _TOTAL.match(lines[idx - 1])
    if not (m and total):
        raise ParseError("unsupported_format")

    minimum: int | None = None
    due_date: str | None = None
    label = next((i for i in range(idx + 1, len(lines)) if "DUE DATE" in lines[i]), None)
    if label is not None:
        for ln in lines[label + 1:label + 5]:
            d = _DUE.search(ln)
            if d:
                try:
                    due_date = _date(d[2], "%d %b, %Y").isoformat()
                    minimum = parse_inr(d[1])
                except ValueError:
                    pass
                break
    credit_limit = available = None
    start = label if label is not None else idx
    for ln in lines[start + 1:start + 8]:
        lm = _LIMITS.search(ln)
        if lm:
            credit_limit, available = parse_inr(lm[1]), parse_inr(lm[2])
            break
    return {
        "previous_dues_minor": parse_inr(m[1]),
        "payments_minor": parse_inr(m[2]),
        "purchases_minor": parse_inr(m[3]),
        "finance_charges_minor": parse_inr(m[4]),
        "total_due_minor": parse_inr(total[1]),
        "minimum_due_minor": minimum,
        "due_date": due_date,
        "credit_limit_minor": credit_limit,
        "available_limit_minor": available,
    }


def parse_rows(pages: list[list[str]]) -> list[Row]:
    """Transaction rows from per-page text lines, in statement order."""
    rows: list[Row] = []
    in_table = False
    international = False
    cardholder: str | None = None
    pending: list[str] = []
    after_header = False  # cardholder line only valid right after the column header
    for lines in pages:
        for raw in lines:
            ln = raw.strip()
            low = ln.lower()
            was_after_header, after_header = after_header, False
            if low.startswith("domestic transactions"):
                in_table, international = True, False
                continue
            if low.startswith("international transactions"):
                in_table, international = True, True
                continue
            if not in_table:
                continue
            if low.startswith(_COLUMN_HEADER):
                after_header = True
                continue
            if low.startswith(_TABLE_END):
                in_table = False
                pending = []
                continue
            m = _TX.match(ln)
            if m:
                desc = _REWARD_TAIL.sub("", m[3]).strip()
                if pending and (not desc or _PENDING.match(pending[0])):
                    desc = " ".join([*pending, desc]).strip()
                rows.append(Row(
                    date=_date(m[1], "%d/%m/%Y"),
                    time=dt.datetime.strptime(m[2], "%H:%M").time(),
                    description=desc,
                    amount_minor=parse_inr(m[5]),
                    credit=bool(m[4]),
                    international=international,
                    cardholder=cardholder,
                ))
                pending = []
            elif _PENDING.match(ln):
                pending = [ln]
            elif was_after_header and (nm := _NAME.match(ln)):
                cardholder = nm[1]
                pending = []
            elif rows and rows[-1].description.endswith("(Ref#") and ln.endswith(")"):
                # reference tail printed on the line after the amount
                rows[-1].description += " " + ln
            else:
                pending = []
    return rows


def _check(name: str, expected: int, actual: int) -> tuple[Check, bool]:
    diff = actual - expected
    return Check(name=name, expected_minor=expected, actual_minor=actual,
                 difference_minor=diff), abs(diff) <= TOLERANCE_MINOR


def build_result(pages: list[list[str]]) -> ParseResult:
    first = "\n".join(pages[0])
    mask, start, end = parse_header(first)
    summary = parse_summary(first)
    rows = parse_rows(pages)

    debits = sum(r.amount_minor for r in rows if not r.credit)
    credits = sum(r.amount_minor for r in rows if r.credit)
    prev = int(summary["previous_dues_minor"] or 0)

    net, net_ok = _check("net", int(summary["total_due_minor"] or 0), prev - credits + debits)
    # Informational: HDFC occasionally splits small amounts differently between
    # summary columns while the net still matches, so these never fail the statement.
    info = [
        _check("debits_vs_purchases_plus_finance",
               int(summary["purchases_minor"] or 0) + int(summary["finance_charges_minor"] or 0),
               debits)[0],
        _check("credits_vs_payments", int(summary["payments_minor"] or 0), credits)[0],
    ]
    txns = [
        Transaction(
            date=r.date, time=r.time, description=r.description,
            amount_minor=r.amount_minor, direction="credit" if r.credit else "debit",
            cardholder=r.cardholder, is_international=r.international, line_no=i,
        )
        for i, r in enumerate(rows, start=1)
    ]
    return ParseResult(
        format="hdfc_credit_card",
        account_mask=mask,
        period=Period(start=start, end=end),
        summary=dict(summary),
        transactions=txns,
        reconciliation=Reconciliation(ok=net_ok, checks=[net, *info]),
    )


def parse(pdf: pdfplumber.PDF) -> ParseResult:
    pages = [(p.extract_text() or "").split("\n") for p in pdf.pages]
    if not pages:
        raise ParseError("unreadable_pdf")
    return build_result(pages)
