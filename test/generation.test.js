/**
 * Plan-generator tests (store half): the generation record lifecycle and
 * state machine, the pure draft scheduler, and the one-write commit.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createStore, scheduleDraft, applyDraftEdits, sanitizeDraft, GENERATION_TRANSITIONS, MAX_ASK_ROUNDS, generationAnswers } from '../store.js'

/** A fresh store in its own temp directory. */
function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-assistant-gen-'))
  return { dir, store: createStore(path.join(dir, 'plans.json'), path.join(dir, 'no-legacy.json')) }
}

/** Local 09:00 on the day of `ms`. */
function at9(ms) {
  const date = new Date(ms)
  date.setHours(9, 0, 0, 0)
  return date.getTime()
}

/** A step fixture with a stable id. */
function step(id, estimateMin, extra) {
  return { id, text: 'Step ' + id, estimateMin, ...(extra !== undefined ? extra : {}) }
}

test('scheduleDraft respects the daily budget and starts today only when enough is left', () => {
  // 10:00 today with a 7h budget: two 3h blocks fit today (180 + 10 + 180 + 10 = 380 ≤ 420), a third spills to tomorrow.
  const now = at9(Date.now()) + 60 * 60000
  const result = scheduleDraft([step('a', 180), step('b', 180), step('c', 120)], { budgetMinPerDay: 420 }, now)
  assert.equal(result.blocks.length, 3)
  assert.equal(result.days, 2)
  assert.equal(result.blocks[0].start, now + 15 * 60000)
  assert.equal(result.blocks[0].due, result.blocks[0].start + 180 * 60000)
  // The second block follows the first after the ten-minute gap.
  assert.equal(result.blocks[1].start, result.blocks[0].due + 10 * 60000)
  // The third block starts at 09:00 tomorrow: 380 + 120 + 10 > 420.
  const tomorrow = new Date(result.blocks[2].start)
  assert.equal(tomorrow.getHours(), 9)
  assert.ok(result.blocks[2].start > result.blocks[1].due)
  // A 6h budget cannot hold two 3h blocks in one day (380 > 360).
  const tight = scheduleDraft([step('a', 180), step('b', 180)], { budgetMinPerDay: 360 }, now)
  assert.equal(tight.days, 2)
  // 21:50 today: under 30 minutes remain before 22:00, so everything starts tomorrow at nine.
  const late = new Date()
  late.setHours(21, 50, 0, 0)
  const lateResult = scheduleDraft([step('a', 60)], {}, late.getTime())
  assert.equal(new Date(lateResult.blocks[0].start).getHours(), 9)
  assert.ok(lateResult.blocks[0].start > late.getTime())
})

test('scheduleDraft orders by dependsOn and reports the buffer against the deadline', () => {
  const now = at9(Date.now())
  const steps = [step('second', 60, { dependsOn: ['first'] }), step('first', 60)]
  const deadline = new Date(now)
  deadline.setDate(deadline.getDate() + 5)
  deadline.setHours(23, 59, 59, 0)
  const result = scheduleDraft(steps, { budgetMinPerDay: 480, deadline: deadline.getTime() }, now)
  assert.deepEqual(result.blocks.map((block) => block.id), ['first', 'second'])
  assert.equal(result.days, 1)
  assert.equal(result.bufferDays, 5)
  assert.equal(result.over, false)
  const rushed = scheduleDraft([step('a', 480), step('b', 480)], { budgetMinPerDay: 240, deadline: now + 24 * 3600 * 1000 }, now)
  assert.equal(rushed.over, true)
  assert.equal(rushed.bufferDays, 0)
  // A dependency cycle keeps input order instead of hanging.
  const cyclic = scheduleDraft([step('x', 60, { dependsOn: ['y'] }), step('y', 60, { dependsOn: ['x'] })], {}, now)
  assert.deepEqual(cyclic.blocks.map((block) => block.id), ['x', 'y'])
})

test('sanitizeDraft bounds steps, enforces one text per step, and drops dangling dependencies', () => {
  const draft = sanitizeDraft({
    title: 'Launch',
    steps: [
      { text: 'a', estimateMin: 5, dependsOn: ['ghost', 's2'] },
      { id: 's2', text: 'b', estimateMin: 9999, priority: 'q1' },
    ],
    risks: [{ text: 'peer deps', fallback: 'verify' }, { text: '' }],
    dod: ['tests green', ''],
  })
  assert.equal(draft.steps[0].estimateMin, 15)
  assert.equal(draft.steps[1].estimateMin, 480)
  assert.deepEqual(draft.steps[0].dependsOn, ['s2'])
  assert.equal(draft.risks.length, 1)
  assert.deepEqual(draft.dod, ['tests green'])
  assert.throws(() => sanitizeDraft({ steps: [] }), /at least one step/)
  assert.throws(() => sanitizeDraft({ steps: [{ estimateMin: 60 }] }), /needs text/)
})

