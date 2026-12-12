# Audit Log: A Failure That Says Why Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every failed tool call leave a line that names *why* it failed — including the one failure that currently leaves no line at all.

**Architecture:** Three small changes on three layers of the same feature. The Host's `execute` closure gains one `auditEntry` call on the path where a conversation limit refuses the call (today that path returns before anything is written). Both audit writers (`auditRecord` in `src/tools.js`, `entry` in `server/audit.py`) lift `code` from a *raised* error, not only from a failure returned as data. The panel then shows that code beside the ok/failed pill, so `not_running` is distinguishable from `db_error` without querying the file.

**Tech Stack:** Node 22 (ESM, no dependencies), Python 3 (stdlib only), the plugin's own `h()`-based client renderer.

**Spec:** `docs/reference.md:1249-1291` — the documented audit-log contract. It already promises that `ok` is false both when a call raised and when it refused, and that "both writers lift `code` and `error` out of that payload, so a line says why a statement did not run and not merely that it did." The two raised-error paths break that promise, and a refused call leaves nothing to read at all. This plan makes the code match the documented promise rather than changing the promise.

## Why these three, and not more

| What a reader sees today | Why it is wrong |
| --- | --- |
| A call refused by a conversation limit leaves **no line** | The one failure a user is most likely to ask about afterwards ("why did it say I may only use shard-a?") is the one with no trace. |
| `{"ok":false,"error":"McpError: the database MCP server is not running"}` with no `code` | `McpError` carries `code: "not_running"` (`src/mcp.js:63-67`); the writer drops it, so every raised failure looks alike in the tab. |
| Same shape from the Python writer for a raised `DbError`/`StoreError`/`WriteBlocked` | All three carry `.code`; `server/audit.py:228-230` drops it. The two writers must agree on the shape of one call. |
| The panel shows ok/failed but never the code | The code is searchable but invisible, so you must already know the word to filter for it. |

Not in scope: retention, paging, the rotated file. Those are a separate plan
(`docs/superpowers/plans/2026-12-11-audit-history-retention.md`).

## Global Constraints

- Node 22, ESM, **no new dependencies**; Python stdlib only.
- `client.js` is generated. Edit `client.parts/*.js`, then run `node dev/build-client.mjs`. `npm test` starts with `--check` and fails on a stale `client.js`.
- The two writers must produce the same shape for the same call. `src/tools.js` `auditRecord` is the reference; `server/audit.py` `entry` follows it field for field.
- Auditing never breaks a call: the write is `void`-ed inside a `try`/`catch` (`src/tools.js:876-880`), and the Python `finally` (`server/main.py:483-484`) calls `audit.record` last.
- An audit line never carries row data or passwords. `sql` is recorded as it was called —
  literals included, since 2026-12-12 — and truncated to 2000 characters by both writers.
- Chinese copy lives in the `zh` dictionary only (`dev/i18n.test.mjs` enforces it and fails on an unused key). The code token is a machine word and is **not** translated, so no dictionary key is added.
- Write these files with the `edit` tool. PowerShell's `Set-Content`/`-replace` turns UTF-8 Chinese into mojibake, and `dev/docs.check.mjs` treats the damage markers as a failure.
- Commit with explicit paths, never `git add -A`: this workspace can carry changes that are not mine.

## Review Focus

The five inputs and conditions this change can get wrong, most likely first. Each is pinned by a test in the task named.

1. **A fan-out refused because one name is out of scope** — the line must name the sources that were asked for and be one line, not zero and not two. (Task 1)
2. **A raised error whose `code` is not a string** (a number, `null`, `undefined`) — no `code` key at all, rather than `"undefined"` written into the file. (Task 2)
3. **A raised error's message** — kept verbatim in `error`, not replaced by or merged with the code. (Task 2)
4. **A call that succeeded** — must not gain a `code` key from anywhere. (Task 2)
5. **A line with no code** — the panel must render nothing rather than an empty span or a literal `undefined`. (Task 3)

