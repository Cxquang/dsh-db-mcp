/**
 * The desktop entry `setup` leaves behind: which file each platform gets, what
 * goes inside it, how paths are quoted, where the desktop directory comes from,
 * and what happens when the launcher cannot be created.
 *
 * Run through `npm test` (or `node dev/shortcut.test.mjs`).
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

let pass = 0
let fail = 0
function check(name, condition, detail = '') {
  if (condition) {
    pass += 1
    console.log(`  ok   ${name}`)
  } else {
    fail += 1
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`)
  }
}
function equal(name, got, want) {
  check(name, got === want, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
}

const S = await import(new URL('../src/shortcut.js', import.meta.url).href)

const base = {
  nodePath: '/opt/node 20/bin/node',
  packageRoot: '/home/a/my pkg',
  runtimeDir: "/home/a/.dsh/db-mcp/it's $here",
  desktopDir: '/home/a/Desktop',
}

/* ---------- macOS: a .command script Terminal can run ---------- */
{
  const mac = S.shortcutPlan({ ...base, platform: 'darwin' })
  equal('mac: kind is command', mac.kind, 'command')
  equal('mac: path is dsh-db-mcp.command on the desktop', mac.path, '/home/a/Desktop/dsh-db-mcp.command')
  equal('mac: executable mode', mac.mode, 0o755)
  equal('mac: working directory is the package root', mac.workingDirectory, base.packageRoot)
  equal('mac: description', mac.description, 'dsh-db-mcp — open the management page')
  equal(
    'mac: content is a /bin/sh script with quoted paths',
    mac.content,
    [
      '#!/bin/sh',
      '# dsh-db-mcp — open the management page (written by dsh-db-mcp setup)',
      "exec '/opt/node 20/bin/node' '/home/a/my pkg/bin/dsh-db-mcp.js' ui --runtime '/home/a/.dsh/db-mcp/it'\\''s $here'",
    ].join('\n') + '\n',
  )
  check('mac: no icon or arguments fields', mac.iconLocation === '' && mac.arguments === '' && mac.target === '')
}

/* ---------- Linux: a .desktop entry that asks for a terminal ---------- */
{
  const lin = S.shortcutPlan({ ...base, platform: 'linux', pngPath: '/home/a/my pkg/icon.png' })
  equal('linux: kind is desktop', lin.kind, 'desktop')
  equal('linux: path is dsh-db-mcp.desktop on the desktop', lin.path, '/home/a/Desktop/dsh-db-mcp.desktop')
  equal('linux: executable mode', lin.mode, 0o755)
  check('linux: starts with the Desktop Entry group', lin.content.startsWith('[Desktop Entry]\n'))
  check('linux: Type=Application', lin.content.split('\n').includes('Type=Application'))
  check('linux: Version=1.0', lin.content.split('\n').includes('Version=1.0'))
  check('linux: Name=dsh-db-mcp', lin.content.split('\n').includes('Name=dsh-db-mcp'))
  check('linux: Comment is the description', lin.content.split('\n').includes('Comment=dsh-db-mcp — open the management page'))
  check('linux: Terminal=true', lin.content.split('\n').includes('Terminal=true'))
  check('linux: Icon is the png', lin.content.split('\n').includes('Icon=/home/a/my pkg/icon.png'))
  check('linux: Categories=Development;Database;', lin.content.split('\n').includes('Categories=Development;Database;'))
  equal(
    'linux: Exec quotes and escapes the three arguments',
    lin.content.split('\n').find((line) => line.startsWith('Exec=')),
    'Exec="/opt/node 20/bin/node" "/home/a/my pkg/bin/dsh-db-mcp.js" ui --runtime "/home/a/.dsh/db-mcp/it\'s \\$here"',
  )
  check('linux: ends with a newline', lin.content.endsWith('\n'))
}