test('a generation walks the state machine and refuses illegal moves', () => {
  const { dir, store } = fresh()
  const record = store.createGeneration('一周内上线插件', { title: '上线', budgetMinPerDay: 360, deadline: Date.now() + 7 * 86400000 })
  assert.equal(record.status, 'parsing')
  assert.equal(record.parsed.budgetMinPerDay, 360)
  assert.equal(store.activeGeneration()?.id, record.id)
  store.updateGenerationParsed(record.id, { scope: 'release' })
  assert.equal(store.findGeneration(record.id).status, 'parsing')
  assert.equal(store.findGeneration(record.id).parsed.scope, 'release')
  store.transitionGeneration(record.id, 'researching')
  store.addGenerationFact(record.id, '86 tests pass', 'ok')
  store.addGenerationFact(record.id, 'npm not logged in', 'warn')
  store.addGenerationFact(record.id, 'plain', 'bogus')
  assert.deepEqual(store.findGeneration(record.id).facts.map((fact) => fact.kind), ['ok', 'warn', 'info'])
  assert.throws(() => store.transitionGeneration(record.id, 'committed'), /STATE_CONFLICT/)
  assert.throws(() => store.addGenerationFact('missing', 'x'), /no generation/)
  assert.equal(store.snapshot().generations.length, 1)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('questions normalize to exactly one recommended option and answers hand control back', () => {
  const { dir, store } = fresh()
  const record = store.createGeneration('goal', {})
  store.transitionGeneration(record.id, 'researching')
  // A malformed questionnaire is refused while researching; once the record is asking, a second ask in the same round is a conflict instead.
  assert.throws(() => store.setGenerationQuestions(record.id, [{ text: 'q', options: [{ label: 'a' }] }]), /1-5 questions/)
  store.setGenerationQuestions(record.id, [
    { text: 'Market?', options: [{ id: 'a', label: 'dshmarket' }, { id: 'b', label: 'npm only', recommended: true }] },
    { text: 'Time?', options: [{ id: 'c', label: 'full-time' }, { id: 'd', label: 'part-time' }, { id: 'e', label: 'weekend', recommended: true }, { id: 'f', label: 'x' }, { id: 'g', label: 'y' }] },
    { text: 'Broken', options: [{ label: 'only one' }] },
  ])
  const asking = store.findGeneration(record.id)
  assert.equal(asking.status, 'asking')
  assert.equal(asking.questions.length, 2)
  assert.deepEqual(asking.questions[0].options.map((option) => option.recommended), [false, true])
  // No flagged option: the first becomes the recommendation; five options cap at four.
  assert.deepEqual(asking.questions[0].options.map((option) => option.recommended), [false, true])
  // The flagged third option survives the cap; the fifth option is dropped.
  assert.deepEqual(asking.questions[1].options.map((option) => option.id), ['c', 'd', 'e', 'f'])
  assert.deepEqual(asking.questions[1].options.map((option) => option.recommended), [false, false, true, false])
  assert.throws(() => store.setGenerationQuestions(record.id, [{ text: 'q', options: [{ label: 'a' }, { label: 'b' }] }]), /STATE_CONFLICT.*cannot move to asking/)
  assert.equal(store.findGeneration(record.id).questions.length, 2)
  const answered = store.answerGeneration(record.id, { [asking.questions[0].id]: 'a' })
  assert.equal(answered[0].label, 'dshmarket')
  assert.equal(answered[1].defaulted, true)
  assert.equal(store.findGeneration(record.id).status, 'researching')
  // The answer time anchors the drafting step's clock and survives a reload.
  const answeredAt = store.findGeneration(record.id).answeredAt
  assert.equal(typeof answeredAt, 'number')
  const reloaded = createStore(path.join(dir, 'plans.json'), path.join(dir, 'no-legacy.json'))
  assert.equal(reloaded.findGeneration(record.id).answeredAt, answeredAt)
  assert.throws(() => store.answerGeneration(record.id, {}), /not asking/)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('research and decision loop over rounds, fold finished picks, and stop at the round cap', () => {
  const { dir, store } = fresh()
  const record = store.createGeneration('goal', {})
  store.transitionGeneration(record.id, 'researching')
  assert.equal(record.askRound, 0)
  assert.deepEqual(record.decisions, [])
  // Round 1: the questions park the record and count the round.
  store.setGenerationQuestions(record.id, [{ id: 'q1', text: 'Market?', options: [{ id: 'a', label: 'dshmarket' }, { id: 'b', label: 'npm', recommended: true }] }])
  let current = store.findGeneration(record.id)
  assert.equal(current.status, 'asking')
  assert.equal(current.askRound, 1)
  store.answerGeneration(record.id, { q1: 'a' })
  current = store.findGeneration(record.id)
  // The answers hand control back for another research round; the answered
  // round stays on the record as its questions until a new round replaces them.
  assert.equal(current.status, 'researching')
  assert.equal(current.askRound, 1)
  assert.deepEqual(current.decisions, [])
  assert.deepEqual(generationAnswers(current).map((pick) => pick.label), ['dshmarket'])
  store.addGenerationFact(current.id, 'registry account verified', 'ok')
  // Round 2 replaces the questions and folds round 1's pick into the decisions.
  store.setGenerationQuestions(current.id, [{ id: 'q2', text: 'Time?', options: [{ id: 'c', label: 'full-time', recommended: true }, { id: 'd', label: 'nights' }] }])
  current = store.findGeneration(record.id)
  assert.equal(current.askRound, 2)
  assert.deepEqual(current.decisions, [{ text: 'Market?', label: 'dshmarket' }])
  assert.deepEqual(current.questions.map((question) => question.id), ['q2'])
  assert.equal(generationAnswers(current).length, 0)
  store.answerGeneration(record.id, {})
  assert.deepEqual(generationAnswers(store.findGeneration(record.id)).map((pick) => pick.label), ['full-time'])
  // Round 3 is the last allowed; a fourth is refused before anything changes.
  store.setGenerationQuestions(record.id, [{ id: 'q3', text: 'Depth?', options: [{ id: 'e', label: 'deep', recommended: true }, { id: 'f', label: 'wide' }] }])
  current = store.findGeneration(record.id)
  assert.equal(current.askRound, MAX_ASK_ROUNDS)
  assert.deepEqual(current.decisions.map((pick) => pick.label), ['dshmarket', 'full-time'])
  store.answerGeneration(current.id, { q3: 'f' })
  assert.throws(() => store.setGenerationQuestions(current.id, [{ text: 'More?', options: [{ label: 'a' }, { label: 'b' }] }]), /ASK_LIMIT/)
  assert.equal(store.findGeneration(current.id).status, 'researching')
  assert.equal(store.findGeneration(current.id).questions[0].id, 'q3')
  // The cap and the decisions survive a reload.
  const reloaded = createStore(path.join(dir, 'plans.json'), path.join(dir, 'no-legacy.json'))
  const persisted = reloaded.findGeneration(current.id)
  assert.equal(persisted.askRound, MAX_ASK_ROUNDS)
  assert.deepEqual(persisted.decisions.map((pick) => pick.label), ['dshmarket', 'full-time'])
  assert.throws(() => reloaded.setGenerationQuestions(current.id, [{ text: 'More?', options: [{ label: 'a' }, { label: 'b' }] }]), /ASK_LIMIT/)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('gen_ready moves a researching record to drafting, starts its clock, and refuses elsewhere', () => {
  const { dir, store } = fresh()
  const record = store.createGeneration('goal', {})
  store.transitionGeneration(record.id, 'researching')
  const before = Date.now()
  const drafting = store.startGenerationDrafting(record.id)
  assert.equal(drafting.status, 'drafting')
  assert.ok(drafting.draftingAt >= before)
  // A second gen_ready on a drafting record changes nothing, clock included.
  assert.equal(store.startGenerationDrafting(record.id).draftingAt, drafting.draftingAt)
  const reloaded = createStore(path.join(dir, 'plans.json'), path.join(dir, 'no-legacy.json'))
  assert.equal(reloaded.findGeneration(record.id).draftingAt, drafting.draftingAt)
  // Drafting still takes the draft; a preview, an asking, and an ended record cannot begin drafting.
  store.setGenerationDraft(record.id, { title: 'T', steps: [{ text: 'one', estimateMin: 60 }] })
  assert.throws(() => store.startGenerationDrafting(record.id), /STATE_CONFLICT.*only a researching/)
  const other = store.createGeneration('other', {})
  store.transitionGeneration(other.id, 'researching')
  store.setGenerationQuestions(other.id, [{ text: 'Q?', options: [{ label: 'a' }, { label: 'b' }] }])
  assert.throws(() => store.startGenerationDrafting(other.id), /STATE_CONFLICT.*only a researching/)
  store.cancelGeneration(other.id)
  assert.throws(() => store.startGenerationDrafting(other.id), /STATE_CONFLICT.*gen_ready is not allowed/)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a draft schedules into a preview and the commit writes one plan with dated steps', () => {
  const { dir, store } = fresh()
  const now = Date.now()
  const record = store.createGeneration('goal', { budgetMinPerDay: 120 })
  store.transitionGeneration(record.id, 'researching')
  store.setGenerationDraft(record.id, {
    title: 'Launch 1.0',
    deadline: now + 7 * 86400000,
    steps: [
      { id: 's1', text: 'Prepare repo', estimateMin: 60, priority: 'q1', notes: 'commit the pending files', phase: 'prep' },
      { id: 's2', text: 'Publish', estimateMin: 60, phase: 'release' },
      { id: 's3', text: 'Verify', estimateMin: 60 },
    ],
    risks: [{ text: 'registry', fallback: 'tgz' }],
    dod: ['installed'],
  })
  const preview = store.findGeneration(record.id)
  assert.equal(preview.status, 'preview')
  assert.equal(preview.schedule.length, 3)
  // Removing s2 and moving s3 earlier: the commit keeps two steps in start order.
  const moved = { start: preview.schedule[0].start - 3600000, due: preview.schedule[0].start - 1800000 }
  const { plan, todos } = store.commitGeneration(record.id, { removed: ['s2'], time: { s3: moved } })
  assert.equal(plan.title, 'Launch 1.0')
  assert.equal(plan.deadline, now + 7 * 86400000)
  assert.equal(todos.length, 2)
  assert.deepEqual(todos.map((todo) => todo.text), ['Verify', 'Prepare repo'])
  assert.equal(todos[0].start, moved.start)
  assert.equal(todos[1].planId, plan.id)
  assert.equal(todos[1].priority, 'q1')
  assert.equal(todos[1].notes, 'commit the pending files')
  const committed = store.findGeneration(record.id)
  assert.equal(committed.status, 'committed')
  assert.equal(committed.planId, plan.id)
  assert.equal(committed.confirmedByUser, true)
  // A committed record is terminal and refuses further agent writes.
  assert.throws(() => store.addGenerationFact(record.id, 'late'), /STATE_CONFLICT/)
  assert.throws(() => store.commitGeneration(record.id, {}), /STATE_CONFLICT/)
  assert.equal(store.listPlans().length, 1)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('cancel, fail, and stale expiry end a generation and persistence round-trips records', () => {
  const { dir, store } = fresh()
  const first = store.createGeneration('one', {})
  store.transitionGeneration(first.id, 'researching')
  store.cancelGeneration(first.id)
  assert.equal(store.findGeneration(first.id).status, 'cancelled')
  assert.throws(() => store.addGenerationFact(first.id, 'x'), /STATE_CONFLICT/)
  assert.throws(() => store.transitionGeneration(first.id, 'asking'), /STATE_CONFLICT/)
  const second = store.createGeneration('two', {})
  store.failGeneration(second.id, 'model unavailable')
  assert.equal(store.findGeneration(second.id).error, 'model unavailable')
  assert.equal(store.activeGeneration(), undefined)
  const third = store.createGeneration('three', {})
  store.transitionGeneration(third.id, 'researching')
  store.transitionGeneration(third.id, 'drafting')
  assert.equal(store.expireStaleGenerations(60000), false)
  assert.equal(store.expireStaleGenerations(-1000), true)
  assert.equal(store.findGeneration(third.id).status, 'failed')
  // Reload from disk: the records survive with their statuses.
  const reloaded = createStore(path.join(dir, 'plans.json'), path.join(dir, 'no-legacy.json'))
  assert.deepEqual(reloaded.listGenerations().map((record) => record.status), ['failed', 'failed', 'cancelled'])
  // Only the newest twenty records are kept (records created within one
  // millisecond tie on createdAt, so the check is by membership, not order).
  for (let i = 0; i < 25; i++) store.createGeneration('goal ' + i, {})
  const kept = store.listGenerations()
  assert.equal(kept.length, 20)
  assert.ok(kept.some((record) => record.goal === 'goal 24'))
  assert.ok(!kept.some((record) => record.goal === 'goal 4'))
  fs.rmSync(dir, { recursive: true, force: true })
})

test('the activity trail follows the background session, stays bounded, and is not progress', () => {
  const { dir, store } = fresh()
  const record = store.createGeneration('trail', {}, { sessionId: 'sess-1' })
  store.transitionGeneration(record.id, 'researching')
  const updatedAt = store.findGeneration(record.id).updatedAt
  assert.equal(store.recordGenerationActivity('other', { kind: 'think' }), false)
  assert.equal(store.recordGenerationActivity('', { kind: 'think' }), false)
  assert.equal(store.recordGenerationActivity('sess-1', { kind: 'bogus' }), false)
  assert.equal(store.recordGenerationActivity('sess-1', { kind: 'tool', name: 'plan', callId: 'c1', hint: 'list' }), true)
  assert.equal(store.recordGenerationActivity('sess-1', { kind: 'tool', callId: 'c1', done: true }), true)
  // A result completes its call once; an unknown or finished call changes nothing.
  assert.equal(store.recordGenerationActivity('sess-1', { kind: 'tool', callId: 'c1', done: true }), false)
  assert.equal(store.recordGenerationActivity('sess-1', { kind: 'tool', callId: 'missing', done: true }), false)
  const current = store.findGeneration(record.id)
  assert.equal(current.activity.length, 1)
  assert.deepEqual(current.activity[0], { at: current.activity[0].at, kind: 'tool', name: 'plan', callId: 'c1', hint: 'list', done: true })
  // The liveness stamp follows the latest event, here the completing result.
  assert.ok(current.lastActivityAt >= current.activity[0].at)
  // Activity is liveness, not progress: stale expiry measures gen_* reports only.
  assert.equal(current.updatedAt, updatedAt)
  for (let i = 0; i < 15; i++) store.recordGenerationActivity('sess-1', { kind: 'think' })
  const bounded = store.findGeneration(record.id)
  assert.equal(bounded.activity.length, 12)
  assert.equal(bounded.lastActivityAt, bounded.activity[11].at)
  // Reload from disk keeps the bounded trail; a finished record takes no more.
  const reloaded = createStore(path.join(dir, 'plans.json'), path.join(dir, 'no-legacy.json'))
  assert.deepEqual(reloaded.findGeneration(record.id).activity, bounded.activity)
  store.cancelGeneration(record.id)
  assert.equal(store.recordGenerationActivity('sess-1', { kind: 'think' }), false)
  // The live stream: a count lands on the record, a new model call resets it,
  // and the count survives a reload; other sessions and ended records refuse.
  const live = store.createGeneration('stream', {}, { sessionId: 'sess-2' })
  store.transitionGeneration(live.id, 'researching')
  assert.equal(store.recordGenerationStream('other', 10), false)
  assert.equal(store.recordGenerationStream('sess-2', 120), true)
  assert.equal(store.findGeneration(live.id).streamChars, 120)
  store.recordGenerationActivity('sess-2', { kind: 'think' })
  assert.equal(store.findGeneration(live.id).streamChars, 0)
  store.recordGenerationStream('sess-2', 30)
  const streamed = createStore(path.join(dir, 'plans.json'), path.join(dir, 'no-legacy.json'))
  assert.equal(streamed.findGeneration(live.id).streamChars, 30)
  store.cancelGeneration(live.id)
  assert.equal(store.recordGenerationStream('sess-2', 40), false)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('applyDraftEdits orders by the manual order and falls back to start time', () => {
  const draft = sanitizeDraft({ title: 't', steps: [{ id: 'a', text: 'A', estimateMin: 60 }, { id: 'b', text: 'B', estimateMin: 60 }, { id: 'c', text: 'C', estimateMin: 60 }] })
  const schedule = scheduleDraft(draft.steps, { budgetMinPerDay: 480 }, at9(Date.now())).blocks
  const blocks = applyDraftEdits(draft, schedule, { removed: ['b'], order: ['c', 'a'], time: {} })
  assert.deepEqual(blocks.map((block) => block.step.id), ['c', 'a'])
  assert.deepEqual(applyDraftEdits(draft, schedule, undefined).map((block) => block.step.id), ['a', 'b', 'c'])
})

test('every non-terminal status in the transition table can reach cancelled', () => {
  for (const [from, next] of Object.entries(GENERATION_TRANSITIONS)) {
    if (next.length === 0) continue
    assert.ok(next.includes('cancelled'), from + ' cannot be cancelled')
    assert.ok(next.includes('failed'), from + ' cannot fail')
  }
})
