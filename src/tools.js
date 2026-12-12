/**
 * Bridges the Python MCP server into DSH tools.
 *
 * The Python process is spawned lazily on first use, its `tools/list` becomes
 * `mcp__db__<name>` on the host `tools` service, and every call is forwarded over
 * MCP. When a datasource changes the bridge can be restarted; tool registrations
 * are disposed and rebuilt around the new process.
 */

import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';

// Same cache-busting marker as host.js, so editing this file takes effect on the
// next `POST /api/reload` without restarting DSH.
const GENERATION = new URL(import.meta.url).searchParams.get('v') || '0';
const { McpClient, McpError, childEnvironment } = await import(new URL(`./mcp.js?v=${GENERATION}`, import.meta.url).href);

export const TOOL_PREFIX = 'mcp__db__';

/* How many source names an audit line keeps. A fan-out over a large registry
   would otherwise paste every identifier into one line; the Python writer caps
   at the same number (`MAX_CONFIRM` in `server/audit.py`). */
const MAX_AUDIT_SOURCES = 20;

/* How much of a statement an audit line keeps. The tail of a huge one says
   nothing the head did not, and the Python writer cuts at the same number
   (`MAX_SQL` in `server/audit.py`). */
const MAX_AUDIT_SQL = 2000;

/**
 * How the panel groups the tools it lists: the order here is the order the page
 * shows, and each entry is one switch.
 *
 * A tool the server offers that no group names is not lost — `toolCatalog()`
 * puts it in a trailing `other` group — but it would then have no label, so add
 * new tools here when adding them to the Python server.
 */
export const TOOL_GROUPS = [
  { id: 'connection', tools: ['test_connection', 'list_datasources'] },
  { id: 'catalog', tools: ['list_tables', 'describe_table', 'get_ddl'] },
  { id: 'query', tools: ['sample_rows', 'execute_sql', 'execute_sql_many', 'explain_query'] },
  {
    id: 'graph',
    tools: [
      'list_edges',
      'propose_relation',
      'discover_relations',
      'mine_relations',
      'feedback_relation',
      'set_relation_condition',
      'delete_edge',
    ],
  },
  { id: 'trace', tools: ['trace_by_key'] },
  { id: 'scenes', tools: ['list_scenes', 'save_scene', 'delete_scene', 'preview_aliases'] },
];

/**
 * The declared groups, in declared order, each with the tools it holds.
 *
 * Tools the server offers that no group names are collected into one trailing
 * `other` group rather than dropped: a tool missing from the page would look
 * like a tool that is gone, and the only way to find it again would be to read
 * the declaration. `count`/`total` are here so the page can say "3 of 5"
 * without counting twice.
 *
 * A pure function on the catalog so the grouping can be tested without a
 * Python child: what matters is that no tool falls out, not what it takes to
 * start one.
 */
export function groupTools(tools, groups = TOOL_GROUPS) {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const seen = new Set();
  const listed = [];
  for (const group of groups) {
    const members = group.tools.map((name) => byName.get(name)).filter(Boolean);
    if (!members.length) continue;
    for (const tool of members) seen.add(tool.name);
    listed.push({
      id: group.id,
      tools: members.map((tool) => tool.name),
      count: members.filter((tool) => tool.enabled !== false).length,
      total: members.length,
    });
  }
  const rest = tools.filter((tool) => !seen.has(tool.name));
  if (rest.length) {
    listed.push({
      id: 'other',
      tools: rest.map((tool) => tool.name),
      count: rest.filter((tool) => tool.enabled !== false).length,
      total: rest.length,
    });
  }
  return listed;
}

/** Path the streamable-HTTP transport answers on; kept in one place. */
const HTTP_PATH = '/dsh-db-mcp';

/**
 * The MCP call budget, in milliseconds, when no statement limit has been set.
 *
 * This is the deadline the caller actually feels: it aborts the JSON-RPC call
 * whether or not the database ever cancels the statement underneath it. It has
 * to follow the statement limit from the panel, because a 12.6M-row index build
 * that the user deliberately allowed to run for ten minutes would otherwise
 * still die at one — on the transport, not in the database, where the message
 * ("tool call timed out") says nothing about the real cause.
 */
const TOOL_TIMEOUT_MS = 60_000;

/**
 * Room on top of the statement limit for the call to travel.
 *
 * The database kills the statement at `statementTimeoutMs` and the answer then
 * has to come back through the child process. A budget exactly equal to the
 * limit would abort the call in the same instant the database gives up, so the
 * caller would see a transport timeout instead of the server's own explanation
 * of which limit fired and how to raise it.
 */
const TOOL_TIMEOUT_MARGIN_MS = 15_000;

/** Candidate interpreters, most specific first. */
export function pythonCandidates(config, runtimeDir) {
  const list = [];
  if (config.pythonPath) list.push(config.pythonPath);
  list.push(join(runtimeDir, '.venv', 'Scripts', 'python.exe')); // Windows venv
  list.push(join(runtimeDir, '.venv', 'bin', 'python')); // POSIX venv
  list.push('python');
  list.push('python3');
  return list.filter((entry, index) => entry && list.indexOf(entry) === index);
}

export function serverEntry(packageDir) {
  return join(packageDir, 'server', 'main.py');
}

/** Render the answer of the session-scope tool. */
export function renderScope(value) {
  if (!value || typeof value !== 'object') return String(value);
  if (value.ok === false && value.error) return `error [${value.error.code || 'error'}]: ${value.error.message || 'unknown error'}`;
  if (value.all === true) return 'this conversation may use every data source';
  const ids = Array.isArray(value.datasources) ? value.datasources : [];
  if (ids.length === 0) return 'this conversation may use every data source';
  return `this conversation may only use: ${ids.join(', ')}`;
}

/**
 * A table as the reader has to see it: `sales.customer` when the source keeps
 * schemas, plain `customer` when it does not.
 *
 * On a multi-schema source the bare name is ambiguous — `customer` exists in
 * `sales` and in `archive` at once — so a rendered walk that dropped the schema
 * would read as if one table were the other. A single-schema answer keeps its
 * old shape, because `public.` in front of every line is noise nobody asked for.
 */
function spell(schema, table) {
  const name = table == null ? '' : String(table);
  const owner = schema == null ? '' : String(schema);
  return owner ? `${owner}.${name}` : name;
}

/** One join end as `schema.table.column`, or `table.column` without a schema. */
function spellColumn(endpoint) {
  const end = endpoint || {};
  return `${spell(end.schema, end.table)}.${end.column == null ? '' : end.column}`;
}

/**
 * Render a trace as a walk: one line per step, with the branch that stopped.
 * The value itself is never printed — it may be personal data and the caller
 * already knows what it searched for.
 */
