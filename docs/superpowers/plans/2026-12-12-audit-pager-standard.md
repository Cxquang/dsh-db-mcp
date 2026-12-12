# A Standard Audit Pager Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the audit card's two-button "Previous / page X of Y / Next" strip with the pager everyone already knows: numbered pages with first and last pinned, a window of current-page ±1, ellipses that jump five pages, a rows-per-page selector, and a go-to-page box.

**Architecture:** One client change. `client.parts/app.js` gains a pure `auditPageItems(page, pages)` that turns a page number into the list of buttons to draw, and the pager markup that maps it. The page size stops being the module constant `AUDIT_PAGE` and becomes state beside the filters, so the Host's own `limit` (which it already accepts up to 200 and already returns) decides how many rows a page holds. The derived values switch from the constant to `audit.limit`, which the answer already carries. Nothing on the Host or the Python side changes: `GET /audit` has taken `limit` and `offset` and answered with `matched` since the retention work, and `src/host.js:3530-3633` needs no edit.

**Tech Stack:** Node 22 (ESM, no dependencies), the plugin's own `h()`-based client renderer, `dev/build-client.mjs` to regenerate `client.js`.

**Spec:** `docs/audit-pagination.drawio` — the comparison drawing (① what ships today, A for ≤7 pages, B for more, and the four rules), of which the reader chose **B** in this session. Its predecessor is `docs/superpowers/plans/2026-12-12-tools-catalog-limits-and-audit-pager.md`, which introduced Previous/Next and deliberately left free-form page entry out of scope ("can be added later without changing this design"); this plan is that later.

## Global Constraints

- Node 22, ESM, **no new dependencies**. Python untouched.
- `client.parts/*.js` are sources; `client.js` is generated. After editing any part, run `node dev/build-client.mjs`. `npm test` starts with `node dev/build-client.mjs --check` and fails on a stale `client.js`.
- `dev/i18n.test.mjs` reads the generated `client.js` and fails on: a key in one dictionary and not the other, a `t('key')` with no key, **a key with no `t('key')` call site**, and any CJK character outside the `zh` block. Every key added here needs both languages and a literal call; every key removed must be deleted from both blocks in the same edit (`audit.page` and `audit.pageHint` are removed here).
- `dev/infra.test.mjs:128-133` requires the exact literal `const CATALOG_RULES = catalogRulesFrom(tools)` to survive and forbids the panel from stating any of the five catalog bounds. Nothing in this plan touches that card.
- The Host caps `limit` at 200 (`src/host.js` `const limit = Math.max(1, Math.min(200, ...))`). The selector's largest option is 100; nothing in the client may ask for more than 200.
- Use the `edit` tool for these files, never PowerShell `Set-Content`/`-replace`: they contain UTF-8 Chinese and PowerShell rewrites it as mojibake.
- Commit with explicit paths (`git add <files>`), never `git add -A` — this workspace can hold uncommitted work that is not mine. Commit messages are written with the `write` tool and passed with `-F`.
- No persistence for the page size. It lives in the mounted panel's state and starts at 12 on every open; a remembered preference is not part of this request.

## Review Focus

The five inputs and conditions this change can get wrong, most likely first. Each is pinned by a test in the task named.

1. **A filter or search submitted while on page 5** — the reader must land on page 1 of the new result set, not on a stale offset that now points at nothing. Search, outcome, client and page size all send `offset: 0`. (Task 2)
2. **A page size raised from 12 to 100 while on page 40** — `(40-1)×100 = 3900` is past the end of any log this plugin has, so keeping the offset would draw page 1 of an empty result under a counter that promises thousands of matches. Changing the size forces page 1. (Task 3)
3. **A log of seven pages or fewer** — every page is drawn and no ellipsis appears; an ellipsis over a single missing number costs a click to learn nothing. At eight pages the first gap appears. (Task 1)
4. **The go-to-page box receiving `0`, `-3`, `abc`, `9999` or nothing at all** — the target is clamped to `1..pages`, never `NaN`, and an empty box leaves the page where it is. (Task 3)
5. **Retention deleting rotated segments while the reader sits on the last page** — `matched` shrinks, `pages` shrinks, `next` must be disabled and `refreshAudit` must snap to the last page that still exists rather than landing on an empty one. (Task 2)

