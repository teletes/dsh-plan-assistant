/**
 * Due-time reminders: the pure schedule arithmetic and the Host-side
 * dispatcher that fires them (design B of docs/REMINDER-DESIGN.zh.md).
 *
 * A todo carries an optional `remind: { offsetMin }` rule (store.js). Its
 * reminder fires `offsetMin` minutes before its anchor — the due time, or
 * the start time when there is no due — and the dispatcher records the
 * delivery as `remindedAt` on the todo, so one reminder fires once per
 * anchor. Moving the anchor (edit, reschedule, postpone) clears the stamp
 * and re-arms it; a snoozed reminder keeps the todo's `snoozeUntil` and
 * fires again then. Everything the dispatcher decides lives on the todo, so
 * a Host restart resumes from the file: a reminder whose point passed while
 * the Host was down is simply due at the next tick.
 *
 * The pure half (trigger, next point, the due set, the notification text,
 * quiet hours) has no collaborators and is unit-tested directly. The
 * dispatcher half (`createReminderDispatcher`) owns exactly one timer for
 * the earliest next point, re-armed after every store revision (the same
 * revisions the panel's SSE route streams), and batches everything due in
 * one tick into one notification — a plan whose five steps share a due time
 * is one toast, not five. Its collaborators (clock, timers, the notify
 * sink) are injected, so the tests drive it without waiting.
 *
 * Delivery is the caller's business: `notify({ kind: 'show', … })` reaches
 * the companion's native toast (or the panel's fallback), and
 * `notify({ kind: 'close', id })` recalls a toast whose todos were finished
 * or removed elsewhere. Toast actions come back through `onAction`:
 * index 0 completes every todo of that toast, index 1 snoozes them.
 */
import { MAX_REMIND_OFFSET_MIN } from './store.js'

/** The offsets the panel's segmented control offers, in minutes. */
export const REMIND_OFFSETS = [0, 10, 30, 60, 1440]
/** Default snooze: the "稍后" action re-fires this many minutes later. */
export const DEFAULT_SNOOZE_MIN = 10
/** Shortest delay the dispatcher arms a timer for. */
export const MIN_TIMER_MS = 250
/** Longest delay a timer takes (setTimeout's 32-bit cap); longer waits re-arm. */
export const MAX_TIMER_MS = 2 ** 31 - 1
/** Toast action indices, in the order the notification lists them. */
export const ACTION_COMPLETE = 0
export const ACTION_SNOOZE = 1

/** The anchor a todo's reminder counts back from: its due time, else its start time. */
export function remindAnchor(todo) {
  return todo.due !== undefined ? todo.due : todo.start
}

/** The moment one todo's reminder fires — anchor minus offset — or undefined without a rule or anchor. */
export function remindTrigger(todo) {
  if (todo.remind === undefined) return undefined
  const anchor = remindAnchor(todo)
  return anchor === undefined ? undefined : anchor - todo.remind.offsetMin * 60000
}

/**
 * When the dispatcher next has to act on one todo: a pending snooze wins,
 * then the trigger while the reminder has not been delivered yet; undefined
 * once delivered, or for a done todo, or one without a rule. A time at or
 * before `now` means "due now".
 */
export function nextReminderAt(todo, now) {
  if (todo.done || todo.remind === undefined) return undefined
  if (todo.snoozeUntil !== undefined) return todo.snoozeUntil <= now ? now : todo.snoozeUntil
  if (todo.remindedAt !== undefined) return undefined
  const trigger = remindTrigger(todo)
  if (trigger === undefined) return undefined
  return trigger <= now ? now : trigger
}

/** The open todos whose reminder is due at `now`, earliest anchor first. */
export function dueReminders(todos, now) {
  return todos
    .filter((todo) => { const at = nextReminderAt(todo, now); return at !== undefined && at <= now })
    .sort((left, right) => (remindAnchor(left) ?? 0) - (remindAnchor(right) ?? 0))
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
    starting: '开始时间到了',
    digest: '{count} 项待办到期',
    dueAt: '{time} 到期',
    startsAt: '{time} 开始',
    plan: '计划：{title}',
    snoozed: '已稍后提醒',
    complete: '完成',
    snooze: '稍后 {minutes} 分钟',
    more: '…等 {count} 项',
    join: '、',
    colon: '：',
  },
  en: {
    app: 'Plan assistant',
    dueNow: 'Due now',
    dueSoon: 'Due soon',
    starting: 'Starting now',
    digest: '{count} todos due',
    dueAt: 'due {time}',
    startsAt: 'starts {time}',
    plan: 'Plan: {title}',
    snoozed: 'snoozed',
    complete: 'Done',
    snooze: 'Snooze {minutes} min',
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
 * time), the quiet window, the snooze length, and the toast language.
 * Malformed values fall back to the defaults rather than refusing the row.
 */
export function reminderConfig(config) {
  const source = config !== null && typeof config === 'object' ? config : {}
  const offset = source.defaultRemindOffsetMin
  const snooze = source.snoozeMinutes
  return {
    defaultRemindOffsetMin: offset === null ? null
      : Number.isFinite(offset) && offset >= 0 && offset <= MAX_REMIND_OFFSET_MIN ? Math.round(offset) : 0,
    quietHours: quietBounds(source.quietHours) === undefined ? undefined : { from: source.quietHours.from, to: source.quietHours.to },
    snoozeMinutes: Number.isFinite(snooze) && snooze >= 1 && snooze <= 1440 ? Math.round(snooze) : DEFAULT_SNOOZE_MIN,
    language: source.language === 'en' ? 'en' : 'zh',
  }
}

