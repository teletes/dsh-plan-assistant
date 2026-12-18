/**
 * The plan generator's prompts — pure string builders over the protocol's
 * round cap, no store instance or I/O.
 *
 * `buildGeneratorPrompt` is the first message of the background conversation
 * the panel opens for a generation; it carries the goal, the parsed fields,
 * and the gen_* protocol the agent must follow. That protocol loops: the
 * agent researches, then decides whether anything still changes the plan —
 * if so it asks (gen_ask) and, once answered, researches again; otherwise it
 * declares the research complete (gen_ready) and drafts. The panel later
 * sends `buildAnswerPrompt` after the user answers the questions in the
 * wizard, `buildSkipResearchPrompt` when the user wants the draft right
 * away, and `buildCancelPrompt` when the user gives up on the generation.
 */
import { MAX_ASK_ROUNDS } from './store.js'

/** Bumped when the protocol text changes in a way tests should notice. */
export const GENERATOR_PROTOCOL_VERSION = 2

/** Describe the parsed goal fields in one line for the prompt. */
function describeParsed(parsed) {
  const parts = []
  if (parsed !== null && typeof parsed === 'object') {
    if (typeof parsed.title === 'string') parts.push('title="' + parsed.title + '"')
    if (typeof parsed.deadline === 'number') parts.push('deadline=' + new Date(parsed.deadline).toISOString())
    if (typeof parsed.budgetMinPerDay === 'number') parts.push('budget=' + parsed.budgetMinPerDay + ' min/day')
    if (typeof parsed.scope === 'string') parts.push('scope="' + parsed.scope + '"')
    if (Array.isArray(parsed.tags) && parsed.tags.length > 0) parts.push('tags=' + parsed.tags.join(','))
  }
  return parts.length > 0 ? parts.join(', ') : '(nothing recognized yet)'
}

/**
 * The generator's opening task: research, decide, and loop back to research
 * with the answers until nothing more would change the plan.
 * @param options - `{ goal, generationId, parsed, language }`; `language`
 *   is `'zh'` or `'en'` (default `'zh'`).
 */
