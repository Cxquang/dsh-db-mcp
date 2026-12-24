"""Per-engine connection, introspection and query helpers.

Each public function takes a resolved datasource profile (the registry entry) and
returns plain JSON-able data. Nothing here keeps a connection alive between
calls: a tool call opens, uses and closes its own connection, which keeps the
process stateless and safe to restart.
"""

from __future__ import annotations

import datetime as _dt
import decimal
import os
import re
import sqlite3
import ssl
import threading
import time
from pathlib import Path

import store
import writes

# Statements that only read. `set` and `pragma` used to sit here, which let a
# source marked read-only change session state — and, on SQLite, the database file
# itself (`pragma journal_mode = wal`). They are allowlisted per engine below
# instead, and anything not on those lists counts as a change.
READ_STARTERS = ("select", "values", "table", "show", "describe", "desc", "explain")

# SQLite PRAGMAs that only report. `pragma x = value` and `pragma x(value)` set
# something, so the `=` form is refused even for a name on this list.
SQLITE_READ_PRAGMAS = frozenset(
    {
        "collation_list",
        "compile_options",
        "data_version",
        "database_list",
        "encoding",
        "foreign_key_check",
        "foreign_key_list",
        "freelist_count",
        "function_list",
        "index_info",
        "index_list",
        "index_xinfo",
        "integrity_check",
        "journal_mode",
        "module_list",
        "page_count",
        "page_size",
        "pragma_list",
        "quick_check",
        "schema_version",
        "table_info",
        "table_list",
        "table_xinfo",
        "user_version",
    }
)

# `set` statements that only point the session at a different name space. Every
# other `set` is treated as a change, because it can turn a session into one that
# may write.
PG_READ_SETTINGS = (
    "search_path",
    "time zone",
    "timezone",
    "datestyle",
    "client_encoding",
    "client_min_messages",
    "extra_float_digits",
    "statement_timeout",
    "lock_timeout",
    "idle_in_transaction_session_timeout",
    "application_name",
)
MYSQL_READ_SETTINGS = (
    "names",
    "charset",
    "character_set_client",
    "character_set_results",
    "character_set_connection",
    "sql_mode",
    "time_zone",
)

# GaussDB/openGauss speaks the PostgreSQL wire protocol and its catalogs are
# PostgreSQL shaped, so every introspection path treats the two alike. Only the
# driver differs: openGauss servers answer SASL with SHA256, which libpq-based
# drivers (psycopg) cannot negotiate.
PG_LIKE = ("postgres", "gauss")
# Dameng follows Oracle's identifier rules and exposes Oracle-style dictionary views.
ORACLE_LIKE = ("oracle", "dameng")

# How many tables one listing carries before it says `truncated`. A catalogue is
# not a result set: the reply is a menu, and 500 entries already fill it.
#
# Nothing is filtered out on the way in. An earlier version dropped the engine's
# own schemas (`pg_catalog`, `dbe_perf`, `mysql`, …) to keep that budget for the
# user's tables, but the exclusion could not be made consistent: PostgreSQL and
# MySQL had it hard-coded in SQL, openGauss had it again in Python, and Oracle's
# `ORACLE_MAINTAINED` flag filtered a third way — so a switch that claimed to
# reveal them only ever revealed one of the three layers. Listing everything and
# letting the caller filter is the honest version of the same feature.
TABLE_LIST_LIMIT = 500


def allow_write() -> bool:
    """Global write switch, read from `settings.json` on every call.

    Precedence, highest first:

    * `DB_MCP_ALLOW_WRITE=0` is a hard read-only override. It wins even when the
      file says otherwise, so an operator can always force writes off.
    * Otherwise the file is the authority. A corrupt or unreadable file is
      treated as no permission (never as a crash, and never as a grant).
    * Only when the file is missing or has no `allowWrite` field does
      `DB_MCP_ALLOW_WRITE=1` take effect, as a fallback for setups that have no
      settings file yet.

    Reading the file on every call means flipping the switch in the panel
    reaches a process that is already running — including one an outside client
    started, which no restart of ours could ever reach. Turning it off is felt
    on the very next call.
    """
    raw = os.environ.get("DB_MCP_ALLOW_WRITE")
    if raw == "0":
        return False
    settings = store.load_settings()
    state = store.settings_state()
    if state == "corrupt":
        return False
    if "allowWrite" in settings:
        return settings.get("allowWrite") is True
    if raw == "1":
        return True
    return False


# How long one statement may run. A query that runs for minutes holds a server
# slot and the caller has no way to cancel it — the model is simply waiting. 0
# disables the limit for people who need a long report to finish.
DEFAULT_STATEMENT_TIMEOUT_MS = 30_000


def statement_timeout_ms() -> int:
    """Read the limit from the environment; a bad value keeps the default."""
    raw = (os.environ.get("DB_MCP_STATEMENT_TIMEOUT_MS") or "").strip()
    if not raw:
        return DEFAULT_STATEMENT_TIMEOUT_MS
    try:
        value = int(raw)
    except ValueError:
        return DEFAULT_STATEMENT_TIMEOUT_MS
    return max(0, value)


def statement_timeout_setting(document: dict | None) -> int:
    """Resolve the statement limit: environment, then `settings.json`, then default.

    The panel writes `statementTimeoutMs` into `settings.json`, so the limit is
    a choice the user can make without touching the environment of a process
    they may not even control. An exported value still wins: it is how an
    operator pins the limit for a whole deployment.
    """
    if os.environ.get("DB_MCP_STATEMENT_TIMEOUT_MS") is not None:
        return statement_timeout_ms()
    document = document or {}
    if "statementTimeoutMs" not in document:
        return statement_timeout_ms()
    raw = document.get("statementTimeoutMs")
    if isinstance(raw, bool) or raw is None:
        return DEFAULT_STATEMENT_TIMEOUT_MS
    if isinstance(raw, str):
        raw = raw.strip()
        try:
            raw = int(raw)
        except ValueError:
            return DEFAULT_STATEMENT_TIMEOUT_MS
    # A float is refused rather than truncated: `int(5.9)` would quietly turn a
    # typo into a different number of milliseconds.
    if not isinstance(raw, int):
        return DEFAULT_STATEMENT_TIMEOUT_MS
    return max(0, raw)



STATEMENT_TIMEOUT_MS = statement_timeout_ms()


# How long cell values are rendered before they are summarised. The panel lets
# the user pick the policy; the default keeps long text out of the model context
# while preserving a head/tail fragment the model can reason about.
TEXT_POLICIES = ("auto", "full")


def text_policy(value: str | None) -> str:
    """Normalise a policy name; anything unknown becomes the default."""
    name = (value or "").strip().lower()
    return name if name in TEXT_POLICIES else "auto"


TEXT_POLICY = text_policy(os.environ.get("DB_MCP_TEXT_POLICY", "auto"))


def apply_settings(settings: dict | None = None) -> None:
    """Refresh the switches that live in `settings.json`.

    Called at the top of every tool call, so a choice made in the panel is in
    force for the next statement without restarting anything — including in a
    process an outside client started, which no restart of ours could reach.
    The environment still wins when it says something: an operator (or a test)
    who exports `DB_MCP_TEXT_POLICY` means it, and the file is only the fallback.
    The statement limit follows the same rule and is refreshed first, so its
    early return cannot skip it.
    """
    global TEXT_POLICY, STATEMENT_TIMEOUT_MS
    document = settings if settings is not None else store.load_settings()
    STATEMENT_TIMEOUT_MS = statement_timeout_setting(document)
    if os.environ.get("DB_MCP_TEXT_POLICY") is not None:
        return
    TEXT_POLICY = text_policy(document.get("textPolicy"))


# A cell longer than this many characters is summarised under `auto`.
TEXT_SUMMARY_AT = 200
# Fragment kept from each side of a long cell under `auto`.
TEXT_FRAGMENT = 50

MAX_TEXT = 4000


class DbError(Exception):
    def __init__(
        self,
        code: str,
        message: str,
        hint: str | None = None,
        schemas: list[str] | None = None,
    ):
        super().__init__(message)
        self.code = code
        self.message = message
        self.hint = hint
        # A question the caller can answer with data rather than words: the
        # panel turns this into a picker, a model reads it as the choices.
        self.schemas = schemas


# --------------------------------------------------------------------------- #
# helpers


def _words(sql: str) -> list[str]:
    """Every bare word outside quotes, lower-cased.

    Quoted strings and quoted identifiers are skipped, so `where note = 'delete'`
    and `with "update" as (...)` do not look like statements that change data.
    """
    text = sql or ""
    words: list[str] = []
    index = 0
    quote = ""
    while index < len(text):
        char = text[index]
        if quote:
            if char == quote:
                if index + 1 < len(text) and text[index + 1] == quote:
                    index += 2
                    continue
                quote = ""
            index += 1
            continue
        if char in ("'", '"', "`"):
            quote = char
            index += 1
            continue
        if char.isalpha() or char == "_":
            start = index
            while index < len(text) and (text[index].isalnum() or text[index] == "_"):
                index += 1
            words.append(text[start:index].lower())
            continue
        index += 1
    return words


# Words that mean a `with` statement changes data rather than reading it. A CTE
# body may hold one, and the main statement after the CTEs may be one too.
CTE_WRITE_WORDS = ("insert", "update", "delete", "merge")


def _has_write_word(sql: str) -> bool:
    return any(word in CTE_WRITE_WORDS for word in _words(sql))


def _allowed_set(sql: str, kind: str) -> bool:
    """`set` only points the session somewhere; every other form may enable writes."""
    allowed = PG_READ_SETTINGS if kind in PG_LIKE else MYSQL_READ_SETTINGS if kind == "mysql" else ()
    if not allowed:
        return False
    # `set [session|local] name [to|=] value` — the name is the third word at most.
    words = _words(sql)
    if not words or words[0] != "set":
        return False
    rest = words[1:]
    if rest and rest[0] in ("session", "local", "global"):
        rest = rest[1:]
    if not rest:
        return False
    name = rest[0]
    # Multi-word settings we allow ("time zone") need the pair, not just "time".
    pair = " ".join(rest[:2])
    return name in allowed or pair in allowed


def _allowed_pragma(sql: str, kind: str) -> bool:
    """A SQLite PRAGMA that only reports. The `= value` form always sets."""
    if kind != "sqlite":
        return False
    text = (sql or "").strip().rstrip(";")
    words = _words(text)
    if not words or words[0] != "pragma":
        return False
    if "=" in text:
        return False
    name = words[1] if len(words) > 1 else ""
    if name not in SQLITE_READ_PRAGMAS:
        return False
    # `pragma table_info(t)` passes an argument in parentheses; that is a read.
    # `pragma journal_mode(wal)` looks identical but writes, so only the pragmas
    # whose argument is a table name may take one.
    if len(words) > 2:
        return name in ("table_info", "table_xinfo", "index_info", "index_list", "index_xinfo", "foreign_key_list")
    return True


def _returns_rows(sql: str) -> bool:
    """Whether a statement is worth a server-side cursor.

    Only these shapes produce a result set the caller iterates. A `SET`, `SHOW` or
    a bare `EXPLAIN` returns a handful of rows, and PostgreSQL refuses to put them
    behind a named cursor at all (it rewrites to `DECLARE … CURSOR FOR <sql>`).
    """
    keyword = writes.keyword(sql)
    if keyword == "with":
        # A data-modifying CTE returns its RETURNING rows, so it does read; a plain
        # `with … select` is a read either way. Both are safe behind a cursor.
        return True
    return keyword in ("select", "values", "table")


def read_only_statement(sql: str, kind: str) -> bool:
    """Whether this one statement only reads, for this engine.

    Anything not positively identified as a read counts as a change, so a
    statement nobody thought about is refused on a read-only source instead of
    slipping through.
    """
    keyword = writes.keyword(sql)
    if keyword == "set":
        return _allowed_set(sql, kind)
    if keyword == "pragma":
        return _allowed_pragma(sql, kind)
    if keyword == "explain":
        # EXPLAIN ANALYZE runs the statement it plans, so the inner statement
        # decides; a bare EXPLAIN only plans, whatever it wraps.
        text = sql.strip()
        rest = text[len("explain") :].lstrip()
        inner_words = _words(rest)
        planned_only = not inner_words or inner_words[0] not in ("analyze",)
        if planned_only:
            return True
        return read_only_statement(rest[len("analyze") :].lstrip(), kind)
    if keyword == "with":
        # `with x as (delete … returning *) select …` reads like a select but
        # changes rows. The body decides.
        return not _has_write_word(sql)
    return keyword in READ_STARTERS



def statements_of(sql: str, kind: str | None = None) -> list[str]:
    """Split a batch, keeping an Oracle anonymous block whole.

    `begin … end;` and `declare … begin … end;` carry semicolons that are part of
    one statement, so splitting them would refuse a statement Oracle accepts.
    """
    text = sql or ""
    head = writes.keyword(text)
    if kind in ORACLE_LIKE and head in ("begin", "declare"):
        return [text.strip()] if text.strip() else []
    return writes.statements(text)


def ensure_readable(sql: str, profile: dict) -> None:
    """Refuse changing statements on a read-only source, before touching the DB.

    Every statement in the text is checked, not only the first: `select 1; drop
    table t` used to pass because it started with `select`. Batches are refused
    outright, which also matches what the tool tells the model.
    """
    kind = profile.get("kind")
    parts = statements_of(sql, kind)
    if not parts:
        raise DbError("user_error", "the statement is empty", "pass one SQL statement")
    if len(parts) > 1:
        raise DbError(
            "user_error",
            f"this call carries {len(parts)} statements; only one runs per call",
            "send the statements one at a time — a batch would apply halfway and cannot be undone here",
        )
    statement = parts[0]
    if read_only_statement(statement, kind):
        return
    keyword = writes.keyword(statement) or "this"
    if not allow_write():
        raise DbError(
            "user_error",
            f"writes are disabled for the whole plugin; `{keyword}` statements are refused",
            "turn on the global write switch in the Data sources panel first",
        )
    if profile.get("readOnly"):
        raise DbError(
            "user_error",
            f"datasource {profile.get('id')} is read-only; `{keyword}` statements are refused",
            "uncheck read-only for this source in the Data sources panel to allow writes",
        )
    # The source is writable, so only the DDL switch is left to check.
    try:
        writes.check(statement, profile)
    except writes.WriteBlocked as blocked:
        raise DbError("user_error", blocked.message, blocked.hint) from blocked



def _cell(value, full_text: bool = False):
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, decimal.Decimal):
        return str(value)
    if isinstance(value, (_dt.datetime, _dt.date, _dt.time)):
        return value.isoformat()
    if isinstance(value, (bytes, bytearray, memoryview)):
        raw = bytes(value)
        return f"<{len(raw)} bytes> " + raw[:64].hex()
    text = str(value)
    if len(text) <= MAX_TEXT:
        # Under `auto` a long-but-not-huge cell still eats a lot of context;
        # keep a readable fragment instead of the full wall of text. A caller
        # that asked for `full_text` gets the value as stored.
        if not full_text and TEXT_POLICY != "full" and len(text) > TEXT_SUMMARY_AT:
            # The marker is English like every other string this server emits: the
            # reader is a model, and the host exposes no locale service to ask.
            return f"{text[:TEXT_FRAGMENT]}…({len(text)} chars)…{text[-TEXT_FRAGMENT:]}"
        return text
    if full_text:
        # Still bounded: one cell must not be able to blow up the response.
        return text
    return text[:MAX_TEXT] + f"… (+{len(text) - MAX_TEXT})"


def _rows(cursor, max_rows: int, full_text: bool = False) -> tuple[list[str], list[list], bool]:
    columns = [str(description[0]) for description in (cursor.description or [])]
    if not columns:
        # A write returns no result set. psycopg raises "the last operation
        # didn't produce records" when the cursor is iterated anyway, and that
        # exception escaped before `connection.commit()`, rolling the write back.
        # No columns means nothing to read: report zero rows.
        return [], [], False
    rows: list[list] = []
    truncated = False
    for index, row in enumerate(cursor):
        if index >= max_rows:
            truncated = True
            break
        rows.append([_cell(value, full_text) for value in row])
    return columns, rows, truncated


def _quote(kind: str, name: str) -> str:
    text = str(name)
    if kind == "mysql":
        return "`" + text.replace("`", "``") + "`"
    if kind in ORACLE_LIKE:
        # Oracle and Dameng fold unquoted identifiers to upper case; quoting a
        # lower-case name would look for a table that was never created that way.
        return '"' + text.upper().replace('"', '""') + '"'
    return '"' + text.replace('"', '""') + '"'


def _quote_exact(kind: str, name: str) -> str:
    """Quote a name the catalog already resolved, keeping its case.

    `_quote` assumes the name was written the way Oracle stores unquoted
    identifiers (upper case). Once `_oracle_catalog_name` has told us the real
    spelling — which may be lower case for a table created with a quoted name —
    folding it again would point at a table that does not exist.
    """
    text = str(name)
    if kind == "mysql":
        return "`" + text.replace("`", "``") + "`"
    return '"' + text.replace('"', '""') + '"'


def qualified(profile: dict, table: str, exact: bool = False, schema: str | None = None) -> str:
    kind = profile.get("kind")
    owner = schema or (profile.get("config") or {}).get("schema") or None
    if kind in ORACLE_LIKE:
        owner = (owner or (profile.get("config") or {}).get("user") or "").upper() or None
    quote = _quote_exact if exact else _quote
    if owner and kind in ("postgres", "gauss", "oracle", "dameng", "mysql"):
        return f"{_quote(kind, owner)}.{quote(kind, table)}"
    return quote(kind, table)


