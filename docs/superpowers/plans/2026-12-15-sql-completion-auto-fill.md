# SQL 补全：冷源的表名由页面自己读 — 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** SQL 页发现打了勾的源在 `/sql/catalog` 里 `missing` 时，页面自己经 `GET /schema?datasource=<id>&limit=2000` 读一次它的表（`list_tables` 会把表名写回磁盘缓存），随后重读 `/sql/catalog`，让表名出现在补全里；读取中显示「正在读取…」，失败显示原因 + 重试，去掉「先去结构页打开一次」的提示。

**Architecture:** 不改 Host、不改 Python、不改 `/sql/catalog` 的纯读盘承诺。改动全在 `client.parts/app.js`（`MainPanel` 的两个异步动作 + 纯函数 + `SqlSuggest` 渲染）、`client.parts/dict.js`（两条文案改写 + 一条新增）、测试与文档。状态 `sqlCatalog.sources[id]` 增两个可选字段 `filling: true` 与 `error: <文案>`；`sqlCatalogWanted` 据此决定是否还要读。读取成功的判定是 `/schema` 回 `ok: true`（空表列表也算成功），再用 `/sql/catalog` 重读该源拿规范条目；重读仍 `missing` 视为失败。

**Tech Stack:** 原生 ES 模块（`client.parts/*.js` 经 `node dev/build-client.mjs` 拼成 `client.js`）、React 19 无 JSX（`h(...)`）、Node 22 自写测试脚本。

**Spec:** `docs/superpowers/specs/2026-12-15-sql-completion-auto-fill-design.md`

## Global Constraints

- 改 `client.parts/*.js` / `client.parts/dict.js` 后必须跑 `node dev/build-client.mjs`；`client.js` 是生成物，不手改；`dev/render.test.mjs:10` 读的是构建产物。
- `dev/i18n.test.mjs`：新 key 必须在 en/zh 两块字典都在、在 `client.js` 里有字面 `t('key')` 调用（正则只认 `t(`，不认 `tr(`）、无死 key；zh 字典块外不能有中文字面。
- `SqlPanel` 与 `SqlSuggest` 保持无状态纯展示：不能在 `SqlPanel`/`SqlSuggest` 内加 `useState`/`useEffect`/`useRef`；逻辑写成纯函数并加入 `__test` 导出。
- 所有请求只从 `MainPanel` 发；不在按键时发请求。
- 提交用显式 `git add <files>`，禁止 `git add -A`。
- 不用 PowerShell `>`/`Out-File` 写含中文的文件（UTF-16LE）；用 `write`/`edit` 工具。
- 不动 Host 路由、Python 服务端、合并表、结果卡、结构页。

## Review Focus

1. **失败不自动重试、也不循环**：`filling: true` 的条目不能被 `sqlCatalogWanted` 再选中（否则实现后每次渲染都重复打 `/schema`）；`error` 条目也不能被自动选中（否则一个连不上的源在勾选集合不变时也会被反复触发）；只有「无条目」与「`missing` 且无 `filling`、无 `error`」才 wanted。
2. **首轮并发**：`loadSqlCatalog` 拿到 `missing: true` 后，必须在同一次 `setSqlCatalog` 里把冷源标成 `filling: true` 再启动 `fillSqlCatalog`，否则 effect 会在下一帧因为 `missing` 仍为真而再次 `loadSqlCatalog`，形成双请求。`fillSqlCatalog` 自身再标一次 `filling` 是幂等的，作为兜底。
3. **`ok:false` 保留服务端原因**：`/schema` 对读不出的表回 200 `{ok:false,error}`，`apiGet` 不抛；`sqlCatalogFillRead` 必须保留 `payload.error` 供 `failureText` 输出原因，空/无 `ok` 响应算失败。
4. **写回没生效**：`/schema` 成功但重读 `/sql/catalog` 仍 `missing: true`（例如写回逻辑没跑）时，必须落到失败态（`error` 非空）而不是 `filling` 永远挂着或循环请求。
5. **旧提示消失且不误伤其他 note**：`sql.suggestCold` 文案改写后不再出现「Structure 页」字样；`sql.suggestLoading`（读列）与 `sql.suggestError`（读列失败）两分支行为不变。

---

### Task 1: 纯函数与状态规则（`client.parts/app.js`）

