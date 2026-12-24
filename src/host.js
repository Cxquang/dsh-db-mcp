/**
 * dsh-db-mcp — Host implementation (loaded by ../index.js, re-importable).
 *
 * Owns the data-source registry and the JSON API behind the management panel:
 *   GET  /health              runtime facts for the diagnostics card
 *   GET  /datasources              registry, credentials projected away
 *   GET  /datasources/export       a transferable datasource bundle, settings only
 *   POST /datasources/export       the same, `plaintext: true` to carry the passwords
 *                                  on each entry, or a passphrase to seal them in a vault
 *   GET  /dbeaver/scan             connections already configured in DBeaver
 *   POST /datasources/save         create or update a source
 *   POST /datasources/delete       remove a source and its stored secret
 *   POST /datasources/test         real login probe (SQLite via node:sqlite, the rest via the Python drivers)
 *   POST /dbeaver/rename           rename a connection in its DBeaver file
 *   POST /dbeaver/import           copy DBeaver connections into the registry
 *   POST /datasources/bundle/preview  plan a received datasource bundle
 *   POST /datasources/bundle/import   apply a received datasource bundle
 *   POST /ui/start                 start the standalone page on its own port (DSH only)
 *   POST /reveal                   open the plugin's docs or runtime folder in the file manager
 *
 * Storage lives under <DSH_HOME>/db-mcp:
 *   datasources.json  registry without credentials (atomic write, mode 0600)
 *   secrets.json      per-source passwords as AES-256-GCM envelopes, mode 0600,
 *                     never returned to the page
 *   secret.key        the key that opens those envelopes, mode 0600
 *
 * The Python MCP server and the MCP row wiring arrive in P3.
 */
import { execFile, execSync, spawn } from "node:child_process";
import { createDecipheriv, createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname, basename, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { connect as netConnect } from "node:net";

// Cache-busting: index.js appends ?v=<generation> to this module's URL, and the
// nested imports must carry the same marker or Node would serve the previous
// copy after a reload.
const GENERATION = new URL(import.meta.url).searchParams.get("v") || "0";
const { createBridge } = await import(
  new URL(`./tools.js?v=${GENERATION}`, import.meta.url).href
);
const secretbox = await import(
  new URL(`./secretbox.js?v=${GENERATION}`, import.meta.url).href
);

const API_PREFIX = "/plugins/db-mcp/api";
const PLUGIN_NAME = "dsh-db-mcp";
// Files the CLI writes into the runtime directory. The launcher deliberately
// contains no version and no npx hash: it resolves the installed package on
// every start, so an npm upgrade never needs a client-config rewrite.
const INSTALL_POINTER_FILE = "install.json";
const LAUNCHER_FILE = "dsh-db-mcp-launcher.mjs";
const PLUGIN_VERSION = "3.7.1";
const SCHEMA_VERSION = 1;
const REGISTRY_FILE = "datasources.json";
const SECRETS_FILE = "secrets.json";
const SECRET_KEY_FILE = "secret.key";
// Fields inside one secrets.json entry that hold a password. `#password` is the
// key DBeaver's own import uses; both are sealed the same way.
const SECRET_FIELDS = ["password", "#password"];
const SETTINGS_FILE = "settings.json";
// Per-conversation data-source allowlists. Missing file or an empty id list
// means "no limit": every source stays reachable.
const SCOPES_FILE = "sessions.json";
const AUDIT_FILE = "logs/audit.jsonl";
/* Rotation numbers its output instead of overwriting one fixed name, so history
   accumulates. `audit.1.jsonl` is still the first rotation ever, which keeps every
   older note and test about that name true. */
const AUDIT_SEGMENT_RE = /^audit\.(\d+)\.jsonl$/;
/* A read parses the whole retained set, so the set is what bounds it: forty
   segments is about ninety-seven days at the measured 967 calls a day, 20 MB and
   154 ms. Past that the answer says so rather than growing without limit. */
const AUDIT_READ_SEGMENTS_MAX = 40;
/* What the settings field may hold. Zero keeps everything forever, which is the
   default. The ceiling is far above the forty a read parses on purpose: keeping
   files is not the same decision as reading them, and a bound that silently
   deleted on write would make the setting a lie. */
const AUDIT_SEGMENT_RETENTION_MAX = 200;
// Named here as well as in `server/store.py`: the host only reads the file, and
// the name is the one thing both halves have to agree on.
const CONNECT_HEALTH_FILE = "connect-health.json";
const AUDIT_LIMIT_BYTES = 512 * 1024;
// What a search may match on. The statement and the error are the two fields a
// reader actually hunts for; the rest identify the call that carried them.
const AUDIT_SEARCH_FIELDS = ["tool", "client", "datasource", "table", "sql", "error", "code"];

function auditHaystack(entry) {
  const parts = [];
  for (const field of AUDIT_SEARCH_FIELDS) {
    const value = entry[field];
    if (typeof value === "string" && value) parts.push(value);
  }
  if (Array.isArray(entry.sources)) {
    for (const id of entry.sources) if (typeof id === "string" && id) parts.push(id);
  }
  return parts.join("\n").toLowerCase();
}

function auditMatches(entry, query) {
  // `query` arrives already trimmed and lowercased; blank means no text filter.
  return !query || auditHaystack(entry).includes(query);
}

/* The caller a line names, as one label. Lines written before the field
   existed (and any line whose writer could not ask the handshake) have no
   `client` at all, and the panel shows those as `?` — so the dropdown, the
   filter and the row all have to agree on that same label. Deriving it in one
   place is what keeps "?" from being offered as an option that matches
   nothing. */
function auditClientLabel(entry) {
  return (typeof entry.client === "string" && entry.client) || "?";
}
const PYTHON_CACHE_MS = 30_000;
/* How much of a running `setup` the page can read back. Two hundred lines
   covers a pip run that resolves a lot of wheels, and the number is small
   enough that polling it costs nothing. */
const SETUP_LOG_LINES = 200;
/* Routes that only make sense inside DSH, refused in standalone mode. See the
   `standalone` flag in createHost: publishing tools needs a DSH agent to publish
   to, a conversation scope needs a conversation, and the HTTP endpoint exists
   because DSH's own stdio child cannot offer a URL. */
const DSH_ONLY_ROUTES = new Set([
  "/scopes",
  "/scopes/delete",
  "/scopes/clear",
  "/http/start",
  "/http/stop",
  "/http/status",
  /* Starting the standalone page is what DSH needs: the panel is a side view
     inside DSH's window, and a reader who wants the page on its own port has no
     other way to get one. Standalone is already that page, so the route there
     would only ever start a second copy of itself. */
  "/ui/start",
]);
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_SOURCES = 32;
// Archived conversations keep their limits so unarchiving can hand them back.
// The set is bounded: an archive nobody ever opens again must not grow forever.
const MAX_ARCHIVED = 64;
// Titles come from the session log, which is a disk read; one panel refresh asks
// for every listed conversation, so a short cache keeps that cheap.
const TITLE_CACHE_MS = 60_000;
// Entry name other MCP clients see in their own configuration.
const CLIENT_ENTRY = "dsh-db-mcp";
const HTTP_PORT_DEFAULT = 8765;
const HTTP_PORT_MIN = 1024;
const HTTP_PORT_MAX = 65535;

const KINDS = ["sqlite", "postgres", "gauss", "mysql", "oracle", "dameng"];
const DEFAULT_PORTS = {
  postgres: 5432,
  gauss: 5432,
  mysql: 3306,
  oracle: 1521,
  dameng: 5236,
};
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

/* --------------------------------------------------------- CLI launcher */

/**
 * The launcher is intentionally self-contained: it resolves the installed
 * package, then hands off to src/cli.js. It writes nothing to stdout — that
 * channel belongs to the MCP protocol.
 *
 * How it resolves depends on HOW the package was installed, which install.json
 * records:
 *   - project / source: a directory the user chose, which nothing else can
 *     rediscover, so the recorded path is the answer;
 *   - global: the package belongs to one node installation at a time, and an
 *     `nvm use` moves it. The recorded path is then thrown away and the
 *     *running* node is asked where its global directory is, because a path
 *     recorded last month names the node that was current last month.
 * `npm root -g` answers first (it honours a custom prefix), and reading the
 * directory next to node.exe is the fallback for a machine with no npm on PATH.
 * Note the fallback uses a shell: spawning npm.cmd directly throws EINVAL on
 * Windows since Node's CVE-2024-27980 mitigation.
 */
export function launcherScript() {
  return `// Generated by dsh-db-mcp client-config. Safe to regenerate.\n` +
    `// Resolves the installed package on every start; no version or npx path is baked in.\n` +
    `import { existsSync, readFileSync } from "node:fs";\n` +
    `import { execSync, spawn } from "node:child_process";\n` +
    `import { join, dirname } from "node:path";\n` +
    `import { fileURLToPath } from "node:url";\n` +
    `\n` +
    `const PACKAGE_NAME = "dsh-db-mcp";\n` +
    `\n` +
    `function fail(message) {\n` +
    `  process.stderr.write("dsh-db-mcp: " + message + "\\n");\n` +
    `  process.exit(1);\n` +
    `}\n` +
    `\n` +
    `/** True when this directory holds a usable dsh-db-mcp checkout. */\n` +
    `function usable(root) {\n` +
    `  return typeof root === "string" && root !== "" && existsSync(join(root, "src", "cli.js"));\n` +
    `}\n` +
    `\n` +
    `/**\n` +
    ` * The global node_modules dirs of the node running this file. npm answers\n` +
    ` * first; the sibling directory of the executable is the fallback. Neither\n` +
    ` * answer names a version, so both always describe the current node.\n` +
    ` */\n` +
    `function globalRoots() {\n` +
    `  const roots = [];\n` +
    `  try {\n` +
    `    const out = execSync("npm root -g", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();\n` +
    `    if (out) roots.push(out);\n` +
    `  } catch {}\n` +
    `  const binDir = dirname(process.execPath);\n` +
    `  roots.push(\n` +
    `    process.platform === "win32"\n` +
    `      ? join(binDir, "node_modules")\n` +
    `      : join(binDir, "..", "lib", "node_modules"),\n` +
    `  );\n` +
    `  return roots;\n` +
    `}\n` +
    `\n` +
    `function resolvePackage(runtime) {\n` +
    `  const override = process.env.DB_MCP_PACKAGE_DIR;\n` +
    `  if (override) {\n` +
    `    if (usable(override)) return override;\n` +
    `    fail("DB_MCP_PACKAGE_DIR points at " + override + ", which has no src/cli.js");\n` +
    `  }\n` +
    `\n` +
    `  let pointer = null;\n` +
    `  try {\n` +
    `    pointer = JSON.parse(readFileSync(join(runtime, "${INSTALL_POINTER_FILE}"), "utf8"));\n` +
    `  } catch {}\n` +
    `  const recorded = pointer && typeof pointer.packageRoot === "string" ? pointer.packageRoot : "";\n` +
    `  const mode = pointer && pointer.mode;\n` +
    `\n` +
    `  if (recorded.includes("_npx")) {\n` +
    `    fail("the install pointer names an npx cache directory, which is not a stable location; run \\"npm install -g dsh-db-mcp\\" and then \\"dsh-db-mcp client-config\\" again");\n` +
    `  }\n` +
    `\n` +
    `  if (mode === "project" || mode === "source") {\n` +
    `    if (usable(recorded)) return recorded;\n` +
    `    fail("install.json says this is a " + mode + " install at " + recorded + ", but that directory has no src/cli.js; reinstall it and run \\"dsh-db-mcp client-config\\" again");\n` +
    `  }\n` +
    `\n` +
    `  const tried = [];\n` +
    `  for (const root of globalRoots()) {\n` +
    `    const candidate = join(root, PACKAGE_NAME);\n` +
    `    if (tried.includes(candidate)) continue;\n` +
    `    tried.push(candidate);\n` +
    `    if (usable(candidate)) return candidate;\n` +
    `  }\n` +
    `  fail(\n` +
    `    "cannot find " + PACKAGE_NAME + " for node " + process.version + " (" + process.execPath + ").\\n" +\n` +
    `    "Looked in:\\n  " + tried.join("\\n  ") + "\\n" +\n` +
    `    "a copy installed for another node version does not count. Install it for this one and run client-config again:\\n" +\n` +
    `    "  npm install -g " + PACKAGE_NAME + "\\n" +\n` +
    `    "  " + PACKAGE_NAME + " client-config",\n` +
    `  );\n` +
    `}\n` +
    `\n` +
    `const runtime = process.env.DB_MCP_RUNTIME || dirname(fileURLToPath(import.meta.url));\n` +
    `const root = resolvePackage(runtime);\n` +
    `const child = spawn(process.execPath, [join(root, "src", "cli.js"), ...process.argv.slice(2)], {\n` +
    `  stdio: "inherit",\n` +
    `  env: { ...process.env, DB_MCP_RUNTIME: runtime },\n` +
    `});\n` +
    `child.on("exit", (code, signal) => {\n` +
    `  if (signal) process.kill(process.pid, signal);\n` +
    `  else process.exit(code ?? 0);\n` +
    `});\n`;
}

/** The runtime-owned launcher path; client configs point node at this file. */
function launcherFileFor(dir) {
  return join(dir, LAUNCHER_FILE);
}

/* ------------------------------------------------------ install pointer
 *
 * The launcher that a client config points at resolves the package on every
 * start from `install.json`. Two front ends write client configs — the command
 * line and the standalone page — and both have to leave that pointer behind,
 * otherwise the entry they write names a launcher that cannot find the package.
 * It lives here, once, so the two cannot drift; `src/cli.js` imports these.
 */

/**
 * Which of the three ways this copy was installed: a global install, a
 * dependency of a project, or a source checkout somebody is editing.
 *
 * `fileURLToPath(new URL("..", …))` keeps a trailing separator on Windows, so
 * the path is normalised before it is compared with the global directories.
 */
export function installMode(packageRoot) {
  const normalized = String(packageRoot || "").replace(/[\\/]+$/, "");
  if (!normalized.endsWith(`${sep}node_modules${sep}dsh-db-mcp`)) return "source";
  const modulesDir = dirname(normalized);
  for (const root of globalModuleDirs()) {
    if (samePath(root, modulesDir)) return "global";
  }
  return "project";
}

/** An npx cache directory is keyed by a hash and gets collected. */
export function isNpxCache(packageRoot) {
  return /[\\/]_npx[\\/]/.test(String(packageRoot || ""));
}

/** The global node_modules dirs of this node, npm first. */
export function globalModuleDirs() {
  const roots = [];
  try {
    const out = execSync("npm root -g", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (out) roots.push(out);
  } catch {}
  const binDir = dirname(process.execPath);
  roots.push(
    process.platform === "win32"
      ? join(binDir, "node_modules")
      : join(binDir, "..", "lib", "node_modules"),
  );
  return roots;
}

export function samePath(a, b) {
  const norm = (value) => {
    let full = resolve(value);
    // A global node_modules is often a junction (on Windows: node\ -> nvm\<ver>),
    // so the two sides describe one directory under two spellings.
    try {
      full = realpathSync(full);
    } catch {}
    return process.platform === "win32" ? full.toLowerCase() : full;
  };
  return norm(a) === norm(b);
}

/**
 * Record where this copy lives so the launcher can find it after an upgrade
 * without the client config ever naming a version. An npx cache path is refused
 * for the same reason the launcher refuses one: it is keyed by a hash and gets
 * collected, so the entry would stop working after `npm cache clean`.
 */
export function writeInstallPointer(runtimeDir, packageRoot, version) {
  if (isNpxCache(packageRoot)) {
    const error = new Error(
      "this copy of dsh-db-mcp is running from the npx cache, which is not a stable location",
    );
    error.code = "npx_cache";
    return error;
  }
  const pointer = join(runtimeDir, INSTALL_POINTER_FILE);
  const record = {
    packageRoot,
    mode: installMode(packageRoot),
    version,
    platform: process.platform,
    architecture: process.arch,
    node: process.version,
    updatedAt: new Date().toISOString(),
  };
  // A first run may not have created the runtime directory yet.
  mkdirSync(dirname(pointer), { recursive: true });
  writeFileSync(pointer, `${JSON.stringify(record, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  return pointer;
}

/** DBeaver's own secure-storage key (DefaultSecureStorage.java). */
const DBEAVER_KEY = Buffer.from("babb4a9f774ab853c96c2d653dfe544a", "hex");
const DBEAVER_IV = Buffer.alloc(16, 0);

/* ------------------------------------------------------------ small utils */

function text(value, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

function trimmed(value) {
  return text(value).trim();
}

/* A password as it arrives in a received file.
 *
 * Deliberately not trimmed: a space at either end is part of the password and
 * taking it off would hand the recipient a login that fails for no visible
 * reason. Anything that is not a string is simply absent. */
function normalizePassword(value) {
  return typeof value === "string" ? value : "";
}

/* Percent-decoding that cannot fail, for the pieces of a connection URL.
 *
 * `decodeURIComponent` throws on a `%` that does not start a valid escape, and
 * a connection URL is full of them: a password of `100%` is perfectly ordinary,
 * and the JDBC spelling does not require it to be written `100%25`. One such
 * entry used to abort the whole DBeaver scan with `URIError: URI malformed`, so
 * every other connection in the file disappeared as well.
 *
 * The choice here is to keep the text as it was written when it cannot be
 * decoded, which is what the page's own parser does for the same reason. An
 * escaped `%25` still decodes; only the malformed case falls back, so nothing
 * that decoded before changes.
 */
function decodePart(value) {
  const raw = text(value);
  if (!raw.includes("%")) return raw;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

// A password goes to the driver exactly as it was stored. Spaces at either end
// are part of it — no driver trims them — so a probe that trimmed could not log
// in to a source whose real queries worked. An empty or absent one means "no
// password", which is not the same as a password of spaces.
function probePassword(secret) {
  const raw = secret ? secret.password : undefined;
  if (raw === undefined || raw === null) return undefined;
  const password = String(raw);
  return password === "" ? undefined : password;
}

/* The machine-readable half of a failure, for when the sentence is not enough.
 *
 * The Python side reports `{code, message, hint}`. The message is written for a
 * reader that is a model and stays English on purpose; the panel can only
 * translate a code. Everything that hands a failure to the panel therefore
 * carries the code alongside the sentence, so a row can say "连接超时" instead of
 * pasting the driver's English at someone reading Chinese. A missing code is
 * reported as an empty string rather than invented: an unknown failure should
 * fall back to the sentence, not claim a kind it does not have.
 */
function codeOf(error) {
  if (!error || typeof error !== "object") return "";
  return typeof error.code === "string" ? error.code : "";
}

function cleanRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : {};
}

function isoNow() {
  return new Date().toISOString();
}

async function readJson(file) {
  let raw;
  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT")
      return { missing: true, value: null, error: null };
    return {
      missing: false,
      value: null,
      error: String((error && error.message) || error),
    };
  }
  try {
    /* A UTF-8 byte-order mark is what Windows editors and PowerShell 5.1 write
       without asking; `JSON.parse` refuses it. A file that reads fine in every
       editor would otherwise show up as invalid and every setting in it would be
       ignored. */
    const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    return { missing: false, raw, value: JSON.parse(text), error: null };
  } catch (error) {
    return {
      missing: false,
      value: null,
      error: `invalid JSON in ${file}: ${(error && error.message) || error}`,
    };
  }
}

/* Unique per call, not per millisecond.
 *
 * `pid + Date.now()` is not unique: two writes to the same file in the same tick
 * computed the same temporary name, the first `rename` consumed it, and the second
 * failed with `ENOENT: no such file or directory, rename …tmp-<pid>-<ms>`. Eight
 * concurrent `POST /datasources/save` produced four such `500`s. A counter makes
 * the name unique by construction, which is all this ever needed.
 */
let tempSerial = 0;

async function writeTextAtomic(file, text, mode) {
  await mkdir(join(file, ".."), { recursive: true });
  tempSerial = (tempSerial + 1) % 1e6;
  const temp = `${file}.tmp-${process.pid}-${Date.now()}-${tempSerial}`;
  await writeFile(temp, text, {
    encoding: "utf8",
    mode: mode || 0o600,
  });
  await rename(temp, file);
  if (mode) {
    try {
      await chmod(file, mode);
    } catch {
      /* best effort where POSIX modes are unavailable */
    }
  }
}

async function writeJsonAtomic(file, value, mode) {
  await writeTextAtomic(file, `${JSON.stringify(value, null, 2)}\n`, mode);
}

/* DBeaver's file belongs to another editor: keep its byte-order mark, line endings,
   indentation and trailing newline so one rename does not reformat the workspace. */
function formatJsonLike(raw, value) {
  const bom = raw.charCodeAt(0) === 0xfeff ? "\ufeff" : "";
  const text = bom ? raw.slice(1) : raw;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const indents = [...text.matchAll(/\r?\n([ \t]+)"/g)].map((match) => match[1]);
  const indent = indents.length ? indents.reduce((a, b) => (b.length < a.length ? b : a)) : null;
  const body = JSON.stringify(value, null, indent === null ? undefined : indent);
  const ending = /\r?\n$/.test(text) ? eol : "";
  return bom + (indent === null ? body : body.replace(/\n/g, eol)) + ending;
}

/* --------------------------------------------------------------- schemas */

/**
 * Endpoints in the order they are tried. openGauss clusters are usually handed
 * over as `host1:1,host2:2,host3:3`, so a single `host` string and a declared
 * `hosts` array both have to survive.
 */
function hostsOf(config) {
  const cfg = cleanRecord(config);
  const entries = [];
  if (Array.isArray(cfg.hosts)) {
    for (const item of cfg.hosts) {
      if (item && typeof item === "object" && item.host) {
        entries.push({
          host: String(item.host),
          port: Number(item.port) || null,
        });
      } else if (typeof item === "string" && item.trim()) {
        entries.push({ host: item.trim(), port: null });
      }
    }
  }
  if (entries.length) return entries;
  return String(cfg.host || "")
    .split(",")
    .map((piece) => piece.trim())
    .filter(Boolean)
    .map((piece) => {
      const match = /^(.*):(\d+)$/.exec(piece);
      return match
        ? { host: match[1], port: Number(match[2]) }
        : { host: piece, port: null };
    });
}

function endpointLabel(config) {
  const hosts = hostsOf(config);
  if (!hosts.length) return "";
  const port = cleanRecord(config).port;
  const first = hosts[0].host;
  const head = hosts.length > 1 ? `${first} +${hosts.length - 1}` : first;
  const effectivePort = hosts[0].port || port;
  return effectivePort ? `${head}:${effectivePort}` : head;
}

function describeTarget(kind, config) {
  const cfg = cleanRecord(config);
  if (kind === "sqlite") return trimmed(cfg.file);
  const database =
    trimmed(cfg.database) || trimmed(cfg.serviceName) || trimmed(cfg.sid);
  const endpoint = endpointLabel(cfg);
  if (endpoint && database) return `${endpoint}/${database}`;
  return endpoint || database;
}

/**
 * What a `list_tables` reply means for a browser: the tables, the schemas the
 * catalog named, and whether the list was cut off.
 *
 * The schemas come from `value.schemas`, not from the tables, because a
 * catalogue with more tables than the reply keeps names no listed table belongs
 * to — deriving schemas from the trimmed list made the tree agree with the cut
 * and hid every schema past it. Older Python builds only send the tables, so
 * their schemas are read off those.
 */
function schemaListing(value) {
  const tables = Array.isArray(value.tables) ? value.tables : [];
  const total = typeof value.total === "number" ? value.total : tables.length;
  const listed =
    Array.isArray(value.schemas) && value.schemas.length > 0
      ? value.schemas
      : tables.map((table) => table && table.schema).filter(Boolean);
  return {
    tables,
    schemas: Array.from(new Set(listed.map((name) => String(name)))),
    // Saying so is the difference between "this database has 500 tables" and
    // "this database has more than 500".
    truncated: value.truncated === true,
    total,
  };
}

/**
 * What makes two entries "the same connection": the engine, the endpoint, the
 * database (or file) and the account. Names do not count, so a DBeaver entry
 * that was already imported under another name is still a duplicate.
 */
function sourceIdentity(kind, config, user) {
  const cfg = cleanRecord(config);
  if (kind === "sqlite") {
    const file = trimmed(cfg.file);
    return `sqlite|${process.platform === "win32" ? file.toLowerCase() : file}`;
  }
  const host = hostsOf(cfg)
    .map((entry) => entry.host)
    .join(",")
    .toLowerCase();
  const port = String(cfg.port || DEFAULT_PORTS[kind] || "").trim();
  const database = (
    trimmed(cfg.database) ||
    trimmed(cfg.serviceName) ||
    trimmed(cfg.sid)
  ).toLowerCase();
  const account = (
    user === undefined ? trimmed(cfg.user) : trimmed(user)
  ).toLowerCase();
  return `${kind || ""}|${host}|${port}|${database}|${account}`;
}

/**
 * Everything that decides where a password is sent.
 *
 * A stored password belongs to one connection: the engine, the endpoint, the
 * database and the account. Change any of those and the old secret points at a
 * different place, so it must not be used again — an edit that moves a source to
 * another host would otherwise hand the previous host's password to a new one.
 */
export function credentialTarget(kind, config) {
  const cfg = cleanRecord(config);
  if (kind === "sqlite") {
    const file = trimmed(cfg.file);
    return `sqlite|${process.platform === "win32" ? file.toLowerCase() : file}`;
  }
  const nodes = hostsOf(cfg)
    .map(
      (entry) =>
        `${trimmed(entry.host).toLowerCase()}:${entry.port || cfg.port || DEFAULT_PORTS[kind] || ""}`,
    )
    .sort()
    .join(",");
  const database = (
    trimmed(cfg.database) ||
    trimmed(cfg.serviceName) ||
    trimmed(cfg.sid)
  ).toLowerCase();
  return `${kind || ""}|${nodes}|${database}|${trimmed(cfg.user).toLowerCase()}`;
}

/**
 * Which password a connection probe should use.
 *
 * A password typed into the form wins over the stored one — that is the whole
 * reason for typing it. The stored password stays an option only while the draft
 * still points at the place it was saved for.
 */
export function probeCredential({ stored, supplied, moved }) {
  const typed = typeof supplied === "string" && supplied !== "" ? supplied : "";
  if (typed) return { secret: { password: typed }, source: "typed" };
  if (stored && moved !== true) return { secret: stored, source: "stored" };
  return { secret: null, source: "none" };
}

/** Connection settings minus anything credential-shaped. */
function configToPublic(kind, config) {
  const cfg = cleanRecord(config);
  if (kind === "sqlite")
    return {
      file: trimmed(cfg.file),
      busyTimeoutMs: cfg.busyTimeoutMs ?? null,
    };
  const hosts = hostsOf(cfg).map((entry) => ({
    host: entry.host,
    port: entry.port || null,
  }));
  return {
    host: trimmed(cfg.host),
    port: cfg.port ?? null,
    hosts: hosts.length > 1 ? hosts : [],
    database: trimmed(cfg.database),
    serviceName: trimmed(cfg.serviceName),
    sid: trimmed(cfg.sid),
    user: trimmed(cfg.user),
    schema: trimmed(cfg.schema),
    sslMode: trimmed(cfg.sslMode),
    charset: trimmed(cfg.charset),
  };
}

/**
 * Configuration problems found without touching the network.
 *
 * A broken source used to stay invisible until somebody pressed Test or ran a
 * query. Everything that makes a connection impossible before a driver is even
 * asked is checked here, on the page's first load. `code` is what the page
 * localizes; `message` is the English fallback for a code it does not know.
 */
function problemsOf(profile, secret) {
  const found = [];
  const add = (level, code, message, field) =>
    found.push({ level, code, message, field: field || null });
  if (!profile || typeof profile !== "object") return found;
  const kind = trimmed(profile.kind);
  const config = cleanRecord(profile.config);
  if (!KINDS.includes(kind)) {
    add(
      "error",
      "kind.unknown",
      `Unknown data source type "${kind || "(empty)"}".`,
      "kind",
    );
    return found;
  }
  if (kind === "sqlite") {
    if (!trimmed(config.file))
      add("error", "file.missing", "No SQLite file is set.", "file");
  } else {
    if (!hostsOf(config).length)
      add("error", "host.missing", "No host is set.", "host");
    const port = Number(config.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      add(
        "error",
        "port.invalid",
        `Port "${config.port ?? ""}" is not a number between 1 and 65535.`,
        "port",
      );
    if (kind === "oracle") {
      if (!trimmed(config.serviceName) && !trimmed(config.sid))
        add(
          "error",
          "oracle.target",
          "Oracle needs a service name or a SID.",
          "serviceName",
        );
    } else if (kind !== "dameng" && !trimmed(config.database)) {
      // Dameng picks the schema from the login user by default; a database
      // name is optional (the driver does not address an instance by one).
      add("error", "database.missing", "No database is set.", "database");
    }
  }
  if (secret && secret.broken === true)
    add(
      "error",
      "secret.broken",
      "The stored password can no longer be decrypted — type it again in Edit.",
      "secret",
    );
  const probe = profile.lastProbe;
  if (probe && probe.ok === false)
    add(
      "warn",
      "probe.failed",
      probe.message || "The last connection test failed.",
      null,
    );
  return found;
}

function publicProfile(profile, secrets) {
  if (!profile || typeof profile !== "object") return null;
  const config = cleanRecord(profile.config);
  const secret = secrets && profile.id ? secrets[profile.id] : null;
  return {
    id: profile.id,
    name: profile.name,
    kind: profile.kind,
    readOnly: profile.readOnly !== false,
    tags: Array.isArray(profile.tags)
      ? profile.tags.filter((tag) => typeof tag === "string")
      : [],
    group: typeof profile.group === "string" ? profile.group : "",
    config: configToPublic(profile.kind, config),
    // DDL is its own permission: a source can be perfectly happy to take an
    // `insert` and still be one whose tables belong to somebody else.
    allowDdl: profile.allowDdl === true,
    target: describeTarget(profile.kind, config),
    hasSecret: Boolean(
      secret && SECRET_FIELDS.some((field) => trimmed(secret[field])),
    ),
    // A secret that no longer opens (the key was replaced or deleted) must be
    // visible on the row: otherwise the next probe reports a login failure.
    secretBroken: Boolean(secret && secret.broken === true),
    problems: problemsOf(profile, secret),
    lastProbe: profile.lastProbe ?? null,
    createdAt: profile.createdAt ?? null,
    updatedAt: profile.updatedAt ?? null,
  };
}

/* ------------------------------------------------- datasource bundles

   The relation bundle (`/bundle/*`, handled by the Python side) fingerprints
   only its edges. Dropping connection settings into that envelope would make a
   fingerprint claim cover data it never looked at, so data sources travel in
   their own kind of file with their own fingerprint and their own two routes.

   A password travels too, but never in the clear: the file carries one sealed
   `vault` section, and the key for it is derived from a passphrase the two
   people agree on out of band. The passphrase is not in the file, and neither
   is `secret.key` — a file holding both the lock and its key protects nothing
   once it is in a chat window. Source entries only say `hasSecret`, so a file
   copied somewhere by mistake names the databases without opening them. */

const DATASOURCE_BUNDLE_KIND = "dsh-db-mcp/datasources";
const DATASOURCE_BUNDLE_VERSION = 1;

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value ?? null);
}

/** A hash of the endpoints and accounts a list actually points at. */
function datasourceBundleFingerprint(sources) {
  const seeds = (sources || [])
    .map((source) => {
      const kind = trimmed(source && source.kind);
      const config = cleanRecord(source && source.config);
      return kind ? sourceIdentity(kind, config, config.user) : "";
    })
    .filter(Boolean)
    .sort();
  return createHash("sha1")
    .update(seeds.join("->"))
    .digest("hex")
    .slice(0, 12);
}

/* The additional data the vault is authenticated against: the file kind and the
   fingerprint of the sources it belongs to. Editing the source list of a file
   then breaks the vault instead of silently moving a password to another
   endpoint. */
function datasourceVaultAad(fingerprint) {
  return `${DATASOURCE_BUNDLE_KIND}:${fingerprint}`;
}

/* One source in a written bundle.
 *
 * `secrets` is the sealed view — it is what says whether a password exists at
 * all, and whether its envelope still opens. The password value itself goes to
 * the vault, never to the entry. */
function datasourceBundleEntry(profile, secrets) {
  const publicView = publicProfile(profile, secrets);
  if (!publicView) return null;
  return {
    id: publicView.id,
    name: publicView.name,
    kind: publicView.kind,
    readOnly: publicView.readOnly,
    tags: publicView.tags,
    group: publicView.group,
    config: publicView.config,
    allowDdl: publicView.allowDdl,
    hasSecret: publicView.hasSecret,
    secretBroken: publicView.secretBroken,
  };
}

/** The id → password map that goes into the sealed section, or null for none. */
function datasourceVaultContents(profiles, opened) {
  const map = {};
  let any = false;
  for (const profile of profiles || []) {
    const plain = cleanRecord(opened && opened[profile.id]);
    /* Not trimmed: a leading or trailing space is part of a password. An entry
       written before the field was renamed still carries `#password`. */
    const password = normalizePassword(
      plain.password === undefined ? plain["#password"] : plain.password,
    );
    if (!password) continue;
    map[profile.id] = password;
    any = true;
  }
  return any ? map : null;
}

function buildDatasourceBundle(profiles, secrets, opened, passphrase, plaintext) {
  const sources = (profiles || [])
    .map((profile) => datasourceBundleEntry(profile, secrets))
    .filter(Boolean);
  const bundle = {
    schemaVersion: DATASOURCE_BUNDLE_VERSION,
    kind: DATASOURCE_BUNDLE_KIND,
    exportedAt: isoNow(),
    fingerprint: datasourceBundleFingerprint(sources),
    sources,
  };
  /* No passphrase means a file that names the databases and no passwords: the
     export still has a use (a list to hand over, settings without secrets), so
     it is written rather than refused. Sealing needs no local key — the key is
     derived from the passphrase alone, which is why the recipient can open the
     file without this machine's `secret.key`. */
  /* Plaintext is the deliberate exception, and it is a separate switch rather
     than "a passphrase was not typeable": a caller who asked for a shareable
     file but left the box empty must keep getting the settings-only file this
     has always written. When it is on, each entry carries the `password` field
     the import path already reads from a vault, so the rest of the pipeline
     does not learn a second shape. */
  if (plaintext) {
    const clear = datasourceVaultContents(profiles, opened) || {};
    for (const source of sources) {
      const password = normalizePassword(clear[source.id]);
      if (password) source.password = password;
    }
  }
  /* One file, one way to carry a password. A plaintext export has already put
     them on the entries, so sealing the same secrets into a vault as well would
     only produce a file whose encryption says nothing about what it protects. */
  const vault = !plaintext && trimmed(passphrase)
    ? datasourceVaultContents(profiles, opened)
    : null;
  if (vault) {
    bundle.vault = secretbox.sealWithPassphrase(
      String(passphrase),
      JSON.stringify(vault),
      datasourceVaultAad(bundle.fingerprint),
    );
  }
  return bundle;
}

/** Accept the raw JSON of a received file, including the older `{ok,bundle}` wrapper. */
function parseDatasourceBundle(payload, passphrase) {
  const raw = cleanRecord(payload);
  const inner =
    raw.bundle && typeof raw.bundle === "object" && !Array.isArray(raw.bundle)
      ? cleanRecord(raw.bundle)
      : raw;
  const kind = trimmed(inner.kind);
  if (kind && kind !== DATASOURCE_BUNDLE_KIND)
    return {
      error: `this is a ${kind} file, not a ${DATASOURCE_BUNDLE_KIND} bundle`,
    };
  if (!Array.isArray(inner.sources))
    return { error: "the file has no sources list" };
  if (inner.sources.length === 0)
    return { error: "the bundle holds no data sources" };
  if (inner.sources.length > MAX_SOURCES)
    return { error: `a bundle holds at most ${MAX_SOURCES} data sources` };
  const sources = [];
  for (const entry of inner.sources) {
    const normalized = normalizeInput(entry, null);
    if (normalized.error)
      return { error: `invalid source in the bundle: ${normalized.error}` };
    sources.push({
      ...normalized.profile,
      hasSecret: entry && entry.hasSecret === true,
      /* A plaintext export puts the password on the entry itself. It is read
         here, exactly where a vault's contents are read below, so preview and
         import treat both shapes the same way. */
      ...(normalizePassword(entry && entry.password)
        ? { password: normalizePassword(entry.password) }
        : {}),
    });
  }
  const fingerprint = datasourceBundleFingerprint(sources);
  const bundle = {
    schemaVersion: DATASOURCE_BUNDLE_VERSION,
    kind: DATASOURCE_BUNDLE_KIND,
    fingerprint,
    sources,
  };
  /* The sealed section is opened here rather than in the caller so every path
     that accepts a file — preview and import — treats a wrong passphrase the
     same way. A file without one simply carries no passwords, which is what an
     export without a passphrase produces. */
  if (inner.vault) {
    if (!trimmed(passphrase))
      return {
        error: "this file is locked: type the passphrase it was sealed with",
        code: "passphrase_required",
      };
    let opened = null;
    try {
      opened = JSON.parse(
        secretbox.openWithPassphrase(
          String(passphrase),
          inner.vault,
          datasourceVaultAad(fingerprint),
        ),
      );
    } catch (failure) {
      return {
        error:
          "the passphrase does not open this file, or the file was edited after it was sealed",
        code: "passphrase_rejected",
      };
    }
    const map = cleanRecord(opened) || {};
    for (const source of sources) {
      const password = normalizePassword(map[source.id]);
      if (password) source.password = password;
    }
  }
  return {
    bundle,
    sealed: Boolean(inner.vault),
    fingerprintMatches:
      !inner.fingerprint || String(inner.fingerprint) === fingerprint,
  };
}

/** Decide what a received bundle would do to the registry as it stands. */
function planDatasourceBundle(sources, registry) {
  const identities = new Map();
  const usedIds = new Set();
  for (const profile of registry.datasources) {
    usedIds.add(profile.id);
    identities.set(
      sourceIdentity(profile.kind, profile.config, profile.config?.user),
      profile,
    );
  }
  const fresh = [];
  const updates = [];
  const unchanged = [];
  for (const source of sources) {
    const identity = sourceIdentity(
      source.kind,
      source.config,
      source.config.user,
    );
    const existing = identities.get(identity);
    if (existing) {
      // The received id belongs to the sender's registry. Identity — not the
      // id — decided this is the same source, so keep the local id.
      const normalized = normalizeInput({ ...source, id: existing.id }, existing);
      const next = normalized.profile;
      const changes = [];
      if (existing.name !== next.name) changes.push("name");
      // A registry written before a field existed has no such key at all, and
      // `undefined` already means what the defaults mean: read-only, no DDL.
      // Comparing the raw values would report a change nobody made.
      if ((existing.readOnly !== false) !== next.readOnly)
        changes.push("readOnly");
      if ((existing.allowDdl === true) !== next.allowDdl)
        changes.push("allowDdl");
      if (trimmed(existing.group) !== trimmed(next.group)) changes.push("group");
      if (stableJson(existing.tags || []) !== stableJson(next.tags || []))
        changes.push("tags");
      if (
        stableJson(configToPublic(existing.kind, existing.config)) !==
        stableJson(configToPublic(next.kind, next.config))
      )
        changes.push("config");
      const step = {
        id: existing.id,
        name: next.name,
        changes,
        /* A password that came with the file is saved by the import, so the
           source does not also need one typed in. It is only "needed" when the
           endpoint moved and the file could not supply one. */
        password: normalizePassword(source.password),
        needsPassword:
          next.hasSecret && changes.includes("config") && !source.password,
        profile: next,
      };
      (changes.length ? updates : unchanged).push(step);
      continue;
    }
    let candidate = ID_PATTERN.test(source.id || "")
      ? source.id
      : (trimmed(source.name) || "imported")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 32) || "imported";
    let counter = 2;
    while (usedIds.has(candidate)) {
      candidate = `${candidate.slice(0, 27)}-${counter++}`;
    }
    usedIds.add(candidate);
    const normalized = normalizeInput({ ...source, id: candidate }, null);
    fresh.push({
      id: candidate,
      requestedId: source.id,
      name: normalized.profile.name,
      hasSecret: source.hasSecret === true,
      password: normalizePassword(source.password),
      profile: normalized.profile,
    });
  }
  return { new: fresh, update: updates, unchanged };
}

function groupName(value) {
  return typeof value === "string" ? value.trim().slice(0, 48) : "";
}

/** Validate raw user input, returning { profile, password, error }. */
function normalizeInput(input, existing) {
  const raw = cleanRecord(input);
  const kind = trimmed(raw.kind) || (existing && existing.kind) || "";
  if (!KINDS.includes(kind))
    return { error: `unsupported kind: ${kind || "(empty)"}` };

  const id = trimmed(raw.id) || (existing && existing.id) || "";
  if (!ID_PATTERN.test(id)) {
    return {
      error:
        'id must be 1-32 chars of a-z, 0-9 or "-", starting with a letter or digit',
    };
  }
  if (existing && trimmed(raw.id) && trimmed(raw.id) !== existing.id) {
    return { error: "id cannot be changed after creation" };
  }

  const name = trimmed(raw.name) || (existing && existing.name) || id;
  if (name.length > 64) return { error: "name must be at most 64 characters" };

  const incoming = cleanRecord(raw.config);
  const config = {
    ...(Object.keys(incoming).length > 0
      ? incoming
      : cleanRecord(existing && existing.config)),
  };

  if (kind === "sqlite") {
    const file = trimmed(config.file);
    if (!file) return { error: "sqlite requires config.file" };
    config.file = file;
    delete config.host;
    delete config.port;
    delete config.user;
  } else {
    const entries = hostsOf(config);
    if (!entries.length) return { error: `${kind} requires config.host` };
    const port = Number(config.port) || DEFAULT_PORTS[kind];
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      return { error: "config.port must be 1-65535" };
    config.port = port;
    config.host = entries.map((entry) => entry.host).join(",");
    if (entries.length > 1) {
      config.hosts = entries.map((entry) => ({
        host: entry.host,
        port: entry.port || port,
      }));
    } else {
      delete config.hosts;
    }
    config.user = trimmed(config.user);
    config.database = trimmed(config.database);
    config.serviceName = trimmed(config.serviceName);
    config.sid = trimmed(config.sid);
    if (kind === "oracle" && !config.serviceName && !config.sid) {
      return { error: "oracle requires config.serviceName or config.sid" };
    }
    if (kind !== "oracle" && kind !== "dameng" && !config.database)
      return { error: `${kind} requires config.database` };
    delete config.file;
  }

  const readOnly =
    raw.readOnly === undefined || raw.readOnly === null
      ? existing
        ? existing.readOnly !== false
        : true
      : raw.readOnly === true;
  const tags = Array.isArray(raw.tags)
    ? raw.tags
        .map((tag) => trimmed(tag))
        .filter(Boolean)
        .slice(0, 8)
    : existing && Array.isArray(existing.tags)
      ? existing.tags
      : [];
  const group =
    raw.group === undefined || raw.group === null
      ? existing && typeof existing.group === "string"
        ? existing.group
        : ""
      : trimmed(raw.group);
  if (group.length > 48)
    return { error: "group must be at most 48 characters" };

  // DDL is granted, never assumed: an older registry has no field, and a source
  // that has not been asked must not silently start accepting `drop table`.
  const allowDdl =
    raw.allowDdl === undefined || raw.allowDdl === null
      ? existing
        ? existing.allowDdl === true
        : false
      : raw.allowDdl === true;

  const profile = {
    id,
    name,
    kind,
    config,
    readOnly,
    tags,
    group,
    allowDdl,
    createdAt: (existing && existing.createdAt) || isoNow(),
    updatedAt: isoNow(),
    lastProbe: existing ? (existing.lastProbe ?? null) : null,
  };

  const password =
    raw.password === undefined || raw.password === null
      ? undefined
      : String(raw.password);
  return { profile, password };
}

/* ----------------------------------------------------------------- probes */

function tcpProbe(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = netConnect({ host, port });
    let settled = false;
    const finish = (ok, message) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ ok, message, latencyMs: Date.now() - started });
    };
    socket.setTimeout(Math.max(500, timeoutMs));
    socket.once("connect", () => finish(true, `TCP ${host}:${port} reachable`));
    socket.once("timeout", () =>
      finish(false, `TCP timeout after ${timeoutMs}ms`),
    );
    socket.once("error", (error) =>
      finish(
        false,
        `${(error && error.code) || "connect failed"}: ${(error && error.message) || error}`,
      ),
    );
  });
}

