/**
 * One call, one audit line — for each of the three entry points.
 *
 *   node dev/audit-entries.test.mjs
 *
 * Spawns the real Python MCP server three ways against a throwaway runtime
 * directory: an outside stdio client (Python owns the line), an HTTP client
 * (the HTTP child owns it), and a DSH-style stdio child (the Host owns it).
 * Each path makes exactly one tool call, and the log must gain exactly one
 * line — no silence, no duplicates.
 *
 * Needs a Python with the server's dependencies — the runtime venv, or whatever
 * the runner provides. Absence is a skip locally and a failure in CI; see
 * dev/python.mjs for why that distinction is not cosmetic.
 */
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { McpClient } from '../src/mcp.js'
import { childEnvironment } from '../src/mcp.js'
import { createBridge, auditRecord } from '../src/tools.js'
import { requireTestPython } from './python.mjs'

const packageDir = dirname(dirname(fileURLToPath(import.meta.url)))
const python = requireTestPython('audit-entries')
const entry = join(packageDir, 'server', 'main.py')

let pass = 0
let fail = 0
let skip = 0
function check(name, condition, detail = '') {
  if (condition) {
    pass += 1
    console.log(`  ok   ${name}`)
  } else {
    fail += 1
    console.log(`  FAIL ${name}${detail ? ` —${detail}` : ''}`)
  }
}

function readLines(dir) {
  const target = join(dir, 'logs', 'audit.jsonl')
  if (!existsSync(target)) return []
  return readFileSync(target, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line))
}

