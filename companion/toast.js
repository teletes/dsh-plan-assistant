'use strict'
/**
 * plan-assistant companion — the reminder toast windows.
 *
 * Windows toasts from this unpackaged Electron are refused whenever the OS
 * notification toggle is off (and Electron 33 gives them no buttons on
 * Windows anyway), so reminders are shown as the companion's own small
 * windows instead: frameless, transparent, always-on-top cards stacked at
 * the bottom-right of the display the cursor is on, each with the action
 * buttons the Host sent. They show without stealing focus (`showInactive`),
 * close on an action, on the ×, on a click (which also opens the DSH
 * window), or after `AUTO_CLOSE_MS`; at most `MAX_VISIBLE` stand at once,
 * the oldest making room for the newest.
 *
 * The page (`toast.html`) is local and static; it receives one payload per
 * `show`, reports its content height so the window fits the card, and sends
 * back the pressed action index, dismiss, and open. This module holds the
 * window bookkeeping only; the ids and their meaning stay with the Host.
 *
 * Pure about its collaborators: the Electron modules and the callbacks are
 * injected, so testkit/toast-window-probe.cjs drives the real thing.
 */
const path = require('node:path')

/** Card width (the page adds its own margins inside). */
const WIDTH = 360
/** Shortest card; the real height is the page's. */
const MIN_HEIGHT = 90
/** Tallest card, so a long title never covers the screen. */
const MAX_HEIGHT = 260
/** Distance from the work-area edges. */
const MARGIN = 8
/** Vertical distance between stacked cards (the page's shadow lives here). */
const GAP = 2
/** Most cards on screen at once. */
const MAX_VISIBLE = 3
/** A card nobody acted on leaves after this long. */
const AUTO_CLOSE_MS = 45000
/** The leave animation the page plays (toast.html `.leaving`). */
const LEAVE_MS = 180

/**
 * Create the toast host. Registers the page's IPC once.
 * @param deps - `{ BrowserWindow, screen, ipcMain, onAction(id, index), onClick(id), onShown(id), onClosed(id) }`.
 * @returns `{ show(payload), close(id), closeAll(), count(), dispose() }`.
 */
