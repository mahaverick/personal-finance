import io

import pytest
from fastapi.testclient import TestClient
from pypdf import PdfReader, PdfWriter
from reportlab.pdfgen import canvas

from app.main import app

PASSWORD = "s3cret-pw"


def _plain_pdf() -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf)
    c.drawString(72, 750, "Nothing a bank would print")
    c.save()
    return buf.getvalue()


def _encrypted(pdf: bytes, password: str) -> bytes:
    writer = PdfWriter(clone_from=PdfReader(io.BytesIO(pdf)))
    writer.encrypt(password)
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


@pytest.fixture
def owner_only_pdf() -> bytes:
    writer = PdfWriter(clone_from=PdfReader(io.BytesIO(_plain_pdf())))
    writer.encrypt(user_password="", owner_password="x")
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


@pytest.fixture
def client() -> TestClient:
    return TestClient(app)


@pytest.fixture
def plain_pdf() -> bytes:
    return _plain_pdf()


@pytest.fixture
def locked_pdf() -> bytes:
    return _encrypted(_plain_pdf(), PASSWORD)


@pytest.fixture
def password() -> str:
    return PASSWORD
