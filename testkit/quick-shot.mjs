/**
 * README screenshots of the quick-capture window: the same stand-ins as
 * quick-smoke.mjs — a fake Host serving the real page routes behind a fake
 * launch token, and the real companion Electron — driven through two states
 * and captured over the Chromium DevTools Protocol.
 *
 *   quick-capture.png   a typed line with its parsed chips, over the Today list
 *   quick-plan.png      Plan mode following a running generation
 *
 *   node testkit/quick-shot.mjs [outdir]     # default: docs/screenshots
 *
 * The window shows on screen for a few seconds. A companion that a running DSH
 * already started owns Alt+Space, so the registration may report
 * `hotkey-taken`; the pictures show the configured key either way. The light
 * theme is forced so the pictures match the panel screenshots.
 * Requires `npm install` inside companion/ (Electron present).
 */
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { mountQuick, QUICK_PAGE_PATH } from '../quick-host.js'

const packageDir = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const outDir = path.resolve(process.argv[2] ?? path.join(packageDir, 'docs', 'screenshots'))
const DEBUG_PORT = 9334
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ── A demo plan store behind the real route shapes (times relative to now) ──
let rev = 1
const now = Date.now()
const minutes = (ms) => now + ms * 60 * 1000
const endOfDay = new Date(new Date().setHours(23, 59, 0, 0)).getTime()
// A slice of what is left of today (at least a minute, at most half an hour),
// so the in-progress / next / later blocks stay on today's side of midnight.
const slot = Math.max(60000, Math.min(30 * 60000, Math.floor((endOfDay - now) / 6)))
const todos = [
  { id: 't1', text: '回复评审意见', due: minutes(-18 * 60), priority: 'q1', done: false, createdAt: minutes(-24 * 60) },
  { id: 't2', text: '整理面试项目亮点', due: endOfDay, pinned: true, order: 1, priority: 'q2', done: false, createdAt: now },
  { id: 't3', text: '刷 20 道二叉树题', start: now - slot, due: now + slot, priority: 'q2', done: false, createdAt: now },
  { id: 't5', text: '复盘消息队列笔记', start: now + 2 * slot, due: now + 3 * slot, priority: 'q2', done: false, createdAt: now },
  { id: 't7', text: '取快递', due: now + 5 * slot, priority: 'q3', done: false, createdAt: now },
  { id: 't8', text: '看技术周报', due: now + 6 * slot, priority: 'q4', done: false, createdAt: now },
  { id: 't4', text: '晨会同步', start: minutes(-600), done: true, doneAt: now, createdAt: now },
]
const generations = []
const state = () => ({ plans: [], todos, trash: [], generations, rev })
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })

// Every connected event stream, so a store revision reaches the page at once.
const streams = new Set()
const bump = () => { rev += 1; for (const response of streams) response.write('data: {"rev":' + rev + '}\n\n') }

// ── HTTP: the Host's routes, plus the auth exchange the real frontend-static performs ──
const routes = new Map()
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  const send = (result) => {
    response.writeHead(result.status, Object.fromEntries(result.headers))
    if (request.method === 'HEAD') return response.end()
    return result.arrayBuffer().then((buffer) => response.end(Buffer.from(buffer)))
  }
  if (url.pathname === '/' && url.searchParams.get('token') === 'SMOKE') {
    response.writeHead(302, { 'set-cookie': 'dsh-browser=smoke; Path=/; HttpOnly; SameSite=Strict', location: '/' })
    return response.end()
  }
  if (url.pathname === '/') return send(new Response('<!doctype html><title>DSH</title>'))
  if (url.pathname === '/api/plan-assistant/items') {
    if (request.method === 'GET') return send(json(state()))
    let body = ''
    for await (const chunk of request) body += chunk
    const payload = JSON.parse(body)
    if (payload.action === 'add') todos.push({ id: 't' + rev++, text: payload.text, due: payload.due, start: payload.start, priority: payload.priority, tags: payload.tags, done: false, createdAt: Date.now() })
    if (payload.action === 'generation.create') {
      generations.push({ id: 'g1', goal: payload.goal, status: 'parsing', createdAt: Date.now(), updatedAt: Date.now(), mode: 'session', sessionId: 's1', facts: [], questions: [] })
      return send(json({ ...state(), generation: generations[generations.length - 1] }))
    }
    rev += 1
    return send(json(state()))
  }
  if (url.pathname === '/api/plan-assistant/events') {
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.write('data: {"rev":' + rev + '}\n\n')
    streams.add(response)
    request.on('close', () => streams.delete(response))
    return
  }
  const route = routes.get(url.pathname)
  if (route === undefined) return send(new Response('not found', { status: 404 }))
  return send(await route.resource(new Request(url)))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = 'http://127.0.0.1:' + server.address().port

