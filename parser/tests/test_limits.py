import base64
import io
import tempfile
import time

import pytest
from pypdf import PdfWriter

from app import config
from app.errors import ParseError
from app.isolate import run_isolated


def _body(data: bytes) -> dict:
    return {"file_b64": base64.b64encode(data).decode()}


def sleepy(workdir: str, seconds: float) -> str:
    time.sleep(seconds)
    return "done"


def boom(workdir: str) -> str:
    raise ValueError("secret content")


def test_isolated_ok() -> None:
    assert run_isolated(sleepy, (0,), 20) == "done"


def test_isolated_timeout_kills_worker() -> None:
    start = time.monotonic()
    with pytest.raises(ParseError) as e:
        run_isolated(sleepy, (30,), 3)
    assert e.value.code == "parse_timeout"
    assert time.monotonic() - start < 15


def test_isolated_crash_is_runtime_error() -> None:
    with pytest.raises(RuntimeError) as e:
        run_isolated(boom, (), 20)
    assert "secret" not in str(e.value)


def test_parse_timeout_422(client, plain_pdf, monkeypatch) -> None:
    monkeypatch.setattr(config, "PARSE_TIMEOUT_S", 0.001)
    r = client.post("/parse", json=_body(plain_pdf))
    assert r.status_code == 422
    assert r.json() == {"error": "parse_timeout"}


def test_file_too_large_413(client, plain_pdf, monkeypatch) -> None:
    monkeypatch.setattr(config, "MAX_FILE_BYTES", len(plain_pdf) - 1)
    r = client.post("/parse", json=_body(plain_pdf))
    assert r.status_code == 413
    assert r.json() == {"error": "file_too_large"}


def test_huge_body_rejected_by_content_length(client, monkeypatch) -> None:
    monkeypatch.setattr(config, "MAX_FILE_BYTES", 10)
    r = client.post("/parse", content=b"x" * 10000, headers={"content-type": "application/json"})
    assert r.status_code == 413
    assert r.json() == {"error": "file_too_large"}


def test_too_many_pages(client, monkeypatch) -> None:
    w = PdfWriter()
    for _ in range(3):
        w.add_blank_page(width=100, height=100)
    buf = io.BytesIO()
    w.write(buf)
    monkeypatch.setattr(config, "MAX_PAGES", 2)
    r = client.post("/parse", json=_body(buf.getvalue()))
    assert r.status_code == 422
    assert r.json() == {"error": "too_many_pages"}


def litter_then_sleep(workdir: str) -> str:
    with open(f"{workdir}/statement.pdf", "wb") as f:
        f.write(b"x" * 1000)
    time.sleep(30)
    return "done"


def test_timeout_leaves_no_temp_files(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    with pytest.raises(ParseError):
        run_isolated(litter_then_sleep, (), 3)
    assert list(tmp_path.iterdir()) == []


def test_success_and_crash_leave_no_temp_files(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    run_isolated(sleepy, (0,), 20)
    with pytest.raises(RuntimeError):
        run_isolated(boom, (), 20)
    assert list(tmp_path.iterdir()) == []


def test_parse_timeout_endpoint_cleans_up(client, plain_pdf, tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    monkeypatch.setattr(config, "PARSE_TIMEOUT_S", 0.001)
    r = client.post("/parse", json=_body(plain_pdf))
    assert r.json() == {"error": "parse_timeout"}
    assert list(tmp_path.iterdir()) == []
