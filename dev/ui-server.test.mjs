/**
 * Tests for the standalone web server behind `dsh-db-mcp ui`.
 *
 * The point of this page is that it works without DSH. The point of these tests
 * is that "without DSH" does not also mean "without any of the guards DSH gets
 * from living inside it": a page on 127.0.0.1 is reachable by every other
 * program on the machine and by every other web page in the same browser, so
 * the token, the Host check and the Origin check are the whole difference
 * between a management page and a remote-controlled one.
 *
 * Two kinds of check live here:
 *
 *   - HTTP behaviour, driven in-process through `start()` so a request can be
 *     written by hand with a wrong Host, a missing Origin or no token;
 *   - process behaviour, driven by spawning the real entry point, because the
 *     terminal requirement and the exit status are part of the contract.
 *
 * Every check that hides something asserts the REFUSAL, not the hidden control:
 * a page that merely stops drawing a button still has a route behind it.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SESSION_HEADER, start } from '../ui/server.mjs'
import { resolveTestPython } from './python.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const serverFile = join(root, 'ui', 'server.mjs')

let passed = 0
let failed = 0
const failures = []
const skipped = []

function check(name, condition, detail) {
  if (condition) {
    passed += 1
    console.log(`  ok   ${name}`)
  } else {
    failed += 1
    failures.push(name + (detail ? ` — ${detail}` : ''))
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

function skip(name, why) {
  skipped.push(`${name} — ${why}`)
  console.log(`  skip ${name} — ${why}`)
}

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'dbmcp-ui-'))
  const runtime = join(dir, 'runtime')
  mkdirSync(runtime, { recursive: true })
  return { dir, runtime, remove: () => rmSync(dir, { recursive: true, force: true }) }
}

/**
 * One request written by hand: node's `fetch` refuses to set `Host` and adds an
 * `Origin` of its own, and those two headers are exactly what has to be varied.
 */
function raw(port, { method = 'GET', path = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method,
        path,
        headers: {
          ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}),
          ...headers,
        },
      },
      (response) => {
        let text = ''
        response.on('data', (chunk) => {
          text += String(chunk)
        })
        response.on('end', () => {
          let json = null
          try {
            json = JSON.parse(text)
          } catch {
            json = null
          }
          resolve({ status: response.statusCode, headers: response.headers, text, json })
        })
      },
    )
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

/** The headers a legitimate page would send: the token, and this exact origin. */
function page(app, extra = {}) {
  return { [SESSION_HEADER]: app.token, origin: app.origin, ...extra }
}

function api(app, path, options = {}) {
  return raw(app.port, {
    path: `/plugins/db-mcp/api${path}`,
    ...options,
    headers: { ...(options.headers || {}) },
  })
}

/**
 * Run `ui/shell.js` the way a browser would, against a fake DOM and a recording
 * fetch. Returns a handle whose `settle()` reports what the shell ended up
 * doing, and the headers it put on the panel's own first request.
 *
 * `window` is the context's global object on purpose: the shell is written for
 * a browser, where `window.location`, `window.fetch` and the bare `fetch` are
 * the same thing. A context that made them different would test a different
 * program.
 */
async function openShell({ hash = '', stored = null, answer = { status: 200, body: {} } } = {}) {
  const element = () => ({
    children: [],
    style: {},
    textContent: '',
    attributes: {},
    setAttribute(name, value) {
      this.attributes[name] = String(value)
    },
    getAttribute(name) {
      return this.attributes[name]
    },
    appendChild(child) {
      this.children.push(child)
      return child
    },
    querySelector(selector) {
      const marker = selector.replace(/^\[|\]$/g, '')
      return this.children.find((child) => marker in child.attributes) || null
    },
  })

  const pageRoot = element()
  const record = { exchanges: 0, hashAtExchange: null, apiHeaders: [], apiCalls: 0 }

  const storage = new Map()
  if (stored !== null) storage.set('db-mcp-ui-token', stored)

  const context = {
    console,
    setTimeout,
    clearTimeout,
    URL,
    Headers,
    JSON,
    Promise,
    Error,
    String,
    Object,
    Array,
    Set,
    Math,
    Number,
    Date,
    RegExp,
    isNaN,
    parseInt,
    encodeURIComponent,
    decodeURIComponent,
    navigator: { language: 'en-US' },
    document: {
      readyState: 'complete',
      documentElement: { style: { colorScheme: 'light', setProperty: () => {} } },
      getElementById: (id) => (id === 'root' ? pageRoot : null),
      createElement: () => element(),
      addEventListener: () => {},
    },
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
  }

  const location = {
    hash,
    pathname: '/',
    search: '',
    origin: 'http://127.0.0.1:1',
    href: `http://127.0.0.1:1/${hash}`,
  }
  const history = {
    replaceState: (_state, _title, url) => {
      location.href = `http://127.0.0.1:1${url}`
      location.hash = ''
      location.pathname = String(url || '/').split('?')[0]
      location.search = url && url.includes('?') ? '?' + url.split('?')[1] : ''
    },
  }

  context.window = context
  context.location = location
  context.history = history
  /* The shell refuses to run at all without the two React globals, and this
     harness is about the session, not about rendering. A module-shaped stub is
     enough: mount() failing afterwards is swallowed by boot().catch, which is
     exactly the "panel never rendered" case these checks do not assert. */
  context.React = { createElement: () => null }
  context.ReactDOM = { createRoot: () => ({ render: () => {} }) }

  /* The one network boundary: the shell's ticket exchange, and whatever the
     panel asks for afterwards. Both record what actually crossed. */
  context.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input && input.url
    const options = init || {}
    const path = (() => {
      try {
        return new URL(url, location.origin).pathname
      } catch {
        return ''
      }
    })()

    if (path === '/ui/session') {
      record.exchanges += 1
      record.hashAtExchange = context.location.hash
      const body = answer && answer.body ? answer.body : {}
      return {
        ok: answer.status === 200,
        status: answer.status,
        json: async () => body,
      }
    }

    record.apiCalls += 1
    const headers = new Headers(options.headers || {})
    const token = headers.get('x-db-mcp-token')
    record.apiHeaders.push(token)
    const status = scenarioStatus
    return {
      ok: status === 200,
      status,
      json: async () => ({ ok: status === 200 }),
    }
  }

  /* A panel request to this path answers the way the chosen scenario says the
     server would: a good token works, a stale one is 401. */
  let scenarioStatus = 200
  if (stored !== null && answer.status === 401) scenarioStatus = 401

  const vm = await import('node:vm')
  vm.createContext(context)
  const source = readFileSync(join(root, 'ui', 'shell.js'), 'utf8')
  let thrown = null
  try {
    vm.runInContext(source, context, { filename: 'ui/shell.js' })
  } catch (error) {
    thrown = error
  }

  return {
    async settle() {
      /* Let boot() run: startSession resolves, then mount() fails because no
         client.js was loaded — that failure is the harness's, not the shell's,
         so it is swallowed by boot().catch and must not be read as a refusal. */
      for (let tick = 0; tick < 8; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0))
      if (thrown) throw thrown

      /* Now make the request the panel would make first. This is what proves
         the wrapper, not just the exchange. */
      record.headerSent = false
      try {
        await context.window.fetch('/plugins/db-mcp/api/health', { headers: { accept: 'application/json' } })
        record.headerSent = record.apiHeaders.length > 0 && record.apiHeaders[record.apiHeaders.length - 1] !== null
      } catch {
        record.headerSent = false
      }

      return {
        header: record.apiHeaders.length ? record.apiHeaders[record.apiHeaders.length - 1] : null,
        headerSent: record.headerSent === true,
        apiHeaders: record.apiHeaders,
        exchanges: record.exchanges,
        hash: context.location.hash,
        storedAfter: storage.has('db-mcp-ui-token') ? storage.get('db-mcp-ui-token') : null,
        refused: Boolean(pageRoot.querySelector('[data-dbmcp-startup-error]')),
        expired: Boolean(pageRoot.querySelector('[data-dbmcp-session-error]')),
      }
    },
    dispose() {
      storage.clear()
    },
  }
}

