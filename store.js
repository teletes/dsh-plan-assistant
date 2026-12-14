/**
 * Durable plan store for the plan-assistant Host half.
 *
 * One JSON file under `$DSH_HOME/storages/plan-assistant/plans.json` holds the
 * shared data; every mutation updates memory first and then publishes the file
 * atomically (temp file + rename, 0600), the same write pattern the installed
 * third-party plugins use for their host-side state. A corrupt file is moved
 * aside instead of being overwritten, so its data stays recoverable.
 *
 * Schema v8 has two levels plus a safety net: `plans` are multi-day goals with
 * an optional deadline, `todos` are day-scoped tasks with optional start and
 * due times, optional notes, an optional owning plan through `planId`, an
 * optional Eisenhower-quadrant `priority` (q1 important+urgent | q2
 * important | q3 urgent | q4 neither), optional `tags`, an optional
 * `pinned` flag with an optional manual `order`, an optional `doneAt`
 * completion stamp, and an optional recurring `repeat` rule, and `trash`
 * holds recently deleted records so agent and user deletions stay
 * reversible. Older schemas load transparently:
 *
 * - v4-v8 files are read as-is (todos whose planId matches no plan are
 *   detached; v4 todos simply carry no repeat rule yet; pre-v6 files carry
 *   no priority; pre-v7 files carry no tags/pinned/order/doneAt; the v6/v7
 *   high|medium|low priorities map to q1|q2|q4 on load).
 * - v3 files load without a trash list.
 * - v2 files (a flat `items` list) and the v1 todo-assistant file become todos.
 *
 * A plan that owns steps derives its done state from them: completing the last
 * step completes the plan, reopening a step reopens it, and setting the plan
 * done through setPlanDone marks every step. A plan without steps keeps its
 * manual checkbox.
 *
 * Recurring todos follow fixed-schedule rolling semantics: the `repeat` rule
 * ({ freq: daily | weekly | interval | monthly, … , until? }) anchors on the
 * todo's due time, and once a round's due time has passed the next round
 * appears automatically — a full copy of the current one (text, notes, plan,
 * rule) with its times shifted to the next scheduled date. Completion never
 * drives the schedule: a done round still spawns its successor, and missed
 * rounds stay overdue. Each round spawns at most one successor (`spawned`),
 * so deleting the newest future round ends the series, while older rounds
 * usually already have theirs. `skip` discards one round but keeps the series
 * alive, spawning the successor first when this was the newest round. The
 * `until` date (YYYY-MM-DD) stops the series after it; a blocked round stays
 * unspawned, so extending `until` later resumes it.
 *
 * Deletion is soft: remove/removeMany/clearCompleted/removePlan/skip park
 * records in `trash` (newest kept, capped, pruned by age) where `restore`
 * brings them back and `emptyTrash` discards them for good.
 *
 * The one-time adoption from the todo-assistant plugin survives: when this
 * plugin's own file is absent, the legacy `storages/todo-assistant/todos.json`
 * is read and becomes the first generation of todos, while the legacy file
 * stays untouched as the backup.
 *
 * Pure Node modules only, so the bundled test suite can exercise this file
 * directly (`npm test`).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Longest todo text or plan title kept, matching the panel input's cap. */
export const MAX_TEXT = 500
/** Longest notes body kept on one todo. */
export const MAX_NOTES = 2000
/** Storage schema version; bump when the stored shape changes. */
const DATA_VERSION = 8
/** Deleted records older than this leave the trash on load or push. */
const TRASH_KEEP_MS = 7 * 24 * 60 * 60 * 1000
/** Most recent deleted records the trash retains. */
const TRASH_MAX = 50
/** A `until` date is a plain local calendar day. */
const UNTIL_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** Resolve the DSH data root the same way the host and sibling plugins do. */
function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
}

/** Accept one stored plan record or reject it, regenerating missing ids. */
export function sanitizePlan(raw, index) {
  if (typeof raw !== 'object' || raw === null) return null
  const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, MAX_TEXT) : ''
  if (title === '') return null
  const deadline = typeof raw.deadline === 'number' && Number.isFinite(raw.deadline) ? raw.deadline : undefined
  return {
    id: typeof raw.id === 'string' && raw.id !== '' ? raw.id : 'plan-' + index + '-' + Math.random().toString(36).slice(2, 10),
    title,
    ...(deadline !== undefined ? { deadline } : {}),
    done: raw.done === true,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
  }
}

/** Normalize any parsed value into a clean plan list. */
export function sanitizePlans(raw) {
  if (!Array.isArray(raw)) return []
  const plans = []
  for (let i = 0; i < raw.length; i++) {
    const plan = sanitizePlan(raw[i], i)
    if (plan !== null) plans.push(plan)
  }
  return plans
}

/** Accept one `until` date string or reject it. */
function cleanUntil(value) {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!UNTIL_PATTERN.test(text)) return undefined
  return Number.isFinite(Date.parse(text + 'T00:00:00')) ? text : undefined
}

/**
 * Accept one Eisenhower quadrant or reject it: q1 (important & urgent), q2
 * (important, not urgent), q3 (urgent, not important), or q4 (neither). The
 * v6/v7 levels map on load — high → q1, medium → q2, low → q4 — so old
 * files and old callers keep working.
 */
