/**
 * Host half of the quick-capture window (direction B of the design).
 *
 * The DSH Host cannot open windows or grab OS-level hotkeys, so this module
 * does the two things it can: serve the standalone quick page from the
 * Host's own loopback origin, and launch the companion program — the native
 * Tauri shell (`shell/`, a few MB, installed with the plugin as
 * `dsh-plan-assistant-shell-<platform>`), or Electron on a development
 * machine (`companion/`). The companion owns the hotkey and the window; the
 * page it shows talks to the plan store through the existing
 * `/api/plan-assistant/*` routes with the cookie its auth navigation minted
 * (`ctx.connection.authenticatedUrl`, accepted only at `GET /`).
 *
 * Two mounts, so a problem in one never takes the other down:
 * - `mountQuickPage` needs only `webServer`: the page, its assets, and the
 *   status route. `mountQuickCompanion` needs `connection` as well and
 *   reports on the same status object. `mountQuick` does both.
 *
 * The companion is launched with `node:child_process` (see
 * `launchCompanion` for why not `ctx.subprocess`). Control channel: the Host
 * listens on a named pipe (a Unix socket elsewhere) and the companion
 * connects back; commands are ndjson Host → companion, events ndjson
 * companion → Host on stdout (the same protocol for both backends; see
 * shell/src-tauri/src/channel.rs and companion/main.js).
 *
 * The module is pure about its collaborators — a fake webServer /
 * connection / spawn drives it in test/quick-host.test.js exactly as the
 * Host does.
 */
import { readFileSync, existsSync, appendFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createInterface } from 'node:readline'
import { createServer } from 'node:net'
import { spawn as spawnProcess } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const require = createRequire(import.meta.url)

/** The quick page, served from the same origin as the GUI. */
export const QUICK_PAGE_PATH = '/plan-assistant/quick'
/** Public JSON: the companion's state, for the panel and for debugging. */
export const QUICK_STATUS_PATH = '/plan-assistant/quick/status'
/** Static assets the page imports; read from disk per request. */
export const QUICK_ASSETS = [
  ['/plan-assistant/quick.css', 'quick/quick.css', 'text/css; charset=utf-8'],
  ['/plan-assistant/quick.js', 'quick/quick.js', 'text/javascript; charset=utf-8'],
  ['/plan-assistant/shared.js', 'shared.js', 'text/javascript; charset=utf-8'],
]
/** Default hotkey; a `hotkey` config row overrides it. */
export const DEFAULT_HOTKEY = 'Alt+Space'
/** Launch environment the companion reads: its control channel path and hotkey. */
export const CHANNEL_ENV = 'PLAN_QUICK_CHANNEL'
export const HOTKEY_ENV = 'PLAN_QUICK_HOTKEY'
/** Activation failures also land here, for a Host whose logs are not reachable. */
export const DEBUG_LOG = path.join(os.tmpdir(), 'plan-assistant-quick.log')
/** The quick page's own credential (dsh 0.2.2-rc.2 and later): a one-time
 * query token on the page URL, exchanged for a cookie by the page route. */
export const QUICK_AUTH_QUERY = 'quickAuth'
export const QUICK_AUTH_COOKIE = 'plan-assistant-quick'
/** How much of the companion's stderr the Host keeps for a failure report. */
const STDERR_TAIL_BYTES = 8 * 1024

/** Environment names the companion never inherits: Harness facts and credential-shaped names. */
const SCRUBBED_ENV = /^(?:DSH_.*|.*(?:API_?KEY|TOKEN|SECRET|PASSW(?:OR)?D|CREDENTIAL|PRIVATE_?KEY|_AUTH$|AUTH_).*)$/i

/**
 * The companion's environment: the parent environment without ambient
 * credentials or `DSH_*` facts (the same rule the Harness subprocess seam
 * applies, kept local so this module loads in plain Node for the tests),
 * without `ELECTRON_RUN_AS_NODE` — the Host itself runs with that flag and
 * the companion must be a real Electron app — plus the control channel and
 * the hotkey.
 */