// ── A scope with the three services mountQuick injects ──
const disposers = []
let child = null
let profile = null
const scope = {
  effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose) },
  webServer: { register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path) }, getOrigin: () => origin },
  connection: { authenticatedUrl: (url) => url + (url.includes('?') ? '&' : '?') + 'token=SMOKE' },
  logger: { warn: (message) => console.log('[warn] ' + message), error: (message) => console.log('[error] ' + message) },
}
// The companion is launched the way launchCompanion does; the DevTools port
// and a private profile are added (the profile keeps Electron's single-instance
// lock from colliding with a companion that a live DSH is running).
const launchWithDevtools = (program, args, options) => {
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-assistant-quick-shot-'))
  child = spawn(program, ['--remote-debugging-port=' + DEBUG_PORT, '--user-data-dir=' + profile, ...args], options)
  child.stderr.on('data', (chunk) => console.log('[companion stderr] ' + String(chunk).trim()))
  return child
}
const mounted = mountQuick(scope, { packageDir, config: { hotkey: 'Alt+Space' }, logger: scope.logger, spawn: launchWithDevtools })
const send = (message) => mounted.send(message)
const messages = []
createInterface({ input: child.stdout }).on('line', (line) => { try { messages.push(JSON.parse(line)) } catch { /* ignore */ } })

// ── Checks and helpers ──
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : '')) }

async function waitFor(predicate, ms = 15000) {
  const until = Date.now() + ms
  while (Date.now() < until) { if (await predicate()) return true; await sleep(100) }
  return false
}

/** One DevTools connection to the quick page; `evaluate` and `call` as in quick-smoke.mjs. */
async function cdp() {
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      const list = await (await fetch('http://127.0.0.1:' + DEBUG_PORT + '/json/list')).json()
      const page = list.find((target) => target.type === 'page' && target.url.startsWith(origin + QUICK_PAGE_PATH))
      if (page === undefined) throw new Error('page not attached yet')
      const ws = new WebSocket(page.webSocketDebuggerUrl)
      await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
      let id = 0
      const pending = new Map()
      ws.onmessage = (event) => { const data = JSON.parse(event.data); if (data.id !== undefined && pending.has(data.id)) { pending.get(data.id)(data); pending.delete(data.id) } }
      const call = (method, params = {}) => new Promise((resolve) => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
      const evaluate = async (expression) => {
        const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
        if (result.result?.exceptionDetails) throw new Error(result.result.exceptionDetails.text + ' ' + (result.result.exceptionDetails.exception?.description ?? ''))
        return result.result?.result?.value
      }
      return { call, evaluate, close: () => ws.close() }
    } catch (error) { await sleep(200) }
  }
  throw new Error('DevTools endpoint never became ready')
}

/** Type into the composer the way a user would; Enter submits when told to. */
const type = (text, enter = false) => `(() => { const field = document.querySelector('textarea'); field.focus(); field.value = ${JSON.stringify(text)}; field.dispatchEvent(new Event('input', { bubbles: true })); ${enter ? "field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));" : ''} return true })()`

