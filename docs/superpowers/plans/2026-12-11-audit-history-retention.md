# Audit Log: Read the Rotated History, and Let It Expire — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the audit tab search and page **every retained segment** of the log instead of only the live file, and add one setting — `auditRetentionSegments` — that keeps only the newest N of them. No database is introduced.

**Architecture:** The log stays plain JSONL in `logs/`. Rotation stops overwriting one fixed name and starts numbering segments (`audit.1.jsonl`, `audit.2.jsonl`, …), so history accumulates instead of being replaced. `readAudit` in the Host parses the whole retained set, oldest-first, capped at `AUDIT_READ_SEGMENTS_MAX` segments; the Python half (`server/audit.py`) lists the same files, so `mine_relations` still mines joins out of everything on disk. Deletion is a separate, opt-in concern: `auditRetentionSegments = 0` (the default) keeps every segment forever, and any positive value keeps only the newest N rotated segments, deleting the oldest beyond that at the moment a writer rotates.

**Tech Stack:** Node 22 ES modules (`src/host.js`, `node:fs/promises`, no new dependencies); Python 3 stdlib (`server/audit.py`); the panel's `h()` helper and `React.useState` (`client.parts/app.js` + `dict.js` + `style.js`, concatenated into `client.js` by `dev/build-client.mjs`); the repo's `check(name, condition, detail)` counter for `node dev/*.mjs` and `unittest` for `node dev/*.test.py`.

**Spec:** none. This feature came out of a sizing discussion that rejected a SQLite/FTS5 ingest layer as too expensive for a bounded file. The measurements below are what the design is argued from, and they replace a spec.

## Measurements

Run on this machine, `node v22.19.0`, against the real log at `C:\Users\administor-\.dsh\db-mcp\logs\` (847 lines / 190,065 B in `audit.jsonl`, +1 rotated file) and against synthetic corpora shaped from that file (224 B/line average, 965 B/line in the JSON-heavy case).

| Fact | Value | Consequence |
|---|---|---|
| Real usage, measured | 847 calls over 21.0 h = **967 lines/day** ≈ 216 KiB/day | One 512 KiB segment ≈ **2.42 days** of history. |
| `AUDIT_LIMIT_BYTES` (`src/host.js:84`) | 512 KiB | Unchanged; a segment is still bounded. |
| Segments in a retention count | 7 d → 3, 30 d → 12, 90 d → 37 | The same numbers read the other way: keeping 7 / 30 / 90 segments is 17 d / 73 d / 218 d of history. |
| `stat` of all 31 segment files | **0.30 ms** | A prune may list and unlink from the directory on every rotation. |
| Parse whole retained set, uncached — 7 d / 30 d / 90 d | **12.0 / 53.6 / 153.8 ms** | One request can afford to parse the set; a keystroke cannot afford 90 d. |
| Parse with a per-file `name:mtime:size` cache, cold / warm / after one append | 13.5–170.6 / **0.09–0.49** / **8.1–10.5 ms** | A cache is 6× faster after an append, and 400× faster when warm — but costs retained heap. |
| Retained heap for parsed entries | **743 B/entry** at 32,760 entries (23.2 MiB); **845 B/entry** at 91,260 (73.5 MiB) | A cache for a 90-day window would hold ~74 MiB in the Host. Rejected. |
| Substring filter over the parsed array | 0.4 / 5.7 / 26–33 ms at 7 d / 30 d / 90 d | The filter is cheaper than the parse; parsing is the whole cost. |
| Rotation frequency | once per **2.42 days** | Numbering segments adds no measurable write-side cost. |

**Decisions, from the table:**

1. **No cache.** 53.6 ms for a twelve-segment read and 153.8 ms at the forty-segment cap are each one debounced request per settled search — affordable. A cache buys 0.1 ms at the price of up to 74 MiB retained, which is the wrong trade for a panel that is opened occasionally. The threshold to revisit is when the *read cap* below is raised past roughly 40 segments; not before.
2. **`AUDIT_READ_SEGMENTS_MAX = 40`** (~97 days, ~20 MB, ~154 ms worst case). It bounds a read even when retention is off, so a machine left running for a year cannot make the tab crawl. Truncation is **reported**, never silent.
3. **Never delete by default.** `auditRetentionSegments` defaults to `0`, meaning "keep forever". Deleting a user's audit history is data loss; it happens only because someone asked for it.
4. **Numbered segments, not timestamped names.** `audit.1.jsonl` stays the first rotation, so every existing test, doc and changelog entry that names it stays true.
5. **A count, not an age.** `auditRetentionSegments` counts segments rather than days, and that is a decision, not a shorthand. An age would have to be read off mtimes — which a copy, a restore, an archive extract or a hand-edited file rewrites silently — and it would keep wildly different amounts of history on a busy machine than on an idle one: at the measured 967 calls a day, "30 days" is 12 segments and ~6 MB, while on a laptop that runs a handful of queries a day the same 30 days never fills one file and silently keeps everything the machine ever did. A count is the same promise in both cases, needs no clock, cannot be defeated by a touched mtime, and is the one thing the two writers can agree on without either of them having to stamp an age into the file. `dev/p5.test.mjs` pins it directly (`retention counts segments, it does not read their age`, Task 2 Step 1).

## Why the log has two writers (and why that stays)

The request asked why the Host and the Python server *both* write this file. The answer is
that they never write the **same call**: `DB_MCP_AUDIT=1` is the ownership flag, and exactly
one of them is the owner of any given call.

| Path | Who runs the statement | Who writes the line | `DB_MCP_AUDIT` |
|---|---|---|---|
| DSH agent over the Host's stdio child | Python child | **Host** (`appendAudit` via `bridge.call`) | unset (`src/tools.js:1210-1220`) |
| Panel's own `/mcp/call`, previews, probes | same child | **Host** (`callTool` → `bridge.call(…, { client: "panel" })`, `src/host.js:2307`) | unset |
| Outside stdio client (VS Code, Cursor, Codex…) | the client's **own** child | **Python** (`audit.record`) | `1`, from the printed entry (`src/host.js:3692`) |
| HTTP child (`/mcp` for outside clients) | its own child | **Python** (`audit.record`) | `1`, set by the Host (`src/tools.js:1435`) |
| `dsh-db-mcp mcp` (standalone stdio) | its own child | **Python** (`audit.record`) | `1`, set by the CLI (`src/cli.js:202`) |

The Host's wrapper only sees calls **it forwarded**. A client pointed straight at the HTTP
endpoint, or a stdio child the panel's printed entry spawned, never comes back through the
Host — no restart of the Host could ever reach it. So the process that ran the statement is
the only one that can honestly record it, and the flag is what keeps the Host from recording
a call a second time. `server/audit.py:1-27` says the same thing in the code, `docs/reference.md:1409-1418`
states the rule, and `dev/audit-entries.test.mjs:143-244` pins all four paths plus the
"exactly one line" property.

**Consequence for this plan:** retention has to be implemented **twice** (Task 2 in the Host,
Task 3 in Python) not because the design is duplicated for its own sake, but because either
writer can be the one that rotates — whichever ran the call that overflowed the file. Both
read the same `settings.json`, so the count is one setting; only the rotation and prune code
is mirrored. Dropping the Python writer would lose every outside-client line, which is the
entire reason it exists.

## Global Constraints

- `logs/audit*.jsonl` stays the only store. One JSON object per line, the shape `auditRecord` (`src/tools.js:673-709`) already writes: `{ at, tool, datasource, ok, ms, client, sources?, sql?, table?, error?, rows?, code? }`. No second file format, no index, no ingest cursor.
- Rotated names are `logs/audit.<k>.jsonl`, `k` a positive integer, `k = 1` for the first rotation ever. Because rotation writes `max(k) + 1`, the oldest segment has the **lowest** `k` and the newest rotated segment has the **highest**.
- **Oldest-first read order:** segments by ascending `k`, then the live `audit.jsonl` last. This is the order `server/audit.py:77` already uses for its two files and the order the panel needs (newest end = tail of the assembled array).
- The live `audit.jsonl` is **never** deleted or renamed by retention. Only `audit.<k>.jsonl` segments expire.
- `total` changes meaning once: it becomes every parsable line across all **read** segments. `matched` keeps its meaning (lines passing every filter). Both must come from the same parsed set or the panel's "showing X of Y" lies.
- `limit` stays capped at **200**; the panel keeps `AUDIT_PAGE = 12`.
- Matching stays a case-insensitive substring over `tool`, `client`, `datasource`, `table`, `sql`, `error`, `code` and every `sources[]` entry. `%`, `_`, `'`, `\` remain literal — there is no `LIKE` and no escaping layer.
- A blank or whitespace-only query means "no filter", never "matches nothing".
- Retention is expressed in **segments**, not days: `auditRetentionSegments`, integer `0…200`, `0` = keep forever. A positive value keeps the newest N rotated segments and deletes the ones with the lowest `k` past that. It is read by both writers from the same `settings.json`.
- Chinese copy is written with the `edit` tool, never through PowerShell redirection (it rewrites UTF-8 as UTF-16LE and breaks the file).
- Commits use explicit paths (`git add <file> …`), never `git add -A`.
- No new dependency: `node:*` and Python stdlib only.
- Every task ends green: `node dev/p5.test.mjs` for Host work, `npm run test:engines` for Python work, `node dev/build-client.mjs --check && node dev/render.test.mjs && node dev/i18n.test.mjs` for panel work; `npm test` at the branch tip.

