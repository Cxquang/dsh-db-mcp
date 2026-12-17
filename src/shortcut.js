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
import { isAbsolute, posix, resolve, win32 } from 'node:path'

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
