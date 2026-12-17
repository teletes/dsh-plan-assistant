'use strict'
/**
 * plan-assistant companion — the Electron half of the quick-capture window.
 *
 * The DSH Host plugin cannot create windows or register OS-level hotkeys
 * (the Host runs as a separate Node process), so it spawns this program
 * with child_process and talks to it over ndjson:
 *
 *   Host → companion   over a named pipe / Unix socket whose path arrives in
 *                      PLAN_QUICK_CHANNEL, one JSON object per line:
 *                      {"type":"auth","url":"http://127.0.0.1:PORT/?token=…","page":"http://127.0.0.1:PORT/plan-assistant/quick"}
 *                      {"type":"hotkey","accelerator":"Alt+Space"}
 *                      {"type":"show"} · {"type":"hide"} · {"type":"toggle"} · {"type":"open-panel"} · {"type":"quit"}
 *                      {"type":"notify","id":"plan-reminder-…","title":"到期了：周报","body":"12:00 到期","actions":["完成","稍后 10 分钟","推迟到明天"],"channel":"auto|window|native"}
 *                      {"type":"notify-close","id":"plan-reminder-…"}        (recall a toast whose todos are done)
 *   companion → Host   one JSON object per line on stdout:
 *                      {"type":"ready","hotkey":"Alt+Space"}
 *                      {"type":"hotkey-taken","hotkey":"Alt+Space"}
 *                      {"type":"shown"} · {"type":"hidden"}
 *                      {"type":"notify-capability","supported":true,"actions":true,"native":false,"channel":"window"}
 *                      {"type":"notify-shown","id":"…"} · {"type":"notify-click","id":"…"} · {"type":"notify-closed","id":"…"}
 *                      {"type":"notify-action","id":"…","actionIndex":0}     (0 = 完成, 1 = 稍后, 2 = 推迟到明天)
 *                      {"type":"notify-failed","id":"…","error":"…"}
 *                      {"type":"log","level":"info|warn|error","msg":"…"}
 *                      {"type":"page","online":true,"error":null}
 *
 * Reminders are shown as the companion's own toast windows (./toast.js):
 * frameless cards at the bottom-right of the screen with the action buttons,
 * independent of the OS notification toggle. Native OS notifications are
 * used only when the Host asks for `channel: "native"`, or on macOS with
 * `auto`, where Electron 33 supports their buttons.
 *   launch environment  PLAN_QUICK_CHANNEL (the pipe path), PLAN_QUICK_HOTKEY
 *
 * This program holds no business logic: the window shows the page the Host
 * serves on the loopback origin (the auth URL mints the cookie that lets the
 * page call /api), and the page itself decides what to render. The only
 * page-facing bridge is `window.planQuick` (see preload.js): hide, pin,
 * open the main DSH window, report the content height, and theme changes.
 *
 * Lifetime: the control connection closing (the Host exited or disposed the
 * plugin) quits the app; the hotkey is unregistered on will-quit so a crashed
 * Host never leaves a dangling Alt+Space grab behind.
 */
const { app, BrowserWindow, globalShortcut, ipcMain, nativeTheme, screen, shell, Notification } = require('electron')
const path = require('node:path')
const net = require('node:net')
const { createToastHost } = require('./toast.js')

/** Window geometry: the width is fixed (wide enough for the quadrant board);
 * the height always equals the page's content, clamped to the display. */
const WIDTH = 640
const MIN_HEIGHT = 160
const MAX_HEIGHT = 760
/** The default hotkey; the Host may replace it with a `hotkey` message. */
const DEFAULT_HOTKEY = 'Alt+Space'
/** Protocol the DSH desktop shell registers; `dsh://open` focuses its main window. */
const DSH_OPEN_URL = 'dsh://open'

const state = {
  win: null,
  hotkey: DEFAULT_HOTKEY,
  pinned: false,
  authUrl: null,
  pageUrl: null,
  allowedOrigin: null,
  loading: null,
  /** The window's initial `about:blank` load; the first auth navigation waits for it (see loadPage). */
  initial: null,
  /** Live native toasts by id, so a later notify-close can recall one. */
  notifications: new Map(),
  /** The reminder toast windows (./toast.js); created once the app is ready. */
  toasts: null,
}

