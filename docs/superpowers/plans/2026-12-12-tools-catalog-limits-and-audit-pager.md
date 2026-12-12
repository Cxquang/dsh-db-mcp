# Tools-page Limits and a Real Audit Pager Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the connection deadline and the retry pause onto the Tools page where the rest of the per-tool settings live, and turn the audit log's "Load more" into a page you can walk forwards and backwards.

**Architecture:** Two independent client changes, both in `client.parts/app.js`. The catalog card is already a self-contained render function — only its mount point and its save-notice change, because the Share page's notice banner is drawn only on the Share tab. The audit card already asks the Host for a window by `offset`/`limit` and the Host already answers with both; paging therefore means keeping that `offset` in state and replacing the append-a-slice button with previous/next handlers. `client.js` is generated from `client.parts/`, and the dictionaries are in `client.parts/dict.js`.

**Tech Stack:** Node 22 (ESM, no dependencies), the plugin's own `h()`-based client renderer, `dev/build-client.mjs` to regenerate `client.js`.

**Spec:** `docs/reference.md:1108-1117` (the five numbers are declared once in `server/catalog-limits.json` and the panel renders the bounds it is handed) and `docs/reference.md:28` (the `GET /audit` contract already documents `limit`, `offset`, `matched`). The panel is the only thing that lags behind the spec — `readAudit` in `src/host.js:3530-3633` already pages.

## Not in scope:

- `src/host.js` and anything under `server/`. The Host already accepts `offset`/`limit` and returns them in its answer; nothing here needs a server change.
- The five numbers themselves, their names and their bounds in `server/catalog-limits.json`. `dev/p5.test.mjs:1188-1212` pins them and `dev/infra.test.mjs:128-133` forbids the panel from carrying a copy.
- Free-form page-number entry (a box you type "7" into). Previous/next with a counter is the whole of the request; a jump-to-page box can be added later without changing this design.
- Jumping to the first or last page as separate buttons. `Previous` from page 1 and `Next` from the last page are disabled, which is the same information.

## Global Constraints

- Node 22, ESM, no new dependencies.
- `client.parts/*.js` are sources; `client.js` is generated. After editing any part, run `node dev/build-client.mjs`. `npm test` begins with `node dev/build-client.mjs --check`, which fails on a stale `client.js`.
- `dev/i18n.test.mjs` reads the generated `client.js` and fails on: a key in one dictionary and not the other, a `t('key')` with no key, **a key with no `t('key')` call site**, and any CJK character outside the `zh` block. Every key added here needs both languages and a literal call; every key removed must be deleted from both blocks in the same edit.
- `dev/infra.test.mjs:128-133` requires the exact literal `const CATALOG_RULES = catalogRulesFrom(tools)` to survive in the client source, and forbids the panel from stating a number whose key is one of the five. Do not inline bounds.
- Use the `edit` tool for these files, never PowerShell `Set-Content`/`-replace`: these files contain UTF-8 Chinese and PowerShell rewrites them as mojibake.
- Commit with explicit paths (`git add <files>`), never `git add -A` — this workspace can hold uncommitted work that is not mine.
- Commit messages and any note files are written with the `write` tool and passed with `-F`: PowerShell `>` produces UTF-16LE.

## Review Focus