export function buildGeneratorPrompt(options) {
  const goal = typeof options.goal === 'string' ? options.goal.trim() : ''
  const generationId = typeof options.generationId === 'string' ? options.generationId : ''
  if (goal === '') throw new Error('goal is required')
  if (generationId === '') throw new Error('generationId is required')
  const language = options.language === 'en' ? 'en' : 'zh'
  if (language === 'en') {
    return [
      'You are the plan assistant\'s plan generator. The user asked, in the Plan panel, for a complete plan for this goal: "' + goal + '".',
      'Generation record: ' + generationId + '. Parsed fields: ' + describeParsed(options.parsed) + '.',
      'Follow the plan tool\'s gen_* protocol exactly. Research and decision repeat — at most ' + MAX_ASK_ROUNDS + ' decision rounds — until the information is complete:',
      '1. Call plan with action gen_start. Then look at what already exists: plan list, plan list_plans, plan today (avoid duplicating or contradicting existing plans and todos). When the goal names a project or workspace, read the relevant files (package.json, README, git status, docs) to ground the plan in facts.',
      '2. Research: report every fact that changes the breakdown or the schedule with gen_fact (text ≤ 120 characters, kind ok | warn | info) — for example "86 tests pass", "npm not logged in", "no LICENSE file". Infer what the files and the existing plans already answer; do not ask the user about those.',
      '3. Decide after every research round: if the information is complete and no question would still change the plan, call gen_ready (the panel moves to its drafting step) and continue with step 6. Otherwise continue with step 4.',
      '4. Ask only the 2-5 questions whose answers would change the plan (gen_ask). Each question: 2-4 options, exactly one recommended, a one-line `why`. After gen_ask, end your turn — the user answers in the panel and you will be re-prompted.',
      '5. When the answers arrive, go back to step 2 and research again with them (gen_fact for whatever new facts you find), then decide again as in step 3: gen_ready + gen_draft when nothing else changes the plan, another gen_ask otherwise. Once ' + MAX_ASK_ROUNDS + ' decision rounds are used no more questions are allowed — call gen_ready, then gen_draft.',
      '6. Call gen_draft: order steps by dependency with the critical path first; give every step a short title (≤ 20 characters when possible), estimateMin (15-480), priority q1-q4, notes with the acceptance criterion, optional phase and dependsOn; add 3 risks with a fallback each and 4 done-definition items.',
      '7. After gen_draft your part is done: the user reviews and edits the draft in the panel, and the panel writes the plan. Never call add_plan or add during a generation, and never call gen_commit unless the record is already confirmed by the user.',
      'If a gen_* call fails with STATE_CONFLICT or ASK_LIMIT, or the record turns out to be cancelled or failed, stop and say so in one sentence.',
    ].join('\n')
  }
  return [
    '你是计划助手的「计划生成器」。用户在计划面板里提出目标，要求生成一整套计划：「' + goal + '」。',
    '生成记录：' + generationId + '。已解析字段：' + describeParsed(options.parsed) + '。',
    '严格按 plan 工具的 gen_* 协议执行。调研与决策可以反复进行（决策最多 ' + MAX_ASK_ROUNDS + ' 轮），直到所需信息齐全：',
    '1. 先调用 plan 的 gen_start。然后查看已有内容：plan list、plan list_plans、plan today，避免与现有计划和待办重复或冲突；目标涉及某个项目或工作区时，读取相关文件（package.json、README、git status、docs）让计划有事实依据。',
    '2. 调研：每得到一条会改变拆解或排期的事实，就用 gen_fact 汇报（text ≤ 120 字，kind 为 ok | warn | info），例如「86 项测试全绿」「npm 未登录」「没有 LICENSE 文件」。文件和已有计划能回答的不要问用户。',
    '3. 每轮调研结束后判断一次：如果所需信息已经齐全、没有会改变计划走向的问题，调用 gen_ready（面板进入拆解步），然后执行第 6 步；否则执行第 4 步。',
    '4. 用 gen_ask 提问：只问 2–5 个答案会改变计划的问题，每题 2–4 个选项、恰好一个推荐项、一句 why。gen_ask 之后结束本轮——用户在面板回答后你会收到新的提示。',
    '5. 收到回答后，回到第 2 步带着这些答案再调研一轮（新事实用 gen_fact 汇报），然后按第 3 步再次判断：没有其他会改变计划的问题就 gen_ready → gen_draft；仍有就再用 gen_ask 提问。决策满 ' + MAX_ASK_ROUNDS + ' 轮后不能再提问，必须 gen_ready 再 gen_draft。',
    '6. 调用 gen_draft：按依赖排序、关键路径优先；每步一个短标题（尽量 ≤ 20 字）、estimateMin（15–480）、priority q1–q4、notes 写验收标准，可选 phase 与 dependsOn；另给 3 条风险（各带兜底）和 4 条完成定义。',
    '7. gen_draft 之后你的工作结束：用户在面板里审阅和修改草稿，由面板写入计划。生成过程中不要调用 add_plan 或 add；除非记录已被用户确认，不要调用 gen_commit。',
    '如果 gen_* 调用返回 STATE_CONFLICT 或 ASK_LIMIT，或记录已取消、已失败，停止并在一句话里说明。',
  ].join('\n')
}

/**
 * The follow-up after the user answered the wizard's questions: research
 * again with the answers, then decide once more between drafting and asking.
 * @param answered - `[{ text, label, defaulted? }]` from the store.
 * @param progress - `{ round, maxRounds }`: the decision round just answered
 *   and the cap, so the agent knows how many rounds remain.
 */
