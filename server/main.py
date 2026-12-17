"""db-mcp: the MCP server that lets the agent read the databases registered in
the dsh-db-mcp plugin panel.

Run over stdio (the plugin Host half spawns it):

    python main.py

Every tool re-reads `datasources.json` and `secrets.json`, so sources added or
edited in the panel are visible without a restart. Tools never return passwords.
"""

from __future__ import annotations

import functools
import inspect
import json
import os
import sys
import time
from typing import Any, Optional

from mcp.server.fastmcp import FastMCP

import aggregate
import audit
import engines
import mining
import relations
import scenes
import tracing
import writes
import store

DEFAULT_MAX_ROWS = int(os.environ.get("DB_MCP_MAX_ROWS") or 200)
# A business-key preview only needs to prove "this value reaches this column";
# a handful of rows is enough, and it keeps the bounded query cheap.
PREVIEW_LIMIT = 10
HARD_MAX_ROWS = int(os.environ.get("DB_MCP_MAX_ROWS_HARD") or 2000)
# A table listing is a menu, not a result set: `list_tables` answers with names
# and types, so the same row cap that bounds a query is far too small for a
# catalogue that legitimately holds a few thousand tables. The panel asks for
# `limit` only when it needs the whole list, and this is the ceiling it hits.
TABLE_LIST_DEFAULT = 500
TABLE_LIST_MAX = int(os.environ.get("DB_MCP_MAX_TABLES") or 5000)

USAGE = """usage: main.py [--stdio | --http | --sse] [--host HOST] [--port PORT] [--path PATH]

  --stdio     speak MCP over stdin/stdout (default; what the DSH plugin spawns)
  --http      serve streamable HTTP at --path (for VS Code, Cursor, Codex, Claude)
  --sse       serve the older SSE transport at /sse
  --host      interface to bind for --http/--sse (default 127.0.0.1)
  --port      port to bind for --http/--sse (default 8000)
  --path      streamable-HTTP path (default /dsh-db-mcp)

The same registry is read in every mode, so an HTTP client sees exactly the
data sources the panel manages. DB_MCP_TRANSPORT, DB_MCP_HOST, DB_MCP_PORT and
DB_MCP_PATH set the same four options through the environment.
"""

TRANSPORTS = {"stdio", "sse", "streamable-http"}
DEFAULT_PATH = "/dsh-db-mcp"

# Who may bypass the connect retry window. The panel's Test button is a person
# asking *now*, so it must not be answered from a window an earlier automatic
# attempt left behind. Nothing on the wire can distinguish that press from an
# agent's call: both arrive as `test_connection` with `manual`, and the schema
# has to keep advertising the argument because the panel sends it. The only
# place the difference is real is *who started this process*. The Host sets
# this variable for the stdio child it spawns itself, which is the child the
# panel's Test button talks to; the HTTP child and an outside client's stdio
# entry never carry it, so `manual` from them changes nothing.
HOST_STDIO_MARKER = "DB_MCP_HOST_STDIO"


def _transport_args(argv: list[str]) -> dict:
    """Parse the transport flags without pulling in argparse at import time."""
    options = {
        "transport": (os.environ.get("DB_MCP_TRANSPORT") or "stdio").strip() or "stdio",
        "host": os.environ.get("DB_MCP_HOST") or "127.0.0.1",
        "port": os.environ.get("DB_MCP_PORT") or "8000",
        "path": os.environ.get("DB_MCP_PATH") or DEFAULT_PATH,
        "help": False,
    }
    index = 0
    while index < len(argv):
        arg = argv[index]
        if arg in ("--help", "-h"):
            options["help"] = True
            index += 1
        elif arg == "--stdio":
            options["transport"] = "stdio"
            index += 1
        elif arg in ("--http", "--streamable-http"):
            options["transport"] = "streamable-http"
            index += 1
        elif arg == "--sse":
            options["transport"] = "sse"
            index += 1
        elif arg in ("--transport", "--host", "--port", "--path"):
            if index + 1 >= len(argv):
                raise SystemExit(f"{arg} needs a value\n{USAGE}")
            options[arg[2:]] = argv[index + 1]
            index += 2
        elif arg.startswith("--transport=") or arg.startswith("--host=") or arg.startswith("--port=") or arg.startswith("--path="):
            name, _, value = arg[2:].partition("=")
            options[name] = value
            index += 1
        else:
            raise SystemExit(f"unknown argument: {arg}\n{USAGE}")
    normalised = options["transport"].strip().lower()
    if normalised == "http":
        normalised = "streamable-http"
    if normalised not in TRANSPORTS:
        raise SystemExit(f"unknown transport: {options['transport']}\n{USAGE}")
    options["transport"] = normalised
    try:
        port = int(options["port"])
    except (TypeError, ValueError):
        raise SystemExit(f"port must be a number, got {options['port']!r}\n{USAGE}")
    if not 1 <= port <= 65535:
        raise SystemExit(f"port must be between 1 and 65535, got {port}\n{USAGE}")
    options["port"] = port
    options["host"] = str(options["host"]).strip() or "127.0.0.1"
    path = str(options["path"]).strip() or DEFAULT_PATH
    if not path.startswith("/"):
        path = "/" + path
    options["path"] = path
    return options


ARGS = _transport_args(sys.argv[1:])

mcp = FastMCP(
    "db-mcp",
    instructions=(
        "Work with the databases the user registered in the DSH Data sources panel. "
        "Start with list_datasources, then list_tables, describe_table and finally "
        "execute_sql. execute_sql runs any single statement: SELECT and EXPLAIN when "
        "the source is read-only, INSERT/UPDATE/DELETE/DDL only when writes are "
        "enabled. Prefer these tools over guessing table names. To join tables, call "
        "list_edges for the relation graph instead of guessing the key columns; "
        "discover_relations imports the declared foreign keys, and propose_relation "
        "records a join the catalog does not declare."
    ),
    host=ARGS["host"],
    port=ARGS["port"],
    streamable_http_path=ARGS["path"],
)


def manual_probe_allowed() -> bool:
    """Whether this process was started by the Host for the panel's own use.

    The retry window exists so a burst of automatic attempts does not each wait
    out the same connect deadline; a person pressing Test should always get a
    real attempt. `manual` on the wire cannot express that difference — an agent
    or any outside client can send it too — so the answer comes from how this
    process was started: only the Host's own stdio child carries the marker, and
    only over stdio. The HTTP endpoint is a listening port by definition, and an
    outside client's stdio entry is spawned from a config file we do not control.
    """
    if ARGS["transport"] != "stdio":
        return False
    return (os.environ.get(HOST_STDIO_MARKER) or "").strip() == "1"


# `limits` holds two numbers, and each tool owns exactly one of them: the panel
# labels them "rows per sample" and "rows per query". Reading only `maxRows` for
# both made the panel's sample number decorative — a `sample_rows` with no
# argument answered 20 no matter what the panel said.
ROW_DEFAULTS = {"sampleRows": 20, "maxRows": DEFAULT_MAX_ROWS}


def _row_default(key: str = "maxRows") -> int:
    """The default row cap for one setting, re-read per call.

    The panel writes `limits.<key>` into `settings.json`, and a process that an
    outside client started cannot be restarted by us — so the number is read here
    rather than captured when the interpreter came up.
    """
    limits = store.load_settings().get("limits")
    if isinstance(limits, dict):
        value = limits.get(key)
        if isinstance(value, int) and not isinstance(value, bool) and value > 0:
            return min(value, HARD_MAX_ROWS)
    return ROW_DEFAULTS.get(key, DEFAULT_MAX_ROWS)


