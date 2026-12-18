/**
 * Temporary mock data for looking at the Stats tab with a full history.
 *
 *   node testkit/mock-stats.mjs seed    # add ~10 weeks of example completions, a few open "【示例】" todos, and one example plan
 *   node testkit/mock-stats.mjs clean   # remove exactly what `seed` added
 *   node testkit/mock-stats.mjs status  # report how many mock records the file holds
 *
 * The Host reads plans.json only at startup and rewrites it from memory on
 * every change, so run `seed` and `clean` while DSH is closed, then start it:
 *
 *   close DSH → node testkit/mock-stats.mjs seed → start DSH → look → close DSH → node testkit/mock-stats.mjs clean → start DSH
 *
 * Everything added carries the `mock-` id prefix or the "【示例】" text prefix;
 * `clean` removes by those markers only and never touches real records. Both
 * commands copy the file to plans.json.bak-mock-<timestamp> first. The example
 * ledger entries are not todos, so they never show in the Today or All tabs;
 * only the handful of open example todos and the example plan do.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const file = process.env.PA_FILE ?? path.join(process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh'), 'storages', 'plan-assistant', 'plans.json')
const MARK = '【示例】'
const isMockTodo = (todo) => typeof todo.id === 'string' && todo.id.startsWith('mock-') || typeof todo.text === 'string' && todo.text.startsWith(MARK)
const isMockPlan = (plan) => typeof plan.id === 'string' && plan.id.startsWith('mock-') || typeof plan.title === 'string' && plan.title.startsWith(MARK)
const isMockEntry = (entry) => typeof entry.todoId === 'string' && entry.todoId.startsWith('mock-') || typeof entry.id === 'string' && entry.id.startsWith('mock-')

function read() {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function write(data) {
  const backup = file + '.bak-mock-' + new Date().toISOString().replace(/[:.]/g, '-')
  fs.copyFileSync(file, backup)
  const temp = file + '.tmp-mock-' + process.pid
  fs.writeFileSync(temp, JSON.stringify(data, null, 2), { mode: 0o600 })
  fs.renameSync(temp, file)
  return backup
}

function report(data) {
  return {
    completions: data.completions?.length ?? 0,
    mockCompletions: (data.completions ?? []).filter(isMockEntry).length,
    todos: data.todos?.length ?? 0,
    mockTodos: (data.todos ?? []).filter(isMockTodo).length,
    plans: data.plans?.length ?? 0,
    mockPlans: (data.plans ?? []).filter(isMockPlan).length,
    mockTrash: (data.trash ?? []).filter((entry) => entry.kind === 'todo' ? isMockTodo(entry.record) : isMockPlan(entry.record)).length,
  }
}

/** Deterministic PRNG so two seeds produce the same example. */
function prng(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = value + Math.imul(value ^ (value >>> 7), 61 | value) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

function seed() {
  const data = read()
  const before = report(data)
  if (before.mockCompletions + before.mockTodos + before.mockPlans > 0) {
    console.log('Mock records already present; run `clean` first.', before)
    process.exit(1)
  }
  const random = prng(20261218)
  const pick = (table) => {
    let roll = random()
    for (const [value, weight] of table) {
      roll -= weight
      if (roll <= 0) return value
    }
    return table[table.length - 1][0]
  }
  const at = (day, hour, minute = 0) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute).getTime()
  const addDays = (ms, count) => {
    const date = new Date(ms)
    date.setDate(date.getDate() + count)
    return date.getTime()
  }
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const monday = addDays(today.getTime(), -((today.getDay() + 6) % 7))
  const plans = data.plans ?? []
  const mockPlanId = 'mock-p1'
  const planStart = addDays(monday, -21)
  const mockPlan = { id: mockPlanId, title: MARK + '统计演示计划', deadline: at(new Date(addDays(monday, 7)), 23, 59), done: false, createdAt: planStart }
  const completions = []
  const todos = []
  let counter = 0
  let todoCounter = 0
  const tags = [['功能', 0.45], ['发布', 0.2], ['验证', 0.11], ['文档', 0.09], ['', 0.15]]
  const priorities = [['q1', 0.55], ['q2', 0.2], ['q3', 0.15], ['q4', 0.05], ['', 0.05]]
  // Ten weeks back to this one: weekdays carry 3–13 completions with a
  // Thursday peak, Saturdays a light session, Sundays nothing.
  for (let week = -9; week <= 0; week += 1) {
    const weekStart = addDays(monday, week * 7)
    for (let weekday = 0; weekday < 6; weekday += 1) {
      const day = new Date(addDays(weekStart, weekday))
      const isToday = day.getTime() === today.getTime()
      if (day.getTime() > today.getTime()) continue
      // One scheduled Tuesday three weeks back with nothing done: the streak
      // breaks there, so the card can show a current streak beside a longer best.
      if (week === -3 && weekday === 1) {
        counter += 1
        completions.push({ id: 'mock-c' + counter, kind: 'skip', todoId: 'mock-x' + counter, at: at(day, 21), firstDue: at(day, 18), text: MARK + '示例跳过 ' + counter })
        continue
      }
      const base = weekday === 5 ? 2 : weekday === 3 ? 9 : 5
      const count = Math.max(0, Math.round(base + (random() - 0.5) * 6))
      for (let index = 0; index < count; index += 1) {
        counter += 1
        const hour = 9 + Math.floor(random() * 9)
        const done = at(day, hour, Math.floor(random() * 60))
        // Today's completions must lie in the past.
        if (done > now.getTime()) continue
        const late = random() < 0.25
        const firstDue = late ? at(day, Math.max(8, hour - 2)) : at(day, weekday === 5 ? 14 : 23, 59)
        const tag = pick(tags)
        const start = done - (30 + Math.floor(random() * 60)) * 60000
        const due = start + (30 + Math.floor(random() * 90)) * 60000
        const inPlan = week >= -3 && random() < 0.6
        const step = inPlan && random() < 0.3
        if (step) {
          todoCounter += 1
          todos.push({ id: 'mock-t' + todoCounter, text: MARK + '步骤 ' + todoCounter, start, due, firstDue, planId: mockPlanId, priority: pick(priorities) || undefined, ...(tag !== '' ? { tags: [tag] } : {}), done: true, doneAt: done, createdAt: start - 86400000 })
        }
        completions.push({
          id: 'mock-c' + counter, kind: 'complete', todoId: step ? 'mock-t' + todoCounter : 'mock-x' + counter, at: done,
          text: MARK + '示例完成 ' + counter, ...(pick(priorities) ? { priority: pick(priorities) } : {}),
          ...(tag !== '' ? { tags: [tag] } : {}), ...(inPlan ? { planId: mockPlanId } : {}),
          start, due, firstDue, postponeCount: late ? 1 : 0,
        })
      }
    }
  }
  // The example plan: ten steps, six of them done above; four open this week.
  for (let index = 0; index < 4; index += 1) {
    todoCounter += 1
    const dueDay = addDays(today.getTime(), index === 0 ? -1 : index)
    todos.push({ id: 'mock-t' + todoCounter, text: MARK + '待办步骤 ' + todoCounter, due: at(new Date(dueDay), 15 + index * 60), start: at(new Date(dueDay), 14 + index), firstDue: at(new Date(dueDay), 15 + index), planId: mockPlanId, priority: index < 2 ? 'q1' : 'q2', tags: ['功能'], done: false, createdAt: planStart })
  }
  // A dozen open example todos this week so the completion rate is not 100%
  // and the carry-over strip has something to show.
  for (let index = 0; index < 12; index += 1) {
    todoCounter += 1
    const dueDay = addDays(today.getTime(), index < 3 ? -(3 - index) : index % 2)
    const due = at(new Date(dueDay), 10 + (index % 8))
    todos.push({ id: 'mock-t' + todoCounter, text: MARK + '待办 ' + todoCounter, due, firstDue: due, priority: index % 3 === 0 ? 'q2' : index % 5 === 0 ? 'q3' : 'q1', tags: index % 2 === 0 ? ['发布'] : ['功能'], done: false, createdAt: dueDay - 86400000 })
  }
  data.plans = [...plans, mockPlan]
  data.todos = [...(data.todos ?? []), ...todos]
  data.completions = [...(data.completions ?? []), ...completions].sort((left, right) => left.at - right.at)
  data.rev = (data.rev ?? 0) + 1
  const backup = write(data)
  const after = report(data)
  console.log('Seeded mock data. Backup: ' + backup)
  console.log(JSON.stringify({ added: { completions: after.mockCompletions, todos: after.mockTodos, plans: after.mockPlans }, totals: after }, null, 2))
  console.log('Start DSH and open the Stats tab. Run `clean` (with DSH closed) to remove the mock data again.')
}

function clean() {
  const data = read()
  const before = report(data)
  data.plans = (data.plans ?? []).filter((plan) => !isMockPlan(plan))
  data.todos = (data.todos ?? []).filter((todo) => !isMockTodo(todo))
  data.completions = (data.completions ?? []).filter((entry) => !isMockEntry(entry))
  data.trash = (data.trash ?? []).filter((entry) => entry.kind === 'todo' ? !isMockTodo(entry.record) : !isMockPlan(entry.record))
  data.rev = (data.rev ?? 0) + 1
  const backup = write(data)
  console.log('Removed mock data. Backup: ' + backup)
  console.log(JSON.stringify({ removed: before, remaining: report(data) }, null, 2))
}

function status() {
  console.log(JSON.stringify({ file, ...report(read()) }, null, 2))
}

const command = process.argv[2]
if (command === 'seed') seed()
else if (command === 'clean') clean()
else if (command === 'status') status()
else {
  console.log('usage: node testkit/mock-stats.mjs seed | clean | status   (set PA_FILE to target another plans.json)')
  process.exit(1)
}
