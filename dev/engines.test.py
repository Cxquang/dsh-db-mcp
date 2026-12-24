"""Regression tests for `server/engines.py`, using a stub DB-API connection.

The bug this guards against: `execute_sql` used to roll back every statement on
non-SQLite engines, so a permitted `INSERT` returned "ok, 0 rows" and silently
vanished when the connection closed. Run it through `dev/engines.test.mjs`
(`npm run test:engines`), which picks the right interpreter.
"""

from __future__ import annotations

import importlib.util
import json
import os
import shutil
import socket
import sqlite3
import ssl
import sys
import tempfile
import time
import unittest
from pathlib import Path
from urllib.parse import quote

# Recorded before any test can install the shim: the shim only exists to replace
# a `ssl.wrap_socket` that Python 3.12 removed, so on an older interpreter the
# two cases below have nothing to prove.
HAS_NATIVE_WRAP_SOCKET = hasattr(ssl, "wrap_socket")

PACKAGE = Path(__file__).resolve().parent.parent

# Refuse a runtime directory someone actually uses, before any test runs.
# See dev/runtimedir.py for why this is a hard failure rather than a note.
import sys as _sys
_sys.path.insert(0, str(Path(__file__).resolve().parent))
import runtimedir as _runtimedir  # noqa: E402  (path first, then the helper)

_runtimedir.require_test_runtime(__file__)
# `server/main.py` runs with its own directory first on sys.path, which is how
# `engines.py` reaches `import writes`. Loading it by path here has to set the
# same thing up, or the module fails to import before any test runs.
sys.path.insert(0, str(PACKAGE / "server"))
SPEC = importlib.util.spec_from_file_location("db_mcp_engines", PACKAGE / "server" / "engines.py")
engines = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(engines)
# The abandoned-connection record lives in `store`, and the cap is counted from
# it, so the tests assert against the same file the MCP server writes.
import store  # noqa: E402  (after sys.path above)


class FakeCursor:
    """Minimal DB-API cursor: records the statement, yields canned rows."""

    def __init__(self, rowcount: int = -1, description=None, rows=()):
        self.rowcount = rowcount
        self.description = description
        self._rows = list(rows)
        self.executed: list[str] = []
        self.closed = False
        self.fail_with: Exception | None = None

    def execute(self, sql: str, params=None) -> None:
        self.executed.append(sql)
        if self.fail_with is not None:
            raise self.fail_with

    def fetchall(self):
        return list(self._rows)

    def __iter__(self):
        return iter(self._rows)

    def close(self) -> None:
        self.closed = True


class PsycopgLikeCursor(FakeCursor):
    """A cursor that raises when iterated without a result set, as psycopg does.

    `psycopg` answers `"the last operation didn't produce records"` when a write
    statement is iterated. That exception used to escape `_rows()` before
    `connection.commit()`, so the write was rolled back even though the server
    had applied it.
    """

    def __iter__(self):
        if not self.description:
            raise RuntimeError("the last operation didn't produce records")
        return iter(self._rows)


class FakeConnection:
    def __init__(self, cursor: FakeCursor):
        self._cursor = cursor
        self.commits = 0
        self.rollbacks = 0
        self.cursor_calls: list[dict] = []

    def cursor(self, *args, **kwargs):
        self.cursor_calls.append({"args": args, "kwargs": dict(kwargs)})
        return self._cursor

    def commit(self) -> None:
        self.commits += 1

    def rollback(self) -> None:
        self.rollbacks += 1


class ServerSideCursorConnection(FakeConnection):
    """A connection whose `cursor(name=…)` really returns a different cursor.

    psycopg3 needs the `name` argument to hand back a server-side cursor; a stub
    that ignores it cannot tell the two paths apart, which is how the memory
    problem stayed invisible.
    """

    def __init__(self, plain: FakeCursor, named: FakeCursor):
        super().__init__(plain)
        self._plain = plain
        self._named = named
        self.named_calls = 0

    def cursor(self, *args, **kwargs):
        self.cursor_calls.append({"args": args, "kwargs": dict(kwargs)})
        if kwargs.get("name"):
            self.named_calls += 1
            return self._named
        return self._plain


class FakeSqliteConnection(FakeConnection):
    """Records the progress handler, so arming and disarming are observable."""

    def __init__(self, cursor: FakeCursor):
        super().__init__(cursor)
        self.handlers: list = []

    def set_progress_handler(self, handler, steps):
        self.handlers.append((handler, steps))


CONFIG = {
    "sqlite": {},
    "postgres": {"schema": "public"},
    "gauss": {"schema": "public"},
    "mysql": {"database": "testdb"},
    "oracle": {"user": "TEST"},
    "dameng": {"user": "TEST"},
}


class LiveSettings(unittest.TestCase):
    """The panel's switches are read from `settings.json`, on every call.

    The bug this guards against: `allowWrite` and the text policy were read once,
    when the process started. Flipping a switch in the panel therefore had to
    replace both Python children — and could never reach the stdio process an
    outside client had started, which no restart of ours can replace.

    For the write switch the file is the authority: a hard `DB_MCP_ALLOW_WRITE=0`
    forces read-only, but `=1` is only a fallback when the file has no say. The
    classes above set `=1` to grant writes without writing a settings file, which
    still works because they have no settings file at all.
    """

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.saved_runtime = os.environ.get("DB_MCP_RUNTIME")
        self.saved_write = os.environ.get("DB_MCP_ALLOW_WRITE")
        self.saved_policy = os.environ.get("DB_MCP_TEXT_POLICY")
        self.saved_policy_value = engines.TEXT_POLICY
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name
        os.environ.pop("DB_MCP_ALLOW_WRITE", None)
        os.environ.pop("DB_MCP_TEXT_POLICY", None)

    def tearDown(self):
        engines.TEXT_POLICY = self.saved_policy_value
        for key, value in (
            ("DB_MCP_RUNTIME", self.saved_runtime),
            ("DB_MCP_ALLOW_WRITE", self.saved_write),
            ("DB_MCP_TEXT_POLICY", self.saved_policy),
        ):
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        self.tmp.cleanup()

    def _write(self, **payload):
        (Path(self.tmp.name) / "settings.json").write_text(json.dumps(payload), encoding="utf-8")

    def test_no_settings_file_reads_as_no_permission(self):
        self.assertFalse(engines.allow_write())

    def test_the_write_switch_comes_from_the_file_when_the_environment_is_silent(self):
        self._write(allowWrite=True)
        self.assertTrue(engines.allow_write())
        self._write(allowWrite=False)
        self.assertFalse(engines.allow_write(), "a rewrite must be seen on the next call")

    def test_only_a_real_true_grants_a_write(self):
        for value in ("true", 1, "yes", None):
            with self.subTest(value=value):
                self._write(allowWrite=value)
                self.assertFalse(engines.allow_write())

    def test_env_zero_forces_read_only_even_when_the_file_allows_writes(self):
        self._write(allowWrite=True)
        os.environ["DB_MCP_ALLOW_WRITE"] = "0"
        self.assertFalse(engines.allow_write())

    def test_env_one_cannot_override_a_file_that_denies_writes(self):
        self._write(allowWrite=False)
        os.environ["DB_MCP_ALLOW_WRITE"] = "1"
        self.assertFalse(engines.allow_write(), "the file is the authority")

    def test_env_one_is_a_fallback_when_the_file_has_no_field(self):
        self._write(httpPort=8765)  # a valid file with no allowWrite field
        os.environ["DB_MCP_ALLOW_WRITE"] = "1"
        self.assertTrue(engines.allow_write())

    def test_env_one_does_not_rescue_a_corrupt_file(self):
        (Path(self.tmp.name) / "settings.json").write_text("{not json", encoding="utf-8")
        os.environ["DB_MCP_ALLOW_WRITE"] = "1"
        self.assertFalse(engines.allow_write())

    def test_the_text_policy_is_refreshed_from_the_file(self):
        self._write(textPolicy="full")
        engines.apply_settings()
        self.assertEqual(engines.TEXT_POLICY, "full")
        long = "x" * 300
        self.assertEqual(engines._cell(long), long)
        self._write(textPolicy="auto")
        engines.apply_settings()
        self.assertEqual(engines.TEXT_POLICY, "auto")
        self.assertIn("…(300 chars)…", engines._cell(long))

    def test_an_unknown_policy_in_the_file_falls_back_to_auto(self):
        self._write(textPolicy="headtail")
        engines.apply_settings()
        self.assertEqual(engines.TEXT_POLICY, "auto")

    def test_an_exported_policy_wins_over_the_file(self):
        os.environ["DB_MCP_TEXT_POLICY"] = "auto"
        self._write(textPolicy="full")
        engines.apply_settings()
        self.assertEqual(engines.TEXT_POLICY, "auto")

    def test_a_settings_document_can_be_passed_in(self):
        self._write(textPolicy="auto")
        engines.apply_settings({"textPolicy": "full"})
        self.assertEqual(engines.TEXT_POLICY, "full")

    def test_a_corrupt_settings_file_is_no_preference_not_a_crash(self):
        (Path(self.tmp.name) / "settings.json").write_text("{not json", encoding="utf-8")
        self.assertFalse(engines.allow_write())
        engines.apply_settings()
        self.assertEqual(engines.TEXT_POLICY, "auto")


class StatementTimeoutSetting(unittest.TestCase):
    """The statement deadline is a panel setting, not only an environment variable.

    The bug this guards against: `DB_MCP_STATEMENT_TIMEOUT_MS` was the only way to
    change the thirty-second limit, and it is the environment of the Python child
    — which a user of the panel cannot reach. A 12.6M-row `CREATE INDEX` needs
    minutes, so the limit has to be a value in `settings.json` that the panel can
    write and the very next statement obeys.

    The precedence matches the text policy: an exported variable is how an
    operator pins the limit for a whole deployment, so it still wins; the file is
    what the panel writes.
    """

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.saved_runtime = os.environ.get("DB_MCP_RUNTIME")
        self.saved_env = os.environ.get("DB_MCP_STATEMENT_TIMEOUT_MS")
        self.saved_value = engines.STATEMENT_TIMEOUT_MS
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name
        os.environ.pop("DB_MCP_STATEMENT_TIMEOUT_MS", None)

    def tearDown(self):
        engines.STATEMENT_TIMEOUT_MS = self.saved_value
        for key, value in (
            ("DB_MCP_RUNTIME", self.saved_runtime),
            ("DB_MCP_STATEMENT_TIMEOUT_MS", self.saved_env),
        ):
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        self.tmp.cleanup()

    def write(self, **payload) -> None:
        path = Path(self.tmp.name) / "settings.json"
        path.write_text(json.dumps(payload), encoding="utf-8")

    def test_the_file_raises_the_limit(self):
        self.write(statementTimeoutMs=600_000)
        engines.apply_settings()
        self.assertEqual(engines.STATEMENT_TIMEOUT_MS, 600_000)

    def test_a_lower_limit_in_the_file_is_obeyed_too(self):
        self.write(statementTimeoutMs=2_000)
        engines.apply_settings()
        self.assertEqual(engines.STATEMENT_TIMEOUT_MS, 2_000)

    def test_zero_in_the_file_turns_the_limit_off(self):
        self.write(statementTimeoutMs=0)
        engines.apply_settings()
        self.assertEqual(engines.STATEMENT_TIMEOUT_MS, 0)

    def test_a_rewrite_is_seen_on_the_next_call(self):
        self.write(statementTimeoutMs=600_000)
        engines.apply_settings()
        self.write(statementTimeoutMs=90_000)
        engines.apply_settings()
        self.assertEqual(engines.STATEMENT_TIMEOUT_MS, 90_000, "the panel rewrites one field at a time")

    def test_a_missing_field_keeps_the_default(self):
        self.write(textPolicy="auto")
        engines.apply_settings()
        self.assertEqual(engines.STATEMENT_TIMEOUT_MS, engines.DEFAULT_STATEMENT_TIMEOUT_MS)

    def test_an_unusable_value_keeps_the_default(self):
        for value in ("soon", None, True, -5.5, {}, []):
            with self.subTest(value=value):
                engines.STATEMENT_TIMEOUT_MS = 1
                self.write(statementTimeoutMs=value)
                engines.apply_settings()
                self.assertEqual(engines.STATEMENT_TIMEOUT_MS, engines.DEFAULT_STATEMENT_TIMEOUT_MS)

    def test_a_negative_value_is_clamped_to_no_limit(self):
        self.write(statementTimeoutMs=-1)
        engines.apply_settings()
        self.assertEqual(engines.STATEMENT_TIMEOUT_MS, 0)

    def test_an_exported_variable_wins_over_the_file(self):
        os.environ["DB_MCP_STATEMENT_TIMEOUT_MS"] = "5000"
        self.write(statementTimeoutMs=600_000)
        engines.apply_settings()
        self.assertEqual(engines.STATEMENT_TIMEOUT_MS, 5_000)

    def test_the_file_is_honoured_even_when_the_text_policy_is_pinned(self):
        # The text policy used to return early when its variable was exported,
        # which would have skipped the timeout refresh behind it.
        os.environ["DB_MCP_TEXT_POLICY"] = "full"
        self.write(statementTimeoutMs=600_000)
        try:
            engines.apply_settings()
        finally:
            os.environ.pop("DB_MCP_TEXT_POLICY", None)
        self.assertEqual(engines.STATEMENT_TIMEOUT_MS, 600_000)

    def test_a_document_can_be_passed_in(self):
        engines.apply_settings({"statementTimeoutMs": 45_000})
        self.assertEqual(engines.STATEMENT_TIMEOUT_MS, 45_000)

    def test_a_corrupt_file_leaves_the_default(self):
        (Path(self.tmp.name) / "settings.json").write_text("{not json", encoding="utf-8")
        engines.apply_settings()
        self.assertEqual(engines.STATEMENT_TIMEOUT_MS, engines.DEFAULT_STATEMENT_TIMEOUT_MS)

    def test_the_postgres_connection_carries_the_new_limit(self):
        # The setting has to reach the driver, not just the module variable.
        self.write(statementTimeoutMs=240_000)
        engines.apply_settings()
        options = engines._pg_options({
            "id": "shop", "name": "shop", "kind": "postgres", "config": {"ssl": False}, "readOnly": True,
        })
        self.assertIn("statement_timeout=240000", options or "")

    def test_a_bom_written_by_an_editor_does_not_hide_the_setting(self):
        path = Path(self.tmp.name) / "settings.json"
        path.write_text('\ufeff{"statementTimeoutMs": 600000}', encoding="utf-8")
        engines.apply_settings()
        self.assertEqual(
            engines.STATEMENT_TIMEOUT_MS,
            600_000,
            "PowerShell 5.1 writes a BOM; it must not disable every setting in the file",
        )


class SettingsCache(unittest.TestCase):
    """`store.load_settings` is called on every tool call, so it caches the parse.

    A cache that merely expires after a fixed delay is not enough: the panel writes
    the file, and the very next call has to see it. These cases pin that, and pin
    that a rewrite is noticed even when it lands with the same length.
    """

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.saved = os.environ.get("DB_MCP_RUNTIME")
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name
        import store

        self.store = store
        self.path = Path(self.tmp.name) / "settings.json"
        store._settings_cache = None

    def tearDown(self):
        self.store._settings_cache = None
        if self.saved is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved
        self.tmp.cleanup()

    def test_a_missing_file_is_an_empty_document(self):
        self.assertEqual(self.store.load_settings(), {})

    def test_a_rewrite_is_visible_on_the_very_next_call(self):
        self.path.write_text(json.dumps({"allowWrite": False}), encoding="utf-8")
        self.assertFalse(self.store.load_settings()["allowWrite"])
        self.path.write_text(json.dumps({"allowWrite": True}), encoding="utf-8")
        self.assertTrue(self.store.load_settings()["allowWrite"])

    def test_a_same_length_rewrite_is_still_noticed(self):
        # `auto` and `full` are the same length, so a cache keyed on size — or one
        # that trusts a timestamp with a coarse granularity — would hand back the
        # old policy. The bytes themselves have to be compared.
        self.path.write_text(json.dumps({"textPolicy": "auto"}), encoding="utf-8")
        self.assertEqual(self.store.load_settings()["textPolicy"], "auto")
        self.path.write_text(json.dumps({"textPolicy": "full"}), encoding="utf-8")
        self.assertEqual(self.store.load_settings()["textPolicy"], "full")

    def test_a_corrupt_file_reads_as_no_preference(self):
        self.path.write_text("{not json", encoding="utf-8")
        self.assertEqual(self.store.load_settings(), {})


def profile(kind: str, read_only: bool = False, allow_ddl: bool = False) -> dict:
    """A source that may write; unqualified writes land in its default schema."""
    return {
        "id": f"{kind}-test",
        "kind": kind,
        "config": dict(CONFIG[kind]),
        "readOnly": read_only,
        "allowDdl": allow_ddl,
    }


