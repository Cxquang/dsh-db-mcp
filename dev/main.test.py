"""Regression tests for `server/main.py`, the tool layer around `engines`.

The case that prompted this file: every exception that was not one of the
plugin's own error types came back as `infra_error`, which the reference
documents as "the interpreter is missing or the venv is broken". A driver
raising a syntax error therefore told the model to go and repair an
installation that was perfectly fine. A plain driver exception is a `db_error`.

`main.py` imports `mcp.server.fastmcp`, so these cases need the plugin venv.
The suite skips itself when that import is unavailable rather than turning a
docs-only checkout into a broken test run.
"""

from __future__ import annotations

import importlib.util
import sys
import unittest
from pathlib import Path

PACKAGE = Path(__file__).resolve().parent.parent

# Refuse a runtime directory someone actually uses, before any test runs.
# See dev/runtimedir.py for why this is a hard failure rather than a note.
import sys as _sys
_sys.path.insert(0, str(Path(__file__).resolve().parent))
import runtimedir as _runtimedir  # noqa: E402  (path first, then the helper)

_runtimedir.require_test_runtime(__file__)
sys.path.insert(0, str(PACKAGE / "server"))

try:
    SPEC = importlib.util.spec_from_file_location("db_mcp_main", PACKAGE / "server" / "main.py")
    main = importlib.util.module_from_spec(SPEC)
    SPEC.loader.exec_module(main)
    HAVE_MAIN = True
except Exception:  # pragma: no cover - environment problem
    HAVE_MAIN = False


def registered_tools() -> dict:
    """The published tool surface, as `{name: tool}`.

    Read from the module this file already imported rather than by parsing
    `server/main.py` again. FastMCP builds `Tool.description` from the function's
    docstring and `Tool.parameters` from its signature, so a case written against
    these objects asks exactly what an MCP client is told — a source scan would
    only prove what the text looks like, which `dev/docs.check.mjs` already
    guards. A test that needs the *registered* truth uses this rather than
    `hasattr(main, name)`, because a plain helper function is reachable there too.
    """
    if not HAVE_MAIN:
        raise unittest.SkipTest("the MCP SDK is not installed for this interpreter")
    return {tool.name: tool for tool in main.mcp._tool_manager.list_tools()}


def tool_description(name: str) -> str:
    """What FastMCP publishes as one tool's description, or `""` when it has none."""
    tool = registered_tools().get(name)
    return (tool.description if tool is not None else "") or ""


@unittest.skipUnless(HAVE_MAIN, "the MCP SDK is not installed for this interpreter")
class ErrorShape(unittest.TestCase):
    """`_error` is the one place a tool failure turns into the reply the model reads."""

    def test_a_plugin_error_keeps_its_code_and_hint(self):
        error = main.engines.DbError("timeout", "the statement ran too long", hint="select fewer rows")
        payload = main._error(error)
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["error"]["code"], "timeout")
        self.assertEqual(payload["error"]["message"], "the statement ran too long")
        self.assertEqual(payload["error"]["hint"], "select fewer rows")

    def test_a_plugin_error_without_a_hint_omits_the_field(self):
        payload = main._error(main.engines.DbError("user_error", "no such table"))
        self.assertEqual(set(payload["error"]), {"code", "message"})

    def test_a_blocked_write_reads_as_a_user_error(self):
        # A refusal is the caller's mistake, not the engine's: the same code
        # `engines.ensure_readable` raises for the global and read-only switches.
        blocked = main.writes.WriteBlocked("DDL is off here", hint="turn it on for this source")
        payload = main._error(blocked)
        self.assertEqual(payload["error"]["code"], "user_error")
        self.assertEqual(payload["error"]["hint"], "turn it on for this source")

    def test_a_driver_exception_is_a_db_error_not_an_infra_error(self):
        payload = main._error(RuntimeError("syntax error at or near \"pragma\""))
        self.assertEqual(payload["error"]["code"], "db_error")
        self.assertIn("RuntimeError", payload["error"]["message"])
        self.assertIn("pragma", payload["error"]["message"])

    def test_infra_error_is_not_the_fallback(self):
        # Guards the regression directly: the fallback used to be infra_error.
        for error in (RuntimeError("boom"), ValueError("bad"), KeyError("k")):
            self.assertEqual(main._error(error)["error"]["code"], "db_error")


@unittest.skipUnless(HAVE_MAIN, "the MCP SDK is not installed for this interpreter")
class RowClamp(unittest.TestCase):
    """`_clamp_rows` bounds what a caller may ask for."""

    def setUp(self):
        import os
        import tempfile

        # The default is re-read from `settings.json` on every call, so an empty
        # runtime directory keeps these cases independent of the machine's panel.
        self.tmp = tempfile.TemporaryDirectory()
        self.saved = os.environ.get("DB_MCP_RUNTIME")
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name

    def tearDown(self):
        import os

        if self.saved is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved
        self.tmp.cleanup()

    def test_a_missing_value_takes_the_default(self):
        self.assertEqual(main._clamp_rows(None), main.DEFAULT_MAX_ROWS)
        self.assertEqual(main._clamp_rows(0), main.DEFAULT_MAX_ROWS)

    def test_a_large_value_is_capped(self):
        self.assertEqual(main._clamp_rows(10**9), main.HARD_MAX_ROWS)

    def test_a_normal_value_passes_through(self):
        self.assertEqual(main._clamp_rows(5), 5)

    def test_the_panel_limit_is_the_default_for_an_unnamed_call(self):
        import json
        from pathlib import Path

        (Path(self.tmp.name) / "settings.json").write_text(
            json.dumps({"limits": {"sampleRows": 5, "maxRows": 40}}), encoding="utf-8"
        )
        self.assertEqual(main._clamp_rows(None), 40)
        # An explicit number is still the caller's own choice, up to the hard cap.
        self.assertEqual(main._clamp_rows(7), 7)
        self.assertEqual(main._clamp_rows(10**9), main.HARD_MAX_ROWS)

    def test_the_two_row_settings_are_separate_numbers(self):
        # Regression: `sample_rows` read `limits.maxRows`, so the panel's "rows per
        # sample" box had no effect at all and a bare sample always answered 20.
        import json
        from pathlib import Path

        (Path(self.tmp.name) / "settings.json").write_text(
            json.dumps({"limits": {"sampleRows": 5, "maxRows": 40}}), encoding="utf-8"
        )
        self.assertEqual(main._clamp_rows(None, "sampleRows"), 5)
        self.assertEqual(main._clamp_rows(None, "maxRows"), 40)
        # Whichever setting is passed, an explicit number still wins.
        self.assertEqual(main._clamp_rows(30, "sampleRows"), 30)

    def test_a_sample_default_falls_back_when_the_setting_is_missing(self):
        import json
        from pathlib import Path

        (Path(self.tmp.name) / "settings.json").write_text(
            json.dumps({"limits": {"maxRows": 40}}), encoding="utf-8"
        )
        self.assertEqual(main._clamp_rows(None, "sampleRows"), 20)
        self.assertEqual(main._clamp_rows(None, "maxRows"), 40)


@unittest.skipUnless(HAVE_MAIN, "the MCP SDK is not installed for this interpreter")
class ToolSurface(unittest.TestCase):
    """The tool list is a contract: one answer per question, no leftovers.

    `list_relations` used to answer "what joins what" from the catalog, and
    `describe_table` used to repeat it per table. Both are gone: the relation
    graph is the single answer, so a model cannot pick the copy the walker does
    not use.
    """

    def test_the_removed_tools_are_gone(self):
        self.assertFalse(hasattr(main, "list_relations"))

    def test_the_trace_tool_is_registered(self):
        self.assertTrue(callable(getattr(main, "trace_by_key", None)))
        text = main.trace_by_key.__doc__ or ""
        self.assertIn("value", text)

    def test_the_graph_tools_are_registered(self):
        for name in (
            "list_edges",
            "propose_relation",
            "discover_relations",
            "mine_relations",
            "feedback_relation",
            "set_relation_condition",
            "delete_edge",
        ):
            self.assertTrue(callable(getattr(main, name, None)), name)

    def test_the_scene_tools_are_registered(self):
        for name in ("list_scenes", "save_scene", "delete_scene"):
            self.assertTrue(callable(getattr(main, name, None)), name)

    def test_the_scene_tools_say_what_a_scene_is(self):
        text = main.save_scene.__doc__ or ""
        self.assertIn("table", text.lower())
        self.assertIn("join", text, "a scene must say it stores no joins")
        self.assertIn("scene_id", text)

    def test_the_trace_tool_accepts_a_scene(self):
        text = main.trace_by_key.__doc__ or ""
        self.assertIn("scene", text)
        self.assertIn("outside", text)
        self.assertIn("save_scene", text)

    def test_the_trace_tool_asks_for_consent_before_a_full_scan(self):
        # An agent may pass the ids the user agreed to, but the docstring has to
        # say so out loud: approving a scan is a decision, not a default.
        text = main.trace_by_key.__doc__ or ""
        self.assertIn("confirmTargets", text)
        self.assertIn("explicit consent", text)
        self.assertIn("edge id", text)

    def test_a_boolean_confirm_slow_never_means_scan_everything(self):
        # `confirm_slow=True` used to waive every check. It now names no step, so it
        # must be ignored — only a list of edge ids approves anything. The panel
        # route is the one place allowed to send the boolean, and it does not.
        import inspect

        parameter = inspect.signature(main.trace_by_key).parameters["confirm_slow"]
        self.assertIsNone(parameter.default, "the tool must not default to approving scans")
        self.assertNotIn("bool", str(parameter.annotation))
        source = inspect.getsource(main.trace_by_key)
        self.assertIn("isinstance(confirm_slow, (list, tuple, set))", source)

    def test_the_mining_tool_explains_where_it_reads(self):
        text = main.mine_relations.__doc__ or ""
        self.assertIn("audit log", text)
        self.assertIn("audit_mined", text)
        self.assertIn("ambiguous", text)

    def test_the_feedback_tool_explains_every_verdict(self):
        text = main.feedback_relation.__doc__ or ""
        for verdict in ("ok", "too_many", "missing", "irrelevant", "withdrawn"):
            self.assertIn(verdict, text)
        for reason in ("wrong_column", "needs_condition", "not_unique"):
            self.assertIn(reason, text)

    def test_describe_table_no_longer_promises_foreign_keys(self):
        text = main.describe_table.__doc__ or ""
        self.assertNotIn("foreignKeys", text)
        self.assertIn("list_edges", text)

    def test_the_fan_out_tool_is_registered(self):
        self.assertIn("execute_sql_many", registered_tools())

    def test_the_fan_out_tool_says_how_a_write_is_gated(self):
        text = tool_description("execute_sql_many").lower()
        self.assertIn("confirm_no_transaction", text)
        self.assertIn("transaction", text)


