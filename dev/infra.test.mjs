/**
 * Regression guards for the test infrastructure itself.
 *
 * `docs/development.md` names two traps that have bitten this repository
 * before. Both fixes are in place, but nothing failed if someone undid them —
 * these two checks are that missing alarm.
 *
 *   1. `dev/selftest.mjs` takes `--dir=<path>`. The value has to be sliced off
 *      the flag before it is used as a directory; passing the whole argument on
 *      creates a folder literally named `--dir=C:\...` next to the caller and
 *      the run looks fine while writing somewhere it was told not to.
 *   2. Line-anchored regexes must tolerate a trailing `\r`. Windows checkouts
 *      with `core.autocrlf` hand the reader CRLF files, and an anchored `$`
 *      then matches nothing at all — the parser returns zero statements for a
 *      project full of joins. Every parser that reads a text file here splits
 *      on `\r?\n` for that reason; the built artifact is guarded by
 *      `dev/build-client.mjs --check`.
 *
 * Run through `npm test`.
 */
import { exec, execFile, execFileSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { REFUSED_PORTS, refusedByFetch } from './port.mjs'

const run = promisify(execFile)
/* For the one command that has to go through a shell: `exec` takes a single
   string, so there are no arguments for Node to concatenate unescaped (see the
   `npm pack` call below). */
const runShell = promisify(exec)
const root = resolve(fileURLToPath(new URL('..', import.meta.url)))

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

/**
 * The selftest writes into the directory it is given and deletes it again on a
 * clean run, so `--keep` is what makes the result inspectable. A run without it
 * still proves the point: a mis-sliced `--dir=` leaves a stray folder behind and
 * the kept directory would not exist at all.
 */
const scratch = await mkdtemp(join(tmpdir(), 'dbmcp-infra-'))
const target = join(scratch, 'runtime dir')
try {
  const { stdout } = await run(process.execPath, ['dev/selftest.mjs', `--dir=${target}`, '--keep'], {
    cwd: root,
    timeout: 120_000,
    maxBuffer: 8 * 1024 * 1024,
  })
  const kept = await stat(target).catch(() => null)
  check(
    'selftest: --dir= is read as a path, not passed through as a flag',
    Boolean(kept && kept.isDirectory()),
    `no directory at ${target}; tail: ${stdout.trim().split('\n').slice(-2).join(' | ')}`,
  )

  const entries = await readdir(root)
  const strays = entries.filter((entry) => entry.startsWith('--dir'))
  check('selftest: a --dir= run leaves no folder named after the flag', strays.length === 0, strays.join(', '))

  check('selftest: the run itself finishes green', /checks passed/.test(stdout) && !/FAIL /.test(stdout), stdout.trim().split('\n').slice(-1)[0])
} finally {
  await rm(scratch, { recursive: true, force: true })
}

/**
 * The catalog refresh limits are needed by three layers: `server/store.py` obeys
 * them, `src/host.js` clamps them, the panel renders them. Three hand-kept copies
 * drift silently — the panel would accept 3000 ms while the server clamped 5000.
 * So the numbers live in `server/catalog-limits.json` and this block proves every
 * layer reads that file instead of stating its own.
 */
const limitsFile = JSON.parse(await readFile(join(root, 'server', 'catalog-limits.json'), 'utf8'))
const storeSource = await readFile(join(root, 'server', 'store.py'), 'utf8')
const hostSource = await readFile(join(root, 'src', 'host.js'), 'utf8')
const clientSource = await readFile(join(root, 'client.parts', 'app.js'), 'utf8')

check(
  'limits: server/store.py reads the shared file',
  /CATALOG_LIMITS_FILE\s*=\s*Path\(__file__\)\.resolve\(\)\.parent \/ "catalog-limits\.json"/.test(storeSource),
)

const storeFallback = /_FALLBACK_LIMITS\s*=\s*\{[\s\S]{0,200}?"defaults":\s*\{([^}]*)\}/.exec(storeSource)
// Every key in the file, not a hand-picked pair: a fifth limit added to
// `catalog-limits.json` must be added to both fallbacks too, and a check that
// names the keys it knows about would let the new one drift in silence.
const defaultKeys = Object.keys(limitsFile.defaults)
check(
  'limits: the store fallback still matches the file',
  Boolean(storeFallback) &&
    defaultKeys.every(
      (key) =>
        Number(new RegExp(`"?${key}"?\\s*:\\s*(\\d+)`).exec(storeFallback[1])?.[1]) ===
        limitsFile.defaults[key],
    ),
  storeFallback ? storeFallback[1].replace(/\s+/g, ' ').trim() : 'no _FALLBACK_LIMITS found',
)

check(
  'limits: src/host.js reads the shared file',
  /CATALOG_LIMIT_FILE = join\([\s\S]{0,160}?"server",\s*"catalog-limits\.json",?\s*\)/.test(hostSource),
)

const hostFallback = /CATALOG_LIMIT_FALLBACK\s*=\s*\{([\s\S]{0,400}?)\n  \};/.exec(hostSource)
const hostBody = hostFallback ? hostFallback[1] : ''
const hostDefaultsOk = defaultKeys.every(
  (key) => Number(new RegExp(`\\b${key}:\\s*(\\d+)`).exec(hostBody)?.[1]) === limitsFile.defaults[key],
)
const hostBoundsOk = Object.keys(limitsFile.bounds).every((key) => {
  const pair = new RegExp(`\\b${key}:\\s*\\[\\s*(\\d+)\\s*,\\s*(\\d+)\\s*\\]`).exec(hostBody)
  return Number(pair?.[1]) === limitsFile.bounds[key][0] && Number(pair?.[2]) === limitsFile.bounds[key][1]
})
check(
  'limits: the host fallback still matches the file',
  Boolean(hostFallback) && hostDefaultsOk && hostBoundsOk,
  hostFallback ? hostFallback[0].replace(/\s+/g, ' ').slice(0, 200) : 'no CATALOG_LIMIT_FALLBACK found',
)

check(
  'limits: the panel states no numbers of its own',
  /const CATALOG_RULES = catalogRulesFrom\(tools\)/.test(clientSource) &&
    !/key: 'perTableMs',\s*min: \d+/.test(clientSource) &&
    !defaultKeys.some((key) => new RegExp(`\\b${key}:\\s*\\d`).test(clientSource)),
)

/* A call that lands while the child is being swapped used to answer 500 with
   "db-mcp (...) stopped", which reads like the datasource is broken. Two things
   have to hold for the 503 mapping to work: `ensureMcp` must keep the error's
   code (a state that only says "failed" cannot be told apart from a refusal),
   and both places that answer a not-ready state must pass it through the map. */
check(
  'restart window: a failed boot still carries its code',
  /phase: "failed",[\s\S]{0,220}?code: String\(\(error && error\.code\) \|\| ""\),/.test(hostSource),
)
const busyMapped = hostSource.match(/busyResponse\(state\)/g) || []
check(
  'restart window: every not-ready path maps a restart to 503',
  busyMapped.length >= 2 && /busyResponse\(error\)/.test(hostSource),
  `${busyMapped.length} state call site(s)`,
)

/* A shared file only helps if it is in the tarball. `files` listed `server/*.py`
   and `server/requirements.txt`, so `server/catalog-limits.json` — the one place
   the three layers read their numbers from — was left out of `npm pack` and an
   installed copy silently fell back to the constants inside `store.py` and
   `src/host.js`. The two fallbacks agree today, which is exactly why nothing
   failed: the next person to edit the JSON would have shipped a package that
   ignored the edit. Asserted against `files` because that is the list npm uses. */
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const ships = Array.isArray(pkg.files) ? pkg.files : []
const covered = (relative) =>
  ships.some((entry) => {
    const pattern = entry.replace(/^\.\//, '')
    if (!pattern.includes('*')) return relative === pattern || relative.startsWith(`${pattern}/`)
    const regex = new RegExp(`^${pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`)
    return regex.test(relative) || (pattern.endsWith('/**') && relative.startsWith(pattern.slice(0, -3)))
  })

const mustShip = [
  'bin/dsh-db-mcp.js',
  'src/cli.js',
  'src/host.js',
  'src/skill.js',
  'server/catalog-limits.json',
  'server/main.py',
  'server/requirements.txt',
  'skills/db-relations-from-code/SKILL.md',
  'skills/db-relations-from-code/references/entry-points.md',
  'docs/cli.md',
  'docs/cli.zh.md',
]
const missing = mustShip.filter((relative) => !covered(relative))
check(
  'packaging: every file the code loads at runtime is in `files`',
  missing.length === 0,
  missing.length ? `not matched by "files": ${missing.join(', ')}` : '',
)

/* The check above names eight paths, and a list of eight paths cannot fail for a
   ninth file. That is what happened with `server/catalog-limits.json`: it was
   added to a directory `files` covers by extension, nothing enumerated the
   directory, and the package shipped without it. So the real question is asked
   here: every file this checkout would ship from a shipped directory has to be
   named by a `files` pattern, and npm has to agree — a glob that reads correctly
   but that npm matches differently is the same bug one layer down. */
const shippedDirs = ['bin', 'src', 'server', 'docs', 'locale', 'ui', 'skills']

/* The working tree keeps files that must not reach a user. Each rule is here so
   that a new exclusion has to be justified instead of being smuggled in by
   widening a catch-all. `docs/development.md` deliberately keeps the diagrams
   and `asset/` out of the tarball; bytecode is generated by running the suites. */
const notShipped = [
  { rule: /^docs\/[^/]+\.drawio$/, why: 'design documents stay out of the tarball' },
  {
    rule: /^docs\/superpowers\//,
    why: 'implementation plans are working documents for this repository, not for a user',
  },
  {
    rule: /^skills\/[^/]+\/evals\//,
    why: 'skill eval fixtures drive this repository\'s own scoring runs, not the shipped skill',
  },
  { rule: /(^|\/)__pycache__\//, why: 'bytecode is generated' },
  { rule: /\.pyc$/, why: 'bytecode is generated' },
  { rule: /(^|\/)(\.DS_Store|Thumbs\.db)$/, why: 'editor and OS noise' },
]

/* The directory is walked, not `git ls-files`-ed: an untracked file is exactly
   the moment the mistake is cheapest to catch, and a checkout's ignore rules are
   not what decides whether a file ships. */
async function walk(relative) {
  const found = []
  for (const entry of await readdir(join(root, relative), { withFileTypes: true })) {
    const child = `${relative}/${entry.name}`
    if (entry.isDirectory()) found.push(...(await walk(child)))
    else if (entry.isFile()) found.push(child)
  }
  return found
}

const onDisk = (await Promise.all(shippedDirs.map(walk))).flat()
const expectedToShip = onDisk.filter((relative) => !notShipped.some(({ rule }) => rule.test(relative)))

const uncovered = expectedToShip.filter((relative) => !covered(relative))
check(
  'packaging: no file in a shipped directory is left out of `files`',
  uncovered.length === 0,
  uncovered.length
    ? `${uncovered.length} not matched by "files": ${uncovered.slice(0, 8).join(', ')}`
    : '',
)

/* `npm.cmd` cannot be spawned with execFile on Windows (EINVAL, Node's CVE-2024-27980
   mitigation), which is the same trap the launcher fell into; going through the
   shell lets cmd resolve `npm` on PATH and is harmless on POSIX.

   It has to be `exec` with one command string, not `execFile` + `shell: true`:
   Node 24 warns on the latter (DEP0190 — arguments are concatenated, not
   escaped), and on CI that warning is the only thing a green run prints. The
   directory goes in `cwd`, never in the command, so a path with a space needs
   no quoting. */
const packJson = JSON.parse(
  (
    await runShell('npm pack --dry-run --json', {
      cwd: root,
      maxBuffer: 16 * 1024 * 1024,
    })
  ).stdout,
)
const packed = new Set(packJson[0].files.map((file) => file.path))
const dropped = expectedToShip.filter((relative) => !packed.has(relative))
check(
  'packaging: npm actually puts those files in the tarball',
  dropped.length === 0,
  dropped.length ? `${dropped.length} absent from npm pack: ${dropped.slice(0, 8).join(', ')}` : '',
)

/* The plugin card does not link an icon: the host reads `icon` from the manifest,
   inlines the bytes as a data URL, and refuses anything that is not SVG, PNG, JPEG
   or WebP or that is larger than 256 KiB (`package-meta.js`). So the file has to be
   a real PNG under the cap *and* declared, because a manifest entry is only a path —
   a file left out of `files` reaches nobody and the card silently falls back to a
   tile. The svg stays the manifest icon: it is the sharper of the two at the sizes
   the card uses, and the png is the copy for everything that renders raster images. */
const iconPng = await readFile(join(root, 'icon.png')).catch(() => null)
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
check(
  'icon: the png copy is a real png, under the host cap, and shipped',
  iconPng !== null &&
    iconPng.subarray(0, 8).equals(PNG_SIGNATURE) &&
    iconPng.length <= 256 * 1024 &&
    covered('icon.png') &&
    packed.has('icon.png') &&
    pkg.exports?.['./icon.png'] === './icon.png',
  iconPng === null
    ? 'icon.png is missing'
    : `${iconPng.length} bytes, files ${covered('icon.png') ? 'match' : 'MISS it'}, tarball ${packed.has('icon.png') ? 'has it' : 'MISSES it'}`,
)

/**
 * The reveal route exists to show a folder, so its launcher must not be hidden.
 * Windows applies `windowsHide` to the process it starts: explorer.exe under
 * `windowsHide: true` creates the window already invisible, and the route still
 * answers `{ok: true}` — a bug you can only see, never read in a response. The
 * other spawns in the package are helper processes and keep the flag on, so
 * this check is scoped to the revealDir body instead of the whole file.
 */
const revealStart = hostSource.indexOf('async function revealDir(')
const revealEnd = hostSource.indexOf('async function listDatasources(')
/* Comments are stripped first: the comment above the spawn names the wrong
   value while explaining it, and a check that reads prose would fail on the
   explanation instead of the code. */
const revealBody =
  revealStart >= 0 && revealEnd > revealStart
    ? hostSource.slice(revealStart, revealEnd).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    : ''
check(
  'reveal: the launcher is not hidden from the user',
  /windowsHide:\s*false/.test(revealBody) && !/windowsHide:\s*true/.test(revealBody),
  revealBody ? 'revealDir spawns with windowsHide: false' : 'no revealDir body found',
)

/* The trusted publisher recorded on npmjs.org for this package leaves its
   Environment field blank, and npm compares the `environment` claim inside the
   OIDC token against that record. A job that declares `environment:` therefore
   fails at the token exchange with a bare 404 — an error that reads like a
   permissions problem and sends you looking in the wrong file entirely. The
   workflow declared `environment: npm-publish` once; nobody noticed because
   that line only fails on a real publish. This check is the alarm: declaring an
   environment is a two-sided change, so it has to be deliberate, and the comment
   beside the record has to say so. */
const publishYml = await readFile(join(root, '.github', 'workflows', 'publish.yml'), 'utf8')
const publishJob = publishYml.slice(publishYml.indexOf('\njobs:'))
const declaredEnvironment = /^\s+environment:\s*(\S.*)$/m.exec(publishJob)
check(
  'publish: the job declares no environment the npm trust record does not have',
  publishYml.includes('\njobs:') && !declaredEnvironment,
  declaredEnvironment
    ? `publish.yml declares "${declaredEnvironment[1].trim()}" — change the trusted publisher on npmjs.org in the same breath`
    : '',
)
check(
  'publish: the header still says the Environment field is blank',
  /^#\s+Environment:\s*\(leave blank\)$/m.test(publishYml),
  publishYml.includes('Environment:') ? 'header names an environment' : 'no Environment line in the header',
)

/* A tag can name any commit — a side branch, a squash that was never merged,
   one that was force-pushed away. Publishing from such a commit spends the
   version on a tarball no commit on `main` can reproduce, and the only repair
   is another release. The workflow blocks that with `merge-base --is-ancestor`,
   which is worth nothing if the step is quietly edited out, if the checkout
   goes back to a shallow clone (then every tag looks unmerged), or if the
   step is moved after the suites (then it fails late, after a long run).
   Comparing byte offsets in the file text is enough to pin the ordering: the
   ancestry step must appear before the first `npm run test:` in the file. */
const ancestryStep = /- name: The tagged commit is on main\b/.exec(publishYml)
const ancestryBody = ancestryStep
  ? publishYml.slice(ancestryStep.index, publishYml.indexOf('- name:', ancestryStep.index + 10))
  : ''
check(
  'publish: the tag has to name a commit on main',
  Boolean(ancestryStep) && /git merge-base --is-ancestor/.test(ancestryBody),
  ancestryStep ? 'step exists but does not call merge-base --is-ancestor' : 'no ancestry step in publish.yml',
)
check(
  'publish: the ancestry check runs before any test suite',
  Boolean(ancestryStep) && ancestryStep.index < publishYml.search(/npm run test:/),
  ancestryStep ? `step at byte ${ancestryStep.index}` : 'no ancestry step in publish.yml',
)
check(
  'publish: the checkout fetches enough history to answer the ancestry check',
  /uses: actions\/checkout@v\d+[\s\S]{0,400}?fetch-depth:\s*0/.test(publishYml),
  'the default shallow clone would make every tag look unmerged',
)

/* A `workflow_dispatch` run is a rehearsal, not a release. It shares every
   step with the tag push — including `npm publish` — so the two steps that
   touch the registry must carry an `if` that is false for a manual run.
   Checking the exact expression matters: `github.ref_type == 'tag'` alone is
   true when someone chooses an old tag in the manual UI, and deleting the
   guard would silently publish from a manual run. The ancestry check above is
   deliberately exempt: it must still run on every trigger (it answers "not a
   tag, nothing to compare" on a manual run), so no condition is added to it. */
const publishGuard = "github.event_name == 'push' && github.ref_type == 'tag'"
function stepBody(name) {
  const match = new RegExp(`- name: ${name}\\b`).exec(publishYml)
  if (!match) return ''
  const next = publishYml.indexOf('- name:', match.index + 10)
  return publishYml.slice(match.index, next < 0 ? publishYml.length : next)
}
const releaseOnly = ['Publish', 'Verify the release landed']
for (const name of releaseOnly) {
  const body = stepBody(name)
  check(
    `publish: ${name} runs only on a pushed tag`,
    Boolean(body) && new RegExp(`^\\s+if:\\s*${publishGuard.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm').test(body),
    body ? 'the step is present but its `if` guard is missing or different' : `no step named ${name} in publish.yml`,
  )
}
check(
  'publish: the ancestry check has no condition of its own',
  Boolean(ancestryBody) && !/^\s+if:\s/m.test(ancestryBody),
  ancestryBody ? 'the ancestry step carries an `if` — it must run on every trigger' : 'no ancestry step in publish.yml',
)
check(
  'publish: the rehearsal still runs through npm pack --dry-run',
  /npm pack --dry-run/.test(publishYml) &&
    publishYml.search(/npm pack --dry-run/) < publishYml.search(/- name: Publish\b/),
  'the dry run must come before the guarded publish step',
)

/* Reading the version-check step's YAML is not enough: the fix for a manual
   run dying at this step lives INSIDE the script (`GITHUB_REF_TYPE != tag`
   → print why and continue). So actually execute the script three times —
   a matching tag, a mismatching tag and a non-tag run — with a disposable
   package.json, and assert the three outcomes. A step with no `if` that still
   compares on a manual run would fail the third case; a script that skips on
   a real tag would fail the first two. */

function stepScript(name) {
  const lines = stepBody(name).split('\n')
  const idx = lines.findIndex((line) => /^\s+run:\s*\|\s*$/.test(line))
  if (idx < 0) return ''
  const indent = (lines[idx].match(/^(\s*)/) || ['', ''])[1].length
  const body = []
  for (let i = idx + 1; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line.trim()) {
      body.push('')
      continue
    }
    const lead = (line.match(/^(\s*)/) || ['', ''])[1].length
    if (lead <= indent) break
    body.push(line.slice(indent + 2))
  }
  return body.join('\n')
}
const versionScript = stepScript('Check the tag matches package.json')
check(
  'publish: the version-check step has no step-level `if`',
  Boolean(versionScript),
  versionScript ? '' : 'no runnable script found in the version-check step',
)
check(
  'publish: the version-check step has no condition of its own',
  !/^\s+if:\s/m.test(stepBody('Check the tag matches package.json')),
  'a step-level `if` here would skip the check on a tag or run it wrongly on a manual trigger',
)

function findBash() {
  /* `where.exe bash` on Windows finds System32's WSL shim first: it exists,
     echoes nothing useful and always exits 1 because WSL is not installed.
     Probe the known Git Bash locations before trusting anything on PATH, and
     drop any candidate that cannot echo a sentinel. */
  const candidates = [
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
    'D:\\software\\Git\\bin\\bash.exe',
  ]
  try {
    const where = process.platform === 'win32' ? 'where.exe' : 'which'
    const located = execFileSync(where, ['bash'], { encoding: 'utf8', windowsHide: true })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    for (const hit of located) {
      if (process.platform === 'win32') {
        const lower = hit.toLowerCase()
        /* System32's bash.exe is the WSL shim, and WindowsApps' is a store
           alias; neither runs a shell here. */
        if (lower.includes('system32\\bash.exe') || lower.includes('windowsapps\\bash.exe')) continue
      }
      candidates.push(hit)
    }
  } catch {
    /* fall through to the known locations */
  }
  if (process.platform !== 'win32') {
    candidates.push('/bin/bash', '/usr/bin/bash')
  }
  for (const candidate of candidates) {
    try {
      const out = execFileSync(candidate, ['-c', 'echo dbmcp-bash-ok'], {
        encoding: 'utf8',
        timeout: 10_000,
        windowsHide: true,
      })
      if (out.includes('dbmcp-bash-ok')) return candidate
    } catch {
      /* try the next one */
    }
  }
  return null
}
const bash = findBash()
if (!bash) {
  check('publish: a bash interpreter is available to run the version-check script', false,
    'CI (ubuntu/macOS/windows) has bash on PATH; a local checkout needs Git Bash')
} else {
  const versionScratch = await mkdtemp(join(tmpdir(), 'dbmcp-version-'))
  try {
    await writeFile(join(versionScratch, 'package.json'), `${JSON.stringify({ version: '1.2.3' })}\n`)
    const runVersion = (refType, refName) => {
      try {
        const out = execFileSync(bash, ['-c', versionScript], {
          cwd: versionScratch,
          env: { ...process.env, GITHUB_REF_TYPE: refType, GITHUB_REF_NAME: refName },
          encoding: 'utf8',
          timeout: 20_000,
          windowsHide: true,
        })
        return { code: 0, out: `${out}`.trim() }
      } catch (error) {
        return {
          code: error.status,
          out: `${error.stdout || ''}${error.stderr || ''}`.trim(),
        }
      }
    }
    const match = runVersion('tag', 'v1.2.3')
    check('publish: a tag whose version matches package.json passes', match.code === 0,
      `exit ${match.code}: ${match.out}`)
    check('publish: a matching tag still prints the publishing line', /publishing 1\.2\.3/.test(match.out),
      match.out)

    const wrong = runVersion('tag', 'v9.9.9')
    check('publish: a tag whose version differs fails with exit 1', wrong.code === 1,
      `exit ${wrong.code}: ${wrong.out}`)
    check('publish: the mismatch names the tag and the package version',
      /v9\.9\.9/.test(wrong.out) && /1\.2\.3/.test(wrong.out), wrong.out)

    const branch = runVersion('branch', 'main')
    check('publish: a non-tag run passes the version check and says why', branch.code === 0 &&
      /skipping/i.test(branch.out), `exit ${branch.code}: ${branch.out}`)
  } finally {
    await rm(versionScratch, { recursive: true, force: true })
  }
}

/**
 * The panel's Test button and an agent's `test_connection` call reach the same
 * Python tool, so the only thing separating them is a flag on the request. If
 * either half of that chain loses it, the button silently starts answering from
 * the retry window — a failure the user sees but cannot explain. The Python side
 * is covered by `dev/engines.test.py`; this checks the two JavaScript hops that
 * would otherwise only fail on a machine with a stalled host.
 */
const probeStart = hostSource.indexOf('async function remoteProbe(')
const probeEnd = hostSource.indexOf('async function testDatasource(')
const probeBody =
  probeStart >= 0 && probeEnd > probeStart ? hostSource.slice(probeStart, probeEnd) : ''
const testStart = hostSource.indexOf('async function testDatasource(')
/* The body ends at the next top-level `async function`; a plain `function `
   appears earlier, inside the body's own callback arguments. */
const testEnd = hostSource.indexOf('\n  async function ', testStart + 10)
const testBody =
  testStart >= 0 ? hostSource.slice(testStart, testEnd > testStart ? testEnd : testStart + 4000) : ''
const batchStart = hostSource.indexOf('if (action === "test")')
const batchEnd = hostSource.indexOf('if (action ===', batchStart + 10)
const batchBody =
  batchStart >= 0 ? hostSource.slice(batchStart, batchEnd > batchStart ? batchEnd : batchStart + 3000) : ''
check(
  'probe: a manual press is forwarded to the child',
  /manual/.test(probeBody) && /args\.manual\s*=\s*true/.test(probeBody),
  probeBody ? 'remoteProbe forwards manual' : 'no remoteProbe body found',
)
check(
  'probe: the panel test routes say they are manual',
  /manual:\s*true/.test(testBody) && /manual:\s*true/.test(batchBody),
  `single=${/manual:\s*true/.test(testBody)} batch=${/manual:\s*true/.test(batchBody)}`,
)

/**
 * The workflows install the packed tarball and then run the installed command.
 * Those lines are the only place in the repository that names a subcommand or a
 * flag from outside `src/cli.js`, so retiring either one leaves them behind:
 * the CI job died at "The installed command runs the installed package" with a
 * bare `exit code 2`, and the same stale line sat in the release workflow, where
 * it would have failed a tag push AFTER the version was already spent.
 *
 * Both lists are read out of `src/cli.js` — the dispatcher's `case` labels and
 * the two flag sets — rather than repeated here, so these checks cannot drift
 * from the real parser. A copy of the list in this file would have the same flaw
 * as the copy in the workflow.
 */
const cliSource = await readFile(join(root, 'src', 'cli.js'), 'utf8')
const dispatch = cliSource.slice(cliSource.indexOf('async function main()'))
const commands = new Set([...dispatch.matchAll(/case\s+"([^"]+)":/g)].map((m) => m[1]))

function flagSet(name) {
  const block = new RegExp(`const ${name} = new Set\\(\\[([^\\]]*)\\]\\)`).exec(cliSource)
  return new Set([...(block ? block[1] : '').matchAll(/"([^"]+)"/g)].map((m) => m[1]))
}
const flagsWithValue = flagSet('FLAGS_WITH_VALUE')
const flagsSwitch = flagSet('FLAGS_SWITCH')
const knownFlags = new Set([...flagsWithValue, ...flagsSwitch])

check(
  'workflows: the command list came from the dispatcher, not a copy',
  commands.size >= 4 && commands.has('setup') && commands.has('client-config'),
  `found ${commands.size}: ${[...commands].join(', ')}`,
)
check(
  'workflows: the flag lists came from the parser, not a copy',
  flagsWithValue.has('runtime') && flagsSwitch.has('print') && flagsSwitch.has('help'),
  `with-value: ${[...flagsWithValue].join(', ')} | switches: ${[...flagsSwitch].join(', ')}`,
)

/* A workflow line may name a command that no longer exists ON PURPOSE: the
   retired `list` is invoked precisely so that the step can watch it fail, which
   is what proves the reader is talking to this package and not an older one. So
   the deliberate probes are named here, and the reverse is asserted too — a word
   listed as a probe that is also a real command means the probe has rotted. */
const DELIBERATE_PROBES = new Set(['list'])
for (const word of DELIBERATE_PROBES) {
  check(
    `workflows: "${word}" is still retired, so probing it still means something`,
    !commands.has(word),
    `"${word}" is a real command again — drop it from DELIBERATE_PROBES and stop asserting its failure`,
  )
}

/* A bare `dsh-db-mcp <word>` pattern is not enough: these workflows also say
   `echo "dsh-db-mcp is still on PATH after uninstalling"` and
   `npm view "dsh-db-mcp@${version}" … --prefer-online`, where the word after the
   package name is English prose or a flag for npm. So an occurrence only counts
   when it sits where a command starts — at the beginning of a shell command, or
   right after `$(`, `|`, `&&` or `;`. Quoted prose never satisfies that. */
const INVOCATION_LEAD = /(^|[|;]|&&|\$\()\s*$/
function invocations(text) {
  const found = []
  for (const line of text.split('\n')) {
    for (const match of line.matchAll(/dsh-db-mcp\s+([a-z][a-z-]*)/g)) {
      if (!INVOCATION_LEAD.test(line.slice(0, match.index))) continue
      found.push({ command: match[1], tail: line.slice(match.index) })
    }
  }
  return found
}

for (const file of ['ci.yml', 'publish.yml']) {
  const text = await readFile(join(root, '.github', 'workflows', file), 'utf8')
  const calls = invocations(text)
  const stale = calls
    .map((call) => call.command)
    .filter((word) => !commands.has(word) && !DELIBERATE_PROBES.has(word))
  check(
    `workflows: ${file} only calls subcommands that exist`,
    stale.length === 0,
    stale.length ? `no such command: ${[...new Set(stale)].join(', ')}` : '',
  )

  /* Flags are read from the invocation itself, not from the whole line: a grep
     pattern or a comment on the same line names things the CLI never sees. */
  const usedFlags = new Set(
    calls.flatMap((call) => [...call.tail.matchAll(/--([a-z][a-z-]*)/g)].map((m) => m[1])),
  )
  const unknown = [...usedFlags].filter((flag) => !knownFlags.has(flag))
  check(
    `workflows: ${file} only passes flags the parser accepts`,
    unknown.length === 0,
    unknown.length ? `unknown flag: --${unknown.join(', --')}` : '',
  )
}

/**
 * Those two steps also assert on TEXT the CLI prints —
 * `grep -qF 'unknown command: list'` and `grep -qF 'Usage: dsh-db-mcp'`. Text is
 * the part this file could not see: a reworded HELP or a reshaped unknown-command
 * line leaves the workflows grepping for a sentence the program no longer says,
 * and the only place that shows up is the end of a tag push, after the version is
 * spent. So the strings are read out of the workflows and each one has to match
 * something `src/cli.js` can actually print: the HELP body, or the unknown-command
 * template. A hole in a template (`${named}`) stands for anything, because the
 * asserted string carries the concrete word — which word it is, and that it is
 * still not a command, is already covered by DELIBERATE_PROBES above.
 */
const helpBody = (() => {
  const opened = /\nconst HELP = `/.exec(cliSource)
  if (!opened) return ''
  const start = opened.index + opened[0].length
  const end = cliSource.indexOf('`;', start)
  return end === -1 ? '' : cliSource.slice(start, end)
})()
/* Only the branch that actually runs matters: `main()` answers an unknown word
   before the parser, and `default:` further down keeps a backstop that cannot be
   reached. Reading every `unknown command` template would let a rewording of the
   reachable one pass on the strength of the unreachable one, so the templates are
   taken from the decision itself. */
const unknownTemplates = (() => {
  const at = cliSource.indexOf('COMMANDS.has(named)')
  if (at === -1) return []
  const block = cliSource.slice(at, at + 600)
  return [...block.matchAll(/stderr\(`([^`]*unknown command[^`]*)`\)/g)].map((m) => m[1])
})()

/* The hole in the unknown-command template is filled with each deliberate probe
   word — the words DELIBERATE_PROBES already proved are not commands — and then
   the workflow's assertion has to be a substring of the result. HELP is a block
   of prose printed verbatim, so it is searched as it stands. */
const printedUnknown = [...DELIBERATE_PROBES].flatMap((word) =>
  unknownTemplates.map((template) => template.replace(/\$\{[^}]*\}/g, word)),
)
function cliCanPrint(text) {
  if (helpBody.includes(text)) return true
  return printedUnknown.some((line) => line.includes(text))
}

check(
  'workflows: cli.js still prints both of those texts',
  helpBody.length > 100 && unknownTemplates.length === 1,
  `help body ${helpBody.length} chars, unknown-command templates in the decision: ${unknownTemplates.length}`,
)

const assertedText = new Set()
for (const file of ['ci.yml', 'publish.yml']) {
  const text = await readFile(join(root, '.github', 'workflows', file), 'utf8')
  for (const match of text.matchAll(/grep -qF '([^']+)'/g)) assertedText.add(match[1])
}
check(
  'workflows: the steps assert at least two different strings',
  assertedText.size >= 2,
  `found ${assertedText.size}: ${[...assertedText].join(' | ')}`,
)
const unprintable = [...assertedText].filter((text) => !cliCanPrint(text))
check(
  'workflows: every asserted string is one cli.js can print',
  unprintable.length === 0,
  unprintable.length ? `cli.js never prints: ${unprintable.map((t) => `'${t}'`).join(', ')}` : '',
)

/* ---- ports a test server may listen on ---- */

/* `dev/port.mjs` exists because `fetch` refuses a fixed list of ports before it
   opens a socket, and `server.listen(0)` on Windows hands out numbers from that
   list. The module's list is measured, not quoted — Node accepts `991`–`993`,
   which the spec text lists — so a constant there is only as good as the
   evidence behind it.
 *
 *  This is the reference: the WHATWG "bad port" list as published, which is the
 *  widest thing any of these lists ever claims. Candidates are probed from it and
 *  from the module, so the guard fails in both directions — a port the OS hands
 *  out and fetch refuses but the module omits, and a port the module refuses that
 *  fetch would happily reach. Both are silent in a suite until someone's `npm
 *  test` dies on `bad port` with nothing pointing here.
 *
 *  The probe binds nothing: the refusal happens before a socket is opened, so an
 *  allowed port answers `ECONNREFUSED` and a refused one answers `bad port`. That
 *  is what makes the list a property of Node rather than of the machine — the
 *  first version bound each port and treated "this OS cannot bind it" as "not a
 *  candidate", which quietly dropped `135`, `4045` and `4190`; CI on Linux, where
 *  those bind fine and are refused fine, is what surfaced it.
 *
 *  Scanning the whole dynamic range instead would be exact and take twenty
 *  seconds; the candidate set costs a second and covers every number any of the
 *  two lists names. That is the trade this guard makes deliberately.
 */
/* `0` is in the spec text but is a sentinel ("any port"), not a port, so it is
   left out. */
const SPEC_PORTS = [
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79,
  87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137,
  139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540,
  548, 554, 556, 563, 587, 601, 636, 989, 990, 991, 992, 993, 995, 1719, 1720,
  1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668,
  6669, 6679, 6697, 10080,
]

const portFacts = await (async () => {
  /* No listener, on purpose. The refusal this guard is about happens *before*
     `fetch` opens a socket, so it needs nothing to be listening: a refused port
     answers `bad port` whether or not something is there, and an allowed one
     answers `ECONNREFUSED`. Binding first would only add a second way to be
     wrong — on Windows `135`, `4045` and `4190` cannot be bound at all, which the
     first version of this guard read as "not a candidate" and skipped. */
  const probe = async (port) => {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`, {
        headers: { connection: 'close' },
        signal: AbortSignal.timeout(2500),
      })
      await response.text()
      return response.status === 200 ? 'reached' : `answered ${response.status}`
    } catch (error) {
      const cause = String((error && error.cause && error.cause.message) || (error && error.message) || '')
      if (/bad port/i.test(cause)) return 'refused'
      /* Nothing listens on these, so this is the expected answer for an allowed
         port; it proves the port got past the refusal list. */
      if (/ECONNREFUSED|EHOSTUNREACH|EADDRNOTAVAIL/i.test(cause)) return 'reached'
      return `failed: ${cause.slice(0, 60)}`
    }
  }

  const candidates = [...new Set([...SPEC_PORTS, ...REFUSED_PORTS])].sort((a, b) => a - b)
  const missing = []
  const bogus = []
  const odd = []
  let probed = 0
  for (const port of candidates) {
    const outcome = await probe(port)
    probed += 1
    const refused = refusedByFetch(port)
    if (outcome === 'refused' && !refused) missing.push(port)
    else if (outcome !== 'refused' && refused) bogus.push(`${port} (${outcome})`)
    else if (outcome !== 'refused' && outcome !== 'reached') odd.push(`${port} (${outcome})`)
  }
  return { missing, bogus, odd, probed }
})()

check(
  'ports: the refused list has no duplicates and every entry is a port number',
  new Set(REFUSED_PORTS).size === REFUSED_PORTS.length &&
    REFUSED_PORTS.every((port) => Number.isInteger(port) && port > 0 && port < 65536),
  `${REFUSED_PORTS.length} entries, ${new Set(REFUSED_PORTS).size} distinct`,
)
check(
  'ports: the probe covered every candidate, on the terms Node enforces rather than this OS',
  portFacts.probed === new Set([...SPEC_PORTS, ...REFUSED_PORTS]).size,
  `probed ${portFacts.probed}`,
)
check(
  'ports: every port fetch refuses that the OS hands out is on the list',
  portFacts.missing.length === 0,
  portFacts.missing.length ? `fetch refused but not listed: ${portFacts.missing.join(', ')}` : '',
)
check(
  'ports: every port on the list is one fetch would really refuse',
  portFacts.bogus.length === 0,
  portFacts.bogus.length ? `listed but usable: ${portFacts.bogus.join(', ')}` : '',
)
check(
  'ports: no candidate answers in a way the probe cannot classify',
  portFacts.odd.length === 0,
  portFacts.odd.length ? portFacts.odd.join(', ') : '',
)

/* A list cannot fail for a port nobody routed through it. That is the shape of
   the bug this repairs: `dev/shims.test.mjs` bound an ephemeral port and fetched
   it, and nothing said the two had to agree. So the suites are scanned. The rule
   is the strict one — outside `dev/port.mjs` itself, no suite asks the OS for an
   ephemeral port with a bare listen — because a weaker rule ("mentions
   listenForFetch") passes while the call is still unmade; the import line alone
   satisfies it. */
const binders = []
/* The probe reads the source with comments blanked, so a suite explaining this
   rule in prose does not fail it. The pattern is assembled from escaped pieces
   for the same reason: written literally, it would match its own line here. */
const BARELY = new RegExp('\\.listen\\(0\\b')
const unwired = (text) => BARELY.test(text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''))
for (const name of await readdir(join(root, 'dev'))) {
  if (!name.endsWith('.mjs') || name === 'port.mjs') continue
  const text = await readFile(join(root, 'dev', name), 'utf8')
  if (unwired(text)) binders.push(name)
}
/* Two suites bind a port and never hand it to `fetch`, which is the only client
   that refuses ports. `manual-probe` binds a silent listener and talks to a
   Python child on the port it printed (15000+); `ui-server` fetches through a
   stubbed `window.fetch` inside a VM, so its socket is never the one fetched.
   Both are reasons, not permissions: the second check below fails if one of them
   stops binding, so an exemption cannot outlive what it excused. */
const exemptFromPortGuard = {
  'manual-probe.test.mjs': 'fetches the port the Python child printed (15000+), not one it bound',
  'ui-server.test.mjs': 'fetches through a stubbed window.fetch in a VM; no socket reaches that port',
}
const unguarded = binders.filter((name) => !exemptFromPortGuard[name])
const staleExemptions = Object.keys(exemptFromPortGuard).filter((name) => !binders.includes(name))
check(
  'ports: no suite binds an ephemeral port outside dev/port.mjs',
  unguarded.length === 0,
  unguarded.length ? `binding an ephemeral port directly: ${unguarded.join(', ')}` : '',
)
check(
  'ports: no suite is exempted from that rule without still binding a port',
  staleExemptions.length === 0,
  staleExemptions.length ? `stale exemptions: ${staleExemptions.join(', ')}` : '',
)

console.log(`\n${pass}/${pass + fail} checks passed`)
if (fail > 0) process.exitCode = 1
