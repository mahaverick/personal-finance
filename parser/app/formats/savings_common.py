"""Pieces shared by the savings-account statement formats. Money is integer paise."""

import datetime as dt
from dataclasses import dataclass
from typing import Literal

from app.errors import ParseError
from app.schema import Check

TOLERANCE_MINOR = 100

Direction = Literal["debit", "credit"]


@dataclass
class Row:
    date: dt.date
    description: str
    reference: str | None
    amount_minor: int
    balance_minor: int


def assign_directions(rows: list[Row], opening_minor: int) -> list[Direction]:
    """Direction of each row from the change in running balance."""
    out: list[Direction] = []
    prev = opening_minor
    for r in rows:
        delta = r.balance_minor - prev
        if delta == r.amount_minor:
            out.append("credit")
        elif delta == -r.amount_minor:
            out.append("debit")
        else:
            raise ParseError("unsupported_format")
        prev = r.balance_minor
    return out


def check(name: str, expected: int, actual: int, exact: bool = False) -> tuple[Check, bool]:
    diff = actual - expected
    ok = diff == 0 if exact else abs(diff) <= TOLERANCE_MINOR
    return Check(name=name, expected_minor=expected, actual_minor=actual,
                 difference_minor=diff), ok
