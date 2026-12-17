# setup 之后在桌面留一个管理页入口 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `dsh-db-mcp setup` 成功后，在 Windows / macOS / Linux 三个平台的用户桌面各留下一个双击就能在终端里跑 `ui`（管理页）的入口；`--no-shortcut` 可关。

**Architecture:** 新增纯函数模块 `src/shortcut.js`：`shortcutPlan` 把三个平台的目标内容（`.lnk` 字段、`.command` 脚本、`.desktop` 文件）算出来，`createDesktopShortcut` 解析桌面目录并落盘（Windows 走内联 PowerShell + `WScript.Shell`，macOS/Linux 用 `node:fs` 写文件并 chmod 0755）。`src/cli.js` 的 `commandSetup` 在写完安装指针之后调用它，失败只打印一行不改变退出码。新增 `icon.ico` 并加进 `package.json` 的 `files`。

**Tech Stack:** Node ESM（`node:child_process` / `node:fs` / `node:os` / `node:path`），Windows 自带 `powershell.exe` 与 `WScript.Shell` COM，POSIX `/bin/sh`。测试沿用仓库的 `dev/*.test.mjs` 自写累计脚本（`node dev/xxx.test.mjs` 运行，非 0 退出表示失败）。

**Spec:** `docs/superpowers/specs/2026-12-17-desktop-shortcut-design.md`（执行前先读一遍）

## Global Constraints

- 无新 npm 依赖；只用 Node 内置模块 + 平台自带能力。
- 显式 `git add <具体文件>`，不用 `git add -A`；不 push、不发布。
- 中文/非 ASCII 内容只经 `write` / `edit` 工具写入；不要 PowerShell `>` / `Out-File` 重定向写源文件（UTF-16LE）。生成的二进制 `icon.ico` 例外（用 PowerShell 的 `[System.IO.File]::Create`）。
- 每改 `client.parts/*` 才需要 `node dev/build-client.mjs`；本计划不动它，只跑 `node dev/build-client.mjs --check` 确认无变化。
- 所有新测试文件名 `dev/shortcut.test.mjs` 需同时加进 `package.json` 的 `test` 与 `test:ci` 脚本（放在 `node dev/cli.test.mjs` 之后）。
- 三个平台入口文件名固定：Windows `dsh-db-mcp.lnk`、macOS `dsh-db-mcp.command`、Linux `dsh-db-mcp.desktop`。Description / Comment 固定为 `dsh-db-mcp — open the management page`（含 U+2014 em dash）。
- 运行环境是 Windows 这台机器（`process.platform === 'win32'`、PowerShell 5.1 在 `C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe`）。macOS/Linux 的真机执行验证不了，用 `platform` 注入写进临时目录来覆盖。

## Review Focus

1. 路径含空格、单引号、`"`、`$`、`%`（三个平台各自的引号规则）——入口双击后必须仍能启动正确的 `node` / `bin` / `runtimeDir`。
2. 没有桌面目录 / `xdg-user-dir` 返回 `$HOME` / `xdg-user-dir` 不存在 —— 必须 `skipped: true` 且不写任何文件，不能抛异常，也不能把入口写到 `$HOME` 本身。
3. PowerShell 不存在、退出码非 0、超时 —— `createDesktopShortcut` 返回 `{ ok:false, reason }` 且 `setup` 仍然退出码 0、打印 `shortcut: skipped — <原因>`。
4. 重复 `setup` / 已存在旧入口 —— 再次调用后同一个路径被覆盖为新值（新 runtime 目录）。
5. `--no-shortcut` 用在 `ui`/`mcp` 等命令上 —— 报 belongs to `"setup"` 的使用错误；`setup --no-shortcut` 时不调用 `createDesktopShortcut`。

---

### Task 1: `src/shortcut.js` 的 `shortcutPlan` 纯函数 + `icon.ico` 资源 + 测试接入

**Files:**
- Create: `src/shortcut.js`
- Create: `icon.ico`（由 `icon.png` 生成的 256×256 图标，二进制）
- Create: `dev/shortcut.test.mjs`
- Modify: `package.json`（`files` 加 `"icon.ico"`；`scripts.test` 与 `scripts.test:ci` 在 `node dev/cli.test.mjs` 后插入 `&& node dev/shortcut.test.mjs`）

