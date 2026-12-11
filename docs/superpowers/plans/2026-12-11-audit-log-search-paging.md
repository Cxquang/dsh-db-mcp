# Audit Log: Whole-Log Paging and Search — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the audit tab page through the whole live log instead of the newest 200 lines, and search it by any text a call left behind — tool, caller, source, table, statement or error — with the outcome and client filters applying to the whole file rather than to the page already on screen.

**Architecture:** The filtering and paging move to the Host, into the existing `readAudit` closure, so `GET /audit` answers a page from the complete live file and reports both `total` (every parsable line, unchanged) and `matched` (lines passing the filters). The panel stops filtering in memory and becomes a request builder: one `auditParams` formatter, one `loadAudit`, a sequence counter so a slow answer cannot overwrite a newer one, and a debounced search box. No database is introduced: the file rotates at 512 KiB, which bounds it to roughly 2300 lines, and parsing that costs about 40 ms.

**Tech Stack:** Node 22 ES modules (`src/host.js`, no new dependencies), the panel's own `h()` helper and `React.useState`/`useRef`/`useEffect` (`client.parts/*.js` concatenated into `client.js` by `dev/build-client.mjs`), and `node dev/*.mjs` test scripts with the repo's `check(name, condition, detail)` counter.

**Spec:** none. This feature came from a sizing question, not a design doc, so the measurements below stand in for one — they are what the design is argued from.

## Measurements

Run on this machine, `node v22.19.0`, against the real log at `C:\Users\administor-\.dsh\db-mcp\logs\` (847 lines / 190,065 B in `audit.jsonl`, plus one rotated file) and against a synthetic 190,000-line corpus for the cases the real file cannot reach.

| Fact | Value | Consequence |
|---|---|---|
| Rotation cap (`src/host.js:84`, `AUDIT_LIMIT_BYTES = 512 * 1024`) | 512 KiB | The live file can never grow without bound. |
| Bytes per line, measured | 224 B | 512 KiB ÷ 224 B ≈ **2300 lines** — the whole live corpus. |
| Full parse of the real log | ≈ 40 ms | One request can afford to parse the file. |
| In-memory substring search, 3929 lines | **0.33 ms** per keystroke | No index is needed to search 2300 lines. |
| Tail paging over an already-parsed array | **0.86 ms** | Paging is array slicing, not I/O. |
| SQLite sidecar, 190,000 rows, 3 indexes | build **1849 ms**, **57.6 MiB** (2 indexes ≈ 45.7 MiB) | The cost of a design that solves a corpus this file cannot hold. |
| SQLite `LIKE` over 190,000 rows, no covering index | **42–50 ms** per query | Slower than parsing the whole live file, even at 80× its size. |
| FTS5 alternative | CJK needs a `spaceCjk` preprocessor and then splits `测试` into `"测" "试"` | Semantic degradation for a bounded file; rejected. |

**Decision, from the table above:** no database, no index, no ingest cursor, no retention trimming. `readAudit` parses the live file (as it already does) and filters the resulting array. If a future change raises `AUDIT_LIMIT_BYTES` past ~50,000 lines, this decision is the one to revisit — not before.

## Global Constraints

- `logs/audit.jsonl` stays the only store. Its shape, its rotation (`audit.1.jsonl` at 512 KiB) and its writers (the Host wrapper, and the Python child under `DB_MCP_AUDIT=1`) are untouched.
- `readAudit` keeps reading **the live file only**. The rotated file stays a reported fact (`rotated`), not a searched one — `dev/p5.test.mjs:131` and `:144` pin that a rotated file present does not change `total`.
- `total` keeps its exact meaning: every parsable line in the live file, filtered or not. `matched` is the new, separate count of lines passing the filters.
- `limit` stays capped at **200** (`readAudit` and the route both clamp today) and the page size stays `AUDIT_PAGE = 12`.
- Matching is a case-insensitive **substring** over these fields only: `tool`, `client`, `datasource`, `table`, `sql`, `error`, `code`, and every string in `sources[]`. `%`, `_`, `'` and `\` are ordinary characters — there is no `LIKE` and no escaping layer anywhere.
- A blank or whitespace-only query means "no text filter", never "matches nothing".
- The outcome filter accepts `ok`, `failed` or nothing. Any other value means "all" — a read route degrades to showing more, and does not 400.
- `client` is an exact match on the recorded name (the panel derives the options from `clients[]` the Host returns).
- `client.js` is generated. Never edit it by hand: `node dev/build-client.mjs`, then `node dev/build-client.mjs --check`.
- Chinese copy is written with the `edit` tool, never by PowerShell redirection (it rewrites UTF-8 as UTF-16LE and the file breaks).
- Commits use explicit paths (`git add <file> …`), never `git add -A`.
- No new dependency: `node:*` built-ins only.
- Every task ends green: `node dev/p5.test.mjs` for Host work, and `node dev/build-client.mjs --check && node dev/render.test.mjs && node dev/i18n.test.mjs` for panel work; `npm test` at the branch tip.

## Review Focus