**Files:**
- Modify: `client.parts/app.js:1240-1262`（`sqlSuggest` 的两处 `cold` note）
- Modify: `client.parts/app.js:1302-1309`（`sqlCatalogWanted`）
- Modify: `client.parts/app.js:1336-1354` 附近（新增 `sqlCatalogFillPath`、`sqlCatalogFillRead`）
- Modify: `client.parts/app.js:1379-1383` 后（新增 `sqlCatalogFilling`、`sqlCatalogFillFailed`）
- Modify: `client.parts/app.js:12796-12808`（`__test` 导出）
- Test: `dev/render.test.mjs`（在 `:5545-5560` 附近补 `sqlSuggest` 检查；在 `:6994-7036` 的 catalog 纯函数块补新检查；在 `:6854-6900` 的 `sqlCatalogWanted` 块补新规则）

**Interfaces:**
- Consumes: `sqlCatalog.sources`（条目 `{tables, truncated, missing, filling?, error?}`）、`sqlCatalogPath(ids)`、`sqlCatalogFailed(current, wanted)`。
- Produces（全部加入 `__test` 导出）：
  - `sqlCatalogFillPath(id) -> string`：`'/schema?datasource=' + encodeURIComponent(String(id)) + '&limit=2000'`
  - `sqlCatalogFillRead(payload) -> { ok: true } | { error: true | <服务端 error 原值> }`
  - `sqlCatalogFilling(current, ids) -> { sources }`：把 `ids` 各条目标 `filling: true` 并去掉 `error`，保留 `tables/truncated/missing`；没有条目的 id 也建 `{tables: [], truncated: false, missing: true, filling: true}`。
  - `sqlCatalogFillFailed(current, ids, text) -> { sources }`：把 `ids` 各条目置为 `{tables: [], truncated: false, missing: true, error: String(text)}`（不带 `filling`）。
  - 改后的 `sqlCatalogWanted(ids, sources)`：只返回 `!entry || (entry.missing === true && entry.filling !== true && !entry.error)` 的 id。
  - `sqlSuggest` 的 missing note：`filling === true` 时 `{kind: 'filling', source: id, table: ''}`；否则 `{kind: 'cold', source: id, table: '', detail: typeof entry.error === 'string' ? entry.error : ''}`。

- [ ] **Step 1: 写失败测试**

(a) `dev/render.test.mjs` 的 `sql completion` 段（紧接 `:5559` 的 `coldTables` 检查之后）追加：

```js
  /* A cold catalogue is read by the page on its own now, so the list has two
     cold-side states: one that says a read is in flight, and one that carries
     the reason it failed. Both branches of `sqlSuggest` — the bare trailing
     word and the unresolved qualifier after a dot — have to carry them. */
  const fillingDot = sqlSuggest({
    text: unresolvedText,
    caret: 37,
    catalog: { sources: { 'shard-a': { tables: [], missing: true, filling: true, truncated: false } } },
    columns: {},
  })
  check(
    'sql completion: a source being filled says so after a dot',
    fillingDot.notes.some((note) => note.kind === 'filling' && note.source === 'shard-a') &&
      !fillingDot.notes.some((note) => note.kind === 'cold'),
    JSON.stringify(fillingDot.notes),
  )
  const fillingTables = sqlSuggest({
    text: 'select * from ',
    caret: 14,
    catalog: { sources: { 'shard-a': { tables: [], missing: true, filling: true, truncated: false } } },
    columns: {},
  })
  check(
    'sql completion: a source being filled says so with no qualifier too',
    fillingTables.notes.some((note) => note.kind === 'filling' && note.source === 'shard-a'),
    JSON.stringify(fillingTables.notes),
  )
  const failedCold = sqlSuggest({
    text: 'select * from ',
    caret: 14,
    catalog: { sources: { 'shard-a': { tables: [], missing: true, error: 'connection timed out', truncated: false } } },
    columns: {},
  })
  check(
    'sql completion: a failed fill is a cold note carrying the reason',
    failedCold.notes.some((note) => note.kind === 'cold' && note.source === 'shard-a' && note.detail === 'connection timed out'),
    JSON.stringify(failedCold.notes),
  )
  const failedColdDot = sqlSuggest({
    text: unresolvedText,
    caret: 37,
    catalog: { sources: { 'shard-a': { tables: [], missing: true, error: 'timeout', truncated: false } } },
    columns: {},
  })
  check(
    'sql completion: a failed fill after a dot carries the reason too',
    failedColdDot.notes.some((note) => note.kind === 'cold' && note.detail === 'timeout'),
    JSON.stringify(failedColdDot.notes),
  )
```

(b) `dev/render.test.mjs` 的 `sqlCatalogWanted` 块（`:6854-6900`，`sqlCatalogWanted` 检查后）追加：

