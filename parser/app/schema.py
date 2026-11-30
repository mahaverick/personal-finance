import datetime as dt
from typing import Literal

from pydantic import BaseModel

FormatName = Literal[
    "hdfc_savings", "hdfc_credit_card", "icici_credit_card", "idfc_savings", "axis_savings"
]
ErrorCode = Literal[
    "password_required",
    "password_incorrect",
    "unsupported_format",
    "unreadable_pdf",
    "too_many_pages",
    "parse_timeout",
    "file_too_large",
]


class ParseRequest(BaseModel):
    file_b64: str
    password: str | None = None
    expected_format: str | None = None


class Period(BaseModel):
    start: dt.date
    end: dt.date


class Transaction(BaseModel):
    date: dt.date
    time: dt.time | None = None
    description: str
    amount_minor: int
    direction: Literal["debit", "credit"]
    reference: str | None = None
    balance_minor: int | None = None
    cardholder: str | None = None
    is_international: bool = False
    line_no: int


class Check(BaseModel):
    name: str
    expected_minor: int
    actual_minor: int
    difference_minor: int


class Reconciliation(BaseModel):
    ok: bool
    checks: list[Check]


class ParseResult(BaseModel):
    format: FormatName
    account_mask: str
    period: Period
    summary: dict[str, int | str | None]
    transactions: list[Transaction]
    reconciliation: Reconciliation
