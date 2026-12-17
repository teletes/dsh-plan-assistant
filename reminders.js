/**
 * Time reminders: the pure schedule arithmetic and the Host-side dispatcher
 * that fires them (design B of docs/REMINDER-DESIGN.zh.md).
 *
 * A todo carries an optional `remind: { offsetMin, at? }` rule (store.js).
 * Its reminder fires `offsetMin` minutes before each anchor the rule names:
 * the start time — the way a calendar event reminds, "time to begin" — the
 * due time, or both. Without `at` the anchor is chosen by the todo: its
 * start time when it has one, else its due time, so a generated time block
 * (09:00–10:00) reminds at 09:00 and a deadline-only todo at its deadline.
 * The dispatcher records each delivery as a `reminded[kind]` stamp on the
 * todo, so every anchor fires once. Moving an anchor (edit, reschedule,
 * postpone) clears the stamps and re-arms them; a snoozed reminder keeps
 * the todo's `snoozeUntil` / `snoozeKind` and fires again then as that
 * anchor. Everything the dispatcher decides lives on the todo, so a Host
 * restart resumes from the file: a reminder whose point passed while the
 * Host was down is simply due at the next tick.
 *
 * The pure half (anchors, triggers, next point, the due set, the
 * notification text, quiet hours) has no collaborators and is unit-tested
 * directly. The dispatcher half (`createReminderDispatcher`) owns exactly
 * one timer for the earliest next point, re-armed after every store revision
 * (the same revisions the panel's SSE route streams), and batches everything
 * due in one tick into one notification — a plan whose five steps share a
 * start time is one card, not five. Its collaborators (clock, timers, the
 * notify sink) are injected, so the tests drive it without waiting.
 *
 * Delivery is the caller's business: `notify({ kind: 'show', … })` reaches
 * the companion's reminder card (a small always-on-top window at the
 * bottom-right of the screen with the action buttons; a native notification
 * on macOS or on request), and `notify({ kind: 'close', id })` recalls a
 * card whose todos were finished or removed elsewhere. The card's actions
 * come back through `onAction`: index 0 completes every todo of that
 * delivery, index 1 postpones them by the snooze interval (their time moves
 * with it, so the reminder fires again at the new time), index 2 postpones
 * them to tomorrow.
 */
import { MAX_REMIND_OFFSET_MIN, remindAnchorsOf } from './store.js'

/** The offsets the panel's segmented control offers, in minutes. */
export const REMIND_OFFSETS = [0, 10, 30, 60, 1440]
/** Default snooze: the "稍后" action re-fires this many minutes later. */
export const DEFAULT_SNOOZE_MIN = 10
/** Shortest delay the dispatcher arms a timer for. */
export const MIN_TIMER_MS = 250
/** Longest delay a timer takes (setTimeout's 32-bit cap); longer waits re-arm. */
export const MAX_TIMER_MS = 2 ** 31 - 1
/** Card action indices, in the order the notification lists them. */
export const ACTION_COMPLETE = 0
export const ACTION_SNOOZE = 1
export const ACTION_POSTPONE = 2

/** The time of one anchor kind on a todo: `start` → its start time, else its due time. */
export function anchorTime(todo, kind) {
  return kind === 'start' ? todo.start : todo.due
}

/**
 * The moment one anchor's reminder fires — its time minus the offset — or
 * undefined when the todo has no rule or no such time. Without `kind`, the
 * earliest anchor not yet delivered.
 */
export function remindTrigger(todo, kind) {
  if (todo === undefined || todo === null || todo.remind === undefined) return undefined
  if (kind === undefined) {
    let best
    for (const one of remindAnchorsOf(todo)) {
      if (todo.reminded !== undefined && todo.reminded[one] !== undefined) continue
      const trigger = remindTrigger(todo, one)
      if (trigger !== undefined && (best === undefined || trigger < best)) best = trigger
    }
    return best
  }
  const anchor = anchorTime(todo, kind)
  return anchor === undefined ? undefined : anchor - todo.remind.offsetMin * 60000
}