export function companionEnvironment(channel, hotkey, parent = process.env) {
  const env = {}
  for (const [name, value] of Object.entries(parent)) {
    if (SCRUBBED_ENV.test(name) || value === undefined) continue
    env[name] = value
  }
  Reflect.deleteProperty(env, 'ELECTRON_RUN_AS_NODE')
  env[CHANNEL_ENV] = channel
  env[HOTKEY_ENV] = hotkey
  return env
}

/**
 * Launch the companion with `node:child_process` the way the official
 * open-in-app plugin launches desktop applications, not through
 * `ctx.subprocess`: on Windows Desktop that service starts targets through
 * its restricted-token Job runner, which an Electron process cannot come up
 * under, while this plugin already owns the companion's lifetime — it quits
 * when the control channel closes, and `terminate()` kills it otherwise.
 * @param command - `{ argv, cwd }` from {@link companionCommand}.
 * @param env - the companion's environment.
 * @param spawn - the spawn function (tests inject a fake).
 * @returns `{ child, done, stderrTail }`.
 */
export function launchCompanion(command, env, spawn = spawnProcess) {
  const child = spawn(command.argv[0], command.argv.slice(1), {
    cwd: command.cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: false,
  })
  let stderr = ''
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (chunk) => { stderr = (stderr + chunk).slice(-STDERR_TAIL_BYTES) })
  const done = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (exitCode, signal) => resolve({ exitCode, signal }))
  })
  return { child, done, stderrTail: () => stderr }
}

/**
 * A fresh control-channel endpoint for one companion: a named pipe on
 * Windows (local-only by construction, no TCP port), a Unix socket elsewhere.
 */
export function channelEndpoint(platform = process.platform) {
  const id = randomUUID()
  if (platform === 'win32') return '\\\\.\\pipe\\plan-assistant-quick-' + id
  const name = 'plan-assistant-quick-' + id + '.sock'
  const preferred = path.join(os.tmpdir(), name)
  // A Unix socket must fit sockaddr_un's sun_path (104 bytes on macOS), and
  // a deep per-user TMPDIR (`/var/folders/…`) spends about 50 of them; Node
  // binds an over-long path by silently truncating it, so the companion
  // would connect to a socket the Host never bound. When the usual endpoint
  // would not fit, the socket falls back to /tmp, which every Unix host
  // keeps short.
  return preferred.length <= 100 ? preferred : path.join('/tmp', name)
}

/**
 * Fill in the plugin's quick-capture config.
 * @param config - the Loader row's config (any shape).
 */
export function quickConfig(config) {
  const source = config !== null && typeof config === 'object' ? config : {}
  return {
    hotkey: typeof source.hotkey === 'string' && source.hotkey.trim() !== '' ? source.hotkey.trim() : DEFAULT_HOTKEY,
    companion: source.companion !== false,
    companionExecutable: typeof source.companionExecutable === 'string' && source.companionExecutable.trim() !== '' ? source.companionExecutable.trim() : null,
  }
}

/**
 * The status both halves report on and the status route serves:
 * `page` (the page routes) and `phase` (the companion), plus the hotkey and
 * the last message. `backend` names what was launched (`shell` = the native
 * Tauri shell, `electron` = the development fallback). `notify` is the
 * companion's reminder-toast capability as it reported it (`supported`,
 * `actions`), which the panel reads to decide whether it must fall back to
 * browser notifications.
 */
export function createQuickStatus(config) {
  return { page: 'pending', phase: 'starting', backend: null, hotkey: quickConfig(config).hotkey, message: null, detail: null, generation: 0, events: [], pageState: null, notify: { supported: false, actions: false, native: false, channel: 'window', error: null } }
}

/** Append one lifecycle event to the status timeline (bounded). */
function record(status, event, extra) {
  status.events.push({ t: new Date().toISOString(), e: event, ...extra })
  if (status.events.length > 30) status.events.splice(0, status.events.length - 30)
}

