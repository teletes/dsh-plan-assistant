/**
 * Host half of the plan-assistant bundle: one shared two-level plan store
 * with two callers — the browser panel and the agent.
 *
 * The data lives in one durable store (`./store.js`): plans are multi-day
 * goals with an optional deadline, todos are day-scoped tasks with optional
 * start/due times, notes, and an optional owning plan. This file wires the
 * pure modules into the sanctioned entry points so every caller runs the
 * same operations:
 *
 * - `ctx.inject(['tools'], ...)`: the `plan` agent tool, whose definition
 *   (`./tool.js`) is compiled by the real `defineTool` from
 *   `@deepseek-ai/dsh-tools` — requiredness in its parameter schema is a
 *   per-property `required: true`, and nested objects declare
 *   `additionalProperties` explicitly, per that value-schema DSL.
 * - `ctx.inject(['connection'], ...)`: authenticated Fetch routes on the
 *   shared `/api` channel (`./routes.js`) — the panel's read/mutate route
 *   plus a `text/event-stream` route that pushes every store revision, so
 *   agent changes reach an open panel immediately instead of on the next
 *   poll.
 * - `ctx.inject(['schedule'], ...)`: the optional bridge the remind action
 *   uses to deliver a due-time reminder into the requesting conversation.
 * - The plugin's own context listens to `session/event` and
 *   `agent/assistant-stream`: the generator's background conversation folds
 *   its committed events into the generation record's activity trail, and its
 *   live token frames keep a character count of the answer being composed, so
 *   the panel can show what the agent is doing while it researches and while
 *   it drafts (`activity.js`).
 *
 * All injections are optional, so the plugin activates in any composition
 * and contributes whatever the running profile provides.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createStore } from './store.js'
import { planToolDefinition } from './tool.js'
import { itemsRoute, eventsRoute } from './routes.js'
import { activityOfEvent, createStreamCounter } from './activity.js'

/** Registered route below the shared `/api` channel: the panel's data. */
const ITEMS_PATH = '/api/plan-assistant/items'
/** Registered route below the shared `/api` channel: the revision stream. */
const EVENTS_PATH = '/api/plan-assistant/events'

/**
 * The `plan` agent tool: the pure definition compiled by the real DSL.
 * @param store - the shared plan store.
 * @param deps - shared optional services; `deps.schedule` is the Host
 *   ScheduleService when the composition provides one.
 */
export function definePlanTool(store, deps) {
  return defineTool(planToolDefinition(store, deps))
}

export { planToolDefinition }
export { itemsRoute, eventsRoute }
export { activityOfEvent, toolActivityHint, firstText, streamFrameChars, createStreamCounter } from './activity.js'

/**
 * Start the background conversation one generation runs in: a new Session
 * with the generator prompt as its first message, titled after the goal.
 * Resolves to `{ sessionId }`, or undefined when the composition provides
 * no session controller (the route then falls back to manual mode). Any
 * failure of the real controller propagates so the route can record why.
 * `meta.cwd` or `meta.workspaceId` places the Session; omitted, the Host
 * picks its own default directory for a new conversation.
 */
async function launchConversation(deps, prompt, meta) {
  const controller = deps.sessionController
  if (controller === undefined || typeof controller.create !== 'function') return undefined
  const location = typeof meta.cwd === 'string' && meta.cwd.trim() !== ''
    ? { cwd: meta.cwd }
    : typeof meta.workspaceId === 'string' && meta.workspaceId !== '' ? { workspaceId: meta.workspaceId } : {}
  const created = await controller.create(location)
  if (created === null || typeof created !== 'object' || typeof created.sessionId !== 'string') return undefined
  const sessionId = created.sessionId
  await sendToSession(deps, sessionId, prompt)
  if (typeof controller.rename === 'function' && typeof meta.title === 'string' && meta.title.trim() !== '') {
    try {
      await controller.rename({ sessionId, title: ('计划：' + meta.title).slice(0, 60) })
    } catch (_error) {
      // A refused title never blocks the generation.
    }
  }
  return { sessionId }
}

