# SQL 页：执行按钮与元数据补全 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 SQL 页的执行按钮成为页面上唯一显眼的主操作（带 `Ctrl+Enter`），并让语句框按元数据补全表名、列名和关键字，补全逻辑全部是纯函数。

**Architecture:** 表名从 Host 直接读磁盘缓存（新路由 `GET /sql/catalog`，不连库、不经 Python）；列名复用已有的 `GET /schema?datasource=&table=`，只对语句里**已解析**的表按需现场取一次，结果缓存在 `MainPanel` 的 state 里。`SqlPanel` 保持无状态纯展示，只把「光标在哪、按了什么键」报上去；全部判断落在五个纯函数上，进 `__test` 导出块，用 `dev/render.test.mjs` 直接调用。

**Tech Stack:** 原生 ES 模块（`client.parts/*.js` 由 `node dev/build-client.mjs` 拼成 `client.js`）、React 19（无 JSX，`h(...)`）、Node 22（`node:fs/promises`、`node:http`）、Node 内建测试脚本（不是 vitest）。

**Spec:** `docs/superpowers/specs/2026-12-14-sql-statement-completion-design.md`

## Global Constraints

- `client.parts/*.js` 改完必须跑 `node dev/build-client.mjs`；`client.js` 是生成物，**永不手改**。`npm test` 第一行就是 `--check`，stale 的 `client.js` 会让整个测试直接失败。
- `dev/render.test.mjs:10` 读的是构建产物 `client.js`，不是 parts。改完不重建，测试看不到改动。
- `dev/i18n.test.mjs` 的规则：新键必须在 en / zh 两边都在；必须有一处字面 `t('key')` 调用（正则只认 `t(`，不认 `tr(`）；不得有死键（定义了没人用会 FAIL）。
- 提交用显式 `git add <files>`，禁止 `git add -A`。
- `SqlPanel`（`client.parts/app.js:978`）必须保持无状态：不能用 `useState`、`useEffect`、`useRef`。`dev/render.test.mjs:3817+` 靠这一点用两个 prop 把它渲染到任意状态。
- 补全的**输入不触发任何网络请求**。请求只由 `MainPanel` 的 effect 发，且只在「勾选集合变化」和「作用域里出现了缓存里没有列的表」时发。
- 新文案一律走 `client.parts/dict.js`，代码里不许出现中文字面量（`dev/i18n.test.mjs:54-61` 会扫）。

## Review Focus

这五类输入 spec 没有逐条写，但一个真用它的人第一次就会碰上，每条都在下面某个 task 里钉了测试：

1. **中文输入法**：用拼音打 `stock_move` 时，候选框里的 `Enter` 是「上屏」，不是「接受补全」。`event.isComposing === true` 时语句框必须完全不接管按键——否则中文用户每打一个字就吃进一个表名。（Task 5）
2. **`Ctrl+Enter` 与下拉同时成立**：下拉打开、高亮在某一列上，此时按 `Ctrl+Enter` 要**执行语句**，不是接受那一列。（Task 5）
3. **`sm.` 之后接受列**：结果必须是 `sm.id`，绝不能是 `sm.sm.id`。替换区间只覆盖点之后那截，`insert` 也不带限定符。（Task 4、Task 5）
4. **正在打的词不是表**：`from stock_` 里那个 `stock_` 匹配了 `from` 正则，但不在目录里，**一个列请求都不能发**。（Task 3、Task 6）
5. **注释和字符串里的 `from`**：`select 'from customer' as x` 和 `-- from customer` 不能被当成作用域里的表。（Task 3）

---

### Task 1: 执行按钮成为主操作，并支持 `Ctrl+Enter`

**Files:**
- Modify: `client.parts/app.js:1312-1326`（执行按钮那一段）、`client.parts/app.js:1265-1272`（`textarea`）
- Modify: `client.parts/style.js:289`（紧跟 `.dbmcp-btn.is-small` 之后插入）
- Modify: `client.parts/dict.js:630` 附近（en）、`:1521` 附近（zh）
- Test: `dev/render.test.mjs:3845` 起（`plain` 那一段）
- Modify: `docs/guide.md:383-405`、`docs/guide.zh.md:211-217`

**Interfaces:**
- Consumes: 无
- Produces: CSS 类 `.dbmcp-sql-run`、`.dbmcp-kbd`；字典键 `sql.runKey`、`sql.runKeyHint`；`SqlPanel` 的 `textarea` 新增 `onKeyDown`，其中 `(event.ctrlKey || event.metaKey) && event.key === 'Enter'` 调 `onRun()`（`onRun` 已有）

- [ ] **Step 1: 写失败的测试**

在 `dev/render.test.mjs` 的 `plain` 段（`:3845` 的 `if (plain) {` 之后、`:3849` 那条 `sql page: run button` 后面）追加：

```js
    /* The one control that runs a statement used to be the same size and weight
       as the two fold switches beside it, so the row read as three peer buttons
       and only one of them did anything. It is the page's primary action, so it
       is drawn as one: bigger than the switches, and it says how to run without
       clicking. */
    const runButton = collect(plain, (node) => node.type === 'button' && texts(node).includes('sql.run'))[0]
    check(
      'sql page: the run button is the primary action, not a small one',
      runButton && /dbmcp-btn/.test(String(runButton.props.className)) &&
        /is-primary/.test(String(runButton.props.className)) &&
        !/is-small/.test(String(runButton.props.className)),
      String((runButton || { props: {} }).props.className),
    )
    check(
      'sql page: the run button carries its own class',
      runButton && /dbmcp-sql-run/.test(String(runButton.props.className)),
      String((runButton || { props: {} }).props.className),
    )
    check(
      'sql page: the run button says how to run without it',
      collect(runButton, (node) => node.type === 'kbd').length === 1 &&
        texts(runButton).includes('sql.runKey'),
      texts(runButton).join('|'),
    )
    /* Ctrl+Enter in the box runs, so a reader who is typing never has to leave
       the keyboard. The box owns no other key yet; Task 5 adds the completion
       keys, and this check must keep passing after it does. */
    check(
      'sql page: Ctrl+Enter in the statement box runs the statement',
      /onKeyDown: \(event\) =>/.test(String((boxes[0] || { props: {} }).props.onKeyDown)) &&
        /event\.ctrlKey \|\| event\.metaKey/.test(String((boxes[0] || { props: {} }).props.onKeyDown)) &&
        /onRun\(\)/.test(String((boxes[0] || { props: {} }).props.onKeyDown)),
    )
```

再在文件末尾之前（找 `console.log` 汇总那一段之前）加一条样式断言。`render.test.mjs` 目前只读了 `client.js`（`:10`）和 `src/host.js`（`:11`），没有读 `style.js` 的变量，所以在文件顶部 `:11` 之后加两行：

```js
const styleSource = fs.readFileSync(path.join(here, '..', 'client.parts', 'style.js'), 'utf8')
```

然后在 SQL 段末尾加：

```js
check(
  'sql page: the run button is drawn bigger than the fold switches',
  /\.dbmcp-sql-run \{/.test(styleSource) &&
    /\.dbmcp-sql-run \{[^}]*font-size: 14px/.test(styleSource) &&
    /\.dbmcp-sql-run \{[^}]*padding: 9px 18px/.test(styleSource),
)
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node dev/build-client.mjs && node dev/render.test.mjs`
Expected: FAIL，四条 `sql page: ...` 断言里至少三条不过（`runButton` 是 undefined 或 className 含 `is-small`），`styleSource` 那条因 `.dbmcp-sql-run` 不存在而失败。

- [ ] **Step 3: 改按钮**

`client.parts/app.js:1312-1326` 换成：

```js
        h(
          'div',
          { className: 'dbmcp-inline' },
          h(
            'button',
            {
              type: 'button',
              className: 'dbmcp-btn is-primary dbmcp-sql-run',
              title: t('sql.runKeyHint'),
              disabled: busy || ticked.length === 0,
              onClick: () => onRun(),
            },
            h('span', null, busy ? t('sql.running') : t('sql.run')),
            h('kbd', { className: 'dbmcp-kbd' }, t('sql.runKey')),
          ),
          ...cardFoldButtons(),
        ),
```

理由：`is-small` 把按钮压到 12px/`3px 9px`，和旁边两个 `is-small is-plain` 折叠开关同重；去掉它之后由 `.dbmcp-sql-run` 决定尺寸，`is-primary` 的填充色不动（`style.js:265-266` 的注释写明它是全页唯一填充控件）。

- [ ] **Step 4: 加样式**

`client.parts/style.js` 在 `.dbmcp-btn.is-small { ... }` 块（`:285-289`）**之后**插入：

```css
      /* The statement's run control is the page's primary action, so it is drawn
         at the size of an action rather than of a toolbar switch. The key hint
         rides inside it: a reader who never clicks it still learns Ctrl+Enter. */
      .dbmcp-sql-run {
        font-size: 14px;
        padding: 9px 18px;
        border-radius: 9px;
        font-weight: 600;
        display: inline-flex;
        align-items: center;
        gap: 8px;
      }
      .dbmcp-kbd {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 11px;
        font-weight: 400;
        padding: 1px 6px;
        border-radius: 5px;
        border: 1px solid color-mix(in srgb, currentColor 35%, transparent);
        opacity: 0.75;
      }
```

- [ ] **Step 5: 语句框接 `Ctrl+Enter`**

`client.parts/app.js:1265-1272` 的 `textarea` 加一个 prop（其它不动）：

```js
            onKeyDown: (event) => {
              /* Ctrl+Enter runs without leaving the box. A statement is multi-line,
                 so bare Enter must keep inserting a newline. */
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                event.preventDefault()
                onRun()
              }
            },
```

- [ ] **Step 6: 加两个字典键**

`client.parts/dict.js` 英文块（`'sql.run'` 之后，`:630`）：

```js
        'sql.runKey': 'Ctrl+Enter',
        'sql.runKeyHint': 'Run with Ctrl+Enter',
```

