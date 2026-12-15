# SQL 页补全：冷源的表名由页面自己读

日期：2026-12-15
状态：待批准（未写代码）

## 为什么

补全用的表名只来自磁盘缓存：`GET /sql/catalog` 纯读 `<dir>/catalog/<id>.json` 与 `<id>__*.json`（Host `readCatalog`，`src/host.js:5349`），缓存只有 `list_tables` / `describe_table` 经 `_remember_catalog`（`server/main.py:273`）写回。一个从没打开过结构页、或刚建好还没读过元数据的数据源，在这个缓存里什么都不存在，于是：

- `/sql/catalog` 对它回 `missing: true`；
- `sqlSuggest`（`client.parts/app.js:1242`、`:1259`）给出 `cold` 说明，文案是「{source} 还没有表名缓存，先去它的「结构」页打开一次」（`client.parts/dict.js:638`、`:1538`）；
- 说明上的「重试」走 `retrySqlCatalog`（`client.parts/app.js:7064`），它只是删掉条目再读一遍磁盘——没有任何东西去写缓存，所以按了也不会有变化。

用户原话（m14849）：*"xxx 还没有表名缓存，先去它的「结构」页打开一次，页面提示这个 不太人性吧，自己做这个触发就好了"*。选定的做法是 A（m15503）：**页面自己补**。

## 目标

- SQL 页发现打了勾的源 `missing` 时，自己触发一次元数据读取——复用 `GET /schema?datasource=<id>&limit=2000`（→ `list_tables` → `_remember_catalog` 写回缓存），然后重新读 `/sql/catalog`，表名出现在补全里。
- 读取中，下拉里显示「正在读取 {source} 的表名…」；失败时显示原因 +「重试」；不再出现「先去结构页打开一次」。
- 每个源在一次勾选会话里只自动尝试一次；失败后停住，直到按「重试」。
- 不新增 Host 路由、不改 Python、不改 `/sql/catalog` 的「纯读盘、不连库」承诺。

## 非目标

- 不自动取列名：列仍走 `sqlColumnRead` / `describe_table` 的现有按需路径。
- 不为未勾选的源补表名；不改 `/schema`、`list_tables`、`_remember_catalog` 与 `save_catalog` 的行为。
- 不动合并表、结果卡、结构页。

## 已否掉的方案

**B：给 `/sql/catalog` 加一个 `fill` 参数，由 Host 补完缺的源再统一回结果。** 少一个客户端往返，但 `/sql/catalog` 在 `docs/reference.md:58` 的承诺是「只读磁盘、不打开连接、毫秒级」；改成「有缺源时才连库」要在 Host 多一段写逻辑和一批服务端测试，也会让「读补全目录」这件事在两种代价之间跳。用户选 A。

## 怎么做（A）

### 1. 触发时机

进入 SQL 页、以及勾选集合变化或按「重试」时，与现有读目录的 effect（`client.parts/app.js:7154-7158`）同一条路径：`sqlCatalogWanted(...)` 给出缺的 id → `loadSqlCatalog(ids)`。读到 `missing === true` 的条目后，把那些 id 交给新的 `fillSqlCatalog`。

不在每次按键时触发。一个连不通的源（如 `docker-oracle-free`）会在进入页面时付一次连接超时，然后失败停住——这已经在上一轮向用户说明过。

### 2. 条目状态

`sqlCatalog.sources` 的条目继续是 `{tables, truncated, missing}`，多两个可选字段：

- `filling: true` —— 该源的读取在飞；
- `error: <文案>` —— 这次读取失败了（`missing` 仍为 `true`，`tables: []`）。

`sqlCatalogWanted(ids, sources)` 改成：没有条目，或 `missing === true && filling !== true && !error` 的 id 才要发起读取。这样：
- 失败条目不会被自动重试（勾选集合再变也不会把它重新拖起来）；
- 「重试」按钮仍走 `retrySqlCatalog`：删掉条目 + bump `sqlCatalogRetry`，于是重新进入同一条自动路径。

### 3. 两个纯函数加在 `client.parts/app.js` 的 `__test` 导出块

- `sqlCatalogFillPath(id)` → `/schema?datasource=<encodeURIComponent(id)>&limit=2000`。2000 是 Host `CATALOG_TABLE_CAP`（`src/host.js:5344`）——补全最多显示这么多表名；Python 的 `_table_limit`（`server/main.py:206`）会再钳到 `TABLE_LIST_MAX`（默认 5000）。
- `sqlCatalogFillRead(payload)` → `{error: true}`、`{error: <服务端给的 envelope>}` 或 `{ ok: true }`。规则与 `sqlColumnRead` 同族：空响应算失败；`payload.ok === false` 算失败并**保留**服务端给的 `error`（连接超时、权限等原话要能显示）；`ok: true` 且 `tables` 为空数组是合法成功（这个源真的没有表）。
- `sqlCatalogFilling(current, ids)`：把这些条目标 `filling: true`、去掉旧 `error`，保留其余字段。
- `sqlCatalogFillFailed(current, ids, text)`：把这些条目置为 `{tables: [], truncated: false, missing: true, error: text}`（`filling` 去掉）。
- `sqlCatalogFilling` 支持一个可选的 `error` 参数（不传即清掉），所以「重试」路径也能用同一个函数从 `error` 条目切回 `filling`。

