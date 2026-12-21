# Reference

Wire-level details: HTTP routes, tool contracts, the files on disk, and the plugin
configuration. For usage see [guide.md](guide.md).

Everything below is served under `/plugins/db-mcp/api` on the DSH web origin. Reads
are `GET`; every mutation is `POST` (the same-origin check compares `Origin` with
`Host`). Responses are JSON with `cache-control: no-store`.

## HTTP routes

| Route | Purpose |
| ----- | ------- |
| `GET /health` | plugin version, Host facts, Python discovery, runtime paths, registry state, MCP status, settings. `GET /` answers the same body — the standalone page's own root |
| `GET /datasources` | registry, credentials projected away |
| `GET /schema?datasource=…&table=…[&schema=…]` | tables, or the columns of one table |
| `GET /groups` | declared groups plus every group label in use |
| `GET /dbeaver/scan` | DBeaver connections plus each workspace's ordered folders (`path`, `name`, `parent`, optional `description`); each connection carries its `folder` path or `null`; never includes passwords |
| `GET /mcp/status` | Python server phase, tool list, last error, stderr tail |
| `GET /http/status` | streamable-HTTP endpoint state: running, host, port, `url` (`http://host:port/dsh-db-mcp`), `sseUrl`, stderr tail |
| `POST /http/start` · `POST /http/stop` | start (optional `{ port }`) or stop the HTTP endpoint |
| `GET /clients` | the endpoint URL plus every supported outside client: config file, detected, configured, and the configured `transport` (`stdio` or `http`). `configured` means the entry points at *this* runtime — an entry that exists but names another directory comes back `configured: false, elsewhere: true` |
| `GET /tools` | every tool the Python server offers, with its `enabled` state and row-limit metadata, plus the current `limits`, `textPolicy` and `cost` thresholds, so the panel can switch them |
| `POST /clients/configure` | write this server into one client's config (`{ client, transport? }`); `transport` is `stdio` (command/args/env, no endpoint needed) or `http` (shared endpoint, must be running). Omitting it keeps the old per-client default; writing one form replaces the other. `dryRun: true` returns the entry and writes nothing — not the client file, not the launcher, not `secret.key`, not the runtime directory. VS Code is written to the Copilot harness file (`$COPILOT_HOME/mcp-config.json`) with the portable entry shape (`type`, `tools`) |
| `GET /settings` · `POST /settings` | global write switch, audit switch, row limits, the long-text setting and the `cost` thresholds (`{ cost?: { slowMs?, timingWindow?, trustSamples?, bigTableRows? } }`; a partial patch keeps the rest). A value the field cannot hold — a switch that is not `true`/`false`, a limit out of its range, a section that is not an object — is refused with `400 bad_setting` instead of being coerced or clamped; the unknown field names are listed in `error` and the stored value is left alone |
| `GET /scopes` · `POST /scopes` | per-conversation data-source limits (`{ session, datasources }`; an empty list lifts the limit). `GET` returns `{ sessions, archived }`, each row `{ session, ids, updatedAt, title }` — `title` is the conversation's folded title when the host can read it, else `null`; `archived` holds the limits parked by archiving |
| `POST /scopes/delete` · `POST /scopes/clear` | drop one conversation's limit (`{ session }`) or every limit at once; both return what they removed. Deleting also drops the parked copy, so unarchiving cannot resurrect it |
| `GET /audit?limit=N&offset=M&query=Q&outcome=ok\|failed&client=C` | one page of the tool-call audit log, newest first: `limit` (default 20, max 200), `offset` (lines to skip from the newest end of the matching set), `query` (case-insensitive substring over `tool`, `client`, `datasource`, `table`, `sql`, `error`, `code` and every `sources[]` entry — `%`, `_` and quotes are literal, and a blank query filters nothing), `outcome` (`ok` / `failed`; anything else means all), and `client` (exact recorded name). Answers `entries`, `total` (every parsable line, filters ignored), `matched` (lines passing every filter), `clients` (the sorted distinct callers among the lines matching `query` and `outcome`, at most 50 — the `client` filter is deliberately left out so the dropdown can still offer the other callers), `offset`, `limit`, `file` (the live path it read), `segments` (every file the answer actually read, oldest first: `{file, name, lines, bytes, mtime}`), `segmentsTruncated` (`true` when the 40-segment read cap cut the set short) and `rotated` (the name of the newest rotation, or `null` when nothing has rotated). Every retained segment is searched, oldest first, so `total`, `matched` and `query` cover the whole history rather than the live file alone |
| `GET /python/env` · `GET /python/status` | interpreter, venv path, installed driver versions |
| `POST /python/setup` | create the venv and install `server/requirements.txt` |
| `POST /reveal` | open the plugin's own folder in the file manager (`{ which }` is `docs` or `runtime`); any other name is refused with `400`, so it cannot be pointed at an arbitrary path |
| `POST /datasources/save` | create or update a source (`id` immutable); a second row for the same host + port + database + user is refused with `409`. Saving under an id that already exists **and** pointing it somewhere else is refused with `409 would_overwrite` unless the body carries `overwrite: true`; a rename, a new password or a flipped flag keeps the target and needs no flag. A source is complete once its structured fields say where to connect, so the panel's paste box is never a second required field |
| `POST /datasources/delete` | remove a source, its stored secret, and the files kept under its id (`relations/`, `scenes/`, `catalog/`); the response lists what it removed under `forgotten` |
| `POST /datasources/test` | real login probe (accepts `id`, or an inline `kind` + `config` + `password`) |
| `POST /datasources/bulk` | `action: test \| readOnly \| group \| delete` over `ids`; `readOnly: false` also takes `allowDdl` |
| `POST /datasources/reorder` | rewrite the row order given `ids`; sources it does not name keep their place at the end. An id no source carries is refused with `400 unknown datasources: …` rather than silently skipped |
| `POST /datasources/export` · `POST /datasources/bundle/preview` · `POST /datasources/bundle/import` | the data-source file: `{ ids, plaintext?, passphrase? }` out, `{ bundle }` in. `plaintext: true` writes each saved password onto its own entry in the clear; without it the file carries the settings alone (a passphrase still seals them into a `vault` section for a caller that asks for one). `GET /datasources/export` is the same read with no body and no passwords |
| `POST /ui/start` | start the standalone page on its own port and return its address (`{ url, opened, reused }`); a second call reopens the same server rather than starting another. DSH only: standalone answers `404 dsh_only` |
| `POST /groups/save` · `POST /groups/delete` | create, rename (`from`) or delete a group |
| `POST /dbeaver/import` | copy selected DBeaver connections into the registry |
| `POST /dbeaver/rename` | change one scanned DBeaver connection's display name (`{ file, id, name }`, 1–64 characters after trimming) by writing its `data-sources.json`; only files under the configured DBeaver roots are accepted. Keeps the connection's DBeaver key, target, folder, credentials and formatting; importing it afterwards derives the registry identifier from the new name |
| `POST /mcp/start` · `POST /mcp/restart` | start or restart the Python MCP server |
| `GET /relations?datasource=…[&status=…][&source=…]` | the relation graph of one datasource: every edge with its endpoints, source, status, condition, counters and history, plus `counts` over the whole graph (the filter never shrinks the counters). `datasource` is required: a call without one is `400`, the same as `GET /schema` |
| `POST /relations/discover` | import the foreign keys the catalog declares (`{ datasource, schema? }`) |
| `POST /relations/propose` | record a join the catalog does not declare (`{ from_table, from_column, to_table, to_column, datasource?, condition?, note? }`); it starts out `pending` |
| `POST /relations/feedback` | move one edge (`{ edge_id, verdict, reason?, note?, datasource?, fanout?, ms? }`); `verdict` is `ok`, `too_many`, `missing`, `irrelevant` or `withdrawn`. `edge_id` is required (`400` when empty) |
| `POST /relations/condition` | attach or clear the extra predicate a join needs (`{ edge_id, condition, datasource? }`; an empty condition clears it, an empty `edge_id` is `400`) |
| `POST /relations/delete` | remove one edge (`{ edge_id, datasource? }`; `edge_id` is required) |
| `POST /relations/mine` | mine joins out of the audit log (`{ datasource?, schema?, limit? }`) |
| `GET /scenes?datasource=…` | the scenes of one datasource: `{ scenes, total }`; each scene also carries `edges` and `isolated` (see `list_scenes` above). `datasource` is required, like `GET /relations` |
| `POST /scenes/save` | create or update a scene (`{ name, tables, datasource?, note?, scene_id? }`) |
| `POST /scenes/delete` | remove one scene (`{ scene_id, datasource? }`) — the edges stay; `scene_id` is required (`400` when empty) |
| `POST /scenes/preview-aliases` | trial-run business-key aliases against a live value before they are saved (`{ scene_id?, value, datasource?, aliases?, tables?, limit? }`); sending `aliases` or `tables` previews a draft instead of the saved scene, and an explicitly empty `aliases` object still means "the draft". Reads the catalogue only — no scene file is written and nothing is logged |
| `GET /bundle/export?datasource=…[&schema=…]` | the relation-graph bundle of one datasource: `{ relations, scenes, datasource }` with its fingerprint. It carries no passwords — a graph file and a datasource file are two different kinds and cannot be mistaken for one another |
| `POST /bundle/preview` · `POST /bundle/import` | read a graph bundle against one datasource (`{ datasource?, payload, respectStatus?, expectedRevision? }`); preview counts what would arrive and writes nothing, import applies it and refuses a bundle that changed since the preview. `respectStatus: false` imports edges at whatever status the file carries instead of keeping the local one |
| `POST /bundle/undo` | remove exactly the joins and scenes one import added (`{ datasource?, importId }`) and leave everything else alone |
| `POST /bundle/refresh-catalog` | re-read the directory for one datasource (`{ datasource?, schema?, timeoutMs? }`): metadata only, never row data |
| `POST /trace` | follow one value across tables (`{ value, datasource?, entry_table?, entry_column?, scene?, max_depth?, max_rows_per_table?, direction?, confirm_slow? }`) — a read-only walk, never a SQL entry point; `scene` narrows it to that scene's tables and reports the rest under `outside`; `confirm_slow` allows a step that would scan a whole table |
| `GET /sql/catalog?datasources=a,b` | the table names the SQL page's completion draws from, taken out of the directory already on disk for those sources (`{ ok, sources }`): a source with nothing cached comes back as `missing` rather than as a list of zero tables, and one with more tables than the cap reports `truncated`. It reads `<dir>/catalog/<id>.json` and `<id>__<schema>.json` only — no connection is opened, so nothing is asked of a database while a reader types. An empty or over-16 `datasources` is `400` |
| `POST /sql` | run one written statement on the ticked sources (`{ sql, datasources?, group?, max_rows?, full_text?, merge?, order_by?, confirm_no_transaction? }`) — the route behind the SQL tab, and the only one the panel posts user-written SQL to; it forwards those eight keys and nothing else to `execute_sql_many`, whose answer is returned unwrapped; an empty `sql` is `400 sql is required` |
| `POST /mcp/call` | dev helper: call one MCP tool through the panel |
| `POST /reload` | dev helper: re-import `src/host.js` without restarting DSH. It is not in `src/host.js` — `index.js` registers it, and only a development install answers it |

### Which key names the row

Almost every route takes a body, and the key that says *which* row is acted on is
not the same word everywhere. This table is the whole list; a caller that guesses
`id` for a relation gets `400 edge_id is required`, and one that guesses `target`
for a client gets `404`.