```js
  check(
    'sql page: a source whose fill is in flight is not asked again',
    sqlCatalogWanted(['one'], { one: { tables: [], truncated: false, missing: true, filling: true } }).length === 0,
    JSON.stringify(sqlCatalogWanted(['one'], { one: { tables: [], truncated: false, missing: true, filling: true } })),
  )
  check(
    'sql page: a source whose fill failed is not asked again on its own',
    sqlCatalogWanted(['one'], { one: { tables: [], truncated: false, missing: true, error: 'timeout' } }).length === 0,
    JSON.stringify(sqlCatalogWanted(['one'], { one: { tables: [], truncated: false, missing: true, error: 'timeout' } })),
  )
  check(
    'sql page: a fresh missing source is still wanted',
    sqlCatalogWanted(['one'], { one: { tables: [], truncated: false, missing: true } }).join(',') === 'one',
  )
```

(c) 同文件 `sql page: the catalog path encodes every id` 附近（`:6988` 起的块）补：

```js
  const { sqlCatalogFillPath, sqlCatalogFillRead, sqlCatalogFilling, sqlCatalogFillFailed } = mod.__test
  check(
    'sql page: the fill path encodes the source and asks for the catalogue cap',
    sqlCatalogFillPath('shard a') === '/schema?datasource=shard%20a&limit=2000',
    sqlCatalogFillPath('shard a'),
  )
  check('sql page: a fill with no reply is an error', sqlCatalogFillRead(null).error === true && sqlCatalogFillRead(undefined).error === true)
  check(
    'sql page: a fill with ok:false keeps what the server said',
    (() => {
      const sent = { code: 'infra_error', message: 'connection timed out after 10s' }
      const read = sqlCatalogFillRead({ ok: false, error: sent })
      return read.error === sent
    })(),
    JSON.stringify(sqlCatalogFillRead({ ok: false, error: { code: 'x' } })),
  )
  check(
    'sql page: a fill that answers ok:true is a success even with no tables',
    sqlCatalogFillRead({ ok: true, datasource: 'one', tables: [], schemas: [], truncated: false }).ok === true,
    JSON.stringify(sqlCatalogFillRead({ ok: true, tables: [] })),
  )
  check('sql page: a reply without ok:true is an error', sqlCatalogFillRead({ tables: [] }).error === true)
  const fillingState = sqlCatalogFilling(
    { sources: { one: { tables: [{ name: 't' }], truncated: true, missing: true, error: 'old' } } },
    ['one', 'two'],
  )
  check(
    'sql page: marking a fill keeps what was cached and drops the old failure',
    fillingState.sources.one.filling === true &&
      fillingState.sources.one.error === undefined &&
      fillingState.sources.one.tables.length === 1 &&
      fillingState.sources.one.truncated === true &&
      fillingState.sources.two.filling === true &&
      fillingState.sources.two.missing === true,
    JSON.stringify(fillingState),
  )
  const fillFailedState = sqlCatalogFillFailed(
    { sources: { one: { tables: [{ name: 't' }], truncated: true, missing: true, filling: true } } },
    ['one'],
    'timeout',
  )
  check(
    'sql page: a failed fill is a cold note with a reason and no in-flight flag',
    fillFailedState.sources.one.error === 'timeout' &&
      fillFailedState.sources.one.missing === true &&
      fillFailedState.sources.one.tables.length === 0 &&
      fillFailedState.sources.one.truncated === false &&
      fillFailedState.sources.one.filling === undefined,
    JSON.stringify(fillFailedState),
  )
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node dev/build-client.mjs && node dev/render.test.mjs`
Expected: 新加的 `sql page:` 检查里 `sqlCatalogFillPath` 等断言因 undefined 抛出的/失败；`sqlSuggest` 的 filling 检查失败（仍产出 `cold`）。此时不要跑 `npm test`。

- [ ] **Step 3: 实现纯函数与 `sqlSuggest` 改动**

`client.parts/app.js`：

1. `sqlSuggest` 两处（`:1242`、`:1259`）把 `if (sourcesOf[id] && sourcesOf[id].missing) notes.push({ kind: 'cold', source: id, table: '' })` 改为同一个本地助手（在 `const seen = new Set()` 之前定义，或两处各写同一段）：

```js
      const missingNote = (id) => {
        const entry = sourcesOf[id]
        if (!entry || !entry.missing) return null
        if (entry.filling === true) return { kind: 'filling', source: id, table: '' }
        return { kind: 'cold', source: id, table: '', detail: typeof entry.error === 'string' ? entry.error : '' }
      }
```

