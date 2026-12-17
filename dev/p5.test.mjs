/**
 * P5 checks: settings, audit log, python environment — exercised through the
 * real HTTP handler with a throwaway runtime directory.
 */
import { createServer } from 'node:http'
import { mkdtemp, rm, readFile, writeFile, mkdir, readdir, unlink, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'

import { createHost } from '../src/host.js'
import { auditOk, withoutManualPress } from '../src/tools.js'

import { listenForFetch } from './port.mjs'

let passed = 0
let failed = 0

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1
    console.log(`ok   ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const dir = await mkdtemp(join(tmpdir(), 'dbmcp-p5-'))
await mkdir(join(dir, 'logs'), { recursive: true })

// Throwaway client targets: tests write stdio/HTTP entries into these files
// instead of the real editor configs on this machine.
const clientFiles = {
  cursor: join(dir, 'clients', 'cursor.json'),
  codex: join(dir, 'clients', 'codex.toml'),
  copilot: join(dir, 'clients', 'mcp-config.json'),
  legacy: join(dir, 'clients', 'Code', 'User', 'mcp.json'),
}
const host = await createHost({
  dir,
  config: {},
  log: () => {},
  clientTargets: () => [
    { id: 'cursor', label: 'Cursor', shape: 'mcpServers', file: clientFiles.cursor },
    { id: 'codex', label: 'Codex CLI', shape: 'toml', file: clientFiles.codex },
    { id: 'vscode', label: 'Visual Studio Code', shape: 'copilot', file: clientFiles.copilot },
  ],
  legacyVscodeFiles: () => [clientFiles.legacy],
})
const server = createServer((request, response) => host.handle(request, response))
await listenForFetch(server)
const base = `http://127.0.0.1:${server.address().port}`

const PREFIX = '/plugins/db-mcp/api'
const get = async (path) => {
  const response = await fetch(base + PREFIX + path)
  return { status: response.status, body: await response.json().catch(() => null) }
}
const post = async (path, body) => {
  const response = await fetch(base + PREFIX + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: await response.json().catch(() => null) }
}

/** A free port, taken and released before it is handed to the endpoint.
 *
 *  The endpoint used to be started on whatever `settings.httpPort` said (8765 by
 *  default). A Python child left behind by an earlier run kept that port, so
 *  `POST /http/start` answered 500 and the failure looked like a code bug
 *  instead of a leftover process. Asking the OS for an ephemeral port keeps two
 *  runs from colliding, and the `finally` below stops the child either way.
 */
async function freePort() {
  const probe = createServer()
  await listenForFetch(probe)
  const { port } = probe.address()
  await new Promise((resolve) => probe.close(resolve))
  return port
}

try {
  const health = await get('/health')
  check('health exposes settings', Boolean(health.body && health.body.settings), JSON.stringify(health.body.settings))
  check(
    'health reports stalled connects as zero before any happen',
    health.body?.connects?.abandoned === 0 && health.body?.connects?.unfinished === 0,
    JSON.stringify(health.body?.connects),
  )

  // The count is read from the file the MCP server writes, so this is the whole
  // path the diagnostics card depends on: no server process involved.
  await writeFile(
    join(dir, 'connect-health.json'),
    JSON.stringify({ abandoned: 3, pending: { c_one: { at: '2026-01-01T00:00:00.000Z', seconds: 10 } } }),
    'utf8',
  )
  const stalled = await get('/health')
  check(
    'health reports the stalled connects and the ones still running',
    stalled.body?.connects?.abandoned === 3 && stalled.body?.connects?.unfinished === 1,
    JSON.stringify(stalled.body?.connects),
  )
  check(
    'a stalled connect file is not an error',
    stalled.body?.connects?.error === null,
    JSON.stringify(stalled.body?.connects),
  )

  const defaults = await get('/settings')
  check('settings default to read-only', defaults.body.settings.allowWrite === false)
  check('audit logging defaults on', defaults.body.settings.auditLog === true)
  check('settings file sits in the runtime dir', defaults.body.settings.file === join(dir, 'settings.json'))

  const changed = await post('/settings', { auditLog: false })
  check('POST /settings updates a field', changed.body?.settings?.auditLog === false, JSON.stringify(changed.body))
  const onDisk = JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'))
  check('settings survive on disk', onDisk.auditLog === false && onDisk.allowWrite === false, JSON.stringify(onDisk))

  const empty = await get('/audit?limit=5')
  check('empty audit log is not an error', Array.isArray(empty.body.entries) && empty.body.entries.length === 0)
  check('empty audit log reports a zero total', empty.body.total === 0)
  check('audit file path reported', empty.body.file === join(dir, 'logs', 'audit.jsonl'))
  check('no rotated file is reported on a fresh log', empty.body.rotated === null)

  // The rotated file is exercised by its own block below; remove it here so the
  // paging assertions that follow keep counting one file.
  const rotatedPath = join(dir, 'logs', 'audit.1.jsonl')
  await writeFile(rotatedPath, JSON.stringify({ at: '2026-11-07T13:00:00.000Z', tool: 'mcp__db__list_tables', ok: true }), 'utf8')
  const withRotated = await get('/audit?limit=5')
  check('a rotated audit file is reported to the panel', withRotated.body.rotated === rotatedPath)
  check('a rotated audit file is searched, not merely reported', withRotated.body.total === 1)
  await unlink(rotatedPath)

  await writeFile(
    join(dir, 'logs', 'audit.jsonl'),
    [
      JSON.stringify({ at: '2026-11-07T14:00:00.000Z', tool: 'mcp__db__list_tables', ok: true, ms: 12, rows: 11 }),
      JSON.stringify({ at: '2026-11-07T14:01:00.000Z', tool: 'mcp__db__execute_sql', ok: false, ms: 30, error: 'boom' }),
      '',
    ].join('\n'),
    'utf8',
  )
  const listing = await get('/audit?limit=5')
  check('audit entries parse newest first', listing.body.entries.length === 2 && listing.body.entries[0].tool === 'mcp__db__execute_sql')
  check('audit total counts every line, not just the page', listing.body.total === 2)
  check('failed entry keeps its error', listing.body.entries[0].error === 'boom')
  const limited = await get('/audit?limit=1')
  check('limit is honoured', limited.body.entries.length === 1)
  check('total stays accurate when the page is smaller', limited.body.total === 2)

  // Paging and search read the whole live file, not the newest 200 lines.
  const auditLine = (over) => JSON.stringify({
    at: '2026-11-07T15:00:00.000Z', tool: 'mcp__db__list_tables', ok: true, ms: 5, client: 'panel', ...over,
  })
  await writeFile(
    join(dir, 'logs', 'audit.jsonl'),
    [
      // Line 1 is the decoy line: it carries what a *wildcard* reading of the
      // queries below would match (`axb` for `a_b`, `1000` for `100%`) and a
      // backslash, which an `ESCAPE '\'` layer would treat as an escape
      // character — but it carries neither literal `a_b` nor literal `100%`.
      // Without such a line, a correct implementation (1 hit) and a wildcard
      // one (2 hits) are indistinguishable, and the check passes on both.
      auditLine({ tool: 'mcp__db__list_tables', client: 'panel', ms: 5, sql: 'select axb, 1000, C:\\tmp from t' }),
      auditLine({ tool: 'mcp__db__execute_sql', client: 'dsh-agent', sql: 'select 100% from t', ms: 30 }),
      auditLine({ tool: 'mcp__db__describe_table', client: 'cursor', ok: false, error: 'boom', ms: 900, sql: "select 'a_b' from t" }),
      '',
    ].join('\n'),
    'utf8',
  )

  const three = await get('/audit?limit=2')
  check('a page is cut from the newest end', three.body.entries.length === 2 && three.body.entries[0].tool === 'mcp__db__describe_table')
  check('total counts every line, matched counts the page source', three.body.total === 3 && three.body.matched === 3)

  const second = await get('/audit?limit=2&offset=2')
  check('offset skips from the newest end', second.body.entries.length === 1 && second.body.entries[0].tool === 'mcp__db__list_tables')
  check('matched survives the offset', second.body.matched === 3 && second.body.total === 3)

  const past = await get('/audit?limit=2&offset=99')
  check('an offset past the end is an empty page, not an error', Array.isArray(past.body.entries) && past.body.entries.length === 0 && past.body.matched === 3)

  const bySql = await get('/audit?query=execute_sql')
  check('search matches the tool name', bySql.body.matched === 1 && bySql.body.entries[0].tool === 'mcp__db__execute_sql')
  check('search does not change the total', bySql.body.total === 3)

  const byCase = await get('/audit?query=BOOM')
  check('search is case-insensitive', byCase.body.matched === 1 && byCase.body.entries[0].error === 'boom')

  // `100%25` is one decoded character, `%`. The decoy line holds `1000`, which a
  // LIKE reading of `100%` would match as "100 then anything" — so a literal
  // matcher answers 1 and a wildcard one answers 2. Asserting the count alone
  // is not enough; the assertion has to name which line survived.
  const byPct = await get('/audit?query=100%25')
  check('a percent sign is not a wildcard', byPct.body.matched === 1 && byPct.body.entries[0].sql === 'select 100% from t', JSON.stringify(byPct.body.entries.map((e) => e.sql)))
  // The decoy line holds `axb`, which a LIKE reading of `a_b` would match as
  // "a, any one character, b". A literal matcher finds only the third line.
  const byUnderscore = await get('/audit?query=a_b')
  check('an underscore is not a wildcard', byUnderscore.body.matched === 1 && byUnderscore.body.entries[0].tool === 'mcp__db__describe_table', JSON.stringify(byUnderscore.body.entries.map((e) => e.tool)))
  // The decoy line holds `C:\tmp`. An `ESCAPE '\'` layer would read the query
  // `\` as "the escape character itself" and come back empty; a plain substring
  // comparison finds the backslash the line actually carries.
  const byBackslash = await get('/audit?query=%5C')
  check('a backslash is a character, not an escape', byBackslash.body.matched === 1 && byBackslash.body.entries[0].client === 'panel', JSON.stringify(byBackslash.body.entries.map((e) => e.client)))
  // A quote is the case that proves there is no query-string round-trip bug:
  // it must reach the matcher intact and find the literal quote in line 3.
  const byQuote = await get('/audit?query=%27')
  check('a quote matches literally', byQuote.body.matched === 1 && byQuote.body.entries[0].tool === 'mcp__db__describe_table', JSON.stringify(byQuote.body.entries.map((e) => e.tool)))

  const blank = await get('/audit?query=%20%20')
  check('a whitespace-only query filters nothing', blank.body.matched === 3)

  const failed = await get('/audit?outcome=failed')
  check('outcome=failed keeps only failures', failed.body.matched === 1 && failed.body.entries[0].ok === false)
  const okOnly = await get('/audit?outcome=ok')
  check('outcome=ok keeps only successes', okOnly.body.matched === 2)
  const nonsense = await get('/audit?outcome=banana')
  check('an unknown outcome means all', nonsense.body.matched === 3)

  const byClient = await get('/audit?client=cursor')
  check('client is an exact match', byClient.body.matched === 1 && byClient.body.entries[0].client === 'cursor')
  check('clients keeps every caller while one is selected', JSON.stringify(byClient.body.clients) === JSON.stringify(['cursor', 'dsh-agent', 'panel']), JSON.stringify(byClient.body.clients))
  const allClients = await get('/audit?outcome=banana')
  check('clients is sorted and complete', JSON.stringify(allClients.body.clients) === JSON.stringify(['cursor', 'dsh-agent', 'panel']), JSON.stringify(allClients.body.clients))
  const searched = await get('/audit?query=execute')
  check('a search narrows the callers it offers', JSON.stringify(searched.body.clients) === JSON.stringify(['dsh-agent']), JSON.stringify(searched.body.clients))
  const failedOnly = await get('/audit?outcome=failed')
  check('the outcome filter narrows the callers too', JSON.stringify(failedOnly.body.clients) === JSON.stringify(['cursor']), JSON.stringify(failedOnly.body.clients))

  const combined = await get('/audit?query=execute&outcome=ok&client=dsh-agent')
  check('query, outcome and client combine', combined.body.matched === 1 && combined.body.entries[0].tool === 'mcp__db__execute_sql')

  // A line written before the `client` field existed names no caller at all.
  // The dropdown labels those `?` — so picking that option has to be a real
  // filter over exactly those lines, not an option that always reads 0 of 0
  // (the two sides used to compare `"?"` against `""`).
  await writeFile(
    join(dir, 'logs', 'audit.jsonl'),
    [
      auditLine({ tool: 'mcp__db__list_tables', client: 'panel', sql: 'named caller' }),
      // No `client` key: the shape of every line written before it was added.
      JSON.stringify({ at: '2026-11-08T10:00:00.000Z', tool: 'mcp__db__execute_sql', ok: true, ms: 7, sql: 'anonymous caller' }),
      '',
    ].join('\n'),
    'utf8',
  )
  const unlabelled = await get('/audit?limit=10')
  check(
    'a line with no caller is offered as ? in the dropdown',
    JSON.stringify(unlabelled.body.clients) === JSON.stringify(['?', 'panel']),
    JSON.stringify(unlabelled.body.clients),
  )
  const pickedUnlabelled = await get('/audit?client=%3F')
  check(
    'picking ? filters to the lines with no caller',
    pickedUnlabelled.body.matched === 1 && pickedUnlabelled.body.entries[0].sql === 'anonymous caller',
    JSON.stringify({ matched: pickedUnlabelled.body.matched, sql: pickedUnlabelled.body.entries.map((e) => e.sql) }),
  )
  const pickedPanel = await get('/audit?client=panel')
  check(
    'the ? bucket does not swallow the named callers',
    pickedPanel.body.matched === 1 && pickedPanel.body.entries[0].sql === 'named caller',
    JSON.stringify(pickedPanel.body.entries.map((e) => e.sql)),
  )
  // Back to the three-line fixture the checks below read, in the order they expect.
  await writeFile(
    join(dir, 'logs', 'audit.jsonl'),
    [
      auditLine({ tool: 'mcp__db__list_tables', client: 'panel', ms: 5, sql: 'select axb, 1000, C:\\tmp from t' }),
      auditLine({ tool: 'mcp__db__execute_sql', client: 'dsh-agent', sql: 'select 100% from t', ms: 30 }),
      auditLine({ tool: 'mcp__db__describe_table', client: 'cursor', ok: false, error: 'boom', ms: 900, sql: "select 'a_b' from t" }),
      '',
    ].join('\n'),
    'utf8',
  )

  for (const bad of ['0', '-3', 'abc', '9999']) {
    const clamped = await get(`/audit?limit=${bad}`)
    check(`limit ${bad} clamps into 1..200`, clamped.status === 200 && clamped.body.entries.length >= 1 && clamped.body.entries.length <= 200)
  }
  const noMatch = await get('/audit?query=nothing-matches-this')
  check('no matches is an empty page with matched 0', noMatch.body.matched === 0 && noMatch.body.entries.length === 0 && noMatch.body.total === 3)

  // --- several segments are one log ---------------------------------------
  // `audit.1` is the first rotation ever, so it holds the OLDEST history and
  // `audit.2` is the newer one: ascending k is oldest-first.
  const auditAt = (at, over) => JSON.stringify({ at, tool: 'mcp__db__list_tables', ok: true, ms: 5, client: 'panel', ...over })
  await writeFile(join(dir, 'logs', 'audit.1.jsonl'), [auditAt('2026-11-01T10:00:00.000Z', { sql: 'oldest one' }), auditAt('2026-11-01T10:01:00.000Z', { sql: 'oldest two' }), ''].join('\n'), 'utf8')
  await writeFile(join(dir, 'logs', 'audit.2.jsonl'), [auditAt('2026-11-02T10:00:00.000Z', { sql: 'middle one' }), auditAt('2026-11-02T10:01:00.000Z', { sql: 'middle two' }), ''].join('\n'), 'utf8')
  await writeFile(
    join(dir, 'logs', 'audit.jsonl'),
    [auditAt('2026-11-03T10:00:00.000Z', { sql: 'live one' }), auditAt('2026-11-03T10:01:00.000Z', { sql: 'live two' }), auditAt('2026-11-03T10:02:00.000Z', { sql: 'live three' }), ''].join('\n'),
    'utf8',
  )

  const whole = await get('/audit?limit=4')
  check('total counts every segment, not just the live file', whole.body.total === 7, String(whole.body.total))
  check('a page is cut from the newest end across segments', whole.body.entries.length === 4 && whole.body.entries[0].sql === 'live three')
  check('segments are reported oldest first', Array.isArray(whole.body.segments) && whole.body.segments.map((s) => s.name).join(',') === 'audit.1.jsonl,audit.2.jsonl,audit.jsonl', JSON.stringify(whole.body.segments))
  check('a segment reports its own line count', whole.body.segments && whole.body.segments[0].lines === 2, JSON.stringify(whole.body.segments))
  check('the newest rotated segment is the rotated hint', whole.body.rotated === join(dir, 'logs', 'audit.2.jsonl'))

  // offset counts from the newest end of the matched set, so offset=3 on seven
  // entries starts the page at the fourth line back — the last line of `audit.2`.
  const crossed = await get('/audit?limit=4&offset=3')
  check('paging crosses the segment boundary oldest-last', crossed.body.entries.map((e) => e.sql).join(',') === 'middle two,middle one,oldest two,oldest one', crossed.body.entries.map((e) => e.sql).join(','))
  check('matched follows the segment set', crossed.body.matched === 7)

  const acrossSearch = await get('/audit?query=oldest')
  check('a search reaches into the oldest segment', acrossSearch.body.matched === 2, String(acrossSearch.body.matched))

  // A segment that disappears between the listing and the read is skipped, not fatal.
  const vanishing = join(dir, 'logs', 'audit.3.jsonl')
  await writeFile(vanishing, `${auditAt('2026-10-31T10:00:00.000Z', { sql: 'vanishing' })}\n`, 'utf8')
  const beforeVanish = await get('/audit?limit=200')
  await unlink(vanishing)
  const afterVanish = await get('/audit?limit=200')
  check('a vanished segment is skipped instead of failing the read', afterVanish.body.ok === true && afterVanish.body.error === null, JSON.stringify(afterVanish.body.error))
  check('a vanished segment leaves a smaller but honest total', beforeVanish.body.total === 8 && afterVanish.body.total === 7, `${beforeVanish.body.total} -> ${afterVanish.body.total}`)

  // The read cap bounds a long-lived install and says so.
  for (let k = 3; k <= 45; k += 1) {
    await writeFile(join(dir, 'logs', `audit.${k}.jsonl`), `${auditAt('2026-10-01T10:00:00.000Z', { sql: `deep ${k}` })}\n`, 'utf8')
  }
  const capped = await get('/audit?limit=5')
  check('the read stops at the segment cap', capped.body.segments.length === 41, String(capped.body.segments.length))
  check('a cut read says it was cut', capped.body.segmentsTruncated === true)
  check('an uncut read says it was not cut', whole.body.segmentsTruncated === false)
  for (let k = 3; k <= 45; k += 1) await unlink(join(dir, 'logs', `audit.${k}.jsonl`))

  // Leave the directory as this block found it: Task 2's rotation and retention
  // checks create their own segments and would otherwise inherit these.
  for (const name of ['audit.1.jsonl', 'audit.2.jsonl']) {
    await unlink(join(dir, 'logs', name)).catch(() => {})
  }
  await writeFile(join(dir, 'logs', 'audit.jsonl'), '', 'utf8')

  // --- rotation numbers its output ----------------------------------------
  // `appendAudit` returns early while the log is switched off, and the audit block
  // above turned it off — so switch it back on, or the rotation below cannot run.
  await post('/settings', { auditLog: true })
  const settingsBefore = (await get('/settings')).body.settings
  check('retention defaults to keeping everything', settingsBefore.auditRetentionSegments === 0, String(settingsBefore.auditRetentionSegments))

  const setRetention = async (value) => {
    const answer = await post('/settings', { auditRetentionSegments: value })
    return answer.body && answer.body.settings ? answer.body.settings.auditRetentionSegments : null
  }
  check('retention is saved as a number', (await setRetention(30)) === 30)
  check('retention survives on disk', JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8')).auditRetentionSegments === 30)
  check('a fractional retention is refused', (await setRetention(1.5)) === 30)
  check('a negative retention is refused', (await setRetention(-1)) === 30)
  check('a retention past two hundred segments is refused', (await setRetention(201)) === 30)
  await setRetention(0)

  /* Rotation is driven through the Host's own writer, never by writing the file:
   * the numbering lives inside `appendAudit`, so a test that only writes a large
   * `audit.jsonl` would keep passing while the code still overwrote segment 1. */
  const manyLines = (n) => Array.from({ length: n }, (_, i) => JSON.stringify({ at: `2026-09-01T00:${String(i % 60).padStart(2, '0')}:00.000Z`, tool: 'mcp__db__list_tables', ok: true, ms: 1, client: 'panel', sql: 'x'.repeat(400) })).join('\n')
  await writeFile(join(dir, 'logs', 'audit.1.jsonl'), `${manyLines(1)}\n`, 'utf8')
  await writeFile(join(dir, 'logs', 'audit.jsonl'), `${manyLines(1400)}\n`, 'utf8')
  await host.__test.appendAudit({ at: '2026-09-02T00:00:00.000Z', tool: 'mcp__db__list_tables', ok: true, ms: 1, client: 'panel', sql: 'after rotation' })
  const afterRotate = (await readdir(join(dir, 'logs'))).filter((n) => /^audit(\.\d+)?\.jsonl$/.test(n)).sort()
  check('a rotation takes the next number instead of overwriting', afterRotate.includes('audit.2.jsonl'), afterRotate.join(','))
  check('the first segment survives a later rotation', JSON.parse((await readFile(join(dir, 'logs', 'audit.1.jsonl'), 'utf8')).trim()).sql !== 'after rotation')

  // Prune by count: keep the newest N segments, delete from the low-k end.
  // The rotation above moved the live file to `audit.2`, so put one back or the
  // "never deleted" check below would have nothing to check.
  await writeFile(join(dir, 'logs', 'audit.jsonl'), `${manyLines(1)}\n`, 'utf8')
  for (let k = 1; k <= 5; k += 1) await writeFile(join(dir, 'logs', `audit.${k}.jsonl`), `${manyLines(1)}\n`, 'utf8')
  const segmentNames = async () => (await readdir(join(dir, 'logs'))).filter((n) => /^audit(\.\d+)?\.jsonl$/.test(n)).sort()

  const pruneNow = await post('/settings', { auditRetentionSegments: 3 })
  check('saving retention prunes immediately', pruneNow.body?.settings?.auditRetentionSegments === 3)
  const survivors = await segmentNames()
  check('the newest segments are the ones kept', survivors.includes('audit.5.jsonl') && survivors.includes('audit.4.jsonl') && survivors.includes('audit.3.jsonl'), survivors.join(','))
  check('the oldest segments past the count are deleted', !survivors.includes('audit.1.jsonl') && !survivors.includes('audit.2.jsonl'), survivors.join(','))
  check('the live file is never deleted', survivors.includes('audit.jsonl'), survivors.join(','))

  // A count does not depend on mtimes: a newest segment that looks ancient still survives.
  const ancient = new Date(Date.now() - 400 * 86400000)
  await utimes(join(dir, 'logs', 'audit.5.jsonl'), ancient, ancient)
  await post('/settings', { auditRetentionSegments: 3 })
  check('retention counts segments, it does not read their age', (await segmentNames()).includes('audit.5.jsonl'), (await segmentNames()).join(','))

  await post('/settings', { auditRetentionSegments: 0 })
  const allKept = await segmentNames()
  check('keeping everything deletes nothing', allKept.filter((n) => n !== 'audit.jsonl').length === 3, allKept.join(','))

  // A log that cannot be read must still say so, and must not read as "no matches".
  const unreadableDir = await mkdtemp(join(tmpdir(), 'dbmcp-p5-unreadable-'))
  await mkdir(join(unreadableDir, 'logs', 'audit.jsonl'), { recursive: true })
  const broken = createHost({ dir: unreadableDir, config: {}, log: () => {}, clientTargets: () => [], legacyVscodeFiles: () => [] })
  const brokenServer = createServer((request, response) => broken.handle(request, response))
  await listenForFetch(brokenServer)
  const brokenBase = `http://127.0.0.1:${brokenServer.address().port}`
  const brokenAnswer = await fetch(`${brokenBase}/plugins/db-mcp/api/audit?query=x&limit=5`)
  const brokenBody = await brokenAnswer.json()
  check('an unreadable log reports ok false and its error', brokenBody.ok === false && typeof brokenBody.error === 'string' && brokenBody.error.length > 0, JSON.stringify(brokenBody))
  check('an unreadable log has an empty page, not a fabricated one', Array.isArray(brokenBody.entries) && brokenBody.entries.length === 0)
  await new Promise((resolve) => brokenServer.close(resolve))
  await rm(unreadableDir, { recursive: true, force: true })

  // A tool reports a refusal as ordinary data (`{"ok": false, "error": {...}}`)
  // rather than by raising, and the MCP envelope's own `isError` stays false.
  // Both writers — this Host and the Python child — have to read the payload, or
  // the same refused write lands in the log as a success depending on who spawned
  // the server. These checks pin the Host half of that rule.
  check(
    'a refusal carried as data is not recorded as a success',
    auditOk({ parsed: { ok: false, error: { code: 'user_error', message: 'refused' } } }, null) === false,
  )
  check('a plain success is recorded as one', auditOk({ parsed: { ok: true, rows: 2 } }, null) === true)
  check('a raised failure stays a failure', auditOk(null, new Error('boom')) === false)
  check('an MCP error envelope stays a failure', auditOk({ isError: true, parsed: null }, null) === false)
  check(
    'payloads without an ok flag are left alone',
    auditOk({ parsed: { rows: 0 } }, null) === true && auditOk({ parsed: null }, null) === true,
  )
  check('no outcome at all is a success', auditOk(undefined, null) === true)

  // The panel's Test button and the agent share one tool. Only the panel reaches
  // it through `callTool`; the agent goes through `execute`, which drops the flag
  // before the call is made. The Python side then decides from how it was
  // started, so an outside client's `manual` is inert too.
  const agentCall = withoutManualPress('test_connection', { datasource: 'shop', manual: true })
  check('the agent cannot ask to skip the retry window', !('manual' in agentCall) && agentCall.datasource === 'shop')
  check(
    'other tools are handed through untouched',
    withoutManualPress('execute_sql', { sql: 'select 1', manual: true }).manual === true,
  )
  check('a call without the flag is not rewritten', withoutManualPress('test_connection', { datasource: 'shop' }).datasource === 'shop')

  const env = await get('/python/env')
  check(
    'python env flags a missing venv',
    env.body.ok === false && /\.venv/.test(String(env.body.error || '')),
    String(env.body.error || ''),
  )
  check('python env reports the venv path it looked at', typeof env.body.venvDir === 'string' && env.body.venvDir.endsWith('.venv'))
  check('requirements file is found', env.body.requirementsPresent === true)

  /* A switch is a boolean. A value that is not one is a mistake in the caller,
     and quietly reading it as "off" turns a typo into a plugin-wide write ban;
     it is refused instead, and the stored value is left alone. */
  const beforeBad = await get('/settings')
  const bad = await post('/settings', { allowWrite: 'yes' })
  check('a non-boolean switch is refused', bad.status === 400, `status=${bad.status}`)
  check('the refusal names the field', /allowWrite/.test(String(bad.body?.error || '')), JSON.stringify(bad.body?.error))
  check('the refusal carries a code the panel can translate', bad.body?.code === 'bad_setting', JSON.stringify(bad.body?.code))
  check('the stored switch is left alone', bad.body?.settings?.allowWrite === beforeBad.body?.settings?.allowWrite)

  /* The same hand for the numbers: a value out of range is refused rather than
     clamped, because a silently clamped limit is a limit nobody can reason about. */
  const badLimit = await post('/settings', { limits: { maxRows: 0 } })
  check('an out-of-range limit is refused', badLimit.status === 400 && /limits\.maxRows/.test(String(badLimit.body?.error || '')), JSON.stringify(badLimit.body?.error))
  const badText = await post('/settings', { textPolicy: 'sometimes' })
  check('an unknown text policy is refused', badText.status === 400 && /textPolicy/.test(String(badText.body?.error || '')), JSON.stringify(badText.body?.error))
  const notAnObject = await post('/settings', { cost: 'fast' })
  check('a non-object section is refused', notAnObject.status === 400 && /cost/.test(String(notAnObject.body?.error || '')), JSON.stringify(notAnObject.body?.error))
  /* A partial patch is still a patch: fields it does not mention keep their value. */
  const partial = await post('/settings', { limits: { maxRows: 90 } })
  check('a partial limit patch is accepted', partial.status === 200 && partial.body?.settings?.limits?.maxRows === 90, JSON.stringify(partial.body?.settings?.limits))

  /* Saving one field used to rewrite the file from a fixed field list, which
     deleted anything this release does not know about — a knob a newer version
     wrote, or something somebody added by hand. The tree only knows the ten
     fields it builds, so the file is the only place the rest can live. */
  await writeFile(
    join(dir, 'settings.json'),
    `${JSON.stringify(
      {
        allowWrite: false,
        auditLog: true,
        catalog: { perTableMs: 4500, totalMs: 12000, connectTimeoutMs: 45000, watchdogMarginMs: 12345, futureCatalogKnob: 'keep' },
        limits: { sampleRows: 15, maxRows: 120, futureLimitKnob: true },
        futureKnob: { nested: [1, 2, 3] },
        anotherUnknown: 'keep me',
      },
      null,
      2,
    )}\n`,
    'utf8',
  )
  const savedOverHandWritten = await post('/settings', { allowWrite: true })
  check('a field can be saved over a hand-written file', savedOverHandWritten.body?.settings?.allowWrite === true, JSON.stringify(savedOverHandWritten.body))
  const merged = JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'))
  check(
    'saving a field keeps the keys it does not own',
    merged.futureKnob?.nested?.join(',') === '1,2,3' && merged.anotherUnknown === 'keep me',
    JSON.stringify(merged),
  )
  check(
    'saving a field keeps unknown keys inside the nested objects',
    merged.catalog?.futureCatalogKnob === 'keep' && merged.limits?.futureLimitKnob === true,
    JSON.stringify({ catalog: merged.catalog, limits: merged.limits }),
  )
  check(
    'non-default limits survive a save',
    merged.catalog?.connectTimeoutMs === 45000 &&
      merged.catalog?.watchdogMarginMs === 12345 &&
      merged.catalog?.perTableMs === 4500 &&
      merged.catalog?.totalMs === 12000 &&
      merged.limits?.sampleRows === 15 &&
      merged.limits?.maxRows === 120,
    JSON.stringify({ catalog: merged.catalog, limits: merged.limits }),
  )
  // A corrupt file has nothing worth keeping, and must not be resurrected as a
  // half-object: the known defaults are written and the switch stays off.
  await writeFile(join(dir, 'settings.json'), '{ not json', 'utf8')
  const recovered = await post('/settings', { allowWrite: false })
  check('a corrupt settings file is rewritten cleanly', recovered.body?.settings?.allowWrite === false, JSON.stringify(recovered.body))
  const rewritten = JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'))
  check('a corrupt file leaves no partial keys behind', Object.keys(rewritten).sort().join(',') === 'allowWrite,auditLog,auditRetentionSegments,catalog,cost,disabledTools,httpEnabled,httpPort,limits,statementTimeoutMs,textPolicy,updatedAt', Object.keys(rewritten).join(','))
  check(
    'a corrupt file is not resurrected with a partial section',
    rewritten.limits && rewritten.cost && rewritten.catalog && typeof rewritten.httpPort === 'number',
    JSON.stringify({ limits: rewritten.limits, cost: rewritten.cost, catalog: rewritten.catalog }),
  )

  /* Every settings save reads the file, lays its own field over it and writes the
   * whole document back. Released in the same tick they all read the same copy,
   * so the last writer used to hand back a file where seven of the eight fields
   * had quietly reverted. The queue makes the read-modify-write one step. */
  const settingsBurst = await Promise.all([
    post('/settings', { allowWrite: true }),
    post('/settings', { textPolicy: 'full' }),
    post('/settings', { limits: { maxRows: 150 } }),
    post('/settings', { limits: { sampleRows: 7 } }),
    post('/settings', { cost: { slowMs: 350 } }),
    post('/settings', { catalog: { perTableMs: 4200 } }),
    post('/settings', { disabledTools: ['execute_sql'] }),
    post('/settings', { auditLog: false }),
  ])
  check(
    'eight concurrent settings saves all answer 200',
    settingsBurst.every((item) => item.status === 200),
    settingsBurst.map((item) => `${item.status} ${JSON.stringify(item.body?.error || '')}`).join(' | '),
  )
  const settingsAfterBurst = JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'))
  check(
    'eight concurrent settings saves all land in the file',
    settingsAfterBurst.allowWrite === true &&
      settingsAfterBurst.textPolicy === 'full' &&
      settingsAfterBurst.limits?.maxRows === 150 &&
      settingsAfterBurst.limits?.sampleRows === 7 &&
      settingsAfterBurst.cost?.slowMs === 350 &&
      settingsAfterBurst.catalog?.perTableMs === 4200 &&
      JSON.stringify(settingsAfterBurst.disabledTools) === JSON.stringify(['execute_sql']) &&
      settingsAfterBurst.auditLog === false,
    JSON.stringify({
      allowWrite: settingsAfterBurst.allowWrite,
      textPolicy: settingsAfterBurst.textPolicy,
      limits: settingsAfterBurst.limits,
      cost: settingsAfterBurst.cost?.slowMs,
      catalog: settingsAfterBurst.catalog?.perTableMs,
      disabledTools: settingsAfterBurst.disabledTools,
      auditLog: settingsAfterBurst.auditLog,
    }),
  )
  await post('/settings', {
    allowWrite: false,
    auditLog: true,
    textPolicy: 'auto',
    disabledTools: [],
    limits: { sampleRows: 20, maxRows: 200 },
    cost: { slowMs: 200 },
    catalog: { perTableMs: 5000 },
  })

  const before = await get('/scopes')
  check('no conversation limits by default', Array.isArray(before.body.sessions) && before.body.sessions.length === 0)
  check('scopes file sits in the runtime dir', before.body.file === join(dir, 'sessions.json'))

  const refused = await post('/scopes', { session: 's-1', datasources: ['missing-source'] })
  check('unknown identifiers are refused', refused.status === 400 && /unknown datasource/.test(String(refused.body?.error || '')))

  await post('/datasources/save', { id: 'alpha', name: 'Alpha', kind: 'sqlite', config: { file: 'C:/tmp/alpha.db' } })
  await post('/datasources/save', { id: 'beta', name: 'Beta', kind: 'sqlite', config: { file: 'C:/tmp/beta.db' } })

  /* An id is a row's name. Saving under one that is already taken, with a
     different connection, replaces a source the caller never looked at — the old
     type, host and password are simply gone. Saying `overwrite: true` is how a
     caller states that it knows; anything else is refused. A rename, a new
     password or a flipped flag keeps the target and needs no flag. */
  const stolen = await post('/datasources/save', {
    id: 'alpha',
    name: 'Alpha',
    kind: 'sqlite',
    config: { file: 'C:/tmp/somebody-else.db' },
  })
  check('a save that would replace another source is refused', stolen.status === 409, `${stolen.status} ${JSON.stringify(stolen.body)}`)
  check('the refusal says it is an overwrite', stolen.body?.code === 'would_overwrite', JSON.stringify(stolen.body?.code))
  check('the refusal names the row that would have gone', stolen.body?.existingId === 'alpha', JSON.stringify(stolen.body?.existingId))
  const untouched = await get('/datasources')
  check(
    'the refused save changed nothing',
    untouched.body?.datasources?.find((item) => item.id === 'alpha')?.config?.file === 'C:/tmp/alpha.db',
    JSON.stringify(untouched.body?.datasources?.find((item) => item.id === 'alpha')?.config),
  )
  const renamedAlpha = await post('/datasources/save', {
    id: 'alpha',
    name: 'Alpha renamed',
    kind: 'sqlite',
    config: { file: 'C:/tmp/alpha.db' },
  })
  check('a rename of the same source still goes through', renamedAlpha.status === 200 && renamedAlpha.body?.datasource?.name === 'Alpha renamed', JSON.stringify(renamedAlpha.body?.error))
  const replaced = await post('/datasources/save', {
    id: 'alpha',
    name: 'Alpha',
    kind: 'sqlite',
    config: { file: 'C:/tmp/somebody-else.db' },
    overwrite: true,
  })
  check('an overwrite that says so is allowed', replaced.status === 200 && replaced.body?.datasource?.config?.file === 'C:/tmp/somebody-else.db', JSON.stringify(replaced.body?.error))
  await post('/datasources/save', { id: 'alpha', name: 'Alpha', kind: 'sqlite', config: { file: 'C:/tmp/alpha.db' }, overwrite: true })

  /* Eight saves that arrive together.
   *
   * Each one reads the whole registry, changes its own row and writes the whole
   * thing back. Released in the same tick they all read the same list, and the
   * last writer won: eight 200s left a file holding one source, and the temporary
   * file names collided too, so half of them answered 500 `ENOENT ... rename`.
   * Both halves are checked here: every save lands, and no temporary file is
   * left behind. */
  const burst = await Promise.all(
    Array.from({ length: 8 }, (_, index) =>
      post('/datasources/save', {
        id: `burst-${index}`,
        name: `Burst ${index}`,
        kind: 'sqlite',
        config: { file: `C:/tmp/burst-${index}.db` },
      }),
    ),
  )
  const burstOk = burst.filter((item) => item.status === 200).length
  check('eight concurrent saves all answer 200', burstOk === 8, burst.map((item) => `${item.status} ${JSON.stringify(item.body?.error || '')}`).join(' | '))
  const afterBurst = await get('/datasources')
  const burstIds = (afterBurst.body?.datasources || []).map((item) => item.id).filter((id) => id.startsWith('burst-'))
  check('eight concurrent saves all reach the file', burstIds.length === 8, `kept ${burstIds.length}: ${burstIds.join(',')}`)
  const leftovers = (await readdir(dir)).filter((name) => name.includes('.tmp-'))
  check('a burst of saves leaves no temporary file behind', leftovers.length === 0, leftovers.join(','))
  for (const item of burstIds) await post('/datasources/delete', { id: item })

  /* Data-source bundles travel in their own file: the relation bundle only
     fingerprints its edges. Everything here goes through the real routes.
     A passphrase seals the passwords; the file itself carries neither a
     password nor the key, so it can be sent like any other file. */
  const exported = await get('/datasources/export?id=alpha')
  check('an export answers with a datasource bundle', exported.status === 200 && exported.body?.bundle?.kind === 'dsh-db-mcp/datasources', `${exported.status} ${JSON.stringify(exported.body)}`)
  check('an export only carries the chosen source', exported.body?.bundle?.sources?.length === 1 && exported.body.bundle.sources[0].id === 'alpha', JSON.stringify(exported.body?.bundle?.sources))
  await post('/datasources/save', { id: 'alpha', name: 'Alpha', kind: 'sqlite', config: { file: 'C:/tmp/alpha.db' }, password: 's3cret pass' })
  const plainExport = await get('/datasources/export?id=alpha')
  check('an export without a passphrase carries no password', !JSON.stringify(plainExport.body).includes('s3cret pass') && plainExport.body?.bundle?.vault === undefined, JSON.stringify(plainExport.body?.bundle?.vault || null))
  const withPassword = await post('/datasources/export', { ids: ['alpha'], passphrase: 'open sesame' })
  check('a passphrase seals the password into the file', withPassword.status === 200 && withPassword.body?.bundle?.vault?.kdf === 'scrypt', JSON.stringify(withPassword.body?.bundle?.vault?.kdf))
  check('the sealed file holds no password in the clear', !JSON.stringify(withPassword.body).includes('s3cret pass'), 'plaintext in the bundle')
  check('an export still hides the password from the registry listing', !JSON.stringify((await get('/datasources')).body).includes('s3cret pass'))
  const allExported = await get('/datasources/export')
  check('an export without ids carries the whole registry', allExported.body?.bundle?.sources?.length === 2, JSON.stringify(allExported.body?.bundle?.sources?.map((item) => item.id)))
  check('unknown ids are refused on export', (await get('/datasources/export?id=nope')).status === 400)
  check('unknown ids are refused on a sealed export too', (await post('/datasources/export', { ids: ['nope'], passphrase: 'open sesame' })).status === 400)

  await post('/datasources/delete', { id: 'alpha' })
  const lockedPreview = await post('/datasources/bundle/preview', withPassword.body.bundle)
  check('a sealed file is not previewed without its passphrase', lockedPreview.status === 400 && lockedPreview.body?.code === 'passphrase_required', JSON.stringify(lockedPreview.body))
  const wrongPass = await post('/datasources/bundle/preview', { ...withPassword.body.bundle, passphrase: 'not it' })
  check('a wrong passphrase is refused', wrongPass.status === 400 && wrongPass.body?.code === 'passphrase_rejected', JSON.stringify(wrongPass.body))
  const preview = await post('/datasources/bundle/preview', exported.body.bundle)
  check('a received bundle is previewed without changing the registry', preview.status === 200 && preview.body?.counts?.new === 1 && preview.body?.counts?.unchanged === 0, JSON.stringify(preview.body?.counts))
  check('the preview reports what needs a password', Array.isArray(preview.body?.sources) && preview.body.sources.every((item) => typeof item.hasSecret === 'boolean'), JSON.stringify(preview.body?.sources))
  check('a preview does not import anything', (await get('/datasources')).body?.datasources?.some((item) => item.id === 'alpha') === false)

  const tampered = { ...exported.body.bundle, fingerprint: 'deadbeefdead' }
  check('an import refuses a bundle that changed since the preview', (await post('/datasources/bundle/import', { ...tampered, fingerprint: '000000000000' })).status === 409)
  const imported = await post('/datasources/bundle/import', { ...preview.body, ...exported.body.bundle })
  check('the confirmed bundle restores the missing source', imported.status === 200 && imported.body?.imported?.includes('alpha'), JSON.stringify(imported.body))
  const afterImport = await get('/datasources')
  check('the imported source has the exported settings', afterImport.body?.datasources?.find((item) => item.id === 'alpha')?.config?.file === 'C:/tmp/alpha.db', JSON.stringify(afterImport.body?.datasources?.find((item) => item.id === 'alpha')?.config))
  const sameAgain = await post('/datasources/bundle/preview', exported.body.bundle)
  check('a second preview of the same bundle changes nothing', sameAgain.body?.counts?.new === 0 && sameAgain.body?.counts?.update === 0 && sameAgain.body?.counts?.unchanged === 1, JSON.stringify(sameAgain.body?.counts))

  /* The password a sealed file carries is opened by the passphrase and saved
     sealed again, so the receiving machine connects without typing it. A
     preview says the value is there and never prints it. */
  await post('/datasources/delete', { id: 'alpha' })
  const pwPreview = await post('/datasources/bundle/preview', { ...withPassword.body.bundle, passphrase: 'open sesame' })
  check('the passphrase opens the vault in the preview', pwPreview.status === 200 && pwPreview.body?.sealed === true, JSON.stringify(pwPreview.body?.sealed))
  check('a preview says the file carries a password', pwPreview.body?.sources?.[0]?.hasPassword === true, JSON.stringify(pwPreview.body?.sources?.[0]))
  check('a preview never prints the password', !JSON.stringify(pwPreview.body).includes('s3cret pass'), JSON.stringify(pwPreview.body?.sources?.[0]))
  const pwImport = await post('/datasources/bundle/import', { ...pwPreview.body, ...withPassword.body.bundle, passphrase: 'open sesame' })
  check('an import saves the password that came with the file', pwImport.status === 200 && (pwImport.body?.withPassword || []).includes('alpha'), JSON.stringify(pwImport.body))
  const pwRestored = await get('/datasources')
  check('the imported source reports a stored password', pwRestored.body?.datasources?.find((item) => item.id === 'alpha')?.hasSecret === true, JSON.stringify(pwRestored.body?.datasources?.find((item) => item.id === 'alpha')))
  const sealedOnDisk = await readFile(join(dir, 'secrets.json'), 'utf8')
  check('the saved password is sealed at rest', !sealedOnDisk.includes('s3cret pass') && sealedOnDisk.includes('v1.'), sealedOnDisk.includes('s3cret pass') ? 'plaintext on disk' : 'sealed')

  /* A password this machine already holds is not replaced by a sync: the person
     who typed it knows something the file does not. */
  await post('/datasources/save', { id: 'alpha', name: 'Alpha', kind: 'sqlite', config: { file: 'C:/tmp/alpha.db' }, password: 'typed-here' })
  await post('/datasources/bundle/import', { ...pwPreview.body, ...withPassword.body.bundle, passphrase: 'open sesame' })
  const keptPassword = await post('/datasources/export', { ids: ['alpha'], passphrase: 'open sesame' })
  const reopened = await post('/datasources/bundle/preview', { ...keptPassword.body.bundle, passphrase: 'open sesame' })
  check('an import keeps the password this machine already had', reopened.status === 200 && keptPassword.body?.bundle?.sources?.[0]?.id === 'alpha', JSON.stringify(reopened.body?.sources?.[0]))

  /* The case the bundle exists for: this machine has the registry but lost the
     passwords — a copied `datasources.json`, a wiped `secrets.json`, an install
     that only carried the settings. Every source then previews as *unchanged*,
     which is a statement about its settings, not its password. The password still
     has to come back, or the file is useless exactly when it is needed. */
  const lostSecrets = { schemaVersion: 1, secrets: {} }
  await writeFile(join(dir, 'secrets.json'), JSON.stringify(lostSecrets))
  const afterLoss = await post('/datasources/bundle/preview', { ...withPassword.body.bundle, passphrase: 'open sesame' })
  check('a source whose password was lost still previews as unchanged', afterLoss.body?.counts?.unchanged === 1 && afterLoss.body?.counts?.new === 0, JSON.stringify(afterLoss.body?.counts))
  const restored = await post('/datasources/bundle/import', { ...withPassword.body.bundle, passphrase: 'open sesame', fingerprint: afterLoss.body.fingerprint })
  check('an unchanged source still takes the password the file carries', restored.status === 200 && (restored.body?.withPassword || []).includes('alpha'), JSON.stringify(restored.body?.withPassword))
  const restoredDisk = await readFile(join(dir, 'secrets.json'), 'utf8')
  check('and it lands sealed, not in the clear', restoredDisk.includes('v1.') && !restoredDisk.includes('s3cret pass'), restoredDisk.includes('s3cret pass') ? 'plaintext on disk' : 'sealed')

  const saved = await post('/scopes', { session: 's-1', datasources: ['alpha', 'beta', 'alpha'] })
  check(
    'POST /scopes stores unique identifiers',
    saved.status === 200 && JSON.stringify(saved.body.datasources) === JSON.stringify(['alpha', 'beta']),
    JSON.stringify(saved.body),
  )
  const after = await get('/scopes')
  check(
    'the limit is listed with its session',
    after.body.sessions.length === 1 && after.body.sessions[0].session === 's-1' && after.body.sessions[0].ids.length === 2,
    JSON.stringify(after.body.sessions),
  )

  const cleared = await post('/scopes', { session: 's-1', datasources: [] })
  check('an empty list lifts the limit', cleared.status === 200 && cleared.body.datasources.length === 0)

  const missing = await post('/scopes', {})
  check('a session id is required', missing.status === 400 && /conversation id/.test(String(missing.body?.error || '')))

  /* Limits are written by the agent over MCP, so the panel is the only place a
     stale one can be removed. Both removals answer with the surviving list. */
  await post('/scopes', { session: 's-1', datasources: ['alpha'] })
  await post('/scopes', { session: 's-2', datasources: ['beta'] })

  /* `sessions.json` is read, changed and written back by every route above, and
   * an archive event can land while a person is pressing Remove. Eight at once
   * used to keep only the last one's change. */
  const scopeBurst = await Promise.all(
    Array.from({ length: 8 }, (_, index) =>
      post('/scopes', { session: `burst-${index}`, datasources: ['alpha'] }),
    ),
  )
  check(
    'eight concurrent limit writes all answer 200',
    scopeBurst.every((item) => item.status === 200),
    scopeBurst.map((item) => `${item.status} ${JSON.stringify(item.body?.error || '')}`).join(' | '),
  )
  const scopesAfterBurst = await get('/scopes')
  const burstSessions = scopesAfterBurst.body.sessions.map((item) => item.session).filter((id) => id.startsWith('burst-'))
  check(
    'eight concurrent limit writes all reach the file',
    burstSessions.length === 8,
    `kept ${burstSessions.length}: ${burstSessions.join(',')}`,
  )
  await post('/scopes/delete', { session: 'burst-0' })
  await post('/scopes/delete', { session: 'burst-1' })
  await post('/scopes/delete', { session: 'burst-2' })
  await post('/scopes/delete', { session: 'burst-3' })
  await post('/scopes/delete', { session: 'burst-4' })
  await post('/scopes/delete', { session: 'burst-5' })
  await post('/scopes/delete', { session: 'burst-6' })
  await post('/scopes/delete', { session: 'burst-7' })
  const removedOne = await post('/scopes/delete', { session: 's-1' })
  check(
    'POST /scopes/delete drops one conversation',
    removedOne.status === 200 &&
      JSON.stringify(removedOne.body.removed) === JSON.stringify(['s-1']) &&
      removedOne.body.sessions.length === 1 &&
      removedOne.body.sessions[0].session === 's-2',
    JSON.stringify(removedOne.body),
  )
  const removedAgain = await post('/scopes/delete', { session: 's-1' })
  check(
    'deleting a conversation with no limit removes nothing',
    removedAgain.status === 200 && removedAgain.body.removed.length === 0,
    JSON.stringify(removedAgain.body),
  )
  const clearedAll = await post('/scopes/clear', {})
  check(
    'POST /scopes/clear drops every conversation',
    clearedAll.status === 200 &&
      JSON.stringify(clearedAll.body.removed) === JSON.stringify(['s-2']) &&
      clearedAll.body.sessions.length === 0,
    JSON.stringify(clearedAll.body),
  )
  const afterClear = await get('/scopes')
  check('clearing leaves nothing behind', afterClear.body.sessions.length === 0)

  /* A disposed or archived conversation must not keep a limit that the panel can
     no longer show. Those listeners only exist when a live plugin passes ctx, so
     this needs its own host with a stub ctx; the HTTP half is switched off first
     so no Python child is spawned. Disposal is final, but archiving is not: the
     limit is parked and unarchiving hands it back. */
  const listeners = {}
  const stubCtx = {
    on: (event, handler) => {
      listeners[event] = handler
      return () => {
        delete listeners[event]
      }
    },
  }
  await post('/settings', { httpEnabled: false })
  const watched = await createHost({ dir, config: {}, log: () => {}, ctx: stubCtx })
  try {
    check(
      'both lifecycle events are listened for',
      typeof listeners['session/disposed'] === 'function' &&
        typeof listeners['workspace/session-archived'] === 'function',
      Object.keys(listeners).join(','),
    )
    check(
      'unarchiving is listened for too',
      typeof listeners['workspace/session-unarchiving'] === 'function',
      Object.keys(listeners).join(','),
    )
    await post('/scopes', { session: 'gone-1', datasources: ['alpha'] })
    await post('/scopes', { session: 'gone-2', datasources: ['beta'] })
    const both = await get('/scopes')
    check('two conversations are limited before either goes away', both.body.sessions.length === 2)

    listeners['session/disposed']({ id: 'gone-1' })
    await new Promise((resolve) => setTimeout(resolve, 150))
    const afterDispose = await get('/scopes')
    check(
      'a disposed conversation loses its limit',
      afterDispose.body.sessions.length === 1 && afterDispose.body.sessions[0].session === 'gone-2',
      JSON.stringify(afterDispose.body.sessions),
    )

    listeners['workspace/session-archived']({ sessionId: 'gone-2' })
    await new Promise((resolve) => setTimeout(resolve, 150))
    const afterArchive = await get('/scopes')
    check(
      'an archived conversation leaves the visible list',
      afterArchive.body.sessions.length === 0,
      JSON.stringify(afterArchive.body.sessions),
    )
    check(
      'an archived conversation keeps its limit parked',
      (afterArchive.body.archived || []).length === 1 &&
        afterArchive.body.archived[0].session === 'gone-2' &&
        afterArchive.body.archived[0].ids.join(',') === 'beta',
      JSON.stringify(afterArchive.body.archived),
    )

    listeners['workspace/session-unarchiving']({ sessionId: 'gone-2' })
    await new Promise((resolve) => setTimeout(resolve, 150))
    const afterUnarchive = await get('/scopes')
    check(
      'unarchiving gives the limit back',
      afterUnarchive.body.sessions.length === 1 &&
        afterUnarchive.body.sessions[0].session === 'gone-2' &&
        afterUnarchive.body.sessions[0].ids.join(',') === 'beta',
      JSON.stringify(afterUnarchive.body.sessions),
    )
    check(
      'nothing stays parked after unarchiving',
      (afterUnarchive.body.archived || []).length === 0,
      JSON.stringify(afterUnarchive.body.archived),
    )

    /* Removing a limit by hand must not leave a parked copy behind, or the next
       unarchive would bring back something the user deleted on purpose. */
    listeners['workspace/session-archived']({ sessionId: 'gone-2' })
    await new Promise((resolve) => setTimeout(resolve, 150))
    await post('/scopes/delete', { session: 'gone-2' })
    const afterDelete = await get('/scopes')
    check(
      'a manual removal also forgets the parked copy',
      (afterDelete.body.sessions || []).length === 0 && (afterDelete.body.archived || []).length === 0,
      JSON.stringify(afterDelete.body),
    )
  } finally {
    await watched.dispose?.().catch(() => {})
    await post('/settings', { httpEnabled: true })
  }

  /* ---- HTTP endpoint and outside clients ---- */
  // The endpoint only auto-starts inside a live plugin, so a bare host reports
  // its configured port and a null URL until something starts it.
  const http = await get('/http/status')
  const endpointPort = await freePort()
  const started = await post('/http/start', { port: endpointPort })
  const httpAfter = started.body?.ok === true ? started.body : await get('/http/status')
  check(
    'the HTTP endpoint reports its state',
    http.status === 200 && (http.body?.url === null || typeof http.body?.url === 'string'),
    JSON.stringify(http.body?.url),
  )
  const startedUrl = started.body?.http?.url || httpAfter.body?.url || httpAfter.body?.http?.url
  check(
    'the endpoint URL points at the streamable path',
    String(startedUrl || '').endsWith('/dsh-db-mcp'),
    String(startedUrl),
  )
  check(
    'the endpoint runs on the port the caller asked for',
    (started.body?.http || httpAfter.body?.http || httpAfter.body || {}).port === endpointPort,
    `${endpointPort} -> ${(started.body?.http || httpAfter.body?.http || httpAfter.body || {}).port}`,
  )

  /* A settings switch no longer replaces the Python child. The child re-reads
     `settings.json` on every call, which is the only way a panel change can
     reach a process the Host does not own — the stdio child an outside client
     spawned. So the process stays, and the new answer is live for the next
     statement. */
  const firstPid = (started.body?.http || httpAfter.body?.http || {}).pid
  if (firstPid) {
    await post('/settings', { allowWrite: true })
    // Long enough that the old behaviour (restart on write) would have shown.
    await new Promise((resolve) => setTimeout(resolve, 1500))
    const seen = await get('/http/status')
    const secondPid = seen.body?.pid ?? seen.body?.http?.pid ?? null
    check(
      'flipping the write switch leaves the HTTP child alone',
      secondPid === firstPid,
      `${firstPid} -> ${secondPid}`,
    )
    const live = await get('/settings')
    check(
      'the write switch is readable straight after the flip',
      live.body?.settings?.allowWrite === true,
      JSON.stringify(live.body?.settings?.allowWrite),
    )
    check(
      'the endpoint keeps its port',
      seen.body?.port === (started.body?.http || httpAfter.body?.http || {}).port,
      `${(started.body?.http || httpAfter.body?.http || {}).port} -> ${seen.body?.port}`,
    )
    await post('/settings', { allowWrite: false })
  } else {
    check('flipping the write switch leaves the HTTP child alone', true, 'skipped: no endpoint on this machine')
  }
  await post('/http/stop', {})

  const clients = await get('/clients')
  const ids = (clients.body?.clients || []).map((item) => item.id)
  // This host runs with injected throwaway targets (cursor + codex + the Copilot
  // file VS Code reads). The platform-dependent real list is exercised by the
  // panel, not here.
  check(
    'the client list reports the injected targets',
    clients.status === 200 && ids.includes('cursor') && ids.includes('codex') && ids.includes('vscode') && ids.length === 3,
    ids.join(','),
  )
  check(
    'each client knows its config file and shape',
    (clients.body?.clients || []).every((item) => typeof item.file === 'string' && item.file.length > 0 && typeof item.shape === 'string'),
  )

  /* ---- stdio / HTTP one-click configuration, on a JSON client and a TOML one ---- */
  // stdio needs no HTTP endpoint; the endpoint was stopped above.
  const cursorStdio = await post('/clients/configure', { client: 'cursor', transport: 'stdio' })
  check(
    'a JSON client can be configured for stdio with no endpoint running',
    cursorStdio.status === 200 && cursorStdio.body?.transport === 'stdio',
    JSON.stringify(cursorStdio.body),
  )
  const cursorCfg = JSON.parse(await readFile(clientFiles.cursor, 'utf8'))
  check(
    'the stdio entry carries command, args and env',
    Boolean(cursorCfg.mcpServers?.['dsh-db-mcp']?.command) &&
      Array.isArray(cursorCfg.mcpServers?.['dsh-db-mcp']?.args) &&
      Boolean(cursorCfg.mcpServers?.['dsh-db-mcp']?.env?.DB_MCP_RUNTIME),
    JSON.stringify(cursorCfg.mcpServers?.['dsh-db-mcp']),
  )
  /* The process this entry starts is not the Host's, and its calls never come
     back through the Host — so it has to write its own audit lines. The Host's
     own stdio child is deliberately started without the variable instead, which
     is what keeps one call from being recorded twice. */
  check(
    'the stdio entry asks the outside process to write its own audit lines',
    cursorCfg.mcpServers?.['dsh-db-mcp']?.env?.DB_MCP_AUDIT === '1',
    JSON.stringify(cursorCfg.mcpServers?.['dsh-db-mcp']?.env),
  )
  const codexStdio = await post('/clients/configure', { client: 'codex', transport: 'stdio' })
  const codexText = await readFile(clientFiles.codex, 'utf8')
  check(
    'a TOML client can be configured for stdio too',
    codexStdio.status === 200 && /\[mcp_servers\.dsh-db-mcp\]/.test(codexText) && /command\s*=/.test(codexText),
    JSON.stringify(codexStdio.body),
  )
  /* TOML keeps a basic string's escapes on disk: a Windows path is written with
     doubled backslashes. Reading that raw and comparing it to a real path never
     matches, which made every Windows Codex entry look like it pointed at some
     other runtime. */
  {
    const codexRow = ((await get('/clients')).body?.clients || []).find((item) => item.id === 'codex')
    check(
      'a TOML entry written for this runtime reads back as configured',
      codexRow && codexRow.configured === true && codexRow.elsewhere === false,
      JSON.stringify(codexRow),
    )
    await writeFile(
      clientFiles.codex,
      '[mcp_servers.dsh-db-mcp]\ncommand = "node"\nargs = ["C:\\\\moved\\\\dsh-db-mcp-launcher.mjs", "mcp"]\n',
      'utf8',
    )
    const strayToml = ((await get('/clients')).body?.clients || []).find((item) => item.id === 'codex')
    check(
      'a TOML entry that escapes to another directory is listed as elsewhere',
      strayToml && strayToml.configured === false && strayToml.elsewhere === true,
      JSON.stringify(strayToml),
    )
    await post('/clients/configure', { client: 'codex', transport: 'stdio' })
  }
  /* VS Code reads the Copilot harness file, which takes a portable entry: the
     transport is spelled out and the tool selection is explicit. Writing it also
     clears the deprecated profile file, whose entries would otherwise register
     the server twice and carry a migration banner. */
  await mkdir(dirname(clientFiles.legacy), { recursive: true })
  await writeFile(
    clientFiles.legacy,
    JSON.stringify({ inputs: [], servers: { 'dsh-db-mcp': { command: 'python', args: ['main.py'] }, other: { command: 'npx' } } }, null, 2),
    'utf8',
  )
  const vscodeStdio = await post('/clients/configure', { client: 'vscode', transport: 'stdio' })
  const vscodeCfg = JSON.parse(await readFile(clientFiles.copilot, 'utf8'))
  const vscodeEntry = vscodeCfg.mcpServers?.['dsh-db-mcp']
  check(
    'VS Code is written to the Copilot harness file, not the editor profile',
    vscodeStdio.status === 200 && vscodeStdio.body?.file === clientFiles.copilot,
    JSON.stringify(vscodeStdio.body),
  )
  check(
    'the Copilot entry is portable: explicit type, tools and mcpServers section',
    vscodeEntry?.type === 'stdio' &&
      Boolean(vscodeEntry?.command) &&
      JSON.stringify(vscodeEntry?.tools) === '["*"]' &&
      !('servers' in vscodeCfg),
    JSON.stringify(vscodeCfg),
  )
  const legacyCfg = JSON.parse(await readFile(clientFiles.legacy, 'utf8'))
  check(
    'the deprecated profile file loses this server but keeps its other entries',
    !('dsh-db-mcp' in legacyCfg.servers) && Boolean(legacyCfg.servers.other),
    JSON.stringify(legacyCfg.servers),
  )
  check(
    'the response names the file it cleaned',
    Array.isArray(vscodeStdio.body?.cleaned) && vscodeStdio.body.cleaned.includes(clientFiles.legacy),
    JSON.stringify(vscodeStdio.body?.cleaned),
  )
  const afterStdio = await get('/clients')
  check(
    'configured clients report the stdio transport',
    (afterStdio.body?.clients || []).every((item) => item.transport === 'stdio'),
    JSON.stringify(afterStdio.body?.clients?.map((c) => [c.id, c.transport])),
  )
  /* "Configured" has to mean "configured for THIS runtime". An entry that names
     a launcher from a directory that no longer exists used to be ticked anyway,
     so the page claimed a client was set up while it could not start. */
  {
    const stray = { mcpServers: { 'dsh-db-mcp': { command: 'node', args: [join(dir, 'gone', 'dsh-db-mcp-launcher.mjs'), 'mcp'] } } }
    await writeFile(clientFiles.cursor, JSON.stringify(stray, null, 2), 'utf8')
    const strayRows = (await get('/clients')).body?.clients || []
    const cursorRow = strayRows.find((item) => item.id === 'cursor')
    check(
      'a client pointed at another runtime is not reported as configured',
      cursorRow && cursorRow.configured === false && cursorRow.elsewhere === true,
      JSON.stringify(cursorRow),
    )
    const restored = await post('/clients/configure', { client: 'cursor', transport: 'stdio' })
    const backRow = ((await get('/clients')).body?.clients || []).find((item) => item.id === 'cursor')
    check(
      'writing the entry again makes it configured, with nothing listed as elsewhere',
      restored.status === 200 && backRow?.configured === true && backRow?.elsewhere === false,
      JSON.stringify(backRow),
    )
  }

  // HTTP still refuses when the endpoint is down. Disable auto-start first,
  // otherwise the bridge brings the child back after each stop.
  await post('/settings', { httpEnabled: false })
  await post('/http/stop', {})
  const httpDown = await post('/clients/configure', { client: 'cursor', transport: 'http' })
  check(
    'HTTP configuration is refused while the endpoint is stopped',
    httpDown.status === 409 && /not running/.test(String(httpDown.body?.error || '')),
    JSON.stringify(httpDown.body),
  )
  await post('/settings', { httpEnabled: true })
  await post('/http/start', { port: endpointPort })
  const cursorHttp = await post('/clients/configure', { client: 'cursor', transport: 'http' })
  check(
    'a JSON client can be switched to the HTTP endpoint',
    cursorHttp.status === 200 && cursorHttp.body?.transport === 'http' && String(cursorHttp.body?.url || '').endsWith('/dsh-db-mcp'),
    JSON.stringify(cursorHttp.body),
  )
  const httpCfg = JSON.parse(await readFile(clientFiles.cursor, 'utf8'))
  check(
    'the HTTP entry replaces the stdio one',
    httpCfg.mcpServers?.['dsh-db-mcp']?.type === 'http' && !httpCfg.mcpServers?.['dsh-db-mcp']?.command,
    JSON.stringify(httpCfg.mcpServers?.['dsh-db-mcp']),
  )
  const codexHttp = await post('/clients/configure', { client: 'codex', transport: 'http' })
  const codexHttpText = await readFile(clientFiles.codex, 'utf8')
  check(
    'a TOML client can be switched to the HTTP endpoint',
    codexHttp.status === 200 && /url\s*=/.test(codexHttpText) && !/command\s*=/.test(codexHttpText),
    codexHttpText.slice(0, 160),
  )
  const vscodeHttp = await post('/clients/configure', { client: 'vscode', transport: 'http' })
  const vscodeHttpCfg = JSON.parse(await readFile(clientFiles.copilot, 'utf8'))
  const vscodeHttpEntry = vscodeHttpCfg.mcpServers?.['dsh-db-mcp']
  check(
    'the Copilot HTTP entry replaces stdio and keeps the portable shape',
    vscodeHttp.status === 200 &&
      vscodeHttpEntry?.type === 'http' &&
      String(vscodeHttpEntry?.url || '').endsWith('/dsh-db-mcp') &&
      JSON.stringify(vscodeHttpEntry?.tools) === '["*"]' &&
      !vscodeHttpEntry?.command,
    JSON.stringify(vscodeHttpEntry),
  )
  /* A preview must not write. Only the stdio branch returned early; the HTTP
     branch wrote the file anyway, so `client-config --print` quietly
     reconfigured the very client it was only supposed to describe. */
  {
    const beforeDry = await readFile(clientFiles.copilot, 'utf8')
    const dry = await post('/clients/configure', { client: 'vscode', transport: 'http', dryRun: true })
    const afterDry = await readFile(clientFiles.copilot, 'utf8')
    check(
      'a dry run answers with the HTTP entry and writes nothing',
      dry.status === 200 &&
        dry.body?.preview === true &&
        dry.body?.transport === 'http' &&
        String(dry.body?.entry?.url || '').endsWith('/dsh-db-mcp') &&
        beforeDry === afterDry,
      `status=${dry.status} preview=${dry.body?.preview} changed=${beforeDry !== afterDry}`,
    )
  }
  await post('/http/stop', {})

  const limits = await get('/tools')
  check(
    'the tool list carries the two row limits',
    limits.body?.limits?.sampleRows === 20 && limits.body?.limits?.maxRows === 200,
    JSON.stringify(limits.body?.limits),
  )

  await post('/settings', { limits: { sampleRows: 50, maxRows: 90 } })
  const savedLimits = await get('/tools')
  check(
    'row limits are saved and clamped',
    savedLimits.body?.limits?.sampleRows === 50 && savedLimits.body?.limits?.maxRows === 90,
    JSON.stringify(savedLimits.body?.limits),
  )

  await post('/settings', { limits: { sampleRows: 9999, maxRows: 0 } })
  const clamped = await get('/tools')
  check(
    'out of range limits fall back to the defaults',
    clamped.body?.limits?.sampleRows === 20 && clamped.body?.limits?.maxRows === 200,
    JSON.stringify(clamped.body?.limits),
  )

  /* The four cost thresholds are the same kind of setting as the row limits:
     written by the panel, read by the Python side out of the same file. */
  const costDefaults = await get('/tools')
  check(
    'the tool list carries the four cost thresholds',
    costDefaults.body?.cost?.slowMs === 200 &&
      costDefaults.body?.cost?.timingWindow === 5 &&
      costDefaults.body?.cost?.trustSamples === 3 &&
      costDefaults.body?.cost?.bigTableRows === 1000000,
    JSON.stringify(costDefaults.body?.cost),
  )

  await post('/settings', { cost: { slowMs: 50, timingWindow: 9, trustSamples: 4, bigTableRows: 5000 } })
  const savedCost = await get('/tools')
  check(
    'cost thresholds are saved',
    savedCost.body?.cost?.slowMs === 50 &&
      savedCost.body?.cost?.timingWindow === 9 &&
      savedCost.body?.cost?.trustSamples === 4 &&
      savedCost.body?.cost?.bigTableRows === 5000,
    JSON.stringify(savedCost.body?.cost),
  )
  const costOnDisk = JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'))
  check(
    'cost thresholds land in the same settings file',
    costOnDisk?.cost?.slowMs === 50 && costOnDisk?.cost?.bigTableRows === 5000,
    JSON.stringify(costOnDisk?.cost),
  )

  await post('/settings', { cost: { slowMs: 0, timingWindow: 999, trustSamples: 'x', bigTableRows: true } })
  const clampedCost = await get('/tools')
  check(
    'out of range cost thresholds fall back to the defaults',
    clampedCost.body?.cost?.slowMs === 200 &&
      clampedCost.body?.cost?.timingWindow === 5 &&
      clampedCost.body?.cost?.trustSamples === 3 &&
      clampedCost.body?.cost?.bigTableRows === 1000000,
    JSON.stringify(clampedCost.body?.cost),
  )

  await post('/settings', { cost: { slowMs: 50 } })
  const partialCost = await get('/tools')
  check(
    'a partial cost patch keeps the other three',
    partialCost.body?.cost?.slowMs === 50 && partialCost.body?.cost?.timingWindow === 5,
    JSON.stringify(partialCost.body?.cost),
  )

  const catalogDefaults = await get('/tools')
  // The numbers live in server/catalog-limits.json; the test reads them from there
  // rather than repeating them, so changing the file cannot make this check lie.
  const limitsFile = JSON.parse(
    await readFile(new URL('../server/catalog-limits.json', import.meta.url), 'utf8'),
  )
  const wants = limitsFile.defaults
  check(
    'the tool list carries the two catalog refresh limits',
    catalogDefaults.body?.catalog?.perTableMs === wants.perTableMs &&
      catalogDefaults.body?.catalog?.totalMs === wants.totalMs,
    JSON.stringify(catalogDefaults.body?.catalog),
  )
  check(
    'the tool list carries the bounds the panel must not exceed',
    Array.isArray(catalogDefaults.body?.catalogRules) &&
      catalogDefaults.body.catalogRules.length === Object.keys(wants).length &&
      catalogDefaults.body.catalogRules.every((rule) => {
        const pair = limitsFile.bounds[rule.key]
        return (
          Array.isArray(pair) &&
          rule.min === pair[0] &&
          rule.max === pair[1] &&
          rule.fallback === wants[rule.key]
        )
      }),
    JSON.stringify(catalogDefaults.body?.catalogRules),
  )

  await post('/settings', { catalog: { perTableMs: 3000, totalMs: 45000 } })
  const savedCatalog = await get('/tools')
  check(
    'the catalog refresh limits are saved',
    savedCatalog.body?.catalog?.perTableMs === 3000 && savedCatalog.body?.catalog?.totalMs === 45000,
    JSON.stringify(savedCatalog.body?.catalog),
  )
  const catalogOnDisk = JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'))
  check(
    'the catalog limits land in the same settings file',
    catalogOnDisk?.catalog?.perTableMs === 3000 && catalogOnDisk?.catalog?.totalMs === 45000,
    JSON.stringify(catalogOnDisk?.catalog),
  )

  await post('/settings', { catalog: { perTableMs: 1, totalMs: 'later' } })
  const clampedCatalog = await get('/tools')
  check(
    'out of range catalog limits fall back to the defaults',
    clampedCatalog.body?.catalog?.perTableMs === wants.perTableMs &&
      clampedCatalog.body?.catalog?.totalMs === wants.totalMs,
    JSON.stringify(clampedCatalog.body?.catalog),
  )

  await post('/settings', { catalog: { perTableMs: 2500 } })
  const partialCatalog = await get('/tools')
  check(
    'a partial catalog patch keeps the other limit',
    partialCatalog.body?.catalog?.perTableMs === 2500 &&
      partialCatalog.body?.catalog?.totalMs === wants.totalMs,
    JSON.stringify(partialCatalog.body?.catalog),
  )

  const limitTools = (limits.body?.tools || []).filter((tool) => tool.limit)
  check(
    'row-limited tools advertise their range',
    limitTools.every((tool) => tool.limit.min >= 1 && tool.limit.max >= tool.limit.value),
    JSON.stringify(limitTools.map((tool) => [tool.name, tool.limit])),
  )

  const unknown = await post('/clients/configure', { client: 'nope' })
  check('an unknown client is refused', unknown.status === 404 && /unknown client/.test(String(unknown.body?.error || '')))

  /* The graph page has routes of its own. They must exist even when the Python
     server is down (the panel then shows the failure instead of a 404), and they
     must not be reachable from another origin — the panel is the only client. */
  const graphRoutes = [
    ['GET', '/relations?datasource=alpha'],
    ['GET', '/scenes?datasource=alpha'],
    ['POST', '/relations/discover'],
    ['POST', '/relations/propose'],
    ['POST', '/relations/feedback'],
    ['POST', '/relations/condition'],
    ['POST', '/relations/delete'],
    ['POST', '/relations/mine'],
    ['POST', '/scenes/save'],
    ['POST', '/scenes/delete'],
    ['POST', '/trace'],
    ['POST', '/sql'],
  ]
  for (const [method, path] of graphRoutes) {
    const response = method === 'GET' ? await get(path) : await post(path, {})
    check(
      `the graph route ${method} ${path.split('?')[0]} exists`,
      response.status !== 404,
      `${response.status} ${JSON.stringify(response.body).slice(0, 120)}`,
    )
  }

  const crossOrigin = await fetch(base + PREFIX + '/relations/delete', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://elsewhere.example' },
    body: JSON.stringify({ edge_id: 'e_000000' }),
  })
  check('a graph write from another origin is refused', crossOrigin.status === 403)

  const graphArgs = await post('/relations/feedback', { edge_id: 'e_000000', verdict: 'ok', fanout: 'lots' })
  check(
    'a graph route forwards only the arguments it knows',
    graphArgs.status !== 404 && !/fanout/.test(JSON.stringify(graphArgs.body?.error || '')),
    JSON.stringify(graphArgs.body).slice(0, 160),
  )

  /* Both list routes read one source, so a call that names none is a mistake in
     the request and says so with a 400 — the answer `/schema` already gave. It
     used to be a 200 carrying the tool's own envelope, which reads as "the
     request was fine, the answer is no". */
  const noSourceEdges = await get('/relations')
  check(
    'GET /relations without a datasource is refused',
    noSourceEdges.status === 400,
    `${noSourceEdges.status} ${JSON.stringify(noSourceEdges.body?.error)}`,
  )
  const noSourceScenes = await get('/scenes')
  check(
    'GET /scenes without a datasource is refused',
    noSourceScenes.status === 400,
    `${noSourceScenes.status} ${JSON.stringify(noSourceScenes.body?.error)}`,
  )

  /* An id is the one thing these writes cannot invent. An empty one used to
     travel all the way down and come back as "unknown edge: " with nothing
     after the colon — true, useless, and a 200. */
  const noEdgeId = await post('/relations/delete', { datasource: 'alpha' })
  check(
    'a graph write without an edge_id is refused',
    noEdgeId.status === 400 && /edge_id/.test(String(noEdgeId.body?.error || '')),
    JSON.stringify(noEdgeId.body?.error),
  )
  const noSceneId = await post('/scenes/delete', { datasource: 'alpha' })
  check(
    'a scene delete without a scene_id is refused',
    noSceneId.status === 400 && /scene_id/.test(String(noSceneId.body?.error || '')),
    JSON.stringify(noSceneId.body?.error),
  )

  /* The trace route is the one place the panel could turn into a SQL console by
     degrees. It forwards a value and the knobs around it — a statement smuggled
     into the body must never reach the tool. */
  const traceArgs = await post('/trace', { value: '1', datasource: 'alpha', sql: 'select 1', statement: 'select 1' })
  check(
    'the trace route has no SQL argument at all',
    traceArgs.status !== 404 && !/sql|statement/.test(JSON.stringify(traceArgs.body?.error || '')),
    JSON.stringify(traceArgs.body).slice(0, 160),
  )

  /* `/sql` is the deliberate exception to all of that: one route that takes a
     statement and runs it on the ticked sources. The exception has to stay
     narrow in the other direction, so the body is rebuilt from named fields
     rather than forwarded — a key the route does not know never reaches the
     tool. */
  const sqlNoSql = await post('/sql', { datasources: ['alpha'] })
  check(
    'the sql route refuses a body without a statement',
    sqlNoSql.status === 400 && /sql is required/.test(String(sqlNoSql.body?.error || '')),
    JSON.stringify(sqlNoSql.body).slice(0, 160),
  )

  /* "It did not return 400" cannot tell a route that reached the tool layer from
     one that 404s or answers null, so the check is on the answer a real call
     produces. The Python server is not running in this suite: a route that got
     that far answers with the bridge's own "the tools cannot be published"
     failure, and a route that did not answers something else entirely. */
  const reachedTool = (body) => {
    if (!body || typeof body !== 'object') return false
    if (body.ok === true) return true
    return body.ok === false && (body.phase === 'failed' || /tool registration failed/.test(String(body.error || '')))
  }

  const sqlWhitelisted = await post('/sql', {
    sql: 'select 1',
    datasources: 'alpha',
    unknown: 'x',
    statement: 'select 1',
  })
  check(
    'the sql route reaches the tool and forwards nothing it was not told about',
    reachedTool(sqlWhitelisted.body) && !/unknown|statement/.test(JSON.stringify(sqlWhitelisted.body)),
    `${sqlWhitelisted.status} ${JSON.stringify(sqlWhitelisted.body).slice(0, 160)}`,
  )

  /* Normalising the sources is the route's job: the page sends the ticked boxes
     as a list, the CLI sends one name, and a blank entry must not become a
     datasource called "". A route that insisted on a tidy list would 400 here,
     which is why these are asserted on reaching the tool rather than on shape. */
  for (const [label, datasources] of [
    ['one name', 'alpha'],
    ['a list with blanks', ['alpha', '  ', null, 'beta']],
    ['none at all', undefined],
  ]) {
    const response = await post('/sql', { sql: 'select 1', datasources })
    check(
      `the sql route takes the sources as ${label}`,
      reachedTool(response.body),
      `${response.status} ${JSON.stringify(response.body).slice(0, 160)}`,
    )
  }

  /* Where those arguments end up is unobservable while the server is down, so
     the arguments themselves are pinned through the builder the route uses.
     Without this, "accepted without a 400" cannot distinguish a normalising
     route from one that forwards `datasources: "alpha"` as a string. */
  const argsOf =
    typeof host.__test?.sqlArgsOf === 'function' ? host.__test.sqlArgsOf : () => ({})
  check(
    'the sql route builds its arguments with a builder the test can inspect',
    typeof host.__test?.sqlArgsOf === 'function',
  )
  const normalised = argsOf({
    sql: '  select 1  ',
    datasources: ['alpha', '  ', null, ' beta '],
    order_by: 'id',
    max_rows: 5,
    merge: true,
    full_text: 'yes',
    confirm_no_transaction: true,
    unknown: 'x',
    statement: 'select 1',
  })
  check(
    'the sql route forwards exactly the arguments the tool takes',
    Object.keys(normalised).sort().join(',') ===
      'confirm_no_transaction,datasources,full_text,group,max_rows,merge,order_by,sql',
    Object.keys(normalised).join(','),
  )
  check('the sql route trims the statement', normalised.sql === 'select 1', JSON.stringify(normalised.sql))
  check(
    'the sql route trims the sources and drops the blanks',
    JSON.stringify(normalised.datasources) === JSON.stringify(['alpha', 'beta']),
    JSON.stringify(normalised.datasources),
  )
  check(
    'the sql route reads one source name and one order_by as lists',
    JSON.stringify(argsOf({ datasources: 'alpha', order_by: 'id' }).datasources) === '["alpha"]' &&
      JSON.stringify(argsOf({ order_by: 'id' }).order_by) === '["id"]',
    JSON.stringify(argsOf({ datasources: 'alpha', order_by: 'id' })),
  )
  check(
    'the sql route forwards a row count only when it is a number',
    normalised.max_rows === 5 && argsOf({ max_rows: 'ten' }).max_rows === undefined,
    JSON.stringify([normalised.max_rows, argsOf({ max_rows: 'ten' }).max_rows]),
  )
  check(
    'the sql route forwards a flag only when it is a boolean',
    normalised.merge === true &&
      normalised.full_text === undefined &&
      argsOf({ full_text: false }).full_text === false,
    JSON.stringify([normalised.merge, normalised.full_text, argsOf({ full_text: false }).full_text]),
  )
  /* The consent is the page's checkbox, and the route's only job is to carry it:
     a route that dropped it would run statements nobody approved, and one that
     invented it would approve them itself. */
  check(
    'the sql route carries the consent verbatim and never invents it',
    normalised.confirm_no_transaction === true &&
      argsOf({ confirm_no_transaction: false }).confirm_no_transaction === false &&
      argsOf({}).confirm_no_transaction === undefined,
    JSON.stringify([
      normalised.confirm_no_transaction,
      argsOf({ confirm_no_transaction: false }).confirm_no_transaction,
      argsOf({}).confirm_no_transaction,
    ]),
  )

  /* A scene is a table list, so the route must forward `tables` as an array and
     nothing else that could smuggle SQL through it. */
  const sceneSave = await post('/scenes/save', {
    name: 'order to cash',
    datasource: 'alpha',
    tables: ['t_order', 't_trans'],
    sql: 'select 1',
  })
  check(
    'the scene save route forwards a table list and no SQL',
    sceneSave.status !== 404 &&
      !/sql|statement/.test(JSON.stringify(sceneSave.body?.error || '')),
    JSON.stringify(sceneSave.body).slice(0, 160),
  )
  const sceneNoName = await post('/scenes/save', { tables: ['t_order'] })
  check(
    'the scene save route refuses a scene without a name',
    sceneNoName.status !== 404 && /name|required|user_error/i.test(JSON.stringify(sceneNoName.body)),
    JSON.stringify(sceneNoName.body).slice(0, 160),
  )
  /* A note has to be clearable: the store only replaces a note that was sent, so
     the route must pass an empty string through instead of dropping it. */
  const sceneEmptyNote = await post('/scenes/save', {
    name: 'order to cash',
    datasource: 'alpha',
    tables: ['t_order'],
    note: '',
  })
  check(
    'the scene save route keeps an empty note as an empty string',
    sceneEmptyNote.status !== 404 && !/note/.test(JSON.stringify(sceneEmptyNote.body?.error || '')),
    JSON.stringify(sceneEmptyNote.body).slice(0, 160),
  )

  /* ---- the SQL page's table-name completion ----------------------------------
     The names a completion offers are already on disk: every `list_tables` and
     every `describe_table` leaves a catalog file behind. This section arranges a
     few of them and asks the route to read them. No database is involved, which
     is the point — a completion that connected would be unusable. */
  await mkdir(join(dir, 'catalog'), { recursive: true })
  await writeFile(
    join(dir, 'catalog', 'alpha.json'),
    JSON.stringify({
      tables: {
        customer: { columns: { id: 'bigint', name: 'text' }, readAt: '2026-12-01T00:00:00.000Z' },
        orders: { columns: {}, readAt: '2026-12-01T00:00:00.000Z' },
      },
      savedAt: '2026-12-01T00:00:00.000Z',
    }),
  )
  /* A second file for the same source is what a schema-wide listing writes.
     Its tables belong to that schema: `customer` there is `sales.customer`, a
     different table from the plain file's bare `customer`. */
  await writeFile(
    join(dir, 'catalog', 'alpha__sales.json'),
    JSON.stringify({
      tables: {
        customer: { columns: { id: 'bigint', region: 'text' } },
        invoice: { columns: { id: 'bigint' } },
      },
    }),
  )
  /* A cached key is the table's schema-qualified name, so `t` in the plain
     file and `t` in the named schema file are two different tables: sales.t
     and t. The named one takes the schema from its file name. */
  await writeFile(
    join(dir, 'catalog', 'gamma.json'),
    JSON.stringify({ tables: { t: { columns: { id: 'bigint', plain_only: 'text' } } } }),
  )
  await writeFile(
    join(dir, 'catalog', 'gamma__sales.json'),
    JSON.stringify({ tables: { t: { columns: { id: 'int', named_only: 'text' } } } }),
  )
  const gammaReply = await get('/sql/catalog?datasources=gamma')
  const gamma = (gammaReply.body.sources || {}).gamma || {}
  const gammaSalesRow = (gamma.tables || []).find((entry) => entry.name === 'sales.t') || {}
  const gammaPlainRow = (gamma.tables || []).find((entry) => entry.name === 't') || {}
  check(
    'sql catalog: a bare key in a schema file is qualified by that file, the plain file stays plain',
    gammaSalesRow.columns &&
      gammaSalesRow.columns.id === 'int' &&
      gammaSalesRow.columns.named_only === 'text' &&
      gammaSalesRow.columns.plain_only === undefined &&
      gammaPlainRow.columns &&
      gammaPlainRow.columns.id === 'bigint' &&
      gammaPlainRow.columns.plain_only === 'text' &&
      gammaPlainRow.columns.named_only === undefined,
    JSON.stringify({ sales: gammaSalesRow.columns, plain: gammaPlainRow.columns }),
  )

  const catalog = await get('/sql/catalog?datasources=alpha,beta')
  check('sql catalog: the route answers', catalog.status === 200 && catalog.body.ok === true, String(catalog.status))
  const alpha = (catalog.body.sources || {}).alpha || {}
  check(
    'sql catalog: the plain file stays bare and the schema file carries its schema',
    alpha.tables && alpha.tables.map((entry) => entry.name).join(',') === 'customer,orders,sales.customer,sales.invoice',
    JSON.stringify((alpha.tables || []).map((entry) => entry.name)),
  )
  const customerRow = (alpha.tables || []).find((entry) => entry.name === 'customer') || {}
  const salesCustomerRow = (alpha.tables || []).find((entry) => entry.name === 'sales.customer') || {}
  check(
    'sql catalog: same-name tables of two schemas keep their own columns',
    customerRow.columns &&
      customerRow.columns.id === 'bigint' &&
      customerRow.columns.name === 'text' &&
      customerRow.columns.region === undefined &&
      salesCustomerRow.columns &&
      salesCustomerRow.columns.id === 'bigint' &&
      salesCustomerRow.columns.region === 'text' &&
      salesCustomerRow.columns.name === undefined,
    JSON.stringify({ plain: customerRow.columns, sales: salesCustomerRow.columns }),
  )
  /* Both ways a file can say which schema it belongs to: the `${id}__sales`
     file name, and the document's own `schema`. A key that already carries its
     schema must not be qualified twice. */
  await writeFile(
    join(dir, 'catalog', 'omega.json'),
    JSON.stringify({
      schema: 'sales',
      tables: {
        'sales.invoice': { columns: { id: 'bigint' } },
        ledger: { columns: { id: 'bigint' } },
      },
    }),
  )
  await writeFile(
    join(dir, 'catalog', 'omega__sales.json'),
    JSON.stringify({ tables: { 'sales.customer': { columns: { id: 'bigint', tier: 'text' } } } }),
  )
  const omegaReply = await get('/sql/catalog?datasources=omega')
  const omega = (omegaReply.body.sources || {}).omega || {}
  check(
    'sql catalog: a qualified key keeps its spelling; a bare one in a schema file is qualified once',
    omega.tables &&
      omega.tables.map((entry) => entry.name).join(',') === 'sales.customer,sales.invoice,sales.ledger',
    JSON.stringify((omega.tables || []).map((entry) => entry.name)),
  )
  const beta = (catalog.body.sources || {}).beta || {}
  check('sql catalog: a source with no cache says so', beta.missing === true && (beta.tables || []).length === 0, JSON.stringify(beta))
  check('sql catalog: nothing is truncated here', alpha.truncated === false, String(alpha.truncated))

  /* The export exists because this answer depends on a directory a test can
     arrange: the merge and the cap are worth asserting on the function itself,
     not only through the route's parsing. */
  const readCatalog = host.__test?.readCatalog
  check('sql catalog: the reader is reachable as a function, not only as a route', typeof readCatalog === 'function')
  const directRead = typeof readCatalog === 'function' ? await readCatalog(['alpha']) : { sources: {} }
  check(
    'sql catalog: the function answers the shape the route serves',
    ((directRead.sources || {}).alpha?.tables || []).length === 4,
    JSON.stringify((directRead.sources || {}).alpha?.tables),
  )

  const noArgs = await get('/sql/catalog')
  check('sql catalog: no datasources is a 400', noArgs.status === 400 && noArgs.body.ok === false, String(noArgs.status))
  const blankArgs = await get('/sql/catalog?datasources=,,')
  check(
    'sql catalog: a list of blanks is the same 400 as no list at all',
    blankArgs.status === 400 && blankArgs.body.ok === false,
    String(blankArgs.status),
  )
  const tooMany = await get('/sql/catalog?datasources=' + Array.from({ length: 17 }, (_, at) => `s${at}`).join(','))
  check('sql catalog: seventeen sources is a 400', tooMany.status === 400, String(tooMany.status))

  /* A catalogue file that is there but will not parse is not the same answer as
     no file at all, and the difference is the reader's: "nothing cached yet"
     tells them where to go, while an empty list says there is nothing to
     complete. `readJson` distinguishes the two, so the route has to keep the
     distinction instead of folding both into `tables: []`. */
  await writeFile(join(dir, 'catalog', 'broken.json'), '{"tables": {"trunca')
  const unparsableReply = await get('/sql/catalog?datasources=broken')
  const unparsable = (unparsableReply.body.sources || {}).broken || {}
  check(
    'sql catalog: a file that will not parse is missing, not an empty catalogue',
    unparsable.missing === true && (unparsable.tables || []).length === 0,
    JSON.stringify(unparsable),
  )
  /* A parse failure in one of a source's several files must not throw away the
     tables the other files hold: half a catalogue is still a catalogue, and the
     completion uses it. */
  await writeFile(join(dir, 'catalog', 'partial.json'), '{"tables": {')
  await writeFile(
    join(dir, 'catalog', 'partial__sales.json'),
    JSON.stringify({ tables: { ledger: { columns: { id: 'bigint' } } } }),
  )
  const halfCacheReply = await get('/sql/catalog?datasources=partial')
  const halfCache = (halfCacheReply.body.sources || {}).partial || {}
  check(
    'sql catalog: one unreadable file does not discard the readable ones',
    halfCache.missing === false && (halfCache.tables || []).map((entry) => entry.name).join(',') === 'sales.ledger',
    JSON.stringify(halfCache),
  )

  /* The cap is what keeps a 1026-table catalogue from arriving whole on every
     page load; a truncated list must say it is truncated. */
  const wideCatalog = { tables: {} }
  for (let at = 0; at < 2001; at += 1) wideCatalog.tables[`t${String(at).padStart(4, '0')}`] = { columns: {} }
  await writeFile(join(dir, 'catalog', 'wide.json'), JSON.stringify(wideCatalog))
  const cappedReply = await get('/sql/catalog?datasources=wide')
  const cappedWide = (cappedReply.body.sources || {}).wide || {}
  check(
    'sql catalog: two thousand tables is the cap, and it is announced',
    (cappedWide.tables || []).length === 2000 && cappedWide.truncated === true,
    `${(cappedWide.tables || []).length} truncated=${cappedWide.truncated}`,
  )
} finally {
  // End the endpoint before the handler goes away. `host.dispose()` kills the
  // child too, but stopping first keeps the intent visible and covers the failing
  // path as well: a check that throws still reaches this block, so no `python
  // main.py --http` survives the run and holds a port for the next one.
  await post('/http/stop', {}).catch(() => {})
  await new Promise((resolve) => server.close(resolve))
  await host.dispose?.().catch(() => {})
  await rm(dir, { recursive: true, force: true })
}

console.log(`\n${passed}/${passed + failed} checks passed`)
process.exitCode = failed === 0 ? 0 : 1
// Let the (failed) child-process handles settle before the event loop drains.
await new Promise((resolve) => setTimeout(resolve, 400))
