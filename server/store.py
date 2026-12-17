"""Registry access for the db-mcp MCP server.

The plugin Host half owns the files; this module only reads them. Every tool call
re-reads the registry, so a source added or edited in the panel is visible to the
agent without restarting the server process.
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import tempfile
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import secretbox

SCHEMA_VERSION = 1
SETTINGS_FILE = "settings.json"

# path, the bytes last read, the parsed document, the file's state
# (one of "ok" / "missing" / "corrupt")
_settings_cache: tuple[Path, str, dict, str] | None = None


class StoreError(Exception):
    def __init__(self, code: str, message: str, hint: str | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.hint = hint


def runtime_dir() -> Path:
    override = os.environ.get("DB_MCP_RUNTIME")
    if override:
        return Path(override)
    home = os.environ.get("DSH_HOME")
    if not home:
        home = str(Path.home() / ".dsh")
    return Path(home) / "db-mcp"


def _strip_bom(text: str) -> str:
    """Drop a UTF-8 byte-order mark.

    Windows editors and PowerShell 5.1 write one by default, and `json` refuses
    to parse the text that follows it — a file that looks correct in every
    editor would otherwise read as corrupt and silently lose every setting.
    """
    return text[1:] if text.startswith("\ufeff") else text


def _read_json(path: Path, default):
    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return default
    except UnicodeDecodeError as error:
        raise StoreError("infra_error", f"{path.name} is not UTF-8 text: {error}")
    try:
        return json.loads(_strip_bom(raw))
    except json.JSONDecodeError as error:
        raise StoreError("infra_error", f"{path.name} is not valid JSON: {error}")


def load_registry() -> dict:
    data = _read_json(runtime_dir() / "datasources.json", {"schemaVersion": SCHEMA_VERSION, "datasources": []})
    sources = data.get("datasources")
    if not isinstance(sources, list):
        raise StoreError("infra_error", "datasources.json has no datasources array")
    return data


def load_secrets() -> dict:
    data = _read_json(runtime_dir() / "secrets.json", {"secrets": {}})
    secrets = data.get("secrets")
    return secrets if isinstance(secrets, dict) else {}


def load_settings() -> dict:
    """Read settings.json, staying cheap enough to call on every tool call.

    The panel writes this file and the next call has to see the change, so the
    document is re-read rather than frozen at import. Only the *parse* is cached:
    the bytes are compared against the last read, which is a few hundred bytes
    and happens once per tool call — not once per cell, which is what made a
    timestamp cache look tempting. Comparing the text rather than the mtime also
    means a rewrite is noticed even when it lands in the same clock tick with the
    same length, which a timestamp comparison misses. A missing or malformed file
    reads as "no preference expressed", never as an error: a corrupt settings
    file must not take the database down with it.
    """
    global _settings_cache
    path = runtime_dir() / SETTINGS_FILE
    cached = _settings_cache
    try:
        raw = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        _settings_cache = (path, None, {}, "missing")
        return {}
    if cached and cached[0] == path and cached[1] == raw:
        return cached[2]
    try:
        data = json.loads(_strip_bom(raw))
    except ValueError:
        _settings_cache = (path, raw, {}, "corrupt")
        return {}
    document = data if isinstance(data, dict) else {}
    _settings_cache = (path, raw, document, "ok")
    return document


def settings_state() -> str:
    """State of the last `load_settings()` read: ok / missing / corrupt."""
    cached = _settings_cache
    return cached[3] if cached else "missing"


# The catalog refresh limits, in milliseconds. A single table used to be able to
# hold the connection for the engine's thirty-second statement timeout, and a
# graph with several hundred tables could run for minutes; these numbers cap both.
#
# They live in `catalog-limits.json` beside this file because three layers need
# them — this module, src/host.js and the panel — and three copies of a number
# drift. The file is the only place that states them; `_FALLBACK_LIMITS` below
# exists only so a broken install still refreshes something, and a test asserts
# the two agree, so even that copy cannot go stale quietly.
CATALOG_LIMITS_FILE = Path(__file__).resolve().parent / "catalog-limits.json"

_FALLBACK_LIMITS = {
    "defaults": {
        "perTableMs": 5000,
        "totalMs": 60000,
        "connectTimeoutMs": 10000,
        "watchdogMarginMs": 5000,
        "connectCooldownMs": 15000,
    },
    "bounds": {
        "perTableMs": [500, 60000],
        "totalMs": [1000, 600000],
        "connectTimeoutMs": [1000, 120000],
        "watchdogMarginMs": [1000, 60000],
        "connectCooldownMs": [0, 300000],
    },
}


def _read_limit_file() -> dict:
    """The shipped numbers, or the fallback when the file is missing or broken."""
    try:
        data = json.loads(CATALOG_LIMITS_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return _FALLBACK_LIMITS
    defaults = data.get("defaults") if isinstance(data, dict) else None
    bounds = data.get("bounds") if isinstance(data, dict) else None
    if not isinstance(defaults, dict) or not isinstance(bounds, dict):
        return _FALLBACK_LIMITS
    return {"defaults": defaults, "bounds": bounds}


CATALOG_LIMITS = _read_limit_file()
CATALOG_LIMIT_DEFAULTS = {
    key: int(value)
    for key, value in CATALOG_LIMITS["defaults"].items()
    if isinstance(value, (int, float)) and not isinstance(value, bool)
}
CATALOG_LIMIT_BOUNDS = {
    key: (int(pair[0]), int(pair[1]))
    for key, pair in CATALOG_LIMITS["bounds"].items()
    if isinstance(pair, (list, tuple)) and len(pair) == 2
}


def _clamp_catalog_limit(key: str, value) -> int:
    """One limit, clamped like the cost thresholds: a bad number is a default."""
    default = CATALOG_LIMIT_DEFAULTS[key]
    low, high = CATALOG_LIMIT_BOUNDS[key]
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return default
    return max(low, min(high, int(value)))


def catalog_limits() -> dict:
    """The refresh limits the settings file asks for, read fresh on every call.

    Same reasoning as `relations.cost_settings`: the panel writes settings.json
    and the very next refresh must obey, without the MCP process being restarted.
    """
    data = load_settings()
    section = data.get("catalog")
    section = section if isinstance(section, dict) else {}
    return {key: _clamp_catalog_limit(key, section.get(key)) for key in CATALOG_LIMIT_DEFAULTS}


def _source_key(profile: dict) -> str:
    """The file stem a datasource's graph, scenes and catalog share."""
    return str(profile.get("id") or "default")


