/**
 * Statistics tests (schema v12): the completion ledger's write points and
 * migration, the firstDue / postponeCount facts, and the pure computeStats
 * over synthetic ledgers — completion and on-time rates, the streak rules,
 * the small-sample rules, plan health, and the insights.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createStore, sanitizeCompletions, backfillCompletions, COMPLETIONS_MAX } from '../store.js'
import { computeStats, headingStats, periodRange, shiftAnchor, MIN_RECORDED_DAYS, heatLevelOf, addDays } from '../shared.js'

/** One fresh store in its own temp directory. */
function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-assistant-stats-'))
  return { dir, store: createStore(path.join(dir, 'plans.json'), path.join(dir, 'no-legacy.json')), file: path.join(dir, 'plans.json') }
}

/** Local time on a date, with optional clock. */
function at(day, hour = 10, minute = 0) {
  return new Date(2026, 11, day, hour, minute).getTime()
}

/** One synthetic completion entry: done at 11:00 on `day`, first due that evening unless overridden. */
function done(day, extra = {}) {
  return { id: 'c' + day + '-' + Math.random().toString(36).slice(2, 6), kind: 'complete', todoId: 't' + day + Math.random().toString(36).slice(2, 5), at: at(day, 11), firstDue: at(day, 23), ...extra }
}

/** Monday 2026-12-14 10:00 — the anchor every fixture week shares. */
const NOW = at(18, 12)

