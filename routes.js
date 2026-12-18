/**
 * The panel's authenticated Fetch routes over the shared store — pure and
 * dependency-free so the bundled tests exercise them directly.
 *
 * - `itemsRoute(store, deps?)`: GET reads the whole state (plans, todos,
 *   trash, generations, rev); POST mutates through the same store operations
 *   the agent tool uses. The plan-generator actions (`generation.*`) start a
 *   background conversation through `deps.launch(prompt, meta)` and talk to
 *   it through `deps.send(sessionId, text)`; without `deps` the generation
 *   falls back to `mode: 'manual'` and the panel offers the prompt to copy.
 * - `eventsRoute(store)`: one `text/event-stream` response that pushes the
 *   store revision after every mutation, with a periodic keepalive comment.
 *   The connection bridge streams response bodies chunk by chunk and aborts
 *   the request signal on client disconnect, which this route observes to
 *   release its listener and timer.
 */
import { generationAnswers, askRoundOf, MAX_ASK_ROUNDS } from './store.js'
import { buildGeneratorPrompt, buildAnswerPrompt, buildCancelPrompt, buildSkipResearchPrompt, buildReviewPrompt, parseGoalInput } from './prompt.js'
import { STATS_PERIODS } from './shared.js'

/** A generation with no progress for this long is marked failed on the next route call. */
const GENERATION_STALE_MS = 10 * 60 * 1000

/** The whole shared state every items response carries (the ledger and prefs since v12). */
function stateOf(store) {
  return {
    plans: store.listPlans(),
    todos: store.listTodos(),
    trash: store.listTrash(),
    generations: store.listGenerations(),
    completions: store.listCompletions(),
    prefs: store.listPrefs(),
    rev: store.rev,
  }
}

/**
 * `GET /api/plan-assistant/stats?period=week|month|year&anchor=<ms>`: the
 * statistics of one period (shared.js `computeStats`), for the Stats tab's
 * first load and anyone else who wants the numbers without re-deriving them.
 */
export function statsRoute(store) {
  return async (request) => {
    if (request.method !== 'GET') return Response.json({ error: 'method-not-allowed' }, { status: 405 })
    const url = new URL(request.url)
    const period = url.searchParams.get('period') ?? 'week'
    if (!STATS_PERIODS.includes(period)) return Response.json({ error: 'period must be week, month, or year' }, { status: 400 })
    const anchorRaw = url.searchParams.get('anchor')
    const anchor = anchorRaw !== null && Number.isFinite(Number(anchorRaw)) ? Number(anchorRaw) : undefined
    return Response.json(store.stats(period, anchor), { headers: { 'cache-control': 'no-store' } })
  }
}