export function buildAnswerPrompt(answered, language = 'zh', progress = {}) {
  const lines = Array.isArray(answered) ? answered : []
  const en = language === 'en'
  const body = lines.map((item) => '- ' + item.text + ' → ' + item.label + (item.defaulted === true ? (en ? ' (recommended default)' : '（按推荐）') : '')).join('\n')
  const round = Number.isSafeInteger(progress.round) && progress.round > 0 ? progress.round : undefined
  const max = Number.isSafeInteger(progress.maxRounds) && progress.maxRounds > 0 ? progress.maxRounds : undefined
  const roundsNote = round === undefined ? ''
    : en
      ? ' (decision round ' + round + (max !== undefined ? ' of ' + max : '') + ')'
      : '（第 ' + round + ' 轮决策' + (max !== undefined ? '，最多 ' + max + ' 轮' : '') + '）'
  const capNote = max === undefined ? ''
    : en
      ? ' No more than ' + max + ' decision rounds in total; once the last one is answered you must draft.'
      : '（决策总共不超过 ' + max + ' 轮，最后一轮回答后必须起草）'
  return en
    ? 'The user answered your questions in the plan panel' + roundsNote + ':\n' + body
      + '\nContinue: research again with these answers (gen_fact for whatever new facts you find), then decide once more —'
      + ' if nothing else changes the plan, call gen_ready and then gen_draft with the full plan; otherwise ask the remaining questions with gen_ask.' + capNote
    : '用户已在计划面板回答了你的问题' + roundsNote + '：\n' + body
      + '\n请继续：带着这些答案再调研一轮（新事实用 gen_fact 汇报），然后再次判断——没有其他会改变计划的问题，就调用 gen_ready，再调用 gen_draft 提交完整草稿；仍有会改变计划的问题，就再用 gen_ask 提问。' + capNote
}

/**
 * The follow-up when the user skips the rest of the research: decide between
 * one last round of questions and drafting right away.
 * @param progress - `{ round, maxRounds }` as for `buildAnswerPrompt`.
 */
export function buildSkipResearchPrompt(language = 'zh', progress = {}) {
  const max = Number.isSafeInteger(progress.maxRounds) && progress.maxRounds > 0 ? progress.maxRounds : undefined
  return language === 'en'
    ? 'The user skipped the remaining research. Decide now: if something still changes the plan, ask it with gen_ask'
      + (max !== undefined ? ' (at most ' + max + ' decision rounds in total)' : '')
      + '; otherwise call gen_ready and go straight to gen_draft with what you already know.'
    : '用户跳过了剩余调研。请现在判断：仍有会改变计划走向的问题，就用 gen_ask 提问'
      + (max !== undefined ? '（决策总共不超过 ' + max + ' 轮）' : '')
      + '；否则调用 gen_ready，再凭已有信息调用 gen_draft 提交完整草稿。'
}

/** The follow-up when the user cancels the generation. */
export function buildCancelPrompt(language = 'zh') {
  return language === 'en'
    ? 'The user cancelled this plan generation. Stop working on it; do not call gen_* again for this record.'
    : '用户已取消本次计划生成。请停止相关工作，不要再对该记录调用 gen_*。'
}

/**
 * The weekly review's opening prompt: the agent reads the period's numbers
 * through the plan tool's `stats` action, summarizes them in three sentences,
 * names one habit to keep and one to adjust, and proposes a schedule for the
 * open tasks — asking before it writes anything back. With a plan id the
 * request narrows to scheduling advice for that plan.
 */
export function buildReviewPrompt(options = {}) {
  const language = options.language === 'en' ? 'en' : 'zh'
  const from = typeof options.from === 'number' ? new Date(options.from).toISOString().slice(0, 10) : ''
  const to = typeof options.to === 'number' ? new Date(options.to).toISOString().slice(0, 10) : ''
  const planId = typeof options.planId === 'string' && options.planId !== '' ? options.planId : undefined
  const planTitle = typeof options.planTitle === 'string' ? options.planTitle : ''
  if (language === 'en') {
    return 'Please review my week with the plan tool. '
      + '1. Call plan with action "stats" (period "week"' + (from !== '' && to !== '' ? ', anchor ' + JSON.stringify(options.anchorMs ?? options.from) : '') + ') and read the numbers for ' + from + ' to ' + to + '. '
      + '2. Summarize in three sentences what I completed, how accurate my planning was (completion rate, on-time rate, late completions), and how consistent I was (active days, streak). State facts only, no reproach. '
      + '3. Name one habit worth keeping and one thing worth adjusting, each tied to a number. '
      + (planId !== undefined
        ? '4. Then look at plan ' + JSON.stringify(planId) + (planTitle !== '' ? ' (' + planTitle + ')' : '') + ' with list_plans and list (planId), and propose a reschedule of its open steps that fits its deadline; use reschedule or postpone only after I confirm. '
        : '4. Then list the tasks from that period that are still open and propose when to do them next week; use reschedule or postpone only after I confirm. ')
      + 'Answer in English.'
  }
  return '请用 plan 工具帮我做一次周回顾。'
    + '1. 先调用 plan，action 为 "stats"，period 为 "week"' + (from !== '' && to !== '' ? '，anchor 为 ' + JSON.stringify(options.anchorMs ?? options.from) : '') + '，读取 ' + from + ' 到 ' + to + ' 的统计。'
    + '2. 用三句话总结：我完成了多少、计划准不准（完成率、准时率、延期完成数）、坚持得怎么样（活跃天数、连续天数）。只陈述事实，不要责备。'
    + '3. 指出一个值得保持的做法和一个可以调整的地方，各对应一个数字。'
    + (planId !== undefined
      ? '4. 然后用 list_plans 和 list（planId）查看计划 ' + JSON.stringify(planId) + (planTitle !== '' ? '（' + planTitle + '）' : '') + '，为它未完成的步骤给出一份能在截止前完成的排期建议；用 reschedule 或 postpone 写回之前先让我确认。'
      : '4. 然后列出这个周期里还没完成的任务，给出下周的排期建议；用 reschedule 或 postpone 写回之前先让我确认。')
    + '用中文回答。'
}