| Route | Key that names the row | Also |
| --- | --- | --- |
| `POST /datasources/save` · `/datasources/delete` | `id` | `save` also takes `overwrite: true` |
| `POST /datasources/test` | `id`, or `kind` + `config` + `password` for a draft | |
| `POST /datasources/bulk` · `/datasources/reorder` · `/dbeaver/import` | `ids` (array) | |
| `POST /groups/save` · `/groups/delete` | `name` | `save` takes `from` to rename |
| `POST /scopes` · `/scopes/delete` | `session` | |
| `POST /reveal` | `which` (`docs` or `runtime`) | |
| `POST /clients/configure` | `client` | plus `transport`, `dryRun` |
| `POST /relations/feedback` · `/relations/condition` · `/relations/delete` | `edge_id` | |
| `POST /scenes/save` · `/scenes/delete` · `/scenes/preview-aliases` | `scene_id` | `save` also accepts `name` alone and updates the scene with that name |
| `POST /bundle/preview` · `/bundle/import` · `/bundle/undo` · `/bundle/refresh-catalog` | `datasource` (+ `importId` for `undo`) | |
| `POST /mcp/call` | `tool` | plus `arguments` |
| `POST /trace` | `value` | the connection comes from `datasource`, and an entry point from `entry_table` + `entry_column` |

Two names break the pattern on purpose or by accident, and both are worth knowing:
`importId` is the only camel-case body key in the whole API, and the session key is
`session` rather than `session_id` because a conversation id is the host's word, not
a row id of ours.

The reads are consistent: wherever a datasource is needed it is the query parameter
`?datasource=` — `GET /schema`, `GET /relations`, `GET /scenes`, `GET /bundle/export`
— and a missing one is `400`, never a guess at the default source.

### Standalone mode (`dsh-db-mcp ui`)

The same routes are served by `ui/server.mjs` when `dsh-db-mcp ui` runs the page
without DSH, on `127.0.0.1` and its own port. Three things differ, all of them on
purpose:

- **A session token is required on every route, reads included.** The page obtains it
  by trading the fragment ticket over `POST /ui/session` (`{ ticket }` →
  `{ ok, token }`), and sends it back in `x-db-mcp-token`. A request without it is
  `401` with `code: "bad_token"`; an expired or forged ticket is `403 bad_ticket`.
  The ticket is good for ten minutes from the moment the server starts and can be
  traded any number of times in that window — it is the clock that ends a start link,
  not a use count. Unlike the plugin's check, a request here must carry an `Origin`
  equal to the page's own origin for anything that is not `GET`/`HEAD` — a missing
  `Origin` is `403 bad_origin`, not a pass.
- **`Host` must match exactly.** Anything other than `127.0.0.1:<port>` is `421`.
- **The routes that exist only because DSH has agents answer `404` with
  `code: "dsh_only"`:** `GET`/`POST` on `/scopes`, `/scopes/delete`, `/scopes/clear`,
  `/http/start`, `/http/stop`, `/http/status` and `/ui/start`. `POST /clients/configure`
  refuses `transport: "http"` with `400 dsh_only` and treats the transport as `stdio`.
  `GET /health` reports `standalone: true` so one build of the page can draw both.

Everything else — sources, groups, the importer, the schema, the audit, the relation
graph, scenes, the trace — is the same code answering the same shapes.

### The MCP HTTP endpoint

`POST /http/start` takes `{ port }` only. The host is fixed at `127.0.0.1` in
`startHttp` (`src/tools.js`), so the endpoint is unreachable from another machine and
cannot be widened through the panel or through `settings.json`.

It has no authentication. Every route above sits behind the same-origin check, but
the MCP endpoint does not: any process on this machine that can open a TCP socket to
the port can speak JSON-RPC to it and call every tool the Python server publishes,
`execute_sql` included. Treat loopback as the boundary.

What still applies is everything the Python server enforces on arrival: the read-only
flag, `allowDdl`, the row caps (`DB_MCP_MAX_ROWS`, `DB_MCP_MAX_ROWS_HARD`) and the
global write switch, which that process re-reads out of `settings.json` on every call.
What does **not** apply is the disabled-tool list: `disabledTools` is filtered in the
Host when it registers `mcp__db__*` with DSH, so it narrows the agent's tool list only
and an outside client still sees every tool. Stopping the endpoint (`POST /http/stop`)
or setting `httpEnabled: false` closes it without affecting the stdio path DSH itself
uses.

### Status codes

| Code | Meaning |
| ---- | ------- |
| 200 | success; bodies carry `ok: true` |
| 400 | validation error (`id must match …`, `oracle requires config.serviceName or config.sid`, `group name is required`, …) |
| 403 | `Origin` present and different from `Host` |
| 404 | unknown route, unknown datasource (`unknown datasources: …`), unknown group |
| 405 | method not GET/HEAD/POST |
| 409 | a source already uses this host + port + database + user; the body carries `existingId`. The same status with `code: "would_overwrite"` means the id is taken by a source pointing somewhere else — one `existingId`, two different problems, told apart by that code |
| 500 | unexpected failure, including a Host module that failed to load |
| 503 | not "try again in a moment": the Python server is not ready yet — including the window right after `/mcp/restart`, where the old child has stopped and the new one is still booting. The body carries `code: "restarting"`. A failure the server cannot recover from by waiting is still `500` |

## Tools

Names are prefixed at publication time: `mcp__db__list_datasources` and so on.
`datasource` is optional only while exactly one source is configured. There is no
default source: with several, a call that names none is refused with
`this call did not name a datasource, and N are configured`, and the hint lists the
ids, so the agent asks rather than guessing. An `isDefault` flag left in an older
registry is ignored.

`schema` works the same way one level down, and this was fixed later than
`datasource`: a source can point at a whole server, where the same table name exists
in two schemas (`archive.customer` beside `sales.customer`), while the relation graph
stores a bare table name. The three tools that read one table — `describe_table`,
`get_ddl`, `sample_rows` — and the schema-wide `discover_relations` resolve it in this
order: a named `schema` wins, then the source's pinned schema, then the catalog when
exactly one schema holds the name. More than one and the call is refused with
`customer is in 2 schemas, and this call did not name one: archive (312 tables), sales
(6 tables)` and a hint telling the agent to ask. `discover_relations` refuses with
`this call did not name a schema, and 2 schemas hold tables: …`, because its statement
reads one schema per round trip by construction; its answer now also carries the
`schema` it read. Both refusals say how many tables each candidate holds, at the cost
of one extra round trip, because a bare list of names is a poor question: on the sample
openGauss source the seven candidates are `db4ai` (1), `dbe_perf` (177),
`dbe_pldeveloper` (2), `gaussdb` (520), `ops` (3), `public` (5) and `sales` (6), and
the caller's own work sits in the smallest of them. The count is a fact read off the
catalog; the plugin does not label a schema as "the engine's own", because on that very
source `ops` holds the real `ledger`, `shipment` and `tracking_event` tables. A catalog
that cannot count falls back to bare names. A source whose login sees a single schema
still answers itself, and `list_tables` still lists every schema it can read. Internal
steps that cannot ask a person — the trace walk's entry candidates, the catalog lookups
behind `column_cost` and `propose_relation`, the bundle refresh, and `preview_aliases` —
keep the old fallback to the configured schema or `public`, so an ambiguous name costs
one step of a walk a warning instead of failing the whole call.

Row limits come from the server: `DB_MCP_MAX_ROWS` (default 200) per call, capped at
`DB_MCP_MAX_ROWS_HARD` (default 2000).

Every statement also has a deadline: `statementTimeoutMs` in `settings.json` (default 30000,
`0` disables it), which `DB_MCP_STATEMENT_TIMEOUT_MS` can pin for a whole deployment. The panel
edits it in seconds. It is set per engine — `statement_timeout` on PostgreSQL and
openGauss, `max_execution_time` on MySQL, `call_timeout` on Oracle, and a SQLite
progress handler. A statement that hits it comes back as
`{ ok: false, error: { code: "timeout", … } }`, and the hint says how to raise or
disable the limit. The same number also sets the budget the Host gives the tool call —
the limit plus fifteen seconds, or no budget at all when the limit is `0` — so the
engine's own timeout is what a caller sees rather than a cut-off call.

The four mechanisms are **not** equally strong, and the difference is worth knowing
before you rely on the number:

| Engine | Mechanism | What it actually bounds |
| ------ | --------- | ----------------------- |
| PostgreSQL / openGauss | `statement_timeout` | server-side execution, interrupted reliably |
| MySQL | `max_execution_time` | an optimizer limit on `SELECT` only — a statement that is merely *waiting* runs to completion (`select sleep(60)` returns a row; the same shape against a real table is stopped) |
| Oracle | `call_timeout` | the client's round trip; hitting it also drops the connection |
| SQLite | progress handler | the local VM loop |

So on MySQL the limit is **not** a wall-clock guarantee: it is not a clock, and it
does not cover waiting or non-`SELECT` statements. The refresh watchdog described
in `docs/development.md` is the layer that bounds the whole run regardless.

openGauss deserves its own warning. `SHOW statement_timeout` answers the value that
was pushed — the session really carries it — but on a 5.0.0 build measured while
this was written, no statement was ever interrupted by it: `select pg_sleep(32)`
with the limit at 1.5 s ran the full 32 s, and a 900M-row `generate_series` count
ran to completion. The session variable alone is therefore not evidence that a long
statement will stop. The Host-side budget above is what bounds the call there, which
is why a limit of `0` — no budget — is worth understanding before using it on a
engine that does not enforce its own deadline: with no budget the call simply waits.

Connecting has a deadline of its own (`connectTimeoutMs`, 10 s by default, whole
seconds at the driver). It cannot be delegated to the driver on every engine, so the
connect runs on a thread the plugin stops waiting for. An attempt that outlives that
wait is counted rather than forgotten: each one closes the connection if its driver
eventually returns, and the counts appear on the diagnostics page as running /
cumulative.

The cap and the retry pause are both **per datasource**:

- At most 8 attempts to one datasource may be unfinished at once. A further attempt to
  *that* source fails immediately with `对 <source> 有 N 个连接尝试仍未结束` and a hint to
  wait or restart the MCP server. Every other source is unaffected — a source that
  drops connections must not use up the budget of one that works.
- A timeout opens a **retry pause** on that source (`connectCooldownMs`, 15 s by
  default; 0 turns it off). Inside the window a new attempt returns the same failure
  at once — `the connection did not answer within 10s · N 秒后可重试` — and starts no
  thread. The window lapses by itself, and a successful connect clears it.
- The pause only gates **automatic** attempts: an agent tool call that has to reach the
  database. A person pressing Test in the panel is asking a question now, so
  `test_connection` with `manual: true` clears the window for that source first and
  really connects; if that attempt times out too, the window is armed again. The panel
  always sends the flag, an agent never needs to — and could not make it count if it
  did: the server honours it only in the stdio child the Host started
  (`DB_MCP_HOST_STDIO=1`), so the HTTP endpoint and any client-spawned entry ignore it,
  and the Host strips it from the agent's path before the call leaves. The published
  schema does not offer it either.

Reads additionally run on a server-side cursor
(psycopg named cursor, PyMySQL `SSCursor`) so a wide result set is not pulled into
memory before `max_rows` trims it; writes keep the ordinary cursor.