class WritePermission(unittest.TestCase):
    def setUp(self):
        self._previous = os.environ.get("DB_MCP_ALLOW_WRITE")

    def tearDown(self):
        if self._previous is None:
            os.environ.pop("DB_MCP_ALLOW_WRITE", None)
        else:
            os.environ["DB_MCP_ALLOW_WRITE"] = self._previous

    def allow_write(self, allowed: bool = True):
        os.environ["DB_MCP_ALLOW_WRITE"] = "1" if allowed else "0"

    def test_turning_the_file_switch_off_is_refused_on_the_next_call(self):
        # No env: the file is the only authority. A write is allowed first, then
        # the file changes to false and the very next call must be refused —
        # without restarting anything.
        os.environ.pop("DB_MCP_ALLOW_WRITE", None)
        tmp = tempfile.TemporaryDirectory()
        previous = os.environ.get("DB_MCP_RUNTIME")
        os.environ["DB_MCP_RUNTIME"] = tmp.name
        import store

        store._settings_cache = None
        path = Path(tmp.name) / "settings.json"
        try:
            path.write_text(json.dumps({"allowWrite": True}), encoding="utf-8")
            connection = FakeConnection(FakeCursor(rowcount=1))
            engines.execute_sql(profile("mysql"), connection, "insert into t (id) values (1)", 200)
            self.assertEqual(connection.commits, 1)

            path.write_text(json.dumps({"allowWrite": False}), encoding="utf-8")
            connection = FakeConnection(FakeCursor(rowcount=1))
            with self.assertRaises(engines.DbError) as caught:
                engines.execute_sql(profile("mysql"), connection, "insert into t (id) values (2)", 200)
            self.assertEqual(caught.exception.code, "user_error")
            self.assertEqual(connection.commits, 0)
        finally:
            store._settings_cache = None
            if previous is None:
                os.environ.pop("DB_MCP_RUNTIME", None)
            else:
                os.environ["DB_MCP_RUNTIME"] = previous
            tmp.cleanup()

    def test_insert_is_committed_on_mysql(self):
        self.allow_write()
        connection = FakeConnection(FakeCursor(rowcount=1))
        result = engines.execute_sql(profile("mysql"), connection, "insert into products (id) values (1)", 200)
        self.assertEqual(connection.commits, 1, "a MySQL write must be committed, not rolled back")
        self.assertEqual(connection.rollbacks, 0)
        self.assertEqual(result["affectedRows"], 1)
        self.assertEqual(result["rows"], [])

    def test_insert_is_committed_on_postgres_and_oracle(self):
        self.allow_write()
        for kind in ("postgres", "oracle"):
            with self.subTest(kind=kind):
                connection = FakeConnection(FakeCursor(rowcount=3))
                result = engines.execute_sql(profile(kind), connection, "update t set a = 1", 200)
                self.assertEqual(connection.commits, 1, f"{kind} write not committed")
                self.assertEqual(connection.rollbacks, 0)
                self.assertEqual(result["affectedRows"], 3)

    def test_select_still_rolls_back(self):
        self.allow_write()
        cursor = FakeCursor(rowcount=-1, description=[("n",)], rows=[(1,)])
        connection = FakeConnection(cursor)
        result = engines.execute_sql(profile("mysql"), connection, "select 1 as n", 200)
        self.assertEqual(connection.commits, 0, "a read must not commit")
        self.assertEqual(connection.rollbacks, 1, "a read must release the session")
        self.assertNotIn("affectedRows", result)
        self.assertEqual(result["rows"], [[1]])
        self.assertTrue(cursor.closed)

    def test_leading_comment_is_still_a_read(self):
        self.allow_write()
        connection = FakeConnection(FakeCursor(description=[("n",)], rows=[(1,)]))
        engines.execute_sql(profile("mysql"), connection, "-- note\nselect 1", 200)
        self.assertEqual(connection.commits, 0)
        self.assertEqual(connection.rollbacks, 1)

    def test_sqlite_write_is_committed(self):
        self.allow_write()
        connection = FakeConnection(FakeCursor(rowcount=1))
        result = engines.execute_sql(profile("sqlite"), connection, "insert into t values (1)", 200)
        # `sqlite3.connect` uses the legacy implicit-transaction mode: without this
        # commit the row would vanish with the connection too.
        self.assertEqual(connection.commits, 1, "a SQLite write must be committed")
        self.assertEqual(connection.rollbacks, 0)
        self.assertEqual(result["affectedRows"], 1)

    def test_unknown_rowcount_omits_affected_rows(self):
        self.allow_write()
        connection = FakeConnection(FakeCursor(rowcount=-1))
        result = engines.execute_sql(profile("mysql", allow_ddl=True), connection, "create table t (id int)", 200)
        self.assertEqual(connection.commits, 1)
        self.assertNotIn("affectedRows", result)

    def test_global_switch_off_refuses_before_touching_the_database(self):
        self.allow_write(False)
        cursor = FakeCursor(rowcount=1)
        connection = FakeConnection(cursor)
        with self.assertRaises(engines.DbError) as caught:
            engines.execute_sql(profile("mysql"), connection, "delete from products", 200)
        self.assertEqual(caught.exception.code, "user_error")
        self.assertEqual(cursor.executed, [], "refused writes must not reach the driver")
        self.assertEqual(connection.commits, 0)

    def test_read_only_source_refuses_the_write(self):
        self.allow_write()
        cursor = FakeCursor(rowcount=1)
        connection = FakeConnection(cursor)
        with self.assertRaises(engines.DbError) as caught:
            engines.execute_sql(profile("mysql", read_only=True), connection, "insert into products (id) values (9)", 200)
        self.assertEqual(caught.exception.code, "user_error")
        self.assertEqual(cursor.executed, [])
        self.assertEqual(connection.commits, 0)

    def test_read_only_source_still_reads(self):
        self.allow_write()
        connection = FakeConnection(FakeCursor(rowcount=-1, description=[("n",)], rows=[(1,)]))
        result = engines.execute_sql(profile("postgres", read_only=True), connection, "select 1", 200)
        self.assertEqual(result["rowCount"], 1)
        self.assertEqual(connection.commits, 0)
        self.assertEqual(connection.rollbacks, 1)

    def test_write_without_result_set_is_still_committed(self):
        """A driver that raises on iterating a write must not undo the commit."""
        self.allow_write()
        cursor = PsycopgLikeCursor(rowcount=1)
        connection = FakeConnection(cursor)
        result = engines.execute_sql(profile("gauss"), connection, "insert into demo_items (id) values (1)", 200)
        self.assertEqual(connection.commits, 1, "the write must be committed, not lost to the read attempt")
        self.assertEqual(connection.rollbacks, 0)
        self.assertEqual(result["rows"], [])
        self.assertEqual(result["columns"], [])
        self.assertEqual(result["affectedRows"], 1)

    def test_failed_write_is_not_committed(self):
        self.allow_write()
        cursor = FakeCursor(rowcount=1)
        cursor.fail_with = RuntimeError("duplicate key")
        connection = FakeConnection(cursor)
        with self.assertRaises(RuntimeError):
            engines.execute_sql(profile("mysql"), connection, "insert into t values (1)", 200)
        self.assertEqual(connection.commits, 0, "a failed statement must not be committed")
        self.assertTrue(cursor.closed)

    def test_ddl_without_the_switch_never_reaches_the_driver(self):
        self.allow_write()
        cursor = FakeCursor(rowcount=-1)
        connection = FakeConnection(cursor)
        with self.assertRaises(engines.DbError) as caught:
            engines.execute_sql(profile("mysql"), connection, "drop table products", 200)
        self.assertEqual(caught.exception.code, "user_error")
        self.assertIn("does not allow DDL", caught.exception.message)
        self.assertEqual(cursor.executed, [], "a refused drop must not reach the driver")
        self.assertEqual(connection.commits, 0)

    def test_ddl_reaches_the_driver_once_the_switch_is_on(self):
        self.allow_write()
        cursor = FakeCursor(rowcount=-1)
        connection = FakeConnection(cursor)
        engines.execute_sql(profile("mysql", allow_ddl=True), connection, "create table t (id int)", 200)
        self.assertEqual(len(cursor.executed), 1)
        self.assertEqual(connection.commits, 1)


class GuardChain(unittest.TestCase):
    """The read/write decision, end to end, through `execute_sql` and `explain_query`.

    The bug this guards against: `ensure_readable` only looked at the first
    keyword, so `select 1; drop table t` was allowed because it started with
    `select`, and `writes.check` was never called.
    """

    def setUp(self):
        self._previous = os.environ.get("DB_MCP_ALLOW_WRITE")

    def tearDown(self):
        if self._previous is None:
            os.environ.pop("DB_MCP_ALLOW_WRITE", None)
        else:
            os.environ["DB_MCP_ALLOW_WRITE"] = self._previous

    def allow_write(self, allowed: bool = True):
        os.environ["DB_MCP_ALLOW_WRITE"] = "1" if allowed else "0"

    def refused(self, sql: str, kind: str = "postgres", read_only: bool = False, allow_ddl: bool = False):
        """Run `sql` and return the DbError it raised, asserting nothing reached the driver."""
        cursor = FakeCursor(rowcount=-1)
        connection = FakeConnection(cursor)
        with self.assertRaises(engines.DbError) as caught:
            engines.execute_sql(profile(kind, read_only=read_only, allow_ddl=allow_ddl), connection, sql, 200)
        self.assertEqual(cursor.executed, [], "a refused statement must not reach the driver")
        self.assertEqual(connection.commits, 0)
        return caught.exception

    def test_a_batch_is_refused_even_when_it_starts_with_select(self):
        self.allow_write()
        error = self.refused("select 1; drop table t", kind="sqlite")
        self.assertEqual(error.code, "user_error")
        self.assertIn("2 statements", error.message)
        self.assertIn("one at a time", error.hint)

    def test_a_batch_is_refused_on_a_writable_source_with_ddl_on(self):
        # Even a source that allows DDL takes one statement per call: the point
        # is that a half-applied batch cannot be reported honestly.
        self.allow_write()
        error = self.refused("select 1; select 2", allow_ddl=True)
        self.assertIn("2 statements", error.message)

    def test_a_semicolon_inside_a_string_is_not_a_batch(self):
        self.allow_write()
        cursor = FakeCursor(description=[("note",)], rows=[("a;b",)])
        connection = FakeConnection(cursor)
        result = engines.execute_sql(profile("sqlite"), connection, "select 'a;b' as note", 200)
        self.assertEqual(result["rows"], [["a;b"]])
        self.assertEqual(len(cursor.executed), 1)

    def test_a_trailing_semicolon_is_still_one_statement(self):
        self.allow_write()
        cursor = FakeCursor(description=[("n",)], rows=[(1,)])
        connection = FakeConnection(cursor)
        result = engines.execute_sql(profile("sqlite"), connection, "select 1 as n;", 200)
        self.assertEqual(result["rowCount"], 1)

    def test_a_leading_comment_does_not_hide_a_ddl_batch(self):
        self.allow_write()
        error = self.refused("-- tidy up\n/* why not */ drop table t")
        self.assertIn("does not allow DDL", error.message)

    def test_a_cte_that_deletes_is_a_write_and_is_committed(self):
        self.allow_write()
        cursor = FakeCursor(rowcount=2)
        connection = FakeConnection(cursor)
        result = engines.execute_sql(
            profile("postgres"),
            connection,
            "with gone as (delete from orders where id = 1 returning id) select * from gone",
            200,
        )
        self.assertEqual(connection.commits, 1, "a data-changing CTE must be committed, not rolled back")
        self.assertEqual(connection.rollbacks, 0)
        self.assertEqual(result["affectedRows"], 2)

    def test_a_cte_that_deletes_is_refused_when_the_switch_is_off(self):
        self.allow_write(False)
        error = self.refused("with gone as (delete from orders returning id) select * from gone")
        self.assertIn("writes are disabled", error.message)

    def test_a_cte_that_only_reads_is_still_a_read(self):
        self.allow_write()
        cursor = FakeCursor(description=[("n",)], rows=[(1,)])
        connection = FakeConnection(cursor)
        engines.execute_sql(profile("postgres"), connection, "with x as (select 1 as n) select * from x", 200)
        self.assertEqual(connection.commits, 0)
        self.assertEqual(connection.rollbacks, 1)

    def test_a_write_word_inside_a_string_does_not_make_a_read_a_write(self):
        self.allow_write()
        cursor = FakeCursor(description=[("n",)], rows=[(1,)])
        connection = FakeConnection(cursor)
        engines.execute_sql(profile("postgres"), connection, "with x as (select 1) select * from x where 'delete' = 'delete'", 200)
        self.assertEqual(connection.commits, 0, "a quoted word must not turn a read into a write")

    def test_set_search_path_is_allowed_on_a_read_only_source(self):
        self.allow_write(False)
        cursor = FakeCursor(description=[("n",)], rows=[(1,)])
        connection = FakeConnection(cursor)
        engines.execute_sql(profile("postgres", read_only=True), connection, "set search_path to public", 200)
        self.assertEqual(len(cursor.executed), 1)

    def test_any_other_set_is_refused_on_a_read_only_source(self):
        # The global switch stays on so the refusal can only come from the source.
        self.allow_write()
        error = self.refused("set default_transaction_read_only = off", read_only=True)
        self.assertIn("read-only", error.message)

    def test_set_is_refused_on_a_read_only_mysql_source_too(self):
        self.allow_write()
        error = self.refused("set autocommit = 1", kind="mysql", read_only=True)
        self.assertIn("read-only", error.message)

    def test_mysql_names_is_allowed(self):
        self.allow_write(False)
        cursor = FakeCursor()
        connection = FakeConnection(cursor)
        engines.execute_sql(profile("mysql", read_only=True), connection, "set names utf8mb4", 200)
        self.assertEqual(len(cursor.executed), 1)

    def test_a_reporting_pragma_is_allowed_on_a_read_only_sqlite_source(self):
        self.allow_write(False)
        cursor = FakeCursor(description=[("name",)], rows=[("id",)])
        connection = FakeConnection(cursor)
        engines.execute_sql(profile("sqlite", read_only=True), connection, "pragma table_info('orders')", 200)
        self.assertEqual(len(cursor.executed), 1)

    def test_a_pragma_that_sets_is_refused(self):
        self.allow_write()
        error = self.refused("pragma journal_mode = wal", kind="sqlite", read_only=True)
        self.assertIn("read-only", error.message)

    def test_a_pragma_argument_form_that_writes_is_refused(self):
        self.allow_write()
        error = self.refused("pragma journal_mode(wal)", kind="sqlite", read_only=True)
        self.assertIn("read-only", error.message)

    def test_an_unknown_pragma_is_refused(self):
        self.allow_write()
        error = self.refused("pragma writable_schema = on", kind="sqlite", read_only=True)
        self.assertIn("read-only", error.message)

    def test_explain_of_a_write_only_plans(self):
        self.allow_write(False)
        cursor = FakeCursor(description=[("plan",)], rows=[("scan",)])
        connection = FakeConnection(cursor)
        engines.execute_sql(profile("postgres", read_only=True), connection, "explain delete from t", 200)
        self.assertEqual(len(cursor.executed), 1, "EXPLAIN does not run the statement, so it is a read")

    def test_explain_analyze_of_a_write_is_a_write(self):
        self.allow_write()
        error = self.refused("explain analyze delete from t", read_only=True)
        self.assertIn("read-only", error.message)

    def test_explain_analyze_of_a_read_is_a_read(self):
        self.allow_write(False)
        cursor = FakeCursor(description=[("plan",)], rows=[("scan",)])
        connection = FakeConnection(cursor)
        engines.execute_sql(profile("postgres", read_only=True), connection, "explain analyze select 1", 200)
        self.assertEqual(len(cursor.executed), 1)

    def test_explain_query_refuses_a_batch(self):
        self.allow_write()
        cursor = FakeCursor(description=[("plan",)], rows=[("scan",)])
        connection = FakeConnection(cursor)
        with self.assertRaises(engines.DbError) as caught:
            engines.explain_query(profile("postgres"), connection, "explain select 1; drop table t")
        self.assertIn("2 statements", caught.exception.message)
        self.assertEqual(cursor.executed, [])

    def test_explain_query_runs_one_statement(self):
        self.allow_write()
        cursor = FakeCursor(description=[("plan",)], rows=[("scan",)])
        connection = FakeConnection(cursor)
        result = engines.explain_query(profile("postgres"), connection, "select 1")
        self.assertEqual(result["sql"], "select 1")
        self.assertEqual(cursor.executed, ["EXPLAIN select 1"])

    def test_an_oracle_anonymous_block_stays_one_statement(self):
        self.allow_write()
        block = "begin\n  update t set a = 1;\n  commit;\nend;"
        self.assertEqual(engines.statements_of(block, "oracle"), [block])

    def test_an_empty_statement_is_refused(self):
        self.allow_write()
        cursor = FakeCursor()
        connection = FakeConnection(cursor)
        with self.assertRaises(engines.DbError) as caught:
            engines.execute_sql(profile("sqlite"), connection, "   ", 200)
        self.assertEqual(caught.exception.code, "user_error")
        self.assertEqual(cursor.executed, [])

    def test_full_text_keeps_a_long_cell(self):
        self.allow_write()
        long = "x" * 300
        cursor = FakeCursor(description=[("body",)], rows=[(long,)])
        connection = FakeConnection(cursor)
        engines.TEXT_POLICY = "auto"
        try:
            plain = engines.execute_sql(profile("sqlite"), connection, "select body from t", 200)
            full = engines.execute_sql(profile("sqlite"), connection, "select body from t", 200, True)
        finally:
            engines.TEXT_POLICY = "auto"
        self.assertIn("(300 chars)", plain["rows"][0][0])
        self.assertEqual(full["rows"][0][0], long)


class SslMapping(unittest.TestCase):
    """`sslMode` reaches the driver instead of sitting unused in the config.

    The field was stored by the importer and never read, so a source that said
    `require` still connected in plaintext — the exact failure a user cannot see.
    """

    def test_unset_stays_unset(self):
        # psycopg already defaults to `prefer`; writing the value out would
        # change the behaviour of a source saved before the field existed.
        self.assertIsNone(engines._pg_sslmode({}))
        self.assertIsNone(engines._pg_sslmode({"sslMode": "  "}))

    def test_postgres_modes_pass_through(self):
        for mode in ("disable", "allow", "prefer", "require", "verify-ca", "verify-full"):
            self.assertEqual(engines._pg_sslmode({"sslMode": mode}), mode)

    def test_postgres_accepts_the_mysql_spelling(self):
        # A PostgreSQL source copied from a MySQL connection carries
        # `verify_ca`; refusing it would silently drop back to plaintext.
        self.assertEqual(engines._pg_sslmode({"sslMode": "verify_ca"}), "verify-ca")
        self.assertEqual(engines._pg_sslmode({"sslMode": "verify_identity"}), "verify-full")
        self.assertEqual(engines._pg_sslmode({"sslMode": "required"}), "require")

    def test_an_unknown_mode_does_not_crash_the_connection(self):
        self.assertIsNone(engines._pg_sslmode({"sslMode": "on"}))

    def test_mysql_required_skips_verification(self):
        context = engines._mysql_tls({"sslMode": "required"})["ssl"]
        self.assertIsNotNone(context)
        self.assertFalse(context.check_hostname)
        self.assertEqual(context.verify_mode, engines.ssl.CERT_NONE)

    def test_mysql_verify_identity_checks_the_hostname(self):
        context = engines._mysql_tls({"sslMode": "verify_identity"})["ssl"]
        self.assertTrue(context.check_hostname)
        self.assertEqual(context.verify_mode, engines.ssl.CERT_REQUIRED)

    def test_mysql_verify_ca_checks_the_chain_only(self):
        context = engines._mysql_tls({"sslMode": "verify_ca"})["ssl"]
        self.assertFalse(context.check_hostname)
        self.assertEqual(context.verify_mode, engines.ssl.CERT_REQUIRED)

    def test_mysql_disable_actually_turns_tls_off(self):
        # PyMySQL 2.x negotiates TLS whenever the server offers it, so returning
        # "no argument" for `disable` left the connection encrypted. The driver
        # needs `ssl_disabled` to refuse it.
        for mode in ("disable", "disabled", "allow"):
            self.assertEqual(engines._mysql_tls({"sslMode": mode}), {"ssl_disabled": True})

    def test_mysql_unset_and_prefer_leave_the_driver_default(self):
        for mode in (None, "", "preferred", "prefer"):
            self.assertEqual(engines._mysql_tls({"sslMode": mode} if mode is not None else {}), {})