1. **A search term that is SQL syntax.** Typing `%`, `_`, `'`, `\`, `100%` or `a_b` into the box must match those characters literally — `100%` finds a line that contains `100%`, and `a_b` does not match `axb`. Pinned by Task 1's escape-free matching tests.
2. **Two answers racing.** Typing fast, or clicking load-more while a search request is still in flight, must leave the newest answer on screen; an older response arriving late must be dropped, not merged. Pinned by Task 2's sequence-counter test.
3. **Filters that outrun the data.** A query with no matches, an offset past `matched`, and outcome+client+query combined must each draw an honest card: `matched: 0` with the "no entries match" line, an empty page with the button hidden, and filters applied to the whole file rather than the loaded page. Pinned by Task 1's combined-filter test and Task 2's hidden-button test.
4. **A rotated file beside the live one.** With `audit.1.jsonl` present, `total` still counts only the live file, the rotated hint still appears, and searching does not silently pull in the old file — which would make `total` and the hint disagree. Pinned by Task 1's rotated-file test.
5. **An unreadable log.** A log that cannot be read must still show its error and must not look like "no matches". Pinned by Task 1's error-path test.

---

## File Structure

| File | Responsibility |
|---|---|
| `src/host.js` | `auditHaystack` / `auditMatches` helpers, `readAudit({ limit, offset, query, outcome, client })`, and the `/audit` route that passes the query string through. |
| `client.parts/app.js` | `auditParams`, the audit state machine (`auditQuery` inputs + `audit` answer + `auditSeq` guard), the debounced search box, server-side filter wiring, the load-more/refresh calls, `__test` exports. |
| `client.parts/style.js` | `.dbmcp-audit-search` (layout only — the box itself is `.dbmcp-input`). |
| `client.parts/dict.js` | Four new keys in both locales; nothing deleted. |
| `client.js` | Generated by `node dev/build-client.mjs`. |
| `dev/p5.test.mjs` | Route tests for offset, query, outcome, client, `matched`, `clients[]`, clamping, the rotated file and the error path. |
| `dev/render.test.mjs` | The pinned audit checks are re-pointed at the new request builder, and the search box and sequence guard gain their own checks. |
| `docs/guide.md`, `docs/guide.zh.md` | The audit row of the tab table says: search box, filters over the whole log, load more. |
| `docs/reference.md` | `/audit` documents `offset`, `query`, `outcome`, `client` and the new `matched` / `clients` fields. |
| `CHANGELOG.md` | One `### Added` entry under `## [Unreleased]`. |

---

### Task 1: The Host answers a page of a filtered whole log

**Files:**
- Modify: `src/host.js:3406-3443` (`readAudit`)
- Modify: `src/host.js:5861-5880` (the `/audit` route)
- Test: `dev/p5.test.mjs` (append inside the audit block, after `:148`)

**Interfaces:**
- Consumes: `auditFile` (`src/host.js:2682`), `AUDIT_ROTATED_FILE` (`:80`), `readFile` / `stat` (already imported), and the entry shape written by `auditRecord` (`src/tools.js:673-709`: `{ at, tool, datasource, ok, ms, client, sources?, sql?, table?, error?, rows?, code? }`).
- Produces:
  - `readAudit(options = {}) → Promise<{ entries: object[], total: number, matched: number, clients: string[], offset: number, limit: number, error: string|null, rotated: string|null }>`
    - `options.offset` — how many matching lines to skip **from the newest end** (default `0`, clamped `0…100000`).
    - `options.query` — trimmed, lowercased once here, capped at 200 chars.
    - `options.outcome` — `"ok"`, `"failed"`, or anything else meaning all.
    - `options.client` — exact match, capped at 120 chars.
    - `entries` is newest-first, at most `limit` long; `total` counts every parsable line (filters ignored); `matched` counts the lines passing **all** the filters; `clients` is the sorted distinct caller names among the lines passing `query` and `outcome` only — the client filter is deliberately left out of it, so a dropdown built from this list still offers the other callers after one is picked. Capped at 50.
  - The only caller of `readAudit` is the route at `:5873`, which changes with it.

- [ ] **Step 1: Write the failing tests**

Append to the audit block of `dev/p5.test.mjs`, after the `limit is honoured` / `total stays accurate` pair at `:148` (this runs after the rotated-file checks, and rewrites the live file in the same temp dir):

