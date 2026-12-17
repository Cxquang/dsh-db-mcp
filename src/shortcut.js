/**
 * The launcher `dsh-db-mcp setup` leaves on the desktop.
 *
 * There is no cross-platform way to make a desktop entry, so each platform gets
 * the file it understands:
 *
 *   - Windows: `dsh-db-mcp.lnk`, written through PowerShell's WScript.Shell.
 *     Its target is `node`, its arguments run `bin/dsh-db-mcp.js ui --runtime
 *     <dir>`, and it starts in the package root.
 *   - macOS: `dsh-db-mcp.command`, a /bin/sh script Terminal opens with a
 *     double click. The paths are single-quoted for the shell.
 *   - Linux: `dsh-db-mcp.desktop`, a desktop entry with `Terminal=true` and the
 *     `.desktop` Exec quoting rules (which are the freedesktop ones, not the
 *     shell's).
 *
 * All three run `ui`, which prints a start link, opens the browser, and stops
 * when the terminal window is closed. `shortcutPlan` is the pure part (paths
 * and file contents); `createDesktopShortcut` resolves the desktop directory
 * and writes the file, and never throws: a machine without a desktop still
 * finishes `setup`.
 */
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, posix, resolve, win32 } from 'node:path'

export const SHORTCUT_DESCRIPTION = 'dsh-db-mcp — open the management page'

/* POSIX shell: wrap in single quotes; a single quote inside becomes '\'' . */
export function shQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`
}

/* Desktop Entry Exec quoting: every argument that contains a reserved character
   is wrapped in double quotes, with \ " ` $ backslash-escaped inside; a percent
   is doubled everywhere because Exec treats % as a field code. */
const DESKTOP_EXEC_RESERVED = /[\s"'\\><~|&;$*?#()`]/

export function desktopExecArg(value) {
  const text = String(value).replace(/%/g, '%%')
  if (text === '' || DESKTOP_EXEC_RESERVED.test(text)) {
    return `"${text.replace(/[\\"`$]/g, '\\$&')}"`
  }
  return text
}

/**
 * What the launcher of one platform looks like: where it goes on the desktop
 * and what is inside it. `null` for a platform with no desktop entry.
 */
export function shortcutPlan({
  platform,
  nodePath,
  packageRoot,
  runtimeDir,
  desktopDir,
  iconPath = '',
  pngPath = '',
}) {
  /* The separators belong to the target platform, not to the machine that
     happens to be planning (tests plan a macOS or Linux entry on Windows). */
  const joiner = platform === 'win32' ? win32 : posix
  const binPath = joiner.join(packageRoot, 'bin', 'dsh-db-mcp.js')
  if (platform === 'win32') {
    return {
      platform,
      kind: 'lnk',
      path: win32.join(desktopDir, 'dsh-db-mcp.lnk'),
      target: nodePath,
      arguments: `"${binPath}" ui --runtime "${runtimeDir}"`,
      workingDirectory: packageRoot,
      iconLocation: iconPath ? `${iconPath},0` : '',
      description: SHORTCUT_DESCRIPTION,
      content: null,
      mode: null,
    }
  }
  if (platform === 'darwin') {
    return {
      platform,
      kind: 'command',
      path: posix.join(desktopDir, 'dsh-db-mcp.command'),
      target: '',
      arguments: '',
      workingDirectory: packageRoot,
      iconLocation: '',
      description: SHORTCUT_DESCRIPTION,
      content: [
        '#!/bin/sh',
        '# dsh-db-mcp — open the management page (written by dsh-db-mcp setup)',
        `exec ${shQuote(nodePath)} ${shQuote(binPath)} ui --runtime ${shQuote(runtimeDir)}`,
      ].join('\n') + '\n',
      mode: 0o755,
    }
  }
  if (platform === 'linux') {
    return {
      platform,
      kind: 'desktop',
      path: posix.join(desktopDir, 'dsh-db-mcp.desktop'),
      target: '',
      arguments: '',
      workingDirectory: packageRoot,
      iconLocation: '',
      description: SHORTCUT_DESCRIPTION,
      content: [
        '[Desktop Entry]',
        'Type=Application',
        'Version=1.0',
        'Name=dsh-db-mcp',
        `Comment=${SHORTCUT_DESCRIPTION}`,
        `Exec=${desktopExecArg(nodePath)} ${desktopExecArg(binPath)} ui --runtime ${desktopExecArg(runtimeDir)}`,
        'Terminal=true',
        `Icon=${pngPath}`,
        'Categories=Development;Database;',
      ].join('\n') + '\n',
      mode: 0o755,
    }
  }
  return null
}

/* PowerShell 5.1 (the one every Windows has): UTF-8 stdout, then the Desktop
   special folder (which may be redirected, e.g. to OneDrive). */