/* ---------- the two quoting helpers ---------- */
{
  equal('desktopExecArg: plain word is untouched', S.desktopExecArg('plain'), 'plain')
  equal('desktopExecArg: a space wraps in double quotes', S.desktopExecArg('a b'), '"a b"')
  equal('desktopExecArg: a double quote is escaped inside the quotes', S.desktopExecArg('a"b'), '"a\\"b"')
  equal('desktopExecArg: a backslash is escaped inside the quotes', S.desktopExecArg('a\\b'), '"a\\\\b"')
  equal('desktopExecArg: a backtick is escaped inside the quotes', S.desktopExecArg('a`b'), '"a\\`b"')
  equal('desktopExecArg: a dollar sign is escaped inside the quotes', S.desktopExecArg('a$b'), '"a\\$b"')
  equal('desktopExecArg: a percent is doubled even without quotes', S.desktopExecArg('a%b'), 'a%%b')
  equal('desktopExecArg: a single quote can stay inside double quotes', S.desktopExecArg("a'b"), '"a\'b"')
  equal('desktopExecArg: a percent inside a quoted argument is doubled too', S.desktopExecArg('a% b'), '"a%% b"')
  equal('desktopExecArg: the empty string is quoted empty', S.desktopExecArg(''), '""')
  equal('desktopExecArg: a tab is reserved', S.desktopExecArg('a\tb'), '"a\tb"')
  equal('shQuote: single quotes are closed, escaped and reopened', S.shQuote("it's"), "'it'\\''s'")
  equal('shQuote: a plain word is wrapped in single quotes', S.shQuote('/a/b'), "'/a/b'")
  equal('SHORTCUT_DESCRIPTION is exported', S.SHORTCUT_DESCRIPTION, 'dsh-db-mcp — open the management page')
}

/* ---------- Windows: a .lnk whose target is node and whose arguments run the bin ---------- */
{
  const win = S.shortcutPlan({
    platform: 'win32',
    nodePath: 'C:\\Program Files\\nodejs\\node.exe',
    packageRoot: 'C:\\Users\\a b\\dsh-db-mcp',
    runtimeDir: 'C:\\Users\\a b\\.dsh\\db-mcp',
    desktopDir: 'C:\\Users\\a b\\Desktop',
    iconPath: 'C:\\Users\\a b\\dsh-db-mcp\\icon.ico',
  })
  equal('win: kind is lnk', win.kind, 'lnk')
  equal('win: path is dsh-db-mcp.lnk on the desktop', win.path, 'C:\\Users\\a b\\Desktop\\dsh-db-mcp.lnk')
  equal('win: target is node', win.target, 'C:\\Program Files\\nodejs\\node.exe')
  equal('win: arguments quote the bin and the runtime directory, then ui --runtime', win.arguments, '"C:\\Users\\a b\\dsh-db-mcp\\bin\\dsh-db-mcp.js" ui --runtime "C:\\Users\\a b\\.dsh\\db-mcp"')
  equal('win: working directory is the package root', win.workingDirectory, 'C:\\Users\\a b\\dsh-db-mcp')
  equal('win: icon location carries the ,0 index', win.iconLocation, 'C:\\Users\\a b\\dsh-db-mcp\\icon.ico,0')
  equal('win: description', win.description, 'dsh-db-mcp — open the management page')
  check('win: no inline content and no mode', win.content === null && win.mode === null)
  const noIcon = S.shortcutPlan({
    platform: 'win32',
    nodePath: 'C:\\nodejs\\node.exe',
    packageRoot: 'C:\\pkg',
    runtimeDir: 'C:\\rt',
    desktopDir: 'C:\\Users\\x\\Desktop',
    iconPath: '',
  })
  equal('win: no icon means an empty icon location (node icon)', noIcon.iconLocation, '')
  equal('win: the bin comes from the package root', noIcon.arguments, '"C:\\pkg\\bin\\dsh-db-mcp.js" ui --runtime "C:\\rt"')
}

/* ---------- other platforms get nothing ---------- */
{
  equal('an unsupported platform plans no entry', S.shortcutPlan({ ...base, platform: 'aix' }), null)
}

/* ---------- the icon travels with the package ---------- */
{
  const ico = join(root, 'icon.ico')
  check('icon.ico exists at the package root', existsSync(ico))
  if (existsSync(ico)) {
    const buf = readFileSync(ico)
    equal('icon.ico starts with the ICO header (reserved 0, type 1)', buf.subarray(0, 4).toString('hex'), '00000100')
    check('icon.ico is a plausible size', buf.length > 1024 && buf.length < 262144, `${buf.length} bytes`)
  }
  check('icon.png exists at the package root', existsSync(join(root, 'icon.png')))
}