/**
 * When the dispatcher next has to act on one todo: a pending snooze wins,
 * then the earliest anchor whose reminder has not been delivered yet;
 * undefined once every anchor is delivered, or for a done todo, or one
 * without a rule. A time at or before `now` means "due now".
 */
export function nextReminderAt(todo, now) {
  if (todo.done || todo.remind === undefined) return undefined
  if (todo.snoozeUntil !== undefined) return todo.snoozeUntil <= now ? now : todo.snoozeUntil
  const trigger = remindTrigger(todo)
  if (trigger === undefined) return undefined
  return trigger <= now ? now : trigger
}

/**
 * The anchors of one todo whose reminder is due now: the snoozed anchor
 * when a snooze has elapsed, else every undelivered anchor at or past its
 * trigger. Empty when nothing is due.
 */
export function dueKinds(todo, now) {
  if (todo.done || todo.remind === undefined) return []
  if (todo.snoozeUntil !== undefined) return todo.snoozeUntil <= now ? [todo.snoozeKind === 'start' ? 'start' : 'due'] : []
  const kinds = []
  for (const kind of remindAnchorsOf(todo)) {
    if (todo.reminded !== undefined && todo.reminded[kind] !== undefined) continue
    const trigger = remindTrigger(todo, kind)
    if (trigger !== undefined && trigger <= now) kinds.push(kind)
  }
  return kinds
}

/**
 * The open todos with a reminder due at `now`, as `[{ todo, kinds }]` with
 * the anchors that fired, earliest anchor first.
 */
export function dueReminders(todos, now) {
  return todos
    .map((todo) => ({ todo, kinds: dueKinds(todo, now) }))
    .filter((entry) => entry.kinds.length > 0)
    .sort((left, right) => (anchorTime(left.todo, left.kinds[0]) ?? 0) - (anchorTime(right.todo, right.kinds[0]) ?? 0))
}

/** The earliest next reminder over the list, or undefined when nothing is pending. */
export function earliestReminder(todos, now) {
  let best
  for (const todo of todos) {
    const at = nextReminderAt(todo, now)
    if (at !== undefined && (best === undefined || at < best)) best = at
  }
  return best
}

/** Two-digit zero padding. */
function pad2(value) {
  return String(value).padStart(2, '0')
}

/** Host-local clock label `HH:MM` of one time. */
export function clockLabel(ms) {
  const date = new Date(ms)
  return pad2(date.getHours()) + ':' + pad2(date.getMinutes())
}

/**
 * Parse a `HH:MM` quiet-hours bound into minutes since midnight, or
 * undefined when malformed.
 */
export function parseClock(value) {
  if (typeof value !== 'string') return undefined
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (match === null) return undefined
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (hours > 23 || minutes > 59) return undefined
  return hours * 60 + minutes
}

/** Normalize a quiet-hours config `{ from, to }` into minute bounds, or undefined when incomplete. */
export function quietBounds(quiet) {
  if (quiet === null || typeof quiet !== 'object') return undefined
  const from = parseClock(quiet.from)
  const to = parseClock(quiet.to)
  if (from === undefined || to === undefined || from === to) return undefined
  return { from, to }
}

/**
 * True when `ms` sits inside the quiet window. A window whose end is before
 * its start wraps midnight (22:00 → 08:00).
 */
export function inQuietHours(ms, bounds) {
  if (bounds === undefined) return false
  const date = new Date(ms)
  const minute = date.getHours() * 60 + date.getMinutes()
  if (bounds.from < bounds.to) return minute >= bounds.from && minute < bounds.to
  return minute >= bounds.from || minute < bounds.to
}

/**
 * The moment a reminder due at `ms` may fire: `ms` itself, or the end of
 * the quiet window it falls in (a window that wraps midnight ends tomorrow).
 */
