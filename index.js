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
 *
 * All injections are optional, so the plugin activates in any composition
 * and contributes whatever the running profile provides.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createStore } from './store.js'
import { planToolDefinition } from './tool.js'
import { itemsRoute, eventsRoute } from './routes.js'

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

/**
 * Register the agent tool, the panel's authenticated routes over one store,
 * and the optional schedule bridge that the remind action uses.
 * @param ctx - Host plugin context.
 */
export function apply(ctx) {
  const store = createStore()
  const deps = { schedule: undefined }
  ctx.inject(['tools'], (scope) => {
    scope.effect(() => scope.tools.register(definePlanTool(store, deps)), 'plan-assistant: plan tool')
  })
  ctx.inject(['connection'], (scope) => {
    scope.effect(() => scope.connection.fetch.register({
      path: ITEMS_PATH,
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: itemsRoute(store),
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
}