@contextlib.contextmanager
def file_lock(path):
    """Hold an exclusive lock on `path` that other processes also respect.

    Windows and POSIX have no common advisory-lock call, so each is used where it
    exists. One caller writes a document that another process may be writing at
    the same moment — the Host's stdio MCP child and the HTTP MCP server are two
    separate Python processes over one runtime directory — so a thread lock is not
    enough there.

    Failure to lock is not fatal and does not raise: the atomic replace in
    `write_document` still keeps a torn document off disk, so the caller proceeds
    unlocked rather than turning a working install into a broken one over a lock
    file that could not be created.
    """
    target = Path(path)
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        handle = target.open("a+")
    except OSError:
        yield
        return
    try:
        if os.name == "nt":
            import msvcrt

            try:
                msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK, 1)
            except OSError:
                yield
                return
            try:
                yield
            finally:
                try:
                    handle.seek(0)
                    msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
                except OSError:
                    pass
        else:
            import fcntl

            try:
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
            except OSError:
                yield
                return
            try:
                yield
            finally:
                try:
                    fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
                except OSError:
                    pass
    finally:
        try:
            handle.close()
        except OSError:
            pass


# One lock per document path, so two threads writing the same graph do not
# interleave inside a single write. The MCP tools used to run one at a time
# because FastMCP called them straight from the event loop; now they are handed
# to a worker thread (see `main.py`), and two traces against the same datasource
# can land at once. A per-path lock is enough for the threads: different
# datasources write different files and should not wait on each other.
#
# The threads of one process are only half the problem. Over one runtime
# directory there are two Python processes — the Host's stdio MCP child and the
# HTTP MCP server — and the panel's own calls go through the first while an
# outside client's go through the second. Both can read, edit and rewrite the
# same `relations/<id>.json`. Measured on a live install: 240 concurrent
# `propose_relation` calls split across the two processes left 193 edges on
# disk, 47 of them silently overwritten. So the file lock is taken as well, and
# the pair is what makes the read-modify-write safe everywhere, not just inside
# one thread pool.
_document_locks: dict[str, threading.RLock] = {}
_document_locks_guard = threading.Lock()


def document_lock_path(path) -> Path:
    """The lock file guarding one document."""
    return Path(f"{Path(path)}.lock")