中文块（`'sql.run'` 之后，`:1521`）：

```js
        'sql.runKey': 'Ctrl+Enter',
        'sql.runKeyHint': '按 Ctrl+Enter 直接执行',
```

快捷键名两边同值，不翻译。

- [ ] **Step 7: 跑测试确认通过**

Run: `node dev/build-client.mjs && node dev/render.test.mjs`
Expected: PASS，`render.test: N/N passed`，且 i18n 不报死键。

Run: `node dev/i18n.test.mjs`
Expected: PASS。

- [ ] **Step 8: 改文档**

`docs/guide.md:404-405` 那段（"press **Run on the ticked sources**"）改成同时说快捷键与主操作身份；`docs/guide.zh.md:213` 同样改。措辞示例（英文）：

```
press **Run on the ticked sources** — the page's one filled control — or press
`Ctrl+Enter` inside the box, which runs the same statement without leaving the
keyboard.
```

- [ ] **Step 9: 提交**

```bash
node dev/build-client.mjs
git add client.parts/app.js client.parts/style.js client.parts/dict.js client.js dev/render.test.mjs docs/guide.md docs/guide.zh.md
git commit -m "panel: the run button becomes the page's main action, with Ctrl+Enter"
```

---

### Task 2: Host 路由 `GET /sql/catalog`

**Files:**
- Modify: `src/host.js`（新函数 `readCatalog` 放在 `inspectSchema`（`:5337`）之前；新路由放在 `if (route === "/schema")`（`:6012`）之前；`__test` 块（`:6712`）加导出）
- Test: `dev/p5.test.mjs`（新段落放在 `/schema` 相关检查之后）

**Interfaces:**
- Consumes: `dir`（`createHost` 的运行时目录，`:2228`）、`readJson`（`:463`，返回 `{missing, value, error}`）、`readdir`、`trimmed`（`:391`）、`sendJson`（`:2154`）
- Produces: `GET /plugins/db-mcp/api/sql/catalog?datasources=a,b` →
  `{ ok: true, sources: { "<id>": { tables: [{ name, columns: { "<col>": "<type>" } }], truncated: false, missing: false } } }`
  - 400：`{ ok: false, error: "datasources is required" }`（参数空/全是空串）
  - 400：`{ ok: false, error: "datasources: at most 16 sources" }`（超过 16 个 id）
  - 每个源的表按 `name` 升序；同源多文件（`<id>.json` 与 `<id>__<schema>.json`）合并，重名表的 `columns` 取并集，同一列先到者胜
  - 单源超过 2000 张表时截断并置 `truncated: true`
  - 该源一个缓存文件都没有时 `{ tables: [], truncated: false, missing: true }`
  - `__test.readCatalog` 导出，签名 `readCatalog(ids)` → `Promise<{ sources }>`

- [ ] **Step 1: 写失败的测试**

`dev/p5.test.mjs` 末尾之前追加（它已经有 `dir`、`get`、`check`）：

```js
/* ---- the SQL page's table-name completion ---------------------------------- */
await mkdir(join(dir, 'catalog'), { recursive: true })
await writeFile(
  join(dir, 'catalog', 'alpha.json'),
  JSON.stringify({
    tables: {
      customer: { columns: { id: 'bigint', name: 'text' }, readAt: '2026-12-01T00:00:00.000Z' },
      orders: { columns: {}, readAt: '2026-12-01T00:00:00.000Z' },
    },
    savedAt: '2026-12-01T00:00:00.000Z',
  }),
)
/* A second file for the same source is what a schema-wide listing writes. The
   two must merge: a reader who typed `customer` does not care which file it
   came from. */
await writeFile(
  join(dir, 'catalog', 'alpha__sales.json'),
  JSON.stringify({
    tables: {
      customer: { columns: { id: 'bigint', region: 'text' } },
      invoice: { columns: { id: 'bigint' } },
    },
  }),
)

const catalog = await get('/sql/catalog?datasources=alpha,beta')
check('sql catalog: the route answers', catalog.status === 200 && catalog.body.ok === true, String(catalog.status))
const alpha = (catalog.body.sources || {}).alpha || {}
check(
  'sql catalog: both files of one source merge into one list',
  alpha.tables && alpha.tables.map((entry) => entry.name).join(',') === 'customer,invoice,orders',
  JSON.stringify((alpha.tables || []).map((entry) => entry.name)),
)
const merged = (alpha.tables || []).find((entry) => entry.name === 'customer') || {}
check(
  'sql catalog: a column known to either file survives',
  merged.columns && merged.columns.id === 'bigint' && merged.columns.region === 'text' && merged.columns.name === 'text',
  JSON.stringify(merged.columns),
)
const beta = (catalog.body.sources || {}).beta || {}
check('sql catalog: a source with no cache says so', beta.missing === true && (beta.tables || []).length === 0, JSON.stringify(beta))
check('sql catalog: nothing is truncated here', alpha.truncated === false, String(alpha.truncated))

const noArgs = await get('/sql/catalog')
check('sql catalog: no datasources is a 400', noArgs.status === 400 && noArgs.body.ok === false, String(noArgs.status))
const tooMany = await get('/sql/catalog?datasources=' + Array.from({ length: 17 }, (_, at) => `s${at}`).join(','))
check('sql catalog: seventeen sources is a 400', tooMany.status === 400, String(tooMany.status))

/* The cap is what keeps a 1026-table catalogue from arriving whole on every
   page load; a truncated list must say it is truncated. */
const wide = { tables: {} }
for (let at = 0; at < 2001; at += 1) wide.tables[`t${String(at).padStart(4, '0')}`] = { columns: {} }
await writeFile(join(dir, 'catalog', 'wide.json'), JSON.stringify(wide))
const capped = await get('/sql/catalog?datasources=wide')
const cappedWide = (capped.body.sources || {}).wide || {}
check(
  'sql catalog: two thousand tables is the cap, and it is announced',
  (cappedWide.tables || []).length === 2000 && cappedWide.truncated === true,
  `${(cappedWide.tables || []).length} truncated=${cappedWide.truncated}`,
)
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node dev/p5.test.mjs`
Expected: FAIL —— `sql catalog: the route answers` 拿到 404（路由不存在），`catalog.body.sources` 是 undefined，后面几条连带失败。

- [ ] **Step 3: 实现 `readCatalog`**

`src/host.js`，放在 `inspectSchema` 函数之前：

```js
  /* The SQL page's completion needs table names, and the names it can use are
     already on disk: every `list_tables` and every `describe_table` leaves a
     `catalog/<id>.json` behind. Reading those files is the difference between a
     completion that answers instantly and one that opens a database connection
     per keystroke, so this route touches no database, no Python child and no
     network — it lists one directory and parses what is in it.

     The file naming is `server/store.py`'s (`<id>.json` plus one
     `<id>__<schema>.json` per schema). It is deliberately NOT re-derived here:
     the directory is listed and matched, so a change to that rule cannot make
     the two disagree. */
  const CATALOG_TABLE_CAP = 2000;
  async function readCatalog(ids) {
    const catalogDir = join(dir, "catalog");
    let names = [];
    try {
      names = await readdir(catalogDir);
    } catch {
      names = [];
    }
    const sources = {};
    for (const id of ids) {
      const own = names.filter(
        (name) => name === `${id}.json` || name.startsWith(`${id}__`),
      );
      const byName = new Map();
      for (const name of own) {
        const read = await readJson(join(catalogDir, name));
        const tables =
          read.value && read.value.tables && typeof read.value.tables === "object"
            ? read.value.tables
            : {};
        for (const [table, entry] of Object.entries(tables)) {
          const columns =
            entry && entry.columns && typeof entry.columns === "object"
              ? entry.columns
              : {};
          const held = byName.get(table) || {};
          byName.set(table, { ...columns, ...held });
        }
      }
      const all = [...byName.keys()].sort();
      const kept = all.slice(0, CATALOG_TABLE_CAP);
      sources[id] = {
        tables: kept.map((table) => ({ name: table, columns: byName.get(table) })),
        truncated: all.length > CATALOG_TABLE_CAP,
        missing: own.length === 0,
      };
    }
    return { sources };
  }
```

`{ ...columns, ...held }` 让先读到的文件胜出：`held` 在后覆盖，所以第一份文件里已有的列不会被后一份改写。

- [ ] **Step 4: 加路由**

`src/host.js`，放在 `if (route === "/schema")`（`:6012`）**之前**：

```js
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
            });
          if (ids.length > 16)
            return sendJson(response, 400, {
              ok: false,
              error: "datasources: at most 16 sources",
            });
          return sendJson(response, 200, { ok: true, ...(await readCatalog(ids)) });
        }
```

16 是 `server/aggregate.py` 的 `MAX_FANOUT`：补全不该比执行本身能碰的源更多。

- [ ] **Step 5: 导出 `__test`**

`src/host.js:6749` 的 `sqlArgsOf,` 之后加一行：

```js
      readCatalog,
```

- [ ] **Step 6: 跑测试确认通过**

Run: `node dev/p5.test.mjs`
Expected: PASS，`sql catalog:` 开头全部 `ok`。

- [ ] **Step 7: 提交**

```bash
git add src/host.js dev/p5.test.mjs
git commit -m "host: serve the SQL page's table names from the catalog cache"
```

---

### Task 3: `sqlWordAt`、`sqlScope`、`sqlResolvable`

**Files:**
- Modify: `client.parts/app.js`（三个纯函数放在 `sqlRowCap`（`:947`）之后、`SqlPanel`（`:978`）之前；`__test` 块（`:11911`）加导出）
- Test: `dev/render.test.mjs`（新段落放在 `sqlVisible` 相关检查之后）

