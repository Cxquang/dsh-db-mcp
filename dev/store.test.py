"""Regression tests for the catalog cache layout in `server/store.py`.

The cache exists so a bundle preview can answer "is this table still there, with
this column, of this type" without opening a database. Two properties matter and
neither is visible from the outside:

* every table carries the moment *it* was read, so one narrow listing cannot make
  a table that was read last week look fresh;
* the file is keyed by datasource **and** schema, because the same table name in
  two schemas is two different tables — while a cache written before schemas were
  part of the key must still load.

Run through `dev/engines.test.mjs` (`npm test`).
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import threading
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
sys.path.insert(0, str(PACKAGE / "server"))

import store  # noqa: E402  (path set above)


def source(identity: str = "shop", **extra) -> dict:
    profile = {"id": identity, "name": identity, "kind": "sqlite", "config": {}, "readOnly": True}
    profile.update(extra)
    return profile


class CatalogTimestamps(unittest.TestCase):
    """Per-table read times, and the file stamp as the fallback for old caches."""

    def setUp(self):
        self.saved = os.environ.get("DB_MCP_RUNTIME")
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name
        self.profile = source()

    def tearDown(self):
        if self.saved is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved
        self.tmp.cleanup()

    def test_a_table_carries_the_moment_it_was_read(self):
        doc = store.save_catalog(
            self.profile,
            {"tables": {"t_order": {"columns": {"id": "integer"}}}},
            read=[("t_order", {"id": "integer"})],
        )
        entry = doc["tables"]["t_order"]
        self.assertTrue(entry.get("readAt"), "a table that was just read carries its own stamp")
        self.assertTrue(doc.get("savedAt"), "the file still carries a write stamp")

    def test_a_second_partial_read_leaves_the_first_table_stamp_alone(self):
        first = store.save_catalog(
            self.profile,
            {"tables": {"t_order": {"columns": {"id": "integer"}}}},
            read=[("t_order", {"id": "integer"})],
        )
        before = first["tables"]["t_order"]["readAt"]
        # A listing that only saw another table must not restamp the first one.
        second = store.save_catalog(
            self.profile,
            {
                "tables": {
                    "t_order": {"columns": {"id": "integer"}, "readAt": before},
                    "t_line": {"columns": {"sku": "text"}},
                }
            },
            read=[("t_line", {"sku": "text"})],
        )
        self.assertEqual(second["tables"]["t_order"]["readAt"], before)
        self.assertTrue(second["tables"]["t_line"].get("readAt"))
        # The file stamp follows this write, and the table read now carries it.
        # Two writes inside the same millisecond legitimately share a stamp, so
        # the assertion is on which stamp the new table got, not on inequality.
        self.assertEqual(second["tables"]["t_line"]["readAt"], second["savedAt"])
        self.assertEqual(first["tables"]["t_order"]["readAt"], before)

    def test_a_cache_written_before_per_table_times_falls_back_to_the_file_stamp(self):
        stamp = "2026-01-02T03:04:05.678Z"
        path = store.catalog_path(self.profile)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            json.dumps({"savedAt": stamp, "tables": {"t_order": {"columns": {"id": "integer"}}}}),
            encoding="utf-8",
        )
        loaded = store.load_catalog(self.profile)
        self.assertIsNotNone(loaded)
        self.assertEqual(store.table_stamp(loaded, "t_order"), stamp)
        self.assertEqual(store.table_stamp(loaded, "unknown_table"), stamp)

    def test_a_table_stamp_wins_over_the_file_stamp(self):
        doc = {
            "savedAt": "2026-01-10T00:00:00.000Z",
            "tables": {"t_order": {"columns": {}, "readAt": "2026-01-01T00:00:00.000Z"}},
        }
        self.assertEqual(store.table_stamp(doc, "T_ORDER"), "2026-01-01T00:00:00.000Z")


class CatalogBySchema(unittest.TestCase):
    """The key is datasource + schema; the old key must keep loading."""

    def setUp(self):
        self.saved = os.environ.get("DB_MCP_RUNTIME")
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name
        self.profile = source()

    def tearDown(self):
        if self.saved is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved
        self.tmp.cleanup()

    def test_two_schemas_are_two_files(self):
        public = store.save_catalog(self.profile, {"tables": {"t_order": {"columns": {}}}}, schema="public")
        sales = store.save_catalog(self.profile, {"tables": {"t_order": {"columns": {}}}}, schema="sales")
        self.assertNotEqual(store.catalog_path(self.profile, "public"), store.catalog_path(self.profile, "sales"))
        self.assertEqual(store.load_catalog(self.profile, "public")["schema"], "public")
        self.assertEqual(store.load_catalog(self.profile, "sales")["schema"], "sales")
        self.assertTrue(public["savedAt"])
        self.assertTrue(sales["savedAt"])

    def test_a_cache_written_before_schemas_were_asked_for_still_loads(self):
        # The file a 1.1.0 install already has: no schema in the name, no schema key.
        path = store.catalog_path(self.profile)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            json.dumps({"savedAt": "2026-01-01T00:00:00.000Z", "tables": {"t_order": {"columns": {}}}}),
            encoding="utf-8",
        )
        loaded = store.load_catalog(self.profile)
        self.assertIsNotNone(loaded, "an old cache must not disappear because a schema is now known")
        self.assertIsNone(loaded.get("schema"))

    def test_a_schema_lookup_falls_back_to_the_schema_free_cache(self):
        store.save_catalog(self.profile, {"tables": {"t_order": {"columns": {"id": "integer"}}}})
        # Asking for a named schema: the plain file is the only thing on disk, and
        # it is still the best local answer rather than "never checked".
        self.assertIsNotNone(store.load_catalog(self.profile, "public"))

    def test_the_configured_schema_names_the_file(self):
        configured = source(config={"schema": "sales"})
        self.assertEqual(store.catalog_schema(configured), "sales")
        self.assertIsNone(store.catalog_schema(source()))

    def test_every_cached_schema_for_one_datasource_can_be_listed(self):
        store.save_catalog(self.profile, {"tables": {"t_order": {"columns": {}}}}, schema="public")
        store.save_catalog(self.profile, {"tables": {"t_order": {"columns": {}}}}, schema="sales")
        store.save_catalog(self.profile, {"tables": {"t_order": {"columns": {}}}})
        found = store.catalog_schemas(self.profile)
        self.assertIn("public", found)
        self.assertIn("sales", found)
        self.assertIn(None, found)

    def test_a_table_key_carries_its_schema_except_for_sqlite(self):
        self.assertEqual(store.catalog_key("sales", "orders"), "sales.orders")
        self.assertEqual(store.catalog_key("sales", "sales.orders"), "sales.orders", "a qualified name is not qualified twice")
        self.assertEqual(store.catalog_key(None, "orders"), "orders")
        self.assertEqual(store.catalog_key("main", "orders", kind="sqlite"), "orders", "SQLite's main is not a usable qualifier")
        self.assertEqual(store.catalog_key("", "orders"), "orders")
        self.assertEqual(store.bare_table("sales.orders"), "orders")
        self.assertEqual(store.bare_table("orders"), "orders")
        self.assertEqual(store.bare_table(""), "")

    def test_a_bare_read_updates_the_schema_qualified_entry_instead_of_adding_a_copy(self):
        doc = store.save_catalog(
            self.profile,
            {"tables": {"sales.orders": {"columns": {"id": "bigint"}}}},
            read=[("orders", {"id": "bigint", "total": "numeric"})],
        )
        self.assertEqual(set(doc["tables"]), {"sales.orders"}, "no bare copy appears beside the qualified entry")
        self.assertEqual(doc["tables"]["sales.orders"]["columns"], {"id": "bigint", "total": "numeric"})
        self.assertTrue(doc["tables"]["sales.orders"].get("readAt"))
        self.assertEqual(store.entry_key(doc["tables"], "sales.orders"), "sales.orders")
        # Two qualified candidates are ambiguous: a bare read does not pick one.
        both = {"sales.orders": {}, "archive.orders": {}}
        self.assertEqual(store.entry_key(both, "orders"), "orders")

    def test_stamp_and_unread_lookups_use_the_bare_table(self):
        doc = store.save_catalog(
            self.profile,
            {
                "tables": {"sales.orders": {"columns": {}}, "archive.orders": {"columns": {}}},
                "unread": ["orders", "customers"],
            },
            read=[("sales.orders", {})],
        )
        self.assertEqual(doc["unread"], ["customers"], "reading a table clears its unread mark under either spelling")
        stamp = doc["tables"]["sales.orders"]["readAt"]
        self.assertEqual(store.table_stamp(doc, "sales.orders"), stamp)
        self.assertEqual(store.table_stamp(doc, "ORDERS"), stamp)


class ConnectHealth(unittest.TestCase):
    """The trail behind the diagnostics page's *Stalled connects* row.

    The writers are abandoned connect threads that finish at whatever pace their
    driver decides, so the interesting property is not the happy path 鈥?it is that
    two of them clearing at once do not resurrect each other's entry.
    """

    def setUp(self):
        self.saved = os.environ.get("DB_MCP_RUNTIME")
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name

    def tearDown(self):
        if self.saved is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved
        self.tmp.cleanup()

    def test_nothing_recorded_reads_as_zero(self):
        self.assertEqual(store.connect_health(), {"abandoned": 0, "unfinished": 0})

    def test_an_abandoned_attempt_is_counted_and_named(self):
        token = store.note_connect_abandoned(10)
        self.assertTrue(token)
        self.assertEqual(store.connect_health(), {"abandoned": 1, "unfinished": 1})

    def test_a_finished_attempt_clears_only_its_own_entry(self):
        first = store.note_connect_abandoned(10)
        second = store.note_connect_abandoned(10)
        store.note_connect_finished(first)
        health = store.connect_health()
        self.assertEqual(health["abandoned"], 2, "the cumulative count keeps both")
        self.assertEqual(health["unfinished"], 1, "only the cleared one is gone")
        store.note_connect_finished(second)
        self.assertEqual(store.connect_health()["unfinished"], 0)

    def test_two_threads_finishing_at_once_do_not_resurrect_an_entry(self):
        # The first version wrote without a lock: both threads read the same
        # document, and the later write put the other one's token back.
        import threading

        tokens = [store.note_connect_abandoned(10) for _ in range(12)]
        gate = threading.Event()
        workers = [
            threading.Thread(target=lambda item=item: (gate.wait(), store.note_connect_finished(item)))
            for item in tokens
        ]
        for worker in workers:
            worker.start()
        gate.set()
        for worker in workers:
            worker.join(5)
        self.assertEqual(store.connect_health()["unfinished"], 0)

    def test_an_entry_older_than_the_cutoff_is_dropped_when_read(self):
        # An attempt that outlived an MCP restart would never clear itself, so a
        # stale entry is dropped instead of counting forever.
        token = store.note_connect_abandoned(10)
        path = store.connect_health_path()
        doc = json.loads(path.read_text(encoding="utf-8"))
        doc["pending"][token]["at"] = "2020-01-01T00:00:00.000Z"
        path.write_text(json.dumps(doc), encoding="utf-8")
        self.assertEqual(store.connect_health()["unfinished"], 0)
        self.assertEqual(store.connect_health()["abandoned"], 1, "the total is history, not state")

    def test_a_finished_token_that_was_never_recorded_is_harmless(self):
        store.note_connect_finished(None)
        store.note_connect_finished("c_neverexisted")
        self.assertEqual(store.connect_health(), {"abandoned": 0, "unfinished": 0})

    def test_the_file_carries_no_address_or_user(self):
        store.note_connect_abandoned(10)
        text = store.connect_health_path().read_text(encoding="utf-8")
        for secret in ("password", "host", "user", "port"):
            self.assertNotIn(secret, text.lower(), f"{secret!r} must not be written down")

    # --- the cleanup story: a dead process must not warn forever ----------- #

    def _dead_pid(self) -> int:
        """A pid the system has just finished running, so it cannot come back."""
        import subprocess

        child = subprocess.Popen([sys.executable, "-c", "pass"])
        child.wait(30)
        return child.pid

    def test_an_entry_left_by_a_dead_process_is_dropped_on_read(self):
        # This is what keeps the diagnostics page from warning forever: the
        # process that recorded the entry cannot clear it, because it died.
        token = store.note_connect_abandoned(10, "gone")
        path = store.connect_health_path()
        doc = json.loads(path.read_text(encoding="utf-8"))
        doc["pending"][token]["pid"] = self._dead_pid()
        doc["pending"][token]["at"] = store._stamp()  # well inside the TTL
        path.write_text(json.dumps(doc), encoding="utf-8")
        health = store.connect_health()
        self.assertEqual(health["unfinished"], 0, "a dead process's entry is not live state")
        self.assertEqual(health["abandoned"], 1, "but it did happen, so the total stays")
        self.assertEqual(store.connect_attempts_for("gone"), 0)

    def test_an_entry_from_a_live_process_inside_the_ttl_is_kept(self):
        token = store.note_connect_abandoned(10, "live")
        doc = json.loads(store.connect_health_path().read_text(encoding="utf-8"))
        doc["pending"][token]["pid"] = os.getpid()
        store.connect_health_path().write_text(json.dumps(doc), encoding="utf-8")
        self.assertEqual(store.connect_health()["unfinished"], 1)
        self.assertEqual(store.connect_attempts_for("live"), 1)

    def test_a_live_pid_older_than_the_ttl_is_dropped_anyway(self):
        # A pid the system has reused for an unrelated process answers "alive",
        # so the age is the only thing that can retire the entry.
        token = store.note_connect_abandoned(10, "reused")
        doc = json.loads(store.connect_health_path().read_text(encoding="utf-8"))
        doc["pending"][token]["pid"] = os.getpid()
        doc["pending"][token]["at"] = "2020-01-01T00:00:00.000Z"
        store.connect_health_path().write_text(json.dumps(doc), encoding="utf-8")
        self.assertEqual(store.connect_health()["unfinished"], 0)
        self.assertEqual(store.connect_attempts_for("reused"), 0)

    # --- telling "gone" apart from "not allowed to ask" -------------------- #
    #
    # The two answers look alike from the outside: a failed probe. But only one of
    # them is evidence that the writer is gone. A pid we are not allowed to open is
    # a live process on the other side of an access check, and dropping its entry
    # would hide a stalled connect that is still holding a socket.
    #
    # The per-platform halves are called directly: switching `os.name` to reach the
    # other branch would change how `pathlib` builds paths, and the temporary
    # runtime directory is a Path.

    def test_a_windows_probe_that_is_denied_permission_counts_as_alive(self):
        """OpenProcess failing with access-denied is not "no such process"."""

        class FakeKernel32:
            """Enough of kernel32 for the probe: the process is there, but not ours."""

            def OpenProcess(self, access, inherit, pid):  # noqa: N802 - the Win32 name
                # Win32 reports "the process exists but you may not open it" as a
                # null handle with ERROR_ACCESS_DENIED as the last error.
                return 0

        self.assertTrue(
            store._pid_alive_windows(4242, kernel32=FakeKernel32(), last_error=lambda: 5),
            "denied is not dead",
        )

    def test_a_windows_probe_that_says_the_process_does_not_exist_counts_as_dead(self):
        """ERROR_INVALID_PARAMETER is Win32's "no process with that id"."""

        class FakeKernel32:
            def OpenProcess(self, access, inherit, pid):  # noqa: N802
                return 0

        self.assertFalse(
            store._pid_alive_windows(4243, kernel32=FakeKernel32(), last_error=lambda: 87),
            "an id nobody has is dead",
        )

    def test_a_windows_probe_with_an_unreadable_error_counts_as_alive(self):
        # Anything we do not recognise is treated as "probably alive": the entry is
        # retired by its age anyway, and a wrong "dead" hides a real stalled connect.
        class FakeKernel32:
            def OpenProcess(self, access, inherit, pid):  # noqa: N802
                return 0

        self.assertTrue(
            store._pid_alive_windows(4247, kernel32=FakeKernel32(), last_error=lambda: 1234)
        )

    def test_the_windows_probe_never_asks_the_library_for_the_error(self):
        """The default reader is `ctypes.get_last_error`, not `kernel32.GetLastError`.

        `GetLastError` is a function like any other, so calling it through ctypes
        can overwrite the very value it reports. The probe therefore takes the code
        from ctypes' own saved copy. A kernel object that has no `GetLastError` at
        all proves the default path never reaches for it — which is exactly what the
        old convention did, and what this test fails on.
        """
        if os.name != "nt":
            self.skipTest("ctypes.get_last_error only exists on Windows")
        import ctypes

        saved = ctypes.get_last_error
        ctypes.get_last_error = lambda: 5  # access denied: the process exists
        self.addCleanup(setattr, ctypes, "get_last_error", saved)

        class BareKernel32:
            """Only what the probe may touch: no GetLastError, on purpose."""

            def OpenProcess(self, access, inherit, pid):  # noqa: N802
                return 0

        self.assertTrue(store._pid_alive_windows(4249, kernel32=BareKernel32()))

    def test_the_loaded_kernel32_is_cached_and_declares_its_handle_types(self):
        if os.name != "nt":
            self.skipTest("kernel32 only exists on Windows")
        first = store._load_kernel32()
        self.assertIs(first, store._load_kernel32(), "loaded once, not per probe")
        import ctypes

        self.assertIs(
            first.OpenProcess.restype,
            ctypes.c_void_p,
            "a HANDLE is a pointer; the default c_int would truncate it",
        )

    def test_a_posix_probe_that_is_denied_permission_counts_as_alive(self):
        import errno

        def denied(pid, signal):
            raise PermissionError(errno.EPERM, "operation not permitted")

        self.assertTrue(store._pid_alive_posix(4244, kill=denied), "someone else's process is still a process")

    def test_a_posix_probe_that_has_no_such_process_counts_as_dead(self):
        def missing(pid, signal):
            raise ProcessLookupError(3, "no such process")

        self.assertFalse(store._pid_alive_posix(4245, kill=missing))

    # --- the same two answers, on a real Windows ---------------------------- #
    #
    # The injected kernel32 above proves the branch; these prove the wiring: the
    # real WinDLL, the real error code, the real handle. They are the ones that
    # would have caught `windll.kernel32` being loaded without `use_last_error`.

    def test_a_real_windows_process_we_may_not_open_counts_as_alive(self):
        if os.name != "nt":
            self.skipTest("OpenProcess only exists on Windows")
        # pid 4 is the System process: it always exists, and an ordinary account may
        # not open it, so OpenProcess answers ERROR_ACCESS_DENIED (5). An elevated
        # account may be allowed through instead. Either way the answer is "alive",
        # and asserting that — rather than skipping when the denial does not happen —
        # keeps the branch covered on an admin runner too.
        import ctypes

        kernel32 = store._load_kernel32()
        ctypes.set_last_error(0)
        kernel32.OpenProcess(0x1000, False, 4)
        refusal = ctypes.get_last_error()
        self.assertIn(refusal, (0, 5), "opened, or refused for lack of permission")
        self.assertTrue(store._pid_alive(4), "a process we may not open is still a process")

    def test_a_real_windows_pid_nobody_has_counts_as_dead(self):
        if os.name != "nt":
            self.skipTest("OpenProcess only exists on Windows")
        # Above any plausible pid: Win32 answers ERROR_INVALID_PARAMETER (87).
        self.assertFalse(store._pid_alive(0x7FFFFFF0), "an id nobody has is dead")

    def test_a_real_windows_process_that_is_running_counts_as_alive(self):
        if os.name != "nt":
            self.skipTest("OpenProcess only exists on Windows")
        self.assertTrue(store._pid_alive(os.getpid()), "our own process is running")

    def test_an_entry_from_a_process_we_may_not_open_is_kept(self):
        """The end-to-end reason item 2 matters: a denied probe must not retire it."""

        saved = store._pid_alive

        def denied(pid):
            return store._pid_alive_posix(pid, kill=lambda p, s: (_ for _ in ()).throw(PermissionError(1, "denied")))

        store._pid_alive = denied
        self.addCleanup(setattr, store, "_pid_alive", saved)
        try:
            token = store.note_connect_abandoned(10, "not-ours")
            doc = json.loads(store.connect_health_path().read_text(encoding="utf-8"))
            doc["pending"][token]["pid"] = 4246
            doc["pending"][token]["at"] = store._stamp()
            store.connect_health_path().write_text(json.dumps(doc), encoding="utf-8")
            self.assertEqual(store.connect_health()["unfinished"], 1, "not ours is not gone")
            self.assertEqual(store.connect_attempts_for("not-ours"), 1)
        finally:
            store._pid_alive = saved

    # --- the write story: two processes, no lost update -------------------- #

    def test_two_processes_alternating_writes_lose_no_update(self):
        """The MCP server and a `bundle_cli.py` child write the same file.

        A read-modify-write with no cross-process lock loses exactly one update per
        overlap: both read the same document, both add their own entry, and the
        later writer puts the other one's entry back to how it was. The child here
        is a real second process, not a thread, because that is the only way the
        process lock is exercised at all.
        """
        import subprocess
        import textwrap

        script = textwrap.dedent(
            """
            import sys
            sys.path.insert(0, sys.argv[1])
            import store
            for _ in range(12):
                store.note_connect_abandoned(5, "child")
            print(store.connect_health()["unfinished"])
            """
        )
        # Interleave: the parent writes one, the child writes its twelve, the
        # parent writes the rest. The child is held to a start so the writes do
        # overlap rather than run one after the other.
        store.note_connect_abandoned(5, "parent")
        child = subprocess.Popen(
            [sys.executable, "-c", script, str(PACKAGE / "server")],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env={**os.environ, "DB_MCP_RUNTIME": self.tmp.name},
        )
        for _ in range(12):
            store.note_connect_abandoned(5, "parent")
        out, err = child.communicate(timeout=60)
        self.assertEqual(child.returncode, 0, err[-600:])
        # The cumulative count is the witness: it is read, incremented and written
        # on every call, so a lost update shows up as a number below 25.
        self.assertEqual(store.connect_health()["abandoned"], 25, "the parent's 13 plus the child's 12")
        # And the child's twelve are now dead state, not live state — its process
        # ended, which is exactly the cleanup the diagnostics page depends on.
        self.assertEqual(store.connect_health()["unfinished"], 13)
        self.assertEqual(store.connect_attempts_for("parent"), 13)
        self.assertEqual(store.connect_attempts_for("child"), 0, "a dead writer's entries are gone")

    def test_the_document_is_replaced_not_truncated(self):
        # Written to a sibling temp file and renamed, so a reader in the panel can
        # never see half a document. No temp file may be left behind either.
        store.note_connect_abandoned(10, "shop")
        json.loads(store.connect_health_path().read_text(encoding="utf-8"))
        leftovers = [item.name for item in Path(self.tmp.name).iterdir() if item.name.endswith(".tmp")]
        self.assertEqual(leftovers, [], "the temp file is renamed, not left behind")

    def test_attempts_are_counted_per_datasource(self):
        # The cap is per source: one stalled host must not use up the budget a
        # different host needs. `None` is its own bucket (a source we could not name).
        store.note_connect_abandoned(10, "alpha")
        store.note_connect_abandoned(10, "alpha")
        store.note_connect_abandoned(10, "beta")
        store.note_connect_abandoned(10, None)
        self.assertEqual(store.connect_attempts_for("alpha"), 2)
        self.assertEqual(store.connect_attempts_for("beta"), 1)
        self.assertEqual(store.connect_attempts_for(None), 1)
        self.assertEqual(store.connect_attempts_for("gamma"), 0)