---

## File Structure

| File | Responsibility |
| --- | --- |
| `client.parts/app.js` | The pure page-list builder, the page-size state, the derived page numbers, the pager markup |
| `client.parts/dict.js` | Five keys added, two removed, both languages |
| `client.parts/style.js` | `.dbmcp-audit-pages`, `.dbmcp-audit-page-btn` (and its `is-current` / `is-gap` variants), `.dbmcp-audit-pagesize`, `.dbmcp-audit-jump` |
| `dev/render.test.mjs` | Unit tests for the builder; rewritten pins for the old two-button strip |
| `docs/guide.md`, `docs/guide.zh.md` | The Audit row |
| `CHANGELOG.md` | The `## [Unreleased]` entry |

The generated `client.js` is rebuilt, never hand-edited. `docs/audit-pagination.drawio` is committed as the design artifact behind this plan.

---

### Task 1: The page list, as a pure function

**Files:**
- Modify: `client.parts/app.js:1887` (beside `auditParams`, the other pure request helper), and the `__test` export block at `client.parts/app.js:11713-11714`
- Test: `dev/render.test.mjs:2436-2442` (beside the `auditParams` unit tests)

**Interfaces:**
- Consumes: nothing.
- Produces: `auditPageItems(page: number, pages: number) -> Array<{ kind: 'page', page: number } | { kind: 'gap', direction: -1 | 1 }>`, exported on `__test` as `auditPageItems`. Task 3 maps the returned list to buttons; `direction` is which way an ellipsis jumps, so the markup does not have to re-derive it from position.

- [ ] **Step 1: Write the failing test**

Append to `dev/render.test.mjs` directly after the `auditParams` block at `:2436-2442`:

```js
// The pager numbers its pages the way every list with more than a handful does:
// first and last always drawn, one page either side of the one you are on, and
// an ellipsis for anything further. A gap of exactly one page is drawn as that
// page instead — an ellipsis whose only job is to hide one number costs a click
// to learn nothing.
const { auditPageItems } = mod.__test
const itemShape = (items) => items.map((item) => (item.kind === 'page' ? String(item.page) : item.direction === -1 ? '…<' : '…>')).join(' ')
check('audit pager list: a single page is one button', itemShape(auditPageItems(1, 1)) === '1', itemShape(auditPageItems(1, 1)))
check('audit pager list: seven pages all fit, so none is folded', itemShape(auditPageItems(4, 7)) === '1 2 3 4 5 6 7', itemShape(auditPageItems(4, 7)))
check('audit pager list: eight pages fold the far end away', itemShape(auditPageItems(1, 8)) === '1 2 …> 8', itemShape(auditPageItems(1, 8)))
check('audit pager list: the middle keeps one page either side', itemShape(auditPageItems(6, 68)) === '1 …< 5 6 7 …> 68', itemShape(auditPageItems(6, 68)))
check('audit pager list: the first page draws its own neighbours', itemShape(auditPageItems(1, 68)) === '1 2 …> 68', itemShape(auditPageItems(1, 68)))
check('audit pager list: the last page draws its own neighbours', itemShape(auditPageItems(68, 68)) === '1 …< 67 68', itemShape(auditPageItems(68, 68)))
check('audit pager list: a one-page gap is shown, not folded', itemShape(auditPageItems(4, 20)) === '1 2 3 4 5 …> 20', itemShape(auditPageItems(4, 20)))
check('audit pager list: every drawable item is unique', auditPageItems(6, 68).filter((i) => i.kind === 'page').length === new Set(auditPageItems(6, 68).filter((i) => i.kind === 'page').map((i) => i.page)).size)
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node dev/render.test.mjs`
Expected: FAIL — `Cannot read properties of undefined (reading 'call')` or `auditPageItems is not a function`, because `mod.__test` has no such member yet.

- [ ] **Step 3: Implement `auditPageItems(page: number, pages: number)` in `client.parts/app.js`**

Place it immediately after `auditParams` (which ends at `:1895`), inside the same module scope, with a comment in the file's existing voice:

