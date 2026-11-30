"""Open an untrusted .xlsx safely.

The zip limits are read from the central directory before openpyxl loads
anything. openpyxl parses its XML with defusedxml when that is installed, so
DOCTYPE entities are refused rather than resolved; that is checked at import.
Nothing here logs or echoes file content.
"""

import io
import zipfile

import openpyxl
import openpyxl.xml
from openpyxl import Workbook

from app import config
from app.errors import ParseError

# A missing defusedxml would silently leave openpyxl on the stdlib parser.
# An explicit check (not `assert`) so it holds under `python -O` too.
if not openpyxl.xml.DEFUSEDXML:
    raise RuntimeError("defusedxml must be installed")


def _check_zip(data: bytes) -> None:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            infos = z.infolist()
    except (zipfile.BadZipFile, ValueError, OSError):
        raise ParseError("unsupported_format") from None
    if len(infos) > config.XLSX_MAX_MEMBERS:
        raise ParseError("file_too_large")
    if sum(i.file_size for i in infos) > config.XLSX_MAX_UNCOMPRESSED_BYTES:
        raise ParseError("file_too_large")


def open_xlsx(data: bytes, workdir: str) -> Workbook:
    """Load a workbook (values only, no macros). `workdir` is unused: nothing touches disk.

    read_only stays False: some exports declare wrong sheet dimensions, and
    read-only mode then returns empty sheets.
    """
    _check_zip(data)
    try:
        wb = openpyxl.load_workbook(
            io.BytesIO(data), data_only=True, keep_vba=False, read_only=False
        )
    except Exception:  # noqa: BLE001 - bad XML, forbidden entities, not a workbook
        raise ParseError("unsupported_format") from None
    if any(
        ws.max_row > config.XLSX_MAX_ROWS or ws.max_column > config.XLSX_MAX_COLUMNS
        for ws in wb.worksheets
    ):
        raise ParseError("file_too_large")
    return wb
