# Changelog

Notable changes to this plugin, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the versions are
[Semantic Versioning](https://semver.org/spec/v2.0.0.html): a breaking change to a
tool name or a stored file bumps the minor version while the project is pre-1.0.

Unreleased collects what is on `main` but not yet published. Publishing a version
means cutting that section with `node dev/bump.mjs <version>`, which dates it and
renames it, and then creating the GitHub release from the same section:

```sh
node dev/changelog.mjs notes 0.9.8 > /tmp/notes.md
gh release create v0.9.8 --title "v0.9.8 - <one line>" --notes-file /tmp/notes.md --verify-tag
```

The file is the single source for release notes; the release page is a copy of one
section of it. Publishing to npm started at 0.6.4 — the work before that release is
described in [docs/design-notes.md](docs/design-notes.md), which also carries the
report of each version in more detail.

## [Unreleased]

### Added
- **Dameng DM8 support (`kind: "dameng"`).** Connections use the official
  `dmPython` driver; the database name is optional and a schema defaults to the
  upper-cased login user. `probe`, `list_tables`, `describe_table` (columns,
  primary key, indexes, comments, row estimate, foreign keys), relation
  discovery, `sample_rows`, `execute_sql` (with read-only transactions),
  `explain_query` (`EXPLAIN FOR`) and tracing are wired through the Oracle-style
  dictionary views, without `ORACLE_MAINTAINED` (absent on Dameng). The panel,
  DBeaver import, JDBC URL parsing (`jdbc:dm://`) and connection-string parsing
  (`dameng://`, `dm://`) understand the new kind. `dmPython` is detected in the
  runtime diagnostics but is not added to the pip group the panel installs — it
  ships with the Dameng client; see the README for installation.

## [3.7.1] - 2026-12-23

### Fixed
- **DBeaver imports now find every project in a workspace.** Scanning a
  `workspace*` directory also visits each project folder beneath it (such as
  `workspace6\ORACLE\.dbeaver\data-sources.json`), so connections, folders,
  credentials and rename targets are no longer limited to `General`.

## [3.7.0] - 2026-12-21

### Added
- **DBeaver connections can be renamed from the import page.** **Rename** (or
  double-clicking the name) edits the row in place; saving writes the trimmed
  name back to the workspace's `data-sources.json` while keeping its formatting,
  folder, target and credentials. Importing that connection afterwards derives
  its registry identifier and display name from the new name.

## [3.6.0] - 2026-12-19

### Added
- **The masthead has a Refresh page button to the right of Web UI.** Refresh page
  reloads the browser page without calling the Host or interrupting running
  database work, which is enough to re-read saved settings and DBeaver
  connections and groups. It is available both inside DSH and in the standalone
  page.
- **The DBeaver import page mirrors the DBeaver Navigator tree.** Each workspace
  file shows its declared folders in order and nested by path, including empty
  folders and legacy parent-only entries, with root connections left loose. Each
  folder heading carries a checkbox that selects every importable connection in
  its subtree (ignoring already-added, unmappable and filtered-out rows), clears
  only its own rows when complete, shows a partial dash, and leaves selection
  untouched when folded. The arrows fold branches; the search narrows the tree.
- **The Data sources list header stays pinned and can fold every group at once.**
  **Fold all** and **Unfold all** sit beside the selection controls, and their state
  is kept by group name alongside each group's own arrow.
- **The SQL source picker uses the Data sources grouping.** It draws the same named
  group headings and **Ungrouped** section, folds from the same page-level collapsed
  set, and follows **Fold all** / **Unfold all** from the Data sources header. Each
  group heading also carries the same select-all checkbox as the Data sources list:
  it ticks every shown source in its group, and clears that group when all of them
  are already ticked. The source search and the plain list for an all-ungrouped
  registry are unchanged. Double-clicking a named group title renames it in place
  through the same shared group editor as the Data sources page.

### Changed
- **The Share page's source list reuses that same grouping.** Its export picker now
  renders the grouped source cards with shared folding, group select-all and
  double-click rename, while its tick set and export stay independent. The SQL and
  Share pickers offer folding and renaming only; group deletion remains on the Data
  sources page.
- **SQL picker rows reuse the Data sources card.** They show the same engine
  badge, name, connection target, copyable identifier chip, drag handle and
  double-click rename, and the picker search reads the visible connection
  target. The trailing test, schema, edit and delete buttons, the writable and
  DDL switches and the probe status stay on the Data sources page, and the
  picker search no longer reads probe messages.
- Source rows in the SQL picker no longer repeat their group as a trailing hint; the
  group heading shows it once. The old picker-only **Fold list** / **Unfold list**
  controls are gone.

## [3.5.0] - 2026-12-17

### Added
- **`setup` leaves a launcher on the desktop.** After the venv is ready it writes
  one entry — `dsh-db-mcp.lnk` on Windows, `dsh-db-mcp.command` on macOS,
  `dsh-db-mcp.desktop` on Linux — that opens the management page the way `ui`
  does, against the same runtime directory. Double-click, no terminal command to
  remember. A machine without a desktop directory still finishes setup and says
  so; `setup --no-shortcut` skips the entry on purpose.
- **The SQL page completes the statement as it is typed.** Table names come out
  of the catalogue the panel has already cached, so drawing the list costs no
  connection; a column list is the one thing that must be read, and the read
  starts the moment a table in scope has its whole name in the box, then is kept
  for the session. The SQL keywords fill in around them. `↑`/`↓` move,
  `Enter`/`Tab` accept, `Esc` closes, `Ctrl+Space` opens a list that nothing
  else would have. The list is drawn under the box rather than at the caret, so
  it never covers the line being typed, and one table held by two sources is one
  row naming both — the same shape the merged table's provenance column has.
  A table whose columns cannot be read says so and offers a retry naming its
  source in the note. A source with nothing cached is read by the page itself:
  ticking it starts one metadata read of its tables through the schema route
  (the same `list_tables` the Structure view calls, so it writes the cache back),
  the list says while that read is in flight, and a failure says why and offers
  a retry instead of pointing at another page. A source with more tables than the
  list covers says how far it got. None of these is an empty list, which would
  read as "there is nothing to complete" — a different and wrong answer. (`client.parts/app.js`, `client.parts/dict.js`,
  `dev/render.test.mjs`.)
- **A wide or tall SQL result keeps its header and its provenance column in view.**
  The merged table's header now sits in its own clip above the rows, so a tall
  result scrolls under a header that stays put, and a wide one scrolls sideways
  through a single scrollbar drawn between the header and the rows — the header
  follows the same scroll position, and the header clip reserves exactly the
  width of the body's vertical scrollbar so the two never drift apart. The
  provenance column is pinned to the left edge with an opaque background, so a
  wide row sliding under it never shows through. Scrolling past a screenful of
  rows raises a **Back to top** button at the bottom right; in a narrow panel the
  rows grow with the page instead of scrolling inside a fixed-height box.
  (`client.parts/app.js`, `client.parts/style.js`, `client.parts/dict.js`,
  `dev/render.test.mjs`, `docs/guide.md`, `docs/guide.zh.md`.)
- **The Structure view filters the column grid, not only the table tree.** The
  selected table now has a filter of its own above its columns, matching column
  names and types; it is separate from the tree filter and is cleared when
  another table is picked. A table with hundreds of columns can be narrowed
  without hiding the table you are choosing next, and a query matching nothing
  says so in place of an empty grid. (`client.parts/app.js`,
  `client.parts/dict.js`, `client.parts/style.js`, `dev/render.test.mjs`,
  `docs/guide.md`, `docs/guide.zh.md`.)

### Changed
- **The SQL page's run control is its primary action.** It had been drawn at the
  size of the small switches beside it, which put the one thing the page exists to
  do level with two things that only arrange the output. It now reads at
  14px/600 with a full action's padding, keeps the filled brand treatment it
  already had, and carries its shortcut inline as a `kbd` — `Ctrl+Enter` runs
  without leaving the keyboard (`Cmd+Enter` on macOS) — with the same wording in
  its title. (`client.parts/app.js`, `client.parts/style.js`,
  `client.parts/dict.js`, `docs/guide.md`, `docs/guide.zh.md`.)
- **The CI workflows run on node24 actions.** `actions/checkout@v4`,
  `actions/setup-node@v4` and `actions/setup-python@v5` all target the node20
  runtime, which GitHub now deprecates on the hosted runners — every ci and
  publish run printed a warning naming all three, on all six cells. They are on
  `@v7` now, the first major of each that ships node24. None of the three
  breaking changes between those versions reaches this repository: checkout v7
  refuses a fork's code only under `pull_request_target` and `workflow_run`
  (this workflow uses `pull_request` only), setup-node v7 drops a dummy
  `NODE_AUTH_TOKEN` fallback (publishing authenticates with OIDC
  `id-token: write` and `--provenance`), and setup-python v7 changes nothing but
  its internals. `actions/checkout` v5+ also needs a runner of at least
  v2.327.1; the hosted runners report 2.338.2. (`.github/workflows/ci.yml`,
  `.github/workflows/publish.yml`.)

### Fixed
- **The catalogue cache keys a table by its schema, so same-named tables no
  longer overwrite each other.** `sales.orders` and `archive.orders` are two
  different tables, but completion's cache stored both under `orders` and the
  second description replaced the first. A cached table is now keyed as
  `<schema>.<table>` (SQLite keeps plain names, whose pseudo-schema `main` no
  statement can use); a cache file whose tables predate the key is read
  qualified by its schema suffix; and a bare name handed in by a refresh still
  resolves to its one schema-qualified entry instead of creating a second,
  unqualified copy beside it. (`server/store.py`, `server/main.py`,
  `server/bundle.py`, `server/bundle_cli.py`, `src/host.js`,
  `dev/store.test.py`, `dev/main.test.py`, `dev/p5.test.mjs`.)
- **A trace no longer fails with `unknown scene` after its scene is deleted.**
  The scene picked on the trace page is remembered in the browser, and nothing
  checked it against the scenes that still exist. So the sequence "trace inside
  a scene, save it, delete it, trace again" sent the dead id `s_xxx` and the
  service answered `unknown scene: s_xxx` — a message about an id the reader
  never typed. Three things now close that gap: every scene listing re-checks
  the remembered pick and drops it when its scene is gone (a listing that fails
  says nothing rather than "all gone", so a dropped connection cannot wipe a
  pick that is still good); deleting the scene a walk is scoped to clears the
  pick on the spot; and if a walk still reaches the service with a dead id, the
  refusal is recognised, the pick cleared, the list re-read, and the reader told
  the scene was deleted instead of being shown the id.
  (`client.parts/app.js`, `client.parts/dict.js`, `dev/render.test.mjs`.)
- **`unknown scene` now says the scene may have been deleted.**
  An agent that reached the service with a scene id that no longer existed got
  `unknown scene: s_xxx` and a list of the scenes that do exist, with nothing
  saying why the one it named was missing — so the likeliest reading was a name
  it should go and guess at. The hint is what a model acts on, so it now reads
  `no scene has that id or name — it may have been deleted. known scenes: …`.
  The message keeps its `unknown scene: <id>` prefix on purpose: the panel
  matches that prefix to recognise a dead pick and clear it.
  (`server/scenes.py`, `dev/scenes.test.py`.)
- **`npm test` no longer prints a Node deprecation warning of its own.**
  `dev/infra.test.mjs` asked npm for the packed file list with
  `execFile(...)` plus `shell: true`. Node 24 deprecates that combination
  (DEP0190): the arguments are concatenated, not escaped. It is one command
  string through `exec` now, with the directory in `cwd`, so there are no
  arguments to concatenate. The Windows reason for using a shell at all is
  unchanged — `npm.cmd` cannot be spawned directly since Node's CVE-2024-27980
  mitigation. (`dev/infra.test.mjs`.)

### Documentation
- **Every picture and the file-structure diagram now show 3.4.0.** The three
  panel captures were re-shot against the running 3.4.0 build — the list with
  four sources on twelve tabs, the client picker, and a full-height tools page
  that shows all twenty-one tools in their six folds beside the Context
  optimisation and Catalog-and-connection-limits cards, the latter on Tools where
  it moved. `docs/architecture.drawio` gained the same treatment: its title says
  v3.4.0 and every line number in both pages was re-measured against today's
  checkout, so `asset/architecture-calls.png` was exported again. The two guides
  stop pinning `0.8.0` / `0.9.7` in their install examples — they pin 3.4.0, and
  the probe report they quote names that version too. (`asset/ui-sources.png`,
  `asset/ui-clients.png`, `asset/ui-tools.png`, `asset/architecture-calls.png`,
  `docs/architecture.drawio`, `docs/guide.md`, `docs/guide.zh.md`.)
- **The two design specs no longer read "待批准" for work that shipped.** The SQL
  panel's source column, blocks, header sort and column filter went out in
  v3.1.0; the split of the catalog limits with the rewritten Share hint went out
  in v3.4.0. Both files still opened with a pending-approval status, which is
  the one line a reader checks first.
  (`docs/superpowers/specs/2026-12-05-sql-panel-source-column-design.md`,
  `docs/superpowers/specs/2026-12-12-split-catalog-limits-design.md`.)

## [3.4.0] - 2026-12-13

### Added
- **The audit log's pager is the numbered one.** Previous/Next over a "page X of
  Y" counter was a strip you had to walk: reaching call 700 meant fifty clicks.
  The card now draws the first and last page, one page either side of the one on
  screen, and a `…` that jumps five — and it gained a rows-per-page selector
  (12 / 25 / 50 / 100) and a go-to-page box. The matched count and the log total
  now share one line with the page position, so "no matches" and "page 40 of 40"
  can no longer be confused. `GET /audit` already took `limit`; the panel only
  ever sent 12.
- **The audit tab pages and searches the whole log.** It used to load the newest 12
  lines and filter them in the browser, so anything older than the 200-line window
  could not be reached at all — and a caller from an older page disappeared from the
  client dropdown. `GET /audit` now takes `offset`, `query`, `outcome` and `client`,
  and answers with `matched` (the filtered count, beside the unchanged `total`) and
  `clients` (the callers the filters admit, so the dropdown no longer reflects only
  the page on screen). The search box matches any text a call left behind — tool,
  caller, source, table, statement, error — case-insensitively, with `%`, `_` and
  quotes treated literally, and it settles for 250 ms before asking. No database was
  added: the file rotates at 512 KiB, which caps it near 2300 lines and about 40 ms of
  parsing.
- **The audit tab searches the rotated history, and that history can expire.** Rotation used
  to rename the live file to `audit.1.jsonl` and overwrite it on the next rotation, so anything
  older than one rotation was gone — the paging above reached further back, but only as far as
  the live file went. It now numbers its output (`audit.1.jsonl`, `audit.2.jsonl`, …) and
  `GET /audit` parses every retained segment oldest-first, so search and paging reach the whole
  history. No database was added: the set is bounded by a 40-segment read cap (about 97 days at
  the measured 967 calls a day), which the answer reports as `segmentsTruncated` instead of
  growing without limit. `auditRetentionSegments` in `settings.json` (a count, `0`–`200`,
  default `0` = keep everything) keeps the newest N rotated segments and deletes the oldest
  past that, at the next rotation and immediately on save; the live file is never deleted, and
  the count is the promise — not a number of days, which no file mtime can honestly measure.

### Changed
- **The audit tab pages instead of growing a list.** Every answer used to be appended under the
  one before it, so a long log turned into a scroll you could not leave and the card never said
  where you were. It now asks the Host for one page at a time — the route already took `offset`
  and `limit` — and draws a pager instead of an append button. A page replaces the page before
  it, a refresh re-reads the page on screen (snapping back to the last one that still exists if
  retention shortened the log), and no pager is drawn when nothing matches.
- **The connection deadline and the retry pause moved to the Tools page.** Both apply to every
  tool, not just a directory refresh, but they lived on Share under a "Catalog refresh limits"
  heading. The card is "Catalog and connection limits" now and sits on Tools beside the other
  settings that apply to every call. A save is announced on the panel's own notice line, which
  is drawn on every tab, instead of the Share page's banner — a reader who moved the card but
  not the notice would have watched every save happen in silence.
- **The Share page no longer points at controls that left.** Its refresh result still
  said "change them below" after the five numbers moved to the Tools page, and the card
  that holds them never said when the three refresh budgets take effect. Both sentences
  are corrected, in both languages, and a test now fails on the old wording.

### Fixed
- **The caller-less history lines are a bucket you can actually pick.** The client
  menu has offered `?` for the lines written before the `client` field existed, but
  the filter compared against an empty string, so choosing that option always answered
  0 of 0 — an entry nobody could select. The menu, the filter and the row now take their
  label from one function, so the option the menu offers is the value the filter
  compares. The label is words as well — *not recorded* / *未记录* — because a bare
  question mark reads as a broken option rather than as a fact about an old line; the
  value stays `?`, so the request keeps the token the Host knows.
  (`src/host.js`, `client.parts/app.js`, `client.parts/dict.js`, `dev/p5.test.mjs`,
  `dev/render.test.mjs`.)
- **The page-size pick survives a filter click made while the page is still loading.**
  The size was recorded only when its answer arrived, so a filter pressed in that window
  rebuilt the request from the old value, re-sent the old size and silently undid the
  pick — and the select snapped back under the reader's hand. It is bound to the
  reader's choice now instead of to the answered size. The two ellipses also say which
  way they jump, and the go-to box carries the label the size box already had.
  (`client.parts/app.js`, `client.parts/dict.js`, `client.parts/style.js`,
  `dev/render.test.mjs`.)
- **The page controls stay on one row.** Their two boxes inherited `.dbmcp-input` and
  `.dbmcp-select` at `width: 100%`, which out-ordered the pager's own rules — the jump
  box stretched across the card and the count wrapped away from the controls it
  describes. Both are scoped under the row now. The pager's 28px height also lives in
  one custom property instead of three literal copies, so the band cannot step when a
  box grows for a two-digit number. (`client.parts/style.js`, `client.js`.)
- **The tools card's grouping is now covered by `npm test`.** `dev/tool-groups.test.mjs`
  existed and passed, but no npm script ran it — so a tool the server grew without a
  `TOOL_GROUPS` entry would have vanished from the page and no CI job would have noticed.
  It is part of both `test` and `test:ci` now.
- **A failure now says why it failed.** A raised error carried a `code` — `not_running`,
  `timeout`, `mcp_error` — that both audit writers dropped, so every raised failure read as
  one anonymous exception in the tab and in `logs/audit.jsonl`. Both writers lift it now,
  and the panel shows it beside the ok/failed pill, so the server being down is
  distinguishable from a statement being wrong without searching the file. A call refused
  by a conversation limit also leaves a line at all now: it was returning before anything
  was written, which left the one refusal a user asks about afterwards untraceable.
- **Both writers apply one `code` rule, on both sides of the wire.** A refusal travels two
  ways — raised, or returned as `{"ok": false, "error": {"code": …}}` — and the Host and the
  Python server each handled one of them differently: the Host kept a blank `"   "` (which
  is truthy, so the tab rendered an empty span) and would write a non-string straight
  through, while Python trimmed the raised side and did not check the payload side at all.
  Both now keep only a non-blank string and trim it, from a raised error and from a payload
  alike, so the same call cannot produce two differently-shaped lines. The panel guards the
  render too: a line written by an older version carrying a non-string `code` used to throw
  *Objects are not valid as a React child* and take the whole tab down.
- **A logged statement is now recorded verbatim, on both sides of the wire.** Only the
  Python writer reduced a statement to its shape — it replaced quoted literals with `?`
  before writing, while the Host kept them — so one log told two stories depending on which
  process spawned the server. Redaction is gone from both: a line has to be enough to
  reconstruct the call, and the values in a predicate are often the part someone goes looking
  for afterwards. Both writers now keep the statement as it was called, cut to the same 2000
  characters, which is what `docs/reference.md` says.

### Documentation
- **`docs/reference.md` no longer presents three `code` values as the whole set.** The audit
  section named `not_running`, `timeout` and `mcp_error` as though they were all a line could
  carry, when a refusal from the server arrives with `db_error` or `needs_schema` and a
  conversation limit with `user_error`. It reads as examples now, and says a non-blank string
  is the only thing written.
- **The docs no longer claim a statement is redacted.** `docs/reference.md`, `docs/cli.md`
  and `docs/cli.zh.md` all said string literals were replaced by `?` before the line was
  written. With redaction gone from both writers the statement is recorded as it was called,
  cut to 2000 characters, so all three now say that and keep the advice to treat the file as
  sensitive.
- **`docs/development.md` lists the suites it was missing.** The command list had no
  `test:setup-stream`, and the suite table had no row for `tool-groups`, `schema-listing`,
  `scope` or `target-change-permissions` — four suites that `npm test` runs and that the
  table silently skipped.

## [3.3.0] - 2026-12-10

### Added
- **The package ships the `db-relations-from-code` skill.** A schema with no declared
  foreign keys, or one whose application never writes a SQL join, is the case this
  plugin exists for and the case an agent gets wrong: it proposes the obvious
  `id`-to-`id` pair, the trace comes back empty, and nothing in the tool output says
  what to read instead. The skill is that reading list — MyBatis statements, JPA
  entities, hand-written DAOs, entry points worth grepping first — and it now travels
  with the plugin, so an install has it without a second copy to keep in step. It is
  served by a provider this package registers on the host's `skills` service, reading
  `skills/db-relations-from-code/SKILL.md` in place; the relative `references/…` links
  in its body resolve against that directory. The provider is registered on a nested
  fiber and never in this plugin's own `inject`, so a host with no skill registry — the
  standalone page, a plain MCP client — still mounts the panel and the tools. Its rank
  is 600, below every local root, so a copy in `.agents/skills` or `.dsh/skills` wins
  and the bundled one is only the fallback. A missing or malformed file makes the
  provider serve nothing rather than throw, because a throw in `list()` fails the whole
  catalog and not just this entry. (`src/skill.js`, `index.js`,
  `skills/db-relations-from-code/`, `dev/skill.test.mjs`.)
- **A Web UI button opens the panel as a page of its own.** The panel inside DSH is a
  side view: it shares the window's width with a conversation and goes away with it.
  The masthead now carries **Web UI** beside the docs link, and pressing it asks the
  Host to start the standalone server on its own port and hands back its address, so
  the page opens in a new tab with no DSH around it. The server runs in the Host's own
  process rather than as a child — `ui/server.mjs` refuses to run without a terminal,
  and a detached child would keep the port after DSH is gone — and one instance is
  kept, so a second press reopens the same address instead of racing the directory's
  `ui.json` for a second copy. It is not drawn standalone, where the page already is
  that, and `POST /ui/start` answers `404 dsh_only` there. The instance is closed with
  the Host. It wears the docs link's `.dbmcp-docs` look but is a `<button>`, which
  arrives with the platform's own chrome — a grey fill and a 2px outset bevel — so
  `.dbmcp-webui` resets `appearance`, `border` and `background` to nothing and the two
  entries in the masthead now read as one pair. (`src/host.js`, `client.parts/app.js`,
  `client.parts/style.js`, `client.parts/dict.js`, `client.js`,
  `dev/render.test.mjs`, `docs/guide.md`, `docs/guide.zh.md`, `docs/reference.md`.)

### Changed
- **The data-source file carries the saved passwords in the clear.** A passphrase
  sealed them into a vault at the end of the file, which meant the person receiving it
  needed a second channel for the passphrase and, in practice, the file was handed over
  with the passphrase in the same message. The box is gone: **Export the list** now
  sends `plaintext: true` and each source writes its own saved password on its entry,
  so the file is exactly one thing — configuration, passwords included — and the page
  says so where the passphrase box used to explain the sealing. The switch is per
  request and never the default, so a caller that does not ask still gets the
  settings-only file it always got, and `GET /datasources/export` is unchanged. A file
  sealed by an older version can no longer be opened from the panel: the import path
  still recognises it and says it is locked rather than pretending it is empty. The
  tick list also grew a search box, and **Tick all** / **Tick none** now act on the
  rows the search shows, so narrowing to three sources and ticking all ticks three.
  (`client.parts/app.js`, `client.parts/dict.js`, `client.js`, `src/host.js`,
  `dev/render.test.mjs`, `docs/guide.md`, `docs/guide.zh.md`, `docs/reference.md`.)
- **The structure browser opens with every schema group shut, and remembers which ones
  you opened.** A source with a few hundred tables used to pour all of them into the
  rail on arrival, which pushed the schema names — the thing the page is for — off the
  screen. Groups now start closed, **Collapse all** and **Expand all** move the whole
  tree at once (expand-all only opens the groups the filter left visible), and the
  groups you open are kept per source, so the next visit starts where the last one
  ended. Deleting a source drops its folds with it.

- **The README screenshot shows the panel as it ships now.** `asset/source-list.png`
  was still the 0.9.7 page: seven tabs, a `test` group, two sources, `总连接 2`. It is
  now a real capture of 3.2.0 taken off the live panel — twelve tabs, six sources, and
  every probe green — showing the health strip counts, the read-only / writable switch
  with `DDL` beside it, the engine badge, the banner each probe returned and the
  identifier chip a tool call needs. The caption in both READMEs was rewritten to name
  those parts instead of the old picture, and the English one says the capture follows
  the panel's UI language (Chinese), so nobody mistakes the labels for English copy.
  (`asset/source-list.png`, `README.md`, `README.zh.md`.)

### Fixed
- **An ambiguous entry table is refused instead of reported as a missing value.** On a
  two-schema source, `trace_by_key(value, entry_table="sales_order", entry_column="id")`
  answered `no_entry: no row held '1001' in sales_order.id` while `sales.sales_order`
  held exactly that row. The probe describes its table with `ask=False` so a walk never
  dies on a catalogue question, and `describe_table` answers such a name with
  `table not found`; `entry_candidates` swallowed that and returned no candidates, which
  the trace read as "this value is nowhere". Nothing had been read at all, so the
  advice — check the value — sent the caller looking in the wrong place. The probe now
  asks the catalogue which schemas hold the name and reports `schema_ambiguous` with the
  candidates and the qualified spelling to pass, and `no_entry` is not added on top of
  it. Naming the schema (`sales.sales_order`) already worked and still does.
  (`server/tracing.py`, `dev/trace.test.py`, `docs/reference.md`.)
- **A join rediscovered with its schema no longer stands beside the copy the graph
  already had.** The edge key includes the schema, so a graph written before it could
  tell schemas apart holds `sales_order.customer_id -> customer.id` under its bare
  names, and discovering the same join as `sales.sales_order.customer_id ->
  sales.customer.id` added a second row instead of adopting the first. The join then
  appeared twice in `list_edges`, and the half that had been walked and confirmed —
  with its confirmations and timings — was the half a schema-qualified trace never
  saw, because it looks the edge up by the qualified key. Discovery now adopts the
  legacy row, writing the schema onto it and recomputing its id, and a graph that had
  already grown both halves is folded back together the next time the join is
  discovered: the qualified row keeps the join and whatever the bare row proved moves
  onto it before it is dropped. A batch that declares the same join in two schemas
  adopts nothing — the bare row cannot say which one it was confirmed against, and
  crediting either would name the wrong tables. (`server/relations.py`,
  `dev/relations.test.py`.)
- **Mining the audit log asks for a schema only when there is something to orient.**
  Reading foreign keys is a whole-source read, so `6da1f4a` moved the schema question
  into the Host: a source holding two schemas used to answer from `public` and import
  nothing. A pre-flight, though, cannot see whether the log holds a single join, so
  **Mine from the audit log** refused before looking, and a source with an empty log was
  a dead end with no way through it. The question now lives in the tool, after the pairs
  are in hand: an empty log answers `mined: 0` without opening a connection, and a real
  one refuses with `needs_schema` and the candidate `schemas`, which fills the picker
  beside the button. The panel's failure body keeps the tool's own keys, since without
  them that list was dropped on the way out and the refusal named a choice it never
  offered. (`server/engines.py`,
  `server/main.py`, `src/host.js`, `dev/main.test.py`, `dev/schema-listing.test.mjs`.)
- **The "failing only" chip no longer disappears with the last failure it was
  filtering.** The chip was drawn only while some source was failing, but the filter
  it sets is remembered — so a reader who chose it and then watched the source
  recover was left with an empty list, no chip pressed, and nothing on screen saying
  what had emptied it. While it is the chosen filter the chip stays, showing an
  honest `0`, and clicking it brings every row back. (`client.parts/app.js`,
  `client.js`, `dev/render.test.mjs`.)
- **A password a connection string filled in is now cleared when the target moves
  without another paste.** The rule above compared nothing but where the value came
  from, so it only ran while a string was being parsed. Typing another user, host or
  database into the structured fields under the paste box moved the target with no
  parse at all, and alice's secret stayed in the box to be saved under bob's name.
  The form now remembers the connection the value was filled in for as well as its
  provenance, and every write to the draft goes through one settle step that empties
  the box once that connection is no longer the one on screen — the same comparison
  the server makes before it resets a stored secret, so the two ends agree. A value
  the reader typed is still never touched, and the box says why it emptied itself
  instead of leaving a blank field to read as an oversight. (`client.parts/app.js`,
  `client.parts/dict.js`, `client.js`, `dev/render.test.mjs`.)
- **A test server that cannot bind its first choice asks for the next one instead of
  failing the suite.** `dev/port.mjs` exists to keep a test server off the ports
  `fetch` refuses, and it retried only for that reason — a port something on the
  machine already holds (`EACCES`/`EADDRINUSE` from `listen`) went straight to the
  rejection, so a proxy sitting on 5060 failed `npm test` on a machine where nothing
  was wrong with the code. Both answers are the same answer: try the next number, and
  only give up when the rounds run out. (`dev/port.mjs`, `dev/port.test.mjs`.)
- **An edge line in `list_edges` carries the id the write tools take.** `feedback_relation`,
  `delete_edge` and `set_relation_condition` all key on `edge_id`, and the rendered graph
  never showed one — so an agent that had just proposed a join could only confirm it by
  guessing, and learned the real id from the `unknown edge` error it got back. The panel
  never had the problem because it reads the JSON, which has always carried `id`. The id
  is now one of the bracketed notes on each line, beside the source, the status and the
  fan-out, and `propose_relation`'s own answer prints it too, since a fresh edge is
  pending and the next thing a caller wants is to confirm it. (`src/tools.js`,
  `dev/render.test.mjs`.)
- **`list_edges` shows the note and the places an edge was recorded from.** `note` is
  where a caller writes the evidence — `src/main/java/demo/Order.java:31`,
  `mapper/OrderMapper.xml:18` — and `places` is the list a scan used to fill. Both were
  in the JSON and neither was rendered, so a graph read back through the tool said a
  join existed and never said why; the panel's search box has been matching on them all
  along, which is how the gap went unnoticed. (`src/tools.js`, `dev/render.test.mjs`.)
- **`propose_relation` reports the cost of the column it just recorded.** The tool has
  always returned `cost` — whether the referenced column is indexed and roughly how many
  rows its table holds — and the rendered answer dropped it, so the one fact that decides
  "confirm this now" versus "add a condition first" only reached the panel. It is now a
  line of its own when the column has no index, because that is the case that makes the
  next trace stop and ask for permission to scan. (`src/tools.js`, `dev/render.test.mjs`.)

### Removed
- **Scanning a project for the joins its code writes is gone.** `scan_code_relations`
  read a Spring Boot source tree — MyBatis mapper XML, `@Select`/`@Insert` annotations,
  MyBatis-Plus fragments — and proposed the pairs it found as `pending` edges, which
  made the relations page a place to point at a checkout. Reading a repository is the
  agent's job, not the panel's: the tool, its `POST /relations/scan` route, the
  **Scan a project** button and its directory picker are all removed, and the page now
  offers the three ways that start from the database — import the declared keys, mine
  the audited statements, or add a join by hand. Edges already mined this way stay in
  the graph with the `file:line` places they carry; only the way to make new ones is
  gone. (`server/main.py`, `server/engines.py`, `src/host.js`, `client.parts/app.js`,
  `client.parts/dict.js`, `client.js`, `dev/*`, `README.md`, `README.zh.md`,
  `docs/guide.md`, `docs/guide.zh.md`, `docs/reference.md`, `docs/design-notes.md`,
  `docs/development.md`.)

## [3.2.0] - 2026-12-07

### Added
- **The source list on the SQL page folds down to the ticked sources.** A registry worth
  scrolling means the three sources a statement actually runs on are somewhere in the
  middle of it; **Fold list** and **Unfold list**, in the row that carries **Tick all**,
  fold the list itself to those rows and bring every row back with the ticks untouched.
  Folding with nothing ticked is held rather than drawing an empty box, which reads as a
  broken list instead of as a fold, and the page says how to get out; a one-row list gets
  no pair because there is nothing to fold — except while the list is folded, where
  **Unfold list** is the only way out and so must stay. Folded and empty names its cause:
  nothing is
  ticked, or the search is hiding what is ticked — two different fixes, so the sentence
  differs, and a search that matched nothing keeps its own line instead of blaming the
  fold. The pair beside **Run** keeps folding the
  answer blocks and no longer appears beside the picks, so the two switches now say which
  thing each folds instead of looking like one pair drawn twice.
  (`client.parts/app.js`, `client.parts/dict.js`, `client.js`, `dev/render.test.mjs`,
  `docs/guide.md`, `docs/guide.zh.md`.)

### Fixed
- **The fold switch no longer disappears on the SQL page.** **Fold all** and
  **Unfold all** were drawn only when more than one answer block was already on
  screen, which meant they were missing in the two states a reader most often
  looks for them: before the first run, and after a run that came back with no
  block at all (every source failed, so the page says so in a sentence and draws
  no cards). The pair now counts what could be folded — the answer blocks once
  there are any, otherwise the ticked sources the run would use, filtered the
  same way the run filters them so a tick left over from a removed source does
  not promise a block that cannot arrive. While nothing is drawn the pair is
  shown but held, so the page says it has a switch without pretending there is
  something behind it. (`client.parts/app.js`, `client.js`, `dev/render.test.mjs`,
  `docs/guide.md`, `docs/guide.zh.md`.)
- **A pasted connection string without a password no longer keeps the last one.** The
  paste box filled the form in field by field, and it wrote a password only when the
  string carried one — so replacing `postgresql://alice:s3cret@host/db` with
  `postgresql://bob@host/db` moved every other field to bob and left alice's password
  sitting in the box, where saving stored one account's secret under another account's
  name. The form now remembers where the value came from: a string that carries a
  password overwrites the box and marks it automatic, a string that carries none
  clears it only when it was filled in that way, and what the reader typed is left
  alone — typing makes the value theirs, and an empty box forgets that it ever had
  one. (`client.parts/app.js`, `client.js`, `dev/render.test.mjs`.)
- **The status-strip chips say which one is chosen.** `is-active` is a colour, so a
  screen reader had nothing to announce and the chips — the only filter control the
  list has — read as four plain buttons. They now carry `aria-pressed`, the way the
  audit-log chips already did. (`client.parts/app.js`, `client.js`,
  `dev/render.test.mjs`.)

## [3.1.0] - 2026-12-06

### Breaking
- **A table name that lives in several schemas is now a question, not a guess.**
  `datasource` stopped having a default in 3.0.0; `schema` had the same problem one
  level down and kept it. A source pointed at a whole server can hold the same table
  name twice — a warehouse keeps `archive.customer` beside `sales.customer`, and
  openGauss ships `dbe_perf` and `db4ai` next to the user's own work — while the
  relation graph stores a bare table name. Every read therefore had to ask the
  catalogue where the table lives, and the catalogue could answer "two": that
  answer was thrown away, so the read fell through to `search_path`, which is
  `public` for a fresh session. `describe_table`, `get_ddl` and `sample_rows`
  described or sampled whichever table `public` held under that name — or reported
  *table not found* for a table the graph insisted existed — and `discover_relations`
  read `public` and imported its keys alone, so a source whose keys live in `sales`
  came back with a graph that looked exactly like a schema with no foreign keys at
  all. Measured on the sample openGauss source: 3 of 9 keys imported, the other 6
  silently absent. The four tools now resolve the schema the way a `datasource` is
  resolved: a named `schema` wins, then the source's pinned schema, then the
  catalogue when exactly one schema holds the name. More than one and the call is
  refused with `customer is in 2 schemas, and this call did not name one: archive,
  sales` and a hint that tells the agent to ask which one is meant. For
  `discover_relations` the refusal is `this call did not name a schema, and 2
  schemas hold tables: …`, because the foreign-key statement reads one schema per
  round trip by construction. Two behaviours are deliberately unchanged: a source
  with a single schema answers itself with no extra question and no extra round
  trip beyond the one lookup it already made, and `list_tables` still lists every
  schema. Internal probes that cannot ask a human — the trace walk's entry
  candidates, the catalog lookups behind `column_cost` and `propose_relation`, the
  bundle refresh, and the alias preview — keep the old fallback, so an ambiguous
  name degrades one step of a walk into a warning instead of failing the whole
  call. (`server/engines.py`, `server/main.py`, `server/tracing.py`,
  `dev/engines.test.py`, `dev/main.test.py`.)

### Added
- **One statement can now run on several sources at once — and the panel has the page
  for it.** One schema split across shards is a common shape (tenant databases, a
  sharded archive, the same dictionary on three engines), and until now the agent had
  to ask each source in turn and stack the answers itself, which cost one round trip
  per shard and produced no table. `execute_sql_many` is the twenty-second MCP tool: it
  names its sources (`datasources` ids, or a `group`, never "all of them" — a call that
  names nothing is refused, because the convenient default is the one that writes
  somewhere nobody meant), runs the statement on each in parallel with one connection
  per source, and returns one card per source, plus a merged table when the
  statement returns rows. A shard that
  fails is reported next to that shard and does not fail the call. The merge stacks
  only sources whose columns agree by position, never deduplicates rows, and sorts on
  `"col"` / `"-col"` with NULLs last. The **SQL** tab is the page: tick the sources,
  type the statement, run, read the per-source cards and the merged table. It is not a
  second, looser path — the page posts to one route, which forwards a fixed list of
  fields to the same tool the agent calls, so the global write switch, each source's
  `readOnly` and `allowDdl` apply unchanged. A statement that changes data on more than
  one source is refused without `confirm_no_transaction: true`, because there is no
  cross-database transaction: one shard can commit what another refuses, nothing rolls
  the landed half back, and the answer says `partial`. This reverses the panel's old
  promise in the docs — *"the panel accepts no SQL"* was true when it was written and
  is not any more; it is now one page that runs your statement, guarded like everything
  else. It is still not a distributed query: each statement runs independently, so a
  `limit` inside the SQL applies per shard and `count(*)` has to be added up by the
  caller. (`server/aggregate.py`, `server/main.py`, `src/host.js`, `src/tools.js`,
  `client.parts/app.js`, `client.parts/dict.js`, `client.parts/header.js`,
  `client.parts/style.js`, `README.md`, `README.zh.md`, `docs/reference.md`,
  `docs/safety.md`, `docs/safety.zh.md`, `docs/guide.md`, `docs/guide.zh.md`,
  `docs/development.md`.)
- **A datasource bundle can carry the passwords — sealed under a passphrase.** The
  registry card used to travel credential-free and leave the receiver to retype every
  password, which made a share that was supposed to save work cost the person on the
  other machine the same work; the first cut then wrote the passwords into the file in
  the clear, which is fine to send only if you would also mail your password list.
  Export now takes a passphrase (`POST /datasources/export`, in the body — a query
  string would keep it in logs) and writes the saved passwords as one `vault` section
  sealed with `scrypt` (N=2^15, r=8, p=1) and AES-256-GCM, the same envelope
  `secretbox` already uses. The file holds no password in the clear and no key at
  all, so it is safe to send the way you would send any other file, and the
  passphrase travels another way. Leave it empty and the file carries the settings
  alone. A sealed file is refused without its passphrase (`400 passphrase_required`)
  and with a wrong one (`400 passphrase_rejected`); the preview reports whether it
  opened a vault and which sources it has a password for, and never prints the value.
  An import saves the opened passwords through `writeSecrets` — sealed as any other
  stored password, never plaintext on disk — and does not replace a password this
  machine already holds unless the endpoint moved (the old password belonged to the
  old endpoint). Sources still without one are listed so they can be filled in. The
  fingerprint still covers only endpoints and accounts: a new passphrase does not
  change what the file is about.
  (`src/secretbox.js`, `src/host.js`, `client.parts/app.js`, `client.parts/dict.js`,
  `dev/p5.test.mjs`, `dev/render.test.mjs`, `docs/guide.md`, `docs/guide.zh.md`.)
- **The data-source list can travel as its own bundle.** The Share tab had one card
  for a graph + scenes and nothing for the registry that points at the database —
  the part a second machine actually needs first. A second card now exports the
  whole list (or reads a received file) as a `dsh-db-mcp/datasources` JSON with its
  own fingerprint: a hash of endpoints and accounts, because the graph bundle's
  fingerprint covers edges only and must not be made to vouch for connection
  settings. `publicProfile` projects credentials away before anything is written,
  so the file carries hosts, ports, databases and read-only flags; `hasSecret`
  says which sources expect a password so the receiver knows what to type in
  locally (the next entry let the password travel with it, sealed under a passphrase).
  Import is the same two-step dance as a graph — preview (read-only: new / update /
  unchanged, matched by endpoint and account rather than name) then confirm under
  the registry lock — and refuses a file changed since its preview. Updates keep
  the local id, creation time and last probe; a source whose endpoint changed does
  not inherit the old password. This distributes configuration; an HTTP endpoint
  already shares the same live registry with MCP clients at runtime, so the two
  are complementary, not competing. (`src/host.js`, `client.parts/app.js`,
  `client.parts/dict.js`, `dev/p5.test.mjs`, `dev/render.test.mjs`,
  `docs/guide.md`, `docs/guide.zh.md`.)
- **A confirmation given by mistake can be taken back.** Every state on the relation
  graph had a door out of it except the one that matters most: a `confirmed` or
  `trusted` edge carried its status chip, its cost line and its confirmation record,
  and the record is read-only — so a single wrong click on **Confirm** was permanent
  until the edge was deleted, and deleting it threw away the measurements too. A
  fourth verdict, `withdrawn`, returns the edge to `pending`: `confirmCount` starts
  again from zero (a leftover run would hand the trust badge straight back on the next
  `ok`, which is precisely the mistake being corrected), `lastVerifiedAt` is cleared,
  and the withdrawal is written into the history as `withdrawn` so the record still
  says what happened. It is deliberately *not* a rejection: the join was never wrong,
  the click was, so `rejectCount` and `lastFailure` are untouched and the edge is not
  filed in the blacklist. The cost figures and the timing window stay, because they
  measured the column rather than the decision. An edge that is not `confirmed` or
  `trusted` has nothing to withdraw and comes back as a `user_error` with the reason —
  the alternative, silently ignoring it, would report a correction that never
  happened. On the panel every confirmed/trusted row now shows **撤销确认** next to its
  record; it disappears with the status, since pending rows already carry Confirm.
  (`server/relations.py`, `server/main.py`, `client.parts/app.js`,
  `client.parts/dict.js`, `dev/relations.test.py`, `dev/render.test.mjs`,
  `docs/reference.md`, `docs/design-notes.md`.)
- **The tools card groups its switches, and each group has one of its own.**
  Twenty-one rows in one flat list stopped being readable once the row count passed
  a screen: the tools that belong to one question — describe a table, read a few
  rows, follow a value — sat scattered between tools from other questions, and
  turning a whole capability off (say, everything that writes to the relation graph)
  meant twenty-one visits to the same switch. The card now shows six sections in a
  fixed order — connections, tables and columns, reading rows, the relation graph,
  following a value, scenes and aliases — each with the count it holds (`5 / 8`) and
  a switch in its header that turns the whole section on or off in one save. A tool
  the server publishes that no section names is not dropped: it lands in a trailing
  *Other* section, because a missing row and a broken switch look identical from the
  page. `dev/tool-groups.test.mjs` pins both directions — every published tool is
  declared, every declared tool is published — so a tool added to the Python server
  without a home fails the build instead of quietly disappearing from the page. A
  section also folds: its heading carries the arrow the datasource groups already
  used, the whole heading is the hit area, and folding drops only the rows — the
  switch, the name and the `5 / 8` count stay, because those are what a reader checks
  without opening it. The folded set is a browser preference stored beside the tab
  and the search text, never a Host setting, so collapsing a section does not touch
  what the server offers. The card's title row carries **折叠全部 / 展开全部** as well:
  one arrow per section still meant six clicks to put the card away, and a reader
  who wants a short page should not have to find six headings first. The two
  buttons keep their own state — each is disabled while what it asks for already
  holds — so neither ever reads as a working control that does nothing.
  (`src/tools.js`, `src/host.js`, `client.parts/app.js`, `client.parts/dict.js`,
  `client.parts/style.js`, `dev/tool-groups.test.mjs`, `dev/render.test.mjs`.)
- **The plugin ships a PNG copy of its icon.** The card reads `icon` from the
  manifest, inlines the file and only accepts SVG, PNG, JPEG or WebP under 256 KiB,
  so `icon.svg` was the only form the artwork existed in — awkward for anything that
  wants a bitmap (a store listing, a README badge rendered by an image service, a
  copy of the tile in a slide). `icon.png` is the same artwork at 512×512 with a
  transparent surround: the svg stays the manifest icon, the png is exported at
  `./icon.png`, listed in `files`, and `dev/infra.test.mjs` now checks that it is a
  real PNG, under the cap, and actually inside `npm pack`.
- **The panel has a way out to the documentation.** Everything the plugin explains —
  the `docs/*.md` pages behind the `## 文档` table in `README.zh.md` — was reachable
  only by finding the package directory first, and the Runtime tab's *open folder*
  answer made it worse by being the folder rather than the page. The masthead now
  carries a **在线文档 / Docs** link left of the status pills: it opens the repository
  README in the reader's language (`README.zh.md` for a `zh` locale, `README.md`
  otherwise), which is the index every other page hangs off. It is an anchor, not a
  button and not a pill — the old Star link read as a third status and was removed
  for exactly that reason, so this one carries no border, says where it goes, and
  marks the outbound jump with an arrow. There is no hosted documentation site: both
  `halcyon666.top/docs/…` and the `halcyon6669.github.io` pages answer 404, so the
  GitHub README is the address that actually resolves.
