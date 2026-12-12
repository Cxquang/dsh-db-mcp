"""Regression tests for `server/audit.py`, the HTTP child's own audit writer.

The bug this guards against: a client pointed straight at the HTTP endpoint never
touched the Host half, so its calls left no line in `logs/audit.jsonl` at all.

`audit.record` is a no-op unless `DB_MCP_AUDIT=1` and `auditLog` in `settings.json`
is not false, so most tests flip the environment and point `DB_MCP_RUNTIME` at a
temporary directory. Run it through `dev/engines.test.mjs` (`npm run test:engines`),
which picks the right interpreter.
"""

from __future__ import annotations

import importlib.util
import json
import os
import sys
import tempfile
import threading
import time
import unittest
import unittest.mock
from pathlib import Path

PACKAGE = Path(__file__).resolve().parent.parent

# Refuse a runtime directory someone actually uses, before any test runs.
# See dev/runtimedir.py for why this is a hard failure rather than a note.
import sys as _sys
_sys.path.insert(0, str(Path(__file__).resolve().parent))
import runtimedir as _runtimedir  # noqa: E402  (path first, then the helper)

_runtimedir.require_test_runtime(__file__)
# `audit.py` reaches `import store` the same way `engines.py` reaches `writes`.
sys.path.insert(0, str(PACKAGE / "server"))
SPEC = importlib.util.spec_from_file_location("db_mcp_audit", PACKAGE / "server" / "audit.py")
audit = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(audit)