```js
  // Paging and search read the whole live file, not the newest 200 lines.
  const auditLine = (over) => JSON.stringify({
    at: '2026-11-07T15:00:00.000Z', tool: 'mcp__db__list_tables', ok: true, ms: 5, client: 'panel', ...over,
  })
  await writeFile(
    join(dir, 'logs', 'audit.jsonl'),
    [
      // Line 1 is the decoy line: it carries what a *wildcard* reading of the
      // queries below would match (`axb` for `a_b`, `1000` for `100%`) and a
      // backslash, which an `ESCAPE '\'` layer would treat as an escape
      // character — but it carries neither literal `a_b` nor literal `100%`.
      // Without such a line, a correct implementation (1 hit) and a wildcard
      // one (2 hits) are indistinguishable, and the check passes on both.
      auditLine({ tool: 'mcp__db__list_tables', client: 'panel', ms: 5, sql: 'select axb, 1000, C:\\tmp from t' }),
      auditLine({ tool: 'mcp__db__execute_sql', client: 'dsh-agent', sql: 'select 100% from t', ms: 30 }),
      auditLine({ tool: 'mcp__db__describe_table', client: 'cursor', ok: false, error: 'boom', ms: 900, sql: "select 'a_b' from t" }),
      '',
    ].join('\n'),
    'utf8',
  )

  const three = await get('/audit?limit=2')
  check('a page is cut from the newest end', three.body.entries.length === 2 && three.body.entries[0].tool === 'mcp__db__describe_table')
  check('total counts every line, matched counts the page source', three.body.total === 3 && three.body.matched === 3)

  const second = await get('/audit?limit=2&offset=2')
  check('offset skips from the newest end', second.body.entries.length === 1 && second.body.entries[0].tool === 'mcp__db__list_tables')
  check('matched survives the offset', second.body.matched === 3 && second.body.total === 3)

  const past = await get('/audit?limit=2&offset=99')
  check('an offset past the end is an empty page, not an error', Array.isArray(past.body.entries) && past.body.entries.length === 0 && past.body.matched === 3)

  const bySql = await get('/audit?query=execute_sql')
  check('search matches the tool name', bySql.body.matched === 1 && bySql.body.entries[0].tool === 'mcp__db__execute_sql')
  check('search does not change the total', bySql.body.total === 3)

  const byCase = await get('/audit?query=BOOM')
  check('search is case-insensitive', byCase.body.matched === 1 && byCase.body.entries[0].error === 'boom')

  // `100%25` is one decoded character, `%`. The decoy line holds `1000`, which a
  // LIKE reading of `100%` would match as "100 then anything" — so a literal
  // matcher answers 1 and a wildcard one answers 2. Asserting the count alone
  // is not enough; the assertion has to name which line survived.
  const byPct = await get('/audit?query=100%25')
  check('a percent sign is not a wildcard', byPct.body.matched === 1 && byPct.body.entries[0].sql === 'select 100% from t', JSON.stringify(byPct.body.entries.map((e) => e.sql)))
  // The decoy line holds `axb`, which a LIKE reading of `a_b` would match as
  // "a, any one character, b". A literal matcher finds only the third line.
  const byUnderscore = await get('/audit?query=a_b')
  check('an underscore is not a wildcard', byUnderscore.body.matched === 1 && byUnderscore.body.entries[0].tool === 'mcp__db__describe_table', JSON.stringify(byUnderscore.body.entries.map((e) => e.tool)))
  // The decoy line holds `C:\tmp`. An `ESCAPE '\'` layer would read the query
  // `\` as "the escape character itself" and come back empty; a plain substring
  // comparison finds the backslash the line actually carries.
  const byBackslash = await get('/audit?query=%5C')
  check('a backslash is a character, not an escape', byBackslash.body.matched === 1 && byBackslash.body.entries[0].client === 'panel', JSON.stringify(byBackslash.body.entries.map((e) => e.client)))
  // A quote is the case that proves there is no query-string round-trip bug:
  // it must reach the matcher intact and find the literal quote in line 3.
  const byQuote = await get('/audit?query=%27')
  check('a quote matches literally', byQuote.body.matched === 1 && byQuote.body.entries[0].tool === 'mcp__db__describe_table', JSON.stringify(byQuote.body.entries.map((e) => e.tool)))

  const blank = await get('/audit?query=%20%20')
  check('a whitespace-only query filters nothing', blank.body.matched === 3)

  const failed = await get('/audit?outcome=failed')
  check('outcome=failed keeps only failures', failed.body.matched === 1 && failed.body.entries[0].ok === false)
  const okOnly = await get('/audit?outcome=ok')
  check('outcome=ok keeps only successes', okOnly.body.matched === 2)
  const nonsense = await get('/audit?outcome=banana')
  check('an unknown outcome means all', nonsense.body.matched === 3)

  const byClient = await get('/audit?client=cursor')
  check('client is an exact match', byClient.body.matched === 1 && byClient.body.entries[0].client === 'cursor')
  check('clients keeps every caller while one is selected', JSON.stringify(byClient.body.clients) === JSON.stringify(['cursor', 'dsh-agent', 'panel']), JSON.stringify(byClient.body.clients))
  const allClients = await get('/audit?outcome=banana')
  check('clients is sorted and complete', JSON.stringify(allClients.body.clients) === JSON.stringify(['cursor', 'dsh-agent', 'panel']), JSON.stringify(allClients.body.clients))
  const searched = await get('/audit?query=execute')
  check('a search narrows the callers it offers', JSON.stringify(searched.body.clients) === JSON.stringify(['dsh-agent']), JSON.stringify(searched.body.clients))
  const failedOnly = await get('/audit?outcome=failed')
  check('the outcome filter narrows the callers too', JSON.stringify(failedOnly.body.clients) === JSON.stringify(['cursor']), JSON.stringify(failedOnly.body.clients))

  const combined = await get('/audit?query=execute&outcome=ok&client=dsh-agent')
  check('query, outcome and client combine', combined.body.matched === 1 && combined.body.entries[0].tool === 'mcp__db__execute_sql')

  for (const bad of ['0', '-3', 'abc', '9999']) {
    const clamped = await get(`/audit?limit=${bad}`)
    check(`limit ${bad} clamps into 1..200`, clamped.status === 200 && clamped.body.entries.length >= 1 && clamped.body.entries.length <= 200)
  }
  const noMatch = await get('/audit?query=nothing-matches-this')
  check('no matches is an empty page with matched 0', noMatch.body.matched === 0 && noMatch.body.entries.length === 0 && noMatch.body.total === 3)
```

Add the error path at the end of the same block, using a directory where the log cannot be the file it looks like:

```js
  // A log that cannot be read must still say so, and must not read as "no matches".
  const unreadableDir = await mkdtemp(join(tmpdir(), 'dbmcp-p5-unreadable-'))
  await mkdir(join(unreadableDir, 'logs', 'audit.jsonl'), { recursive: true })
  const broken = createHost({ dir: unreadableDir, config: {}, log: () => {}, clientTargets: () => [], legacyVscodeFiles: () => [] })
  const brokenServer = createServer((request, response) => broken.handle(request, response))
  await listenForFetch(brokenServer)
  const brokenBase = `http://127.0.0.1:${brokenServer.address().port}`
  const brokenAnswer = await fetch(`${brokenBase}/plugins/db-mcp/api/audit?query=x&limit=5`)
  const brokenBody = await brokenAnswer.json()
  check('an unreadable log reports ok false and its error', brokenBody.ok === false && typeof brokenBody.error === 'string' && brokenBody.error.length > 0, JSON.stringify(brokenBody))
  check('an unreadable log has an empty page, not a fabricated one', Array.isArray(brokenBody.entries) && brokenBody.entries.length === 0)
  await new Promise((resolve) => brokenServer.close(resolve))
  await rm(unreadableDir, { recursive: true, force: true })
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node dev/p5.test.mjs`
Expected: FAIL on `offset skips from the newest end`, `search matches the tool name`, `a percent sign is not a wildcard`, `an underscore is not a wildcard`, `a backslash is a character, not an escape`, `a quote matches literally`, `outcome=failed keeps only failures`, `clients is sorted and complete` and their neighbours — the current route ignores every parameter but `limit`, and there is no `matched` or `clients` field, so `undefined === 1` fails. The pre-existing checks through `:148` still pass.

**Why four checks and not one.** Each of the four literal-character checks has a decoy line that a wrong reading would match, so each can fail in exactly one way: `100%` vs the decoy's `1000` (a LIKE wildcard would answer 2), `a_b` vs `axb` (a LIKE wildcard would answer 2), `\` (an `ESCAPE '\'` layer would answer 0), `'` (a broken query-string round trip would answer 0 or 3). A check asserting only `matched === 1` on a fixture holding no competing text would pass against a wildcard implementation — which is exactly the defect this block used to have.

- [ ] **Step 3: Implement the helpers and the new `readAudit` in `src/host.js`**

Above `readAudit` (module scope is fine, next to `AUDIT_LIMIT_BYTES` at `:84`), add the searchable fields and the matcher. Nothing here is SQL: the haystack is built once per line and compared with `String.prototype.includes`, so `%`, `_`, `'` and `\` have no meaning.

