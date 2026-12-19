/**
 * Store v4 tests: edit patches, bulk writes, trash/restore, postpone,
 * derived plan completion, start/notes fields, and schema migration.
 * Every store binds to its own temp directory; no test touches real data.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createStore, sanitizeTodo, sanitizeRepeat, nextOccurrence, remindAnchorsOf, defaultBlockMinutes, MAX_TEXT, MAX_NOTES } from '../store.js'

/** One fresh store in its own temp directory. */
function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-assistant-store-'))
  return {
    dir,
    store: createStore(path.join(dir, 'plans.json'), path.join(dir, 'no-legacy.json')),
    file: path.join(dir, 'plans.json'),
  }
}

/** Local calendar key 'YYYY-MM-DD' of one time. */
function localKey(ms) {
  const date = new Date(ms)
  const pad = (value) => String(value).padStart(2, '0')
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
}

/** Read the persisted JSON of one test store. */
function readDisk(ctx) {
  return JSON.parse(fs.readFileSync(ctx.file, 'utf8'))
}

test.after(() => {
  // Temp directories are removed per test below; nothing to do globally.
})

test('sanitizeTodo keeps start and notes and caps both texts', () => {
  const todo = sanitizeTodo({
    id: 'a', text: '  x'.repeat(MAX_TEXT) + 'y', start: 5, due: 9, notes: 'n'.repeat(MAX_NOTES + 10), done: true,
  }, 0)
  assert.equal(todo.text.length, MAX_TEXT)
  assert.equal(todo.notes.length, MAX_NOTES)
  assert.equal(todo.start, 5)
  assert.equal(todo.due, 9)
  assert.equal(todo.done, true)
  const bare = sanitizeTodo({ id: 'b', text: 'plain' }, 1)
  assert.equal(bare.start, undefined)
  assert.equal(bare.notes, undefined)
})