def _clamp_rows(limit: Optional[int], key: str = "maxRows") -> int:
    """Bound a caller's row count, falling back to the panel's number for `key`.

    An explicit number is the caller's own choice up to `HARD_MAX_ROWS`; only the
    unnamed case takes the panel's setting. That separation is what keeps a model
    able to ask for more rows while a bare call still obeys the panel.
    """
    default = _row_default(key)
    try:
        value = int(limit) if limit is not None else default
    except (TypeError, ValueError):
        value = default
    if value <= 0:
        value = default
    return min(value, HARD_MAX_ROWS)


def _table_limit(limit: Optional[int]) -> int:
    """Bound how many tables one listing carries.

    Unlike `_clamp_rows` this does not read the panel's row settings: a row cap
    of 200 would cut a 714-table catalogue down to its first schema, and the
    structure view has no reason to obey a query cap. `TABLE_LIST_MAX` is the
    only ceiling, and it is high enough that "the whole catalogue" fits.
    """
    try:
        value = int(limit) if limit is not None else TABLE_LIST_DEFAULT
    except (TypeError, ValueError):
        value = TABLE_LIST_DEFAULT
    if value <= 0:
        value = TABLE_LIST_DEFAULT
    return min(value, TABLE_LIST_MAX)


def _error(error: Exception) -> dict:
    if isinstance(error, (engines.DbError, store.StoreError, writes.WriteBlocked)):
        payload = {"ok": False, "error": {"code": error.code, "message": error.message}}
        if error.hint:
            payload["error"]["hint"] = error.hint
        schemas = getattr(error, "schemas", None)
        if schemas:
            # Top level on purpose: the panel reads `schemas` beside `error`, the
            # same shape the Host's own `needs_schema` answer uses.
            payload["schemas"] = [str(name) for name in schemas]
        return payload
    # A driver exception that reached this far is almost always about the SQL
    # itself (a syntax error, a missing table) rather than about the plugin's own
    # machinery, so it is a `db_error`. `infra_error` is reserved for the cases
    # that really are ours — see `engines` where the driver is imported and the
    # connection is opened.
    return {
        "ok": False,
        "error": {"code": "db_error", "message": f"{type(error).__name__}: {error}"},
    }


def _open(datasource: Optional[str]):
    profile, secrets = store.resolve(datasource)
    password = store.password_of(profile, secrets)
    return profile, engines.connect(profile, password)


def _source(profile: dict) -> dict:
    config = profile.get("config") or {}
    kind = profile.get("kind")
    if kind == "sqlite":
        target = config.get("file") or ""
    elif kind == "oracle":
        target = f"{config.get('host')}:{config.get('port') or 1521}/{config.get('serviceName') or config.get('sid') or ''}"
    elif kind in ("gauss", "mysql", "postgres") and isinstance(config.get("hosts"), list) and len(config["hosts"]) > 1:
        default_port = config.get("port") or (5432 if kind in ("gauss", "postgres") else 3306)
        nodes = ",".join(str(node.get("host")) for node in config["hosts"] if isinstance(node, dict))
        target = f"{nodes}:{default_port}/{config.get('database') or ''}"
    else:
        target = f"{config.get('host')}:{config.get('port') or ''}/{config.get('database') or ''}"
    return {
        "id": profile.get("id"),
        "name": profile.get("name"),
        "kind": kind,
        "readOnly": bool(profile.get("readOnly")),
        "target": target,
    }


def _remember_catalog(profile: dict, tables=(), columns=()) -> None:
    """Fold metadata just read into the local catalog cache, without querying data.

    `list_tables` contributes table names, `describe_table` contributes typed
    columns and `discover_relations` contributes column names on both ends. Each
    call merges into what is already cached, so a walk through the panel builds a
    usable directory over time, and only the tables this call actually looked at
    get a fresh read time — a filtered listing cannot make the rest look new.

    Every table is keyed by its schema as well as its name: ``sales.orders`` and
    ``archive.orders`` are different tables, and a cache that stored both as
    ``orders`` let the second describe overwrite the first. Callers hand over the
    schema the engine reported beside the name — ``(schema, table)`` and
    ``(schema, table, column, type)`` — and a caller that only has a bare name
    still works. SQLite keeps plain names (see ``store.catalog_key``).

    The write is best-effort: a broken cache must not turn a successful metadata
    read into an error. It is not silent, though: a failed write is counted and
    the last reason kept, so the diagnostics page can explain why previews keep
    saying "not checked".
    """
    touched: list = []
    payload: dict | None = None
    schema = store.catalog_schema(profile)
    try:
        # Read, merge and write under one lock: two describe_table calls running
        # on different worker threads would otherwise each load the cache, each
        # merge their own table, and the second write would drop the first.
        # `document_lock` is reentrant, so save_catalog may take it again.
        with store.document_lock(store.catalog_path(profile, schema)):
            catalog = store.load_catalog(profile, schema) or {"tables": {}}
            known = catalog.get("tables")
            if not isinstance(known, dict):
                known = {}
                catalog["tables"] = known
            kind = profile.get("kind")

            def keyed(owner, name) -> str:
                return store.catalog_key(owner if isinstance(owner, str) else None, str(name), kind=kind)

            typed: dict[str, dict] = {}
            for item in tables or ():
                if isinstance(item, (tuple, list)) and not isinstance(item, str):
                    owner = item[0] if len(item) > 0 else None
                    name = item[1] if len(item) > 1 else None
                else:
                    owner, name = None, item
                key = keyed(owner, "" if name is None else name)
                if not key:
                    continue
                entry = known.setdefault(key, {})
                if not isinstance(entry, dict):
                    entry = {}
                    known[key] = entry
                entry.setdefault("columns", {})
                touched.append(key)
            for item in columns or ():
                if isinstance(item, (tuple, list)) and not isinstance(item, str) and len(item) >= 4:
                    owner, table, column, type_name = item[0], item[1], item[2], item[3]
                else:
                    owner = None
                    table, column, type_name = item
                table_key = keyed(owner, "" if table is None else table)
                if not table_key:
                    continue
                entry = known.setdefault(table_key, {})
                if not isinstance(entry, dict):
                    entry = {}
                    known[table_key] = entry
                cols = entry.get("columns")
                if not isinstance(cols, dict):
                    cols = {}
                    entry["columns"] = cols
                key = str(column)
                # A union from foreign keys has no type; never let it erase a type
                # a describe_table call already recorded for the same column.
                if key not in cols or cols[key] is None or type_name is not None:
                    cols[key] = type_name
                typed.setdefault(table_key, {})[key] = cols[key]
            payload = typed
            # `read` names exactly what this call saw, so save_catalog restamps
            # those tables and leaves every other table's read time alone.
            read = [(name, payload.get(name) if payload else None) for name in touched]
            for table, columns_seen in (payload or {}).items():
                if all(name != table for name in touched):
                    read.append((table, columns_seen))
            store.save_catalog(profile, catalog, schema=schema, read=read)
    except Exception as error:  # noqa: BLE001 - the cache is an aid, never the answer
        store.note_catalog_failure(f"{type(error).__name__}: {error}")
        return
    store.note_catalog_success()


