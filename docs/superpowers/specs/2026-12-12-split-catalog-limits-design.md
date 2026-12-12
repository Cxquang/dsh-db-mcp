# 五项限制按真实归属拆成两张卡

日期：2026-12-12
状态：待批准

## 为什么

`server/catalog-limits.json` 里的五个数字被当成一组，上一轮整卡搬到了「工具」页，标题叫「目录与连接限制」。搬完之后有个说不通的地方：

1. **页面上说错了一件事。** 工具页那张卡的说明写着「单表超过自己的限制、或整轮没轮到，都记为『未检查』」——可「工具」页里没有任何刷新目录的按钮，读者找不到一个能让这两个数字生效的操作。真正会让它们生效的按钮在「分享」页（`share.refreshCatalog`）。
2. **分享页还留着一句已经失效的指引。** 刷新结果下方那行 `share.refreshLimits` 写着「限制：单表 X 毫秒，整轮 Y 毫秒——可在下方调整」，而"下方"已经什么都没有了。
3. **两拨数字的作用面本来就不同。** 用户实测确认：
   - `connectTimeoutMs` / `connectCooldownMs` → 作用于**每一次连接**，也就是每个工具都会受影响。
   - `perTableMs` / `totalMs` / `watchdogMarginMs` → 只作用于**目录刷新**（消费者是 `server/bundle_cli.py` 与 `src/host.js` 的 `refresh_with_watchdog`），而刷新只有一个入口，在「分享」页。

放在一起，读者要自己在五个数字里猜哪两个和自己手里的按钮有关。

## 目标

- 「工具」页那张卡只留两个作用于所有工具的数字，标题与说明都只说连接。
- 「分享」页在刷新结果**下方**放一个可折叠的小块，装三个刷新预算数字，让"可在下方调整"重新成立。
- 五个数字的条数、界值、键名一律不动：`server/catalog-limits.json`、`src/host.js` 的 clamp、`tools.catalogRules` 契约零改动。

## 非目标（明确不做）

- 不改 `server/catalog-limits.json` 的任何键与界值。
- 不改 Host 的 `/tools` 与 `/settings` 契约。
- 不把卡搬到「运行时诊断」页（那会让只读状态页变成配置页）。
- 不新增样式类：复用既有的 `dbmcp-render-fields` / `dbmcp-render-field` / `dbmcp-fold`。
- 不改刷新按钮的位置或行为。

## 约束

- 面板不得自述数字：`dev/infra.test.mjs:130` 要求 `const CATALOG_RULES = catalogRulesFrom(tools)` 存在，且不得出现 `key: 'x', min: \d+` 或 `\b<key>:\s*\d`。拆卡只是把同一个数组分两处渲染，不引入字面量。
- `dev/p5.test.mjs:1191` 断言 `catalogRules.length === Object.keys(defaults).length`（=5）——拆卡不能减少规则的**总条数**。
- `dev/i18n.test.mjs` 有死键守卫：删掉的文案必须从 en/zh 两边一起删，新增的必须两边都加。
- `client.parts/*.js` 改完必须 `node dev/build-client.mjs`（`npm test` 首行会因 stale `client.js` 失败）。
- 中文文案用 `edit` 工具写。

## 方案

**A（选定）拆两张卡，各自跟着它的按钮**

- 「工具」页：`renderCatalogLimits` 只渲染 `CONNECTION_RULES`，标题「连接限制」，说明只说连接超时与重试间隔作用于所有工具。
- 「分享」页：新增 `renderShareBudget`，一个 `<details className="dbmcp-catalog-budget">` 折叠块，摘要行写「刷新目录预算」加当前两个数字，展开后是三个输入框。放在 `shareRefresh` 结果块**之后**，`share.refreshLimits` 那句「可在下方调整」因此重新成立——不用改那句文案。

**B 一张卡分两段**（弃）：读者仍在「工具」页看到与手上按钮无关的三个数字。

**C 全搬到「运行时诊断」页**（弃）：会让只读状态页变成配置页。

## 已定的做法

### 1. 规则数组只取一次，两处共用

```js
const CATALOG_RULES = catalogRulesFrom(tools)
const CONNECTION_RULE_KEYS = ['connectTimeoutMs', 'connectCooldownMs']
const CONNECTION_RULES = CATALOG_RULES.filter((rule) => CONNECTION_RULE_KEYS.includes(rule.key))
const REFRESH_RULES = CATALOG_RULES.filter((rule) => !CONNECTION_RULE_KEYS.includes(rule.key))
```

`CONNECTION_RULE_KEYS` 是**归属声明**，不是数字：哪两个键影响每一次连接这个事实来自对 `server/engines.py` 的阅读，不可能从 host 拿到。

字段渲染抽成一个函数，两处都调它，`min: rule.min` 因此仍在一处（`dev/render.test.mjs:1336` 的断言跟着改到这个函数体内）：

```js
const renderLimitFields = (rules) =>
  h('div', { className: 'dbmcp-render-fields' }, rules.map((rule) => /* 原样搬过来 */))
```

### 2. 折叠块用 `<details>`，不落面板状态

SQL 页的 `⋯` 与工具分组用 `dbmcp-fold` 按钮 + `writePanel`，那是因为它们的折叠状态值得记住。刷新预算一个月调一次，`<details>` 自带开合、零状态、零持久化键，够用。摘要行必须带上当前两个数字，这样不展开也能看出预算多少。

### 3. 保存通知沿用面板全局提示

`commitCatalogLimit` 已经在用 `setNotice`（上一轮改的），跨页可见，拆卡后两处都用它，不需要改。

## 验收

- 工具页只有两个输入框（连接、重试间隔），卡里不再出现「单表」「整轮」「停止余量」。
- 分享页刷新结果下方有一个可展开的「刷新目录预算」，展开后是单表 / 整轮 / 停止余量三个框；不展开时摘要行显示当前单表与整轮的值。
- 两处保存任一个数字都落到 `settings.json` 的 `catalog`，刷新后两处都显示保存后的值。
- `npm test` 全绿；`dev/infra.test.mjs` 的数字守卫仍通过。