- **A filter change while on page 5.** Search, outcome and client changes all send `offset: 0`, so the reader lands on page 1 of the new result set. If any of them kept the old offset the card would show an empty page under a menu that promises matches.
- **A `next` that lands past the end.** `matched` is recomputed on every answer, and rotated segments can be deleted between two reads, so a page can disappear under the reader. `next` is disabled when `audit.offset + AUDIT_PAGE >= audit.matched`, and `refreshAudit` snaps back to the last page that still exists instead of landing on an empty one.
- **A save announced where nobody is looking.** `commitCatalogLimit` currently reports through `setShareNotice`/`setShareError`, which are rendered only inside `renderShare`. Moving the card without moving the notice would make every save silent.
- **A page of zero entries.** With the pager drawn unconditionally an empty log shows "page 1 of 1" beneath "no tool call has been recorded yet". The pager is drawn only when `audit.matched > 0`.
- **A late answer from an older page.** The ticket counter (`auditSeq`) must keep deciding which answer survives; `next`/`previous` reuse the same `loadAudit`, so the guarantee carries over untouched — the test at `dev/render.test.mjs:1319-1320` stays.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `client.parts/app.js` | Audit page state and pager handlers; the pager markup; the catalog card's mount point; `commitCatalogLimit`'s notice |
| `client.parts/style.js` | `.dbmcp-audit-pager` (replaces `.dbmcp-audit-more`) |
| `client.parts/dict.js` | Page/pager copy (en + zh), the removed "load more" keys, the rewritten catalog card title and hint |
| `client.js` | Generated by `node dev/build-client.mjs` — do not edit by hand |
| `dev/render.test.mjs` | The paging assertions and the two new mount-point/notice assertions |
| `docs/guide.md`, `docs/guide.zh.md`, `docs/reference.md` | Where the card lives and how paging reads |
| `CHANGELOG.md` | One `### Changed` section under `[Unreleased]` |

Line numbers below are as of `HEAD 7d59557`; anchor on the quoted text, not the number.

---

### Task 1: The audit log gets a real pager

**Files:**
- Modify: `client.parts/app.js:3952-3955` (state), `:4232-4251` (`applyAuditPayload`), `:4307-4337` (`loadAudit`), `:4355-4366` (`auditMore`, `refreshAudit`), `:11498-11513` (card markup)
- Modify: `client.parts/style.js:591-594`
- Modify: `client.parts/dict.js` (en `audit.prevPage`/`nextPage`/`page`/`pageHint` near line 312; zh near line 1196)
- Test: `dev/render.test.mjs:1270-1276`, `:1284`, `:1292`, `:1321`

**Interfaces:**
- Consumes: `AUDIT_PAGE` (`client.parts/app.js:3935`), `auditParams(state, offset, limit)` (`:1887-1895`), `fmt(text, values)` (`:180`), the Host's `GET /audit` answer (`{ entries, total, matched, clients, offset, limit, segments, segmentsTruncated, rotated, error }`).
- Produces: `audit.offset` and `audit.limit` on the audit state; `auditPages: number`, `auditPage: number`, `auditHasPrev: boolean`, `auditHasNext: boolean`, `auditPrev()` and `auditNext()` in the component scope; `loadAudit(patch)` with no second argument; dictionary keys `audit.page`, `audit.pageHint`, `audit.prevPage`, `audit.nextPage`.

- [ ] **Step 1: Write the failing tests**

In `dev/render.test.mjs`, replace the block at `:1270-1276` (the comment and five `check(...)` calls that begin `// The log holds more than a page, so "load more" asks`) with:

```js
// The log holds more than a page, so the card asks the Host for one window at a
// time and walks it: every page replaces the one before, and the counter says
// where the reader is. Loading a slice onto the end of the list made a long log
// a scroll you could not leave and never said which page was on screen.
check('audit paging: a pager is wired to two handlers', /className: 'dbmcp-btn is-small dbmcp-audit-prev'/.test(source) && /onClick: auditPrev/.test(source) && /className: 'dbmcp-btn is-small dbmcp-audit-next'/.test(source) && /onClick: auditNext/.test(source))
check('audit paging: next stops at the last page', /audit\.offset \+ AUDIT_PAGE < audit\.matched/.test(source))
check('audit paging: previous stops at the first', /const auditHasPrev = audit\.offset > 0/.test(source))
check('audit paging: a page is fetched by offset, bounded by AUDIT_PAGE', /const AUDIT_PAGE = 12/.test(source) && /params\.set\('offset', String\(offset\)\)/.test(source) && /params\.set\('limit', String\(limit\)\)/.test(source))
check('audit paging: the request builder omits an empty filter', /if \(state\.query\) params\.set\('query', state\.query\)/.test(source) && /if \(state\.outcome\) params\.set\('outcome', state\.outcome\)/.test(source) && /if \(state\.client\) params\.set\('client', state\.client\)/.test(source))
check('audit paging: the pager says which page is on screen', /fmt\(t\('audit\.page'\), \{ page: auditPage, pages: auditPages \}\)/.test(source))
check('audit paging: the buttons report the busy state', /disabled: auditBusy \|\| !auditHasPrev/.test(source) && /disabled: auditBusy \|\| !auditHasNext/.test(source))
check('audit paging: an empty log draws no pager', /audit\.matched > 0\s*\n\s*\? h\(\s*\n\s*'div',\s*\n\s*\{ className: 'dbmcp-audit-pager' \}/.test(source))
```