- **The scene form finally has a stage editor.** A scene's `stages` are the reading
  order a business question implies (order, payment, shipment), and a weak link is
  keyed by a stage name — so without a way to declare stages, the *from stage*
  picker in the weak-link block only ever offered its own placeholder and weak links
  could never be filled in. Each stage row now takes a name, a member table, a
  `locate` kind (`edge`, `alias`, `weak`) and up to four display columns; deleting a
  stage also drops the weak links that named it, so no dangling reference is left
  behind. The host-side limits are unchanged (50 stages, four columns each) and the
  Python side still trims anything past them.
- **`GET /clients` says when an entry points somewhere else.** A client config that
  exists but names another runtime — an installed entry left pointing at a temporary
  directory, or at a second checkout — now comes back `configured: false,
  elsewhere: true` instead of counting as configured, and the panel shows
  *points at another runtime*. For TOML clients the comparison unescapes the basic
  string first, so a Windows path written as `C:\\Users\\…` still compares equal.
- **The structure view lists every schema, the engine's own included.** `list_tables`
  left out `pg_catalog`, `dbe_perf`, `mysql` and friends, and stopped at 500 tables.
  On a PostgreSQL source carrying 520 scratch tables that reported `ops` and `sales`
  as empty groups, and the filter box — which only searches what came back — matched
  nothing for `sales_order` although the table exists. Hiding was never one decision
  but three: the SQL said `not in ('pg_catalog', …)`, Python re-filtered by name, and
  Oracle relied on `ORACLE_MAINTAINED`. They disagreed, so `?schema=pg_catalog` was
  answered by `not in ('pg_catalog') and table_schema = 'pg_catalog'` and came back
  empty. Both filters are gone and the reply is simply the catalogue; `limit` still
  defaults to 500, and the panel's *List everything* button widens it. Narrow by
  `schema` when browsing rather than trusting a view of the catalogue that the
  catalogue cannot itself describe.

### Changed
- **The SQL page reads like a result grid.** The merged table arrived as a finished
  picture: to read it in another order you typed keys into a *Sort the merged rows*
  box and ran the whole fan-out again, and nothing on the page said which shard a row
  had come from. Click a header to sort by that column — once for ascending, again for
  descending, a third time for the order the sources were stacked — and one search box
  above the table narrows it to the rows where any column contains what you typed.
  With a box under every header the empty fields set the width of the table and the
  header read as a row of empty inputs; one box reads better and searches more, since a
  word no longer has to be in the column you put it under. Both
  happen in the browser over rows the page holds, so neither costs a second query,
  and a new result clears both rather than leaving a filter behind that hides rows.
  When the merged rows came from more than one source, the first column names each
  row's source: `merged.rowSources` is a parallel list of source ids, in row order
  after any sort, and `merged.stackedTotal` reports how many rows were stacked before
  the merged table's own cap, so a cut table shows `40 row(s) in total` beside its
  count instead of a number that silently reads as the whole answer. Each source's
  answer is drawn as its own bordered block, and one whose list was cut at the row cap
  says `(truncated)` after its count instead of looking complete. The row count box
  under the statement is the page's own *rows per source* (1 to 2000, default 2000)
  rather than the Tools-page setting, so a fan-out can be made cheap without changing
  the cap every other query uses.
  (`client.parts/app.js`, `client.parts/dict.js`, `client.parts/style.js`,
  `server/aggregate.py`, `docs/guide.md`, `docs/guide.zh.md`, `docs/reference.md`.)