/** Platform id of the native shell package for this machine, or null when none matches. */
export function shellPlatformId(platform = process.platform, arch = process.arch) {
  const os = platform === 'win32' || platform === 'darwin' || platform === 'linux' ? platform : null
  const cpu = arch === 'x64' || arch === 'arm64' ? arch : null
  return os !== null && cpu !== null ? `${os}-${cpu}` : null
}

/** The native shell package name for a platform id (`dsh-plan-assistant-shell-win32-x64`). */
export function shellPackageName(platformId) {
  return `dsh-plan-assistant-shell-${platformId}`
}

/** The executable inside a native shell package directory, per platform. */
export function shellExecutable(shellDir, platform = process.platform) {
  if (platform === 'darwin') {
    const bundled = path.join(shellDir, 'dsh-plan-assistant-shell.app', 'Contents', 'MacOS', 'dsh-plan-assistant-shell')
    if (existsSync(bundled)) return bundled
  }
  return path.join(shellDir, platform === 'win32' ? 'dsh-plan-assistant-shell.exe' : 'dsh-plan-assistant-shell')
}

/**
 * Locate the native shell package installed next to this plugin: resolved
 * from this module's own location so npm's nested and pnpm's hoisted layouts
 * both work (the way dsh-mobile-plugin finds its shell). Null when the
 * package for this platform is not installed.
 * @param resolve - `require.resolve`, injectable for tests.
 */
export function resolveShellPackage(platformId = shellPlatformId(), resolve = require.resolve) {
  if (platformId === null) return null
  const name = shellPackageName(platformId)
  try {
    const manifest = resolve(`${name}/package.json`)
    // The id carries the platform: the executable's place depends on it (an
    // .app bundle on macOS), not on the machine running the lookup.
    const executable = shellExecutable(path.dirname(manifest), platformId.split('-')[0])
    return existsSync(executable) ? executable : null
  } catch (_error) {
    return null
  }
}

/**
 * The command that launches the companion from a package directory, best
 * first: an explicit executable (the `companionExecutable` config row or the
 * `PLAN_QUICK_SHELL` environment variable), then the native shell package
 * installed with the plugin (a few MB, no download), then the Electron binary
 * the companion's own node_modules provides (development machines). Each
 * result names its `backend` so the status route can tell them apart. Null
 * when nothing is available.
 * @param packageDir - the plugin's package directory.
 * @param options - `{ executable?, platform?, arch?, resolve?, env? }`; `executable`
 *   overrides the lookup, the rest are injectable for tests.
 */
export function companionCommand(packageDir, options = {}) {
  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  const env = options.env ?? process.env
  const explicit = typeof options.executable === 'string' && options.executable.trim() !== ''
    ? options.executable.trim()
    : typeof env.PLAN_QUICK_SHELL === 'string' && env.PLAN_QUICK_SHELL.trim() !== '' ? env.PLAN_QUICK_SHELL.trim() : null
  if (explicit !== null) {
    if (existsSync(explicit)) return { argv: [explicit], cwd: path.dirname(explicit), backend: 'shell', executable: explicit }
    return null
  }
  const shell = resolveShellPackage(shellPlatformId(platform, arch), options.resolve ?? require.resolve)
  if (shell !== null) return { argv: [shell], cwd: path.dirname(shell), backend: 'shell', executable: shell }
  const companionDir = path.join(packageDir, 'companion')
  const binary = path.join(companionDir, 'node_modules', 'electron', 'dist', platform === 'win32' ? 'electron.exe' : 'electron')
  if (!existsSync(binary)) return null
  return { argv: [binary, companionDir], cwd: companionDir, backend: 'electron', executable: binary }
}

