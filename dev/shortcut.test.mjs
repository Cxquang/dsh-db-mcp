/**
 * The desktop entry `setup` leaves behind: which file each platform gets, what
 * goes inside it, how paths are quoted, where the desktop directory comes from,
 * and what happens when the launcher cannot be created.
 *
 * Run through `npm test` (or `node dev/shortcut.test.mjs`).
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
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

console.log(`\nshortcut: ${pass} passed, ${fail} failed`)
if (fail > 0) process.exitCode = 1
