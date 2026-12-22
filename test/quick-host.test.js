/**
 * Quick-capture Host half tests: the page routes, the companion launch
 * (environment scrubbed, ELECTRON_RUN_AS_NODE removed, channel and hotkey
 * passed), the control-channel commands the companion receives over the
 * named pipe, the auth retry, and the status transitions the status route
 * reports. A fake webServer / connection / spawn stands in for the Host; the
 * pipe server and the launch helper are real.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { createConnection } from 'node:net'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import {
  mountQuick, mountQuickCompanion, mountQuickPage, companionCommand, quickConfig, channelEndpoint, companionEnvironment, createQuickStatus,
  shellPlatformId, shellPackageName, resolveShellPackage,
  QUICK_PAGE_PATH, QUICK_STATUS_PATH, QUICK_ASSETS, CHANNEL_ENV, HOTKEY_ENV,
  registerQuickAuth, carriesQuickAuth, QUICK_AUTH_QUERY, QUICK_AUTH_COOKIE,
} from '../quick-host.js'

const bundleDir = path.resolve(fileURLToPath(new URL('..', import.meta.url)))

/** A fake child process: a stdout pipe, an optional stderr pipe, exit tracking. */
function fakeChild() {
  const child = new EventEmitter()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.exitCode = null
  child.signalCode = null
  child.killed = false
  child.kill = () => { child.killed = true; child.exitCode = 0; child.emit('exit', 0, null); return true }
  return child
}

/** A fake scope whose effects dispose together and whose services record calls. */
function fakeScope(options = {}) {
  const effects = []
  const routes = new Map()
  const launches = []
  const warnings = []
  const child = fakeChild()
  const scope = {
    effect(fn, label) { const dispose = fn(); effects.push({ dispose, label }) },
    webServer: {
      register(route) {
        assert.ok(!routes.has(route.path), 'duplicate route ' + route.path)
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
      getOrigin: () => options.origin ?? 'http://127.0.0.1:58909',
    },
    connection: { authenticatedUrl: (url) => url + (url.includes('?') ? '&' : '?') + 'token=TOKEN' },
    logger: { warn: (message) => warnings.push(message), error: (message) => warnings.push(message) },
  }
  const spawn = (program, args, spawnOptions) => { launches.push({ program, args, spawnOptions }); return child }
  return { scope, effects, routes, launches, warnings, child, spawn, dispose: () => { for (const effect of effects) effect.dispose() } }
}

/** Let pending pipe traffic and readline deliveries settle. */
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 60))
}

/** Connect to the companion channel as the companion would; resolves with the ndjson lines received. */
function connectAndRead(endpoint) {
  return readLines(endpoint, 1)
}

/** Connect and resolve once `count` ndjson lines arrived (or the peer closed). */
function readLines(endpoint, count) {
  return new Promise((resolve, reject) => {
    const client = createConnection(endpoint)
    const lines = []
    let buffer = ''
    client.setEncoding('utf8')
    client.on('data', (chunk) => {
      buffer += chunk
      let index
      while ((index = buffer.indexOf('\n')) >= 0) { lines.push(buffer.slice(0, index)); buffer = buffer.slice(index + 1) }
      if (lines.length >= count) { client.destroy(); resolve(lines) }
    })
    client.on('error', reject)
    client.on('end', () => resolve(lines))
  })
}

/** A package directory whose companion Electron is (optionally) installed. */
function fakePackage(withElectron) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-assistant-quick-'))
  if (withElectron) {
    const dist = path.join(dir, 'companion', 'node_modules', 'electron', 'dist')
    fs.mkdirSync(dist, { recursive: true })
    fs.writeFileSync(path.join(dist, 'electron.exe'), '')
  }
  return dir
}

test('quickConfig fills defaults and keeps explicit values', () => {
  assert.deepEqual(quickConfig(undefined), { hotkey: 'Alt+Space', companion: true, companionExecutable: null })
  assert.deepEqual(quickConfig({ hotkey: '  Ctrl+Alt+Q ', companion: false, companionExecutable: 'C:\\tools\\q.exe' }),
    { hotkey: 'Ctrl+Alt+Q', companion: false, companionExecutable: 'C:\\tools\\q.exe' })
  assert.equal(quickConfig({ hotkey: '   ' }).hotkey, 'Alt+Space')
})