```js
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
```

Then replace `readAudit(limit = 20)` (`:3406-3443`) with `readAudit(options = {})`, keeping the existing read/parse body verbatim (the `rotated` stat, the `ENOENT` early return, the `readFile` try/catch, the `split("\n")` + `JSON.parse` loop) and changing only the clamping, the two early returns and the tail:

```js
  async function readAudit(options = {}) {
    const raw = options && typeof options === "object" ? options : {};
    const limit = Math.max(1, Math.min(200, Number(raw.limit) || 20));
    const offset = Math.max(0, Math.min(100000, Math.floor(Number(raw.offset) || 0)));
    const query = String(raw.query || "").trim().toLowerCase().slice(0, 200);
    const outcome = raw.outcome === "ok" || raw.outcome === "failed" ? raw.outcome : "";
    const client = String(raw.client || "").slice(0, 120);
    // ... unchanged: rotated stat, readFile, ENOENT early return, parse loop ...
    // Both early returns become `{ entries: [], total: 0, matched: 0, clients: [],
    //   offset, limit, error, rotated }` — the same shape the success path returns,
    //   so the panel never has to guess whether a field is missing.
    const byText = entries.filter((entry) => {
      if (outcome === "ok" && entry.ok !== true) return false;
      if (outcome === "failed" && entry.ok !== false) return false;
      return auditMatches(entry, query);
    });
    /* The dropdown is built from this list, so it must not apply the client
       filter itself — picking one caller would otherwise hide all the others
       and the selection could never be changed back through the menu. */
    const clients = [
      ...new Set(byText.map((entry) => (typeof entry.client === "string" && entry.client) || "?")),
    ].sort().slice(0, 50);
    const matchedEntries = client
      ? byText.filter((entry) => ((typeof entry.client === "string" ? entry.client : "") === client))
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
      rotated,
    };
  }
