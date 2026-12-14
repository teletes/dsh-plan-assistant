/**
 * The plan generator's prompts — pure string builders, no store or I/O.
 *
 * `buildGeneratorPrompt` is the first message of the background conversation
 * the panel opens for a generation; it carries the goal, the parsed fields,
 * and the gen_* protocol the agent must follow. The panel later sends
 * `buildAnswerPrompt` after the user answers the questions in the wizard,
 * `buildSkipResearchPrompt` when the user wants the draft right away, and
 * `buildCancelPrompt` when the user gives up on the generation.
 */

/** Bumped when the protocol text changes in a way tests should notice. */
export const GENERATOR_PROTOCOL_VERSION = 1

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
 * The generator's opening task.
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
      'Follow the plan tool\'s gen_* protocol exactly, in this order:',
      '1. Call plan with action gen_start. Then look at what already exists: plan list, plan list_plans, plan today (avoid duplicating or contradicting existing plans and todos). When the goal names a project or workspace, read the relevant files (package.json, README, git status, docs) to ground the plan in facts.',
      '2. Report every fact that changes the breakdown or the schedule with gen_fact (text ≤ 120 characters, kind ok | warn | info) — for example "86 tests pass", "npm not logged in", "no LICENSE file".',
      '3. Ask only the 2-5 questions whose answers would change the plan (gen_ask). Each question: 2-4 options, exactly one recommended, a one-line `why`. Infer what you can; do not ask about things the files already answer. After gen_ask, end your turn — the user answers in the panel and you will be re-prompted.',
      '4. After the answers arrive (or when nothing needs asking), call gen_draft: order steps by dependency with the critical path first; give every step a short title (≤ 20 characters when possible), estimateMin (15-480), priority q1-q4, notes with the acceptance criterion, optional phase and dependsOn; add 3 risks with a fallback each and 4 done-definition items.',
      '5. After gen_draft your part is done: the user reviews and edits the draft in the panel, and the panel writes the plan. Never call add_plan or add during a generation, and never call gen_commit unless the record is already confirmed by the user.',
      'If a gen_* call fails with STATE_CONFLICT, or the record turns out to be cancelled or failed, stop and say so in one sentence.',
    ].join('\n')
  }
  return [
    '你是计划助手的「计划生成器」。用户在计划面板里提出目标，要求生成一整套计划：「' + goal + '」。',
    '生成记录：' + generationId + '。已解析字段：' + describeParsed(options.parsed) + '。',
    '严格按 plan 工具的 gen_* 协议依次执行：',
    '1. 先调用 plan 的 gen_start。然后查看已有内容：plan list、plan list_plans、plan today，避免与现有计划和待办重复或冲突；目标涉及某个项目或工作区时，读取相关文件（package.json、README、git status、docs）让计划有事实依据。',
    '2. 每得到一条会改变拆解或排期的事实，就用 gen_fact 汇报（text ≤ 120 字，kind 为 ok | warn | info），例如「86 项测试全绿」「npm 未登录」「没有 LICENSE 文件」。',
    '3. 只问 2–5 个答案会改变计划走向的问题（gen_ask）：每题 2–4 个选项、恰好一个推荐项、一句 why。能从文件推断的不要问。gen_ask 之后结束本轮——用户在面板回答后你会收到新的提示。',
    '4. 收到回答后（或没有需要问的）调用 gen_draft：按依赖排序、关键路径优先；每步一个短标题（尽量 ≤ 20 字）、estimateMin（15–480）、priority q1–q4、notes 写验收标准，可选 phase 与 dependsOn；另给 3 条风险（各带兜底）和 4 条完成定义。',
    '5. gen_draft 之后你的工作结束：用户在面板里审阅和修改草稿，由面板写入计划。生成过程中不要调用 add_plan 或 add；除非记录已被用户确认，不要调用 gen_commit。',
    '如果 gen_* 调用返回 STATE_CONFLICT，或记录已取消、已失败，停止并在一句话里说明。',
  ].join('\n')
}

/**
 * The follow-up after the user answered the wizard's questions.
 * @param answered - `[{ text, label, defaulted? }]` from the store.
 */
export function buildAnswerPrompt(answered, language = 'zh') {
  const lines = Array.isArray(answered) ? answered : []
  const en = language === 'en'
  const body = lines.map((item) => '- ' + item.text + ' → ' + item.label + (item.defaulted === true ? (en ? ' (recommended default)' : '（按推荐）') : '')).join('\n')
  return en
    ? 'The user answered your questions in the plan panel:\n' + body + '\nContinue: finish any remaining research with gen_fact, then call gen_draft with the full plan.'
    : '用户已在计划面板回答了你的问题：\n' + body + '\n请继续：用 gen_fact 补齐剩余调研，然后调用 gen_draft 提交完整草稿。'
}

/** The follow-up when the user skips the rest of the research. */
export function buildSkipResearchPrompt(language = 'zh') {
  return language === 'en'
    ? 'The user skipped the remaining research. Ask your questions now with gen_ask, or go straight to gen_draft with what you already know.'
    : '用户跳过了剩余调研。请现在用 gen_ask 提问，或直接凭已有信息调用 gen_draft。'
}

/** The follow-up when the user cancels the generation. */
export function buildCancelPrompt(language = 'zh') {
  return language === 'en'
    ? 'The user cancelled this plan generation. Stop working on it; do not call gen_* again for this record.'
    : '用户已取消本次计划生成。请停止相关工作，不要再对该记录调用 gen_*。'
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
