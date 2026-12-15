# SQL 页：把执行按钮做成主操作，并让语句框按元数据补全

日期：2026-12-14
状态：待批准（未写代码）

## 为什么

用户提了两件事，指向同一个毛病：这一页看起来像工具栏，不像一个能写语句、能执行的地方。

1. **执行按钮太小、不明显。** `client.parts/app.js:1319` 用的是 `dbmcp-btn is-small is-primary`，`is-small`（`client.parts/style.js:285-289`）把字号压到 12px、内边距压到 `3px 9px`，实际高度约 26px，和紧挨着的「折叠全部 / 展开全部」两个小按钮同高同重。整行读起来是三个同级的小控件，而其中只有一个会真的执行语句。
2. **写语句全靠记忆。** 语句框（`client.parts/app.js:1265-1272`）就是一个裸 `textarea`，没有 `onKeyDown`、没有快捷键、没有任何提示。表名和列名要去「数据源」页翻，翻到再回来手抄。用户举的参照是 DBeaver：在那里输入 `from ` 之后表名会浮出来，输入别名加一个点，那个表的列会浮出来。

两件事都不改变这一页的语义——仍然是「一条语句，在勾选的每个数据源上各跑一次」——只是让它像样。

## 已否掉的方案

**C：完整 SQL 解析器（词法 + 语法树）。** 真正的 DBeaver 深度：别名作用域、子查询、多表 JOIN 消歧、函数签名、`select *` 展开。否掉的理由是工作量比 B 大一个数量级，而这一页的语句是**手写的、短的、临时的一条**——不是要维护的脚本。为它建一个语法树，维护成本会长期压在这一页上。

**A：只补表名和关键字。** 复用现成的 `GET /api/schema?datasource=<id>` 拿表名，做前缀匹配。改动最小，但列名完全帮不上——而用户举 DBeaver 作参照，要的正是列名。否掉。

**把三个刷新预算式的"配置"塞进补全里**（比如让用户选补全要不要连库）。否掉：多一个开关就多一个"为什么我的补全不出来"。

## 目标

- 执行按钮成为这一页唯一显眼的主操作：更大、更实、带快捷键提示。
- `Ctrl+Enter` 在语句框里直接执行（不必去点按钮）。
- 语句框按下表补全：表名、列名、SQL 关键字。
- 补全**有作用域**：`from customer c` 之后敲 `c.`，只出 `customer` 的列；没有别名时敲表名加一个点同理。
- 列名**真的能出来**，不是只有表名。这是这条需求能不能算完成的分界线。
- 补全读不到的元数据，说清楚是没读出来，而不是静默不出东西。

## 非目标

- 不做下拉框跟随光标。v1 的下拉贴在语句框下方、与框同宽。跟随光标要一个隐藏的镜像元素量出坐标，是另一件事。
- 不解析子查询、CTE、`select *` 展开、函数签名、`insert into t (…)` 的列清单。
- 不补 `schema.table` 里的 schema 段：v1 只给不带 schema 的表名。
- 不改 `execute_sql_many` 的契约、`/sql` 路由、`sqlArgsOf` 白名单。
- 不改合并表、结果卡、折叠按钮的任何行为。
- 不为补全新增设置项。

## 约束

- `dev/i18n.test.mjs`：新增键必须在 en / zh 两边都在、都有字面 `t('…')` 调用、且不得有死键。
- `client.parts/*.js` 改完必须 `node dev/build-client.mjs`；`npm test` 首行 `--check` 会因 stale `client.js` 失败。`client.js` 是生成物，永不手改。
- 提交用显式 `git add <files>`。
- `SqlPanel`（`client.parts/app.js:978`）必须保持**无状态、纯展示**：它现在连 `useState` 都不用，`dev/render.test.mjs:3817+` 正是靠这一点用两个 prop 把它渲染到任意状态。补全的**判断**逻辑不能落进它。
- `dev/render.test.mjs:10` 读的是构建产物 `client.js`，不是 parts。

## 已定的做法

### 一、执行按钮（先做，独立可交付）

1. `client.parts/app.js:1319` 去掉 `is-small`，改为 `dbmcp-btn is-primary dbmcp-sql-run`。
2. 新增 `.dbmcp-sql-run`（`client.parts/style.js`，紧跟 `.dbmcp-btn.is-small` 之后）：
   `font-size: 14px; padding: 9px 18px; border-radius: 9px; font-weight: 600;`
   保持 `is-primary` 的填充色不变——它是全页唯一填充控件这条既有约定（`style.js:265-276` 的注释）已经写明。
3. 按钮内容改成「文案 + `<kbd>` 提示」：`h('span', null, label)` 加 `h('kbd', { className: 'dbmcp-kbd' }, t('sql.runKey'))`。`kbd` 用等宽小字、低对比度，不抢文案。
4. 语句框加 `onKeyDown`：`(event.key === 'Enter' && (event.ctrlKey || event.metaKey))` 时 `event.preventDefault()` 并调 `onRun()`。下拉打开时 Enter 的语义归下拉（见三），两者不冲突。
5. 新增键：`sql.runKey` = `Ctrl+Enter` / `Ctrl+Enter`（两边同值，快捷键名不翻译）。

