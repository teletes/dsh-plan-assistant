/**
 * Durable plan store for the plan-assistant Host half.
 *
 * One JSON file under `$DSH_HOME/storages/plan-assistant/plans.json` holds the
 * shared data; every mutation updates memory first and then publishes the file
 * atomically (temp file + rename, 0600), the same write pattern the installed
 * third-party plugins use for their host-side state. A corrupt file is moved
 * aside instead of being overwritten, so its data stays recoverable.
 *
 * Schema v12 has two levels plus a safety net and a ledger: `plans` are
 * multi-day goals with an optional deadline, `todos` are day-scoped tasks
 * with optional start and due times, optional notes, an optional owning plan
 * through `planId`, an optional Eisenhower-quadrant `priority` (q1
 * important+urgent | q2 important | q3 urgent | q4 neither), optional `tags`,
 * an optional `pinned` flag with an optional manual `order`, an optional
 * `doneAt` completion stamp, an optional recurring `repeat` rule, an optional
 * time reminder `remind` rule (`{ offsetMin, at? }`: minutes before the
 * todo's start time — the way a calendar event reminds — or its due time, or
 * both) with the reminder dispatcher's per-anchor `reminded` stamps and
 * `snoozeUntil` / `snoozeKind`, and `firstDue` / `postponeCount` — the first
 * due time a todo ever had (postponing never changes it) and how often it
 * was postponed, the two facts the statistics need to tell an on-time
 * completion from a late one. `completions` is the append-only ledger every
 * completion and skipped round lands in (a snapshot of the todo at that
 * moment), so the statistics survive "clear completed" and the trash's
 * pruning; `prefs` holds the panel's small durable preferences (the weekly
 * review it already showed). `trash`
 * holds recently deleted records so agent and user deletions stay
 * reversible. Older schemas load transparently:
 *
 * - v4-v9 files are read as-is (todos whose planId matches no plan are
 *   detached; v4 todos simply carry no repeat rule yet; pre-v6 files carry
 *   no priority; pre-v7 files carry no tags/pinned/order/doneAt; the v6/v7
 *   high|medium|low priorities map to q1|q2|q4 on load; pre-v10 todos carry
 *   no remind rule — the `defaultRemindOffsetMin` store option applies to
 *   new timed todos only; a v10 todo's single `remindedAt` becomes the
 *   per-anchor `reminded` stamp of the anchor its due-anchored rule had).
 * - v3 files load without a trash list.
 * - v2 files (a flat `items` list) and the v1 todo-assistant file become todos.
 * - pre-v12 files carry no ledger: on load every todo still done (in the
 *   list or in the trash) with a `doneAt` becomes its completion entry, and
 *   every todo with a due time gets `firstDue = due` — the best available
 *   approximation of a first due time that was never recorded.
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
import { computeStats } from './shared.js'

/** Longest todo text or plan title kept, matching the panel input's cap. */
export const MAX_TEXT = 500
/** Longest notes body kept on one todo. */
export const MAX_NOTES = 2000
/** Storage schema version; bump when the stored shape changes. */
const DATA_VERSION = 12
/** Deleted records older than this leave the trash on load or push. */
const TRASH_KEEP_MS = 7 * 24 * 60 * 60 * 1000
/** Most recent deleted records the trash retains. */
const TRASH_MAX = 50
/** Most completion entries the ledger retains; the oldest leave first. */
export const COMPLETIONS_MAX = 20000
/** Completion entries older than this leave the ledger on load. */
const COMPLETIONS_KEEP_MS = 3 * 365 * 24 * 60 * 60 * 1000
/** Most plan-generation records kept, newest first. */
const GENERATIONS_MAX = 20
/** A `until` date is a plain local calendar day. */
const UNTIL_PATTERN = /^\d{4}-\d{2}-\d{2}$/
/** Generation lifecycle, in the wizard's stage order. */
export const GENERATION_STATUSES = ['parsing', 'researching', 'asking', 'drafting', 'preview', 'committed', 'failed', 'cancelled']
/**
 * Allowed generation transitions; anything else is a STATE_CONFLICT.
 * Research and decision loop — researching → asking → researching, as often
 * as MAX_ASK_ROUNDS allows — until the agent declares the research complete
 * (gen_ready → drafting) or submits the draft (gen_draft → preview).
 */
export const GENERATION_TRANSITIONS = {
  parsing: ['researching', 'failed', 'cancelled'],
  researching: ['asking', 'drafting', 'preview', 'failed', 'cancelled'],
  asking: ['researching', 'failed', 'cancelled'],
  drafting: ['preview', 'failed', 'cancelled'],
  preview: ['drafting', 'committed', 'failed', 'cancelled'],
  committed: [],
  failed: [],
  cancelled: [],
}
/** Statuses a generation can still be written to. */
const GENERATION_ACTIVE = ['parsing', 'researching', 'asking', 'drafting', 'preview']
/**
 * A manual-mode record waits on a human who pastes prompts between the panel
 * and a conversation, so it keeps its researching state for a day instead of
 * the ten minutes an unattended background conversation gets.
 */
const MANUAL_GENERATION_STALE_MS = 24 * 60 * 60 * 1000
/**
 * Decision rounds one generation may run. Research and decision loop — the
 * agent researches, asks, researches again with the answers — until nothing
 * more changes the plan; the cap keeps a generator that never feels informed
 * from trapping the user in an endless questionnaire, and the last round
 * always ends in a draft.
 */
export const MAX_ASK_ROUNDS = 3
/** Picks of finished decision rounds kept on a record: the most any capped run can produce. */
const MAX_DECISIONS = MAX_ASK_ROUNDS * 5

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
/** Longest reminder offset: 30 days before the due time. */
export const MAX_REMIND_OFFSET_MIN = 43200
/** Default length of the end time a start-only todo gets: one hour. */
export const DEFAULT_BLOCK_MIN = 60

/**
 * The end-time length from the store options or the Loader row's config:
 * a whole number of minutes from 5 to 720; 0 or null disables the default
 * (a start-only todo stays a point event); anything else means 60.
 */
export function defaultBlockMinutes(value) {
  if (value === null || value === 0) return 0
  if (!Number.isFinite(value)) return DEFAULT_BLOCK_MIN
  return Math.min(720, Math.max(5, Math.round(value)))
}

/** The end time a start-only todo gets: `start` plus the block length, or undefined when disabled. */
export function defaultBlockEnd(start, blockMinutes) {
  return blockMinutes > 0 && typeof start === 'number' && Number.isFinite(start) ? start + blockMinutes * 60000 : undefined
}

/** The anchors a reminder can be tied to: the todo's start time, its due time, or both. */
export const REMIND_ANCHORS = ['start', 'due', 'both']

/**
 * Accept one due-time reminder rule or reject it: `{ offsetMin, at? }` —
 * how many minutes before the anchor the reminder fires (`0` = at the
 * anchor), and which anchor: `start`, `due`, or `both`. Without `at` the
 * anchor is chosen by the todo: its start time when it has one (a time
 * block reminds when it is time to begin, the way a calendar event does),
 * else its due time.
 */
export function sanitizeRemind(raw) {
  if (typeof raw !== 'object' || raw === null) return undefined
  const offsetMin = raw.offsetMin
  if (!Number.isFinite(offsetMin) || offsetMin < 0 || offsetMin > MAX_REMIND_OFFSET_MIN) return undefined
  const at = raw.at === 'start' || raw.at === 'due' || raw.at === 'both' ? raw.at : undefined
  return { offsetMin: Math.round(offsetMin), ...(at !== undefined ? { at } : {}) }
}

/**
 * The anchors a todo's rule actually reminds at, in trigger order: the
 * rule's `at` narrowed to the times the todo has (`both` needs both), or
 * the smart default — start when there is one, else due. Empty when the
 * rule or every anchor is missing.
 */
export function remindAnchorsOf(todo) {
  if (todo === null || typeof todo !== 'object' || todo.remind === undefined) return []
  const hasStart = todo.start !== undefined
  const hasDue = todo.due !== undefined
  const wanted = todo.remind.at !== undefined ? todo.remind.at : hasStart ? 'start' : 'due'
  if (wanted === 'both') {
    const kinds = []
    if (hasStart) kinds.push('start')
    if (hasDue) kinds.push('due')
    return kinds
  }
  if (wanted === 'start') return hasStart ? ['start'] : hasDue ? ['due'] : []
  return hasDue ? ['due'] : hasStart ? ['start'] : []
}

/**
 * Accept the per-anchor delivery stamps `{ start?, due? }` of one todo.
 * A v10 record's single `remindedAt` (the old due-anchored rule) becomes
 * the stamp of the anchor it had: due when the todo has one, else start.
 */