/** Write one control message to the Host; a closed pipe is never fatal. */
function out(message) {
  try {
    process.stdout.write(JSON.stringify(message) + '\n')
  } catch (_error) {
    // The Host is gone; stdin's end event quits the app shortly.
  }
}

/** A URL for logs and the status route: query and fragment dropped (the auth URL carries the launch token). */
function safeUrl(value) {
  return String(value).split('?')[0].split('#')[0]
}

/** Place the window at the centre of the display the cursor is on and show it. */
function show() {
  const win = state.win
  if (win === null || win.isDestroyed()) return
  const cursor = screen.getCursorScreenPoint()
  const area = screen.getDisplayNearestPoint(cursor).workArea
  const [width, height] = win.getSize()
  const x = Math.round(area.x + Math.max(0, (area.width - width) / 2))
  const y = Math.round(area.y + Math.max(0, (area.height - height) / 2))
  win.setPosition(x, y, false)
  win.show()
  // The input should be ready to type into: focus is the point of the hotkey.
  win.focus()
  out({ type: 'shown' })
}

/** Hide the window; hidden windows keep their page, so the next show is instant. */
function hide() {
  const win = state.win
  if (win === null || win.isDestroyed()) return
  if (!win.isVisible()) return
  win.hide()
  out({ type: 'hidden' })
}

function toggle() {
  const win = state.win
  if (win === null || win.isDestroyed()) return
  if (win.isVisible() && !win.isMinimized()) hide()
  else show()
}

/**
 * Make the window exactly as tall as the page's content, keeping the top
 * edge still and the window on screen; taller content grows the window up
 * to the display's limit, beyond which the page scrolls inside the list.
 */
function fitHeight(requested) {
  const win = state.win
  if (win === null || win.isDestroyed()) return
  const height = Math.trunc(Number(requested))
  if (!Number.isFinite(height)) return
  const [x, y] = win.getPosition()
  const [width, current] = win.getSize()
  const area = screen.getDisplayMatching({ x, y, width, height: MIN_HEIGHT }).workArea
  const ceiling = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, area.height - 40))
  const next = Math.min(ceiling, Math.max(MIN_HEIGHT, height))
  if (process.env.PLAN_QUICK_DEBUG_FIT) out({ type: 'log', level: 'warn', msg: 'fitHeight ' + height + ' current ' + current + ' ceiling ' + ceiling + ' -> ' + next })
  if (current === next) return
  win.setSize(width, next, false)
  // setSize keeps the top-left corner on most platforms; pin it explicitly.
  win.setPosition(x, y, false)
}

/** (Re)register the global hotkey; reports which outcome the OS gave. */
function setHotkey(accelerator) {
  const next = typeof accelerator === 'string' && accelerator.trim() !== '' ? accelerator.trim() : DEFAULT_HOTKEY
  globalShortcut.unregisterAll()
  state.hotkey = next
  let registered = false
  try {
    registered = globalShortcut.register(next, toggle)
  } catch (error) {
    out({ type: 'log', level: 'error', msg: 'invalid accelerator ' + next + ': ' + (error && error.message) })
  }
  if (registered) out({ type: 'ready', hotkey: next })
  else out({ type: 'hotkey-taken', hotkey: next })
  return registered
}

/**
 * Authenticate the window's cookie jar, then load the quick page. The auth
 * URL is the Host origin's root carrying the process launch token; the Host
 * answers it with the signed cookie and a redirect to the clean root. The
 * full GUI briefly loads in the hidden window — harmless, and the only
 * supported way to mint the cookie.
 *
 * Two guards against a race that otherwise loses the cookie: the window's
 * initial `about:blank` load must have finished first (a late `finish` from
 * it resolves the auth navigation's promise early, and the page load that
 * follows would cut the token exchange short), and the exchange is verified
 * by the cookie it must leave behind — retried a few times when it did not.
 */