```js
/* The numbered strip a reader expects on any list longer than a handful of
   pages: the first and last page always, one page either side of the one on
   screen, and an ellipsis for the rest. A single missing page is drawn as that
   page, because an ellipsis that hides exactly one number turns one click into
   two and teaches nothing. `direction` rides on the gap so the markup can jump
   without re-deriving which side of the window it sits on. */
function auditPageItems(page, pages) {
  const shown = []
  const push = (n) => shown.push({ kind: 'page', page: n })
  if (pages <= 1) {
    push(1)
    return shown
  }
  // Seven or fewer pages need no folding: the whole range fits in one row.
  if (pages <= 7) {
    for (let n = 1; n <= pages; n += 1) push(n)
    return shown
  }
  const start = Math.max(2, page - 1)
  const end = Math.min(pages - 1, page + 1)
  push(1)
  if (start > 3) shown.push({ kind: 'gap', direction: -1 })
  else for (let n = 2; n < start; n += 1) push(n)
  for (let n = start; n <= end; n += 1) push(n)
  if (end < pages - 2) shown.push({ kind: 'gap', direction: 1 })
  else for (let n = end + 1; n < pages; n += 1) push(n)
  push(pages)
  return shown
}
```

Add `auditPageItems` to the `__test` block next to `auditParams` at `:11714`, as its own line.

- [ ] **Step 4: Run test to verify it passes**

Run: `node dev/build-client.mjs && node dev/render.test.mjs`
Expected: PASS, with the eight `audit pager list:` checks green.

- [ ] **Step 5: Commit**

```bash
git add client.parts/app.js client.js dev/render.test.mjs
git commit -m "feat(audit): a page list worth numbering"
```

---

### Task 2: The page size stops being a constant

**Files:**
- Modify: `client.parts/app.js:3935` (`const AUDIT_PAGE = 12`), `:3944` (`auditQuery` state), `:3954-3957` (`audit` state), `:4238-4256` (`applyAuditPayload`), `:4309-4310` (`auditQueryRef`), `:4312-4342` (`loadAudit`), `:4360-4382` (derived values and handlers)
- Test: `dev/render.test.mjs:1274-1281` and `:1297`

**Interfaces:**
- Consumes: `auditPageItems` is not needed here.
- Produces: `auditPerPage`, `auditPages`, `auditPage`, `auditHasPrev`, `auditHasNext` (all derived, all reading `audit.limit`), `auditGo(page: number)`, `auditPrev()`, `auditNext()`, `auditJumpGap(direction: number)`, and `refreshAudit()` — Task 3 only wires these to markup. `auditQuery` and `auditQueryRef.current` both gain a `limit: number` field.

- [ ] **Step 1: Rewrite the failing pins in `dev/render.test.mjs`**

Replace the block at `:1270-1281` with:

```js
// The log holds more than a page, so the card asks the Host for one window at a
// time and walks it: every page replaces the one before, and the numbered strip
// says where the reader is. The page size is state, not a module constant, so
// the reader can put more rows on a page — the offset then follows the size
// rather than the other way round.
check('audit paging: the page size is state, defaulting to 12', /const AUDIT_PAGE_DEFAULT = 12/.test(source) && /const AUDIT_PAGE_SIZES = \[12, 25, 50, 100\]/.test(source) && /limit: AUDIT_PAGE_DEFAULT/.test(source))
check('audit paging: the Host decides the size actually used', /const auditPerPage = Math\.max\(1, Math\.min\(200, Math\.floor\(Number\(audit\.limit\) \|\| AUDIT_PAGE_DEFAULT\)\)\)/.test(source))
check('audit paging: the page count follows the size on screen', /const auditPages = Math\.max\(1, Math\.ceil\(audit\.matched \/ auditPerPage\)\)/.test(source) && /const auditPage = Math\.min\(auditPages, Math\.floor\(audit\.offset \/ auditPerPage\) \+ 1\)/.test(source))
check('audit paging: next stops at the last page', /const auditHasNext = auditPage < auditPages/.test(source))
check('audit paging: previous stops at the first', /const auditHasPrev = auditPage > 1/.test(source))
check('audit paging: every jump goes through one clamped helper', /const auditGo = React\.useCallback\(\(page\) => \{/.test(source) && /Math\.max\(1, Math\.min\(auditPages, Math\.floor\(Number\(page\) \|\| 1\)\)\)/.test(source) && /void loadAudit\(\{ offset: \(target - 1\) \* auditPerPage \}\)/.test(source))
check('audit paging: a page is fetched by offset, bounded by the limit asked for', /const limit = Math\.max\(1, Math\.min\(200, Math\.floor\(Number\(next\.limit\) \|\| AUDIT_PAGE_DEFAULT\)\)\)/.test(source) && /params\.set\('offset', String\(offset\)\)/.test(source) && /params\.set\('limit', String\(limit\)\)/.test(source))
check('audit paging: the request builder omits an empty filter', /if \(state\.query\) params\.set\('query', state\.query\)/.test(source) && /if \(state\.outcome\) params\.set\('outcome', state\.outcome\)/.test(source) && /if \(state\.client\) params\.set\('client', state\.client\)/.test(source))
```