@unittest.skipUnless(HAVE_MAIN, "the MCP SDK is not installed for this interpreter")
class FanOutTool(unittest.TestCase):
    """`execute_sql_many` is the one tool that takes `datasources`, not `datasource`.

    That difference has to survive all the way to what a model is told. FastMCP
    publishes the signature, so a stray `datasource` parameter would appear in
    the schema and be filled in by an agent that only ever saw one source; and
    the row cap is the tool's job, not `aggregate`'s — the module deliberately
    never reads a setting, so the clamp has to happen here or a caller passing
    `max_rows: 10**9` reaches the driver with it.
    """

    def setUp(self):
        import json
        import os
        import tempfile

        self.tmp = tempfile.TemporaryDirectory()
        self.saved = os.environ.get("DB_MCP_RUNTIME")
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name
        payload = {"schemaVersion": 1, "datasources": []}
        (Path(self.tmp.name) / "datasources.json").write_text(json.dumps(payload), encoding="utf-8")

    def tearDown(self):
        import os

        if self.saved is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved
        self.tmp.cleanup()

    def capture(self):
        """Swap `aggregate.run` for a recorder that answers like a one-source run.

        The fan-out itself is covered by `dev/aggregate.test.py`; what is in doubt
        here is only what this layer passes down, so nothing opens a database.
        """
        import contextlib

        calls = []
        original = main.aggregate.run

        def fake(sql, **kwargs):
            calls.append({"sql": sql, **kwargs})
            return {"ok": True, "sql": sql, "sources": [], "failed": [], "changed": False,
                    "partial": False, "merged": None, "mergeSkipped": None, "elapsedMs": 0}

        @contextlib.contextmanager
        def swapped():
            main.aggregate.run = fake
            try:
                yield calls
            finally:
                main.aggregate.run = original

        return swapped()

    def test_it_names_its_sources_and_has_no_single_datasource(self):
        schema = registered_tools()["execute_sql_many"].parameters
        properties = schema.get("properties") or {}
        self.assertNotIn("datasource", properties, "this tool takes sources, not one source")
        self.assertIn("datasources", properties)
        self.assertIn("group", properties)
        self.assertEqual(schema.get("required"), ["sql"])
        for name in ("max_rows", "full_text", "merge", "order_by", "confirm_no_transaction"):
            self.assertIn(name, properties)

    def test_datasources_is_a_json_array_a_client_can_send(self):
        # `Optional[list[str]]` is what the plan names; a plain `list` or a
        # `tuple` annotation would publish a schema a JSON client cannot fill.
        schema = registered_tools()["execute_sql_many"].parameters
        declared = schema["properties"]["datasources"]
        self.assertIsNone(declared.get("default"))
        array = [item for item in declared.get("anyOf") or [] if item.get("type") == "array"]
        self.assertEqual(len(array), 1, declared)
        self.assertEqual(array[0].get("items"), {"type": "string"})

    def test_a_call_that_names_no_source_says_so(self):
        payload = main.execute_sql_many("select 1 as one")
        self.assertFalse(payload["ok"], payload)
        self.assertEqual(payload["error"]["code"], "user_error")
        self.assertIn("must name its sources", payload["error"]["message"])

    def test_the_row_cap_is_clamped_here_and_the_merge_capped_the_same_way(self):
        with self.capture() as calls:
            payload = main.execute_sql_many(
                "select 1", datasources=["shop"], max_rows=10**9
            )
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(len(calls), 1, calls)
        self.assertEqual(calls[0]["max_rows"], main.HARD_MAX_ROWS)
        self.assertEqual(calls[0]["merge_limit"], main.HARD_MAX_ROWS)
        self.assertEqual(calls[0]["datasources"], ["shop"])

    def test_merge_is_on_unless_the_caller_turns_it_off(self):
        # `aggregate.run` reads `merge` as a truthy flag, so passing the tool's
        # `None` through would silently disable the combined table.
        with self.capture() as calls:
            main.execute_sql_many("select 1", datasources=["shop"])
            main.execute_sql_many("select 1", datasources=["shop"], merge=False)
        self.assertIs(calls[0]["merge"], True)
        self.assertIs(calls[1]["merge"], False)

    def test_a_group_and_an_order_reach_the_run_unchanged(self):
        with self.capture() as calls:
            main.execute_sql_many(
                "select 1", group="gauss", order_by=["-total"], confirm_no_transaction=True
            )
        self.assertEqual(calls[0]["group"], "gauss")
        self.assertEqual(calls[0]["order_by"], ["-total"])
        self.assertIs(calls[0]["confirm_no_transaction"], True)
        self.assertIsNone(calls[0]["datasources"])

    def test_an_unexpected_failure_still_reads_as_data(self):
        def explode(*args, **kwargs):
            raise RuntimeError("the pool went away")

        original = main.aggregate.run
        main.aggregate.run = explode
        try:
            payload = main.execute_sql_many("select 1", datasources=["shop"])
        finally:
            main.aggregate.run = original
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["error"]["code"], "db_error")
        self.assertIn("the pool went away", payload["error"]["message"])


@unittest.skipUnless(HAVE_MAIN, "the MCP SDK is not installed for this interpreter")
class GraphTools(unittest.TestCase):
    """The graph tools run without a database: the graph is a file, not a query."""

    def setUp(self):
        import json
        import os
        import tempfile

        self.tmp = tempfile.TemporaryDirectory()
        self.saved = os.environ.get("DB_MCP_RUNTIME")
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name
        registry = {
            "schemaVersion": 1,
            "datasources": [
                {
                    "id": "shop",
                    "name": "shop",
                    "kind": "sqlite",
                    "config": {"file": str(Path(self.tmp.name) / "shop.db")},
                    "readOnly": True,
                }
            ],
        }
        (Path(self.tmp.name) / "datasources.json").write_text(json.dumps(registry), encoding="utf-8")

    def tearDown(self):
        import os

        if self.saved is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved
        self.tmp.cleanup()

    def test_an_empty_graph_lists_nothing_with_full_counts(self):
        payload = main.list_edges()
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["edges"], [])
        self.assertEqual(set(payload["counts"]), {"pending", "confirmed", "trusted", "stale", "rejected"})
        self.assertEqual(payload["datasource"]["id"], "shop")

    def test_proposing_an_edge_makes_it_listable(self):
        proposed = main.propose_relation("t_trans", "order_id", "t_order", "id", note="legacy join")
        self.assertTrue(proposed["ok"])
        self.assertTrue(proposed["created"])
        self.assertEqual(proposed["edge"]["status"], "pending")
        listed = main.list_edges()
        self.assertEqual(len(listed["edges"]), 1)
        self.assertEqual(listed["counts"]["pending"], 1)
        self.assertEqual(listed["edges"][0]["note"], "legacy join")

    def test_a_bad_status_filter_comes_back_as_a_user_error(self):
        payload = main.list_edges(status="maybe")
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["error"]["code"], "user_error")

    def test_feedback_moves_an_edge_without_a_database(self):
        edge = main.propose_relation("t_trans", "order_id", "t_order", "id")["edge"]
        payload = main.feedback_relation(edge["id"], "irrelevant")
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["previousStatus"], "pending")
        self.assertEqual(payload["edge"]["status"], "rejected")
        self.assertEqual(main.list_edges()["counts"]["rejected"], 1)

    def test_a_bad_verdict_comes_back_as_a_user_error(self):
        edge = main.propose_relation("t_trans", "order_id", "t_order", "id")["edge"]
        payload = main.feedback_relation(edge["id"], "great")
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["error"]["code"], "user_error")

    def test_a_condition_can_be_attached_and_cleared(self):
        edge = main.propose_relation("t_trans", "order_id", "t_order", "id")["edge"]
        set_result = main.set_relation_condition(edge["id"], "status = 'POSTED'")
        self.assertTrue(set_result["changed"])
        self.assertEqual(set_result["edge"]["condition"], "status = 'POSTED'")
        cleared = main.set_relation_condition(edge["id"])
        self.assertTrue(cleared["changed"])
        self.assertIsNone(cleared["edge"]["condition"])

    def test_deleting_an_edge_empties_the_graph(self):
        edge = main.propose_relation("a", "id", "b", "id")["edge"]
        payload = main.delete_edge(edge["id"])
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["deleted"]["id"], edge["id"])
        self.assertEqual(main.list_edges()["edges"], [])