class NoDefaultSource(unittest.TestCase):
    """`store.resolve(None)` never guesses between sources.

    Two properties matter. A single configured source stays usable without
    naming it, so the common one-source install keeps working and no existing
    caller breaks. With several, a call that names none is refused rather than
    landing on whichever entry happens to be first — and a leftover `isDefault`
    from an older registry must NOT quietly restore the old behaviour, because
    that is exactly the flag an upgrade would leave behind.
    """

    def setUp(self):
        self.saved = os.environ.get("DB_MCP_RUNTIME")
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name

    def tearDown(self):
        if self.saved is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved
        self.tmp.cleanup()

    def register(self, *sources) -> None:
        (Path(self.tmp.name) / "datasources.json").write_text(
            json.dumps({"schemaVersion": 1, "datasources": list(sources)}), encoding="utf-8"
        )

    def test_one_source_may_be_omitted(self):
        self.register(source("shop", name="Shop"))
        profile, _secrets = store.resolve(None)
        self.assertEqual(profile["id"], "shop")

    def test_an_empty_string_counts_as_omitted(self):
        self.register(source("shop", name="Shop"))
        profile, _secrets = store.resolve("   ")
        self.assertEqual(profile["id"], "shop", "a blank name is a name nobody typed")

    def test_several_sources_refuse_a_call_that_names_none(self):
        self.register(source("shop", name="Shop"), source("reporting", name="Reporting"))
        with self.assertRaises(store.StoreError) as caught:
            store.resolve(None)
        error = caught.exception
        self.assertEqual(error.code, "user_error")
        self.assertIn("did not name a datasource", error.message)
        self.assertIn("2 are configured", error.message)
        # The hint is what the agent turns into a question, so both ids must be in it.
        self.assertIn("shop", error.hint or "")
        self.assertIn("reporting", error.hint or "")

    def test_a_leftover_isDefault_does_not_pick_one(self):
        # A registry written by an older version still carries the flag. If it
        # were honoured, the upgrade would silently keep sending every unnamed
        # call to that one source — the behaviour this change removes.
        self.register(
            source("shop", name="Shop", isDefault=False),
            source("reporting", name="Reporting", isDefault=True),
        )
        with self.assertRaises(store.StoreError) as caught:
            store.resolve(None)
        self.assertEqual(caught.exception.code, "user_error")

    def test_a_name_still_resolves_by_id_and_by_name(self):
        self.register(source("shop", name="Shop"), source("reporting", name="Reporting"))
        self.assertEqual(store.resolve("reporting")[0]["id"], "reporting")
        self.assertEqual(store.resolve("SHOP")[0]["id"], "shop", "the display name is looked up case-folded")

    def test_an_unknown_name_lists_the_known_ones(self):
        self.register(source("shop", name="Shop"), source("reporting", name="Reporting"))
        with self.assertRaises(store.StoreError) as caught:
            store.resolve("warehouse")
        self.assertEqual(caught.exception.code, "user_error")
        self.assertIn("unknown datasource: warehouse", caught.exception.message)
        self.assertIn("shop", caught.exception.hint or "")

    def test_an_empty_registry_says_there_is_nothing(self):
        self.register()
        with self.assertRaises(store.StoreError) as caught:
            store.resolve(None)
        self.assertIn("no datasource is configured yet", caught.exception.message)