用到 note 的地方 `const note = missingNote(id); if (note) notes.push(note)`。

2. `sqlCatalogWanted`：

```js
    function sqlCatalogWanted(ids, sources) {
      const list = Array.isArray(ids) ? ids : []
      const held = sources && typeof sources === 'object' ? sources : {}
      return list.filter((id) => {
        const entry = held[id]
        if (!entry) return true
        return entry.missing === true && entry.filling !== true && !entry.error
      })
    }
```

3. `sqlCatalogPath` 之后加：

```js
    function sqlCatalogFillPath(id) {
      return '/schema?datasource=' + encodeURIComponent(String(id)) + '&limit=2000'
    }

    /* `/schema` answers 200 for a source it could not list (`ok: false`), the
       same way a describe does, so the rule lives here: an empty reply or a
       reply without `ok: true` is a failure, and a failure keeps the server's
       own envelope so the note can say why. An `ok: true` with an empty table
       list is a real answer — a source can have no tables. */
    function sqlCatalogFillRead(payload) {
      if (!payload || typeof payload !== 'object') return { error: true }
      if (payload.ok === false) return { error: payload.error || true }
      if (payload.ok !== true) return { error: true }
      return { ok: true }
    }
```

4. `sqlCatalogFailed` 之后加（两者都接收整个 `{sources}` 状态，与 `sqlCatalogFailed` 同形）：

```js
    function sqlCatalogFilling(current, ids) {
      const next = { ...((current && current.sources) || {}) }
      for (const id of Array.isArray(ids) ? ids : []) {
        const held = next[id] && typeof next[id] === 'object' ? next[id] : { tables: [], truncated: false, missing: true }
        const { error: _dropped, ...rest } = held
        next[id] = { ...rest, filling: true }
      }
      return { sources: next }
    }

    function sqlCatalogFillFailed(current, ids, text) {
      const next = { ...((current && current.sources) || {}) }
      for (const id of Array.isArray(ids) ? ids : []) {
        next[id] = { tables: [], truncated: false, missing: true, error: String(text || '') }
      }
      return { sources: next }
    }
```

5. `__test` 导出块（`:12796-12808`）在 `sqlCatalogPath` 后加入 `sqlCatalogFillPath,`，在 `sqlColumnRead,` 后加 `sqlCatalogFillRead,`，在 `sqlCatalogFailed,` 后加 `sqlCatalogFilling, sqlCatalogFillFailed,`。

- [ ] **Step 4: 跑测试确认通过**

Run: `node dev/build-client.mjs && node dev/render.test.mjs`
Expected: `render.test: 8xx/8xx passed`，EXIT=0。

- [ ] **Step 5: 提交**

```powershell
git add client.parts/app.js client.js dev/render.test.mjs
git commit -m "sql completion: the page decides when a cold source is being filled"
```

---

### Task 2: 面板动作 — `loadSqlCatalog` 触发补、`fillSqlCatalog` 补并回读

**Files:**
- Modify: `client.parts/app.js:7040-7072`（`loadSqlCatalog`、新增 `fillSqlCatalog`；`retrySqlCatalog` 不动）
- Test: `dev/render.test.mjs:6517-6535` 附近的结构检查（`sql page: the page asks the host for the ticked sources’ table names`）

**Interfaces:**
- Consumes: Task 1 的 `sqlCatalogFillPath`、`sqlCatalogFillRead`、`sqlCatalogFilling`、`sqlCatalogFillFailed`、更新后的 `sqlCatalogWanted`；已有 `failureText`、`apiGet`、`sqlCatalogPath`、`sqlCatalogFailed`、`t`。
- Produces: `MainPanel` 内的 `fillSqlCatalog(ids)`；`loadSqlCatalog(ids)` 成功路径在合并结果后自动补 `missing` 的源。无新 prop。

- [ ] **Step 1: 写失败测试**

`dev/render.test.mjs:6517-6535` 那段结构检查（`sql page: the page asks the host for the ticked sources’ table names`）改成/追加：

```js
check(
  'sql page: a cold source is filled by the page through the schema route and read back',
  /apiGet\(sqlCatalogPath\(wanted\)\)/.test(appSource) &&
    /sqlCatalogFailed\(current, wanted\)/.test(appSource) &&
    /apiGet\(sqlCatalogFillPath\(/.test(appSource) &&
    /sqlCatalogFillRead\(/.test(appSource) &&
    /sqlCatalogFillFailed\(/.test(appSource) &&
    /sqlCatalogFilling\(/.test(appSource),
  '',
)
```