class MysqlCharset(unittest.TestCase):
    """The `charset` a JDBC URL carries has to reach PyMySQL in its own spelling.

    PyMySQL resolves a charset through `pymysql.charset.charset_by_name`, which
    knows MySQL's protocol names only. A JDBC URL says `UTF-8`, and passing that
    straight on did not fall back to a default — it raised
    `AttributeError: 'NoneType' object has no attribute 'encoding'` while
    connecting, so an ordinary Chinese database could not be opened at all.
    """

    def test_the_jdbc_spelling_reaches_the_driver_as_utf8mb4(self):
        for spelling in ("UTF-8", "utf-8", "utf8", "UTF8", "utf8mb4"):
            self.assertEqual(engines._mysql_charset({"charset": spelling}), "utf8mb4")

    def test_a_mysql_native_name_is_kept(self):
        for name in ("latin1", "gbk", "gb18030", "big5"):
            self.assertEqual(engines._mysql_charset({"charset": name}), name)

    def test_the_java_alias_for_latin1_maps_to_the_mysql_name(self):
        self.assertEqual(engines._mysql_charset({"charset": "ISO-8859-1"}), "latin1")
        self.assertEqual(engines._mysql_charset({"charset": "latin-1"}), "latin1")

    def test_an_absent_or_unknown_charset_uses_the_default(self):
        # Guessing a strict mode for a name nobody recognises would fail the
        # connection for a value the user cannot see.
        self.assertEqual(engines._mysql_charset({}), "utf8mb4")
        self.assertEqual(engines._mysql_charset({"charset": "  "}), "utf8mb4")
        self.assertEqual(engines._mysql_charset({"charset": "not-a-charset"}), "utf8mb4")

    def test_the_connect_call_passes_the_normalised_name(self):
        # The important part is not the mapping but that `pymysql.connect` never
        # sees `UTF-8`: that is what raised before any socket was opened.
        # `engines` imports pymysql inside `_connect_mysql`, so there is no
        # `engines.pymysql` attribute to patch — the module object itself is the
        # same one, so patching it here is what the connect path will call.
        try:
            import pymysql
        except ImportError:  # pragma: no cover - driver not installed
            self.skipTest("PyMySQL is not installed for this interpreter")

        seen = {}

        class FakeConnection:
            def close(self):
                pass

        def fake_connect(**kwargs):
            seen.update(kwargs)
            return FakeConnection()

        saved = pymysql.connect
        pymysql.connect = fake_connect
        try:
            engines._connect_mysql(
                {"readOnly": False},
                {"host": "127.0.0.1", "port": 3306, "database": "d", "user": "u", "charset": "UTF-8"},
                "pw",
                5,
            )
        finally:
            pymysql.connect = saved
        self.assertEqual(seen.get("charset"), "utf8mb4")


class RenderContract(unittest.TestCase):
    """`affectedRows` is surfaced for writes and absent for reads: keys only."""

    def test_write_result_shape(self):
        os.environ["DB_MCP_ALLOW_WRITE"] = "1"
        result = engines.execute_sql(profile("mysql"), FakeConnection(FakeCursor(rowcount=2)), "update t set a = 1", 200)
        self.assertEqual(sorted(result), ["affectedRows", "columns", "elapsedMs", "rowCount", "rows", "sql", "truncated"])
        self.assertEqual(result["rowCount"], 0)
        self.assertEqual(result["affectedRows"], 2)


class ResourceLimits(unittest.TestCase):
    """A query that runs too long, or returns too much, is stopped rather than buffered.

    Before this, the only bound was `connect_timeout=10`: a statement could run
    for as long as the server allowed, and `max_rows` trimmed the *output* of a
    result set the driver had already loaded in full.
    """

    def setUp(self):
        self._previous = os.environ.get("DB_MCP_ALLOW_WRITE")
        self._previous_timeout = engines.STATEMENT_TIMEOUT_MS
        os.environ["DB_MCP_ALLOW_WRITE"] = "1"

    def tearDown(self):
        engines.STATEMENT_TIMEOUT_MS = self._previous_timeout
        if self._previous is None:
            os.environ.pop("DB_MCP_ALLOW_WRITE", None)
        else:
            os.environ["DB_MCP_ALLOW_WRITE"] = self._previous

    def test_the_default_is_thirty_seconds(self):
        os.environ.pop("DB_MCP_STATEMENT_TIMEOUT_MS", None)
        self.assertEqual(engines.statement_timeout_ms(), 30_000)

    def test_a_bad_value_keeps_the_default(self):
        os.environ["DB_MCP_STATEMENT_TIMEOUT_MS"] = "soon"
        try:
            self.assertEqual(engines.statement_timeout_ms(), engines.DEFAULT_STATEMENT_TIMEOUT_MS)
        finally:
            os.environ.pop("DB_MCP_STATEMENT_TIMEOUT_MS", None)

    def test_zero_disables_the_limit(self):
        os.environ["DB_MCP_STATEMENT_TIMEOUT_MS"] = "0"
        try:
            self.assertEqual(engines.statement_timeout_ms(), 0)
        finally:
            os.environ.pop("DB_MCP_STATEMENT_TIMEOUT_MS", None)

    def test_postgres_gets_the_timeout_and_the_read_only_switch(self):
        engines.STATEMENT_TIMEOUT_MS = 1500
        options = engines._pg_options(profile("postgres", read_only=True))
        self.assertIn("default_transaction_read_only=on", options)
        self.assertIn("statement_timeout=1500", options)

    def test_postgres_options_vanish_when_nothing_is_set(self):
        engines.STATEMENT_TIMEOUT_MS = 0
        self.assertIsNone(engines._pg_options(profile("postgres")))

    def test_a_read_uses_a_server_side_cursor(self):
        plain = FakeCursor(description=[("n",)], rows=[(1,)])
        named = FakeCursor(description=[("n",)], rows=[(1,)])
        connection = ServerSideCursorConnection(plain, named)
        engines.execute_sql(profile("postgres"), connection, "select 1 as n", 200)
        self.assertEqual(connection.named_calls, 1)
        self.assertEqual(named.executed, ["select 1 as n"])
        self.assertEqual(plain.executed, [])

    def test_a_write_uses_a_plain_cursor(self):
        # A named cursor cannot run DDL or a DML statement that returns no rows.
        cursor = FakeCursor(rowcount=3)
        connection = FakeConnection(cursor)
        engines.execute_sql(profile("postgres"), connection, "update t set a = 1", 200)
        self.assertEqual(cursor.executed, ["update t set a = 1"])
        self.assertEqual(connection.commits, 1)

    def test_mysql_reads_use_the_unbuffered_cursor(self):
        plain = FakeCursor(description=[("n",)], rows=[(1,)])
        connection = FakeConnection(plain)
        # PyMySQL is not a hard dependency of the test run, so the class lookup
        # is stubbed the same way the driver would supply it.
        class Cursors:
            SSCursor = object()

        class FakePymysql:
            cursors = Cursors

        previous = sys.modules.get("pymysql")
        sys.modules["pymysql"] = FakePymysql
        try:
            engines.execute_sql(profile("mysql"), connection, "select 1 as n", 200)
        finally:
            if previous is None:
                sys.modules.pop("pymysql", None)
            else:
                sys.modules["pymysql"] = previous
        self.assertEqual(len(connection.cursor_calls), 1)
        self.assertEqual(connection.cursor_calls[0]["args"], (Cursors.SSCursor,))

    def test_sqlite_arms_and_disarms_the_progress_handler(self):
        engines.STATEMENT_TIMEOUT_MS = 5000
        cursor = FakeCursor(description=[("n",)], rows=[(1,)])
        connection = FakeSqliteConnection(cursor)
        engines.execute_sql(profile("sqlite"), connection, "select 1 as n", 200)
        self.assertEqual(len(connection.handlers), 2)
        self.assertIsNotNone(connection.handlers[0][0])
        self.assertIsNone(connection.handlers[1][0])

    def test_the_progress_handler_stops_a_slow_statement(self):
        # A wide limit, not a 1 ms one: the "fresh deadline must not interrupt"
        # assertion compares against wall-clock time, and a loaded runner can
        # spend more than a millisecond between arming the handler and calling
        # it. At 1 ms this test failed on windows/node 24 while the same commit
        # passed on the other five cells — a flake in the test, not in the code.
        engines.STATEMENT_TIMEOUT_MS = 60_000
        cursor = FakeCursor(description=[("n",)], rows=[(1,)])
        connection = FakeSqliteConnection(cursor)
        engines.execute_sql(profile("sqlite"), connection, "select 1 as n", 200)
        handler = connection.handlers[0][0]
        self.assertEqual(handler(), 0, "a fresh deadline must not interrupt")
        # Rewind the clock past the deadline instead of sleeping for it.
        import time as _time

        original = _time.monotonic
        try:
            _time.monotonic = lambda: original() + 120
            self.assertEqual(handler(), 1)
        finally:
            _time.monotonic = original

    def test_a_timeout_becomes_a_timeout_error(self):
        engines.STATEMENT_TIMEOUT_MS = 2000
        cursor = FakeCursor()
        cursor.fail_with = RuntimeError("canceling statement due to statement timeout")
        connection = FakeConnection(cursor)
        with self.assertRaises(engines.DbError) as caught:
            engines.execute_sql(profile("postgres"), connection, "select pg_sleep(60)", 200)
        self.assertEqual(caught.exception.code, "timeout")
        self.assertIn("2s", caught.exception.message)
        self.assertIn("DB_MCP_STATEMENT_TIMEOUT_MS", caught.exception.hint)

    def test_a_plain_error_keeps_its_own_shape(self):
        cursor = FakeCursor()
        cursor.fail_with = RuntimeError('relation "nope" does not exist')
        connection = FakeConnection(cursor)
        with self.assertRaises(RuntimeError):
            engines.execute_sql(profile("postgres"), connection, "select * from nope", 200)


class SqliteTimeoutOnARealDatabase(unittest.TestCase):
    """The one engine that can be exercised without a server: a real interrupt.

    A stub connection can show that the progress handler is installed, but not
    that SQLite actually stops the statement — that only happens when the
    callback runs from inside the virtual machine.
    """

    def setUp(self):
        self._previous_timeout = engines.STATEMENT_TIMEOUT_MS
        self._previous_write = os.environ.get("DB_MCP_ALLOW_WRITE")
        os.environ["DB_MCP_ALLOW_WRITE"] = "1"
        self.dir = tempfile.mkdtemp(prefix="db-mcp-timeout-")
        self.path = Path(self.dir) / "slow.db"
        seed = sqlite3.connect(str(self.path))
        try:
            seed.execute("create table t (n integer)")
            seed.commit()
        finally:
            seed.close()
        self.profile = {
            "id": "slow",
            "kind": "sqlite",
            "config": {"file": str(self.path)},
            "readOnly": False,
            "allowDdl": False,
        }

    def tearDown(self):
        engines.STATEMENT_TIMEOUT_MS = self._previous_timeout
        if self._previous_write is None:
            os.environ.pop("DB_MCP_ALLOW_WRITE", None)
        else:
            os.environ["DB_MCP_ALLOW_WRITE"] = self._previous_write
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_a_runaway_recursive_query_is_interrupted(self):
        # 2^40 rows: it would run for minutes if nothing stopped it.
        runaway = (
            "with recursive c(x) as (select 1 union all select x + 1 from c where x < 1099511627776) "
            "select count(*) from c"
        )
        engines.STATEMENT_TIMEOUT_MS = 150
        connection, close = engines.connect(self.profile, None)
        started = time.monotonic()
        try:
            with self.assertRaises(engines.DbError) as caught:
                engines.execute_sql(self.profile, connection, runaway, 200)
        finally:
            close()
        elapsed = time.monotonic() - started
        self.assertEqual(caught.exception.code, "timeout")
        self.assertLess(elapsed, 10, "the interrupt has to arrive near the deadline")
        self.assertIn("DB_MCP_STATEMENT_TIMEOUT_MS", caught.exception.hint)

    def test_a_normal_query_still_finishes(self):
        engines.STATEMENT_TIMEOUT_MS = 5000
        connection, close = engines.connect(self.profile, None)
        try:
            result = engines.execute_sql(self.profile, connection, "select count(*) as n from t", 200)
        finally:
            close()
        self.assertEqual(result["rows"], [[0]])


class RoutingCursor:
    """A cursor that answers by statement, so a multi-query call can be tested.

    `describe_table` asks four or five questions, each with its own result. A
    single canned row list cannot tell them apart; matching on a fragment of the
    statement can. The longest matching needle wins, so a call that names one
    table by name beats the generic PRAGMA it is shaped like.
    """

    def __init__(self, answers: dict, fail: tuple = ()):
        self.answers = dict(answers)
        self.fail = tuple(fail)
        self.executed: list[str] = []
        self.closed = False
        self.description = None
        self.rowcount = -1
        self._rows: list = []

    def execute(self, sql, params=None) -> None:
        text = str(sql)
        self.executed.append(text)
        for needle in self.fail:
            if needle in text:
                raise RuntimeError(f"{needle} is not available")
        for needle in sorted(self.answers, key=len, reverse=True):
            if needle in text:
                self._rows = list(self.answers[needle])
                return
        self._rows = []

    def fetchall(self):
        return list(self._rows)

    def fetchone(self):
        return self._rows[0] if self._rows else None

    def __iter__(self):
        return iter(self._rows)

    def close(self) -> None:
        self.closed = True


class DescribeExtras(unittest.TestCase):
    """`describe_table` answers the join questions too, and never fails over them.

    A model that has to guess whether a foreign key exists writes the join wrong;
    a missing column comment, on the other hand, is not worth a failed call.
    """

    def test_sqlite_reports_indexes_and_size(self):
        cursor = RoutingCursor(
            {
                'PRAGMA table_info("t")': [
                    (0, "id", "INTEGER", 0, None, 1),
                    (1, "pid", "INTEGER", 1, None, 0),
                ],
                'PRAGMA index_list("t")': [(0, "idx_pid", 0, "c", 0)],
                'PRAGMA index_info("idx_pid")': [(0, 1, "pid")],
            }
        )
        result = engines.describe_table(profile("sqlite"), FakeConnection(cursor), "t", None)
        self.assertEqual(
            sorted(result),
            ["columns", "comment", "indexes", "primaryKey", "rowEstimate", "schema", "table"],
        )
        self.assertEqual(result["primaryKey"], ["id"])
        self.assertEqual(result["indexes"], [{"name": "idx_pid", "columns": ["pid"], "unique": False}])
        self.assertIsNone(result["comment"])
        self.assertIsNone(result["rowEstimate"])

    def test_a_refused_extra_leaves_the_rest_intact(self):
        # A driver or a grant that will not answer the index PRAGMA must not turn
        # a describe call into an error: the columns are the part that matters.
        cursor = RoutingCursor(
            {'PRAGMA table_info("t")': [(0, "id", "INTEGER", 0, None, 1)]},
            fail=("index_list",),
        )
        result = engines.describe_table(profile("sqlite"), FakeConnection(cursor), "t", None)
        self.assertEqual([column["name"] for column in result["columns"]], ["id"])
        self.assertEqual(result["indexes"], [])

    def test_foreign_keys_are_not_answered_here(self):
        # The relation graph is the one place that answers "what joins what";
        # describe_table offering a second, weaker answer invites the model to
        # pick the one the walker does not use.
        cursor = RoutingCursor({'PRAGMA table_info("t")': [(0, "id", "INTEGER", 0, None, 1)]})
        result = engines.describe_table(profile("sqlite"), FakeConnection(cursor), "t", None)
        self.assertNotIn("foreignKeys", result)

    def test_postgres_gets_indexes_and_a_row_estimate(self):
        cursor = RoutingCursor(
            {
                "from pg_indexes": [("t_pkey", "CREATE UNIQUE INDEX t_pkey ON public.t USING btree (id)")],
                "reltuples": [(1234,)],
            }
        )
        extras = engines._describe_extras("postgres", cursor, "t", "public")
        self.assertEqual(extras["indexes"], [{"name": "t_pkey", "columns": ["id"], "unique": True}])
        self.assertEqual(extras["rowEstimate"], 1234)
        self.assertNotIn("foreignKeys", extras)

    def test_a_never_analysed_table_has_no_estimate(self):
        # `reltuples` is -1 before the first ANALYZE; reporting that as a row
        # count would be a lie the model would act on.
        cursor = RoutingCursor({"reltuples": [(-1,)]})
        self.assertIsNone(engines._pg_row_estimate(cursor, "t", "public"))

    def test_index_columns_survive_an_expression(self):
        self.assertEqual(engines._index_columns("CREATE INDEX i ON t USING btree (a, b)"), ["a", "b"])
        self.assertEqual(engines._index_columns("CREATE INDEX i ON t USING btree (lower(x), y)"), ["lower(x)", "y"])
        self.assertEqual(engines._index_columns("CREATE INDEX i ON t"), [])

    def test_oracle_resolves_the_spelling_the_catalog_stores(self):
        exact = "select table_name from all_tables where owner = :1 and table_name = :2"
        fuzzy = "upper(table_name) = upper(:2)"
        stored = RoutingCursor({exact: [("lower_t",)]})
        self.assertEqual(engines._oracle_catalog_name(stored, "TEST", "LOWER_T"), "lower_t")
        # Nothing matched the two exact spellings; the case-insensitive pass does.
        loose = RoutingCursor({exact: [], fuzzy: [("MixedCase",)]})
        self.assertEqual(engines._oracle_catalog_name(loose, "TEST", "mixedcase"), "MixedCase")


class Relations(unittest.TestCase):
    """`list_relations` answers every join path for a schema in one call.

    It is an internal helper now — `discover_relations` imports its rows into the
    relation graph — so these tests call it directly rather than through a tool.
    """

    def test_sqlite_walks_the_tables_it_has(self):
        cursor = RoutingCursor(
            {
                "sqlite_master": [("a",), ("b",)],
                'PRAGMA foreign_key_list("a")': [(0, 0, "parent", "pid", "id", "NO ACTION", "NO ACTION", "NONE")],
                'PRAGMA foreign_key_list("b")': [],
            }
        )
        result = engines.list_relations(profile("sqlite"), FakeConnection(cursor), None)
        self.assertEqual(sorted(result), ["relations", "schema", "total", "truncated"])
        self.assertEqual(
            result["relations"],
            [{"table": "a", "column": "pid", "refTable": "parent", "refColumn": "id", "name": None}],
        )
        self.assertEqual(result["total"], 1)
        self.assertFalse(result["truncated"])

    def test_postgres_asks_once_for_the_whole_schema(self):
        cursor = RoutingCursor(
            {
                "FOREIGN KEY": [
                    ("public", "orders", "customer_id", "public", "customers", "id", "orders_customer_fkey")
                ]
            }
        )
        result = engines.list_relations(profile("postgres"), FakeConnection(cursor), None)
        self.assertEqual(
            result["relations"],
            [
                {
                    "schema": "public",
                    "table": "orders",
                    "column": "customer_id",
                    "refSchema": "public",
                    "refTable": "customers",
                    "refColumn": "id",
                    "name": "orders_customer_fkey",
                }
            ],
        )
        self.assertEqual(len(cursor.executed), 1, "one round trip, not one per table")

    def test_a_schema_without_keys_says_so(self):
        cursor = RoutingCursor({"FOREIGN KEY": []})
        result = engines.list_relations(profile("postgres"), FakeConnection(cursor), None)
        self.assertEqual(result["relations"], [])
        self.assertEqual(result["total"], 0)


class RecordingCursor(RoutingCursor):
    """RoutingCursor that also keeps the bind values, in order.

    oracledb counts every placeholder occurrence positionally, and a repeated
    `:1` written twice in a `union all` still wants two values. Only the count
    is observable here, and the count is exactly what went wrong.
    """

    def __init__(self, answers: dict, fail: tuple = ()):
        super().__init__(answers, fail)
        self.binds: list[list] = []

    def execute(self, sql, params=None) -> None:
        self.binds.append(list(params) if params is not None else [])
        super().execute(sql, params)


