/**
 * The standalone web server behind `dsh-db-mcp ui`.
 *
 * One local page that renders the panel without DSH, for people who only run an
 * MCP client. Two jobs:
 *
 *   1. serve the static shell (html, css, js, the React bundles, client.js)
 *   2. forward /plugins/db-mcp/api/* to the same `host.handle()` the DSH plugin
 *      uses, so no route is reimplemented here.
 *
 * Everything else in this file is about the fact that a page on localhost is not
 * private: any other program on the machine, and any web page in this browser,
 * can reach 127.0.0.1. So:
 *
 *   - the ticket lives in the URL fragment, which is never sent to a server, and
 *     is exchanged for a session token kept in memory — reusable for as long as
 *     it is unexpired, so the same printed address opens more than one tab and
 *     survives a reload that lost the token;
 *   - the session token travels in a request header, never a cookie, because
 *     cookies on 127.0.0.1 are not separated by port and another localhost
 *     service would receive them;
 *   - every API call, including GET, presents the token;
 *   - Host must be exactly 127.0.0.1:<port>, so a DNS-rebound name cannot be the
 *     one talking to us;
 *   - every non-GET must carry an Origin that matches, and a missing Origin is a
 *     refusal — DSH's own `sameOrigin` treats absent as same-origin, which is
 *     fine behind its loopback-only IPC but not for a page here;
 *   - static files are public by design and contain no data or secrets.
 *
 * The host is told `standalone: true`, which is what refuses the DSH-only routes
 * at the API layer (scopes, the HTTP endpoint) and keeps `configureClient` on
 * the stdio entry. `publish: false` and no `ctx` mean the bridge opens no second
 * listener: the only port this process listens on is the one printed.
 */
import { createServer } from 'node:http'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHost } from '../src/host.js'

const here = dirname(fileURLToPath(import.meta.url))
const packageRoot = dirname(here)

const API_PREFIX = '/plugins/db-mcp/api'
const SESSION_PATH = '/ui/session'
/** The header the shell adds to every request. See ui/shell.js. */
export const SESSION_HEADER = 'x-db-mcp-token'
/** Where the shell keeps the token so a reload of the same tab still works. */
export const STORAGE_KEY = 'db-mcp-ui-token'
/** How long an unused start URL stays good. A leaked terminal scrollback ages out. */
const TICKET_TTL_MS = 10 * 60 * 1000
/** Idle means "no request at all": a page left open is not being used. */
export const IDLE_MS = 30 * 60 * 1000
const MAX_BODY_BYTES = 4 * 1024

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
}

/* Nothing external, and no inline event handlers to run: the panel's own
   <style> element and the token properties the shell sets need
   style-src 'unsafe-inline', and that is the only relaxation. */
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "font-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

/** Which URL paths are served from disk, and from where. Nothing else is. */
function staticTarget(pathname) {
  if (pathname === '/' || pathname === '/index.html') return join(here, 'shell.html')
  if (pathname === '/shell.css') return join(here, 'shell.css')
  if (pathname === '/shell.js') return join(here, 'shell.js')
  if (pathname === '/client.js') return join(packageRoot, 'client.js')
  if (pathname.startsWith('/assets/')) {
    const rest = normalize(pathname.slice('/assets/'.length))
    if (rest.startsWith('..') || rest.includes(`..${sep}`)) return null
    return join(here, 'assets', rest)
  }
  return null
}

function commonHeaders() {
  return {
    'content-security-policy': CSP,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  }
}

