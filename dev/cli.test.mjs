// Offline tests for the no-DSH command line: argument parsing, the surplus-word
// rule, the retired commands, and the four things the CLI still does — install
// the server, hand MCP over stdio, write a client entry, open the page.
//
// The data-source commands are gone, so their cases are gone with them: a
// source is added, tested and given permissions on the page, and the tests for
// that live in dev/ui-server.test.mjs (the routes) and
// dev/target-change-permissions.test.mjs (the rules).
//
// Nothing here needs a network, a database server, or a DSH installation, and
// nothing here needs Python: the `mcp` handoff is asserted on its failure path,
// which is the one a fresh machine actually hits.

import { spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')
const cliFile = path.join(root, 'src', 'cli.js')
const { parseArgs } = await import(new URL('../src/cli.js', import.meta.url).href)
const { launcherScript } = await import(new URL('../src/host.js', import.meta.url).href)

let passed = 0
const failures = []
const skipped = []

function check(name, condition, extra) {
  if (condition) {
    passed += 1
    return
  }
  failures.push(`${name}${extra ? ` — ${extra}` : ''}`)
}

function equal(name, actual, expected) {
  check(name, actual === expected, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

/** Run the CLI against `dir`, returning { status, out, err }. */
function run(dir, args, { input = '', env = {} } = {}) {
  const result = spawnSync(process.execPath, [cliFile, ...args], {
    cwd: root,
    encoding: 'utf8',
    input,
    env: { ...process.env, DB_MCP_RUNTIME: dir, ...env },
  })
  return {
    status: result.status,
    out: result.stdout || '',
    err: result.stderr || '',
  }
}

const work = mkdtempSync(path.join(tmpdir(), 'dbmcp-cli-test-'))

/* ------------------------------------------------------------ arg parsing */

{
  const { positional, flags } = parseArgs(['client-config', 'cursor', '--print'])
  equal('parse: positionals', positional.join(','), 'client-config,cursor')
  equal('parse: boolean flag', flags.print, true)
}

{
  const { flags } = parseArgs(['--port=8770', 'ui'])
  equal('parse: --flag=value form', flags.port, '8770')
}

{
  const { positional, flags } = parseArgs(['--http', 'client-config', 'codex'])
  equal('parse: http is a switch', flags.http, true)
  equal('parse: the words around a switch stay positional', positional.join(','), 'client-config,codex')
}

{
  const { flags } = parseArgs(['--runtime'])
  equal('parse: a value flag with no value is boolean', flags.runtime, true)
}

/* The typed confirmation word used to be asserted here. It is not a command
   line rule any more: no command hands out permission, so the only place a word
   is asked for is the page, and dev/render.test.mjs covers it there —
   `DangerConfirm` refuses until the word is typed, and every power door is
   listed in POWER_DOORS so an unlisted one cannot ask at all. */

/* ------------------------------------------- surplus positional arguments */

// A word in the wrong place used to be ignored outright, so a mistyped command
// looked like it had worked. Each command knows how many words it reads. The
// value is never echoed: it may be a password.
{
  const secret = 'POSITIONAL-LEAK-CANARY'
  const cases = [
    ['setup', 0],
    ['ui', 0],
    ['mcp', 0],
    ['help', 0],
    ['client-config', 1],
  ]
  for (const [command, allowed] of cases) {
    const args = [command, ...Array.from({ length: allowed }, (_, i) => `word${i}`), secret]
    const result = run(work, args)
    equal(`${command}: a surplus word is a usage error`, result.status, 2)
    const said = result.out + result.err
    check(`${command}: says how many it takes`, /positional argument/.test(said), said)
    check(`${command}: does not run the command`, /nothing was run/.test(said), said)
    check(`${command}: never echoes the surplus value`, !said.includes(secret), said)
  }
}

{
  // The rejection happens before any work: the runtime directory is not even
  // created, so a mis-typed command cannot leave a half-initialised install.
  const fresh = path.join(work, 'not-created')
  const result = run(fresh, ['setup', 'surplus'])
  equal('surplus: refused before the runtime exists', result.status, 2)
  check('surplus: nothing was written', !existsSync(fresh))
}

{
  // The exact counts each command does accept still work.
  const configs = run(work, ['client-config'])
  equal('client-config: still prints the list with no argument', configs.status, 0)
  const helped = run(work, ['help'])
  equal('help: still accepts no arguments', helped.status, 0)
  const handed = run(work, ['mcp'])
  check(
    'mcp: one bare word is not a usage error',
    !/positional argument/.test(handed.err + handed.out),
    handed.err.slice(0, 200),
  )
}

{
  // Unknown options are a usage error, and the error names only the flag —
  // never the value that followed it (it could be a password).
  const result = run(work, ['setup', '--password', 'top-secret-value'])
  equal('parse: --password is rejected', result.status, 2)
  check('parse: the unknown flag is named', /unknown flag: --password/.test(result.err), result.err)
  check('parse: the value is never echoed', !/top-secret-value/.test(result.err + result.out), result.err)
}

{
  const result = run(work, ['client-config', '--bogus=hidden-value'])
  equal('parse: --flag=value with an unknown name is rejected', result.status, 2)
  check('parse: the =value is never echoed', !/hidden-value/.test(result.err + result.out), result.err)
}

{
  // The flags the old data-source commands took are unknown now, and the same
  // rule applies: name the flag, never the value.
  const result = run(work, ['setup', '--kind=hidden-value'])
  equal('parse: a retired flag is rejected', result.status, 2)
  check('parse: a retired flag is named', /unknown flag: --kind/.test(result.err), result.err)
  check('parse: a retired flag value is never echoed', !/hidden-value/.test(result.err + result.out))
}

/* ------------------------------------------------------- retired commands */

// Sources are managed on the page now, so the old words are simply not commands.
// They take the same path as any other unknown word — "unknown command" plus the
// help text, exit 2 — because carrying a list of ten names to explain each one
// only pays off for someone who upgrades while a script still holds them, and
// this program has few enough of those to spend a message on. What still has to
// hold: the answer is a usage error, nothing is run, and the word is the one
// named rather than a flag inside the same line.
{
  const retired = ['add', 'list', 'edit', 'remove', 'rm', 'import', 'test', 'allow-write', 'read-only', 'allow-ddl', 'audit']
  for (const command of retired) {
    const result = run(work, [command])
    equal(`${command}: is a usage error`, result.status, 2)
    check(`${command}: says it is an unknown command`, result.err.includes(`unknown command: ${command}`), result.err)
    check(`${command}: prints the command list`, /Usage: dsh-db-mcp/.test(result.err), result.err)
  }
}

{
  // A shell history holds the whole line, not just the word. These are the
  // shapes 2.0.1 actually accepted; the answer must be about the command, not
  // about a flag inside it, and no value may come back out.
  const secret = 'OLD-FLAG-LEAK-CANARY'
  const oldLines = [
    ['add', ['--kind', 'postgres', '--host', '127.0.0.1', '--port', '5432', '--database', 'demo', '--user', 'demo', '--password-stdin']],
    ['add', ['--kind=postgres', `--database=${secret}`]],
    ['list', ['--json']],
    ['list', ['--json', '--limit', '5']],
    ['edit', ['shop', '--host', '127.0.0.1']],
    ['remove', ['shop']],
    ['rm', ['shop']],
    ['test', ['shop']],
    ['import', ['dbeaver', '--ids', 'a,b']],
    ['allow-write', ['on']],
    ['read-only', ['shop', 'off']],
    ['allow-ddl', ['shop', 'on']],
    ['audit', ['--limit', '5']],
  ]
  for (const [command, flags] of oldLines) {
    const args = [command, ...flags]
    const result = run(work, args)
    const label = `${command} ${flags.join(' ')}`.slice(0, 40)
    equal(`${label}: still a usage error`, result.status, 2)
    check(`${label}: names the command, not a flag`, result.err.includes(`unknown command: ${command}`), result.err)
    check(`${label}: does not complain about a flag instead`, !/unknown flag/.test(result.err), result.err)
    check(`${label}: never echoes a value`, !(result.out + result.err).includes(secret))
  }
}

{
  // A flag that was never a command's own must not look like it configured
  // something. 2.0.1 read `--port` as the database port for `add`/`test` and as
  // the page port for `ui`, so `client-config cursor --port 5432` exited 0 and
  // did nothing at all.
  const cases = [
    ['client-config', ['cursor', '--port', '5432'], 'ui'],
    ['client-config', ['cursor', '--dbeaver', 'x'], 'ui'],
    ['setup', ['--port', '5432'], 'ui'],
    ['mcp', ['--port', '5432'], 'ui'],
    ['ui', ['--client', 'cursor'], 'client-config'],
  ]
  for (const [command, rest, owner] of cases) {
    const result = run(work, [command, ...rest])
    const flag = rest.find((word) => word.startsWith('--'))
    equal(`${command} ${flag}: is a usage error`, result.status, 2)
    check(`${command} ${flag}: names the flag`, result.err.includes(flag), result.err)
    check(`${command} ${flag}: names the command that owns it`, result.err.includes(`"${owner}"`), result.err)
  }
}

{
  // And the owner still works: the rule must not reject a legitimate flag.
  const { flags } = parseArgs(['ui', '--port', '8770'])
  equal('parse: ui keeps --port', flags.port, '8770')
  const list = run(work, ['client-config'])
  equal('flags: client-config without flags still lists', list.status, 0)
  const helped = run(work, ['help'])
  equal('flags: help is accepted', helped.status, 0)
}

{
  // An unknown word that was never a command gets the same answer, and so does
  // a word that only looks like one (`--port` before the command must not be
  // mistaken for it).
  const result = run(work, ['frobnicate'])
  equal('unknown command: is a usage error', result.status, 2)
  check('unknown command: says so', /unknown command: frobnicate/.test(result.err), result.err)

  const flagFirst = run(work, ['--runtime', work, 'frobnicate'])
  equal('unknown command after a value flag: is a usage error', flagFirst.status, 2)
  check('unknown command after a value flag: says so', /unknown command: frobnicate/.test(flagFirst.err), flagFirst.err)
  check('unknown command after a value flag: the value is not the word', !/unknown command: .*dbmcp-cli-test/.test(flagFirst.err), flagFirst.err)
}

/* ---------------------------------------------------------- client config */

{
  const result = run(work, ['client-config'])
  equal('client-config: listing exits 0', result.status, 0)
  check('client-config: lists cursor', /cursor/.test(result.err))
  check('client-config: lists codex', /codex/.test(result.err))
}

{
  const result = run(work, ['client-config', 'nope'])
  equal('client-config: unknown client is a usage error', result.status, 2)
  check('client-config: names the known clients', /known/.test(result.err) || /Known/.test(result.err))
}

{
  // --print is a preview: it must not touch the real editor config on this
  // machine, and it must not write anything into the runtime directory either.
  // The runtime here is a fresh one that has never been used — a preview used to
  // leave a launcher and a secret.key behind in a directory the user had only
  // asked to look at.
  const preview = mkdtempSync(path.join(tmpdir(), 'dbmcp-print-only-'))
  const result = run(preview, ['client-config', 'cursor', '--print'])
  equal('client-config --print: exits 0', result.status, 0)
  let parsed = null
  try {
    parsed = JSON.parse(result.out.slice(result.out.indexOf('\n')))
  } catch {
    parsed = null
  }
  check('client-config --print: emits JSON', parsed !== null, result.out.slice(0, 160))
  if (parsed) {
    const entry = parsed.mcpServers && parsed.mcpServers['dsh-db-mcp']
    check('client-config --print: entry exists', Boolean(entry))
    if (entry) {
      equal('client-config --print: runs node', entry.command, 'node')
      check(
        'client-config --print: points at the launcher',
        Array.isArray(entry.args) && entry.args[0].endsWith('dsh-db-mcp-launcher.mjs'),
      )
      equal('client-config --print: passes the mcp subcommand', entry.args[1], 'mcp')
      equal(
        'client-config --print: pins the runtime dir',
        entry.env && entry.env.DB_MCP_RUNTIME,
        preview,
      )
      check(
        'client-config --print: no version in the path',
        !/dsh-db-mcp-agent-\d|node_modules[\\/]dsh-db-mcp[\\/]1\.\d/.test(entry.args[0]),
      )
    }
  }
  check(
    'client-config --print: writes no launcher file',
    !existsSync(path.join(preview, 'dsh-db-mcp-launcher.mjs')),
  )
  check('client-config --print: creates no secret key', !existsSync(path.join(preview, 'secret.key')))
  check(
    'client-config --print: writes nothing at all',
    readdirSync(preview).length === 0,
    `found ${JSON.stringify(readdirSync(preview))}`,
  )
  rmSync(preview, { recursive: true, force: true })
}

{
  // The launcher is generated code; its shape is asserted here, and the path
  // decisions it makes are exercised for real in the block below.
  const source = launcherScript()
  check('launcher: refuses an npx cache path', /_npx/.test(source))
  check('launcher: says where to install when nothing resolves', /npm install -g dsh-db-mcp/.test(source))
  check('launcher: writes nothing to stdout before the handoff', !/process\.stdout\.write/.test(source))
  check('launcher: asks npm for the global root through a shell', /execSync\("npm root -g"/.test(source))
  check('launcher: never spawns npm.cmd directly', !/execFileSync|npm\.cmd/.test(source))
  const syntaxFile = path.join(work, 'generated-launcher-check.mjs')
  writeFileSync(syntaxFile, source, 'utf8')
  const syntax = spawnSync(process.execPath, ['--check', syntaxFile], { encoding: 'utf8' })
  check('launcher: parses as a module', syntax.status === 0, syntax.stderr?.slice(0, 300))
}

/* ------------------------------------------------ resolving where it runs */

{
  // The launcher is generated code whose whole job is a path decision under
  // conditions this machine cannot otherwise reach (a second node version, a
  // custom prefix, an uninstalled copy). So each case is built as a small
  // directory tree and the launcher is actually RUN against it — the previous
  // version of this block only grepped the generated text, which let a fallback
  // that throws on Windows pass for years.
  const sandbox = path.join(work, 'launcher-lab')
  mkdirSync(sandbox, { recursive: true })
  const nodeSource = process.execPath

  /** A package copy that announces itself instead of doing any work. */
  function fakePackage(label) {
    const dir = path.join(sandbox, `copy-${label}`)
    mkdirSync(path.join(dir, 'src'), { recursive: true })
    writeFileSync(
      path.join(dir, 'src', 'cli.js'),
      `console.log(${JSON.stringify(`RAN ${label}`)})\n`,
    )
    return dir
  }

  /**
   * Where npm puts global packages under a prefix. The two platforms disagree:
   * Windows installs into `<prefix>/node_modules`, POSIX into
   * `<prefix>/lib/node_modules`, with node itself in `<prefix>/bin`. A fixture
   * that plants `node_modules` next to the binary is therefore a Windows
   * installation only, and a launcher test built on it proves nothing on macOS
   * or Linux.
   */
  function globalModulesDir(prefix) {
    return process.platform === 'win32'
      ? path.join(prefix, 'node_modules')
      : path.join(prefix, 'lib', 'node_modules')
  }

  /** A node installation laid out the way the platform actually installs it. */
  function fakeNode(name, packageLabel) {
    const prefix = path.join(sandbox, `nm-${name}`)
    const bin = process.platform === 'win32' ? prefix : path.join(prefix, 'bin')
    mkdirSync(bin, { recursive: true })
    // Copying node is cheap (~30ms) and gives the launcher a genuine
    // process.execPath under a directory of its choosing.
    const exe = path.join(bin, process.platform === 'win32' ? 'node.exe' : 'node')
    copyFileSync(nodeSource, exe)
    let pkg = null
    if (packageLabel) {
      pkg = path.join(globalModulesDir(prefix), 'dsh-db-mcp')
      mkdirSync(path.join(pkg, 'src'), { recursive: true })
      writeFileSync(
        path.join(pkg, 'src', 'cli.js'),
        `console.log(${JSON.stringify(`RAN ${packageLabel}`)})\n`,
      )
    }
    return { exe, pkg }
  }

  /** A runtime with an install pointer, and nothing else. */
  function fakeRuntime(name, pointer) {
    const dir = path.join(sandbox, `rt-${name}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'dsh-db-mcp-launcher.mjs'), launcherScript())
    if (pointer) {
      writeFileSync(path.join(dir, 'install.json'), JSON.stringify(pointer, null, 2))
    }
    return dir
  }

  /** Run a launcher the way a client would: node <launcher> [args]. */
  function runLauncher(exe, runtime, env = {}, args = ['mcp']) {
    // npm_config_prefix keeps `npm root -g` inside the sandbox, so the package
    // installed on the real machine can never make a negative case pass.
    const result = spawnSync(exe, [path.join(runtime, 'dsh-db-mcp-launcher.mjs'), ...args], {
      cwd: sandbox,
      encoding: 'utf8',
      env: {
        ...process.env,
        DB_MCP_RUNTIME: runtime,
        DB_MCP_PACKAGE_DIR: '',
        npm_config_prefix: path.join(sandbox, 'prefix-none'),
        ...env,
      },
    })
    return {
      status: result.status,
      out: (result.stdout || '').trim(),
      err: (result.stderr || '').trim(),
    }
  }

  const oldTree = fakeNode('old', 'old-tree')
  const newTree = fakeNode('new', 'new-tree')
  const bareTree = fakeNode('bare', null)

  // Two directories of the SAME major version, each with its own copy.
  {
    const runtime = fakeRuntime('same-major-old', {
      mode: 'global',
      packageRoot: oldTree.pkg,
      node: process.version,
    })
    const ran = runLauncher(oldTree.exe, runtime)
    check(
      'launcher: a global install runs the copy belonging to the node that starts it',
      ran.out === 'RAN old-tree',
      `out=${JSON.stringify(ran.out)} err=${ran.err.slice(0, 200)}`,
    )
    // Same version string, different directory: the pointer must not decide.
    writeFileSync(
      path.join(runtime, 'install.json'),
      JSON.stringify({ mode: 'global', packageRoot: oldTree.pkg, node: process.version }),
    )
    const other = runLauncher(newTree.exe, runtime)
    check(
      'launcher: a second directory of the same major is resolved by the running node',
      other.out === 'RAN new-tree',
      `out=${JSON.stringify(other.out)} err=${other.err.slice(0, 200)}`,
    )
  }

  // The recorded tree exists but belongs to a node that is no longer current:
  // that must NOT be used, and the failure must say which node is current.
  {
    const runtime = fakeRuntime('stale-global', {
      mode: 'global',
      packageRoot: oldTree.pkg,
      node: 'v18.0.0',
    })
    const ran = runLauncher(bareTree.exe, runtime)
    check('launcher: refuses to fall back to another node version', ran.status !== 0)
    check(
      'launcher: does not run the stale copy',
      !ran.out.includes('RAN old-tree'),
      `out=${JSON.stringify(ran.out)}`,
    )
    check(
      'launcher: names the current node version and executable when nothing resolves',
      ran.err.includes(process.version) && ran.err.includes(bareTree.exe),
      ran.err.slice(0, 300),
    )
    check('launcher: names the install command', /npm install -g dsh-db-mcp/.test(ran.err))
  }

  // A custom npm prefix: the package lives under `npm root -g`, not next to
  // node itself, and the launcher has to ask npm rather than guess.
  {
    const prefix = path.join(sandbox, 'prefix-custom')
    const pkg = path.join(globalModulesDir(prefix), 'dsh-db-mcp')
    mkdirSync(path.join(pkg, 'src'), { recursive: true })
    writeFileSync(path.join(pkg, 'src', 'cli.js'), 'console.log("RAN prefix-custom")\n')
    const runtime = fakeRuntime('prefix', { mode: 'global', packageRoot: pkg })
    const ran = runLauncher(bareTree.exe, runtime, { npm_config_prefix: prefix })
    check(
      'launcher: honours a custom npm prefix',
      ran.out === 'RAN prefix-custom',
      `out=${JSON.stringify(ran.out)} err=${ran.err.slice(0, 200)}`,
    )
  }

  // Project and source installs record a directory nothing else can rediscover,
  // so those keep using it even when a global copy exists.
  {
    const project = fakePackage('project-dep')
    const runtime = fakeRuntime('project', { mode: 'project', packageRoot: project })
    const ran = runLauncher(newTree.exe, runtime)
    check(
      'launcher: a project install uses the recorded directory',
      ran.out === 'RAN project-dep',
      `out=${JSON.stringify(ran.out)} err=${ran.err.slice(0, 200)}`,
    )
  }

  {
    const source = fakePackage('source-checkout')
    const runtime = fakeRuntime('source', { mode: 'source', packageRoot: source })
    const ran = runLauncher(newTree.exe, runtime)
    check(
      'launcher: a source checkout uses the recorded directory',
      ran.out === 'RAN source-checkout',
      `out=${JSON.stringify(ran.out)} err=${ran.err.slice(0, 200)}`,
    )
  }

  {
    const runtime = fakeRuntime('project-gone', {
      mode: 'project',
      packageRoot: path.join(sandbox, 'copy-uninstalled'),
    })
    const ran = runLauncher(newTree.exe, runtime)
    check('launcher: a recorded directory that is gone is an error', ran.status !== 0)
    check(
      'launcher: the error explains the install mode',
      /project install/.test(ran.err) && /client-config/.test(ran.err),
      ran.err.slice(0, 300),
    )
    check(
      'launcher: it does not silently use a global copy instead',
      !ran.out.includes('RAN new-tree'),
      `out=${JSON.stringify(ran.out)}`,
    )
  }

  // DB_MCP_PACKAGE_DIR stays first, and says so when it is wrong.
  {
    const override = fakePackage('override')
    const runtime = fakeRuntime('override', { mode: 'global', packageRoot: oldTree.pkg })
    const ran = runLauncher(newTree.exe, runtime, { DB_MCP_PACKAGE_DIR: override })
    check(
      'launcher: DB_MCP_PACKAGE_DIR wins',
      ran.out === 'RAN override',
      `out=${JSON.stringify(ran.out)}`,
    )
    const bad = runLauncher(newTree.exe, runtime, {
      DB_MCP_PACKAGE_DIR: path.join(sandbox, 'copy-missing'),
    })
    check('launcher: an unusable DB_MCP_PACKAGE_DIR is an error', bad.status !== 0)
    check(
      'launcher: the error names the variable',
      /DB_MCP_PACKAGE_DIR/.test(bad.err),
      bad.err.slice(0, 200),
    )
  }

  // An npx cache path is refused wherever it is recorded.
  {
    const runtime = fakeRuntime('npx', {
      mode: 'global',
      packageRoot: path.join(sandbox, '_npx', 'abc123', 'node_modules', 'dsh-db-mcp'),
    })
    const ran = runLauncher(newTree.exe, runtime)
    check('launcher: refuses an npx cache path', ran.status !== 0)
    check('launcher: the npx error says why', /npx cache/.test(ran.err), ran.err.slice(0, 200))
  }

  // The cases above use stand-in packages so the decision is visible in one
  // line. This one puts the REAL cli.js behind the launcher: a handoff that
  // resolves the right directory and then reaches a program that decides it was
  // imported and does nothing is a failure no path assertion would catch — and
  // that is exactly what a junction-preserving path comparison caused.
  {
    const prefix = path.join(sandbox, 'prefix-real')
    const pkg = path.join(globalModulesDir(prefix), 'dsh-db-mcp')
    mkdirSync(pkg, { recursive: true })
    cpSync(path.join(root, 'src'), path.join(pkg, 'src'), { recursive: true })
    cpSync(path.join(root, 'package.json'), path.join(pkg, 'package.json'))
    const runtime = fakeRuntime('real', { mode: 'global', packageRoot: pkg })
    const ran = runLauncher(bareTree.exe, runtime, {
      npm_config_prefix: prefix,
      DB_MCP_RUNTIME: runtime,
    }, ['bogus-command'])
    check(
      'launcher: the real cli.js runs behind the handoff',
      /dsh-db-mcp — use the data sources without DSH/.test(`${ran.out}${ran.err}`),
      `out=${ran.out.slice(0, 120)} err=${ran.err.slice(0, 200)}`,
    )
    check(
      'launcher: an unknown command still exits non-zero',
      ran.status !== 0,
      `status=${ran.status}`,
    )
  }
}

/* ----------------------------------------------------- mcp stdio handoff */

{
  // A runtime with no venv: `mcp` must fail loudly on stderr and leave stdout
  // completely empty — a client that gets anything but protocol frames is
  // broken. This needs no Python at all, so it always runs.
  const result = run(work, ['mcp'])
  check('mcp: a runtime without a venv fails', result.status !== 0)
  equal('mcp: stdout stays empty', result.out, '')
  check('mcp: the error names setup', /setup/.test(result.err))
}

{
  // `mcp` starts a client session, so it must not rewrite the install pointer:
  // a client that spawns the launcher many times would otherwise race itself on
  // that file. Only the two commands a person runs deliberately may update it.
  const dir = path.join(work, 'mcp-no-write')
  mkdirSync(dir, { recursive: true })
  const pointerFile = path.join(dir, 'install.json')
  const seeded = JSON.stringify(
    { mode: 'source', packageRoot: '/nowhere/dsh-db-mcp', version: '0.0.0', updatedAt: 'fixed' },
    null,
    2,
  )
  writeFileSync(pointerFile, seeded)
  run(dir, ['mcp'])
  equal('mcp: leaves install.json untouched', readFileSync(pointerFile, 'utf8'), seeded)
}

{
  // `setup` is often the first command a new install runs, so it records the
  // pointer too; otherwise a user who sets up first and configures later would
  // have a launcher with nothing to resolve. Installing the dependencies is the
  // expensive part, so only the wiring is asserted here — the CI job that runs
  // `dsh-db-mcp setup` and then starts the launcher is the behavioural proof.
  const source = readFileSync(cliFile, 'utf8')
  const setup = source.slice(source.indexOf('async function commandSetup'))
  const end = setup.indexOf('async function commandMcp')
  const body = end === -1 ? setup : setup.slice(0, end)
  /* The pointer writer is shared with the standalone page and lives in
     src/host.js, so the call now names the runtime directory and the version. */
  check(
    'setup: records the install pointer',
    /writeInstallPointer\(host\.cli\.dir, PACKAGE_ROOT, host\.version\)/.test(body),
    body.slice(-400),
  )
  check('setup: does not record an npx cache path', /isNpxCache\(PACKAGE_ROOT\)/.test(body))
}

/* ------------------------------------------------- --no-shortcut wiring */

{
  const parsed = parseArgs(['setup', '--no-shortcut'])
  equal('parse: --no-shortcut is a boolean switch', parsed.flags['no-shortcut'], true)
  equal('parse: --no-shortcut leaves the command positional', parsed.positional.join(','), 'setup')
}

{
  const result = run(work, ['ui', '--no-shortcut'])
  equal('ui --no-shortcut: is a usage error', result.status, 2)
  check('ui --no-shortcut: names the flag', result.err.includes('--no-shortcut'), result.err)
  check('ui --no-shortcut: names setup as the owner', result.err.includes('"setup"'), result.err)
}

{
  const result = run(work, ['setup', '--no-shortcut=yes'])
  equal('setup --no-shortcut=yes: a switch takes no value', result.status, 2)
  check('setup --no-shortcut=yes: says so', /does not take a value/.test(result.err), result.err)
}

{
  const helped = run(work, ['help'])
  check('help: mentions --no-shortcut', helped.out.includes('--no-shortcut'), helped.out)
  check('help: says setup leaves a launcher on the desktop', /launcher on (your|the) desktop/i.test(helped.out), helped.out)
  check(
    'help: names the three platform files',
    ['dsh-db-mcp.lnk', 'dsh-db-mcp.command', 'dsh-db-mcp.desktop'].every((name) => helped.out.includes(name)),
    helped.out,
  )
  check('help: setup line mentions the desktop launcher', helped.out.includes('leave a desktop launcher'), helped.out)
}

{
  /* setup spends a minute installing dependencies, so the wiring is asserted
     on the source: the step exists, runs after the install pointer is written,
     sits before "setup complete", is guarded by --no-shortcut, and the two
     messages are the ones a person reads. The behaviour of the step itself is
     covered in dev/shortcut.test.mjs. */
  const source = readFileSync(cliFile, 'utf8')
  const setup = source.slice(source.indexOf('async function commandSetup'))
  const end = setup.indexOf('async function commandMcp')
  const body = end === -1 ? setup : setup.slice(0, end)
  const atShortcut = body.indexOf('createDesktopShortcut(')
  check('setup: calls createDesktopShortcut', atShortcut >= 0, body.slice(-300))
  check('setup: shortcut step comes after the install pointer', atShortcut > body.indexOf('writeInstallPointer('))
  check('setup: shortcut step comes before "setup complete"', atShortcut !== -1 && atShortcut < body.indexOf('stdout("setup complete")'))
  check('setup: the step is guarded by --no-shortcut', body.includes('flags["no-shortcut"] !== true'))
  check('setup: reports the path on success', body.includes('stderr(`shortcut: ${shortcut.path}`)'))
  check('setup: reports skipped or failed without failing setup', body.includes('stderr(`shortcut: skipped — ${shortcut.reason}`)'))
  check('setup: imports createDesktopShortcut from ./shortcut.js', /import \{ createDesktopShortcut \} from "\.\/shortcut\.js";/.test(source))
}

/* ------------------------------------------------- writing real config files */

{
  // Exercise the actual writers (not just --print) against a fake home, so the
  // TOML block replacement and the JSON merge are covered without touching this
  // machine's editor configs.
  const home = mkdtempSync(path.join(tmpdir(), 'dbmcp-home-'))
  const runtime = path.join(home, 'runtime')
  mkdirSync(runtime, { recursive: true })
  const env = {
    USERPROFILE: home,
    HOME: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
  }
  const runHome = (args) => {
    const result = spawnSync(process.execPath, [cliFile, ...args], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, ...env, DB_MCP_RUNTIME: runtime },
    })
    return { status: result.status, out: result.stdout || '', err: result.stderr || '' }
  }

  const codexFile = path.join(home, '.codex', 'config.toml')
  mkdirSync(path.dirname(codexFile), { recursive: true })
  writeFileSync(
    codexFile,
    [
      '# hand-written config',
      'model = "o3"',
      '',
      '[mcp_servers.other]',
      'command = "python"',
      'args = ["other.py"]',
      'env = { TOKEN = "keep-me" }',
      '',
      '# trailing note',
      '',
    ].join('\n'),
    'utf8',
  )

  const codex = runHome(['client-config', 'codex'])
  equal('client-config codex: exits 0', codex.status, 0)
  const toml = readFileSync(codexFile, 'utf8')
  check('client-config codex: adds our table', /\[mcp_servers\.dsh-db-mcp\]/.test(toml))
  check('client-config codex: keeps the other server', /\[mcp_servers\.other\]/.test(toml))
  check('client-config codex: keeps the other secret', /keep-me/.test(toml))
  check('client-config codex: keeps comments', /# hand-written config/.test(toml) && /# trailing note/.test(toml))
  check('client-config codex: keeps unrelated settings', /model = "o3"/.test(toml))
  check('client-config codex: points at the launcher', /dsh-db-mcp-launcher\.mjs/.test(toml))

  runHome(['client-config', 'codex'])
  const twice = readFileSync(codexFile, 'utf8')
  equal(
    'client-config codex: running twice does not duplicate the table',
    (twice.match(/\[mcp_servers\.dsh-db-mcp\]/g) || []).length,
    1,
  )

  const cursor = runHome(['client-config', 'cursor'])
  equal('client-config cursor: exits 0', cursor.status, 0)
  const cursorFile = path.join(home, '.cursor', 'mcp.json')
  check('client-config cursor: writes the file', existsSync(cursorFile))
  if (existsSync(cursorFile)) {
    let parsed = null
    try {
      parsed = JSON.parse(readFileSync(cursorFile, 'utf8'))
    } catch {
      parsed = null
    }
    check('client-config cursor: valid JSON', parsed !== null)
    check(
      'client-config cursor: entry under mcpServers',
      Boolean(parsed && parsed.mcpServers && parsed.mcpServers['dsh-db-mcp']),
    )
  }

  const pointerFile = path.join(runtime, 'install.json')
  check('client-config: writes the install pointer', existsSync(pointerFile))
  if (existsSync(pointerFile)) {
    const pointer = JSON.parse(readFileSync(pointerFile, 'utf8'))
    check('client-config: the pointer names a package root', typeof pointer.packageRoot === 'string')
    check(
      'client-config: the pointer has no npx cache path',
      !/[\\/]_npx[\\/]/.test(pointer.packageRoot),
    )
    check('client-config: the pointer records the version', typeof pointer.version === 'string')
    // The pointer is only ever consulted for project and source installs; a
    // global one is resolved from the running node. Recording the mode is what
    // lets the launcher tell them apart after a node upgrade.
    check(
      'client-config: the pointer records the install mode',
      pointer.mode === 'source',
      `mode=${JSON.stringify(pointer.mode)}`,
    )
  }

  rmSync(home, { recursive: true, force: true })
}

rmSync(work, { recursive: true, force: true })

/* ---------------------------------------------------------------- report */

console.log(`\n${passed}/${passed + failures.length} checks passed`)
for (const name of failures) console.log(`FAIL ${name}`)
for (const name of skipped) console.log(`SKIP ${name}`)
if (failures.length) process.exit(1)
