English | [中文](guide.zh.md)

# Guide

Everything the panel can do, in the order you meet it. The rest is on its own page:

- [safety.md](safety.md) — what may write, where, and which of those rules follow you
  out of DSH
- [clients.md](clients.md) — the HTTP endpoint, the tools list, running the server
  yourself
- [runtime.md](runtime.md) — the files on disk, the Python dependencies, Docker test
  databases, troubleshooting
- [reference.md](reference.md) — the wire protocol and the file formats
- [development.md](development.md) — build, test and release

## The whole path, on one page

You set connections up on the panel side (left); the conversation does the
querying (right). The only hand-off is a data source that exists.

![The path from a DBeaver connection to an answer in chat](../asset/usage-guide.en.png)

## Install and upgrade

`dsh plugin` forwards its arguments to pnpm inside the profile directory, so it
needs `--profile` before the pnpm verb:

```sh
dsh plugin --profile desktop add dsh-db-mcp     # fresh install, desktop app
dsh plugin --profile web add dsh-db-mcp         # the web UI's profile
dsh plugin --profile desktop add dsh-db-mcp@3.4.0     # pin a version
dsh plugin --profile desktop remove dsh-db-mcp         # uninstall
dsh plugin --profile desktop why dsh-db-mcp            # which version is installed
```

`desktop` and `web` ship with DSH; any other name is initialized on first use
(`--profile scratch add dsh-db-mcp`). Check what a profile has with
`dsh plugin --profile desktop list dsh-db-mcp`.

From a source checkout, install the directory instead — the profile then links it,
so edits are live:

```sh
dsh plugin --profile desktop add C:\path\to\dsh-db-mcp
```

Three things to know about upgrades:

- pnpm caches a package's metadata. A version published minutes ago may be
  invisible to the dist-tag; naming the version sidesteps it.
- pnpm holds new releases behind a cooldown (`minimumReleaseAge`, 1440 minutes by
  default) so a freshly published — possibly compromised — version is not resolved
  automatically. Asking for an exact version makes pnpm record that version in
  `minimumReleaseAgeExclude` inside the profile's `pnpm-workspace.yaml`; that is the
  `Added 1 entry to minimumReleaseAgeExclude …` line you will see. Nothing is broken:
  the exclusion is per version and only lets *that* pin through. To be asked instead,
  set `minimumReleaseAgeStrict: true` in the profile's `pnpm-workspace.yaml`; to drop
  stale entries, set `minimumReleaseAgeExcludePrune: true`.
- Upgrading needs either an exact version or a removed lock entry: `add` will not
  move a dependency that still satisfies its existing range.

### Updating from the app

Settings → Plugins upgrades the plugin in place. Two things are worth knowing:

- The server half is imported once at boot, so the new code only runs after you
  restart DSH. The panel picks the update up immediately; the MCP tools do not.
- If the dialog stops at *stop and remove &lt;old version&gt;* with **other
  configurations still use components from this bundle**, the app that is running
  counts as one of those configurations. Restart DSH and update again — in practice
  that is all it takes.
- On Windows the restart also matters for a second reason: a running DSH holds the
  package's files open, so the in-place swap would fail with `EPERM … rename`.

If a restart is not an option, or several profiles kept their own copy, quit DSH
completely and update every profile that already contains the plugin:

```powershell
$profiles = 'desktop', 'web'
foreach ($p in $profiles) {
  $file = "$env:USERPROFILE\.dsh\profiles\$p\package.json"
  if ((Test-Path $file) -and ((Get-Content $file -Raw) -match '"dsh-db-mcp"')) {
    dsh plugin --profile $p add dsh-db-mcp
  }
}
```

If pnpm answers `Already up to date`, name the version to force the move:
`dsh plugin --profile desktop add dsh-db-mcp@3.4.0`.

Nothing you configured is at risk: sources, saved passwords, settings and the audit
log live in `~/.dsh/db-mcp`, outside the package.