并在其附近加一条「每源只补一次」的行为检查：用正则确认 `fillSqlCatalog` 里对每个 id 用 `Promise.all` 或循环，先标 `filling` 再 `apiGet`。为不让结构检查悬空，写成：

```js
check(
  'sql page: a fill marks its source in flight before asking',
  /const fillSqlCatalog = async \(ids\) => \{[\s\S]*setSqlCatalog\(\(current\) => sqlCatalogFilling\(current, wanted\)\)[\s\S]*apiGet\(sqlCatalogFillPath\(/.test(appSource),
  '',
)
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node dev/render.test.mjs`
Expected: 两条新检查 FAIL（`apiGet(sqlCatalogFillPath(` 与 `fillSqlCatalog` 尚不存在）。

- [ ] **Step 3: 实现**

`client.parts/app.js:7040` 附近把 `loadSqlCatalog` 换成（保留原有注释要点，更新为真实行为）：

```js
      const loadSqlCatalog = async (ids) => {
        const wanted = Array.isArray(ids) ? ids.filter(Boolean) : []
        if (!wanted.length) return
        try {
          const payload = await apiGet(sqlCatalogPath(wanted))
          const got = (payload && payload.sources) || {}
          /* A source whose cache is empty is read by the page itself, not left
             as advice to go open its Structure view. The in-flight mark goes
             in the same update as the answer, or the effect would see a fresh
             `missing` for one frame and start a second read. */
          const cold = wanted.filter((id) => got[id] && got[id].missing === true && got[id].filling !== true && !got[id].error)
          setSqlCatalog((current) => {
            const merged = { sources: { ...(current.sources || {}), ...got } }
            return cold.length ? sqlCatalogFilling(merged, cold) : merged
          })
          if (cold.length) void fillSqlCatalog(cold)
        } catch {
          /* ...（原有注释保留）A page that cannot read the cache still runs
             statements... */
          setSqlCatalog((current) => sqlCatalogFailed(current, wanted))
        }
      }

      /* One metadata read per cold source: `list_tables` is what writes the
         cache (`_remember_catalog`), so the same route the Structure view uses
         is the one that fills it. The answer is not trusted to be the final
         shape — the catalog route is re-read for the canonical entry (merged
         per-schema files, columns, `truncated`), and if it is still `missing`
         the write-back did not happen, which is a failure worth a retry. */
      const fillSqlCatalog = async (ids) => {
        const wanted = Array.isArray(ids) ? ids.filter(Boolean) : []
        if (!wanted.length) return
        setSqlCatalog((current) => sqlCatalogFilling(current, wanted))
        await Promise.all(
          wanted.map(async (id) => {
            const fallback = fmt(t('sql.suggestCold'), { source: id })
            try {
              const reply = await apiGet(sqlCatalogFillPath(id))
              const read = sqlCatalogFillRead(reply)
              if (read.error) {
                const text = failureText(t, read.error === true ? {} : read.error, fallback)
                setSqlCatalog((current) => sqlCatalogFillFailed(current, [id], text))
                return
              }
              const back = await apiGet(sqlCatalogPath([id]))
              const got = (back && back.sources && back.sources[id]) || null
              if (!got || got.missing === true) {
                setSqlCatalog((current) => sqlCatalogFillFailed(current, [id], fallback))
                return
              }
              setSqlCatalog((current) => ({ sources: { ...(current.sources || {}), [id]: got } }))
            } catch (error) {
              const body = (error && error.payload) || {}
              const text = failureText(t, body.error || body, body.message || (error && error.message) || fallback)
              setSqlCatalog((current) => sqlCatalogFillFailed(current, [id], text))
            }
          }),
        )
      }
```

说明：`fillSqlCatalog` 在 `loadSqlCatalog` 定义之后声明为 `const` 时存在暂时性死区——`loadSqlCatalog` 是异步函数，运行时（点击/effect 之后）才调 `fillSqlCatalog`，此时 `const fillSqlCatalog` 已经初始化；但为了不依赖那个时序，把 `loadSqlCatalog` 里对它的调用写成 `if (cold.length) void fillSqlCatalog(cold)` 放在 `const fillSqlCatalog` 之后定义也可以（两者都在 `MainPanel` 内、在渲染时按序求值；`loadSqlCatalog` 闭包引用稍后声明的 `const` 合法，只要调用时已赋值）。当前文件里 `retrySqlCatalog` 在 `loadSqlCatalog` 之后，效果同理。保持把 `fillSqlCatalog` 紧跟在 `loadSqlCatalog` 之后定义。