# `document_lock` is reentrant so a caller can hold it across a read-modify-write
# and let `write_document` take it again for the actual write. The file lock has
# to be reentrant too, or that second take would wait on a lock this very thread
# is holding. A thread-local depth is what makes the pair behave like one lock.
_document_depth = threading.local()


def _depth_map() -> dict[str, int]:
    held = getattr(_document_depth, "keys", None)
    if held is None:
        held = {}
        _document_depth.keys = held
    return held


@contextlib.contextmanager
def document_lock(path) -> "object":
    """Serialize a read-modify-write of one document, across threads and processes.

    Reentrant: nesting only counts, and only the outermost take locks the file.
    """
    key = str(Path(path))
    with _document_locks_guard:
        lock = _document_locks.get(key)
        if lock is None:
            lock = threading.RLock()
            _document_locks[key] = lock
    with lock:
        held = _depth_map()
        if held.get(key):
            held[key] += 1
            try:
                yield
            finally:
                held[key] -= 1
            return
        held[key] = 1
        try:
            with file_lock(document_lock_path(key)):
                yield
        finally:
            held.pop(key, None)


def write_document(path, document: dict) -> None:
    """Write a JSON document atomically, under this file's thread lock.

    The temporary name is derived from the target rather than fixed: a fixed
    `<name>.json.tmp` is what made two concurrent writers trample each other
    (one truncates the file the other is still dumping into), and `os.replace`
    then publishes whichever half finished last. A per-write suffix means a
    collision can only happen across processes, which the callers guard with a
    file lock.
    """
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    with document_lock(target):
        descriptor, temporary = tempfile.mkstemp(
            prefix=f".{target.name}.", suffix=".tmp", dir=str(target.parent)
        )
        try:
            with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                json.dump(document, handle, indent=2, ensure_ascii=False)
                handle.write("\n")
            os.replace(temporary, target)
            try:
                os.chmod(target, 0o600)
            except OSError:  # pragma: no cover - a filesystem without POSIX modes
                pass
        except Exception:
            try:
                os.unlink(temporary)
            except OSError:
                pass
            raise


def catalog_key(schema: str | None, table: str, kind: str | None = None) -> str:
    """The key one table is cached under.

    The schema is part of the key: ``sales.orders`` and ``archive.orders`` are
    two different tables, and a cache that stored both as ``orders`` let the
    second overwrite the first. SQLite lists its tables under the pseudo-schema
    ``main``; that is not a qualifier a statement can use, so SQLite keeps plain
    names. A name that already carries its owner is kept as it is.
    """
    name = str(table or "").strip()
    owner = str(schema or "").strip()
    if not name or not owner or kind == "sqlite":
        return name
    if name.startswith(owner + "."):
        return name
    return f"{owner}.{name}"


def bare_table(key: str) -> str:
    """The table part of a cached key; a plain name is its own bare name."""
    text = str(key or "")
    if "." not in text:
        return text
    return text.rsplit(".", 1)[-1]


def entry_key(tables: dict, name: str) -> str:
    """The key an existing entry for ``name`` lives under, or ``name`` itself.

    A bare name resolves to the one schema-qualified entry with that table part,
    so a reader that only knows the bare name (the bundle refresh) updates that
    entry instead of creating a second, unqualified copy beside it.
    """
    if isinstance(tables.get(name), dict):
        return name
    wanted = str(name or "").casefold()
    same = [key for key, entry in tables.items() if isinstance(entry, dict) and bare_table(str(key)).casefold() == wanted]
    return same[0] if len(same) == 1 else name


def catalog_path(profile: dict, schema: str | None = None) -> Path:
    """Where one datasource's cached directory lives.

    The key is datasource **and** schema: the same table name in two schemas is
    two different tables, and a cache that mixed them could report a column type
    that belongs to the other one. A datasource with no schema keeps the plain
    ``<id>.json`` name, which is also where a cache written before schemas were
    part of the key already sits — so an upgrade never loses it.
    """
    stem = _source_key(profile)
    name = stem if not schema else f"{stem}__{schema}"
    return runtime_dir() / "catalog" / f"{name}.json"


def catalog_schema(profile: dict) -> str | None:
    """The schema this datasource is configured to read, if any."""
    config = profile.get("config")
    if not isinstance(config, dict):
        return None
    name = str(config.get("schema") or "").strip()
    return name or None