async function loadPage() {
  const win = state.win
  if (win === null || win.isDestroyed() || state.authUrl === null || state.pageUrl === null) return
  if (state.initial !== null) { await state.initial; state.initial = null }
  const run = async () => {
    let minted = false
    for (let attempt = 0; attempt < 3 && !minted; attempt += 1) {
      try {
        await win.loadURL(state.authUrl)
      } catch (error) {
        out({ type: 'log', level: 'warn', msg: 'auth navigation failed: ' + (error && error.code ? error.code : String(error)) })
      }
      minted = await hasSessionCookie(win, state.pageUrl)
      if (!minted) await new Promise((resolve) => setTimeout(resolve, 400))
    }
    if (!minted) out({ type: 'log', level: 'error', msg: 'auth exchange left no session cookie for ' + safeUrl(state.pageUrl) })
    try {
      await win.loadURL(state.pageUrl)
    } catch (error) {
      out({ type: 'log', level: 'error', msg: 'page navigation failed: ' + (error && error.code ? error.code : String(error)) })
    }
  }
  state.loading = run()
  await state.loading
  state.loading = null
}

/** Whether the window's session holds any cookie for the page URL — the token exchange's result. */
async function hasSessionCookie(win, url) {
  try {
    const cookies = await win.webContents.session.cookies.get({ url })
    return cookies.length > 0
  } catch (_error) {
    return false
  }
}

function openPanel() {
  hide()
  shell.openExternal(DSH_OPEN_URL).catch(() => {})
}

/**
 * The channel a reminder is shown through. The default is the companion's
 * own toast window: it works whatever the OS notification toggle says and
 * carries the action buttons on every platform. Native OS notifications are
 * used when the Host asks for them, or on macOS with `auto`, where this
 * Electron version supports their buttons (`actions` is darwin-only in 33).
 */
const NOTIFY_NATIVE_PLATFORM = process.platform === 'darwin'

/** True when the OS notifications API is present and supported here. */
function notificationsSupported() {
  return typeof Notification === 'function' && typeof Notification.isSupported === 'function' && Notification.isSupported()
}

/** Resolve the channel for one notify message: 'window' or 'native'. */
function notifyChannel(message) {
  if (message.channel === 'native') return 'native'
  if (message.channel === 'window') return 'window'
  return NOTIFY_NATIVE_PLATFORM ? 'native' : 'window'
}

/** The effective channel under `auto` on this platform, for the capability report. */
function autoChannel() {
  return NOTIFY_NATIVE_PLATFORM ? 'native' : 'window'
}

/** Report what this companion can do with reminders (sent once after ready). */
function reportNotifyCapability() {
  out({ type: 'notify-capability', supported: true, actions: true, native: notificationsSupported(), channel: autoChannel() })
}

/**
 * Show one reminder (Host message `notify`). The Host owns the meaning of
 * the action labels and gets their index back; the id identifies the card
 * or toast so `notify-close` can recall it.
 */