/** Parse a free-form goal into the wizard's Understand fields. Pure. */
export function parseGoalInput(raw, todayStart) {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (text === '') return { title: '', deadline: undefined, budgetMinPerDay: undefined, scope: undefined }
  // Deadline: "一周内/两周内/三天内" and "X月X日/12-26/12/26" and "月底/本周日".
  let deadline
  const span = text.match(/(\d+|[一二两三四五六七八九十])\s*(天|日|周|星期|个月)(?:之?内|以内|里)?/)
  const numeral = (value) => {
    if (/^\d+$/.test(value)) return Number(value)
    const map = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }
    return map[value] !== undefined ? map[value] : undefined
  }
  const base = todayStart !== undefined ? todayStart : new Date().setHours(0, 0, 0, 0)
  if (span !== null) {
    const count = numeral(span[1])
    const unit = span[2]
    if (count !== undefined) {
      const date = new Date(base)
      if (unit === '天' || unit === '日') date.setDate(date.getDate() + count - 1)
      else if (unit === '周' || unit === '星期') date.setDate(date.getDate() + count * 7 - 1)
      else if (unit === '个月') date.setMonth(date.getMonth() + count)
      date.setHours(23, 59, 59, 0)
      deadline = date.getTime()
    }
  }
  if (deadline === undefined) {
    const explicit = text.match(/(?:(\d{4})年)?(\d{1,2})\s*[-/月]\s*(\d{1,2})\s*[日号]?/)
    if (explicit !== null) {
      const year = explicit[1] !== undefined ? Number(explicit[1]) : new Date(base).getFullYear()
      const date = new Date(year, Number(explicit[2]) - 1, Number(explicit[3]), 23, 59, 59, 0)
      if (!Number.isNaN(date.getTime())) deadline = date.getTime()
    }
  }
  // Daily budget: "每天 X 小时" / "全职" / "业余".
  let budgetMinPerDay
  const hours = text.match(/每天\s*(\d+(?:\.\d+)?)\s*(?:个)?\s*(?:小时|h)/i)
  if (hours !== null) budgetMinPerDay = Math.round(Number(hours[1]) * 60)
  else if (/全职/.test(text)) budgetMinPerDay = 420
  else if (/业余|晚上|下班后/.test(text)) budgetMinPerDay = 150
  // Scope: the clause before a deadline/budget phrase, lightly cleaned.
  const scope = text
    .replace(/[，,。；;].*$/, '')
    .replace(/(在)?(\d+|[一二两三四五六七八九十])\s*(天|日|周|星期|个月)(之?内|以内|里)?/, '')
    .replace(/(\d{4}年)?\d{1,2}\s*[-/月]\s*\d{1,2}\s*[日号]?/, '')
    .replace(/(前|之前|deadline|截止)/gi, '')
    .replace(/每天\s*\d+(?:\.\d+)?\s*(?:个)?\s*(?:小时|h)/i, '')
    .replace(/全职|业余/g, '')
    .trim()
  const title = scope.length > 40 ? scope.slice(0, 40) : scope
  return {
    title: title !== '' ? title : text.slice(0, 40),
    deadline,
    ...(budgetMinPerDay !== undefined ? { budgetMinPerDay } : {}),
    scope: title,
  }
}
