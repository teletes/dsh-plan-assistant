/**
 * The `plan` agent tool's definition over the shared store — pure and
 * dependency-free so the bundled tests exercise every action directly.
 *
 * `planToolDefinition(store, deps)` returns the plain definition object
 * (name, description, parameters, output, execute); `index.js` wraps it with
 * the real `defineTool` from `@deepseek-ai/dsh-tools`, whose value-schema DSL
 * compiles and validates the parameters. Schema authoring rules that follow
 * from that DSL: requiredness is a per-property `required: true`, and every
 * nested `type: 'object'` must declare `additionalProperties` explicitly.
 *
 * `deps.schedule` is the Host ScheduleService when the composition provides
 * one; the `remind` action no longer needs it — it writes the todo's own
 * `remind` rule, which the Host's reminder dispatcher delivers as a system
 * notification and the panel shows (see ./reminders.js).
 */
import { MAX_TEXT, MAX_ASK_ROUNDS, MAX_REMIND_OFFSET_MIN } from './store.js'

/** Default and largest page the list/today actions render. */
const DEFAULT_PAGE = 50
const MAX_PAGE = 200

/** Render one due time deterministically in the host's local timezone. */
function formatDue(ms) {
  const date = new Date(ms)
  const pad = (value) => String(value).padStart(2, '0')
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
    + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
}

/** Host-local midnight of the given time. */
function startOfDay(ms) {
  const date = new Date(ms)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

/** The four Eisenhower quadrants, named for the tool's rendered lines. */
const QUADRANT_LABELS = {
  q1: 'important & urgent',
  q2: 'important, not urgent',
  q3: 'urgent, not important',
  q4: 'neither important nor urgent',
}

/** Render one todo line for the tool result; overdue items carry `[!]`. */
function renderItem(item, now, planTitle) {
  const text = item.text.length > 120 ? item.text.slice(0, 120) + '…' : item.text
  const mark = item.done ? '[x] ' : item.due !== undefined && item.due < now ? '[!] ' : '[ ] '
  const pin = item.pinned === true ? ' — pinned' : ''
  const priority = item.priority !== undefined
    ? ' — priority ' + item.priority + ' (' + (QUADRANT_LABELS[item.priority] || 'quadrant') + ')'
    : ''
  const tags = item.tags !== undefined ? ' — ' + item.tags.map((tag) => '#' + tag).join(' ') : ''
  const plan = planTitle !== undefined
    ? ' — #' + (planTitle.length > 24 ? planTitle.slice(0, 24) + '…' : planTitle)
    : ''
  const start = item.start !== undefined ? ' — starts ' + formatDue(item.start) : ''
  const due = item.due !== undefined ? ' — due ' + formatDue(item.due) : ''
  const repeat = item.repeat !== undefined ? ' — ↻ ' + repeatLabel(item.repeat) : ''
  const remind = item.remind !== undefined ? ' — reminder ' + remindLabel(item.remind) : ''
  const note = item.notes !== undefined
    ? ' — note: ' + (item.notes.length > 60 ? item.notes.slice(0, 60) + '…' : item.notes)
    : ''
  return mark + text + pin + priority + tags + plan + start + due + repeat + remind + note + ' (id: ' + item.id + ')'
}

/** Render one stored reminder rule for list lines: "at start", "30 min before due", "1 h before start and due". */
function remindLabel(remind) {
  const when = (offsetMin) => {
    if (offsetMin === 0) return 'at'
    if (offsetMin % 1440 === 0) return (offsetMin / 1440) + ' day' + (offsetMin === 1440 ? '' : 's') + ' before'
    if (offsetMin % 60 === 0) return (offsetMin / 60) + ' h before'
    return offsetMin + ' min before'
  }
  const anchor = remind.at === 'both' ? 'start and due' : remind.at === 'start' ? 'start' : 'due'
  return when(remind.offsetMin) + ' ' + anchor
}

/**
 * Parse the tool's remind argument: `{ offsetMin, at? }` (minutes before the
 * anchor — the todo's start time when it has one, else its due time — with
 * `at` choosing start, due, or both; 0 = at the anchor) sets a rule;
 * undefined leaves one alone; anything else is refused rather than
 * silently dropped.
 */
function parseRemindArg(value) {
  if (value === undefined || value === null) return undefined
  const offsetOk = typeof value === 'object' && Number.isSafeInteger(value.offsetMin) && value.offsetMin >= 0 && value.offsetMin <= MAX_REMIND_OFFSET_MIN
  const atOk = value.at === undefined || value.at === 'start' || value.at === 'due' || value.at === 'both'
  if (!offsetOk || !atOk) {
    throw new Error('remind must be { offsetMin: 0..' + MAX_REMIND_OFFSET_MIN + ', at?: start | due | both }')
  }
  return { offsetMin: value.offsetMin, ...(value.at !== undefined ? { at: value.at } : {}) }
}

/** Render one plan line with its step progress and deadline. */
function renderPlanLine(plan, steps, now) {
  const title = plan.title.length > 120 ? plan.title.slice(0, 120) + '…' : plan.title
  const mark = plan.done ? '[x] ' : plan.deadline !== undefined && plan.deadline < now ? '[!] ' : '[ ] '
  const progress = steps.length > 0
    ? steps.filter((step) => step.done).length + '/' + steps.length + ' done'
    : 'no steps yet'
  const deadline = plan.deadline !== undefined ? ' — deadline ' + formatDue(plan.deadline) : ''
  return mark + title + ' — ' + progress + deadline + ' (id: ' + plan.id + ')'
}

/** Summary line for the current todo list, including the overdue count. */
function summarize(todos, now) {
  const remaining = todos.reduce((count, todo) => count + (todo.done ? 0 : 1), 0)
  const overdue = todos.reduce((count, todo) => (
    count + (!todo.done && todo.due !== undefined && todo.due < now ? 1 : 0)
  ), 0)
  if (todos.length === 0) return 'The todo list is empty.'
  return todos.length + ' todo' + (todos.length === 1 ? '' : 's') + ', ' + remaining + ' remaining'
    + (overdue > 0 ? ', ' + overdue + ' overdue' : '') + '.'
}

/**
 * The display order the panel shows: pinned todos first among the undone,
 * then undone by due time (undated last) with priority breaking ties, then
 * completed ones.
 */
function sortedForDisplay(todos) {
  return todos.slice().sort((left, right) => {
    if (left.done !== right.done) return left.done ? 1 : -1
    if (left.done !== true) {
      const leftPin = left.pinned === true ? 0 : 1
      const rightPin = right.pinned === true ? 0 : 1
      if (leftPin !== rightPin) return leftPin - rightPin
    }
    const leftDue = left.due !== undefined ? left.due : Number.POSITIVE_INFINITY
    const rightDue = right.due !== undefined ? right.due : Number.POSITIVE_INFINITY
    if (leftDue !== rightDue) return leftDue - rightDue
    const rank = { high: 0, medium: 1, low: 2 }
    const leftRank = left.priority !== undefined ? rank[left.priority] ?? 3 : 3
    const rightRank = right.priority !== undefined ? rank[right.priority] ?? 3 : 3
    if (leftRank !== rightRank) return leftRank - rightRank
    return left.createdAt - right.createdAt
  })
}

/** An ISO 8601 date-time must carry an explicit UTC offset to be unambiguous. */
const OFFSET_PATTERN = /(?:Z|[+-]\d{2}:\d{2})$/i

/**
 * Parse the tool's time arguments: an ISO 8601 date-time string with an
 * explicit UTC offset (Z or ±hh:mm), or empty to clear. A local time without
 * an offset is rejected rather than silently read as host-local.
 */
function parseDueArg(value) {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string' || !OFFSET_PATTERN.test(value)) {
    throw new Error('the date-time must be an ISO 8601 value with an explicit UTC offset (Z or ±hh:mm), such as 2026-12-13T15:00:00+08:00')
  }
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) {
    throw new Error('the date-time must be an ISO 8601 value with an explicit UTC offset (Z or ±hh:mm), such as 2026-12-13T15:00:00+08:00')
  }
  return ms
}

