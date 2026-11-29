"""Money parsing. Money is integer paise everywhere; never floats."""

import re

# Indian (1,50,000.00) and western (4,182,905.70) grouping both accepted;
# grouping commas are stripped, not validated. At most two decimals.
_AMOUNT = re.compile(r"^\d+(\.\d{1,2})?$")


def parse_inr(text: str) -> int:
    """Parse an INR amount string to paise.

    pdfplumber renders the rupee sign as a leading ``C`` in HDFC card PDFs,
    so one leading ``C`` is stripped.
    """
    s = text.strip()
    if s[:1] == "C":
        s = s[1:]
    s = s.replace(",", "")
    if not _AMOUNT.match(s):
        raise ValueError("not an INR amount")
    whole, _, frac = s.partition(".")
    return int(whole) * 100 + int(frac.ljust(2, "0") or "0")
