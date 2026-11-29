"""Unit tests on synthetic statement lines (fake names and amounts)."""

import datetime as dt

import pytest

from app.errors import ParseError
from app.formats import hdfc_savings
from app.formats import idfc_savings as f

TITLE = ["STATEMENT OF ACCOUNT"]
ACCOUNT = ["CUSTOMER ID : 1000000001", "ACCOUNT NO : 00000001234",
           "STATEMENT PERIOD : 2026-04-01 TO 2026-04-30"]
SUMMARY_HEAD = "Opening Balance Total Debit Total Credit Closing Balance"
TABLE_HEAD = ["Transaction Value Date Particulars Cheque Debit Credit Balance", "Date No"]


def head(summary: str = "10,000.00 500.00 1,000.00 10,500.00", opening: str = "10,000.00") -> list[str]:
    return [*TITLE, "IDFC FIRST BANK", *ACCOUNT, "TEST HOLDER", SUMMARY_HEAD, summary,
            "Transaction Details", *TABLE_HEAD, f"Opening Balance {opening}"]


FOOT = ["REGISTERED OFFICE: TEST TOWER, TESTVILLE", "Page 1 of 2"]
PAGE2 = [*TITLE, *ACCOUNT, SUMMARY_HEAD, "10,000.00 500.00 1,000.00 10,500.00", *TABLE_HEAD]
END = ["------- End of the statement -------", "IMPORTANT MESSAGE", "Some notice 1,000.00 2,000.00"]


def test_header_reads_mask_and_period() -> None:
    assert f.parse_header("\n".join(ACCOUNT)) == ("1234", dt.date(2026, 4, 1), dt.date(2026, 4, 30))


def test_row_with_wrapped_particulars() -> None:
    page = head() + [
        "02-Apr-2026 02-Apr-2026 NEFT/TESTREF001/TEST 1,000.00 11,000.00",
        "HOLDER/HDFC0000001/1234/", "Rent",
    ]
    rows = f.parse_rows([page])
    assert len(rows) == 1
    r = rows[0]
    assert r.date == dt.date(2026, 4, 2)
    assert r.description == "NEFT/TESTREF001/TEST HOLDER/HDFC0000001/1234/ Rent"
    assert (r.amount_minor, r.balance_minor, r.reference) == (100000, 1100000, None)


def test_row_continues_after_page_break() -> None:
    row = "02-Apr-2026 02-Apr-2026 NEFT/TESTREF001/TEST 1,000.00 11,000.00"
    broken = f.parse_rows([head() + [row, "HOLDER/HDFC0000001/", *FOOT], [*PAGE2, "1234/ Rent"]])
    whole = f.parse_rows([head() + [row, "HOLDER/HDFC0000001/", "1234/ Rent"]])
    assert [r.description for r in broken] == [r.description for r in whole]
    assert broken[0].description == "NEFT/TESTREF001/TEST HOLDER/HDFC0000001/ 1234/ Rent"


def test_summary_and_reconciliation_ok() -> None:
    page = head() + [
        "02-Apr-2026 02-Apr-2026 UPI/FAKESHOP 500.00 9,500.00",
        "03-Apr-2026 03-Apr-2026 NEFT/TESTREF002/TEST 1,000.00 10,500.00",
        *END,
    ]
    r = f.build_result([page])
    assert r.format == "idfc_savings"
    assert r.account_mask == "1234"
    assert [t.direction for t in r.transactions] == ["debit", "credit"]
    assert r.summary == {"opening_minor": 1000000, "debit_total_minor": 50000,
                         "credit_total_minor": 100000, "closing_minor": 1050000}
    assert r.reconciliation.ok
    assert [c.name for c in r.reconciliation.checks] == [
        "debit_total", "credit_total", "balance_equation", "running_balance"]
    assert all(c.difference_minor == 0 for c in r.reconciliation.checks)


def test_empty_period_reconciles() -> None:
    page = head("5,000.00 0.00 0.00 5,000.00", "5,000.00") + END
    r = f.build_result([page])
    assert r.transactions == []
    assert r.reconciliation.ok


def test_unplaceable_balance_raises() -> None:
    page = head() + ["02-Apr-2026 02-Apr-2026 UPI/FAKESHOP 500.00 9,000.00"]
    with pytest.raises(ParseError) as e:
        f.build_result([page])
    assert e.value.code == "unsupported_format"


def test_detect() -> None:
    assert f.detect("\n".join(head()))
    assert not f.detect("AccountNo : 50100999991234\nDate Narration Chq./Ref.No.")
    assert not hdfc_savings.detect("\n".join(head()))


def test_date_like_continuation_stays_in_description() -> None:
    page = head() + [
        "31-Mar-2026 31-Mar-2026 SB:00000001234:Int.Pd:01-01-2026 to 31- 100.00 10,100.00",
        "03-2026",
        "01-Apr-2026 01-Apr-2026 UPI/FAKESHOP 100.00 10,000.00",
    ]
    rows = f.parse_rows([page])
    assert len(rows) == 2
    assert rows[0].description == "SB:00000001234:Int.Pd:01-01-2026 to 31- 03-2026"
    assert (rows[0].amount_minor, rows[0].balance_minor) == (10000, 1010000)


def test_row_start_that_is_not_a_row_raises() -> None:
    page = head() + ["02-Apr-2026 02-Apr-2026 UPI/FAKESHOP 500.00"]
    with pytest.raises(ParseError) as e:
        f.parse_rows([page])
    assert e.value.code == "unsupported_format"


def test_row_outside_a_table_raises() -> None:
    page2 = [*TITLE, *ACCOUNT, "02-Apr-2026 02-Apr-2026 UPI/FAKESHOP 500.00 9,500.00"]
    with pytest.raises(ParseError) as e:
        f.parse_rows([head(), page2])
    assert e.value.code == "unsupported_format"
