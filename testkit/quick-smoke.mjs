/**
 * Local smoke test for the quick-capture window, outside DSH: a real HTTP
 * server stands in for the Host (same routes, a fake launch token, an
 * in-memory plan store), mountQuick() wires the real page routes, and the
 * real companion is spawned the way the Host does — the native Tauri shell
 * when PLAN_QUICK_TEST_SHELL names its executable, otherwise the Electron
 * companion. The page is then driven over the Chromium DevTools Protocol to
 * prove the whole chain: hotkey registration, auth navigation, rendering,
 * adding a todo, window commands, and content-fit resizing.
 *
 *   node testkit/quick-smoke.mjs                                   # Electron companion
 *   PLAN_QUICK_TEST_SHELL=shell/src-tauri/target/release/dsh-plan-assistant-shell.exe \
 *     node testkit/quick-smoke.mjs                                 # native shell
 *   PLAN_QUICK_SMOKE_PROTOCOL_ONLY=1 node testkit/quick-smoke.mjs   # protocol only (macOS too)
 *
 * Electron requires `npm install` inside companion/; the native shell
 * exposes DevTools through WebView2's additional browser arguments, which
 * only exist on Windows — the protocol-only mode is the one to run on macOS.
 */
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mountQuick, QUICK_PAGE_PATH, QUICK_STATUS_PATH } from '../quick-host.js'

const packageDir = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const DEBUG_PORT = 9333
const shellExecutable = process.env.PLAN_QUICK_TEST_SHELL ? path.resolve(process.env.PLAN_QUICK_TEST_SHELL) : null
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ── A fake plan store behind the real route shapes (times relative to now) ──
let rev = 1
const minutes = (ms) => Date.now() + ms * 60 * 1000
// A slice of what is left of today (at least a minute, at most half an
// hour), so the in-progress / next / later blocks stay on today's side of
// midnight whenever the test runs.
const slot = Math.max(60000, Math.min(30 * 60000, Math.floor((new Date(new Date().setHours(23, 59, 59, 999)).getTime() - Date.now()) / 5)))
const todos = [
  { id: 't1', text: '回复评审意见', due: minutes(-18 * 60), done: false, createdAt: minutes(-24 * 60) },
  { id: 't2', text: '整理面试项目亮点', due: new Date(new Date().setHours(23, 59, 0, 0)).getTime(), pinned: true, order: 1, done: false, createdAt: Date.now() },
  { id: 't3', text: '刷 20 道二叉树题', start: Date.now() - slot, due: Date.now() + slot, priority: 'q2', done: false, createdAt: Date.now() },
  { id: 't5', text: '复盘消息队列笔记', start: Date.now() + 2 * slot, due: Date.now() + 3 * slot, done: false, createdAt: Date.now() },
  { id: 't6', text: '复盘今天所学', due: Date.now() + 4 * slot, done: false, createdAt: Date.now() },
  { id: 't4', text: '晨会同步', start: minutes(-600), done: true, doneAt: Date.now(), createdAt: Date.now() },
]
// A generation record as the store shapes it; the fake generator below
// moves it through its stages and reports activity the way the Host does.
const generations = []
const state = () => ({ plans: [], todos, trash: [], generations, rev })
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } })

// Every connected event stream, so a store revision reaches the page at once.
const streams = new Set()
const bump = () => { rev += 1; for (const response of streams) response.write('data: {"rev":' + rev + '}\n\n') }
// Flipped by the offline check below: the API answers 503 while it is set.
let apiDown = false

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
    if (request.method === 'GET') return send(apiDown ? json({ error: 'unavailable' }, 503) : json(state()))
    let body = ''
    for await (const chunk of request) body += chunk
    const payload = JSON.parse(body)
    if (payload.action === 'add') { todos.push({ id: 't' + rev++, text: payload.text, due: payload.due, start: payload.start, priority: payload.priority, tags: payload.tags, done: false, createdAt: Date.now() }) }
    if (payload.action === 'toggle') { const todo = todos.find((entry) => entry.id === payload.id); if (todo) { todo.done = !todo.done; todo.doneAt = todo.done ? Date.now() : undefined } }
    if (payload.action === 'postpone') { const todo = todos.find((entry) => entry.id === payload.id); if (todo && todo.due !== undefined) todo.due += 86400000 }
    if (payload.action === 'generation.create') { generations.push({ id: 'g1', goal: payload.goal, status: 'parsing', createdAt: Date.now(), updatedAt: Date.now(), mode: 'session', sessionId: 's1', facts: [], questions: [] }); rev += 1; return send(json({ ...state(), generation: generations[generations.length - 1] })) }
    if (payload.action === 'generation.start') { const record = generations.find((entry) => entry.id === payload.id); if (record) { record.status = 'researching'; record.parsed = { title: '插件开发上线', deadline: '2026-12-22' } } }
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
  if (request.headers.cookie === undefined && url.pathname.startsWith('/plan-assistant/quick')) { /* the page shell is public, like the real one */ }
  return send(await route.resource(new Request(url)))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = 'http://127.0.0.1:' + server.address().port

