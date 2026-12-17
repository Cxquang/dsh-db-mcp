#!/usr/bin/env node
/**
 * dsh-db-mcp — install the server, open the page, wire a client, run MCP.
 *
 * Every operation delegates to the same host implementation the panel uses
 * (see `host.cli` in src/host.js), so there is one copy of the storage format,
 * the encrypted secrets, the probes and the client-config writers. This file
 * only adds a terminal front end: argument parsing, the launcher for the
 * management page, and the MCP stdio handoff.
 *
 * Data sources are added, tested and changed on the page. A terminal front end
 * for those four steps meant a second copy of the permission rules, a second
 * place to get the confirmation gate wrong, and a set of tests that could not
 * prove what the page does — so the page is the one place they happen.
 *
 * Nothing here listens on a port, and the `mcp` subcommand keeps stdout clean
 * for the protocol — diagnostics always go to stderr.
 */
import { createHost, isNpxCache, writeInstallPointer } from "./host.js";
import { createDesktopShortcut } from "./shortcut.js";
import { existsSync, realpathSync } from "node:fs";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_ROOT = fileURLToPath(new URL("..", import.meta.url));

/* --------------------------------------------------------------- terminal */

const stderr = (line = "") => process.stderr.write(`${line}\n`);
const stdout = (line = "") => process.stdout.write(`${line}\n`);

/* ------------------------------------------------------------ arg parsing */

/* Only the flags the surviving commands read. `--password-stdin` and the whole
   family of source flags went with the commands that needed them, and an old
   invocation that still passes one is told the flag is unknown — by name only,
   never by value. */
const FLAGS_WITH_VALUE = new Set(["runtime", "port", "client", "dbeaver"]);

/** Switches that take no value. Anything else is a usage error. */
const FLAGS_SWITCH = new Set(["help", "http", "print", "no-shortcut"]);

/* Which flags each surviving command reads. A flag exists because one command
   needed it, and passing it to another one is a mistake worth stopping: in 2.0.1
   `--port` meant the *database* port for `add`/`edit`/`test` and the page port
   for `ui`, so `client-config cursor --port 5432` looks like it configured
   something and silently does nothing. Documenting the ownership alone would
   leave that trap in place, so a foreign flag is a usage error instead.
   `help` is accepted everywhere: it is the one flag that reads the same in every
   position, and refusing it would only add a special case. */
const FLAGS_PER_COMMAND = {
  setup: new Set(["runtime", "help", "no-shortcut"]),
  ui: new Set(["runtime", "port", "dbeaver", "help"]),
  mcp: new Set(["runtime", "help"]),
  "client-config": new Set(["runtime", "client", "http", "print", "help"]),
  help: new Set(["runtime", "help"]),
};

/** Minimal parser: positional words, `--flag value`, and `--flag` booleans. */
function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      positional.push(token);
      continue;
    }
    const body = token.slice(2);
    const equals = body.indexOf("=");
    const name = equals >= 0 ? body.slice(0, equals) : body;
    if (!FLAGS_WITH_VALUE.has(name) && !FLAGS_SWITCH.has(name)) {
      /* Only the name goes into the error: a mistyped `--password SECRET`
         must never echo the value it was given. */
      fail(`unknown flag: --${name}`, 2);
    }
    if (equals >= 0) {
      if (FLAGS_SWITCH.has(name))
        fail(`--${name} does not take a value`, 2);
      flags[name] = body.slice(equals + 1);
      continue;
    }
    if (FLAGS_WITH_VALUE.has(name)) {
      const next = argv[index + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[name] = next;
        index += 1;
        continue;
      }
    }
    flags[name] = true;
  }
  return { positional, flags };
}

/* ------------------------------------------------------------------ host */

function runtimeDir(flags) {
  if (flags.runtime) return String(flags.runtime);
  if (process.env.DB_MCP_RUNTIME) return process.env.DB_MCP_RUNTIME;
  return join(process.env.DSH_HOME || join(homedir(), ".dsh"), "db-mcp");
}

