"""The tool-call audit log, written by the process that ran the call.

`logs/audit.jsonl` used to have exactly one writer: the Host half, whose wrapper
around each tool call knew the conversation the call came from. That wrapper only
ever sees calls it forwarded itself — the agent's stdio calls and the panel's
`/mcp/call` route. Every other process is invisible to it: a client pointed
straight at the HTTP endpoint (VS Code, Cursor, Codex…), and just as much a stdio
server an outside client spawned from the entry the panel printed.

So a process writes its own lines whenever it owns them: it is the one that ran
the statement, so it is the only one that can. The switch is `DB_MCP_AUDIT=1`,
set by whoever starts the process for a client that does not come back through
the Host — the Host for its HTTP child, and the `env` block of the printed stdio
entry for the client's own child. The Host's own stdio child is started without
it, because the Host records those calls, which keeps exactly one writer per call
— no call is ever recorded twice.

The shape matches the Host's entries field for field, because the panel parses both
with the same reader. `auditLog: false` in `settings.json` still silences it: the
file is re-read on every call, not cached at start-up, so flipping the switch in the
panel takes effect without restarting anything.

Each line also names the caller (`client`): the Host writes `dsh-agent` for the
agent's stdio calls and `panel` for its own `/mcp/call` route, while this process
reads the name the MCP handshake carried (`clientInfo.name` + version) — so a line
in the file answers "which program ran this statement", not just "some client did".
"""

from __future__ import annotations

import json
import os
import re
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

import store

AUDIT_FILE = Path("logs") / "audit.jsonl"
AUDIT_LIMIT_BYTES = 512 * 1024
# Rotation numbers its output instead of overwriting one fixed name, so history
# accumulates. `audit.1.jsonl` is still the first rotation ever, which keeps every
# older note and test about that name true.
AUDIT_SEGMENT_RE = re.compile(r"^audit\.(\d+)\.jsonl$")
# What the settings field may hold. Zero keeps everything forever, which is the
# default; the Host clamps the same range (`AUDIT_SEGMENT_RETENTION_MAX`).
AUDIT_SEGMENT_RETENTION_MAX = 200
# A statement is the useful part of a line; the tail of a huge one is not.
MAX_SQL = 2000
# An approved scan is worth recording, but a line should stay a line.
MAX_CONFIRM = 20
TOOL_PREFIX = "mcp__db__"


def audit_sql(sql: str, cap: int = MAX_SQL) -> str:
    """The statement as it was written, cut to the cap.

    It is recorded verbatim, literals included: a line has to be enough to
    reconstruct the call, and a predicate's values are usually the part someone
    is looking for afterwards. That is also why the file is documented as a
    sensitive one — see `docs/reference.md`.
    """
    return str(sql)[:cap]


def _code(value) -> str:
    """One `code` value, or nothing — the rule both writers follow.

    The Host applies the same rule (`auditCode` in `src/tools.js`): a real,
    non-blank string or nothing at all. A number or an object there is a
    malformed error rather than a reason, and a blank one is worse than an
    absent one — it survives a truthiness test and the panel then renders an
    empty span where the reason should be.
    """
    return str(value).strip() if isinstance(value, str) else ""


def path() -> Path:
    """Where the log lives, resolved the same way the Host resolves it."""
    return store.runtime_dir() / AUDIT_FILE


def segment_files() -> list[Path]:
    """Every segment on disk, oldest first, the live file last.

    Rotation writes `max(k) + 1`, so the LOWEST suffix is the oldest history and
    `audit.jsonl` is the newest end. A directory that cannot be listed still
    yields the live path: a read must not fail because the logs are gone.
    """
    base = path()
    try:
        names = [item.name for item in base.parent.iterdir()]
    except OSError:
        return [base]
    numbered = []
    for name in names:
        match = AUDIT_SEGMENT_RE.match(name)
        if match:
            numbered.append((int(match.group(1)), base.parent / name))
    numbered.sort(key=lambda pair: pair[0])
    return [target for _k, target in numbered] + [base]