Replace the `refreshAudit` pin at `:1297` with:

```js
check('audit refresh: it re-reads the page on screen, snapping to the last one that exists', /const refreshAudit = React\.useCallback/.test(source) && /const lastStart = Math\.max\(0, \(auditPages - 1\) \* auditPerPage\)/.test(source) && /void loadAudit\(\{ offset: Math\.min\(audit\.offset, lastStart\) \}\)/.test(source))
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node dev/render.test.mjs`
Expected: FAIL on all nine checks — `AUDIT_PAGE_DEFAULT` does not exist, `auditPerPage` does not exist.

- [ ] **Step 3: Implement the state and the derived values in `client.parts/app.js`**

Replace `:3935` `const AUDIT_PAGE = 12` with:

```js
      /* How many rows a page holds before anyone says otherwise. The Host caps a
         read at 200, so the options stop well short of it: a reader who wants
         more than a hundred audit lines on one screen is reading a file, not a
         panel. */
      const AUDIT_PAGE_DEFAULT = 12
      const AUDIT_PAGE_SIZES = [12, 25, 50, 100]
```

`auditQuery` at `:3944` becomes `React.useState({ query: '', outcome: '', client: '', limit: AUDIT_PAGE_DEFAULT })`, and its comment gains one line saying the page size rides with the filters because a request is built from this one object.

The `audit` state at `:3954-3957` keeps `limit: AUDIT_PAGE_DEFAULT`; that line is already there and now names the new constant.

`applyAuditPayload` at `:4252`: `limit: Math.max(1, Math.floor(Number(payload.limit) || AUDIT_PAGE_DEFAULT)),`.

`auditQueryRef` at `:4310` becomes `React.useRef({ query: '', outcome: '', client: '', limit: AUDIT_PAGE_DEFAULT })`.

`loadAudit` at `:4312-4342`: replace `const limit = AUDIT_PAGE` with
`const limit = Math.max(1, Math.min(200, Math.floor(Number(next.limit) || AUDIT_PAGE_DEFAULT)))`,
and extend the ref write at `:4328` to carry the size:
`auditQueryRef.current = { query: next.query, outcome: next.outcome, client: next.client, limit }`.

Replace the derived block and handlers at `:4360-4382` with:

```js
      /* One page is `audit.limit` rows, and the Host reports back the size it
         actually used — so the counter and the offsets are computed from the
         answer rather than from a constant that a size change would silently
         contradict. */
      const auditPerPage = Math.max(1, Math.min(200, Math.floor(Number(audit.limit) || AUDIT_PAGE_DEFAULT)))
      const auditPages = Math.max(1, Math.ceil(audit.matched / auditPerPage))
      const auditPage = Math.min(auditPages, Math.floor(audit.offset / auditPerPage) + 1)
      const auditHasPrev = auditPage > 1
      const auditHasNext = auditPage < auditPages

      /* Every way of moving — a number, an arrow, an ellipsis — lands here, so
         the clamp lives in one place: a page past either end is the end itself,
         and a page that is not a number is page one. */
      const auditGo = React.useCallback((page) => {
        const target = Math.max(1, Math.min(auditPages, Math.floor(Number(page) || 1)))
        void loadAudit({ offset: (target - 1) * auditPerPage })
      }, [auditPages, auditPerPage, loadAudit])

      const auditPrev = React.useCallback(() => auditGo(auditPage - 1), [auditGo, auditPage])

      const auditNext = React.useCallback(() => auditGo(auditPage + 1), [auditGo, auditPage])

      /* An ellipsis moves five pages, which is the step every pager that draws
         one uses: far enough to be worth a click, near enough to stay readable. */
      const auditJumpGap = React.useCallback((direction) => {
        auditGo(auditPage + (Number(direction) || 1) * 5)
      }, [auditGo, auditPage])

      /* Re-read the page on screen. Rotated segments are deleted by the retention
         setting between two reads, which shortens the log: snapping to the last
         page that still exists beats landing on an empty one. */
      const refreshAudit = React.useCallback(() => {
        const lastStart = Math.max(0, (auditPages - 1) * auditPerPage)
        void loadAudit({ offset: Math.min(audit.offset, lastStart) })
      }, [auditPages, auditPerPage, audit.offset, loadAudit])
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node dev/build-client.mjs && node dev/render.test.mjs`
Expected: PASS. The old two-button pins are gone; the new state and clamp pins are green.