/** Capture the window's content once it is visible and its height has settled. */
async function capture(page, file) {
  // A click anywhere else hides an unpinned window; bring it back first.
  if (!(await page.evaluate('document.visibilityState === "visible"'))) { send({ type: 'show' }); await sleep(300) }
  const height = await page.evaluate('window.innerHeight')
  await waitFor(async () => (await page.evaluate('window.innerHeight')) === height && (await page.evaluate('document.documentElement.scrollHeight <= window.innerHeight + 1')), 4000)
  await sleep(500)
  // What the picture holds: the viewport is the window, so everything visible must fit inside it.
  const layout = await page.evaluate('(() => { const box = (selector) => { const node = document.querySelector(selector); if (node === null) return null; const r = node.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)] }; return { inner: [window.innerWidth, window.innerHeight], dpr: window.devicePixelRatio, top: box(".qc-top"), composer: box(".qc-composer"), chips: box(".chips"), list: box(".qc-list"), gen: box(".gen"), foot: box(".qc-foot"), scroll: document.documentElement.scrollHeight, listClipped: (() => { const list = document.querySelector(".qc-list"); return list !== null && list.scrollHeight > list.clientHeight + 1 })() } })()')
  console.log('     layout ' + JSON.stringify(layout))
  const fits = layout.foot !== null && layout.foot[3] <= layout.inner[1] && layout.scroll <= layout.inner[1] + 1 && !layout.listClipped
  check('everything visible fits the window', fits, JSON.stringify(layout))
  const shot = await page.call('Page.captureScreenshot', { format: 'png' })
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(file, Buffer.from(shot.result.data, 'base64'))
  return fs.statSync(file).size
}

// A hard stop, so a failed run never leaves an always-on-top window behind.
const watchdog = setTimeout(() => { console.error('quick-shot: timed out'); if (child !== null && child.exitCode === null) child.kill(); process.exit(1) }, 90000)