@unittest.skipUnless(HAVE_MAIN, "the MCP SDK is not installed for this interpreter")
class SceneTools(unittest.TestCase):
    """The scene tools go through `store.resolve`, which hands back a pair.

    This class exists because they did not: `store.resolve` returns
    `(profile, secrets)`, and all three scene tools unpacked only the first value
    and then treated the tuple as the profile — the tests that only checked the
    tools were registered passed while every real call failed. These call them.
    """

    def setUp(self):
        import json
        import os
        import tempfile

        self.tmp = tempfile.TemporaryDirectory()
        self.saved = os.environ.get("DB_MCP_RUNTIME")
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name
        registry = {
            "schemaVersion": 1,
            "datasources": [
                {
                    "id": "shop",
                    "name": "shop",
                    "kind": "sqlite",
                    "config": {"file": str(Path(self.tmp.name) / "shop.db")},
                    "readOnly": True,
                }
            ],
        }
        (Path(self.tmp.name) / "datasources.json").write_text(json.dumps(registry), encoding="utf-8")

    def tearDown(self):
        import os

        if self.saved is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved
        self.tmp.cleanup()

    def test_an_empty_datasource_lists_no_scenes(self):
        payload = main.list_scenes()
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["scenes"], [])
        self.assertEqual(payload["total"], 0)
        self.assertEqual(payload["datasource"]["id"], "shop")

    def test_saving_a_scene_makes_it_listable(self):
        saved = main.save_scene("order to cash", ["t_order", "t_trans"])
        self.assertTrue(saved["ok"], saved)
        self.assertTrue(saved["created"])
        self.assertEqual(len(saved["scene"]["tables"]), 2)
        listed = main.list_scenes()
        self.assertEqual(len(listed["scenes"]), 1)
        self.assertEqual(listed["scenes"][0]["name"], "order to cash")

    def test_saving_the_same_name_updates_instead_of_duplicating(self):
        first = main.save_scene("flow", ["a"])["scene"]
        second = main.save_scene("flow", ["a", "b"])
        self.assertFalse(second["created"])
        self.assertEqual(second["scene"]["id"], first["id"])
        self.assertEqual(len(main.list_scenes()["scenes"]), 1)

    def test_deleting_a_scene_leaves_the_graph_alone(self):
        edge = main.propose_relation("t_trans", "order_id", "t_order", "id")["edge"]
        scene = main.save_scene("flow", ["t_order"])["scene"]
        payload = main.delete_scene(scene["id"])
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["deleted"], scene["id"])
        self.assertEqual(main.list_scenes()["scenes"], [])
        self.assertEqual([row["id"] for row in main.list_edges()["edges"]], [edge["id"]])

    def test_the_scene_cost_hint_asks_the_database_nothing(self):
        # The hint is a label, not a query: it is read off the edge facts already
        # on disk. Connecting at all would make opening a scene as expensive as the
        # walk it is warning about, so the test forbids a connection outright.
        import relations as graph

        edge = main.propose_relation("t_trans", "order_id", "t_order", "id")["edge"]
        doc = graph.load({"id": "shop", "name": "shop", "kind": "sqlite", "config": {}})
        for item in doc["edges"]:
            item["status"] = "confirmed"
            item["stats"]["indexed"] = False
            item["stats"]["rowEstimate"] = 9_000_000
        graph.save({"id": "shop", "name": "shop", "kind": "sqlite", "config": {}}, doc)
        scene = main.save_scene("flow", ["t_order", "t_trans"])["scene"]

        real = main.engines.connect

        def refuse(*args, **kwargs):
            raise AssertionError("listing a scene must not open a connection")

        main.engines.connect = refuse
        try:
            listed = main.list_scenes()
        finally:
            main.engines.connect = real
        described = [item for item in listed["scenes"] if item["id"] == scene["id"]][0]
        self.assertEqual(len(described["costly"]), 1, "the expensive join is named")
        self.assertEqual(described["costly"][0]["edge"], edge["id"])
        self.assertEqual(described["costly"][0]["rowEstimate"], 9_000_000)

    def test_an_unknown_scene_comes_back_as_a_user_error(self):
        payload = main.delete_scene("s_nope")
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["error"]["code"], "user_error")


@unittest.skipUnless(HAVE_MAIN, "the MCP SDK is not installed for this interpreter")
class AliasPreview(unittest.TestCase):
    """`preview_aliases` answers "would this business key work?" without saving.

    The point of the tool is that the answer is a *warning*, not a refusal: a
    key that finds nothing, a column whose type disagrees with its siblings, and
    a column that has been dropped from the catalog all come back as rows with a
    warning attached. Only a scene that cannot be resolved at all is an error.
    """

    def setUp(self):
        import json
        import os
        import sqlite3
        import tempfile

        self.tmp = tempfile.TemporaryDirectory()
        self.saved = os.environ.get("DB_MCP_RUNTIME")
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name
        path = Path(self.tmp.name) / "shop.db"
        seed = sqlite3.connect(str(path))
        try:
            seed.executescript(
                "create table t_order (id integer primary key, order_no text, code text);"
                "create table t_trans (id integer primary key, order_no integer, amount numeric(12,2));"
                "insert into t_order (id, order_no, code) values (1, 'SO-1', 'A001'), (2, 'SO-2', 'A002');"
                "insert into t_trans (id, order_no, amount) values (10, 1, 9.5), (11, 1, 3.0);"
            )
            seed.commit()
        finally:
            seed.close()
        registry = {
            "schemaVersion": 1,
            "datasources": [
                {
                    "id": "shop",
                    "name": "shop",
                    "kind": "sqlite",
                    "config": {"file": str(path)},
                    "readOnly": True,
                }
            ],
        }
        (Path(self.tmp.name) / "datasources.json").write_text(json.dumps(registry), encoding="utf-8")

    def tearDown(self):
        import os

        if self.saved is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved
        self.tmp.cleanup()

    def _scene(self, aliases, tables=None):
        return main.save_scene(
            "order keys",
            tables or ["t_order", "t_trans"],
            aliases=aliases,
            input_alias="serial",
        )["scene"]

    def test_every_alias_column_reports_its_type_hits_and_samples(self):
        scene = self._scene(
            {"serial": [{"table": "t_order", "column": "order_no"}, {"table": "t_trans", "column": "order_no"}]}
        )
        payload = main.preview_aliases(scene["id"], "1")
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["value"], "1")
        keys = payload["keys"]
        self.assertEqual(len(keys), 2)
        first = keys[0]
        self.assertEqual(
            set(first),
            {"alias", "table", "column", "type", "hits", "samples", "ms", "warning", "truncated", "zeroHits"},
        )
        self.assertEqual(first["alias"], "serial")
        self.assertEqual(first["table"], "t_order")
        self.assertEqual(first["column"], "order_no")
        self.assertEqual(first["type"], "TEXT", "the catalog's own spelling, passed through")
        self.assertEqual(first["hits"], 0, "no t_order.order_no holds the text '1' — the column is text")
        self.assertEqual(first["samples"], ["SO-1", "SO-2"], "the sample is the column, not the value")
        second = keys[1]
        self.assertEqual(second["hits"], 2, "t_trans.order_no is numeric: both rows hold 1")

    def test_a_key_that_finds_nothing_says_so_without_blocking_the_save(self):
        scene = self._scene({"serial": [{"table": "t_order", "column": "order_no"}]})
        payload = main.preview_aliases(scene["id"], "no-such-order")
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["keys"][0]["hits"], 0)
        self.assertIn("0 hits", payload["keys"][0]["warning"])

    def test_a_value_the_column_cannot_hold_is_reported_not_queried(self):
        scene = self._scene({"serial": [{"table": "t_trans", "column": "order_no"}]})
        payload = main.preview_aliases(scene["id"], "SO-1")
        self.assertTrue(payload["ok"], payload)
        entry = payload["keys"][0]
        self.assertEqual(entry["hits"], 0)
        self.assertIn("not a number value", entry["warning"])

    def test_a_dropped_column_is_stale_instead_of_an_error(self):
        scene = self._scene({"serial": [{"table": "t_order", "column": "gone_column"}]})
        payload = main.preview_aliases(scene["id"], "SO-1")
        self.assertTrue(payload["ok"], payload)
        self.assertIn("stale", payload["keys"][0]["warning"])
        self.assertEqual(payload["keys"][0]["hits"], 0)

    def test_an_unknown_scene_is_a_user_error(self):
        payload = main.preview_aliases("s_nope", "SO-1")
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["error"]["code"], "user_error")

    def test_the_limit_is_capped(self):
        scene = self._scene({"serial": [{"table": "t_order", "column": "order_no"}]})
        payload = main.preview_aliases(scene["id"], "SO-1", limit=500)
        self.assertTrue(payload["ok"], payload)
        self.assertLessEqual(len(payload["keys"][0]["samples"]), 10)

    # --- batch 1: the panel previews the DRAFT, not only a saved scene ---------

    def test_a_draft_is_previewed_without_being_saved(self):
        """No scene exists at all: the draft's aliases and tables are enough."""
        payload = main.preview_aliases(
            None,
            "SO-1",
            aliases={"serial": [{"table": "t_order", "column": "order_no"}]},
            tables=["t_order", "t_trans"],
        )
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(len(payload["keys"]), 1)
        self.assertEqual(payload["keys"][0]["hits"], 1)
        self.assertEqual(payload["keys"][0]["samples"], ["SO-1", "SO-2"])

    def test_an_empty_draft_alias_object_is_still_a_draft(self):
        """An explicitly empty aliases object means 'preview the draft', not
        'fall back to the saved scene' — even when a saved scene has keys."""
        scene = self._scene({"serial": [{"table": "t_order", "column": "order_no"}]})
        payload = main.preview_aliases(scene["id"], "SO-1", aliases={}, tables=["t_order", "t_trans"])
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["keys"], [])

    def test_a_malformed_draft_alias_is_a_user_error(self):
        payload = main.preview_aliases(None, "SO-1", aliases={"serial": "not-a-list"}, tables=["t_order"])
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["error"]["code"], "user_error")

    def test_a_draft_with_aliases_but_no_tables_says_which_one_is_missing(self):
        # Regression: this used to fall through to `_table_list(None)` and answer
        # "tables must be a list of table names", which reads as if the caller had
        # sent a broken list — they had forgotten the whole argument.
        payload = main.preview_aliases(
            None, "SO-1", aliases={"serial": [{"table": "t_order", "column": "order_no"}]}
        )
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["error"]["code"], "user_error")
        self.assertIn("tables", payload["error"]["message"])
        self.assertIn("needs tables", payload["error"]["message"])
        self.assertNotIn("must be a list", payload["error"]["message"])

    def test_a_draft_preview_writes_no_scene_file(self):
        scenes_dir = Path(self.tmp.name) / "scenes"
        before = {p.name: p.read_bytes() for p in scenes_dir.glob("*.json")} if scenes_dir.exists() else {}
        payload = main.preview_aliases(
            None, "SO-1", aliases={"serial": [{"table": "t_order", "column": "order_no"}]}, tables=["t_order"]
        )
        self.assertTrue(payload["ok"], payload)
        after = {p.name: p.read_bytes() for p in scenes_dir.glob("*.json")} if scenes_dir.exists() else {}
        self.assertEqual(before, after, "a preview must never write a scene file")

    def test_a_zero_hit_column_has_an_independent_flag(self):
        """The ack checkbox needs a field that survives the 0-hit warning."""
        scene = self._scene({"serial": [{"table": "t_order", "column": "order_no"}]})
        payload = main.preview_aliases(scene["id"], "no-such-order")
        entry = payload["keys"][0]
        self.assertTrue(entry["zeroHits"], "this column was queried and matched nothing")
        self.assertIn("0 hits", entry["warning"])

    def test_a_zero_hit_flag_survives_a_family_warning(self):
        scene = self._scene(
            {
                "serial": [
                    {"table": "t_order", "column": "order_no"},  # text, "1" finds 0
                    {"table": "t_trans", "column": "order_no"},  # number, "1" finds 2
                ]
            }
        )
        payload = main.preview_aliases(scene["id"], "1")
        self.assertTrue(payload["ok"], payload)
        text_entry = next(item for item in payload["keys"] if item["table"] == "t_order")
        self.assertTrue(text_entry["zeroHits"], "queried and 0 hits, even with a family warning")
        self.assertIn("type families disagree", text_entry["warning"])
        number_entry = next(item for item in payload["keys"] if item["table"] == "t_trans")
        self.assertFalse(number_entry["zeroHits"])