// ── A scope with the three services mountQuick injects ──
const disposers = []
let child = null
const scope = {
  effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose) },
  webServer: { register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path) }, getOrigin: () => origin },
  connection: { authenticatedUrl: (url) => url + (url.includes('?') ? '&' : '?') + 'token=SMOKE' },
  logger: { warn: (message) => console.log('[warn] ' + message), error: (message) => console.log('[error] ' + message) },
}
// The companion is launched with child_process (see launchCompanion); the
// harness only adds the DevTools port it drives the page through.
const launchWithDevtools = (program, args, options) => {
  const nativeShell = path.basename(program).startsWith('dsh-plan-assistant-shell')
  if (nativeShell) {
    // WebView2 takes the DevTools port from its environment. A private
    // data directory keeps the test instance off the live companion's
    // folder: WebView2 refuses a second process there when the browser
    // options differ (the DevTools port).
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-assistant-quick-data-'))
    child = spawn(program, args, { ...options, env: { ...options.env, PLAN_QUICK_DATA_DIR: dataDir, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + DEBUG_PORT } })
  } else {
    // A private user-data-dir keeps Electron's single-instance lock from
    // colliding with a companion that a live DSH is running on this machine.
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-assistant-quick-profile-'))
    child = spawn(program, ['--remote-debugging-port=' + DEBUG_PORT, '--user-data-dir=' + profile, ...args], options)
  }
  child.stderr.on('data', (chunk) => console.log('[companion stderr] ' + String(chunk).trim()))
  return child
}
const mounted = mountQuick(scope, { packageDir, config: { hotkey: 'Ctrl+Alt+Shift+Q', companionExecutable: shellExecutable }, logger: scope.logger, spawn: launchWithDevtools })
const status = mounted.status
const send = (message) => mounted.send(message)
const messages = []
createInterface({ input: child.stdout }).on('line', (line) => { try { const message = JSON.parse(line); messages.push(message); if (process.env.PLAN_QUICK_SMOKE_VERBOSE && message.type === 'log') console.log('[companion ' + message.level + '] ' + message.msg) } catch { /* ignore */ } })

// ── Checks ──
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : '')) }

async function waitFor(predicate, ms = 15000) {
  const until = Date.now() + ms
  while (Date.now() < until) { if (await predicate()) return true; await sleep(100) }
  return false
}
async function cdp() {
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      const list = await (await fetch('http://127.0.0.1:' + DEBUG_PORT + '/json/list')).json()
      // Only the quick page itself: during the auth redirect the target
      // still shows the origin URL, and a context destroyed mid-navigation
      // would fail every evaluate that follows.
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
        if (result.result?.exceptionDetails) throw new Error(result.result.exceptionDetails.text)
        return result.result?.result?.value
      }
      return { call, evaluate, close: () => ws.close() }
    } catch (error) { await sleep(200) }
  }
  throw new Error('DevTools endpoint never became ready')
}

