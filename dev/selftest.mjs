/**
 * Standalone self-test for the Host half: mounts the plugin on a stub Cordis
 * context, serves its route on a throwaway port, and drives the CRUD + DBeaver
 * import + probe paths against a temporary runtime dir.
 *
 *   node dev/selftest.mjs
 *
 * It never touches <DSH_HOME>/db-mcp; pass --dir=<path> to keep the output.
 */
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHost } from '../src/host.js'

import { listenForFetch } from './port.mjs'

const keep = process.argv.includes('--keep')
const explicit = process.argv.find((arg) => arg.startsWith('--dir='))
const dir = explicit ? explicit.slice(6) : await mkdtemp(join(tmpdir(), 'dbmcp-selftest-'))

// The DBeaver half of this suite reads a DBeaver home. Pointing it at the real
// one would make the run depend on which connections happen to be saved in the
// editor on this machine — deleting the sample connection would turn the suite
// red for a reason that has nothing to do with the code. So the suite writes
// its own home, with the same file layout DBeaver uses.
const dbeaverHome = await mkdtemp(join(tmpdir(), 'dbmcp-dbeaver-'))
const sqliteFile = join(dbeaverHome, 'sample.db')
{
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(sqliteFile)
  db.exec('create table artist (id integer primary key, name text); create table album (id integer primary key, title text)')
  db.prepare('insert into artist (name) values (?)').run('Ada')
  db.close()
  const dbeaverWorkspace = join(dbeaverHome, 'workspace6', 'General', '.dbeaver')
  await mkdir(dbeaverWorkspace, { recursive: true })
  await writeFile(
    join(dbeaverWorkspace, 'data-sources.json'),
    JSON.stringify({
      folders: {
        team: { description: 'Team connections' },
        'team/prod': {},
      },
      connections: {
        'dbeaver-sample-database-sqlite-1': {
          provider: 'sqlite',
          driver: 'sqlite_jdbc',
          name: 'DBeaver Sample Database (SQLite)',
          folder: 'team/prod',
          configuration: {
            database: sqliteFile,
            url: `jdbc:sqlite:${sqliteFile}`,
            configurationType: 'MANUAL',
            type: 'dev',
          },
        },
      },
      }, null, '\t') + '\n',
    )
}
const dbeaverProjects = ['ORACLE', 'GaussDB', 'xxx1', 'xxx2']
for (const project of dbeaverProjects) {
  const projectWorkspace = join(dbeaverHome, 'workspace6', project, '.dbeaver')
  const id = `${project.toLowerCase()}-project-sample`
  await mkdir(projectWorkspace, { recursive: true })
  await writeFile(
    join(projectWorkspace, 'data-sources.json'),
    JSON.stringify({
      folders: {},
      connections: {
        [id]: {
          id,
          name: `${project} project sample`,
          provider: 'postgresql',
          driver: 'postgres-jdbc',
          configuration: {
            host: 'db.example',
            port: '5432',
            database: project.toLowerCase(),
            user: 'fixture',
            configurationType: 'MANUAL',
          },
        },
      },
    }, null, '\t') + '\n',
  )
}

const host = createHost({ dir, dbeaverRoots: [dbeaverHome], config: { probeTimeoutMs: 5000 } })
const server = createServer((req, res) => host.handle(req, res))
await listenForFetch(server)
const base = `http://127.0.0.1:${server.address().port}`