def _inline_profile(kind: str, config: Any, read_only: Optional[bool]) -> dict:
    if not isinstance(config, dict):
        raise store.StoreError("user_error", "inline test needs a config object", "pass kind plus config")
    if kind not in ("sqlite", "postgres", "gauss", "mysql", "oracle"):
        raise store.StoreError("user_error", f"unsupported datasource kind: {kind}")
    return {
        "id": None,
        "name": "inline test",
        "kind": kind,
        "config": config,
        "readOnly": True if read_only is None else bool(read_only),
        "tags": [],
    }


def _unique_columns(
    profile: dict,
    connection,
    table: str,
    schema: Optional[str],
    cache: dict[str, set[str]],
) -> set[str]:
    """The columns of `table` that are unique on their own.

    Only a single-column key makes its column unique: `ledger(account_no, seq)`
    has `account_no` repeating across `seq`, so taking every key column would call
    it unique and leave a join that clearly points at `account` ambiguous.
    """
    key = str(table).casefold()
    if key in cache:
        return cache[key]
    try:
        # Mining reads a list of candidate joins and orients each one. An
        # ambiguous table name cannot be resolved here without asking, and asking
        # would abort the whole batch over one table, so this one keeps the old
        # fallback: the pair lands under `ambiguous` instead of vanishing.
        info = engines.describe_table(profile, connection, table, schema, ask=False)
    except Exception:  # noqa: BLE001 - an unreadable table is just unknown
        cache[key] = set()
        return cache[key]
    covered: set[str] = set()
    primary = [name for name in (info.get("primaryKey") or []) if name]
    if len(primary) == 1:
        covered.add(primary[0])
    for index in info.get("indexes") or []:
        columns = [name for name in index.get("columns") or [] if name]
        if bool(index.get("unique")) and len(columns) == 1:
            covered.add(columns[0])
    cache[key] = {name.casefold() for name in covered}
    return cache[key]


def _scan_schema(profile: dict, connection, schema: Optional[str]) -> Optional[str]:
    """The one schema a whole-source read needs, asked only when there is something to read.

    `engines.scan_schema` is the same rule, but it answers a model in its own
    `user_error` wording. A panel button cannot type an answer, so the same
    refusal travels as `needs_schema` with the candidate list attached — that
    list is what fills the picker beside the button.
    """
    try:
        return engines.scan_schema(profile, connection, schema)
    except engines.DbError as error:
        raise engines.DbError(
            "needs_schema",
            error.message,
            error.hint,
            schemas=engines.user_schemas(profile, connection),
        ) from error


def _orient(profile: dict, connection, schema: Optional[str], pairs: list[dict]) -> tuple[list[dict], list[dict]]:
    """Decide which side of each pair is the parent, or report why it cannot.

    An equality says the columns are equal, not who owns whom. The catalog
    answers it: the side whose column is unique on its own is the parent (`to`),
    the other side is the child (`from`). A pair where neither side looks unique,
    or where both do, is reported instead of guessed into the graph.
    """
    found: list[dict] = []
    ambiguous: list[dict] = []
    cache: dict[str, set[str]] = {}
    for item in pairs:
        left = item["left"]
        right = item["right"]
        left_unique = str(left["column"]).casefold() in _unique_columns(profile, connection, left["table"], schema, cache)
        right_unique = str(right["column"]).casefold() in _unique_columns(
            profile, connection, right["table"], schema, cache
        )
        if left_unique == right_unique:
            ambiguous.append({**item, "reason": "both unique" if left_unique else "neither unique"})
            continue
        parent, child = (left, right) if left_unique else (right, left)
        row = {
            "table": child["table"],
            "column": child["column"],
            "refTable": parent["table"],
            "refColumn": parent["column"],
            "name": item.get("name") or f"seen {item['hits']} time(s)",
        }
        # Where the join was read, so the edge itself can point a reader at the
        # mapper that writes it. The graph is what someone opens weeks later; the
        # scan report is gone by then.
        if item.get("places"):
            row["places"] = list(item["places"])
        found.append(row)
    return found, ambiguous


def _audited(fn):
    """Record one audit line per call, when this process owns the log.

    Every tool goes through here, and whoever started this process decides
    whether the log is ours: the Host sets `DB_MCP_AUDIT=1` for the process it
    starts for an outside client, and leaves it unset for its own stdio child,
    whose calls the Host records itself. One call is logged once, by whoever owns
    it — `audit.record` is a no-op when this process does not.

    The same wrapper refreshes the switches that live in `settings.json`, so a
    change made in the panel is in force on the next call rather than at the next
    restart this process may never get.

    `functools.wraps` keeps the signature FastMCP reads for the tool schema.
    """

    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        started = time.time()
        engines.apply_settings()
        # FastMCP calls tools by keyword, but a direct call in the tests may not:
        # zip the extra positional ones back onto the parameter names so the
        # recorded line always carries `datasource`, `sql` and `table`.
        call = dict(kwargs)
        names = list(inspect.signature(fn).parameters)
        for index, value in enumerate(args):
            if index < len(names):
                call.setdefault(names[index], value)
        outcome = None
        failure = None
        try:
            outcome = fn(*args, **kwargs)
            return outcome
        except BaseException as error:  # noqa: BLE001 - re-raised, but logged first
            failure = error
            raise
        finally:
            audit.record(fn.__name__, call, started, outcome, failure)

    return wrapper


@mcp.tool()
@_audited
def test_connection(
    datasource: Optional[str] = None,
    kind: Optional[str] = None,
    config: Optional[dict] = None,
    password: Optional[str] = None,
    read_only: Optional[bool] = None,
    manual: Optional[bool] = None,
) -> dict:
    """Log in to a database and run one trivial query, without returning data.

    Use a stored `datasource` id, or pass `kind` plus `config` (and optionally
    `password`, `read_only`) to test a connection that has not been saved yet.
    Returns the server banner, the connected user, the database/schema and how
    long the login took.

    `manual` is set by the panel's Test button: it clears the retry window a
    previous timeout left on that datasource, so an explicit press always gets a
    real attempt. Without it the window still answers immediately, which is what
    keeps a burst of automatic attempts from each waiting out the same deadline.

    Only the Host's own stdio child — the one the panel talks to — honours it.
    Over HTTP, or from a client that spawned this process from its own config,
    `manual` is accepted and ignored, so no outside caller can decide to skip the
    window.
    """
    try:
        if kind and config is not None:
            profile = _inline_profile(kind, config, read_only)
            secret = password
        else:
            profile, secrets = store.resolve(datasource)
            secret = password if password is not None else store.password_of(profile, secrets)
        result = engines.probe(profile, secret, manual=manual is True and manual_probe_allowed())
        return {**result, "datasource": _source(profile)}
    except Exception as error:  # noqa: BLE001 - reported as structured data
        payload = _error(error)
        payload["latencyMs"] = 0
        return payload


@mcp.tool()
@_audited
def list_datasources() -> dict:
    """List the database connections the user registered in DSH.

    Call this first. Use the returned `id` as the `datasource` argument of the
    other tools. There is no default source: with one configured you may omit
    `datasource`, with several you must name it.

    Each source also carries its `group` — the name it was filed under in the
    Data sources panel, or `""` when it has none. That is the value
    `execute_sql_many` accepts to run one statement across the whole group.
    """
    try:
        sources = store.all_sources()
        return {
            "ok": True,
            # The group is added here, not in `_source()`: every other tool
            # answers with the same source card it always has.
            "datasources": [
                {**_source(source), "group": source.get("group") or ""} for source in sources
            ],
            "count": len(sources),
        }
    except Exception as error:  # noqa: BLE001 - reported as structured data
        return _error(error)