/** Weekday abbreviations for rendered repeat rules, ISO order (1 = Monday). */
const WEEKDAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

/** Render one stored repeat rule deterministically for list lines. */
function repeatLabel(repeat) {
  let label
  if (repeat.freq === 'daily') label = 'daily'
  else if (repeat.freq === 'weekly') label = 'weekly ' + repeat.weekdays.map((day) => WEEKDAY_NAMES[day - 1]).join(',')
  else if (repeat.freq === 'interval') label = 'every ' + repeat.days + ' day' + (repeat.days === 1 ? '' : 's')
  else if (repeat.freq === 'monthly') label = 'monthly on the ' + repeat.day
  else label = 'recurring'
  if (repeat.until !== undefined) label += ' until ' + repeat.until
  return label
}

/**
 * Parse the tool's repeat argument: one rule string — "daily", "weekly:1,3,5"
 * (ISO weekdays, 1 = Monday), "interval:3" (every 3 days), "monthly:15" (the
 * 15th of each month) — with an optional " until YYYY-MM-DD" suffix that ends
 * the series after that date. Empty string returns null (edit: clear the rule).
 */
function parseRepeatArg(value) {
  if (value === undefined || value === null) return undefined
  if (value === '') return null
  if (typeof value !== 'string') {
    throw new Error('repeat must be a rule string: "daily", "weekly:1,3,5", "interval:3", or "monthly:15", with an optional " until YYYY-MM-DD"')
  }
  const text = value.trim().toLowerCase()
  const untilMatch = text.match(/\s*until:?\s*(\d{4}-\d{2}-\d{2})\s*$/)
  const until = untilMatch !== null ? untilMatch[1] : undefined
  const rule = untilMatch !== null ? text.slice(0, untilMatch.index).trim() : text
  let parsed
  if (rule === 'daily') parsed = { freq: 'daily' }
  else if (/^weekly:([1-7](?:,[1-7])*)$/.test(rule)) {
    const weekdays = [...new Set(rule.slice(7).split(',').map(Number))].sort((left, right) => left - right)
    parsed = { freq: 'weekly', weekdays }
  } else if (/^interval:(\d{1,3})$/.test(rule)) {
    const days = Number(rule.slice(9))
    if (days < 1 || days > 365) throw new Error('interval days must be between 1 and 365')
    parsed = { freq: 'interval', days }
  } else if (/^monthly:(\d{1,2})$/.test(rule)) {
    const day = Number(rule.slice(8))
    if (day < 1 || day > 31) throw new Error('monthly day must be between 1 and 31')
    parsed = { freq: 'monthly', day }
  } else {
    throw new Error('repeat must be a rule string: "daily", "weekly:1,3,5", "interval:3", or "monthly:15", with an optional " until YYYY-MM-DD"')
  }
  if (until !== undefined && !Number.isFinite(Date.parse(until + 'T00:00:00'))) {
    throw new Error('until must be a real calendar date, YYYY-MM-DD')
  }
  if (until !== undefined) parsed.until = until
  return parsed
}

/** Group one store's todos by their owning plan id. */
function stepsByPlan(todos) {
  const byPlan = new Map()
  for (const todo of todos) {
    if (todo.planId === undefined) continue
    const steps = byPlan.get(todo.planId)
    if (steps !== undefined) steps.push(todo)
    else byPlan.set(todo.planId, [todo])
  }
  return byPlan
}

/** Resolve the list/today page bounds from the tool arguments. */
function pageBounds(args) {
  const offset = Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0
  let limit = Number.isSafeInteger(args.limit) && args.limit >= 1 ? args.limit : DEFAULT_PAGE
  if (limit > MAX_PAGE) limit = MAX_PAGE
  return { offset, limit }
}

/** The id or ids argument as one array; throws when neither is present. */
function idList(args, who) {
  if (Array.isArray(args.ids) && args.ids.length > 0) return args.ids
  if (args.id !== undefined && args.id !== null && args.id !== '') return [args.id]
  throw new Error(who + ' needs an id or a non-empty ids array')
}

/** The `today` footer: this week's completions, the streak, and the completion rate. */
function statsLine(stats) {
  const rate = stats.kpis.completionRate
  return 'This week: ' + stats.kpis.completed + ' completed · streak ' + stats.streak + ' day' + (stats.streak === 1 ? '' : 's')
    + ' · completion rate ' + rate.done + '/' + rate.scheduled + (rate.pct !== undefined ? ' (' + rate.pct + '%)' : '') + '.'
}

/** The `stats` action's text: the numbers first, then the insights and the plan health. */
function statsMessage(stats) {
  const rate = stats.completionRate
  const onTime = stats.onTimeRate
  const lines = [
    'Period: ' + stats.period + ' (' + new Date(stats.from).toISOString().slice(0, 10) + ' to ' + new Date(stats.to).toISOString().slice(0, 10) + '), '
      + stats.recordedDays + ' day' + (stats.recordedDays === 1 ? '' : 's') + ' recorded.',
    'Completed ' + stats.completed + ' todo' + (stats.completed === 1 ? '' : 's')
      + (stats.plannedMinutes > 0 ? ', ' + Math.round(stats.plannedMinutes / 60 * 10) / 10 + ' h of planned time' : '')
      + '; completion rate ' + rate.done + '/' + rate.scheduled + (rate.pct !== undefined ? ' (' + rate.pct + '%)' : '')
      + '; on time ' + onTime.onTime + '/' + onTime.of + (onTime.pct !== undefined ? ' (' + onTime.pct + '%)' : '')
      + '; active ' + stats.activeDays + ' of ' + stats.scheduledDays + ' scheduled days; streak ' + stats.streak + ' (best ' + stats.longestStreak + ').',
  ]
  const quadrants = stats.quadrants
  lines.push('Quadrants of completions: q1 ' + quadrants.q1 + ', q2 ' + quadrants.q2 + ', q3 ' + quadrants.q3 + ', q4 ' + quadrants.q4 + ', none ' + quadrants.none + '.')
  if (stats.groups.length > 0) lines.push('Groups: ' + stats.groups.map((group) => group.key + ' ' + group.count).join(', ') + '.')
  if (stats.previous) lines.push('Previous period: ' + stats.previous.completed + ' completed, completion rate ' + (stats.previous.completionPct ?? 'n/a') + '%, on time ' + (stats.previous.onTimePct ?? 'n/a') + '%.')
  if (stats.plans.length > 0) {
    lines.push('Plans: ' + stats.plans.map((plan) => '"' + plan.title + '" ' + plan.done + '/' + plan.total + ' (' + plan.status + (plan.eta !== undefined ? ', eta ' + new Date(plan.eta).toISOString().slice(0, 10) : '') + ')').join('; ') + '.')
  }
  if (stats.insights.length > 0) lines.push('Insights: ' + stats.insights.map((insight) => insight.id + ' ' + JSON.stringify(insight)).join('; ') + '.')
  if (stats.carryOver.open > 0) lines.push('Carry-over: ' + stats.carryOver.open + ' open todo' + (stats.carryOver.open === 1 ? '' : 's') + ' due in the period, ' + stats.carryOver.overdue + ' overdue.')
  return lines.join('\n')
}

/** Quote up to a few removed texts for a deletion message. */
function quoteList(records, max) {
  const shown = records.slice(0, max).map((record) => '"' + (record.text.length > 40 ? record.text.slice(0, 40) + '…' : record.text) + '"')
  return shown.join(', ') + (records.length > max ? ', …' : '')
}