`retrySqlCatalog` 不动：它删掉条目并 bump `sqlCatalogRetry`，effect 重跑 `loadSqlCatalog` → 再被补一次；失败条目带 `error` 时 `sqlCatalogWanted` 不看它，只有按钮能把它拉回来。

`sqlCatalogMissing` 的 `useEffect`（`:7154-7158`）不动：依赖数组里的 `sqlCatalogMissing.join(',')` 在 `filling` 期间变空，effect 不再触发；补完后条目变成有表名的形态。

- [ ] **Step 4: 跑测试确认通过**

Run: `node dev/render.test.mjs`
Expected: 新检查通过，`render.test` EXIT=0。

- [ ] **Step 5: 提交**

```powershell
git add client.parts/app.js client.js dev/render.test.mjs
git commit -m "sql completion: a cold source is filled by the page through list_tables"
```

---

### Task 3: 文案与渲染 —「正在读取…」、失败原因、去「结构页」提示

**Files:**
- Modify: `client.parts/dict.js:638`（en）与 `:1538`（zh）
- Modify: `client.parts/app.js:1445-1499`（`SqlSuggest` notes 渲染）
- Test: `dev/render.test.mjs:6240-6270` 附近的 `suggest cold retry` 块，及 `:6186-6223` 附近可复用 `texts()` 断言

**Interfaces:**
- Consumes: Task 1 的 `sqlSuggest` note 形状 `{kind:'cold'|'filling', source, table, detail?}`。
- Produces: 字典 key `sql.suggestFilling`（en `'reading the table names of {source}…'` / zh `'正在读取 {source} 的表名…'`）；`sql.suggestCold` 改写为 en `'{source} could not read its table names'` / zh `'{source} 的表名没读出来'`；`SqlSuggest` 新增 `filling` 分支，`cold` 分支渲染 `note.detail` span（class 复用 `dbmcp-sql-suggest-why`）。

- [ ] **Step 1: 写失败测试**

在 `dev/render.test.mjs` 的 `suggest cold retry` 块（`:6240-6263`）后追加：

```js
  /* The page fills a cold source itself now, so the cold note is the failure
     path: it carries the reason the read failed when there is one, it never
     tells the reader to go open another page, and the in-flight state is its
     own note without a retry. */
  {
    const whyTree = sqlPaint('suggest cold why', {
      t,
      sources: shards,
      statement: 'sel',
      suggestOpen: true,
      suggestItems: [{ kind: 'keyword', name: 'select', detail: '', insert: 'select', start: 0, end: 3 }],
      suggestNotes: [{ kind: 'cold', source: 'shard-b', table: '', detail: 'connection timed out after 10s' }],
    })
    check(
      'sql page: a failed fill prints the reason the server gave',
      whyTree && texts(whyTree).includes('connection timed out after 10s'),
      whyTree ? texts(whyTree).join('|') : 'no tree',
    )
    check(
      'sql page: a failed fill reason is one span',
      whyTree && collect(whyTree, (node) => /dbmcp-sql-suggest-why/.test(String(node.props.className || ''))).length === 1,
    )
    check(
      'sql page: the cold note no longer points at the Structure view',
      whyTree && !/Structure|结构/.test(texts(whyTree).join('|')),
      whyTree ? texts(whyTree).join('|') : 'no tree',
    )
    const fillingTree = sqlPaint('suggest filling', {
      t,
      sources: shards,
      statement: 'sel',
      suggestOpen: true,
      suggestItems: [{ kind: 'keyword', name: 'select', detail: '', insert: 'select', start: 0, end: 3 }],
      suggestNotes: [{ kind: 'filling', source: 'shard-b', table: '' }],
    })
    check(
      'sql page: a source being filled says so',
      fillingTree && texts(fillingTree).includes('sql.suggestFilling'),
      fillingTree ? texts(fillingTree).join('|') : 'no tree',
    )
    check(
      'sql page: a source being filled offers no retry',
      fillingTree && collect(fillingTree, (node) => node.type === 'button' && texts(node).includes('sql.suggestRetry')).length === 0,
    )
    check(
      'sql page: a filling note is not a candidate either',
      fillingTree && collect(fillingTree, (node) => node.props.role === 'option').length === 1,
    )
    const bareCold = sqlPaint('suggest cold bare', {
      t,
      sources: shards,
      statement: 'sel',
      suggestOpen: true,
      suggestItems: [{ kind: 'keyword', name: 'select', detail: '', insert: 'select', start: 0, end: 3 }],
      suggestNotes: [{ kind: 'cold', source: 'shard-b', table: '' }],
    })
    check(
      'sql page: a cold note with no reason leaves no empty span',
      bareCold && collect(bareCold, (node) => /dbmcp-sql-suggest-why/.test(String(node.props.className || ''))).length === 0,
    )
  }
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node dev/render.test.mjs`
Expected: `failed fill prints the reason`、`says so`、`offers no retry` 失败（`filling` 走了 loading 分支、`cold` 不画 detail span）。

