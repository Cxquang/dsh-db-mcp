# SQL 页：来源列、按源分块、表头排序与列过滤

日期：2026-12-05
状态：已实现（v3.1.0 起发布）

## 为什么

SQL 页已经能把一条语句扇出到多个源（`execute_sql_many`）并给出一张合并表，但用它的人看不出两件事：

1. **哪些行来自哪个库。** `merge_rows()` 把各源的行按源顺序摞起来，摞的那一刻来源就丢了，`merged` 只有 `columns / rows / rowCount / truncated / partial / order`。用户在面板里看到 406 行，无法判断某一行是 `postgres` 还是 `trace-demo`。
2. **每源的行数对不对。** 面板从 `settings.limits.maxRows`（AI 调用的默认行数，现为 200）取 `max_rows` 发给服务器，服务器按源截断，返回的每源结果里带 `truncated: true`，但卡片只读 `rowCount`，于是 `200 行` 读起来像"这个库只有 200 行"。用户实测：`count(*)` 是 304，面板显示 200。

第三个诉求是查询本身要顺手：点表头排序、按列过滤，像 DBeaver 那样，而不是在单独的输入框里拼 `-col` 字符串。

## 目标

- 合并表里每一行都能看出它来自哪个源。
- 每源结果在视觉上是一个有边界的块，失败的是红色边界块。
- 每源卡片说清"这一源被截断了"，而不是把截断后的行数当作总数。
- 点表头排序（升 → 降 → 原顺序），按列过滤，两者都在浏览器里做，不重新查库。
- SQL 页自己带行数上限，不再借用 AI 调用的 200。

## 非目标（明确不做）

- 不做跨库聚合（`sum`/`count` 跨源求和）。扇出仍然是"每源各跑一遍"，SQL 页不做分布式查询。
- 不做分页、不做导出 CSV、不做列宽记忆。
- 不改 `execute_sql_many` 的对外参数语义；agent 侧的 `order_by` 保留。
- 不给每源卡片加"再查一次 count(*)"。面板不知道真实总数，就不声称知道。

## 约束

- 合并只在各源列名集合完全一致（大小写不敏感、同序）时发生，`mergeSkipped` 说明原因 —— 既有规则不动。
- `merged.columns` / `merged.rows` 的形状不能变：`src/tools.js` 的 `renderResult` 按"顶层有 columns+rows"渲染，agent 侧文本输出依赖它。
- 行数：`max_rows` 每源语义，服务端 `HARD_MAX_ROWS = 2000` 是硬上限（`server/main.py:39`），面板输入框最大也到 2000。
- 面板重构后必须过 `dev/build-client.mjs --check`、`dev/render.test.mjs`、`dev/i18n.test.mjs`（en/zh 键集相同、无死键）、`dev/aggregate.test.py`、`dev/main.test.py`。
- 中文文案用 `edit` 工具写，避免 PowerShell 重写 UTF-8。

## 方案（已在对话中定选）

**A（选定）每源一张有边界的卡片 + 合并表加「来源」列**

卡片加边框（失败红边），合并表最左加一列来源，行内带颜色块；同一源连续出现时在换源处加一条更粗的分隔线。

**B 合并表按源分段，每段一张小表**

分界线最清楚，但排序失效：排序只能在段内。与"点表头全局排序"直接冲突，弃。

**C 只用交替底色区分，不加来源列**

省一列宽度，但要对着图例找颜色，也没法复制时知道来源。信息量不够，弃。

## 已定的做法（这些是我的判断，不是用户逐条指定）

### 1. 来源要由服务器给

`merged` 增加 `rowSources: string[]`，与 `rows` 等长，`rowSources[i]` 是产出 `rows[i]` 的那个源 id。它是**平行数组**，不塞进 `rows` 里：`columns`/`rows` 形状不变，agent 侧渲染零改动，drift 检查也不受影响。

`merge_rows()` 在摞行前就知道行的来源，排序（服务器侧）时把 `rowSources` 一起排，保证下标始终对齐。