/* ================= createDesktopShortcut: directory, files, failures ================= */
const { createDesktopShortcut } = S
const { spawnSync } = await import('node:child_process')
const tempDirs = []
function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

/* ---------- an unsupported platform is skipped, not an error ---------- */
{
  const r = await createDesktopShortcut({ platform: 'aix', packageRoot: root, runtimeDir: 'x' })
  check('unsupported: not ok, skipped, no path', r.ok === false && r.skipped === true && r.path === null, JSON.stringify(r))
  check('unsupported: reason names the platform', /not supported/.test(r.reason) && r.reason.includes('aix'), r.reason)
}

/* ---------- Windows: a failed PowerShell is reported, never thrown ---------- */
{
  const desk = tempDir('dbmcp-desk-')
  const calls = []
  const failing = (response) => (cmd, args, options) => {
    calls.push({ cmd, args, options })
    return response
  }
  const r1 = await createDesktopShortcut({
    platform: 'win32', packageRoot: root, runtimeDir: 'C:\\rt', desktopDir: desk,
    run: failing({ status: 1, stderr: 'boom happened\nmore of it', stdout: '' }),
  })
  /* The plan joins a Windows path with win32.join whatever host is running this
     suite, so the expected path must be built the same way — a posix join on
     Linux/macOS gives `/tmp/...` where the plan says `\tmp\...`. */
  check('win fail: not ok, not skipped, path is the lnk', r1.ok === false && r1.skipped === false && r1.path === win32.join(desk, 'dsh-db-mcp.lnk'), JSON.stringify(r1))
  equal('win fail: reason is the first stderr line', r1.reason, 'boom happened')
  const call = calls[0] || { args: [], options: { env: {} } }
  equal('win fail: powershell.exe is the program', call.cmd, 'powershell.exe')
  const script = String(call.args[call.args.indexOf('-Command') + 1] || '')
  check('win fail: -Command carries the Add-Type link script', call.args.includes('-Command') && script.includes('Add-Type -TypeDefinition $env:DBMCP_SHORTCUT_SOURCE') && script.includes('[DbmcpLink]::Create('))
  check('win fail: the script does not go through WScript.Shell, which speaks ANSI', !script.includes('WScript.Shell'))
  equal('win fail: env carries the C# link source', call.options.env.DBMCP_SHORTCUT_SOURCE, S.LINK_SOURCE)
  check('win fail: the link source is the Unicode IShellLinkW, not an ANSI copy', S.LINK_SOURCE.includes('[Guid("000214F9-0000-0000-C000-000000000046")]') && S.LINK_SOURCE.includes('UnmanagedType.LPWStr') && S.LINK_SOURCE.includes('public static void Create(') && S.LINK_SOURCE.includes('public static string[] Read('))
  check('win fail: -ExecutionPolicy Bypass is passed', call.args.includes('-ExecutionPolicy') && call.args.includes('Bypass'))
  equal('win fail: env carries the lnk path', call.options.env.DBMCP_SHORTCUT_LNK, win32.join(desk, 'dsh-db-mcp.lnk'))
  equal('win fail: env target is node', call.options.env.DBMCP_SHORTCUT_TARGET, process.execPath)
  check('win fail: env args run the bin with ui --runtime', String(call.options.env.DBMCP_SHORTCUT_ARGS).includes(' ui --runtime '), String(call.options.env.DBMCP_SHORTCUT_ARGS))
  equal('win fail: env workdir is the package root', call.options.env.DBMCP_SHORTCUT_WORKDIR, root)
  check('win fail: env description is the em-dash sentence', call.options.env.DBMCP_SHORTCUT_DESC === 'dsh-db-mcp — open the management page')
  equal('win fail: env icon is the bundled icon.ico with the ,0 index', call.options.env.DBMCP_SHORTCUT_ICON, join(root, 'icon.ico') + ',0')
  check('win fail: no shortcut file is created', !existsSync(join(desk, 'dsh-db-mcp.lnk')))
  const r2 = await createDesktopShortcut({
    platform: 'win32', packageRoot: root, runtimeDir: 'C:\\rt', desktopDir: desk,
    run: failing({ error: new Error('ETIMEDOUT') }),
  })
  equal('win fail: a spawn error becomes the reason', r2.reason, 'ETIMEDOUT')
  const r3 = await createDesktopShortcut({
    platform: 'win32', packageRoot: root, runtimeDir: 'C:\\rt', desktopDir: desk,
    run: failing({ status: null, stderr: '', stdout: '', signal: 'SIGTERM' }),
  })
  check('win fail: a signal without output still has a reason', r3.ok === false && r3.reason.length > 0, r3.reason)
  const r4 = await createDesktopShortcut({
    platform: 'win32', packageRoot: root, runtimeDir: 'C:\\rt', desktopDir: desk,
    run: () => { throw new Error('spawn EPERM') },
  })
  equal('win fail: a throw from run is caught too', r4.reason, 'spawn EPERM')
  const r5 = await createDesktopShortcut({
    platform: 'win32', packageRoot: root, runtimeDir: 'C:\\rt', desktopDir: desk,
    run: failing({ status: 3, stderr: '', stdout: '' }),
  })
  equal('win fail: an exit code without output is still named', r5.reason, 'powershell exited with code 3')
}

