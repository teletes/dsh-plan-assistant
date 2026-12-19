/**
 * Client half tests: the module loads through the stubbed loader, the factory
 * runs with a minimal React, apply() registers the locale dictionaries, and
 * the en/zh key sets stay in exact parity with the new 3.0 keys present.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { fileURLToPath, pathToFileURL } from 'node:url'
// The store's round cap: the client mirrors it in GEN_MAX_ROUNDS, and the test keeps the two equal.
import { MAX_ASK_ROUNDS } from '../store.js'

const source = fs.readFileSync(fileURLToPath(new URL('../client.js', import.meta.url)), 'utf8')

/** Load client.js in a sandbox with the loader stub and capture its module. */
function loadModule() {
  let definition = null
  const sandboxWindow = {
    __ModuleLoader__: {
      load(def) { definition = def },
    },
  }
  vm.runInNewContext(source, {
    window: sandboxWindow,
    // Globals the module body may touch while defining itself.
    Intl,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    Blob: class Blob {},
  }, { filename: 'client.js' })
  assert.ok(definition !== null, 'the loader received the module definition')
  assert.equal(typeof definition.factory, 'function')
  return definition
}

/** Run the factory and apply() to capture the registered dictionaries. */
function captureLocale() {
  const definition = loadModule()
  const react = { createElement: () => null }
  const mod = definition.factory((id) => {
    if (id === 'react') return react
    throw new Error('unexpected require: ' + id)
  })
  assert.equal(typeof mod.apply, 'function')
  const captured = {}
  const ctx = {
    // The real effect runs its callback immediately and returns a disposer.
    effect: (fn) => { fn(); return () => {} },
    locale: {
      register: (ns, dict) => { captured.ns = ns; captured.dict = dict },
      bind: () => () => 'x',
    },
    slots: { inject: () => {}, register: () => {} },
  }
  mod.apply(ctx)
  return captured
}

/** Run the factory and return the exposed pure helpers. */
function loadHelpers() {
  const definition = loadModule()
  const react = { createElement: () => null }
  const mod = definition.factory((id) => {
    if (id === 'react') return react
    throw new Error('unexpected require: ' + id)
  })
  assert.ok(mod.__test !== undefined, 'the factory exposes its pure helpers')
  return mod.__test
}

/**
 * Compare one vm-sandbox object against a plain expectation: objects built
 * inside the sandbox carry its Object.prototype, which strict deepEqual
 * treats as a mismatch. A JSON round-trip normalizes them.
 */
function sameJson(actual, expected) {
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected)
}

test('the client module loads and apply registers both dictionaries', () => {
  const captured = captureLocale()
  assert.equal(captured.ns, 'plan.assistant')
  assert.equal(typeof captured.dict.en.panel, 'string')
  assert.equal(typeof captured.dict.zh.panel, 'string')
})

test('en and zh dictionaries keep exact key parity', () => {
  const { dict } = captureLocale()
  const enKeys = Object.keys(dict.en).sort()
  const zhKeys = Object.keys(dict.zh).sort()
  assert.deepEqual(zhKeys, enKeys)
  assert.ok(enKeys.length >= 115, 'expected the grown 4.1 dictionary, got ' + enKeys.length)
})

test('the 3.0 feature keys exist in both dictionaries', () => {
  const { dict } = captureLocale()
  const required = [
    'edit', 'edit.notes.label', 'status.now', 'status.next', 'start.label',
    'day.prev', 'day.next', 'day.back', 'day.tomorrow', 'day.yesterday',
    'group.done', 'empty.day',
    'trash.label', 'trash.restore', 'trash.empty', 'trash.empty.confirm', 'trash.plan',
    'export.ics', 'export.json',
    'plan.step.detach', 'plan.step.detach.short', 'plan.edit',
  ]
  for (const key of required) {
    assert.equal(typeof dict.en[key], 'string', 'missing en key ' + key)
    assert.equal(typeof dict.zh[key], 'string', 'missing zh key ' + key)
  }
})

test('the 4.1 recurring and search keys exist in both dictionaries', () => {
  const { dict } = captureLocale()
  const required = [
    'repeat.badge', 'repeat.daily', 'repeat.weekly', 'repeat.weekdays', 'repeat.interval',
    'repeat.monthly', 'repeat.until', 'repeat.hint',
    'skip', 'undo.skipped',
    'search.placeholder', 'search.label', 'search.clear', 'search.none',
  ]
  for (const key of required) {
    assert.equal(typeof dict.en[key], 'string', 'missing en key ' + key)
    assert.equal(typeof dict.zh[key], 'string', 'missing zh key ' + key)
  }
})

test('the 4.1 composer keys exist in both dictionaries', () => {
  const { dict } = captureLocale()
  const required = [
    'add.open', 'composer.todo', 'composer.plan', 'smart.label', 'smart.placeholder',
    'smart.plan.placeholder', 'field.date',
    'repeat.select', 'repeat.none', 'repeat.weekly.pick', 'repeat.interval.pick',
    'repeat.monthly.pick', 'repeat.until.label',
    'plan.pick', 'plan.pick.none', 'plan.first.steps', 'plan.new.hint',
    'add.error.text', 'add.error.repeat.end', 'add.error.weekdays', 'add.error.date',
    'plan.error.title', 'deadline.date.label',
  ]
  for (const key of required) {
    assert.equal(typeof dict.en[key], 'string', 'missing en key ' + key)
    assert.equal(typeof dict.zh[key], 'string', 'missing zh key ' + key)
  }
})

test('the smart input parses dates, ranges, repeats, until, and plans', () => {
  const { parseSmartInput } = loadHelpers()
  // Sunday 2026-12-13, Asia/Shanghai-style local dates.
  const today = new Date(2026, 11, 13).getTime()
  const plans = [{ id: 'p1', title: '冲刺计划' }]

  const full = parseSmartInput('明天晚上9点到9点半复盘，每天循环，直到12月26号，挂到冲刺计划下', plans, today)
  assert.equal(full.text, '复盘')
  assert.equal(full.date, '2026-12-14')
  assert.equal(full.start, '21:00')
  assert.equal(full.end, '21:30')
  sameJson(full.repeat, { freq: 'daily' })
  assert.equal(full.until, '2026-12-26')
  assert.equal(full.planId, 'p1')

  const block = parseSmartInput('今天 20:45-20:55 背单词', plans, today)
  assert.equal(block.text, '背单词')
  assert.equal(block.date, '2026-12-13')
  assert.equal(block.start, '20:45')
  assert.equal(block.end, '20:55')

  const weekly = parseSmartInput('每周一三五早上8点背单词', plans, today)
  assert.equal(weekly.text, '背单词')
  sameJson(weekly.repeat, { freq: 'weekly', weekdays: [1, 3, 5] })
  assert.equal(weekly.end, '08:00')
  assert.equal(weekly.date, null)

  const monthly = parseSmartInput('每月15号整理笔记', plans, today)
  assert.equal(monthly.text, '整理笔记')
  sameJson(monthly.repeat, { freq: 'monthly', day: 15 })

  const every = parseSmartInput('每3天复习一次算法', plans, today)
  assert.equal(every.text, '复习一次算法')
  sameJson(every.repeat, { freq: 'interval', days: 3 })

  const workday = parseSmartInput('每个工作日早上9点站会', plans, today)
  sameJson(workday.repeat, { freq: 'weekly', weekdays: [1, 2, 3, 4, 5] })

  const afternoon = parseSmartInput('后天下午3点 开组会', plans, today)
  assert.equal(afternoon.text, '开组会')
  assert.equal(afternoon.date, '2026-12-15')
  assert.equal(afternoon.start, '15:00', 'a bare clock is a point in time: the start')
  assert.equal(afternoon.end, null)

  const dated = parseSmartInput('12月20号上午10点 模拟面试', plans, today)
  assert.equal(dated.text, '模拟面试')
  assert.equal(dated.date, '2026-12-20')
  assert.equal(dated.start, '10:00')

  const iso = parseSmartInput('2026-12-20 10:00 开会', plans, today)
  assert.equal(iso.date, '2026-12-20')
  assert.equal(iso.start, '10:00')
  assert.equal(iso.text, '开会')

  const midnight = parseSmartInput('晚上12点睡觉', plans, today)
  assert.equal(midnight.start, '23:59')
  assert.equal(midnight.text, '睡觉')

  const single = parseSmartInput('晚上9点复盘', plans, today)
  assert.equal(single.start, '21:00')
  assert.equal(single.date, null)
  assert.equal(single.text, '复盘')

  // The user's case: a reminder at a point in time lands on the start, and
  // the reminder rule (the store's default) then fires at that start.
  const dinner = parseSmartInput('晚上7点半提醒我吃饭', plans, today)
  assert.equal(dinner.start, '19:30')
  assert.equal(dinner.end, null)
  assert.equal(dinner.text, '提醒我吃饭')
  // Deadline markers keep the clock as the due time, and leave the title clean.
  const before = parseSmartInput('周五晚上7点半前交报告', plans, today)
  assert.equal(before.end, '19:30')
  assert.equal(before.start, null)
  assert.equal(before.text, '交报告')
  const before2 = parseSmartInput('7点半之前交报告', plans, today)
  assert.equal(before2.end, '07:30', 'no part-of-day word, so the clock stays as written')
  assert.equal(before2.text, '交报告')
  const cutoff = parseSmartInput('截止晚上7点半交报告', plans, today)
  assert.equal(cutoff.end, '19:30')
  assert.equal(cutoff.text, '交报告')
  // "前往" is a verb, not a deadline: the clock stays a start and 前往 stays.
  const heading = parseSmartInput('晚上7点半前往机场', plans, today)
  assert.equal(heading.start, '19:30')
  assert.equal(heading.text, '前往机场')

  // A date word inside the title (followed by 的) is not consumed.
  const titled = parseSmartInput('准备明天的面试', plans, today)
  assert.equal(titled.text, '准备明天的面试')
  assert.equal(titled.date, null)

  // Numbers without a 点/:： marker stay in the title.
  const plain = parseSmartInput('背50个单词', plans, today)
  assert.equal(plain.text, '背50个单词')
  assert.equal(plain.end, null)
  assert.equal(plain.repeat, null)

  // 备注：/note: splits the title from the notes; the notes body stays
  // verbatim, so schedule words inside it are never consumed as tokens.
  const noted = parseSmartInput('复盘，备注：重点看GC和JMM', plans, today)
  assert.equal(noted.text, '复盘')
  assert.equal(noted.notes, '重点看GC和JMM')
  const notedRepeat = parseSmartInput('复盘，每天，备注：每三天检查一次直到完成', plans, today)
  assert.equal(notedRepeat.text, '复盘')
  sameJson(notedRepeat.repeat, { freq: 'daily' })
  assert.equal(notedRepeat.notes, '每三天检查一次直到完成')
  assert.equal(parseSmartInput('买牛奶', plans, today).notes, null)
})