def catalog_schemas(profile: dict) -> list:
    """Every schema this datasource has a cache for, ``None`` last.

    A preview walks these in order, so a table known to one schema is still found
    when the configured schema has not been read yet.
    """
    folder = runtime_dir() / "catalog"
    stem = _source_key(profile)
    found: list = []
    try:
        names = sorted(entry.name for entry in folder.iterdir() if entry.suffix == ".json")
    except OSError:
        names = []
    for name in names:
        base = name[: -len(".json")]
        if base == stem:
            found.append(None)
        elif base.startswith(f"{stem}__"):
            found.append(base[len(stem) + 2 :] or None)
    # A named schema answers more questions than the schema-free file, so it is
    # tried first; `None` stays last as the fallback.
    named = [item for item in found if item]
    return named + ([None] if None in found else [])


def load_catalog(profile: dict, schema: str | None = None) -> dict | None:
    """Read a cached table/column catalog, or None when one was never saved.

    A preview consults this only — it must never open a database connection or
    look at table data. A missing or malformed file reads as "not checked", which
    is the honest answer when the reader has no local directory to compare with.

    With ``schema`` given, a schema-free cache is the fallback: it was written by
    an older build that did not know about schemas, and it is still the best
    local answer rather than "never checked".
    """
    data = _read_json(catalog_path(profile, schema), None)
    if not isinstance(data, dict) and schema:
        data = _read_json(catalog_path(profile), None)
    if not isinstance(data, dict):
        return None
    return data


def _stamp() -> str:
    from datetime import datetime, timezone

    moment = datetime.now(timezone.utc)
    return moment.strftime("%Y-%m-%dT%H:%M:%S.") + f"{moment.microsecond // 1000:03d}Z"


def save_catalog(profile: dict, catalog: dict, schema: str | None = None, read=()) -> dict:
    """Write a catalog snapshot, stamping what was actually read this time.

    Callers populate ``tables`` from list_tables/describe_table/discover_relations;
    this function owns the timestamps so a cache can never claim to be fresher
    than the moment it was written. ``read`` names the tables this call actually
    looked at (a table name, or ``(table, columns)``): only those get a fresh
    ``readAt``, so a narrow listing cannot make a table read last week look new.
    Reading a table also clears its "unread" mark.

    Returns the document actually written.
    """
    doc = dict(catalog)
    stamp = _stamp()
    doc["savedAt"] = stamp
    if schema:
        doc["schema"] = schema
    tables = doc.get("tables")
    if not isinstance(tables, dict):
        tables = {}
        doc["tables"] = tables
    touched = []
    for item in read or ():
        if isinstance(item, (tuple, list)):
            name = str(item[0]) if item else ""
            columns = item[1] if len(item) > 1 and isinstance(item[1], dict) else None
        else:
            name, columns = str(item), None
        if not name:
            continue
        key = entry_key(tables, name)
        entry = tables.get(key)
        if not isinstance(entry, dict):
            entry = {}
            tables[key] = entry
        if columns is not None:
            known = entry.get("columns")
            if not isinstance(known, dict):
                known = {}
                entry["columns"] = known
            for key, type_name in columns.items():
                # A union from foreign keys has no type; never let it erase a
                # type a describe_table call already recorded.
                if key not in known or known[key] is None or type_name is not None:
                    known[key] = type_name
        entry["readAt"] = stamp
        touched.append(key.casefold())
        touched.append(bare_table(key).casefold())
    unread = doc.get("unread")
    if isinstance(unread, list) and touched:
        doc["unread"] = [name for name in unread if bare_table(str(name)).casefold() not in touched]
    path = catalog_path(profile, schema)
    write_document(path, doc)
    return doc


def table_stamp(catalog: dict | None, table: str) -> str | None:
    """When one table was last read, falling back to the file stamp.

    A cache written before per-table times existed only has ``savedAt``; treating
    it as every table's read time keeps that cache usable, and the whole-file
    comparison still downgrades it once it is old.
    """
    if not isinstance(catalog, dict):
        return None
    wanted = str(table or "").casefold()
    bare_wanted = bare_table(wanted)
    tables = catalog.get("tables")
    if isinstance(tables, dict):
        for name, entry in tables.items():
            key = str(name).casefold()
            if key != wanted and bare_table(key) != bare_wanted:
                continue
            if isinstance(entry, dict) and entry.get("readAt"):
                return str(entry["readAt"])
            break
    stamp = catalog.get("savedAt")
    return str(stamp) if stamp else None