/** Deliver one follow-up message into the generation's conversation. */
async function sendToSession(deps, sessionId, text) {
  const controller = deps.sessionController
  if (controller === undefined || typeof controller.prompt !== 'function') {
    throw new Error('the session controller is unavailable')
  }
  const requestId = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : 'plan-' + Date.now().toString(36)
  let timeZone
  try { timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone } catch (_error) { /* optional */ }
  // The real controller is `prompt(request, signal)` and reads `signal` before
  // anything else (`signal.throwIfAborted()`); the Remote decorator only marks
  // the method, so a direct Host call must supply the signal itself. Admission
  // must outlive the panel's HTTP request, so it is never aborted here.
  const signal = new AbortController().signal
  await controller.prompt({
    requestId,
    sessionId,
    mode: 'queue',
    content: [{ type: 'text', text }],
    ...(timeZone !== undefined ? { clientTimeZone: timeZone } : {}),
  }, signal)
}

/**
 * Register the agent tool, the panel's authenticated routes over one store,
 * and the optional schedule bridge that the remind action uses.
 * @param ctx - Host plugin context.
 */
export function apply(ctx) {
  const store = createStore()
  const deps = { schedule: undefined, sessionController: undefined }
  ctx.inject(['tools'], (scope) => {
    scope.effect(() => scope.tools.register(definePlanTool(store, deps)), 'plan-assistant: plan tool')
  })
  ctx.inject(['connection'], (scope) => {
    scope.effect(() => scope.connection.fetch.register({
      path: ITEMS_PATH,
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: itemsRoute(store, {
        launch: (prompt, meta) => launchConversation(deps, prompt, meta),
        send: (sessionId, text) => sendToSession(deps, sessionId, text),
      }),
    }), 'plan-assistant: items route')
    scope.effect(() => scope.connection.fetch.register({
      path: EVENTS_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: eventsRoute(store),
    }), 'plan-assistant: events stream')
  })
  ctx.inject(['schedule'], (scope) => {
    scope.effect(() => {
      deps.schedule = scope.schedule
      return () => { if (deps.schedule === scope.schedule) deps.schedule = undefined }
    }, 'plan-assistant: schedule bridge')
  })
  // The plan generator's background conversation: the Host session
  // controller creates the Session and admits its prompts. Optional, like
  // every other injection: without it the panel offers the prompt to copy.
  ctx.inject(['sessionController'], (scope) => {
    scope.effect(() => {
      deps.sessionController = scope.sessionController
      return () => { if (deps.sessionController === scope.sessionController) deps.sessionController = undefined }
    }, 'plan-assistant: session controller bridge')
  })
  // The generator's activity trail: every committed event of a generation's
  // background conversation (tool calls, assistant lines, step and turn
  // boundaries) becomes one entry on its record, which the panel receives at
  // once over the store's revision stream. Nothing to inject: a composition
  // without dsh-session simply never emits the event.
  ctx.effect(() => ctx.on('session/event', (session, event) => {
    if (session === null || typeof session !== 'object' || typeof session.id !== 'string') return
    const entry = activityOfEvent(event)
    if (entry !== null) store.recordGenerationActivity(session.id, entry)
  }), 'plan-assistant: generator activity')
  // The live stream: while the agent composes a long answer (the whole draft
  // is one tool call), no event commits for minutes. Its token frames keep
  // the record's liveness stamp fresh and carry a growing character count.
  const onStream = createStreamCounter(store)
  ctx.effect(() => ctx.on('agent/assistant-stream', function (payload) {
    const source = payload !== null && typeof payload === 'object' ? payload : {}
    const agent = source.agent !== undefined ? source.agent : (this !== undefined ? this.agent : undefined)
    const session = agent !== null && typeof agent === 'object' ? agent.session : undefined
    const sessionId = session !== null && typeof session === 'object' && typeof session.id === 'string' ? session.id : undefined
    if (sessionId !== undefined) onStream(sessionId, source.frame)
  }), 'plan-assistant: generator stream')
}