test('the smart plan input extracts the deadline', () => {
  const { parseSmartPlanInput } = loadHelpers()
  const today = new Date(2026, 11, 13).getTime()
  const parsed = parseSmartPlanInput('14天面试冲刺，截止12月26号', today)
  assert.equal(parsed.title, '14天面试冲刺')
  assert.equal(parsed.deadline, '2026-12-26')
  const bare = parseSmartPlanInput('随便一个计划', today)
  assert.equal(bare.title, '随便一个计划')
  assert.equal(bare.deadline, null)
})

test('buildRepeatOf validates the picker fields', () => {
  const { buildRepeatOf } = loadHelpers()
  assert.equal(buildRepeatOf('none', [], '2', '1', ''), null)
  sameJson(buildRepeatOf('daily', [], '2', '1', ''), { freq: 'daily' })
  sameJson(buildRepeatOf('daily', [], '2', '1', '2026-12-26'), { freq: 'daily', until: '2026-12-26' })
  assert.equal(buildRepeatOf('weekly', [], '2', '1', ''), null)
  sameJson(buildRepeatOf('weekly', [3, 1], '2', '1', ''), { freq: 'weekly', weekdays: [3, 1] })
  assert.equal(buildRepeatOf('interval', [], '0', '1', ''), null)
  sameJson(buildRepeatOf('interval', [], '3', '1', ''), { freq: 'interval', days: 3 })
  assert.equal(buildRepeatOf('monthly', [], '2', '32', ''), null)
  sameJson(buildRepeatOf('monthly', [], '2', '15', ''), { freq: 'monthly', day: 15 })
})

