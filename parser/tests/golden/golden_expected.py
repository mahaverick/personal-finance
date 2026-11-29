"""Where the golden tests find the real statements and what they must read as.

Neither the statements nor the figures they hold are committed. Both live in
FINANCE_SAMPLES_DIR: the PDFs, and `golden-expected.json` with each format's
file names and expected totals (see parser/README.md). Without them the
golden tests skip.
"""

import json
import os
from pathlib import Path
from typing import Any

SAMPLES = Path(os.environ.get("FINANCE_SAMPLES_DIR", "~/Personal/Finance")).expanduser()
_FILE = SAMPLES / "golden-expected.json"


def expected(fmt: str) -> dict[str, Any] | None:
    """The expected values for one format, or None when none are saved."""
    if not _FILE.exists():
        return None
    data: dict[str, Any] = json.loads(_FILE.read_text())
    return data.get(fmt)