/**
 * Probe every node of a source.
 *
 * A cluster DSN lists its nodes separated by commas, and handing that list to
 * `netConnect` asked DNS to resolve "h1,h2,h3" as a single name — that is the
 * `ENOTFOUND: getaddrinfo ENOTFOUND h1,h2,h3` the panel used to report for a
 * perfectly good openGauss cluster. Each node is resolved on its own here, and
 * the source counts as reachable as soon as one node answers, which is how a
 * client with a node list connects.
 */
async function tcpProbeNodes(entries, fallbackPort, timeoutMs) {
  const nodes = (entries || []).filter((entry) => entry && entry.host);
  if (!nodes.length) {
    return {
      ok: false,
      message: "no host configured",
      latencyMs: 0,
      reachable: 0,
      total: 0,
      detail: { nodes: [] },
    };
  }
  const started = Date.now();
  const results = await Promise.all(
    nodes.map(async (entry) => {
      const port = Number(entry.port) || Number(fallbackPort) || 0;
      const reach = await tcpProbe(entry.host, port, timeoutMs);
      return {
        host: entry.host,
        port,
        ok: reach.ok === true,
        message: reach.message,
        latencyMs: reach.latencyMs,
      };
    }),
  );
  const reachable = results.filter((node) => node.ok);
  let message;
  if (results.length === 1) {
    message = results[0].message;
  } else if (reachable.length) {
    message = `${reachable.length}/${results.length} nodes reachable (${reachable
      .map((node) => `${node.host}:${node.port}`)
      .join(", ")})`;
  } else {
    message = results
      .map((node) => `${node.host}:${node.port} ${node.message}`)
      .join("; ");
  }
  return {
    ok: reachable.length > 0,
    message,
    latencyMs: Math.max(0, Date.now() - started),
    reachable: reachable.length,
    total: results.length,
    detail: { nodes: results },
  };
}

async function sqliteProbe(file, timeoutMs) {
  const started = Date.now();
  try {
    await stat(file);
  } catch {
    return {
      ok: false,
      code: "probe.file_missing",
      message: `file not found: ${file}`,
      latencyMs: Date.now() - started,
      detail: null,
    };
  }
  let sqlite;
  try {
    sqlite = await import("node:sqlite");
  } catch (error) {
    return {
      ok: false,
      code: "probe.no_driver",
      message: `this Host has no node:sqlite (${(error && error.message) || error}); the Python probe covers it from P3`,
      latencyMs: Date.now() - started,
      detail: null,
    };
  }
  let db;
  try {
    db = new sqlite.DatabaseSync(file, {
      readOnly: true,
      timeout: Math.max(1000, timeoutMs),
    });
    const tables = db
      .prepare(
        "select name from sqlite_master where type = 'table' order by name limit 50",
      )
      .all();
    const probe = db.prepare("select 1 as ok").get();
    return {
      ok: Boolean(probe && probe.ok === 1),
      message: `SQLite opened read-only, ${tables.length} table(s)`,
      latencyMs: Date.now() - started,
      detail: {
        kind: "sqlite",
        engine: "node:sqlite",
        tables: tables.map((row) => row.name),
      },
    };
  } catch (error) {
    return {
      ok: false,
      message: String((error && error.message) || error),
      latencyMs: Date.now() - started,
      detail: null,
    };
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        /* ignore */
      }
    }
  }
}

async function testProfile(profile, secret, options) {
  const timeoutMs = (options && options.probeTimeoutMs) || 10_000;
  const config = cleanRecord(profile && profile.config);
  if (!profile || !KINDS.includes(profile.kind)) {
    return {
      ok: false,
      code: "probe.unknown_kind",
      message: "unknown datasource kind",
      detail: null,
      latencyMs: 0,
    };
  }
  if (profile.kind === "sqlite") {
    const result = await sqliteProbe(trimmed(config.file), timeoutMs);
    return {
      ...result,
      target: describeTarget(profile.kind, config),
      hasPassword: false,
    };
  }

  // Passed through byte for byte. A password that starts or ends with a space is
  // a different password, and trimming it here made the Test button report a
  // login failure for sources whose real queries worked.
  const password = probePassword(secret);
  if (secret && secret.broken === true) {
    // The envelope no longer opens, so there is no password to try. Saying so
    // beats a login failure the user cannot explain.
    return {
      ok: false,
      code: "probe.broken_secret",
      message: "the stored password cannot be decrypted — re-enter it in Edit",
      detail: null,
      latencyMs: 0,
      target: describeTarget(profile.kind, config),
      hasPassword: false,
      broken: true,
    };
  }
  const target = describeTarget(profile.kind, config);
  const remote = options && options.remote;
  if (typeof remote === "function") {
    // A real login through the Python driver: this is what the panel's Test
    // button shows for PostgreSQL, MySQL and Oracle. `manual` rides along so the
    // child knows a person asked: the retry window that exists for repeated
    // automatic attempts must not decide the answer to an explicit press.
    const attempt = await remote(profile, password, options.manual === true).catch(
      () => null,
    );
    if (attempt && typeof attempt.ok === "boolean") {
      const error = attempt.error || null;
      const message =
        attempt.message ||
        (error &&
          (error.hint ? `${error.message} — ${error.hint}` : error.message)) ||
        (attempt.ok ? "connected" : "connection failed");
      return {
        ok: attempt.ok === true,
        // The code travels beside the sentence: it is the only part the panel can
        // translate, and the sentence stays the fallback for a code a build has
        // never heard of. Without it the row could only ever print the driver's
        // English. `null` for a success — there is nothing to explain.
        code: attempt.ok === true ? null : codeOf(error) || "probe.failed",
        message,
        latencyMs: Number(attempt.latencyMs) || 0,
        target,
        hasPassword: Boolean(password),
        detail: attempt.detail || { kind: profile.kind, stage: "login" },
      };
    }
  }

  const port = Number(config.port) || DEFAULT_PORTS[profile.kind];
  const reach = await tcpProbeNodes(hostsOf(config), port, timeoutMs);
  const note = reach.ok
    ? `${profile.kind} ${
        reach.total > 1
          ? `${reach.reachable}/${reach.total} nodes`
          : `${trimmed(config.host)}:${port}`
      } reachable, but the authenticated login did not run (the Python MCP server is not up)`
    : reach.message;
  return {
    ok: reach.ok,
    code: reach.ok ? null : "probe.unreachable",
    message: note,
    latencyMs: reach.latencyMs,
    target,
    hasPassword: Boolean(password),
    detail: {
      kind: profile.kind,
      stage: "tcp",
      host: trimmed(config.host),
      port,
      nodes: reach.detail ? reach.detail.nodes : [],
      user: trimmed(config.user) || null,
    },
  };
}

/* ----------------------------------------------------------------- python */

function run(file, args, timeout) {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { timeout, windowsHide: true },
      (error, stdout, stderr) => {
        resolve({
          ok: !error,
          stdout: String(stdout || "").trim(),
          stderr: String(stderr || "").trim(),
          error: error ? String(error.message || error) : null,
        });
      },
    );
  });
}

/**
 * Run a command and report its output while it runs.
 *
 * `run` above only hands the tail back once the child is gone, which is wrong
 * for `setup`: installing the requirements spends a minute or more on the
 * network, and with no output the run is indistinguishable from a hang — the
 * only symptom the reader ever got was a console that sat still and then said
 * "timed out". This streams every line to `onLine` as it arrives (stdout and
 * stderr alike, in arrival order), keeps the last `keepBytes` of it for the
 * error report, and kills the child once `timeout` elapses so a stuck index
 * becomes a failure instead of a wait with no end.
 */
function runStreaming(file, args, timeout, onLine, keepBytes = 8000) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(file, args, {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      resolve({
        ok: false,
        stdout: "",
        error: String(error.message || error),
        timedOut: false,
      });
      return;
    }
    let kept = "";
    let pending = "";
    let settled = false;
    let timedOut = false;
    const timer =
      timeout > 0
        ? setTimeout(() => {
            timedOut = true;
            try {
              child.kill("SIGKILL");
            } catch {
              // Already gone: the close handler still runs.
            }
          }, timeout)
        : null;
    const report = (line) => {
      if (!line.trim()) return;
      try {
        onLine(line);
      } catch {
        // A reporter that throws must not stop the command it is watching.
      }
    };
    const absorb = (chunk) => {
      const text = String(chunk);
      kept = (kept + text).slice(-keepBytes);
      pending += text;
      // Only whole lines are reported: half a line out of order reads as a
      // different message, and pip's progress bars are full of them.
      const parts = pending.split(/\r?\n/);
      pending = parts.pop() || "";
      for (const line of parts) report(line);
    };
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (pending) report(pending);
      resolve({ ...result, stdout: kept });
    };
    child.stdout.on("data", absorb);
    child.stderr.on("data", absorb);
    child.on("error", (error) =>
      finish({
        ok: false,
        error: String(error.message || error),
        timedOut,
      }),
    );
    child.on("close", (code) =>
      finish({
        ok: code === 0,
        error:
          code === 0
            ? null
            : timedOut
              ? `it did not finish within ${Math.round(timeout / 1000)}s and was stopped`
              : `it exited with code ${code}`,
        timedOut,
      }),
    );
  });
}

function keepTail(text, limit) {
  const value = String(text || "").trim();
  return value.length > limit ? value.slice(-limit) : value;
}

/**
 * The line worth showing from a failed install.
 *
 * pip says the useful thing somewhere in the middle of thirty lines of
 * resolver chatter, so the tail alone can be nothing but "Successfully built".
 * This prefers the last line that actually names a problem and falls back to
 * the process message.
 */
function pipReason(output, fallback) {
  const lines = String(output || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) =>
      /error|could not|no matching distribution|failed|timed out|connection|ssl|proxy|not found/i.test(
        line,
      ),
    );
  if (lines.length) return lines[lines.length - 1];
  return fallback || "pip did not install the requirements";
}

async function probeOne(command, timeout) {
  const result = await run(command, ["--version"], timeout);
  const banner = result.stdout || result.stderr;
  const match = /Python\s+(\d+\.\d+\.\d+)/i.exec(banner);
  if (result.ok && match)
    return {
      ok: true,
      command,
      version: match[1],
      detail: banner.split("\n")[0],
    };
  return {
    ok: false,
    command,
    version: null,
    detail: (result.error || banner || "no Python banner").slice(0, 200),
  };
}

async function detectPython(config, cache) {
  if (cache.value && Date.now() - cache.at < PYTHON_CACHE_MS)
    return cache.value;
  const timeout = (config && config.probeTimeoutMs) || 8000;
  const candidates = [];
  if (config && config.pythonPath) candidates.push(config.pythonPath);
  candidates.push("python", "python3");
  const attempts = [];
  let found = null;
  for (const command of candidates) {
    const attempt = await probeOne(command, timeout);
    attempts.push(attempt);
    if (attempt.ok) {
      found = attempt;
      break;
    }
  }
  const value = found
    ? { ok: true, command: found.command, version: found.version, attempts }
    : { ok: false, command: null, version: null, attempts };
  cache.value = value;
  cache.at = Date.now();
  return value;
}

/* ---------------------------------------------------------------- DBeaver */

function dbeaverRoots() {
  const roots = [];
  if (process.env.APPDATA) roots.push(join(process.env.APPDATA, "DBeaverData"));
  roots.push(join(homedir(), "AppData", "Roaming", "DBeaverData"));
  roots.push(join(homedir(), ".local", "share", "DBeaverData"));
  roots.push(join(homedir(), "Library", "DBeaverData"));
  return [...new Set(roots)];
}

async function listDir(dir) {
  try {
    const { readdir } = await import("node:fs/promises");
    return await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** Decrypt DBeaver's credentials-config.json (AES-128-CBC, zero IV, 16-byte prefix). */
function decryptDBeaverCredentials(buffer) {
  try {
    const decipher = createDecipheriv("aes-128-cbc", DBEAVER_KEY, DBEAVER_IV);
    const plain = Buffer.concat([decipher.update(buffer), decipher.final()]);
    for (const candidate of [plain.subarray(16), plain]) {
      const body = candidate
        .toString("utf8")
        .replace(/\u0000+$/g, "")
        .trim();
      if (!body.startsWith("{")) continue;
      try {
        const parsed = JSON.parse(body);
        if (parsed && typeof parsed === "object") return parsed;
      } catch {
        /* try the next shape */
      }
    }
    return null;
  } catch {
    return null;
  }
}

function pickCredential(entry) {
  const queue = [entry];
  const seen = new Set();
  while (queue.length > 0) {
    const node = queue.shift();
    if (!node || typeof node !== "object" || seen.has(node)) continue;
    seen.add(node);
    const password = node.password ?? node["#password"];
    if (typeof password === "string") {
      return {
        password,
        user: typeof node.user === "string" ? node.user : null,
      };
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === "object") queue.push(value);
    }
  }
  return null;
}

function mapDBeaverProvider(provider, driver) {
  const p = `${provider || ""} ${driver || ""}`.toLowerCase();
  if (p.includes("sqlite")) return "sqlite";
  if (p.includes("opengauss") || p.includes("gaussdb") || p.includes("gauss"))
    return "gauss";
  if (p.includes("postgres")) return "postgres";
  if (p.includes("mysql") || p.includes("mariadb")) return "mysql";
  if (p.includes("oracle")) return "oracle";
  if (p.includes("dameng") || p.includes("dm.jdbc") || /(^|[^a-z0-9])dm([^a-z0-9]|$)/.test(p))
    return "dameng";
  return null;
}

/**
 * Oracle DBeaver entries come in three shapes: a thin URL, a plain TNS name, and
 * a `DESCRIPTION_LIST` descriptor (often pasted across several lines) used by
 * RAC/load-balanced services. The descriptor is read with a small scan instead
 * of one rigid expression so the multi-line form parses too.
 */
function parseOracleUrl(url) {
  const text = String(url || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  if (/\((DESCRIPTION|ADDRESS|CONNECT_DATA)/i.test(text)) {
    const host = /\(HOST\s*=\s*([^)\s]+)\)/i.exec(text);
    const port = /\(PORT\s*=\s*(\d+)\)/i.exec(text);
    const service = /\(SERVICE_NAME\s*=\s*([^)\s]+)\)/i.exec(text);
    const sid = /\(SID\s*=\s*([^)\s]+)\)/i.exec(text);
    if (!host) return null;
    return {
      host: host[1],
      port: port ? Number(port[1]) : 1521,
      serviceName: service ? service[1] : "",
      sid: sid ? sid[1] : "",
    };
  }
  // `@host:port/service` names a service; `@host:port:SID` names a SID.
  const match =
    /jdbc:oracle:thin:@(?:\/\/)?([^:/]+)(?::(\d+))?([:/])([^?]+)/i.exec(text);
  if (!match) return null;
  const bySid = match[3] === ":";
  const target = match[4];
  return {
    host: match[1],
    port: match[2] ? Number(match[2]) : 1521,
    serviceName: bySid ? "" : target,
    sid: bySid ? target : "",
  };
}

