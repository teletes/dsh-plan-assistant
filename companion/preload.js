'use strict'
/**
 * Preload for the quick-capture window: the only bridge the page gets.
 *
 * Exposed as `window.planQuick` through contextBridge (contextIsolation is
 * on, Node integration is off, the renderer is sandboxed). The page uses it
 * for the things a web page cannot do to its own window — hide, stay open
 * when it loses focus, hand over to the main DSH window, fit the window to
 * its content — and for facts only the companion knows (the effective
 * hotkey, the system dark mode). Everything about the data goes to the Host
 * over HTTP instead; this bridge never touches the plan store.
 */
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('planQuick', {
  /** Hide the window (Esc, the close button). */
  hide: () => ipcRenderer.send('plan-quick:hide'),
  /** Pin (keep the window open when it loses focus) or unpin. */
  setPinned: (pinned) => ipcRenderer.send('plan-quick:pinned', pinned === true),
  /** Focus the main DSH window and hide this one. */
  openPanel: () => ipcRenderer.send('plan-quick:open-panel'),
  /** Fit the window to the rendered content height (px), clamped by the companion. */
  fitHeight: (height) => ipcRenderer.send('plan-quick:height', Math.round(Number(height) || 0)),
  /** `{ hotkey, dark, pinned, electron }` — the companion's current facts. */
  info: () => ipcRenderer.invoke('plan-quick:info'),
  /** Report whether the page reaches the Host's API (`{ online, error }`); forwarded to the Host's status route. */
  report: (value) => ipcRenderer.send('plan-quick:report', value),
  /** Subscribe to system dark-mode changes; returns the unsubscribe function. */
  onTheme: (listener) => {
    const handler = (_event, dark) => listener(dark === true)
    ipcRenderer.on('plan-quick:theme', handler)
    return () => ipcRenderer.removeListener('plan-quick:theme', handler)
  },
})