/**
 * The plain `plan` tool definition over the shared store.
 * @param store - the shared plan store.
 * @param deps - shared optional services; `deps.schedule` is the Host
 *   ScheduleService when the composition provides one.
 */
export function planToolDefinition(store, deps = { schedule: undefined }) {
  return {
    name: 'plan',
    description: 'Manage the user\'s plan assistant — the same data the user sees in the left-sidebar Plan (计划) panel. '
      + 'Plans are multi-day goals with an optional deadline; todos are short text lines with optional start/due times, notes, done state, and an optional owning plan (planId). '
      + 'Break a goal into steps: add_plan once, then add its steps with due and that planId — several steps per day are fine, and items[] adds many in one call. '
      + 'list/today return one page (default 50, max 200 lines) — page through with offset/limit and filter with status/planId/from/to; ids beyond the current page stay invisible until you page to them. '
      + 'edit changes a todo in place (text/due/start/notes/planId; planId "" detaches) — never delete and re-create just to change text. '
      + 'remove moves todos to a recoverable trash (trash/restore/empty_trash); remove_plan detaches its steps instead of deleting them unless cascade is true. '
      + 'A plan with steps derives its done state from them: complete_plan marks every step done, and finishing the last step completes the plan. '
      + 'Recurring todos: add/edit accept repeat (a rule string) — once a round\'s due time passes, the next round appears automatically as a full copy with shifted times (fixed schedule; missed rounds stay overdue and completing never shifts the schedule). '
      + 'skip discards one round to the trash while keeping the series alive; a rule change takes effect from the newest round onward. '
      + 'remind sets a time reminder on a todo (minutes before its start time when it has one, else before its due time; 0 = at it; at: start | due | both) or on every open step of a plan — the Host delivers it as a desktop notification card and shows it in the panel; clear: true removes it. '
      + 'To import from a file (markdown, JSON, …), read it and pass its lines as add items. '
      + 'Plan generator (only inside a generation the panel started, identified by generationId): gen_start begins, gen_fact reports one research fact, gen_ask asks 1-5 questions and ends the turn, gen_ready declares the research complete and moves the panel to drafting. '
      + 'Research and decision loop — after each answered round the agent researches again with the answers, then either asks again (at most ' + MAX_ASK_ROUNDS + ' decision rounds) or calls gen_ready — so a plan is drafted only once nothing more would change it. '
      + 'gen_draft submits the whole draft for the panel preview, gen_commit writes an already user-confirmed draft, gen_fail reports a failure. '
      + 'For your own step-by-step work plan, use todo_write instead.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['list', 'today', 'add', 'add_plan', 'list_plans', 'edit', 'edit_plan', 'complete', 'reopen', 'remove',
          'postpone', 'skip', 'reschedule', 'plan_deadline', 'complete_plan', 'reopen_plan', 'remove_plan', 'clear_completed',
          'trash', 'restore', 'empty_trash', 'remind', 'stats',
          'gen_start', 'gen_fact', 'gen_ask', 'gen_ready', 'gen_draft', 'gen_commit', 'gen_fail'],
        description: 'list: one page of todos (offset/limit; filters status active|done|overdue, planId, priority, tag, from/to due-time range). '
          + 'today: the day\'s slice — pinned first, then overdue, then due today (same paging). '
          + 'add: append one todo (text, due?, start?, notes?, planId?, priority?, tags?, repeat?) or many with items[]. '
          + 'add_plan: create a plan (text = title, deadline?). list_plans: plans with progress and deadlines. '
          + 'edit: change one todo in place — text?, due? ("" clears), start? ("" clears), notes? ("" clears), planId? ("" detaches), priority? ("" clears), tags? ([] clears), pinned?, order?, repeat? ("" clears the rule). '
          + 'edit_plan: rename a plan (text) or change its deadline ("" clears). '
          + 'complete/reopen: set done state for id or ids[]. remove: move id/ids to the trash. '
          + 'postpone: shift id/ids by days (default 1; negative pulls earlier), keeping clock times. '
          + 'skip: discard this round of a recurring todo (id) — it moves to the trash undone and the series continues '
          + '(the next round is spawned first when this was the newest round). '
          + 'reschedule: set (ISO date-time) or clear ("") one todo\'s due time; clearing the due of a recurring round also clears its rule. '
          + 'plan_deadline: set or clear a plan\'s deadline. '
          + 'complete_plan/reopen_plan: mark a plan and all its steps done, or reopen them. '
          + 'remove_plan: delete a plan to the trash; its steps become standalone todos, or go to the trash too when cascade is true. '
          + 'clear_completed: move every completed todo to the trash. '
          + 'trash: list recoverable deletions. restore: bring id/ids back from the trash. empty_trash: purge permanently. '
          + 'remind: set a reminder minutes (default 30; 0 = at the time) before the anchor — a todo\'s start time when it has one (a time block), else its due time; at: start | due | both chooses — or before every open step of a plan; clear: true removes it. '
          + 'stats: the completion statistics of one period (period: week | month | year, default week; groupBy: tag | plan | priority) — '
          + 'completed count, planned minutes of completed time blocks, completion rate (done ÷ scheduled by first due time), on-time rate, '
          + 'active days, streak, the daily trend, quadrant and group breakdowns, plan health, and up to three insights. '
          + 'Use it to answer "how much did I finish" or "is my planning accurate" instead of counting list results yourself. '
          + 'gen_start: begin the generation (generationId) and return its parsed fields; gen_fact: report one fact (fact, kind ok|warn|info); '
          + 'gen_ask: ask 1-5 questions (questions[]) and end the turn — the next research round starts once they are answered (at most ' + MAX_ASK_ROUNDS + ' rounds); '
          + 'gen_ready: the research is complete and nothing more needs asking — the panel moves to its drafting step; call it right before gen_draft; '
          + 'gen_draft: submit the draft (draft) for the panel preview; '
          + 'gen_commit: write a draft the user already confirmed in the panel; gen_fail: report why the generation failed (reason).',
      },
      text: {
        type: 'string',
        description: 'The todo\'s short title for add and edit — aim for at most 20 characters; the panel shows it '
          + 'as the row\'s one-line headline, and longer detail belongs in notes. Plan title for add_plan and '
          + 'edit_plan. Hard cap ' + MAX_TEXT + ' characters.',
      },
      id: {
        type: 'string',
        description: 'One todo id (from list/today) or plan id (from list_plans) for the id-based actions; '
          + 'ids[] is the bulk alternative for complete, reopen, remove, postpone, and restore.',
      },
      ids: {
        type: 'array',
        items: { type: 'string' },
        description: 'Bulk alternative to id for complete, reopen, remove, postpone, and restore.',
      },
      items: {
        type: 'array',
        description: 'Bulk add: one object per todo — { text, due?, start?, planId?, notes?, priority?, repeat? }. All items land in one '
          + 'atomic write; a bad item anywhere adds nothing.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            text: { type: 'string', required: true },
            due: { type: 'string' },
            start: { type: 'string' },
            planId: { type: 'string' },
            notes: { type: 'string' },
            priority: { type: 'string', enum: ['q1', 'q2', 'q3', 'q4'] },
            tags: { type: 'array', items: { type: 'string' } },
            repeat: { type: 'string' },
            remind: {
              type: 'object',
              additionalProperties: false,
              properties: { offsetMin: { type: 'number' }, at: { type: 'string', enum: ['start', 'due', 'both'] } },
            },
          },
        },
      },
      remind: {
        type: 'object',
        additionalProperties: false,
        description: 'Optional for add, items[], and edit: a time reminder `{ offsetMin, at? }` — minutes before the todo\'s '
          + 'start time when it has one (a time block reminds when it is time to begin, like a calendar event), else before its due '
          + 'time; 0 reminds at the time itself. `at` picks the anchor: start, due, or both (default: start when there is a start '
          + 'time, else due). The Host delivers it as a desktop notification card (also while the GUI is closed) and the panel '
          + 'shows it. The remind action with clear: true removes it.',
        properties: {
          offsetMin: { type: 'number', required: true },
          at: { type: 'string', enum: ['start', 'due', 'both'] },
        },
      },
      at: {
        type: 'string',
        enum: ['start', 'due', 'both'],
        description: 'remind: which time the reminder counts back from — the todo\'s start time, its due time, or both. '
          + 'Default: start when the todo has a start time (a time block), else due.',
      },
      due: {
        type: 'string',
        description: 'The todo\'s due time as an ISO 8601 date-time with an explicit UTC offset (Z or ±hh:mm), such as '
          + '2026-12-13T15:00:00+08:00. add: omit for an undated todo. reschedule/edit: "" clears the time; omit leaves it unchanged (edit).',
      },
      start: {
        type: 'string',
        description: 'Optional for add and edit: the todo\'s start time (same ISO 8601 form as due) for time-blocked '
          + 'schedules. Use start for a point in time — an appointment, "remind me at 19:30" — and due for a deadline; '
          + 'a start without a due gets a due one hour later (the plugin\'s defaultBlockMinutes), so the todo is a '
          + 'block whose reminder fires when it starts. edit: "" clears it.',
      },
      deadline: {
        type: 'string',
        description: 'Optional for add_plan, plan_deadline, and edit_plan: the plan\'s deadline as an ISO 8601 date-time '
          + 'with an explicit UTC offset. "" clears it for plan_deadline/edit_plan.',
      },
      planId: {
        type: 'string',
        description: 'Optional for add: the owning plan\'s id from list_plans — also the plan of every item of a batch (items[]) that names none of its own. For edit: move the todo to that plan, '
          + 'or "" to detach it.',
      },
      notes: {
        type: 'string',
        description: 'Optional for add and edit: the longer content behind the short title (max 2000 characters) — '
          + 'the panel previews one line and reveals the full text on hover; edit: "" clears it.',
      },
      priority: {
        type: 'string',
        enum: ['q1', 'q2', 'q3', 'q4'],
        description: 'Optional for add and edit: the todo\'s Eisenhower quadrant — q1 (important & urgent, do '
          + 'first), q2 (important, not urgent — schedule it), q3 (urgent, not important), q4 (neither). add: set '
          + 'the new todo\'s quadrant; items[] entries accept the same value. edit: "" clears it; omit leaves it '
          + 'unchanged. list: filter — keep only todos in this quadrant. Sorting triages q1 > q2 > q3 > q4.',
      },
      tags: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional for add and edit: context labels such as 工作 or 通勤 (a leading # is stripped; at '
          + 'most 8 per todo, 24 characters each). add: set the new todo\'s tags; edit: [] clears them; omit leaves '
          + 'them unchanged. Recurring rounds inherit their tags.',
      },
      tag: {
        type: 'string',
        description: 'list: filter — keep only todos carrying this tag (leading # optional).',
      },
      pinned: {
        type: 'boolean',
        description: 'Optional for edit: pin the todo (true) or unpin it (false). Pinned todos float to the top of '
          + 'their group in the panel and in list/today output.',
      },
      order: {
        type: 'number',
        description: 'Optional for edit: a manual sort key within the pinned group (smaller first; omit/null clears).',
      },
      cascade: {
        type: 'boolean',
        description: 'Optional for remove_plan: true moves the plan\'s steps to the trash as well (default false leaves them as '
          + 'standalone todos). Cascaded steps keep their planId, so restoring the plan first and the steps after re-attaches them.',
      },
      repeat: {
        type: 'string',
        description: 'Optional recurring rule for add/edit, as one string: "daily"; "weekly:1,3,5" (ISO weekdays, '
          + '1=Monday…7=Sunday); "interval:3" (every 3 days, 1-365); "monthly:15" (the 15th of each month, 1-31; short '
          + 'months clamp to their last day). Optional suffix " until YYYY-MM-DD" stops the series after that date. '
          + 'The rule anchors on due (a recurring todo needs one): once a round\'s due time passes, the next round '
          + 'appears automatically — a full copy with its times shifted to the next scheduled date; missed rounds stay '
          + 'overdue and completing never shifts the schedule. edit: "" clears the rule; a rule change takes effect '
          + 'from the newest round onward (only that round has not spawned its successor yet).',
      },
      offset: {
        type: 'number',
        description: 'list/today: skip this many matching todos before the page (default 0).',
      },
      limit: {
        type: 'number',
        description: 'list/today: page size, 1-200 (default 50).',
      },
      status: {
        type: 'string',
        enum: ['all', 'active', 'done', 'overdue'],
        description: 'list: keep active, done, or overdue todos (default all).',
      },
      from: {
        type: 'string',
        description: 'list: keep todos due at or after this ISO 8601 date-time (explicit UTC offset). Undated todos '
          + 'leave the result while a range filter is active.',
      },
      to: {
        type: 'string',
        description: 'list: keep todos due before this ISO 8601 date-time (explicit UTC offset).',
      },
      days: {
        type: 'number',
        description: 'postpone: whole local days to shift by (default 1; -365..365, a negative count pulls '
          + 'earlier — the calendar-drag semantics); clock times are kept.',
      },
      minutes: {
        type: 'number',
        description: 'remind: minutes before the anchor (the todo\'s start time when it has one, else its due time; or every '
          + 'open step of a plan) the reminder fires (default 30; 0 = at the time; up to ' + MAX_REMIND_OFFSET_MIN + ').',
      },
      clear: {
        type: 'boolean',
        description: 'Optional for remind: remove the reminder from the todo (or every open step of the plan) instead of setting one.',
      },
      period: {
        type: 'string',
        enum: ['week', 'month', 'year'],
        description: 'stats: the period to summarize (default week; weeks start on Monday).',
      },
      groupBy: {
        type: 'string',
        enum: ['tag', 'plan', 'priority'],
        description: 'stats: how to group the period\'s completions (default tag).',
      },
      generationId: {
        type: 'string',
        description: 'The generation record id the panel started; required by every gen_* action.',
      },
      fact: {
        type: 'string',
        description: 'gen_fact: one research fact that changes the breakdown or the schedule (≤ 120 characters).',
      },
      kind: {
        type: 'string',
        enum: ['ok', 'warn', 'info'],
        description: 'gen_fact: ok = a confirmed positive fact, warn = a risk or blocker, info = anything else (default).',
      },
      questions: {
        type: 'array',
        description: 'gen_ask: 1-5 questions whose answers change the plan; exactly one option per question carries recommended: true.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            // Optional caller-chosen id; the store keeps it and the panel's
            // answers map by it. Omitted, the store numbers the questions.
            id: { type: 'string' },
            text: { type: 'string', required: true },
            why: { type: 'string' },
            options: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  id: { type: 'string' },
                  label: { type: 'string', required: true },
                  detail: { type: 'string' },
                  recommended: { type: 'boolean' },
                },
              },
            },
          },
        },
      },
      draft: {
        type: 'object',
        additionalProperties: false,
        description: 'gen_draft: the whole plan — a title, ordered steps with estimates and acceptance notes, risks with fallbacks, and a done definition.',
        properties: {
          title: { type: 'string' },
          deadline: { type: 'number' },
          steps: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string' },
                text: { type: 'string', required: true },
                phase: { type: 'string' },
                estimateMin: { type: 'number' },
                priority: { type: 'string', enum: ['q1', 'q2', 'q3', 'q4'] },
                notes: { type: 'string' },
                dependsOn: { type: 'array', items: { type: 'string' } },
              },
            },
          },
          risks: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                text: { type: 'string', required: true },
                fallback: { type: 'string' },
              },
            },
          },
          dod: { type: 'array', items: { type: 'string' } },
        },
      },
      reason: {
        type: 'string',
        description: 'gen_fail: why the generation could not continue (one sentence).',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string' },
                text: { type: 'string' },
                start: { type: 'number' },
                due: { type: 'number' },
                done: { type: 'boolean' },
                planId: { type: 'string' },
                notes: { type: 'string' },
                priority: { type: 'string' },
                tags: { type: 'array', items: { type: 'string' } },
                pinned: { type: 'boolean' },
                order: { type: 'number' },
                doneAt: { type: 'number' },
                repeat: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    freq: { type: 'string' },
                    weekdays: { type: 'array', items: { type: 'number' } },
                    days: { type: 'number' },
                    day: { type: 'number' },
                    until: { type: 'string' },
                  },
                },
                spawned: { type: 'boolean' },
                remind: {
                  type: 'object',
                  additionalProperties: false,
                  properties: { offsetMin: { type: 'number' }, at: { type: 'string' } },
                },
                reminded: {
                  type: 'object',
                  additionalProperties: false,
                  properties: { start: { type: 'number' }, due: { type: 'number' } },
                },
                snoozeUntil: { type: 'number' },
                snoozeKind: { type: 'string' },
                createdAt: { type: 'number' },
                // Schema v12: the first due time a todo ever had and how often
                // it was postponed — the facts the on-time rate needs.
                firstDue: { type: 'number' },
                postponeCount: { type: 'number' },
              },
            },
          },
          plans: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string' },
                title: { type: 'string' },
                deadline: { type: 'number' },
                done: { type: 'boolean' },
                createdAt: { type: 'number' },
              },
            },
          },
          removed: { type: 'number' },
          generation: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string' },
              status: { type: 'string' },
              steps: { type: 'number' },
              questions: { type: 'number' },
              facts: { type: 'number' },
              round: { type: 'number' },
              days: { type: 'number' },
              planId: { type: 'string' },
            },
          },
          message: { type: 'string' },
          stats: {
            type: 'object',
            additionalProperties: false,
            properties: {
              period: { type: 'string' },
              from: { type: 'number' },
              to: { type: 'number' },
              recordedDays: { type: 'number' },
              completed: { type: 'number' },
              plannedMinutes: { type: 'number' },
              completionRate: { type: 'object', additionalProperties: false, properties: { done: { type: 'number' }, scheduled: { type: 'number' }, pct: { type: 'number' } } },
              onTimeRate: { type: 'object', additionalProperties: false, properties: { onTime: { type: 'number' }, of: { type: 'number' }, pct: { type: 'number' } } },
              lateCompleted: { type: 'number' },
              carriedOver: { type: 'number' },
              activeDays: { type: 'number' },
              scheduledDays: { type: 'number' },
              streak: { type: 'number' },
              longestStreak: { type: 'number' },
              trend: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { key: { type: 'string' }, count: { type: 'number' } } } },
              quadrants: { type: 'object', additionalProperties: false, properties: { q1: { type: 'number' }, q2: { type: 'number' }, q3: { type: 'number' }, q4: { type: 'number' }, none: { type: 'number' } } },
              groups: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { key: { type: 'string' }, count: { type: 'number' } } } },
              plans: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: { planId: { type: 'string' }, title: { type: 'string' }, total: { type: 'number' }, done: { type: 'number' }, progress: { type: 'number' }, status: { type: 'string' }, eta: { type: 'number' } },
                },
              },
              insights: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    id: { type: 'string' }, title: { type: 'string' }, deadline: { type: 'number' }, eta: { type: 'number' },
                    late: { type: 'number' }, carried: { type: 'number' }, q1: { type: 'number' }, q2: { type: 'number' }, q2Open: { type: 'number' },
                    streak: { type: 'number' }, before: { type: 'number' }, after: { type: 'number' }, key: { type: 'string' }, count: { type: 'number' },
                    share: { type: 'number' }, from: { type: 'number' }, to: { type: 'number' },
                  },
                },
              },
              carryOver: { type: 'object', additionalProperties: false, properties: { open: { type: 'number' }, overdue: { type: 'number' } } },
              previous: {
                type: 'object',
                additionalProperties: false,
                properties: { completed: { type: 'number' }, completionPct: { type: 'number' }, onTimePct: { type: 'number' }, activeDays: { type: 'number' } },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.message }],
    },
    async execute(args, exec) {
      const now = Date.now()
      const planTitleOf = (todo, byId) => {
        if (todo.planId === undefined) return undefined
        const plan = byId.get(todo.planId)
        return plan !== undefined ? plan.title : undefined
      }
      const view = () => sortedForDisplay(store.listTodos())
      switch (args.action) {
        case 'list': {
          const byId = new Map(store.listPlans().map((plan) => [plan.id, plan]))
          let todos = view()
          if (args.status === 'active') todos = todos.filter((todo) => !todo.done)
          else if (args.status === 'done') todos = todos.filter((todo) => todo.done)
          else if (args.status === 'overdue') todos = todos.filter((todo) => !todo.done && todo.due !== undefined && todo.due < now)
          if (args.planId !== undefined && args.planId !== '') todos = todos.filter((todo) => todo.planId === args.planId)
          if (args.priority !== undefined && args.priority !== '') todos = todos.filter((todo) => todo.priority === args.priority)
          if (args.tag !== undefined && args.tag !== '') {
            const wanted = args.tag.replace(/^#/, '').trim()
            if (wanted !== '') todos = todos.filter((todo) => (todo.tags || []).includes(wanted))
          }
          const from = args.from !== undefined ? parseDueArg(args.from) : undefined
          const to = args.to !== undefined ? parseDueArg(args.to) : undefined
          if (from !== undefined || to !== undefined) {
            todos = todos.filter((todo) => {
              if (todo.due === undefined) return false
              if (from !== undefined && todo.due < from) return false
              if (to !== undefined && todo.due >= to) return false
              return true
            })
          }
          const total = todos.length
          const { offset, limit } = pageBounds(args)
          const page = todos.slice(offset, offset + limit)
          if (total === 0) return { action: 'list', items: [], message: 'No todos match.' }
          if (page.length === 0) {
            return { action: 'list', items: [], message: 'Offset ' + offset + ' is past the end; ' + total + ' todos match.' }
          }
          const lines = page.map((todo) => renderItem(todo, now, planTitleOf(todo, byId))).join('\n')
          const more = offset + page.length < total
            ? '\n…' + (total - offset - page.length) + ' more — call again with offset=' + (offset + page.length) + '.'
            : ''
          return {
            action: 'list',
            items: page,
            message: 'Todos ' + (offset + 1) + '-' + (offset + page.length) + ' of ' + total + '.\n'
              + summarize(todos, now) + '\n' + lines + more,
          }
        }
        case 'today': {
          const byId = new Map(store.listPlans().map((plan) => [plan.id, plan]))
          const dayStart = startOfDay(now)
          const nextDay = new Date(dayStart)
          nextDay.setDate(nextDay.getDate() + 1)
          const dayEnd = nextDay.getTime()
          const all = store.listTodos()
          const overdue = all
            .filter((todo) => !todo.done && todo.due !== undefined && todo.due < dayStart)
            .sort((left, right) => left.due - right.due)
          const dueToday = all
            .filter((todo) => !todo.done && todo.due !== undefined && todo.due >= dayStart && todo.due < dayEnd)
            .sort((left, right) => left.due - right.due)
          const doneToday = all
            .filter((todo) => todo.done && todo.due !== undefined && todo.due >= dayStart && todo.due < dayEnd)
            .sort((left, right) => left.due - right.due)
          const slice = [...overdue, ...dueToday, ...doneToday]
          const total = slice.length
          if (total === 0) return { action: 'today', items: [], message: 'Nothing due today.' }
          const { offset, limit } = pageBounds(args)
          const page = slice.slice(offset, offset + limit)
          if (page.length === 0) {
            return { action: 'today', items: [], message: 'Offset ' + offset + ' is past the end; ' + total + ' todos today.' }
          }
          const lines = page.map((todo) => renderItem(todo, now, planTitleOf(todo, byId))).join('\n')
          const more = offset + page.length < total
            ? '\n…' + (total - offset - page.length) + ' more — call again with offset=' + (offset + page.length) + '.'
            : ''
          return {
            action: 'today',
            items: page,
            message: 'Today: ' + total + ' todo' + (total === 1 ? '' : 's')
              + (overdue.length > 0 ? ', ' + overdue.length + ' overdue' : '') + '.\n' + lines + more
              + '\n' + statsLine(store.stats('week', now, now)),
          }
        }
        case 'stats': {
          const period = args.period === 'month' || args.period === 'year' ? args.period : 'week'
          const stats = store.stats(period, now, now)
          const groupBy = args.groupBy === 'plan' ? 'plan' : args.groupBy === 'priority' ? 'priority' : 'tag'
          const groups = groupBy === 'plan'
            ? stats.plans.map((one) => ({ key: one.title ?? '(no plan)', count: one.count }))
            : groupBy === 'priority'
              ? Object.entries(stats.quadrants).filter(([, count]) => count > 0).map(([key, count]) => ({ key: key === 'none' ? '(none)' : key, count }))
              : stats.tags.slice(0, 8).map((one) => ({ key: one.key === '' ? '(untagged)' : '#' + one.key, count: one.count }))
          const value = {
            action: 'stats',
            stats: {
              period: stats.period,
              from: stats.from,
              to: stats.to,
              recordedDays: stats.recordedDays,
              completed: stats.kpis.completed,
              plannedMinutes: stats.kpis.plannedMinutes,
              completionRate: stats.kpis.completionRate,
              onTimeRate: stats.kpis.onTimeRate,
              lateCompleted: stats.kpis.lateCompleted,
              carriedOver: stats.kpis.carriedOver,
              activeDays: stats.kpis.activeDays,
              scheduledDays: stats.kpis.scheduledDays,
              streak: stats.streak,
              longestStreak: stats.longestStreak,
              trend: stats.trend.map((point) => ({ key: point.key, count: point.count })),
              quadrants: stats.quadrants,
              groups,
              plans: stats.planHealth.map((health) => ({ planId: health.planId, title: health.title, total: health.total, done: health.done, progress: Math.round(health.progress * 100) / 100, status: health.status, ...(health.eta !== undefined ? { eta: health.eta } : {}) })),
              insights: stats.insights.slice(0, 3).map((insight) => ({ id: insight.id, ...insight.params })),
              carryOver: stats.carryOver,
              ...(stats.previous !== null ? { previous: {
                completed: stats.previous.completed,
                completionPct: stats.previous.completionRate.pct,
                onTimePct: stats.previous.onTimeRate.pct,
                activeDays: stats.previous.activeDays,
              } } : {}),
            },
          }
          return { ...value, message: statsMessage(value.stats) }
        }
        case 'add': {
          const byId = new Map(store.listPlans().map((plan) => [plan.id, plan]))
          if (Array.isArray(args.items) && args.items.length > 0) {
            // An item that names no plan joins the caller's top-level planId,
            // so "add_plan once, then add steps with that planId" works in one write.
            const added = store.addTodos(args.items.map((item) => ({
              text: item.text,
              due: parseDueArg(item.due),
              planId: item.planId ?? args.planId,
              start: parseDueArg(item.start),
              notes: item.notes,
              priority: item.priority,
              tags: item.tags,
              repeat: parseRepeatArg(item.repeat),
              remind: parseRemindArg(item.remind),
            })))
            const preview = added.length <= 3
              ? added.map((todo) => renderItem(todo, now, planTitleOf(todo, byId))).join('\n')
              : renderItem(added[0], now, planTitleOf(added[0], byId)) + '\n…'
            return {
              action: 'add',
              items: view(),
              message: 'Added ' + added.length + ' todo' + (added.length === 1 ? '' : 's') + ' in one write.\n' + preview,
            }
          }
          const todo = store.addTodo(args.text, parseDueArg(args.due), args.planId, parseDueArg(args.start), args.notes, parseRepeatArg(args.repeat), args.priority, args.tags, parseRemindArg(args.remind))
          return { action: 'add', items: view(), message: 'Added: ' + renderItem(todo, now, planTitleOf(todo, byId)) }
        }
        case 'add_plan': {
          const plan = store.addPlan(args.text, parseDueArg(args.deadline))
          const line = renderPlanLine(plan, [], now)
          return {
            action: 'add_plan',
            plans: store.listPlans(),
            message: 'Plan added: ' + line + '\nAdd its steps with action "add", text, due, and planId ' + plan.id + '.',
          }
        }
        case 'list_plans': {
          const byPlan = stepsByPlan(store.listTodos())
          const sorted = store.listPlans().slice().sort((left, right) => {
            if (left.done !== right.done) return left.done ? 1 : -1
            const leftDeadline = left.deadline !== undefined ? left.deadline : Number.POSITIVE_INFINITY
            const rightDeadline = right.deadline !== undefined ? right.deadline : Number.POSITIVE_INFINITY
            if (leftDeadline !== rightDeadline) return leftDeadline - rightDeadline
            return left.createdAt - right.createdAt
          })
          const lines = sorted.slice(0, 50).map((plan) => renderPlanLine(plan, byPlan.get(plan.id) || [], now)).join('\n')
          const more = sorted.length > 50 ? '\n…and ' + (sorted.length - 50) + ' more' : ''
          const active = sorted.filter((plan) => !plan.done).length
          return {
            action: 'list_plans',
            plans: sorted,
            message: sorted.length === 0
              ? 'No plans yet. Create one with action "add_plan".'
              : sorted.length + ' plan' + (sorted.length === 1 ? '' : 's') + ', ' + active + ' active.\n' + lines + more,
          }
        }
        case 'edit': {
          const byId = new Map(store.listPlans().map((plan) => [plan.id, plan]))
          const patch = {}
          if (args.text !== undefined) patch.text = args.text
          if (args.due !== undefined) patch.due = args.due === '' ? null : parseDueArg(args.due)
          if (args.start !== undefined) patch.start = args.start === '' ? null : parseDueArg(args.start)
          if (args.notes !== undefined) patch.notes = args.notes === '' ? null : args.notes
          if (args.planId !== undefined) patch.planId = args.planId === '' ? null : args.planId
          if (args.priority !== undefined) patch.priority = args.priority === '' ? null : args.priority
          if (args.tags !== undefined) patch.tags = Array.isArray(args.tags) && args.tags.length === 0 ? null : args.tags
          if (args.pinned !== undefined) patch.pinned = args.pinned === true ? true : args.pinned === false ? false : null
          if (args.order !== undefined) patch.order = args.order === null ? null : args.order
          if (args.repeat !== undefined) patch.repeat = parseRepeatArg(args.repeat)
          if (args.remind !== undefined) patch.remind = parseRemindArg(args.remind)
          if (Object.keys(patch).length === 0) {
            throw new Error('edit needs at least one of text, due, start, notes, planId, priority, tags, pinned, order, repeat, or remind')
          }
          const todo = store.updateTodo(args.id, patch)
          if (todo === undefined) throw new Error('no todo with id ' + JSON.stringify(args.id))
          return { action: 'edit', items: view(), message: 'Edited: ' + renderItem(todo, now, planTitleOf(todo, byId)) }
        }
        case 'edit_plan': {
          const patch = {}
          if (args.text !== undefined) patch.title = args.text
          if (args.deadline !== undefined) patch.deadline = args.deadline === '' ? null : parseDueArg(args.deadline)
          if (Object.keys(patch).length === 0) throw new Error('edit_plan needs text (new title) or deadline')
          const plan = store.updatePlan(args.id, patch)
          if (plan === undefined) throw new Error('no plan with id ' + JSON.stringify(args.id))
          const byPlan = stepsByPlan(store.listTodos())
          return {
            action: 'edit_plan',
            plans: store.listPlans(),
            message: 'Plan edited: ' + renderPlanLine(plan, byPlan.get(plan.id) || [], now),
          }
        }
        case 'complete':
        case 'reopen': {
          const done = args.action === 'complete'
          const ids = idList(args, args.action)
          const updated = store.setDoneMany(ids, done)
          if (updated.length === 0) throw new Error('no todo with those ids: ' + JSON.stringify(ids))
          const message = updated.length === 1
            ? (done ? 'Done: ' : 'Reopened: ') + renderItem(updated[0], now)
            : (done ? 'Completed ' : 'Reopened ') + updated.length + ' todos. First: ' + renderItem(updated[0], now)
          return { action: args.action, items: view(), message }
        }
        case 'remove': {
          const ids = idList(args, 'remove')
          const removed = store.removeMany(ids)
          if (removed.length === 0) throw new Error('no todo with those ids: ' + JSON.stringify(ids))
          const message = 'Removed ' + removed.length + ' todo' + (removed.length === 1 ? '' : 's') + ': '
            + quoteList(removed, 5)
            + '. They are in the trash — restore with action "restore" and id ' + removed[0].id
            + (removed.length > 1 ? ' (or ids[])' : '') + '.'
          return { action: 'remove', items: view(), removed: removed.length, message }
        }
        case 'postpone': {
          const ids = idList(args, 'postpone')
          const { shifted, skipped } = store.postpone(ids, args.days)
          if (shifted.length === 0) {
            throw new Error(skipped > 0
              ? 'none of those todos has a due time to postpone'
              : 'no todo with those ids: ' + JSON.stringify(ids))
          }
          const days = typeof args.days === 'number' && Number.isFinite(args.days) ? Math.trunc(args.days) : 1
          let message = 'Postponed ' + shifted.length + ' todo' + (shifted.length === 1 ? '' : 's') + ' by '
            + days + ' day' + (days === 1 ? '' : 's') + ', keeping clock times. First: ' + renderItem(shifted[0], now)
          if (skipped > 0) message += '\n' + skipped + ' without a due time were left alone.'
          return { action: 'postpone', items: view(), message }
        }
        case 'skip': {
          const result = store.skip(args.id)
          if (result === undefined) throw new Error('no todo with id ' + JSON.stringify(args.id))
          const short = result.removed.text.length > 40 ? result.removed.text.slice(0, 40) + '…' : result.removed.text
          const message = result.successor !== null
            ? 'Skipped this round: "' + short + '". Next round: ' + renderItem(result.successor, now)
              + '. The skipped round is in the trash — restore with action "restore" and id ' + result.removed.id + '.'
            : 'Skipped the last round: "' + short + '" — the series has ended (no round within its until date). '
              + 'The round is in the trash — restore with action "restore" and id ' + result.removed.id + '.'
          return { action: 'skip', items: view(), message }
        }
        case 'reschedule': {
          const todo = store.reschedule(args.id, parseDueArg(args.due))
          if (todo === undefined) throw new Error('no todo with id ' + JSON.stringify(args.id))
          return {
            action: 'reschedule',
            items: view(),
            message: (todo.due !== undefined ? 'Rescheduled: ' : 'Due time cleared: ') + renderItem(todo, now),
          }
        }
        case 'plan_deadline': {
          const plan = store.setPlanDeadline(args.id, parseDueArg(args.deadline))
          if (plan === undefined) throw new Error('no plan with id ' + JSON.stringify(args.id))
          const byPlan = stepsByPlan(store.listTodos())
          return {
            action: 'plan_deadline',
            plans: store.listPlans(),
            message: (plan.deadline !== undefined ? 'Deadline set: ' : 'Deadline cleared: ')
              + renderPlanLine(plan, byPlan.get(plan.id) || [], now),
          }
        }
        case 'complete_plan':
        case 'reopen_plan': {
          const done = args.action === 'complete_plan'
          const stepsBefore = store.listTodos().filter((todo) => todo.planId === args.id)
          const plan = store.setPlanDone(args.id, done)
          if (plan === undefined) throw new Error('no plan with id ' + JSON.stringify(args.id))
          const byPlan = stepsByPlan(store.listTodos())
          let message = (done ? 'Plan done: ' : 'Plan reopened: ') + renderPlanLine(plan, byPlan.get(plan.id) || [], now)
          if (stepsBefore.length > 0) {
            message += '\nAll ' + stepsBefore.length + ' step' + (stepsBefore.length === 1 ? '' : 's')
              + ' marked ' + (done ? 'done' : 'open') + '.'
          }
          return { action: args.action, plans: store.listPlans(), items: view(), message }
        }
        case 'remove_plan': {
          const plan = store.listPlans().find((item) => item.id === args.id)
          const steps = store.removePlan(args.id, args.cascade === true)
          if (steps === -1) throw new Error('no plan with id ' + JSON.stringify(args.id))
          const title = plan !== undefined ? plan.title : args.id
          return {
            action: 'remove_plan',
            plans: store.listPlans(),
            items: view(),
            message: args.cascade === true
              ? 'Removed plan "' + title + '" and its ' + steps + ' todo' + (steps === 1 ? '' : 's')
                + ' to the trash — restore the plan first (action "restore", id ' + JSON.stringify(args.id)
                + '), then the steps, to re-attach them.'
              : 'Removed plan "' + title + '"; ' + steps + ' todo'
                + (steps === 1 ? '' : 's') + ' became standalone. The plan is in the trash — restore with action '
                + '"restore" and id ' + JSON.stringify(args.id) + '.',
          }
        }
        case 'clear_completed': {
          const removed = store.clearCompleted()
          return {
            action: 'clear_completed',
            items: view(),
            removed: removed.length,
            message: removed.length === 0
              ? 'No completed todos to remove.'
              : 'Removed ' + removed.length + ' completed todo' + (removed.length === 1 ? '' : 's')
                + ' to the trash — restore with action "trash" to see them.',
          }
        }
        case 'trash': {
          const entries = store.listTrash()
          if (entries.length === 0) return { action: 'trash', items: [], message: 'The trash is empty.' }
          const lines = entries.slice(0, 30).map((entry) => (
            (entry.kind === 'todo' ? '[todo] ' : '[plan] ')
            + (entry.kind === 'todo' ? renderItem(entry.record, now) : entry.record.title + ' (id: ' + entry.record.id + ')')
            + ' — deleted ' + formatDue(entry.deletedAt)
          )).join('\n')
          const more = entries.length > 30 ? '\n…and ' + (entries.length - 30) + ' more' : ''
          return {
            action: 'trash',
            items: entries.filter((entry) => entry.kind === 'todo').map((entry) => entry.record),
            message: 'Trash: ' + entries.length + ' record' + (entries.length === 1 ? '' : 's') + '.\n' + lines + more,
          }
        }
        case 'restore': {
          const ids = idList(args, 'restore')
          const restored = []
          const missing = []
          for (const id of ids) {
            const entry = store.restore(id)
            if (entry === undefined) missing.push(id)
            else restored.push(entry)
          }
          if (restored.length === 0) throw new Error('no trashed record with id ' + JSON.stringify(missing))
          let message = 'Restored ' + restored.length + ' record' + (restored.length === 1 ? '' : 's') + ': '
            + restored.map((entry) => (entry.kind === 'todo' ? entry.record.text : '#' + entry.record.title))
              .slice(0, 5).map((text) => '"' + (text.length > 40 ? text.slice(0, 40) + '…' : text) + '"').join(', ')
          if (missing.length > 0) message += '\nNot in the trash: ' + JSON.stringify(missing)
          return { action: 'restore', items: view(), message }
        }
        case 'empty_trash': {
          const removed = store.emptyTrash()
          return {
            action: 'empty_trash',
            removed,
            message: removed === 0 ? 'The trash is already empty.' : 'Trash emptied; ' + removed + ' record'
              + (removed === 1 ? '' : 's') + ' removed permanently.',
          }
        }
        case 'remind': {
          // The reminder is a rule on the todo itself; the Host's dispatcher
          // delivers it (native toast + panel), so no schedule service is
          // involved and the panel edits the very same rule.
          const clear = args.clear === true
          const minutes = Number.isSafeInteger(args.minutes) && args.minutes >= 0 ? args.minutes : 30
          if (minutes > MAX_REMIND_OFFSET_MIN) throw new Error('minutes must be between 0 and ' + MAX_REMIND_OFFSET_MIN + ' (30 days)')
          const at = args.at === 'start' || args.at === 'due' || args.at === 'both' ? args.at : undefined
          if (args.at !== undefined && at === undefined) throw new Error('at must be start, due, or both')
          const todo = store.listTodos().find((item) => item.id === args.id)
          const plan = todo === undefined ? store.listPlans().find((item) => item.id === args.id) : undefined
          if (todo === undefined && plan === undefined) {
            throw new Error('no todo or plan with id ' + JSON.stringify(args.id))
          }
          const rule = clear ? null : { offsetMin: minutes, ...(at !== undefined ? { at } : {}) }
          const byId = new Map(store.listPlans().map((one) => [one.id, one]))
          if (todo !== undefined) {
            if (!clear && todo.done) throw new Error('that todo is done; reopen it to remind about it')
            const updated = clear ? store.updateTodo(todo.id, { remind: null }) : store.setReminderMany([todo.id], rule)[0]
            if (updated === undefined) {
              throw new Error(clear ? 'no todo with id ' + JSON.stringify(args.id) : 'that todo has no due or start time to anchor a reminder')
            }
            return {
              action: 'remind',
              items: view(),
              message: (clear ? 'Reminder cleared: ' : 'Reminder set: ') + renderItem(updated, now, planTitleOf(updated, byId)),
            }
          }
          // A plan: every open step with a time gets the rule (or loses it).
          const open = store.listTodos().filter((step) => step.planId === plan.id && !step.done)
          if (open.length === 0) throw new Error('that plan has no open steps to remind about')
          const timed = open.filter((step) => step.due !== undefined || step.start !== undefined)
          const updated = clear ? timed.map((step) => store.updateTodo(step.id, { remind: null })) : store.setReminderMany(timed.map((step) => step.id), rule)
          const label = plan.title.length > 40 ? plan.title.slice(0, 40) + '…' : plan.title
          return {
            action: 'remind',
            items: view(),
            message: (clear ? 'Reminder cleared on ' : 'Reminder set on ') + updated.length + ' open step' + (updated.length === 1 ? '' : 's')
              + ' of "' + label + '"' + (clear ? '' : ' (' + remindLabel(rule) + ')')
              + (timed.length < open.length ? '; ' + (open.length - timed.length) + ' without a time were left alone' : '') + '.',
          }
        }
        // ── Plan-generator protocol (the panel owns the record; see GENERATOR-SPEC §4) ──
        case 'gen_start': {
          const record = store.requireActiveGeneration(args.generationId, 'gen_start')
          if (record.status === 'parsing') store.transitionGeneration(record.id, 'researching')
          return {
            action: 'gen_start',
            generation: { id: record.id, status: 'researching', facts: record.facts.length, round: record.askRound },
            message: 'Generation ' + record.id + ' is researching. Parsed fields: ' + JSON.stringify(record.parsed)
              + '. Look at plan list, plan list_plans and plan today (and the relevant files) now; report facts with gen_fact.'
              + ' After this research round decide once: information complete → gen_ready, then gen_draft; something still changes the plan → gen_ask'
              + ' (at most ' + MAX_ASK_ROUNDS + ' decision rounds). Never add_plan or add inside a generation.',
          }
        }
        case 'gen_fact': {
          const record = store.addGenerationFact(args.generationId, args.fact, args.kind)
          return {
            action: 'gen_fact',
            generation: { id: record.id, status: record.status, facts: record.facts.length, round: record.askRound },
            message: 'Fact recorded (' + record.facts.length + ' so far): ' + String(args.fact).slice(0, 120),
          }
        }
        case 'gen_ask': {
          const record = store.setGenerationQuestions(args.generationId, args.questions)
          const last = record.askRound >= MAX_ASK_ROUNDS
          return {
            action: 'gen_ask',
            generation: { id: record.id, status: record.status, questions: record.questions.length, facts: record.facts.length, round: record.askRound },
            message: 'Asked ' + record.questions.length + ' question(s) — decision round ' + record.askRound + ' of ' + MAX_ASK_ROUNDS
              + (last ? ', the last one allowed' : '') + '; the user answers in the plan panel. End your turn now — you will receive the answers as the next message,'
              + ' then research again with them (gen_fact) before deciding once more: gen_ready + gen_draft when nothing else changes the plan, otherwise another gen_ask.',
          }
        }
        case 'gen_ready': {
          const record = store.startGenerationDrafting(args.generationId)
          return {
            action: 'gen_ready',
            generation: { id: record.id, status: record.status, facts: record.facts.length, round: record.askRound },
            message: 'Research complete (' + record.facts.length + ' fact(s), ' + record.askRound + ' decision round(s)); the panel is on its drafting step.'
              + ' Compose the whole plan now and call gen_draft — do not ask again.',
          }
        }
        case 'gen_draft': {
          const record = store.setGenerationDraft(args.generationId, args.draft)
          const summary = record.summary !== undefined ? record.summary : { days: 0 }
          return {
            action: 'gen_draft',
            generation: {
              id: record.id,
              status: record.status,
              steps: record.draft.steps.length,
              ...(summary.days !== undefined ? { days: summary.days } : {}),
            },
            message: 'Draft stored: ' + record.draft.steps.length + ' step(s) over ' + String(summary.days) + ' day(s)'
              + (summary.bufferDays !== undefined ? ', ' + summary.bufferDays + ' buffer day(s)' : '')
              + (summary.over === true ? '; the schedule overruns the deadline' : '')
              + '. The user is reviewing it in the panel; the panel writes the plan. Do not add_plan or add, and do not call gen_commit unless the record is confirmed.',
          }
        }
        case 'gen_commit': {
          const record = store.findGeneration(args.generationId)
          if (record === undefined) throw new Error('no generation with id ' + JSON.stringify(args.generationId))
          if (record.status === 'committed') {
            return { action: 'gen_commit', generation: { id: record.id, status: record.status, planId: record.planId }, message: 'Already committed as plan ' + record.planId + '.' }
          }
          if (record.status !== 'preview') {
            throw new Error('STATE_CONFLICT: generation ' + record.id + ' is ' + record.status + '; only a preview can be committed')
          }
          if (record.confirmedByUser !== true) {
            throw new Error('NOT_CONFIRMED: the user has not approved this draft in the plan panel yet; wait for their confirmation')
          }
          const { plan } = store.commitGeneration(record.id, record.edits)
          return {
            action: 'gen_commit',
            generation: { id: record.id, status: record.status, steps: record.draft.steps.length, planId: plan.id },
            message: 'Committed: plan "' + plan.title + '" (' + plan.id + ') with ' + record.draft.steps.length + ' step(s) was written.',
          }
        }
        case 'gen_fail': {
          const record = store.failGeneration(args.generationId, args.reason)
          return {
            action: 'gen_fail',
            generation: { id: record.id, status: record.status },
            message: 'Generation ' + record.id + ' marked failed: ' + (record.error !== undefined ? record.error : 'no reason given'),
          }
        }
        default:
          throw new Error('unknown action ' + JSON.stringify(args.action))
      }
    },
  }
}