test('channelEndpoint is a fresh named pipe on Windows and a socket file elsewhere', () => {
  const pipe = channelEndpoint('win32')
  assert.match(pipe, /^\\\\\.\\pipe\\plan-assistant-quick-[0-9a-f-]{36}$/)
  assert.notEqual(pipe, channelEndpoint('win32'))
  assert.match(channelEndpoint('linux'), /plan-assistant-quick-[0-9a-f-]{36}\.sock$/)
})

test('companionEnvironment scrubs the parent env and drops the Node-mode flag', () => {
  const previous = { ...process.env }
  process.env.ELECTRON_RUN_AS_NODE = '1'
  process.env.DSH_PLAN_TEST_FACT = 'x'
  process.env.SOMETHING_API_KEY = 'secret'
  try {
    const env = companionEnvironment('\\\\.\\pipe\\plan-assistant-quick-test', 'Alt+Space')
    assert.equal('ELECTRON_RUN_AS_NODE' in env, false)
    assert.equal('DSH_PLAN_TEST_FACT' in env, false)
    assert.equal('SOMETHING_API_KEY' in env, false)
    assert.equal(env[CHANNEL_ENV], '\\\\.\\pipe\\plan-assistant-quick-test')
    assert.equal(env[HOTKEY_ENV], 'Alt+Space')
    assert.equal(typeof env.PATH === 'string' || Array.isArray(env.Path) || typeof env.Path === 'string', true)
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key]
    for (const [key, value] of Object.entries(previous)) process.env[key] = value
  }
})

