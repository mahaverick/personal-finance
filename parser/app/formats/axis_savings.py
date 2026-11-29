"""Axis Bank savings account statement format. Money is integer paise.

Plain text is not enough here: a row's dated line also holds description
text and wrapped descriptions sit above it, so rows are read from word
positions. Direction comes from the column an amount sits in.
"""

import datetime as dt
import re
from dataclasses import dataclass

import pdfplumber

from app.errors import ParseError
from app.formats.savings_common import Direction, Row, check
from app.money import parse_inr
from app.schema import ParseResult, Period, Reconciliation, Transaction

_AMT = r"\d+\.\d\d"
_AMOUNT = re.compile(_AMT)
_DATE = re.compile(r"\d\d-\d\d-\d{4}")
_BRANCH = re.compile(r"\d{3}")
_HEADER = re.compile(
    r"Statement\s+of\s+Axis\s+Account\s+No:\s*(\d{4,})\s+for\s+the\s+period\s+"
    r"\(From:\s*(\d\d-\d\d-\d{4})\s+To:\s*(\d\d-\d\d-\d{4})\)"
)
_OPENING = re.compile(rf"^OPENING BALANCE ({_AMT})$")
_TOTALS = re.compile(rf"^TRANSACTION TOTAL ({_AMT}) ({_AMT})$")
_CLOSING = re.compile(rf"^CLOSING BALANCE ({_AMT})$")
_COLUMN_WORDS = ("Tran", "Particulars", "Debit", "Credit", "Balance", "Init.")
_SAME_LINE_PT = 2.0
_ROW_GAP_PT = 11.0


@dataclass
class Word:
    x0: float
    x1: float
    top: float
    text: str


@dataclass
class Line:
    top: float
    words: list[Word]

    @property
    def text(self) -> str:
        return " ".join(w.text for w in self.words)


@dataclass
class Columns:
    particulars_x0: float
    amount_split_x: float


def detect(text_first_page: str) -> bool:
    return "Statement of Axis Account No" in text_first_page


def lines_from_words(words: list[Word]) -> list[Line]:
    """Words grouped into lines by `top` (within 2 pt), each sorted by x0."""
    lines: list[Line] = []
    for w in sorted(words, key=lambda w: w.top):
        if lines and w.top - lines[-1].top <= _SAME_LINE_PT:
            lines[-1].words.append(w)
        else:
            lines.append(Line(top=w.top, words=[w]))
    for ln in lines:
        ln.words.sort(key=lambda w: w.x0)
    return lines


def columns_from_header(lines: list[Line]) -> Columns:
    for ln in lines:
        by_text = {w.text: w for w in ln.words}
        if not all(t in by_text for t in _COLUMN_WORDS):
            continue
        # The `Particulars` label is centred over its column; descriptions
        # start just past the `Chq No` column, so that column's end is the
        # left edge of the particulars.
        chq_no = [b for a, b in zip(ln.words, ln.words[1:]) if (a.text, b.text) == ("Chq", "No")]
        if len(chq_no) != 1:
            raise ParseError("unsupported_format")
        return Columns(
            particulars_x0=chq_no[0].x1,
            # Debit and Credit amounts are right-aligned under their labels,
            # so the split sits midway between the two labels' right edges.
            amount_split_x=(by_text["Debit"].x1 + by_text["Credit"].x1) / 2,
        )
    raise ParseError("unsupported_format")


def _date(s: str) -> dt.date:
    return dt.datetime.strptime(s, "%d-%m-%Y").date()


def _is_dated(ln: Line, cols: Columns) -> bool:
    """A row's dated line: a date as its first word, left of the particulars.

    A date-like word inside the particulars column is description text.
    """
    return (bool(ln.words) and bool(_DATE.fullmatch(ln.words[0].text))
            and ln.words[0].x0 < cols.particulars_x0)


def group_rows(pages: list[list[Line]], cols: Columns) -> list[list[Line]]:
    """The lines of each transaction row, from OPENING BALANCE to TRANSACTION TOTAL.

    Rows split where lines are more than 11 pt apart. A page whose last group
    does not end on a dated line (see `_is_dated`) carries that group into
    the next page's first group.
    """
    groups: list[list[Line]] = []
    current: list[Line] = []
    started = False
    for lines in pages:
        if current and _is_dated(current[-1], cols):
            groups.append(current)
            current = []
        new_page = True
        for ln in lines:
            if not started:
                started = bool(_OPENING.match(ln.text))
                continue
            if ln.text.startswith("TRANSACTION TOTAL"):
                if current:
                    groups.append(current)
                return groups
            if current and not new_page and ln.top - current[-1].top > _ROW_GAP_PT:
                groups.append(current)
                current = []
            current.append(ln)
            new_page = False
    raise ParseError("unsupported_format")


