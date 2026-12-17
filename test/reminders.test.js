/**
 * Due-time reminder tests: the pure arithmetic (trigger, next point, due
 * set, notification text, quiet hours) and the dispatcher over a real store
 * in a temp directory, driven by an injected clock and fake timers so no
 * test waits. Covers one-shot delivery, the batch digest, snooze, the
 * complete action, recalls, re-arming on edits, the default offset, the
 * past-at-creation rule, missed reminders after a restart, and quiet hours.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  remindTrigger, nextReminderAt, dueKinds, dueReminders, earliestReminder, buildNotification,
  parseClock, quietBounds, inQuietHours, quietDelay, createReminderDispatcher, reminderConfig,
  labelsFor, ACTION_COMPLETE, ACTION_SNOOZE, ACTION_POSTPONE, DEFAULT_SNOOZE_MIN,
} from '../reminders.js'
import { createStore } from '../store.js'

/**
 * A fixed test clock: 2099-12-17 hh:mm host-local. The year is far ahead so
 * the store's real-clock "past at creation" rule never touches these times.
 */
function at(hh, mm, day = 17) {
  return new Date(2099, 11, day, hh, mm, 0, 0).getTime()
}
const T0 = at(10, 0)
const DAY = 24 * 60 * 60 * 1000

/** One todo fixture with a due time and a rule. */
function todo(extra) {
  return { id: 't', text: '周报', done: false, due: at(12, 0), remind: { offsetMin: 30 }, ...extra }
}

// ── Pure arithmetic ──

test('remindTrigger counts back from each anchor the rule names, else from the smart one', () => {
  // A deadline-only todo anchors on its due time.
  assert.equal(remindTrigger(todo()), at(11, 30))
  assert.equal(remindTrigger(todo(), 'due'), at(11, 30))
  assert.equal(remindTrigger(todo(), 'start'), undefined, 'no start time to anchor on')
  // A time block (start + due) anchors on its start by default, like a calendar event.
  const block = todo({ start: at(11, 0) })
  assert.equal(remindTrigger(block), at(10, 30), 'the smart anchor is the start')
  assert.equal(remindTrigger(block, 'start'), at(10, 30))
  assert.equal(remindTrigger(block, 'due'), at(11, 30))
  assert.equal(remindTrigger(todo({ start: at(11, 0), remind: { offsetMin: 0, at: 'both' } }), 'due'), at(12, 0))
  assert.equal(remindTrigger(todo({ remind: { offsetMin: 30, at: 'start' } }), 'start'), undefined)
  assert.equal(remindTrigger(todo({ remind: { offsetMin: 30, at: 'start' } })), at(11, 30), 'at: start without a start falls back to due')
  // A start-only todo anchors on its start.
  assert.equal(remindTrigger(todo({ due: undefined, start: at(9, 0) })), at(8, 30))
  assert.equal(remindTrigger({ id: 'x', text: 'x', done: false, due: at(12, 0) }), undefined)
  assert.equal(remindTrigger(todo({ due: undefined })), undefined)
  assert.equal(remindTrigger(todo({ remind: { offsetMin: 0 } })), at(12, 0))
})

test('nextReminderAt: pending trigger, due now, delivered per anchor, snoozed, done', () => {
  assert.equal(nextReminderAt(todo(), T0), at(11, 30))
  assert.equal(nextReminderAt(todo(), at(11, 45)), at(11, 45), 'a passed point is due now')
  assert.equal(nextReminderAt(todo({ reminded: { due: at(11, 30) } }), at(13, 0)), undefined)
  assert.equal(nextReminderAt(todo({ reminded: { due: at(11, 30) }, snoozeUntil: at(13, 10) }), at(13, 0)), at(13, 10))
  assert.equal(nextReminderAt(todo({ reminded: { due: at(11, 30) }, snoozeUntil: at(13, 10) }), at(13, 10)), at(13, 10))
  assert.equal(nextReminderAt(todo({ done: true }), T0), undefined)
  assert.equal(nextReminderAt({ id: 'x', text: 'x', done: false, due: at(12, 0) }, T0), undefined)
  // A block with both anchors: the start reminder goes first, then the due one.
  const both = todo({ start: at(11, 0), remind: { offsetMin: 0, at: 'both' } })
  assert.equal(nextReminderAt(both, T0), at(11, 0))
  assert.equal(nextReminderAt({ ...both, reminded: { start: at(11, 0) } }, at(11, 30)), at(12, 0))
  assert.equal(nextReminderAt({ ...both, reminded: { start: at(11, 0), due: at(12, 0) } }, at(13, 0)), undefined)
})

