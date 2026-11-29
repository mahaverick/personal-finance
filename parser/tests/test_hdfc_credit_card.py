"""Unit tests on synthetic statement lines (fake names and amounts)."""

import datetime as dt

from app.formats import hdfc_credit_card as h

FIRST_PAGE = """TEST Credit Card Statement
TEST CARDHOLDER Credit Card No. 123456XXXXXX9876
Statement Date 20 Jan, 2026
Billing Period 21 Dec, 2025 - 20 Jan, 2026
_ C1,000.00
C500.00 C200.00 + C600.00 + C100.00 =
TOTAL CREDIT LIMIT AVAILABLE CREDIT LIMIT AVAILABLE CASH LIMIT MINIMUM DUE DUE DATE
C250.00 09 Feb, 2026
C5,00,000 C2,00,000 C1,00,000""".split("\n")


COLS = "DATE & TIME TRANSACTION DESCRIPTION REWARDS AMOUNT PI"


def rows(lines: list[str]) -> list[h.Row]:
    return h.parse_rows([["Domestic Transactions", COLS, "TEST CARDHOLDER", *lines]])


def test_credit_marker_vs_reward_points() -> None:
    r = rows([
        "01/01/2026| 10:00 FAKE CAFEPUNE + 105 C 1,234.00 l",
        "02/01/2026| 11:00 CREDIT CARD PAYMENTNet Banking (Ref# 123) + C 2,000.00 l",
    ])
    assert (r[0].description, r[0].amount_minor, r[0].credit) == ("FAKE CAFEPUNE", 123400, False)
    assert (r[1].amount_minor, r[1].credit) == (200000, True)
    assert "CREDIT CARD PAYMENT" in r[1].description
    assert r[0].date == dt.date(2026, 1, 1) and r[0].time == dt.time(10, 0)


def test_negative_reward_points_line() -> None:
    r = rows(["03/01/2026| 12:00 FAKE SHOPMUMBAI - 5 C 99.00 l"])
    assert (r[0].description, r[0].amount_minor, r[0].credit) == ("FAKE SHOPMUMBAI", 9900, False)


def test_igst_multiline_description_joined() -> None:
    r = rows([
        "IGST-VPS0000000000-RATE 18.0 -23 (Ref#",
        "04/01/2026 | 09:00 C 9.99 l",
        "ST00000000)",
        "CONSOLIDATED FCY MARKUP FEE",
        "05/01/2026 | 09:00 C 1.00 l",
    ])
    assert "IGST" in r[0].description and "(Ref#" in r[0].description
    assert r[0].description.endswith("ST00000000)")
    assert r[0].amount_minor == 999
    assert r[1].description.startswith("CONSOLIDATED FCY MARKUP FEE")
    assert len(r) == 2


def test_international_section_flag() -> None:
    r = h.parse_rows([[
        "Domestic Transactions", "01/01/2026| 10:00 A SHOP C 1.00 l",
        "International Transactions", "02/01/2026| 10:00 B SHOP C 2.00 l",
    ]])
    assert [x.international for x in r] == [False, True]


def test_cardholder_header_assigns_cardholder() -> None:
    r = h.parse_rows([[
        "Domestic Transactions", COLS, "TEST CARDHOLDER", "01/01/2026| 10:00 A SHOP C 1.00 l",
        "International Transactions", COLS, "ADD ON PERSON",
        "02/01/2026| 10:00 B SHOP C 2.00 l",
        "*Transaction time captured in IST Zone.",
        "IGST CGST SGST REVERSAL TOTAL GST",
    ]])
    assert [x.cardholder for x in r] == ["TEST CARDHOLDER", "ADD ON PERSON"]


def test_cardholder_ckyc_suffix_stripped() -> None:
    r = h.parse_rows([[
        "Domestic Transactions", COLS, "TEST CARDHOLDER [CKYC ID : 00000000000000 ]",
        "01/01/2026| 10:00 A SHOP C 1.00 l",
    ]])
    assert r[0].cardholder == "TEST CARDHOLDER"