## Review Focus

1. **A segment that is deleted while a read is in flight.** Reaching the end of the file set must not throw and must not return a half-assembled set that makes `total` smaller than `matched`. A missing or unreadable segment is skipped, exactly as `server/audit.py:90` already skips one. Pinned by Task 1's vanished-segment test.
2. **A `k` collision between the two writers.** The Host and the Python child both rotate the same file. Two rotations racing must lose at most the loser's rename (its lines stay in the live file) and must never leave two segments with the same name or overwrite a segment that already holds history. Pinned by Task 3's collision test.
3. **More segments than the read cap.** With 41+ segments on disk the read must stop at 40, say so in the answer, and still page correctly — a caller must be able to tell "history ends here" from "I stopped early". Pinned by Task 1's cap test.
4. **Retention deleting something it should not.** `auditRetentionSegments = 0` must delete nothing; the newest N segments must survive a prune of any N; and the live file must survive every value. Pinned by Task 2's three-way test.
5. **A rotated file that the panel used to ignore.** Before this change `total` counted the live file only, and `dev/p5.test.mjs:144` pinned exactly that. That assertion is being reversed deliberately — the plan must rewrite it rather than leave a test that documents the old behaviour.

---

## File Structure

| File | Responsibility |
|---|---|
| `src/host.js` | `AUDIT_SEGMENT_RE`, `AUDIT_READ_SEGMENTS_MAX`, `auditSegmentFiles()`, `pruneAuditSegments()`, the rewritten `readAudit`, numbered rotation in `appendAudit`, and `auditRetentionSegments` in `readSettings` / `writeSettingsUnlocked`. |
| `server/audit.py` | `segment_files()`, `lines()` over every segment, numbered rotation and pruning in `record()`, `retention_segments()` reading `settings.json`. |
| `client.parts/app.js` | The retention number box and its save handler; the `segments` / truncation hint in the audit card. |
| `client.parts/dict.js` | New `audit.*` / `render.*` keys in **both** locales. |
| `client.parts/style.js` | No change — the retention row reuses `dbmcp-render-field` and the hints reuse `dbmcp-hint`. |
| `client.js` | Generated by `node dev/build-client.mjs`. |
| `dev/p5.test.mjs` | Multi-segment read, ordering, cap, vanished segment, retention pruning, and the reversed `total` assertions. |
| `dev/audit.test.py` | Numbered rotation, collision, `lines()` over several segments, `retention_segments()` parsing. |
| `dev/render.test.mjs` | Re-point the pinned audit checks at the new hint copy and the retention control. |
| `docs/reference.md` | `/audit` answer gains `segments` / `segmentsTruncated`; the settings table gains `auditRetentionSegments`; the `logs/audit.jsonl` section describes numbering. |
| `docs/safety.md`, `docs/safety.zh.md` | The retention sentence beside the existing rotation sentence. |
| `CHANGELOG.md` | One `### Added` entry under `## [Unreleased]`. |

---

### Task 1: The Host reads every segment, oldest first

**Files:**
- Modify: `src/host.js:76-87` (constants), `:3407-3511` (`appendAudit` read side unchanged, `readAudit` rewritten)
- Modify: `src/host.js:5929-5944` (the `/audit` route passes the new fields through)
- Test: `dev/p5.test.mjs` (replace the `rotated` block at `:128-131`; append after `:148`)

**Interfaces:**
- Consumes: `auditFile` (`src/host.js:2702`), `readFile` / `stat` / `readdir` from `node:fs/promises` (already imported at `:30-39`), `dir` (the runtime directory closure variable), and the entry shape from `src/tools.js:673-709`.
- Produces:
  - `const AUDIT_SEGMENT_RE = /^audit\.(\d+)\.jsonl$/;` — next to `AUDIT_ROTATED_FILE` at `:80`.
  - `const AUDIT_READ_SEGMENTS_MAX = 40;` — the read cap.
  - `async function auditSegmentFiles() → Promise<{ files: string[], truncated: boolean, newest: string|null }>` — absolute paths, **oldest first** (ascending `k`), live file last, each entry `stats`-verified to still exist; `newest` is the highest-`k` segment on disk (the newest rotation), which is what `rotated` now reports.
  - `readAudit(options)` answer becomes:
    `{ entries, total, matched, clients, offset, limit, error, segments, segmentsTruncated, rotated }`
    - `total` — every parsable line across the files actually read.
    - `segments` — `{ file: string, name: string, lines: number, bytes: number, mtime: string }[]`, oldest first, for the files actually read.
    - `segmentsTruncated` — `true` when `AUDIT_READ_SEGMENTS_MAX` cut the set short, so the panel can say history continues beyond what it searched.
    - `rotated` — the newest rotated segment's path (the highest `k` on disk) or `null`; the
      **key** is unchanged so `dev/render.test.mjs:1298` and `client.parts/app.js:11356` keep
      working, but its *value* moves from the fixed `audit.1.jsonl` to whichever segment was
      written last.

- [ ] **Step 1: Write the failing tests**

Task 2 appends to the same file and uses `utimes` to prove a segment's age does **not**
matter, so the import line at `:6` gains both names once, in Task 1's commit:

```js
import { mkdtemp, rm, readFile, writeFile, mkdir, readdir, unlink, utimes } from 'node:fs/promises'
```

The rotated-file block at `:128-131` must stop leaking into the assertions below it — those below count the live file only. Replace `:128-131` with:

```js
  // The rotated file is exercised by its own block below; remove it here so the
  // paging assertions that follow keep counting one file.
  const rotatedPath = join(dir, 'logs', 'audit.1.jsonl')
  await writeFile(rotatedPath, JSON.stringify({ at: '2026-11-07T13:00:00.000Z', tool: 'mcp__db__list_tables', ok: true }), 'utf8')
  const withRotated = await get('/audit?limit=5')
  check('a rotated audit file is reported to the panel', withRotated.body.rotated === rotatedPath)
  check('a rotated audit file is searched, not merely reported', withRotated.body.total === 1)
  await unlink(rotatedPath)
```

Then append the multi-segment block **after the paging/search block** — after
`:237` (`no matches is an empty page with matched 0`) and before the unreadable-log
block at `:239`, not after `:148`. Every check between `:150` and `:237` counts a
single three-line live file, so a segment left behind by this block would turn
`total === 3` into `total === 7` and fail tests it never meant to touch:

```js
  // --- several segments are one log ---------------------------------------
  // `audit.1` is the first rotation ever, so it holds the OLDEST history and
  // `audit.2` is the newer one: ascending k is oldest-first.
  const auditAt = (at, over) => JSON.stringify({ at, tool: 'mcp__db__list_tables', ok: true, ms: 5, client: 'panel', ...over })
  await writeFile(join(dir, 'logs', 'audit.1.jsonl'), [auditAt('2026-11-01T10:00:00.000Z', { sql: 'oldest one' }), auditAt('2026-11-01T10:01:00.000Z', { sql: 'oldest two' }), ''].join('\n'), 'utf8')
  await writeFile(join(dir, 'logs', 'audit.2.jsonl'), [auditAt('2026-11-02T10:00:00.000Z', { sql: 'middle one' }), auditAt('2026-11-02T10:01:00.000Z', { sql: 'middle two' }), ''].join('\n'), 'utf8')
  await writeFile(
    join(dir, 'logs', 'audit.jsonl'),
    [auditAt('2026-11-03T10:00:00.000Z', { sql: 'live one' }), auditAt('2026-11-03T10:01:00.000Z', { sql: 'live two' }), auditAt('2026-11-03T10:02:00.000Z', { sql: 'live three' }), ''].join('\n'),
    'utf8',
  )

  const whole = await get('/audit?limit=4')
  check('total counts every segment, not just the live file', whole.body.total === 7, String(whole.body.total))
  check('a page is cut from the newest end across segments', whole.body.entries.length === 4 && whole.body.entries[0].sql === 'live three')
  check('segments are reported oldest first', Array.isArray(whole.body.segments) && whole.body.segments.map((s) => s.name).join(',') === 'audit.1.jsonl,audit.2.jsonl,audit.jsonl', JSON.stringify(whole.body.segments))
  check('a segment reports its own line count', whole.body.segments && whole.body.segments[0].lines === 2, JSON.stringify(whole.body.segments))
  check('the newest rotated segment is the rotated hint', whole.body.rotated === join(dir, 'logs', 'audit.2.jsonl'))

  // offset counts from the newest end of the matched set, so offset=3 on seven
  // entries starts the page at the fourth line back — the last line of `audit.2`.
  const crossed = await get('/audit?limit=4&offset=3')
  check('paging crosses the segment boundary oldest-last', crossed.body.entries.map((e) => e.sql).join(',') === 'middle two,middle one,oldest two,oldest one', crossed.body.entries.map((e) => e.sql).join(','))
  check('matched follows the segment set', crossed.body.matched === 7)

  const acrossSearch = await get('/audit?query=oldest')
  check('a search reaches into the oldest segment', acrossSearch.body.matched === 2, String(acrossSearch.body.matched))

  // A segment that disappears between the listing and the read is skipped, not fatal.
  const vanishing = join(dir, 'logs', 'audit.3.jsonl')
  await writeFile(vanishing, `${auditAt('2026-10-31T10:00:00.000Z', { sql: 'vanishing' })}\n`, 'utf8')
  const beforeVanish = await get('/audit?limit=200')
  await unlink(vanishing)
  const afterVanish = await get('/audit?limit=200')
  check('a vanished segment is skipped instead of failing the read', afterVanish.body.ok === true && afterVanish.body.error === null, JSON.stringify(afterVanish.body.error))
  check('a vanished segment leaves a smaller but honest total', beforeVanish.body.total === 8 && afterVanish.body.total === 7, `${beforeVanish.body.total} -> ${afterVanish.body.total}`)

  // The read cap bounds a long-lived install and says so.
  for (let k = 3; k <= 45; k += 1) {
    await writeFile(join(dir, 'logs', `audit.${k}.jsonl`), `${auditAt('2026-10-01T10:00:00.000Z', { sql: `deep ${k}` })}\n`, 'utf8')
  }
  const capped = await get('/audit?limit=5')
  check('the read stops at the segment cap', capped.body.segments.length === 41, String(capped.body.segments.length))
  check('a cut read says it was cut', capped.body.segmentsTruncated === true)
  check('an uncut read says it was not cut', whole.body.segmentsTruncated === false)
  for (let k = 3; k <= 45; k += 1) await unlink(join(dir, 'logs', `audit.${k}.jsonl`))

  // Leave the directory as this block found it: Task 2's rotation and retention
  // checks create their own segments and would otherwise inherit these.
  for (const name of ['audit.1.jsonl', 'audit.2.jsonl']) {
    await unlink(join(dir, 'logs', name)).catch(() => {})
  }
  await writeFile(join(dir, 'logs', 'audit.jsonl'), '', 'utf8')
```

Note the cap arithmetic: after the files written above there are **45 numbered
segments** — `audit.1` and `audit.2` written at the top of this block, `audit.3`
(which `vanishing` creates and then unlinks) and the loop's `3…45`. The cap of 40 keeps
the 40 newest, which is `audit.6.jsonl` … `audit.45.jsonl`, and the live file is always
kept on top of the cap — so `segments.length === 41`. Assert exactly that; the
check also pins the two properties that matter, that the newest segments are the
ones kept and that the live file is never the one cut.

- [ ] **Step 2: Run the tests and watch them fail**

Run: `node dev/p5.test.mjs`
Expected: FAIL — `total counts every segment` reports 3 (live only), `segments is undefined`, and the cap checks report `undefined`.

- [ ] **Step 3: Implement the segment listing and the rewritten `readAudit`**

The code block below replaces the `AUDIT_FILE`…`AUDIT_ROTATED_FILE` pair at `:76-80`
(`AUDIT_FILE` is `:76`, the two-line comment `:77-79`, `AUDIT_ROTATED_FILE` `:80`), and is
inserted before `const CONNECT_HEALTH_FILE` at `:83`. Keep both values; drop `:77-79`'s "The
panel reads only the live file" sentence — that is the claim this task reverses — and add the
regex, the read cap, and a corrected note on `audit.1.jsonl`:

```js
const AUDIT_FILE = "logs/audit.jsonl";
const AUDIT_ROTATED_FILE = "logs/audit.1.jsonl";
/* Rotation numbers its output instead of overwriting one fixed name, so history
   accumulates. `audit.1.jsonl` is still the first rotation ever, which keeps every
   older note and test about that name true. */
const AUDIT_SEGMENT_RE = /^audit\.(\d+)\.jsonl$/;
/* A read parses the whole retained set, so the set is what bounds it: forty
   segments is about ninety-seven days at the measured 967 calls a day, 20 MB and
   154 ms. Past that the answer says so rather than growing without limit. */
const AUDIT_READ_SEGMENTS_MAX = 40;
```

Implement `auditSegmentFiles()` inside `createHost`, next to `readAudit`, so it closes over `dir`:

```js
async function auditSegmentFiles() {
  const names = await readdir(join(dir, "logs")).catch(() => []);
  const numbered = [];
  for (const name of names) {
    const match = AUDIT_SEGMENT_RE.exec(name);
    if (match) numbered.push({ name, k: Number(match[1]) });
  }
  // Oldest first: rotation writes `max(k) + 1`, so the lowest number is the oldest
  // rotation and the live file comes last.
  numbered.sort((left, right) => left.k - right.k);
  const kept = numbered.slice(-AUDIT_READ_SEGMENTS_MAX);
  return {
    files: [...kept.map((item) => join(dir, "logs", item.name)), auditFile],
    truncated: numbered.length > AUDIT_READ_SEGMENTS_MAX,
    // The newest rotation on disk — the whole numbered set, not just the kept
    // tail, so a reported `rotated` never lies about what exists.
    newest: numbered.length ? join(dir, "logs", numbered[numbered.length - 1].name) : null,
  };
}
```

Rewrite `readAudit`'s body — the function runs `:3426-3511`, `empty` is `:3434-3443`, the
`rotated` probe and its two-line comment are `:3444-3450`, and the live-file read is
`:3451-3463` — to loop over `auditSegmentFiles().files`, reading each with `readFile` and
skipping any that throw (a vanished or unreadable segment is skipped, exactly like a torn
line), accumulating `entries` oldest-first and a `segments[]` record per file that was
actually read. `total` becomes `entries.length`. The filter, `clients`, `matched`, offset and
reverse-then-slice logic (`:3473-3502`) stay byte-for-byte as they are, and the returning
object literal at `:3501-3510` gains `segments` and `segmentsTruncated`. The comment at
`:3444-3446` must be rewritten rather than kept — it states the old "the panel reads only the
live file" contract. `rotated` is no longer a fixed path: it is the newest segment, which the
listing already knows, so the old `stat(AUDIT_ROTATED_FILE)` probe is deleted and `rotated`
comes from the last numbered entry of the listing:

```js
const { files, truncated, newest } = await auditSegmentFiles();
const rotated = newest;
```

with the empty answer gaining `segments: [], segmentsTruncated: false`; `rotated` is already
`null` there.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `node dev/p5.test.mjs`
Expected: PASS — every check above plus the untouched audit block.

- [ ] **Step 5: Commit**

```sh
git add src/host.js dev/p5.test.mjs
git commit -m "feat(audit): read every rotated segment, oldest first"
```

---

### Task 2: Rotation numbers its output, and retention can expire it

**Files:**
- Modify: `src/host.js:3407-3424` (`appendAudit`)
- Modify: `src/host.js:2908-2947` (`readSettings`) and `:3048-3103` (the `rebuilt` literal and
  return of `writeSettingsUnlocked`, which itself runs `:3027-3104`)
- Test: `dev/p5.test.mjs` (append after Task 1's block)

**Interfaces:**
- Consumes: `AUDIT_SEGMENT_RE`, `auditSegmentFiles()`, and `numberField(source, key, low, high, fallback, label, rejected)` (`src/host.js:2734`).
- Produces:
  - `async function nextSegmentName() → Promise<string>` — `audit.<k>.jsonl` where `k = 1 + max existing k` (`audit.1.jsonl` when there is none).
  - `async function pruneAuditSegments(keep) → Promise<string[]>` — keeps the `keep` segments with the highest `k` and unlinks the rest; returns the removed names; never touches `audit.jsonl`; `keep <= 0` returns `[]` without reading the directory.
  - `settings.auditRetentionSegments` — integer `0…200`, default `0`.

- [ ] **Step 1: Write the failing tests**

Append to `dev/p5.test.mjs`, after Task 1's block:

```js
  // --- rotation numbers its output ----------------------------------------
  // `appendAudit` returns early while the log is switched off, and the audit block
  // above turned it off — so switch it back on, or the rotation below cannot run.
  await post('/settings', { auditLog: true })
  const settingsBefore = (await get('/settings')).body.settings
  check('retention defaults to keeping everything', settingsBefore.auditRetentionSegments === 0, String(settingsBefore.auditRetentionSegments))

  const setRetention = async (value) => {
    const answer = await post('/settings', { auditRetentionSegments: value })
    return answer.body && answer.body.settings ? answer.body.settings.auditRetentionSegments : null
  }
  check('retention is saved as a number', (await setRetention(30)) === 30)
  check('retention survives on disk', JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8')).auditRetentionSegments === 30)
  check('a fractional retention is refused', (await setRetention(1.5)) === 30)
  check('a negative retention is refused', (await setRetention(-1)) === 30)
  check('a retention past two hundred segments is refused', (await setRetention(201)) === 30)
  await setRetention(0)

  /* Rotation is driven through the Host's own writer, never by writing the file:
   * the numbering lives inside `appendAudit`, so a test that only writes a large
   * `audit.jsonl` would keep passing while the code still overwrote segment 1. */
  const manyLines = (n) => Array.from({ length: n }, (_, i) => JSON.stringify({ at: `2026-09-01T00:${String(i % 60).padStart(2, '0')}:00.000Z`, tool: 'mcp__db__list_tables', ok: true, ms: 1, client: 'panel', sql: 'x'.repeat(400) })).join('\n')
  await writeFile(join(dir, 'logs', 'audit.1.jsonl'), `${manyLines(1)}\n`, 'utf8')
  await writeFile(join(dir, 'logs', 'audit.jsonl'), `${manyLines(1400)}\n`, 'utf8')
  await host.__test.appendAudit({ at: '2026-09-02T00:00:00.000Z', tool: 'mcp__db__list_tables', ok: true, ms: 1, client: 'panel', sql: 'after rotation' })
  const afterRotate = (await readdir(join(dir, 'logs'))).filter((n) => /^audit(\.\d+)?\.jsonl$/.test(n)).sort()
  check('a rotation takes the next number instead of overwriting', afterRotate.includes('audit.2.jsonl'), afterRotate.join(','))
  check('the first segment survives a later rotation', JSON.parse((await readFile(join(dir, 'logs', 'audit.1.jsonl'), 'utf8')).trim()).sql !== 'after rotation')

  // Prune by count: keep the newest N segments, delete from the low-k end.
  for (let k = 1; k <= 5; k += 1) await writeFile(join(dir, 'logs', `audit.${k}.jsonl`), `${manyLines(1)}\n`, 'utf8')
  const segmentNames = async () => (await readdir(join(dir, 'logs'))).filter((n) => /^audit(\.\d+)?\.jsonl$/.test(n)).sort()

  const pruneNow = await post('/settings', { auditRetentionSegments: 3 })
  check('saving retention prunes immediately', pruneNow.body?.settings?.auditRetentionSegments === 3)
  const survivors = await segmentNames()
  check('the newest segments are the ones kept', survivors.includes('audit.5.jsonl') && survivors.includes('audit.4.jsonl') && survivors.includes('audit.3.jsonl'), survivors.join(','))
  check('the oldest segments past the count are deleted', !survivors.includes('audit.1.jsonl') && !survivors.includes('audit.2.jsonl'), survivors.join(','))
  check('the live file is never deleted', survivors.includes('audit.jsonl'), survivors.join(','))

  // A count does not depend on mtimes: a newest segment that looks ancient still survives.
  const ancient = new Date(Date.now() - 400 * 86400000)
  await utimes(join(dir, 'logs', 'audit.5.jsonl'), ancient, ancient)
  await post('/settings', { auditRetentionSegments: 3 })
  check('retention counts segments, it does not read their age', (await segmentNames()).includes('audit.5.jsonl'), (await segmentNames()).join(','))

  await post('/settings', { auditRetentionSegments: 0 })
  const allKept = await segmentNames()
  check('keeping everything deletes nothing', allKept.filter((n) => n !== 'audit.jsonl').length === 3, allKept.join(','))
```

`dev/p5.test.mjs`'s import at `:6` gains `utimes` (used only by the count-vs-age check above).

- [ ] **Step 2: Run the tests and watch them fail**

Run: `node dev/p5.test.mjs`
Expected: FAIL — `retention defaults to keeping everything` reports `undefined`, and the `saved as a number` check reports `null`.

- [ ] **Step 3: Add the setting, the numbering and the prune**

In `readSettings`, the `auditLog: value.auditLog !== false,` line is `:2917`; the new field
goes right after it, inside the same returned literal (`:2912-2946`):

```js
auditLog: value.auditLog !== false,
/* Zero means keep every segment forever, which is the default: deleting audit
   history is data loss and happens only when someone asks for it. */
auditRetentionSegments: numberField(value, "auditRetentionSegments", 0, 200, 0),
```

`numberField(value, key, low, high, fallback, label, rejected)` is `:2734`; called without
`label`/`rejected` it silently falls back on a bad stored value, which is what a read wants.

In `writeSettingsUnlocked` (the `rebuilt` literal opens at `:3048`, and
`auditLog: booleanSetting(patch, "auditLog", current.auditLog, ignored)` is `:3050`; the new
key goes immediately after it) — here the label and the `rejected` list matter, because this
is the call that must tell the caller its value was refused instead of quietly dropping it:

```js
auditRetentionSegments: numberField(
  patch,
  "auditRetentionSegments",
  0,
  200,
  current.auditRetentionSegments,
  "auditRetentionSegments",
  rejected,
),
```

Before the `const next = keepUnknown(await readJson(settingsFile), rebuilt);` line at `:3099`,
call the prune once so a saved setting takes effect at once:

```js
/* A new count is not a note for the next rotation: apply it now, or a reader
   who just asked to keep thirty segments would still see ninety. Placed before
   the write on purpose — a prune that throws must not leave the file
   half-written, and the `.catch` keeps a failed unlink from refusing the
   setting itself. */
await pruneAuditSegments(rebuilt.auditRetentionSegments).catch(() => []);
```

`nextSegmentName()` and `pruneAuditSegments()` live beside `auditSegmentFiles()`:

```js
async function nextSegmentName() {
  const names = await readdir(join(dir, "logs")).catch(() => []);
  let highest = 0;
  for (const name of names) {
    const match = AUDIT_SEGMENT_RE.exec(name);
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  return `audit.${highest + 1}.jsonl`;
}

async function pruneAuditSegments(keep) {
  const limit = Math.trunc(Number(keep) || 0);
  // Zero (or anything below it) is "keep everything": no directory read at all,
  // so the default costs nothing on every write.
  if (limit <= 0) return [];
  const names = await readdir(join(dir, "logs")).catch(() => []);
  const numbered = [];
  for (const name of names) {
    const match = AUDIT_SEGMENT_RE.exec(name);
    if (match) numbered.push({ name, k: Number(match[1]) });
  }
  // Ascending k is oldest first, so everything before the last `limit` entries is
  // the oldest tail — exactly what a segment count expires. When the directory
  // holds fewer than `limit` segments the end index is 0 or negative, so the
  // slice is empty and nothing is deleted.
  numbered.sort((left, right) => left.k - right.k);
  const removed = [];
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
```

Then `appendAudit` rotates to the counted name instead of the fixed one, and the
writer must be reachable from the test — a rotation is only observable through
the writer, so `__test` gains it (beside `sqlArgsOf` at `:6619`):

```js
      /* The rotation is only observable through the writer, and the writer is not
         on an HTTP route: exposing it here is what keeps the numbering testable
         without spawning a Python child or timing a real 512 KiB file. */
      appendAudit,
```

```js
const info = await stat(auditFile).catch(() => null);
if (info && info.size > AUDIT_LIMIT_BYTES) {
  // Numbered, never overwritten: `audit.1.jsonl` is the first rotation ever, and
  // each later one takes the next free number. A race that loses its rename
  // leaves its lines in the live file, which is the same degradation as before.
  const name = await nextSegmentName();
  await rename(auditFile, join(dir, "logs", name)).catch(() => {});
  await pruneAuditSegments(settings.auditRetentionSegments).catch(() => []);
}
```

- [ ] **Step 4: Run the tests and watch them pass**

Run: `node dev/p5.test.mjs`
Expected: PASS.

One existing assertion must be widened in the same commit: `dev/p5.test.mjs:363`
pins the exact key set of a rewritten `settings.json`, and a new setting is a new
key. Add `auditRetentionSegments` to that comma-joined string:

```js
  check('a corrupt file leaves no partial keys behind', Object.keys(rewritten).sort().join(',') === 'allowWrite,auditLog,auditRetentionSegments,catalog,cost,disabledTools,httpEnabled,httpPort,limits,statementTimeoutMs,textPolicy,updatedAt', Object.keys(rewritten).join(','))
```

- [ ] **Step 5: Commit**

```sh
git add src/host.js dev/p5.test.mjs
git commit -m "feat(audit): number rotated segments and keep only the newest N"
```

---

### Task 3: The Python half reads and rotates the same set

**Files:**
- Modify: `server/audit.py:41-42` (constants), `:60-92` (`path` / `lines`), `:358-386` (`record`)
- Test: `dev/audit.test.py` — append to `class AuditTest` after `test_an_oversized_file_is_rotated` (`:355`, which ends at `:361`; `test_a_broken_directory_never_breaks_the_call` begins at `:363`). `class ConcurrentAppends` needs no new case: `test_rotation_under_load_keeps_the_total` (`:441-454`) sums `audit.jsonl` and `audit.1.jsonl`, and the first rotation is still `audit.1.jsonl`, so numbering leaves that assertion true — provided the run rotates once, which it already does today (a second rotation under the old fixed name would have overwritten the first and failed the same 320-line total).

**Interfaces:**
- Consumes: `store.runtime_dir()` (`server/store.py`), `_settings()` (`server/audit.py:95`), `AUDIT_LIMIT_BYTES`.
- Produces:
  - `AUDIT_SEGMENT_RE = re.compile(r"^audit\.(\d+)\.jsonl$")`
  - `segment_files() -> list[Path]` — oldest first (ascending `k`), live file last; a missing directory yields `[path()]`.
  - `lines()` — signature unchanged, now every segment oldest-first.
  - `retention_segments() -> int` — `settings["auditRetentionSegments"]`, `0` when absent or unparsable, clamped `0…200`.
  - `prune() -> list[str]` — removed names; `[]` when the count is `0`.

- [ ] **Step 1: Write the failing tests**

Append to `class AuditTest` in `dev/audit.test.py`, after `test_an_oversized_file_is_rotated` (`:355`):

```python
    def test_a_second_rotation_takes_the_next_number(self):
        # Numbering, not overwriting: the point of the change is that history
        # accumulates, and a fixed name would silently replace it.
        logs = self.dir / "logs"
        logs.mkdir(parents=True, exist_ok=True)
        (logs / "audit.1.jsonl").write_text("{}\n", encoding="utf-8")
        (logs / "audit.jsonl").write_text("x" * (audit.AUDIT_LIMIT_BYTES + 10), encoding="utf-8")
        audit.record("list_tables", {}, 0.0, {"ok": True}, None)
        self.assertTrue((logs / "audit.2.jsonl").exists())
        self.assertEqual((logs / "audit.1.jsonl").read_text(encoding="utf-8"), "{}\n")

    def test_lines_reads_every_segment_oldest_first(self):
        logs = self.dir / "logs"
        logs.mkdir(parents=True, exist_ok=True)
        line = '{{"tool":"list_tables","ms":{}}}\n'
        (logs / "audit.1.jsonl").write_text(line.format(1), encoding="utf-8")
        (logs / "audit.3.jsonl").write_text(line.format(3), encoding="utf-8")
        (logs / "audit.jsonl").write_text(line.format(0), encoding="utf-8")
        self.assertEqual([row["ms"] for row in audit.lines()], [1, 3, 0])

    def test_retention_of_zero_deletes_nothing(self):
        logs = self.dir / "logs"
        logs.mkdir(parents=True, exist_ok=True)
        (logs / "audit.1.jsonl").write_text("{}\n", encoding="utf-8")
        self.assertEqual(audit.prune(), [])
        self.assertTrue((logs / "audit.1.jsonl").exists())

    def test_retention_keeps_the_newest_segments_and_deletes_the_rest(self):
        logs = self.dir / "logs"
        logs.mkdir(parents=True, exist_ok=True)
        for k in (1, 2, 3, 4, 5):
            (logs / f"audit.{k}.jsonl").write_text("{}\n", encoding="utf-8")
        live = logs / "audit.jsonl"
        live.write_text("{}\n", encoding="utf-8")
        # Age must not matter: an old mtime on the newest segment changes nothing,
        # because retention counts segments rather than reading their clocks.
        ancient = time.time() - 400 * 86400
        os.utime(logs / "audit.5.jsonl", (ancient, ancient))
        os.utime(live, (ancient, ancient))
        with unittest.mock.patch.object(audit, "retention_segments", return_value=3):
            removed = audit.prune()
        self.assertEqual(removed, ["audit.1.jsonl", "audit.2.jsonl"])
        self.assertEqual(
            sorted(p.name for p in logs.iterdir()),
            ["audit.3.jsonl", "audit.4.jsonl", "audit.5.jsonl", "audit.jsonl"],
        )
        # The live file is the current record: no count ever deletes it.
        self.assertTrue(live.exists())
```

`dev/audit.test.py`'s import block at `:14-22` gains `time` (it already has `os`,
`threading` and `unittest.mock`, so nothing else is needed).

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npm run test:engines`
Expected: FAIL — `AttributeError: module 'audit' has no attribute 'prune'`, and `test_a_second_rotation_takes_the_next_number` fails because the fixed name replaced `audit.1.jsonl`.

- [ ] **Step 3: Implement the mirror**

```python
AUDIT_SEGMENT_RE = re.compile(r"^audit\.(\d+)\.jsonl$")