/* ---------- macOS: writing the .command script ---------- */
{
  const desk = tempDir('dbmcp-mac-')
  const chmods = []
  const args = { platform: 'darwin', nodePath: '/usr/local/bin/node', packageRoot: '/pkg', runtimeDir: "/rt/it's $x", desktopDir: desk }
  const plan = S.shortcutPlan(args)
  const r = await createDesktopShortcut({ ...args, chmod: (p, m) => chmods.push([p, m]) })
  check('mac write: ok with the plan path', r.ok === true && r.path === plan.path && r.skipped === false, JSON.stringify(r))
  check('mac write: the file is on disk', existsSync(join(desk, 'dsh-db-mcp.command')))
  equal('mac write: content equals the plan', readFileSync(plan.path, 'utf8'), plan.content)
  check('mac write: chmod asked for 0o755 on that file', chmods.length === 1 && chmods[0][0] === plan.path && chmods[0][1] === 0o755, JSON.stringify(chmods))
  check('mac write: no icon needed (iconPath empty)', plan.iconLocation === '')
}

/* ---------- Linux: writing the .desktop file, and a second run overwrites it ---------- */
{
  const desk = tempDir('dbmcp-lin-')
  const first = { platform: 'linux', nodePath: '/usr/bin/node', packageRoot: '/pkg', runtimeDir: '/rt-one', desktopDir: desk, pngPath: '/pkg/icon.png' }
  const planA = S.shortcutPlan(first)
  const chmods = []
  const rA = await createDesktopShortcut({ ...first, chmod: (p, m) => chmods.push([p, m]) })
  check('linux write: ok with the plan path', rA.ok === true && rA.path === planA.path, JSON.stringify(rA))
  equal('linux write: content equals the plan', readFileSync(planA.path, 'utf8'), planA.content)
  check('linux write: chmod asked for 0o755', chmods.length === 1 && chmods[0][1] === 0o755 && chmods[0][0] === planA.path)
  const second = { ...first, runtimeDir: '/rt-two' }
  const planB = S.shortcutPlan(second)
  const rB = await createDesktopShortcut({ ...second, chmod: () => {} })
  const text = readFileSync(planB.path, 'utf8')
  check('linux overwrite: second run ok', rB.ok === true && rB.path === planA.path)
  check('linux overwrite: the file now carries the new runtime directory', text === planB.content && text.includes('/rt-two') && !text.includes('/rt-one'))
}

/* ---------- no desktop directory: skipped, nothing created ---------- */
{
  const ghost = join(tempDir('dbmcp-ghost-'), 'nope')
  const r = await createDesktopShortcut({ platform: 'win32', packageRoot: root, runtimeDir: 'C:\\rt', desktopDir: ghost })
  equal('missing desktop: skipped with the reason', `${r.ok}|${r.skipped}|${r.reason}`, 'false|true|no desktop directory')
  check('missing desktop: the directory was not created', !existsSync(ghost))
}

