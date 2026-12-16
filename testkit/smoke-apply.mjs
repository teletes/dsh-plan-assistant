// Smoke probe for the Host wiring (run by generator-host.test.js under the
// DSH Electron runtime): load the real index.js, wire a fake Cordis ctx with a
// fake session controller, and run the generation route end to end:
// create → start → answer → confirm. Prints one JSON line; exits 1 on failure.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const bundleDir = process.argv[process.argv.length-1]
const mod = await import(pathToFileURL(path.join(bundleDir, 'index.js')).href)
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-assistant-apply-'))
process.env.DSH_HOME = dir

const injected = {}
const registered = {}
const listeners = {}
// The plugin's own context: `inject` for optional services, `effect` for its
// own registrations, `on` for the session/event feed the activity trail reads.
const ctx = {
  inject(names, callback) { injected[names.join('+')] = callback },
  effect(fn) { return fn() },
  on(type, listener) { listeners[type] = listener; return () => { delete listeners[type] } },
}
const scopeFor = (name, service) => ({
  effect(fn) { const dispose = fn(); registered[name + ':dispose'] = dispose; return dispose },
  [name]: service,
})
const tools = { register: (tool) => { registered.tool = tool; return () => {} } }
const fetches = {}
const connection = { fetch: { register: (route) => { fetches[route.path] = route; return () => {} } } }
const prompts = []
const signals = []
const locations = []
// Mirrors the real SessionController contract: `create(request)` and
// `prompt(request, signal)`, whose body reads `signal` first. A caller that
// omits the signal fails here exactly as it fails against the Host.
const sessionController = {
  async create(request) { locations.push(request); return { sessionId: 'sess-smoke' } },
  async prompt(request, signal) {
    signal.throwIfAborted()
    if (!(signal instanceof AbortSignal)) throw new TypeError('prompt needs an AbortSignal')
    signals.push(signal)
    prompts.push(request)
    return { accepted: true }
  },
  async rename() { return { ok: true } },
}
mod.apply(ctx)
injected['tools'](scopeFor('tools', tools))
injected['connection'](scopeFor('connection', connection))
injected['sessionController'](scopeFor('sessionController', sessionController))

const route = fetches['/api/plan-assistant/items']
const post = async (body) => await (await route.fetch(new Request('http://localhost/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))).json()
const created = await post({ action: 'generation.create', goal: '一周内完成插件开发并上线插件市场' })
const id = created.generation.id
const started = await post({ action: 'generation.start', id })
const record = started.generation
const ok = record.status === 'researching' && record.sessionId === 'sess-smoke' && prompts.length === 1 && prompts[0].sessionId === 'sess-smoke'
  && prompts[0].content[0].text.includes(id) && prompts[0].mode === 'queue'
  && signals.length === 1 && locations.length === 1 && Object.keys(locations[0]).length === 0
// The background conversation's committed events become the record's trail:
// a step start, a tool call its result completes, a line the agent said; an
// unrelated event type and another session's events change nothing.
const emit = (sessionId, event) => listeners['session/event']?.({ id: sessionId }, event)
const t0 = Date.now()
emit('other-session', { type: 'step/start', seq: 1, time: t0, data: { turn: 1, step: 1 } })
emit('sess-smoke', { type: 'step/start', seq: 2, time: t0, data: { turn: 1, step: 1 } })
emit('sess-smoke', { type: 'tool/call', seq: 3, time: t0, data: { turn: 1, step: 1, callId: 'c1', name: 'plan', arguments: '{"action":"list"}' } })
emit('sess-smoke', { type: 'tool/result', seq: 4, time: t0, data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'c1', content: [] } } })
emit('sess-smoke', { type: 'assistant/message', seq: 5, time: t0, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '  先看看\n现有计划。 ' }] }, stream: [] } })
emit('sess-smoke', { type: 'request/header', seq: 6, time: t0, data: {} })
// Live token frames of the same agent keep a character count on the record.
const stream = (sessionId, frame) => listeners['agent/assistant-stream']?.({ agent: { session: { id: sessionId } }, frame })
stream('other-session', { type: 'start' })
stream('sess-smoke', { type: 'start' })
stream('sess-smoke', { type: 'chunk', chunk: { type: 'tool-call-delta', index: 0, id: 'd1', argumentsDelta: 'x'.repeat(450) } })
stream('sess-smoke', { type: 'end', index: 1 })
const state = await (await route.fetch(new Request('http://localhost/x'))).json()
const trailRecord = state.generations.find((one) => one.id === id)
const trail = trailRecord?.activity ?? []
const activityOk = trail.length === 3 && trail[0].kind === 'think'
  && trail[1].kind === 'tool' && trail[1].name === 'plan' && trail[1].hint === 'list' && trail[1].done === true && trail[1].error === undefined
  && trail[2].kind === 'say' && trail[2].text === '先看看 现有计划。' && trailRecord.lastActivityAt >= t0
  && trailRecord.streamChars === 450
// The registered tool compiles and answers a gen_* action over the same store,
// then walks the research/decision loop through the real wiring: ask, answer
// (the route sends the follow-up into the conversation), ask again with the
// round folded, answer, gen_ready, gen_draft.
const toolResult = await registered.tool.execute({ action: 'gen_fact', generationId: id, fact: 'smoke fact', kind: 'ok' })
const committed = await (async () => {
  await registered.tool.execute({ action: 'gen_ask', generationId: id, questions: [{ id: 'q1', text: 'Q?', options: [{ id: 'a', label: 'a' }, { id: 'b', label: 'b', recommended: true }] }] })
  const first = await post({ action: 'generation.answer', id, answers: { q1: 'a' } })
  const round1 = first.generations[0]
  await registered.tool.execute({ action: 'gen_ask', generationId: id, questions: [{ id: 'q2', text: 'Q2?', options: [{ id: 'a', label: 'a' }, { id: 'b', label: 'b', recommended: true }] }] })
  const asked = await (await route.fetch(new Request('http://localhost/x'))).json()
  const round2 = asked.generations[0]
  await post({ action: 'generation.answer', id, answers: { q2: 'b' } })
  const ready = await registered.tool.execute({ action: 'gen_ready', generationId: id })
  const drafting = ready.generation.status
  await registered.tool.execute({ action: 'gen_draft', generationId: id, draft: { title: 'Smoke', steps: [{ text: 'one', estimateMin: 60 }, { text: 'two', estimateMin: 60 }] } })
  const confirmed = await post({ action: 'generation.confirm', id, edits: {} })
  return { ...confirmed, rounds: [round1.askRound, round2.askRound], decisions: round2.decisions.map((pick) => pick.text + '→' + pick.label), drafting }
})()
const loopOk = Array.isArray(committed.rounds) && committed.rounds[0] === 1 && committed.rounds[1] === 2
  && committed.decisions.length === 1 && committed.decisions[0] === 'Q?→a' && committed.drafting === 'drafting'
  && prompts.length === 3 && prompts[2].content[0].text.includes('第 2 轮决策')
const done = committed.plans.length === 1 && committed.todos.length === 2 && committed.generations[0].status === 'committed'
console.log(JSON.stringify({ ok, toolResult: toolResult.message, prompts: prompts.length, plan: committed.plans[0]?.title, todos: committed.todos.length, status: committed.generations[0]?.status, done, loopOk, rounds: committed.rounds, activityOk, trail: trail.map((entry) => entry.kind + (entry.done === true ? ':done' : '')) }))
fs.rmSync(dir, { recursive: true, force: true })
process.exit(done && ok && loopOk && activityOk ? 0 : 1)