def segment_files() -> list[Path]:
    """Every segment on disk, oldest first, the live file last.

    Rotation writes `max(k) + 1`, so the LOWEST suffix is the oldest history and
    `audit.jsonl` is the newest end. A directory that cannot be listed still
    yields the live path: a read must not fail because the logs are gone.
    """
    base = path()
    try:
        names = [item.name for item in base.parent.iterdir()]
    except OSError:
        return [base]
    numbered = []
    for name in names:
        match = AUDIT_SEGMENT_RE.match(name)
        if match:
            numbered.append((int(match.group(1)), base.parent / name))
    numbered.sort(key=lambda pair: pair[0])
    return [target for _k, target in numbered] + [base]
```

`lines()` keeps its docstring and becomes a loop over `segment_files()`. `record()` replaces the fixed rename:

```python
                if oversized:
                    try:
                        target.replace(target.parent / _next_segment_name(target.parent))
                    except OSError:
                        # Another writer rotated first: those lines are in an older
                        # file, and the next append creates a fresh one.
                        pass
                    else:
                        prune()
```

with, beside `prune`:

```python
def _next_segment_name(directory: Path) -> str:
    highest = 0
    try:
        for name in directory.iterdir():
            match = AUDIT_SEGMENT_RE.match(name.name)
            if match:
                highest = max(highest, int(match.group(1)))
    except OSError:
        pass
    return f"audit.{highest + 1}.jsonl"