---

## File Structure

| File | Responsibility |
| --- | --- |
| `src/tools.js` | Builds an audit line from a call (`auditRecord`, pure) and owns the decision to write one. Gains the refusal call site and the `code` lift. |
| `server/audit.py` | The Python writer, used by the HTTP child and by a client-spawned stdio child. Gains the same `code` lift. |
| `client.parts/app.js` | Renders the audit tab. Gains one span. |
| `dev/audit-entries.test.mjs` | The pure builder checks plus the three real entry points. Gains the refusal case (section 4) and the raised-code case (section 0). |
| `dev/audit.test.py` | The Python writer's own suite. Gains the coded-exception case. |
| `dev/render.test.mjs` | Pins client source shapes. Gains one check. |
| `docs/reference.md`, `docs/safety.md`, `CHANGELOG.md` | The documented contract, the safety table, the release note. |

---

### Task 1: A refused call leaves a line

**Files:**
- Modify: `src/tools.js:1139-1143` (the head of the `execute` closure inside `registerTools`; `:1144` `const result = await invoke(...)` stays)
- Test: `dev/audit-entries.test.mjs:218-247` (section 4, "the Host's own writer")

**Interfaces:**
- Consumes: `auditEntry(name, args, startedAt, outcome, error, client)` — the `createBridge` closure at `src/tools.js:870-881`, which calls `auditRecord` and swallows a throwing `audit` dependency. `applyScope(allowed, toolName, call)` returns `{args}` or `{error}`; `{error}` is the tool result, i.e. `{ok:false, error:{code:'user_error', message}}`.
- Produces: nothing new. The refusal line's shape comes from the existing `auditRecord`: `ok:false`, `code:'user_error'`, `error` = the refusal sentence, `client:'dsh-agent'`.

- [ ] **Step 1: Write the failing test**

Extend section 4 of `dev/audit-entries.test.mjs`. The section already builds a bridge with `audit: (entry) => collected.push(entry)`; it discards the registered specs and has no `scope` dependency. Change those two spots and append the refusal case.

Replace `:222-231` (the `collected`, `service` and `createBridge` block) with:

```js
    const collected = [];
    const specs = new Map();
    const service = {
      register: (spec) => {
        specs.set(spec.name, spec);
        return () => {};
      },
    };
    const bridge = createBridge({
      ctx: { effect: (fn) => fn(), get: () => service, tools: service },
      config: { pythonPath: python },
      packageDir,
      runtimeDir: dir,
      settings: async () => ({ allowWrite: false, disabledTools: [], limits: {} }),
      /* One conversation limited to `shard-a`. `bridge.call` below never reads
         this; only the published tool's `execute` does, which is the path the
         limit is enforced on. */
      scope: async () => ({ sessions: { 'session-a': { ids: ['shard-a'] } } }),
      audit: (entry) => collected.push(entry),
    });
```

Append after the last check of the section (`:243`, `'Host writer: the caller is named'`) and before the `} finally {` on `:245`:

```js
      // The limit is enforced before the call leaves, so the server never sees
      // it — and the refusal is still the answer the model got. A tab that shows
      // nothing for it cannot tell "never asked" from "asked and told no".
      const refusalSpec = specs.get('mcp__db__execute_sql');
      const refused = await refusalSpec.execute(
        { datasource: 'ghost', sql: 'select 1' },
        { agent: { id: 'session-a' } },
      );
      check(
        'scope refusal: the call is refused with user_error',
        refused?.ok === false && refused?.error?.code === 'user_error',
        JSON.stringify(refused).slice(0, 120),
      );
      check('scope refusal: exactly one more line', collected.length === 2, `lines=${collected.length}`);
      check('scope refusal: the line is a failure', collected[1]?.ok === false, JSON.stringify(collected[1]));
      check('scope refusal: the line carries the code', collected[1]?.code === 'user_error', JSON.stringify(collected[1]));
      check('scope refusal: the line keeps the sentence', typeof collected[1]?.error === 'string' && collected[1].error.length > 0, JSON.stringify(collected[1]));
      check('scope refusal: the line names the caller', collected[1]?.client === 'dsh-agent', String(collected[1]?.client));
      check('scope refusal: the statement shape is kept', collected[1]?.sql === 'select 1', String(collected[1]?.sql));

      // A fan-out that names one allowed source and one it may not use: still a
      // refusal, still one line, and the line names both sources asked for — the
      // same `sources` an accepted fan-out would carry.
      const fanSpec = specs.get('mcp__db__execute_sql_many');
      await fanSpec.execute(
        { sql: 'select 1', datasources: ['shard-a', 'ghost'] },
        { agent: { id: 'session-a' } },
      );
      check('scope refusal: a mixed fan-out writes one line', collected.length === 3, `lines=${collected.length}`);
      check(
        'scope refusal: the fan-out line names the sources asked for',
        Array.isArray(collected[2]?.sources) && collected[2].sources.join(',') === 'shard-a,ghost',
        JSON.stringify(collected[2]?.sources),
      );
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npm run test:audit-entries`
Expected: FAIL on `scope refusal: exactly one more line` (`lines=1`) and on the two fan-out checks; the refusal itself already reports `user_error`, because `applyScope` is not what is broken. If the suite skips, `dev/python.mjs` printed the reason and there is no interpreter to drive — install one before going on, since this task's path needs a running server.

- [ ] **Step 3: Write the line before returning the refusal**

In `src/tools.js`, replace `:1139-1144` with:

```js
        execute: async (args, exec) => {
          const startedAt = Date.now();
          const call = args && typeof args === 'object' ? args : {};
          const allowed = await allowedSources(exec);
          const scoped = applyScope(allowed, tool.name, call);
          if (scoped.error) {
            /* Wrapped in `{ parsed }` because that is the shape `auditRecord`
               reads a payload out of — the same shape `invoke` hands it after a
               call. `auditOk` then sees `parsed.ok === false`, and the code and
               the sentence are lifted from `parsed.error` exactly as they are
               for a refusal that came back over the wire. No `client`: this path
               is always the agent. */
            auditEntry(tool.name, call, startedAt, { parsed: scoped.error }, null);
            return scoped.error;
          }
```

The rest of the closure (`withoutManualPress`, the `list_datasources` filter) is unchanged. `startedAt` is computed before the two awaits, so the line's `ms` covers the limit lookup and the scope decision — the time this path actually spends.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `npm run test:audit-entries`
Expected: PASS, including all seven `scope refusal:` checks.

- [ ] **Step 5: Commit**

```sh
git add src/tools.js dev/audit-entries.test.mjs
git commit -m "fix(audit): record a call the conversation limit refused"
```

---

### Task 2: A raised error keeps its code

**Files:**
- Modify: `src/tools.js:693` (the `if (error)` branch of `auditRecord`)
- Modify: `server/audit.py:228-230` (the `if error is not None:` branch of `entry`)
- Test: `dev/audit-entries.test.mjs:114-124` (section 0, the pure builder) and `dev/audit.test.py:248-254`

**Interfaces:**
- Consumes: `auditRecord(name, args, startedAt, outcome, error, client)` → the line object; `entry(name, args, started, outcome, error, now=None, client=None)` → the line dict. `error.code` is a string on `McpError` (`src/mcp.js:63-67`), `DbError` (`server/engines.py:231-245`), `StoreError` (`server/store.py:30-36`) and on `WriteBlocked` as a class attribute (`server/writes.py:34-49`).
- Produces: a line whose `code` is present when the raised error carried one, and absent otherwise. Key set otherwise unchanged — later tasks and the panel read `entry.code`.

- [ ] **Step 1: Write the failing tests**

In `dev/audit-entries.test.mjs`, append after `:124` (`'audit line: a single-source read still counts rows'`) and before the `if (!python) return` on `:129`:

```js
  // A raised error is the one case that used to lose its reason: the message
  // was kept, the `code` beside it was not, so `not_running` and `mcp_error`
  // both arrived as "McpError: ..." and nothing else.
  const coded = Object.assign(new Error('the database MCP server is not running'), { code: 'not_running' });
  const raised = auditRecord('execute_sql', { datasource: 'shard-a', sql: 'select 1' }, Date.now() - 2, null, coded, 'dsh-agent');
  check('audit line: a raised error keeps its code', raised.ok === false && raised.code === 'not_running', JSON.stringify(raised));
  check('audit line: a raised error keeps its sentence', raised.error === 'the database MCP server is not running', String(raised.error));

  // Not a string is not a code. An object or a number there is a malformed
  // error, and writing it would put `[object Object]` in the file.
  const weird = Object.assign(new Error('boom'), { code: 42 });
  check('audit line: a non-string code is not written', !('code' in auditRecord('execute_sql', { sql: 'select 1' }, Date.now(), null, weird, 'dsh-agent')));
  check('audit line: an error without a code adds no code key', !('code' in auditRecord('execute_sql', { sql: 'select 1' }, Date.now(), null, new Error('boom'), 'dsh-agent')));

  // A success has no reason to explain, so it must not gain a code either.
  check('audit line: a successful call carries no code', !('code' in auditRecord('list_tables', { datasource: 'shard-a' }, Date.now(), { parsed: { ok: true } }, null, 'dsh-agent')));
```

In `dev/audit.test.py`, append after `:254` (the end of `test_an_exception_is_promoted_to_the_error_field`):

```python
    def test_an_exception_that_carries_a_code_keeps_it(self):
        # `DbError`, `StoreError` and `WriteBlocked` all carry `code`; the Host
        # lifts the same field out of a `McpError`, so the two writers agree on
        # what one call looks like.
        class Coded(Exception):
            code = "not_running"

        try:
            raise Coded("the database MCP server is not running")
        except Coded as error:
            line = audit.entry("execute_sql", {"datasource": "pg"}, 0.0, None, error, now=0)
        self.assertFalse(line["ok"])
        self.assertEqual(line["code"], "not_running")
        self.assertEqual(line["error"], "Coded: the database MCP server is not running")

    def test_an_exception_without_a_usable_code_adds_no_code_key(self):
        class Odd(Exception):
            code = 7

        try:
            raise Odd("boom")
        except Odd as error:
            line = audit.entry("execute_sql", {"datasource": "pg"}, 0.0, None, error, now=0)
        self.assertNotIn("code", line)
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npm run test:audit-entries`
Expected: FAIL on `audit line: a raised error keeps its code` (`code` is `undefined`).

Run: `npm run test:engines`
Expected: FAIL on `test_an_exception_that_carries_a_code_keeps_it` with `KeyError: 'code'`.

- [ ] **Step 3: Lift the code in both writers**

In `src/tools.js`, replace `:693` — `if (error) entry.error = String((error && error.message) || error);` — with:

```js
  if (error) {
    entry.error = String((error && error.message) || error);
    /* A raised error names its own reason when it carries one — `McpError` does
       (`not_running`, `timeout`, `mcp_error`). Without it every raised failure
       reads the same in the tab. Only a real string: a number or an object is a
       claim the code does not make. */
    if (typeof error.code === 'string' && error.code) entry.code = error.code;
  }
```

`error` is non-null in that branch, so the `error &&` guard is not needed there. Keep the surrounding structure: this branch still stands *before* the `else` that reads `parsed`, so a payload failure and a raised error never both write `code`.

In `server/audit.py`, replace `:228-230` with:

```python
    if error is not None:
        record["error"] = f"{type(error).__name__}: {error}"
        # The Host lifts the same field out of a `McpError`. `DbError`,
        # `StoreError` and `WriteBlocked` all carry `code`, so a raised failure
        # names its reason instead of arriving as an anonymous traceback line.
        code = getattr(error, "code", None)
        if isinstance(code, str) and code.strip():
            record["code"] = code.strip()
        return record
```

