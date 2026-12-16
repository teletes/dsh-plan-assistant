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
import { activityOfEvent, toolActivityHint, streamFrameChars, createStreamCounter } from '../activity.js'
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

test('the generator prompt names the record, the protocol, the research/decision loop, and the write ban', () => {
  const zh = buildGeneratorPrompt({ goal: '一周上线', generationId: 'g1', parsed: { title: '上线', budgetMinPerDay: 360 } })
  for (const action of ['gen_start', 'gen_fact', 'gen_ask', 'gen_ready', 'gen_draft', 'gen_commit']) assert.ok(zh.includes(action), action)
  assert.ok(zh.includes('一周上线'))
  assert.ok(zh.includes('g1'))
  assert.ok(zh.includes('budget=360 min/day'))
  assert.ok(zh.includes('不要调用 add_plan 或 add'))
  // The loop: decide after every research round, research again with the answers, stop asking at the cap.
  assert.ok(zh.includes('每轮调研结束后判断一次'))
  assert.ok(zh.includes('回到第 2 步带着这些答案再调研一轮'))
  assert.ok(zh.includes('决策最多 3 轮'))
  assert.ok(zh.includes('ASK_LIMIT'))
  const en = buildGeneratorPrompt({ goal: 'launch', generationId: 'g2', parsed: {}, language: 'en' })
  assert.ok(en.includes('Never call add_plan or add'))
  assert.ok(en.includes('gen_ready'))
  assert.ok(en.includes('Decide after every research round'))
  assert.throws(() => buildGeneratorPrompt({ goal: '', generationId: 'g' }), /goal is required/)
  assert.throws(() => buildGeneratorPrompt({ goal: 'x', generationId: '' }), /generationId is required/)
  assert.ok(buildAnswerPrompt([{ text: 'Market?', label: 'dshmarket' }, { text: 'Time?', label: 'full-time', defaulted: true }]).includes('Market? → dshmarket'))
  assert.ok(buildAnswerPrompt([{ text: 'Q', label: 'A', defaulted: true }], 'en').includes('recommended default'))
  // Without a progress the answer prompt is unchanged; with one it names the round and sends the agent back to research.
  const bare = buildAnswerPrompt([{ text: 'Q', label: 'A' }])
  assert.ok(!bare.includes('轮决策'))
  assert.ok(bare.includes('再调研一轮') && bare.includes('gen_ready'))
  const round2 = buildAnswerPrompt([{ text: 'Q', label: 'A' }], 'zh', { round: 2, maxRounds: 3 })
  assert.ok(round2.includes('（第 2 轮决策，最多 3 轮）'))
  assert.ok(round2.includes('最后一轮回答后必须起草'))
  assert.ok(buildAnswerPrompt([{ text: 'Q', label: 'A' }], 'en', { round: 3, maxRounds: 3 }).includes('(decision round 3 of 3)'))
  assert.ok(buildCancelPrompt().includes('取消'))
  const skip = buildSkipResearchPrompt('en', { maxRounds: 3 })
  assert.ok(skip.includes('gen_draft') && skip.includes('gen_ready') && skip.includes('at most 3 decision rounds'))
  assert.ok(buildSkipResearchPrompt().includes('gen_ask'))
})

test('session events fold into activity entries and unrelated events fold to nothing', () => {
  const t0 = 1700000000000
  const step = activityOfEvent({ type: 'step/start', seq: 1, time: t0, data: { turn: 1, step: 1 } })
  assert.deepEqual(step, { kind: 'think' })
  const call = activityOfEvent({ type: 'tool/call', seq: 2, time: t0, data: { turn: 1, step: 1, callId: 'c1', name: 'read_file', arguments: JSON.stringify({ path: 'D:\\work\\docs\\guide\\README.md' }) } })
  assert.deepEqual(call, { kind: 'tool', name: 'read_file', callId: 'c1', hint: 'guide/README.md' })
  const plan = activityOfEvent({ type: 'tool/call', seq: 3, time: t0, data: { callId: 'c2', name: 'plan', arguments: '{"action":"list","unused":1}' } })
  assert.equal(plan.hint, 'list')
  assert.equal(toolActivityHint('not json'), '')
  assert.equal(toolActivityHint('{"count":3}'), '')
  const result = activityOfEvent({ type: 'tool/result', seq: 4, time: t0, data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'c1', isError: true, content: [] } } })
  assert.deepEqual(result, { kind: 'tool', name: '', callId: 'c1', done: true, error: true })
  const say = activityOfEvent({ type: 'assistant/message', seq: 5, time: t0, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'tool-call' }, { type: 'text', text: ' 先看\n现有计划。 ' }] }, stream: [] } })
  assert.deepEqual(say, { kind: 'say', text: '先看 现有计划。' })
  assert.equal(activityOfEvent({ type: 'assistant/message', seq: 6, time: t0, data: { message: { content: [{ type: 'text', text: '   ' }] } } }), null)
  assert.deepEqual(activityOfEvent({ type: 'turn/end', seq: 7, time: t0, data: { turn: 1, reason: 'completed' } }), { kind: 'turn-end', reason: 'completed' })
  for (const type of ['request/header', 'user/message', 'system/message', 'tool/ptc-dispatch', 'session/title']) {
    assert.equal(activityOfEvent({ type, seq: 8, time: t0, data: {} }), null, type)
  }
  assert.equal(activityOfEvent(null), null)
  assert.equal(activityOfEvent({ type: 'tool/call', seq: 9, time: t0, data: { name: '' } }), null)
})