test('dueKinds, dueReminders and earliestReminder pick the open, pending anchors in order', () => {
  const a = todo({ id: 'a', due: at(15, 0), remind: { offsetMin: 0 } })
  const b = todo({ id: 'b', due: at(9, 0), remind: { offsetMin: 60 } })
  const c = todo({ id: 'c', due: at(9, 30), remind: { offsetMin: 60 }, reminded: { due: T0 } })
  const d = todo({ id: 'd', due: at(9, 40), remind: { offsetMin: 60 }, done: true })
  const e = todo({ id: 'e', due: at(20, 0), remind: { offsetMin: 0 } })
  const list = [a, b, c, d, e]
  assert.deepEqual(dueReminders(list, at(12, 0)).map((entry) => [entry.todo.id, entry.kinds]), [['b', ['due']]], 'only the morning todo has passed at noon')
  assert.deepEqual(dueReminders(list, at(15, 0)).map((entry) => entry.todo.id), ['b', 'a'])
  assert.equal(earliestReminder(list, at(8, 0)), at(8, 0))
  assert.equal(earliestReminder(list, at(12, 0)), at(12, 0), 'b was never delivered, so it is due now')
  assert.equal(earliestReminder([a, c, d, e], at(12, 0)), at(15, 0), 'with b delivered, a is next')
  assert.equal(earliestReminder([e], at(12, 0)), at(20, 0))
  assert.equal(earliestReminder([c, d], at(12, 0)), undefined)
  // A "both" block past both anchors fires both at once, start first.
  const both = todo({ id: 'both', start: at(11, 0), remind: { offsetMin: 0, at: 'both' } })
  assert.deepEqual(dueKinds(both, at(11, 0)), ['start'])
  assert.deepEqual(dueKinds(both, at(12, 0)), ['start', 'due'])
  assert.deepEqual(dueKinds({ ...both, reminded: { start: at(11, 0) } }, at(12, 0)), ['due'])
  assert.deepEqual(dueKinds({ ...both, snoozeUntil: at(13, 0), snoozeKind: 'start' }, at(13, 0)), ['start'], 'a snooze re-fires as its anchor')
  assert.deepEqual(dueKinds(both, T0), [])
})

