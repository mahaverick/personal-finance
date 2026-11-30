import io
import zipfile

import pytest

from app import config
from app.errors import ParseError
from app.xlsx import open_xlsx
from xlsx_fixtures import simple


def rewrite(data: bytes, member: str | None = None, content: bytes | None = None,
            extra: dict[str, bytes] | None = None) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(data)) as src, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as dst:
        for info in src.infolist():
            body = content if info.filename == member and content is not None else src.read(info.filename)
            dst.writestr(info.filename, body)
        for name, body in (extra or {}).items():
            dst.writestr(name, body)
    return out.getvalue()


def code_of(data: bytes) -> str:
    with pytest.raises(ParseError) as e:
        open_xlsx(data, "/unused")
    return e.value.code


def test_opens_valid_workbook() -> None:
    wb = open_xlsx(simple(), "/unused")
    assert wb["Equity"]["B7"].value == "Client ID"


def test_rejects_zip_bomb(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(config, "XLSX_MAX_UNCOMPRESSED_BYTES", 1024 * 1024)
    bomb = rewrite(simple(), extra={"xl/junk.bin": b"\0" * (2 * 1024 * 1024)})
    assert len(bomb) < 100_000  # tiny on the wire, huge declared size
    assert code_of(bomb) == "file_too_large"


def test_rejects_too_many_members() -> None:
    many = rewrite(simple(), extra={f"xl/m{i}.txt": b"x" for i in range(config.XLSX_MAX_MEMBERS + 1)})
    assert code_of(many) == "file_too_large"


def test_rejects_too_many_rows(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(config, "XLSX_MAX_ROWS", 20)
    assert code_of(simple()) == "file_too_large"


def test_rejects_non_xlsx_zip() -> None:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("hello.txt", "hi")
    assert code_of(buf.getvalue()) == "unsupported_format"


def test_rejects_pk_prefix_only() -> None:
    assert code_of(b"PK\x03\x04 not really a zip") == "unsupported_format"


def test_external_entity_not_resolved(tmp_path) -> None:
    secret = tmp_path / "secret.txt"
    secret.write_text("TOP-SECRET-CONTENT")
    data = simple()
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        sheet = z.read("xl/worksheets/sheet1.xml")
    evil = (b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file://' + str(secret).encode()
            + b'">]>' + sheet.split(b"?>", 1)[-1].replace(b"<sheetData>", b"<sheetData>&e;", 1))
    assert code_of(rewrite(data, "xl/worksheets/sheet1.xml", evil)) == "unsupported_format"


def test_internal_entity_refused() -> None:
    # The stdlib parser would expand an internal entity; defusedxml refuses any DTD entity.
    data = simple()
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        sheet = z.read("xl/worksheets/sheet1.xml")
    body = sheet.split(b"?>", 1)[-1]
    cell = b'<c r="A1" t="inlineStr"><is><t>&e;</t></is></c>'
    body = body.replace(b"<sheetData>", b'<sheetData><row r="1">' + cell + b"</row>", 1)
    evil = b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e "zz">]>' + body
    assert code_of(rewrite(data, "xl/worksheets/sheet1.xml", evil)) == "unsupported_format"


def test_internal_entity_would_expand_without_defusedxml(monkeypatch: pytest.MonkeyPatch) -> None:
    # Control: the same file opens (entity expanded) when openpyxl is not on defusedxml,
    # so the refusal above is defusedxml's doing.
    import xml.etree.ElementTree as ET
    import openpyxl.reader.excel
    import openpyxl.worksheet._reader as wr
    data = simple()
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        sheet = z.read("xl/worksheets/sheet1.xml")
    body = sheet.split(b"?>", 1)[-1]
    cell = b'<c r="A1" t="inlineStr"><is><t>&e;</t></is></c>'
    body = body.replace(b"<sheetData>", b'<sheetData><row r="1">' + cell + b"</row>", 1)
    evil = b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e "zz">]>' + body
    monkeypatch.setattr(wr, "iterparse", ET.iterparse)
    wb = open_xlsx(rewrite(data, "xl/worksheets/sheet1.xml", evil), "/unused")
    assert wb.worksheets[0]["A1"].value == "zz"


def test_rejects_far_right_cell_quickly() -> None:
    import time
    from openpyxl import load_workbook
    wb = load_workbook(io.BytesIO(simple()))
    wb["Equity"]["XFD10"] = 1
    buf = io.BytesIO()
    wb.save(buf)
    t = time.monotonic()
    assert code_of(buf.getvalue()) == "file_too_large"
    assert time.monotonic() - t < 2


def test_import_refuses_without_defusedxml(monkeypatch: pytest.MonkeyPatch) -> None:
    import importlib
    import openpyxl.xml
    import app.xlsx
    monkeypatch.setattr(openpyxl.xml, "DEFUSEDXML", False)
    with pytest.raises(RuntimeError, match="defusedxml"):
        importlib.reload(app.xlsx)
    monkeypatch.undo()
    importlib.reload(app.xlsx)