class SqlShapes(unittest.TestCase):
    """The shapes of the statements the extras ask, checked against real engines.

    Each case here is a bug that only appeared against a live server: unit tests
    with canned rows cannot see a missing join term or a bind count.
    """

    def test_mysql_primary_key_query_pins_the_table_name(self):
        # MySQL calls every primary key `PRIMARY`, so the constraint name alone
        # joins the key columns of every table in the schema: a single-column key
        # came back as `id, id, id, id` on a three-table database.
        cursor = RoutingCursor(
            {
                "from information_schema.columns": [("id", "int", "NO", None, None, None, None)],
                "PRIMARY KEY": [("id",)],
            }
        )
        engines.describe_table(profile("mysql"), FakeConnection(cursor), "orders", None)
        primary = [text for text in cursor.executed if "PRIMARY KEY" in text]
        self.assertTrue(primary, "the primary-key query never ran")
        self.assertIn("kcu.table_name = tc.table_name", primary[0])

    def test_postgres_foreign_key_query_pins_the_table_name(self):
        # Constraint names are unique per table in PostgreSQL, not per schema, so
        # the same missing term pulled in keys from sibling tables.
        cursor = RoutingCursor({"FOREIGN KEY": []})
        engines._pg_foreign_keys(cursor, "orders", "public")
        self.assertIn("kcu.table_name = tc.table_name", cursor.executed[0])

    def test_oracle_lists_only_tables_a_user_made(self):
        # `all_tables` in a SYSTEM schema is mostly Oracle's own catalogue
        # (MVIEW$_ADV_*, 19 objects on an empty database). ORACLE_MAINTAINED is
        # the flag that separates them.
        statement, takes_owner = engines._relations_sql("oracle")
        self.assertTrue(takes_owner)
        self.assertIn("oracle_maintained = 'N'", statement)

    def test_oracle_catalog_name_binds_every_placeholder(self):
        # `union all` repeats :1 and :2, and oracledb wants four values for four
        # occurrences even though only two names are written.
        cursor = RecordingCursor({"table_name": [("lower_t",)]})
        self.assertEqual(engines._oracle_catalog_name(cursor, "TEST", "lower_t"), "lower_t")
        self.assertEqual([len(binds) for binds in cursor.binds], [4])


class TableSchemaLookup(unittest.TestCase):
    """Where a bare table name lives, when the datasource does not pin a schema.

    openGauss carries `dbe_perf` and `db4ai` next to the user's own work, and the
    relation graph stores a bare name. Without this lookup every read of a table
    outside `public` went to `search_path` and came back as "does not exist".
    """

    def unpinned(self, kind: str) -> dict:
        source = profile(kind)
        source["config"].pop("schema", None)
        return source

    def test_a_table_in_one_other_schema_is_resolved(self):
        cursor = RoutingCursor({"information_schema.tables": [("sales",)]})
        found = engines.table_schema(self.unpinned("postgres"), FakeConnection(cursor), "customer")
        self.assertEqual(found, "sales")
        self.assertIn("information_schema.tables", cursor.executed[0])

    def test_a_name_in_two_schemas_stays_unresolved(self):
        # Guessing between two candidates would read the wrong table quietly.
        cursor = RoutingCursor({"information_schema.tables": [("sales",), ("archive",)]})
        self.assertIsNone(
            engines.table_schema(self.unpinned("postgres"), FakeConnection(cursor), "customer")
        )

    def test_a_pinned_schema_is_never_asked(self):
        cursor = RoutingCursor({"information_schema.tables": [("sales",)]})
        self.assertIsNone(engines.table_schema(profile("postgres"), FakeConnection(cursor), "customer"))
        self.assertEqual(cursor.executed, [], "a pinned profile must not query the catalogue")

    def test_a_catalogue_that_cannot_answer_falls_back(self):
        cursor = RoutingCursor({}, fail=("information_schema.tables",))
        self.assertIsNone(
            engines.table_schema(self.unpinned("postgres"), FakeConnection(cursor), "customer")
        )

    def test_qualified_carries_the_schema_it_was_given(self):
        source = self.unpinned("postgres")
        self.assertEqual(engines.qualified(source, "customer"), '"customer"')
        self.assertEqual(
            engines.qualified(source, "customer", schema="sales"), '"sales"."customer"'
        )

    def test_other_dialects_keep_their_own_answer(self):
        # MySQL calls its schema a database and SQLite has only one, so neither
        # should start querying information_schema for a table name.
        mysql = self.unpinned("mysql")
        self.assertEqual(engines.table_schema(mysql, FakeConnection(RoutingCursor({})), "orders"), "testdb")
        sqlite = profile("sqlite")
        cursor = RoutingCursor({})
        self.assertIsNone(engines.table_schema(sqlite, FakeConnection(cursor), "orders"))
        self.assertEqual(cursor.executed, [])

    def test_a_session_setting_does_not_get_a_server_side_cursor(self):
        # psycopg rewrites a named cursor as `DECLARE … CURSOR FOR <sql>`, and a
        # `SET` is not legal there: it came back as a syntax error.
        plain = FakeCursor(description=[], rows=[])
        named = FakeCursor(description=[], rows=[])
        connection = ServerSideCursorConnection(plain, named)
        engines.execute_sql(profile("postgres"), connection, "set search_path to public", 200)
        self.assertEqual(connection.named_calls, 0)
        self.assertEqual(plain.executed, ["set search_path to public"])


class SchemaQuestions(unittest.TestCase):
    """An unnamed schema is answered by the catalogue, or asked about.

    This is the schema half of what `store.resolve` does for datasources: one
    candidate is an answer, several are a question. Picking one of several is how
    a read lands on `archive.customer` while the caller meant `sales.customer` —
    both exist, both answer `describe_table`, and only one has the rows.
    """

    def unpinned(self, kind: str) -> dict:
        source = profile(kind)
        source["config"].pop("schema", None)
        return source

    def test_one_candidate_answers_itself(self):
        cursor = RoutingCursor({"information_schema.tables": [("sales",)]})
        found = engines.pick_schema(self.unpinned("postgres"), FakeConnection(cursor), "customer")
        self.assertEqual(found, "sales")

    def test_two_candidates_are_a_question(self):
        cursor = RoutingCursor({"information_schema.tables": [("archive",), ("sales",)]})
        with self.assertRaises(engines.DbError) as caught:
            engines.pick_schema(self.unpinned("postgres"), FakeConnection(cursor), "customer")
        error = caught.exception
        self.assertEqual(error.code, "user_error")
        self.assertIn("customer is in 2 schemas", error.message)
        self.assertIn("archive, sales", error.message)
        # The hint is what the model reads to know what to do next.
        self.assertIn("pass it as 'schema'", error.hint)
        self.assertIn("archive, sales", error.hint)

    def test_a_named_schema_is_never_asked(self):
        cursor = RoutingCursor({"information_schema.tables": [("archive",), ("sales",)]})
        found = engines.pick_schema(
            self.unpinned("postgres"), FakeConnection(cursor), "customer", schema="archive"
        )
        self.assertEqual(found, "archive")
        self.assertEqual(cursor.executed, [], "a named schema must not query the catalogue")

    def test_the_choices_come_with_their_size(self):
        # A bare list of seven schema names is a poor question. Counting is the one
        # fact that can be stated without guessing what a schema is for — and on the
        # sample openGauss source the caller's own work sits in the *smallest* of
        # the seven, so size is not a shortcut for "not the engine's" either.
        cursor = RoutingCursor(
            {
                "group by table_schema": [("archive", 312), ("sales", 6)],
                "table_name = %s": [("archive",), ("sales",)],
            }
        )
        with self.assertRaises(engines.DbError) as caught:
            engines.pick_schema(self.unpinned("postgres"), FakeConnection(cursor), "customer")
        error = caught.exception
        self.assertIn("archive (312 tables), sales (6 tables)", error.message)
        self.assertIn("archive (312 tables), sales (6 tables)", error.hint)

    def test_a_schema_with_one_table_is_singular(self):
        cursor = RoutingCursor(
            {
                "group by table_schema": [("sales", 1), ("warehouse", 40)],
                "table_name = %s": [("sales",), ("warehouse",)],
            }
        )
        with self.assertRaises(engines.DbError) as caught:
            engines.pick_schema(self.unpinned("postgres"), FakeConnection(cursor), "customer")
        self.assertIn("sales (1 table)", caught.exception.message)

    def test_a_catalogue_that_cannot_count_falls_back_to_names(self):
        cursor = RoutingCursor(
            {"table_name = %s": [("archive",), ("sales",)]},
            fail=("group by table_schema",),
        )
        with self.assertRaises(engines.DbError) as caught:
            engines.pick_schema(self.unpinned("postgres"), FakeConnection(cursor), "customer")
        self.assertIn("archive, sales", caught.exception.message)
        self.assertNotIn("tables)", caught.exception.message)

    def test_the_sizes_are_one_round_trip(self):
        cursor = RoutingCursor(
            {
                "group by table_schema": [("archive", 312), ("sales", 6)],
                "table_name = %s": [("archive",), ("sales",)],
            }
        )
        found = engines.schema_sizes(
            self.unpinned("postgres"), FakeConnection(cursor), ["archive", "sales"]
        )
        self.assertEqual(found, {"archive": 312, "sales": 6})
        self.assertEqual(len(cursor.executed), 1)
        self.assertIn("in (%s, %s)", cursor.executed[0])

    def test_a_dialect_without_that_catalogue_is_not_asked_for_sizes(self):
        cursor = RoutingCursor({})
        self.assertEqual(
            engines.schema_sizes(profile("sqlite"), FakeConnection(cursor), ["main"]), {}
        )
        self.assertEqual(cursor.executed, [])
    def test_a_pinned_profile_is_never_asked(self):
        cursor = RoutingCursor({"information_schema.tables": [("archive",), ("sales",)]})
        found = engines.pick_schema(profile("postgres"), FakeConnection(cursor), "customer")
        self.assertEqual(found, "public")
        self.assertEqual(cursor.executed, [])

    def test_a_probe_that_cannot_ask_keeps_the_old_fallback(self):
        # The tracing probes report what they managed to read; they must not turn
        # one ambiguous name into a failed walk.
        cursor = RoutingCursor({"information_schema.tables": [("archive",), ("sales",)]})
        found = engines.pick_schema(
            self.unpinned("postgres"), FakeConnection(cursor), "customer", ask=False
        )
        self.assertIsNone(found)

    def test_an_unreadable_catalogue_is_not_a_question(self):
        # A catalogue that cannot answer is not evidence of two candidates.
        cursor = RoutingCursor({}, fail=("information_schema.tables",))
        self.assertIsNone(
            engines.pick_schema(self.unpinned("postgres"), FakeConnection(cursor), "customer")
        )

    def test_describe_table_refuses_an_ambiguous_name(self):
        cursor = RoutingCursor({"information_schema.tables": [("archive",), ("sales",)]})
        with self.assertRaises(engines.DbError) as caught:
            engines.describe_table(self.unpinned("postgres"), FakeConnection(cursor), "customer", None)
        self.assertEqual(caught.exception.code, "user_error")
        self.assertIn("2 schemas", caught.exception.message)

    def test_describe_table_still_reads_public_when_it_may_not_ask(self):
        cursor = RoutingCursor(
            {
                "information_schema.tables": [("archive",), ("sales",)],
                "information_schema.columns": [("id", "integer", "NO", None, None, None, None)],
            }
        )
        info = engines.describe_table(
            self.unpinned("postgres"), FakeConnection(cursor), "customer", None, ask=False
        )
        self.assertIsNone(info.get("schema"))
        self.assertEqual([column["name"] for column in info["columns"]], ["id"])

    def test_sample_rows_refuses_an_ambiguous_name(self):
        cursor = RoutingCursor({"information_schema.tables": [("archive",), ("sales",)]})
        with self.assertRaises(engines.DbError) as caught:
            engines.sample_rows(self.unpinned("postgres"), FakeConnection(cursor), "customer", 5, None)
        self.assertEqual(caught.exception.code, "user_error")

    def test_the_engine_schemas_are_not_offered_as_choices(self):
        # `information_schema.schemata` reports dbe_perf and db4ai on openGauss, so
        # "this source has one schema" would never be true and every call would be
        # asked a pointless question.
        cursor = RoutingCursor({"information_schema.tables": [("sales",)]})
        found = engines.user_schemas(self.unpinned("gauss"), FakeConnection(cursor))
        self.assertEqual(found, ["sales"])
        statement = cursor.executed[0]
        self.assertIn("not in ('pg_catalog','information_schema')", statement)
        self.assertIn("not like 'pg\\_%'", statement)


class WholeSchemaQuestions(unittest.TestCase):
    """Reading every foreign key of a source needs one schema, or a question.

    The relation SQL reads exactly one schema. Before this it defaulted to
    `public` when the caller named none, so every key of every other schema was
    silently absent from the graph — not an error, just a graph that looked empty.
    """

    def unpinned(self, kind: str) -> dict:
        source = profile(kind)
        source["config"].pop("schema", None)
        return source

    def test_one_schema_answers_itself(self):
        cursor = RoutingCursor(
            {"information_schema.tables": [("sales",)], "FOREIGN KEY": [("sales", "orders", "cid", "sales", "customers", "id", "fk")]}
        )
        result = engines.list_relations(self.unpinned("postgres"), FakeConnection(cursor), None)
        self.assertEqual(result["schema"], "sales")
        self.assertEqual(result["total"], 1)

    def test_several_schemas_are_a_question(self):
        cursor = RoutingCursor({"information_schema.tables": [("archive",), ("public",)]})
        with self.assertRaises(engines.DbError) as caught:
            engines.list_relations(self.unpinned("postgres"), FakeConnection(cursor), None)
        error = caught.exception
        self.assertEqual(error.code, "user_error")
        self.assertIn("did not name a schema", error.message)
        self.assertIn("archive, public", error.message)
        self.assertIn("pass it as 'schema'", error.hint)

    def test_the_question_says_how_big_each_schema_is(self):
        # The point of the count: `public (5 tables)` and `archive (312 tables)`
        # are different questions from two bare names.
        cursor = RoutingCursor(
            {
                "count(*) from information_schema.tables": [("archive", 312), ("public", 5)],
                "information_schema.tables": [("archive",), ("public",)],
            }
        )
        with self.assertRaises(engines.DbError) as caught:
            engines.list_relations(self.unpinned("postgres"), FakeConnection(cursor), None)
        error = caught.exception
        self.assertIn("archive (312 tables), public (5 tables)", error.message)
        self.assertIn("archive (312 tables), public (5 tables)", error.hint)

    def test_a_named_schema_is_used_as_given(self):
        cursor = RoutingCursor({"FOREIGN KEY": []})
        result = engines.list_relations(
            self.unpinned("postgres"), FakeConnection(cursor), "sales"
        )
        self.assertEqual(result["schema"], "sales")
        self.assertEqual(len(cursor.executed), 1, "a named schema must not be looked up first")

    def test_a_pinned_profile_is_used_as_given(self):
        cursor = RoutingCursor({"FOREIGN KEY": []})
        result = engines.list_relations(profile("postgres"), FakeConnection(cursor), None)
        self.assertEqual(result["schema"], "public")
        self.assertEqual(len(cursor.executed), 1)

    def test_sqlite_and_oracle_are_never_asked(self):
        # SQLite has one schema and Oracle's owner is its user: neither has a
        # list of schemas to offer, so neither may start querying for one.
        sqlite_cursor = RoutingCursor({"sqlite_master": []})
        engines.list_relations(profile("sqlite"), FakeConnection(sqlite_cursor), None, ask=False)
        self.assertEqual(sqlite_cursor.executed, ["select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name"])

    def test_an_unreadable_catalogue_keeps_the_old_default(self):
        cursor = RoutingCursor({"FOREIGN KEY": []}, fail=("information_schema.tables",))
        result = engines.list_relations(self.unpinned("postgres"), FakeConnection(cursor), None)
        self.assertIsNone(result["schema"])


class BusinessKeyLookups(unittest.TestCase):
    """The three helpers a business key needs: family, a count, a few samples.

    All three are read-only and all three take a whitelist from the catalogue, so
    a scene file can never name a column that reaches SQL. The value always
    travels as a bind parameter — the count case below asserts that the statement
    text does not contain it.
    """

    def test_a_type_name_maps_to_a_binding_family(self):
        self.assertEqual(engines.column_family("character varying(16)"), "char")
        self.assertEqual(engines.column_family("VARCHAR2"), "char")
        self.assertEqual(engines.column_family("numeric(12,2)"), "number")
        self.assertEqual(engines.column_family("integer"), "number")
        self.assertEqual(engines.column_family("timestamp without time zone"), "date")
        self.assertEqual(engines.column_family("date"), "date")
        self.assertEqual(engines.column_family("jsonb"), "any")
        self.assertEqual(engines.column_family(""), "any")
        self.assertEqual(engines.column_family(None), "any")

    def test_a_value_is_bound_by_family(self):
        self.assertEqual(engines.bind_value("1", "number"), 1)
        self.assertEqual(engines.bind_value("1.5", "number"), 1.5)
        self.assertEqual(engines.bind_value("007", "char"), "007", "leading zeros survive")
        self.assertEqual(engines.bind_value("A001", "date"), "A001")
        self.assertIsNone(engines.bind_value("not a number", "number"))

    # -- a qualified name is a name plus a schema -------------------------

    def test_a_qualified_table_name_splits_into_a_table_and_a_schema(self):
        # `list_tables` prints `sales.customer`; a caller pastes that back. Taking
        # the whole string as the table name made the catalogue search for a table
        # literally called `sales.customer`, find nothing, and raise "table not
        # found" for a table the previous call had just listed.
        self.assertEqual(engines.split_qualified("sales.customer"), ("customer", "sales"))
        self.assertEqual(engines.split_qualified("public.warehouse"), ("warehouse", "public"))
        self.assertEqual(engines.split_qualified('"sales"."customer"'), ("customer", "sales"))
        self.assertEqual(engines.split_qualified("customer"), ("customer", None))

    def test_an_explicit_schema_beats_the_prefix(self):
        # The argument is the caller's explicit answer, so it wins over a guess
        # read out of the string.
        self.assertEqual(
            engines.split_qualified("sales.customer", "archive"), ("customer", "archive")
        )

    def test_a_dotted_name_is_left_alone_when_it_cannot_be_split(self):
        # A table name that genuinely contains a dot has no schema half; guessing
        # would read a table nobody named.
        self.assertEqual(engines.split_qualified(".customer"), (".customer", None))
        self.assertEqual(engines.split_qualified("sales."), ("sales.", None))

    def test_a_qualified_name_reaches_the_catalogue_as_two_parts(self):
        # The describe path is where the bug bit: the query must ask for
        # table_name='customer' and table_schema='sales', not for the joined string.
        class Recording(FakeCursor):
            def __init__(self, **kwargs):
                super().__init__(**kwargs)
                self.bound: list = []

            def execute(self, sql, params=None):
                self.bound.append(params)
                super().execute(sql, params)

        cursor = Recording(description=[("id", "integer", "NO", None, None, None, None)], rows=[])
        try:
            engines.describe_table(profile("gauss"), FakeConnection(cursor), "sales.customer", None)
        except engines.DbError:
            pass
        self.assertTrue(cursor.executed, "the catalogue must have been asked")
        self.assertEqual(cursor.bound[0], ("customer", "sales"))

    def test_a_column_outside_the_catalogue_is_refused_before_any_sql(self):
        cursor = FakeCursor()
        payload = engines.sample_values(
            profile("sqlite"), FakeConnection(cursor), "t_order", "note", {("t_order", "id")}
        )
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["reason"], "unknown_table_or_column")
        self.assertEqual(payload["values"], [])
        self.assertEqual(cursor.executed, [], "no statement may be built for an unknown column")

    def test_a_count_outside_the_catalogue_is_refused_before_any_sql(self):
        cursor = FakeCursor()
        payload = engines.count_matching(
            profile("sqlite"), FakeConnection(cursor), "t_order", "note", "x", {("t_order", "id")}
        )
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["reason"], "unknown_table_or_column")
        self.assertEqual(payload["hits"], 0)
        self.assertEqual(cursor.executed, [])

    def test_the_count_binds_its_value_instead_of_printing_it(self):
        cursor = FakeCursor(
            description=[("id",), ("code",)], rows=[(1, "A001"), (2, "A001")], rowcount=2
        )
        payload = engines.count_matching(
            profile("sqlite"),
            FakeConnection(cursor),
            "t_order",
            "code",
            "A001",
            {("t_order", "code")},
            limit=10,
        )
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["hits"], 2)
        self.assertFalse(payload["truncated"])
        self.assertEqual(len(cursor.executed), 1)
        self.assertIn("?", cursor.executed[0], "sqlite wants a placeholder")
        self.assertNotIn("A001", cursor.executed[0], "the value must not be in the statement")

    def test_one_row_past_the_limit_is_reported_as_truncated(self):
        cursor = FakeCursor(
            description=[("id",)], rows=[(1,), (2,), (3,)], rowcount=3
        )
        payload = engines.count_matching(
            profile("sqlite"), FakeConnection(cursor), "t_order", "code", 1, {("t_order", "code")}, limit=2
        )
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["hits"], 2, "the extra row proves there are more but is not counted")
        self.assertTrue(payload["truncated"])

    def test_samples_skip_nulls_and_dedupe_in_python(self):
        cursor = FakeCursor(description=[("code",)], rows=[("A001",), ("A001",), (None,), ("A002",)])
        payload = engines.sample_values(
            profile("sqlite"), FakeConnection(cursor), "t_order", "code", {("t_order", "code")}, limit=10
        )
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["values"], ["A001", "A002"])
        statement = cursor.executed[0]
        self.assertIn("IS NOT NULL", statement)
        self.assertNotIn("DISTINCT", statement.upper(), "no DISTINCT: it would scan the whole table")

    def test_oracle_date_ranges_bind_datetimes_not_iso_strings(self):
        """Oracle converts ISO strings to TIMESTAMP by NLS_DATE_FORMAT (DD-MON-YY),
        so binding '2026-01-02' to a TIMESTAMP comparison raises ORA-01843. The
        rule helpers must bind real datetime objects on Oracle for same_day and
        within_minutes, while leaving the target column bare so an index works.

        Verified against a real Oracle Free container; this guards the shape.
        """
        import datetime

        class BindCursor(FakeCursor):
            def __init__(self):
                super().__init__(description=[("paid_at",)], rows=[])
                self.params = None

            def execute(self, sql, params=None):
                self.params = params
                super().execute(sql, params)

        for op, minutes in (("same_day", 0), ("within_minutes", 30)):
            with self.subTest(op=op):
                cursor = BindCursor()
                result = engines.weak_candidates(
                    profile("oracle"), FakeConnection(cursor), "T_TRANS", "PAID_AT",
                    ["2026-01-02 10:00:00"], op, minutes, 50,
                )
                self.assertNotIn('"PAID_AT" =', result["sql"])
                # column stays bare: a comparison, never TO_DATE(PAID_AT)
                self.assertIn('"PAID_AT" >=', result["sql"])
                self.assertNotIn("TO_DATE", result["sql"].upper())
                self.assertTrue(cursor.params)
                for bound in cursor.params:
                    self.assertIsInstance(
                        bound, datetime.datetime,
                        f"Oracle date bind must be a datetime, got {bound!r}",
                    )


