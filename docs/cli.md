English | [中文](cli.zh.md)

# Command line, without DSH

The panel is one front end to this package; `dsh-db-mcp` is the other. It talks to
the same `$DSH_HOME/db-mcp` directory, reads and writes the same
`datasources.json`, `secrets.json` and `settings.json`, and encrypts passwords the
same way — so a machine can use either, or both, and nothing needs converting.

This page is for a machine that has **no DSH at all**: Cursor, Claude Code, Codex
CLI and friends. For what an outside client may and may not do, see
[safety.md](safety.md#which-rules-follow-you-out-of-dsh).

## Install

```sh
npm install -g dsh-db-mcp
dsh-db-mcp setup
```

`setup` finds a Python 3.10+ interpreter, creates `$DSH_HOME/db-mcp/.venv` if it is
missing and installs `server/requirements.txt` into it. It prints the interpreter it
picked and the version of each driver; run it again after an upgrade to repair the
venv. If it fails it says whether the venv or the `pip` step was the problem.

`setup` also leaves one launcher on your desktop: `dsh-db-mcp.lnk` on Windows,
`dsh-db-mcp.command` on macOS (double-click opens it in Terminal) and
`dsh-db-mcp.desktop` on Linux (Terminal=true). Double-clicking it opens the
management page the way `ui` does, reading the same runtime directory, including
one given as `--runtime`; closing the terminal window it opened stops the page.
On a machine with no desktop directory, or one where the entry cannot be written,
setup still finishes and says why the launcher was skipped. `--no-shortcut` skips
it on purpose (`dsh-db-mcp setup --no-shortcut`).

A project-local install works too, as long as the launcher can find the package
(see [Where the launcher looks](#where-the-launcher-looks)).

## First run, step by step

What a machine with no DSH and no configuration looks like, in the order the work
happens. Every step is something you can check by eye.

1. **Install and set up.** `npm install -g dsh-db-mcp`, then `dsh-db-mcp setup`. It
   prints the interpreter it picked and a version line per driver, and ends with
   `setup complete`. On a desktop it also leaves one launcher there, whose
   double-click opens the page the way `ui` does. If it fails, it says whether the
   venv or the `pip` step failed.
2. **Open the page.** `dsh-db-mcp ui`. It prints a link with a token after `#` and
   opens the browser. Everything it prints stays on your terminal; the browser gets
   the address, not the token in the address bar — the page moves it into a header
   before it draws anything.
3. **Add a source** on the **New data source** tab, or import one on the **Import**
   tab. A new source arrives read-only; that is the default, not a mistake.
4. **Press Test** on the row. It reports the round trip and the tables it can see.
   A failure names what refused it rather than saying "connection failed".
5. **Turn writes on, if you need them.** Two steps: the global switch in the header,
   then the row's read-only pill. Both ask for a word. Skipping the second leaves the
   source refusing every write, which is the most common confusion here.
6. **Wire the client.** `dsh-db-mcp client-config cursor` (or the **Connect** tab).
   Restart the client if it was already running, then ask it something that needs the
   database.
7. **Check the log.** The **Audit log** tab, or `logs/audit.jsonl`.

If step 6 is the one that fails, the entry is almost always pointing at a package that
is not there — the launcher says which node it looked for and prints the two commands
that fix it. See [Where the launcher looks](#where-the-launcher-looks).

## The commands

| Command | What it does |
| --- | --- |
| `setup` | detect Python, create the venv, install the dependencies, and leave a launcher on the desktop |
| `ui` | open the management page in a browser |
| `mcp` | run the MCP server on stdio |
| `client-config <client>` | write one client's configuration |
| `help` | the same list, on the terminal |

That is the whole command line, on purpose. Data sources are added, tested,
edited, imported and given permissions **in the page** `ui` opens, which reaches
the same code this package already had. A second terminal front end for those
steps meant a second copy of the permission rules, a second place to get the
confirmation gate wrong, and tests that could not prove what the page does — so
the page is the one place they happen, and the commands that used to shadow it
(`add`, `list`, `edit`, `remove`, `test`, `import`, `allow-write`, `read-only`,
`allow-ddl`, `audit`) are no longer commands at all: the terminal answers them the
way it answers any unknown word — `unknown command: <word>`, then this list, exit
code 2.

On Windows the executable is `dsh-db-mcp` under the npm prefix; in a shell that
cannot see the global bin directory, `npx dsh-db-mcp --help` also works for a
one-off look, but see the warning about npx below.

Everything is stored under `--runtime <dir>` when you pass it, otherwise
`$DSH_HOME/db-mcp`, otherwise `~/.dsh/db-mcp`. That is the same directory the plugin
uses, so the file names and permissions in
[runtime.md](runtime.md#runtime-layout) apply unchanged.

Each command takes exactly the words the table shows. One too many is a usage error:
it exits with code 2 before the runtime is opened, so nothing is created, changed or
deleted, and the message tells you how many words the command takes. The surplus word
itself is never printed back, because a word in the wrong place may be a password.

## Adding a source

`dsh-db-mcp ui`, then the **New data source** tab. The page asks for the same
things the panel does — engine, host, port, database, user, and a password in a
real password field — and it accepts a pasted connection string, with the same rule
the plugin applies: a password inside one is pulled out of it and sealed, and the
registry keeps only host, port, database and user.

The kinds are `sqlite`, `postgres`, `gauss`, `mysql` and `oracle`; `oracle` wants a
service name or an SID, and SQLite wants a file. **DBeaver** connections can be
imported from the **Import** tab, one or many at a time, and every imported source
arrives read-only.

**A password never travels on a command line.** In the page it is typed into a
password field, which is the only place it is asked for now that no command takes
one. It is sealed into `secrets.json` with the AES-256-GCM envelope and `0600`
permissions, the list reports `stored` rather than ever printing it, and nothing
here needs the plaintext back.

A connection already registered — same kind, hosts, port, database and user — is
refused with the id that already holds it, so adding or importing twice does not
produce a duplicate.

A stored password belongs to the connection it was typed for. Editing the target
and then changing the engine, host, port, database or user drops the stored
password and asks for it again; leaving the field empty saves the new target
without a password rather than sending the old one to a new server. A password
typed during the same save is the one that gets stored.

A target change also resets the permissions, because they were granted for the old
connection: the source is saved as `readOnly=true` with `allowDdl=false`, whatever
the form was showing, and the page says so. The username counts as part of the
target — another account is another login — so changing only the user resets them
too. Getting writes back takes **two** steps on the new connection — allow writes
globally, then clear the source's read-only flag — since the global switch alone
still leaves a read-only source refusing every write. DDL is a third, optional
step: turn it on only if you actually need schema changes.

## Testing

The **Test** button on a row runs the real login through the same Python drivers
the tools use, not just a TCP poke:

```
ok  demo  postgres 127.0.0.1:5432/demo  41ms
connected as demo, 6 table(s) visible
```

A failure reports what refused it. The button means *try now*: it attempts the
connection even when an automatic attempt is being answered from the retry window.

## Permissions

Three gates, the same three the panel shows:

- **the global switch** (`settings.json` → `allowWrite`, off by default),
- **the per-source lock** (`readOnly`, on by default),
- **schema changes** (`allowDdl`, off by default).

Every widening — turning the global switch on, clearing a source's read-only flag,
allowing DDL, or doing either of the last two from the create/edit form — asks for
a word to be typed into the page first. Narrowing needs no word. There is
deliberately no flag or button that skips this: an unattended process that could
flip the switch would make the switch pointless.

The switch is re-read from `settings.json` on every call by whichever Python process
runs the statement, so turning it off is enforced on the **next** call — including in
a client that was started long before, with no restart.

Read [safety.md](safety.md#which-rules-follow-you-out-of-dsh) for what this does and
does not protect against. In one line: the typed confirmation raises the bar for the
common accident; it is not a boundary against a program running as the same user,
which can edit `settings.json` itself.

Changing the switch rewrites `settings.json`, and it touches only the field it owns:
the row limits, the text policy, the trace thresholds, the catalog refresh numbers and
any key this release does not know about all stay as they were. Turning writes on is
not a reset to defaults.

## Connecting a client

```sh
dsh-db-mcp client-config              # list the clients this platform has a file for
dsh-db-mcp client-config cursor       # write it
dsh-db-mcp client-config codex --print   # show it, write nothing
```

`--print` is a true preview: it writes no client file, no launcher and no key, and it
does not even create the runtime directory. Everything it would write is on stdout.

| Client | File |
| --- | --- |
| `vscode` | `%USERPROFILE%\.copilot\mcp-config.json` (or `$COPILOT_HOME`) |
| `cursor` | `~/.cursor/mcp.json` |
| `jetbrains-air` | `~/.jetbrains/mcp/mcp.json` |
| `claude-code` | `~/.claude.json` |
| `claude-desktop` | `%APPDATA%\Claude\claude_desktop_config.json` |
| `codex` | `~/.codex/config.toml` |

The writers are the same ones the panel's **Connect** tab uses, so an existing file
keeps its other entries, its comments and its formatting; only the `dsh-db-mcp` entry
is replaced. Writing twice does not duplicate anything. The standalone page goes
through that same call, so a button there and this command produce the same entry —
including the `install.json` below, which is written before the entry that needs it.

![The Connect tab without DSH](../asset/ui-clients.png)

In standalone mode that tab offers one button per client, **Write stdio**, and says so
in the footer: there is no long-lived process here to host the shared endpoint.

`--http` writes the shared endpoint (`http://127.0.0.1:8765/dsh-db-mcp`) instead of a
stdio entry. That endpoint only exists while DSH runs it, so on a machine without DSH
the stdio form is the useful one.

### What the written entry starts

```json
{
  "command": "node",
  "args": ["<runtime>/dsh-db-mcp-launcher.mjs", "mcp"],
  "env": { "DB_MCP_RUNTIME": "<runtime>" }
}
```

Not a Python path, and not `src/cli.js` under a versioned directory: both would be
frozen at the version that wrote them. (A bare stdio entry without the launcher is
still available to the DSH panel and its `command` is a string — the interpreter path a
probe reported — never the probe's own result record.) The launcher is a small script in the runtime
directory that resolves the installed package **at every start** and then hands over to
`dsh-db-mcp mcp`. It needs `node` on the client's `PATH` — the same Node that ran
`npm install -g`.

### Where the launcher looks

How a package is found depends on how it was installed, and `install.json` records
which of the three it is:

| Recorded mode | What it means | How the launcher resolves it |
| --- | --- | --- |
| `source` | a checkout you edit, or a `file:` install | the recorded directory, always |
| `project` | a dependency in some project's `node_modules` | the recorded directory, always |
| `global` | `npm install -g` | **the running Node's** global directory, every start |

The first two are directories nothing else can rediscover, so the recorded path is the
answer and stays the answer.

A global install is different, because it belongs to whichever Node is current:
`nvm use` moves it, and a path recorded last month names the Node that was current last
month. So for that mode the recorded path is thrown away and the question is asked
again at every start:

1. `DB_MCP_PACKAGE_DIR`, if you set it — a wrong value is an error, not a fallback;
2. `npm root -g` of the Node that is running the launcher, which also honours a custom
   `npm_config_prefix`;
3. `<dir of node.exe>/node_modules`, for a machine with no `npm` on `PATH`;
4. otherwise it stops.

It never falls back to a copy belonging to a different Node. If the current Node has no
package, that is the answer, and the message says so — naming the Node version and its
executable, listing the directories it looked in, and giving the two commands that fix
it:

```
dsh-db-mcp: cannot find dsh-db-mcp for node v24.12.0
(/usr/local/nvm/versions/node/v24.12.0/bin/node).
Looked in:
  /usr/local/nvm/versions/node/v24.12.0/lib/node_modules/dsh-db-mcp
a copy installed for another node version does not count. Install it for this one and
run client-config again:
  npm install -g dsh-db-mcp
  dsh-db-mcp client-config
```

That is the whole point of resolving rather than recording: after an `nvm use` you
either have the package for that Node — and it runs — or you get told, instead of
silently running an older copy that happens to still be on disk.

`npm` is asked through a shell. Spawning `npm.cmd` directly throws `EINVAL` on Windows
since Node's CVE-2024-27980 mitigation, so the old fallback was dead code there.

`setup` and `client-config` rewrite `install.json`; `mcp` never does, because a client
that starts the launcher many times would otherwise race itself on that file.
**An npx cache path is refused** on purpose: `~/.npm/_npx/<hash>` is keyed by a hash and
gets collected, so a config pointing into it breaks after an upgrade or a clean.
`client-config` refuses to write such a path, and the launcher refuses to use one.

That is what makes an upgrade invisible: `npm install -g dsh-db-mcp@latest` replaces
the package in place, the next client start resolves the new copy, and nothing has to
be re-configured. Uninstalling leaves the entry pointing at nothing, which fails
loudly with the message above instead of silently running an old copy; the entry is not
edited for you, because rewriting a config you did not ask it to touch is worse.

## The management page

```sh
dsh-db-mcp ui
dsh-db-mcp ui --port 7788     # a fixed port instead of a random one
```

`ui` serves the same panel the DSH plugin draws, from this package, on a loopback
port — for the case this whole document is about: a machine with an MCP client and no
DSH. It installs nothing on first run; if the Python environment is missing, the
**Runtime** tab has the same `setup` button the plugin has.

![The data source list, running without DSH](../asset/ui-sources.png)

The list is the page: every source with its write and DDL state, a **Test** button per
row, and the group chips above them. Adding, importing from DBeaver, editing and
deleting all happen here — which is why the CLI no longer has a command for any of it.

It needs a terminal, and it says three things there:

```
dsh-db-mcp ui: http://127.0.0.1:7788/#t=eyJ…
runtime: C:\Users\you\.dsh\db-mcp
```

Open that link. **It is good for ten minutes, and it can be opened more than once
while it lasts** — a second tab, or a reload whose stored token was lost, trades the
same ticket again and gets the same session. The token after `#` never reaches the
server in a URL — a fragment is not sent — so the page trades it for a session token
over `POST /ui/session`, wipes it from the address bar, and keeps the session token
in `localStorage` and in an `x-db-mcp-token` header on every request. After ten
minutes the link stops working, whether or not it was used: restart `ui` and open the
new one.

Everything the server answers is checked against that token, GETs included, and the
`Host` header must be exactly `127.0.0.1:<port>`. Requests that change anything also
need an `Origin` header of the same origin — a form post from another site carries one,
so the check is a real one and not a formality.

### What the page cannot do here

The page is the plugin's, but a few of its controls exist only because DSH has agents.
Without DSH they are gone from the page *and* refused by the server, so hiding a button
is not the only thing standing in the way:

| Not available | Why |
| --- | --- |
| the tool switches (**Tools** tab) | they trim what the DSH agent sees; nothing else reads them. Row limits, the long-text policy and the cost budget stay |
| the session **scope** card | it keys off a DSH conversation id |
| starting the shared HTTP endpoint | the plugin starts that for its own agent; standalone there is no long-lived process to host it |
| writing an **http** client entry | same reason — only the launcher-based stdio entry is written |
| setting `disabledTools`, `httpEnabled` or `httpPort` | those are read by DSH, and the runtime directory is shared with it |

Asking for any of them directly gets `404` with `code: "dsh_only"` (or `400` for the
http client entry and for those three settings fields), which is what a page that still
had the button would have got. The settings refusal happens before anything is written,
so a DSH install sharing the directory finds its file untouched.

The **Tools** tab is still there, because the row limits, the long-text policy and the
cost budget are read by the Python server and apply to every client — only the
enable/disable switch is missing:

![The Tools tab without DSH](../asset/ui-tools.png)

### Testing a source

The **Test** button means "try now": it attempts the connection even when the same
source just timed out, where an automatic attempt would be answered from the retry
window with ``… · N 秒后可重试``. That is the same rule the plugin's panel follows —
the pause after a failed connect exists to stop a retrying agent from stacking
attempts, not to stop a person — and in this mode it travels the same way, as the
`manual` flag the host puts on the call.

### Typed words

Five actions widen what the server may do, and in this page each of them asks for a
word to be typed first: turning **global writes** on (`allow-write`), clearing one
source's **read-only** flag (its id), allowing **DDL** on it (its id), doing either of
those from the create/edit form (the same id), and the bulk **Writable** button, which
clears read-only on a whole selection at once (`writable`).

The doors are listed as data in the page source (`POWER_DOORS`), and a prompt whose kind
is not on that list refuses to appear at all, so a new way to hand a database over cannot
be added without being listed — and tested. Narrowing — read-only back on, DDL off,
deleting a source — never asks, because the safe direction needs no accident guard.
Importing from DBeaver does not ask either: every imported source arrives read-only.

This raises the bar against a stray click. It is **not** a security boundary: the page
and the server run as the same user, and anything that user can run can post the same
request. It is there so a database cannot be opened for writes with one careless click.

### Leaving

Ctrl+C, closing the window and 30 minutes of no requests all end the page. The Python
child goes with it — the process is stopped before `ui` returns, and a `SIGKILL` on the
node process leaves nothing behind either, because the server exits when its stdin
closes. One record per runtime directory (`ui.json`) refuses a second `ui`; a record
left by a dead process does not block the next start.

## The audit log

Every MCP tool call writes one line to `$DSH_HOME/db-mcp/logs/audit.jsonl`, whichever
transport ran it — the client's stdio child, the DSH panel, or the page's own
**Test** button. The **Audit log** tab shows the tail, newest first:

```
2026-11-29T04:51:45.513Z  ok    list_datasources        -      cursor 1.2.0
2026-11-29T04:51:40.002Z  ok    execute_sql             demo   cursor 1.2.0
    select id, name from customers limit 5
```

The file is a plain JSON-lines log, so `Get-Content -Tail 20` (or `tail -20`) answers
the same question without the page. A statement is recorded as it was written, cut to
2000 characters, and result rows and bound values are never written — the file answers
*who ran what*, not *what it returned*. Treat it as a sensitive file for that reason.

The `mcp` subcommand sets `DB_MCP_AUDIT=1` in the child itself, so the log works even
if the client's configuration was written by an older version or typed by hand. A
hand-written `python server/main.py` entry without that variable records nothing;
re-run `client-config` to replace it.

## Running the server directly

`dsh-db-mcp mcp` is what the client entry calls, and it is worth knowing what it does:
it resolves the venv, execs `server/main.py --stdio` with stdout untouched, and keeps
stderr for diagnostics. **stdout carries protocol frames and nothing else** — no
banner, no version line. If the venv is missing it says so on stderr and exits
non-zero, rather than emitting anything that would break the handshake.

You can also run `python server/main.py` yourself; it takes `--stdio` (default),
`--http`, `--sse`, `--host`, `--port` and `--path`, as described in
[clients.md](clients.md).

## Windows, macOS and Linux

The same install and the same commands work on all three. What differs:

- the venv interpreter is `.venv/Scripts/python.exe` on Windows and `.venv/bin/python`
  elsewhere — `setup` and `mcp` find the right one themselves;
- the client file paths are the ones in the table above;
- on Windows, `node` must be on the `PATH` of the process that starts the client, since
  the entry runs the launcher with `node` rather than an absolute path.

## Not in the command line

Deliberately left to the panel `ui` opens: everything about data sources — adding,
importing, testing, editing, deleting, and every permission change — plus the relation
graph and scenes, the trace tools, the per-conversation limit (which keys off a DSH
conversation id, so it means nothing outside DSH), the tool switches (they trim what
the DSH agent sees), and the HTTP endpoint — neither the CLI nor the standalone page
opens a listening port other than the page's own, and that one only on loopback.