@unittest.skipUnless(HAVE_MAIN, "the MCP SDK is not installed for this interpreter")
class MiningTheAuditLog(unittest.TestCase):
    """`mine_relations` turns past statements into pending edges.

    The statement says the columns are equal; only the catalog says which side is
    the parent. A pair where that cannot be decided must be reported, not guessed
    into the graph — the walker follows every confirmed edge, so a wrong one is
    worse than a missing one.
    """

    def setUp(self):
        import json
        import os
        import sqlite3
        import tempfile

        self.tmp = tempfile.TemporaryDirectory()
        self.saved = os.environ.get("DB_MCP_RUNTIME")
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name
        path = Path(self.tmp.name) / "shop.db"
        seed = sqlite3.connect(str(path))
        try:
            seed.executescript(
                "create table t_order (id integer primary key, code text);"
                "create table t_trans (id integer primary key, order_id integer references t_order(id));"
                "create table t_note (id integer primary key, trans_id integer);"
                "create table t_account (id integer primary key, account_no text not null);"
                "create unique index t_account_no on t_account(account_no);"
                "create table t_ledger (account_no text not null, seq integer not null, primary key(account_no, seq));"
            )
            seed.commit()
        finally:
            seed.close()
        registry = {
            "schemaVersion": 1,
            "datasources": [
                {
                    "id": "shop",
                    "name": "shop",
                    "kind": "sqlite",
                    "config": {"file": str(path)},
                    "readOnly": True,
                }
            ],
        }
        (Path(self.tmp.name) / "datasources.json").write_text(json.dumps(registry), encoding="utf-8")
        self.log = Path(self.tmp.name) / "logs" / "audit.jsonl"
        self.log.parent.mkdir(parents=True, exist_ok=True)

    def tearDown(self):
        import os

        if self.saved is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved
        self.tmp.cleanup()

    def _write_log(self, *statements: str, datasource: str | None = "shop") -> None:
        import json

        with self.log.open("w", encoding="utf-8") as handle:
            for sql in statements:
                record = {"tool": "mcp__db__execute_sql", "datasource": datasource, "sql": sql}
                handle.write(json.dumps(record) + "\n")

    def test_a_join_from_the_log_becomes_a_pending_edge(self):
        self._write_log("select * from t_trans t join t_order o on o.id = t.order_id")
        payload = main.mine_relations()
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["mined"], 1)
        self.assertEqual(payload["imported"], 1)
        self.assertEqual(payload["edges"][0]["source"], "audit_mined")
        self.assertEqual(payload["edges"][0]["status"], "pending", "a mined edge is a guess until a trace confirms it")
        self.assertEqual(payload["edges"][0]["from"], {"table": "t_trans", "column": "order_id"})
        self.assertEqual(payload["edges"][0]["to"], {"table": "t_order", "column": "id"})

    def test_an_empty_log_mines_nothing(self):
        payload = main.mine_relations()
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["mined"], 0)
        self.assertEqual(payload["edges"], [])

    def test_evidence_in_an_older_segment_is_still_mined(self):
        # `_write_log` only writes the live file, so the older segment is written
        # directly here: the point of the test is that the read reaches it.
        import json

        older = self.log.parent / "audit.2.jsonl"
        older.write_text(
            json.dumps(
                {
                    "tool": "mcp__db__execute_sql",
                    "datasource": "shop",
                    "sql": "select * from t_trans t join t_order o on o.id = t.order_id",
                }
            )
            + "\n",
            encoding="utf-8",
        )
        payload = main.mine_relations()
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["imported"], 1, payload)
        self.assertEqual(payload["edges"][0]["from"], {"table": "t_trans", "column": "order_id"})

    def test_a_pair_with_no_unique_side_is_reported_not_imported(self):
        # Neither `t_trans.order_id` nor `t_note.trans_id` is unique, so nothing
        # says which one owns the other.
        self._write_log("select * from t_note n join t_trans t on t.order_id = n.trans_id")
        payload = main.mine_relations()
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["imported"], 0)
        self.assertEqual(len(payload["ambiguous"]), 1)
        self.assertEqual(payload["ambiguous"][0]["reason"], "neither unique")

    def test_mining_twice_does_not_duplicate_an_edge(self):
        self._write_log("select * from t_trans t join t_order o on o.id = t.order_id")
        main.mine_relations()
        again = main.mine_relations()
        self.assertEqual(again["imported"], 0)
        self.assertEqual(again["skipped"], 1)
        self.assertEqual(len(main.list_edges()["edges"]), 1)

    def test_a_composite_key_column_is_not_unique_on_its_own(self):
        # `t_ledger` is keyed by (account_no, seq), so account_no repeats once per
        # seq and cannot be the parent side. Reading every key column as unique
        # made this pair look like "both unique" and dropped a join that is
        # plainly a ledger pointing at an account.
        self._write_log("select * from t_ledger l join t_account a on a.account_no = l.account_no")
        payload = main.mine_relations()
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["ambiguous"], [], "one side is unique, so this is decidable")
        self.assertEqual(payload["imported"], 1)
        self.assertEqual(payload["edges"][0]["from"], {"table": "t_ledger", "column": "account_no"})
        self.assertEqual(payload["edges"][0]["to"], {"table": "t_account", "column": "account_no"})

    def test_a_hand_proposal_is_not_downgraded_by_a_mined_join(self):
        edge = main.propose_relation("t_trans", "order_id", "t_order", "id")["edge"]
        self.assertEqual(edge["source"], "manual")
        self._write_log("select * from t_trans t join t_order o on o.id = t.order_id")
        payload = main.mine_relations()
        self.assertEqual(payload["edges"][0]["source"], "manual", "the catalog is not the only thing a person knows")


@unittest.skipUnless(HAVE_MAIN, "the MCP SDK is not installed for this interpreter")
class FeedbackReadsTheCatalog(unittest.TestCase):
    """`feedback_relation` reads the catalog for the trust hints.

    A wrong call signature here would be swallowed by the tool's own `except`
    and quietly turn every confirmation into `indexed: null` — which looks like
    "not indexed" and can never earn trust. That is why this suite exists.
    """

    def setUp(self):
        import json
        import os
        import sqlite3
        import tempfile

        self.tmp = tempfile.TemporaryDirectory()
        self.saved = os.environ.get("DB_MCP_RUNTIME")
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name
        path = Path(self.tmp.name) / "shop.db"
        seed = sqlite3.connect(str(path))
        try:
            seed.executescript(
                "create table t_order (id integer primary key, code text);"
                "create table t_trans (id integer primary key, order_id integer references t_order(id));"
                "create unique index t_trans_id on t_trans(id);"
            )
            seed.commit()
        finally:
            seed.close()
        registry = {
            "schemaVersion": 1,
            "datasources": [
                {
                    "id": "shop",
                    "name": "shop",
                    "kind": "sqlite",
                    "config": {"file": str(path)},
                    "readOnly": True,
                }
            ],
        }
        (Path(self.tmp.name) / "datasources.json").write_text(json.dumps(registry), encoding="utf-8")

    def tearDown(self):
        import os

        if self.saved is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved
        self.tmp.cleanup()

    def test_the_primary_key_counts_as_an_index(self):
        edge = main.propose_relation("t_trans", "order_id", "t_order", "id")["edge"]
        payload = main.feedback_relation(edge["id"], "ok", fanout=1)
        self.assertTrue(payload["ok"], payload)
        self.assertIs(payload["indexed"], True)
        self.assertEqual(payload["edge"]["stats"]["confirmCount"], 1)

    def test_a_unique_column_is_reported_as_unique(self):
        edge = main.propose_relation("t_trans", "order_id", "t_trans", "id")["edge"]
        payload = main.feedback_relation(edge["id"], "ok", fanout=1)
        self.assertTrue(payload["ok"], payload)
        self.assertIs(payload["unique"], True)

    def test_three_confirmations_earn_trust(self):
        edge = main.propose_relation("t_trans", "order_id", "t_order", "id")["edge"]
        for _ in range(3):
            payload = main.feedback_relation(edge["id"], "ok", fanout=2, ms=20)
            self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["edge"]["status"], "trusted")
        self.assertEqual(payload["edge"]["stats"]["lastMs"], 20)
        self.assertEqual(payload["edge"]["stats"]["avgMs"], 20.0)

    def test_a_confirmation_without_a_measurement_stays_confirmed(self):
        edge = main.propose_relation("t_trans", "order_id", "t_order", "id")["edge"]
        for _ in range(4):
            payload = main.feedback_relation(edge["id"], "ok", fanout=2)
            self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["edge"]["status"], "confirmed")

    def test_the_proposal_carries_the_cost_of_the_target_column(self):
        payload = main.propose_relation("t_trans", "order_id", "t_order", "id")
        self.assertTrue(payload["ok"], payload)
        self.assertIs(payload["cost"]["indexed"], True, "t_order.id is the primary key")
        self.assertIs(payload["cost"]["needsConfirm"], False)
        self.assertEqual(payload["edge"]["stats"]["indexed"], True)

    def test_the_feedback_records_the_measurement(self):
        edge = main.propose_relation("t_trans", "order_id", "t_order", "id")["edge"]
        payload = main.feedback_relation(edge["id"], "ok", fanout=1, ms=42)
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["cost"]["avgMs"], 42.0)
        self.assertEqual(payload["cost"]["lastMs"], 42)

    def test_an_unreachable_database_leaves_the_hints_unknown(self):
        # The verdict still stands: a broken connection must not swallow it.
        import json

        registry = {
            "schemaVersion": 1,
            "datasources": [
                {
                    "id": "shop",
                    "name": "shop",
                    "kind": "sqlite",
                    "config": {"file": str(Path(self.tmp.name) / "missing.db")},
                    "readOnly": True,
                }
            ],
        }
        (Path(self.tmp.name) / "datasources.json").write_text(json.dumps(registry), encoding="utf-8")
        edge = main.propose_relation("t_trans", "order_id", "t_order", "id")["edge"]
        payload = main.feedback_relation(edge["id"], "ok")
        self.assertTrue(payload["ok"], payload)
        self.assertIsNone(payload["indexed"])
        self.assertEqual(payload["edge"]["status"], "confirmed")