function renderTrace(value) {
  const entry = value.entry || {}
  const summary = value.summary || {}
  const steps = Array.isArray(value.steps) ? value.steps : []
  const head = []
  const where = entry.table ? spellColumn(entry) : 'no entry point'
  head.push(`trace ${where} — ${summary.tablesHit || 0} table(s) hit in ${value.elapsedMs || 0}ms`)
  const lines = steps.map((step) => {
    const edge = step.edge || {}
    const notes = []
    if (edge.source) notes.push(edge.source)
    if (edge.status) notes.push(edge.status)
    const when = step.condition && step.condition.extra ? `  where ${step.condition.extra}` : ''
    // A step that raised and a step that read nothing are different answers:
    // `0 row(s)` for a failed read would say the chain was followed and broke,
    // when in fact the table was never read at all.
    const failed = step.status === 'error'
    const count = failed
      ? `failed — ${step.failure || 'the query raised'}`
      : step.status === 'empty'
      ? '0 rows — the chain stops here'
      : `${step.rows} row(s)`
    if (failed) notes.push(step.timedOut ? 'timed out' : 'not read')
    else if (step.status === 'empty') notes.push('broken')
    if (step.truncated) notes.push('truncated')
    const fanout = typeof step.fanout === 'number' ? `  fanout ${step.fanout}` : ''
    const label = notes.filter(Boolean).join(' · ')
    const column = step.condition ? `.${step.condition.column}` : ''
    const line = `${step.index}. ${spell(step.schema, step.table)}${column}  ${count}${label ? `  [${label}]` : ''}${fanout}${when}`
    return line
  })
  // The traced key itself never goes into the text: only the column names do.
  // An agent reading this should see the shape of the walk and its decisions,
  // not the customer's order number or amount.
  const traced = String(value.value == null ? '' : value.value)

  // A scene read is a business story, not a list of SQL steps. Say which stage
  // each table fills, how it was found, and what it read — but never a sample
  // cell equal to the key the reader typed.
  const stages = value.stages || {}
  const stageRows = Array.isArray(stages.rows) ? stages.rows : []
  if (stageRows.length) {
    lines.push('')
    lines.push(`stages (${stages.scene || 'scene'}, business order):`)
    for (const row of stageRows) {
      const locate = row.locate || 'edge'
      const count = row.pendingConfirm
        ? 'pending approval'
        : row.incomplete
        ? 'unfinished (timed out)'
        : row.missed
        ? 'not found'
        : `${row.found || 0} row(s)`
      const notes = []
      if (row.status !== undefined && row.status !== null && row.status !== '') notes.push(String(row.status))
      if (row.amount !== undefined && row.amount !== null) notes.push(`amount ${row.amount}`)
      if (row.time !== undefined && row.time !== null) notes.push(`at ${row.time}`)
      notes.push(`by ${locate}`)
      lines.push(`  ${row.stage || row.table}: ${count}  [${notes.join(' · ')}]`)
      const sample = row.sample || {}
      const cells = (Array.isArray(sample.rows) && sample.rows[0]) || []
      const shown = cells
        .filter((cell) => String(cell == null ? '' : cell) !== traced)
        .slice(0, 4)
        .map((cell) => String(cell == null ? 'NULL' : cell))
      if (shown.length) lines.push(`    sample: ${shown.join(' | ')}`)
    }
  }
  const weak = Array.isArray(stages.weak) ? stages.weak : []
  if (weak.length) {
    lines.push('weak matches (shown, never walked):')
    for (const row of weak) {
      lines.push(`  ${row.stage || row.table}: ${row.found || 0} row(s) — ${row.matchRule || 'loose match'}${row.inTruncated ? '  [value list truncated]' : ''}`)
    }
  }
  const other = Array.isArray(stages.other) ? stages.other : []
  if (other.length) {
    lines.push(`other tables reached: ${other.map((row) => row.table).join(', ')}`)
  }

  // A refused scan is a decision the reader has to make. Its id is a query id
  // (alias:/weak:), NOT a relation edge — never offer it for feedback_relation.
  const confirmTargets = Array.isArray(value.confirmTargets) ? value.confirmTargets : []
  if (confirmTargets.length) {
    lines.push('refused scans (tick to approve, then re-run):')
    for (const item of confirmTargets) {
      const rows = typeof item.rowEstimate === 'number' ? ` (~${item.rowEstimate} rows)` : ''
      lines.push(`  ${item.table}.${item.column} [${item.edge}]: ${item.reason || 'expensive scan'}${rows}`)
    }
  }
  const outside = Array.isArray(value.outside) ? value.outside : []
  if (outside.length) {
    lines.push(
      `outside the scene (not walked): ${outside
        .map((item) => spell(item.schema, item.table))
        .join(', ')}`
    )
  }

  const tail = []
  const pending = Array.isArray(value.pending) ? value.pending : []
  for (const item of pending) {
    const edge = item.edge || {}
    tail.push(`pending: ${spellColumn(edge.from)} -> ${spellColumn(edge.to)} was not followed (${item.reason || 'not confirmed'})`)
  }
  for (const warning of value.warnings || []) {
    tail.push(`warning [${warning.code}]: ${warning.message}`)
  }
  for (const stopped of value.stoppedAt || []) {
    tail.push(`stopped at ${stopped.table}: ${stopped.reason}`)
  }
  return [...head, ...lines, ...tail].join('\n')
}

/**
 * A result set as text. Extracted because a merged table is still a table: the
 * fan-out and `execute_sql` must not drift into two dialects of the same answer.
 */
function tableText(columns, rows) {
  const head = columns.join(' | ');
  const body = rows
    .slice(0, 50)
    .map((row) => row.map((cell) => (cell === null ? 'NULL' : String(cell))).join(' | '))
    .join('\n');
  const more = rows.length > 50 ? `\n… ${rows.length - 50} more row(s)` : '';
  return `${head}\n${'-'.repeat(Math.min(head.length, 120))}\n${body}${more}`;
}