/**
 * DBeaver stores a connection either field-by-field (host/port/database) or, for
 * the URL configuration type, only as a JDBC URL — the MySQL connection created
 * through the driver dialog has just `host`, `port` and the URL, with the
 * database and the user only inside the URL. Parse it so both shapes import.
 *
 * openGauss URLs list every cluster node (`h1:1,h2:2,h3:3`) and hang options off
 * a query string, so the authority is split on commas and the options are parsed.
 */
function parseJdbcUrl(url) {
  const text = trimmed(url);
  if (!text) return null;
  const body = text.replace(/^jdbc:/i, "");
  // `tdsql-mysql:direct://` puts a sub-protocol between the scheme and `//`, and
  // the scheme word itself may carry a hyphen (`tdsql-mysql`, `sqlserver`). A
  // strict `[a-z0-9+]` scheme rejected both, so the whole URL parsed as null and
  // the database — present only in the path — was reported as missing.
  const schemeMatch = /^([a-z][\w+.-]*)(?::([\w+.-]+))?:\/\//i.exec(body);
  if (!schemeMatch) return null;
  const scheme = schemeMatch[1].toLowerCase();
  // DBeaver writes the driver variant here (`direct`, `proxy`) — it says how the
  // driver reaches the server, not which family this is, so it is kept apart
  // from `scheme` for the provider guess to read.
  const subProtocol = (schemeMatch[2] || "").toLowerCase();
  let rest = body.slice(schemeMatch[0].length);

  let user = "";
  let password = "";
  const at = rest.lastIndexOf("@");
  if (at >= 0) {
    const credentials = rest.slice(0, at);
    rest = rest.slice(at + 1);
    const colon = credentials.indexOf(":");
    user = decodePart(colon >= 0 ? credentials.slice(0, colon) : credentials);
    password =
      colon >= 0 ? decodePart(credentials.slice(colon + 1)) : "";
  }

  let query = "";
  const mark = rest.indexOf("?");
  if (mark >= 0) {
    query = rest.slice(mark + 1);
    rest = rest.slice(0, mark);
  }

  const slash = rest.indexOf("/");
  const authority = slash >= 0 ? rest.slice(0, slash) : rest;
  const path = slash >= 0 ? rest.slice(slash + 1) : "";

  const hosts = authority
    .split(",")
    .map((piece) => /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(piece.trim()))
    .filter(Boolean)
    .map((match) => ({
      host: match[1].replace(/^\[|\]$/g, ""),
      port: match[2] ? Number(match[2]) : null,
    }));
  if (!hosts.length) return null;

  const params = {};
  for (const pair of query.split("&")) {
    if (!pair) continue;
    const equals = pair.indexOf("=");
    const key = decodePart(equals >= 0 ? pair.slice(0, equals) : pair);
    const value = equals >= 0 ? decodePart(pair.slice(equals + 1)) : "";
    if (key) params[key] = value;
  }

  return {
    scheme,
    subProtocol,
    user,
    password,
    host: hosts[0].host,
    port: hosts[0].port,
    hosts,
    database: decodePart(path.split(";")[0] || ""),
    params,
  };
}

/**
 * DBeaver writes the query options in the driver's own spelling, and that
 * spelling is not stable: PostgreSQL says `sslmode`, MySQL says `useSSL`, a
 * vendor driver may say `SSL` or `characterEncoding`. The lookup ignores case
 * and the separators so one table of names covers every driver.
 */
function urlParam(fromUrl, ...names) {
  const params = cleanRecord(fromUrl && fromUrl.params);
  const wanted = names.map((name) => name.toLowerCase().replace(/[_-]/g, ""));
  for (const [key, value] of Object.entries(params)) {
    if (wanted.includes(key.toLowerCase().replace(/[_-]/g, ""))) {
      const text = trimmed(value);
      if (text) return text;
    }
  }
  return "";
}

/**
 * The TLS intent of a connection, from the DBeaver form field or the URL.
 *
 * PostgreSQL spells it `sslmode=require`, the MySQL family spells it
 * `useSSL=true|false`. Both are normalised to the plugin's own words so the
 * driver layer sees one vocabulary; an unreadable value is left to the driver's
 * default rather than guessed into a strict mode.
 */
function urlSslMode(fromUrl, fieldValue) {
  const fromField = trimmed(fieldValue).toLowerCase();
  if (fromField) return fromField;
  const sslmode = urlParam(fromUrl, "sslmode", "sslMode").toLowerCase();
  if (sslmode) return sslmode;
  const useSsl = urlParam(fromUrl, "useSSL").toLowerCase();
  if (useSsl === "false" || useSsl === "0" || useSsl === "no")
    return "disable";
  if (useSsl === "true" || useSsl === "1" || useSsl === "yes")
    return "preferred";
  return "";
}

/**
 * Network handlers that change *where* the connection goes.
 *
 * DBeaver keeps an SSH tunnel out of the connection fields: the target host is
 * `localhost` and the real endpoint lives in `configuration.handlers.ssh_tunnel`.
 * Importing such a connection as-is produces a source pointing at `localhost`,
 * which either fails or — worse — reaches an unrelated local server. The plugin
 * does not open tunnels, so these entries are reported instead of imported.
 */
function blockingHandlers(configuration) {
  const handlers = cleanRecord(configuration && configuration.handlers);
  const found = [];
  for (const [id, handler] of Object.entries(handlers)) {
    if (!handler || typeof handler !== "object") continue;
    if (handler.enabled === false) continue;
    const type = trimmed(handler.type).toUpperCase();
    const tunnel = /ssh|tunnel/i.test(id) || type === "TUNNEL";
    const proxy = /proxy/i.test(id) || type.includes("PROXY");
    if (tunnel || proxy) found.push({ id, kind: tunnel ? "ssh" : "proxy" });
  }
  return found;
}

function handlerReason(found) {
  const names = found.map((entry) => `handlers.${entry.id}`).join(", ");
  const what = found.some((entry) => entry.kind === "ssh")
    ? "an SSH tunnel"
    : "a proxy";
  return `needs ${what} (${names}); this plugin opens neither, so the connection would point at the wrong host`;
}

function mapDBeaverConnection(connection) {
  const cfg = cleanRecord(connection && connection.configuration);
  const fromUrl = parseJdbcUrl(cfg.url);
  // DBeaver labels an openGauss/GaussDB connection `generic` when it was added
  // through a JDBC URL and driver jar, so the URL scheme is the last clue.
  const kind =
    mapDBeaverProvider(
      connection && connection.provider,
      connection && connection.driver,
    ) ||
    mapDBeaverProvider("", fromUrl && fromUrl.scheme) ||
    null;
  if (!kind)
    return {
      ok: false,
      reason: `unsupported provider: ${(connection && connection.provider) || "unknown"}`,
    };
  // Checked before the fields are read: with a tunnel the fields describe the
  // tunnel's local end, so every value below would be wrong.
  const blocked = blockingHandlers(cfg);
  if (blocked.length > 0) return { ok: false, reason: handlerReason(blocked) };
  // With configurationType=URL the URL is what DBeaver actually connects with,
  // so its values win over the (possibly stale) form fields.
  const preferUrl = /^url$/i.test(trimmed(cfg.configurationType));
  const pick = (fromUrlValue, fieldValue, fallback = "") => {
    const url =
      fromUrlValue === undefined || fromUrlValue === null ? "" : fromUrlValue;
    const field =
      typeof fieldValue === "string" ? fieldValue.trim() : fieldValue;
    return (preferUrl ? url || field : field || url) ?? fallback;
  };

  if (kind === "sqlite") {
    const file =
      trimmed(cfg.database) || trimmed(cfg.url).replace(/^jdbc:sqlite:/i, "");
    if (!file)
      return { ok: false, reason: "no database file in the DBeaver entry" };
    return { ok: true, kind, config: { file }, user: "" };
  }

  if (kind === "oracle") {
    const thin = parseOracleUrl(cfg.url);
    const host = pick(thin && thin.host, trimmed(cfg.host));
    const port = Number(pick(thin && thin.port, Number(cfg.port)) || 0) || 1521;
    const serviceName =
      trimmed(cfg.serviceName) || (thin && thin.serviceName) || "";
    const sid = trimmed(cfg.sid) || (thin && thin.sid) || "";
    if (!host || (!serviceName && !sid)) {
      return {
        ok: false,
        reason: `incomplete Oracle host/service in the DBeaver entry (host=${host || "?"}, service=${
          serviceName || sid || "?"
        }, url=${trimmed(cfg.url) || "-"})`,
      };
    }
    return {
      ok: true,
      kind,
      config: {
        host,
        port,
        serviceName,
        sid,
        user: trimmed(cfg.user),
        schema: trimmed(cfg.schema),
      },
      user: trimmed(cfg.user),
    };
  }

  // A cluster URL carries every node; keep them so the driver can fail over
  // instead of silently connecting to the first host only.
  const hosts = (
    fromUrl && Array.isArray(fromUrl.hosts) ? fromUrl.hosts : []
  ).filter((entry) => entry && entry.host);
  const host = pick(
    hosts.length > 1
      ? hosts.map((entry) => entry.host).join(",")
      : fromUrl && fromUrl.host,
    trimmed(cfg.host),
  );
  const database = pick(fromUrl && fromUrl.database, trimmed(cfg.database)) || "";
  const user = pick(fromUrl && fromUrl.user, trimmed(cfg.user));
  const port =
    Number(pick(fromUrl && fromUrl.port, Number(cfg.port)) || 0) ||
    DEFAULT_PORTS[kind];
  if (!host || (kind !== "dameng" && !database)) {
    const seen = [
      `host=${host || "?"}`,
      `database=${database || "?"}`,
      `url=${trimmed(cfg.url) || "-"}`,
    ].join(", ");
    return {
      ok: false,
      reason: `incomplete host/database in the DBeaver entry (${seen})`,
    };
  }
  const config = {
    host,
    port,
    database,
    user,
    // Dameng URLs carry the schema as `?schema=…` (DM JDBC) rather than a path.
    schema: trimmed(cfg.schema) || urlParam(fromUrl, "schema") || urlParam(fromUrl, "currentSchema") || "",
    sslMode: urlSslMode(fromUrl, cfg.sslMode),
  };
  // A MySQL-family URL carries its charset in the query (`characterEncoding`,
  // or the vendor's `charset`). Dropping it on the way in turned a Chinese
  // database into mojibake for every query, while pasting the same URL into the
  // form kept it — both entry points have to produce the same source.
  const charset =
    trimmed(cfg.charset) ||
    urlParam(fromUrl, "characterEncoding") ||
    urlParam(fromUrl, "charset");
  if (charset) config.charset = charset;
  if (hosts.length > 1) {
    config.hosts = hosts.map((entry) => ({
      host: entry.host,
      port: entry.port || port,
    }));
  }
  return { ok: true, kind, config, user };
}

/**
 * DBeaver stores folder paths with `/` separators. A folder's JSON key is
 * normally the whole path ("prod/order"), while older files keep only the leaf
 * name and point at `parent`. Both forms, and the empty segments older exports
 * can leave around them, resolve to the same path here.
 */
function dbeaverFolderPath(value) {
  if (typeof value !== "string") return "";
  return value
    .trim()
    .split("/")
    .filter((part) => part.trim().length > 0)
    .join("/");
}

/**
 * The folders declared by a DBeaver workspace, followed by any folder a
 * connection points at that the file forgot to declare. DBeaver rebuilds
 * missing ancestors on load, so the scan does the same and keeps parent links
 * by path. Declaration order is kept: the Navigator shows folders in it.
 */
function dbeaverFolders(rawFolders, connections) {
  const folders = [];
  const byPath = new Map();
  const ensure = (rawPath, description) => {
    const path = dbeaverFolderPath(rawPath);
    if (!path) return "";
    const parts = path.split("/");
    let parent = null;
    for (let index = 0; index < parts.length; index += 1) {
      const current = parts.slice(0, index + 1).join("/");
      let node = byPath.get(current);
      if (!node) {
        node = { path: current, name: parts[index], parent };
        byPath.set(current, node);
        folders.push(node);
      }
      parent = current;
    }
    if (description && !byPath.get(path).description) {
      byPath.get(path).description = description;
    }
    return path;
  };
  for (const [key, value] of Object.entries(cleanRecord(rawFolders))) {
    const config = cleanRecord(value);
    const pathKey = dbeaverFolderPath(key);
    if (!pathKey) continue;
    const rawParent = dbeaverFolderPath(config.parent);
    const legacy = rawParent && pathKey !== rawParent && !pathKey.startsWith(`${rawParent}/`);
    const path = legacy ? `${rawParent}/${pathKey}` : pathKey;
    if (legacy) ensure(rawParent);
    ensure(path, typeof config.description === "string" ? config.description : "");
  }
  for (const connection of Object.values(connections)) {
    if (connection && typeof connection === "object") ensure(connection.folder);
  }
  return folders;
}

async function dbeaverDataFiles(roots) {
  const files = [];
  const collect = async (candidate) => {
    try {
      await stat(candidate);
      if (!files.includes(candidate)) files.push(candidate);
    } catch {
      /* not here */
    }
  };
  for (const root of roots) {
    const entries = await listDir(root);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name === "General") {
        await collect(join(root, "General", ".dbeaver", "data-sources.json"));
        await collect(join(root, ".dbeaver", "data-sources.json"));
        continue;
      }
      if (!/^workspace\d*$/i.test(entry.name)) continue;
      const workspace = join(root, entry.name);
      await collect(join(workspace, "General", ".dbeaver", "data-sources.json"));
      await collect(join(workspace, ".dbeaver", "data-sources.json"));
      // DBeaver puts every project in its own folder under the workspace:
      // workspace6/General, workspace6/ORACLE, workspace6/GaussDB, and so on.
      // Each project keeps its own .dbeaver/data-sources.json.
      for (const project of await listDir(workspace)) {
        if (!project.isDirectory()) continue;
        await collect(join(workspace, project.name, ".dbeaver", "data-sources.json"));
      }
    }
  }
  return files;
}

async function scanDBeaver(options = {}) {
  // The scanning endpoint must never hand a password to the page, but the
  // import path needs it to seed secrets.json, so it is opt-in here.
  const withSecrets = options.withSecrets === true;
  const existing = Array.isArray(options.existing) ? options.existing : [];
  // Anything already configured — or already seen earlier in this scan — is a duplicate.
  const taken = new Map();
  for (const profile of existing) {
    taken.set(
      sourceIdentity(
        profile.kind,
        profile.config,
        profile.config && profile.config.user,
      ),
      {
        id: profile.id,
        name: profile.name || profile.id,
      },
    );
  }
  // A caller may hand in the roots it wants scanned: the self-test points this
  // at a throwaway DBeaver home so it never depends on what happens to be saved
  // in the editor on this machine.
  const roots = Array.isArray(options.roots) ? options.roots : dbeaverRoots();
  const files = await dbeaverDataFiles(roots);

  const sources = [];
  const problems = [];
  for (const file of files) {
    const read = await readJson(file);
    if (read.error || !read.value) {
      problems.push({ file, error: read.error || "unreadable" });
      continue;
    }
    const credentialsFile = join(file, "..", "credentials-config.json");
    let credentials = null;
    try {
      credentials = decryptDBeaverCredentials(await readFile(credentialsFile));
    } catch {
      credentials = null;
    }
    const connections = cleanRecord(read.value.connections);
    const folders = dbeaverFolders(read.value.folders, connections);
    const items = [];
    for (const [id, connection] of Object.entries(connections)) {
      const folder = dbeaverFolderPath(connection && connection.folder) || null;
      const mapped = mapDBeaverConnection(connection);
      if (!mapped.ok) {
        items.push({
          id,
          name: (connection && connection.name) || id,
          provider: (connection && connection.provider) || null,
          folder,
          importable: false,
          reason: mapped.reason,
        });
        continue;
      }
      const credential = credentials ? pickCredential(credentials[id]) : null;
      const config = { ...mapped.config };
      const credentialUser = (credential && credential.user) || "";
      if (!config.user && credentialUser) config.user = credentialUser;
      const identity = sourceIdentity(mapped.kind, config, config.user);
      const duplicate = taken.get(identity) || null;
      const displayName = (connection && connection.name) || id;
      if (!duplicate) taken.set(identity, { id, name: displayName });
      items.push({
        id,
        name: displayName,
        provider: (connection && connection.provider) || null,
        driver: (connection && connection.driver) || null,
        kind: mapped.kind,
        config,
        user: config.user || "",
        target: describeTarget(mapped.kind, config),
        hasPassword: Boolean(credential && credential.password),
        folder,
        importable: true,
        alreadyImported: Boolean(duplicate),
        ...(duplicate
          ? { duplicateId: duplicate.id, duplicateName: duplicate.name }
          : {}),
        ...(withSecrets && credential && credential.password
          ? { password: credential.password }
          : {}),
      });
    }
    sources.push({
      file,
      credentialsFile,
      credentialsFound: Boolean(credentials),
      folders,
      connections: items,
    });
  }

  return { roots, sources, problems };
}

/* -------------------------------------------------------------- transport */

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

/** Same-origin guard for writes: a browser POST from our own page carries our Host. */
function sameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === request.headers.host;
  } catch {
    return false;
  }
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("request body too large"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        resolve(parsed && typeof parsed === "object" ? parsed : {});
      } catch (error) {
        reject(
          new Error(`invalid JSON body: ${(error && error.message) || error}`),
        );
      }
    });
    request.on("error", reject);
  });
}

/* ------------------------------------------------------------------- host */

/**
 * The body a failed tool call answers with.
 *
 * The tool's own answer travels on, not just its error: a refusal can carry the
 * choices that answer it (`schemas` fills the panel's picker), and dropping them
 * turns a question into a dead end. `ok`, `tool`, `error` and `message` are set
 * here so the shape of a failure does not depend on what the tool happened to
 * send.
 */
function toolFailureBody(tool, result) {
  const value = result && result.value && typeof result.value === "object" ? result.value : {};
  return {
    ...value,
    ok: false,
    tool,
    error: (result && result.value && result.value.error) || null,
    message: (result && result.text) || "the tool reported an error",
  };
}

