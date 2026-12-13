# 五项限制留在工具页，改掉分享页那句已经失效的指引

日期：2026-12-12
状态：已实现（v3.4.0 起发布）

## 为什么

上一轮按用户要求把 `server/catalog-limits.json` 的五个数字整卡搬到了「工具」页，卡名改成「目录与连接限制」。搬完之后留下两处**说明与实际不符**的地方，都不是"卡放错了"：

1. **分享页还在指路，指的地方已经空了。** 刷新结果下面那行 `share.refreshLimits` 写的是「限制：单表 {perTable} 毫秒，整轮 {total} 毫秒——可在下方调整」（en：`— change them below`）。"下方"现在什么都没有，读者会往下找，然后找不到。
2. **工具页那张卡的说明只讲了"是什么"，没讲"什么时候生效"。** `catalog.hint` 说「单表超过自己的限制、或整轮没轮到，都记为未检查」，可工具页里没有刷新按钮——真正触发这三个数字的按钮在「分享」页。读者手里没有那个按钮，说明就没法落地。

## 已否掉的方案（重要，记下来免得再绕一圈）

**把三个刷新预算搬回分享页。** 否掉的理由不是技术上的，是它直接推翻用户的明确要求「这个配置应该放到【工具界面】」。上一轮已经照办；再搬回去会让"按你说的做了"变成"做了一半又改回去"，而且读者下次在两个页面之间又找不到一个统一的地方。**五个数字留在一处**：它的好处正是"所有配置在一个页面"，这也是用户要它的原因。

## 目标

- 五个数字继续全部留在「工具」页，`server/catalog-limits.json`、Host 的 clamp、`tools.catalogRules` 契约零改动。
- 分享页那行改成陈述事实：数字在「工具」页调整，这里只报这一次刷新用了多少。
- 工具页那张卡的说明补一句"三个刷新预算在你从分享页刷新目录时生效"，让说明落到一个真实存在的按钮上。

## 非目标

- 不动 `renderCatalogLimits` 的结构、字段顺序、挂载点。
- 不在工具页新增刷新按钮：刷新要选数据源、选 schema、渲染一整块结果，分享页已经有这套状态机，复制一份就是两处实现同一件事。
- 不改 `commitCatalogLimit` 的保存与提示。
- 不新增样式类。

## 约束

- `dev/i18n.test.mjs`：键必须在 en/zh 两边都在、都有字面 `t()` 调用、且不得有死键。本次只改已有键的**值**，不加不减。
- 不改 `client.parts/dict.js` 的键集合，所以不会有死键。
- `client.parts/*.js` 改完必须 `node dev/build-client.mjs`；`npm test` 首行 `--check` 会因 stale `client.js` 失败。
- 中文文案用 `edit` 工具改，不要 PowerShell 重写文件。
- `dev/render.test.mjs` 现有断言只检查 `share.refreshLimits` 这个键是否被用到（`t('share.refreshLimits')`），不检查文案本身，所以改值不会破测试；但需要**新增**一条断言，钉住"分享页不再承诺下方有控件"，否则下次谁改回去也没人发现。

## 已定的做法

1. **`share.refreshLimits` 改为陈述 + 指路**
   - en: `Limits: {perTable} ms per table, {total} ms for the run — change them on the Tools page.`
   - zh: `限制：单表 {perTable} 毫秒，整轮 {total} 毫秒——可在「工具」页调整。`
   - 保留两个占位符，`fmt` 调用与调用点不动。

2. **`catalog.hint` 补最后一句**（en/zh 各加一句，不改前面）：
   - en 追加：`The three refresh budgets apply when you refresh the directory from the Share page.`
   - zh 追加：`三个刷新预算在你从「分享」页刷新目录时生效。`
   - 注意：这句说的是"三个"，是**归属陈述**不是数字，`dev/infra.test.mjs:128-133` 只禁 `\b<key>:\s*\d` 这类键值对，不拦这个词。

3. **新增一条测试**（`dev/render.test.mjs`，紧跟 `catalog limits:` 三条之后）：
   断言 `clientSource` 里不存在 `change them below` / `可在下方调整`，且 `share.refreshLimits` 的文案里含 `Tools page` / `工具`。
   实现上直接读 `client.js`（生成物）里的字典值即可，与 i18n 测试同一个读法。

## 验收

- 分享页刷新结果那行读起来是「……——可在「工具」页调整。」，往下看不会期待一个不存在的控件。
- 工具页卡的说明最后一句说清三个刷新预算何时生效。
- 五个数字仍在工具页，条数与界值不变；`npm test` 全绿（含 `dev/infra.test.mjs` 的数字守卫与 `dev/p5.test.mjs` 的规则条数断言）。