export function quietDelay(ms, bounds) {
  if (!inQuietHours(ms, bounds)) return ms
  const date = new Date(ms)
  const end = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0)
  end.setMinutes(bounds.to)
  if (end.getTime() <= ms) end.setDate(end.getDate() + 1)
  return end.getTime()
}

/** The notification strings, by the plugin's language. */
export const REMINDER_LABELS = {
  zh: {
    app: '计划助手',
    dueNow: '到期了',
    dueSoon: '即将到期',
    startingNow: '开始时间到了',
    startingSoon: '即将开始',
    digest: '{count} 项待办到期',
    digestStart: '{count} 项待办开始',
    digestMixed: '{count} 项提醒',
    dueAt: '{time} 到期',
    startsAt: '{time} 开始',
    plan: '计划：{title}',
    snoozed: '已稍后提醒',
    complete: '完成',
    snooze: '推迟 {minutes} 分钟',
    postpone: '推迟到明天',
    more: '…等 {count} 项',
    join: '、',
    colon: '：',
  },
  en: {
    app: 'Plan assistant',
    dueNow: 'Due now',
    dueSoon: 'Due soon',
    startingNow: 'Starting now',
    startingSoon: 'Starting soon',
    digest: '{count} todos due',
    digestStart: '{count} todos starting',
    digestMixed: '{count} reminders',
    dueAt: 'due {time}',
    startsAt: 'starts {time}',
    plan: 'Plan: {title}',
    snoozed: 'snoozed',
    complete: 'Done',
    snooze: 'Postpone {minutes} min',
    postpone: 'Postpone to tomorrow',
    more: '… and {count} more',
    join: ', ',
    colon: ': ',
  },
}

/** Fill `{name}` placeholders of one label. */
function fill(template, values) {
  return template.replace(/\{(\w+)\}/g, (_match, key) => (values[key] !== undefined ? String(values[key]) : _match))
}

/** The label set for a language, zh for anything unknown. */
export function labelsFor(language) {
  return language === 'en' ? REMINDER_LABELS.en : REMINDER_LABELS.zh
}

/**
 * The reminder settings from the Loader row's config: the default offset for
 * new timed todos (a number; null adds none; unset means 0, at the due
 * time), the quiet window, the snooze length, the notification language, and
 * the companion's delivery channel (`auto` — its own toast window on
 * Windows and Linux, native notifications on macOS — or `window` / `native`
 * to force one). Malformed values fall back to the defaults rather than
 * refusing the row.
 */
export function reminderConfig(config) {
  const source = config !== null && typeof config === 'object' ? config : {}
  const offset = source.defaultRemindOffsetMin
  const snooze = source.snoozeMinutes
  const channel = source.reminderChannel
  return {
    defaultRemindOffsetMin: offset === null ? null
      : Number.isFinite(offset) && offset >= 0 && offset <= MAX_REMIND_OFFSET_MIN ? Math.round(offset) : 0,
    quietHours: quietBounds(source.quietHours) === undefined ? undefined : { from: source.quietHours.from, to: source.quietHours.to },
    snoozeMinutes: Number.isFinite(snooze) && snooze >= 1 && snooze <= 1440 ? Math.round(snooze) : DEFAULT_SNOOZE_MIN,
    language: source.language === 'en' ? 'en' : 'zh',
    channel: channel === 'window' || channel === 'native' ? channel : 'auto',
  }
}

/**
 * One notification for the reminders due in this tick. A single todo gets
 * its own line, worded for the anchor that fired — "time to start" or
 * "due" — with its anchor time and plan; several share one digest naming
 * the first few, so a batch never becomes a burst.
 * @param entries - `[{ todo, kinds }]` from `dueReminders`.
 * @param options - `{ id, now, labels, planTitleOf, snoozed?, snoozeMinutes? }`.
 * @returns `{ id, app, todoIds, entries: [{ id, kinds }], title, body, actions }`.
 */
