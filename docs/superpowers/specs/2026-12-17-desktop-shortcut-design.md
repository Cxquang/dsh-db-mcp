# setup 之后在桌面留一个管理页入口（Windows / macOS / Linux）

日期：2026-12-17　状态：待批准（未写代码）

## 为什么

只用 CLI（不通过 DSH 面板）的人，先跑 `dsh-db-mcp setup` 建好环境，之后要敲 `dsh-db-mcp ui` 才能打开管理页。用户希望 setup 配置完成之后桌面上直接有一个入口，以后双击就进管理页，不必再记命令、路径和运行时目录。三个平台都要（Windows、macOS、Linux）。

## 目标

- `setup` **成功**之后，在用户桌面创建或更新一个启动入口，三个平台各自用系统原生的「双击打开」形式：
  - Windows：`dsh-db-mcp.lnk`（快捷方式）；
  - macOS：`dsh-db-mcp.command`（可执行脚本，双击由 Terminal 打开并运行）；
  - Linux：`dsh-db-mcp.desktop`（桌面入口，`Terminal=true`）。
- 双击它 = 开一个终端窗口运行 `node <包目录>/bin/dsh-db-mcp.js ui --runtime <运行时目录>`，完全沿用 `ui` 今天的规则：自动打开浏览器、终端里打印启动链接（10 分钟内可重复使用）、Ctrl+C 或空闲 30 分钟后关闭。
- `setup --no-shortcut` 不创建、不更新，也不打印那一行。
- 找不到桌面、创建工具不可用或创建失败：`setup` 仍然成功（退出码 0），只多打印一行原因。入口只是便利，不是配置的一部分。
- 每次成功执行 `setup` 都覆盖保存同一个入口（包路径或运行时目录变了，下次 setup 后跟着更新）。

## 非目标

- 不做隐藏控制台的常驻后台（B 方案）；不做「已有实例在跑时换一张新票」。
- 不做 macOS `.app` 包（需要 Terminal 自动化授权或非 TTY 下改 `ui` 的终端要求），不做 Linux 的 systemd/autostart，不写开始菜单、启动项。
- 不改 `ui` 的端口、票据、空闲关闭规则，不改面板页面本身。

## 已否掉的方案

- **B 隐藏窗口 + 后台常驻 + 已有实例换票**：体验更像原生应用，但要给 `ui/server.mjs` 增加后台模式与实例换票机制，动到票据与实例记录的安全边界，测试面大。这次先不做。
- 固定网址入口：`ui` 每次随机端口、票据只在进程内存里，保存下来的网址第二次就打不开。

## 选中的方案（A）与细节

三种入口的文件内容都由同一个纯函数 `shortcutPlan` 算好，`createDesktopShortcut` 只负责按平台落盘。

### 公共

- 启动命令：`node <PACKAGE_ROOT>/bin/dsh-db-mcp.js ui --runtime <host.cli.dir>`，node 取 `process.execPath`。
- `shortcutPlan({ platform, nodePath, binPath, runtimeDir, desktopDir, iconPath, pngPath })` → `{ platform, path, kind, content, mode, target, arguments, workingDirectory, iconLocation, description }`（只填该平台用得上的字段），是纯函数，所有引号规则都在这层做掉，方便单测带空格、带引号的路径。
- `createDesktopShortcut({ packageRoot, runtimeDir, nodePath, iconPath, pngPath, platform, homeDir, env, desktopDir, run, exists, write })` → `{ ok, path, skipped, reason }`：
  - `desktopDir` 显式给出时优先（测试与 `--desktop` 之外的注入用）；否则按平台解析（见下）。
  - 写文件（Windows 走 PowerShell 脚本 `src/shortcut.ps1`；POSIX 用 `node:fs` 写入并 `chmod 0o755`）。
  - 任何一步失败都收敛成 `{ ok: false, reason }`，不抛异常；超时（15 秒）与 `spawnSync` 的 `error` 同样处理。
- 文件名固定为 `dsh-db-mcp.<ext>`，不加中文后缀；`Description` / `Comment` 为 `dsh-db-mcp — open the management page`。

### Windows（`.lnk`）

- 桌面：PowerShell `[Environment]::GetFolderPath('Desktop')`（兼容 OneDrive 重定向）；为空或目录不存在视为「没有桌面」。
- 用 `WScript.Shell` 的 `CreateShortcut` 写字段并 `Save()`：
  - `TargetPath`：`process.execPath`（node.exe）；
  - `Arguments`：`"<PACKAGE_ROOT>\bin\dsh-db-mcp.js" ui --runtime "<host.cli.dir>"`；
  - `WorkingDirectory`：`PACKAGE_ROOT`；
  - `IconLocation`：包根目录 `icon.ico,0`（该文件不存在则留空，用 node 的图标）；
  - `Description`：见公共。
- `src/shortcut.ps1`：读取环境变量 `DBMCP_SHORTCUT_LNK` / `_TARGET` / `_ARGS` / `_WORKDIR` / `_ICON` / `_DESC`，路径不在命令行里拼；成功 stdout 打印路径，失败写 stderr 并退出非 0，JS 侧把 stderr 首行作为 `reason`。
- 图标：随包提交一个 `icon.ico`（由现有 `icon.png` 生成的 256×256 图标，作为静态资源放进仓库），setup 时不再现生成。

### macOS（`.command`）

- 桌面：`<homeDir>/Desktop`；开箱即用的标准位置，不存在视为「没有桌面」。
- 文件 `dsh-db-mcp.command`，可执行（0755），内容为 POSIX shell：

  ```sh
  #!/bin/sh
  # dsh-db-mcp — open the management page (written by `dsh-db-mcp setup`)
  exec '<node>' '<bin>' ui --runtime '<运行时目录>'
  ```

  路径用 POSIX 单引号包裹、内部的 `'` 写成 `'\''`。双击 `.command` 由 Terminal.app 打开运行，终端里能看到启动链接，关窗口即结束（与 Windows 的 A 一致）。