class AuditTest(unittest.TestCase):
    def setUp(self):
        self.saved = {
            key: os.environ.get(key)
            for key in ("DB_MCP_AUDIT", "DB_MCP_RUNTIME", "DB_MCP_MAX_ROWS")
        }
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        os.environ["DB_MCP_RUNTIME"] = str(self.dir)
        os.environ["DB_MCP_AUDIT"] = "1"

    def tearDown(self):
        for key, value in self.saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        self.tmp.cleanup()

    def _settings(self, **payload):
        path = self.dir / "settings.json"
        path.write_text(json.dumps(payload), encoding="utf-8")

    def _lines(self):
        target = self.dir / "logs" / "audit.jsonl"
        if not target.exists():
            return []
        text = target.read_text(encoding="utf-8")
        return [json.loads(line) for line in text.splitlines() if line.strip()]

    # -- what a line looks like -------------------------------------------

    def test_a_read_records_the_tool_the_source_and_the_row_count(self):
        line = audit.entry(
            "execute_sql",
            {"datasource": "sqlite", "sql": "select 1"},
            100.0,
            {"ok": True, "columns": ["n"], "rows": [[1], [2], [3]]},
            None,
            now=100.25,
        )
        self.assertEqual(line["tool"], "mcp__db__execute_sql")
        self.assertEqual(line["datasource"], "sqlite")
        self.assertEqual(line["sql"], "select 1")
        self.assertTrue(line["ok"])
        self.assertEqual(line["ms"], 250)
        self.assertEqual(line["rows"], 3)
        self.assertRegex(line["at"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$")

    def test_a_change_records_affected_rows_and_the_table(self):
        line = audit.entry(
            "execute_sql",
            {"datasource": "pg", "sql": "update t set a = 1", "table": "t"},
            0.0,
            {"ok": True, "affectedRows": 7, "columns": [], "rows": []},
            None,
            now=0.0,
        )
        self.assertEqual(line["rows"], 7)
        self.assertEqual(line["table"], "t")

    def test_a_rowcount_beats_a_row_list(self):
        line = audit.entry("execute_sql", {}, 0.0, {"ok": True, "rowCount": 12, "rows": []}, None, now=0)
        self.assertEqual(line["rows"], 12)

    # -- a fan-out call -----------------------------------------------------
    #
    # `execute_sql_many` names `datasources` (a list), so `datasource` is None and
    # the per-source counts live one level down. The whole point of the line is
    # that this is the one call that can leave several databases changed, so it
    # has to name them and count them.

    def test_a_fan_out_line_records_the_sources_and_the_merged_count(self):
        line = audit.entry(
            "execute_sql_many",
            {"datasources": ["shard-a", "shard-b"], "sql": "select 1"},
            0.0,
            {
                "ok": True,
                "sources": [{"ok": True, "rowCount": 3}, {"ok": True, "rowCount": 5}],
                "merged": {"rowCount": 8},
            },
            None,
            now=0,
        )
        self.assertEqual(line["sources"], ["shard-a", "shard-b"])
        self.assertIsNone(line["datasource"])
        self.assertEqual(line["rows"], 8)

    def test_a_fan_out_write_sums_the_counts_when_every_source_reports_one(self):
        line = audit.entry(
            "execute_sql_many",
            {"datasources": ["shard-a", "shard-b"], "sql": "update t set a = 1"},
            0.0,
            {
                "ok": True,
                "sources": [{"ok": True, "affectedRows": 1}, {"ok": True, "affectedRows": 1}],
                "merged": None,
            },
            None,
            now=0,
        )
        self.assertEqual(line["rows"], 2)

    def test_a_fan_out_write_with_one_silent_source_has_no_count(self):
        # A partial sum pretending to be a total is worse than no number.
        line = audit.entry(
            "execute_sql_many",
            {"datasources": ["shard-a", "shard-b"], "sql": "update t set a = 1"},
            0.0,
            {
                "ok": True,
                "sources": [
                    {"ok": True, "affectedRows": 1},
                    {"ok": False, "error": {"code": "db_error", "message": "down"}},
                ],
                "merged": None,
            },
            None,
            now=0,
        )
        self.assertNotIn("rows", line)

    def test_a_call_that_names_no_sources_gains_no_sources_key(self):
        line = audit.entry("list_datasources", {}, 0.0, {"ok": True}, None, now=0)
        self.assertNotIn("sources", line)

    def test_blank_and_excess_source_names_are_dropped_and_capped(self):
        line = audit.entry(
            "execute_sql_many",
            {"datasources": [" a ", "", "   ", 7] + [f"s{index}" for index in range(30)]},
            0.0,
            {"ok": True},
            None,
            now=0,
        )
        self.assertEqual(line["sources"], ["a"] + [f"s{index}" for index in range(19)])
        self.assertEqual(len(line["sources"]), audit.MAX_CONFIRM)

    def test_result_rows_are_never_written(self):
        line = audit.entry(
            "execute_sql",
            {"sql": "select secret from t"},
            0.0,
            {"ok": True, "columns": ["secret"], "rows": [["hunter2"]]},
            None,
            now=0,
        )
        self.assertNotIn("hunter2", json.dumps(line))
        self.assertNotIn("columns", line)

    def test_binding_values_are_never_written(self):
        # A bound value is a cell's real content — the same thing the row sample
        # is — so `binds` must not travel into the log the way `sql` does.
        line = audit.entry(
            "execute_sql",
            {"sql": "select * from t_order where order_no = ?", "binds": ["SO-TOPSECRET-42"]},
            0.0,
            {"ok": True, "rowCount": 1},
            None,
            now=0,
        )
        self.assertNotIn("binds", line)
        self.assertNotIn("SO-TOPSECRET-42", json.dumps(line))

    def test_a_password_argument_is_never_written(self):
        # A tool may be handed a credential (a datasource test, an import). It
        # belongs in the OS secret store, never in a line anyone can read back.
        line = audit.entry(
            "save_datasource",
            {"datasource": "pg", "password": "hunter2", "#password": "hunter2"},
            0.0,
            {"ok": True},
            None,
            now=0,
        )
        self.assertNotIn("password", line)
        self.assertNotIn("#password", line)
        self.assertNotIn("hunter2", json.dumps(line))

    def test_an_error_message_can_still_name_a_binding_safely(self):
        # The exception text is allowed through (it is how a failure is read),
        # but it is the driver's own wording, not the arguments we passed.
        line = audit.entry(
            "execute_sql",
            {"sql": "select 1", "binds": ["hunter2"]},
            0.0,
            None,
            ValueError("bad table"),
            now=0,
        )
        self.assertEqual(line["error"], "ValueError: bad table")
        self.assertNotIn("hunter2", json.dumps(line))

    def test_a_failure_returned_as_data_keeps_the_code(self):
        line = audit.entry(
            "execute_sql",
            {"datasource": "sqlite", "sql": "drop table t"},
            0.0,
            {"ok": False, "error": {"code": "user_error", "message": "not allowed", "hint": "x"}},
            None,
            now=0,
        )
        self.assertFalse(line["ok"])
        self.assertEqual(line["code"], "user_error")
        self.assertEqual(line["error"], "not allowed")
        self.assertNotIn("rows", line)

    def test_an_exception_is_promoted_to_the_error_field(self):
        try:
            raise RuntimeError("connection lost")
        except RuntimeError as error:
            line = audit.entry("list_tables", {"datasource": "pg"}, 0.0, None, error, now=0)
        self.assertFalse(line["ok"])
        self.assertEqual(line["error"], "RuntimeError: connection lost")

    def test_an_exception_that_carries_a_code_keeps_it(self):
        # `DbError`, `StoreError` and `WriteBlocked` all carry `code`; the Host
        # lifts the same field out of a `McpError`, so the two writers agree on
        # what one call looks like.
        class Coded(Exception):
            code = "not_running"

        try:
            raise Coded("the database MCP server is not running")
        except Coded as error:
            line = audit.entry("execute_sql", {"datasource": "pg"}, 0.0, None, error, now=0)
        self.assertFalse(line["ok"])
        self.assertEqual(line["code"], "not_running")
        self.assertEqual(line["error"], "Coded: the database MCP server is not running")

    def test_an_exception_without_a_usable_code_adds_no_code_key(self):
        class Odd(Exception):
            code = 7

        try:
            raise Odd("boom")
        except Odd as error:
            line = audit.entry("execute_sql", {"datasource": "pg"}, 0.0, None, error, now=0)
        self.assertNotIn("code", line)

    def test_an_exception_with_a_blank_code_adds_no_code_key(self):
        # The Host rejects the same two shapes (`auditCode` in `src/tools.js`).
        # A blank one is the worse of the pair: it passes a truthiness test and
        # the panel then renders an empty span where the reason should be.
        class Blank(Exception):
            code = "   "

        try:
            raise Blank("boom")
        except Blank as error:
            line = audit.entry("execute_sql", {"datasource": "pg"}, 0.0, None, error, now=0)
        self.assertNotIn("code", line)

    def test_a_padded_code_is_trimmed(self):
        class Padded(Exception):
            code = " not_running "

        try:
            raise Padded("boom")
        except Padded as error:
            line = audit.entry("execute_sql", {"datasource": "pg"}, 0.0, None, error, now=0)
        self.assertEqual(line["code"], "not_running")

    def test_a_payload_code_is_normalised_like_a_raised_one(self):
        # The same rule on the other side of the `if`: a refusal travels as data,
        # and a malformed code there must not reach the file either.
        non_string = audit.entry("execute_sql", {"datasource": "pg"}, 0.0, {"ok": False, "error": {"code": {"x": 1}, "message": "nope"}}, None, now=0)
        self.assertNotIn("code", non_string)
        self.assertEqual(non_string["error"], "nope")
        blank = audit.entry("execute_sql", {"datasource": "pg"}, 0.0, {"ok": False, "error": {"code": "  ", "message": "nope"}}, None, now=0)
        self.assertNotIn("code", blank)
        padded = audit.entry("execute_sql", {"datasource": "pg"}, 0.0, {"ok": False, "error": {"code": " db_error ", "message": "nope"}}, None, now=0)
        self.assertEqual(padded["code"], "db_error")

    def test_a_long_statement_is_cut_to_its_head(self):
        line = audit.entry("execute_sql", {"sql": "x" * 5000}, 0.0, {"ok": True}, None, now=0)
        self.assertEqual(len(line["sql"]), audit.MAX_SQL)

    def test_sql_literals_are_recorded_verbatim(self):
        sql = (
            "select * from t_customer where phone = '13800138000' "
            "and id_card = '110101199001011234' and name = '张三'"
        )
        line = audit.entry("execute_sql", {"sql": sql}, 0.0, {"ok": True}, None, now=0)
        # The statement is the record: it is written as it was called, so the line
        # is enough to reconstruct the call. The file is documented as sensitive
        # for exactly this reason.
        self.assertEqual(line["sql"], sql)

    def test_a_doubled_quote_inside_a_literal_is_left_alone(self):
        sql = "select * from t where a = 'it''s'"
        line = audit.entry("execute_sql", {"sql": sql}, 0.0, {"ok": True}, None, now=0)
        self.assertEqual(line["sql"], sql)

    def test_a_bind_parameter_placeholder_is_kept(self):
        line = audit.entry(
            "execute_sql", {"sql": "select * from t where phone = ?"}, 0.0, {"ok": True}, None, now=0
        )
        self.assertEqual(line["sql"], "select * from t where phone = ?")

    def test_no_datasource_is_still_a_key(self):
        line = audit.entry("list_datasources", {}, 0.0, {"ok": True}, None, now=0)
        self.assertIsNone(line["datasource"])
        self.assertNotIn("sql", line)
        self.assertNotIn("table", line)

    # -- who called ---------------------------------------------------------

    def test_a_line_names_the_caller_when_one_is_given(self):
        line = audit.entry("execute_sql", {"sql": "select 1"}, 0.0, {"ok": True}, None, now=0, client="panel")
        self.assertEqual(line["client"], "panel")

    def test_a_line_without_a_caller_has_no_client_key(self):
        line = audit.entry("execute_sql", {}, 0.0, {"ok": True}, None, now=0)
        self.assertNotIn("client", line)

    def test_a_blank_caller_is_not_written(self):
        line = audit.entry("execute_sql", {}, 0.0, {"ok": True}, None, now=0, client="   ")
        self.assertNotIn("client", line)

    def test_the_recorded_line_carries_the_caller_through_record(self):
        audit.record("execute_sql", {"sql": "select 1"}, 0.0, {"ok": True}, None, client="panel")
        self.assertEqual(self._lines()[0]["client"], "panel")

    def test_the_host_writes_the_caller_for_the_calls_it_owns(self):
        # The stdio child does not own the log, so the Host's word is the only one.
        audit.record("list_tables", {}, 0.0, {"ok": True}, None, client="dsh-agent")
        self.assertEqual(self._lines()[0]["client"], "dsh-agent")

    def test_outside_a_request_there_is_no_client_name(self):
        # A direct call has no MCP session to ask, so the field stays absent
        # instead of inventing a name.
        self.assertIsNone(audit.client_name())

    # -- when it writes at all ---------------------------------------------

    def test_the_switch_off_means_no_line(self):
        os.environ.pop("DB_MCP_AUDIT", None)
        audit.record("list_tables", {}, 0.0, {"ok": True}, None)
        self.assertEqual(self._lines(), [])

    def test_settings_can_switch_it_off_even_when_the_env_says_yes(self):
        self._settings(auditLog=False)
        audit.record("list_tables", {}, 0.0, {"ok": True}, None)
        self.assertEqual(self._lines(), [])

    def test_settings_saying_true_keeps_writing(self):
        self._settings(auditLog=True)
        audit.record("list_tables", {}, 0.0, {"ok": True}, None)
        self.assertEqual(len(self._lines()), 1)

    def test_missing_settings_falls_back_to_writing(self):
        audit.record("list_tables", {}, 0.0, {"ok": True}, None)
        self.assertEqual(len(self._lines()), 1)

    def test_malformed_settings_falls_back_to_writing(self):
        (self.dir / "settings.json").write_text("{not json", encoding="utf-8")
        audit.record("list_tables", {}, 0.0, {"ok": True}, None)
        self.assertEqual(len(self._lines()), 1)

    # -- the file itself ----------------------------------------------------

    def test_each_call_appends_one_line(self):
        audit.record("list_tables", {}, 0.0, {"ok": True}, None)
        audit.record("describe_table", {"table": "t"}, 0.0, {"ok": True}, None)
        lines = self._lines()
        self.assertEqual([line["tool"] for line in lines], ["mcp__db__list_tables", "mcp__db__describe_table"])

    def test_the_file_is_private_to_the_user(self):
        if os.name == "nt":
            self.skipTest("POSIX permissions only")
        audit.record("list_tables", {}, 0.0, {"ok": True}, None)
        mode = (self.dir / "logs" / "audit.jsonl").stat().st_mode & 0o777
        self.assertEqual(mode, 0o600)

    def test_an_oversized_file_is_rotated(self):
        target = self.dir / "logs" / "audit.jsonl"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text("x" * (audit.AUDIT_LIMIT_BYTES + 10), encoding="utf-8")
        audit.record("list_tables", {}, 0.0, {"ok": True}, None)
        self.assertFalse(target.exists())
        self.assertTrue((self.dir / "logs" / "audit.1.jsonl").exists())

    def test_a_broken_directory_never_breaks_the_call(self):
        # A file where the directory should be: mkdir fails, and record swallows it.
        (self.dir / "logs").write_text("not a directory", encoding="utf-8")
        audit.record("list_tables", {}, 0.0, {"ok": True}, None)  # must not raise

    # -- segments and retention ---------------------------------------------

    def test_a_second_rotation_takes_the_next_number(self):
        # Numbering, not overwriting: the point of the change is that history
        # accumulates, and a fixed name would silently replace it.
        logs = self.dir / "logs"
        logs.mkdir(parents=True, exist_ok=True)
        (logs / "audit.1.jsonl").write_text("{}\n", encoding="utf-8")
        (logs / "audit.jsonl").write_text("x" * (audit.AUDIT_LIMIT_BYTES + 10), encoding="utf-8")
        audit.record("list_tables", {}, 0.0, {"ok": True}, None)
        self.assertTrue((logs / "audit.2.jsonl").exists())
        self.assertEqual((logs / "audit.1.jsonl").read_text(encoding="utf-8"), "{}\n")

    def test_lines_reads_every_segment_oldest_first(self):
        logs = self.dir / "logs"
        logs.mkdir(parents=True, exist_ok=True)
        line = '{{"tool":"list_tables","ms":{}}}\n'
        (logs / "audit.1.jsonl").write_text(line.format(1), encoding="utf-8")
        (logs / "audit.3.jsonl").write_text(line.format(3), encoding="utf-8")
        (logs / "audit.jsonl").write_text(line.format(0), encoding="utf-8")
        self.assertEqual([row["ms"] for row in audit.lines()], [1, 3, 0])

    def test_retention_of_zero_deletes_nothing(self):
        logs = self.dir / "logs"
        logs.mkdir(parents=True, exist_ok=True)
        (logs / "audit.1.jsonl").write_text("{}\n", encoding="utf-8")
        self.assertEqual(audit.prune(), [])
        self.assertTrue((logs / "audit.1.jsonl").exists())

    def test_retention_keeps_the_newest_segments_and_deletes_the_rest(self):
        logs = self.dir / "logs"
        logs.mkdir(parents=True, exist_ok=True)
        for k in (1, 2, 3, 4, 5):
            (logs / f"audit.{k}.jsonl").write_text("{}\n", encoding="utf-8")
        live = logs / "audit.jsonl"
        live.write_text("{}\n", encoding="utf-8")
        # Age must not matter: an old mtime on the newest segment changes nothing,
        # because retention counts segments rather than reading their clocks.
        ancient = time.time() - 400 * 86400
        os.utime(logs / "audit.5.jsonl", (ancient, ancient))
        os.utime(live, (ancient, ancient))
        with unittest.mock.patch.object(audit, "retention_segments", return_value=3):
            removed = audit.prune()
        self.assertEqual(removed, ["audit.1.jsonl", "audit.2.jsonl"])
        self.assertEqual(
            sorted(p.name for p in logs.iterdir()),
            ["audit.3.jsonl", "audit.4.jsonl", "audit.5.jsonl", "audit.jsonl"],
        )
        # The live file is the current record: no count ever deletes it.
        self.assertTrue(live.exists())


class ConcurrentAppends(unittest.TestCase):
    """The bug this guards against: lines vanished when several calls wrote at once.

    `main._offload_blocking_tools` hands every tool to a worker thread, so two calls
    can reach `audit.record` in the same instant. Appending with
    `open("a")` was not atomic there: each handle seeked to the end and then wrote,
    the two positions collided, and the later write landed on top of the earlier
    one. Twelve threads writing 1800 lines kept 1711; six processes writing 1200
    kept 1001. Nothing raised and every `write` reported the full length, so no
    caller could have noticed. (See the comment in `server/audit.py` for why this is
    specifically a Windows problem, and why a single `WriteFile` on a
    `FILE_APPEND_DATA` handle fixes it.)

    The assertions below count lines rather than trusting a return value, which is
    the only way to catch a disappearing write.
    """

    def setUp(self):
        self.saved = {
            key: os.environ.get(key)
            for key in ("DB_MCP_AUDIT", "DB_MCP_RUNTIME", "DB_MCP_MAX_ROWS")
        }
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        os.environ["DB_MCP_RUNTIME"] = str(self.dir)
        os.environ["DB_MCP_AUDIT"] = "1"

    def tearDown(self):
        for key, value in self.saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        self.tmp.cleanup()

    def _write_in_parallel(self, threads, per_thread, name="list_tables", args=None):
        """Fire `threads` writers at once and wait for all of them."""
        barrier = threading.Barrier(threads)

        def worker(index):
            barrier.wait()
            for step in range(per_thread):
                audit.record(name, args or {"table": f"t{index}_{step}"}, 0.0, {"ok": True}, None)

        workers = [threading.Thread(target=worker, args=(index,)) for index in range(threads)]
        for worker in workers:
            worker.start()
        for worker in workers:
            worker.join()

    def _raw_lines(self):
        target = self.dir / "logs" / "audit.jsonl"
        if not target.exists():
            return []
        return [line for line in target.read_text(encoding="utf-8").splitlines() if line.strip()]

    def test_no_line_is_lost_when_the_writers_run_at_once(self):
        # 1440 lines is well inside the rotate limit, so every line belongs in the
        # one file and the count is exact. Before the fix this landed around 1360.
        self._write_in_parallel(threads=12, per_thread=120)
        self.assertEqual(len(self._raw_lines()), 1440)

    def test_every_surviving_line_is_whole_json(self):
        # A colliding write could also land mid-line, so parse them all: a torn line
        # is the other half of the same failure.
        self._write_in_parallel(threads=8, per_thread=40)
        lines = self._raw_lines()
        self.assertEqual(len(lines), 320)
        for line in lines:
            parsed = json.loads(line)
            self.assertEqual(parsed["tool"], "mcp__db__list_tables")

    def test_rotation_under_load_keeps_the_total(self):
        # Rotation is a rename; two threads can both decide the file is oversized.
        # Whichever loses must not overwrite the winner's fresh file or raise.
        # 2000 characters a line pushes past the 512 KB limit well before the last
        # writer finishes, so this really does rotate while others are appending.
        self._write_in_parallel(threads=8, per_thread=40, name="x" * 2000)
        current = self.dir / "logs" / "audit.jsonl"
        previous = self.dir / "logs" / "audit.1.jsonl"
        self.assertTrue(previous.exists(), "the load should have rotated the file once")
        total = 0
        for path in (current, previous):
            if path.exists():
                total += len([line for line in path.read_text(encoding="utf-8").splitlines() if line.strip()])
        self.assertEqual(total, 320)

    # -- the append path itself --------------------------------------------

    def test_the_append_is_one_write_and_lands_at_the_end(self):
        target = self.dir / "logs" / "audit.jsonl"
        target.parent.mkdir(parents=True, exist_ok=True)
        audit._append_line(target, "first")
        audit._append_line(target, "second")
        self.assertEqual(target.read_text(encoding="utf-8"), "first\nsecond\n")

    def test_the_windows_path_is_used_when_it_is_available(self):
        # Asserting the branch, not a benchmark: on Windows the atomic path must be
        # the one that runs, because that is the whole fix.
        if os.name != "nt":
            self.skipTest("the Windows append only exists on Windows")
        target = self.dir / "logs" / "audit.jsonl"
        target.parent.mkdir(parents=True, exist_ok=True)
        self.assertTrue(audit._append_windows(target, b"probe\n"))
        self.assertEqual(target.read_text(encoding="utf-8"), "probe\n")

    def test_a_refused_windows_append_falls_back_without_losing_the_line(self):
        target = self.dir / "logs" / "audit.jsonl"
        target.parent.mkdir(parents=True, exist_ok=True)
        with unittest.mock.patch.object(audit, "_append_windows", return_value=False):
            audit._append_line(target, "fallback")
        self.assertEqual(target.read_text(encoding="utf-8"), "fallback\n")


if __name__ == "__main__":
    unittest.main(verbosity=2)