/** Render one MCP tool result as readable text. */
export function renderResult(value) {
  if (!value || typeof value !== 'object') return typeof value === 'string' ? value : JSON.stringify(value);
  if (value.ok === false && value.error) {
    const { code = 'error', message = 'unknown error', hint } = value.error;
    return `error [${code}]: ${message}${hint ? `\n${hint}` : ''}`;
  }
  /* One statement across several sources. This has to be answered before the
     `columns && rows` branch below: that branch is still true here (every source
     carries its own), and it would render the fan-out as one table of whichever
     source it reached first — hiding the other sources entirely. */
  if (Array.isArray(value.sources)) {
    const lines = [];
    if (typeof value.sql === 'string' && value.sql) lines.push(value.sql, '');
    for (const source of value.sources) {
      const id = (source.datasource && source.datasource.id) || '(unnamed source)';
      if (source.ok === false) {
        const { code = 'error', message = 'unknown error' } = source.error || {};
        lines.push(`${id} — failed: ${code}: ${message}`);
      } else if (typeof source.affectedRows === 'number') {
        lines.push(`${id} — ${source.affectedRows} row(s) affected, ${source.elapsedMs}ms`);
      } else {
        const note = source.truncated ? ' (truncated)' : '';
        lines.push(`${id} — ${source.rowCount} row(s), ${source.elapsedMs}ms${note}`);
      }
    }
    /* A change that landed on some sources and not others is the one fan-out
       outcome a reader must not have to reconstruct from the per-source lines. */
    if (value.changed && value.partial) {
      const missing = Array.isArray(value.failed) ? value.failed.length : 0;
      const total = value.sources.length;
      lines.push('', `half-applied: ${missing} of ${total} source(s) did not apply the change`);
    }
    const merged = value.merged;
    if (merged && Array.isArray(merged.columns) && Array.isArray(merged.rows)) {
      lines.push('', `merged rows: ${merged.rowCount}`);
      const order = Array.isArray(merged.order) ? merged.order : [];
      if (order.length) lines.push(`sorted by: ${order.join(', ')}`);
      /* `partial` means the table is not the whole answer — a source failed, or
         one was cut at `max_rows`. It says nothing about ordering, and the
         panel shows the same flag as a plain `partial` pill, so the text uses
         the panel's word rather than inventing a second meaning for it. */
      if (merged.partial) lines.push('partial: not every source answered, or a source was cut short');
      lines.push(tableText(merged.columns, merged.rows));
      if (merged.truncated) lines.push(`truncated at ${merged.rowCount} row(s)`);
    } else if (value.mergeSkipped) {
      lines.push('', `no merged table: ${value.mergeSkipped}`);
    }
    lines.push('', `(${value.sources.length} source(s), ${value.elapsedMs}ms)`);
    return lines.join('\n');
  }
  if (Array.isArray(value.columns) && Array.isArray(value.rows)) {
    if (typeof value.affectedRows === 'number' && value.columns.length === 0) {
      return `ok: ${value.affectedRows} row(s) affected, ${value.elapsedMs}ms`;
    }
    const note = value.truncated ? `\ntruncated at ${value.rowCount} row(s)` : '';
    return `${tableText(value.columns, value.rows)}${note}\n(${value.rowCount} row(s), ${value.elapsedMs}ms)`;
  }
  if (Array.isArray(value.tables)) {
    const lines = value.tables.map((table) => `${table.schema ? `${table.schema}.` : ''}${table.name}  [${table.type}]`);
    const more = value.truncated ? `\n… truncated (${value.total} total)` : '';
    return lines.join('\n') + more || 'no tables';
  }
  if (Array.isArray(value.datasources)) {
    return (
      value.datasources
        .map((source) => `${source.id}  ${source.kind}  ${source.target}${source.readOnly ? '  [read-only]' : ''}`)
        .join('\n') || 'no datasources configured'
    );
  }
  if (Array.isArray(value.scenes)) {
    if (!value.scenes.length) {
      return 'no scenes for this source — save one from the panel, or trace the whole graph';
    }
    const lines = [`${value.total ?? value.scenes.length} scene(s)`];
    for (const scene of value.scenes) {
      const tables = scene.tables || [];
      lines.push('');
      lines.push(`${scene.name}  — ${scene.tableCount ?? tables.length} table(s)${scene.note ? `  (${scene.note})` : ''}`);
      lines.push(`  tables: ${tables.join(', ')}`);
      const edges = scene.edges || [];
      lines.push(edges.length ? '  confirmed joins:' : '  no confirmed join between its members yet');
      for (const edge of edges) {
        lines.push(`    ${spellColumn(edge.from)} -> ${spellColumn(edge.to)}  [${edge.status}]`);
      }
      const isolated = scene.isolated || [];
      if (isolated.length) lines.push(`  no join reaches: ${isolated.join(', ')}`);
      const stages = (scene.stages || []).map(
        (s) => `${s.name} (${spell(s.schema, s.table)}, ${s.locate || 'edge'})`
      );
      if (stages.length) lines.push(`  stages: ${stages.join(', ')}`);
      const aliases = scene.aliases || {};
      const aliasNames = Object.keys(aliases);
      if (aliasNames.length) {
        for (const name of aliasNames) {
          const cols = (aliases[name] || []).map((c) => spellColumn(c)).join(', ');
          lines.push(`  business key ${name}${scene.inputAlias === name ? ' [input]' : ''}: ${cols}`);
        }
      }
      const weakMatch = scene.weakMatch || [];
      if (weakMatch.length) {
        for (const w of weakMatch) {
          lines.push(`  weak link: ${w.fromStage}.${w.fromColumn} -> ${w.toColumn} (${w.op || 'eq'}${w.op === 'within_minutes' ? ` ${w.minutes || 60}m` : ''})`);
        }
      }
      const costly = scene.costly || [];
      if (costly.length) {
        for (const c of costly) {
          lines.push(`  costly join: ${spell(c.schema, c.table)}.${c.column}${typeof c.rowEstimate === 'number' ? ` (~${c.rowEstimate} rows)` : ''}${c.reason ? ` — ${c.reason}` : ''}`);
        }
      }
    }
    lines.push('');
    lines.push('pass the scene name as `scene` to trace_by_key to walk only these tables');
    return lines.join('\n');
  }
  if (typeof value.ddl === 'string' && value.ddl.trim()) {
    return value.ddl.trim();
  }
  if (Array.isArray(value.columns) && value.table) {
    const lines = value.columns.map((column) => {
      const notes = [
        column.primaryKey ? 'PK' : '',
        column.nullable ? '' : 'NOT NULL',
        column.comment ? `-- ${column.comment}` : '',
      ].filter(Boolean);
      return `${column.name}  ${column.type}${notes.length ? `  ${notes.join('  ')}` : ''}`;
    });
    const head = [`${value.schema ? `${value.schema}.` : ''}${value.table}`];
    if (value.comment) head.push(`-- ${value.comment}`);
    if (typeof value.rowEstimate === 'number') head.push(`~${value.rowEstimate} row(s) (estimate)`);
    if (Array.isArray(value.primaryKey) && value.primaryKey.length) {
      head.push(`primary key (${value.primaryKey.join(', ')})`);
    }
    const indexes = (value.indexes || [])
      .filter((index) => index && index.name)
      .map((index) => `  ${index.name}${index.unique ? ' unique' : ''} (${(index.columns || []).join(', ')})`);
    if (indexes.length) head.push('indexes:', ...indexes);
    return `${head.join('\n')}\n${lines.join('\n')}`;
  }
  if (value.edge && value.previousStatus) {
    const edge = value.edge
    const stats = edge.stats || {}
    const notes = [`${edge.source} · ${value.previousStatus} -> ${edge.status}`]
    if (stats.confirmCount) notes.push(`${stats.confirmCount} confirmed`)
    if (stats.rejectCount) notes.push(`${stats.rejectCount} rejected`)
    if (typeof stats.avgFanout === 'number') notes.push(`fanout ${stats.avgFanout}`)
    const last = stats.lastFailure
    const why = last ? `\nlast failure: ${last.verdict}${last.reason ? ` (${last.reason})` : ''}` : ''
    return `${spellColumn(edge.from)} -> ${spellColumn(edge.to)}  [${notes.join(' · ')}]${why}`
  }
  if (value.edge && !Array.isArray(value.edges)) {
    const edge = value.edge
    const stats = edge.stats || {}
    const notes = [edge.source, edge.status]
    if (stats.confirmCount) notes.push(`${stats.confirmCount} confirmed`)
    if (typeof stats.avgFanout === 'number') notes.push(`fanout ${stats.avgFanout}`)
    /* A fresh edge is pending, so the very next thing the caller wants is
       feedback_relation — which takes this id. */
    if (edge.id) notes.push(edge.id)
    const condition = edge.condition ? `  when ${edge.condition}` : ''
    const headline = `${spellColumn(edge.from)} -> ${spellColumn(edge.to)}  [${notes.filter(Boolean).join(' · ')}]${condition}`
    const changes = []
    if (value.created) changes.push('new edge — it starts out pending')
    if (value.reopened) changes.push('reopened — the earlier verdict was dropped')
    if (value.changed === true) changes.push(edge.condition ? 'condition set' : 'condition cleared')
    if (value.changed === false) changes.push('nothing changed')
    /* `cost` is the one thing worth knowing before confirming a join: an
       unindexed column on a big table is why the next trace will stop and ask. */
    const cost = value.cost || {}
    if (cost.indexed === false) {
      changes.push(
        `the referenced column has no index${typeof cost.rowEstimate === 'number' ? `, on a table of ~${cost.rowEstimate} row(s)` : ''} — the trace will ask before it scans`,
      )
    } else if (cost.indexed === true && typeof cost.rowEstimate === 'number') {
      changes.push(`the referenced column is indexed (~${cost.rowEstimate} row(s))`)
    }
    return [headline, ...changes].join('\n')
  }
  if (typeof value.mined === 'number' && Array.isArray(value.ambiguous)) {
    const imported = value.imported || 0
    const skipped = value.skipped || 0
    const head = `mined ${value.mined} join(s) from the audit log — ${imported} new, ${skipped} already known`
    const lines = [head]
    if (!value.mined) {
      lines.push('the log holds no statement that joined two tables for this source')
      return lines.join('\n')
    }
    const tally = ['pending', 'confirmed', 'trusted', 'stale', 'rejected']
      .filter((status) => value.counts && value.counts[status])
      .map((status) => `${value.counts[status]} ${status}`)
    if (tally.length) lines.push(`graph now: ${tally.join(', ')}`)
    if (value.ambiguous.length) {
      lines.push('could not tell which side is the parent:')
      for (const item of value.ambiguous.slice(0, 10)) {
        lines.push(`  ${spellColumn(item.left)} = ${spellColumn(item.right)}  (${item.reason})`)
      }
      if (value.ambiguous.length > 10) lines.push(`  … ${value.ambiguous.length - 10} more`)
      lines.push('propose_relation records the direction you know')
    }
    return lines.join('\n')
  }
  if (value.deleted && value.counts) {
    const edge = value.deleted
    const tally = ['pending', 'confirmed', 'trusted', 'stale', 'rejected']
      .filter((status) => value.counts[status])
      .map((status) => `${value.counts[status]} ${status}`)
    const left = tally.length ? `${tally.join(', ')} left` : 'the graph is empty now'
    return `removed ${spellColumn(edge.from)} -> ${spellColumn(edge.to)}  (${left})`
  }
  if (Array.isArray(value.edges) && value.counts) {
    const counts = value.counts || {}
    const tally = ['pending', 'confirmed', 'trusted', 'stale', 'rejected']
      .filter((status) => counts[status])
      .map((status) => `${counts[status]} ${status}`)
    if (!value.edges.length) {
      const none = tally.length ? `no edges match — ${tally.join(', ')}` : 'no relations recorded yet'
      return `${none}\ncall discover_relations to import the declared foreign keys`
    }
    const lines = value.edges.map((edge) => {
      const stats = edge.stats || {}
      const notes = [edge.source, edge.status]
      if (stats.confirmCount) notes.push(`${stats.confirmCount} confirmed`)
      if (typeof stats.avgFanout === 'number') notes.push(`fanout ${stats.avgFanout}`)
      /* The id is what feedback_relation, delete_edge and set_relation_condition
         take; without it on the line the only place it surfaced was the error a
         wrong guess produced, so a caller had to fail first to learn it. */
      if (edge.id) notes.push(edge.id)
      const condition = edge.condition ? `  when ${edge.condition}` : ''
      /* `note` is where a caller records the evidence a join came from — a
         `file:line`, a class name — and `places` is what a scan used to fill.
         Reading the graph back without them hides why an edge is there. */
      const why = edge.note ? `\n    ${edge.note}` : ''
      const places = Array.isArray(edge.places) ? edge.places.filter(Boolean) : []
      const seen = places.length ? `\n    seen at ${places.slice(0, 5).join(', ')}` : ''
      return `${spellColumn(edge.from)} -> ${spellColumn(edge.to)}  [${notes.filter(Boolean).join(' · ')}]${condition}${why}${seen}`
    })
    const head = tally.length ? [`edges — ${tally.join(', ')}`] : []
    const more = value.truncated ? `\n… truncated (${value.total} total)` : ''
    return [...head, ...lines].join('\n') + more
  }
  if (Array.isArray(value.steps) && value.summary && value.entry) {
    return renderTrace(value)
  }
  return JSON.stringify(value, null, 2)
}