function sendText(response, status, text) {
  response.writeHead(status, {
    ...commonHeaders(),
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(text)
}

function sendJson(response, status, body) {
  response.writeHead(status, {
    ...commonHeaders(),
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(body))
}

function digest(value) {
  return createHash('sha256').update(String(value)).digest()
}

/** Compare two opaque strings without leaking their length by timing. */
function sameSecret(given, expected) {
  if (typeof given !== 'string' || typeof expected !== 'string') return false
  const a = digest(given)
  const b = digest(expected)
  return timingSafeEqual(a, b)
}

function readBody(request, limit = MAX_BODY_BYTES) {
  return new Promise((resolveBody, reject) => {
    let size = 0
    const chunks = []
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('body too large'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

/**
 * The instance record, so two `ui` processes cannot share one runtime directory.
 *
 * A record whose process is gone must not block the next start, or a crash would
 * need a manual delete. `process.kill(pid, 0)` answers "does it exist" without
 * any new dependency: ESRCH means gone. EPERM means it exists and belongs to
 * somebody we may not signal, which is still an occupied directory.
 */
function instanceFile(dir) {
  return join(dir, 'ui.json')
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    /* pid 0 tests the process group, which is not what the record means. */
    return error && error.code !== 'ESRCH'
  }
}

function readInstance(dir) {
  try {
    return JSON.parse(readFileSync(instanceFile(dir), 'utf8'))
  } catch {
    return null
  }
}

function claimInstance(dir, record) {
  const existing = readInstance(dir)
  /* The pid alone cannot decide this: two instances started from the same
     process share it. The instance id is what makes "this record is mine"
     answerable, and it is also what keeps the first instance's close from
     releasing a record the second one wrote. The pid is still what says whether
     the recorded instance is alive. */
  if (
    existing &&
    existing.instance !== record.instance &&
    Number.isInteger(existing.pid) &&
    pidAlive(existing.pid)
  ) {
    const error = new Error(
      `another dsh-db-mcp ui is already serving this runtime directory (pid ${existing.pid}` +
        (existing.url ? `, ${existing.url}` : '') +
        `). Stop it first, or remove ${instanceFile(dir)} if you are sure it is gone.`,
    )
    error.code = 'already_running'
    error.pid = existing.pid
    error.url = existing.url || ''
    throw error
  }
  mkdirSync(dir, { recursive: true })
  writeFileSync(instanceFile(dir), JSON.stringify(record, null, 2), { encoding: 'utf8', mode: 0o600 })
}

function releaseInstance(dir, record) {
  const existing = readInstance(dir)
  if (!existing || existing.instance !== record.instance) return
  try {
    unlinkSync(instanceFile(dir))
  } catch {
    /* Nothing to release; a stale file is harmless because the pid check runs. */
  }
}

/** Best effort, and never fatal: the address is printed either way. */
function openBrowser(url) {
  const platform = process.platform
  const [command, args] =
    platform === 'win32'
      ? ['cmd', ['/c', 'start', '""', url]]
      : platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]]
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true })
    child.on('error', () => {})
    child.unref()
    return true
  } catch {
    return false
  }
}

/** The address a running instance advertises must be exactly the loopback page
 *  this program serves. The ticket never reaches disk, so the recorded URL is
 *  the only way back in; a record naming anything else is not ours to trust. */
function loopbackUrl(value) {
  if (typeof value !== 'string' || !value) return null
  let url
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') return null
  if (url.pathname !== '/') return null
  if (url.search || url.hash) return null
  if (!/^\d+$/.test(url.port) || Number(url.port) <= 0) return null
  return url
}

/** Wait up to `ms` for `pid` to disappear. `true` means it is gone. */
async function waitForExit(pid, ms) {
  const deadline = Date.now() + ms
  for (;;) {
    if (!pidAlive(pid)) return true
    if (Date.now() >= deadline) return false
    await new Promise((done) => setTimeout(done, 50))
  }
}

/** Stop the process that holds a runtime directory's record, and only when the
 *  record proves it is a dsh-db-mcp standalone page: its pid is alive and is
 *  not this process, its URL is the loopback address on the recorded port, and
 *  that origin answers GET / with 200 and the page's own title. Anything else
 *  is refused — a bad record must never become a way to signal another
 *  program. Returns the old `{pid, url}` once the holder is gone. */
async function takeOverInstance(existing) {
  const refuse = (reason) => {
    const error = new Error(`refusing to take over the recorded dsh-db-mcp ui: ${reason}`)
    error.code = 'takeover_refused'
    error.pid = existing && existing.pid
    error.url = (existing && existing.url) || ''
    return error
  }
  if (!existing || typeof existing !== 'object') {
    const error = refuse('there is no readable record')
    error.code = 'already_running'
    throw error
  }
  if (!Number.isInteger(existing.pid) || existing.pid <= 0) throw refuse('the recorded pid is not a positive integer')
  if (existing.pid === process.pid) throw refuse('the record names this very process')
  if (!pidAlive(existing.pid)) throw refuse('the recorded process is not running')
  const url = loopbackUrl(existing.url)
  if (!url) throw refuse('the recorded address is not a loopback page address')
  if (Number(url.port) !== existing.port) throw refuse('the recorded address does not match the recorded port')

  let response
  try {
    response = await fetch(`${url.origin}/`, { signal: AbortSignal.timeout(2500), redirect: 'manual' })
  } catch (error) {
    throw refuse(`the recorded address did not answer (${String((error && error.message) || error)})`)
  }
  let text = ''
  try {
    text = await response.text()
  } catch {
    text = ''
  }
  if (response.status !== 200) throw refuse(`the recorded address answered ${response.status}`)
  if (!text.includes('<title>dsh-db-mcp</title>')) throw refuse('the recorded address does not identify itself as dsh-db-mcp')

  const pid = existing.pid
  try {
    process.kill(pid, 'SIGTERM')
  } catch (error) {
    if (!error || error.code !== 'ESRCH') throw refuse(`could not signal pid ${pid} (${String((error && error.code) || error)})`)
  }
  if (!(await waitForExit(pid, 3000))) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch (error) {
      if (!error || error.code !== 'ESRCH') throw refuse(`could not force pid ${pid} to stop (${String((error && error.code) || error)})`)
    }
    if (!(await waitForExit(pid, 2000))) throw refuse(`pid ${pid} is still running after a forced stop`)
  }
  return { pid, url: url.origin + '/' }
}