test('the + composer, popover, and smart form are wired', () => {
  assert.match(source, /dsh-plan-fab/)
  assert.match(source, /dsh-plan-popover/)
  assert.match(source, /'data-testid': 'plan-composer'/)
  assert.match(source, /'data-testid': 'plan-smart-input'/)
  assert.match(source, /function SmartTodoForm/)
  assert.match(source, /function SmartPlanForm/)
  assert.match(source, /function RepeatControls/)
  assert.match(source, /composerSubmitTodo/)
  assert.match(source, /composerSubmitPlan/)
  assert.match(source, /makeStepSubmit/)
  // The inline editor carries the repeat picker (change and clear in place).
  assert.match(source, /repeat: \{\n\s+t,/)
  // The plan deadline edits as a plain date saved at its end.
  assert.match(source, /dateOnly: true/)
  assert.match(source, /isEndOfDay/)
  // Creation carries notes: the smart input parses 备注： and the form has a
  // notes textarea wired into both submit paths.
  assert.match(source, /dsh-plan-notes-create/)
  assert.match(source, /'data-testid': 'plan-smart-notes'/)
  assert.match(source, /fields\.notes/)
  // The title is its own editable field, auto-filled from the smart line and
  // protected once hand-corrected; submit uses the field, not the line.
  assert.match(source, /'data-testid': 'plan-title-input'/)
  assert.match(source, /titleTouched/)
  assert.match(source, /disabled: title\.trim\(\) === ''/)
})

test('expanding a plan reads; adding a step is an explicit inline composer', () => {
  // The card body ends with a ghost row and never mounts the full form: the
  // old `step-form-` wiring (whose autoFocus scrolled the panel on expand)
  // is gone.
  assert.doesNotMatch(source, /key: 'step-form-'/)
  assert.match(source, /className: 'dsh-plan-ghost'/)
  assert.match(source, /'data-testid': 'plan-step-ghost'/)
  assert.match(source, /function QuickStepForm/)
  assert.match(source, /h\(QuickStepForm, \{/)
  assert.match(source, /'data-testid': 'plan-step-quick-input'/)
  assert.match(source, /stepQuickPlanId/)
  // Toggling a card's title folds the composer with the card.
  assert.match(source, /setStepQuickPlanId\(null\);\n\s+\},\n\s+\}, plan\.title\)/)
  // The dialog is a centered modal whose segmented control is a tablist,
  // and the todo form opens compact with a details toggle.
  assert.match(source, /'aria-modal': 'true'/)
  assert.match(source, /className: 'dsh-plan-dialog-head'/)
  assert.match(source, /role: 'tablist'/)
  assert.match(source, /compact: true,/)
  assert.match(source, /className: 'dsh-plan-more'/)
  assert.match(source, /className: 'dsh-plan-kv'/)
  // Rows lead with the priority dot that morphs into the checkbox; the
  // quadrant button is hover-only now that the dot carries the color.
  assert.match(source, /const renderLeadCheck = /)
  assert.match(source, /'dsh-plan-check dsh-plan-dot'/)
  // Every todo row kind leads with it: the plain list rows, the quadrant
  // board, the Today timeline, and the pinned group; only the plan-card
  // header keeps the plain checkbox.
  assert.ok((source.match(/renderLeadCheck\(item, shortTitle\)/g) || []).length >= 3, 'list, quadrant, and timeline rows')
  assert.match(source, /renderLeadCheck\(item, item\.text\.length/)
  assert.equal((source.match(/className: 'dsh-plan-check',/g) || []).length, 1, 'only the plan header keeps a plain checkbox')
  // The timeline's now/next accents follow the panel blue as well.
  assert.match(source, /\.dsh-plan-trow-now \.dsh-plan-node \{[^}]*background: var\(--plan-accent\);/)
  assert.match(source, /\.dsh-plan-nowtext \{\s*color: var\(--plan-accent\);/)
  assert.doesNotMatch(source, /dsh-plan-prio-q1, \.dsh-plan-prio-q2[^{]*\{ opacity: 1; \}/)
})

test('the leading dot: quadrant colors outrank the gray base, the check centers, accents are the panel blue', () => {
  // Cascade: the single-class `.dsh-plan-dot-q1 { … }` form lost to the
  // two-class gray base; the quadrant rules now carry three classes and sit
  // after the base rule.
  const base = source.indexOf('.dsh-plan-check.dsh-plan-dot {')
  assert.ok(base !== -1)
  for (const n of [1, 2, 3, 4]) {
    const rule = `.dsh-plan-check.dsh-plan-dot.dsh-plan-dot-q${n} { --plan-dot: var(--plan-q${n}); }`
    assert.ok(source.includes(rule), 'missing quadrant rule q' + n)
    assert.ok(source.indexOf(rule) > base, 'quadrant rule q' + n + ' follows the base rule')
  }
  assert.doesNotMatch(source, /\n\.dsh-plan-dot-q\d \{/)
  // The check mark shares the dot's grid cell and is centered in it.
  assert.match(source, /\.dsh-plan-check\.dsh-plan-dot \{[^}]*place-items: center;/)
  // DSH's brand-primary is near-black; completion, progress, chips, and the
  // quick-form ring use the panel's own blue instead.
  assert.match(source, /--plan-accent: light-dark\(#4176e6, #7aaaff\);/)
  assert.match(source, /--plan-dot: var\(--plan-accent\);/)
  assert.match(source, /\.dsh-plan-progress-fill \{[^}]*background: var\(--plan-accent\);/)
  assert.match(source, /\.dsh-plan-kv \{[^}]*color-mix\(in srgb, var\(--plan-accent\) 32%, transparent\)/)
})

test('the new-todo dialog keys exist in both dictionaries', () => {
  const { dict } = captureLocale()
  const required = [
    'plan.step.open', 'plan.step.quick.hint', 'plan.step.quick.plain',
    'more.options', 'more.summary', 'dialog.close',
  ]
  for (const key of required) {
    assert.equal(typeof dict.en[key], 'string', 'missing en key ' + key)
    assert.equal(typeof dict.zh[key], 'string', 'missing zh key ' + key)
  }
})

test('resolveTimes: a bare date is due at day end, blocks roll past midnight, junk drops', () => {
  const { resolveTimes } = loadHelpers()
  // Date only: due at 23:59:59.999 local, no start.
  const day = resolveTimes('2026-12-16', '', '')
  assert.equal(day.start, null)
  assert.equal(new Date(day.due).getHours(), 23)
  assert.equal(new Date(day.due).getDate(), 16)
  // A start/end block on one date.
  const block = resolveTimes('2026-12-16', '21:00', '21:30')
  assert.equal(new Date(block.start).getHours(), 21)
  assert.equal(new Date(block.due).getMinutes(), 30)
  // End at or before start rolls the due to the next day.
  const night = resolveTimes('2026-12-16', '23:00', '01:00')
  assert.equal(new Date(night.due).getDate(), 17)
  // A time without a date resolves to nothing (the forms reject it first).
  assert.deepEqual(JSON.parse(JSON.stringify(resolveTimes('', '10:00', ''))), { due: null, start: null })
  // A nonsense date never becomes NaN in the payload.
  assert.deepEqual(JSON.parse(JSON.stringify(resolveTimes('2026-13-40', '', ''))), { due: null, start: null })
})

test('fieldChipsOf lists only the parsed fields with near-day names', () => {
  const { fieldChipsOf } = loadHelpers()
  const today = new Date(2026, 11, 15).getTime()
  const t = (key, params) => (params === undefined ? key : key + ':' + JSON.stringify(params))
  // Empty fields → no chips.
  assert.deepEqual(JSON.parse(JSON.stringify(fieldChipsOf({}, today, t))), [])
  // A near date is prefixed with the day word; far dates stay compact.
  const chips = fieldChipsOf({
    date: '2026-12-16', start: '15:00', end: '16:00',
    repeat: { freq: 'daily', until: '2026-12-26' }, priority: 'q1', tags: ['面试', 'redis'],
  }, today, t)
  const plain = JSON.parse(JSON.stringify(chips))
  assert.deepEqual(plain.map((chip) => chip.key), ['date', 'time', 'repeat', 'priority', 'tag:面试', 'tag:redis'])
  assert.equal(plain[0].label, 'field.date')
  assert.equal(plain[0].value, 'day.tomorrow 12/16')
  assert.equal(plain[1].value, '15:00 – 16:00')
  assert.equal(plain[2].value, 'repeat.daily' + 'repeat.until:' + JSON.stringify({ date: '2026-12-26' }))
  assert.equal(plain[3].value, 'P1 priority.q1')
  assert.equal(plain[4].value, '#面试')
  const far = fieldChipsOf({ date: '2027-01-20' }, today, t)
  assert.equal(JSON.parse(JSON.stringify(far))[0].value, '1/20')
})

test('QuickStepForm and the compact todo form render light, and the line fills the fields', () => {
  const definition = loadModule()
  // A tree-building React: setters record their values so a change handler's
  // effect on state stays observable without a renderer.
  const setValues = []
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: (init) => [typeof init === 'function' ? init() : init, (next) => { setValues.push(typeof next === 'function' ? next() : next) }],
    useRef: (init) => ({ current: init }),
    useEffect: () => {},
  }
  const mod = definition.factory((id) => {
    if (id === 'react') return react
    throw new Error('unexpected require: ' + id)
  })
  const t = (key) => key
  const classes = (node, out = []) => {
    if (Array.isArray(node)) { node.forEach((child) => classes(child, out)); return out }
    if (node !== null && typeof node === 'object' && 'type' in node) {
      if (node.props.className !== undefined) out.push(...String(node.props.className).split(/\s+/))
      classes(node.children, out)
    }
    return out
  }
  const find = (node, pred) => {
    if (Array.isArray(node)) { for (const child of node) { const hit = find(child, pred); if (hit) return hit } return null }
    if (node === null || typeof node !== 'object' || !('type' in node)) return null
    if (pred(node)) return node
    return find(node.children, pred)
  }
  const today = new Date(2026, 11, 15).getTime()

  // The inline step composer: one line, chips row, details closed by default.
  const quick = mod.__test.QuickStepForm({ t, plans: [], todayStart: today, submitLabel: 'add', placeholderKey: 'p', onSubmit: async () => true })
  const quickClasses = classes(quick)
  assert.ok(quickClasses.includes('dsh-plan-quick'))
  assert.ok(quickClasses.includes('dsh-plan-quick-input'))
  assert.ok(quickClasses.includes('dsh-plan-more'))
  assert.ok(quickClasses.includes('dsh-plan-add-sm'))
  assert.ok(!quickClasses.includes('dsh-plan-time-field'), 'details stay closed until asked for')
  // Typing a sentence routes the parsed pieces into the field setters.
  setValues.length = 0
  const line = find(quick, (node) => node.props['data-testid'] === 'plan-step-quick-input')
  line.props.onChange({ target: { value: '明天 15:00 写周报 p1 #工作' } })
  assert.ok(setValues.includes('写周报'), 'title is the stripped sentence')
  assert.ok(setValues.includes('q1'), 'priority parsed')
  assert.ok(setValues.includes('工作'), 'tags parsed')
  assert.ok(setValues.includes('15:00'), 'clock parsed')
  assert.ok(setValues.some((value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)), 'date parsed to a calendar key')
  // Emptying the line drops every parsed field with it.
  setValues.length = 0
  line.props.onChange({ target: { value: '   ' } })
  assert.ok(setValues.filter((value) => value === '').length >= 7, 'all text fields reset')
  assert.ok(!setValues.includes('q1'))

  // The dialog's todo form in compact mode: chips + details toggle, the
  // field grid, repeat controls, plan picker, and notes all wait behind it.
  const compact = mod.__test.SmartTodoForm({ t, plans: [{ id: 'p1', title: '冲刺' }], todayStart: today, advanced: true, compact: true, submitLabel: 'add', onSubmit: async () => true })
  const compactClasses = classes(compact)
  assert.ok(compactClasses.includes('dsh-plan-chips'))
  assert.ok(compactClasses.includes('dsh-plan-more'))
  assert.ok(compactClasses.includes('dsh-plan-input'))
  assert.ok(!compactClasses.includes('dsh-plan-notes-create'))
  assert.ok(!compactClasses.includes('dsh-plan-repeat-controls'))
  // Without compact the same form shows everything (the step composer no
  // longer uses it, but the prop stays optional).
  const full = mod.__test.SmartTodoForm({ t, plans: [{ id: 'p1', title: '冲刺' }], todayStart: today, advanced: true, submitLabel: 'add', onSubmit: async () => true })
  assert.ok(classes(full).includes('dsh-plan-notes-create'))
})

test('the recurring badge, skip control, and search box are wired', () => {
  // The badge renders for rows that carry a rule, the skip button posts the
  // skip action with undo, and the All tab filters live by text.
  assert.match(source, /dsh-plan-repeat/)
  assert.match(source, /'↻'/)
  assert.match(source, /repeatText\(item\.repeat, t\)/)
  assert.match(source, /action: 'skip'/)
  assert.match(source, /undo\.skipped/)
  assert.match(source, /function SkipGlyph/)
  assert.match(source, /'data-testid': 'plan-search'/)
  assert.match(source, /search\.none/)
  assert.match(source, /matchesSearch/)
  // The JSON backup mirrors the storage schema version.
  assert.match(source, /version: 9/)
})

test('no dictionary key ends with a dangling dynamic prefix', () => {
  const { dict } = captureLocale()
  for (const key of Object.keys(dict.en)) {
    assert.ok(!key.endsWith('.'), 'dangling prefix key: ' + key)
  }
})

test('the ICS export builder is wired with escaping, folding, and VEVENTs', () => {
  // The helpers live inside the factory closure, so this is a source-level
  // check that the export path exists with its safety mechanics in place.
  assert.match(source, /BEGIN:VCALENDAR/)
  assert.match(source, /BEGIN:VEVENT/)
  assert.match(source, /DTSTART:/)
  assert.match(source, /DTEND:/)
  assert.match(source, /icsEscape/)
  assert.match(source, /\\\\;/)
  assert.match(source, /icsFold/)
  assert.match(source, /line\.length <= 74/)
  assert.match(source, /UID:/)
  assert.match(source, /text\/calendar/)
  // A point todo exports as a 30-minute event, never a zero-length one.
  assert.match(source, /begin \+ 30 \* 60000/)
})

test('the due-time chip is computed only for rows that carry a time', () => {
  // An undated todo must never reach formatDue(undefined): its Intl
  // formatter throws RangeError: Invalid time value, which crashes the
  // whole panel render and leaves a blank main area (the white screen).
  assert.match(source, /const chipText = hasTime \? \(\(\) =>/)
  assert.doesNotMatch(source, /const chipText = \(\(\) =>/)
})

test('SVG glyph attributes use the React camelCase names', () => {
  // Hyphenated attributes make React log "Invalid DOM property" warnings
  // into the console on every panel render.
  assert.doesNotMatch(source, /'stroke-width'/)
  assert.doesNotMatch(source, /'stroke-linecap'/)
  assert.doesNotMatch(source, /'stroke-linejoin'/)
})

test('the smart input parses priority tokens', () => {
  const { parseSmartInput } = loadHelpers()
  const base = parseSmartInput('明天 21:00-21:30 复盘', [], Date.now())
  assert.equal(base.priority, null)
  // p1-p4 / !1-!4 pick quadrants directly.
  const q1 = parseSmartInput('明天 21:00 复盘 p1', [], Date.now())
  assert.equal(q1.priority, 'q1')
  assert.equal(q1.text, '复盘')
  const q4 = parseSmartInput('复盘 !4', [], Date.now())
  assert.equal(q4.priority, 'q4')
  // The axis keywords combine: 重要且紧急 → q1, 重要 alone → q2, 紧急 alone → q3.
  const both = parseSmartInput('重要且紧急 交报告', [], Date.now())
  assert.equal(both.priority, 'q1')
  assert.equal(both.text, '交报告')
  const important = parseSmartInput('重要 交报告', [], Date.now())
  assert.equal(important.priority, 'q2')
  const urgent = parseSmartInput('紧急 交报告', [], Date.now())
  assert.equal(urgent.priority, 'q3')
  // 不重要 keeps its word and sets nothing.
  const no = parseSmartInput('不重要的小事', [], Date.now())
  assert.equal(no.priority, null)
  assert.equal(no.text, '不重要的小事')
})

test('the 4.2 priority, batch, week, notify, and shortcut keys exist in both dictionaries', () => {
  const { dict } = captureLocale()
  const required = [
    'priority.label', 'priority.q1', 'priority.q2', 'priority.q3', 'priority.q4',
    'priority.urgent', 'priority.not.urgent', 'priority.important', 'priority.not.important',
    'priority.none', 'priority.set',
    'filter.important', 'empty.important',
    'batch.selected', 'batch.select', 'batch.complete', 'batch.reopen', 'batch.postpone', 'batch.remove',
    'batch.select.all', 'batch.clear', 'undo.deleted.many',
    'notify.start', 'notify.due', 'notify.enable',
    'weekday.short', 'week.prev', 'week.next',
    'kbd.help', 'kbd.new', 'kbd.search', 'kbd.tabs', 'kbd.toggle', 'kbd.edit', 'kbd.priority',
    'kbd.select', 'kbd.delete', 'kbd.esc',
  ]
  for (const key of required) {
    assert.equal(typeof dict.en[key], 'string', 'missing en key ' + key)
    assert.equal(typeof dict.zh[key], 'string', 'missing zh key ' + key)
  }
})

test('the priority flag, batch bar, week strip, shortcuts, and alerts are wired', () => {
  assert.match(source, /renderPriorityToggle/)
  assert.match(source, /nextPriorityOf/)
  assert.match(source, /dsh-plan-prio-q1/)
  assert.match(source, /QuadrantGlyph/)
  assert.match(source, /dsh-plan-prio-pop/)
  assert.match(source, /prioPick/)
  assert.match(source, /action: 'complete', ids/)
  assert.match(source, /action: 'removeMany'/)
  assert.match(source, /action: 'postponeMany'/)
  assert.match(source, /dsh-plan-batch/)
  assert.match(source, /dsh-plan-week-day/)
  assert.match(source, /dsh-plan-sel/)
  assert.match(source, /onPanelKeyDown/)
  assert.match(source, /'data-kbd-id'/)
  assert.match(source, /Notification\.requestPermission/)
  assert.match(source, /dsh-plan-notice/)
  assert.match(source, /dsh-plan-kbd-help/)
})

test('the shortcuts answer right after a click, and the keys survive Caps Lock, IME, and a stale button focus', () => {
  // The panel root takes focus by click or by code, never by Tab; opening it
  // brings focus over unless a text field (the chat composer) holds it.
  assert.match(source, /'data-testid': 'plan-panel',\s*tabIndex: -1,\s*ref: rootRef,\s*onKeyDown: onPanelKeyDown/)
  assert.match(source, /const editable = active !== null && active instanceof HTMLElement/)
  assert.match(source, /if \(!editable\) root\.focus\(\{ preventScroll: true \}\)/)
  // Every row kind (list row, timeline row, plan card, quadrant row, pinned
  // row) takes focus by mouse, and a mouse-down makes it the keyboard cursor.
  assert.match(source, /const rowProps = \(id\) => \(\{ tabIndex: -1, onMouseDown: \(\) => setKbdId\(id\) \}\)/)
  assert.equal((source.match(/\.\.\.rowProps\(/g) ?? []).length, 5)
  // The clicked row is the only keyboard cursor: no key moves it (the arrow
  // keys keep their native scrolling), and it resets per tab so a key pressed
  // in another tab never touches an invisible row.
  assert.doesNotMatch(source, /moveKbd/)
  assert.doesNotMatch(source, /if \(key === 'ArrowDown' \|\| key === 'j'\)|if \(key === 'ArrowUp' \|\| key === 'k'\)/)
  assert.match(source, /React\.useEffect\(\(\) => \{ setKbdId\(null\); \}, \[tab\]\)/)
  // "Select all visible" (A) is gone as a key; the batch bar keeps its button.
  assert.doesNotMatch(source, /key === 'a' \|\| key === 'A'/)
  assert.match(source, /onClick: selectAllVisible \}, t\('batch\.select\.all'\)/)
  // An IME composition never fires a shortcut, and letters follow the physical
  // key: Caps Lock leaves j as j, Shift alone picks the uppercase variant.
  assert.match(source, /event\.nativeEvent\.isComposing === true \|\| event\.keyCode === 229/)
  assert.match(source, /\? \(event\.shiftKey \? raw\.toUpperCase\(\) : raw\.toLowerCase\(\)\) : raw/)
  // Ctrl/Cmd+Z restores what the undo bar holds, through the undoRestore its button uses.
  assert.match(source, /\(event\.key === 'z' \|\| event\.key === 'Z'\)\) \{\s*event\.preventDefault\(\);\s*undoRestore\(\);/)
  assert.match(source, /className: 'dsh-plan-undo-btn',\s*onClick: undoRestore/)
  // The help popover is grouped and splits every chord into keycaps.
  assert.match(source, /const KBD_HELP_GROUPS = \[/)
  assert.match(source, /combo\.split\('\+'\)\.map\(\(cap\) => h\('kbd', \{ key: cap \}/)
  assert.match(source, /cap === 'Ctrl' && IS_MAC \? '⌘' : cap/)
  const { dict } = captureLocale()
  for (const key of ['kbd.undo', 'kbd.group.nav', 'kbd.group.actions', 'kbd.group.select']) {
    assert.equal(typeof dict.en[key], 'string', 'en has ' + key)
    assert.equal(typeof dict.zh[key], 'string', 'zh has ' + key)
  }
  // The retired shortcuts ("move focus", "select all visible") are gone from the help and the dictionaries.
  assert.doesNotMatch(source, /kbd\.move|kbd\.all\b/)
})

test('"N, Esc, then 1-5 are dead": focus that leaves with a removed dialog or button comes back to the panel', () => {
  // The composer's input is autofocused, so Esc removes the element that held
  // focus; the browser then focuses nothing and no key reaches the panel. The
  // panel tracks whether focus lives inside it and, after every commit, brings
  // the focus back when it was lost to a removal.
  assert.match(source, /const focusInsideRef = React\.useRef\(false\);/)
  assert.match(source, /root\.addEventListener\('focusin', onFocusIn\);\s*root\.addEventListener\('focusout', onFocusOut\);/)
  // A move to an element outside (the chat) is deliberate; relatedTarget null
  // is a removal unless the element is still connected once the task is over.
  assert.match(source, /if \(next !== null\) \{\s*if \(!root\.contains\(next\)\) focusInsideRef\.current = false;\s*return;\s*\}/)
  assert.match(source, /queueMicrotask\(\(\) => \{ if \(leaving\.isConnected\) focusInsideRef\.current = false; \}\)/)
  // The restore runs after every commit (no dependency list) and only when the
  // browser has dropped the focus onto the body.
  assert.match(source, /React\.useEffect\(\(\) => \{\s*const root = rootRef\.current;\s*if \(root === null \|\| !focusInsideRef\.current \|\| document\.activeElement !== document\.body\) return;\s*root\.focus\(\{ preventScroll: true \}\);\s*\}\);/)
  // The composer's input is what holds the focus when N opens it.
  assert.match(source, /'data-testid': 'plan-smart-input',\s*onChange[\s\S]{0,400}onEscape\(\)/)
})

test('the quick-capture window has no list cursor either: outside the input only V and Esc act', () => {
  const quick = fs.readFileSync(fileURLToPath(new URL('../quick/quick.js', import.meta.url)), 'utf8')
  assert.doesNotMatch(quick, /kbdId|kbdRows|ArrowDown/)
  // Input fields keep their keys; the guard covers inputs as well as textareas and buttons.
  assert.match(quick, /event\.target instanceof HTMLTextAreaElement \|\| event\.target instanceof HTMLInputElement \|\| event\.target instanceof HTMLButtonElement/)
  assert.match(quick, /if \(event\.key === 'v' \|\| event\.key === 'V'\) \{\s*event\.preventDefault\(\)\s*setLayout\(state\.layout === 'quad' \? 'timeline' : 'quad'\)\s*\} else if \(event\.key === 'Escape'\) \{\s*hideWindow\(\)\s*\}/)
})

test('the smart input parses #tag tokens', () => {
  const { parseSmartInput } = loadHelpers()
  const plain = parseSmartInput('复习 GC', [], Date.now())
  assert.equal(plain.tags, null)
  const tagged = parseSmartInput('复习 GC #面试 #学习 #面试', [], Date.now())
  sameJson(tagged.tags, ['面试', '学习'])
  assert.equal(tagged.text, '复习 GC')
  // A # inside a word never matches.
  const inner = parseSmartInput('看 issue#123 的评论', [], Date.now())
  assert.equal(inner.tags, null)
  assert.equal(inner.text, '看 issue#123 的评论')
})

test('parseImportText builds plans and smart-parsed items from markdown', () => {
  const { parseImportText } = loadHelpers()
  const md = [
    '# 14 天冲刺，截止 12/26',
    '- [ ] 明天 21:00-21:30 复盘，每天 #面试',
    '- [x] 已完成的一条',
    '普通行被忽略',
    '## 第二个计划',
    '- 无日期的一条 p1',
  ].join('\n')
  const parsed = parseImportText(md, [], Date.now())
  assert.equal(parsed.kind, 'md')
  assert.equal(parsed.plans.length, 2)
  assert.equal(parsed.plans[0].title, '14 天冲刺')
  assert.ok(parsed.plans[0].deadline > 0)
  assert.equal(parsed.items.length, 3)
  assert.equal(parsed.items[0].text, '复盘')
  assert.equal(parsed.items[0].planIndex, 0)
  assert.equal(parsed.items[0].repeat.freq, 'daily')
  sameJson(parsed.items[0].tags, ['面试'])
  assert.equal(parsed.items[1].done, true)
  assert.equal(parsed.items[2].planIndex, 1)
  assert.equal(parsed.items[2].priority, 'q1')
  // JSON detection hands the backup over as-is.
  const json = parseImportText('{"version":7,"plans":[],"todos":[{"id":"t","text":"x"}]}', [], Date.now())
  assert.equal(json.kind, 'json')
  assert.equal(json.todos.length, 1)
})

test('weekStats counts this week and the day streak', () => {
  const { weekStats, headingStats, ledgerOf } = loadHelpers()
  const now = Date.now()
  const day = 24 * 3600 * 1000
  const mk = (doneAt) => ({ done: true, doneAt })
  // Two today: this week counts them whatever weekday it is.
  assert.equal(weekStats([mk(now), mk(now - 1000)], [], now).weekCount, 2)
  // Today plus yesterday: a two-day streak.
  assert.equal(weekStats([mk(now), mk(now - day)], [], now).streak, 2)
  // Nothing done: zeros.
  sameJson(weekStats([], [], now), { weekCount: 0, streak: 0 })
  // The store's ledger wins over the todos' stamps; a day nothing was
  // scheduled on does not break the streak.
  const ledger = [{ kind: 'complete', todoId: 'a', at: now, firstDue: now }, { kind: 'skip', todoId: 's', at: now - day, firstDue: now - day }]
  assert.equal(weekStats([mk(now - 1000)], ledger, now).weekCount, 1)
  assert.equal(headingStats(ledger, now).streak, 1)
  assert.equal(headingStats([{ kind: 'complete', todoId: 'a', at: now }], now).streak, 1)
  assert.equal(ledgerOf([{ done: false }], []).length, 0)
})

test('the reminder helpers mirror the Host arithmetic and the dictionary carries the reminder keys', async () => {
  const { remindTriggerOf, nextReminderOf, remindOffsetLabel, upcomingReminders, REMIND_OFFSETS } = loadHelpers()
  const { remindTrigger, nextReminderAt, REMIND_OFFSETS: hostOffsets } = await import('../reminders.js')
  assert.deepEqual([...REMIND_OFFSETS], hostOffsets, 'the control offers the Host offsets')
  const now = Date.now()
  const hour = 3600 * 1000
  const todos = [
    { id: 'a', text: 'soon', done: false, due: now + 2 * hour, remind: { offsetMin: 30 } },
    { id: 'b', text: 'delivered', done: false, due: now + 2 * hour, remind: { offsetMin: 0 }, reminded: { due: now - hour } },
    { id: 'c', text: 'snoozed', done: false, due: now - hour, remind: { offsetMin: 0 }, reminded: { due: now - hour }, snoozeUntil: now + 10 * 60 * 1000, snoozeKind: 'due' },
    { id: 'd', text: 'done', done: true, due: now + hour, remind: { offsetMin: 0 } },
    { id: 'e', text: 'far', done: false, start: now + 30 * hour, remind: { offsetMin: 60 } },
    { id: 'f', text: 'plain', done: false, due: now + hour },
    { id: 'g', text: 'block', done: false, start: now + 3 * hour, due: now + 4 * hour, remind: { offsetMin: 0, at: 'both' }, reminded: { start: now + 3 * hour } },
    { id: 'h', text: 'block default', done: false, start: now + 5 * hour, due: now + 6 * hour, remind: { offsetMin: 0 } },
  ]
  for (const todo of todos) {
    assert.equal(remindTriggerOf(todo), remindTrigger(todo), 'trigger of ' + todo.id)
    assert.equal(nextReminderOf(todo, now), nextReminderAt(todo, now), 'next of ' + todo.id)
  }
  sameJson(upcomingReminders(todos, now).map(({ todo, kind }) => todo.id + ':' + kind), ['c:due', 'a:due', 'g:due', 'h:start'])
  sameJson(upcomingReminders(todos, now, 48).map(({ todo, kind }) => todo.id + ':' + kind), ['c:due', 'a:due', 'g:due', 'h:start', 'e:start'])
  const t = (key, values) => key + (values ? ':' + Object.values(values).join(',') : '')
  assert.equal(remindOffsetLabel(0, t), 'remind.at')
  assert.equal(remindOffsetLabel(10, t), 'remind.before:10')
  assert.equal(remindOffsetLabel(60, t), 'remind.before.hour')
  assert.equal(remindOffsetLabel(1440, t), 'remind.before.day')
  // freshReminders: a delivery is an anchor stamp that grew; first sight is history.
  const { freshReminders } = loadHelpers()
  const seen = new Map()
  const base = [{ id: 'a', done: false, remind: { offsetMin: 0 } }, { id: 'b', done: false, remind: { offsetMin: 0 }, reminded: { due: now - 2 * hour } }]
  sameJson(freshReminders(base, seen, now), [], 'nothing new on the first look, whatever stamps exist')
  sameJson([...seen.entries()].sort(), [['a', 0], ['b', now - 2 * hour]])
  const delivered = [
    { id: 'a', done: false, start: now - 1000, remind: { offsetMin: 0 }, reminded: { start: now - 1000 } },
    { id: 'b', done: false, remind: { offsetMin: 0 }, reminded: { due: now - 2 * hour } },
  ]
  sameJson(freshReminders(delivered, seen, now).map(({ todo, kind }) => todo.id + ':' + kind), ['a:start'], 'a stamp that grew just now is a delivery, naming its anchor; an old unchanged stamp is not')
  sameJson(freshReminders(delivered, seen, now), [], 'the same stamp is not delivered twice')
  const bothNow = [{ id: 'a', done: false, remind: { offsetMin: 0 }, reminded: { start: now - 1000, due: now - 500 } }]
  sameJson(freshReminders(bothNow, seen, now).map(({ todo, kind }) => todo.id + ':' + kind), ['a:due'], 'the newer anchor is the delivery')
  sameJson(freshReminders([], seen, now), [])
  assert.equal(seen.size, 0, 'todos that left the list are forgotten')
  const { dict } = captureLocale()
  for (const key of ['remind.label', 'remind.none', 'remind.anchor', 'remind.anchor.start', 'remind.anchor.due', 'remind.anchor.both',
    'remind.kind.start', 'remind.kind.due', 'remind.at', 'remind.before', 'remind.before.hour', 'remind.before.day',
    'remind.badge', 'remind.fired', 'remind.snoozed', 'remind.snooze', 'remind.digest', 'remind.upcoming',
    'remind.upcoming.none', 'remind.upcoming.hint', 'remind.companion.ready', 'remind.companion.missing', 'remind.companion.refused', 'remind.browser.enable']) {
    assert.equal(typeof dict.en[key], 'string', 'missing en key ' + key)
    assert.equal(typeof dict.zh[key], 'string', 'missing zh key ' + key)
  }
})

test('the 4.3 tags, pin, stats, calendar, and import keys exist in both dictionaries', () => {
  const { dict } = captureLocale()
  const required = [
    'tags.label', 'tags.placeholder', 'tags.none',
    'pin', 'pin.remove', 'pin.group',
    'stats.week', 'stats.streak',
    'tab.calendar', 'cal.prev', 'cal.next', 'cal.today', 'cal.more', 'cal.undated', 'cal.drop.hint',
    'import', 'import.placeholder', 'import.preview', 'import.json.merge', 'import.submit', 'import.empty', 'import.done',
    'kbd.pin',
  ]
  for (const key of required) {
    assert.equal(typeof dict.en[key], 'string', 'missing en key ' + key)
    assert.equal(typeof dict.zh[key], 'string', 'missing zh key ' + key)
  }
})

test('the pinned group, calendar, tags, import, and notes rendering are wired', () => {
  assert.match(source, /dsh-plan-pinned-row/)
  assert.match(source, /dropOnPinned/)
  assert.match(source, /togglePin/)
  assert.match(source, /dsh-plan-cal-grid/)
  assert.match(source, /calDropOnDay/)
  assert.match(source, /dsh-plan-cal-tray/)
  assert.match(source, /dsh-plan-tagchip/)
  assert.match(source, /parseImportText/)
  assert.match(source, /'data-testid': 'plan-import'/)
  assert.match(source, /renderNotesInline/)
  assert.match(source, /weekStats/)
  assert.match(source, /dsh-plan-stats/)
})

test('the Stats tab, its period navigation, the review sheet, and the 5 key are wired', () => {
  const { dict, reviewPoints } = { dict: captureLocale().dict, reviewPoints: loadHelpers().reviewPoints }
  const required = ['tab.stats', 'stats.period.week', 'stats.period.month', 'stats.period.year', 'stats.kpi.completed', 'stats.kpi.completionRate',
    'stats.trend.title', 'stats.streak.title', 'stats.quad.title', 'stats.hours.title', 'stats.health.title', 'stats.insights.label',
    'stats.insight.plan-behind', 'stats.needmore.title', 'stats.review', 'review.title', 'review.good', 'review.note', 'review.next', 'review.agent', 'kbd.stats']
  for (const key of required) {
    assert.equal(typeof dict.en[key], 'string', 'missing en key ' + key)
    assert.equal(typeof dict.zh[key], 'string', 'missing zh key ' + key)
  }
  assert.match(source, /dsh-plan-st-kpis/)
  assert.match(source, /'data-testid': 'plan-stats'/)
  assert.match(source, /'data-testid': 'plan-stats-link'/)
  assert.match(source, /'data-testid': 'plan-review-open'/)
  assert.match(source, /if \(key === '5'\) \{ event\.preventDefault\(\); setTab\('stats'\); return; \}/)
  assert.match(source, /api\/plan-assistant\/stats|replace\(\/items\$\/, 'stats'\)/)
  assert.match(source, /action: 'review\.seen'/)
  assert.match(source, /action: 'review\.agent'/)
  // The review's sentences follow the facts: a peak day, a behind plan, a carry-over.
  const stats = {
    trend: [{ key: '2026-12-14', count: 9 }, { key: '2026-12-15', count: 3 }],
    kpis: { completed: 12, lateCompleted: 2, carriedOver: 1, activeDays: 4, scheduledDays: 5, onTimeRate: { pct: 80 }, completionRate: { pct: 75 } },
    quadrants: { q1: 5, q2: 4, q3: 2, q4: 1, none: 0 },
    previous: null, streak: 2, planHealth: [{ status: 'behind', title: '冲刺' }], carryOver: { open: 3, overdue: 1 },
  }
  const points = reviewPoints(stats)
  sameJson(points.good.map((point) => point.key), ['review.good.peak', 'review.good.ontime'])
  assert.equal(points.note[0].key, 'review.note.behind')
  assert.equal(points.next[0].params.count, 3)
  const quiet = reviewPoints({ ...stats, planHealth: [], kpis: { ...stats.kpis, lateCompleted: 1 }, carryOver: { open: 0, overdue: 0 }, streak: 5 })
  sameJson(quiet.good.map((point) => point.key), ['review.good.peak', 'review.good.streak'])
  assert.equal(quiet.note[0].key, 'review.note.none')
  assert.equal(quiet.next[0].key, 'review.next.none')
})

test('the year view is wired: the 53-week grid, monthly bars, keyboard roaming, and the year insights', () => {
  const { dict } = captureLocale()
  const { heatLevelOf } = loadHelpers()
  for (const key of ['stats.heat.title', 'stats.heat.tip', 'stats.heat.tip.today', 'stats.heat.grid', 'stats.heat.cell', 'stats.heat.level.4', 'stats.heat.summary', 'stats.heat.hint',
    'stats.months.title', 'stats.months.until', 'stats.streak.year.longest', 'stats.insight.steady-weekday', 'stats.insight.steady-weekday.act', 'stats.insight.gap-month', 'stats.insight.gap-month.act']) {
    assert.equal(typeof dict.en[key], 'string', 'missing en key ' + key)
    assert.equal(typeof dict.zh[key], 'string', 'missing zh key ' + key)
  }
  assert.match(source, /function YearHeatmap\(/)
  assert.match(source, /function MonthlyBars\(/)
  assert.match(source, /role: 'grid', 'aria-label': t\('stats\.heat\.grid'/)
  assert.match(source, /event\.key === 'PageUp'\) moveFocus/)
  assert.match(source, /event\.key === 'Enter'\) props\.onOpenDay\(activeKey\)/)
  assert.match(source, /action: 'review\.agent'/)
  // The panel's heat bins mirror the Host's.
  assert.deepEqual([0, 1, 2, 3, 6, 9, 10].map((count) => heatLevelOf(count, 'year')), [0, 1, 1, 2, 3, 3, 4])
  assert.deepEqual([0, 1, 3, 4, 8, 12].map((count) => heatLevelOf(count, 'month')), [0, 1, 1, 2, 3, 4])
})

test('the 4.5 layout, quadrant-board, and inbox keys exist in both dictionaries', () => {
  const { dict } = captureLocale()
  const required = [
    'layout.label', 'layout.timeline', 'layout.quadrant', 'kbd.layout',
    'quad.unsorted', 'quad.unsorted.hint', 'quad.count', 'quad.empty', 'quad.drop.hint',
    'quad.hint.q1', 'quad.hint.q2', 'quad.hint.q3', 'quad.hint.q4',
  ]
  for (const key of required) {
    assert.equal(typeof dict.en[key], 'string', 'missing en key ' + key)
    assert.equal(typeof dict.zh[key], 'string', 'missing zh key ' + key)
  }
})

test('the smart input reads 内容： as the content prefix', () => {
  const { parseSmartInput } = loadHelpers()
  const parsed = parseSmartInput('复盘 内容：重点看并发标记的正确性', [], Date.now())
  assert.equal(parsed.text, '复盘')
  assert.equal(parsed.notes, '重点看并发标记的正确性')
  // 备注： keeps working as the same prefix.
  const legacy = parseSmartInput('复盘 备注：旧写法', [], Date.now())
  assert.equal(legacy.notes, '旧写法')
})

test('the title/content split and hover tooltip are wired', () => {
  assert.match(source, /MAX_TITLE = 20/)
  assert.match(source, /maxLength: MAX_TITLE/)
  assert.match(source, /titleOver/)
  assert.match(source, /dsh-plan-tip/)
  assert.match(source, /showTip/)
  assert.match(source, /hoverTip/)
  assert.match(source, /pointer-events: none/)
  // The row text renders as a single-line headline now.
  assert.match(source, /text-overflow: ellipsis;\s*\n\s*white-space: nowrap/)
  assert.doesNotMatch(source, /white-space: pre-wrap;\s*\n\s*color: var\(--dsw-alias-label-primary\);\s*\n\s*font: inherit;\s*\n\s*cursor: pointer;/)
})

test('the Today layout toggle and quadrant board are wired', () => {
  assert.match(source, /todayLayout/)
  assert.match(source, /switchLayout/)
  assert.match(source, /'dsh.plan-assistant\.layout'/)
  assert.match(source, /dsh-plan-viewtoggle/)
  assert.match(source, /dsh-plan-matrix/)
  assert.match(source, /dsh-plan-axis-x/)
  assert.match(source, /dsh-plan-axis-y/)
  assert.match(source, /dsh-plan-inbox/)
  assert.match(source, /dsh-plan-quad-over/)
  assert.match(source, /quadDropOn/)
  assert.match(source, /renderQuadRow/)
  assert.match(source, /quadBuckets/)
})

test('the overdue triage folds to one row behind its heading toggle', () => {
  const { dict } = captureLocale()
  for (const key of ['overdue.more', 'overdue.expand', 'overdue.collapse']) {
    assert.equal(typeof dict.en[key], 'string', 'missing en key ' + key)
    assert.equal(typeof dict.zh[key], 'string', 'missing zh key ' + key)
  }
  assert.match(dict.en['overdue.more'], /\{count\}/)
  assert.match(dict.zh['overdue.more'], /\{count\}/)
  // Folded by default; the heading is a real toggle with its expanded state and the list it controls.
  assert.match(source, /const \[overdueOpen, setOverdueOpen\] = React\.useState\(false\)/)
  assert.match(source, /className: 'dsh-plan-group dsh-plan-group-overdue dsh-plan-overdue-toggle'/)
  assert.match(source, /'aria-expanded': overdueOpen/)
  assert.match(source, /'aria-controls': 'plan-overdue-list'/)
  assert.match(source, /id: 'plan-overdue-list'/)
  // Collapsed: only the first overdue row renders and the heading counts the hidden ones; opened: all of them.
  assert.match(source, /\(overdueOpen \? overdueTodos : overdueTodos\.slice\(0, 1\)\)\.map\(\(item\) => renderTodoRow\(item, true\)\)/)
  assert.match(source, /!overdueOpen && overdueTodos\.length > 1\s*\?\s*h\('span', \{ className: 'dsh-plan-overdue-more' \}, t\('overdue\.more', \{ count: overdueTodos\.length - 1 \}\)\)/)
  // Keyboard navigation and select-all address only the rows on screen.
  assert.match(source, /\.\.\.\(overdueOpen \? overdueTodos : overdueTodos\.slice\(0, 1\)\), \.\.\.open, \.\.\.\(doneOpen \? dayDone : \[\]\)/)
  // The chevron turns when open, like the done fold's.
  assert.match(source, /\.dsh-plan-overdue-toggle\[aria-expanded='true'\] svg \{ transform: rotate\(90deg\); \}/)
})

test('the quadrant layout folds the unsorted inbox to one row behind its heading', () => {
  const { dict } = captureLocale()
  for (const key of ['quad.unsorted.expand', 'quad.unsorted.collapse']) {
    assert.equal(typeof dict.en[key], 'string', 'missing en key ' + key)
    assert.equal(typeof dict.zh[key], 'string', 'missing zh key ' + key)
  }
  // Folded by default; the heading is the toggle and controls the list.
  assert.match(source, /const \[unsortedOpen, setUnsortedOpen\] = React\.useState\(false\)/)
  assert.match(source, /className: 'dsh-plan-inbox-head dsh-plan-inbox-toggle'/)
  assert.match(source, /'aria-expanded': unsortedOpen/)
  assert.match(source, /'aria-controls': 'plan-inbox-list'/)
  assert.match(source, /id: 'plan-inbox-list'/)
  // Collapsed: the first unsorted row renders and "N more" stands in for the drag hint; opened: all rows and the hint.
  assert.match(source, /\(unsortedOpen \? quadBuckets\.unsorted : quadBuckets\.unsorted\.slice\(0, 1\)\)\.map\(renderQuadRow\)/)
  assert.match(source, /!unsortedOpen && quadBuckets\.unsorted\.length > 1\s*\?\s*h\('span', \{ className: 'dsh-plan-inbox-more' \}, t\('overdue\.more', \{ count: quadBuckets\.unsorted\.length - 1 \}\)\)/)
  // A drop onto the inbox opens it, so the row that just landed is not hidden by the fold.
  assert.match(source, /onDrop: \(event\) => \{ event\.preventDefault\(\); setUnsortedOpen\(true\); quadDropOn\('unsorted'\); \}/)
  // Keyboard navigation and select-all skip the folded-away rows, in the quadrant layout only.
  assert.match(source, /todayLayout === 'quadrant' && !unsortedOpen\s*\?\s*dayOpen\.filter\(\(todo\) => !isUnsorted\(todo\) \|\| todo === firstUnsorted\)/)
  assert.match(source, /\.dsh-plan-inbox-toggle\[aria-expanded='true'\] svg \{ transform: rotate\(90deg\); \}/)
})

test('the quadrant palette is warm-ladder with a green q4 and gray unsorted', () => {
  // The four quadrant colors live as panel variables, light-dark aware.
  assert.match(source, /--plan-q1: light-dark\(#d5484f, #ff8585\)/)
  assert.match(source, /--plan-q2: light-dark\(#9a6700, #e3b341\)/)
  assert.match(source, /--plan-q3: light-dark\(#4176e6, #7aaaff\)/)
  assert.match(source, /--plan-q4: light-dark\(#1a7f37, #3fb950\)/)
  // Every surface reads the variables — no stray token colors on quadrants.
  assert.match(source, /\.dsh-plan-prio-q1 \{ color: var\(--plan-q1\); \}/)
  assert.match(source, /\.dsh-plan-quad-q1 \{ --quad-c: var\(--plan-q1\); \}/)
  assert.match(source, /\.dsh-plan-cal-chip-q4 \.dsh-plan-cal-dot \{ background: var\(--plan-q4\); \}/)
  // The unsorted inbox carries the gray identity dot.
  assert.match(source, /dsh-plan-inbox-dot/)
  assert.doesNotMatch(source, /\.dsh-plan-prio-q2 \{ color: var\(--dsw-alias-brand-primary\); \}/)
  assert.doesNotMatch(source, /\.dsh-plan-prio-q4 \{ color: var\(--dsw-alias-label-tertiary/)
})

test('the plan-deletion confirmation offers all / plan only / cancel', () => {
  const { dict } = captureLocale()
  const keys = ['plan.remove.title', 'plan.remove.body', 'plan.remove.body.empty', 'plan.remove.all',
    'plan.remove.keep', 'plan.remove.cancel', 'plan.remove.trash.hint']
  for (const key of keys) {
    assert.equal(typeof dict.en[key], 'string', 'en has ' + key)
    assert.equal(typeof dict.zh[key], 'string', 'zh has ' + key)
  }
  assert.match(dict.zh['plan.remove.keep'], /仅删除计划/)
  assert.match(dict.zh['plan.remove.all'], /删除全部/)
  // The remove control asks first; the dialog runs the chosen mode with cascade.
  assert.match(source, /const removePlan = \(id\) => \{\s*hideTip\(\);\s*setPlanRemoveAsk\(\{ id \}\);/)
  assert.doesNotMatch(source, /const removePlan = \(id\) => \{\s*void runPlan/)
  assert.match(source, /role: 'alertdialog'/)
  assert.match(source, /className: 'dsh-plan-confirm'/)
  assert.match(source, /'data-testid': 'plan-remove-all'/)
  assert.match(source, /'data-testid': 'plan-remove-keep'/)
  assert.match(source, /'data-testid': 'plan-remove-cancel'/)
  assert.match(source, /apiPost\(\{ action: 'removePlan', id: ask\.id, cascade \}\)/)
  // "Delete all" only appears when the plan holds todos; cancel holds focus.
  assert.match(source, /stepCount > 0 \? h\('button', \{\s*type: 'button',\s*className: 'dsh-plan-confirm-btn dsh-plan-confirm-danger'/)
  assert.match(source, /className: 'dsh-plan-confirm-btn',\s*autoFocus: true/)
  // The dialog swallows shortcuts and closes on Escape.
  assert.match(source, /if \(planRemoveAsk !== null\) \{ setPlanRemoveAsk\(null\); return; \}/)
  assert.match(source, /prioPick !== null \|\| planRemoveAsk !== null \|\| review !== null \|\| methodOpen\) return;/)
  // The undo bar restores a plan before its cascaded steps, one request at a time.
  assert.match(source, /ids: \[plan\.id, \.\.\.stepIds\], title/)
  assert.match(source, /chain\.then\(\(\) => restoreItem\(one\)\)/)
})

test('the plan-generator keys exist in both dictionaries', () => {
  const dictionaries = captureLocale().dict
  for (const key of ['gen.goal.placeholder', 'gen.start', 'gen.banner.title', 'gen.stage.parsing', 'gen.stage.preview', 'gen.wizard.title',
    'gen.understand.start', 'gen.research.skip', 'gen.decide.submit', 'gen.decide.recommended', 'gen.preview.write', 'gen.preview.risks',
    'gen.preview.dod', 'gen.write.title', 'gen.failed.retry', 'gen.cancelled.title', 'gen.banner.copy']) {
    assert.ok(dictionaries.en[key] !== undefined, 'en lacks ' + key)
    assert.ok(dictionaries.zh[key] !== undefined, 'zh lacks ' + key)
  }
  assert.match(dictionaries.zh['gen.wizard.step'], /\{n\}/)
  assert.match(dictionaries.en['gen.preview.write'], /\{count\}/)
})

test('the goal bar, banner, wizard, and generator actions are wired', () => {
  assert.match(source, /function GoalBar/)
  assert.match(source, /function GenBanner/)
  assert.match(source, /function GeneratorWizard/)
  assert.match(source, /function UnderstandStep/)
  assert.match(source, /function ResearchStep/)
  assert.match(source, /function DecideStep/)
  assert.match(source, /function PreviewStep/)
  assert.match(source, /'data-testid': 'plan-goal'/)
  assert.match(source, /'data-testid': 'plan-gen-banner'/)
  assert.match(source, /'data-testid': 'plan-gen-wizard'/)
  assert.match(source, /'data-testid': 'plan-gen-preview'/)
  assert.match(source, /'data-testid': 'plan-gen-question'/)
  assert.match(source, /action: 'generation\.create'/)
  assert.match(source, /action: 'generation\.start'/)
  assert.match(source, /action: 'generation\.answer'/)
  assert.match(source, /action: 'generation\.confirm'/)
  assert.match(source, /action: 'generation\.cancel'/)
  assert.match(source, /action: 'generation\.prompt'/)
  // The panel commits the draft itself; the wizard never posts a plain add for a generation.
  assert.match(source, /const confirmGeneration = async \(id, edits\) =>/)
  assert.match(source, /if \(Array\.isArray\(body\.generations\)\) setGenerations\(body\.generations\)/)
})

test('the research step shows the generator activity with an elapsed clock', () => {
  const { dict } = captureLocale()
  for (const key of ['gen.activity.elapsed', 'gen.activity.starting', 'gen.activity.manual', 'gen.activity.think', 'gen.activity.tool',
    'gen.activity.running', 'gen.activity.done', 'gen.activity.failed', 'gen.activity.turnEnd', 'gen.activity.trail',
    'gen.research.expect', 'gen.research.slow']) {
    assert.equal(typeof dict.en[key], 'string', 'missing en key ' + key)
    assert.equal(typeof dict.zh[key], 'string', 'missing zh key ' + key)
  }
  assert.match(dict.zh['gen.research.slow'], /\{time\}/)
  assert.match(source, /function useElapsed\(from, active = true\)/)
  assert.match(source, /function activityLabel\(entry, t\)/)
  assert.match(source, /'data-testid': 'plan-gen-activity'/)
  // The quiet nudge: a minute without activity offers the skip beside the hint.
  assert.match(source, /slow: idle >= slowAfter/)
  assert.match(source, /useActivityClock\(record, record\.createdAt, 60\)/)
})

test('drafting is its own step once the research is complete, with the live stream count and the drafting clock', () => {
  const { dict } = captureLocale()
  for (const key of ['gen.drafting.title', 'gen.drafting.sub', 'gen.drafting.basedOn', 'gen.drafting.generating', 'gen.drafting.starting',
    'gen.drafting.expect', 'gen.drafting.slow', 'gen.activity.chars']) {
    assert.equal(typeof dict.en[key], 'string', 'missing en key ' + key)
    assert.equal(typeof dict.zh[key], 'string', 'missing zh key ' + key)
  }
  assert.match(dict.zh['gen.drafting.slow'], /\{time\}/)
  assert.match(dict.en['gen.activity.chars'], /\{count\}/)
  assert.match(source, /function DraftingStep\(/)
  assert.match(source, /'data-testid': 'plan-gen-drafting'/)
  // The wizard shows the drafting step only once the record is `drafting`
  // (the generator's gen_ready); answered research is the next research round, not drafting.
  assert.match(source, /else if \(record\.status === 'drafting'\) \{/)
  assert.doesNotMatch(source, /generationAnswered/)
  assert.match(source, /function stageOf\(record\)/)
  // The drafting clock counts from the moment drafting began, falling back to the answer time.
  assert.match(source, /typeof record\.draftingAt === 'number' \? record\.draftingAt : typeof record\.answeredAt === 'number' \? record\.answeredAt : record\.createdAt/)
  // The preview (and the drafting that precedes it) sit on step 4, not 5.
  assert.match(source, /drafting: 3, preview: 3, committed: 4/)
})

test('the research and decision rounds are named in the wizard and match the store cap', () => {
  const { dict } = captureLocale()
  for (const key of ['gen.research.round', 'gen.research.decided', 'gen.decide.round', 'gen.decide.after', 'gen.rail.round']) {
    assert.equal(typeof dict.en[key], 'string', 'missing en key ' + key)
    assert.equal(typeof dict.zh[key], 'string', 'missing zh key ' + key)
  }
  for (const key of ['gen.research.round', 'gen.decide.round', 'gen.rail.round']) {
    assert.match(dict.en[key], /\{round\}/)
    assert.match(dict.zh[key], /\{round\}/)
  }
  assert.match(dict.zh['gen.decide.after'], /\{max\}/)
  // The research step names its round and the decisions it builds on; the decide step names its round and what follows.
  assert.match(source, /'data-testid': 'plan-gen-research', 'data-round': String\(round\)/)
  assert.match(source, /'data-testid': 'plan-gen-decided'/)
  assert.match(source, /t\('gen\.decide\.after', \{ max: GEN_MAX_ROUNDS \}\)/)
  assert.match(source, /t\('gen\.decide\.round', \{ round \}\)/)
  const { researchRoundOf, generationPicks, GEN_MAX_ROUNDS } = loadHelpers()
  assert.equal(GEN_MAX_ROUNDS, MAX_ASK_ROUNDS)
  // Research round 1 before any question; one more after each answered round.
  assert.equal(researchRoundOf({ status: 'researching' }), 1)
  assert.equal(researchRoundOf({ status: 'researching', askRound: 1 }), 2)
  assert.equal(researchRoundOf({ status: 'asking', askRound: 3 }), 4)
  // The picks: finished rounds first, then the questions answered so far.
  sameJson(generationPicks({ decisions: [{ text: 'A?', label: 'a' }], questions: [{ text: 'B?', answer: 'b', options: [{ id: 'b', label: 'b!' }] }] }), [{ text: 'A?', label: 'a' }, { text: 'B?', label: 'b!' }])
  sameJson(generationPicks({ decisions: [], questions: [{ text: 'B?', options: [{ id: 'b', label: 'b!' }] }] }), [])
  sameJson(generationPicks(undefined), [])
})

test('the Understand step styles its field chips under their own class names', () => {
  // `.dsh-plan-field` is the add form's column field: a wizard rule on that
  // class once leaked a fixed height, a border and a row gap into the form.
  const chipRule = source.match(/^\.dsh-plan-fieldchip \{.*$/m)
  assert.ok(chipRule !== null, 'the field chip rule exists')
  assert.match(chipRule[0], /display: flex; align-items: center/)
  assert.doesNotMatch(source, /^\.dsh-plan-field \{ display: inline-flex/m)
  assert.match(source, /className: 'dsh-plan-fieldchip' \+/)
  // The overlay is the size container and the inner wrapper turns into a
  // column on a narrow panel; an element cannot query its own width.
  assert.match(source, /\.dsh-plan-wiz \{[^}]*container-type: inline-size/)
  assert.match(source, /className: 'dsh-plan-wiz-inner'/)
  assert.match(source, /@container \(max-width: 719px\) \{\s*\.dsh-plan-wiz-inner \{ flex-direction: column; \}/)
})

test('groupSchedule and draftSummary honor removed steps and moved blocks', () => {
  const { groupSchedule, draftSummary, budgetHours } = loadHelpers()
  const day = new Date()
  day.setHours(9, 0, 0, 0)
  const record = {
    parsed: { deadline: day.getTime() + 5 * 86400000 },
    draft: { title: 'T', steps: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }, { id: 'c', text: 'C' }], risks: [], dod: [] },
    schedule: [
      { id: 'a', start: day.getTime(), due: day.getTime() + 3600000 },
      { id: 'b', start: day.getTime() + 3600000, due: day.getTime() + 7200000 },
      { id: 'c', start: day.getTime() + 86400000, due: day.getTime() + 86400000 + 3600000 },
    ],
    summary: { days: 2, bufferDays: 4 },
  }
  assert.equal(groupSchedule(record).length, 2)
  assert.equal(groupSchedule(record).at(0).blocks.length, 2)
  const edits = { removed: new Set(['b']), time: { c: { start: day.getTime() + 7200000, due: day.getTime() + 3 * 3600000 } }, order: [] }
  const edited = groupSchedule(record, edits)
  assert.equal(edited.length, 1)
  sameJson(edited[0].blocks.map((block) => block.step.id), ['a', 'c'])
  const summary = draftSummary(record, edits)
  assert.equal(summary.steps, 2)
  assert.equal(summary.days, 1)
  assert.equal(summary.bufferDays, 5)
  assert.equal(summary.over, false)
  assert.equal(budgetHours(360), '6')
  assert.equal(budgetHours(150), '2.5')
})

test('manual-mode records hand the panel the right prompt for their stage', () => {
  const { manualPromptStage } = loadHelpers()
  // Session mode never needs a pasted prompt.
  assert.equal(manualPromptStage({ mode: 'session', sessionId: 's', facts: [], questions: [] }), null)
  assert.equal(manualPromptStage({ mode: 'session', sessionId: 's' }, 'skip'), null)
  assert.equal(manualPromptStage(undefined), null)
  // A fresh manual record: the opening generator prompt, for both intents.
  const fresh = { mode: 'manual', facts: [], questions: [] }
  assert.equal(manualPromptStage(fresh), 'generator')
  assert.equal(manualPromptStage(fresh, 'skip'), 'generator')
  // A conversation is working but nothing is answered: nothing to copy, skip is a message to it.
  const started = { mode: 'manual', facts: [{ id: 'f1', text: 'x', kind: 'ok' }], questions: [] }
  assert.equal(manualPromptStage(started), null)
  assert.equal(manualPromptStage(started, 'skip'), 'skip')
  const asked = { mode: 'manual', facts: [], questions: [{ id: 'q', text: 'Q', options: [{ id: 'a', label: 'A', recommended: true }] }] }
  assert.equal(manualPromptStage(asked), null)
  assert.equal(manualPromptStage(asked, 'skip'), 'skip')
  // Answered: the follow-up prompt goes back into the same conversation.
  const answered = { mode: 'manual', facts: [], questions: [{ id: 'q', text: 'Q', answer: 'a', options: [{ id: 'a', label: 'A', recommended: true }] }] }
  assert.equal(manualPromptStage(answered), 'answers')
  assert.equal(manualPromptStage(answered, 'skip'), 'skip')
  // The manual-mode keys exist in both dictionaries, and the panel shows the launch reason.
  const dictionaries = captureLocale().dict
  for (const key of ['gen.manual.launchFailed', 'gen.manual.started', 'gen.manual.answered', 'gen.manual.copy.answers', 'gen.manual.notice.answers', 'gen.manual.notice.skip']) {
    assert.ok(dictionaries.en[key] !== undefined, 'en lacks ' + key)
    assert.ok(dictionaries.zh[key] !== undefined, 'zh lacks ' + key)
  }
  assert.match(dictionaries.en['gen.manual.launchFailed'], /\{reason\}/)
  assert.match(dictionaries.zh['gen.manual.launchFailed'], /\{reason\}/)
  assert.match(source, /record\.launchError !== undefined/)
  assert.match(source, /'data-testid': 'plan-gen-manual'/)
})