function showNotification(message) {
  const id = typeof message.id === 'string' && message.id !== '' ? message.id : 'plan-reminder-' + Date.now().toString(36)
  const labels = Array.isArray(message.actions)
    ? message.actions.filter((text) => typeof text === 'string' && text !== '').slice(0, 3)
    : []
  if (notifyChannel(message) === 'window') {
    if (state.toasts === null) {
      out({ type: 'notify-failed', id, error: 'toast windows are not ready' })
      return
    }
    const shown = state.toasts.show({
      id,
      app: typeof message.app === 'string' && message.app !== '' ? message.app : '计划助手',
      title: typeof message.title === 'string' && message.title !== '' ? message.title : '计划助手',
      body: typeof message.body === 'string' ? message.body : '',
      actions: labels,
      theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
    })
    if (!shown) out({ type: 'notify-failed', id, error: 'toast window could not be created' })
    return
  }
  if (!notificationsSupported()) {
    out({ type: 'notify-failed', id, error: 'unsupported' })
    return
  }
  try {
    // Re-showing an id replaces the toast that carried it.
    const previous = state.notifications.get(id)
    if (previous !== undefined) { previous.close(); state.notifications.delete(id) }
    const note = new Notification({
      id,
      groupId: 'plan-assistant',
      title: typeof message.title === 'string' && message.title !== '' ? message.title : '计划助手',
      body: typeof message.body === 'string' ? message.body : '',
      ...(NOTIFY_NATIVE_PLATFORM && labels.length > 0 ? { actions: labels.map((text) => ({ type: 'button', text })) } : {}),
    })
    note.on('show', () => out({ type: 'notify-shown', id }))
    note.on('click', () => { out({ type: 'notify-click', id }); openPanel() })
    // Electron 33 passes the pressed index as the second argument; newer
    // releases put it on the event. Accept either.
    note.on('action', (event, index) => {
      const actionIndex = Number.isInteger(index)
        ? index
        : event !== null && typeof event === 'object' && Number.isInteger(event.actionIndex) ? event.actionIndex : -1
      if (actionIndex >= 0) out({ type: 'notify-action', id, actionIndex })
    })
    note.on('failed', (_event, error) => out({ type: 'notify-failed', id, error: String(error).slice(0, 200) }))
    note.on('close', () => { if (state.notifications.get(id) === note) state.notifications.delete(id) })
    state.notifications.set(id, note)
    note.show()
  } catch (error) {
    out({ type: 'notify-failed', id, error: String(error && error.message ? error.message : error).slice(0, 200) })
  }
}

/** Recall a reminder (Host message `notify-close`): its todos were finished elsewhere. */
function closeNotification(id) {
  if (state.toasts !== null) state.toasts.close(id)
  const note = state.notifications.get(id)
  if (note === undefined) return
  state.notifications.delete(id)
  try { note.close() } catch (_error) { /* already gone */ }
}