Replace `:1284` with:

```js
check('audit search: it reports how much of the log matched', /audit\.matched/.test(source) && /audit\.pageHint/.test(source))
```

Replace the `check('audit refresh: it re-reads the current page, not a fresh small one', ...)` line at `:1292` with:

```js
check('audit refresh: it re-reads the page on screen, snapping to the last one that exists', /const refreshAudit = React\.useCallback/.test(source) && /const lastStart = Math\.max\(0, Math\.floor\(\(Math\.max\(1, audit\.matched\) - 1\) \/ AUDIT_PAGE\) \* AUDIT_PAGE\)/.test(source) && /void loadAudit\(\{ offset: Math\.min\(audit\.offset, lastStart\) \}\)/.test(source))
```

Replace `:1321` with:

```js
check('audit paging: every page replaces the one before', /const page = payload\.entries \|\| \[\]/.test(source) && /entries: page,/.test(source) && !/\[\.\.\.current\.entries, \.\.\.page\]/.test(source))
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `node dev/render.test.mjs`
Expected: FAIL on `audit paging: a pager is wired to two handlers`, `audit paging: next stops at the last page`, `audit paging: previous stops at the first`, `audit paging: the pager says which page is on screen`, `audit paging: the buttons report the busy state`, `audit paging: an empty log draws no pager`, `audit paging: every page replaces the one before` — the source has `dbmcp-audit-more`, `auditMore`, and the append branch.

- [ ] **Step 3: Add `offset`/`limit` to the audit state**

In `client.parts/app.js`, replace the state initialiser at `:3952-3955` with:

```js
      const [audit, setAudit] = React.useState({
        entries: [], total: 0, matched: 0, clients: [], file: null, error: null, rotated: null,
        segments: [], segmentsTruncated: false, offset: 0, limit: AUDIT_PAGE,
      })
```

Extend the comment above it (`:3945-3951`) with one sentence: `offset` is where this page starts in the filtered log and `limit` is how many lines a page holds — the card draws its counter from the two.

- [ ] **Step 4: Make the payload mapper replace instead of append**

Replace `applyAuditPayload` (`:4232-4251`) and the comment above it with:

```js
      /* Every /audit answer — first load, a page step, a filter change, refresh —
         goes through one mapper so a read error and the rotated-file hint survive
         all of them. A page replaces the page before it: the pager moves a window
         over the file rather than growing a list nobody can leave. */
      const applyAuditPayload = React.useCallback((payload) => {
        setAudit(() => {
          const page = payload.entries || []
          return {
            entries: page,
            total: payload.total || 0,
            matched: payload.matched || 0,
            clients: payload.clients || [],
            file: payload.file || null,
            error: payload.error || null,
            rotated: payload.rotated || null,
            segments: payload.segments || [],
            segmentsTruncated: payload.segmentsTruncated === true,
            offset: payload.offset === undefined ? 0 : Math.max(0, Math.floor(Number(payload.offset) || 0)),
            limit: Math.max(1, Math.floor(Number(payload.limit) || AUDIT_PAGE)),
          }
        })
        setAuditLoaded(true)
      }, [])
```

- [ ] **Step 5: Send one page per request**

In `loadAudit` (`:4307-4337`) drop the `append` parameter and fix the limit at one page. The result reads:

```js
      const loadAudit = React.useCallback(async (patch = {}) => {
        /* No "already busy, drop it" guard here. A dropped search request can
           never be re-issued by anything else — the box would sit showing a
           term that was never searched — so the newest request always runs and
           the ticket below decides which answer survives. */
        const next = { ...auditQueryRef.current, ...patch }
        const offset = typeof next.offset === 'number' ? Math.max(0, Math.floor(next.offset)) : 0
        const limit = AUDIT_PAGE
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
          applyAuditPayload(payload)
        } catch (error) {
          if (ticket !== auditSeq.current) return
          /* A transport failure is still a failure: show it instead of an
             empty list that claims there are no calls to audit. */
          setAudit((current) => ({ ...current, error: String((error && error.message) || error) }))
          setAuditLoaded(true)
        } finally {
          /* Only the newest request owns the spinner; an older answer that
             arrives late must not clear it while the newer one is still out. */
          if (ticket === auditSeq.current) setAuditBusy(false)
        }
      }, [applyAuditPayload])