async function main() {
  // 0) The pure builder, before any interpreter is needed. A fan-out is the one
  // call that can leave several databases in different states, and its line used
  // to name no source and no row count at all — `datasource` is null for it, and
  // it carries none of `affectedRows`/`rowCount`/`rows` at the top level. The
  // Python writer (`server/audit.py`, `_sources_of` / `_rows_of`) already reads
  // both out of the payload; these checks hold the JS writer to the same answer.
  const fan = ['shard-a', 'shard-b'];
  const readFanOut = auditRecord(
    'execute_sql_many',
    { sql: 'select id from ledger', datasources: fan },
    Date.now() - 54,
    { parsed: { ok: true, sources: [], merged: { rowCount: 8 } } },
    null,
    'panel',
  );
  check(
    'audit line: a fan-out names its sources',
    JSON.stringify(readFanOut.sources) === JSON.stringify(fan),
    JSON.stringify(readFanOut),
  );
  check('audit line: a fan-out has no single datasource', readFanOut.datasource === null, String(readFanOut.datasource))
  check(
    'audit line: a fan-out records the merged row count',
    readFanOut.rows === 8,
    JSON.stringify({ rows: readFanOut.rows }),
  )

  const writeFanOut = auditRecord(
    'execute_sql_many',
    { sql: 'update ledger set note = 1', datasources: fan },
    Date.now() - 12,
    {
      parsed: {
        ok: true,
        sources: [
          { id: 'shard-a', ok: true, affectedRows: 1 },
          { id: 'shard-b', ok: true, affectedRows: 1 },
        ],
        merged: null,
      },
    },
    null,
    'panel',
  )
  check('audit line: a write fan-out sums the sources it changed', writeFanOut.rows === 2, JSON.stringify({ rows: writeFanOut.rows }))

  const halfWrite = auditRecord(
    'execute_sql_many',
    { sql: 'update ledger set note = 1', datasources: fan },
    Date.now() - 9,
    {
      parsed: {
        ok: false,
        sources: [{ id: 'shard-a', ok: true, affectedRows: 1 }, { id: 'shard-b', ok: false }],
        merged: null,
      },
    },
    null,
    'panel',
  )
  // A partial sum pretending to be a total is worse than no number at all.
  check('audit line: a half-failed write records no total', !('rows' in halfWrite), JSON.stringify(halfWrite))

  const single = auditRecord(
    'execute_sql',
    { datasource: 'shard-a', sql: 'select 1' },
    Date.now() - 3,
    { parsed: { ok: true, rows: [{ a: 1 }] } },
    null,
    'dsh-agent',
  )
  // Absent, not `[]`: `sources: []` would claim the call ran nowhere at all.
  check('audit line: a single-source call has no sources key', !('sources' in single), JSON.stringify(single))
  check('audit line: a single-source read still counts rows', single.rows === 1, JSON.stringify({ rows: single.rows }))

  // A raised error is the one case that used to lose its reason: the message
  // was kept, the `code` beside it was not, so `not_running` and `mcp_error`
  // both arrived as "McpError: ..." and nothing else.
  const coded = Object.assign(new Error('the database MCP server is not running'), { code: 'not_running' });
  const raised = auditRecord('execute_sql', { datasource: 'shard-a', sql: 'select 1' }, Date.now() - 2, null, coded, 'dsh-agent');
  check('audit line: a raised error keeps its code', raised.ok === false && raised.code === 'not_running', JSON.stringify(raised));
  check('audit line: a raised error keeps its sentence', raised.error === 'the database MCP server is not running', String(raised.error));

  // Not a string is not a code. An object or a number there is a malformed
  // error, and writing it would put `[object Object]` in the file.
  const weird = Object.assign(new Error('boom'), { code: 42 });
  check('audit line: a non-string code is not written', !('code' in auditRecord('execute_sql', { sql: 'select 1' }, Date.now(), null, weird, 'dsh-agent')));
  check('audit line: an error without a code adds no code key', !('code' in auditRecord('execute_sql', { sql: 'select 1' }, Date.now(), null, new Error('boom'), 'dsh-agent')));

  // A success has no reason to explain, so it must not gain a code either.
  check('audit line: a successful call carries no code', !('code' in auditRecord('list_tables', { datasource: 'shard-a' }, Date.now(), { parsed: { ok: true } }, null, 'dsh-agent')));

  // The Python writer trims and rejects blanks (`server/audit.py`), so the Host
  // has to apply the same rule or one call gets two different lines. A blank
  // code is the case that matters: it passes a bare truthiness test, and the
  // panel then renders an empty span where a reason should be.
  const blank = Object.assign(new Error('boom'), { code: '   ' });
  check('audit line: a blank code is not written', !('code' in auditRecord('execute_sql', { sql: 'select 1' }, Date.now(), null, blank, 'dsh-agent')));
  const padded = Object.assign(new Error('boom'), { code: ' not_running ' });
  check('audit line: a padded code is trimmed', auditRecord('execute_sql', { sql: 'select 1' }, Date.now(), null, padded, 'dsh-agent').code === 'not_running');

  // A refusal travels as data, and that branch has to hold the same line as the
  // raised one — the same two rules, on the other side of the `if`.
  const payloadLine = (error) => auditRecord('execute_sql', { sql: 'select 1' }, Date.now(), { parsed: { ok: false, error } }, null, 'dsh-agent');
  check('audit line: a payload non-string code is not written', !('code' in payloadLine({ code: { x: 1 }, message: 'nope' })));
  check('audit line: a payload blank code is not written', !('code' in payloadLine({ code: '  ', message: 'nope' })));
  check('audit line: a payload padded code is trimmed', payloadLine({ code: ' db_error ', message: 'nope' }).code === 'db_error');

  // The statement is recorded as it was written — literals included. A line has
  // to be enough to reconstruct the call, which is why the file is documented as
  // a sensitive one; the cap is the only thing applied to it, and both writers
  // apply the same cap.
  const verbatim = auditRecord('execute_sql', { datasource: 'shard-a', sql: "select * from t where phone = '13800138000' and name = 'Ann'" }, Date.now(), { parsed: { ok: true } }, null, 'dsh-agent');
  check(
    'audit line: a statement keeps its literals',
    verbatim.sql === "select * from t where phone = '13800138000' and name = 'Ann'",
    String(verbatim.sql),
  );
  check(
    'audit line: a doubled quote inside a literal is left alone',
    auditRecord('execute_sql', { sql: "select * from t where a = 'it''s'" }, Date.now(), { parsed: { ok: true } }, null, 'dsh-agent').sql === "select * from t where a = 'it''s'",
  );
  check(
    'audit line: a long statement is cut to the same cap the Python writer uses',
    auditRecord('execute_sql', { sql: `select '${'x'.repeat(3000)}'` }, Date.now(), { parsed: { ok: true } }, null, 'dsh-agent').sql.length === 2000,
  );

  // Strict mode already exited inside requireTestPython; without an
  // interpreter outside CI there is nothing to drive, so report the skip the
  // resolver printed and stop.
  if (!python) return

  // One shared runtime dir so all three paths write the same file, but a fresh
  // copy per path: count the delta, not the total.
  const dir = await mkdtemp(join(tmpdir(), 'dbmcp-audit-'))
  const env = (extra) =>
    childEnvironment({
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
      DB_MCP_RUNTIME: dir,
      ...extra,
    })

  try {
    // 1) outside stdio: the Python child writes the line itself.
    let before = readLines(dir).length
    let client = new McpClient({
      command: python,
      args: [entry],
      cwd: join(packageDir, 'server'),
      env: env({ DB_MCP_AUDIT: '1' }),
    })
    await client.start()
    await client.callTool('list_datasources', {})
    await client.stop()
    let lines = readLines(dir)
    check('outside stdio: one line per call', lines.length - before === 1, `delta=${lines.length - before}`)
    check('outside stdio: client comes from the handshake', /^dsh-db-mcp\b/.test(String(lines.at(-1)?.client)), String(lines.at(-1)?.client))

    // A refused call travels back as data (`{"ok": false, ...}`) with the MCP
    // envelope still saying `isError: false`. The line has to say `ok: false`;
    // the Host now applies the same rule, so the two writers agree.
    before = lines.length
    client = new McpClient({
      command: python,
      args: [entry],
      cwd: join(packageDir, 'server'),
      env: env({ DB_MCP_AUDIT: '1' }),
    })
    await client.start()
    const refused = await client.callTool('execute_sql', { datasource: 'ghost', sql: 'select 1' })
    await client.stop()
    lines = readLines(dir)
    check('outside stdio: a refusal still writes one line', lines.length - before === 1, `delta=${lines.length - before}`)
    check(
      'outside stdio: a refusal is recorded as a failure',
      lines.at(-1)?.ok === false,
      JSON.stringify(lines.at(-1)),
    )
    check(
      'outside stdio: the refusal code is lifted out of the payload',
      typeof lines.at(-1)?.code === 'string' && lines.at(-1).code.length > 0,
      JSON.stringify(lines.at(-1)),
    )
    check(
      'outside stdio: the envelope itself claimed success',
      refused?.isError !== true && refused?.parsed?.ok === false,
      JSON.stringify({ isError: refused?.isError, ok: refused?.parsed?.ok }),
    )

    // 2) HTTP-style child: same env the Host gives its HTTP child.
    before = lines.length
    client = new McpClient({
      command: python,
      args: [entry],
      cwd: join(packageDir, 'server'),
      env: env({ DB_MCP_AUDIT: '1' }),
    })
    await client.start()
    await client.callTool('list_datasources', {})
    await client.stop()
    lines = readLines(dir)
    check('HTTP entry: one line per call', lines.length - before === 1, `delta=${lines.length - before}`)

    // 3) DSH-style stdio child: Python is explicitly opted out; the Host records
    // the call itself. Simulate the Host with the same appendAudit contract.
    before = lines.length
    client = new McpClient({
      command: python,
      args: [entry],
      cwd: join(packageDir, 'server'),
      env: env({}),
    })
    await client.start()
    await client.callTool('list_datasources', {})
    await client.stop()
    lines = readLines(dir)
    check('DSH stdio: Python writes no line', lines.length - before === 0, `delta=${lines.length - before}`)

    // 4) The Host's own writer, driven for real: this is the half that used to
    // record a refusal as `ok: true`, because a refusal arrives as data and the
    // MCP envelope's `isError` stays false. The line it builds has to agree with
    // the one Python would have written for the same call.
    const collected = [];
    const specs = new Map();
    const service = {
      register: (spec) => {
        specs.set(spec.name, spec);
        return () => {};
      },
    };
    const bridge = createBridge({
      ctx: { effect: (fn) => fn(), get: () => service, tools: service },
      config: { pythonPath: python },
      packageDir,
      runtimeDir: dir,
      settings: async () => ({ allowWrite: false, disabledTools: [], limits: {} }),
      /* One conversation limited to `shard-a`. `bridge.call` below never reads
         this; only the published tool's `execute` does, which is the path the
         limit is enforced on. */
      scope: async () => ({ sessions: { 'session-a': { ids: ['shard-a'] } } }),
      audit: (entry) => collected.push(entry),
    });
    try {
      const result = await bridge.call('execute_sql', { datasource: 'ghost', sql: 'select 1' }, { client: 'dsh-agent' });
      check('Host writer: the call itself reports the refusal', result.value?.ok === false, JSON.stringify(result.value).slice(0, 120))
      check('Host writer: exactly one line for the call', collected.length === 1, `lines=${collected.length}`)
      check('Host writer: a refusal is recorded as a failure', collected[0]?.ok === false, JSON.stringify(collected[0]))
      check('Host writer: the code comes from the payload', collected[0]?.code === 'user_error', JSON.stringify(collected[0]))
      check(
        'Host writer: the sentence comes from the payload',
        typeof collected[0]?.error === 'string' && collected[0].error.length > 0,
        JSON.stringify(collected[0]),
      )
      check('Host writer: the caller is named', collected[0]?.client === 'dsh-agent', String(collected[0]?.client))
      check('Host writer: nothing reached the shared file', readLines(dir).length === lines.length, `lines=${readLines(dir).length}`)

      // The limit is enforced before the call leaves, so the server never sees
      // it — and the refusal is still the answer the model got. A tab that shows
      // nothing for it cannot tell "never asked" from "asked and told no".
      const refusalSpec = specs.get('mcp__db__execute_sql');
      const refused = await refusalSpec.execute(
        { datasource: 'ghost', sql: 'select 1' },
        { agent: { id: 'session-a' } },
      );
      check(
        'scope refusal: the call is refused with user_error',
        refused?.ok === false && refused?.error?.code === 'user_error',
        JSON.stringify(refused).slice(0, 120),
      );
      check('scope refusal: exactly one more line', collected.length === 2, `lines=${collected.length}`);
      check('scope refusal: the line is a failure', collected[1]?.ok === false, JSON.stringify(collected[1]));
      check('scope refusal: the line carries the code', collected[1]?.code === 'user_error', JSON.stringify(collected[1]));
      check('scope refusal: the line keeps the sentence', typeof collected[1]?.error === 'string' && collected[1].error.length > 0, JSON.stringify(collected[1]));
      check('scope refusal: the line names the caller', collected[1]?.client === 'dsh-agent', String(collected[1]?.client));
      check('scope refusal: the statement shape is kept', collected[1]?.sql === 'select 1', String(collected[1]?.sql));
      check('scope refusal: a refusal reports no row count', !('rows' in collected[1]), JSON.stringify(collected[1]));

      // A fan-out that names one allowed source and one it may not use: still a
      // refusal, still one line, and the line names both sources asked for — the
      // same `sources` an accepted fan-out would carry.
      const fanSpec = specs.get('mcp__db__execute_sql_many');
      await fanSpec.execute(
        { sql: 'select 1', datasources: ['shard-a', 'ghost'] },
        { agent: { id: 'session-a' } },
      );
      check('scope refusal: a mixed fan-out writes one line', collected.length === 3, `lines=${collected.length}`);
      check(
        'scope refusal: the fan-out line names the sources asked for',
        Array.isArray(collected[2]?.sources) && collected[2].sources.join(',') === 'shard-a,ghost',
        JSON.stringify(collected[2]?.sources),
      );
    } finally {
      await bridge.dispose?.().catch(() => {})
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

await main()
console.log(`\n${pass} passed, ${fail} failed${skip ? `, ${skip} skipped` : ''}`)
process.exit(fail === 0 ? 0 : 1)