test('buildNotification words a start, a due, a block, and digests in zh and en', () => {
  const zh = labelsFor('zh')
  const one = buildNotification([{ todo: todo({ planId: 'p1' }), kinds: ['due'] }], { id: 'n1', now: T0, labels: zh, planTitleOf: () => 'Q4 复盘' })
  assert.equal(one.id, 'n1')
  assert.deepEqual(one.todoIds, ['t'])
  assert.deepEqual(one.entries, [{ id: 't', kinds: ['due'] }])
  assert.equal(one.title, '即将到期：周报')
  assert.equal(one.body, '12:00 到期 · 计划：Q4 复盘')
  assert.deepEqual(one.actions, ['完成', '推迟 10 分钟', '推迟到明天'])
  assert.equal(one.app, '计划助手')
  const dueNow = buildNotification([{ todo: todo({ remind: { offsetMin: 0 } }), kinds: ['due'] }], { labels: zh, planTitleOf: () => undefined })
  assert.equal(dueNow.title, '到期了：周报')
  assert.equal(dueNow.body, '12:00 到期')
  const start = buildNotification([{ todo: todo({ start: at(14, 0), remind: { offsetMin: 0 } }), kinds: ['start'] }], { labels: zh })
  assert.equal(start.title, '开始时间到了：周报')
  assert.equal(start.body, '14:00 开始')
  const startSoon = buildNotification([{ todo: todo({ start: at(14, 0), remind: { offsetMin: 10 } }), kinds: ['start'] }], { labels: labelsFor('en') })
  assert.equal(startSoon.title, 'Starting soon: 周报')
  assert.equal(startSoon.body, 'starts 14:00')
  const manyDue = buildNotification([1, 2, 3, 4, 5, 6, 7].map((n) => ({ todo: todo({ id: 't' + n, text: '任务' + n }), kinds: ['due'] })), { labels: zh })
  assert.equal(manyDue.title, '7 项待办到期')
  assert.equal(manyDue.body, '任务1、任务2、任务3、任务4、任务5…等 2 项')
  const manyStart = buildNotification([{ todo: todo({ id: 'a' }), kinds: ['start'] }, { todo: todo({ id: 'b' }), kinds: ['start'] }], { labels: zh })
  assert.equal(manyStart.title, '2 项待办开始')
  const mixed = buildNotification([{ todo: todo({ id: 'a' }), kinds: ['start'] }, { todo: todo({ id: 'b' }), kinds: ['due'] }], { labels: labelsFor('en') })
  assert.equal(mixed.title, '2 reminders')
  const en = buildNotification([{ todo: todo(), kinds: ['due'] }], { labels: labelsFor('en'), snoozeMinutes: 15 })
  assert.equal(en.title, 'Due soon: 周报')
  assert.equal(en.actions[1], 'Postpone 15 min')
  const snoozed = buildNotification([{ todo: todo({ reminded: { due: T0 }, snoozeUntil: T0 }), kinds: ['due'] }], { labels: zh, snoozed: true })
  assert.equal(snoozed.title, '已稍后提醒：到期了：周报')
  assert.equal(buildNotification([], { labels: zh }).todoIds.length, 0)
})

test('quiet hours parse, wrap midnight, and delay a point to the window end', () => {
  assert.equal(parseClock('22:00'), 1320)
  assert.equal(parseClock('8:05'), 485)
  assert.equal(parseClock('24:00'), undefined)
  assert.equal(parseClock('nope'), undefined)
  assert.deepEqual(quietBounds({ from: '22:00', to: '08:00' }), { from: 1320, to: 480 })
  assert.equal(quietBounds({ from: '22:00' }), undefined)
  assert.equal(quietBounds({ from: '08:00', to: '08:00' }), undefined)
  const night = quietBounds({ from: '22:00', to: '08:00' })
  assert.equal(inQuietHours(at(23, 30), night), true)
  assert.equal(inQuietHours(at(7, 59), night), true)
  assert.equal(inQuietHours(at(8, 0), night), false)
  assert.equal(inQuietHours(at(21, 59), night), false)
  assert.equal(inQuietHours(at(12, 0), undefined), false)
  assert.equal(quietDelay(at(23, 30), night), at(8, 0, 18), 'a point before midnight waits for the next morning')
  assert.equal(quietDelay(at(6, 0), night), at(8, 0), 'a point after midnight waits for the same morning')
  assert.equal(quietDelay(at(12, 0), night), at(12, 0))
  const day = quietBounds({ from: '12:00', to: '14:00' })
  assert.equal(quietDelay(at(13, 0), day), at(14, 0))
})

// ── Dispatcher over a real store ──

/** Fake timers the tests fire by hand: armed callbacks in a list. */
function fakeTimers() {
  const armed = []
  return {
    armed,
    setTimer(callback, delay) { const entry = { callback, delay }; armed.push(entry); return entry },
    clearTimer(entry) { const index = armed.indexOf(entry); if (index >= 0) armed.splice(index, 1) },
    fire() { const entry = armed.shift(); assert.ok(entry, 'a timer is armed'); entry.callback() },
  }
}