/** One ndjson line from the Host. Unknown types are ignored on purpose. */
async function handle(message) {
  if (message === null || typeof message !== 'object') return
  switch (message.type) {
    case 'auth': {
      if (typeof message.url !== 'string' || typeof message.page !== 'string') return
      state.authUrl = message.url
      state.pageUrl = message.page
      try {
        state.allowedOrigin = new URL(message.url).origin
      } catch (_error) {
        state.allowedOrigin = null
      }
      await loadPage()
      return
    }
    case 'hotkey':
      setHotkey(message.accelerator)
      return
    case 'show':
      await (state.loading || null)
      show()
      return
    case 'hide':
      hide()
      return
    case 'toggle':
      await (state.loading || null)
      toggle()
      return
    case 'open-panel':
      openPanel()
      return
    case 'notify':
      showNotification(message)
      return
    case 'notify-close':
      if (typeof message.id === 'string') closeNotification(message.id)
      return
    case 'quit':
      app.quit()
      return
    default:
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: WIDTH,
    height: MIN_HEIGHT,
    useContentSize: true,
    show: false,
    frame: false,
    // The height follows the content and the width is fixed, so there is
    // nothing for the user to drag — but the window stays `resizable`:
    // on Windows a non-resizable window ignores setSize() when it would
    // shrink, so the window could grow with the content and never come
    // back down. User resizes are cancelled in `will-resize` below instead.
    resizable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1f1f22' : '#ffffff',
    title: '计划助手 · 快速记录',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      devTools: true,
    },
  })
  state.win = win
  // Above every ordinary window (the level the shell's own dialogs use), on
  // every workspace, without stealing the taskbar.
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  win.setSkipTaskbar(true)
  // Clicking anywhere else dismisses the panel — the Spotlight/Raycast
  // behaviour — unless the page pinned it.
  win.on('blur', () => {
    if (!state.pinned) hide()
  })
  // The height is the content's, set by fitHeight; a drag on the edge
  // changes nothing.
  win.on('will-resize', (event) => event.preventDefault())
  win.on('closed', () => {
    state.win = null
  })
  // The window is a view onto one loopback origin: nothing else may navigate
  // it, and nothing may open a second window from it.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url).catch(() => {})
    return { action: 'deny' }
  })
  const allowNavigation = (url) => {
    if (state.allowedOrigin === null) return url === 'about:blank'
    return url === state.allowedOrigin || url.startsWith(state.allowedOrigin + '/')
  }
  win.webContents.on('will-navigate', (event, url) => {
    if (!allowNavigation(url)) event.preventDefault()
  })
  win.webContents.on('will-redirect', (event, url) => {
    if (!allowNavigation(url)) event.preventDefault()
  })
  win.webContents.on('will-attach-webview', (event) => event.preventDefault())
  // Diagnostics for the auth chain, reported where the status route shows
  // them: every main-frame navigation and every refused response (4xx/5xx),
  // with whether the answer carried a cookie. Query strings never travel —
  // the auth URL carries the launch token.
  win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    try {
      const status = details.statusCode
      const headers = details.responseHeaders || {}
      const setCookie = Object.keys(headers).some((name) => name.toLowerCase() === 'set-cookie')
      if (details.resourceType === 'mainFrame' || status >= 400) {
        out({
          type: 'log',
          level: status >= 400 ? 'error' : 'info',
          msg: 'http ' + status + ' ' + (typeof details.method === 'string' ? details.method : '') + ' ' + safeUrl(details.url)
            + (details.resourceType === 'mainFrame' ? ' (main frame)' : '') + (setCookie ? ' (set-cookie)' : ''),
        })
      }
    } catch (_error) {
      // Diagnostics never get in the way of the response.
    }
    callback({ responseHeaders: details.responseHeaders })
  })
  win.webContents.on('render-process-gone', (_event, details) => {
    out({ type: 'log', level: 'error', msg: 'renderer gone: ' + details.reason })
  })
  // Navigation diagnostics for the auth chain: every main-frame start,
  // redirect and failure, without query strings. (The response statuses
  // arrive through the webRequest hook above.)
  const nav = (phase, url, extra) => out({ type: 'log', level: 'info', msg: 'nav ' + phase + ' ' + safeUrl(url) + (extra !== undefined ? ' ' + extra : '') })
  win.webContents.on('did-start-navigation', (_event, url, inPlace, mainFrame) => { if (mainFrame && !inPlace) nav('start', url) })
  win.webContents.on('did-redirect-navigation', (_event, url, inPlace, mainFrame) => { if (mainFrame && !inPlace) nav('redirect', url) })
  win.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => { if (isMainFrame && code !== -3) nav('fail', url, code + ' ' + description) })
  // Page → window commands (see preload.js).
  ipcMain.handle('plan-quick:info', () => ({
    hotkey: state.hotkey,
    dark: nativeTheme.shouldUseDarkColors,
    pinned: state.pinned,
    electron: process.versions.electron,
  }))
  ipcMain.on('plan-quick:hide', () => hide())
  ipcMain.on('plan-quick:pinned', (_event, value) => {
    state.pinned = value === true
  })
  ipcMain.on('plan-quick:open-panel', () => openPanel())
  ipcMain.on('plan-quick:height', (_event, height) => fitHeight(height))
  // The page's view of the API, for the Host's status route: the first
  // thing to check when the window says it is not connected.
  ipcMain.on('plan-quick:report', (_event, value) => {
    const report = value !== null && typeof value === 'object' ? value : {}
    out({ type: 'page', online: report.online === true, error: typeof report.error === 'string' ? report.error.slice(0, 120) : null })
  })
  // Page console warnings and errors travel the same way as the companion's
  // own logs; a throwing render otherwise leaves no trace anywhere. URLs
  // drop their query (safeUrl): the auth URL carries the launch token, and
  // the status route these lines reach is public.
  win.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    if (level < 2) return
    out({ type: 'log', level: level >= 3 ? 'error' : 'warn', msg: 'page console: ' + message + ' (' + safeUrl(sourceId).slice(-60) + ':' + line + ')' })
  })
  win.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    // -3 is ERR_ABORTED: every redirect and every superseded navigation.
    if (code === -3 || !isMainFrame) return
    out({ type: 'log', level: 'error', msg: 'page failed to load (' + code + ' ' + description + '): ' + safeUrl(url).slice(0, 160) })
  })
  const onTheme = () => {
    if (!win.isDestroyed()) win.webContents.send('plan-quick:theme', nativeTheme.shouldUseDarkColors)
  }
  nativeTheme.on('updated', onTheme)
  win.on('closed', () => nativeTheme.removeListener('updated', onTheme))
  state.initial = win.loadURL('about:blank').catch(() => {})
  return win
}

