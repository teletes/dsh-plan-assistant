/**
 * Quick-capture page — the standalone view the companion window loads from
 * the Host at /plan-assistant/quick. One input on top, the Today slice
 * below, the same data the sidebar panel and the agent see.
 *
 * The page is plain ES modules: the Host serves shared.js (the panel's own
 * parser and Today slice, verbatim) beside this file; React is not loaded. All
 * data goes over the shared /api channel with the cookie the window's auth
 * navigation minted — fetch for reads/writes, EventSource for the store's
 * revision stream. Window commands (hide, pin, open the main window, fit the
 * height, theme) go through `window.planQuick`, the companion's preload
 * bridge; without it (a plain browser tab during development) the page just
 * skips those and still records todos.
 */
import {
  parseSmartInput, parseSmartPlanInput, resolveTimes, fieldChipsOf, todayModel, rowFlags, clockChip,
  startOfDay, dateKeyOf,
} from './shared.js'

// The page lives at <base>/plan-assistant/quick; the shared /api channel sits
// beside it at <base>/api — resolved relative to the document so a mounted
// Host works as well as one at the origin root.
const API = new URL('../api/plan-assistant/items', document.baseURI).href
const EVENTS = new URL('../api/plan-assistant/events', document.baseURI).href
/** The companion bridge; null in a plain browser tab. */
const bridge = typeof window.planQuick === 'object' && window.planQuick !== null ? window.planQuick : null
/** Longest todo title the panel keeps; the rest of a line becomes the notes. */
const MAX_TITLE = 20
/** Generation statuses with a running wizard. */
const GEN_ACTIVE = ['parsing', 'researching', 'asking', 'drafting', 'preview']
/** Six-segment progress rail; a record's status maps to the segment it is on. */
const GEN_STAGE_OF = { parsing: 0, researching: 1, asking: 2, drafting: 3, preview: 4, committed: 5, failed: -1, cancelled: -1 }
/** Trail rows shown under the live head. */
const GEN_TRAIL_ROWS = 3
/** Seconds without generator activity before the live block says so (the panel's threshold). */
const GEN_SLOW_AFTER = 60