/** A store in its own temp directory, a movable clock, fake timers, and the notifications sent. */
function harness(options = {}, storeOptions) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-assistant-reminders-'))
  const file = path.join(dir, 'plans.json')
  const store = storeOptions === undefined
    ? createStore(file, path.join(dir, 'no-legacy.json'))
    : createStore(file, path.join(dir, 'no-legacy.json'), storeOptions)
  const clock = { now: options.now ?? T0 }
  const timers = fakeTimers()
  const sent = []
  const dispatcher = createReminderDispatcher({
    store,
    notify: (message) => { sent.push(message); return true },
    now: () => clock.now,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    ...options.dispatcher,
  })
  return { dir, file, store, clock, timers, sent, dispatcher, cleanup() { dispatcher.dispose(); fs.rmSync(dir, { recursive: true, force: true }) } }
}

test('the dispatcher arms one timer for the earliest point, fires once, and re-arms', () => {
  const h = harness()
  const first = h.store.addTodo('周报', at(12, 0), undefined, undefined, undefined, undefined, undefined, undefined, { offsetMin: 30 })
  h.store.addTodo('晚课', at(18, 0), undefined, undefined, undefined, undefined, undefined, undefined, { offsetMin: 0 })
  // Creating the first todo armed a timer before the second existed; the
  // second revision re-armed it. Exactly one timer stands, for 11:30.
  assert.equal(h.timers.armed.length, 1)
  assert.equal(h.timers.armed[0].delay, at(11, 30) - T0)
  h.clock.now = at(11, 30)
  h.timers.fire()
  assert.equal(h.sent.length, 1)
  assert.equal(h.sent[0].kind, 'show')
  assert.equal(h.sent[0].todoIds.length, 1)
  assert.equal(h.sent[0].todoIds[0], first.id)
  assert.equal(h.sent[0].title, '即将到期：周报')
  assert.equal(h.store.listTodos().find((one) => one.id === first.id).reminded.due, at(11, 30))
  // Next timer: the evening todo, at 18:00.
  assert.equal(h.timers.armed.length, 1)
  assert.equal(h.timers.armed[0].delay, at(18, 0) - at(11, 30))
  // The same tick again delivers nothing new.
  assert.equal(h.dispatcher.tick(), null)
  assert.equal(h.sent.length, 1)
  h.cleanup()
})

test('todos due in the same tick share one digest notification', () => {
  const h = harness()
  h.store.addTodos([
    { text: '步骤一', due: at(12, 0), remind: { offsetMin: 0 } },
    { text: '步骤二', due: at(12, 0), remind: { offsetMin: 0 } },
  ])
  h.clock.now = at(12, 0)
  const note = h.dispatcher.tick()
  assert.equal(note.title, '2 项待办到期')
  assert.equal(note.body, '步骤一、步骤二')
  assert.equal(h.sent.length, 1)
  h.cleanup()
})

test('a rule applied later re-arms; a moved due time re-arms too', () => {
  const h = harness()
  const added = h.store.addTodo('周报', at(12, 0))
  assert.equal(h.timers.armed.length, 0, 'no rule, nothing to wait for')
  h.store.updateTodo(added.id, { remind: { offsetMin: 60 } })
  assert.equal(h.timers.armed.length, 1)
  assert.equal(h.timers.armed[0].delay, at(11, 0) - T0)
  h.store.updateTodo(added.id, { due: at(16, 0) })
  assert.equal(h.timers.armed.length, 1)
  assert.equal(h.timers.armed[0].delay, at(15, 0) - T0)
  h.store.updateTodo(added.id, { remind: null })
  assert.equal(h.timers.armed.length, 0)
  h.cleanup()
})

test('the complete action finishes the toast todos and recalls the toast', () => {
  const h = harness()
  h.store.addTodos([
    { text: '步骤一', due: at(12, 0), remind: { offsetMin: 0 } },
    { text: '步骤二', due: at(12, 0), remind: { offsetMin: 0 } },
  ])
  h.clock.now = at(12, 0)
  const note = h.dispatcher.tick()
  assert.equal(h.dispatcher.onAction(note.id, ACTION_COMPLETE), true)
  assert.equal(h.store.listTodos().every((one) => one.done), true)
  assert.deepEqual(h.sent.at(-1), { kind: 'close', id: note.id })
  assert.equal(h.timers.armed.length, 0)
  assert.equal(h.dispatcher.onAction('unknown-toast', ACTION_COMPLETE), false)
  h.cleanup()
})