def retention_segments() -> int:
    value = _settings().get("auditRetentionSegments")
    try:
        count = int(value)
    except (TypeError, ValueError):
        return 0
    return 0 if count < 0 else min(count, 200)


def prune() -> list[str]:
    """Delete the oldest numbered segments past the count; never the live file.

    Zero — the default — means keep everything, so the documented default costs
    nothing and no read of the directory happens. A count is honoured literally:
    the newest `count` segments survive whatever their mtimes say.
    """
    limit = retention_segments()
    if limit <= 0:
        return []
    removed: list[str] = []
    try:
        targets = segment_files()[:-1]
    except OSError:
        return []
    # `segment_files()` is oldest first, so the tail is what a count preserves.
    for target in targets[: max(0, len(targets) - limit)]:
        try:
            target.unlink()
            removed.append(target.name)
        except OSError:
            continue
    return removed
```

`server/audit.py` needs no new imports: `re` is already there at `:33` (for `_SQL_LITERAL`),
`time` at `:35`, `os` at `:32`, and `Path` at `:37`. Do not add a duplicate `import re` — the
module already uses it.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `npm run test:engines`
Expected: PASS, including the untouched `ConcurrentAppends` line counts.

- [ ] **Step 5: Commit**

```sh
git add server/audit.py dev/audit.test.py
git commit -m "feat(audit): rotate to numbered segments in the Python writer too"
```

---

### Task 4: `mine_relations` sees the whole history

**Files:**
- Modify: `server/main.py:795-815` (only if a default argument of its own limits the read)
- Test: `dev/main.test.py`, in `class MiningTheAuditLog` (`:784`), after `test_an_empty_log_mines_nothing` (`:860`)

**Interfaces:**
- Consumes: `audit.lines()` from Task 3 — it already returns every segment, so this task is a **verification**, not a rewrite. `mining.candidates(rows, keys, include_anonymous=False, limit=limit)` (`server/mining.py`) takes the list as-is.
- Produces: no new signature. If `main.py:798` is unchanged, the behaviour changes purely because `lines()` now sees more.

- [ ] **Step 1: Write the failing test**

`class MiningTheAuditLog` already has the fixture this needs: `:829` sets
`self.log = Path(self.tmp.name) / "logs" / "audit.jsonl"` and `:841`
`_write_log(*statements)` appends to it. Append:

```python
    def test_evidence_in_an_older_segment_is_still_mined(self):
        # `_write_log` only writes the live file, so the older segment is written
        # directly here: the point of the test is that `lines()` reaches it.
        older = self.log.parent / "audit.2.jsonl"
        older.write_text(
            json.dumps(
                {
                    "tool": "mcp__db__execute_sql",
                    "datasource": "shop",
                    "sql": "select * from t_trans t join t_order o on o.id = t.order_id",
                }
            )
            + "\n",
            encoding="utf-8",
        )
        payload = main.mine_relations()
        self.assertTrue(payload["ok"], payload)
        self.assertEqual(payload["imported"], 1, payload)
        self.assertEqual(payload["edges"][0]["from"], {"table": "t_trans", "column": "order_id"})