- [ ] **Step 5: Commit**

```bash
git add client.parts/app.js client.js dev/render.test.mjs
git commit -m "feat(audit): let the reader choose how many calls a page holds"
```

---

### Task 3: The strip itself

**Files:**
- Modify: `client.parts/app.js:11518-11545` (the pager block and the `audit.pageHint` line)
- Modify: `client.parts/dict.js` — add five keys at `:312` / `:1197` region, delete `audit.page` (`:314` / `:1199`) and `audit.pageHint` (`:334` / `:1219`)
- Modify: `client.parts/style.js:591-598`
- Test: `dev/render.test.mjs:1274-1281` area (new pins) and `:1289` (`audit.pageHint` pin, which moves to the summary line)

**Interfaces:**
- Consumes: `auditPageItems` (Task 1); `auditPerPage`, `auditPages`, `auditPage`, `auditHasPrev`, `auditHasNext`, `auditGo`, `auditPrev`, `auditNext`, `auditJumpGap` (Task 2).
- Produces: nothing consumed by a later task.

- [ ] **Step 1: Write the failing test**

Add after the `refreshAudit` pin in `dev/render.test.mjs`, and replace the old `:1289` pin with the one below:

```js
// The strip is the numbered one a reader already knows: a page number is a
// button, the page on screen is a filled label that cannot be clicked, an
// ellipsis jumps five pages, and the two ends stop rather than wrap.
check('audit pager: every page number is a button, the current one is not', /className: 'dbmcp-audit-page-btn'/.test(source) && /'aria-current': 'page'/.test(source) && /className: 'dbmcp-audit-page-btn is-current'/.test(source) && /onClick: \(\) => auditGo\(item\.page\)/.test(source))
check('audit pager: an ellipsis jumps five pages, both ways', /const auditJumpGap = React\.useCallback/.test(source) && /auditGo\(auditPage \+ \(Number\(direction\) \|\| 1\) \* 5\)/.test(source) && /onClick: \(\) => auditJumpGap\(item\.direction\)/.test(source))
check('audit pager: the strip is drawn from the page list', /auditPageItems\(auditPage, auditPages\)\.map\(/.test(source))
check('audit pager: the buttons report the busy state', /disabled: auditBusy \|\| !auditHasPrev/.test(source) && /disabled: auditBusy \|\| !auditHasNext/.test(source))
check('audit pager: an empty log draws no pager', /audit\.matched > 0\s*\n\s*\? h\(\s*\n\s*'div',\s*\n\s*\{ className: 'dbmcp-audit-pager'/.test(source))
check('audit pager: the size selector sends the first page', /onChange: \(event\) => \{ void loadAudit\(\{ limit: Number\(event\.target\.value\), offset: 0 \}\) \}/.test(source))
check('audit pager: the jump box clamps and ignores an empty one', /const commitAuditJump = /.test(source) && /if \(!raw\) return/.test(source) && /auditGo\(target\)/.test(source))
check('audit search: it reports how much of the log matched', /audit\.matched/.test(source) && /audit\.pageTotal/.test(source))
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node dev/render.test.mjs`
Expected: FAIL — the eight new checks fail; `audit.pageTotal` is not a key yet.

- [ ] **Step 3: Add the dictionary keys and delete the two that the strip replaces**