/** One authenticated Fetch route: GET reads, POST mutates. */
export function itemsRoute(store, deps = {}) {
  const launch = typeof deps.launch === 'function' ? deps.launch : undefined
  const send = typeof deps.send === 'function' ? deps.send : undefined
  return async (request) => {
    if (request.method === 'GET') {
      store.expireStaleGenerations(GENERATION_STALE_MS)
      return Response.json(
        { ...stateOf(store) },
        { headers: { 'cache-control': 'no-store' } },
      )
    }
    let body = null
    try {
      body = await request.json()
    } catch (_error) {
      // A non-JSON body is answered as a bad request below.
    }
    const action = body !== null && typeof body === 'object' && typeof body.action === 'string' ? body.action : ''
    const timeOf = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
    const fail = (status, code) => Response.json({ error: code }, { status })
    const state = () => stateOf(store)
    const ok = () => Response.json(state())
    try {
      switch (action) {
        case 'add': {
          // items[] lands many todos in one atomic write (the popover's
          // first-steps flow); a single add takes the flat fields.
          if (Array.isArray(body.items) && body.items.length > 0) {
            store.addTodos(body.items.map((item) => ({
              text: typeof item === 'object' && item !== null && typeof item.text === 'string' ? item.text : '',
              due: timeOf(item !== null && typeof item === 'object' ? item.due : undefined),
              planId: typeof item === 'object' && item !== null && typeof item.planId === 'string' && item.planId !== '' ? item.planId : undefined,
              start: timeOf(item !== null && typeof item === 'object' ? item.start : undefined),
              notes: typeof item === 'object' && item !== null && typeof item.notes === 'string' && item.notes.trim() !== '' ? item.notes : undefined,
              priority: typeof item === 'object' && item !== null && typeof item.priority === 'string' ? item.priority : undefined,
              tags: item !== null && typeof item === 'object' && Array.isArray(item.tags) ? item.tags : undefined,
              repeat: item !== null && typeof item === 'object' && item.repeat !== undefined && item.repeat !== null && typeof item.repeat === 'object' ? item.repeat : undefined,
              remind: item !== null && typeof item === 'object' && typeof item.remind === 'object' && item.remind !== null ? item.remind : undefined,
            })))
            return ok()
          }
          store.addTodo(
            typeof body.text === 'string' ? body.text : '',
            timeOf(body.due),
            typeof body.planId === 'string' && body.planId !== '' ? body.planId : undefined,
            timeOf(body.start),
            typeof body.notes === 'string' && body.notes.trim() !== '' ? body.notes : undefined,
            body.repeat !== undefined && body.repeat !== null && typeof body.repeat === 'object' ? body.repeat : undefined,
            typeof body.priority === 'string' && body.priority !== '' ? body.priority : undefined,
            Array.isArray(body.tags) ? body.tags : undefined,
            typeof body.remind === 'object' && body.remind !== null ? body.remind : undefined,
          )
          return ok()
        }
        case 'toggle': {
          const todo = store.toggle(body.id)
          return todo === undefined ? fail(404, 'not-found') : ok()
        }
        case 'reschedule': {
          const todo = store.reschedule(body.id, timeOf(body.due))
          return todo === undefined ? fail(404, 'not-found') : ok()
        }
        case 'postpone': {
          // Shift whole local days, keeping clock times — start and due move
          // together so a time block stays a block (the panel's arrow and the
          // agent tool share this semantics).
          const days = typeof body.days === 'number' && Number.isFinite(body.days) ? body.days : 1
          const { shifted } = store.postpone([body.id], days)
          return shifted.length === 0 ? fail(404, 'not-found') : ok()
        }
        case 'complete':
        case 'reopen': {
          // The panel's batch bar: one write flips every selected todo.
          const done = action === 'complete'
          const ids = Array.isArray(body.ids) ? body.ids : [body.ids]
          const updated = store.setDoneMany(ids, done)
          return updated.length === 0 ? fail(404, 'not-found') : ok()
        }
        case 'removeMany': {
          const ids = Array.isArray(body.ids) ? body.ids : [body.ids]
          return store.removeMany(ids).length === 0 ? fail(404, 'not-found') : ok()
        }
        case 'postponeMany': {
          const days = typeof body.days === 'number' && Number.isFinite(body.days) ? body.days : 1
          const ids = Array.isArray(body.ids) ? body.ids : [body.ids]
          const { shifted } = store.postpone(ids, days)
          return shifted.length === 0 ? fail(404, 'not-found') : ok()
        }
        case 'skip': {
          // Discard one recurring round, undone, to the trash; the store
          // spawns the successor first when this was the newest round, so the
          // series stays alive.
          const result = store.skip(body.id)
          return result === undefined ? fail(404, 'not-found') : ok()
        }
        case 'edit': {
          const patch = {}
          if (typeof body.text === 'string') patch.text = body.text
          if ('due' in body) patch.due = body.due === null ? null : timeOf(body.due)
          if ('start' in body) patch.start = body.start === null ? null : timeOf(body.start)
          if ('notes' in body) patch.notes = body.notes === null || body.notes === '' ? null : String(body.notes)
          if ('planId' in body) patch.planId = body.planId === null || body.planId === '' ? null : String(body.planId)
          if ('priority' in body) patch.priority = body.priority === null || body.priority === '' ? null : body.priority
          if ('tags' in body) patch.tags = Array.isArray(body.tags) && body.tags.length === 0 ? null : body.tags
          if ('pinned' in body) patch.pinned = body.pinned === true ? true : body.pinned === false ? false : null
          if ('order' in body) patch.order = body.order === null ? null : body.order
          if ('repeat' in body) patch.repeat = body.repeat === null || body.repeat === '' ? null : body.repeat
          if ('remind' in body) patch.remind = body.remind === null || body.remind === '' ? null : body.remind
          const todo = store.updateTodo(body.id, patch)
          return todo === undefined ? fail(404, 'not-found') : ok()
        }
        case 'remind': {
          // The panel's reminder control: offsetMin sets the rule (0 = at the
          // time) on one todo or ids[], `at` picks the anchor (start, due, or
          // both; omitted = the todo's start when it has one, else its due);
          // null clears it.
          const ids = Array.isArray(body.ids) ? body.ids : [body.id]
          if (body.offsetMin === null || body.offsetMin === undefined) {
            for (const id of ids) {
              const todo = store.updateTodo(id, { remind: null })
              if (todo === undefined) return fail(404, 'not-found')
            }
            return ok()
          }
          const at = body.at === 'start' || body.at === 'due' || body.at === 'both' ? body.at : undefined
          const updated = store.setReminderMany(ids, { offsetMin: body.offsetMin, ...(at !== undefined ? { at } : {}) })
          if (updated.length === 0) {
            return store.listTodos().some((todo) => ids.includes(todo.id)) ? fail(400, 'invalid-input') : fail(404, 'not-found')
          }
          return ok()
        }
        case 'snooze': {
          // Remind again in this many minutes without moving the todo, as the
          // anchor it fired (kind: start | due; default due).
          const minutes = typeof body.minutes === 'number' && Number.isFinite(body.minutes) && body.minutes > 0 ? body.minutes : 10
          const kind = body.kind === 'start' ? 'start' : 'due'
          const snoozed = store.snoozeReminder(Array.isArray(body.ids) ? body.ids : body.id, Date.now() + minutes * 60000, kind)
          return snoozed.length === 0 ? fail(404, 'not-found') : ok()
        }
        case 'shift': {
          // The banner's "推迟 N 分钟": the todos' start and due move by the
          // minutes, and their reminders re-arm at the new times.
          const minutes = typeof body.minutes === 'number' && Number.isFinite(body.minutes) && body.minutes > 0 ? body.minutes : 10
          const { shifted, skipped } = store.shiftMinutes(Array.isArray(body.ids) ? body.ids : body.id, minutes)
          return shifted.length === 0 ? (skipped > 0 ? fail(400, 'invalid-input') : fail(404, 'not-found')) : ok()
        }
        case 'editPlan': {
          const patch = {}
          if (typeof body.title === 'string') patch.title = body.title
          if ('deadline' in body) patch.deadline = body.deadline === null ? null : timeOf(body.deadline)
          const plan = store.updatePlan(body.id, patch)
          return plan === undefined ? fail(404, 'not-found') : ok()
        }
        case 'restore': {
          const entry = store.restore(body.id)
          return entry === undefined ? fail(404, 'not-found') : ok()
        }
        case 'emptyTrash':
          store.emptyTrash()
          return ok()
        case 'remove':
          return store.remove(body.id) !== undefined ? ok() : fail(404, 'not-found')
        case 'clearCompleted':
          store.clearCompleted()
          return ok()
        case 'replaceAll':
          store.replaceAll(body.items)
          return ok()
        case 'review.seen':
          // The weekly review was shown for this ISO week; it will not pop up again.
          store.markReviewSeen(typeof body.week === 'string' ? body.week : '')
          return ok()
        case 'review.agent': {
          // Start the review conversation, or hand the prompt back for the clipboard.
          const language = body.language === 'en' ? 'en' : 'zh'
          const planId = typeof body.planId === 'string' && body.planId !== '' ? body.planId : undefined
          const plan = planId !== undefined ? store.listPlans().find((one) => one.id === planId) : undefined
          const prompt = buildReviewPrompt({ from: timeOf(body.from), to: timeOf(body.to), language, planId, planTitle: plan !== undefined ? plan.title : '', anchorMs: timeOf(body.anchor) })
          const location = typeof body.cwd === 'string' && body.cwd.trim() !== '' ? { cwd: body.cwd }
            : typeof body.workspaceId === 'string' && body.workspaceId !== '' ? { workspaceId: body.workspaceId } : {}
          if (launch !== undefined) {
            try {
              const handle = await launch(prompt, { title: language === 'en' ? 'Weekly review' : '每周回顾', ...location })
              if (handle !== null && typeof handle === 'object' && typeof handle.sessionId === 'string') {
                return Response.json({ launched: true, sessionId: handle.sessionId })
              }
            } catch (_error) {
              // Fall through to the clipboard prompt.
            }
          }
          return Response.json({ launched: false, prompt })
        }
        case 'addPlan':
          store.addPlan(typeof body.title === 'string' ? body.title : '', timeOf(body.deadline))
          return ok()
        case 'togglePlan': {
          const current = store.listPlans().find((plan) => plan.id === body.id)
          if (current === undefined) return fail(404, 'not-found')
          store.setPlanDone(body.id, !current.done)
          return ok()
        }
        case 'planDeadline': {
          const plan = store.setPlanDeadline(body.id, timeOf(body.deadline))
          return plan === undefined ? fail(404, 'not-found') : ok()
        }
        case 'removePlan':
          // cascade: true also trashes the plan's steps (they keep their planId).
          return store.removePlan(body.id, body.cascade === true) === -1 ? fail(404, 'not-found') : ok()
        // ── Plan generator (the wizard's writes; see GENERATOR-SPEC §5) ──
        case 'generation.create': {
          if (typeof body.goal !== 'string' || body.goal.trim() === '') return fail(400, 'invalid-input')
          store.expireStaleGenerations(GENERATION_STALE_MS)
          const parsed = parseGoalInput(body.goal, Date.now())
          if (typeof body.budgetMinPerDay === 'number') parsed.budgetMinPerDay = body.budgetMinPerDay
          // The record waits in `parsing` until the user confirms the fields and starts the research.
          const record = store.createGeneration(body.goal, parsed, {})
          return Response.json({ ...state(), generation: record })
        }
        case 'generation.start': {
          // Launch the background conversation (or fall back to manual mode with the prompt to copy).
          const record = store.findGeneration(body.id)
          if (record === undefined) return fail(404, 'not-found')
          if (record.status !== 'parsing') return fail(400, 'invalid-input')
          const language = body.language === 'en' ? 'en' : 'zh'
          const prompt = buildGeneratorPrompt({ goal: record.goal, generationId: record.id, parsed: record.parsed, language })
          // The panel may place the conversation (cwd or workspaceId); without
          // one the Host picks its default directory for a new conversation.
          const location = typeof body.cwd === 'string' && body.cwd.trim() !== '' ? { cwd: body.cwd }
            : typeof body.workspaceId === 'string' && body.workspaceId !== '' ? { workspaceId: body.workspaceId } : {}
          let launched = false
          let launchError
          if (launch !== undefined) {
            try {
              const handle = await launch(prompt, { title: record.parsed.title !== '' ? record.parsed.title : record.goal, generationId: record.id, ...location })
              if (handle !== null && typeof handle === 'object' && typeof handle.sessionId === 'string') {
                record.sessionId = handle.sessionId
                record.mode = 'session'
                launched = true
              }
            } catch (error) {
              // No conversation could be started: keep the reason on the record
              // so the panel can say why it fell back to manual mode.
              launchError = error instanceof Error ? error.message : String(error)
            }
          }
          if (!launched) {
            record.mode = 'manual'
            // Only a real launch failure carries a reason; a composition with
            // no launcher simply has none.
            if (launchError !== undefined) record.launchError = launchError.slice(0, 300)
            else delete record.launchError
          }
          store.transitionGeneration(record.id, 'researching')
          const current = store.findGeneration(record.id)
          return Response.json({ ...state(), generation: current, prompt: launched ? undefined : prompt })
        }
        case 'generation.updateParsed': {
          const patch = {}
          if (typeof body.title === 'string') patch.title = body.title
          if ('deadline' in body) patch.deadline = body.deadline === null ? undefined : timeOf(body.deadline)
          if ('budgetMinPerDay' in body) patch.budgetMinPerDay = timeOf(body.budgetMinPerDay)
          if (typeof body.scope === 'string') patch.scope = body.scope
          store.updateGenerationParsed(body.id, patch)
          return ok()
        }
        case 'generation.answer': {
          const answered = store.answerGeneration(body.id, body.answers)
          const record = store.findGeneration(body.id)
          const language = body.language === 'en' ? 'en' : 'zh'
          // Session mode hands the answers to the conversation; manual mode
          // returns the same prompt for the user to paste into it. The agent
          // researches again with them, then decides between asking once more
          // and drafting, so the prompt names the round and the cap.
          const prompt = buildAnswerPrompt(answered, language, { round: askRoundOf(record), maxRounds: MAX_ASK_ROUNDS })
          let sent = false
          if (send !== undefined && record !== undefined && record.sessionId !== undefined) {
            try { await send(record.sessionId, prompt); sent = true } catch (_error) { /* the agent may already be gone */ }
          }
          return Response.json(sent ? state() : { ...state(), prompt })
        }
        case 'generation.skipResearch': {
          const record = store.findGeneration(body.id)
          if (record === undefined) return fail(404, 'not-found')
          const language = body.language === 'en' ? 'en' : 'zh'
          const prompt = buildSkipResearchPrompt(language, { maxRounds: MAX_ASK_ROUNDS })
          let sent = false
          if (send !== undefined && record.sessionId !== undefined) {
            try { await send(record.sessionId, prompt); sent = true } catch (_error) { /* best effort */ }
          }
          return Response.json(sent ? state() : { ...state(), prompt })
        }
        case 'generation.confirm': {
          store.commitGeneration(body.id, body.edits)
          return ok()
        }
        case 'generation.approve': {
          store.approveGeneration(body.id)
          return ok()
        }
        case 'generation.prompt': {
          // Manual mode: the prompt the user pastes into a conversation of
          // their own. `stage` picks the follow-up for where the record is —
          // 'answers' once the questions are answered, 'skip' to tell a
          // running conversation to stop researching — else the opening
          // generator prompt.
          const record = store.findGeneration(body.id)
          if (record === undefined) return fail(404, 'not-found')
          const language = body.language === 'en' ? 'en' : 'zh'
          const started = record.facts.length > 0 || record.questions.length > 0
          let prompt
          if (body.stage === 'answers' && generationAnswers(record).length > 0) {
            prompt = buildAnswerPrompt(generationAnswers(record), language, { round: askRoundOf(record), maxRounds: MAX_ASK_ROUNDS })
          } else if (body.stage === 'skip' && started) {
            prompt = buildSkipResearchPrompt(language, { maxRounds: MAX_ASK_ROUNDS })
          } else {
            prompt = buildGeneratorPrompt({ goal: record.goal, generationId: record.id, parsed: record.parsed, language })
          }
          return Response.json({ prompt })
        }
        case 'generation.cancel': {
          const record = store.cancelGeneration(body.id)
          if (send !== undefined && record.sessionId !== undefined) {
            try { await send(record.sessionId, buildCancelPrompt(body.language === 'en' ? 'en' : 'zh')) } catch (_error) { /* best effort */ }
          }
          return ok()
        }
        default:
          return fail(400, 'bad-request')
      }
    } catch (_error) {
      return fail(400, 'invalid-input')
    }
  }
}

