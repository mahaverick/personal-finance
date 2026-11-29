import pytest

from app.money import parse_inr


@pytest.mark.parametrize(
    ("text", "paise"),
    [
        ("0.00", 0),
        ("1,50,000.00", 15000000),
        ("C31,417.00", 3141700),
        ("C2,74,806.35", 27480635),
        ("4,182,905.70", 418290570),
        ("12", 1200),
        ("5.5", 550),
    ],
)
def test_parse_inr(text: str, paise: int) -> None:
    assert parse_inr(text) == paise


@pytest.mark.parametrize("bad", ["", "abc", "1.234", "1..0"])
def test_parse_inr_rejects(bad: str) -> None:
    with pytest.raises(ValueError):
        parse_inr(bad)