function createToastHost(deps) {
  const { BrowserWindow, screen, ipcMain } = deps
  const onAction = typeof deps.onAction === 'function' ? deps.onAction : () => {}
  const onClick = typeof deps.onClick === 'function' ? deps.onClick : () => {}
  const onShown = typeof deps.onShown === 'function' ? deps.onShown : () => {}
  const onClosed = typeof deps.onClosed === 'function' ? deps.onClosed : () => {}
  const preload = path.join(__dirname, 'toast-preload.js')
  const page = path.join(__dirname, 'toast.html')
  /** The live cards, oldest first: `{ id, win, height, shown, timer }`. */
  const live = []
  let disposed = false

  const bySender = (sender) => live.find((card) => card.win !== null && !card.win.isDestroyed() && card.win.webContents.id === sender.id)

  /** Lay the cards out bottom-up from the work area's bottom-right corner. */
  function layout() {
    if (typeof screen !== 'object' || screen === null) return
    let area
    try {
      const cursor = screen.getCursorScreenPoint()
      area = screen.getDisplayNearestPoint(cursor).workArea
    } catch (_error) {
      return
    }
    const right = area.x + area.width - MARGIN
    let bottom = area.y + area.height - MARGIN
    for (let index = live.length - 1; index >= 0; index -= 1) {
      const card = live[index]
      if (card.win === null || card.win.isDestroyed()) continue
      const x = Math.round(right - WIDTH)
      const y = Math.round(bottom - card.height)
      card.win.setBounds({ x, y, width: WIDTH, height: card.height }, false)
      bottom = y - GAP
    }
  }

  function clearTimer(card) {
    if (card.timer !== null) { clearTimeout(card.timer); card.timer = null }
  }

  function destroy(card) {
    clearTimer(card)
    if (card.win !== null && !card.win.isDestroyed()) card.win.destroy()
  }

  /** Forget a card and let the rest settle into its place. */
  function forget(card) {
    const index = live.indexOf(card)
    if (index >= 0) live.splice(index, 1)
    onClosed(card.id)
    layout()
  }

  /**
   * Close one card: the page plays its leave animation, then the window goes.
   * @param id - the toast id the Host sent.
   */
  function close(id) {
    const card = live.find((one) => one.id === id)
    if (card === undefined || card.closing) return false
    card.closing = true
    clearTimer(card)
    if (card.win === null || card.win.isDestroyed() || !card.shown) { forget(card); destroy(card); return true }
    try { card.win.webContents.send('plan-toast:hide') } catch (_error) { /* gone meanwhile */ }
    card.timer = setTimeout(() => { card.timer = null; forget(card); destroy(card) }, LEAVE_MS)
    if (card.timer !== null && typeof card.timer.unref === 'function') card.timer.unref()
    return true
  }

  /** Make room: the oldest cards leave first when the stack is full. */
  function evict() {
    while (live.length >= MAX_VISIBLE) {
      const oldest = live.find((card) => !card.closing)
      if (oldest === undefined) break
      close(oldest.id)
    }
  }

  /**
   * Show one card. Resolves once the window is on screen (or failed to load).
   * @param payload - `{ id, app, title, body, actions, theme }`.
   */
  function show(payload) {
    if (disposed || typeof BrowserWindow !== 'function') return false
    const data = payload !== null && typeof payload === 'object' ? payload : {}
    const id = typeof data.id === 'string' && data.id !== '' ? data.id : 'plan-reminder-' + Date.now().toString(36)
    // A re-shown id replaces the card that carried it.
    close(id)
    evict()
    let win
    try {
      win = new BrowserWindow({
        width: WIDTH,
        height: MIN_HEIGHT,
        useContentSize: true,
        show: false,
        frame: false,
        transparent: true,
        backgroundColor: '#00000000',
        hasShadow: false,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        // Focusable so the buttons take the keyboard, but it is shown with
        // showInactive(): the user's typing is never interrupted.
        focusable: true,
        title: '计划助手 · 提醒',
        webPreferences: {
          preload,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          spellcheck: false,
        },
      })
    } catch (_error) {
      return false
    }
    const card = { id, win, height: MIN_HEIGHT, shown: false, closing: false, timer: null }
    live.push(card)
    win.setAlwaysOnTop(true, 'screen-saver')
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    win.setSkipTaskbar(true)
    win.on('closed', () => { if (live.indexOf(card) >= 0) forget(card) })
    win.webContents.on('render-process-gone', (_event, details) => {
      if (typeof deps.out === 'function') deps.out({ type: 'log', level: 'error', msg: 'toast renderer gone: ' + details.reason })
      forget(card)
      destroy(card)
    })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    // The page is the only thing this window may show.
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    layout()
    win.loadFile(page).then(() => {
      if (live.indexOf(card) < 0) return
      win.webContents.send('plan-toast:show', {
        app: data.app,
        title: data.title,
        body: data.body,
        actions: Array.isArray(data.actions) ? data.actions : [],
        theme: data.theme === 'dark' ? 'dark' : 'light',
      })
    }).catch((error) => {
      if (typeof deps.out === 'function') deps.out({ type: 'log', level: 'error', msg: 'toast page failed to load: ' + (error && error.message ? error.message : String(error)) })
      forget(card)
      destroy(card)
    })
    return true
  }

  ipcMain.on('plan-toast:height', (event, requested) => {
    const card = bySender(event.sender)
    if (card === undefined) return
    const height = Math.trunc(Number(requested))
    if (!Number.isFinite(height) || height <= 0) return
    const ceiling = typeof screen === 'object' && screen !== null
      ? Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, screen.getPrimaryDisplay().workArea.height - 2 * MARGIN)) : MAX_HEIGHT
    card.height = Math.min(ceiling, Math.max(MIN_HEIGHT, height))
    if (!card.shown && !card.closing) {
      card.shown = true
      layout()
      try { win_showInactive(card.win) } catch (_error) { /* the window went meanwhile */ }
      onShown(card.id)
      card.timer = setTimeout(() => { card.timer = null; close(card.id) }, AUTO_CLOSE_MS)
      if (card.timer !== null && typeof card.timer.unref === 'function') card.timer.unref()
    } else {
      layout()
    }
  })
  ipcMain.on('plan-toast:action', (event, index) => {
    const card = bySender(event.sender)
    if (card === undefined) return
    onAction(card.id, Number.isInteger(index) ? index : -1)
    close(card.id)
  })
  ipcMain.on('plan-toast:dismiss', (event) => {
    const card = bySender(event.sender)
    if (card !== undefined) close(card.id)
  })
  ipcMain.on('plan-toast:open', (event) => {
    const card = bySender(event.sender)
    if (card === undefined) return
    onClick(card.id)
    close(card.id)
  })

  function win_showInactive(win) {
    if (win !== null && !win.isDestroyed()) win.showInactive()
  }

  return {
    show,
    close,
    closeAll() { for (const card of live.slice()) close(card.id) },
    count() { return live.length },
    dispose() {
      disposed = true
      for (const card of live.slice()) { forget(card); destroy(card) }
    },
  }
}

module.exports = { createToastHost, WIDTH, MIN_HEIGHT, MAX_HEIGHT, MARGIN, GAP, MAX_VISIBLE, AUTO_CLOSE_MS, LEAVE_MS }