# The connection block py_opengauss appends to every diagnostic. It is echoed
# verbatim whatever the statement did, and "connect_timeout" in it is the only
# "timeout" a bad column, a bad table or a syntax error is ever accompanied by.
GAUSS_DSN_TAIL = (
    "CONNECTION: [idle]\n"
    "  client_address: 172.17.0.1/32\n"
    "  client_port: 42068\n"
    "CONNECTOR: [IP4] pq://gaussdb:***@127.0.0.1:15432/postgres?[connect_timeout]=10\n"
    "  category: None\n"
    "DRIVER: py_opengauss.driver.pq3.Driver"
)


class _DriverError(Exception):
    """A driver exception the way py_opengauss shapes one.

    `code` carries the SQLSTATE and `str()` appends the connection block, which
    is exactly the pair that used to be flattened into one substring search.
    """

    def __init__(self, code, message, tail=GAUSS_DSN_TAIL):
        super().__init__(message)
        self.code = code
        self.message = message
        self.tail = tail

    def __str__(self):
        return f"{self.message}\n  CODE: {self.code}\n{self.tail}"


class _PsycopgError(Exception):
    """A psycopg3 error: the SQLSTATE is on `sqlstate`, not `code`."""

    def __init__(self, sqlstate, message):
        super().__init__(message)
        self.sqlstate = sqlstate


class TimeoutRecognition(unittest.TestCase):
    """A real driver's timeout message is recognised across every engine.

    The alias/weak lookups catch raw DBAPI exceptions (they have no common base
    with DbError), so this has to tell a timeout apart from a bad table. Each
    line below is the wording a driver actually emits.
    """

    def test_each_drivers_own_timeout_message_is_recognised(self):
        messages = [
            sqlite3.OperationalError("interrupted"),  # SQLite progress handler
            Exception("canceling statement due to statement timeout"),  # PG/gauss
            Exception("Query execution was interrupted, maximum statement execution time exceeded"),
            Exception("ORA-01013: user requested cancel of current operation"),
            Exception("ORA-12170: TNS:Connect timeout occurred"),
        ]
        for error in messages:
            with self.subTest(message=str(error)):
                self.assertTrue(engines._is_timeout(error), str(error))

    def test_an_ordinary_error_is_not_mistaken_for_a_timeout(self):
        self.assertFalse(engines._is_timeout(sqlite3.OperationalError("no such table: t_gone")))

    def test_a_gauss_statement_error_is_not_a_timeout(self):
        # Verbatim shape of what py_opengauss raises on the sample openGauss
        # source; the SQLSTATE is on `.code` and the DSN rides along on `str()`.
        cases = [
            ("42601", 'syntax error at or near "selec"'),
            ("42703", 'column "nope" does not exist'),
            ("42P01", 'relation "no_such_table_xyz" does not exist on gaussdb'),
        ]
        for code, message in cases:
            with self.subTest(code=code):
                error = _DriverError(code, message)
                self.assertIn("connect_timeout", str(error), "the DSN echo must be in play")
                self.assertFalse(
                    engines._is_timeout(error),
                    f"{code} is a SQL error, not a timeout:\n{error}",
                )

    def test_a_gauss_timeout_is_still_a_timeout(self):
        error = _DriverError("57014", "canceling statement due to statement timeout")
        self.assertTrue(engines._is_timeout(error), str(error))

    def test_the_intervention_class_never_denies_a_timeout_by_itself(self):
        # 57 is "operator intervention": 57014 is the timeout, and the other
        # codes in the class are a shutdown or a cancel. Those still read the
        # prose rather than being rejected on the code alone.
        self.assertFalse(
            engines._is_timeout(_DriverError("57P01", "terminating connection due to administrator command"))
        )
        self.assertFalse(engines._is_timeout(_DriverError("57P03", "the database system is starting up")))
        self.assertTrue(engines._is_timeout(_DriverError("57P01", "canceling statement due to statement timeout")))

    def test_a_statement_that_mentions_a_timeout_column_is_not_a_timeout(self):
        # py_opengauss echoes the failing statement, so the words of the query
        # itself land in the message. Scrubbing the DSN is not enough on its own.
        error = _DriverError(
            "42703",
            'column "connect_timeout" does not exist\nSTATEMENT: select connect_timeout from t',
        )
        self.assertIn("timeout", str(error).lower())
        self.assertFalse(engines._is_timeout(error), str(error))

    def test_a_psycopg_statement_error_is_not_a_timeout(self):
        error = _PsycopgError("42P01", 'relation "no_such_table_xyz" does not exist')
        self.assertFalse(engines._is_timeout(error))
        self.assertTrue(engines._is_timeout(_PsycopgError("57014", "canceling statement due to statement timeout")))

    def test_a_dsn_echo_alone_does_not_make_a_timeout(self):
        # No SQLSTATE at all (a driver that only has text): the DSN block is
        # still not evidence of anything, so it must be stripped before matching.
        error = Exception('relation "no_such_table_xyz" does not exist\n' + GAUSS_DSN_TAIL)
        self.assertFalse(engines._is_timeout(error))
        self.assertFalse(engines._is_timeout(Exception(GAUSS_DSN_TAIL)))

    def test_the_timeout_shapes_each_driver_really_raises(self):
        # One per driver, shaped the way that driver actually reports a deadline:
        # a MySQL error number, an Oracle ORA text, a psycopg3 class with no
        # SQLSTATE, and PostgreSQL's cancelled-statement SQLSTATE.
        class OperationalError(Exception):
            """Stands in for pymysql.err.OperationalError / oracledb's namesake."""

            def __init__(self, *args, sqlstate=None):
                super().__init__(*args)
                self.sqlstate = sqlstate

        class QueryCanceled(_PsycopgError):
            pass

        class ConnectionTimeout(Exception):
            """psycopg3's `ConnectionTimeout`: no sqlstate, no code, prose only."""

        cases = [
            (
                "mysql max_execution_time",
                OperationalError(3024, "Query execution was interrupted, maximum statement execution time exceeded"),
            ),
            ("mysql killed", OperationalError(1317, "Query execution was interrupted")),
            ("postgres statement_timeout", QueryCanceled("57014", "canceling statement due to statement timeout")),
            ("psycopg connect timeout", ConnectionTimeout("connection timeout expired")),
            ("oracle ORA-01013", OperationalError("ORA-01013: user requested cancel of current operation")),
            ("oracle ORA-12170", OperationalError("ORA-12170: TNS:Connect timeout occurred")),
            ("sqlite progress handler", sqlite3.OperationalError("interrupted")),
        ]
        for label, error in cases:
            with self.subTest(case=label):
                self.assertTrue(engines._is_timeout(error), f"{label}: {error}")

    def test_ordinary_errors_of_each_driver_are_not_timeouts(self):
        class OperationalError(Exception):
            def __init__(self, *args, sqlstate=None):
                super().__init__(*args)
                self.sqlstate = sqlstate

        cases = [
            ("mysql missing table", OperationalError(1146, "Table 'db.t' doesn't exist")),
            ("mysql syntax", OperationalError(1064, "You have an error in your SQL syntax")),
            ("oracle missing table", OperationalError("ORA-00942: table or view does not exist")),
            ("oracle invalid identifier", OperationalError("ORA-00904: invalid identifier")),
            ("postgres missing table", _PsycopgError("42P01", 'relation "t" does not exist')),
            ("sqlite syntax", sqlite3.OperationalError('near "selec": syntax error')),
        ]
        for label, error in cases:
            with self.subTest(case=label):
                self.assertFalse(engines._is_timeout(error), f"{label}: {error}")


class CellPolicy(unittest.TestCase):
    """`_cell` summarises long text under `auto`, keeps it under `full`."""

    def _set_policy(self, policy: str) -> None:
        engines.TEXT_POLICY = policy

    def test_short_text_is_untouched_under_auto(self):
        self._set_policy("auto")
        self.assertEqual(engines._cell("hello"), "hello")

    def test_long_text_is_summarised_under_auto(self):
        self._set_policy("auto")
        long = "x" * 300
        rendered = engines._cell(long)
        self.assertTrue(rendered.startswith("x" * 50))
        self.assertTrue(rendered.endswith("x" * 50))
        self.assertIn("…(300 chars)…", rendered)
        self.assertLess(len(rendered), 200)

    def test_unknown_policy_falls_back_to_auto(self):
        self.assertEqual(engines.text_policy("headtail"), "auto")
        self.assertEqual(engines.text_policy("FULL"), "full")
        self.assertEqual(engines.text_policy(None), "auto")

    def test_full_keeps_the_whole_cell(self):
        self._set_policy("full")
        long = "b" * 300
        self.assertEqual(engines._cell(long), long)

    def test_max_text_truncation_still_applies_under_full(self):
        self._set_policy("full")
        huge = "c" * (engines.MAX_TEXT + 100)
        rendered = engines._cell(huge)
        self.assertEqual(len(rendered), engines.MAX_TEXT + len("… (+100)"))
        self.assertIn("(+100)", rendered)

    def test_blob_is_never_summarised(self):
        self._set_policy("auto")
        blob = b"\x01\x02" * 5000
        rendered = engines._cell(blob)
        self.assertTrue(rendered.startswith(f"<{len(blob)} bytes> "))
        self.assertNotIn("(共", rendered)

    def test_numbers_and_nulls_are_untouched_under_auto(self):
        self._set_policy("auto")
        self.assertEqual(engines._cell(None), None)
        self.assertEqual(engines._cell(42), 42)


class _FakeRoleNode:
    """Answers `prepare(...)()` with canned rows, or raises what it was given."""

    def __init__(self, rows):
        self._answer = rows

    def prepare(self, sql: str):
        answer = self._answer

        def run(*args):
            if isinstance(answer, Exception):
                raise answer
            return answer

        return run


class _FakeGaussRaw(_FakeRoleNode):
    """A node that knows whether it is a standby, and records being closed."""

    def __init__(self, standby: bool):
        super().__init__([(standby,)])
        self.primary = not standby
        self.closed = False

    def close(self):
        self.closed = True


class GaussPlumbing(unittest.TestCase):
    """The openGauss path without a server: host list, IRI, TLS shim, placeholders.

    These started as a hand-run script, which meant the one engine that cannot be
    reached from a container had no automatic coverage at all.
    """

    def test_a_comma_host_list_keeps_per_host_ports(self):
        hosts = engines._host_list({"host": "10.0.0.1,10.0.0.2:30101", "port": 30100})
        self.assertEqual(hosts, [("10.0.0.1", 30100), ("10.0.0.2", 30101)])

    def test_a_declared_hosts_array_wins_over_host(self):
        hosts = engines._host_list({"hosts": [{"host": "h1", "port": 1}, "h2"], "port": 5432})
        self.assertEqual(hosts, [("h1", 1), ("h2", 5432)])

    def test_an_empty_config_still_names_one_host(self):
        self.assertEqual(engines._host_list({}), [("localhost", 5432)])

    def test_the_iri_carries_every_host(self):
        # The password has an `@` in it, so it cannot ride in the userinfo —
        # `_connect_gauss` passes it (and the user) as keywords instead.
        iri = engines._gauss_iri({"host": "a,b:2", "port": 1, "database": "demo", "user": "u"}, "p@ss")
        self.assertEqual(iri, "opengauss://a:1,b:2/demo")

    def test_plain_credentials_are_still_embedded(self):
        iri = engines._gauss_iri({"host": "h", "database": "d", "user": "u"}, "secret")
        self.assertEqual(iri, "opengauss://u:secret@h:5432/d")

    def test_a_password_with_iri_syntax_stays_out_of_the_iri(self):
        # py_opengauss.iri.parse does not percent-decode: encoding the password
        # here would hand the driver `p%40ss%2Fword` as the literal secret, and
        # the server rejects it. It has to stay out of the IRI entirely.
        iri = engines._gauss_iri({"host": "h", "user": "u", "database": "d"}, "p@ss/word")
        self.assertEqual(iri, "opengauss://h:5432/d")
        self.assertNotIn("p@ss", iri)
        self.assertNotIn("%40", iri)

    def test_a_user_with_iri_syntax_stays_out_of_the_iri(self):
        self.assertEqual(
            engines._gauss_iri({"host": "h", "user": "u@corp", "database": "d"}, "secret"),
            "opengauss://h:5432/d",
        )

    def test_a_password_only_source_has_no_credentials_prefix(self):
        self.assertEqual(engines._gauss_iri({"host": "h", "database": "d"}, None), "opengauss://h:5432/d")

    def test_the_database_name_is_not_encoded(self):
        # The driver keeps the path verbatim, so quoting it would just rename
        # the database on the server.
        self.assertEqual(
            engines._gauss_iri({"host": "h", "database": "my db"}, None), "opengauss://h:5432/my db"
        )

    def test_the_special_password_reaches_the_driver_verbatim(self):
        """The regression guard: what `py_opengauss.open` finally passes down.

        `open()` merges `**kw` over the parsed IRI (`clientparameters.normalize`),
        so the keyword path bypasses the parser that mangles the secret.
        """
        try:
            from py_opengauss import clientparameters, iri as iri_module
        except ImportError:  # pragma: no cover - environment problem
            self.skipTest("py_opengauss is not installed")

        secret = "p@ss#w/ord"
        config = {"host": "h", "port": 1, "database": "d", "user": "u"}
        iri = engines._gauss_iri(config, None)
        self.assertNotIn("p@ss", iri)

        # An empty IRI folding plus the credential keywords is exactly the
        # merge `open()` performs.
        params = clientparameters.normalize(
            list(clientparameters.denormalize_parameters(iri_module.parse(iri)[0]))
            + list(
                clientparameters.denormalize_parameters(
                    {"user": "u", "password": secret, "connect_timeout": 5}
                )
            )
        )
        self.assertEqual(params["password"], secret)
        self.assertEqual(params["user"], "u")
        self.assertEqual(params["database"], "d")
        self.assertEqual(params["host"], "h")
        self.assertEqual(params["connect_timeout"], 5)

    def test_the_old_encoding_is_what_broke_it(self):
        """Guard the premise: an encoded secret is *not* decoded by the parser."""
        try:
            from py_opengauss import iri as iri_module
        except ImportError:  # pragma: no cover - environment problem
            self.skipTest("py_opengauss is not installed")

        encoded = quote("p@ss#w/ord", safe="")
        self.assertEqual(encoded, "p%40ss%23w%2Ford")
        parsed = iri_module.parse(f"opengauss://u:{encoded}@h:1/d")[0]
        # The bug in one line: the driver would authenticate with this.
        self.assertEqual(parsed["password"], encoded)

    def test_connect_gauss_passes_the_password_as_a_keyword(self):
        """`_connect_gauss` hands the driver an IRI with no credentials in it."""
        calls = {}

        def fake_open(iri, **kw):
            calls["iri"] = iri
            calls["kw"] = kw
            raise RuntimeError("stop here")

        module = type("FakeModule", (), {"open": staticmethod(fake_open), "__name__": "py_opengauss"})
        original = sys.modules.get("py_opengauss")
        sys.modules["py_opengauss"] = module
        try:
            with self.assertRaises(engines.DbError):
                engines._connect_gauss(
                    {"readOnly": True},
                    # A closed port, so the psycopg fallback fails at once too.
                    {"host": "127.0.0.1", "port": 1, "user": "u", "database": "d"},
                    "p@ss#w/ord",
                    5,
                )
        finally:
            if original is None:
                sys.modules.pop("py_opengauss", None)
            else:
                sys.modules["py_opengauss"] = original

        self.assertNotIn("p@ss", calls["iri"])
        self.assertNotIn("%40", calls["iri"])
        self.assertEqual(calls["iri"], "opengauss://127.0.0.1:1/d")
        self.assertEqual(calls["kw"]["password"], "p@ss#w/ord")
        self.assertEqual(calls["kw"]["user"], "u")
        self.assertEqual(calls["kw"]["connect_timeout"], 5)

    def test_connect_gauss_still_passes_plain_credentials_as_keywords(self):
        """The keyword path is the only one, so a simple password rides it too."""
        calls = {}

        def fake_open(iri, **kw):
            calls["iri"] = iri
            calls["kw"] = kw
            raise RuntimeError("stop here")

        module = type("FakeModule", (), {"open": staticmethod(fake_open), "__name__": "py_opengauss"})
        original = sys.modules.get("py_opengauss")
        sys.modules["py_opengauss"] = module
        try:
            with self.assertRaises(engines.DbError):
                engines._connect_gauss(
                    {}, {"host": "127.0.0.1", "port": 1, "user": "u", "database": "d"}, "secret", 5
                )
        finally:
            if original is None:
                sys.modules.pop("py_opengauss", None)
            else:
                sys.modules["py_opengauss"] = original

        self.assertEqual(calls["kw"]["password"], "secret")

    def test_the_role_probe_reads_every_row_shape(self):
        """`pg_is_in_recovery()` comes back in whatever shape the driver likes."""
        for rows, expected in (
            ([(True,)], False),  # tuple, standby
            ([(False,)], True),  # tuple, primary
            ([["t"]], False),  # list
            (["true"], False),  # scalar text
            (["f"], True),
            ([(1,)], False),  # an int answer
            ([(0,)], True),
            ([None], True),  # no answer is not a standby
            ([], True),
        ):
            self.assertEqual(engines._gauss_is_primary(_FakeRoleNode(rows)), expected, rows)

    def test_a_probe_that_fails_keeps_the_connection(self):
        """An unknown role must not cost us the only session we have."""
        self.assertTrue(engines._gauss_is_primary(_FakeRoleNode(RuntimeError("no such function"))))

    def test_a_writable_source_skips_the_standby(self):
        """The whole fix: node 1 is a standby, node 2 is the primary."""
        opened = []

        def fake_open(iri, **kw):
            opened.append(iri)
            return _FakeGaussRaw(standby=len(opened) == 1)

        connection, attempts = self._direct(fake_open, prefer_master=True)

        self.assertEqual(opened, ["opengauss://a:1/d", "opengauss://b:2/d"])
        self.assertIsNotNone(connection)
        self.assertTrue(connection.primary)
        self.assertEqual(len(attempts), 1)
        self.assertIn("a:1", attempts[0])
        self.assertIn("standby", attempts[0])

    def test_a_read_only_source_takes_the_first_node_that_answers(self):
        """A standby serves reads, so a read source must not walk past it."""
        opened = []

        def fake_open(iri, **kw):
            opened.append(iri)
            return _FakeGaussRaw(standby=True)

        connection, attempts = self._direct(fake_open, prefer_master=False)

        self.assertEqual(opened, ["opengauss://a:1/d"])
        self.assertIsNotNone(connection)
        self.assertEqual(attempts, [])

    def test_every_node_of_the_cluster_is_tried(self):
        """No primary anywhere reports each node instead of only the last."""
        errors = iter([OSError("refused"), OSError("timed out")])

        def fake_open(iri, **kw):
            raise next(errors)

        connection, attempts = self._direct(fake_open, prefer_master=True)

        self.assertIsNone(connection)
        self.assertEqual(len(attempts), 2)
        self.assertIn("refused", attempts[0])
        self.assertIn("timed out", attempts[1])

    def _direct(self, fake_open, prefer_master):
        """Run `_gauss_open_direct` over a two-node cluster with a fake driver."""
        module = type("FakeModule", (), {"open": staticmethod(fake_open), "__name__": "py_opengauss"})
        original = sys.modules.get("py_opengauss")
        sys.modules["py_opengauss"] = module
        try:
            return engines._gauss_open_direct(
                {"host": "a:1,b:2", "user": "u", "database": "d"},
                "secret",
                5,
                prefer_master=prefer_master,
            )
        finally:
            if original is None:
                sys.modules.pop("py_opengauss", None)
            else:
                sys.modules["py_opengauss"] = original

    def test_one_placeholder_becomes_a_dollar_bind(self):
        rewrite = engines._GaussCursor._rewrite
        self.assertEqual(rewrite("where a = %s", 1), "where a = $1")
        self.assertEqual(rewrite("where a = %s and b = %s", 2), "where a = $1 and b = $2")

    def test_a_statement_the_rewriter_cannot_match_is_left_alone(self):
        rewrite = engines._GaussCursor._rewrite
        self.assertEqual(rewrite("select 1", 0), "select 1")
        # A count that does not match is not ours to guess at: the server reports it.
        self.assertEqual(rewrite("where a = %s and b = %s", 1), "where a = %s and b = %s")