**Interfaces:**
- Consumes: 无。
- Produces（Task 2/3 依赖）:
  - `export function shortcutPlan({ platform, nodePath, packageRoot, runtimeDir, desktopDir, iconPath = '', pngPath = '' })` → 下面三种对象之一，或 `supported` 之外的平台返回 `null`：
    - win32: `{ platform:'win32', kind:'lnk', path, target, arguments, workingDirectory, iconLocation, description, content:null, mode:null }`
    - darwin: `{ platform:'darwin', kind:'command', path, target:'', arguments:'', workingDirectory:packageRoot, iconLocation:'', description, content:<脚本全文>, mode:0o755 }`
    - linux: `{ platform:'linux', kind:'desktop', path, target:'', arguments:'', workingDirectory:packageRoot, iconLocation:'', description, content:<desktop 全文>, mode:0o755 }`
    - 其中 `path = join(desktopDir, 'dsh-db-mcp.lnk' | 'dsh-db-mcp.command' | 'dsh-db-mcp.desktop')`；`description = 'dsh-db-mcp — open the management page'`。
  - `export function shQuote(value)` → POSIX 单引号引用：`'` 包住，内部每个 `'` 换成 `'\''`。
  - `export function desktopExecArg(value)` → Desktop Entry 规范的 Exec 参数引用（含保留字符则双引号包住并转义，所有 `%` 先变 `%%`）。
  - `export const SHORTCUT_DESCRIPTION = 'dsh-db-mcp — open the management page'`。

**算法（不可自己改的规则）：**
- win32 `arguments`：`"${binPath}" ui --runtime "${runtimeDir}"`，`binPath = join(packageRoot, 'bin', 'dsh-db-mcp.js')`；`workingDirectory = packageRoot`；`iconLocation = iconPath ? iconPath + ',0' : ''`（`iconPath` 为空串时「留空用 node 图标」）；`target = nodePath`。
- darwin `content`（三行，末尾 `\n`）：
  ```
  #!/bin/sh
  # dsh-db-mcp — open the management page (written by dsh-db-mcp setup)
  exec <shQuote(nodePath)> <shQuote(binPath)> ui --runtime <shQuote(runtimeDir)>
  ```
- linux `content`（9 行，末尾 `\n`）：
  ```
  [Desktop Entry]
  Type=Application
  Version=1.0
  Name=dsh-db-mcp
  Comment=dsh-db-mcp — open the management page
  Exec=<desktopExecArg(nodePath)> <desktopExecArg(binPath)> ui --runtime <desktopExecArg(runtimeDir)>
  Terminal=true
  Icon=<pngPath>
  Categories=Development;Database;
  ```
- `desktopExecArg`：保留字符集合 = 空白（含 `\t`、`\n`）、`"`、`'`、`\`、`>`、`<`、`~`、`|`、`&`、`;`、`$`、`*`、`?`、`#`、`(`、`)`、`` ` ``，以及空串。做法：先把 `%` 全部换成 `%%`；若含保留字符则整体用 `"` 包住，并把其中的 `\`、`"`、`` ` ``、`$` 前加反斜杠；否则原样返回。`Icon` 行不引用、不转义。

- [ ] **Step 1: 写失败测试** `dev/shortcut.test.mjs`（沿用仓库风格：顶部注释说明、`import assert` 或 `check`；用 `process.exitCode` 反映失败）。至少这些用例：

