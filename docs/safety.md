English | [中文](safety.zh.md)

# Safety

What may write, and which of those rules still hold when the caller is not DSH.

The short version: every rule that decides *whether a statement may touch the
database* is enforced in the Python server, so it covers the panel, the DSH agent and
every outside MCP client alike. The one that keys off a DSH conversation — the
per-conversation limit — stops at DSH's edge. The audit log no longer does: the
process that ran the call writes the line, and names the client it served.

## Safety switches

Three independent gates decide whether a statement may write:

1. **Global switch** — `allowWrite` in `<runtime>/settings.json`, toggled in the
   *Data source list* tab, in the list card's title row right after the group box.
   Off by default; while off every write is refused with `user_error` and a hint
   pointing at the switch. The file is the authority: `DB_MCP_ALLOW_WRITE=0` forces
   read-only no matter what it says, while `DB_MCP_ALLOW_WRITE=1` is only a fallback
   when the file is missing or has no `allowWrite` field. A corrupt or unreadable
   file is treated as no permission.
2. **Per-source flag** — `readOnly` on the source, on by default. A switch on the
   row flips it in one click, and the word beside the switch says which way it is
   set. Apart from that switch and the DDL one below it, everything on the row (a
   broken secret, the probe result) is plain text, so the things that can be
   operated are the things that look operable.
3. **DDL** — `allowDdl` on the source, off by default, and its own switch right
   beside the writable one. Writing rows and changing the shape of the database are
   different decisions: a source that is happy to take an `insert` may still be one
   whose tables belong to somebody else. While it is off, `create`, `alter`, `drop`,
   `truncate`, `rename`, `grant` and `revoke` are refused before they reach the
   database; `insert`, `update` and `delete` are unaffected. The switch only means
   anything while the source is writable, so a read-only row does not show it at
   all — a control that can never be used is noise on the row.

A writable source may write to every schema its login can see — there is no
per-schema allow list any more. The remaining boundary is the database itself: a
login that can write `hr.employees` can still do it over any other client. For a
hard limit, give the source a narrower `GRANT` as well.

**A permission belongs to the connection it was granted for**, exactly like a
password does. Pointing a source at another engine, host, port, database **or
user** — the username counts, because another account is another login — makes
both stored decisions inapplicable, so `POST /datasources/save` forces
`readOnly=true` and `allowDdl=false` itself, whatever the request carried. The
answer says so (`permissions: { reset: true, readOnly: true, allowDdl: false }`)
and the panel, the standalone page and the command line all print it. Renaming a
source or typing a new password for the same connection is not a target change and
leaves both flags alone. Turning them back on is a deliberate act afterwards, and
on the standalone page it needs the same typed word as any other widening.

The Python server re-reads the global flag out of `settings.json` on every call, so the
switch in the panel is in force for the next statement without restarting anything —
including in a process DSH does not own. Read-only is enforced again at the driver where
the engine allows it (`mode=ro` for SQLite, `default_transaction_read_only` for
PostgreSQL, `SET SESSION TRANSACTION READ ONLY` for MySQL).

## Which rules follow you out of DSH

The three gates live in the Python server, which is the process that actually opens the
connection. DSH never sees the SQL of an outside client, so nothing that lives only in
the host half can apply to one. That line is the whole table:

| Rule | Enforced in | DSH agent | Outside MCP client |
| --- | --- | --- | --- |
| Global write switch (`allowWrite`) | Python, re-read from `settings.json` on every call | yes | yes — no restart needed, the next call sees it |
| `readOnly` per source | Python, re-read from the registry on every call | yes | yes |
| `allowDdl` | Python, before the target schema is even resolved | yes | yes |
| Per-conversation limit (`mcp__db__session_scope`) | Host, keyed by the DSH conversation id | yes | no — an outside client has no conversation to key off |
| Audit log | Python, one line per call from the process that ran it | yes | yes — the HTTP child and the stdio child an outside client starts both write the same file, and name the client that connected |
| Row-count defaults (`sample_rows`, `execute_sql` in the panel) | Host injects them for the agent; Python re-reads the same file as its own default | yes | yes — the server applies the same number when the caller names none |
| Rows switched off on the *Tools* tab | Host, filtered when the tools are registered | yes | no — the Python server still publishes every tool |
| Passwords leaving in an exported list | Host, and only when `plaintext` is asked for explicitly | yes — the *Share* tab's button asks for it | no — exporting is not a tool, so no MCP client can request one |