@unittest.skipUnless(HAVE_MAIN, "the MCP SDK is not installed for this interpreter")
class CatalogCacheWiring(unittest.TestCase):
    """The cached directory is a by-product of the metadata tools, never a hand-written fixture.

    A real sqlite database is read through the same ``describe_table`` /
    ``discover_relations`` calls the panel makes. Those calls must leave a cache
    behind; a bundle preview then compares against that cache WITHOUT opening the
    database, so a sender's confirmation is accepted only for tables actually seen.
    """

    def setUp(self):
        import json
        import os
        import sqlite3
        import tempfile

        self.tmp = tempfile.TemporaryDirectory()
        self.saved = os.environ.get("DB_MCP_RUNTIME")
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name
        path = Path(self.tmp.name) / "shop.db"
        seed = sqlite3.connect(str(path))
        try:
            seed.executescript(
                "create table t_order (id integer primary key, code text);"
                "create table t_trans (id integer primary key, order_id integer, "
                "foreign key(order_id) references t_order(id));"
            )
            seed.commit()
        finally:
            seed.close()
        registry = {
            "schemaVersion": 1,
            "datasources": [
                {
                    "id": "shop",
                    "name": "shop",
                    "kind": "sqlite",
                    "config": {"file": str(path)},
                    "readOnly": True,
                }
            ],
        }
        (Path(self.tmp.name) / "datasources.json").write_text(json.dumps(registry), encoding="utf-8")

    def tearDown(self):
        import os

        if self.saved is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved
        self.tmp.cleanup()

    def test_describe_table_and_discover_relations_leave_a_timestamped_cache(self):
        import json
        import store

        described = main.describe_table("t_order")
        self.assertTrue(described["ok"], described)
        discovered = main.discover_relations()
        self.assertTrue(discovered["ok"], discovered)
        profile, _ = store.resolve("shop")
        cached = store.load_catalog(profile)
        self.assertIsNotNone(cached, "reading metadata must populate the cache")
        self.assertTrue(cached.get("savedAt"), "a freshly written cache carries its read time")
        # Both tools contribute tables and their types; no row data is stored.
        names = {str(name).casefold() for name in (cached.get("tables") or {})}
        self.assertIn("t_order", names)
        self.assertIn("t_trans", names)
        blob = json.dumps(cached, ensure_ascii=False)
        self.assertNotIn("SO-1", blob, "the cache holds no business row values")

    def test_a_preview_after_real_metadata_reads_lands_status_by_the_cache(self):
        import bundle
        import store

        main.describe_table("t_order")
        main.describe_table("t_trans")
        main.discover_relations()
        profile, _ = store.resolve("shop")
        cached = store.load_catalog(profile)

        # A sender marks a join trusted. The cache has both endpoints with
        # integer types, so the confirmation is accepted but downgraded to
        # `confirmed` — never inheriting `trusted`. Use a column pair that is
        # NOT the declared foreign key, so the import actually adds the edge
        # rather than skipping an already-known local one.
        wire = {
            "from": {"table": "t_trans", "column": "id"},
            "to": {"table": "t_order", "column": "id"},
            "condition": None,
            "note": None,
            "places": [],
            "status": "trusted",
        }
        payload = {"schemaVersion": bundle.SCHEMA_VERSION, "edges": [wire], "scenes": []}
        result = bundle.import_bundle(profile, payload, catalog=cached)
        # The discovered FK is already at index 0; find the edge this import added.
        target_id = main.relations.edge_id(wire["from"], wire["to"])
        added = [e for e in result["relationsDoc"]["edges"] if e.get("id") == target_id]
        self.assertEqual(len(added), 1, "the import adds exactly this edge")
        self.assertEqual(added[0]["status"], "confirmed")
        self.assertFalse(result.get("catalogStale"))

    def test_a_join_to_an_unseen_table_stays_pending_after_real_metadata_reads(self):
        import bundle
        import store

        main.describe_table("t_order")
        profile, _ = store.resolve("shop")
        cached = store.load_catalog(profile)
        wire = {
            "from": {"table": "t_order", "column": "code"},
            "to": {"table": "t_ghost", "column": "id"},
            "condition": None,
            "note": None,
            "places": [],
            "status": "trusted",
        }
        payload = {"schemaVersion": bundle.SCHEMA_VERSION, "edges": [wire], "scenes": []}
        result = bundle.import_bundle(profile, payload, catalog=cached)
        self.assertEqual(result["relationsDoc"]["edges"][0]["status"], "pending")
        self.assertTrue(any(item.get("reason") == "missing_table" for item in result.get("downgraded", [])))


class CatalogKeysBySchema(unittest.TestCase):
    """A cached table is keyed by its schema as well as its name.

    Two schemas hold a table called ``orders`` with different columns. Before
    the key carried the schema, the second read overwrote the first and the
    completion page offered one schema's columns for both.
    """

    def setUp(self):
        import os
        import tempfile

        self.tmp = tempfile.TemporaryDirectory()
        self.saved = os.environ.get("DB_MCP_RUNTIME")
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name
        self.profile = {"id": "warehouse", "name": "warehouse", "kind": "postgres", "config": {}, "readOnly": True}

    def tearDown(self):
        import os

        if self.saved is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved
        self.tmp.cleanup()

    def test_two_schemas_with_one_table_name_are_two_cache_entries(self):
        import store

        main._remember_catalog(
            self.profile,
            tables=[("sales", "orders"), ("archive", "orders")],
            columns=[
                ("sales", "orders", "id", "bigint"),
                ("archive", "orders", "id", "bigint"),
                ("archive", "orders", "note", "text"),
            ],
        )
        tables = store.load_catalog(self.profile)["tables"]
        self.assertIn("sales.orders", tables)
        self.assertIn("archive.orders", tables)
        self.assertNotIn("orders", tables, "a qualified table is not also stored under its bare name")
        self.assertEqual(tables["sales.orders"]["columns"], {"id": "bigint"})
        self.assertEqual(tables["archive.orders"]["columns"], {"id": "bigint", "note": "text"})
        self.assertTrue(tables["sales.orders"].get("readAt"))

    def test_a_later_read_adds_to_its_own_schema_without_erasing_the_other(self):
        import store

        main._remember_catalog(self.profile, columns=[("sales", "orders", "id", "bigint")])
        main._remember_catalog(self.profile, columns=[("archive", "orders", "total", "numeric")])
        main._remember_catalog(self.profile, columns=[("sales", "orders", "code", "text")])
        tables = store.load_catalog(self.profile)["tables"]
        self.assertEqual(set(tables["sales.orders"]["columns"]), {"id", "code"})
        self.assertEqual(set(tables["archive.orders"]["columns"]), {"total"})

    def test_sqlite_keeps_plain_names_and_a_pinned_schema_reads_its_own_file(self):
        import store

        sqlite = {"id": "lite", "name": "lite", "kind": "sqlite", "config": {}, "readOnly": True}
        main._remember_catalog(sqlite, tables=[("main", "orders")], columns=[("main", "orders", "id", "integer")])
        self.assertIn("orders", store.load_catalog(sqlite)["tables"])
        pinned = {"id": "warehouse", "name": "warehouse", "kind": "postgres", "config": {"schema": "sales"}, "readOnly": True}
        main._remember_catalog(pinned, tables=[("sales", "orders")])
        self.assertIn("sales.orders", store.load_catalog(pinned, "sales")["tables"])
        self.assertIsNone(store.load_catalog(pinned), "the pinned read does not land in the schema-free file")

    def test_a_bundle_preview_finds_schema_qualified_cache_entries(self):
        import bundle
        import store

        main._remember_catalog(
            self.profile,
            columns=[("sales", "orders", "id", "bigint"), ("sales", "customer", "id", "bigint")],
        )
        cached = store.load_catalog(self.profile)
        wire = {
            "from": {"table": "sales.orders", "column": "id"},
            "to": {"table": "sales.customer", "column": "id"},
            "status": "trusted",
        }
        status, reason, stale = bundle._resolve_status(wire, cached, True)
        self.assertEqual(status, "confirmed")
        self.assertIsNone(reason)
        self.assertFalse(stale, "a cache written under qualified keys is not reported stale")