def parse_group(group: list[Line], cols: Columns) -> tuple[Row, Direction]:
    """One row and its direction ("debit" or "credit") from its lines."""
    dated = [ln for ln in group if _is_dated(ln, cols)]
    if len(dated) != 1 or dated[0] is not group[-1]:
        raise ParseError("unsupported_format")
    last = group[-1].words
    if len(last) < 4:
        raise ParseError("unsupported_format")
    date_w, amount_w, balance_w, branch_w = last[0], last[-3], last[-2], last[-1]
    if not (_BRANCH.fullmatch(branch_w.text) and _AMOUNT.fullmatch(balance_w.text)
            and _AMOUNT.fullmatch(amount_w.text)):
        raise ParseError("unsupported_format")

    desc: list[str] = []
    for ln in group:
        words = ln.words[1:-3] if ln is group[-1] else ln.words
        for w in words:
            if not cols.particulars_x0 <= w.x0 < amount_w.x0:
                raise ParseError("unsupported_format")
            desc.append(w.text)

    direction: Direction = "debit" if amount_w.x1 < cols.amount_split_x else "credit"
    row = Row(
        date=_date(date_w.text),
        description=" ".join(desc),
        reference=None,
        amount_minor=parse_inr(amount_w.text),
        balance_minor=parse_inr(balance_w.text),
    )
    return row, direction


def _summary(pages: list[list[Line]]) -> dict[str, int]:
    found: dict[str, int] = {}
    for lines in pages:
        for ln in lines:
            t = ln.text
            if m := _OPENING.match(t):
                found.setdefault("opening_minor", parse_inr(m[1]))
            elif m := _TOTALS.match(t):
                found.setdefault("debit_total_minor", parse_inr(m[1]))
                found.setdefault("credit_total_minor", parse_inr(m[2]))
            elif m := _CLOSING.match(t):
                found.setdefault("closing_minor", parse_inr(m[1]))
    keys = ("opening_minor", "debit_total_minor", "credit_total_minor", "closing_minor")
    if not all(k in found for k in keys):
        raise ParseError("unsupported_format")
    return {k: found[k] for k in keys}


def build_result(pages: list[list[Line]], first_page_text: str) -> ParseResult:
    header = _HEADER.search(first_page_text)
    if not header or not pages:
        raise ParseError("unsupported_format")
    cols = columns_from_header(pages[0])
    summary = _summary(pages)
    parsed = [parse_group(g, cols) for g in group_rows(pages, cols)]

    broken = 0
    prev = summary["opening_minor"]
    for r, d in parsed:
        sign = 1 if d == "credit" else -1
        broken += int(prev + sign * r.amount_minor != r.balance_minor)
        prev = r.balance_minor

    txns = [
        Transaction(
            date=r.date, description=r.description, amount_minor=r.amount_minor,
            direction=d, reference=r.reference, balance_minor=r.balance_minor,
            line_no=i,
        )
        for i, (r, d) in enumerate(parsed, start=1)
    ]
    debits = sum(r.amount_minor for r, d in parsed if d == "debit")
    credits = sum(r.amount_minor for r, d in parsed if d == "credit")

    results = [
        check("debit_total", summary["debit_total_minor"], debits),
        check("credit_total", summary["credit_total_minor"], credits),
        check("balance_equation", summary["closing_minor"],
              summary["opening_minor"] - debits + credits),
        check("running_balance", 0, broken, exact=True),
    ]
    return ParseResult(
        format="axis_savings",
        account_mask=header[1][-4:],
        period=Period(start=_date(header[2]), end=_date(header[3])),
        summary=dict(summary),
        transactions=txns,
        reconciliation=Reconciliation(
            ok=all(ok for _, ok in results), checks=[c for c, _ in results]),
    )


def parse(pdf: pdfplumber.PDF) -> ParseResult:
    if not pdf.pages:
        raise ParseError("unreadable_pdf")
    pages = [
        lines_from_words([Word(w["x0"], w["x1"], w["top"], w["text"])
                          for w in p.extract_words()])
        for p in pdf.pages
    ]
    return build_result(pages, pdf.pages[0].extract_text() or "")