/** Run the real entry point until it exits. */
function runProcess(args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [serverFile, ...args], {
      cwd: root,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => child.kill(), 20000)
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk)
    })
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    child.on('exit', (code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal, stdout, stderr })
    })
  })
}

function fakeDbeaver(dir) {
  /* A workspace laid out like the real one, with a connection nobody owns. */
  const general = join(dir, 'workspace6', 'General', '.dbeaver')
  mkdirSync(general, { recursive: true })
  writeFileSync(
    join(general, 'data-sources.json'),
    JSON.stringify({
      folders: {},
      connections: {
        'sqlite-1': {
          id: 'sqlite-1',
          name: 'sandbox',
          provider: 'sqlite',
          driver: 'sqlite_jdbc',
          configuration: { url: `jdbc:sqlite:${join(dir, 'sandbox.db')}` },
        },
      },
    }),
    'utf8',
  )
  return dir
}

/** A pid that is certainly gone: a child we started and let exit. */
function deadPid() {
  const child = spawnSync(process.execPath, ['-e', ''], { stdio: 'ignore' })
  return child.pid
}

/** Wait until a pid we spawned has actually exited. */
async function waitForPid(pid, ms) {
  const deadline = Date.now() + ms
  for (;;) {
    try {
      process.kill(pid, 0)
    } catch {
      return true
    }
    if (Date.now() >= deadline) return false
    await new Promise((done) => setTimeout(done, 50))
  }
}

/** A socket that accepts a connection and then says nothing, ever. */
function silentListener() {
  const sockets = new Set()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => {})
    socket.on('close', () => sockets.delete(socket))
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        close: () =>
          new Promise((done) => {
            for (const socket of sockets) socket.destroy()
            server.close(() => done())
          }),
      })
    })
  })
}

/**
 * Point a sandbox runtime at the interpreter that has the server's drivers.
 *
 * `createHost` looks for `<runtime>/.venv` before falling back to `python` on
 * PATH, so a link is enough — the same discovery a real user's runtime gets
 * from `dsh-db-mcp setup`, without paying for a second venv per test. The link
 * is removed before the sandbox is deleted, because a recursive delete that
 * followed it would take the real venv with it.
 */
function linkVenv(runtime) {
  const found = resolveTestPython()
  if (!found || !/\.venv[\\/]/.test(found.python)) return null
  const venvRoot = dirname(dirname(found.python))
  const link = join(runtime, '.venv')
  try {
    symlinkSync(venvRoot, link, 'junction')
  } catch {
    return null
  }
  return {
    python: found.python,
    remove: () => {
      try {
        unlinkSync(link)
      } catch {
        /* already gone */
      }
    },
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code !== 'ESRCH'
  }
}

/* `ss -ltnp` prints one row per listening socket, ending in
   `users:(("node",pid=4242,fd=21))`; the fourth field is the local address. */
function portsFromSs(text, pid) {
  const ports = []
  for (const line of String(text || '').split('\n')) {
    if (!line.includes(`pid=${pid},`)) continue
    const fields = line.trim().split(/\s+/)
    const match = /:(\d+)$/.exec(fields[3] || '')
    if (match) ports.push(Number(match[1]))
  }
  return ports
}

/* `lsof -nP -iTCP -sTCP:LISTEN` prints a header then rows such as
   `node 4242 me 21u IPv4 0x1234 0t0 TCP 127.0.0.1:41789 (LISTEN)`. */
function portsFromLsof(text) {
  const ports = []
  for (const line of String(text || '').split('\n').slice(1)) {
    const match = /:(\d+)\s*\(LISTEN\)/.exec(line)
    if (match) ports.push(Number(match[1]))
  }
  return ports
}

/**
 * The ports this process is listening on, asked of the operating system.
 *
 * Node has no portable "list my own sockets", so this shells out to whatever
 * the platform offers. Returning null rather than an empty list matters: an
 * empty list means "nothing is listening", and a count invented from the code
 * under test would prove nothing at all.
 */
function listeningPorts() {
  if (process.platform === 'win32') {
    const script =
      `$p = Get-NetTCPConnection -State Listen -OwningProcess ${process.pid} -ErrorAction SilentlyContinue; ` +
      `($p | Select-Object -ExpandProperty LocalPort) -join ','`
    const found = spawnSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8' })
    const ports = String(found.stdout || '')
      .trim()
      .split(',')
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value) && value > 0)
    return { tool: 'Get-NetTCPConnection', ports }
  }

  if (process.platform === 'linux') {
    /* `-p` is what makes the pid appear; without it this would always report
       an empty list and the check would pass for the wrong reason. */
    const found = spawnSync('ss', ['-ltnpH'], { encoding: 'utf8' })
    if (found.status !== 0) return null
    return { tool: 'ss -ltnpH', ports: portsFromSs(found.stdout, process.pid) }
  }

  if (process.platform === 'darwin') {
    const found = spawnSync('lsof', ['-nP', '-a', '-p', String(process.pid), '-iTCP', '-sTCP:LISTEN'], { encoding: 'utf8' })
    if (found.status !== 0 && !found.stdout) return null
    return { tool: 'lsof -iTCP -sTCP:LISTEN', ports: portsFromLsof(found.stdout) }
  }

  return null
}