class CatalogFailureTrail(unittest.TestCase):
    """A cache write that fails must leave a trace instead of vanishing.

    The old body of ``_remember_catalog`` ended in ``except Exception: pass``, so
    a read-only runtime directory made the cache silently stay empty and every
    later preview said "not checked" with no way to learn why. The trail records
    the moment, the reason and a running count, clears the *latest* failure on the
    next success, and never carries a connection string or a password.
    """

    def setUp(self):
        import json
        import os
        import tempfile

        self.tmp = tempfile.TemporaryDirectory()
        self.saved = os.environ.get("DB_MCP_RUNTIME")
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name
        self.dir = Path(self.tmp.name)
        registry = {
            "schemaVersion": 1,
            "datasources": [
                {
                    "id": "shop",
                    "name": "shop",
                    "kind": "sqlite",
                    "config": {"file": str(self.dir / "shop.db")},
                    "readOnly": True,
                }
            ],
        }
        (self.dir / "datasources.json").write_text(json.dumps(registry), encoding="utf-8")

    def tearDown(self):
        import os

        if self.saved is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved
        self.tmp.cleanup()

    def test_a_failed_cache_write_is_counted_and_timed(self):
        import store

        profile, _ = store.resolve("shop")
        saved = store.save_catalog

        def broken(_profile, _catalog, **_kwargs):
            raise OSError("the runtime directory is read-only")

        store.save_catalog = broken
        try:
            main._remember_catalog(profile, tables=["t_order"])
        finally:
            store.save_catalog = saved
        trail = store.catalog_health()
        self.assertGreaterEqual(trail["failures"], 1, "the failure is counted")
        self.assertTrue(trail.get("lastFailureAt"), "the failure is timed")
        self.assertIn("read-only", trail.get("lastFailure") or "")

    def test_the_reason_carries_no_connection_string_or_password(self):
        import store

        profile, _ = store.resolve("shop")
        saved = store.save_catalog

        def broken(_profile, _catalog, **_kwargs):
            raise OSError(
                "cannot write /home/someone/.dsh/db-mcp/catalog/shop.json "
                "while connecting as postgres://admin:hunter2@db.internal:5432/prod"
            )

        store.save_catalog = broken
        try:
            main._remember_catalog(profile, tables=["t_order"])
        finally:
            store.save_catalog = saved
        trail = store.catalog_health()
        blob = str(trail.get("lastFailure") or "")
        self.assertNotIn("hunter2", blob, "a password must never be recorded")
        self.assertNotIn("postgres://", blob, "a connection string must never be recorded")
        self.assertIn("cannot write", blob, "the reason itself is still useful")

    def _record(self, message):
        """Run one failed cache write with `message` and return the trail + file text."""
        import store

        profile, _ = store.resolve("shop")
        saved = store.save_catalog

        def broken(_profile, _catalog, **_kwargs):
            raise OSError(message)

        store.save_catalog = broken
        try:
            main._remember_catalog(profile, tables=["t_order"])
        finally:
            store.save_catalog = saved
        path = store.catalog_health_path()
        return store.catalog_health(), path.read_text(encoding="utf-8")

    def test_an_oracle_address_and_service_never_land_on_disk(self):
        # The classic Oracle connect error quotes the whole descriptor, which is
        # where the host, the port and the service name live.
        message = (
            "ORA-12514: TNS:listener does not currently know of service requested in "
            "connect descriptor (DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=db.internal)"
            "(PORT=1521))(CONNECT_DATA=(SERVICE_NAME=ORCLPDB1)))"
        )
        trail, stored = self._record(message)
        for raw in ("db.internal", "1521", "ORCLPDB1"):
            self.assertNotIn(raw, trail.get("lastFailure") or "", f"{raw} must not be recorded")
            self.assertNotIn(raw, stored, f"{raw} must not reach the file")
        self.assertIn("ORA-12514", trail.get("lastFailure") or "", "the code still says what broke")

    def test_the_user_name_a_driver_quotes_is_not_written_down(self):
        message = 'ORA-01017: invalid username/password; logon denied: user=farmadmin dsn=ORCLPDB1'
        trail, stored = self._record(message)
        self.assertNotIn("farmadmin", trail.get("lastFailure") or "", "the user is not recorded")
        self.assertNotIn("farmadmin", stored, "the user does not reach the file")
        self.assertIn("ORA-01017", trail.get("lastFailure") or "", "the code survives")

    def test_a_bare_dsn_is_not_written_down(self):
        # No scheme, so the URL-with-credentials pattern never sees it.
        message = "cannot connect: db.internal:1521/ORCLPDB1 (SERVICE_NAME=ORCLPDB1)"
        trail, stored = self._record(message)
        for raw in ("db.internal", "ORCLPDB1"):
            self.assertNotIn(raw, trail.get("lastFailure") or "", f"{raw} must not be recorded")
            self.assertNotIn(raw, stored, f"{raw} must not reach the file")
        self.assertIn("cannot connect", trail.get("lastFailure") or "", "the reason stays useful")

    def test_an_address_written_as_an_ip_is_not_written_down(self):
        # Lab servers are named by address more often than by hostname, and an
        # address has no leading letter for the host:port rule to catch.
        message = "cannot reach 10.20.30.40:1521/ORCLPDB1 from this machine"
        trail, stored = self._record(message)
        for raw in ("10.20.30.40", "ORCLPDB1"):
            self.assertNotIn(raw, trail.get("lastFailure") or "", f"{raw} must not be recorded")
            self.assertNotIn(raw, stored, f"{raw} must not reach the file")

    def test_a_clock_time_in_the_message_survives(self):
        # Scrubbing must not eat ordinary text: `12:30` is not an address.
        trail, _stored = self._record("write failed at 12:30 while rotating the log")
        self.assertIn("12:30", trail.get("lastFailure") or "", "a timestamp is not a secret")

    def test_a_later_success_keeps_the_count_and_clears_the_latest_failure(self):
        import store

        profile, _ = store.resolve("shop")
        saved = store.save_catalog

        def broken(_profile, _catalog, **_kwargs):
            raise OSError("nope")

        store.save_catalog = broken
        try:
            main._remember_catalog(profile, tables=["t_order"])
            main._remember_catalog(profile, tables=["t_order"])
        finally:
            store.save_catalog = saved
        self.assertGreaterEqual(store.catalog_health()["failures"], 2)
        main._remember_catalog(profile, tables=["t_order"])
        trail = store.catalog_health()
        self.assertGreaterEqual(trail["failures"], 2, "history survives")
        self.assertIsNone(trail.get("lastFailure"), "the latest failure is cleared by a success")
        self.assertIsNone(trail.get("lastFailureAt"))

    def test_the_trail_is_written_into_the_runtime_directory(self):
        import json
        import store

        profile, _ = store.resolve("shop")
        saved = store.save_catalog

        def broken(_profile, _catalog, **_kwargs):
            raise OSError("disk full")

        store.save_catalog = broken
        try:
            main._remember_catalog(profile, tables=["t_order"])
        finally:
            store.save_catalog = saved
        path = store.catalog_health_path()
        self.assertTrue(path.exists(), "the trail outlives this process")
        doc = json.loads(path.read_text(encoding="utf-8"))
        self.assertGreaterEqual(doc.get("failures", 0), 1)

    def test_the_diagnostics_payload_reports_the_trail(self):
        import store

        profile, _ = store.resolve("shop")
        saved = store.save_catalog

        def broken(_profile, _catalog, **_kwargs):
            raise OSError("disk full")

        store.save_catalog = broken
        try:
            main._remember_catalog(profile, tables=["t_order"])
        finally:
            store.save_catalog = saved
        payload = store.catalog_health()
        self.assertEqual(payload["failures"], 1)
        self.assertFalse(payload["ok"], "a pending failure is not ok")
        main._remember_catalog(profile, tables=["t_order"])
        self.assertTrue(store.catalog_health()["ok"])


@unittest.skipUnless(HAVE_MAIN, "the MCP SDK is not installed for this interpreter")
class ConnectFailureReachesEveryTool(unittest.TestCase):
    """A connection that never answers must read the same on every tool.

    The hint is built once, in `engines`, and travels through `_open` and
    `_error`. This suite exists because the refresh path is the one that gets
    exercised by hand: if a later edit taught `_open` to swallow the hint, only
    a tool call would notice.
    """

    def setUp(self):
        import json
        import os
        import sqlite3
        import tempfile

        self.tmp = tempfile.TemporaryDirectory()
        self.saved = os.environ.get("DB_MCP_RUNTIME")
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name
        path = Path(self.tmp.name) / "shop.db"
        sqlite3.connect(str(path)).close()
        registry = {
            "schemaVersion": 1,
            "datasources": [
                {
                    "id": "shop",
                    "name": "shop",
                    "kind": "sqlite",
                    "config": {"file": str(path)},
                    "readOnly": True,
                }
            ],
        }
        (Path(self.tmp.name) / "datasources.json").write_text(json.dumps(registry), encoding="utf-8")

    def tearDown(self):
        import os

        if self.saved is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved
        self.tmp.cleanup()

    def _never_answering_connect(self):
        """A `connect` that goes through the real deadline code, then gives up."""

        def never_answers():
            import time

            time.sleep(30)

        def connect(_profile, _password, timeout_ms=None):
            raise main.engines._with_connect_deadline(never_answers, 1)

        return connect

    def test_execute_sql_reports_the_connect_deadline_and_the_setting(self):
        for tool, call in (
            ("execute_sql", lambda: main.execute_sql("select 1", "shop")),
            ("explain_query", lambda: main.explain_query("select 1", "shop")),
        ):
            saved = main.engines.connect
            main.engines.connect = self._never_answering_connect()
            try:
                payload = call()
            finally:
                main.engines.connect = saved
            with self.subTest(tool=tool):
                self.assertFalse(payload["ok"], payload)
                self.assertEqual(payload["error"]["code"], "db_error")
                self.assertIn("did not answer within 1s", payload["error"]["message"])
                self.assertIn("连接超时（1 秒）", payload["error"]["hint"])
                self.assertIn("catalog.connectTimeoutMs", payload["error"]["hint"])

    def test_the_stalled_attempt_is_counted_for_the_diagnostics_page(self):
        import store

        saved = main.engines.connect
        main.engines.connect = self._never_answering_connect()
        try:
            main.execute_sql("select 1", "shop")
        finally:
            main.engines.connect = saved
        health = store.connect_health()
        self.assertGreaterEqual(health["abandoned"], 1)
        self.assertGreaterEqual(health["unfinished"], 1, "the thread is still stuck in sleep")


@unittest.skipUnless(HAVE_MAIN, "the MCP SDK is not installed for this interpreter")
class ManualProbeGate(unittest.TestCase):
    """`manual` only skips the retry window for the process the panel talks to.

    The flag travels on the wire, so an agent or any outside client can send
    exactly what the panel sends. The difference between them is not in the
    request — it is in who started this process, which is what
    `manual_probe_allowed` reads. These four cases are the four entry points.
    """

    def setUp(self):
        import os

        self.saved_env = os.environ.get(main.HOST_STDIO_MARKER)
        self.saved_transport = main.ARGS.get("transport")

        def restore():
            if self.saved_env is None:
                os.environ.pop(main.HOST_STDIO_MARKER, None)
            else:
                os.environ[main.HOST_STDIO_MARKER] = self.saved_env
            main.ARGS["transport"] = self.saved_transport

        self.addCleanup(restore)

    def _started_by_host(self, transport="stdio", marker="1"):
        import os

        main.ARGS["transport"] = transport
        if marker is None:
            os.environ.pop(main.HOST_STDIO_MARKER, None)
        else:
            os.environ[main.HOST_STDIO_MARKER] = marker

    def test_the_panel_press_is_honoured_in_the_host_stdio_child(self):
        self._started_by_host()
        self.assertTrue(main.manual_probe_allowed())

    def test_an_outside_stdio_client_is_ignored(self):
        # Same transport, but the client spawned main.py from its own config: no
        # marker, so `manual` means nothing.
        self._started_by_host(marker=None)
        self.assertFalse(main.manual_probe_allowed())

    def test_the_http_endpoint_is_ignored_even_with_the_marker(self):
        # The marker is an environment variable, and anyone who can set it to run
        # this process over a port could set it here too — so transport decides.
        self._started_by_host(transport="streamable-http")
        self.assertFalse(main.manual_probe_allowed())

    def test_a_marker_that_is_not_exactly_one_is_ignored(self):
        self._started_by_host(marker="0")
        self.assertFalse(main.manual_probe_allowed())

    def test_the_tool_forwards_the_flag_only_where_it_is_allowed(self):
        """The gate has to reach `engines.probe`, not just exist."""

        seen: list[bool] = []
        saved_probe = main.engines.probe
        saved_resolve = main.store.resolve

        def fake_probe(profile, secret, manual=False):  # noqa: ANN001 - test stub
            seen.append(manual)
            return {"ok": True, "server": {}, "latencyMs": 1}

        main.store.resolve = lambda datasource: ({"id": "shop", "kind": "sqlite", "name": "shop", "config": {}}, {})
        main.engines.probe = fake_probe
        try:
            self._started_by_host()
            main.test_connection("shop", manual=True)
            self._started_by_host(marker=None)
            main.test_connection("shop", manual=True)
            self._started_by_host(transport="streamable-http")
            main.test_connection("shop", manual=True)
            self._started_by_host()
            main.test_connection("shop")
        finally:
            main.engines.probe = saved_probe
            main.store.resolve = saved_resolve
        self.assertEqual(seen, [True, False, False, False])