/** A host instance pinned to this run's runtime directory, with no DSH context. */
function openHost(flags) {
  const dir = runtimeDir(flags);
  return createHost({ dir, packageDir: PACKAGE_ROOT, config: {} });
}

function fail(message, code = 1) {
  stderr(`dsh-db-mcp: ${message}`);
  process.exit(code);
}

/* --------------------------------------------------------------- commands */

async function commandSetup(flags) {
  const host = openHost(flags);
  stderr(`runtime: ${host.cli.dir}`);
  stderr("Detecting Python and installing the server dependencies…");
  // The install spends a minute or more on the network. Printing each line as
  // it arrives is the difference between "it is working" and "it has hung":
  // the reply at the end cannot say anything before it exists.
  const seen = new Set();
  const result = await host.cli.setupPython((line) => {
    if (seen.has(line)) return;
    seen.add(line);
    stderr(line);
  });
  const body = result.body || {};
  for (const step of body.steps || []) {
    stderr(`${step.ok ? "ok  " : "FAIL"} ${step.step}`);
    // The lines were already printed live; only a step that failed without
    // saying anything needs its tail repeated here.
    if (!step.ok && step.output && !seen.has(String(step.output).trim().split(/\r?\n/).pop()))
      stderr(String(step.output).trim());
    if (!step.ok && step.reason) stderr(`because: ${step.reason}`);
  }
  if (!body.ok) {
    const created = (body.steps || []).find((step) => step.step === "create venv");
    const failed = (body.steps || []).find((step) => !step.ok) || {};
    if (created && !created.ok) {
      fail(
        created.reason
          ? `the virtual environment could not be created: ${created.reason}`
          : "Python 3.10+ is required; install it and run setup again.",
      );
    }
    fail(
      failed.reason
        ? `pip could not install the requirements: ${failed.reason}`
        : "pip could not install the requirements; check the network and the log above.",
    );
  }
  const env = body.python || {};
  stderr("");
  stderr(`venv:   ${env.venvPython}`);
  if (env.packages) stderr(`packages: ${env.packages}`);
  // setup may be the first command a new install runs, and it knows where this
  // copy lives — record it so client-config does not have to be reached first.
  if (!isNpxCache(PACKAGE_ROOT)) {
    writeInstallPointer(host.cli.dir, PACKAGE_ROOT, host.version);
  }
  /* A double-click on the desktop should open the page "ui" opens. The entry
     is a convenience: a machine without a desktop, or one where the entry
     cannot be written, still finishes setup — it just says why it was skipped. */
  if (flags["no-shortcut"] !== true) {
    const shortcut = createDesktopShortcut({
      packageRoot: PACKAGE_ROOT,
      runtimeDir: host.cli.dir,
    });
    if (shortcut.ok) stderr(`shortcut: ${shortcut.path}`);
    else stderr(`shortcut: skipped — ${shortcut.reason}`);
  }
  stdout("setup complete");
}

async function commandMcp(flags) {
  const host = openHost(flags);
  const dir = host.cli.dir;
  const winVenv = join(dir, ".venv", "Scripts", "python.exe");
  const posixVenv = join(dir, ".venv", "bin", "python");
  let interpreter = existsSync(winVenv)
    ? winVenv
    : existsSync(posixVenv)
      ? posixVenv
      : null;
  if (!interpreter) {
    const env = await host.cli.pythonEnv();
    interpreter = env.venvPython;
  }
  if (!interpreter) {
    stderr(
      `dsh-db-mcp: no Python environment at ${join(dir, ".venv")}; run "dsh-db-mcp setup" first.`,
    );
    process.exit(1);
  }
  const entry = join(PACKAGE_ROOT, "server", "main.py");
  if (!existsSync(entry)) {
    stderr(`dsh-db-mcp: server/main.py is missing from ${PACKAGE_ROOT}`);
    process.exit(1);
  }
  /* DB_MCP_AUDIT is set here rather than relied on from the client config: an
     entry written by an older version, or typed by hand, has no such variable,
     and then the calls would not be recorded at all. This process owns the
     write, so exactly one line appears per call. */
  const child = spawn(interpreter, [entry, "--stdio"], {
    stdio: "inherit",
    env: {
      ...process.env,
      DB_MCP_RUNTIME: dir,
      DB_MCP_AUDIT: "1",
      PYTHONIOENCODING: "utf-8",
      PYTHONUTF8: "1",
    },
  });
  const forward = (signal) => {
    if (!child.killed) child.kill(signal);
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => forward(signal));
  }
  child.on("error", (error) => {
    stderr(`dsh-db-mcp: could not start the server: ${error.message}`);
    process.exit(1);
  });
  child.on("exit", (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    else process.exit(code ?? 0);
  });
}