const STRINGS = {
  zh: {
    loading: '加载中…', todo: '待办', plan: '计划',
    'placeholder.todo': '记一件事… 明天21:00 复盘 p1 #工作',
    'placeholder.plan': '一句话描述目标，例如：一周内完成插件开发并上线插件市场',
    add: '添加', generate: '生成计划', generating: '正在发起…',
    'tab.today': '今天', 'day.tomorrow': '明天', 'day.yesterday': '昨天', 'field.date': '日期',
    'count.items': '{count} 项', 'count.overdue': '{count} 逾期', 'overdue.n': '逾期 {count}', 'postpone': '→ 明天',
    'overdue.more': '还有 {count} 项', 'pin': '置顶显示', 'unpin': '取消置顶', 'open.panel': '在计划面板中打开', 'close': '收起',
    'status.now': '进行中', 'status.next': '下一项', 'group.pinned': '置顶 · {count}', 'group.timeline': '时间轴',
    'group.done': '已完成 · {count}', 'empty.title': '今天还没有安排', 'empty.body': '在上面写一件，回车就会出现在这里。',
    offline: '未连接到 DSH 宿主', retry: '重试', 'sync.on': '实时同步', 'sync.poll': '轮询同步', 'sync.off': '本地副本',
    'key.add': '添加', 'key.esc': '收起', 'key.open': '呼出', 'notes.chip': '内容',
    'gen.title': '正在生成「{title}」', 'gen.ready': '草稿已就绪，回面板预览后写入', 'gen.manual': '当前宿主不能从弹窗发起对话，回面板复制提示词继续',
    'gen.elapsed': '已进行 {time}', 'gen.cancel': '取消', 'gen.review': '查看进度', 'gen.answer': '去回答', 'gen.open': '去预览',
    'gen.hint': '草稿会先给你预览，确认后才写入', 'gen.asking': '{count} 个问题等你回答', 'gen.asking.round': '第 {round} 轮决策：{count} 个问题等你回答', 'gen.preview.title': '{steps} 步 · {days} 天', 'gen.preview.over': '会超过截止日',
    'gen.waiting.asking': '等你回答 {count} 个问题', 'gen.waiting.preview': '草稿已就绪，等你预览确认',
    'gen.stages': ['理解', '调研', '决策', '拆解', '预览', '写入'],
    'gen.rail.deadline': '截止 {date}', 'gen.rail.budget': '每天 {hours} 小时', 'gen.rail.facts': '{count} 条事实', 'gen.rail.questions': '{count} 个问题', 'gen.rail.steps': '{count} 步', 'gen.rail.round': '第 {round} 轮',
    'gen.activity.starting': '正在启动生成器…', 'gen.activity.manual': '等待你发起的对话里的生成器汇报…', 'gen.activity.think': '思考中', 'gen.activity.trail': '最近动静',
    'gen.manual.launchFailed': '后台对话启动失败（{reason}），回面板复制提示词继续。',
    'gen.activity.tool': '调用工具 {name}', 'gen.activity.turnEnd': '生成器结束了这一轮但没有提问，请查看对话。', 'gen.activity.chars': '已输出约 {count} 字',
    'gen.activity.running': '进行中', 'gen.activity.done': '已完成', 'gen.activity.failed': '失败',
    'gen.drafting.generating': '正在生成草稿', 'gen.drafting.starting': '等待生成器开始起草…',
    'gen.slow': '已有 {time} 没有新动静，可以继续等待，或回面板跳过。',
    'error.action': '刚才的操作没有成功，请重试。', 'add.error.text': '先写点什么再回车。',
    'layout.timeline': '时间轴', 'layout.quadrant': '四象限', 'layout.label': '布局',
    'quad.inbox': '未分类', 'quad.urgent': '紧急', 'quad.not.urgent': '不紧急', 'quad.important': '重要', 'quad.not.important': '不重要',
    'quad.hint.q1': '先做', 'quad.hint.q2': '安排时间', 'quad.hint.q3': '减少干扰', 'quad.hint.q4': '考虑放弃', 'quad.empty': '拖不到这里，先点行首圆点完成它',
    'priority.q1': '重要且紧急', 'priority.q2': '重要不紧急', 'priority.q3': '紧急不重要', 'priority.q4': '不重要不紧急',
    'repeat.daily': '每天', 'repeat.weekly': '每周 {days}', 'repeat.weekdays': '一,二,三,四,五,六,日', 'repeat.interval': '每 {days} 天',
    'repeat.monthly': '每月 {day} 号', 'repeat.until': '，直到 {date}', 'repeat.badge': '循环任务', 'repeat.hint': '循环任务',
  },
  en: {
    loading: 'Loading…', todo: 'Todo', plan: 'Plan',
    'placeholder.todo': 'Jot one down… "tomorrow 9pm review p1 #work"',
    'placeholder.plan': 'Describe a goal in one line — a whole plan gets drafted for you',
    add: 'Add', generate: 'Generate plan', generating: 'Starting…',
    'tab.today': 'Today', 'day.tomorrow': 'Tomorrow', 'day.yesterday': 'Yesterday', 'field.date': 'Date',
    'count.items': '{count} item(s)', 'count.overdue': '{count} overdue', 'overdue.n': '{count} overdue', 'postpone': '→ Tomorrow',
    'overdue.more': '{count} more', 'pin': 'Keep above other windows', 'unpin': 'Stop keeping above', 'open.panel': 'Open in the Plan panel', 'close': 'Close',
    'status.now': 'In progress', 'status.next': 'Next', 'group.pinned': 'Pinned · {count}', 'group.timeline': 'Timeline',
    'group.done': 'Done · {count}', 'empty.title': 'Nothing scheduled today', 'empty.body': 'Write one above and press Enter.',
    offline: 'Not connected to the DSH host', retry: 'Retry', 'sync.on': 'Live', 'sync.poll': 'Polling', 'sync.off': 'Local copy',
    'key.add': 'Add', 'key.esc': 'Close', 'key.open': 'Open', 'notes.chip': 'Notes',
    'gen.title': 'Generating "{title}"', 'gen.ready': 'Draft ready — review it in the panel before writing',
    'gen.manual': 'This host cannot start the generator from the window; continue from the panel',
    'gen.elapsed': '{time} elapsed', 'gen.cancel': 'Cancel', 'gen.review': 'Review', 'gen.answer': 'Answer', 'gen.open': 'Review draft',
    'gen.hint': 'The draft is previewed first; nothing is written before you confirm', 'gen.asking': '{count} question(s) waiting for your answer',
    'gen.asking.round': 'Decision round {round}: {count} question(s) waiting for your answer',
    'gen.preview.title': '{steps} steps · {days} day(s)', 'gen.preview.over': 'Overruns the deadline',
    'gen.waiting.asking': 'Waiting for your answer to {count} question(s)', 'gen.waiting.preview': 'Draft ready — waiting for your review',
    'gen.stages': ['Understand', 'Research', 'Decide', 'Draft', 'Preview', 'Write'],
    'gen.rail.deadline': 'Deadline {date}', 'gen.rail.budget': '{hours}h a day', 'gen.rail.facts': '{count} fact(s)', 'gen.rail.questions': '{count} question(s)', 'gen.rail.steps': '{count} steps', 'gen.rail.round': 'round {round}',
    'gen.activity.starting': 'Starting the generator…', 'gen.activity.manual': 'Waiting for the generator in your conversation to report…', 'gen.activity.think': 'Thinking',
    'gen.activity.trail': 'Recent activity', 'gen.manual.launchFailed': 'The background conversation could not be started ({reason}); continue from the panel.',
    'gen.activity.tool': 'Tool {name}', 'gen.activity.turnEnd': 'The generator ended its turn without asking; check the conversation.', 'gen.activity.chars': 'about {count} characters',
    'gen.activity.running': 'Running', 'gen.activity.done': 'Done', 'gen.activity.failed': 'Failed',
    'gen.drafting.generating': 'Composing the draft', 'gen.drafting.starting': 'Waiting for the generator to start the draft…',
    'gen.slow': 'No activity for {time}. You can keep waiting, or skip from the panel.',
    'error.action': 'That did not succeed. Try again.', 'add.error.text': 'Write something first.',
    'layout.timeline': 'Timeline', 'layout.quadrant': 'Quadrants', 'layout.label': 'Layout',
    'quad.inbox': 'Unsorted', 'quad.urgent': 'Urgent', 'quad.not.urgent': 'Not urgent', 'quad.important': 'Important', 'quad.not.important': 'Not important',
    'quad.hint.q1': 'Do first', 'quad.hint.q2': 'Schedule', 'quad.hint.q3': 'Minimize', 'quad.hint.q4': 'Consider dropping', 'quad.empty': 'Nothing here yet',
    'priority.q1': 'Important & urgent', 'priority.q2': 'Important, not urgent', 'priority.q3': 'Urgent, not important', 'priority.q4': 'Neither',
    'repeat.daily': 'Every day', 'repeat.weekly': 'Weekly on {days}', 'repeat.weekdays': 'Mon,Tue,Wed,Thu,Fri,Sat,Sun', 'repeat.interval': 'Every {days} days',
    'repeat.monthly': 'Monthly on the {day}th', 'repeat.until': ' until {date}', 'repeat.badge': 'Recurring', 'repeat.hint': 'Recurring',
  },
}

const locale = (typeof navigator.language === 'string' && navigator.language.toLowerCase().startsWith('zh')) ? 'zh' : 'en'
const S = STRINGS[locale]
/** Translate one key with optional {placeholders}; a list string (the stage names) comes back as is. */
function t(key, params) {
  const template = S[key]
  const text = typeof template === 'string' || Array.isArray(template) ? template : key
  if (params === undefined) return text
  return text.replace(/\{(\w+)\}/g, (_match, name) => (params[name] !== undefined ? String(params[name]) : ''))
}

// ── State ──

const state = {
  mode: 'todo',
  raw: '',
  parsed: null,
  plans: [],
  todos: [],
  generations: [],
  rev: null,
  online: false,
  // The API's answer when the last read failed ('http-401'), shown in the
  // offline strip and reported to the Host's status route.
  httpStatus: null,
  // Whether the revision stream is open; without it the page still reads
  // and writes, but refreshes on a slow poll instead of instantly.
  streamOk: false,
  poll: null,
  loading: true,
  busy: false,
  error: null,
  showDone: false,
  kbdId: null,
  pinned: false,
  hotkey: 'Alt+Space',
  stream: null,
  tick: null,
  // The Today layout: quadrants by default (the panel's own choice is
  // remembered per browser), switchable to the timeline.
  layout: readLayout(),
}