export function buildNotification(entries, options = {}) {
  const labels = options.labels ?? REMINDER_LABELS.zh
  const planTitleOf = typeof options.planTitleOf === 'function' ? options.planTitleOf : () => undefined
  const id = options.id ?? 'plan-reminder-' + (options.now ?? Date.now()).toString(36)
  const actions = [
    labels.complete,
    fill(labels.snooze, { minutes: options.snoozeMinutes ?? DEFAULT_SNOOZE_MIN }),
    labels.postpone,
  ]
  if (entries.length === 0) return { id, app: labels.app, todoIds: [], entries: [], title: labels.app, body: '', actions }
  const snoozed = options.snoozed === true
  const kindOf = (entry) => (entry.kinds[0] === 'start' ? 'start' : 'due')
  const headOf = (entry) => {
    const soon = entry.todo.remind.offsetMin > 0 && !snoozed
    if (kindOf(entry) === 'start') return soon ? labels.startingSoon : labels.startingNow
    return soon ? labels.dueSoon : labels.dueNow
  }
  const line = (entry) => {
    const todo = entry.todo
    const parts = []
    if (kindOf(entry) === 'start') parts.push(fill(labels.startsAt, { time: clockLabel(todo.start) }))
    else parts.push(fill(labels.dueAt, { time: clockLabel(todo.due) }))
    const plan = todo.planId !== undefined ? planTitleOf(todo.planId) : undefined
    if (plan !== undefined) parts.push(fill(labels.plan, { title: plan }))
    return parts.join(' · ')
  }
  let title
  let body
  if (entries.length === 1) {
    const entry = entries[0]
    title = (snoozed ? labels.snoozed + labels.colon : '') + headOf(entry) + labels.colon + entry.todo.text
    body = line(entry)
  } else {
    const starts = entries.filter((entry) => kindOf(entry) === 'start').length
    const template = starts === entries.length ? labels.digestStart : starts === 0 ? labels.digest : labels.digestMixed
    title = fill(template, { count: entries.length })
    const shown = entries.slice(0, 5).map((entry) => entry.todo.text)
    body = shown.join(labels.join) + (entries.length > 5 ? labels.more.replace('{count}', String(entries.length - 5)) : '')
  }
  return {
    id,
    app: labels.app,
    todoIds: entries.map((entry) => entry.todo.id),
    entries: entries.map((entry) => ({ id: entry.todo.id, kinds: entry.kinds.slice() })),
    title,
    body,
    actions,
  }
}

/**
 * The dispatcher over one store: one timer for the earliest next point,
 * re-armed on every revision, firing the due set as one notification.
 * @param options - `{ store, notify, snoozeMinutes?, language?, quietHours?, now?, setTimer?, clearTimer? }`;
 *   `notify(message)` receives `{ kind: 'show', id, todoIds, title, body, actions }`
 *   or `{ kind: 'close', id }`.
 */