```js
// 运行：node dev/shortcut.test.mjs（先 RED，再实现）
const S = await import(new URL('../src/shortcut.js', import.meta.url).href)   // 文件还不存在时动态 import 会失败；RED 记录这个失败
const base = { nodePath: '/opt/node 20/bin/node', packageRoot: '/home/a/my pkg', runtimeDir: "/home/a/.dsh/db-mcp/it's $here", desktopDir: '/home/a/Desktop' }
// macOS
const mac = S.shortcutPlan({ ...base, platform: 'darwin' })
assert.equal(mac.kind, 'command'); assert.equal(mac.path, '/home/a/Desktop/dsh-db-mcp.command'); assert.equal(mac.mode, 0o755)
assert.equal(mac.content, [
  '#!/bin/sh',
  '# dsh-db-mcp — open the management page (written by dsh-db-mcp setup)',
  `exec '/opt/node 20/bin/node' '/home/a/my pkg/bin/dsh-db-mcp.js' ui --runtime '/home/a/.dsh/db-mcp/it'\\''s $here'`,
].join('\n') + '\n')
// Linux
const lin = S.shortcutPlan({ ...base, platform: 'linux', pngPath: '/home/a/my pkg/icon.png' })
assert.equal(lin.path, '/home/a/Desktop/dsh-db-mcp.desktop'); assert.equal(lin.mode, 0o755)
assert.ok(lin.content.startsWith('[Desktop Entry]\n'))
assert.ok(lin.content.includes('\nName=dsh-db-mcp\n'))
assert.ok(lin.content.includes('\nComment=dsh-db-mcp — open the management page\n'))
assert.ok(lin.content.includes('\nTerminal=true\n'))
assert.ok(lin.content.includes('\nIcon=/home/a/my pkg/icon.png\n'))
assert.ok(lin.content.includes('\nCategories=Development;Database;\n'))
// Exec 行的引号：空格 → 双引号包住；$ → \$；' 不需转义可留在双引号内
assert.ok(lin.content.includes('\nExec="/opt/node 20/bin/node" "/home/a/my pkg/bin/dsh-db-mcp.js" ui --runtime "/home/a/.dsh/db-mcp/it\'s \\$here"\n'))
// Escaping helpers
assert.equal(S.desktopExecArg('plain'), 'plain')
assert.equal(S.desktopExecArg('a b'), '"a b"')
assert.equal(S.desktopExecArg('a"b'), '"a\\"b"')
assert.equal(S.desktopExecArg('a\\b'), '"a\\\\b"')
assert.equal(S.desktopExecArg('a`b'), '"a\\`b"')
assert.equal(S.desktopExecArg('a$b'), '"a\\$b"')
assert.equal(S.desktopExecArg('a%b'), 'a%%b')
assert.equal(S.desktopExecArg("a'b"), '"a\'b"')
assert.equal(S.desktopExecArg('a% b'), '"a%% b"')
assert.equal(S.desktopExecArg(''), '""')
assert.equal(S.shQuote("it's"), "'it'\\''s'")
// Windows
const win = S.shortcutPlan({ platform: 'win32', nodePath: 'C:\\Program Files\\nodejs\\node.exe', packageRoot: 'C:\\Users\\a b\\dsh-db-mcp', runtimeDir: 'C:\\Users\\a b\\.dsh\\db-mcp', desktopDir: 'C:\\Users\\a b\\Desktop', iconPath: 'C:\\Users\\a b\\dsh-db-mcp\\icon.ico' })
assert.equal(win.kind, 'lnk'); assert.equal(win.path, 'C:\\Users\\a b\\Desktop\\dsh-db-mcp.lnk')
assert.equal(win.target, 'C:\\Program Files\\nodejs\\node.exe')
assert.equal(win.arguments, '"C:\\Users\\a b\\dsh-db-mcp\\bin\\dsh-db-mcp.js" ui --runtime "C:\\Users\\a b\\.dsh\\db-mcp"')
assert.equal(win.workingDirectory, 'C:\\Users\\a b\\dsh-db-mcp')
assert.equal(win.iconLocation, 'C:\\Users\\a b\\dsh-db-mcp\\icon.ico,0')
assert.equal(win.description, 'dsh-db-mcp — open the management page')
assert.equal(win.content, null); assert.equal(win.mode, null)
const noIcon = S.shortcutPlan({ ...win && { platform: 'win32', nodePath: 'C:\\nodejs\\node.exe', packageRoot: 'C:\\pkg', runtimeDir: 'C:\\rt', desktopDir: 'C:\\Users\\x\\Desktop', iconPath: '' } })
assert.equal(noIcon.iconLocation, '')
// 不支持的平台
assert.equal(S.shortcutPlan({ ...base, platform: 'aix' }), null)
// icon.ico 资源：存在、以 ICO 头 00 00 01 00 开头、大小合理（> 1KB 且 < 256KB）
```
还要加一条 `icon.png` 是本仓库根目录存在的（用 `fileURLToPath(new URL('..', import.meta.url))` 取根）。

- [ ] **Step 2: 跑测试确认 RED**：`node dev/shortcut.test.mjs` → 失败信息是找不到 `src/shortcut.js`（ERR_MODULE_NOT_FOUND）或断言失败。把输出摘要记进报告。

- [ ] **Step 3: 生成 `icon.ico`**（一次性命令，在仓库根目录跑）：

```powershell
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Image]::FromFile((Resolve-Path icon.png))
$bmp = New-Object System.Drawing.Bitmap 256, 256
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$g.DrawImage($src, 0, 0, 256, 256)
$g.Dispose(); $src.Dispose()
$h = $bmp.GetHicon()
$ico = [System.Drawing.Icon]::FromHandle($h)
$fs = [System.IO.File]::Create((Join-Path (Get-Location) 'icon.ico'))
$ico.Save($fs); $fs.Close(); $ico.Dispose(); $bmp.Dispose()
```
验证：前 4 字节是 `00 00 01 00`、文件非空（`node -e "const b=require('fs').readFileSync('icon.ico');console.log(b.length,b.subarray(0,4).toString('hex'))"`）。**如果 `Icon.FromHandle` 的 Save 报错或产生的不是合法 ICO**：改用「PNG-in-ICO」——用同一段 `System.Drawing` 把 256×256 存成临时 `icon-256.png`（`$bmp.Save(path, [System.Drawing.Imaging.ImageFormat]::Png)`），再用 Node 拼 ICO：6 字节头 `00 00 01 00 01 00` + 16 字节目录项 `width=0,height=0,colors=0,reserved=0,planes=1,bitcount=32,bytes=png.length,offset=22`（小端 u16/u32）+ PNG 字节，写入 `icon.ico`。两种都算完成。

- [ ] **Step 4: 实现 `src/shortcut.js` 的 Task 1 部分**：文件头注释（说明三个平台的目标与谁在什么时机调用）；`SHORTCUT_DESCRIPTION`、`shQuote`、`desktopExecArg`、`shortcutPlan` 三个平台分支 + 不支持返回 `null`。文件里只放这些导出（Task 2 再加 `createDesktopShortcut`）。

- [ ] **Step 5: 接入并跑绿**：
  - `package.json`：`files` 数组里 `"icon.png",` 之后加 `"icon.ico",`；`scripts.test` 与 `scripts.test:ci` 在 `node dev/cli.test.mjs && ` 后插 `node dev/shortcut.test.mjs && `。
  - 运行 `node dev/shortcut.test.mjs` → 全部 ok、退出码 0。
  - 运行 `node dev/infra.test.mjs` → 打包相关检查（`every file ... in files`、`no file ... left out`、`npm pack` 相关）仍 ok；若 `npm pack` 报 `icon.ico` 未覆盖的检查失败，把 `icon.ico` 加进 `pkg.exports`（`"./icon.ico": "./icon.ico"`）不行就改 `infra.test.mjs` 的 `mustShip`？——优先只改 `files`；出现别的失败停下来读断言再决定。

- [ ] **Step 6: 提交**：`git add src/shortcut.js icon.ico dev/shortcut.test.mjs package.json` → `git commit -m "shortcut: plan the desktop entry for Windows, macOS and Linux"`。

---

### Task 2: `createDesktopShortcut`——桌面目录解析与落盘（PowerShell / fs）

**Files:**
- Modify: `src/shortcut.js`（增加常量与函数）
- Modify: `dev/shortcut.test.mjs`（新增断言）

**Interfaces:**
- Consumes: Task 1 的 `shortcutPlan`、`SHORTCUT_DESCRIPTION`。
- Produces（Task 3 依赖）：
  - `export function createDesktopShortcut({ packageRoot, runtimeDir, nodePath = process.execPath, platform = process.platform, homeDir = homedir(), env = process.env, desktopDir, iconPath, pngPath, run = spawnSync, exists = existsSync, writeFile = writeFileSync, chmod = chmodSync })` → `{ ok: boolean, path: string|null, skipped: boolean, reason: string }`。**任何情况都不抛异常。**
  - 语义：非 win32/darwin/linux → `{ ok:false, path:null, skipped:true, reason:'desktop entries are not supported on <platform>' }`；解析不到桌面或桌面目录不存在 → `{ ok:false, path:null, skipped:true, reason:'no desktop directory' }`；写成功 → `{ ok:true, path:plan.path, skipped:false, reason:'' }`；写失败/run 失败 → `{ ok:false, path:plan?.path ?? null, skipped:false, reason:<文本> }`。

**桌面目录解析顺序（函数内部 `resolveDesktopDir(...)`，不必导出）：**
- `desktopDir` 显式传入（字符串且非空）→ 直接用它。
- win32：`run('powershell.exe', ['-NoProfile','-NonInteractive','-Command', "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; [Environment]::GetFolderPath('Desktop')"], { encoding:'utf8', windowsHide:true, timeout:15000, env })`，取 `stdout.trim()`；`error`/非 0/空串 → `null`。
- darwin：`join(homeDir, 'Desktop')` 存在则用它，否则 `null`。
- linux：先试 `run('xdg-user-dir', ['DESKTOP'], { encoding:'utf8', timeout:15000, env })`（抛异常/非 0/`error` 都当作没有）→ 取 stdout 第一行 trim；若 `isAbsolute`、存在、且 `resolve(out) !== resolve(homeDir)` 则用它。否则若 `env.XDG_DESKTOP_DIR` 是绝对路径且存在 → 用它。否则 `join(homeDir, 'Desktop')` 存在则用它，否则 `null`。
- 解析结果为空或 `!exists(dir)` → skipped。

**落盘：**
- 图标：`icon = iconPath !== undefined ? iconPath : (exists(join(packageRoot,'icon.ico')) ? join(packageRoot,'icon.ico') : '')`；`png = pngPath !== undefined ? pngPath : join(packageRoot,'icon.png')`。
- `plan = shortcutPlan({ platform, nodePath, packageRoot, runtimeDir, desktopDir: dir, iconPath: icon, pngPath: png })`。
- `plan.kind === 'lnk'`：把下面常量脚本作为 `-Command` 传给 `powershell.exe`，参数数组 `['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-Command', PS_CREATE_SCRIPT]`，`spawnSync` 选项 `{ encoding:'utf8', windowsHide:true, timeout:15000, env: {...env, DBMCP_SHORTCUT_LNK: plan.path, DBMCP_SHORTCUT_TARGET: plan.target, DBMCP_SHORTCUT_ARGS: plan.arguments, DBMCP_SHORTCUT_WORKDIR: plan.workingDirectory, DBMCP_SHORTCUT_ICON: plan.iconLocation, DBMCP_SHORTCUT_DESC: plan.description } }`。

```js
const PS_CREATE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'try {',
  '  $shell = New-Object -ComObject WScript.Shell',
  '  $lnk = $shell.CreateShortcut($env:DBMCP_SHORTCUT_LNK)',
  '  $lnk.TargetPath = $env:DBMCP_SHORTCUT_TARGET',
  '  $lnk.Arguments = $env:DBMCP_SHORTCUT_ARGS',
  '  $lnk.WorkingDirectory = $env:DBMCP_SHORTCUT_WORKDIR',
  '  if ($env:DBMCP_SHORTCUT_ICON) { $lnk.IconLocation = $env:DBMCP_SHORTCUT_ICON }',
  '  $lnk.Description = $env:DBMCP_SHORTCUT_DESC',
  '  $lnk.Save()',
  '} catch {',
  '  [Console]::Error.WriteLine($_.Exception.Message)',
  '  exit 1',
  '}',
].join('\n')
```
  - 判定：`result.error` → reason = `result.error.message`；`result.status !== 0` → reason = `stderr` 或 `stdout` 第一条非空 trim 行，否则 `powershell exited with code ${result.status}`。否则成功。
- 其它 kind（darwin/linux）：`writeFile(plan.path, plan.content, { encoding:'utf8', mode: plan.mode })`，随后 `chmod(plan.path, plan.mode)`；成功返回 ok。异常被外层 `try/catch` 收敛成 `{ ok:false, path: plan?.path ?? null, skipped:false, reason: (error && error.message) || String(error) }`。

- [ ] **Step 1: 在 `dev/shortcut.test.mjs` 写失败测试**（在已有断言之后加；`root` 用 `fileURLToPath(new URL('..', import.meta.url))`、依赖 `node:fs`/`node:os`/`node:path`/`node:child_process`）：
  1. 非支持平台：`await S.createDesktopShortcut({ platform: 'aix', packageRoot: root, runtimeDir: 'x' })` → `{ ok:false, skipped:true }`，`reason` 含 `not supported`。
  2. win32 注入失败 run：`desktopDir` 为已存在临时目录；`run: () => ({ status: 1, stderr: 'boom happened\nmore' })` → `{ ok:false, skipped:false, reason:'boom happened' }`；`run: () => ({ error: new Error('ETIMEDOUT') })` → `reason:'ETIMEDOUT'`；`run: () => ({ status: null, stderr: '', stdout: '', signal: 'SIGTERM' })` → reason 非空。并且注入 `run` 的记录器里能验证调用参数：第一个参数 `'powershell.exe'`，args 含 `'-Command'` 与 `-ExecutionPolicy`/`Bypass`，options.env 里 `DBMCP_SHORTCUT_LNK` 等于计划路径、`DBMCP_SHORTCUT_TARGET` 是 `process.execPath`、`DBMCP_SHORTCUT_ARGS` 含 ` ui --runtime `。
  3. darwin 落盘（在 Windows 上以 `platform:'darwin'` 调用）：`desktopDir` 指向 `mkdtempSync` 的临时目录，`chmod` 传收集调用的 spy → 文件存在、内容等于 `shortcutPlan` 的 content、chmod spy 收到 `(plan.path, 0o755)`。
  4. linux 落盘同理（`platform:'linux'`，`desktopDir` 临时目录）→ 文件存在、内容等于 plan.content、chmod spy `0o755`；再次调用换了 `runtimeDir` → 内容被覆盖为新 runtimeDir（旧值不在文件里）。
  5. 桌面解析：`desktopDir` 指向不存在的目录 → `{ ok:false, skipped:true, reason:'no desktop directory' }` 且没有创建该目录（`existsSync` false）。
  6. darwin 解析（`platform:'darwin'`，不传 `desktopDir`，`homeDir` 指向临时 home 且其下建 `Desktop`）→ 文件写到 `<home>/Desktop/dsh-db-mcp.command`；home 下没有 `Desktop` 时 → skipped。
  7. linux 解析（`platform:'linux'`，不传 `desktopDir`）：a) 注入 `run: () => ({ status: 0, stdout: <存在的临时桌面目录> + '\n' })`、`homeDir` 为临时 home → 入口写进那个目录；b) `run` 返回 `homeDir + '\n'`（xdg 退化成 $HOME）且 home 下有 `Desktop` → 忽略它、写进 `<home>/Desktop`；c) `run: () => ({ error: new Error('ENOENT') })` 且 `env: { XDG_DESKTOP_DIR: null }`…（实际传 `{ ...process.env, XDG_DESKTOP_DIR: '' }` 并在 `<home>/Desktop` 存在）→ 写进 `<home>/Desktop`；d) 三者都没有 → skipped 且 `$HOME` 根下没有写出任何 `dsh-db-mcp.desktop`（注意 b 的退化值情形：`exists(join(homeDir,'dsh-db-mcp.desktop'))` 必须为 false）。
  8. Windows 真机（`process.platform === 'win32'` 才跑，否则 `skipped` 计数并打印一行说明）：`desktopDir` = 临时目录，`packageRoot` = 仓库根（`icon.ico` 存在），`runtimeDir` = `'C:\\运行时 dir'`（含中文+空格），`nodePath: process.execPath` → `{ ok:true, path:<tmp>/dsh-db-mcp.lnk }`。用 PowerShell 读回字段（`-Command` 脚本把 `$lnk.TargetPath/$lnk.Arguments/$lnk.WorkingDirectory/$lnk.IconLocation/$lnk.Description` 作为 JSON 输出，`[Console]::OutputEncoding = [System.Text.Encoding]::UTF8`，lnk 路径经环境变量传入）→ 断言五个字段分别等于 plan 的 target/arguments/workingDirectory/iconLocation/description。再带新的 `runtimeDir` 调一次 → 读回 `Arguments` 换成新值。
  9. 全空参数 `createDesktopShortcut({ packageRoot: root, runtimeDir: 'x', platform: 'linux', homeDir: <没有 Desktop 的临时 home>, run: () => ({ error: new Error('no xdg') }), env: { ...process.env, XDG_DESKTOP_DIR: '' } })` → `{ ok:false, skipped:true }`，不抛。

- [ ] **Step 2: 跑 `node dev/shortcut.test.mjs` 确认 RED**（`createDesktopShortcut is not a function` / undefined）。

- [ ] **Step 3: 实现 Task 2 的函数（签名与语义按上面 Interfaces/落盘 写）。** 注意 `import { spawnSync } from 'node:child_process'`、`import { existsSync, writeFileSync, chmodSync } from 'node:fs'`、`import { homedir, tmpdir } from 'node:os'`、`import { join, resolve, isAbsolute } from 'node:path'`。

- [ ] **Step 4: 跑 `node dev/shortcut.test.mjs` → 全部 ok、退出码 0。**

- [ ] **Step 5: 提交**：`git add src/shortcut.js dev/shortcut.test.mjs` → `git commit -m "shortcut: create the desktop entry — PowerShell for .lnk, shell scripts for macOS and Linux"`。

---

### Task 3: `setup` 接线 + `--no-shortcut` + 帮助文本 + CLI 测试

**Files:**
- Modify: `src/cli.js`（import；`FLAGS_SWITCH`；`FLAGS_PER_COMMAND.setup`；`FLAG_OWNER`；`HELP`；`commandSetup`）
- Modify: `dev/cli.test.mjs`（新断言块）

**Interfaces:**
- Consumes: Task 2 的 `createDesktopShortcut({ packageRoot, runtimeDir })`。
- Produces: 用户可见行为——`setup` 成功输出里多一行 `shortcut: <path>` 或 `shortcut: skipped — <reason>`（stderr）；`setup complete` 仍是最后一行 stdout；`setup --no-shortcut` 不调用、不打印这一行。

**改法（`src/cli.js`）：**
- 顶部 import：`import { createDesktopShortcut } from "./shortcut.js";`（放在 `./host.js` import 之后）。
- `FLAGS_WITH_VALUE` 不变；`FLAGS_SWITCH = new Set(["help", "http", "print", "no-shortcut"])`。
- `FLAGS_PER_COMMAND.setup = new Set(["runtime", "help", "no-shortcut"])`。
- `FLAG_OWNER` 加 `"no-shortcut": "setup"`。
- `HELP`：
  - 命令行 `  setup                      detect Python, create the venv, install deps` → 末尾加 `, and leave a launcher on the desktop`（保持该行 ≤ 95 列）。
  - Common options 里 `--print, --http            client-config only: preview, or the shared endpoint` 之后加一行 `  --no-shortcut              setup only: do not put a launcher on the desktop`。
  - 末尾段落（`"ui" needs no flags: ...` 那段）后追加一段：`setup` ends by putting one launcher on your desktop — `dsh-db-mcp.lnk` on Windows, `dsh-db-mcp.command` on macOS (opens in Terminal), `dsh-db-mcp.desktop` on Linux (`Terminal=true`). Double-clicking it opens the management page the way `ui` does; closing that terminal window stops the page. `--no-shortcut` skips it; a machine without a desktop directory still gets a working setup and just prints why the launcher was skipped.
- `commandSetup`：在 `if (!isNpxCache(PACKAGE_ROOT)) { writeInstallPointer(...); }` 之后、`stdout("setup complete");` 之前：

```js
  if (flags["no-shortcut"] !== true) {
    const shortcut = createDesktopShortcut({
      packageRoot: PACKAGE_ROOT,
      runtimeDir: host.cli.dir,
    });
    if (shortcut.ok) stderr(`shortcut: ${shortcut.path}`);
    else stderr(`shortcut: skipped — ${shortcut.reason}`);
  }
