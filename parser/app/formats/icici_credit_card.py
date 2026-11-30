"""ICICI credit card (Amazon Pay) statement format. Money is integer paise."""

import datetime as dt
import re

import pdfplumber

from app.errors import ParseError
from app.money import parse_inr
from app.schema import Check, ParseResult, Period, Reconciliation, Transaction

TOLERANCE_MINOR = 100

_AMT = r"[\d,]+\.\d\d"
_BT = rf"`({_AMT})"
_PERIOD = re.compile(r"Statement period\s*:\s*(\w+ \d{1,2}, \d{4}) to (\w+ \d{1,2}, \d{4})")
_CARD_HEADER = re.compile(r"^(\d{4})X{8}(\d{4})$")
_TX = re.compile(r"^(?:\d+% )?(\d\d/\d\d/\d{4}) (\d+) (.+)$")
_TAIL = re.compile(rf"^(.*?) (-?\d+) (?:({_AMT}) )?({_AMT})( CR)?$")
_AMOUNTS_ROW = re.compile(rf"^{_BT} {_BT} {_BT} {_BT}$")
_TOTAL = re.compile(rf"^{_BT}\b")
_LIMITS = re.compile(rf"{_BT} {_BT} {_BT} {_BT}$")
_INTEREST = re.compile(r"^Interest Charges", re.IGNORECASE)
_TABLE_END = "EARNINGS"


def _doubled(label: str) -> re.Pattern[str]:
    """The label as the PDF prints it: bold headings repeat every letter."""
    return re.compile("".join(
        " " if c == " " else f"{re.escape(c)}{{1,2}}" for c in label), re.IGNORECASE)


_DUE_LABEL = _doubled("PAYMENT DUE DATE")


def detect(text_first_page: str) -> bool:
    low = text_first_page.lower()
    return "CREDIT CARD STATEMENT" in text_first_page.upper() and (
        "icicibank" in low or "icici.bank.in" in low)


def _date(s: str, fmt: str) -> dt.date:
    return dt.datetime.strptime(s, fmt).date()


def parse_header(first_page_text: str) -> tuple[dt.date, dt.date]:
    period = _PERIOD.search(first_page_text)
    if not period:
        raise ParseError("unsupported_format")
    try:
        return _date(period[1], "%B %d, %Y"), _date(period[2], "%B %d, %Y")
    except ValueError:
        raise ParseError("unsupported_format") from None


def parse_summary(first_page_text: str) -> dict[str, int | str | None]:
    """Core fields are required; due date, minimum due and limits are null if not found."""
    lines = [ln.strip() for ln in first_page_text.split("\n")]

    def after(label: str) -> str | None:
        i = next((i for i, ln in enumerate(lines) if ln.startswith(label)), None)
        return lines[i + 1] if i is not None and i + 1 < len(lines) else None

    row = after("Previous Balance")
    amounts = _AMOUNTS_ROW.match(row) if row else None
    total = _TOTAL.match(after("Total Amount due") or "")
    if not (amounts and total):
        raise ParseError("unsupported_format")
    prev, purchases, cash, payments = (parse_inr(amounts[i]) for i in range(1, 5))

    minimum: int | None = None
    m = _TOTAL.match(after("Minimum Amount due") or "")
    if m:
        minimum = parse_inr(m[1])

    due_date: str | None = None
    for i, ln in enumerate(lines[:-1]):
        if _DUE_LABEL.fullmatch(ln):
            try:
                due_date = _date(lines[i + 1], "%B %d, %Y").isoformat()
            except ValueError:
                pass
            break

    credit_limit = available = None
    label = next((i for i, ln in enumerate(lines) if ln.startswith("Credit Limit")), None)
    if label is not None:  # only the line(s) right under the heading, never the amounts row
        for ln in lines[label + 1:label + 3]:
            lm = _LIMITS.search(ln)
            if lm:
                credit_limit, available = parse_inr(lm[1]), parse_inr(lm[2])
                break
    return {
        "previous_dues_minor": prev,
        "purchases_minor": purchases,
        "cash_advances_minor": cash,
        "payments_minor": payments,
        "finance_charges_minor": 0,  # filled from the interest lines by build_result
        "total_due_minor": parse_inr(total[1]),
        "minimum_due_minor": minimum,
        "due_date": due_date,
        "credit_limit_minor": credit_limit,
        "available_limit_minor": available,
    }


def parse_lines(pages: list[list[str]]) -> tuple[str, list[Transaction]]:
    """The card mask and the transactions of every block, in statement order."""
    mask: str | None = None
    in_table = False
    txns: list[Transaction] = []
    for lines in pages:
        for raw in lines:
            ln = raw.strip()
            header = _CARD_HEADER.match(ln)
            if header:
                in_table = True
                if mask is None and header[1] != "0000":
                    mask = header[2]
                continue
            if ln.startswith(_TABLE_END):
                in_table = False
                continue
            m = _TX.match(ln) if in_table else None
            if not m:
                continue  # wrapped country codes, rewards notes and page furniture
            tail = _TAIL.match(m[3])
            if not tail:
                raise ParseError("unsupported_format")
            try:
                date = _date(m[1], "%d/%m/%Y")
                amount = parse_inr(tail[4])
            except ValueError:
                raise ParseError("unsupported_format") from None
            txns.append(Transaction(
                date=date, description=tail[1].strip(), amount_minor=amount,
                direction="credit" if tail[5] else "debit", reference=m[2],
                cardholder=None, is_international=tail[3] is not None,
                line_no=len(txns) + 1,
            ))
    if mask is None:
        raise ParseError("unsupported_format")
    return mask, txns


def _check(name: str, expected: int, actual: int) -> tuple[Check, bool]:
    diff = actual - expected
    return Check(name=name, expected_minor=expected, actual_minor=actual,
                 difference_minor=diff), abs(diff) <= TOLERANCE_MINOR


def build_result(pages: list[list[str]]) -> ParseResult:
    first = "\n".join(pages[0])
    start, end = parse_header(first)
    summary = parse_summary(first)
    mask, txns = parse_lines(pages)

    summary["finance_charges_minor"] = sum(
        t.amount_minor for t in txns
        if t.direction == "debit" and _INTEREST.match(t.description))
    debits = sum(t.amount_minor for t in txns if t.direction == "debit")
    credits = sum(t.amount_minor for t in txns if t.direction == "credit")
    prev = int(summary["previous_dues_minor"] or 0)

    net, net_ok = _check("net", int(summary["total_due_minor"] or 0), prev - credits + debits)
    # Informational: the net decides; these never fail the statement.
    info = [
        _check("purchases_vs_debits", int(summary["purchases_minor"] or 0), debits)[0],
        _check("credits_vs_payments", int(summary["payments_minor"] or 0), credits)[0],
    ]
    return ParseResult(
        format="icici_credit_card",
        account_mask=mask,
        period=Period(start=start, end=end),
        summary=summary,
        transactions=txns,
        reconciliation=Reconciliation(ok=net_ok, checks=[net, *info]),
    )


def parse(pdf: pdfplumber.PDF) -> ParseResult:
    pages = [(p.extract_text() or "").split("\n") for p in pdf.pages]
    if not pages:
        raise ParseError("unreadable_pdf")
    return build_result(pages)
