# Development

How the repository is put together, how to iterate on it without restarting DSH
every time, and how a release happens.

## Layout

```
index.js            Cordis entry: routes only, plus the cache-busting import of src/host.js
src/host.js         Host half: registry, DBeaver import, probes, settings, audit, MCP bridge wiring
src/mcp.js          minimal MCP client over stdio (newline-delimited JSON-RPC)
src/secretbox.js    AES-256-GCM envelopes for secrets.json, plus the secret.key file
src/tools.js        spawns the Python server, publishes its tools on the host tools service
src/skill.js        the skill provider: reads skills/ and registers it on the host skills service
src/cli.js          the standalone-page command line (dsh-db-mcp ui)
bin/dsh-db-mcp.js   the npm bin shim that hands over to src/cli.js
skills/             the bundled db-relations-from-code skill: SKILL.md plus references/
client.js           browser half, generated from client.parts/ — do not edit directly
client.parts/       source of client.js: header, DICT, CSS, then the components
dev/build-client.mjs concatenates the parts back into client.js (and checks freshness)
ui/                 the standalone page: server.mjs, shell.html/js/css, assets/ (React copies)
locale/{en,zh}.json package metadata (title/description) shown by the plugin card
server/main.py      FastMCP server: twenty-one tools
server/engines.py   per-engine connect / introspect / query / DDL
server/store.py     reads the registry written by the Host
server/aggregate.py the multi-source fan-out behind execute_sql_many: resolve, gate, merge
server/relations.py the relation graph: edges, discovery, proposals, conditions
server/scenes.py    saved table sets, stages, aliases and the alias preview
server/tracing.py   the trace walker over confirmed and trusted edges
server/mining.py    joins mined out of the audit log
server/audit.py     reads and appends logs/audit.jsonl
server/bundle.py    the shareable relation-graph bundle: export, preview, import
server/bundle_cli.py the bundle command line behind the bin shim
server/writes.py    write guard: refuses DDL unless the source's allowDdl switch is on
server/secretbox.py opens the envelopes written by src/secretbox.js
server/catalog-limits.json default timeouts for the catalog listing
samples/            the gauss-sample SQL used by the docs and the manual test
cordis.patch.yml    one Loader row with id "db-mcp"
dev/                test suites and the version bump script
dev/fixtures/       small JSON payloads a browser pass renders (checked, so it can be repeated)
docs/               this documentation
asset/              screenshots and diagram exports used by the READMEs
```

The package ships `index.js`, `src/*.js`, `bin/*.js`, `client.js`, `ui/*.mjs`, `ui/*.js`,
`ui/*.html`, `ui/*.css`, `ui/assets/*`, `locale/*.json`, `icon.svg`,
`icon.png` (the same artwork as a raster copy; the svg stays the manifest icon),
`cordis.patch.yml`, `server/*.py`, `server/*.json`, `server/requirements.txt`,
`docs/*.md`, both READMEs and the license. It also ships `skills/`: the skill body is a
file the installed package reads at run time, so it has to be in the tarball rather than
only in this checkout. `skills/*/evals/` stays out — those fixtures drive this
repository's own scoring runs, not the shipped skill.

`client.parts/`, `dev/` and `samples/` stay out of the tarball: the browser
loads the generated `client.js` alone (DSH cannot resolve sibling relative requires),
so edit a part, run `node dev/build-client.mjs`, and commit both the part and the
regenerated file. `asset/` and `docs/*.drawio` stay out of the npm tarball on
purpose: they are read from the repository (the READMEs link them over `raw.githubusercontent.com`).

## Architecture diagrams

`docs/architecture.drawio` holds three pages — the file layout, the call graph and the
runtime picture. The call graph and the runtime page are also exported to
`asset/architecture-calls.png` and `asset/architecture-runtime.png` for places that
cannot render draw.io. Line numbers and file sizes inside the diagrams are the ones
measured in this checkout, so refresh them when a release moves those functions: open
the file, edit the labels, re-export the PNGs.

![Call graph: panel route, agent tool route, startup and hot reload](../asset/architecture-calls.png)

![Runtime picture: browser, Host, Python child, runtime files and outside MCP clients](../asset/architecture-runtime.png)

`docs/architecture.drawio` is the living file: it describes the code as it is now and
is what the READMEs link. The release decks beside it are frozen snapshots —
`architecture-1.0.0.drawio` (two pages: the picture at 1.0.0 with ten tools, and the
comparison against a plain MCP database tool) and `architecture-3.0.0.drawio` (three
pages: the picture at 3.0.0 with 21 tools plus `session_scope`, the difference between
the three stages, and tracing a value along the graph). They are kept because they are
the only record of what each release actually promised, and a deck that keeps being
edited to match `main` stops answering that. Nothing links them except this paragraph,
on purpose: they are reference material for reading a past release, not an introduction
to the current one.

`docs/audit-pagination.drawio` is the same kind of record, one decision deep: it sets
the pager the audit card was rebuilt to against the "Previous / Next only" strip it
replaced, and states the four rules the three reference implementations (Ant Design,
Carbon, GitHub) agree on — the current page is a filled label that cannot be clicked,
the first and last page always show with one either side of the current one, a gap
folds to `…` only when it hides two or more pages, and both ends stop rather than wrap.
The implementation lives in `AuditPager` in `client.parts/app.js`; the diagram is the
argument for how it is shaped, not a picture of the code, so it does not need refreshing
when the code moves.

## Hot reload

The Cordis Loader imports a plugin entry **once per process**, so editing
`index.js` needs a DSH restart. Everything else is deliberately reloadable:

- `index.js` only registers two routes and imports `./src/host.js?v=<n>`, so
  `POST /plugins/db-mcp/api/reload` re-imports the whole Host half.
- `src/host.js` and `src/tools.js` propagate the same generation string to their own
  imports (`new URL(import.meta.url).searchParams.get('v')`), otherwise Node's module
  cache would keep returning the old copies of the inner files.
- The Python server is a child process: `POST /mcp/restart` (or the **Restart MCP**
  button) replaces it. Tool registrations stay in place — disposing and re-registering
  them makes the agent's tool catalog go stale and report `unknown tool`.