export function sanitizePriority(raw) {
  if (raw === 'q1' || raw === 'q2' || raw === 'q3' || raw === 'q4') return raw
  if (raw === 'high') return 'q1'
  if (raw === 'medium') return 'q2'
  if (raw === 'low') return 'q4'
  return undefined
}

/** Longest one tag label kept. */
const MAX_TAG = 24
/** Most tags one todo carries. */
const MAX_TAGS = 8

/**
 * Accept a tag list or reject it: strings are stripped of a leading #,
 * trimmed, capped, deduped preserving order; at most MAX_TAGS survive.
 */
export function sanitizeTags(raw) {
  if (!Array.isArray(raw)) return undefined
  const seen = new Set()
  const tags = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const tag = item.replace(/^#+/, '').trim().slice(0, MAX_TAG)
    if (tag === '' || seen.has(tag) || tags.length >= MAX_TAGS) continue
    seen.add(tag)
    tags.push(tag)
  }
  return tags.length > 0 ? tags : undefined
}

/**
 * Accept one recurring rule or reject it: { freq: 'daily' }, { freq: 'weekly',
 * weekdays: [1-7…] } (1 = Monday), { freq: 'interval', days: 1-365 }, or
 * { freq: 'monthly', day: 1-31 }, each with an optional `until` date.
 */
export function sanitizeRepeat(raw) {
  if (typeof raw !== 'object' || raw === null) return undefined
  const until = cleanUntil(raw.until)
  const withUntil = (rule) => (until !== undefined ? { ...rule, until } : rule)
  if (raw.freq === 'daily') return withUntil({ freq: 'daily' })
  if (raw.freq === 'weekly') {
    const weekdays = Array.isArray(raw.weekdays)
      ? [...new Set(raw.weekdays.filter((day) => Number.isInteger(day) && day >= 1 && day <= 7))].sort((left, right) => left - right)
      : []
    if (weekdays.length === 0) return undefined
    return withUntil({ freq: 'weekly', weekdays })
  }
  if (raw.freq === 'interval') {
    if (!Number.isInteger(raw.days) || raw.days < 1 || raw.days > 365) return undefined
    return withUntil({ freq: 'interval', days: raw.days })
  }
  if (raw.freq === 'monthly') {
    if (!Number.isInteger(raw.day) || raw.day < 1 || raw.day > 31) return undefined
    return withUntil({ freq: 'monthly', day: raw.day })
  }
  return undefined
}

/** Accept one stored todo record or reject it, regenerating missing ids. */
export function sanitizeTodo(raw, index) {
  if (typeof raw !== 'object' || raw === null) return null
  const text = typeof raw.text === 'string' ? raw.text.trim().slice(0, MAX_TEXT) : ''
  if (text === '') return null
  const due = typeof raw.due === 'number' && Number.isFinite(raw.due) ? raw.due : undefined
  const start = typeof raw.start === 'number' && Number.isFinite(raw.start) ? raw.start : undefined
  const planId = typeof raw.planId === 'string' && raw.planId !== '' ? raw.planId : undefined
  const notes = typeof raw.notes === 'string' && raw.notes.trim() !== '' ? raw.notes.trim().slice(0, MAX_NOTES) : undefined
  const repeat = sanitizeRepeat(raw.repeat)
  const priority = sanitizePriority(raw.priority)
  const tags = sanitizeTags(raw.tags)
  const order = typeof raw.order === 'number' && Number.isFinite(raw.order) ? raw.order : undefined
  const doneAt = typeof raw.doneAt === 'number' && Number.isFinite(raw.doneAt) ? raw.doneAt : undefined
  return {
    id: typeof raw.id === 'string' && raw.id !== '' ? raw.id : 'plan-' + index + '-' + Math.random().toString(36).slice(2, 10),
    text,
    ...(start !== undefined ? { start } : {}),
    ...(due !== undefined ? { due } : {}),
    ...(planId !== undefined ? { planId } : {}),
    ...(notes !== undefined ? { notes } : {}),
    ...(repeat !== undefined ? { repeat } : {}),
    ...(priority !== undefined ? { priority } : {}),
    ...(tags !== undefined ? { tags } : {}),
    ...(raw.pinned === true ? { pinned: true } : {}),
    ...(order !== undefined ? { order } : {}),
    ...(doneAt !== undefined ? { doneAt } : {}),
    ...(raw.spawned === true ? { spawned: true } : {}),
    done: raw.done === true,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
  }
}

/** Normalize any parsed value into a clean todo list. */
export function sanitizeTodos(raw) {
  if (!Array.isArray(raw)) return []
  const todos = []
  for (let i = 0; i < raw.length; i++) {
    const todo = sanitizeTodo(raw[i], i)
    if (todo !== null) todos.push(todo)
  }
  return todos
}

/** One recoverable deletion: the record as it was, plus when it was deleted. */
export function sanitizeTrashEntry(raw) {
  if (typeof raw !== 'object' || raw === null) return null
  if (raw.kind !== 'todo' && raw.kind !== 'plan') return null
  const record = raw.kind === 'todo' ? sanitizeTodo(raw.record, 0) : sanitizePlan(raw.record, 0)
  if (record === null) return null
  const deletedAt = typeof raw.deletedAt === 'number' && Number.isFinite(raw.deletedAt) ? raw.deletedAt : Date.now()
  return { kind: raw.kind, record, deletedAt }
}