/* ---------- macOS: the desktop directory is ~/Desktop ---------- */
{
  const home = tempDir('dbmcp-home-')
  const baseMac = { platform: 'darwin', packageRoot: '/pkg', runtimeDir: '/rt', nodePath: '/n', homeDir: home }
  const none = await createDesktopShortcut(baseMac)
  equal('mac resolve: no ~/Desktop means skipped', `${none.ok}|${none.skipped}|${none.reason}`, 'false|true|no desktop directory')
  mkdirSync(join(home, 'Desktop'))
  const r = await createDesktopShortcut(baseMac)
  check('mac resolve: writes into ~/Desktop', r.ok === true && existsSync(join(home, 'Desktop', 'dsh-db-mcp.command')), JSON.stringify(r))
  check('mac resolve: nothing is written at the home root', !existsSync(join(home, 'dsh-db-mcp.command')))
}

/* ---------- Linux: xdg-user-dir, then XDG_DESKTOP_DIR, then ~/Desktop ---------- */
{
  const mkHome = () => {
    const home = tempDir('dbmcp-lhome-')
    mkdirSync(join(home, 'Desktop'))
    return home
  }
  const common = { platform: 'linux', packageRoot: '/pkg', runtimeDir: '/rt', nodePath: '/n', pngPath: '/pkg/icon.png', chmod: () => {} }

  /* a) xdg-user-dir knows a real, custom desktop directory */
  {
    const home = mkHome()
    const custom = tempDir('dbmcp-xdgdir-')
    const calls = []
    const r = await createDesktopShortcut({
      ...common, homeDir: home, env: { ...process.env, XDG_DESKTOP_DIR: '' },
      run: (cmd, args) => { calls.push([cmd, args]); return { status: 0, stdout: `${custom}\r\n` } },
    })
    check('linux resolve a: asks xdg-user-dir DESKTOP', calls.length === 1 && calls[0][0] === 'xdg-user-dir' && calls[0][1][0] === 'DESKTOP', JSON.stringify(calls))
    check('linux resolve a: the xdg answer is used', r.ok === true && existsSync(join(custom, 'dsh-db-mcp.desktop')), JSON.stringify(r))
    check('linux resolve a: nothing in ~/Desktop', !existsSync(join(home, 'Desktop', 'dsh-db-mcp.desktop')))
  }

  /* b) xdg-user-dir answers $HOME (no desktop configured): ignore it, use ~/Desktop */
  {
    const home = mkHome()
    const r = await createDesktopShortcut({
      ...common, homeDir: home, env: { ...process.env, XDG_DESKTOP_DIR: '' },
      run: () => ({ status: 0, stdout: `${home}\n` }),
    })
    check('linux resolve b: an xdg answer equal to $HOME is ignored', r.ok === true && existsSync(join(home, 'Desktop', 'dsh-db-mcp.desktop')), JSON.stringify(r))
    check('linux resolve b: nothing is written at the home root', !existsSync(join(home, 'dsh-db-mcp.desktop')))
  }

  /* c) xdg-user-dir is missing or throws: XDG_DESKTOP_DIR is used when it exists */
  {
    const home = mkHome()
    const envDesk = tempDir('dbmcp-envdesk-')
    const r = await createDesktopShortcut({
      ...common, homeDir: home, env: { ...process.env, XDG_DESKTOP_DIR: envDesk },
      run: () => { throw new Error('ENOENT') },
    })
    check('linux resolve c: XDG_DESKTOP_DIR is used when xdg-user-dir is missing', r.ok === true && existsSync(join(envDesk, 'dsh-db-mcp.desktop')), JSON.stringify(r))
  }

  /* d) xdg-user-dir reports ENOENT through the result, XDG_DESKTOP_DIR empty: ~/Desktop */
  {
    const home = mkHome()
    const r = await createDesktopShortcut({
      ...common, homeDir: home, env: { ...process.env, XDG_DESKTOP_DIR: '' },
      run: () => ({ error: new Error('ENOENT'), status: null }),
    })
    check('linux resolve d: falls back to ~/Desktop', r.ok === true && existsSync(join(home, 'Desktop', 'dsh-db-mcp.desktop')), JSON.stringify(r))
  }

  /* e) none of the three sources exist: skipped, and $HOME itself stays clean */
  {
    const home = tempDir('dbmcp-barehome-')
    const r = await createDesktopShortcut({
      ...common, homeDir: home, env: { ...process.env, XDG_DESKTOP_DIR: '' },
      run: () => ({ error: new Error('ENOENT'), status: null }),
    })
    equal('linux resolve e: skipped with the reason', `${r.ok}|${r.skipped}|${r.reason}`, 'false|true|no desktop directory')
    check('linux resolve e: no entry at the home root', !existsSync(join(home, 'dsh-db-mcp.desktop')))
  }

  /* f) XDG_DESKTOP_DIR pointing at $HOME is not a desktop either */
  {
    const home = tempDir('dbmcp-barehome2-')
    const r = await createDesktopShortcut({
      ...common, homeDir: home, env: { ...process.env, XDG_DESKTOP_DIR: home },
      run: () => ({ error: new Error('ENOENT'), status: null }),
    })
    check('linux resolve f: XDG_DESKTOP_DIR equal to $HOME is ignored', r.skipped === true && !existsSync(join(home, 'dsh-db-mcp.desktop')), JSON.stringify(r))
  }
}