test('companionCommand falls back to the companion Electron when no native shell is available', () => {
  const dir = fakePackage(true)
  const previous = process.env.PLAN_QUICK_SHELL
  delete process.env.PLAN_QUICK_SHELL
  try {
    const command = companionCommand(dir, { platform: 'win32', arch: 'x64', resolve: () => { throw new Error('no shell package') } })
    assert.deepEqual(command, {
      argv: [path.join(dir, 'companion', 'node_modules', 'electron', 'dist', 'electron.exe'), path.join(dir, 'companion')],
      cwd: path.join(dir, 'companion'),
      backend: 'electron',
      executable: path.join(dir, 'companion', 'node_modules', 'electron', 'dist', 'electron.exe'),
    })
    const empty = fakePackage(false)
    assert.equal(companionCommand(empty, { platform: 'win32', arch: 'x64', resolve: () => { throw new Error('no shell package') } }), null)
  } finally {
    if (previous !== undefined) process.env.PLAN_QUICK_SHELL = previous
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('companionCommand prefers the native shell package installed with the plugin', () => {
  const dir = fakePackage(true)
  const shellDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-assistant-shell-'))
  const exe = path.join(shellDir, process.platform === 'win32' ? 'dsh-plan-assistant-shell.exe' : 'dsh-plan-assistant-shell')
  fs.writeFileSync(exe, '')
  const resolve = (request) => {
    assert.equal(request, 'dsh-plan-assistant-shell-' + shellPlatformId() + '/package.json')
    return path.join(shellDir, 'package.json')
  }
  const command = companionCommand(dir, { resolve })
  assert.deepEqual(command, { argv: [exe], cwd: shellDir, backend: 'shell', executable: exe })
  // A package whose executable is missing is no package at all.
  fs.rmSync(exe)
  assert.equal(resolveShellPackage(shellPlatformId(), resolve), null)
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(shellDir, { recursive: true, force: true })
})

test('companionCommand honours an explicit executable and the PLAN_QUICK_SHELL override', () => {
  const dir = fakePackage(true)
  const custom = path.join(os.tmpdir(), 'plan-assistant-custom-shell-' + process.pid + '.exe')
  fs.writeFileSync(custom, '')
  try {
    const command = companionCommand(dir, { executable: custom, resolve: () => { throw new Error('ignored') } })
    assert.deepEqual(command, { argv: [custom], cwd: path.dirname(custom), backend: 'shell', executable: custom })
    // An explicit path that does not exist is not silently replaced: the
    // operator asked for that binary, so the status route says it is missing.
    assert.equal(companionCommand(dir, { executable: custom + '.missing', resolve: () => { throw new Error('ignored') } }), null)
    const viaEnv = companionCommand(dir, { env: { PLAN_QUICK_SHELL: '  ' + custom + '  ' }, resolve: () => { throw new Error('ignored') } })
    assert.equal(viaEnv.executable, custom)
  } finally {
    fs.rmSync(custom, { force: true })
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('shellPlatformId names the five supported platforms and nothing else', () => {
  assert.equal(shellPlatformId('win32', 'x64'), 'win32-x64')
  assert.equal(shellPlatformId('darwin', 'arm64'), 'darwin-arm64')
  assert.equal(shellPlatformId('linux', 'arm64'), 'linux-arm64')
  assert.equal(shellPlatformId('win32', 'ia32'), null)
  assert.equal(shellPlatformId('freebsd', 'x64'), null)
  assert.equal(shellPackageName('win32-x64'), 'dsh-plan-assistant-shell-win32-x64')
})

test('a macOS shell package resolves to the executable inside its .app bundle, or a loose binary', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-shell-darwin-'))
  const manifest = path.join(dir, 'package.json')
  const resolve = () => manifest
  try {
    fs.writeFileSync(manifest, '{}')
    assert.equal(resolveShellPackage('darwin-arm64', resolve), null, 'no binary, no shell')
    const binary = 'dsh-plan-assistant-shell'
    const bundled = path.join(dir, 'dsh-plan-assistant-shell.app', 'Contents', 'MacOS')
    fs.mkdirSync(bundled, { recursive: true })
    fs.writeFileSync(path.join(bundled, binary), '')
    assert.equal(resolveShellPackage('darwin-arm64', resolve), path.join(bundled, binary), 'the bundled executable wins')
    fs.writeFileSync(path.join(dir, binary), '')
    assert.equal(resolveShellPackage('darwin-arm64', resolve), path.join(bundled, binary), 'a loose binary next to the bundle does not shadow it')
    fs.rmSync(path.join(dir, 'dsh-plan-assistant-shell.app'), { recursive: true })
    assert.equal(resolveShellPackage('darwin-arm64', resolve), path.join(dir, binary), 'a loose binary is accepted on its own')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the page, its assets and the status route are served from the package', async () => {
  const world = fakeScope()
  const { status } = mountQuick(world.scope, { packageDir: bundleDir, config: { companion: false }, logger: world.scope.logger, spawn: world.spawn })
  assert.deepEqual([...world.routes.keys()].sort(), [QUICK_PAGE_PATH, QUICK_STATUS_PATH, ...QUICK_ASSETS.map(([route]) => route)].sort())
  const page = await world.routes.get(QUICK_PAGE_PATH).resource(new Request('http://127.0.0.1:58909' + QUICK_PAGE_PATH))
  assert.equal(page.status, 200)
  assert.match(page.headers.get('content-type'), /text\/html/)
  assert.match(await page.text(), /quick\.js/)
  for (const [route, , type] of QUICK_ASSETS) {
    const response = await world.routes.get(route).resource(new Request('http://127.0.0.1:58909' + route))
    assert.equal(response.status, 200, route)
    assert.equal(response.headers.get('content-type'), type)
    assert.ok((await response.text()).length > 0, route + ' has a body')
  }
  const served = await world.routes.get(QUICK_STATUS_PATH).resource(new Request('http://127.0.0.1:58909' + QUICK_STATUS_PATH))
  assert.equal((await served.json()).phase, 'disabled')
  assert.equal(status.phase, 'disabled')
  assert.equal(status.page, 'ready')
  assert.equal(world.launches.length, 0, 'a disabled companion never launches')
  world.dispose()
  assert.equal(world.routes.size, 0, 'disposing removes every route')
})

test('the companion launches with argv, cwd, a clean environment, and receives auth over the pipe', async () => {
  const world = fakeScope()
  const dir = fakePackage(true)
  const endpoint = channelEndpoint()
  const { status } = mountQuick(world.scope, { packageDir: dir, config: { hotkey: 'Ctrl+Alt+Q' }, logger: world.scope.logger, command: { argv: ['C:\\fake\\electron.exe', 'C:\\fake'], cwd: 'C:\\fake' }, endpoint, spawn: world.spawn })
  assert.equal(world.launches.length, 1)
  const launch = world.launches[0]
  assert.equal(launch.program, 'C:\\fake\\electron.exe')
  assert.deepEqual(launch.args, ['C:\\fake'])
  assert.equal(launch.spawnOptions.cwd, 'C:\\fake')
  assert.equal(launch.spawnOptions.windowsHide, false, 'a GUI companion must be allowed to show its window')
  assert.deepEqual(launch.spawnOptions.stdio, ['ignore', 'pipe', 'pipe'])
  assert.equal('ELECTRON_RUN_AS_NODE' in launch.spawnOptions.env, false, 'the Host runs under ELECTRON_RUN_AS_NODE=1; the companion must not')
  assert.equal(launch.spawnOptions.env[CHANNEL_ENV], endpoint)
  assert.equal(launch.spawnOptions.env[HOTKEY_ENV], 'Ctrl+Alt+Q')

  const lines = await connectAndRead(endpoint)
  assert.equal(lines.length, 1)
  assert.deepEqual(JSON.parse(lines[0]), { type: 'auth', url: 'http://127.0.0.1:58909/?token=TOKEN', page: 'http://127.0.0.1:58909' + QUICK_PAGE_PATH })
  assert.equal(status.phase, 'starting')

  world.child.stdout.write(JSON.stringify({ type: 'ready', hotkey: 'Ctrl+Alt+Q' }) + '\n')
  await settle()
  assert.equal(status.phase, 'ready')
  assert.equal(status.hotkey, 'Ctrl+Alt+Q')

  world.child.stdout.write(JSON.stringify({ type: 'hotkey-taken', hotkey: 'Ctrl+Alt+Q' }) + '\n')
  world.child.stdout.write(JSON.stringify({ type: 'log', level: 'error', msg: 'renderer gone' }) + '\n')
  world.child.stdout.write('not json\n')
  await settle()
  assert.equal(status.phase, 'hotkey-taken')
  assert.ok(world.warnings.some((message) => /renderer gone/.test(message)))

  // The page's own view of the API lands on the status route with the HTTP status.
  world.child.stdout.write(JSON.stringify({ type: 'page', online: false, error: 'http-401' }) + '\n')
  await settle()
  assert.equal(status.pageState.online, false)
  assert.equal(status.pageState.error, 'http-401')
  assert.ok(status.events.some((event) => event.e === 'page-offline' && event.error === 'http-401'))
  assert.ok(world.warnings.some((message) => /cannot reach the API \(http-401\)/.test(message)))
  world.child.stdout.write(JSON.stringify({ type: 'page', online: true, error: null }) + '\n')
  await settle()
  assert.deepEqual(status.pageState.online, true)
  assert.equal(status.pageState.error, null)
  const before = status.events.length
  world.child.stdout.write(JSON.stringify({ type: 'page', online: true, error: null }) + '\n')
  await settle()
  assert.equal(status.events.length, before, 'an unchanged report adds no timeline entry')

  world.dispose()
  assert.equal(world.child.killed, true, 'disposing the plugin terminates the companion')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('the auth URL is retried until the connection can mint it', async () => {
  let attempts = 0
  const world = fakeScope()
  world.scope.connection.authenticatedUrl = (url) => {
    attempts += 1
    if (attempts < 3) throw new Error('browser auth not loaded yet')
    return url + '?token=LATE'
  }
  const endpoint = channelEndpoint()
  mountQuick(world.scope, { packageDir: bundleDir, config: {}, logger: world.scope.logger, command: { argv: ['x'], cwd: bundleDir }, endpoint, spawn: world.spawn })
  const lines = await connectAndRead(endpoint)
  assert.equal(lines.length, 1)
  assert.deepEqual(JSON.parse(lines[0]), { type: 'auth', url: 'http://127.0.0.1:58909/?token=LATE', page: 'http://127.0.0.1:58909' + QUICK_PAGE_PATH })
  assert.equal(attempts, 3)
  world.dispose()
})

test('reminder toast capability and actions travel between the companion and the plugin', async () => {
  const world = fakeScope()
  const actions = []
  const clicks = []
  const endpoint = channelEndpoint()
  const { status, send } = mountQuickCompanion(world.scope, {
    packageDir: bundleDir,
    config: {},
    status: createQuickStatus({}),
    logger: world.scope.logger,
    command: { argv: ['x'], cwd: bundleDir },
    endpoint,
    spawn: world.spawn,
    onNotifyAction: (id, actionIndex) => { actions.push([id, actionIndex]) },
    onNotifyClick: (id) => { clicks.push(id) },
  })
  assert.deepEqual(status.notify, { supported: false, actions: false, native: false, channel: 'window', error: null }, 'unknown until the companion reports')
  const received = readLines(endpoint, 2)
  // A notify command queued before the pipe connects is delivered on
  // connection, ahead of the auth line.
  assert.equal(send({ type: 'notify', id: 'pr-1', title: '到期了：周报', body: '12:00 到期', actions: ['完成', '稍后 10 分钟'] }), true)
  const lines = await received
  await settle()
  assert.deepEqual(lines.map((line) => JSON.parse(line)), [
    { type: 'notify', id: 'pr-1', title: '到期了：周报', body: '12:00 到期', actions: ['完成', '稍后 10 分钟'] },
    { type: 'auth', url: 'http://127.0.0.1:58909/?token=TOKEN', page: 'http://127.0.0.1:58909' + QUICK_PAGE_PATH },
  ])

  world.child.stdout.write(JSON.stringify({ type: 'notify-capability', supported: true, actions: true, native: false, channel: 'window' }) + '\n')
  await settle()
  assert.deepEqual(status.notify, { supported: true, actions: true, native: false, channel: 'window', error: null })
  assert.ok(status.events.some((event) => event.e === 'notify-capability'))

  world.child.stdout.write(JSON.stringify({ type: 'notify-action', id: 'pr-1', actionIndex: 0 }) + '\n')
  world.child.stdout.write(JSON.stringify({ type: 'notify-action', id: 'pr-1', actionIndex: 1 }) + '\n')
  world.child.stdout.write(JSON.stringify({ type: 'notify-click', id: 'pr-1' }) + '\n')
  world.child.stdout.write(JSON.stringify({ type: 'notify-shown', id: 'pr-1' }) + '\n')
  await settle()
  assert.deepEqual(actions, [['pr-1', 0], ['pr-1', 1]])
  assert.deepEqual(clicks, ['pr-1'])
  assert.ok(status.events.some((event) => event.e === 'notify-action' && event.actionIndex === 1))

  world.child.stdout.write(JSON.stringify({ type: 'notify-failed', id: 'pr-2', error: 'unsupported' }) + '\n')
  await settle()
  assert.equal(status.notify.supported, false, 'a refused toast turns the capability off for this run')
  assert.equal(status.notify.error, 'unsupported')
  assert.ok(world.warnings.some((message) => /reminder toast failed: unsupported/.test(message)))
  world.dispose()
})

test('the auth URL is resolved through the owner when the injected scope has gone inactive', async () => {
  // cordis restarts an inject fiber when a service is re-provided; reading a
  // service through the old scope then throws "inactive context".
  const world = fakeScope()
  const live = { authenticatedUrl: (url) => url + '?token=ROOT' }
  const owner = { effect: world.scope.effect, get: (name) => (name === 'connection' ? live : undefined) }
  Object.defineProperty(world.scope, 'connection', { get() { throw new Error('cannot get required service "connection" in inactive context') }, configurable: true })
  const endpoint = channelEndpoint()
  mountQuick(world.scope, { packageDir: bundleDir, config: {}, logger: world.scope.logger, command: { argv: ['x'], cwd: bundleDir }, endpoint, spawn: world.spawn, owner })
  const lines = await connectAndRead(endpoint)
  assert.equal(lines.length, 1)
  assert.deepEqual(JSON.parse(lines[0]), { type: 'auth', url: 'http://127.0.0.1:58909/?token=ROOT', page: 'http://127.0.0.1:58909' + QUICK_PAGE_PATH })
  world.dispose()
})

test('a connection without authenticatedUrl reports missing instead of launching', () => {
  const world = fakeScope()
  world.scope.connection = {}
  const { status } = mountQuick(world.scope, { packageDir: bundleDir, config: {}, logger: world.scope.logger, command: { argv: ['x'], cwd: bundleDir }, endpoint: channelEndpoint(), spawn: world.spawn })
  assert.equal(status.phase, 'missing')
  assert.match(status.message, /authenticated URL/)
  assert.equal(world.launches.length, 0)
  assert.equal(status.page, 'ready', 'the page routes stay up')
  world.dispose()
})

test('a missing companion install reports it instead of launching', () => {
  const world = fakeScope()
  const dir = fakePackage(false)
  try {
    // The resolver is injected so a shell package really installed on this
    // machine (the development workspace has one) cannot stand in for "missing".
    const { status } = mountQuick(world.scope, { packageDir: dir, config: {}, logger: world.scope.logger, spawn: world.spawn, resolve: () => { throw new Error('no shell package') } })
    assert.equal(status.phase, 'missing')
    assert.match(status.message, /dsh-plan-assistant-shell-/)
    assert.equal(status.backend, null)
    assert.equal(world.launches.length, 0)
    assert.equal(world.routes.size, 5, 'the page routes still serve')
  } finally {
    world.dispose()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('carriesQuickAuth matches the one-time query token and its cookie, nothing else', () => {
  const secret = 'S'
  assert.equal(carriesQuickAuth({ url: 'http://127.0.0.1:58909' + QUICK_PAGE_PATH + '?' + QUICK_AUTH_QUERY + '=' + secret }, secret), true)
  assert.equal(carriesQuickAuth({ url: '/plan-assistant/quick?' + QUICK_AUTH_QUERY + '=' + secret }, secret), true)
  assert.equal(carriesQuickAuth({ url: '/plan-assistant/quick?' + QUICK_AUTH_QUERY + '=other' }, secret), false)
  assert.equal(carriesQuickAuth({ headers: new Headers({ cookie: QUICK_AUTH_COOKIE + '=' + secret + '; other=x' }) }, secret), true)
  assert.equal(carriesQuickAuth({ headers: { cookie: 'other=x; ' + QUICK_AUTH_COOKIE + '=' + secret } }, secret), true)
  assert.equal(carriesQuickAuth({ headers: { cookie: QUICK_AUTH_COOKIE + '=other' } }, secret), false)
  assert.equal(carriesQuickAuth({ headers: {} }, secret), false)
  assert.equal(carriesQuickAuth({}, secret), false)
  assert.equal(carriesQuickAuth(null, secret), false)
})

test('registerQuickAuth mints one secret and one owner Peer, and re-registration keeps them stable', () => {
  const world = fakeScope()
  const providers = []
  const peer = { signal: { aborted: false } }
  const scope = {
    connection: {
      createPeer: (options) => {
        assert.deepEqual(options, { principal: { kind: 'owner' }, interactions: 'none' })
        return peer
      },
      authentication: { register: (provider) => { providers.push(provider); return () => {} } },
    },
  }
  const holder = { secret: null, peer: null }
  registerQuickAuth(scope, holder, { logger: world.scope.logger })
  assert.match(holder.secret, /^[0-9a-f-]{36}$/)
  assert.equal(holder.peer, peer)
  registerQuickAuth(scope, holder, { logger: world.scope.logger })
  assert.equal(providers.length, 2, 'a fiber re-activation registers the provider again')
  assert.equal(holder.peer, peer, 'the second registration reuses the secret and the Peer')
  const provider = providers[0]
  assert.equal(provider.authenticate({ url: '/plan-assistant/quick?' + QUICK_AUTH_QUERY + '=' + holder.secret }), peer)
  assert.equal(provider.authenticate({ headers: { cookie: QUICK_AUTH_COOKIE + '=' + holder.secret } }), peer)
  assert.equal(provider.authenticate({ headers: { cookie: 'session=other' } }), undefined)
  peer.signal.aborted = true
  assert.equal(provider.authenticate({ url: '/plan-assistant/quick?' + QUICK_AUTH_QUERY + '=' + holder.secret }), undefined, 'a disposed Peer admits nothing')
})

test('registerQuickAuth is a no-op where authenticatedUrl exists or neither mechanism does', () => {
  const world = fakeScope()
  const holder = { secret: null, peer: null }
  registerQuickAuth({ connection: { authenticatedUrl: () => 'u' } }, holder, { logger: world.scope.logger })
  assert.equal(holder.secret, null, 'the legacy flow needs no provider')
  registerQuickAuth({ connection: {} }, holder, { logger: world.scope.logger })
  assert.equal(holder.secret, null)
  registerQuickAuth({ connection: { createPeer: () => ({ signal: { aborted: false } }) } }, holder, { logger: world.scope.logger })
  assert.equal(holder.secret, null, 'without the registry there is nothing to register')
})

test('the quick page exchanges its one-time query token for a cookie', async () => {
  const world = fakeScope()
  const quickAuth = { secret: 'S', peer: { signal: { aborted: false } } }
  mountQuickPage(world.scope, { packageDir: bundleDir, status: createQuickStatus({}), quickAuth, logger: world.scope.logger })
  const page = world.routes.get(QUICK_PAGE_PATH)
  const tokenized = await page.resource(new Request('http://127.0.0.1:58909' + QUICK_PAGE_PATH + '?' + QUICK_AUTH_QUERY + '=S'))
  assert.equal(tokenized.status, 200)
  assert.match(tokenized.headers.get('set-cookie'), new RegExp('^' + QUICK_AUTH_COOKIE + '=S;'))
  const plain = await page.resource(new Request('http://127.0.0.1:58909' + QUICK_PAGE_PATH))
  assert.equal(plain.headers.get('set-cookie'), null, 'a request without the token mints no cookie')
  const wrong = await page.resource(new Request('http://127.0.0.1:58909' + QUICK_PAGE_PATH + '?' + QUICK_AUTH_QUERY + '=other'))
  assert.equal(wrong.headers.get('set-cookie'), null, 'a wrong token mints no cookie')
  world.dispose()
})

test('a provider-capable connection delivers the tokenized page URL over the channel', async () => {
  const world = fakeScope()
  const quickAuth = { secret: null, peer: null }
  const peer = { signal: { aborted: false } }
  world.scope.connection = {
    createPeer: () => peer,
    authentication: { register: () => () => {} },
  }
  registerQuickAuth(world.scope, quickAuth, { logger: world.scope.logger })
  const endpoint = channelEndpoint()
  mountQuick(world.scope, { packageDir: bundleDir, config: {}, quickAuth, logger: world.scope.logger, command: { argv: ['x'], cwd: bundleDir }, endpoint, spawn: world.spawn })
  const lines = await connectAndRead(endpoint)
  const message = JSON.parse(lines[0])
  assert.deepEqual(message, {
    type: 'auth',
    url: 'http://127.0.0.1:58909' + QUICK_PAGE_PATH + '?' + QUICK_AUTH_QUERY + '=' + quickAuth.secret,
    page: 'http://127.0.0.1:58909' + QUICK_PAGE_PATH,
  })
  assert.equal(world.launches.length, 1)
  world.dispose()
})

test('a companion exit or spawn failure lands in the status, with the stderr tail on exit', async () => {
  const exited = fakeScope()
  mountQuick(exited.scope, { packageDir: bundleDir, config: {}, logger: exited.scope.logger, command: { argv: ['x'], cwd: bundleDir }, endpoint: channelEndpoint(), spawn: exited.spawn })
  await settle()
  exited.child.stderr.write('Electron crashed: something\n')
  exited.child.emit('exit', 1, null)
  await settle()
  const served = await exited.routes.get(QUICK_STATUS_PATH).resource(new Request('http://127.0.0.1:58909' + QUICK_STATUS_PATH))
  const status = await served.json()
  assert.equal(status.phase, 'exited')
  assert.match(status.message, /companion exited \(1\)/)
  assert.match(status.message, /Electron crashed/)
  exited.dispose()
  const failed = fakeScope()
  mountQuick(failed.scope, { packageDir: bundleDir, config: {}, logger: failed.scope.logger, command: { argv: ['x'], cwd: bundleDir }, endpoint: channelEndpoint(), spawn: failed.spawn })
  await settle()
  failed.child.emit('error', new Error('spawn ENOENT'))
  await settle()
  const servedFailed = await failed.routes.get(QUICK_STATUS_PATH).resource(new Request('http://127.0.0.1:58909' + QUICK_STATUS_PATH))
  assert.match((await servedFailed.json()).message, /ENOENT/)
  failed.dispose()
})