const LAYOUT_KEY = 'plan.assistant.quick.layout'

/** The remembered layout, quadrants when nothing was stored. */
function readLayout() {
  try {
    const stored = window.localStorage.getItem(LAYOUT_KEY)
    if (stored === 'timeline' || stored === 'quad') return stored
  } catch (_error) { /* storage unavailable: the default */ }
  return 'quad'
}

function setLayout(layout) {
  state.layout = layout === 'timeline' ? 'timeline' : 'quad'
  try { window.localStorage.setItem(LAYOUT_KEY, state.layout) } catch (_error) { /* keep it for this session */ }
  render()
}

const app = document.getElementById('app')

// ── DOM helpers ──

const ICONS = {
  check: 'M5 12l5 5L20 7',
  x: 'M18 6L6 18M6 6l12 12',
  alert: 'M12 9v4m0 4h.01M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  sun: 'M12 12m-4 0a4 4 0 1 0 8 0a4 4 0 1 0 -8 0M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4l1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  pin: 'M15 4.5l4.5 4.5-2 2-1-1-4 4 1.5 3.5-1.5 1.5-4-4-4.5 4.5-1-1L7.5 14l-4-4L5 8.5 8.5 10l4-4-1-1z',
  arrow: 'M5 12h14m-6-6l6 6-6 6',
  refresh: 'M20 11a8.1 8.1 0 0 0-15.5-2M4 4v5h5M4 13a8.1 8.1 0 0 0 15.5 2M20 20v-5h-5',
  clock: 'M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0M12 7v5l3 3',
  calendar: 'M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM16 3v4M8 3v4M4 11h16',
  nav: 'M12 3l9 18-9-4-9 4z',
  chevron: 'M9 6l6 6-6 6',
}

function ensureSprite() {
  if (document.getElementById('qc-icons') !== null) return
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('id', 'qc-icons')
  svg.setAttribute('style', 'position:absolute;width:0;height:0;overflow:hidden')
  svg.setAttribute('aria-hidden', 'true')
  for (const [name, d] of Object.entries(ICONS)) {
    const symbol = document.createElementNS('http://www.w3.org/2000/svg', 'symbol')
    symbol.setAttribute('id', 'qc-' + name)
    symbol.setAttribute('viewBox', '0 0 24 24')
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', d)
    symbol.append(path)
    svg.append(symbol)
  }
  document.body.prepend(svg)
}

/** One icon from the sprite. */
function icon(name, cls) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('class', cls === undefined ? 'icon' : cls)
  svg.setAttribute('aria-hidden', 'true')
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use')
  use.setAttribute('href', '#qc-' + name)
  svg.append(use)
  return svg
}

/** Element builder: h('div', { class, onClick, title, … }, …children). */
function h(tag, props, ...children) {
  const el = document.createElement(tag)
  if (props !== undefined && props !== null) {
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue
      if (key === 'class') el.className = value
      else if (key === 'style') el.setAttribute('style', value)
      else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value)
      else if (key === 'value') el.value = value
      else if (typeof value === 'boolean') el.setAttribute(key, '')
      else if (key in el) el[key] = value
      else el.setAttribute(key, String(value))
    }
  }
  for (const child of children.flat(4)) {
    if (child === undefined || child === null || child === false || child === '') continue
    el.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return el
}

/** A kbd glyph per key of an accelerator: "Alt+Space" → [Alt][Space]. */
function keycaps(accelerator) {
  return String(accelerator).split('+').map((key) => h('kbd', null, key === 'CommandOrControl' ? 'Ctrl' : key))
}

// ── Data ──