@mcp.tool()
@_audited
def list_tables(
    datasource: Optional[str] = None,
    schema: Optional[str] = None,
    limit: Optional[int] = None,
) -> dict:
    """List the tables and views of one datasource.

    `datasource` is an id from list_datasources; when only one source is
    configured it may be omitted. `schema` narrows the listing when the engine
    has several schemas.

    The engine's own schemas (`pg_catalog`, `dbe_perf`, `mysql`, …) are listed
    along with the user's tables: on a server like openGauss they can outnumber
    them several times over, so read `schemas` — which always names every schema
    in the catalogue — and pass `schema` to narrow the listing when you only want
    one.

    `limit` caps how many table entries come back (default 500). `total` is the
    real count and `truncated` says the cap was hit; `schemas` always covers the
    whole catalogue, so a schema whose tables fell past the cap is still named.
    """
    try:
        profile, (connection, close) = _open(datasource)
        try:
            result = engines.list_tables(profile, connection, schema, limit=_table_limit(limit))
        finally:
            close()
        _remember_catalog(profile, tables=[
            (t.get("schema"), t.get("name")) for t in (result.get("tables") or []) if isinstance(t, dict)
        ])
        return {"ok": True, "datasource": _source(profile), **result}
    except Exception as error:  # noqa: BLE001
        return _error(error)


@mcp.tool()
@_audited
def describe_table(table: str, datasource: Optional[str] = None, schema: Optional[str] = None) -> dict:
    """Describe one table: columns, types, nullability, defaults and primary key.

    Also reports `indexes` (name, columns, whether unique), `comment` and the
    per-column `comment`, and `rowEstimate` — the planner's row count, not a
    `count(*)`. Any of those the engine or the permissions cannot answer comes
    back as `[]` or `null`; the describe call still succeeds. Call this before
    writing SQL so the column names are exact.

    What joins this table to another is not here: call list_edges, which reports
    the relation graph for the whole datasource.

    `schema` names the one to read. A source pointed at a whole server can hold
    the same table name twice — `sales.customer` next to `archive.customer` — so a
    call that names neither a schema nor a source pinned to one is answered from
    the catalogue when exactly one schema holds the name, and refused with both
    candidates otherwise. Ask which one the caller means rather than picking.
    """
    try:
        profile, (connection, close) = _open(datasource)
        try:
            result = engines.describe_table(profile, connection, table, schema)
        finally:
            close()
        _remember_catalog(profile, columns=[
            (result.get("schema"), result.get("table"), c.get("name"), c.get("type"))
            for c in (result.get("columns") or []) if isinstance(c, dict)
        ])
        return {"ok": True, "datasource": _source(profile), **result}
    except Exception as error:  # noqa: BLE001
        return _error(error)


@mcp.tool()
@_audited
def list_edges(
    datasource: Optional[str] = None,
    status: Optional[str] = None,
    source: Optional[str] = None,
) -> dict:
    """List the relation graph: which column joins which, and how far it is trusted.

    This is the only place that answers "what joins what". An edge is
    directional like a foreign key: `from` holds the value (the many side), `to`
    is what it points at (the one side), so `T_TRANS.ORDER_ID -> T_ORDER.ID`.

    `status` narrows to one of pending, confirmed, trusted, stale, rejected;
    `source` to fk, manual, inferred, audit_mined. `counts` always covers every
    status, so it stays useful while a filter is on. Only confirmed and trusted
    edges are walked by trace_by_key; a pending edge is a suggestion, and a
    rejected one is on the blacklist.
    """
    try:
        profile, _secrets = store.resolve(datasource)
        result = relations.list_edges(profile, status=status, source=source)
        return {"ok": True, "datasource": _source(profile), **result}
    except Exception as error:  # noqa: BLE001
        return _error(error)


@mcp.tool()
@_audited
def propose_relation(
    from_table: str,
    from_column: str,
    to_table: str,
    to_column: str,
    datasource: Optional[str] = None,
    condition: Optional[str] = None,
    note: Optional[str] = None,
    from_schema: Optional[str] = None,
    to_schema: Optional[str] = None,
) -> dict:
    """Record a join the catalog does not know about. It starts out `pending`.

    Use it when a schema has no foreign keys but the data clearly joins — a
    legacy database, a warehouse table, a code column. `from` is the side holding
    the value, `to` is the side it points at.

    `condition` is an extra predicate the join needs to be true (a status filter,
    a soft-delete flag); it is kept with the edge so the walker can apply it.
    Proposing the same pair twice updates that one edge instead of adding a
    second, and reopens it if it had been rejected.

    `from_schema`/`to_schema` qualify the two ends — on a source with
    `sales.customer` next to `archive.customer` the bare name is ambiguous, and an
    edge recorded without a schema is walked for whichever copy the walk reaches.
    Leaving them out keeps the edge unqualified, which is what a single-schema
    source wants; `sales.customer` in `from_table` also works.

    The edge records what searching the referenced column costs — whether an index
    can serve it and roughly how many rows the table holds. That is what lets a
    later trace warn instead of launching a full scan on a huge table. The figures
    come from the catalog; when the datasource cannot be reached right now they are
    left unknown, and a trace fills them in the first time it walks the edge.
    """
    try:
        profile, _secrets = store.resolve(datasource)
        cost = {"indexed": None, "rowEstimate": None}
        try:
            _profile, (connection, close) = _open(datasource)
            try:
                to_name, to_owner = engines.split_qualified(to_table, to_schema)
                cost = engines.column_cost(profile, connection, to_name, to_column, to_owner)
            finally:
                close()
        except Exception:  # noqa: BLE001 - the edge stands without the figures
            cost = {"indexed": None, "rowEstimate": None}
        result = relations.propose(
            profile,
            from_table,
            from_column,
            to_table,
            to_column,
            condition=condition,
            note=note,
            indexed=cost.get("indexed"),
            row_estimate=cost.get("rowEstimate"),
            from_schema=from_schema,
            to_schema=to_schema,
        )
        return {"ok": True, "datasource": _source(profile), "cost": relations.cost_of(result["edge"]), **result}
    except Exception as error:  # noqa: BLE001
        return _error(error)


@mcp.tool()
@_audited
def discover_relations(datasource: Optional[str] = None, schema: Optional[str] = None) -> dict:
    """Import the foreign keys the engine declares into the relation graph.

    Reads the catalog and merges what it finds: a key the graph already has keeps
    its status, so a confirmed edge does not fall back to pending just because it
    was discovered again. `imported` counts the new edges, `updated` the ones
    whose status or source changed, `skipped` the ones already present.

    Engines without declared keys (or a schema where they were dropped) come back
    with nothing imported — that is the case propose_relation exists for.

    The read covers exactly one schema, and the answer says which (`schema`), so a
    source with keys in several schemas is not silently half-imported: name the
    schema, or let a source with a single schema answer itself. A source with
    several is refused with the list, because a graph that is missing two thirds
    of the keys looks exactly like a schema that has none.
    """
    try:
        profile, (connection, close) = _open(datasource)
        try:
            found = engines.list_relations(profile, connection, schema)
        finally:
            close()
        result = relations.import_edges(profile, found.get("relations") or [])
        _remember_catalog(profile, columns=[
            (found.get("schema"), r.get("table"), r.get("column"), None)
            for r in (found.get("relations") or []) if isinstance(r, dict)
        ] + [
            (found.get("schema"), r.get("refTable"), r.get("refColumn"), None)
            for r in (found.get("relations") or []) if isinstance(r, dict)
        ])
        # `found` carries the schema that was actually read, and whether the read
        # hit its cap. Spreading it last means `import_edges` cannot hide them.
        return {
            "ok": True,
            "datasource": _source(profile),
            **result,
            "schema": found.get("schema"),
            "total": found.get("total"),
            "truncated": found.get("truncated"),
        }
    except Exception as error:  # noqa: BLE001
        return _error(error)