/**
 * Open the local management page.
 *
 * The server itself is ui/server.mjs, run as its own process rather than
 * imported: it owns a listening socket, a browser window and a signal handler,
 * and a Ctrl+C should end the page and the Python child it started, not this
 * command's shell. `stdio: inherit` is what keeps the printed start link, and the
 * "another instance is already running" refusal, on the terminal the user is
 * looking at.
 *
 * Only the address is printed. The token is inside its fragment and goes
 * nowhere else: not into the audit log, not into an error message.
 */
async function commandUi(flags) {
  const dir = runtimeDir(flags);
  const entry = join(PACKAGE_ROOT, "ui", "server.mjs");
  if (!existsSync(entry)) {
    stderr(`dsh-db-mcp: ui/server.mjs is missing from ${PACKAGE_ROOT}`);
    process.exit(1);
  }
  const args = [entry, "--dir", dir];
  if (typeof flags.port === "string" && flags.port) args.push("--port", flags.port);
  if (typeof flags.dbeaver === "string" && flags.dbeaver) args.push("--dbeaver", flags.dbeaver);
  const child = spawn(process.execPath, args, { stdio: "inherit" });
  const forward = (signal) => {
    if (!child.killed) child.kill(signal);
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => forward(signal));
  }
  child.on("error", (error) => {
    stderr(`dsh-db-mcp: could not open the page: ${error.message}`);
    process.exit(1);
  });
  child.on("exit", (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    else process.exit(code ?? 0);
  });
}

/**
 * Where this copy of the package lives, and how it got there.
 *
 * The mode decides how the launcher treats `packageRoot`. A project or source
 * checkout is a directory the user picked and nothing else can rediscover, so
 * the recorded path is authoritative. A global install belongs to whichever
 * node is current, and `nvm use` moves it — so the launcher ignores the
 * recorded path for that mode and asks the running node instead. Recording the
 * mode is what lets the launcher tell those two cases apart.
 */
/* `installMode`, `isNpxCache`, `globalModuleDirs`, `samePath` and
   `writeInstallPointer` live in src/host.js, because the standalone page writes
   client configs too and both front ends have to leave the same install.json
   behind. They are imported at the top of this file; there is no second copy. */