**Interfaces:**
- Consumes: 无
- Produces:
  - `sqlWordAt(text, caret) -> { word, start, end, qualifier }`
    - `word`：`text` 中 `[start, caret)` 这段（正在打的**前缀**，不是整词）
    - `start`：从 `caret` 往回扫 `[A-Za-z0-9_$]` 停下的位置
    - `end`：从 `caret` 往前扫同类字符停下的位置（光标在词中间时 `end > caret`，接受补全要吃掉后面那截）
    - `qualifier`：`text[start-1] === '.'` 时，从 `start-1` 再往回扫出的标识符；否则 `''`
  - `sqlScope(text) -> [{ name, alias }]`（原始匹配，不过目录）
    - 先剥掉注释（`--` 到行尾、`/* */`）和字符串字面量（`'…'`、`"…"` 只在不成对时当标识符引号），再扫 `\b(from|join)\s+([A-Za-z0-9_$."]+)(?:\s+(?:as\s+)?([A-Za-z0-9_$]+))?`
    - `name`：去掉两侧双引号；含 `.` 时取最后一段（`public.customer` → `customer`）
    - `alias`：捕获到的别名，若命中关键字黑名单则为 `''`
  - `sqlResolvable(scope, catalog) -> [{ name, alias, sources: [id] }]`
    - `catalog` 形状即 Task 2 路由的返回体：`{ sources: { "<id>": { tables: [{ name, columns }] } } }`
    - 大小写不敏感比对；`sources` 按 `catalog` 的键顺序；不在任何源里的表被丢掉；`catalog` 为空返回 `[]`
  - `SQL_KEYWORDS: string[]`（Task 4 用）

- [ ] **Step 1: 写失败的测试**

`dev/render.test.mjs`，在 SQL 段里（`sqlVisible` 的检查之后、`SqlPanel` 的 `plain` 之前都可以）追加：

```js
/* ---- the completion's judgement, as pure functions ------------------------- */
const { sqlWordAt, sqlScope, sqlResolvable } = mod.__test

check(
  'sql completion: the word is the prefix being typed',
  JSON.stringify(sqlWordAt('select * from stock_mo', 22)) ===
    JSON.stringify({ word: 'stock_mo', start: 14, end: 22, qualifier: '' }),
  JSON.stringify(sqlWordAt('select * from stock_mo', 22)),
)
check(
  'sql completion: a caret inside a word still replaces the whole word',
  sqlWordAt('select sel from t', 10).word === 'sel' && sqlWordAt('select sel from t', 10).end === 10,
  JSON.stringify(sqlWordAt('select sel from t', 10)),
)
check(
  'sql completion: an alias dot is reported as the qualifier',
  JSON.stringify(sqlWordAt('from stock_move sm where sm.id', 30)) ===
    JSON.stringify({ word: 'id', start: 28, end: 30, qualifier: 'sm' }),
  JSON.stringify(sqlWordAt('from stock_move sm where sm.id', 30)),
)
check(
  'sql completion: a dot with nothing after it is an empty word',
  sqlWordAt('from stock_move sm where sm.', 28).word === '' &&
    sqlWordAt('from stock_move sm where sm.', 28).start === 28 &&
    sqlWordAt('from stock_move sm where sm.', 28).qualifier === 'sm',
  JSON.stringify(sqlWordAt('from stock_move sm where sm.', 28)),
)

check(
  'sql completion: from and join both open a table',
  JSON.stringify(sqlScope('select * from a join b on a.id = b.id')) ===
    JSON.stringify([
      { name: 'a', alias: '' },
      { name: 'b', alias: '' },
    ]),
  JSON.stringify(sqlScope('select * from a join b on a.id = b.id')),
)
check(
  'sql completion: an alias is read, and a keyword is not one',
  JSON.stringify(sqlScope('select * from stock_move sm join other o on 1 = 1')) ===
    JSON.stringify([
      { name: 'stock_move', alias: 'sm' },
      { name: 'other', alias: 'o' },
    ]),
  JSON.stringify(sqlScope('select * from stock_move sm join other o on 1 = 1')),
)
check(
  'sql completion: `from a join b` does not make join an alias',
  sqlScope('from a join b').every((entry) => entry.alias === ''),
  JSON.stringify(sqlScope('from a join b')),
)
/* A comment and a string are not a table. This is the one way a hand-rolled
   scope scanner lies, and it lies silently: `select 'from customer'` would
   offer customer's columns in a statement that never mentions it. */
check(
  'sql completion: a table named in a comment or a string is not in scope',
  sqlScope("select 'from customer' as x -- from orders\nfrom real_table").length === 1 &&
    sqlScope("select 'from customer' as x -- from orders\nfrom real_table")[0].name === 'real_table',
  JSON.stringify(sqlScope("select 'from customer' as x -- from orders\nfrom real_table")),
)
check(
  'sql completion: a schema-qualified name keeps only the table',
  sqlScope('select * from public.customer').length === 1 &&
    sqlScope('select * from public.customer')[0].name === 'customer',
  JSON.stringify(sqlScope('select * from public.customer')),
)

const scopeCatalog = {
  sources: {
    'shard-a': { tables: [{ name: 'stock_move', columns: { id: 'bigint' } }, { name: 'Customer', columns: {} }] },
    'shard-b': { tables: [{ name: 'stock_move', columns: {} }] },
  },
}
check(
  'sql completion: a table in two sources names both',
  JSON.stringify(sqlResolvable(sqlScope('from stock_move'), scopeCatalog)) ===
    JSON.stringify([{ name: 'stock_move', alias: '', sources: ['shard-a', 'shard-b'] }]),
  JSON.stringify(sqlResolvable(sqlScope('from stock_move'), scopeCatalog)),
)
/* `from stock_` is a half-typed word, not a table. Resolving it would fetch
   columns for a table that does not exist, once per keystroke. */
check(
  'sql completion: a half-typed name is not a table',
  sqlResolvable(sqlScope('from stock_'), scopeCatalog).length === 0,
  JSON.stringify(sqlResolvable(sqlScope('from stock_'), scopeCatalog)),
)
check(
  'sql completion: matching a table name ignores case',
  sqlResolvable(sqlScope('from customer'), scopeCatalog).length === 1,
  JSON.stringify(sqlResolvable(sqlScope('from customer'), scopeCatalog)),
)
check(
  'sql completion: no catalog resolves nothing',
  sqlResolvable(sqlScope('from stock_move'), null).length === 0,
  JSON.stringify(sqlResolvable(sqlScope('from stock_move'), null)),
)
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node dev/build-client.mjs && node dev/render.test.mjs`
Expected: FAIL —— `sqlWordAt` 等是 `undefined`，调用即抛，脚本报 `sql completion: ...` 若干条失败。

- [ ] **Step 3: 实现三个函数**

`client.parts/app.js`，在 `sqlRowCap` 之后：

```js
    /* The word the caret sits in, and what it is qualified by.
       `word` is only the part before the caret — that is what is being typed and
       what a candidate is matched against — while `end` runs on to the end of the
       word, because accepting a completion while the caret sits mid-word has to
       replace the whole word or the tail survives (`sel|ect` → `selectect`).
       `qualifier` is the identifier before a dot, and the replacement range
       deliberately starts after that dot: replacing `sm.` with `sm.id` would
       turn `sm.` into `sm.sm.id`. */
    function sqlWordAt(text, caret) {
      const source = String(text === null || text === undefined ? '' : text)
      const at = Math.max(0, Math.min(source.length, Number(caret) || 0))
      const wordChar = /[A-Za-z0-9_$]/
      let start = at
      while (start > 0 && wordChar.test(source[start - 1])) start -= 1
      let end = at
      while (end < source.length && wordChar.test(source[end])) end += 1
      let qualifier = ''
      if (start > 0 && source[start - 1] === '.') {
        let from = start - 1
        while (from > 0 && wordChar.test(source[from - 1])) from -= 1
        qualifier = source.slice(from, start - 1)
      }
      return { word: source.slice(start, at), start, end, qualifier }
    }

    /* `from a join b` — but not a table named in a comment or in a string. A
       hand-rolled scanner has no parser to tell it those apart, so the text is
       blanked first: every comment and every quoted run becomes spaces, which
       keeps every offset the same while making its contents unmatchable. */
    function sqlBlankLiterals(text) {
      const source = String(text || '')
      let out = ''
      let at = 0
      while (at < source.length) {
        const rest = source.slice(at)
        if (rest.startsWith('--')) {
          const line = source.indexOf('\n', at)
          const stop = line < 0 ? source.length : line
          out += ' '.repeat(stop - at)
          at = stop
          continue
        }
        if (rest.startsWith('/*')) {
          const close = source.indexOf('*/', at + 2)
          const stop = close < 0 ? source.length : close + 2
          out += ' '.repeat(stop - at)
          at = stop
          continue
        }
        if (source[at] === "'") {
          let stop = at + 1
          while (stop < source.length && source[stop] !== "'") stop += 1
          stop = Math.min(source.length, stop + 1)
          out += ' '.repeat(stop - at)
          at = stop
          continue
        }
        out += source[at]
        at += 1
      }
      return out
    }

    /* Which tables the statement names, as written. Nothing here is checked
       against a catalogue: `from stock_` is a half-typed word and must not
       become a table, and only `sqlResolvable` can tell the difference. */
    const SQL_NOT_AN_ALIAS = new Set(
      (
        'where on group order having limit offset join inner left right full cross union set values using ' +
        'and or not as by asc desc then else end when case from select insert update delete'
      ).split(' '),
    )
    /* The same words, as a negative lookahead inside the pattern. Filtering the
       alias afterwards is too late: a `from a join b` would match once as
       `a` plus alias `join`, swallow the word that opens the next table, and
       never see `b` at all. */
    const SQL_ALIAS_STOP = '(?!' + Array.from(SQL_NOT_AN_ALIAS).join('|') + '\\b)'
    function sqlScope(text) {
      const blanked = sqlBlankLiterals(text)
      const pattern = new RegExp(
        '\\b(from|join)\\s+([A-Za-z0-9_$."]+)(?:\\s+(?:as\\s+)?' + SQL_ALIAS_STOP + '([A-Za-z0-9_$]+))?',
        'gi',
      )
      const found = []
      let match = pattern.exec(blanked)
      while (match) {
        const raw = String(match[2] || '').replace(/"/g, '')
        const name = raw.includes('.') ? raw.slice(raw.lastIndexOf('.') + 1) : raw
        const alias = String(match[3] || '')
        found.push({ name, alias: SQL_NOT_AN_ALIAS.has(alias.toLowerCase()) ? '' : alias })
        match = pattern.exec(blanked)
      }
      return found
    }

    /* The same list, minus everything the catalogue has never heard of. This is
       the gate that keeps a half-typed word from becoming a column request, so
       it runs before any fetch rather than inside one. */
    function sqlResolvable(scope, catalog) {
      const sources = catalog && catalog.sources && typeof catalog.sources === 'object' ? catalog.sources : {}
      const ids = Object.keys(sources)
      if (!ids.length) return []
      const out = []
      for (const entry of Array.isArray(scope) ? scope : []) {
        const wanted = String(entry.name || '').toLowerCase()
        if (!wanted) continue
        const holding = ids.filter((id) => {
          const tables = sources[id] && Array.isArray(sources[id].tables) ? sources[id].tables : []
          return tables.some((table) => String((table && table.name) || '').toLowerCase() === wanted)
        })
        if (!holding.length) continue
        const spelled = (() => {
          for (const id of holding) {
            const tables = sources[id].tables || []
            const hit = tables.find((table) => String((table && table.name) || '').toLowerCase() === wanted)
            if (hit) return String(hit.name)
          }
          return entry.name
        })()
        const known = out.find((item) => item.name === spelled)
        if (known) {
          for (const id of holding) if (!known.sources.includes(id)) known.sources.push(id)
          continue
        }
        out.push({ name: spelled, alias: entry.alias || '', sources: holding.slice() })
      }
      return out
    }
```