test('live stream frames count the answer being composed and reach the store at a bounded rate', () => {
  assert.equal(streamFrameChars({ type: 'start', attemptId: 'a', revision: 1, turn: 1, step: 1 }), 0)
  assert.equal(streamFrameChars({ type: 'chunk', chunk: { type: 'text-delta', index: 0, text: 'abc' } }), 3)
  assert.equal(streamFrameChars({ type: 'chunk', chunk: { type: 'tool-call-delta', index: 0, id: 'c', argumentsDelta: '{"steps":[' } }), 10)
  assert.equal(streamFrameChars({ type: 'chunk', chunk: { type: 'usage', usage: {} } }), 0)
  assert.equal(streamFrameChars(null), 0)
  // A fake store records every write with its character count.
  const writes = []
  let time = 1000
  const store = { recordGenerationStream: (sessionId, chars) => { if (sessionId !== 'sess-1') return false; writes.push([time, chars]); return true } }
  const onStream = createStreamCounter(store, () => time, 1000)
  onStream('other', { type: 'start' })
  onStream('sess-1', { type: 'start' })
  assert.deepEqual(writes, [[1000, 0]])
  // Frames within the interval add up without a write; the interval flushes.
  for (let i = 0; i < 5; i++) onStream('sess-1', { type: 'chunk', chunk: { type: 'tool-call-delta', argumentsDelta: '12345' } })
  assert.equal(writes.length, 1)
  time = 2500
  onStream('sess-1', { type: 'chunk', chunk: { type: 'tool-call-delta', argumentsDelta: '12345' } })
  assert.deepEqual(writes[1], [2500, 30])
  // A large jump is written at once; the end frame flushes the final count.
  time = 2600
  onStream('sess-1', { type: 'chunk', chunk: { type: 'text-delta', text: 'x'.repeat(500) } })
  assert.deepEqual(writes[2], [2600, 530])
  onStream('sess-1', { type: 'end', index: 9 })
  assert.deepEqual(writes[3], [2600, 530])
  // A refused write (the generation ended) stops the tracking.
  const ended = createStreamCounter({ recordGenerationStream: () => false }, () => time, 1000)
  ended('sess-1', { type: 'start' })
  ended('sess-1', { type: 'chunk', chunk: { type: 'text-delta', text: 'abc' } })
  time = 5000
  ended('sess-1', { type: 'end' })
  // Chunks of an untracked session are ignored.
  onStream('unknown', { type: 'chunk', chunk: { type: 'text-delta', text: 'abc' } })
  assert.equal(writes.length, 4)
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
  assert.equal(asked.generation.round, 1)
  assert.ok(asked.message.includes('End your turn'))
  assert.ok(asked.message.includes('decision round 1 of 3'))
  // The agent cannot commit before the user approves, nor draft a malformed plan.
  await assert.rejects(() => tool.execute({ action: 'gen_draft', generationId: record.id, draft: { steps: [] } }), /at least one step/)
  await assert.rejects(() => tool.execute({ action: 'gen_commit', generationId: record.id }), /STATE_CONFLICT|NOT_CONFIRMED/)
  // gen_ready while the questions wait is a conflict: the agent's turn should have ended.
  await assert.rejects(() => tool.execute({ action: 'gen_ready', generationId: record.id }), /STATE_CONFLICT.*only a researching/)
  store.answerGeneration(record.id, {})
  // The research is complete: gen_ready moves the panel to its drafting step before the long gen_draft call.
  const ready = await tool.execute({ action: 'gen_ready', generationId: record.id })
  assert.equal(ready.generation.status, 'drafting')
  assert.equal(ready.generation.round, 1)
  assert.ok(ready.message.includes('do not ask again'))
  assert.equal(store.findGeneration(record.id).status, 'drafting')
  // The draft is scheduled against the wall clock (today's capacity ends at
  // 22:00), so pin the moment: at 10:00 both steps fit into today.
  const realNow = Date.now
  const pinned = new Date()
  pinned.setHours(10, 0, 0, 0)
  Date.now = () => pinned.getTime()
  let drafted
  try {
    drafted = await tool.execute({
      action: 'gen_draft',
      generationId: record.id,
      draft: {
        title: 'Launch',
        steps: [{ text: 'Prepare', estimateMin: 60, priority: 'q1' }, { text: 'Publish', estimateMin: 60, dependsOn: ['s1'] }],
        risks: [{ text: 'registry', fallback: 'tgz' }],
        dod: ['installed'],
      },
    })
  } finally {
    Date.now = realNow
  }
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

test('the gen_* actions loop research and decision until the agent declares the research complete', async () => {
  const { dir, store, tool } = fresh()
  const record = store.createGeneration('两周备考', {})
  await tool.execute({ action: 'gen_start', generationId: record.id })
  assert.ok((await tool.execute({ action: 'gen_fact', generationId: record.id, fact: '86 tests pass', kind: 'ok' })).message.includes('1 so far'))
  // Round 1.
  const first = await tool.execute({
    action: 'gen_ask', generationId: record.id,
    questions: [{ id: 'level', text: 'Level?', options: [{ id: 'a', label: 'B1' }, { id: 'b', label: 'B2', recommended: true }] }],
  })
  assert.equal(first.generation.round, 1)
  assert.equal(store.findGeneration(record.id).status, 'asking')
  // A second gen_ask in the same round is a conflict that leaves the record untouched.
  await assert.rejects(() => tool.execute({ action: 'gen_ask', generationId: record.id, questions: [{ text: 'Again?', options: [{ label: 'a' }, { label: 'b' }] }] }), /STATE_CONFLICT.*cannot move to asking/)
  assert.equal(store.findGeneration(record.id).askRound, 1)
  assert.equal(store.findGeneration(record.id).questions[0].id, 'level')
  // The answers return the record to research for the next round.
  store.answerGeneration(record.id, { level: 'a' })
  assert.equal(store.findGeneration(record.id).status, 'researching')
  await tool.execute({ action: 'gen_fact', generationId: record.id, fact: 'B1 vocabulary list found', kind: 'ok' })
  // Round 2 replaces the questions, folds round 1's pick, and tells the agent what comes next.
  const second = await tool.execute({
    action: 'gen_ask', generationId: record.id,
    questions: [{ id: 'hours', text: 'Hours?', options: [{ id: 'h1', label: '1h', recommended: true }, { id: 'h2', label: '2h' }] }],
  })
  assert.equal(second.generation.round, 2)
  assert.ok(second.message.includes('research again with them'))
  assert.deepEqual(store.findGeneration(record.id).decisions, [{ text: 'Level?', label: 'B1' }])
  store.answerGeneration(record.id, { hours: 'h2' })
  // Round 3 is the last; a fourth gen_ask is refused with ASK_LIMIT and the record stays researchable.
  await tool.execute({
    action: 'gen_ask', generationId: record.id,
    questions: [{ id: 'mode', text: 'Mode?', options: [{ id: 'm1', label: 'Mock', recommended: true }, { id: 'm2', label: 'Real' }] }],
  })
  assert.equal(store.findGeneration(record.id).askRound, 3)
  store.answerGeneration(record.id, { mode: 'm1' })
  await assert.rejects(() => tool.execute({ action: 'gen_ask', generationId: record.id, questions: [{ text: 'More?', options: [{ label: 'a' }, { label: 'b' }] }] }), /ASK_LIMIT/)
  assert.equal(store.findGeneration(record.id).status, 'researching')
  assert.deepEqual(store.findGeneration(record.id).decisions.map((pick) => pick.label), ['B1', '2h'])
  // The only way on is gen_ready, then gen_draft from the drafting step.
  await tool.execute({ action: 'gen_ready', generationId: record.id })
  const realNow = Date.now
  const pinned = new Date()
  pinned.setHours(10, 0, 0, 0)
  Date.now = () => pinned.getTime()
  let drafted
  try {
    drafted = await tool.execute({ action: 'gen_draft', generationId: record.id, draft: { title: '备考', steps: [{ text: 'Read', estimateMin: 60 }, { text: 'Listen', estimateMin: 60 }] } })
  } finally {
    Date.now = realNow
  }
  assert.equal(drafted.generation.status, 'preview')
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
  // The follow-up sends the agent back to research with the round and the cap named.
  assert.ok(sent.some((text) => text.includes('（第 1 轮决策，最多 3 轮）') && text.includes('gen_ready')))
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

test('a launch failure is recorded, and manual mode hands every follow-up prompt to the panel', async () => {
  const { dir, store } = fresh()
  const tool = planToolDefinition(store, {})
  // The launcher throws the way the real controller does when misused: the
  // record keeps the reason, turns manual, and still returns the opening prompt.
  const failing = { launch: async () => { throw new TypeError("Cannot read properties of undefined (reading 'throwIfAborted')") } }
  const created = await (await post(store, failing, { action: 'generation.create', goal: '一个月内完成英语基本听说' })).json()
  const id = created.generation.id
  const started = await (await post(store, failing, { action: 'generation.start', id, cwd: 'D:\\todo' })).json()
  assert.equal(started.generation.status, 'researching')
  assert.equal(started.generation.mode, 'manual')
  assert.equal(started.generation.sessionId, undefined)
  assert.equal(started.generation.launchError, "Cannot read properties of undefined (reading 'throwIfAborted')")
  assert.ok(started.prompt.includes(id))
  // The reason survives a reload, and the launcher saw the requested directory.
  const reloaded = createStore(path.join(dir, 'plans.json'), path.join(dir, 'no-legacy.json'))
  assert.equal(reloaded.findGeneration(id).launchError, "Cannot read properties of undefined (reading 'throwIfAborted')")
  const located = []
  const locatedDeps = { launch: async (_prompt, meta) => { located.push(meta); return undefined }, send: async () => {} }
  const second = await (await post(store, locatedDeps, { action: 'generation.create', goal: '另一个目标' })).json()
  const secondStarted = await (await post(store, locatedDeps, { action: 'generation.start', id: second.generation.id, workspaceId: 'ws-1' })).json()
  assert.equal(secondStarted.generation.mode, 'manual')
  assert.equal(secondStarted.generation.launchError, undefined)
  assert.deepEqual(located[0], { title: '另一个目标', generationId: second.generation.id, workspaceId: 'ws-1' })
  // The panel's own pasted prompt runs the protocol over the same store...
  await tool.execute({ action: 'gen_start', generationId: id })
  await tool.execute({ action: 'gen_fact', generationId: id, fact: 'f', kind: 'ok' })
  await tool.execute({ action: 'gen_ask', generationId: id, questions: [{ id: 'level', text: 'Q?', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B', recommended: true }] }] })
  // ...the panel answers, and manual mode answers with the follow-up prompt instead of sending it.
  const answered = await (await post(store, {}, { action: 'generation.answer', id, answers: { level: 'a' } })).json()
  assert.equal(answered.generations[0].status, 'researching')
  assert.ok(answered.prompt.includes('Q? → A'))
  // The same prompt is available again later, by stage; skip has its own.
  const again = await (await post(store, {}, { action: 'generation.prompt', id, stage: 'answers' })).json()
  assert.equal(again.prompt, answered.prompt)
  const skipped = await (await post(store, {}, { action: 'generation.skipResearch', id })).json()
  assert.ok(skipped.prompt.includes('跳过'))
  const skipPrompt = await (await post(store, {}, { action: 'generation.prompt', id, stage: 'skip' })).json()
  assert.equal(skipPrompt.prompt, skipped.prompt)
  const opening = await (await post(store, {}, { action: 'generation.prompt', id })).json()
  assert.ok(opening.prompt.includes(id) && !opening.prompt.includes('Q? → A'))
  // A record that never heard from a conversation has no skip prompt to give.
  const freshPrompt = await (await post(store, {}, { action: 'generation.prompt', id: second.generation.id, stage: 'skip' })).json()
  assert.ok(freshPrompt.prompt.includes(second.generation.id))
  // A manual record waits a day for its human; a session record still times out in ten minutes.
  const tenMinutes = 10 * 60 * 1000
  store.findGeneration(id).updatedAt = Date.now() - tenMinutes - 1000
  assert.equal(store.expireStaleGenerations(tenMinutes), false)
  assert.equal(store.findGeneration(id).status, 'researching')
  store.findGeneration(second.generation.id).mode = 'session'
  store.findGeneration(second.generation.id).updatedAt = Date.now() - tenMinutes - 1000
  assert.equal(store.expireStaleGenerations(tenMinutes), true)
  assert.equal(store.findGeneration(second.generation.id).status, 'failed')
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
  // Opening prompt, then one follow-up per answered decision round.
  assert.equal(result.prompts, 3)
  assert.equal(result.plan, 'Smoke')
  assert.equal(result.todos, 2)
  assert.equal(result.status, 'committed')
  assert.equal(result.done, true)
  // The loop ran through the real wiring: two decision rounds, the first folded into the decisions, gen_ready before the draft.
  assert.equal(result.loopOk, true, 'loop: ' + JSON.stringify({ rounds: result.rounds }))
  assert.deepEqual(result.rounds, [1, 2])
  // The committed conversation events reached the record as a trail of three.
  assert.equal(result.activityOk, true, 'trail: ' + JSON.stringify(result.trail))
  assert.deepEqual(result.trail, ['think', 'tool:done', 'say'])
})