@unittest.skipUnless(HAVE_MAIN, "the MCP SDK is not installed for this interpreter")
class NoDefaultSourceReachesTheTools(unittest.TestCase):
    """The refusal is only useful if a tool actually sends it back.

    `store.resolve` is tested on its own in `store.test.py`; these cases go
    through the tool layer, because a refusal the model never sees is the same
    as no refusal at all. `list_edges` is used because it answers from the
    relation graph without opening a connection, so the only thing that can
    fail here is datasource resolution.
    """

    def setUp(self):
        import json
        import os
        import tempfile

        self.tmp = tempfile.TemporaryDirectory()
        self.saved = os.environ.get("DB_MCP_RUNTIME")
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name
        self.register(
            {"id": "shop", "name": "Shop", "kind": "sqlite", "config": {"file": str(Path(self.tmp.name) / "shop.db")}, "readOnly": True},
            {"id": "reporting", "name": "Reporting", "kind": "sqlite", "config": {"file": str(Path(self.tmp.name) / "rep.db")}, "readOnly": True},
        )

    def tearDown(self):
        import os

        if self.saved is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved
        self.tmp.cleanup()

    def register(self, *sources) -> None:
        import json

        payload = {"schemaVersion": 1, "datasources": list(sources)}
        (Path(self.tmp.name) / "datasources.json").write_text(json.dumps(payload), encoding="utf-8")

    def test_a_tool_that_names_no_datasource_is_refused_with_the_ids(self):
        payload = main.list_edges()
        self.assertFalse(payload["ok"], payload)
        self.assertEqual(payload["error"]["code"], "user_error")
        self.assertIn("did not name a datasource", payload["error"]["message"])
        self.assertIn("2 are configured", payload["error"]["message"])
        hint = payload["error"].get("hint") or ""
        self.assertIn("shop", hint)
        self.assertIn("reporting", hint)

    def test_naming_one_is_answerable(self):
        payload = main.list_edges(datasource="reporting")
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["datasource"]["id"], "reporting")

    def test_the_name_works_as_well_as_the_id(self):
        payload = main.list_edges(datasource="Shop")
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["datasource"]["id"], "shop")

    def test_an_unknown_name_is_a_user_error(self):
        payload = main.list_edges(datasource="warehouse")
        self.assertFalse(payload["ok"])
        self.assertIn("unknown datasource: warehouse", payload["error"]["message"])

    def test_a_leftover_isDefault_does_not_answer_for_the_caller(self):
        self.register(
            {"id": "shop", "name": "Shop", "kind": "sqlite", "config": {}, "readOnly": True, "isDefault": False},
            {"id": "reporting", "name": "Reporting", "kind": "sqlite", "config": {}, "readOnly": True, "isDefault": True},
        )
        payload = main.list_edges()
        self.assertFalse(payload["ok"], payload)
        self.assertIn("did not name a datasource", payload["error"]["message"])

    def test_one_source_can_still_be_omitted(self):
        self.register(
            {"id": "shop", "name": "Shop", "kind": "sqlite", "config": {"file": str(Path(self.tmp.name) / "shop.db")}, "readOnly": True},
        )
        payload = main.list_edges()
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["datasource"]["id"], "shop")

    def test_list_datasources_no_longer_reports_a_default(self):
        payload = main.list_datasources()
        self.assertTrue(payload["ok"], payload)
        for source in payload["datasources"]:
            self.assertNotIn("isDefault", source)


@unittest.skipUnless(HAVE_MAIN, "the MCP SDK is not installed for this interpreter")
class DatasourceGroups(unittest.TestCase):
    """`execute_sql_many` takes a `group`, so some tool has to name the groups.

    The argument is unusable if nothing a model can read says which group names
    exist — it would have to guess a string and read the refusal. The field is
    already in the registry; the listing simply dropped it. It is added to the
    listing alone: every other tool answers with the same source card as before,
    so a `datasource` object elsewhere must stay byte-identical.
    """

    def setUp(self):
        import json
        import os
        import tempfile

        self.tmp = tempfile.TemporaryDirectory()
        self.saved = os.environ.get("DB_MCP_RUNTIME")
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name
        payload = {"schemaVersion": 1, "datasources": [
            {"id": "shop", "name": "Shop", "kind": "sqlite", "config": {"file": str(Path(self.tmp.name) / "shop.db")},
             "readOnly": True, "group": "gauss"},
            {"id": "reporting", "name": "Reporting", "kind": "sqlite",
             "config": {"file": str(Path(self.tmp.name) / "rep.db")}, "readOnly": True},
        ]}
        (Path(self.tmp.name) / "datasources.json").write_text(json.dumps(payload), encoding="utf-8")

    def tearDown(self):
        import os

        if self.saved is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved
        self.tmp.cleanup()

    def test_the_listing_names_each_sources_group(self):
        payload = main.list_datasources()
        self.assertTrue(payload["ok"], payload)
        by_id = {source["id"]: source for source in payload["datasources"]}
        self.assertEqual(by_id["shop"]["group"], "gauss")
        # Ungrouped reads as "" — not a missing key a model would have to guard
        # against, and not null, which is what `None` would publish.
        self.assertEqual(by_id["reporting"]["group"], "")

    def test_another_tools_source_card_is_unchanged(self):
        payload = main.list_edges(datasource="shop")
        self.assertTrue(payload["ok"], payload)
        self.assertNotIn("group", payload["datasource"])