```
（失败不 fail、不影响退出码；`parseArgs` 把 `--no-shortcut` 变成 `flags["no-shortcut"] === true`。）

- [ ] **Step 1: 在 `dev/cli.test.mjs` 写失败测试**（放在第 230 行附近「flag owner still works」块之后或文件末尾的 static 区；用已有的 `parseArgs`、`run(work, args)`、`check`/`equal`）：
```js
// --no-shortcut
const parsedSetupShortcut = parseArgs(['setup', '--no-shortcut'])
equal('parse: --no-shortcut is a boolean switch', parsedSetupShortcut.flags['no-shortcut'], true)
{
  const result = run(work, ['ui', '--no-shortcut'])
  equal('ui --no-shortcut: is a usage error', result.status, 2)
  check('ui --no-shortcut: names the flag', result.err.includes('--no-shortcut'), result.err)
  check('ui --no-shortcut: names setup as the owner', result.err.includes('"setup"'), result.err)
}
{
  const helped = run(work, ['help'])
  check('help: mentions --no-shortcut', helped.out.includes('--no-shortcut'), helped.out)
  check('help: says setup leaves a desktop launcher', /desktop launcher|launcher on the desktop/.test(helped.out), helped.out)
}
{
  // setup 源码静态检查：在写安装指针之后、setup complete 之前调用；受 --no-shortcut 守卫
  const src = readFileSync(cliFile, 'utf8')
  const body = src.slice(src.indexOf('async function commandSetup'), src.indexOf('async function commandMcp'))
  const atShortcut = body.indexOf('createDesktopShortcut(')
  check('setup: calls createDesktopShortcut', atShortcut >= 0)
  check('setup: shortcut step comes after the install pointer', atShortcut > body.indexOf('writeInstallPointer('))
  check('setup: shortcut step comes before "setup complete"', atShortcut < body.indexOf('stdout("setup complete")'))
  check('setup: the step is guarded by --no-shortcut', body.includes('flags["no-shortcut"] !== true'))
  check('setup: reports the path on success', body.includes('stderr(`shortcut: ${shortcut.path}`)'))
  check('setup: reports skipped or failed without failing setup', body.includes('stderr(`shortcut: skipped — ${shortcut.reason}`)'))
}
```
- [ ] **Step 2: 跑 `node dev/cli.test.mjs` 确认 RED**（至少 `--no-shortcut` 解析/new 断言失败）。

- [ ] **Step 3: 按上面「改法」改 `src/cli.js`。**

- [ ] **Step 4: 跑 `node dev/cli.test.mjs` → 全 ok、退出 0；再跑 `node dev/shortcut.test.mjs` 仍全 ok。** 也跑 `node src/cli.js help` 看帮助文本换行正常（不启动服务）。

- [ ] **Step 5: 提交**：`git add src/cli.js dev/cli.test.mjs` → `git commit -m "setup: leave a desktop launcher for the management page, and a --no-shortcut switch"`。

---

### Task 4: 文档、README、CHANGELOG 与整分支验证

**Files:**
- Modify: `docs/cli.md`、`docs/cli.zh.md`（setup/安装小节）
- Modify: `README.md`、`README.zh.md`（Quick start 里 setup 那行的注释）
- Modify: `CHANGELOG.md`（`[Unreleased]` → `Added`）

**Interfaces:**
- Consumes: Task 1–3 的用户可见行为（文件名、`--no-shortcut`、跳过规则、Linux 需要「允许启动」）。
- Produces: 文档与代码一致，`docs.check`、`changelog check` 通过。

- [ ] **Step 1: `docs/cli.md` 的 `## Install` 里 `` `setup` finds a Python 3.10+ ... `` 段之后加一段（英文，写成整段文本）：**

  > On Windows, macOS and Linux a successful `setup` also leaves one launcher on your desktop: `dsh-db-mcp.lnk` on Windows, `dsh-db-mcp.command` on macOS (macOS opens it in Terminal), and `dsh-db-mcp.desktop` on Linux (a desktop entry with `Terminal=true`). Double-clicking it opens the management page the same way `ui` does — terminal window, printed start link, browser opened — and closing that terminal window stops the page. Run `dsh-db-mcp setup --no-shortcut` to skip it, or to remove an existing one (delete it by hand first). A machine without a desktop directory, or where the launcher cannot be created, still finishes `setup` successfully and prints `shortcut: skipped — <reason>`. On Linux some desktops ask you to right-click the file and allow launching the first time.

  `## First run, step by step` 的第 1 步末尾（`If it fails, it says whether the venv or the pip step failed.` 之后）补一句：`It also prints the desktop launcher it created (or why it skipped it).`