export function sanitizeReminded(raw, hasStart, hasDue, legacyAt) {
  const out = {}
  const source = typeof raw === 'object' && raw !== null ? raw : {}
  for (const kind of ['start', 'due']) {
    if (typeof source[kind] === 'number' && Number.isFinite(source[kind])) out[kind] = source[kind]
  }
  if (typeof legacyAt === 'number' && Number.isFinite(legacyAt)) {
    const kind = hasDue ? 'due' : hasStart ? 'start' : undefined
    if (kind !== undefined && out[kind] === undefined) out[kind] = legacyAt
  }
  return Object.keys(out).length > 0 ? out : undefined
}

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
  const remind = sanitizeRemind(raw.remind)
  // v11 stamps per anchor; a v10 `remindedAt` migrates to the anchor it had.
  const reminded = sanitizeReminded(raw.reminded, start !== undefined, due !== undefined, raw.remindedAt)
  const snoozeUntil = typeof raw.snoozeUntil === 'number' && Number.isFinite(raw.snoozeUntil) ? raw.snoozeUntil : undefined
  const snoozeKind = snoozeUntil !== undefined && (raw.snoozeKind === 'start' || raw.snoozeKind === 'due') ? raw.snoozeKind : 'due'
  // The first due time a todo ever had; a record from before v12 only knows
  // its current due time, which is the closest there is.
  const firstDue = typeof raw.firstDue === 'number' && Number.isFinite(raw.firstDue) ? raw.firstDue : due
  const postponeCount = Number.isInteger(raw.postponeCount) && raw.postponeCount > 0 ? raw.postponeCount : 0
  return {
    id: typeof raw.id === 'string' && raw.id !== '' ? raw.id : 'plan-' + index + '-' + Math.random().toString(36).slice(2, 10),
    text,
    ...(start !== undefined ? { start } : {}),
    ...(due !== undefined ? { due } : {}),
    ...(firstDue !== undefined ? { firstDue } : {}),
    ...(postponeCount > 0 ? { postponeCount } : {}),
    ...(planId !== undefined ? { planId } : {}),
    ...(notes !== undefined ? { notes } : {}),
    ...(repeat !== undefined ? { repeat } : {}),
    ...(priority !== undefined ? { priority } : {}),
    ...(tags !== undefined ? { tags } : {}),
    ...(raw.pinned === true ? { pinned: true } : {}),
    ...(order !== undefined ? { order } : {}),
    ...(doneAt !== undefined ? { doneAt } : {}),
    ...(remind !== undefined ? { remind } : {}),
    ...(reminded !== undefined ? { reminded } : {}),
    ...(snoozeUntil !== undefined ? { snoozeUntil } : {}),
    ...(snoozeUntil !== undefined ? { snoozeKind } : {}),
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

/** The two ledger entry kinds: a completion, or a skipped round of a recurring todo. */
export const COMPLETION_KINDS = ['complete', 'skip']

/**
 * Accept one completion-ledger entry or reject it: `{ id, kind, todoId, at,
 * text?, priority?, tags?, planId?, start?, due?, firstDue?, repeatFreq?,
 * postponeCount?, createdToDoneMs? }` — the todo as it was when it was
 * completed (or skipped). Only what the statistics read is kept.
 */
export function sanitizeCompletion(raw, index) {
  if (typeof raw !== 'object' || raw === null) return null
  if (raw.kind !== 'complete' && raw.kind !== 'skip') return null
  const at = typeof raw.at === 'number' && Number.isFinite(raw.at) ? raw.at : undefined
  const todoId = typeof raw.todoId === 'string' && raw.todoId !== '' ? raw.todoId : undefined
  if (at === undefined || todoId === undefined) return null
  const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
  const tags = sanitizeTags(raw.tags)
  const repeatFreq = raw.repeatFreq === 'daily' || raw.repeatFreq === 'weekly' || raw.repeatFreq === 'interval' || raw.repeatFreq === 'monthly' ? raw.repeatFreq : undefined
  const postponeCount = Number.isInteger(raw.postponeCount) && raw.postponeCount > 0 ? raw.postponeCount : undefined
  return {
    id: typeof raw.id === 'string' && raw.id !== '' ? raw.id : 'c-' + index + '-' + Math.random().toString(36).slice(2, 10),
    kind: raw.kind,
    todoId,
    at,
    ...(typeof raw.text === 'string' ? { text: raw.text.slice(0, MAX_TEXT) } : {}),
    ...(sanitizePriority(raw.priority) !== undefined ? { priority: sanitizePriority(raw.priority) } : {}),
    ...(tags !== undefined ? { tags } : {}),
    ...(typeof raw.planId === 'string' && raw.planId !== '' ? { planId: raw.planId } : {}),
    ...(num(raw.start) !== undefined ? { start: num(raw.start) } : {}),
    ...(num(raw.due) !== undefined ? { due: num(raw.due) } : {}),
    ...(num(raw.firstDue) !== undefined ? { firstDue: num(raw.firstDue) } : {}),
    ...(repeatFreq !== undefined ? { repeatFreq } : {}),
    ...(postponeCount !== undefined ? { postponeCount } : {}),
    ...(num(raw.createdToDoneMs) !== undefined ? { createdToDoneMs: num(raw.createdToDoneMs) } : {}),
  }
}

/** Normalize any parsed value into a clean ledger, oldest first, within the caps. */
export function sanitizeCompletions(raw, now = Date.now()) {
  if (!Array.isArray(raw)) return []
  const cutoff = now - COMPLETIONS_KEEP_MS
  const entries = []
  for (let i = 0; i < raw.length; i++) {
    const entry = sanitizeCompletion(raw[i], i)
    if (entry !== null && entry.at >= cutoff) entries.push(entry)
  }
  entries.sort((left, right) => left.at - right.at)
  return entries.length > COMPLETIONS_MAX ? entries.slice(entries.length - COMPLETIONS_MAX) : entries
}

/** Accept the panel's durable preferences: `{ reviewSeenWeek?: 'YYYY-Www' }`. */
export function sanitizePrefs(raw) {
  const source = typeof raw === 'object' && raw !== null ? raw : {}
  const prefs = {}
  if (typeof source.reviewSeenWeek === 'string' && /^\d{4}-W\d{2}$/.test(source.reviewSeenWeek)) prefs.reviewSeenWeek = source.reviewSeenWeek
  return prefs
}

/**
 * The ledger entries a pre-v12 file implies: every todo still done — in the
 * list or parked in the trash — with a completion stamp becomes one
 * `complete` entry, unless the ledger already holds that todo at that time.
 */
export function backfillCompletions(completions, todos, trash) {
  const known = new Set(completions.map((entry) => entry.todoId + '@' + entry.at))
  const added = []
  const visit = (todo) => {
    if (todo.done !== true || typeof todo.doneAt !== 'number') return
    const key = todo.id + '@' + todo.doneAt
    if (known.has(key)) return
    known.add(key)
    added.push(completionOf(todo, 'complete', todo.doneAt))
  }
  for (const todo of todos) visit(todo)
  for (const entry of trash) if (entry.kind === 'todo') visit(entry.record)
  return [...completions, ...added].sort((left, right) => left.at - right.at)
}

/** One ledger entry for a todo as it is now, at `at`. */
export function completionOf(todo, kind, at) {
  return sanitizeCompletion({
    kind,
    todoId: todo.id,
    at,
    text: todo.text,
    priority: todo.priority,
    tags: todo.tags,
    planId: todo.planId,
    start: todo.start,
    due: todo.due,
    firstDue: todo.firstDue ?? todo.due,
    repeatFreq: todo.repeat !== undefined ? todo.repeat.freq : undefined,
    postponeCount: todo.postponeCount,
    createdToDoneMs: typeof todo.createdAt === 'number' ? at - todo.createdAt : undefined,
  }, 0)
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
          generations: sanitizeGenerations(parsed.generations),
          completions: sanitizeCompletions(parsed.completions),
          prefs: sanitizePrefs(parsed.prefs),
          rev,
        }
      }
      if (Array.isArray(parsed.items)) {
        // v2 (and the v1 legacy shape): the flat item list becomes the todos.
        return { plans: [], todos: sanitizeTodos(parsed.items), trash: [], generations: [], completions: [], prefs: {}, rev }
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

// ── Plan-generation records (the wizard's shared state) ──

/** Bounded optional string. */
function clip(value, max) {
  return typeof value === 'string' && value.trim() !== '' ? value.slice(0, max) : undefined
}

/** Finite number or undefined. */
function finite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** The parsed goal fields; every member is optional. */
export function sanitizeParsed(raw) {
  if (raw === null || typeof raw !== 'object') return {}
  const budget = finite(raw.budgetMinPerDay)
  return {
    ...(clip(raw.title, MAX_TEXT) !== undefined ? { title: clip(raw.title, MAX_TEXT) } : {}),
    ...(finite(raw.deadline) !== undefined ? { deadline: finite(raw.deadline) } : {}),
    ...(budget !== undefined ? { budgetMinPerDay: Math.min(720, Math.max(30, Math.round(budget))) } : {}),
    ...(clip(raw.scope, 200) !== undefined ? { scope: clip(raw.scope, 200) } : {}),
    ...(Array.isArray(raw.tags) ? { tags: sanitizeTags(raw.tags) } : {}),
  }
}

/** The kinds of generator activity the host records from the background conversation. */
export const GENERATION_ACTIVITY_KINDS = ['think', 'tool', 'say', 'turn-end']
/** Activity entries kept per generation: the trail the Research step shows. */
export const MAX_GENERATION_ACTIVITY = 12

/**
 * Accept one activity entry or reject it. A `tool` entry is a call (running,
 * with its `name` and optional argument `hint`) until a later result marks
 * the same `callId` `done`, or `error` when the tool failed; `think` is a
 * model call in progress, `say` a line the agent said, `turn-end` the turn
 * closing while the record still researches.
 */
export function sanitizeActivityEntry(raw) {
  if (raw === null || typeof raw !== 'object' || !GENERATION_ACTIVITY_KINDS.includes(raw.kind)) return undefined
  const base = { at: finite(raw.at) !== undefined ? raw.at : Date.now(), kind: raw.kind }
  if (raw.kind === 'tool') {
    const callId = clip(raw.callId, 80)
    const hint = clip(raw.hint, 80)
    return {
      ...base,
      name: typeof raw.name === 'string' ? raw.name.slice(0, 60) : '',
      ...(callId !== undefined ? { callId } : {}),
      ...(hint !== undefined ? { hint } : {}),
      ...(raw.done === true ? { done: true } : {}),
      ...(raw.error === true ? { error: true } : {}),
    }
  }
  if (raw.kind === 'say') {
    const text = clip(raw.text, 120)
    return text === undefined ? undefined : { ...base, text }
  }
  if (raw.kind === 'turn-end') {
    const reason = clip(raw.reason, 40)
    return { ...base, ...(reason !== undefined ? { reason } : {}) }
  }
  return base
}

/** Accept a stored activity list, newest last, bounded. */
function sanitizeActivity(raw) {
  if (!Array.isArray(raw)) return []
  return raw.slice(-MAX_GENERATION_ACTIVITY).map(sanitizeActivityEntry).filter((entry) => entry !== undefined)
}

/** Accept the picks of finished decision rounds — `[{ text, label }]` — bounded. */
function sanitizeDecisions(raw) {
  if (!Array.isArray(raw)) return []
  return raw.slice(-MAX_DECISIONS).map((pick) => (
    pick !== null && typeof pick === 'object' && typeof pick.text === 'string' && typeof pick.label === 'string'
      ? { text: pick.text.slice(0, 200), label: pick.label.slice(0, 120) }
      : null
  )).filter((pick) => pick !== null)
}

/** The decision round a record is on: 0 before its first question, one more per gen_ask. */
export function askRoundOf(record) {
  return record !== null && typeof record === 'object' && Number.isSafeInteger(record.askRound) && record.askRound > 0
    ? Math.min(record.askRound, MAX_ASK_ROUNDS)
    : 0
}

/** Accept one stored generation record or reject it. */
export function sanitizeGeneration(raw) {
  if (raw === null || typeof raw !== 'object') return null
  if (typeof raw.id !== 'string' || typeof raw.goal !== 'string') return null
  if (!GENERATION_STATUSES.includes(raw.status)) return null
  const facts = Array.isArray(raw.facts)
    ? raw.facts.slice(0, 60).map((fact) => (
      fact !== null && typeof fact === 'object' && typeof fact.text === 'string'
        ? { id: typeof fact.id === 'string' ? fact.id : newId(), text: fact.text.slice(0, 120), kind: fact.kind === 'ok' || fact.kind === 'warn' ? fact.kind : 'info', at: finite(fact.at) !== undefined ? fact.at : Date.now() }
        : null
    )).filter((fact) => fact !== null)
    : []
  const questions = Array.isArray(raw.questions)
    ? raw.questions.slice(0, 5).map((question, index) => {
      if (question === null || typeof question !== 'object' || typeof question.text !== 'string') return null
      const options = Array.isArray(question.options)
        ? question.options.slice(0, 4).map((option, optionIndex) => ({
          id: option !== null && typeof option === 'object' && typeof option.id === 'string' ? option.id : 'o' + (optionIndex + 1),
          label: option !== null && typeof option === 'object' && typeof option.label === 'string' ? option.label.slice(0, 120) : '',
          ...(option !== null && typeof option === 'object' && clip(option.detail, 300) !== undefined ? { detail: clip(option.detail, 300) } : {}),
          recommended: option !== null && typeof option === 'object' && option.recommended === true,
        })).filter((option) => option.label !== '')
        : []
      if (options.length < 2) return null
      // Exactly one recommended option: the first flagged one, else the first.
      const recommendedIndex = options.findIndex((option) => option.recommended)
      const normalized = options.map((option, optionIndex) => ({ ...option, recommended: optionIndex === (recommendedIndex >= 0 ? recommendedIndex : 0) }))
      const answer = question.answer
      return {
        id: typeof question.id === 'string' ? question.id : 'q' + (index + 1),
        text: question.text.slice(0, 200),
        ...(clip(question.why, 200) !== undefined ? { why: clip(question.why, 200) } : {}),
        options: normalized,
        ...(typeof answer === 'string' && normalized.some((option) => option.id === answer) ? { answer } : {}),
      }
    }).filter((question) => question !== null)
    : []
  return {
    id: raw.id,
    goal: raw.goal.slice(0, MAX_TEXT),
    status: raw.status,
    createdAt: finite(raw.createdAt) !== undefined ? raw.createdAt : Date.now(),
    updatedAt: finite(raw.updatedAt) !== undefined ? raw.updatedAt : Date.now(),
    ...(typeof raw.sessionId === 'string' ? { sessionId: raw.sessionId } : {}),
    mode: raw.mode === 'manual' ? 'manual' : 'session',
    parsed: sanitizeParsed(raw.parsed),
    facts,
    questions,
    // The research/decision loop: which decision round the record is on and
    // the picks of the rounds already finished (the next research builds on them).
    askRound: askRoundOf(raw),
    decisions: sanitizeDecisions(raw.decisions),
    ...(Array.isArray(raw.activity) ? { activity: sanitizeActivity(raw.activity) } : {}),
    ...(finite(raw.lastActivityAt) !== undefined ? { lastActivityAt: raw.lastActivityAt } : {}),
    ...(finite(raw.answeredAt) !== undefined ? { answeredAt: raw.answeredAt } : {}),
    ...(finite(raw.draftingAt) !== undefined ? { draftingAt: raw.draftingAt } : {}),
    ...(finite(raw.streamChars) !== undefined && raw.streamChars >= 0 ? { streamChars: Math.floor(raw.streamChars) } : {}),
    ...(raw.draft !== undefined && raw.draft !== null ? { draft: sanitizeDraft(raw.draft) } : {}),
    ...(Array.isArray(raw.schedule) ? { schedule: raw.schedule.slice(0, 200).map((block) => (
      block !== null && typeof block === 'object' && typeof block.id === 'string' && finite(block.start) !== undefined && finite(block.due) !== undefined
        ? { id: block.id, start: block.start, due: block.due }
        : null
    )).filter((block) => block !== null) } : {}),
    ...(raw.summary !== null && typeof raw.summary === 'object' && finite(raw.summary.days) !== undefined
      ? { summary: { days: raw.summary.days, ...(finite(raw.summary.bufferDays) !== undefined ? { bufferDays: raw.summary.bufferDays } : {}), over: raw.summary.over === true } }
      : {}),
    ...(raw.edits !== undefined && raw.edits !== null && typeof raw.edits === 'object' ? { edits: sanitizeEdits(raw.edits) } : {}),
    ...(typeof raw.planId === 'string' ? { planId: raw.planId } : {}),
    ...(typeof raw.error === 'string' ? { error: raw.error.slice(0, 300) } : {}),
    // Why the background conversation could not be started, for a manual record.
    ...(typeof raw.launchError === 'string' ? { launchError: raw.launchError.slice(0, 300) } : {}),
    confirmedByUser: raw.confirmedByUser === true,
  }
}

/**
 * The answered questions of one record as the answer prompt lists them:
 * `[{ id, text, label, defaulted? }]`, in question order. A record whose
 * questions carry no answer yet yields an empty list.
 */
export function generationAnswers(record) {
  if (record === null || typeof record !== 'object' || !Array.isArray(record.questions)) return []
  const answered = []
  for (const question of record.questions) {
    if (question === null || typeof question !== 'object' || typeof question.answer !== 'string') continue
    const option = Array.isArray(question.options) ? question.options.find((one) => one !== null && typeof one === 'object' && one.id === question.answer) : undefined
    if (option === undefined) continue
    const recommended = question.options.find((one) => one !== null && typeof one === 'object' && one.recommended === true)
    answered.push({
      id: question.id,
      text: question.text,
      label: option.label,
      // Stored answers cannot tell a default from a deliberate pick of the
      // recommended option; the prompt words both the same way.
      ...(recommended !== undefined && recommended.id === option.id ? { defaulted: true } : {}),
    })
  }
  return answered
}

/** Accept a stored generation list, dropping malformed records. */
export function sanitizeGenerations(raw) {
  if (!Array.isArray(raw)) return []
  const records = []
  for (let i = 0; i < raw.length; i++) {
    const record = sanitizeGeneration(raw[i])
    if (record !== null) records.push(record)
  }
  return pruneGenerations(records)
}

/** Keep the newest GENERATIONS_MAX records. */
function pruneGenerations(records) {
  return records.length > GENERATIONS_MAX ? records.slice(records.length - GENERATIONS_MAX) : records
}

/** The draft an agent submits: steps with estimates, risks with fallbacks, a done definition. */
export function sanitizeDraft(raw) {
  if (raw === null || typeof raw !== 'object') throw new Error('draft must be an object')
  const steps = Array.isArray(raw.steps) ? raw.steps : []
  if (steps.length === 0) throw new Error('draft needs at least one step')
  const cleanSteps = steps.slice(0, 200).map((step, index) => {
    if (step === null || typeof step !== 'object') throw new Error('step ' + (index + 1) + ' must be an object')
    const text = clip(step.text, MAX_TEXT)
    if (text === undefined) throw new Error('step ' + (index + 1) + ' needs text')
    const estimate = finite(step.estimateMin)
    return {
      id: typeof step.id === 'string' ? step.id : 's' + (index + 1),
      text,
      ...(clip(step.phase, 60) !== undefined ? { phase: clip(step.phase, 60) } : {}),
      estimateMin: estimate !== undefined ? Math.min(480, Math.max(15, Math.round(estimate))) : 60,
      ...(step.priority === 'q1' || step.priority === 'q2' || step.priority === 'q3' || step.priority === 'q4' ? { priority: step.priority } : {}),
      ...(clip(step.notes, MAX_NOTES) !== undefined ? { notes: clip(step.notes, MAX_NOTES) } : {}),
      ...(Array.isArray(step.dependsOn) ? { dependsOn: step.dependsOn.filter((id) => typeof id === 'string').slice(0, 10) } : {}),
    }
  })
  const known = new Set(cleanSteps.map((step) => step.id))
  for (const step of cleanSteps) {
    if (step.dependsOn !== undefined) step.dependsOn = step.dependsOn.filter((id) => known.has(id) && id !== step.id)
  }
  const risks = Array.isArray(raw.risks)
    ? raw.risks.slice(0, 10).map((risk) => ({
      text: risk !== null && typeof risk === 'object' && typeof risk.text === 'string' ? risk.text.slice(0, 200) : '',
      ...(risk !== null && typeof risk === 'object' && clip(risk.fallback, 200) !== undefined ? { fallback: clip(risk.fallback, 200) } : {}),
    })).filter((risk) => risk.text !== '')
    : []
  const dod = Array.isArray(raw.dod) ? raw.dod.filter((item) => typeof item === 'string' && item.trim() !== '').slice(0, 10).map((item) => item.slice(0, 200)) : []
  return {
    title: clip(raw.title, MAX_TEXT) !== undefined ? clip(raw.title, MAX_TEXT) : 'Plan',
    ...(finite(raw.deadline) !== undefined ? { deadline: finite(raw.deadline) } : {}),
    steps: cleanSteps,
    risks,
    dod,
  }
}

/** Panel-side edits before the commit: removed steps, time overrides, a new order. */
export function sanitizeEdits(raw) {
  const removed = Array.isArray(raw.removed) ? raw.removed.filter((id) => typeof id === 'string').slice(0, 200) : []
  const time = {}
  if (raw.time !== null && typeof raw.time === 'object') {
    for (const [id, when] of Object.entries(raw.time).slice(0, 200)) {
      if (when !== null && typeof when === 'object' && finite(when.start) !== undefined && finite(when.due) !== undefined) time[id] = { start: when.start, due: when.due }
    }
  }
  const order = Array.isArray(raw.order) ? raw.order.filter((id) => typeof id === 'string').slice(0, 200) : []
  return { removed, time, order }
}

/** Local clock time on a day: `hour:minute` as milliseconds since that day's midnight. */
function atClock(dayStart, hour, minute) {
  const date = new Date(dayStart)
  date.setHours(hour, minute, 0, 0)
  return date.getTime()
}

/** Default daily budget when the goal names none: six focused hours. */
const DEFAULT_BUDGET_MIN = 360
/** Shortest block worth scheduling. */
const MIN_BLOCK_MIN = 15
/** Pause between two blocks of one day. */
const BLOCK_GAP_MIN = 10
/** A day with less than this left today starts tomorrow instead. */
const MIN_TODAY_LEFT_MIN = 30

/**
 * Spread draft steps over days: dependencies first, every day at most
 * `budgetMinPerDay` minutes of blocks starting 09:00 (today from now on when
 * enough is left), and a buffer-day count against the deadline. Pure.
 * @param steps - sanitized draft steps.
 * @param parsed - the generation's parsed fields (`budgetMinPerDay`, `deadline`).
 * @param nowMs - the scheduling moment.
 * @returns `{ blocks: [{ id, start, due }], days, bufferDays?, over }`
 */
export function scheduleDraft(steps, parsed, nowMs) {
  const budget = parsed !== null && typeof parsed === 'object' && finite(parsed.budgetMinPerDay) !== undefined
    ? Math.min(720, Math.max(30, parsed.budgetMinPerDay))
    : DEFAULT_BUDGET_MIN
  const order = topoOrder(steps)
  const blocks = []
  let dayStart = startOfDayLocal(nowMs)
  let cursor = Math.max(nowMs + 15 * 60000, atClock(dayStart, 9, 0))
  let capacity = Math.min(budget, Math.floor((atClock(dayStart, 22, 0) - cursor) / 60000))
  if (capacity < MIN_TODAY_LEFT_MIN) {
    dayStart = shiftDays(dayStart, 1)
    cursor = atClock(dayStart, 9, 0)
    capacity = budget
  }
  let used = 0
  const days = new Set([dayStart])
  const nextDay = () => {
    dayStart = shiftDays(dayStart, 1)
    cursor = atClock(dayStart, 9, 0)
    capacity = budget
    used = 0
    days.add(dayStart)
  }
  for (const step of order) {
    const estimate = step.estimateMin !== undefined ? step.estimateMin : 60
    if (used > 0 && used + estimate > capacity) nextDay()
    blocks.push({ id: step.id, start: cursor, due: cursor + estimate * 60000 })
    cursor += (estimate + BLOCK_GAP_MIN) * 60000
    used += estimate + BLOCK_GAP_MIN
    if (used >= capacity - (MIN_BLOCK_MIN - 1)) nextDay()
  }
  const deadline = parsed !== null && typeof parsed === 'object' ? finite(parsed.deadline) : undefined
  let bufferDays
  let over = false
  if (deadline !== undefined && blocks.length > 0) {
    const lastDay = startOfDayLocal(blocks[blocks.length - 1].due)
    bufferDays = Math.max(0, dayDelta(lastDay, deadline))
    over = blocks[blocks.length - 1].due > deadline
  }
  return { blocks, days: days.size, ...(bufferDays !== undefined ? { bufferDays } : {}), over }
}

/** Kahn's order by `dependsOn`, ties in input order; a cycle's members keep input order at the end. */
function topoOrder(steps) {
  const byId = new Map(steps.map((step) => [step.id, step]))
  const pending = new Map()
  for (const step of steps) {
    const upstream = (step.dependsOn !== undefined ? step.dependsOn : []).filter((id) => byId.has(id))
    pending.set(step.id, new Set(upstream))
  }
  const output = []
  const done = new Set()
  for (let round = 0; round < steps.length && output.length < steps.length; round++) {
    let progressed = false
    for (const step of steps) {
      if (done.has(step.id)) continue
      const waiting = pending.get(step.id)
      if ([...waiting].some((id) => !done.has(id))) continue
      done.add(step.id)
      output.push(step)
      progressed = true
    }
    if (!progressed) break
  }
  // Whatever a cycle held back follows in input order.
  for (const step of steps) if (!done.has(step.id)) output.push(step)
  return output
}

/** Local midnight of a time (same arithmetic as the client's day grouping). */
function startOfDayLocal(ms) {
  const date = new Date(ms)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

/**
 * Apply the panel's edits to a scheduled draft: dropped steps, moved blocks,
 * and a manual order (by start time otherwise). Returns the kept blocks with
 * their steps, earliest first.
 */
export function applyDraftEdits(draft, schedule, edits) {
  const byId = new Map(draft.steps.map((step) => [step.id, step]))
  const removed = new Set(edits !== undefined ? edits.removed : [])
  const rankOf = new Map((edits !== undefined ? edits.order : []).map((id, index) => [id, index]))
  const blocks = schedule
    .filter((block) => byId.has(block.id) && !removed.has(block.id))
    .map((block) => ({
      step: byId.get(block.id),
      start: edits !== undefined && edits.time[block.id] !== undefined ? edits.time[block.id].start : block.start,
      due: edits !== undefined && edits.time[block.id] !== undefined ? edits.time[block.id].due : block.due,
    }))
  blocks.sort((left, right) => {
    const leftRank = rankOf.has(left.step.id) ? rankOf.get(left.step.id) : Number.MAX_SAFE_INTEGER
    const rightRank = rankOf.has(right.step.id) ? rankOf.get(right.step.id) : Number.MAX_SAFE_INTEGER
    return leftRank !== rightRank ? leftRank - rightRank : left.start - right.start
  })
  return blocks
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
    // A round's first due time is its own: the series moves on.
    due: next.due,
    firstDue: next.due,
    ...(todo.planId !== undefined ? { planId: todo.planId } : {}),
    ...(todo.notes !== undefined ? { notes: todo.notes } : {}),
    ...(todo.priority !== undefined ? { priority: todo.priority } : {}),
    ...(todo.tags !== undefined ? { tags: [...todo.tags] } : {}),
    ...(todo.repeat !== undefined ? { repeat: { ...todo.repeat } } : {}),
    // The rule rides along; the dispatcher's stamps do not — a fresh round
    // reminds again at its own due time.
    ...(todo.remind !== undefined ? { remind: { ...todo.remind } } : {}),
    done: false,
    createdAt: nowMs,
  }
}

/**
 * Create the store bound to one data file.
 * @param {string} [dataFile] - override for tests; defaults to the shared file.
 * @param {string} [legacyFile] - override for tests; the todo-assistant file
 *   adopted once when the plan file is absent.
 * @param {object} [options] - `{ defaultRemindOffsetMin, defaultBlockMinutes }`: the
 *   reminder rule every new timed todo gets when the caller names none (0 =
 *   at the due time; undefined or null adds none), and the length in minutes
 *   of the end time a start-only todo gets on creation and edit (60 by
 *   default; 0 or null leaves it a point event). See `defaultBlockMinutes`.
 * @returns the store handle used by the tool and the routes.
 */
export function createStore(dataFile, legacyFile, options) {
  const file = dataFile !== undefined ? dataFile : path.join(dshHome(), 'storages', 'plan-assistant', 'plans.json')
  const defaultRemind = options !== null && typeof options === 'object'
    && Number.isFinite(options.defaultRemindOffsetMin) ? sanitizeRemind({ offsetMin: options.defaultRemindOffsetMin }) : undefined
  const defaultBlock = defaultBlockMinutes(options !== null && typeof options === 'object' ? options.defaultBlockMinutes : undefined)
  const legacy = legacyFile !== undefined ? legacyFile : path.join(dshHome(), 'storages', 'todo-assistant', 'todos.json')
  const dir = path.dirname(file)
  let plans = []
  let todos = []
  let trash = []
  let generations = []
  // The completion ledger and the panel's preferences (schema v12).
  let completions = []
  let prefs = {}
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
    generations = own.generations
    completions = own.completions
    prefs = own.prefs
    rev = own.rev
  } else {
    // First run of the plan assistant: adopt the todo-assistant list once,
    // keeping the legacy file in place as the untouched backup.
    const previous = readSnapshot(legacy)
    if (previous !== undefined) {
      plans = previous.plans
      todos = dropOrphanPlanIds(plans, previous.todos)
      trash = []
      generations = []
      completions = []
      prefs = {}
      rev = previous.rev
      adopted = todos.length > 0
    }
  }
  // A file from before the ledger gets the entries its done todos imply.
  const backfilled = backfillCompletions(completions, todos, trash)
  if (backfilled.length !== completions.length) {
    completions = backfilled
    rev += 1
    adopted = true
  }

  /** Publish the current state durably; a failed write keeps the session in memory. */
  function persist() {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      const temp = file + '.tmp-' + process.pid + '-' + Date.now()
      fs.writeFileSync(temp, JSON.stringify({ version: DATA_VERSION, rev, plans, todos, trash, generations, completions, prefs }, null, 2), { mode: 0o600 })
      fs.renameSync(temp, file)
    } catch (_error) {
      // The in-memory data stays authoritative for this run.
    }
    for (const listener of listeners) {
      try { listener() } catch (_error) { /* one observer never blocks others */ }
    }
  }

  if (adopted) persist()

  /**
   * Append one ledger entry for a todo (a completion or a skipped round),
   * keeping the caps; returns the entry.
   */
  function recordCompletion(todo, kind, at) {
    const entry = completionOf(todo, kind, at)
    if (entry === null) return null
    completions.push(entry)
    completions = sanitizeCompletions(completions, Date.now())
    return entry
  }

  /** Drop the completion entry a reopen retracts: the todo's own `doneAt`. */
  function forgetCompletion(todo) {
    if (typeof todo.doneAt !== 'number') return
    completions = completions.filter((entry) => !(entry.kind === 'complete' && entry.todoId === todo.id && entry.at === todo.doneAt))
  }

  /** The ledger, oldest first. */
  function listCompletions() {
    return completions.slice()
  }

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
    return { plans: plans.slice(), todos: todos.slice(), trash: trash.slice(), generations: listGenerations(), completions: completions.slice(), prefs: { ...prefs } }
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

  /**
   * Validate one raw add-item shape into store fields; throws on bad input.
   * A caller that names no reminder rule gets the store's default (when it
   * has one and the todo carries a time to anchor it), and a todo with a
   * start but no end gets the default block length as its due time.
   */
  function cleanTodoFields(text, due, planId, start, notes, repeat, priority, tags, remind) {
    const cleanText = typeof text === 'string' ? text.trim().slice(0, MAX_TEXT) : ''
    if (cleanText === '') throw new Error('todo text must be a non-empty line')
    let dueMs = typeof due === 'number' && Number.isFinite(due) ? due : undefined
    const startMs = typeof start === 'number' && Number.isFinite(start) ? start : undefined
    if (dueMs === undefined) dueMs = defaultBlockEnd(startMs, defaultBlock)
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
    let cleanRemind
    if (remind !== undefined && remind !== null) {
      cleanRemind = sanitizeRemind(remind)
      if (cleanRemind === undefined) {
        throw new Error('remind must be { offsetMin: 0..' + MAX_REMIND_OFFSET_MIN + ', at?: start | due | both }')
      }
    } else if (defaultRemind !== undefined && (dueMs !== undefined || startMs !== undefined)) {
      cleanRemind = { ...defaultRemind }
    }
    if (cleanRemind !== undefined && dueMs === undefined && startMs === undefined) {
      throw new Error('a reminder needs a due or start time to anchor it')
    }
    return { text: cleanText, due: dueMs, planId: owner !== undefined ? owner.id : undefined, start: startMs, notes: cleanNotes, repeat: cleanRepeat, priority: cleanPriority, tags: cleanTags, remind: cleanRemind }
  }

  /**
   * Stamp the anchors of a just-created todo whose reminder point already
   * lies in the past (a todo added for a time that has slipped by, an
   * imported overdue line): that anchor's reminder counts as delivered, so
   * nothing fires the moment it lands.
   */
  function consumePastReminder(todo, nowMs) {
    if (todo.remind === undefined) return todo
    for (const kind of remindAnchorsOf(todo)) {
      const anchor = kind === 'start' ? todo.start : todo.due
      if (anchor !== undefined && anchor - todo.remind.offsetMin * 60000 <= nowMs) {
        if (todo.reminded === undefined) todo.reminded = {}
        todo.reminded[kind] = nowMs
      }
    }
    return todo
  }

  /** Append one todo, optionally with times, notes, owning plan, priority, tags, repeat rule, and reminder; returns it. */
  function addTodo(text, due, planId, start, notes, repeat, priority, tags, remind) {
    ensureRollover(Date.now())
    const fields = cleanTodoFields(text, due, planId, start, notes, repeat, priority, tags, remind)
    const nowMs = Date.now()
    const todo = consumePastReminder({
      id: newId(),
      text: fields.text,
      ...(fields.start !== undefined ? { start: fields.start } : {}),
      ...(fields.due !== undefined ? { due: fields.due, firstDue: fields.due } : {}),
      ...(fields.planId !== undefined ? { planId: fields.planId } : {}),
      ...(fields.notes !== undefined ? { notes: fields.notes } : {}),
      ...(fields.priority !== undefined ? { priority: fields.priority } : {}),
      ...(fields.tags !== undefined ? { tags: fields.tags } : {}),
      ...(fields.repeat !== undefined ? { repeat: fields.repeat } : {}),
      ...(fields.remind !== undefined ? { remind: fields.remind } : {}),
      done: false,
      createdAt: nowMs,
    }, nowMs)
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
      return cleanTodoFields(item.text, item.due, item.planId, item.start, item.notes, item.repeat, item.priority, item.tags, item.remind)
    })
    const nowMs = Date.now()
    const added = fields.map((one) => consumePastReminder({
      id: newId(),
      text: one.text,
      ...(one.start !== undefined ? { start: one.start } : {}),
      ...(one.due !== undefined ? { due: one.due, firstDue: one.due } : {}),
      ...(one.planId !== undefined ? { planId: one.planId } : {}),
      ...(one.notes !== undefined ? { notes: one.notes } : {}),
      ...(one.priority !== undefined ? { priority: one.priority } : {}),
      ...(one.tags !== undefined ? { tags: one.tags } : {}),
      ...(one.repeat !== undefined ? { repeat: one.repeat } : {}),
      ...(one.remind !== undefined ? { remind: one.remind } : {}),
      done: false,
      createdAt: nowMs,
    }, nowMs))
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
    // A moved anchor re-arms the reminder: the next point is a new one.
    const rearm = () => { delete next.reminded; delete next.snoozeUntil; delete next.snoozeKind }
    if (patch.due !== undefined) {
      if (patch.due === null) {
        delete next.due
        delete next.firstDue
        if (next.repeat !== undefined && patch.repeat === undefined) {
          // No anchor left: this round becomes standalone.
          delete next.repeat
          delete next.spawned
        }
        // A reminder survives on the start time when there is one; without
        // either it goes with the time it was about. (A start that remains
        // gets its end time back from the default block length below.)
        if (next.start === undefined) delete next.remind
        rearm()
      }
      else if (typeof patch.due === 'number' && Number.isFinite(patch.due)) {
        next.due = patch.due
        // A todo that never had a due time gets this one as its first; a
        // rescheduled todo keeps the first it had.
        if (next.firstDue === undefined) next.firstDue = patch.due
        rearm()
      }
      else throw new Error('due must be epoch milliseconds or null to clear')
    }
    if (patch.start !== undefined) {
      if (patch.start === null) {
        delete next.start
        // A start-anchored rule falls back to the due time when one remains.
        if (next.due === undefined) delete next.remind
        else if (next.remind !== undefined && next.remind.at === 'both') next.remind = { offsetMin: next.remind.offsetMin, at: 'due' }
        rearm()
      }
      else if (typeof patch.start === 'number' && Number.isFinite(patch.start)) { next.start = patch.start; rearm() }
      else throw new Error('start must be epoch milliseconds or null to clear')
    }
    if (patch.remind !== undefined) {
      if (patch.remind === null || patch.remind === '') {
        delete next.remind
        rearm()
      } else {
        const cleanRemind = sanitizeRemind(patch.remind)
        if (cleanRemind === undefined) {
          throw new Error('remind must be { offsetMin: 0..' + MAX_REMIND_OFFSET_MIN + ', at?: start | due | both }, or null to clear')
        }
        if (next.due === undefined && next.start === undefined) throw new Error('a reminder needs a due or start time to anchor it')
        next.remind = cleanRemind
        rearm()
      }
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
    // A start with no end gets the default block length — on a new start
    // time, and again when the end was cleared while a start remains.
    if (next.start !== undefined && next.due === undefined) {
      const filled = defaultBlockEnd(next.start, defaultBlock)
      if (filled !== undefined) next.due = filled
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
    if (todo.done) {
      todo.doneAt = Date.now()
      delete todo.snoozeUntil
      delete todo.snoozeKind
      recordCompletion(todo, 'complete', todo.doneAt)
    } else {
      forgetCompletion(todo)
      delete todo.doneAt
    }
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
      if (next.done) {
        next.doneAt = Date.now()
        delete next.snoozeUntil
        delete next.snoozeKind
        recordCompletion(next, 'complete', next.doneAt)
      } else {
        forgetCompletion(next)
        delete next.doneAt
      }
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
    if (todo.done) {
      todo.doneAt = Date.now()
      delete todo.snoozeUntil
      delete todo.snoozeKind
      recordCompletion(todo, 'complete', todo.doneAt)
    } else {
      forgetCompletion(todo)
      delete todo.doneAt
    }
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
    if (typeof due === 'number' && Number.isFinite(due)) {
      todo.due = due
      if (todo.firstDue === undefined) todo.firstDue = due
      // A new anchor re-arms the reminder.
      delete todo.reminded
      delete todo.snoozeUntil
      delete todo.snoozeKind
    } else {
      delete todo.due
      delete todo.firstDue
      delete todo.repeat
      delete todo.spawned
      delete todo.remind
      delete todo.reminded
      delete todo.snoozeUntil
      delete todo.snoozeKind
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
      // The shift is the one thing the statistics count as a postponement;
      // the first due time stays what it was.
      next.postponeCount = (typeof todo.postponeCount === 'number' ? todo.postponeCount : 0) + 1
      // The shifted time is a new reminder point.
      delete next.reminded
      delete next.snoozeUntil
      delete next.snoozeKind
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
    // A legacy list may hold done todos the ledger has never seen.
    completions = backfillCompletions(completions, todos, trash)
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
    // A skipped round is a ledger fact too: the series' hit rate counts it.
    recordCompletion(todo, 'skip', Date.now())
    pushTrash('todo', todo)
    persist()
    return { removed: todo, successor }
  }

  // ── Time reminders (the dispatcher's writes; see reminders.js) ──

  /**
   * Shift todos by a number of minutes — the "推迟 N 分钟" action on a
   * reminder card or banner: start and due move together, the reminder
   * stamps clear so it re-arms at the new anchor, and a pending snooze goes.
   * Todos without any time are skipped. Returns `{ shifted, skipped }`.
   */
  function shiftMinutes(ids, minutes) {
    ensureRollover(Date.now())
    const count = typeof minutes === 'number' && Number.isFinite(minutes) ? Math.round(minutes) : 10
    if (count === 0 || count > MAX_REMIND_OFFSET_MIN) throw new Error('minutes must be between 1 and ' + MAX_REMIND_OFFSET_MIN + ' (30 days), excluding 0')
    const wanted = new Set(Array.isArray(ids) ? ids : [ids])
    const shifted = []
    let skipped = 0
    todos = todos.map((todo) => {
      if (!wanted.has(todo.id)) return todo
      if (todo.due === undefined && todo.start === undefined) { skipped += 1; return todo }
      const next = { ...todo }
      if (todo.due !== undefined) next.due = todo.due + count * 60000
      if (todo.start !== undefined) next.start = todo.start + count * 60000
      delete next.reminded
      delete next.snoozeUntil
      delete next.snoozeKind
      shifted.push(next)
      return next
    })
    if (shifted.length > 0) {
      rev += 1
      persist()
    }
    return { shifted, skipped }
  }

  /**
   * Record that reminders were delivered at `at`: `entries` is
   * `[{ id, kinds: ['start' | 'due', …] }]`, one per todo with the anchors
   * that fired. One revision, one persist, so the panel learns of every one
   * of them at once; a pending snooze is cleared by the delivery. Todos not
   * found or done are skipped. Returns the ids that took a stamp.
   */
  function markReminded(entries, at) {
    const stamp = typeof at === 'number' && Number.isFinite(at) ? at : Date.now()
    const wanted = new Map()
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (entry === null || typeof entry !== 'object' || typeof entry.id !== 'string') continue
      const kinds = Array.isArray(entry.kinds) ? entry.kinds.filter((kind) => kind === 'start' || kind === 'due') : []
      if (kinds.length === 0) continue
      wanted.set(entry.id, [...new Set([...(wanted.get(entry.id) ?? []), ...kinds])])
    }
    const stamped = []
    for (const todo of todos) {
      const kinds = wanted.get(todo.id)
      if (kinds === undefined || todo.done) continue
      if (todo.reminded === undefined) todo.reminded = {}
      for (const kind of kinds) todo.reminded[kind] = stamp
      delete todo.snoozeUntil
      delete todo.snoozeKind
      stamped.push(todo.id)
    }
    if (stamped.length > 0) {
      rev += 1
      persist()
    }
    return stamped
  }

  /**
   * Snooze the reminders of these todos until `until`: the dispatcher fires
   * them again then, as the anchor `kind` names (the one the user snoozed).
   * Done or unknown todos are skipped; one revision, one persist. Returns
   * the ids that took the snooze.
   */
  function snoozeReminder(ids, until, kind = 'due') {
    if (typeof until !== 'number' || !Number.isFinite(until)) throw new Error('snooze needs a finite until time')
    if (kind !== 'start' && kind !== 'due') throw new Error('snooze needs the anchor kind: start or due')
    const wanted = new Set(Array.isArray(ids) ? ids : [ids])
    const snoozed = []
    for (const todo of todos) {
      if (!wanted.has(todo.id) || todo.done) continue
      todo.snoozeUntil = until
      todo.snoozeKind = kind
      snoozed.push(todo.id)
    }
    if (snoozed.length > 0) {
      rev += 1
      persist()
    }
    return snoozed
  }

  /**
   * Set, replace, or clear the reminder rule of many todos in one write (the
   * agent's plan-level remind: every open step). Todos without a due or
   * start time are skipped — there is nothing to anchor a rule to — and done
   * or unknown ones too. Returns the updated todos.
   */
  function setReminderMany(ids, remind) {
    const wanted = new Set(Array.isArray(ids) ? ids : [ids])
    const cleanRemind = remind === null || remind === undefined ? undefined : sanitizeRemind(remind)
    if (remind !== null && remind !== undefined && cleanRemind === undefined) {
      throw new Error('remind must be { offsetMin: 0..' + MAX_REMIND_OFFSET_MIN + ', at?: start | due | both }, or null to clear')
    }
    // Validate the whole set before touching anything, so a refused rule
    // leaves every todo exactly as it was.
    const targets = todos.filter((todo) => wanted.has(todo.id) && !todo.done
      && (cleanRemind === undefined || todo.due !== undefined || todo.start !== undefined))
    const updated = []
    for (const todo of targets) {
      if (cleanRemind === undefined) delete todo.remind
      else todo.remind = { ...cleanRemind }
      delete todo.reminded
      delete todo.snoozeUntil
      delete todo.snoozeKind
      updated.push(todo)
    }
    if (updated.length > 0) {
      rev += 1
      persist()
    }
    return updated
  }

  // ── Plan-generation records (see GENERATOR-SPEC §2–§3) ──

  /** One generation record by id. */
  function findGeneration(id) {
    return generations.find((record) => record.id === id)
  }

  /** The generation records, newest first. */
  function listGenerations() {
    return generations.slice().sort((left, right) => right.createdAt - left.createdAt)
  }

  /** The newest record still in progress, if any. */
  function activeGeneration() {
    return listGenerations().find((record) => GENERATION_ACTIVE.includes(record.status))
  }

  /** Start a record for one goal; `extra` carries the mode and session id. */
  function createGeneration(goal, parsed, extra) {
    const cleanGoal = typeof goal === 'string' ? goal.trim().slice(0, MAX_TEXT) : ''
    if (cleanGoal === '') throw new Error('goal must be a non-empty line')
    const now = Date.now()
    const record = {
      id: newId(),
      goal: cleanGoal,
      status: 'parsing',
      createdAt: now,
      updatedAt: now,
      ...(extra !== undefined && extra.mode === 'manual' ? { mode: 'manual' } : { mode: 'session' }),
      ...(extra !== undefined && typeof extra.sessionId === 'string' ? { sessionId: extra.sessionId } : {}),
      parsed: sanitizeParsed(parsed),
      facts: [],
      questions: [],
      askRound: 0,
      decisions: [],
      confirmedByUser: false,
    }
    generations.push(record)
    generations = pruneGenerations(generations)
    rev += 1
    persist()
    return record
  }

  /** Move a record to `next`, refusing transitions the state machine forbids. */
  function transitionGeneration(id, next) {
    const record = findGeneration(id)
    if (record === undefined) throw new Error('no generation with id ' + JSON.stringify(id))
    if (record.status === next) return record
    if (!GENERATION_TRANSITIONS[record.status].includes(next)) {
      throw new Error('STATE_CONFLICT: generation ' + id + ' is ' + record.status + ' and cannot move to ' + next)
    }
    record.status = next
    record.updatedAt = Date.now()
    rev += 1
    persist()
    return record
  }

  /** The record an agent action may write to; terminal records refuse. */
  function requireActiveGeneration(id, action) {
    const record = findGeneration(id)
    if (record === undefined) throw new Error('no generation with id ' + JSON.stringify(id))
    if (!GENERATION_ACTIVE.includes(record.status)) {
      throw new Error('STATE_CONFLICT: generation ' + id + ' is ' + record.status + '; ' + action + ' is not allowed')
    }
    return record
  }

  /** Replace the parsed goal fields (the wizard's Understand step); the status stays. */
  function updateGenerationParsed(id, patch) {
    const record = requireActiveGeneration(id, 'updateParsed')
    record.parsed = sanitizeParsed({ ...record.parsed, ...(patch !== null && typeof patch === 'object' ? patch : {}) })
    record.updatedAt = Date.now()
    rev += 1
    persist()
    return record
  }

  /** Append one research fact. */
  function addGenerationFact(id, text, kind) {
    const record = requireActiveGeneration(id, 'gen_fact')
    const clean = typeof text === 'string' ? text.trim().slice(0, 120) : ''
    if (clean === '') throw new Error('fact text must be a non-empty line')
    if (record.facts.length >= 60) record.facts.shift()
    record.facts.push({ id: newId(), text: clean, kind: kind === 'ok' || kind === 'warn' ? kind : 'info', at: Date.now() })
    record.updatedAt = Date.now()
    rev += 1
    persist()
    return record
  }

  /**
   * Append one activity entry to the generation running in `sessionId`; the
   * host writes these as the background conversation commits events. A tool
   * result completes its call's entry instead of adding one. Returns whether
   * anything changed. Activity is liveness, not progress: it leaves
   * `updatedAt` alone, so `expireStaleGenerations` still measures the agent's
   * own gen_* reports.
   */
  function recordGenerationActivity(sessionId, entry) {
    if (typeof sessionId !== 'string' || sessionId === '') return false
    const record = generations.find((one) => one.sessionId === sessionId && GENERATION_ACTIVE.includes(one.status))
    if (record === undefined) return false
    if (!Array.isArray(record.activity)) record.activity = []
    const clean = sanitizeActivityEntry({ ...(entry !== null && typeof entry === 'object' ? entry : {}), at: Date.now() })
    if (clean === undefined) return false
    if (clean.kind === 'tool' && clean.done === true && clean.callId !== undefined) {
      const pending = record.activity.find((one) => one.kind === 'tool' && one.callId === clean.callId && one.done !== true)
      if (pending === undefined) return false
      pending.done = true
      if (clean.error === true) pending.error = true
    } else {
      record.activity.push(clean)
      if (record.activity.length > MAX_GENERATION_ACTIVITY) record.activity.splice(0, record.activity.length - MAX_GENERATION_ACTIVITY)
      // A new model call starts a new stream: its length counts from zero.
      if (clean.kind === 'think') record.streamChars = 0
    }
    record.lastActivityAt = clean.at
    rev += 1
    persist()
    return true
  }

  /**
   * Note that the generator's current model call has streamed `chars`
   * characters so far (the host throttles these writes). Liveness for the
   * long silent stretch while the agent composes the whole draft: the count
   * is shown, and the stamp keeps the panel from calling the wait stuck.
   * Returns whether a live generation in `sessionId` took it.
   */
  function recordGenerationStream(sessionId, chars) {
    if (typeof sessionId !== 'string' || sessionId === '') return false
    const record = generations.find((one) => one.sessionId === sessionId && GENERATION_ACTIVE.includes(one.status))
    if (record === undefined) return false
    record.streamChars = typeof chars === 'number' && Number.isFinite(chars) && chars >= 0 ? Math.floor(chars) : 0
    record.lastActivityAt = Date.now()
    rev += 1
    persist()
    return true
  }

  /**
   * Park the agent's questions and wait for the panel; exactly one recommended
   * option each. A later round folds the picks of the round it replaces into
   * `decisions`, so the next research and the draft can show what was already
   * decided; the cap on rounds refuses a fourth questionnaire.
   */
  function setGenerationQuestions(id, questions) {
    const record = requireActiveGeneration(id, 'gen_ask')
    // Checked before anything is touched: a refused ask must leave the record exactly as it was.
    if (record.status !== 'researching') {
      throw new Error('STATE_CONFLICT: generation ' + id + ' is ' + record.status + ' and cannot move to asking')
    }
    const round = askRoundOf(record)
    if (round >= MAX_ASK_ROUNDS) {
      throw new Error('ASK_LIMIT: generation ' + id + ' has used its ' + MAX_ASK_ROUNDS
        + ' decision round(s); nothing more can be asked — call gen_ready, then gen_draft with what is known')
    }
    const clean = sanitizeGeneration({ id: 'probe', goal: 'probe', status: 'asking', questions }).questions
    if (clean.length === 0) throw new Error('gen_ask needs 1-5 questions with 2-4 options each')
    const finished = generationAnswers(record).map((pick) => ({ text: pick.text, label: pick.label }))
    record.decisions = [...(Array.isArray(record.decisions) ? record.decisions : []), ...finished].slice(-MAX_DECISIONS)
    record.questions = clean
    record.askRound = round + 1
    return transitionGeneration(id, 'asking')
  }

  /**
   * The agent's research is complete and nothing more needs asking: the
   * record moves to the drafting step and its clock starts here. Only a
   * researching record can begin drafting; one already drafting stays.
   */
  function startGenerationDrafting(id) {
    const record = requireActiveGeneration(id, 'gen_ready')
    if (record.status === 'drafting') return record
    if (record.status !== 'researching') {
      throw new Error('STATE_CONFLICT: generation ' + id + ' is ' + record.status + '; only a researching generation can begin drafting')
    }
    record.draftingAt = Date.now()
    return transitionGeneration(id, 'drafting')
  }

  /** Store the agent's draft and schedule it; the wizard shows the preview. */
  function setGenerationDraft(id, draft) {
    const record = requireActiveGeneration(id, 'gen_draft')
    record.draft = sanitizeDraft(draft)
    const scheduled = scheduleDraft(record.draft.steps, record.parsed, Date.now())
    record.schedule = scheduled.blocks
    record.summary = { days: scheduled.days, ...(scheduled.bufferDays !== undefined ? { bufferDays: scheduled.bufferDays } : {}), over: scheduled.over }
    record.edits = undefined
    record.updatedAt = Date.now()
    transitionGeneration(id, 'preview')
    return record
  }

  /** Record the user's answers and hand control back to the agent, which researches again with them. */
  function answerGeneration(id, answers) {
    const record = findGeneration(id)
    if (record === undefined) throw new Error('no generation with id ' + JSON.stringify(id))
    if (record.status !== 'asking') throw new Error('STATE_CONFLICT: generation ' + id + ' is ' + record.status + ', not asking')
    const map = answers !== null && typeof answers === 'object' ? answers : {}
    const answered = []
    for (const question of record.questions) {
      const pick = map[question.id]
      const option = question.options.find((one) => one.id === pick)
      if (option !== undefined) {
        question.answer = option.id
        answered.push({ id: question.id, text: question.text, label: option.label })
      } else {
        delete question.answer
        const recommended = question.options.find((one) => one.recommended) || question.options[0]
        question.answer = recommended.id
        answered.push({ id: question.id, text: question.text, label: recommended.label, defaulted: true })
      }
    }
    record.answeredAt = Date.now()
    transitionGeneration(id, 'researching')
    return answered
  }

  /**
   * Write the previewed draft as one plan with dated steps, applying the
   * panel's edits first. One revision, one persist: nothing lands half-way.
   */
  function commitGeneration(id, edits) {
    const record = findGeneration(id)
    if (record === undefined) throw new Error('no generation with id ' + JSON.stringify(id))
    if (record.status !== 'preview' || record.draft === undefined) {
      throw new Error('STATE_CONFLICT: generation ' + id + ' is ' + record.status + '; only a preview can be committed')
    }
    const cleanEdits = sanitizeEdits(edits !== undefined && edits !== null ? edits : {})
    const kept = applyDraftEdits(record.draft, record.schedule !== undefined ? record.schedule : [], cleanEdits)
    if (kept.length === 0) throw new Error('nothing to write: every step was removed')
    // Validate every step before any write so a bad one leaves the lists untouched.
    const fields = kept.map((block) => cleanTodoFields(
      block.step.text, block.due, undefined, block.start,
      block.step.notes, undefined, block.step.priority, undefined, undefined,
    ))
    const now = Date.now()
    const plan = {
      id: newId(),
      title: record.draft.title,
      ...(record.draft.deadline !== undefined ? { deadline: record.draft.deadline } : {}),
      done: false,
      createdAt: now,
    }
    plans.push(plan)
    const added = fields.map((one) => consumePastReminder({
      id: newId(),
      text: one.text,
      start: one.start,
      due: one.due,
      planId: plan.id,
      ...(one.notes !== undefined ? { notes: one.notes } : {}),
      ...(one.priority !== undefined ? { priority: one.priority } : {}),
      ...(one.remind !== undefined ? { remind: one.remind } : {}),
      done: false,
      createdAt: now,
    }, now))
    todos.push(...added)
    syncPlanDone(plan.id)
    record.status = 'committed'
    record.confirmedByUser = true
    record.planId = plan.id
    record.edits = cleanEdits
    record.updatedAt = now
    rev += 1
    persist()
    return { plan, todos: added }
  }

  /** Mark the user's approval (the chat-only path's gen_commit checks it). */
  function approveGeneration(id) {
    const record = findGeneration(id)
    if (record === undefined) throw new Error('no generation with id ' + JSON.stringify(id))
    record.confirmedByUser = true
    record.updatedAt = Date.now()
    rev += 1
    persist()
    return record
  }

  /** Record the agent's failure reason. */
  function failGeneration(id, reason) {
    const record = findGeneration(id)
    if (record === undefined) throw new Error('no generation with id ' + JSON.stringify(id))
    if (GENERATION_ACTIVE.includes(record.status)) {
      record.status = 'failed'
      record.error = typeof reason === 'string' ? reason.slice(0, 300) : 'generation failed'
      record.updatedAt = Date.now()
      rev += 1
      persist()
    }
    return record
  }

  /** Stop a generation; terminal records stay as they are. */
  function cancelGeneration(id) {
    const record = findGeneration(id)
    if (record === undefined) throw new Error('no generation with id ' + JSON.stringify(id))
    if (GENERATION_ACTIVE.includes(record.status)) {
      record.status = 'cancelled'
      record.updatedAt = Date.now()
      rev += 1
      persist()
    }
    return record
  }

  /** Drop generation records that stopped progressing this long ago (manual records: a day). */
  function expireStaleGenerations(maxAgeMs) {
    const now = Date.now()
    let changed = false
    for (const record of generations) {
      if (record.status !== 'researching' && record.status !== 'drafting') continue
      const limit = record.mode === 'manual' ? Math.max(maxAgeMs, MANUAL_GENERATION_STALE_MS) : maxAgeMs
      if (record.updatedAt < now - limit) {
        record.status = 'failed'
        record.error = 'no progress for ' + Math.round(limit / 60000) + ' minutes'
        record.updatedAt = now
        changed = true
      }
    }
    if (changed) {
      rev += 1
      persist()
    }
    return changed
  }

  /**
   * Observe every completed mutation (the SSE route's change feed).
   * @returns the exact function that removes this listener.
   */
  function subscribe(listener) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }

  /** The panel's durable preferences. */
  function listPrefs() {
    return { ...prefs }
  }

  /** Remember that the weekly review of `week` ('YYYY-Www') was shown. */
  function markReviewSeen(week) {
    if (typeof week !== 'string' || !/^\d{4}-W\d{2}$/.test(week)) throw new Error('week must be an ISO week key like 2026-W51')
    prefs = { ...prefs, reviewSeenWeek: week }
    rev += 1
    persist()
    return listPrefs()
  }

  /**
   * The statistics of one period (see shared.js `computeStats`): the
   * numbers the Stats tab, the weekly review, and the plan tool's `stats`
   * action show.
   * @param period - 'week' | 'month' | 'year'.
   * @param [anchor] - any time inside the period; defaults to now.
   * @param [now] - the clock, for tests.
   */
  function stats(period, anchor, now) {
    ensureRollover(now === undefined ? Date.now() : now)
    return computeStats({ plans, todos, completions }, { period, anchor, now })
  }

  return {
    snapshot,
    listTodos,
    listPlans,
    listTrash,
    listGenerations,
    listCompletions,
    listPrefs,
    markReviewSeen,
    stats,
    activeGeneration,
    findGeneration,
    requireActiveGeneration,
    createGeneration,
    transitionGeneration,
    updateGenerationParsed,
    addGenerationFact,
    recordGenerationActivity,
    recordGenerationStream,
    setGenerationQuestions,
    startGenerationDrafting,
    setGenerationDraft,
    answerGeneration,
    commitGeneration,
    approveGeneration,
    failGeneration,
    cancelGeneration,
    expireStaleGenerations,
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
    markReminded,
    snoozeReminder,
    shiftMinutes,
    setReminderMany,
    subscribe,
    get rev() { return rev },
    __test: { completionOf },
  }
}

/** Fresh unique id for a new plan or todo. */
function newId() {
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : 'plan-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
}