class _GaussTagNode:
    """Answers `prepare(sql)(*params)` the way `py_opengauss` really does.

    `Statement.__call__` in `py_opengauss/driver/pq3.py` returns a two-item
    tuple `(command tag, count)` for a statement with no result set, and a
    plain `list` of rows for one with a result set. `column_names` is an
    attribute of the statement either way. Measured on a real openGauss source:

        update ledger ... where id = 1   ->  ('UPDATE', 1)
        create table ...                 ->  ('CREATE TABLE', None)
        select id, account_no ...        ->  [(1, 'A-100'), (2, 'A-100'), ...]
    """

    def __init__(self, result, columns=()):
        self._result = result
        self._columns = list(columns)
        self.executed: list[str] = []
        self.closed = False

    def prepare(self, sql: str):
        raw = self

        def statement(*params):
            raw.executed.append(sql)
            if isinstance(raw._result, Exception):
                raise raw._result
            return raw._result

        statement.column_names = list(raw._columns)
        return statement

    def execute(self, sql: str):
        self.executed.append(sql)

    def close(self):
        self.closed = True


class GaussCommandTagCounts(unittest.TestCase):
    """A write on openGauss reports the count the driver put in its tag.

    The bug this guards against: `_GaussCursor.execute` did
    `self._rows = list(result or [])` and then `rowcount = len(self._rows)`.
    A write's result is `('UPDATE', 1)`, so `list()` made it two "rows" and
    every write -- an update touching one row, one touching none, and a
    single-row insert -- reported `affectedRows: 2`.
    """

    def setUp(self):
        # The global write switch is read on every call. A settings file in the
        # real runtime directory would override the variable below, so the suite
        # points at an empty one and lets the fallback grant the write.
        self._saved_write = os.environ.get("DB_MCP_ALLOW_WRITE")
        self._saved_runtime = os.environ.get("DB_MCP_RUNTIME")
        os.environ["DB_MCP_ALLOW_WRITE"] = "1"
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name
        self.addCleanup(self._restore)

    def _restore(self):
        for name, saved in (
            ("DB_MCP_ALLOW_WRITE", self._saved_write),
            ("DB_MCP_RUNTIME", self._saved_runtime),
        ):
            if saved is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = saved
        self.tmp.cleanup()

    def run_write(self, result, sql: str, columns=(), **kwargs):
        # `columns` is what the statement reports for a result set; a write
        # reports none, which is how `_rows` knows to return no columns.
        raw = _GaussTagNode(result, columns=columns)
        out = engines.execute_sql(profile("gauss", **kwargs), engines._GaussConnection(raw), sql, 200)
        return raw, out

    def test_a_gauss_write_reports_the_count_the_driver_gave_it(self):
        for count in (1, 0):
            with self.subTest(count=count):
                # Zero is a real answer -- "this touched nothing" -- not "unknown".
                raw, result = self.run_write(
                    ("UPDATE", count), "update ledger set amount = amount + 0 where id = 1"
                )
                self.assertEqual(result["affectedRows"], count)
                self.assertEqual(result["rows"], [], "a write has no result set")
                self.assertIn("COMMIT", raw.executed, "the write was still committed")

    def test_a_gauss_write_with_no_count_omits_affected_rows(self):
        raw, result = self.run_write(("CREATE TABLE", None), "create table demo_items (id int)", allow_ddl=True)
        self.assertNotIn("affectedRows", result, "an unknown count must not be reported as a number")
        self.assertEqual(result["rows"], [])
        self.assertIn("COMMIT", raw.executed)

    def test_a_gauss_read_still_counts_its_rows(self):
        rows = [(1, "A-100"), (2, "A-100"), (3, "B-200")]
        raw = _GaussTagNode(rows, columns=["id", "account_no"])
        cursor = engines._GaussCursor(raw)
        cursor.execute("select id, account_no from ledger order by id")
        self.assertEqual(cursor.rowcount, 3)
        self.assertEqual([column[0] for column in cursor.description], ["id", "account_no"])
        self.assertEqual(list(cursor), rows)

        raw, result = self.run_write(
            rows, "select id, account_no from ledger order by id", columns=["id", "account_no"]
        )
        self.assertEqual(result["rowCount"], 3)
        self.assertEqual(result["columns"], ["id", "account_no"])
        self.assertNotIn("affectedRows", result, "a read reports no affectedRows")

    def test_a_gauss_delete_reports_its_own_count(self):
        # Deliberately not only 2: `len(('DELETE', 2))` is also 2, so a count
        # equal to the tuple's length could not tell "read the tag" from
        # "counted the tuple". 7 can only have come out of the tag.
        for count in (2, 7):
            with self.subTest(count=count):
                raw, result = self.run_write(
                    ("DELETE", count), "delete from ledger where id in (950, 951)"
                )
                self.assertEqual(result["affectedRows"], count)


@unittest.skipIf(HAS_NATIVE_WRAP_SOCKET, "this interpreter still ships ssl.wrap_socket")
class SslShim(unittest.TestCase):
    """The replacement for `ssl.wrap_socket`, which Python 3.12 removed.

    py_opengauss calls it, so without the shim the driver raises AttributeError
    before the handshake. The subtlety is the default: `wrap_socket` never
    verified, while `PROTOCOL_TLS_CLIENT` does — a naive replacement would fail
    every connection to a server with a self-signed certificate.
    """

    def tearDown(self):
        # Leave the module as it was found; the shim is installed on the `ssl`
        # module itself, so leaking it would change every later test.
        if not HAS_NATIVE_WRAP_SOCKET and hasattr(ssl, "wrap_socket"):
            del ssl.wrap_socket

    def _wrapped(self, **kwargs):
        engines._ssl_shim()
        self.assertTrue(hasattr(ssl, "wrap_socket"), "the shim did not install")
        client, server = socket.socketpair()
        self.addCleanup(server.close)
        wrapped = ssl.wrap_socket(client, do_handshake_on_connect=False, **kwargs)
        self.addCleanup(wrapped.close)
        return wrapped

    def test_the_shim_does_not_verify_by_default(self):
        wrapped = self._wrapped()
        self.assertEqual(wrapped.context.verify_mode, ssl.CERT_NONE)
        self.assertFalse(wrapped.context.check_hostname)

    def test_a_caller_that_asks_for_verification_gets_it(self):
        wrapped = self._wrapped(cert_reqs=ssl.CERT_REQUIRED)
        self.assertEqual(wrapped.context.verify_mode, ssl.CERT_REQUIRED)
        # Hostname checking has to stay off even then: the shim has no host to
        # check against, and turning it on makes `wrap_socket` raise.
        self.assertFalse(wrapped.context.check_hostname)

    def test_a_server_side_socket_uses_the_server_protocol(self):
        client, server = socket.socketpair()
        self.addCleanup(client.close)
        engines._ssl_shim()
        wrapped = ssl.wrap_socket(server, server_side=True, do_handshake_on_connect=False)
        self.addCleanup(wrapped.close)
        self.assertEqual(wrapped.context.protocol, ssl.PROTOCOL_TLS_SERVER)


class OracleCatalogueFallback(unittest.TestCase):
    """A catalogue older than 12c has no `ORACLE_MAINTAINED`, and must still list.

    The first query filters Oracle's own bookkeeping out of `all_tables`; the
    fallback drops that filter rather than failing the call. Only a server that
    rejects the column can show which one ran, so the cursor is told to fail on
    the fragment that names it.
    """

    def test_a_catalogue_without_the_flag_falls_back_to_the_plain_listing(self):
        cursor = RoutingCursor(
            {"all_tables": [("TEST", "ORDERS", "TABLE")]},
            fail=("oracle_maintained",),
        )
        result = engines.list_tables(profile("oracle"), FakeConnection(cursor), "TEST")
        self.assertEqual([table["name"] for table in result["tables"]], ["ORDERS"])
        self.assertEqual(len(cursor.executed), 2, "the fallback query never ran")
        self.assertIn("oracle_maintained", cursor.executed[0])
        self.assertNotIn("oracle_maintained", cursor.executed[1])
        self.assertIn("all_objects", cursor.executed[0])
        self.assertNotIn("all_objects", cursor.executed[1])

    def test_the_fallback_still_binds_the_owner_twice(self):
        # Two `:1`/`:2` placeholders over a `union all`: oracledb counts the
        # occurrences, not the distinct names.
        cursor = RecordingCursor({"all_tables": []}, fail=("oracle_maintained",))
        engines.list_tables(profile("oracle"), FakeConnection(cursor), "TEST")
        self.assertEqual([len(binds) for binds in cursor.binds], [2, 2])


class EverySchemaIsListed(unittest.TestCase):
    """A source that can see more than one schema says so.

    Two different things went wrong here and both are invisible to a caller that
    only reads `tables`: MySQL and Oracle were pinned to one schema by the query
    itself, and on PostgreSQL a schema whose tables fell past `limit` vanished
    from the reply entirely, because `schemas` was computed from the trimmed
    rows. The panel draws its structure tree from the reply, so a schema it
    cannot see is a schema the user cannot browse.
    """

    def test_postgres_lists_tables_from_every_schema_the_catalog_returns(self):
        cursor = RecordingCursor(
            {
                "information_schema.tables": [
                    ("public", "orders", "BASE TABLE"),
                    ("sales", "quotes", "BASE TABLE"),
                    ("audit", "events", "VIEW"),
                ]
            }
        )
        result = engines.list_tables(profile("postgres"), FakeConnection(cursor), None)
        self.assertEqual(
            [(table["schema"], table["name"]) for table in result["tables"]],
            [("public", "orders"), ("sales", "quotes"), ("audit", "events")],
        )
        self.assertEqual(result["schemas"], ["audit", "public", "sales"])
        self.assertFalse(result["truncated"])

    def test_a_schema_past_the_limit_still_names_itself(self):
        # The bug: 500 tables fit, the 501st schema does not, and the caller is
        # never told that schema exists. `truncated` flags the table list; the
        # schema list has to survive it, or the panel cannot offer a filter.
        rows = [("public", f"t{index}", "BASE TABLE") for index in range(3)]
        rows.append(("late", "only_one", "BASE TABLE"))
        cursor = RecordingCursor({"information_schema.tables": rows})
        result = engines.list_tables(profile("postgres"), FakeConnection(cursor), None, limit=3)
        self.assertEqual(len(result["tables"]), 3)
        self.assertTrue(result["truncated"])
        self.assertIn("late", result["schemas"])

    def test_mysql_no_longer_pins_itself_to_one_database(self):
        cursor = RecordingCursor(
            {
                "information_schema.tables": [
                    ("shop", "orders", "BASE TABLE"),
                    ("reporting", "daily", "BASE TABLE"),
                ]
            }
        )
        result = engines.list_tables(profile("mysql"), FakeConnection(cursor), None)
        self.assertEqual(result["schemas"], ["reporting", "shop"])
        # An unpinned listing must not bind the current database either: that
        # bind is what silently reduced the answer to one schema.
        self.assertNotIn("database()", cursor.executed[0])
        self.assertEqual(cursor.binds, [[]])

    def test_mysql_still_honours_an_explicit_schema(self):
        cursor = RecordingCursor({"information_schema.tables": [("shop", "orders", "BASE TABLE")]})
        result = engines.list_tables(profile("mysql"), FakeConnection(cursor), "shop")
        self.assertEqual(result["schemas"], ["shop"])
        self.assertIn("table_schema = %s", cursor.executed[0])
        self.assertEqual(cursor.binds, [["shop"]])

    def test_oracle_asks_for_every_owner_it_may_read(self):
        cursor = RecordingCursor(
            {
                "all_tables": [
                    ("APP", "ORDERS", "TABLE"),
                    ("REPORTING", "DAILY", "TABLE"),
                ]
            }
        )
        result = engines.list_tables(profile("oracle"), FakeConnection(cursor), None)
        self.assertEqual(result["schemas"], ["APP", "REPORTING"])
        self.assertIn("oracle_maintained", cursor.executed[0])
        self.assertNotIn("o.owner = :1", cursor.executed[0])

    def test_an_explicit_owner_still_narrows_oracle(self):
        cursor = RecordingCursor({"all_tables": [("APP", "ORDERS", "TABLE")]})
        engines.list_tables(profile("oracle"), FakeConnection(cursor), "app")
        self.assertIn("o.owner = :1", cursor.executed[0])


class EngineOwnSchemasAreListedToo(unittest.TestCase):
    """The catalogue is reported whole, engine bookkeeping included.

    An earlier version hid the engine's own schemas (`pg_catalog`, `dbe_perf`,
    `mysql`, …) behind a `system` switch, so that a few hundred catalogue rows
    would not bury the user's five. It was removed: PostgreSQL has no "is this
    mine" flag, so hiding needed a name list — and that list disagreed with the
    exclusions written into the SQL, which made `pg_catalog` unreachable even by
    passing `schema=pg_catalog`. Listing everything has no such failure mode.
    """

    def test_postgres_lists_its_own_catalogue_alongside_the_user_schema(self):
        cursor = RecordingCursor(
            {
                "information_schema.tables": [
                    ("pg_catalog", "pg_class", "BASE TABLE"),
                    ("information_schema", "tables", "VIEW"),
                    ("public", "orders", "BASE TABLE"),
                ]
            }
        )
        result = engines.list_tables(profile("postgres"), FakeConnection(cursor), None)
        self.assertEqual(
            [(t["schema"], t["name"]) for t in result["tables"]],
            [
                ("pg_catalog", "pg_class"),
                ("information_schema", "tables"),
                ("public", "orders"),
            ],
        )
        self.assertEqual(result["schemas"], ["information_schema", "pg_catalog", "public"])
        self.assertEqual(result["total"], 3)

    def test_the_sql_no_longer_names_schemas_to_skip(self):
        # The exclusion lived in the WHERE clause, which is why it could not be
        # undone from Python. Nothing in the statement may filter on a schema.
        cursor = RecordingCursor({"information_schema.tables": []})
        engines.list_tables(profile("postgres"), FakeConnection(cursor), None)
        statement = cursor.executed[0]
        self.assertIn("information_schema.tables", statement)
        self.assertNotIn("pg_catalog", statement)
        self.assertNotIn("not in", statement.lower())

    def test_pinning_pg_catalog_returns_its_tables(self):
        # This is the case that used to return zero rows: the statement said
        # `not in ('pg_catalog', …) and table_schema = 'pg_catalog'`.
        cursor = RecordingCursor({"information_schema.tables": [("pg_catalog", "pg_class", "BASE TABLE")]})
        result = engines.list_tables(profile("postgres"), FakeConnection(cursor), "pg_catalog")
        self.assertEqual(len(result["tables"]), 1)
        self.assertEqual(result["tables"][0]["schema"], "pg_catalog")
        self.assertIn("table_schema = %s", cursor.executed[0])

    def test_gauss_lists_dbe_perf_and_db4ai_like_any_other_schema(self):
        cursor = RecordingCursor(
            {
                "information_schema.tables": [
                    ("dbe_perf", "pg_stat_activity", "VIEW"),
                    ("db4ai", "snapshot", "BASE TABLE"),
                    ("public", "orders", "BASE TABLE"),
                ]
            }
        )
        result = engines.list_tables(profile("gauss"), FakeConnection(cursor), None)
        self.assertEqual([t["schema"] for t in result["tables"]], ["dbe_perf", "db4ai", "public"])
        self.assertEqual(result["schemas"], ["db4ai", "dbe_perf", "public"])

    def test_mysql_lists_its_four_catalogue_databases(self):
        cursor = RecordingCursor(
            {
                "information_schema.tables": [
                    ("mysql", "user", "BASE TABLE"),
                    ("performance_schema", "threads", "BASE TABLE"),
                    ("shop", "orders", "BASE TABLE"),
                    ("sys", "metrics", "BASE TABLE"),
                ]
            }
        )
        result = engines.list_tables(profile("mysql"), FakeConnection(cursor), None)
        self.assertEqual(
            [t["schema"] for t in result["tables"]],
            ["mysql", "performance_schema", "shop", "sys"],
        )
        self.assertNotIn("not in", cursor.executed[0].lower())

    def test_a_schema_past_the_limit_is_still_named(self):
        # The reason `schemas` is built before the cap: 500 rows of one schema
        # must not erase the existence of the others.
        rows = [("bulk", f"t{index:04d}", "BASE TABLE") for index in range(9)]
        rows.append(("small", "only_one", "BASE TABLE"))
        cursor = RecordingCursor({"information_schema.tables": rows})
        result = engines.list_tables(profile("postgres"), FakeConnection(cursor), None, limit=3)
        self.assertEqual(len(result["tables"]), 3)
        self.assertTrue(result["truncated"])
        self.assertEqual(result["total"], 10)
        self.assertEqual(result["schemas"], ["bulk", "small"])


