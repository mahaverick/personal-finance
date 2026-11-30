import base64
import binascii
import logging

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import TypeAdapter

from app import config
from app.errors import ParseError
from app.formats import parse_with_registry
from app.isolate import run_isolated
from app.pdf import first_page_text, open_pdf
from app.formats import zerodha_holdings
from app.schema import HoldingsResult, ParseRequest, ParseResult
from app.xlsx import open_xlsx

# Logs carry event names and error codes only: never descriptions, amounts or passwords.
log = logging.getLogger("parser")

app = FastAPI(title="parser", docs_url=None, redoc_url=None, openapi_url=None)


def _error(code: str, status: int = 422) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": code})


@app.middleware("http")
async def _limit_body(request: Request, call_next):  # type: ignore[no-untyped-def]
    length = request.headers.get("content-length")
    if length is not None and length.isdigit() and int(length) > config.max_body_bytes():
        return _error("file_too_large", 413)
    return await call_next(request)


@app.exception_handler(ParseError)
async def _parse_error(_: Request, exc: ParseError) -> JSONResponse:
    log.info("parse_failed code=%s", exc.code)
    return _error(exc.code, 413 if exc.code == "file_too_large" else 422)


@app.exception_handler(RequestValidationError)
async def _bad_request(_: Request, __: RequestValidationError) -> JSONResponse:
    # Do not echo the request body (it holds the password).
    return _error("invalid_request", 400)


@app.exception_handler(RuntimeError)
async def _crash(_: Request, __: RuntimeError) -> JSONResponse:
    log.error("parse_crashed")
    return _error("internal_error", 500)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


def _work(workdir: str, data: bytes, password: str | None, expected_format: str | None, max_pages: int) -> str:
    """Runs in a child process; returns the ParseResult or HoldingsResult as JSON."""
    if data.startswith(b"PK\x03\x04"):
        # Spreadsheet: opened and parsed here, inside the isolated child.
        wb = open_xlsx(data, workdir)
        if not zerodha_holdings.detect(wb):
            raise ParseError("unsupported_format")
        return zerodha_holdings.parse(wb).model_dump_json()
    if not data.startswith(b"%PDF-"):
        raise ParseError("unsupported_format")
    with open_pdf(data, password, workdir) as pdf:
        if len(pdf.pages) > max_pages:
            raise ParseError("too_many_pages")
        result = parse_with_registry(pdf, first_page_text(pdf), expected_format)
    return result.model_dump_json()


@app.post("/parse", response_model=ParseResult | HoldingsResult)
def parse(req: ParseRequest) -> JSONResponse:
    if len(req.file_b64) > config.max_body_bytes():
        raise ParseError("file_too_large")
    try:
        data = base64.b64decode(req.file_b64, validate=True)
    except (binascii.Error, ValueError):
        raise ParseError("unreadable_pdf") from None
    if len(data) > config.MAX_FILE_BYTES:
        raise ParseError("file_too_large")
    out = run_isolated(
        _work,
        (data, req.password, req.expected_format, config.MAX_PAGES),
        config.PARSE_TIMEOUT_S,
    )
    result: ParseResult | HoldingsResult = TypeAdapter(ParseResult | HoldingsResult).validate_json(out)
    return JSONResponse(content=result.model_dump(mode="json"))