- [ ] **Step 4: Run the tests and watch them pass**

Run: `npm run test:audit-entries && npm run test:engines`
Expected: PASS, including both new Python cases and the four new builder checks.

- [ ] **Step 5: Commit**

```sh
git add src/tools.js server/audit.py dev/audit-entries.test.mjs dev/audit.test.py
git commit -m "fix(audit): keep the code a raised error carries"
```

---

### Task 3: The panel shows the code

**Files:**
- Modify: `client.parts/app.js:11391-11398` (after the ok/failed span, before the rows span)
- Test: `dev/render.test.mjs:1334` (append after it)
- Regenerate: `client.js`

**Interfaces:**
- Consumes: `entry.code` from the `/audit` answer — present only when the line has one (Task 2).
- Produces: nothing later tasks read. No dictionary key, no CSS rule: `.dbmcp-hint` (`client.parts/style.js:2755-2759`) already is the 12 px secondary-colour line this belongs on.

- [ ] **Step 1: Write the failing test**

In `dev/render.test.mjs`, append after `:1334` (the `audit slow:` check):

```js
// A failure's code is the one fact that tells "the server was not running"
// apart from "your statement was wrong". It is already searchable; showing it
// turns the tab into something you read instead of something you query. A line
// without a code must render nothing — not an empty span, not `undefined`.
check('audit code: a coded failure names its code beside the outcome', /entry\.code \? h\('span', \{ className: 'dbmcp-hint dbmcp-audit-code' \}, entry\.code\) : null/.test(source))
```

- [ ] **Step 2: Run the test and watch it fail**

Run: `node dev/render.test.mjs`
Expected: FAIL on `audit code: a coded failure names its code beside the outcome`.

- [ ] **Step 3: Render the code**

In `client.parts/app.js`, insert one child between the ok/failed span and the rows span — i.e. after the block that ends on `:11395`:

```js
                            entry.code ? h('span', { className: 'dbmcp-hint dbmcp-audit-code' }, entry.code) : null,
```

The code is a machine token (`not_running`, `db_error`, `user_error`), so it stays untranslated and crosses no dictionary.

- [ ] **Step 4: Rebuild and run the tests**

Run: `node dev/build-client.mjs && node dev/render.test.mjs && node dev/i18n.test.mjs`
Expected: PASS. `i18n` is included because it fails on a dictionary key that is defined but never used — proof that no key was needed here.

- [ ] **Step 5: Commit**

```sh
git add client.parts/app.js client.js dev/render.test.mjs
git commit -m "feat(audit): show the failure code on the row"
```

---

### Task 4: Say it in the docs and the changelog

**Files:**
- Modify: `docs/reference.md:1273-1277` (the `ok` is `false` paragraph)
- Modify: `docs/safety.md:209-216` (the bullet list under "Limiting one conversation")
- Modify: `CHANGELOG.md:37` (the `### Fixed` list under `[Unreleased]`)

**Interfaces:**
- Consumes: the behaviour from Tasks 1-3.
- Produces: nothing executable. `dev/docs.check.mjs` must stay green.

- [ ] **Step 1: Extend the reference paragraph**

In `docs/reference.md`, replace the paragraph at `:1273-1277` with:

```markdown
`ok` is `false` when the call raised *and* when it returned `{"ok": false, "error": {...}}`
as data — a refused write comes back the second way, with the MCP envelope's own `isError`
still `false`, so a reader that only looked at the envelope would file a refusal as a
success. Both writers lift `code` and `error` out of that payload, and from a raised error
too when it carries a `code` (`not_running`, `timeout`, `mcp_error`), so a line says why a
call did not run and not merely that it did. A call refused by a conversation limit is
recorded the same way: `code` is `user_error` and `error` is the sentence the model read,
which is the only trace that the refusal happened at all.
```

- [ ] **Step 2: Extend the safety bullet list**