@mcp.tool()
@_audited
def mine_relations(
    datasource: Optional[str] = None,
    schema: Optional[str] = None,
    limit: int = 20,
) -> dict:
    """Import joins someone already wrote, mined from the audit log.

    `discover_relations` reads what the engine declares; this reads what was
    actually typed. Every `execute_sql` and `explain_query` line keeps its
    statement, so a join written last week is evidence that the join exists — the
    cheapest source there is for a schema with no declared keys.

    Nothing is trusted on sight: mined edges arrive as `pending` with source
    `audit_mined`, exactly like a proposal, and the walker ignores them until a
    trace confirms them. A join the catalog declares is not relabelled by this, and
    a source already stronger (a hand proposal) is not downgraded.

    Which side is the child cannot be read off the statement — `a.id = b.a_id`
    says the columns are equal, not who owns whom. So each pair is oriented from
    the catalog: the side whose column is a primary key or a unique index is the
    parent (`to`), the other side is the child (`from`). A pair where neither side
    looks unique, or where both do, is reported under `ambiguous` instead of being
    guessed into the graph.

    `limit` caps how many pairs are considered, highest hit count first. No
    statement is ever run again, and no row data is involved.
    """
    try:
        profile, _secrets = store.resolve(datasource)
        keys = [item for item in (profile.get("id"), profile.get("name")) if isinstance(item, str)]
        rows = audit.lines()
        # Never anonymous any more: without a default source there is no rule
        # that attributes a statement logged without a datasource to this one.
        mined = mining.candidates(rows, keys, include_anonymous=False, limit=limit)
        for item in mined:
            item["name"] = f"mined from {item['hits']} statement(s)"
        ambiguous: list[dict] = []
        found: list[dict] = []
        if mined:
            _profile, (connection, close) = _open(datasource)
            try:
                # Asked here, not before: with nothing mined there is nothing to
                # orient, so the schema is not a question worth stopping for.
                effective = _scan_schema(profile, connection, schema)
                found, ambiguous = _orient(profile, connection, effective, mined)
            finally:
                close()
        result = relations.import_edges(profile, found, source="audit_mined")
        return {
            "ok": True,
            "datasource": _source(profile),
            "mined": len(mined),
            "ambiguous": ambiguous,
            **result,
        }
    except Exception as error:  # noqa: BLE001
        return _error(error)


@mcp.tool()
@_audited
def feedback_relation(
    edge_id: str,
    verdict: str,
    reason: Optional[str] = None,
    note: Optional[str] = None,
    datasource: Optional[str] = None,
    fanout: Optional[float] = None,
    ms: Optional[float] = None,
) -> dict:
    """Record what a trace step showed, and move the edge accordingly.

    `verdict` is one of:

    - `ok` — the step returned the rows it should have. This is the only verdict
      that confirms an edge; three confirmations, no rejection left, a fanout of 5
      or less and recent steps all faster than the slow threshold make it
      `trusted`, which the walker follows without asking again. An index on the
      referenced column is a bonus, not a requirement — timing is what proves the
      step is cheap.
    - `too_many` — the step matched rows it should not have. `reason` says why:
      `wrong_column` (the column is not the key), `needs_condition` (the join is
      only true under a filter — set it with set_relation_condition),
      `not_unique` (the reference column repeats, so one value has several
      parents). The edge becomes `stale` and stops being walked.
    - `missing` — a row that should have been reached was not. Also `stale`.
    - `irrelevant` — the edge has nothing to do with this value at all. The edge
      is `rejected`, which is the blacklist: only proposing it again lifts it.
    - `withdrawn` — take a confirmation back. This is the correction for a click
      that said the wrong thing: a `confirmed` or `trusted` edge returns to
      `pending`, its run of confirmations starts again from zero, and the
      withdrawal is written into the edge history. The cost figures and timings
      stay — they measured the column, not the decision. An edge that is not
      confirmed has nothing to withdraw and comes back as a `user_error`.

    `fanout` is the average number of rows the parent side matched; pass what the
    trace reported so trust can be recomputed from real measurements rather than
    guessed. `ms` is how long that step took — it is kept with the edge and is what
    the trust rule reads. Whether the referenced column is indexed and how big its
    table is are read from the catalog here, so the caller does not have to say.
    """
    try:
        profile, _secrets = store.resolve(datasource)
        indexed = None
        unique = None
        row_estimate = None
        try:
            _profile, (connection, close) = _open(datasource)
            try:
                doc = relations.load(profile)
                target = next((edge for edge in doc["edges"] if edge.get("id") == edge_id), None)
                if target is not None:
                    table = (target.get("to") or {}).get("table")
                    column = (target.get("to") or {}).get("column")
                    if table and column:
                        cost = engines.column_cost(profile, connection, table, column)
                        indexed = cost.get("indexed")
                        row_estimate = cost.get("rowEstimate")
                        described = engines.describe_table(profile, connection, table, None, ask=False)
                        unique = any(
                            bool(index.get("unique"))
                            and [str(part).casefold() for part in index.get("columns") or []]
                            == [str(column).casefold()]
                            for index in described.get("indexes") or []
                        )
            finally:
                close()
        except Exception:  # noqa: BLE001 - the verdict stands without the hints
            indexed = None
            unique = None
            row_estimate = None
        result = relations.feedback(
            profile,
            edge_id,
            verdict,
            reason=reason,
            note=note,
            indexed=indexed,
            unique=unique,
            fanout=fanout,
            row_estimate=row_estimate,
            ms=ms,
        )
        return {
            "ok": True,
            "datasource": _source(profile),
            "indexed": indexed,
            "unique": unique,
            "cost": relations.cost_of(result["edge"]),
            **result,
        }
    except Exception as error:  # noqa: BLE001
        return _error(error)


@mcp.tool()
@_audited
def set_relation_condition(
    edge_id: str,
    condition: Optional[str] = None,
    datasource: Optional[str] = None,
) -> dict:
    """Attach (or clear) the extra predicate an edge needs to be true.

    Some joins only hold under a filter — `T_TRANS.STATUS = 'POSTED'`, a
    soft-delete flag, a partition. Keeping the predicate with the edge is what
    lets the walker build the right `where` without a model in the loop. Pass an
    empty or missing `condition` to clear it.

    Setting a condition does not change the status: a `stale` edge stays stale
    until the next trace step confirms it, so adding a filter never silently
    re-enables a join that was rejected for a reason.
    """
    try:
        profile, _secrets = store.resolve(datasource)
        result = relations.set_condition(profile, edge_id, condition)
        return {"ok": True, "datasource": _source(profile), **result}
    except Exception as error:  # noqa: BLE001
        return _error(error)


