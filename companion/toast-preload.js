'use strict'
/**
 * Preload for the reminder toast window: the only bridge the page gets.
 *
 * Exposed as `window.planToast` through contextBridge (contextIsolation is
 * on, Node integration is off, the renderer is sandboxed). The page receives
 * one `show` payload (`{ app, title, body, actions, theme }`) and a `hide`
 * signal, and sends back the content height, a pressed action index, a
 * dismiss, and an open (the card body was clicked). Nothing about the plan
 * data passes through here — the companion owns the ids and tells the Host.
 */
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('planToast', {
  /** Subscribe to `show` payloads; returns the unsubscribe function. */
  onShow: (listener) => {
    const handler = (_event, payload) => listener(payload)
    ipcRenderer.on('plan-toast:show', handler)
    return () => ipcRenderer.removeListener('plan-toast:show', handler)
  },
  /** Subscribe to the hide signal (the card plays its leave animation). */
  onHide: (listener) => {
    const handler = () => listener()
    ipcRenderer.on('plan-toast:hide', handler)
    return () => ipcRenderer.removeListener('plan-toast:hide', handler)
  },
  /** Fit the window to the rendered content height (px), clamped by the companion. */
  fitHeight: (height) => ipcRenderer.send('plan-toast:height', Math.round(Number(height) || 0)),
  /** A button was pressed: `index` in the order the payload listed the actions. */
  act: (index) => ipcRenderer.send('plan-toast:action', Math.round(Number(index) || 0)),
  /** The × was pressed. */
  dismiss: () => ipcRenderer.send('plan-toast:dismiss'),
  /** The card body was clicked. */
  open: () => ipcRenderer.send('plan-toast:open'),
})