async function main() {
  console.log('ui/server.mjs')

  /* --- 1. without a directory it refuses and explains -------------------- */
  {
    /* CI exports DB_MCP_RUNTIME for the whole job, and the server treats that
       variable as an explicit choice — so "nothing was named" has to clear it
       here rather than inherit the runner's. */
    const plain = await runProcess([], { DB_MCP_RUNTIME: '' })
    check('no --dir exits non-zero', plain.code !== 0, `code=${plain.code} signal=${plain.signal}`)
    check(
      'no --dir needs a terminal, because the start link is printed once and expires',
      /interactive terminal/.test(plain.stderr),
      plain.stderr.trim().split('\n')[0],
    )
    check('no --dir prints no address on stdout', !/http:\/\/127\.0\.0\.1/.test(plain.stdout), plain.stdout.trim())

    /* The refusal has to name both ways of naming it, and the lack of a
       default, or the message does not tell the reader what to do. */
    let direct = null
    try {
      await start({})
    } catch (error) {
      direct = error
    }
    check('start() without a directory rejects', Boolean(direct), direct ? 'rejected' : 'resolved')
    check(
      'the rejection names --dir and the variable',
      Boolean(direct) && /--dir/.test(direct.message) && /DB_MCP_RUNTIME/.test(direct.message),
      direct ? direct.message : '',
    )
    check(
      'the rejection says there is no default',
      Boolean(direct) && /no default/.test(direct.message),
      direct ? direct.message : '',
    )
    check('the rejection carries a code a caller can branch on', Boolean(direct) && direct.code === 'no_runtime_dir')

    let empty = null
    try {
      await start({ dir: '' })
    } catch (error) {
      empty = error
    }
    check('an empty --dir is refused too', Boolean(empty) && empty.code === 'no_runtime_dir')
  }

  /* --- 2. the token is the only way in ---------------------------------- */
  {
    const box = sandbox()
    let app
    try {
      app = await start({ dir: box.runtime })
      check('the start URL carries the ticket in the fragment', /\/#t=[\w-]+$/.test(app.startUrl), app.startUrl)
      check(
        'the ticket never reaches the server',
        !(await raw(app.port, { path: '/plugins/db-mcp/api/datasources' })).text.includes(app.ticket),
      )

      const noToken = await api(app, '/datasources')
      check(
        'GET without a token is refused, not served',
        noToken.status === 401 && noToken.json && noToken.json.code === 'bad_token',
        `status=${noToken.status} body=${noToken.text.slice(0, 120)}`,
      )

      const wrong = await api(app, '/datasources', { headers: { [SESSION_HEADER]: 'nope' } })
      check('a wrong token is refused', wrong.status === 401 && wrong.json.code === 'bad_token', `status=${wrong.status}`)

      const swapped = await raw(app.port, {
        path: '/plugins/db-mcp/api/datasources',
        headers: { authorization: `Bearer ${app.token}` },
      })
      check(
        'a token in the wrong place does not count',
        swapped.status === 401,
        `status=${swapped.status}`,
      )

      const exchange = await raw(app.port, {
        method: 'POST',
        path: '/ui/session',
        headers: { origin: app.origin },
        body: { ticket: app.ticket },
      })
      check('the ticket exchanges for a token', exchange.status === 200 && exchange.json.token === app.token, `status=${exchange.status}`)
      check('the exchange reports it happened', app.exchanged === true)

      /* The start link is good until it expires, not until it is first used: a
         second tab, or a reload whose token was lost, trades the same ticket
         again and gets the same session. */
      const replay = await raw(app.port, {
        method: 'POST',
        path: '/ui/session',
        headers: { origin: app.origin },
        body: { ticket: app.ticket },
      })
      check(
        'the same start link still works a second time',
        replay.status === 200 && replay.json.token === app.token,
        `status=${replay.status} body=${replay.text.slice(0, 120)}`,
      )

      const forged = await raw(app.port, {
        method: 'POST',
        path: '/ui/session',
        headers: { origin: app.origin },
        body: { ticket: 'not-the-ticket' },
      })
      check('a forged ticket is refused', forged.status === 403 && forged.json.code === 'bad_ticket', `status=${forged.status}`)

      const served = await api(app, '/datasources', { headers: page(app) })
      check('the token lets the page read', served.status === 200 && Array.isArray(served.json.datasources), `status=${served.status}`)
    } finally {
      if (app) await app.close()
      box.remove()
    }
  }

  /* --- 2b. the start link ends by the clock, not by being used ---------- */
  {
    const box = sandbox()
    let app
    try {
      /* Ten minutes is the rule; a test cannot wait ten minutes, so the TTL is
         passed in. What this proves is that the deadline is enforced at all —
         the same code path that ends the real link. */
      app = await start({ dir: box.runtime, ticketTtlMs: 120 })
      const early = await raw(app.port, {
        method: 'POST',
        path: '/ui/session',
        headers: { origin: app.origin },
        body: { ticket: app.ticket },
      })
      check('a start link inside its window is accepted', early.status === 200 && early.json.token === app.token, `status=${early.status}`)

      await new Promise((done) => setTimeout(done, 260))

      const late = await raw(app.port, {
        method: 'POST',
        path: '/ui/session',
        headers: { origin: app.origin },
        body: { ticket: app.ticket },
      })
      check(
        'the same start link is refused once its window has passed',
        late.status === 403 && late.json.code === 'bad_ticket',
        `status=${late.status} body=${late.text.slice(0, 160)}`,
      )
      check(
        'the refusal names expiry, not misuse',
        typeof late.json.error === 'string' && /expired/.test(late.json.error),
        String(late.json && late.json.error),
      )
    } finally {
      if (app) await app.close()
      box.remove()
    }
  }

  /* --- 3. Host and Origin: a rebound name or another page gets nothing --- */
  {
    const box = sandbox()
    let app
    try {
      app = await start({ dir: box.runtime })
      const foreign = await raw(app.port, {
        path: '/plugins/db-mcp/api/datasources',
        headers: { host: 'evil.example', [SESSION_HEADER]: app.token },
      })
      check(
        'a foreign Host header is refused even with the token',
        foreign.status === 421,
        `status=${foreign.status} body=${foreign.text.slice(0, 120)}`,
      )

      const loopbackName = await raw(app.port, {
        path: '/plugins/db-mcp/api/datasources',
        headers: { host: `localhost:${app.port}`, [SESSION_HEADER]: app.token },
      })
      check(
        'localhost is not 127.0.0.1 here, so it is refused too',
        loopbackName.status === 421,
        `status=${loopbackName.status}`,
      )

      const noOrigin = await api(app, '/settings', { method: 'POST', headers: { [SESSION_HEADER]: app.token }, body: { auditLog: true } })
      check(
        'a write without an Origin is refused',
        noOrigin.status === 403 && noOrigin.json.code === 'bad_origin',
        `status=${noOrigin.status} body=${noOrigin.text.slice(0, 120)}`,
      )

      const wrongOrigin = await api(app, '/settings', {
        method: 'POST',
        headers: { [SESSION_HEADER]: app.token, origin: 'http://evil.example' },
        body: { auditLog: true },
      })
      check('a write from another origin is refused', wrongOrigin.status === 403 && wrongOrigin.json.code === 'bad_origin', `status=${wrongOrigin.status}`)

      const goodOrigin = await api(app, '/settings', { method: 'POST', headers: page(app), body: { auditLog: true } })
      check('the page itself may write', goodOrigin.status === 200 && goodOrigin.json.ok === true, `status=${goodOrigin.status}`)

      const sessionNoOrigin = await raw(app.port, { method: 'POST', path: '/ui/session', body: { ticket: app.ticket } })
      check('the exchange needs an Origin as well', sessionNoOrigin.status === 403 && sessionNoOrigin.json.code === 'bad_origin', `status=${sessionNoOrigin.status}`)
    } finally {
      if (app) await app.close()
      box.remove()
    }
  }

  /* --- 4. what DSH adds is refused at the API, not just hidden ---------- */
  {
    const box = sandbox()
    let app
    try {
      app = await start({ dir: box.runtime })
      const health = await api(app, '/health', { headers: page(app) })
      check('health answers without a Python process', health.status === 200, `status=${health.status}`)
      check('health says this page runs standalone', health.json && health.json.standalone === true, JSON.stringify(health.json && health.json.standalone))

      const routes = [
        ['GET', '/scopes'],
        ['POST', '/scopes'],
        ['POST', '/scopes/delete'],
        ['POST', '/scopes/clear'],
        ['POST', '/http/start'],
        ['POST', '/http/stop'],
        ['GET', '/http/status'],
      ]
      for (const [method, path] of routes) {
        const answer = await api(app, path, {
          method,
          headers: page(app),
          ...(method === 'POST' ? { body: {} } : {}),
        })
        check(
          `${method} ${path} is refused as DSH-only`,
          answer.status === 404 && answer.json && answer.json.code === 'dsh_only',
          `status=${answer.status} body=${answer.text.slice(0, 100)}`,
        )
      }

      /* Claude Desktop ships on Windows and macOS only, so naming it here made
         this assertion hold on two platforms and 404 (`unknown client`) on
         Linux — a platform difference leaking into a test about transports.
         Claude Code is in the list everywhere. */
      const httpEntry = await api(app, '/clients/configure', {
        method: 'POST',
        headers: page(app),
        body: { client: 'claude-code', transport: 'http' },
      })
      check(
        'only the stdio entry can be written',
        httpEntry.status === 400 && httpEntry.json.code === 'dsh_only',
        `status=${httpEntry.status} body=${httpEntry.text.slice(0, 120)}`,
      )

      const tools = await api(app, '/tools', { headers: page(app) })
      check('the tool list still answers', tools.status === 200 && Array.isArray(tools.json.tools), `status=${tools.status}`)
      check('the tool list is not empty', Boolean(tools.json && tools.json.tools && tools.json.tools.length), `${tools.json && tools.json.tools && tools.json.tools.length}`)

      /* The runtime directory is shared with any DSH sharing it. Three fields in
         /settings only mean something where DSH runs — the tool switch is read by
         an agent that does not exist here, and the HTTP endpoint is what DSH's own
         stdio child provides — so the page must be refused and, more importantly,
         the file must not change. A refusal that still wrote would be worse than
         no refusal at all, because the page would look like it had failed. */
      const settingsFile = join(box.runtime, 'settings.json')
      /* Written first through the fields the page does own, so this compares
         against a real file rather than against its absence. */
      const seed = await api(app, '/settings', { method: 'POST', headers: page(app), body: { auditLog: true, allowWrite: false } })
      check('settings: the fields it does own still write', seed.status === 200 && seed.json.ok === true, `status=${seed.status}`)
      const before = existsSync(settingsFile) ? readFileSync(settingsFile, 'utf8') : null
      check('settings: the file exists before the DSH-only attempt', before !== null)
      for (const field of ['disabledTools', 'httpEnabled', 'httpPort']) {
        const body = field === 'disabledTools' ? { disabledTools: ['query'] } : field === 'httpEnabled' ? { httpEnabled: false } : { httpPort: 9999 }
        const answer = await api(app, '/settings', { method: 'POST', headers: page(app), body })
        check(
          `settings: ${field} is refused as DSH-only`,
          answer.status === 400 && answer.json && answer.json.code === 'dsh_only',
          `status=${answer.status} body=${answer.text.slice(0, 120)}`,
        )
      }
      const mixed = await api(app, '/settings', {
        method: 'POST',
        headers: page(app),
        body: { auditLog: true, disabledTools: [], httpPort: 8765 },
      })
      check(
        'settings: one DSH-only field refuses the whole request',
        mixed.status === 400 && mixed.json.code === 'dsh_only',
        `status=${mixed.status} body=${mixed.text.slice(0, 140)}`,
      )
      const after = existsSync(settingsFile) ? readFileSync(settingsFile, 'utf8') : null
      check('settings: the file is byte-for-byte unchanged', after === before, `${String(before).slice(0, 120)} -> ${String(after).slice(0, 120)}`)
      /* `writeSettings` fills every known field, so the honest comparison is
         "what the seed wrote" against "what is there now", not a guess about
         which keys exist. */
      const beforeJson = JSON.parse(before)
      const afterJson = JSON.parse(after)
      check(
        'settings: the tool switch is untouched on disk',
        JSON.stringify(afterJson.disabledTools) === JSON.stringify(beforeJson.disabledTools),
        `${JSON.stringify(beforeJson.disabledTools)} -> ${JSON.stringify(afterJson.disabledTools)}`,
      )
      check('settings: the HTTP port is untouched on disk', afterJson.httpPort === beforeJson.httpPort, `${beforeJson.httpPort} -> ${afterJson.httpPort}`)
      check('settings: the HTTP switch is untouched on disk', afterJson.httpEnabled === beforeJson.httpEnabled, `${beforeJson.httpEnabled} -> ${afterJson.httpEnabled}`)

      /* After the refusals, the same field still works — the refusal is about
         the DSH-only fields, not about refusing the route. */
      const shared = await api(app, '/settings', { method: 'POST', headers: page(app), body: { auditLog: false } })
      check('settings: the route still works after a refusal', shared.status === 200 && shared.json.ok === true, `status=${shared.status}`)
      check('settings: that write reached the file', JSON.parse(readFileSync(settingsFile, 'utf8')).auditLog === false)
    } finally {
      if (app) await app.close()
      box.remove()
    }
  }

  /* --- 4b. the page writes the launcher entry the CLI writes ------------ */
  {
    const box = sandbox()
    const clientFile = join(box.dir, 'cursor.json')
    /* A client file inside the sandbox: this must never touch the real
       ~/.cursor/mcp.json that the person running the tests actually uses. */
    writeFileSync(clientFile, JSON.stringify({ mcpServers: { other: { command: 'npx', args: ['keep-me'] } }, theme: 'dark' }, null, 2))
    let app
    try {
      app = await start({
        dir: box.runtime,
        clientTargets: [{ id: 'cursor', label: 'Cursor', shape: 'mcpServers', file: clientFile }],
      })
      /* The page posts no `launcher`: in standalone mode the server must force
         the launcher anyway, because a bare `python` command is what an upgrade
         breaks and the page has no other chance to get this right. */
      const written = await api(app, '/clients/configure', {
        method: 'POST',
        headers: page(app),
        body: { client: 'cursor', transport: 'stdio' },
      })
      check('page client-config: answers 200', written.status === 200 && written.json.ok === true, `status=${written.status} body=${written.text.slice(0, 200)}`)

      const config = JSON.parse(readFileSync(clientFile, 'utf8'))
      const entry = (config.mcpServers || {})['dsh-db-mcp'] || {}
      check(
        'page client-config: the entry starts node',
        entry.command === 'node',
        JSON.stringify(entry.command),
      )
      check(
        'page client-config: the entry points at the launcher',
        Array.isArray(entry.args) && String(entry.args[0]).endsWith('dsh-db-mcp-launcher.mjs') && entry.args[1] === 'mcp',
        JSON.stringify(entry.args),
      )
      check(
        'page client-config: the entry pins the runtime directory',
        entry.env && entry.env.DB_MCP_RUNTIME === box.runtime,
        JSON.stringify(entry.env),
      )
      check(
        'page client-config: the other entries in the file survive',
        Boolean(config.mcpServers.other) && config.theme === 'dark',
        JSON.stringify(config),
      )

      /* The launcher resolves the package on every start through install.json.
         An entry written without it names a file that fails with "cannot find
         dsh-db-mcp", which is exactly what the page used to do. */
      const pointerFile = join(box.runtime, 'install.json')
      check('page client-config: install.json is written', existsSync(pointerFile))
      if (existsSync(pointerFile)) {
        const pointer = JSON.parse(readFileSync(pointerFile, 'utf8'))
        check('page client-config: install.json names the package root', typeof pointer.packageRoot === 'string' && pointer.packageRoot.length > 0, JSON.stringify(pointer.packageRoot))
        check('page client-config: install.json records the install mode', ['global', 'project', 'source'].includes(pointer.mode), String(pointer.mode))
        check('page client-config: install.json carries no npx cache path', !/[\\/]_npx[\\/]/.test(String(pointer.packageRoot)), String(pointer.packageRoot))
      }
      const launcher = join(box.runtime, 'dsh-db-mcp-launcher.mjs')
      check('page client-config: the launcher file exists', existsSync(launcher))
      check('page client-config: the response names the pointer', written.json.installPointer === pointerFile, String(written.json.installPointer))

      /* The proof that matters is that the file this page wrote can be run.
         `help` is the one subcommand that needs no Python, so this proves the
         launcher resolved the package rather than only that a file exists. */
      if (existsSync(launcher)) {
        const ran = spawnSync(process.execPath, [launcher, 'help'], { encoding: 'utf8', timeout: 60000 })
        check(
          'page client-config: the launcher it wrote actually runs',
          ran.status === 0 && /dsh-db-mcp/.test(String(ran.stdout) + String(ran.stderr)),
          `status=${ran.status} ${String(ran.stderr || ran.stdout).slice(0, 240)}`,
        )
      }

      /* An npx cache path is keyed by a hash and gets collected: the entry would
         stop working after `npm cache clean`, so the page refuses rather than
         writes one. Injected through a temporary package directory. */
      const npxRoot = join(box.dir, '_npx', 'a1b2c3', 'node_modules', 'dsh-db-mcp')
      mkdirSync(join(npxRoot, 'src'), { recursive: true })
      writeFileSync(join(npxRoot, 'src', 'cli.js'), '// stand-in\n')
      const npxApp = await start({
        dir: join(box.dir, 'npx-runtime'),
        packageDir: npxRoot,
        clientTargets: [{ id: 'cursor', label: 'Cursor', shape: 'mcpServers', file: join(box.dir, 'npx-cursor.json') }],
      })
      try {
        const refused = await api(npxApp, '/clients/configure', {
          method: 'POST',
          headers: page(npxApp),
          body: { client: 'cursor', transport: 'stdio' },
        })
        check(
          'page client-config: an npx cache path is refused',
          refused.status === 400 && refused.json.code === 'npx_cache',
          `status=${refused.status} body=${refused.text.slice(0, 160)}`,
        )
        check(
          'page client-config: the npx refusal writes no pointer',
          !existsSync(join(box.dir, 'npx-runtime', 'install.json')),
        )
      } finally {
        await npxApp.close()
      }

      /* A bare stdio entry — the one the DSH panel still offers — used to put
         the Python probe's result record where a command string belongs, so the
         client file said `[object Object]` and could not start. */
      const bare = await app.host.cli.stdioEntry({ preview: true })
      check('a bare stdio entry commands a string', typeof bare.command === 'string', `typeof=${typeof bare.command}`)
      check('a bare stdio entry commands no probe record', bare.command !== '[object Object]' && !/^\{/.test(bare.command), String(bare.command))
    } finally {
      if (app) await app.close()
      box.remove()
    }
  }

  /* --- 5. static files are public, and only the ones we ship ------------ */
  {
    const box = sandbox()
    let app
    try {
      app = await start({ dir: box.runtime })
      const pageHtml = await raw(app.port, { path: '/' })
      check('the shell is served', pageHtml.status === 200 && /text\/html/.test(String(pageHtml.headers['content-type'])), `status=${pageHtml.status}`)
      check(
        'the page carries a content security policy that forbids inline script',
        /script-src 'self'/.test(String(pageHtml.headers['content-security-policy'])) &&
          !/unsafe-eval/.test(String(pageHtml.headers['content-security-policy'])),
        String(pageHtml.headers['content-security-policy']),
      )
      check('the page may not be framed', /frame-ancestors 'none'/.test(String(pageHtml.headers['content-security-policy'])))
      check('no referrer leaves the page', String(pageHtml.headers['referrer-policy'] || '') === 'no-referrer')
      /* A browser asks for /favicon.ico on its own. Without one the console
         fills with a 404 on every load, and the CSP would refuse a remote icon
         anyway, so the page carries its own and asks the network for nothing. */
      check(
        'the page declares an inline icon, so no browser asks for /favicon.ico',
        /<link[^>]+rel="icon"[^>]+href="data:image\/svg\+xml,/.test(pageHtml.text),
        (pageHtml.text.match(/<link[^>]+rel="icon"[^>]*>/) || [''])[0].slice(0, 80),
      )

      const client = await raw(app.port, { path: '/client.js' })
      check('client.js is served to the browser too', client.status === 200 && client.text.length > 1000, `status=${client.status}`)

      for (const path of ['/../server/main.py', '/..%2fserver%2fmain.py', '/assets/../../src/host.js', '/ui/server.mjs']) {
        const escape = await raw(app.port, { path })
        check(`a path outside the shell is not served: ${path}`, escape.status === 404, `status=${escape.status}`)
      }

      const post = await raw(app.port, { method: 'POST', path: '/' })
      check('a static path is read-only', post.status === 405, `status=${post.status}`)
    } finally {
      if (app) await app.close()
      box.remove()
    }
  }

  /* --- 6. one instance per runtime, and a stale record is not a lock ---- */
  {
    const box = sandbox()
    let first
    let second = null
    let secondError = null
    try {
      first = await start({ dir: box.runtime })
      const record = JSON.parse(readFileSync(join(box.runtime, 'ui.json'), 'utf8'))
      check('the running instance is recorded', record.pid === process.pid && record.port === first.port, JSON.stringify(record))

      try {
        second = await start({ dir: box.runtime })
      } catch (error) {
        secondError = error
      }
      check('a second instance on the same directory is refused', Boolean(secondError), second ? `started on ${second.port}` : 'refused')
      check('the refusal says another instance is running', Boolean(secondError) && secondError.code === 'already_running', secondError ? secondError.code : '')
      check(
        'the refusal names the address that is running',
        Boolean(secondError) && String(secondError.message).includes(String(first.port)),
        secondError ? secondError.message : '',
      )

      await first.close()
      first = null
      check('closing removes the record', !existsSync(join(box.runtime, 'ui.json')))

      /* A record left behind by a killed process must not block the next start
         forever — that turns a crash into "the page never opens again". */
      writeFileSync(
        join(box.runtime, 'ui.json'),
        JSON.stringify({ pid: deadPid(), port: 65535, url: 'http://127.0.0.1:65535/', runtime: box.runtime, startedAt: Date.now() }),
        'utf8',
      )
      const after = await start({ dir: box.runtime })
      check('a stale record does not block a fresh start', after.port > 0, `port=${after.port}`)
      await after.close()

      const broken = sandbox()
      try {
        writeFileSync(join(broken.runtime, 'ui.json'), '{not json', 'utf8')
        const recovered = await start({ dir: broken.runtime })
        check('an unreadable record does not block a fresh start either', recovered.port > 0, `port=${recovered.port}`)
        await recovered.close()
      } finally {
        broken.remove()
      }
    } finally {
      if (first) await first.close()
      if (second) await second.close()
      box.remove()
    }
  }

  /* --- 6b. taking over a directory held by an earlier standalone page ------ */
  {
    const box = sandbox()
    let first
    let second
    try {
      first = await start({ dir: box.runtime })
      /* A takeover of our own process is never allowed: the record names the
         caller, so signalling it would kill the process doing the asking. */
      await first.close()
      first = null

      const selfRecord = {
        instance: 'someone-else',
        pid: process.pid,
        port: 65535,
        url: 'http://127.0.0.1:65535/',
        runtime: box.runtime,
        startedAt: new Date().toISOString(),
      }
      writeFileSync(join(box.runtime, 'ui.json'), JSON.stringify(selfRecord), 'utf8')
      let selfRefusal = null
      try {
        second = await start({ dir: box.runtime, takeOver: true })
      } catch (error) {
        selfRefusal = error
      }
      check('takeover: a record naming this very process is refused', Boolean(selfRefusal) && selfRefusal.code === 'takeover_refused', selfRefusal ? selfRefusal.code : 'accepted')
      if (second) {
        await second.close()
        second = null
      }

      /* A live pid that is not our page: held by an unrelated process, or an
         address that does not answer with the page's title. */
      const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
      try {
        const fakeRecord = {
          instance: 'not-our-page',
          pid: holder.pid,
          port: 65535,
          url: 'http://127.0.0.1:65535/',
          runtime: box.runtime,
          startedAt: new Date().toISOString(),
        }
        writeFileSync(join(box.runtime, 'ui.json'), JSON.stringify(fakeRecord), 'utf8')
        let fakeRefusal = null
        try {
          second = await start({ dir: box.runtime, takeOver: true })
        } catch (error) {
          fakeRefusal = error
        }
        check('takeover: a pid that does not introduce itself is refused', Boolean(fakeRefusal) && fakeRefusal.code === 'takeover_refused', fakeRefusal ? fakeRefusal.code : 'accepted')
        if (second) {
          await second.close()
          second = null
        }
      } finally {
        try {
          holder.kill()
        } catch {
          /* already gone */
        }
      }

      /* A real standalone page: the record it leaves behind must be taken over
         for real — the old process stops, nothing keeps the port, and the new
         start reports which one it replaced. */
      const dirLiteral = JSON.stringify(box.runtime)
      const child = spawn(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import { start } from ${JSON.stringify(new URL('../ui/server.mjs', import.meta.url).href)};
           const app = await start({ dir: ${dirLiteral} });
           console.log('PORT=' + app.port);
           setInterval(() => {}, 1000);`,
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      )
      let oldPid = null
      let oldPort = null
      try {
        const line = await new Promise((resolve, reject) => {
          let buf = ''
          const timer = setTimeout(() => reject(new Error('the holder never printed its port')), 8000)
          child.stdout.on('data', (chunk) => {
            buf += chunk.toString()
            const match = /PORT=(\d+)/.exec(buf)
            if (match) {
              clearTimeout(timer)
              resolve(match[0])
            }
          })
          child.once('exit', () => reject(new Error('the holder exited before printing its port')))
        })
        oldPort = Number(/PORT=(\d+)/.exec(line)[1])
        oldPid = child.pid
        let taken = null
        try {
          taken = await start({ dir: box.runtime, takeOver: true })
        } catch (error) {
          taken = error
        }
        check('takeover: a live standalone page is replaced', taken && taken.port > 0, taken ? String(taken.code || taken.port) : '')
        check(
          'takeover: the new start reports the old holder',
          Boolean(taken && taken.replaced) && taken.replaced.pid === oldPid && /^http:\/\/127\.0\.0\.1:\d+\/$/.test(taken.replaced.url || ''),
          taken ? JSON.stringify(taken.replaced) : '',
        )
        const dead = await waitForPid(oldPid, 5000)
        check('takeover: the old holder is gone', dead, `pid=${oldPid}`)
        const fresh = await raw(taken.port, { path: '/' })
        check('takeover: the new page answers', fresh.status === 200 && fresh.text.includes('<title>dsh-db-mcp</title>'), `status=${fresh.status}`)
        const record = JSON.parse(readFileSync(join(box.runtime, 'ui.json'), 'utf8'))
        check('takeover: the record now names the new holder', record.pid === process.pid && record.port === taken.port, JSON.stringify({ pid: record.pid, port: record.port }))
        await taken.close()
        second = null
      } finally {
        try {
          child.kill()
        } catch {
          /* already gone */
        }
      }
    } finally {
      if (first) await first.close()
      if (second) await second.close()
      box.remove()
    }
  }

  /* --- 7. the listener count, and where the port comes from -------------- */
  {
    /* The two branches that cannot run here are checked against captured real
       output instead of being left to CI alone. `ss -ltnp` on Linux and `lsof`
       on macOS both list sockets of many processes; picking out ours by pid is
       the part that can silently do nothing, and an empty list would make the
       assertion below pass for the wrong reason. The sample includes a foreign
       pid on a nearby port, plus pid 4242, which must not match pid 424. */
    const ss = [
      'LISTEN 0      511          0.0.0.0:22           0.0.0.0:*    users:(("sshd",pid=712,fd=3))',
      'LISTEN 0      4096       127.0.0.1:8765         0.0.0.0:*    users:(("python",pid=4242,fd=8))',
      'LISTEN 0      511        127.0.0.1:41789        0.0.0.0:*    users:(("node",pid=4242,fd=21))',
      'LISTEN 0      511            [::]:22              [::]:*    users:(("sshd",pid=712,fd=4))',
    ].join('\n')
    check('ss output: only the asked pid is kept', JSON.stringify(portsFromSs(ss, 4242)) === '[8765,41789]', JSON.stringify(portsFromSs(ss, 4242)))
    check('ss output: a shorter pid does not match a longer one', JSON.stringify(portsFromSs(ss, 424)) === '[]', JSON.stringify(portsFromSs(ss, 424)))
    const lsof = [
      'COMMAND  PID USER   FD   TYPE DEVICE SIZE/OFF NODE NAME',
      'node    4242 me     21u  IPv4 0x1234      0t0  TCP 127.0.0.1:41789 (LISTEN)',
      'node    4242 me     22u  IPv6 0x1235      0t0  TCP [::1]:41790 (LISTEN)',
    ].join('\n')
    check('lsof output: every LISTEN row is kept', JSON.stringify(portsFromLsof(lsof)) === '[41789,41790]', JSON.stringify(portsFromLsof(lsof)))
    check('lsof output: the header is not read as a port', portsFromLsof(lsof).every((port) => Number.isInteger(port)), JSON.stringify(portsFromLsof(lsof)))
  }

  {
    const box = sandbox()
    let app
    try {
      app = await start({ dir: box.runtime })
      check('it listens on loopback only', app.origin.startsWith('http://127.0.0.1:'), app.origin)

      /* The bridge must not have armed the shared HTTP endpoint: that is the
         second listener this page would otherwise inherit from DSH. Asked
         through the route a page would use, so it is the behaviour and not the
         source that is being checked. */
      const httpStatus = await api(app, '/http/status', { headers: page(app) })
      check('the DSH HTTP endpoint was never started', httpStatus.status === 404 && httpStatus.json.code === 'dsh_only', `status=${httpStatus.status}`)

      /* One listening socket, and it is the port the page printed. Only this
         process is asked, so an unrelated server already holding 8765 on the
         machine cannot make the check lie. */
      const listened = listeningPorts()
      if (!listened) {
        skip('this process listens on one port: the one it printed', 'no socket-listing tool on this platform')
      } else {
        check(
          'this process listens on one port: the one it printed',
          listened.ports.length === 1 && listened.ports[0] === app.port,
          `${listened.tool} ports=${JSON.stringify(listened.ports)} printed=${app.port}`,
        )
      }
    } finally {
      if (app) await app.close()
      box.remove()
    }
  }

  /* --- 8. the fake DBeaver workspace is the one that is scanned ---------- */
  {
    const box = sandbox()
    const workspace = fakeDbeaver(join(box.dir, 'dbeaver'))
    let app
    try {
      app = await start({ dir: box.runtime, dbeaverRoots: [workspace] })
      const scan = await api(app, '/dbeaver/scan', { headers: page(app) })
      check('the scan route answers', scan.status === 200, `status=${scan.status}`)
      const connections = (scan.json.sources || []).flatMap((source) => source.connections || [])
      const names = connections.map((connection) => connection.name)
      check('the fabricated connection is listed', names.includes('sandbox'), JSON.stringify(names))
      check('nothing from the real workspace leaks in', connections.length === 1, JSON.stringify(names))
      const roots = scan.json.roots || []
      check('the scan reports the fabricated root', roots.some((root) => String(root).includes('dbeaver')), JSON.stringify(roots))
    } finally {
      if (app) await app.close()
      box.remove()
    }
  }

  /* --- 8c. one unparseable URL does not hide the other entries ----------- */
  {
    /* The scan answers for a whole DBeaver workspace at once, so a single entry
       that cannot be parsed must fail on its own. A password of `100%` in a JDBC
       URL is a real thing to save, and decoding it strictly used to throw all the
       way out of the route: HTTP 500, and every other saved connection vanished
       from the list with it. */
    const box = sandbox()
    const workspace = fakeDbeaver(join(box.dir, 'dbeaver'))
    const file = join(workspace, 'workspace6', 'General', '.dbeaver', 'data-sources.json')
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    saved.connections['percent-1'] = {
      id: 'percent-1',
      name: 'percent password',
      provider: 'mysql',
      driver: 'mysql8',
      configuration: { url: 'jdbc:mysql://dba:100%@db.internal:3306/shop', configurationType: 'URL' },
    }
    writeFileSync(file, JSON.stringify(saved), 'utf8')
    let app
    try {
      app = await start({ dir: box.runtime, dbeaverRoots: [workspace] })
      const scan = await api(app, '/dbeaver/scan', { headers: page(app) })
      check('a percent password does not fail the scan', scan.status === 200 && scan.json.ok !== false, `status=${scan.status} ${scan.json.error || ''}`)
      const connections = (scan.json.sources || []).flatMap((source) => source.connections || [])
      const names = connections.map((connection) => connection.name)
      check(
        'the healthy entries survive next to it',
        names.includes('sandbox') && names.includes('percent password'),
        JSON.stringify(names),
      )
      const percent = connections.find((connection) => connection.name === 'percent password')
      check('the percent entry is importable', percent?.importable === true, String(percent?.reason))
    } finally {
      if (app) await app.close()
      box.remove()
    }
  }

  /* --- 8b. a broken file is a problem the page is told about ------------- */
  {
    /* "The page opens and shows what is wrong" is the whole point of this
       route: a source file that will not parse used to leave the list empty and
       the page looking healthy, which is the worst possible answer — the reader
       sees no sources and concludes they have none. Each case below is a file
       the page depends on, broken in the one way that used to be silent. */
    const good = {
      schemaVersion: 3,
      groups: [],
      datasources: [
        {
          id: 'shop',
          name: 'Shop',
          kind: 'postgres',
          readOnly: true,
          allowDdl: false,
          config: { host: '127.0.0.1', port: 5432, database: 'shop', user: 'u' },
        },
      ],
    }

    async function seeded(name, seed) {
      const box = sandbox()
      let app
      try {
        seed(box.runtime)
        app = await start({ dir: box.runtime })
        const body = await api(app, '/health', { headers: page(app) })
        return { name, status: body.status, json: body.json }
      } finally {
        if (app) await app.close()
        box.remove()
      }
    }

    const healthy = await seeded('healthy', (runtime) => {
      writeFileSync(join(runtime, 'datasources.json'), JSON.stringify(good), 'utf8')
    })
    check(
      'a healthy registry reports no problems',
      healthy.status === 200 && healthy.json.problems && healthy.json.problems.errors === 0,
      JSON.stringify(healthy.json.problems),
    )

    const brokenRegistry = await seeded('broken registry', (runtime) => {
      writeFileSync(join(runtime, 'datasources.json'), '{ nope', 'utf8')
    })
    const registryRow = ((brokenRegistry.json.problems || {}).rows || [])[0]
    check(
      'an unparsable data source file is a problem, not an empty list',
      Boolean(registryRow) && registryRow.code === 'registry.invalid' && registryRow.level === 'error',
      JSON.stringify(brokenRegistry.json.problems),
    )
    check(
      'that problem carries no source id, so the page does not offer to open one',
      Boolean(registryRow) && registryRow.id === null,
      JSON.stringify(registryRow),
    )
    check(
      'the unreadable file still sets ok=false, so the banner and the pill agree',
      brokenRegistry.json.ok === false,
      String(brokenRegistry.json.ok),
    )

    const wrongShape = await seeded('wrong shape', (runtime) => {
      writeFileSync(join(runtime, 'datasources.json'), JSON.stringify([good.datasources[0]]), 'utf8')
    })
    check(
      'a registry that parses but is not the written shape is reported too',
      wrongShape.json.problems &&
        wrongShape.json.problems.rows.length === 1 &&
        wrongShape.json.problems.rows[0].code === 'registry.shape',
      JSON.stringify(wrongShape.json.problems),
    )

    const listWrong = await seeded('datasources not a list', (runtime) => {
      writeFileSync(join(runtime, 'datasources.json'), JSON.stringify({ datasources: { a: 1 } }), 'utf8')
    })
    check(
      'a "datasources" field that is an object is reported, not treated as empty',
      listWrong.json.problems && listWrong.json.problems.rows[0] &&
        listWrong.json.problems.rows[0].code === 'registry.shape',
      JSON.stringify(listWrong.json.problems),
    )

    const brokenSettings = await seeded('broken settings', (runtime) => {
      writeFileSync(join(runtime, 'datasources.json'), JSON.stringify(good), 'utf8')
      writeFileSync(join(runtime, 'settings.json'), '{ nope', 'utf8')
    })
    check(
      'an unparsable settings file is reported while the sources still load',
      brokenSettings.json.datasources.length === 1 &&
        brokenSettings.json.problems.rows.some((row) => row.code === 'settings.invalid'),
      JSON.stringify(brokenSettings.json.problems && brokenSettings.json.problems.rows),
    )

    const brokenSecrets = await seeded('broken secrets', (runtime) => {
      writeFileSync(join(runtime, 'datasources.json'), JSON.stringify(good), 'utf8')
      writeFileSync(join(runtime, 'secrets.json'), '{ nope', 'utf8')
    })
    check(
      'an unparsable passwords file is reported',
      brokenSecrets.json.problems.rows.some((row) => row.code === 'secrets.invalid'),
      JSON.stringify(brokenSecrets.json.problems && brokenSecrets.json.problems.rows),
    )

    /* A file problem comes first: it is the reason the rows under it may be
       missing, so the reader should not have to guess that. */
    const both = await seeded('file and source', (runtime) => {
      writeFileSync(
        join(runtime, 'datasources.json'),
        JSON.stringify({
          schemaVersion: 3,
          groups: [],
          datasources: [
            { id: 'bad', name: 'Bad', kind: 'postgres', readOnly: true, allowDdl: false, config: { host: '127.0.0.1', port: 5432 } },
          ],
        }),
        'utf8',
      )
      writeFileSync(join(runtime, 'settings.json'), '{ nope', 'utf8')
    })
    const ordered = (both.json.problems && both.json.problems.rows) || []
    check(
      'file problems are listed before the source problems',
      ordered.length === 2 && ordered[0].code === 'settings.invalid' && ordered[1].code === 'database.missing',
      JSON.stringify(ordered.map((row) => row.code)),
    )
    check(
      'the count separates sources from files',
      both.json.problems.sources === 1 && both.json.problems.errors === 2,
      `sources=${both.json.problems.sources} errors=${both.json.problems.errors}`,
    )
  }

  /* --- 9. one audit line per call, and the panel still skips the wait ---- */
  {
    const box = sandbox()
    let app
    try {
      app = await start({ dir: box.runtime })
      const auditFile = join(box.runtime, 'logs', 'audit.jsonl')
      const call = () =>
        api(app, '/mcp/call', {
          method: 'POST',
          headers: page(app),
          body: { tool: 'list_datasources', arguments: {} },
        })
      const first = await call()
      await call()
      /* The host appends the line asynchronously, after the answer is sent. */
      await new Promise((resolve) => setTimeout(resolve, 600))
      const lines = existsSync(auditFile)
        ? readFileSync(auditFile, 'utf8')
            .split('\n')
            .filter((line) => line.trim())
            .map((line) => JSON.parse(line))
        : []
      check('a panel call still reaches the server', first.status === 200, `status=${first.status} body=${first.text.slice(0, 120)}`)
      check('two calls write two audit lines, not four', lines.length === 2, `${lines.length} lines`)
      check(
        'the lines say they came from the panel',
        lines.length === 2 && lines.every((line) => line.client === 'panel'),
        JSON.stringify(lines.map((line) => line.client)),
      )
      check(
        'the lines name the tool',
        lines.length === 2 && lines.every((line) => /list_datasources/.test(String(line.tool))),
        JSON.stringify(lines.map((line) => line.tool)),
      )

      const audit = await api(app, '/audit?limit=5', { headers: page(app) })
      check('the page can read the same lines back', audit.status === 200 && Array.isArray(audit.json.entries), `status=${audit.status}`)
      check('the page sees the two calls', audit.json && audit.json.entries && audit.json.entries.length >= 2, JSON.stringify(audit.json && audit.json.entries && audit.json.entries.length))
    } finally {
      if (app) await app.close()
      box.remove()
    }
  }

  /* --- 9b. the Test button is a person: it skips the retry window ------- */
  {
    /* A source whose server accepts the connection and then says nothing. The
       point is not that it fails — it is WHEN: the first automatic attempt pays
       the connect timeout and arms the window, a second automatic attempt is
       answered from the window immediately, and a press of Test pays the timeout
       again because a person asked for a fresh try. Timing is the only way to
       tell the three apart, so the numbers below are the assertions. */
    const ATTEMPT_MS = 1000
    const box = sandbox()
    const silent = await silentListener()
    let app
    let venv
    try {
      writeFileSync(
        join(box.runtime, 'datasources.json'),
        JSON.stringify({
          schemaVersion: 1,
          datasources: [
            {
              id: 'cold',
              name: 'Cold',
              kind: 'mysql',
              config: { host: '127.0.0.1', port: silent.port, database: 'probe', user: 'probe' },
              readOnly: true,
            },
          ],
        }),
        'utf8',
      )
      writeFileSync(
        join(box.runtime, 'settings.json'),
        JSON.stringify({ allowWrite: false, catalog: { connectTimeoutMs: 2000, connectCooldownMs: 60_000 } }),
        'utf8',
      )
      venv = linkVenv(box.runtime)
      if (!venv && process.env.DB_MCP_TEST_STRICT === '1') {
        /* CI installs the runtime venv on purpose. If it is missing here, the
           case would quietly pass by not running — exactly the green green that
           `dev/python.mjs` exists to prevent. */
        check('the Test button skips the retry window', false, 'DB_MCP_TEST_STRICT=1 but no runtime venv interpreter was found')
      } else if (!venv) {
        skip('the Test button skips the retry window', 'no interpreter with the server drivers is available')
      } else {
        app = await start({ dir: box.runtime })
        /* Wait for the child before timing anything: process start is not what
           this test measures. */
        await api(app, '/health', { headers: page(app) })

        const automatic = () =>
          api(app, '/mcp/call', {
            method: 'POST',
            headers: page(app),
            body: { tool: 'test_connection', arguments: { datasource: 'cold' } },
          })
        const press = () =>
          api(app, '/datasources/test', { method: 'POST', headers: page(app), body: { id: 'cold' } })

        const startedFirst = Date.now()
        const first = await automatic()
        const firstMs = Date.now() - startedFirst
        check('an automatic attempt waits for the connection', firstMs >= ATTEMPT_MS, `ms=${firstMs}`)
        check('that attempt reports a timeout, not a retry window', !/秒后可重试|retry in about/.test(first.text), first.text.slice(0, 160))

        const startedSecond = Date.now()
        const second = await automatic()
        const secondMs = Date.now() - startedSecond
        check('a second automatic attempt is answered from the window', secondMs < ATTEMPT_MS, `ms=${secondMs}`)
        check('the window answer names itself', /秒后可重试|retry in about/.test(second.text), second.text.slice(0, 160))

        const startedPress = Date.now()
        const pressed = await press()
        const pressMs = Date.now() - startedPress
        check('the panel Test button waits for the connection again', pressMs >= ATTEMPT_MS, `ms=${pressMs}`)
        check(
          'the press is a real attempt, not the window talking',
          pressed.status === 200 && !/秒后可重试|retry in about/.test(pressed.text),
          `status=${pressed.status} body=${pressed.text.slice(0, 160)}`,
        )
      }
    } finally {
      if (app) await app.close()
      if (venv) venv.remove()
      await silent.close()
      box.remove()
    }
  }

  /* --- 10. closing ends the child, and idle closes by itself ------------ */
  {
    const box = sandbox()
    let app
    try {
      app = await start({ dir: box.runtime })
      const health = await api(app, '/health', { headers: page(app) })
      const pid = health.json && health.json.mcp && health.json.mcp.pid
      check('a Python child was started for the panel', Number.isInteger(pid) && pid > 0, `pid=${pid}`)
      const wasAlive = Number.isInteger(pid) && alive(pid)
      await app.close()
      app = null
      await new Promise((resolve) => setTimeout(resolve, 500))
      check('closing the page ends the Python child', wasAlive && !alive(pid), `pid=${pid} alive-before=${wasAlive} alive-after=${alive(pid)}`)
      check('the runtime record is gone after close', !existsSync(join(box.runtime, 'ui.json')))
    } finally {
      if (app) await app.close()
      box.remove()
    }
  }

  {
    const box = sandbox()
    let app
    try {
      app = await start({ dir: box.runtime, idleMs: 400 })
      const closed = await Promise.race([
        new Promise((resolve) => app.server.once('close', () => resolve(true))),
        new Promise((resolve) => setTimeout(() => resolve(false), 8000)),
      ])
      check('an unused page closes itself', closed === true, `closed=${closed}`)
      check('the idle close leaves no record behind', !existsSync(join(box.runtime, 'ui.json')))
    } finally {
      if (app) await app.close().catch(() => {})
      box.remove()
    }
  }

  /* --- 11. a malformed request may not end the process ------------------ */
  {
    /* This page listens on 127.0.0.1, which every other program on the machine
       can reach. A request line that is not a URL used to throw inside the
       request listener — before the Host check, outside any promise — so one
       malformed request took the whole tool down. Each case below is a request
       a real thing sends by accident, or an attacker sends on purpose. */
    const box = sandbox()
    let app
    try {
      app = await start({ dir: box.runtime })
      const hostHeader = app.origin.replace(/^http:\/\//, '')

      /** Write raw bytes, because `request()` normalises the path away. */
      const malformed = (line) =>
        new Promise((resolve) => {
          const socket = connect(app.port, '127.0.0.1', () => {
            socket.write(`${line}\r\nHost: ${hostHeader}\r\nconnection: close\r\n\r\n`)
          })
          let text = ''
          socket.setTimeout(5000)
          socket.on('data', (chunk) => {
            text += String(chunk)
          })
          socket.on('timeout', () => {
            socket.destroy()
            resolve({ status: 0, line: 'timeout' })
          })
          socket.on('close', () => resolve({ status: Number((text.match(/^HTTP\/1\.1 (\d{3})/) || [0, 0])[1]), line: (text.split('\r\n')[0] || '').slice(0, 60) }))
          socket.on('error', (error) => resolve({ status: 0, line: String(error.code) }))
        })

      const cases = [
        ['//', 400],
        ['//evil.example/path', 404],
        ['http://evil.example/x', 404],
        ['*', 404],
        ['/?a=//b', 200],
        ['/%zz', 404],
        ['/\\..\\..\\windows', 404],
        ['/C:/windows/win.ini', 404],
        ['/plugins/db-mcp/api/../server/main.py', 404],
      ]
      for (const [line, expected] of cases) {
        const answer = await malformed(`GET ${line} HTTP/1.1`)
        check(
          `GET ${line} is answered, not fatal`,
          answer.status === expected,
          `status=${answer.status} first=${answer.line}`,
        )
      }

      /* A method the parser does not know reaches `clientError`, not the
         handler; and a request line with a control character does too. */
      const bogus = await malformed('BOGUS / HTTP/1.1')
      check('an unknown method is answered', bogus.status === 400 || bogus.status === 501, `status=${bogus.status}`)

      /* After all of that the page must still serve its own start URL — the
         definition of "the process survived", which is the whole point. */
      const still = await raw(app.port, { path: '/', headers: { host: hostHeader } })
      check('the page still answers after malformed requests', still.status === 200, `status=${still.status}`)
      const apiv = await api(app, '/health', { headers: page(app) })
      check('the API still answers after malformed requests', apiv.status === 200, `status=${apiv.status}`)
    } finally {
      if (app) await app.close().catch(() => {})
      box.remove()
    }
  }

  /* The browser half of the session is the part no HTTP test can reach:
     the ticket lives in the URL fragment, the shell trades it for a header token,
     and every request the panel makes has to carry that token without the panel
     knowing a token exists. `shell.js` is therefore RUN — in a context where
     `window` is the global the way it is in a browser — against a fake DOM and
     a recording fetch. Regexing the source would prove it was written; this
     proves it behaves. */
  for (const scenario of [
    {
      name: 'a good start link trades its ticket for the token',
      hash: '#t=good-ticket',
      stored: null,
      answer: { status: 200, body: { ok: true, token: 'token-from-good-ticket' } },
      expect: { header: 'token-from-good-ticket', refused: false, expired: false, exchanges: 1 },
    },
    {
      name: 'an expired start link says so and does not start the panel',
      hash: '#t=expired-ticket',
      stored: null,
      answer: {
        status: 403,
        body: {
          ok: false,
          error: 'this start link has expired or was never issued; restart `dsh-db-mcp ui` and open the address it prints',
        },
      },
      expect: { header: null, refused: true, expired: false, exchanges: 1 },
    },
    {
      name: 'a token from an earlier server is refused by name, not retried',
      hash: '',
      stored: 'token-from-an-earlier-server',
      answer: { status: 401, body: { ok: false, error: 'missing or wrong session token' } },
      expect: { header: 'token-from-an-earlier-server', refused: false, expired: true, exchanges: 0 },
    },
  ]) {
    const browser = await openShell(scenario)
    try {
      const result = await browser.settle()
      check(
        `shell: ${scenario.name}`,
        result.header === scenario.expect.header &&
          result.refused === scenario.expect.refused &&
          result.expired === scenario.expect.expired &&
          result.exchanges === scenario.expect.exchanges,
        JSON.stringify(result),
      )
      if (scenario.expect.header) {
        check(
          'shell: the panel request carries the token in a header',
          result.headerSent === true,
          `headers=${JSON.stringify(result.apiHeaders)}`,
        )
      }
      if (scenario.expect.refused) {
        check('shell: the fragment is wiped even when the link is refused', result.hash === '', `hash=${result.hash}`)
      }
      if (scenario.expect.expired) {
        check('shell: the stale token is forgotten', result.storedAfter === null, `stored=${result.storedAfter}`)
      }
    } finally {
      browser.dispose()
    }
  }

  console.log(`\n${passed} passed, ${failed} failed`)
  if (skipped.length) {
    console.log(`${skipped.length} skipped:`)
    for (const line of skipped) console.log(`  - ${line}`)
  }
  if (failed) {
    for (const line of failures) console.log(`  FAILED: ${line}`)
    process.exit(1)
  }
  process.exit(0)
}

main().catch((error) => {
  console.log(`  FAIL unexpected: ${(error && error.stack) || error}`)
  process.exit(1)
})