class RelationTruncation(unittest.TestCase):
    """`limit` trims the reply, and `truncated` says it did.

    Verified against a live PostgreSQL first; this keeps it from regressing now
    that the row count is the only signal a caller gets.
    """

    def _rows(self, count: int):
        return [("public", f"t{index}", "fk", "public", "parent", "id", f"fk_{index}") for index in range(count)]

    def test_a_schema_under_the_limit_is_not_truncated(self):
        cursor = RoutingCursor({"FOREIGN KEY": self._rows(2)})
        result = engines.list_relations(profile("postgres"), FakeConnection(cursor), None)
        self.assertEqual(result["total"], 2)
        self.assertEqual(len(result["relations"]), 2)
        self.assertFalse(result["truncated"])

    def test_a_schema_over_the_limit_reports_how_many_it_held(self):
        cursor = RoutingCursor({"FOREIGN KEY": self._rows(5)})
        result = engines.list_relations(profile("postgres"), FakeConnection(cursor), None, limit=2)
        self.assertEqual(len(result["relations"]), 2)
        self.assertEqual(result["total"], 5, "the caller needs the real size, not the trimmed one")
        self.assertTrue(result["truncated"])

    def test_sqlite_truncates_the_same_way(self):
        cursor = RoutingCursor(
            {
                "sqlite_master": [("a",), ("b",), ("c",)],
                'PRAGMA foreign_key_list("a")': [(0, 0, "parent", "pid", "id", "NO ACTION", "NO ACTION", "NONE")],
                'PRAGMA foreign_key_list("b")': [(0, 0, "parent", "pid", "id", "NO ACTION", "NO ACTION", "NONE")],
                'PRAGMA foreign_key_list("c")': [(0, 0, "parent", "pid", "id", "NO ACTION", "NO ACTION", "NONE")],
            }
        )
        result = engines.list_relations(profile("sqlite"), FakeConnection(cursor), None, limit=1)
        self.assertEqual(len(result["relations"]), 1)
        self.assertEqual(result["total"], 3)
        self.assertTrue(result["truncated"])


class MissingDriverIsInfraError(unittest.TestCase):
    """`infra_error` means "the installation is broken", and only that.

    It survives in exactly three places — the driver imports. Everything else,
    including a driver that rejects the statement, is a `db_error`. A `None` in
    `sys.modules` makes the import raise the same ImportError a broken venv does.
    """

    def _blocked(self, name: str):
        previous = sys.modules.get(name)
        sys.modules[name] = None
        self.addCleanup(lambda: sys.modules.pop(name, None) if previous is None else sys.modules.__setitem__(name, previous))

    def test_a_missing_postgres_driver_is_an_infra_error(self):
        self._blocked("psycopg")
        with self.assertRaises(engines.DbError) as caught:
            engines._connect_postgres(profile("postgres"), {"host": "localhost"}, None)
        self.assertEqual(caught.exception.code, "infra_error")
        self.assertIn("psycopg", caught.exception.message)
        self.assertIn("setup again", caught.exception.hint)

    def test_a_missing_mysql_driver_is_an_infra_error(self):
        self._blocked("pymysql")
        with self.assertRaises(engines.DbError) as caught:
            engines._connect_mysql(profile("mysql"), {"host": "localhost"}, None)
        self.assertEqual(caught.exception.code, "infra_error")
        self.assertIn("PyMySQL", caught.exception.message)

    def test_a_missing_oracle_driver_is_an_infra_error(self):
        self._blocked("oracledb")
        with self.assertRaises(engines.DbError) as caught:
            engines._connect_oracle(profile("oracle"), {"host": "localhost", "serviceName": "FREE"}, None)
        self.assertEqual(caught.exception.code, "infra_error")
        self.assertIn("oracledb", caught.exception.message)


class ConnectAndStatementTimeouts(unittest.TestCase):
    """A hung connection and a hung statement must both be bounded natively.

    These check the *wiring* of the driver parameters, not the drivers themselves:
    `connect()` must hand each socket engine the configured deadline in its own
    unit, and `set_statement_timeout()` must lower the per-call limit through the
    mechanism each engine actually honours.
    """

    def setUp(self):
        # An abandoned attempt records itself in the runtime directory. Without
        # this every test in the class would write into the real one, and the
        # counts would be whatever the machine had accumulated.
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.saved_runtime = os.environ.get("DB_MCP_RUNTIME")
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name
        self.addCleanup(self._restore_runtime)
        # The cooldown is module state: a test that times a source out would
        # otherwise make the next test see the same source as still unreachable.
        engines.forget_connect_cooldown()
        self.addCleanup(engines.forget_connect_cooldown)

    def _restore_runtime(self):
        if self.saved_runtime is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved_runtime

    def _drained(self, datasources, timeout: float = 10.0) -> bool:
        """Wait until no abandoned attempt is recorded for these sources.

        The threads are daemons and are only *told* to finish: they release their
        connection and clear their entry shortly after the event is set. Leaving
        the test before that happens makes the temporary runtime directory be
        removed under an open lock file, which Windows reports as an error.
        """
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if not any(store.connect_attempts_for(name) for name in datasources):
                return True
            time.sleep(0.05)
        return False

    def test_the_connect_deadline_is_whole_seconds_and_never_zero(self):
        self.assertEqual(engines._connect_timeout_seconds(2500), 3)
        self.assertEqual(engines._connect_timeout_seconds(1000), 1)
        self.assertEqual(engines._connect_timeout_seconds(1), 1, "0 would mean 'forever' to a driver")
        self.assertEqual(engines._connect_timeout_seconds("soon"), 10)

    def test_each_socket_driver_receives_the_connect_deadline(self):
        calls = []

        def fake_connect_postgres(prof, config, password, seconds):
            calls.append(("postgres", seconds))
            return object(), lambda: None

        def fake_connect_gauss(prof, config, password, seconds):
            calls.append(("gauss", seconds))
            return object(), lambda: None

        def fake_connect_mysql(prof, config, password, seconds):
            calls.append(("mysql", seconds))
            return object(), lambda: None

        def fake_connect_oracle(prof, config, password, seconds):
            calls.append(("oracle", seconds))
            return object(), lambda: None

        saved = (engines._connect_postgres, engines._connect_gauss, engines._connect_mysql, engines._connect_oracle)
        engines._connect_postgres, engines._connect_gauss = fake_connect_postgres, fake_connect_gauss
        engines._connect_mysql, engines._connect_oracle = fake_connect_mysql, fake_connect_oracle
        try:
            for kind in ("postgres", "gauss", "mysql", "oracle"):
                engines.connect(profile(kind), None, timeout_ms=2500)
        finally:
            engines._connect_postgres, engines._connect_gauss, engines._connect_mysql, engines._connect_oracle = saved
        self.assertEqual(calls, [(kind, 3) for kind in ("postgres", "gauss", "mysql", "oracle")])

    def test_a_per_call_statement_limit_reaches_each_engine(self):
        class ContextCursor(FakeCursor):
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        cursor = ContextCursor()
        connection = FakeConnection(cursor)
        engines.set_statement_timeout(profile("postgres"), connection, 1234)
        self.assertIn("SET statement_timeout = 1234", cursor.executed[0])
        cursor.executed.clear()
        engines.set_statement_timeout(profile("mysql"), connection, 900)
        self.assertIn("max_execution_time = 900", cursor.executed[0])

    def test_the_gauss_cursor_can_be_used_as_a_context_manager(self):
        """The `with` in `set_statement_timeout` has to work on the real cursor.

        The test above hands the engine a fake cursor that implements `__enter__`,
        so it proves the *statement* but not that our own cursor can carry it.
        `_GaussCursor` did not implement the protocol, every caller wrapped the
        write in `except Exception: pass`, and the setting was therefore silently
        skipped: measured on a real openGauss source, `SHOW statement_timeout`
        still answered `30s` after the code asked for 700 ms.
        """

        def raw():
            executed = []

            class Raw:
                def prepare(self, sql):
                    def statement(*params):
                        executed.append(sql)
                        return []

                    return statement

                def execute(self, sql):
                    executed.append(sql)

                def close(self):
                    pass

            return engines._GaussConnection(Raw()), executed

        connection, executed = raw()
        with connection.cursor() as cursor:
            self.assertIsInstance(cursor, engines._GaussCursor)
            cursor.execute("SHOW statement_timeout")
        self.assertEqual(cursor._rows, [], "leaving the block closes the cursor")

        connection, executed = raw()
        engines.set_statement_timeout(profile("gauss"), connection, 700)
        self.assertIn("SET statement_timeout = 700", executed)

    def test_sqlite_arms_a_progress_handler_with_a_deadline(self):
        connection = FakeSqliteConnection(FakeCursor())
        engines.set_statement_timeout(profile("sqlite"), connection, 400)
        self.assertEqual(len(connection.handlers), 1)
        handler, steps = connection.handlers[0]
        self.assertEqual(steps, 10_000)
        self.assertEqual(handler(), 0, "a fresh deadline is not expired")

    def test_a_per_call_slice_survives_execute_sql_re_arming(self):
        # Measured: `set_statement_timeout(conn, 50)` followed by
        # `execute_sql` ran for the module's 30s, because `execute_sql` called
        # `_arm_sqlite_timeout`, which rebuilt the deadline from
        # `STATEMENT_TIMEOUT_MS` and threw the caller's slice away.
        engines.STATEMENT_TIMEOUT_MS = 30_000
        connection = FakeSqliteConnection(FakeCursor(description=[("n",)], rows=[(1,)]))
        engines.set_statement_timeout(profile("sqlite"), connection, 50)
        armed = engines._arm_sqlite_timeout(connection)
        self.assertEqual(armed, 50, "the slice, not the module default")
        # The fresh 50 ms deadline must not yet have expired on a fast runner.
        handler, _steps = connection.handlers[-1]
        self.assertEqual(handler(), 0)

    def test_a_timeout_names_the_slice_that_fired(self):
        cursor = FakeCursor()
        cursor.fail_with = RuntimeError("interrupted")
        connection = FakeSqliteConnection(cursor)
        engines.STATEMENT_TIMEOUT_MS = 30_000
        with self.assertRaises(engines.DbError) as caught:
            engines.execute_sql(profile("sqlite"), connection, "select 1", 200)
        self.assertEqual(caught.exception.code, "timeout")
        self.assertIn("30s", caught.exception.message)

    def test_a_sqlite_slice_is_not_left_armed_for_the_next_table(self):
        # Measured: a refresh reuses one connection for every table, and a
        # per-call deadline used to outlive its call — so the table after the
        # slow one was interrupted at 0 ms with the previous table's limit in
        # the message.
        #
        # PRAGMA table_info answers (cid, name, type, notnull, default, pk).
        cursor = FakeCursor(
            description=[("cid",), ("name",), ("type",), ("notnull",), ("default",), ("pk",)],
            rows=[(0, "id", "INTEGER", 0, None, 1)],
        )
        connection = FakeSqliteConnection(cursor)
        engines.describe_table(profile("sqlite"), connection, "t", None, timeout_ms=40)
        self.assertNotIn(id(connection), engines._SQLITE_DEADLINES)
        self.assertIsNone(connection.handlers[-1][0], "the handler is taken off again")

    def test_a_recycled_address_does_not_inherit_an_old_slice(self):
        # Measured on CI: `test_a_timeout_names_the_slice_that_fired` reported
        # `the statement ran longer than 0.4s` even though it asked for 30s. A
        # previous test armed a 400ms slice and never consumed it; CPython then
        # handed the same `id()` to a brand-new connection, which read the old
        # entry as its own. The registry must check the object, not just the key.
        #
        # Stand a stale entry for a *different* object at the connection's key —
        # the exact state `id()`-reuse produces — without depending on the
        # allocator's luck. The identity guard must refuse to inherit it.
        cursor = FakeCursor()
        cursor.fail_with = RuntimeError("interrupted")
        connection = FakeSqliteConnection(cursor)
        stranger = FakeSqliteConnection(FakeCursor())
        engines.STATEMENT_TIMEOUT_MS = 30_000
        with engines._SQLITE_DEADLINE_LOCK:
            engines._SQLITE_DEADLINES[id(connection)] = (stranger, time.monotonic(), 400)
        self.addCleanup(engines._SQLITE_DEADLINES.pop, id(connection), None)
        self.assertIsNone(engines._recorded_sqlite_deadline(connection))
        with self.assertRaises(engines.DbError) as caught:
            engines.execute_sql(profile("sqlite"), connection, "select 1", 200)
        self.assertIn("30s", caught.exception.message, "no inherited 400ms budget")
        self.assertNotIn("0.4s", caught.exception.message)

    def test_a_failed_schema_lookup_disarms_the_sqlite_slice(self):
        # A refresh spends a slice of its whole-run budget on each table. The
        # slice is armed before `pick_schema`; when that lookup raises, the
        # caller's `finally` used to be entered only after `pick_schema` returned
        # — leaving the slice armed on a connection the very next table reuses.
        connection = FakeSqliteConnection(FakeCursor())
        boom = RuntimeError("catalogue unavailable")

        def fail(*args, **kwargs):
            raise boom

        original = engines.pick_schema
        engines.pick_schema = fail
        self.addCleanup(setattr, engines, "pick_schema", original)
        with self.assertRaises(RuntimeError) as caught:
            engines.describe_table(profile("sqlite"), connection, "t", None, timeout_ms=40)
        self.assertIs(caught.exception, boom)
        self.assertNotIn(id(connection), engines._SQLITE_DEADLINES, "slice was released")
        self.assertIsNone(connection.handlers[-1][0], "progress handler was cleared")

    def test_oracle_gets_a_client_side_call_timeout(self):
        class OracleStub:
            call_timeout = 0

        stub = OracleStub()
        engines.set_statement_timeout(profile("oracle"), stub, 750)
        self.assertEqual(stub.call_timeout, 750)

    def test_a_driver_that_ignores_the_deadline_still_gives_up(self):
        # Measured, not assumed: with a 2 s deadline against a server that
        # accepts and never speaks, pymysql, oracledb and py_opengauss blocked
        # for ~10 s each — their own `connect_timeout` bounds only the TCP
        # handshake, not the read that follows. `_with_connect_deadline` is the
        # fix, so this test pins the behaviour rather than the driver's.
        import threading as _threading
        import time as _time

        release = _threading.Event()
        # The abandoned thread would otherwise keep sleeping for the rest of the
        # suite and be counted as unfinished by whatever test runs next, so the
        # test lets it go the moment it has proved the caller did not wait.
        self.addCleanup(release.set)

        def never_answers():
            release.wait(30)
            return object(), lambda: None

        started = _time.monotonic()
        with self.assertRaises(engines.DbError) as caught:
            engines._with_connect_deadline(never_answers, 1)
        elapsed = _time.monotonic() - started
        self.assertLess(elapsed, 3.0, "the caller must not wait out the driver's own default")
        self.assertEqual(caught.exception.code, "db_error")
        self.assertIn("did not answer within 1s", caught.exception.message)
        self.assertIn("连接超时", caught.exception.hint)

    def test_a_connect_that_raises_inside_the_deadline_keeps_its_own_error(self):
        def refuses():
            raise engines.DbError("user_error", "this Oracle datasource needs a service name or a SID")

        with self.assertRaises(engines.DbError) as caught:
            engines._with_connect_deadline(refuses, 5)
        self.assertEqual(caught.exception.code, "user_error")
        self.assertIn("service name", caught.exception.message)

    def test_a_failed_connection_says_how_long_it_waited_and_where_to_change_it(self):
        # Both words matter: the user sees the Chinese hint in the panel, and the
        # log reader sees the setting name that actually exists.
        hint = engines._connect_timeout_hint(3)
        self.assertIn("连接超时（3 秒）", hint)
        self.assertIn("设置", hint)
        self.assertIn("catalog.connectTimeoutMs", hint)
        self.assertIn("3s", hint)

    def test_a_refused_connection_does_not_blame_the_timeout_setting(self):
        # A refused port, a reset or a wrong password used to carry the timeout
        # hint too, so the panel advised raising connectTimeoutMs — advice that
        # cannot fix any of them. Only a real timeout names that setting.
        refused = engines._connect_failure_hint(
            "connection to server at \"127.0.0.1\", port 5432 failed: Connection refused", 10
        )
        self.assertNotIn("catalog.connectTimeoutMs", refused)
        self.assertIn("refused", refused)
        reset = engines._connect_failure_hint("server closed the connection unexpectedly", 10)
        self.assertNotIn("catalog.connectTimeoutMs", reset)
        real = engines._connect_failure_hint("connection timed out after 10000 ms", 10)
        self.assertIn("catalog.connectTimeoutMs", real)

    def test_a_statement_limit_touches_only_the_connection_it_was_given(self):
        # `set_statement_timeout` changes session state, so it must never leak
        # into a second connection (no pool here — every call opens its own).
        # If that ever changes, the per-call value would linger on a connection
        # some other tool reuses, which is exactly what this test rules out.
        class ContextCursor(FakeCursor):
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        first_cursor = ContextCursor()
        second_cursor = ContextCursor()
        first = FakeConnection(first_cursor)
        second = FakeConnection(second_cursor)
        module_default = engines.STATEMENT_TIMEOUT_MS
        engines.set_statement_timeout(profile("postgres"), first, 1234)
        self.assertIn("SET statement_timeout = 1234", first_cursor.executed[0])
        self.assertEqual(second_cursor.executed, [], "a second connection's session is untouched")
        self.assertEqual(engines.STATEMENT_TIMEOUT_MS, module_default, "the module default is not rewritten")

        first_sqlite = FakeSqliteConnection(FakeCursor())
        second_sqlite = FakeSqliteConnection(FakeCursor())
        engines.set_statement_timeout(profile("sqlite"), first_sqlite, 400)
        self.assertEqual(len(first_sqlite.handlers), 1)
        self.assertEqual(second_sqlite.handlers, [], "the other SQLite connection has no handler")

    def test_a_connection_that_arrives_after_the_deadline_is_closed(self):
        # The witness is the server, not the caller: an attempt the caller gave up
        # on may still complete its handshake later, and a connection nobody can
        # use must not stay open. A real socket is opened AFTER the deadline (the
        # fake driver sleeps first), so the only thing that can close it is the
        # abandoned thread itself.
        import socket as _socket
        import threading as _threading
        import time as _time

        listener = _socket.socket(_socket.AF_INET, _socket.SOCK_STREAM)
        listener.setsockopt(_socket.SOL_SOCKET, _socket.SO_REUSEADDR, 1)
        listener.bind(("127.0.0.1", 0))
        listener.listen(4)
        address = listener.getsockname()
        state = {"open": 0, "closed": 0}
        state_lock = _threading.Lock()
        stop = _threading.Event()

        def watch(conn):
            try:
                conn.settimeout(10)
                while conn.recv(64):
                    pass
            except OSError:
                pass
            finally:
                conn.close()
                with state_lock:
                    state["open"] -= 1
                    state["closed"] += 1

        def serve():
            while not stop.is_set():
                try:
                    conn, _ = listener.accept()
                except OSError:
                    return
                with state_lock:
                    state["open"] += 1
                _threading.Thread(target=watch, args=(conn,), daemon=True).start()

        server = _threading.Thread(target=serve, daemon=True)
        server.start()

        def late_handshake():
            _time.sleep(2.5)
            opened = _socket.create_connection(address, timeout=5)
            return opened, opened.close

        try:
            started = _time.monotonic()
            with self.assertRaises(engines.DbError):
                engines._with_connect_deadline(late_handshake, 1)
            self.assertLess(_time.monotonic() - started, 3.0)
            deadline = _time.monotonic() + 8
            while _time.monotonic() < deadline:
                with state_lock:
                    if state["closed"] == 1 and state["open"] == 0:
                        break
                _time.sleep(0.05)
            with state_lock:
                self.assertEqual(state["closed"], 1, "the late connection did reach the server")
                self.assertEqual(state["open"], 0, "and was closed by the thread that obtained it")
        finally:
            stop.set()
            listener.close()

    def test_abandoned_attempts_are_capped_per_datasource(self):
        # One abandoned thread is the price of a hard deadline; an unbounded pile
        # of them is a socket leak. The cap turns the refused attempt into an
        # immediate, explainable failure instead of another silent thread — and it
        # is counted per datasource, so the interesting half of this test is that
        # a second source still connects while the first one is at its limit.
        import threading as _threading

        hold = _threading.Event()
        self.addCleanup(hold.set)
        saved_limit = engines.ABANDONED_CONNECT_LIMIT
        engines.ABANDONED_CONNECT_LIMIT = 2
        # The cap is what this test is about. A timeout also opens the cooldown
        # window, and that window would answer the second attempt before the cap
        # was ever consulted, so it is switched off here.
        saved_limits = store.catalog_limits
        store.catalog_limits = lambda: {**saved_limits(), "connectCooldownMs": 0}
        self.addCleanup(lambda: setattr(store, "catalog_limits", saved_limits))
        started: list[str] = []

        def stuck(name):
            # Counted inside the closure, not in the factory: the factory is called
            # to build the argument of every attempt, including the one that is
            # refused before a thread exists.
            def open_connection():
                started.append(name)
                hold.wait(20)
                return object(), lambda: None

            return open_connection

        try:
            for _ in range(2):
                with self.assertRaises(engines.DbError):
                    engines._with_connect_deadline(stuck("cap-a"), 1, "cap-a")
            self.assertEqual(store.connect_attempts_for("cap-a"), 2)

            with self.assertRaises(engines.DbError) as caught:
                engines._with_connect_deadline(stuck("cap-a"), 1, "cap-a")
            self.assertIn("对 cap-a 有 2 个连接尝试仍未结束", caught.exception.message)
            self.assertIn("上限 2", caught.exception.message)
            self.assertIn("重启", caught.exception.hint)
            self.assertEqual(store.connect_attempts_for("cap-a"), 2, "a refused attempt is not a thread")

            # The whole point of counting per source: "cap-a" is used up, and a
            # connection to a different source is still attempted normally.
            with self.assertRaises(engines.DbError):
                engines._with_connect_deadline(stuck("cap-b"), 1, "cap-b")
            self.assertEqual(store.connect_attempts_for("cap-b"), 1, "cap-b was attempted, not refused")
            self.assertEqual(len(started), 3, "one thread per attempt, none for the refusal")

            # Let them go: each closes what it obtains and clears its own entry.
            hold.set()
            self.assertEqual(self._drained(("cap-a", "cap-b")), True)
        finally:
            hold.set()
            engines.ABANDONED_CONNECT_LIMIT = saved_limit
            # The temp directory is removed by a cleanup, and a thread that is
            # still finishing would have the lock file open while that happens.
            self._drained(("cap-a", "cap-b"))

    def test_a_source_that_just_timed_out_fails_fast_instead_of_waiting_again(self):
        # The panel's retry, a scene walk over several tables, a burst of tool
        # calls: each would otherwise open a fresh thread and wait out the whole
        # deadline for an answer we already know.
        import threading as _threading

        hold = _threading.Event()
        self.addCleanup(hold.set)
        started: list[str] = []

        def never_answers():
            started.append("first")
            hold.wait(20)
            return object(), lambda: None

        with self.assertRaises(engines.DbError):
            engines._with_connect_deadline(never_answers, 1, "cool-a")
        self.assertEqual(len(started), 1)

        before = time.monotonic()
        with self.assertRaises(engines.DbError) as caught:
            engines._with_connect_deadline(never_answers, 1, "cool-a")
        elapsed = time.monotonic() - before
        self.assertLess(elapsed, 0.5, "the second attempt must not wait out the deadline")
        self.assertEqual(len(started), 1, "and must not start another thread")
        self.assertIn("秒后可重试", caught.exception.message)
        self.assertIn("did not answer within 1s", caught.exception.message)
        # The window is per datasource: another source is unaffected.
        with self.assertRaises(engines.DbError):
            engines._with_connect_deadline(never_answers, 1, "cool-b")
        self.assertEqual(len(started), 2, "cool-b was really attempted")

        engines.forget_connect_cooldown("cool-a")
        with self.assertRaises(engines.DbError):
            engines._with_connect_deadline(never_answers, 1, "cool-a")
        self.assertEqual(len(started), 3, "once the window is over it is attempted again")
        # Three abandoned threads are still holding the event: let them go and let
        # them finish before the runtime directory is removed under them.
        hold.set()
        self.assertTrue(self._drained(("cool-a", "cool-b")))

    def test_the_cooldown_ends_by_itself_when_the_window_passes(self):
        # The window is expressed in time, not in "until someone clears it": the
        # panel's save button must not be the only way back to a real attempt.
        saved = store.catalog_limits
        # The spread comes first: `saved()` already carries the shipped value, so
        # writing it last would overwrite the one millisecond this test needs.
        store.catalog_limits = lambda: {**saved(), "connectCooldownMs": 1}
        self.addCleanup(lambda: setattr(store, "catalog_limits", saved))
        try:
            engines._start_cooldown("window", "the connection did not answer within 1s", "hint")
            self.assertIsNotNone(engines._cooling_down("window"))
            time.sleep(0.05)
            self.assertIsNone(engines._cooling_down("window"), "the window is over, no clearing needed")
        finally:
            engines.forget_connect_cooldown()

    def test_a_connect_after_the_window_really_happens_and_leaves_no_pause(self):
        # The end state the user asked for: the pause is temporary. Once it lapses
        # the source is attempted for real again, and the successful attempt leaves
        # no window behind it.
        saved = store.catalog_limits
        store.catalog_limits = lambda: {**saved(), "connectCooldownMs": 1}
        self.addCleanup(lambda: setattr(store, "catalog_limits", saved))
        saved_connect = engines._connect_mysql
        opened: list[str] = []

        def fake_connect_mysql(prof, config, password, seconds):
            opened.append(prof["id"])
            return object(), lambda: None

        engines._connect_mysql = fake_connect_mysql
        try:
            engines._start_cooldown("mysql-test", "the connection did not answer within 1s", "hint")
            self.assertIsNotNone(engines._cooling_down("mysql-test"))
            time.sleep(0.05)
            result = engines.connect(profile("mysql"), None, timeout_ms=1000)
            self.assertIsNotNone(result, "the connect went through, it did not fail fast")
            self.assertEqual(opened, ["mysql-test"], "the driver was really asked this time")
            self.assertIsNone(engines._cooling_down("mysql-test"), "no pause is left after it answered")
        finally:
            engines._connect_mysql = saved_connect
            engines.forget_connect_cooldown()

    def test_an_automatic_connect_is_refused_by_the_window_before_any_driver(self):
        # The window exists for the automatic path: a scene walk or a burst of tool
        # calls must not each wait out the deadline for an answer already known.
        prof = profile("mysql")
        prof["id"] = "auto-a"
        engines._start_cooldown("auto-a", "the connection did not answer within 1s", "hint")
        saved = engines._connect_mysql
        opened: list[str] = []

        def fake_connect_mysql(prof, config, password, seconds):
            opened.append(prof["id"])
            return object(), lambda: None

        engines._connect_mysql = fake_connect_mysql
        try:
            with self.assertRaises(engines.DbError) as caught:
                engines.connect(prof, None, timeout_ms=1000)
            self.assertIn("秒后可重试", caught.exception.message)
            self.assertEqual(opened, [], "a refused attempt must not reach the driver")
        finally:
            engines._connect_mysql = saved
            engines.forget_connect_cooldown()

    def test_a_manual_probe_clears_the_window_and_really_connects(self):
        # "Test connection" is a person asking now. Answering it from a window an
        # earlier automatic attempt left behind would report a failure that the
        # user cannot tell apart from a real one — and pressing it again is exactly
        # how someone retries after fixing the network.
        prof = profile("mysql")
        prof["id"] = "manual-a"
        engines._start_cooldown("manual-a", "the connection did not answer within 1s", "hint")
        self.assertIsNotNone(engines._cooling_down("manual-a"))
        saved = (engines._probe_identity, engines._fetch, engines._connect_mysql)
        opened: list[str] = []
        engines._probe_identity = lambda kind, connection, profile: {"server": "fake"}
        engines._fetch = lambda kind, connection, sql: []

        def fake_connect_mysql(prof, config, password, seconds):
            opened.append(prof["id"])
            return object(), lambda: None

        engines._connect_mysql = fake_connect_mysql
        try:
            result = engines.probe(prof, None, manual=True)
            self.assertTrue(result["ok"], result)
            self.assertEqual(opened, ["manual-a"], "the manual test opened a connection")
            self.assertIsNone(engines._cooling_down("manual-a"), "and the window is gone")
        finally:
            engines._probe_identity, engines._fetch, engines._connect_mysql = saved
            engines.forget_connect_cooldown()

    def test_a_probe_without_the_manual_flag_still_obeys_the_window(self):
        # The agent calls the same tool; only the panel's explicit press bypasses.
        prof = profile("mysql")
        prof["id"] = "manual-b"
        engines._start_cooldown("manual-b", "the connection did not answer within 1s", "hint")
        saved = engines._connect_mysql
        opened: list[str] = []

        def fake_connect_mysql(prof, config, password, seconds):
            opened.append(prof["id"])
            return object(), lambda: None

        engines._connect_mysql = fake_connect_mysql
        try:
            with self.assertRaises(engines.DbError) as caught:
                engines.probe(prof, None)
            self.assertIn("秒后可重试", caught.exception.message)
            self.assertEqual(opened, [], "nothing was opened for the agent's call")
            self.assertIsNotNone(engines._cooling_down("manual-b"), "and the window stays put")
        finally:
            engines._connect_mysql = saved
            engines.forget_connect_cooldown()