CATALOG_HEALTH_FILE = "catalog-health.json"

# Anything that looks like a credential in a message. A cache failure is the kind
# of error whose text can quote a path or a URL, and a connection string carries
# the password; the trail is written to disk, so it is scrubbed on the way in.
_SECRET_PATTERNS = (
    (re.compile(r"[A-Za-z][A-Za-z0-9+.\-]*://[^\s/@]*:[^\s/@]*@", re.ASCII), "[redacted]://"),
    (re.compile(r"(?i)\b(password|passwd|pwd|token|secret)\s*[=:]\s*[^\s,;]+", re.ASCII), r"\1=[redacted]"),
    # Oracle says the same thing in a descriptor instead of a URL:
    # `(HOST=db.internal)(PORT=1521)(SERVICE_NAME=ORCLPDB1)`, and the driver adds
    # `user=` / `dsn=`. Every one of those values names the server or the account,
    # so the value goes and the key stays — the message must still be readable.
    (
        re.compile(
            r"(?i)\b(host|port|service_name|sid|instance_name|server|user|username|dsn)"
            r"\s*=\s*[^()\s;,]+",
            re.ASCII,
        ),
        r"\1=[redacted]",
    ),
    # A bare `host:port[/service]`, which has no scheme for the first pattern to
    # recognise. It needs a leading letter, so a clock time (12:30) or an error
    # number is left alone.
    (re.compile(r"\b[A-Za-z][A-Za-z0-9_.\-]*:\d{2,5}(?:/[A-Za-z0-9_$.\-]*)?", re.ASCII), "[redacted]"),
    # The same address written with an IP: the leading-letter rule above cannot see
    # it, and a lab server is named by its address more often than by its hostname.
    (re.compile(r"\b\d{1,3}(?:\.\d{1,3}){3}:\d{2,5}(?:/[A-Za-z0-9_$.\-]*)?", re.ASCII), "[redacted]"),
)


def catalog_health_path() -> Path:
    return runtime_dir() / CATALOG_HEALTH_FILE


def _scrub(text: str) -> str:
    cleaned = str(text)
    for pattern, replacement in _SECRET_PATTERNS:
        cleaned = pattern.sub(replacement, cleaned)
    return cleaned[:400]


def note_catalog_failure(reason: str) -> dict:
    """Record that the cache could not be written, and keep it across restarts.

    The cache is an aid: a failed write never fails the metadata read that
    triggered it. That is exactly why it must still be visible somewhere — a
    silently empty cache makes every later preview say "not checked" with no way
    to learn why. The count survives success; only the latest failure is cleared.
    """
    current = _read_health()
    current["failures"] = int(current.get("failures") or 0) + 1
    current["lastFailure"] = _scrub(reason)
    current["lastFailureAt"] = _stamp()
    _write_health(current)
    return current


def note_catalog_success() -> dict:
    """A write went through: the history stays, the latest failure no longer applies."""
    current = _read_health()
    current["lastFailure"] = None
    current["lastFailureAt"] = None
    _write_health(current)
    return current


def _read_health() -> dict:
    data = _read_json(catalog_health_path(), {})
    if not isinstance(data, dict):
        data = {}
    return {
        "failures": int(data.get("failures") or 0),
        "lastFailure": data.get("lastFailure"),
        "lastFailureAt": data.get("lastFailureAt"),
    }


def _write_health(doc: dict) -> None:
    path = catalog_health_path()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("w", encoding="utf-8") as handle:
            json.dump(doc, handle, indent=2, ensure_ascii=False)
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass
    except OSError:
        # The trail is a message about a message; if even this cannot be written
        # there is nowhere left to say so.
        return


def catalog_health() -> dict:
    """What the diagnostics page shows about the catalog cache."""
    doc = _read_health()
    return {
        "ok": doc["lastFailure"] is None,
        "failures": doc["failures"],
        "lastFailure": doc["lastFailure"],
        "lastFailureAt": doc["lastFailureAt"],
    }


# --------------------------------------------------------------------------- #
# abandoned connection attempts
#
# `engines._with_connect_deadline` stops waiting for a driver that will not
# answer, but the attempt itself keeps running until the driver gives up. Those
# attempts are worth showing: one is noise, a growing number is the signature of
# a datasource that is down or of a firewall that drops instead of refusing. The
# MCP server is the process that knows them, and the panel is a different
# process, so the count travels through a small file the same way the cache
# failure trail does.