test('the postpone-by-minutes action moves the todo and re-fires at the new time', () => {
  const h = harness()
  h.store.addTodo('周报', at(12, 0), undefined, undefined, undefined, undefined, undefined, undefined, { offsetMin: 0 })
  h.clock.now = at(12, 0)
  const note = h.dispatcher.tick()
  assert.equal(h.dispatcher.onAction(note.id, ACTION_SNOOZE), true)
  const moved = h.store.listTodos()[0]
  assert.equal(moved.due, at(12, 10), 'the todo itself moves by the interval')
  assert.equal(moved.reminded, undefined, 'the moved anchor re-arms the reminder')
  assert.deepEqual(h.sent.at(-1), { kind: 'close', id: note.id }, 'the card is recalled')
  assert.equal(h.timers.armed.length, 1)
  assert.equal(h.timers.armed[0].delay, DEFAULT_SNOOZE_MIN * 60000)
  h.clock.now = at(12, 10)
  h.timers.fire()
  assert.equal(h.sent.length, 3)
  assert.equal(h.sent[2].title, '到期了：周报', 'the new time reads as an ordinary due reminder')
  assert.equal(h.sent[2].body, '12:10 到期')
  assert.equal(h.store.listTodos()[0].reminded.due, at(12, 10))
  assert.equal(h.timers.armed.length, 0)
  h.cleanup()
})

test('an API snooze keeps the time and re-fires with the snoozed wording', () => {
  const h = harness()
  h.store.addTodo('周报', at(12, 0), undefined, undefined, undefined, undefined, undefined, undefined, { offsetMin: 0 })
  h.clock.now = at(12, 0)
  h.dispatcher.tick()
  h.store.snoozeReminder(h.store.listTodos()[0].id, at(12, 10), 'due')
  assert.equal(h.timers.armed.length, 1)
  assert.equal(h.timers.armed[0].delay, DEFAULT_SNOOZE_MIN * 60000)
  h.clock.now = at(12, 10)
  h.timers.fire()
  assert.equal(h.sent.at(-1).title, '已稍后提醒：到期了：周报')
  const todo = h.store.listTodos()[0]
  assert.equal(todo.due, at(12, 0), 'a snooze never moves the todo')
  assert.equal(todo.snoozeUntil, undefined, 'delivery clears the snooze')
  assert.equal(todo.reminded.due, at(12, 10))
  h.cleanup()
})

test('the postpone action moves the toast todos to tomorrow and recalls the toast', () => {
  const h = harness()
  h.store.addTodo('周报', at(12, 0), undefined, undefined, undefined, undefined, undefined, undefined, { offsetMin: 0 })
  h.clock.now = at(12, 0)
  const note = h.dispatcher.tick()
  assert.equal(h.dispatcher.onAction(note.id, ACTION_POSTPONE), true)
  const todo = h.store.listTodos()[0]
  assert.equal(todo.due, at(12, 0, 18), 'a whole local day later, same clock time')
  assert.equal(todo.reminded, undefined, 'the moved anchor re-arms the reminder')
  assert.deepEqual(h.sent.at(-1), { kind: 'close', id: note.id })
  assert.equal(h.timers.armed.length, 1)
  assert.equal(h.timers.armed[0].delay, at(12, 0, 18) - at(12, 0))
  assert.equal(h.dispatcher.onAction(note.id, ACTION_POSTPONE), false, 'the toast is gone')
  h.cleanup()
})