async function commandClientConfig(flags, positional) {
  const host = openHost(flags);
  const client = String(flags.client || positional[0] || "").trim();
  const targets = host.cli.clientTargets || [];
  if (!client) {
    stderr("Clients:");
    for (const target of targets) {
      stderr(`  ${target.id.padEnd(18)} ${target.label}  (${target.file})`);
    }
    stderr("");
    stderr("Usage: dsh-db-mcp client-config <client> [--print] [--http]");
    return;
  }
  const target = targets.find((item) => item.id === client);
  if (!target)
    fail(
      `unknown client: ${client}. Known: ${targets.map((item) => item.id).join(", ")}`,
      2,
    );

  /* An npx cache directory is keyed by a hash and gets collected, so a config
     pointing into it stops working after an upgrade or a cache clean. Refuse it
     instead of writing something that will break later. */
  if (isNpxCache(PACKAGE_ROOT)) {
    fail(
      [
        "this copy of dsh-db-mcp is running from the npx cache, which is not a stable location.",
        "Install it once and write the config from there:",
        "  npm install -g dsh-db-mcp",
        "  dsh-db-mcp client-config " + client,
      ].join("\n"),
      2,
    );
  }

  const transport = flags.http ? "http" : "stdio";
  const result = await host.cli.configureClient({
    client,
    transport,
    launcher: transport === "stdio",
    dryRun: flags.print === true,
  });
  if (result.status !== 200 || !result.body || result.body.ok === false) {
    const body = result.body || {};
    fail(String(body.error || `client ${client} could not be configured`));
  }
  const body = result.body;

  if (flags.print) {
    stdout(`# ${body.label} — ${body.file}`);
    stdout(
      JSON.stringify(
        target.shape === "toml"
          ? { mcp_servers: { "dsh-db-mcp": body.entry } }
          : { mcpServers: { "dsh-db-mcp": body.entry } },
        null,
        2,
      ),
    );
    return;
  }

  /* The host wrote this while it wrote the entry — both front ends go through
     the same call, so the page leaves the same pointer behind. Printing what it
     returned rather than writing a second time keeps them from disagreeing. */
  const pointer =
    body.installPointer || writeInstallPointer(host.cli.dir, PACKAGE_ROOT, host.version);
  stdout(`${body.label}: ${body.transport} entry written`);
  stdout(`  file: ${body.file}`);
  if (body.transport === "stdio") {
    stdout(`  launcher: ${host.cli.launcherFile}`);
  } else if (body.url) {
    stdout(`  url: ${body.url}`);
  }
  stdout(`  install pointer: ${pointer}`);
  stderr("");
  stderr(
    "The entry starts a node launcher that resolves the installed package on",
  );
  stderr(
    "every start, so an npm upgrade needs no re-run. It needs `node` on the",
  );
  stderr("PATH of the client process.");
}

/* ---------------------------------------------------------------- dispatch */

const HELP = `dsh-db-mcp — use the data sources without DSH

Usage: dsh-db-mcp <command> [options]

  setup                      detect Python, create the venv, install deps, leave a desktop launcher
  ui                         open the management page in a browser
  mcp                        run the MCP server on stdio
  client-config <client>     write (or --print) a client's config
  help                       this text

Common options:
  --runtime <dir>            runtime directory (default $DSH_HOME/db-mcp)
  --port <n>                 ui only: a fixed port instead of a random one
  --dbeaver <dir>            ui only: where to look for DBeaver connections
  --print, --http            client-config only: preview, or the shared endpoint
  --no-shortcut              setup only: do not put a launcher on the desktop

Each command accepts only its own flags, and a flag from another command is a
usage error that names the command it belongs to. In 2.0.1 "--port" meant the
database port for some commands and the page port for "ui", so a stray one looked
like it did something. Nothing here listens on a port unless "ui" is running.

Sources are added, tested and changed on the page: "ui" lists them with a Test
button per row, so a connection can be checked before a client is pointed at
it. Passwords are typed into the page, never onto a command line.

Turning write access ON, taking a read-only lock off, or allowing DDL happens on
that page too, and each of those asks for a confirmation word typed back. No
flag, option or subcommand here can do it without that word.

"ui" needs no flags: it prints a start link that is good for ten minutes and
can be opened more than once in that window, and stays in the foreground until
Ctrl+C or 30 idle minutes.

"setup" ends by leaving one launcher on your desktop: "dsh-db-mcp.lnk" on
Windows, "dsh-db-mcp.command" on macOS (double-click opens it in Terminal) and
"dsh-db-mcp.desktop" on Linux (Terminal=true). Double-clicking it opens the
management page the way "ui" does; closing that terminal window stops the page.
--no-shortcut skips it, and a machine without a desktop directory still finishes
setup and just prints why the launcher was skipped.`;

/* How many positional words each command actually reads. A surplus one used to
   be ignored outright: `client-config cursor extra-junk` exited 0 and `setup a
   b` only complained about `a`, so a mistyped command looked like it worked.
   Anything beyond the limit is now a usage error. Only the count goes into the
   message — a word in the wrong place may be a password, and this program never
   echoes one. */
const MAX_POSITIONAL = {
  setup: 0,
  ui: 0,
  mcp: 0,
  "client-config": 1,
  help: 0,
};

