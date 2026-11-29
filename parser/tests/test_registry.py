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