CONNECT_HEALTH_FILE = "connect-health.json"
CONNECT_HEALTH_LOCK_FILE = "connect-health.lock"

# How long an entry may claim to be "still running" without its process being
# alive. The pid check below is the primary signal; this is the backstop for the
# one case a pid cannot answer, a pid the system has since handed to an unrelated
# process. Five minutes is far past every measured driver default (worst seen was
# about 10 s), so a genuine attempt is never dropped while it can still finish.
CONNECT_ENTRY_TTL = timedelta(minutes=5)

# Two writers can reach this file from different processes — the MCP server, and a
# `bundle_cli.py` child the host spawns for a refresh — and inside one process from
# several abandoned threads at once. The threading lock serialises the threads;
# the lock file serialises the processes. Both are taken for every mutation so a
# read-modify-write can never interleave with another writer's.
_connect_health_lock = threading.Lock()


def connect_health_path() -> Path:
    return runtime_dir() / CONNECT_HEALTH_FILE


def connect_health_lock_path() -> Path:
    return runtime_dir() / CONNECT_HEALTH_LOCK_FILE


@contextlib.contextmanager
def _connect_health_file_lock():
    """Hold the cross-process lock on `connect-health.json` for one mutation.

    Windows and POSIX have no common advisory-lock call, so each is used where it
    exists. Failure to lock is not fatal: the atomic replace in
    `_write_connect_health` still keeps a torn document out of the panel, so the
    worst case is a lost increment — the file is a count, not a balance, and a
    count that is briefly one short is better than a connect that fails because a
    lock file could not be created.
    """
    path = connect_health_lock_path()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        handle = path.open("a+")
    except OSError:
        yield
        return
    try:
        if os.name == "nt":
            import msvcrt

            try:
                msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK, 1)
            except OSError:
                yield
                return
            try:
                yield
            finally:
                try:
                    handle.seek(0)
                    msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
                except OSError:
                    pass
        else:
            import fcntl

            try:
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
            except OSError:
                yield
                return
            try:
                yield
            finally:
                try:
                    fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
                except OSError:
                    pass
    finally:
        try:
            handle.close()
        except OSError:
            pass


_kernel32_cache = None
_kernel32_lock = threading.Lock()


def _load_kernel32():
    """kernel32 loaded so `ctypes.get_last_error()` sees what OpenProcess set.

    `ctypes.WinDLL(..., use_last_error=True)` makes ctypes save the thread's error
    value itself after every call and hand it back through `get_last_error()`. It
    has to be declared that way exactly once: `windll.kernel32` is a different
    object and does not participate, so mixing the two would read whatever error
    happened to be left over. The handle is cached because loading a DLL per probe
    would be wasteful — the health file is read on every tool call.
    """
    global _kernel32_cache
    with _kernel32_lock:
        if _kernel32_cache is None:
            import ctypes

            kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
            # Win32 HANDLE is a pointer: the default c_int return type would
            # truncate the top half of a 64-bit handle.
            kernel32.OpenProcess.restype = ctypes.c_void_p
            kernel32.OpenProcess.argtypes = [ctypes.c_ulong, ctypes.c_int, ctypes.c_ulong]
            kernel32.GetExitCodeProcess.restype = ctypes.c_int
            kernel32.GetExitCodeProcess.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_ulong)]
            kernel32.CloseHandle.restype = ctypes.c_int
            kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
            _kernel32_cache = kernel32
        return _kernel32_cache


def _pid_alive_windows(pid: int, kernel32=None, last_error=None) -> bool:
    """Ask Win32 whether this process is still running.

    `OpenProcess` failing has two very different reasons, and only one of them is
    evidence that the writer is gone:

    * `ERROR_INVALID_PARAMETER` (87) — no process with that id. That is the answer
      that retires a record left behind by a crash, so it must be recognised.
    * `ERROR_ACCESS_DENIED` (5) — the process exists and we may not open it. It is
      alive, and dropping its record would hide a stalled connect that is still
      holding a socket.

    Anything unrecognised is treated as alive for the same reason the TTL exists:
    age is the backstop, and a wrong "dead" loses information that a wrong "alive"
    only keeps a few minutes longer.

    The error code has to be read through `ctypes.get_last_error()`, and that only
    works when the library was loaded with `use_last_error=True`: ctypes keeps its
    own copy of the thread's error value, and `kernel32.GetLastError()` is a plain
    function call that ctypes may itself disturb. `OpenProcess` is also declared to
    return a pointer — its default `c_int` return type truncates a 64-bit handle.
    """
    import ctypes

    if kernel32 is None:
        kernel32 = _load_kernel32()
    read_error = last_error or ctypes.get_last_error
    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    ERROR_INVALID_PARAMETER = 87
    handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
    if not handle:
        return read_error() != ERROR_INVALID_PARAMETER
    try:
        code = ctypes.c_ulong()
        if kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
            return code.value == 259  # STILL_ACTIVE
        return True
    finally:
        kernel32.CloseHandle(handle)