/* The commands this program has. Anything else is answered as an unknown
   command before the parser runs, so an old line like `add --kind postgres …`
   reads as `unknown command: add` rather than as a complaint about `--kind`.
   Only the word goes into the message: the rest of a line may hold a password. */
const COMMANDS = new Set(["setup", "ui", "mcp", "client-config", "help"]);

/** The command word, found before the parser runs. */
function commandWord(argv) {
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) return token;
    const body = token.slice(2);
    if (body.includes("=")) continue;
    if (FLAGS_WITH_VALUE.has(body)) index += 1;
  }
  return "";
}

/** Which command a flag belongs to, for the message on a foreign one. */
const FLAG_OWNER = {
  port: "ui",
  dbeaver: "ui",
  client: "client-config",
  http: "client-config",
  print: "client-config",
  "no-shortcut": "setup",
};

async function main() {
  const argv = process.argv.slice(2);

  /* `add`, `list` and the rest are not special any more: they are simply not
     commands, so they take the same path as any other word this program does not
     know. The decision is still made before the parser, because `add --kind
     postgres …` should be answered about `add`, not about `--kind`. */
  const named = commandWord(argv);
  if (named && !COMMANDS.has(named)) {
    stderr(`dsh-db-mcp: unknown command: ${named}`);
    stderr("");
    stderr(HELP);
    process.exit(2);
  }

  const { positional, flags } = parseArgs(argv);
  const command = positional[0] || (flags.help ? "help" : "");
  const rest = positional.slice(1);

  const owned = FLAGS_PER_COMMAND[command];
  if (owned) {
    for (const name of Object.keys(flags)) {
      if (owned.has(name)) continue;
      const owner = FLAG_OWNER[name];
      fail(
        owner
          ? `--${name} is not a ${command} flag: it belongs to "${owner}"`
          : `--${name} is not a ${command} flag`,
        2,
      );
    }
  }

  const allowed = MAX_POSITIONAL[command];
  if (allowed !== undefined && rest.length > allowed) {
    const expected =
      allowed === 0
        ? "no positional arguments"
        : `at most ${allowed} positional argument${allowed === 1 ? "" : "s"}`;
    fail(
      `${command} takes ${expected} but ${rest.length} were given; nothing was run`,
      2,
    );
  }

  if (!command || command === "help" || command === "--help" || command === "-h") {
    stdout(HELP);
    return;
  }

  switch (command) {
    case "setup":
      return commandSetup(flags);
    case "ui":
      return commandUi(flags);
    case "mcp":
      return commandMcp(flags);
    case "client-config":
      return commandClientConfig(flags, rest);
    default:
      /* Unreachable: an unknown word is answered before the parser runs. Kept as
         a backstop so a future command added to COMMANDS without a case here
         still fails instead of silently succeeding. */
      stderr(`dsh-db-mcp: unknown command: ${command}`);
      stderr("");
      stderr(HELP);
      process.exit(2);
  }
}

/* Only run when executed as a program. A test imports this file for the pure
   helpers (parseArgs), and importing must not dispatch a command.
   Both sides are resolved through the filesystem first: a global node_modules
   is often a junction (Windows: node\ -> nvm\<ver>) or a symlink (POSIX), and
   ESM reports the real path while argv keeps the one it was given. Comparing
   the two spellings literally makes the program decide it was imported and do
   nothing at all — which it did, silently, until a launcher test caught it. */
const invokedDirectly = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  const real = (value) => {
    try {
      return realpathSync(value);
    } catch {
      return value;
    }
  };
  const self = real(fileURLToPath(import.meta.url));
  const given = real(String(entry).replace(/^\\\\\?\\/, ""));
  return process.platform === "win32"
    ? self.toLowerCase() === given.toLowerCase()
    : self === given;
})();

if (invokedDirectly) {
  main().catch((error) => {
    stderr(`dsh-db-mcp: ${(error && error.message) || error}`);
    process.exit(1);
  });
}

export { main, parseArgs };