### 二、补全索引从哪来（这条决定成败）

**实测的事实**：本机 `C:\Users\administor-\.dsh\db-mcp\catalog\` 下的缓存，表名很多、列名极少：

| 源 | 表数 | 有列名的表 |
|---|---|---|
| `postgres` | 714 | 2 |
| `gauss-sample` | 1026 | 18 |
| `trace-demo` | 505 | 14 |
| `record` | 496 | 2 |

所以「只读缓存」这条路会让表名可用、列名几乎永远不出来——那就退化成方案 A。而「全量连库补」是几千张表，不可能。

**取法是两层**：

1. **表名：读缓存，一次拿全。** 新增 Host 路由 `GET /plugins/db-mcp/api/sql/catalog?datasources=<id>,<id>`，Host 直接读 `join(dir, "catalog", …)` 下的 JSON——不连库、不经 Python、毫秒级。读哪些文件按 `<id>.json` 与 `<id>__*.json` 的**目录列举**匹配，不在 Host 里重写 `server/store.py:368 catalog_path` 的 schema 命名规则（重写就是两处实现同一条规则，早晚漂移）。
   返回：`{ok:true, sources:{<id>:{tables:[{name, columns:{<col>:<type>}}], truncated:false}}}`。
   单个源的表名超过 2000 条时截断并置 `truncated`，页面提示"表名太多，补全只覆盖前 2000 张"。
2. **列名：按语句里真的出现过的表，现场取一次。** 复用已有路由 `GET /api/schema?datasource=<id>&table=<name>`（`src/host.js:5337 inspectSchema`，走 `describe_table`，`audit:false`）。只对**光标所在作用域里的表**取，一次一张，结果按 `(源, 表)` 缓存在 `MainPanel` 的 state 里，本会话不再重复请求。
   这一步有个顺带的好处：`describe_table` 会经 `_remember_catalog`（`server/main.py:273`）把列写回磁盘缓存，所以补全用得越多，下次开会话缓存越暖。

取不到时说清楚：某张表的列读失败，下拉里那一行显示"列没读出来"并给一次重试；不是静默空列表。

**同名表在多个勾选源里都有时**（`stock_move` 就同时在 `postgres`、`trace-demo`、`gauss-sample` 里；本机 1087 个缓存表名中有 1025 个出现在 ≥2 个源的缓存里）：取**并集**——每个勾选源各取一次列，重名列只出一次，类型取第一个有类型的（空类型不算），行的详情标出所属源。和合并表的「来源」列是同一个思路，读者不用再猜"这列到底是哪个库的"。同一源里同时有 `<id>.json` 与 `<id>__<schema>.json` 时同样合并。

### 三、补全的交互

- **触发**：输入、移动光标、点选之后都重新计算。以下任一成立就打开下拉：
  1. 光标所在的当前词长度 ≥ 1（正在打一个词）；
  2. 光标紧跟一个 `.`（刚打完别名）；
  3. 光标紧跟一个空格，且作用域里至少有一张**已解析**的表（`from stock_move where ` 这一下——此时词长为 0、没有点，但读者显然在等列名）。
  `Ctrl+Space` 在以上都不成立时强制打开（空框里按它出关键字和表名）。
- **位置**：贴在语句框正下方，与框同宽，`position: absolute` 于一个 `position: relative` 的包裹层内，`max-height: 220px` 可滚。**不跟随光标**（见非目标）。
- **列表行**：`名称` + 右侧灰色 `详情`。表 → 详情是所属源；列 → 详情是类型；关键字 → 无详情。
- **排序**：前缀匹配优先，其次子串；同分按名称字典序；上限 12 条。大小写不敏感。
- **键盘**：`↓`/`↑` 移动高亮（循环），`Enter`/`Tab` 接受，`Esc` 关闭，继续输入即过滤。下拉打开时 `Enter` **不接受换行**、`Tab` **不移动焦点**——这是必须的，否则补全会毁掉正常的换行和缩进。
- **接受**：把 `sqlWordAt` 给出的 `[start, end)` 换成本条目的 `insert`。列条目补成 `别名.列名`（有别名时）或裸列名。
  - 点在光标前时，`sqlWordAt` 的词是点**之后**那截（`sm.w` → 词 `w`，区间从 `w` 起；`sm.` → 空词，区间 `[caret, caret)`）。**替换区间只覆盖点之后的部分，绝不覆盖已打的 `sm.`**——否则 `sm.` 会被替换成 `sm.sm.id`。因此列条目的 `insert` 在"光标前是点"时**不带限定符**，只写裸列名；在"光标前不是点"时（`where ` 之后直接接受）才写 `别名.列名`。
  - 一句话：`insert` 与替换区间必须成对推导，不能各写各的。

### 四、作用域解析（粗，但够用）

一个纯函数 `sqlScope(text, caret)`，只看光标**之前**的文本：

1. 用正则扫 `\b(from|join)\s+([\w."]+)(?:\s+(?:as\s+)?([\w]+))?`，取所有匹配，得到 `[{name, alias}]`。
2. 别名黑名单：`where|on|group|order|having|limit|offset|join|inner|left|right|full|cross|union|set|values|using`——`from a join b` 里的 `join` 不能被当成 `a` 的别名。
3. **只认已解析的表**：`sqlScope` 只返回在目录里存在（或用户已接受过）的表；正在输入的那个词本身永远不进作用域——`from stock_` 不能因为匹配了正则就当成一张叫 `stock_` 的表去取列。实现上：`sqlScope` 返回原始匹配，另加一个纯函数 `sqlResolvable(scope, catalog)` 用目录过滤，取列前必过这一步。
4. `sqlWordAt(text, caret)` 给出光标所在的词与它的区间；若光标前一个字符是 `.`，则回看这个点之前的那段标识符，在作用域里按**别名优先、表名其次**解析出是哪张表，只出它的列。
5. 没有点、也不在任何表的上下文里 → 出关键字 + 表名。
6. 没有点、但作用域里有已解析的表（`from stock_move where `、`from a join b where `）→ 出**这些表的列（多表时合并，重名列只出一次，详情标源）+ 关键字**；不出表名（此刻读者要的是列）。

不建语法树，不处理子查询嵌套的作用域覆盖。够用即可；`sqlScope` 是纯函数，边界情况在测试里钉住。

### 五、状态放在哪

- `MainPanel`（`client.parts/app.js:4271+`）新增：
  - `sqlCatalog`：`{sources:{id:{tables:[…]}}}`，首次进入 SQL 页时按 `sqlTicked` 取一次；勾选变化时增量取新勾的源。
  - `sqlColumns`：`{ "<源>\u0000<表>": {columns:{…}} | {loading:true} | {error:"…"} }`，本会话缓存。
  - `sqlSuggest`：`{open, index}`。
- `SqlPanel` 只多收几个 prop：`catalog`、`columns`、`suggest`、`onCaret`、`onSuggestOpen`、`onSuggestIndex`、`onAccept`、`onNeedColumns`。它仍然不持有任何状态——`onKeyDown` 里只负责把「光标在哪、按了什么键」报上去。
- 全部**判断**逻辑写成纯函数并进 `__test` 导出块（`client.parts/app.js:11911`）：`sqlWordAt`、`sqlScope`、`sqlResolvable`、`sqlSuggest`、`sqlRank`。

### 六、请求的节制

- 取目录：只在进入页面和勾选集合变化时发，**不在每次按键时发**。
- 取列：只在「作用域里出现了缓存里没有列的表」且该表未被请求过时发；同一张表一次会话只发一次。`loading` 期间不重复发。
- **正在输入的那个词不算一张表**：取列前必须先过 `sqlResolvable(scope, catalog)`——表名得在目录里（或用户已从下拉里接受过）。`from stock_` 里那个 `stock_` 匹配了正则但不在目录里，**不发请求**。这条是"输入不触发任何网络请求"能成立的前提。
- 输入不触发任何网络请求。

**下拉里的三种非正常行**（点上下文里列表是列、不是表行，所以状态行要自己占一行）：

- 加载中：列表底部一行灰色"正在读 `stock_move` 的列…"，不带可选项，`Enter` 跳过它。
- 读失败：底部一行红字"`trace-demo` 的列没读出来" + 一个"重试"链接；点它或再次进入同一上下文都重发一次。这一行**不占高亮位**，`↑`/`↓` 不落在它上面。
- 一个源成功一个源失败：成功的列照常列出（详情标源），失败的那行追加在底部——并集里缺哪一块要看得见。

## 验收

- 打开 SQL 页，勾两个源，执行按钮明显大于旁边两个折叠按钮，且带 `Ctrl+Enter` 提示。
- 语句框里按 `Ctrl+Enter` 直接执行，和点按钮等效。
- 输入 `from stock_` 浮出 `stock_move`；选中后语句完整。
- 输入 `from stock_` 时**没有发出任何列请求**（表名还在打，不是一张表）。
- 输入 `from stock_move sm where sm.` 浮出的全是 `stock_move` 的列，带类型；选中后变成 `sm.<列名>`，**不会变成 `sm.sm.<列名>`**。
- 输入 `from stock_move where ` 浮出列名（无别名时用裸列名）+ 关键字，不出表名。
- 勾两个都有 `stock_move` 的源，敲 `sm.`：列是两边并集，重名列只出现一次，详情标出它来自哪个源。
- `Enter` 在补全打开时接受当前项，**不换行**；`Tab` 接受，**不跳焦点**；`Esc` 关闭。
- 列读不出来的源：下拉里那一行明说没读出来，可重试，不是空列表。
- `npm test` 全绿；新增纯函数各有正反例；`dev/i18n.test.mjs` 通过（新键 en/zh 成对、无死键）。
- 无补全的旧行为（纯手写、粘贴、`Ctrl+Enter` 之外的一切）完全不变。