test('reminderConfig reads the row and falls back on malformed values', () => {
  assert.deepEqual(reminderConfig({}), { defaultRemindOffsetMin: 0, quietHours: undefined, snoozeMinutes: 10, language: 'zh', channel: 'auto' })
  assert.deepEqual(
    reminderConfig({ defaultRemindOffsetMin: 30, quietHours: { from: '22:00', to: '08:00' }, snoozeMinutes: 15, language: 'en', reminderChannel: 'native' }),
    { defaultRemindOffsetMin: 30, quietHours: { from: '22:00', to: '08:00' }, snoozeMinutes: 15, language: 'en', channel: 'native' },
  )
  assert.deepEqual(
    reminderConfig({ defaultRemindOffsetMin: -5, quietHours: { from: 'x', to: '08:00' }, snoozeMinutes: 0, language: 'fr', reminderChannel: 'window!' }),
    { defaultRemindOffsetMin: 0, quietHours: undefined, snoozeMinutes: 10, language: 'zh', channel: 'auto' },
  )
  assert.equal(reminderConfig({ defaultRemindOffsetMin: null }).defaultRemindOffsetMin, null)
  assert.equal(reminderConfig({ reminderChannel: 'window' }).channel, 'window')
})

test('a toast is recalled when its todo is finished elsewhere', () => {
  const h = harness()
  const added = h.store.addTodo('周报', at(12, 0), undefined, undefined, undefined, undefined, undefined, undefined, { offsetMin: 0 })
  h.clock.now = at(12, 0)
  const note = h.dispatcher.tick()
  assert.equal(h.dispatcher.toastOf(added.id), note.id)
  h.store.toggle(added.id)
  assert.deepEqual(h.sent.at(-1), { kind: 'close', id: note.id })
  assert.equal(h.dispatcher.toastOf(added.id), undefined)
  // Removing it would have recalled it the same way; nothing is left to do.
  h.store.toggle(added.id)
  assert.equal(h.sent.length, 2)
  h.cleanup()
})

test('a todo created with a passed reminder point never fires', () => {
  // The store judges "past" on the real clock, so the due time is real-relative.
  const real = Date.now()
  const h = harness({ dispatcher: { now: () => Date.now() } })
  const added = h.store.addTodo('已经过了', real - 3600 * 1000, undefined, undefined, undefined, undefined, undefined, undefined, { offsetMin: 30 })
  assert.ok(added.reminded.due >= real && added.reminded.due <= Date.now(), 'stamped as delivered at creation')
  assert.equal(h.timers.armed.length, 0)
  assert.equal(h.dispatcher.tick(), null)
  assert.equal(h.sent.length, 0)
  h.cleanup()
})

test('the store default applies to new timed todos only, and needs no caller', () => {
  const h = harness({}, { defaultRemindOffsetMin: 0 })
  const timed = h.store.addTodo('带时间', at(14, 0))
  const undated = h.store.addTodo('无时间')
  assert.deepEqual(timed.remind, { offsetMin: 0 })
  assert.equal(undated.remind, undefined)
  assert.equal(h.timers.armed.length, 1)
  assert.equal(h.timers.armed[0].delay, at(14, 0) - T0)
  h.cleanup()
})

test('a generated time block reminds when it starts, and with at: both also when it is due', () => {
  const h = harness({}, { defaultRemindOffsetMin: 0 })
  const block = h.store.addTodo('设计评审', at(12, 0), undefined, at(11, 0))
  assert.deepEqual(block.remind, { offsetMin: 0 }, 'the default rule names no anchor: the block picks its start')
  assert.equal(h.timers.armed.length, 1)
  assert.equal(h.timers.armed[0].delay, at(11, 0) - T0, 'the first reminder is the start, like a calendar event')
  // The user asks for both anchors before anything fired.
  h.store.updateTodo(block.id, { remind: { offsetMin: 0, at: 'both' } })
  assert.equal(h.timers.armed.length, 1)
  assert.equal(h.timers.armed[0].delay, at(11, 0) - T0)
  h.clock.now = at(11, 0)
  h.timers.fire()
  assert.equal(h.sent.length, 1)
  assert.equal(h.sent[0].title, '开始时间到了：设计评审')
  assert.equal(h.sent[0].body, '11:00 开始')
  assert.deepEqual(h.store.listTodos()[0].reminded, { start: at(11, 0) })
  assert.equal(h.timers.armed.length, 1)
  assert.equal(h.timers.armed[0].delay, at(12, 0) - at(11, 0), 'the due reminder follows')
  h.clock.now = at(12, 0)
  h.timers.fire()
  assert.equal(h.sent.length, 2)
  assert.equal(h.sent[1].title, '到期了：设计评审')
  assert.deepEqual(h.store.listTodos()[0].reminded, { start: at(11, 0), due: at(12, 0) })
  assert.equal(h.timers.armed.length, 0)
  h.cleanup()
})