@mcp.tool()
@_audited
def delete_edge(edge_id: str, datasource: Optional[str] = None) -> dict:
    """Remove one edge from the relation graph for good.

    Use it when a join is simply wrong and no verdict describes it — a `rejected`
    edge is kept on purpose so the same wrong join is not proposed again, but a
    typo is not worth remembering. `discover_relations` brings back anything the
    catalog still declares.
    """
    try:
        profile, _secrets = store.resolve(datasource)
        result = relations.delete_edge(profile, edge_id)
        return {"ok": True, "datasource": _source(profile), **result}
    except Exception as error:  # noqa: BLE001
        return _error(error)


@mcp.tool()
@_audited
def trace_by_key(
    value: str,
    datasource: Optional[str] = None,
    entry_table: Optional[str] = None,
    entry_column: Optional[str] = None,
    max_depth: int = 3,
    max_rows_per_table: int = 20,
    direction: str = "both",
    confirm_slow: Optional[list[str]] = None,
    scene: Optional[str] = None,
) -> dict:
    """Follow one value across the joins the relation graph trusts.

    Pass a key — an order id, a customer code, a document number — and this walks
    from wherever it lives along confirmed and trusted edges. It never runs a
    statement that changes data, and the value travels as a bind parameter, so a
    quote in it cannot alter the query.

    Without `entry_table` the walker probes the columns a join already points at,
    then the indexed key-shaped columns of the most connected tables. Every column
    that held the value is reported under `entry.candidates` with `matches` (how
    many rows it held), so a value present in several places can be started from
    the one you meant instead of the first one found. Naming the table and column
    skips that search and is faster on a large schema.

    `direction` is `down` (from the parent to the rows that reference it — the
    direction data flows), `up` (from a child to the row it names) or `both`.
    That is the sense the walker implements: standing on `customers` and going
    `down` reaches `orders`, while standing on `orders` and going `up` reaches
    `customers`. `max_depth` is clamped to 6 and `max_rows_per_table` to 200.

    A step that would scan a whole table — no index on a big target, or a window of
    consistently slow walks — is not paid for on its own: it comes back with
    `status: "needs_confirm"`, and every such step in this walk is listed in
    `confirmTargets` as `{table, column, rowEstimate, edge, reason}`, so one
    decision can cover all of them instead of one trace per step. To allow a step,
    pass its edge id in `confirm_slow` (a list of ids, e.g. `["e_1a2b3c"]`) and run
    the trace again.

    **Do not set `confirm_slow` without the user's explicit consent.** Every
    approved step may read a whole table, which is exactly the cost this parameter
    exists to keep from happening by accident. The panel asks first, with one
    checkbox per target; an agent should ask in conversation and pass only the ids
    the user agreed to.

    `scene` names a table set saved with `save_scene`. The walk then only reads
    tables inside it; a join that would leave the scene is listed under `outside`
    with the table it would have reached, so the boundary is visible instead of
    looking like a broken chain.

    Every step reports the table, the bound condition, the SQL that ran, how many
    rows came back, how long it took and a few sample cells; `status: "empty"` is a
    chain that broke there. `nodes` is the same walk as a tree (each node carries
    `parent` and `children`). A table the walk already read is not reported a second
    time — its rows came from upstream — so a table appears at most once in `steps`
    and in `nodes`. Pending edges are listed under `pending` — confirming one lets
    the trace follow it — and anything truncated or skipped is in `warnings` or
    `stoppedAt` rather than quietly missing.
    """
    try:
        profile, (connection, close) = _open(datasource)
        try:
            # A bare `true` is not a consent: it names no step, and the one caller
            # allowed to waive the check is the panel, which sends the edge ids the
            # user ticked. Anything else that arrives as a boolean is ignored
            # rather than turned into "scan everything".
            allowed = (
                [str(item) for item in confirm_slow if item]
                if isinstance(confirm_slow, (list, tuple, set))
                else None
            )
            result = tracing.trace(
                profile,
                connection,
                value,
                entry_table=entry_table,
                entry_column=entry_column,
                max_depth=max_depth,
                max_rows_per_table=max_rows_per_table,
                direction=direction,
                confirm_slow=allowed or False,
                scene=scene,
            )
        finally:
            close()
        return {"ok": True, "datasource": _source(profile), **result}
    except Exception as error:  # noqa: BLE001
        return _error(error)


@mcp.tool()
@_audited
def list_scenes(datasource: Optional[str] = None) -> dict:
    """List the table sets saved for one data source.

    A scene is a name over a list of tables — "order to cash", the ten tables a
    question actually spans. It narrows a trace to that slice without touching the
    relation graph: edges belong to the graph, a scene only chooses which of them
    to walk. Deleting a scene therefore never loses a join.

    Each scene also carries two derived fields, so a scene can be understood
    before anything is queried:

    * `edges` — the joins among its members whose status is `confirmed` or
      `trusted`, i.e. exactly the ones a trace may follow. Each entry is
      `{id, from: {table, column}, to: {table, column}, status}`. A join with only
      one end inside the scene is not included.
    * `isolated` — the member tables that no such join reaches. These are the
      tables a walk would read and then stop at, so they are the ones worth
      connecting next.

    Both are read from the relation graph on every call and never stored with the
    scene; deleting a scene still leaves every edge in place.
    """
    try:
        profile, _secrets = store.resolve(datasource)
        result = scenes.list_scenes(profile)
        return {"ok": True, "datasource": _source(profile), **result}
    except Exception as error:  # noqa: BLE001
        return _error(error)


@mcp.tool()
@_audited
def save_scene(
    name: str,
    tables: list[str],
    datasource: Optional[str] = None,
    note: Optional[str] = None,
    scene_id: Optional[str] = None,
    stages: Optional[list[dict]] = None,
    aliases: Optional[dict] = None,
    input_alias: Optional[str] = None,
    weak_match: Optional[list[dict]] = None,
) -> dict:
    """Create or update a named table set.

    Pass `scene_id` to rename or re-scope an existing scene; without it a scene of
    the same name is updated, and a new one is created when the name is free.
    `tables` may be bare names or `schema.table`; duplicates differing only in case
    collapse. It stores no joins — only which tables a trace should stay inside.

    `stages` optionally declares the reading order: `[{name, table, locate,
    displayColumns, statusColumn, statusLabels, amountColumn, timeColumn}]`. Omit
    it to leave the existing stages alone; pass `[]` to clear them.

    `aliases` maps a business-key name to the columns carrying it, for example
    `{"流水号": [{"table": "t_order", "column": "order_no"}]}`; `input_alias`
    names the key the panel input supplies, which a `locate: "alias"` stage is
    filled from; `weak_match` declares loose column pairs
    `[{fromStage, fromColumn, toColumn, op}]` that are read but never walk.
    Structural checks only — whether a column exists or its type fits is a live
    question, answered by `preview_aliases`.
    """
    try:
        profile, _secrets = store.resolve(datasource)
        result = scenes.save_scene(
            profile, name, tables, note=note, scene_id=scene_id, stages=stages,
            aliases=aliases, input_alias=input_alias, weak_match=weak_match,
        )
        return {"ok": True, "datasource": _source(profile), **result}
    except Exception as error:  # noqa: BLE001
        return _error(error)