| Tool | Parameters | Returns |
| ---- | ---------- | ------- |
| `list_datasources` | — | `[{ id, name, kind, target, readOnly, group }]` — `group` is `""` for a source no group names |
| `list_tables` | `datasource?`, `schema?`, `limit?` | `{ datasource, tables: [{ schema, name, type }], schemas: [string], truncated, total }` — every schema the account can read is listed, the engine's own (`pg_catalog`, `dbe_perf`, `mysql`, …) included, so narrow with `schema` when browsing; `limit` defaults to 500 (capped by `DB_MCP_MAX_TABLES`) |
| `describe_table` | `table`, `datasource?`, `schema?` | `{ columns: [{ name, type, nullable, default, primaryKey, comment? }], primaryKey, indexes, comment, rowEstimate }` |
| `list_edges` | `datasource?`, `status?`, `source?` | `{ edges: [{ id, from, to, source, status, condition, note, stats, cost, createdAt, updatedAt }], counts, total, truncated }` |
| `propose_relation` | `from_table`, `from_column`, `to_table`, `to_column`, `datasource?`, `condition?`, `note?` | `{ edge, cost, created, reopened }` — the edge starts as `pending`; `cost` reads the target column's index and the table's row estimate |
| `discover_relations` | `datasource?`, `schema?` | `{ imported, updated, skipped, edges, counts, schema, total, truncated }` — imports the declared foreign keys into the graph; `schema` is the one it read, and a source that holds tables in several schemas is refused with the list rather than half-imported from `public` |
| `mine_relations` | `datasource?`, `schema?`, `limit=20` | `{ mined, ambiguous, imported, updated, skipped, edges, counts }` — mines joins out of the audit log; see below |
| `feedback_relation` | `edge_id`, `verdict`, `reason?`, `note?`, `datasource?`, `fanout?`, `ms?` | `{ edge, cost, previousStatus, indexed, unique }` — `verdict` is `ok`, `too_many`, `missing`, `irrelevant` or `withdrawn`; `ms` records how long this step took; see below |
| `set_relation_condition` | `edge_id`, `condition?`, `datasource?` | `{ edge, changed }` — an empty `condition` clears it |
| `delete_edge` | `edge_id`, `datasource?` | `{ deleted, counts }` |
| `trace_by_key` | `value`, `datasource?`, `entry_table?`, `entry_column?`, `scene?`, `max_depth=3`, `max_rows_per_table=20`, `direction=both`, `confirm_slow?` | `{ value, direction, elapsedMs, scene, entry, summary, nodes, steps, stages, outside, pending, warnings, stoppedAt, confirmTargets }` — walks only `confirmed` and `trusted` edges; `scene` narrows the walk to that scene's tables and reports the rest under `outside`; `nodes` is the same walk as a parent/child tree; `stages` is the scene's business-order reading (null for a free walk); `confirm_slow` takes the **edge ids** whose full scan the caller has agreed to pay for, and `confirmTargets` lists every scan that was refused so one decision covers all of them; see below |
| `list_scenes` | `datasource?` | `{ scenes: [{ id, name, tables, tableCount, note, createdAt, updatedAt, edges, isolated, costly, stages, aliases, inputAlias, weakMatch }], total }` — a scene is a named set of tables, nothing more; `edges` are the confirmed/trusted joins between its members (`{ id, from: { table, column }, to: { table, column }, status }`, read from the relation graph, never stored) and `isolated` lists the members no such join reaches; `costly` names the joins here that would read a whole table (`{ edge, table, column, rowEstimate, reason }`), read off the edge facts so listing a scene runs no statement; `stages` is its business-order reading, `aliases` its declared business keys, `inputAlias` the key the typed value goes into, and `weakMatch` its loose links (an alias column or a weak match whose table or stage has left the scene carries `stale: true`) |
| `save_scene` | `name`, `tables`, `datasource?`, `note?`, `scene_id?`, `stages?`, `aliases?`, `input_alias?`, `weak_match?` | `{ scene, created }` — updates the scene with that `scene_id`, else the one with that name, else creates one; `stages` optionally declares the business reading order, `aliases` the business keys, `input_alias` the key the value is typed into, `weak_match` the loose links (each omit to keep, `[]`/empty to clear); structural checks only — a live compatibility question is `preview_aliases`; a scene holds no joins, so deleting one never loses an edge |
| `delete_scene` | `scene_id`, `datasource?` | `{ deleted }` — removes the table set only; the relation graph keeps every edge |
| `preview_aliases` | `scene_id`, `value`, `datasource?`, `limit=10` | `{ value, keys: [{ alias, table, column, type, hits, samples, ms, truncated, warning }] }` — trial-runs a saved scene's business keys against the live catalog without saving anything; `hits` is a bounded equality count for `value`, `samples` a few real column values, and `warning` covers a stale column, disagreeing type families, a value the column cannot hold and 0 hits; samples and hit counts never reach the audit log. A draft preview passes `aliases` and `tables` together — aliases without `tables` is refused, because the columns cannot be checked without knowing which tables are on screen |
| `sample_rows` | `table`, `datasource?`, `limit=20`, `schema?` | `{ columns, rows, rowCount, truncated }`; `limit` defaults to the panel's `limits.sampleRows` |
| `execute_sql` | `sql`, `datasource?`, `max_rows?`, `full_text?` | `{ columns, rows, rowCount, truncated, elapsedMs }`, or `{ affectedRows }` for a write |
| `execute_sql_many` | `sql`, `datasources?`, `group?`, `max_rows?`, `full_text?`, `merge?`, `order_by?`, `confirm_no_transaction?` | `{ ok, sql, sources: [{ datasource: { id, name, kind, readOnly, target }, ok, columns, rows, rowCount, truncated, elapsedMs, affectedRows? } \| { datasource, ok: false, error: { code, message, hint? } }], failed, changed, partial, merged, mergeSkipped, elapsedMs }` — one statement on each named source, in parallel; every source answers for itself and one failure does not fail the call; `merged` is `{ columns, rows, rowSources, rowCount, stackedTotal, truncated, partial, order }` or `null`; see below |
| `explain_query` | `sql`, `datasource?` | `{ sql, plan }` (engine-specific text) |
| `get_ddl` | `table`, `datasource?`, `schema?` | `{ ddl, source: 'sqlite_master' \| 'columns' }` |
| `test_connection` | `datasource?` or `kind`+`config`+`password?`, `read_only?`, `manual?` | `{ ok, latencyMs, message, detail: { stage, server, database, user, schema } }` |
| `session_scope` | `datasources?`, `all?` | the limit saved for this conversation; `all: true` or an empty list lifts it |

`session_scope` is not an MCP tool: the Host registers it next to the twenty-one bridged
ones, so the model sees twenty-two tools and a conversation can narrow itself. While a
limit is saved for the calling conversation, `list_datasources` only returns the allowed
rows, a call that names another source fails with `user_error`, and a call that omits
`datasource` either picks the single allowed row or asks for one. `test_connection`
cannot be used with an inline `kind` + `config` while a limit is active, because that
would sidestep the check. Conversations without an entry — and entries with an empty
list — keep access to everything.

### Multi-source runs

`execute_sql_many` is `execute_sql` for a fan-out: one statement, one connection per
named source, all at once. The sources are named with `datasources` (ids from
`list_datasources`) or with `group` (that tool returns each source's `group`, `""` for
a source no group names), and a `datasources` list wins when both are sent. There is
no "all sources" mode: a call that names nothing is refused with `a multi-source run
must name its sources`, because the convenient default is the one that writes to a
database nobody meant to touch. A group no source carries is refused with the labels
that do exist, a declared but empty group is refused too, and repeated ids collapse to
one. The cap is 16 sources per call (`MAX_FANOUT`); past that it is a batch job
wearing a query's clothes. A call opens one connection per named source in a single
wave — `MAX_PARALLEL` is `MAX_FANOUT` — so a 16-source call is 16 sockets at once
rather than two rounds of eight. Splitting it into waves would add a second round to a
wide fan-out for no gain, and could push a legitimate call past the statement deadline,
which would make a slow statement arrive looking like a broken tool.

The statement is admitted once, before any connection opens, so a refusal costs no
sockets: one statement per call, exactly as `execute_sql`, with the same wording for
the refusal. A statement that only reads then runs with no further ceremony,
whatever the sources are. A statement that changes data is the interesting case. On
**one** named source it goes through that source's own gates in `execute_sql`'s
order — the global write switch, that source's `readOnly` flag, and `allowDdl` for
DDL — so a fan-out that names one source behaves exactly like the source's own tool.
Across **several** it is refused unless `confirm_no_transaction: true`: there is no
cross-database transaction, so one shard can commit what another refuses, and no
rollback reaches the half that landed. The flag is the caller's assertion rather
than a check — the server's own rule is only that a changing statement on more than
one source does not run without it, and it is ignored when it is not needed.

Then each source answers for itself, and a source that fails does not fail the call:
it comes back as `{ datasource, ok: false, error }` inside `sources[]` and its id is
listed in `failed[]`, while the shards that answered keep their rows. `ok` is false
only when nothing answered at all — then `mergeSkipped` is `no source answered` and
`error.message` joins every shard's message. A successful source card is
`{ datasource, ok, columns, rows, rowCount, truncated, elapsedMs }`, plus
`affectedRows` for a write. `changed` says whether the statement wrote, and the
top-level `partial` is true only for a half-applied write: `changed` and at least one
source failed.

`max_rows` caps each source's list, not the total — an unnamed call falls back to the
panel's `maxRows` setting and every value is bounded by the hard limit
(`DB_MCP_MAX_ROWS_HARD`, 2000) the way `execute_sql` is. That fallback is shared, not
this tool's own: it is the same `limits.maxRows` that `execute_sql` reads and that the
Tools page writes from its Context optimisation card's *Query rows* box. So the panel's
SQL page does not rely on it — it sends its own *rows per source* number on every call,
taken from the box under the statement (1 to 2000, default 2000). That is the page's own
cap, and having one is the point: a fan-out can be made cheap without changing the row
count the agent's other queries use. The merged table has its own cap of that same hard
limit, applied after stacking, and reports it as `merged.truncated`.

With `merge` on — the default, and `merge: false` leaves `merged` and `mergeSkipped`
both null because nothing was skipped, the caller said not to — `merged` is one table
from every source that answered: `{ columns, rows, rowSources, rowCount, stackedTotal,
truncated, partial, order }`. `columns` and `rows` keep the shape a single source's
answer has, and a row is never widened with a source field; `rowSources` is a parallel
list of source ids, one per row, in the same order — after any sort and after the cap —
so the same index names the source in both. `rowCount` is how many rows the table holds
and `stackedTotal` how many were stacked before the merged cap was applied, so the two
are equal unless `truncated` is true. Rows are stacked in source order and **never
deduplicated**: two shards of one schema legitimately hold different rows, and a merge
that dropped them would answer a different question. Only sources whose column lists
agree are stacked, compared by position and case-insensitively (`Amount` and `amount`
are one schema with different handwriting, a second column that means something else is
drift); drift yields no table and a `mergeSkipped` naming both sides. A statement that
changes data returns counts rather than rows, so `mergeSkipped` says `a statement that
changes data returns no rows to merge` instead of leaving the silence to be inferred.

`order_by` sorts the merged table and only the merged table: a list of column names,
`"col"` ascending and `"-col"` descending, matched case-insensitively, with NULLs
last in both directions. A name the merged table does not hold is a `user_error`
listing the ones it does. `merged.order` echoes the keys actually applied, and
`merged.partial` is the table's own flag, deliberately wider than the top-level one:
it means *this is not the whole answer* — some source failed, one source's list was cut
at `max_rows`, or the merged table itself hit its own cap. The SQL page never sends
`order_by`: it sorts and filters in the browser over the rows it already holds, by
clicking a column header or typing one word into the search box above the table (it
looks in every cell of every row), so neither costs a second query. The parameter stays
on the tool for callers that want the server to do it.

One thing this is not: **a distributed query.** Each statement runs independently on
its shard, so a `limit` written inside the SQL applies per shard, not to the merged
result, and `count(*)` comes back as one count per shard which the caller has to add
up. The merge is a concatenation done after the fact, not a coordinator's plan; when
the question needs one total, aggregate outside the fan-out or ask the shards and sum
them yourself.

Failures come back as `{ ok: false, error: { code, message, hint? } }` with

| Code | Meaning |
| ---- | ------- |
| `user_error` | the request is wrong: unknown datasource, refused write, bad table name, a DDL statement on a source that has not opted in |
| `db_error` | the engine refused or failed: authentication, syntax |
| `timeout` | the statement ran past `DB_MCP_STATEMENT_TIMEOUT_MS` and was stopped |
| `infra_error` | the plugin could not get that far: interpreter missing, venv broken |

`message` stays English on purpose: the same string is read by the agent, which has
no locale, and a translated sentence there would be worse than an accurate one. The
panel is the part that has a language — it translates `code` itself and keeps the
English `message` in parentheses, so the person pasting a report still has the exact
string the driver produced. A code the installed page has never heard of falls back to
`message` rather than showing the code, which is what keeps an old page working against
a newer server.