try {
  check('companion registered the hotkey or found it owned by a running DSH', await waitFor(() => messages.some((message) => message.type === 'ready' || message.type === 'hotkey-taken')), messages.filter((message) => message.type === 'log').map((message) => message.msg).join('; '))
  send({ type: 'show' })
  check('the window is shown', await waitFor(() => messages.some((message) => message.type === 'shown')))
  const page = await cdp()
  await page.evaluate('document.querySelector(".qc-list-head") !== null ? true : new Promise((resolve) => { const timer = setInterval(() => { if (document.querySelector(".qc-list-head") !== null) { clearInterval(timer); resolve(true) } }, 100) })')
  // Pinned while the scene is set up, so a stray click cannot hide it; the
  // pin itself is released before the pictures, which show it unset.
  await page.evaluate('window.planQuick.setPinned(true)')
  await page.evaluate('document.documentElement.dataset.theme = "light"')
  const online = await page.evaluate('document.querySelector(".qc-foot .sync")?.textContent ?? ""')
  check('the page loaded the store through the cookie-authenticated route', /实时同步|Live/.test(online), online.trim())
  const rows = await page.evaluate('[...document.querySelectorAll(".row .tt")].map((node) => node.firstChild.textContent.trim())')
  // The overdue row sits in the triage card and the done one in the folded line, so five rows.
  check('the Today list renders the demo rows', rows.length === 5 && rows[0] === '整理面试项目亮点' && rows.includes('取快递') && rows.includes('看技术周报'), rows.join(' | '))
  const triage = await page.evaluate('({ triage: document.querySelector(".triage")?.textContent ?? "", fold: document.querySelector(".fold")?.textContent ?? "" })')
  check('the overdue card and the folded done line are there', /逾期 1/.test(triage.triage) && /已完成 · 1/.test(triage.fold), JSON.stringify(triage))
  const info = await page.evaluate('window.planQuick.info()')
  check('the footer names the configured hotkey', info.hotkey === 'Alt+Space', JSON.stringify(info))

  // 1. A typed line and the chips it parsed into.
  await page.evaluate(type('明天 15:00-16:00 整理 Redis 缓存穿透笔记 p1 #面试 备注：带上那篇文章'))
  await sleep(400)
  const chips = await page.evaluate('[...document.querySelectorAll(".chip")].map((node) => node.textContent.replace("×", "").trim())')
  check('the typed line shows its chips', chips.length >= 5, chips.join(' | '))
  await page.evaluate('window.planQuick.setPinned(false)')
  const first = await capture(page, path.join(outDir, 'quick-capture.png'))
  check('quick-capture.png written', first > 10000, first + ' bytes')

  // 2. Plan mode: a goal starts the generator, and the window follows it.
  await page.evaluate('window.planQuick.setPinned(true)')
  await page.evaluate('document.querySelectorAll(".seg button")[1].click()')
  await page.evaluate(type('两周内准备完年终述职汇报', true))
  check('generation.create reached the API', await waitFor(() => generations.length === 1), JSON.stringify(generations[0] ?? null))
  const deadline = new Date(now + 14 * 86400000)
  Object.assign(generations[0], {
    status: 'drafting', createdAt: Date.now() - 192000, answeredAt: Date.now() - 96000, lastActivityAt: Date.now(), streamChars: 1204,
    parsed: { title: '年终述职汇报', deadline: [deadline.getFullYear(), String(deadline.getMonth() + 1).padStart(2, '0'), String(deadline.getDate()).padStart(2, '0')].join('-'), budgetMinPerDay: 60 },
    facts: [{ id: 'f1', text: '现有计划里没有相关安排', kind: 'ok', at: Date.now() }, { id: 'f2', text: '去年的述职模板在 12 月的笔记里', kind: 'ok', at: Date.now() }, { id: 'f3', text: '每个工作日可投入约 1 小时', kind: 'warn', at: Date.now() }],
    questions: [{ id: 'q1', text: '先写提纲还是先收集数据？', options: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }], answer: 'a' }],
    activity: [
      { at: Date.now() - 9000, kind: 'say', text: '先看现有计划。' },
      { at: Date.now() - 6000, kind: 'tool', name: 'plan', callId: 'c1', hint: 'list', done: true },
      { at: Date.now() - 1000, kind: 'think' },
    ],
  })
  bump()
  const drafting = await waitFor(async () => /正在生成草稿|Composing/.test(await page.evaluate('document.querySelector("[data-gen-head]")?.textContent ?? ""')), 8000)
  await sleep(1500)
  const view = await page.evaluate('({ head: document.querySelector("[data-gen-head]")?.textContent, title: document.querySelector(".gen-h b")?.textContent, stage: document.querySelector(".rail-l b")?.textContent, trail: document.querySelectorAll(".trail-row").length, clock: document.querySelector("[data-gen-clock]")?.textContent, placeholder: document.querySelector("textarea")?.placeholder, list: document.querySelector(".qc-list") !== null, width: document.documentElement.scrollWidth, innerWidth: window.innerWidth })')
  // The newest activity entry is the live head; the two before it are the trail.
  check('the window shows the generation alone: title, drafting stage, the live block, no Today list', drafting && view.list === false && /年终述职汇报/.test(view.title ?? '') && /拆解|Draft/.test(view.stage ?? '') && view.trail === 2 && /已进行 [1-9]\d*:\d\d/.test(view.clock ?? '') && view.width <= view.innerWidth, JSON.stringify(view))
  await page.evaluate('window.planQuick.setPinned(false)')
  const second = await capture(page, path.join(outDir, 'quick-plan.png'))
  check('quick-plan.png written', second > 10000, second + ' bytes')
  page.close()
} catch (error) {
  check('the run completed without throwing', false, error.message)
} finally {
  clearTimeout(watchdog)
  for (const dispose of disposers.reverse()) dispose()
  server.close()
  if (child !== null && child.exitCode === null) child.kill()
  // The private profile is this run's own; Electron may still hold a file for a moment.
  for (let attempt = 0; attempt < 10 && profile !== null && fs.existsSync(profile); attempt++) {
    try { fs.rmSync(profile, { recursive: true, force: true }) } catch { await sleep(300) }
  }
}

const failed = results.filter((result) => !result.ok).length
console.log('\n' + (results.length - failed) + '/' + results.length + ' checks passed — ' + path.join(outDir, 'quick-capture.png') + ', ' + path.join(outDir, 'quick-plan.png'))
process.exit(failed === 0 ? 0 : 1)