export function createHost(options = {}) {
  const config = cleanRecord(options.config);
  const dir =
    options.dir ||
    join(process.env.DSH_HOME || join(homedir(), ".dsh"), "db-mcp");
  const startedAt = Date.now();
  const pythonCache = { at: 0, value: null };
  /* What the last `setup` said, line by line, so the page can show progress
     while a pip install is still running. `running` also keeps a second
     install from being started on top of the first. */
  const setupState = { running: false, startedAt: 0, finishedAt: 0, lines: [] };
  // Tests inject throwaway targets so they never rewrite the real editor or
  // agent config files on this machine.
  const targetsOf = options.clientTargets || clientTargets;
  const legacyFilesOf = options.legacyVscodeFiles || legacyVscodeFiles;
  // Same idea for DBeaver: a test hands in its own home so the scan reads the
  // connections it wrote, not whatever the editor happens to hold here.
  const dbeaverRootsOf = Array.isArray(options.dbeaverRoots)
    ? options.dbeaverRoots
    : null;
  /* A test-only seam. The endpoint tests have to assert on the password a
     connection attempt was actually handed, not on the JSON around it, and the
     only way to see that is to stand in for the probe. Deliberately a createHost
     option: no HTTP payload, settings.json field or CLI flag can reach it, so a
     client can never replace its own probe. */
  const probeRemoteOf =
    typeof options.probeRemote === "function" ? options.probeRemote : remoteProbe;
  /* Standalone means "there is no DSH here": `dsh-db-mcp ui` serves this same
     panel on its own port for people who only run an MCP client. Several web
     routes exist only because DSH has agents — publishing tools, narrowing a
     conversation to certain datasources, running the HTTP endpoint DSH's own
     stdio child would otherwise provide. Those are refused outright rather
     than hidden in the page alone, because a page that merely hides a button
     still has a route behind it. */
  const standalone = options.standalone === true;
  const registryFile = join(dir, REGISTRY_FILE);
  const secretsFile = join(dir, SECRETS_FILE);
  /* Where this package keeps its own files. The panel shows the docs folder and
     opens it in the file manager, because "read the docs" is a much more useful
     answer when it lands on a folder than on a name. */
  const packageDir =
    options.packageDir || fileURLToPath(new URL("..", import.meta.url));
  const docsDir = join(packageDir, "docs");
  const launcherFile = () => launcherFileFor(dir);

  const bridge = createBridge({
    ctx: options.ctx,
    /* Two different modes share this call. The DSH plugin has a ctx and
       publishes; `dsh-db-mcp ui` has neither a ctx nor an agent, so it asks for
       `publish: false` instead of handing the bridge a fake registry. */
    publish: options.publish !== false,
    config,
    packageDir:
      options.packageDir || fileURLToPath(new URL("..", import.meta.url)),
    runtimeDir: dir,
    settings: () => readSettings(),
    scope: () => readScopes(),
    setScope: (sessionId, ids) => setSessionScope(sessionId, ids),
    audit: (entry) => appendAudit(entry),
    log: (message) => {
      if (config.debug) console.log(`[db-mcp] ${message}`);
    },
  });

  async function ensureMcp() {
    try {
      return await bridge.ensure();
    } catch (error) {
      return {
        ...bridge.status(),
        phase: "failed",
        error: String((error && error.message) || error),
        /* Kept so callers can tell "the child is being swapped" apart from "the
           child refused to start": the first is 503, the second is 500. */
        code: String((error && error.code) || ""),
      };
    }
  }

  /**
   * One fixed route per relation-graph tool. The panel never reaches the
   * database itself and never borrows /mcp/call: that generic door would turn
   * every future tool into a panel endpoint, and this page is only allowed to
   * ask the six graph questions plus one trace.
   */
  async function callTool(tool, args) {
    const state = await ensureMcp();
    if (state.phase !== "ready") {
      const busy = busyResponse(state);
      if (busy) return busy;
      return {
        status: 500,
        body: {
          ok: false,
          error: state.error || "server not running",
          ...state,
        },
      };
    }
    try {
      const result = await bridge.call(tool, args, { client: "panel" });
      if (result.isError === true) return { status: 200, body: toolFailureBody(tool, result) };
      return { status: 200, body: { ok: true, tool, ...(result.value || {}) } };
    } catch (error) {
      const busy = busyResponse(error);
      if (busy) return busy;
      return {
        status: 500,
        body: { ok: false, error: String((error && error.message) || error) },
      };
    }
  }

  /**
   * A call that lands while the child is being swapped is not a failure of the
   * question — the server is restarting. 503 says "try again" and keeps the
   * response from reading like the datasource is broken.
   */
  function busyResponse(error) {
    const code = String((error && error.code) || "");
    if (code !== "stopped" && code !== "superseded") return null;
    /* This is handed both a thrown Error and the `phase: "failed"` state
       `ensureMcp` builds, which carries the message on `error` instead. Reading
       only `.message` printed "[object Object]" for the second shape. */
    const say =
      (error && typeof error.message === "string" && error.message) ||
      (error && typeof error.error === "string" && error.error) ||
      "the child was being replaced";
    return {
      status: 503,
      body: {
        ok: false,
        error: "the database server is restarting; try again in a moment",
        code: "restarting",
        detail: say,
      },
    };
  }

  /**
   * The arguments `/sql` forwards, built from named fields only.
   *
   * Every other route on this page names its tool and takes no statement; this
   * one carries the statement the user typed, which makes the body the single
   * place SQL could arrive uninvited. So the payload is never forwarded: it is
   * read field by field, and a key this function does not name — `statement`,
   * a second `sql`, whatever comes next — cannot reach the tool. The same shape
   * as `/trace`, for the same reason.
   *
   * `confirm_no_transaction` is carried exactly as the checkbox sent it, false
   * and absent included: the tool decides what consent it needs, and a route
   * that helped would be approving statements on the user's behalf.
   */
  function sqlArgsOf(payload) {
    const body = payload && typeof payload === "object" ? payload : {};
    /* The page sends the ticked boxes as a list, the CLI sends one name, and a
       blank entry must not travel as a datasource called "". */
    const list = (value) =>
      (Array.isArray(value) ? value : typeof value === "string" ? [value] : [])
        .map((item) => trimmed(item))
        .filter((item) => item);
    const sources = list(body.datasources);
    const orderBy = list(body.order_by);
    return {
      sql: trimmed(body.sql),
      datasources: sources.length ? sources : undefined,
      group: trimmed(body.group) || undefined,
      max_rows: typeof body.max_rows === "number" ? body.max_rows : undefined,
      full_text: typeof body.full_text === "boolean" ? body.full_text : undefined,
      merge: typeof body.merge === "boolean" ? body.merge : undefined,
      order_by: orderBy.length ? orderBy : undefined,
      confirm_no_transaction:
        typeof body.confirm_no_transaction === "boolean" ? body.confirm_no_transaction : undefined,
    };
  }

  async function readRegistry() {
    const read = await readJson(registryFile);
    if (read.missing)
      return { datasources: [], groups: [], error: null, code: null, missing: true };
    if (read.error)
      return {
        datasources: [],
        groups: [],
        error: read.error,
        code: "registry.invalid",
        missing: false,
      };
    /* A file that parses but is not the shape this build writes is a
       configuration error, not an empty registry. Reading it as "no sources"
       is the one failure where the page looks healthy while every source has
       vanished, so it is reported instead of swallowed. */
    const root = read.value;
    const plain = root && typeof root === "object" && !Array.isArray(root);
    if (!plain) {
      const saw = Array.isArray(root) ? "a JSON array" : typeof root;
      return {
        datasources: [],
        groups: [],
        error: `invalid registry in ${registryFile}: the file holds ${saw}, not the object this build writes.`,
        code: "registry.shape",
        missing: false,
      };
    }
    if (root.datasources !== undefined && !Array.isArray(root.datasources)) {
      const saw =
        root.datasources && typeof root.datasources === "object"
          ? "an object"
          : typeof root.datasources;
      return {
        datasources: [],
        groups: [],
        error: `invalid registry in ${registryFile}: "datasources" is ${saw}, not a list.`,
        code: "registry.shape",
        missing: false,
      };
    }
    const list = Array.isArray(root.datasources) ? root.datasources : [];
    const declared = Array.isArray(root.groups) ? root.groups : [];
    const names = [
      ...declared.map((name) => groupName(name)),
      ...list.map((item) => groupName(item && item.group)),
    ].filter(Boolean);
    return {
      datasources: list.filter((item) => item && typeof item === "object"),
      groups: [...new Set(names)],
      error: null,
      code: null,
      missing: false,
    };
  }

  /**
   * One writer at a time.
   *
   * Every mutator below reads the whole registry, changes its own part of it and
   * writes the whole thing back. Two of them interleaved lose one side's work:
   * eight concurrent `POST /datasources/save` answered eight times and left a
   * file holding a single source, because all eight read the same list before any
   * of them wrote. `writeJsonAtomic` makes each *write* atomic; it cannot make the
   * read-modify-write pair one step. This queue does.
   *
   * The chain never rejects, so one failed save cannot wedge every later write.
   * Only the registry travels through here: a route that merely reads, and the
   * slow part of a route that probes before it writes, stay outside on purpose —
   * a ten-second connection test must not hold up the Save button.
   *
   * Never call a queued function from inside another one: the chain would be
   * waiting on itself and the inner call would never run. The probe paths are the
   * reason `noteProbe` reads the registry again instead of taking the list it was
   * handed.
   */
  function serialQueue() {
    let chain = Promise.resolve();
    return function run(work) {
      const next = chain.then(work, work);
      chain = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    };
  }

  const withRegistry = serialQueue();

  /**
   * The same rule for the conversation limits. `sessions.json` is read, changed
   * and written back by five routes, and the park/restore pair arrives from a
   * session lifecycle event rather than a press — two of those can overlap, and
   * whichever wrote last used to take the other's change with it.
   */
  const withScopes = serialQueue();

  /**
   * And for the settings file, which every save of the panel reads, patches and
   * writes back. Two panels open on the same profile, or a port change racing a
   * limits change, used to resolve to whichever wrote second.
   */
  const withSettings = serialQueue();

  /**
   * Store what a probe saw, without holding the queue for the probe itself.
   *
   * The result is re-read inside the queue and merged then, so a probe that
   * started before someone else's save cannot write its own stale copy of the
   * registry back over that save. A failed note must not fail the probe.
   */
  async function noteProbe(probes) {
    const byId = new Map(probes.map((entry) => [entry.id, entry.probe]));
    if (byId.size === 0) return null;
    try {
      return await withRegistry(async () => {
        const registry = await readRegistry();
        if (registry.error) return null;
        const list = registry.datasources.map((item) =>
          byId.has(item.id) ? { ...item, lastProbe: byId.get(item.id) } : item,
        );
        await writeRegistry(list);
        return list;
      });
    } catch {
      /* the probe result still matters even if the note cannot be stored */
      return null;
    }
  }

  async function writeRegistry(datasources, groups) {
    let kept = groups;
    if (!Array.isArray(kept)) {
      const read = await readJson(registryFile);
      kept =
        read.value && Array.isArray(read.value.groups) ? read.value.groups : [];
    }
    const names = [
      ...kept.map((name) => groupName(name)),
      ...datasources.map((item) => groupName(item && item.group)),
    ].filter(Boolean);
    await writeJsonAtomic(
      registryFile,
      {
        schemaVersion: SCHEMA_VERSION,
        updatedAt: isoNow(),
        groups: [...new Set(names)],
        datasources,
      },
      0o600,
    );
  }

  /**
   * The group list that survives a delete.
   *
   * A group whose last source is deleted goes with it — keeping an empty
   * section there would leave the user with a row they never made. A group that
   * was *already* empty is different: it is a drop target the user created on
   * purpose, so it stays. `before` is the datasource list from before the
   * delete, which is what tells the two apart.
   */
  function groupsAfterDelete(before, after, groups) {
    const occupied = (list) =>
      new Set(
        list.map((item) => groupName(item && item.group)).filter(Boolean),
      );
    const wasUsed = occupied(before);
    const stillUsed = occupied(after);
    return groups.filter((name) => !wasUsed.has(name) || stillUsed.has(name));
  }

  async function readSecrets() {
    const read = await readJson(secretsFile);
    const secrets =
      read.value && cleanRecord(read.value.secrets) ? read.value.secrets : {};
    return { secrets, error: read.error || null };
  }

  /** The key that seals secrets.json, created on first use. */
  let cachedKey = null;
  async function secretKey() {
    if (!cachedKey) cachedKey = await secretbox.loadKey(dir);
    return cachedKey;
  }

  /**
   * Encrypt every plaintext password in place.
   *
   * The file is written by several code paths (save, import, delete), so sealing
   * happens here rather than at each of them: one place to get the format right.
   * Values that are already envelopes are left alone, which makes this safe to
   * run on every write.
   */
  async function sealSecrets(secrets) {
    const source = cleanRecord(secrets) ? secrets : {};
    /* The key is read only when there is something to seal. Loading it is what
       creates secret.key on disk, and a preview (`client-config --print`) must
       not leave one behind for a runtime that was never used. */
    let key = null;
    let changed = false;
    const next = {};
    for (const [id, entry] of Object.entries(source)) {
      if (!cleanRecord(entry)) {
        next[id] = entry;
        continue;
      }
      const sealed = { ...entry };
      for (const field of SECRET_FIELDS) {
        const value = sealed[field];
        if (
          typeof value !== "string" ||
          value === "" ||
          secretbox.isEnvelope(value)
        )
          continue;
        if (!key) key = await secretKey();
        sealed[field] = secretbox.encrypt(key, value, id);
        changed = true;
      }
      next[id] = sealed;
    }
    return { secrets: next, changed };
  }

  /**
   * The plaintext view of secrets.json, for the few paths that need a password
   * (a real login probe). An entry whose envelope will not open is dropped and
   * flagged, so callers can say so instead of reporting a bogus login failure.
   */
  async function plainSecrets() {
    const { secrets, error } = await readSecrets();
    let key = null;
    try {
      key = await secretKey();
    } catch (failure) {
      key = null;
    }
    const next = {};
    for (const [id, entry] of Object.entries(secrets)) {
      if (!cleanRecord(entry)) continue;
      const opened = { ...entry };
      for (const field of SECRET_FIELDS) {
        const value = opened[field];
        if (
          typeof value !== "string" ||
          value === "" ||
          !secretbox.isEnvelope(value)
        )
          continue;
        if (!key) {
          delete opened[field];
          opened.broken = true;
          continue;
        }
        try {
          opened[field] = secretbox.decrypt(key, value, id);
        } catch (failure) {
          delete opened[field];
          opened.broken = true;
        }
      }
      next[id] = opened;
    }
    return { secrets: next, error };
  }

  /** Seal what an older build left in plaintext, once per mount.
   *
   * The secrets file is written by the registry mutators too, so this one goes
   * through the same queue: reading the file here, then writing it back while a
   * save has added a password in between, would drop that password.
   */
  async function migrateSecrets() {
    return withRegistry(async () => {
      const { secrets } = await readSecrets();
      const sealed = await sealSecrets(secrets);
      if (!sealed.changed) return false;
      await writeSecrets(sealed.secrets);
      return true;
    });
  }

  async function writeSecrets(secrets) {
    // Seal on the way out so no caller can accidentally persist plaintext.
    const sealed = await sealSecrets(secrets);
    await writeJsonAtomic(
      secretsFile,
      { schemaVersion: SCHEMA_VERSION, secrets: sealed.secrets },
      0o600,
    );
  }

  /**
   * Drop the `schemas` key a registry from the earlier allow/deny build left
   * behind. That build gated reads as well; neither half survives now, so the
   * key is simply removed and nothing reads it by accident.
   */
  async function migrateSchemas() {
    return withRegistry(migrateSchemasUnlocked);
  }

  async function migrateSchemasUnlocked() {
    const registry = await readRegistry();
    if (registry.error || registry.missing) return false;
    let changed = false;
    const datasources = registry.datasources.map((item) => {
      if (!("schemas" in item) && !("writableSchemas" in item)) return item;
      changed = true;
      const { schemas, writableSchemas, ...rest } = item;
      return rest;
    });
    if (!changed) return false;
    await writeRegistry(datasources, registry.groups);
    return true;
  }

  const settingsFile = join(dir, SETTINGS_FILE);
  const auditFile = join(dir, AUDIT_FILE);

  /** Row limits the agent falls back to when it does not name one. */
  const ROW_LIMIT_DEFAULTS = { sampleRows: 20, maxRows: 200 };
  const ROW_LIMIT_CAPS = { sampleRows: 200, maxRows: 2000 };

  /* How long one statement may run, in milliseconds. 0 turns the limit off.
   *
   * This is the same knob the Python child reads as
   * `DB_MCP_STATEMENT_TIMEOUT_MS`, but kept in `settings.json` so it can be
   * changed in the panel: the environment of the child is not something a user
   * of the panel can reach, and an index build on a large table legitimately
   * needs minutes. It also drives the client-side deadline below, because a
   * statement limit larger than the MCP call budget only moves the failure from
   * the database to the transport. */
  const STATEMENT_TIMEOUT_DEFAULT_MS = 30_000;
  const STATEMENT_TIMEOUT_MIN_MS = 0;
  const STATEMENT_TIMEOUT_MAX_MS = 86_400_000;

  /* One numeric setting out of a patch.
   *
   * An out-of-range value used to be replaced by the fallback without a word, so
   * a caller that sent `maxRows: -3` or `totalMs: "abc"` got a 200 and a file
   * that disagreed with the request. `rejected` collects the fields a write
   * actually named and could not use, and the route turns that into a 400. The
   * read path passes no `rejected` and keeps falling back silently, because a
   * hand-edited file still has to load.
   *
   * Only a key the patch names is judged. A partial patch leaves every other
   * value alone, so an absent key is never an error — the panel saves one field
   * at a time and a request that resets three settings it never mentioned would
   * be a trap. */
  function numberField(source, key, low, high, fallback, label, rejected) {
    /* `undefined` is "not named", the same way the boolean and policy settings
       read it. A caller that spreads a patch object leaves explicit `undefined`
       values behind, and treating those as a value would refuse a write that
       never mentioned the field at all. */
    if (source[key] === undefined) return fallback;
    const given = source[key];
    const raw =
      typeof given === "number"
        ? given
        : typeof given === "string" && given.trim() !== ""
          ? Number(given)
          : NaN;
    if (Number.isInteger(raw) && raw >= low && raw <= high) return raw;
    if (rejected) rejected.push(`${label} must be a whole number from ${low} to ${high}`);
    return fallback;
  }

  /* A patch field that should be an object but arrived as a string would read as
     "no keys named", which means every value back to its fallback — a write that
     silently resets four settings. Report the field and leave the stored object
     alone instead. */
  function objectPatch(value, label, rejected) {
    if (value === undefined) return undefined;
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
    rejected.push(`${label} must be an object`);
    return undefined;
  }

  function rowLimits(value, rejected) {
    const source = cleanRecord(value);
    const limits = {};
    for (const key of Object.keys(ROW_LIMIT_DEFAULTS)) {
      limits[key] = numberField(
        source,
        key,
        1,
        ROW_LIMIT_CAPS[key],
        ROW_LIMIT_DEFAULTS[key],
        `limits.${key}`,
        rejected,
      );
    }
    return limits;
  }

  /** How long text cells are rendered into the model context. */
  const TEXT_POLICIES = ["auto", "full"];
  function textPolicy(value) {
    return TEXT_POLICIES.includes(value) ? value : "auto";
  }

  /* What a step may cost before a trace refuses to run it: the same four numbers
     `server/relations.py` reads out of this file. They live here so the panel can
     show and edit them; the Python side re-reads the file on every use. */
  const COST_DEFAULTS = {
    slowMs: 200,
    timingWindow: 5,
    trustSamples: 3,
    bigTableRows: 1000000,
  };
  const COST_CAPS = {
    slowMs: [10, 60000],
    timingWindow: [1, 20],
    trustSamples: [1, 20],
    bigTableRows: [1000, 1000000000],
  };

  function costSettings(value, rejected) {
    const source = cleanRecord(value);
    const cost = {};
    for (const key of Object.keys(COST_DEFAULTS)) {
      const [low, high] = COST_CAPS[key];
      cost[key] = numberField(
        source,
        key,
        low,
        high,
        COST_DEFAULTS[key],
        `cost.${key}`,
        rejected,
      );
    }
    return cost;
  }

  /* The catalog refresh limits, in milliseconds. One slow table used to be able to
     hold the connection for the engine's thirty-second statement timeout, and a
     graph with hundreds of tables could run for minutes — so both are bounded by
     default and both can be changed here.

     The numbers live in `server/catalog-limits.json` and are read from there, not
     repeated here: the panel shows them, this module clamps them and
     `server/store.py` obeys them, and three hand-kept copies would drift. The
     literals below are only a fallback for a broken install and a test asserts
     they match the file. */
  const CATALOG_LIMIT_FILE = join(
    options.packageDir || fileURLToPath(new URL("..", import.meta.url)),
    "server",
    "catalog-limits.json",
  );

  const CATALOG_LIMIT_FALLBACK = {
    defaults: {
      perTableMs: 5000, totalMs: 60000, connectTimeoutMs: 10000, watchdogMarginMs: 5000,
      connectCooldownMs: 15000,
    },
    bounds: {
      perTableMs: [500, 60000], totalMs: [1000, 600000],
      connectTimeoutMs: [1000, 120000], watchdogMarginMs: [1000, 60000],
      connectCooldownMs: [0, 300000],
    },
  };

  let catalogLimitCache = null;

  function catalogLimitSource() {
    if (catalogLimitCache) return catalogLimitCache;
    let read = null;
    try {
      read = JSON.parse(readFileSync(CATALOG_LIMIT_FILE, "utf8"));
    } catch (error) {
      read = null;
    }
    const defaults = read && typeof read === "object" ? read.defaults : null;
    const bounds = read && typeof read === "object" ? read.bounds : null;
    catalogLimitCache =
      defaults && typeof defaults === "object" && bounds && typeof bounds === "object"
        ? { defaults, bounds }
        : CATALOG_LIMIT_FALLBACK;
    return catalogLimitCache;
  }

  /** The limits as a list the panel can render: key, low, high, default. */
  function catalogRules() {
    const { defaults, bounds } = catalogLimitSource();
    const rules = [];
    for (const key of Object.keys(defaults)) {
      const pair = Array.isArray(bounds[key]) ? bounds[key] : [];
      if (pair.length !== 2) continue;
      rules.push({
        key,
        min: Number(pair[0]),
        max: Number(pair[1]),
        fallback: Number(defaults[key]),
      });
    }
    return rules;
  }

  function catalogLimits(value, rejected) {
    const source = cleanRecord(value);
    const { defaults, bounds } = catalogLimitSource();
    const catalog = {};
    for (const key of Object.keys(defaults)) {
      const fallback = Number(defaults[key]);
      const pair = Array.isArray(bounds[key]) ? bounds[key] : null;
      if (!pair || pair.length !== 2) {
        catalog[key] = fallback;
        continue;
      }
      catalog[key] = numberField(
        source,
        key,
        pair[0],
        pair[1],
        fallback,
        `catalog.${key}`,
        rejected,
      );
    }
    return catalog;
  }

  async function readSettings() {
    const read = await readJson(settingsFile);
    const value = cleanRecord(read.value);
    const port = Number(value.httpPort);
    return {
      file: settingsFile,
      error: read.error || null,
      // Writes stay off until somebody deliberately turns them on for a source.
      allowWrite: value.allowWrite === true,
      auditLog: value.auditLog !== false,
      /* Zero means keep every segment forever, which is the default: deleting
         audit history is data loss and happens only when someone asks for it. */
      auditRetentionSegments: numberField(
        value,
        "auditRetentionSegments",
        0,
        AUDIT_SEGMENT_RETENTION_MAX,
        0,
      ),
      // The HTTP endpoint is on by default: it is what outside MCP clients talk to.
      httpEnabled: value.httpEnabled !== false,
      disabledTools: Array.isArray(value.disabledTools)
        ? value.disabledTools
            .filter(
              (name) =>
                typeof name === "string" &&
                /^[a-z][a-z0-9_]{0,40}$/.test(name.trim()),
            )
            .map((name) => name.trim())
            .slice(0, 32)
        : [],
      limits: rowLimits(value.limits),
      statementTimeoutMs: numberField(
        value,
        "statementTimeoutMs",
        STATEMENT_TIMEOUT_MIN_MS,
        STATEMENT_TIMEOUT_MAX_MS,
        STATEMENT_TIMEOUT_DEFAULT_MS,
      ),
      textPolicy: textPolicy(value.textPolicy),
      cost: costSettings(value.cost),
      catalog: catalogLimits(value.catalog),
      httpPort:
        Number.isInteger(port) && port >= HTTP_PORT_MIN && port <= HTTP_PORT_MAX
          ? port
          : HTTP_PORT_DEFAULT,
      updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : null,
    };
  }

  async function readCatalogHealth() {
    // Written by the Python side when a catalog write fails. Read-only here: the
    // diagnostics card must be able to explain "not checked" previews, and the
    // reason is already scrubbed of credentials before it reaches this file.
    const read = await readJson(join(dir, "catalog-health.json"));
    const value = cleanRecord(read.value);
    const failures = Number(value.failures);
    return {
      file: join(dir, "catalog-health.json"),
      error: read.error || null,
      ok: read.missing ? true : value.lastFailure ? false : true,
      failures: Number.isFinite(failures) && failures > 0 ? Math.trunc(failures) : 0,
      lastFailure:
        typeof value.lastFailure === "string" ? value.lastFailure : null,
      lastFailureAt:
        typeof value.lastFailureAt === "string" ? value.lastFailureAt : null,
    };
  }

  /* The fields below are rebuilt from what this module understands, but a
     settings file can hold more than that: a knob a newer release added, or
     something somebody put there by hand. Writing the rebuilt object straight
     over the file deleted all of it, silently. So the raw document is read
     back and the known fields are laid over it — and inside `limits`, `cost`
     and `catalog` too, which are objects of their own. A missing or corrupt
     file contributes nothing: there is nothing in it worth keeping. */
  function keepUnknown(raw, next) {
    const base = raw.error ? {} : cleanRecord(raw.value);
    const nested = {};
    for (const key of ["limits", "cost", "catalog"]) {
      nested[key] = { ...cleanRecord(base[key]), ...next[key] };
    }
    return { ...base, ...next, ...nested };
  }

  async function readConnectHealth() {
    // Written by the Python side every time a connect attempt outlives the wait
    // the plugin gives it. Read-only here and never pruned: the writer also
    // prunes on read, and a panel that dropped lines on its own would disagree
    // with the process that actually owns the count.
    const read = await readJson(join(dir, CONNECT_HEALTH_FILE));
    const value = cleanRecord(read.value);
    const abandoned = Number(value.abandoned);
    const pending = cleanRecord(value.pending);
    return {
      file: join(dir, CONNECT_HEALTH_FILE),
      error: read.error || null,
      abandoned: Number.isFinite(abandoned) && abandoned > 0 ? Math.trunc(abandoned) : 0,
      unfinished: Object.keys(pending).length,
    };
  }

  /* A boolean setting that arrives as something else used to fall through to
     `false`, so a caller that sent `"yes"` or `1` silently switched the setting
     off. A value the plugin cannot read is not a request to disable it: keep the
     current one and report the field so the caller can see it was not applied. */
  function booleanSetting(patch, key, current, ignored) {
    if (patch[key] === undefined) return current;
    if (typeof patch[key] === "boolean") return patch[key];
    ignored.push(key);
    return current;
  }

  /* A text policy the plugin does not know is refused like a bad boolean. It used
     to fall back to "auto", which reads as a setting that was applied when it was
     not — and "auto" is not a harmless default to land on, since it is the one
     that truncates long cells. */
  function policySetting(patch, current, rejected) {
    if (patch.textPolicy === undefined) return current.textPolicy;
    if (TEXT_POLICIES.includes(patch.textPolicy)) return patch.textPolicy;
    rejected.push("textPolicy");
    return current.textPolicy;
  }

  async function writeSettings(patch) {
    return withSettings(() => writeSettingsUnlocked(patch));
  }

  async function writeSettingsUnlocked(patch) {
    const current = await readSettings();
    const ignored = [];
    const rejected = [];
    const port = Number(
      patch.httpPort === undefined ? current.httpPort : patch.httpPort,
    );
    if (
      !Number.isInteger(port) ||
      port < HTTP_PORT_MIN ||
      port > HTTP_PORT_MAX
    ) {
      return null;
    }
    /* A partial object patch keeps the values it does not mention; the panel
       saves one field at a time, and resetting the others on every keystroke
       would be a trap. A patch that is not an object at all is refused instead of
       being read as "no keys named", which would have reset all of them. */
    const limitsPatch = objectPatch(patch.limits, "limits", rejected);
    const costPatch = objectPatch(patch.cost, "cost", rejected);
    const catalogPatch = objectPatch(patch.catalog, "catalog", rejected);
    const rebuilt = {
      allowWrite: booleanSetting(patch, "allowWrite", current.allowWrite, ignored),
      auditLog: booleanSetting(patch, "auditLog", current.auditLog, ignored),
      /* Here the label and the `rejected` list matter: this is the call that has
         to tell the caller its count was refused instead of dropping it. */
      auditRetentionSegments: numberField(
        patch,
        "auditRetentionSegments",
        0,
        AUDIT_SEGMENT_RETENTION_MAX,
        current.auditRetentionSegments,
        "auditRetentionSegments",
        rejected,
      ),
      httpEnabled: booleanSetting(
        patch,
        "httpEnabled",
        current.httpEnabled,
        ignored,
      ),
      disabledTools:
        patch.disabledTools === undefined
          ? current.disabledTools
          : (Array.isArray(patch.disabledTools) ? patch.disabledTools : [])
              .filter(
                (name) =>
                  typeof name === "string" &&
                  /^[a-z][a-z0-9_]{0,40}$/.test(name.trim()),
              )
              .map((name) => name.trim())
              .slice(0, 32),
      limits: rowLimits(
        limitsPatch === undefined
          ? current.limits
          : { ...current.limits, ...limitsPatch },
        rejected,
      ),
      textPolicy: policySetting(patch, current, rejected),
      statementTimeoutMs: numberField(
        patch,
        "statementTimeoutMs",
        STATEMENT_TIMEOUT_MIN_MS,
        STATEMENT_TIMEOUT_MAX_MS,
        current.statementTimeoutMs,
        "statementTimeoutMs",
        rejected,
      ),
      cost: costSettings(
        costPatch === undefined
          ? current.cost
          : { ...current.cost, ...costPatch },
        rejected,
      ),
      catalog: catalogLimits(
        catalogPatch === undefined
          ? current.catalog
          : { ...current.catalog, ...catalogPatch },
        rejected,
      ),
      httpPort: port,
      updatedAt: isoNow(),
    };
    /* A new count is not a note for the next rotation: apply it now, or a reader
       who just asked to keep thirty segments would still see ninety. Placed before
       the write on purpose — a prune that throws must not leave the file
       half-written, and the `.catch` keeps a failed unlink from refusing the
       setting itself. */
    await pruneAuditSegments(rebuilt.auditRetentionSegments).catch(() => []);
    const next = keepUnknown(await readJson(settingsFile), rebuilt);
    await writeJsonAtomic(settingsFile, next, 0o600);
    // The caller (panel, CLI) gets the normalized view it asked about; the extra
    // keys only ever live in the file.
    return { ...rebuilt, file: settingsFile, error: null, ignored, rejected };
  }

  const scopesFile = join(dir, SCOPES_FILE);

  /** One stored limit, or null when the entry cannot be trusted. */
  function cleanScope(entry) {
    if (!entry || typeof entry !== "object") return null;
    const ids = Array.isArray(entry.ids)
      ? entry.ids
          .filter((id) => typeof id === "string" && id.trim())
          .map((id) => id.trim())
          .slice(0, MAX_SOURCES)
      : [];
    return {
      ids,
      updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : null,
    };
  }

  /**
   * `sessions` holds live limits; `archived` holds the ones parked by archiving
   * so unarchiving can give them back. Both are plain id → limit maps.
   */
  async function readScopes() {
    const read = await readJson(scopesFile);
    const value = read.value || {};
    const live =
      value && cleanRecord(value.sessions) === value.sessions
        ? value.sessions
        : {};
    const parked =
      value && cleanRecord(value.archived) === value.archived
        ? value.archived
        : {};
    const sessions = {};
    for (const [session, entry] of Object.entries(live)) {
      const clean = session ? cleanScope(entry) : null;
      if (clean) sessions[session] = clean;
    }
    const archived = {};
    for (const [session, entry] of Object.entries(parked)) {
      const clean = session ? cleanScope(entry) : null;
      if (clean) archived[session] = clean;
    }
    return { file: scopesFile, error: read.error || null, sessions, archived };
  }

  async function writeScopes(sessions, archived) {
    const payload = { schemaVersion: SCHEMA_VERSION, sessions };
    // Only written once something has been parked, so a fresh install keeps the
    // file it always had.
    if (archived && Object.keys(archived).length > 0)
      payload.archived = archived;
    await writeJsonAtomic(scopesFile, payload, 0o600);
  }

  /** Keep the parked set bounded: newest first, oldest dropped past the cap. */
  function trimArchived(archived) {
    const entries = Object.entries(archived);
    if (entries.length <= MAX_ARCHIVED) return archived;
    entries.sort((a, b) =>
      String(b[1].updatedAt || "").localeCompare(String(a[1].updatedAt || "")),
    );
    return Object.fromEntries(entries.slice(0, MAX_ARCHIVED));
  }

  async function setSessionScope(sessionId, ids) {
    return withScopes(() => setSessionScopeUnlocked(sessionId, ids));
  }

  async function setSessionScopeUnlocked(sessionId, ids) {
    const session = String(sessionId || "").trim();
    if (!session) return { error: "a conversation id is required" };
    const registry = await readRegistry();
    if (registry.error) return { error: registry.error };
    const known = new Set((registry.datasources || []).map((item) => item.id));
    const wanted = [];
    for (const id of Array.isArray(ids) ? ids : []) {
      const clean = String(id || "").trim();
      if (!clean) continue;
      if (!known.has(clean)) return { error: `unknown datasource: ${clean}` };
      if (!wanted.includes(clean)) wanted.push(clean);
    }
    const current = await readScopes();
    const sessions = { ...current.sessions };
    const archived = { ...current.archived };
    // An explicit choice for this conversation wins over a parked copy either way.
    delete archived[session];
    if (wanted.length === 0) delete sessions[session];
    else sessions[session] = { ids: wanted, updatedAt: isoNow() };
    await writeScopes(sessions, archived);
    return { ids: wanted, sessions, archived };
  }

  /**
   * Drop the limits of the sessions the caller names; unknown ids are ignored.
   * A manual removal also forgets any parked copy, so a conversation the user
   * cleared on purpose does not come back on the next unarchive.
   */
  async function removeSessionScopes(sessionsToDrop) {
    return withScopes(() => removeSessionScopesUnlocked(sessionsToDrop));
  }

  async function removeSessionScopesUnlocked(sessionsToDrop) {
    const wanted = new Set(
      (Array.isArray(sessionsToDrop) ? sessionsToDrop : [])
        .map((id) => String(id || "").trim())
        .filter(Boolean),
    );
    if (wanted.size === 0) {
      const listing = await readScopes();
      return {
        removed: [],
        sessions: listing.sessions,
        archived: listing.archived,
      };
    }
    const current = await readScopes();
    const sessions = { ...current.sessions };
    const archived = { ...current.archived };
    const removed = [];
    let parkedChanged = false;
    for (const session of wanted) {
      if (sessions[session]) {
        delete sessions[session];
        removed.push(session);
      }
      if (archived[session]) {
        delete archived[session];
        parkedChanged = true;
      }
    }
    if (removed.length > 0 || parkedChanged)
      await writeScopes(sessions, archived);
    return { removed, sessions, archived };
  }

  /**
   * Archiving hides a conversation from the panel, so its limit has to leave the
   * visible list — but the user asked for that limit, and unarchiving brings the
   * conversation back. Park it instead of dropping it.
   */
  async function parkSessionScope(sessionId) {
    return withScopes(() => parkSessionScopeUnlocked(sessionId));
  }

  async function parkSessionScopeUnlocked(sessionId) {
    const session = String(sessionId || "").trim();
    if (!session) return null;
    const current = await readScopes();
    const entry = current.sessions[session];
    if (!entry) return null;
    const sessions = { ...current.sessions };
    delete sessions[session];
    const archived = trimArchived({ ...current.archived, [session]: entry });
    await writeScopes(sessions, archived);
    return entry;
  }

  /** Hand a parked limit back when its conversation leaves the archive. */
  async function restoreSessionScope(sessionId) {
    return withScopes(() => restoreSessionScopeUnlocked(sessionId));
  }

  async function restoreSessionScopeUnlocked(sessionId) {
    const session = String(sessionId || "").trim();
    if (!session) return null;
    const current = await readScopes();
    const entry = current.archived[session];
    if (!entry) return null;
    const archived = { ...current.archived };
    delete archived[session];
    const sessions = { ...current.sessions, [session]: entry };
    await writeScopes(sessions, archived);
    return entry;
  }

  /** Forget every conversation limit at once, parked ones included. */
  async function clearSessionScopes() {
    return withScopes(() => clearSessionScopesUnlocked());
  }

  async function clearSessionScopesUnlocked() {
    const current = await readScopes();
    const removed = Object.keys(current.sessions);
    const parked = Object.keys(current.archived);
    if (removed.length > 0 || parked.length > 0) await writeScopes({}, {});
    return { removed, archived: parked, sessions: {} };
  }

  /**
   * The title the user sees in the session list. `ctx.sessionQuery` folds it from
   * the session log, so it works for archived conversations too; it is optional
   * because the panel must render without it.
   */
  const titleCache = new Map();
  async function sessionTitles(ids) {
    const wanted = (Array.isArray(ids) ? ids : [])
      .map((id) => String(id || "").trim())
      .filter(Boolean);
    if (wanted.length === 0) return {};
    const ctx = options.ctx;
    const engine =
      ctx && typeof ctx.get === "function" ? ctx.get("sessionQuery") : null;
    const now = Date.now();
    const out = {};
    for (const id of wanted) {
      const hit = titleCache.get(id);
      if (hit && now - hit.at < TITLE_CACHE_MS) {
        if (hit.title) out[id] = hit.title;
        continue;
      }
      let title = null;
      if (engine && typeof engine.readTitle === "function") {
        try {
          const snapshot = await engine.readTitle(id);
          if (
            snapshot &&
            typeof snapshot.title === "string" &&
            snapshot.title.trim()
          )
            title = snapshot.title.trim();
        } catch {
          // A missing or unreadable log simply leaves the row without a title.
        }
      }
      titleCache.set(id, { at: now, title });
      if (title) out[id] = title;
    }
    return out;
  }

  /** One listing entry per limited conversation, with the title when known. */
  async function describeScopes(listing) {
    const sessions = listing.sessions || {};
    const archived = listing.archived || {};
    const titles = await sessionTitles([
      ...Object.keys(sessions),
      ...Object.keys(archived),
    ]);
    const describe = (session, entry) => ({
      session,
      ids: entry.ids,
      updatedAt: entry.updatedAt,
      title: titles[session] || null,
    });
    return {
      sessions: Object.entries(sessions).map(([session, entry]) =>
        describe(session, entry),
      ),
      archived: Object.entries(archived).map(([session, entry]) =>
        describe(session, entry),
      ),
    };
  }

  /**
   * A conversation that disappears should not keep a limit nobody can see any
   * more: the panel only lists live sessions, so a stale entry would accumulate
   * forever. Disposal is final; archiving is not, so that case parks the limit
   * and unarchiving hands it back.
   */
  function watchSessionLifecycle() {
    const ctx = options.ctx;
    if (!ctx) return () => {};
    const on = typeof ctx.on === "function" ? ctx.on.bind(ctx) : null;
    const forget = (sessionId) => {
      const id = String(sessionId || "").trim();
      if (!id) return;
      void removeSessionScopes([id]).catch(() => {});
    };
    const park = (sessionId) => {
      const id = String(sessionId || "").trim();
      if (!id) return;
      void parkSessionScope(id).catch(() => {});
    };
    const restore = (sessionId) => {
      const id = String(sessionId || "").trim();
      if (!id) return;
      void restoreSessionScope(id).catch(() => {});
    };
    const offDisposed = on
      ? on("session/disposed", (session) => {
          if (session && session.id) forget(session.id);
        })
      : null;
    const offArchived = on
      ? on("workspace/session-archived", (request) => {
          if (request && request.sessionId) park(request.sessionId);
        })
      : null;
    const offUnarchiving = on
      ? on("workspace/session-unarchiving", (request) => {
          if (request && request.sessionId) restore(request.sessionId);
        })
      : null;
    return () => {
      if (typeof offDisposed === "function") offDisposed();
      if (typeof offArchived === "function") offArchived();
      if (typeof offUnarchiving === "function") offUnarchiving();
    };
  }

  async function appendAudit(entry) {
    const settings = await readSettings();
    if (!settings.auditLog) return;
    try {
      await mkdir(join(dir, "logs"), { recursive: true });
      await writeFile(auditFile, `${JSON.stringify(entry)}\n`, {
        encoding: "utf8",
        mode: 0o600,
        flag: "a",
      });
      const info = await stat(auditFile).catch(() => null);
      if (info && info.size > AUDIT_LIMIT_BYTES) {
        // Numbered, never overwritten: `audit.1.jsonl` is the first rotation ever,
        // and each later one takes the next free number. A race that loses its
        // rename leaves its lines in the live file, the same degradation as before.
        const name = await nextSegmentName();
        await rename(auditFile, join(dir, "logs", name)).catch(() => {});
        await pruneAuditSegments(settings.auditRetentionSegments).catch(() => []);
      }
    } catch {
      // Auditing must never break a tool call.
    }
  }

  /* Rotation never overwrites: each one takes one number above the highest
     already on disk, so `audit.1.jsonl` stays the first rotation forever. */
  async function nextSegmentName() {
    const names = await readdir(join(dir, "logs")).catch(() => []);
    let highest = 0;
    for (const name of names) {
      const match = AUDIT_SEGMENT_RE.exec(name);
      if (match) highest = Math.max(highest, Number(match[1]));
    }
    return `audit.${highest + 1}.jsonl`;
  }

  /* Retention is a count of segments, not an age: the oldest numbers go first and
     the live file is never a candidate. Zero (or below) is "keep everything" and
     costs no directory read, so the default adds nothing to a write. */
  async function pruneAuditSegments(keep) {
    const limit = Math.trunc(Number(keep) || 0);
    if (limit <= 0) return [];
    const names = await readdir(join(dir, "logs")).catch(() => []);
    const numbered = [];
    for (const name of names) {
      const match = AUDIT_SEGMENT_RE.exec(name);
      if (match) numbered.push({ name, k: Number(match[1]) });
    }
    numbered.sort((left, right) => left.k - right.k);
    const removed = [];
    // Ascending k is oldest first, so everything before the last `limit` entries
    // is the tail a segment count expires.
    for (const item of numbered.slice(0, Math.max(0, numbered.length - limit))) {
      try {
        await rm(join(dir, "logs", item.name), { force: true });
        removed.push(item.name);
      } catch {
        // Another writer may hold it; the next rotation tries again.
      }
    }
    return removed;
  }

  /* Every rotation segment this install still has, oldest first, with the live
     file last. `audit.1.jsonl` is the first rotation ever — rotation writes
     `max(k) + 1` — so ascending k is oldest-first and a page cut from the tail is
     a page cut from the newest end. Numbers above the cap are dropped from the
     read rather than from the answer: a long-lived install says it was cut. */
  async function auditSegmentFiles() {
    const names = await readdir(join(dir, "logs")).catch(() => []);
    const numbered = [];
    for (const name of names) {
      const match = AUDIT_SEGMENT_RE.exec(name);
      if (match) numbered.push({ name, k: Number(match[1]) });
    }
    numbered.sort((left, right) => left.k - right.k);
    const kept = numbered.slice(-AUDIT_READ_SEGMENTS_MAX);
    return {
      files: [...kept.map((item) => join(dir, "logs", item.name)), auditFile],
      truncated: numbered.length > AUDIT_READ_SEGMENTS_MAX,
      // The newest rotation on disk — the whole numbered set, not just the kept
      // tail, so a reported `rotated` never lies about what exists.
      newest: numbered.length
        ? join(dir, "logs", numbered[numbered.length - 1].name)
        : null,
    };
  }

  async function readAudit(options = {}) {
    const raw = options && typeof options === "object" ? options : {};
    const limit = Math.max(1, Math.min(200, Number(raw.limit) || 20));
    const offset = Math.max(0, Math.min(100000, Math.floor(Number(raw.offset) || 0)));
    const query = String(raw.query || "").trim().toLowerCase().slice(0, 200);
    const outcome =
      raw.outcome === "ok" || raw.outcome === "failed" ? raw.outcome : "";
    const client = String(raw.client || "").slice(0, 120);
    const empty = {
      entries: [],
      total: 0,
      matched: 0,
      clients: [],
      offset,
      limit,
      error: null,
      segments: [],
      segmentsTruncated: false,
      rotated: null,
    };
    // Every segment is the log, so a read spans the whole retained set instead of
    // the live file alone; `rotated` is whichever segment was written last.
    const { files, truncated, newest } = await auditSegmentFiles();
    const rotated = newest;
    const entries = [];
    const segments = [];
    for (const file of files) {
      let rawText;
      try {
        const info = await stat(file);
        rawText = await readFile(file, "utf8");
        let lines = 0;
        for (const line of rawText.split("\n")) {
          if (!line.trim()) continue;
          lines += 1;
          try {
            entries.push(JSON.parse(line));
          } catch {
            // skip a torn line
          }
        }
        segments.push({
          file,
          name: basename(file),
          lines,
          bytes: info.size,
          mtime: new Date(info.mtimeMs).toISOString(),
        });
      } catch (error) {
        // A segment that vanished between the listing and the read is skipped,
        // exactly like a torn line — unless it is the live file, whose absence
        // means there is no log to read at all.
        if (file === auditFile && error && error.code !== "ENOENT") {
          return {
            ...empty,
            rotated,
            segments: [],
            segmentsTruncated: truncated,
            error: String((error && error.message) || error),
          };
        }
      }
    }
    // The page source is the newest end of the whole set: the text and outcome
    // filters narrow it, the caller filter is applied on top, and the offset is
    // counted from that filtered newest end. `total` stays the raw line count so
    // the panel can say "12 of 430".
    const byText = entries.filter((entry) => {
      if (outcome === "ok" && entry.ok !== true) return false;
      if (outcome === "failed" && entry.ok !== false) return false;
      return auditMatches(entry, query);
    });
    /* The dropdown is built from this list, so it must not apply the client
       filter itself — picking one caller would otherwise hide all the others
       and the selection could never be changed back through the menu. */
    const clients = [...new Set(byText.map(auditClientLabel))].sort().slice(0, 50);
    /* Same label on both sides: the option the menu offers is the value the
       filter compares, so `?` (the lines with no recorded caller) is a real,
       selectable bucket instead of an option that always reads 0 of 0. */
    const matchedEntries = client
      ? byText.filter((entry) => auditClientLabel(entry) === client)
      : byText;
    // `entries` is oldest-first after the parse, so the newest end is its tail.
    const end = Math.max(0, matchedEntries.length - offset);
    return {
      entries: matchedEntries.slice(Math.max(0, end - limit), end).reverse(),
      total: entries.length,
      matched: matchedEntries.length,
      clients,
      offset,
      limit,
      error: null,
      segments,
      segmentsTruncated: truncated,
      rotated,
    };
  }

  /**
   * Where the editors and CLI agents keep their own MCP configuration.
   * Only the clients this platform actually has a file for are listed, so the
   * panel never offers a target it cannot write.
   */
  function clientTargets() {
    const home = homedir();
    const list = [];

    // VS Code 1.147+ hands MCP configuration to the Copilot harness, which reads
    // $COPILOT_HOME/mcp-config.json directly. The old per-profile mcp.json still
    // works through editor forwarding but is deprecated, and VS Code flags every
    // entry in it with a "needs to be migrated" banner. Both VS Code channels
    // share this one file, so there is a single row for them.
    const copilotRoot =
      trimmed(process.env.COPILOT_HOME) || join(home, ".copilot");
    list.push({
      id: "vscode",
      label: "Visual Studio Code",
      shape: "copilot",
      file: join(copilotRoot, "mcp-config.json"),
    });

    list.push({
      id: "cursor",
      label: "Cursor",
      shape: "mcpServers",
      file: join(home, ".cursor", "mcp.json"),
    });
    // JetBrains Air keeps every agent's servers in one file under the JetBrains
    // home, and takes the same { type, url } entry as Cursor.
    list.push({
      id: "jetbrains-air",
      label: "JetBrains Air",
      shape: "mcpServers",
      file: join(home, ".jetbrains", "mcp", "mcp.json"),
    });
    list.push({
      id: "claude-code",
      label: "Claude Code",
      shape: "mcpServers",
      file: join(home, ".claude.json"),
    });

    // Claude Desktop ships on Windows and macOS only.
    if (process.platform === "win32" || process.platform === "darwin") {
      const desktopRoot =
        process.platform === "win32"
          ? process.env.APPDATA || ""
          : join(home, "Library", "Application Support");
      if (desktopRoot) {
        list.push({
          id: "claude-desktop",
          label: "Claude Desktop",
          shape: "mcpServers",
          file: join(desktopRoot, "Claude", "claude_desktop_config.json"),
        });
      }
    }

    list.push({
      id: "codex",
      label: "Codex CLI",
      shape: "toml",
      file: join(home, ".codex", "config.toml"),
    });
    return list;
  }

  async function readLoose(file) {
    try {
      return JSON.parse(await readFile(file, "utf8"));
    } catch {
      return null;
    }
  }

  function httpUrlOf(settings) {
    const live = bridge.httpStatus();
    return live.url || `http://127.0.0.1:${settings.httpPort}/mcp`;
  }

  /**
   * The per-profile VS Code files this plugin used to write. They are deprecated
   * destinations now: VS Code forwards their entries to the Copilot harness and
   * marks each one with a migration banner, so an entry left behind both warns
   * and registers the server twice.
   */
  function legacyVscodeFiles() {
    const home = homedir();
    const root =
      process.platform === "win32"
        ? process.env.APPDATA || ""
        : process.platform === "darwin"
          ? join(home, "Library", "Application Support")
          : process.env.XDG_CONFIG_HOME || join(home, ".config");
    if (!root) return [];
    return [
      join(root, "Code", "User", "mcp.json"),
      join(root, "Code - Insiders", "User", "mcp.json"),
    ];
  }

  /** Remove this server from the deprecated profile files; returns what it cleaned. */
  async function dropLegacyVscodeEntries() {
    const cleaned = [];
    for (const file of legacyFilesOf()) {
      if (!existsSync(file)) continue;
      const parsed = await readLoose(file);
      if (!parsed || typeof parsed !== "object") continue;
      const section =
        parsed.servers && typeof parsed.servers === "object"
          ? parsed.servers
          : null;
      if (!section || !(CLIENT_ENTRY in section)) continue;
      delete section[CLIENT_ENTRY];
      await writeFile(file, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
      cleaned.push(file);
    }
    return cleaned;
  }

  /** Claude Desktop and Codex are happiest with a plain stdio entry. */
  async function stdioEntry(entryOptions = {}) {
    /* The CLI's `client-config` writes a node launcher instead of a bare python
       command: node is found on PATH, and the launcher resolves the installed
       package on every start, so the entry survives an npm upgrade. The panel
       never passes `launcher`, so its behaviour is byte-for-byte unchanged. */
    if (entryOptions.launcher) {
      /* A preview prints the entry it would write; it must not create the
         launcher file or the runtime directory while doing so. */
      if (entryOptions.preview !== true) {
        await mkdir(dir, { recursive: true });
        await writeFile(
          launcherFile(),
          launcherScript(),
          "utf8",
        );
      }
      return {
        command: "node",
        args: [launcherFile(), "mcp"],
        env: { DB_MCP_RUNTIME: dir },
      };
    }
    const live = bridge.httpStatus();
    const venvPython = join(dir, ".venv", "Scripts", "python.exe");
    const venvPosix = join(dir, ".venv", "bin", "python");
    /* `detectPython` answers with a record — `{ok, command, version, attempts}` —
       not with a path, because the panel wants to show why each candidate failed.
       Using that record as the command put `[object Object]` in the client's
       configuration file, which no client can run. The record is unwrapped here,
       so what lands in the file is always a string: the live endpoint's
       interpreter, the venv one, or the command that probed successfully. */
    const interpreter =
      live.python ||
      (existsSync(venvPython)
        ? venvPython
        : existsSync(venvPosix)
          ? venvPosix
          : ((await detectPython(config, pythonCache)) || {}).command || null);
    const entry = join(
      options.packageDir || fileURLToPath(new URL("..", import.meta.url)),
      "server",
      "main.py",
    );
    /* `DB_MCP_AUDIT` belongs in here because the process this entry starts is
       not ours: the client spawns it, its calls never reach the Host, and no
       restart of ours could ever reach it. Whoever runs the statement writes the
       line — that is this child for an outside client, and the Host for its own
       stdio child, which is started without the variable so nothing is logged
       twice. */
    return {
      command: interpreter || "python",
      args: [entry],
      env: {
        PYTHONIOENCODING: "utf-8",
        PYTHONUTF8: "1",
        DB_MCP_RUNTIME: dir,
        DB_MCP_AUDIT: "1",
      },
    };
  }

  /** Drop one `[mcp_servers.<id>]` table (and its sub-tables) from a TOML file. */
  function dropTomlTable(text, name) {
    const lines = String(text || "").split("\n");
    const kept = [];
    let skipping = false;
    for (const line of lines) {
      const header = /^\s*\[([^\]]+)\]\s*$/.exec(line);
      if (header)
        skipping =
          header[1].trim() === name || header[1].trim().startsWith(`${name}.`);
      if (!skipping) kept.push(line);
    }
    return kept
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/\s+$/, "");
  }

  /**
   * Tell the panel whether each client is present and already pointed here.
   * Clients that cannot take an HTTP URL are reported with their stdio command,
   * so the same card can explain both cases.
   */
  /* "Configured" must mean "this client is pointed at the runtime that is
     answering right now", not "a key with our name exists in the file". A file
     left behind by an old install (a temp directory that has since been deleted,
     a copy that moved) still matches the name, so the panel used to tick a client
     that would fail the moment anyone opened it. */
  function samePath(left, right) {
    if (!left || !right) return false;
    const fold = (value) => {
      const text = String(value).replace(/[\\/]+$/, "");
      return process.platform === "win32" ? text.toLowerCase() : text;
    };
    return fold(left) === fold(right);
  }

  /* A TOML basic string keeps its escapes: the file on disk holds
     "C:\\\\Users\\\\me\\\\.dsh\\\\db-mcp" for the path C:\Users\me\.dsh\db-mcp.
     Comparing the raw capture against a real path never matches on Windows,
     so every Windows entry read as "pointing somewhere else". */
  function tomlString(raw) {
    if (raw === undefined || raw === null) return null;
    return String(raw)
      .replace(/\\\\/g, "\\")
      .replace(/\\"/g, '"')
      .replace(/\\n/g, "\n")
      .replace(/\\t/g, "\t");
  }

  /** Does one written entry actually reach this runtime's stdio child or endpoint? */
  function entryPointsHere(entry, transport, url, dir) {
    if (!entry) return false;
    if (transport === "http") {
      const written = entry.url || entry.serverUrl || null;
      return Boolean(written) && samePath(String(written).replace(/\/+$/, ""), url.replace(/\/+$/, ""));
    }
    if (transport === "stdio") {
      const env = entry.env && typeof entry.env === "object" ? entry.env : null;
      const runtime = (env && env.DB_MCP_RUNTIME) || null;
      if (samePath(runtime, dir)) return true;
      /* A launcher entry names the runtime indirectly: the launcher lives in the
         runtime directory it will use, so its path is the runtime. */
      const args = Array.isArray(entry.args) ? entry.args : [];
      const launcher = args.find((item) => typeof item === "string" && /dsh-db-mcp-launcher\.mjs$/i.test(item));
      if (launcher && samePath(dirname(launcher), dir)) return true;
      /* A plain interpreter entry has no runtime hint but does name the server
         script; it is only ours when that script still exists under our package. */
      const script = args.find((item) => typeof item === "string" && /server[\\/]main\.py$/i.test(item));
      if (script) {
        const packageDir = options.packageDir || fileURLToPath(new URL("..", import.meta.url));
        return samePath(script, join(packageDir, "server", "main.py"));
      }
      return false;
    }
    return false;
  }

  async function inspectClients() {
    const settings = await readSettings();
    const url = httpUrlOf(settings);
    const clients = [];
    for (const target of targetsOf()) {
      const exists = existsSync(target.file);
      let configured = false;
      let current = null;
      let transport = null;
      let entry = null;
      if (target.shape === "toml") {
        const text = exists
          ? await readFile(target.file, "utf8").catch(() => "")
          : "";
        const declared =
          text.includes(`[mcp_servers.${CLIENT_ENTRY}]`) ||
          text.includes(`[mcp_servers.${CLIENT_ENTRY}.`);
        const found =
          /\[mcp_servers\.dsh-db-mcp\][\s\S]*?url\s*=\s*"([^"]+)"/.exec(text);
        current = found ? tomlString(found[1]) : null;
        const command = /\[mcp_servers\.dsh-db-mcp\][\s\S]*?command\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(text);
        const runtimeLine =
          /\[mcp_servers\.dsh-db-mcp\.env\][\s\S]*?DB_MCP_RUNTIME\s*=\s*"([^"]+)"/.exec(text);
        const argsLine = /\[mcp_servers\.dsh-db-mcp\][\s\S]*?args\s*=\s*\[([\s\S]*?)\]/.exec(text);
        const argList = argsLine
          ? [...argsLine[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) => tomlString(match[1]))
          : [];
        if (declared)
          transport = current
            ? "http"
            : command
              ? "stdio"
              : null;
        entry = declared
          ? {
              url: current || undefined,
              command: command ? tomlString(command[1]) : undefined,
              args: argList,
              env: runtimeLine ? { DB_MCP_RUNTIME: tomlString(runtimeLine[1]) } : undefined,
            }
          : null;
        configured = declared && entryPointsHere(entry, transport, url, dir);
      } else {
        const parsed = exists ? await readLoose(target.file) : null;
        const section =
          target.shape === "vscode"
            ? parsed && parsed.servers
            : parsed && parsed.mcpServers;
        entry = (section && section[CLIENT_ENTRY]) || null;
        current = (entry && (entry.url || entry.serverUrl)) || null;
        // The Copilot harness also accepts the legacy `local` type for stdio.
        if (entry)
          transport =
            entry.command || entry.type === "local"
              ? "stdio"
              : current
                ? "http"
                : null;
        configured = Boolean(entry) && entryPointsHere(entry, transport, url, dir);
      }
      clients.push({
        id: target.id,
        label: target.label,
        file: target.file,
        shape: target.shape,
        exists,
        configured,
        current,
        transport,
        /* Present but pointed somewhere else — the panel names that case instead
           of either ticking it or claiming the client was never set up. */
        elsewhere: Boolean(entry) && !configured,
      });
    }
    return { ok: true, url, settings, clients };
  }

  /**
   * Write one client's config entry. Every client can take either form: stdio
   * (command/args/env, no port needed) or HTTP (the shared endpoint). The caller
   * chooses; omitting transport keeps the old per-client default for API users.
   */
  async function configureClient(payload) {
    const id = trimmed(payload.client);
    const target = targetsOf().find((item) => item.id === id);
    if (!target)
      return {
        status: 404,
        body: { ok: false, error: `unknown client: ${id || "(empty)"}` },
      };
    const settings = await readSettings();
    const live = bridge.httpStatus();
    const url = httpUrlOf(settings);
    const wanted = trimmed(payload.transport);
    /* Without DSH there is exactly one transport: the stdio entry through the
       launcher. The HTTP endpoint is a DSH feature (it exists so other clients
       can share the child DSH already runs), and a config written against a
       port that this mode never opens would be a dead entry in someone's
       settings file. */
    if (standalone && wanted === "http") {
      return {
        status: 400,
        body: {
          ok: false,
          error: "this panel runs without DSH, so only the stdio entry is written",
          code: "dsh_only",
        },
      };
    }
    const transport = standalone
      ? "stdio"
      : wanted === "stdio" || wanted === "http"
        ? wanted
        : target.shape === "toml" || target.id === "claude-desktop"
          ? "stdio"
          : "http";
    // Both JSON layouts keep their servers under a named section: the deprecated
    // VS Code profile file used "servers", everything current uses "mcpServers".
    const sectionName = target.shape === "vscode" ? "servers" : "mcpServers";
    // The Copilot harness reads a portable entry, which spells out `type` and the
    // tool selection; the older per-client files take the bare entry.
    const portable = target.shape === "copilot";

    // stdio: command + args + env. TOML clients take a table, JSON clients an
    // entry under their own section.
    if (transport === "stdio") {
      /* Two front ends write a client config: `dsh-db-mcp client-config` and
         this page. They must produce the same entry, so neither of them decides
         the shape: the launcher is used whenever there is no DSH — a page that
         forgot to ask for it would otherwise write a bare `python` command that
         an upgrade silently breaks — and `launcher` stays a caller option only
         for the HTTP-era DSH panel, whose behaviour must not change. */
      const entryPackageDir =
        options.packageDir || fileURLToPath(new URL("..", import.meta.url));
      const useLauncher = standalone || payload.launcher === true;
      if (useLauncher && isNpxCache(entryPackageDir)) {
        return {
          status: 400,
          body: {
            ok: false,
            error:
              "this copy of dsh-db-mcp is running from the npx cache, which is not a stable location; install it with `npm install -g dsh-db-mcp` and configure the client from there",
            code: "npx_cache",
          },
        };
      }
      const stdio = await stdioEntry({
        launcher: useLauncher,
        preview: payload.dryRun === true,
      });
      /* The launcher resolves the package through install.json, so an entry
         written without it points at a file that will say "cannot find
         dsh-db-mcp". Written here rather than left to the caller, because the
         page has no other chance to write it. */
      const installPointer =
        useLauncher && payload.dryRun !== true
          ? writeInstallPointer(dir, entryPackageDir, PLUGIN_VERSION)
          : null;
      if (payload.dryRun) {
        const entry =
          target.shape === "toml"
            ? stdio
            : portable
              ? {
                  type: "stdio",
                  command: stdio.command,
                  args: stdio.args,
                  env: stdio.env,
                  tools: ["*"],
                }
              : { command: stdio.command, args: stdio.args, env: stdio.env };
        return {
          status: 200,
          body: {
            ok: true,
            client: target.id,
            label: target.label,
            file: target.file,
            transport,
            entry,
            preview: true,
          },
        };
      }
      if (target.shape === "toml") {
        const block = [
          `[mcp_servers.${CLIENT_ENTRY}]`,
          `command = ${JSON.stringify(stdio.command)}`,
          `args = [${stdio.args.map((item) => JSON.stringify(item)).join(", ")}]`,
          "",
          `[mcp_servers.${CLIENT_ENTRY}.env]`,
          ...Object.entries(stdio.env).map(
            ([key, value]) => `${key} = ${JSON.stringify(value)}`,
          ),
        ].join("\n");
        const existing = existsSync(target.file)
          ? await readFile(target.file, "utf8").catch(() => "")
          : "";
        const cleaned = dropTomlTable(existing, `mcp_servers.${CLIENT_ENTRY}`);
        const next = `${cleaned ? `${cleaned}\n\n` : ""}${block}\n`;
        await mkdir(dirname(target.file), { recursive: true }).catch(() => {});
        await writeFile(target.file, next, "utf8");
      } else {
        const parsed = (await readLoose(target.file)) || {};
        const section =
          parsed[sectionName] && typeof parsed[sectionName] === "object"
            ? parsed[sectionName]
            : {};
        const entry = portable
          ? {
              type: "stdio",
              command: stdio.command,
              args: stdio.args,
              env: stdio.env,
              tools: ["*"],
            }
          : { command: stdio.command, args: stdio.args, env: stdio.env };
        section[CLIENT_ENTRY] = entry;
        parsed[sectionName] = section;
        await mkdir(dirname(target.file), { recursive: true }).catch(() => {});
        await writeFile(
          target.file,
          `${JSON.stringify(parsed, null, 2)}\n`,
          "utf8",
        );
      }
      return {
        status: 200,
        body: {
          ok: true,
          client: target.id,
          label: target.label,
          file: target.file,
          transport: "stdio",
          command: stdio.command,
          /* Where the launcher's pointer was written, so a terminal caller can
             print it and a test can prove the file exists. */
          installPointer,
          cleaned: portable ? await dropLegacyVscodeEntries() : [],
        },
      };
    }

    /* A preview writes nothing either — the same promise the stdio branch keeps
       above. It comes first so `client-config --print` works on a machine where
       the endpoint is not started, which is exactly when someone reads the
       entry instead of using it. */
    if (payload.dryRun) {
      return {
        status: 200,
        body: {
          ok: true,
          client: target.id,
          label: target.label,
          file: target.file,
          transport: "http",
          url,
          entry:
            target.shape === "toml"
              ? { url }
              : portable
                ? { type: "http", url, tools: ["*"] }
                : { type: "http", url },
          preview: true,
          endpointRunning: live.running,
          cleaned: [],
        },
      };
    }
    // HTTP: every client can use the shared endpoint, but it must be running.
    if (!live.running) {
      return {
        status: 409,
        body: {
          ok: false,
          error: "the HTTP endpoint is not running",
          hint: "start it from the connection card, then configure the client again",
        },
      };
    }
    let entry;
    if (target.shape === "toml") {
      entry = { url };
      const block = [
        `[mcp_servers.${CLIENT_ENTRY}]`,
        `url = ${JSON.stringify(url)}`,
      ].join("\n");
      const existing = existsSync(target.file)
        ? await readFile(target.file, "utf8").catch(() => "")
        : "";
      const cleaned = dropTomlTable(existing, `mcp_servers.${CLIENT_ENTRY}`);
      const next = `${cleaned ? `${cleaned}\n\n` : ""}${block}\n`;
      await mkdir(dirname(target.file), { recursive: true }).catch(() => {});
      await writeFile(target.file, next, "utf8");
    } else {
      const parsed = (await readLoose(target.file)) || {};
      const section =
        parsed[sectionName] && typeof parsed[sectionName] === "object"
          ? parsed[sectionName]
          : {};
      entry = portable
        ? { type: "http", url, tools: ["*"] }
        : { type: "http", url };
      section[CLIENT_ENTRY] = entry;
      parsed[sectionName] = section;
      await mkdir(dirname(target.file), { recursive: true }).catch(() => {});
      await writeFile(
        target.file,
        `${JSON.stringify(parsed, null, 2)}\n`,
        "utf8",
      );
    }
    return {
      status: 200,
      body: {
        ok: true,
        client: target.id,
        label: target.label,
        file: target.file,
        transport: "http",
        url,
        entry,
        cleaned: portable ? await dropLegacyVscodeEntries() : [],
      },
    };
  }

  async function pythonEnv() {
    const python = await detectPython(config, pythonCache);
    const venvDir = join(dir, ".venv");
    const venvPython = join(venvDir, "Scripts", "python.exe");
    const venvPosix = join(venvDir, "bin", "python");
    const interpreter = existsSync(venvPython)
      ? venvPython
      : existsSync(venvPosix)
        ? venvPosix
        : null;
    const requirements = join(
      options.packageDir || fileURLToPath(new URL("..", import.meta.url)),
      "server",
      "requirements.txt",
    );
    let packages = null;
    if (interpreter) {
      const script = [
        "import importlib.metadata as m",
        "out = []",
        "for name in ['mcp', 'psycopg', 'py-opengauss', 'PyMySQL', 'oracledb', 'dmPython', 'cryptography']:",
        "    try:",
        "        out.append(name + '=' + m.version(name))",
        "    except Exception:",
        "        out.append(name + '=missing')",
        "print(';'.join(out))",
      ].join("\n");
      const probe = await run(interpreter, ["-c", script], 20000);
      packages = probe.ok ? probe.stdout : null;
    }
    return {
      ok: Boolean(interpreter),
      detected: python,
      venvDir,
      venvPython: interpreter,
      requirementsFile: requirements,
      requirementsPresent: existsSync(requirements),
      packages,
      error: interpreter ? null : "no virtual environment at " + venvDir,
    };
  }

  // Sharing uses a thin stdin/stdout CLI rather than a new MCP tool. The Host
  // already spawns the bundled venv Python; here we do the same for bundle_cli,
  // passing the runtime dir and reading exactly one JSON line back. `spawn`
  // (not execFile) is used because the command arrives on stdin.
  function callBundleCli(command) {
    return new Promise((resolve) => {
      const packageDir =
        options.packageDir || fileURLToPath(new URL("..", import.meta.url));
      const serverDir = join(packageDir, "server");
      const venvPython =
        process.platform === "win32"
          ? join(dir, ".venv", "Scripts", "python.exe")
          : join(dir, ".venv", "bin", "python");
      const interpreter = existsSync(venvPython) ? venvPython : "python";
      const child = spawn(interpreter, [join(serverDir, "bundle_cli.py")], {
        cwd: serverDir,
        windowsHide: true,
        env: {
          ...process.env,
          DB_MCP_RUNTIME: dir,
          PYTHONIOENCODING: "utf-8",
          PYTHONUTF8: "1",
        },
      });
      let out = "";
      let err = "";
      let settled = false;
      let timer = null;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(value);
      };
      // A refresh has a hard wall-clock budget: budget + margin for the watchdog
      // plus a little for process startup. The child is a daemon-less Python
      // process — if it ignores the deadline we kill it so no orphan survives a
      // failed refresh. Only refresh_catalog carries a deadline; the other ops
      // (export/preview/import/undo) are pure and quick.
      if (command.op === "refresh_catalog") {
        const limits = catalogLimits(command.catalog);
        const margin = limits.watchdogMarginMs ?? 5000;
        const budgetMs = Number(command.timeoutMs) > 0 ? Number(command.timeoutMs) : limits.totalMs;
        const killAfter = budgetMs + margin + 3000;
        timer = setTimeout(() => {
          child.kill();
          finish({
            ok: true,
            timedOut: true,
            checked: [],
            missing: [],
            notChecked: [],
            notCheckedReasons: {},
            error: { code: "budget", message: `the refresh exceeded ${killAfter} ms and was stopped` },
          });
        }, killAfter);
      }
      child.stdout.on("data", (chunk) => {
        out += String(chunk);
      });
      child.stderr.on("data", (chunk) => {
        err += String(chunk);
      });
      child.on("error", (error) =>
        finish({ ok: false, error: { code: "infra_error", message: String(error.message || error) } }),
      );
      child.on("close", () => {
        const lines = out.split("\n").filter((line) => line.trim());
        if (!lines.length)
          return finish({
            ok: false,
            error: { code: "infra_error", message: (err || "bundle CLI produced no output").slice(-400) },
          });
        try {
          finish(JSON.parse(lines[lines.length - 1]));
        } catch (error) {
          finish({
            ok: false,
            error: { code: "infra_error", message: "bundle CLI returned invalid JSON: " + String(error.message) },
          });
        }
      });
      child.stdin.on("error", () => {
        /* the child may close stdin first; the close handler decides the result */
      });
      child.stdin.end(JSON.stringify(command));
    });
  }

  /**
   * Create the venv and install the server's requirements.
   *
   * `onLine` receives every line of output while the command is still running.
   * Without it this function could spend ten minutes on the network in total
   * silence — the caller only learned that something was wrong once the child
   * was already gone, and then only the last few kilobytes of its chatter. The
   * command line passes a reporter and prints as it goes; the panel cannot
   * stream over a single JSON reply, so the same lines are kept in
   * `setupState` for it to poll while the request is still open, and the reply
   * adds one `reason` line that names the actual problem.
   */
  async function setupPython(progress) {
    const onLine = typeof progress === "function" ? progress : null;
    /* Two installs at once would race for the same `.venv`, and the second one
       would report failures that belong to the first. The page disables its
       button, but a reload or a second tab can still ask. */
    if (setupState.running) {
      return {
        status: 409,
        body: {
          ok: false,
          error: "an install is already running in this runtime directory",
          lines: setupState.lines,
        },
      };
    }
    /* The panel post a single JSON request and gets a single JSON reply, so it
       cannot watch a stream. The lines are kept here while the work runs and
       handed out by `GET /python/env`; the page polls that while its install
       button is busy, which is the only way it can say anything before the
       install is over. */
    const record = (line) => {
      setupState.lines.push(line);
      if (setupState.lines.length > SETUP_LOG_LINES) setupState.lines.shift();
      if (onLine) onLine(line);
    };
    const python = await detectPython(config, pythonCache);
    if (!python.ok || !python.command) {
      return {
        status: 400,
        body: {
          ok: false,
          error: "no usable Python interpreter was found on this machine",
        },
      };
    }
    const venvDir = join(dir, ".venv");
    const venvPython =
      process.platform === "win32"
        ? join(venvDir, "Scripts", "python.exe")
        : join(venvDir, "bin", "python");
    const steps = [];
    setupState.running = true;
    setupState.startedAt = Date.now();
    setupState.finishedAt = 0;
    setupState.lines = [];
    try {
    if (!existsSync(venvPython)) {
      const created = await runStreaming(
        python.command,
        ["-m", "venv", venvDir],
        180000,
        record,
        4000,
      );
      steps.push({
        step: "create venv",
        ok: created.ok,
        output: keepTail(created.stdout || created.error || "", 2000),
        ...(created.ok ? {} : { reason: created.error || "the venv could not be created" }),
      });
      if (!created.ok) return { status: 500, body: { ok: false, steps } };
    }
    const requirements = join(
      options.packageDir || fileURLToPath(new URL("..", import.meta.url)),
      "server",
      "requirements.txt",
    );
    // --timeout/--retries bound the network: pip's defaults retry a dead index
    // five times with a 15s socket timeout each, which reads as a hang. One
    // attempt that fails fast is the answer the reader can act on.
    const install = await runStreaming(
      venvPython,
      [
        "-m",
        "pip",
        "install",
        "--disable-pip-version-check",
        "--no-input",
        "--retries",
        "0",
        "--timeout",
        "15",
        "-r",
        requirements,
      ],
      300000,
      record,
      6000,
    );
    steps.push({
      step: "pip install -r server/requirements.txt",
      ok: install.ok,
      output: keepTail(install.stdout || install.error || "", 4000),
      ...(install.ok
        ? {}
        : { reason: pipReason(install.stdout, install.error) }),
    });
    if (install.ok) await bridge.restart().catch(() => {});
    return {
      status: install.ok ? 200 : 500,
      body: { ok: install.ok, steps, python: await pythonEnv() },
    };
    } finally {
      setupState.running = false;
      setupState.finishedAt = Date.now();
    }
  }

  /** What the running (or last) `setup` has said so far. */
  function setupStatus() {
    return {
      running: setupState.running,
      startedAt: setupState.startedAt || null,
      finishedAt: setupState.finishedAt || null,
      lines: setupState.lines,
    };
  }

  /**
   * Open one of the plugin's own folders in the desktop file manager.
   *
   * Only the two folders this package owns are reachable by name — the docs it
   * ships and the runtime directory it writes — so the route cannot be turned
   * into "open any path on this machine" by an origin that got one write in.
   * `start ""` is not used: it hands the path to a shell, and a path with a `&`
   * in it would then be a command. `explorer` takes it as one argument.
   */
  async function revealDir(which) {
    const wanted = trimmed(which) || "docs";
    const known = { docs: docsDir, runtime: dir };
    const target = known[wanted];
    if (!target)
      return {
        status: 400,
        body: {
          ok: false,
          error: `reveal accepts ${Object.keys(known).join(" or ")}`,
        },
      };
    if (!existsSync(target))
      return {
        status: 404,
        body: { ok: false, error: `folder not found: ${target}`, dir: target },
      };
    const opener =
      process.platform === "win32"
        ? "explorer"
        : process.platform === "darwin"
          ? "open"
          : "xdg-open";
    /* explorer returns 1 even when it opened the folder, so the exit code says
       nothing here: the check is that the process started at all. */
    const result = await new Promise((resolve) => {
      let settled = false;
      const done = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      try {
        /* windowsHide must be false here, unlike every other spawn in this
           package (they run helper processes whose console must never flash
           up). The whole point of this one is a visible window: on Windows the
           flag applies to the launched process, so explorer.exe started with
           windowsHide: true creates the folder window already hidden — the
           route answers 200 and the user sees nothing. */
        const child = spawn(opener, [target], {
          detached: true,
          stdio: "ignore",
          windowsHide: false,
        });
        child.once("error", (error) =>
          done({ ok: false, error: String((error && error.message) || error) }),
        );
        child.once("spawn", () => done({ ok: true, error: null }));
        child.unref();
      } catch (error) {
        done({ ok: false, error: String((error && error.message) || error) });
      }
    });
    if (!result.ok)
      return {
        status: 500,
        body: { ok: false, error: result.error, dir: target },
      };
    return { status: 200, body: { ok: true, dir: target, which: wanted } };
  }

  async function listDatasources() {
    const registry = await readRegistry();
    const { secrets } = await readSecrets();
    return {
      file: registryFile,
      missing: registry.missing,
      error: registry.error,
      code: registry.code ?? null,
      datasources: registry.datasources
        .map((item) => publicProfile(item, secrets))
        .filter(Boolean),
    };
  }

  /**
   * The problems that belong to no source at all.
   *
   * A sources file that will not parse, a settings file that will not parse and
   * a secrets file that will not parse are the three ways this page can start up
   * wrong while every individual source still looks fine — or, worse, while the
   * list is empty because the file could not be read. They are collected here so
   * the banner can name them next to the per-source rows instead of leaving the
   * reader with an empty page and no explanation.
   */
  async function fileProblems() {
    const found = [];
    const registry = await readRegistry();
    if (registry.error)
      found.push({
        code: registry.code || "registry.invalid",
        message: registry.error,
      });
    const settings = await readSettings();
    if (settings.error)
      found.push({ code: "settings.invalid", message: settings.error });
    const secrets = await readSecrets();
    if (secrets.error)
      found.push({ code: "secrets.invalid", message: secrets.error });
    return found;
  }

  /**
   * Every configuration problem in the registry, flattened for the page's
   * banner: the panel can show the count and the first rows without walking
   * the source list itself.
   */
  function collectProblems(datasources, files = []) {
    const rows = [];
    /* A file that will not parse comes first: it is the reason the rows below
       it may be missing altogether, and "1 problem" over an empty list would
       otherwise read as if the list were simply empty. */
    for (const file of files || []) {
      rows.push({
        id: null,
        name: null,
        level: "error",
        code: file.code,
        message: file.message,
        field: null,
      });
    }
    for (const source of datasources || []) {
      for (const problem of source.problems || []) {
        rows.push({
          id: source.id,
          name: source.name || source.id,
          level: problem.level,
          code: problem.code,
          message: problem.message,
          field: problem.field ?? null,
        });
      }
    }
    const errors = rows.filter((row) => row.level === "error").length;
    return {
      total: rows.length,
      errors,
      warnings: rows.length - errors,
      sources: new Set(rows.filter((row) => row.id).map((row) => row.id)).size,
      rows,
    };
  }

  async function health() {
    const listing = await listDatasources();
    const registry = await readRegistry();
    const problems = collectProblems(
      listing.datasources,
      await fileProblems(),
    );
    const python = await detectPython(config, pythonCache);
    /* In DSH the panel can draw an "idle, starting" answer and come back to it.
       The standalone page has no second chance: it is the only surface, so its
       first paint waits for the server and reports what is really there. A
       failure is still reported as a failure, never as a hang. */
    if (standalone) {
      try {
        await ensureMcp();
      } catch {
        /* status() below carries the error */
      }
    } else if (bridge.status().phase === "idle") {
      void ensureMcp();
    }
    const mcpState = bridge.status();
    return {
      ok: listing.error === null,
      /* The page draws itself from one health answer, and the DSH-only controls
         have to be absent rather than inert when there is no DSH. Advertising
         the mode here keeps the decision in one place instead of shipping a
         second build of client.js. */
      standalone,
      plugin: { name: PLUGIN_NAME, version: PLUGIN_VERSION, phase: "P7" },
      host: {
        node: process.version,
        platform: `${process.platform}-${process.arch}`,
        pid: process.pid,
        startedAt: new Date(startedAt).toISOString(),
        uptimeMs: Date.now() - startedAt,
      },
      python,
      runtime: {
        dir,
        registryFile,
        registryMissing: listing.missing,
        registryError: listing.error,
        secretsFile,
        keyFile: join(dir, SECRET_KEY_FILE),
        docsDir,
        docsPresent: existsSync(docsDir),
        dbeaverRoots: dbeaverRootsOf || dbeaverRoots(),
      },
      datasources: listing.datasources,
      problems,
      groups: registry.groups || [],
      settings: await readSettings(),
      catalog: await readCatalogHealth(),
      connects: await readConnectHealth(),
      http: bridge.httpStatus(),
      mcp: {
        serverName: trimmed(config.mcpServerName) || "db",
        wired: mcpState.phase === "ready",
        phase: mcpState.phase,
        error: mcpState.error,
        tools: mcpState.tools,
        python: mcpState.python,
        pid: mcpState.pid ?? null,
        command: mcpState.command,
        serverInfo: mcpState.serverInfo,
        startedAt: mcpState.startedAt,
        stderr: mcpState.stderr,
      },
    };
  }

  async function saveDatasource(payload) {
    return withRegistry(() => saveDatasourceUnlocked(payload));
  }

  async function saveDatasourceUnlocked(payload) {
    const registry = await readRegistry();
    if (registry.error)
      return { status: 500, body: { ok: false, error: registry.error } };
    const list = [...registry.datasources];
    const requestedId = trimmed(payload.id);
    const index = requestedId
      ? list.findIndex((item) => item.id === requestedId)
      : -1;
    const existing = index >= 0 ? list[index] : null;

    const normalized = normalizeInput(payload, existing);
    if (normalized.error)
      return { status: 400, body: { ok: false, error: normalized.error } };

    const profile = normalized.profile;
    if (!existing && list.length >= MAX_SOURCES) {
      return {
        status: 400,
        body: {
          ok: false,
          error: `at most ${MAX_SOURCES} datasources are supported`,
        },
      };
    }

    /* The same endpoint reached with the same login is one data source, not two:
       an agent that names it by host would otherwise have to guess which row it
       meant. Only creation is gated — rows that already exist (created before
       this rule) must stay editable and deletable. */
    if (!existing) {
      const identity = sourceIdentity(
        profile.kind,
        profile.config,
        profile.config.user,
      );
      const twin = list.find(
        (item) =>
          sourceIdentity(item.kind, item.config, item.config.user) === identity,
      );
      if (twin) {
        return {
          status: 409,
          body: {
            ok: false,
            error: `${twin.name || twin.id} already uses this connection and user`,
            existingId: twin.id,
          },
        };
      }
    }

    /* A permission belongs to the connection it was granted for, exactly like a
       password does. "This account may write" and "this source may drop tables"
       were decisions about one endpoint, one database and one account; moving the
       source to another one keeps neither. Resetting them here — rather than
       trusting whatever the request carries — is what makes the rule hold for
       every entry point at once: the panel, the standalone page and the command
       line all arrive through this function. A name change or a new password does
       not move the target, so it leaves both flags alone. */
    const moved =
      Boolean(existing) &&
      credentialTarget(existing.kind, existing.config) !==
        credentialTarget(profile.kind, profile.config);

    /* `id` is the row's name, and the "new source" form can type one that is
       already taken. Saving under it replaces the row the user did not mean to
       touch — another type, another host, another password, all gone, behind a
       `200` that reads like an ordinary success. A request that really means to
       reuse an id says so with `overwrite: true`; the panel asks once and then
       sends it. A save that keeps the same target (a rename, a new password, a
       flipped flag) is not an overwrite, so it needs no flag. */
    if (existing && moved && payload.overwrite !== true) {
      return {
        status: 409,
        body: {
          ok: false,
          code: "would_overwrite",
          error: `${existing.name || existing.id} already exists and points somewhere else`,
          existingId: existing.id,
          hint: "send overwrite: true to replace it, or pick another id",
        },
      };
    }

    let permissions = null;
    if (moved) {
      const droppedWrite = existing.readOnly === false;
      const droppedDdl = existing.allowDdl === true;
      profile.readOnly = true;
      profile.allowDdl = false;
      permissions = {
        reset: true,
        readOnly: true,
        allowDdl: false,
        droppedWrite,
        droppedDdl,
      };
    }

    if (index >= 0) list[index] = profile;
    else list.push(profile);

    /* The password goes for the same reason the permissions do: silently keeping
       it would send the old host's password to the new one on the next Test or
       query. */

    await writeRegistry(list);

    const secretChange = {};
    let nextSecrets = null;
    if (normalized.password !== undefined || moved) {
      const { secrets } = await readSecrets();
      nextSecrets = secrets;
      if (moved && normalized.password !== "") {
        /* Keep nothing from the old target; the saved value below is the one the
           user typed for the new one. */
        if (secrets[profile.id]) {
          delete secrets[profile.id];
          secretChange.cleared = true;
        }
      }
      if (normalized.password !== undefined) {
        if (normalized.password === "") {
          if (secrets[profile.id]) {
            delete secrets[profile.id];
            secretChange.cleared = true;
          }
        } else {
          secrets[profile.id] = { password: normalized.password };
          secretChange.saved = true;
        }
      }
      await writeSecrets(secrets);
    }
    if (moved) secretChange.moved = true;
    if (moved && !secretChange.saved) secretChange.needsPassword = true;

    const { secrets } = nextSecrets ? { secrets: nextSecrets } : await readSecrets();
    return {
      status: 200,
      body: {
        ok: true,
        datasource: publicProfile(profile, secrets),
        secret: secretChange,
        ...(permissions ? { permissions } : {}),
      },
    };
  }

  /**
   * One endpoint for the list checkboxes: delete, move to a group, flip the
   * read-only flag, or probe several sources in one call.
   *
   * Everything except the probe writes the registry and takes the queue. The
   * probe only records what it saw, and it can spend ten seconds per source
   * doing it — holding the queue for that would make every save wait behind a
   * batch Test, which is exactly what this queue must never do.
   */
  async function bulkDatasources(payload) {
    if (trimmed(payload.action) === "test")
      return bulkDatasourcesUnlocked(payload);
    return withRegistry(() => bulkDatasourcesUnlocked(payload));
  }

  async function bulkDatasourcesUnlocked(payload) {
    const action = trimmed(payload.action);
    const ids = Array.isArray(payload.ids)
      ? [...new Set(payload.ids.map((id) => trimmed(id)).filter(Boolean))]
      : [];
    if (!["delete", "group", "readOnly", "test"].includes(action)) {
      return {
        status: 400,
        body: {
          ok: false,
          error: `unsupported bulk action: ${action || "(empty)"}`,
        },
      };
    }
    if (ids.length === 0)
      return {
        status: 400,
        body: { ok: false, error: "ids must be a non-empty array" },
      };

    const registry = await readRegistry();
    if (registry.error)
      return { status: 500, body: { ok: false, error: registry.error } };
    const known = new Set(registry.datasources.map((item) => item.id));
    const missing = ids.filter((id) => !known.has(id));
    if (missing.length === ids.length) {
      return {
        status: 404,
        body: { ok: false, error: `unknown datasources: ${ids.join(", ")}` },
      };
    }
    const target = ids.filter((id) => known.has(id));

    if (action === "delete") {
      const list = registry.datasources.filter(
        (item) => !target.includes(item.id),
      );
      await writeRegistry(
        list,
        groupsAfterDelete(registry.datasources, list, registry.groups),
      );
      const { secrets } = await readSecrets();
      let changed = false;
      for (const id of target) {
        if (secrets[id]) {
          delete secrets[id];
          changed = true;
        }
      }
      if (changed) await writeSecrets(secrets);
      const forgotten = [];
      for (const id of target) {
        forgotten.push(...(await forgetSourceFiles(id)));
      }
      return {
        status: 200,
        body: {
          ok: true,
          action,
          affected: target.length,
          forgotten,
          datasources: list.map((item) => publicProfile(item, secrets)),
        },
      };
    }

    if (action === "test") {
      const results = [];
      // Open the envelopes once for the whole batch instead of per source.
      const opened = await plainSecrets();
      for (const id of target) {
        const stored = registry.datasources.find((item) => item.id === id);
        const result = await testProfile(stored, opened.secrets[id] || null, {
          probeTimeoutMs: Number(config.probeTimeoutMs) || 10_000,
          remote: probeRemoteOf,
          // The batch Test button is a press as well: same rule, same flag.
          manual: true,
        });
        const probe = {
          ok: result.ok,
          message: result.message,
          latencyMs: result.latencyMs,
          at: isoNow(),
          detail: result.detail || null,
        };
        results.push({ id, probe });
      }
      /* Outside the queue on purpose: this is the slow part. The result is
         merged into whatever the registry holds when the queue is free, so a
         probe that started before someone else's save cannot write its stale
         copy of the list back over that save. */
      const merged = (await noteProbe(results)) || registry.datasources;
      const { secrets } = await readSecrets();
      return {
        status: 200,
        body: {
          ok: true,
          action,
          affected: target.length,
          results,
          datasources: merged.map((item) => publicProfile(item, secrets)),
        },
      };
    }

    const next = registry.datasources.map((item) => {
      if (!target.includes(item.id)) return item;
      if (action === "group")
        return {
          ...item,
          group: trimmed(payload.group).slice(0, 48),
          updatedAt: isoNow(),
        };
      return {
        ...item,
        readOnly: payload.readOnly !== false,
        updatedAt: isoNow(),
      };
    });
    if (action === "readOnly") {
      // Turning a source writable is now a pure flag flip — writes go to every
      // schema the source can see. The DDL switch rides along when the caller
      // says so; absent means "leave it as it is".
      const ddl =
        payload.allowDdl === undefined || payload.allowDdl === null
          ? null
          : payload.allowDdl === true;
      if (ddl !== null) {
        for (const item of next) {
          if (!target.includes(item.id)) continue;
          item.allowDdl = ddl;
        }
      }
    }
    await writeRegistry(next);
    const { secrets } = await readSecrets();
    return {
      status: 200,
      body: {
        ok: true,
        action,
        affected: target.length,
        datasources: next.map((item) => publicProfile(item, secrets)),
      },
    };
  }

  /** Reorder the registry so the list keeps the order the user dragged it into. */
  async function reorderDatasources(payload) {
    return withRegistry(() => reorderDatasourcesUnlocked(payload));
  }

  async function reorderDatasourcesUnlocked(payload) {
    const ids = Array.isArray(payload.ids)
      ? payload.ids.map((id) => trimmed(id)).filter(Boolean)
      : [];
    if (ids.length === 0)
      return {
        status: 400,
        body: { ok: false, error: "ids must be a non-empty array" },
      };

    const registry = await readRegistry();
    if (registry.error)
      return { status: 500, body: { ok: false, error: registry.error } };
    const byId = new Map(registry.datasources.map((item) => [item.id, item]));
    /* A name this registry does not hold is a caller mistake, not something to
     * skip: the panel used to send a stale id (a row deleted in another tab) and
     * got a cheerful ok with the order unchanged. */
    const unknown = ids.filter((id) => !byId.has(id));
    if (unknown.length > 0)
      return {
        status: 400,
        body: {
          ok: false,
          error: `unknown datasources: ${unknown.join(", ")}`,
          hint: "reload the list; a source may have been removed or renamed",
        },
      };
    const ordered = [];
    for (const id of ids) {
      const item = byId.get(id);
      if (!item) continue;
      ordered.push(item);
      byId.delete(id);
    }
    for (const item of byId.values()) ordered.push(item);
    await writeRegistry(ordered, registry.groups);
    const { secrets } = await readSecrets();
    return {
      status: 200,
      body: {
        ok: true,
        datasources: ordered.map((item) => publicProfile(item, secrets)),
      },
    };
  }

  /**
   * User-created groups. A group is just a name shared by some sources, so
   * creating one writes an empty group, renaming rewrites the members and
   * deleting empties them.
   */
  async function listGroups() {
    const registry = await readRegistry();
    if (registry.error)
      return { status: 500, body: { ok: false, error: registry.error } };
    return { status: 200, body: { ok: true, groups: registry.groups } };
  }

  async function saveGroup(payload) {
    return withRegistry(() => saveGroupUnlocked(payload));
  }

  async function saveGroupUnlocked(payload) {
    const name = groupName(payload.name);
    const from = groupName(payload.from);
    if (!name)
      return {
        status: 400,
        body: { ok: false, error: "group name is required" },
      };
    if (name.length > 48)
      return {
        status: 400,
        body: { ok: false, error: "group name must be at most 48 characters" },
      };

    const registry = await readRegistry();
    if (registry.error)
      return { status: 500, body: { ok: false, error: registry.error } };
    if (from && from !== name && !registry.groups.includes(from)) {
      return {
        status: 404,
        body: { ok: false, error: `unknown group: ${from}` },
      };
    }
    if (name !== from && registry.groups.includes(name)) {
      return {
        status: 400,
        body: { ok: false, error: `group already exists: ${name}` },
      };
    }

    const datasources =
      from && from !== name
        ? registry.datasources.map((item) =>
            groupName(item.group) === from
              ? { ...item, group: name, updatedAt: isoNow() }
              : item,
          )
        : registry.datasources;
    const groups = [
      ...new Set(
        registry.groups
          .map((item) => (item === from ? name : item))
          .concat([name]),
      ),
    ];
    await writeRegistry(datasources, groups);
    const { secrets } = await readSecrets();
    return {
      status: 200,
      body: {
        ok: true,
        groups,
        datasources: datasources.map((item) => publicProfile(item, secrets)),
      },
    };
  }

  async function deleteGroup(payload) {
    return withRegistry(() => deleteGroupUnlocked(payload));
  }

  async function deleteGroupUnlocked(payload) {
    const name = groupName(payload.name);
    if (!name)
      return {
        status: 400,
        body: { ok: false, error: "group name is required" },
      };
    const registry = await readRegistry();
    if (registry.error)
      return { status: 500, body: { ok: false, error: registry.error } };
    if (!registry.groups.includes(name)) {
      return {
        status: 404,
        body: { ok: false, error: `unknown group: ${name}` },
      };
    }
    const datasources = registry.datasources.map((item) =>
      groupName(item.group) === name
        ? { ...item, group: "", updatedAt: isoNow() }
        : item,
    );
    const groups = registry.groups.filter((item) => item !== name);
    await writeRegistry(datasources, groups);
    const { secrets } = await readSecrets();
    return {
      status: 200,
      body: {
        ok: true,
        groups,
        datasources: datasources.map((item) => publicProfile(item, secrets)),
      },
    };
  }

  /* The graph, the scenes and the cached directory are stored per datasource id
     (relations/<id>.json, scenes/<id>.json, catalog/<id>.json and one
     catalog/<id>__<schema>.json per schema). They are not part of the registry,
     so removing a source used to leave all of them behind — and the next source
     registered under the same id inherited a graph whose tables may not exist in
     its database. Deleting a source now deletes its files too; a failure here
     must not undo the deletion, so it is reported instead of thrown. */
  async function forgetSourceFiles(id) {
    const wouldRemove = [];
    const remove = async (target) => {
      try {
        await rm(target, { force: true });
        wouldRemove.push(target);
      } catch (error) {
        wouldRemove.push(`${target} (kept: ${String((error && error.message) || error)})`);
      }
    };
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/.test(id)) return wouldRemove;
    await remove(join(dir, "relations", `${id}.json`));
    await remove(join(dir, "scenes", `${id}.json`));
    const catalogDir = join(dir, "catalog");
    let names = [];
    try {
      names = await readdir(catalogDir);
    } catch {
      names = [];
    }
    for (const name of names) {
      if (name === `${id}.json` || name.startsWith(`${id}__`)) {
        await remove(join(catalogDir, name));
      }
    }
    return wouldRemove;
  }

  async function deleteDatasource(payload) {
    return withRegistry(() => deleteDatasourceUnlocked(payload));
  }

  async function deleteDatasourceUnlocked(payload) {
    const id = trimmed(payload.id);
    if (!id)
      return { status: 400, body: { ok: false, error: "id is required" } };
    const registry = await readRegistry();
    if (registry.error)
      return { status: 500, body: { ok: false, error: registry.error } };
    const list = registry.datasources.filter((item) => item.id !== id);
    if (list.length === registry.datasources.length) {
      return {
        status: 404,
        body: { ok: false, error: `unknown datasource: ${id}` },
      };
    }
    await writeRegistry(
      list,
      groupsAfterDelete(registry.datasources, list, registry.groups),
    );
    const { secrets } = await readSecrets();
    if (secrets[id]) {
      delete secrets[id];
      await writeSecrets(secrets);
    }
    const forgotten = await forgetSourceFiles(id);
    return {
      status: 200,
      body: {
        ok: true,
        removed: id,
        forgotten,
        datasources: list.map((item) => publicProfile(item, secrets)),
      },
    };
  }

  /* `/relations/discover` reads one schema, and the panel's button does not name
     one. Before the tool grew the question, that silently read `public`; now it
     is refused, which is the right answer for a model and a dead end for a
     button. So the host asks the same catalogue the structure page uses: one
     schema answers itself, several come back as a list the panel can offer.

     `/relations/mine` deliberately has no pre-flight: it only reaches the
     catalogue when the audit log held pairs, and nothing can see that from out
     here. The tool asks, after the pairs are in hand.

     The list is bare names on purpose: it feeds a dropdown, where the names are
     the choices and there is nothing to describe. The tool's own refusal carries
     the table count instead, because that one is read by a model that has to put
     the choice into words — and the count here would be a lie anyway, since it
     would come from a `list_tables` reply that may be truncated. */
  async function resolveScanSchema(payload) {
    const named = trimmed(payload.schema);
    if (named) return { schema: named };
    const id = trimmed(payload.datasource);
    if (!id) return { schema: undefined };
    try {
      const registry = await readRegistry();
      const profile = registry.error
        ? null
        : registry.datasources.find((item) => item.id === id) || null;
      const result = await bridge.call("list_tables", { datasource: id }, { audit: false });
      const value = result.value || {};
      if (value.ok === false) return { schema: undefined };
      const schemas = scanCandidates(profile && profile.kind, schemaListing(value).schemas);
      if (schemas.length === 1) return { schema: schemas[0] };
      if (schemas.length === 0) return { schema: undefined };
      return {
        error: {
          ok: false,
          error: {
            code: "needs_schema",
            message: `this source holds tables in ${schemas.length} schemas, so reading the foreign keys needs one: ${schemas.join(", ")}`,
            hint: "pick a schema and send it as 'schema'; the panel offers the list next to the import button",
          },
          schemas,
        },
      };
    } catch (error) {
      /* A source that cannot be reached is not a schema question: let the tool
         answer with its own connection error. */
      return { schema: undefined };
    }
  }

  /**
   * The schemas worth offering for a foreign-key read.
   *
   * `list_tables` deliberately lists the engine's own catalogues, but two of
   * them hold no user foreign keys and the Python side skips them outright
   * (`user_schemas` excludes `pg_catalog` and `information_schema`). Offering
   * them here would put a choice in the picker that the tool then answers with
   * "no keys" — a dead end dressed up as an option. The other engine schemas
   * (`db4ai`, `dbe_perf`, `gaussdb`, `ops`) do hold tables and are kept: a
   * schema the catalogue cannot name is one the caller cannot pass at all.
   */
  function scanCandidates(kind, schemas) {
    const list = Array.isArray(schemas) ? schemas.map((name) => String(name)) : [];
    if (kind !== "postgres" && kind !== "gauss") return list;
    return list.filter(
      (name) => name !== "pg_catalog" && name !== "information_schema" && !name.startsWith("pg_"),
    );
  }

  /* The SQL page's completion needs table names, and the names it can use are
     already on disk: every `list_tables` and every `describe_table` leaves a
     `catalog/<id>.json` behind. Reading those files is the difference between a
     completion that answers at once and one that opens a database connection
     per keystroke, so this touches no database, no Python child and no network —
     it lists one directory and parses what is in it.

     The naming is `server/store.py`'s: `<id>.json`, plus one `<id>__<schema>.json`
     per schema. It is deliberately not re-derived here. The directory is listed
     and the names are matched, so a change on the Python side cannot leave the
     two disagreeing about which file holds which source. */
  const CATALOG_TABLE_CAP = 2000;
  /* The most sources one completion may ask about. 16 is `server/aggregate.py`'s
     `MAX_FANOUT`: offering names for more sources than a statement can run on
     would suggest a fan-out the tool goes on to refuse. */
  const CATALOG_FANOUT_CAP = 16;
  async function readCatalog(ids) {
    const catalogDir = join(dir, "catalog");
    let names = [];
    try {
      names = await readdir(catalogDir);
    } catch {
      /* A source that was never listed has no directory to read either, and that
         is an answer rather than a failure: the caller reports it as `missing`. */
      names = [];
    }
    /* Null-prototype, because the keys are whatever the caller named: a source
       called `__proto__` would otherwise set this object's prototype instead of
       adding an entry, and the source would vanish from the answer. */
    const sources = Object.create(null);
    for (const id of ids) {
      /* A source's own files, with the schema-free one read last. Two files can
         both know a table, and the named one was written for one schema while the
         plain one predates schemas altogether — so the named files answer first
         and the fallback only fills what they did not. `catalog_schemas` reads
         them in that order for the same reason. */
      const plain = `${id}.json`;
      const own = names
        .filter(
          (name) =>
            name.endsWith(".json") &&
            (name === plain || name.startsWith(`${id}__`)),
        )
        .sort((left, right) => {
          if (left === plain) return 1;
          if (right === plain) return -1;
          return left < right ? -1 : left > right ? 1 : 0;
        });
      const byName = new Map();
      /* A file that is there and cannot be read is not the same answer as no
         file at all: it means "nothing is known", and calling it an empty
         catalogue would leave the reader with no completion, no cold note and no
         retry — the silent nothing this route exists to avoid. `readJson` says
         which happened, so the difference can be kept. */
      let unreadable = false;
      for (const name of own) {
        const read = await readJson(join(catalogDir, name));
        if (read.error) unreadable = true;
        const doc = cleanRecord(read.value);
        const tables = cleanRecord(doc.tables);
        /* The schema a file's tables belong to: the document's own word when it
           has one, otherwise the suffix of its name (`<id>__<schema>.json`).
           Tables written before a key carried its schema are bare inside such a
           file; qualifying them here makes an old cache read like a new one. A
           key that already says which schema it belongs to keeps its spelling. */
        const fileSchema =
          name === plain
            ? (typeof doc.schema === "string" ? doc.schema : "")
            : name.slice(id.length + 2, name.length - ".json".length);
        for (const [table, entry] of Object.entries(tables)) {
          const columns = cleanRecord(cleanRecord(entry).columns);
          /* the columns already held are spread second, so the first file to
             mention a table wins a disagreement about one of its columns. Only
             names and types travel: `readAt` is freshness, and completion has no
             use for it. */
          const key = fileSchema && !table.startsWith(`${fileSchema}.`) ? `${fileSchema}.${table}` : table;
          byName.set(key, { ...columns, ...(byName.get(key) || {}) });
        }
      }
      const all = [...byName.keys()].sort();
      sources[id] = {
        tables: all
          .slice(0, CATALOG_TABLE_CAP)
          .map((table) => ({ name: table, columns: byName.get(table) })),
        /* The cap keeps a catalogue of a thousand tables from arriving whole on
           every page load, but a cut list that does not say it is cut reads as
           the whole list. */
        truncated: all.length > CATALOG_TABLE_CAP,
        /* `missing` is "nothing is known about this source's tables", which is
           true both when no file was ever written and when the only file there
           could not be read. Both leave the reader needing the same instruction,
           so both are answered the same way. */
        missing: own.length === 0 || (all.length === 0 && unreadable),
      };
    }
    return { sources };
  }

  /**
   * Read-only schema browsing for the panel (P7). It only calls list_tables and
   * describe_table, so it can never run SQL.
   */
  async function inspectSchema(search) {
    const id = trimmed(search.get("datasource"));
    if (!id) return [400, { ok: false, error: "datasource is required" }];
    const registry = await readRegistry();
    if (registry.error) return [500, { ok: false, error: registry.error }];
    const profile = registry.datasources.find((item) => item.id === id) || null;
    if (!profile)
      return [404, { ok: false, error: `unknown datasource: ${id}` }];
    const table = trimmed(search.get("table"));
    const schema = trimmed(search.get("schema"));
    const target = describeTarget(profile.kind, profile.config);

    try {
      if (!table) {
        const args = schema ? { datasource: id, schema } : { datasource: id };
        // The structure view offers "include the engine's own schemas" and a way
        // past the reply cap; both are query flags here rather than new endpoints,
        // so one page still maps to one tool call.
        const wide = Number(search.get("limit"));
        if (Number.isFinite(wide) && wide > 0) args.limit = Math.floor(wide);
        const result = await bridge.call("list_tables", args, { audit: false });
        const value = result.value || {};
        if (value.ok === false) {
          return [
            200,
            {
              ok: false,
              datasource: id,
              target,
              error: value.error || { message: "list_tables failed" },
            },
          ];
        }
        const listed = schemaListing(value);
        return [
          200,
          {
            ok: true,
            datasource: id,
            target,
            tables: listed.tables,
            schemas: listed.schemas,
            truncated: listed.truncated,
            total: listed.total,
          },
        ];
      }
      const args = schema
        ? { datasource: id, table, schema }
        : { datasource: id, table };
      const result = await bridge.call("describe_table", args, {
        audit: false,
      });
      const value = result.value || {};
      if (value.ok === false) {
        return [
          200,
          {
            ok: false,
            datasource: id,
            target,
            table,
            error: value.error || { message: "describe_table failed" },
          },
        ];
      }
      return [
        200,
        {
          ok: true,
          datasource: id,
          target,
          table: value.table || table,
          schema: value.schema || null,
          columns: value.columns || [],
          primaryKey: value.primaryKey || [],
        },
      ];
    } catch (error) {
      return [
        503,
        {
          ok: false,
          error: String((error && error.message) || error),
          hint: "start the MCP server from the panel and try again",
        },
      ];
    }
  }

  async function remoteProbe(profile, password, manual = false) {
    const args = profile.id
      ? { datasource: profile.id }
      : {
          kind: profile.kind,
          config: profile.config,
          read_only: Boolean(profile.readOnly),
        };
    if (password) args.password = password;
    // A person pressed Test. The MCP server treats this as "try now instead of
    // answering from the retry window", which is why the flag has to travel with
    // the call rather than be decided here.
    if (manual) args.manual = true;
    const result = await bridge.call("test_connection", args, { audit: false });
    return result.value;
  }

  async function testDatasource(payload) {
    const probeOptions = {
      probeTimeoutMs: Number(config.probeTimeoutMs) || 10_000,
      remote: probeRemoteOf,
      // Every route into this function is a person: the single-source Test button,
      // the batch action and the inline "test before saving" form all come from a
      // press in the panel. Nothing automatic calls it.
      manual: true,
    };
    const id = trimmed(payload.id);
    const registry = await readRegistry();
    const stored = id
      ? registry.datasources.find((item) => item.id === id) || null
      : null;

    let profile;
    /* A draft that no longer points where the saved source pointed must not be
       tested as that source: the server would resolve the stored secret from the
       id and log in to the new host with the old password. */
    let movedFromStored = false;
    if (payload.kind && payload.config) {
      const normalized = normalizeInput(
        { ...payload, id: id || "probe" },
        null,
      );
      if (normalized.error)
        return { status: 400, body: { ok: false, error: normalized.error } };
      profile = normalized.profile;
      movedFromStored =
        Boolean(stored) &&
        credentialTarget(stored.kind, stored.config) !==
          credentialTarget(profile.kind, profile.config);
      profile.id = stored && !movedFromStored ? stored.id : null;
    } else if (stored) {
      profile = stored;
    } else {
      return {
        status: 404,
        body: { ok: false, error: `unknown datasource: ${id || "(none)"}` },
      };
    }

    const { secrets } = await plainSecrets();
    // A password typed into the form wins: it is the one the person just wrote.
    // The stored secret is only an option while the draft still points at the
    // place it was saved for.
    const supplied =
      typeof payload.password === "string" ? payload.password : "";
    const credential = probeCredential({
      stored: profile.id ? secrets[profile.id] : null,
      supplied,
      moved: false,
    });
    const secret = credential.secret;
    if (secret && secret.broken) {
      return {
        status: 200,
        body: {
          ok: true,
          probe: {
            ok: false,
            code: "probe.broken_secret",
            message:
              "the stored password cannot be decrypted — re-enter it in Edit",
            latencyMs: 0,
            at: isoNow(),
            detail: null,
          },
          target: describeTarget(profile.kind, profile.config),
        },
      };
    }
    const result = await testProfile(profile, secret, probeOptions);
    const probe = {
      ok: result.ok,
      // Stored with the probe so a row redrawn days later still knows what kind
      // of failure it is showing, not only the English sentence written then.
      code: result.code || null,
      message: result.message,
      latencyMs: result.latencyMs,
      at: isoNow(),
      detail: result.detail || null,
    };

    if (stored) {
      /* Same rule as the batch: the probe happened outside the queue, so the
         note is merged into the registry as it stands now, not into the copy
         that was read before the probe started. */
      await noteProbe([{ id: stored.id, probe }]);
    }
    return {
      status: 200,
      body: {
        ok: true,
        probe,
        target: result.target || describeTarget(profile.kind, profile.config),
      },
    };
  }

  async function importDatasources(payload) {
    return withRegistry(() => importDatasourcesUnlocked(payload));
  }

  async function renameDbeaverConnection(payload) {
    const id = trimmed(payload && payload.id);
    const name = trimmed(payload && payload.name);
    const requestedFile = trimmed(payload && payload.file);
    if (!id) return { status: 400, body: { ok: false, error: "id is required" } };
    if (!name) return { status: 400, body: { ok: false, error: "name is required" } };
    if (name.length > 64)
      return { status: 400, body: { ok: false, error: "name must be at most 64 characters" } };
    if (!requestedFile)
      return { status: 400, body: { ok: false, error: "file is required" } };
    return withRegistry(async () => {
      const roots = dbeaverRootsOf || dbeaverRoots();
      const files = await dbeaverDataFiles(Array.isArray(roots) ? roots : []);
      const wanted = resolve(requestedFile);
      const file = files.find((candidate) => {
        const found = resolve(candidate);
        return process.platform === "win32"
          ? found.toLowerCase() === wanted.toLowerCase()
          : found === wanted;
      });
      if (!file)
        return {
          status: 404,
          body: { ok: false, error: "DBeaver data-sources.json not found; rescan the import page" },
        };
      const read = await readJson(file);
      if (read.error || read.missing)
        return { status: 500, body: { ok: false, error: read.error || "DBeaver file is unreadable" } };
      const connections =
        read.value && typeof read.value === "object" && !Array.isArray(read.value)
          ? read.value.connections
          : null;
      if (!connections || typeof connections !== "object" || Array.isArray(connections))
        return { status: 500, body: { ok: false, error: "DBeaver file has no connections object" } };
      if (!Object.prototype.hasOwnProperty.call(connections, id))
        return {
          status: 404,
          body: { ok: false, error: "connection not found in DBeaver" },
        };
      const connection = connections[id];
      if (!connection || typeof connection !== "object" || Array.isArray(connection))
        return {
          status: 500,
          body: { ok: false, error: "DBeaver connection entry is not an object" },
        };
      if (connection.name === name)
        return { status: 200, body: { ok: true, file, connection: { id, name } } };
      const next = {
        ...read.value,
        connections: { ...connections, [id]: { ...connection, name } },
      };
      try {
        const info = await stat(file);
        await writeTextAtomic(file, formatJsonLike(read.raw, next), info.mode & 0o777);
      } catch (error) {
        return {
          status: 500,
          body: { ok: false, error: `could not update DBeaver: ${String((error && error.message) || error)}` },
        };
      }
      return { status: 200, body: { ok: true, file, connection: { id, name } } };
    });
  }

  /** Export the registry (or a chosen subset) as one bundle, passwords sealed. */
  async function exportDatasourceBundle(ids, passphrase, options = {}) {
    const plaintext = Boolean(options && options.plaintext === true);
    const registry = await readRegistry();
    if (registry.error)
      return { status: 500, body: { ok: false, error: registry.error } };
    const chosen = Array.isArray(ids)
      ? ids.map((id) => trimmed(id)).filter(Boolean)
      : [];
    const profiles = chosen.length
      ? registry.datasources.filter((item) => chosen.includes(item.id))
      : registry.datasources;
    if (chosen.length && profiles.length !== chosen.length) {
      const found = new Set(profiles.map((item) => item.id));
      return {
        status: 400,
        body: {
          ok: false,
          error: `unknown datasource: ${chosen.find((id) => !found.has(id))}`,
        },
      };
    }
    const secrets = (await readSecrets()).secrets || {};
    /* Passwords leave sealed under the passphrase the caller sent, so the
       plaintext view is only read when there is a passphrase to seal with. An
       export without one is still allowed and simply carries no passwords. */
    const plain = (trimmed(passphrase) || plaintext)
      ? (await plainSecrets()).secrets || {}
      : {};
    return {
      status: 200,
      body: {
        ok: true,
        bundle: buildDatasourceBundle(profiles, secrets, plain, passphrase, plaintext),
        ...(plaintext ? { plaintext: true } : {}),
      },
    };
  }

  /** Plan a received bundle without changing the registry. */
  async function previewDatasourceBundle(payload) {
    const parsed = parseDatasourceBundle(payload, payload && payload.passphrase);
    if (parsed.error)
      return {
        status: 400,
        body: { ok: false, error: parsed.error, code: parsed.code },
      };
    const registry = await readRegistry();
    if (registry.error)
      return { status: 500, body: { ok: false, error: registry.error } };
    const plan = planDatasourceBundle(parsed.bundle.sources, registry);
    /* The plan carries the password each source brought, but the answer does not
       echo a password back over the wire: the page only needs to know whether
       there is one. */
    const view = (steps) =>
      steps.map((step) => {
        const { password, ...rest } = step;
        return { ...rest, hasPassword: Boolean(password) };
      });
    return {
      status: 200,
      body: {
        ok: true,
        fingerprint: parsed.bundle.fingerprint,
        fingerprintMatches: parsed.fingerprintMatches,
        sealed: parsed.sealed,
        plan: {
          new: view(plan.new),
          update: view(plan.update),
          unchanged: view(plan.unchanged),
        },
        counts: {
          new: plan.new.length,
          update: plan.update.length,
          unchanged: plan.unchanged.length,
        },
        sources: parsed.bundle.sources.map((source) => ({
          id: source.id,
          name: source.name,
          kind: source.kind,
          hasSecret: source.hasSecret === true,
          hasPassword: Boolean(source.password),
          target: describeTarget(source.kind, source.config),
        })),
      },
    };
  }

  /** Apply the previewed bundle, saving any password the file carried. */
  async function importDatasourceBundleUnlocked(payload) {
    const parsed = parseDatasourceBundle(payload, payload && payload.passphrase);
    if (parsed.error)
      return {
        status: 400,
        body: { ok: false, error: parsed.error, code: parsed.code },
      };
    if (payload.fingerprint && String(payload.fingerprint) !== parsed.bundle.fingerprint)
      return {
        status: 409,
        body: {
          ok: false,
          error: "the bundle changed since the preview; preview it again",
        },
      };
    const registry = await readRegistry();
    if (registry.error)
      return { status: 500, body: { ok: false, error: registry.error } };
    const plan = planDatasourceBundle(parsed.bundle.sources, registry);
    const list = [...registry.datasources];
    const secrets = (await readSecrets()).secrets || {};
    const imported = [];
    const updated = [];
    const withPassword = [];
    let secretsChanged = false;
    /* Saving the password the file carried is what makes this a transfer and not
       a hint. It goes through `writeSecrets`, which seals it, so nothing lands
       in plaintext.
     *
     * A password is saved when this machine has none for that source, or when
       the endpoint moved — the old password belonged to the old endpoint and
       cannot open the new one. A working local password is otherwise left alone:
       the person who typed it knows something the file does not. */
    const keepPassword = (id, step) => {
      if (!step.password) return;
      const held = cleanRecord(secrets[id]) || {};
      const hasLocal = SECRET_FIELDS.some((field) => trimmed(held[field]));
      const moved = Array.isArray(step.changes) && step.changes.includes("config");
      if (hasLocal && !moved) return;
      secrets[id] = { ...held, password: step.password };
      secretsChanged = true;
      withPassword.push(id);
    };
    for (const step of plan.new) {
      if (list.length >= MAX_SOURCES)
        return {
          status: 400,
          body: {
            ok: false,
            error: `at most ${MAX_SOURCES} datasources are supported`,
          },
        };
      list.push(step.profile);
      imported.push(step.id);
      keepPassword(step.profile.id, step);
    }
    for (const step of plan.update) {
      // Preserve local history/probe state: an export does not carry either.
      const next = { ...step.profile };
      const index = list.findIndex((item) => item.id === step.id);
      if (index >= 0) {
        next.createdAt = list[index].createdAt;
        next.lastProbe = list[index].lastProbe ?? null;
        list[index] = next;
      }
      updated.push(step.id);
      keepPassword(step.id, step);
    }
    /* A source the file and the registry already agree on is "unchanged", which
       is about its settings — not about its password. Skipping these would drop
       the password in exactly the case the bundle exists for: a machine that has
       the registry (a copied `datasources.json`, an upgraded install) but lost
       `secrets.json`, where every source previews as unchanged and the file is
       the only thing that still knows the passwords. `keepPassword` still leaves
       a working local password alone. */
    for (const step of plan.unchanged) keepPassword(step.id, step);
    if (imported.length || updated.length) {
      await writeRegistry(list);
    }
    if (secretsChanged) await writeSecrets(secrets);
    return {
      status: 200,
      body: {
        ok: true,
        imported,
        updated,
        unchanged: plan.unchanged.map((step) => step.id),
        withPassword,
        needsPassword: [
          ...plan.new
            .filter((step) => step.hasSecret && !step.password)
            .map((step) => step.id),
          ...plan.update
            .filter((step) => step.needsPassword)
            .map((step) => step.id),
        ],
        datasources: list.map((item) => publicProfile(item, secrets)),
      },
    };
  }

  async function importDatasourceBundle(payload) {
    return withRegistry(() => importDatasourceBundleUnlocked(payload));
  }

  async function importDatasourcesUnlocked(payload) {
    const ids = Array.isArray(payload.ids)
      ? payload.ids.map((id) => trimmed(id)).filter(Boolean)
      : [];
    if (ids.length === 0)
      return { status: 400, body: { ok: false, error: "ids is required" } };
    const registry = await readRegistry();
    if (registry.error)
      return { status: 500, body: { ok: false, error: registry.error } };
    const scan = await scanDBeaver({
      withSecrets: true,
      existing: registry.datasources,
      ...(dbeaverRootsOf ? { roots: dbeaverRootsOf } : {}),
    });
    const available = scan.sources.flatMap((source) =>
      source.connections
        .filter((item) => item.importable)
        .map((item) => ({ ...item })),
    );
    const list = [...registry.datasources];
    const { secrets } = await readSecrets();
    const imported = [];
    const skipped = [];
    const failed = [];
    const warnings = [];

    // Same endpoint + database + account means the source is already here.
    const identities = new Map();
    for (const profile of list) {
      identities.set(
        sourceIdentity(
          profile.kind,
          profile.config,
          profile.config && profile.config.user,
        ),
        profile.id,
      );
    }

    for (const id of ids) {
      const found = available.find((item) => item.id === id);
      if (!found) {
        failed.push({ id, error: "not found in DBeaver" });
        continue;
      }
      const identity = sourceIdentity(
        found.kind,
        found.config,
        found.config && found.config.user,
      );
      const clash = identities.get(identity);
      if (clash) {
        skipped.push({ id, existingId: clash });
        continue;
      }
      const slug =
        (trimmed(found.name) || id)
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 32) || "imported";
      let candidate = slug;
      let counter = 2;
      while (list.some((item) => item.id === candidate)) {
        candidate = `${slug.slice(0, 27)}-${counter++}`;
      }

      const profile = {
        id: candidate,
        name: String(found.name || candidate).slice(0, 64),
        kind: found.kind,
        config: found.config,
        readOnly: true,
        tags: ["dbeaver"],
        createdAt: isoNow(),
        updatedAt: isoNow(),
        lastProbe: null,
      };
      list.push(profile);
      identities.set(identity, candidate);
      if (found.password) secrets[candidate] = { password: found.password };
      if (
        profile.kind !== "sqlite" &&
        !trimmed(profile.config && profile.config.user)
      ) {
        warnings.push({
          id: candidate,
          message:
            "DBeaver stored no user for this connection; open Edit and fill it in",
        });
      }
      if (profile.kind !== "sqlite" && found.hasPassword === false) {
        warnings.push({
          id: candidate,
          message:
            "DBeaver did not save a password for this connection; the source was imported without one",
        });
      }
      imported.push({ ...publicProfile(profile, secrets), sourceId: id });
    }

    if (imported.length > 0) {
      await writeRegistry(list);
      await writeSecrets(secrets);
    }
    return {
      status: 200,
      body: {
        ok: failed.length === 0,
        imported,
        skipped,
        failed,
        warnings,
        datasources: list.map((item) => publicProfile(item, secrets)),
      },
    };
  }

  /* The standalone page, started from inside DSH.
   *
   * The panel here is a side view in DSH's window: it shares the window's width
   * with a conversation and disappears when that window does. A reader who wants
   * the whole page — its own tab, its own width, no DSH around it — needs the
   * same page `dsh-db-mcp ui` prints, and the only thing missing is a process to
   * serve it. Spawning that process is not an option: `ui/server.mjs` refuses to
   * run without a terminal, and a child that outlives this host would keep the
   * port after DSH is gone. So the module is imported here and `start()` runs in
   * this process, with this host's runtime directory — the page it serves reads
   * the same registry, which is the point.
   *
   * One instance is kept and handed back on a second click: two copies would
   * fight over the directory's `ui.json`, and the second start would be refused
   * anyway. The instance clears itself when its own idle timer closes it. */
  let standaloneUi = null;
  async function startStandaloneUi(options = {}) {
    const takeOver = Boolean(options && options.takeOver === true);
    if (standaloneUi) {
      /* Already serving: hand back the same address rather than start a second
         copy, but open it again — the click means "show me the page". */
      const opened = standaloneUi.openBrowser();
      return {
        status: 200,
        body: {
          ok: true,
          url: standaloneUi.startUrl,
          opened,
          reused: true,
        },
      };
    }
    let module;
    try {
      module = await import(new URL("../ui/server.mjs", import.meta.url).href);
    } catch (error) {
      return {
        status: 500,
        body: {
          ok: false,
          error: `the standalone page is not in this package: ${String(
            (error && error.message) || error,
          )}`,
          code: "ui_missing",
        },
      };
    }
    let app;
    try {
      app = await module.start({ dir, packageDir, takeOver });
    } catch (error) {
      /* Another `dsh-db-mcp ui` already owns this directory. That is not a
         failure to report as a bug: its address is the answer, and the reader
         can simply open it — or ask to take the directory over. */
      if (error && error.code === "already_running") {
        return {
          status: 409,
          body: {
            ok: false,
            error: String((error && error.message) || error),
            code: "already_running",
            pid: error.pid || null,
            url: error.url || "",
          },
        };
      }
      if (error && error.code === "takeover_refused") {
        return {
          status: 409,
          body: {
            ok: false,
            error: String((error && error.message) || error),
            code: "takeover_refused",
            pid: error.pid || null,
            url: error.url || "",
          },
        };
      }
      return {
        status: 500,
        body: {
          ok: false,
          error: String((error && error.message) || error),
          code: "ui_failed",
        },
      };
    }
    standaloneUi = app;
    app.server.once("close", () => {
      if (standaloneUi === app) standaloneUi = null;
    });
    /* Best effort: the address is returned either way, and a headless machine
       has no browser to open. */
    const opened = app.openBrowser();
    const body = { ok: true, url: app.startUrl, opened };
    if (app.replaced) body.replaced = { pid: app.replaced.pid, url: app.replaced.url };
    return { status: 200, body };
  }

  async function handle(request, response) {
    let route = "/";
    try {
      const url = new URL(request.url, "http://localhost");
      route = url.pathname.slice(API_PREFIX.length) || "/";
    } catch {
      return sendJson(response, 400, {
        ok: false,
        error: "unreadable request url",
      });
    }
    const method = (request.method || "GET").toUpperCase();

    if (method !== "GET" && method !== "HEAD" && !sameOrigin(request)) {
      return sendJson(response, 403, {
        ok: false,
        error: "cross-origin write rejected",
      });
    }

    /* In standalone mode the DSH-only routes answer even to a hand-written
       request, not just to a page that no longer draws the control. The list is
       the feature set DSH owns: publishing tools into a registry, the
       per-conversation scope, and the HTTP MCP endpoint that exists because a
       DSH agent otherwise only speaks stdio. */
    if (standalone && DSH_ONLY_ROUTES.has(route)) {
      return sendJson(response, 404, {
        ok: false,
        error: `this panel runs without DSH, so ${route} is not available here`,
        code: "dsh_only",
      });
    }

    try {
      if (method === "GET" || method === "HEAD") {
        if (route === "/" || route === "/health")
          return sendJson(response, 200, await health());
        if (route === "/datasources") {
          const listing = await listDatasources();
          return sendJson(response, 200, {
            ok: listing.error === null,
            ...listing,
          });
        }
        if (route === "/datasources/export") {
          const { searchParams: search } = new URL(request.url, "http://localhost");
          const ids = search.getAll("id").map((id) => trimmed(id)).filter(Boolean);
          /* A GET cannot carry a passphrase: it would land in a history entry, a
             proxy log and the referrer of the next request. A plain GET still
             works — it writes the settings with no passwords — but sealing a
             file is a POST, and so is asking for the clear-text one: a link that
             hands out passwords must never be the shape a browser can be sent
             to. */
          const result = await exportDatasourceBundle(ids, "");
          return sendJson(response, result.status, result.body);
        }
        if (route === "/groups") {
          const result = await listGroups();
          return sendJson(response, result.status, result.body);
        }
        if (route === "/dbeaver/scan") {
          const registry = await readRegistry();
          return sendJson(response, 200, {
            ok: true,
            ...(await scanDBeaver({
              existing: registry.datasources,
              ...(dbeaverRootsOf ? { roots: dbeaverRootsOf } : {}),
            })),
          });
        }
        /* The SQL page's completion asks this on load, not per keystroke, so the
           answer is the cached names of every source the page has ticked. No
           database is opened: see `readCatalog`. A caller that names no source is
           asking an incomplete question, which a 400 says; a tool error carried as
           a 200 would read as "the answer is no". */
        if (route === "/sql/catalog") {
          const { searchParams } = new URL(request.url, "http://localhost");
          const ids = [
            ...new Set(
              searchParams
                .getAll("datasources")
                .flatMap((value) => value.split(","))
                .map((value) => trimmed(value))
                .filter(Boolean),
            ),
          ];
          if (!ids.length)
            return sendJson(response, 400, {
              ok: false,
              error: "datasources is required",
              hint: "name the sources the statement box is running on",
            });
          if (ids.length > CATALOG_FANOUT_CAP)
            return sendJson(response, 400, {
              ok: false,
              error: `datasources: at most ${CATALOG_FANOUT_CAP} sources`,
            });
          return sendJson(response, 200, {
            ok: true,
            ...(await readCatalog(ids)),
          });
        }
        if (route === "/schema") {
          const search = new URL(request.url, "http://localhost").searchParams;
          return sendJson(response, ...(await inspectSchema(search)));
        }
        if (route === "/settings")
          return sendJson(response, 200, {
            ok: true,
            settings: await readSettings(),
          });
        if (route === "/tools") {
          const settingsNow = await readSettings();
          /* The catalog is filled by the boot that publishes, so a page that
             asks before anything published would report "no tools". In DSH the
             agent has always started the bridge first; standalone, the page is
             the first thing to ask, so it may start it here. */
          if (standalone) await ensureMcp().catch(() => null);
          const listing = await bridge.toolCatalog();
          return sendJson(response, 200, {
            ok: true,
            disabled: settingsNow.disabledTools || [],
            limits: settingsNow.limits,
            textPolicy: settingsNow.textPolicy,
            statementTimeoutMs: settingsNow.statementTimeoutMs,
            cost: settingsNow.cost,
            catalog: settingsNow.catalog,
            catalogRules: catalogRules(),
            tools: listing.tools,
            groups: listing.groups,
            scopeTool: listing.scopeTool,
          });
        }
        if (route === "/scopes") {
          const listing = await readScopes();
          const described = await describeScopes(listing);
          return sendJson(response, 200, {
            ok: listing.error === null,
            file: listing.file,
            error: listing.error,
            sessions: described.sessions,
            archived: described.archived,
          });
        }
        if (route === "/audit") {
          const search = new URL(request.url, "http://localhost").searchParams;
          const listing = await readAudit({
            limit: search.get("limit"),
            offset: search.get("offset"),
            query: search.get("query"),
            outcome: search.get("outcome"),
            client: search.get("client"),
          });
          return sendJson(response, 200, {
            ok: listing.error === null,
            ...listing,
            rotated: listing.rotated,
            file: auditFile,
          });
        }
        if (route === "/bundle/export") {
          const search = new URL(request.url, "http://localhost").searchParams;
          const result = await callBundleCli({
            op: "export",
            datasource: search.get("datasource") || undefined,
          });
          return sendJson(response, result.ok === false ? 400 : 200, result);
        }
        if (route === "/python/env" || route === "/python/status")
          return sendJson(response, 200, {
            ok: true,
            ...(await pythonEnv()),
            ...setupStatus(),
          });
        if (route === "/http/status") {
          const settings = await readSettings();
          return sendJson(response, 200, {
            ok: true,
            settings,
            ...bridge.httpStatus(),
          });
        }
        if (route === "/clients")
          return sendJson(response, 200, await inspectClients());
        /* `datasource` is required on both of these, and saying so with a 400 is
           what `/schema` already does. The Python side refuses a call that names
           none as well, but its refusal arrives as a tool error, and a tool error
           is a 200 with `ok: false` — so the same omission used to read as "the
           request was fine, the answer is no" on these two routes and as "the
           request was wrong" on `/schema`. The panel always names one; this only
           changes what an outside caller sees. */
        if (route === "/relations") {
          const search = new URL(request.url, "http://localhost").searchParams;
          const datasource = trimmed(search.get("datasource"));
          if (!datasource)
            return sendJson(response, 400, {
              ok: false,
              error: "datasource is required",
              hint: "list_edges reads one source at a time; pick one from GET /datasources",
            });
          const args = { datasource };
          for (const key of ["status", "source"]) {
            const value = trimmed(search.get(key));
            if (value) args[key] = value;
          }
          const result = await callTool("list_edges", args);
          return sendJson(response, result.status, result.body);
        }
        if (route === "/scenes") {
          const search = new URL(request.url, "http://localhost").searchParams;
          const datasource = trimmed(search.get("datasource"));
          if (!datasource)
            return sendJson(response, 400, {
              ok: false,
              error: "datasource is required",
              hint: "list_scenes reads one source at a time; pick one from GET /datasources",
            });
          const result = await callTool("list_scenes", { datasource });
          return sendJson(response, result.status, result.body);
        }
        if (route === "/mcp/status") {
          const state = bridge.status();
          return sendJson(response, 200, {
            ok: state.phase !== "failed",
            ...state,
          });
        }
        return sendJson(response, 404, {
          ok: false,
          error: `unknown route: ${method} ${route}`,
        });
      }

      if (method !== "POST")
        return sendJson(response, 405, {
          ok: false,
          error: `method not allowed: ${method}`,
        });

      let payload;
      try {
        payload = await readBody(request);
      } catch (error) {
        return sendJson(response, 400, {
          ok: false,
          error: String((error && error.message) || error),
        });
      }

      if (route === "/datasources/save") {
        const result = await saveDatasource(payload);
        if (result.status === 200) void bridge.restart().catch(() => {});
        return sendJson(response, result.status, result.body);
      }
      if (route === "/ui/start") {
        const result = await startStandaloneUi({ takeOver: payload && payload.takeOver === true });
        return sendJson(response, result.status, result.body);
      }
      if (route === "/datasources/delete") {
        const result = await deleteDatasource(payload);
        if (result.status === 200) void bridge.restart().catch(() => {});
        return sendJson(response, result.status, result.body);
      }
      if (route === "/datasources/test") {
        const result = await testDatasource(payload);
        return sendJson(response, result.status, result.body);
      }
      if (route === "/datasources/bulk") {
        const result = await bulkDatasources(payload);
        return sendJson(response, result.status, result.body);
      }
      if (route === "/groups/save") {
        const result = await saveGroup(payload);
        return sendJson(response, result.status, result.body);
      }
      if (route === "/groups/delete") {
        const result = await deleteGroup(payload);
        return sendJson(response, result.status, result.body);
      }
      if (route === "/datasources/reorder") {
        const result = await reorderDatasources(payload);
        return sendJson(response, result.status, result.body);
      }
      if (route === "/dbeaver/import") {
        const result = await importDatasources(payload);
        return sendJson(response, result.status, result.body);
      }
      if (route === "/dbeaver/rename") {
        const result = await renameDbeaverConnection(payload);
        return sendJson(response, result.status, result.body);
      }
      if (route === "/datasources/bundle/preview") {
        const result = await previewDatasourceBundle(payload);
        return sendJson(response, result.status, result.body);
      }
      if (route === "/datasources/bundle/import") {
        const result = await importDatasourceBundle(payload);
        return sendJson(response, result.status, result.body);
      }
      if (route === "/datasources/export") {
        /* The passphrase travels in the body, never in the URL: a query string
           ends up in shell history, proxy logs and the next request's referrer.
           `plaintext` is the second, equally explicit choice: the caller wants
           the passwords in the clear and says so per request. It is never the
           default, so no existing caller starts writing secrets by accident. */
        const ids = Array.isArray(payload && payload.ids)
          ? payload.ids.map((id) => trimmed(id)).filter(Boolean)
          : [];
        const result = await exportDatasourceBundle(
          ids,
          trimmed(payload && payload.passphrase),
          { plaintext: payload && payload.plaintext === true },
        );
        return sendJson(response, result.status, result.body);
      }
      if (route === "/settings") {
        /* Three of these fields only mean anything where DSH runs: the tool
           switch is read by an agent that does not exist here, and the HTTP
           endpoint is the one DSH's own stdio child would otherwise provide.
           The runtime directory is shared, so writing them anyway would change
           the behaviour of the DSH install sharing this directory — a page that
           runs without DSH must not be able to reconfigure it. Refused before
           `writeSettings` is called, so nothing reaches the file. */
        const dshOnly = [
          ["disabledTools", payload.disabledTools],
          ["httpEnabled", payload.httpEnabled],
          ["httpPort", payload.httpPort],
        ].filter(([, value]) => value !== undefined).map(([field]) => field);
        if (standalone && dshOnly.length > 0) {
          return sendJson(response, 400, {
            ok: false,
            error: `this panel runs without DSH, so it cannot change ${dshOnly.join(", ")}`,
            code: "dsh_only",
          });
        }
        const settings = await writeSettings({
          allowWrite: payload.allowWrite,
          auditLog: payload.auditLog,
          auditRetentionSegments: payload.auditRetentionSegments,
          disabledTools: payload.disabledTools,
          limits: payload.limits,
          textPolicy: payload.textPolicy,
          statementTimeoutMs: payload.statementTimeoutMs,
          cost: payload.cost,
          catalog: payload.catalog,
          httpEnabled: payload.httpEnabled,
          httpPort: payload.httpPort,
        });
        if (!settings)
          return sendJson(response, 400, {
            ok: false,
            error: "httpPort must be an integer between 1024 and 65535",
          });
        /* A boolean field that arrived as something else kept its old value; say
           so rather than letting the caller believe a switch moved. */
        if (settings.ignored && settings.ignored.length > 0) {
          return sendJson(response, 400, {
            ok: false,
            error: `${settings.ignored.join(", ")} must be true or false`,
            code: "bad_setting",
            settings,
          });
        }
        /* Same rule for the numbers. These used to be clamped to the fallback in
           silence, so `{"limits":{"maxRows":-3}}` answered 200 while the file
           kept 200 — the caller had no way to know its value was dropped. Nothing
           was written for the rejected field: `writeSettings` laid the old value
           over the patch, so the 400 describes what the stored file already is. */
        if (settings.rejected && settings.rejected.length > 0) {
          return sendJson(response, 400, {
            ok: false,
            error: settings.rejected.join("; "),
            code: "bad_setting",
            settings,
          });
        }
        /* Only the publishing set needs a new process: `registerTools` filters
           the tool list once, at boot, so hiding or showing a tool means
           re-registering it. Everything else in this file — the write switch,
           the text policy, the row limits — is re-read by whichever process is
           about to run the statement, so an outside client's stdio child picks
           the change up on its next call instead of being replaced (which we
           could not do anyway: it is not our child). */
        if (payload.disabledTools !== undefined) {
          void bridge.restart().catch(() => {});
        }
        return sendJson(response, 200, { ok: true, settings });
      }
      if (route === "/scopes") {
        const result = await setSessionScope(
          payload.session,
          payload.datasources,
        );
        if (result.error)
          return sendJson(response, 400, { ok: false, error: result.error });
        const described = await describeScopes(result);
        return sendJson(response, 200, {
          ok: true,
          session: String(payload.session || ""),
          datasources: result.ids,
          sessions: described.sessions,
          archived: described.archived,
        });
      }
      if (route === "/scopes/delete") {
        const result = await removeSessionScopes([payload.session]);
        const described = await describeScopes(result);
        return sendJson(response, 200, {
          ok: true,
          removed: result.removed,
          sessions: described.sessions,
          archived: described.archived,
        });
      }
      if (route === "/scopes/clear") {
        const result = await clearSessionScopes();
        return sendJson(response, 200, {
          ok: true,
          removed: result.removed,
          sessions: [],
          archived: [],
        });
      }
      if (route === "/python/setup") {
        const result = await setupPython();
        return sendJson(response, result.status, result.body);
      }
      if (route === "/reveal") {
        const result = await revealDir(payload.which);
        return sendJson(response, result.status, result.body);
      }
      if (route === "/http/start") {
        const current = await readSettings();
        const port = Number(payload.port) || current.httpPort;
        const saved = await writeSettings({ httpPort: port });
        if (!saved)
          return sendJson(response, 400, {
            ok: false,
            error: `port must be between ${HTTP_PORT_MIN} and ${HTTP_PORT_MAX}`,
          });
        const http = await bridge.startHttp({ port: saved.httpPort });
        const ok = http.running === true;
        return sendJson(response, ok ? 200 : 500, {
          ok,
          http,
          settings: saved,
        });
      }
      if (route === "/http/stop") {
        const http = bridge.stopHttp();
        return sendJson(response, 200, { ok: true, http });
      }
      if (route === "/clients/configure") {
        const result = await configureClient(payload);
        return sendJson(response, result.status, result.body);
      }
      if (route === "/relations/discover") {
        const scope = await resolveScanSchema(payload);
        if (scope.error) return sendJson(response, 200, scope.error);
        const result = await callTool("discover_relations", {
          datasource: trimmed(payload.datasource) || undefined,
          schema: scope.schema,
        });
        return sendJson(response, result.status, result.body);
      }
      if (route === "/relations/propose") {
        const result = await callTool("propose_relation", {
          from_table: trimmed(payload.from_table),
          from_column: trimmed(payload.from_column),
          to_table: trimmed(payload.to_table),
          to_column: trimmed(payload.to_column),
          datasource: trimmed(payload.datasource) || undefined,
          condition: trimmed(payload.condition) || undefined,
          note: trimmed(payload.note) || undefined,
        });
        return sendJson(response, result.status, result.body);
      }
      if (route === "/relations/feedback") {
        /* One missing field used to travel all the way down and come back as the
           Python side's "unknown edge: " with the id interpolated blank — a 200
           that says nothing about what the caller forgot. Checked here instead,
           the way the scene routes check the fields they need. */
        const edgeId = trimmed(payload.edge_id);
        if (!edgeId)
          return sendJson(response, 400, {
            ok: false,
            error: "edge_id is required",
            hint: "the ids come from GET /relations",
          });
        const result = await callTool("feedback_relation", {
          edge_id: edgeId,
          verdict: trimmed(payload.verdict),
          reason: trimmed(payload.reason) || undefined,
          note: trimmed(payload.note) || undefined,
          datasource: trimmed(payload.datasource) || undefined,
          fanout: typeof payload.fanout === "number" ? payload.fanout : undefined,
          ms: typeof payload.ms === "number" ? payload.ms : undefined,
        });
        return sendJson(response, result.status, result.body);
      }
      if (route === "/relations/condition") {
        const edgeId = trimmed(payload.edge_id);
        if (!edgeId)
          return sendJson(response, 400, {
            ok: false,
            error: "edge_id is required",
            hint: "the ids come from GET /relations",
          });
        const result = await callTool("set_relation_condition", {
          edge_id: edgeId,
          condition: typeof payload.condition === "string" ? payload.condition : undefined,
          datasource: trimmed(payload.datasource) || undefined,
        });
        return sendJson(response, result.status, result.body);
      }
      if (route === "/relations/delete") {
        const edgeId = trimmed(payload.edge_id);
        if (!edgeId)
          return sendJson(response, 400, {
            ok: false,
            error: "edge_id is required",
            hint: "the ids come from GET /relations",
          });
        const result = await callTool("delete_edge", {
          edge_id: edgeId,
          datasource: trimmed(payload.datasource) || undefined,
        });
        return sendJson(response, result.status, result.body);
      }
      if (route === "/relations/mine") {
        // No schema pre-flight here. Whether a schema is needed depends on
        // whether the audit log has anything to orient, which only the tool can
        // see: asking first refused a mine that had nothing to mine. The tool
        // asks its own question, and its `schemas` reaches the picker.
        const result = await callTool("mine_relations", {
          datasource: trimmed(payload.datasource) || undefined,
          schema: trimmed(payload.schema) || undefined,
          limit: Number.isFinite(Number(payload.limit)) ? Number(payload.limit) : undefined,
        });
        return sendJson(response, result.status, result.body);
      }
      if (route === "/scenes/save") {
        const result = await callTool("save_scene", {
          name: trimmed(payload.name),
          tables: Array.isArray(payload.tables) ? payload.tables : [],
          datasource: trimmed(payload.datasource) || undefined,
          // An empty string is forwarded as such: the store only replaces a
          // note that was actually sent, so this is how a note is cleared.
          note: typeof payload.note === "string" ? payload.note.trim() : undefined,
          scene_id: trimmed(payload.scene_id) || undefined,
          // Stages are optional: undefined leaves them alone, [] clears them.
          stages: Array.isArray(payload.stages) ? payload.stages : undefined,
          // Business keys: undefined leaves them alone, explicit [] clears them.
          // `aliases` is an object of key name to columns, not a list — checking
          // it with Array.isArray dropped every business key on the way in.
          aliases:
            payload.aliases && typeof payload.aliases === "object" && !Array.isArray(payload.aliases)
              ? payload.aliases
              : Array.isArray(payload.aliases)
                ? {}
                : undefined,
          input_alias: typeof payload.input_alias === "string" ? payload.input_alias.trim() : undefined,
          weak_match: Array.isArray(payload.weak_match) ? payload.weak_match : undefined,
        });
        return sendJson(response, result.status, result.body);
      }
      if (route === "/scenes/preview-aliases") {
        // A draft preview sends its own aliases and tables so an unsaved key can
        // be tried; a saved-scene preview sends only scene_id. "Passed but empty"
        // is meaningful — the server treats an empty object as the draft.
        const draft = payload.aliases !== undefined || payload.tables !== undefined;
        const result = await callTool("preview_aliases", {
          scene_id: draft ? undefined : trimmed(payload.scene_id),
          value: trimmed(payload.value),
          datasource: trimmed(payload.datasource) || undefined,
          limit: typeof payload.limit === "number" ? payload.limit : undefined,
          aliases: draft && payload.aliases && typeof payload.aliases === "object" && !Array.isArray(payload.aliases)
            ? payload.aliases
            : draft ? {} : undefined,
          tables: draft && Array.isArray(payload.tables) ? payload.tables : draft ? [] : undefined,
        });
        return sendJson(response, result.status, result.body);
      }
      if (route === "/scenes/delete") {
        const sceneId = trimmed(payload.scene_id);
        if (!sceneId)
          return sendJson(response, 400, {
            ok: false,
            error: "scene_id is required",
            hint: "the ids come from GET /scenes",
          });
        const result = await callTool("delete_scene", {
          scene_id: sceneId,
          datasource: trimmed(payload.datasource) || undefined,
        });
        return sendJson(response, result.status, result.body);
      }
      if (route === "/bundle/preview" || route === "/bundle/import") {
        const isPreview = route === "/bundle/preview";
        const result = await callBundleCli({
          op: isPreview ? "preview" : "import",
          datasource: trimmed(payload.datasource) || undefined,
          payload: payload.payload,
          respectStatus: payload.respectStatus !== false,
          expectedRevision: payload.expectedRevision || undefined,
        });
        return sendJson(response, result.ok === false ? 400 : 200, result);
      }
      if (route === "/bundle/undo") {
        const result = await callBundleCli({
          op: "undo",
          datasource: trimmed(payload.datasource) || undefined,
          importId: trimmed(payload.importId),
        });
        return sendJson(response, result.ok === false ? 400 : 200, result);
      }
      if (route === "/bundle/refresh-catalog") {
        // A person pressed "refresh directory": read metadata only, no row data.
        // The schema is the panel's choice; absent it, the Python side falls back
        // to the one the datasource is configured with.
        const result = await callBundleCli({
          op: "refresh_catalog",
          datasource: trimmed(payload.datasource) || undefined,
          schema: trimmed(payload.schema) || undefined,
          timeoutMs: Number.isFinite(Number(payload.timeoutMs))
            ? Number(payload.timeoutMs)
            : undefined,
        });
        return sendJson(response, result.ok === false ? 400 : 200, result);
      }
      if (route === "/mcp/start" || route === "/mcp/restart") {
        const state =
          route === "/mcp/start"
            ? await ensureMcp()
            : await bridge
                .restart()
                .catch((error) => ({
                  ...bridge.status(),
                  phase: "failed",
                  error: String((error && error.message) || error),
                  code: String((error && error.code) || ""),
                }));
        /* Another restart was already in flight and won: the server is coming up,
           it just is not this call's doing. That is 503 "try again", not a 500
           that reads like the plugin is broken. */
        const superseded = String(state.code || "") === "superseded";
        return sendJson(response, state.phase === "ready" ? 200 : superseded ? 503 : 500, {
          ok: state.phase === "ready",
          ...state,
          ...(superseded
            ? { error: "another restart is already in flight; the server will be ready shortly", code: "restarting" }
            : {}),
        });
      }
      if (route === "/trace") {
        /* Asked before the connection is opened: an empty value cannot be traced,
           and without this check the panel waited out a ten-second connect just
           to be told what it could have said immediately. */
        if (!trimmed(payload.value))
          return sendJson(response, 400, {
            ok: false,
            error: "value is required",
            hint: "type the key you want to follow, for example an order number",
          });
        // The panel is the one caller allowed to say "I approve this step": it
        // shows the costs as checkboxes and sends back the edge ids the user
        // ticked. The agent's tool path never gets the boolean shorthand, so a
        // model cannot wave a full table scan through by typing `true`.
        const approved = Array.isArray(payload.confirm_slow)
          ? payload.confirm_slow.filter((item) => typeof item === "string" && item.trim()).map((item) => item.trim())
          : [];
        const result = await callTool("trace_by_key", {
          value: trimmed(payload.value),
          datasource: trimmed(payload.datasource) || undefined,
          entry_table: trimmed(payload.entry_table) || undefined,
          entry_column: trimmed(payload.entry_column) || undefined,
          max_depth: typeof payload.max_depth === "number" ? payload.max_depth : undefined,
          max_rows_per_table:
            typeof payload.max_rows_per_table === "number" ? payload.max_rows_per_table : undefined,
          direction: trimmed(payload.direction) || undefined,
          confirm_slow: approved.length ? approved : undefined,
          scene: trimmed(payload.scene) || undefined,
        });
        return sendJson(response, result.status, result.body);
      }
      if (route === "/sql") {
        /* The one route on this page that carries a statement, and the reason
           the other routes carry none: a single named place that runs SQL is a
           page feature, several unnamed ones are a SQL console. It asks for the
           statement and the source list; an empty statement is a 400 here, and a
           call that names no sources is refused by the tool itself — which is an
           answer this route forwards and the panel renders, because naming the
           sources is the rule that keeps a fan-out from running everywhere. */
        if (!trimmed(payload.sql))
          return sendJson(response, 400, {
            ok: false,
            error: "sql is required",
            hint: "type the statement you want to run on every selected source",
          });
        const result = await callTool("execute_sql_many", sqlArgsOf(payload));
        // Unwrapped: the panel renders the tool's own body, including the
        // refusals it reports as data rather than as a transport error.
        return sendJson(response, result.status, result.body);
      }
      if (route === "/mcp/call") {
        const tool = trimmed(payload.tool);
        if (!tool)
          return sendJson(response, 400, {
            ok: false,
            error: "tool is required",
          });
        try {
          const state = await ensureMcp();
          if (state.phase !== "ready") {
            const busy = busyResponse(state);
            if (busy) return sendJson(response, busy.status, busy.body);
            return sendJson(response, 500, {
              ok: false,
              error: state.error || "server not running",
              ...state,
            });
          }
          const callArgs =
            payload.arguments && typeof payload.arguments === "object"
              ? { ...payload.arguments }
              : {};
          const source = trimmed(payload.datasource);
          if (source && callArgs.datasource === undefined)
            callArgs.datasource = source;
          const result = await bridge.call(tool, callArgs, { client: "panel" });
          return sendJson(response, 200, { ok: true, ...result });
        } catch (error) {
          const busy = busyResponse(error);
          if (busy) return sendJson(response, busy.status, busy.body);
          return sendJson(response, 500, {
            ok: false,
            error: String((error && error.message) || error),
          });
        }
      }
      return sendJson(response, 404, {
        ok: false,
        error: `unknown route: ${method} ${route}`,
      });
    } catch (error) {
      return sendJson(response, 500, {
        ok: false,
        error: String((error && error.message) || error),
      });
    }
  }

  // Publish the MCP tools as soon as the host half mounts, so the agent can use
  // them even if nobody opens the Data sources panel.
  void ensureMcp();

  // A runtime directory written by an older build keeps plaintext passwords in
  // secrets.json; seal them on first mount so the file stops carrying them.
  void migrateSecrets().catch(() => null);

  // A registry from the allow/deny build leaves a `schemas` key, and one from
  // the writable-schemas build leaves `writableSchemas`. Both are dropped here
  // so the panel never reads a field that no longer means anything.
  void migrateSchemas().catch(() => null);

  // Outside clients (VS Code, Cursor, Codex) need a URL rather than stdio, so the
  // HTTP half starts too unless the user switched it off in settings. It only
  // starts inside a live plugin: a bare createHost() call (tests, probes) must not
  // leave a Python child behind that keeps the process alive.
  if (options.ctx) {
    void readSettings()
      .then((settings) =>
        settings.httpEnabled
          ? bridge.startHttp({ port: settings.httpPort })
          : null,
      )
      .catch(() => null);
  }

  // A disposed or archived conversation must not leave a limit behind that the
  // panel can never show again.
  const stopWatchingSessions = watchSessionLifecycle();

  return {
    version: PLUGIN_VERSION,
    handle,
    /* The CLI drives these exact same implementations the panel uses, without
       opening an HTTP server or requiring DSH. The facade is additive: nothing
       in the panel path changes.

       It is deliberately short. Everything a data source needs — adding one,
       testing it, changing its permissions, reading the audit log — happens on
       the page, which reaches these same functions through `handle` and the web
       routes. Only the four commands that cannot live on a page are here: the
       Python install, the MCP stdio handoff, the client-config writers and the
       launcher. */
    cli: {
      dir,
      launcherFile: launcherFile(),
      setupPython,
    setupStatus,
      pythonEnv,
      configureClient,
      stdioEntry,
      clientTargets: targetsOf(),
    },
    __test: {
      /* The rotation is only observable through the writer, and the writer is not
         on an HTTP route: exposing it here is what keeps the numbering testable
         without spawning a Python child or timing a real 512 KiB file. */
      appendAudit,
      parseJdbcUrl,
      parseOracleUrl,
      mapDBeaverConnection,
      dbeaverFolders,
      formatJsonLike,
      sourceIdentity,
      credentialTarget,
      probeCredential,
      schemaListing,
      scanCandidates,
      /* The panel fills its schema picker from `schemas` beside `error`, so the
         failure body is the one place that decides whether a question posed by
         the tool is answerable in the UI at all. */
      toolFailureBody,
      hostsOf,
      endpointLabel,
      groupsAfterDelete,
      probePassword,
      testProfile,
      problemsOf,
      collectProblems,
      datasourceBundleFingerprint,
      parseDatasourceBundle,
      planDatasourceBundle,
      tcpProbeNodes,
      /* Exposed so the streaming/no-output-until-it-ends contract of `setup`
         can be tested without a network and without waiting minutes. */
      runStreaming,
      pipReason,
      setupStatus,
      /* `/sql` rebuilds its arguments from named fields, and that rebuild is the
         only thing standing between one tiny route and a generic SQL console.
         Exposed so its whitelist can be asserted directly: while the Python
         server is down the forwarded arguments are unobservable over HTTP. */
      sqlArgsOf,
      /* `/sql/catalog` answers from files a test can write, so the merge of a
         source's several catalog files and the table cap are worth asserting on
         the function itself: through the route they are one JSON blob, and a
         fixture that changed the on-disk layout would look like a route bug. */
      readCatalog,
    },
    dispose: async () => {
      if (typeof stopWatchingSessions === "function") stopWatchingSessions();
      /* A page started from this host must not outlive it: the address it
         printed would keep working against a registry nobody owns any more. */
      if (standaloneUi) {
        const closing = standaloneUi;
        standaloneUi = null;
        await closing.close().catch(() => {});
      }
      await bridge.dispose();
    },
  };
}