def test_uppercase_continuation_and_headers_are_not_cardholders() -> None:
    r = h.parse_rows([[
        "Domestic Transactions", COLS, "TEST CARDHOLDER",
        "01/01/2026| 10:00 A SHOP C 1.00 l",
        "UPPER CASE WRAPPED MERCHANT",
        "02/01/2026| 10:00 B SHOP C 2.00 l",
        "INTERNATIONAL TRANSACTIONS",
        COLS,
        "03/01/2026| 10:00 C SHOP C 3.00 l",
        "REWARDS PROGRAM POINTS SUMMARY",
        "ANOTHER UPPER LINE",
        "04/01/2026| 10:00 D SHOP C 4.00 l",
    ]])
    assert {x.cardholder for x in r} == {"TEST CARDHOLDER"}
    assert [x.international for x in r] == [False, False, True]


def test_due_date_alternate_layout_and_missing_fields() -> None:
    alt = FIRST_PAGE[:-3] + [
        "MINIMUM DUE DUE DATE",
        "Some interleaved label",
        "C250.00 09 Feb, 2026 extra",
        "C5,00,000 C2,00,000 C1,00,000",
    ]
    s = h.parse_summary("\n".join(alt))
    assert (s["minimum_due_minor"], s["due_date"]) == (25000, "2026-02-09")
    bare = h.parse_summary("\n".join(FIRST_PAGE[:6]))
    assert bare["total_due_minor"] == 100000
    assert bare["due_date"] is None and bare["minimum_due_minor"] is None
    assert bare["credit_limit_minor"] is None


def test_summary_and_due_date_parse() -> None:
    mask, start, end = h.parse_header("\n".join(FIRST_PAGE))
    assert (mask, start, end) == ("9876", dt.date(2025, 12, 21), dt.date(2026, 1, 20))
    s = h.parse_summary("\n".join(FIRST_PAGE))
    assert s == {
        "previous_dues_minor": 50000, "payments_minor": 20000, "purchases_minor": 60000,
        "finance_charges_minor": 10000, "total_due_minor": 100000,
        "minimum_due_minor": 25000, "due_date": "2026-02-09",
        "credit_limit_minor": 50000000, "available_limit_minor": 20000000,
    }


def test_total_due_without_underscore() -> None:
    lines = [ln.replace("_ C1,000.00", "C1,000.00") for ln in FIRST_PAGE]
    assert h.parse_summary("\n".join(lines))["total_due_minor"] == 100000


def test_net_check_passes_when_columns_differ_but_net_matches() -> None:
    # summary: prev 500 - paid 200 + purchases 600 + finance 100 = 1000
    # parsed: debits 700 (split differently), credits 200 -> net 500-200+700 = 1000
    page = FIRST_PAGE + [
        "Domestic Transactions",
        "01/01/2026| 10:00 FAKE SHOPPUNE C 700.00 l",
        "02/01/2026| 10:00 PAYMENT RECEIVED + C 200.00 l",
    ]
    r = h.build_result([page])
    assert r.reconciliation.ok
    by = {c.name: c for c in r.reconciliation.checks}
    assert by["net"].difference_minor == 0
    assert by["debits_vs_purchases_plus_finance"].difference_minor == 0
    page[-2] = "01/01/2026| 10:00 FAKE SHOPPUNE C 650.00 l"
    page.append("03/01/2026| 10:00 FAKE FEEPUNE C 50.00 l")
    r = h.build_result([page])
    assert r.reconciliation.ok
    assert r.format == "hdfc_credit_card" and r.account_mask == "9876"


def test_net_check_fails_on_mismatch() -> None:
    page = FIRST_PAGE + ["Domestic Transactions", "01/01/2026| 10:00 FAKE SHOPPUNE C 900.00 l"]
    assert not h.build_result([page]).reconciliation.ok


def test_detect() -> None:
    assert h.detect("\n".join(FIRST_PAGE))
    assert not h.detect("AccountNo : 123 Narration")