export async function start(options = {}) {
  const dir = options.dir ? resolve(String(options.dir)) : ''
  if (!dir) {
    const error = new Error(
      'ui/server.mjs needs an explicit runtime directory: pass --dir <path> or set DB_MCP_RUNTIME. ' +
        'There is no default, so a page cannot open the registry you actually use by accident.',
    )
    error.code = 'no_runtime_dir'
    throw error
  }

  const portWanted = Number.isInteger(options.port) && options.port > 0 ? options.port : 0
  const idleMs = Number.isFinite(options.idleMs) && options.idleMs > 0 ? options.idleMs : IDLE_MS
  const dbeaverRoots = Array.isArray(options.dbeaverRoots) && options.dbeaverRoots.length
    ? options.dbeaverRoots.map((entry) => resolve(String(entry)))
    : undefined

  /* Every start gets one ticket, and one session token it can be exchanged for.
     Both are random per process: a ticket from an earlier run is worthless. */
  const ticket = options.ticket || randomBytes(32).toString('base64url')
  const token = options.token || randomBytes(32).toString('base64url')
  /* Only a test passes `ticketTtlMs`, and only so that ten minutes can be reached
     without waiting ten minutes: expiry is now the one thing that ends a start
     link, so it has to be observed rather than assumed. */
  const ttlMs = Number.isFinite(options.ticketTtlMs) && options.ticketTtlMs >= 0 ? options.ticketTtlMs : TICKET_TTL_MS
  const tickets = [{ digest: digest(ticket), expiresAt: Date.now() + ttlMs }]
  let exchanged = false

  const host = await createHost({
    dir,
    packageDir: options.packageDir ? resolve(String(options.packageDir)) : packageRoot,
    config: {},
    standalone: true,
    publish: false,
    ...(dbeaverRoots ? { dbeaverRoots } : {}),
    /* Only a test passes this, and only so that configuring a client cannot
       rewrite the machine's real `~/.claude.json` or `~/.cursor/mcp.json`. The
       page itself never sees a way to choose where a client file lives. The
       host expects a function (`clientTargets()`), not a list. */
    ...(Array.isArray(options.clientTargets)
      ? { clientTargets: () => options.clientTargets }
      : {}),
  })

  const state = { lastSeen: Date.now(), sockets: new Set(), closed: false }

  let origin = ''

  function hostHeaderAllowed(request) {
    /* Exactly the address we print. A name that resolves to 127.0.0.1 is not
       the same thing: that is how DNS rebinding reaches a local service. */
    return request.headers.host === origin.replace(/^http:\/\//, '')
  }

  function originAllowed(request) {
    /* Present AND equal. DSH may treat a missing Origin as same-origin because
       its caller is the app shell; here the only write path is a browser, and a
       browser always sends Origin on a same-origin POST. Anything else — curl,
       another local service, a form post from a website — is refused. */
    const value = request.headers.origin
    return typeof value === 'string' && value === origin
  }

  function tokenAllowed(request) {
    const given = request.headers[SESSION_HEADER]
    return typeof given === 'string' && sameSecret(given, token)
  }

  function takeTicket(value) {
    if (typeof value !== 'string' || !value) return false
    const now = Date.now()
    /* The entry stays: the start link is good for as long as it has not expired,
       however many times it is opened. What limits it is the clock, not a count —
       so opening the same printed address in a second tab, or reloading a tab
       whose token was lost, still works, and the link dies on its own ten
       minutes after the server started. */
    return tickets.some((entry) => entry.expiresAt > now && timingSafeEqual(entry.digest, digest(value)))
  }

  /**
   * The path, or null when the request line names something that is not a URL.
   *
   * `new URL("//", base)` throws, because `//` is a scheme-relative URL with an
   * empty host. That throw used to happen straight inside the request listener
   * — before the Host check, outside any promise — so a single malformed request
   * took the whole process down. A page on localhost is reachable by every other
   * program on the machine, so "one bad request kills the tool" is not a corner
   * case.
   */
  function pathnameOf(request) {
    const raw = typeof request.url === 'string' ? request.url : ''
    if (!raw) return null
    try {
      return new URL(raw, 'http://127.0.0.1').pathname
    } catch {
      return null
    }
  }

  async function handleRequest(request, response) {
    const pathname = pathnameOf(request)
    if (pathname === null) {
      sendJson(response, 400, {
        ok: false,
        error: 'this is not a path this page can serve',
        code: 'bad_url',
      })
      return
    }

    if (!hostHeaderAllowed(request)) {
      sendText(response, 421, 'wrong Host header: this page only answers to 127.0.0.1 on its own port\n')
      return
    }

    /* --- static: public on purpose, and carries nothing worth stealing --- */
    const target = staticTarget(pathname)
    if (target) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        sendText(response, 405, 'method not allowed\n')
        return
      }
      const extension = target.slice(target.lastIndexOf('.'))
      readFile(target).then(
        (body) => {
          response.writeHead(200, {
            ...commonHeaders(),
            'content-type': TYPES[extension] || 'application/octet-stream',
            'content-length': body.length,
            /* A rebuilt client.js must show up on the next reload. */
            'cache-control': 'no-store',
          })
          response.end(request.method === 'HEAD' ? undefined : body)
        },
        () => sendText(response, 404, `not found: ${pathname}\n`),
      )
      return
    }

    /* --- the one place a ticket becomes a session ------------------------ */
    if (pathname === SESSION_PATH) {
      if (request.method !== 'POST') {
        sendText(response, 405, 'method not allowed\n')
        return
      }
      if (!originAllowed(request)) {
        sendJson(response, 403, { ok: false, error: 'cross-origin request refused', code: 'bad_origin' })
        return
      }
      readBody(request).then(
        (raw) => {
          let body = {}
          try {
            body = raw ? JSON.parse(raw) : {}
          } catch {
            sendJson(response, 400, { ok: false, error: 'invalid JSON body', code: 'bad_body' })
            return
          }
          if (!takeTicket(body.ticket)) {
            /* Reachable in two ways now, and neither is "you already used it":
               the link aged out, or it was never ours. */
            sendJson(response, 403, {
              ok: false,
              error: 'this start link has expired or was never issued; restart `dsh-db-mcp ui` and open the address it prints',
              code: 'bad_ticket',
            })
            return
          }
          exchanged = true
          sendJson(response, 200, { ok: true, token })
        },
        () => sendJson(response, 413, { ok: false, error: 'body too large', code: 'bad_body' }),
      )
      return
    }

    /* --- the panel's API: token on every method, Origin on every write --- */
    if (pathname.startsWith(API_PREFIX)) {
      if (!tokenAllowed(request)) {
        sendJson(response, 401, {
          ok: false,
          error: 'missing or wrong session token',
          code: 'bad_token',
        })
        return
      }
      if (request.method !== 'GET' && request.method !== 'HEAD' && !originAllowed(request)) {
        sendJson(response, 403, { ok: false, error: 'cross-origin request refused', code: 'bad_origin' })
        return
      }
      host
        .handle(request, response)
        .catch((error) => {
          /* The message is the error's, and errors from the host never carry a
             password or a token; the ones that do are refused before they get
             here. */
          sendJson(response, 500, { ok: false, error: String((error && error.message) || error) })
        })
      return
    }

    sendText(response, 404, `not found: ${pathname}\n`)
  }

  /**
   * Nothing a request can do may end this process.
   *
   * The handler is async now, so a rejection would be unhandled; and a throw
   * before the response started would otherwise surface as an uncaught
   * exception. Both are answered as 500 and logged to stderr, because a page
   * that dies is worse than a page that says it failed.
   */
  const server = createServer((request, response) => {
    state.lastSeen = Date.now()
    Promise.resolve(handleRequest(request, response)).catch((error) => {
      const detail = String((error && error.message) || error)
      process.stderr.write(`dsh-db-mcp ui: ${request.method} ${request.url} — ${detail}\n`)
      if (response.headersSent) {
        response.destroy()
        return
      }
      try {
        sendJson(response, 500, { ok: false, error: `the panel could not answer: ${detail}` })
      } catch {
        /* The socket is already gone; nothing left to tell. */
      }
    })
  })

  /* A request line the HTTP parser itself rejects (a bad method, a control
     character) arrives here instead of at the handler. Answer, do not crash. */
  server.on('clientError', (error, socket) => {
    if (!socket.writable) return
    socket.end('HTTP/1.1 400 Bad Request\r\nconnection: close\r\n\r\n')
  })

  /* A request that never completes must not hold the process open forever. */
  server.on('connection', (socket) => {
    state.sockets.add(socket)
    socket.setTimeout(60_000)
    socket.on('close', () => state.sockets.delete(socket))
  })

  await new Promise((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(portWanted, '127.0.0.1', resolveListen)
  })

  const port = server.address().port
  origin = `http://127.0.0.1:${port}`
  const url = `${origin}/`

  const record = {
    instance: randomBytes(12).toString('base64url'),
    pid: process.pid,
    port,
    url,
    runtime: dir,
    startedAt: new Date().toISOString(),
  }
  let replaced = null
  try {
    claimInstance(dir, record)
  } catch (error) {
    /* Somebody else owns the directory. When asked to take over, prove the
       record and stop that holder; otherwise give the port back before failing,
       so a refused start leaves nothing behind. */
    if (error && error.code === 'already_running' && options.takeOver === true) {
      let taken = null
      try {
        taken = await takeOverInstance(readInstance(dir))
        claimInstance(dir, record)
        replaced = taken
      } catch (takeError) {
        await new Promise((done) => server.close(done))
        if (typeof host.dispose === 'function') await host.dispose()
        throw takeError
      }
    } else {
      await new Promise((done) => server.close(done))
      if (typeof host.dispose === 'function') await host.dispose()
      throw error
    }
  }

  const idle = setInterval(() => {
    if (Date.now() - state.lastSeen < idleMs) return
    void close()
  }, Math.min(30_000, Math.max(1_000, Math.floor(idleMs / 4))))
  if (typeof idle.unref === 'function') idle.unref()

  let closing = null

  async function close() {
    if (closing) return closing
    state.closed = true
    clearInterval(idle)
    tickets.length = 0
    /* Released first, and synchronously: the record says "a page is serving
       this directory", and that stops being true the moment this function is
       entered. Freeing the Python child takes longer, and a caller that only
       awaited the server's close event must still find the directory free. */
    releaseInstance(dir, record)
    closing = (async () => {
      for (const socket of state.sockets) {
        try {
          socket.destroy()
        } catch {
          /* already gone */
        }
      }
      await new Promise((done) => server.close(done))
      /* Ends the Python child. A force-killed node leaves no orphan either: the
         child reads EOF on the closed pipe and exits by itself. */
      if (typeof host.dispose === 'function') await host.dispose()
    })()
    return closing
  }

  return {
    server,
    host,
    dir,
    port,
    url,
    /* The one origin a request is allowed to come from, and the one Host it may
       name. Exposed so a caller (and the tests) can talk to the page the way the
       page talks to itself. */
    origin,
    token,
    ticket,
    idleMs,
    /* The previous holder this start replaced, as `{pid, url}`, or null when
       this was a fresh start. The Host reports it so the panel can say so. */
    replaced,
    get exchanged() {
      return exchanged
    },
    /** The address a human is meant to open: the ticket rides in the fragment. */
    get startUrl() {
      return `${url}#t=${encodeURIComponent(ticket)}`
    },
    /* The fragment has to survive into the browser: a URL opened WITHOUT the
       ticket renders the shell with nothing to exchange, and the shell then says
       so instead of pretending to work. */
    openBrowser: () => openBrowser(`${url}#t=${encodeURIComponent(ticket)}`),
    close,
  }
}

