from app.schema import ErrorCode


class ParseError(Exception):
    """A client-visible failure; the code is the whole message (never PDF content)."""

    def __init__(self, code: ErrorCode) -> None:
        super().__init__(code)
        self.code: ErrorCode = code