- 不改文件的 Finder 图标（.command 显示为 Terminal 文稿图标），不生成 `.icns`；`icon.png` 仅在 Linux 入口里使用。

### Linux（`.desktop`）

- 桌面目录：依次 `xdg-user-dir DESKTOP` 的输出（可注入的 `run`，取第一行、存在且不是 `$HOME` 本身）、`$XDG_DESKTOP_DIR`、`<homeDir>/Desktop`；都不存在则「没有桌面」。
- 文件 `dsh-db-mcp.desktop`，可执行（0755）：

  ```ini
  [Desktop Entry]
  Type=Application
  Version=1.0
  Name=dsh-db-mcp
  Comment=dsh-db-mcp — open the management page
  Exec=<node> <bin> ui --runtime <运行时目录>
  Terminal=true
  Icon=<PACKAGE_ROOT>/icon.png
  Categories=Development;Database;
  ```

  退出时终端窗口保留与否交给桌面环境；双击若被要求「信任/允许启动」由用户点一下（写进文档说明）。
- `Exec` 的引号按 Desktop Entry 规范：含保留字符（空格、`\t`、`\n`、`"`、`'`、`\`、`>`、`<`、`~`、`|`、`&`、`;`、`$`、`*`、`?`、`#`、`(`、`)`、`` ` ``）的参数用双引号包住，内部 `"` `` ` `` `$` `\` 前加反斜杠；所有 `%` 写成 `%%`。`Icon` 是绝对路径，不引号。`Exec` 行与 `Icon` 值里的路径同样做此转义。

### 接在哪里（`src/cli.js` / 文档）

- `commandSetup` 在写完安装指针之后、`stdout("setup complete")` 之前调用 `createDesktopShortcut`；成功 `stderr(\`shortcut: ${path}\`)`，跳过或失败 `stderr(\`shortcut: skipped — ${reason}\`)`。`setup complete` 仍是最后一行 stdout，其他命令不变。
- 参数：`FLAGS_SWITCH` 加 `no-shortcut`（布尔开关）；`FLAGS_PER_COMMAND.setup` 加它；`FLAG_OWNER["no-shortcut"] = "setup"`，别的命令带上它得到「belongs to setup」的既有报错。`HELP` 的 setup 行与 Common options 各加一句，写明三个平台各生成什么。
- 文档：`docs/cli.md`、`docs/cli.zh.md` 的 setup 小节各加一段（三个平台各自的入口文件、双击后是终端里跑 `ui`、关终端窗口就停页、`--no-shortcut`、Linux 可能要点「允许启动」），`README.md` / `README.zh.md` 的 quick start 提一句，`CHANGELOG.md` 的 `[Unreleased]` Added 加一条。

## 测试

- 新增 `dev/shortcut.test.mjs`（加进 `package.json` 的 `test` 与 `test:ci`）：
  - `shortcutPlan` Windows：`Arguments` 的引号包裹；带空格的 `Program Files` 与带空格/单引号的运行时目录；`IconLocation` 在 `icon.ico` 不存在时为空。
  - `shortcutPlan` macOS：`/bin/sh` 开头、`exec ` 行、单引号转义（路径含 `'`、空格、`$`）、`mode` 为 0o755。
  - `shortcutPlan` Linux：段头与各键；`Exec` 对空格/`'`/`"`/`$`/`%` 的转义；`Terminal=true`；`Icon` 是绝对路径。
  - 注入的 `run` 返回非 0 / `error` / 超时（Windows 分支）→ `{ ok: false, reason }`，不抛异常。
  - 本机真写（用 `desktopDir` 指向临时目录，三个平台都跑）：Windows 分支读回 `.lnk` 的 `TargetPath`/`Arguments`/`WorkingDirectory`/`IconLocation`（`WScript.Shell`）；macOS 分支断言文件内容与可执行位；Linux 分支断言文件内容与可执行位；预放旧文件后再跑一次仍是新值（覆盖）。
  - 无桌面：`desktopDir` 不存在 / 解析为空 → `skipped` 且不写文件。
- `dev/cli.test.mjs`：`parseArgs(['setup','--no-shortcut'])` 是布尔开关；`ui --no-shortcut` 报属于 setup；静态检查 `commandSetup` 里调用了快捷方式步骤且位于安装指针之后；`--help` 文本含 `--no-shortcut`；`icon.ico` 资源存在。
- 全量 `npm test` 通过；`node dev/build-client.mjs --check`（本改动不动 client.parts，应无变化）；`docs.check` 与 `changelog check` 通过。
- 真机冒烟（本机 Windows）：在临时运行时下跑一次真实 `setup`（或直接调用 `createDesktopShortcut` 指向真实桌面之外的目录，最后再在真实桌面生成一次并读回字段）；不点开浏览器。macOS / Linux 的真机运行无法在这台 Windows 上验证，靠 `shortcutPlan` 纯函数 + 临时目录写盘测试覆盖，文档如实说明。

## 约束

- 显式 `git add <files>`；不 push、不发布（除非用户要求）。
- 中文内容只经 write/edit 工具写入（不要 PowerShell 重定向）。
- 无新 npm 依赖：只用 `node:child_process` / `node:fs` / `node:path` + 平台自带能力（Windows PowerShell / `WScript.Shell`，macOS 的 `/bin/sh` 与 Terminal，Linux 的 xdg-user-dir 与桌面环境）。