A profile that links this directory (`dsh plugin --profile desktop add <path>`)
reflects edits immediately; one installed from npm needs a release.

## Tests

```sh
npm test              # everything below
npm run test:ci       # the subset CI runs: no database, no network
node dev/build-client.mjs        # rebuild client.js from client.parts/
node dev/build-client.mjs --check # fail if the committed client.js is stale
npm run test:mcp      # real Python server, real SQLite; Oracle when its container is up
npm run test:engines  # the Python suites: engines.py, writes.py and secretbox.py
npm run test:audit-entries # one audit line per entry point, three real Python processes
npm run test:password-target # a password never follows a connection it was not meant for
npm run test:setup-stream # `setup` streams pip's output while it runs, and stops a run past its budget
npm run test:manual-probe # only the panel's own press skips the retry window
npm run test:ui-server # the standalone page: token, Host, Origin, one port, one instance
npm run test:cli      # the dsh-db-mcp command line, offline
npm run test:manual   # the two offline probes' --self-check verdict rules
npm run test:skill    # the bundled skill: frontmatter, provider contract, host registration
npm run test:docs     # fenced blocks, table widths and relative links in the docs
npm run test:changelog # the changelog's structure and its per-version sections
```

| Suite | Covers |
| ----- | ------ |
| `dev/build-client.mjs --check` | `client.js` matches the concatenation of `client.parts/*.js` (run first in both `npm test` and `test:ci`) |
| `dev/engines.test.mjs` + `engines.test.py` | commit/rollback and `affectedRows` contract of `execute_sql`, the openGauss plumbing (host list, IRI escaping, the `ssl.wrap_socket` shim), the pre-12c Oracle catalogue fallback and the `infra_error` paths, no database needed |
| `dev/writes.test.py` | the write guard: statement splitting, the DDL opt-in switch, reads and row writes always passing |
| `dev/secretbox.test.py` | the envelope reader: key file, round trips, aad mismatch, plaintext fallback |
| `dev/selftest.mjs` | mounts `src/host.js` on a throwaway port: registry, validation, groups, bulk, schema route, DBeaver scan against a DBeaver home the suite writes itself, probes |
| `dev/infra.test.mjs` | the test infrastructure itself: a `--dir=` run of `selftest.mjs` writes to that path rather than to a folder named after the flag, the shared limit file is the one both readers use, every file in a shipped directory is matched by `files` (so a new `server/*.json` cannot be left out of the tarball), and the port list in `dev/port.mjs` is re-measured against the running Node in both directions |
| `dev/port.test.mjs` | `dev/port.mjs`: the retry in `listenForFetch` drops a refused port and asks again, running out of rounds rejects instead of hanging or leaving a listener behind, the seventeen refused ports inside the Windows dynamic range are on the list while the numbers Node accepts are not, and a port this OS cannot bind is still listed when Node refuses it |
| `dev/shims.test.mjs` | mounts `index.js`, checks both routes, `/reload`, tool publication, and that `package.json` has no BOM |
| `dev/skill.test.mjs` | the bundled `db-relations-from-code` skill: the frontmatter parser (flat keys, a folded value joined back together, CRLF, an unclosed block, a file with none), that the shipped `SKILL.md` parses into a name and a description the registry will accept, and the provider contract — one candidate, rank 600 so a local copy wins, `provider` equal to the registered name, `path` and `resourceBase` both pointing at the shipped directory so `references/entry-points.md` resolves, `get()` returning the body with the frontmatter stripped. A broken file (no description, an empty body, an invalid name) yields nothing rather than throwing, because a throw in `list()` would fail the whole skill catalog. It also mounts `index.js` twice: on a host with a `skills` service it registers a provider that serves the shipped skill while the panel routes still register, and on a host without one the panel still mounts and the skill request simply goes unanswered |
| `dev/parse.test.mjs` | the connection-string parser (DSN, JDBC, TNS, SID, paths) |
| `dev/render.test.mjs` | components rendered with a stub React: tab bar, form fields, list, bulk bar, breadcrumbs |
| `dev/tool-groups.test.mjs` | every published tool lands in exactly one `TOOL_GROUPS` entry: the leftover bucket is empty for the real catalog, a tool added to the server but not to the groups is caught instead of silently disappearing from the tools card, a group counts only the tools that are on, and a group whose members are all unpublished is dropped |
| `dev/i18n.test.mjs` | en/zh key parity, no dead keys, no stray copy outside the dictionaries |
| `dev/schema-listing.test.mjs` | the structure reply carries every schema of the catalogue, not just the ones whose tables survived the 500-table cut — a pure function on the Host side, so no database is needed |
| `dev/scope.test.mjs` | a conversation pinned to a subset of sources: the Host refuses an out-of-scope identifier before the call leaves, including a shard named by the multi-source fan-out, and the wording is the one the single-`datasource` path has always produced |
| `dev/p5.test.mjs` | settings, audit rotation, Python environment discovery |
| `dev/mcp.test.mjs` | real stdio handshake, every published tool, read-only refusal, login failures |
| `dev/audit-entries.test.mjs` | the audit contract per entry point: an outside stdio child and the HTTP-style child both write their own line, and DSH's own stdio child (started without `DB_MCP_AUDIT`) writes none, so a call can never be logged twice |
| `dev/password-target.test.mjs` | a stored password belongs to one connection: a save that changes engine, host, port, database or user deletes the envelope from `secrets.json` and reports `cleared`/`moved`/`needsPassword`, a password sent with that save is the one stored, and the probe is handed the typed password rather than the stored one. It asserts both halves — the file on disk and the password that reaches a recording `remote` — because a fix that only stopped writing the envelope would still send it on the next test |
| `dev/target-change-permissions.test.mjs` | write access belongs to one connection the way the password does: pointing a writable source at another host, database or account drops `readOnly: false` and `allowDdl: true` instead of carrying them to a target nobody has looked at. Every case saves through `POST /datasources/save` in both modes (the DSH panel and the standalone page), because that route is what the panel, the page and the CLI all use |
| `dev/setup-stream.test.mjs` | `setup` says what it is doing while it runs: pip's lines reach the console while the child is still alive rather than after it exits, a run past its budget is stopped instead of waited on, and a failure hands back the line that names the problem rather than the tail of the chatter |
| `dev/ui-server.test.mjs` | the standalone page in `ui/server.mjs`, run as a real process and over real HTTP: it refuses to start without an explicit runtime directory (no silent fallback to the one you actually use), a request without a session token is refused including `GET`, a ticket is good once, a wrong `Host` is refused outright while a missing `Origin` is refused for writes, the DSH-only routes answer `404 dsh_only`, only one port is listening, a second `ui` on the same directory is refused while a dead process's record is not, and the page's two `/mcp/call`s leave exactly two audit lines |
| `dev/cli.test.mjs` | the `dsh-db-mcp` command line with no DSH and no network: argument parsing, `client-config --print` and the launcher it writes, TOML and JSON merging into a fake home, and `mcp` failing loudly with an empty stdout when the venv is missing. It also asserts the *shape* of what is left: every retired command (`add`, `list`, `edit`, `remove`, `import`, `test`, `allow-write`, `read-only`, `allow-ddl`, `audit`) exits 2 as `unknown command: <word>` followed by the help text, and an old whole line (`add --kind postgres …`, `list --json`, `audit --limit 5`) is answered about the command rather than about a flag inside it, an unknown flag is refused without echoing its value, a flag belonging to another command names its owner, and a surplus positional word is refused before the runtime is opened. The launcher cases **run** the generated script against stand-in Node installations (`node.exe` copied into a directory, so `process.execPath` points somewhere of the test's choosing) covering all three install modes, two directories of the same major version, a custom `npm_config_prefix`, a stale pointer, a missing tree, an override that points nowhere and an `npx` path — and one case puts the real `src/cli.js` behind the handoff, because a launcher that resolves the right directory and then reaches a program which does nothing is a failure no path assertion catches |
| `dev/shortcut.test.mjs` | the desktop entry `setup` leaves behind, without needing a desktop: `shortcutPlan` on Windows, macOS and Linux (where the file goes, what the macOS script and the Linux `.desktop` entry contain, how paths are quoted for each shell, the `.lnk` target/arguments/working directory/icon/description, an unsupported platform), and `createDesktopShortcut` — PowerShell is driven through a stand-in for every failure it can report and through the real one on Windows, where the `.lnk` is written with a runtime directory containing spaces and Chinese characters and read back field by field through `IShellLinkW`, the Unicode shell interface (`WScript.Shell` would mangle that directory into question marks on a code page that is not Chinese); macOS and Linux are written to a temporary directory with the permissions asserted. It also proves the desktop lookup: the Windows path asks PowerShell, macOS uses `~/Desktop` only when it exists, Linux asks `xdg-user-dir` then `XDG_DESKTOP_DIR` and never accepts the home directory itself as a desktop |
| `dev/manual.test.mjs` | the two offline probes' verdict rules: `catalog-smoke.py --self-check` over its four recorded summaries (nothing read, fewer than asked, one table failed, all read) and `catalog-blackhole.py --self-check` over its three (raised, returned without timing out, reached the deadline). Exit code and case count are both asserted, so a rule that stops covering a case fails here. No database, no socket, no driver import |
| `dev/docs.check.mjs` | balanced code fences, table column counts, relative links and headings in every Markdown file |
| `dev/runtimedir.test.py` | the guard in `dev/runtimedir.py`: which runtime directories a suite will accept, that the plugin's own `~/.dsh/db-mcp` is refused with exit code 2 **before** any test runs, and that every other `dev/*.test.py` calls the guard at import time — a suite added without it fails here |
| `dev/changelog.mjs` | the changelog's structure: one dated section per released version, newest first, each with a link target |

Suites that need external services skip rather than fail: `mcp.test.mjs` looks for a
registered Oracle source and probes its port, reporting a skip when nothing answers, and it
skips its query checks when no SQLite source is registered — so a green `npm test` never
depends on what happens to be configured here. The DBeaver check in `selftest.mjs` works the
same way: the suite writes its own DBeaver home instead of reading the editor's.

CI starts no database container and the job's runtime directory is empty, so on all six
cells the registry `mcp.test.mjs` reads is empty. Both `if` blocks around the database half
of that suite therefore take the `else` branch: no `sqlite` source means no
`list_tables`/`describe_table`/`sample_rows`/`execute_sql`/read-only refusal, and no
`oracle` source means the Oracle login check — the deliberately wrong password included —
is never reached. The counted skip is the SQLite one (`11 passed, 0 failed, 1 skipped`).

What those eleven checks do cover is the half that needs no server: the stdio handshake, the
published tool list and names, `trace_by_key`'s routing to scenes, the argument shape of every
relations/scenes/trace routes, the bundle routes' wiring and preview-before-import rule,
and `list_datasources` on an empty registry. That is a real regression net for the protocol
and the tool surface — it is not a test of any query.

The query path is covered without a container elsewhere: `selftest.mjs` writes its own SQLite
file plus a DBeaver home and drives the routes that reach Python; the Python suites drive
`engines.py` through stub DB-API connections, and the ones that need real data build their own
SQLite file (`trace.test.py`, `bundle_cli.test.py`, `catalog.test.py`). The three
POSIX-permission tests skip on the two Windows cells for the same reason — `os.chmod(0o600)`
is not meaningful there — and run on the four POSIX cells.

The two suites added for the command line follow the same rule from the other side:
`cli.test.mjs` builds its own runtime directory in `tmpdir()` and points a fake
`USERPROFILE`/`HOME`/`APPDATA` at a scratch folder before writing any client config, so it
never reads or edits a real editor file; `audit-entries.test.mjs` starts real Python
processes and therefore needs an interpreter.

Both are covered by CI, and that changed how a missing interpreter is handled:
`cli.test.mjs` runs inside `test:ci` (it never starts Python), while
`audit-entries.test.mjs` keeps its own step because it needs one.
`dev/python.mjs` is the one place that answers "which Python". It takes
`DB_MCP_TEST_PYTHON` when set, then the runtime venv (`Scripts/python.exe` or `bin/python`),
then `python`/`python3` on `PATH`, and it *runs* each candidate rather than trusting that the
path exists — a Windows Store stub is a file that starts nothing. Suites call
`requireTestPython('name')`; without the strict variable the call prints one `skip` line and
the suite continues with its database-free checks, and with `DB_MCP_TEST_STRICT=1` it prints
`FAIL` and exits 1.

Both of those traps now have a regression test, because a fix nobody tests is a fix that
comes undone. `dev/infra.test.mjs` runs `selftest.mjs` with `--dir=<path>` into a scratch
directory and asserts the directory exists afterwards (and that no folder named `--dir=…`
was created beside the checkout) — that is the path-handling half.

### A runtime directory the suites refuse

Each suite makes its own temporary runtime directory, but a few things read the ambient
`DB_MCP_RUNTIME` — `bundle_cli.test.py` looks for the virtual environment under it. So
`DB_MCP_RUNTIME=~/.dsh/db-mcp npm test` used to run the whole Python half against the
registry the panel actually uses. It did once, which is why `dev/runtimedir.py` exists:

* a directory under the system temporary directory is accepted (the suites' own);
* a directory inside the checkout is accepted (`.ci-runtime`, which is what the workflows
  set, so a build cannot reach outside its workspace);
* anything else is refused with exit code 2 and a message naming the three ways out, and
  the default `~/.dsh/db-mcp` is called out as the plugin's own directory.

Every `dev/*.test.py` calls `runtimedir.require_test_runtime(__file__)` at import time, and
`dev/runtimedir.test.py` fails when a new suite forgets it. Leaving the variable unset is
still the normal way to run them: each suite then writes into its own temporary directory.

### A manual smoke run for the catalog refresh

`dev/manual/catalog-smoke.py` is not part of `npm test` — it needs a database with
hundreds of tables. It drives the real `bundle_cli.refresh` against a Docker engine,
creates (or discovers, with `--no-create`) 520 tables, and prints total time, the
per-table p50 / p95 / max and how many tables timed out. Use it before touching a
timeout default:

```
python dev/manual/catalog-smoke.py --kind postgres --port 15433 --user postgres \
    --password testpass --database dbmcp_test --tables 520
```

It suggests a per-table timeout and a total budget in its output, and deliberately
changes nothing: the numbers are an argument for a default, not the default itself.

**Its exit code is part of the answer.** A run that read fewer tables than `--tables`
asked for is not evidence about cost, so the script prints `SMOKE FAILED:` with the
reason on stderr and exits 1 rather than 0 — `checked 0` (nothing read at all), a
`checked` count below `--tables` (the catalog is smaller than the ask; it names the
number to pass instead), or any failed table. `--self-check` exercises that rule over
four recorded summaries with no database at all, and `dev/manual.test.mjs` runs it on
every push — the exit-code rule is part of what CI covers, not just what a release check
covers.

### Probes that need no working database

`dev/manual/catalog-blackhole.py` starts a TCP server that accepts a connection and
never answers, points `bundle_cli.refresh` at it, and reports whether the call came
back within the budget. It runs the refresh in a child process on purpose: when the
connection hangs, the parent has to be able to kill it and still say so, which a
single process cannot do for itself. It prints `FAIL — the call never came back` when
the budget was not honoured, and `SKIPPED` for SQLite, which opens a file rather than
a socket. **Before the connect-timeout and watchdog fix, `FAIL` is the expected result
for the socket engines** — the probe exists to make the defect reproducible, and it
turns green (`PASS — returned inside the allowance, every table not checked`) once the
budget is enforced at the driver and process level. Each edge names two endpoints, so a
five-edge bundle asks about ten tables.

Only that one verdict is a pass, and only when all of it holds: no `error`, `timedOut`
true, `notChecked` equal to the table count, nothing checked, and the answer inside the
allowance — otherwise the exit code is 1. A call that raised, or that returned without
ever reaching its deadline, prints `UNEXPECTED` and says why: those answers came back
before the budget could be tested, so counting them as green was a lie in the one
direction that matters. `--self-check` runs the three verdicts over recorded answers,
no sockets involved, and `dev/manual.test.mjs` runs it on every push.

```
python dev/manual/catalog-blackhole.py --kind postgres   --budget-ms 3000
python dev/manual/catalog-blackhole.py --kind gauss      --budget-ms 3000
python dev/manual/catalog-blackhole.py --kind mysql      --budget-ms 3000
python dev/manual/catalog-blackhole.py --kind oracle     --budget-ms 3000
```

The child is allowed `budget + margin + 3 s` before the parent gives up: that 3 s is
the same grace the host gives the CLI child after the watchdog deadline, so the probe
cannot report a hang that the real caller never sees.

`dev/manual/sqlite-interrupt.py` answers a narrower question: does a long statement
stop at the limit, or only get noticed afterwards? It arms the progress handler the
way the query helpers do, runs a statement worth several seconds against a 500 ms
limit, and prints `INTERRUPTED` (with the wall clock the driver reported) or
`NOT INTERRUPTED`. A baseline read through `engines.scan_bounded` runs first, so a
mis-armed probe cannot look like a dead one.

```
DB_MCP_STATEMENT_TIMEOUT_MS=500 python dev/manual/sqlite-interrupt.py
```

`dev/manual/mysql-slow-select.py` checks the one limit that could be mistaken for a
hard stop but is not. It builds a half-million-row table in the Docker MySQL
container and runs a genuinely expensive scan through `engines.connect` (no `SLEEP`,
which MySQL's optimizer-aware limit ignores). With a 100 ms limit the scan is stopped
at ~102 ms with error 3024 (`Query execution was interrupted, maximum statement
execution time exceeded`); with a 500 ms limit the same scan completes in ~344 ms. So
`max_execution_time` does cap real optimizer work, but only as a floor on elapsed
time — a statement that needs longer still needs the watchdog.

```
python dev/manual/mysql-slow-select.py --limit-ms 100 --password testpass
```

`dev/manual/connect-timeout.py` asks the narrower question underneath all of that:
does a *bare* `engines.connect` come back, or does the driver's own default hold
the call? It stands up the same kind of silent peer, calls `connect` directly (no
refresh, no bundle), and runs each engine in a child process so "never returned" is
a result rather than a hung terminal. `PASS` needs a failure inside
`timeout + 2000 ms` *and* the connect-timeout hint in the message.

```
python dev/manual/connect-timeout.py --all --timeout-ms 2000
python dev/manual/connect-timeout.py --kind mysql --timeout-ms 2000
```

This probe is the reason the connect deadline is a thread and not a driver
parameter. Measured against a peer that accepts and never speaks, at a 2000 ms
deadline: libpq (psycopg) returns in 2151 ms, but PyMySQL, `oracledb` and
`py_opengauss` each blocked for about ten seconds — their `connect_timeout` /
`tcp_connect_timeout` bounds the TCP handshake, and each of them then clears the
socket timeout for the startup read (`sock.settimeout(self._read_timeout)`,
`s.settimeout(None)`). A driver parameter cannot fix a driver that resets it, so
`engines._with_connect_deadline` runs the connect on a daemon thread and gives up on
its own clock. Abandoning a thread is not free, so the attempt is not simply dropped:
it is counted, and when the driver finally answers, that thread closes the connection
it obtained — a socket nobody can use must not stay open on the server until the
process exits.

The cap is counted **per datasource**, `ABANDONED_CONNECT_LIMIT` (8) each: a source
that is down or behind a firewall that drops instead of refusing is exactly the one
that collects abandoned attempts, and a process-wide count would let it use up the
budget of a source that is fine. At the limit a further attempt to *that* source
fails immediately with `对 <source> 有 N 个连接尝试仍未结束` and a hint to wait or
restart the server; every other source is unaffected.

A timeout also opens a **retry pause** for that source (`connectCooldownMs`, 15 s by
default, 0 disables it). Inside the window the next attempts return the same failure
immediately — `… · N 秒后可重试` — without starting a thread or touching a driver, and
the window lapses on its own; a successful connect clears it. This is what keeps the
panel's retry button, a scene walk over several tables, and a burst of tool calls from
each waiting out the full deadline for an answer the previous attempt already got.

The pause gates **automatic** attempts only, so the panel's Test button has to say what
it is: `test_connection` takes `manual`, `engines.probe(..., manual=True)` clears the
window for that source before connecting, and the host sets the flag on the single
route, the batch route and the inline test-before-save. Only a person can press that
button, and a remembered answer is the one thing they are not asking for; if the manual
attempt times out as well, `connect` arms the window again on its way out. An agent's
call omits the flag and keeps obeying the window — that is the whole point of it.

The flag travels on the wire, so the server cannot trust it: an agent or any outside
client could send `manual: true` itself. Two things close that. The server honours the
flag only in the process the Host started over stdio — `main.manual_probe_allowed()`
asks for `DB_MCP_HOST_STDIO=1` *and* the stdio transport, which no HTTP child and no
entry a client spawns for itself carries. And because that same child serves the DSH
agent, the Host strips the flag from the agent's path before the call leaves
(`tools.withoutManualPress` on `invoke`, plus `tools.agentParameters`, which removes
the property from the published schema so a model does not even see it).
`dev/manual-probe.test.mjs` drives all four entry points against a real server and a
socket that accepts and then says nothing, and is in `npm test` and in the CI job.

The counts land in `connect-health.json` and show up on the diagnostics page. Two
processes write that file — the MCP server and a `bundle_cli.py` child the host spawns
— so every mutation takes a lock file next to it (`msvcrt.locking` on Windows,
`fcntl.flock` elsewhere) and replaces the document atomically with a temp file plus
`os.replace`, which means a reader sees the old document or the new one and never a
half-written one. Each entry records the pid and start time of the process that made
it. `store.connect_health()` and `store.connect_attempts_for()` drop an entry when
that pid is gone (a process killed mid-attempt can never clear its own entry, so
without this a restart would leave a permanent warning on the page) or when it is
older than `CONNECT_ENTRY_TTL` (5 minutes — the backstop for a pid the system has
since reused for something unrelated).

The pid check has to be wrong in one direction only. `os.kill(pid, 0)` and
`OpenProcess` both fail when they merely lack the right to ask, and a program may not
open a process that belongs to another user or runs elevated — reading that as "dead"
would delete a live process's entry on every read. So only a definite *absence* counts
as gone: `ProcessLookupError` on POSIX, `ERROR_INVALID_PARAMETER` (87) from
`OpenProcess` on Windows. Any other failure — access denied, an error code we do not
recognise — counts as **alive**, and the age TTL is what eventually clears the record.

Reading that code correctly is the fiddly half. On Windows `store._load_kernel32()`
loads `kernel32` through `ctypes.WinDLL(..., use_last_error=True)` and asks
`ctypes.get_last_error()` for the code; calling `kernel32.GetLastError()` instead is
itself a ctypes call that can overwrite the value being read, and `windll.kernel32` is
a different object that does not participate in `use_last_error` at all. `OpenProcess`
is also declared to return `c_void_p`, because its default `c_int` return type would
truncate a 64-bit handle. `dev/store.test.py` covers both halves: fake kernel objects
prove the branching, and three tests on `os.name == "nt"` drive the real WinDLL — a
process we may not open (pid 4, access denied), a pid nobody has (87) and our own pid.

All four are manual on purpose: they need a real engine or a deliberately broken peer,
and none belongs in a suite that has to stay green on a machine with no database.

### The budget is two layers, not one

A refresh is bounded twice. Every engine has its own native **driver timeout**: a
connect deadline (whole seconds, from `catalog-limits.json`) so a socket that accepts
but never answers cannot hang the call — enforced by `engines._with_connect_deadline`
on a daemon thread, because three of the four drivers reset their own socket timeout
during the startup read — and a per-call statement limit set to the
smaller of the table limit and the budget left in the run. PostgreSQL and openGauss
use `SET statement_timeout`, MySQL uses `SET SESSION max_execution_time` (a
server-side, optimizer-aware limit — it will not interrupt every wall-clock-long
statement), Oracle uses a client-side `call_timeout`, and SQLite arms a progress
handler. A driver that refuses the setting, or a limit that only applies to part of
a statement, does not break the promise: the **watchdog** runs the whole refresh on
a daemon thread, and when the budget plus the margin elapses it returns the tables
already read and marks every remaining one `notChecked` with reason `budget`. The
host kills the CLI child at the same deadline so no orphan survives.

That kill is also what makes the partial answer final. A Python thread cannot be
killed, so an abandoned refresh would otherwise keep running and, when the driver
finally answered, merge what it read into the cache — later than the answer that
said those tables were not checked. The child exiting removes that possibility; it
is the reason the refresh runs in a child process rather than inside the MCP server.

The driver layer stops work early; the watchdog is the hard wall-clock guarantee.
A refused or ineffective driver limit can make a run slower, never unbounded.
`connect-timeout.py` exercises the connect deadline, `catalog-blackhole.py` the whole
refresh through a real socket, and the child-process deadline the layer above it.

`p5.test.mjs` starts the real HTTP endpoint and therefore starts a real
`python main.py --http` child. It asks the OS for a free port instead of taking the
configured one, and it stops the endpoint in a `finally` block before disposing the host,
so a failing check still ends the child. Both halves matter: a child left behind by an
earlier run keeps the port, the next `POST /http/start` answers 500, and the failure looks
like a code bug rather than a leftover process.

## Where the tests run

`ci.yml` runs on every push and every pull request, on `ubuntu-latest`, `macos-latest` and
`windows-latest`, each with Node 22 and Node 24 — six cells. Each cell builds the runtime
venv with `dsh-db-mcp setup` (the same installer a user runs, so CI notices when it breaks),
then runs four suites — `test:ci`, the Python suites, `mcp` and `audit-entries` — installs
the packed tarball globally, starts the command it installed, and uninstalls it again.

Which suites get their own step is not cosmetic: each `run:` costs a shell start and a
copy of the whole log, so a file is named once. `test:ci` is the portable set, and it
includes the command line, `selftest`, the password-target, target-change-permissions,
`setup-stream`, manual-probe and standalone-page (`ui-server`) suites, the render,
tool-groups, schema-listing and scope checks, the two manual probes' `--self-check`
verdicts, the docs check and the changelog check, so those have no step of their own.
Anything that starts a Python child (`engines`, `mcp`, `audit-entries`) keeps one, because
a failure there is best read on its own.

The three platforms are the point. The parts that differ per platform are exactly the parts
the command line owns: `.venv/Scripts/python.exe` against `.venv/bin/python`, the executable
bit git only records on POSIX, what `npm root -g` answers, and how a `.cmd` shim is spawned.
The one place the difference has bitten before was path handling in `dev/selftest.mjs` and the
`\r` tolerance in line-anchored regexes.

`DB_MCP_TEST_STRICT=1` is set in CI, and it is not decoration: suites that need an
interpreter normally report a skip and exit 0, so a cell whose venv failed to build would
otherwise go green on the strength of the suites that declined to run. With the variable set
they fail instead. Locally it stays unset, because a checkout without a venv is a normal
state for anyone who has not run `setup` yet.

`publish.yml` runs the same portable half on `ubuntu-latest` with Node 24 and Python 3.12,
before it publishes. It used to run only `test:ci`; the release job now also builds the venv
and runs the interpreter-dependent suites, for the same reason: a release should not go out
on the strength of the suites that could run without one. After those it repeats CI's three
packaging steps — `npm pack`, install the tarball globally, run it, uninstall it — because
that is the last place a missing `files` entry can be caught before a version exists that
cannot be unpublished.

The job carries no `environment:`. That is deliberate: the trusted publisher recorded on
npmjs.org for this package leaves the Environment field blank, and the OIDC token's
`environment` claim is compared against it — declaring an environment in the workflow without
changing the npm record first makes every publish fail at the token exchange with a bare 404,
not with a message about the environment. If a human gate is ever wanted, the order is: create
the environment on GitHub with required reviewers, *then* edit the trusted publisher on
npmjs.org to name the same one, *then* add `environment:` here.

Before either of those, the job refuses a tag that does not name a commit on `main`
(`git merge-base --is-ancestor`). A tag can point anywhere — a side branch, a squash that was
never merged, a commit someone force-pushed away — and publishing from one of those spends the
version on a tarball no commit on `main` can reproduce, which no unpublish or deprecate undoes.
The check is the first step after checkout and it fetches full history (`fetch-depth: 0`) so the
answer is real. It carries **no `if`**: on a manual run it prints "not a tag, nothing to compare
against main" and passes, because a `workflow_dispatch` has no tag to compare. The failure
message names the tag, the commit, where `main` is and the commit the two share, so the fix is
obvious: merge first, then tag the merge commit. `dev/infra.test.mjs` fails if that step gains a
condition or loses the `merge-base` call.

A manual run is a **rehearsal**, not a release. It runs the same suites and stops at
`npm pack --dry-run`; the `Publish` and `Verify the release landed` steps carry
`if: github.event_name == 'push' && github.ref_type == 'tag'`, so a manual run never touches the
registry. Both halves of the condition matter: `ref_type == 'tag'` alone would still publish if
someone chose an old tag in the manual UI. Neither the ancestry check above nor
**Check the tag matches package.json** has a step-level `if` — the manual run must get past both,
or it would fail at the version check and never reach the rehearsal. The version-check step
decides inside its script: when `GITHUB_REF_TYPE` is `tag` it compares the tag with `package.json`
exactly as before and exits 1 on a mismatch; for any other trigger it prints why it is skipping
and continues. `dev/infra.test.mjs` runs that script with a matching tag, a mismatching tag and a
non-tag ref, and fails if any of the three outcomes changes; it also fails if either release
guard is removed or weakened.

One limitation cannot be fixed from this file: choosing an old tag in the manual UI checks out
**that tag's own copy of `publish.yml`**, so the guards only protect runs started from a tag that
already has them — a manual run of an older tag runs its old workflow, with the old version
check that compares against the tag's own version.

The machine this was developed on is Windows with Node v22.19.0 and the plugin's own venv
(Python 3.13.7). A green local run is evidence, not proof, for CI.

### What CI does not prove

Six green cells look like more than they are, so it is worth being exact about the boundary.
CI starts **no database container** — no workflow file mentions `services:` or `container:` —
and the job's `DB_MCP_RUNTIME` is a directory under the workspace that `dsh-db-mcp setup`
fills with a virtualenv and nothing else: no datasource is ever registered in it. That has a
consequence worth stating plainly: **no test in CI ever opens a connection to a real database
server.**

What that leaves covered, and it is not nothing:

- the protocol and the tool surface — the stdio handshake, the published tool list and names,
  the argument shape of every relations / scenes / trace route, the bundle routes and
  their preview-before-import rule, and `list_datasources` on an empty registry;
- packaging — `npm pack`, install the tarball globally, run the command it installed, uninstall
  it and check nothing survived;
- the command line and the per-platform differences it owns — `.venv/Scripts/python.exe`
  against `.venv/bin/python`, the executable bit, what `npm root -g` answers, how a `.cmd`
  shim is spawned;
- the Python suites, but against **stub DB-API connections** and SQLite files the suites build
  themselves (`trace.test.py`, `bundle_cli.test.py`, `catalog.test.py`), not a server.

What it therefore does **not** prove, and what a release should not be signed off on without:

- that the four dialects still accept the SQL the plugin generates (PostgreSQL, GaussDB, MySQL,
  Oracle) — no cell has a server to send it to;
- that a real catalog refresh honours its budget and its per-table limit — the refresh only ever
  runs against stubs, where there is no latency to spend a budget on;
- that a connect attempt gives up on time against a peer that accepts and then says nothing —
  that failure needs a deliberately mute socket, which CI does not build;
- that the query half of `mcp.test.mjs` works: with an empty runtime it finds no `sqlite`
  source and prints `skip a sqlite source is registered`, and its Oracle half skips because
  nothing listens on the port.

Two of those gaps are cheap to see locally, in a second, without a server: registering a
throwaway SQLite source for `mcp.test.mjs` turns `11 passed, 1 skipped` into
`22 passed, 0 failed` (measured: 1.36 s either way, so the source costs nothing), and
`DB_MCP_TEST_STRICT=1` is what makes a missing interpreter a failure rather than a skip.

### Before a release, by hand

These are not in `npm test` on purpose: each needs a real engine or a deliberately broken peer.
Each one is listed with the command that runs it and the line that says it passed.

| What it settles | Command | Passing output |
| --- | --- | --- |
| The query half of the MCP server | register a throwaway SQLite source, then `node dev/mcp.test.mjs` | `22 passed, 0 failed` (not `11 passed … 1 skipped`) |
| Real refresh cost on a real engine | `python dev/manual/catalog-smoke.py --kind postgres --port 15433 --user postgres --password testpass --database dbmcp_test --tables 60` | `checked 60`, `failed 0`, a `per-table timeout ≈ N ms` suggestion with a non-zero p95, and exit 0 |
| The budget when the engine never answers | `python dev/manual/catalog-blackhole.py --kind postgres --budget-ms 3000` (repeat for `gauss`, `mysql`, `oracle`) | `PASS — returned inside the allowance, every table not checked`, `all not checked True`, exit 0 |
| The connect deadline itself | `python dev/manual/connect-timeout.py --all --timeout-ms 2000` | one `PASS — gave up in N ms with the connect-timeout hint` per socket engine |
| A real statement limit on MySQL | `python dev/manual/mysql-slow-select.py --limit-ms 100 --password testpass` | the scan stopped near 100 ms with error 3024; at `--limit-ms 500` the same scan completes in ~344 ms |
| The statement limit on SQLite | `DB_MCP_STATEMENT_TIMEOUT_MS=500 python dev/manual/sqlite-interrupt.py` | `INTERRUPTED` |

Two notes on reading those results.

`catalog-smoke.py` exits non-zero when a run is not evidence: `checked 0`, a `checked` count
that differs from `--tables`, or any failed table. The reasons go to stderr under
`SMOKE FAILED:`, and a run where every failure was a `TypeError` also says so, because that
one means the probe's own wrapper no longer matches `engines.describe_table`. That is not
hypothetical: the wrapper kept the signature from before the per-call limit existed
(`def timed(profile_arg, connection, table, schema=None)`), `refresh` calls
`describe_table(..., timeout_ms=call_timeout)`, and every table raised
`TypeError: timed() got an unexpected keyword argument 'timeout_ms'`. `refresh` counts a
`TypeError` as a failed statement, so the run reported `checked 0`, `not checked 520` and
empty percentiles — and exited 0, so a log line looked like a pass. Measured against the
local PostgreSQL container, 60 tables: `checked 0` before, `checked 60` after
(`total time 485 ms`, `p95 10.85 ms`, suggestions `per-table ≈ 1000 ms` / `budget ≈ 5000 ms`).
`--self-check` runs the exit-code rule over four recorded summaries without touching a
database; `dev/manual.test.mjs` runs it as part of `test:ci`, so the rule is checked on
every push rather than only on a release run.

`catalog-blackhole.py` gives a pass only to the run that proves the budget: `timedOut` true,
`notChecked` equal to the table count, nothing read, no `error`, and an answer inside the
allowance. Anything else is non-zero. A returned `error` — and a return without a timeout —
print `UNEXPECTED` rather than `PASS`, because the call came back before the deadline and so
says nothing about it. Before that rule, the `error` case was reported as
`PASS (it returned) — but by failing to connect`, which made a probe pointed at a closed port
(or at a wrong password) look green. Measured on this machine: a closed port
(127.0.0.1:15999, budget 3000 ms) still comes back through the deadline path as
`timedOut: true, checked 0, notChecked 10` after 8012 ms, so that path is hard to reach —
`--kind bogus` reaches the second one and prints `UNEXPECTED` with exit 1. `--self-check`
runs the three verdicts over recorded answers and is part of `test:ci` through
`dev/manual.test.mjs`.

## Releasing

Release notes live in [`CHANGELOG.md`](../CHANGELOG.md), in the
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) shape: one `## [version]`
section per release, newest first, with `### Added` / `### Changed` / `### Fixed` /
`### Removed` underneath. Work that is merged but not published accumulates under
`## [Unreleased]`; there is exactly one such heading, always at the top.

Writing the change down is part of the change. A pull request that alters behaviour
adds its line to the matching subsection of `[Unreleased]`; a pure refactor or a test
only change earns nothing. The entry says what a user can now do or no longer hits,
not which function moved.

The package publishes from GitHub Actions with
[npm trusted publishing](https://docs.npmjs.com/trusted-publishers):
`.github/workflows/publish.yml` trades the workflow's OIDC token for a short-lived
publish credential, so no `NPM_TOKEN` secret exists.

```sh
node dev/bump.mjs 0.9.8     # package.json + src/host.js + the changelog section
git commit -am "chore: release 0.9.8"
git push origin main
git tag v0.9.8 && git push origin v0.9.8
```

`bump.mjs` is the only supported way to cut a version: it bumps both files that carry
one and turns `## [Unreleased]` into `## [0.9.8] - <today>`, opening a fresh
`[Unreleased]` above it and rewriting the two compare links at the bottom. It refuses
to run when the section is empty, so a version cannot ship with nothing to say.

The workflow then refuses to publish when the tag, `package.json` and the changelog
disagree — it runs `node dev/changelog.mjs check`, extracts the section for the tag
with `node dev/changelog.mjs notes <version>`, runs `npm run test:ci`, publishes with
`--provenance`, and polls the registry until the version appears. Local `npm publish`
still works for the very first release, before a trusted publisher exists.

Pushing the tag publishes to npm and nothing else: it does **not** open a page under
*Releases*, so the release page is created from the same section:

```sh
node dev/changelog.mjs notes 0.9.8 > /tmp/notes.md
gh release create v0.9.8 \
  --title "v0.9.8 - <one line summary>" \
  --notes-file /tmp/notes.md \
  --verify-tag
```

`--verify-tag` makes the command fail instead of creating a tag that was never pushed.
The changelog file is the single source: the release body is a copy of one section of
it, so correcting that section afterwards means editing the release page too. Releases
older than 0.6.4 predate the changelog; their notes are in the annotated tag object,
which `git tag -l --format='%(contents)' v0.5.0` prints, and
[design-notes.md](design-notes.md) narrates them.

Keep `src/host.js`'s `PLUGIN_VERSION` in step with `package.json` — the panel and
`/health` read it, and a mismatch ships a package that reports the previous version.
That is what `bump.mjs` is for.

Installing that release into a profile (the profile name is required, the verb is
pnpm's):

```sh
dsh plugin --profile desktop add dsh-db-mcp@0.9.8
dsh plugin --profile desktop remove dsh-db-mcp
```

Expect pnpm to print `Added 1 entry to minimumReleaseAgeExclude …` when the version
is younger than its 1440-minute cooldown: that line is pnpm recording a per-version
exception so the explicit pin may install. See
[guide.md](guide.md#install-and-upgrade) for the policy knobs.

## Writing text files on Windows

**Rule: write Markdown and every other text file as explicit UTF-8 without a BOM, with
an editor or a tool that takes the encoding as an argument. Never let PowerShell pick
the encoding for you — no bare `Set-Content`, no `Out-File`, no `>` redirection.**

Those three default to UTF-16LE or to the ANSI code page, depending on the cmdlet and the
PowerShell version, and neither is the UTF-8 this repository stores. The damage is not
theoretical; it is the common cause of three separate incidents here:

- **Mojibake.** `docs/development.md` carried five em dashes and an ellipsis that had been
  read as cp936 and written back: `E2 80 94` became `U+9225` plus a leftover byte, so a
  line reading `— the file layout` came out as:

  ```
  鈥?the file layout
  ```

  The bytes are one-way lossy — re-encoding the damaged text does not restore the
  original — so the only repair is retyping the character, and the only defence is not to
  produce it. `dev/docs.check.mjs` now fails on the known markers, which is a backstop,
  not a cure.
- **CRLF.** `Set-Content` on Windows writes `\r\n`, which turns a one-line edit into a
  whole-file diff and breaks any anchored regex that forgets a trailing `\r`. A line
  matcher in another plugin of ours rejected every line of a CRLF checkout for exactly
  this reason.
- **UTF-16 from `>` and `Out-String`.** Redirecting `git log`, a changelog excerpt or a
  `gh release` body writes a file starting with `FF FE` and NUL bytes between characters.
  `git apply` then answers `No valid patches in input`, and GitHub renders the release
  notes as garbage. Commit messages, tag messages and release notes are written to a
  file by a UTF-8 writer and passed with `-F`, for this reason.

What to use instead: the editor tool for edits (it preserves the file's existing bytes),
`[System.IO.File]::WriteAllText($path, $text, [Text.UTF8Encoding]::new($false))` when a
script must produce a file, and `git commit -F`/`git tag -F` with a file written that way.
When reading, `Get-Content -Encoding UTF8`, or `[System.IO.File]::ReadAllText($p,
[Text.Encoding]::UTF8)`; the default read path on a Chinese-locale machine decodes as
ANSI and shows mojibake for text that is perfectly intact on disk.

## When git says "not a git repository"

Three times on this machine `git status` answered `fatal: not a git repository` while
`.git/objects` still held every commit: `HEAD`, `config` and `index` had vanished,
and git refuses to run at all without `HEAD` (even with an explicit `--git-dir`).
The history was never lost, so it can be rebuilt from the refs:

```sh
node dev/git-repair.mjs --check   # report what is missing
node dev/git-repair.mjs           # write HEAD + config, then git reset to rebuild the index
```

The remote URL comes from `package.json`'s `repository`, and the branch is the one
with the newest ref, so the script stays machine independent. It is a repair, not a
backup: if `.git/objects` itself is missing, restore from a bundle instead
(`git bundle create backup.bundle --all` in a healthy checkout, then `git clone`).

## Adding an engine

1. `server/engines.py`: extend `connect()` and the dialect tables (`_quote`,
   `_limit_clause`, `list_tables`, `describe_table`, `table_ddl`).
2. `src/host.js`: add the kind to `KINDS`, give it a default port, a validation
   branch in `normalizeInput`, and a `describeTarget` label.
3. `client.parts/header.js`: add the string to `KINDS` and, if the form needs extra
   fields, to `SourceForm` in `client.parts/app.js`; extend `parseConnectionText` with
   the scheme and JDBC prefix. Then `node dev/build-client.mjs` to regenerate `client.js`.
4. `server/requirements.txt`: the driver, and `docs/reference.md`: the field table.
5. Tests: `dev/parse.test.mjs` for the string, `dev/selftest.mjs` for validation and
   the probe, and a demo container in `docs/runtime.md`.