class DamengSupport(unittest.TestCase):
    """Dameng (DM8) reuses Oracle's dictionary shapes without ORACLE_MAINTAINED.

    Every case here runs against the stub connection only; the real driver is
    never imported unless a test installs a fake into `sys.modules`.
    """

    def test_connect_uses_dmpython_and_never_passes_the_session_deadline(self):
        import types

        captured = {}

        class FakeDmPython(types.ModuleType):
            pass

        module = FakeDmPython("dmPython")

        def connect(**kwargs):
            captured.update(kwargs)
            connection = FakeConnection(RecordingCursor({}))
            connection.close = lambda: None
            return connection

        module.connect = connect
        saved = sys.modules.get("dmPython", "absent")
        sys.modules["dmPython"] = module
        try:
            connection, close = engines._connect_dameng(
                profile("dameng"),
                {"host": "h", "port": 5236, "user": "GDJCJKPT"},
                "pw",
            )
            close()
        finally:
            if saved == "absent":
                sys.modules.pop("dmPython", None)
            else:
                sys.modules["dmPython"] = saved
        self.assertEqual(captured["server"], "h")
        self.assertEqual(captured["port"], 5236)
        self.assertEqual(captured["user"], "GDJCJKPT")
        self.assertEqual(captured["password"], "pw")
        self.assertFalse(captured["autoCommit"])
        self.assertNotIn("connection_timeout", captured)

    def test_a_missing_driver_is_an_infrastructure_error(self):
        saved = sys.modules.get("dmPython", "absent")
        sys.modules["dmPython"] = None  # makes `import dmPython` raise ImportError
        try:
            with self.assertRaises(engines.DbError) as caught:
                engines._connect_dameng(profile("dameng"), {"host": "h"}, "pw")
        finally:
            if saved == "absent":
                sys.modules.pop("dmPython", None)
            else:
                sys.modules["dmPython"] = saved
        self.assertEqual(caught.exception.code, "infra_error")
        self.assertIn("dmPython", caught.exception.message)

    def test_probe_reads_damengs_version_and_identity_views(self):
        cursor = RecordingCursor(
            {
                "v$version": [("DM Database Server 64 V8",)],
                "sys_context": [("DAMENG", "GDJCJKPT", "GDJCJKPT")],
            }
        )
        identity = engines._probe_identity("dameng", FakeConnection(cursor), profile("dameng"))
        self.assertEqual(
            identity,
            {"server": "DM Database Server 64 V8", "database": "DAMENG", "user": "GDJCJKPT", "schema": "GDJCJKPT"},
        )
        version_sql = [s for s in cursor.executed if "v$version" in s][0]
        self.assertNotIn("rownum", version_sql, "Dameng's V$VERSION is read whole and filtered in Python")
        self.assertTrue(cursor.executed[-1].endswith("from dual"))
        message = engines._probe_message("dameng", identity)
        self.assertIn("select 1 from dual", message)

    def test_list_tables_filters_by_the_login_owner_without_oracle_maintained(self):
        cursor = RecordingCursor(
            {"all_tables": [("GDJCJKPT", "AA", "TABLE"), ("GDJCJKPT", "V_ORG", "VIEW")]}
        )
        result = engines.list_tables(
            {**profile("dameng"), "config": {"user": "GDJCJKPT"}}, FakeConnection(cursor), None
        )
        self.assertEqual([t["name"] for t in result["tables"]], ["AA", "V_ORG"])
        self.assertEqual(result["tables"][1]["type"], "view")
        sql = cursor.executed[0]
        self.assertIn("all_tables", sql)
        self.assertIn("all_views", sql)
        self.assertNotIn("oracle_maintained", sql)
        self.assertNotIn("all_objects", sql)
        self.assertEqual(cursor.binds[0], ["GDJCJKPT", "GDJCJKPT"])

    def test_describe_table_formats_dameng_column_types_and_primary_key(self):
        cursor = RoutingCursor(
            {
                "all_tab_columns": [
                    ("PARTY_ID", "INT", None, 10, 0, "N", None),
                    ("PARTY_NAME", "VARCHAR", 128, None, None, "Y", None),
                    ("AMOUNT", "NUMBER", None, 12, 2, "Y", None),
                ],
                "constraint_type = 'P'": [("PARTY_ID",)],
            }
        )
        result = engines.describe_table(
            {**profile("dameng"), "config": {"user": "GDJCJKPT"}},
            FakeConnection(cursor),
            "PARTY",
            "GDJCJKPT",
            ask=False,
        )
        by_name = {c["name"]: c for c in result["columns"]}
        self.assertEqual(by_name["PARTY_ID"]["type"], "INT")
        self.assertFalse(by_name["PARTY_ID"]["nullable"])
        self.assertEqual(by_name["PARTY_NAME"]["type"], "VARCHAR(128)")
        self.assertEqual(by_name["AMOUNT"]["type"], "NUMBER(12,2)")
        self.assertEqual([c["name"] for c in result["columns"] if c["primaryKey"]], ["PARTY_ID"])
        for sql in cursor.executed:
            self.assertNotIn("oracle_maintained", sql)
            self.assertNotIn("all_objects", sql)

    def test_relation_sql_for_dameng_avoids_oracle_only_catalogue_columns(self):
        sql, takes_owner = engines._relations_sql("dameng")
        self.assertTrue(takes_owner)
        self.assertIn("all_constraints", sql)
        self.assertNotIn("all_objects", sql)
        self.assertNotIn("oracle_maintained", sql)
        cursor = RecordingCursor(
            {"all_constraints": [("GDJCJKPT", "T1", "C1", "GDJCJKPT", "T2", "ID", "FK1")]}
        )
        result = engines.list_relations(
            {**profile("dameng"), "config": {"user": "GDJCJKPT"}},
            FakeConnection(cursor),
            "GDJCJKPT",
            ask=False,
        )
        self.assertEqual(result["total"], 1)
        self.assertEqual(result["relations"][0]["table"], "T1")
        self.assertEqual(result["relations"][0]["refTable"], "T2")
        self.assertEqual(cursor.binds[0], ["GDJCJKPT"])

    def test_timeout_marker_of_dmpython_is_recognised(self):
        self.assertTrue(engines._is_timeout(Exception("[CODE:-608]请求执行超时")))
        self.assertTrue(engines._is_timeout(Exception("request timed out")))

    def test_read_only_dameng_session_starts_from_a_clean_transaction(self):
        cursor = FakeCursor(rowcount=-1, description=[("n",)], rows=[(1,)])
        connection = FakeConnection(cursor)
        result = engines.execute_sql(profile("dameng", read_only=True), connection, "select 1 from dual", 10)
        self.assertEqual(result["rowCount"], 1)
        self.assertEqual(result["rows"], [[1]])
        self.assertIn("SET TRANSACTION READ ONLY", cursor.executed)
        self.assertEqual(connection.rollbacks, 2, "one rollback before the read-only switch, one after the read")
        self.assertEqual(connection.commits, 0)


if __name__ == "__main__":
    sys.exit(unittest.main(verbosity=2))