```

`dev/main.test.py` imports only `importlib.util`, `sys`, `unittest` and `pathlib.Path` at the
top (`:14-19`) — no `json`. The neighbouring `_write_log` (`:841-847`) does a function-local
`import json`, so follow that precedent: put `import json` as the first line of the new test
method rather than adding a module-level import the rest of the file does not need.

- [ ] **Step 2: Run it and watch it fail**

Run: `npm run test:engines`
Expected: FAIL — `imported == 0`, because the file the evidence lives in was never read.

- [ ] **Step 3: Confirm no code change is needed**

Read `server/main.py:795-815`. The read is `rows = audit.lines()` at `:798`, inside a
`try:` that resolves the profile first (`:795-797`), and it is already argument-less — so
Task 3 alone is sufficient and this step is a no-op. Say that in the commit body rather than
inventing a change. If a future edit ever passes a path or a limit there, widen it back to
the argument-less `audit.lines()`.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `npm run test:engines`
Expected: PASS.

- [ ] **Step 5: Commit**

```sh
git add dev/main.test.py server/main.py
git commit -m "test(audit): mining reaches joins recorded in older segments"
```

---

### Task 5: The panel says how much history it searched

**Files:**
- Modify: `client.parts/app.js:3945-3952` (the comment above the `audit` state, and the state itself), `:4232-4246` (`applyAuditPayload`), `:11356-11362` (the hint rows of the audit card), `:6098-6114` (beside `commitTextPolicy`), and `:7992` (the last field of `renderResults`, before the `dbmcp-render-fields` div closes at `:7993`)
- Modify: `client.parts/dict.js` — new keys in **both** locales, beside `'audit.rotated'` at `:320` (en) and `:1198` (zh)
- Modify: `client.js` — generated by `dev/build-client.mjs`
- Test: `dev/render.test.mjs` (the audit block at `:1245-1308`, appended after the `:1298` check)

**No `client.parts/style.js` change.** The retention row reuses the field classes the card
already defines — `dbmcp-render-field`, `dbmcp-render-head`, `dbmcp-render-label`,
`dbmcp-render-input`, `dbmcp-render-hint`, `dbmcp-input dbmcp-limit` — so a new selector
would be an unused rule. `dev/i18n.test.mjs` and the build's dead-key check stay quiet
only if the dictionaries carry every key `app.js` asks for.

**Interfaces:**
- Consumes: the `/audit` answer from Task 1 (`segments`, `segmentsTruncated`) and `/settings` from Task 2 (`auditRetentionSegments`). The panel already receives settings: `/health` carries them (`src/host.js:4568`), and `load()` hands them to `setSettings` at `client.parts/app.js:4253`.
- Produces:
  - The `audit` state initializer carries `segments: []` and `segmentsTruncated: false`, so the card may read `audit.segments.length` on the very first render without a guard.
  - `applyAuditPayload` keeps `segments: payload.segments || []` and `segmentsTruncated: payload.segmentsTruncated === true`.
  - New dictionary keys, **en** and **zh**: `audit.segments` (`{n} segments searched`), `audit.truncated` (the honest "older segments were not searched" sentence), `audit.retention` (`Rotated segments to keep`), `audit.retentionHint`, `audit.retentionForever` (`Keep everything`), `audit.retentionSaved`.
  - `commitRetentionSegments()` — posts `{ auditRetentionSegments: value }` and reloads, mirroring `commitTextPolicy` at `:6098-6114` exactly: a draft state, an early return when unchanged, a success notice, and a cleared draft plus error notice on failure.

- [ ] **Step 1: Write the failing checks**

In `dev/render.test.mjs`'s audit block, append after the `:1298` check:

```js
check('audit history: the card counts the segments it searched', /audit\.segments\.length/.test(source) && /fmt\(t\('audit\.segments'\)/.test(source))
check('audit history: a truncated read is reported, not hidden', /audit\.segmentsTruncated/.test(source) && /audit\.truncated/.test(source))
check('audit history: the state starts with the new fields, so the first render can read them', /segments: \[\], segmentsTruncated: false/.test(source))
check('audit retention: the setting is on the panel, not only in JSON', /auditRetentionSegments/.test(source) && /audit\.retention/.test(source))
```

The fourth check is the one that matters: without the setting on the card, retention would
be a `settings.json` key nobody can reach from the UI.

- [ ] **Step 2: Run them and watch them fail**

Run: `node dev/build-client.mjs && node dev/render.test.mjs`
Expected: FAIL on all four new checks.

- [ ] **Step 3: Draw the controls and carry the fields**

The state at `:3950-3952` gains both fields:

```js
      const [audit, setAudit] = React.useState({
        entries: [], total: 0, matched: 0, clients: [], file: null, error: null, rotated: null,
        segments: [], segmentsTruncated: false,
      })
```

and the comment above it (`:3945-3949`) must be corrected, not merely extended: its last
sentence — "`rotated` is the older file kept when the live file outgrew its cap: the panel
only reads the live file, so it has to say a tail lives elsewhere" — is the exact claim this
feature reverses. Replace it with: `segments` is every file the answer actually read, oldest
first; `segmentsTruncated` is the read cap saying it stopped short; `rotated` is only the
newest rotation's name now, kept so the card can still point at it. A reader who has only the
state needs that.

`applyAuditPayload` (`:4232-4246`) answers with a fixed object literal — `entries`, `total`,
`matched`, `clients`, `file`, `error`, `rotated` at `:4242` — so the new fields go in beside
`rotated`:

```js
            segments: payload.segments || [],
            segmentsTruncated: payload.segmentsTruncated === true,
```

Below the existing `audit.rotated` row at `:11356-11362`:

```js
                audit.segments.length > 1
                  ? h('p', { className: 'dbmcp-hint' }, fmt(t('audit.segments'), { n: audit.segments.length }))
                  : null,
                audit.segmentsTruncated
                  ? h('p', { className: 'dbmcp-hint is-warn' }, t('audit.truncated'))
                  : null,
```

`fmt(text, values)` is defined once at `client.parts/app.js:180` and replaces `{name}` from a
values object, so the dictionary key is spelled `{n}` and the code never hand-writes
`.replace('{n}', …)`. `dbmcp-hint` and `dbmcp-hint.is-warn` already exist
(`client.parts/style.js:2755`, `:395`), so both rows are already styled.

On the settings card the field goes **after** the statement-timeout field: that field's
`h('div', { className: 'dbmcp-render-field' }, …)` ends at `:7992`, the
`dbmcp-render-fields` div closes at `:7993`, and `renderResults` returns at `:7994`. Insert
between `:7992` and `:7993`, reusing exactly the markup the timeout field uses
(`dbmcp-render-field` / `dbmcp-render-head` / `dbmcp-render-label` / `dbmcp-render-input` /
`dbmcp-input dbmcp-limit` / `dbmcp-limit-unit` / `dbmcp-render-hint`: the first seven are
`client.parts/style.js:1268-1307`, and `dbmcp-limit-unit` is its own one-liner at `:1265` —
`dbmcp-limit` itself is styled through `.dbmcp-render-field .dbmcp-limit` at `:1301`), so no
new CSS is needed:

```js
            h(
              'div',
              { className: 'dbmcp-render-field' },
              h(
                'label',
                { className: 'dbmcp-render-head' },
                h('span', { className: 'dbmcp-render-label' }, t('audit.retention')),
                h(
                  'span',
                  { className: 'dbmcp-render-input' },
                  h('input', {
                    type: 'number',
                    className: 'dbmcp-input dbmcp-limit',
                    min: 0,
                    max: 200,
                    step: 1,
                    value: retentionDraft !== undefined ? retentionDraft : retentionSegments(),
                    'aria-label': t('audit.retention'),
                    disabled: busy,
                    onClick: (event) => event.stopPropagation(),
                    onChange: (event) => setRetentionDraft(event.target.value),
                    onBlur: () => commitRetentionSegments(),
                    onKeyDown: (event) => {
                      if (event.key === 'Enter') event.target.blur()
                    },
                  }),
                ),
              ),
              h(
                'p',
                { className: 'dbmcp-render-hint' },
                retentionSegments() === 0 ? t('audit.retentionForever') : t('audit.retentionHint'),
              ),
```

Beside `commitTextPolicy` at `:6098-6114`:

```js
      /** Drafted retention count while its number box is being typed into. */
      const [retentionDraft, setRetentionDraft] = React.useState(undefined)

      /** The stored count of rotated segments to keep; 0 means "keep everything".
          `settings` is the same object the allow-write switch reads at `:4510`,
          filled by `load()`. */
      const retentionSegments = () =>
        Number.isInteger(settings && settings.auditRetentionSegments) ? settings.auditRetentionSegments : 0

      /** Save the retention count; the server clamps it to 0…200. */
      const commitRetentionSegments = async () => {
        const next = Number(retentionDraft)
        if (!Number.isInteger(next) || next < 0 || next > 200) {
          setRetentionDraft(undefined)
          return
        }
        if (next === retentionSegments()) return
        try {
          await apiPost('/settings', { auditRetentionSegments: next })
          setRetentionDraft(undefined)
          setNotice({ message: t('audit.retentionSaved'), isError: false })
          await load()
        } catch (error) {
          setRetentionDraft(undefined)
          setNotice({ message: String((error && error.message) || error), isError: true })
        }
      }
```

`Number('')` is `0`, and `Number.isInteger(0)` is true — an empty box would otherwise save
"keep everything" instead of being refused, which is why the guard is spelled
`!Number.isInteger(next)` rather than a truthiness test.

- [ ] **Step 4: Run them and watch them pass**

Run: `node dev/build-client.mjs && node dev/build-client.mjs --check && node dev/render.test.mjs && node dev/i18n.test.mjs`
Expected: PASS — dictionary parity holds, no dead keys, no copy bypassing the dictionaries.

- [ ] **Step 5: Commit**

```sh
git add client.parts/app.js client.parts/dict.js client.js dev/render.test.mjs
git commit -m "feat(audit): show how much history was searched, and let it expire"
```

---

### Task 6: The docs and the changelog

**Files:**
- Modify: `docs/reference.md:28` (the `/audit` row), `:520` (the `settings.json` JSON literal) and `:573-578` (the prose beside `allowWrite`), `:1249-1263` (the `logs/audit.jsonl` section)
- Modify: `docs/safety.md:298-300` (the rotation sentence, wrapped across three lines), `docs/safety.zh.md:116` (one paragraph on one line)
- Modify: `docs/design-notes.md:300` and `:335` (the two `settings.json` tables)
- Modify: `CHANGELOG.md:35` (append to the existing `### Added` under `## [Unreleased]`)

**Interfaces:**
- Consumes: the route contract (Task 1), the setting (Task 2), the Python mirror (Task 3) and the panel copy (Task 5).
- Produces: no code.

- [ ] **Step 1: Update the reference**

`:28` is **one table row on one line** — the columns are `| route | description |`, so the
new fields must be woven into the existing sentence, not added as a trailing list after a
line break (a `|` or a blank line inside the row breaks the table, and
`dev/docs.check.mjs` counts columns). Three edits inside that row:

- After `matched` (…`matched` (lines passing every filter)…), add: `segments` (the files
  actually read, oldest first: `{file, name, lines, bytes, mtime}`) and
  `segmentsTruncated` (`true` when the read cap cut the set short).
- Replace the last sentence — `The rotated file is reported, never searched` — with the
  opposite fact: every retained segment is searched, oldest first, and `rotated` now only
  names the newest rotation.
- Leave `total`'s parenthetical alone; it becomes true of the larger set without changing
  a word ("every parsable line, filters ignored").

`:520` is a single-line JSON literal. Insert `"auditRetentionSegments": 0` after `"auditLog": true`
so the field order matches `readSettings` (`src/host.js:2917`).

The prose goes after `:578` — the paragraph that explains `allowWrite` / `httpEnabled` /
`httpPort` and the refusal of a mistyped boolean is the natural neighbour, and it is where a
reader arrives after reading the literal. One paragraph:

> `auditRetentionSegments` is how many rotated segments are kept, counted rather than
> timed: `0` (the default) keeps every one of them, and `1`–`200` keeps only the newest
> that many, deleting the oldest past that — at the next rotation, and immediately when
> this setting is saved. A value outside that range is refused with `400 bad_setting`.
> The live `audit.jsonl` is never deleted: it is the record being written, not history.

`:1249-1263` carries two things to change and one to keep:

- `:1249-1250` (`rotates to \`audit.1.jsonl\` at 512 KiB`) becomes a sentence about numbering:
  at 512 KiB the live file is renamed to the next free `audit.<k>.jsonl`, so `audit.1.jsonl`
  is the first rotation ever and each later one takes a higher number.
- `:1260-1263` must be **reversed**, not amended. It currently tells the reader the panel
  reads "the live file only", calls that deliberate, and says a rotated file is "reported but
  never paged into" — after this change every clause is false. Replace it with: the panel and
  `mine_relations` read every retained segment oldest-first, `total`, `matched` and search
  therefore cover the whole history, and the set is bounded by the 40-segment cap, past which
  the card says the read stopped early.
- The example line at `:1253` and the multi-source paragraph at `:1256-1258` stay untouched:
  the record shape does not change.

- [ ] **Step 2: Update the safety pages and the design note**

`docs/safety.md:298-300` carries the sentence across three lines: `:298` ends
`Result rows are never logged. The file`, `:299` is `rotates to \`audit.1.jsonl\` at 512 KiB and logging can be switched off with`,
`:300` is `\`auditLog: false\`.` — rewrap those three lines so the block at `:294-300` keeps
its paragraph shape. Give it the numbering clause and the retention clause in the same breath:

> …rotates to `audit.<k>.jsonl` at 512 KiB — `audit.1.jsonl` first, then `audit.2.jsonl`,
> and so on, so older history is kept rather than replaced. `auditRetentionSegments` (default `0`,
> meaning keep forever) is how many of those segments are kept.

`docs/safety.zh.md:116` ends its single paragraph with `文件到 512 KiB 会轮转为
\`audit.1.jsonl\`，日志可用 \`auditLog: false\` 关闭。` — replace that sentence, keeping the rest
of the paragraph. The replacement text is Chinese and must be written with the `edit` tool
(PowerShell redirection rewrites the file as UTF-16LE):

> 文件到 512 KiB 会轮转为下一个编号的 `audit.<k>.jsonl` —— 先是 `audit.1.jsonl`，再是 `audit.2.jsonl`，历史是累积的而不是被覆盖。`auditRetentionSegments`（默认 `0`，即永久保留）决定保留多少个轮转分片。日志可用 `auditLog: false` 关闭。

`docs/design-notes.md:300` keeps its row and becomes
`审计日志，超过 512 KB 轮转为编号分片 \`logs/audit.<k>.jsonl\`（保留策略见 \`auditRetentionSegments\`）`.
`:335`'s settings table needs a row, directly after `auditLog`:

| `auditRetentionSegments` | `0` | 轮转分片保留的**段数**，`0` 为永久保留；只保留 `k` 最大的若干段，`audit.jsonl` 永不删除 |

- [ ] **Step 3: Update the changelog**

`## [Unreleased]` (`:22`) already has an `### Added` section (`:24`) holding one bullet that
ends at `:35` — and that bullet is the audit-paging change this one extends. **Append to it**;
do not open a second `### Added` heading, and do not put the entry above `:24`, which would
leave a duplicate section for `dev/changelog.mjs check` to reject. Insert after `:35`
(blank line included):

```markdown
- **The audit tab searches the rotated history, and that history can expire.** Rotation used
  to rename the live file to `audit.1.jsonl` and overwrite it on the next rotation, so anything
  older than one rotation was gone — the paging above reached further back, but only as far as
  the live file went. It now numbers its output (`audit.1.jsonl`, `audit.2.jsonl`, …) and
  `GET /audit` parses every retained segment oldest-first, so search and paging reach the whole
  history. No database was added: the set is bounded by a 40-segment read cap (about 97 days at
  the measured 967 calls a day), which the answer reports as `segmentsTruncated` instead of
  growing without limit. `auditRetentionSegments` in `settings.json` (a count, `0`–`200`,
  default `0` = keep everything) keeps the newest N rotated segments and deletes the oldest
  past that, at the next rotation and immediately on save; the live file is never deleted.
```

- [ ] **Step 4: Run the documentation checks**

Run: `node dev/docs.check.mjs && node dev/changelog.mjs check`
Expected: PASS — balanced fences, table rows agreeing on column count, real relative links, no code-page damage, an accepted changelog section.

- [ ] **Step 5: Run the whole suite**

Run: `npm test`
Expected: PASS. If `dev/audit-entries.test.mjs` skips for lack of a Python with the server's dependencies, that is the documented local skip, not a failure.

- [ ] **Step 6: Commit**

```sh
git add docs/reference.md docs/safety.md docs/safety.zh.md docs/design-notes.md CHANGELOG.md
git commit -m "docs(audit): describe numbered segments and the retention setting"
```

---

## Self-Review

**1. Spec coverage.** There is no spec; the measurements table is the design's evidence and every row is consumed by a decision in Global Constraints. The request named three things — read the history files too, add a config that expires them, and explain why the log has two writers — and each has an owner: Task 1 (Host reads the set), Task 3 (the Python half reads and rotates the same set), Task 4 (the miner benefits), Task 2 (numbering + retention), Task 5 (panel), Task 6 (docs). The third is answered by the *Why the log has two writers* section above, which is also what justifies mirroring the rotation in Task 3 instead of deleting the second writer: neither can be dropped without losing a whole class of calls. The "count, not days" half of the second request is decision 5 in the Measurements section, and it names the reason (mtimes are not evidence of age; a count is the same promise on a busy machine and an idle one) rather than only the choice.

**2. Step scan.** Every step names the exact constant, signature or assertion it produces. Where a check greps an expression (`audit.segmentsTruncated`, `audit.retention`), the plan quotes it, because the check is the contract. Bodies appear only where the signature and tests do not determine them — `pruneAuditSegments` (which end of the ascending list is deleted, and the never-touch-live rule) and `segment_files` (ordering). Task 4 deliberately has no code step: it verifies that Task 3 is sufficient, and says what to do if it is not.

**3. Type consistency.** `auditSegmentFiles() → {files, truncated, newest}` is defined in Task 1 and consumed by `readAudit` in the same task; `nextSegmentName()` and `pruneAuditSegments(count)` are defined and used in Task 2 only. `readAudit`'s answer shape `{ entries, total, matched, clients, offset, limit, error, segments, segmentsTruncated, rotated }` is fixed in Task 1 and consumed unchanged in Task 5. `auditRetentionSegments` keeps one spelling in `readSettings`, `writeSettingsUnlocked`, `server/audit.py:retention_segments()`, the panel and the docs. Python's `lines()` keeps its `list[dict]` return type across Tasks 3-4.

**4. Review Focus.** All five lines have a test: the vanished-segment read in Task 1, the `k` collision and the spaced/refused retention values in Task 2, the cap and the reversed `total` in Task 1, the three-way "deletes nothing / keeps young / keeps live" in Task 2, and — the fifth — `dev/p5.test.mjs:144`'s old `total === 2` assertion is rewritten in Task 1 Step 1 rather than left behind to contradict the new behaviour.

**5. Proportion.** Six tasks for two behaviours is the smallest split where a reviewer can reject one without the other: Host read, Host write, Python mirror, verification, panel, docs. No task carries a step that decides nothing.