/** One static file from the package, read per request so edits show up on reload. */
function fileResource(packageDir, file, type, logger) {
  return async () => {
    try {
      const body = readFileSync(path.join(packageDir, file))
      return new Response(body, { headers: { 'content-type': type, 'cache-control': 'no-store' } })
    } catch (error) {
      logger.warn('plan-assistant quick page: cannot read ' + file + ': ' + error.message)
      return new Response('missing ' + file, { status: 500 })
    }
  }
}

/** Parse one control line; a non-JSON line is ignored. */
function parseLine(line) {
  try {
    const message = JSON.parse(line)
    return message !== null && typeof message === 'object' ? message : null
  } catch (_error) {
    return null
  }
}

/** Record a mount failure where a developer can find it without Host logs. */
function reportFailure(status, half, error, logger) {
  const text = error instanceof Error ? (error.stack ?? error.message) : String(error)
  status.detail = half + ': ' + text.slice(0, 600)
  status.message = half + ' failed: ' + (error instanceof Error ? error.message : String(error))
  if (half === 'page') status.page = 'failed'
  else status.phase = 'failed'
  try {
    appendFileSync(DEBUG_LOG, new Date().toISOString() + ' [' + half + '] ' + text + '\n')
  } catch (_error) { /* the temp dir is unavailable; the status route still tells */ }
  logger.error('plan-assistant quick capture: ' + status.message)
}

/**
 * Whether one trust request carries this plugin instance's quick-page
 * credential: the one-time query token on the page URL (the shell's first
 * navigation) or the cookie that navigation's response set for the requests
 * that follow.
 * @param request - a ConnectionTrustRequest (`{ headers, url? }`).
 */
export function carriesQuickAuth(request, secret) {
  if (typeof request !== 'object' || request === null) return false
  if (typeof request.url === 'string' && request.url !== '') {
    try {
      if (new URL(request.url, 'http://dsh.invalid').searchParams.get(QUICK_AUTH_QUERY) === secret) return true
    } catch (_error) { /* not URL-shaped: fall through to the cookie */ }
  }
  const headers = request.headers
  const cookie = typeof headers?.get === 'function' ? headers.get('cookie') : headers?.cookie
  return typeof cookie === 'string' && cookie.split(';').some((part) => part.trim() === QUICK_AUTH_COOKIE + '=' + secret)
}

/**
 * The quick page's own credential where `connection.authenticatedUrl` no
 * longer exists (removed from the connection service in dsh 0.2.2-rc.2):
 * one secret minted per plugin instance, an owner Peer created through
 * `connection.createPeer`, and a provider registered through
 * `connection.authentication` that admits requests carrying the secret.
 * Register on every fiber activation — the credential registry is recreated
 * whenever the connection service is re-provided — while `holder` keeps one
 * stable secret for the companion already running with its cookie. A no-op
 * where `authenticatedUrl` still exists (that flow needs no provider) or
 * where neither mechanism is available.
 * @param scope - an injected Cordis scope providing `connection`.
 * @param holder - `{ secret: string | null, peer: PeerScope | null }`, shared
 * with `mountQuickPage` (which exchanges the query token for its cookie) and
 * `mountQuickCompanion` (which builds the tokenized page URL from it).
 * @returns a disposer withdrawing this registration.
 */
export function registerQuickAuth(scope, holder, options = {}) {
  const logger = options.logger ?? console
  const connection = scope.connection
  if (typeof connection?.authenticatedUrl === 'function') return () => {}
  if (typeof connection?.createPeer !== 'function') return () => {}
  const registry = quickAuthRegistry(scope, connection, options)
  if (registry === null) return () => {}
  let peer = holder.peer
  if (holder.peer === null) {
    try {
      peer = connection.createPeer({ principal: { kind: 'owner' }, interactions: 'none' })
    } catch (error) {
      logger.warn('plan-assistant quick capture: creating the quick-page Peer failed: ' + (error instanceof Error ? error.message : String(error)))
      return () => {}
    }
    holder.peer = peer
  }
  if (holder.secret === null) holder.secret = randomUUID()
  const secret = holder.secret
  const registered = registry.register({
    authenticate: (request) => (peer !== null && !peer.signal.aborted && carriesQuickAuth(request, secret) ? peer : undefined),
  })
  return () => {
    try {
      const withdrawal = registered()
      if (withdrawal !== undefined && typeof withdrawal.catch === 'function') withdrawal.catch(() => {})
    } catch (_error) { /* the registry went away with its fiber */ }
  }
}

