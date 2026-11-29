"""Unit tests on synthetic word positions (fake names and amounts).

Positions follow the statement's layout: dates at the far left, descriptions
from x 132, debit amounts right-aligned near x 379, credit amounts near x 442,
balances near x 531 and the branch code last. Lines in a row sit 9 pt apart
and rows 13 pt apart.
"""

import datetime as dt

import pytest

from app.errors import ParseError
from app.formats import axis_savings as f
from app.formats.axis_savings import Line, Word

DEBIT_X1 = 379.0
CREDIT_X1 = 442.0


def line(top: float, *words: tuple[float, float, str]) -> Line:
    return Line(top=top, words=[Word(x0, x1, top, text) for x0, x1, text in words])


def text_line(top: float, text: str, x0: float = 132.0) -> Line:
    words = []
    for t in text.split():
        words.append((x0, x0 + 5 * len(t), t))
        x0 += 5 * len(t) + 2
    return line(top, *words)


HEADER = line(252, (40, 59, "Tran"), (61, 79, "Date"), (92, 108, "Chq"), (110, 121, "No"),
              (203, 246, "Particulars"), (339, 360, "Debit"), (400, 425, "Credit"),
              (473, 504, "Balance"), (538, 554, "Init."))
COLS = f.columns_from_header([HEADER])


def dated(top: float, date: str, desc: str, amount: str, credit: bool, balance: str) -> Line:
    x1 = CREDIT_X1 if credit else DEBIT_X1
    words = text_line(top, desc).words if desc else []
    return Line(top=top, words=[
        Word(39, 81, top, date), *words,
        Word(x1 - 5 * len(amount), x1, top, amount),
        Word(497, 531, top, balance), Word(539, 553, top, "999"),
    ])


def opening(top: float, amount: str) -> Line:
    return line(top, (132, 174, "OPENING"), (176, 220, "BALANCE"), (497, 531, amount))


def totals(top: float, debits: str, credits: str) -> Line:
    return line(top, (132, 199, "TRANSACTION"), (201, 232, "TOTAL"),
                (DEBIT_X1 - 30, DEBIT_X1, debits), (CREDIT_X1 - 30, CREDIT_X1, credits))


def closing(top: float, amount: str) -> Line:
    return line(top, (132, 174, "CLOSING"), (176, 220, "BALANCE"), (497, 531, amount))


FIRST_PAGE = ("TEST HOLDER\nStatement of Axis Account No: 00000001234 for the period "
              "(From: 01-01-2026\nTo: 31-03-2026)\nTran Date Chq No Particulars")


def test_three_line_row_credit() -> None:
    group = [text_line(300, "NEFT/TESTREF001/TEST"), text_line(309, "HOLDER/FAKEBANK"),
             dated(318, "02-01-2026", "SALARY", "1000.00", True, "2000.00")]
    row, direction = f.parse_group(group, COLS)
    assert direction == "credit"
    assert row.date == dt.date(2026, 1, 2)
    assert row.description == "NEFT/TESTREF001/TEST HOLDER/FAKEBANK SALARY"
    assert (row.amount_minor, row.balance_minor, row.reference) == (100000, 200000, None)


def test_debit_by_column() -> None:
    group = [text_line(300, "UPI/P2M/000000000001/FAKESHOP"),
             dated(309, "03-01-2026", "/UPI/TESTBANK", "250.00", False, "1750.00")]
    row, direction = f.parse_group(group, COLS)
    assert direction == "debit"
    assert (row.amount_minor, row.balance_minor) == (25000, 175000)


def test_split_sits_between_the_column_right_edges() -> None:
    # Debit and Credit are right-aligned: the split is midway between their
    # header words' right edges (360 and 425).
    assert COLS.amount_split_x == 392.5


def test_debit_a_few_points_past_debit_header_is_debit() -> None:
    amount = Word(335, 365, 309, "250.00")  # x1 five points right of Debit's x1
    group = [Line(top=309, words=[Word(39, 81, 309, "03-01-2026"), Word(132, 172, 309, "FAKESHOP"),
                                  amount, Word(497, 531, 309, "1750.00"),
                                  Word(539, 553, 309, "999")])]
    _, direction = f.parse_group(group, COLS)
    assert direction == "debit"


def test_date_like_text_in_description_is_text() -> None:
    lines = [opening(281, "1000.00"),
             text_line(294, "SB:00000001234:Int.Pd:01-01-2026 to 31-"),
             dated(303, "31-03-2026", "03-2026", "100.00", True, "1100.00")]
    groups = f.group_rows([[HEADER, *lines, totals(330, "0.00", "100.00")]], COLS)
    assert len(groups) == 1
    row, direction = f.parse_group(groups[0], COLS)
    assert direction == "credit"
    assert row.date == dt.date(2026, 3, 31)
    assert row.description == "SB:00000001234:Int.Pd:01-01-2026 to 31- 03-2026"


def test_group_carries_over_page_break() -> None:
    page1 = [HEADER, opening(281, "1000.00"), text_line(780, "UPI/P2M/000000000002/FAKESHOP"),
             text_line(789, "TEST")]
    page2 = [dated(40, "04-01-2026", "/UPI/TESTBANK", "100.00", False, "900.00"),
             totals(70, "100.00", "0.00")]
    groups = f.group_rows([page1, page2], COLS)
    assert len(groups) == 1
    row, _ = f.parse_group(groups[0], COLS)
    assert row.description == "UPI/P2M/000000000002/FAKESHOP TEST /UPI/TESTBANK"


