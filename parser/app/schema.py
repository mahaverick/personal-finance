import datetime as dt
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel

FormatName = Literal[
    "hdfc_savings",
    "hdfc_credit_card",
    "icici_credit_card",
    "idfc_savings",
    "axis_savings",
    "zerodha_holdings",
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
    kind: Literal["statement"] = "statement"
    format: FormatName
    account_mask: str
    period: Period
    summary: dict[str, int | str | None]
    transactions: list[Transaction]
    reconciliation: Reconciliation


class AssetSummary(BaseModel):
    invested_minor: int
    present_minor: int
    pnl_minor: int


class HoldingsSummary(BaseModel):
    equity: AssetSummary
    mutual_funds: AssetSummary
    total: AssetSummary


class Holding(BaseModel):
    asset_class: Literal["equity", "mutual_fund"]
    symbol: str
    isin: str
    sector: str | None = None
    instrument_type: str | None = None
    # Decimal quantities serialise as strings in JSON (MF units are fractional).
    quantity: Decimal
    quantity_available: Decimal
    quantity_long_term: Decimal | None = None
    quantity_pledged_margin: Decimal
    quantity_pledged_loan: Decimal
    quantity_discrepant: Decimal
    average_price_minor: int
    last_price_minor: int
    invested_minor: int
    present_minor: int
    pnl_minor: int
    line_no: int


class HoldingsReconciliation(BaseModel):
    ok: bool
    checks: list[Check]
    quantity_basis: Literal["held", "available"]


class HoldingsResult(BaseModel):
    kind: Literal["holdings"] = "holdings"
    format: Literal["zerodha_holdings"] = "zerodha_holdings"
    account_ref: str
    as_of: dt.date
    summary: HoldingsSummary
    holdings: list[Holding]
    reconciliation: HoldingsReconciliation
