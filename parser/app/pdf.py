"""Open a statement PDF, telling a missing password from a wrong one."""

import io
import os
from collections.abc import Iterator
from contextlib import contextmanager

import pdfplumber
from pypdf import PdfReader
from pypdf.errors import PyPdfError

from app.errors import ParseError


def _working_password(data: bytes, password: str | None) -> str:
    """The password pdfplumber must open the file with.

    An owner-password-only PDF opens with the empty user password, so that is
    tried first and a supplied password is then unnecessary.
    """
    try:
        reader = PdfReader(io.BytesIO(data))
        if not reader.is_encrypted:
            return password or ""
        if reader.decrypt("") != 0:
            return ""
        if not password:
            raise ParseError("password_required")
        if reader.decrypt(password) == 0:
            raise ParseError("password_incorrect")
        return password
    except ParseError:
        raise
    except (PyPdfError, ValueError, OSError, KeyError, TypeError, AttributeError):
        raise ParseError("unreadable_pdf") from None


@contextmanager
def open_pdf(data: bytes, password: str | None, workdir: str) -> Iterator[pdfplumber.PDF]:
    """Yield an open pdfplumber PDF. The file lives in workdir, which the caller removes."""
    password = _working_password(data, password)
    path = os.path.join(workdir, "statement.pdf")
    with open(path, "wb") as f:
        f.write(data)
    try:
        pdf = pdfplumber.open(path, password=password)
    except Exception:
        raise ParseError("unreadable_pdf") from None
    try:
        yield pdf
    finally:
        pdf.close()
        os.unlink(path)


def first_page_text(pdf: pdfplumber.PDF) -> str:
    if not pdf.pages:
        raise ParseError("unreadable_pdf")
    try:
        return pdf.pages[0].extract_text() or ""
    except Exception:
        raise ParseError("unreadable_pdf") from None