@mcp.tool()
@_audited
def preview_aliases(
    scene_id: Optional[str] = None,
    value: str = "",
    datasource: Optional[str] = None,
    limit: int = 10,
    aliases: Optional[dict] = None,
    tables: Optional[list] = None,
) -> dict:
    """Trial-run business-key aliases against a value, saved or still a draft.

    Pass `aliases` and `tables` to preview what is on screen before it is saved
    (an explicitly empty aliases object still means "the draft"); leave them out
    and `scene_id` reads the saved scene. The two-positional-argument call,
    `preview_aliases(scene_id, value)`, keeps working as before. Only the live
    catalogue is consulted: columns outside those `tables` are never queried, and
    nothing here writes a scene file.

    For every alias column this reports the live type, a bounded hit count for
    `value`, a few sample values and a warning when the column is missing or its
    type disagrees with its siblings. `zeroHits` marks a column that was queried
    and matched nothing — separate from `warning` so the panel can still offer
    an acknowledgement when several warnings apply. Type compatibility is a
    warning here only — `save_scene` still accepts any structurally valid alias.
    Sample values and hit counts stay in this return value and are never written
    to the audit log. The catalog is read live once per call; nothing is cached.
    """
    try:
        capped = max(1, min(int(limit), PREVIEW_LIMIT))
        profile, (connection, close) = _open(datasource)
        try:
            draft = aliases is not None or tables is not None
            if draft:
                # A draft is validated with the same structural rules as saving,
                # but never stored. An empty aliases object is a valid draft.
                if (aliases is not None) and (tables is None):
                    # The columns are only queryable if we know which tables are
                    # on screen; without them `_table_list(None)` would answer
                    # "tables must be a list", which reads as if the caller had
                    # sent a broken list rather than forgotten the whole argument.
                    raise store.StoreError(
                        "user_error",
                        "a draft with aliases also needs tables",
                        "pass tables as the list of tables on screen, for example [\"t_order\"]",
                    )
                chosen_aliases = scenes._alias_map(aliases)
                known = scenes._table_list(tables)
            else:
                chosen = scenes.resolve(profile, scene_id)
                if chosen is None:
                    return _error(store.StoreError("user_error", f"no scene {scene_id!r}", "save one first"))
                chosen_aliases = scenes._alias_map(chosen.get("aliases"))
                known = scenes._table_list(chosen.get("tables"))
            allowed = set()
            for table in known:
                try:
                    info = engines.describe_table(profile, connection, table, None, ask=False)
                except engines.DbError:
                    continue
                for column in info.get("columns") or []:
                    allowed.add((scenes._fold(info.get("table")), scenes._fold(column.get("name"))))
            members = [scenes._table_key(table) for table in known]
            result = []
            for name, columns in chosen_aliases.items():
                families = []
                for item in columns:
                    table = item.get("table")
                    column = item.get("column")
                    declared = str(item.get("schema") or "").strip() or None
                    entry = {
                        "alias": name,
                        "table": table,
                        "column": column,
                        "type": None,
                        "hits": 0,
                        "samples": [],
                        "ms": 0,
                        "warning": None,
                        "zeroHits": False,
                    }
                    if declared:
                        entry["schema"] = declared
                    if not scenes._in_members(table, declared, members):
                        entry["warning"] = "stale — table left the scene"
                        result.append(entry)
                        continue
                    try:
                        # A preview annotates every declared column; an ambiguous
                        # table must read the same way it always did rather than
                        # turning the whole preview into one question. When the
                        # alias names a schema, that copy is the one described —
                        # the two copies of a name can differ in columns.
                        info = engines.describe_table(profile, connection, table, declared, ask=False)
                    except engines.DbError as error:
                        entry["warning"] = f"stale — {error}"
                        result.append(entry)
                        continue
                    # `describe_table` resolves the schema the catalogue actually
                    # answered from, which is the only spelling the panel can use
                    # to tell `sales.customer` from `archive.customer`.
                    resolved = str(info.get("schema") or "").strip() or None
                    if resolved:
                        entry["schema"] = resolved
                    field = next(
                        (c for c in info.get("columns") or [] if scenes._fold(c.get("name")) == scenes._fold(column)),
                        None,
                    )
                    if field is None:
                        entry["warning"] = "stale — column is gone from the catalog"
                        result.append(entry)
                        continue
                    entry["type"] = field.get("type")
                    family = engines.column_family(field.get("type"))
                    families.append(family)
                    started = time.perf_counter()
                    # Two cheap questions: does the typed value reach this column
                    # (a bounded equality count), and what does the column hold
                    # (a bounded sample, no DISTINCT and no COUNT(*)). A value the
                    # column's family cannot represent is reported, not thrown.
                    bound = engines.bind_value(value, family)
                    try:
                        if bound is None:
                            entry["warning"] = (
                                f"value {value!r} is not a {family} value; this column was not queried"
                            )
                        else:
                            hits = engines.count_matching(
                                profile, connection, table, column, bound, allowed,
                                limit=capped, schema=resolved,
                            )
                            entry["hits"] = int(hits.get("hits") or 0)
                            entry["truncated"] = bool(hits.get("truncated"))
                            # The column really was queried: a zero here is a
                            # finding, independent of any warning attached later.
                            entry["zeroHits"] = entry["hits"] == 0
                            sample = engines.sample_values(
                                profile, connection, table, column, allowed,
                                limit=capped, schema=resolved,
                            )
                            entry["samples"] = sample.get("values") or []
                    except engines.DbError as error:
                        entry["warning"] = f"query failed: {error}"
                    entry["ms"] = int((time.perf_counter() - started) * 1000)
                    result.append(entry)
                distinct = {f for f in families if f != "any"}
                if len(distinct) > 1:
                    for entry in result:
                        if entry["alias"] == name and entry["warning"] is None:
                            entry["warning"] = "type families disagree across this alias"
                for entry in result:
                    if entry["alias"] == name and entry["warning"] is None and entry["zeroHits"]:
                        entry["warning"] = "0 hits for this value — confirm before saving"
            return {"ok": True, "datasource": _source(profile), "value": value, "keys": result}
        finally:
            close()
    except Exception as error:  # noqa: BLE001
        return _error(error)


@mcp.tool()
@_audited
def delete_scene(scene_id: str, datasource: Optional[str] = None) -> dict:
    """Delete one saved table set. The edges it referenced stay in the graph."""
    try:
        profile, _secrets = store.resolve(datasource)
        result = scenes.delete_scene(profile, scene_id)
        return {"ok": True, "datasource": _source(profile), **result}
    except Exception as error:  # noqa: BLE001
        return _error(error)


@mcp.tool()
@_audited
def sample_rows(
    table: str,
    datasource: Optional[str] = None,
    limit: Optional[int] = None,
    schema: Optional[str] = None,
) -> dict:
    """Return a few rows from one table, to see what the data looks like.

    `limit` defaults to the panel's "rows per sample" setting (`limits.sampleRows`,
    20 out of the box). Naming a number overrides it up to `DB_MCP_MAX_ROWS_HARD`.

    `schema` names the one to read; an ambiguous table name is refused with the
    candidates rather than sampled from whichever schema `search_path` happens to
    hold (see describe_table for the rule).
    """
    try:
        rows = _clamp_rows(limit, "sampleRows")
        profile, (connection, close) = _open(datasource)
        try:
            result = engines.sample_rows(profile, connection, table, rows, schema)
        finally:
            close()
        return {"ok": True, "datasource": _source(profile), **result}
    except Exception as error:  # noqa: BLE001
        return _error(error)


