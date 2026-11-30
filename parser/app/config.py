"""Limits, read from the environment once at import. Defaults are safe for a
household-sized statement; override with the PARSER_* variables."""

import os


def _int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    return int(raw) if raw else default


def _float(name: str, default: float) -> float:
    raw = os.environ.get(name)
    return float(raw) if raw else default


# Decoded PDF size cap, in bytes.
MAX_FILE_BYTES = _int("PARSER_MAX_FILE_BYTES", 15 * 1024 * 1024)
# Page cap for a single statement.
MAX_PAGES = _int("PARSER_MAX_PAGES", 200)
# Wall-clock limit for one parse; the worker process is killed past it.
PARSE_TIMEOUT_S = _float("PARSER_TIMEOUT_S", 60.0)

# Spreadsheet (xlsx) zip-bomb guards, checked from the zip's central directory before parsing.
XLSX_MAX_UNCOMPRESSED_BYTES = 20 * 1024 * 1024
XLSX_MAX_MEMBERS = 200
# Rows per sheet, checked after load.
XLSX_MAX_ROWS = 5000
# Columns per sheet: a stray far-right cell would otherwise materialise millions of cells.
XLSX_MAX_COLUMNS = 64


def max_body_bytes() -> int:
    """Largest request body (base64 plus JSON envelope) that can hold MAX_FILE_BYTES."""
    return (MAX_FILE_BYTES + 2) // 3 * 4 + 4096