test('completions land in the ledger on every completion path and leave it on reopen', () => {
  const ctx = fresh()
  const a = ctx.store.addTodo('a', at(20))
  const b = ctx.store.addTodo('b', at(20))
  const plan = ctx.store.addPlan('p')
  const c = ctx.store.addTodo('c', at(20), plan.id)
  ctx.store.setDone(a.id, true)
  ctx.store.setDoneMany([b.id], true)
  ctx.store.toggle(c.id)
  assert.equal(ctx.store.listCompletions().length, 3)
  assert.ok(ctx.store.listCompletions().every((entry) => entry.kind === 'complete'))
  // The plan's checkbox completes its steps through the same path.
  ctx.store.setDone(c.id, false)
  assert.equal(ctx.store.listCompletions().length, 2)
  ctx.store.setPlanDone(plan.id, true)
  assert.equal(ctx.store.listCompletions().length, 3)
  // A reopened todo's entry is retracted; completing it again writes a new one.
  ctx.store.setPlanDone(plan.id, false)
  assert.equal(ctx.store.listCompletions().length, 2)
  ctx.store.toggle(c.id)
  assert.equal(ctx.store.listCompletions().length, 3)
  const disk = JSON.parse(fs.readFileSync(ctx.file, 'utf8'))
  assert.equal(disk.version, 12)
  assert.equal(disk.completions.length, 3)
  assert.deepEqual(disk.prefs, {})
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('the ledger survives clear-completed, removal, trash pruning, and restore', () => {
  const ctx = fresh()
  const todo = ctx.store.addTodo('gone soon', at(20), undefined, at(20, 9))
  ctx.store.setDone(todo.id, true)
  assert.equal(ctx.store.listCompletions().length, 1)
  ctx.store.clearCompleted()
  assert.equal(ctx.store.listTodos().length, 0)
  assert.equal(ctx.store.listCompletions().length, 1)
  // Restoring brings the todo back; its ledger entry was never touched.
  ctx.store.restore(todo.id)
  assert.equal(ctx.store.listTodos().length, 1)
  assert.equal(ctx.store.listCompletions().length, 1)
  ctx.store.remove(todo.id)
  ctx.store.emptyTrash()
  assert.equal(ctx.store.listCompletions().length, 1)
  const entry = ctx.store.listCompletions()[0]
  assert.equal(entry.text, 'gone soon')
  assert.equal(entry.start, at(20, 9))
  assert.equal(entry.due, at(20))
  assert.equal(entry.firstDue, at(20))
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('a skipped round is a ledger fact, and a recurring successor carries its own firstDue', () => {
  const ctx = fresh()
  const round = ctx.store.addTodo('daily', at(15, 21), undefined, undefined, undefined, { freq: 'daily' }, 'q2', ['habit'])
  ctx.store.skip(round.id)
  const entries = ctx.store.listCompletions()
  assert.equal(entries.length, 1)
  assert.equal(entries[0].kind, 'skip')
  assert.equal(entries[0].repeatFreq, 'daily')
  assert.equal(entries[0].priority, 'q2')
  assert.deepEqual(entries[0].tags, ['habit'])
  const successor = ctx.store.listTodos()[0]
  assert.equal(successor.firstDue, at(16, 21))
  assert.equal(successor.due, at(16, 21))
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('firstDue never moves: postponing counts, rescheduling keeps the first, clearing the due clears it', () => {
  const ctx = fresh()
  const todo = ctx.store.addTodo('first', at(20))
  assert.equal(todo.firstDue, at(20))
  assert.equal(todo.postponeCount, undefined)
  ctx.store.postpone(todo.id, 1)
  ctx.store.postpone(todo.id, 1)
  ctx.store.postpone([todo.id], -1)
  let current = ctx.store.listTodos()[0]
  assert.equal(current.due, at(21))
  assert.equal(current.firstDue, at(20))
  assert.equal(current.postponeCount, 3)
  ctx.store.reschedule(todo.id, at(24))
  current = ctx.store.listTodos()[0]
  assert.equal(current.firstDue, at(20))
  ctx.store.updateTodo(todo.id, { due: null })
  current = ctx.store.listTodos()[0]
  assert.equal(current.firstDue, undefined)
  ctx.store.updateTodo(todo.id, { due: at(25) })
  current = ctx.store.listTodos()[0]
  assert.equal(current.firstDue, at(25))
  // A todo that never had a due time gets its first through the edit.
  const undated = ctx.store.addTodo('undated')
  ctx.store.updateTodo(undated.id, { due: at(22) })
  assert.equal(ctx.store.listTodos().find((one) => one.id === undated.id).firstDue, at(22))
  // A completion snapshot keeps the first due time it had.
  ctx.store.setDone(todo.id, true)
  assert.equal(ctx.store.listCompletions()[0].firstDue, at(25))
  assert.equal(ctx.store.listCompletions()[0].postponeCount, 3)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('a pre-v12 file backfills its done todos (list and trash) into the ledger exactly once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-assistant-stats-'))
  const file = path.join(dir, 'plans.json')
  fs.writeFileSync(file, JSON.stringify({
    version: 11, rev: 4,
    plans: [],
    todos: [
      { id: 'done1', text: 'done in list', due: at(14), done: true, doneAt: at(14, 15), createdAt: 1 },
      { id: 'open', text: 'open', due: at(19), done: false, createdAt: 1 },
      { id: 'reopened', text: 'reopened', due: at(14), done: false, createdAt: 1 },
    ],
    // Deleted an hour ago: the trash keeps seven days against the real clock, so a fixed date would one day be pruned on load.
    trash: [
      { kind: 'todo', record: { id: 'done2', text: 'done in trash', due: at(13), done: true, doneAt: at(13, 9), createdAt: 1 }, deletedAt: Date.now() - 3600 * 1000 },
      { kind: 'todo', record: { id: 'open2', text: 'open in trash', due: at(13), done: false, createdAt: 1 }, deletedAt: Date.now() - 3600 * 1000 },
    ],
  }))
  const store = createStore(file, path.join(dir, 'no-legacy.json'))
  const ledger = store.listCompletions()
  assert.equal(ledger.length, 2)
  assert.deepEqual(ledger.map((entry) => entry.todoId), ['done2', 'done1'])
  assert.equal(ledger[0].firstDue, at(13))
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(disk.version, 12)
  assert.equal(disk.rev, 5)
  assert.equal(disk.completions.length, 2)
  // Opening the same file again adds nothing.
  const again = createStore(file, path.join(dir, 'no-legacy.json'))
  assert.equal(again.listCompletions().length, 2)
  assert.equal(again.listTodos().find((todo) => todo.id === 'open').firstDue, at(19))
  fs.rmSync(dir, { recursive: true, force: true })
})

test('backfillCompletions de-duplicates by todo and time, and the ledger prunes by age and count', () => {
  const todo = { id: 't', text: 'x', due: 5, firstDue: 5, done: true, doneAt: 9, createdAt: 1 }
  const one = backfillCompletions([], [todo], [])
  assert.equal(one.length, 1)
  assert.equal(backfillCompletions(one, [todo], [{ kind: 'todo', record: todo }]).length, 1)
  const old = at(1) - 4 * 365 * 24 * 60 * 60 * 1000
  assert.equal(sanitizeCompletions([{ kind: 'complete', todoId: 'o', at: old }]).length, 0)
  const many = Array.from({ length: COMPLETIONS_MAX + 5 }, (_, index) => ({ kind: 'complete', todoId: 't' + index, at: at(1) + index }))
  assert.equal(sanitizeCompletions(many).length, COMPLETIONS_MAX)
  assert.equal(sanitizeCompletions(many)[0].todoId, 't5')
})

test('periodRange and shiftAnchor walk Monday weeks, calendar months, and years', () => {
  assert.deepEqual(periodRange('week', NOW), { from: at(14, 0), to: at(21, 0) })
  assert.deepEqual(periodRange('month', NOW), { from: new Date(2026, 11, 1).getTime(), to: new Date(2027, 0, 1).getTime() })
  assert.deepEqual(periodRange('year', NOW), { from: new Date(2026, 0, 1).getTime(), to: new Date(2027, 0, 1).getTime() })
  assert.equal(shiftAnchor('week', NOW, -1), at(11, 12))
  assert.equal(shiftAnchor('month', new Date(2026, 11, 31, 12).getTime(), -1), new Date(2026, 10, 30, 12).getTime())
  assert.equal(shiftAnchor('year', new Date(2024, 1, 29, 12).getTime(), 1), new Date(2025, 1, 28, 12).getTime())
})

test('completion rate counts what was scheduled for the period, not what was created or caught up', () => {
  const completions = [
    done(15), done(15), done(16), done(17), // 4 scheduled this week, done
    done(16, { firstDue: at(10) }), // last week's task, caught up: not in this week's numerator
    done(17, { firstDue: undefined }), // undated: outside the denominator
  ]
  const todos = [
    { id: 'open1', text: 'open', firstDue: at(18), done: false },
    { id: 'gone', text: 'deleted unfinished', firstDue: at(17), done: false },
  ]
  const stats = computeStats({ plans: [], todos, completions }, { period: 'week', anchor: NOW, now: NOW })
  // Scheduled: 4 done + 2 open = 6 (the caught-up and undated ones are not scheduled this week).
  assert.equal(stats.kpis.completionRate.scheduled, 6)
  assert.equal(stats.kpis.completionRate.done, 4)
  assert.equal(stats.kpis.completionRate.pct, 67)
  assert.equal(stats.kpis.completed, 6)
  assert.equal(stats.kpis.carriedOver, 1)
  assert.equal(stats.recordedDays, 4)
  // Fewer than five scheduled tasks: no percentage.
  const few = computeStats({ plans: [], todos: [], completions: completions.slice(0, 2) }, { period: 'week', anchor: NOW, now: NOW })
  assert.equal(few.kpis.completionRate.scheduled, 2)
  assert.equal(few.kpis.completionRate.pct, undefined)
})

test('on-time rate, planned minutes, quadrants, tags, and hours come from the completion snapshots', () => {
  const completions = [
    done(15, { priority: 'q1', tags: ['功能', '发布'], planId: 'p1', start: at(15, 9), due: at(15, 10), firstDue: at(15, 23) }),
    done(16, { priority: 'q2', tags: [], planId: 'p1', start: at(16, 9), due: at(16, 18), firstDue: at(16, 10) }),
    done(17, { priority: undefined, firstDue: at(17, 9) }),
    done(17, { firstDue: undefined, start: at(17, 9), due: at(17, 9, 30) }),
  ]
  const todos = [{ id: 'x', text: 'x', firstDue: at(18), done: false, priority: 'q2' }]
  const plans = [{ id: 'p1', title: '生成器', done: false, createdAt: at(10) }]
  const stats = computeStats({ plans, todos, completions }, { period: 'week', anchor: NOW, now: NOW })
  // With a due time: three completions; two finished after their first due (16 and 17).
  assert.deepEqual(stats.kpis.onTimeRate, { onTime: 1, of: 3, pct: 33 })
  assert.equal(stats.kpis.lateCompleted, 2)
  // 1h + a block clamped to 16h (9h) + 0.5h = 10.5h = 630 minutes.
  assert.equal(stats.kpis.plannedMinutes, 60 + 9 * 60 + 30)
  assert.deepEqual(stats.quadrants, { q1: 1, q2: 1, q3: 0, q4: 0, none: 2 })
  assert.deepEqual(stats.tags, [{ key: '', count: 3 }, { key: '功能', count: 1 }, { key: '发布', count: 1 }])
  assert.deepEqual(stats.plans, [{ planId: 'p1', title: '生成器', count: 2 }, { planId: undefined, title: undefined, count: 2 }])
  assert.equal(stats.hours[5], 4)
  assert.equal(stats.trend.length, 7)
  assert.deepEqual(stats.trend.map((point) => point.count), [0, 1, 1, 2, 0, 0, 0])
})

test('the streak skips unscheduled days, survives an unfinished today, and breaks on a scheduled day without a completion', () => {
  // Mon 14 done, Tue 15 done, Wed 16 nothing scheduled, Thu 17 done, Fri 18 (today) nothing yet.
  const ledger = [done(14), done(15), done(17)]
  let todos = [{ id: 'o', text: 'o', firstDue: at(18), done: false }]
  let stats = computeStats({ plans: [], todos, completions: ledger }, { period: 'week', anchor: NOW, now: NOW })
  assert.equal(stats.streak, 3)
  // Thursday had a scheduled task but no completion: the streak ends at today's Thursday.
  todos = [...todos, { id: 'missed', text: 'm', firstDue: at(16), done: false }]
  stats = computeStats({ plans: [], todos, completions: ledger }, { period: 'week', anchor: NOW, now: NOW })
  assert.equal(stats.streak, 1)
  assert.equal(stats.longestStreak, 2)
  // Today with a completion counts; yesterday without one (and nothing scheduled) is skipped.
  stats = computeStats({ plans: [], todos: [], completions: [...ledger, done(18)] }, { period: 'week', anchor: NOW, now: at(18, 20) })
  assert.equal(stats.streak, 4)
  // The walk stops at the oldest record.
  stats = computeStats({ plans: [], todos: [], completions: [done(14)] }, { period: 'week', anchor: NOW, now: at(14, 13) })
  assert.equal(stats.streak, 1)
  assert.equal(stats.longestStreak, 1)
  // The heading mirrors the same rule.
  assert.deepEqual(headingStats(ledger, NOW), { weekCount: 3, streak: 3 })
  assert.deepEqual(headingStats([], NOW), { weekCount: 0, streak: 0 })
})

test('fewer than seven recorded days hide comparisons and trends stay raw', () => {
  const ledger = [done(14), done(15), done(16), done(17)]
  const todos = [{ id: 'o', text: 'o', firstDue: at(18), done: false }]
  const stats = computeStats({ plans: [], todos, completions: ledger }, { period: 'week', anchor: NOW, now: NOW })
  assert.equal(stats.recordedDays, 5)
  assert.equal(stats.recordedDays < MIN_RECORDED_DAYS, true)
  assert.equal(stats.previous, null)
  assert.equal(stats.insights.some((insight) => insight.id === 'peak-day'), false)
  // A fully recorded previous week gives the comparison numbers back.
  const older = [done(7), done(8), done(9), done(10), done(11)]
  const full = computeStats({ plans: [], todos, completions: [...older, ...ledger] }, { period: 'week', anchor: NOW, now: NOW })
  assert.equal(full.previous.completed, 5)
  assert.equal(full.insights.find((insight) => insight.id === 'peak-day').params.key, '2026-12-14')
})

test('insights fire on their facts and in their display order', () => {
  const plan = { id: 'p1', title: '冲刺', done: false, createdAt: at(8), deadline: at(22) }
  const steps = Array.from({ length: 10 }, (_, index) => ({ id: 's' + index, text: 's' + index, planId: 'p1', firstDue: at(15 + (index % 3)), done: index < 2 }))
  const ledger = Array.from({ length: 10 }, (_, index) => done(14 + (index % 5), { priority: index < 6 ? 'q1' : 'q4', firstDue: at(13), planId: 'p1' }))
  const todos = [...steps, { id: 'q2open', text: 'q', priority: 'q2', firstDue: at(18), done: false }]
  const stats = computeStats({ plans: [plan], todos, completions: ledger }, { period: 'week', anchor: NOW, now: NOW })
  const ids = stats.insights.map((insight) => insight.id)
  assert.ok(ids.includes('plan-behind'))
  assert.ok(ids.includes('carry-over'))
  assert.ok(ids.includes('q1-heavy'))
  assert.equal(ids.indexOf('plan-behind') < ids.indexOf('carry-over'), true)
  const health = stats.planHealth[0]
  assert.equal(health.status, 'behind')
  assert.equal(health.total, 10)
  assert.equal(health.done, 2)
  assert.ok(health.eta > plan.deadline)
  // Fewer than five steps: "starting", never behind.
  const small = computeStats({ plans: [plan], todos: steps.slice(0, 3), completions: [] }, { period: 'week', anchor: NOW, now: NOW })
  assert.equal(small.planHealth[0].status, 'starting')
  assert.equal(small.insights.length, 0)
})

test('the store serves the same numbers through stats() and remembers the seen review week', () => {
  const ctx = fresh()
  const todo = ctx.store.addTodo('done', at(20))
  ctx.store.setDone(todo.id, true)
  const stats = ctx.store.stats('week')
  assert.equal(stats.kpis.completed, 1)
  assert.equal(stats.period, 'week')
  assert.equal(ctx.store.listPrefs().reviewSeenWeek, undefined)
  ctx.store.markReviewSeen('2026-W51')
  assert.equal(ctx.store.listPrefs().reviewSeenWeek, '2026-W51')
  assert.equal(JSON.parse(fs.readFileSync(ctx.file, 'utf8')).prefs.reviewSeenWeek, '2026-W51')
  assert.throws(() => ctx.store.markReviewSeen('nope'), /ISO week/)
  assert.equal(ctx.store.snapshot().completions.length, 1)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('every period lists its days, and the heat levels bin by fixed thresholds', () => {
  const state = { plans: [], todos: [], completions: [done(15), done(15), { ...done(15), at: at(15, 15), firstDue: at(15, 9) }] }
  const week = computeStats(state, { period: 'week', anchor: NOW, now: NOW })
  assert.deepEqual(week.days.map((point) => point.key)[0], '2026-12-14')
  assert.equal(week.days.length, 7)
  assert.deepEqual(week.days[1], { key: '2026-12-15', count: 3, onTime: 2, late: 1 })
  assert.equal(computeStats(state, { period: 'month', anchor: NOW, now: NOW }).days.length, 31)
  assert.equal(computeStats(state, { period: 'year', anchor: NOW, now: NOW }).days.length, 365)
  const leap = new Date(2028, 5, 1).getTime()
  assert.equal(computeStats(state, { period: 'year', anchor: leap, now: leap }).days.length, 366, '2028 is a leap year')
  assert.deepEqual([0, 1, 2, 3, 5, 6, 9, 10, 25].map((count) => heatLevelOf(count, 'year')), [0, 1, 1, 2, 2, 3, 3, 4, 4])
  assert.deepEqual([0, 1, 3, 4, 7, 8, 11, 12].map((count) => heatLevelOf(count, 'month')), [0, 1, 1, 2, 2, 3, 3, 4])
})

test('the year-scale insights name the steadiest weekday and a month with empty workdays', () => {
  // Six recorded weeks from Mon 2 Nov to Thu 17 Dec: every Thursday done, the
  // Mondays of November left empty, the Mondays of December done.
  const ledger = []
  let index = 0
  for (let cursor = new Date(2026, 10, 2).getTime(); cursor < new Date(2026, 11, 18).getTime(); cursor = addDays(cursor, 1)) {
    const day = new Date(cursor)
    const weekday = day.getDay()
    if (weekday === 4 || (day.getMonth() === 11 && weekday === 1)) {
      index += 1
      ledger.push({ kind: 'complete', todoId: 't' + index, at: cursor + 11 * 3600000, firstDue: cursor + 23 * 3600000 })
    }
  }
  const stats = computeStats({ plans: [], todos: [], completions: ledger }, { period: 'year', anchor: NOW, now: NOW })
  const steady = stats.insights.find((insight) => insight.id === 'steady-weekday')
  assert.equal(steady.params.weekday, 4)
  assert.equal(steady.params.total, 7)
  const gap = stats.insights.find((insight) => insight.id === 'gap-month')
  assert.equal(gap.params.month, '2026-11')
  assert.equal(gap.params.count, 14)
  // Too little history: neither fires.
  const short = computeStats({ plans: [], todos: [], completions: [done(14), done(15)] }, { period: 'year', anchor: NOW, now: NOW })
  assert.equal(short.insights.some((insight) => insight.id === 'steady-weekday' || insight.id === 'gap-month'), false)
})