```

Then replace the route body at `:5862-5873` (the inline `limit` clamp and the `readAudit(limit)` call) with a pass-through, because the clamping now lives in one place:

```js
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
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node dev/p5.test.mjs`
Expected: PASS — every new check, plus the pre-existing `:122-148` checks (`total === 2` with a rotated file, `limit is honoured`, `total stays accurate when the page is smaller`) unchanged.

- [ ] **Step 5: Commit**

```sh
git add src/host.js dev/p5.test.mjs
git commit -m "feat(audit): search and offset paging over the whole live log"
```

---

### Task 2: The panel pages the whole log instead of a tail

**Files:**
- Modify: `client.parts/app.js:3922` (`AUDIT_PAGE`), `:3932-3941` (audit state), `:4212-4221` (`applyAuditPayload`), `:4274-4306` (`loadAudit`, the tab effect, `loadMoreAudit`, `refreshAudit`), `:4330-4347` (in-memory filters), `:11243-11335` (the chips and select at `:11243-11271`, the list at `:11282-11323`, and the more button at `:11324-11335`), and the `__test` export map.
- Modify: `dev/render.test.mjs:1265-1268`, `:1282-1283` and `:1287-1297` (the pinned paging and filter checks).
- Test: `dev/render.test.mjs` (new checks beside those, and one runtime check in the `__test` block).

**Interfaces:**
- Consumes: `readAudit`'s answer from Task 1 (`entries`, `total`, `matched`, `clients`, `offset`, `limit`), `apiGet` (`client.parts/app.js:295`), `t()`.
- Produces:
  - `auditParams(state, offset, limit) → string` (module scope, exported through `__test`): builds `limit` and `offset` always, and `query` / `outcome` / `client` only when set. `state` is `{ query, outcome, client }`.
  - `loadAudit(patch, append = false)` — merges `patch` over the current inputs, fetches one page, and on success stores the inputs and the answer (appending to `entries` when `append`).
  - `auditMore()` — `loadAudit({}, true)` with `offset = audit.entries.length`.
  - `refreshAudit()` — first page again, keeping the filters and the revealed depth: `limit: Math.min(200, Math.max(AUDIT_PAGE, audit.entries.length))`, `offset: 0`.
  - State: `auditQuery = { query: '', outcome: '', client: '' }` (the request inputs, replacing `auditFilter` / `auditClient`) and `audit = { entries, total, matched, clients, file, error, rotated }`.
  - `auditSeq = React.useRef(0)` — a monotonic request id; an answer whose id is not the latest is dropped.

- [ ] **Step 1: Write the failing tests**

In `dev/render.test.mjs`, replace the four pinned paging checks at `:1265-1268` with checks for the new shape — the behaviour is the same, the expression is not:

```js
// The log holds more than a page, so "load more" asks the Host for the next
// slice by offset and hides once every matching line is on screen.
check('audit paging: a load-more button is wired to a handler', /className: 'dbmcp-btn is-small dbmcp-audit-more'/.test(source) && /onClick: auditMore/.test(source))
check('audit paging: the button hides once every match is shown', /audit\.entries\.length < audit\.matched/.test(source))
check('audit paging: a page is fetched by offset, bounded by AUDIT_PAGE', /const AUDIT_PAGE = 12/.test(source) && /params\.set\('offset', String\(offset\)\)/.test(source) && /params\.set\('limit', String\(limit\)\)/.test(source))
check('audit paging: the request builder omits an empty filter', /if \(state\.query\) params\.set\('query', state\.query\)/.test(source) && /if \(state\.outcome\) params\.set\('outcome', state\.outcome\)/.test(source) && /if \(state\.client\) params\.set\('client', state\.client\)/.test(source))
check('audit paging: the button reports a busy state', /auditBusy \? t\('audit\.loadingMore'\) : t\('audit\.loadMore'\)/.test(source))
```

Replace `:1282-1283` with:

```js
check('audit lazy load: the health callback never reads the audit file', !/const load = React\.useCallback\(async \(\) => \{[\s\S]{0,3000}loadAudit/.test(source))
check('audit lazy load: entering the tab reads the first page', /tab === 'audit' && !auditLoaded/.test(source) && /void loadAudit\(\{ offset: 0 \}\)/.test(source))
```

Keep `:1273-1275` (refresh) as they are: `refreshAudit` keeps its name and its `Math.max(AUDIT_PAGE, audit.entries.length)` limit.

Add, beside them, the race guard and the append:

```js
// A slow answer must never overwrite a newer one: the panel counts its requests
// and drops an answer whose number is no longer the latest.
check('audit race: every request takes a number', /const auditSeq = React\.useRef\(0\)/.test(source) && /const ticket = auditSeq\.current \+ 1[\s\S]{0,80}auditSeq\.current = ticket/.test(source))
check('audit race: a stale answer is dropped', /if \(ticket !== auditSeq\.current\) return/.test(source))
check('audit paging: load more appends, a fresh page replaces', /append \? \[\.\.\.current\.entries, \.\.\.page\] : page/.test(source))
```

And one runtime check in the `__test` block, beside the existing practice of pulling pure helpers out (`localClock`, `localStamp` at `:1645`). The binding must be `mod.__test`, not a bare `__test` — the file has no such variable, and `const { X } = __test` would throw a ReferenceError before any check runs:

```js
const { auditParams } = mod.__test
const bare = auditParams({ query: '', outcome: '', client: '' }, 24, 12)
check('audit request: bare filters send only paging', bare === 'limit=12&offset=24', bare)
const full = auditParams({ query: 'boom', outcome: 'failed', client: 'panel' }, 0, 12)
check('audit request: a query is url-encoded and carried', full === 'limit=12&offset=0&query=boom&outcome=failed&client=panel', full)
const spaced = auditParams({ query: 'select 1 from "t"', outcome: '', client: '' }, 0, 12)
check('audit request: the query survives encoding', spaced.includes('query=select+1+from+%22t%22') || spaced.includes('query=select%201%20from%20%22t%22'), spaced)
```

Finally, replace the four in-memory filter checks at `:1287`, `:1294-1297` — the filtering moved to the Host, so these now pin the request side:

```js
// Filters are applied by the Host, so they cover the whole file and not just
// the page that happens to be in memory.
check('audit filter: all/failed/ok are request filters', /const auditFilters = \[/.test(source) && /\{ id: 'failed', label: t\('audit\.filter\.failed'\) \}/.test(source) && /setAuditQuery\(\(current\) => \(\{ \.\.\.current, outcome: filter\.id \}\)\)/.test(source))
check('audit filter: an empty result has its own message', /audit\.filterEmpty/.test(source))
check('audit filter: the outcome rides on the request', /params\.set\('outcome', state\.outcome\)/.test(source))

check('audit client filter: options come from the Host, not the page', /const auditClients = audit\.clients/.test(source) && /auditClients\.map\(\(client\)/.test(source))
check('audit client filter: a stale selection falls back to all', /clientFilterValue = auditQuery\.client && auditClients\.includes\(auditQuery\.client\) \? auditQuery\.client : ''/.test(source))
check('audit client filter: the select is wired to a handler', /dbmcp-audit-client-filter/.test(source) && /setAuditQuery\(\(current\) => \(\{ \.\.\.current, client: event\.target\.value/.test(source))
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node dev/build-client.mjs && node dev/render.test.mjs`
Expected: FAIL — `auditParams is not a function`, and the source checks for `auditSeq.current`, `auditMore` and `audit.matched` do not match yet. The rest of the suite is green.

- [ ] **Step 3: Implement the state machine in `client.parts/app.js`**

Replace the audit state at `:3932-3941` and the mapper at `:4212-4221`. Keep `AUDIT_PAGE` (`:3922`), the `SETUP_LOG_VIEW` block (`:3923-3926`) and `const [settings, …]` (`:3927`) — they sit inside that stretch but belong to the setup card, not to audit:

```js
      const AUDIT_PAGE = 12
      // What the reader asked for: the filters, not the answer. Kept in one
      // object so a request is built from one place and `auditParams` is pure.
      const [auditQuery, setAuditQuery] = React.useState({ query: '', outcome: '', client: '' })
      const [audit, setAudit] = React.useState({
        entries: [], total: 0, matched: 0, clients: [], file: null, error: null, rotated: null,
      })
```

`applyAuditPayload(payload, append = false)` writes both counts and both lists through one updater:

```js
        setAudit((current) => {
          const page = payload.entries || []
          return {
            entries: append ? [...current.entries, ...page] : page,
            total: payload.total || 0,
            matched: payload.matched || 0,
            clients: payload.clients || [],
            file: payload.file || null,
            error: payload.error || null,
            rotated: payload.rotated || null,
          }
        })
```

`auditParams` goes at module scope, beside the other pure helpers the `__test` map exports (`localClock`, `localStamp`), and is added to that map right after `localStamp` (`:11503`) so the runtime checks below can call it:

```js
/* One place builds the query string, so the four parameters cannot disagree
   about how they are spelled. An empty filter is omitted, never sent as "". */
function auditParams(state, offset, limit) {
  const params = new URLSearchParams()
  params.set('limit', String(limit))
  params.set('offset', String(offset))
  if (state.query) params.set('query', state.query)
  if (state.outcome) params.set('outcome', state.outcome)
  if (state.client) params.set('client', state.client)
  return params.toString()
}
```

The sequence ref goes beside the other refs; `loadAudit` replaces `:4274-4288`:

```js
      const auditSeq = React.useRef(0)
      const auditQueryRef = React.useRef({ query: '', outcome: '', client: '' })

      const loadAudit = React.useCallback(async (patch = {}, append = false) => {
        /* No "already busy, drop it" guard here. A dropped search request can
           never be re-issued by anything else — the box would sit showing a
           term that was never searched — so the newest request always runs and
           the ticket below decides which answer survives. */
        const next = { ...auditQueryRef.current, ...patch }
        const offset = typeof next.offset === 'number' ? next.offset : 0
        const limit = append ? AUDIT_PAGE : Math.min(200, Math.max(AUDIT_PAGE, next.limit || AUDIT_PAGE))
        const ticket = auditSeq.current + 1
        auditSeq.current = ticket
        setAuditBusy(true)
        try {
          const payload = await apiGet(`/audit?${auditParams(next, offset, limit)}`)
          // An answer that is no longer the latest is dropped: a keystroke
          // already asked for a newer one, and merging would show both.
          if (ticket !== auditSeq.current) return
          auditQueryRef.current = { query: next.query, outcome: next.outcome, client: next.client }
          setAuditQuery(auditQueryRef.current)
          applyAuditPayload(payload, append)
          setAuditLoaded(true)
        } catch (error) {
          if (ticket !== auditSeq.current) return
          setAudit((current) => ({ ...current, error: String((error && error.message) || error) }))
          setAuditLoaded(true)
        } finally {
          /* Only the newest request owns the spinner; an older answer that
             arrives late must not clear it while the newer one is still out. */
          if (ticket === auditSeq.current) setAuditBusy(false)
        }
      }, [applyAuditPayload])
```

The tab effect becomes `if (tab === 'audit' && !auditLoaded) void loadAudit({ offset: 0 })`, and the two handlers become:

```js
      const auditMore = React.useCallback(() => {
        void loadAudit({ offset: audit.entries.length }, true)
      }, [audit.entries.length, loadAudit])

      const refreshAudit = React.useCallback(() => {
        void loadAudit({ offset: 0, limit: Math.min(200, Math.max(AUDIT_PAGE, audit.entries.length)) })
      }, [audit.entries.length, loadAudit])
```

**On the busy guard:** there is no "already in flight, drop it" early return — a dropped search request would never be re-issued, and the box would sit showing a term that was never searched. Every call bumps `auditSeq`, and only the answer carrying the newest ticket writes state, so overlapping requests cost at most one wasted round trip and can never overwrite each other.

- [ ] **Step 4: Wire the render**

The filters now ride on the request, so the two in-memory ones go away. At `:4330-4347`, delete `visibleAuditEntries`, and derive the dropdown from the Host's list instead of the page:

```js
      /* Literal labels keep the dictionary keys visible to the i18n checks —
         a `t(`audit.filter.${id}`)` would hide them as a computed key. */
      const auditFilters = [
        { id: '', label: t('audit.filter.all') },
        { id: 'failed', label: t('audit.filter.failed') },
        { id: 'ok', label: t('audit.filter.ok') },
      ]
      /* The Host returns every caller the filters admit, so picking one no
         longer hides the others. A stale selection — a search that dropped a
         caller — falls back to "all" instead of an empty list. */
      const auditClients = audit.clients
      const clientFilterValue = auditQuery.client && auditClients.includes(auditQuery.client) ? auditQuery.client : ''
```

Then in the card: the chips at `:11250-11252` compare against `auditQuery.outcome` (not `auditFilter`) and become

```js
                        className: `dbmcp-chip${auditQuery.outcome === filter.id ? ' is-active' : ''}`,
                        'aria-pressed': auditQuery.outcome === filter.id,
                        onClick: () => { setAuditQuery((current) => ({ ...current, outcome: filter.id })); void loadAudit({ outcome: filter.id, offset: 0 }) },
```

and the select at `:11264` becomes `onChange: (event) => { setAuditQuery((current) => ({ ...current, client: event.target.value })); void loadAudit({ client: event.target.value, offset: 0 }) }`.

Careful with `setAuditQuery` plus `loadAudit(patch)`: `loadAudit` merges `patch` over `auditQueryRef.current` and writes the merged inputs back on success, so the `setAuditQuery` call above only makes the control respond immediately and is then confirmed by the answer. Do not rely on the state updater alone — `loadAudit` is what actually re-requests.

Finally, the list at `:11285-11289` renders `audit.entries` (the outcomes are already filtered by the Host), so the empty branch collapses to:

```js
                  audit.entries.length === 0
                    ? h('div', { className: 'dbmcp-empty' }, auditQuery.query || auditQuery.outcome || auditQuery.client ? t('audit.filterEmpty') : t('audit.empty'))
                    : audit.entries.map((entry, index) =>
```

and the more button at `:11324-11334` points at `auditMore` with `audit.entries.length < audit.matched`.

The header aside at `:11228` keeps reporting `audit.entries.length` — it counts what is on screen, which is still what a count in a card header means. The whole-log counts arrive with Task 3's "showing" line.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `node dev/build-client.mjs && node dev/build-client.mjs --check && node dev/render.test.mjs && node dev/i18n.test.mjs`
Expected: PASS. `i18n.test.mjs` still passes because this task adds no key.

- [ ] **Step 6: Commit**

```sh
git add client.parts/app.js client.js dev/render.test.mjs
git commit -m "feat(audit): page the whole log by offset, and never let a stale answer win"
```

---

### Task 3: The search box

**Files:**
- Modify: `client.parts/app.js:11240-11256` (the toolbar, where the box goes) and the audit state block from Task 2 (the `auditSearch` state and the debounce effect).
- Modify: `dev/render.test.mjs` (new search checks, beside the audit block at `:1263-1299`).
- Modify: `client.parts/dict.js` (four keys, both locales).

**Interfaces:**
- Consumes: `auditParams` and `loadAudit` from Task 2, `audit.clients` and `audit.matched` from Task 1.
- Produces:
  - `AUDIT_SEARCH_DEBOUNCE = 250` (ms).
  - `auditSearch` state — the text in the box; `auditQuery.query` — the text the answer was fetched with. They differ while a keystroke is in flight, which is what the debounce effect exists to bound.
  - The debounce effect: after 250 ms of quiet, if `auditSearch.trim() !== auditQuery.query`, call `loadAudit({ query: auditSearch.trim(), offset: 0 })`.

- [ ] **Step 1: Write the failing tests**

Add, inside the audit block of `dev/render.test.mjs` (after the paging checks Task 2 rewrote):

```js
// The search box is the point of the feature: it reaches the whole file, it
// settles before it asks, and it says how much of the log matched.
check('audit search: the card carries a search box', /className: 'dbmcp-input dbmcp-audit-search'/.test(source) && /placeholder: t\('audit\.search'\)/.test(source))
check('audit search: typing settles before it asks', /const AUDIT_SEARCH_DEBOUNCE = 250/.test(source) && /setTimeout\([\s\S]{0,200}AUDIT_SEARCH_DEBOUNCE\)/.test(source))
check('audit search: a settled term goes to the first page', /auditSearch\.trim\(\) !== auditQuery\.query/.test(source) && /loadAudit\(\{ query: auditSearch\.trim\(\), offset: 0 \}\)/.test(source))
check('audit search: the meaning is on hover', /audit\.searchHint/.test(source))
check('audit search: it reports how much of the log matched', /audit\.matched/.test(source) && /audit\.showing/.test(source))
check('audit search: an empty box sends no query', /if \(state\.query\) params\.set\('query', state\.query\)/.test(source))
check('audit search: the term is cleared through the same builder', /setAuditSearch\(''\)[\s\S]{0,120}loadAudit\(\{ query: ''/.test(source))
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node dev/build-client.mjs && node dev/render.test.mjs`
Expected: FAIL on the seven new checks — there is no search box and no `AUDIT_SEARCH_DEBOUNCE`. The filter and paging checks Task 2 rewrote are already green.

- [ ] **Step 3: Add the keys to both dictionaries**

In `client.parts/dict.js`, after `audit.clientFilter.all` (`:324` in the en block, `:1198`-equivalent in the zh block — use the `edit` tool, never a redirect):

```js
        'audit.search': 'Search the audit log',
        'audit.searchHint': 'Any text a call left behind: the tool, the caller, the source, the table, the statement or the error. Case does not matter.',
        'audit.showing': 'Showing {shown} of {matched}',
        'audit.searchClear': 'Clear the search',
```

and their Chinese counterparts:

```js
        'audit.search': '搜索审计日志',
        'audit.searchHint': '匹配一次调用留下的任何文本：工具、调用方、数据源、表、语句或错误信息，不区分大小写。',
        'audit.showing': '显示 {shown} / {matched} 条',
        'audit.searchClear': '清除搜索',
```

- [ ] **Step 4: Wire the box**

Add the state beside the other audit state from Task 2:

```js
      const AUDIT_SEARCH_DEBOUNCE = 250
      // The text in the box. It is deliberately separate from
      // `auditQuery.query`, which holds the term the answer was fetched with:
      // the two differ for the length of one debounce, and that difference is
      // what keeps a request per keystroke from ever happening.
      const [auditSearch, setAuditSearch] = React.useState('')
```

In the audit card, above the outcome chips at `:11241-11243`, add the search row. It is not a `.dbmcp-row` — that class is a two-column label/field grid (`client.parts/style.js:1496-1504`) and the box needs the full width:

```js
            h('div', { className: 'dbmcp-audit-toolbar' },
              h('input', {
                className: 'dbmcp-input dbmcp-audit-search',
                type: 'search',
                value: auditSearch,
                placeholder: t('audit.search'),
                'aria-label': t('audit.search'),
                title: t('audit.searchHint'),
                onChange: (event) => setAuditSearch(event.target.value),
              }),
              auditQuery.query
                ? h('button', {
                    className: 'dbmcp-btn is-small',
                    type: 'button',
                    title: t('audit.searchClear'),
                    onClick: () => { setAuditSearch(''); void loadAudit({ query: '', offset: 0 }) },
                  }, t('audit.searchClear'))
                : null,
            ),
```

Then the debounce effect, beside the other audit effects:

```js
      React.useEffect(() => {
        const handle = setTimeout(() => {
          if (!auditLoaded) return
          const settled = auditSearch.trim()
          if (settled === auditQuery.query) return
          void loadAudit({ query: settled, offset: 0 })
        }, AUDIT_SEARCH_DEBOUNCE)
        return () => clearTimeout(handle)
      }, [auditSearch, auditQuery.query, auditLoaded, loadAudit])
```

Finally, the card's aside and the "showing" line report the two counts: `audit.matched` is how many lines the filters admit, `audit.entries.length` how many are on screen. Render `audit.showing` with the same replace pattern `audit.rows` and `audit.tz` already use:

```js
t('audit.showing').replace('{shown}', String(audit.entries.length)).replace('{matched}', String(audit.matched))
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `node dev/build-client.mjs && node dev/build-client.mjs --check && node dev/render.test.mjs && node dev/i18n.test.mjs`
Expected: PASS, including `both dictionaries define the same keys`, `no dead keys` and `every used key is defined in both dictionaries` for the four new keys.

- [ ] **Step 6: Commit**

```sh
git add client.parts/app.js client.parts/dict.js client.js dev/render.test.mjs
git commit -m "feat(audit): search the whole log from the panel"
```

---

### Task 4: The box looks like the rest of the panel

**Files:**
- Modify: `client.parts/style.js:469-478` (the filter row rules) — add the toolbar and search rules beside them.
- Test: `dev/render.test.mjs` (a style check beside the existing `.dbmcp-audit-sql` ones at `:1245-1252`).

**Interfaces:**
- Consumes: the `.dbmcp-input` base rule at `client.parts/style.js:2533` (the box reuses it unchanged); `.dbmcp-row` at `:1496` is **not** used, because it is a two-column label/field grid.
- Produces: `.dbmcp-audit-toolbar` (a full-width row that wraps), `.dbmcp-audit-search` (grows, minimum width, never a new input skin), and `.dbmcp-audit-client-filter` keeping its `margin-left: auto` so the dropdown stays at the right end.

- [ ] **Step 1: Write the failing test**

In `dev/render.test.mjs`, beside the audit CSS checks:

```js
// The search box is a layout, not a second input skin: it reuses `.dbmcp-input`
// and only says how much room it takes.
const auditSearchRule = source.slice(source.indexOf('      .dbmcp-audit-search {'), source.indexOf('      .dbmcp-audit-client-filter {'))
check('audit search: it grows into the free width', /flex: 1 1 220px/.test(auditSearchRule) && /min-width: 0/.test(auditSearchRule), auditSearchRule.slice(0, 120))
check('audit search: it borrows the panel input, it does not restyle one', !/border:/.test(auditSearchRule) && !/background:/.test(auditSearchRule))
check('audit search: the toolbar wraps instead of overflowing', /\.dbmcp-audit-toolbar \{/.test(source) && /flex-wrap: wrap/.test(source.slice(source.indexOf('      .dbmcp-audit-toolbar {'), source.indexOf('      .dbmcp-audit-client-filter {'))))
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node dev/render.test.mjs`
Expected: FAIL — `auditSearchRule` is an empty string, so every assertion on it fails.

- [ ] **Step 3: Add the rules in `client.parts/style.js`**

Insert immediately after `.dbmcp-audit-filters` (`:469-472`) and before `.dbmcp-audit-client-filter` (`:473`), so the slice in the test has both bounds:

```css
      .dbmcp-audit-toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px 8px;
        margin-bottom: 6px;
      }
      .dbmcp-audit-search {
        flex: 1 1 220px;
        min-width: 0;
      }
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node dev/render.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```sh
git add client.parts/style.js client.js dev/render.test.mjs
git commit -m "style(audit): give the search box the panel's own input skin"
```

---

### Task 5: The docs say what the tab now does

**Files:**
- Modify: `docs/guide.md:111` (the Audit log row of the tab table) and the same row in `docs/guide.zh.md`.
- Modify: `docs/reference.md:28` (`GET /audit?limit=N`) and `:1249-1265` (the `logs/audit.jsonl` section).
- Modify: `CHANGELOG.md` (a `### Added` entry under `## [Unreleased]`, above the current `### Fixed` at `:24`).

**Interfaces:**
- Consumes: the route contract from Task 1 (`offset`, `query`, `outcome`, `client`; answers with `matched` and `clients`) and the panel behaviour from Tasks 2-4.
- Produces: no code.

- [ ] **Step 1: Update the two guides**

Replace the audit cell at `docs/guide.md:111` with a row that names the new controls: a **search box** matching any text a call left behind (tool, caller, source, table, statement, error; case-insensitive; `%` and `_` are literal), outcome and client filters that apply to the whole log, and **Load more** paging through every match. Make the same edit to the corresponding row in `docs/guide.zh.md` — read that file first and replace its existing audit row; do not add a second row.

- [ ] **Step 2: Update the reference**

Replace `docs/reference.md:28` with a `/audit` row that documents all five parameters and the answer:

```markdown
| `GET /audit?limit=N&offset=M&query=Q&outcome=ok\|failed&client=C` | one page of the tool-call audit log, newest first: `limit` (default 20, max 200), `offset` (lines to skip from the newest end), `query` (case-insensitive substring over `tool`, `client`, `datasource`, `table`, `sql`, `error`, `code` and every `sources[]` entry — `%`, `_` and quotes are literal, and a blank query filters nothing), `outcome` (`ok` / `failed`; anything else means all), and `client` (exact recorded name). Answers `entries`, `total` (every parsable line, filters ignored), `matched` (lines passing every filter), `clients` (the sorted distinct callers among the lines matching `query` and `outcome`, max 50 — the `client` filter is left out so the dropdown can still offer the other callers), `offset`, `limit`, `file` (the path it read) and `rotated` (the `audit.1.jsonl` beside it, or `null`). The rotated file is reported, never searched |
```

In the `logs/audit.jsonl` section (`:1249`), add one sentence: the panel reads and searches **the live file only**, and the rotated file is a hint rather than a second source — so `total` and the hint always agree.

- [ ] **Step 3: Update the changelog**

Under `## [Unreleased]`, add above `### Fixed`:

```markdown
### Added
- **The audit tab pages and searches the whole log.** It used to load the newest 12 lines and filter them in the browser, so anything older than the 200-line window could not be reached at all. `GET /audit` now takes `offset`, `query`, `outcome` and `client`, and answers with `matched` (the filtered count, beside the unchanged `total`) and `clients` (the callers present, so the dropdown no longer reflects only the page on screen). The search box matches any text a call left behind — tool, caller, source, table, statement, error — case-insensitively, with `%`, `_` and quotes treated literally, and it settles for 250 ms before asking. No database was added: the file rotates at 512 KiB, which caps it near 2300 lines and about 40 ms of parsing.
```

- [ ] **Step 4: Run the documentation checks**

Run: `node dev/docs.check.mjs && node dev/changelog.mjs check`
Expected: PASS — balanced fences, tables whose rows agree on their column count, real relative links, no code-page damage, and a changelog section the checker accepts.

- [ ] **Step 5: Run the whole suite**

Run: `npm test`
Expected: PASS. If `dev/audit-entries.test.mjs` skips for lack of a Python with the server's dependencies, that is the local skip the file documents, not a failure.

- [ ] **Step 6: Commit**

```sh
git add docs/guide.md docs/guide.zh.md docs/reference.md CHANGELOG.md
git commit -m "docs(audit): say that the log pages and searches as one file"
```

---

## Self-Review

**1. Spec coverage.** There is no spec; the measurements table is the design's evidence and every row of it is used by a decision in Global Constraints. The five behaviours the request names — whole-log paging, whole-log search, outcome filter, client filter, and honest counts — each have a task: Task 1 (Host), Tasks 2-3 (panel), Task 4 (presentation), Task 5 (documentation).

**2. Step scan.** Every step names the signature it builds or the assertion it must satisfy. The client tasks quote exact expressions where a check greps them, because the check is the contract; they do not quote function bodies beyond the state updater, which the tests cannot determine.

**3. Type consistency.** `readAudit({ limit, offset, query, outcome, client })` and its answer `{ entries, total, matched, clients, offset, limit, error, rotated }` are fixed in Task 1 and consumed unchanged in Tasks 2-3. `auditParams(state, offset, limit)` is defined in Task 2 and called by that same task; `loadAudit(patch, append)` keeps one arity from Task 2 through Task 3. `auditQuery` is `{ query, outcome, client }` everywhere; `audit` never holds filter inputs.

**4. Review Focus.** All five lines have a test: the literal-character tests and the combined-filter and rotated-file tests in Task 1; the stale-answer, hidden-button and empty-page checks in Task 2; the "no matches" message in Task 3; the error path in Task 1.

**5. Proportion.** Five tasks for a feature that adds roughly 90 lines of Host code, rewrites about 120 lines of panel state, and adds four dictionary keys — the plan is shorter than the code it describes, and it contains no function body that its own tests already determine.