/**
 * The credential registry, without a nested inject declaration:
 * `connection.authentication` is its own service key whose direct member
 * access throws unless the caller injects it, so it is resolved as an
 * optional service first (`ctx.get`, undefined on hosts without it) and
 * through the connection service's member only where that is a plain object
 * (tests, older hosts).
 */
function quickAuthRegistry(scope, connection, options) {
  const root = options.root ?? scope
  if (typeof root.get === 'function') {
    try {
      const direct = root.get('connection.authentication')
      if (direct !== undefined && direct !== null && typeof direct.register === 'function') return direct
    } catch (_error) { /* not available in this composition */ }
  }
  try {
    const nested = connection?.authentication
    if (nested !== undefined && typeof nested.register === 'function') return nested
  } catch (_error) { /* the nested member needs its own inject on this host */ }
  return null
}

/**
 * The page half: the quick page, its assets and the status route, on a
 * scope that provides `webServer`. Returns the disposer.
 * @param scope - an injected Cordis scope (`scope.effect` registers effects).
 * @param options - `{ packageDir, status, logger }`.
 */
export function mountQuickPage(scope, options) {
  const { packageDir, status, logger = console } = options
  const quickAuth = options.quickAuth ?? { secret: null, peer: null }
  try {
    scope.effect(() => {
      const page = fileResource(packageDir, 'quick/page.html', 'text/html; charset=utf-8', logger)
      const disposers = [
        scope.webServer.register({
          kind: 'exact',
          path: QUICK_PAGE_PATH,
          // The shell's first navigation carries the one-time query token;
          // its response sets the cookie every later request authenticates
          // with (see registerQuickAuth).
          resource: async (request, peer) => {
            const response = await page(request, peer)
            if (quickAuth.secret !== null && carriesQuickAuth(request ?? {}, quickAuth.secret)) {
              // The cookie is `HttpOnly`: only the HTTP layer needs it. The
              // shell's own cookie probe on macOS never sees it (wry), which
              // only costs one harmless timeline line per launch.
              response.headers.append('set-cookie', QUICK_AUTH_COOKIE + '=' + quickAuth.secret + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000')
            }
            return response
          },
        }),
        scope.webServer.register({
          kind: 'exact',
          path: QUICK_STATUS_PATH,
          resource: () => Response.json(status, { headers: { 'cache-control': 'no-store' } }),
        }),
        ...QUICK_ASSETS.map(([route, file, type]) => scope.webServer.register({ kind: 'exact', path: route, resource: fileResource(packageDir, file, type, logger) })),
      ]
      status.page = 'ready'
      return () => { for (const dispose of disposers) dispose() }
    }, 'plan-assistant: quick page routes')
  } catch (error) {
    reportFailure(status, 'page', error, logger)
  }
  return () => {}
}

/**
 * The companion half: spawn the Electron program on a scope that provides
 * `webServer`, `connection` and `subprocess`, hand it the auth URL, and
 * track its reports. Skipped (and reported) when `config.companion` is false
 * or Electron is not installed.
 * @param scope - an injected Cordis scope (`scope.effect` registers effects).
 * @param options - `{ packageDir, config, status, logger, command?, endpoint?, onNotifyClick?, onNotifyAction? }`;
 *   `command` overrides the resolved companion launch command and `endpoint`
 *   the control-channel path (tests); the two callbacks receive the
 *   companion's `notify-click` / `notify-action` lines (toast id, action index).
 * @returns `{ status, send }` — the live status, and a function queuing one
 *   command for the companion.
 */
export function mountQuickCompanion(scope, options) {
  const { packageDir, status, logger = console } = options
  // Effects register on the owner (the plugin's root context in the Host) so
  // an injected-service restart does not tear the companion down; defaults to
  // the scope itself for tests and the smoke harness.
  const owner = options.owner ?? scope
  const config = quickConfig(options.config)
  const quickAuth = options.quickAuth ?? { secret: null, peer: null }
  const generation = ++status.generation
  const settle = (phase, patch = {}) => Object.assign(status, { phase, ...patch })
  const idle = { status, send: () => false }
  if (!config.companion) {
    settle('disabled')
    record(status, 'disabled')
    return idle
  }
  try {
    const command = options.command !== undefined ? options.command : companionCommand(packageDir, { executable: config.companionExecutable ?? undefined, resolve: options.resolve })
    if (command === null) {
      const platformId = shellPlatformId()
      settle('missing', {
        message: platformId === null
          ? 'quick capture has no companion for this platform (' + process.platform + '-' + process.arch + ')'
          : 'the native quick-capture shell is not installed (dsh-plan-assistant-shell-' + platformId + '); reinstall the plugin or set companionExecutable',
      })
      record(status, 'missing')
      logger.warn('plan-assistant quick capture: ' + status.message)
      return idle
    }
    settle('starting', { backend: command.backend ?? null })
    let origin
    try {
      origin = (scope.webServer ?? owner.webServer).getOrigin()
    } catch (error) {
      settle('missing', { message: 'web server origin unavailable: ' + error.message })
      record(status, 'missing', { message: status.message })
      return idle
    }
    // The injected scope goes inactive whenever cordis restarts this fiber
    // (a re-provided service does that), and reading a service through an
    // inactive scope throws; the plugin's root context stays alive, so the
    // auth service is resolved through it at the moment it is used.
    const connectionOf = () => {
      const root = owner ?? scope
      let service
      if (typeof root.get === 'function') {
        try { service = root.get('connection') } catch (_error) { service = undefined }
      }
      if (service === undefined || service === null) {
        try { service = scope.connection } catch (_error) { service = undefined }
      }
      return service === undefined || service === null ? null : service
    }
    /**
     * The auth URL for the quick page, through whichever mechanism this DSH
     * version offers: `connection.authenticatedUrl` (before dsh 0.2.2-rc.2)
     * or the plugin's own one-time query token (later versions, where the
     * connection service no longer mints URLs; see registerQuickAuth).
     */
    const authMechanism = () => {
      const service = connectionOf()
      if (service === null) return null
      if (typeof service.authenticatedUrl === 'function') return 'legacy'
      if (quickAuth.secret !== null) return 'provider'
      return null
    }
    if (authMechanism() === null) {
      settle('missing', { message: 'the connection service can neither mint an authenticated URL nor register the quick-page credential' })
      record(status, 'missing', { message: status.message })
      return idle
    }
    const mintAuthUrl = () => {
      const service = connectionOf()
      if (service === null) throw new Error('the connection service is not available yet')
      if (typeof service.authenticatedUrl === 'function') return service.authenticatedUrl(origin + '/')
      if (quickAuth.secret !== null) return origin + QUICK_PAGE_PATH + '?' + QUICK_AUTH_QUERY + '=' + quickAuth.secret
      throw new Error('the connection service can neither mint an authenticated URL nor register the quick-page credential')
    }
    // The control channel: this process listens, the companion connects back
    // (an Electron main process cannot read a piped stdin on Windows).
    const endpoint = options.endpoint ?? channelEndpoint()
    const pending = []
    let socket = null
    const server = createServer((connection) => {
      socket = connection
      connection.setEncoding('utf8')
      connection.on('error', () => { socket = null })
      connection.on('close', () => { if (socket === connection) socket = null })
      for (const message of pending.splice(0)) write(connection, message)
      deliverAuth(connection)
    })
    server.on('error', (error) => {
      settle('failed', { message: 'control channel failed: ' + error.message })
      reportFailure(status, 'companion', error, logger)
    })
    /**
     * The auth URL mints against the connection's browser-auth state, which
     * the Connection service finishes loading asynchronously after it becomes
     * injectable; a call that lands before that throws, so the auth message
     * is retried briefly instead of failing the mount.
     */
    let authTimer = null
    let authAttempts = 0
    const AUTH_ATTEMPT_LIMIT = 120
    const deliverAuth = (connection) => {
      let url
      try {
        url = mintAuthUrl()
      } catch (error) {
        authAttempts += 1
        status.message = 'waiting for the connection auth: ' + (error instanceof Error ? error.message : String(error))
        if (authAttempts % 10 === 1) record(status, 'auth-retry', { attempt: authAttempts, message: status.message })
        if (authAttempts >= AUTH_ATTEMPT_LIMIT) {
          settle('failed', { message: 'gave up waiting for the connection auth after ' + authAttempts + ' attempts: ' + status.message })
          record(status, 'auth-gave-up')
          return
        }
        if (authTimer === null) authTimer = setTimeout(() => { authTimer = null; if (socket !== null) deliverAuth(socket) }, 500)
        return
      }
      write(connection, { type: 'auth', url, page: origin + QUICK_PAGE_PATH })
      record(status, 'auth-sent', { attempts: authAttempts })
    }
    /** Queue one command until the companion has connected; false once the channel is gone. */
    const send = (message) => {
      if (socket !== null) return write(socket, message)
      pending.push(message)
      return true
    }
    server.listen(endpoint)
    const launch = launchCompanion(command, companionEnvironment(endpoint, config.hotkey), options.spawn)
    const child = launch.child
    const handle = {
      stdout: child.stdout,
      done: launch.done,
      terminate: () => { if (child.exitCode === null && child.signalCode === null) child.kill() },
    }
    const lines = createInterface({ input: handle.stdout, crlfDelay: Infinity })
    lines.on('line', (line) => {
      const message = parseLine(line)
      if (message === null) return
      if (status.generation !== generation) return
      switch (message.type) {
        case 'ready':
          settle('ready', { hotkey: typeof message.hotkey === 'string' ? message.hotkey : status.hotkey, message: null })
          record(status, 'ready', { hotkey: status.hotkey })
          return
        case 'hotkey-taken':
          settle('hotkey-taken', { hotkey: typeof message.hotkey === 'string' ? message.hotkey : status.hotkey, message: 'another application owns this hotkey' })
          record(status, 'hotkey-taken', { hotkey: status.hotkey })
          logger.warn('plan-assistant quick capture: hotkey ' + status.hotkey + ' is taken by another application')
          return
        case 'log':
          record(status, 'log', { level: message.level, msg: String(message.msg).slice(0, 200) })
          // Diagnostics (info) stay on the timeline; only real problems
          // reach the Host log.
          if (message.level === 'error') logger.error('plan-assistant companion: ' + message.msg)
          else if (message.level !== 'info') logger.warn('plan-assistant companion: ' + message.msg)
          return
        case 'shown':
        case 'hidden':
          record(status, message.type)
          return
        // Reminder toasts (see companion/main.js): the capability arrives
        // once after ready; every later line is one toast's lifecycle, handed
        // to the plugin through the injected callbacks.
        case 'notify-capability':
          // `supported` is the reminder window (always), `actions` its
          // buttons, `native` whether OS notifications also work here, and
          // `channel` what `auto` resolves to on this platform.
          status.notify = {
            supported: message.supported !== false,
            actions: message.actions === true,
            native: message.native === true,
            channel: message.channel === 'native' ? 'native' : 'window',
            error: null,
          }
          record(status, 'notify-capability', { supported: status.notify.supported, actions: status.notify.actions, channel: status.notify.channel })
          return
        case 'notify-shown':
          record(status, 'notify-shown', { id: typeof message.id === 'string' ? message.id.slice(-40) : null })
          return
        case 'notify-closed':
          record(status, 'notify-closed', { id: typeof message.id === 'string' ? message.id.slice(-40) : null })
          return
        case 'notify-click':
          record(status, 'notify-click', { id: typeof message.id === 'string' ? message.id.slice(-40) : null })
          options.onNotifyClick?.(message.id)
          return
        case 'notify-action':
          record(status, 'notify-action', {
            id: typeof message.id === 'string' ? message.id.slice(-40) : null,
            actionIndex: Number.isInteger(message.actionIndex) ? message.actionIndex : null,
          })
          options.onNotifyAction?.(message.id, Number.isInteger(message.actionIndex) ? message.actionIndex : -1)
          return
        case 'notify-failed':
          // The OS refused the toast: the panel falls back to its own
          // notification for the rest of this companion run.
          status.notify = { ...status.notify, supported: false, actions: false, error: String(message.error ?? 'failed').slice(0, 160) }
          record(status, 'notify-failed', { error: status.notify.error })
          logger.warn('plan-assistant companion: a reminder toast failed: ' + status.notify.error)
          return
        // The page's own view of the API: whether its last read succeeded
        // and, if not, the HTTP status it got — the first thing to look at
        // when the window says it is not connected.
        case 'page': {
          const online = message.online === true
          const error = typeof message.error === 'string' && message.error !== '' ? message.error.slice(0, 120) : null
          const previous = status.pageState
          status.pageState = { online, error, at: Date.now() }
          // The page reports after every read — once a second while the
          // generator streams — so only a change earns a timeline entry.
          if (previous !== null && previous.online === online && previous.error === error) return
          record(status, online ? 'page-online' : 'page-offline', online ? {} : { error })
          if (!online) logger.warn('plan-assistant quick page: cannot reach the API' + (error !== null ? ' (' + error + ')' : ''))
          return
        }
        default:
      }
    })
    record(status, 'launch', { pid: child.pid ?? null })
    handle.done.then((outcome) => {
      if (status.generation !== generation) return
      settle('exited', { message: 'companion exited (' + (outcome.exitCode === null ? outcome.signal : outcome.exitCode) + ')' + (launch.stderrTail() === '' ? '' : ': ' + launch.stderrTail().trim().slice(-600)) })
      record(status, 'exit', { code: outcome.exitCode, signal: outcome.signal })
    }, (error) => {
      if (status.generation !== generation) return
      settle('exited', { message: 'companion failed to start: ' + (error instanceof Error ? error.message : String(error)) })
      record(status, 'exit-error', { message: status.message })
    })
    // The companion registers the hotkey from its launch environment; the auth
    // URL (carrying the process launch token the window exchanges for its
    // cookie) is delivered once the companion connects and the connection's
    // auth state is ready.
    owner.effect(() => () => {
      if (authTimer !== null) clearTimeout(authTimer)
      lines.close()
      socket?.destroy()
      server.close()
      record(status, 'dispose', { generation })
      handle.terminate()
    }, 'plan-assistant: quick capture companion')
    return { status, send }
  } catch (error) {
    reportFailure(status, 'companion', error, logger)
    record(status, 'mount-error', { message: status.message })
    return idle
  }
}

/**
 * Both halves on one scope that provides `webServer`, `connection` and
 * `subprocess` (tests and the smoke harness; the plugin splits them).
 */
export function mountQuick(scope, options) {
  const status = options.status ?? createQuickStatus(options.config)
  const quickAuth = options.quickAuth ?? { secret: null, peer: null }
  mountQuickPage(scope, { ...options, quickAuth, status })
  const companion = mountQuickCompanion(scope, { ...options, quickAuth, status })
  return { status, send: companion.send }
}

/** Write one ndjson command; a closed channel reports false. */
function write(connection, message) {
  if (connection.destroyed || !connection.writable) return false
  try {
    connection.write(JSON.stringify(message) + '\n')
    return true
  } catch (_error) {
    return false
  }
}