### 4. `loadSqlCatalog` 与 `fillSqlCatalog`（都在 `MainPanel` 内）

```
loadSqlCatalog(ids):
  apiGet(sqlCatalogPath(wanted))
  合并 payload.sources
  cold = wanted 中 got[id].missing === true 的 id
  if (cold.length) fillSqlCatalog(cold)
  catch → sqlCatalogFailed(current, wanted)      （不变）

fillSqlCatalog(ids):
  setSqlCatalog(sqlCatalogFilling(current, ids))
  Promise.all(ids.map(async id => {
    try:
      reply = await apiGet(sqlCatalogFillPath(id))          // /schema?datasource=…&limit=2000
      read = sqlCatalogFillRead(reply)
      if (read.error) → 失败(text = failureText(t, envelope, t('sql.suggestCold')))
      back = await apiGet(sqlCatalogPath([id]))             // 重新读一次规范的目录条目
      got = back.sources[id]
      if (!got || got.missing === true) → 失败(t('sql.suggestCold'))   // 写回没生效，也停住
      else → 用 got 替换该条目
    } catch (error) → 失败(failureText(t, body.error || body, message || t('sql.suggestCold')))
  }))
```

两次往返（`/schema` 一次、`/sql/catalog` 一次）是刻意的：`/sql/catalog` 是完成态的规范形状（合并 `<id>.json` 与 `<id>__*.json`、带列名、带 `truncated`），从 `/schema` 的 `tables` 自己拼一份就是两处实现同一条合并规则。

### 5. `sqlSuggest` 与渲染

- `sqlSuggest` 对 `missing` 的源：`filling === true` 时推 `{kind: 'filling', source: id, table: ''}`，否则推 `{kind: 'cold', source: id, table: '', detail: entry.error || ''}`。两个分支（无限定符 / 未解析的点）都要改。
- `SqlSuggest` 的 notes 渲染：
  - `cold`：`fmt(t('sql.suggestCold'), {source})` + 可选原因 span（`dbmcp-sql-suggest-why`，复用 error 行的类）+ 重试按钮（`onRetrySource`，不变）；
  - `filling`：`fmt(t('sql.suggestFilling'), {source})`，没有按钮、不是 option、箭头不落上去。
- 新增文案（`client.parts/dict.js`，en/zh 都要定义且有字面 `t('…')` 调用）：
  - `sql.suggestCold`：en `'{source} could not read its table names'`；zh `'{source} 的表名没读出来'`
  - `sql.suggestFilling`：en `'reading the table names of {source}…'`；zh `'正在读取 {source} 的表名…'`
  - 其余不变。原先「先去结构页」那句只在 `sql.suggestCold` 里，改写后整体消失。

### 6. 文档与变更记录

- `docs/guide.md`「Typing the statement」末段（`:472-475`）与 `docs/guide.zh.md` 对应段（`:236-238`）：冷源那段改成「页面自己读一次它的表名，读完就出现在列表里；读失败会说明原因并给重试」。
- `docs/reference.md:58` 的 `/sql/catalog` 行保持原样（路由行为没变），可补一句面板用 `/schema` 补冷源。
- `CHANGELOG.md` `[Unreleased] › Added` 的补全条目中「a source with nothing cached says that and points at the place that fills the cache — that source's **Structure** view」改为页面自动补表名、失败带原因与重试。

## 约束

- 改 `client.parts/*.js` / `client.parts/dict.js` 后必须 `node dev/build-client.mjs`（`dev/render.test.mjs:10` 读的是构建产物 `client.js`），`client.js` 不手改。
- `dev/i18n.test.mjs`：新 key 两边都在、都有字面 `t('…')` 调用、无死 key，zh 块外不能有中文。
- 所有判断写成纯函数进 `__test` 导出；`SqlPanel` 继续无状态、只收 prop。
- 中文文件只用 `edit`/`write` 工具，不能 PowerShell 重写。
- 提交用显式 `git add <files>`。

## 测试

- `dev/render.test.mjs`：
  - `sqlSuggest`：冷源 `filling` 产出 `filling` note；`cold` 带 `detail`；这两种 note 都不占 option。
  - 渲染：`filling` 行有 `sql.suggestFilling` 且无 `sql.suggestRetry` 按钮；`cold` 行有 `sql.suggestCold`、原因 span、重试按钮且调 `onRetrySource(source)`。
  - 纯函数：`sqlCatalogWanted` 新规则（`filling`/`error` 不再 wanted；absent 与新鲜 `missing` 仍然 wanted；有答案不 wanted）；`sqlCatalogFilling`、`sqlCatalogFillFailed`、`sqlCatalogFillPath`、`sqlCatalogFillRead`（成功空表、失败保留 envelope、空响应失败）。
  - 结构检查：`appSource` 里同时有 `apiGet(sqlCatalogPath(wanted))`、`apiGet(sqlCatalogFillPath(`、`sqlCatalogFailed(current, wanted)`。
- `npm test` 全绿（i18n、docs.check、changelog.check 随之过）。
- 真机冒烟：清掉某源的 catalog 文件后进入 SQL 页，下拉短暂显示「正在读取…」后表名可出现；把它改成连不上的目标，显示失败原因与重试按钮，点重试会再试一次。