- [ ] **Step 4: 导出 `__test`**

`client.parts/app.js:11911` 的 `__test` 块里，`sqlRowCap` 附近加：

```js
      sqlWordAt,
      sqlScope,
      sqlResolvable,
      sqlBlankLiterals,
```

- [ ] **Step 5: 跑测试确认通过**

Run: `node dev/build-client.mjs && node dev/render.test.mjs`
Expected: PASS，`sql completion:` 开头全部通过。

- [ ] **Step 6: 提交**

```bash
git add client.parts/app.js client.js dev/render.test.mjs
git commit -m "panel: read the statement's word, tables and aliases as pure functions"
```

---

### Task 4: `sqlRank` 与 `sqlSuggest`

**Files:**
- Modify: `client.parts/app.js`（紧接 Task 3 的三个函数之后；`__test` 加导出）
- Test: `dev/render.test.mjs`（紧接 Task 3 的段落之后）

**Interfaces:**
- Consumes: `sqlWordAt`、`sqlScope`、`sqlResolvable`（Task 3）、`catalog`（Task 2 的形状）、`columns` 缓存
- Produces:
  - `sqlRank(needle, name) -> number | null`：`0` 前缀命中、`1` 子串命中、`null` 不命中；大小写不敏感
  - `sqlSuggest({ text, caret, catalog, columns, forced }) -> { open, items, notes, needs }`
    - `columns`：`{ "<source>\u0000<table>": { columns: {col:type} } | { loading: true } | { error: "…" } }`
    - `item`：`{ kind: 'table' | 'column' | 'keyword', name, detail, insert, start, end }`
    - `note`：`{ kind: 'loading' | 'error' | 'cold' | 'truncated', source, table }`
    - `need`：`{ source, table }` —— 磁盘缓存没有、状态里也没有的表，等 `MainPanel` 去取
    - `open`：`items.length > 0 || notes.length > 0` 且触发条件成立（见 Step 3）
    - 上限 12 条，按 `sqlRank` 升序、再按 `name` 升序
  - `SQL_KEYWORDS: string[]`

- [ ] **Step 1: 写失败的测试**

```js
const { sqlRank, sqlSuggest, SQL_KEYWORDS } = mod.__test

check('sql completion: a prefix outranks a substring', sqlRank('st', 'stock_move') === 0 && sqlRank('ock', 'stock_move') === 1)
check('sql completion: no hit is null', sqlRank('zzz', 'stock_move') === null)
check('sql completion: matching ignores case', sqlRank('ST', 'stock_move') === 0 && sqlRank('st', 'STOCK_MOVE') === 0)

const suggestCatalog = {
  sources: {
    'shard-a': { tables: [{ name: 'stock_move', columns: { id: 'bigint', sku: 'text' } }, { name: 'customer', columns: {} }] },
    'shard-b': { tables: [{ name: 'stock_move', columns: {} }] },
  },
}
/* A half-typed table name offers the table and nothing else, and asks for no
   columns at all: the word is not a table yet. */
const typing = sqlSuggest({ text: 'select * from stock_', caret: 20, catalog: suggestCatalog, columns: {} })
check(
  'sql completion: a half-typed name offers the table',
  typing.items.length === 1 && typing.items[0].kind === 'table' && typing.items[0].name === 'stock_move',
  JSON.stringify(typing.items),
)
check(
  'sql completion: a half-typed name asks for no columns',
  typing.needs.length === 0,
  JSON.stringify(typing.needs),
)
check(
  'sql completion: a table says which sources hold it',
  typing.items[0].detail === 'shard-a, shard-b',
  typing.items[0].detail,
)
/* The column case the whole feature exists for. `sm.` narrows to one table, and
   the answer replaces only what follows the dot. */
const dotted = sqlSuggest({
  text: 'select * from stock_move sm where sm.',
  caret: 37,
  catalog: suggestCatalog,
  columns: {},
})
check(
  'sql completion: an alias dot offers that table\u2019s columns',
  dotted.items.length === 2 && dotted.items.every((item) => item.kind === 'column'),
  JSON.stringify(dotted.items.map((item) => item.name)),
)
check(
  'sql completion: a column after a dot inserts without the alias',
  dotted.items.every((item) => item.insert === item.name && item.start === 37 && item.end === 37),
  JSON.stringify(dotted.items.map((item) => item.insert)),
)
check(
  'sql completion: a column carries its type',
  dotted.items.some((item) => item.name === 'id' && item.detail === 'bigint'),
  JSON.stringify(dotted.items.map((item) => `${item.name}:${item.detail}`)),
)
/* No alias, no dot: the column is written with its table's alias so the
   statement stays valid once two tables are joined. */
const bare = sqlSuggest({ text: 'select * from stock_move where ', caret: 31, catalog: suggestCatalog, columns: {} })
check(
  'sql completion: a bare column is qualified by its alias',
  bare.items.some((item) => item.kind === 'column' && item.name === 'id' && item.insert === 'id'),
  JSON.stringify(bare.items.map((item) => item.insert)),
)
check(
  'sql completion: after a table, keywords come too',
  bare.items.some((item) => item.kind === 'keyword'),
  JSON.stringify(bare.items.map((item) => item.kind)),
)
check(
  'sql completion: after a table, no table names are offered',
  !bare.items.some((item) => item.kind === 'table'),
  JSON.stringify(bare.items.map((item) => item.kind)),
)
/* A table whose columns are on disk needs no request; one whose columns are
   nowhere is requested exactly once, and says so while it waits. */
const cold = sqlSuggest({ text: 'select * from customer where ', caret: 29, catalog: suggestCatalog, columns: {} })
check(
  'sql completion: a table with no columns is asked for',
  cold.needs.length === 1 && cold.needs[0].source === 'shard-a' && cold.needs[0].table === 'customer',
  JSON.stringify(cold.needs),
)
const waiting = sqlSuggest({
  text: 'select * from customer where ',
  caret: 29,
  catalog: suggestCatalog,
  columns: { 'shard-a\u0000customer': { loading: true } },
})
check(
  'sql completion: a table being read is not asked for twice',
  waiting.needs.length === 0,
  JSON.stringify(waiting.needs),
)
check(
  'sql completion: a table being read says it is being read',
  waiting.notes.length === 1 && waiting.notes[0].kind === 'loading' && waiting.notes[0].table === 'customer',
  JSON.stringify(waiting.notes),
)
const broken = sqlSuggest({
  text: 'select * from customer where ',
  caret: 29,
  catalog: suggestCatalog,
  columns: { 'shard-a\u0000customer': { error: 'connection refused' } },
})
check(
  'sql completion: a failed read is a note, not silence',
  broken.notes.length === 1 && broken.notes[0].kind === 'error' && broken.notes[0].source === 'shard-a',
  JSON.stringify(broken.notes),
)
check('sql completion: a failed read is not retried on its own', broken.needs.length === 0, JSON.stringify(broken.needs))
/* Nothing typed, nothing in scope: the reader gets the vocabulary. */
const empty = sqlSuggest({ text: '', caret: 0, catalog: suggestCatalog, columns: {} })
check('sql completion: an empty box stays shut', empty.open === false, JSON.stringify(empty.items))
const forced = sqlSuggest({ text: '', caret: 0, catalog: suggestCatalog, columns: {}, forced: true })
check(
  'sql completion: Ctrl+Space opens it on an empty box',
  forced.open === true && forced.items.some((item) => item.kind === 'keyword') && forced.items.some((item) => item.kind === 'table'),
  JSON.stringify(forced.items.map((item) => item.kind)),
)
check(
  'sql completion: the list is capped at twelve',
  sqlSuggest({ text: 'select * from stock_move where i', caret: 32, catalog: suggestCatalog, columns: {}, forced: true }).items.length <= 12,
)
check('sql completion: the keyword list is not empty', SQL_KEYWORDS.length > 20, String(SQL_KEYWORDS.length))
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node dev/build-client.mjs && node dev/render.test.mjs`
Expected: FAIL —— `sqlSuggest` 未定义。

- [ ] **Step 3: 实现**