### 1b. 合并表"被砍短"与"有源被截断"是两件事（builder check 后修正）

原稿写"合并表被 `merge_limit` 砍短时标已截断"，并把它和"每源截断"混在一起。实际上：

- `merge_limit` 恒为 `HARD_MAX_ROWS = 2000`（`server/main.py:1465`），是合并表自己的硬顶。
- 每源 `max_rows` 截断走的是 `merged.partial`（`server/aggregate.py:418-420`）。

所以行数框填 50、两源 304+6 时，合并表是 **56 行**，`merged.truncated` 为 **false**（56 < 2000），但它**确实不是完整答案**（两个源都被截了）。合并表的徽章因此按两件事分别说：

- `merged.truncated` → 只有 2000 那道坎砍掉行时才出现，文案带总数（`stackedTotal`）。
- `merged.partial` → 已有 `sql.partial` 徽章，覆盖"有源失败或被截断"。

`stackedTotal` 只服务第一种，即"2000 行（共 18742 行）"这种句子。**不改 `merge_limit` 的取值**，不动 `dev/main.test.py:363` 的断言。

### 2. 每个源一张卡片

`.dbmcp-sql-source` 加边框、圆角、内边距；`is-error` 用错误色边框。失败的源把 `failureText` 放进同一个框里，不裸挂在页面上。

### 3. 截断要说出来

每源卡片在 `rowCount` 后追加 `"（已截断）"`（新字典键 `sql.truncated`），依据服务端已有的 `entry.truncated`。

合并表若被砍短，标 `sql.truncated` + 显示 `stackedTotal`。

### 4. 行数上限是页面自己的

删掉"借用 `settings.limits.maxRows`"这段，改成一个数字输入框：

- 默认 **2000**，可改，范围 1–2000，`max_rows` 显式随每次请求发出。
- 值存进面板记忆（`PANEL_KEY`），下次打开还在。

### 5. 排序在浏览器里

合并表表头可点：第一次升序 ▲，第二次降序 ▼，第三次回到原顺序（各源摞起来的顺序）。排序键支持数字和字符串混排（数字优先比较，`NULL` 两个方向都靠后，与服务器 `_order_key` 同一套规矩）。

- 面板**不再发 `order_by`**：删掉"合并结果排序"输入框和 `sqlOrderByText` 状态，`sql.orderBy` / `sql.orderHint` 两个字典键一并删除（否则 i18n 的死键检查会红）。
- `execute_sql_many` 的 `order_by` 参数保留给 agent，语义不变。

### 6. 过滤在浏览器里

表头下面一行输入框，每列一个，不区分大小写的包含匹配；表头旁显示 `显示 N / M 行`。过滤与排序同时生效，顺序：先过滤再排序。

### 7. 来源列何时出现，以及它是不是一列（builder check 后补全）

合并结果里**有两个及以上源贡献了行**时才画来源列；只有一个源时它是噪音，不画。

来源列是**真列**：带表头「来源」，可以点它排序（点一次按源 id 分组相邻，再点反转，第三下回到摞起来的顺序），也给一个过滤框。理由：把同一库的行聚在一起是这一列最大的用处，不给它排序等于只做了一半。`DataTable` 因此接受一个可选的额外列描述，由 `SqlPanel` 传入，`DataTable` 本身不合成列。

"第三下回到原顺序"的含义：没有其它排序时是各源摞起来的顺序；来源列排序时回到同一件事。

### 8. 颜色：4 个语义色 + 品牌色，超过 5 个源就重复（builder check 后修正）

原稿说"8 色取自现有变量"。实际上 `client.parts/style.js` 的颜色词表只有 `--dsw-alias-brand-primary` 与 `--dsw-alias-state-{success,warning,error,idle}-primary` 五个可用色相，其中 error 已被失败边框占用。所以：