def lines() -> list[dict]:
    """Every parsable line in the log, oldest rotation first.

    Reading is not gated by `enabled()`: that switch decides who *writes*, and a
    process that does not write can still want to read what another one wrote —
    mining joins out of past statements is exactly that case. Every retained
    segment is included, so a long-running install does not forget last week's
    joins, and a line that does not parse is skipped rather than failing the whole
    read: one truncated line from a killed process must not make the history
    unreadable.
    """
    found: list[dict] = []
    for target in segment_files():
        try:
            with target.open("r", encoding="utf-8") as handle:
                for raw in handle:
                    text = raw.strip()
                    if not text:
                        continue
                    try:
                        record = json.loads(text)
                    except ValueError:
                        continue
                    if isinstance(record, dict):
                        found.append(record)
        except OSError:
            continue
    return found


def _next_segment_name(directory: Path) -> str:
    """One number above the highest on disk, so nothing is ever overwritten."""
    highest = 0
    try:
        for item in directory.iterdir():
            match = AUDIT_SEGMENT_RE.match(item.name)
            if match:
                highest = max(highest, int(match.group(1)))
    except OSError:
        pass
    return f"audit.{highest + 1}.jsonl"


def retention_segments() -> int:
    """How many segments to keep; `0` — the default — means keep them all."""
    value = _settings().get("auditRetentionSegments")
    try:
        count = int(value)
    except (TypeError, ValueError):
        return 0
    return 0 if count < 0 else min(count, AUDIT_SEGMENT_RETENTION_MAX)


def prune() -> list[str]:
    """Delete the oldest numbered segments past the count; never the live file.

    Zero — the default — means keep everything, so the documented default costs
    nothing and no read of the directory happens. A count is honoured literally:
    the newest `count` segments survive whatever their mtimes say.
    """
    limit = retention_segments()
    if limit <= 0:
        return []
    removed: list[str] = []
    targets = segment_files()[:-1]
    # `segment_files()` is oldest first, so the head is what a count expires.
    for target in targets[: max(0, len(targets) - limit)]:
        try:
            target.unlink()
            removed.append(target.name)
        except OSError:
            continue
    return removed