/* ---------- Windows for real: write a .lnk, then read its fields back ---------- */
function readLnk(path) {
  const script = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -TypeDefinition $env:DBMCP_LINK_SOURCE -Language CSharp',
    '$f = [DbmcpLink]::Read($env:DBMCP_READ_LNK)',
    '@{target=$f[0]; args=$f[1]; workdir=$f[2]; icon=$f[3]; desc=$f[4]} | ConvertTo-Json -Compress',
  ].join('\n')
  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true, timeout: 30000, env: { ...process.env, DBMCP_READ_LNK: path, DBMCP_LINK_SOURCE: S.LINK_SOURCE },
  })
  if (res.error) return { error: res.error.message }
  if (res.status !== 0) return { error: `${res.stderr}\n${res.stdout}` }
  try {
    return JSON.parse(String(res.stdout).replace(/^\uFEFF/, ''))
  } catch (error) {
    return { error: `bad json: ${JSON.stringify(res.stdout)} ${error.message}` }
  }
}

if (process.platform === 'win32') {
  const desk = tempDir('dbmcp-winreal-')
  const runtimeDir = 'C:\\运行时 dir'
  const baseWin = { packageRoot: root, runtimeDir, desktopDir: desk, nodePath: process.execPath }
  const plan = S.shortcutPlan({ ...baseWin, platform: 'win32', iconPath: join(root, 'icon.ico') })
  const r = await createDesktopShortcut(baseWin)
  check('win real: created the lnk', r.ok === true && r.skipped === false && r.path === join(desk, 'dsh-db-mcp.lnk'), JSON.stringify(r))
  const fields = readLnk(r.path)
  if (fields.error) {
    check('win real: the lnk can be read back', false, fields.error)
  } else {
    equal('win real: TargetPath is node', fields.target, plan.target)
    equal('win real: Arguments run the bin with ui --runtime and the Chinese directory', fields.args, plan.arguments)
    equal('win real: WorkingDirectory is the package root', fields.workdir, plan.workingDirectory)
    equal('win real: IconLocation is the bundled icon.ico,0', fields.icon, plan.iconLocation)
    equal('win real: Description survives', fields.desc, plan.description)
  }
  const secondDir = 'C:\\另一个 dir'
  const r2 = await createDesktopShortcut({ ...baseWin, runtimeDir: secondDir })
  const again = readLnk(r2.path)
  if (again.error) {
    check('win real: the overwritten lnk can be read back', false, again.error)
  } else {
    equal('win real: a second run overwrites Arguments with the new runtime directory', again.args, `"${join(root, 'bin', 'dsh-db-mcp.js')}" ui --runtime "${secondDir}"`)
  }
} else {
  console.log('  skip win real: not running on Windows')
}

for (const dir of tempDirs) {
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
}

console.log(`\nshortcut: ${pass} passed, ${fail} failed`)
if (fail > 0) process.exitCode = 1