- [ ] **Step 3: 改字典与 `SqlSuggest`**

`client.parts/dict.js`：
- `:638` en：`'sql.suggestCold': '{source} could not read its table names',`；紧随其后加 `'sql.suggestFilling': 'reading the table names of {source}…',`
- `:1538` zh：`'sql.suggestCold': '{source} 的表名没读出来',`；紧随其后加 `'sql.suggestFilling': '正在读取 {source} 的表名…',`

`client.parts/app.js` `SqlSuggest` 的 notes 分支：
- 在 `if (note.kind === 'cold')` 的 `<p>` 子节点中，`fmt(t('sql.suggestCold'), { source: String(note.source) })` 之后、重试按钮之前插入：

```js
              note.detail ? h('span', { className: 'dbmcp-sql-suggest-why' }, String(note.detail)) : null,
```

- 在 `if (note.kind === 'truncated')` 分支之前加：

```js
          if (note.kind === 'filling')
            return h(
              'p',
              { key, className: 'dbmcp-hint dbmcp-sql-suggest-note' },
              fmt(t('sql.suggestFilling'), { source: String(note.source) }),
            )
```

注意：i18n 测试要求 `t('sql.suggestFilling')` 与 `t('sql.suggestCold')` 都是字面调用（已有）；`fmt(t(...), ...)` 满足。

- [ ] **Step 4: 跑测试与 i18n 检查**

Run: `node dev/build-client.mjs && node dev/i18n.test.mjs && node dev/render.test.mjs`
Expected: i18n 全过（两份字典同 key、无误用死 key），render 全过。

- [ ] **Step 5: 提交**

```powershell
git add client.parts/app.js client.parts/dict.js client.js dev/render.test.mjs
git commit -m "sql completion: say a cold source is being read, and why it failed"
```

---

### Task 4: 文档与变更记录

**Files:**
- Modify: `docs/guide.md:470-478`
- Modify: `docs/guide.zh.md:235-238`
- Modify: `CHANGELOG.md` `[Unreleased] › Added` 的补全条目
- （`docs/reference.md:58` 的 `/sql/catalog` 行不动；路由没变。可在该行后补一句面板用 `/schema` 补冷源，但那一行是路由表，保持原样即可。）

**Interfaces:**
- Consumes: Task 2/3 的行为与文案。
- Produces: 三处文字；无代码接口。

- [ ] **Step 1: 改 `docs/guide.md` 第 470-478 行**

把：

```
A table whose columns cannot be read says so in the list and offers a retry; the note
names the source it is asking about, though the button itself just says retry. A source
with nothing cached says that instead and points at the place that fills the cache —
opening that source's **Structure** view (or **Refresh directory** on the Share page)
reads its tables and keeps them. Neither is an empty list, because an empty list says
"there is nothing to complete", which would be a different and wrong answer. A source
with more tables than completion covers says how far it got rather than quietly
stopping. The first two notes come with a retry, and retries are buttons: a reader
driving the page from the keyboard cannot take them.
```

改为：

```
A table whose columns cannot be read says so in the list and offers a retry; the note
names the source it is asking about, though the button itself just says retry. A source
with nothing cached is read by the page itself: ticking it starts one metadata read of
its tables, the list says while that read is in flight, and the table names appear when
it lands. If the read fails the note says why and offers a retry. None of these is an
empty list, because an empty list says "there is nothing to complete", which would be a
different and wrong answer. A source with more tables than completion covers says how
far it got rather than quietly stopping. The failed-read notes come with a retry, and
retries are buttons: a reader driving the page from the keyboard cannot take them.
```

- [ ] **Step 2: 改 `docs/guide.zh.md` 第 235-238 行**

把：

```
读不出列的表会在列表里说明，并给一次重试；说明里点明是哪个数据源，按钮本身只写「重试」。没有任何缓存的源也会说明，
并指向真正填缓存的地方——打开那个源的 **结构** 页（或分享页的 **刷新目录**）会读它的表并留住，两者都不是空列表，
因为空列表的意思是「没有可补全的东西」，那是另一个、而且是错的答案。表多到补全覆盖不完的源，会写清楚覆盖到哪儿，
而不是悄悄停住。前两条说明都带重试，而重试是按钮：只用键盘的人点不到它。
```