def _settings() -> dict:
    try:
        with (store.runtime_dir() / "settings.json").open("r", encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def enabled() -> bool:
    """True when this process is the one that should be recording.

    The environment decides who owns the file: `DB_MCP_AUDIT=1` is set by whoever
    starts this process on behalf of a client that does not come back through the
    Host. `settings.json` decides whether the user wants lines at all, and it is
    read here rather than cached, so the switch in the panel reaches a process
    that is already running. Both have to agree.
    """
    if os.environ.get("DB_MCP_AUDIT") != "1":
        return False
    return _settings().get("auditLog") is not False


def _stamp() -> str:
    """The Host writes `new Date().toISOString()`; match it to the millisecond."""
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _rows_of(outcome) -> int | None:
    """How many rows a call moved: written for a change, returned for a read."""
    if not isinstance(outcome, dict):
        return None
    affected = outcome.get("affectedRows")
    if isinstance(affected, int) and not isinstance(affected, bool):
        return affected
    count = outcome.get("rowCount")
    if isinstance(count, int) and not isinstance(count, bool):
        return count
    rows = outcome.get("rows")
    if isinstance(rows, list):
        return len(rows)
    # A fan-out has none of the three at the top level: its counts live in the
    # merged table or in each source's own answer.
    merged = outcome.get("merged")
    if isinstance(merged, dict):
        count = merged.get("rowCount")
        if isinstance(count, int) and not isinstance(count, bool):
            return count
    sources = outcome.get("sources")
    if isinstance(sources, list):
        counts = [item.get("affectedRows") for item in sources if isinstance(item, dict)]
        # The sum only when *every* source reported one: a partial sum pretending
        # to be a total is worse than no number at all.
        if counts and all(isinstance(c, int) and not isinstance(c, bool) for c in counts):
            return sum(counts)
    return None


def _sources_of(call) -> list[str] | None:
    """The sources a fan-out named, or `None` when the call named one at most."""
    named = call.get("datasources") if isinstance(call, dict) else None
    if not isinstance(named, list):
        return None
    # Only real strings: a number or a dict in the list is a malformed call, and
    # the log should not paint it as a source name.
    names = [item.strip() for item in named if isinstance(item, str) and item.strip()]
    if not names:
        return None
    return names[:MAX_CONFIRM]


def client_name() -> str | None:
    """Who sent this call, as the MCP handshake named it — `name/version`.

    An MCP client announces itself once, in the `initialize` request
    (`clientInfo: {name, version}`); the SDK keeps it on the session, so every
    later `tools/call` on that session can read it back. VS Code, Cursor and the
    rest all send it, which is what makes "who ran this statement" answerable.

    Returns None when there is no request context (a direct call in a test, or
    the stdio child, where the Host records the line and knows the answer
    itself) and `"unnamed client"` when a client skipped the field.
    """
    try:
        from mcp.server.lowlevel.server import request_ctx

        context = request_ctx.get()
    except Exception:  # noqa: BLE001 - no SDK, or not inside a request
        return None
    session = getattr(context, "session", None)
    params = getattr(session, "client_params", None)
    info = getattr(params, "clientInfo", None)
    name = getattr(info, "name", None)
    if not isinstance(name, str) or not name.strip():
        return "unnamed client"
    version = getattr(info, "version", None)
    if isinstance(version, str) and version.strip():
        return f"{name.strip()} {version.strip()}"
    return name.strip()


def entry(name: str, args, started: float, outcome, error, now: float | None = None, client: str | None = None) -> dict:
    """Build one log line. Pure: no I/O, so the tests can check the shape."""
    call = args if isinstance(args, dict) else {}
    record = {
        "at": _stamp(),
        "tool": f"{TOOL_PREFIX}{name}",
        "datasource": call.get("datasource") if isinstance(call.get("datasource"), str) else None,
        "ok": error is None and not (isinstance(outcome, dict) and outcome.get("ok") is False),
        "ms": max(0, int(((time.time() if now is None else now) - started) * 1000)),
    }
    # A fan-out names `datasources`, not `datasource`, so its line would otherwise
    # name no source at all — for the one call that can leave several databases in
    # different states. Kept beside `datasource`: a reader compares the two.
    sources = _sources_of(call)
    if sources:
        record["sources"] = sources
    if isinstance(client, str) and client.strip():
        record["client"] = client.strip()
    sql = call.get("sql")
    if isinstance(sql, str):
        record["sql"] = audit_sql(sql)
    table = call.get("table")
    if isinstance(table, str):
        record["table"] = table
    # Approving an expensive step is a decision worth a trace of its own: the log
    # names the joins that were allowed and how many, and nothing about what they
    # returned. A row sample never reaches this file.
    approved = call.get("confirm_slow")
    if isinstance(approved, (list, tuple)) and approved:
        ids = [str(item) for item in approved if item][:MAX_CONFIRM]
        record["confirm"] = ids
        record["confirmCount"] = len(ids)
    if error is not None:
        record["error"] = f"{type(error).__name__}: {error}"
        # The Host lifts the same field out of a `McpError`. `DbError`,
        # `StoreError` and `WriteBlocked` all carry `code`, so a raised failure
        # names its reason instead of arriving as an anonymous traceback line.
        code = _code(error.code) if hasattr(error, "code") else ""
        if code:
            record["code"] = code
        return record
    # A tool reports a failure as data (`{"ok": false, "error": {...}}`), not by
    # raising, so the code has to be lifted out of the payload — under the same
    # rule the raised branch above just applied (`_code`).
    if isinstance(outcome, dict):
        failure = outcome.get("error")
        if isinstance(failure, dict):
            code = _code(failure.get("code"))
            if code:
                record["code"] = code
            if failure.get("message"):
                record["error"] = str(failure["message"])
        rows = _rows_of(outcome)
        if isinstance(rows, int):
            record["rows"] = rows
    return record


# --------------------------------------------------------------------------- #
# appending one line without losing it
#
# `record` used to open the file in append mode and write. That was correct while
# one call ran at a time, and it stopped being correct the moment
# `main._offload_blocking_tools` handed the tools to worker threads: several calls
# can now reach this file in the same instant.
#
# The loss is real and it is on Windows. Twelve threads writing 1800 lines through
# the old code left 1711 on disk; six processes writing 1200 left 1001. Two
# append-mode handles do not serialise against each other: each write seeks to the
# end, then writes, and the two positions collide. The bytes were not corrupted —
# they were gone, which is worse for a log, because nothing downstream can tell.
#
# The fix is to make the append one atomic operation instead of a seek and a
# write. On Windows the file is opened with `FILE_APPEND_DATA` alone and written
# with a single `WriteFile`, which the system serialises; the same two experiments
# then kept every line (1800/1800 and 1200/1200). On POSIX a single `write` to an
# `O_APPEND` descriptor is already atomic, so the same one-write shape covers both
# and there is no lock to take on the hot path.
#
# Rotation still needs a decision, and only one thread should make it. It is taken
# under a process-local lock and tolerates losing the race, because the file it
# renames may already have been renamed by the time the call runs. A second process
# rotating at the same moment can still rename the fresh file; that is a widening
# of the log's history, not a lost line, and the append below never depends on it.
_append_lock = threading.Lock()

# `ctypes` is imported lazily: this module is imported by processes that never
# write a line (`DB_MCP_AUDIT` unset), and the standard library import is not free.
_kernel32_cache = None
_kernel32_lock = threading.Lock()


def _kernel32():
    """kernel32 with the handle-width and prototype fixes `CreateFileW` needs."""
    global _kernel32_cache
    with _kernel32_lock:
        if _kernel32_cache is None:
            import ctypes
            from ctypes import wintypes

            kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
            kernel32.CreateFileW.restype = wintypes.HANDLE
            kernel32.CreateFileW.argtypes = [
                wintypes.LPCWSTR,
                wintypes.DWORD,
                wintypes.DWORD,
                wintypes.LPVOID,
                wintypes.DWORD,
                wintypes.DWORD,
                wintypes.HANDLE,
            ]
            kernel32.WriteFile.restype = wintypes.BOOL
            kernel32.WriteFile.argtypes = [
                wintypes.HANDLE,
                wintypes.LPCVOID,
                wintypes.DWORD,
                ctypes.POINTER(wintypes.DWORD),
                wintypes.LPVOID,
            ]
            kernel32.CloseHandle.restype = wintypes.BOOL
            kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
            _kernel32_cache = (kernel32, wintypes, ctypes)
        return _kernel32_cache


def _append_windows(target: Path, payload: bytes) -> bool:
    """Append in one `WriteFile`; False when the call cannot be made at all.

    `FILE_APPEND_DATA` on its own (without `FILE_WRITE_DATA`) is what makes the
    write land at the end without the caller having to seek there first, and every
    sharing mode is granted so the reader side and other writers are not blocked.
    """
    try:
        kernel32, wintypes, ctypes = _kernel32()
        handle = kernel32.CreateFileW(
            str(target),
            0x0004,  # FILE_APPEND_DATA
            0x0001 | 0x0002 | 0x0004,  # share read / write / delete
            None,
            4,  # OPEN_ALWAYS: create it if a fresh log
            0x0080,  # FILE_ATTRIBUTE_NORMAL
            None,
        )
        if handle in (None, wintypes.HANDLE(-1).value):
            return False
        try:
            written = wintypes.DWORD(0)
            buffer = ctypes.create_string_buffer(payload, len(payload))
            if not kernel32.WriteFile(handle, buffer, len(payload), ctypes.byref(written), None):
                return False
            # A short write would leave half a line in the file; it means the
            # atomic path was not taken after all, so let the caller retry plainly.
            return written.value == len(payload)
        finally:
            kernel32.CloseHandle(handle)
    except Exception:  # noqa: BLE001 - fall back to the portable path
        return False


def _append_line(target: Path, line: str) -> None:
    """Append exactly one line, atomically where the platform allows it."""
    payload = f"{line}\n".encode("utf-8")
    if os.name == "nt" and _append_windows(target, payload):
        return
    descriptor = os.open(str(target), os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
    try:
        os.write(descriptor, payload)
    finally:
        os.close(descriptor)


def record(name: str, args, started: float, outcome, error, client: str | None = None) -> None:
    """Append one line to the audit log. Never raises: a log must not break a call."""
    try:
        if not enabled():
            return
        if client is None:
            client = client_name()
        target = path()
        target.parent.mkdir(parents=True, exist_ok=True)
        line = json.dumps(entry(name, args, started, outcome, error, client=client), ensure_ascii=False)
        _append_line(target, line)
        try:
            os.chmod(target, 0o600)
        except OSError:
            pass
        with _append_lock:
            try:
                oversized = target.stat().st_size > AUDIT_LIMIT_BYTES
            except OSError:
                oversized = False
            if oversized:
                try:
                    target.replace(target.parent / _next_segment_name(target.parent))
                except OSError:
                    # Another thread rotated first: the lines are in an older file,
                    # and the next append creates a fresh one.
                    pass
                else:
                    prune()
    except Exception:  # noqa: BLE001 - auditing must never break a tool call
        return
