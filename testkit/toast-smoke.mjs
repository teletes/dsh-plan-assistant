/**
 * Local smoke test for the reminder toast windows, outside DSH: the real
 * companion is spawned the way the Host does (mountQuick wires the real
 * control channel), a `notify` goes over the named pipe, and the card is
 * inspected over the Chromium DevTools Protocol: it renders with its
 * buttons, a press reports `notify-action`, a `notify-close` recalls it.
 *
 *   node testkit/toast-smoke.mjs                                   # Electron companion
 *   PLAN_QUICK_TEST_SHELL=shell/src-tauri/target/release/dsh-plan-assistant-shell.exe \
 *     node testkit/toast-smoke.mjs                                 # native shell
 *
 * Electron requires `npm install` inside companion/ and a private
 * --user-data-dir so its single-instance lock does not collide with a
 * companion that a live DSH is running.
 */
import fs from 'node:fs'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mountQuick } from '../quick-host.js'

const packageDir = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const DEBUG_PORT = 9334
const shellExecutable = process.env.PLAN_QUICK_TEST_SHELL ? path.resolve(process.env.PLAN_QUICK_TEST_SHELL) : null
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const disposers = []
let child = null
const scope = {
  effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose) },
  webServer: {
    register: () => () => {},
    getOrigin: () => 'http://127.0.0.1:58910',
  },
  connection: { authenticatedUrl: (url) => url + '?token=SMOKE' },
  logger: { warn: (message) => console.log('[warn] ' + message), error: (message) => console.log('[error] ' + message) },
}
const launch = (program, args, options) => {
  if (path.basename(program).startsWith('dsh-plan-assistant-shell')) {
    // A private data directory: WebView2 refuses a second process on the live
    // companion's folder when the browser options differ (the DevTools port).
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-assistant-toast-data-'))
    child = spawn(program, args, { ...options, env: { ...options.env, PLAN_QUICK_DATA_DIR: dataDir, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + DEBUG_PORT } })
  } else {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-assistant-toast-profile-'))
    child = spawn(program, ['--remote-debugging-port=' + DEBUG_PORT, '--user-data-dir=' + profile, ...args], options)
  }
  child.stderr.on('data', (chunk) => console.log('[companion stderr] ' + String(chunk).trim()))
  return child
}
const mounted = mountQuick(scope, { packageDir, config: { hotkey: 'Ctrl+Alt+Shift+W', companionExecutable: shellExecutable }, logger: scope.logger, spawn: launch })
const messages = []
createInterface({ input: child.stdout }).on('line', (line) => { try { messages.push(JSON.parse(line)) } catch { /* ignore */ } })

const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : '')) }
async function waitFor(predicate, ms = 20000) {
  const until = Date.now() + ms
  while (Date.now() < until) { if (await predicate()) return true; await sleep(100) }
  return false
}
const seen = (type, extra = () => true) => messages.find((message) => message.type === type && extra(message))

async function cdpFor(urlPart) {
  const list = await (await fetch('http://127.0.0.1:' + DEBUG_PORT + '/json/list')).json()
  const page = list.find((target) => target.type === 'page' && target.url.endsWith(urlPart))
  if (page === undefined) throw new Error('page not attached yet: ' + list.map((one) => one.url).join(', '))
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  let id = 0
  const pending = new Map()
  ws.onmessage = (event) => { const data = JSON.parse(event.data); if (data.id !== undefined && pending.has(data.id)) { pending.get(data.id)(data); pending.delete(data.id) } }
  const call = (method, params = {}) => new Promise((resolve) => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
  const evaluate = async (expression) => {
    const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.result?.exceptionDetails) throw new Error(result.result.exceptionDetails.text)
    return result.result?.result?.value
  }
  return { evaluate, close: () => ws.close() }
}

try {
  check('the companion reports ready', await waitFor(() => seen('ready')))
  const capability = await waitFor(() => seen('notify-capability')) && seen('notify-capability')
  check('the companion reports its reminder capability', Boolean(capability), JSON.stringify(capability))
  check('the capability names a working channel with actions', Boolean(capability) && capability.supported === true && capability.actions === true && (capability.channel === 'window' || capability.channel === 'native'))
  if (capability && capability.channel === 'native') {
    console.log('INFO native channel on this platform; the window checks are skipped')
  } else {
    mounted.send({
      type: 'notify',
      id: 'smoke-1',
      app: '计划助手',
      title: '到期了：冒烟测试',
      body: '12:00 到期 · 计划：测试',
      actions: ['完成', '稍后 10 分钟', '推迟到明天'],
      channel: 'window',
    })
    check('the card reports shown', await waitFor(() => seen('notify-shown', (message) => message.id === 'smoke-1')))
    let page = null
    for (let attempt = 0; attempt < 50 && page === null; attempt++) {
      try { page = await cdpFor('toast.html') } catch { await sleep(100) }
    }
    check('the card page is attached to DevTools', page !== null)
    if (page !== null) {
      const rendered = await page.evaluate(`({
        title: document.getElementById('title').textContent,
        body: document.getElementById('body').textContent,
        buttons: [...document.querySelectorAll('.btn')].map((b) => b.textContent),
        close: document.getElementById('close').textContent,
        closeLabel: document.getElementById('close').getAttribute('aria-label'),
        visible: document.getElementById('card').getBoundingClientRect().height > 0,
      })`)
      check('the card renders the title, body, and three buttons', rendered.title === '到期了：冒烟测试' && rendered.body === '12:00 到期 · 计划：测试' && rendered.buttons.length === 3, JSON.stringify(rendered))
      // The page's own static text must survive the build: the × is U+00D7 and
      // its label is Chinese, not the mojibake of a UTF-8 file read as GBK.
      check('the static page text is intact (× is U+00D7, the label is Chinese)', rendered.close === '\u00d7' && rendered.closeLabel === '关闭', JSON.stringify({ close: rendered.close, code: rendered.close.codePointAt(0)?.toString(16), label: rendered.closeLabel }))
      await page.evaluate(`document.querySelectorAll('.btn')[0].click()`)
      const action = await waitFor(() => seen('notify-action', (message) => message.id === 'smoke-1'))
      check('pressing the first button reports action 0', action && seen('notify-action', (message) => message.id === 'smoke-1').actionIndex === 0)
      check('the action closes the card', await waitFor(() => seen('notify-closed', (message) => message.id === 'smoke-1')))
      page.close()
    }
    mounted.send({ type: 'notify', id: 'smoke-2', title: '即将到期：第二条', body: '', actions: ['完成', '稍后 10 分钟', '推迟到明天'], channel: 'window' })
    check('a second card reports shown', await waitFor(() => seen('notify-shown', (message) => message.id === 'smoke-2')))
    mounted.send({ type: 'notify-close', id: 'smoke-2' })
    check('notify-close recalls it', await waitFor(() => seen('notify-closed', (message) => message.id === 'smoke-2')))
  }
} finally {
  mounted.send({ type: 'quit' })
  await waitFor(() => child.exitCode !== null, 5000)
  if (child.exitCode === null) child.kill()
  for (const dispose of disposers) dispose()
}
const failed = results.filter((result) => !result.ok).length
console.log('\n' + (results.length - failed) + '/' + results.length + ' checks passed')
process.exit(failed === 0 ? 0 : 1)
