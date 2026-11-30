"""Format registry. Each format module exports:

    detect(text_first_page: str) -> bool
    parse(pdf) -> ParseResult

_register_builtin adds the built-in formats to REGISTRY.
"""

from collections.abc import Callable
from types import ModuleType

import pdfplumber

from app.errors import ParseError
from app.schema import ParseResult

REGISTRY: dict[str, ModuleType] = {}


def register(name: str, module: ModuleType) -> None:
    REGISTRY[name] = module


def parse_with_registry(
    pdf: pdfplumber.PDF, first_page_text: str, expected_format: str | None
) -> ParseResult:
    """Try expected_format first, then the rest, by detect()."""
    names = list(REGISTRY)
    if expected_format in REGISTRY:
        names.remove(expected_format)
        names.insert(0, expected_format)
    for name in names:
        module = REGISTRY[name]
        detect: Callable[[str], bool] = module.detect
        if detect(first_page_text):
            return module.parse(pdf)
    raise ParseError("unsupported_format")


def _register_builtin() -> None:
    from app.formats import (
        axis_savings,
        hdfc_credit_card,
        hdfc_savings,
        icici_credit_card,
        idfc_savings,
    )

    register("hdfc_savings", hdfc_savings)
    register("hdfc_credit_card", hdfc_credit_card)
    register("icici_credit_card", icici_credit_card)
    register("idfc_savings", idfc_savings)
    register("axis_savings", axis_savings)


_register_builtin()
