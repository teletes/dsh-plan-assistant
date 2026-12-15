/**
 * The plan generator's activity trail, host half: fold the background
 * conversation's committed session events into the compact entries the
 * wizard's Research step shows while the agent works. Pure functions over
 * plain data; `index.js` subscribes to `session/event` and writes the
 * entries through `store.recordGenerationActivity`.
 *
 * Event shapes follow `@deepseek-ai/dsh-session`'s `SessionEventMap`:
 * - `step/start` — one model call begins (the agent is "thinking");
 * - `tool/call` — `{ callId, name, arguments }`, `arguments` the raw JSON the
 *   model produced; the entry runs until its `tool/result`;
 * - `tool/result` — `{ message: { toolCallId, isError? } }` completes the call;
 * - `assistant/message` — `{ message: { content: [{ type: 'text', text }] } }`
 *   contributes its first line of text;
 * - `turn/end` — the turn closed; while the record still researches, the agent
 *   stopped without asking, which the panel should say out loud.
 */

/** Argument keys that name what a tool call works on, most telling first. */
const ACTIVITY_ARGUMENT_KEYS = ['action', 'path', 'file_path', 'filePath', 'command', 'pattern', 'query', 'url']
/** Longest hint kept beside a tool name. */
const HINT_MAX = 80
/** Longest line of agent text kept. */
const SAY_MAX = 120

/** A path-like argument's last two segments; other text clipped. */
function activityHint(key, value) {
  const text = value.replace(/\s+/g, ' ').trim()
  if (text === '') return ''
  if (key === 'path' || key === 'file_path' || key === 'filePath') {
    const parts = text.split(/[\\/]/).filter((part) => part !== '')
    return parts.slice(-2).join('/').slice(0, HINT_MAX)
  }
  return text.slice(0, HINT_MAX)
}

/** The short "what it works on" of one tool call, or an empty string. */
export function toolActivityHint(rawArguments) {
  let args
  try { args = JSON.parse(rawArguments) } catch (_error) { return '' }
  if (args === null || typeof args !== 'object') return ''
  for (const key of ACTIVITY_ARGUMENT_KEYS) {
    if (typeof args[key] === 'string') {
      const hint = activityHint(key, args[key])
      if (hint !== '') return hint
    }
  }
  return ''
}

/** The first text block of an assistant message, collapsed and clipped. */
export function firstText(message) {
  if (message === null || typeof message !== 'object' || !Array.isArray(message.content)) return ''
  for (const block of message.content) {
    if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
      const text = block.text.replace(/\s+/g, ' ').trim()
      if (text !== '') return text.slice(0, SAY_MAX)
    }
  }
  return ''
}

/**
 * Fold one committed session event into an activity entry, or null when the
 * event says nothing about what the agent is doing.
 * @param event - one `session/event` payload: `{ type, seq, time, data }`.
 * @returns an entry for `store.recordGenerationActivity`, or null.
 */
export function activityOfEvent(event) {
  if (event === null || typeof event !== 'object' || typeof event.type !== 'string') return null
  const data = event.data !== null && typeof event.data === 'object' ? event.data : {}
  if (event.type === 'step/start') return { kind: 'think' }
  if (event.type === 'tool/call') {
    if (typeof data.name !== 'string' || data.name === '') return null
    const hint = toolActivityHint(typeof data.arguments === 'string' ? data.arguments : '')
    return {
      kind: 'tool',
      name: data.name.slice(0, 60),
      ...(typeof data.callId === 'string' && data.callId !== '' ? { callId: data.callId } : {}),
      ...(hint !== '' ? { hint } : {}),
    }
  }
  if (event.type === 'tool/result') {
    const message = data.message
    if (message === null || typeof message !== 'object' || typeof message.toolCallId !== 'string') return null
    return { kind: 'tool', name: '', callId: message.toolCallId, done: true, ...(message.isError === true ? { error: true } : {}) }
  }
  if (event.type === 'assistant/message') {
    const text = firstText(data.message)
    return text === '' ? null : { kind: 'say', text }
  }
  if (event.type === 'turn/end') {
    return { kind: 'turn-end', ...(typeof data.reason === 'string' && data.reason !== '' ? { reason: data.reason.slice(0, 40) } : {}) }
  }
  return null
}

/**
 * Characters one live stream frame adds to the generator's current output:
 * text and reasoning deltas count their text, a tool-call delta its argument
 * fragment (the draft arrives as one long tool call). Non-chunk frames and
 * other chunk types count zero.
 * @param frame - one `agent/assistant-stream` frame.
 */
export function streamFrameChars(frame) {
  if (frame === null || typeof frame !== 'object' || frame.type !== 'chunk') return 0
  const chunk = frame.chunk
  if (chunk === null || typeof chunk !== 'object') return 0
  if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') return typeof chunk.text === 'string' ? chunk.text.length : 0
  if (chunk.type === 'tool-call-delta') return typeof chunk.argumentsDelta === 'string' ? chunk.argumentsDelta.length : 0
  return 0
}

/** Least time between two store writes for one generation's stream count. */
export const STREAM_WRITE_INTERVAL = 1000
/** A count jump this large is written even before the interval elapses. */
const STREAM_WRITE_JUMP = 400

/**
 * Follow the generator's live stream for the store: count what the current
 * model call has produced per session and hand the count to the store at most
 * once per interval, since frames arrive many times a second. Only sessions
 * with a live generation are tracked (the store refuses the rest), so chat
 * conversations never accumulate here.
 * @param store - the plan store (`recordGenerationStream`).
 * @param now - clock, for tests.
 * @param interval - minimum milliseconds between two writes.
 * @returns `(sessionId, frame) => void`, the listener's per-frame call.
 */
export function createStreamCounter(store, now = () => Date.now(), interval = STREAM_WRITE_INTERVAL) {
  const counts = new Map()
  return (sessionId, frame) => {
    if (typeof sessionId !== 'string' || sessionId === '' || frame === null || typeof frame !== 'object') return
    let entry = counts.get(sessionId)
    if (frame.type === 'start') {
      // A new model call counts from zero; an unrelated session is refused here.
      if (!store.recordGenerationStream(sessionId, 0)) { counts.delete(sessionId); return }
      counts.set(sessionId, { chars: 0, written: 0, at: now() })
      return
    }
    if (entry === undefined) return
    if (frame.type === 'chunk') entry.chars += streamFrameChars(frame)
    const time = now()
    if (frame.type === 'end' || time - entry.at >= interval || entry.chars - entry.written >= STREAM_WRITE_JUMP) {
      entry.at = time
      entry.written = entry.chars
      if (!store.recordGenerationStream(sessionId, entry.chars)) counts.delete(sessionId)
    }
  }
}