/** Normalize any parsed value into a clean trash list. */
export function sanitizeTrash(raw) {
  if (!Array.isArray(raw)) return []
  const entries = []
  for (let i = 0; i < raw.length; i++) {
    const entry = sanitizeTrashEntry(raw[i])
    if (entry !== null) entries.push(entry)
  }
  return entries
}

/** Detach todos whose planId matches no surviving plan. */
function dropOrphanPlanIds(plans, todos) {
  const known = new Set(plans.map((plan) => plan.id))
  return todos.map((todo) => (
    todo.planId !== undefined && !known.has(todo.planId)
      ? (() => { const next = { ...todo }; delete next.planId; return next })()
      : todo
  ))
}

/** Read one candidate file; returns undefined when it is absent or unusable. */
function readSnapshot(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (parsed !== null && typeof parsed === 'object') {
      const rev = typeof parsed.rev === 'number' && parsed.rev >= 0 ? parsed.rev : 0
      if (Array.isArray(parsed.todos)) {
        return {
          plans: sanitizePlans(parsed.plans),
          todos: sanitizeTodos(parsed.todos),
          trash: sanitizeTrash(parsed.trash),
          rev,
        }
      }
      if (Array.isArray(parsed.items)) {
        // v2 (and the v1 legacy shape): the flat item list becomes the todos.
        return { plans: [], todos: sanitizeTodos(parsed.items), trash: [], rev }
      }
    }
    return undefined
  } catch (error) {
    if (error !== null && typeof error === 'object' && error.code === 'ENOENT') return undefined
    // A present but unreadable file is corrupt, not legacy: move it aside.
    try {
      fs.renameSync(file, file + '.corrupt-' + Date.now())
    } catch (_moveError) {
      // Leave the unreadable file in place; the next write replaces it.
    }
    return undefined
  }
}

/** Drop trash entries past the retention window, then cap the count. */
function pruneTrash(entries, now) {
  const cutoff = now - TRASH_KEEP_MS
  const fresh = entries.filter((entry) => entry.deletedAt >= cutoff)
  return fresh.length > TRASH_MAX ? fresh.slice(fresh.length - TRASH_MAX) : fresh
}

// ── Recurring-schedule arithmetic (pure, local-calendar based) ──

/** Whole local days between two times' local midnights (DST-safe). */
function dayDelta(fromMs, toMs) {
  const from = new Date(fromMs)
  const to = new Date(toMs)
  return Math.round((Date.UTC(to.getFullYear(), to.getMonth(), to.getDate())
    - Date.UTC(from.getFullYear(), from.getMonth(), from.getDate())) / 86400000)
}

/** Shift one time forward by whole local days, keeping its clock time. */
function shiftDays(ms, days) {
  const date = new Date(ms)
  date.setDate(date.getDate() + days)
  return date.getTime()
}

/** ISO weekday of one time: 1 = Monday … 7 = Sunday. */
function isoWeekday(ms) {
  const day = new Date(ms).getDay()
  return day === 0 ? 7 : day
}

/** Local calendar key 'YYYY-MM-DD' of one time. */
function localDateKey(ms) {
  const date = new Date(ms)
  const pad = (value) => String(value).padStart(2, '0')
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
}

/**
 * The next round of one recurring todo: the same clock times shifted to the
 * next scheduled local date, or null when the rule blocks it (no rule, no
 * due anchor, or the next date is past the rule's until day). Pure.
 */
export function nextOccurrence(todo) {
  if (todo.repeat === undefined || todo.due === undefined) return null
  const repeat = todo.repeat
  const dueDate = new Date(todo.due)
  const dueDayStart = new Date(dueDate.getFullYear(), dueDate.getMonth(), dueDate.getDate()).getTime()
  let nextDayStart
  if (repeat.freq === 'daily') {
    nextDayStart = shiftDays(dueDayStart, 1)
  } else if (repeat.freq === 'interval') {
    nextDayStart = shiftDays(dueDayStart, repeat.days)
  } else if (repeat.freq === 'weekly') {
    const wanted = new Set(repeat.weekdays)
    let candidate = shiftDays(dueDayStart, 1)
    let guard = 0
    while (!wanted.has(isoWeekday(candidate)) && guard < 8) {
      candidate = shiftDays(candidate, 1)
      guard += 1
    }
    if (!wanted.has(isoWeekday(candidate))) return null
    nextDayStart = candidate
  } else if (repeat.freq === 'monthly') {
    // The next date strictly after this round's that lands on the rule's day,
    // clamped to shorter months (the 31st becomes their last day).
    let year = dueDate.getFullYear()
    let month = dueDate.getMonth()
    let guard = 0
    for (;;) {
      const day = Math.min(repeat.day, new Date(year, month + 1, 0).getDate())
      const candidate = new Date(year, month, day).getTime()
      if (candidate > dueDayStart) { nextDayStart = candidate; break }
      month += 1
      if (month > 11) { month = 0; year += 1 }
      if ((guard += 1) > 48) return null
    }
  } else {
    return null
  }
  if (repeat.until !== undefined && localDateKey(nextDayStart) > repeat.until) return null
  const delta = dayDelta(dueDayStart, nextDayStart)
  return {
    due: shiftDays(todo.due, delta),
    ...(todo.start !== undefined ? { start: shiftDays(todo.start, delta) } : {}),
  }
}