If the sidebar entry disappears after a restart, see
[Troubleshooting](runtime.md#troubleshooting).

## The panel

Sidebar → **Data sources**. The masthead carries **‹ Back to chat**, the title,
**Docs**, **Web UI**, **Refresh page**, and the connection
and version pills. Below the masthead, twelve tabs:

| Tab | What it does |
| ---- | ------------ |
| Data source list | the registry: health strip, search, group chips, rows grouped by label, bulk actions, refresh, the global write switch and the conversation-limits card |
| New data source | one connection string, user, password; also used for editing |
| Import from DBeaver | scan, tick, import |
| Connect | the HTTP endpoint and the outside agents it can be written into |
| Runtime | Host facts, tool count, venv and driver versions, a button that opens the docs folder, and *Stalled connects* — connection attempts the server stopped waiting for (running / cumulative) |
| Tools | every tool the Python server publishes, grouped by what it answers, each group with its own switch and a fold arrow (and **Fold all** / **Unfold all** in the card's title row), plus a Context optimisation card (row defaults, long-text setting, statement time limit), and a Catalog and connection limits card (one-table and whole-run refresh budgets, the connection deadline and the retry pause — the last two apply to every tool) |
| Audit log | the whole tool-call log, converted to your time zone: a **search box** matching any text a call left behind (tool, caller, source, table, statement, error — case-insensitive, and `%` / `_` are literal), outcome (all / failed / ok) and client filters that apply to the whole file rather than the page on screen, a failed row drawn in red, a call slower than 500 ms flagged and one over a second flagged harder, **Previous** / **Next** arrows and a numbered strip — first and last page always shown, one page either side of the current one, `…` jumping five — plus a rows-per-page selector (12 / 25 / 50 / 100) and a go-to-page box, over a line that reads "matching N of M calls · page X of Y", and a note when the log has rotated or cannot be read |
| Relations | the join graph: import the declared keys, mine the audited statements, add a join by hand, confirm, reject or withdraw one |
| Scenes | named sets of tables, so one trace stays inside the tables you care about: members, the joins among them, and the members nothing reaches |
| Trace | follow one business key along the joins you trust, step by step, and approve a whole-table scan before it runs |
| SQL | the one page where the statement is yours: tick sources, write one statement, run it on every ticked source, then click a header to sort, type in one box to search every column, and read in the first column which source each merged row came from |
| Share | move a graph — the joins and its scenes — or the data-source list itself to another machine; the graph file carries no passwords, the data-source file carries the saved ones in the clear |

**New data source** and **Import from DBeaver** swap only the card under the tabs —
the masthead and tabs stay put, and every earlier step is still a tab away.

**Web UI** opens the same page on its own port, in a new browser tab — the whole
area instead of the side panel, with no DSH around it. It exists only inside DSH:
standalone, the page already is that, so the button is not drawn. The host starts
the server on the first click and hands back the address (a second click reopens
the same one rather than starting a duplicate), and the server closes itself when
it sits idle.

**Refresh page** sits to the right of **Web UI** (and to the right of **Docs**
in the standalone page). It reloads the browser page without calling the Host
or interrupting running database work, so re-reading saved settings and
DBeaver connections and groups needs only this button. It is available both
inside DSH and in the standalone page.

The list opens with a status strip: whether the MCP bridge is up, the total number of
sources, how many probed healthy, and which ones failed (with their names), with the
search box on the right of that first row. Filter chips —
**All**, one chip per group, **Ungrouped** and **Only failures** — take the second
row. The box matches the name,
identifier, host, kind and the last probe message; chips and the box narrow the list
together, and a failed source keeps its red row and an expandable **Error details**
block either way.

The list header stays pinned while the rows scroll, so the search, filter chips and
group state cannot be lost half way down a registry. On its right, before the
selection count and **Refresh**, **Fold all** and **Unfold all** fold every group
the filters currently show or open the whole list again. Both act on the same
collapsed-group set as each group's own arrow.

When a stored configuration cannot work as written — no database name, an unknown
type, a port that is not a port, Oracle without a service name or a SID, a password
that can no longer be decrypted — a banner above the list says so on the first paint,
before anyone presses **Test**: `⚠ 2 configuration problems`, each line naming the
source and the field. Clicking a name opens that source for editing, and the same
sentence is repeated on its row. A failed last probe is a warning, not an error: it
stays on its own row and is not repeated in the banner.

The global write switch sits in the list card's title row, immediately after the group
box and its **Add** button: the switch is a decision about the sources listed under it,
so it stays on the same row as them rather than in the diagnostics page.

Under each source's connection target sits its identifier as a chip labelled **ID**:
that is the value every MCP tool takes as its `datasource` argument, so it is shown as
a handle of its own rather than buried at the end of the target line. Click the chip
to copy the bare identifier and paste it into chat ("query the `chinook` source"), or
hover it to see the full value when it is too long for the row.

## Adding a source

The form is as small as DBeaver's connection dialog: **connection string**, **user**,
**password** (with a *save password* box). The string field is marked *smart parsing*
and fills type, host, port, database/service, name and identifier as you paste. The
derived values only appear under **More settings** — name, group and identifier in one
row, then the engine, the connection fields and the read-only switch.

The paste box is the fast path, not a second required field. A source is complete as
soon as its structured fields say where to connect — the file for SQLite, the host and
the database for everything else — so typing straight into **More settings** works,
and **Test** judges the same thing **Save** does. What is still refused is a form that
says nowhere: saving with nothing filled in stops at the form, marks the first empty
field in red and leaves your typing alone. User and password follow the engine: SQLite
takes neither, and the others can keep a stored password (editing a source may leave
it empty). **Test** sits next to **Save** and runs the login without saving anything,
reporting the result above the buttons.

A password the paste box filled in belongs to the connection it came from. Move the
target — paste another string, or type another user, host or database into the fields
below — and the box empties itself and says why, instead of offering to save one
account's secret under another account's name. What you typed is yours and is left
alone, and emptying the box by hand stops the form from touching it again.

One endpoint may exist only once: the same host, port, database and user (SQLite: the
same file) cannot be added twice. A second attempt comes back as `409` and names the
row that already holds it, so the agent never sees two indistinguishable sources. The
import screen enforces the same rule. Reusing an identifier that is already taken is
a different case, and a sharper one: saving under it *and* pointing it somewhere else
is refused with `409 would_overwrite`, so the page asks before replacing a source
rather than quietly changing what an existing one connects to. Renaming a source, a
new password or a flipped read-only switch keep the target and need no confirmation.

The footer repeats where a saved source goes: it is live in the panel at once and
registered with the local MCP server, so the agent can use it without a restart.

Accepted shapes — a DSN, a JDBC URL, an Oracle TNS descriptor, a JDBC thin
descriptor, or a bare database file:

```
postgresql://alice:secret@db.example.com:6543/orders?sslmode=require
jdbc:postgresql://localhost:5432/appdb
mysql://root:pw@127.0.0.1:3306/shop?charset=utf8mb4
jdbc:mariadb://10.0.0.5:3307/legacy
oracle://system:oracle@localhost:1521/XEPDB1
jdbc:oracle:thin:@//ora:1521/ORCLPDB1        # service name
jdbc:oracle:thin:@ora:1521:ORCL              # SID
(DESCRIPTION=(ADDRESS=(HOST=tns-host)(PORT=1522))(CONNECT_DATA=(SERVICE_NAME=svc1)))
jdbc:oracle:thin:@(DESCRIPTION_LIST=(DESCRIPTION=(ADDRESS_LIST=(ADDRESS=(PROTOCOL=TCP)(HOST=rac-1)(PORT=1521)))(CONNECT_DATA=(SERVICE_NAME=ORCLPDB1))))
jdbc:opengauss://h1:30100,h2:30100,h3:30100/demo?targetServerType=master
opengauss://dts_user@h1,h2,h3:30100/aaa
jdbc:tdsql-mysql:direct://10.0.0.1:15263,10.0.0.2:15263,10.0.0.3:15263/shop?useSSL=false&characterEncoding=UTF-8
jdbc:sqlite:C:\data\app.db
sqlite:///C:/data/chinook.db
C:\data\app.db
/var/lib/app.sqlite3
```

A port written once at the end of a node list belongs to the whole cluster:
`h1,h2,h3:30100` means all three listen on 30100, so the probe and the driver
both use that port for every node instead of falling back to 5432. A single
well-known port is not special-cased the other way — write it on a node when
only that node uses it.

A JDBC URL may carry a vendor sub-protocol between `jdbc:` and the scheme, as
TDSQL does with `jdbc:tdsql-mysql:direct://`. The family word decides the engine
(`mysql`, `postgres`, `gauss`, `oracle`, `sqlite`), the flavour word is ignored,
so `tdsql-mysql`, `tdsql` or `mariadb` all land on MySQL and keep their node list
and query options. `useSSL=false` becomes the `disable` TLS mode, and
`characterEncoding` becomes the charset.

A password found inside the URL is sent once and then only stored; it is never
echoed back. URL separators inside a password are fine too: `#`, `?` and `/`
survive, and `#` works both literally and as `%23`. `id` is immutable once
created — rename the *display name* instead (double-click the name on a row).

openGauss and GaussDB are their own kind: their SHA256 authentication is outside
what libpq negotiates, so the server talks to them with the pure-Python
`py_opengauss` driver (installed with the other Python dependencies) and falls
back to psycopg only for clusters that still use md5. Paste the cluster URL and
every node is kept, in order — the panel shows `h1 +2:30100`. On a cluster with
standbys, a source you can write to is pinned to the primary: after connecting,
the server asks the node `SELECT pg_is_in_recovery()` and moves on if it answers
true, so an `INSERT` cannot land on a read-only replica. `targetServerType=master`
in a ported JDBC URL is accepted but has no effect — `py_opengauss` ignores it,
which is exactly why the role is checked after the handshake. A read-only source
keeps the first node that answers, standby included, so reads spread over the
cluster. The structure page leaves out the `BIN$…` tables a cluster keeps in its
recycle bin.

MySQL, MariaDB and TDSQL clusters are supported the same way: the connection is
tried on each node in turn, the first node that answers serves the session, and a
failure names every node it tried. The Test button reports `1/2 nodes reachable`
when only part of the list answers, because a cluster with one live node is still
usable.

## Importing from DBeaver

The importer looks for `.dbeaver\data-sources.json` in every project folder under
`%APPDATA%\DBeaverData\workspace*\` (for example `workspace6\General\` and
`workspace6\ORACLE\`), plus the legacy `General` and Linux/macOS layouts. When a
project's sibling `credentials-config.json` exists it is
decrypted with DBeaver's built-in key (AES-128-CBC, zero IV, 16-byte prefix — see
[Tatsh/dbeaver-creds](https://github.com/Tatsh/dbeaver-creds)). Ticked entries are
copied into the registry, their passwords into `secrets.json`.

The import list follows DBeaver's Navigator tree. Each workspace file shows its
folders in declared order and nested by folder path, including empty folders and
older files that only record a parent link. A connection sits in the folder named
by its `folder` path; one without a folder stays at the top level. Every folder
heading has its own checkbox: it ticks all importable connections in that folder
and its subfolders, clears only those rows when clicked again, and shows a dash
when some are ticked. Already-added and unmappable rows, and rows hidden by the
search filter, are never counted. The arrow folds or unfolds a branch without
changing the selection.

Every connection row can be renamed on the import page with **Rename** or by
double-clicking its name. Enter or **Save** writes the trimmed name back to that
connection's DBeaver `data-sources.json`, so DBeaver shows the new name too; the
file's indentation, line endings and BOM stay intact, and other connections and
folders are left alone. Names are required and at most 64 characters; a rename
changes only the name, never the target, saved password or an already-imported
source. Importing the connection afterwards derives its **identifier** from the
new name (renaming `Old name` to `New name` imports it as `new-name` instead of
`old-name`). If DBeaver is running, let it reload the workspace after the file
changes so its cached copy does not overwrite the new name.

A few details make real DBeaver workspaces work:

- Connections created through the driver dialog often carry only a JDBC URL
  (`configurationType: URL`) with no `database` field and no `user`. The importer
  parses the URL for whatever the form fields omit and takes the user from the
  decrypted credentials.
- openGauss/GaussDB entries added with a driver jar are filed as `generic` in
  `data-sources.json`; the importer recognises them from the `jdbc:opengauss:` /
  `jdbc:gaussdb:` scheme instead of reporting `unsupported provider: generic`.
- A connection already configured is not offered twice. Sources are identified by
  kind + host + port + database/service/SID + user (SQLite by file path); a match
  comes back as `alreadyImported`, the checkbox is disabled and the row says
  *already added as …*. Calling the import route directly does not bypass this: the
  entry lands in `skipped` instead.
- The list has a filter box (name, host or user) and a bar pinned to the top of the
  view, so *Import selected* stays in reach however long the workspace is.

A workspace that never saved passwords is fine: the connection is imported with an
empty password and the row shows **no password**. Fill it in once and it stays.

## Testing a connection

**Test** performs a real login: SQLite is opened read-only through `node:sqlite`,
the other engines go through the Python drivers, which authenticate and run
`select 1` (Oracle: `select 1 from dual`). The row then shows the banner, the user
and database, and how long the login took:

```
Oracle AI Database 26ai Free Release 23.26.3.0.0 · DEMO@FREEPDB1 · select 1 from dual ok
PostgreSQL 15.19 · demo@demo · select version() ok
MySQL 8.0.46 · demo@%@demo · select version() ok
```

Wrong passwords now surface the driver's own message (`ORA-01017`, `DPY-6005`,
`password authentication failed`) instead of "port reachable". An unsaved form can
be tested too. When the Python server cannot start, the probe degrades to a TCP
check and says so.

A failing row keeps the message inline — expand it with `⌄` for the raw driver
text, or press **Copy** to put the whole report on the clipboard:

```
datasource: mysql
id: mysql
kind: mysql
target: 127.0.0.1:3306/demo
at: 2026-11-09 21:41:06 UTC+08:00
error: MySQL connection failed: (2003, "Can't connect to MySQL server on '127.0.0.1' …")
plugin: dsh-db-mcp 3.4.0
```

The panel does not repeat probe failures in the banner above the tabs — that strip
is for panel operations such as saving, deleting or installing dependencies.

## Groups and bulk actions

Every source carries an optional **group** label, editable under *More settings*.

- **Create** — type a name in **New group**.
- **Rename** — double-click the group name; **delete** drops the label from its
  members.
- **Collapse** — the triangle next to the group name folds the section; an empty group
  stays visible as a drop target. **Fold all** and **Unfold all** in the pinned list
  header do the same for every listed group at once. The collapsed set is remembered
  by group name and shared with the SQL source picker.
- **Disappearing groups** — delete the last source in a group and the group goes with
  it, rather than leaving an empty section you never created. A group that was already
  empty before the delete is different: you made it as a drop target, so it stays.
- **Move** — drag a source row onto a group, or onto **Ungrouped** to clear it.
- **Move several** — tick the rows first, then drag any one of them: the whole ticked
  block travels together and lands in one piece.
- **Reorder** — drag a row onto another row: the top half of the target puts it before,
  the bottom half after. Dropping across groups re-groups and repositions in one go.
- **Rename a source** — double-click its name; the id never changes.
- **Select** — each group header has a select-all box, so grouped sources join bulk
  work exactly like loose ones. A row itself is selected by its checkbox (the row body
  no longer toggles, so double-click stays free for renaming).
- **Select all** — the button in the list header takes everything the search box and
  the filter chip left on screen, and its label counts those rows; press it again to
  clear. With nothing narrowed it is every source. Hidden rows are never dragged in,
  so a search never quietly widens a bulk action.

With a selection made, the bulk bar can test, flip read-only, move into a group, or
delete (two-step confirmation).

## Structure browser

**Structure** on a source row opens a read-only view: tables and views on the left,
columns of the selected table on the right (name, type, nullability, default,
primary-key marker). Tables are grouped by schema and every group starts shut: the
rail's job on arrival is to list the schemas, and a catalogue can hold more tables
than anyone wants to scroll past. What you open is remembered for that source, so
the next visit starts where this one ended; **Collapse all** and **Expand all**
move the whole tree at once, and expand-all only opens the groups the filter left
on screen. The filter box above the tree matches table names and schema names. The
selected table's column grid has a filter of its own above it, matching column names
and types; it is separate from the tree filter, and choosing another table clears it,
so a table with hundreds of columns can be narrowed without hiding the table you are
choosing next. The
controller sends the table's schema along with its name, so two tables with the
same name in different schemas stay distinct. It is served by `GET /schema`,
which only forwards `list_tables` / `describe_table` to the MCP server — the page
cannot run SQL, and it writes no row data. What it reads of the catalogue it keeps,
which is what the SQL page's completion draws its table names from. The header row
keeps the way back to the
list, the connection target and the same identifier chip, so the handle the agent
needs is in view while you read the tables.

One reply carries at most 500 tables. A database with more than that is cut, and
the tree still shows every schema the catalog named: a schema whose tables all
fell past the cut keeps its header and says so, and typing its name in the filter
finds it. The header counts the tables you can see against the total the server
reported (`Showing 500 of 1 204 tables…`), so a shortened list never looks like a
small database. MySQL and Oracle used to be asked for one schema only — the
database you connected to, or the account you connected as — which made every
other schema look absent; both now list what the account may read, and naming a
schema in the source configuration still narrows the listing to it.

Catalog names can outrun the rail — GaussDB alone has views like
`global_plancache_status`. A long name truncates with an ellipsis and keeps its
full value in the tooltip; the kind pill beside it keeps its width. When the
panel is too narrow for two columns, the tree moves above the column list instead
of squeezing the names.

Below the tree there is nothing to switch: reads are never limited by schema, and
neither are writes on a source that is not read-only. The only per-source choice is
whether it may change the shape of the database — see
*[DDL](safety.md#ddl)*.

## Running one statement on several sources

The **SQL** tab is the one page that runs a statement you wrote, and it exists for the
question that spans shards: the same schema on several databases, one query each. Tick
the sources in the list — **Tick all** and **Tick none** are there for the wide case,
and the button stays disabled until at least one is ticked, because there is no "all
sources" default that could run somewhere you did not mean. With a long registry, the
box under those two buttons narrows the list to the sources whose name, identifier,
group, type or connection target contains what you type — each is drawn on the row or
its heading — so a hit always points at something you can see. It does not read the
probe status, because the picker leaves that line out — and the two buttons then act on
the rows you can see: **Tick all** adds every one of them, **Tick none** drops every one
of them, and a source the search is hiding keeps whatever it had. Between **Tick all**
and **Tick none** and the rows, the sources sit in the same named groups, order and
headings as on the Data sources page, with **Ungrouped** last and a row count on each
heading. The arrow on a group heading folds that group's rows; the collapsed state is
the Data sources page's own set, keyed by group name, so folding a group on either
page folds it on the other and it stays that way across a refresh. **Fold all** and
**Unfold all** in the Data sources header therefore move this picker too. A group
title can also be renamed by double-clicking it: an input opens in place, Enter or
Save writes the name, Escape or Cancel discards the edit, and every page shows the
same renamed group. This picker offers folding and renaming only, never group
deletion. A search
that leaves a group with no matching row hides that heading; a source's row no
longer repeats its group, because the heading already says it. Each picker row is the
Data sources card itself: the engine badge, name, connection target and copyable
identifier chip look and behave the same, and dragging and double-click rename still
work, but the trailing test, schema, edit and delete buttons are left off. The
writable and DDL switches and the probe status belong to the
Data sources page and are left off here too; the row checkbox is this page's tick, separate
from the Data sources page selection. A registry with no named groups at all keeps the
plain single list, with no empty heading. Type the statement in the
box, set **rows per source** below it if 2000 is not what you want — that number caps
each source's list, it is not a cap on the merged table — and press **Run on the ticked
sources**. It is the page's one filled control, and `Ctrl+Enter` inside the box does
the same run without leaving the keyboard (`Cmd+Enter` on macOS).

Read the answer in two passes. First the blocks, one per source, each in its own frame:
its id, how many rows came back or how many it changed, how long it took, and on a
failure the error where that source is — a shard that refused does not turn the others
into an error. A list that was cut at the row cap says `(truncated)` after its count, so
a short answer does not read as the whole one. With several answers the blocks can get
long — five failures, each with a paragraph from its driver, push the merged table off
the screen — so **Fold all** and **Unfold all** beside **Run** fold the blocks, and each
block has an arrow of its own. The pair is there
before the first run too, as soon as two sources are ticked: it counts what could be
folded, not what happens to be answered on screen, so it does not disappear in the state
where nothing is answered yet (and stays visible, both buttons held, when a run came back
with no block at all). A folded block
keeps the line that tells it apart (the id, the
time, and the headline count) and drops the sentence and the table under it. Then the
merged table, which stacks every
source whose columns line up and is labelled `partial` when it is not the whole answer (a
source failed, one list was cut at the row cap, or the merged rows themselves hit their
cap — and when the merge cut rows of its own, the count it was cut from is printed beside
the number left). Click a column header to sort by that column — once for ascending, again
for descending, a third time to go back to the order the sources were stacked — and type
into the search box above the table to narrow it to the rows where any column contains
what you typed. Both are done in
the browser over rows already on screen, so neither asks the sources again, and a new
result starts with neither. When the merged rows came from more than one source, the
first column names the source each row came from, and it is pinned to the left edge so
it stays in view while the rest of a wide row scrolls sideways. The header row stays
above a tall result while the rows scroll under it, and a wide table has one horizontal
scrollbar between the header and the rows that moves both together. After a screenful
of rows a **Back to top** button appears at the bottom right; in a narrow panel the
table grows with the page instead of scrolling in a box of its own. When there is no table at all the page
says **No merged table** and gives the reason, which is usually drift: the shards did not
return the same columns. If you ticked more than one source and the statement changes
data, a checkbox appears first — *I know these sources share no transaction* — and the
run is refused until it is ticked, because each shard commits on its own and a failure
leaves the rest changed with nothing to roll them back.

One thing the page cannot do for you: it is not a distributed query. A `limit` in the
statement applies per shard, and `count(*)` comes back as one count per source, so a
total has to be added up outside the merge. See
*[multi-source runs](reference.md#multi-source-runs)* for the whole contract.

### Typing the statement

The box completes as you type. After `from stock_` it offers table names out of the
catalogue the panel has already cached; after `from stock_move sm where sm.` it offers
that table's columns, with their types. Table names cost no connection at all: the cache
they come from is a file the Structure view left behind. A column list does have to be
read from the database, and that read starts as soon as a table in scope has its whole
name in the box — `from stock_move` is enough, the `sm.` is not what triggers it — after
which it is remembered for as long as the page is open. A
table found in more than one source is one row that names them, the way the merged
table's provenance column does, so the list does not look doubled.

The list is drawn under the box rather than at the caret, so it never covers the line
being typed. `↑`/`↓` move, `Enter` or `Tab` accepts, `Esc` closes, and `Ctrl+Space`
opens it where nothing else would — which is also the way back to a list you dismissed
a moment ago; the next keystroke or click clears that override, so the list goes back to
following what you type. While a candidate is showing `Enter` accepts instead of
inserting a newline and `Tab` accepts instead of moving the focus on. A list holding
only a note has nothing to accept: there `Enter` still inserts a newline and the arrows
do nothing.

Completion covers the ticked sources only, so the list cannot offer a table the run
would not reach; finishing the statement closes it.

A table whose columns cannot be read says so in the list and offers a retry; the note
names the source it is asking about, though the button itself just says retry. A source
with nothing cached is read by the page itself: ticking it starts one metadata read of
its tables, the list says while that read is in flight, and the table names appear when
it lands. If the read fails the note says why and offers a retry. None of these is an
empty list, because an empty list says "there is nothing to complete", which would be a
different and wrong answer. A source with more tables than completion covers says how
far it got rather than quietly stopping. The failed-read notes come with a retry, and
retries are buttons: a reader driving the page from the keyboard cannot take them.

## The relations page

The **Relations** page shows the join graph of one data source and the ways to fill
it: **Import foreign keys** reads the catalog, **Mine the log** reads the statements
already audited, and **Add a join** records one the catalog does not declare.

The list under the toolbar is read two different ways. The four status filters —
all, pending, confirmed, broken — narrow it and each one prints its own count, so
the size of the graph is visible without opening every row. Next to them, the
search box looks inside the rows: a table name, a column, a `where` condition, the
edge id, or one of the `file:line` places an edge carries. Both apply together, and
a search that matches nothing says so rather than showing the filter's empty state.
Edges are laid out two to a row on a wide panel and one to a row when it is narrow,
which is what makes a graph of fifty joins readable in one screenful.

A confirmed edge is not a dead end. Its row carries **Withdraw confirmation** beside
its record, and pressing it puts the edge back to **pending** — the status a
confirmation was given from. The record keeps the withdrawal as its own line, so the
history still says what happened, and the confirmation count starts again from zero:
an edge that was trusted has to earn that height back from fresh measurements rather
than inherit it. Nothing was measured differently by the mistake, so the cost line
and the timings stay as they were. Pending rows carry **Confirm** again, which is all
"undo" needs to be.

## Sharing a graph

The **Share** page moves a whole graph — the joins and all the scenes of one data
source — to another machine as a single JSON file. It carries no passwords,
connection details or result rows, so it is safe to paste into a ticket. The
second card on the same page moves the data-source list instead, and that file is
a different thing: see [Sharing data sources](#sharing-data-sources).

- **Export a bundle** downloads that JSON. The count line tells you how many
  joins and scenes went in.
- To import, press **Choose a file…** and pick the bundle someone sent. Then press
  **Preview changes** first. Nothing is written at this step. The preview shows the
  bundle fingerprint (a short hash of its endpoints, so you can tell whether it
  describes the same set of tables), any joins whose condition differs from the
  local one or is missing locally, and keys that point at tables your catalogue no
  longer has. Those conditions are *not* adopted, and those keys are marked stale.
- **How to import join status** has two choices: *use the sender status (when the
  catalog allows)* — the default — or *make every join pending*. **Trust is
  never inherited; a confirmation is only a reference.** The preview checks each
  edge against your local cached catalog only — it opens no connection and reads
  no data. A join whose table or column is missing, whose column types are
  incompatible, or that cannot be checked because there is no cached catalog is
  lowered to **pending** no matter what the sender claimed; a missing table or
  column is also marked stale. Only when the catalog agrees does a sender
  `confirmed`/`trusted` arrive as `confirmed` (never `trusted`) with its
  confirmation count reset to zero — it still needs three local confirmations
  before a walk follows it. The preview lists every lowered join and the reason
  (missing table / missing column / incompatible types / catalog not checked /
  two schemas disagree / cached directory is old), and says how old the cached
  directory is.
- **Refresh directory** refreshes the cached table/column catalog. It is the only
  action here that opens a connection, and it reads metadata only — never row
  data. It reads exactly the tables the chosen bundle mentions, not "the first
  five hundred", and tries the case variants an engine may insist on. Three
  outcomes are reported apart: tables read, tables that really are gone, and
  tables it never got to (timed out or failed) — a table it never reached is
  *unknown*, so the preview says "not checked" instead of calling the join
  missing. A refresh gives up after 5 seconds on one table and 60 seconds on the
  whole run; both numbers are editable on the Tools page (they are saved to
  `settings.json`, so they survive a restart). It also reports how long the reads
  took — p50, p95 and the slowest table — which is what you look at the first
  time you point it at a real database instead of guessing. The cache is also
  filled as you browse tables and relations
  elsewhere, and each table keeps its own read time, so a partial read cannot
  make an old table look fresh. A cache older than seven days is treated as
  stale: the preview still works, but it warns you to refresh first and lowers
  any status it would have lifted. You can always continue with an old cache;
  the warning is a hint, not a block.
- **Schema** can be named next to the refresh button; leave it blank to use the
  schema the data source is configured with. The directory is cached per schema,
  and the preview looks in the configured schema first, then in any other schema
  cached for that source — if two of them disagree about a column's type, the
  join is lowered as *ambiguous* rather than guessed.
- **Import for real** applies the previewed plan atomically under a lock: it
  re-reads the current graph first, so a change between preview and import is
  detected and you are asked to preview again. Every join imported this way gets
  source `imported`. Scene ids are regenerated, so an import cannot overwrite one
  of your scenes by id.
- If the bundle was not what you wanted, **Undo this import** removes exactly the
  joins and scenes that import added and leaves everything else alone.

## Sharing data sources

The second card on the **Share** page moves the data-source list itself — the
hosts, ports, database names and read-only flags, together with the passwords
this machine has saved. Those passwords travel **in the clear**: no passphrase is
typed and no section of the file is sealed. Treat the file the way you would treat
a password, because that is what it carries. It is configuration distribution: an
HTTP endpoint already shares the same live registry with MCP clients at runtime; a
file copies the settings to another machine.

- **Export the list** downloads a `dsh-db-mcp/datasources` JSON file with its own
  fingerprint. The fingerprint covers the endpoints and accounts, not the graph
  edges, so a graph bundle cannot be mistaken for a datasource bundle. Each source
  carries its saved password on its own entry; one whose saved password no longer
  decrypts on this machine simply has none to give, and the file still lists the
  rest. Tick the sources under **Or tick the ones this file should carry** first
  and the file holds only those; tick nothing and it holds the whole list, as
  before. A search box beside **Tick all** narrows that list, and both tick
  buttons act on the rows on screen — narrowing to three sources and pressing
  **Tick all** ticks three, leaving the rest of the list as it was. The list itself
  uses the same grouped cards as the Data sources page and the SQL picker:
  **Ungrouped** comes last, each heading's arrow and **Fold all** / **Unfold all**
  share the same collapsed set keyed by group name, and double-clicking a named
  group title renames it in place. As in the SQL picker, there is no group-delete
  button here; rows keep only their pick checkbox and card. Each group heading also
  has a select-all checkbox that changes only that group's visible rows, never the
  registry. Which sources the export carries is still decided by this independent
  tick set.
- To import, press **Choose a datasource file…**, then **Preview changes**. The
  preview is read-only: it matches sources by endpoint and account (names do not
  matter), reports how many would be added, updated or left unchanged, and says
  which sources the file brought a password for rather than printing it. A file
  sealed by an older version of this plugin cannot be opened here at all — it
  answers that it is locked — and nothing about it touches the registry.
- **Import for real** applies the preview under a lock. If the file changed since
  the preview, the import is refused and you must preview again. A password that
  came with the file is saved on this machine, sealed like any other, so the
  imported source connects without typing it. A password this machine already
  holds is kept unless the endpoint moved — the old one belonged to the old
  endpoint — and only the sources still without one are listed for you to fill in.

## Scenes

A scene is a name for a set of tables — "order to cash" — so a walk can be scoped to
the tables you mean without narrowing the relation graph itself. **Scenes** in the tab
bar opens the list for the selected source: name and table count on the left, the
scene on the right. The list scrolls on its own, so a hundred scenes do not stretch
the page.

The right-hand pane edits the set:

- **Name and note** are edited in place and written when you press **Save**. A scene
  is not saved until then, so a rename can be abandoned.
- **Members** are added from the source's own catalogue with a search box, and each
  one can be removed. A scene needs at least one table.
- **Joins between members** are listed as `a.col → b.col` with their status; pressing
  one opens the Relations page on that edge. Only `confirmed` and `trusted` joins with
  both ends inside the scene are listed — a join that leaves the scene says nothing
  about how its members relate.
- **Members with no confirmed join** get their own group, each with **Add a connection**
  that opens the Relations form with that table filled in. The group disappears when
  every member is connected. The group also tells the two cases apart: a table with no
  confirmed join at all, and one whose joins all lead *out* of the scene — the latter
  offers **Add {table} to the scene**, which writes the membership list only, never an
  edge. Opening **Add a connection** also offers up to five target columns from other
  members, matched by name and a compatible type from the catalogue and labelled
  `table.column` with the reason "same column name"; choosing one fills the relation
  form, where saving still creates a *pending* edge. Where no column matches, the plain
  form is still one click away. The join is written to the relation graph, never to the
  scene: deleting a scene deletes the name and the table list and leaves every edge
  where it was — the confirmation says so before it happens.
- **Stages** are edited under the members: one row per stage with its name, its member
  table, its locate kind and up to four display columns. A business key and a weak link
  both name a stage, so this is where those pickers get their choices — without a stage
  there is nothing for a weak link to start from. Removing a stage also removes the weak
  links that named it, so no row is left pointing at a stage that no longer exists. The
  host accepts at most 50 stages, four display columns each.

The same set is what `trace_by_key` accepts as `scene`; a walk then stays inside those
tables and reports every table it could not enter under `outside`. An agent can read a
scene before it queries: `list_scenes` returns each scene's `edges`, `isolated` and
`costly` members, so the shape of the set is visible without guessing — `costly` names
the joins in the scene that would read a whole table, read off the facts already on
disk, so opening a scene costs nothing.

A scene can also describe **stages** — the order a person follows the business in,
such as order → lines → payment → shipment. Save `stages` through `save_scene`, each
with a name, a member table, a locate kind (`edge` / `alias` / `weak`), up to four
display columns, an optional status column with a value→word `statusLabels` map, and
optional amount and time columns. On the Trace tab the **scene dropdown is the only
scope control**: pick *Whole graph* for a free walk over every table, or pick a scene
to walk only within its tables. The reading follows the scope — select a scene that
declares stages and a walk is read as one row per stage in that order: the row shows
the hit count and the stage's own status, amount and time; a stage the walk never
reached is a grey *not found* placeholder, so the broken link is visible; SQL, bound
values, timing and the edge stay folded in the row's `⋯` menu. Feedback buttons appear
only where a decision is needed — a pending edge, an unusually wide fanout or a step
with no rows; confirmed steps just read clean. Only a scene with stages gets a small
**By stage / As graph** switch, for reading the same walk as the usual left-to-right
graph; a scene without stages, and the whole graph, have only the graph reading, so
there is no switch there.

A join that would read a whole table is not run on its own: the step stops and lists
itself under **steps that need your say-so**, with the table and column, the catalog's
row estimate and why it was refused. Every refused step lands in that one list with a
checkbox, so five expensive hops need one answer rather than five separate runs. Only
the smallest table is ticked for you; tick the others you are willing to pay for and
press the button, and only those scans run — the rest still stop. The `⋯` menu keeps a
per-step button for the same thing. An approved scan still obeys the statement timeout
and the row cap; if it times out, the step is marked unfinished instead of being shown
as no rows. On the Scenes page, a scene whose joins include such a table says so up
front (**joins here that would read a whole table: N**) — read off the join facts, so
looking at a scene never queries anything.

### Business keys and weak links

Not every business term is a column name, and not every link is a join. The editor
has two blocks for that.

**Business keys** name a term once and say which column carries it in each member
table — `流水号` may be `order_no` here and `order_id` there. Add a key, pick a column
per table (leave a table empty when it does not carry the key), and mark one key as
the **input** key: that is where the value you type into the Trace tab goes. A stage
whose locate kind is `alias` is then reached through that key, with no join at all —
which is how a table gets read when the graph has no edge to it yet.

**Try it** runs the keys against the live catalogue with a value you supply, before
the scene is saved — including keys you have only typed into the draft. Each key shows
its column, type, hit count, a few real values and how long it took; a key that finds
nothing is highlighted (even when it also has a type warning), and Save asks you to
tick a box before storing it. A value a column cannot hold (a word into a numeric key)
is reported rather than guessed at, and a column that has since left the catalogue is
marked stale.

**Weak links** describe a match that is worth showing but not worth walking: same
day, or within N minutes, between a column on one stage and a column on another
table. A weak row appears under the stage rows in a dashed style with the rule it
matched on, and is never counted as a step, never seeds the walk and never writes an
edge. It exists so the reader sees the plausible link and can make the join real on
the Relations page if it is one.