/**
 * MCP emits `anyOf: [{type:'string'}, {type:'null'}]` plus `default: null` and a
 * `title` for every optional argument. That is valid JSON Schema but noisy for the
 * model, so each property is reduced to its real branch before registration.
 */
function simplifyProperty(property) {
  if (!property || typeof property !== 'object') return property;
  const { title: _title, default: _default, ...rest } = property;
  if (Array.isArray(rest.anyOf)) {
    const branch = rest.anyOf.find((item) => item && item.type && item.type !== 'null') ?? { type: 'string' };
    const merged = { ...branch };
    if (rest.description) merged.description = rest.description;
    return simplifyProperty(merged);
  }
  if (Array.isArray(rest.oneOf)) {
    const branch = rest.oneOf.find((item) => item && item.type && item.type !== 'null') ?? { type: 'string' };
    const merged = { ...branch };
    if (rest.description) merged.description = rest.description;
    return simplifyProperty(merged);
  }
  if (rest.type === 'array' && rest.items) rest.items = simplifyProperty(rest.items);
  return rest;
}

function safeParameters(inputSchema) {
  const schema = inputSchema && typeof inputSchema === 'object' ? inputSchema : {};
  const source = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
  const properties = {};
  for (const [key, value] of Object.entries(source)) properties[key] = simplifyProperty(value);
  const parameters = { type: 'object', properties, additionalProperties: schema.additionalProperties === true };
  if (Array.isArray(schema.required) && schema.required.length > 0) {
    parameters.required = schema.required.filter((name) => Object.prototype.hasOwnProperty.call(properties, name));
  }
  return parameters;
}

/**
 * The schema the agent sees for one tool.
 *
 * `test_connection` carries `manual` for the panel's Test button, and the panel
 * is not an agent: it reaches this bridge through `callTool`, which passes the
 * flag through untouched. Nothing good comes of advertising it here — a model
 * that sent `manual: true` would be asking to skip a retry window it has no
 * business knowing about — so it is dropped from the published parameters too,
 * not just from the arguments (see `withoutManualPress`).
 */
function agentParameters(tool, parameters) {
  if (tool.name !== 'test_connection') return parameters;
  if (!parameters.properties || !parameters.properties.manual) return parameters;
  const { manual, ...properties } = parameters.properties;
  void manual;
  const next = { ...parameters, properties };
  if (Array.isArray(next.required)) next.required = next.required.filter((name) => name !== 'manual');
  return next;
}

/**
 * Whether one call counts as a success in the audit log.
 *
 * A tool reports a failure two ways: by raising (the Host catches it and passes
 * `error`) or by returning `{"ok": false, "error": {...}}` as ordinary data.
 * The second shape is what a refused write looks like, and the MCP envelope's
 * own `isError` stays false for it, so the payload has to be consulted — the
 * Python writer in `server/audit.py` reads it the same way, and both writers
 * must agree or the same call would be logged two different ways depending on
 * who spawned the server.
 */
export function auditOk(outcome, error) {
  if (error) return false;
  if (outcome && outcome.isError === true) return false;
  const parsed = outcome && outcome.parsed;
  if (parsed && typeof parsed === 'object' && parsed.ok === false) return false;
  return true;
}

/**
 * The sources a fan-out named, or `null` when the call named one at most.
 *
 * A fan-out names `datasources`, not `datasource`, so its line would otherwise
 * name no source at all — for the one call that can leave several databases in
 * different states. The Python writer (`server/audit.py`, `_sources_of`) reads
 * it the same way: real strings only, trimmed, in the given order, capped, and
 * an empty result omits the key rather than writing `[]` — `sources: []` would
 * claim the call ran nowhere.
 */
function auditSources(call) {
  const named = call && typeof call === 'object' && Array.isArray(call.datasources) ? call.datasources : null;
  if (!named) return null;
  // Only real strings: a number or a dict in the list is a malformed call, and
  // the log should not paint it as a source name.
  const names = named.filter((item) => typeof item === 'string').map((item) => item.trim()).filter(Boolean);
  if (!names.length) return null;
  return names.slice(0, MAX_AUDIT_SOURCES);
}

/**
 * How many rows a fan-out moved, for the audit line — or `undefined` when the
 * answer does not say.
 *
 * A fan-out has none of `affectedRows`, `rowCount` or `rows` at the top level:
 * its counts live in the merged table or in each source's own answer. Kept
 * beside the single-source computation rather than folded into it, because the
 * fallbacks are in a different place rather than merely later in the same one.
 */
/**
 * One `code` value, or nothing — the rule both writers follow.
 *
 * The Python writer (`server/audit.py`, `entry`) accepts a `code` only when it
 * is a string with something in it after trimming. The Host has to apply the
 * same rule or the same call would be logged one way or the other depending on
 * which process spawned the server, which is the one thing the two writers
 * exist to avoid. A number or an object there is a malformed error, not a
 * reason: writing it would put `[object Object]` in the file. A blank one is
 * worse than an absent one — it passes a truthiness test and the panel then
 * renders an empty span where the reason should be.
 */