- 固定 5 个类 `dbmcp-src-1` … `dbmcp-src-5`，按源在 `sources[]` 的下标取模分配，第 6 个源起颜色重复。
- 颜色重复不是问题：来源列的**文字**是源 id 本身，颜色只是加速扫读。
- 不新增十六进制色值（唯一的先例 `#b8860b` 是暗金色慢查询标记，不复用），也不写死浅色/深色两套；用现有 alias 变量，主题切换自动跟随。

### 9. 排序/过滤状态住在主面板里（builder check 后定）

`SqlPanel` 现在没有自己的 `useState`，全部状态在 `MainPanel`（`client.parts/app.js:3408-3421`），且 `dev/render.test.mjs:23` 的 `useState` 桩把 setter 设成空函数——组件内的状态**在测试里根本驱动不了**。

所以排序（列 + 方向 + 第几轮）与每列过滤文本都作为 props 传进 `SqlPanel`，状态放在 `MainPanel`，可断言、与 `ticked`/`orderBy` 同一套路。排序/过滤是**面板内**的事，不进 `PANEL_KEY` 记忆；换一次新结果就清空（新结果的新行和新列，旧过滤条件没意义）。

### 10. 验收里的数字是人工冒烟，不是 CI 断言（builder check 后定）

`postgres` 304 行、`trace-demo` 6 行、310 / 56 这类数字来自用户本机的 runtime（`postgres` 与 `gauss-sample` 其实指向同一个库 `127.0.0.1:15432/postgres`，所以用户截图里 406 = 200 + 200 + 6 是同一份数据查了两遍）。仓库里没有这些 fixture。

因此：**CI 里断言形状**（来源列下标对齐、`rowSources` 与 `rows` 等长、排序后仍对齐、过滤计数、截断徽章的出现条件、表头点击的三段循环），数字级验收由人工在两库上做一次。不新增 fixture harness。

### 11. 行数框的上限写 2000 是客户端常量（builder check 后确认）

`HARD_MAX_ROWS` 由环境变量 `DB_MCP_MAX_ROWS_HARD` 决定，默认 2000，**没有暴露给任何客户端**（`sqlArgsOf` 的白名单里没有它）。行数框的 max 写 2000（与 `src/host.js:2646` 的 `ROW_LIMIT_CAPS.maxRows` 一致）；若某次安装把 env 调低，服务器会静默夹紧，卡片上报真实行数，用户能从数字看出差别。不为此新增一个 IPC 字段。

## 需求边界（验收）

1. 勾 `postgres` + `trace-demo`，跑 `select id, sku, qty from stock_move`，行数框填 500：卡片分别显示 `304 行` 与 `6 行`（不截断），合并表 310 行，来源列显示两个不同的颜色块。
2. 行数框填 50：两张卡片各自标"（已截断）50 行"，合并表 56 行并带 `部分` 徽章（不是"已截断"：56 < 2000）。
3. 点 `qty` 表头两次：全表按 `qty` 降序，来源列跟着换位，颜色仍对；再点一次回到摞起来的顺序。
4. 在 `sku` 列过滤框输入 `0002`：只剩匹配行，表头显示 `显示 2 / 56 行`。
5. 只勾一个源：不画来源列。
6. 一个源失败：失败那张卡有红边框，其余卡正常。
7. `dev/render.test.mjs`、`dev/i18n.test.mjs`、`dev/aggregate.test.py`、`dev/main.test.py`、`node dev/build-client.mjs --check`、`npm test` 全绿。

## 留给实现者的

- 表头点击与过滤框的具体 DOM 结构与无障碍属性（`aria-sort`）。
- 来源列的单元格长什么样（颜色块 + id 文本的具体排布）。
- 拆分任务与测试写法。

## 规模

中等改动：`server/aggregate.py` 一处（provenance + stackedTotal）、`client.parts/app.js`（卡片、表头、过滤、行数框、状态）、`client.parts/style.js`（卡片边框 + 5 色）、`client.parts/dict.js`（增删键）、`client.js` 重建，加两套测试与文档（`docs/guide.md` / `docs/reference.md` / CHANGELOG）。