- [ ] **Step 2: `docs/cli.zh.md` 对应位置加中文段落：**

  > Windows、macOS、Linux 上，`setup` 成功之后还会在桌面留下一个启动入口：Windows 是 `dsh-db-mcp.lnk`，macOS 是 `dsh-db-mcp.command`（双击由 Terminal 打开），Linux 是 `dsh-db-mcp.desktop`（桌面入口，`Terminal=true`）。双击它的效果和 `dsh-db-mcp ui` 一样——终端窗口里打印启动链接并打开浏览器——关掉那个终端窗口，页面就停了。不想创建（或者想清掉已有的入口）就用 `dsh-db-mcp setup --no-shortcut`（已有的那个需要手动删除）。没有桌面目录、或者创建失败的机器，`setup` 仍会成功结束，并打印一行 `shortcut: skipped — <原因>`。Linux 上有些桌面环境第一次双击时会要你右键选择「允许启动」。

  「首次使用」第 1 步末尾也补一句它还会打印创建的桌面入口（或跳过原因）。

- [ ] **Step 3: `README.md` / `README.zh.md` 的 Quick start 代码块里 `dsh-db-mcp setup` 那行的行内注释改短：**
  - README.md: `dsh-db-mcp setup                       # finds Python, builds the venv, installs the drivers, leaves a desktop launcher`
  - README.zh.md: `dsh-db-mcp setup                       # 找 Python、建 venv、装驱动，并在桌面留一个入口`
  - 该行变长后相邻两行的注释列对齐不动也行（只改这一行）。