def ambiguous_schema(table: str, candidates: list[str],
                     sizes: dict | None = None) -> DbError:
    """The refusal for "this table name lives in more than one schema".

    Shaped like the datasource refusal (`store.resolve`): the message states the
    fact and the count, the hint says what to do about it and lists the choices.
    A caller that reaches this never got a read it could trust — `sales.customer`
    and `archive.customer` are different tables, and quietly picking one is how a
    read lands on the empty copy.

    `sizes` adds how many tables each schema holds, which is what actually lets a
    person answer the question (see `schema_sizes`).
    """
    listed = _listed_with_sizes(candidates, sizes)
    return DbError(
        "user_error",
        f"{table} is in {len(candidates)} schemas, and this call did not name one: {listed}",
        f"ask which schema holds the table the caller means, then pass it as 'schema'; "
        f"candidates: {listed}",
    )


def _listed_with_sizes(names: list[str], sizes: dict | None) -> str:
    """`sales (6 tables), archive (312 tables)`, or bare names when unknown."""
    if not sizes:
        return ", ".join(names)
    parts = []
    for name in names:
        count = sizes.get(name)
        if count is None:
            parts.append(name)
        else:
            parts.append(f"{name} ({count} table)" if count == 1 else f"{name} ({count} tables)")
    return ", ".join(parts)


def schema_sizes(profile: dict, connection, names: list[str]) -> dict[str, int]:
    """How many tables each named schema holds, in one round trip.

    A bare list is a poor question. Measured on the sample openGauss source, the
    seven schemas a caller is asked to choose between are `db4ai` (1), `dbe_perf`
    (177), `dbe_pldeveloper` (2), `gaussdb` (520), `ops` (3), `public` (5) and
    `sales` (6) — and the one holding the caller's own work is the smallest of
    them. Counting is the one thing that can be said about a schema without
    guessing what it is for: filtering "engine schemas" by name was tried and is
    wrong on this very source, where `ops` holds the real `ledger`, `shipment`
    and `tracking_event` tables.

    Only the dialects whose catalogue is `information_schema.tables` can answer;
    anything else returns `{}` and the refusal falls back to bare names.
    """
    wanted = [str(name) for name in names if name]
    if not wanted or profile.get("kind") not in PG_LIKE + ("mysql",):
        return {}
    marks = ", ".join(["%s"] * len(wanted))
    cursor = connection.cursor()
    try:
        cursor.execute(
            "select table_schema, count(*) from information_schema.tables "
            f"where table_schema in ({marks}) group by table_schema",
            tuple(wanted),
        )
        sizes: dict[str, int] = {}
        for row in cursor.fetchall():
            if not row or len(row) < 2 or not row[0]:
                continue
            try:
                sizes[str(row[0])] = int(row[1])
            except (TypeError, ValueError):
                continue
        return sizes
    except Exception:  # noqa: BLE001 - a catalogue that cannot answer
        return {}
    finally:
        cursor.close()


def split_qualified(table: str, schema: str | None = None) -> tuple[str, str | None]:
    """Split `sales.customer` into a table name and a schema.

    A caller who has just read `list_tables` has the qualified spelling in hand
    and types it back. Every read used to take that string as the table name, so
    the catalogue looked for a table literally called `sales.customer`, found
    nothing, fell back to `public`, and raised "table not found" for a table the
    previous call had just listed. The qualified form is the natural thing to
    pass, so it is accepted wherever a table is accepted.

    An explicit `schema` argument wins over the prefix — the argument is the
    caller's answer, the prefix is a guess read out of a string — but the prefix
    is still stripped either way, so `sales.customer` with `schema="archive"`
    means `archive.customer` rather than a table named `sales.customer`. A name
    that cannot be split is left whole: a table name that genuinely contains a
    dot is quoted by its owner, not guessed at here.
    """
    text = str(table or "").strip()
    if "." not in text:
        return text, schema
    owner, _, rest = text.rpartition(".")
    owner = owner.strip().strip('"`[]')
    rest = rest.strip().strip('"`[]')
    if not owner or not rest:
        return text, schema
    return rest, schema or owner


def table_schemas(profile: dict, connection, table: str) -> list[str]:
    """Every schema that holds a table of this name, in catalogue order.

    A datasource pointed at a whole server can hold the same table name in
    several schemas: openGauss ships `dbe_perf` and `db4ai` next to the user's
    own work, and a warehouse often keeps an `archive` copy beside the live one.
    The relation graph stores a bare table name, so every read of one table has
    to ask the catalogue where it lives — otherwise the statement goes to
    `search_path`, which is `public` for a fresh session, and a table in `sales`
    comes back as "table not found" while the graph insists it exists.

    One candidate is an answer; two are a question (see `ambiguous_schema`).
    """
    config = profile.get("config") or {}
    if config.get("schema"):
        return []  # the profile already pins the schema
    kind = profile.get("kind")
    if kind == "mysql":
        database = config.get("database")
        return [str(database)] if database else []
    if kind not in PG_LIKE:
        return []
    cursor = connection.cursor()
    try:
        cursor.execute(
            "select distinct table_schema from information_schema.tables "
            "where table_name = %s and table_schema not in ('pg_catalog','information_schema') "
            "order by table_schema",
            (str(table),),
        )
        return [str(row[0]) for row in cursor.fetchall() if row and row[0]]
    except Exception:  # noqa: BLE001 - a catalogue that cannot answer
        return []
    finally:
        cursor.close()


def table_schema(profile: dict, connection, table: str) -> str | None:
    """Which schema holds `table`, or None when the catalogue cannot say.

    The tolerant form of `table_schemas`: it answers only when exactly one schema
    holds the name. Callers that can ask the user (the tools) use
    `pick_schema` instead; the tracing probes cannot ask, so an ambiguous name
    keeps the old behaviour of falling back to the profile's schema.
    """
    candidates = table_schemas(profile, connection, table)
    return candidates[0] if len(candidates) == 1 else None


def pick_schema(profile: dict, connection, table: str, schema: str | None = None,
                ask: bool = True) -> str | None:
    """The schema a read of one table must use, asking rather than guessing.

    `schema` wins, then a prefix in the table name (`sales.customer`), then the
    profile's pinned schema, then the catalogue. Two candidates and no answer is a
    `user_error` naming both: asking is cheaper than reading the wrong table.
    `ask=False` is for internal probes, which must degrade to the old fallback
    instead of failing a whole walk.
    """
    _, prefixed = split_qualified(table, schema)
    chosen = prefixed or schema or (profile.get("config") or {}).get("schema") or None
    if chosen:
        return chosen
    candidates = table_schemas(profile, connection, table)
    if len(candidates) == 1:
        return candidates[0]
    if len(candidates) > 1 and ask:
        raise ambiguous_schema(table, candidates, schema_sizes(profile, connection, candidates))
    return None


def scan_schema(profile: dict, connection, schema: str | None) -> str | None:
    """Which schema a whole-schema read (foreign keys) must use.

    The same rule as `pick_schema`, one level up: a named or pinned schema wins,
    a source with exactly one schema holding tables answers itself, and a source
    with several asks. Before this, the read quietly defaulted to `public` and
    every foreign key of every other schema was silently absent from the graph.
    """
    kind = profile.get("kind")
    config = profile.get("config") or {}
    chosen = schema or config.get("schema") or None
    if chosen:
        return chosen
    if kind == "sqlite":
        return None
    if kind in ORACLE_LIKE:
        # Oracle/Dameng have no schema list to offer here: the owner is the user.
        return None
    if kind == "mysql":
        database = config.get("database")
        return str(database) if database else None
    if kind not in PG_LIKE:
        return None
    candidates = user_schemas(profile, connection)
    if len(candidates) == 1:
        return candidates[0]
    if len(candidates) > 1:
        listed = _listed_with_sizes(candidates, schema_sizes(profile, connection, candidates))
        raise DbError(
            "user_error",
            f"this call did not name a schema, and {len(candidates)} schemas hold tables: {listed}",
            f"ask which schema to read the foreign keys from, then pass it as 'schema'; "
            f"configured: {listed}",
        )
    return None


def user_schemas(profile: dict, connection) -> list[str]:
    """The schemas that hold at least one table.

    `information_schema.schemata` is not the right list: measured on a sample
    openGauss cluster it reports 17 schemas, of which `blockchain`, `cstore`,
    `snapshot`, `sqladvisor` and friends hold nothing at all, so "this source has
    one schema" would never be true and every call would ask a pointless question.
    Listing the schemas that actually hold a table describes the choices the
    caller can pick from, and it is the same list `list_tables` shows.

    The engine's own schemas are *not* filtered out here on purpose: `db4ai`,
    `dbe_perf` and `pg_catalog` really do hold tables, `list_tables` deliberately
    lists them, and a schema the catalogue cannot show is one the caller cannot
    name. Filtering them would also split this list from that one.
    """
    if profile.get("kind") not in PG_LIKE:
        return []
    cursor = connection.cursor()
    try:
        cursor.execute(
            "select distinct table_schema from information_schema.tables "
            "where table_schema not in ('pg_catalog','information_schema') "
            "and table_schema not like 'pg\\_%' "
            "order by table_schema"
        )
        return [str(row[0]) for row in cursor.fetchall() if row and row[0]]
    except Exception:  # noqa: BLE001 - a catalogue that cannot answer
        return []
    finally:
        cursor.close()


def _limit_clause(kind: str, limit: int) -> str:
    if kind in ORACLE_LIKE:
        return f" FETCH FIRST {int(limit)} ROWS ONLY"
    return f" LIMIT {int(limit)}"


# --------------------------------------------------------------------------- #
# connections


