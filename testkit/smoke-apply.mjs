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
const ctx = {
  inject(names, callback) { injected[names.join('+')] = callback },
}
const scopeFor = (name, service) => ({
  effect(fn) { const dispose = fn(); registered[name + ':dispose'] = dispose; return dispose },
  [name]: service,
})
const tools = { register: (tool) => { registered.tool = tool; return () => {} } }
const fetches = {}
const connection = { fetch: { register: (route) => { fetches[route.path] = route; return () => {} } } }
const prompts = []
const sessionController = {
  async create() { return { sessionId: 'sess-smoke' } },
  async prompt(request) { prompts.push(request); return { accepted: true } },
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
// The registered tool compiles and answers a gen_* action over the same store.
const toolResult = await registered.tool.execute({ action: 'gen_fact', generationId: id, fact: 'smoke fact', kind: 'ok' })
const committed = await (async () => {
  const store = mod // the store is private to apply(); drive the rest through the tool + route
  await registered.tool.execute({ action: 'gen_ask', generationId: id, questions: [{ text: 'Q?', options: [{ label: 'a' }, { label: 'b', recommended: true }] }] })
  const answered = await post({ action: 'generation.answer', id, answers: {} })
  await registered.tool.execute({ action: 'gen_draft', generationId: id, draft: { title: 'Smoke', steps: [{ text: 'one', estimateMin: 60 }, { text: 'two', estimateMin: 60 }] } })
  return await post({ action: 'generation.confirm', id, edits: {} })
})()
const done = committed.plans.length === 1 && committed.todos.length === 2 && committed.generations[0].status === 'committed' && prompts.length === 2
console.log(JSON.stringify({ ok, toolResult: toolResult.message, prompts: prompts.length, plan: committed.plans[0]?.title, todos: committed.todos.length, status: committed.generations[0]?.status, done }))
fs.rmSync(dir, { recursive: true, force: true })
process.exit(done && ok ? 0 : 1)
