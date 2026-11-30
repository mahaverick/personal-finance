import types

import pytest

from app import formats
from app.errors import ParseError


def _mod(name: str, hit: bool, calls: list[str]) -> types.ModuleType:
    m = types.ModuleType(name)
    m.detect = lambda text: hit
    m.parse = lambda pdf: calls.append(name) or "result"
    return m


def test_expected_format_tried_first(monkeypatch) -> None:
    calls: list[str] = []
    monkeypatch.setattr(formats, "REGISTRY", {
        "hdfc_savings": _mod("a", True, calls),
        "hdfc_credit_card": _mod("b", True, calls),
    })
    assert formats.parse_with_registry(None, "x", "hdfc_credit_card") == "result"
    assert calls == ["b"]


def test_no_match_unsupported(monkeypatch) -> None:
    monkeypatch.setattr(formats, "REGISTRY", {"hdfc_savings": _mod("a", False, [])})
    with pytest.raises(ParseError) as e:
        formats.parse_with_registry(None, "x", None)
    assert e.value.code == "unsupported_format"


FIRST_PAGES = {
    "hdfc_savings": "PageNo.:1\nAccountNo : 50100999991234\n"
                    "Date Narration Chq./Ref.No. ValueDt WithdrawalAmt. DepositAmt. ClosingBalance",
    "hdfc_credit_card": "TEST Credit Card Statement\n"
                        "TEST CARDHOLDER Credit Card No. 123456XXXXXX9876\n"
                        "Billing Period 21 Dec, 2025 - 20 Jan, 2026",
    "icici_credit_card": "TEST HOLDER\nCREDIT CARD STATEMENT\n"
                         "Statement period : September 29, 2026 to October 28, 2026\n"
                         "write to help@icicibank.com",
    "idfc_savings": "STATEMENT OF ACCOUNT\nIDFC FIRST BANK\nACCOUNT NO : 00000001234\n"
                    "STATEMENT PERIOD : 2026-04-01 TO 2026-04-30",
    "axis_savings": "TEST HOLDER\nStatement of Axis Account No: 00000001234 for the period "
                    "(From: 01-01-2026\nTo: 31-03-2026)\nTran Date Chq No Particulars",
}


@pytest.mark.parametrize("fmt", sorted(FIRST_PAGES))
def test_each_first_page_matches_one_format(fmt: str) -> None:
    assert set(FIRST_PAGES) == set(formats.REGISTRY)
    hits = [name for name, m in formats.REGISTRY.items() if m.detect(FIRST_PAGES[fmt])]
    assert hits == [fmt]