- **A fan-out opens one connection per source, in one wave.** `MAX_FANOUT` capped a
  call at 16 sources but `MAX_PARALLEL` was 8, so a legitimate 16-source call ran in
  two rounds: extra wall time for a call the caller had already been allowed to make,
  and enough dead time to push a slow statement past the deadline it set — the failure
  then arrived looking like a broken tool rather than a slow statement. `MAX_PARALLEL`
  is `MAX_FANOUT` now, so the pool opens exactly one connection per named source and
  `docs/reference.md` no longer claims eight.
- **The datasource export can carry only what you tick.** *Export the list* wrote the
  whole registry every time, so moving one connection to another machine meant
  exporting five and pruning them by hand. The sources are now a checklist under the
  button: tick some and `GET /datasources/export` gets one `?id=` per ticked source
  (the route always took them, the panel just never sent any), tick none and the file
  is the whole list exactly as before. A tick left on a source that has since been
  deleted is dropped before the request, because the host answers an unknown id with
  `400 unknown datasource` for the whole file. The counter beside the button turns
  into `已勾选 n / total 个——只导出这些。` as soon as something is ticked.
  (`client.parts/app.js`, `client.parts/dict.js`, `client.parts/style.js`,
  `dev/render.test.mjs`, `docs/guide.md`, `docs/guide.zh.md`.)
- **The Share tab's import area is a file picker and nothing else.**
  "A bundle to import" carried a six-row textarea below **Choose a file…**, so the
  card read as a JSON editor: on a bundle chosen from disk the box held the whole
  file, redraw and all, and pushed *How to import join status* and the two-step
  buttons out of view. A bundle arrives as a file — the export half writes one —
  so the box was a second entry point for the same `shareBundle` state with no job
  of its own. It is gone, along with `share.importPlaceholder` and the
  `.dbmcp-bundle-text` rule; the hint under the button now says `还没选文件。`
  instead of pointing at a box that no longer exists, and `share.needBundle` asks
  for a file rather than "a file or a paste". Preview and confirm are unchanged:
  the picker still fills `shareBundle` and every step reads it from there.
  (`client.parts/app.js`, `client.parts/dict.js`, `client.parts/style.js`,
  `dev/render.test.mjs`, `docs/guide.md`, `docs/guide.zh.md`.)
- **The schema question now says how big each candidate is.**
  `customer is in 2 schemas, and this call did not name one: archive, sales` told the
  agent there was a choice but nothing about how to describe the choices to a person,
  and on a real cluster that choice is lopsided. Measured on the sample openGauss
  source, the seven schemas a `discover_relations` call is asked to choose between hold
  1, 177, 2, 520, 3, 5 and 6 tables — `db4ai`, `dbe_perf`, `dbe_pldeveloper`,
  `gaussdb`, `ops`, `public` and `sales` respectively — and the caller's own work is
  in the smallest of them. Both refusals now carry a count, read in one extra round
  trip: `customer is in 2 schemas, and this call did not name one: archive (312
  tables), sales (6 tables)`. The count is the only thing said about a schema, and
  deliberately so: labelling "the engine's own" schemas by name is wrong on this very
  source, where `ops` holds the real `ledger`, `shipment` and `tracking_event` tables.
  A catalog that cannot answer the count falls back to bare names, so an unreadable
  catalog still asks exactly as before. (`server/engines.py`, `dev/engines.test.py`,
  `docs/reference.md`.)
- **The three working tabs moved to the end of the row, ahead of Share.** Relations,
  Scenes and Trace are where the panel is actually read from, but they sat fourth,
  fifth and sixth — behind the data-source forms on the left and the setup tabs
  (Clients, Runtime, Tools, Audit log) in the middle, so the tabs a reader returns
  to were the ones furthest from the edge they were going towards. They now close
  the row: *Data source list · New data source · Import from DBeaver · Clients ·
  Runtime · Tools · Audit log · Relations · Scenes · Trace · Share*. Only the order
  changed; every tab keeps its id, so a panel remembering `graph` reopened on the
  same tab.

### Added
- **The Audit log can be filtered by client type.** A shared endpoint is called
  by the agent, the panel and whatever name an outside MCP client connected with,
  so the card now carries a **Filter by client** dropdown next to the outcome
  chips. Its options are the client names actually present in the loaded entries
  (they are data, not fixed labels), it combines with the All/Failed/OK filter,
  and a selection that a refresh made stale falls back to "all" rather than an
  empty list. Still a pure in-memory filter: no extra round trip, no data-layer
  change. (`client.parts/app.js`, `client.parts/dict.js`, `client.parts/style.js`.)
- **The SQL page folds its per-source answers.** Five answers — five failures, each with
  a paragraph from its driver — used to push the merged table off the screen, because
  every card is drawn open. **Fold all** / **Unfold all** are drawn twice, once beside the
  source picks at the top and once beside **Run** at the bottom: a page with five sources
  scrolls between them, and a reader who has just run a statement is already at the second
  one. They appear only when there is more than one answer to fold, so a single-source run
  keeps its one-line header, and every block has an arrow of its own. A folded block keeps the row
  that identifies it — id, elapsed time, and the headline count, so the numbers stay
  comparable — and drops the sentence and its table. Like the sort and the filters this
  is a reading of the answer on screen: a new run brings new cards, and those arrive
  open. (`client.parts/app.js`, `client.parts/dict.js`, `client.parts/style.js`,
  `dev/render.test.mjs`.)
- **The SQL page's source list can be searched, and Tick all follows the search.** A
  registry of two dozen sources made the list the longest thing on the page and Tick all
  a guess at what it would reach. A box under the two buttons narrows it to the sources
  whose name, identifier, group or type contains what you type — those four are what the
  row draws, and the search reads exactly them, so a hit never points at a field the row
  is not showing — and **Tick all** / **Tick none** then act on the rows you can
  see: Tick all adds every shown source without touching the rest, Tick none drops every
  shown source and leaves a hidden tick alone. An empty result says so instead of
  showing a blank list. (`client.parts/app.js`, `client.parts/dict.js`,
  `client.parts/style.js`, `docs/guide.md`, `docs/guide.zh.md`, `dev/render.test.mjs`.)

### Fixed
- **A `ui` start link is good for ten minutes and can be opened more than once.** It was
  single-use: the ticket was deleted from the server on the first `POST /ui/session`, so
  opening the printed address in a second tab — or reloading a tab whose `localStorage`
  token was gone — answered `403 bad_ticket` "no longer valid", and there was no way to
  tell "already used" from "expired". What ends the link is now the clock alone: the
  ticket stays acceptable until its deadline, and the agent's ten minutes of exposure
  through a terminal scrollback is unchanged. The refusal message names expiry rather
  than misuse, and the wire name `bad_ticket` is kept. (`ui/server.mjs`, `ui/shell.js`,
  `src/cli.js`, `dev/ui-server.test.mjs`, `docs/cli.md`, `docs/cli.zh.md`,
  `docs/reference.md`, `README.md`, `README.zh.md`.)
- **The statement time limit is a panel setting, not only an environment variable.**
  `DB_MCP_STATEMENT_TIMEOUT_MS` was the only way to change the thirty-second deadline,
  and it is read from the environment of the Python child — which a panel user cannot
  reach and which an outside client's process may never have. A `CREATE INDEX` on a
  12.6M-row table needs minutes, so the limit was effectively fixed at a value that
  made one honest operation impossible. `settings.json` now carries `statementTimeoutMs`
  (milliseconds, `30000` by default, `0` for no limit) and the panel edits it in
  seconds on the Context optimisation card; the Python child re-reads the file on every
  call, so a change applies to the next statement without a restart. An exported
  `DB_MCP_STATEMENT_TIMEOUT_MS` still wins over the file, the way `DB_MCP_TEXT_POLICY`
  wins over `textPolicy`, because that is how an operator pins a whole deployment —
  and the refresh was placed before that guard, which used to `return` early and would
  have skipped anything stored behind it. The same number now also sets the budget the
  Host gives the tool call: the limit plus fifteen seconds, or no budget at all when the
  limit is `0`, so what a caller sees is the engine's own timeout instead of
  `tool call timed out after 60000ms`. That mattered more than the number: measured on
  the sample openGauss 5.0.0 source, the session stores the value
  (`SHOW statement_timeout` answers it) and then never interrupts anything — a 32 s
  `pg_sleep` and a 900M-row `generate_series` count both ran to completion with the
  limit set to 1.5 s — so the Host budget was the only enforced bound there.
  (`server/engines.py`, `server/store.py`, `src/host.js`, `src/tools.js`, `src/mcp.js`,
  `client.parts/app.js`, `client.parts/dict.js`, `dev/engines.test.py`,
  `dev/store.test.py`, `dev/p5.test.mjs`, `docs/reference.md`, `docs/safety.md`,
  `docs/safety.zh.md`, `docs/guide.md`, `docs/guide.zh.md`.)
- **A `settings.json` saved with a byte-order mark read as corrupt, which silently
  disabled every setting in it.** PowerShell 5.1's `Set-Content -Encoding utf8` and
  several editors write a UTF-8 BOM without asking; `json.loads` refuses the text that
  follows it, so the file was cached as `corrupt` and read as `{}` — a limit typed in
  by hand looked saved and did nothing, and the panel showed its defaults and would
  have rewritten the file over the user's keys on the next save. The BOM is now
  stripped before parsing in both places that read the file (`server/store.py` for
  every settings/registry read, `src/host.js` for the panel), and a BOM in front of
  genuinely broken JSON still reads as corrupt rather than crashing.
  (`server/store.py`, `src/host.js`, `dev/store.test.py`, `dev/engines.test.py`,
  `docs/reference.md`.)
- **A datasource bundle dropped its passwords on the machine that needed them most.**
  Import walked the plan's *new* and *updated* sources and skipped the *unchanged*
  ones, which is right for settings and wrong for passwords: "unchanged" is a claim
  about the endpoint, not about the secret. Copying `datasources.json` to another
  machine, or losing `secrets.json` while keeping the registry, is exactly the case
  the bundle was built for — and there every source previews as unchanged, so the
  file imported its settings and left the passwords behind: `withPassword: []` with
  an empty `secrets.json` afterwards. Unchanged steps now go through the same
  `keepPassword` the other two kinds do, and it still refuses to overwrite a password
  this machine already holds unless the endpoint moved, so a sync cannot undo a value
  someone typed locally. Three regression checks cover the lost-password machine
  (`dev/p5.test.mjs`): unchanged preview, password restored, sealed at rest.
  (`src/host.js`, `dev/p5.test.mjs`.)
- **The Audit log no longer hides what happened to the log itself.**
  A file that could not be read — permissions, a torn directory, a JSON envelope
  that failed to parse — produced the same "No tool call has been recorded yet"
  as a genuinely empty log, because the host's `ok: false` and error string were
  never read by the panel and the fetch's `.catch` was empty. The card now shows
  the read error on its own warning line. When the live file outgrows 512 KB the
  host renames it to `audit.1.jsonl` and starts a fresh one, but the panel only
  reads the live file: older calls appeared to vanish at rotation, with no hint
  that they were still on disk. `/audit` now reports the rotated file's path and
  the card says where the older tail lives. The log is also read only when its
  tab is opened rather than on every panel load, so the other tabs no longer pay
  for a full-file read and parse. (`src/host.js`, `client.parts/app.js`.)
- **The Audit log makes failures and slow calls visible without leaving the tab.**
  Failed rows are the reason to open an audit log, yet only a small pill and an
  error code were red — in a long list they did not stand out. The whole row is
  now tinted with a red left rule, and a new **All / Failed only / Succeeded only**
  filter runs on the entries already in memory (no extra request; at most 200).
  Durations over 500 ms are yellow and over 1 s red, so a slow call can be picked
  out without reading every number; hovering explains the colouring. These are
  panel-only changes: the data layer and the audit format are untouched.
  (`client.parts/app.js`, `client.parts/dict.js`, `client.parts/style.js`.)
- **A per-call SQLite timeout could be charged to the wrong connection.**
  SQLite has no server-side statement timeout, so a per-call slice is recorded in a
  table and installed as a progress handler. The table was keyed by `id(connection)`
  alone; CPython reuses a freed address, so a test that armed a 400 ms slice and never
  consumed it left an entry the *next* connection was handed — CI measured a statement
  that should have reported `30s` reporting `0.4s` instead. Each entry now carries the
  connection object and is honoured only when that same object asks for it; a recycled
  address can no longer inherit someone else's budget. The same leak had a production
  path too: `describe_table` armed the slice before `pick_schema`, but only disarmed it
  in a `finally` entered after the lookup returned, so a failed catalogue lookup left
  a live deadline on a connection the refresh reuses for the next table. Arming and
  schema selection now sit inside that `finally`'s scope. Two regressions cover both:
  a stale entry at a live connection's key, and a schema lookup that raises.
  (`server/engines.py`, `dev/engines.test.py`.)
- **The Share tab's fields sat flush against each other.**
  A `card` is a bare surface with padding, not a stack — every other page builds its
  own spacing with a form grid. The Share card passed its six short blocks straight
  in, so each one touched the next: the datasource picker ran into the export buttons,
  "schema" into the file picker, and the status select into **Preview changes**. Only
  the hint paragraphs were separated, and by their own default margin, which also put
  a cell's explanation closer to the *next* field than to the one it explains. The card
  now stacks its children with a 12 px gap and zeroes the margins those children carry,
  the cells inside get 6 px, and a cell's hint no longer pulls away from its own input.
  The spacing belongs to this page, not to `card`, so it arrives as
  `.dbmcp-card.is-share` and `card` gained an optional `className` to carry it —
  no other tab changes. (`client.parts/app.js`, `client.parts/style.js`.)
- **A strip of failing sources grew past the card once several of them failed.**
  The health strip printed every failing source name, so five down sources already
  pushed the line out of the card and off the page — exactly the case where the strip
  matters most. It now names the first three and counts the rest (`+2 more`,
  `及其它 9 个`); the full list stays in the element's `title`, so hovering still
  answers "which ones". The strip is allowed to wrap, and only the failure counter may
  break mid-name — the healthy counts keep their one line, because an ellipsis there
  would hide which sources are down rather than save space. (`client.parts/app.js`,
  `client.parts/dict.js`, `client.parts/style.js`, `dev/render.test.mjs`.)
- **The panel's "Import foreign keys" button imported nothing from a source with
  more than one schema.** Reading foreign keys is a one-schema statement, so after
  `discover_relations` learned to ask instead of silently reading `public`, the graph
  page's button — which sends no schema at all — was answered with a `user_error` a
  button cannot answer. On the sample openGauss source that meant nine keys in
  `sales`/`public` became zero imported. The Host now asks the catalogue first, the
  same way the structure page does: a source holding tables in one schema answers
  itself, and one holding several comes back with `needs_schema` plus the list, which
  the graph page turns into a picker next to the source selector. Switching the
  source clears the pick, because a schema belongs to one source and carrying it over
  would read the wrong tables while looking like it worked. The engine's own
  catalogue schemas (`pg_catalog`, `information_schema`, `pg_*`) are left out of that
  list — they hold no user foreign keys and the tool skips them anyway, so offering
  them would be a choice that always answers "no keys". (`src/host.js`,
  `client.parts/app.js`, `client.parts/dict.js`, `client.parts/style.js`,
  `dev/schema-listing.test.mjs`.)
- **A per-call statement limit was left armed for every statement after it.** A
  refresh bounds each table with its own slice of the run's budget, which on SQLite
  means installing a progress handler with an absolute deadline. Nothing took that
  handler off again, and a refresh reuses one connection for the whole payload, so
  the first table to run out of budget poisoned the rest: every later statement was
  interrupted the moment it began and reported the *earlier* table's limit. Measured
  on a 20 000-row self-join: after one `describe_table(..., timeout_ms=40)` the next
  read came back `interrupted` in 0 ms instead of running its 1.2 s. The deadline now
  travels with the connection (the SQLite connection object takes neither attributes
  nor weak references, so it is keyed by identity in a module-side table) and is
  popped when the call that set it finishes. Two smaller faults came out of the same
  place: `execute_sql` re-armed the *module default* over a per-call slice, so a call
  asking for 50 ms still ran 30 s, and a timeout always named the default in its
  message (`the statement ran longer than 30s`) even when the slice that fired was
  0.05 s. Both now report and honour the limit actually in force.
  (`server/engines.py`, `dev/engines.test.py`.)
- **A writable openGauss source could land on a standby and refuse every write.**
  Cluster URLs are ported from JDBC, and they carry `targetServerType=master` — the
  parameter that tells a JDBC driver to connect to the primary only. `py_opengauss`
  does not read it, so the driver took the first host of `host:port,host:port,…`
  that answered, and on a one-primary/two-standby cluster that is often a standby:
  every `INSERT` came back as `cannot execute INSERT in a read-only transaction`,
  while the same URL inserted happily from DBeaver. A writable source now walks the
  node list itself, and after each successful handshake asks the node
  `SELECT pg_is_in_recovery()`: a standby (true) is closed, recorded in the attempt
  log and skipped, and the walk moves on until a primary answers. Read-only sources
  keep the old behaviour on purpose — they connect to the first node that serves and
  may sit on a standby, which is what spreads their read load. A node that cannot
  answer the probe is kept rather than dropped: an older build may not expose the
  function, and throwing away the only session we have would turn a usable
  connection into an error. If no node serves, the raised error now names every
  node that was tried instead of only the last one. (`server/engines.py`,
  `dev/engines.test.py`.)
- **The per-call statement limit never reached an openGauss connection.** A refresh
  bounds each table with its own slice of the run's budget by lowering the session's
  `statement_timeout` before the read, and that code — like the connect-time settings
  — uses `with connection.cursor() as cursor:`. On openGauss the cursor is this
  module's own `_GaussCursor`, because `py_opengauss` 1.3.x ships a DB-API module that
  does not even parse; that class implemented `execute`/`fetch*`/`close` but not the
  two dunder methods the `with` statement needs. The block therefore raised
  `TypeError: '_GaussCursor' object does not support the context manager protocol`,
  and because every caller swallows failures there on purpose ("an older server that
  refuses a setting still keeps the connect-time limit"), the failure was invisible.
  Measured on the sample openGauss source: after asking for 700 ms,
  `SHOW statement_timeout` still answered `30s` — only the connect-time default was
  ever in force, so one slow table could eat the whole run's budget. The cursor now
  carries `__enter__`/`__exit__`, and the setting applies: the same probe answers
  `700ms`. The existing test passed all along because it handed the engine a fake
  cursor that does implement the protocol; the new one drives the real `_GaussCursor`
  through a `with` block and asserts the statement arrives. (`server/engines.py`,
  `dev/engines.test.py`.)
- **A SQL mistake on an openGauss source no longer reads as a timeout.** The driver
  (`py_opengauss`) appends the whole connection string to every diagnostic it raises,
  and that string carries `?[connect_timeout]=10`. The timeout check was a substring
  match over the exception text, so that option matched the word `timeout`: a syntax
  error, an unknown column, or a missing table came back as
  `the statement ran longer than 30s and was stopped` with the hint to raise
  `DB_MCP_STATEMENT_TIMEOUT_MS`, even though the statement was refused in milliseconds.
  The check now reads what the driver actually says, strongest evidence first: a
  SQLSTATE (openGauss and PostgreSQL report `57014` for a cancelled statement, and any
  other SQLSTATE decides it is a SQL error), then a MySQL error number (`3024`,
  `1317`), then the exception's class name (psycopg3's `ConnectionTimeout` has no
  SQLSTATE at all), and only then the message — with the DSN and any
  `keyword=value` connection option scrubbed off it first, so an echoed connection
  string can never be the reason a statement looks slow. Genuine timeouts on all four
  engines are unchanged: PostgreSQL's `canceling statement due to statement timeout`,
  MySQL's `max_execution_time`, Oracle's `ORA-01013` and `ORA-12170`, and SQLite's
  interrupted-statement all still report `timeout`. (`server/engines.py`,
  `dev/engines.test.py`.)
- **Exporting a graph produced a file the import step refused.** The download held
  the host's whole answer — `{ok, bundle}` — instead of the bundle, so the file had
  no `schemaVersion` and pasting it back failed as *unknown bundle schemaVersion
  None*. The counts beside the button were read off that same envelope and said
  *0 joins, 0 scenes* for a graph that had both. Export now writes the bundle
  itself and counts what it wrote, and a file downloaded while the old shape was
  in place still imports: an answer with a `bundle` key and no `schemaVersion` is
  unwrapped on the way in.
- **Importing the same bundle twice piled up scenes with one name.** A scene is
  named and a datasource keeps one scene per name — `scenes.find` resolves a name
  to the first match, so the second copy was a scene nobody edited while the trace
  page read it. Every arrival used to get a fresh id, so importing a file three
  times left three *订单到收款*. An arrival whose name the graph already holds is
  now skipped and listed under `sceneConflicts`, the same way an edge whose join is
  already there is skipped; the plan counts only the scenes it would actually
  write, so a re-import says "0 scenes" and says which names it left alone.
  Skipping rather than overwriting is what keeps **Undo this import** honest: an
  overwrite would have made undo delete a scene that predates the import.
- **The import answer counted the whole file, not what it wrote.** `applied.scenes`
  reported how many scenes the document held afterwards, so re-importing a known
  bundle said *imported 1 scene* while nothing was added. It is the import's own
  count now.
- **The preview said the same sentence twice, and contradicted itself once.** The
  counts appeared in a notice above the preview card *and* inside it, and "this
  datasource has no cached directory" was printed together with "that directory is
  over a week old" — two statements that cannot both be true.
- **A rejected step now says what you decided, not just how many rows came back.**
  All three reject reasons (`wrong_column`, `needs_condition`, `not_unique`) are
  filed under the one `too_many` verdict, so the toast read *Flagged: too many
  rows* whatever had just been picked — a complaint about the database where the
  reader expected confirmation of their own decision. The verdict line now leads
  with the reason and keeps the row count as evidence: *Flagged: wrong column
  (matched too many rows)*. The saved-edge line on the relation page follows the
  same order, so a row and the toast that produced it no longer disagree.
- **Each entry candidate says why it is a candidate.** `entry_candidates` already
  returns a `reason` per column — *primary key*, *an edge of the relation graph
  points here*, *indexed, and the name looks like a key* — and the trace page
  threw it away, leaving *this value lives in 3 places* with nothing to choose
  between them but a guess. The reason now sits beside the column name, and the
  five reasons the engine produces are translated rather than shown in English
  inside an otherwise Chinese page. A reason added later still comes through
  untranslated instead of disappearing.
- **A DBeaver connection whose JDBC URL holds a bare `%` no longer blanks the whole
  import list.** `parseJdbcUrl` decoded the user, the password, the query values and
  the database name with a bare `decodeURIComponent`, which throws `URIError: URI
  malformed` on a percent sign that is not an escape — and `100%` is an ordinary
  password. The throw escaped `mapDBeaverConnection`, so one such saved connection
  turned `/dbeaver/scan` into a 500 and every other connection disappeared from the
  page with it. All four sites now go through a `decodePart` helper that falls back
  to the raw text when decoding fails, so `100%` stays `100%`, `pa%ss` stays `pa%ss`
  and `100%25` still decodes to `100%`. The page side (`client.js`) already worked
  this way; the two now agree. The other engines were checked at the same time and
  needed nothing: PostgreSQL, MySQL and Oracle hand the password to the driver as a
  keyword argument and never build a credential string (`oracledb.makedsn` carries
  only the address), so `p@ss#w/ord` authenticates unchanged on all three, and SQLite
  read-only mode escapes the file name through `Path.as_uri()`.
- **A GaussDB password with `@ # / %` in it no longer fails to authenticate.** The
  openGauss path built the IRI handed to `py_opengauss` with
  `quote(password, safe="")`, and `py_opengauss.iri.parse` does not percent-decode
  what it reads — `ri.split` re-quotes the password field and `structure` unescapes
  it only once, so the two cancel out. A password `p@ss#w/ord` therefore reached
  the server as `p%40ss%23w%2Ford` and every login was refused. Measured against a
  local GaussDB cluster with a deliberately wrong password, the driver reported
  `AuthenticationSpecificationError: Invalid username/password,login denied.
  (SQLSTATE 28P01)` — which the multi-host `ConnectionError([{host: e}, …])` repr
  then masked into `could not establish connection to server (08001)`, so the
  refusal read as a network problem. Credentials are now passed as keyword
  arguments to `py_opengauss.open(iri, user=…, password=…, connect_timeout=…)`,
  which `clientparameters.normalize` merges over the parsed IRI and never
  re-parses, so the secret arrives byte for byte; the IRI carries only the
  `host:port` list and the database, and nothing is percent-encoded any more —
  the database name included, which the driver likewise keeps verbatim.
