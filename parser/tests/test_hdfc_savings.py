"""Unit tests on synthetic statement lines (fake names and amounts)."""

import datetime as dt

import pytest

from app.errors import ParseError
from app.formats import hdfc_savings as h

HEADER = [
    "PageNo.:1",
    "AccountNo : 50100999991234",
    "From : 01/04/2026 To : 30/04/2026",
    "Date Narration Chq./Ref.No. ValueDt WithdrawalAmt. DepositAmt. ClosingBalance",
]
CONT_HEADER = ["PageNo.:2", "AccountBranch : TESTVILLE", "Statementof account"]
FOOTER = ["*Closingbalanceincludesfundsearmarkedforhold"]
SUMMARY = [
    "STATEMENTSUMMARY :-",
    "OpeningBalance DrCount CrCount Debits Credits ClosingBal",
    "1,000.00 2 1 300.00 50.00 750.00",
]


def test_row_with_ref_and_balances_parses() -> None:
    rows = h.parse_rows([HEADER + ["02/04/26 UPI-FAKESHOP 0000111 02/04/26 100.00 900.00"]])
    assert len(rows) == 1
    r = rows[0]
    assert r.date == dt.date(2026, 4, 2)
    assert (r.description, r.reference) == ("UPI-FAKESHOP", "0000111")
    assert (r.amount_minor, r.balance_minor) == (10000, 90000)


def test_continuation_lines_join_narration() -> None:
    rows = h.parse_rows([HEADER + [
        "02/04/26 UPI-FAKE 0000111 02/04/26 100.00 900.00",
        "SHOP-NAME",
        "@OKBANK-1234",
    ]])
    assert rows[0].description == "UPI-FAKE SHOP-NAME @OKBANK-1234"


def test_second_page_without_header_still_parses() -> None:
    rows = h.parse_rows([
        HEADER + ["02/04/26 A 1 02/04/26 100.00 900.00"] + FOOTER,
        CONT_HEADER + ["03/04/26 B 2 03/04/26 50.00 950.00"] + FOOTER,
    ])
    assert [r.description for r in rows] == ["A", "B"]


def test_footer_lines_are_ignored() -> None:
    rows = h.parse_rows([
        HEADER + ["02/04/26 A 1 02/04/26 100.00 900.00"] + FOOTER + ["Contentsofthis"] + SUMMARY,
    ])
    assert len(rows) == 1 and rows[0].description == "A"


def test_bank_name_footer_line_is_not_narration() -> None:
    # Every real page's footer starts with the bank's name on its own line,
    # just above the closing-balance note; it must not join the page's last row.
    rows = h.parse_rows([
        HEADER + ["02/04/26 A 1 02/04/26 100.00 900.00", "HDFCBANKLIMITED"] + FOOTER,
        CONT_HEADER + ["03/04/26 B 2 03/04/26 50.00 950.00", "HDFC BANK LIMITED"] + FOOTER,
    ])
    assert [r.description for r in rows] == ["A", "B"]


def test_narration_wrapping_onto_next_page_skips_footer() -> None:
    rows = h.parse_rows([
        HEADER + ["02/04/26 UPI-FAKE 1 02/04/26 100.00 900.00", "HDFCBANKLIMITED"] + FOOTER,
        CONT_HEADER + ["SHOP-NAME", "03/04/26 B 2 03/04/26 50.00 950.00"],
    ])
    assert [r.description for r in rows] == ["UPI-FAKE SHOP-NAME", "B"]


def test_direction_from_balance_delta() -> None:
    rows = h.parse_rows([HEADER + [
        "02/04/26 A 1 02/04/26 100.00 900.00",
        "03/04/26 B 2 03/04/26 50.00 950.00",
        "04/04/26 C 3 04/04/26 200.00 750.00",
    ]])
    assert h.assign_directions(rows, 100000) == ["debit", "credit", "debit"]


def test_first_row_direction_from_opening_balance() -> None:
    credit_first = h.parse_rows([HEADER + ["02/04/26 A 1 02/04/26 100.00 1,100.00"]])
    assert h.assign_directions(credit_first, 100000) == ["credit"]
    debit_first = h.parse_rows([HEADER + ["02/04/26 A 1 02/04/26 100.00 900.00"]])
    assert h.assign_directions(debit_first, 100000) == ["debit"]


def test_direction_inconsistent_raises() -> None:
    rows = h.parse_rows([HEADER + ["02/04/26 A 1 02/04/26 100.00 555.00"]])
    with pytest.raises(ParseError):
        h.assign_directions(rows, 100000)


def test_summary_line_parses() -> None:
    s = h.parse_summary([HEADER + SUMMARY])
    assert s == {
        "opening_minor": 100000, "closing_minor": 75000,
        "debit_total_minor": 30000, "credit_total_minor": 5000,
        "debit_count": 2, "credit_count": 1,
    }


def test_header_account_and_period() -> None:
    assert h.parse_header("\n".join(HEADER)) == (
        "1234", dt.date(2026, 4, 1), dt.date(2026, 4, 30))


def test_detect() -> None:
    assert h.detect("\n".join(HEADER))
    assert not h.detect("Nothing a bank would print")


def _lines(*rows: str) -> list[list[str]]:
    return [HEADER + list(rows) + SUMMARY]


def test_reconciles_when_matching() -> None:
    res = h.build_result(_lines(
        "02/04/26 A 1 02/04/26 100.00 900.00",
        "03/04/26 B 2 03/04/26 50.00 950.00",
        "04/04/26 C 3 04/04/26 200.00 750.00",
    ))
    assert res.reconciliation.ok
    assert {c.name for c in res.reconciliation.checks} == {
        "debit_total", "credit_total", "debit_count", "credit_count", "balance_equation"}
    assert res.account_mask == "1234" and res.format == "hdfc_savings"
    assert [t.line_no for t in res.transactions] == [1, 2, 3]


def test_mismatch_reports_difference() -> None:
    # summary says 2 debits totalling 300.00; rows only hold one 100.00 debit
    res = h.build_result(_lines("02/04/26 A 1 02/04/26 100.00 900.00"))
    assert not res.reconciliation.ok
    c = {c.name: c for c in res.reconciliation.checks}
    assert c["debit_total"].expected_minor == 30000
    assert c["debit_total"].actual_minor == 10000
    assert c["debit_total"].difference_minor == -20000
    assert c["debit_count"].difference_minor == -1