function auditCode(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * A statement, as it was written, cut to the cap.
 *
 * Recorded verbatim rather than reduced to its shape: a line has to be enough to
 * reconstruct the call, and the values in a predicate are often the part someone
 * goes looking for afterwards. That is why the file is documented as a sensitive
 * one. The Python writer applies the same cap (`audit_sql` in
 * `server/audit.py`), so the same call reads the same from either side.
 */
function auditSql(sql) {
  return String(sql).slice(0, MAX_AUDIT_SQL);
}

function fanOutRows(parsed) {
  if (!parsed || typeof parsed !== 'object') return undefined;
  const merged = parsed.merged;
  if (merged && typeof merged === 'object' && typeof merged.rowCount === 'number') return merged.rowCount;
  const sources = parsed.sources;
  if (!Array.isArray(sources) || !sources.length) return undefined;
  let total = 0;
  for (const item of sources) {
    const affected = item && typeof item === 'object' ? item.affectedRows : undefined;
    // The sum only when *every* source reported one: a partial sum pretending to
    // be a total is worse than no number at all.
    if (typeof affected !== 'number') return undefined;
    total += affected;
  }
  return total;
}

/**
 * Build one audit line. Pure: no I/O, so a test can check the shape without a
 * server — the same split `server/audit.py` makes, so the two writers can be
 * read side by side.
 */
export function auditRecord(name, args, startedAt, outcome, error, client) {
  const call = args && typeof args === 'object' ? args : {};
  const entry = {
    at: new Date().toISOString(),
    tool: `${TOOL_PREFIX}${name}`,
    datasource: typeof call.datasource === 'string' ? call.datasource : null,
    ok: auditOk(outcome, error),
    ms: Date.now() - startedAt,
    // Who ran this: the agent over stdio, or the panel's own `/mcp/call` route.
    // An outside client never reaches the Host — the Python child logs it and
    // names the client from the MCP handshake.
    client: client || 'dsh-agent',
  };
  // Beside `datasource`, where the Python writer keeps it: a reader compares the
  // two, and a fan-out's line `datasource: null` is only honest next to the list
  // of sources the call actually named.
  const sources = auditSources(call);
  if (sources) entry.sources = sources;
  if (typeof call.sql === 'string') entry.sql = auditSql(call.sql);
  if (typeof call.table === 'string') entry.table = call.table;
  if (error) {
    entry.error = String((error && error.message) || error);
    /* A raised error names its own reason when it carries one — `McpError` does
       (`not_running`, `timeout`, `mcp_error`). Without it every raised failure
       reads the same in the tab. `auditCode` is the same rule the Python writer
       applies: a real, non-blank string or nothing at all. */
    const code = auditCode(error.code);
    if (code) entry.code = code;
  } else {
    const parsed = outcome && outcome.parsed;
    // A write reports how many rows it touched; a read reports how many came back.
    let rows = parsed && (parsed.affectedRows ?? parsed.rowCount ?? (Array.isArray(parsed.rows) ? parsed.rows.length : undefined));
    if (typeof rows !== 'number') rows = fanOutRows(parsed);
    if (typeof rows === 'number') entry.rows = rows;
    // A refusal travels as data, so the code and the sentence live in the
    // payload — the same fields the Python writer lifts out of it, under the
    // same `code` rule the raised branch above just applied.
    const failure = parsed && parsed.error;
    if (failure && typeof failure === 'object') {
      const code = auditCode(failure.code);
      if (code) entry.code = code;
      if (failure.message) entry.error = String(failure.message);
    }
  }
  return entry;
}

/**
 * Drop `manual` from a call an agent made.
 *
 * The same stdio child serves two callers: the panel's Test button, meaning "a
 * person is asking now, so skip the retry window", and the agent, which is not a
 * person and has no business skipping it. The Python child cannot tell them apart
 * — it only knows the Host started it — so the distinction has to be made here,
 * where the caller is known. `execute` is the agent's only way in; the panel
 * reaches the same tool through `callTool`, which is untouched.
 */
export function withoutManualPress(name, args) {
  if (name !== 'test_connection') return args;
  if (!args || typeof args !== 'object' || !('manual' in args)) return args;
  const { manual, ...rest } = args;
  void manual;
  return rest;
}

/**
 * A refusal for a conversation pinned to a subset of the panel's sources. Kept
 * beside `applyScope` and module level like it, so the policy this plugin
 * enforces can be read and tested without standing up a whole bridge.
 */
function scopeError(allowed, detail) {
  return {
    ok: false,
    error: {
      code: 'user_error',
      message: `this conversation may only use: ${allowed.join(', ')}${detail ? ` — ${detail}` : ''}`,
    },
  };
}

/**
 * Rewrite the target of a call so it can only name an allowed source.
 *
 * The rule lives here rather than in the server because only the Host knows
 * which conversation is asking: the Python child serves one caller at a time and
 * cannot tell two sessions apart. It is exported for the same reason it was
 * hoisted out of `createBridge` — a policy that a wrong identifier can slip past
 * deserves a direct test, not a test through a stub bridge.
 */
export function applyScope(allowed, toolName, call) {
  if (!allowed) return { args: call };
  if (toolName === 'list_datasources') return { args: call };
  /* The fan-out names its sources as a list, so the check is per element: one
     borrowed identifier is enough to refuse the whole call, and the message has
     to name it — the same sentence the single-source path produces below. */
  if (toolName === 'execute_sql_many') {
    /* An identifier that is not a string is refused, not dropped. Dropping it is
       worse than refusing: `[123, '']` used to filter down to an empty list and
       then take the nameless branch below, so a call nobody could read ran on
       every allowed source. */
    const raw = Array.isArray(call.datasources) ? call.datasources : [];
    const outside = raw.find((id) => typeof id !== 'string');
    if (outside !== undefined) {
      return { error: scopeError(allowed, 'the `datasources` argument takes source identifiers') };
    }
    const named = raw.map((id) => id.trim()).filter(Boolean);
    const { group, ...rest } = call;
    if (!named.length) {
      /* Naming nothing is not "the conversation's default set": a fan-out that
         runs on sources nobody named is the widest run this tool has, and a
         scope exists to narrow. The sentence is the group branch's, because both
         mean the same thing — the caller has to say which sources it means. A
         group is a panel-side set the conversation was never granted either, so
         it cannot be resolved here. */
      return { error: scopeError(allowed, 'name the sources explicitly with the `datasources` argument') };
    }
    const unwanted = named.find((id) => !allowed.includes(id));
    if (unwanted) return { error: scopeError(allowed, `${unwanted} is out of scope`) };
    /* An approved list already says which sources to use, so a group riding
       along is dropped rather than sent on to resolve against sources nobody
       approved. The identifiers go out trimmed — they were validated that way. */
    return { args: { ...rest, datasources: named } };
  }
  const requested = typeof call.datasource === 'string' ? call.datasource.trim() : '';
  if (!requested) {
    if (toolName === 'test_connection') {
      return { error: scopeError(allowed, 'pass one of those identifiers instead of an inline connection') };
    }
    if (allowed.length === 1) return { args: { ...call, datasource: allowed[0] } };
    return { error: scopeError(allowed, 'name one of them with the `datasource` argument') };
  }
  if (!allowed.includes(requested)) return { error: scopeError(allowed, `${requested} is out of scope`) };
  return { args: call };
}

/**
 * @param {object} options
 * @param {any} options.ctx host context (needs `tools` and `logger`/`console`)
 * @param {object} options.config plugin config
 * @param {string} options.packageDir plugin package root (holds `server/`)
 * @param {string} options.runtimeDir data directory (holds `.venv`, registry)
 */
export function createBridge({
  ctx,
  config = {},
  packageDir,
  runtimeDir,
  log = () => {},
  settings = null,
  audit = null,
  scope = null,
  setScope = null,
  /* Standalone mode (`dsh-db-mcp ui`) has no host `tools` service at all: there
     is no agent to publish to. Publishing is then skipped outright instead of
     throwing `no_tools_service`, and the panel still gets the full catalog
     through `toolCatalog()`, which reads `catalog` and not the registry. */
  publish: publishTools = true,
}) {
  let client = null;
  let starting = null;
  let disposers = [];
  // Names of the tools currently published for this bridge instance.
  let registeredNames = [];
  // Bumped by restart()/dispose(): an in-flight boot started under an older epoch
  // must not register its tools into a host that is already being torn down.
  let bootEpoch = 0;
  let state = { phase: 'idle', error: null, tools: [], serverInfo: null, startedAt: null };
  /** Tool names the user switched off in the panel; kept out of the registry. */
  let disabledTools = [];
  /** Everything the Python server advertised, so the panel can list it even when off. */
  let catalog = [];
  /**
   * The optional HTTP side. DSH itself speaks stdio; other MCP clients (VS Code,
   * Cursor, Codex, Claude Desktop) want a URL, so this keeps one more Python
   * process serving `streamable-http` on /mcp over the same registry.
   */
  let httpState = { child: null, port: null, host: null, python: null, startedAt: null, error: null, stderr: '' };

  function toolsService() {
    if (!ctx) return undefined;
    try {
      if (typeof ctx.get === 'function') return ctx.get('tools');
      return ctx.tools;
    } catch {
      return undefined;
    }
  }

  function status() {
    return {
      phase: state.phase,
      error: state.error,
      toolCount: state.tools.length,
      tools: state.tools,
      scopeTool: scopeDisposer !== null,
      serverInfo: state.serverInfo,
      startedAt: state.startedAt,
      command: state.command ?? null,
      python: state.python ?? null,
      pid: client?.pid ?? null,
      exit: client?.exitInfo ?? null,
      stderr: client?.stderrTail ?? '',
      http: httpStatus(),
    };
  }

  function auditEntry(name, args, startedAt, outcome, error, client) {
    if (!audit) return;
    // The line itself is built by `auditRecord`, which is pure and therefore
    // testable without a server; this closure only owns the `audit` dependency
    // and the rule that auditing never breaks a call.
    const entry = auditRecord(name, args, startedAt, outcome, error, client);
    try {
      void audit(entry);
    } catch {
      // never let auditing break a call
    }
  }

  async function invoke(name, args = {}, options = {}) {
    const startedAt = Date.now();
    const audited = options.audit !== false;
    const caller = typeof options.client === 'string' && options.client ? options.client : undefined;
    try {
      await ensure();
      const active = client;
      if (!active || !active.running) {
        throw new McpError('the database MCP server is not running', { code: 'not_running' });
      }
      const result = await active.callTool(name, await withRowLimit(name, args), {
        timeoutMs: await currentToolTimeoutMs(),
      });
      if (audited) auditEntry(name, args, startedAt, result, null, caller);
      return result;
    } catch (error) {
      if (audited) auditEntry(name, args, startedAt, null, error, caller);
      throw error;
    }
  }

  /**
   * The data sources this conversation is limited to, or null when it may use
   * everything. A missing entry and an empty id list both mean "no limit".
   */
  async function allowedSources(exec) {
    if (!scope) return null;
    const session = exec && exec.agent && exec.agent.id ? String(exec.agent.id) : '';
    if (!session) return null;
    const listing = await scope().catch(() => null);
    const entry = listing && listing.sessions ? listing.sessions[session] : null;
    const ids = entry && Array.isArray(entry.ids) ? entry.ids : [];
    return ids.length === 0 ? null : ids;
  }

  let scopeDisposer = null;

  /** A native (non-MCP) tool the model calls to scope one conversation. */
  function registerScopeTool(service) {
    if (scopeDisposer || !setScope) return;
    try {
      scopeDisposer = service.register({
        name: `${TOOL_PREFIX}session_scope`,
        description:
          'Limit which data sources this conversation may use, by identifier. Call it when the user asks to restrict the current conversation to certain data sources, or to lift that restriction again. Without a saved limit every data source is reachable.',
        parameters: {
          type: 'object',
          properties: {
            datasources: {
              type: 'array',
              items: { type: 'string' },
              description: 'Identifiers that this conversation keeps. An empty array clears the limit.',
            },
            all: { type: 'boolean', description: 'true clears the limit so every data source is reachable again.' },
          },
          additionalProperties: false,
        },
        // Not the statement budget: this tool writes a scope file and never
        // talks to a database, so it keeps a plain bound of its own.
        timeoutMs: TOOL_TIMEOUT_MS,
        isConcurrencySafe: () => true,
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: renderScope(value) }],
        },
        execute: async (args, exec) => {
          const call = args && typeof args === 'object' ? args : {};
          const session = exec && exec.agent && exec.agent.id ? String(exec.agent.id) : '';
          if (!session) {
            return { ok: false, error: { code: 'user_error', message: 'this tool only runs inside a conversation' } };
          }
          const current = await allowedSources(exec);
          if (call.all === true) {
            const saved = await setScope(session, []);
            if (saved && saved.error) return { ok: false, error: { code: 'user_error', message: saved.error } };
            return { ok: true, session, datasources: [], all: true };
          }
          const wanted = Array.isArray(call.datasources)
            ? call.datasources.map((id) => String(id || '').trim()).filter(Boolean)
            : [];
          if (wanted.length === 0) {
            return { ok: true, session, datasources: current || [], all: current === null };
          }
          const saved = await setScope(session, wanted);
          if (saved && saved.error) return { ok: false, error: { code: 'user_error', message: saved.error } };
          return { ok: true, session, datasources: saved.ids, all: false };
        },
      });
    } catch (error) {
      log(`register session_scope failed: ${error}`);
    }
  }

  function isOff(name) {
    return disabledTools.includes(name);
  }

  /**
   * Row limits the agent gets when it does not name one. The panel edits these;
   * the model can still override them per call inside the server's hard cap.
   */
  const ROW_LIMIT_TOOLS = {
    sample_rows: { key: 'sampleRows', argument: 'limit', min: 1, max: 200 },
    execute_sql: { key: 'maxRows', argument: 'max_rows', min: 1, max: 2000 },
  };

  let rowLimits = { sampleRows: 20, maxRows: 200 };

  /**
   * The row limits in force right now.
   *
   * Read from `settings.json` on every call instead of once at start-up: the
   * panel writes that file, and a process the user is not going to restart (the
   * one an outside client owns, and the Host's own child too) has to see the
   * change on the next call, not the next boot.
   */
  async function currentRowLimits() {
    if (!settings) return rowLimits;
    const live = await settings().catch(() => null);
    const limits = live && live.limits ? live.limits : {};
    const next = {};
    for (const [name, rule] of Object.entries(ROW_LIMIT_TOOLS)) {
      const value = limits[rule.key];
      if (Number.isInteger(value)) next[rule.key] = Math.min(Math.max(value, rule.min), rule.max);
    }
    return { ...rowLimits, ...next };
  }

  /**
   * How long a call may take, in milliseconds; 0 means no deadline at all.
   *
   * Read from `settings.json` on every call, exactly like the row limits above,
   * so raising the limit in the panel takes effect on the next statement rather
   * than on the next restart. `0` is the panel's "no limit": the database runs
   * the statement until it finishes and the transport stops counting.
   */
  async function currentToolTimeoutMs() {
    if (!settings) return TOOL_TIMEOUT_MS;
    const live = await settings().catch(() => null);
    const limit = live && Number.isInteger(live.statementTimeoutMs) ? live.statementTimeoutMs : null;
    if (limit === null) return TOOL_TIMEOUT_MS;
    // No statement deadline means nothing to wait for: the call waits too.
    if (limit === 0) return 0;
    return limit + TOOL_TIMEOUT_MARGIN_MS;
  }

  /**
   * The budget a published tool gets from the host's registry: none.
   *
   * The host reads a tool's budget once, when the tool is registered, and copies
   * the number — so a budget published here could only change by disposing and
   * re-registering every tool, which the comment below explains is exactly what
   * must not happen while a call is in flight. A fixed budget would also cap the
   * panel's own statement limit at whatever this file said at start-up, which is
   * the bug being fixed. The deadline lives in `invoke` instead, read from the
   * same setting on every call.
   */

  async function withRowLimit(name, args) {
    const rule = ROW_LIMIT_TOOLS[name];
    if (!rule) return args;
    const explicit = args[rule.argument];
    if (explicit !== undefined && explicit !== null && explicit !== '') return args;
    const limits = await currentRowLimits();
    const value = limits[rule.key];
    if (!Number.isInteger(value)) return args;
    return { ...args, [rule.argument]: value };
  }

  /**
   * What the panel shows: every tool the server offers, its purpose, and whether
   * it is currently published to the agent.
   */
  async function toolCatalog() {
    const limits = await currentRowLimits();
    const tools = catalog.map((tool) => {
      const rule = ROW_LIMIT_TOOLS[tool.name];
      return {
        name: tool.name,
        full: `${TOOL_PREFIX}${tool.name}`,
        description: tool.description || '',
        parameters: safeParameters(tool.inputSchema),
        enabled: !isOff(tool.name),
        limit: rule
          ? {
              key: rule.key,
              argument: rule.argument,
              value: limits[rule.key],
              min: rule.min,
              max: rule.max,
            }
          : null,
      };
    });
    return {
      tools,
      groups: groupTools(tools),
      scopeTool: scopeDisposer !== null,
      disabled: [...disabledTools],
    };
  }

  function registerTools(all) {
    const tools = all.filter((tool) => !isOff(tool.name));
    catalog = all;
    if (!publishTools) {
      /* The catalog above is all the panel needs, and there is no registry to
         publish into. Keep the state truthful so `status()` reports what the
         Python server offers rather than an empty list. */
      state.tools = tools.map((tool) => tool.name);
      return;
    }
    const service = toolsService();
    if (!service || typeof service.register !== 'function') {
      throw new McpError(
        'the host `tools` service is unavailable, so the MCP tools cannot be published',
        { code: 'no_tools_service' },
      );
    }
    const names = tools.map((tool) => `${TOOL_PREFIX}${tool.name}`);
    // Restarting the Python process must not churn the tool catalog: the agent
    // resolves these names through the registry, so a dispose/re-register pair
    // would make a live call fail with `unknown tool`. Keep the registrations
    // and let `execute` follow the current client instead.
    if (disposers.length === names.length && names.every((name, index) => registeredNames[index] === name)) {
      state.tools = tools.map((tool) => tool.name);
      registerScopeTool(service);
      return;
    }
    disposeTools();
    disposers = tools.map((tool) => {
      const name = `${TOOL_PREFIX}${tool.name}`;
      /* The trailing sentence used to be appended to every tool, but this one
         does not read `datasource`: telling the agent to pass it would buy a
         rejected call, so the sentence is replaced rather than extended. */
      const base =
        tool.name === 'execute_sql_many'
          ? `${tool.description || tool.name}\n\n(PostgreSQL/MySQL/Oracle/SQLite/GaussDB via the DSH Data sources panel; sources are named with the \`datasources\` array, or one panel group with \`group\`)`
          : `${tool.description || tool.name}\n\n(PostgreSQL/MySQL/Oracle/SQLite via the DSH Data sources panel; source is chosen with the \`datasource\` argument.)`;
      // A business question rarely means the whole graph: the saved sets say which
      // tables the question spans, so look before walking.
      const scenes =
        tool.name === 'trace_by_key'
          ? '\n\nA question about a business process (an order to its payment, a shipment to its warehouse) is usually narrower than the whole schema: call `list_scenes` first, and if one matches, pass its name as `scene` so the walk stays inside those tables. With no scene that fits, trace the whole graph.'
          : '';
      const description = `${base}${scenes}`;
      return service.register({
        name,
        description,
        parameters: agentParameters(tool, safeParameters(tool.inputSchema)),
        /* No budget: see PUBLISHED_TIMEOUT_MS. The deadline lives in `invoke`. */
        isConcurrencySafe: () => true,
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: renderResult(value) }],
        },
        execute: async (args, exec) => {
          /* Captured before `allowedSources`, because a refusal's line is written
             here and its `ms` should cover the wait the model actually had. The
             accepted path takes its own timestamp inside `invoke`, so `ms` on a
             line covers the call rather than this prelude — two rows on the same
             tab measure different spans, which is correct for what each one is
             reporting. */
          const startedAt = Date.now();
          const call = args && typeof args === 'object' ? args : {};
          const allowed = await allowedSources(exec);
          const scoped = applyScope(allowed, tool.name, call);
          if (scoped.error) {
            /* Wrapped in `{ parsed }` because that is the shape `auditRecord`
               reads a payload out of — the same shape `invoke` hands it after a
               call. `auditOk` then sees `parsed.ok === false`, and the code and
               the sentence are lifted from `parsed.error` exactly as they are
               for a refusal that came back over the wire. No `client`: this path
               is always the agent. */
            auditEntry(tool.name, call, startedAt, { parsed: scoped.error }, null);
            return scoped.error;
          }
          const result = await invoke(tool.name, withoutManualPress(tool.name, scoped.args));
          let value = result.parsed;
          if (!value) value = result.text ? { ok: true, text: result.text } : { ok: true, content: result.content ?? [] };
          if (allowed && tool.name === 'list_datasources' && Array.isArray(value.datasources)) {
            value.datasources = value.datasources.filter((item) => allowed.includes(String(item && item.id)));
            value.scope = allowed;
          }
          return value;
        },
      });
    });
    registeredNames = names;
    registerScopeTool(service);
    state.tools = tools.map((tool) => tool.name);
  }

  function disposeTools() {
    registeredNames = [];
    if (scopeDisposer) {
      try {
        scopeDisposer();
      } catch (error) {
        log(`dispose session_scope failed: ${error}`);
      }
      scopeDisposer = null;
    }
    for (const dispose of disposers.splice(0)) {
      try {
        dispose();
      } catch (error) {
        log(`dispose tool failed: ${error}`);
      }
    }
    state.tools = [];
  }

  async function boot() {
    const myEpoch = ++bootEpoch;
    const entry = serverEntry(packageDir);
    if (!existsSync(entry)) {
      throw new McpError(`server/main.py not found under ${packageDir}`, { code: 'server_missing' });
    }
    const current = settings ? await settings().catch(() => ({ allowWrite: false })) : { allowWrite: false };
    disabledTools = Array.isArray(current && current.disabledTools)
      ? current.disabledTools.map((name) => String(name || '').trim()).filter(Boolean)
      : [];
    const limits = current && current.limits ? current.limits : {};
    rowLimits = {
      sampleRows: Number.isInteger(limits.sampleRows) ? limits.sampleRows : 20,
      maxRows: Number.isInteger(limits.maxRows) ? limits.maxRows : 200,
    };
    const candidates = pythonCandidates(config, runtimeDir);
    let lastError = null;
    for (const candidate of candidates) {
      if (myEpoch !== bootEpoch) throw new McpError('start superseded', { code: 'superseded' });
      if (candidate.includes('\\') || candidate.includes('/')) {
        if (!existsSync(candidate)) continue;
      }
      const next = new McpClient({
        command: candidate,
        args: [entry],
        cwd: join(packageDir, 'server'),
        /* The write switch and the text policy are deliberately *not* passed
           here: this child re-reads `settings.json` on every call, so a panel
           change reaches it without a restart. Pinning them at spawn time is
           what used to make `allowWrite` stale until the process was replaced. */
        env: {
          PYTHONIOENCODING: 'utf-8',
          PYTHONUTF8: '1',
          DB_MCP_RUNTIME: runtimeDir,
          /* This is the child the panel's Test button talks to, and the only one
             whose `manual` argument is honoured: the server checks for this
             marker, so the HTTP child below and any client that spawns
             `server/main.py` from its own config cannot bypass the retry window
             by sending `manual` themselves. */
          DB_MCP_HOST_STDIO: '1',
        },
        label: `db-mcp (${candidate})`,
      });
      try {
        await next.start();
      } catch (error) {
        lastError = error;
        await next.stop();
        log(`start failed with ${candidate}: ${error?.message ?? error}`);
        continue;
      }
      if (myEpoch !== bootEpoch) {
        await next.stop();
        throw new McpError('start superseded', { code: 'superseded' });
      }
      try {
        registerTools(next.tools);
      } catch (error) {
        disposeTools();
        await next.stop();
        state = {
          ...state,
          phase: 'failed',
          error: `tool registration failed: ${error?.message ?? error}`,
          python: candidate,
          command: [candidate, entry].join(' '),
          serverInfo: next.serverInfo,
        };
        throw new McpError(`tool registration failed: ${error?.message ?? error}`, { code: 'tool_registration' });
      }
      client = next;
      state = {
        phase: 'ready',
        error: null,
        tools: next.tools.filter((tool) => !isOff(tool.name)).map((tool) => `${TOOL_PREFIX}${tool.name}`),
        serverInfo: next.serverInfo,
        startedAt: new Date().toISOString(),
        command: [candidate, entry].join(' '),
        python: candidate,
      };
      next.onExit((info) => {
        state = { ...state, phase: 'exited', error: `server exited (code ${info?.code ?? 'null'})` };
        // Keep the published tools: the agent keeps a stable catalog and the
        // next execute() call restarts the process through ensure().
      });
      log(`started ${next.tools.length} tool(s) with ${candidate}`);
      return status();
    }
    state = { ...state, phase: 'failed', error: lastError ? String(lastError.message ?? lastError) : 'no usable Python interpreter' };
    throw lastError ?? new McpError('no usable Python interpreter', { code: 'python_missing' });
  }

  async function ensure() {
    if (client?.running && state.phase === 'ready') return status();
    if (starting) return starting;
    starting = boot().finally(() => {
      starting = null;
    });
    return starting;
  }

  async function restart() {
    bootEpoch += 1;
    if (client) {
      await client.stop();
      client = null;
    }
    state = { ...state, phase: 'idle', error: null };
    return ensure();
  }

  async function call(name, args = {}, options = {}) {
    const result = await invoke(name, args, options);
    return { tool: name, value: result.parsed ?? null, text: result.text, isError: result.isError === true };
  }

  /** The interpreter the stdio bridge would use, resolved the same way. */
  function httpPython() {
    for (const candidate of pythonCandidates(config, runtimeDir)) {
      if (candidate.includes('\\') || candidate.includes('/')) {
        if (existsSync(candidate)) return candidate;
        continue;
      }
      return candidate;
    }
    return null;
  }

  function httpStatus() {
    const port = httpState.port;
    const host = httpState.host || '127.0.0.1';
    return {
      running: Boolean(httpState.child),
      host,
      port,
      url: port ? `http://${host}:${port}${HTTP_PATH}` : null,
      sseUrl: port ? `http://${host}:${port}/sse` : null,
      python: httpState.python,
      startedAt: httpState.startedAt,
      error: httpState.error,
      stderr: httpState.stderr,
      pid: httpState.child?.pid ?? null,
    };
  }

  function stopHttp() {
    const child = httpState.child;
    httpState = { ...httpState, child: null, startedAt: null };
    if (child) {
      try {
        child.kill();
      } catch {
        /* already gone */
      }
    }
    return httpStatus();
  }

  /** Resolve true when this process can bind host:port right now. */
  function canBind(host, port) {
    return new Promise((resolve) => {
      const server = createServer();
      server.unref();
      server.once('error', () => resolve(false));
      server.once('listening', () => server.close(() => resolve(true)));
      try {
        server.listen(port, host);
      } catch {
        resolve(false);
      }
    });
  }

  /**
   * Find a port this machine will actually let us bind. Windows can refuse a
   * seemingly free port (WinError 10013) when it falls in a reserved range, so
   * the preferred port is only a wish; the next few are tried after it.
   */
  async function pickPort(preferred, host) {
    const first = Number(preferred) || 8765;
    for (let offset = 0; offset <= 20; offset += 1) {
      const candidate = first + offset;
      if (candidate > 65535) break;
      if (await canBind(host, candidate)) return candidate;
    }
    return null;
  }

  /** Resolve once host:port is free again, or false after the timeout. */
  async function waitForRelease(host, port, timeoutMs) {
    const startedAt = Date.now();
    for (;;) {
      if (await canBind(host, port)) return true;
      if (Date.now() - startedAt > timeoutMs) return false;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  /** Resolve once something accepts connections on host:port, or reject. */
  function waitForPort(host, port, timeoutMs) {
    const startedAt = Date.now();
    return new Promise((resolve, reject) => {
      const attempt = () => {
        const socket = connect({ host, port });
        let settled = false;
        socket.setTimeout(1200);
        socket.once('connect', () => {
          settled = true;
          socket.destroy();
          resolve();
        });
        const fail = (error) => {
          if (settled) return;
          settled = true;
          socket.destroy();
          if (Date.now() - startedAt > timeoutMs) reject(error);
          else setTimeout(attempt, 350);
        };
        socket.once('error', fail);
        socket.once('timeout', () => fail(new Error('connect timeout')));
      };
      attempt();
    });
  }

  /**
   * Start (or reuse) the HTTP process. `port` defaults to the last one used so a
   * restart after a settings change keeps the same URL visible in the panel.
   */
  async function startHttp({ port, host = '127.0.0.1' } = {}) {
    const wanted = Number(port) || httpState.port || 8765;
    if (httpState.child && httpState.port === wanted) return httpStatus();
    if (httpState.child) stopHttp();
    const python = httpPython();
    if (!python) {
      httpState = { ...httpState, error: 'no usable Python interpreter', port: wanted, host };
      return httpStatus();
    }
    // A preferred port is only a wish: Windows refuses some ports outright.
    const bindPort = await pickPort(wanted, host);
    if (!bindPort) {
      httpState = { ...httpState, child: null, error: `no free port near ${wanted}`, port: wanted, host };
      return httpStatus();
    }
    const entry = serverEntry(packageDir);
    const child = spawn(python, [entry, '--http', '--host', host, '--port', String(bindPort), '--path', HTTP_PATH], {
      cwd: join(packageDir, 'server'),
      /* As in `boot()`: the switches come from `settings.json` per call, so they
         are not pinned here. What *is* set is `DB_MCP_AUDIT`, because this child
         serves clients that never pass through the Host and therefore has to
         write its own lines. */
      env: childEnvironment({
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1',
        DB_MCP_RUNTIME: runtimeDir,
        DB_MCP_AUDIT: '1',
      }),
      windowsHide: true,
    });
    httpState = { child, port: bindPort, host, python, startedAt: null, error: null, stderr: '' };
    let stderr = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk) => {
      stderr = `${stderr}${chunk}`.slice(-4000);
      httpState = { ...httpState, stderr };
    });
    child.on('exit', (code, signal) => {
      if (httpState.child === child) {
        httpState = {
          ...httpState,
          child: null,
          startedAt: null,
          error: `HTTP server exited (code ${code ?? 'null'}${signal ? `, ${signal}` : ''})`,
        };
      }
    });
    try {
      await waitForPort(host, bindPort, 20_000);
    } catch (error) {
      if (httpState.child === child) stopHttp();
      httpState = {
        ...httpState,
        child: null,
        startedAt: null,
        error: `HTTP server did not answer on ${host}:${bindPort} (${error?.message ?? error})`,
        stderr,
      };
      return httpStatus();
    }
    httpState = { ...httpState, startedAt: new Date().toISOString(), error: null };
    log(`HTTP MCP listening on http://${host}:${bindPort}${HTTP_PATH}`);
    return httpStatus();
  }

  /**
   * Restart the HTTP process in place, keeping its port.
   *
   * Settings no longer need this — the child re-reads them per call — so it is
   * only for an operator who wants the process itself replaced. A stopped
   * endpoint stays stopped, because the panel decides when to listen.
   */
  async function restartHttp() {
    const previous = httpState;
    if (!previous.child) return httpStatus();
    const port = previous.port;
    const host = previous.host || '127.0.0.1';
    stopHttp();
    // The old child may hold the port for a moment after the signal. Without
    // this the replacement would drift to the next free port and every outside
    // client would keep talking to a URL that no longer exists.
    await waitForRelease(host, port, 5_000);
    return startHttp({ port, host });
  }

  async function dispose() {
    bootEpoch += 1;
    starting = null;
    stopHttp();
    disposeTools();
    if (client) {
      await client.stop();
      client = null;
    }
    state = { ...state, phase: 'idle', tools: [] };
  }

  return { ensure, restart, dispose, status, call, startHttp, stopHttp, restartHttp, httpStatus, toolCatalog };
}