One consequence worth knowing: turning a tool off on the *Tools* tab trims what the
model can see. It does not take the capability away: an outside client can still call
that tool, and so can the panel's own `/mcp/call` route.

The panel — in DSH, and the standalone page `dsh-db-mcp ui` serves — is another way into
the same three gates. The standalone page adds one thing of its own: turning a permission
**on** — the global switch, a source's read-only flag, its DDL switch — needs the
confirmation word typed into the page first, and the doors that can do it are a fixed
list. Read that for what it is: it stops the ordinary accident and the stray click, not a
program running as the same user, which can write `settings.json` itself. The state, the
file and the enforcement are identical either way — the gate is the file, not the prompt.
The command line has no permission commands any more, so there is no third front end that
could disagree.

Nothing above needs a restart to take effect. The panel writes `settings.json`, and each
Python process reads its switches out of that file per call, so a client that was already
running — including one DSH never started and therefore cannot replace — sees the new
answer on its next statement.

## DDL

Reads stay unrestricted: the agent can look at every schema the login can see, and a
writable source can write to all of them too. The only remaining per-source choice is
whether it may change the shape of the database.

The DDL switch on a row turns it on in one click. It means what it says —
`create`, `alter`, `drop`, `truncate`, `rename`, `grant` and `revoke` are refused on
a source that has not opted in, before the statement reaches the database. `insert`,
`update` and `delete` keep working either way. The same switch appears in **Edit** →
**More settings** as *Allow DDL*, so the row and the form always agree.

The guard runs in the Python server, which means it covers the agent, the HTTP
endpoint and the panel alike:

- Every statement in a batch is checked; a leading `--` comment or a `;` does not
  hide one.
- Reads (`select`, `with`, `show`, `explain`, …) always pass.
- `insert`, `update` and `delete` pass on a writable source.
- A statement that changes the shape of the database is refused unless the source
  allows DDL; `truncate` counts, because it empties a table just as thoroughly as
  `drop` would.

This is a guard, not a grant. It keeps the agent from changing a schema it was not
given permission to change, but the real boundary stays in the database. For a hard
limit, give the source a narrower `GRANT` as well.

Stored passwords are encrypted at rest. `secrets.json` holds an AES-256-GCM
envelope per source and the key lives beside it in `secret.key` (mode `0600`,
created on first use). A copy of `secrets.json` alone — a backup, a sync folder, a
file pasted into an issue — no longer carries any password, and an envelope moved
onto another source fails to decrypt instead of handing back the wrong one.
Anything running as your user can still read both files, so the panel tells you
when a stored password cannot be decrypted (*stored password unreadable* on the
row) and asks you to type it again. Deleting `secret.key` makes every stored
password unreadable at once, which is the fastest way to revoke them all.

## Exporting the list

The rule above — a password is never returned by an HTTP route — has exactly one
exception, and it is one you have to ask for. **Export the list** on the *Share*
page writes a datasource bundle whose entries carry their saved passwords in the
clear. There is no passphrase box: an earlier version sealed them into a vault at
the end of the file, which only moved the problem, since the passphrase then had
to travel in the same message as the file. The file is now exactly one thing —
the configuration, passwords included — and the page says so where the passphrase
box used to be. Treat it the way you treat a password, because that is what it
carries.

What keeps that from being a hole:

- **It is a second, explicit choice on the request.** `POST /datasources/export`
  takes `plaintext: true`; the panel sends it, and nothing else does. `GET
  /datasources/export` — no body, no switches — is unchanged and still returns the
  settings with no password on any entry. So does `POST` without the flag. A file
  sealed by an older version is still recognised on import and answered with
  "this file is locked" rather than being read as empty.
- **Exporting is not a tool.** No MCP client can ask for one: the agent has no
  `export_datasources` to call, so this is a button in a page a person is looking
  at, not a capability the model can reach on its own.
- **The page never renders a password.** The bundle is written by the Host and
  downloaded; the preview after a file is chosen says which sources the file
  brought a password for, without printing it, and an import reports those ids in
  `withPassword` the same way.
- **What arrives is sealed on the way in.** A password that came with the file is
  written through `writeSecrets`, so it lands in `secrets.json` as an AES-256-GCM
  envelope like any other. A working local password is kept unless the endpoint
  moved — the old one belonged to the old endpoint and cannot open the new one.

The bundle's own fingerprint covers the endpoints and accounts, not the relation
graph, so a graph bundle and a datasource bundle cannot be mistaken for one
another, and an import refuses a file that changed since the preview.

## The SQL page