const results = []
function check(name, condition, detail) {
  results.push({ name, ok: Boolean(condition), detail })
  console.log(`${condition ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

async function call(method, path, body, headers) {
  const response = await fetch(`${base}/plugins/db-mcp/api${path}`, {
    method,
    headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = { raw: text.slice(0, 200) }
  }
  return { status: response.status, body: json }
}

// A bare fetch against a server that was listening a millisecond ago fails
// occasionally on Windows with `TypeError: fetch failed` — the connection is
// refused while the listening socket settles, and the whole run dies on an
// error that says nothing about the code. A few attempts make that race
// invisible; a real refusal still fails after the last one.
async function fetchJson(url, attempts = 3) {
  let last = null
  for (let index = 0; index < attempts; index += 1) {
    try {
      return await fetch(url, { headers: { accept: 'application/json', connection: 'close' } }).then((response) => response.json())
    } catch (error) {
      last = error
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
  }
  throw last
}

try {
  const health = await call('GET', '/health')
  check('health 200', health.status === 200, `phase=${health.body.plugin?.phase}`)
  check('health has no secrets', !JSON.stringify(health.body).includes('password"'))
  /* The docs the panel offers to open ship inside the package next to the code,
     so the runtime block names the folder and says whether it is really there. */
  check(
    'health names the docs folder',
    typeof health.body.runtime?.docsDir === 'string' && /[\\/]docs$/.test(health.body.runtime.docsDir),
    String(health.body.runtime?.docsDir),
  )
  check('health says the docs folder is present', health.body.runtime?.docsPresent === true)
  /* The reveal route only knows the folders this plugin owns: a name it was not
     given cannot be turned into "open any path on this machine". */
  const revealUnknown = await call('POST', '/reveal', { which: '../../Windows' })
  check(
    'reveal refuses an unknown folder',
    revealUnknown.status === 400 && /docs or runtime/.test(String(revealUnknown.body.error || '')),
    JSON.stringify(revealUnknown.body.error || ''),
  )

  const created = await call('POST', '/datasources/save', {
    id: 'chinook',
    name: 'Chinook (SQLite)',
    kind: 'sqlite',
    config: { file: sqliteFile },
    password: 'p@ss',
  })
  check('save creates', created.status === 200 && created.body.datasource?.id === 'chinook', JSON.stringify(created.body.error || ''))
  check('save never echoes the password', !JSON.stringify(created.body).includes('p@ss'))

  const listed = await call('GET', '/datasources')
  const item = listed.body.datasources?.[0]
  check('list returns one source', listed.body.datasources?.length === 1)
  check('list marks the stored secret', item?.hasSecret === true)
  check('no source is marked the default', item?.isDefault === undefined, JSON.stringify(item?.isDefault))

  const probed = await call('POST', '/datasources/test', { id: 'chinook' })
  check('sqlite probe opens the file', probed.body.probe?.ok === true, probed.body.probe?.message)

  const renamed = await call('POST', '/datasources/save', { id: 'chinook', name: 'Chinook renamed', kind: 'sqlite', config: { file: item.config.file } })
  check('update keeps the secret when password is omitted', renamed.body.datasource?.hasSecret === true)
  check('update renames', renamed.body.datasource?.name === 'Chinook renamed')

  const bad = await call('POST', '/datasources/save', { id: 'Bad Id', name: 'x', kind: 'sqlite', config: { file: 'x' } })
  check('invalid id rejected', bad.status === 400, bad.body.error)

  const badKind = await call('POST', '/datasources/save', { id: 'x1', name: 'x', kind: 'mongo', config: {} })
  check('unknown kind rejected', badKind.status === 400, badKind.body.error)

  const cross = await call('POST', '/datasources/save', { id: 'x2', name: 'x', kind: 'sqlite', config: { file: 'y' } }, { origin: 'http://evil.example' })
  check('cross-origin write rejected', cross.status === 403)

  // Two rows pointing at the same file and login would be indistinguishable to
  // the agent, so the second save is refused.
  const twin = await call('POST', '/datasources/save', { id: 'chinook-copy', name: 'Copy', kind: 'sqlite', config: { file: item.config.file } })
  check('the same endpoint is not saved twice', twin.status === 409, twin.body.error)
  check('the duplicate error names the existing row', twin.body.existingId === 'chinook', twin.body.existingId)

  // The identity a save compares is host + port + database + user, so a second
  // account on the same server is a different source while the same account is not.
  const identity = host.__test && host.__test.sourceIdentity
  const account = (user) => identity('mysql', { host: '10.1.2.3', port: 3306, database: 'shop', user }, user)
  check('identity treats the same account as one endpoint', account('demo') === account('demo'))
  check('identity separates two accounts on one server', account('demo') !== account('reporter'))

  // DBeaver stores folders as a path-keyed map and a connection names its folder
  // by path. Old files may instead carry only parent links and no ancestor entry;
  // the scan expands those the same way DBeaver does on load.
  const folderTree = host.__test.dbeaverFolders(
    {
      team: {},
      'team/prod': { description: 'Production' },
      old: { parent: 'legacy' },
      '   ': { parent: 'team' },
    },
    {
      a: { folder: ' team/prod ' },
      b: { folder: '/team/prod/read only/' },
      c: { folder: 'missing/' },
    },
  )
  check(
    'DBeaver folders keep declaration order and expand missing ancestors',
    folderTree.map((folder) => folder.path).join(',') ===
      'team,team/prod,legacy,legacy/old,team/prod/read only,missing',
    folderTree.map((folder) => folder.path).join(','),
  )
  check(
    'DBeaver folders carry the parent path and the description',
    folderTree.find((folder) => folder.path === 'team/prod')?.parent === 'team' &&
      folderTree.find((folder) => folder.path === 'team/prod')?.name === 'prod' &&
      folderTree.find((folder) => folder.path === 'team/prod')?.description === 'Production' &&
      folderTree.find((folder) => folder.path === 'legacy/old')?.parent === 'legacy' &&
      folderTree.find((folder) => folder.path === 'missing')?.parent === null,
  )
  check(
    'DBeaver folders are created once even with whitespace and slashes around paths',
    folderTree.filter((folder) => folder.path === 'team/prod').length === 1 &&
      folderTree.filter((folder) => folder.path === 'team/prod/read only').length === 1,
  )

  const scan = await call('GET', '/dbeaver/scan')
  const all = (scan.body.sources || []).flatMap((source) => source.connections)
  check('dbeaver scan finds the sample connection', all.some((entry) => entry.kind === 'sqlite'), `${all.length} connection(s)`)
  const sampleFolders = (scan.body.sources || []).flatMap((source) => source.folders || [])
  check(
    'dbeaver scan sends its folders in order',
    sampleFolders.map((folder) => folder.path).join(',') === 'team,team/prod',
    JSON.stringify(sampleFolders),
  )
  check(
    'dbeaver scan names the folder of each connection',
    all.find((entry) => entry.kind === 'sqlite')?.folder === 'team/prod',
    all.find((entry) => entry.kind === 'sqlite')?.folder,
  )
  const scannedFiles = (scan.body.sources || []).map((source) => source.file)
  const projectFiles = dbeaverProjects.map((project) =>
    join(dbeaverHome, 'workspace6', project, '.dbeaver', 'data-sources.json'),
  )
  check(
    'dbeaver scan finds each project directly under its workspace directory',
    projectFiles.every((file) => scannedFiles.includes(file)) &&
      dbeaverProjects.every((project) => all.some((entry) => entry.id === `${project.toLowerCase()}-project-sample` && entry.importable === true)),
    JSON.stringify(all.map((entry) => entry.id)),
  )
  check(
    'dbeaver scan reads General once alongside the other projects',
    scannedFiles.length === projectFiles.length + 1 &&
      scannedFiles.filter((file) => file === join(dbeaverHome, 'workspace6', 'General', '.dbeaver', 'data-sources.json')).length === 1,
    JSON.stringify(scannedFiles),
  )

  // A connection saved through the DBeaver driver dialog carries only the JDBC
  // URL; host/database/user must come out of it.
  const urlOnly = host.__test.mapDBeaverConnection({
    provider: 'mysql',
    driver: 'mysql8',
    name: 'mysql',
    configuration: {
      host: 'localhost',
      port: '3306',
      url: 'jdbc:mysql://127.0.0.1:3306/demo',
      configurationType: 'URL',
    },
  })
  check('dbeaver URL-only entry maps', urlOnly.ok === true, urlOnly.reason)
  check(
    'dbeaver URL-only entry reads host/port/database',
    urlOnly.config?.host === '127.0.0.1' && urlOnly.config?.port === 3306 && urlOnly.config?.database === 'demo',
    JSON.stringify(urlOnly.config),
  )
  const pgUrl = host.__test.parseJdbcUrl('jdbc:postgresql://alice@db.internal:6543/orders?sslmode=require')
  check(
    'jdbc url parse keeps user/port/database',
    pgUrl?.host === 'db.internal' && pgUrl?.port === 6543 && pgUrl?.database === 'orders' && pgUrl?.user === 'alice',
    JSON.stringify(pgUrl),
  )

  // A percent sign that is not an escape is still a percent sign. DBeaver writes
  // the password into the URL as it was typed, so `100%` is ordinary; decoding it
  // strictly used to throw, and the throw took down the whole scan rather than
  // one entry.
  const barePercent = host.__test.parseJdbcUrl('jdbc:mysql://dba:100%@db.internal:3306/shop')
  check(
    'a bare percent in a jdbc password is kept, not fatal',
    barePercent?.password === '100%' && barePercent?.user === 'dba' && barePercent?.database === 'shop',
    JSON.stringify(barePercent),
  )
  check(
    'an escaped percent still decodes',
    host.__test.parseJdbcUrl('jdbc:mysql://dba:100%25@db.internal:3306/shop')?.password === '100%',
    JSON.stringify(host.__test.parseJdbcUrl('jdbc:mysql://dba:100%25@db.internal:3306/shop')?.password),
  )
  check(
    'a malformed escape in the database name is kept too',
    host.__test.parseJdbcUrl('jdbc:postgresql://db.internal:5432/ap%p')?.database === 'ap%p',
    JSON.stringify(host.__test.parseJdbcUrl('jdbc:postgresql://db.internal:5432/ap%p')?.database),
  )
  const percentEntry = host.__test.mapDBeaverConnection({
    provider: 'mysql',
    driver: 'mysql8',
    name: 'percent',
    configuration: {
      url: 'jdbc:mysql://dba:100%@db.internal:3306/shop',
      configurationType: 'URL',
    },
  })
  check(
    'a dbeaver entry with a bare percent still imports',
    percentEntry.ok === true && percentEntry.config?.user === 'dba' && percentEntry.config?.database === 'shop',
    percentEntry.reason || JSON.stringify(percentEntry.config),
  )

  // A password reaches the driver byte for byte: a space at either end is part of
  // it, and no driver trims it. Trimming here once made the Test button report a
  // login failure for a source whose real queries worked.
  check(
    'a probe password keeps its surrounding spaces',
    host.__test.probePassword({ password: ' pad#pass ' }) === ' pad#pass ',
    JSON.stringify(host.__test.probePassword({ password: ' pad#pass ' })),
  )
  check(
    'an absent or empty password stays absent',
    host.__test.probePassword(null) === undefined && host.__test.probePassword({ password: '' }) === undefined,
  )
  const probedPasswords = []
  await host.__test.testProfile(
    { id: 'space-check', kind: 'postgres', readOnly: true, config: { host: '127.0.0.1', port: 5432, database: 'appdb' } },
    { password: ' pad#pass ' },
    {
      probeTimeoutMs: 1000,
      remote: async (profile, password) => {
        probedPasswords.push(password)
        return { ok: true, message: 'connected', latencyMs: 1 }
      },
    },
  )
  check(
    'the probe hands the password to the driver untrimmed',
    probedPasswords[0] === ' pad#pass ',
    JSON.stringify(probedPasswords[0]),
  )

  const pgTarget = await call('POST', '/datasources/save', {
    id: 'target-check',
    name: 'Target check',
    kind: 'postgres',
    config: { host: '127.0.0.1', port: 5432, database: 'appdb', user: 'demo' },
    readOnly: true,
  })
  check(
    'target reads host:port/database without padding',
    pgTarget.body.datasource?.target === '127.0.0.1:5432/appdb',
    JSON.stringify(pgTarget.body.datasource?.target),
  )
  await call('POST', '/datasources/delete', { id: 'target-check' })

  // openGauss lists every cluster node in the authority and hangs options off a
  // query string; falling back to the postgres parser must not lose them.
  const gaussUrl = host.__test.parseJdbcUrl(
    'jdbc:opengauss://h1:30100,h2:30100,h3:30100/demo?targetServerType=master&connectionExtraInfo=true',
  )
  check(
    'opengauss url keeps all three hosts',
    gaussUrl?.hosts?.length === 3 && gaussUrl.hosts[2].port === 30100 && gaussUrl.database === 'demo',
    JSON.stringify(gaussUrl?.hosts),
  )
  check(
    'opengauss url keeps its query options',
    gaussUrl?.params?.targetServerType === 'master',
    JSON.stringify(gaussUrl?.params),
  )

  const gaussEntry = host.__test.mapDBeaverConnection({
    provider: 'generic',
    driver: 'opengauss-jdbc',
    name: 'gauss',
    configuration: {
      url: 'jdbc:opengauss://10.0.0.1:30100,10.0.0.2:30100/app?targetServerType=master',
      user: 'gauss_user',
      configurationType: 'URL',
    },
  })
  check('dbeaver opengauss entry maps', gaussEntry.ok === true && gaussEntry.kind === 'gauss', String(gaussEntry.reason))
  check('dbeaver opengauss keeps both nodes', gaussEntry.config?.hosts?.length === 2, JSON.stringify(gaussEntry.config?.hosts))

  // DBeaver files a driver-jar connection as `generic`; the URL is the only hint
  // that it is openGauss, and that is what used to fail with "unsupported provider".
  const genericGauss = host.__test.mapDBeaverConnection({
    provider: 'generic',
    driver: '',
    configuration: {
      url: 'jdbc:gaussdb://gauss_user:Gauss%23Db2026@db.example.com:15432/postgres',
      configurationType: 'URL',
    },
  })
  check(
    'dbeaver generic entry maps by url scheme',
    genericGauss.ok === true && genericGauss.kind === 'gauss' && genericGauss.config?.port === 15432,
    JSON.stringify(genericGauss),
  )

  // A vendor driver puts a flavour word between the scheme and `//`
  // (`jdbc:tdsql-mysql:direct://...`), and the scheme word itself may carry a
  // hyphen. A `[a-z0-9+]` scheme rejected both, the whole URL parsed as null, and
  // the database — which lives only in the path — was reported missing, so this
  // entry could not be imported at all.
  const tdsqlUrl =
    'jdbc:tdsql-mysql:direct://ip1:15263,ip2:15263,ip3:15263/psudtb01' +
    '?passwordCharacterEncoding=latin1&characterEncoding=UTF-8&serverTimezone=Asia/Shanghai' +
    '&useUnicode=true&useSSL=false&connectTimeout=10000&socketTimeout=600000'
  const tdsql = host.__test.mapDBeaverConnection({
    provider: 'mysql',
    driver: 'mysql8',
    configuration: { host: 'localhost', port: '3306', url: tdsqlUrl, configurationType: 'URL' },
  })
  check(
    'dbeaver tdsql entry imports instead of reporting a missing database',
    tdsql.ok === true && tdsql.kind === 'mysql' && tdsql.config?.database === 'psudtb01',
    JSON.stringify(tdsql),
  )
  check(
    'dbeaver tdsql entry keeps every node and the real port',
    tdsql.config?.hosts?.length === 3 && tdsql.config?.port === 15263,
    JSON.stringify(tdsql.config?.hosts),
  )
  check(
    'dbeaver tdsql entry keeps the charset the url declares',
    tdsql.config?.charset === 'UTF-8',
    JSON.stringify(tdsql.config?.charset),
  )
  check(
    'dbeaver tdsql entry reads tls from useSSL',
    tdsql.config?.sslMode === 'disable',
    JSON.stringify(tdsql.config?.sslMode),
  )
  // The flavour word is a driver mode, not the engine; the family word decides.
  const tdsqlParsed = host.__test.parseJdbcUrl(tdsqlUrl)
  check(
    'jdbc sub-protocol is kept apart from the scheme',
    tdsqlParsed?.scheme === 'tdsql-mysql' && tdsqlParsed?.subProtocol === 'direct',
    JSON.stringify({ scheme: tdsqlParsed?.scheme, subProtocol: tdsqlParsed?.subProtocol }),
  )

  const oracleList = host.__test.parseOracleUrl(
    'jdbc:oracle:thin:@(DESCRIPTION_LIST=(LOAD_BALANCE=ON)(FAILOVER=ON)' +
      '(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=ora-1.example.com)(PORT=1522))' +
      '(CONNECT_DATA=(SERVICE_NAME=ORCLPDB1))))',
  )
  check(
    'oracle DESCRIPTION_LIST yields host/port/service',
    oracleList?.host === 'ora-1.example.com' && oracleList.port === 1522 && oracleList.serviceName === 'ORCLPDB1',
    JSON.stringify(oracleList),
  )

  const oracleSid = host.__test.parseOracleUrl('jdbc:oracle:thin:@ora.example.com:1521:ORCL')
  check('oracle thin SID url still parses', oracleSid?.sid === 'ORCL' && oracleSid.serviceName === '', JSON.stringify(oracleSid))

  // DBeaver writes RAC services with ADDRESS_LIST inside DESCRIPTION_LIST; the
  // importer must still find the host, port and service.
  const nested = host.__test.mapDBeaverConnection({
    name: 'ora-rac',
    provider: 'oracle',
    driver: 'oracle_thin',
    configuration: {
      configurationType: 'URL',
      url:
        'jdbc:oracle:thin:@(DESCRIPTION_LIST=(LOAD_BALANCE=ON)(FAILOVER=ON)' +
        '(DESCRIPTION=(ENABLE=BROKEN)(CONNECT_TIMEOUT=3)(RETRY_COUNT=2)' +
        '(ADDRESS_LIST=(LOAD_BALANCE=ON)(FAILOVER=ON)(ADDRESS=(PROTOCOL=TCP)(HOST=rac-1)(PORT=1521)))' +
        '(CONNECT_DATA=(SERVICE_NAME=ORCLPDB1))))',
    },
  })
  check(
    'DBeaver oracle ADDRESS_LIST maps to a source',
    nested.ok && nested.kind === 'oracle' && nested.config.host === 'rac-1' && nested.config.serviceName === 'ORCLPDB1',
    JSON.stringify(nested),
  )

  // DBeaver hides an SSH tunnel behind `configuration.handlers`: the connection
  // fields describe the tunnel's local end (localhost), and the real endpoint
  // never appears in them. Importing that as-is creates a source pointing at the
  // wrong host, so the entry has to be reported instead.
  const tunneled = host.__test.mapDBeaverConnection({
    name: 'behind-a-jump-host',
    provider: 'postgresql',
    driver: 'postgres-jdbc',
    configuration: {
      host: 'localhost',
      port: '5432',
      database: 'app',
      user: 'demo',
      configurationType: 'MANUAL',
      handlers: {
        ssh_tunnel: {
          type: 'TUNNEL',
          enabled: true,
          host: 'jump.example.com',
          port: '22',
          authType: 'PASSWORD',
          user: 'deploy',
        },
      },
    },
  })
  check(
    'dbeaver entry behind an ssh tunnel is not importable',
    tunneled.ok === false && /SSH tunnel/.test(String(tunneled.reason)),
    JSON.stringify(tunneled),
  )
  check(
    'the tunnel reason names the handler it found',
    /handlers\.ssh_tunnel/.test(String(tunneled.reason)),
    String(tunneled.reason),
  )

  const proxied = host.__test.mapDBeaverConnection({
    name: 'behind-a-proxy',
    provider: 'postgresql',
    driver: 'postgres-jdbc',
    configuration: {
      host: 'db.internal',
      port: '5432',
      database: 'app',
      handlers: { socks_proxy: { type: 'SOCKS_PROXY', enabled: true, host: 'proxy', port: '1080' } },
    },
  })
  check(
    'dbeaver entry behind a proxy is not importable',
    proxied.ok === false && /proxy/.test(String(proxied.reason)),
    JSON.stringify(proxied),
  )

  // A handler that is switched off routes nothing, so the plain fields are right.
  const disabledTunnel = host.__test.mapDBeaverConnection({
    name: 'tunnel-off',
    provider: 'postgresql',
    driver: 'postgres-jdbc',
    configuration: {
      host: 'db.internal',
      port: '5432',
      database: 'app',
      handlers: { ssh_tunnel: { type: 'TUNNEL', enabled: false, host: 'jump.example.com' } },
    },
  })
  check(
    'a disabled tunnel handler does not block the import',
    disabledTunnel.ok === true && disabledTunnel.config.host === 'db.internal',
    JSON.stringify(disabledTunnel),
  )

  const importable = all.find((entry) => entry.importable && entry.kind === 'sqlite')
  if (importable) {
    // `chinook` already points at the same file and account, so the scan must
    // mark it and the import must refuse to create a second copy.
    const preScan = await call('GET', '/dbeaver/scan')
    const preAll = preScan.body.sources.flatMap((source) => source.connections)
    const flagged = preAll.find((entry) => entry.id === importable.id)
    check(
      'dbeaver scan flags the already configured connection',
      flagged?.alreadyImported === true && flagged?.duplicateId === 'chinook',
      JSON.stringify(flagged),
    )
    const blocked = await call('POST', '/dbeaver/import', { ids: [importable.id] })
    check(
      'importing a configured endpoint is skipped',
      blocked.body.imported?.length === 0 && blocked.body.skipped?.[0]?.existingId === 'chinook',
      JSON.stringify(blocked.body.skipped || blocked.body.imported),
    )

    // Once the duplicate is gone the same entry imports again.
    await call('POST', '/datasources/delete', { id: 'chinook' })
    const imported = await call('POST', '/dbeaver/import', { ids: [importable.id] })
    check('dbeaver import creates a source', imported.body.imported?.length === 1, JSON.stringify(imported.body.failed || []))
    const importedId = imported.body.imported?.[0]?.id
    const importedProbe = await call('POST', '/datasources/test', { id: importedId })
    check('imported source probes green', importedProbe.body.probe?.ok === true, importedProbe.body.probe?.message)

    const again = await call('POST', '/dbeaver/import', { ids: [importable.id] })
    check(
      'importing the same endpoint twice is skipped',
      again.body.imported?.length === 0 && again.body.skipped?.[0]?.existingId === importedId,
      JSON.stringify(again.body.skipped || again.body.imported),
    )

    const identity = host.__test.sourceIdentity('postgres', { host: 'DB.Example.com', port: 5432, database: 'app', user: 'Alice' })
    const sameIdentity = host.__test.sourceIdentity('postgres', { host: 'db.example.com', port: '5432', database: 'APP', user: 'alice' })
    const otherUser = host.__test.sourceIdentity('postgres', { host: 'db.example.com', port: 5432, database: 'app', user: 'bob' })
    check(
      'identity ignores host/database/user case and port type',
      identity === sameIdentity && identity !== otherUser,
      `${identity} vs ${otherUser}`,
    )

    const dbeaverFile = join(dbeaverHome, 'workspace6', 'General', '.dbeaver', 'data-sources.json')
    const originalDbeaverName = 'DBeaver Sample Database (SQLite)'
    const beforeRename = await readFile(dbeaverFile, 'utf8')
    const blankRename = await call('POST', '/dbeaver/rename', {
      id: importable.id,
      file: dbeaverFile,
      name: '   ',
    })
    const longRename = await call('POST', '/dbeaver/rename', {
      id: importable.id,
      file: dbeaverFile,
      name: 'x'.repeat(65),
    })
    const outsideRename = await call('POST', '/dbeaver/rename', {
      id: importable.id,
      file: join(dir, 'datasources.json'),
      name: 'Outside the DBeaver roots',
    })
    check(
      'dbeaver rename rejects a blank or overlong name and a path outside its roots',
      blankRename.status === 400 &&
        longRename.status === 400 &&
        outsideRename.status === 404 &&
        (await readFile(dbeaverFile, 'utf8')) === beforeRename,
      `${blankRename.status}/${longRename.status}/${outsideRename.status}`,
    )
    const renamedName = 'Renamed DBeaver Sample'
    const renamed = await call('POST', '/dbeaver/rename', { id: importable.id, file: dbeaverFile, name: `  ${renamedName}  ` })
    const afterRename = await readFile(dbeaverFile, 'utf8')
    const renamedConfig = JSON.parse(afterRename)
    check(
      'dbeaver rename writes the trimmed name into the scanned DBeaver file',
      renamed.status === 200 &&
        renamed.body.connection?.id === importable.id &&
        renamed.body.connection?.name === renamedName &&
        renamedConfig.connections[importable.id]?.name === renamedName &&
        renamedConfig.connections[importable.id]?.configuration?.database === sqliteFile &&
        renamedConfig.folders?.['team/prod'] &&
        renamedConfig.connections[importable.id]?.folder === 'team/prod',
      JSON.stringify(renamed.body),
    )
    check(
      'dbeaver rename keeps tab indentation, line endings and the trailing newline',
      afterRename === `${JSON.stringify(renamedConfig, null, '\t')}\n` &&
        afterRename.includes('\n\t"folders":') &&
        afterRename.includes('\n\t\t"team":') &&
        !afterRename.includes('\r'),
    )
    const renamedScan = await call('GET', '/dbeaver/scan')
    const renamedEntry = renamedScan.body.sources
      ?.flatMap((source) => source.connections)
      .find((entry) => entry.id === importable.id)
    check(
      'dbeaver scan reads back the renamed connection',
      renamedEntry?.name === renamedName && renamedEntry?.alreadyImported === true,
      JSON.stringify(renamedEntry),
    )
    await call('POST', '/datasources/delete', { id: importedId })
    const renamedImport = await call('POST', '/dbeaver/import', { ids: [importable.id] })
    const renamedId = renamedImport.body.imported?.[0]?.id
    check(
      'importing after a rename derives the identifier and display name from the new name',
      renamedImport.body.imported?.length === 1 &&
        renamedId === 'renamed-dbeaver-sample' &&
        renamedId !== importedId &&
        renamedImport.body.imported?.[0]?.name === renamedName,
      JSON.stringify(renamedImport.body.imported),
    )
    check(
      'the renamed source is stored under the new identifier with the old settings',
      (await readFile(join(dir, 'datasources.json'), 'utf8')).includes('"id": "renamed-dbeaver-sample"') &&
        (await readFile(join(dir, 'datasources.json'), 'utf8')).includes(JSON.stringify(sqliteFile).slice(1, -1)),
    )
    await call('POST', '/datasources/delete', { id: renamedId })
    const restored = await call('POST', '/dbeaver/rename', { id: importable.id, file: dbeaverFile, name: originalDbeaverName })
    check('dbeaver rename can restore the original name', restored.status === 200 && JSON.parse(await readFile(dbeaverFile, 'utf8')).connections[importable.id].name === originalDbeaverName)
    await call('POST', '/datasources/save', {
      id: 'chinook',
      name: 'Chinook renamed',
      kind: 'sqlite',
      config: { file: importable.config.file },
      password: 'p@ss',
    })
  }

  const registryText = await readFile(join(dir, 'datasources.json'), 'utf8')
  check('registry file has no password', !/p@ss/.test(registryText))
  const secretsText = await readFile(join(dir, 'secrets.json'), 'utf8')
  check('secrets file exists', secretsText.length > 0)
  // The password must not survive as plaintext anywhere on disk: the stored
  // value is an AES-256-GCM envelope, and only secret.key can open it.
  check('secrets file has no plaintext password', !/p@ss/.test(secretsText))
  check('secrets file holds an envelope', secretsText.includes('"v1.'))
  const keyFile = await stat(join(dir, 'secret.key')).catch(() => null)
  check('secret.key exists', Boolean(keyFile && keyFile.isFile()))
  const sealedEntry = JSON.parse(secretsText).secrets.chinook
  const { loadKey, decrypt } = await import('../src/secretbox.js')
  const opened = await decrypt(await loadKey(dir), sealedEntry.password, 'chinook')
  check('the envelope decrypts back to the password', opened === 'p@ss')

  const removed = await call('POST', '/datasources/delete', { id: 'chinook' })
  check('delete removes the source', removed.status === 200 && !removed.body.datasources.some((entry) => entry.id === 'chinook'))
  const secretsAfter = await readFile(join(dir, 'secrets.json'), 'utf8')
  check('delete drops the stored secret', !/p@ss/.test(secretsAfter))

  const missing = await call('POST', '/datasources/save', { id: 'pg1', name: 'pg', kind: 'postgres', config: { host: '127.0.0.1', port: 5999, database: 'x' } })
  check('postgres source validates', missing.status === 200, missing.body.error)
  const pgProbe = await call('POST', '/datasources/test', { id: 'pg1' })
  check('closed port reports a failure', pgProbe.body.probe?.ok === false, pgProbe.body.probe?.message)

  // The page has to say what is wrong with a stored source before anyone presses
  // Test, so the host checks the configuration itself and /health carries the
  // result. These are the rules, one per way a row can be unusable.
  const problemsOf = host.__test.problemsOf
  const codesOf = (profile, secret) => problemsOf(profile, secret).map((problem) => problem.code).join(',')
  check(
    'problems: a source with no database is reported',
    codesOf({ kind: 'postgres', config: { host: 'db', port: 5432 } }) === 'database.missing',
    codesOf({ kind: 'postgres', config: { host: 'db', port: 5432 } }),
  )
  check(
    'problems: a port that is not a port is reported',
    codesOf({ kind: 'mysql', config: { host: 'db', port: 70000, database: 'demo' } }) === 'port.invalid',
    codesOf({ kind: 'mysql', config: { host: 'db', port: 70000, database: 'demo' } }),
  )
  check(
    'problems: oracle without a service or a SID is reported',
    codesOf({ kind: 'oracle', config: { host: 'ora', port: 1521 } }) === 'oracle.target',
    codesOf({ kind: 'oracle', config: { host: 'ora', port: 1521 } }),
  )
  check(
    'problems: sqlite without a file is reported',
    codesOf({ kind: 'sqlite', config: {} }) === 'file.missing',
    codesOf({ kind: 'sqlite', config: {} }),
  )
  check(
    'problems: an unknown kind stops at the kind',
    codesOf({ kind: 'mongo', config: { host: 'db' } }) === 'kind.unknown',
    codesOf({ kind: 'mongo', config: { host: 'db' } }),
  )
  check(
    'problems: a broken secret is reported',
    codesOf({ kind: 'postgres', config: { host: 'db', port: 5432, database: 'app' } }, { broken: true }) === 'secret.broken',
    codesOf({ kind: 'postgres', config: { host: 'db', port: 5432, database: 'app' } }, { broken: true }),
  )
  const failedProbe = problemsOf({
    kind: 'postgres',
    config: { host: 'db', port: 5432, database: 'app' },
    lastProbe: { ok: false, message: 'connection refused' },
  })
  check(
    'problems: a failed probe is a warning, not an error',
    failedProbe.length === 1 && failedProbe[0].code === 'probe.failed' && failedProbe[0].level === 'warn',
    JSON.stringify(failedProbe),
  )
  check(
    'problems: a healthy source has none',
    problemsOf({ kind: 'postgres', config: { host: 'db', port: 5432, database: 'app' }, lastProbe: { ok: true } }).length === 0,
  )

  const collected = host.__test.collectProblems
    ? host.__test.collectProblems([
        { id: 'a', name: 'A', problems: [{ level: 'error', code: 'database.missing', message: 'x', field: 'database' }] },
        { id: 'b', name: '', problems: [{ level: 'warn', code: 'probe.failed', message: 'y', field: null }] },
        { id: 'c', name: 'C', problems: [] },
      ])
    : null
  check(
    'problems: the health summary counts rows, not sources',
    collected &&
      collected.total === 2 &&
      collected.errors === 1 &&
      collected.warnings === 1 &&
      collected.sources === 2 &&
      collected.rows[1].name === 'b',
    JSON.stringify(collected),
  )

  // A comma list must never reach DNS as one name: that is what reported
  // `ENOTFOUND: getaddrinfo ENOTFOUND h1,h2,h3`. Each node is probed on its own,
  // and a cluster with one live node is reachable.
  const openPort = server.address().port
  const cluster = await host.__test.tcpProbeNodes(
    [
      { host: '127.0.0.1', port: openPort },
      { host: '127.0.0.1', port: 1 },
    ],
    openPort,
    1500,
  )
  check(
    'probe: every node is probed on its own',
    cluster.ok === true && cluster.reachable === 1 && cluster.total === 2,
    JSON.stringify({ ok: cluster.ok, reachable: cluster.reachable, total: cluster.total, message: cluster.message }),
  )
  check(
    'probe: the node failures are reported per node',
    /1\/2 nodes reachable/.test(String(cluster.message)) && cluster.detail.nodes.some((node) => node.ok === false),
    cluster.message,
  )
  const deadCluster = await host.__test.tcpProbeNodes(
    [
      { host: '127.0.0.1', port: 1 },
      { host: '127.0.0.1', port: 2 },
    ],
    1,
    1500,
  )
  check(
    'probe: a dead cluster fails with both node errors',
    deadCluster.ok === false && deadCluster.reachable === 0 && /;/.test(String(deadCluster.message)),
    deadCluster.message,
  )

  // A row written by an older build (or by hand) can lack a field the driver
  // needs; the page must show that instead of waiting for a failed probe. The
  // registry is patched here to keep the save path strict, then put back — the
  // bulk checks later in this run operate on the same rows.
  const rawRegistry = JSON.parse(await readFile(join(dir, 'datasources.json'), 'utf8'))
  const pgRow = rawRegistry.datasources.find((entry) => entry.id === 'pg1')
  if (pgRow) {
    const keptDatabase = pgRow.config.database
    delete pgRow.config.database
    await writeFile(join(dir, 'datasources.json'), JSON.stringify(rawRegistry))
    const patched = await call('GET', '/health')
    const reported = patched.body.problems?.rows?.find((row) => row.id === 'pg1' && row.code === 'database.missing')
    check(
      'health carries the configuration problems of a stored source',
      Boolean(reported) && reported.level === 'error' && reported.field === 'database',
      JSON.stringify(patched.body.problems?.rows || []),
    )
    check(
      'health marks the source itself with the same problem',
      (patched.body.datasources.find((entry) => entry.id === 'pg1')?.problems || []).some((problem) => problem.code === 'database.missing'),
      JSON.stringify(patched.body.datasources.find((entry) => entry.id === 'pg1')?.problems),
    )
    pgRow.config.database = keptDatabase
    await writeFile(join(dir, 'datasources.json'), JSON.stringify(rawRegistry))
    const restored = await call('GET', '/health')
    check(
      'a repaired configuration reports nothing on the next load',
      !(restored.body.problems?.rows || []).some((row) => row.id === 'pg1' && row.level === 'error'),
      JSON.stringify(restored.body.problems?.rows || []),
    )
  }

  const method = await call('DELETE', '/datasources')
  check('non-POST write method rejected', method.status === 405)

  const schemaNoSource = await call('GET', '/schema')
  check('schema needs a datasource', schemaNoSource.status === 400, schemaNoSource.body.error)

  const schemaUnknown = await call('GET', '/schema?datasource=ghost')
  check('schema rejects unknown sources', schemaUnknown.status === 404, schemaUnknown.body.error)

  // Writes are no longer scoped to a schema list: a writable source may write to
  // every schema it can see. A `writableSchemas` key in a save body is ignored
  // (not stored), because a caller written against the older build still sends it.
  const writable = await call('POST', '/datasources/save', {
    id: 'writable-db',
    name: 'Writable db',
    kind: 'postgres',
    config: { host: '127.0.0.1', port: 5999, database: 'x', user: 'alice' },
    writableSchemas: ['"sales"', ' Sales ', '', 'billing', 'BILLING'],
  })
  check('a save still succeeds when it sends the old key', writable.status === 200, writable.body.error)
  check(
    'the writable-schemas list is not stored',
    writable.body.datasource?.writableSchemas === undefined,
    JSON.stringify(writable.body.datasource?.writableSchemas),
  )
  const writableDefault = await call('POST', '/datasources/save', {
    id: 'writable-default',
    name: 'Writable default',
    kind: 'sqlite',
    config: { file: 'C:/tmp/writable.db' },
  })
  check(
    'a source saved without the key has no list',
    writableDefault.body.datasource?.writableSchemas === undefined,
    JSON.stringify(writableDefault.body.datasource?.writableSchemas),
  )
  const writableOdd = await call('POST', '/datasources/save', {
    id: 'writable-odd',
    name: 'Writable odd',
    kind: 'sqlite',
    config: { file: 'C:/tmp/writable-odd.db' },
    writableSchemas: ['x'.repeat(80), 'ok'],
  })
  check(
    'an odd list is dropped too',
    writableOdd.body.datasource?.writableSchemas === undefined,
    JSON.stringify(writableOdd.body.datasource?.writableSchemas),
  )

  // DDL is a second permission and defaults to off: a registry written before
  // the field existed must not start accepting `drop table` on the next load.
  check(
    'a source created without the field may not run DDL',
    writable.body.datasource?.allowDdl === false,
    JSON.stringify(writable.body.datasource?.allowDdl),
  )
  const ddlGranted = await call('POST', '/datasources/save', {
    id: 'writable-ddl',
    name: 'Writable with DDL',
    kind: 'postgres',
    config: { host: '127.0.0.1', port: 5998, database: 'ddl', user: 'alice' },
    allowDdl: true,
  })
  check(
    'DDL is stored when it is asked for',
    ddlGranted.body.datasource?.allowDdl === true,
    JSON.stringify(ddlGranted.body.datasource?.allowDdl),
  )
  // Omitting the field on a later save means "leave it as it is", not "revoke":
  // the edit form always sends it, so a caller that does not know the field
  // must not silently turn DDL off. The target is deliberately unchanged here —
  // a save that moves the source withdraws DDL on purpose (see the permission
  // section below, and dev/target-change-permissions.test.mjs), so the two
  // behaviours are asserted apart instead of blurring into one.
  const ddlKept = await call('POST', '/datasources/save', {
    id: 'writable-ddl',
    name: 'Writable with DDL',
    kind: 'postgres',
    config: { host: '127.0.0.1', port: 5998, database: 'ddl', user: 'alice' },
  })
  check(
    'a save that omits the field keeps the switch',
    ddlKept.body.datasource?.allowDdl === true,
    JSON.stringify(ddlKept.body.datasource?.allowDdl),
  )
  // Same target again, so this proves the explicit `allowDdl: false` is what
  // revokes it — a moved target would revoke it whether the field was sent or
  // not, and that is a different rule with its own tests.
  const ddlRevoked = await call('POST', '/datasources/save', {
    id: 'writable-ddl',
    name: 'Writable with DDL',
    kind: 'postgres',
    config: { host: '127.0.0.1', port: 5998, database: 'ddl', user: 'alice' },
    allowDdl: false,
  })
  check(
    'DDL is revoked when it is turned off',
    ddlRevoked.body.datasource?.allowDdl === false,
    JSON.stringify(ddlRevoked.body.datasource?.allowDdl),
  )

  // Unlocking is now a pure flag flip — no schema list is asked for, so the call
  // succeeds with just the flag, and the DDL switch rides along when given.
  const blind = await call('POST', '/datasources/bulk', { action: 'readOnly', ids: ['writable-default'], readOnly: false })
  check('unlocking needs no schema list', blind.status === 200, blind.body.error)
  const named = await call('POST', '/datasources/bulk', {
    action: 'readOnly',
    ids: ['writable-default'],
    readOnly: false,
    allowDdl: true,
  })
  check('unlocking with the DDL switch succeeds', named.status === 200, named.body.error)
  const afterUnlock = await call('GET', '/datasources')
  const unlockedRow = (afterUnlock.body.datasources || []).find((item) => item.id === 'writable-default')
  check('the source is writable', unlockedRow && unlockedRow.readOnly === false, JSON.stringify(unlockedRow && unlockedRow.readOnly))
  check(
    'a writable source stores no schema list',
    unlockedRow && unlockedRow.writableSchemas === undefined,
    JSON.stringify(unlockedRow && unlockedRow.writableSchemas),
  )
  // The row's DDL switch rides along on the same bulk call as the write flag.
  check(
    'the unlock call carries the DDL switch',
    unlockedRow && unlockedRow.allowDdl === true,
    JSON.stringify(unlockedRow && unlockedRow.allowDdl),
  )
  const relock = await call('POST', '/datasources/bulk', { action: 'readOnly', ids: ['writable-default'], readOnly: true })
  check('going read-only is always allowed', relock.status === 200, relock.body.error)
  const afterRelock = await call('GET', '/datasources')
  const relockedRow = (afterRelock.body.datasources || []).find((item) => item.id === 'writable-default')
  check(
    'a read-only source stores no schema list either',
    relockedRow && relockedRow.writableSchemas === undefined,
    JSON.stringify(relockedRow && relockedRow.writableSchemas),
  )
  check(
    'the DDL switch is kept when the source goes read-only again',
    relockedRow && relockedRow.allowDdl === true,
    JSON.stringify(relockedRow && relockedRow.allowDdl),
  )
  await call('POST', '/datasources/delete', { id: 'writable-db' })
  await call('POST', '/datasources/delete', { id: 'writable-default' })
  await call('POST', '/datasources/delete', { id: 'writable-odd' })
  await call('POST', '/datasources/delete', { id: 'writable-ddl' })

  const unknown = await call('GET', '/nope')
  check('unknown route 404', unknown.status === 404)

  const grouped = await call('POST', '/datasources/save', {
    id: 'team-db',
    name: 'Team db',
    group: 'analytics',
    kind: 'sqlite',
    config: { file: 'C:/tmp/team.db' },
  })
  check('save keeps a group label', grouped.body.datasource?.group === 'analytics', grouped.body.datasource?.group)
  const tooLongGroup = await call('POST', '/datasources/save', {
    id: 'team-db-2',
    name: 'Team db 2',
    group: 'x'.repeat(49),
    kind: 'sqlite',
    config: { file: 'C:/tmp/team2.db' },
  })
  check('group length is validated', tooLongGroup.status === 400, tooLongGroup.body.error)

  const bulkGroup = await call('POST', '/datasources/bulk', { action: 'group', ids: ['team-db', 'pg1'], group: 'ops' })
  const groupedIds = ['team-db', 'pg1']
  const groupedOk =
    bulkGroup.status === 200 &&
    bulkGroup.body.affected === 2 &&
    bulkGroup.body.datasources.filter((entry) => groupedIds.includes(entry.id)).every((entry) => entry.group === 'ops')
  check(
    'bulk group moves both sources',
    groupedOk,
    JSON.stringify(bulkGroup.body.datasources?.map((entry) => `${entry.id}=${entry.group}`)),
  )
  // Becoming writable is a pure flag flip — the bulk call carries no schema list.
  const bulkReadOnly = await call('POST', '/datasources/bulk', {
    action: 'readOnly',
    ids: ['team-db'],
    readOnly: false,
  })
  const flipped = bulkReadOnly.body.datasources?.find((entry) => entry.id === 'team-db')
  check('bulk readOnly flips the flag', bulkReadOnly.status === 200 && flipped?.readOnly === false, String(flipped?.readOnly))
  const bulkEmpty = await call('POST', '/datasources/bulk', { action: 'group', ids: [] })
  check('bulk needs at least one id', bulkEmpty.status === 400, bulkEmpty.body.error)
  const bulkUnknownAction = await call('POST', '/datasources/bulk', { action: 'explode', ids: ['team-db'] })
  check('bulk rejects unknown actions', bulkUnknownAction.status === 400, bulkUnknownAction.body.error)
  const bulkDelete = await call('POST', '/datasources/bulk', { action: 'delete', ids: ['team-db', 'pg1'] })
  check(
    'bulk delete removes both sources',
    bulkDelete.status === 200 &&
      bulkDelete.body.affected === 2 &&
      !bulkDelete.body.datasources.some((entry) => entry.id === 'team-db' || entry.id === 'pg1'),
    JSON.stringify(bulkDelete.body.datasources?.map((entry) => entry.id)),
  )

  // Emptying a group deletes it; a group the user made and never filled stays,
  // because that one is a drop target rather than a leftover.
  const groupsAfterBulk = await call('GET', '/groups')
  check(
    'emptying a group through a bulk delete removes it',
    !groupsAfterBulk.body.groups?.includes('ops'),
    JSON.stringify(groupsAfterBulk.body.groups),
  )
  const emptyGroup = await call('POST', '/groups/save', { name: 'staging' })
  check('an empty group can be created', emptyGroup.status === 200 && emptyGroup.body.groups.includes('staging'), emptyGroup.body.error)
  const duplicateGroup = await call('POST', '/groups/save', { name: 'staging' })
  check('duplicate group names are rejected', duplicateGroup.status === 400, duplicateGroup.body.error)
  await new Promise((resolve) => setTimeout(resolve, 5))
  const groupSource = await call('POST', '/datasources/save', {
    id: 'grp-a',
    name: 'Group A',
    group: 'ops',
    kind: 'sqlite',
    config: { file: 'C:/tmp/grp-a.db' },
  })
  check('a source can join a group', groupSource.status === 200 && groupSource.body.datasource?.group === 'ops', groupSource.body.error)
  const renameGroup = await call('POST', '/groups/save', { name: 'operations', from: 'ops' })
  check(
    'renaming a group rewrites its members',
    renameGroup.status === 200 &&
      renameGroup.body.groups.includes('operations') &&
      !renameGroup.body.groups.includes('ops') &&
      renameGroup.body.datasources.every((entry) => entry.group !== 'ops'),
    JSON.stringify(renameGroup.body.groups),
  )
  const dropGroup = await call('POST', '/groups/delete', { name: 'operations' })
  check(
    'deleting a group ungroups its sources',
    dropGroup.status === 200 &&
      !dropGroup.body.groups.includes('operations') &&
      dropGroup.body.datasources.every((entry) => !entry.group),
    JSON.stringify(dropGroup.body.groups),
  )
  const unknownGroup = await call('POST', '/groups/delete', { name: 'nope' })
  check('deleting an unknown group is a 404', unknownGroup.status === 404, unknownGroup.body.error)

  // The same rule on the single-source path: the group a source was the last
  // member of goes away, while a group that was empty before the delete is a
  // drop target the user made and has to stay.
  await call('POST', '/datasources/save', {
    id: 'solo-a',
    name: 'Solo A',
    group: 'solo',
    kind: 'sqlite',
    config: { file: 'C:/tmp/solo-a.db' },
  })
  const groupsWithSolo = await call('GET', '/groups')
  check('a group appears with its first source', groupsWithSolo.body.groups?.includes('solo'), JSON.stringify(groupsWithSolo.body.groups))
  await call('POST', '/datasources/delete', { id: 'solo-a' })
  const groupsAfterSolo = await call('GET', '/groups')
  check(
    'deleting the last source in a group removes it',
    !groupsAfterSolo.body.groups?.includes('solo'),
    JSON.stringify(groupsAfterSolo.body.groups),
  )
  check(
    'a group that was already empty survives a delete',
    groupsAfterSolo.body.groups?.includes('staging'),
    JSON.stringify(groupsAfterSolo.body.groups),
  )

  const first = await call('POST', '/datasources/save', {
    id: 'order-a',
    name: 'Order A',
    kind: 'sqlite',
    config: { file: sqliteFile },
    readOnly: true,
  })
  await call('POST', '/datasources/save', {
    id: 'order-b',
    name: 'Order B',
    kind: 'sqlite',
    config: { file: sqliteFile },
    readOnly: true,
  })
  const before = await call('GET', '/datasources')
  const beforeOrder = before.body.datasources.map((item) => item.id)
  const reordered = await call('POST', '/datasources/reorder', { ids: [...beforeOrder].reverse() })
  const afterOrder = reordered.body.datasources.map((item) => item.id)
  check(
    'reorder stores the requested order',
    reordered.status === 200 && afterOrder[0] === beforeOrder[beforeOrder.length - 1],
    `${beforeOrder.join(',')} -> ${afterOrder.join(',')}`,
  )
  check(
    'reorder keeps every source',
    afterOrder.length === beforeOrder.length && beforeOrder.every((id) => afterOrder.includes(id)),
    afterOrder.join(','),
  )
  const partial = await call('POST', '/datasources/reorder', { ids: [afterOrder[0]] })
  check(
    'reorder keeps the sources it was not told about',
    partial.status === 200 && partial.body.datasources.length === afterOrder.length,
    String(partial.body.datasources.length),
  )
  const emptyReorder = await call('POST', '/datasources/reorder', { ids: [] })
  check('reorder needs at least one id', emptyReorder.status === 400, emptyReorder.body.error)
  /* A row the page no longer knows about must not be dropped on the floor: the
     answer said ok while nothing it named had moved. */
  const strayReorder = await call('POST', '/datasources/reorder', { ids: ['no-such-source', afterOrder[0]] })
  check(
    'reorder refuses an unknown id instead of silently skipping it',
    strayReorder.status === 400 && /no-such-source/.test(String(strayReorder.body.error)),
    `${strayReorder.status} ${strayReorder.body.error}`,
  )
  await call('POST', '/datasources/delete', { id: 'order-a' })
  await call('POST', '/datasources/delete', { id: 'order-b' })

  // A registry from the allow/deny build carries `schemas: { mode, names }`, and
  // one from the writable-schemas build carries `writableSchemas`. Neither key is
  // read anymore — writes are no longer scoped to a schema list — so both are
  // dropped on mount and nothing is carried over.
  const legacyDir = await mkdtemp(join(tmpdir(), 'dbmcp-legacy-'))
  await writeFile(
    join(legacyDir, 'datasources.json'),
    JSON.stringify({
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      groups: [],
      datasources: [
        {
          id: 'legacy-allow',
          name: 'Legacy allow',
          kind: 'sqlite',
          config: { file: 'C:/tmp/legacy-allow.db' },
          readOnly: true,
          schemas: { mode: 'allow', names: ['main', 'sales'] },
        },
        {
          id: 'legacy-deny',
          name: 'Legacy deny',
          kind: 'sqlite',
          config: { file: 'C:/tmp/legacy-deny.db' },
          readOnly: true,
          schemas: { mode: 'deny', names: ['hr'] },
        },
        {
          id: 'legacy-writable',
          name: 'Legacy writable',
          kind: 'sqlite',
          config: { file: 'C:/tmp/legacy-writable.db' },
          readOnly: true,
          writableSchemas: ['main'],
        },
      ],
    }),
    'utf8',
  )
  const legacyHost = createHost({ dir: legacyDir, config: { probeTimeoutMs: 5000 } })
  const legacyServer = createServer((req, res) => legacyHost.handle(req, res))
  await listenForFetch(legacyServer)
  const legacyBase = `http://127.0.0.1:${legacyServer.address().port}/plugins/db-mcp/api`
  try {
    // The migration is fired without being awaited, so give it a moment to land
    // before the first read; the registry write is a single atomic rename.
    await new Promise((resolve) => setTimeout(resolve, 300))
    const listed = await fetchJson(`${legacyBase}/datasources`)
    const allowRow = (listed.datasources || []).find((item) => item.id === 'legacy-allow')
    const denyRow = (listed.datasources || []).find((item) => item.id === 'legacy-deny')
    const writableRow = (listed.datasources || []).find((item) => item.id === 'legacy-writable')
    check(
      'an allow list is not carried over',
      allowRow && allowRow.writableSchemas === undefined,
      JSON.stringify(allowRow && allowRow.writableSchemas),
    )
    check(
      'a deny list is not carried over either',
      denyRow && denyRow.writableSchemas === undefined,
      JSON.stringify(denyRow && denyRow.writableSchemas),
    )
    check(
      'a writable-schemas list is dropped too',
      writableRow && writableRow.writableSchemas === undefined,
      JSON.stringify(writableRow && writableRow.writableSchemas),
    )
    const rewritten = JSON.parse(await readFile(join(legacyDir, 'datasources.json'), 'utf8'))
    check(
      'the legacy schemas key is dropped from the file',
      rewritten.datasources.every((item) => !('schemas' in item) && !('writableSchemas' in item)),
      JSON.stringify(rewritten.datasources.map((item) => Object.keys(item).includes('schemas'))),
    )
  } finally {
    await new Promise((resolve) => legacyServer.close(resolve))
    await rm(legacyDir, { recursive: true, force: true })
  }
} finally {
  await new Promise((resolve) => server.close(resolve))
  const failed = results.filter((entry) => !entry.ok)
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
  if (failed.length > 0) {
    console.log(`runtime dir kept for inspection: ${dir}`)
    process.exitCode = 1
  } else if (keep) {
    console.log(`runtime dir: ${dir}`)
  } else {
    await rm(dir, { recursive: true, force: true })
    await rm(dbeaverHome, { recursive: true, force: true })
  }
  // Let libuv unwind the sockets and timers before the process exits: exiting
  // straight after a failure trips an assertion inside win/async.c.
  await new Promise((resolve) => setTimeout(resolve, 250))
}