@unittest.skipUnless(HAVE_MAIN, "the MCP SDK is not installed for this interpreter")
class NoDefaultSchemaReachesTheTools(unittest.TestCase):
    """A table name in two schemas must come back as a question, not a guess.

    `engines` decides this, but only the tool layer turns that decision into a
    refusal the model can read. A source pinned to nothing is the ordinary case
    for a server that holds several schemas, and the old behaviour answered from
    `public` — which describes the wrong table whenever the name is not there.

    The connection is replaced rather than pointed at a real server: these cases
    are about the answer, and a stub keeps them runnable on any machine.
    """

    def setUp(self):
        import json
        import os
        import tempfile

        self.tmp = tempfile.TemporaryDirectory()
        self.saved = os.environ.get("DB_MCP_RUNTIME")
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name
        registry = {
            "schemaVersion": 1,
            "datasources": [
                {
                    "id": "gauss",
                    "name": "gauss",
                    "kind": "gauss",
                    "config": {"host": "127.0.0.1", "port": 15432, "database": "postgres"},
                    "readOnly": True,
                }
            ],
        }
        (Path(self.tmp.name) / "datasources.json").write_text(json.dumps(registry), encoding="utf-8")
        self.saved_connect = main.engines.connect

    def tearDown(self):
        import os

        main.engines.connect = self.saved_connect
        if self.saved is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved
        self.tmp.cleanup()

    def _connection(self, answers, fail=()):
        """A stub connection whose cursors answer the catalogue questions."""

        class StubCursor:
            def __init__(self, answers, fail):
                self.answers = answers
                self.fail = fail
                self.executed = []
                self.closed = False
                self._rows = []

            def execute(self, sql, params=None):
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

            def close(self):
                self.closed = True

        class StubConnection:
            def __init__(self, answers, fail):
                self.cursors = []

                def make(_answers=answers, _fail=fail):
                    cursor = StubCursor(_answers, _fail)
                    self.cursors.append(cursor)
                    return cursor

                self.cursor = make

        return StubConnection(answers, fail)

    def _answer(self, connection):
        main.engines.connect = lambda _profile, _password, **_kw: (connection, lambda: None)

    def test_describe_table_asks_instead_of_reading_public(self):
        two = self._connection({"information_schema.tables": [("archive",), ("sales",)]})
        self._answer(two)
        payload = main.describe_table("customer", "gauss")
        self.assertFalse(payload["ok"], payload)
        self.assertEqual(payload["error"]["code"], "user_error")
        self.assertIn("customer is in 2 schemas", payload["error"]["message"])
        self.assertIn("archive, sales", payload["error"]["message"])
        hint = payload["error"].get("hint") or ""
        self.assertIn("pass it as 'schema'", hint)
        self.assertNotIn("information_schema.columns", " ".join(two.cursors[0].executed))

    def test_naming_the_schema_is_answerable(self):
        two = self._connection({
            "information_schema.tables": [("sales",), ("archive",)],
            "information_schema.columns": [("id", "integer", "NO", None, None, None, None)],
        })
        self._answer(two)
        payload = main.describe_table("customer", "gauss", schema="sales")
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["schema"], "sales")
        self.assertEqual([column["name"] for column in payload["columns"]], ["id"])

    def test_a_single_schema_answers_the_table_itself(self):
        one = self._connection({
            "information_schema.tables": [("sales",)],
            "information_schema.columns": [("id", "integer", "NO", None, None, None, None)],
        })
        self._answer(one)
        payload = main.describe_table("customer", "gauss")
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["schema"], "sales")

    def test_get_ddl_follows_the_same_rule(self):
        two = self._connection({"information_schema.tables": [("archive",), ("sales",)]})
        self._answer(two)
        payload = main.get_ddl("customer", "gauss")
        self.assertFalse(payload["ok"], payload)
        self.assertEqual(payload["error"]["code"], "user_error")
        self.assertIn("pass it as 'schema'", payload["error"].get("hint") or "")

    def test_sample_rows_follows_the_same_rule(self):
        two = self._connection({"information_schema.tables": [("archive",), ("sales",)]})
        self._answer(two)
        payload = main.sample_rows("customer", "gauss", limit=1)
        self.assertFalse(payload["ok"], payload)
        self.assertEqual(payload["error"]["code"], "user_error")
        self.assertIn("archive, sales", payload["error"]["message"])

    def test_discover_relations_asks_before_reading_one_schema_of_many(self):
        two = self._connection({"information_schema.tables": [("archive",), ("sales",)]})
        self._answer(two)
        payload = main.discover_relations(datasource="gauss")
        self.assertFalse(payload["ok"], payload)
        self.assertEqual(payload["error"]["code"], "user_error")
        self.assertIn("did not name a schema", payload["error"]["message"])
        self.assertIn("archive, sales", payload["error"]["message"])

    def test_discover_relations_says_which_schema_it_read(self):
        one = self._connection({
            "information_schema.tables": [("sales",)],
            "information_schema.table_constraints": [
                ("sales", "t_order", "id", "sales", "t_customer", "id", "fk_order_customer"),
            ],
        })
        self._answer(one)
        payload = main.discover_relations(datasource="gauss")
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["schema"], "sales")
        self.assertEqual(payload["total"], 1)
        self.assertFalse(payload["truncated"])

    def test_a_pinned_profile_is_never_asked(self):
        registry = {
            "schemaVersion": 1,
            "datasources": [
                {
                    "id": "gauss",
                    "name": "gauss",
                    "kind": "gauss",
                    "config": {"host": "127.0.0.1", "port": 15432, "database": "postgres", "schema": "sales"},
                    "readOnly": True,
                }
            ],
        }
        (Path(self.tmp.name) / "datasources.json").write_text(__import__("json").dumps(registry), encoding="utf-8")
        pinned = self._connection({
            "information_schema.columns": [("id", "integer", "NO", None, None, None, None)],
        })
        self._answer(pinned)
        payload = main.describe_table("customer", "gauss")
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["schema"], "sales")
        self.assertFalse(
            any("information_schema.tables" in sql for sql in pinned.cursors[0].executed),
            "a pinned source answers without consulting the catalogue",
        )

    def _write_log(self, *statements: str) -> None:
        """Audit lines for the `gauss` source, in the shape `_audited` writes."""

        import json

        log = Path(self.tmp.name) / "logs" / "audit.jsonl"
        log.parent.mkdir(parents=True, exist_ok=True)
        with log.open("w", encoding="utf-8") as handle:
            for sql in statements:
                record = {"tool": "mcp__db__execute_sql", "datasource": "gauss", "sql": sql}
                handle.write(json.dumps(record) + "\n")

    def test_mining_an_empty_log_never_asks_for_a_schema(self):
        # The schema is a question only when a pair has to be oriented. Refusing
        # before looking at the log made the panel's 从日志挖掘 button fail on a
        # source that holds two schemas, with nothing to mine in the first place.
        unreachable = self._connection({})
        self._answer(unreachable)
        payload = main.mine_relations(datasource="gauss")
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["mined"], 0)
        self.assertEqual(payload["edges"], [])
        self.assertEqual(unreachable.cursors, [], "nothing to orient, so nothing was read")

    def test_mining_with_something_to_orient_asks_with_the_choices(self):
        self._write_log("select * from t_trans t join t_order o on o.id = t.order_id")
        two = self._connection({"information_schema.tables": [("archive",), ("sales",)]})
        self._answer(two)
        payload = main.mine_relations(datasource="gauss")
        self.assertFalse(payload["ok"], payload)
        self.assertEqual(payload["error"]["code"], "needs_schema")
        self.assertEqual(payload["schemas"], ["archive", "sales"])
        self.assertIn("did not name a schema", payload["error"]["message"])

    def test_naming_the_schema_answers_a_mine(self):
        self._write_log("select * from t_trans t join t_order o on o.id = t.order_id")
        named = self._connection({
            "information_schema.tables": [("archive",), ("sales",)],
            "information_schema.columns": [("id", "integer", "NO", None, None, None, None)],
        })
        self._answer(named)
        payload = main.mine_relations(datasource="gauss", schema="sales")
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["mined"], 1)


class ToolThreads(unittest.TestCase):
    """The tools must not run on the event loop.

    FastMCP awaits an async tool and calls a synchronous one inline, so a plain
    `def` tool blocks the one thread that serves every tool. Measured against a
    real unreachable host: a `list_datasources` issued 300ms after a slow
    `list_tables` still took 10.2 seconds, because it was queued behind it.
    `_offload_blocking_tools` swaps the callable FastMCP invokes for an async
    wrapper that runs the real function on a worker thread. These cases pin the
    two things that can silently break: the swap happening at all, and the answer
    being unchanged once it has.
    """

    def setUp(self):
        import os
        import tempfile

        self.tmp = tempfile.TemporaryDirectory()
        self.saved = os.environ.get("DB_MCP_RUNTIME")
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name
        import json

        payload = {"schemaVersion": 1, "datasources": []}
        (Path(self.tmp.name) / "datasources.json").write_text(json.dumps(payload), encoding="utf-8")

    def tearDown(self):
        import os

        if self.saved is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved
        self.tmp.cleanup()

    def test_every_synchronous_tool_is_handed_to_a_worker_thread(self):
        import asyncio

        main._offload_blocking_tools()
        tools = main.mcp._tool_manager.list_tools()
        self.assertEqual(len(tools), 21, "the tool surface changed size")
        for tool in tools:
            self.assertTrue(tool.is_async, f"{tool.name} would still block the event loop")

    def test_an_offloaded_tool_answers_exactly_like_the_plain_function(self):
        import asyncio
        import json

        expected = main.list_datasources()
        main._offload_blocking_tools()
        tools = {tool.name: tool for tool in main.mcp._tool_manager.list_tools()}
        actual = asyncio.run(tools["list_datasources"].run({}))
        self.assertEqual(
            json.dumps(actual, sort_keys=True, ensure_ascii=False),
            json.dumps(expected, sort_keys=True, ensure_ascii=False),
        )

    def test_the_tool_schema_survives_the_swap(self):
        main._offload_blocking_tools()
        tools = {tool.name: tool for tool in main.mcp._tool_manager.list_tools()}
        schema = tools["describe_table"].parameters
        self.assertIn("table", schema.get("properties") or {})
        self.assertIn("table", schema.get("required") or [])

    def test_a_slow_tool_does_not_stall_a_fast_one(self):
        """The whole point: a blocked call must not hold the event loop hostage.

        A half-second sleep stands in for a driver stuck in a connect deadline.
        A plain `def` is registered as the slow tool — exactly the shape every
        tool had before the fix — and then the production wrapper is asked to
        take it off the loop. What is compared is *when* the two calls finish:
        the fast one starts 50ms later, so it must land well before the slow one.
        Run against the same setup with the wrapper removed, the fast call
        finished 0.065s *after* the slow one, because nothing else got a turn
        during the sleep. Comparing total elapsed time would prove nothing: the
        batch lasts as long as the slow call either way.
        """
        import asyncio
        import time

        main._offload_blocking_tools()
        manager = main.mcp._tool_manager
        fast = manager.get_tool("list_datasources")
        slow = manager.get_tool("describe_table")
        original_fn = slow.fn
        original_async = slow.is_async

        def blocking(table=None, **kwargs):
            time.sleep(0.5)
            return {"ok": True}

        slow.fn = blocking
        slow.is_async = False
        swapped = main._offload_blocking_tools()

        async def scenario():
            marks = {}

            async def run_slow():
                await slow.run({"table": "t"})
                marks["slow_done"] = time.perf_counter()

            async def run_fast():
                await asyncio.sleep(0.05)
                await fast.run({})
                marks["fast_done"] = time.perf_counter()

            await asyncio.gather(run_slow(), run_fast())
            return marks

        try:
            marks = asyncio.run(scenario())
        finally:
            slow.fn = original_fn
            slow.is_async = original_async
        self.assertEqual(swapped, 1, "the wrapper should have picked up the plain def")
        lead = marks["slow_done"] - marks["fast_done"]
        self.assertGreater(
            lead,
            0.2,
            f"the fast call finished only {lead:.3f}s before the slow one — it waited",
        )


class ConcurrentWrites(unittest.TestCase):
    """Two tools editing one datasource must not lose an update.

    The graph and the scene list are read-modify-write JSON files. With the tools
    on a worker pool, two calls against one datasource interleave: both load the
    file, both add their own row, and the second save overwrites the first. That
    was measured, not theorised — eight threads making 320 proposals left 40
    edges on disk, and 280 updates were gone.
    """

    def setUp(self):
        import os
        import tempfile

        self.tmp = tempfile.TemporaryDirectory()
        self.saved = os.environ.get("DB_MCP_RUNTIME")
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name

    def tearDown(self):
        import os

        if self.saved is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved
        self.tmp.cleanup()

    def test_no_proposal_is_lost_when_threads_write_at_once(self):
        import threading

        profile = {"id": "racy", "kind": "sqlite"}
        main.relations.save(profile, main.relations._blank(profile))

        def add(index):
            for step in range(20):
                main.relations.propose(profile, f"t{index}_{step}", "id", "t_parent", "id")

        threads = [threading.Thread(target=add, args=(index,)) for index in range(6)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()

        doc = main.relations.load(profile)
        self.assertEqual(len(doc["edges"]), 120, "an edge was lost to a concurrent save")
        self.assertEqual(len({edge["id"] for edge in doc["edges"]}), 120)

    def test_a_save_leaves_no_temporary_files_behind(self):
        from pathlib import Path as _Path

        profile = {"id": "leftover", "kind": "sqlite"}
        main.relations.save(profile, main.relations._blank(profile))
        directory = _Path(self.tmp.name) / "relations"
        leftovers = [item.name for item in directory.iterdir() if item.name.endswith(".tmp")]
        self.assertEqual(leftovers, [])


if __name__ == "__main__":
    sys.exit(unittest.main(verbosity=2))