async function apiGet() {
  const response = await fetch(API, { credentials: 'same-origin', headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error('http-' + response.status)
  return await response.json()
}

async function apiPost(payload) {
  const response = await fetch(API, {
    credentials: 'same-origin',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!response.ok) throw new Error('http-' + response.status)
  return await response.json()
}

function applyState(body) {
  state.plans = Array.isArray(body.plans) ? body.plans : []
  state.todos = Array.isArray(body.todos) ? body.todos : []
  state.generations = Array.isArray(body.generations) ? body.generations : []
  state.rev = typeof body.rev === 'number' ? body.rev : state.rev
}

/** The list half of the store, for telling a generation-only revision from a list change. */
function listSignature() {
  return JSON.stringify([state.todos, state.plans])
}

/**
 * Reload the whole store; a failure flips the page to its offline copy.
 * Resolves to 'list' when the todos or plans changed, 'gen' when only the
 * generation records moved (the generator reports every tool call and
 * streamed chunk), and 'off' when the host could not be reached.
 */
async function refresh() {
  try {
    const body = await apiGet()
    const before = listSignature()
    applyState(body)
    state.online = true
    state.httpStatus = null
    return before === listSignature() ? 'gen' : 'list'
  } catch (error) {
    state.online = false
    state.httpStatus = error instanceof Error ? error.message : String(error)
    return 'off'
  } finally {
    state.loading = false
    reportConnection()
  }
}

/** Tell the companion — and through it the Host's status route — whether the page reaches the API. */
function reportConnection() {
  if (bridge === null || typeof bridge.report !== 'function') return
  try { bridge.report({ online: state.online, error: state.httpStatus }) } catch (_error) { /* the report is best effort */ }
}

/** Without the revision stream, re-read on a slow poll so changes still arrive. */
function schedulePoll() {
  if (state.poll !== null) { clearInterval(state.poll); state.poll = null }
  if (!state.online || state.streamOk) return
  state.poll = setInterval(() => { refresh().then((change) => (change === 'list' ? render() : change === 'gen' ? renderGenerationOnly() : render())) }, 15000)
}

/** Subscribe to the store's revision stream; every change reloads once. */
function openStream() {
  if (state.stream !== null) state.stream.close()
  const source = new EventSource(EVENTS)
  source.onopen = () => {
    state.streamOk = true
    schedulePoll()
    render()
  }
  source.onmessage = (event) => {
    let data = null
    try { data = JSON.parse(event.data) } catch (_error) { return }
    if (data === null || data.rev === state.rev) return
    // While the generator runs revisions arrive every few seconds: one that
    // only moved the generation updates its block in place, so the input
    // keeps its focus and caret while the user keeps typing.
    refresh().then((change) => (change === 'gen' ? renderGenerationOnly() : render()))
  }
  // EventSource reconnects by itself; a dropped stream only means offline
  // if the API itself has stopped answering, which the re-read decides.
  source.onerror = () => {
    const was = state.streamOk
    state.streamOk = false
    schedulePoll()
    // A reconnect attempt while already down changes nothing; the poll
    // covers the API. A real drop re-reads once at once.
    if (!was) return
    render()
    refresh().then((change) => { if (change === 'off') render() })
  }
  state.stream = source
}

/** One mutation through the shared route, then a reload. */
async function mutate(payload) {
  try {
    applyState(await apiPost(payload))
    state.online = true
    state.error = null
  } catch (_error) {
    state.error = t('error.action')
    state.online = false
  }
  render()
}

// ── Parsing ──

function reparse() {
  const todayStart = startOfDay(Date.now())
  state.parsed = state.mode === 'plan' ? parseSmartPlanInput(state.raw, todayStart) : parseSmartInput(state.raw, state.plans, todayStart)
}

/** The chips under the input: parsed fields plus the notes. */
function chipsOf() {
  const parsed = state.parsed
  if (parsed === null) return []
  const todayStart = startOfDay(Date.now())
  const chips = state.mode === 'plan'
    ? (parsed.deadline !== null ? [{ key: 'deadline', label: null, value: new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', { month: 'numeric', day: 'numeric' }).format(new Date(parsed.deadline + 'T00:00')) }] : [])
    : fieldChipsOf(parsed, todayStart, t)
  if (state.mode === 'todo' && parsed.notes !== null) chips.push({ key: 'notes', label: null, value: t('notes.chip') })
  return chips
}

function removeChip(key) {
  const parsed = state.parsed
  if (parsed === null) return
  if (key === 'date') parsed.date = null
  else if (key === 'time') { parsed.start = null; parsed.end = null }
  else if (key === 'repeat') { parsed.repeat = null; parsed.until = null }
  else if (key === 'priority') parsed.priority = null
  else if (key === 'notes') parsed.notes = null
  else if (key === 'deadline') parsed.deadline = null
  else if (key.startsWith('tag:')) parsed.tags = (parsed.tags || []).filter((tag) => tag !== key.slice(4))
  render()
}

// ── Submit ──

/** Add one todo from the parsed line; the title splits at MAX_TITLE into notes. */
async function submitTodo() {
  reparse()
  const parsed = state.parsed
  const text = parsed.text.trim()
  if (text === '' && parsed.notes === null) {
    state.error = t('add.error.text')
    render()
    return
  }
  const todayStart = startOfDay(Date.now())
  const date = parsed.date !== null && parsed.date !== undefined ? parsed.date : dateKeyOf(todayStart)
  const times = resolveTimes(date, parsed.start ?? '', parsed.end ?? '')
  let title = text === '' ? parsed.notes.slice(0, MAX_TITLE) : text
  let notes = parsed.notes
  if (title.length > MAX_TITLE) {
    notes = title.slice(MAX_TITLE).trim() + (notes !== null && notes !== undefined ? '\n' + notes : '')
    title = title.slice(0, MAX_TITLE)
  }
  state.busy = true
  render()
  // The panel's form folds the until date into the stored repeat rule.
  const repeat = parsed.repeat ? { ...parsed.repeat, ...(parsed.until ? { until: parsed.until } : {}) } : null
  await mutate({
    action: 'add', text: title,
    ...(times.due !== null ? { due: times.due } : {}),
    ...(times.start !== null ? { start: times.start } : {}),
    ...(parsed.priority ? { priority: parsed.priority } : {}),
    ...(parsed.tags && parsed.tags.length > 0 ? { tags: parsed.tags } : {}),
    ...(repeat ? { repeat } : {}),
    ...(parsed.planId ? { planId: parsed.planId } : {}),
    ...(notes ? { notes } : {}),
  })
  state.busy = false
  if (state.error === null) { state.raw = ''; state.parsed = null }
  render()
  focusInput()
}

/** Start a plan generation in the background conversation; the panel confirms the write. */
async function submitPlan() {
  const raw = state.raw.trim()
  if (raw === '') { state.error = t('add.error.text'); render(); return }
  state.busy = true
  state.error = null
  render()
  try {
    const created = await apiPost({ action: 'generation.create', goal: raw })
    const record = created.generation
    await apiPost({ action: 'generation.start', id: record.id, language: locale })
    await refresh()
    state.raw = ''
    state.parsed = null
  } catch (_error) {
    state.error = t('error.action')
  }
  state.busy = false
  render()
  focusInput()
}

function submit() {
  if (state.busy) return
  if (state.mode === 'plan') submitPlan()
  else submitTodo()
}

// ── Window bridge ──

function hideWindow() {
  if (bridge !== null) bridge.hide()
}

function openPanel() {
  if (bridge !== null) bridge.openPanel()
  else window.close()
}

function togglePin() {
  state.pinned = !state.pinned
  if (bridge !== null) bridge.setPinned(state.pinned)
  render()
}

function applyTheme(dark) {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
}

/**
 * The content's natural height. #app is capped at the window height so that
 * a window held at the display's limit scrolls the list inside instead of
 * the page; the cap is lifted for one synchronous measurement, before the
 * browser paints, so the number never freezes at the window's own size.
 */
function contentHeight() {
  app.style.maxHeight = 'none'
  const height = app.getBoundingClientRect().height
  app.style.maxHeight = ''
  return height
}

/** Tell the companion how tall the content is so the window hugs it. */
function fitHeight() {
  if (bridge === null) return
  requestAnimationFrame(() => {
    const height = Math.ceil(contentHeight())
    if (height > 0) bridge.fitHeight(height)
  })
}

function focusInput() {
  const field = app.querySelector('textarea')
  if (field !== null) { field.focus(); field.setSelectionRange(field.value.length, field.value.length) }
}

// ── Rendering ──

function renderTop() {
  return h('div', { class: 'qc-top' },
    h('div', { class: 'seg', role: 'tablist', 'aria-label': 'mode' },
      h('button', { type: 'button', class: state.mode === 'todo' ? 'on' : '', onClick: () => setMode('todo') }, t('todo')),
      h('button', { type: 'button', class: state.mode === 'plan' ? 'on' : '', onClick: () => setMode('plan') }, t('plan')),
    ),
    h('div', { class: 'qc-acts' },
      bridge === null ? null : h('button', { type: 'button', class: 'ib' + (state.pinned ? ' on' : ''), title: state.pinned ? t('unpin') : t('pin'), 'aria-label': state.pinned ? t('unpin') : t('pin'), onClick: togglePin }, icon('pin')),
      h('button', { type: 'button', class: 'ib', title: t('open.panel'), 'aria-label': t('open.panel'), onClick: openPanel }, icon('arrow')),
      h('button', { type: 'button', class: 'ib', title: t('close'), 'aria-label': t('close'), onClick: hideWindow }, icon('x')),
    ),
  )
}

function setMode(mode) {
  if (state.mode === mode) return
  state.mode = mode
  reparse()
  render()
  focusInput()
}

function renderOffline() {
  if (state.online) return null
  return h('div', { class: 'offline', role: 'status' }, icon('alert'), t('offline'),
    state.httpStatus !== null ? h('span', { class: 'num why' }, state.httpStatus) : null,
    h('button', { type: 'button', class: 'btn ghost sm', onClick: async () => { state.loading = true; render(); await refresh(); render() } }, t('retry')))
}

function renderComposer() {
  const isPlan = state.mode === 'plan'
  const placeholder = isPlan ? t('placeholder.plan') : t('placeholder.todo')
  const chips = chipsOf()
  return h('div', { class: 'qc-composer' },
    h('div', { class: 'qc-input' },
      icon(isPlan ? 'nav' : 'check'),
      h('textarea', {
        rows: 1, placeholder, 'aria-label': placeholder, value: state.raw,
        onInput: (event) => { state.raw = event.target.value; state.error = null; autoGrow(event.target); reparse(); renderChipsOnly() },
        onKeyDown: (event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); submit() }
          else if (event.key === 'Escape') { event.preventDefault(); hideWindow() }
        },
      }),
    ),
    h('button', { type: 'button', class: 'btn', disabled: state.busy, onClick: submit },
      state.busy ? t('generating') : (isPlan ? t('generate') : t('add')), h('kbd', null, '⏎')),
    chips.length > 0 ? h('div', { class: 'chips' }, chips.map(renderChip)) : null,
    state.error !== null ? h('div', { class: 'error', role: 'alert' }, state.error) : null,
    // A running generation shows its progress in either mode, like the
    // panel's banner under the tabs.
    renderGeneration(),
  )
}

/** The textarea grows with its content up to three lines. */
function autoGrow(field) {
  field.style.height = '20px'
  field.style.height = Math.min(60, field.scrollHeight) + 'px'
}

/** Re-render only the chips row while typing, so the caret never moves. */
function renderChipsOnly() {
  const composer = app.querySelector('.qc-composer')
  if (composer === null) { render(); return }
  composer.querySelector('.chips')?.remove()
  composer.querySelector('.error')?.remove()
  const chips = chipsOf()
  if (chips.length > 0) composer.append(h('div', { class: 'chips' }, chips.map(renderChip)))
  fitHeight()
}

function renderChip(chip) {
  const priority = chip.key === 'priority' && state.parsed !== null && state.parsed.priority ? ' ' + state.parsed.priority : ''
  return h('span', { class: 'chip' + priority, 'data-key': chip.key },
    chip.key === 'priority' ? h('i', { class: 'dot' }) : null,
    chip.value,
    h('button', { type: 'button', 'aria-label': '×', onClick: () => removeChip(chip.key) }, icon('x')))
}

/** "1:23" for a duration in seconds, the panel's clock. */
function formatClock(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}

/** "1m 20s" / "45s" for a duration, the slow note's measure. */
function formatElapsed(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  if (minutes < 1) return seconds + 's'
  return minutes + 'm ' + (seconds % 60) + 's'
}

/** "22:14:03" on the wall clock for one trail row. */
function clockTime(at) {
  const date = new Date(typeof at === 'number' ? at : Date.now())
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map((part) => String(part).padStart(2, '0')).join(':')
}

/** "6h" / "6.5h" for a daily budget in minutes. */
function budgetHours(minutes) {
  const hours = minutes / 60
  return Number.isInteger(hours) ? String(hours) : hours.toFixed(1).replace(/\.0$/, '')
}

/** The newest record still running, if any. */
function activeGeneration() {
  return state.generations.find((entry) => GEN_ACTIVE.includes(entry.status))
}

/** The research round a record is on: the first before any question, one more after each answered decision round. */
function researchRoundOf(record) {
  const asked = record !== null && typeof record === 'object' && Number.isSafeInteger(record.askRound) && record.askRound > 0 ? record.askRound : 0
  return asked + 1
}

/** The rail segment a record is on: research stays on its segment across every round until the record turns `drafting`. */
function stageOf(record) {
  const index = GEN_STAGE_OF[record.status]
  return index !== undefined && index >= 0 ? index : 0
}

/** The count under the current rail label: what that stage has produced so far, and which round it is on from the second round on. */
function stageHint(record, stage) {
  const count = (items) => (Array.isArray(items) && items.length > 0 ? items.length : 0)
  const round = researchRoundOf(record)
  if (stage === GEN_STAGE_OF.parsing && record.parsed !== undefined && record.parsed !== null) {
    const parts = []
    if (record.parsed.deadline !== undefined) parts.push(t('gen.rail.deadline', { date: shortDate(record.parsed.deadline) }))
    if (record.parsed.budgetMinPerDay !== undefined) parts.push(t('gen.rail.budget', { hours: budgetHours(record.parsed.budgetMinPerDay) }))
    return parts.length > 0 ? parts.join(' · ') : null
  }
  if (stage === GEN_STAGE_OF.researching) {
    const parts = []
    if (count(record.facts) > 0) parts.push(t('gen.rail.facts', { count: record.facts.length }))
    if (round > 1) parts.push(t('gen.rail.round', { round }))
    return parts.length > 0 ? parts.join(' · ') : null
  }
  if (stage === GEN_STAGE_OF.asking) {
    const parts = []
    if (count(record.questions) > 0) parts.push(t('gen.rail.questions', { count: record.questions.length }))
    if (round > 1) parts.push(t('gen.rail.round', { round: round - 1 }))
    return parts.length > 0 ? parts.join(' · ') : null
  }
  if (stage >= GEN_STAGE_OF.drafting && record.draft !== undefined && record.draft !== null) return t('gen.rail.steps', { count: count(record.draft.steps) })
  return null
}

/** "12月16日" / "Dec 16" for a deadline day. */
function shortDate(day) {
  const date = typeof day === 'string' ? new Date(day + 'T00:00') : new Date(day)
  return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', { month: 'numeric', day: 'numeric' }).format(date)
}

/** The text of one activity entry — what the generator is doing in its conversation. */
function activityLabel(entry) {
  if (entry.kind === 'think') return t('gen.activity.think')
  if (entry.kind === 'say') return '“' + entry.text + '”'
  if (entry.kind === 'turn-end') return t('gen.activity.turnEnd')
  return t('gen.activity.tool', { name: entry.name }) + (typeof entry.hint === 'string' && entry.hint !== '' ? ' · ' + entry.hint : '')
}

/** A tool entry's state glyph: running until its result, then done or failed. */
function activityGlyph(entry) {
  if (entry === undefined || entry === null || entry.kind !== 'tool') return null
  const glyph = entry.done === true ? (entry.error === true ? 'error' : 'done') : 'run'
  return h('span', {
    class: 'gen-live-state gen-live-state-' + glyph, role: 'img',
    'aria-label': t('gen.activity.' + (glyph === 'run' ? 'running' : glyph === 'done' ? 'done' : 'failed')),
  }, glyph === 'run' ? '⟳' : glyph === 'done' ? '✓' : '✗')
}

/**
 * The live block, the panel's `LiveActivity` in the window's size: the pulse,
 * what the generator is doing right now (a model call names the characters
 * streamed so far), the clock, the trail behind it, and the quiet note once
 * it has been silent for a minute. Rebuilt once a second by the tick, so it
 * holds no buttons.
 */
function renderGenLive(record) {
  const now = Date.now()
  const start = record.createdAt
  // Drafting begins when the generator declares the research complete; a
  // record that began drafting before `draftingAt` existed falls back to its
  // answer time, and research keeps counting from the record's start.
  const drafting = record.status === 'drafting'
  const since = drafting
    ? (typeof record.draftingAt === 'number' ? record.draftingAt : typeof record.answeredAt === 'number' ? record.answeredAt : start)
    : start
  const elapsed = Math.max(0, Math.floor((now - since) / 1000))
  const lastAt = typeof record.lastActivityAt === 'number' ? Math.max(record.lastActivityAt, since) : since
  const idle = Math.max(0, elapsed - Math.floor((lastAt - since) / 1000))
  const activity = Array.isArray(record.activity) ? record.activity : []
  const latest = activity.length > 0 ? activity[activity.length - 1] : undefined
  // A model call whose stream is still flowing: the host refreshes the
  // count at least once a second while tokens arrive.
  const streaming = typeof record.streamChars === 'number' && record.streamChars > 0 && idle < 3
    && (latest === undefined || latest.kind === 'think')
  const manual = record.mode === 'manual' && record.sessionId === undefined
  const emptyLabel = manual ? t('gen.activity.manual') : drafting ? t('gen.drafting.starting') : t('gen.activity.starting')
  const thinkLabel = drafting ? t('gen.drafting.generating') : t('gen.activity.think')
  // Asking and preview wait for the user, not for the generator: the pulse
  // holds still and the head says what is waited for.
  const waiting = record.status === 'asking' ? 'ask' : record.status === 'preview' ? 'ok' : null
  const head = waiting === 'ask' ? t('gen.waiting.asking', { count: Array.isArray(record.questions) ? record.questions.length : 0 })
    : waiting === 'ok' ? t('gen.waiting.preview')
      : latest === undefined ? emptyLabel
        : latest.kind === 'think' ? (streaming ? thinkLabel + ' · ' + t('gen.activity.chars', { count: record.streamChars }) : thinkLabel)
          : activityLabel(latest)
  const slow = waiting === null && !manual && idle >= GEN_SLOW_AFTER
  return h('div', { class: 'gen-live' + (slow ? ' slow' : '') + (waiting !== null ? ' waiting ' + waiting : ''), 'data-gen-live': record.id },
    h('span', { class: 'pulse', 'aria-hidden': 'true' }),
    h('div', { class: 'gen-live-main' },
      h('div', { class: 'gen-live-head' },
        h('span', { class: 'gen-live-label' }, h('span', { class: 'gen-live-text', 'data-gen-head': record.id }, head), waiting === null ? activityGlyph(latest) : null),
        h('span', { class: 'gen-live-time num', 'data-gen-clock': record.id }, t('gen.elapsed', { time: formatClock(elapsed) })),
      ),
      activity.length > 1 ? h('ul', { class: 'trail', 'aria-label': t('gen.activity.trail') },
        activity.slice(0, -1).reverse().slice(0, GEN_TRAIL_ROWS).map((entry) => h('li', { class: 'trail-row' },
          h('time', { class: 'num' }, clockTime(entry.at)),
          h('span', { class: 'trail-text' }, activityLabel(entry), ' ', activityGlyph(entry)),
        )),
      ) : null,
      slow ? h('div', { class: 'gen-slow' }, t('gen.slow', { time: formatElapsed(idle * 1000) })) : null,
    ),
  )
}

/** The footer hint: the stage's standing order, or what the draft adds up to. */
function generationNote(record) {
  if (record.mode === 'manual' && record.sessionId === undefined) {
    return typeof record.launchError === 'string' && record.launchError !== ''
      ? t('gen.manual.launchFailed', { reason: record.launchError })
      : t('gen.manual')
  }
  if (record.status === 'asking') {
    const count = Array.isArray(record.questions) ? record.questions.length : 0
    return researchRoundOf(record) > 1 ? t('gen.asking.round', { round: researchRoundOf(record) - 1, count }) : t('gen.asking', { count })
  }
  if (record.status === 'preview' && record.draft !== undefined && record.draft !== null) {
    const days = record.summary !== undefined && record.summary !== null ? record.summary.days : (Array.isArray(record.schedule) ? new Set(record.schedule.map((block) => startOfDay(block.start))).size : 0)
    const text = t('gen.preview.title', { steps: record.draft.steps.length, days })
    return record.summary !== undefined && record.summary !== null && record.summary.over === true ? text + ' · ' + t('gen.preview.over') : text
  }
  return t('gen.hint')
}

/**
 * The generation block: title, the six-stage rail with what the current
 * stage has produced, the live activity, and the actions. Shown while a
 * record is active, in either input mode.
 */
function renderGeneration() {
  const record = activeGeneration()
  if (record === undefined) return null
  const stages = t('gen.stages')
  const stage = stageOf(record)
  const title = record.parsed !== undefined && record.parsed !== null && record.parsed.title ? record.parsed.title : record.goal
  const ready = record.status === 'preview'
  const asking = record.status === 'asking'
  return h('div', { class: 'gen' + (ready ? ' done' : ''), role: 'status', 'data-gen': record.id },
    h('div', { class: 'gen-h' }, h('b', null, ready ? t('gen.ready') : t('gen.title', { title }))),
    h('div', { class: 'rail' }, stages.map((_, at) => h('i', { class: (at <= stage ? 'on ' : '') + (at === stage ? 'cur' : '') }))),
    h('div', { class: 'rail-l' }, stages.map((label, at) => at === stage
      ? h('b', null, label, stageHint(record, stage) !== null ? h('small', { class: 'num' }, stageHint(record, stage)) : null)
      : h('span', null, label))),
    renderGenLive(record),
    h('div', { class: 'gen-f' }, h('span', null, generationNote(record)),
      h('span', { class: 'acts' },
        h('button', { type: 'button', class: 'btn ghost sm', onClick: () => mutate({ action: 'generation.cancel', id: record.id, language: locale }) }, t('gen.cancel')),
        h('button', { type: 'button', class: 'btn sm', onClick: openPanel }, asking ? t('gen.answer') : ready ? t('gen.open') : t('gen.review')),
      )),
  )
}

/**
 * Re-render only the generation block after a revision that moved nothing
 * else: the list, the input and its focus stay as they are. A block
 * appearing or leaving changes what else the window shows (the Today list
 * steps aside for it), so that goes through a full render.
 */
function renderGenerationOnly() {
  const current = app.querySelector('.gen')
  const next = renderGeneration()
  if ((current === null) !== (next === null)) { render(); return }
  if (next === null) return
  current.replaceWith(next)
  fitHeight()
  scheduleTick()
}

function headDateLabel(now) {
  const date = new Date(now)
  const weekday = new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', { weekday: 'short' }).format(date)
  const day = new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', { month: 'long', day: 'numeric' }).format(date)
  return day + ' ' + weekday
}

function renderRow(todo, now, nextUpId, showPin) {
  const flags = rowFlags(todo, now)
  const clock = showPin ? '' : clockChip(todo, now)
  const priority = todo.priority === undefined ? '' : ' ' + todo.priority
  return h('div', {
    class: 'row' + (todo.done ? ' done' : flags.inProgress ? ' now' : '') + (state.kbdId === todo.id ? ' kbd' : ''),
    'data-id': todo.id, tabindex: '-1',
  },
    h('span', { class: 'tm num' }, showPin ? icon('pin') : clock),
    h('button', {
      type: 'button', class: 'lead', 'aria-label': todo.done ? 'reopen' : 'done',
      onClick: () => mutate({ action: 'toggle', id: todo.id }),
    }, h('i', { class: 'dot' + priority }), h('span', { class: 'box' + priority }, icon('check'))),
    h('span', { class: 'tt', title: todo.notes !== undefined ? todo.notes : undefined }, todo.text, todo.repeat !== undefined ? h('span', { class: 'rep', title: t('repeat.hint') }, '↻') : null),
    h('span', { class: 'bd' }, flags.inProgress ? h('span', { class: 'bd now' }, t('status.now')) : flags.isNext ? h('span', { class: 'bd next' }, t('status.next')) : null),
  )
}

function renderList(now) {
  const model = todayModel(state.todos, now)
  const count = model.rows.length + model.pinned.length + model.overdue.length
  const first = model.overdue[0]
  const children = [
    h('div', { class: 'qc-list-head' },
      h('span', { class: 't' }, icon('sun'), t('tab.today') + ' · ' + headDateLabel(now)),
      h('span', { class: 'c num' }, t('count.items', { count }), model.overdue.length > 0 ? h('span', null, ' · ', h('em', null, t('count.overdue', { count: model.overdue.length }))) : null),
      h('div', { class: 'layout', role: 'tablist', 'aria-label': t('layout.label') },
        h('button', { type: 'button', class: state.layout === 'quad' ? 'on' : '', title: t('layout.quadrant') + ' (V)', onClick: () => setLayout('quad') }, t('layout.quadrant')),
        h('button', { type: 'button', class: state.layout === 'timeline' ? 'on' : '', title: t('layout.timeline') + ' (V)', onClick: () => setLayout('timeline') }, t('layout.timeline')),
      ),
    ),
  ]
  if (count === 0) {
    children.push(h('div', { class: 'empty' }, icon('sun'), h('b', null, t('empty.title')), t('empty.body')))
  } else {
    if (first !== undefined) {
      children.push(h('div', { class: 'triage' },
        h('span', { class: 'k' }, icon('alert'), t('overdue.n', { count: model.overdue.length })),
        h('span', { class: 'x' }, first.text, h('small', { class: 'num' }, overdueWhen(first, now), model.overdue.length > 1 ? ' · ' + t('overdue.more', { count: model.overdue.length - 1 }) : '')),
        h('button', { type: 'button', class: 'a', onClick: () => mutate({ action: 'postpone', id: first.id, days: 1 }) }, t('postpone')),
      ))
    }
    if (model.pinned.length > 0) {
      children.push(h('div', { class: 'group-k' }, icon('pin'), t('group.pinned', { count: model.pinned.length })))
      for (const todo of model.pinned) children.push(renderRow(todo, now, model.nextUpId, true))
    }
    children.push(state.layout === 'quad' ? renderQuadrants(model, now) : renderTimeline(model, now))
    if (model.done.length > 0) {
      children.push(h('button', { type: 'button', class: 'fold' + (state.showDone ? ' open' : ''), onClick: () => { state.showDone = !state.showDone; render() } }, icon('chevron'), t('group.done', { count: model.done.length })))
      if (state.showDone) for (const todo of model.done) children.push(renderRow(todo, now, model.nextUpId, false))
    }
  }
  return h('div', { class: 'qc-list' }, children)
}

/** The timeline: the day's open rows by their time anchor. */
function renderTimeline(model, now) {
  if (model.rows.length === 0) return null
  return h('div', null,
    h('div', { class: 'group-k' }, icon('clock'), t('group.timeline')),
    ...model.rows.map((todo) => renderRow(todo, now, model.nextUpId, false)),
  )
}

/** The Eisenhower board: an unsorted inbox, then the 2×2 matrix. */
function renderQuadrants(model, now) {
  const byPriority = { q1: [], q2: [], q3: [], q4: [], none: [] }
  for (const todo of model.rows) byPriority[todo.priority in byPriority ? todo.priority : 'none'].push(todo)
  const cell = (priority, hint) => h('div', { class: 'quad ' + priority, 'data-quad': priority, title: hint },
    h('div', { class: 'quad-h' }, h('span', { class: 'k' }, t('priority.' + priority)), h('span', { class: 'c num' }, t('quad.hint.' + priority), ' · ', byPriority[priority].length)),
    byPriority[priority].length === 0
      ? h('div', { class: 'empty-cell' }, t('quad.empty'))
      : byPriority[priority].map((todo) => renderRow(todo, now, model.nextUpId, false)),
  )
  return h('div', null,
    byPriority.none.length > 0 ? h('div', { class: 'quad-inbox' },
      h('div', { class: 'group-k' }, icon('nav'), t('quad.inbox') + ' · ' + byPriority.none.length),
      ...byPriority.none.map((todo) => renderRow(todo, now, model.nextUpId, false)),
    ) : null,
    h('div', { class: 'quad-cols' }, h('span', null, t('quad.important') + ' · ' + t('quad.urgent')), h('span', null, t('quad.important') + ' · ' + t('quad.not.urgent'))),
    h('div', { class: 'quad-grid' }, cell('q1', t('quad.hint.q1')), cell('q2', t('quad.hint.q2')), cell('q3', t('quad.hint.q3')), cell('q4', t('quad.hint.q4'))),
    h('div', { class: 'quad-cols' }, h('span', null, t('quad.not.important') + ' · ' + t('quad.urgent')), h('span', null, t('quad.not.important') + ' · ' + t('quad.not.urgent'))),
  )
}

/** The overdue card's time: 昨天 18:00 / 12月14日 18:00. */
function overdueWhen(todo, now) {
  const date = new Date(todo.due)
  const clock = String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
  const todayStart = startOfDay(now)
  const days = Math.round((startOfDay(todo.due) - todayStart) / 86400000)
  if (days === 0) return clock
  if (days === -1) return t('day.yesterday') + ' ' + clock
  const day = new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', { month: 'numeric', day: 'numeric' }).format(date)
  return day + ' ' + clock
}

function renderFoot() {
  const sync = !state.online ? 'off' : state.streamOk ? '' : 'slow'
  const label = !state.online ? t('sync.off') : state.streamOk ? t('sync.on') : t('sync.poll')
  return h('div', { class: 'qc-foot' },
    h('span', { class: 'sync ' + sync }, h('i', { class: 'dot' }), label),
    h('span', { class: 'keys' },
      bridge !== null ? h('span', null, keycaps(state.hotkey), t('key.open')) : null,
      h('span', null, h('kbd', null, '⏎'), t('key.add')),
      h('span', null, h('kbd', null, 'Esc'), t('key.esc')),
    ),
  )
}

function render() {
  ensureSprite()
  // The whole tree is rebuilt; an input that held the focus keeps it, with
  // its caret, so a store revision arriving mid-typing is not felt.
  const field = app.querySelector('textarea')
  const focused = field !== null && document.activeElement === field
  const caret = focused ? [field.selectionStart, field.selectionEnd] : null
  // A null child (the offline strip while online) must not reach
  // replaceChildren, which would insert the text "null".
  app.replaceChildren(...[
    renderTop(),
    renderOffline(),
    renderComposer(),
    // While a generation shows its progress the Today list steps aside: the
    // window is the generator's, and shrinks to the progress card.
    state.loading ? h('div', { class: 'loading' }, t('loading'))
      : activeGeneration() === undefined ? renderList(Date.now()) : null,
    renderFoot(),
  ].filter((node) => node !== null && node !== undefined))
  if (focused) {
    const next = app.querySelector('textarea')
    if (next !== null) {
      if (state.raw !== '') autoGrow(next)
      next.focus()
      next.setSelectionRange(caret[0], caret[1])
    }
  }
  fitHeight()
  scheduleTick()
}

/** While a generation runs its live block — the clock, the streamed count, the quiet note — refreshes once a second. */
function scheduleTick() {
  if (state.tick !== null) { clearInterval(state.tick); state.tick = null }
  if (activeGeneration() === undefined) return
  state.tick = setInterval(() => {
    const record = activeGeneration()
    const live = app.querySelector('[data-gen-live]')
    if (record === undefined || live === null) { clearInterval(state.tick); state.tick = null; return }
    live.replaceWith(renderGenLive(record))
    fitHeight()
  }, 1000)
}

// ── Keyboard on the list ──

function kbdRows() {
  return [...app.querySelectorAll('.row')]
}

document.addEventListener('keydown', (event) => {
  const inField = event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLButtonElement
  if (inField || event.isComposing) return
  if (event.key === 'v' || event.key === 'V') {
    event.preventDefault()
    setLayout(state.layout === 'quad' ? 'timeline' : 'quad')
    return
  }
  const rows = kbdRows()
  if (rows.length === 0) return
  const index = rows.findIndex((row) => row.dataset.id === state.kbdId)
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const next = event.key === 'ArrowDown' ? Math.min(rows.length - 1, index + 1) : Math.max(0, index < 0 ? 0 : index - 1)
    state.kbdId = rows[next].dataset.id
    for (const row of rows) row.classList.toggle('kbd', row.dataset.id === state.kbdId)
  } else if ((event.key === ' ' || event.key === 'Enter') && index >= 0) {
    event.preventDefault()
    mutate({ action: 'toggle', id: state.kbdId })
  } else if (event.key === 'Escape') {
    if (state.kbdId !== null) { state.kbdId = null; for (const row of rows) row.classList.remove('kbd') }
    else hideWindow()
  }
})

// ── Boot ──

async function boot() {
  ensureSprite()
  if (bridge !== null) {
    try {
      const info = await bridge.info()
      if (typeof info.hotkey === 'string' && info.hotkey !== '') state.hotkey = info.hotkey
      state.pinned = info.pinned === true
      applyTheme(info.dark === true)
      bridge.onTheme(applyTheme)
    } catch (_error) { /* the bridge is optional */ }
  }
  window.addEventListener('resize', fitHeight)
  await refresh()
  openStream()
  schedulePoll()
  render()
  focusInput()
}

boot()