In `client.parts/dict.js`, replace the en trio at `:312-314` with:

```js
        'audit.prevPage': 'Previous',
        'audit.nextPage': 'Next',
        'audit.pageTotal': 'Matching {matched} of {total} calls · page {page} of {pages}',
        'audit.pageSize': 'Rows per page',
        'audit.jumpTo': 'Go to page',
        'audit.paging': 'Audit log pages',
        'audit.gapHint': 'Jump five pages',
```

and delete the `'audit.pageHint': ...` line at `:334`. In the zh block, replace `:1197-1199` with:

```js
        'audit.prevPage': '上一页',
        'audit.nextPage': '下一页',
        'audit.pageTotal': '匹配 {matched} 条（共 {total} 条）· 第 {page} / {pages} 页',
        'audit.pageSize': '每页条数',
        'audit.jumpTo': '跳至页',
        'audit.paging': '审计日志分页',
        'audit.gapHint': '跳转五页',
```

and delete the `'audit.pageHint': ...` line at `:1219`.

- [ ] **Step 4: Replace the pager markup in `client.parts/app.js:11518-11545`**

Add the jump box's local state beside the other audit state (after `auditSearch` at `:3965`):

```js
      /* What is typed in the go-to-page box. It is a draft, not the page: the
         box is committed on Enter or on blur, so a half-typed "1" of "12" never
         asks for page one. */
      const [auditJump, setAuditJump] = React.useState('')
```

and the commit handler beside `auditJumpGap`:

```js
      const commitAuditJump = React.useCallback(() => {
        const raw = auditJump.trim()
        if (!raw) return
        const target = Math.max(1, Math.min(auditPages, Math.floor(Number(raw) || 1)))
        setAuditJump('')
        if (target !== auditPage) auditGo(target)
      }, [auditJump, auditPages, auditPage, auditGo])
```

Replace `:11518-11545` with:

```jsx
                  audit.matched > 0
                    ? h(
                        'div',
                        { className: 'dbmcp-audit-pager', role: 'navigation', 'aria-label': t('audit.paging') },
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'dbmcp-btn is-small dbmcp-audit-prev',
                            disabled: auditBusy || !auditHasPrev,
                            onClick: auditPrev,
                          },
                          h('span', { className: 'dbmcp-audit-caret', 'aria-hidden': 'true' }, '‹'),
                          t('audit.prevPage'),
                        ),
                        h(
                          'div',
                          { className: 'dbmcp-audit-pages' },
                          auditPageItems(auditPage, auditPages).map((item, index) =>
                            item.kind === 'gap'
                              ? h(
                                  'button',
                                  {
                                    type: 'button',
                                    className: 'dbmcp-audit-page-btn is-gap',
                                    disabled: auditBusy,
                                    title: t('audit.gapHint'),
                                    'aria-label': t('audit.gapHint'),
                                    key: `gap-${index}`,
                                    onClick: () => auditJumpGap(item.direction),
                                  },
                                  '…',
                                )
                              : item.page === auditPage
                                ? h(
                                    'span',
                                    { className: 'dbmcp-audit-page-btn is-current', 'aria-current': 'page', key: `page-${item.page}` },
                                    String(item.page),
                                  )
                                : h(
                                    'button',
                                    {
                                      type: 'button',
                                      className: 'dbmcp-audit-page-btn',
                                      disabled: auditBusy,
                                      key: `page-${item.page}`,
                                      'aria-label': `${t('audit.jumpTo')} ${item.page}`,
                                      onClick: () => auditGo(item.page),
                                    },
                                    String(item.page),
                                  ),
                          ),
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'dbmcp-btn is-small dbmcp-audit-next',
                            disabled: auditBusy || !auditHasNext,
                            onClick: auditNext,
                          },
                          t('audit.nextPage'),
                          h('span', { className: 'dbmcp-audit-caret', 'aria-hidden': 'true' }, '›'),
                        ),
                      )
                    : null,
```

Then replace the `audit.pageHint` paragraph at `:11545` with the summary line plus the two controls, in the same card:

```jsx
                  h(
                    'div',
                    { className: 'dbmcp-audit-page-controls' },
                    h('span', { className: 'dbmcp-hint dbmcp-audit-summary' }, fmt(t('audit.pageTotal'), { matched: audit.matched, total: audit.total, page: auditPage, pages: auditPages })),
                    h(
                      'label',
                      { className: 'dbmcp-hint dbmcp-audit-pagesize-label' },
                      t('audit.pageSize'),
                      h(
                        'select',
                        {
                          className: 'dbmcp-select dbmcp-audit-pagesize',
                          value: String(auditPerPage),
                          'aria-label': t('audit.pageSize'),
                          onChange: (event) => { void loadAudit({ limit: Number(event.target.value), offset: 0 }) },
                        },
                        AUDIT_PAGE_SIZES.map((size) => h('option', { key: size, value: String(size) }, String(size))),
                      ),
                    ),
                    h('input', {
                      className: 'dbmcp-input dbmcp-audit-jump',
                      type: 'text',
                      inputMode: 'numeric',
                      value: auditJump,
                      placeholder: t('audit.jumpTo'),
                      'aria-label': t('audit.jumpTo'),
                      onChange: (event) => setAuditJump(event.target.value),
                      onBlur: commitAuditJump,
                      onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); commitAuditJump() } },
                    }),
                  ),
```

- [ ] **Step 5: Add the styles to `client.parts/style.js`**

Replace the `.dbmcp-audit-pager` rule at `:591-598` with that rule plus these, in the sheet's alphabetical-ish neighbourhood:

```css
      .dbmcp-audit-pager {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: center;
        gap: 6px 8px;
        margin: 2px 0 4px;
      }
      .dbmcp-audit-caret {
        font-size: 15px;
        line-height: 1;
      }
      .dbmcp-audit-pages {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px;
      }
      /* A fixed box per number, so the row does not shuffle sideways as the
         reader walks from page 9 to page 10. */
      .dbmcp-audit-page-btn {
        box-sizing: border-box;
        min-width: 30px;
        height: 28px;
        padding: 0 7px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 6px;
        background: transparent;
        color: var(--dsw-alias-label-primary);
        font: inherit;
        font-size: 12px;
        font-variant-numeric: tabular-nums;
        cursor: pointer;
        transition: border-color 120ms ease, background 120ms ease;
      }
      .dbmcp-audit-page-btn:hover:not(:disabled) {
        border-color: var(--dsw-alias-border-l2);
      }
      .dbmcp-audit-page-btn:disabled {
        opacity: 0.5;
        cursor: default;
      }
      .dbmcp-audit-page-btn.is-current {
        border-color: var(--dsw-alias-brand-primary);
        background: var(--dsw-alias-brand-primary);
        color: var(--dsw-alias-bg-base);
        cursor: default;
      }
      .dbmcp-audit-page-btn.is-gap {
        border-color: transparent;
        color: var(--dsw-alias-label-secondary);
      }
      .dbmcp-audit-page-controls {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px 12px;
        margin: 4px 0 6px;
      }
      .dbmcp-audit-pagesize-label {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      /* The panel's select is full width by default; here it sits in a row. */
      .dbmcp-audit-pagesize {
        width: auto;
        min-width: 76px;
        padding: 4px 6px;
        font-size: 12px;
      }
      .dbmcp-audit-jump {
        width: 72px;
        padding: 4px 6px;
        font-size: 12px;
        text-align: center;
      }
```

- [ ] **Step 6: Run test to verify it passes**

Run: `node dev/build-client.mjs && node dev/render.test.mjs && node dev/i18n.test.mjs`
Expected: PASS on all three. `i18n.test` must report `no dead keys` — that is what proves `audit.page` and `audit.pageHint` were deleted everywhere and that all five new keys have a call site.

- [ ] **Step 7: Commit**

```bash
git add client.parts/app.js client.parts/dict.js client.parts/style.js client.js dev/render.test.mjs
git commit -m "feat(audit): a numbered pager with a page size and a jump box"
```

---

### Task 4: The docs and the release note

**Files:**
- Modify: `docs/guide.md:111`, `docs/guide.zh.md:83`
- Modify: `CHANGELOG.md` (`## [Unreleased]` → `### Added`)
- Add: `docs/audit-pagination.drawio` (already written, still untracked)

**Interfaces:**
- Consumes: the behaviour shipped by Tasks 1-3.
- Produces: nothing consumed by a later task.