def _pid_alive_posix(pid: int, kill=None) -> bool:
    """Signal 0 asks the kernel whether a process exists, without touching it.

    `PermissionError` means it exists and belongs to somebody else — a live
    process, not a dead one. Only `ProcessLookupError` is a real "no such process".
    """
    if kill is None:
        kill = os.kill
    try:
        kill(int(pid), 0)
    except ProcessLookupError:
        return False
    except OSError:
        # PermissionError is an OSError, and so is anything the platform raises
        # instead of a clean lookup failure: none of them prove the process ended.
        return True
    return True


def _pid_alive(pid: int) -> bool:
    """Is this process still running? Unknown means 'assume yes', never 'drop it'."""
    if pid <= 0:
        return False
    if os.name == "nt":
        return _pid_alive_windows(pid)
    return _pid_alive_posix(pid)


def _read_connect_health() -> dict:
    data = _read_json(connect_health_path(), {})
    if not isinstance(data, dict):
        data = {}
    pending = data.get("pending")
    if not isinstance(pending, dict):
        pending = {}
    total = data.get("abandoned")
    return {
        "abandoned": int(total) if isinstance(total, (int, float)) and not isinstance(total, bool) else 0,
        "pending": {str(key): value for key, value in pending.items() if isinstance(value, dict)},
    }


def _write_connect_health(doc: dict) -> None:
    """Replace the document atomically: write a sibling temp file, then rename.

    A plain truncate-and-write leaves a window in which the panel — a different
    process — can read a half-written file and show "0 stalled" for a moment. The
    rename is atomic on both platforms, so a reader sees either the old document
    or the new one.
    """
    path = connect_health_path()
    handle = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        descriptor, temporary = tempfile.mkstemp(prefix=".connect-health-", suffix=".tmp", dir=str(path.parent))
        handle = os.fdopen(descriptor, "w", encoding="utf-8")
        json.dump(doc, handle, indent=2, ensure_ascii=False)
        handle.flush()
        os.fsync(handle.fileno())
        handle.close()
        handle = None
        try:
            os.chmod(temporary, 0o600)
        except OSError:
            pass
        os.replace(temporary, path)
    except OSError:
        # Same rule as the cache trail: a message about a message.
        if handle is not None:
            try:
                handle.close()
            except OSError:
                pass
        return