```js
    /* The vocabulary a bare statement needs. Not every SQL word — a list nobody
       reads is worse than none — but enough that `select`/`from`/`where` never
       have to be spelled from memory. */
    const SQL_KEYWORDS = [
      'select', 'from', 'where', 'group by', 'order by', 'having', 'limit', 'offset',
      'join', 'inner join', 'left join', 'right join', 'full join', 'cross join', 'on', 'using',
      'as', 'and', 'or', 'not', 'null', 'is', 'in', 'like', 'between', 'distinct',
      'count', 'sum', 'avg', 'min', 'max', 'coalesce', 'cast',
      'union', 'union all', 'insert into', 'update', 'set', 'delete from', 'values',
      'case', 'when', 'then', 'else', 'end', 'asc', 'desc',
    ]

    function sqlRank(needle, name) {
      const wanted = String(needle || '').toLowerCase()
      const haystack = String(name || '').toLowerCase()
      if (!wanted) return 0
      if (haystack.startsWith(wanted)) return 0
      if (haystack.includes(wanted)) return 1
      return null
    }

    /* Everything the dropdown shows, decided without touching the network.
       Three questions, in this order: which table is the caret talking about,
       what can be offered for it, and what is still missing before it can be.
       The missing part comes back as `needs` so the page — the only thing here
       allowed to fetch — knows exactly what to ask for, and nothing asks for a
       table the catalogue has never heard of. */
    const SQL_SUGGEST_CAP = 12
    const SQL_KIND_ORDER = { column: 0, table: 1, keyword: 2 }
    function sqlSuggest(input) {
      const text = String((input && input.text) || '')
      const caret = Math.max(0, Math.min(text.length, Number(input && input.caret) || 0))
      const catalog = (input && input.catalog) || null
      const columns = (input && input.columns) || {}
      const at = sqlWordAt(text, caret)
      const scope = sqlResolvable(sqlScope(text.slice(0, caret)), catalog)
      const sourcesOf = catalog && catalog.sources && typeof catalog.sources === 'object' ? catalog.sources : {}
      /* The table the caret is inside: the qualifier names it, and with no
         qualifier every table in scope shares the list. */
      const target = at.qualifier
        ? scope.find(
            (entry) =>
              entry.alias.toLowerCase() === at.qualifier.toLowerCase() ||
              entry.name.toLowerCase() === at.qualifier.toLowerCase(),
          ) || null
        : null
      const tables = target ? [target] : at.qualifier ? [] : scope
      const items = []
      const notes = []
      const needs = []
      const seen = new Set()
      const push = (item) => {
        if (seen.has(item.kind + '\u0000' + item.name)) return
        seen.add(item.kind + '\u0000' + item.name)
        items.push(item)
      }
      if (tables.length) {
        for (const table of tables) {
          const perSource = []
          for (const id of table.sources) {
            const listed = sourcesOf[id] && Array.isArray(sourcesOf[id].tables) ? sourcesOf[id].tables : []
            const fromDisk = listed.find((entry) => String((entry && entry.name) || '') === table.name)
            const disk = fromDisk && fromDisk.columns && typeof fromDisk.columns === 'object' ? fromDisk.columns : null
            const key = id + '\u0000' + table.name
            const held = columns[key] || null
            if (held && held.error) {
              /* A failed refresh with usable columns on disk is not worth a red
                 line: the columns are there, and the reader is mid-sentence. */
              if (disk && Object.keys(disk).length) perSource.push({ id, columns: disk })
              else notes.push({ kind: 'error', source: id, table: table.name })
              continue
            }
            if (held && held.columns) {
              perSource.push({ id, columns: held.columns })
              continue
            }
            if (disk && Object.keys(disk).length) {
              perSource.push({ id, columns: disk })
              continue
            }
            if (held && held.loading) {
              notes.push({ kind: 'loading', source: id, table: table.name })
              continue
            }
            needs.push({ source: id, table: table.name })
            notes.push({ kind: 'loading', source: id, table: table.name })
          }
          for (const entry of perSource) {
            const held = entry.columns && typeof entry.columns === 'object' ? entry.columns : {}
            for (const name of Object.keys(held)) {
              const rank = sqlRank(at.word, name)
              if (rank === null) continue
              push({
                kind: 'column',
                name,
                detail: String(held[name] || ''),
                insert: at.qualifier ? name : table.alias ? table.alias + '.' + name : name,
                start: at.start,
                end: at.end,
                rank,
              })
            }
          }
        }
        /* After a dot only a column can follow: a qualified keyword is not a
           statement, and offering one is how a list stops being believed. */
        if (!at.qualifier) {
          for (const word of SQL_KEYWORDS) {
            const rank = sqlRank(at.word, word)
            if (rank === null) continue
            push({ kind: 'keyword', name: word, detail: '', insert: word, start: at.start, end: at.end, rank })
          }
        }
      } else {
        for (const id of Object.keys(sourcesOf)) {
          const listed = Array.isArray(sourcesOf[id] && sourcesOf[id].tables) ? sourcesOf[id].tables : []
          for (const entry of listed) {
            const name = String((entry && entry.name) || '')
            const rank = sqlRank(at.word, name)
            if (rank === null) continue
            push({ kind: 'table', name, detail: '', insert: name, start: at.start, end: at.end, rank })
          }
          if (sourcesOf[id] && sourcesOf[id].missing) notes.push({ kind: 'cold', source: id, table: '' })
          if (sourcesOf[id] && sourcesOf[id].truncated) notes.push({ kind: 'truncated', source: id, table: '' })
        }
        for (const word of SQL_KEYWORDS) {
          const rank = sqlRank(at.word, word)
          if (rank === null) continue
          push({ kind: 'keyword', name: word, detail: '', insert: word, start: at.start, end: at.end, rank })
        }
      }
      /* The same table in two sources is one row that names both, exactly like
         the merged table's provenance column: the reader should not have to
         guess which shard a column came from, and two identical rows is a list
         that looks broken. */
      /* `push` already collapsed a table found in two sources, so the list
         arrives deduplicated; what is left is naming the sources on each row. */
      const folded = items
      for (const item of folded) {
        if (item.kind !== 'table') continue
        const holding = Object.keys(sourcesOf).filter((id) => {
          const listed = Array.isArray(sourcesOf[id] && sourcesOf[id].tables) ? sourcesOf[id].tables : []
          return listed.some((entry) => String((entry && entry.name) || '') === item.name)
        })
        item.detail = holding.join(', ')
      }
      /* Rank first, then kind, then name. Without the kind step a bare
         trailing space sorts alphabetically and fills all twelve rows with
         and/as/asc — the columns the reader wanted never make the cut. */
      folded.sort(
        (one, other) =>
          one.rank - other.rank ||
          SQL_KIND_ORDER[one.kind] - SQL_KIND_ORDER[other.kind] ||
          (one.name < other.name ? -1 : one.name > other.name ? 1 : 0),
      )
      const kept = folded.slice(0, SQL_SUGGEST_CAP).map((item) => {
        const { rank, sources, ...rest } = item
        return rest
      })
      const word = at.word
      const forced = input && input.forced === true
      const triggered =
        forced || word.length >= 1 || at.qualifier !== '' || (tables.length > 0 && /\s$/.test(text.slice(0, caret)))
      const open = triggered && (kept.length > 0 || notes.length > 0)
      return { open, items: kept, notes, needs, word, start: at.start, end: at.end }
    }
```

`notes` 里的 `cold` / `truncated` 只在「没有表在作用域里」时出现（列表里此刻是表名），所以不会和执行态的列提示混在一起。

- [ ] **Step 4: 导出 `__test`**

`__test` 块里 Task 3 那几行之后加：

```js
      sqlRank,
      sqlSuggest,
      SQL_KEYWORDS,
```

- [ ] **Step 5: 跑测试确认通过**

Run: `node dev/build-client.mjs && node dev/render.test.mjs`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add client.parts/app.js client.js dev/render.test.mjs
git commit -m "panel: rank and offer tables, columns and keywords without a request"
```

---

### Task 5: 下拉框进 `SqlPanel`（纯展示）

**Files:**
- Modify: `client.parts/app.js`（`SqlPanel` 的 props 解构 `:979-1030` 段；语句框 `:1261-1273`；新组件 `SqlSuggest` 放在 `SqlPanel` 之前）
- Modify: `client.parts/style.js`（`.dbmcp-sql-text` 块之后）
- Modify: `client.parts/dict.js`（en/zh 各加 5 个键）
- Test: `dev/render.test.mjs`（SQL 段末尾）

**Interfaces:**
- Consumes: Task 1 的 `onKeyDown`；Task 4 的 `item` / `note` 形状
- Produces: `SqlPanel` 新增 props：
  - `suggestItems: item[]`、`suggestNotes: note[]`、`suggestOpen: boolean`、`suggestIndex: number`
  - `onCaret(caret: number)`、`onSuggestIndex(index: number)`、`onDismiss()`、`onForce()`、`onAccept(item)`、`onRetryColumns(source, table)`
  - 全部可选，缺省是空数组 / `0` / `false` / `ignoreSql`，所以 `SqlPanel({t, sources})` 仍然能渲染
  - 组件 `SqlSuggest(props)` 导出到 `__test`

- [ ] **Step 1: 写失败的测试**

```js
const { SqlSuggest } = mod.__test
const suggestItems = [
  { kind: 'column', name: 'id', detail: 'bigint', insert: 'sm.id', start: 30, end: 30 },
  { kind: 'column', name: 'sku', detail: 'text', insert: 'sm.sku', start: 30, end: 30 },
]
const openTree = sqlPaint('suggest open', {
  t,
  sources: shards,
  statement: 'select * from stock_move sm where sm.',
  suggestOpen: true,
  suggestItems,
  suggestIndex: 1,
})
check(
  'sql page: an open completion draws every candidate',
  openTree && texts(openTree).includes('id') && texts(openTree).includes('sku'),
  openTree ? texts(openTree).join('|') : 'no tree',
)
check(
  'sql page: a candidate shows its type',
  openTree && texts(openTree).includes('bigint'),
  openTree ? texts(openTree).join('|') : 'no tree',
)
check(
  'sql page: the highlighted candidate is the one marked',
  openTree &&
    collect(openTree, (node) => /is-active/.test(String(node.props.className || ''))).length === 1 &&
    /is-active/.test(String((collect(openTree, (node) => /dbmcp-sql-suggest-item/.test(String(node.props.className || '')))[1] || { props: {} }).props.className)),
)
check(
  'sql page: the completion is a listbox for a screen reader',
  openTree && collect(openTree, (node) => node.props.role === 'listbox').length === 1 &&
    collect(openTree, (node) => node.props.role === 'option').length === 2,
)
check(
  'sql page: a shut completion draws nothing',
  sqlPaint('suggest shut', { t, sources: shards, suggestOpen: false, suggestItems }) &&
    !texts(sqlPaint('suggest shut', { t, sources: shards, suggestOpen: false, suggestItems })).includes('bigint'),
)
/* The three states a candidate list can be missing from. Each is a line of its
   own, and none of them is an empty list: an empty list reads as "there is
   nothing here", which is the one thing these are not. */