/**
 * Connect to the Host's control channel. On Windows the Electron main
 * process cannot read a piped stdin (process.stdin ends the moment it is
 * attached), so the Host listens on a named pipe — a Unix socket elsewhere —
 * and hands the path over in PLAN_QUICK_CHANNEL; this process connects back
 * and reads one ndjson command per line. The connection closing means the
 * Host is gone, which quits the app along with its hotkey.
 */
function connectControlChannel() {
  const channel = process.env.PLAN_QUICK_CHANNEL
  if (typeof channel !== 'string' || channel === '') {
    out({ type: 'log', level: 'error', msg: 'PLAN_QUICK_CHANNEL is missing: start this program through the plan-assistant Host' })
    app.quit()
    return
  }
  const client = net.connect(channel)
  client.setEncoding('utf8')
  let buffer = ''
  // readline delivers partial lines only on close; frame explicitly so a
  // command split across writes still runs.
  client.on('data', (chunk) => {
    buffer += chunk
    let index
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (line === '') continue
      let message
      try {
        message = JSON.parse(line)
      } catch (_error) {
        out({ type: 'log', level: 'warn', msg: 'ignoring a non-JSON control line' })
        continue
      }
      handle(message).catch((error) => {
        out({ type: 'log', level: 'error', msg: 'control message failed: ' + (error && error.message ? error.message : String(error)) })
      })
    }
  })
  client.on('error', (error) => {
    out({ type: 'log', level: 'error', msg: 'control channel failed: ' + (error && error.code ? error.code : String(error)) })
    app.quit()
  })
  client.on('end', () => app.quit())
  client.on('close', () => app.quit())
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  // Another companion already owns the hotkey; launching the exe again is a
  // convenient manual toggle for debugging, so the survivor handles it.
  app.quit()
} else {
  app.on('second-instance', () => toggle())
  app.whenReady().then(() => {
    if (typeof process.versions.electron !== 'string') {
      out({ type: 'log', level: 'error', msg: 'running as plain Node: ELECTRON_RUN_AS_NODE must be removed from the environment' })
      app.quit()
      return
    }
    createWindow()
    // The Host names the hotkey in the launch environment so the grab is right
    // from the first moment; a later `hotkey` message re-registers it.
    const configured = typeof process.env.PLAN_QUICK_HOTKEY === 'string' && process.env.PLAN_QUICK_HOTKEY.trim() !== ''
      ? process.env.PLAN_QUICK_HOTKEY.trim() : DEFAULT_HOTKEY
    setHotkey(configured)
    // The reminder toast windows: ids and their meaning stay with the Host,
    // which hears every press back over stdout.
    state.toasts = createToastHost({
      BrowserWindow,
      screen,
      ipcMain,
      out,
      onShown: (id) => out({ type: 'notify-shown', id }),
      onClick: (id) => { out({ type: 'notify-click', id }); openPanel() },
      onAction: (id, actionIndex) => out({ type: 'notify-action', id, actionIndex }),
      onClosed: (id) => out({ type: 'notify-closed', id }),
    })
    reportNotifyCapability()
    connectControlChannel()
  })
  app.on('will-quit', () => { if (state.toasts !== null) state.toasts.dispose(); globalShortcut.unregisterAll() })
  // Keep running without any visible window: the hotkey is the entry point.
  app.on('window-all-closed', () => {})
}
