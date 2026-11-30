"""Unit tests on synthetic statement text (fake names and amounts)."""

import datetime as dt

import pytest

from app.errors import ParseError
from app.formats import icici_credit_card as ic

FIRST_PAGE = """TEST HOLDER
SSTTAATTEEMMEENNTT DDAATTEE
October 28, 2026
PPAAYYMMEENNTT DDUUEE DDAATTEE
November 15, 2026
Total Amount due
`7,000.00 = + + -
Minimum Amount due CREDIT SUMMARY
`350.00
Credit Limit (Including cash) Available Credit (Including cash) Cash Limit Available Cash
Interest will be charged if your total amount due is not paid `1,00,000.00 `93,000.00 `10,000.00 `10,000.00
Statement period : September 29, 2026 to October 28, 2026
CREDIT CARD STATEMENT
Previous Balance Purchases / Charges Cash Advances Payments / Credits
`10,000.00 `2,000.00 `0.00 `5,000.00
For any query write to help@icicibank.com""".split("\n")

TABLE = [
    "0000XXXXXXXX9999",
    "28/10/2026 11111111110 Interest Charges 0 1,000.00",
    "28/10/2026 11111111111 SGST-CI@9% 0 90.00",
    "4000XXXXXXXX1234",
    "100% 29/09/2026 11111111112 FAKESHOP MUMBAI IN -9 199.00 CR",
    "05/10/2026 11111111113 FAKESHOP PUNE 50 1,004.00",
    "IN",
    "EARNINGS",
]


def test_detect() -> None:
    assert ic.detect("\n".join(FIRST_PAGE))
    assert not ic.detect("TEST Credit Card Statement\nCredit Card No. 123456XXXXXX9876\n"
                         "Billing Period 21 Dec, 2025 - 20 Jan, 2026")
    assert not ic.detect("CREDIT CARD STATEMENT\nsome other bank")


def test_header_period() -> None:
    assert ic.parse_header("\n".join(FIRST_PAGE)) == (dt.date(2026, 9, 29), dt.date(2026, 10, 28))


def test_summary_backtick_amounts() -> None:
    s = ic.parse_summary("\n".join(FIRST_PAGE))
    assert (s["previous_dues_minor"], s["purchases_minor"], s["cash_advances_minor"],
            s["payments_minor"]) == (1000000, 200000, 0, 500000)
    assert (s["total_due_minor"], s["minimum_due_minor"], s["due_date"]) == (
        700000, 35000, "2026-11-15")
    assert (s["credit_limit_minor"], s["available_limit_minor"]) == (10000000, 9300000)


def test_lines_credit_and_negative_points() -> None:
    mask, txns = ic.parse_lines([["4000XXXXXXXX1234",
                                  "29/09/2026 11111111111 FAKESHOP MUMBAI IN -9 199.00 CR"]])
    assert mask == "1234"
    t = txns[0]
    assert (t.direction, t.amount_minor, t.reference, t.date) == (
        "credit", 19900, "11111111111", dt.date(2026, 9, 29))
    assert t.description == "FAKESHOP MUMBAI IN"


def test_percent_token_and_wrapped_lines_ignored() -> None:
    _, txns = ic.parse_lines([TABLE])
    assert [t.amount_minor for t in txns] == [100000, 9000, 19900, 100400]
    assert txns[2].date == dt.date(2026, 9, 29)


def test_interest_block_belongs_to_card() -> None:
    mask, txns = ic.parse_lines([TABLE[:3] + ["4000XXXXXXXX1234",
                                              "05/10/2026 11111111113 FAKESHOP PUNE 50 1,004.00"]])
    assert mask == "1234" and len(txns) == 3
    r = ic.build_result([FIRST_PAGE, TABLE])
    assert r.summary["finance_charges_minor"] == 100000  # GST excluded
    assert r.account_mask == "1234"


def test_no_interest_block() -> None:
    r = ic.build_result([FIRST_PAGE, TABLE[3:]])
    assert r.summary["finance_charges_minor"] == 0
    assert len(r.transactions) == 2


def test_addon_card_lines_kept() -> None:
    page = [*TABLE[:-1], "4000XXXXXXXX5678",
            "06/10/2026 11111111114 FAKESHOP GOA 5 100.00", "EARNINGS"]
    mask, txns = ic.parse_lines([page])
    assert mask == "1234"
    assert len(txns) == 5 and txns[-1].amount_minor == 10000
    assert all(t.cardholder is None for t in txns)
    assert ic.build_result([FIRST_PAGE, page]).summary["finance_charges_minor"] == 100000


def test_reconciliation_net() -> None:
    page = ["4000XXXXXXXX1234",
            "01/10/2026 11111111115 FAKESHOP A 1 2,000.00",
            "02/10/2026 11111111116 BBPS Payment received 0 5,000.00 CR"]
    r = ic.build_result([FIRST_PAGE, page])
    assert r.reconciliation.ok
    by = {c.name: c for c in r.reconciliation.checks}
    assert by["net"].difference_minor == 0
    assert set(by) == {"net", "purchases_vs_debits", "credits_vs_payments"}
    page[1] = "01/10/2026 11111111115 FAKESHOP A 1 9,000.00"
    assert not ic.build_result([FIRST_PAGE, page]).reconciliation.ok


def test_unplaceable_line_raises() -> None:
    with pytest.raises(ParseError) as e:
        ic.parse_lines([["4000XXXXXXXX1234", "01/10/2026 11111111115 FAKESHOP NO AMOUNT"]])
    assert e.value.code == "unsupported_format"


def test_no_card_header_raises() -> None:
    with pytest.raises(ParseError):
        ic.parse_lines([["0000XXXXXXXX9999", "28/10/2026 1 Interest Charges 0 1.00"]])


def test_limits_ignore_amounts_row_placed_first() -> None:
    lines = [
        "Previous Balance Purchases / Charges Cash Advances Payments / Credits",
        "`10,000.00 `2,000.00 `0.00 `5,000.00",
        "Total Amount due",
        "`7,000.00 = + + -",
        "Credit Limit (Including cash) Available Credit (Including cash) Cash Limit Available Cash",
        "Interest will be charged if your total amount due is not paid "
        "`1,00,000.00 `93,000.00 `10,000.00 `10,000.00",
    ]
    s = ic.parse_summary("\n".join(lines))
    assert (s["credit_limit_minor"], s["available_limit_minor"]) == (10000000, 9300000)
    s = ic.parse_summary("\n".join(lines[:4]))
    assert s["credit_limit_minor"] is None