改为：

```
读不出列的表会在列表里说明，并给一次重试；说明里点明是哪个数据源，按钮本身只写「重试」。没有任何缓存的源由页面自己读：
勾选它就会读一次它的表名，列表在读取中会说明，读完后表名就出现在列表里。读失败时说明原因并给一次重试。
这些都不是空列表，因为空列表的意思是「没有可补全的东西」，那是另一个、而且是错的答案。表多到补全覆盖不完的源，
会写清楚覆盖到哪儿，而不是悄悄停住。失败的说明带重试，而重试是按钮：只用键盘的人点不到它。
```

- [ ] **Step 3: 改 `CHANGELOG.md` `[Unreleased]` 的 Added 条目**

把这段：

```
  A table whose columns cannot be read says so and offers a retry naming its
  source in the note; a source with nothing cached says that and points at the
  place that fills the cache — that source's **Structure** view; a source with
  more tables than the list covers says how far it got. None of the three is an
  empty list, which would read as "there is nothing to complete" — a different
  and wrong answer.
```

改为：

```
  A table whose columns cannot be read says so and offers a retry naming its
  source in the note. A source with nothing cached is read by the page itself:
  ticking it starts one metadata read of its tables through the schema route
  (the same `list_tables` the Structure view calls, so it writes the cache back),
  the list says while that read is in flight, and a failure says why and offers
  a retry instead of pointing at another page. A source with more tables than the
  list covers says how far it got. None of these is an empty list, which would
  read as "there is nothing to complete" — a different and wrong answer.
```

- [ ] **Step 4: 跑文档与变更记录检查**

Run: `node dev/docs.check.mjs; node dev/changelog.check.mjs`（脚本名以 `package.json` 为准；`npm test` 会带它们）。
Expected: 全过。

- [ ] **Step 5: 提交**

```powershell
git add docs/guide.md docs/guide.zh.md CHANGELOG.md
git commit -m "docs: a cold source's tables are read by the SQL page itself"
```

---

### Task 5: 全量验证与真机冒烟

**Files:** 无新增改动（若验证发现问题回到对应 Task 修）。

- [ ] **Step 1: 跑全量测试**

Run: `npm test`
Expected: EXIT=0，所有套件通过（含 client build `--check`、i18n、docs、changelog、render、p5、ui-server）。

- [ ] **Step 2: 真机冒烟（Python 面板）**

用 `/tmp`/`%TEMP%` 隔离 runtime 或现有面板（先看运行中面板的端口，避免抢用户端口）：
1. 删掉某个已配置源的 `<runtime>/catalog/<id>.json`（或另建隔离 runtime 复制数据源但清 catalog）。
2. 打开 SQL 页并勾选该源：下拉里先出现「正在读取 {source} 的表名…」，随后该源的表名进入补全列表。
3. 把该源改成指向连不上的端口，重进 SQL 页：下拉显示「{source} 的表名没读出来」+ 原因 + 「重试」按钮；等待不会再自动重试；点「重试」会真正发起一次请求。
4. 验证后还原因配置。

（本步输出与结论写进任务报告。）

---

## 自审记录

- 规格覆盖：spec「目标」四点分别由 Task 2（`/schema` 触发 + 回读）、Task 3（读取中/失败原因/重试、去掉结构页文案）、Task 1（每源一次、失败停住）、Task 2（不改 Host/Python/catalog 承诺）覆盖；「非目标」未触碰；「测试」三组在 Tasks 1–3 与 Task 5 中都有对应。
- 步骤粒度：每个 Step 给出可验证动作；纯函数与测试断言给出精确值，正文只给签名与不变式。
- 类型一致：`sqlCatalogFilling(current, ids)` / `sqlCatalogFillFailed(current, ids, text)` 均接收整个 `{sources}` 状态并返回 `{sources}`，与 `sqlCatalogFailed` 一致；`sqlCatalogFillRead` 返回 `{ok:true}` 或 `{error}`，`fillSqlCatalog` 按 `read.error` 判定——两处命名一致。
- 审查焦点五条都在 Task 1/2 的测试中有钉住；第 5 条由 Task 3 的渲染测试保证。
- 长度与比例：计划约 300 行，规格 120 行；无逐行代码转抄，仅给出必须确定的函数签名、提示文案与测试代码。