const loadingTree = sqlPaint('suggest loading', {
  t,
  sources: shards,
  statement: 'select * from customer where ',
  suggestOpen: true,
  suggestItems: [],
  suggestNotes: [{ kind: 'loading', source: 'shard-a', table: 'customer' }],
})
check(
  'sql page: a table being read says so in the list',
  loadingTree && texts(loadingTree).includes('sql.suggestLoading'),
  loadingTree ? texts(loadingTree).join('|') : 'no tree',
)
const errorTree = sqlPaint('suggest error', {
  t,
  sources: shards,
  statement: 'select * from customer where ',
  suggestOpen: true,
  suggestItems: [],
  suggestNotes: [{ kind: 'error', source: 'shard-a', table: 'customer' }],
})
check(
  'sql page: a failed read says so, with a retry',
  errorTree && texts(errorTree).includes('sql.suggestError') &&
    collect(errorTree, (node) => node.type === 'button' && texts(node).includes('sql.suggestRetry')).length === 1,
  errorTree ? texts(errorTree).join('|') : 'no tree',
)
check(
  'sql page: a status line is not a candidate',
  errorTree && collect(errorTree, (node) => node.props.role === 'option').length === 0,
  errorTree ? String(collect(errorTree, (node) => node.props.role === 'option').length) : 'no tree',
)
const coldTree = sqlPaint('suggest cold', {
  t,
  sources: shards,
  statement: 'sel',
  suggestOpen: true,
  suggestItems: [{ kind: 'keyword', name: 'select', detail: '', insert: 'select', start: 0, end: 3 }],
  suggestNotes: [{ kind: 'cold', source: 'shard-b', table: '' }],
})
check(
  'sql page: a source with no cached table names says so',
  coldTree && texts(coldTree).includes('sql.suggestCold'),
  coldTree ? texts(coldTree).join('|') : 'no tree',
)
/* The keys. Written as a structural check on the handler the panel installs,
   because the stub React never fires an event: the panel must decide all six
   before it hands anything to the page. */
const keyed = sqlPaint('suggest keys', { t, sources: shards, suggestOpen: true, suggestItems })
const boxed = collect(keyed, (node) => node.type === 'textarea')[0] || { props: {} }
const keySource = String(boxed.props.onKeyDown)
check(
  'sql page: Escape closes the completion',
  /onDismiss\(\)/.test(keySource) && /Escape/.test(keySource),
  keySource,
)
check(
  'sql page: the arrows move the highlight and wrap',
  /ArrowDown/.test(keySource) && /ArrowUp/.test(keySource) && /%/.test(keySource),
  keySource,
)
check(
  'sql page: Enter and Tab accept the highlight, and do not otherwise fire',
  /onAccept\(/.test(keySource) && /preventDefault/.test(keySource) && /'Tab'/.test(keySource),
  keySource,
)
/* A Chinese reader typing pinyin gets `isComposing` on every candidate Enter.
   Taking that key would insert a table name into the middle of a word. */
check(
  'sql page: an IME composition keeps every key',
  /isComposing/.test(keySource) && /return/.test(keySource),
  keySource,
)
check(
  'sql page: Ctrl+Enter runs even while the list is open',
  /ctrlKey/.test(keySource) && /onRun\(\)/.test(keySource),
  keySource,
)
check(
  'sql page: Ctrl+Space opens the list',
  /ctrlKey/.test(keySource) && /onForce\(\)/.test(keySource),
  keySource,
)
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node dev/build-client.mjs && node dev/render.test.mjs`
Expected: FAIL —— `SqlSuggest` 未导出，`openTree` 里没有 `bigint`，`onKeyDown` 里没有 `Escape`。

- [ ] **Step 3: 写 `SqlSuggest` 组件**

`client.parts/app.js`，放在 `function SqlPanel` 之前：

```js
    /* The candidate list. Presentational like its parent: which candidates
       exist, and which one is highlighted, are both props. It draws three
       kinds of row and only one of them can be chosen — a loading line, a
       failed line with a retry, and a note about a source with nothing cached
       are all things the reader needs to see and none of them is a thing to
       accept, so they sit outside the option list and the arrows step over
       them. */
    function SqlSuggest(props) {
      const t = props.t
      const items = Array.isArray(props.items) ? props.items : []
      const notes = Array.isArray(props.notes) ? props.notes : []
      const index = Number(props.index) || 0
      const onAccept = props.onAccept || ignoreSql
      const onRetry = props.onRetry || ignoreSql
      /* The click lands on the list, which takes the focus out of the box, which
         closes the list — so the press is taken on `mousedown` and the default
         (the focus change) is cancelled. */
      const take = (item) => (event) => {
        if (event && event.preventDefault) event.preventDefault()
        onAccept(item)
      }
      return h(
        'div',
        { className: 'dbmcp-sql-suggest', role: 'presentation' },
        items.length
          ? h(
              'ul',
              { className: 'dbmcp-sql-suggest-list', role: 'listbox', 'aria-label': t('sql.suggestLabel') },
              items.map((item, at) =>
                h(
                  'li',
                  {
                    key: String(item.kind) + ':' + String(item.name) + ':' + String(at),
                    className: 'dbmcp-sql-suggest-item' + (at === index ? ' is-active' : ''),
                    role: 'option',
                    'aria-selected': at === index,
                    onMouseDown: take(item),
                  },
                  h('span', { className: 'dbmcp-sql-suggest-name' }, String(item.name)),
                  item.detail ? h('span', { className: 'dbmcp-hint' }, String(item.detail)) : null,
                ),
              ),
            )
          : null,
        notes.map((note, at) => {
          const key = String(note.kind) + ':' + String(note.source) + ':' + String(note.table) + ':' + String(at)
          if (note.kind === 'error')
            return h(
              'p',
              { key, className: 'dbmcp-hint dbmcp-edge-error dbmcp-sql-suggest-note' },
              fmt(t('sql.suggestError'), { source: String(note.source), table: String(note.table) }),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dbmcp-btn is-small is-plain',
                  onMouseDown: (event) => {
                    if (event && event.preventDefault) event.preventDefault()
                    onRetry(String(note.source), String(note.table))
                  },
                },
                t('sql.suggestRetry'),
              ),
            )
          if (note.kind === 'cold')
            return h(
              'p',
              { key, className: 'dbmcp-hint dbmcp-sql-suggest-note' },
              fmt(t('sql.suggestCold'), { source: String(note.source) }),
            )
          if (note.kind === 'truncated')
            return h(
              'p',
              { key, className: 'dbmcp-hint dbmcp-sql-suggest-note' },
              fmt(t('sql.suggestTruncated'), { source: String(note.source) }),
            )
          return h(
            'p',
            { key, className: 'dbmcp-hint dbmcp-sql-suggest-note' },
            fmt(t('sql.suggestLoading'), { table: String(note.table) }),
          )
        }),
      )
    }
```

- [ ] **Step 4: 接进 `SqlPanel`**

在 props 解构段（`:1030` 的 `pickFoldIdle` 之后）加：

```js
      /* The completion arrives as data: which candidates, which is highlighted,
         and whether the list is open are all decided by the page. The panel
         only turns keys into those decisions, and it owns no state to do it. */
      const suggestItems = Array.isArray(props.suggestItems) ? props.suggestItems : []
      const suggestNotes = Array.isArray(props.suggestNotes) ? props.suggestNotes : []
      const suggestOpen = props.suggestOpen === true && (suggestItems.length > 0 || suggestNotes.length > 0)
      const suggestIndex = Math.max(0, Math.min(suggestItems.length - 1, Number(props.suggestIndex) || 0))
      const onCaret = props.onCaret || ignoreSql
      const onSuggestIndex = props.onSuggestIndex || ignoreSql
      const onDismiss = props.onDismiss || ignoreSql
      const onForce = props.onForce || ignoreSql
      const onAccept = props.onAccept || ignoreSql
      const onRetryColumns = props.onRetryColumns || ignoreSql
      const reportCaret = (event) => {
        const target = event && event.target
        if (target && typeof target.selectionStart === 'number') onCaret(target.selectionStart)
      }