def _entry_is_stale(entry: dict, now: datetime) -> bool:
    """Should this entry be dropped: its process is gone, or it simply is too old?

    The pid check is what keeps a dead process's record from warning forever. A
    pid the system has reused for something unrelated cannot be told apart from a
    live attempt, so the TTL covers that case.
    """
    pid = entry.get("pid")
    if isinstance(pid, int) and not isinstance(pid, bool) and pid > 0 and not _pid_alive(pid):
        return True
    stamp = entry.get("at")
    try:
        when = datetime.strptime(str(stamp), "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        return True
    return when < now - CONNECT_ENTRY_TTL


def _prune_connect_health(doc: dict, now: datetime | None = None) -> bool:
    """Drop the stale entries in place; returns whether anything changed."""
    moment = now or datetime.now(timezone.utc)
    changed = False
    for token, entry in list(doc["pending"].items()):
        if _entry_is_stale(entry, moment):
            doc["pending"].pop(token, None)
            changed = True
    return changed


def note_connect_abandoned(seconds: int, datasource: str | None = None) -> str | None:
    """Record one abandoned connect attempt; returns the id to clear it with.

    The id is what lets the abandoned thread remove exactly its own entry when it
    finally returns, without rewriting the other live entries. `pid` is what lets
    a reader drop the entry of a process that died instead of waiting out the TTL;
    `datasource` is what the per-source cap counts.
    """
    import uuid

    token = f"c_{uuid.uuid4().hex[:10]}"
    with _connect_health_lock, _connect_health_file_lock():
        doc = _read_connect_health()
        doc["abandoned"] += 1
        doc["pending"][token] = {
            "at": _stamp(),
            "seconds": int(seconds),
            "pid": os.getpid(),
            "datasource": str(datasource) if datasource else None,
        }
        _write_connect_health(doc)
    return token


def note_connect_finished(token: str | None) -> None:
    """The abandoned attempt ended (and closed whatever it obtained)."""
    if not token:
        return
    with _connect_health_lock, _connect_health_file_lock():
        doc = _read_connect_health()
        if doc["pending"].pop(str(token), None) is None:
            return
        _write_connect_health(doc)


def connect_health() -> dict:
    """What the diagnostics page shows about stalled connection attempts.

    Entries are pruned on every read, by two independent signals: the pid that
    recorded them is gone (a process that died mid-attempt can never clear its own
    entry), or the entry is older than `CONNECT_ENTRY_TTL`. Without the first, a
    restart of the MCP server would leave a permanent warning on the page; without
    the second, a reused pid would.
    """
    with _connect_health_lock, _connect_health_file_lock():
        doc = _read_connect_health()
        if _prune_connect_health(doc):
            _write_connect_health(doc)
        return {"abandoned": doc["abandoned"], "unfinished": len(doc["pending"])}


def connect_attempts_for(datasource: str | None) -> int:
    """How many attempts recorded against one datasource are still unfinished.

    This is what the per-datasource cap counts. It reads the persisted trail rather
    than a module-level registry so a `bundle_cli.py` child sees the attempts the
    MCP server abandoned (and vice versa) — one stalled source must not be able to
    stop a connection to a different one, but the same source must still be capped
    whichever process asked.
    """
    key = str(datasource) if datasource else None
    with _connect_health_lock, _connect_health_file_lock():
        doc = _read_connect_health()
        if _prune_connect_health(doc):
            _write_connect_health(doc)
        return sum(
            1
            for entry in doc["pending"].values()
            if (str(entry.get("datasource")) if entry.get("datasource") else None) == key
        )


def password_of(profile: dict, secrets: dict | None = None) -> str | None:
    secrets = secrets if secrets is not None else load_secrets()
    entry = secrets.get(profile.get("id"))
    if not isinstance(entry, dict):
        return None
    if not any(isinstance(entry.get(key), str) and entry.get(key) != "" for key in ("password", "#password")):
        return None
    try:
        return secretbox.open_password(entry, secretbox.load_key(runtime_dir()), profile.get("id"))
    except secretbox.SecretError as error:
        # Returning None here would turn an unreadable key into a misleading
        # authentication failure; say what is actually wrong instead.
        raise StoreError(
            "infra_error",
            str(error),
            "re-enter the password in the Data sources panel, or delete secret.key and set the passwords again",
        ) from error


def all_sources() -> list[dict]:
    return list(load_registry().get("datasources") or [])


def resolve(name: str | None) -> tuple[dict, dict]:
    """Resolve a datasource by id or name.

    There is no default source. One configured source is unambiguous and is used
    on its own; with several, a call that names none is refused, because picking
    one for the caller is how a query lands on the wrong database. The refusal
    says which ids exist so the caller can ask and try again. An `isDefault`
    flag left in an older registry is ignored.
    """
    sources = all_sources()
    if not sources:
        raise StoreError(
            "user_error",
            "no datasource is configured yet",
            "open the Data sources panel in DSH and add one, or import from DBeaver",
        )
    wanted = name.strip() if isinstance(name, str) else ""
    if wanted:
        for source in sources:
            if source.get("id") == wanted:
                return source, load_secrets()
        folded = wanted.casefold()
        for source in sources:
            if str(source.get("name") or "").casefold() == folded:
                return source, load_secrets()
        known = ", ".join(str(source.get("id")) for source in sources)
        raise StoreError("user_error", f"unknown datasource: {name}", f"known datasources: {known}")
    if len(sources) == 1:
        return sources[0], load_secrets()
    known = ", ".join(str(source.get("id")) for source in sources)
    raise StoreError(
        "user_error",
        f"this call did not name a datasource, and {len(sources)} are configured",
        f"ask which one to use, then pass it as 'datasource'; configured: {known}",
    )