test('v3 files load without a trash list and upgrade on first write', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-assistant-store-'))
  const file = path.join(dir, 'plans.json')
  fs.writeFileSync(file, JSON.stringify({
    version: 3, rev: 7,
    plans: [{ id: 'p1', title: '旧计划', done: false, createdAt: 1 }],
    todos: [{ id: 't1', text: '旧待办', due: 100, done: false, createdAt: 2 }],
  }))
  const store = createStore(file, path.join(dir, 'no-legacy.json'))
  assert.deepEqual(store.listTrash(), [])
  assert.equal(store.listTodos().length, 1)
  assert.equal(store.listPlans().length, 1)
  store.addTodo('新待办')
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(disk.version, 12)
  assert.deepEqual(disk.trash, [])
  assert.equal(disk.rev, 8)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('updateTodo patches fields in place and clears with null', () => {
  const ctx = fresh()
  const plan = ctx.store.addPlan('目标')
  const todo = ctx.store.addTodo('初稿', 1000, plan.id, 500, '第一版')
  const edited = ctx.store.updateTodo(todo.id, { text: '二稿', due: 2000, start: 1500, notes: '第二版' })
  assert.equal(edited.text, '二稿')
  assert.equal(edited.due, 2000)
  assert.equal(edited.start, 1500)
  assert.equal(edited.notes, '第二版')
  assert.equal(edited.createdAt, todo.createdAt)
  const cleared = ctx.store.updateTodo(todo.id, { due: null, start: null, notes: null })
  assert.equal(cleared.due, undefined)
  assert.equal(cleared.start, undefined)
  assert.equal(cleared.notes, undefined)
  const moved = ctx.store.updateTodo(todo.id, { planId: null })
  assert.equal(moved.planId, undefined)
  assert.equal(ctx.store.updateTodo('missing', { text: 'x' }), undefined)
  assert.throws(() => ctx.store.updateTodo(todo.id, { planId: 'nope' }), /no plan with id/)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('addTodos is atomic: one bad item adds nothing', () => {
  const ctx = fresh()
  const plan = ctx.store.addPlan('冲刺')
  const added = ctx.store.addTodos([
    { text: 'a', due: 1 },
    { text: 'b', planId: plan.id, start: 2, notes: 'n' },
    { text: 'c' },
  ])
  assert.equal(added.length, 3)
  assert.equal(added[1].planId, plan.id)
  assert.equal(added[1].start, 2)
  const revBefore = ctx.store.rev
  assert.throws(() => ctx.store.addTodos([{ text: 'ok' }, { text: '   ' }]), /non-empty/)
  assert.throws(() => ctx.store.addTodos([{ text: 'ok', planId: 'ghost' }]), /no plan with id/)
  assert.equal(ctx.store.listTodos().length, 3)
  assert.equal(ctx.store.rev, revBefore)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('a plan with steps derives done from them in every direction', () => {
  const ctx = fresh()
  const plan = ctx.store.addPlan('两周计划')
  const a = ctx.store.addTodo('步骤一', undefined, plan.id)
  const b = ctx.store.addTodo('步骤一', undefined, plan.id)
  assert.equal(ctx.store.listPlans()[0].done, false)
  ctx.store.setDone(a.id, true)
  ctx.store.setDone(b.id, true)
  assert.equal(ctx.store.listPlans()[0].done, true)
  ctx.store.setDone(a.id, false)
  assert.equal(ctx.store.listPlans()[0].done, false)
  // setPlanDone marks every step when the plan owns steps.
  ctx.store.setPlanDone(plan.id, true)
  assert.equal(ctx.store.listTodos().find((todo) => todo.id === a.id).done, true)
  assert.equal(ctx.store.listPlans()[0].done, true)
  // Removing the last open step re-derives the plan; with no steps left the
  // plan keeps its last derived state (open) and accepts the manual checkbox.
  ctx.store.setPlanDone(plan.id, false)
  ctx.store.remove(a.id)
  ctx.store.remove(b.id)
  assert.equal(ctx.store.listPlans()[0].done, false)
  ctx.store.setPlanDone(plan.id, true)
  assert.equal(ctx.store.listPlans()[0].done, true)
  // A step-less plan keeps its manual checkbox.
  const lone = ctx.store.addPlan('无步骤')
  ctx.store.setPlanDone(lone.id, true)
  assert.equal(ctx.store.listPlans().find((item) => item.id === lone.id).done, true)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('deletion parks records in the trash and restore brings them back', () => {
  const ctx = fresh()
  const plan = ctx.store.addPlan('计划')
  const todo = ctx.store.addTodo('重要', 123, plan.id)
  const done = ctx.store.addTodo('已完成')
  ctx.store.setDone(done.id, true)
  const removed = ctx.store.remove(todo.id)
  assert.equal(removed.text, '重要')
  assert.equal(ctx.store.listTodos().length, 1)
  assert.equal(ctx.store.listTrash().length, 1)
  const restored = ctx.store.restore(todo.id)
  assert.equal(restored.kind, 'todo')
  assert.equal(restored.record.text, '重要')
  assert.equal(ctx.store.listTodos().find((item) => item.id === todo.id).planId, plan.id)
  assert.equal(ctx.store.listTrash().length, 0)
  // clearCompleted also parks its records.
  ctx.store.clearCompleted()
  assert.equal(ctx.store.listTrash().length, 1)
  assert.equal(ctx.store.restore(done.id).record.text, '已完成')
  // removeMany parks many at once.
  ctx.store.removeMany([todo.id, done.id])
  assert.equal(ctx.store.listTrash().length, 2)
  assert.equal(ctx.store.emptyTrash(), 2)
  assert.equal(ctx.store.emptyTrash(), 0)
  assert.equal(ctx.store.restore(todo.id), undefined)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('removePlan detaches steps and the plan stays recoverable', () => {
  const ctx = fresh()
  const plan = ctx.store.addPlan('迁移')
  const step = ctx.store.addTodo('步骤', undefined, plan.id)
  const detached = ctx.store.removePlan(plan.id)
  assert.equal(detached, 1)
  assert.equal(ctx.store.listPlans().length, 0)
  assert.equal(ctx.store.listTodos().find((todo) => todo.id === step.id).planId, undefined)
  assert.equal(ctx.store.listTrash()[0].kind, 'plan')
  const restored = ctx.store.restore(plan.id)
  assert.equal(restored.kind, 'plan')
  assert.equal(ctx.store.listPlans()[0].title, '迁移')
  // Restoring the plan does not re-attach the detached step.
  assert.equal(ctx.store.listTodos().find((todo) => todo.id === step.id).planId, undefined)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('removePlan with cascade trashes the steps and a plan-first restore re-attaches them', () => {
  const ctx = fresh()
  const plan = ctx.store.addPlan('冲刺')
  const first = ctx.store.addTodo('第一步', undefined, plan.id)
  const second = ctx.store.addTodo('第二步', undefined, plan.id)
  const other = ctx.store.addTodo('无关', undefined)
  assert.equal(ctx.store.removePlan(plan.id, true), 2)
  assert.equal(ctx.store.listPlans().length, 0)
  assert.deepEqual(ctx.store.listTodos().map((todo) => todo.id), [other.id])
  // The plan lists above its steps so a top-down restore finds the owner.
  const trash = ctx.store.listTrash()
  assert.equal(trash.length, 3)
  assert.equal(trash[0].kind, 'plan')
  assert.deepEqual(trash.slice(1).map((entry) => entry.record.id).sort(), [first.id, second.id].sort())
  assert.equal(trash[1].record.planId, plan.id)
  assert.equal(ctx.store.restore(plan.id).kind, 'plan')
  ctx.store.restore(first.id)
  ctx.store.restore(second.id)
  assert.equal(ctx.store.listTodos().find((todo) => todo.id === first.id).planId, plan.id)
  assert.equal(ctx.store.listTodos().find((todo) => todo.id === second.id).planId, plan.id)
  assert.equal(ctx.store.listPlans()[0].done, false)
  // Restoring a step before its plan detaches it, as for any orphan.
  const again = ctx.store.addPlan('再来')
  const step = ctx.store.addTodo('孤步', undefined, again.id)
  ctx.store.removePlan(again.id, true)
  ctx.store.restore(step.id)
  assert.equal(ctx.store.listTodos().find((todo) => todo.id === step.id).planId, undefined)
  // A non-cascade call ignores the flag's absence and an unknown plan still reports -1.
  assert.equal(ctx.store.removePlan('missing', true), -1)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('restore detaches a todo whose plan no longer exists', () => {
  const ctx = fresh()
  const plan = ctx.store.addPlan('消失')
  const todo = ctx.store.addTodo('孤儿', undefined, plan.id)
  // The todo parks first, so its record still names the plan; the plan goes
  // after, so the restore finds no owner and detaches.
  ctx.store.remove(todo.id)
  ctx.store.removePlan(plan.id)
  const restored = ctx.store.restore(todo.id)
  assert.equal(restored.record.planId, plan.id)
  assert.equal(ctx.store.listTodos().find((item) => item.id === todo.id).planId, undefined)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('the trash prunes by age and count', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-assistant-store-'))
  const file = path.join(dir, 'plans.json')
  const now = Date.now()
  const old = { kind: 'todo', record: { id: 'old', text: '旧', done: false, createdAt: 1 }, deletedAt: now - 8 * 24 * 3600 * 1000 }
  const freshEntries = Array.from({ length: 55 }, (_, index) => ({
    kind: 'todo',
    record: { id: 'k' + index, text: 't' + index, done: false, createdAt: 1 },
    deletedAt: now - index,
  }))
  fs.writeFileSync(file, JSON.stringify({
    version: 4, rev: 1, plans: [], todos: [],
    trash: [old, ...freshEntries],
  }))
  const store = createStore(file, path.join(dir, 'no-legacy.json'))
  const trash = store.listTrash()
  assert.equal(trash.length, 50)
  assert.equal(trash.find((entry) => entry.record.id === 'old'), undefined)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('postpone shifts whole local days and keeps clock times', () => {
  const ctx = fresh()
  const due = new Date(2026, 11, 13, 19, 30).getTime()
  const todo = ctx.store.addTodo('时间块', due, undefined, due - 50 * 60000)
  const undated = ctx.store.addTodo('无日期')
  const { shifted, skipped } = ctx.store.postpone([todo.id, undated.id], 2)
  assert.equal(shifted.length, 1)
  assert.equal(skipped, 1)
  const moved = ctx.store.listTodos().find((item) => item.id === todo.id)
  assert.equal(new Date(moved.due).getDate(), 15)
  assert.equal(new Date(moved.due).getHours(), 19)
  assert.equal(new Date(moved.due).getMinutes(), 30)
  assert.equal(new Date(moved.start).getHours(), 18)
  assert.equal(new Date(moved.start).getMinutes(), 40)
  assert.throws(() => ctx.store.postpone([todo.id], 0), /between -365 and 365/)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('reschedule keeps its set-or-clear contract', () => {
  const ctx = fresh()
  const todo = ctx.store.addTodo('待办', 100)
  assert.equal(ctx.store.reschedule(todo.id, 200).due, 200)
  assert.equal(ctx.store.reschedule(todo.id, undefined).due, undefined)
  assert.equal(ctx.store.reschedule('missing', 1), undefined)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('subscribe hears every mutation and detach stops it', () => {
  const ctx = fresh()
  let hits = 0
  const off = ctx.store.subscribe(() => { hits += 1 })
  ctx.store.addTodo('一')
  ctx.store.addTodo('二')
  off()
  ctx.store.addTodo('三')
  assert.equal(hits, 2)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('updatePlan renames and clears deadlines', () => {
  const ctx = fresh()
  const plan = ctx.store.addPlan('原名', 500)
  assert.equal(ctx.store.updatePlan(plan.id, { title: '新名' }).title, '新名')
  assert.equal(ctx.store.updatePlan(plan.id, { deadline: 900 }).deadline, 900)
  assert.equal(ctx.store.updatePlan(plan.id, { deadline: null }).deadline, undefined)
  assert.equal(ctx.store.updatePlan('missing', { title: 'x' }), undefined)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('replaceAll re-derives every plan completion', () => {
  const ctx = fresh()
  const plan = ctx.store.addPlan('重建')
  ctx.store.addTodo('旧步骤', undefined, plan.id)
  // The replacement list attaches a completed step, so the plan derives done.
  ctx.store.replaceAll([{ id: 'n1', text: '新完成', done: true, createdAt: 1, planId: plan.id }])
  assert.equal(ctx.store.listPlans()[0].done, true)
  // And an open replacement step reopens it.
  ctx.store.replaceAll([{ id: 'n2', text: '新待办', done: false, createdAt: 1, planId: plan.id }])
  assert.equal(ctx.store.listPlans()[0].done, false)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

// ── Recurring todos (schema v6): rules, fixed-schedule rollover, skip ──

test('sanitizeRepeat accepts the four rule families and rejects the rest', () => {
  assert.deepEqual(sanitizeRepeat({ freq: 'daily' }), { freq: 'daily' })
  assert.deepEqual(sanitizeRepeat({ freq: 'daily', until: '2026-12-26' }), { freq: 'daily', until: '2026-12-26' })
  assert.deepEqual(sanitizeRepeat({ freq: 'weekly', weekdays: [5, 1, 5, 9] }), { freq: 'weekly', weekdays: [1, 5] })
  assert.equal(sanitizeRepeat({ freq: 'weekly', weekdays: [] }), undefined)
  assert.deepEqual(sanitizeRepeat({ freq: 'interval', days: 3 }), { freq: 'interval', days: 3 })
  assert.equal(sanitizeRepeat({ freq: 'interval', days: 0 }), undefined)
  assert.equal(sanitizeRepeat({ freq: 'interval', days: 366 }), undefined)
  assert.deepEqual(sanitizeRepeat({ freq: 'monthly', day: 31 }), { freq: 'monthly', day: 31 })
  assert.equal(sanitizeRepeat({ freq: 'monthly', day: 32 }), undefined)
  assert.equal(sanitizeRepeat({ freq: 'nope' }), undefined)
  assert.equal(sanitizeRepeat(null), undefined)
  // An impossible until date is dropped; the rule itself survives.
  assert.deepEqual(sanitizeRepeat({ freq: 'daily', until: '2026-13-40' }), { freq: 'daily' })
  // sanitizeTodo carries repeat and spawned through.
  const carried = sanitizeTodo({ id: 'r', text: '循环', due: 9, repeat: { freq: 'daily' }, spawned: true }, 0)
  assert.deepEqual(carried.repeat, { freq: 'daily' })
  assert.equal(carried.spawned, true)
})

test('nextOccurrence computes each rule family on the local calendar', () => {
  const at = (year, month, day, hours = 9, minutes = 30) => new Date(year, month, day, hours, minutes).getTime()
  // daily: the block keeps its clock times, one day later
  const daily = nextOccurrence({ due: at(2026, 11, 13), start: at(2026, 11, 13, 8, 45), repeat: { freq: 'daily' } })
  assert.equal(new Date(daily.due).getDate(), 14)
  assert.equal(new Date(daily.due).getHours(), 9)
  assert.equal(new Date(daily.start).getHours(), 8)
  assert.equal(new Date(daily.start).getMinutes(), 45)
  // weekly Mon/Wed/Fri: Wed Dec 16 2026 → Fri Dec 18; Fri Dec 18 → Mon Dec 21
  const weekly = nextOccurrence({ due: at(2026, 11, 16), repeat: { freq: 'weekly', weekdays: [1, 3, 5] } })
  assert.equal(new Date(weekly.due).getDate(), 18)
  const weeklyNext = nextOccurrence({ due: at(2026, 11, 18), repeat: { freq: 'weekly', weekdays: [1, 3, 5] } })
  assert.equal(new Date(weeklyNext.due).getDate(), 21)
  // interval: every 3 days
  const interval = nextOccurrence({ due: at(2026, 11, 13), repeat: { freq: 'interval', days: 3 } })
  assert.equal(new Date(interval.due).getDate(), 16)
  // monthly: due Dec 10 with rule "the 15th" lands same-month; due Dec 15 rolls to Jan 15
  const sameMonth = nextOccurrence({ due: at(2026, 11, 10), repeat: { freq: 'monthly', day: 15 } })
  assert.equal(new Date(sameMonth.due).getMonth(), 11)
  assert.equal(new Date(sameMonth.due).getDate(), 15)
  const nextMonth = nextOccurrence({ due: at(2026, 11, 15), repeat: { freq: 'monthly', day: 15 } })
  assert.equal(new Date(nextMonth.due).getMonth(), 0)
  assert.equal(new Date(nextMonth.due).getDate(), 15)
  // monthly clamp: the 31st becomes short months' last day
  const clamped = nextOccurrence({ due: at(2027, 0, 31), repeat: { freq: 'monthly', day: 31 } })
  assert.equal(new Date(clamped.due).getMonth(), 1)
  assert.equal(new Date(clamped.due).getDate(), 28)
  // until blocks the next date and allows the boundary day itself
  assert.equal(nextOccurrence({ due: at(2026, 11, 13), repeat: { freq: 'daily', until: '2026-12-13' } }), null)
  assert.notEqual(nextOccurrence({ due: at(2026, 11, 13), repeat: { freq: 'daily', until: '2026-12-14' } }), null)
  // no rule or no anchor: nothing
  assert.equal(nextOccurrence({ due: at(2026, 11, 13) }), null)
  assert.equal(nextOccurrence({ start: 1, repeat: { freq: 'daily' } }), null)
})

test('rollover spawns every missed round and keeps clock times', () => {
  const ctx = fresh()
  const now = Date.now()
  // A daily block whose due passed 3 days and 2 hours ago.
  const due = new Date(now - (3 * 24 + 2) * 3600 * 1000)
  const start = due.getTime() - 15 * 60000
  const added = ctx.store.addTodo('每日背诵', due.getTime(), undefined, start, undefined, { freq: 'daily' })
  // The add itself did not spawn (rollover ran before it); the first read does.
  const todos = ctx.store.listTodos()
  assert.equal(todos.length, 5)
  const overdueRounds = todos.filter((todo) => todo.due < now)
  assert.equal(overdueRounds.length, 4)
  const upcoming = todos.filter((todo) => todo.due > now)
  assert.equal(upcoming.length, 1)
  assert.equal(upcoming[0].repeat.freq, 'daily')
  assert.equal(new Date(upcoming[0].due).getHours(), due.getHours())
  assert.equal(new Date(upcoming[0].due).getMinutes(), due.getMinutes())
  assert.equal(new Date(upcoming[0].start).getMinutes(), new Date(start).getMinutes())
  // Every round but the newest has spawned exactly one successor; ids are fresh.
  assert.equal(todos.filter((todo) => todo.spawned === true).length, 4)
  assert.equal(todos.filter((todo) => todo.id === added.id).length, 1)
  // The spawned flag and schema version persist.
  const disk = readDisk(ctx)
  assert.equal(disk.version, 12)
  assert.equal(disk.todos.filter((todo) => todo.spawned === true).length, 4)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('completing a round never shifts the fixed schedule', () => {
  const ctx = fresh()
  const now = Date.now()
  const due = new Date(now - 2 * 3600 * 1000).getTime()
  const added = ctx.store.addTodo('每日复盘', due, undefined, undefined, undefined, { freq: 'daily' })
  ctx.store.setDone(added.id, true)
  const todos = ctx.store.listTodos()
  assert.equal(todos.length, 2)
  const original = todos.find((todo) => todo.id === added.id)
  const successor = todos.find((todo) => todo.id !== added.id)
  assert.equal(original.done, true)
  assert.equal(original.spawned, true)
  assert.equal(successor.done, false)
  assert.equal(successor.due > now, true)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('a blocked until stays unspawned and extending it resumes the series', () => {
  const ctx = fresh()
  const now = Date.now()
  const due = new Date(now - 25 * 3600 * 1000).getTime()
  const added = ctx.store.addTodo('冲刺打卡', due, undefined, undefined, undefined, { freq: 'daily', until: localKey(due) })
  // The next date (today) is past yesterday's until: no spawn, flag unset.
  assert.equal(ctx.store.listTodos().length, 1)
  assert.equal(ctx.store.listTodos()[0].spawned, undefined)
  // Extending until to the next round's own date lets exactly that round spawn;
  // the round after it is blocked again. (not "today": between midnight and
  // 01:00 the round after next also falls on today's date and would spawn.)
  ctx.store.updateTodo(added.id, { repeat: { freq: 'daily', until: localKey(due + 24 * 3600 * 1000) } })
  const resumed = ctx.store.listTodos()
  assert.equal(resumed.length, 2)
  assert.equal(resumed.filter((todo) => todo.spawned === true).length, 1)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('skip keeps the series alive and parks the round in the trash', () => {
  const ctx = fresh()
  const now = Date.now()
  const due = new Date(now + 24 * 3600 * 1000).getTime()
  const added = ctx.store.addTodo('每日单词', due, undefined, undefined, undefined, { freq: 'daily' })
  const result = ctx.store.skip(added.id)
  assert.equal(result.removed.id, added.id)
  assert.notEqual(result.successor, null)
  const todos = ctx.store.listTodos()
  assert.equal(todos.length, 1)
  assert.equal(todos[0].id, result.successor.id)
  assert.equal(todos[0].due > due, true)
  assert.equal(ctx.store.listTrash().length, 1)
  assert.equal(ctx.store.listTrash()[0].record.repeat.freq, 'daily')
  // Restore brings the skipped round back with its rule (already spawned, so
  // it never double-spawns against the successor).
  ctx.store.restore(added.id)
  assert.equal(ctx.store.listTodos().length, 2)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('skip on an overdue round removes only that round', () => {
  const ctx = fresh()
  const now = Date.now()
  const due = new Date(now - 25 * 3600 * 1000).getTime()
  const added = ctx.store.addTodo('每日复盘', due, undefined, undefined, undefined, { freq: 'daily' })
  assert.equal(ctx.store.listTodos().length, 3)
  const result = ctx.store.skip(added.id)
  assert.equal(result.successor, null)
  assert.equal(ctx.store.listTodos().length, 2)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('skipping the last round within until ends the series', () => {
  const ctx = fresh()
  const now = Date.now()
  const due = new Date(now + 24 * 3600 * 1000).getTime()
  const added = ctx.store.addTodo('每日打卡', due, undefined, undefined, undefined, { freq: 'daily', until: localKey(now) })
  const result = ctx.store.skip(added.id)
  assert.equal(result.successor, null)
  assert.equal(ctx.store.listTodos().length, 0)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('skip refuses plain and completed rounds and unknown ids', () => {
  const ctx = fresh()
  const plain = ctx.store.addTodo('普通')
  assert.throws(() => ctx.store.skip(plain.id), /only recurring/)
  const done = ctx.store.addTodo('做完的循环', Date.now() + 3600 * 1000, undefined, undefined, undefined, { freq: 'daily' })
  ctx.store.setDone(done.id, true)
  assert.throws(() => ctx.store.skip(done.id), /completed round/)
  assert.equal(ctx.store.skip('ghost'), undefined)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('removing the newest future round ends the series', () => {
  const ctx = fresh()
  const due = new Date(Date.now() + 24 * 3600 * 1000).getTime()
  const added = ctx.store.addTodo('每日晨读', due, undefined, undefined, undefined, { freq: 'daily' })
  ctx.store.remove(added.id)
  assert.equal(ctx.store.listTodos().length, 0)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('editing the newest round rule drives the next spawn', () => {
  const ctx = fresh()
  const now = Date.now()
  const due = new Date(now - 25 * 3600 * 1000).getTime()
  ctx.store.addTodo('每日锻炼', due, undefined, undefined, undefined, { freq: 'daily' })
  const todos = ctx.store.listTodos()
  const newest = todos.find((todo) => todo.due > now)
  assert.notEqual(newest, undefined)
  const edited = ctx.store.updateTodo(newest.id, { repeat: { freq: 'interval', days: 3 } })
  const next = nextOccurrence(edited)
  assert.equal(Math.round((next.due - edited.due) / 86400000), 3)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('a recurring todo needs a due anchor and persists as schema v9', () => {
  const ctx = fresh()
  assert.throws(() => ctx.store.addTodo('无锚点', undefined, undefined, undefined, undefined, { freq: 'daily' }), /schedule anchor/)
  assert.throws(() => ctx.store.addTodo('坏规则', 100, undefined, undefined, undefined, { freq: 'nope' }), /valid rule/)
  const added = ctx.store.addTodo('每日阅读', 1799000000000, undefined, undefined, undefined, { freq: 'weekly', weekdays: [1, 5] })
  assert.equal(added.repeat.freq, 'weekly')
  const disk = readDisk(ctx)
  assert.equal(disk.version, 12)
  assert.deepEqual(disk.todos[0].repeat, { freq: 'weekly', weekdays: [1, 5] })
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('edit clears the rule with null and clearing due ends the recurrence', () => {
  const ctx = fresh()
  const added = ctx.store.addTodo('每日冥想', 1799000000000, undefined, undefined, undefined, { freq: 'daily' })
  const cleared = ctx.store.updateTodo(added.id, { repeat: null })
  assert.equal(cleared.repeat, undefined)
  assert.equal(cleared.due, 1799000000000)
  const again = ctx.store.addTodo('再来', 1799000000000, undefined, undefined, undefined, { freq: 'daily' })
  const anchored = ctx.store.updateTodo(again.id, { due: null })
  assert.equal(anchored.due, undefined)
  assert.equal(anchored.repeat, undefined)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('a spawned recurring step reopens its plan', () => {
  const ctx = fresh()
  const plan = ctx.store.addPlan('循环计划')
  const now = Date.now()
  const due = new Date(now - 25 * 3600 * 1000).getTime()
  ctx.store.addTodo('每日步骤', due, plan.id, undefined, undefined, { freq: 'daily' })
  const todos = ctx.store.listTodos()
  assert.equal(todos.length, 3)
  // Every round is open, so the plan stays open with three steps.
  assert.equal(ctx.store.listPlans()[0].done, false)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('priority quadrants: add, sanitize, legacy mapping, edit, batch, inheritance', () => {
  const ctx = fresh()
  const added = ctx.store.addTodo('重要且紧急', 1799000000000, undefined, undefined, undefined, undefined, 'q1')
  assert.equal(added.priority, 'q1')
  // An unknown value drops to "no priority" instead of poisoning the record.
  const bad = ctx.store.addTodo('坏优先级', undefined, undefined, undefined, undefined, undefined, 'urgent')
  assert.equal(bad.priority, undefined)
  // The v6/v7 levels map on their way in: high → q1, medium → q2, low → q4.
  assert.equal(ctx.store.addTodo('旧高', undefined, undefined, undefined, undefined, undefined, 'high').priority, 'q1')
  assert.equal(ctx.store.addTodo('旧中', undefined, undefined, undefined, undefined, undefined, 'medium').priority, 'q2')
  assert.equal(ctx.store.addTodo('旧低', undefined, undefined, undefined, undefined, undefined, 'low').priority, 'q4')
  assert.equal(sanitizeTodo({ id: 'z', text: 'x', priority: 'medium' }, 0).priority, 'q2')
  assert.equal(sanitizeTodo({ id: 'z', text: 'x', priority: 'nope' }, 0).priority, undefined)
  // edit replaces and clears; a bad value throws.
  assert.equal(ctx.store.updateTodo(added.id, { priority: 'q3' }).priority, 'q3')
  assert.equal(ctx.store.updateTodo(added.id, { priority: null }).priority, undefined)
  assert.throws(() => ctx.store.updateTodo(added.id, { priority: 'urgent' }), /priority must be q1, q2, q3, or q4/)
  // items[] batch add carries quadrants too.
  const many = ctx.store.addTodos([{ text: '批量一', priority: 'q1' }, { text: '批量二', priority: 'q2' }])
  assert.equal(many[0].priority, 'q1')
  assert.equal(many[1].priority, 'q2')
  // A recurring round's spawned successor inherits the quadrant.
  const pastDue = new Date(Date.now() - 2 * 3600 * 1000).getTime()
  ctx.store.addTodo('过期重要', pastDue, undefined, undefined, undefined, { freq: 'daily' }, 'q1')
  const successor = ctx.store.listTodos().find((todo) => todo.text === '过期重要' && todo.due > pastDue)
  assert.ok(successor !== undefined, 'the successor round spawned')
  assert.equal(successor.priority, 'q1')
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('v7: tags, pinned, order, doneAt, and negative postpone', () => {
  const ctx = fresh()
  // tags: add normalizes (leading # stripped, deduped, empties dropped).
  const tagged = ctx.store.addTodo('带标签', 1799000000000, undefined, undefined, undefined, undefined, undefined, ['#工作', '通勤', '#工作', ''])
  assert.deepEqual(tagged.tags, ['工作', '通勤'])
  // items[] batch add carries tags.
  assert.deepEqual(ctx.store.addTodos([{ text: '批量标签', tags: ['批量'] }])[0].tags, ['批量'])
  // edit clears with [] and validates the shape.
  assert.equal(ctx.store.updateTodo(tagged.id, { tags: [] }).tags, undefined)
  assert.throws(() => ctx.store.updateTodo(tagged.id, { tags: 'nope' }), /tags must be an array/)
  // pinned/order: set, clear, validate.
  const pinned = ctx.store.updateTodo(tagged.id, { pinned: true, order: 5 })
  assert.equal(pinned.pinned, true)
  assert.equal(pinned.order, 5)
  assert.equal(ctx.store.updateTodo(tagged.id, { pinned: false }).pinned, undefined)
  assert.equal(ctx.store.updateTodo(tagged.id, { order: null }).order, undefined)
  assert.throws(() => ctx.store.updateTodo(tagged.id, { pinned: 'yes' }), /pinned must be/)
  assert.throws(() => ctx.store.updateTodo(tagged.id, { order: 'x' }), /order must be/)
  // doneAt stamps on completion and clears on reopen.
  assert.equal(typeof ctx.store.setDone(tagged.id, true).doneAt, 'number')
  assert.equal(ctx.store.setDone(tagged.id, false).doneAt, undefined)
  assert.equal(typeof ctx.store.toggle(tagged.id).doneAt, 'number')
  // Negative postpone pulls earlier; zero still refuses.
  const due = 1799000000000
  const timed = ctx.store.addTodo('可提前', due)
  assert.ok(ctx.store.postpone([timed.id], -2).shifted[0].due < due)
  assert.throws(() => ctx.store.postpone([timed.id], 0), /between -365 and 365/)
  // A recurring round's successor inherits tags but not pinned/order.
  const pastDue = new Date(Date.now() - 2 * 3600 * 1000).getTime()
  ctx.store.addTodo('循环带标签', pastDue, undefined, undefined, undefined, { freq: 'daily' }, undefined, ['每日'])
  const rounds = ctx.store.listTodos().filter((todo) => todo.text === '循环带标签')
  assert.equal(rounds.length, 2)
  assert.deepEqual(rounds[1].tags, ['每日'])
  assert.equal(rounds[1].pinned, undefined)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('a start without an end gets the default block length; the config turns it off', () => {
  assert.equal(defaultBlockMinutes(undefined), 60)
  assert.equal(defaultBlockMinutes(null), 0)
  assert.equal(defaultBlockMinutes(0), 0)
  assert.equal(defaultBlockMinutes('x'), 60)
  assert.equal(defaultBlockMinutes(90), 90)
  assert.equal(defaultBlockMinutes(2), 5, 'clamped to at least five minutes')
  assert.equal(defaultBlockMinutes(1000), 720, 'clamped to at most twelve hours')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-assistant-store-'))
  const ctx = createStore(path.join(dir, 'plans.json'), path.join(dir, 'no-legacy.json'), { defaultBlockMinutes: 60 })
  const T = 1799000000000
  const point = ctx.addTodo('晚上7点半提醒我吃饭', undefined, undefined, T)
  assert.equal(point.start, T)
  assert.equal(point.due, T + 60 * 60000, 'the end is one hour after the start')
  assert.equal(point.due > point.start, true)
  // Setting a start on a todo without any time fills the end too.
  const plain = ctx.addTodo('无时间')
  assert.equal(ctx.updateTodo(plain.id, { start: T }).due, T + 60 * 60000)
  // Clearing the end while a start remains refills it; an existing end is
  // kept when only the start moves (the default fills gaps, it never
  // overrides a time the caller set).
  assert.equal(ctx.updateTodo(point.id, { due: null }).due, T + 60 * 60000)
  assert.equal(ctx.updateTodo(point.id, { start: T + 10 * 60000 }).due, T + 60 * 60000)
  // A caller's explicit end always wins.
  assert.equal(ctx.addTodo('两小时块', T + 2 * 3600 * 1000, undefined, T).due, T + 2 * 3600 * 1000)
  // Postponing by minutes moves start and end together and re-arms the reminder.
  const shifted = ctx.shiftMinutes([point.id], 10).shifted[0]
  assert.equal(shifted.start, T + 20 * 60000)
  assert.equal(shifted.due, T + 70 * 60000)
  // defaultBlockMinutes: 0 keeps a start-only todo a point event.
  const off = createStore(path.join(dir, 'off.json'), path.join(dir, 'no-legacy.json'), { defaultBlockMinutes: 0 })
  const bare = off.addTodo('时点', undefined, undefined, T)
  assert.equal(bare.start, T)
  assert.equal(bare.due, undefined)
  // Records load as they are: the default never rewrites existing data.
  const asIs = sanitizeTodo({ id: 'old', text: '旧的时点', start: T }, 0)
  assert.equal(asIs.due, undefined)
  fs.rmSync(dir, { recursive: true, force: true })
})

// ── Time reminders (schema v11): anchors, per-anchor stamps, the v10 migration ──

test('a v10 file with remindedAt migrates to per-anchor stamps and persists as v11', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-assistant-store-'))
  const file = path.join(dir, 'plans.json')
  fs.writeFileSync(file, JSON.stringify({
    version: 10, rev: 3, plans: [], trash: [], generations: [],
    todos: [
      { id: 'a', text: '有截止', due: 1799000000000, remind: { offsetMin: 0 }, remindedAt: 1799000000001, done: false, createdAt: 1 },
      { id: 'b', text: '只有开始', start: 1799000000000, remind: { offsetMin: 0 }, remindedAt: 1799000000001, done: false, createdAt: 1 },
      { id: 'c', text: '稍后中', due: 1799000000000, remind: { offsetMin: 0 }, remindedAt: 1799000000001, snoozeUntil: 1799000000500, done: false, createdAt: 1 },
    ],
  }))
  const store = createStore(file, path.join(dir, 'no-legacy.json'))
  const [a, b, c] = store.listTodos()
  assert.deepEqual(a.reminded, { due: 1799000000001 }, 'a due-anchored v10 stamp becomes the due stamp')
  assert.deepEqual(b.reminded, { start: 1799000000001 }, 'a start-only v10 stamp becomes the start stamp')
  assert.deepEqual(c.reminded, { due: 1799000000001 })
  assert.equal(c.snoozeUntil, 1799000000500)
  assert.equal(c.snoozeKind, 'due', 'a v10 snooze had one anchor, the due one')
  store.addTodo('触发写入')
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).version, 12)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('the reminder anchor follows the todo: start for a block, due for a deadline, both on request', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-assistant-store-'))
  const ctx = createStore(path.join(dir, 'plans.json'), path.join(dir, 'no-legacy.json'), { defaultRemindOffsetMin: 10 })
  const byText = (text) => ctx.listTodos().find((todo) => todo.text === text)
  const deadline = ctx.addTodo('截止', 1799000000000)
  assert.deepEqual(remindAnchorsOf(deadline), ['due'])
  const block = ctx.addTodo('时间块', 1799000900000, undefined, 1799000000000)
  assert.deepEqual(remindAnchorsOf(block), ['start'], 'a block reminds when it starts')
  ctx.updateTodo(block.id, { remind: { offsetMin: 10, at: 'both' } })
  assert.deepEqual(remindAnchorsOf(byText('时间块')), ['start', 'due'])
  // Clearing the end while the start remains refills it (the default block),
  // so a "both" rule keeps both anchors; clearing the start instead leaves
  // the due time, and "both" narrows to it.
  ctx.updateTodo(block.id, { due: null })
  assert.equal(byText('时间块').due, 1799003600000, 'the end comes back one hour after the start')
  assert.deepEqual(byText('时间块').remind, { offsetMin: 10, at: 'both' })
  ctx.updateTodo(block.id, { start: null })
  assert.deepEqual(byText('时间块').remind, { offsetMin: 10, at: 'due' })
  ctx.updateTodo(block.id, { due: null })
  assert.equal(byText('时间块').remind, undefined, 'no anchor left, no rule')
  // Delivery stamps are per anchor; a moved anchor clears them.
  const second = ctx.addTodo('块二', 1799000900000, undefined, 1799000000000, undefined, undefined, undefined, undefined, { offsetMin: 0, at: 'both' })
  assert.deepEqual(ctx.markReminded([{ id: second.id, kinds: ['start'] }], 5), [second.id])
  assert.deepEqual(byText('块二').reminded, { start: 5 })
  ctx.markReminded([{ id: second.id, kinds: ['due'] }], 6)
  assert.deepEqual(byText('块二').reminded, { start: 5, due: 6 })
  ctx.reschedule(second.id, 1799001000000)
  assert.equal(byText('块二').reminded, undefined)
  // A snooze remembers its anchor; the done state clears it.
  ctx.snoozeReminder([second.id], 1799002000000, 'start')
  assert.equal(byText('块二').snoozeKind, 'start')
  assert.throws(() => ctx.snoozeReminder([second.id], 1799002000000, 'noon'), /start or due/)
  ctx.setDone(second.id, true)
  assert.equal(byText('块二').snoozeUntil, undefined)
  // A recurring successor inherits the rule but not the stamps.
  const past = new Date(Date.now() - 2 * 3600 * 1000).getTime()
  const round = ctx.addTodo('每日块', past, undefined, past - 3600000, undefined, { freq: 'daily' }, undefined, undefined, { offsetMin: 0 })
  ctx.markReminded([{ id: round.id, kinds: ['start'] }], 7)
  const rounds = ctx.listTodos().filter((todo) => todo.text === '每日块')
  assert.equal(rounds.length, 2)
  assert.deepEqual(rounds[1].remind, { offsetMin: 0 })
  assert.equal(rounds[1].reminded, undefined)
  fs.rmSync(dir, { recursive: true, force: true })
})