class LockedWrites(unittest.TestCase):
    """A read-modify-write must survive two Python processes, not just two threads.

    The tools used to run one at a time, so a thread lock was enough. Once they
    were handed to a worker thread the lock had to be reentrant, and once both
    MCP transports are in play there are two separate Python processes over one
    runtime directory — the Host's stdio child and the `--http` server. Threads
    alone then lose writes silently: 240 concurrent `propose_relation` calls
    split across the two processes left 193 edges on disk on a live install.
    """

    WRITER = """
import json
import sys

sys.path.insert(0, sys.argv[1])

import store

target = store.runtime_dir() / "shared.json"
tag = sys.argv[2]
for _ in range(int(sys.argv[3])):
    with store.document_lock(target):
        try:
            document = json.loads(target.read_text(encoding="utf-8"))
        except FileNotFoundError:
            document = {"items": []}
        document["items"].append(tag)
        store.write_document(target, document)
"""

    def setUp(self):
        self.saved = os.environ.get("DB_MCP_RUNTIME")
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name
        self.target = Path(self.tmp.name) / "shared.json"

    def tearDown(self):
        if self.saved is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved
        self.tmp.cleanup()

    def run_writers(self, processes: int, per_process: int) -> list:
        jobs = [
            subprocess.Popen(
                [sys.executable, "-c", self.WRITER, str(PACKAGE / "server"), f"p{index}", str(per_process)],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            for index in range(processes)
        ]
        for job in jobs:
            out, err = job.communicate(timeout=120)
            self.assertEqual(job.returncode, 0, f"a writer failed: {err or out}")

    def test_the_lock_file_sits_beside_the_document(self):
        self.assertEqual(store.document_lock_path(self.target), Path(f"{self.target}.lock"))

    def test_nothing_is_lost_when_two_processes_rewrite_one_document(self):
        processes, per_process = 4, 40
        self.run_writers(processes, per_process)
        document = json.loads(self.target.read_text(encoding="utf-8"))
        self.assertEqual(
            len(document["items"]),
            processes * per_process,
            "every read-modify-write landed; a lost one means only threads were locked",
        )

    def test_the_file_lock_is_released_so_the_next_writer_gets_it(self):
        # A lock left held would show up as the last writer hanging, so the
        # assertion is simply that two rounds finish at all — plus that the
        # document reached its expected size both times.
        self.run_writers(2, 5)
        self.run_writers(2, 5)
        document = json.loads(self.target.read_text(encoding="utf-8"))
        self.assertEqual(len(document["items"]), 20)

    def test_no_temporary_file_survives_the_burst(self):
        self.run_writers(3, 6)
        leftovers = [item.name for item in Path(self.tmp.name).iterdir() if item.name.endswith(".tmp")]
        self.assertEqual(leftovers, [], "each write renames its temp file into place")

    def test_nesting_the_lock_does_not_deadlock(self):
        # `write_document` takes the same lock the caller already holds, so the
        # pair has to behave as one reentrant lock. A deadlock would hang here
        # rather than fail, hence the thread with a deadline.
        finished = []

        def hold_twice():
            with store.document_lock(self.target):
                with store.document_lock(self.target):
                    store.write_document(self.target, {"items": ["nested"]})
            finished.append(True)

        worker = threading.Thread(target=hold_twice, daemon=True)
        worker.start()
        worker.join(timeout=20)
        self.assertTrue(finished, "the inner take waited on the lock this thread already held")
        self.assertEqual(json.loads(self.target.read_text(encoding="utf-8"))["items"], ["nested"])

    def test_a_lock_file_that_cannot_be_opened_does_not_stop_the_write(self):
        # The atomic replace is what keeps a torn document off disk; a lock the
        # filesystem refuses must degrade to "unlocked", never to a failed call.
        ran = []
        with unittest.mock.patch.object(Path, "open", side_effect=OSError("nope")):
            with store.file_lock(self.target):
                ran.append(True)
        self.assertEqual(ran, [True], "the body still runs without the lock")


class ByteOrderMarks(unittest.TestCase):
    """A settings file written by a Windows editor still has to be read.

    PowerShell 5.1 and several editors write a UTF-8 byte-order mark without
    asking. `json.loads` refuses the text that follows it, so a file that looks
    perfect in an editor used to read as corrupt — and "corrupt" means every
    setting in it is silently ignored, which is how a hand-typed statement limit
    would appear to be saved and do nothing.
    """

    def setUp(self):
        self.saved = os.environ.get("DB_MCP_RUNTIME")
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["DB_MCP_RUNTIME"] = self.tmp.name
        store._settings_cache = None

    def tearDown(self):
        store._settings_cache = None
        if self.saved is None:
            os.environ.pop("DB_MCP_RUNTIME", None)
        else:
            os.environ["DB_MCP_RUNTIME"] = self.saved
        self.tmp.cleanup()

    def write(self, body: str, prepend_bom: bool) -> Path:
        path = Path(self.tmp.name) / "settings.json"
        text = ("\ufeff" + body) if prepend_bom else body
        path.write_text(text, encoding="utf-8")
        return path

    def test_a_bom_does_not_hide_the_settings(self):
        self.write('{"statementTimeoutMs": 600000}', prepend_bom=True)
        self.assertEqual(store.load_settings().get("statementTimeoutMs"), 600000)
        self.assertEqual(store.settings_state(), "ok")

    def test_a_file_without_a_bom_reads_the_same(self):
        self.write('{"statementTimeoutMs": 600000}', prepend_bom=False)
        self.assertEqual(store.load_settings().get("statementTimeoutMs"), 600000)
        self.assertEqual(store.settings_state(), "ok")

    def test_other_documents_tolerate_a_bom_too(self):
        path = Path(self.tmp.name) / "datasources.json"
        path.write_text('\ufeff{"schemaVersion": 1, "datasources": []}', encoding="utf-8")
        self.assertEqual(store.load_registry().get("datasources"), [])

    def test_a_bom_in_front_of_broken_json_is_still_corrupt(self):
        self.write("{ nope", prepend_bom=True)
        self.assertEqual(store.load_settings(), {})
        self.assertEqual(store.settings_state(), "corrupt", "a BOM must not turn a broken file into a crash")


if __name__ == "__main__":
    sys.exit(unittest.main(verbosity=2))