The **SQL** tab is the one page where the statement is yours, so it is worth being
precise about what guards it. It is not a second path with looser rules: the page posts
to one route, the route forwards a fixed list of fields to `execute_sql_many`, and that
tool checks the statement in the Python server before a connection opens. The three
switches apply exactly as they do in the conversation — the global write switch, the
target source's `readOnly` flag, and `allowDdl` for a statement that changes a schema —
because it is the same code path, not a parallel one. The panel cannot talk the server
out of any of them.

Two things about that page do differ from the rest of the panel, and both are
deliberate. The first is that the write happens on more than one database at once. There
is no cross-database transaction to lean on: one shard can commit what another refuses,
and nothing rolls the committed half back. That is why a changing statement across
several sources is refused until the caller sets `confirm_no_transaction: true`, and
why the answer carries `partial` when a write landed on some sources and failed on
others. If you see that flag, the databases are in different states and someone has to
reconcile them by hand — the panel will not, and cannot.

The second is the consent checkbox itself. It is not a gate the server trusts, and it
would be a mistake to read it as one: it is a checkbox the *caller* sets, and any client
of the tool can set the same field. The server's rule is narrower and more honest than
"a human agreed" — a changing statement on more than one named source does not run
without that field, and the field is otherwise ignored. What the box buys is that the
page cannot make that call by accident; what it does not buy is proof that a person
looked. On a single source there is no box at all, because the source's own switches are
the whole decision.

None of this reaches the other pages. **Trace**, **Scenes** and **Relations** still build
their statements server-side from the graph, and the structure browser still forwards
only `list_tables` and `describe_table` — nothing there became a free-text box.

## Limiting one conversation

A conversation can be narrowed to a subset of sources. Ask the assistant in plain
words — *"in this conversation only use pg-demo and oracle-demo"* — and it calls the
`mcp__db__session_scope` tool with those identifiers. Nothing new to fill in, no file
to edit; the identifiers are the ones the list shows under each name.

While a limit is saved for that conversation:

- `list_datasources` only returns the allowed rows;
- a call that names another source is refused with `user_error`, and the refusal
  leaves an audit line like any other failure — `code: "user_error"`;
- a call that leaves `datasource` out either uses the single allowed source or
  reports which identifiers are available;
- `test_connection` cannot be used with an inline connection string, because that
  would go around the list.

Say *"stop limiting this conversation"* (or call the tool with `all: true`) and the
limit is removed. Conversations with no saved limit keep access to every source, and
the *Conversation limits* card on the *Data source list* tab lists the conversations
that are limited, with a remove button per conversation, a "Clear all", and an automatic
removal when a conversation is disposed or archived, so the list cannot grow without
bound. Archiving is not deletion: the limit is parked in
the same file and handed back when the conversation is unarchived, because a limit you
set on purpose should survive a trip through the archive. Removing a limit by hand
forgets the parked copy too, so an unarchive cannot bring back something you deleted.
The card is always there, saying "no conversation is limited" when the list is empty.
It is a three-column table — conversation id, name, data sources — open by default,
because an id, a title and a set of sources are three different kinds of thing, and
columns read across far better than a line of run-on text. The header sticks while the
box scrolls, so a long list never pushes the page around.
Each row shows the conversation's title when the host knows it, and the full id beside
it — the id is what the file keys on, so it is never abbreviated. The limit is a
per-conversation convenience, not a security boundary: the files under the runtime
directory stay readable by your account.

## TLS