- **`sample_rows` obeys the panel's sample setting.** The panel shows two row
  numbers — *rows per sample* (`limits.sampleRows`) and *rows per query*
  (`limits.maxRows`) — but `sample_rows` read `maxRows` for both, so the sample box
  was decorative and a call that named no limit always answered 20 rows whatever it
  said. Each tool now reads its own key: with the settings at 5 and 7 the same
  SQLite table answered 5 rows for `sample_rows` and 7 for `execute_sql`. An explicit
  `limit` is still the caller's own choice up to `DB_MCP_MAX_ROWS_HARD`.
- **A trace over a graph of pending edges stops telling you to go and discover them.**
  `discover_relations` imports edges as `pending`, and a walk with nothing confirmed
  to follow answered `no_edges: run discover_relations …` — a step the caller had
  just finished, while the same response already listed every pending edge. The
  warning now has its own code, `edges_pending`, and names the real next move
  (`feedback_relation` with verdict `ok`); `no_edges` is kept for a graph that really
  holds no edges. The warning counts every pending edge in the graph and says so,
  while the `pending` list still names only the ones touching a table this attempt
  probed — the no-entry path used to warn about pending edges and return `pending: []`
  in the same breath, which read as a contradiction on screen.
- **A draft alias preview that forgets `tables` says so.** `preview_aliases` with
  `aliases` but no `tables` fell through to the table list validator and answered
  *tables must be a list of table names*, which reads as if a broken list had been
  sent rather than the argument left out; it now answers *a draft with aliases also
  needs tables*.
- **The graph is safe across every MCP process, not just one interpreter.** A thread
  lock only protects writers inside one process, and one runtime directory is served
  by as many processes as there are clients plus the Host's own: the Host's stdio MCP
  child, a stdio child per outside client (Claude Desktop, Claude Code, Codex, an
  editor — each spawns its own), and the `--http` MCP server if it is running. Every
  one of them reads, edits and rewrites the same `relations/<id>.json`, so whichever
  wrote second published a document that never contained the others' edges. Measured
  on a live install, 240 concurrent `propose_relation` calls split evenly across the
  two processes that happened to be running left 193 edges on disk with no error
  anywhere — 47 were silently overwritten. `document_lock` now takes a real file
  lock (`msvcrt.locking` on Windows, `flock` elsewhere) around the thread lock, in
  the same order for every caller, so the read-modify-write is safe across any
  number of processes: three independent transports writing at once (two `--http`
  servers and one stdio child, 40 proposals each) now keep all 120 edges. A lock
  file that cannot
  be created degrades to unlocked instead of failing the call: the atomic replace in
  `write_document` still keeps a torn document off disk. The pair is reentrant, so
  `write_document` can take the lock a caller already holds.
- **Confirming a shared graph no longer deletes an edge the panel just added.**
  `apply_import` computed a whole new pair of documents from the preview and swapped
  them in while holding only `*.bundle.lock`, while `propose`, `feedback` and
  `save_scene` hold the document locks and do their own load-edit-save. Two different
  locks over one file means neither sees the other: an edge proposed between preview
  and confirm was replaced by the plan's snapshot without a word. Sixty rounds out of
  sixty lost the proposal. The import now takes both document locks, in one fixed
  order (graph, then scenes) that no other caller takes, and refuses with
  `stale_preview` when the graph's revision fingerprint no longer matches the one the
  preview reported — the caller previews again and sees the join it was about to drop.
  Undo carries its own revision for the same reason, so withdrawing an import cannot
  bury a rejection made while the panel was asking.
- **Concurrent settings and conversation-limit saves all land.** The registry was not
  the only file written that way: `settings.json` and `sessions.json` are each read,
  patched and written whole by every route that touches them. Eight `POST /settings`
  released together used to answer eight `200`s and leave a file where seven of the
  eight fields had quietly reverted — and on Windows two of them also answered
  `500 EPERM … rename`, because the temporary name collided inside one millisecond.
  Eight concurrent `POST /scopes` kept one session. Both files now go through the same
  queue the registry uses, so a read-modify-write is one step; the same bursts now
  keep all eight fields and all eight sessions. Sealing a plaintext secrets file left
  by an older build takes the queue too, so it cannot drop a password a save added
  while it was reading.
- **Two saves at once no longer lose one of them.** Every registry route reads
  `datasources.json`, changes its own row and writes the whole file back. Node runs one
  statement at a time but `await` yields, so eight `POST /datasources/save` requests
  released together all read the same list and the last write dropped the other seven:
  eight `200`s left a file holding one source. The temporary name was
  `pid + Date.now()` as well, which collides inside one millisecond, so half the
  requests answered `500 ENOENT … rename`. The writes now go through a queue that
  makes each read-modify-write one step, and the temporary name carries a counter.
  The same eight requests now answer eight `200`s and all eight sources are in the
  file. A probe stays outside the queue — it can spend ten seconds per source, and
  holding the queue for it would make every save wait; its result is merged into the
  registry when the queue is free, so it cannot write a stale list back either.
- **The audit log no longer loses lines when calls overlap.** Handing the tools to
  worker threads made it possible for several calls to reach `audit.record` at the same
  moment, and appending with `open("a")` is not atomic on Windows: each handle seeks to
  the end and then writes, the positions collide, and the later write lands on top of
  the earlier one. Twelve threads writing 1800 lines kept 1711; six processes writing
  1200 kept 1001. Nothing raised and every write reported its full length, so no caller
  could have noticed — a silently short audit log is the one failure a log cannot
  report about itself. The append is now a single `WriteFile` on a handle opened with
  `FILE_APPEND_DATA` (POSIX keeps one `write` on an `O_APPEND` descriptor), which the
  system serialises; the same experiments then kept 1800/1800 and 1200/1200. Rotation
  takes a process lock and tolerates losing the race.
- **Pressing confirm on the overwrite question now actually saves.** The question's
  answer was stored in component state, which is applied on the next render — so the
  save it triggered read the previous value, sent no `overwrite` flag, and came back
  `409` on the very page that had just asked the user to approve the replacement.
  The approval now travels to the save as an argument, through the writable and DDL
  questions that sit between them.
- **Two refusals that share `existingId` no longer share a sentence.** The duplicate
  complaint says "this connection and user are already in use, open that row"; the
  overwrite conflict says "that id belongs to a source pointing somewhere else". The
  panel showed the first one for both, which told the user to do the opposite of what
  the refusal meant. It now branches on `code`, and `would_overwrite` has copy of its
  own in both languages.
- **A source filled in under "more settings" can be saved.** The save demanded a
  connection string even when the structured fields already said where to connect, so
  a source built field by field could be tested but never kept — and the complaint
  named the SQLite path, which was already filled in. The paste box is now required
  only when it is the one thing that could have supplied the address, the same rule
  the Test button already used.
- **A save can no longer take over another source by id.** Saving under an id that
  already exists and points at a different connection replaced that row wholesale —
  another type, another host, another password — behind an ordinary-looking `200`.
  It now answers `409 would_overwrite` with `existingId` unless the body says
  `overwrite: true`; a rename, a new password or a flipped flag keeps the target and
  needs no flag. The panel's "new source" page sends the flag after its overwrite
  question, and an edit sends it because the user picked that row on purpose.
- **`GET /relations` and `GET /scenes` answer `400` when they name no source.** They
  used to reach the Python tool, which refuses the call as a *tool error*, and the
  Host turned that into `200 { ok: false }` — so a request that was simply
  incomplete looked like a request that had an answer. `datasource` is now checked
  in the Host, the same way `/schema` does it.
- **A graph write with an empty id is refused before it reaches the tool.**
  `/relations/feedback`, `/relations/condition` and `/relations/delete` answered
  `200 unknown edge: ` (an empty id), and `/scenes/delete` the same for a scene;
  each now answers `400` naming the field it needs.
- **A settings value the field cannot hold is refused, not bent.** A switch sent as
  `"yes"` was read as `false` and turned the plugin's global write ban on; an
  out-of-range row limit was silently reset to its default; a section sent as a
  string was read as an empty object and wiped the four thresholds inside it. All of
  them now answer `400 bad_setting` with the field names, and the stored value is
  left alone. A partial patch still keeps the fields it does not mention, and a
  hand-edited file with an unusable value is still read back with defaults (there is
  no request to answer).
- **The Share page's preview and import no longer report zero.** The Python side
  answers `/bundle/preview` with `{ ok, plan }` and `/bundle/import` with
  `{ ok, applied, importId }`; the panel read every field off the envelope, so a
  package carrying one join and one scene previewed as *"0 joins, 0 scenes"* and
  then imported as *"imported 0"* — while the import really did write them. The
  unwrap now happens in one place and both routes use it, and a flat answer is still
  accepted so an older or newer host keeps rendering.
- **Undo says how much it actually removed.** `undo_import` reported the remaining
  totals as if they were the deletions and `bundle_cli` passed that through with
  `ok: true`, so an `importId` that matched nothing answered with a success and
  rewrote both documents on the way. It now reports `removedEdges` /
  `removedScenes` and refuses an id that matches nothing.
- **`dryRun` writes nothing, including for clients that use the HTTP endpoint.**
  The early return lived only in the stdio branch; the HTTP branch written for
  cursor, VS Code, JetBrains and Claude Code ignored the flag and wrote the file
  anyway. `client-config --print` is a true preview again.
- **Deleting a data source deletes its files too.** The relation graph, the scenes
  and the cached catalog are stored per source id and were left behind, so a new
  source registered under the same id inherited a graph whose tables may not exist
  in its database. Deleting now removes `relations/<id>.json`, `scenes/<id>.json`
  and every `catalog/<id>*.json`, and the response lists what went under
  `forgotten`. A removal that fails is reported rather than thrown: the deletion
  itself has already happened.
- **A boolean setting sent as something else is refused, not read as off.**
  `allowWrite: "yes"` used to be written as `false` with `ok: true` — a typo silently
  turned the global write switch off. The stored value is now kept and the request
  answers `400 bad_setting`.
- **The restart window answers `503`, not `500`.** Between stopping the old Python
  child and the new one becoming ready, a tool call came back `500` with
  `db-mcp (…python.exe) stopped`, which reads like a broken data source. That window
  is `503` with `code: "restarting"`; a failure that waiting cannot fix is still
  `500`. `/mcp/restart` colliding with someone else's restart is a `503` too.
- **`reorder` refuses an id no source carries.** It filtered the list and answered
  `ok: true`, so a stale id from another tab produced *"already ordered"* while
  nothing moved. It is now `400 unknown datasources: …`, the same as `bulk`.
- **An empty trace value is refused before the connection is opened.** `/trace` used
  to try to connect first, so the panel waited out a ten-second connect to be told
  the box was empty.
- **An edge with no resolved target no longer renders as `[object Object]`.**
  `wouldReach` is a `{ table, column }` object and was interpolated into a template
  string; it now renders as `table.column`, `—` for a missing side, and nothing at
  all when there is no target.
- **The Relations search box no longer blanks the tab on the first keystroke.** The
  handler wrapped a curried setter and handed it the event object instead of the
  text, which threw on the first character typed — and because the same wrapper also
  wrote the bad value to `localStorage`, the tab kept failing after a refresh.
- **A failed connection only mentions the timeout setting when it timed out.** A
  refused port or a reset socket came back advising `raise catalog.connectTimeoutMs`,
  advice that cannot fix either. A real timeout still names the limit; anything else
  says the connection was refused or the handshake failed, and asks for host, port,
  database and credentials.
- **The panel's wording, counts and empty states match what is on screen.** The
  DBeaver import page labels *select all (2)* while the button says *import selected
  (4)* — one counts what the filter shows, the other counts every tick; they are now
  two labels and the second one says how many are outside the filter. A failed
  catalog read is no longer also described as *"this data source listed no tables"*.
  A SQLite form missing its file asks for the path instead of credentials. An
  unsupported connection-string scheme is named (`scheme` / `jdbc`) instead of being
  called a bad format. Mining that found nothing no longer says *imported*. A
  proposal that already existed says so. A pending green notice is cleared when the
  page changes. Scanning with no root says a directory is needed. And `trace_by_key`
  no longer advises *"name the entry table"* to a call that already did.
- **Saving over an existing source id asks first.** The New data source form used to
  replace a source with the same id without a word; the id now has to be typed into
  the confirmation, like the panel's other destructive actions.
- **A slow query no longer stalls the whole MCP server.** FastMCP calls a synchronous
  tool directly on the event loop, so one 10-second connection attempt made every other
  tool — including `list_datasources`, which answers in microseconds — wait for it.
  `server/main.py` now hands all 21 tools to a worker thread at startup
  (`anyio.to_thread.run_sync`), leaving each tool's parameter schema untouched. Measured
  on the live host: `list_tables` on an unreachable source took 10.5 s while
  `list_datasources` returned in 6 ms, down from 10 232 ms. Because the tools can now
  run at the same time, the relation graph, the scene list and the catalog cache are
  written through `store.write_document` (a unique temporary file plus `os.replace`)
  under a per-file lock, and their read-modify-write mutators take the same lock —
  without it, 8 threads proposing 320 edges kept only 40.
- **Failures are translated by code, not copied in English.** The panel used to print
  whatever the Host sent, so a Chinese page showed `PostgreSQL connection failed: …` and
  a bare `[object Object]` when an error envelope was interpolated as a string. The Host
  now carries `code` on a probe result (and the probe codes it never had —
  `probe.file_missing`, `probe.no_driver`, `probe.broken_secret`, `probe.unreachable`),
  the panel has a `code.*` line for every code it knows, and the English sentence stays
  in parentheses so a pasted report still has the driver's own words. An unknown code
  falls back to that sentence rather than to its own name.
- **A test server no longer lands on a port `fetch` refuses.** `npm test` failed
  occasionally at `dev/shims.test.mjs` with `TypeError: fetch failed` / `cause: bad
  port`, naming no code and replicating on nothing. The cause was structural:
  `server.listen(0, '127.0.0.1', …)` asks the OS for a port, Windows answers out of
  its dynamic range (1024–15000 by default), and Node's `fetch` implements the
  WHATWG URL spec, which refuses a fixed list *before* opening a socket. Seventeen
  of those numbers sit inside that range — 1719, 1720, 1723, 2049, 3659, 5060, 5061,
  6000, 6566, 6665–6669, 6679, 6697 and 10080 — so roughly one run in a thousand
  died on a message that pointed at nothing. `dev/port.mjs` now owns the list and a
  `listenForFetch(server)` that drops a refused port and asks for another; the five
  suites that bind a port and then fetch it go through it. `dev/infra.test.mjs`
  re-measures the list against the running Node in both directions, because a
  constant is only as good as the evidence behind it and this one has already
  drifted twice: the spec text lists 991–993 and Node accepts all three, while 989,
  990, 993 and 995 really are refused; and 135, 4045 and 4190 cannot be bound on
  Windows but are refused everywhere, so a list built by binding them would be
  right on one machine and wrong on the next. Suites that talk over `node:http`
  are untouched —
  that client has no such list. (`dev/port.mjs`, `dev/port.test.mjs`,
  `dev/infra.test.mjs`, `dev/shims.test.mjs`, `dev/selftest.mjs`, `dev/p5.test.mjs`,
  `dev/password-target.test.mjs`, `dev/target-change-permissions.test.mjs`.)

## [3.0.0] - 2026-12-01

*(Never published to npm: the registry went from 2.0.1 straight to 3.1.0. The tag was
placed on this commit afterwards, once 3.1.0 had shipped, so the section keeps the
2026-12-01 date it was written with.)*

### Breaking
- **Ten command-line commands are gone, and no flag can bring them back.** If a script,
  a Makefile or a shell history still calls `add`, `list`, `edit`, `remove`, `test`,
  `import`, `allow-write`, `read-only`, `allow-ddl` or `audit`, this version answers
  `dsh-db-mcp: unknown command: <word>`, prints the command list and exits 2. Nothing is
  written, no runtime directory is created, and the rest of the line is never echoed back
  — an old line may carry a password. The word is read before argument parsing, so
  `add --kind postgres …` is answered about `add` rather than about `--kind`. The
  replacement for each one:

  | 2.0.1 | now |
  | --- | --- |
  | `dsh-db-mcp add --kind … --host … --password-stdin` | **New data source** tab, password typed in the form |
  | `dsh-db-mcp import dbeaver` | **Import from DBeaver** tab |
  | `dsh-db-mcp list` | **Data source list** tab |
  | `dsh-db-mcp list --json` | `GET /plugins/db-mcp/api/datasources`, or read `datasources.json` |
  | `dsh-db-mcp test <id>` | **Test** on the row |
  | `dsh-db-mcp edit <id>` | **Edit** on the row |
  | `dsh-db-mcp remove <id>` | **Delete** on the row |
  | `dsh-db-mcp allow-write on\|off` | **Global write** switch, confirmed with `allow-write` |
  | `dsh-db-mcp read-only <id> on\|off` | the row's read-only switch, confirmed with the source id |
  | `dsh-db-mcp allow-ddl <id> on\|off` | the row's DDL switch, confirmed with the source id |
  | `dsh-db-mcp audit` | **Audit log** tab, or `logs/audit.jsonl` |

  `GET /plugins/db-mcp/api/datasources` is the page's own route: it wants the session
  token the running `ui` handed to the browser, so it is not a drop-in replacement for a
  script that used `list --json`. A script that needs the list without the page should
  read `datasources.json` from the runtime directory, whose shape this version did not
  change. Nothing names the page in that message: an unknown word is answered the way any
  other unknown word is, and `help` right below it lists the five commands that exist.
- **A flag belongs to one command.** `--port` meant the database port for `add`/`test`
  in 2.0.1 and the page port for `ui`, so `client-config cursor --port 5432` exited 0 and
  did nothing at all. `--port` and `--dbeaver` now belong to `ui`, `--client`, `--http` and
  `--print` to `client-config`, and any other command rejects them by name: `--port is not
  a client-config flag: it belongs to "ui"`, exit 2. `--runtime` and `--help` work
  everywhere. (`src/cli.js`, `dev/cli.test.mjs`.)
- **There is no default data source any more.** A tool call that names no `datasource`
  used to land on whichever source was flagged `isDefault`, and failing that on the first
  one in the registry — silently, so a question about one database could be answered from
  another. Now the source is resolved only by id or name. With exactly one source
  configured it may still be omitted; with two or more the call is refused with
  `this call did not name a datasource, and 2 are configured` and a hint that lists them,
  so the agent asks which one to use instead of guessing. An `isDefault` flag left in a
  registry written by an older version is ignored rather than honoured: honouring it
  would quietly bring the old behaviour back after an upgrade. The flag is no longer
  written, no longer reported by `list_datasources`, and the page no longer falls back to
  it when it picks a source for the graph, trace and scenes tabs. Two things follow:
  `mine_relations` never attributes an anonymous statement from the audit log any more
  (it can no longer tell which source that statement was for), and an old audit line that
  named no source still renders as *default* in the log, because that is what it was at
  the time. If you rely on omitting `datasource` and have several sources, name one in
  the tool call — or drop down to a single source.
  (`server/store.py`, `server/main.py`, `server/mining.py`, `src/host.js`, `src/tools.js`,
  `client.parts/app.js`, `dev/store.test.py`.)

### Fixed
- **The structure tree shows every schema, and says when the list was cut.** Three
  things hid schemas, all of them invisible to a caller that only reads `tables`.
  MySQL was asked for `table_schema = coalesce(<schema>, database())`, so a server
  holding `shop` and `reporting` looked like it only had `shop`; Oracle fell back to
  the account it logged in as, so every other owner looked absent. Both now list what
  the account may read, and a schema named on the source still narrows the answer.
  On every engine the reply holds at most 500 tables, but `schemas` was computed after
  the cut, so a schema whose tables all fell past it disappeared from the reply
  entirely and the tree agreed with the cut. The schema list is now taken from the
  whole catalogue, and the tree keeps a header for every schema the reply names: a
  schema with no listed table shows its header with the reason, is findable by name
  in the filter, and the rail counts the tables shown against the total reported.
  (`server/engines.py`, `src/host.js`, `client.parts/app.js`, `client.parts/dict.js`,
  `dev/engines.test.py`, `dev/render.test.mjs`, `docs/guide.md`, `docs/guide.zh.md`.)

- **A configuration file that will not read is now said out loud on the page.**
  Only a problem belonging to one source reached the banner, so an unparsable
  `datasources.json`, an unparsable `settings.json` or an unparsable `secrets.json`
  left the page looking healthy — or, worse, looking empty with every source gone and
  no explanation. The three files are reported first, above the per-source rows, under
  the name of the file rather than a source button that had nothing to open. A
  `datasources.json` that parses but is not the shape this version writes is reported
  too, instead of being read as "no sources".
  (`src/host.js`, `client.parts/app.js`, `client.parts/dict.js`,
  `client.parts/style.js`, `dev/ui-server.test.mjs`, `dev/render.test.mjs`.)

- **The DDL switch is hidden on a read-only source in the edit form too.** It was
  already hidden on a source row, but the edit form's *More settings* showed it beside
  the read-only box even for a source that could not take DDL. The form now applies the
  same rule as the row: until the source is writable there is no DDL switch to toggle.
  (`client.parts/app.js`, `dev/render.test.mjs`.)

- **The Trace tab has one scope control, not two.** The scene dropdown and the
  **自由追踪 / 按场景运行** buttons named the same thing twice; picking a scene while
  the free button was lit silently narrowed the walk, and pressing "by scene" with no
  scene chosen did nothing. The buttons are gone: *Whole graph* in the dropdown is a
  free walk, a scene is that scene's tables. A scene that declares stages reads by
  stage by default and offers a small **By stage / As graph** switch for the same walk;
  scenes without stages and the whole graph have only the graph reading.
  (`client.parts/app.js`, `client.parts/dict.js`, `client.parts/style.js`,
  `docs/guide.md`, `docs/reference.md`.)

- **A writable source stayed writable after being pointed at another connection.** The
  stored password already went when a save moved a source to another engine, host,
  port, database or user, but `readOnly` and `allowDdl` travelled with it — so an edit
  that repointed a writable, DDL-enabled source at a database nobody had checked made
  the next query refuse only for the missing password, and typing it in again was the
  whole ceremony. Both flags are decisions about one connection, so `saveDatasource`
  now forces `readOnly: true` and `allowDdl: false` itself whenever
  `credentialTarget` differs, whatever the request carried, and answers with
  `permissions: { reset: true, readOnly: true, allowDdl: false, droppedWrite,
  droppedDdl }`. The panel and the standalone page print what was withdrawn, and the
  edit form shows both switches as withdrawn the moment the target changes, saying
  they can be turned on again after saving. A rename and a new password for the same
  connection are not a move and leave the flags alone; the username does count, since
  another account is another login. (`src/host.js`, `client.parts/app.js`,
  `client.parts/dict.js`,
  `docs/safety.md`, `docs/safety.zh.md`, `docs/reference.md`, `docs/cli.md`,
  `docs/cli.zh.md`, `dev/target-change-permissions.test.mjs`.)

- **The page could write a client entry the launcher could not honour.** Pressing
  **Connect** wrote the client file but not `install.json`, which is what the launcher
  reads to find the package — so from a source checkout the entry failed with `cannot
  find dsh-db-mcp`, and it happened to work only where a global install could be
  rediscovered. The page also accepted an npx cache copy, whose path is keyed by a hash
  and gets collected. `installMode`, `isNpxCache`, `globalModuleDirs`, `samePath` and
  `writeInstallPointer` now live in `src/host.js` and `src/cli.js` imports them, so
  `client-config` and the page are one implementation; the server forces the launcher in
  standalone mode (the page no longer has to ask for it) and refuses an npx cache copy
  with `400` and `code: "npx_cache"`. `dev/ui-server.test.mjs` drives the page and then
  RUNS the launcher it wrote, so the entry is proved startable, not merely present.

- **A bare stdio entry could carry the Python probe's result record as its command.**
  `detectPython` answers with `{ok, command, version, attempts}` — the panel shows why
  each candidate failed — and that record was used where a command string belongs, so a
  client config written without the launcher said `"[object Object]"` and could not
  start. The record is unwrapped to its `command` and the entry still falls back to
  `"python"`.

- **The standalone page could rewrite the settings DSH depends on.** It shares one
  runtime directory with any DSH that uses it, and `POST /settings` accepted every field:
  the page could switch tools off and move the HTTP port, so a DSH install sharing the
  directory would start behaving differently because someone clicked in a page that runs
  without DSH. Those three fields — `disabledTools`, `httpEnabled`, `httpPort` — are now
  refused with `400` and `code: "dsh_only"` before anything is written, so the file is
  byte-for-byte unchanged; the fields the page does own (`allowWrite`, `auditLog`,
  `limits`, `textPolicy`, `cost`, `catalog`) still write.