```

- [ ] **Step 6: Replace `auditMore` with the page arithmetic**

Replace `:4355-4366` (`auditMore` and `refreshAudit` with their comments) with:

```js
      /* One screenful per page. The Host filters and pages the whole file, so a
         step moves the window by offset instead of growing the list; the counter
         below tells the reader where the window sits. */
      const auditPages = Math.max(1, Math.ceil(audit.matched / AUDIT_PAGE))
      const auditPage = Math.min(auditPages, Math.floor(audit.offset / AUDIT_PAGE) + 1)
      const auditHasPrev = audit.offset > 0
      const auditHasNext = audit.offset + AUDIT_PAGE < audit.matched

      const auditPrev = React.useCallback(() => {
        void loadAudit({ offset: Math.max(0, audit.offset - AUDIT_PAGE) })
      }, [audit.offset, loadAudit])

      const auditNext = React.useCallback(() => {
        void loadAudit({ offset: audit.offset + AUDIT_PAGE })
      }, [audit.offset, loadAudit])

      /* Re-read the page on screen. Rotated segments are deleted by the retention
         setting between two reads, which shortens the log: snapping to the last
         page that still exists beats landing on an empty one. */
      const refreshAudit = React.useCallback(() => {
        const lastStart = Math.max(0, Math.floor((Math.max(1, audit.matched) - 1) / AUDIT_PAGE) * AUDIT_PAGE)
        void loadAudit({ offset: Math.min(audit.offset, lastStart) })
      }, [audit.matched, audit.offset, loadAudit])
```

- [ ] **Step 7: Draw the pager**

In the audit card, replace `:11498-11510` (the `audit.entries.length < audit.matched ? ... : null,` block and the `audit.showing` paragraph) with:

```js
                  audit.matched > 0
                    ? h(
                        'div',
                        { className: 'dbmcp-audit-pager' },
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'dbmcp-btn is-small dbmcp-audit-prev',
                            disabled: auditBusy || !auditHasPrev,
                            onClick: auditPrev,
                          },
                          t('audit.prevPage'),
                        ),
                        h('span', { className: 'dbmcp-hint dbmcp-audit-page' }, fmt(t('audit.page'), { page: auditPage, pages: auditPages })),
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'dbmcp-btn is-small dbmcp-audit-next',
                            disabled: auditBusy || !auditHasNext,
                            onClick: auditNext,
                          },
                          t('audit.nextPage'),
                        ),
                      )
                    : null,
                  h('p', { className: 'dbmcp-hint' }, fmt(t('audit.pageHint'), { matched: audit.matched, per: AUDIT_PAGE })),
```

- [ ] **Step 8: Give the pager its own rule**

In `client.parts/style.js`, replace `.dbmcp-audit-more { align-self: center; margin: 2px 0 4px; }` (`:591-594`) with:

```css
      .dbmcp-audit-pager {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: center;
        gap: 6px 8px;
        margin: 2px 0 4px;
      }
```

- [ ] **Step 9: Swap the dictionary keys**

In `client.parts/dict.js` delete `'audit.loadMore'`, `'audit.loadingMore'` (en `:312-313`, zh `:1196-1197`) and `'audit.showing'` (en `:333`, zh `:1217`) from both blocks. In their place, in both blocks:

```js
        'audit.prevPage': 'Previous',
        'audit.nextPage': 'Next',
        'audit.page': 'Page {page} of {pages}',
        'audit.pageHint': '{matched} match(es) · {per} per page',
```

```js
        'audit.prevPage': '上一页',
        'audit.nextPage': '下一页',
        'audit.page': '第 {page} / {pages} 页',
        'audit.pageHint': '共 {matched} 条匹配 · 每页 {per} 条',