```

把 `textarea` 换成包一层（`:1261-1273`）：

```js
        h(
          'div',
          { className: 'dbmcp-cell' },
          h('span', { className: 'dbmcp-label' }, t('sql.statement')),
          h(
            'div',
            { className: 'dbmcp-sql-box' },
            h('textarea', {
              className: 'dbmcp-input dbmcp-sql-text',
              value: statement,
              spellCheck: false,
              placeholder: t('sql.placeholder'),
              disabled: busy,
              onChange: (event) => {
                onChange(event.target.value)
                reportCaret(event)
              },
              onSelect: reportCaret,
              onClick: reportCaret,
              onKeyDown: (event) => {
                /* An IME is mid-word: its Enter commits a candidate, its arrows
                   pick one, and taking any of them would drop a table name into
                   a half-typed pinyin. Nothing below runs until it is done. */
                if (event.isComposing) return
                if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                  event.preventDefault()
                  onRun()
                  return
                }
                if (event.ctrlKey && event.key === ' ') {
                  event.preventDefault()
                  onForce()
                  return
                }
                if (!suggestOpen) return
                /* Only while the list is open does Enter accept and Tab stay
                   put: a statement is multi-line, and a Tab that never indents
                   is a broken editor. */
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault()
                  const step = event.key === 'ArrowDown' ? 1 : -1
                  onSuggestIndex((suggestIndex + step + suggestItems.length) % suggestItems.length)
                  return
                }
                if (event.key === 'Enter' || event.key === 'Tab') {
                  event.preventDefault()
                  onAccept(suggestItems[suggestIndex])
                  return
                }
                if (event.key === 'Escape') {
                  event.preventDefault()
                  onDismiss()
                }
              },
            }),
            suggestOpen
              ? h(SqlSuggest, {
                  t,
                  items: suggestItems,
                  notes: suggestNotes,
                  index: suggestIndex,
                  onAccept,
                  onRetry: onRetryColumns,
                })
              : null,
          ),
        ),
```

注意 `onCaret` 在每次输入后都报一次：`MainPanel` 需要它才能知道光标在哪。`onSelect` / `onClick` 覆盖「只移动光标、不打字」。

- [ ] **Step 5: 加样式**

`client.parts/style.js`，在 `.dbmcp-sql-text { ... }` 块之后：

```css
      /* The completion hangs under the box rather than floating at the caret:
         measuring the caret needs a hidden mirror element, and a list pinned to
         the box is read the same way and never lands off-screen. */
      .dbmcp-sql-box {
        position: relative;
      }
      .dbmcp-sql-suggest {
        position: absolute;
        left: 0;
        right: 0;
        top: 100%;
        z-index: 30;
        margin-top: 4px;
        max-height: 220px;
        overflow: auto;
        padding: 4px;
        border: 1px solid var(--dsw-alias-border-l2);
        border-radius: 8px;
        background: var(--dsw-alias-bg-layer-2);
        box-shadow: 0 8px 24px color-mix(in srgb, #000 22%, transparent);
      }
      .dbmcp-sql-suggest-list {
        list-style: none;
        margin: 0;
        padding: 0;
      }
      .dbmcp-sql-suggest-item {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 12px;
        padding: 3px 8px;
        border-radius: 6px;
        font-size: 12.5px;
        cursor: pointer;
      }
      .dbmcp-sql-suggest-item.is-active {
        background: color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent);
      }
      .dbmcp-sql-suggest-name {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      }
      .dbmcp-sql-suggest-note {
        margin: 4px 8px;
        display: flex;
        align-items: center;
        gap: 8px;
      }
```

- [ ] **Step 6: 加字典键**

`client.parts/dict.js` 英文块（`sql.runKeyHint` 之后）：

```js
        'sql.suggestLabel': 'Completions',
        'sql.suggestLoading': 'reading the columns of {table}…',
        'sql.suggestError': '{source} could not read the columns of {table}',
        'sql.suggestRetry': 'retry',
        'sql.suggestCold': '{source} has no table names cached yet — open the data sources page once',
        'sql.suggestTruncated': '{source} has too many tables; completion covers the first 2000',
```

中文块：

```js
        'sql.suggestLabel': '补全',
        'sql.suggestLoading': '正在读 {table} 的列…',
        'sql.suggestError': '{source} 没能读出 {table} 的列',
        'sql.suggestRetry': '重试',
        'sql.suggestCold': '{source} 还没有表名缓存，先去数据源页打开一次',
        'sql.suggestTruncated': '{source} 的表太多，补全只覆盖前 2000 张',
```

- [ ] **Step 7: 导出 `SqlSuggest`**

`__test` 块里 `SqlPanel,` 之后加 `SqlSuggest,`。

- [ ] **Step 8: 跑测试确认通过**

Run: `node dev/build-client.mjs && node dev/render.test.mjs && node dev/i18n.test.mjs`
Expected: 全 PASS。若 i18n 报死键，说明某个键只有定义没有 `t('…')` 调用，回去补。

- [ ] **Step 9: 提交**

```bash
git add client.parts/app.js client.parts/style.js client.parts/dict.js client.js dev/render.test.mjs
git commit -m "panel: draw the statement's completion list, and own its keys"
```

---

### Task 6: `MainPanel` 接上补全（取目录、取列、接受）

**Files:**
- Modify: `client.parts/app.js`（state `:4298` 之后；`runSql` 附近新增取数函数；`renderSql` `:11233-11278` 传 prop；`__test` 加导出）
- Test: `dev/render.test.mjs`（SQL 段末尾，结构断言 + 一次 `MainPanel` 渲染）

**Interfaces:**
- Consumes: Task 2 的 `/sql/catalog`、已有的 `/schema?datasource=&table=`、Task 4 的 `sqlSuggest`
- Produces:
  - `MainPanel` 新增 state：`sqlCaret`（number）、`sqlCatalog`（`{sources:{}}`）、`sqlColumns`（缓存）、`sqlSuggestIndex`（number）、`sqlSuggestDismissed`（boolean）、`sqlSuggestForced`（boolean）
  - 内部函数 `loadSqlCatalog(ids)`、`loadSqlColumns(source, table)`、`acceptSqlSuggestion(item)`
  - `renderSql` 传 Task 5 的那批 prop

- [ ] **Step 1: 写失败的测试**

```js
/* The page owns every effect; the panel owns none. These are structural: the
   stub React never runs an effect, so what can be checked here is that the
   wiring exists and is pointed at the right routes. The behaviour it drives is
   already pinned by the pure-function checks above. */