- **The bulk "Writable" button handed over a whole selection without a word.** Every other
  widening in the standalone page asks for the confirmation word first — the global switch,
  a single row's read-only flag, the DDL switch, both form switches — but the bulk button
  posted `{action:'readOnly', readOnly:false}` on the click. The doors that grant power are
  now listed as data in the page (`POWER_DOORS`), `askDanger` refuses to raise a prompt for
  a kind that is not on that list, and `dev/render.test.mjs` enumerates the list, checks the
  prompt and the button, and fails if a widening ever bypasses the word. Narrowing still
  runs on the click, and a DBeaver import still needs no word because every imported source
  arrives read-only. (`client.parts/app.js`, `docs/cli.md`, `docs/cli.zh.md`.)

- **The Python suites refuse to run against a runtime directory someone uses.** Each suite
  makes its own temporary directory, but `bundle_cli.test.py` reads the ambient
  `DB_MCP_RUNTIME` to find the virtual environment, so `DB_MCP_RUNTIME=~/.dsh/db-mcp npm test`
  ran the whole Python half against the live registry — it happened once, during an
  allow-write verification. `dev/runtimedir.py` now accepts only a directory under the system
  temporary directory or one inside the checkout (`.ci-runtime`, which the workflows set) and
  exits 2 before any test runs otherwise, naming the three ways out and saying when the
  directory is the plugin's own. Every `dev/*.test.py` calls it at import time, and
  `dev/runtimedir.test.py` fails if a new suite forgets.

- **A bundle can be chosen as a file, not only pasted.** The export half has always written
  a `.json` file, but the import half offered nothing but a textarea, so getting a colleague's
  bundle in meant opening it in an editor and copying the whole thing. The **Share** tab now
  has **Choose a file…** beside the box: the file is read into the same state the textarea
  feeds, so preview, confirm and undo run exactly as before, and nothing is written until the
  second click. Typing in the box drops the file label, because the text is then no longer
  what was chosen. A file the browser cannot read says which one and leaves the error on
  screen instead of silently clearing it. (`client.parts/app.js`, `dev/render.test.mjs`.)

### Added
- **`dsh-db-mcp ui` opens the panel itself, with no DSH installed.** The command line
  could configure a source and wire a client, but the page that makes a source usable —
  the importer, the schema view, the audit tail, the connect diagnostics — only existed
  inside the DSH plugin. `ui` serves that same page from the package, on a loopback port
  chosen at random unless `--port` names one, for exactly the machine this whole
  no-DSH effort is about. It opens the browser, prints the address it opened, and stays
  in the foreground until Ctrl+C, the window closes, or thirty minutes pass without a
  request; the Python child goes with it on all three, and a `SIGKILL` on `node` leaves
  nothing behind because the server exits when its stdin closes. One record per runtime
  directory (`ui.json`) refuses a second `ui`, while a record left by a dead process
  does not block the next start. It installs nothing on first run: the **Runtime** tab
  carries the same `setup` button the plugin has.

- **The page authenticates with a one-time link, not a bare localhost port.** The
  printed URL carries a token in the fragment, which a browser never sends to a server,
  so it cannot reach an access log or a `Referer`; the page trades it over
  `POST /ui/session`, wipes the fragment from the address bar before it even answers,
  and then sends a session token in an `x-db-mcp-token` header on every request —
  cookie isolation on localhost is per host and not per port, so a cookie would have
  been shared with every other local page. The trade is good once. Everything the
  server answers is checked against that token, GETs and HEADs included, and the `Host`
  header must be exactly `127.0.0.1:<port>`: unlike the plugin's own check, a missing
  `Origin` is not accepted in this mode, because a preflight-less form post from another
  site carries one. Responses carry a policy with no `unsafe-eval`, no inline script and
  no framing, and the two vendored React files are checked to contain no `eval`/`new
  Function`, so that policy costs nothing. The token is kept in `localStorage` rather
  than a cookie for a related reason: `localStorage` is scoped to scheme, host **and
  port**, so it is unreadable from another local page, and the page never sends it
  anywhere but its own origin.

- **Without DSH, the parts of the page that only make sense with agents are gone from
  the page and refused by the server.** The tool switches trim what a DSH agent sees,
  the session scope keys off a DSH conversation id, and the shared HTTP endpoint exists
  because the plugin's own child hosts it. Standalone, `GET /health` reports
  `standalone: true`, the page hides those controls, and the routes behind them answer
  `404` with `code: "dsh_only"` (an http client entry gets `400`) — so hiding a button
  is a courtesy and not the guard. What stays is what a machine without DSH still needs:
  the row limit, the long-text policy and the cost budget, and the launcher-based stdio
  entry the **Connect** tab writes, which is now the only transport it offers.