export function createReminderDispatcher(options) {
  const store = options.store
  const notify = typeof options.notify === 'function' ? options.notify : () => false
  const snoozeMinutes = Number.isFinite(options.snoozeMinutes) && options.snoozeMinutes > 0 ? options.snoozeMinutes : DEFAULT_SNOOZE_MIN
  const labels = labelsFor(options.language)
  const bounds = quietBounds(options.quietHours)
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const setTimer = options.setTimer ?? setTimeout
  const clearTimer = options.clearTimer ?? clearTimeout
  // Card id → todo ids, and the reverse for recalls: a card is closed once
  // every todo it named is done or gone.
  const cardTodos = new Map()
  const todoCards = new Map()
  let timer = null
  let sequence = 0
  let disposed = false

  const planTitleOf = (planId) => {
    const plan = store.listPlans().find((one) => one.id === planId)
    return plan !== undefined ? plan.title : undefined
  }

  /** Clear the armed timer, if any. */
  function disarm() {
    if (timer !== null) { clearTimer(timer); timer = null }
  }

  /** Arm one timer for the earliest next point (past the quiet window when it falls inside). */
  function arm() {
    if (disposed) return
    disarm()
    const at = earliestReminder(store.listTodos(), now())
    if (at === undefined) return
    const target = quietDelay(at, bounds)
    const delay = Math.min(MAX_TIMER_MS, Math.max(MIN_TIMER_MS, target - now()))
    timer = setTimer(() => { timer = null; tick() }, delay)
    if (timer !== undefined && timer !== null && typeof timer.unref === 'function') timer.unref()
  }

  /** Close the cards whose todos are all finished or gone; called on every revision. */
  function recallFinished() {
    const todos = store.listTodos()
    for (const [todoId, cardId] of todoCards) {
      const todo = todos.find((one) => one.id === todoId)
      if (todo !== undefined && !todo.done) continue
      todoCards.delete(todoId)
      const ids = cardTodos.get(cardId)
      if (ids === undefined) continue
      cardTodos.set(cardId, ids.filter((one) => one !== todoId))
      if (cardTodos.get(cardId).length === 0) {
        cardTodos.delete(cardId)
        notify({ kind: 'close', id: cardId })
      }
    }
  }

  /** Forget a card and every todo it named (its todos were acted on elsewhere). */
  function forgetCard(cardId) {
    const ids = cardTodos.get(cardId)
    if (ids !== undefined) for (const id of ids) todoCards.delete(id)
    cardTodos.delete(cardId)
  }

  /**
   * Fire everything due: stamp the todos per anchor (one revision — the
   * panel's SSE picks it up at once), send one notification, re-arm. Inside
   * the quiet window nothing fires and the next point waits for its end.
   * @returns the notification that went out, or null.
   */
  function tick() {
    if (disposed) return null
    const at = now()
    if (inQuietHours(at, bounds)) { arm(); return null }
    const due = dueReminders(store.listTodos(), at)
    if (due.length === 0) { arm(); return null }
    // Read before the stamps: markReminded clears the snooze it delivers.
    const snoozed = due.every((entry) => entry.todo.snoozeUntil !== undefined)
    store.markReminded(due.map((entry) => ({ id: entry.todo.id, kinds: entry.kinds })), at)
    sequence += 1
    const note = buildNotification(due, {
      id: 'plan-reminder-' + at.toString(36) + '-' + sequence.toString(36),
      now: at,
      labels,
      planTitleOf,
      snoozeMinutes,
      snoozed,
    })
    for (const entry of note.entries) todoCards.set(entry.id, note.id)
    cardTodos.set(note.id, note.todoIds.slice())
    notify({ kind: 'show', ...note })
    arm()
    return note
  }

  /**
   * A card action: index 0 completes the card's todos and recalls the
   * card; index 1 postpones them by the snooze interval — the todo's time
   * moves with it, so the row shows the new time and the reminder fires
   * again then; index 2 postpones them to tomorrow. Returns whether the
   * card was known.
   */
  function onAction(cardId, actionIndex) {
    const ids = cardTodos.get(cardId)
    if (ids === undefined || ids.length === 0) return false
    if (actionIndex === ACTION_COMPLETE) store.setDoneMany(ids, true)
    else if (actionIndex === ACTION_SNOOZE) store.shiftMinutes(ids, snoozeMinutes)
    else if (actionIndex === ACTION_POSTPONE) store.postpone(ids, 1) // to tomorrow, keeping clock times — the panel's postpone semantics
    else return false
    notify({ kind: 'close', id: cardId })
    forgetCard(cardId)
    return true
  }

  const unsubscribe = store.subscribe(() => { recallFinished(); arm() })
  arm()
  return {
    tick,
    arm,
    onAction,
    /** The card id a todo is currently shown under, if any. */
    toastOf: (todoId) => todoCards.get(todoId),
    dispose() {
      disposed = true
      disarm()
      unsubscribe()
    },
  }
}

/** The valid offset list for the panel's control, checked against the store's cap. */
export function isValidOffset(minutes) {
  return Number.isInteger(minutes) && minutes >= 0 && minutes <= MAX_REMIND_OFFSET_MIN
}