@mcp.tool()
@_audited
def execute_sql(
    sql: str,
    datasource: Optional[str] = None,
    max_rows: Optional[int] = None,
    full_text: Optional[bool] = None,
) -> dict:
    """Execute one SQL statement — a query or, when writes are enabled, a change.

    Read-only datasources accept SELECT/WITH/SHOW/EXPLAIN statements only; every
    other statement is refused before it reaches the database. Results are capped by
    `max_rows` (default 200) and `truncated` says whether more rows existed. Writes
    (INSERT/UPDATE/DELETE/DDL) are committed and report `affectedRows` instead of a
    result set. One statement per call: no scripts, no `;`-separated batches.

    Long text cells are summarised so a wide table cannot flood the context; pass
    `full_text: true` when the whole value matters (for example before writing it
    somewhere else). The setting in the panel decides the default.
    """
    try:
        limit = _clamp_rows(max_rows)
        profile, (connection, close) = _open(datasource)
        try:
            result = engines.execute_sql(profile, connection, sql, limit, bool(full_text))
        finally:
            close()
        return {"ok": True, "datasource": _source(profile), **result}
    except Exception as error:  # noqa: BLE001
        return _error(error)


@mcp.tool()
@_audited
def execute_sql_many(
    sql: str,
    datasources: Optional[list[str]] = None,
    group: Optional[str] = None,
    max_rows: Optional[int] = None,
    full_text: Optional[bool] = None,
    merge: Optional[bool] = None,
    order_by: Optional[list[str]] = None,
    confirm_no_transaction: Optional[bool] = None,
) -> dict:
    """Run one SQL statement against several sources, in parallel.

    This is `execute_sql` for a fan-out: the same statement on every source you
    name, one connection each, all at once. Name them with `datasources` (ids
    from list_datasources) or with `group`, and `list_datasources` shows each
    source's `group`. There is no "all sources" mode: a call that names nothing
    is refused, and so is one naming more than 16.

    Every source answers for itself. One that fails appears in `sources[]` with
    `ok: false` and its own error and is listed in `failed[]`, while the call as
    a whole stays `ok`. Only when nothing at all answered is `ok` false.

    A statement that only reads is fine on any number of sources. A statement
    that changes data is allowed on one source under that source's own switches
    (the global write switch, its `readOnly` flag, `allowDdl`), and across
    several **only** with `confirm_no_transaction: true` — there is no
    cross-database transaction, so a fan-out write can half-succeed and cannot be
    rolled back. Ask the user before setting it, and check `partial`: it is true
    when such a run left some sources changed and others failed.

    `max_rows` caps the rows each source returns, not the total, and falls back
    to the panel's `maxRows` setting, itself capped at the hard limit.

    `merge` (on unless you pass false) adds one combined table in `merged`,
    stacking only the sources whose columns line up; `order_by` sorts it, with
    `"col"` ascending and `"-col"` descending, NULLs last. A column that does not
    exist in the merged table is a user_error naming the ones that do. When the
    sources cannot be stacked, or the statement returns counts rather than rows,
    `mergeSkipped` says why instead. `merged.partial` is the table's own flag and
    means it is not the whole answer: a source failed, or one was cut at
    `max_rows` — rows are stacked in source order and never deduplicated.

    This is a fan-out, not a distributed query. Each source runs the whole
    statement on its own, so a `LIMIT` inside it applies per source and
    `count(*)` comes back as one count per source: a merged table of counts is a
    table of counts, not a total. Aggregate in SQL where a single source can
    answer, or add the numbers up yourself.

    One statement per call, exactly as execute_sql: no scripts, no batches.
    """
    try:
        limit = _clamp_rows(max_rows)
        result = aggregate.run(
            sql,
            datasources=datasources,
            group=group,
            max_rows=limit,
            full_text=bool(full_text),
            merge=True if merge is None else bool(merge),
            order_by=order_by,
            confirm_no_transaction=bool(confirm_no_transaction),
            merge_limit=HARD_MAX_ROWS,
        )
        return result
    except Exception as error:  # noqa: BLE001
        return _error(error)


@mcp.tool()
@_audited
def explain_query(sql: str, datasource: Optional[str] = None) -> dict:
    """Show the query plan of one statement, without running it.

    One statement per call, the same as execute_sql.
    """
    try:
        profile, (connection, close) = _open(datasource)
        try:
            result = engines.explain_query(profile, connection, sql)
        finally:
            close()
        return {"ok": True, "datasource": _source(profile), **result}
    except Exception as error:  # noqa: BLE001
        return _error(error)


@mcp.tool()
@_audited
def get_ddl(table: str, datasource: Optional[str] = None, schema: Optional[str] = None) -> dict:
    """Show the CREATE TABLE statement of one table.

    SQLite returns the statement recorded at creation time; PostgreSQL, MySQL
    and Oracle have theirs rebuilt from the column metadata.

    The statement is qualified with the schema the table was found in, so an
    ambiguous name is refused with the candidates rather than described from the
    wrong one (see describe_table for the rule).
    """
    try:
        profile, (connection, close) = _open(datasource)
        try:
            result = engines.table_ddl(profile, connection, table, schema)
        finally:
            close()
        return {"ok": True, "datasource": _source(profile), **result}
    except Exception as error:  # noqa: BLE001
        return _error(error)


def _offload_blocking_tools() -> int:
    """Run every synchronous tool on a worker thread instead of the event loop.

    FastMCP awaits an async tool but calls a synchronous one directly
    (`func_metadata.call_fn_with_arg_validation`), so a plain `def` tool blocks
    the whole server for as long as it runs. That is fine when the work is
    microseconds; it is not fine here, where one `list_tables` against an
    unreachable host sits in a driver for the full connect deadline. Measured
    before this change: a `list_datasources` issued 300ms after a slow
    `list_tables` still took 10.2s, because it was queued behind it on the one
    thread that serves every tool.

    The tools stay synchronous functions — they call blocking drivers, which is
    what a thread is for. This just swaps the callable FastMCP invokes for an
    async one that hands the real function to a worker thread, so the event loop
    stays free to accept and answer the next request. The tool's schema, name and
    description are untouched: `fn_metadata` is built once at registration and is
    not consulted for the callable itself.
    """
    manager = getattr(mcp, "_tool_manager", None)
    if manager is None:  # pragma: no cover - a FastMCP without a tool manager
        return 0
    try:
        import anyio.to_thread
    except ImportError:  # pragma: no cover - mcp depends on anyio, but never fail here
        return 0
    swapped = 0
    for tool in manager.list_tools():
        if getattr(tool, "is_async", False):
            continue
        function = tool.fn

        async def _offloaded(*args, _fn=function, **kwargs):
            return await anyio.to_thread.run_sync(functools.partial(_fn, *args, **kwargs))

        functools.update_wrapper(_offloaded, function)
        tool.fn = _offloaded
        tool.is_async = True
        swapped += 1
    return swapped


def main() -> None:
    args = _transport_args(sys.argv[1:])
    if args["help"]:
        print(USAGE)
        return
    _offload_blocking_tools()
    mcp.run(transport=args["transport"])


if __name__ == "__main__":
    main()
