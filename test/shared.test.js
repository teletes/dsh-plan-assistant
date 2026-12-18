/**
 * shared.js must stay equal to the panel's own copy of the parser and the
 * Today slice: the quick page renders through shared.js while the panel
 * renders through client.js, and the two must group and parse the same way.
 * The panel's helpers are loaded from client.js's `__test` export inside the
 * same vm sandbox client.test.js uses.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { parseSmartInput, parseSmartPlanInput, resolveTimes, fieldChipsOf, todayModel, rowFlags, clockChip, headingStats, periodRange, shiftAnchor } from '../shared.js'

const source = fs.readFileSync(fileURLToPath(new URL('../client.js', import.meta.url)), 'utf8')

/** The panel's pure helpers, loaded exactly as client.test.js loads them. */
function panelHelpers() {
  let definition = null
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load(def) { definition = def } } },
    Intl, TextEncoder, TextDecoder, URL, URLSearchParams, Blob: class Blob {},
  }, { filename: 'client.js' })
  const react = { createElement: () => null }
  const mod = definition.factory((id) => {
    if (id === 'react') return react
    throw new Error('unexpected require: ' + id)
  })
  return mod.__test
}

/** Normalize a sandbox-built object for strict comparison. */
const json = (value) => JSON.parse(JSON.stringify(value))

/** A translate stub that shows key and params, identical for both sides. */
const stub = (key, params) => key + (params === undefined ? '' : JSON.stringify(params))

const TODAY = new Date(2026, 11, 15).getTime()
const PLANS = [{ id: 'p1', title: '面试计划' }]
const LINES = [
  '回复评审意见 明天 10:00 p1 #工作',
  '每天 21:00-21:30 复盘，直到 2026-12-26，内容：重点看GC',
  '准备明天的面试',
  '下周三 下午3点半 整理笔记',
  '每周一三五 早上8点 跑步',
  '每周一三五早上8点 跑步 重要且紧急',
  '12/25 买礼物 挂到 面试计划',
  '重要 紧急 写周报',
  '每3天 复习 !2',
  'x',
  '   ',
  '后天晚上9点到9点半 看书',
]

test('shared.js parses natural-language lines exactly like the panel', () => {
  const panel = panelHelpers()
  for (const line of LINES) {
    assert.deepEqual(json(parseSmartInput(line, PLANS, TODAY)), json(panel.parseSmartInput(line, PLANS, TODAY)), line)
  }
  assert.deepEqual(json(parseSmartPlanInput('14天冲刺，截止12月26号', TODAY)), json(panel.parseSmartPlanInput('14天冲刺，截止12月26号', TODAY)))
  assert.deepEqual(json(resolveTimes('2026-12-15', '21:00', '21:30')), json(panel.resolveTimes('2026-12-15', '21:00', '21:30')))
  const parsed = parseSmartInput(LINES[0], PLANS, TODAY)
  assert.deepEqual(json(fieldChipsOf(parsed, TODAY, stub)), json(panel.fieldChipsOf(parsed, TODAY, stub)))
})

test('parseSmartInput fills the fields the quick page submits', () => {
  const parsed = parseSmartInput(LINES[0], PLANS, TODAY)
  assert.equal(parsed.text, '回复评审意见')
  assert.equal(parsed.date, '2026-12-16')
  assert.equal(parsed.start, '10:00', 'a bare clock is the start time')
  assert.equal(parsed.end, null)
  assert.equal(parsed.priority, 'q1')
  assert.deepEqual(parsed.tags, ['工作'])
  const recurring = parseSmartInput(LINES[1], PLANS, TODAY)
  assert.deepEqual(recurring.repeat, { freq: 'daily' })
  assert.equal(recurring.until, '2026-12-26')
  assert.equal(recurring.start, '21:00')
  assert.equal(recurring.end, '21:30')
  assert.equal(recurring.notes, '重点看GC')
})

test('todayModel groups the day like the panel: overdue, pinned, rows, done, next', () => {
  const now = new Date(2026, 11, 15, 10, 30).getTime()
  const at = (hour, minute, day = 15) => new Date(2026, 11, day, hour, minute).getTime()
  const todos = [
    { id: 'over', text: '逾期', due: at(18, 0, 14) },
    { id: 'over2', text: '逾期高优', due: at(9, 0), priority: 'q1' },
    { id: 'pin', text: '置顶', due: at(23, 59), pinned: true, order: 2 },
    { id: 'now', text: '进行中', start: at(10, 0), due: at(11, 30) },
    { id: 'next', text: '下一项', start: at(14, 0), due: at(15, 0) },
    { id: 'later', text: '晚上', due: at(21, 0) },
    { id: 'done', text: '已完成', start: at(9, 0), done: true },
    { id: 'undated', text: '无日期' },
    { id: 'tomorrow', text: '明天', due: at(9, 0, 16) },
  ]
  const model = todayModel(todos, now)
  assert.deepEqual(model.overdue.map((todo) => todo.id), ['over2', 'over'], 'high priority first, then oldest due')
  assert.deepEqual(model.pinned.map((todo) => todo.id), ['pin'])
  assert.deepEqual(model.rows.map((todo) => todo.id), ['now', 'next', 'later'], 'the slipped block left the day group for triage')
  assert.deepEqual(model.done.map((todo) => todo.id), ['done'])
  assert.equal(model.nextUpId, 'next')
  assert.deepEqual(rowFlags(todos[3], now, model.nextUpId), { isOverdue: false, inProgress: true, isNext: false })
  assert.deepEqual(rowFlags(todos[4], now, model.nextUpId), { isOverdue: false, inProgress: false, isNext: true })
  assert.equal(clockChip(todos[3], now), '10:00–11:30')
  assert.equal(clockChip(todos[5], now), '21:00')
  assert.equal(clockChip(todos[7], now), null)
})

test('the heading stats, period ranges, and anchors match the panel copy exactly', () => {
  const panel = panelHelpers()
  const now = new Date(2026, 11, 18, 12).getTime()
  const at = (day, hour = 11) => new Date(2026, 11, day, hour).getTime()
  const ledgers = [
    [],
    [{ kind: 'complete', todoId: 'a', at: at(18), firstDue: at(18) }],
    [{ kind: 'complete', todoId: 'a', at: at(14) }, { kind: 'complete', todoId: 'b', at: at(15) }, { kind: 'skip', todoId: 's', at: at(16), firstDue: at(16) }, { kind: 'complete', todoId: 'c', at: at(17) }],
    [{ kind: 'complete', todoId: 'a', at: at(14) }, { kind: 'complete', todoId: 'b', at: at(16) }],
  ]
  for (const ledger of ledgers) {
    assert.deepEqual(json(headingStats(ledger, now)), json(panel.headingStats(ledger, now)), JSON.stringify(ledger))
  }
  for (const period of ['week', 'month', 'year']) {
    for (const anchor of [now, new Date(2026, 11, 31, 12).getTime(), new Date(2024, 1, 29, 12).getTime()]) {
      assert.deepEqual(json(periodRange(period, anchor)), json(panel.periodRangeOf(period, anchor)), period + ' ' + anchor)
      for (const delta of [-1, 1, -3]) assert.equal(shiftAnchor(period, anchor, delta), panel.shiftAnchorOf(period, anchor, delta), period + ' ' + delta)
    }
  }
  // A skipped round still marks its day as scheduled, so the streak walk stops there.
  assert.equal(headingStats(ledgers[2], now).streak, 1)
  assert.equal(headingStats(ledgers[3], now).streak, 2)
  assert.equal(panel.isoWeekKey(now), '2026-W51')
})