- [ ] **Step 1: Update the Audit row in `docs/guide.md:111`**

Replace the clause `**Previous** / **Next** paging through every match with a "page X of Y" counter and the matched total` with:

```
**Previous** / **Next** arrows and a numbered strip — first and last page always shown, one page either side of the current one, `…` jumping five — plus a rows-per-page selector (12 / 25 / 50 / 100) and a go-to-page box, over a line that reads "matching N of M calls · page X of Y"
```

- [ ] **Step 2: Update the Audit row in `docs/guide.zh.md:83`**

Replace the clause `**上一页** / **下一页**在匹配到的每一条之间逐页翻动，并显示「第 X / Y 页」与匹配总数` with:

```
**上一页** / **下一页**箭头与一排页码——首页与末页始终显示，当前页左右各一页，`…` 一次跳五页——还有每页条数选择（12 / 25 / 50 / 100）与跳至页输入框，上方一行写着「匹配 N 条（共 M 条）· 第 X / Y 页」
```

- [ ] **Step 3: Add the `CHANGELOG.md` entry**

Insert as the first bullet under `## [Unreleased]` → `### Added`:

```markdown
- **The audit log's pager is the numbered one.** Previous/Next over a "page X of
  Y" counter was a strip you had to walk: reaching call 700 meant fifty clicks.
  The card now draws the first and last page, one page either side of the one on
  screen, and a `…` that jumps five — and it gained a rows-per-page selector
  (12 / 25 / 50 / 100) and a go-to-page box. The matched count and the log total
  now share one line with the page position, so "no matches" and "page 40 of 40"
  can no longer be confused. `GET /audit` already took `limit`; the panel only
  ever sent 12.
```

- [ ] **Step 4: Verify the docs check and the whole suite**

Run: `node dev/docs.check.mjs && npm test`
Expected: `docs check` passes with no broken links, then `242/242`-style green totals (the audit pager checks replace, rather than add to, the old count — read the total, do not assume the number).

- [ ] **Step 5: Commit**

```bash
git add docs/guide.md docs/guide.zh.md docs/audit-pagination.drawio CHANGELOG.md
git commit -m "docs(audit): describe the numbered pager"
```

---

## Self-Review

**1. Spec coverage.** The drawing's B is: first and last pinned (Task 1, `push(1)` / `push(pages)`), current ±1 (Task 1, `page - 1` / `page + 1`), ellipsis with the ≥2 rule and a five-page jump (Tasks 1 and 2), the rows-per-page selector and jump box from B's right-hand controls (Task 3), the summary line "N matches · page X of Y" (Task 3), `aria-current` on a non-clickable current page (Task 3), boundary disabling (Task 2, Task 3). The drawing's rule 4 — tab order and greying while loading — is the four `disabled: auditBusy || …` expressions pinned in Task 3.

**2. Step scan.** Every step names the file and the exact lines, and each test step is code. `auditPageItems` is the one body written out, because its eight assertions encode a rule set that the signature does not determine. No step says "handle edge cases" — the edge cases are named (empty log, one page, seven pages, an empty jump box) and each has its assertion.

**3. Type consistency.** `auditPageItems` returns `{kind:'page',page}` / `{kind:'gap',direction}` and Task 3 consumes exactly those two field names. `auditGo(page)`, `auditJumpGap(direction)` and `commitAuditJump()` take numbers or a numeric string, as written in Task 2 and used in Task 3. `AUDIT_PAGE_DEFAULT` replaces `AUDIT_PAGE` in all six places the constant appeared (`:3935`, `:3956`, `:4252`, `:4319`, `:4363-4364`, `:4380`); the Tasks 1-2 pins quote the new name, so a leftover reference fails the suite rather than lurking.

**4. Review Focus.** Each of the five lines is pinned: filter resets (Task 2's `loadAudit` pins plus Task 3's selector `offset: 0`), the size change (Task 3), the ≤7-page fold (Task 1), the jump clamp (Task 3's `if (!raw) return` and the Task 2 clamp regex), retention shrinking the log (Task 2's `auditHasNext` and `lastStart` pins).

**5. Proportion.** Four tasks, one client file each plus tests and docs; no task's body is a transcript of code that its own signature and tests decide.