```

Keep the keys in the same order in both blocks so a reader diffing them sees nothing gratuitous.

- [ ] **Step 10: Rebuild and run the tests**

Run: `node dev/build-client.mjs && node dev/render.test.mjs && node dev/i18n.test.mjs`
Expected: PASS. `i18n.test.mjs` must report no dead keys and equal key sets; if it names `audit.showing` or `audit.loadMore`, a call site or a dictionary line was missed.

- [ ] **Step 11: Commit**

```bash
git add client.parts/app.js client.parts/style.js client.parts/dict.js client.js dev/render.test.mjs
git commit -F <message file: "The audit card pages instead of growing a list">
```

---

### Task 2: The connection deadline and the retry pause move to Tools

**Files:**
- Modify: `client.parts/app.js:11350-11354` (mount points), `:8073-8077` (the card's comment), `:6287-6306` (`commitCatalogLimit`)
- Modify: `client.parts/dict.js` (`catalog.title`, `catalog.hint`, `catalog.saved` in both blocks)
- Test: `dev/render.test.mjs` (new checks, placed after the audit block)

**Interfaces:**
- Consumes: `renderCatalogLimits()` (`client.parts/app.js:8078-8123`), `CATALOG_RULES` (`:4913`), `catalogName`/`catalogUnit`/`catalogHint` (`:4925-4929`), `commitCatalogLimit(rule)` (`:6288`), `setNotice({ message, isError })` (declared `:3851`, rendered `:11608-11615`), `setShareNotice`/`setShareError` (`:4025-4026`, rendered only inside `renderShare` at `:7433`).
- Produces: the catalog card mounted on the `tools` tab; `catalog.saved` announced through `setNotice`.

- [ ] **Step 1: Write the failing tests**

In `dev/render.test.mjs`, after the last audit check of the block (the `audit race` checks around `:1319-1321`), add:

```js
// The connection deadline and the retry pause decide whether a tool answers at
// all, so their card belongs on the Tools page beside the other settings that
// apply to every call — not on Share under a "catalog refresh" heading. The save
// has to be announced where the reader is looking: the Share page's banner is
// only drawn on that tab, so a card moved without its notice would save silently.
check('catalog limits: the card is mounted on the Tools page', /tab !== 'tools' \? null : renderCatalogLimits\(\)/.test(source))
check('catalog limits: it is no longer mounted on Share', !/tab !== 'share' \? null : renderCatalogLimits\(\)/.test(source))
check('catalog limits: a save is announced where the reader can see it', /setNotice\(\{ message: t\('catalog\.saved'\), isError: false \}\)/.test(source) && !/setShareNotice\(t\('catalog\.saved'\)\)/.test(source))
check('catalog limits: the rules still come from the host, bounds included', /const CATALOG_RULES = catalogRulesFrom\(tools\)/.test(source) && /CATALOG_RULES\.map\(\(rule\)/.test(source) && /min: rule\.min/.test(source))
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `node dev/render.test.mjs`
Expected: FAIL on `catalog limits: the card is mounted on the Tools page` (the share mount is still there), `it is no longer mounted on Share`, and `a save is announced where the reader can see it`.

- [ ] **Step 3: Move the mount**

In `client.parts/app.js`, replace `:11350-11354` with:

```js
          tab !== 'tools' ? null : renderTools(),
          tab !== 'tools' ? null : renderResults(),
          tab !== 'tools' ? null : renderCatalogLimits(),
          tab !== 'share' ? null : renderShare(),
          tab !== 'share' ? null : renderDatasourceShare(),
```

- [ ] **Step 4: Announce the save on the notice line**

In `commitCatalogLimit` (`:6288-6306`) replace `setShareNotice(t('catalog.saved'))` with `setNotice({ message: t('catalog.saved'), isError: false })`, and `setShareError(String((error && error.message) || error))` with `setNotice({ message: String((error && error.message) || error), isError: true })`. Change the doc comment above it from "Save one catalog refresh limit" to "Save one catalog or connection limit; the server clamps it to the same range."

- [ ] **Step 5: Say where the card is, and what it now holds**

Replace the comment at `:8073-8077` with one that names both jobs:

```js
      /* The catalog refresh limits, and the two numbers that decide whether any
         tool answers at all: how long a driver waits for a server that accepts
         but never answers, and how long a failed source is left alone before it
         is tried again. A single slow table used to hold the connection until
         the engine's thirty-second statement timeout; a graph with hundreds of
         tables could run for minutes. Tables that exceed either refresh limit
         land in "not checked", which the Share page reports apart from "gone". */
```

- [ ] **Step 6: Rewrite the card's copy**

In `client.parts/dict.js`, in both blocks:

```js
        'catalog.title': 'Catalog and connection limits',
        'catalog.hint': 'How long reading the cached directory may take, and how long a connection waits for a server that accepts but never answers. A table slower than its own limit, or one the run never reached, is reported as "not checked" — unknown, not missing. The connection deadline and the retry pause apply to every tool, not only a refresh.',
        'catalog.saved': 'Limit saved.',
```

```js
        'catalog.title': '目录与连接限制',
        'catalog.hint': '读缓存目录最多花多久，以及连接等待一个「接受却不回应」的服务端多久。单表超过自己的限制、或整轮没轮到，都记为"未检查"——是未知，不是缺失。连接超时与重试间隔作用于所有工具，不只刷新。',
        'catalog.saved': '限制已保存。',
```

Leave the five `catalog.<key>Name`/`Unit`/`Hint` key groups untouched.

- [ ] **Step 7: Rebuild and run the tests**

Run: `node dev/build-client.mjs && node dev/render.test.mjs && node dev/i18n.test.mjs && node dev/infra.test.mjs`
Expected: PASS. `infra.test.mjs` must still find `const CATALOG_RULES = catalogRulesFrom(tools)` and no inlined bounds.

- [ ] **Step 8: Commit**

```bash
git add client.parts/app.js client.parts/dict.js client.js dev/render.test.mjs
git commit -F <message file: "Move the connection limits onto the Tools page">
```

---

### Task 3: Say it in the docs and the changelog

**Files:**
- Modify: `docs/guide.md:110`, `:111`, `:504-506`
- Modify: `docs/guide.zh.md:82`, `:83`, `:234`
- Modify: `docs/reference.md:1108-1112`
- Modify: `CHANGELOG.md` (a new `### Changed` section between `### Added` at `:24` and `### Fixed` at `:48`)

**Interfaces:**
- Consumes: the finished behaviour from Tasks 1 and 2. No source changes.
- Produces: no code.

- [ ] **Step 1: Update the English guide**

In `docs/guide.md:110`, extend the Tools row so it names the card: after "plus a Context optimisation card (row defaults, long-text setting, statement time limit)" add ", and a Catalog and connection limits card (one-table and whole-run refresh budgets, the connection deadline and the retry pause — the last two apply to every tool)". In `:111`, replace "**Load more** paging through every match with a "showing N of M" count" with "**Previous** / **Next** paging through every match with a "page X of Y" counter and the matched total". In `:504-506`, replace "both numbers are editable just below (they are saved to" with "both numbers are editable on the Tools page (they are saved to".

- [ ] **Step 2: Update the Chinese guide**

In `docs/guide.zh.md:82`, extend the row after "下面还有「上下文优化」卡（行数默认值、长文本设置与语句超时）" with "，以及「目录与连接限制」卡（单表与整轮刷新预算、连接超时与重试间隔——后两个作用于所有工具）". In `:83`, replace "**加载更多**按需翻出匹配到的每一条并显示「显示 N / M 条」" with "**上一页** / **下一页**在匹配到的每一条之间逐页翻动，并显示「第 X / Y 页」与匹配总数". In `:234`, replace "这两个数字可以在下方直接改" with "这两个数字可以在「工具」页直接改".

- [ ] **Step 3: Update the reference**

In `docs/reference.md:1108-1112`, replace "both editable on the Share page (they live in" with "both editable on the Tools page, in the card they share with the connection deadline and the retry pause (they live in". Read the sentence back to keep it grammatical.

- [ ] **Step 4: Add the changelog section**

In `CHANGELOG.md`, insert before `### Fixed` (`:48`):

```markdown
### Changed
- **The audit tab pages instead of growing a list.** Every answer used to be appended under the
  one before it, so a long log turned into a scroll you could not leave and the card never said
  where you were. It now asks the Host for one page at a time — the route already took `offset`
  and `limit` — and draws **Previous** / **Next** with a "page X of Y" counter. A page replaces
  the page before it, a refresh re-reads the page on screen (snapping back to the last one that
  still exists if retention shortened the log), and no pager is drawn when nothing matches.
- **The connection deadline and the retry pause moved to the Tools page.** Both apply to every
  tool, not just a directory refresh, but they lived on Share under a "Catalog refresh limits"
  heading. The card is "Catalog and connection limits" now and sits on Tools beside the other
  settings that apply to every call. A save is announced on the panel's own notice line, which
  is drawn on every tab, instead of the Share page's banner — a reader who moved the card but
  not the notice would have watched every save happen in silence.
```

- [ ] **Step 5: Run the documentation checks**

Run: `node dev/docs.check.mjs && node dev/changelog.mjs check`
Expected: PASS on both — balanced fences, agreeing table columns, no garbled characters, and a readable changelog section.

- [ ] **Step 6: Commit**

```bash
git add docs/guide.md docs/guide.zh.md docs/reference.md CHANGELOG.md
git commit -F <message file: "Document the pager and the moved limits card">
```

---

### Task 4: The whole suite, once

**Files:** none modified.

- [ ] **Step 1: Run the full suite**

Run: `npm test`
Expected: `exit=0`, with `build-client.mjs --check` first and `docs.check`/`changelog check` last. A failure naming a stale `client.js` means a `client.parts/` edit was not rebuilt.

- [ ] **Step 2: Remove the scratch scanner**

Run: `Remove-Item dev/tmp-scan.mjs`
Expected: gone. It was a throwaway line-printer used while planning and must not be committed.

- [ ] **Step 3: Check the working tree holds only this work**

Run: `git status --short`
Expected: clean. Anything else is pre-existing work in this workspace — leave it alone, do not `git add -A`.

---

## Self-Review

**1. Spec coverage.** The request has two halves. "This setting belongs on the Tools page" is Task 2 (`:11350-11354`, `commitCatalogLimit`, the two dictionary entries that named the card after refresh alone). "The audit query has no paging" is Task 1: the Host's `offset`/`limit` contract in `docs/reference.md:28` was already honoured by `readAudit` but the panel only ever appended, so the capability is realised in the client. Docs and changelog are Task 3, and the suite is Task 4.

**2. Step scan.** Every step names either the code to write (with the exact condition or signature) or the command whose output means it passed. No step says "handle edge cases"; the five edge cases are named in Review Focus and pinned by a specific assertion: filter changes resetting the offset (Task 1 Step 3 tests, `auditHasPrev`), next landing past the end (`audit.offset + AUDIT_PAGE < audit.matched`), a save nobody sees (Task 2's notice check), an empty log drawing a pager (Task 1's `audit.matched > 0` check), and a late answer from an older page (the untouched ticket check at `dev/render.test.mjs:1319-1320`).

**3. Type consistency.** `loadAudit` loses its second argument in Task 1 Step 5 and every call site touched afterwards matches: `auditPrev`, `auditNext`, `refreshAudit`, the debounce effect, the filter handlers and the client-filter fallback all pass one object. `audit.offset`/`audit.limit` are numbers in the state and in the payload; `applyAuditPayload` coerces both. The helpers are `auditPages`, `auditPage`, `auditHasPrev`, `auditHasNext`, `auditPrev`, `auditNext` — used by exactly those names in Step 7 and in the tests of Step 1. The dictionary names are `audit.page`, `audit.pageHint`, `audit.prevPage`, `audit.nextPage` in Steps 7 and 9 alike.

**4. Review Focus.** Written above, five lines, each with the assertion that pins it. The notice line is the one most likely to be missed in review, because moving a card looks like moving one call.

**5. Proportion.** Two client changes, one test file, four documents. Code blocks carry only the two functions whose bodies changed shape (`applyAuditPayload`, `loadAudit`) and the markup that replaced different markup; everything else is an anchor plus the exact text to keep or swap.
