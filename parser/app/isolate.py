"""Run a callable in a child process so a stuck parse can be killed."""

import multiprocessing as mp
import shutil
import tempfile
from collections.abc import Callable
from typing import Any

from app.errors import ParseError


def _child(conn: Any, fn: Callable[..., str], workdir: str, args: tuple[Any, ...]) -> None:
    try:
        conn.send(("ok", fn(workdir, *args)))
    except ParseError as e:
        conn.send(("err", e.code))
    except BaseException:  # noqa: BLE001 - never leak content; the parent maps this
        conn.send(("crash", "internal_error"))
    finally:
        conn.close()


def run_isolated(fn: Callable[..., str], args: tuple[Any, ...], timeout: float) -> str:
    """Return fn(workdir, *args) (a str), or raise ParseError('parse_timeout' | child's code).

    A crashed child or an unexpected exception raises RuntimeError.
    """
    # The parent owns the per-request directory: a killed child cannot clean up.
    workdir = tempfile.mkdtemp(prefix="parse-")
    ctx = mp.get_context("spawn")
    parent, child = ctx.Pipe(duplex=False)
    proc = ctx.Process(target=_child, args=(child, fn, workdir, args), daemon=True)
    try:
        proc.start()
        child.close()
        if not parent.poll(timeout):
            raise ParseError("parse_timeout")
        try:
            kind, value = parent.recv()
        except EOFError:
            raise RuntimeError("parser worker died") from None
    finally:
        parent.close()
        if proc.is_alive():
            proc.kill()
        proc.join()
        shutil.rmtree(workdir, ignore_errors=True)
    if kind == "ok":
        return value
    if kind == "err":
        raise ParseError(value)
    raise RuntimeError("parser worker crashed")