def _connect_timeout_seconds(timeout_ms: int | None) -> int:
    """Driver connect timeouts are whole seconds; never pass 0 (that means 'forever').

    The value comes from the single source in `catalog-limits.json` (overridable
    in settings.json). Callers that do not care pass None, which uses the default.
    """
    if timeout_ms is None:
        try:
            timeout_ms = store.catalog_limits().get("connectTimeoutMs")
        except Exception:  # noqa: BLE001 - a broken settings file must not block a connect
            timeout_ms = None
    try:
        value = int(timeout_ms)
    except (TypeError, ValueError):
        value = 10_000
    return max(1, (value + 999) // 1000)


def _connect_timeout_hint(seconds: int) -> str:
    """The hint carried by a connection that really did time out, naming the limit.

    A socket that accepts but never answers used to look like a hung plugin with
    no way out. The failure now says how long the driver waited and where to
    change it, in the panel's language (Chinese) and English for log readers.
    """
    return (
        f"连接超时（{seconds} 秒），可在设置里调整 / "
        f"connection timed out after {seconds}s; raise catalog.connectTimeoutMs in settings"
    )


# Wording a driver uses when the socket never answered. Everything else — a
# refused port, a reset, a wrong password — is a different problem.
_TIMEOUT_WORDS = (
    "timeout",
    "timed out",
    "time out",
    "does not answer",
    "did not answer",
    "etimedout",
    "connect timeout",
)


def _looks_like_timeout(error: object) -> bool:
    text = str(error or "").lower()
    return bool(text) and any(word in text for word in _TIMEOUT_WORDS)


def _connect_failure_hint(error: object, seconds: int) -> str:
    """The hint for a failed connection — "timeout" only when it was one.

    The timeout hint used to be attached to every driver exception, so a refused
    port or a wrong password came back advising "raise catalog.connectTimeoutMs",
    advice that cannot fix either and sends the reader down the wrong path. The
    adjustable limit is named only for a real timeout; anything else says what
    kind of failure it was.
    """
    if _looks_like_timeout(error):
        return _connect_timeout_hint(seconds)
    return (
        "服务器拒绝连接或握手失败，请检查主机、端口、库名与凭据 / "
        "the connection was refused or the handshake failed; check host, port, database and credentials"
    )


# A blocked socket read cannot be interrupted from Python, so an attempt the
# caller stopped waiting for has to be abandoned — the thread stays alive until
# its driver finally gives up. That is tolerable once; it is not tolerable as an
# unbounded habit, because each one holds a socket and a driver's buffers until
# the network stack or the server decides otherwise. So abandoned attempts are
# counted, capped, and made to clean up after themselves: a connection that
# arrives after the caller left is closed by the thread that obtained it.
#
# The cap is per datasource, not per process. A single unreachable host can burn
# through any process-wide budget on its own, and the failure it causes would then
# be "another source cannot connect either" — the opposite of what a cap should do.
ABANDONED_CONNECT_LIMIT = 8

_abandoned_lock = threading.Lock()
_abandoned_threads: dict[int, tuple[threading.Thread, str | None]] = {}
_abandoned_total = 0


def abandoned_connect_snapshot() -> dict:
    """How many abandoned attempts are still running, and how many there ever were.

    `unfinished` is live state of this process; `total` counts every abandonment
    since it started. The diagnostics page reads the persisted form of the same
    two numbers (`store.connect_health`), because the panel is a different process.
    """
    with _abandoned_lock:
        return {"unfinished": _prune_abandoned_locked(), "total": _abandoned_total}


def _prune_abandoned_locked() -> int:
    """Forget the abandoned threads that have meanwhile finished; return the count."""
    for ident, (thread, _) in list(_abandoned_threads.items()):
        if not thread.is_alive():
            _abandoned_threads.pop(ident, None)
    return len(_abandoned_threads)


def _unfinished_for(datasource: str | None) -> int:
    """How many abandoned attempts this datasource already has outstanding.

    The persisted trail is the authority, so a `bundle_cli.py` child and the MCP
    server count against the same per-source budget. The in-process registry is the
    fallback for the case where the runtime directory is unreadable — a cap must
    never be the reason a connect fails with a filesystem error.
    """
    try:
        return store.connect_attempts_for(datasource)
    except Exception:  # noqa: BLE001 - see the docstring: fall back, never fail here
        with _abandoned_lock:
            _prune_abandoned_locked()
            return sum(1 for _, name in _abandoned_threads.values() if name == datasource)


# A source that just timed out is very likely to time out again: the panel's own
# retry button, a scene walk over several tables, or a burst of tool calls would
# each open a fresh thread and wait out the full deadline for the same answer.
# For a short window the failure is returned immediately instead, with the time
# left, and no thread is started. The window is per datasource and in-process: it
# is a hint about a host that just failed to answer, not shared state.
_connect_cooldown: dict[str, tuple[float, str, str]] = {}
_cooldown_lock = threading.Lock()


def _cooldown_seconds() -> float:
    """How long a timed-out datasource is remembered as unreachable, in seconds."""
    try:
        milliseconds = store.catalog_limits().get("connectCooldownMs")
    except Exception:  # noqa: BLE001 - a broken settings file must not block a connect
        milliseconds = None
    try:
        value = int(milliseconds)
    except (TypeError, ValueError):
        value = 15_000
    return max(0, value) / 1000.0


def _cooling_down(datasource: str | None) -> "DbError | None":
    """The immediate failure to return while a datasource is in its cooldown."""
    if not datasource:
        return None
    with _cooldown_lock:
        entry = _connect_cooldown.get(datasource)
        if entry is None:
            return None
        until, message, hint = entry
        remaining = until - time.monotonic()
        if remaining <= 0:
            # The window is over: the next attempt is a real one again.
            _connect_cooldown.pop(datasource, None)
            return None
    seconds = max(1, int(remaining) + (0 if remaining == int(remaining) else 1))
    return DbError(
        "db_error",
        f"{message} · {seconds} 秒后可重试 / retry in about {seconds}s",
        hint,
    )


def _start_cooldown(datasource: str | None, message: str, hint: str) -> None:
    """Remember a datasource that just failed to answer, for the cooldown window."""
    if not datasource:
        return
    seconds = _cooldown_seconds()
    if seconds <= 0:
        return
    with _cooldown_lock:
        _connect_cooldown[datasource] = (time.monotonic() + seconds, message, hint)


def forget_connect_cooldown(datasource: str | None = None) -> None:
    """Drop the cooldown for one datasource, or for all of them.

    Called when a connect succeeds and by the tests; the panel's restart button does
    not need it because a restart is a new process with an empty window.
    """
    with _cooldown_lock:
        if datasource is None:
            _connect_cooldown.clear()
        else:
            _connect_cooldown.pop(datasource, None)


def _abandoned_limit_hint() -> str:
    return (
        "等这些尝试自己超时，或在面板里重启 MCP 服务 / "
        "wait for them to time out, or restart the MCP server in the panel"
    )


def _close_quietly(value) -> bool:
    """Close a connection that arrived after its caller had already given up.

    A driver returns `(connection, close)`; some helpers return a bare connection.
    Either way the object is the only handle on a live socket, and nobody else
    knows it exists, so this is the last place it can be released.
    """
    close = None
    if isinstance(value, tuple) and len(value) == 2 and callable(value[1]):
        close = value[1]
    elif callable(getattr(value, "close", None)):
        close = value.close
    if close is None:
        return False
    try:
        close()
    except Exception:  # noqa: BLE001 - the attempt is already lost; nobody is left to tell
        return False
    return True


def _finish_attempt(box: dict) -> None:
    """Run at the end of the connect thread, kept or abandoned.

    The lock is what makes "did the caller give up on me?" answerable: the caller
    registers an abandonment under the same lock this reads `done`/`abandoned`
    under, so either it sees the result in `box`, or this thread sees that it was
    abandoned and closes what it got.
    """
    with _abandoned_lock:
        box["done"] = True
        registered = _abandoned_threads.pop(threading.get_ident(), None) is not None
        token = box.pop("token", None)
    if token:
        # The persisted trail is what the panel reads; clear the entry now that
        # nothing is holding that socket any more.
        store.note_connect_finished(token)
    if registered:
        value = box.get("value")
        if value is not None:
            _close_quietly(value)


def _with_connect_deadline(open_connection, seconds: int, datasource: str | None = None):
    """Run one driver connect under a hard deadline, whatever the driver honours.

    A driver's own `connect_timeout` only bounds the TCP handshake. A server that
    accepts the socket and then never speaks leaves the driver blocked in its
    *read* — psycopg reports "connection timeout expired", but pymysql, oracledb
    and py_opengauss simply wait out their own internal default. A manual probe
    against a black-hole server measured 10 seconds for those three with a 2
    second deadline asked for.

    So the deadline is enforced here instead of trusted: the connect runs on a
    daemon thread and, if it has not returned in time, the caller raises. The
    thread is abandoned, but not silently: it is counted (per datasource, with a
    cap, and reported), and when its driver finally answers, it closes the
    connection itself — a socket nobody can use must not stay open on the server.

    A datasource that just timed out is failed immediately for the cooldown window
    instead of waiting out the deadline again, and that path starts no thread.
    """
    global _abandoned_total

    cooling = _cooling_down(datasource)
    if cooling is not None:
        raise cooling

    limit = ABANDONED_CONNECT_LIMIT
    unfinished = _unfinished_for(datasource)
    if unfinished >= limit:
        # Refusing here is the point of the cap: opening a ninth thread would not
        # answer any faster, it would only add another socket nobody is reading.
        # It is per datasource, so one unreachable host cannot stop another one.
        where = f"对 {datasource} " if datasource else ""
        raise DbError(
            "db_error",
            f"{where}有 {unfinished} 个连接尝试仍未结束（上限 {limit}）/ "
            f"{unfinished} connection attempts are still unfinished (limit {limit})",
            _abandoned_limit_hint(),
        )

    box: dict = {"abandoned": False, "done": False}

    def run():
        try:
            box["value"] = open_connection()
        except BaseException as error:  # noqa: BLE001 - re-raised in the caller when it is still waiting
            box["error"] = error
        finally:
            _finish_attempt(box)

    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    thread.join(timeout=max(1, seconds) + 0.5)
    with _abandoned_lock:
        finished = box.get("done") is True
        if not finished:
            # Register the abandonment and its persisted id together: the thread
            # may finish the moment this lock is released, and it must find the
            # token it is supposed to clear.
            box["abandoned"] = True
            _abandoned_threads[thread.ident] = (thread, datasource)
            _abandoned_total += 1
            box["token"] = store.note_connect_abandoned(seconds, datasource)
    if not finished:
        message = f"the connection did not answer within {seconds}s"
        hint = _connect_timeout_hint(seconds)
        _start_cooldown(datasource, message, hint)
        raise DbError("db_error", message, hint)
    if "error" in box:
        raise box["error"]
    return box["value"]


def connect(profile: dict, password: str | None, timeout_ms: int | None = None):
    """Open one connection for `profile`. Returns (connection, close-callable).

    `timeout_ms` is a connect deadline, not a statement deadline — it bounds a
    socket that accepts but never answers. Every socket driver gets it in its
    native unit (whole seconds) and also runs under `_with_connect_deadline`:
    only PostgreSQL's driver turns its own `connect_timeout` into a bound on the
    handshake *read*, and the wrapper is what makes the deadline true for the
    others too — as well as the one place where the per-source cap and the
    cooldown after a timeout can be applied. SQLite opens a file, so it has
    neither a connect timeout nor a place in that bookkeeping.
    """
    kind = profile.get("kind")
    config = profile.get("config") or {}
    seconds = _connect_timeout_seconds(timeout_ms)
    # The cap and the cooldown are per datasource, so every driver below is told
    # which one it is trying to reach.
    datasource = store._source_key(profile)
    if kind == "sqlite":
        result = _connect_sqlite(profile, config)
    elif kind == "postgres":
        result = _with_connect_deadline(
            lambda: _connect_postgres(profile, config, password, seconds), seconds, datasource
        )
    elif kind == "gauss":
        result = _with_connect_deadline(
            lambda: _connect_gauss(profile, config, password, seconds), seconds, datasource
        )
    elif kind == "mysql":
        result = _with_connect_deadline(
            lambda: _connect_mysql(profile, config, password, seconds), seconds, datasource
        )
    elif kind == "oracle":
        result = _with_connect_deadline(
            lambda: _connect_oracle(profile, config, password, seconds), seconds, datasource
        )
    elif kind == "dameng":
        result = _with_connect_deadline(
            lambda: _connect_dameng(profile, config, password, seconds), seconds, datasource
        )
    else:
        raise DbError("user_error", f"unsupported datasource kind: {kind}")
    # It answered, so any window that was open on it is over.
    forget_connect_cooldown(datasource)
    return result


def _connect_sqlite(profile: dict, config: dict):
    path = config.get("file")
    if not path:
        raise DbError("user_error", "this SQLite datasource has no file path")
    target = Path(str(path)).expanduser()
    if not target.exists():
        raise DbError("db_error", f"SQLite file not found: {target}")
    timeout = float(config.get("busyTimeoutMs") or 5000) / 1000.0
    if profile.get("readOnly"):
        uri = target.resolve().as_uri() + "?mode=ro"
        connection = sqlite3.connect(uri, uri=True, timeout=timeout)
    else:
        connection = sqlite3.connect(str(target), timeout=timeout)
    return connection, connection.close


# --------------------------------------------------------------------------- #
# statement timeout

# SQLSTATE for "query_canceled": what PostgreSQL (and openGauss) reports when a
# statement timeout fired. Any other SQLSTATE the server sends back is a SQL
# error, so a known one settles the question without reading any prose.
TIMEOUT_SQLSTATES = frozenset({"57014"})

# SQLSTATEs that say nothing specific, where the prose is still worth reading.
GENERIC_SQLSTATES = frozenset({"HY000", "XX000"})

# SQLSTATE classes that mean "the server interfered", including every way a
# statement gets cancelled. A genuine timeout arrives here (`57014`), and so do
# the neighbouring codes an engine may use instead, so a code from this class is
# never allowed to *deny* a timeout on its own: the prose decides.
OPERATOR_INTERVENTION_CLASS = "57"

# Error numbers MySQL uses when the *server* stopped the statement. `args[0]` of
# a PyMySQL error is the number; its SQLSTATE is often absent for these.
TIMEOUT_ERRNOS = frozenset(
    {
        3024,  # ER_QUERY_TIMEOUT: max_execution_time exceeded
        1317,  # ER_QUERY_INTERRUPTED: the statement was killed
    }
)

# Driver exception classes that mean a deadline elapsed. psycopg3 raises
# `ConnectionTimeout` with no SQLSTATE at all, so the type is all there is.
TIMEOUT_TYPE_MARKERS = (
    "QueryCanceled",
    "ConnectionTimeout",
    "ConnectTimeout",
    "StatementTimeout",
    "QueryTimeout",
)

# Driver messages that mean "the server stopped this because it ran too long".
# Every engine words it differently and some of them (SQLite, Oracle) only have
# prose, so the check still needs a list.
TIMEOUT_MARKERS = (
    "timeout",
    "timed out",
    "canceling statement",
    "interrupted",
    "max_execution_time",
    "max_statement_time",
    "ora-01013",
    "ora-12170",
    "请求执行超时",  # Dameng: [CODE:-608] — the only wording the driver gives
)

# A DSN echoed into an error message. py_opengauss appends the whole connection
# string to *every* diagnostic, and its `?[connect_timeout]=10` is the only
# "timeout" a syntax error or a bad column is ever accompanied by. Scrubbing it
# (and any `keyword=value` connection option) keeps the prose matching honest.
_DSN_ECHO = re.compile(r"[a-z][a-z0-9+.\-]*://\S+", re.IGNORECASE)
_CONNECT_OPTION = re.compile(r"\b\w*timeout\w*\s*=\s*[^\s,;)\]]+", re.IGNORECASE)


def _sqlstate_of(error: BaseException) -> str | None:
    """The five-character SQLSTATE a driver attached, if it attached one."""
    for name in ("sqlstate", "code"):
        value = getattr(error, name, None)
        if isinstance(value, str):
            text = value.strip().upper()
            if len(text) == 5 and text.isalnum():
                return text
    return None


def _error_number_of(error: BaseException) -> int | None:
    args = getattr(error, "args", ())
    if args and isinstance(args[0], int) and not isinstance(args[0], bool):
        return int(args[0])
    return None


def _prose_of(error: BaseException) -> str:
    """`str(error)` with the connection echo removed."""
    text = _DSN_ECHO.sub(" ", str(error))
    return _CONNECT_OPTION.sub(" ", text).lower()


def _is_timeout(error: BaseException) -> bool:
    """Did this driver exception mean the statement ran past its deadline?

    Checked strongest evidence first, because the drivers disagree on what they
    supply: a SQLSTATE (PostgreSQL, openGauss), an error number (MySQL), only a
    class name (psycopg3's `ConnectionTimeout`), or only prose (Oracle, SQLite).
    Prose is the last resort and is always matched against a scrubbed string, so
    a DSN echoed by the driver cannot masquerade as a timeout.
    """
    sqlstate = _sqlstate_of(error)
    if sqlstate in TIMEOUT_SQLSTATES:
        return True
    # A MySQL timeout errno is checked before a non-timeout SQLSTATE: PyMySQL
    # reports the generic "HY000" alongside 3024/1317, and the number is the
    # specific answer.
    if _error_number_of(error) in TIMEOUT_ERRNOS:
        return True
    type_names = [cls.__name__ for cls in type(error).__mro__]
    if any(marker in name for name in type_names for marker in TIMEOUT_TYPE_MARKERS):
        return True
    if sqlstate is not None and sqlstate not in GENERIC_SQLSTATES:
        # A specific SQLSTATE settles it — unless it belongs to the operator
        # intervention class, where the code alone does not separate a timeout
        # from a cancelled connection. Anything else the server named is a SQL
        # error. Decisive on purpose: py_opengauss echoes the failing statement,
        # so a query that merely mentions a `timeout` column would otherwise
        # read as a timeout once the DSN is scrubbed.
        if not sqlstate.startswith(OPERATOR_INTERVENTION_CLASS):
            return False
    prose = _prose_of(error)
    return any(marker in prose for marker in TIMEOUT_MARKERS)


def _timeout_error(kind: str, error: BaseException, limit_ms: int | None = None) -> DbError:
    # The message has to name the limit that actually fired. A refresh lowers it
    # for one table, so reporting the module default would tell the caller to
    # narrow a query that had 50ms rather than the 30s it prints.
    millis = STATEMENT_TIMEOUT_MS if limit_ms is None else int(limit_ms)
    seconds = millis / 1000.0
    return DbError(
        "timeout",
        f"the statement ran longer than {seconds:g}s and was stopped: {error}",
        "narrow the query (a WHERE clause, a smaller LIMIT, fewer columns) or raise "
        "DB_MCP_STATEMENT_TIMEOUT_MS; 0 turns the limit off",
    )


# SQLite keeps its deadline on a progress handler, and a handler outlives the
# call that installed it: `describe_table(timeout_ms=50)` used to leave an
# absolute instant behind, so the *next* statement on that connection was
# interrupted the moment it started. The refresh reuses one connection for
# every table, so that leak failed the table after the slow one for no reason.
#
# `sqlite3.Connection` accepts neither attributes nor weak references, so the
# per-call limit travels in this table, keyed by the connection's identity and
# removed by whoever armed it.
#
# The key alone is not enough: `id()` is only unique among the objects alive at
# that moment, and CPython hands a freed address straight back to the next
# connection. A slice left behind by a connection nobody closed would then be
# read as the *new* connection's budget — measured on CI as
# `the statement ran longer than 0.4s` from a test that never asked for one. The
# entry therefore carries the connection object and is only honoured while that
# object is still the one being asked about; a recycled address cannot inherit
# it, because the check is identity, not equality.
_SQLITE_DEADLINES: dict[int, tuple[object, float, int]] = {}
_SQLITE_DEADLINE_LOCK = threading.Lock()


def _sqlite_guard(deadline: float):
    def guard() -> int:
        return 1 if time.monotonic() > deadline else 0

    return guard


def _recorded_sqlite_deadline(connection) -> tuple[float, int] | None:
    """The slice recorded for THIS connection, if one is still pending."""
    with _SQLITE_DEADLINE_LOCK:
        entry = _SQLITE_DEADLINES.get(id(connection))
    if entry is None or entry[0] is not connection:
        return None
    return entry[1], entry[2]


def _take_sqlite_deadline(connection) -> tuple[float, int] | None:
    """Read and forget: a recorded slice bounds the one statement that follows."""
    with _SQLITE_DEADLINE_LOCK:
        entry = _SQLITE_DEADLINES.pop(id(connection), None)
    if entry is None or entry[0] is not connection:
        # A stale entry for a recycled address; it was never this connection's.
        return None
    return entry[1], entry[2]


def _arm_sqlite_timeout(connection) -> int | None:
    """Interrupt a SQLite statement that runs past the limit.

    SQLite has no server-side timeout, but it calls a progress handler every N
    virtual-machine steps and stops the statement when the handler returns
    non-zero. That is the only way to bound a runaway query without a second
    thread.

    A per-call deadline recorded by `set_statement_timeout` wins over the
    module default: re-arming with the default here is what silently widened a
    50ms slice back to 30s.

    Returns the limit it armed, in milliseconds, so a timeout can name the
    number that actually fired.
    """
    recorded = _take_sqlite_deadline(connection)
    if recorded is not None:
        deadline, limit = recorded
    elif STATEMENT_TIMEOUT_MS > 0:
        limit = STATEMENT_TIMEOUT_MS
        deadline = time.monotonic() + limit / 1000.0
    else:
        return None
    if not hasattr(connection, "set_progress_handler"):
        return None
    connection.set_progress_handler(_sqlite_guard(deadline), 10_000)
    return limit


def _disarm_sqlite_timeout(connection) -> None:
    with _SQLITE_DEADLINE_LOCK:
        _SQLITE_DEADLINES.pop(id(connection), None)
    if not hasattr(connection, "set_progress_handler"):
        return
    try:
        connection.set_progress_handler(None, 0)
    except Exception:  # noqa: BLE001 - a closed connection needs no cleanup
        pass


def set_statement_timeout(profile: dict, connection, timeout_ms: int | None) -> None:
    """Bound the *next* statement with a per-call deadline, natively per engine.

    The module-global `STATEMENT_TIMEOUT_MS` is set at connect time, but a refresh
    only has a slice of the whole-run budget for any one table. This lowers the
    driver's own limit for that call, so a hang is actually interrupted rather
    than merely noticed afterwards. Failures are swallowed on purpose: an older
    server that refuses a setting still keeps the connect-time limit set by
    `STATEMENT_TIMEOUT_MS`, and the caller still stops waiting after this slice.
    """
    if timeout_ms is None or timeout_ms <= 0:
        return
    kind = profile.get("kind")
    limit = int(timeout_ms)
    try:
        if kind == "sqlite":
            # Record it, then install a handler that reads it. Recording first
            # means `_arm_sqlite_timeout` (which `execute_sql` calls) re-arms
            # with this slice instead of widening it back to the default, and
            # that whoever arms it can forget it again in `_disarm`.
            if hasattr(connection, "set_progress_handler"):
                deadline = time.monotonic() + limit / 1000.0
                with _SQLITE_DEADLINE_LOCK:
                    _SQLITE_DEADLINES[id(connection)] = (connection, deadline, limit)
                connection.set_progress_handler(_sqlite_guard(deadline), 10_000)
        elif kind in ("postgres", "gauss"):
            with connection.cursor() as cursor:
                cursor.execute(f"SET statement_timeout = {limit}")
        elif kind == "mysql":
            with connection.cursor() as cursor:
                cursor.execute(f"SET SESSION max_execution_time = {limit}")
        elif kind == "oracle":
            if hasattr(connection, "call_timeout"):
                connection.call_timeout = limit
    except Exception:  # noqa: BLE001 - the connect-time limit stays in force
        pass


PG_SSL_MODES = ("disable", "allow", "prefer", "require", "verify-ca", "verify-full")
MYSQL_SSL_MODES = (
    "disable",
    "preferred",
    "required",
    "verify_ca",
    "verify_identity",
)


def _pg_sslmode(config: dict) -> str | None:
    """The `sslmode` to hand psycopg, or None to let it keep its default.

    psycopg already defaults to `prefer`, so an unset field stays unset rather
    than being written out — that keeps the behaviour of a source saved before
    the field existed.
    """
    value = str(config.get("sslMode") or "").strip().lower()
    if not value:
        return None
    if value in PG_SSL_MODES:
        return value
    # DBeaver also writes the MySQL spelling into PostgreSQL sources that were
    # copied from a MySQL connection; map the two that have a clear equivalent.
    if value in ("required",):
        return "require"
    if value in ("verify_ca",):
        return "verify-ca"
    if value in ("verify_identity", "verify_identity_full"):
        return "verify-full"
    return None


def _mysql_charset(config: dict) -> str:
    """The `charset` argument PyMySQL accepts, for whatever the source carries.

    PyMySQL resolves its charset through `pymysql.charset.charset_by_name`, which
    knows MySQL's own protocol names (`utf8mb4`, `latin1`) and nothing else. A
    JDBC URL spells the same intent `UTF-8` or `utf8`, and handing that straight
    to the driver does not fall back to a default — it raises `AttributeError:
    'NoneType' object has no attribute 'encoding'` while connecting, so a source
    carrying an ordinary `characterEncoding=UTF-8` failed to connect at all.

    The Java names are mapped to the MySQL equivalents here; an unknown name is
    left for the driver's default rather than guessed at.
    """
    value = str(config.get("charset") or "").strip()
    if not value:
        return "utf8mb4"
    folded = value.lower().replace("_", "-")
    aliases = {
        "utf-8": "utf8mb4",
        "utf8": "utf8mb4",
        "utf8mb4": "utf8mb4",
        "utf8mb3": "utf8mb3",
        "utf-16": "utf16",
        "utf16": "utf16",
        "iso-8859-1": "latin1",
        "latin-1": "latin1",
        "latin1": "latin1",
        "windows-1252": "cp1252",
        "cp1252": "cp1252",
        "us-ascii": "ascii",
        "ascii": "ascii",
        "gbk": "gbk",
        "gb18030": "gb18030",
        "big5": "big5",
    }
    if folded in aliases:
        return aliases[folded]
    try:
        # PyMySQL is imported inside the connect path, so it is not a module-level
        # name here either.
        import pymysql.charset

        return pymysql.charset.charset_by_name(value).name
    except Exception:  # noqa: BLE001 - an unknown name is not worth failing on
        return "utf8mb4"


def _mysql_tls(config: dict) -> dict:
    """Keyword arguments that decide TLS for PyMySQL.

    PyMySQL 2.x negotiates TLS whenever the server offers it, so *not* passing
    anything is already `prefer` — that is why the earlier version of this
    function was wrong: `disable` returned None, which left the driver doing
    opportunistic TLS, and a source that said `disable` was still encrypted.

    Three shapes come back: `{}` for the driver default, `{"ssl_disabled": True}`
    to refuse TLS outright, and `{"ssl": context}` for the levels that pin a
    verification mode. `allow` means "plaintext first", which PyMySQL cannot do
    — it has no fallback — so it maps to plaintext rather than to TLS.
    """
    value = str(config.get("sslMode") or "").strip().lower()
    if value in ("disable", "disabled", "allow"):
        return {"ssl_disabled": True}
    if not value or value in ("preferred", "prefer"):
        return {}
    if value in ("required", "require"):
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
        return {"ssl": context}
    if value in ("verify_ca", "verify-ca"):
        context = ssl.create_default_context()
        context.check_hostname = False
        context.verify_mode = ssl.CERT_REQUIRED
        return {"ssl": context}
    if value in ("verify_identity", "verify-identity", "verify-full", "verify_full"):
        context = ssl.create_default_context()
        context.check_hostname = True
        context.verify_mode = ssl.CERT_REQUIRED
        return {"ssl": context}
    return {}


def _pg_options(profile: dict) -> str | None:
    """`options` for libpq: the read-only switch and the statement timeout.

    Both are session settings, so they have to be on the connection itself —
    psycopg has no per-cursor timeout, and setting it after connect leaves a
    window where the first statement is unbounded.
    """
    parts = []
    if profile.get("readOnly"):
        parts.append("-c default_transaction_read_only=on")
    if STATEMENT_TIMEOUT_MS > 0:
        parts.append(f"-c statement_timeout={STATEMENT_TIMEOUT_MS}")
    return " ".join(parts) or None


def _connect_postgres(profile: dict, config: dict, password: str | None, connect_seconds: int = 10):
    try:
        import psycopg
    except ImportError as error:  # pragma: no cover - environment problem
        raise DbError("infra_error", f"psycopg is not installed: {error}", "run the plugin's Python setup again")
    options = _pg_options(profile)
    sslmode = _pg_sslmode(config)
    try:
        connection = psycopg.connect(
            host=config.get("host") or "localhost",
            port=int(config.get("port") or 5432),
            dbname=config.get("database") or None,
            user=config.get("user") or None,
            password=password,
            connect_timeout=connect_seconds,
            options=options,
            application_name=config.get("applicationName") or "dsh-db-mcp",
            **({"sslmode": sslmode} if sslmode else {}),
        )
    except Exception as error:  # noqa: BLE001 - driver specific exception types
        raise DbError("db_error", f"PostgreSQL connection failed: {error}", _connect_failure_hint(error, connect_seconds))
    return connection, connection.close


def _host_list(config: dict) -> list[tuple[str, int]]:
    """Hosts to try, in order. `hosts` wins over `host`, and a comma list works too.

    openGauss clusters are usually given as three addresses with
    `targetServerType=master`, so the shape has to survive the trip from the URL.
    """
    default_port = int(config.get("port") or 5432)
    entries: list[tuple[str, int]] = []
    declared = config.get("hosts")
    if isinstance(declared, list):
        for item in declared:
            if isinstance(item, dict) and item.get("host"):
                entries.append((str(item["host"]), int(item.get("port") or default_port)))
            elif isinstance(item, str) and item.strip():
                entries.append((item.strip(), default_port))
    if not entries:
        for piece in str(config.get("host") or "localhost").split(","):
            piece = piece.strip()
            if not piece:
                continue
            host, _, maybe_port = piece.rpartition(":")
            if host and maybe_port.isdigit():
                entries.append((host, int(maybe_port)))
            else:
                entries.append((piece, default_port))
    return entries or [("localhost", default_port)]


_IRI_UNSAFE_USERINFO = (":", "@", "/", "%", ",", "?", "#", ";", " ")


def _gauss_iri(config: dict, password: str | None = None) -> str:
    """The IRI handed to py_opengauss — hosts and database, normally no credentials.

    `py_opengauss.iri.parse` does *not* percent-decode what it reads: `ri.split`
    re-quotes the password field and `structure` unescapes it only once, so the
    net effect is that `quote(password)` arrives at the server verbatim
    (`p@ss#w/ord` → `p%40ss%23w%2Ford` → `AuthenticationSpecificationError`).
    Credentials therefore travel as keyword arguments to `py_opengauss.open`,
    which merges them over the parsed IRI and never re-parses them — see
    `_connect_gauss`. Nothing here may encode the password.

    Userinfo is only embedded when both the user and the (non-empty) password
    are free of IRI syntax characters (`:` separates user from password, `@`
    ends the userinfo, `/` starts the path, `%` would be read as an escape, `,`
    separates hosts and `?`/`#` start settings). Otherwise it is left out
    entirely and the keyword path supplies both — which it always does anyway,
    so the embedded form is only a convenience, never the carrier.
    """
    authority = ",".join(f"{host}:{port}" for host, port in _host_list(config))
    database = str(config.get("database") or "")
    # Not quote()d either: the driver keeps the path verbatim, so encoding a
    # name would only invent a database called "%E4%B8%AD..." on the server.
    user = str(config.get("user") or "")
    secret = password or ""
    credentials = ""
    if user and secret and not any(char in user + secret for char in _IRI_UNSAFE_USERINFO):
        credentials = f"{user}:{secret}@"
    return f"opengauss://{credentials}{authority}/{database}"


def _ssl_shim() -> None:
    """Give py_opengauss back `ssl.wrap_socket`, which Python 3.12 removed.

    The shim has to switch certificate checking off explicitly: `wrap_socket`
    defaulted to CERT_NONE, while PROTOCOL_TLS_CLIENT defaults to verifying, so a
    naive replacement would fail every TLS handshake against these servers.
    """
    if hasattr(ssl, "wrap_socket"):
        return

    def wrap_socket(
        sock,
        keyfile=None,
        certfile=None,
        server_side=False,
        cert_reqs=ssl.CERT_NONE,
        ssl_version=None,
        ca_certs=None,
        do_handshake_on_connect=True,
        suppress_ragged_eofs=True,
        ciphers=None,
    ):
        protocol = ssl.PROTOCOL_TLS_SERVER if server_side else ssl.PROTOCOL_TLS_CLIENT
        context = ssl.SSLContext(protocol)
        context.check_hostname = False
        context.verify_mode = cert_reqs if cert_reqs is not None else ssl.CERT_NONE
        if certfile:
            context.load_cert_chain(certfile, keyfile)
        if ca_certs:
            context.load_verify_locations(ca_certs)
        if ciphers:
            context.set_ciphers(ciphers)
        return context.wrap_socket(
            sock,
            server_side=server_side,
            do_handshake_on_connect=do_handshake_on_connect,
            suppress_ragged_eofs=suppress_ragged_eofs,
        )

    ssl.wrap_socket = wrap_socket


def _gauss_command_tag(result):
    """Tell py_opengauss' two result shapes apart: `(is_command, count)`.

    `Statement.__call__` in `py_opengauss/driver/pq3.py` returns two different
    things, and they must not be confused:

        no result set  ->  a two-item tuple `(command tag, count)`
                           ('UPDATE', 1), ('UPDATE', 0), ('CREATE TABLE', None)
        result set     ->  a `list` of row tuples

    So the distinction is the *top-level container*, not the element type: a
    read's rows are tuples as well, but the read itself comes back as a list.
    Reading it off the shape rather than off the SQL is deliberate — the tag is
    what the server actually executed, and a statement can change plan between
    the parse we saw and the one the server ran.

    The tag's count is the number of rows the statement touched, or `None` when
    the tag carries no count (`CREATE TABLE`, `DROP TABLE`). A count that is not
    an integer is treated as "no count" rather than guessed at.
    """
    if isinstance(result, tuple) and len(result) == 2 and isinstance(result[0], str):
        count = result[1]
        if isinstance(count, bool) or not isinstance(count, (int, type(None))):
            return True, None
        return True, count
    return False, None


class _GaussCursor:
    """A DB-API cursor over py_opengauss' native statement API.

    py_opengauss 1.3.x ships its DB-API module with a TabError, so
    `connection.cursor()` does not exist on the connection `open()` returns. What
    does work is `connection.prepare(sql)(*params)`.

    `prepare` sends the statement to the server as written, and the server only
    binds `$1, $2 …`, so the `%s` placeholders the rest of this module emits are
    rewritten here. A statement whose `%s` count does not match the parameters is
    passed through untouched, because that shape is not ours to guess at.
    """

    def __init__(self, connection):
        self._connection = connection
        self._rows: list = []
        self._index = 0
        self.description = None
        self.rowcount = -1

    @staticmethod
    def _rewrite(sql: str, count: int) -> str:
        if count <= 0:
            return sql
        parts = sql.split("%s")
        if len(parts) - 1 != count:
            return sql
        out = parts[0]
        for index, piece in enumerate(parts[1:], start=1):
            out += f"${index}" + piece
        return out

    def execute(self, sql: str, params=()):
        values = tuple(params or ())
        statement = self._connection.prepare(self._rewrite(sql, len(values)))
        result = statement(*values)
        names = list(getattr(statement, "column_names", None) or [])
        is_command, affected = _gauss_command_tag(result)
        self._index = 0
        if is_command:
            # A write has no result set: `_rows` stays empty so nothing reads a
            # counter as a row, and `rowcount` carries the tag's own count.
            # `-1` means "the tag had no count", which `_affected_rows` turns
            # into no `affectedRows` at all rather than a made-up zero.
            self._rows = []
            self.rowcount = -1 if affected is None else affected
        else:
            self._rows = list(result or [])
            self.rowcount = len(self._rows)
        self.description = (
            [(name, None, None, None, None, None, None) for name in names] if names else None
        )
        return self

    def fetchone(self):
        if self._index >= len(self._rows):
            return None
        row = self._rows[self._index]
        self._index += 1
        return row

    def fetchall(self):
        rows = self._rows[self._index :]
        self._index = len(self._rows)
        return rows

    def __iter__(self):
        while True:
            row = self.fetchone()
            if row is None:
                return
            yield row

    def close(self):
        self._rows = []
        self._index = 0

    # DB-API cursors are used as context managers in this module (`set_statement_timeout`
    # and the connect-time settings both do `with connection.cursor() as cursor:`).
    # Without these two methods that raises TypeError, and every caller wraps the
    # block in `except Exception: pass`, so the setting was silently skipped and a
    # gauss source ran without the per-call deadline it asked for.
    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        self.close()
        return False


class _GaussConnection:
    """Keeps the commit/rollback/close surface `execute_sql` expects."""

    def __init__(self, raw):
        self.raw = raw

    def cursor(self):
        return _GaussCursor(self.raw)

    def _plain(self, statement: str) -> None:
        try:
            self.raw.execute(statement)
        except Exception:  # noqa: BLE001 - closing a dead session must not raise
            pass

    def commit(self):
        self._plain("COMMIT")

    def rollback(self):
        self._plain("ROLLBACK")

    def close(self):
        try:
            self.raw.close()
        except Exception:  # noqa: BLE001 - already gone
            pass


def _gauss_is_primary(connection) -> bool:
    """Whether this node takes writes, i.e. `pg_is_in_recovery()` is false.

    A primary — and a single-node install, which is also in recovery=false —
    answers false; a standby answers true and refuses every write with "cannot
    execute INSERT in a read-only transaction". The probe is the only portable
    answer to the question, because `targetServerType` is a JDBC driver setting
    that `py_opengauss` never reads: a cluster URL that inserts from DBeaver can
    reach a standby through this driver and fail there.

    A node that cannot answer the probe is kept. The failure says nothing about
    its role — an older build may not expose the function, or the session may be
    in a state that refuses a query — and dropping the only connection we have
    would turn a usable session into a connection error.
    """
    try:
        statement = connection.prepare("SELECT pg_is_in_recovery()")
        rows = list(statement() or [])
    except Exception:  # noqa: BLE001 - the role is then simply unknown
        return True
    if not rows:
        return True
    row = rows[0]
    if isinstance(row, (tuple, list)):
        row = row[0] if row else None
    if isinstance(row, bool):
        return not row
    if isinstance(row, (int, float)):
        return not row
    text = str("" if row is None else row).strip().lower()
    return text not in ("t", "true", "1", "y", "yes", "on")


def _gauss_open_direct(
    config: dict,
    password: str | None,
    connect_seconds: int = 10,
    prefer_master: bool = False,
):
    """Open one py_opengauss connection, walking the cluster's nodes in order.

    Returns `(connection, attempts)`: the first node that served, or None once
    every node has been tried, plus one line per node that did not serve so the
    caller can name them in its error instead of reporting only the last one.

    Each call gets a *single* host. The driver's own failover only looks for a
    primary when the IRI lists several hosts, and it asks
    `pg_stat_get_stream_replications` rather than `pg_is_in_recovery` — not the
    question that decides whether our INSERT is refused. Walking the hosts here
    keeps that decision next to the read-only flag, and it is what lets a
    read-only source take the first node that answers, standby included.

    The credentials go through keywords, never the IRI string: the IRI parser
    does not percent-decode, so a password with `@ # / %` in it would reach the
    server still encoded. `open()` normalizes the keyword arguments over the
    parsed IRI, so they come through verbatim.
    """
    import py_opengauss

    attempts: list[str] = []
    user = str(config.get("user") or "") or None
    for host, port in _host_list(config):
        single = dict(config)
        single["host"] = host
        single["port"] = port
        single.pop("hosts", None)
        try:
            # `connect_timeout` reaches libpq's socket factory; without it a
            # host that accepts but never answers hangs the whole refresh (the
            # psycopg fallback already had this bound).
            connection = py_opengauss.open(
                _gauss_iri(single, None),
                user=user,
                password=password,
                connect_timeout=connect_seconds,
            )
        except Exception as error:  # noqa: BLE001 - driver specific exception types
            attempts.append(f"{host}:{port} {error}")
            continue
        if prefer_master and not _gauss_is_primary(connection):
            attempts.append(f"{host}:{port} is a standby, skipped for a writable datasource")
            try:
                connection.close()
            except Exception:  # noqa: BLE001 - the handle is being dropped anyway
                pass
            continue
        return connection, attempts
    return None, attempts


def _connect_gauss(profile: dict, config: dict, password: str | None, connect_seconds: int = 10):
    """openGauss/GaussDB, where libpq cannot do the SHA256 SASL handshake.

    The pure-Python driver is tried first because it is the only one that speaks
    that handshake; psycopg stays as a fallback for clusters configured with
    md5/native passwords, and its error is reported only when both fail.

    A writable source has to land on the primary. `targetServerType=master` is a
    JDBC parameter and `py_opengauss` ignores it, so the same cluster URL that
    inserts from DBeaver reaches whichever node answers first here, and a
    standby refuses the write. The role is therefore asked for after connecting
    — and only when the datasource is not read-only, so a read source may take a
    standby and spread its load.
    """
    _ssl_shim()
    errors: list[str] = []
    try:
        connection, attempts = _gauss_open_direct(
            config, password, connect_seconds, prefer_master=not profile.get("readOnly")
        )
        if connection is None:
            errors.append("py_opengauss: " + "; ".join(attempts))
        else:
            wrapped = _GaussConnection(connection)
            if STATEMENT_TIMEOUT_MS > 0:
                try:
                    wrapped.cursor().execute(f"SET statement_timeout = {int(STATEMENT_TIMEOUT_MS)}")
                except Exception:  # noqa: BLE001 - older builds refuse the setting
                    pass
            if profile.get("readOnly"):
                try:
                    wrapped.cursor().execute("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY")
                except Exception:  # noqa: BLE001 - older builds refuse the switch
                    pass
            return wrapped, wrapped.close
    except ImportError as error:
        errors.append(f"py_opengauss is not installed ({error})")
    except Exception as error:  # noqa: BLE001 - driver specific exception types
        errors.append(f"py_opengauss: {error}")
    try:
        return _connect_postgres(profile, config, password, connect_seconds)
    except DbError as error:
        errors.append(f"psycopg: {error}")
    raise DbError(
        "db_error",
        "GaussDB connection failed: " + " | ".join(errors),
        _connect_failure_hint(" ".join(errors), connect_seconds)
        + " / openGauss SHA256 authentication needs py_opengauss; reinstall the plugin dependencies if missing",
    )


def _connect_mysql(profile: dict, config: dict, password: str | None, connect_seconds: int = 10):
    try:
        import pymysql
    except ImportError as error:  # pragma: no cover - environment problem
        raise DbError("infra_error", f"PyMySQL is not installed: {error}", "run the plugin's Python setup again")

    # A TDSQL/openGauss-style DSN lists several nodes; a client connects to the
    # first one that answers. Falling back node by node gives the same behaviour,
    # and the error names every node that was tried.
    nodes = _host_list(config)
    if not nodes:
        nodes = [("localhost", 3306)]
    attempts: list[str] = []
    connection = None
    for host, port in nodes:
        try:
            connection = pymysql.connect(
                host=host,
                port=int(port),
                database=config.get("database") or None,
                user=config.get("user") or None,
                password=password or "",
                connect_timeout=connect_seconds,
                charset=_mysql_charset(config),
                autocommit=False,
                **_mysql_tls(config),
            )
            break
        except Exception as error:  # noqa: BLE001 - driver specific exception types
            attempts.append(f"{host}:{port} {error}")
    if connection is None:
        raise DbError(
            "db_error",
            f"MySQL connection failed: {'; '.join(attempts)}",
            _connect_failure_hint(" ".join(attempts), connect_seconds),
        )
    if STATEMENT_TIMEOUT_MS > 0:
        # `max_execution_time` is the only server-side limit MySQL offers, and it
        # applies to SELECT statements alone — an UPDATE that runs for an hour is
        # not stopped by it. Said plainly here so the docs can say it too.
        try:
            with connection.cursor() as cursor:
                cursor.execute(f"SET SESSION max_execution_time = {int(STATEMENT_TIMEOUT_MS)}")
        except Exception:  # noqa: BLE001 - servers before 5.7.8 have no such setting
            pass
    if profile.get("readOnly"):
        try:
            with connection.cursor() as cursor:
                cursor.execute("SET SESSION TRANSACTION READ ONLY")
        except Exception:  # noqa: BLE001 - older servers do not support the switch
            pass
    return connection, connection.close


def _connect_oracle(profile: dict, config: dict, password: str | None, connect_seconds: int = 10):
    try:
        import oracledb
    except ImportError as error:  # pragma: no cover - environment problem
        raise DbError("infra_error", f"oracledb is not installed: {error}", "run the plugin's Python setup again")
    host = config.get("host") or "localhost"
    port = int(config.get("port") or 1521)
    if config.get("serviceName"):
        dsn = oracledb.makedsn(host, port, service_name=str(config["serviceName"]))
    elif config.get("sid"):
        dsn = oracledb.makedsn(host, port, sid=str(config["sid"]))
    else:
        raise DbError("user_error", "this Oracle datasource needs a service name or a SID")
    try:
        # `tcp_connect_timeout` bounds the TCP handshake; `call_timeout` below is
        # a different thing (the round trip for one statement).
        connection = oracledb.connect(
            user=config.get("user") or None,
            password=password,
            dsn=dsn,
            tcp_connect_timeout=connect_seconds,
        )
    except Exception as error:  # noqa: BLE001 - driver specific exception types
        raise DbError("db_error", f"Oracle connection failed: {error}", _connect_failure_hint(error, connect_seconds))
    if STATEMENT_TIMEOUT_MS > 0:
        # oracledb takes the limit per call (`Connection.call_timeout`, in
        # milliseconds), and it covers the round trip rather than the server's
        # own execution time. It is the only knob the driver exposes.
        try:
            connection.call_timeout = int(STATEMENT_TIMEOUT_MS)
        except Exception:  # noqa: BLE001 - older driver builds ignore it
            pass
    return connection, connection.close


def _connect_dameng(profile: dict, config: dict, password: str | None, connect_seconds: int = 10):
    """Open a Dameng (DM8) connection with the official dmPython driver.

    dmPython ships with the Dameng server/client installation rather than being
    a transitive pip dependency, so a missing driver is an infrastructure
    error, not a bad password. It exposes no per-statement timeout knob.

    `connection_timeout` is deliberately NOT passed to dmPython.connect: on
    DM8/dmPython 2.6.1 it is not a login budget but a deadline for the whole
    session, so every statement issued more than N seconds after connecting
    fails with [CODE:-608]请求执行超时. The connect budget is enforced by
    `_with_connect_deadline` around the call instead.
    """
    try:
        import dmPython
    except ImportError as error:  # pragma: no cover - environment problem
        raise DbError(
            "infra_error",
            f"dmPython is not installed: {error}",
            "install the Dameng driver (dmPython) into the plugin's Python environment, then retry",
        )
    host = config.get("host") or "localhost"
    port = int(config.get("port") or 5236)
    try:
        connection = dmPython.connect(
            server=host,
            port=port,
            user=config.get("user") or "",
            password=password or "",
            autoCommit=False,
        )
    except Exception as error:  # noqa: BLE001 - driver specific exception types
        raise DbError("db_error", f"Dameng connection failed: {error}", _connect_failure_hint(error, connect_seconds))
    return connection, connection.close


# --------------------------------------------------------------------------- #
# connection probe (used by the panel's Test button)


def _fetch(kind: str, connection, sql: str):
    if kind == "sqlite":
        return connection.execute(sql).fetchone()
    cursor = connection.cursor()
    try:
        cursor.execute(sql)
        return cursor.fetchone()
    finally:
        cursor.close()


def _probe_identity(kind: str, connection, profile: dict) -> dict:
    config = profile.get("config") or {}
    if kind == "sqlite":
        row = _fetch(kind, connection, "select sqlite_version()")
        return {"server": f"SQLite {row[0] if row else ''}".strip(), "database": config.get("file")}
    if kind in PG_LIKE:
        row = _fetch(kind, connection, "select version()")
        banner = str(row[0]) if row else "PostgreSQL"
        row = _fetch(kind, connection, "select current_database(), current_user, current_schema()")
        database, user, schema = row if row else (None, None, None)
        return {
            "server": banner.split(" on ")[0],
            "database": database,
            "user": user,
            "schema": schema,
        }
    if kind == "mysql":
        row = _fetch(kind, connection, "select version()")
        version = str(row[0]) if row else ""
        row = _fetch(kind, connection, "select database(), current_user()")
        database, user = row if row else (None, None)
        return {"server": f"MySQL {version}".strip(), "database": database, "user": user}
    # oracle / dameng
    is_dameng = kind == "dameng"
    default_banner = "Dameng" if is_dameng else "Oracle"
    banner = default_banner
    try:
        row = _fetch(
            kind,
            connection,
            "select banner from v$version" if is_dameng else "select banner from v$version where rownum = 1",
        )
        if row and row[0]:
            banner = str(row[0]).split("\n")[0].split(" - ")[0].strip()
    except DbError:
        raise
    except Exception:  # noqa: BLE001 - v$version is not always readable
        banner = default_banner
    row = _fetch(
        kind,
        connection,
        "select sys_context('USERENV','DB_NAME'), sys_context('USERENV','CURRENT_SCHEMA'), "
        "sys_context('USERENV','SESSION_USER') from dual",
    )
    database, schema, user = row if row else (None, None, None)
    return {"server": banner, "database": database, "user": user, "schema": schema}


def _probe_message(kind: str, identity: dict) -> str:
    parts = [identity.get("server") or kind]
    user = identity.get("user")
    database = identity.get("database")
    if user and database:
        parts.append(f"{user}@{database}")
    elif database:
        parts.append(str(database))
    example = {
        "sqlite": "select 1",
        "postgres": "select version()",
        "mysql": "select version()",
        "gauss": "select version()",
        "oracle": "select 1 from dual",
        "dameng": "select 1 from dual",
    }[kind]
    parts.append(f"{example} ok")
    return " · ".join(parts)


def probe(profile: dict, password: str | None, manual: bool = False) -> dict:
    """Log in for real, run one trivial query, and report server, user and schema.

    `manual` marks the panel's own "test connection" press, and it changes exactly
    one thing: the retry window is cleared before this attempt runs. An agent's
    tool call keeps obeying the window (that is what it is for — a scene walk must
    not wait out the same deadline many times), but a person pressing the button is
    asking for a fresh answer now, and the only way to tell a real failure from a
    remembered one is to try. If this attempt also times out, `connect` re-arms the
    window like any other.
    """
    started = time.perf_counter()
    kind = profile.get("kind")
    if manual:
        forget_connect_cooldown(store._source_key(profile))
    connection, close = connect(profile, password)
    try:
        identity = _probe_identity(kind, connection, profile)
        _fetch(kind, connection, "select 1 from dual" if kind in ORACLE_LIKE else "select 1")
    finally:
        close()
    latency = int((time.perf_counter() - started) * 1000)
    detail = {"stage": "login"}
    for key, value in identity.items():
        if value is not None:
            detail[key] = str(value)
    return {
        "ok": True,
        "kind": kind,
        "latencyMs": latency,
        "message": _probe_message(kind, identity),
        "detail": detail,
    }


# --------------------------------------------------------------------------- #
# introspection


def list_tables(
    profile: dict,
    connection,
    schema: str | None,
    limit: int = TABLE_LIST_LIMIT,
) -> dict:
    """List every table and view the connection can read.

    The engine's own schemas are listed along with the user's: `pg_catalog`,
    `information_schema`, `dbe_perf` and friends are ordinary rows here, and a
    caller that does not want them filters on `schema`. Hiding them was tried and
    removed — PostgreSQL has no "is this mine" flag, so it needed a name list,
    and the name list disagreed with the one written into the SQL, which left
    `pg_catalog` unreachable even by name.
    """
    kind = profile.get("kind")
    config = profile.get("config") or {}
    effective = schema or config.get("schema") or None
    cursor = connection.cursor()
    try:
        if kind == "sqlite":
            cursor.execute(
                "select name, type from sqlite_master where type in ('table','view') "
                "and name not like 'sqlite_%' order by type, name"
            )
            rows = [[name, "view" if kind_of == "view" else "table", "main"] for name, kind_of in cursor.fetchall()]
        elif kind in PG_LIKE:
            base = "select table_schema, table_name, table_type from information_schema.tables"
            if effective:
                cursor.execute(base + " where table_schema = %s order by table_schema, table_name", (str(effective),))
            else:
                cursor.execute(base + " order by table_schema, table_name")
            rows = [[name, "view" if "VIEW" in str(kind_of).upper() else "table", owner] for owner, name, kind_of in cursor.fetchall()]
        elif kind == "mysql":
            # An unpinned listing covers every schema the account can read, not
            # just the one the connection happens to have selected: `database()`
            # made a server with `shop` and `reporting` look like it only had
            # `shop`, so nothing else was browsable.
            if effective:
                cursor.execute(
                    "select table_schema, table_name, table_type from information_schema.tables "
                    "where table_schema = %s order by table_schema, table_name",
                    (str(effective),),
                )
            else:
                cursor.execute(
                    "select table_schema, table_name, table_type from information_schema.tables "
                    "order by table_schema, table_name"
                )
            rows = [[name, "view" if "VIEW" in str(kind_of).upper() else "table", owner] for owner, name, kind_of in cursor.fetchall()]
        elif kind == "dameng":
            # Dameng keeps Oracle-style data dictionary views, but ALL_OBJECTS
            # has no `oracle_maintained` column here, so the Oracle listing
            # below cannot be reused. As with Oracle an unquoted owner is folded
            # to upper case; default to the login schema when none is pinned.
            owner = (effective or config.get("schema") or config.get("user") or "").upper() or None
            if owner:
                cursor.execute(
                    "select owner, table_name, 'TABLE' from all_tables where owner = :1 "
                    "union all select owner, view_name, 'VIEW' from all_views where owner = :2 "
                    "order by 1, 2",
                    [owner, owner],
                )
            else:
                cursor.execute(
                    "select owner, table_name, 'TABLE' from all_tables "
                    "union all select owner, view_name, 'VIEW' from all_views "
                    "order by 1, 2",
                    [],
                )
            rows = [[name, "view" if kind_of == "VIEW" else "table", owner_name] for owner_name, name, kind_of in cursor.fetchall()]
            effective = effective or owner
        elif kind == "oracle":
            pinned = bool(effective)
            owner = (effective or "").upper() or None
            # Oracle keeps its own catalogue objects (MVIEW$_ADV_* and friends) in
            # the same namespace as the user's tables, so `all_tables` alone lists
            # mostly Oracle's bookkeeping. `ALL_OBJECTS.ORACLE_MAINTAINED = 'N'`
            # is the flag that separates them, and it is what a browser of the
            # schema wants. Pre-12c catalogues have no such column, so that query
            # falls back to the plain listing rather than failing.
            #
            # An unpinned listing asks for every owner the account may read; the
            # same `oracle_maintained` filter is what keeps SYS and SYSTEM out of
            # it. Pinning an owner (`schema` argument, or the source's `schema`
            # setting) narrows it, which is what a source tied to one application
            # schema wants.
            try:
                if pinned:
                    cursor.execute(
                        "select t.owner, t.table_name, 'TABLE' from all_tables t "
                        "join all_objects o on o.owner = t.owner and o.object_name = t.table_name "
                        "  and o.object_type = 'TABLE' "
                        "where o.owner = :1 and o.oracle_maintained = 'N' "
                        "union all "
                        "select v.owner, v.view_name, 'VIEW' from all_views v "
                        "join all_objects o on o.owner = v.owner and o.object_name = v.view_name "
                        "  and o.object_type = 'VIEW' "
                        "where o.owner = :2 and o.oracle_maintained = 'N' "
                        "order by 1, 2",
                        [owner, owner],
                    )
                else:
                    cursor.execute(
                        "select t.owner, t.table_name, 'TABLE' from all_tables t "
                        "join all_objects o on o.owner = t.owner and o.object_name = t.table_name "
                        "  and o.object_type = 'TABLE' "
                        "where o.oracle_maintained = 'N' "
                        "union all "
                        "select v.owner, v.view_name, 'VIEW' from all_views v "
                        "join all_objects o on o.owner = v.owner and o.object_name = v.view_name "
                        "  and o.object_type = 'VIEW' "
                        "where o.oracle_maintained = 'N' "
                        "order by 1, 2",
                        [],
                    )
            except Exception:  # noqa: BLE001 - a catalogue older than 12c
                if pinned:
                    cursor.execute(
                        "select owner, table_name, 'TABLE' from all_tables where owner = :1 "
                        "union all select owner, view_name, 'VIEW' from all_views where owner = :2 "
                        "order by 1, 2",
                        [owner, owner],
                    )
                else:
                    cursor.execute(
                        "select owner, table_name, 'TABLE' from all_tables "
                        "union all select owner, view_name, 'VIEW' from all_views "
                        "order by 1, 2",
                        [],
                    )
            rows = [[name, "view" if kind_of == "VIEW" else "table", owner_name] for owner_name, name, kind_of in cursor.fetchall()]
        else:
            raise DbError("user_error", f"unsupported datasource kind: {kind}")
    finally:
        cursor.close()
    # openGauss/Oracle keep dropped tables in a recycle bin under `BIN$…` names;
    # they are not part of the schema a user browses.
    rows = [item for item in rows if not str(item[0]).startswith("BIN$")]
    truncated = len(rows) > limit
    # Every schema the catalog returned, not just the ones that survived the
    # limit. Built from the full row list: a catalogue with more tables than
    # `limit` used to lose whole schemas here — the tables were cut and the
    # schema list, built from the survivors, silently agreed with the cut, so
    # the panel could not even offer a filter for what it had dropped.
    schemas = sorted({str(item[2]) for item in rows if item[2]})
    result = {
        "schema": effective,
        "tables": [{"schema": item[2], "name": item[0], "type": item[1]} for item in rows[:limit]],
        "truncated": truncated,
        "total": len(rows),
        "schemas": schemas,
    }
    return result


# --------------------------------------------------------------------------- #
# relations, indexes, comments and size
#
# `describe_table` answers "what is in this table". These helpers answer the four
# follow-up questions a model has before it writes a join: what does it point at,
# how is it indexed, what does the team call it, and roughly how big is it. Each
# one returns [] or None when the engine or the permissions cannot answer, so a
# missing comment never fails a describe call.


def _index_columns(definition: str) -> list[str]:
    """Columns named in a `pg_indexes.indexdef` string.

    The definition is `CREATE [UNIQUE] INDEX … USING btree (a, b)`; the column
    list is the first balanced parenthesis group. Expressions such as `lower(x)`
    come back as written, which is what the model needs to recognise the index.
    """
    text = str(definition or "")
    start = text.find("(")
    if start < 0:
        return []
    depth = 0
    piece: list[str] = []
    parts: list[str] = []
    for char in text[start:]:
        if char == "(":
            depth += 1
            if depth == 1:
                continue
        elif char == ")":
            depth -= 1
            if depth == 0:
                parts.append("".join(piece))
                break
        elif char == "," and depth == 1:
            parts.append("".join(piece))
            piece = []
            continue
        piece.append(char)
    return [part.strip().strip('"') for part in parts if part.strip()]


def _sqlite_foreign_keys(cursor, table: str) -> list[dict]:
    cursor.execute(f"PRAGMA foreign_key_list({_quote('sqlite', table)})")
    return [
        {"column": row[3], "refTable": row[2], "refColumn": row[4], "name": None}
        for row in cursor.fetchall()
    ]


def _sqlite_indexes(cursor, table: str) -> list[dict]:
    cursor.execute(f"PRAGMA index_list({_quote('sqlite', table)})")
    listing = cursor.fetchall()
    indexes: list[dict] = []
    for row in listing:
        name = row[1]
        cursor.execute(f"PRAGMA index_info({_quote('sqlite', name)})")
        indexes.append(
            {
                "name": name,
                "columns": [item[2] for item in cursor.fetchall()],
                "unique": bool(row[2]),
            }
        )
    return indexes


def _pg_foreign_keys(cursor, table: str, owner: str) -> list[dict]:
    # A constraint name only has to be unique within its table, so the join needs
    # table_name too: otherwise two tables that both call a key `fk_owner` swap
    # column lists. (Oracle's constraint names are unique per owner, so its
    # queries join on owner and name alone.)
    cursor.execute(
        "select kcu.column_name, ccu.table_name, ccu.column_name, tc.constraint_name "
        "from information_schema.table_constraints tc "
        "join information_schema.key_column_usage kcu "
        "  on kcu.constraint_name = tc.constraint_name and kcu.table_schema = tc.table_schema "
        "  and kcu.table_name = tc.table_name "
        "join information_schema.constraint_column_usage ccu "
        "  on ccu.constraint_name = tc.constraint_name and ccu.table_schema = tc.table_schema "
        "where tc.constraint_type = 'FOREIGN KEY' "
        "  and tc.table_name = %s and tc.table_schema = %s "
        "order by tc.constraint_name, kcu.ordinal_position",
        (table, owner),
    )
    return [
        {"column": column, "refTable": ref_table, "refColumn": ref_column, "name": name}
        for column, ref_table, ref_column, name in cursor.fetchall()
    ]


def _pg_indexes(cursor, table: str, owner: str) -> list[dict]:
    cursor.execute(
        "select indexname, indexdef from pg_indexes where schemaname = %s and tablename = %s order by indexname",
        (owner, table),
    )
    return [
        {
            "name": name,
            "columns": _index_columns(definition),
            "unique": str(definition or "").upper().startswith("CREATE UNIQUE"),
        }
        for name, definition in cursor.fetchall()
    ]


def _pg_comments(cursor, table: str, owner: str) -> tuple[str | None, dict[str, str]]:
    cursor.execute(
        "select obj_description(c.oid, 'pg_class') from pg_class c "
        "join pg_namespace n on n.oid = c.relnamespace where c.relname = %s and n.nspname = %s",
        (table, owner),
    )
    row = cursor.fetchone()
    comment = str(row[0]) if row and row[0] else None
    cursor.execute(
        "select a.attname, col_description(c.oid, a.attnum) from pg_class c "
        "join pg_namespace n on n.oid = c.relnamespace "
        "join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped "
        "where c.relname = %s and n.nspname = %s",
        (table, owner),
    )
    return comment, {str(name): str(text) for name, text in cursor.fetchall() if text}


def _pg_row_estimate(cursor, table: str, owner: str) -> int | None:
    # `reltuples` is what ANALYZE recorded; it is -1 on a table never analysed,
    # and it is an estimate — never turn it into a count(*) here.
    cursor.execute(
        "select c.reltuples::bigint from pg_class c "
        "join pg_namespace n on n.oid = c.relnamespace where c.relname = %s and n.nspname = %s",
        (table, owner),
    )
    row = cursor.fetchone()
    if not row or row[0] is None:
        return None
    value = int(row[0])
    return value if value >= 0 else None


def _mysql_foreign_keys(cursor, table: str, owner: str) -> list[dict]:
    cursor.execute(
        "select column_name, referenced_table_name, referenced_column_name, constraint_name "
        "from information_schema.key_column_usage "
        "where table_schema = %s and table_name = %s and referenced_table_name is not null "
        "order by constraint_name, ordinal_position",
        (owner, table),
    )
    return [
        {"column": column, "refTable": ref_table, "refColumn": ref_column, "name": name}
        for column, ref_table, ref_column, name in cursor.fetchall()
    ]


def _mysql_indexes(cursor, table: str, owner: str) -> list[dict]:
    cursor.execute(
        "select index_name, non_unique, column_name from information_schema.statistics "
        "where table_schema = %s and table_name = %s order by index_name, seq_in_index",
        (owner, table),
    )
    grouped: dict[str, dict] = {}
    for name, non_unique, column in cursor.fetchall():
        entry = grouped.setdefault(
            str(name),
            {"name": str(name), "columns": [], "unique": not int(non_unique or 0)},
        )
        entry["columns"].append(column)
    return list(grouped.values())


def _mysql_comments(cursor, table: str, owner: str) -> tuple[str | None, dict[str, str]]:
    cursor.execute(
        "select table_comment from information_schema.tables where table_schema = %s and table_name = %s",
        (owner, table),
    )
    row = cursor.fetchone()
    comment = str(row[0]).strip() if row and row[0] and str(row[0]).strip() else None
    cursor.execute(
        "select column_name, column_comment from information_schema.columns "
        "where table_schema = %s and table_name = %s",
        (owner, table),
    )
    return comment, {str(name): str(text) for name, text in cursor.fetchall() if text}


def _mysql_row_estimate(cursor, table: str, owner: str) -> int | None:
    cursor.execute(
        "select table_rows from information_schema.tables where table_schema = %s and table_name = %s",
        (owner, table),
    )
    row = cursor.fetchone()
    return int(row[0]) if row and row[0] is not None else None


def _oracle_foreign_keys(cursor, table: str, owner: str) -> list[dict]:
    cursor.execute(
        "select cc.column_name, rc.table_name, rcc.column_name, c.constraint_name "
        "from all_constraints c "
        "join all_cons_columns cc on cc.owner = c.owner and cc.constraint_name = c.constraint_name "
        "join all_constraints rc on rc.owner = c.r_owner and rc.constraint_name = c.r_constraint_name "
        "join all_cons_columns rcc on rcc.owner = rc.owner and rcc.constraint_name = rc.constraint_name "
        "  and rcc.position = cc.position "
        "where c.constraint_type = 'R' and c.owner = :1 and c.table_name = :2 "
        "order by c.constraint_name, cc.position",
        [owner, table],
    )
    return [
        {"column": column, "refTable": ref_table, "refColumn": ref_column, "name": name}
        for column, ref_table, ref_column, name in cursor.fetchall()
    ]


def _oracle_indexes(cursor, table: str, owner: str) -> list[dict]:
    cursor.execute(
        "select i.index_name, i.uniqueness, c.column_name "
        "from all_indexes i join all_ind_columns c "
        "  on c.index_owner = i.owner and c.index_name = i.index_name "
        "where i.table_owner = :1 and i.table_name = :2 order by i.index_name, c.column_position",
        [owner, table],
    )
    grouped: dict[str, dict] = {}
    for name, uniqueness, column in cursor.fetchall():
        entry = grouped.setdefault(
            str(name),
            {"name": str(name), "columns": [], "unique": str(uniqueness).upper() == "UNIQUE"},
        )
        entry["columns"].append(column)
    return list(grouped.values())


def _oracle_comments(cursor, table: str, owner: str) -> tuple[str | None, dict[str, str]]:
    cursor.execute(
        "select comments from all_tab_comments where owner = :1 and table_name = :2",
        [owner, table],
    )
    row = cursor.fetchone()
    comment = str(row[0]).strip() if row and row[0] and str(row[0]).strip() else None
    cursor.execute(
        "select column_name, comments from all_col_comments where owner = :1 and table_name = :2",
        [owner, table],
    )
    return comment, {str(name): str(text) for name, text in cursor.fetchall() if text}


def _oracle_row_estimate(cursor, table: str, owner: str) -> int | None:
    cursor.execute(
        "select num_rows from all_tables where owner = :1 and table_name = :2",
        [owner, table],
    )
    row = cursor.fetchone()
    return int(row[0]) if row and row[0] is not None else None


def _describe_extras(kind: str, cursor, table: str, owner: str | None) -> dict:
    """The optional half of `describe_table`, never fatal.

    A driver that refuses one of these queries (a missing grant on
    `information_schema`, a catalog view a GaussDB build does not carry) leaves
    that field empty and the describe call still succeeds.
    """
    # Foreign keys are deliberately absent: the relation graph is the one place
    # that answers "what joins what" (see `relations.py`), so a describe call
    # cannot offer a second, weaker answer that the walker would not use.
    extras = {"indexes": [], "comment": None, "rowEstimate": None}
    if kind == "sqlite":
        pairs = (("indexes", lambda: _sqlite_indexes(cursor, table)),)
    elif kind in PG_LIKE:
        pairs = (
            ("indexes", lambda: _pg_indexes(cursor, table, owner or "public")),
            ("rowEstimate", lambda: _pg_row_estimate(cursor, table, owner or "public")),
        )
    elif kind == "mysql":
        pairs = (
            ("indexes", lambda: _mysql_indexes(cursor, table, owner)),
            ("rowEstimate", lambda: _mysql_row_estimate(cursor, table, owner)),
        )
    elif kind in ORACLE_LIKE:
        pairs = (
            ("indexes", lambda: _oracle_indexes(cursor, table, owner)),
            ("rowEstimate", lambda: _oracle_row_estimate(cursor, table, owner)),
        )
    else:
        return extras
    for key, read in pairs:
        try:
            extras[key] = read()
        except Exception:  # noqa: BLE001 - a missing grant must not fail describe
            extras[key] = [] if key != "rowEstimate" else None
    return extras

def _describe_comments(kind: str, cursor, table: str, owner: str | None) -> tuple[str | None, dict[str, str]]:
    try:
        if kind in PG_LIKE:
            return _pg_comments(cursor, table, owner or "public")
        if kind == "mysql":
            return _mysql_comments(cursor, table, owner)
        if kind in ORACLE_LIKE:
            return _oracle_comments(cursor, table, owner)
    except Exception:  # noqa: BLE001 - comments are a nicety, not a requirement
        pass
    return None, {}


def _oracle_catalog_name(cursor, owner: str | None, table: str) -> str:
    """The name Oracle actually stores for `table`.

    Oracle folds unquoted identifiers to upper case, but a table created with a
    quoted lower-case name keeps that case. Ask the catalog which spelling exists
    instead of guessing, so both kinds of table resolve.
    """
    wanted = str(table)
    # oracledb (thin) counts every placeholder occurrence positionally, so the
    # same `:1` written twice in a `union all` still wants two values. Number the
    # four slots distinctly instead of repeating two.
    check = (
        "select table_name from all_tables where owner = :1 and table_name = :2 "
        "union all select view_name from all_views where owner = :3 and view_name = :4"
    )
    fuzzy = (
        "select table_name from all_tables where owner = :1 and upper(table_name) = upper(:2) "
        "union all select view_name from all_views where owner = :3 and upper(view_name) = upper(:4)"
    )
    for candidate in dict.fromkeys((wanted, wanted.upper())):
        cursor.execute(check, [owner, candidate, owner, candidate])
        row = cursor.fetchone()
        if row:
            return str(row[0])
    cursor.execute(fuzzy, [owner, wanted, owner, wanted])
    row = cursor.fetchone()
    return str(row[0]) if row else wanted


def describe_table(profile: dict, connection, table: str, schema: str | None,
                   timeout_ms: int | None = None, ask: bool = True) -> dict:
    # A refresh passes the slice of its budget this one table may use. Apply it
    # through the engine's native mechanism before the first statement; callers
    # that do not pass one keep the connection's existing statement limit.
    #
    # Everything that can fail before the describe body — arming the slice and
    # `pick_schema` below — must sit inside the try. A refresh reuses one
    # connection for every table, so a slice left armed by a call that raised
    # before the body would interrupt the NEXT table. `cursor` does not exist
    # yet at that point, hence the None guard in the finally.
    kind = profile.get("kind")
    config = profile.get("config") or {}
    # A caller pastes the qualified spelling `list_tables` showed it back, so
    # `sales.customer` has to mean the table `customer` in `sales` — not a table
    # literally named `sales.customer`, which no schema holds.
    table, schema = split_qualified(table, schema)
    columns: list[dict] = []
    primary: list[str] = []
    owner: str | None = None
    comment: str | None = None
    column_comments: dict[str, str] = {}
    extras: dict = {"indexes": [], "comment": None, "rowEstimate": None}
    effective = None
    cursor = None
    try:
        if timeout_ms is not None:
            set_statement_timeout(profile, connection, timeout_ms)
        # A server-level source can hold the same table in several schemas; ask
        # the catalogue rather than relying on search_path (see `pick_schema`).
        # A call that may talk to the caller gets a question when the name is
        # ambiguous; a probe that cannot ask keeps the old fallback.
        effective = pick_schema(profile, connection, table, schema, ask=ask)
        cursor = connection.cursor()
        if kind == "sqlite":
            cursor.execute(f"PRAGMA table_info({_quote('sqlite', table)})")
            for _cid, name, type_name, notnull, default, pk in cursor.fetchall():
                columns.append(
                    {
                        "name": name,
                        "type": type_name or "",
                        "nullable": not bool(notnull),
                        "default": default,
                        "primaryKey": bool(pk),
                    }
                )
                if pk:
                    primary.append(name)
        elif kind in ("postgres", "gauss", "mysql"):
            owner = effective or (config.get("database") if kind == "mysql" else "public")
            placeholder = "%s"
            cursor.execute(
                "select column_name, data_type, is_nullable, column_default, character_maximum_length, numeric_precision, numeric_scale "
                f"from information_schema.columns where table_name = {placeholder} and table_schema = {placeholder} "
                "order by ordinal_position",
                (table, owner),
            )
            for name, data_type, nullable, default, char_len, precision, scale in cursor.fetchall():
                type_name = data_type
                if char_len:
                    type_name = f"{data_type}({char_len})"
                elif data_type in ("numeric", "decimal", "number") and precision:
                    type_name = f"{data_type}({precision},{scale or 0})"
                columns.append(
                    {
                        "name": name,
                        "type": type_name,
                        "nullable": str(nullable).upper() == "YES",
                        "default": default,
                        "primaryKey": False,
                    }
                )
            cursor.execute(
                "select kcu.column_name from information_schema.table_constraints tc "
                "join information_schema.key_column_usage kcu "
                # MySQL names every primary key `PRIMARY`, so the constraint name
                # alone does not identify a table: without the table_name term the
                # join pulls in the key columns of every table in the schema, and a
                # single-column primary key comes back once per table.
                "  on kcu.constraint_name = tc.constraint_name and kcu.table_schema = tc.table_schema "
                "  and kcu.table_name = tc.table_name "
                f"where tc.constraint_type = 'PRIMARY KEY' and tc.table_name = {placeholder} and tc.table_schema = {placeholder} "
                "order by kcu.ordinal_position",
                (table, owner),
            )
            primary = [row[0] for row in cursor.fetchall()]
            for column in columns:
                column["primaryKey"] = column["name"] in primary
        elif kind == "dameng":
            owner = (effective or config.get("schema") or config.get("user") or "").upper() or None
            # Dameng folds unquoted identifiers to upper case like Oracle and
            # exposes the same ALL_* dictionary views. Resolve the stored
            # spelling through the catalogue before reading the column list.
            resolved = _oracle_catalog_name(cursor, owner, table)
            cursor.execute(
                "select column_name, data_type, data_length, data_precision, data_scale, nullable, data_default "
                "from all_tab_columns where owner = :1 and table_name = :2 order by column_id",
                [owner, resolved],
            )
            for name, data_type, length, precision, scale, nullable, default in cursor.fetchall():
                type_name = data_type
                if data_type in ("VARCHAR2", "VARCHAR", "CHAR", "NVARCHAR2", "NVARCHAR") and length:
                    type_name = f"{data_type}({length})"
                elif data_type in ("NUMBER", "NUMERIC", "DECIMAL") and precision:
                    type_name = f"{data_type}({precision},{scale or 0})"
                columns.append(
                    {
                        "name": name,
                        "type": type_name,
                        "nullable": str(nullable).upper() == "Y",
                        "default": str(default).strip() if default is not None and str(default).strip() else None,
                        "primaryKey": False,
                    }
                )
            cursor.execute(
                "select cc.column_name from all_constraints c join all_cons_columns cc "
                "  on c.owner = cc.owner and c.constraint_name = cc.constraint_name "
                "where c.constraint_type = 'P' and c.owner = :1 and c.table_name = :2 order by cc.position",
                [owner, resolved],
            )
            primary = [row[0] for row in cursor.fetchall()]
            for column in columns:
                column["primaryKey"] = column["name"] in primary
            table = resolved
            effective = effective or owner
        elif kind == "oracle":
            owner = (effective or config.get("user") or "").upper() or None
            # Ask the catalog which spelling it stores: an unquoted table is
            # folded to upper case, a quoted lower-case one keeps its case.
            resolved = _oracle_catalog_name(cursor, owner, table)
            cursor.execute(
                "select column_name, data_type, data_length, data_precision, data_scale, nullable, data_default "
                "from all_tab_columns where owner = :1 and table_name = :2 order by column_id",
                [owner, resolved],
            )
            for name, data_type, length, precision, scale, nullable, default in cursor.fetchall():
                type_name = data_type
                if data_type in ("VARCHAR2", "CHAR", "NVARCHAR2") and length:
                    type_name = f"{data_type}({length})"
                elif data_type == "NUMBER" and precision:
                    type_name = f"NUMBER({precision},{scale or 0})"
                columns.append(
                    {
                        "name": name,
                        "type": type_name,
                        "nullable": str(nullable).upper() == "Y",
                        "default": (default or "").strip() or None,
                        "primaryKey": False,
                    }
                )
            cursor.execute(
                "select cc.column_name from all_constraints c join all_cons_columns cc "
                "  on c.owner = cc.owner and c.constraint_name = cc.constraint_name "
                "where c.constraint_type = 'P' and c.owner = :1 and c.table_name = :2 order by cc.position",
                [owner, resolved],
            )
            primary = [row[0] for row in cursor.fetchall()]
            for column in columns:
                column["primaryKey"] = column["name"] in primary
            table = resolved
        else:
            raise DbError("user_error", f"unsupported datasource kind: {kind}")
        comment, column_comments = _describe_comments(kind, cursor, table, owner)
        extras = _describe_extras(kind, cursor, table, owner)
    finally:
        if cursor is not None:
            cursor.close()
        if timeout_ms is not None and kind == "sqlite":
            # The slice ends with this call. Leaving the handler armed kept an
            # absolute instant on the connection, and a refresh reuses one
            # connection for every table — so the next read was interrupted the
            # instant it began, long after the slow table had been given up on.
            _disarm_sqlite_timeout(connection)
    if not columns:
        raise DbError("user_error", f"table not found: {table}", "call list_tables to see the available tables")
    for column in columns:
        if column_comments.get(column["name"]):
            column["comment"] = column_comments[column["name"]]
    return {
        "table": table,
        "schema": effective,
        "columns": columns,
        "primaryKey": primary,
        "indexes": extras["indexes"],
        "comment": comment or extras.get("comment"),
        "rowEstimate": extras["rowEstimate"],
    }


# --------------------------------------------------------------------------- #
# relations


def column_cost(profile: dict, connection, table: str, column: str, schema: str | None = None) -> dict:
    """What searching one column costs: is it indexed, and how big is its table.

    `indexed` means the column can lead a lookup. Only the first column of an
    index serves a value match, so a column buried inside a composite index does
    not count — treating it as indexed is how a "fast" plan turns into a scan.

    `rowEstimate` is the planner's number, never a count(*): the whole point of
    the figure is to avoid paying for the scan it warns about. Either side may be
    None when the catalog cannot answer, and the caller treats None as "unknown"
    rather than "fine".
    """
    try:
        info = describe_table(profile, connection, *split_qualified(table, schema), ask=False)
    except DbError:
        return {"indexed": None, "rowEstimate": None}
    estimate = info.get("rowEstimate")
    wanted = str(column or "").strip().casefold()
    if not wanted:
        return {"indexed": None, "rowEstimate": estimate}
    indexed = wanted in [str(name).casefold() for name in info.get("primaryKey") or []]
    if not indexed:
        for index in info.get("indexes") or []:
            columns = [str(part).casefold() for part in index.get("columns") or []]
            if columns and columns[0] == wanted:
                indexed = True
                break
    return {"indexed": indexed, "rowEstimate": estimate}


def indexed_columns(profile: dict, connection, table: str, schema: str | None = None) -> set[str]:
    """The columns of one table that an index (or the primary key) can serve.

    Probing an unindexed column for a value turns a lookup into a table scan, and
    entry-point detection does it on several candidate columns at once. Knowing
    which ones are indexed keeps that cheap.
    """
    try:
        info = describe_table(profile, connection, *split_qualified(table, schema), ask=False)
    except DbError:
        return set()
    covered: set[str] = {name for name in (info.get("primaryKey") or [])}
    for index in info.get("indexes") or []:
        for name in index.get("columns") or []:
            covered.add(name)
    return {name for name in covered if name}


def _relations_sql(kind: str) -> tuple[str, bool]:
    """One query that lists every foreign key in a schema.

    Returns the statement and whether it takes the owner as a parameter. Doing it
    in one round trip matters: the model asks this before writing joins, and a
    per-table loop turns one tool call into a hundred.

    The statement selects both schemas as well as both table names, because the
    schema is what tells two joins apart. A warehouse that keeps `archive` beside
    the live `sales` has `sales_order.customer_id -> customer.id` twice — once in
    each — and a row that carries only bare names makes them look like one join.
    The relation graph keys an edge by its endpoints, so dropping the schema here
    is what used to collapse the pair into a single edge (see `relations.edge_id`).
    """
    if kind == "sqlite":
        return "", False
    if kind in PG_LIKE:
        return (
            "select tc.table_schema, tc.table_name, kcu.column_name, "
            "ccu.table_schema, ccu.table_name, ccu.column_name, tc.constraint_name "
            "from information_schema.table_constraints tc "
            "join information_schema.key_column_usage kcu "
            "  on kcu.constraint_name = tc.constraint_name and kcu.table_schema = tc.table_schema "
            "  and kcu.table_name = tc.table_name "
            "join information_schema.constraint_column_usage ccu "
            "  on ccu.constraint_name = tc.constraint_name and ccu.table_schema = tc.table_schema "
            "where tc.constraint_type = 'FOREIGN KEY' and tc.table_schema = %s "
            "order by tc.table_name, tc.constraint_name, kcu.ordinal_position",
            True,
        )
    if kind == "mysql":
        return (
            "select table_schema, table_name, column_name, "
            "referenced_table_schema, referenced_table_name, referenced_column_name, constraint_name "
            "from information_schema.key_column_usage "
            "where table_schema = %s and referenced_table_name is not null "
            "order by table_name, constraint_name, ordinal_position",
            True,
        )
    if kind == "dameng":
        # Same dictionary views as Oracle, but Dameng's ALL_OBJECTS carries no
        # `oracle_maintained` flag, so there is no catalogue-ownership filter.
        return (
            "select c.owner, c.table_name, cc.column_name, "
            "c.r_owner, rc.table_name, rcc.column_name, c.constraint_name "
            "from all_constraints c "
            "join all_cons_columns cc on cc.owner = c.owner and cc.constraint_name = c.constraint_name "
            "join all_constraints rc on rc.owner = c.r_owner and rc.constraint_name = c.r_constraint_name "
            "join all_cons_columns rcc on rcc.owner = rc.owner and rcc.constraint_name = rc.constraint_name "
            "  and rcc.position = cc.position "
            "where c.constraint_type = 'R' and c.owner = :1 "
            "order by c.table_name, c.constraint_name, cc.position",
            True,
        )
    if kind == "oracle":
        # `all_constraints` covers Oracle's own catalogue tables too, and those
        # carry dozens of internal foreign keys. Join `all_objects` to keep only
        # the tables the user created.
        return (
            "select c.owner, c.table_name, cc.column_name, "
            "c.r_owner, rc.table_name, rcc.column_name, c.constraint_name "
            "from all_constraints c "
            "join all_cons_columns cc on cc.owner = c.owner and cc.constraint_name = c.constraint_name "
            "join all_constraints rc on rc.owner = c.r_owner and rc.constraint_name = c.r_constraint_name "
            "join all_cons_columns rcc on rcc.owner = rc.owner and rcc.constraint_name = rc.constraint_name "
            "  and rcc.position = cc.position "
            "join all_objects o on o.owner = c.owner and o.object_name = c.table_name "
            "  and o.object_type = 'TABLE' and o.oracle_maintained = 'N' "
            "where c.constraint_type = 'R' and c.owner = :1 "
            "order by c.table_name, c.constraint_name, cc.position",
            True,
        )
    return "", False


def list_relations(profile: dict, connection, schema: str | None, limit: int = 500,
                   ask: bool = True) -> dict:
    """Every foreign key in one schema, as flat rows ready to become joins.

    Internal: the relation graph (`relations.discover`) calls this to import what
    the catalog declares. It is deliberately not an MCP tool — the graph is the
    single answer to "what joins what", and two answers invite the model to pick
    the one that is not there.
    """
    kind = profile.get("kind")
    config = profile.get("config") or {}
    # The statement below reads exactly one schema, so an unnamed schema used to
    # fall back to `public` and every key of every other schema went missing.
    # `scan_schema` asks instead (see the note there); a source with one schema
    # answers itself.
    if ask:
        effective = scan_schema(profile, connection, schema)
    else:
        effective = schema or config.get("schema") or None
    owner = effective or (config.get("database") if kind == "mysql" else "public")
    if kind in ORACLE_LIKE:
        owner = (effective or config.get("user") or "").upper() or None
    relations: list[dict] = []
    cursor = connection.cursor()
    try:
        if kind == "sqlite":
            # SQLite has no catalog-wide foreign-key view: walk the tables.
            cursor.execute(
                "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name"
            )
            names = [row[0] for row in cursor.fetchall()]
            for name in names:
                for entry in _sqlite_foreign_keys(cursor, name):
                    relations.append({"table": name, **entry})
        else:
            statement, takes_owner = _relations_sql(kind)
            if not statement:
                raise DbError("user_error", f"unsupported datasource kind: {kind}")
            cursor.execute(statement, (owner,) if kind in PG_LIKE or kind == "mysql" else [owner])
            for row in cursor.fetchall():
                # Both schemas travel with the row. They are not decoration: the
                # relation graph keys an edge by its endpoints, so a row carrying
                # only bare names turns `sales.order -> customer` and
                # `archive.order -> customer` into one edge and silently drops
                # the second. `effective` is the fallback because SQLite-style
                # engines and some drivers leave the schema column null.
                table_schema, table, column, ref_schema, ref_table, ref_column, name = row
                relations.append(
                    {
                        "schema": table_schema or effective,
                        "table": table,
                        "column": column,
                        "refSchema": ref_schema or effective,
                        "refTable": ref_table,
                        "refColumn": ref_column,
                        "name": name,
                    }
                )
    finally:
        cursor.close()
    truncated = len(relations) > limit
    return {
        "schema": effective,
        "relations": relations[:limit],
        "truncated": truncated,
        "total": len(relations),
    }


# --------------------------------------------------------------------------- #
# tracing: the three dialect-shaped reads the walker needs

# Column names that usually carry a business key. A value the caller hands over
# has no declared home, so these are the guesses worth probing — cheap, and
# wrong only in the sense that they return nothing.
ENTRY_COLUMN_PATTERNS = ("id", "*_id", "*_no", "code", "*_code", "sn")

_NUMERIC_TYPE_MARKERS = (
    "int",
    "serial",
    "numeric",
    "decimal",
    "number",
    "real",
    "float",
    "double",
    "money",
)
_TEXT_TYPE_MARKERS = ("char", "text", "clob", "string", "uuid", "enum", "json")
_TEMPORAL_TYPE_MARKERS = ("date", "time", "timestamp")


def _looks_numeric(text: str) -> bool:
    """Whether the text reads as a plain number.

    `float()` also accepts `nan` and `inf`, which no id column holds, and it
    accepts `1e5`, which would turn the string "1e5" into a number the column
    never stored. Only a plain decimal shape counts.
    """
    body = str(text).strip()
    if not body:
        return False
    if body[0] in "+-":
        body = body[1:]
    if not body:
        return False
    head, _, tail = body.partition(".")
    return (head.isdigit() or not head) and (not tail or tail.isdigit()) and bool(head or tail)


def _looks_temporal(text: str) -> bool:
    body = str(text).strip()
    if len(body) < 6:
        return False
    return body[:4].isdigit() and ("-" in body or ":" in body)


def _type_fits(type_name, value) -> bool:
    """Whether a column of that type could hold the value the caller passed.

    Probing `created_at` with `A001` costs a scan and teaches nothing, so the
    obvious mismatches are skipped before a query is built. An unknown type is
    let through: the database is the better judge, and a wrong guess only costs
    one empty result.
    """
    lowered = str(type_name or "").casefold()
    if not lowered:
        return True
    if any(marker in lowered for marker in _TEMPORAL_TYPE_MARKERS):
        return _looks_temporal(value)
    if any(marker in lowered for marker in _NUMERIC_TYPE_MARKERS):
        return _looks_numeric(value)
    if any(marker in lowered for marker in _TEXT_TYPE_MARKERS):
        return True
    return True


def _name_matches(name: str, patterns) -> bool:
    lowered = str(name).casefold()
    for pattern in patterns:
        if pattern.startswith("*"):
            if lowered.endswith(pattern[1:]):
                return True
        elif lowered == pattern:
            return True
    return False


def entry_candidates(
    profile: dict,
    connection,
    table: str,
    column: str | None = None,
    value: str | None = None,
    known=(),
    schema: str | None = None,
    limit: int = 8,
) -> list[dict]:
    """Columns of one table that could be where `value` enters.

    A caller that names a column gets exactly that column back, or an error: a
    typo is worth reporting, not worth working around.

    Otherwise the candidates are the columns a join already points at (`known`,
    the endpoints of the relation graph) plus the indexed or primary-key columns
    whose name looks like a key. A declared edge column is probed even when no
    index covers it — the graph says the join is real, and skipping it would make
    tracing fail on exactly the schemas somebody bothered to describe.
    """
    try:
        # An ambiguous name here means "this probe could not locate the table":
        # the caller is a walk that reports what it managed to read, so ask=False
        # keeps the old fallback instead of failing the whole trace.
        info = describe_table(profile, connection, table, schema, ask=False)
    except DbError:
        return []
    # Every candidate carries the schema the catalogue actually resolved, so the
    # caller can read the column it names. A bare table name that exists twice
    # used to be probed in `public` — where it does not exist — and the empty
    # candidate list read as "no column held this value".
    owner = info.get("schema")
    columns = info.get("columns") or []
    primary = set(info.get("primaryKey") or [])
    indexed: set[str] = set(primary)
    for index in info.get("indexes") or []:
        indexed.update(name for name in (index.get("columns") or []) if name)
    if column:
        for entry in columns:
            if str(entry["name"]).casefold() == str(column).casefold():
                return [
                    {
                        "table": table,
                        "schema": owner,
                        "column": entry["name"],
                        "reason": "named by the caller",
                        "indexed": entry["name"] in indexed,
                        "type": entry.get("type"),
                    }
                ]
        raise DbError(
            "user_error",
            f"{table} has no column named {column}",
            "call describe_table to see the columns of that table",
        )
    wanted = {str(name).casefold() for name in known if name}
    found: list[dict] = []
    for entry in columns:
        name = entry["name"]
        if not _type_fits(entry.get("type"), value):
            continue
        if str(name).casefold() in wanted:
            reason = "an edge of the relation graph points here"
        elif name in primary:
            reason = "primary key"
        elif name in indexed and _name_matches(name, ENTRY_COLUMN_PATTERNS):
            reason = "indexed, and the name looks like a key"
        elif name in indexed:
            reason = "indexed"
        else:
            continue
        found.append(
            {
                "table": table,
                "schema": owner,
                "column": name,
                "reason": reason,
                "indexed": name in indexed,
                "type": entry.get("type"),
            }
        )
    rank = {
        "an edge of the relation graph points here": 0,
        "primary key": 1,
        "indexed, and the name looks like a key": 2,
        "indexed": 3,
    }
    found.sort(key=lambda item: (rank.get(item["reason"], 9), str(item["column"]).casefold()))
    return found[: max(1, int(limit))]


def fetch_matching(
    profile: dict,
    connection,
    table: str,
    column: str,
    values,
    limit: int,
    extra_condition: str | None = None,
    schema: str | None = None,
) -> dict:
    """Rows where `column` holds one of `values`, plus the SQL that found them.

    The values never reach the SQL text: they travel as bind parameters, so a
    value that contains a quote cannot change the statement, and the statement
    the trace reports is the one that ran. One row past `limit` is fetched so
    truncation can be reported instead of guessed.
    """
    kind = profile.get("kind")
    wanted = [value for value in values if value is not None]
    if not wanted:
        return {"columns": [], "rows": [], "truncated": False, "sql": "", "binds": []}
    table, schema = split_qualified(table, schema)
    if kind in ORACLE_LIKE:
        tokens = [f":{index + 1}" for index in range(len(wanted))]
    elif kind == "sqlite":
        tokens = ["?"] * len(wanted)
    else:
        tokens = ["%s"] * len(wanted)
    where = f"{_quote(kind, column)} in ({', '.join(tokens)})"
    if extra_condition:
        where = f"({where}) and ({extra_condition})"
    cap = max(1, int(limit)) + 1
    owner = schema
    if owner is None and kind in PG_LIKE:
        owner = table_schema(profile, connection, table)
    target = qualified(profile, table, exact=True, schema=owner)
    sql = f"select * from {target} where {where}{_limit_clause(kind, cap)}"
    if kind == "sqlite":
        _arm_sqlite_timeout(connection)
    cursor = connection.cursor()
    try:
        cursor.execute(sql, list(wanted))
        columns, rows, more = _rows(cursor, cap)
    finally:
        cursor.close()
        if kind == "sqlite":
            _disarm_sqlite_timeout(connection)
    truncated = bool(more) or len(rows) > limit
    return {
        "columns": columns,
        "rows": rows[: max(1, int(limit))],
        "truncated": truncated,
        "sql": sql,
        "binds": list(wanted),
    }


def bind_value(value, family: str):
    """Coerce one bind value into a target column's family.

    Char and date values stay text (so a leading-zero business key keeps its
    zeros); a numeric target gets a real number. A value that cannot be coerced
    returns None and the caller skips that key with a warning — a bad key must
    never fail the whole trace or preview.
    """
    text = str(value)
    if family == "number":
        try:
            number = float(text)
        except (TypeError, ValueError):
            return None
        return int(number) if number.is_integer() else number
    return text


def count_matching(
    profile: dict,
    connection,
    table: str,
    column: str,
    value,
    allowed: set,
    limit: int = 10,
    schema: str | None = None,
) -> dict:
    """How many rows hold `value` in one column, bounded — for a key preview.

    `allowed` is the set of (folded table, folded column) pairs the catalogue
    said exist; a name outside it is refused before any SQL is built, so a scene
    file cannot turn into an injection vector. The value travels as a bind
    parameter, never as SQL text. One row past `limit` is fetched so `truncated`
    can say "at least this many" without a full COUNT(*).
    """
    kind = profile.get("kind")
    # The scene file stores bare table names, and so does the catalogue behind
    # `allowed`; a caller who passed `sales.customer` is asking about the same
    # table, so the prefix is dropped before the allow-list is consulted.
    table, schema = split_qualified(table, schema)
    folded = (str(table or "").strip().casefold(), str(column or "").strip().casefold())
    if folded not in allowed:
        return {
            "ok": False,
            "reason": "unknown_table_or_column",
            "table": table,
            "column": column,
            "hits": 0,
            "truncated": False,
        }
    wanted = max(1, int(limit))
    found = fetch_matching(profile, connection, table, column, [value], wanted, schema=schema)
    return {
        "ok": True,
        "reason": None,
        "table": table,
        "column": column,
        "hits": len(found["rows"]),
        "truncated": bool(found.get("truncated")),
        "sql": found.get("sql") or "",
    }


def column_family(type_name: str | None) -> str:
    """The binding family a database type belongs to: char / number / date / any.

    Alias and weak matches convert values by family, not by exact type: a
    business key stored as VARCHAR in one table and NUMBER in another still
    compares once both sides are the same Python family. `any` means the type is
    unknown or exotic (JSON, blob) and no conversion is attempted.
    """
    text = str(type_name or "").strip().lower()
    if not text:
        return "any"
    if any(word in text for word in ("date", "time")):
        return "date"
    if any(
        word in text
        for word in ("int", "numeric", "decimal", "number", "float", "double", "real", "money", "bigint", "smallint")
    ):
        return "number"
    if any(word in text for word in ("char", "text", "varchar", "clob", "string", "enum", "uuid")):
        return "char"
    if "bool" in text:
        return "char"
    return "any"


def sample_values(
    profile: dict,
    connection,
    table: str,
    column: str,
    allowed: set,
    limit: int = 10,
    schema: str | None = None,
) -> dict:
    """A few real values of one column, for previewing a business-key alias.

    Deliberately no DISTINCT and no COUNT(*): both would scan the whole table on
    the exact unindexed columns aliases tend to use. We take the first non-null
    `limit` rows (bounded by LIMIT and the statement timeout), then dedupe in
    Python. `allowed` is the set of (folded table, folded column) pairs the
    catalogue said exist — a name outside it is refused before any SQL is built,
    so a scene file cannot turn into an injection vector.
    """
    kind = profile.get("kind")
    table, schema = split_qualified(table, schema)
    folded = (str(table or "").strip().casefold(), str(column or "").strip().casefold())
    if folded not in allowed:
        return {
            "ok": False,
            "reason": "unknown_table_or_column",
            "table": table,
            "column": column,
            "values": [],
            "truncated": False,
        }
    wanted = max(1, int(limit)) + 1
    quoted_column = _quote(kind, column)
    owner = schema
    if owner is None and kind in PG_LIKE:
        owner = table_schema(profile, connection, table)
    target = qualified(profile, table, exact=True, schema=owner)
    where = f"{quoted_column} IS NOT NULL"
    sql = f"select {quoted_column} from {target} where {where}{_limit_clause(kind, wanted)}"
    if kind == "sqlite":
        _arm_sqlite_timeout(connection)
    cursor = connection.cursor()
    try:
        cursor.execute(sql)
        raw = [row[0] for row in cursor.fetchall()]
    finally:
        cursor.close()
        if kind == "sqlite":
            _disarm_sqlite_timeout(connection)
    seen: set = set()
    values: list = []
    for value in raw:
        # The statement already filters NULLs; a driver that still hands one
        # back must not put an empty sample cell in the preview.
        if value is None:
            continue
        marker = str(value)
        if marker in seen:
            continue
        seen.add(marker)
        values.append(_cell(value))
        if len(values) >= limit:
            break
    return {
        "ok": True,
        "reason": None,
        "table": table,
        "column": column,
        "values": values,
        # We read one row past the cap; if the distinct values filled the cap
        # before the rows ran out there may be more the caller did not see.
        "truncated": len(raw) >= wanted or len(seen) >= limit,
    }


def scan_bounded(
    profile: dict,
    connection,
    table: str,
    limit: int,
    schema: str | None = None,
) -> dict:
    """A bounded `select *` for loose (weak) matches that no index can serve.

    Weak matches compare by day or by a time window, which an equality lookup
    cannot express portably. We read at most `limit + 1` rows, under the same
    statement timeout as every other query, and let the caller filter in Python.
    The extra row is only there to report truncation honestly.
    """
    kind = profile.get("kind")
    wanted = max(1, int(limit)) + 1
    owner = schema
    if owner is None and kind in PG_LIKE:
        owner = table_schema(profile, connection, table)
    target = qualified(profile, table, exact=True, schema=owner)
    sql = f"select * from {target}{_limit_clause(kind, wanted)}"
    if kind == "sqlite":
        _arm_sqlite_timeout(connection)
    cursor = connection.cursor()
    try:
        cursor.execute(sql)
        columns, rows, more = _rows(cursor, wanted)
    finally:
        cursor.close()
        if kind == "sqlite":
            _disarm_sqlite_timeout(connection)
    return {
        "columns": columns,
        "rows": rows[: max(1, int(limit))],
        "truncated": bool(more) or len(rows) > limit,
        "sql": sql,
    }


def weak_candidates(
    profile: dict,
    connection,
    table: str,
    column: str,
    values,
    op: str,
    minutes: int,
    limit: int,
    schema: str | None = None,
) -> dict:
    """Bounded rows matching a loose rule, with the rule pushed into SQL.

    A WHERE-less scan plus a Python filter missed a target that sat past the
    row cap. The condition now goes into the statement with every value bound,
    so a match at row 80 is reached and no value appears in the SQL text. The
    same statement timeout and LIMIT+1 truncation reporting apply.
    """
    import datetime

    kind = profile.get("kind")
    wanted = [value for value in values if value is not None]
    if not wanted:
        return {"columns": [], "rows": [], "truncated": False, "sql": "", "binds": []}
    table, schema = split_qualified(table, schema)
    if kind in ORACLE_LIKE:
        tokens = [f":{index + 1}" for index in range(len(wanted))]
    elif kind == "sqlite":
        tokens = ["?"] * len(wanted)
    else:
        tokens = ["%s"] * len(wanted)

    binds: list = []
    pieces: list[str] = []
    col = _quote(kind, column)
    if op == "eq":
        pieces.append(f"{col} in ({', '.join(tokens)})")
        binds = [str(value) for value in wanted]
    elif op == "same_day":
        for value in wanted:
            day = str(value)[:10]
            try:
                end = (datetime.date.fromisoformat(day) + datetime.timedelta(days=1)).isoformat()
            except ValueError:
                continue
            pieces.append(f"({col} >= ? and {col} < ?)")
            binds.extend([day, end])
    elif op == "within_minutes":
        window = max(0, int(minutes))
        for value in wanted:
            try:
                moment = datetime.datetime.fromisoformat(str(value)[:19])
            except ValueError:
                continue
            low = (moment - datetime.timedelta(minutes=window)).isoformat(sep=" ")
            high = (moment + datetime.timedelta(minutes=window)).isoformat(sep=" ")
            pieces.append(f"({col} >= ? and {col} <= ?)")
            binds.extend([low, high])
    if not pieces or not binds:
        return {"columns": [], "rows": [], "truncated": False, "sql": "", "binds": []}
    if kind in ORACLE_LIKE and op in ("same_day", "within_minutes"):
        # Oracle does implicit string -> TIMESTAMP conversion using NLS_DATE_FORMAT
        # (usually DD-MON-YY), so an ISO string bind raises ORA-01843. Bind real
        # datetime objects instead; the rules below only build ISO strings here,
        # so conversion is safe. The target column stays bare (no function wrap),
        # which keeps an index on it usable.
        converted = []
        for bind in binds:
            text = str(bind)
            try:
                converted.append(datetime.datetime.fromisoformat(text) if len(text) > 10
                                 else datetime.datetime.strptime(text, "%Y-%m-%d"))
            except ValueError:
                converted.append(bind)
        binds = converted
    # Pieces use ? internally. SQLite keeps it; PG/MySQL use %s; Oracle needs
    # positional :N tokens so each bind is numbered in statement order.
    where = " or ".join(pieces)
    if kind in ORACLE_LIKE:
        seat = iter(f":{index + 1}" for index in range(len(binds)))
        where = "".join(next(seat) if ch == "?" else ch for ch in where)
    elif kind != "sqlite":
        where = where.replace("?", "%s")
    cap = max(1, int(limit)) + 1
    owner = schema
    if owner is None and kind in PG_LIKE:
        owner = table_schema(profile, connection, table)
    target = qualified(profile, table, exact=True, schema=owner)
    sql = f"select * from {target} where {where}{_limit_clause(kind, cap)}"
    if kind == "sqlite":
        _arm_sqlite_timeout(connection)
    cursor = connection.cursor()
    try:
        cursor.execute(sql, list(binds))
        columns, rows, more = _rows(cursor, cap)
    finally:
        cursor.close()
        if kind == "sqlite":
            _disarm_sqlite_timeout(connection)
    return {
        "columns": columns,
        "rows": rows[: max(1, int(limit))],
        "truncated": bool(more) or len(rows) > limit,
        "sql": sql,
        "binds": list(binds),
    }


# --------------------------------------------------------------------------- #
# DDL

def table_ddl(profile: dict, connection, table: str, schema: str | None = None) -> dict:
    """Return a CREATE TABLE statement for one table.

    SQLite keeps the original text in `sqlite_master`, so that is returned
    verbatim. Every other engine is rebuilt from the column metadata that
    `describe_table` already reads, which works without extra privileges and
    keeps the four engines consistent.
    """
    kind = profile.get("kind")
    table, schema = split_qualified(table, schema)
    if kind == "sqlite":
        cursor = connection.cursor()
        try:
            cursor.execute(
                "select sql from sqlite_master where type in ('table', 'view') and name = ?",
                (table,),
            )
            row = cursor.fetchone()
        finally:
            cursor.close()
        if not row or not row[0]:
            raise DbError(
                "user_error",
                f"no DDL recorded for {table}",
                "virtual tables and internal objects do not keep their statement",
            )
        return {
            "table": table,
            "schema": None,
            "ddl": row[0].strip().rstrip(";") + ";",
            "source": "sqlite_master",
        }

    info = describe_table(profile, connection, table, schema)
    effective = info.get("schema") or None
    # `describe_table` resolves the spelling Oracle actually stores; quote that,
    # not the argument, or a quoted lower-case table comes back upper-cased.
    resolved = info.get("table") or table
    quote = _quote_exact if kind in ORACLE_LIKE else _quote
    if effective and kind in ("postgres", "gauss", "oracle", "dameng", "mysql"):
        target = f"{_quote(kind, effective)}.{quote(kind, resolved)}"
    else:
        target = quote(kind, resolved)

    lines: list[str] = []
    for column in info["columns"]:
        piece = f"  {_quote(kind, column['name'])} {column['type'] or 'text'}"
        if not column["nullable"] and not column["primaryKey"]:
            piece += " not null"
        if column.get("default") not in (None, ""):
            piece += f" default {column['default']}"
        lines.append(piece)
    if info["primaryKey"]:
        keys = ", ".join(_quote(kind, name) for name in info["primaryKey"])
        lines.append(f"  primary key ({keys})")
    return {
        "table": table,
        "schema": effective,
        "ddl": f"create table {target} (\n" + ",\n".join(lines) + "\n);",
        "source": "columns",
    }


# --------------------------------------------------------------------------- #
# queries


def _read_cursor(connection, kind: str, is_write: bool, statement: str = ""):
    """A cursor that does not pull the whole result set into memory.

    A client-side cursor fetches every row on `execute()`, so `max_rows` only
    trimmed what was *rendered* while the driver had already buffered a million
    rows. A server-side cursor sends the query and reads rows on demand, which is
    what makes the row cap a real bound on memory.

    Only a statement that returns rows may be wrapped: PostgreSQL's named cursor
    becomes `DECLARE … CURSOR FOR <sql>`, and a `SET`, `SHOW` or `EXPLAIN` is not
    legal there. Those go through the ordinary cursor — they return a handful of
    rows at most.
    """
    if is_write or not _returns_rows(statement):
        return connection.cursor()
    try:
        if kind in PG_LIKE:
            # psycopg3's named cursor needs a transaction block; the caller is in
            # one already (the connection is not autocommit), so this is safe.
            return connection.cursor(name="db_mcp_read")
        if kind == "mysql":
            import pymysql

            return connection.cursor(pymysql.cursors.SSCursor)
    except Exception:  # noqa: BLE001 - fall back to the plain cursor
        pass
    return connection.cursor()


def execute_sql(profile: dict, connection, sql: str, max_rows: int, full_text: bool = False) -> dict:
    ensure_readable(sql, profile)
    kind = profile.get("kind")
    statement = statements_of(sql, kind)[0]
    started = time.perf_counter()
    # The first keyword is not enough: `with x as (delete … returning *) select …`
    # starts with `with` but changes rows, and used to be rolled back here.
    is_write = not read_only_statement(statement, kind)
    armed: int | None = None
    if kind == "sqlite":
        armed = _arm_sqlite_timeout(connection)
    cursor = _read_cursor(connection, kind, is_write, statement)
    affected = None
    try:
        if kind in ORACLE_LIKE and profile.get("readOnly"):
            try:
                if kind == "dameng":
                    # Dameng refuses SET TRANSACTION while a transaction is
                    # already open (-6510); start from a clean boundary.
                    connection.rollback()
                cursor.execute("SET TRANSACTION READ ONLY")
            except Exception:  # noqa: BLE001 - not every session allows the switch
                pass
        try:
            cursor.execute(statement)
            columns, rows, truncated = _rows(cursor, max_rows, full_text)
        except Exception as error:  # noqa: BLE001 - re-raised as a DbError below
            if _is_timeout(error):
                raise _timeout_error(kind, error, armed) from error
            raise

        if is_write:
            affected = _affected_rows(cursor)
        if not is_write or profile.get("readOnly"):
            # Reads (and anything on a read-only source) must not hold the session
            # open in a transaction; writes need the commit below instead.
            if not connection_autocommit(kind):
                try:
                    connection.rollback()
                except Exception:  # noqa: BLE001 - nothing to roll back
                    pass
        else:
            # No engine here autocommits by default: `sqlite3.connect` runs in the
            # legacy implicit-transaction mode, and MySQL/PostgreSQL/Oracle are
            # explicit-commit. A write not committed here dies with the connection.
            connection.commit()
    finally:
        cursor.close()
        if kind == "sqlite":
            _disarm_sqlite_timeout(connection)
    result = {
        "sql": sql,
        "columns": columns,
        "rows": rows,
        "rowCount": len(rows),
        "truncated": truncated,
        "elapsedMs": int((time.perf_counter() - started) * 1000),
    }
    if affected is not None:
        result["affectedRows"] = affected
    return result


def _affected_rows(cursor) -> int | None:
    """Rows touched by a write, when the driver reports it.

    `rowcount` is -1 for statements whose count is unknown (and some drivers raise
    instead), so anything but a real, non-negative int becomes `None`.
    """
    try:
        value = cursor.rowcount
    except Exception:  # noqa: BLE001 - drivers without a usable rowcount
        return None
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def connection_autocommit(kind: str) -> bool:
    return kind == "sqlite"


def sample_rows(profile: dict, connection, table: str, limit: int, schema: str | None) -> dict:
    kind = profile.get("kind")
    table, schema = split_qualified(table, schema)
    owner = schema
    if kind in ORACLE_LIKE:
        # Resolve the spelling the catalog stores before quoting: `_quote` folds
        # to upper case, which misses a table created with a quoted lower-case name.
        owner = ((schema or (profile.get("config") or {}).get("schema") or (profile.get("config") or {}).get("user") or "") or "").upper() or None
        cursor = connection.cursor()
        try:
            table = _oracle_catalog_name(cursor, owner, table)
        finally:
            cursor.close()
    elif owner is None and kind in PG_LIKE:
        # A server-level source may hold the table in a schema other than the
        # session's search_path; the bare name would look in `public` only.
        owner = pick_schema(profile, connection, table, schema)
    sql = f"SELECT * FROM {qualified(profile, table, exact=True, schema=owner)}{_limit_clause(kind, limit)}"
    result = execute_sql(profile, connection, sql, limit)
    result["table"] = table
    result["schema"] = owner or (profile.get("config") or {}).get("schema") or None
    return result


def explain_query(profile: dict, connection, sql: str) -> dict:
    ensure_readable(sql, profile)
    kind = profile.get("kind")
    statement = statements_of(sql, kind)[0]
    cursor = connection.cursor()
    try:
        if kind == "sqlite":
            cursor.execute(f"EXPLAIN QUERY PLAN {statement}")
            plan = "\n".join(" | ".join(str(part) for part in row) for row in cursor.fetchall())
        elif kind in PG_LIKE:
            cursor.execute(f"EXPLAIN {statement}")
            plan = "\n".join(str(row[0]) for row in cursor.fetchall())
        elif kind == "mysql":
            cursor.execute(f"EXPLAIN {statement}")
            header = [str(description[0]) for description in (cursor.description or [])]
            plan = "\n".join(" | ".join(f"{key}={value}" for key, value in zip(header, row)) for row in cursor.fetchall())
        elif kind == "dameng":
            # Dameng has no DBMS_XPLAN; `EXPLAIN FOR` returns the plan rows
            # directly, with the same header=value layout as MySQL's EXPLAIN.
            cursor.execute(f"EXPLAIN FOR {statement}")
            header = [str(description[0]) for description in (cursor.description or [])]
            plan = "\n".join(" | ".join(f"{key}={value}" for key, value in zip(header, row)) for row in cursor.fetchall())
        elif kind == "oracle":
            cursor.execute(f"EXPLAIN PLAN FOR {statement}")
            cursor.execute("select plan_table_output from table(dbms_xplan.display(null, null, 'BASIC'))")
            plan = "\n".join(str(row[0]) for row in cursor.fetchall())
        else:
            raise DbError("user_error", f"unsupported datasource kind: {kind}")
    finally:
        cursor.close()
    return {"sql": statement, "plan": plan}