def test_date_led_wrapped_line_carries_over_page_break() -> None:
    # The last line on page 1 is a wrapped description whose first word is a
    # date, but it sits in the particulars column, so the row is not complete.
    page1 = [HEADER, opening(281, "1000.00"), text_line(780, "SB:00000001234:Int.Pd:"),
             text_line(789, "01-01-2026 to 31-03-2026")]
    page2 = [dated(40, "31-03-2026", "INTEREST", "100.00", True, "1100.00"),
             totals(70, "0.00", "100.00")]
    groups = f.group_rows([page1, page2], COLS)
    assert len(groups) == 1
    row, direction = f.parse_group(groups[0], COLS)
    assert direction == "credit"
    assert row.date == dt.date(2026, 3, 31)
    assert row.description == "SB:00000001234:Int.Pd: 01-01-2026 to 31-03-2026 INTEREST"


def test_complete_row_at_page_end_is_its_own_group() -> None:
    page1 = [HEADER, opening(281, "1000.00"),
             dated(789, "04-01-2026", "FAKESHOP", "100.00", False, "900.00")]
    page2 = [text_line(40, "UPI/P2M/000000000005/FAKESHOP"),
             dated(49, "05-01-2026", "/UPI/TESTBANK", "50.00", False, "850.00"),
             totals(70, "150.00", "0.00")]
    groups = f.group_rows([page1, page2], COLS)
    assert len(groups) == 2
    rows = [f.parse_group(g, COLS)[0] for g in groups]
    assert [r.date for r in rows] == [dt.date(2026, 1, 4), dt.date(2026, 1, 5)]
    assert [r.description for r in rows] == [
        "FAKESHOP", "UPI/P2M/000000000005/FAKESHOP /UPI/TESTBANK"]


def page(*rows: Line, opening_amt: str, debits: str, credits: str, closing_amt: str) -> list[Line]:
    last = rows[-1].top if rows else 281
    return [HEADER, opening(281, opening_amt), *rows, totals(last + 22, debits, credits),
            closing(last + 42, closing_amt)]


def test_reconciles() -> None:
    p = page(text_line(294, "UPI/P2M/000000000003/FAKESHOP"),
             dated(303, "05-01-2026", "", "300.00", False, "700.00"),
             dated(316, "06-01-2026", "NEFT/TESTREF002/TEST HOLDER", "50.00", True, "750.00"),
             opening_amt="1000.00", debits="300.00", credits="50.00", closing_amt="750.00")
    r = f.build_result([p], FIRST_PAGE)
    assert r.format == "axis_savings"
    assert r.account_mask == "1234"
    assert (r.period.start, r.period.end) == (dt.date(2026, 1, 1), dt.date(2026, 3, 31))
    assert [t.direction for t in r.transactions] == ["debit", "credit"]
    assert [t.line_no for t in r.transactions] == [1, 2]
    assert r.summary == {"opening_minor": 100000, "debit_total_minor": 30000,
                         "credit_total_minor": 5000, "closing_minor": 75000}
    assert r.reconciliation.ok
    checks = {c.name: c for c in r.reconciliation.checks}
    assert list(checks) == ["debit_total", "credit_total", "balance_equation", "running_balance"]
    assert checks["running_balance"].actual_minor == 0
    assert all(c.difference_minor == 0 for c in r.reconciliation.checks)


def test_balance_that_does_not_follow_is_counted() -> None:
    p = page(dated(294, "05-01-2026", "FAKESHOP", "300.00", False, "800.00"),
             opening_amt="1000.00", debits="300.00", credits="0.00", closing_amt="800.00")
    r = f.build_result([p], FIRST_PAGE)
    checks = {c.name: c for c in r.reconciliation.checks}
    assert checks["running_balance"].actual_minor == 1
    assert not r.reconciliation.ok


def test_no_rows_reconciles() -> None:
    p = page(opening_amt="1000.00", debits="0.00", credits="0.00", closing_amt="1000.00")
    r = f.build_result([p], FIRST_PAGE)
    assert r.transactions == []
    assert r.reconciliation.ok


def test_group_without_date_raises() -> None:
    with pytest.raises(ParseError) as e:
        f.parse_group([text_line(300, "UPI/P2M/000000000004/FAKESHOP")], COLS)
    assert e.value.code == "unsupported_format"


def test_unplaced_word_raises() -> None:
    group = [text_line(300, "STRAY", x0=95.0),
             dated(309, "03-01-2026", "FAKESHOP", "250.00", False, "1750.00")]
    with pytest.raises(ParseError) as e:
        f.parse_group(group, COLS)
    assert e.value.code == "unsupported_format"


def test_lines_from_words_groups_by_top() -> None:
    words = [Word(200, 210, 100.5, "b"), Word(100, 110, 100.0, "a"), Word(100, 110, 109.0, "c")]
    lines = f.lines_from_words(words)
    assert [[w.text for w in ln.words] for ln in lines] == [["a", "b"], ["c"]]


def test_detect() -> None:
    assert f.detect(FIRST_PAGE)
    assert not f.detect("STATEMENT OF ACCOUNT\nIDFC FIRST BANK")