check(
  'sql page: the page asks the host for the ticked sources\u2019 table names',
  /apiGet\('\/sql\/catalog\?datasources='/.test(appSource),
  '',
)
check(
  'sql page: a column is read through the existing schema route',
  /apiGet\('\/schema\?datasource='/.test(appSource) && /&table=/.test(appSource),
  '',
)
check(
  'sql page: the page decides the completion, the panel only draws it',
  /sqlSuggest\(\{/.test(appSource) && /suggestItems: /.test(appSource),
  '',
)
/* Accepting is a splice, and the splice is the one place `sm.sm.id` could come
   from: the range must come from the suggestion, never from the caret alone. */
check(
  'sql page: accepting a completion replaces the range the suggestion gave',
  /slice\(0, item\.start\)/.test(appSource) && /slice\(item\.end\)/.test(appSource) && /item\.insert/.test(appSource),
  '',
)
check(
  'sql page: an edit or a caret move un-dismisses the list',
  /setSqlSuggestDismissed\(false\)/.test(appSource),
  '',
)
const wired = render('sql page wired', () =>
  MainPanel({ t: (key) => key, useResource: undefined, useWorkspaces: undefined }),
)
check('sql page: the page still paints with the completion wired in', wired !== null, 'threw')
```

`appSource` 用文件里已有的读法取 `client.parts/app.js`：在 `render.test.mjs:11` 之后加

```js
const appSource = fs.readFileSync(path.join(here, '..', 'client.parts', 'app.js'), 'utf8')
```

`MainPanel` 的渲染参数照 `dev/render.test.mjs:511` 那条抄，别自己发明（上面那段 `wired` 就是照抄的样子）。

- [ ] **Step 2: 跑测试确认失败**

Run: `node dev/build-client.mjs && node dev/render.test.mjs`
Expected: FAIL —— `appSource` 里没有 `/sql/catalog?datasources=`，也没有 `slice(0, item.start)`。

- [ ] **Step 3: 加 state 与取数**

`client.parts/app.js:4298`（`sqlFoldedCards` 之后）加：

```js
      /* Where the caret is, so the completion can be computed from the same
         render that draws the text. Not persisted: it describes one cursor. */
      const [sqlCaret, setSqlCaret] = React.useState(0)
      /* Table names, per ticked source, read from the host's cache. Fetched on
         entering the page and whenever the ticks change — never on a keystroke. */
      const [sqlCatalog, setSqlCatalog] = React.useState({ sources: {} })
      /* Columns, per (source, table). A session cache: the point of it is that a
         table is described once, however many times its name is typed. */
      const [sqlColumns, setSqlColumns] = React.useState({})
      const [sqlSuggestIndex, setSqlSuggestIndex] = React.useState(0)
      /* Closed by Escape, and by nothing else: the next edit or caret move
         reopens it, because the reader is typing again. */
      const [sqlSuggestDismissed, setSqlSuggestDismissed] = React.useState(false)
      const [sqlSuggestForced, setSqlSuggestForced] = React.useState(false)
```

`runSql` 之前加两个取数函数：

```js
      const loadSqlCatalog = async (ids) => {
        const wanted = Array.isArray(ids) ? ids.filter(Boolean) : []
        if (!wanted.length) return
        try {
          const payload = await apiGet('/sql/catalog?datasources=' + wanted.map(encodeURIComponent).join(','))
          const got = (payload && payload.sources) || {}
          setSqlCatalog((current) => ({ sources: { ...(current.sources || {}), ...got } }))
        } catch {
          /* A page that cannot read the cache still runs statements. The list
             stays empty, and each ticked source says it has nothing cached. */
          setSqlCatalog((current) => {
            const next = { ...(current.sources || {}) }
            for (const id of wanted) if (!next[id]) next[id] = { tables: [], truncated: false, missing: true }
            return { sources: next }
          })
        }
      }

      const loadSqlColumns = async (source, table) => {
        const key = String(source) + '\u0000' + String(table)
        setSqlColumns((current) => (current[key] ? current : { ...current, [key]: { loading: true } }))
        try {
          const payload = await apiGet(
            '/schema?datasource=' + encodeURIComponent(String(source)) + '&table=' + encodeURIComponent(String(table)),
          )
          const columns = {}
          for (const entry of Array.isArray(payload && payload.columns) ? payload.columns : []) {
            const name = String((entry && entry.name) || '')
            if (name) columns[name] = String((entry && entry.type) || '')
          }
          setSqlColumns((current) => ({ ...current, [key]: { columns } }))
        } catch (error) {
          const body = (error && error.payload) || {}
          const text = failureText(t, body.error || body, body.message || (error && error.message) || '')
          setSqlColumns((current) => ({ ...current, [key]: { error: text } }))
        }
      }
```

- [ ] **Step 4: 算补全并接 effect**

`runSql` 之后加：

```js
      /* One pure call decides the whole list; the page only performs the two
         side effects it asks for. `forced` is Ctrl+Space, `dismissed` is Escape,
         and everything else is derived from the text and the caret. */
      const sqlSuggestion = sqlSuggest({
        text: sqlStatement,
        caret: sqlCaret,
        catalog: sqlCatalog,
        columns: sqlColumns,
        forced: sqlSuggestForced,
      })
      const sqlSuggestOpen = sqlSuggestDismissed ? false : sqlSuggestion.open
      const sqlSuggestAt = Math.max(0, Math.min(sqlSuggestion.items.length - 1, sqlSuggestIndex))
      /* Catalog: on the page, and again when the ticks change. A source already
         held is not asked for twice. */
      React.useEffect(() => {
        const missing = sqlTargetsFor(sqlTicked, sources).filter((id) => !(id in (sqlCatalog.sources || {})))
        if (missing.length) void loadSqlCatalog(missing)
      }, [state.tab, sqlTicked.join(','), sources.length])
      /* Columns: only for what the last suggestion said was missing. `needs` is
         empty while a table is loading or has failed, so this cannot loop. */
      React.useEffect(() => {
        for (const need of sqlSuggestion.needs) void loadSqlColumns(need.source, need.table)
      }, [sqlSuggestion.needs.map((need) => need.source + '\u0000' + need.table).join('|')])
```

两个 effect 的依赖都是字符串：一个数组当依赖会让 React 每次渲染都判定「变了」，而这两个 effect 会 setState。

- [ ] **Step 5: 接受与重试**

```js
      const acceptSqlSuggestion = (item) => {
        if (!item) return
        const start = Math.max(0, Math.min(sqlStatement.length, Number(item.start) || 0))
        const end = Math.max(start, Math.min(sqlStatement.length, Number(item.end) || 0))
        const next = sqlStatement.slice(0, start) + String(item.insert || '') + sqlStatement.slice(end)
        setSqlStatement(next)
        setSqlCaret(start + String(item.insert || '').length)
        setSqlSuggestIndex(0)
        setSqlSuggestDismissed(false)
        setSqlSuggestForced(false)
      }

      const retrySqlColumns = (source, table) => {
        const key = String(source) + '\u0000' + String(table)
        setSqlColumns((current) => {
          const next = { ...current }
          delete next[key]
          return next
        })
      }
```

- [ ] **Step 6: 传 prop**

`renderSql` 的 `h(SqlPanel, { ... })` 里、`onRun` 之前加：

```js
          suggestItems: sqlSuggestion.items,
          suggestNotes: sqlSuggestion.notes,
          suggestOpen: sqlSuggestOpen,
          suggestIndex: sqlSuggestAt,
          onCaret: (caret) => {
            setSqlCaret(Number(caret) || 0)
            setSqlSuggestDismissed(false)
          },
          onSuggestIndex: setSqlSuggestIndex,
          onDismiss: () => setSqlSuggestDismissed(true),
          onForce: () => {
            setSqlSuggestForced(true)
            setSqlSuggestDismissed(false)
          },
          onAccept: acceptSqlSuggestion,
          onRetryColumns: retrySqlColumns,
```

`onChange` 那一行（`:11247`）改成同时清掉 forced：

```js
          onChange: (text) => {
            remember('sqlStatement', setSqlStatement)(text)
            setSqlSuggestForced(false)
            setSqlSuggestDismissed(false)
          },
```

`setSqlResult` 里补一行 `setSqlSuggestDismissed(true)`：执行完，列表该收起来。

- [ ] **Step 7: 跑测试确认通过**

Run: `node dev/build-client.mjs && node dev/render.test.mjs`
Expected: PASS。

- [ ] **Step 8: 真机验证**

在 `C:\Users\administor-\AppData\Local\Temp\dbmcp-shard-rt\` 起面板（`panel-live*.mjs` 的写法：`pathToFileURL` 动态 import `ui/server.mjs` 的 `start({dir, port, idleMs})`，先删 `<runtime>\ui.json`），用无 ticket 的地址 `http://127.0.0.1:<port>/` 确认页面能开——**不要用带 `#t=` 的地址**，那会消耗 ticket。

在 SQL 页勾 `postgres`，输入 `select * from stock_`：下拉出 `stock_move`；选中后按 `Ctrl+Enter` 能执行；输入 `select * from stock_move sm where sm.` 出列名，选中后是 `sm.<列>`。截图留证。

- [ ] **Step 9: 提交**

```bash
git add client.parts/app.js client.js dev/render.test.mjs
git commit -m "panel: wire the SQL page to its own completion"
```

---

### Task 7: 文档、CHANGELOG、全量验证

**Files:**
- Modify: `docs/guide.md`（SQL 页段落之后）、`docs/guide.zh.md`（同段）
- Modify: `CHANGELOG.md:22` 的 `## [Unreleased]`

**Interfaces:**
- Consumes: 前六个 task 的行为
- Produces: 无代码

- [ ] **Step 1: 写文档**

`docs/guide.md` 的 SQL 页段落末尾加一段（中文版 `docs/guide.zh.md` 对应段同样加）：

```
### Typing the statement

The box completes as you type. `from stock_` offers table names out of the
catalogue the panel has already cached; `from stock_move sm where sm.` offers
that table's columns, with their types. Table names come from the cache and cost
nothing; a column list is read from the database the first time a table is named,
and then remembered for the session.

The list is drawn under the box rather than at the caret, so it never covers the
line being typed. `↑`/`↓` move, `Enter` or `Tab` accepts, `Esc` closes, and
`Ctrl+Space` opens it where nothing else would. While it is open `Enter` accepts
instead of inserting a newline and `Tab` accepts instead of indenting — shut, both
behave normally.

A table whose columns cannot be read says so in the list and offers a retry; a
source with nothing cached says that too. Neither is an empty list, because an
empty list says "there is nothing to complete", which would be a different and
wrong answer.
```

中文版：

```
### 写语句

语句框会随输入补全。`from stock_` 给出面板已经缓存过的表名；`from stock_move sm where sm.`
给出这张表的列，带类型。表名来自缓存，不连库；列名在第一次提到那张表时从数据库读一次，
本会话内记住。

下拉贴在框下方，不跟随光标，所以不会挡住正在打的那一行。`↑`/`↓` 移动，`Enter` 或 `Tab`
接受，`Esc` 关闭，`Ctrl+Space` 在没有触发条件时强制打开。下拉打开时 `Enter` 是接受而不是换行、
`Tab` 是接受而不是缩进；关掉之后两者恢复原样。

读不出列的表会在列表里说明，并给一次重试；没有任何缓存的源也会说明。两者都不是空列表——
空列表的意思是「没有可补全的东西」，那是另一个、而且是错的答案。
```

- [ ] **Step 2: 写 CHANGELOG**

`CHANGELOG.md` 的 `## [Unreleased]` 下，按现有 `### Added` / `### Changed` 的写法（若 `### Added` 不存在就新建，放在 `### Changed` 之前）：

```markdown
### Added

- The SQL page completes the statement from the metadata the panel already has:
  table names out of the cached catalogue, column names read from the database the
  first time a table is named, and the SQL keywords. `↑`/`↓` move, `Enter`/`Tab`
  accept, `Esc` closes, `Ctrl+Space` forces the list open. The list is drawn under
  the box, and a table whose columns cannot be read says so instead of leaving an
  empty list.

### Changed

- The SQL page's run control is the page's primary action rather than a small
  button the same size as the fold switches beside it, and `Ctrl+Enter` in the
  statement box runs the statement without leaving the keyboard.
```

- [ ] **Step 3: 全量验证**

```bash
node dev/build-client.mjs --check
npm test
node dev/docs.check.mjs
node dev/changelog.mjs check
```

Expected：`--check` 报 `client.js is up to date`；`npm test` EXIT=0（`render.test` 全过、`i18n.test` 全过、`p5.test` 全过）；`docs.check: 16/16 files clean`；`changelog.check: N section(s) clean`。

- [ ] **Step 4: 提交**

```bash
git add CHANGELOG.md docs/guide.md docs/guide.zh.md
git commit -m "docs: the SQL page completes the statement it is typing"
```

---

## 自查

**spec 覆盖**：执行按钮（Task 1）、`Ctrl+Enter`（Task 1）、表名读缓存（Task 2）、列名现场取（Task 2 + Task 6）、`sqlWordAt`/`sqlScope`/`sqlResolvable`/`sqlSuggest`/`sqlRank`（Task 3、Task 4）、作用域与别名（Task 3）、下拉与键盘（Task 5）、状态位置与请求节制（Task 6）、三种非正常行（Task 4 的 `notes` + Task 5 的渲染）、验收条款（Task 6 Step 8 真机 + Task 7 全量）。

**有意偏离 spec 的一处**：spec `:107` 提到「或用户已接受过」的表可以进作用域，本计划不做 `sqlAccepted` 集合——候选只可能来自目录，接受一张不在目录里的表是不可能的，所以那个集合没有可达状态。若日后允许手输表名进作用域，再补。

**五条 Review Focus 各自落在**：IME（Task 5 Step 1 最后一条）、`Ctrl+Enter` 优先（Task 5 Step 3 的 `onKeyDown` 顺序 + 测试）、`sm.` 不重复前缀（Task 4 的 `insert` 与 Task 6 的 `slice` 测试）、半截词不发请求（Task 3 的 `sqlResolvable` 测试 + Task 6 的 `needs`）、注释与字符串（Task 3 的 `sqlBlankLiterals` 测试）。
