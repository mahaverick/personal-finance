# parser

Internal statement and holdings parser (FastAPI). Never published on a host port; the
API reaches it at `PARSER_URL` (default `http://parser:8000`) on the compose
network. PDF format modules (`app/formats/`) export `detect(text) -> bool` and
`parse(pdf) -> ParseResult` and are added to `REGISTRY`. The PDF formats are
`hdfc_savings`, `hdfc_credit_card`, `icici_credit_card`, `idfc_savings` and `axis_savings`.
The one spreadsheet format, `zerodha_holdings` (a Zerodha Console holdings export, `.xlsx`),
exports `detect(workbook)` and `parse(workbook) -> HoldingsResult` and is called for every
`.xlsx` upload.

Run tests: `uv run pytest -q`. Money is integer paise (`*_minor`) everywhere.
Logs carry event names and error codes only.

## Contract

`GET /health` -> 200 `{"status":"ok"}`

`POST /parse` with JSON `{"file_b64": str, "password": str|null, "expected_format": str|null}`

- The file is sniffed by its first bytes: `%PDF-` is a statement, a zip header (`PK\x03\x04`) is
  a spreadsheet (`.xlsx`), anything else is `unsupported_format`.
- 200 `ParseResult` with `kind: "statement"` (`format`, `account_mask`, `period`, `summary`,
  `transactions`, `reconciliation`; see `app/schema.py`).
- 200 `HoldingsResult` with `kind: "holdings"` for a Zerodha Console holdings export
  (`format: "zerodha_holdings"`): `account_ref` (client ID as printed), `as_of`, `summary`
  (`equity`, `mutual_funds`, `total`, each `{invested_minor, present_minor, pnl_minor}`),
  `holdings[]` (quantities are decimal strings; money is paise; `line_no`) and
  `reconciliation: {ok, checks, quantity_basis: "held" | "available"}`. `quantity` is
  available + pledged (margin) + pledged (loan); the `available` basis is used only when the
  `held` basis fails the summary checks and `available` passes. Tolerance is Rs 1 per row, at
  most Rs 10 per asset class. The `.xlsx` is read in the same isolated child with zip limits
  checked first (`XLSX_MAX_UNCOMPRESSED_BYTES` 20 MiB, `XLSX_MAX_MEMBERS` 200, `XLSX_MAX_ROWS`
  5000, in `app/config.py`) and defusedxml, so XML entities are refused.
- Every savings format (`hdfc_savings`, `idfc_savings`, `axis_savings`) returns
  `summary.opening_minor`, `debit_total_minor`, `credit_total_minor` and
  `closing_minor`; the balance chain and shortfall alerts rely on them.
- `icici_credit_card` puts only the `Interest Charges` lines in `summary.finance_charges_minor`;
  the GST charged on them is a separate line flagged as a fee, so the interest alert states the
  interest alone. The interest and GST lines sit under their own block number on the statement;
  they belong to the statement's card, and `account_mask` is always the real card's.
- For `hdfc_credit_card`, `summary.due_date`, `minimum_due_minor`,
  `credit_limit_minor` and `available_limit_minor` are `null` when the layout
  does not yield them (the statement still parses). Consumers needing a due
  date (e.g. alerts) must skip when it is null.
- Errors are always `{"error": "<code>"}`:

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `invalid_request` | Body is not the request schema (missing/wrong-typed field). A client bug; the body is never echoed. |
| 413 | `file_too_large` | An xlsx over its zip or row limits. Request body or decoded file over `PARSER_MAX_FILE_BYTES` (15 MiB). |
| 422 | `password_required` | Encrypted and does not open with the empty password; none supplied. |
| 422 | `password_incorrect` | Encrypted; the supplied password failed. |
| 422 | `unreadable_pdf` | Invalid base64 or not a readable PDF. |
| 422 | `too_many_pages` | More than `PARSER_MAX_PAGES` (200) pages. |
| 422 | `parse_timeout` | Parsing exceeded `PARSER_TIMEOUT_S` (60 s); the worker was killed. |
| 422 | `unsupported_format` | Not a PDF or xlsx, a malformed or non-workbook xlsx, or no format module recognised it. |
| 500 | `internal_error` | Worker crashed. |

Owner-password-only PDFs (open with the empty user password) parse without a
password; a supplied password is then ignored.

Each parse runs in a short-lived child process so a stuck parse can be killed.
Limits are env-configurable: `PARSER_MAX_FILE_BYTES`, `PARSER_MAX_PAGES`,
`PARSER_TIMEOUT_S`. The compose service also sets `mem_limit` and `cpus`.

## Golden tests

`tests/golden/` checks each format against real statements. Neither the PDFs nor the figures
they hold are committed. Both are read from `FINANCE_SAMPLES_DIR` (default `~/Personal/Finance`):
the PDFs and the holdings `.xlsx`, and a `golden-expected.json` that names each format's files and the totals they must
reconcile to (see `tests/golden/golden_expected.py` and the keys each golden test reads). Without
them the golden tests skip.
