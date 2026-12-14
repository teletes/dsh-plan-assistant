/**
 * Plan-generator tests (host half): the prompt builders and goal parser,
 * the gen_* tool actions over the real store, and the generation.* routes
 * with a fake conversation launcher.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildGeneratorPrompt, buildAnswerPrompt, buildCancelPrompt, buildSkipResearchPrompt, parseGoalInput } from '../prompt.js'
import { planToolDefinition } from '../tool.js'
import { itemsRoute } from '../routes.js'
import { createStore } from '../store.js'

/** A fresh store plus the tool over it, in its own temp directory. */
function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-assistant-gen-host-'))
  const store = createStore(path.join(dir, 'plans.json'), path.join(dir, 'no-legacy.json'))
  return { dir, store, tool: planToolDefinition(store, {}) }
}

/** POST one JSON body through the items route. */
async function post(store, deps, body) {
  const route = itemsRoute(store, deps)
  return await route(new Request('http://localhost/api/plan-assistant/items', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }))
}

/** End of a local day several days from `from`. */
function endOfDayAfter(from, days) {
  const date = new Date(from)
  date.setDate(date.getDate() + days)
  date.setHours(23, 59, 59, 0)
  return date.getTime()
}

test('parseGoalInput extracts the deadline, daily budget, and scope', () => {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const week = parseGoalInput('一周内完成计划助手插件的开发并上线插件市场', today.getTime())
  assert.equal(week.deadline, endOfDayAfter(today.getTime(), 6))
  assert.equal(week.budgetMinPerDay, undefined)
  assert.equal(week.title, '完成计划助手插件的开发并上线插件市场')
  const study = parseGoalInput('两周备考雅思，每天 2 小时', today.getTime())
  assert.equal(study.deadline, endOfDayAfter(today.getTime(), 13))
  assert.equal(study.budgetMinPerDay, 120)
  assert.equal(study.scope, '备考雅思')
  const dated = parseGoalInput('12/26 前完成开发，全职', today.getTime())
  const expected = new Date(today.getFullYear(), 11, 26, 23, 59, 59, 0).getTime()
  assert.equal(dated.deadline, expected)
  assert.equal(dated.budgetMinPerDay, 420)
  const bare = parseGoalInput('学会做菜', today.getTime())
  assert.equal(bare.deadline, undefined)
  assert.equal(bare.title, '学会做菜')
  assert.deepEqual(parseGoalInput('   '), { title: '', deadline: undefined, budgetMinPerDay: undefined, scope: undefined })
})

test('the generator prompt names the record, the protocol, and the write ban', () => {
  const zh = buildGeneratorPrompt({ goal: '一周上线', generationId: 'g1', parsed: { title: '上线', budgetMinPerDay: 360 } })
  for (const action of ['gen_start', 'gen_fact', 'gen_ask', 'gen_draft', 'gen_commit']) assert.ok(zh.includes(action), action)
  assert.ok(zh.includes('一周上线'))
  assert.ok(zh.includes('g1'))
  assert.ok(zh.includes('budget=360 min/day'))
  assert.ok(zh.includes('不要调用 add_plan 或 add'))
  const en = buildGeneratorPrompt({ goal: 'launch', generationId: 'g2', parsed: {}, language: 'en' })
  assert.ok(en.includes('Never call add_plan or add'))
  assert.throws(() => buildGeneratorPrompt({ goal: '', generationId: 'g' }), /goal is required/)
  assert.throws(() => buildGeneratorPrompt({ goal: 'x', generationId: '' }), /generationId is required/)
  assert.ok(buildAnswerPrompt([{ text: 'Market?', label: 'dshmarket' }, { text: 'Time?', label: 'full-time', defaulted: true }]).includes('Market? → dshmarket'))
  assert.ok(buildAnswerPrompt([{ text: 'Q', label: 'A', defaulted: true }], 'en').includes('recommended default'))
  assert.ok(buildCancelPrompt().includes('取消'))
  assert.ok(buildSkipResearchPrompt('en').includes('gen_draft'))
})