`sslMode` on a source decides what the driver negotiates; the mapping is in
[reference.md](reference.md#sslmode). Three things are worth knowing before relying on
it:

- **openGauss does not verify certificates.** The driver's TLS entry point is
  shimmed (Python 3.12 removed `ssl.wrap_socket`), and the shim runs with
  `CERT_NONE`, so a connection to an openGauss server is encrypted but not
  authenticated: a machine in the middle can present any certificate. Keep those
  servers on a network you control, or put TLS termination in front of them.
- **The verifying levels need a trust root the plugin cannot configure.** There is no
  `sslCa` key, so `verify-ca` and `verify-full` fall back to the driver's own lookup:
  `root.crt` in `%APPDATA%\postgresql` (Windows) or `~/.postgresql` (elsewhere) for
  libpq, the system trust store for PyMySQL. With no such file the connection is
  refused with *root certificate file … does not exist or is not readable* — it does
  not fall back to an unverified connection. `verify-full` also compares the
  certificate name with the configured `host`, so reach a container by name rather
  than by `127.0.0.1`, or stay at `verify-ca`.
- **A DBeaver connection that needs an SSH tunnel is not imported.** DBeaver keeps
  the tunnel in `configuration.handlers` and writes the tunnel's local end into the
  connection fields, so importing one would create a source pointing at `localhost`.
  The import list shows such entries with the reason and no checkbox. The same goes
  for proxy handlers. If you need those connections, publish the database endpoint
  another way and add it by hand.

## Resource limits

A runaway query is the failure mode that looks like a hang rather than an error, so
two bounds sit on every call:

- **A statement deadline.** `statementTimeoutMs` in `settings.json` (default 30000 ms, `0`
  turns it off), which the panel edits in seconds and `DB_MCP_STATEMENT_TIMEOUT_MS` can pin for
  a whole deployment, is pushed to the engine itself — `statement_timeout` on PostgreSQL and
  openGauss, `max_execution_time` on MySQL, `call_timeout` on Oracle, a progress
  handler on SQLite. The engine, not the plugin, stops the work, so the connection
  stays usable afterwards. MySQL applies it to `SELECT` only; a long `UPDATE` there
  still runs to completion. A timeout comes back as `code: "timeout"` with a hint
  naming the variable, which is the signal for the agent to narrow the query rather
  than retry it. The same number bounds the Host's own budget for the call — the limit
  plus fifteen seconds, or none when it is `0` — so the engine reports the timeout instead
  of DSH cutting the call off first. What that costs is worth knowing: openGauss 5.0.0
  stores the value and then never interrupts a running statement (measured: a 32 s sleep
  and a 900M-row count both ran to completion with the limit at 1.5 s), so on that engine
  the Host budget is the only real bound.
- **A server-side cursor for reads.** Without one, the driver pulls the whole result
  set into memory before `max_rows` trims the output, so a `SELECT` over a large
  table could exhaust the child process while returning 200 rows. Reads now use a
  psycopg named cursor or a PyMySQL `SSCursor` and stop fetching at `max_rows + 1`;
  writes keep the ordinary cursor because a named one cannot run DDL.

Both are about the child process, not about permissions: they bound what a
well-behaved call can cost, and they do not replace the write switch or the DDL
opt-in.

## Audit log

Every MCP tool call appends one JSON line to `<runtime>/logs/audit.jsonl` (0600):
time, tool, caller, source, duration, row count, the SQL truncated to 2000
characters, and the error when it failed. A multi-source call carries a `sources`
array rather than a single `datasource`, and its row count is the merged one (the
sum, when every source reported one). Result rows are never logged. The file
rotates to `audit.<k>.jsonl` at 512 KiB — `audit.1.jsonl` first, then `audit.2.jsonl`
and so on, so older history is kept rather than replaced. `auditRetentionSegments`
(default `0`, meaning keep forever) is how many of those segments are kept, and
logging can be switched off with `auditLog: false`.

The statement is kept as it was written, literals included — no redaction, on
either side of the wire. That is deliberate: a line has to be enough to
reconstruct the call, and the values in a predicate are usually the part someone
looks for afterwards. It also means whatever a caller typed into a `where` reaches
the file, so **treat `logs/audit.jsonl` as a sensitive file** the way you would a
query log. Bound values, passwords and result rows are still never written.

The line is written by the Python process that ran the call, not by the Host. That
matters for outside clients: a VS Code or Cursor pointed straight at the HTTP
endpoint never passes through the Host, and neither does the stdio process one of
those clients starts itself, so a Host-side wrapper could not see either. Each
process writes only for itself — the Host records its own stdio child's calls, the
HTTP child and a client-spawned stdio child record theirs — so one call still
leaves exactly one line.

`client` names the caller, which is how a shared endpoint stays attributable: the
Host writes `dsh-agent` for what the agent asked and `panel` for its own probes, and
a Python process writes whatever the MCP client announced at connect time
(`Cursor 0.44.0`, `unnamed client` when it announced nothing). A line with no
`client` key came from a script calling the tool directly, outside any request.

The panel shows the last dozen entries **on your own clock**, date included, so a
call from yesterday is not mistaken for one from an hour ago; the file keeps UTC so
it stays comparable across machines. Each stamp carries the same instant with its
zone in the tooltip.

The statement is the part of an entry you actually came to read, so it gets its own
recessed block under the facts: monospaced, full ink rather than hint grey, with a
rule down the left edge — blue for a call that succeeded, red for one that failed.
Long statements wrap inside that block and scroll past about a dozen lines instead
of pushing the rest of the log off the page.