const PS_DESKTOP_SCRIPT =
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; [Environment]::GetFolderPath(\'Desktop\')'

/* Every value reaches the script through the environment: a path with a quote
   or a dollar sign then needs no escaping in the PowerShell source at all. */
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

/* Why a spawnSync result is a failure, or null when PowerShell said it worked. */
function powerShellFailure(result) {
  if (!result) return 'powershell returned nothing'
  if (result.error) return result.error.message || String(result.error)
  if (result.status === 0) return null
  const text = `${result.stderr || ''}\n${result.stdout || ''}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== '')
  if (text) return text
  if (result.status === null || result.status === undefined) {
    return `powershell was terminated (${result.signal || 'no exit code'})`
  }
  return `powershell exited with code ${result.status}`
}

/* Where the desktop is, or null. An explicit desktopDir wins (it is also how
   the tests drive every platform from one machine). */
function resolveDesktopDir({ platform, homeDir, env, run, exists, desktopDir }) {
  if (typeof desktopDir === 'string' && desktopDir !== '') return desktopDir
  if (platform === 'win32') {
    let result
    try {
      result = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS_DESKTOP_SCRIPT], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 15000,
        env,
      })
    } catch {
      return null
    }
    if (!result || result.error || result.status !== 0) return null
    const out = String(result.stdout || '').trim()
    return out || null
  }
  if (platform === 'darwin') {
    const candidate = join(homeDir, 'Desktop')
    return exists(candidate) ? candidate : null
  }
  /* Linux: the XDG user-dirs answer, then XDG_DESKTOP_DIR, then ~/Desktop.
     xdg-user-dir answers $HOME when no desktop is configured; that is not a
     desktop directory and must not be used as one. */
  try {
    const result = run('xdg-user-dir', ['DESKTOP'], { encoding: 'utf8', timeout: 15000, env })
    if (result && !result.error && result.status === 0) {
      const out = String(result.stdout || '').split(/\r?\n/)[0].trim()
      if (out && isAbsolute(out) && resolve(out) !== resolve(homeDir) && exists(out)) return out
    }
  } catch {
    /* no xdg-user-dir on this machine: fall through to the next source */
  }
  const fromEnv = env && typeof env.XDG_DESKTOP_DIR === 'string' ? env.XDG_DESKTOP_DIR.trim() : ''
  if (fromEnv && isAbsolute(fromEnv) && resolve(fromEnv) !== resolve(homeDir) && exists(fromEnv)) return fromEnv
  const candidate = join(homeDir, 'Desktop')
  return exists(candidate) ? candidate : null
}

/**
 * Put the launcher for this machine on the desktop. Never throws: every
 * outcome — created, skipped (no desktop, no entry for this platform) or
 * failed — comes back as `{ ok, path, skipped, reason }`, so `setup` can print
 * one line and still succeed.
 */
export function createDesktopShortcut({
  packageRoot,
  runtimeDir,
  nodePath = process.execPath,
  platform = process.platform,
  homeDir = homedir(),
  env = process.env,
  desktopDir,
  iconPath,
  pngPath,
  run = spawnSync,
  exists = existsSync,
  writeFile = writeFileSync,
  chmod = chmodSync,
} = {}) {
  let target = null
  try {
    if (platform !== 'win32' && platform !== 'darwin' && platform !== 'linux') {
      return { ok: false, path: null, skipped: true, reason: `desktop entries are not supported on ${platform}` }
    }
    const dir = resolveDesktopDir({ platform, homeDir, env, run, exists, desktopDir })
    if (!dir || !exists(dir)) {
      return { ok: false, path: null, skipped: true, reason: 'no desktop directory' }
    }
    const icon = iconPath !== undefined ? iconPath : exists(join(packageRoot, 'icon.ico')) ? join(packageRoot, 'icon.ico') : ''
    const png = pngPath !== undefined ? pngPath : join(packageRoot, 'icon.png')
    const plan = shortcutPlan({ platform, nodePath, packageRoot, runtimeDir, desktopDir: dir, iconPath: icon, pngPath: png })
    target = plan.path
    if (plan.kind === 'lnk') {
      let result
      try {
        result = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_CREATE_SCRIPT], {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 15000,
          env: {
            ...env,
            DBMCP_SHORTCUT_LNK: plan.path,
            DBMCP_SHORTCUT_TARGET: plan.target,
            DBMCP_SHORTCUT_ARGS: plan.arguments,
            DBMCP_SHORTCUT_WORKDIR: plan.workingDirectory,
            DBMCP_SHORTCUT_ICON: plan.iconLocation,
            DBMCP_SHORTCUT_DESC: plan.description,
          },
        })
      } catch (error) {
        return { ok: false, path: plan.path, skipped: false, reason: (error && error.message) || String(error) }
      }
      const failure = powerShellFailure(result)
      if (failure) return { ok: false, path: plan.path, skipped: false, reason: failure }
      if (!exists(plan.path)) {
        return { ok: false, path: plan.path, skipped: false, reason: 'powershell reported success but the shortcut file is missing' }
      }
      return { ok: true, path: plan.path, skipped: false, reason: '' }
    }
    writeFile(plan.path, plan.content, { encoding: 'utf8', mode: plan.mode })
    chmod(plan.path, plan.mode)
    return { ok: true, path: plan.path, skipped: false, reason: '' }
  } catch (error) {
    return { ok: false, path: target, skipped: false, reason: (error && error.message) || String(error) }
  }
}