- [ ] **Step 4: `CHANGELOG.md`**：在 `## [Unreleased]` 的 `### Added` 列表顶部加一条：
  ```markdown
  - `setup` leaves a launcher on the desktop — `dsh-db-mcp.lnk` on Windows, `dsh-db-mcp.command` on macOS, `dsh-db-mcp.desktop` on Linux — that opens the management page in a terminal window; `setup --no-shortcut` turns it off, and a machine without a desktop directory only gets a `shortcut: skipped — …` line.
  ```

- [ ] **Step 5: 全套验证并记录输出摘要：**
  - `node dev/build-client.mjs --check` → `client.js is up to date (<bytes> bytes)`。
  - `npm test` → 退出码 0（看 cli、shortcut、infra、docs、changelog 各段）。
  - `node dev/docs.check.mjs` → `16/16 files clean`（或新的文件数）。
  - `node dev/changelog.mjs check` → 全 clean。
  - 真机冒烟（Windows）：`node -e "import('./src/shortcut.js').then(m => console.log(JSON.stringify(m.createDesktopShortcut({ packageRoot: process.cwd(), runtimeDir: '<例如 C:\\\\Users\\\\administor-\\\\.dsh\\\\db-mcp>' }))))"` → 看返回 `{ok:true,path:'C:\\Users\\administor-\\Desktop\\dsh-db-mcp.lnk',...}`；再用 `WScript.Shell.CreateShortcut` 读回 `TargetPath/Arguments/WorkingDirectory/IconLocation` 贴进报告。**不要双击它、不要启动浏览器。**（这一步会在真实桌面生成 `dsh-db-mcp.lnk`，正是用户要的最终形态。）
  - `git status --short` 应只剩本任务的文档改动（和之前未跟踪的 spec/plan；不提交 plan？——plan 与 spec 一起在最后提交：`git add docs/superpowers/specs/2026-12-17-desktop-shortcut-design.md docs/superpowers/plans/2026-12-17-desktop-shortcut.md` 一并进文档提交，infra 的 `notShipped` 已排除 `docs/superpowers/`）。

- [ ] **Step 6: 提交**：`git add docs/cli.md docs/cli.zh.md README.md README.zh.md CHANGELOG.md docs/superpowers/specs/2026-12-17-desktop-shortcut-design.md docs/superpowers/plans/2026-12-17-desktop-shortcut.md` → `git commit -m "docs: the desktop launcher setup leaves behind"`。

---

## 完成标准

- `npm test` 退出码 0，`dev/shortcut.test.mjs` 全 ok。
- 新测试文件已在 `package.json` 的 `test` 与 `test:ci` 中。
- 本地 `main` 上四个提交（未 push）：`shortcut: plan ...` → `shortcut: create ...` → `setup: leave ...` → `docs: ...`。
- 本机桌面上存在由真实调用生成的 `dsh-db-mcp.lnk`，读回字段与设计一致。
- 汇报时如实说明：macOS / Linux 仅通过 `platform` 注入 + 临时目录写盘验证，没有在这台 Windows 上真机双击运行。