- **The three widening actions ask for a word in the page.** Turning global writes on,
  clearing a source's read-only flag and allowing DDL each
  open a field that must be typed exactly (`allow-write`, or the source id) before the
  confirm button enables; Escape cancels and the container is a labelled group, not a
  dialog. The prompt also covers the create form: saving a new source with the read-only box
  cleared is a widening and asks first. This raises the bar for the ordinary accident
  and is not a boundary against another program run by the same user, which the text in
  the prompt says. DSH's panel keeps its one-click switches — the guard belongs to the
  page that has no plugin behind it. (`DangerConfirm` in `client.parts/app.js`;
  `ui-server.test.mjs` drives the shell's token exchange and `render.test.mjs` the
  prompt's behaviour.)

- **A standalone page and a DSH plugin can never disagree about which child is theirs.**
  `bridge` gained a `publish` option: the plugin has a `tools` service to register into,
  the standalone page has neither a ctx nor an agent, and before this the bridge threw
  `no_tools_service` in that case. Standalone now asks for `publish: false` instead of
  handing the bridge a fake registry, and the panel still gets the full catalog, because
  that is read from the catalog rather than the registry. Passing no ctx also means the
  plugin's HTTP mount never arms, which is what the test asserts by counting the
  listening sockets of the `ui` process itself. `health()` awaits the first child in
  standalone mode where DSH draws an idle answer and comes back, so the page's first
  paint reports a real count instead of zero tools.

### Removed
- **The command line is `setup`, `ui`, `mcp`, `client-config` and `help` — nothing else.**
  `add`, `list`, `edit`, `remove`, `test`, `import dbeaver`, `allow-write`, `read-only`,
  `allow-ddl` and `audit` are gone, along with the `collectDatasource` and
  `importSelection` helpers behind them. Data sources are added, imported, tested, edited,
  deleted and given permissions **in the page `ui` opens**, which reaches the same
  `saveDatasource`, `testDatasource`, `bulkDatasources`, `deleteDatasource` and
  `readSettings` code through the web routes it always used. Keeping a second front end
  meant the permission rules existed twice — and they had already drifted once, when
  `edit` reset `readOnly`/`allowDdl` on a target change three releases before the panel
  learned to. Every retired word is now simply an unknown command: exit 2, the name, and
  the help text with the five commands that remain.
  The `host.cli` facade shrank to the six entries the remaining commands and the page
  need; `matchesConfirmWord` went with the commands, because the typed word is now only
  asked for in the page, where `POWER_DOORS` already lists every widening. `dev/cli.test.mjs`
  keeps the argument parsing, the surplus-word rule, the unknown-command answers, the
  whole launcher lab, the MCP handoff, the `client-config` writers and the `install.json`
  assertions; the data-source cases moved to `dev/target-change-permissions.test.mjs` and
  `dev/ui-server.test.mjs`, which drive the same rules through `/datasources/save`.
  (`src/cli.js`, `src/host.js`, `dev/cli.test.mjs`.)

### Changed
- **`cli.md` explains a page, not a command set.** Both language versions now open with
  the five commands and spend the rest of the page on what the page does: adding and
  importing a source, the Test button and the retry window, the three gates and the typed
  words, and the audit log reached through the **Audit log** tab or the JSON-lines file
  itself. The README quickstart has the same shape — `setup`, `ui`, then `client-config` —
  because a quickstart that adds a source with a command would teach a command that no
  longer exists. (`docs/cli.md`, `docs/cli.zh.md`, `README.md`, `README.zh.md`.)

## [2.0.1] - 2026-11-30

### Fixed
- **`edit` no longer carries write and DDL permissions onto a different connection.**
  Pointing a source at another host, port, database or file used to keep
  `readOnly: false` and `allowDdl: true` from the old target, so the new database
  inherited permissions that were only granted for the previous one. `edit` now
  resets both to the safe defaults (`readOnly=true`, `allowDdl=false`), prints the
  reset on stdout, and names the way back on the new connection: `allow-write on`
  **and** `read-only <id> off`, both needed because the global switch alone leaves a
  read-only source refusing every write. DDL is listed separately, as an optional
  extra for schema changes. Renaming a source or changing only its credentials is
  not a target change and keeps its current permissions.
- **`add` refuses an id that already exists.** It used to overwrite the existing
  row silently when the same id was passed twice. It now exits with code 2 and
  points at `dsh-db-mcp edit <id>`; nothing is written.
- **Unknown flags and `--password` are refused, without echoing the value.**
  The parser accepted any `--something`, so a typo silently became `true` and a
  mistyped `--password SECRET` was swallowed instead of being rejected — the user
  could believe a password had been supplied when it had not. Unknown options now
  exit with code 2 and the error names only the flag, never the value that
  followed it. Passwords still come only from a hidden prompt or
  `--password-stdin`.
- **A surplus word where the command takes none is a usage error.** `list`, `audit`,
  `help` and the other no-argument subcommands used to ignore whatever followed them,
  and `edit`, `test`, `remove`, `allow-write`, `read-only`, `allow-ddl` and
  `import dbeaver` read their first word and dropped the rest — so `list extra-junk`
  exited 0 and `test a b` complained only about `a`, and a mistyped command looked
  like it had worked. Every subcommand now knows how many positional words it reads;
  one too many exits with code 2 before anything is opened, creates or deletes
  nothing, and the message says how many words the command takes — never the value
  that was given, because a word in the wrong place may be a password.
- **The `allow-ddl` confirmation no longer says DDL skips the global write switch.**
  `server/engines.py` checks `allow_write()` before `readOnly`, so the old hint
  ("DDL does not need the global write switch") led people to enable DDL and then
  be refused. The prompt now says the global switch must be on and the source must
  not be read-only.
- **`client-config --print` no longer writes anything.** It printed the entry it would
  install and, in the same breath, created `dsh-db-mcp-launcher.mjs` in the runtime
  directory and a `secret.key` beside it — so asking to look at a configuration for a
  runtime that did not exist yet left files behind in it. The preview now writes no client
  file, no launcher, no key, and does not create the directory.
- **A stalled connect left behind by a process we may not inspect is no longer dropped.**
  The diagnostics file records the pid of the process that started each connect attempt,
  and an entry is retired when that pid is gone. On Windows the code read the failure
  reason with `kernel32.GetLastError()`, which is itself a ctypes call and can overwrite
  the value it is meant to report — so a real access-denied could be misread as "no such
  process" and a live attempt's record discarded. The probe now loads `kernel32` with
  `use_last_error=True`, reads the code through `ctypes.get_last_error()`, and declares
  `OpenProcess` to return `c_void_p` so a 64-bit handle cannot be truncated. POSIX was
  already correct (`PermissionError` counts as alive, only `ProcessLookupError` as gone).
  `dev/store.test.py` gained three tests that drive the real WinDLL on Windows — a process
  the account may not open, a pid nobody has, and the test process itself.
- **Only a person at the panel can skip the retry pause.** `test_connection` carries a
  `manual` flag that clears a source's connect cooldown before trying, and the flag
  travelled on the wire — so an agent, or any client talking to the HTTP endpoint or
  spawning the server itself, could send it and skip a pause it was supposed to obey. The
  server now honours it only in the stdio child the Host started (a host-only environment
  marker plus the stdio transport), and the Host strips it from the agent's path and
  removes it from the published schema. The panel is unaffected: `dev/manual-probe.test.mjs`
  drives all four entry points against a real server and a socket that never answers.
  That suite runs in both `npm test` and the CI job.

### Changed
- **A stored password no longer follows a source that has been pointed somewhere else.**
  Editing a source's engine, host, port, database or user used to leave the saved password
  in place, so the next test or query sent the old host's password to the new one; and
  `/datasources/test` with an `id` always used the stored secret, which meant an Edit form
  that had been repointed still logged in with the old password and a freshly typed one was
  ignored outright. Now a target change deletes the stored password on save (the answer
  carries `secret: { cleared, moved, needsPassword }` and the panel says so), a password
  typed in the same save is the one stored, and a test uses a typed password in preference
  to the stored one. Renaming a source or flipping `readOnly`/`allowDdl` is not a target
  change and keeps the secret. **This changes the DSH panel too, on purpose**: its password
  hint now appears only while the target is unchanged, and a moved target asks for the
  password again instead of quietly reusing it.

### What 2.0.0 users should check
- **A password may have been sent to a new target in 2.0.0.** Changing a source's
  engine, host, port, database or user with `edit` left the saved password in place,
  so the next test or statement presented the old database's password to the new one —
  and a password typed into a repointed form was ignored in favour of the stored one.
  Treat any credential on a repointed source as disclosed: rotate it at the database
  server, then enter the new one with `dsh-db-mcp edit <id>` (hidden prompt or
  `--password-stdin`). Sources whose target never moved are unaffected.
- **A source you repointed in 2.0.0 may still have writes and DDL enabled for the
  new target.** Open `dsh-db-mcp list --json` (or the panel) for every source whose
  host, port, database, file or user was changed with `edit`, and confirm its
  `readOnly` and `allowDdl` are what you intend. If not, turn them off and re-enable
  them only after checking the new target.
- **If you typed `--password` as an argument in 2.0.0**, no password was actually
  read; a source may have been saved without one. Run `test <id>` and, if it asks
  for credentials, supply them through a hidden prompt or `--password-stdin`.
- **A duplicated `add --id` in 2.0.0 may have overwritten an existing source.**
  Compare `dsh-db-mcp list --json` with your records; recreate anything that was
  replaced.
- **If you enabled DDL following the old hint, check the global switch.**
  `dsh-db-mcp allow-write on` is still required before DDL will run, alongside a
  writable source.
- **If you relied on `DB_MCP_ALLOW_WRITE=1` overriding `settings.json`**, that
  changed in 2.0.0: put the choice in `settings.json`, where it is now the sole
  authority. A stale client entry written before 2.0.0 also needs re-running
  `client-config` to pick up `DB_MCP_AUDIT=1` for outside stdio audit lines.

## [2.0.0] - 2026-11-30

### Fixed
- **A manual `publish.yml` run can no longer publish to npm.** The workflow is also
  `workflow_dispatch`-able, and that run shares every step with the tag push — including
  `npm publish` and the release check — so pressing "Run workflow" cut a real release. The
  two registry-touching steps now carry `if: github.event_name == 'push' && github.ref_type ==
  'tag'`; a manual run rehearses through `npm pack --dry-run` and stops. The ancestry check
  deliberately keeps no `if` and still runs on every trigger. The tag/version check also has
  no step-level condition: inside its script it compares only when `GITHUB_REF_TYPE` is `tag`
  and otherwise prints the skip reason, so a manual run no longer dies there before reaching
  the rehearsal. `dev/infra.test.mjs` executes that script for a matching tag, a mismatching
  tag and a non-tag run, and fails if the guards or any of the three outcomes change.
  A manual run of an *older* tag still checks out that tag's old workflow, which predates
  these guards.
- **The CLI did nothing at all when started through a symlinked or junctioned path.** The
  guard that decides "was this file run, or imported by a test?" compared the path it was
  given with the path ESM reports for itself. Those differ whenever an install goes through
  a link — a global `node_modules` on Windows is routinely a junction into the nvm tree, and
  a POSIX global prefix is often a symlink — so the program concluded it had been imported
  and returned without running anything: exit 0, no output, on every command including
  `mcp`. Both sides are now resolved through the filesystem before they are compared, and a
  case-sensitive comparison is skipped on Windows. Found by a test that runs the generated
  launcher against a real package instead of reading its source.
- **A refused call is no longer logged as a success when the Host writes the line.** The
  two writers disagreed: the Python one already read the payload a tool returns
  (`{"ok": false, "error": {"code", "message"}}`) and recorded the failure, while the
  Host's writer only looked at the MCP envelope — whose `isError` stays `false` for a
  refusal — so `execute_sql` blocked by the write switch, by `readOnly` or by `allowDdl`
  appeared in `logs/audit.jsonl` as `"ok": true`. The Host now applies the same rule and
  copies `code` and `error` from the payload, so the same call reads the same way whichever
  process spawned the server. `dev/audit-entries.test.mjs` drives both writers over a real
  refusal.
- **`server/catalog-limits.json` now ships in the package.** It is the single place
  `server/store.py`, `src/host.js` and the panel read the refresh limits from, but
  `files` listed only `server/*.py` and `server/requirements.txt`, so `npm pack` left
  it out and an installed copy fell back to the constants compiled into those two
  files. They agree today, which is why nothing failed — the next edit to the JSON
  would have shipped a package that quietly ignored it. `dev/infra.test.mjs` now
  asserts that every file the code loads at runtime is matched by `files`.
- **Saving one setting no longer deletes the rest of `settings.json`.** The writer rebuilt
  the document from the ten fields this release understands, so a key a newer version had
  added — or one somebody put there by hand — disappeared the next time *anything* was
  saved, from the panel or the CLI, with no warning. The file is now read back and only the
  known fields are laid over it, inside `limits`, `cost` and `catalog` as well. A missing or
  corrupt file still contributes nothing: those are rewritten from defaults, and the write
  switch still lands off.

### Changed
- **Audit: an old or hand-written stdio entry without `DB_MCP_AUDIT=1` does not log.**
  The Python child only writes audit lines when that variable is set. Entries written by
  older releases, or a hand-written `python server/main.py` entry, lack it and therefore
  leave no trace; re-run *Write stdio* (or the CLI's `client-config`) to replace them. The
  CLI's `mcp` subcommand sets the variable in the child itself, independently of the
  client's configuration. No audit default was flipped: DSH's own stdio child is still
  recorded by the Host, and HTTP/outside stdio children are recorded by Python.
- **The global write switch now takes its authority from `settings.json`.** Previously
  `DB_MCP_ALLOW_WRITE=1` in a process's environment overrode a file that said
  `allowWrite: false`. Now `DB_MCP_ALLOW_WRITE=0` is a hard read-only override, any other
  value leaves the file in charge, and `=1` only grants a write when the file is missing
  or has no `allowWrite` field. A corrupt or unreadable file is treated as no permission.
  The file is still re-read on every call, so turning the switch off is refused on the
  very next statement without restarting anything — including an outside MCP client's
  own stdio process. If you relied on the environment winning over the file, put the
  choice in `settings.json` instead.

### Added
- **Every push and pull request now runs on Windows, macOS and Linux.** `ci.yml` builds the
  runtime venv with `dsh-db-mcp setup`, then runs the whole suite on six cells (three
  platforms, Node 22 and 24) — the command line, the launcher, the Python server, the docs
  and the packaging — and finally installs the packed tarball globally, runs the installed
  command and uninstalls it. Before this workflow existed a broken push was discovered at
  release time, on one operating system, and the parts most likely to differ per platform
  are exactly the ones the command line owns: `.venv/bin/python` against
  `Scripts\python.exe`, the executable bit git only records on POSIX, and what `npm root -g`
  answers. `publish.yml` now builds that venv before it publishes and runs the
  interpreter-dependent suites, where it previously ran only the portable half. CI sets
  `DB_MCP_TEST_STRICT=1`, so a job whose venv failed to build fails instead of passing on
  the suites that skipped. (`dev/python.mjs` is the one place that now answers "which
  Python".) `test:ci` also runs `selftest.mjs` now — the Host half, which mounts the plugin
  on a stub context and drives every route — so CI covers it on all six cells; the steps
  that only repeated files from `test:ci` were removed, and each of the four suites keeps
  one step.
- **The checks in front of a release repeat CI's.** `publish.yml` builds the runtime venv the
  way a user does, runs the interpreter-dependent suites as well as the portable half, and
  then repeats CI's packaging steps (`npm pack`, install the tarball globally, run the
  installed command and its `setup`/`client-config`, uninstall it) — a missing `files` entry
  is caught before a version exists that cannot be unpublished. The job still defines no
  `environment:`, because the trusted publisher recorded on npmjs.org leaves that field blank
  and an environment in the token would make the exchange fail. Before any of that it also
  refuses a tag whose commit is not in `main`'s history (`git merge-base --is-ancestor`), so a
  tag pushed from a side branch cannot spend a version on a tarball `main` cannot reproduce.
- **A command line, for machines that have no DSH.** `npm install -g dsh-db-mcp` now
  installs a `dsh-db-mcp` executable that drives the same `~/.dsh/db-mcp` directory
  the panel does — same files, same encryption, same 0600 permissions, nothing to
  migrate — so Cursor, Claude Code and Codex CLI can be wired up on a machine where
  the plugin will never run. `setup` finds Python 3.10+, builds the venv and installs
  the drivers; `add`/`list`/`edit`/`remove` manage sources (a duplicate connection is
  refused with the id that already holds it); `import dbeaver` reuses the importer and
  its dedup; `test <id>` logs in for real; `allow-write`, `read-only` and `allow-ddl`
  move the three gates; `audit` reads the tail of `logs/audit.jsonl`; `mcp` runs the
  server on stdio with stdout carrying protocol frames only; `client-config <client>`
  writes the same entry the **Connect** tab writes. Passwords come from a hidden
  prompt or standard input and never from an argument — that covers a connection
  string pasted with a password in it, which is unwrapped and sealed like any other.
  Every command reads `--runtime`, then `$DSH_HOME/db-mcp`, then `~/.dsh/db-mcp`.
  (`src/cli.js`, `bin/dsh-db-mcp.js`, `host.cli` in `src/host.js`, `docs/cli.md`.)
- **The CLI's client entry survives an upgrade, an uninstall and a Node switch.**
  `client-config` writes a `node` launcher in the runtime directory rather than a
  path into the installed package or a Python binary, because those freeze at the
  version that wrote them. How it resolves the package depends on how it was installed,
  which `install.json` records: a `source` checkout or a `project` dependency keeps the
  recorded directory, while a `global` install is resolved against **the Node that is
  running right now** — `npm root -g` first (a custom `npm_config_prefix` counts), then
  the `node_modules` beside `node.exe`. A path recorded last month names the Node that
  was current last month, so for a global install it is deliberately ignored rather than
  tried first. When the current Node has no package the launcher stops, naming that Node
  version and executable, listing what it looked in, and giving the two commands that fix
  it — it never falls back to a copy belonging to another version. `DB_MCP_PACKAGE_DIR`
  still wins outright, and an `npx` cache path is refused at both ends, since
  `~/.npm/_npx/<hash>` is keyed by a hash and gets collected. `setup` and `client-config`
  rewrite the pointer; `mcp` never does. Uninstalling therefore fails loudly instead of
  running a stale copy, and the entry is not silently rewritten. The panel keeps writing
  its original python entry — the launcher is opt-in. (`launcherScript()` in
  `src/host.js`; the tests run the generated launcher against stand-in Node trees rather
  than reading its text.)
- **Turning a write permission on needs a terminal and a typed word.** `allow-write
  on`, `read-only <id> off` and `allow-ddl <id> on` prompt for a confirmation (the
  word `allow-write`, or the source id) and refuse in a non-terminal with exit code
  `2`; there is deliberately no `--yes`, because a flag that skips the prompt would
  make the prompt meaningless. The safe direction never asks, and a bare `allow-write`
  reports the state. This raises the bar for the ordinary accident; it is not a
  boundary against another program running as the same user, which can edit
  `settings.json` itself — the page says so plainly. (`confirmDangerous` in
  `src/cli.js`, `docs/cli.md`.)
- **The Relations page can be searched, and shows two edges to a row.** A text box
  next to the status filters narrows the graph by table, column, `where` condition,
  edge id, note or one of the `file:line` places a scan recorded. It composes with
  the filter instead of replacing it—the counters still describe the whole graph—and
  a search that matches nothing says so (`graph.emptySearch`) rather than borrowing
  the filter's empty state. Edges are laid out in a responsive grid: two to a row on
  a wide panel, one when it is narrow, so fifty joins stay readable in one screenful.
  The query is remembered with the rest of the panel state.
- **The Runtime card opens the docs folder.** A *Docs folder* row names the `docs/`
  directory that ships inside the installed package, and an **Open folder** button
  hands it to the file manager (Explorer, Finder, `xdg-open`) through `POST /reveal`,
  so the guide, the reference and the change log are one click away instead of a
  manual walk through `node_modules/dsh-db-mcp`. The route accepts only `docs` or
  `runtime` — it cannot be asked to open an arbitrary path — and the row says the
  folder is missing instead of showing a button that cannot work.
- **The page says what is wrong with a stored configuration before anything is
  clicked.** `GET /health` now carries a `problems` summary — every source, every
  problem, with a stable `code` the page localises and an English `message` as the
  fallback — and each source publishes its own `problems[]`. The host checks what a
  driver would refuse anyway: an unknown `kind`, no `file` for SQLite, no `host`, a
  `port` outside 1–65535, Oracle without a `serviceName` or a `sid`, a missing
  `database`, and a stored password that can no longer be decrypted. The report is
  part of the page itself rather than of one tab: entering the panel shows it under
  the tab strip, staying on screen while you switch between **Sources**, **Runtime**,
  **Tools** and the rest, because a source that cannot connect is equally broken
  wherever you are looking. It opens with `⚠ N configuration problems`, one line per
  problem naming the source and the field, and a click on that name opens the source
  for editing; the same sentence is repeated on the row. There is no dismiss button
  on purpose: the only way to clear a line is to fix the source it names, so the
  banner disappears when the last problem does and a broken source never looks
  healthy because the warning was hidden. A failed last probe stays a `warn` on its
  own row instead of being counted twice. (`problemsOf`/`collectProblems` in
  `src/host.js`, `problemText`/`sourceErrors`/`ProblemsCard` in the client.)
- **Share a graph between machines.** A new **Share** tab exports one data source's
  relation graph and every scene as a single JSON bundle (no passwords, connection
  details or result rows), previews an import before writing anything, applies it
  atomically, and can undo exactly that import by its `importId`. The panel reaches
  it through `GET /bundle/export` and `POST /bundle/preview|import|undo`, backed by
  a thin Python CLI — no new MCP tool. Per-edge fingerprints and ids in the file
  are ignored in favour of locally recomputed ids. **Trust is never inherited;
  a confirmation is only a reference**: an imported edge's status is decided by
  the local cached catalog first, then the sender's status as a hint — a missing
  table/column, incompatible types or no catalog to check forces `pending` (with
  a downgrade reason), while a catalog-checked `confirmed`/`trusted` arrives as
  `confirmed` with `confirmCount` reset to zero. A preview toggle chooses
  "use the sender status" (default) or "make every join pending"; the preview
  reads no connection and writes nothing. **Refresh directory** fills the local
  table/column catalog (metadata only, no row data); the cache is also filled as
  you browse catalogs. Imports run under a
  lock, re-read the current graph, detect a stale preview, write 0600 temp and
  final files (POSIX), and can be undone by `importId`.
- **Refreshing the cached directory now reads what the bundle actually mentions.**
  Instead of listing "the first 500 tables", a refresh reads exactly the tables the
  pasted bundle names — every edge endpoint plus every scene member — trying the case
  variants an engine may insist on (Oracle upper case, GaussDB lower case), with no
  table ceiling and a whole-run deadline. It reports three outcomes apart: tables
  read, tables that really are gone, and tables it never got to (timed out or
  failed). A table it never reached is *unknown*, so the preview lowers that join as
  `not_checked` and lists it in `catalogNotChecked` instead of calling it
  `missing_table` — the difference decides whether a join is called absent or merely
  unchecked. Each table entry carries its own `readAt`, so a partial read (a filtered
  `list_tables`, one `describe_table`) can no longer make an old table look fresh;
  a cache written before per-table stamps still works through its file-level
  `savedAt`. A cache older than seven days is still treated as stale — a hint that
  tells you to refresh but lets you continue. Two limits bound a refresh: 5 seconds
  for one table and 60 seconds for the whole run, both editable on the Share page
  (they live in `settings.json`). A table that answers too slowly is left out of the
  cache and reported as `notChecked` too — it answered, but nothing that slow belongs
  in a cache. The reply now also carries `timing`: `p50`, `p95`, `max` and `mean` in
  milliseconds over the tables actually read, so the first refresh against a real
  database reports what that database cost instead of requiring a guess.
- **The directory is cached per schema.** The cache file is keyed by data source and
  schema, the refresh button takes an optional schema (blank = the data source's
  configured one), and the Share page says which schema was read. The preview looks
  in the configured schema first, then in any other schema cached for that source; if
  two cached schemas disagree about a column's type the join is lowered as
  `ambiguous_schema` rather than guessed.
- **A failed catalog write is recorded, not swallowed.** Catalog cache writes happen
  on the side of ordinary metadata reads, so a failure there never fails the read that
  triggered it — it now lands in `catalog-health.json` in the runtime directory with a
  cumulative count, the time, and a scrubbed reason (connection strings and
  `password=` values redacted). `health()` returns it as `catalog` and the Runtime
  diagnostics page shows it; the next successful write clears the latest failure and
  keeps the count.
- **An edge now knows what it costs.** `propose_relation` and `feedback_relation`
  read the target column's index and the table's row estimate from the catalogue
  (`pg_class.reltuples`, `information_schema.TABLES.TABLE_ROWS`, `ALL_TABLES.NUM_ROWS`
  — an estimate, never a `count(*)`), every trace records how long each step actually
  took, and each edge keeps the last five durations with `lastMs` / `avgMs`. The
  Relations tab shows whether the target column is indexed and the average step cost;
  the Trace tab shows each step's `ms`.
- **A full table scan asks before it runs.** A step whose target column has no index
  and whose table the catalogue estimates at a million rows or more is not executed:
  it comes back as `status: "needs_confirm"` with the statement omitted, and the Trace
  tab offers **Run it anyway**, which re-runs the trace with `confirm_slow: true`.
  An unknown row estimate or an unknown index never blocks a trace.
- `feedback_relation` takes `ms`, so a confirmation made outside a trace still
  carries its measurement.
- **The cost thresholds are yours to set.** What used to be four constants in
  `server/relations.py` — the slow-step cut-off (200ms), the timing window (5 steps),
  the samples trust needs (3) and the large-table cut-off (a million rows) — now lives
  in `settings.json` under `cost` and has a **Cost thresholds** card on the Relations
  tab. The Python server re-reads them on every decision, so a change applies to the
  next trace without a restart. The fanout cap stays a constant.
- **Scenes.** A scene is a named set of tables for one datasource, managed with
  `list_scenes`, `save_scene` and `delete_scene` (and the `/scenes` routes). A scene
  owns no joins: it only says which tables a walk may read, so deleting one loses no
  edge. Passing `scene` to `trace_by_key` narrows the walk to those tables — a join
  leading out of the set is not followed, and the table it would reach is reported
  under `outside` with the join and the reason.
- **A walk comes back as a graph, not only a list.** `trace_by_key` now returns
  `nodes`: the same steps linked by the join that reached each one, with `children`
  under every node. `steps` stays the flat list and the only source of truth — the
  graph is a reading of it. Each node also carries its `condition` (with the bound
  `binds`), `sql` and `sample`, so a reader can render a step without re-reading
  `steps`. A table the walk already read is not reported a second time: its rows came
  from upstream, so a repeat would only show the same data twice. The walk skips such
  a candidate instead, which also means a cycle walks every table exactly once instead
  of fanning out forever. The entry probe reports every candidate it tried with its row count
  (`entry.candidates[].matches`), so a value that lives in several places can be
  started from the one that was meant.
- **The Trace tab draws that graph.** The walk is no longer a list of steps: it is one
  column per depth from left to right, one box per table the walk reached, and every
  join drawn as a line labelled with the pair of columns it compares — so the shape of
  the walk is the whole view instead of a picture next to a list. Clicking a box reads
  that step underneath it: the values it was bound to, its rows with the bound column
  highlighted, and the ✓/✗ judgement for the join. Each lane is ordered by where its
  parents landed in the lane to the left, so no two joins cross and each join label
  sits in its own gutter where no curve can run through it. The graph is the only
  view of a walk — the flat list is gone.
- **The graph zooms instead of shrinking to fit.** A walk that fans out into five
  lanes does not fit any card, and scaling the text down to fit makes the labels
  unreadable. The picture keeps its own size behind a scroll box and the reader
  scales it from 40% to 250%, with the percentage itself resetting to 100%. Zooming
  changes only the rendered size — the viewBox is untouched, so no lane is re-laid
  out and no label is re-wrapped.
- **A walk can be saved as a scene.** The Trace tab offers **Save as a scene** beside
  the summary: it names the walk (default: the entry table) and stores the tables it
  actually read, so the same scope can be picked next time instead of narrowed by
  hand. A scene of that name is overwritten rather than duplicated, and the form says
  so before the save.
- **A Scenes tab, for the set itself.** Scenes in the tab bar edits a scene as what it
  is — a membership list: name and note, member tables added from the source's own
  catalogue with a search box, the confirmed joins between members as `a.col → b.col`
  (pressing one opens that edge in the Relations tab), and a separate group for members
  no confirmed join reaches, each with **Add a connection** that opens the Relations
  form. Deleting a scene asks twice and says in the confirmation that no connection is
  deleted, because a scene owns none.
- **`list_scenes` tells you how a scene connects.** Each scene now carries `edges` (the
  `confirmed`/`trusted` joins whose both ends are members, as `{ id, from, to, status }`)
  and `isolated` (the members no such join reaches). Both are read from the relation
  graph on every call and never written to the scene file, so an agent can see the
  shape of a scene before it walks one. The tool result renders those fields as text —
  tables, confirmed joins and stranded members — and the published `trace_by_key`
  description tells the agent to check `list_scenes` first when a question describes a
  business process, passing a matching scene's name as `scene`.
- **A scene can be read as its business stages.** `save_scene` now takes `stages`:
  an ordered list of `{ name, table, locate, displayColumns, statusColumn,
  statusLabels, amountColumn, timeColumn }` (up to four display columns, stage
  tables must be members). `trace_by_key` returns a `stages` view — one row per
  declared stage in business order instead of the BFS walk order — with a grey
  **not found** placeholder naming the stage the walk missed, folded SQL/binds/
  timing/edge detail, and status/amount/time read from the sample through the
  scene's own labels. A free walk still has no `stages`. The Trace tab gains a
  **按场景运行 / free trace** switch: the scene mode reads one row per stage,
  keeps feedback only on pending edges, abnormal fanout and empty steps, and
  folds the rest behind a `⋯` menu.
- **A scene can name its business keys, and match loosely where no join exists.**
  `save_scene` now takes `aliases` (`{"流水号": [{"table": "t_order", "column":
  "order_no"}]}`, up to 20 keys and 50 columns in total), `input_alias` (which key the
  typed value is typed into, required as soon as a stage locates by alias) and
  `weak_match` (`{ fromStage, fromColumn, toColumn, op }` with `op` equal, same day
  or within N minutes). A stage whose term is not a column name can therefore be
  reached by `locate: "alias"` — the value is bound to each target column by its
  family, so the same key works whether the column is text or numeric, and a value a
  column cannot hold is skipped with a warning instead of failing the walk. A
  `locate: "weak"` stage is reported under `stages.weak` with the rule it matched on
  and its IN list capped at 50 values, but never becomes a walk step: it does not
  seed the walk, is not counted in `tablesHit` or `steps`, and is never written into
  the relation graph. Every alias and weak lookup runs bounded, parameter-bound and
  under the statement timeout; a timeout marks the stage `incomplete` instead of
  "no row". A scene whose member or column disappeared marks the key `stale` rather
  than dropping it silently.
- **`preview_aliases` tries a saved scene's business keys before you trust them.**
  It returns one row per alias column — table, column, type, hits, a few real
  samples, the time it took and a warning — with a 0-hit key called out, a
  disagreeing type family flagged, and a stale catalog name reported instead of
  guessed at. Names are whitelisted against a live `describe_table`, so a scene file
  cannot name a column that reaches SQL, and neither samples nor hit counts are ever
  written to the audit log. The Scenes page runs it from the editor: the Save button
  asks for an explicit acknowledgement when a previewed key found nothing.
- **The scene editor and the stage rows show the new reading.** The Scenes page gains
  a **business keys** block (one card per key, a column picker per member table and a
  radio marking the input key), a **preview** table and a **weak links** block. The
  Trace tab's stage rows carry a dashed style for a weak row, a warning style plus the
  reason for an incomplete one, the matched-on rule text, and an "IN list was
  truncated" note — so a loose match is visibly a hint, not a walked step.
- **Every refused scan is one decision, not one run per step.** `trace_by_key` now
  returns `confirmTargets`: each hop it declined to run, with the table, column, the
  catalog's row estimate, the edge id and why it was refused (no index on a large
  table, or a timing window that is persistently far over the slow threshold — a
  series of bad samples now asks on its own, whatever the table's size). `confirm_slow`
  takes the **edge ids** the caller has agreed to pay for; only those steps run, and
  the rest still come back as `needs_confirm`. A bare `true` names no step, so the
  agent tool ignores it — the panel is the one caller allowed to waive the check, and
  it asks with one checkbox per target, smallest table ticked by default, no "run
  all". Every approval is written to the audit log as edge ids and a count, never the
  rows they read, and an approved scan that hits the statement timeout comes back
  marked `timedOut` instead of looking like an empty result.
- **A scene says what it would cost before you walk it.** `list_scenes` returns
  `costly` — the joins inside the scene that would read a whole table, each with its
  edge, table, column, row estimate and reason. It is computed from the join facts
  already on disk, so opening or saving a scene runs no statement at all. The Scenes
  page shows it above the isolated members, and the cost hint is a label, not a query.
- **The relation graph answers what joins what.** The catalog used to answer that
  question in two places — `describe_table` repeated each table's foreign keys, and
  `list_relations` flattened a whole schema — so the answer a model read was not
  the answer a walker would follow. Both are gone. `discover_relations` imports the
  declared foreign keys into a per-datasource graph stored in
  `relations/<sourceId>.json`, `propose_relation` records a join the catalog does not
  declare, and `list_edges` reports every edge with its source (`fk`, `manual`,
  `inferred`, `audit_mined`), status (`pending`, `confirmed`, `trusted`, `stale`,
  `rejected`), optional `condition`, and counts. A proposed edge starts `pending` and
  is not followed until it is confirmed.
- **`trace_by_key` follows a value across tables.** Give it a value and it finds
  where the value lives, then walks the relation graph hop by hop — reporting each
  table, the condition it used, the statement it ran, how many rows came back, and
  which edge carried it there. It follows only `confirmed` and `trusted` edges; a
  pending edge that would have continued the walk is listed separately with the
  reason, and a step with no rows is reported as the place the chain breaks rather
  than silently ending the trace. Values are always bound parameters, so the SQL it
  reports is safe to log, and `max_depth` (1–6) and `max_rows_per_table` (1–200) bound
  the work.
- **An edge now has a state machine, and trust is measured rather than assumed.**
  `feedback_relation` records what a trace step showed. `ok` is the only verdict
  that confirms an edge; `too_many` (with `wrong_column`, `needs_condition` or
  `not_unique`) and `missing` make it `stale`, which stops the walker following it
  until the column is fixed or the condition is added; `irrelevant` sends it to
  `rejected`, the blacklist only a fresh `propose_relation` can lift. An edge
  becomes `trusted` — followed without asking again — only after three
  confirmations, with no rejection left standing, on an indexed or unique reference
  column, with an average fanout of 5 or less; that badge is recomputed on every
  confirmation rather than latched, so a join whose fanout grows falls back to
  `confirmed`. `set_relation_condition` attaches the predicate a join needs without
  changing its status, and `delete_edge` removes a typo outright. Traces now report
  per-step fanout so a caller can pass the measured figure back.
- **The relation graph has a page of its own.** The panel gained a **Relations**
  tab: pick a data source, then read its edges as a list — each row shows the join
  path (`t_line.trans_id → t_trans.id`), a status chip, the source, and how many
  times it was confirmed. Filter chips narrow the list to all / pending / confirmed
  / stale while the counters keep counting the whole graph, so a filter never hides
  how much work is left. A pending edge offers confirm, reject (with the reason that
  made the trace wrong) and add-condition; a stale edge shows what failed last and
  offers a re-check or a delete; a rejected edge can be re-opened; a confirmed or
  trusted edge shows its confirmation record. The page only calls the graph tools
  through dedicated routes — it cannot run SQL.
- **The trace result has a page too.** The **Trace** tab takes one value plus an
  optional entry table, entry column and direction, and shows the walk as numbered
  steps: the table, the condition with its bound values, the row count, a few sample
  cells, the edge that carried it there, and that edge's status. Steps where the
  chain broke (`0 rows — the chain stops here`), where the read was capped, or where
  a warning was raised are marked in place; edges that were not followed because
  they are still pending are listed separately with a pointer back to the graph. Each
  step can be judged right / too many (with a reason) / missing / unrelated, and the
  judgement is recorded against the edge behind it — so a wrong walk is also how the
  graph gets corrected. The page accepts a value and never a statement: the SQL is
  built server-side from the graph and bound as parameters, and the value itself is
  never echoed back into the page.
- **Joins can be mined out of the audit log.** Plenty of schemas declare no foreign
  keys at all, yet the statements that already joined those tables are sitting in
  `logs/audit.jsonl`. `mine_relations` reads the `execute_sql` and `explain_query`
  lines, parses the equalities in their `on` clauses, and turns the recurring pairs
  into edges — no statement is run again and no row data is involved. The statement
  says the columns are equal, not which side owns the other, so the catalog decides:
  the side whose column is a primary key or a single-column unique index becomes the
  parent. A pair where neither side looks unique, or where both do, is reported under
  `ambiguous` and left out of the graph instead of being guessed — the walker follows
  every confirmed edge, so a wrong one is worse than a missing one. Mined edges
  arrive `pending` with source `audit_mined`, and a source is never weakened (`fk` >
  `manual` > `audit_mined` > `inferred`), so re-mining cannot relabel a declared key
  or downgrade a hand proposal. The Relations page gained a **Mine the log** button
  beside **Import foreign keys**.
- **Joins can be mined out of a project's source tree too.** The log miner only sees
  statements that already ran, which is nothing on the day a schema is first
  explored — but a Spring Boot project has written its joins down. `scan_code_relations`
  reads a project directory and takes SQL from exactly three places: mapper XML
  (`select`/`insert`/`update`/`delete`/`sql`, with `<if>`/`<foreach>`/`<where>`
  flattened the way MyBatis builds them), `@Select`/`@Insert`/`@Update`/`@Delete`
  annotations, and MyBatis-Plus fragments (`.apply`, `.last`, `.inSql`, `.exists`,
  `.notExists`, `.having`). Every other string literal is skipped on purpose: a log
  message or a regex read as SQL would invent tables, and a scanner that guesses is
  worse than one that finds nothing. `build`, `target` and `.git` are skipped so
  generated copies do not count twice, and each edge records the `file:line` it came
  from. Direction and ambiguity work exactly as in the log miner — the catalog decides
  the parent side, and an undecidable pair is reported rather than guessed — and the
  edges arrive `pending` with source `audit_mined`. Nothing is executed: the files are
  read, never run. A project that only uses `BaseMapper` and single-table wrappers
  reports zero, which is the correct answer for it.
- **The audit log loads more as you scroll.** The panel used to show only the
  newest 12 calls with no way to reach the older ones. A **Load more** button now
  sits at the bottom of the audit card while entries remain, fetching the next
  page without losing the ones on screen; it disappears once every stored line is
  shown. `GET /audit` now returns a `total` alongside the page so the panel knows
  when to stop.
- **Every outside client can be configured for stdio or HTTP.** The client card
  used to decide the transport itself: Claude Desktop and Codex always got a
  stdio entry, while VS Code, Cursor, JetBrains Air and Claude Code had to have
  the HTTP endpoint running before they could be configured. Each client row now
  has two buttons — **Write stdio** and **Write HTTP** — so any of them can run
  this server as a child process with no port open, or use the shared endpoint.
  Writing one form replaces the other, and the configured pill shows which form
  is in place. `POST /clients/configure` takes an optional `transport`; omitting
  it keeps the old per-client default.
- **A Spring Boot project can be scanned from the panel.** `scan_code_relations`
  already read a repository, but only an agent could reach it; the Relations page now
  has **Scan a project** beside *Import foreign keys* and *Mine the log*. Type the
  folder or pick it with the host's directory dialog, then read back the counts, the
  pairs the catalog could not orient and the files the scanner could not read — both
  lists always shown, because a scan that quietly dropped half a project would look
  identical to one that found nothing. Every edge a scan creates still arrives
  `pending`.
- **The scanner reads the MyBatis that real projects write.** `<include refid>`
  fragments are expanded (and a `<choose>` contributes one branch, not all of them),
  `@Select` strings concatenated over several lines and in `{...}` array form are one
  statement each, `<resultMap>` `<association>`/`<collection>` entries that carry both
  `column=` and `select=` become the join that convention stands for (resolved across
  mapper files), and equalities are found in every shape SQL writes them: inner/left
  joins, comma-separated `from` lists with their `where`, Oracle `(+)` outer joins,
  and correlated `in (select …)` / `exists (select …)` subqueries. Table names are
  compared case-insensitively, and a spelled-out schema stays a hint instead of
  becoming part of an edge's identity.
- **An edge remembers where it was read from.** Edges carry `places` — the
  `file:line` spots a scan found the join in, up to ten, merged when a later scan
  finds it written again somewhere else — and the Relations page prints them under the
  join path. A catalog key or a hand proposal carries none, because it did not come
  from a file.
- **A stdio client that spawns the entry itself now writes audit lines too.** Only the
  HTTP child used to own a `logs/audit.jsonl`; a Claude Desktop or Codex process started
  from the printed stdio entry had its calls recorded by nobody, because they never come
  back through the Host. That entry's `env` now carries `DB_MCP_AUDIT=1`, so the process
  that ran the statement writes the line and stamps it with the client name from the MCP
  handshake. The Host's own stdio child is still started without the variable and keeps
  having its calls recorded by the Host, so one call is still one line.
- **Every panel switch is live, in every process.** `allowWrite`, `textPolicy` and the
  row defaults used to be read once, when a Python child started, which is why flipping
  the write switch had to replace both children — and could never reach a stdio process
  an outside client had started. The Python side now re-reads `settings.json` per call
  (`server/store.py` `load_settings`, comparing the file's bytes so an unchanged file
  only costs a read and no parse), `audit.enabled()` already did, and the Host reads
  the row limits per call as well. A restart is no longer part of saving a setting.

### Changed
- **Trust is withdrawn when the measurements turn, and a rejection resets the count.**
  `trusted` used to need three confirmations and "no rejection left standing", which
  meant one rejected edge could never earn trust again however many times it was
  confirmed. It now needs three confirmations **in a row** after the most recent
  rejection: `too_many` and `missing` clear the run, while `irrelevant` — "this edge
  has nothing to do with the value" — no longer counts as evidence about the join at
  all, and `rejectCount` is kept for the history and the panel rather than as a gate.
  In the other direction, a trusted edge whose majority of recent samples are over the
  slow threshold drops back to `confirmed` and says so once in its history; a single
  slow sample among fast ones still changes nothing, because an average that hides the
  one bad step is exactly what the timing window exists to prevent. `cost_of` now also
  returns the `timings` list, so the panel can show the samples rather than only their
  average.
- **Numbers and verdicts read as words, not internal tokens.** A judgement notice
  now says *Confirmed this step* / *Flagged: too many rows* instead of printing
  `ok` / `too_many`, and a step status is shown through the scene's own labels.
  The graph's "fanout N" reads "N row(s) per value on average", and "index
  unknown" is only shown where it changes a judgement, not on every join.
- **The panel reopens where you left it.** A position used to last only as long as the
  page stayed mounted: open the panel again and it was back on the first tab with every
  box empty. The tab, the search text, the filter chip, the folded groups, the
  Relations and Trace inputs and a half-typed *new source* form now live in one
  `localStorage` key (`dsh-db-mcp:panel`), so reopening lands on the same tab with the
  same text. A remembered tab that no longer exists falls back to the list, a draft is
  stored with its password blanked, a pasted connection string is kept only when it
  carries no password, and storage that is unavailable simply drops the memory.
- **The last answer comes back too.** Inputs were only half of it: closing the panel also
  lost the walk on the Trace page and the edges on the Relations page. Both are now kept
  in the module's memory, so reopening returns to the same graph, the same picked step,
  the same folded rows and the same zoom. They are deliberately *not* written to
  `localStorage` — a result is derived data the server can produce again and it carries
  table rows, which do not belong in a store any script on the origin can read. A full
  page reload starts empty, which is also when the connection may be gone.
- **The Trace tab has one view, and it does not cross itself.** The flat list and the
  Graph / Flat switch are gone: a walk is read as the graph and nothing else. Because a
  table is now reported once, the graph is a tree — every box hangs off exactly one
  parent one lane to the left — so laying each lane out in the order its parents sit in
  is enough to leave zero crossings. The barycentre passes that tried to minimise
  crossings for a multi-parent DAG are gone with them.
- **`trace_by_key` no longer reports `repeated`.** The `repeated` flag on a step and
  `summary.repeated` are gone, and a step or node for a table the walk already read is
  no longer emitted at all.
- **A step's rows arrive open, and there are more of them.** The picked step used to
  open folded, so checking what it read meant one more click; the rows are now shown
  already, with **Fold** to put them away. The sample keeps up to 10 rows instead of 3
  (still the first few columns, primary key and bound column first) — enough to see
  whether a fanout looks right without re-running anything.
- **An index is no longer a condition for trust.** An edge becomes `trusted` after
  three confirmations, with no rejection left standing, an average fanout of 5 or
  less, and its recent steps all faster than 200ms — at least three measured ones, so
  an edge nobody timed stays `confirmed`. An unindexed column that is genuinely fast
  earns trust all the same, and an edge whose steps slow down falls back.
- **Select all on the source list means all of what is shown.** Ticking a dozen rows for
  a bulk action used to be a dozen clicks. The list header now has a button that takes
  the rows the search box and the filter chip left visible, and says how many in its
  label; pressing it again clears the selection. Rows hidden by a filter are never
  pulled in, so narrowing the list narrowing the selection stays true; with nothing
  narrowed the button is simply every source there is.
- **A stranded scene member says why, and offers the next step.** The isolated group no
  longer treats two different situations alike: a table with no confirmed join at all
  reads differently from one whose joins all lead to tables outside the scene, which
  now offers a one-click **Add {table} to the scene** that saves the membership list
  (never an edge). Opening **Add a connection** on a member also offers up to five
  target columns from other members, matched by name and a compatible type from the
  catalogue — each labelled `table.column` with the reason "same column name" — and
  only writes a pending edge when a suggestion is clicked. Where no column matches, the
  old add-join form is still one click away.
- **A join suggestion ignores a column every table happens to have.** Offering
  `id → id` for two unrelated tables is noise: nearly every table carries one, so the
  match says nothing about how they relate. Candidate columns now skip the bare
  `id`, `code`, `name`, `status`, `type`, `created_at` and `updated_at`; a prefixed
  name such as `order_id` or `customer_code` still counts, because that prefix is
  the evidence.
- **`npm test` now covers the MCP client too.** `dev/mcp.test.mjs` already checked
  the tool surface an agent sees, but nothing ran it: it is part of `npm test` now.
  Its query checks need a SQLite source, which a machine without one cannot offer, so
  that one check reports itself as skipped instead of failing — a green run no longer
  depends on what happens to be registered here.
- **The README says exactly what the panel runs.** The old line claimed the panel
  only did catalogue reads, which stopped being true when the Trace and Scenes pages
  arrived: both run read-only statements built server-side from the relation graph,
  and the structure browser is the one that only forwards `list_tables` and
  `describe_table`. Both READMEs now say that, and `docs.check` fails if their tool
  tables drift from the tools actually registered — so a new tool cannot ship
  undocumented.
- **The Scenes page was looked at in a browser, both themes.** A screenshot pass over
  the picked scene, a new draft, the walk's save-as-scene form and a relation jump
  caught three things a source-level test cannot: join paths were cut off at 420px and
  now wrap, the table picker showed every table in a wide schema at once and now shows
  twenty with a count of the rest, and the save-as-scene form had two *Cancel* buttons
  — the opener now steps aside once the form is open. Jumping to a join also marks its
  row as focused. The data that pass needed — a scene with one member nothing joins and
  one whose joins all lead out of it — is checked in under `dev/fixtures/scenes-isolated/`,
  so the pass can be repeated and the fixture itself is guarded by tests.
- **VS Code is configured through the Copilot harness file.** VS Code 1.147 and
  newer read MCP servers from `$COPILOT_HOME/mcp-config.json` (the Copilot CLI
  file, `~/.copilot/mcp-config.json` by default) and treat the per-profile
  `mcp.json` as a deprecated destination — entries there keep working through
  editor forwarding, but VS Code puts a **Migrate MCP Server** banner on them.
  The VS Code row now writes the Copilot file with the portable entry shape
  (`type` plus `tools: ["*"]`), and the separate VS Code Insiders row is gone
  because both channels share that one file. Writing it also removes a stale
  `dsh-db-mcp` entry from the deprecated profile files (other entries are left
  alone), so the server is not registered twice and the banner has nothing to
  point at.

### Removed

- **The masthead Star link is gone.** It read as a third status pill next to the
  connection and version pills, and the plugin card already links the repository.
  The masthead is now the back button, the title and those two pills; `REPO_URL` and
  the `action.star`/`action.starHint` strings went with it.
- **`list_relations` and `describe_table.foreignKeys` are gone.** Two copies of the
  same answer invited a model to read the one the walker would not use. The catalog
  still holds the foreign keys, and `discover_relations` still reads them — it just
  puts them in the relation graph instead of answering per call. `engines.list_relations`
  stays as an internal helper.

### Behavior changes

These change what an existing caller observes; they are collected here so an
upgrade can be reviewed before the version is cut. No version number is changed
by this section.
- **`confirm_slow` is now a list of edge ids, not a boolean.** It used to be
  `confirm_slow: true` meaning "run everything"; it now takes exactly the ids the
  caller has agreed to pay for (`confirm_slow: ["e_1a2b", …]`), and only those
  steps run. On the **agent** path a bare `true` is deliberately ignored — a
  blanket yes is how a whole table gets read by accident — so an agent that still
  sends the old boolean must change to the list and, before doing so, must ask the
  person which joins they agree to. The **panel** HTTP route is the one caller
  allowed to waive the check; it collects the ids from the checkbox bar, so people
  using the UI need do nothing. The result now also carries `confirmTargets` —
  every hop that was refused, with its edge id and reason — where before a refusal
  was only a warning line. Approvals are written to the audit log as edge ids and a
  count, never the rows they returned.
- **Trust needs three consecutive confirmations after the last rejection.**
  `trusted` used to require "no rejection left standing", which permanently
  blocked an edge that had ever been rejected. It now requires `confirmCount >= 3`
  *since the most recent rejection*: `too_many` and `missing` reset that run, so
  the next three `ok` verdicts re-earn the badge. `rejectCount` is no longer a
  gate — it is kept for the audit trail and the panel only. `irrelevant` no longer
  counts as evidence about the join either: "this edge has nothing to do with
  this value" says nothing about whether the join is correct, and that verdict is
  still undone by proposing the edge again.
- **Trust can be withdrawn from measured cost.** A `trusted` edge whose majority
  of recent timing samples exceed the slow threshold now drops back to `confirmed`
  when a trace reports its timings, with one `trust withdrawn` line in the edge
  history; a single slow sample among fast ones does not. `cost_of` also returns
  the `timings` window, not just `lastMs`/`avgMs`.
- **Saving a setting no longer replaces a Python child.** Flipping the write switch
  used to restart both children, which meant a brief window with no endpoint and, for
  the stdio process an outside client started, no effect at all. The switches are
  re-read per call now, so the PID stays put and the next statement sees the new answer.
  Only the disabled-tool list still re-registers the tools, because that list is applied
  once, when the Host publishes them.
- **Business-key and weak-match lookups now take the same approval gate as a walk
  step.** A costly alias or weak query is refused and listed in `confirmTargets`
  with a `query id` rather than a relation edge id — `alias:<hash(table,column)>`
  or `weak:<hash(fromTable,fromColumn,toTable,toColumn,op,minutes)>` over
  case-folded names. A caller that approves by edge id alone will not approve these:
  it must pass the query id from `confirmTargets`. These ids are **not** valid for
  `feedback_relation`. A refused stage reads `pendingConfirm: true` and keeps the
  rows already found instead of showing 0 rows or "not found". Callers that use the
  panel need do nothing; the checkbox bar handles query ids and walk-edge ids alike.
- **A connection that will not open now has a bounded wait and a named setting.**
  Every socket engine (`postgres`, `gauss`, `mysql`, `oracle`) now passes a connect
  deadline to its driver — 10 seconds by default, from `catalog.connectTimeoutMs`
  in `catalog-limits.json`, overridable in settings. A datasource that accepts a
  socket but never answers used to hang every tool that touched it indefinitely;
  it now fails in roughly the configured seconds and the error says
  "连接超时（N 秒），可在设置里调整" so the caller knows the wait is adjustable.
  This applies to **all** tools, not only the directory refresh. SQLite opens a
  file and has no connect deadline.
- **A connect attempt the plugin stops waiting for is closed, capped and counted.**
  A driver that clears its own socket timeout during the startup read cannot be
  interrupted, so the connect runs on a thread with its own clock; when that clock
  expires the attempt is abandoned. It is no longer abandoned silently: if the
  driver finally returns, that thread closes the connection it obtained (a socket
  nobody can use must not stay open on the server); the running / cumulative counts
  are written to `connect-health.json` and shown on the diagnostics page as *Stalled
  connects*; a single stalled attempt is normal, while a number that keeps growing
  means the datasource drops connections.
  The cap is counted **per datasource**: at most 8 attempts to one source may be
  unfinished at once, and a further attempt to that source fails immediately with
  "对 <source> 有 N 个连接尝试仍未结束" instead of piling up another unread socket.
  A source that is down therefore cannot use up the budget of one that works.
  A timeout also opens a **retry pause** on that source (`connectCooldownMs`, 15 s,
  0 turns it off): inside the window its next attempts fail at once with
  "· N 秒后可重试" and start no thread, so a retry button, a scene walk or a burst of
  tool calls do not each wait out the deadline again. The window lapses by itself and
  a successful connect clears it.
  The pause only gates automatic attempts. Pressing Test in the panel is a person
  asking now, so `test_connection` with `manual: true` clears that source's window
  and really connects — the panel sets the flag on every test route, an agent's call
  leaves it off and keeps obeying the pause. A manual attempt that times out arms the
  window again.
  Both processes that touch `connect-health.json` (the MCP server and a
  `bundle_cli.py` child) write it under a lock file and replace it atomically, so a
  reader never sees a half-written document and no update is lost. An entry is
  dropped as soon as the process that recorded it is gone, with a five-minute age
  limit as the backstop for a reused pid — a stalled attempt left over by a restart
  can no longer keep the diagnostics page warning forever. "Gone" means provably
  gone: a pid we are not allowed to inspect (access denied, an unrecognised error)
  counts as **alive**, and only a definite "no such process" removes the record, so
  a permission error can never delete a live process's entry on every read.
- **A directory refresh no longer uses one fixed 30-second statement timeout.**
  Each table's statement is now bounded by the smaller of the per-table limit and
  the run budget left at that moment, applied through each engine's own native
  mechanism, and the whole refresh has a watchdog for the hard wall-clock limit.
  Callers that relied on the old 30-second ceiling should read the new per-call
  limits from `catalog-limits.json`.
- **How old files are handled on upgrade.** Existing `relations/*.json` and
  `scenes/*.json` are read as-is — no migration step, no file rewrite on load. An
  old edge has no `timings`, `indexed` or `rowEstimate`: it keeps its saved
  `status` (an old `trusted` edge is **not** demoted just by upgrading, and an old
  `confirmed` edge is **not** promoted without new measurements), its cost reads
  as `timings: []` / `needsConfirm: false` / unknown row estimate, and the first
  trace that walks it fills in the timings. An old scene has no `stages`,
  `aliases`, `inputAlias` or `weakMatch`: these read as empty lists / no input
  alias, and saving after the upgrade adds them without losing the scene's id or
  membership. `dev/upgrade.test.py` writes the exact 1.1.0 file shapes and asserts
  all of the above, so the behaviour is checked on every test run.

### Fixed
- **One unreachable data source can no longer use up the connect budget of another.**
  A connection attempt that outlives its deadline does not stop: the driver is blocked
  in a system call Python cannot interrupt, so the thread is left to finish on its own
  and close whatever it finally obtained. Those attempts were capped per process
  (eight), which meant a single host that accepts and never answers could exhaust the
  budget on its own and the next source — a perfectly good one — was refused for
  reasons that had nothing to do with it. The cap is now counted **per datasource**,
  read from a persisted trail (`connect-health.json`) so the MCP server and a
  `bundle_cli.py` child share one budget instead of two. A timeout also opens a short
  **retry pause** on that source only (`connectCooldownMs`, 15 s by default, `0` turns
  it off): inside the window a new attempt fails at once with `… · N 秒后可重试`
  instead of opening another thread to wait out the same deadline, and the window
  lapses by itself — a successful connect clears it immediately. The panel shows the
  counts on **Runtime → Stalled connects**. Because two processes now write that file,
  every mutation takes a lock beside it and replaces the document atomically, and an
  entry is dropped when the process that recorded it is gone or when it is older than
  five minutes (the second signal covers a pid the system has since reused).
- **A JDBC URL with a sub-protocol no longer loses its database.** TDSQL for MySQL
  connections reach DBeaver as `jdbc:tdsql-mysql:direct://ip1:15263,ip2:15263/psudtb01`,
  and the URL parser's scheme pattern was `[a-z0-9+]` — no hyphen, and no slot for
  the `:direct` tail — so the whole match failed and the URL read as unparsable. The
  database sits in the path, not in the form fields, so `/dbeaver/scan` reported
  `incomplete host/database in the DBeaver entry (host=localhost, database=?, …)` for
  a connection that named its database plainly. The pattern now accepts `[\w+.-]` and
  an optional sub-protocol, kept as its own `subProtocol` field because `direct` is a
  driver mode, not an engine family. Two smaller mismatches came out of the same URL:
  `sslMode` is read from `useSSL` when the entry has no field of its own, and
  `characterEncoding` fills `charset`. Without the latter an imported Chinese-schema
  database would come back mojibake while the same URL pasted by hand stayed correct,
  since only the paste path was copying it. `server/engines.py` maps the JDBC spelling
  to the MySQL protocol name before the driver sees it (`UTF-8` → `utf8mb4`, `latin1`
  → `latin1`); passed through raw, PyMySQL raises `AttributeError: 'NoneType' object
  has no attribute 'encoding'` and cannot connect at all.
- **A DBeaver connection that cannot be mapped can now hand over its reason.** The
  import list explains why a connection is not importable in a single long line —
  `incomplete host/database in the DBeaver entry (host=…, database=…, url=…)`, with
  the whole JDBC URL inside it — and that line is exactly what a bug report or a
  fix needs, which made it painful to retype. Such a row now carries a **Copy**
  button beside the reason; it copies the text verbatim and confirms for a moment,
  the same way the datasource card's copy button does. Importable and already-added
  rows are unchanged: there is no reason on them to copy. The reason itself is
  still produced, worded and printed as before — only the button is new.
- **The *Open folder* button now shows the folder.** `POST /reveal` started the file
  manager with `windowsHide: true`, a flag every other spawn in the package needs (it
  keeps helper consoles from flashing up) but which Windows applies to the process it
  launches — so `explorer.exe` opened the `docs/` window already hidden. The route
  answered `{ok: true}` and the user saw nothing at all, which reads like a dead
  button. The reveal launcher is the one place that wants a visible window, so it now
  passes `windowsHide: false`; `dev/infra.test.mjs` reads the `revealDir` body back and
  fails if the flag is ever turned on again.
- **A cluster DSN is no longer resolved as one hostname.** `opengauss://user@h1,h2,h3:30100/aaa`
  used to reach `net.connect` as the single name `h1,h2,h3`, so the probe failed with
  `ENOTFOUND: getaddrinfo ENOTFOUND h1,h2,h3` even though every node was fine. Each
  node from `hostsOf` is now probed on its own (`tcpProbeNodes`), a cluster is
  reachable while one node answers, and the message reads `1/3 nodes reachable (…)`
  with the per-node failures kept in `detail.nodes`. A port written once at the end of
  the node list (`h1,h2,h3:30100`) is applied to every node, so a cluster listening on
  30100 is no longer probed on 5432.
- **A TDSQL JDBC URL imports.** `jdbc:tdsql-mysql:direct://ip1:15263,…,ip3:15263/db?…`
  was rejected with "not recognized" because the client only knew forms where `://`
  follows `jdbc:` immediately. A vendor sub-protocol is now accepted: the family word
  decides the engine (`tdsql`/`mysql`/`mariadb` → MySQL, `opengauss`/`gauss`,
  `postgres`/`psql`, `oracle`, `sqlite`), the flavour word (`direct`) is ignored, and
  the node list plus the query options are kept — `characterEncoding` becomes the
  charset and `useSSL=false` becomes the `disable` TLS mode. An unknown family
  (`jdbc:sqlserver:…`) is still refused as unsupported.
- **MySQL and TDSQL clusters connect.** `_connect_mysql` accepted a single `host`, so
  only the first node of a `hosts[]` list was ever used. It now walks `_host_list`
  and connects to the first node that answers, and a total failure names every node it
  tried. The panel's target reads `h1,h2,h3:15263/db`, and the edit form keeps the node
  list instead of collapsing it to the first host.
- **An audit-log review tightened the guarantees.** `load_settings()` no longer
  carries an unreachable second `return`. Regression tests now assert that a
  recorded line still omits binding values, a password argument and result rows
  even when the audit switch is on, so none of them can leak into the log file.
  Recorded SQL is now written with single-quoted literals replaced by `?` before
  the 2000-character cut, so a phone number, an ID card number or a name pasted
  into a predicate no longer survives in `logs/audit.jsonl` — only the statement
  shape and its table names do.
- **The Scenes / business-key / weak-link pass.** A batch of fixes to how a scene
  is previewed, saved and read: **Try it** now previews the keys in the unsaved draft
  (not only the last saved scene) and a 0-hit key is flagged independently of any
  type warning, so the acknowledgement checkbox can no longer disappear; new scenes
  get a random id so renaming one frees the name, and renaming onto an existing name
  is refused; a raw DBAPI driver error (a SQLite timeout, a bad column) on one alias
  or weak lookup no longer fails the whole trace; a weak target must name a table in
  the scene; an alias-only scene with no join reports its rows; weak matching pushes
  its `eq` / `same-day` / `within-minutes` condition into a bound SQL query so a late
  target row is not missed by a Python-side filter; stage status/amount/time are read
  from the full result row rather than the six-column sample; a refused or failed step
  reads **not run** / **failed** instead of "0 rows"; the agent-facing renderer prints
  stages, weak matches, refused queries and outside tables without ever echoing the
  traced value; removing a scene member clears the stages and keys that named it and
  removing a business key leaves weak links intact. Old `scenes/*.json` still load
  unchanged; checks are strict on save only.
- **The self-test no longer reads this machine's DBeaver.** Its DBeaver check pointed
  the scan at the real `%APPDATA%\DBeaverData`, so deleting the sample connection in
  the editor turned `npm test` red for a reason that had nothing to do with the code.
  The suite now writes a throwaway DBeaver home (a workspace with one SQLite
  connection) and hands it to `createHost` as `dbeaverRoots`; the scan and the import
  route use those roots when they get them, and fall back to the real ones otherwise.
- **A table outside `public` is found by name.** A datasource that does not pin a
  schema used to send every single-table read to `search_path`, so on openGauss a
  table in `sales` came back as "does not exist" while the relation graph insisted
  it was there — which also made `feedback_relation` report `indexed: null` and
  `trace_by_key` fail its entry probe. The name is now resolved against the
  catalogue when exactly one schema holds it; an ambiguous name keeps the old
  behaviour rather than reading the wrong table.
- **A self-referencing edge is walked in both directions.** `_incident` used one
  `if/elif`, so a table appearing on both sides of its own edge (`parent_id ->
  ticket.id`) only reported the `from` half: every parent/child hierarchy could be
  climbed or descended, never both. Both halves are reported now.
- **A column of a composite key is not unique on its own.** `mine_relations` read
  every key column as a candidate parent, so `ledger(account_no, seq)` looked
  unique on `account_no` and a clear ledger→account join was dropped as "both
  unique". Only a single-column key counts.
- **The depth cap is reported once, and only for what it hid.** A graph with a cycle
  (`order_item → sales_order → order_item`) puts every step at the cap, so the walk
  emitted one `depth_limit` warning per table it could have reached — five lines each
  naming a table already on screen, with nothing to act on. The cap is now collected
  during the walk and reported once, naming only the tables the walk never read.

## [1.0.0] - 2026-11-19

### Added

- **Outside MCP clients reach the audit log.** A client pointed straight at the
  HTTP endpoint (VS Code, Cursor…) never passes through the Host, so its calls left
  no line in `logs/audit.jsonl` — the very calls you would most want a record of.
  The Python server now writes the log itself, in the shape the panel already parses
  (no result rows, SQL cut to 2000 characters, rotating to `audit.1.jsonl` at
  512 KiB). Each process writes only for itself: the Host keeps recording the stdio
  child's calls, the HTTP child records its own, so one call still yields one line
  and the agent's trail is unchanged.

- **The audit line says who made the call.** A shared HTTP endpoint is reached by
  the agent, the panel and whatever outside client you pointed at it, and the log
  could not tell them apart. Every entry now carries `client`: the Host stamps
  `dsh-agent` for the calls it drives on the agent's behalf and `panel` for its own
  probes, and the HTTP child stamps the name the MCP client announced at connect
  time (`Cursor 0.44.0`, `unnamed client` when it announced nothing). A line written
  outside any request has no `client` key. The panel shows the caller next to the
  tool name, with the meaning on hover.

- **`describe_table` answers the join questions, and `list_relations` answers them
  for a whole schema.** Knowing the columns is not enough to write a correct join:
  the model also needs what each column points at, which columns are indexed, what
  the team calls the table, and roughly how big it is. `describe_table` now returns
  `foreignKeys`, `indexes` (name, columns, unique), the table and per-column
  `comment`, and `rowEstimate` — the planner's number, not a `count(*)`. The new
  `list_relations` returns every foreign key in one schema as flat rows
  `{table, column, refTable, refColumn, name}`, so a multi-table query costs one call
  instead of one describe per table. Anything the engine or the grants cannot answer
  comes back as `[]` or `null` rather than failing the call, and an Oracle table
  created with a quoted lower-case name now resolves: the catalog is asked which
  spelling it stores instead of folding the name to upper case.

- **A statement deadline, and reads that stop fetching early.** `connect_timeout` was
  the only bound on a call, so a runaway query could occupy the child until the server
  gave up, and a `SELECT` over a large table pulled the whole result set into memory
  before `max_rows` trimmed the output. Every statement now carries a deadline —
  `DB_MCP_STATEMENT_TIMEOUT_MS`, default 30 s, `0` to disable — pushed down to the
  engine (`statement_timeout` on PostgreSQL/openGauss, `max_execution_time` on MySQL,
  `call_timeout` on Oracle, a progress handler on SQLite), and a timeout comes back as
  `code: "timeout"` with a hint saying how to change it. Reads run on a server-side
  cursor (psycopg named cursor, PyMySQL `SSCursor`) and stop at `max_rows + 1`; writes
  keep the ordinary cursor. MySQL applies its limit to `SELECT` only, which the
  reference states.

- **`execute_sql` takes `full_text`.** The long-text setting decides the default, but
  a single call can now ask for the whole value: `full_text: true` skips both the
  fragment summary and the 4000-character cap, for the case where the model is about
  to write that value somewhere else and half of it is worse than none.

- **Long text in query results is summarised before it reaches the model.** A new
  "Long text in results" setting on the Context optimisation card picks how cell
  values are rendered into the model context: `Fragment (head+tail)` keeps the first
  and last 50 characters of every cell longer than 200 characters and marks how much
  was cut, `Full value` passes the whole value through. The policy applies in the
  render step, so the underlying rows are never thrown away — the model just stops
  being flooded by walls of text. Binary/blob cells are untouched (they were already
  compressed to a size tag).

- **A ticked block of sources drags as one.** Grab the handle of any checked row
  and the whole selection travels together, keeping its own order, and lands above
  or below the row it was dropped on. Dropping on a group moves all of them.

- **Conversation limits are visible and removable on the data source list.** The
  limits an agent sets through `session_scope` are written by the agent and were
  otherwise permanent — the panel had no way to show or lift one. A _Conversation
  limits_ card now sits under the source list, next to the global write switch: both
  answer who may touch which data. It gives every conversation a remove button and
  the whole set a "Clear all", and a conversation that is disposed or archived loses
  its limit automatically, so the list cannot grow forever. With no limit in place the
  card stays and says so, rather than hiding a feature that only appears once the agent
  has already used it. The card is a three-column table — conversation id, name, data
  sources — open by default, because an id, a title
  and a set of sources are three different kinds of thing and columns read across far
  better than a run-on line; the header sticks while the box scrolls. Each row names
  the conversation when the host knows its title and always shows the full id beside
  it — the id is what the file keys on, so abbreviating it made two conversations look
  alike. Archiving parks the limit instead of deleting it, and unarchiving hands it
  back: a limit you set on purpose should survive a trip through the archive. Removing
  one by hand forgets the parked copy as well, so an unarchive cannot resurrect
  something you deleted.

### Changed

- **The TLS section says where a trust root has to come from.** `verify-ca` and
  `verify-full` were documented as "chain checked", which reads as if the plugin does
  the checking with something it holds. It does not: there is no `sslCa` key, so libpq
  looks for `root.crt` in `%APPDATA%\postgresql` (Windows) or `~/.postgresql`, and
  PyMySQL uses the system trust store. With no such file the connection is refused
  rather than downgraded, and `verify-full` compares the certificate name against the
  configured `host` — so a container reached as `127.0.0.1` fails a certificate issued
  for its name. Both facts are now in `docs/reference.md#sslmode` and
  `docs/safety.md#tls`, and the MySQL deadline note says outright that
  `max_execution_time` does not interrupt a statement that is merely waiting.

- **The conversation-limit card left the Tools tab.** It had been folded in under the
  tool list, where a setting that only the agent writes is the last thing anyone looks
  for. It now lives on the _Data source list_ tab with the global write switch, since
  both answer the same question — who may touch which data — and the Tools tab is back
  to being about tools.

- **The Context optimisation card collects the three output settings.** The row
  counts and the long-text setting are not per-tool decisions, so they no longer hang
  off the tool rows — where one number box sat far from the name it belonged to and
  the policy select trailed the end of the list. The Tools tab now has one card with
  the sample-row default, the query-row maximum and the long-text setting, one setting
  per line, each with a sentence saying what it does.

- **The global write switch moved out of diagnostics.** It lived in the Runtime tab
  among read-only facts, so the one control on that page read as another line of
  diagnostics. It now sits in the data source list's title row, right after the group
  box — the same row as the sources whose writes it governs — and the Runtime tab is
  pure information again. Its label reads **Global write** / **Global read-only**
  instead of "writes allowed" / "writes blocked", so the switch says what it switches
  rather than describing a state in passing.

- **Emptying a group deletes it.** Deleting the last source in a group removes the
  group too, instead of leaving behind an empty section nobody created. A group that
  was already empty before the delete survives — that one is a drop target the user
  made on purpose, and the two cases are told apart by whether the group held a
  source at the time of the delete.

### Fixed

- **`sslMode` was stored and never used.** The DBeaver importer copied the field
  into the source config, and both connection paths ignored it: a source that said
  `require` still connected in plaintext, which is the kind of failure nobody sees.
  PostgreSQL now gets `sslmode` and MySQL gets an `ssl` context; the two engines
  spell the levels differently and either spelling is accepted on either engine.
  Unset keeps the driver's own default, so nothing changes for an existing source.
  openGauss still skips certificate verification — that limitation is now written
  down in [docs/safety.md](docs/safety.md#tls) instead of being implicit.

- **MySQL `disable` did not disable TLS.** PyMySQL 2.x negotiates TLS on its own
  whenever the server offers it, so "pass no `ssl` argument" left the connection
  encrypted: a source marked `disable` still came up with `Ssl_cipher` set. The
  driver only refuses TLS when it is told `ssl_disabled=True`, which is what the
  plugin now passes for `disable`, `disabled` and `allow`. `prefer` and an unset
  field keep the driver default — opportunistic TLS, which is what `prefer` means
  on this engine.

- **A DBeaver connection behind an SSH tunnel was imported as if it were local.**
  DBeaver keeps the tunnel in `configuration.handlers` and writes the tunnel's
  _local_ end into the connection fields, so the import produced a source pointing
  at `localhost` — it failed, or worse, reached an unrelated local server while the
  panel said the import succeeded. The importer now reads `handlers` first and
  reports the entry as not importable, naming the handler it found. Proxy handlers
  are treated the same way; a handler with `enabled: false` routes nothing and does
  not block.

- **A batch starting with `SELECT` could carry a `DROP TABLE` past the write guard.**
  `ensure_readable` looked only at the first keyword, so `select 1; drop table t` was
  classified as a read, the DDL switch was never consulted, and every statement in
  the batch reached the engine. The guard now splits the call first and refuses a
  batch outright: one statement per call, matching what the tool description has
  always said. Semicolons inside quotes do not split, and a trailing semicolon is
  still one statement.

- **`SET` and `PRAGMA` no longer count as reads by themselves.** Both were in the
  read whitelist, so `pragma journal_mode = wal` or `set default_transaction_read_only
= off` passed on a read-only source. Each engine now has a short list of settings a
  read-only source may change — `search_path` and friends on PostgreSQL, `names` and
  the charset settings on MySQL, the reporting pragmas on SQLite — and anything else
  is treated as a change and refused.

- **A CTE that changes rows was rolled back as if it were a read.** `with gone as
(delete from orders where id = 1 returning id) select * from gone` starts with
  `with`, so it was treated as a read and the surrounding transaction was rolled
  back: the agent was told the write succeeded while the rows stayed put. A CTE whose
  body contains `insert`, `update`, `delete` or `merge` now counts as a write, goes
  through the global switch, the read-only flag and the DDL check, and is committed
  on a writable source.

- **`EXPLAIN ANALYZE` of a write was treated as a read.** A bare `EXPLAIN` only
  plans, but `EXPLAIN ANALYZE` runs the statement it wraps — including a `DELETE`.
  The inner statement now decides.

## [0.9.10] - 2026-11-16

### Fixed

- **The writable switch on a data-source row can be flipped again.** 0.9.9
  re-posted the state a source was already in: clicking a read-only row sent
  `readOnly: true` and clicking a writable one sent `readOnly: false`, so the
  switch looked dead and the banner claimed the source had just become
  read-only. The switch is checked for "writable" while the API takes a
  `readOnly` flag, so the value posted has to be the opposite of the stored
  one. Both directions are now pinned by a unit test.

## [0.9.9] - 2026-11-16

### Changed

- **The writable-schemas allow list is gone.** A writable source may write to every
  schema its login can see; the per-source choice is now just the DDL switch. The
  gates drop from four to three: the global write switch, the per-source
  `readOnly` flag, and `allowDdl`. `server/writes.py` no longer resolves a
  statement's target schema, a save body that still sends `writableSchemas` is
  accepted but the key is not stored, and registries carrying the legacy
  `schemas` or `writableSchemas` keys have them dropped on mount.
- **DDL is a switch on the row**, beside the writable one — same 36×20 track, not
  a text note or a checkbox. It is disabled while the source is read-only, since
  it only means anything then. The unlock dialog is gone with the list it asked
  for: flipping a row writable is a plain toggle, and the bulk route no longer
  needs a schema answer.

## [0.9.8] - 2026-11-15

### Added

- **DDL is its own permission.** `allowDdl` sits beside `writableSchemas` and is off
  by default: a writable source may still refuse `create` / `alter` / `drop` /
  `truncate` / `rename` / `grant` / `revoke`, and the check runs before the target
  schema is even resolved, so a DDL statement is never half-judged. Omitting the
  field when saving keeps the current value, so a caller that does not know about it
  cannot switch DDL on or off by accident.
- **JetBrains Air** joins the one-click client list, written to
  `~/.jetbrains/mcp/mcp.json`.
- A **Star link** in the panel masthead.

### Changed

- **The panel is called _Data sources_**, in the sidebar entry, the heading, the
  plugin card and the hints the Python server returns. The old name described the
  thing being connected rather than the thing being managed.
- **The row switch is a switch.** Read-only / writable used to be a pill that shared
  its shape with the plain-text notes beside it, so the only way to find the one
  clickable thing on a row was to hover. It is now a track switch; the schema list,
  the DDL state and a broken secret are plain text, and the first pill of the tab bar
  aligns to the page axis instead of hanging outside it.
- **Visual hierarchy across the panel**: cards carry a shadow, buttons gained hover
  and focus states, the primary action is filled rather than outlined, form focus
  rings are visible on the field, notices read as a bar rather than a box, and the
  tabs wrap instead of clipping the last one.
- **Tool rows are tighter**, and each tool has the same switch as a data source. The
  _Tools_ tab now says that its list is DSH-only: a client connected to the HTTP
  endpoint still sees every tool, because the filter lives in the plugin.
- **Audit statements are readable**: each SQL statement sits in its own recessed block
  with a blue left rule (red when the call failed) and scrolls past about a dozen
  lines, instead of reading as another line of grey metadata.
- **Docs split by task**: `docs/guide.md` is the panel walkthrough, and the safety
  rules, the outside-client endpoint and the runtime/troubleshooting material moved to
  `docs/safety.md`, `docs/clients.md` and `docs/runtime.md` (each with a Chinese
  edition). The safety page gains a table saying which rules follow you out of DSH —
  the four gates do, the audit log, the tool list and the conversation-level limit do
  not.
- **Release notes live in this file.** The per-version `docs/release-*.md` pages are
  gone; `node dev/changelog.mjs notes <version>` prints the section a release page is
  built from, and `dev/bump.mjs` refuses to cut a version with nothing under
  `[Unreleased]`.
- **The design log caught up.** `docs/design-notes.md` had stopped at 0.6.5; it now
  describes the state the code is actually in (five drivers including openGauss, the
  four gates, the files under the runtime directory, the nine tools). Per-version
  history lives in this changelog and in `git log`, not in the design notes.

### Fixed

- **The HTTP endpoint restarted when the write switch flips.** `allowWrite` is read by
  the Python child at startup, so flipping it restarted only the stdio child and left
  every outside client on the old answer. The endpoint now restarts on the same port.
- A card with no header no longer renders an empty one: the list card draws its own
  header, and the unused one still took its height plus its margin — thirty pixels of
  nothing above the list.
- The endpoint address and its three controls share one line again, wrapping the
  controls underneath only when the panel is too narrow for both.

## [0.9.7] - 2026-11-14

### Added

- **Passwords are encrypted at rest.** `secrets.json` no longer holds plaintext: each
  source's password is an AES-256-GCM envelope (`v1.<iv>.<tag>.<ciphertext>`), opened
  with a 32-byte `secret.key` created beside it on first use (mode `0600`). The source
  id is the additional authenticated data, so an envelope copied onto another source
  does not decrypt. A runtime directory written by an older build is sealed on the next
  mount. Deleting `secret.key` revokes every stored password at once.
- **Writable schemas.** Turning a source from read-only to writable opens a dialog
  listing the schemas that source actually reports, one checkbox each; nothing is saved
  until at least one is ticked. The list is stored on the source as `writableSchemas`,
  survives a switch back to read-only, and comes back pre-ticked on the next unlock. The
  row shows it only while the source is writable, so a locked row never claims a
  permission that is not in force.
- **Architecture diagrams** in `docs/architecture.drawio` — three pages covering the
  file layout, the code call graph and the runtime picture — with PNG exports for the
  READMEs.

### Changed

- **A write is checked against the chosen schemas.** `server/writes.py` splits each
  statement on `;`, resolves the object it writes to (insert / update / delete / merge /
  truncate / DDL / grant / call, with `create index` resolved through its `on` clause)
  and refuses anything aimed outside the list. A statement whose target cannot be
  worked out is refused rather than guessed at. Reads stay unrestricted. The check runs
  in the Python server, so the panel, the agent and every external MCP client meet the
  same rule.
- The panel lists the schemas of a source from `list_tables`, which now returns them as
  a plain array alongside the tables.
- A source may not be writable with an empty list: both the single save and the bulk
  route refuse it with a `400`.

### Fixed

- A write that returns no result set is committed. psycopg raises "the last operation
  didn't produce records" when such a cursor is iterated, and that exception escaped
  before `connection.commit()`, rolling back a write the server had already applied.
- Long catalog names are readable in the structure browser: a name wider than the rail
  truncates with an ellipsis and keeps its full value in the tooltip, the kind pill
  beside it keeps its width, and a narrow panel stacks the tree above the column list.
- A registry from the earlier allow/deny build is migrated on mount: an `allow` list
  becomes `writableSchemas`, a `deny` list becomes an empty list (inverting "everything
  except these" would grant the whole catalog), and the old key is dropped.

## [0.9.6] - 2026-11-13

### Added

- **Streamable HTTP endpoint** at `http://127.0.0.1:8765/dsh-db-mcp`, started
  automatically with the plugin. The path follows `--path` / `DB_MCP_PATH`, and if 8765
  is taken the next free port is used.
- **Connect tab**: shows the endpoint and its port, starts and stops the service, and
  writes the MCP entry for VS Code, VS Code Insiders, Cursor, Claude Code, Claude
  Desktop and Codex in one click (HTTP for the editor/CLI clients, stdio for Claude
  Desktop and Codex).
- **Tools tab**: lists the nine agent tools with an individual switch, plus a default
  row count for `sample_rows` (20) and `execute_sql` (200). `mcp__db__session_scope` is
  deliberately not switchable — turning it off would strand a limited conversation.
- The Python server accepts `--stdio` / `--http` / `--sse` / `--host` / `--port` /
  `--path`, with `DB_MCP_TRANSPORT`, `DB_MCP_HOST`, `DB_MCP_PORT` and `DB_MCP_PATH` as
  equivalents.

### Changed

- READMEs rewritten around the **import → shared registry → shared MCP server** story,
  each opening with a one-page map of the whole flow, and a new bilingual usage map
  (`asset/usage-guide.en.png`, `usage-guide.zh.png`) with an optional "point another
  agent at the same server" step.
- Docs: a "Connect another agent" chapter, the `/http/*` and `/clients` routes, and the
  runtime requirements — **Node 22.5+** for the in-process SQLite probe, **Python 3.10+**
  for the bundled server (both floors come from the actual dependency metadata).

### Fixed

- The dependency list no longer touches its "Install / repair dependencies" button, and
  the row-count fields are centred on one column.
- "Default row count saved." now actually appears after saving a limit (it was posted as
  a bare string and rendered as an empty banner), and a failed save reports its error.
- The Connect tab only lists clients this platform can configure: VS Code paths resolve
  per OS (`APPDATA`, `~/Library/Application Support`, `~/.config`) and Claude Desktop is
  hidden where it does not exist.
- The client button says **Write config** instead of "Auto-configure" — it writes one
  file on click rather than silently configuring anything.

## [0.9.5] - 2026-11-12

### Added

- A one-page usage map in both READMEs.

### Changed

- The panel composites the active theme's translucent tokens into opaque surfaces, so
  custom and wallpaper themes no longer shine through the cards, and pure black / pure
  white schemes keep a readable three-level depth.

## [0.9.4] - 2026-11-11

### Changed

- The READMEs lead with the **DBeaver import**: point the panel at the connections
  DBeaver already knows, and the shared MCP server does the rest. Manual connection
  entry moved further down.

## [0.9.3] - 2026-11-10

Documentation release.

### Added

- The READMEs show what the plugin looks like: the data source list, the import page and
  the panel as a whole.

### Changed

- The guide spells out the two commands behind the panel's _Install / repair
  dependencies_ button, so a failed environment can be fixed by hand.
- The download badge was removed; the install command is the count that matters.

## [0.9.2] - 2026-11-10

### Fixed

- **openGauss / GaussDB against real clusters**, found while testing a docker container:
  DBeaver entries typed `generic` are recognised by their URL scheme, `$n` placeholders
  bind as expected, `BIN$…` recycle-bin tables are hidden, passwords containing `#`, `?`
  or `/` survive the connection-string parser, and a failed row no longer shows an
  expand arrow with nothing inside it.
- The runtime tab reports the openGauss driver it will actually use.

## [0.9.0] - 2026-11-10

### Added

- **Per-conversation limits.** Ask a conversation to stay on a few sources and it calls
  `mcp__db__session_scope` with those identifiers. `list_datasources` then returns only
  the allowed rows, a call naming another source is refused, a call that omits
  `datasource` uses the single allowed row (or reports the choices), and an inline
  `test_connection` is refused so the list cannot be bypassed. `all: true` lifts the
  limit; no entry, or an empty list, keeps full access.
- The **Runtime** tab lists the conversations that carry a limit. Limits live in
  `sessions.json` (0600) next to `settings.json`.

## [0.8.0] - 2026-11-09

The panel became a connection manager, and a source can only exist once.

### Added

- **Data source list**: a status strip (MCP state, total sources, how many probed
  healthy, which ones failed) with the search box on its right; filter chips on their
  own row (All, one per group, Ungrouped, Only failures); rows carry an engine badge,
  the group label and inline probe results, and a failed row stays red with an
  expandable error block and a **Copy** button.
- **Adding a source**: the form is rebuilt around one connection string — a DSN, a JDBC
  URL, an Oracle TNS / `DESCRIPTION_LIST` descriptor, an openGauss cluster URL or a
  `.db` path fills everything in. Name, group, identifier, engine fields and the
  read-only switch live under **More settings**. **Test** next to **Save** runs the real
  login before anything is written. Connection string, user and password are required
  (SQLite needs only the file) and are marked in red before the first save attempt.
- Drag by the six-dot grip only: onto a group to move, onto the top or bottom half of
  another row to place it before or after. Ungrouped is always a drop target; groups
  fold from a caret and empty groups stay visible.
- The docs check (`npm run test:docs`) validates fenced blocks, table widths, relative
  links and heading anchors in every Markdown file.

### Changed

- **Restart MCP** moved to the _Runtime_ tab, where the process actually lives; probe
  failures stay in the row they belong to instead of repeating in a banner.
- Runtime rows use the same card treatment as audit entries, and audit times carry the
  date on your own clock (the file keeps UTC).
- `package.json` declares `engines.dsh >= 0.2.0-rc.2` so the market can show the host
  requirement.

### Fixed

- One endpoint may exist once: the same host + port + database + user (SQLite: the same
  file) is refused with `409`, naming the row that already holds it. The DBeaver import
  enforces the same rule, including within a single batch.

### Removed

- **Set as default source.** With one list and one shared server the setting had nothing
  left to decide; `isDefault` is still read from an older registry but no longer written.


## [0.7.5] - 2026-11-09

### Added

- **openGauss / GaussDB connect**: their SHA256 authentication is outside what libpq
  negotiates, so the server drives them through `py_opengauss` with a cursor adapter and
  a psycopg fallback for md5 clusters. Multi-node URLs keep every host, and the panel
  shows `h1 +2:30100`.
- The structure view sends the table schema, so tables sharing a name across schemas stop
  colliding, and its tree groups by schema with folding and a filter.
- The DBeaver import pins its action bar, keeps _Import selected_ in it, and filters
  connections by name, host or user.

### Fixed

- An Oracle `DESCRIPTION_LIST` pasted into the create form is recognised, including
  nested `ADDRESS_LIST` entries; the importer already read them.
- Audit rows show the date as well as the time, on your clock.
- The create form requires the connection string, user and password before saving
  (SQLite only needs its file) and marks the empty field in red.
- The structure view no longer repeats the source name under the card header.

## [0.7.1] - 2026-11-08

### Added

- **`docs/guide.zh.md`** (new) — a full Chinese translation of `docs/guide.md`, section
  for section: install and upgrade, the panel tabs, connection strings, the DBeaver
  import, connection tests, groups and bulk actions, the schema browser, the safety
  gates, the audit log, the runtime directory, the Docker test databases and the
  troubleshooting table.

### Changed

- `docs/guide.md` and `docs/guide.zh.md` carry an `English | 中文` switcher at the top.
- `README.zh.md` points its documentation table at `docs/guide.zh.md`; the English index
  lists English documents only.

No behaviour change: `server/`, `src/` and `client.js` are untouched.

## [0.7.0] - 2026-11-08

### Changed

- **Breaking:** `mcp__db__run_query` is now **`mcp__db__execute_sql`**. The tool always
  ran any single statement, and with writes enabled it does `INSERT` / `UPDATE` /
  `DELETE` / `DDL` and returns `affectedRows` — the old name implied SELECT only.
  Prompts that name the old tool need the new name.
- Install commands lost the `@latest` suffix: `dsh plugin --profile desktop add
dsh-db-mcp` already resolves the newest version pnpm's cooldown allows.
- New `docs/guide.md`, `docs/reference.md` and `docs/development.md`; the old
  requirements document became `docs/design-notes.md` (a design log, not user
  documentation). Both READMEs lead with the zero-configuration story and link out.

## [0.6.10] - 2026-11-08

### Changed

- The README leads with the zero-configuration story and splits the manual
  installation steps into their own section.

## [0.6.9] - 2026-11-08

### Fixed

- The Python child process is handed a short environment allowlist instead of the whole
  parent environment.
- The Host's version string stays in step with `package.json`, so the panel and
  `/health` cannot report the previous release.

## [0.6.8] - 2026-11-08

### Added

- Clicking a source's read-only pill flips it, without opening the edit form.

### Fixed

- **Writes are committed on every backend.** MySQL, PostgreSQL and Oracle rolled the
  write back after applying it: the commit branch asked `connection_autocommit(kind)`,
  which only answered true for SQLite. The decision now follows the statement, and a
  write reports `affectedRows`. SQLite commits as well, since `sqlite3.connect` uses a
  legacy implicit transaction.
- Audit timestamps follow the viewer's time zone instead of slicing the stored UTC
  string, and a full local timestamp is available on hover.

### Changed

- The README is rewritten in English with a Chinese translation alongside it.

## [0.6.5] - 2026-11-08

### Added

- Rename a group or a source by double-clicking its name.
- The publish workflow gains a Python toolchain, so the server suites run before a
  release.

## [0.6.4] - 2026-11-08

First published version, and the point this changelog starts from: everything before
it shipped as a single unreleased tree.

### Added

- Nine MCP tools over SQLite, PostgreSQL, MySQL, Oracle and openGauss: `test_connection`,
  `list_datasources`, `list_tables`, `describe_table`, `sample_rows`, `execute_sql`,
  `explain_query`, `get_ddl` and `session_scope`.
- **DBeaver import**: reads the connections DBeaver already knows, including URL-only
  entries and their saved passwords, and skips the ones already configured.
- The panel: masthead with back-to-chat, tabs for sources / runtime / audit, a structure
  browser, groups with drag-and-drop, bulk test and delete, and an audit log.
- Read-only by default; a source becomes writable only when you say so.
- Publishing through npm trusted publishing, so no token lives in the repository.

[Unreleased]: https://github.com/halcyon6669/dsh-db-mcp/compare/v3.7.1...HEAD
[3.7.1]: https://github.com/halcyon6669/dsh-db-mcp/compare/v3.7.0...v3.7.1
[3.7.0]: https://github.com/halcyon6669/dsh-db-mcp/compare/v3.6.0...v3.7.0
[3.6.0]: https://github.com/halcyon6669/dsh-db-mcp/compare/v3.5.0...v3.6.0
[3.5.0]: https://github.com/halcyon6669/dsh-db-mcp/compare/v3.4.0...v3.5.0
[3.4.0]: https://github.com/halcyon6669/dsh-db-mcp/compare/v3.3.0...v3.4.0
[3.3.0]: https://github.com/halcyon6669/dsh-db-mcp/compare/v3.2.0...v3.3.0
[3.2.0]: https://github.com/halcyon6669/dsh-db-mcp/compare/v3.1.0...v3.2.0
[3.1.0]: https://github.com/halcyon6669/dsh-db-mcp/compare/v3.0.0...v3.1.0
[3.0.0]: https://github.com/halcyon6669/dsh-db-mcp/compare/v2.0.1...v3.0.0
[2.0.1]: https://github.com/halcyon6669/dsh-db-mcp/compare/v2.0.0...v2.0.1
[2.0.0]: https://github.com/halcyon6669/dsh-db-mcp/compare/v1.0.0...v2.0.0
[1.0.0]: https://github.com/halcyon6669/dsh-db-mcp/compare/v0.9.10...v1.0.0
[0.9.10]: https://github.com/halcyon6669/dsh-db-mcp/compare/v0.9.9...v0.9.10
[0.9.9]: https://github.com/halcyon6669/dsh-db-mcp/compare/v0.9.8...v0.9.9
[0.9.8]: https://github.com/halcyon6669/dsh-db-mcp/compare/v0.9.7...v0.9.8
[0.9.7]: https://github.com/halcyon6669/dsh-db-mcp/compare/v0.9.6...v0.9.7
[0.9.6]: https://github.com/halcyon6669/dsh-db-mcp/compare/v0.9.5...v0.9.6
[0.9.5]: https://github.com/halcyon6669/dsh-db-mcp/compare/v0.9.4...v0.9.5
[0.9.4]: https://github.com/halcyon6669/dsh-db-mcp/compare/v0.9.3...v0.9.4
[0.9.3]: https://github.com/halcyon6669/dsh-db-mcp/compare/v0.9.2...v0.9.3
[0.9.2]: https://github.com/halcyon6669/dsh-db-mcp/compare/v0.9.0...v0.9.2
[0.9.0]: https://github.com/halcyon6669/dsh-db-mcp/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/halcyon6669/dsh-db-mcp/compare/v0.7.5...v0.8.0
[0.7.5]: https://github.com/halcyon6669/dsh-db-mcp/compare/v0.7.1...v0.7.5
[0.7.1]: https://github.com/halcyon6669/dsh-db-mcp/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/halcyon6669/dsh-db-mcp/compare/v0.6.10...v0.7.0
[0.6.10]: https://github.com/halcyon6669/dsh-db-mcp/compare/v0.6.9...v0.6.10
[0.6.9]: https://github.com/halcyon6669/dsh-db-mcp/compare/v0.6.8...v0.6.9
[0.6.8]: https://github.com/halcyon6669/dsh-db-mcp/compare/v0.6.5...v0.6.8
[0.6.5]: https://github.com/halcyon6669/dsh-db-mcp/compare/v0.6.4...v0.6.5
[0.6.4]: https://github.com/halcyon6669/dsh-db-mcp/releases/tag/v0.6.4