test('the gen_* actions drive one generation from start to a confirmed commit', async () => {
  const { dir, store, tool } = fresh()
  const record = store.createGeneration('一周上线', { budgetMinPerDay: 360 })
  const started = await tool.execute({ action: 'gen_start', generationId: record.id })
  assert.equal(started.generation.status, 'researching')
  assert.ok(started.message.includes('budgetMinPerDay'))
  await tool.execute({ action: 'gen_fact', generationId: record.id, fact: '86 tests pass', kind: 'ok' })
  await tool.execute({ action: 'gen_fact', generationId: record.id, fact: 'npm not logged in', kind: 'warn' })
  assert.equal(store.findGeneration(record.id).facts.length, 2)
  const asked = await tool.execute({
    action: 'gen_ask',
    generationId: record.id,
    questions: [{ text: 'Market?', options: [{ label: 'dshmarket' }, { label: 'npm only', recommended: true }] }],
  })
  assert.equal(asked.generation.questions, 1)
  assert.ok(asked.message.includes('End your turn'))
  // The agent cannot commit before the user approves, nor draft a malformed plan.
  await assert.rejects(() => tool.execute({ action: 'gen_draft', generationId: record.id, draft: { steps: [] } }), /at least one step/)
  await assert.rejects(() => tool.execute({ action: 'gen_commit', generationId: record.id }), /STATE_CONFLICT|NOT_CONFIRMED/)
  store.answerGeneration(record.id, {})
  const drafted = await tool.execute({
    action: 'gen_draft',
    generationId: record.id,
    draft: {
      title: 'Launch',
      steps: [{ text: 'Prepare', estimateMin: 60, priority: 'q1' }, { text: 'Publish', estimateMin: 60, dependsOn: ['s1'] }],
      risks: [{ text: 'registry', fallback: 'tgz' }],
      dod: ['installed'],
    },
  })
  assert.equal(drafted.generation.steps, 2)
  assert.equal(drafted.generation.days, 1)
  assert.ok(drafted.message.includes('Do not add_plan or add'))
  await assert.rejects(() => tool.execute({ action: 'gen_commit', generationId: record.id }), /NOT_CONFIRMED/)
  store.approveGeneration(record.id)
  const committed = await tool.execute({ action: 'gen_commit', generationId: record.id })
  assert.equal(committed.generation.status, 'committed')
  assert.equal(store.listPlans().length, 1)
  const again = await tool.execute({ action: 'gen_commit', generationId: record.id })
  assert.ok(again.message.includes('Already committed'))
  const failed = await tool.execute({ action: 'gen_fail', generationId: record.id, reason: 'late' })
  assert.equal(failed.generation.status, 'committed')
  // A cancelled record refuses every agent write with STATE_CONFLICT.
  const other = store.createGeneration('other', {})
  store.cancelGeneration(other.id)
  await assert.rejects(() => tool.execute({ action: 'gen_start', generationId: other.id }), /STATE_CONFLICT/)
  await assert.rejects(() => tool.execute({ action: 'gen_fact', generationId: 'missing', fact: 'x' }), /no generation/)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('generation.create launches a conversation, or falls back to manual with the prompt', async () => {
  const launched = []
  const { dir, store } = fresh()
  const route = itemsRoute(store, {
    launch: async (prompt, meta) => { launched.push({ prompt, meta }); return { sessionId: 'sess-1' } },
    send: async () => {},
  })
  const response = await route(new Request('http://localhost/api/plan-assistant/items', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'generation.create', goal: '两周备考雅思，每天 2 小时' }),
  }))
  assert.equal(response.status, 200)
  const body = await (await post(store, {
    launch: async (prompt, meta) => { launched.push({ prompt, meta }); return { sessionId: 'sess-1' } },
    send: async () => {},
  }, { action: 'generation.start', id: (await response.json()).generation.id })).json()
  assert.equal(body.generation.status, 'researching')
  assert.equal(body.generation.mode, 'session')
  assert.equal(body.generation.sessionId, 'sess-1')
  assert.equal(body.prompt, undefined)
  assert.equal(launched.length, 1)
  assert.ok(launched[0].prompt.includes(body.generation.id))
  assert.equal(launched[0].meta.title, '备考雅思')
  assert.equal(body.generations.length, 1)
  // Fields can be corrected before the research starts; a started record refuses edits.
  const edited = await (await post(store, {}, { action: 'generation.updateParsed', id: body.generation.id, budgetMinPerDay: 240 })).json()
  assert.equal(edited.generations[0].parsed.budgetMinPerDay, 240)
  // Without a launcher the record is manual and the prompt comes back for the panel to copy.
  const bareCreated = await (await post(store, {}, { action: 'generation.create', goal: 'learn to cook' })).json()
  assert.equal(bareCreated.generation.status, 'parsing')
  const bare = await post(store, {}, { action: 'generation.start', id: bareCreated.generation.id })
  const bareBody = await bare.json()
  assert.equal(bareBody.generation.mode, 'manual')
  assert.ok(bareBody.prompt.includes(bareBody.generation.id))
  assert.equal((await post(store, {}, { action: 'generation.create', goal: '  ' })).status, 400)
  assert.equal((await post(store, {}, { action: 'generation.start', id: 'missing' })).status, 404)
  assert.equal((await post(store, {}, { action: 'generation.start', id: bareBody.generation.id })).status, 400)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('answers, skips, and cancels reach the conversation; confirm writes the plan', async () => {
  const sent = []
  const { dir, store } = fresh()
  const deps = { launch: async () => ({ sessionId: 'sess-2' }), send: async (sessionId, text) => { sent.push(text) } }
  const created = await (await post(store, deps, { action: 'generation.create', goal: 'launch the plugin' })).json()
  const id = created.generation.id
  const started = await (await post(store, deps, { action: 'generation.start', id })).json()
  assert.equal(started.generation.status, 'researching')
  assert.equal(started.generation.sessionId, 'sess-2')
  store.setGenerationQuestions(id, [{ text: 'Market?', options: [{ label: 'a' }, { label: 'b', recommended: true }] }])
  assert.equal((await post(store, deps, { action: 'generation.answer', id, answers: { [store.findGeneration(id).questions[0].id]: store.findGeneration(id).questions[0].options[0].id } })).status, 200)
  assert.ok(sent.some((text) => text.includes('Market? → a')))
  assert.equal(store.findGeneration(id).status, 'researching')
  assert.equal((await post(store, deps, { action: 'generation.skipResearch', id })).status, 200)
  store.setGenerationDraft(id, { title: 'Launch', steps: [{ id: 's1', text: 'one', estimateMin: 60 }, { id: 's2', text: 'two', estimateMin: 60 }] })
  const confirmed = await post(store, deps, { action: 'generation.confirm', id, edits: { removed: ['s2'] } })
  assert.equal(confirmed.status, 200)
  const state = await confirmed.json()
  assert.equal(state.plans.length, 1)
  assert.equal(state.todos.length, 1)
  assert.equal(state.todos[0].text, 'one')
  assert.equal(state.generations[0].status, 'committed')
  // Cancelling an unknown record is a bad request; cancelling a live one notifies the agent.
  assert.equal((await post(store, deps, { action: 'generation.cancel', id: 'missing' })).status, 400)
  const second = await (await post(store, deps, { action: 'generation.create', goal: 'another' })).json()
  assert.equal((await post(store, deps, { action: 'generation.start', id: second.generation.id })).status, 200)
  assert.equal((await post(store, deps, { action: 'generation.cancel', id: second.generation.id })).status, 200)
  assert.ok(sent.some((text) => text.includes('取消')))
  assert.equal((await post(store, deps, { action: 'generation.updateParsed', id: second.generation.id, budgetMinPerDay: 120 })).status, 400)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('the Host wiring launches a conversation and writes a plan end to end (real dsh runtime)', async (t) => {
  // Runs the real index.js under the installed DSH runtime with a fake session
  // controller: the route's launch/send calls, the registered tool, and the
  // panel commit all go through the same store. Skips when the runtime is absent.
  const exe = process.env.DSH_NODE_EXECUTABLE
  const installDir = process.env.DSH_INSTALL_DIR
  if (exe === undefined || installDir === undefined || !fs.existsSync(exe)) {
    t.skip('the DSH Electron runtime is not available from this test run')
    return
  }
  const bundleDir = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
  const hooks = pathToFileURL(path.join(bundleDir, 'testkit', 'smoke-hooks.mjs')).href
  const bootstrap = 'data:text/javascript,' + encodeURIComponent("import { register } from 'node:module'; register(" + JSON.stringify(hooks) + ")")
  const stdout = await new Promise((resolve, reject) => {
    let out = ''
    let err = ''
    const child = spawn(exe, ['--import', bootstrap, path.join(bundleDir, 'testkit', 'smoke-apply.mjs'), bundleDir], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      windowsHide: true,
    })
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve(out)
      else reject(new Error('probe exited ' + code + ':\n' + err + out))
    })
  })
  const result = JSON.parse(stdout.trim().split('\n').pop())
  assert.equal(result.ok, true)
  assert.equal(result.prompts, 2)
  assert.equal(result.plan, 'Smoke')
  assert.equal(result.todos, 2)
  assert.equal(result.status, 'committed')
  assert.equal(result.done, true)
})