In `docs/safety.md`, replace the third bullet at `:212` — `- a call that names another source is refused with `user_error`;` — with:

```markdown
- a call that names another source is refused with `user_error`, and the refusal
  leaves an audit line like any other failure — `code: "user_error"`;
```

- [ ] **Step 3: Add the changelog bullets**

In `CHANGELOG.md`, append to the `### Fixed` list under `[Unreleased]` (after `:41`):

```markdown
- **A failure now says why it failed.** A raised error carried a `code` — `not_running`,
  `timeout`, `mcp_error` — that both audit writers dropped, so every raised failure read as
  one anonymous exception in the tab and in `logs/audit.jsonl`. Both writers lift it now,
  and the panel shows it beside the ok/failed pill, so the server being down is
  distinguishable from a statement being wrong without searching the file. A call refused
  by a conversation limit also leaves a line at all now: it was returning before anything
  was written, which left the one refusal a user asks about afterwards untraceable.
```

- [ ] **Step 4: Run the documentation checks**

Run: `npm run test:docs && npm run test:changelog`
Expected: PASS — balanced fences, agreeing table columns, no dead relative link, no wrong-code-page damage, and a changelog whose Unreleased section parses.

- [ ] **Step 5: Commit**

```sh
git add docs/reference.md docs/safety.md CHANGELOG.md
git commit -m "docs(audit): say that a failure names its reason"
```

---

### Task 5: The whole suite, once

**Files:**
- Test: everything (`package.json` `test` script)

- [ ] **Step 1: Run the full suite**

Run: `npm test`
Expected: PASS on every suite, ending with the changelog check. A stale `client.js` would fail on the first line (`build-client.mjs --check`), which is why Task 3 rebuilt it in its own step.

- [ ] **Step 2: Check the working tree holds only this work**

Run: `git status --short`
Expected: no tracked file modified. The untracked `dev/_bench-*.cjs` files and the two earlier plan documents are not part of this change and are not committed by it.

---

## Self-Review

**1. Spec coverage.** The reference paragraph (`docs/reference.md:1273-1277`) makes two promises: `ok` is false for a raised call as well as a refused one, and both writers lift `code` and `error` so a line says why. Task 2 makes the `code` half true for raised errors in both writers; Task 1 closes the one gap where no line was written at all; Task 4 restates the paragraph so it describes what the code now does. Nothing in the paragraph is left unimplemented, and no promise was added to it that a task does not back.

**2. Step scan.** Every step carries one checkable result: a test with its assertions, a command with the expected failure, the exact replacement lines, the command with the expected pass, and the commit. The two places where an implementer must look at more than the step — section 4 of `dev/audit-entries.test.mjs` and the block structure around `client.parts/app.js:11391` — name the surrounding lines so the edit lands in the right place without reading the file first. No step says "handle edge cases" or "add validation".

**3. Type consistency.** One field, `code`, added at three points and read at two. The Host writes it as `entry.code` (a string); Python writes `record["code"]` (a string after `strip()`); the panel reads `entry.code` and renders it as text. The refusal reuses `auditRecord`'s existing payload path rather than a second builder, so `code` and `error` arrive from the same place they already do for a data-shaped failure. `auditEntry` is called with five arguments (no `client`), which leaves `auditRecord`'s default of `'dsh-agent'` in place — asserted in Task 1.

**4. Review Focus.** All five lines have a test: the mixed fan-out and the single refusal in Task 1; the non-string code, the verbatim sentence, and the code-free success in Task 2; the absent-span guard in Task 3's pin. There is no sixth line: a `settings.auditLog: false` write is already covered by `dev/p5.test.mjs`, and the refusal path reaches the same `appendAudit` guard as any other call, so a second test would restate it.

**5. Proportion.** Four tasks, roughly 60 lines of implementation across four files, against a two-sentence request. No code block in this plan is a transcript of a function; the two implementation steps that show more than a signature — the `execute` closure head and the `if (error)` branch — are shown because the placement inside an existing block is the decision, not the body.