/**
 * The CLI entry point: `ui/server.mjs --dir <path>`.
 *
 * Kept here as well as in src/cli.js so the server can be tried without the
 * package's command dispatcher, exactly as it was during the prototype.
 */
async function main() {
  const args = process.argv.slice(2)
  const flag = (name) => {
    const at = args.indexOf(name)
    return at >= 0 ? args[at + 1] : undefined
  }
  const runtime = flag('--dir') || process.env.DB_MCP_RUNTIME
  const dbeaver = flag('--dbeaver')
  const port = Number(flag('--port'))

  if (!process.stdin.isTTY) {
    process.stderr.write(
      'dsh-db-mcp ui needs an interactive terminal: it prints a start link that is good for ten minutes, ' +
        'stays in the foreground, and closes on Ctrl+C or after 30 idle minutes.\n',
    )
    process.exit(2)
  }

  let app
  try {
    app = await start({
      dir: runtime,
      port: Number.isInteger(port) && port > 0 ? port : undefined,
      ...(dbeaver ? { dbeaverRoots: [dbeaver] } : {}),
    })
  } catch (error) {
    process.stderr.write(`dsh-db-mcp ui: ${(error && error.message) || error}\n`)
    process.exit(2)
  }

  process.stdout.write(`dsh-db-mcp ui: ${app.startUrl}\n`)
  process.stdout.write(`runtime: ${app.dir}\n`)
  if (dbeaver) process.stdout.write(`DBeaver: ${resolve(String(dbeaver))}\n`)
  if (!app.openBrowser()) {
    process.stdout.write('open the address above in a browser\n')
  }

  const stop = () => {
    app.close().then(() => process.exit(0))
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  process.on('SIGHUP', stop)
}

const invoked = process.argv[1] && normalize(process.argv[1]) === normalize(fileURLToPath(import.meta.url))
if (invoked) {
  main().catch((error) => {
    process.stderr.write(`dsh-db-mcp ui: ${(error && error.stack) || error}\n`)
    process.exit(1)
  })
}