## The bundled skill

The package ships one skill, `db-relations-from-code`, under `skills/`. It is the
reading list for the case this plugin exists for: a datasource whose engine declares no
foreign keys, so `discover_relations` imports nothing and `trace_by_key` has no edges to
walk. The body explains how to find the joins in the application instead — MyBatis
mappings, JPA entities, hand-written DAOs, a `WHERE a.x = b.y` in a query — how to prove
each candidate against the data before proposing it, and how to drive
`propose_relation` and `feedback_relation` until the edges are `trusted`.

`src/skill.js` registers it as a skill provider on the host's `skills` service. Three
properties of that registration are deliberate:

- **One copy.** The body is the file in this package, read at invocation time, not a
  second copy written into a skill root on install. A copy under `.dsh/skills` or
  `.agents/skills` would take precedence (rank 100/500 against this provider's 600), so
  two copies would mean an edit to the shipped file silently doing nothing.
- **Registered on a nested fiber.** `skills` is not in this plugin's own `inject`, so a
  host without a skill registry — the standalone `dsh-db-mcp ui`, a bare MCP client —
  still gets the panel and the tools; the provider simply is not registered there.
- **It fails quiet.** A missing or malformed `SKILL.md` makes `list()` return no
  candidates instead of throwing, because a throw inside `list()` fails the whole skill
  catalog, taking every other skill down with it.

| Detail | Value |
| ------ | ----- |
| Provider name | `db-mcp` |
| Skill name | `db-relations-from-code` |
| Rank | 600 (a packaged provider; local roots win) |
| Source | `bundled` |
| Path | `skills/db-relations-from-code/SKILL.md` |
| `resourceBase` | the same directory, so the body's `references/entry-points.md` resolves |
| Invocation | model and user, both |

The file keeps its YAML frontmatter — `name`, `description`, `compatibility` — so it is
still a valid standalone skill for anyone who copies it into a skill root. The provider
strips the frontmatter from the body it serves, because `name` and `description` already
reach the model through the catalog. The flat `key: value` subset is parsed by hand; a
wrapped value (continuation lines indented under its key) is joined back into one line,
and a YAML parser is not a dependency this plugin takes on for one file.

What does not refresh: a change to the *description* reaches the catalog at the next
`skills/change` or restart. The body is re-read on every `get()`, so an edit to the
instructions takes effect on the next invocation.

## Files

All under `$DSH_HOME/db-mcp` (override with the `runtimeDir` option), mode `0600`,
written atomically via a temporary file plus rename. On POSIX the files and the
temporary files are set to `0600`; on Windows they rely on the user directory's
default access control, which is why the runtime directory should stay under the
user's own profile. `secret.key` is created once and never rewritten by the Host.

`datasources.json`

```json
{
  "schemaVersion": 1,
  "updatedAt": "2026-11-07T09:00:00.000Z",
  "groups": ["docker"],
  "datasources": [
    {
      "id": "pg-demo",
      "name": "PostgreSQL demo",
      "kind": "postgres",
      "group": "docker",
      "config": { "host": "127.0.0.1", "port": 5432, "database": "demo", "user": "demo", "schema": "public" },
      "readOnly": false,
      "allowDdl": false,
      "tags": [],
      "createdAt": "…",
      "updatedAt": "…",
      "lastProbe": { "ok": true, "message": "PostgreSQL 15.19 · demo@demo · select version() ok", "latencyMs": 140, "at": "…" }
    }
  ]
}
```

A writable source may write to every schema its login can see — there is no
per-schema allow list. The remaining per-source choice is `allowDdl` (below).

A registry from the earlier builds carries `schemas: { mode, names }` or a
`writableSchemas` list. The Host drops both keys once, on mount: neither is read
any more, so nothing is carried over.

`secrets.json` holds `{ "schemaVersion": 1, "secrets": { "<id>": { "password": "v1.…" } } }`
and is read only by the Host and its Python child. It is never sent to the page, with
one exception: a datasource bundle exported with `plaintext: true` — the *Share* tab's
**Export the list** — writes each saved password onto its entry in the clear, so that
file is a password and has to be handled as one. See [safety.md](safety.md#exporting-the-list).

Each password is an AES-256-GCM envelope:

```
v1.<iv base64url>.<tag base64url>.<ciphertext base64url>
```

The key lives next to it in `secret.key` (32 random bytes, base64url, mode `0600`),
created on first use and never rotated by the plugin. The data source `id` is the
additional authenticated data, so an envelope moved to another source fails to
decrypt instead of quietly returning the wrong password. A plaintext value left by
an older build still opens, and the next write replaces it with an envelope.

What this protects: a copy of `secrets.json` on its own — a backup, a sync folder,
a file pasted into an issue — no longer carries any password. What it does not:
anything that can read both files as your user can still decrypt them. Delete
`secret.key` to make every stored password unreadable at once; the panel then asks
for them again instead of reporting a bogus authentication failure.

A stored password belongs to one connection, not to one row id. Pointing a source at
another engine, host, port, database or user makes the stored password inapplicable,
so `POST /datasources/save` deletes it and answers with `secret: { cleared: true,
moved: true, needsPassword: true }`; the panel then says it has cleared the password
and asks for it again. A password typed into the same save is the one that gets
stored, and `POST /datasources/test` uses a typed password in preference to the
stored one — including for a draft whose `id` still names the saved row but whose
target no longer matches it. Renaming a source or flipping `readOnly`/`allowDdl` is
not a target change and keeps the secret. DBeaver import and share-bundle import do
not rewrite a connection, so neither can carry a password across one.

The two permissions follow the same rule, and the same save answers for them:
`readOnly` and `allowDdl` were decisions about one connection, so a target change —
**including a different user** — forces both back to `readOnly: true` and
`allowDdl: false` in the registry regardless of what the request asked for. The body
then carries `permissions: { reset: true, readOnly: true, allowDdl: false,
droppedWrite, droppedDdl }`, where the two `dropped*` flags say whether anything was
actually taken away, so a caller can distinguish "nothing to withdraw" from
"withdrawn". A brand-new source is not a move, and a rename or a password-only save
is not one either.

`settings.json` holds `{ "allowWrite": false, "auditLog": true, "auditRetentionSegments": 0, "httpEnabled": true, "httpPort": 8765, "disabledTools": [], "textPolicy": "auto", "statementTimeoutMs": 30000, "cost": { … }, "updatedAt": "…" }`.
Those are the fields this release writes, not the only ones the file may hold: saving one of
them preserves any other key it finds — a knob a newer version added, or something typed in by
hand — and the same is true inside `limits`, `cost` and `catalog`. A missing or corrupt file has
nothing to preserve, so it is rewritten from these defaults. A file saved with a UTF-8
byte-order mark — what PowerShell 5.1 and several editors write without asking — is read as
its text, because a BOM that made every setting silently unreadable would be worse than none.
`limits` holds `{ "sampleRows": 20, "maxRows": 200 }`: the row counts handed to `sample_rows`
and `execute_sql` when the model does not name one — each tool reads its own number, so the
sample box controls samples and the query box controls queries. A value out of range is refused with
`400 bad_setting` rather than clamped, so a limit that is stored is a limit that will be used.
The Host injects them into the agent's calls, and the Python server re-reads the same
two numbers out of this file as its own default, so an outside client that names no limit gets
the panel's number too.
`cost` holds `{ "slowMs": 200, "timingWindow": 5, "trustSamples": 3, "bigTableRows": 1000000 }`:
the four thresholds that decide what a traced step may cost. They are set on the relation
graph page and read by the Python server on every decision, so a change applies to the next
trace without a restart. Out-of-range values are refused by `POST /settings`; a file edited by
hand is read back with the out-of-range entries replaced by these defaults, since there is no
request to answer. See [How an edge earns trust](#how-an-edge-earns-trust).
`textPolicy` is `auto` (default) or `full`: how a cell longer than 200 characters is
rendered into the model context. `auto` keeps the first and last 50 characters around a
`…(N chars)…` marker, `full` returns the value untouched, and blob cells are compressed to a
size tag either way. The marker is English like every other string the Python server emits:
it has no locale service to ask, and a reader that is a model does not need one. The policy
is applied when the result is rendered, so the rows themselves are never truncated.
`POST /settings` refuses a value that is neither; a hand-edited file with an unknown value is
read as `auto`. The Python server re-reads it out of this file on every
call, so changing it applies to the next statement without a restart.
`statementTimeoutMs` is the deadline for one statement, in milliseconds: `30000` by default and
`0` for no limit. It is the same number `DB_MCP_STATEMENT_TIMEOUT_MS` sets, exposed where a user
of the panel can actually reach it — the variable belongs to the environment of the Python child,
which a panel user cannot change and which an outside client's process may never have. The file is
read on every call, so a change applies to the next statement. An exported
`DB_MCP_STATEMENT_TIMEOUT_MS` still wins, because that is how an operator pins the limit for a
whole deployment, exactly as `DB_MCP_TEXT_POLICY` wins over `textPolicy`. `POST /settings` refuses
a value outside 0–86400000 with `400 bad_setting`, and a number sent as a float is refused rather
than truncated, so `5.9` cannot quietly become five. The number also sets the budget the
**Host** gives the tool call itself: that budget is the limit plus fifteen seconds, so the engine
can report its own timeout before DSH cuts the call off — and a limit of `0` means no budget at
all, which is the only way a statement can run as long as the database allows. See
[the tools chapter](#tools) for what each engine actually bounds.
`disabledTools` lists tool names without the `mcp__db__` prefix (for example `["get_ddl"]`):
those are left out of the agent's registry, while the Python server keeps serving them over
stdio and HTTP.
Saving a new list publishes it by restarting the tool bridge, and the save returns before
that restart finishes — the registry is stale for the few seconds it takes (roughly 4s on
this machine, of which ~700ms is the Python server coming back up). A tool disabled in that
window is still callable, and one just re-enabled stays hidden. This is deliberate: the
write is fire-and-forget (`void bridge.restart().catch(() => {})` next to the settings save)
because the alternative is every settings save blocking on a multi-second restart, and the
panel would look hung. The visible consequence is that "Restart MCP" is still the honest way
to be sure a tool list took effect now.
`allowWrite` counts only when it is exactly `true`; `httpEnabled` defaults to `true`, and
`httpPort` must fall between 1024 and 65535 (the server moves to the next free port when
Windows refuses the requested one, and the panel shows the port actually in use).
A boolean field sent as something other than `true`/`false` is not read as `false`: the
value already stored is kept and the request is refused with `400 bad_setting`, so a typo
cannot silently turn the write switch off.

`auditRetentionSegments` is how many rotated segments are kept, counted rather than
timed: `0` (the default) keeps every one of them, and `1`–`200` keeps only the newest
that many, deleting the oldest past that — at the next rotation, and immediately when
this setting is saved. A value outside that range is refused with `400 bad_setting`.
The live `audit.jsonl` is never deleted: it is the record being written, not history.

`sessions.json` holds the conversation limits:

```json
{
  "schemaVersion": 1,
  "sessions": { "session-617a10ed-…": { "ids": ["pg-demo", "oracle-demo"], "updatedAt": "…" } }
}
```

A conversation missing from that map, or listed with an empty `ids`, may use every
data source.

Two files belong to the command line and are ignored by the plugin:

`install.json` records where `dsh-db-mcp` found the package when `setup` or
`client-config` last ran, and which of the three install shapes it was:

```json
{
  "packageRoot": "C:\\Users\\you\\AppData\\Roaming\\npm\\node_modules\\dsh-db-mcp",
  "mode": "global",
  "version": "1.0.0",
  "platform": "win32",
  "architecture": "x64",
  "node": "v22.19.0",
  "updatedAt": "…"
}
```

`packageRoot` is a directory by design: no version number and no `npx` hash, so an
in-place upgrade keeps it valid. `mode` is `global`, `project` or `source`, and it
decides whether that path is the answer — a global install is resolved against the
*running* node instead, because `nvm use` moves it (see
[cli.md](cli.md#where-the-launcher-looks)). `mcp` never rewrites this file. The rest is
provenance for the person reading it.

`dsh-db-mcp-launcher.mjs` is the script a client entry starts. It is generated from
`launcherScript()` in `src/host.js`, resolves the package on every start (see
[cli.md](cli.md#where-the-launcher-looks)) and hands over to `src/cli.js mcp`. It can be
regenerated at any time by running `client-config` again, and it holds no secret.

`relations/<sourceId>.json` holds the relation graph of one datasource — the only
place that answers "what joins what". An inline source gets `inline-<hash>.json`.
The Python child owns these files; the panel never writes them, it asks a tool.

**More than one Python child can hold that pen.** The Host runs one over stdio, every
outside client that was configured for stdio spawns its own, and `--http` starts
another if the panel turned the endpoint on — so the count follows how many clients
are open, not a fixed two. Each of them may read, edit and rewrite the same document
at any moment. Every mutation therefore takes `<file>.lock` beside it
(`msvcrt.locking` on Windows, `fcntl.flock` elsewhere) around the same in-process
thread lock, and publishes through a temp file plus `os.replace`; a reader sees the
old document or the new one, never a half-written one, and two writers never lose
each other's edge. A lock file that cannot be created degrades to unlocked rather
than failing the call — the atomic replace still keeps a torn document off disk.

```json
{
  "schemaVersion": 1,
  "datasource": "pg-demo",
  "kind": "postgres",
  "updatedAt": "…",
  "edges": [
    {
      "id": "e_9c1f2a",
      "from": { "table": "t_trans", "column": "order_id" },
      "to": { "table": "t_order", "column": "id" },
      "source": "fk",
      "status": "confirmed",
      "condition": null,
      "note": "t_trans_order_id_fkey",
      "stats": {
        "confirmCount": 8, "rejectCount": 0, "lastVerifiedAt": "…",
        "avgFanout": 1.0, "hitCount": 8,
        "indexed": true, "unique": true, "rowEstimate": 1200,
        "timings": [12, 9, 14, 11, 10], "lastMs": 10, "avgMs": 11.2
      },
      "history": [{ "at": "…", "action": "created", "by": "agent", "note": null }],
      "createdAt": "…",
      "updatedAt": "…"
    }
  ]
}
```

`from` is the side that holds the key (the child table), `to` is the side it points
at. `source` is `fk` (imported from the catalog by `discover_relations`), `manual`
(proposed by a person or a model), `inferred`, or `audit_mined`. `status` is
`pending`, `confirmed`, `trusted`, `stale`, or `rejected`; only `confirmed` and
`trusted` are followed. `condition` narrows a join the key alone does not express
(`when status = 'POSTED'`). `history` keeps the last 50 actions. A missing file is
an empty graph, not an error; a corrupt one is reported rather than reset, because
resetting would throw away joins somebody confirmed by hand.

`stats` also carries what the edge costs, and every edge is returned with a `cost`
object holding the same values: `indexed` (is the target column the leading column
of an index or a single-column primary key — `null` when the catalog could not be
read), `unique`, `rowEstimate` (the engine's own estimate: `pg_class.reltuples` for
PostgreSQL and openGauss, `information_schema.TABLES.TABLE_ROWS` for MySQL,
`ALL_TABLES.NUM_ROWS` for Oracle — never a `count(*)`), `timings` (the last
`cost.timingWindow` measured step durations in milliseconds, five by default),
`lastMs`, `avgMs`, and `needsConfirm`.
`propose_relation` and `feedback_relation` fill `indexed` / `rowEstimate` from the
catalog; every trace adds the step durations it measured to `timings`.

### How `trace_by_key` walks

`trace_by_key` answers "where does this value appear, and how do those rows
connect". It starts at one column, then follows graph edges one hop at a time:

- **Entry.** With `entry_table` + `entry_column` it uses exactly that column. With
  only a value it probes candidates in order — columns the graph already points at,
  then the primary key, then indexed columns whose name looks like a key — stopping
  at the first column that holds the value. Probing is capped at 8 columns and 3
  seconds, and `entry.candidates` reports what was tried.
- **Direction.** `from` holds the key, `to` is the row it names. Leaving `from` goes
  `up` to the referenced row; leaving `to` goes `down` to the rows that reference it.
  `both` does each.
- **Only confirmed edges.** `pending`, `stale`, and `rejected` edges are never
  walked. A pending edge that would have continued the walk is listed under
  `pending` with the reason, so a trace that stops early says why.
- **The value never enters the SQL text.** Every statement binds it (`?` / `%s` /
  `:1`), and `condition.binds` carries the real value; `sql` is safe to log.
- **Bounded.** `max_depth` is clamped to 1–6, `max_rows_per_table` to 1–200, and a
  step reads one row more than the cap to know it truncated. Revisiting the same
  `(table, column, value)` stops the walk.
- **Reported, not hidden.** A step with no rows is `status: "empty"` — the chain
  breaks there. `warnings` carries `no_edges` (nothing to follow yet), `edges_pending`
  (edges exist but all are still waiting for confirmation), `no_entry`,
  `schema_ambiguous` (the entry table name lives in more than one schema and the
  call named none, so nothing was probed — the message lists the candidates),
  `probe_timeout`, `probe_failed`, `step_failed`, `depth_limit`, and `step_limit`;
  `stoppedAt` names the table and reason for each dead end.
- **The depth cap is one line, not one per table.** A graph with a cycle
  (`order_item → sales_order → order_item`) puts every step at the cap, so a warning
  per capped step would be five lines each naming a table already on screen. The cap
  is reported once, and only for tables the walk never read: `max_depth 3 left 2
  table(s) unread: category, stock_move; raise max_depth to read further`.
- **A full scan asks first.** A join whose target column has no index and whose
  table the catalog estimates at a million rows or more is not run: the step comes
  back as `status: "needs_confirm"` with `sql` empty, `rows: 0`, and the cost it
  would pay, and `summary.needsConfirm` counts them. An unknown row estimate or an
  unknown index never blocks — a catalog that cannot be read must not freeze the
  walk. An edge whose last few steps are *all* far over the slow threshold also asks,
  whatever the catalog thinks of its size: five bad samples in a row say more about
  the next walk than any estimate.
- **One decision for every refused step.** `confirmTargets` lists each refused hop
  with its `table`, `column`, `rowEstimate`, `edge` id and the reason it was refused,
  so five expensive steps need one answer, not five separate runs. Pass the edge ids
  you approve as `confirm_slow: ["e_1a2b", …]`; only those steps run, and the rest
  still come back as `needs_confirm`. A boolean `true` is deliberately not honoured
  by the agent tool — a blanket yes is how a whole table gets read by accident — it
  exists only for the panel's own route. An approved scan still obeys the statement
  timeout and the row cap, and a step that times out is marked `timedOut` with a note
  rather than quietly reported as empty.
   Business-key and weak-match lookups join this gate. Their `edge` id is a **query
   id** — `alias:<sha1(table,column)[:12]>` or
   `weak:<sha1(fromTable,fromColumn,toTable,toColumn,op,minutes)[:12]>` over
   case-folded names — not a relation edge. Identical queries share an id and appear
   once in `confirmTargets`. These ids must **never** be passed to
   `feedback_relation`, which only accepts real relation edge ids. Each column is
   judged on its own cost: a partly blocked alias stage keeps the rows already found
   and reads `pendingConfirm: true` (never `0` rows, `missed` or `incomplete`), and
   only queries that would actually run (a bound value exists and source values are
   present) ask for approval. `summary.needsConfirm` counts refused walk steps plus
   pending alias/weak stage rows, so a scene with no walk steps still reports the
   block. The no-entry early return carries the same approval list and returns its
   own `confirmTargets`.
- **Every step is timed.** Each step reports `ms`, and a finished trace writes the
  durations of the steps it actually ran onto their edges, where `lastMs` / `avgMs`
  keep the last `cost.timingWindow` (five by default).
- **The walk is also a graph.** `nodes` holds the same steps linked by `parent`, with
  `children` under each node, so a reader can see which join reached which table.
  Each node carries what the panel needs to render it without re-reading `steps`:
  `condition` (with the bound `binds`), `sql`, and `sample`. `steps` is still the flat
  list and the only source of truth — the graph is a reading of it, and the panel's
  graph is built from `steps`. Every node has exactly one parent, so the graph is a
  tree and the panel can lay it out without crossing a line.
- **A table is walked once.** When the walk would reach a table it already read, it
  skips that candidate: the rows were fetched upstream, and a second node would only
  repeat them. A table therefore appears at most once in `steps` and in `nodes`, and
  there is no `repeated` flag or `summary.repeated` counter. A step reached straight
  from its own table is still a genuine continuation — a self-referencing key
  (`manager_id -> employee.id`) reads new rows on every hop — so that one is walked;
  a table that comes back after a detour through other tables is not.
- **A scene narrows what may be read.** Passing `scene` restricts the walk to the
  tables that scene names. A join leading out of the set is not followed: the table is
  recorded under `outside` with the join and the reason, and `summary.outside` counts
  it. A scene holds table names only — never joins — so saving or deleting one cannot
  change the relation graph.

### Scenes

A scene is a named set of tables for one datasource, stored beside the relation graph
in `<runtime>/scenes/<source>.json`. It exists so a walk can be scoped to "order to
cash" without narrowing the graph itself. `list_scenes`, `save_scene` and
`delete_scene` manage them; `save_scene` updates by `scene_id` first, then by name
(case-insensitively), and creates only when neither matches. Duplicate tables collapse,
and the limits are 50 scenes per datasource and 500 tables per scene.

A scene holds a membership list and nothing else — no edges, ever. The edges its
members share are read out of the relation graph on every `list_scenes` call and
returned as `edges` (only `confirmed` or `trusted` joins whose *both* ends are in the
scene, each `{ id, from: { table, column }, to: { table, column }, status }`), with
`isolated` naming the members no such join reaches. Both fields are derived, so they
are never written to the scene file, and removing a scene leaves every edge in the
graph untouched. That is why the panel's scene page sends "add a join" to the
Relations page instead of offering a second place to type one.

A scene may also declare `stages`: an ordered reading of the walk in business
terms. `save_scene(..., stages=[...])` takes up to 50 entries of
`{ name, table, locate, displayColumns, statusColumn, statusLabels, amountColumn,
timeColumn }`; `name` and `table` are required, `locate` is `edge` / `alias` /
`weak`, at most four `displayColumns` are kept, `statusLabels` maps a raw value to
the word a reader sees, and every stage table must be a scene member. Passing
`stages=None` leaves them alone and `stages=[]` clears them; `list_scenes` returns
them under each scene's `stages`.

#### Business keys and weak links

A stage whose business term is not a column name can be located two other ways.
`locate: "alias"` means the stage is reached through a declared business key, and
`locate: "weak"` means through a loose match that is reported but never walked.

`save_scene(..., aliases={...})` declares the keys: a name mapped to the columns
that carry it, `{"流水号": [{"table": "t_order", "column": "order_no"}]}`. A key may
name several tables — that is the point, since the same business number is stored
under different column names in different tables. Up to 20 keys and 50 columns **in
total** across all keys; every named column must be a scene member. `input_alias` names the one key the
typed value is typed into, and it is required whenever any stage locates by alias
(`save_scene` refuses the save with `user_error` instead of guessing). Omitting
`input_alias` leaves an existing one alone; sending it empty (`""`) clears it, which
is how the panel drops the input key when that key is deleted.

At trace time the typed value is bound to each target column by its *family*
(`char` / `number` / `date`, from `engines.column_family` on the live type) rather
than by its exact type, so a key stored as `VARCHAR` in one table and `NUMBER` in
another still compares. A value a column's family cannot hold is skipped with an
`alias_bind_failed` warning — a bad key must not fail the walk. Each alias lookup
is a bounded, bound-parameter query under the statement timeout; a timeout makes the
stage `incomplete` (with an `alias_timeout` warning) rather than zero rows.

`save_scene(..., weak_match=[...])` declares the loose matches:
`{ fromStage, fromColumn, toColumn, op }` with `op` one of `eq`, `same_day`,
`within_minutes` (a positive minute count, default 60), up to 20 entries. `toColumn`
is written `table.column`. A weak match binds at most `IN_VALUE_CAP` (50) source
values into the destination query: `eq` becomes an `IN (…)` list, `same_day` a bound
half-open day range and `within_minutes` a bound timestamp range — conditions on the
bare target column, with no function wrapped around it so an index can still serve
the query. The statement is row-capped and timed out like any other lookup; when the
source holds more than the cap the row says `inTruncated: true` and shows the cap.
Weak rows appear under `stages.weak` and *never* as a walk step: they do not seed
the BFS, do not enter `summary.tablesHit` or `summary.steps`, and are never written
into the relation graph. Each carries `matchRule` — the text a reader sees, such as
`Order.created_at → t_ship.created_at + same day`.

`preview_aliases(value, scene_id?, aliases?, tables?)` trial-runs business keys
against the live catalog before saving. Pass a **saved** scene's `scene_id`, or send
the unsaved draft's `aliases` and `tables` directly (an empty alias object still
counts as a draft) — the panel previews what it is about to save, not what was saved
last time. Draft aliases are validated with the same rules as `save_scene`, and the
live catalog is always the whitelist, so a preview never writes a scene and a scene
file can never reach SQL. It returns one row per alias column — `{ alias, table, column, type, hits, samples, ms,
truncated, warning, zeroHits }` — where `hits` is a bounded, bound-parameter equality
count for `value` and `samples` a few real values of the column (no `DISTINCT`; the
driver's own limit keeps it bounded, so an unindexed key is not a whole-table scan).
`zeroHits` is an independent flag for "this column was queried and matched nothing",
set even when a type-family warning is also present, so the panel's acknowledgement
checkbox cannot be hidden by a warning. Warnings cover a column that has left the
catalog (`stale`), a family that disagrees with its siblings, and a value the column's
family cannot hold. None of these blocks the save; the panel simply asks for an
explicit acknowledgement when a previewed key found nothing. Samples and hit counts
stay in the tool's return value and are never written to the audit log.

A table reachable both by a confirmed edge and by a declared alias is read once: the
declared locate wins, and the walk's own step for that table is not printed a second
time in `stages.rows`.

When a scene has stages, `trace_by_key` returns a `stages` view beside `steps`:
`{ mode: "scene", scene, rows, other, weak }`. `rows` has one entry per declared
stage in business order — `{ stage, table, locate, found, missed, parent, step,
status, statusValue, amount, time, display, detail, feedback }`. A stage the walk
did not reach is a grey placeholder (`missed: true`, `found: 0`, `step: null`) so
the broken link is visible; an alias or weak stage adds `matchRule`, and a timeout
adds `incomplete: true` (`missed` stays false, because a timeout is not the same as
"no row"). A stage whose lookup was refused for cost reads `pendingConfirm: true`:
it keeps the rows already found, and is never shown as `0` rows, `missed` or
`incomplete`. `summary.needsConfirm` counts those pending rows too, so a scene with
no walk steps still surfaces the block in the panel's approval bar. Stage amounts,
times and status come from the **full** result row, not the capped sample (a value
past the sixth column is still read), while the sample shown to the reader stays small;
the whole row never reaches the panel. A hit carries its sample values through
`display`, `status`, `amount` and `time`, and keeps the SQL, binds, timing and edge in
`detail` for the panel to unfold. Tables outside the declared stages are listed under
`other` instead of being dropped. A free walk, or a scene with no stages, has no `stages` field. On the panel's
Trace tab the scene dropdown is the single scope control: *Whole graph* is a free walk,
a scene narrows the walk to its tables. A scene that declares stages is read as stages
by default, with a small **By stage / As graph** switch for the same walk; the whole
graph and scenes without stages have only the graph reading. The panel never shows an
internal verdict token where a person expects a word.

### How an edge earns trust

Every edge starts `pending`. `feedback_relation` is how a walk changes that, and
the verdict decides what happens next:

| Verdict | `reason` | Status becomes | Effect |
| ------- | -------- | -------------- | ------ |
| `ok` | — | `confirmed`, or `trusted` once earned | the edge is followed from now on |
| `too_many` | `wrong_column` / `needs_condition` / `not_unique` | `stale` | stops being followed until fixed |
| `missing` | — | `stale` | a row that should have been reached was not |
| `irrelevant` | — | `rejected` | blacklisted; only proposing it again lifts it |
| `withdrawn` | — | `pending` | takes back a confirmation that was given by mistake |

`trusted` is recomputed on every `ok`, never latched, and needs all four: three
confirmations **in a row**, an average fanout of 5 or less, and the last few measured
steps all faster than the slow threshold (`cost.slowMs`, 200ms by default) — at
least `cost.trustSamples` (three) of them, so an edge nobody timed cannot be trusted.
An index is a bonus, not a condition: an unindexed column that is genuinely fast
earns trust all the same. `too_many` and `missing` clear the run of confirmations, so
the count starts again from zero; `irrelevant` does not — "this edge has nothing to
do with the value" says nothing about whether the join is right, and it is undone by
proposing the edge again. `rejectCount` is kept for the history and the panel, not as
a gate.

A confirmation given by mistake is undone by `withdrawn`, not by a rejection: the
edge goes back to `pending`, `confirmCount` starts again from zero so trust has to be
re-earned by measurements, and the withdrawal is written into the history. The cost
figures and timings stay — they measured the column, not the decision. An edge that
is not `confirmed` or `trusted` has nothing to withdraw and answers `400`. On the
panel every `confirmed`/`trusted` row carries **Withdraw confirmation** next to its
record, which is the door this verdict opens.

Trust is withdrawn when the measurements turn against the edge. When a trace writes
its timings, a trusted edge whose **majority** of recent samples are over the slow
threshold drops back to `confirmed` and the change is written into the edge history
once ("trust withdrawn"). One slow sample among four fast ones is noise and changes
nothing; a growing fanout does the same thing through the next verdict. `confirmed`
still walks, but stays visible as something a person vouched for rather than
something measured.

Three of those thresholds are editable on the relation graph page, together with the
large-table cut-off (`cost.bigTableRows`, a million rows by default); the fanout cap
and the "five times the slow threshold" factor stay constants. They live in
`settings.json` under `cost`, and the Python server re-reads them each time it
decides, so a change applies to the next trace without a restart.

A `stale` edge returns to `pending` when it is proposed again or when
`discover_relations` finds its key in the catalog; the next trace then has to earn
its confirmation back. `set_relation_condition` never changes a status on its own,
so adding a filter cannot silently re-enable a join that was rejected for a reason.

A condition that names a column the table does not have costs the narrowing, not
the walk: that step is retried without the condition, reports the statement that
actually ran (`condition.extra` is `null`), and adds a `condition_failed` warning.
A condition is a guess about a schema; losing a whole trace to a typo in one would
be worse than losing the filter.

### Mining joins out of the audit log

`discover_relations` can only import what the engine declares, and many schemas
declare nothing. `mine_relations` reads the statements already in `logs/audit.jsonl`
— every `execute_sql` and `explain_query` line keeps its `sql` — and turns the
`on`-clause equalities it finds into candidate pairs. No statement is run again and
no row data is involved: the log is evidence that someone believed the join, which
is cheaper than asking and weaker than the catalog.

The statement says the two columns are equal; it does not say which side is the
parent. That comes from the catalog: the side whose column is a primary key or a
single-column unique index is the parent (`to`), the other is the child (`from`).
A column of a **composite** key does not count — in `ledger(account_no, seq)` the
`account_no` repeats once per `seq`, so it cannot be the one side on its own.
A pair where neither side looks unique, or where both do, is reported under
`ambiguous` and **not** imported — the walker follows every confirmed edge, so a
wrong one is worse than a missing one. Call `propose_relation` for those: it records
the direction you know.

Mined edges arrive `pending` with source `audit_mined`, exactly like a proposal, and
the walker ignores them until a trace confirms them. A source is never weakened:
`fk` beats `manual` beats `audit_mined` beats `inferred`, so re-mining cannot
relabel a declared key, and a hand proposal is not downgraded by a log line.

Only statements attributed to this data source are read, plus the lines that named
none when this source is the default one — those ran against whatever the registry
calls the default, and attributing them to another graph would invent joins across
databases.

### The panel pages

The panel's graph pages take no statement of their own: **Relations** asks the fixed
graph questions through fixed routes, and **Trace** takes a value rather than SQL — the
statements behind both are built server-side from the graph and bound there. The one
page in the panel where the statement is yours is the **SQL** tab;
[Multi-source runs](#multi-source-runs) is its contract.

- **Relations** (data source level) lists the edges of one data source with a
  status chip, the source (`fk` / `manual` / `inferred` / `audit_mined`) and the
  counters; filter chips for all / pending / confirmed / stale; the actions each
  status allows (confirm, reject with a reason, add a condition, re-open, delete);
  and the confirmation record of an edge that is already confirmed or trusted.
  Three buttons fill the graph: **Import foreign keys** reads the catalog,
  **Mine the log** reads the statements already audited, and **Add a join**
  records one the catalog does not declare.
- **Trace** takes a value and an optional entry table/column, walks it, and draws the
  walk as a graph — one column per depth, one box per table, one line per join — with
  the picked step read underneath it: the values it was bound to, its rows (open
  already, folded on demand), the edge status, and the points where the chain broke or
  was truncated. Every step carries the four judgements
  (`ok` / `too_many` with a reason / `missing` / `irrelevant`), and judging a step
  feeds the edge that carried it — so the page is also the place where a walk
  teaches the graph. Edges that were not followed because they are still pending
  are listed separately, with a pointer back to the Relations page.
- **Share** exports the relation graph and every scene of one data source into a
  single JSON bundle, and imports a bundle from another machine. A bundle carries
  no passwords, connection details or result rows — only the joins (endpoints,
  condition, note and the `file:line` places) and the scenes (tables, stages,
  business keys, weak links). Import is two-step: **Preview changes** computes the
  plan without writing anything and shows the whole-bundle fingerprint, any joins
  whose condition conflicts with the local one, and keys that point at tables the
  catalogue no longer has; only **Import for real** writes, and it does so
  atomically across both files. Every imported edge arrives `pending` with
  `source: "imported"` and its own `importId`, so it still needs three local
  confirmations before it can be trusted, and **Undo this import** removes exactly
  the edges and scenes that import added.

### Sharing a graph between machines

The panel's Share page is backed by five host routes — `GET /bundle/export`,
`POST /bundle/preview`, `POST /bundle/import`, `POST /bundle/undo` and
`POST /bundle/refresh-catalog` — served with the same origin check as every other
panel write and no new MCP tool. The
Host calls a thin stdin/stdout Python CLI (`server/bundle_cli.py`) that reuses the
same pure functions in `server/bundle.py`, so the agent's tool catalog stays at
its current size. All of the bundle logic lives in `server/bundle.py`:

- `export_bundle(relations, scenes, datasource)` is pure: it copies only the
  allow-listed fields — including each edge's `status` — but drops every counter,
  history and source, and adds a whole-bundle fingerprint — the SHA-1, first 12
  hex characters, of every `table.column` endpoint sorted and case-folded. That
  fingerprint is a hint about whether two bundles describe the same schema; it is
  never an identity. The exported `status` travels only as a **hint** for the
  reader; it is never copied into the local graph as trust.
- `import_bundle(...)` is also pure and returns the *plan* — `imported`,
  `updated`, `skipped`, `conflicts`, `unknown`, stale keys, the `downgraded` list,
  `sceneConflicts`, `scenes` (how many scenes it would actually **write**), the
  fingerprint and whether it matches
  the local graph — plus the two documents
  it *would* write. It ignores any per-edge fingerprint in the file and recomputes
  each edge id from the normalized endpoints, reusing the local `edge_id` rule, so
  a forged id cannot smuggle an edge in. Imported scenes get a fresh id. Strings,
  edge counts, scene counts and package bytes are bounded by constants; an
  unknown `schemaVersion` is rejected and unknown fields are dropped rather
  than stored.

  **A scene name is an identity, so a name that is already taken is skipped.**
  `scenes.find` resolves a name to the first match, so a second scene of one name
  is a copy nobody edits while the trace page reads it. An arriving scene whose
  name the graph already holds is therefore left alone — listed in
  `sceneConflicts`, and `scenes` counts only what the import writes, so
  re-importing the same file reports zero scenes rather than promising copies it
  dropped. The same rule collapses two scenes of one name *inside* one package.
  Skipping rather than overwriting is what keeps the undo honest: an overwrite
  would make **Undo this import** delete a scene that predates the import.

  **Trust is never inherited; a confirmation is only a reference.** Status is
  decided by the local catalog first, then the sender's hint: an endpoint missing
  from the cached table/column catalog, an incompatible column type, or no catalog
  to check at all forces the edge to `pending` (a missing table or column is also
  marked `stale`) regardless of what the sender claimed. Only when the catalog
  agrees does a sender `confirmed`/`trusted` become local `confirmed` — never
  `trusted` — with `confirmCount` reset to zero; a sender `pending` stays
  `pending`. Each edge lowered to pending carries a `downgradeReason`
  (`missing_table`, `missing_column`, `type_incompatible`, `not_checked`,
  `ambiguous_schema`, or
  `pending_all` when the reader chose the "make everything pending" toggle, or
  `stale_cache` when the cached directory is old), and is listed in `downgraded`.
  The preview reads **only** the locally cached catalog (`store.load_catalog`);
  it opens no connection and queries no data. With no cache it reports
  `catalogHint` and imports everything pending. The toggle `respectStatus=False`
  forces every edge pending.

  **Known-unknown is not missing.** A table the cache never managed to read is
  not a table that does not exist, so when a refresh left an endpoint unread the
  edge is lowered with `not_checked` rather than `missing_table`; only a table
  the refresh looked for and could not find under any case variant is
  `missing_table`. The plan reports every unreachable table in
  `catalogNotChecked`, apart from `downgraded`.

  **The column exists, just not here.** When the configured schema has the
  endpoint's table but not the column, the edge is still lowered to `pending`, and
  the reason is `column_in_other_schema` with a `detail` naming the cached schema
  that does hold it. The answer keeps coming from the configured schema — the
  import does not switch schemas on its own, because a column with the right name
  in another schema is a hint for a person, not a join. If no cached schema holds
  the column the reason is plain `missing_column`.

  **One table, several schemas.** The cache file is keyed by data source *and*
  schema (`<source>.json` for the schema-free key, `<source>__<schema>.json`
  otherwise), so one source can be cached per schema. The preview looks in the
  configured schema first and then in every other schema cached for that source:
  a table found in a fallback schema still resolves, and the plan names the
  schema that answered in `catalogSchema`. If two cached schemas disagree about
  the type of the same column the edge is lowered with `ambiguous_schema` instead
  of guessing — a disagreement means no cached type can be trusted for that
  column. A cache only ever claims the columns it read itself; two schemas are
  never merged into one table view.

  The cache is filled as a side effect of the catalog tools (`list_tables`,
  `describe_table`, `discover_relations`), each stamping only the tables *it*
  read, and by the Share page's **Refresh directory** button, which is the one
  action that opens a connection — and even that reads table/column metadata
  only, never row data. A refresh reads exactly the tables the pasted bundle
  mentions (every edge endpoint plus every scene member), trying the case
  variants an engine may insist on (Oracle upper case, GaussDB lower case), with
  no table ceiling; it reports `checked`, `missing` and `notChecked` separately,
  where `notChecked` means timed out, past the run's deadline, or otherwise
  failed. Tables are read in order of how much the bundle trusts them: endpoints
  of `confirmed`/`trusted` edges first, then scene members, then endpoints of
  `pending` edges, each table once however many edges name it — so when the
  deadline runs out it is the least trusted tables that go unread, never a mixed
  selection from every rank. The Share page shows all three counts and the schema
  that was read.
  A refresh is bounded twice: one table may take 5 seconds and the whole run 60
  seconds by default, both editable on the Tools page, in the card they share with
  the connection deadline and the retry pause (they live in
  `settings.json` under `catalog`, bounded to 500–60000 ms per table and
  1000–600000 ms per run). Those five numbers and their defaults are stated once,
  in `server/catalog-limits.json` — the per-table limit, the run budget, the connect
  deadline, the stop margin after the budget, and the retry pause; `server/store.py`
  obeys them, `src/host.js`
  clamps to them, and the panel renders the bounds the host hands it
  (`catalogRules`) instead of carrying a copy — so a change to the file reaches all
  three layers, and a test fails if any of them starts stating its own. A table
  that answers but takes longer than its own
  limit is still left out of the cache and reported as `notChecked`: it answered,
  but nothing that slow belongs in a cache a person refreshes on a whim. The
  reply carries `timing` — `count`, `p50`, `p95`, `max` and `mean` in whole
  milliseconds, over the tables actually read — so the first refresh against a
  real database reports what that database costs instead of guessing.
  Each table entry carries its own `readAt`; a partial read (a filtered
  `list_tables`, one `describe_table`) updates only the tables it touched, so it
  cannot make an old table look fresh. A table's staleness is judged by its own
  stamp, falling back to the file-level `savedAt` for a cache written before
  per-table stamps existed. A cache older than seven days (or one with no
  timestamp) is treated as stale: the preview still works and can still be
  applied, but it reports `catalogStale`, says how old the cache is, and lowers
  every status-lifted edge with reason `stale_cache`. The cache is local metadata
  only: it is never exported in a bundle and never contains row values.

  A cache write that fails never fails the metadata read that triggered it, so
  the failure is recorded rather than swallowed: `catalog-health.json` in the
  runtime directory holds a cumulative failure count plus the time and a scrubbed
  reason of the latest one (connection strings and `password=` values are
  redacted, and the text is cut short). `health()` returns it as `catalog` and
  the Runtime diagnostics page shows it; a later successful write clears the
  latest failure but keeps the count.

  Scrubbing covers the shapes a driver actually quotes, not just URLs: an
  `user:password@` URL, `password=` / `token=` / `secret=` values, the Oracle
  descriptor form `(HOST=…)(PORT=…)(SERVICE_NAME=…)` and the `user=` / `dsn=`
  pairs, a bare `host:port[/service]`, and the same address written as an IPv4
  literal. A clock time such as `12:30` is deliberately left alone, so the message
  still reads like the error it came from.

  This is best-effort, not a guarantee. It is a set of patterns matched against
  text nobody controls, so a driver that invents a new way to spell an address
  gets past it — and two shapes are knowingly not handled: an IP address with no
  port (`10.20.30.40` on its own) and a free-form host name with no port. Treat
  `catalog-health.json` as a file that may contain a host name, the same way the
  audit log is treated as sensitive.

  `connect-health.json` sits next to it and holds nothing but counters and the ids of
  attempts still running — how many connect attempts have been abandoned since the
  server started, and for each unfinished one its id, start time, deadline, the pid
  that recorded it and the datasource it was trying to reach. The datasource is an id
  from your own registry, not a host name, and there is no user and no password in
  the file, so unlike the catalog trail it is safe to show. `health()` returns it as
  `connects`, and the diagnostics page reads it as *Stalled connects*.

  Two processes write it — the MCP server and a `bundle_cli.py` child — so every
  mutation takes a lock file beside it and replaces the document atomically; a reader
  therefore never sees a half-written one, and two writers never lose each other's
  update. An entry is dropped when the process that recorded it is gone, or when it is
  older than five minutes. Both signals are needed: without the first, an attempt that
  outlived an MCP restart would never clear itself and the page would warn forever;
  without the second, a pid the system has since reused would keep a dead entry alive.
- `apply_import(...)` takes the import lock, re-reads the current documents, and
  writes both through a temp file plus an atomic replace; every temp and final
  file is created with mode `0600` (on POSIX). If the second write fails, the
  first file is restored, so a failed import leaves both originals untouched and
  no temp files behind. `undo_import(...)` filters by `importId`, removing only
  that import's edges and scenes, and reports how many it actually removed
  (`removedEdges`, `removedScenes`). An `importId` that matches nothing is
  refused rather than answered with a success — an undo of an undo, or of an id
  typed from memory, would otherwise rewrite both documents and report that
  everything went back. A preview carries a `revision`; if the graph
  changes between preview and import, the import detects the stale revision,
  refuses to write, and asks the reader to preview again.

### Sharing the data-source list between machines

The second card on the Share page moves the registry itself, and it is a different
file from a graph bundle: `kind` is `dsh-db-mcp/datasources`, and its fingerprint
covers endpoints and accounts rather than edge endpoints, so the two cannot be
confused for one another. Unlike the graph path this is not a Python CLI — the
whole thing lives in `src/host.js` and calls nothing.

- `datasourceBundleFingerprint(sources)` is the SHA-1, first 12 hex characters, of
  each source's `sourceIdentity` (kind + endpoint + account) sorted and joined. It
  is a hint about whether two files describe the same list, never an identity.
- `buildDatasourceBundle(profiles, secrets, opened, passphrase, plaintext)` writes
  one entry per source through `publicProfile`, so a profile is never dumped
  wholesale. `plaintext` puts each saved password on its own entry; otherwise a
  passphrase seals them into a `vault` section whose AAD is the kind plus the
  fingerprint, so editing the source list of a sealed file breaks the vault
  instead of moving a password to another endpoint. The two are mutually
  exclusive: a plaintext export carries no vault, because a file that is both
  encrypted and readable says nothing about what it protects.
- `parseDatasourceBundle(payload, passphrase)` accepts the raw JSON and the older
  `{ ok, bundle }` wrapper, refuses a file whose `kind` names something else, an
  empty `sources` list, more than `MAX_SOURCES`, and any entry `normalizeInput`
  rejects. It reads a plaintext `password` off an entry exactly where it reads a
  vault's contents, so preview and import see one shape either way. A `vault`
  with no passphrase answers `passphrase_required`; one that does not open
  answers `passphrase_rejected`. The plan's `fingerprintMatches` compares the
  file's own fingerprint with the one recomputed from its sources.
- `planDatasourceBundle(sources, registry)` decides add / update / unchanged by
  **identity, not id**: the received id belongs to the sender's registry, so a
  match keeps the local id and compares `name`, `readOnly`, `allowDdl`, `group`,
  `tags` and the public config. `readOnly` and `allowDdl` are compared against
  what a missing field already means, so an old registry does not report a change
  nobody made. A source the registry does not hold gets its id from the file when
  it matches `ID_PATTERN`, otherwise from a slug of its name, with `-2`, `-3`…
  appended while it collides.
- `importDatasourceBundleUnlocked(payload)` refuses a bundle whose fingerprint
  moved since the preview (`409`), applies the plan under the registry lock, and
  writes a password the file carried through `writeSecrets`, so it lands sealed.
  A password this machine already holds is kept unless the endpoint moved — the
  old one belonged to the old endpoint. A source that previews as *unchanged* is
  still offered its password, because "unchanged" is about settings: a machine
  that copied `datasources.json` but lost `secrets.json` previews everything as
  unchanged and the file is the only thing that still knows. An update keeps the
  local `createdAt` and `lastProbe`, which an export does not carry.

### The panel remembers where it was

The panel is mounted fresh every time it is opened, so it keeps its position in
the browser rather than in React state: one `localStorage` key,
`dsh-db-mcp:panel`, holds a single JSON object with the active tab, the search
text, the filter chip, the folded groups, the Relations and Trace inputs, and a
half-typed *new data source* form. Reopening the page therefore lands on the tab
it was left on with the boxes still filled, and a draft that was never saved
comes back as it was typed.

Two rules keep that memory safe. A value is only a suggestion — a tab that no
longer exists falls back to the list — and nothing secret is ever written: a
draft is stored with its `password` blanked, and a pasted connection string is
stored only when it carries no password. Storage access is wrapped, so private
mode or a frame that refuses `localStorage` simply loses the memory instead of
breaking the page. Saving the new source clears its remembered draft.

The answers on the page are remembered too, but they never go into the browser
store. A walk on the Trace page and the edge list on the Relations page are kept
in the module's own memory, so closing the panel and opening it again returns to
the same graph, the same picked step and the same zoom, with the rows still
folded the way they were left. A result is derived data the server can produce
again, and it carries table rows — somebody's amounts and names — which is why
it is not written down: a full page reload starts from an empty page, and the
walk is one click away.

`logs/audit.jsonl` — one JSON object per tool call; at 512 KiB the live file is renamed
to the next free `audit.<k>.jsonl`, so `audit.1.jsonl` is the first rotation ever and each
later one takes a higher number:

```json
{"at":"2026-11-08T06:20:28.000Z","tool":"mcp__db__execute_sql","datasource":"pg-demo","ok":true,"ms":41,"rows":3,"sql":"select id, name from customers order by id","client":"dsh-agent"}
```

A multi-source call (`mcp__db__execute_sql_many`) writes the same line with `sources`
— the list of ids it named — in place of the single `datasource`, and `rows` carries
the merged count (the sum, when every source reported one).

The panel and `mine_relations` read **every retained segment**, oldest first: `total`,
`matched` and the search all cover the whole history, not just `audit.jsonl`. The set is
bounded rather than unbounded — a read stops at 40 segments (about 97 days at the measured
967 calls a day), and the card says so through `segmentsTruncated` instead of quietly
showing less. `auditRetentionSegments` decides how many segments are kept on disk.

The writer is the Python process that ran the call. `DB_MCP_AUDIT=1` in the child's
environment marks it as the one owning the file: the Host sets it for its HTTP child, and
the stdio entry the panel prints carries it too, so a client that spawns that entry itself
writes its own lines rather than leaving none. The Host's own stdio child is started
without the variable and has its calls recorded by the Host, so a call never produces two
lines. `auditLog: false` in `settings.json` stops the Python writer too — it re-reads the
file on every call, so no restart is needed.

`ok` is `false` when the call raised *and* when it returned `{"ok": false, "error": {...}}`
as data — a refused write comes back the second way, with the MCP envelope's own `isError`
still `false`, so a reader that only looked at the envelope would file a refusal as a
success. Both writers lift `code` and `error` out of that payload, and out of a raised
error too when it carries a `code`, so a line says why a call did not run and not merely
that it did. The value is whatever the failure named: for example `not_running`,
`timeout` and `mcp_error` when the MCP server itself could not answer, `db_error` and
`needs_schema` from the server, and `user_error` for a call a conversation limit refused
(below). It is not a closed set — a line carries the code it was given, and anything that
is not a non-blank string is dropped rather than written. A call refused by a conversation
limit is recorded the same way: `code` is `user_error` and `error` is the sentence the
model read, which is the only trace that the refusal happened at all.

The statement is recorded as it was written, literals included, cut to 2000 characters.
That is deliberate: a line has to be enough to reconstruct the call, and the values in a
predicate are often the part someone goes looking for afterwards. **Treat the audit file
as a sensitive file:** whatever a caller typed reaches it. Result rows, bound values and
passwords are never written.

`client` says who made the call. The Host stamps `dsh-agent` for the stdio child it
drives on the agent's behalf, and `panel` for the calls the panel's own probe route
makes. A call that arrives over HTTP or through a client-spawned stdio process is stamped
by that Python child from the `clientInfo` the MCP client sent when it connected —
`"Cursor 0.44.0"`, `"probe-client 9.9.9"` — so a shared endpoint can be told apart from
the agent. A client that sends no name is recorded as `unnamed client`; a line written
outside any request (a direct call from a script) simply has no `client` key.

### Data source fields

| Kind | `config` keys |
| ---- | ------------- |
| `sqlite` | `file` (absolute path), `readOnlyOpen?`, `busyTimeoutMs?` |
| `postgres` | `host`, `port` (5432), `database`, `user`, `schema?`, `sslMode?` |
| `gauss` | same as `postgres`, plus `hosts: [{ host, port }]` for an openGauss cluster; `host` may also be `h1:1,h2:2` |
| `mysql` | `host`, `port` (3306), `database`, `user`, `charset?`, `sslMode?` |
| `oracle` | `host`, `port` (1521), `serviceName` **or** `sid`, `user`, `schema?` |

`id` must match `^[a-z0-9][a-z0-9-]{0,31}$` and never changes; `name` ≤ 64
characters; `group` ≤ 48.

### `sslMode`

Unset keeps the driver's own default (psycopg `prefer`, PyMySQL negotiates TLS
whenever the server offers it), so a source saved before the field existed behaves
as it did. The two engines spell the levels differently; the plugin accepts either
spelling on either engine and maps it:

| Value | PostgreSQL (`psycopg`) | MySQL (`PyMySQL`) |
| ----- | ---------------------- | ----------------- |
| `disable` | no TLS | no TLS — the driver is told `ssl_disabled` |
| `allow` / `preferred` | try plaintext first | no TLS — PyMySQL has no opportunistic mode |
| `prefer` | try TLS first (default) | driver default — TLS when the server offers it |
| `require` / `required` | TLS, no certificate check | TLS, no certificate check |
| `verify-ca` / `verify_ca` | TLS, chain checked | TLS, chain checked |
| `verify-full` / `verify_identity` | TLS, chain and hostname checked | TLS, chain and hostname checked |

MySQL needed a correction here: PyMySQL 2.x already negotiates TLS on its own, so
`disable` cannot be expressed by *omitting* the argument — it has to pass
`ssl_disabled=True`, which is what the plugin does now. Before that fix a source
marked `disable` was still encrypted whenever the server supported it.

An unrecognised value is ignored rather than failing the connection, so a typo
cannot turn a working source into a broken one — it just leaves the default in
place. openGauss always skips certificate verification (see
[safety.md](safety.md#tls)), because the driver's TLS hook is shimmed.

The verifying levels need a certificate the client trusts, and there is no config
key for one: libpq looks for `root.crt` in `%APPDATA%\postgresql` (Windows) or
`~/.postgresql` (elsewhere), and PyMySQL uses the system trust store. Without that
file `verify-ca` and `verify-full` fail with *root certificate file … does not
exist or is not readable* rather than quietly connecting unverified — which is the
right failure, but it means a self-signed server cannot be verified through this
plugin yet. `verify-full` additionally compares the certificate's name against the
`host` you configured, so `127.0.0.1` fails against a certificate issued for the
container name; `verify-ca` is the level to use when the address is an IP.

The DBeaver importer carries `sslMode` across, and refuses a connection that needs
an SSH tunnel or a proxy: DBeaver stores the *tunnel's* local end in the connection
fields, so importing one would produce a source pointing at `localhost`. Those
entries show up in the import list with the reason instead of a checkbox.

### The DDL switch

Reads are never restricted by schema, and neither are writes on a source that is
not read-only — a writable source may write to every schema its login can see. The
only per-source choice left is whether it may change the shape of the database.

```json
"readOnly": false,
"allowDdl": false
```

| Field | Meaning |
| ----- | ------- |
| `allowDdl` | `true` lets this source run `create`, `alter`, `drop`, `truncate`, `rename`, `grant` and `revoke`; absent or `false` refuses them |

`allowDdl` is stored on the source and defaults to off, so a registry written before
the field existed does not start accepting `drop table` on the next load. A save
that omits the field keeps the stored value rather than revoking it, so a caller
that does not know about the switch cannot silently turn it off.

The guard runs in the Python child (`server/writes.py` and `engines.ensure_readable`),
so the agent, the HTTP endpoint and the panel all hit it:

- One statement per call. `select 1; drop table t` is refused as a batch before
  anything reaches the engine — the old guard looked only at the first keyword, so
  it let that through. Semicolons inside quotes do not count, and a trailing
  semicolon is still one statement.
- Every statement is classified on its own. A leading `--` or `/* */` comment does
  not hide what follows.
- Reads (`select`, `values`, `table`, `show`, `describe`, `explain`, …) always pass.
  `explain` plans rather than runs, so it passes even over a write; `explain
  analyze` runs the statement, so the inner statement decides.
- `insert`, `update` and `delete` pass on a writable source. A CTE counts as a
  write when its body changes rows: `with gone as (delete … returning *) select …
  from gone` is committed, not rolled back as a read.
- `set` and `pragma` are no longer blanket reads. Only a short per-engine list is
  allowed on a read-only source (`set search_path`, `set names`, the reporting
  `pragma table_info`/`index_list`/…); anything else is treated as a change.
- A statement that changes the shape of the database is refused unless the source
  has `allowDdl: true`; `truncate` counts as DDL — it keeps the table but empties
  it.

This is a guard, not a grant. It keeps the agent from changing a schema it was not
given permission to change; the real boundary stays in the database. A login that
can write `hr.employees` can still do it over any other client, so a source that
needs less should also get a narrower `GRANT`.

The panel shows the same switch on the row, beside the writable one, and in the
edit form's *More settings*.

## Plugin configuration

The bundle row in the profile accepts these options (all optional):

| Key | Default | Meaning |
| --- | ------- | ------- |
| `pythonPath` | auto | interpreter to use ahead of the venv and `PATH` |
| `runtimeDir` | `$DSH_HOME/db-mcp` | where the registry, secrets, settings and logs live |
| `probeTimeoutMs` | `10000` | per-probe timeout for *Test* |
| `mcpServerName` | `db` | prefix after `mcp__` when publishing tools |
| `debug` | `false` | log Host activity to the DSH console |

The Python side reads `DB_MCP_RUNTIME`, `DB_MCP_AUDIT`, `DB_MCP_MAX_ROWS`,
`DB_MCP_MAX_ROWS_HARD` and `DB_MCP_STATEMENT_TIMEOUT_MS`. For the write switch,
`settings.json` is the authority and the Python child re-reads it on every call, so
the panel's switch needs no restart: `DB_MCP_ALLOW_WRITE=0` forces read-only, and
`DB_MCP_ALLOW_WRITE=1` is only a fallback when the file is missing or has no `allowWrite`
field; a corrupt file is treated as no permission. `DB_MCP_TEXT_POLICY` still overrides
the file. The Host sets `DB_MCP_RUNTIME` for both children, `DB_MCP_AUDIT=1` for
the HTTP child and for the stdio entry the panel prints (the only owners of a log for
calls that never come back through the Host), and leaves it unset for its own stdio
child. `DB_MCP_STATEMENT_TIMEOUT_MS` is read by the Python child itself, so setting it
in the environment before DSH starts is enough — it does not have to be a bundle option. It is
also the one place where a variable **overrides** the panel: `statementTimeoutMs` in
`settings.json` is the normal way to set the limit, and the variable wins over it so an
operator can pin a deployment. Leaving it unset lets the file decide.

## Runtime requirements

- DSH `>=0.2.0-rc.2`, declared as `engines.dsh` in `package.json` so the market can
  show the host requirement and refuse an incompatible install.
- Node 22.5+ on the Host for the in-process SQLite probe (`node:sqlite`). DSH ships
  24.x; if the module is missing the probe falls back to the Python driver and the
  panel reports it instead of failing.
- A Python 3.10+ interpreter for the MCP server, with the packages from
  `server/requirements.txt`. 3.10 is the floor set by `mcp`, `psycopg`, `oracledb`
  and `pydantic`; the panel's one-click install builds the venv for you.
  `mcp` must stay on 1.x — 2.x renamed `FastMCP`. `cryptography` opens the stored
  password envelopes; without it every source reports `infra_error` instead of
  connecting.
- Windows, macOS or Linux. The venv layout (`Scripts/python.exe` vs `bin/python`)
  and the DBeaver workspace path are resolved per platform.