/**
 * One notification for the todos due in this tick. A single todo gets its
 * own line with its anchor time and plan; several share one digest naming
 * the first few, so a batch never becomes a burst.
 * @param due - the due todos (`dueReminders`).
 * @param options - `{ id, now, labels, planTitleOf, snoozed? }`.
 * @returns `{ id, todoIds, title, body, actions }`.
 */
export function buildNotification(due, options = {}) {
  const labels = options.labels ?? REMINDER_LABELS.zh
  const planTitleOf = typeof options.planTitleOf === 'function' ? options.planTitleOf : () => undefined
  const id = options.id ?? 'plan-reminder-' + (options.now ?? Date.now()).toString(36)
  if (due.length === 0) return { id, todoIds: [], title: labels.app, body: '', actions: [] }
  const snoozed = options.snoozed === true
  const line = (todo) => {
    const parts = []
    if (todo.due !== undefined) {
      parts.push(todo.remind.offsetMin === 0 || snoozed ? labels.dueAt : labels.dueSoon + ' · ' + labels.dueAt)
      parts[parts.length - 1] = fill(parts[parts.length - 1], { time: clockLabel(todo.due) })
    } else {
      parts.push(fill(labels.startsAt, { time: clockLabel(todo.start) }))
    }
    const plan = todo.planId !== undefined ? planTitleOf(todo.planId) : undefined
    if (plan !== undefined) parts.push(fill(labels.plan, { title: plan }))
    return parts.join(' · ')
  }
  let title
  let body
  if (due.length === 1) {
    const todo = due[0]
    title = (snoozed ? labels.snoozed + labels.colon : '') + (todo.due === undefined ? labels.starting : todo.remind.offsetMin === 0 || snoozed ? labels.dueNow : labels.dueSoon) + labels.colon + todo.text
    body = line(todo)
  } else {
    title = fill(labels.digest, { count: due.length })
    const shown = due.slice(0, 5).map((todo) => todo.text)
    body = shown.join(labels.join) + (due.length > 5 ? labels.more.replace('{count}', String(due.length - 5)) : '')
  }
  return {
    id,
    todoIds: due.map((todo) => todo.id),
    title,
    body,
    actions: [labels.complete, fill(labels.snooze, { minutes: options.snoozeMinutes ?? DEFAULT_SNOOZE_MIN })],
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
  // Toast id → todo ids, and the reverse for recalls: a toast is closed
  // once every todo it named is done or gone.
  const toastTodos = new Map()
  const todoToasts = new Map()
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

  /** Close the toasts whose todos are all finished or gone; called on every revision. */
  function recallFinished() {
    const todos = store.listTodos()
    for (const [todoId, toastId] of todoToasts) {
      const todo = todos.find((one) => one.id === todoId)
      if (todo !== undefined && !todo.done) continue
      todoToasts.delete(todoId)
      const ids = toastTodos.get(toastId)
      if (ids === undefined) continue
      toastTodos.set(toastId, ids.filter((one) => one !== todoId))
      if (toastTodos.get(toastId).length === 0) {
        toastTodos.delete(toastId)
        notify({ kind: 'close', id: toastId })
      }
    }
  }

  /**
   * Fire everything due: stamp the todos (one revision — the panel's SSE
   * picks it up at once), send one notification, re-arm. Inside the quiet
   * window nothing fires and the next point waits for its end.
   * @returns the notification that went out, or null.
   */
  function tick() {
    if (disposed) return null
    const at = now()
    if (inQuietHours(at, bounds)) { arm(); return null }
    const due = dueReminders(store.listTodos(), at)
    if (due.length === 0) { arm(); return null }
    // Read before the stamps: markReminded clears the snooze it delivers.
    const snoozed = due.every((todo) => todo.snoozeUntil !== undefined)
    store.markReminded(due.map((todo) => todo.id), at)
    sequence += 1
    const note = buildNotification(due, {
      id: 'plan-reminder-' + at.toString(36) + '-' + sequence.toString(36),
      now: at,
      labels,
      planTitleOf,
      snoozeMinutes,
      snoozed,
    })
    for (const todoId of note.todoIds) todoToasts.set(todoId, note.id)
    toastTodos.set(note.id, note.todoIds.slice())
    notify({ kind: 'show', ...note })
    arm()
    return note
  }

  /**
   * A toast action: index 0 completes the toast's todos and recalls the
   * toast; index 1 snoozes them. Returns whether the toast was known.
   */
  function onAction(toastId, actionIndex) {
    const ids = toastTodos.get(toastId)
    if (ids === undefined || ids.length === 0) return false
    if (actionIndex === ACTION_COMPLETE) {
      store.setDoneMany(ids, true)
      notify({ kind: 'close', id: toastId })
      for (const id of ids) todoToasts.delete(id)
      toastTodos.delete(toastId)
      return true
    }
    if (actionIndex === ACTION_SNOOZE) {
      store.snoozeReminder(ids, now() + snoozeMinutes * 60000)
      return true
    }
    return false
  }

  const unsubscribe = store.subscribe(() => { recallFinished(); arm() })
  arm()
  return {
    tick,
    arm,
    onAction,
    /** The toast id a todo is currently shown under, if any. */
    toastOf: (todoId) => todoToasts.get(todoId),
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
