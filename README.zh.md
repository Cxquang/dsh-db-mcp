# dsh-db-mcp

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![npm](https://img.shields.io/npm/v/dsh-db-mcp.svg)](https://www.npmjs.com/package/dsh-db-mcp)
[![npm downloads per month](https://img.shields.io/npm/dm/dsh-db-mcp.svg?label=downloads%2Fmonth)](https://www.npmjs.com/package/dsh-db-mcp)
[![npm downloads in total](https://img.shields.io/npm/dt/dsh-db-mcp.svg?label=downloads%20total)](https://www.npmjs.com/package/dsh-db-mcp)

[English](README.md) | 中文

> **个人维护分支。** 这个仓库是 [Cxquang/dsh-db-mcp](https://github.com/Cxquang/dsh-db-mcp)，基于 [halcyon6669/dsh-db-mcp](https://github.com/halcyon6669/dsh-db-mcp) 3.7.0，新增了**达梦 DM8** 数据库支持（见下文「达梦数据库（DM8）」）。

一个 [DSH](https://github.com/deepseek-ai/deepseek-harness) 插件，把你的数据库直接交给智能体。连接只需登记一次，之后直接提问——它在对话里调用 MCP 工具查库，再把答案带回来。

**最省事的那条路，就是你原本已经走过的那条：** 把 DBeaver 里已有的连接导进来，连保存过的口令一起，一个字都不用重打。

## 四件你不用做的事

- **不用重打连接串。** 导入器读取 DBeaver 工作区的 `data-sources.json`，再用 DBeaver 自带的密钥解密 `credentials-config.json`——主机、端口、库名、用户**和已存口令**一次到位。勾选、导入，结束。已经登记过的地址会被标出来，同一个连接不会重复添加。
- **不用配置 DSH。** bundle 只插入一行 Loader 记录；插件自己拉起 Python MCP 服务、自己注册工具——不需要 `dsh-mcp-client` 那一行，不用手改 JSON，不用导环境变量。
- **不用手工准备 Python 环境。** 不用自己建 venv、不用手跑 `pip install`：面板会找解释器、建 `.venv`、装驱动包，入口在 **运行时诊断 → 安装 / 修复依赖**。
- **不用每次从头再来。** 面板会停在上次离开的那个页签，搜索框、追踪页的输入和没填完的新数据源都还在，上次跑出来的追踪图和关系图也还在——位置和草稿存在浏览器里，口令从不写入；结果里的那些行只留在内存中，不写到存储里。

## 一张图看懂

左边是在面板里要做的事，右边是有数据源之后、在对话里发生的事。

![从 DBeaver 连接到对话里拿到答案](https://raw.githubusercontent.com/halcyon6669/dsh-db-mcp/main/asset/usage-guide.zh.png)

## 界面截图

**数据源列表。** 顶部一条健康概览——`MCP 服务正常`、`总连接 6`、`6 正常`，异常的那几条一点就能筛出来；下面是每个数据源一行：引擎徽标、只读／可写开关（打开可写才多出 `DDL`）、目标地址、最近一次探测回来的版本横幅，以及**每次工具调用要用的标识符**，一点即复制。探测失败的那条就地把完整报错摊开，旁边一键复制。十二个页签在它上面——**新建数据源** 和 **从 DBeaver 导入** 排在最前，然后是关系图、场景、追踪、SQL 与分享。底部那张卡片说明哪些会话被限制在哪些数据源上。

![数据源列表](https://raw.githubusercontent.com/halcyon6669/dsh-db-mcp/main/asset/source-list.png)

## 一份数据源，所有 DSH 通用

注册表放在 `~/.dsh/db-mcp/`（`datasources.json` + `secrets.json`，权限 `0600`），不属于某个 profile。所以：

- **桌面端、Web 端装哪个都行，也可以都装**——读的是同一份文件，一处导入，处处可见。
- **同时开多个 DSH 窗口也没问题。** 每个实例起自己的 Python 服务，第一个占住 HTTP 端口，后面的自动顺延到下一个空闲端口，不会因为端口冲突起不来。
- **升级、重装都不用重配。** 数据源、分组、设置、审计日志都保留，只有插件代码被替换。

## 同一个服务，也给你的其它 agent 用

面板把同一个 MCP 服务以 streamable HTTP 暴露出来。**接入其它客户端** 标签会显示地址（`http://127.0.0.1:8765/dsh-db-mcp`），并支持一键写入：

| 客户端 | 写入形式 |
| ------ | -------- |
| VS Code / VS Code Insiders | `mcp.json` 里的 HTTP 条目 |
| Cursor | `~/.cursor/mcp.json` 里的 HTTP 条目 |
| Claude Code | `~/.claude.json` 里的 HTTP 条目 |
| Claude Desktop | `claude_desktop_config.json` 里的 stdio 条目 |
| Codex CLI | `~/.codex/config.toml` 里的 `[mcp_servers.dsh-db-mcp]` |

JetBrains Air 或任何支持 MCP 的客户端，把这个地址填进去同样能用。数据源、只读标记、DDL 开关与审计日志是共享的；工具清单与会话级限制只存在于 DSH 内。[安全](docs/safety.zh.md#哪些规则在-dsh-之外仍然生效) 一页有逐项对照表，[接入其它客户端](docs/clients.zh.md) 讲端点怎么配。

## 不用 DSH

完全没装 DSH 的机器——只有 Cursor、Claude Code、Codex CLI——也能通过随包附带的命令行用同一批数据源：

```sh
npm install -g dsh-db-mcp
dsh-db-mcp setup                       # 找 Python、建 venv、装驱动，并在桌面留一个入口
dsh-db-mcp ui                          # 面板，开在浏览器里，监听回环端口
dsh-db-mcp client-config cursor        # 写 ~/.cursor/mcp.json，保留它原有的其他条目
```

打开 `ui` 打印的链接，在页面里新增或导入数据源、点一下 **测试**，再回来跑 `client-config`。数据源的所有事情——新增、导入、编辑、删除、测试、以及每一次权限变更——都在那个页面里做，这样规则只有一份；过去和它们重叠的那几个命令已经去掉，终端对它们只会说 `unknown command: <词>` 并退出 2。剩下的是 `setup`、`ui`、`mcp`、`client-config` 和 `help`，动的是面板用的同一份 `~/.dsh/db-mcp` 文件，所以一台机器上想用面板、命令行或两者都用都行，不需要迁移任何东西。密码在页面里输入，从不作为命令行参数；页面里每一次放宽权限都要手输确认词。`ui` 就是把同一个面板从包里起来、后面没有 DSH：它打印一个十分钟内有效的启动链接，而只有 DSH 智能体在场才有意义的那些控件，页面里没有，服务端也会拒绝。[docs/cli.zh.md](docs/cli.zh.md) 是完整的一页，包括升级或卸载之后启动器去哪里找这个包。

## 运行要求

| | 要求 |
| --- | --- |
| DSH | `>= 0.2.0-rc.2`（写在 `engines.dsh` 里） |
| Node.js | 用 DSH 自带的运行时（24.x）。插件只在**进程内 SQLite 探测**里用到 `node:sqlite`（需 **22.5+**）；拿不到就改用 Python 驱动，面板会如实说明 |
| Python | 自带服务需要 **3.10 及以上**（`mcp`、`psycopg`、`oracledb`、`pydantic` 都要求 3.10+；实测 3.13）。venv 由面板创建，你只需要 `PATH` 里有一个解释器，或在插件配置里指定 `pythonPath` |
| 数据库驱动 | 由面板装进那个 venv：`mcp`、`psycopg[binary]`、`py-opengauss`、`PyMySQL`、`oracledb`、`cryptography`。SQLite 不需要额外驱动；**达梦 DM8 需要另装官方 `dmPython`**（见下文「达梦数据库（DM8）」） |
| 系统 | Windows / macOS / Linux。venv 路径（`.venv/Scripts/python.exe` 与 `.venv/bin/python`）和 DBeaver 工作区位置都按平台自动探测 |

## 运行

```sh
dsh plugin --profile desktop add dsh-db-mcp   # 桌面端
dsh plugin --profile web add dsh-db-mcp       # Web 端
```

`--profile` 指定装进哪个 profile（随 DSH 提供的是 `desktop` 与 `web`，其它名字首次使用时自动创建）。卸载用
`dsh plugin --profile desktop remove dsh-db-mcp`。

然后：

1. 侧栏 → **数据源**。
2. **从 DBeaver 导入** → 勾选连接 → **导入所选**。
3. 问智能体一句：*「我的 Chinook 库里有哪些表？」*

如果某条连接在 DBeaver 里没保存口令，卡片会显示**无密码**；打开该数据源补一次即可——口令只写进 `secrets.json`，不会再回到页面上。

想从零开始也行：**新建数据源**里粘一条连接串（`postgresql://user:pw@host:5432/db`、JDBC URL、Oracle TNS 描述符或 `.db` 路径），表单会自动填好；保存旁边的**测试**按钮会先真的登录一次，再让你保存。

### 达梦数据库（DM8）

这个分支在 PostgreSQL、openGauss、MySQL/MariaDB、Oracle、SQLite 之外新增了对**达梦 DM8** 的支持（类型 `dameng`，默认端口 `5236`）。

- **驱动要先装好。** 达梦用的是官方 `dmPython` 驱动，它不在面板自动安装的那组 pip 包里，也不随普通 pip 环境预装。请从达梦的安装介质或客户端目录里取出与插件 Python 版本、位数匹配的 `dmPython` 轮子（本机为 CPython 3.12、64 位 Windows），安装到插件的 venv 里：`~/.dsh/db-mcp/.venv/Scripts/python.exe -m pip install <dmPython 的 .whl 路径>`（Linux/macOS 对应 `.venv/bin/python -m pip install …`，取 `manylinux` 轮子）。装完在 **运行时诊断** 里确认能看到 `dmPython`。
- **连接串。** `dameng://用户@主机:端口` 即可（库名可省，驱动按实例寻址）；要固定模式就填表单里的「模式」，或写 `?schema=模式名`。也支持 `jdbc:dm://主机:端口?schema=模式名` 与从 DBeaver 导入。
- **模式与元数据。** 未指定模式时默认取登录用户的大写名。表、列、注释、索引、行数估计、外键都从 `ALL_TABLES` / `ALL_TAB_COLUMNS` / `ALL_CONSTRAINTS` 等 Oracle 风格的字典视图读取；达梦的 `ALL_OBJECTS` 没有 `oracle_maintained` 列，因此达梦走单独的查询分支，不复用 Oracle 的目录过滤。
- **查询与只读。** 分页用 `FETCH FIRST n ROWS ONLY`，执行计划用 `EXPLAIN FOR <语句>`；只读数据源的查询会先 `ROLLBACK` 再 `SET TRANSACTION READ ONLY`。
- **超时说明。** `dmPython` 2.6.1 的 `connection_timeout` 是整个会话的截止时间而不是登录预算（连接后过了这个秒数，后面每条语句都报 `[CODE:-608]请求执行超时`），所以本插件不向驱动传它，连接预算交给插件自己的连接超时机制。

## 智能体拿到的工具

| 工具 | 作用 |
| ---- | ---- |
| `mcp__db__list_datasources` | 已登记的数据源：id、类型、目标、是否只读 |
| `mcp__db__list_tables` | 某个源里的表与视图，覆盖该账号能读到的所有 schema |
| `mcp__db__describe_table` | 列、类型、可空、主键，外加索引、注释与行数估计 |
| `mcp__db__list_edges` | 关系图：什么连什么，每条边的状态与计数 |
| `mcp__db__propose_relation` | 记下目录里没有声明的 join |
| `mcp__db__discover_relations` | 把声明的外键导入关系图 |
| `mcp__db__mine_relations` | 从审计日志里已有的语句挖掘 join |
| `mcp__db__trace_by_key` | 查一个值落在哪里，以及它沿已确认的 join 跨表走到哪 |
| `mcp__db__list_scenes` | 一个数据源的场景：命名的表集合，追踪可以限定在里面走 |
| `mcp__db__save_scene` | 新建或更新一个场景 |
| `mcp__db__delete_scene` | 删除一个场景——关系图里的边一条都不会少 |
| `mcp__db__preview_aliases` | 保存前先拿场景的业务键到实时目录里试一遍 |
| `mcp__db__feedback_relation` | 追踪一步之后确认、否定或作废一条 join |
| `mcp__db__set_relation_condition` | 给一条 join 加上它成立所需的条件 |
| `mcp__db__delete_edge` | 从关系图里彻底删掉一条边 |
| `mcp__db__sample_rows` | 取几行样本 |
| `mcp__db__execute_sql` | 执行一条语句——查询，或在允许写入时执行写入 |
| `mcp__db__execute_sql_many` | 同一条语句在多个源上各跑一次：每个源一份结果，再加一张合并表 |
| `mcp__db__explain_query` | 执行计划 |
| `mcp__db__get_ddl` | `CREATE TABLE` 语句 |
| `mcp__db__test_connection` | 真实登录 + `select 1`，回报服务器/用户/schema |
| `mcp__db__session_scope` | 把本会话限制在部分数据源，或解除限制 |

`datasource` 在配置了一条以上数据源时是必填的：现在已经没有「默认数据源」，没写就不会猜，而是拒绝这次调用，让 AI 问你用哪个。只有一条数据源时可以省略。查询大多发生在**对话里**：目录、关系图和行数据都在那边读、那边答，面板负责管理连接。唯一让你自己写语句的地方是 **SQL** 标签，而它刻意只是一页、不是一个控制台：你勾选它可以碰的数据源，语句只走一条路由，路由把它交给 `execute_sql_many`——智能体用的同一个工具。所以写开关、行数上限和审计照旧生效；会改数据、又跑在多个源上的语句，在你确认「这些源之间没有事务」之前一律拒绝——因为没有：一个分片提交、另一个拒绝时，提交的那一半就留下了，结果里会标 `partial`。**工具**标签可以把用不上的那几个关掉——少点干扰，模型上下文里的工具列表也更短。同一个标签还能选**结果里的长文本**怎么呈现：`自动` 保留超过 200 字符的单元格头尾各 50 字符，`完整` 原样返回。行数据不会丢弃，只是模型看到的文本有上限。

## 关系图

目录里记的是有人声明过的外键。真实数据库常常没声明，或者声明在登录看不到的地方——所以「什么连什么」存成一张你可以修正的图：`discover_relations` 导入声明的键，`mine_relations` 从审计日志里已有的语句挖出 join，`propose_relation` 手工补一条。每条边带状态，`trace_by_key` 只沿你确认过的边走，猜测不会悄悄变成事实。

**关系图**标签按数据源展示这张图：join 路径、状态角标、边的来源、被确认过几次、目标列是否有索引，以及走一步平均要多久。待确认的边可以确认、带原因否定，或加条件；已失效的边会显示上次失败的原因并给出重检入口；被拒绝的边可以重新打开。已确认与自动信任的边保留确认记录，没有黑箱。图上方的两个按钮负责把图填起来：**导入外键**读目录，**从日志挖掘**读已经审计过的语句。图下方还有一张**代价阈值**卡，用来定「一步最多花多少代价」：慢步骤的阈值、计时窗口留几次、信任需要几次样本、多大的表算大表——决定信任的规则由你调，而不是写死在源码里。

**追踪**标签收一个值，展示它走过的路：每一步的表、条件、命中行数、耗时、几格关键列样例，以及把它带过来的那条边。断链、被截断、带警告的步骤都会单独标出；每一步都可以判「对 / 多了（带原因）/ 漏了 / 无关」，判断会写回它背后的那条边。这条路按**关系图**来读：一列一个深度、从左到右，走过的每张表一个方块，走过的每条 join 画成一条线，线上注明它比较的是哪两列——形状本身就是全部视图，不再是一张图配一棵树。每一列都按上一列里父节点的位置排序，所以线不会互相穿插。点一个方块就在下方读那一步：绑定了哪些值、命中的行（被绑定列高亮）、以及那条 join 的 ✓/✗ 判断——行默认是展开的，点「收起」才折起来。已经读过的表不会再画一次——它的数据上游已经拿到了，再画一个方块只是重复；值同时出现在多处时会把那几个起点做成 chip 让你选。**场景**把一次追踪限定在一组命名的表里：走出这组表的 join 不再往下走，会到达的表单独列在场景之外，一个按钮就能把它纳进来并重跑。目标列没有索引、表又很大的 join 不会直接执行：这一步会回来问要不要整表扫描，所有被拦下的步骤会列在一起、每条一个勾选框，一次点头就够——最小的那张表已经替你勾上，只有勾了的才会跑（`confirm_slow` 就是这些 join 的 id）。批准过的扫描撞上语句超时会标成「没有跑完」，而不是悄悄当成 0 行。追踪页和场景页本身都不接受 SQL——语句由服务端按关系图拼装并参数绑定。**SQL** 标签是唯一一处语句由你来写的地方，这次调用拿它去做什么，见[参考手册的多源一节](docs/reference.md#multi-source-runs)。

## 自带的技能

没有声明外键的数据源，正是这个插件存在的理由，也是智能体最容易做错的一类：`discover_relations` 导不进任何东西，`trace_by_key` 没有边可走，而最顺手的下一步——照列名猜 join——得到的图会答成另一个问题。

所以包里带了一个技能 **`db-relations-from-code`**，放在 `skills/` 下。它是一份阅读清单：到应用里去找 join（MyBatis 映射、JPA 实体、手写 DAO、`WHERE a.x = b.y`），每个候选先用孤儿行数对数据证一遍再提，两端都带上 schema 限定，免得重名表解析到别的 schema，然后用 `propose_relation` + `feedback_relation` 把边推到 `trusted`，而不是停在 `pending`。

装好插件就有，不需要同步第二份副本：正文留在包里，每次调用时从那里读；你自己放在 `.dsh/skills` 或 `.agents/skills` 下的副本优先级更高，改过的那份就是生效的那份。宿主没有技能注册表时（独立页 `dsh-db-mcp ui`、裸 MCP 客户端），这个 provider 不注册，其余功能照常。provider 契约见[参考手册](docs/reference.md#the-bundled-skill)。

## 按值追踪与场景

**追踪**页从一个值出发，沿已确认的边走；**场景**页保存命名的表集合，把这次追踪限定在一个业务流程里。面板用法见[指南的场景一节](docs/guide.zh.md#场景)，工具字段与路由见[参考手册的 `trace_by_key` 契约](docs/reference.md#how-tracebykey-walks)和[场景一节](docs/reference.md#scenes)。

场景还可以声明表在业务里叫什么——比如「流水号」在一张表里是 `order_no`、在另一张表里是 `order_id`——并在没有 join 的地方做宽松匹配（同一天、N 分钟之内）。按键定位的阶段不依赖任何 join；宽松匹配只作为提示出现，永远不会被走成一步。编辑器里的「试一下」会先拿业务键到实时目录里跑一遍，所以找不到行的键在保存之前就能看见。

## 安全

- **默认只读**，三道互相独立的闸门：数据源列表标题行上的全局写开关 + 单源标记 + 单独的 DDL 开关，全部打开才允许写入。
- **可写的数据源可以写登录能看到的每一个模式。** 边界就是数据库本身：一个登录被授予了哪个模式，就能写哪个模式。读取不受限制。拦截发生在 Python 服务里，面板、智能体和 HTTP 接口一视同仁。
- **DDL 需要显式开启。** `create`、`alter`、`drop`、`truncate`、`rename`、`grant`、`revoke` 在数据源的 DDL 开关打开之前一律拒绝；`insert`、`update`、`delete` 不受影响。
- **口令不出本机，且加密落盘——除非你把它导出去。** `secrets.json` 里每个数据源存的是 AES-256-GCM 信封，密钥在旁边的 `secret.key`（`0600`），Python 子进程拿到的也只是很短的环境变量白名单，而不是整个 DSH 环境。任何接口都不返回口令，*除非你要求*：*分享* 页的 **导出列表** 写出的数据源包里，每条都带着它已存的口令，明文，所以那个文件得按口令对待。别处不会要求——这个标志是每次请求单独传的、永远不是默认值，而且导出是个按钮不是工具，智能体够不到它。
- **每次工具调用都有审计**，写入 `logs/audit.jsonl`——工具、数据源、耗时、行数、SQL；结果行永不记录。
- **有一页会跑你自己写的语句，但它照样受上面每一道闸门约束。** **SQL** 标签是「面板替你拼语句」的例外：你粘一条语句、勾上它可以跑的数据源，页面背后那一条路由把它交给 `execute_sql_many`——智能体用的同一个工具，同样的开关、行数上限和审计。这里不是第二条更松的 SQL 通路。追踪页和场景页依旧不跑自己的 SQL：它们的语句由关系图生成、在服务端绑定参数。结构浏览只转发 `list_tables` 与 `describe_table`。

## 文档

| 文档 | 内容 |
| ---- | ---- |
| [CHANGELOG.md](CHANGELOG.md) | 每个版本改了什么 —— 一版一段、带日期，外加 `main` 上还没来得及发布的部分 |
| [docs/guide.zh.md](docs/guide.zh.md) | 面板操作：安装、连接串、导入、分组、结构浏览、十二个标签、分享关系图与数据源列表（中文） |
| [docs/safety.zh.md](docs/safety.zh.md) | 三道闸门、DDL 开关、外部客户端仍受哪些约束，以及导出的清单里有什么（中文） |
| [docs/clients.zh.md](docs/clients.zh.md) | HTTP 端点、接入其它客户端、工具清单（中文） |
| [docs/cli.zh.md](docs/cli.zh.md) | `dsh-db-mcp` 命令行——`setup`、`ui`、`mcp`、`client-config`——以及 `ui` 打开的那张管理页，数据源都在那里管（中文） |
| [docs/runtime.zh.md](docs/runtime.zh.md) | 运行时目录、Python 依赖、Docker 测试库、排错（中文） |
| [docs/reference.md](docs/reference.md) | HTTP 接口、工具契约、注册表与设置文件、插件配置（英文） |
| [docs/development.md](docs/development.md) | 目录结构、热重载、测试套件、发布流程（英文） |
| [docs/design-notes.md](docs/design-notes.md) | 设计说明（中文）：架构、数据模型、三道闸门与插件配置的现状规格，以及每个决定的理由 |
| [docs/architecture.drawio](docs/architecture.drawio) | 三页图：文件结构、代码调用、运行时架构 |

## 许可

Apache License 2.0 —— 见 [LICENSE](LICENSE)。