test('a postponed start reminder moves the block and fires again at its new start', () => {
  const h = harness({}, { defaultRemindOffsetMin: 0 })
  h.store.addTodo('设计评审', at(12, 0), undefined, at(11, 0))
  h.clock.now = at(11, 0)
  const note = h.dispatcher.tick()
  assert.equal(note.title, '开始时间到了：设计评审')
  assert.equal(h.dispatcher.onAction(note.id, ACTION_SNOOZE), true)
  const todo = h.store.listTodos()[0]
  assert.equal(todo.start, at(11, 10), 'start and due move together')
  assert.equal(todo.due, at(12, 10))
  h.clock.now = at(11, 10)
  h.timers.fire()
  assert.equal(h.sent.at(-1).title, '开始时间到了：设计评审')
  assert.equal(h.sent.at(-1).body, '11:10 开始')
  h.cleanup()
})

test('a reminder missed while the Host was down fires on the first tick after restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-assistant-reminders-'))
  const file = path.join(dir, 'plans.json')
  const legacy = path.join(dir, 'no-legacy.json')
  createStore(file, legacy).addTodo('错过的', at(12, 0), undefined, undefined, undefined, undefined, undefined, undefined, { offsetMin: 0 })
  // A later Host run opens the same file at 15:00.
  const clock = { now: at(15, 0) }
  const sent = []
  const timers = fakeTimers()
  const dispatcher = createReminderDispatcher({
    store: createStore(file, legacy),
    notify: (message) => { sent.push(message) },
    now: () => clock.now,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  })
  assert.equal(timers.armed.length, 1)
  assert.equal(timers.armed[0].delay, 250, 'a passed point is due at once')
  timers.fire()
  assert.equal(sent.length, 1)
  assert.match(sent[0].title, /到期了：错过的/)
  dispatcher.dispose()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('quiet hours hold a due reminder until the window ends', () => {
  const h = harness({ now: at(23, 0) }, undefined)
  // Only the quiet-hours dispatcher may react to this store.
  h.dispatcher.dispose()
  h.timers.armed.length = 0
  const withQuiet = createReminderDispatcher({
    store: h.store,
    notify: (message) => h.sent.push(message),
    quietHours: { from: '22:00', to: '08:00' },
    now: () => h.clock.now,
    setTimer: h.timers.setTimer,
    clearTimer: h.timers.clearTimer,
  })
  h.store.addTodo('深夜任务', at(23, 30), undefined, undefined, undefined, undefined, undefined, undefined, { offsetMin: 0 })
  h.clock.now = at(23, 30)
  assert.equal(withQuiet.tick(), null, 'inside the window nothing fires')
  assert.equal(h.sent.length, 0)
  assert.equal(h.timers.armed.at(-1).delay, at(8, 0, 18) - at(23, 30), 're-armed for the window end, tomorrow morning')
  h.clock.now = at(8, 0, 18)
  h.timers.fire()
  assert.equal(h.sent.length, 1)
  assert.equal(h.sent[0].title, '到期了：深夜任务')
  withQuiet.dispose()
  h.cleanup()
})

test('dispose disarms the timer and stops reacting to the store', () => {
  const h = harness()
  h.dispatcher.dispose()
  h.store.addTodo('周报', at(12, 0), undefined, undefined, undefined, undefined, undefined, undefined, { offsetMin: 0 })
  assert.equal(h.timers.armed.length, 0)
  assert.equal(h.dispatcher.tick(), null)
  h.cleanup()
})
