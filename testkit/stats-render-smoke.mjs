/**
 * Render smoke test for the Stats tab and the weekly review sheet: the
 * bundled client tests stub React's createElement to a no-op, so a typo
 * inside a component body only shows up in the browser. This script loads
 * client.js the same way (vm + loader stub) but with a createElement that
 * calls every function component it meets, then renders the stats tab in
 * every state with numbers from the real computeStats over a fixture ledger.
 *
 *   node testkit/stats-render-smoke.mjs
 */
import fs from 'node:fs'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { computeStats } from '../shared.js'

const source = fs.readFileSync(fileURLToPath(new URL('../client.js', import.meta.url)), 'utf8')

let definition = null
vm.runInNewContext(source, {
  window: { __ModuleLoader__: { load(def) { definition = def } } },
  Intl, TextEncoder, TextDecoder, URL, URLSearchParams, Blob: class Blob {},
  navigator: { clipboard: { writeText: async () => {} } },
}, { filename: 'client.js' })

let nodes = 0
const React = {
  createElement(type, props, ...children) {
    nodes += 1
    if (typeof type === 'function') {
      if (type.length > 1 && props === undefined) throw new Error('component without props: ' + type.name)
      return type({ ...(props ?? {}), children })
    }
    return { type, props: props ?? {}, children }
  },
  useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] },
  useRef(initial) { return { current: initial } },
  useEffect() {},
  useMemo: (factory) => factory(),
  useCallback: (callback) => callback,
  useLayoutEffect() {},
}
const mod = definition.factory((id) => {
  if (id === 'react') return React
  throw new Error('unexpected require: ' + id)
})
const helpers = mod.__test

/** A translate stub that resolves the few keys the renderers split or parse. */
function t(key, params) {
  if (key === 'stats.dow.short') return 'Mo,Tu,We,Th,Fr,Sa,Su'
  if (key === 'stats.locale') return 'en-US'
  return key + (params === undefined ? '' : ' ' + JSON.stringify(params))
}

const at = (day, hour = 11) => new Date(2026, 11, day, hour).getTime()
const NOW = at(18, 12)
const completions = []
for (let day = 14; day <= 17; day += 1) completions.push({ kind: 'complete', todoId: 't' + day, at: at(day), firstDue: at(day, 23), priority: day % 2 === 0 ? 'q1' : 'q2', tags: day === 14 ? ['功能'] : [], planId: 'p1', start: at(day, 9), due: at(day, 10) })
const todos = [
  { id: 'open1', text: 'open', firstDue: at(18), done: false, due: at(18) },
  ...Array.from({ length: 8 }, (_, index) => ({ id: 's' + index, text: 'step ' + index, planId: 'p1', firstDue: at(15 + (index % 3)), due: at(15 + (index % 3)), done: index < 2 })),
]
const plans = [{ id: 'p1', title: '生成器', done: false, createdAt: at(8), deadline: at(22) }]
const stats = computeStats({ plans, todos, completions }, { period: 'week', anchor: NOW, now: NOW })
const month = computeStats({ plans, todos, completions }, { period: 'month', anchor: NOW, now: NOW })

const noop = () => {}
const props = { t, now: NOW, state: 'ready', onShift: noop, onBack: noop, onBackToToday: noop, onToday: noop, onOpenPlans: noop, onOpenPlan: noop, onViewAll: noop, onTag: noop, onOpenActive: noop, onOpenDay: noop, onOpenMonth: noop, onAgent: noop, onMethod: noop, completions }
for (const [label, period, data] of [['week', 'week', stats], ['month', 'month', month], ['year', 'year', computeStats({ plans, todos, completions }, { period: 'year', anchor: NOW, now: NOW })]]) {
  nodes = 0
  const tree = helpers.StatsTab({ ...props, period, stats: data })
  const json = JSON.stringify(tree, (_key, value) => (typeof value === 'function' ? '[fn]' : value))
  console.log(label + ': ' + nodes + ' nodes, ' + json.length + ' chars, testids: ' + (json.match(/plan-stats/g) ?? []).length)
}
for (const state of ['loading', 'error', 'local']) {
  helpers.StatsTab({ ...props, period: 'week', stats: null, state })
}
// A ledger too short for trends and comparisons.
const thin = computeStats({ plans: [], todos: [{ id: 'o', text: 'o', firstDue: at(18), done: false }], completions: [{ kind: 'complete', todoId: 'a', at: at(17), firstDue: at(17) }] }, { period: 'week', anchor: NOW, now: NOW })
helpers.StatsTab({ ...props, period: 'week', stats: thin })
helpers.StatsTab({ ...props, period: 'month', stats: computeStats({ plans: [], todos: [], completions: [] }, { period: 'month', anchor: NOW, now: NOW }) })
// Ten recorded weeks: the year view renders the 53-week grid with its month
// labels, one roving tab stop, and the monthly bars.
const longCompletions = []
for (let day = 70; day >= 1; day -= 1) {
  const date = new Date(2026, 11, 18 - day, 11)
  if (date.getDay() === 0) continue
  longCompletions.push({ kind: 'complete', todoId: 'l' + day, text: '示例任务 ' + day, at: date.getTime(), firstDue: date.getTime() + 3600000 })
}
const longYear = computeStats({ plans, todos, completions: longCompletions }, { period: 'year', anchor: NOW, now: NOW })
nodes = 0
const yearTree = JSON.stringify(helpers.StatsTab({ ...props, period: 'year', stats: longYear }), (_key, value) => (typeof value === 'function' ? '[fn]' : value))
const cells = (yearTree.match(/dsh-plan-st-heat-cell/g) ?? []).length
const tabbable = (yearTree.match(/"tabIndex":0/g) ?? []).length
console.log('year (10 weeks): ' + nodes + ' nodes, heat cells ' + cells + ', tab stops ' + tabbable + ', month labels ' + (yearTree.match(/dsh-plan-st-heat-month"/g) ?? []).length + ', monthly bars ' + (yearTree.match(/dsh-plan-st-month"/g) ?? []).length)
helpers.YearHeatmap({ t, stats: longYear, now: NOW, completions: longCompletions, onOpenDay: noop, onOpenMonth: noop })
helpers.ReviewSheet({ t, stats, onClose: noop, onAgent: noop, onCarry: noop, onViewCarry: noop })
console.log('review sheet rendered; points: ' + JSON.stringify(helpers.reviewPoints(stats)))
console.log('ok')