/** One recurring round's successor: a full copy with times shifted and a fresh open state. */
function makeSuccessor(todo, next, nowMs) {
  return {
    id: newId(),
    text: todo.text,
    ...(next.start !== undefined ? { start: next.start } : {}),
    due: next.due,
    ...(todo.planId !== undefined ? { planId: todo.planId } : {}),
    ...(todo.notes !== undefined ? { notes: todo.notes } : {}),
    ...(todo.priority !== undefined ? { priority: todo.priority } : {}),
    ...(todo.tags !== undefined ? { tags: [...todo.tags] } : {}),
    ...(todo.repeat !== undefined ? { repeat: { ...todo.repeat } } : {}),
    done: false,
    createdAt: nowMs,
  }
}

/**
 * Create the store bound to one data file.
 * @param {string} [dataFile] - override for tests; defaults to the shared file.
 * @param {string} [legacyFile] - override for tests; the todo-assistant file
 *   adopted once when the plan file is absent.
 * @returns the store handle used by the tool and the routes.
 */
export function createStore(dataFile, legacyFile) {
  const file = dataFile !== undefined ? dataFile : path.join(dshHome(), 'storages', 'plan-assistant', 'plans.json')
  const legacy = legacyFile !== undefined ? legacyFile : path.join(dshHome(), 'storages', 'todo-assistant', 'todos.json')
  const dir = path.dirname(file)
  let plans = []
  let todos = []
  let trash = []
  let rev = 0
  let adopted = false
  const listeners = new Set()

  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  } catch (_error) {
    // An unwritable root keeps the data in memory for this run.
  }

  const own = readSnapshot(file)
  if (own !== undefined) {
    plans = own.plans
    todos = dropOrphanPlanIds(plans, own.todos)
    trash = pruneTrash(own.trash, Date.now())
    rev = own.rev
  } else {
    // First run of the plan assistant: adopt the todo-assistant list once,
    // keeping the legacy file in place as the untouched backup.
    const previous = readSnapshot(legacy)
    if (previous !== undefined) {
      plans = previous.plans
      todos = dropOrphanPlanIds(plans, previous.todos)
      trash = []
      rev = previous.rev
      adopted = todos.length > 0
    }
  }

  /** Publish the current state durably; a failed write keeps the session in memory. */
  function persist() {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      const temp = file + '.tmp-' + process.pid + '-' + Date.now()
      fs.writeFileSync(temp, JSON.stringify({ version: DATA_VERSION, rev, plans, todos, trash }, null, 2), { mode: 0o600 })
      fs.renameSync(temp, file)
    } catch (_error) {
      // The in-memory data stays authoritative for this run.
    }
    for (const listener of listeners) {
      try { listener() } catch (_error) { /* one observer never blocks others */ }
    }
  }

  if (adopted) persist()

  /** Bring every recurring series up to now (see the module header). */
  function ensureRollover(nowMs) {
    let changed = false
    const touchedPlans = new Set()
    let budget = 10000
    for (;;) {
      let spawnedAny = false
      for (const todo of todos) {
        if (budget <= 0) break
        if (todo.repeat === undefined || todo.spawned === true) continue
        if (todo.due === undefined || nowMs <= todo.due) continue
        const next = nextOccurrence(todo)
        if (next === null) continue // until blocks; stays unspawned so extending until resumes
        todos.push(makeSuccessor(todo, next, nowMs))
        todo.spawned = true
        if (todo.planId !== undefined) touchedPlans.add(todo.planId)
        spawnedAny = true
        changed = true
        budget -= 1
      }
      if (!spawnedAny || budget <= 0) break
    }
    if (changed) {
      rev += 1
      for (const planId of touchedPlans) syncPlanDone(planId)
      persist()
    }
    return changed
  }

  /** Snapshot for responses and renders. */
  function snapshot() {
    ensureRollover(Date.now())
    return { plans: plans.slice(), todos: todos.slice(), trash: trash.slice() }
  }

  /** The todo list in storage order. */
  function listTodos() {
    ensureRollover(Date.now())
    return todos.slice()
  }

  /** The plan list in storage order. */
  function listPlans() {
    ensureRollover(Date.now())
    return plans.slice()
  }

  /** The trash list, newest deletion first. */
  function listTrash() {
    ensureRollover(Date.now())
    return trash.slice().sort((left, right) => right.deletedAt - left.deletedAt)
  }

  function findTodo(id) {
    return todos.find((todo) => todo.id === id)
  }

  function findPlan(id) {
    return plans.find((plan) => plan.id === id)
  }

  /**
   * Keep a step-owning plan's done state derived: all steps done completes the
   * plan, any open step reopens it. Step-less plans keep their manual state.
   */
  function syncPlanDone(planId) {
    if (planId === undefined) return
    const plan = findPlan(planId)
    if (plan === undefined) return
    const steps = todos.filter((todo) => todo.planId === planId)
    if (steps.length === 0) return
    const allDone = steps.every((step) => step.done)
    if (plan.done !== allDone) plan.done = allDone
  }

  /**
   * Park one deleted record in the trash, pruning by age and count. Records
   * parked together (a plan and its cascaded steps) share one timestamp so
   * the newest-first listing keeps them in insertion order.
   */
  function pushTrash(kind, record, at) {
    const stamp = typeof at === 'number' ? at : Date.now()
    trash.push({ kind, record, deletedAt: stamp })
    trash = pruneTrash(trash, Date.now())
  }

  /** Validate one raw add-item shape into store fields; throws on bad input. */
  function cleanTodoFields(text, due, planId, start, notes, repeat, priority, tags) {
    const cleanText = typeof text === 'string' ? text.trim().slice(0, MAX_TEXT) : ''
    if (cleanText === '') throw new Error('todo text must be a non-empty line')
    const dueMs = typeof due === 'number' && Number.isFinite(due) ? due : undefined
    const startMs = typeof start === 'number' && Number.isFinite(start) ? start : undefined
    let owner
    if (planId !== undefined && planId !== null && planId !== '') {
      owner = findPlan(planId)
      if (owner === undefined) throw new Error('no plan with id ' + JSON.stringify(planId))
    }
    const cleanNotes = typeof notes === 'string' && notes.trim() !== ''
      ? notes.trim().slice(0, MAX_NOTES)
      : undefined
    let cleanRepeat
    if (repeat !== undefined && repeat !== null) {
      cleanRepeat = sanitizeRepeat(repeat)
      if (cleanRepeat === undefined) {
        throw new Error('repeat must be a valid rule: daily, weekly with weekdays 1-7, interval with days 1-365, or monthly with day 1-31, each with an optional until date')
      }
      if (dueMs === undefined) throw new Error('a recurring todo needs a due time as its schedule anchor')
    }
    const cleanPriority = sanitizePriority(priority)
    const cleanTags = sanitizeTags(tags)
    return { text: cleanText, due: dueMs, planId: owner !== undefined ? owner.id : undefined, start: startMs, notes: cleanNotes, repeat: cleanRepeat, priority: cleanPriority, tags: cleanTags }
  }

  /** Append one todo, optionally with times, notes, owning plan, priority, tags, and repeat rule; returns it. */
  function addTodo(text, due, planId, start, notes, repeat, priority, tags) {
    ensureRollover(Date.now())
    const fields = cleanTodoFields(text, due, planId, start, notes, repeat, priority, tags)
    const todo = {
      id: newId(),
      text: fields.text,
      ...(fields.start !== undefined ? { start: fields.start } : {}),
      ...(fields.due !== undefined ? { due: fields.due } : {}),
      ...(fields.planId !== undefined ? { planId: fields.planId } : {}),
      ...(fields.notes !== undefined ? { notes: fields.notes } : {}),
      ...(fields.priority !== undefined ? { priority: fields.priority } : {}),
      ...(fields.tags !== undefined ? { tags: fields.tags } : {}),
      ...(fields.repeat !== undefined ? { repeat: fields.repeat } : {}),
      done: false,
      createdAt: Date.now(),
    }
    todos.push(todo)
    rev += 1
    syncPlanDone(todo.planId)
    persist()
    return todo
  }

  /**
   * Append many todos in one atomic write: every item validates first, so a
   * bad item anywhere leaves the list untouched. Returns the added todos.
   */
  function addTodos(items) {
    ensureRollover(Date.now())
    if (!Array.isArray(items) || items.length === 0) throw new Error('items must be a non-empty array')
    const fields = items.map((item) => {
      if (typeof item !== 'object' || item === null) throw new Error('each item must be an object with a text line')
      return cleanTodoFields(item.text, item.due, item.planId, item.start, item.notes, item.repeat, item.priority, item.tags)
    })
    const added = fields.map((one) => ({
      id: newId(),
      text: one.text,
      ...(one.start !== undefined ? { start: one.start } : {}),
      ...(one.due !== undefined ? { due: one.due } : {}),
      ...(one.planId !== undefined ? { planId: one.planId } : {}),
      ...(one.notes !== undefined ? { notes: one.notes } : {}),
      ...(one.priority !== undefined ? { priority: one.priority } : {}),
      ...(one.tags !== undefined ? { tags: one.tags } : {}),
      ...(one.repeat !== undefined ? { repeat: one.repeat } : {}),
      done: false,
      createdAt: Date.now(),
    }))
    todos.push(...added)
    rev += 1
    const touched = new Set(added.map((todo) => todo.planId))
    for (const planId of touched) syncPlanDone(planId)
    persist()
    return added
  }

  /** Append one plan, optionally with a deadline; returns it. */
  function addPlan(title, deadline) {
    ensureRollover(Date.now())
    const clean = typeof title === 'string' ? title.trim().slice(0, MAX_TEXT) : ''
    if (clean === '') throw new Error('plan title must be a non-empty line')
    const deadlineMs = typeof deadline === 'number' && Number.isFinite(deadline) ? deadline : undefined
    const plan = {
      id: newId(),
      title: clean,
      ...(deadlineMs !== undefined ? { deadline: deadlineMs } : {}),
      done: false,
      createdAt: Date.now(),
    }
    plans.push(plan)
    rev += 1
    persist()
    return plan
  }

  /**
   * Change one todo in place. Patch semantics: `undefined` leaves a field
   * unchanged, `null` (or '' for planId/notes/repeat) clears it, a value
   * replaces it. Clearing the due time of a recurring round also clears its
   * rule (the anchor is gone); already-spawned rounds are unaffected. Rule
   * changes take effect from the newest round onward, because that round is
   * the one that has not spawned its successor yet. Returns the updated todo
   * or undefined when the id is unknown.
   */
  function updateTodo(id, patch) {
    ensureRollover(Date.now())
    const todo = findTodo(id)
    if (todo === undefined) return undefined
    if (patch === null || typeof patch !== 'object') throw new Error('patch must be an object')
    const next = { ...todo }
    if (patch.text !== undefined) {
      const clean = typeof patch.text === 'string' ? patch.text.trim().slice(0, MAX_TEXT) : ''
      if (clean === '') throw new Error('todo text must be a non-empty line')
      next.text = clean
    }
    if (patch.due !== undefined) {
      if (patch.due === null) {
        delete next.due
        if (next.repeat !== undefined && patch.repeat === undefined) {
          // No anchor left: this round becomes standalone.
          delete next.repeat
          delete next.spawned
        }
      }
      else if (typeof patch.due === 'number' && Number.isFinite(patch.due)) next.due = patch.due
      else throw new Error('due must be epoch milliseconds or null to clear')
    }
    if (patch.start !== undefined) {
      if (patch.start === null) delete next.start
      else if (typeof patch.start === 'number' && Number.isFinite(patch.start)) next.start = patch.start
      else throw new Error('start must be epoch milliseconds or null to clear')
    }
    if (patch.notes !== undefined) {
      if (patch.notes === null || patch.notes === '') delete next.notes
      else if (typeof patch.notes === 'string') next.notes = patch.notes.trim().slice(0, MAX_NOTES)
      else throw new Error('notes must be a string or null to clear')
    }
    if (patch.planId !== undefined) {
      if (patch.planId === null || patch.planId === '') delete next.planId
      else if (typeof patch.planId === 'string') {
        const owner = findPlan(patch.planId)
        if (owner === undefined) throw new Error('no plan with id ' + JSON.stringify(patch.planId))
        next.planId = owner.id
      } else throw new Error('planId must be a plan id, or null to detach')
    }
    if (patch.priority !== undefined) {
      if (patch.priority === null || patch.priority === '') delete next.priority
      else {
        const cleanPriority = sanitizePriority(patch.priority)
        if (cleanPriority === undefined) throw new Error('priority must be q1, q2, q3, or q4 (or null to clear)')
        next.priority = cleanPriority
      }
    }
    if (patch.tags !== undefined) {
      if (patch.tags === null) delete next.tags
      else {
        if (!Array.isArray(patch.tags)) throw new Error('tags must be an array of strings, or null to clear')
        const cleanTags = sanitizeTags(patch.tags)
        if (cleanTags === undefined) delete next.tags
        else next.tags = cleanTags
      }
    }
    if (patch.pinned !== undefined) {
      if (patch.pinned === null || patch.pinned === false) delete next.pinned
      else if (patch.pinned === true) next.pinned = true
      else throw new Error('pinned must be true, false, or null to clear')
    }
    if (patch.order !== undefined) {
      if (patch.order === null) delete next.order
      else if (typeof patch.order === 'number' && Number.isFinite(patch.order)) next.order = patch.order
      else throw new Error('order must be a finite number, or null to clear')
    }
    if (patch.repeat !== undefined) {
      if (patch.repeat === null || patch.repeat === '') {
        delete next.repeat
        delete next.spawned
      } else {
        const cleanRepeat = sanitizeRepeat(patch.repeat)
        if (cleanRepeat === undefined) {
          throw new Error('repeat must be a valid rule: daily, weekly with weekdays 1-7, interval with days 1-365, or monthly with day 1-31, each with an optional until date')
        }
        if (next.due === undefined) throw new Error('a recurring todo needs a due time as its schedule anchor')
        next.repeat = cleanRepeat
      }
    }
    const before = todo.planId
    todos = todos.map((item) => (item.id === id ? next : item))
    rev += 1
    syncPlanDone(before)
    syncPlanDone(next.planId)
    persist()
    return next
  }

  /**
   * Change one plan in place: `title` replaces the title, `deadline` sets
   * (number) or clears (null) the deadline. Returns the plan or undefined.
   */
  function updatePlan(id, patch) {
    ensureRollover(Date.now())
    const plan = findPlan(id)
    if (plan === undefined) return undefined
    if (patch === null || typeof patch !== 'object') throw new Error('patch must be an object')
    const next = { ...plan }
    if (patch.title !== undefined) {
      const clean = typeof patch.title === 'string' ? patch.title.trim().slice(0, MAX_TEXT) : ''
      if (clean === '') throw new Error('plan title must be a non-empty line')
      next.title = clean
    }
    if (patch.deadline !== undefined) {
      if (patch.deadline === null) delete next.deadline
      else if (typeof patch.deadline === 'number' && Number.isFinite(patch.deadline)) next.deadline = patch.deadline
      else throw new Error('deadline must be epoch milliseconds or null to clear')
    }
    plans = plans.map((item) => (item.id === id ? next : item))
    rev += 1
    persist()
    return next
  }

  /** Set one todo's done state, stamping (or clearing) its completion time; returns it. */
  function setDone(id, done) {
    ensureRollover(Date.now())
    const todo = findTodo(id)
    if (todo === undefined) return undefined
    todo.done = done === true
    if (todo.done) todo.doneAt = Date.now()
    else delete todo.doneAt
    rev += 1
    syncPlanDone(todo.planId)
    persist()
    return todo
  }

  /** Set many todos' done state in one write, stamping completions; returns the updated todos. */
  function setDoneMany(ids, done) {
    ensureRollover(Date.now())
    const wanted = new Set(Array.isArray(ids) ? ids : [ids])
    const updated = []
    todos = todos.map((todo) => {
      if (!wanted.has(todo.id)) return todo
      const next = { ...todo, done: done === true }
      if (next.done) next.doneAt = Date.now()
      else delete next.doneAt
      updated.push(next)
      return next
    })
    if (updated.length > 0) {
      rev += 1
      const touched = new Set(updated.map((todo) => todo.planId))
      for (const planId of touched) syncPlanDone(planId)
      persist()
    }
    return updated
  }

  /** Flip one todo's done state, stamping (or clearing) its completion time; returns it. */
  function toggle(id) {
    ensureRollover(Date.now())
    const todo = findTodo(id)
    if (todo === undefined) return undefined
    todo.done = !todo.done
    if (todo.done) todo.doneAt = Date.now()
    else delete todo.doneAt
    rev += 1
    syncPlanDone(todo.planId)
    persist()
    return todo
  }

  /**
   * Set or clear one todo's due time: a finite number sets it, anything else
   * (the route's absent field) clears it. Clearing the anchor of a recurring
   * round also clears its rule. Returns the todo or undefined.
   */
  function reschedule(id, due) {
    ensureRollover(Date.now())
    const todo = findTodo(id)
    if (todo === undefined) return undefined
    if (typeof due === 'number' && Number.isFinite(due)) todo.due = due
    else {
      delete todo.due
      delete todo.repeat
      delete todo.spawned
    }
    rev += 1
    persist()
    return todo
  }

  /**
   * Shift todos by whole local days, keeping each clock time (the panel's
   * postpone and calendar-drag semantics; a negative count pulls earlier).
   * Todos without a due time are skipped.
   * @returns the shifted todos and how many ids were skipped.
   */
  function postpone(ids, days) {
    ensureRollover(Date.now())
    const count = typeof days === 'number' && Number.isFinite(days) ? Math.trunc(days) : 1
    if (count === 0 || count > 365 || count < -365) throw new Error('days must be between -365 and 365, excluding 0')
    const wanted = new Set(Array.isArray(ids) ? ids : [ids])
    const shifted = []
    let skipped = 0
    todos = todos.map((todo) => {
      if (!wanted.has(todo.id)) return todo
      if (todo.due === undefined) { skipped += 1; return todo }
      const next = { ...todo }
      const dueDate = new Date(todo.due)
      dueDate.setDate(dueDate.getDate() + count)
      next.due = dueDate.getTime()
      if (todo.start !== undefined) {
        const startDate = new Date(todo.start)
        startDate.setDate(startDate.getDate() + count)
        next.start = startDate.getTime()
      }
      shifted.push(next)
      return next
    })
    if (shifted.length > 0) {
      rev += 1
      persist()
    }
    return { shifted, skipped }
  }

  /** Soft-delete one todo into the trash; returns the removed record or undefined. */
  function remove(id) {
    ensureRollover(Date.now())
    const todo = findTodo(id)
    if (todo === undefined) return undefined
    todos = todos.filter((item) => item.id !== id)
    rev += 1
    syncPlanDone(todo.planId)
    pushTrash('todo', todo)
    persist()
    return todo
  }

  /** Soft-delete many todos in one write; returns the removed records. */
  function removeMany(ids) {
    ensureRollover(Date.now())
    const wanted = new Set(Array.isArray(ids) ? ids : [ids])
    const removed = []
    const kept = []
    for (const todo of todos) {
      if (wanted.has(todo.id)) removed.push(todo)
      else kept.push(todo)
    }
    if (removed.length === 0) return removed
    todos = kept
    rev += 1
    const touched = new Set(removed.map((todo) => todo.planId))
    for (const planId of touched) syncPlanDone(planId)
    for (const todo of removed) pushTrash('todo', todo)
    persist()
    return removed
  }

  /** Soft-delete every completed todo; returns the removed records. */
  function clearCompleted() {
    ensureRollover(Date.now())
    const removed = todos.filter((todo) => todo.done)
    if (removed.length === 0) return removed
    todos = todos.filter((todo) => !todo.done)
    rev += 1
    const touched = new Set(removed.map((todo) => todo.planId))
    for (const planId of touched) syncPlanDone(planId)
    for (const todo of removed) pushTrash('todo', todo)
    persist()
    return removed
  }

  /**
   * Set one plan's done state. A plan with steps applies the state to every
   * step (its own flag then derives from them); a step-less plan keeps the
   * manual checkbox. Returns the plan or undefined.
   */
  function setPlanDone(id, done) {
    ensureRollover(Date.now())
    const plan = findPlan(id)
    if (plan === undefined) return undefined
    const steps = todos.filter((todo) => todo.planId === id)
    if (steps.length > 0) {
      setDoneMany(steps.map((step) => step.id), done === true)
      return findPlan(id)
    }
    plan.done = done === true
    rev += 1
    persist()
    return plan
  }

  /** Set or clear one plan's deadline; returns the updated plan or undefined. */
  function setPlanDeadline(id, deadline) {
    return updatePlan(id, { deadline })
  }

  /**
   * Soft-delete one plan into the trash. By default its todos survive as
   * standalone items; with cascade the todos go to the trash too, still
   * naming the plan, so restoring the plan first and the todos after
   * re-attaches them (the panel's undo bar does exactly that). Returns how
   * many todos the plan held, or -1 when the plan was unknown. Restoring a
   * plan never re-attaches detached steps.
   */
  function removePlan(id, cascade) {
    ensureRollover(Date.now())
    const plan = findPlan(id)
    if (plan === undefined) return -1
    const steps = todos.filter((todo) => todo.planId === id)
    plans = plans.filter((item) => item.id !== id)
    if (cascade === true) {
      todos = todos.filter((todo) => todo.planId !== id)
    } else {
      todos = todos.map((todo) => {
        if (todo.planId !== id) return todo
        const next = { ...todo }
        delete next.planId
        return next
      })
    }
    rev += 1
    // The plan parks first so it lists above its steps; restoring top-down
    // then finds the owner and keeps the steps attached.
    const stamp = Date.now()
    pushTrash('plan', plan, stamp)
    if (cascade === true) for (const step of steps) pushTrash('todo', step, stamp)
    persist()
    return steps.length
  }

  /**
   * Bring one trashed record back: a todo returns to the list (detached when
   * its plan is gone), a plan returns to the plan list. Returns
   * { kind, record } or undefined when the id is not in the trash.
   */
  function restore(id) {
    ensureRollover(Date.now())
    const at = trash.findIndex((entry) => entry.record.id === id)
    if (at === -1) return undefined
    const [entry] = trash.splice(at, 1)
    if (entry.kind === 'todo') {
      const todo = { ...entry.record }
      if (todo.planId !== undefined && findPlan(todo.planId) === undefined) delete todo.planId
      todos.push(todo)
      syncPlanDone(todo.planId)
    } else {
      plans.push({ ...entry.record })
    }
    rev += 1
    persist()
    return { kind: entry.kind, record: entry.record }
  }

  /** Discard every trashed record for good; returns how many went. */
  function emptyTrash() {
    ensureRollover(Date.now())
    const removed = trash.length
    if (removed === 0) return 0
    trash = []
    rev += 1
    persist()
    return removed
  }

  /** Replace the whole todo list (the browser migration path); plans stay. */
  function replaceAll(rawTodos) {
    ensureRollover(Date.now())
    todos = sanitizeTodos(rawTodos)
    rev += 1
    for (const plan of plans) syncPlanDone(plan.id)
    persist()
    return listTodos()
  }

  /**
   * Skip one round of a recurring todo: the round moves to the trash without
   * being done, and the series stays alive — when this was the newest round
   * (no successor yet) its successor is spawned first. Skipping the last
   * round within the rule's until date ends the series. Returns
   * { removed, successor } (successor null when none was spawned) or
   * undefined when the id is unknown.
   */
  function skip(id) {
    ensureRollover(Date.now())
    const todo = findTodo(id)
    if (todo === undefined) return undefined
    if (todo.repeat === undefined) throw new Error('only recurring todos can be skipped')
    if (todo.done) throw new Error('a completed round cannot be skipped; remove it instead')
    let successor = null
    if (todo.spawned !== true) {
      const next = nextOccurrence(todo)
      if (next !== null) {
        successor = makeSuccessor(todo, next, Date.now())
        todos.push(successor)
        todo.spawned = true
      }
    }
    todos = todos.filter((item) => item.id !== id)
    rev += 1
    syncPlanDone(todo.planId)
    if (successor !== null && successor.planId !== undefined) syncPlanDone(successor.planId)
    pushTrash('todo', todo)
    persist()
    return { removed: todo, successor }
  }

  /**
   * Observe every completed mutation (the SSE route's change feed).
   * @returns the exact function that removes this listener.
   */
  function subscribe(listener) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }

  return {
    snapshot,
    listTodos,
    listPlans,
    listTrash,
    addTodo,
    addTodos,
    addPlan,
    updateTodo,
    updatePlan,
    setDone,
    setDoneMany,
    toggle,
    reschedule,
    postpone,
    remove,
    removeMany,
    clearCompleted,
    setPlanDone,
    setPlanDeadline,
    removePlan,
    restore,
    emptyTrash,
    replaceAll,
    skip,
    subscribe,
    get rev() { return rev },
  }
}

/** Fresh unique id for a new plan or todo. */
function newId() {
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : 'plan-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
}