/**
 * The panel's change feed: one `text/event-stream` response that pushes the
 * store revision after every mutation, with a periodic keepalive comment.
 */
export function eventsRoute(store) {
  return async (request) => {
    if (request.method !== 'GET') return new Response('method not allowed', { status: 405 })
    const encoder = new TextEncoder()
    let unsubscribe = null
    let keepalive = null
    let controllerRef = null
    let closed = false
    const send = (text) => {
      if (closed || controllerRef === null) return
      try {
        controllerRef.enqueue(encoder.encode(text))
      } catch (_error) {
        cleanup()
      }
    }
    const onAbort = () => cleanup()
    const cleanup = () => {
      if (closed) return
      closed = true
      if (unsubscribe !== null) { unsubscribe(); unsubscribe = null }
      if (keepalive !== null) { clearInterval(keepalive); keepalive = null }
      if (request.signal !== undefined) request.signal.removeEventListener('abort', onAbort)
      if (controllerRef !== null) {
        try { controllerRef.close() } catch (_error) { /* the consumer already went away */ }
      }
    }
    const stream = new ReadableStream({
      start(controller) {
        controllerRef = controller
        send('retry: 3000\n\n')
        send('data: ' + JSON.stringify({ rev: store.rev }) + '\n\n')
        unsubscribe = store.subscribe(() => {
          send('data: ' + JSON.stringify({ rev: store.rev }) + '\n\n')
        })
        keepalive = setInterval(() => { send(': keepalive\n\n') }, 25000)
        // The keepalive must never hold a Host or test process open on its own.
        if (typeof keepalive.unref === 'function') keepalive.unref()
        if (request.signal !== undefined) {
          if (request.signal.aborted) { cleanup(); return }
          request.signal.addEventListener('abort', onAbort)
        }
      },
      cancel() { cleanup() },
    })
    return new Response(stream, {
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store, no-transform',
      },
    })
  }
}