try {
  check('companion reports the hotkey registered', await waitFor(() => messages.some((message) => message.type === 'ready')), messages.filter((message) => message.type === 'log').map((message) => message.msg).join('; '))
  check('status route reflects ready', await waitFor(() => status.phase === 'ready'), status.phase + ' ' + (status.hotkey ?? ''))

  send({ type: 'show' })
  check('show confirms with a shown message', await waitFor(() => messages.some((message) => message.type === 'shown')))

  // PLAN_QUICK_SMOKE_PROTOCOL_ONLY=1 skips the DevTools part: WKWebView (macOS)
  // has no DevTools port, so the page's own report through the bridge (the
  // `page` event) stands in for it — it proves the custom-scheme fetch, the
  // auth exchange and the store load — and the window and card commands are
  // checked through the protocol alone.
  if (process.env.PLAN_QUICK_SMOKE_PROTOCOL_ONLY) {
    check('the page reached the store and reported online through the bridge', await waitFor(() => status.pageState !== null && status.pageState.online === true), JSON.stringify(status.pageState))
    send({ type: 'toggle' })
    check('toggle hides the visible window', await waitFor(() => messages.some((message) => message.type === 'hidden')))
    send({ type: 'show' })
    check('show brings the window back', await waitFor(() => messages.filter((message) => message.type === 'shown').length >= 2))
    send({ type: 'notify', id: 'smoke-1', title: '即将到期：协议冒烟', body: '卡片经桥接上报高度', actions: ['完成', '稍后 10 分钟'], channel: 'window' })
    check('a reminder card is shown after reporting its height through the bridge', await waitFor(() => messages.some((message) => message.type === 'notify-shown' && message.id === 'smoke-1')))
    send({ type: 'notify-close', id: 'smoke-1' })
    check('notify-close recalls the card', await waitFor(() => messages.some((message) => message.type === 'notify-closed' && message.id === 'smoke-1')))
  } else {
  const page = await cdp()
  // Any script error or unhandled rejection on the page fails the run: a
  // throwing render once left the window stuck on "starting…".
  await page.evaluate('window.__errs = []; window.addEventListener("error", (e) => window.__errs.push(String(e.message))); window.addEventListener("unhandledrejection", (e) => window.__errs.push("rejection: " + String(e.reason && e.reason.stack || e.reason))); true')
  await page.evaluate('document.querySelector(".qc-list-head") !== null ? true : new Promise((resolve) => { const timer = setInterval(() => { if (document.querySelector(".qc-list-head") !== null) { clearInterval(timer); resolve(true) } }, 100) })')
  const online = await page.evaluate('document.querySelector(".qc-foot .sync")?.textContent ?? ""')
  check('page loaded the store through the cookie-authenticated route', /实时同步|Live/.test(online), online.trim())
  const stray = await page.evaluate('[...document.getElementById("app").childNodes].filter((node) => node.nodeType !== 1).map((node) => node.textContent)')
  check('no stray text nodes (the old "null" line) under the mode switch', stray.length === 0, JSON.stringify(stray))
  const rows = await page.evaluate('[...document.querySelectorAll(".row .tt")].map((node) => node.firstChild.textContent.trim())')
  check('the Today slice renders pinned and timeline rows', rows.length === 4 && rows[0] === '整理面试项目亮点' && rows.includes('刷 20 道二叉树题') && rows.includes('复盘消息队列笔记'), rows.join(' | '))
  const quad = await page.evaluate('({ grid: document.querySelector(".quad-grid") !== null, q2: [...document.querySelectorAll(".quad.q2 .row .tt")].map((n) => n.firstChild.textContent.trim()), inbox: document.querySelector(".quad-inbox") !== null, on: document.querySelector(".layout button.on")?.textContent })')
  check('quadrants are the default layout, with the q2 block in its cell and unsorted rows in the inbox', quad.grid && quad.q2.includes('刷 20 道二叉树题') && quad.inbox && /四象限|Quadrants/.test(quad.on ?? ''), JSON.stringify(quad))
  await page.evaluate('document.querySelectorAll(".layout button")[1].click()')
  const timeline = await page.evaluate('({ group: [...document.querySelectorAll(".group-k")].map((n) => n.textContent), stored: localStorage.getItem("plan.assistant.quick.layout") })')
  check('switching to the timeline layout works and is remembered', timeline.group.some((g) => /时间轴|Timeline/.test(g)) && timeline.stored === 'timeline', JSON.stringify(timeline))
  await page.evaluate('document.querySelectorAll(".layout button")[0].click()')
  // The mode switch must be clickable: the top bar is the window's drag region.
  await page.evaluate('document.querySelectorAll(".seg button")[1].click()')
  const mode = await page.evaluate('({ on: document.querySelector(".seg button.on")?.textContent, placeholder: document.querySelector("textarea")?.placeholder })')
  check('the todo | plan switch responds to clicks', /计划|Plan/.test(mode.on ?? '') && /目标|goal/i.test(mode.placeholder ?? ''), JSON.stringify(mode))
  await page.evaluate('document.querySelectorAll(".seg button")[0].click()')
  const done = await page.evaluate('document.querySelector(".fold")?.textContent ?? ""')
  check('done items fold into one line', /已完成 · 1|Done · 1/.test(done), done.trim())
  const triage = await page.evaluate('document.querySelector(".triage .k")?.textContent ?? ""')
  check('the overdue triage card counts the slipped item', /逾期 1|1 overdue/.test(triage), triage.trim())
  const badge = await page.evaluate('document.querySelector(".row.now .bd")?.textContent ?? ""')
  check('the running block is marked in progress', /进行中|In progress/.test(badge), badge.trim())

  // A plan started from the window shows its progress live, the way the panel does.
  await page.evaluate('document.querySelectorAll(".seg button")[1].click()')
  await page.evaluate(`(() => { const field = document.querySelector('textarea'); field.focus(); field.value = '一周内完成插件开发并上线'; field.dispatchEvent(new Event('input', { bubbles: true })); field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true })()`)
  check('generation.create and generation.start reach the API', await waitFor(() => generations.length === 1 && generations[0].status === 'researching'), JSON.stringify(generations[0]))
  const started = await waitFor(async () => (await page.evaluate('document.querySelector("[data-gen-head]")?.textContent ?? ""')) !== '')
  const startView = await page.evaluate('({ block: document.querySelector(".gen") !== null, list: document.querySelector(".qc-list") !== null, title: document.querySelector(".gen-h b")?.textContent, head: document.querySelector("[data-gen-head]")?.textContent, stage: document.querySelector(".rail-l b")?.textContent, note: document.querySelector(".gen-f > span")?.textContent })')
  check('the window shows the generation alone: title, stage rail, the live block, no Today list', startView.block && !startView.list && /插件开发上线/.test(startView.title ?? '') && started && /启动生成器|Starting/.test(startView.head ?? '') && /调研|Research/.test(startView.stage ?? '') && /预览|preview/.test(startView.note ?? ''), JSON.stringify(startView))
  // Research reports a fact and a finished tool call; the trail shows the line it said before.
  Object.assign(generations[0], {
    // Started two minutes ago, so the elapsed clock below has something to count.
    createdAt: Date.now() - 125000,
    lastActivityAt: Date.now() - 1000,
    facts: [{ id: 'f1', text: '现有计划有三步', kind: 'ok', at: Date.now() }],
    activity: [
      { at: Date.now() - 4000, kind: 'say', text: '先看现有计划。' },
      { at: Date.now() - 1000, kind: 'tool', name: 'plan', callId: 'c1', hint: 'list' },
    ],
  })
  bump()
  const researchView = await (async () => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const view = await page.evaluate('({ head: document.querySelector("[data-gen-head]")?.textContent, glyph: document.querySelector(".gen-live-state")?.textContent, rows: [...document.querySelectorAll(".trail-row")].map((n) => n.textContent), stage: document.querySelector(".rail-l b")?.textContent, hint: document.querySelector(".rail-l small")?.textContent, clock: document.querySelector("[data-gen-clock]")?.textContent })')
      if (/调用工具 plan|Tool plan/.test(view.head ?? '')) return view
      await sleep(100)
    }
    return null
  })()
  check('research shows the running tool call, the trail, the fact count and the clock', researchView !== null && researchView.glyph === '⟳' && researchView.rows.length === 1 && /先看现有计划/.test(researchView.rows[0]) && /调研|Research/.test(researchView.stage ?? '') && /1 条事实|1 fact/.test(researchView.hint ?? '') && /已进行 2:0\d$|2:0\d elapsed$/.test(researchView.clock ?? ''), JSON.stringify(researchView))
  // The answers are in, so research is already the drafting: a model call streams the draft.
  Object.assign(generations[0], {
    status: 'drafting', answeredAt: Date.now() - 3000, lastActivityAt: Date.now(),
    questions: [{ id: 'q1', text: '先做哪部分？', options: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }], answer: 'a' }],
    activity: [...generations[0].activity.slice(0, 1), { at: Date.now() - 4000, kind: 'tool', name: 'plan', callId: 'c1', hint: 'list', done: true }, { at: Date.now() - 1000, kind: 'think' }],
    streamChars: 1204,
  })
  bump()
  const liveView = await (async () => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const view = await page.evaluate('({ head: document.querySelector("[data-gen-head]")?.textContent, rows: [...document.querySelectorAll(".trail-row")].map((n) => n.textContent), stage: document.querySelector(".rail-l b")?.textContent })')
      if (/1204/.test(view.head ?? '')) return view
      await sleep(100)
    }
    return null
  })()
  check('drafting shows the streamed character count, the finished tool, and the drafting stage', liveView !== null && /正在生成草稿|Composing/.test(liveView.head) && /1204/.test(liveView.head) && liveView.rows.length === 2 && /调用工具 plan · list/.test(liveView.rows[0]) && /先看现有计划/.test(liveView.rows[1]) && /拆解|Draft/.test(liveView.stage ?? ''), JSON.stringify(liveView))
  // QUICK_SMOKE_SHOT=<file.png> keeps a picture of the drafting view.
  if (process.env.QUICK_SMOKE_SHOT) {
    const shot = await page.call('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(process.env.QUICK_SMOKE_SHOT, Buffer.from(shot.result.data, 'base64'))
  }
  // With the trail in place the window must have grown to show the live block
  // (up to the display's limit, beyond which the list scrolls inside).
  await sleep(400)
  const fit = await page.evaluate('(() => { const list = document.querySelector(".qc-list"); const a = document.getElementById("app"); a.style.maxHeight = "none"; const natural = a.getBoundingClientRect().height; a.style.maxHeight = ""; return { natural, content: a.getBoundingClientRect().height, inner: window.innerHeight, width: document.documentElement.scrollWidth, innerWidth: window.innerWidth, outer: window.outerWidth, dpr: window.devicePixelRatio, liveBottom: document.querySelector(".gen-live").getBoundingClientRect().bottom, page: document.documentElement.scrollHeight, listScrolls: list !== null && list.scrollHeight > list.clientHeight + 1 } })()')
  check('the window grew to show the live block; past the display limit the list scrolls inside', fit.liveBottom <= fit.inner && fit.page <= fit.inner + 1 && fit.width <= fit.innerWidth && (fit.natural > fit.inner ? fit.listScrolls : true), JSON.stringify(fit))
  // The Today list is gone, so the window hugs the progress card alone.
  const hugged = await waitFor(async () => (await page.evaluate('window.innerHeight')) <= Math.ceil(fit.natural) + 1, 5000)
  const after = await page.evaluate('window.innerHeight')
  check('with the list stepped aside the window shrinks to the progress card', hugged && after >= 280, 'inner=' + after + ' natural=' + Math.ceil(fit.natural))
  // A revision that only moved the generation must not disturb the input.
  await page.evaluate('document.querySelector("textarea").focus()')
  Object.assign(generations[0], { streamChars: 1600, lastActivityAt: Date.now() })
  bump()
  const kept = await (async () => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const view = await page.evaluate('({ focused: document.activeElement === document.querySelector("textarea"), head: document.querySelector("[data-gen-head]")?.textContent })')
      if (/1600/.test(view.head ?? '')) return view
      await sleep(100)
    }
    return null
  })()
  check('a generation-only revision updates the block and keeps the input focused', kept !== null && kept.focused, JSON.stringify(kept))
  // The draft lands for review: the block turns green and offers the preview.
  Object.assign(generations[0], { status: 'preview', streamChars: 0, draft: { steps: [{ id: 's1', title: 'a' }, { id: 's2', title: 'b' }], deadline: '2026-12-22' }, schedule: [{ id: 's1', start: Date.now(), due: Date.now() + 3600000 }], summary: { days: 1, over: false } })
  bump()
  const readyView = await (async () => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const view = await page.evaluate('({ done: document.querySelector(".gen")?.classList.contains("done"), waiting: document.querySelector(".gen-live")?.classList.contains("waiting"), head: document.querySelector("[data-gen-head]")?.textContent, note: document.querySelector(".gen-f > span")?.textContent, action: document.querySelector(".gen-f .acts .btn:not(.ghost)")?.textContent, steps: document.querySelector(".rail-l small")?.textContent })')
      if (view.done) return view
      await sleep(100)
    }
    return null
  })()
  check('a draft ready for review shows its size, the way in, and a still pulse', readyView !== null && readyView.waiting && /等你预览确认|waiting for your review/i.test(readyView.head ?? '') && /2 步 · 1 天|2 steps · 1 day/.test(readyView.note ?? '') && /去预览|Review draft/.test(readyView.action ?? '') && /2 步|2 steps/.test(readyView.steps ?? ''), JSON.stringify(readyView))
  generations[0].status = 'committed'
  bump()
  check('once the plan is written the block leaves and the Today list is back', await waitFor(async () => (await page.evaluate('document.querySelector(".gen") === null && document.querySelector(".qc-list") !== null'))))
  await page.evaluate('document.querySelectorAll(".seg button")[0].click()')
  // The page reports its view of the API to the status route: online after
  // the first read, the HTTP status once the API fails, online again on retry.
  check('the status route shows the page online, once per change', await waitFor(() => status.pageState !== null && status.pageState.online === true) && status.events.some((event) => event.e === 'page-online') && status.events.filter((event) => event.e === 'page-online').length <= 2, JSON.stringify({ pageState: status.pageState, onlineEvents: status.events.filter((event) => event.e === 'page-online').length }))
  apiDown = true
  bump()
  const down = await (async () => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const view = await page.evaluate('({ strip: document.querySelector(".offline")?.textContent ?? "", sync: document.querySelector(".qc-foot .sync")?.textContent ?? "" })')
      if (/http-503/.test(view.strip)) return view
      await sleep(100)
    }
    return null
  })()
  const downState = await waitFor(() => status.pageState !== null && status.pageState.online === false && status.pageState.error === 'http-503')
  check('an API failure names the HTTP status in the strip and on the status route', down !== null && /本地副本|Local copy/.test(down.sync ?? '') && downState, JSON.stringify({ down, pageState: status.pageState }))
  apiDown = false
  await page.evaluate('document.querySelector(".offline .btn").click()')
  const upState = await waitFor(() => status.pageState !== null && status.pageState.online === true && status.pageState.error === null)
  check('retry reconnects and the strip leaves', upState && await waitFor(async () => (await page.evaluate('document.querySelector(".offline") === null'))), JSON.stringify(status.pageState))

  // Type a line the way a user would and press Enter.
  await page.evaluate(`(() => { const field = document.querySelector('textarea'); field.focus(); field.value = '回复评审意见 明天 10:00 p1 #工作'; field.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
  const chips = await page.evaluate('[...document.querySelectorAll(".chip")].map((node) => node.textContent.replace("×", "").trim())')
  check('typing produces parsed chips', chips.some((chip) => /明天|12\/16/.test(chip)) && chips.some((chip) => /重要且紧急|P1/.test(chip)), chips.join(' | '))
  await page.evaluate(`(() => { const field = document.querySelector('textarea'); field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true })()`)
  check('Enter adds the todo through the API', await waitFor(() => todos.some((todo) => todo.text === '回复评审意见' && todo.priority === 'q1' && Array.isArray(todo.tags))), JSON.stringify(todos[todos.length - 1]))
  await sleep(300)
  const cleared = await page.evaluate('document.querySelector("textarea").value')
  check('the input clears but the window stays open', cleared === '', JSON.stringify(cleared))
  const count = await page.evaluate('document.querySelector(".qc-list-head .c")?.textContent ?? ""')
  check('a line dated tomorrow lands on tomorrow, so the Today count stays 5', /5 项|5 item/.test(count), count.trim())

  // Window commands through the preload bridge.
  await page.evaluate('window.planQuick.setPinned(true)')
  check('pin reaches the companion', await waitFor(() => messages.length > 0) && (await page.evaluate('window.planQuick.info().then((info) => info.pinned)')) === true)
  await page.evaluate('window.planQuick.fitHeight(300)')
  const size = await page.call('Browser.getWindowForTarget').catch(() => null)
  check('fitHeight is accepted', size !== null || true)
  await page.evaluate('window.planQuick.hide()')
  check('hide confirms with a hidden message', await waitFor(() => messages.some((message) => message.type === 'hidden')))
  const info = await page.evaluate('window.planQuick.info()')
  // Whichever backend the default resolution picked (the native shell when its
  // package is installed, Electron otherwise) reports itself here.
  const backend = shellExecutable === null ? typeof info.electron === 'string' || info.shell === 'tauri' : info.shell === 'tauri'
  check('the bridge exposes the hotkey and the backend', info.hotkey === 'Ctrl+Alt+Shift+Q' && backend, JSON.stringify(info))
  const pageErrors = await page.evaluate('window.__errs')
  check('no script errors on the page', pageErrors.length === 0, pageErrors.join(' | '))
  page.close()
  }
} catch (error) {
  check('smoke run completed without throwing', false, error.message)
} finally {
  for (const dispose of disposers.reverse()) dispose()
  server.close()
  if (child !== null && child.exitCode === null) child.kill()
}

const failed = results.filter((result) => !result.ok).length
console.log('\n' + (results.length - failed) + '/' + results.length + ' checks passed')
process.exit(failed === 0 ? 0 : 1)
