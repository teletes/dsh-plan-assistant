/**
 * Host half tests: the plan tool's paging/filters/bulk/edit/trash/remind
 * actions, the items route's new mutations, the SSE change feed, and a
 * compile check against the REAL dsh-tools DSL (the live registration path).
 * Runs against temp stores; the pure modules import with no stubs.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { planToolDefinition } from '../tool.js'
import { itemsRoute, eventsRoute, statsRoute } from '../routes.js'
import { createStore } from '../store.js'
import { buildReviewPrompt } from '../prompt.js'

const bundleDir = path.resolve(fileURLToPath(new URL('..', import.meta.url)))

/** One fresh store plus the tool over it, in its own temp directory. */
function fresh(deps) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-assistant-host-'))
  const store = createStore(path.join(dir, 'plans.json'), path.join(dir, 'no-legacy.json'))
  return { dir, store, tool: planToolDefinition(store, deps) }
}

/** POST one JSON body through the items route. */
async function post(store, body) {
  const route = itemsRoute(store)
  return await route(new Request('http://localhost/api/plan-assistant/items', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }))
}

/** A far-future due time in the host's timezone, as an ISO string with offset. */
function iso(ms) {
  return new Date(ms).toISOString()
}

test('list pages a long list and names the next offset', async () => {
  const ctx = fresh()
  ctx.store.addTodos(Array.from({ length: 60 }, (_, index) => ({ text: '任务' + index })))
  const first = await ctx.tool.execute({ action: 'list' })
  assert.equal(first.items.length, 50)
  assert.match(first.message, /1-50 of 60/)
  assert.match(first.message, /offset=50/)
  const second = await ctx.tool.execute({ action: 'list', offset: 50 })
  assert.equal(second.items.length, 10)
  assert.match(second.message, /51-60 of 60/)
  const all = await ctx.tool.execute({ action: 'list', limit: 200 })
  assert.equal(all.items.length, 60)
  assert.doesNotMatch(all.message, /offset=/)
  const past = await ctx.tool.execute({ action: 'list', offset: 500 })
  assert.equal(past.items.length, 0)
  assert.match(past.message, /past the end/)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('list filters by status, plan, and due-time range', async () => {
  const ctx = fresh()
  const plan = ctx.store.addPlan('范围计划')
  const now = Date.now()
  ctx.store.addTodos([
    { text: '逾期未完成', due: now - 24 * 3600 * 1000 },
    { text: '已完成', due: now + 3600 * 1000, planId: plan.id },
    { text: '明天', due: now + 24 * 3600 * 1000 },
    { text: '无日期' },
  ])
  ctx.store.setDone(ctx.store.listTodos().find((todo) => todo.text === '已完成').id, true)
  const active = await ctx.tool.execute({ action: 'list', status: 'active' })
  assert.equal(active.items.length, 3)
  const done = await ctx.tool.execute({ action: 'list', status: 'done' })
  assert.equal(done.items.length, 1)
  assert.equal(done.items[0].text, '已完成')
  const overdue = await ctx.tool.execute({ action: 'list', status: 'overdue' })
  assert.equal(overdue.items.length, 1)
  assert.equal(overdue.items[0].text, '逾期未完成')
  const inPlan = await ctx.tool.execute({ action: 'list', planId: plan.id })
  assert.equal(inPlan.items.length, 1)
  const range = await ctx.tool.execute({
    action: 'list',
    from: new Date(now).toISOString(),
    to: new Date(now + 2 * 3600 * 1000).toISOString(),
  })
  assert.equal(range.items.length, 1)
  assert.equal(range.items[0].text, '已完成')
  // A local time without an offset is rejected, not silently host-read.
  await assert.rejects(
    () => ctx.tool.execute({ action: 'list', from: '2026-12-13T12:00:00' }),
    /explicit UTC offset/,
  )
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('add with items[] lands many todos in one call', async () => {
  const ctx = fresh()
  const plan = ctx.store.addPlan('导入计划')
  const result = await ctx.tool.execute({
    action: 'add',
    items: [
      { text: '读第一章', due: iso(1798000000000), planId: plan.id },
      { text: '做练习', start: iso(1798001000000), due: iso(1798002000000), notes: '课后' },
      { text: '复盘' },
    ],
  })
  assert.match(result.message, /Added 3 todos/)
  const todos = ctx.store.listTodos()
  assert.equal(todos.length, 3)
  assert.equal(todos[0].planId, plan.id)
  assert.equal(todos[1].start, 1798001000000)
  assert.equal(todos[1].notes, '课后')
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('edit changes a todo in place and "" clears times and detaches', async () => {
  const ctx = fresh()
  const plan = ctx.store.addPlan('归属')
  const todo = ctx.store.addTodo('原文本', 1798000000000, plan.id, 1797999000000, '备注')
  const edited = await ctx.tool.execute({
    action: 'edit', id: todo.id, text: '新文本', notes: '新备注',
  })
  assert.match(edited.message, /新文本/)
  assert.match(edited.message, /note: 新备注/)
  const cleared = await ctx.tool.execute({
    action: 'edit', id: todo.id, due: '', start: '', notes: '', planId: '',
  })
  const after = ctx.store.listTodos()[0]
  assert.equal(after.text, '新文本')
  assert.equal(after.due, undefined)
  assert.equal(after.start, undefined)
  assert.equal(after.notes, undefined)
  assert.equal(after.planId, undefined)
  assert.equal(after.createdAt, todo.createdAt)
  assert.equal(cleared.items.length, 1)
  await assert.rejects(() => ctx.tool.execute({ action: 'edit', id: todo.id }), /at least one/)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('edit_plan renames and clears deadlines', async () => {
  const ctx = fresh()
  const plan = ctx.store.addPlan('旧标题', 1798000000000)
  const renamed = await ctx.tool.execute({ action: 'edit_plan', id: plan.id, text: '新标题' })
  assert.match(renamed.message, /新标题/)
  const cleared = await ctx.tool.execute({ action: 'edit_plan', id: plan.id, deadline: '' })
  assert.match(cleared.message, /Plan edited/)
  assert.equal(ctx.store.listPlans()[0].deadline, undefined)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('complete, remove, and postpone accept ids[] in bulk', async () => {
  const ctx = fresh()
  const due = new Date(2026, 11, 13, 9, 0).getTime()
  const added = ctx.store.addTodos([
    { text: '批量一', due },
    { text: '批量二', due },
    { text: '批量三' },
  ])
  const ids = added.map((todo) => todo.id)
  const done = await ctx.tool.execute({ action: 'complete', ids })
  assert.match(done.message, /Completed 3 todos/)
  const reopened = await ctx.tool.execute({ action: 'reopen', ids: ids.slice(0, 2) })
  assert.match(reopened.message, /Reopened 2 todos/)
  const postponed = await ctx.tool.execute({ action: 'postpone', ids: ids.slice(0, 2), days: 2 })
  assert.match(postponed.message, /Postponed 2 todos by 2 days/)
  assert.equal(new Date(ctx.store.listTodos()[0].due).getDate(), 15)
  const removed = await ctx.tool.execute({ action: 'remove', ids })
  assert.match(removed.message, /Removed 3 todos/)
  assert.match(removed.message, /restore/)
  assert.equal(ctx.store.listTrash().length, 3)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('trash, restore, and empty_trash round-trip records', async () => {
  const ctx = fresh()
  const todo = ctx.store.addTodo('可恢复')
  await ctx.tool.execute({ action: 'remove', id: todo.id })
  const listed = await ctx.tool.execute({ action: 'trash' })
  assert.match(listed.message, /1 record/)
  assert.match(listed.message, /可恢复/)
  const restored = await ctx.tool.execute({ action: 'restore', id: todo.id })
  assert.match(restored.message, /Restored 1 record/)
  assert.equal(ctx.store.listTodos().length, 1)
  await ctx.tool.execute({ action: 'remove', id: todo.id })
  const emptied = await ctx.tool.execute({ action: 'empty_trash' })
  assert.match(emptied.message, /1 record/)
  assert.equal(ctx.store.listTrash().length, 0)
  await assert.rejects(() => ctx.tool.execute({ action: 'restore', id: 'ghost' }), /no trashed record/)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('complete_plan marks every step and reports the count', async () => {
  const ctx = fresh()
  const plan = ctx.store.addPlan('整计划完成')
  ctx.store.addTodos([
    { text: '步骤一', planId: plan.id },
    { text: '步骤二', planId: plan.id },
  ])
  const result = await ctx.tool.execute({ action: 'complete_plan', id: plan.id })
  assert.match(result.message, /All 2 steps marked done/)
  assert.equal(ctx.store.listPlans()[0].done, true)
  assert.equal(ctx.store.listTodos().every((todo) => todo.done), true)
  const reopened = await ctx.tool.execute({ action: 'reopen_plan', id: plan.id })
  assert.match(reopened.message, /Plan reopened/)
  assert.equal(ctx.store.listPlans()[0].done, false)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('remind writes the rule on a todo, and on every open step of a plan', async () => {
  const ctx = fresh()
  const due = Date.now() + 3600 * 1000
  const todo = ctx.store.addTodo('复习 GC', due)
  // No schedule service in deps: the rule is the store's, not a Host task.
  const tool = planToolDefinition(ctx.store)
  const result = await tool.execute({ action: 'remind', id: todo.id, minutes: 15 })
  assert.equal(ctx.store.listTodos()[0].remind.offsetMin, 15)
  assert.match(result.message, /Reminder set: .*reminder 15 min before/)
  const plan = ctx.store.addPlan('发布计划')
  const s1 = ctx.store.addTodo('步骤一', due, plan.id)
  const s2 = ctx.store.addTodo('步骤二', undefined, plan.id)
  const s3 = ctx.store.addTodo('步骤三', due, plan.id)
  ctx.store.setDone(s3.id, true)
  const onPlan = await tool.execute({ action: 'remind', id: plan.id, minutes: 0 })
  assert.match(onPlan.message, /Reminder set on 1 open step of "发布计划" \(at due\); 1 without a time were left alone/)
  assert.equal(ctx.store.listTodos().find((one) => one.id === s1.id).remind.offsetMin, 0)
  assert.equal(ctx.store.listTodos().find((one) => one.id === s2.id).remind, undefined)
  assert.equal(ctx.store.listTodos().find((one) => one.id === s3.id).remind, undefined)
  const cleared = await tool.execute({ action: 'remind', id: plan.id, clear: true })
  assert.match(cleared.message, /Reminder cleared on 1 open step/)
  assert.equal(ctx.store.listTodos().find((one) => one.id === s1.id).remind, undefined)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('add with a start and no due lands a one-hour block through the tool and the route', async () => {
  const ctx = fresh()
  const start = Date.now() + 3600 * 1000
  const result = await ctx.tool.execute({ action: 'add', text: '晚上7点半提醒我吃饭', start: new Date(start).toISOString() })
  const todo = result.items.find((one) => one.text === '晚上7点半提醒我吃饭')
  assert.equal(todo.start, start)
  assert.equal(todo.due, start + 60 * 60000, 'the store fills the end one hour later')
  assert.match(result.message, /starts .* — due /)
  const response = await post(ctx.store, { action: 'add', text: '路由时点', start })
  assert.equal(response.status, 200)
  assert.equal(ctx.store.listTodos().find((one) => one.text === '路由时点').due, start + 60 * 60000)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('remind refuses bad input, re-arms on reschedule, and add/edit carry the rule', async () => {
  const ctx = fresh()
  const tool = planToolDefinition(ctx.store)
  const todo = ctx.store.addTodo('马上到期', Date.now() + 5 * 60000)
  await tool.execute({ action: 'remind', id: todo.id, minutes: 0 })
  assert.deepEqual(ctx.store.markReminded([{ id: todo.id, kinds: ['due'] }], Date.now()), [todo.id])
  // A reschedule clears the stamp: the reminder re-arms at the new time.
  await tool.execute({ action: 'reschedule', id: todo.id, due: new Date(Date.now() + 3600 * 1000).toISOString() })
  assert.equal(ctx.store.listTodos()[0].remindedAt, undefined)
  assert.equal(ctx.store.listTodos()[0].remind.offsetMin, 0)
  const undated = ctx.store.addTodo('无时间')
  await assert.rejects(() => tool.execute({ action: 'remind', id: undated.id }), /no due or start time/)
  await assert.rejects(() => tool.execute({ action: 'remind', id: 'ghost' }), /no todo or plan/)
  await assert.rejects(() => tool.execute({ action: 'remind', id: todo.id, minutes: 99999 }), /between 0 and/)
  const done = ctx.store.addTodo('已完成', Date.now() + 3600 * 1000)
  ctx.store.setDone(done.id, true)
  await assert.rejects(() => tool.execute({ action: 'remind', id: done.id }), /is done/)
  const empty = ctx.store.addPlan('空计划')
  await assert.rejects(() => tool.execute({ action: 'remind', id: empty.id }), /no open steps/)
  const added = await tool.execute({ action: 'add', text: '带提醒', due: new Date(Date.now() + 7200 * 1000).toISOString(), remind: { offsetMin: 30 } })
  const carried = added.items.find((one) => one.text === '带提醒')
  assert.equal(carried.remind.offsetMin, 30)
  assert.match(added.message, /reminder 30 min before/)
  await tool.execute({ action: 'edit', id: carried.id, remind: { offsetMin: 60 } })
  assert.equal(ctx.store.listTodos().find((one) => one.id === carried.id).remind.offsetMin, 60)
  // The anchor is part of the rule: at: start | due | both, refused otherwise.
  await tool.execute({ action: 'edit', id: carried.id, remind: { offsetMin: 60, at: 'both' } })
  assert.equal(ctx.store.listTodos().find((one) => one.id === carried.id).remind.at, 'both')
  await assert.rejects(() => tool.execute({ action: 'edit', id: carried.id, remind: { offsetMin: 60, at: 'noon' } }), /at\?: start \| due \| both/)
  await tool.execute({ action: 'remind', id: carried.id, minutes: 10, at: 'start' })
  assert.deepEqual(ctx.store.listTodos().find((one) => one.id === carried.id).remind, { offsetMin: 10, at: 'start' })
  await assert.rejects(() => tool.execute({ action: 'remind', id: carried.id, at: 'noon' }), /start, due, or both/)
  assert.match((await tool.execute({ action: 'list' })).message, /reminder 10 min before start/)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('the remind and snooze routes write the rule and the stamp', async () => {
  const ctx = fresh()
  const todo = ctx.store.addTodo('路由提醒', Date.now() + 3600 * 1000)
  let response = await post(ctx.store, { action: 'remind', id: todo.id, offsetMin: 30 })
  assert.equal(response.status, 200)
  assert.equal(ctx.store.listTodos()[0].remind.offsetMin, 30)
  response = await post(ctx.store, { action: 'remind', id: todo.id, offsetMin: 30, at: 'both' })
  assert.equal(response.status, 200)
  assert.deepEqual(ctx.store.listTodos()[0].remind, { offsetMin: 30, at: 'both' })
  response = await post(ctx.store, { action: 'snooze', id: todo.id, minutes: 5 })
  assert.equal(response.status, 200)
  const snoozed = ctx.store.listTodos()[0].snoozeUntil
  assert.ok(snoozed > Date.now() + 4 * 60000 && snoozed <= Date.now() + 5 * 60000)
  response = await post(ctx.store, { action: 'remind', id: todo.id, offsetMin: null })
  assert.equal(response.status, 200)
  assert.equal(ctx.store.listTodos()[0].remind, undefined)
  assert.equal(ctx.store.listTodos()[0].snoozeUntil, undefined)
  assert.equal((await post(ctx.store, { action: 'snooze', id: 'ghost' })).status, 404)
  // The "推迟 N 分钟" route moves start and due together and re-arms.
  const before = ctx.store.listTodos()[0].due
  response = await post(ctx.store, { action: 'shift', id: todo.id, minutes: 10 })
  assert.equal(response.status, 200)
  assert.equal(ctx.store.listTodos()[0].due, before + 10 * 60000)
  assert.equal(ctx.store.listTodos()[0].snoozeUntil, undefined, 'a shift clears a pending snooze')
  assert.equal(ctx.store.listTodos()[0].reminded, undefined)
  assert.equal((await post(ctx.store, { action: 'shift', id: 'ghost', minutes: 10 })).status, 404)
  assert.equal((await post(ctx.store, { action: 'remind', id: 'ghost', offsetMin: 10 })).status, 404)
  // edit carries remind as an object and clears it with null.
  response = await post(ctx.store, { action: 'edit', id: todo.id, remind: { offsetMin: 60 } })
  assert.equal(response.status, 200)
  assert.equal(ctx.store.listTodos()[0].remind.offsetMin, 60)
  response = await post(ctx.store, { action: 'edit', id: todo.id, remind: null })
  assert.equal(ctx.store.listTodos()[0].remind, undefined)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('the items route edits, restores, and reports the trash', async () => {
  const ctx = fresh()
  const plan = ctx.store.addPlan('路由计划')
  const todo = ctx.store.addTodo('路由待办', 1000, plan.id, 500, '备注')
  const added = await post(ctx.store, { action: 'add', text: '新增', due: 2000, start: 1500, notes: 'n' })
  assert.equal(added.status, 200)
  assert.equal((await added.json()).todos.length, 2)
  const edited = await post(ctx.store, { action: 'edit', id: todo.id, due: null, start: null, notes: '', planId: '' })
  assert.equal(edited.status, 200)
  const after = (await post(ctx.store, { action: 'toggle', id: todo.id }).then((response) => response.json())).todos[0]
  assert.equal(after.due, undefined)
  assert.equal(after.start, undefined)
  assert.equal(after.notes, undefined)
  assert.equal(after.planId, undefined)
  const renamed = await post(ctx.store, { action: 'editPlan', id: plan.id, title: '改名计划' })
  assert.equal(renamed.status, 200)
  assert.equal(ctx.store.listPlans()[0].title, '改名计划')
  await post(ctx.store, { action: 'remove', id: todo.id })
  const restored = await post(ctx.store, { action: 'restore', id: todo.id })
  assert.equal(restored.status, 200)
  assert.equal(ctx.store.listTodos().length, 2)
  const get = await itemsRoute(ctx.store)(new Request('http://localhost/api/plan-assistant/items'))
  const body = await get.json()
  assert.equal(Array.isArray(body.trash), true)
  assert.equal(body.trash.length, 0)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('togglePlan on a step-owning plan completes every step', async () => {
  const ctx = fresh()
  const plan = ctx.store.addPlan('全选计划')
  ctx.store.addTodos([
    { text: '甲', planId: plan.id },
    { text: '乙', planId: plan.id },
  ])
  const response = await post(ctx.store, { action: 'togglePlan', id: plan.id })
  assert.equal(response.status, 200)
  assert.equal(ctx.store.listPlans()[0].done, true)
  assert.equal(ctx.store.listTodos().every((todo) => todo.done), true)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('removePlan cascades through the route and the tool, and the tool reports both modes', async () => {
  const ctx = fresh()
  const plan = ctx.store.addPlan('连坐计划')
  ctx.store.addTodo('甲', undefined, plan.id)
  ctx.store.addTodo('乙', undefined, plan.id)
  const response = await post(ctx.store, { action: 'removePlan', id: plan.id, cascade: true })
  assert.equal(response.status, 200)
  assert.equal(ctx.store.listPlans().length, 0)
  assert.equal(ctx.store.listTodos().length, 0)
  assert.equal(ctx.store.listTrash().length, 3)
  assert.equal(ctx.store.listTrash()[0].kind, 'plan')
  // Restoring the plan first keeps the steps attached.
  ctx.store.restore(plan.id)
  ctx.store.restore(ctx.store.listTrash()[0].record.id)
  ctx.store.restore(ctx.store.listTrash()[0].record.id)
  assert.equal(ctx.store.listTodos().length, 2)
  assert.equal(ctx.store.listTodos().every((todo) => todo.planId === plan.id), true)
  // The tool's default still detaches; cascade trashes instead.
  const keep = ctx.store.addPlan('保留步骤')
  const step = ctx.store.addTodo('留下的', undefined, keep.id)
  const detached = await ctx.tool.execute({ action: 'remove_plan', id: keep.id })
  assert.match(detached.message, /became standalone/)
  assert.equal(ctx.store.listTodos().find((todo) => todo.id === step.id).planId, undefined)
  const all = await ctx.tool.execute({ action: 'remove_plan', id: plan.id, cascade: true })
  assert.match(all.message, /and its 2 todos to the trash/)
  assert.equal(ctx.store.listTodos().length, 1)
  assert.equal(ctx.store.listTrash().filter((entry) => entry.kind === 'todo').length, 2)
  const missing = await post(ctx.store, { action: 'removePlan', id: 'nope', cascade: true })
  assert.equal(missing.status, 404)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('the postpone route shifts start and due together', async () => {
  const ctx = fresh()
  const due = new Date(2026, 11, 13, 20, 55).getTime()
  const start = due - 10 * 60000
  const todo = ctx.store.addTodo('时间块', due, undefined, start)
  const response = await post(ctx.store, { action: 'postpone', id: todo.id, days: 1 })
  assert.equal(response.status, 200)
  const after = ctx.store.listTodos()[0]
  assert.equal(new Date(after.due).getDate(), 14)
  assert.equal(new Date(after.due).getHours(), 20)
  assert.equal(new Date(after.due).getMinutes(), 55)
  assert.equal(new Date(after.start).getDate(), 14)
  assert.equal(new Date(after.start).getHours(), 20)
  assert.equal(new Date(after.start).getMinutes(), 45)
  const missing = await post(ctx.store, { action: 'postpone', id: 'ghost' })
  assert.equal(missing.status, 404)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('the events route streams revisions and ends on abort', async () => {
  const ctx = fresh()
  const route = eventsRoute(ctx.store)
  const controller = new AbortController()
  const response = await route(new Request('http://localhost/api/plan-assistant/events', {
    signal: controller.signal,
  }))
  assert.equal(response.status, 200)
  assert.ok(response.headers.get('content-type').startsWith('text/event-stream'))
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  /** Accumulate frames until one matches; chunk boundaries are arbitrary. */
  async function readUntil(pattern) {
    const deadline = Date.now() + 5000
    while (!pattern.test(text)) {
      if (Date.now() > deadline) {
        throw new Error('timed out waiting for ' + String(pattern) + ' in ' + JSON.stringify(text))
      }
      const chunk = await Promise.race([
        reader.read(),
        new Promise((resolve) => { setTimeout(() => resolve({ done: true }), deadline - Date.now()) }),
      ])
      if (chunk.done) throw new Error('stream ended early; got ' + JSON.stringify(text))
      text += decoder.decode(chunk.value, { stream: true })
    }
  }
  try {
    await readUntil(/retry: 3000/)
    await readUntil(/data: \{"rev":0\}/)
    ctx.store.addTodo('推送测试')
    await readUntil(/data: \{"rev":1\}/)
    controller.abort()
    // Buffered frames may flush first; keep reading until the close lands.
    let tail
    do {
      tail = await reader.read()
    } while (!tail.done)
    assert.equal(tail.done, true)
  } finally {
    controller.abort()
  }
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('add with repeat lands a recurring todo and list marks it', async () => {
  const ctx = fresh()
  const due = Date.now() + 24 * 3600 * 1000
  const result = await ctx.tool.execute({
    action: 'add', text: '每日单词', due: iso(due), repeat: 'daily until 2099-01-01',
  })
  assert.match(result.message, /↻ daily until 2099-01-01/)
  assert.deepEqual(ctx.store.listTodos()[0].repeat, { freq: 'daily', until: '2099-01-01' })
  const listed = await ctx.tool.execute({ action: 'list' })
  assert.match(listed.message, /↻ daily/)
  // items[] carries repeat too.
  const bulk = await ctx.tool.execute({
    action: 'add',
    items: [
      { text: '晨读', due: iso(Date.now() + 86400000), repeat: 'daily' },
      { text: '周会', due: iso(Date.now() + 86400000), repeat: 'weekly:1' },
    ],
  })
  assert.match(bulk.message, /Added 2 todos/)
  assert.equal(ctx.store.listTodos().filter((todo) => todo.repeat !== undefined).length, 3)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('repeat without an anchor or with a bad rule rejects', async () => {
  const ctx = fresh()
  await assert.rejects(() => ctx.tool.execute({ action: 'add', text: 'x', repeat: 'daily' }), /schedule anchor/)
  const due = iso(Date.now() + 3600 * 1000)
  await assert.rejects(() => ctx.tool.execute({ action: 'add', text: 'x', due, repeat: 'weekly' }), /rule string/)
  await assert.rejects(() => ctx.tool.execute({ action: 'add', text: 'x', due, repeat: 'interval:0' }), /between 1 and 365/)
  await assert.rejects(() => ctx.tool.execute({ action: 'add', text: 'x', due, repeat: 'monthly:32' }), /between 1 and 31/)
  await assert.rejects(() => ctx.tool.execute({ action: 'add', text: 'x', due, repeat: 'daily until 2026-13-40' }), /real calendar date/)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('edit changes and clears the repeat rule', async () => {
  const ctx = fresh()
  const due = Date.now() + 48 * 3600 * 1000
  const todo = ctx.store.addTodo('每日锻炼', due, undefined, undefined, undefined, { freq: 'daily' })
  const changed = await ctx.tool.execute({ action: 'edit', id: todo.id, repeat: 'weekly:1,3,5' })
  assert.match(changed.message, /↻ weekly Mon,Wed,Fri/)
  const cleared = await ctx.tool.execute({ action: 'edit', id: todo.id, repeat: '' })
  assert.equal(ctx.store.listTodos()[0].repeat, undefined)
  assert.match(cleared.message, /Edited:/)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('skip discards one round and reports the next', async () => {
  const ctx = fresh()
  const due = Date.now() + 24 * 3600 * 1000
  const todo = ctx.store.addTodo('每日复盘', due, undefined, undefined, undefined, { freq: 'daily' })
  const result = await ctx.tool.execute({ action: 'skip', id: todo.id })
  assert.match(result.message, /Skipped this round/)
  assert.match(result.message, /Next round/)
  assert.match(result.message, /restore/)
  assert.equal(ctx.store.listTodos().length, 1)
  assert.equal(ctx.store.listTrash().length, 1)
  const plain = ctx.store.addTodo('普通')
  await assert.rejects(() => ctx.tool.execute({ action: 'skip', id: plain.id }), /only recurring/)
  await assert.rejects(() => ctx.tool.execute({ action: 'skip', id: 'ghost' }), /no todo with id/)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('the skip route keeps the series alive', async () => {
  const ctx = fresh()
  const due = Date.now() + 24 * 3600 * 1000
  const todo = ctx.store.addTodo('每日打卡', due, undefined, undefined, undefined, { freq: 'daily' })
  const response = await post(ctx.store, { action: 'skip', id: todo.id })
  assert.equal(response.status, 200)
  assert.equal(ctx.store.listTodos().length, 1)
  const ghost = await post(ctx.store, { action: 'skip', id: 'ghost' })
  assert.equal(ghost.status, 404)
  const plain = ctx.store.addTodo('普通')
  const refused = await post(ctx.store, { action: 'skip', id: plain.id })
  assert.equal(refused.status, 400)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('the add route accepts repeat and items[] in one atomic write', async () => {
  const ctx = fresh()
  const plan = ctx.store.addPlan('路由计划')
  const added = await post(ctx.store, {
    action: 'add', text: '每日打卡', due: 1799000000000, repeat: { freq: 'daily', until: '2099-01-01' },
  })
  assert.equal(added.status, 200)
  assert.deepEqual(ctx.store.listTodos()[0].repeat, { freq: 'daily', until: '2099-01-01' })
  const bulk = await post(ctx.store, {
    action: 'add',
    items: [
      { text: '步骤一', planId: plan.id },
      { text: '步骤二', planId: plan.id, due: 1799000000001, repeat: { freq: 'weekly', weekdays: [1, 5] } },
    ],
  })
  assert.equal(bulk.status, 200)
  const todos = ctx.store.listTodos()
  assert.equal(todos.length, 3)
  assert.equal(todos[1].planId, plan.id)
  assert.deepEqual(todos[2].repeat, { freq: 'weekly', weekdays: [1, 5] })
  // A repeat without a due anchor is refused.
  const refused = await post(ctx.store, { action: 'add', text: '无锚点', repeat: { freq: 'daily' } })
  assert.equal(refused.status, 400)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('the edit route sets and clears the repeat rule', async () => {
  const ctx = fresh()
  const todo = ctx.store.addTodo('循环', 1799000000000, undefined, undefined, undefined, { freq: 'daily' })
  const set = await post(ctx.store, { action: 'edit', id: todo.id, repeat: { freq: 'interval', days: 3 } })
  assert.equal(set.status, 200)
  assert.deepEqual(ctx.store.listTodos()[0].repeat, { freq: 'interval', days: 3 })
  const cleared = await post(ctx.store, { action: 'edit', id: todo.id, repeat: null })
  assert.equal(cleared.status, 200)
  assert.equal(ctx.store.listTodos()[0].repeat, undefined)
  const invalid = await post(ctx.store, { action: 'edit', id: todo.id, repeat: { freq: 'nope' } })
  assert.equal(invalid.status, 400)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('the tool definition compiles under the real dsh-tools DSL', async (t) => {
  // The live registration path compiles the definition with the REAL
  // defineTool; the identity used by the other tests cannot catch schema
  // violations. This probe runs the real SDK from the installed DSH (inside
  // app.asar, readable only through the Electron runtime) and compiles the
  // exact definition the Host registers. Skips when that runtime is absent.
  const exe = process.env.DSH_NODE_EXECUTABLE
  const installDir = process.env.DSH_INSTALL_DIR
  if (exe === undefined || installDir === undefined || !fs.existsSync(exe)) {
    t.skip('the DSH Electron runtime is not available from this test run')
    return
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-assistant-dsl-'))
  const probe = path.join(dir, 'compile-probe.mjs')
  const sdk = pathToFileURL(path.join(path.dirname(installDir), 'dsh-tools', 'lib', 'index.js')).href
  fs.writeFileSync(probe, [
    'const { defineTool } = await import(' + JSON.stringify(sdk) + ')',
    'const { planToolDefinition } = await import(' + JSON.stringify(pathToFileURL(path.join(bundleDir, 'tool.js')).href) + ')',
    'const { createStore } = await import(' + JSON.stringify(pathToFileURL(path.join(bundleDir, 'store.js')).href) + ')',
    'const store = createStore(' + JSON.stringify(path.join(dir, 'plans.json')) + ', ' + JSON.stringify(path.join(dir, 'no-legacy.json')) + ')',
    'const tool = defineTool(planToolDefinition(store))',
    "if (typeof tool.execute !== 'function') throw new Error('defineTool returned no executable tool')",
    "console.log('COMPILE_OK')",
    // The compiled schema must accept a caller-chosen question id on gen_ask:
    // a generator that sends one (as a live run did) must not be refused.
    "const record = store.createGeneration('probe goal', {})",
    "store.transitionGeneration(record.id, 'researching')",
    "const asked = await tool.execute({ action: 'gen_ask', generationId: record.id, questions: [{ id: 'level', text: 'Q?', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B', recommended: true }] }] })",
    "if (store.findGeneration(record.id).questions[0].id !== 'level') throw new Error('gen_ask dropped the question id')",
    "console.log('ASK_OK')",
    '',
  ].join('\n'))
  try {
    const stdout = await new Promise((resolve, reject) => {
      let out = ''
      let err = ''
      const child = spawn(exe, [probe], {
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
    assert.match(stdout, /COMPILE_OK/)
    assert.match(stdout, /ASK_OK/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the items route carries priority and the batch actions write once', async () => {
  const ctx = fresh()
  const now = Date.now()
  const postJson = async (body) => await (await post(ctx.store, body)).json()
  // add carries priority, single and items[].
  const single = await postJson({ action: 'add', text: '单条高', due: now + 3600 * 1000, priority: 'q1' })
  assert.equal(single.todos.find((todo) => todo.text === '单条高').priority, 'q1')
  const many = await postJson({
    action: 'add',
    items: [
      // Legacy v6/v7 levels keep working: they map to quadrants on the way in.
      { text: '批量中', priority: 'medium', due: now + 3600 * 1000 },
      { text: '批量低', priority: 'low', due: now + 2 * 3600 * 1000 },
    ],
  })
  assert.equal(many.todos.find((todo) => todo.text === '批量中').priority, 'q2')
  assert.equal(many.todos.find((todo) => todo.text === '批量低').priority, 'q4')
  // edit sets and clears priority ('' clears).
  const mid = many.todos.find((todo) => todo.text === '批量中').id
  const edited = await postJson({ action: 'edit', id: mid, priority: '' })
  assert.equal(edited.todos.find((todo) => todo.id === mid).priority, undefined)
  // The batch bar's actions act on ids[] in one write each.
  const ids = many.todos.filter((todo) => todo.text.startsWith('批量')).map((todo) => todo.id)
  const done = await postJson({ action: 'complete', ids })
  assert.equal(done.todos.filter((todo) => ids.includes(todo.id) && todo.done).length, 2)
  const reopened = await postJson({ action: 'reopen', ids })
  assert.equal(reopened.todos.filter((todo) => ids.includes(todo.id) && !todo.done).length, 2)
  const before = reopened.todos.find((todo) => todo.id === ids[0]).due
  const shifted = await postJson({ action: 'postponeMany', ids, days: 1 })
  assert.ok(shifted.todos.find((todo) => todo.id === ids[0]).due > before)
  const removed = await postJson({ action: 'removeMany', ids })
  assert.equal(removed.todos.filter((todo) => ids.includes(todo.id)).length, 0)
  assert.equal(removed.trash.filter((entry) => ids.includes(entry.record.id)).length, 2)
  // Unknown ids answer 404, not a silent no-op.
  const missing = await post(ctx.store, { action: 'complete', ids: ['nope'] })
  assert.equal(missing.status, 404)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('the tool add/edit/list carry and filter priority', async () => {
  const ctx = fresh()
  await ctx.tool.execute({ action: 'add', text: '工具一象限', priority: 'q1' })
  await ctx.tool.execute({ action: 'add', text: '工具无' })
  const listed = await ctx.tool.execute({ action: 'list', priority: 'q1' })
  assert.equal(listed.items.length, 1)
  assert.equal(listed.items[0].priority, 'q1')
  assert.match(listed.message, /priority q1 \(important & urgent\)/)
  const id = listed.items[0].id
  const edited = await ctx.tool.execute({ action: 'edit', id, priority: 'q2' })
  assert.equal(edited.items.find((todo) => todo.id === id).priority, 'q2')
  const cleared = await ctx.tool.execute({ action: 'edit', id, priority: '' })
  assert.equal(cleared.items.find((todo) => todo.id === id).priority, undefined)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('the tool carries tags/pinned/order, filters by tag, and postpones negatively', async () => {
  const ctx = fresh()
  await ctx.tool.execute({ action: 'add', text: '通勤听音频', tags: ['通勤', '学习'] })
  await ctx.tool.execute({ action: 'add', text: '普通任务' })
  const byTag = await ctx.tool.execute({ action: 'list', tag: '#通勤' })
  assert.equal(byTag.items.length, 1)
  assert.deepEqual(byTag.items[0].tags, ['通勤', '学习'])
  assert.match(byTag.message, /#通勤 #学习/)
  const id = byTag.items[0].id
  const edited = await ctx.tool.execute({ action: 'edit', id, pinned: true, order: 1 })
  assert.equal(edited.items.find((todo) => todo.id === id).pinned, true)
  assert.match(edited.message, /— pinned/)
  const cleared = await ctx.tool.execute({ action: 'edit', id, tags: [] })
  assert.equal(cleared.items.find((todo) => todo.id === id).tags, undefined)
  // Negative postpone pulls earlier through the tool too.
  const now = Date.now()
  await ctx.tool.execute({ action: 'add', text: '提前项', due: new Date(now + 48 * 3600 * 1000).toISOString() })
  const listed = await ctx.tool.execute({ action: 'list', status: 'active' })
  const early = listed.items.find((todo) => todo.text === '提前项')
  const moved = await ctx.tool.execute({ action: 'postpone', id: early.id, days: -1 })
  assert.match(moved.message, /by -1 day/)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('the items route carries tags/pinned and postpones negatively', async () => {
  const ctx = fresh()
  const now = Date.now()
  const postJson = async (body) => await (await post(ctx.store, body)).json()
  const added = await postJson({ action: 'add', text: '带标签', due: now + 48 * 3600 * 1000, tags: ['#工作', '工作'], priority: 'q1' })
  const id = added.todos.find((todo) => todo.text === '带标签').id
  assert.deepEqual(added.todos.find((todo) => todo.id === id).tags, ['工作'])
  assert.equal(added.todos.find((todo) => todo.id === id).priority, 'q1')
  const pinned = await postJson({ action: 'edit', id, pinned: true, order: 2 })
  assert.equal(pinned.todos.find((todo) => todo.id === id).pinned, true)
  assert.equal(pinned.todos.find((todo) => todo.id === id).order, 2)
  const before = pinned.todos.find((todo) => todo.id === id).due
  const shifted = await postJson({ action: 'postponeMany', ids: [id], days: -2 })
  assert.ok(shifted.todos.find((todo) => todo.id === id).due < before)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('package.json starts without a byte-order mark (the plugin manager JSON.parses it)', () => {
  // Windows PowerShell's `Set-Content -Encoding UTF8` writes a BOM; DSH's
  // plugin manager then fails with "Unexpected token" and the whole bundle
  // disappears from the profile. Guard the manifest and the locale files.
  for (const name of ['package.json', 'locale/en.json', 'locale/zh.json']) {
    const bytes = fs.readFileSync(path.join(bundleDir, name))
    assert.ok(!(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf), name + ' starts with a BOM')
    assert.doesNotThrow(() => JSON.parse(bytes.toString('utf8')), name + ' must parse as JSON')
  }
})

test('the stats action and the stats route serve the same numbers, and today carries the week line', async () => {
  const ctx = fresh()
  const plan = ctx.store.addPlan('统计计划')
  const a = ctx.store.addTodo('done a', Date.now() + 3600000, plan.id, Date.now(), undefined, undefined, 'q1', ['功能'])
  const b = ctx.store.addTodo('done b', Date.now() + 3600000, plan.id, undefined, undefined, undefined, 'q2', ['功能'])
  ctx.store.addTodo('open c', Date.now() + 3600000)
  ctx.store.addTodo('open step', Date.now() + 3600000, plan.id)
  ctx.store.setDoneMany([a.id, b.id], true)
  const result = await ctx.tool.execute({ action: 'stats', period: 'week', groupBy: 'tag' }, { resolve: () => undefined })
  assert.equal(result.action, 'stats')
  assert.equal(result.stats.completed, 2)
  assert.equal(result.stats.completionRate.done, 2)
  assert.equal(result.stats.completionRate.scheduled, 4)
  assert.equal(result.stats.quadrants.q1, 1)
  assert.deepEqual(result.stats.groups, [{ key: '#功能', count: 2 }])
  assert.equal(result.stats.plans[0].title, '统计计划')
  assert.match(result.message, /Completed 2 todos/)
  assert.match(result.message, /Groups: #功能 2/)
  const byPlan = await ctx.tool.execute({ action: 'stats', groupBy: 'plan' }, { resolve: () => undefined })
  assert.deepEqual(byPlan.stats.groups, [{ key: '统计计划', count: 2 }])
  const byPriority = await ctx.tool.execute({ action: 'stats', groupBy: 'priority' }, { resolve: () => undefined })
  assert.deepEqual(byPriority.stats.groups, [{ key: 'q1', count: 1 }, { key: 'q2', count: 1 }])
  const route = await statsRoute(ctx.store)(new Request('http://localhost/api/plan-assistant/stats?period=week'))
  assert.equal(route.status, 200)
  const body = await route.json()
  assert.equal(body.kpis.completed, 2)
  assert.equal(body.period, 'week')
  assert.equal(body.planHealth.length, 1)
  assert.equal(body.planHealth[0].status, 'starting')
  const bad = await statsRoute(ctx.store)(new Request('http://localhost/api/plan-assistant/stats?period=decade'))
  assert.equal(bad.status, 400)
  const today = await ctx.tool.execute({ action: 'today' }, { resolve: () => undefined })
  assert.match(today.message, /This week: 2 completed · streak \d+ days? · completion rate 2\/4\./)
  // The items route carries the ledger and the prefs, and review.seen remembers a week.
  const get = await itemsRoute(ctx.store)(new Request('http://localhost/api/plan-assistant/items'))
  const state = await get.json()
  assert.equal(state.completions.length, 2)
  assert.deepEqual(state.prefs, {})
  const seen = await post(ctx.store, { action: 'review.seen', week: '2026-W51' })
  assert.equal(seen.status, 200)
  assert.equal((await seen.json()).prefs.reviewSeenWeek, '2026-W51')
  assert.equal(ctx.store.listPrefs().reviewSeenWeek, '2026-W51')
  const badWeek = await post(ctx.store, { action: 'review.seen', week: 'nope' })
  assert.equal(badWeek.status, 400)
  // The review conversation: a launcher starts it; without one the prompt comes back for the clipboard.
  const manual = await itemsRoute(ctx.store)(new Request('http://localhost/api/plan-assistant/items', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'review.agent', from: 1, to: 2 }),
  }))
  const manualBody = await manual.json()
  assert.equal(manualBody.launched, false)
  assert.match(manualBody.prompt, /action 为 "stats"/)
  const launched = await itemsRoute(ctx.store, { launch: async (prompt, meta) => { assert.equal(meta.title, 'Weekly review'); return { sessionId: 's1' } } })(new Request('http://localhost/api/plan-assistant/items', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'review.agent', from: 1, to: 2, language: 'en', planId: plan.id }),
  }))
  assert.deepEqual(await launched.json(), { launched: true, sessionId: 's1' })
  assert.match(buildReviewPrompt({ language: 'en', planId: 'p', planTitle: 'T', from: 1, to: 2 }), /plan "p" \(T\)/)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

/**
 * Every key of a result must be declared wherever the output schema forbids
 * extra properties — the check the DSH tool executor applies before it hands
 * a result to the model, so an undeclared key turns the whole call into a
 * tool error. Types are checked along the way.
 */
function assertDeclared(value, schema, at) {
  if (value === undefined || value === null) return
  if (schema.type === 'object') {
    assert.ok(typeof value === 'object' && !Array.isArray(value), at + ' is an object')
    const declared = schema.properties ?? {}
    for (const key of Object.keys(value)) {
      if (schema.additionalProperties === false) assert.ok(key in declared, at + '.' + key + ' is not declared in the output schema')
      if (key in declared) assertDeclared(value[key], declared[key], at + '.' + key)
    }
    return
  }
  if (schema.type === 'array') {
    assert.ok(Array.isArray(value), at + ' is an array')
    if (schema.items !== undefined) value.forEach((entry, index) => assertDeclared(entry, schema.items, at + '[' + index + ']'))
    return
  }
  if (schema.type === 'number') assert.equal(typeof value, 'number', at + ' is a number')
  else if (schema.type === 'string') assert.equal(typeof value, 'string', at + ' is a string')
  else if (schema.type === 'boolean') assert.equal(typeof value, 'boolean', at + ' is a boolean')
}

test('every action result validates against the declared output schema', async () => {
  // Schema v12's firstDue / postponeCount once slipped past the compile probe
  // and broke every items-bearing action live: the executor refused the result.
  // This pins the declared output to what the actions really return, over a
  // todo that carries every stamp the store can set.
  const ctx = fresh()
  const exec = { resolve: () => undefined }
  const day = Date.UTC(2026, 11, 20, 1, 0, 0)
  const iso = (ms) => new Date(ms).toISOString()
  const added = await ctx.tool.execute({ action: 'add', items: [
    { text: '写发布说明', due: iso(day), priority: 'q1', tags: ['发布'], notes: '发布说明', remind: { offsetMin: 30 } },
    { text: '每日站会', due: iso(day), repeat: 'daily' },
    { text: '无日期的收件箱项' },
  ] }, exec)
  const idOf = (text) => added.items.find((item) => item.text === text).id
  const release = idOf('写发布说明')
  const standup = idOf('每日站会')
  const inbox = idOf('无日期的收件箱项')
  const plan = await ctx.tool.execute({ action: 'add_plan', text: '上线', deadline: iso(day + 7 * 86400000) }, exec)
  const results = [added, plan]
  for (const args of [
    { action: 'edit', id: release, planId: plan.plans[0].id, pinned: true },
    { action: 'postpone', ids: [release], days: 1 },
    { action: 'remind', id: standup, offsetMin: 10 },
    { action: 'complete', ids: [inbox] },
    { action: 'list' },
    { action: 'today' },
    { action: 'stats', period: 'week' },
    { action: 'remove', ids: [release] },
    { action: 'trash' },
    { action: 'restore', ids: [release] },
  ]) results.push(await ctx.tool.execute(args, exec))
  for (const result of results) assertDeclared(result, ctx.tool.output.schema, result.action)
  assert.ok(results.some((result) => result.items?.some((item) => item.firstDue !== undefined && item.postponeCount > 0)), 'the fixture carries firstDue and postponeCount')
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})

test('a batch add joins the top-level plan unless an item names its own', async () => {
  // "add_plan once, then add its steps with items[]" must work in one write:
  // the caller's planId is the default for every item, and an item's own
  // planId still wins.
  const ctx = fresh()
  const exec = { resolve: () => undefined }
  const due = new Date(Date.UTC(2026, 11, 20, 1, 0, 0)).toISOString()
  const plans = await ctx.tool.execute({ action: 'add_plan', text: '上线' }, exec)
  const own = await ctx.tool.execute({ action: 'add_plan', text: '另一个' }, exec)
  const idOfPlan = (result, title) => result.plans.find((plan) => plan.title === title).id
  const added = await ctx.tool.execute({ action: 'add', planId: idOfPlan(plans, '上线'), items: [
    { text: '继承顶层计划', due },
    { text: '自带计划', due, planId: idOfPlan(own, '另一个') },
  ] }, exec)
  const idOfTodo = (text) => ctx.store.listTodos().find((todo) => todo.text === text).planId
  assert.equal(idOfTodo('继承顶层计划'), idOfPlan(plans, '上线'))
  assert.equal(idOfTodo('自带计划'), idOfPlan(own, '另一个'))
  assert.match(added.message, /Added 2 todos in one write/)
  fs.rmSync(ctx.dir, { recursive: true, force: true })
})
