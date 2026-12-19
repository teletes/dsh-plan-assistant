/**
 * Pure helpers shared by the plan-assistant panel (client.js) and the
 * standalone quick-capture page (quick/page.html): the natural-language
 * parser behind the smart input, the Today slice the panel's timeline draws,
 * and the chip labels for parsed fields. No DOM, no React, no network — the
 * Host serves this file to the quick page as `/plan-assistant/shared.js` and
 * the bundled parity test keeps it equal to the panel's own copy.
 *
 * The parser functions are verbatim copies of client.js's; change both
 * together (test/shared.test.js compares their outputs on a fixture list).
 */

// ── Date helpers ──

/** Two-digit zero padding. */
export function pad2(value) {
  return String(value).padStart(2, '0');
}

/** Local midnight of the given time. */
export function startOfDay(ms) {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Local calendar key 'YYYY-MM-DD' of one epoch in the browser timezone. */
export function dateKeyOf(ms) {
  const date = new Date(ms);
  return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
}

/** True when one time sits at its local day's very end (23:59). */
export function isEndOfDay(ms) {
  const date = new Date(ms);
  return date.getHours() === 23 && date.getMinutes() === 59;
}

/** ISO weekday 1-7 (Monday-Sunday) of one epoch. */
export function isoWeekdayOf(ms) {
  const day = new Date(ms).getDay();
  return day === 0 ? 7 : day;
}

/** Chinese weekday characters to ISO numbers, 1 = Monday. */
export const WEEKDAY_ZH = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7 };

/**
 * Resolve one date phrase — X月X号, YYYY-MM-DD, or MM-DD — to a local
 * calendar key; a month-day already past rolls to next year. Null when the
 * phrase is not a real date.
 */
export function resolveDateToken(token, today) {
  const iso = token.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso !== null) {
    const date = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    return Number.isFinite(date.getTime()) && date.getMonth() === Number(iso[2]) - 1
      ? dateKeyOf(date) : null;
  }
  const monthDay = token.match(/^(\d{1,2})月(\d{1,2})[号日]?$/) || token.match(/^(\d{1,2})[-/](\d{1,2})$/);
  if (monthDay !== null) {
    const month = Number(monthDay[1]);
    const day = Number(monthDay[2]);
    let date = new Date(today.getFullYear(), month - 1, day);
    if (!(month >= 1 && month <= 12) || !(day >= 1 && day <= 31) || date.getMonth() !== month - 1) return null;
    if (date.getTime() < today.getTime()) date = new Date(today.getFullYear() + 1, month - 1, day);
    return dateKeyOf(date);
  }
  return null;
}

/**
 * One clock phrase to 'HH:mm': an optional part-of-day word plus an hour
 * with 点半 / 点M / :MM minutes. Evening hours fold past noon; 晚上12点 and
 * 24点 land on 23:59.
 */
export function clockOf(part, hourRaw, minuteRaw) {
  const hour = Number(hourRaw);
  if (!(hour >= 0 && hour <= 24)) return null;
  let minutes = 0;
  if (minuteRaw === '半') minutes = 30;
  else if (minuteRaw !== undefined && minuteRaw !== '') minutes = Number(minuteRaw);
  if (!(minutes >= 0 && minutes <= 59)) return null;
  let resolved = hour;
  const evening = part === '下午' || part === '傍晚' || part === '晚上' || part === '今晚' || part === '明晚';
  if (evening && resolved < 12) resolved += 12;
  if (part === '中午' && resolved !== 12 && resolved < 7) resolved += 12;
  if ((evening && resolved === 12) || resolved === 24) return '23:59';
  if (resolved > 23) return null;
  return pad2(resolved) + ':' + pad2(minutes);
}

/** One time-atom pattern: part-of-day? + hour + a required 点/:： marker. */
export const CLOCK_ATOM = '(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|今晚|明晚)?(\\d{1,2})(?:[点时](半|[0-5]?\\d)?|[:：]([0-5]\\d))';

// ── Natural-language parsing ──

/**
 * Parse one natural-language todo line into creation fields. Recognized
 * tokens are consumed from the title; a date word directly followed by 的
 * (as in 准备明天的面试) stays part of the title. A single clock is the
 * start time — a point in time — unless a deadline marker or a repeat rule
 * makes it the due time; a range gives start and end. #tag tokens collect
 * into tags. Pure and offline.
 * @returns { text, date, start, end, repeat, until, planId, priority, tags, notes }
 */
export function parseSmartInput(raw, plans, todayStart) {
  const out = { text: '', date: null, start: null, end: null, repeat: null, until: null, planId: null, priority: null, tags: null, notes: null };
  if (typeof raw !== 'string' || raw.trim() === '') return out;
  const today = new Date(todayStart);
  let rest = raw;

  // Notes (content) first: 备注：/内容：/note: takes everything after it,
  // verbatim, so schedule words inside the content never get consumed.
  const notesMatch = rest.match(/(?:备注|内容|note)\s*[:：]\s*/);
  if (notesMatch !== null) {
    out.notes = rest.slice(notesMatch.index + notesMatch[0].length).trim();
    rest = rest.slice(0, notesMatch.index);
  }

  // Plan: 挂到/加入… connectors first, then a known title verbatim.
  const plansList = Array.isArray(plans) ? plans : [];
  const connector = rest.match(/(?:挂到|挂在|加入|放进|放到|归到|归入)([^，。,;；、\s]{1,40}?)(?:这个计划|计划|清单|里|下|中)?(?=[，。,;；、\s]|$)/);
  if (connector !== null) {
    const wanted = connector[1];
    const hit = plansList.find((plan) => plan.title === wanted)
      || plansList.find((plan) => wanted.includes(plan.title) || plan.title.includes(wanted));
    if (hit !== undefined) {
      out.planId = hit.id;
      rest = rest.slice(0, connector.index) + ' ' + rest.slice(connector.index + connector[0].length);
    }
  }
  if (out.planId === null) {
    const byLength = plansList.slice().sort((left, right) => right.title.length - left.title.length);
    for (const plan of byLength) {
      if (plan.title.length >= 2 && rest.includes(plan.title)) {
        out.planId = plan.id;
        rest = rest.split(plan.title).join(' ');
        break;
      }
    }
  }

  // Priority quadrants: p1-p4 / !1-!4 pick directly; the axis keywords
  // combine — 重要且紧急 → q1, 重要 alone → q2, 紧急 alone → q3.
  const prio = rest.match(/(?:^|[\s,，、])(?:p([1-4])|!([1-4]))(?=[\s,，、。;；:：]|$)/i);
  if (prio !== null) {
    const level = prio[1] !== undefined ? prio[1] : prio[2];
    out.priority = 'q' + level;
    rest = rest.slice(0, prio.index) + ' ' + rest.slice(prio.index + prio[0].length);
  } else {
    const both = rest.match(/(?:^|[\s,，、:：])重要[且和与及]?紧急(?=[\s,，、。;；:：]|$)/);
    if (both !== null) {
      out.priority = 'q1';
      rest = rest.slice(0, both.index) + ' ' + rest.slice(both.index + both[0].length);
    } else {
      const axis = (word) => {
        const found = rest.match(new RegExp('(?:^|[\\s,，、:：])' + word + '(?=[\\s,，、。;；:：]|$)'));
        if (found === null) return false;
        rest = rest.slice(0, found.index) + ' ' + rest.slice(found.index + found[0].length);
        return true;
      };
      const important = axis('重要');
      const urgent = axis('紧急');
      if (important || urgent) out.priority = important && urgent ? 'q1' : important ? 'q2' : 'q3';
    }
  }

  // Tags: #tag tokens (several allowed), consumed from the title.
  const tags = [];
  for (;;) {
    const found = rest.match(/(?:^|\s)#([^\s#,，、;；]+)/);
    if (found === null) break;
    const tag = found[1].slice(0, 24);
    if (tag !== '' && !tags.includes(tag) && tags.length < 8) tags.push(tag);
    rest = rest.slice(0, found.index) + ' ' + rest.slice(found.index + found[0].length);
  }
  if (tags.length > 0) out.tags = tags;

  // Until: 直到/截止 + a date phrase.
  const untilMatch = rest.match(/(?:直到|截止)(?:到)?\s*(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}月\d{1,2}[号日]?|\d{1,2}[-/]\d{1,2})/);
  if (untilMatch !== null) {
    const key = resolveDateToken(untilMatch[1], today);
    if (key !== null) {
      out.until = key;
      rest = rest.slice(0, untilMatch.index) + ' ' + rest.slice(untilMatch.index + untilMatch[0].length);
    }
  }

  // Repeat rules, most specific pattern first.
  const interval = rest.match(/每\s*(\d{1,3})\s*天/);
  const weekly = rest.match(/每\s*(?:个)?(?:周|星期|礼拜)([一二三四五六日天]+)/);
  const monthly = rest.match(/每\s*(?:个)?月\s*(\d{1,2})\s*[号日]/);
  if (interval !== null) {
    const days = Number(interval[1]);
    if (days >= 1 && days <= 365) {
      out.repeat = { freq: 'interval', days };
      rest = rest.slice(0, interval.index) + ' ' + rest.slice(interval.index + interval[0].length);
    }
  } else if (weekly !== null) {
    const weekdays = [...new Set(weekly[1].split('').map((ch) => WEEKDAY_ZH[ch]).filter(Number.isFinite))].sort((left, right) => left - right);
    if (weekdays.length > 0) {
      out.repeat = { freq: 'weekly', weekdays };
      rest = rest.slice(0, weekly.index) + ' ' + rest.slice(weekly.index + weekly[0].length);
    }
  } else if (monthly !== null) {
    const day = Number(monthly[1]);
    if (day >= 1 && day <= 31) {
      out.repeat = { freq: 'monthly', day };
      rest = rest.slice(0, monthly.index) + ' ' + rest.slice(monthly.index + monthly[0].length);
    }
  } else if (/每\s*(?:个)?工作日/.test(rest)) {
    out.repeat = { freq: 'weekly', weekdays: [1, 2, 3, 4, 5] };
    rest = rest.replace(/每\s*(?:个)?工作日/, ' ');
  } else if (/每\s*(?:天|日)/.test(rest)) {
    out.repeat = { freq: 'daily' };
    rest = rest.replace(/每\s*(?:天|日)/, ' ');
  }

  // Time range first (its hyphen must not read as a numeric date). The
  // second atom inherits the first's part-of-day when it carries none.
  const range = rest.match(new RegExp(CLOCK_ATOM + '\\s*(?:到|至|-|–|—)\\s*' + CLOCK_ATOM));
  if (range !== null) {
    const first = clockOf(range[1], range[2], range[3] !== undefined ? range[3] : range[4]);
    const secondPart = range[5] !== undefined ? range[5] : range[1];
    const second = clockOf(secondPart, range[6], range[7] !== undefined ? range[7] : range[8]);
    if (first !== null && second !== null) {
      out.start = first;
      out.end = second;
      rest = rest.slice(0, range.index) + ' ' + rest.slice(range.index + range[0].length);
    }
  }
  if (out.start === null) {
    // A bare clock is when the thing happens — a point in time, as in
    // "晚上7点半提醒我吃饭" — so it becomes the start time and the reminder
    // fires then. Two exceptions keep it as the due time: a deadline marker
    // around the clock (7点半前 / 7点半之前 / 截止7点半 / by 7:30 — a bare 前
    // only when it does not open a word of its own, so "7点半前往机场" keeps
    // 前往 in the title), and a recurring todo, whose rounds anchor on their
    // due time.
    const single = rest.match(new RegExp('(截止|deadline|by)?\\s*' + CLOCK_ATOM + '\\s*(之前|以前)?', 'i'));
    if (single !== null) {
      const clock = clockOf(single[2], single[3], single[4] !== undefined ? single[4] : single[5]);
      if (clock !== null) {
        const after = rest.slice(single.index + single[0].length);
        const bareBefore = /^前(?![往面期边方后])/.test(after);
        const deadline = single[1] !== undefined || single[6] !== undefined || bareBefore;
        if (deadline || out.repeat !== null) out.end = clock;
        else out.start = clock;
        rest = rest.slice(0, single.index) + ' ' + (bareBefore ? after.slice(1) : after);
      }
    }
  }

  // Day words; a token directly followed by 的 stays in the title.
  const dayWords = [
    { re: /大后天/, days: 3 },
    { re: /后天/, days: 2 },
    { re: /明天|明晚/, days: 1 },
    { re: /今天|今晚/, days: 0 },
  ];
  for (const word of dayWords) {
    const found = rest.match(word.re);
    if (found !== null && rest[found.index + found[0].length] !== '的') {
      const date = new Date(todayStart);
      date.setDate(date.getDate() + word.days);
      out.date = dateKeyOf(date.getTime());
      rest = rest.slice(0, found.index) + ' ' + rest.slice(found.index + found[0].length);
      break;
    }
  }
  if (out.date === null) {
    const week = rest.match(/(下)?(?:周|星期|礼拜)([一二三四五六日天])/);
    if (week !== null && rest[week.index + week[0].length] !== '的') {
      const wanted = WEEKDAY_ZH[week[2]];
      const current = isoWeekdayOf(todayStart);
      let delta = wanted - current;
      if (week[1] !== undefined) delta += 7;
      else if (delta < 0) delta += 7;
      const date = new Date(todayStart);
      date.setDate(date.getDate() + delta);
      out.date = dateKeyOf(date.getTime());
      rest = rest.slice(0, week.index) + ' ' + rest.slice(week.index + week[0].length);
    }
  }
  if (out.date === null) {
    const numeric = rest.match(/\d{4}-\d{1,2}-\d{1,2}|\d{1,2}月\d{1,2}[号日]?|\d{1,2}[-/]\d{1,2}/);
    if (numeric !== null) {
      const key = resolveDateToken(numeric[0], today);
      if (key !== null) {
        out.date = key;
        rest = rest.slice(0, numeric.index) + ' ' + rest.slice(numeric.index + numeric[0].length);
      }
    }
  }

  // Tidy the leftover title: strip repeat filler and edge separators.
  if (out.repeat !== null) {
    rest = rest.replace(/(?:，|,|、|\s)*(?:循环|重复)(?=\s|，|,|、|$)/g, ' ');
  }
  out.text = rest.replace(/\s+/g, ' ')
    .replace(/^[\s，,、;；]+/, '')
    .replace(/[\s，,、;；]+$/, '')
    .trim();
  return out;
}

/**
 * Parse one plan-creation line: the title plus an optional 截止/之前 date
 * that becomes the deadline. Pure and offline.
 */
export function parseSmartPlanInput(raw, todayStart) {
  const out = { title: '', deadline: null };
  if (typeof raw !== 'string' || raw.trim() === '') return out;
  let rest = raw;
  const match = rest.match(/(?:截止|之前|到期)(?:时间|日期)?\s*(?:到)?\s*(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}月\d{1,2}[号日]?|\d{1,2}[-/]\d{1,2})/);
  if (match !== null) {
    out.deadline = resolveDateToken(match[1], new Date(todayStart));
    rest = rest.slice(0, match.index) + ' ' + rest.slice(match.index + match[0].length);
  }
  out.title = rest.replace(/\s+/g, ' ')
    .replace(/^[\s，,、;；]+/, '')
    .replace(/[\s，,、;；]+$/, '')
    .trim();
  return out;
}

/**
 * Resolve the creation forms' date/start/end inputs into the stored due
 * and start. A date with no times is due at its day's very end; a
 * cross-midnight block (end at or before start) rolls its due to the next
 * day; non-finite values drop out. Pure and offline.
 */
export function resolveTimes(date, start, end) {
  let due = null;
  let startMs = null;
  if (date !== '' && end !== '') due = new Date(date + 'T' + end).getTime();
  if (date !== '' && start !== '') startMs = new Date(date + 'T' + start).getTime();
  if (due === null && startMs === null && date !== '') due = new Date(date + 'T23:59:59.999').getTime();
  if (due !== null && startMs !== null && Number.isFinite(due) && Number.isFinite(startMs) && due <= startMs) {
    const rolled = new Date(due);
    rolled.setDate(rolled.getDate() + 1);
    due = rolled.getTime();
  }
  if (due !== null && !Number.isFinite(due)) due = null;
  if (startMs !== null && !Number.isFinite(startMs)) startMs = null;
  return { due, start: startMs };
}

/** One tags input line (space- or comma-separated) into a clean array. */
export function parseTagsInput(raw) {
  if (typeof raw !== 'string') return [];
  const tags = [];
  for (const piece of raw.split(/[\s,，、]+/)) {
    const tag = piece.replace(/^#+/, '').trim().slice(0, 24);
    if (tag !== '' && !tags.includes(tag) && tags.length < 8) tags.push(tag);
  }
  return tags;
}

// ── Chip labels ──

/** Localized label of one stored repeat rule, for badges and tooltips. */
export function repeatText(repeat, t) {
  if (repeat === undefined) return null;
  let label;
  if (repeat.freq === 'daily') label = t('repeat.daily');
  else if (repeat.freq === 'weekly') {
    const names = t('repeat.weekdays').split(',');
    label = t('repeat.weekly', { days: (repeat.weekdays || []).map((day) => names[day - 1] || String(day)).join(',') });
  } else if (repeat.freq === 'interval') label = t('repeat.interval', { days: repeat.days });
  else if (repeat.freq === 'monthly') label = t('repeat.monthly', { day: repeat.day });
  else label = t('repeat.badge');
  if (repeat.until !== undefined) label += t('repeat.until', { date: repeat.until });
  return label;
}

/** One day-start as a human label: 今天/明天/昨天 or a short locale date. */
export function dayLabelOf(dayStart, todayStart, t) {
  const days = Math.round((dayStart - todayStart) / 86400000);
  if (days === 0) return t('tab.today');
  if (days === 1) return t('day.tomorrow');
  if (days === -1) return t('day.yesterday');
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', weekday: 'short' })
    .format(new Date(dayStart));
}

/** One day-start as a compact numeric date (12/14) in the browser locale. */
export function shortDateOf(dayStart) {
  return new Intl.DateTimeFormat(undefined, { month: 'numeric', day: 'numeric' }).format(new Date(dayStart));
}

/**
 * The parsed-field chips shown under the smart line: the date (今天/明天
 * prefixed when near), the time block, the repeat rule, the priority
 * quadrant, and #tags — only the fields that are set, each as
 * { key, label, value } where label is the muted field name or null.
 */
export function fieldChipsOf(fields, todayStart, t) {
  const chips = [];
  if (typeof fields.date === 'string' && fields.date !== '') {
    const dayStart = startOfDay(new Date(fields.date + 'T00:00').getTime());
    if (Number.isFinite(dayStart)) {
      const days = Math.round((dayStart - todayStart) / 86400000);
      const near = days === 0 || days === 1 || days === -1 ? dayLabelOf(dayStart, todayStart, t) + ' ' : '';
      chips.push({ key: 'date', label: t('field.date'), value: near + shortDateOf(dayStart) });
    }
  }
  if (fields.start || fields.end) {
    const both = fields.start && fields.end;
    chips.push({ key: 'time', label: null, value: both ? fields.start + ' – ' + fields.end : (fields.end || fields.start) });
  }
  if (fields.repeat) {
    const label = repeatText(fields.repeat, t);
    if (label !== null) chips.push({ key: 'repeat', label: null, value: label });
  }
  if (fields.priority) {
    chips.push({ key: 'priority', label: null, value: 'P' + fields.priority.slice(1) + ' ' + t('priority.' + fields.priority) });
  }
  for (const tag of Array.isArray(fields.tags) ? fields.tags : []) {
    chips.push({ key: 'tag:' + tag, label: null, value: '#' + tag });
  }
  return chips;
}

// ── The Today slice ──

/** Sort rank per Eisenhower quadrant; unset sorts last within the same due time. */
export const PRIORITY_RANK = { q1: 0, q2: 1, q3: 2, q4: 3 };

/** Sort rank of one todo's priority; unset sorts last. */
export const priorityRankOf = (todo) => PRIORITY_RANK[todo.priority] ?? 3;

/** A day's slice anchors on due, falling back to start for start-only todos. */
export const anchorOf = (todo) => (todo.due !== undefined ? todo.due : todo.start);

/**
 * The panel's Today view in one shape: the overdue triage list, the day's
 * pinned todos, the day's open rows, the day's done rows, and the id of the
 * next upcoming time block. Mirrors PlanPanel's own slice so the quick page
 * and the panel always group the same way.
 * @param todos - the store's todo list.
 * @param now - current epoch milliseconds.
 * @param viewDayStart - optional local midnight of the day to show; today by default.
 */
export function todayModel(todos, now, viewDayStart) {
  const todayStart = startOfDay(now);
  const dayStart = viewDayStart === undefined ? todayStart : viewDayStart;
  const dayEndDate = new Date(dayStart);
  dayEndDate.setDate(dayEndDate.getDate() + 1);
  const dayEnd = dayEndDate.getTime();
  const viewingToday = dayStart === todayStart;
  const list = Array.isArray(todos) ? todos : [];
  // One definition of overdue everywhere: due < now. A block that slips
  // mid-day leaves the day group and joins the triage group.
  const overdue = list
    .filter((todo) => !todo.done && todo.pinned !== true && todo.due !== undefined && todo.due < now)
    .sort((left, right) => {
      const leftRank = priorityRankOf(left);
      const rightRank = priorityRankOf(right);
      if (leftRank !== rightRank) return leftRank - rightRank;
      return left.due - right.due;
    });
  const dayTodos = list.filter((todo) => {
    const anchor = anchorOf(todo);
    return anchor !== undefined && anchor >= dayStart && anchor < dayEnd;
  });
  const rows = dayTodos
    .filter((todo) => !todo.done && todo.pinned !== true && (!viewingToday || todo.due === undefined || todo.due >= now))
    .sort((left, right) => anchorOf(left) - anchorOf(right));
  // The pinned slice: this day's open pinned todos, manually ordered — the
  // pinned group is their home, so the timeline excludes them.
  const pinned = dayTodos
    .filter((todo) => !todo.done && todo.pinned === true && (!viewingToday || todo.due === undefined || todo.due >= now))
    .sort((left, right) => {
      const leftOrder = left.order !== undefined ? left.order : Number.POSITIVE_INFINITY;
      const rightOrder = right.order !== undefined ? right.order : Number.POSITIVE_INFINITY;
      if (leftOrder !== rightOrder) return leftOrder - rightOrder;
      return anchorOf(left) - anchorOf(right);
    });
  const done = dayTodos.filter((todo) => todo.done).sort((left, right) => anchorOf(left) - anchorOf(right));
  // The day's next time-blocked todo: the nearest upcoming start. Only
  // today has a "next" — a past or future day is being browsed, not lived.
  let nextUpId = null;
  if (viewingToday) {
    let nextUpStart = Number.POSITIVE_INFINITY;
    for (const todo of list) {
      if (todo.done || todo.start === undefined || todo.start <= now || todo.start >= dayEnd) continue;
      if (todo.start < nextUpStart) {
        nextUpStart = todo.start;
        nextUpId = todo.id;
      }
    }
  }
  return { todayStart, dayStart, overdue, pinned, rows, done, nextUpId, viewingToday };
}

/** The row states the panel marks: overdue, in progress, next up. */
export function rowFlags(todo, now, nextUpId) {
  const isOverdue = !todo.done && todo.due !== undefined && todo.due < now;
  const inProgress = !todo.done && todo.start !== undefined && todo.start <= now
    && (todo.due === undefined || todo.due > now);
  return { isOverdue, inProgress, isNext: !todo.done && !inProgress && todo.id === nextUpId };
}

/** The time-column text for one row: a same-day clock range, a start clock, or the due clock. */
export function clockChip(todo, now) {
  if (todo.start !== undefined && todo.due !== undefined) {
    const from = new Date(todo.start);
    const to = new Date(todo.due);
    if (startOfDay(todo.start) === startOfDay(todo.due)) {
      return pad2(from.getHours()) + ':' + pad2(from.getMinutes()) + '–' + pad2(to.getHours()) + ':' + pad2(to.getMinutes());
    }
    return null;
  }
  if (todo.start !== undefined) {
    const from = new Date(todo.start);
    return pad2(from.getHours()) + ':' + pad2(from.getMinutes()) + ' →';
  }
  if (todo.due !== undefined) {
    const to = new Date(todo.due);
    return pad2(to.getHours()) + ':' + pad2(to.getMinutes());
  }
  return null;
}

// ── Statistics over the completion ledger (schema v12) ──
//
// Every number the Stats tab, the weekly review, and the plan tool's `stats`
// action show comes from here, computed from `{ plans, todos, completions }`
// and a clock. The Host runs it (GET /api/plan-assistant/stats); the panel
// only renders. The one exception is the Today heading, whose week count and
// streak client.js mirrors in a small function that test/shared.test.js keeps
// equal to `headingStats` below.

export const STATS_PERIODS = ['week', 'month', 'year'];
/** Days of history a period needs before trends and comparisons are shown. */
export const MIN_RECORDED_DAYS = 7;
/** Fewer scheduled tasks than this: the completion rate reads "3 / 4" without a percentage. */
export const MIN_RATE_DENOMINATOR = 5;
/** One day in milliseconds; day walks go through calendar dates, never through this. */
export const DAY_MS = 24 * 60 * 60 * 1000;
/** Longest planned block that counts toward the planned minutes (a guard against bad data). */
const MAX_BLOCK_MS = 16 * 60 * 60 * 1000;
/** Insight ids in display priority; a screen shows at most the first three. */
export const INSIGHT_IDS = ['plan-behind', 'carry-over', 'q1-heavy', 'streak-best', 'q2-up', 'peak-day', 'steady-weekday', 'gap-month', 'time-peak'];

/**
 * The heat level of one day's completion count, 0–4. Fixed thresholds, not
 * percentiles: a personal day's count has a stable range, so the same color
 * should mean the same thing this year and next. The year grid (10px cells)
 * bins tighter than the month calendar's large cells.
 */
export function heatLevelOf(count, period = 'year') {
  const value = Number.isFinite(count) && count > 0 ? count : 0;
  if (period === 'year') return value >= 10 ? 4 : value >= 6 ? 3 : value >= 3 ? 2 : value >= 1 ? 1 : 0;
  return value >= 12 ? 4 : value >= 8 ? 3 : value >= 4 ? 2 : value >= 1 ? 1 : 0;
}

/** `ms` moved by whole local calendar days (safe across DST changes). */
export function addDays(ms, count) {
  const date = new Date(ms);
  date.setDate(date.getDate() + count);
  return date.getTime();
}

/** The local calendar key 'YYYY-MM' of one epoch. */
function monthKeyOf(ms) {
  const date = new Date(ms);
  return date.getFullYear() + '-' + pad2(date.getMonth() + 1);
}

/** [from, to) of one period in local time: a Monday-start week, a calendar month, or a calendar year. */
export function periodRange(period, anchor) {
  if (period === 'month') {
    const date = new Date(anchor);
    return { from: new Date(date.getFullYear(), date.getMonth(), 1).getTime(), to: new Date(date.getFullYear(), date.getMonth() + 1, 1).getTime() };
  }
  if (period === 'year') {
    const date = new Date(anchor);
    return { from: new Date(date.getFullYear(), 0, 1).getTime(), to: new Date(date.getFullYear() + 1, 0, 1).getTime() };
  }
  const from = addDays(anchor, -((new Date(anchor).getDay() + 6) % 7));
  return { from: startOfDay(from), to: startOfDay(addDays(from, 7)) };
}

/** The anchor moved `delta` periods (whole weeks, calendar months, or years), keeping the clock time. */
export function shiftAnchor(period, anchor, delta) {
  if (period === 'week') return addDays(anchor, 7 * delta);
  const date = new Date(anchor);
  // The first of the month first, so the 31st never rolls over into the next month.
  const day = date.getDate();
  date.setDate(1);
  if (period === 'month') date.setMonth(date.getMonth() + delta);
  else date.setFullYear(date.getFullYear() + delta);
  const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(day, lastDay));
  return date.getTime();
}

/** The day a completion or todo was scheduled on, by its first due time or its start; undefined when neither is in range. */
function scheduledDayOf(record, inRange) {
  if (inRange(record.firstDue)) return startOfDay(record.firstDue);
  if (inRange(record.start)) return startOfDay(record.start);
  return undefined;
}

/** Completed entries (kind other than 'skip') of a ledger. */
export function completesOf(completions) {
  return completions.filter((entry) => entry.kind !== 'skip');
}

/**
 * The Today heading's two numbers: completions of the current Monday-start
 * week, and the streak of consecutive days with a completion — counting back
 * from today (or yesterday when today has none yet), skipping days nothing
 * was scheduled on, stopping at the first scheduled day without a completion
 * or at the oldest record. `completions` is any array of `{ at, kind?, firstDue?, start? }`
 * entries; a plain todo list with `doneAt` is accepted through `firstDue`/`start`.
 */
export function headingStats(completions, now) {
  const entries = Array.isArray(completions) ? completions : [];
  const completes = completesOf(entries);
  const todayStart = startOfDay(now);
  const week = periodRange('week', now);
  const weekCount = completes.filter((entry) => entry.at >= week.from && entry.at < week.to).length;
  const active = new Set(completes.map((entry) => startOfDay(entry.at)));
  const scheduled = new Set();
  for (const entry of entries) {
    const day = scheduledDayOf(entry, () => true);
    if (day !== undefined) scheduled.add(day);
  }
  const floor = completes.length > 0 ? startOfDay(Math.min(...completes.map((entry) => entry.at))) : todayStart;
  let cursor = todayStart;
  if (!active.has(cursor)) cursor = addDays(cursor, -1);
  let streak = 0;
  while (cursor >= floor && streak < 3660) {
    if (active.has(cursor)) streak += 1;
    else if (scheduled.has(cursor)) break;
    cursor = addDays(cursor, -1);
  }
  return { weekCount, streak };
}

/**
 * Every statistic of one period. Pure over `state = { plans, todos,
 * completions }`; `options = { period, anchor, now }` (the clock defaults to
 * Date.now, the anchor to the clock). Numbers that need a comparison or a
 * trend are still computed — the caller hides them while `recordedDays <
 * MIN_RECORDED_DAYS` — but `previous` and the comparison insights are only
 * produced for a fully recorded previous period.
 */
export function computeStats(state, options = {}) {
  const now = typeof options.now === 'number' ? options.now : Date.now();
  const period = STATS_PERIODS.includes(options.period) ? options.period : 'week';
  const anchor = typeof options.anchor === 'number' ? options.anchor : now;
  const todos = Array.isArray(state.todos) ? state.todos : [];
  const plans = Array.isArray(state.plans) ? state.plans : [];
  const completions = Array.isArray(state.completions) ? state.completions : [];
  const completes = completesOf(completions);
  const todayStart = startOfDay(now);
  const range = periodRange(period, anchor);
  const firstRecorded = completes.length > 0 ? Math.min(...completes.map((entry) => entry.at)) : undefined;
  const recordedDays = firstRecorded === undefined ? 0 : Math.round((todayStart - startOfDay(firstRecorded)) / DAY_MS) + 1;
  const planTitle = new Map(plans.map((plan) => [plan.id, plan.title]));

  // Days with a completion, and days anything was scheduled on (todos,
  // completion snapshots, and skipped rounds alike), over the whole history.
  const activeDays = new Set(completes.map((entry) => startOfDay(entry.at)));
  const scheduledDays = new Set();
  for (const todo of todos) {
    if (todo.firstDue !== undefined) scheduledDays.add(startOfDay(todo.firstDue));
    if (todo.start !== undefined) scheduledDays.add(startOfDay(todo.start));
  }
  for (const entry of completions) {
    if (entry.firstDue !== undefined) scheduledDays.add(startOfDay(entry.firstDue));
    if (entry.start !== undefined) scheduledDays.add(startOfDay(entry.start));
  }

  /** The numbers of one [from, to) range. */
  function periodNumbers(from, to) {
    const inRange = (ms) => ms !== undefined && ms >= from && ms < to;
    const done = completes.filter((entry) => entry.at >= from && entry.at < to);
    const withDue = done.filter((entry) => entry.firstDue !== undefined);
    const onTime = withDue.filter((entry) => entry.at <= entry.firstDue);
    const late = withDue.filter((entry) => entry.at > entry.firstDue);
    const carried = late.filter((entry) => entry.firstDue < from);
    const plannedMinutes = Math.round(done.reduce((sum, entry) => (
      entry.start !== undefined && entry.due !== undefined
        ? sum + Math.min(MAX_BLOCK_MS, Math.max(0, entry.due - entry.start))
        : sum
    ), 0) / 60000);
    // Completion rate: what was scheduled for the range (by its first due
    // time) and is done by now — present todos by their state, todos that
    // left the list by their ledger entry.
    const present = new Set(todos.map((todo) => todo.id));
    const seen = new Set();
    let scheduled = 0;
    let scheduledDone = 0;
    const consider = (id, isDone) => {
      if (seen.has(id)) return;
      seen.add(id);
      scheduled += 1;
      if (isDone) scheduledDone += 1;
    };
    for (const todo of todos) if (inRange(todo.firstDue)) consider(todo.id, todo.done === true);
    for (const entry of completes) if (!present.has(entry.todoId) && inRange(entry.firstDue)) consider(entry.todoId, true);
    const quadrants = { q1: 0, q2: 0, q3: 0, q4: 0, none: 0 };
    const tagCounts = new Map();
    const planCounts = new Map();
    const hours = new Array(12).fill(0);
    for (const entry of done) {
      quadrants[entry.priority !== undefined && quadrants[entry.priority] !== undefined ? entry.priority : 'none'] += 1;
      const tags = Array.isArray(entry.tags) && entry.tags.length > 0 ? entry.tags : [''];
      for (const tag of tags) tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
      const planKey = entry.planId === undefined ? '' : entry.planId;
      planCounts.set(planKey, (planCounts.get(planKey) || 0) + 1);
      hours[Math.min(11, Math.floor(new Date(entry.at).getHours() / 2))] += 1;
    }
    const dayLimit = Math.min(to - 1, now);
    const scheduledInRange = [...scheduledDays].filter((day) => day >= from && day <= dayLimit).length;
    const activeInRange = [...activeDays].filter((day) => day >= from && day < to);
    const activeScheduled = activeInRange.filter((day) => scheduledDays.has(day)).length;
    const postponeTotal = done.reduce((sum, entry) => sum + (Number.isFinite(entry.postponeCount) ? entry.postponeCount : 0), 0);
    const carry = todos.filter((todo) => !todo.done && inRange(todo.firstDue) && todo.firstDue <= dayLimit);
    // The period's days that had anything scheduled on them (rest days are the others).
    const scheduledKeys = [...scheduledDays].filter((day) => day >= from && day < to).sort((left, right) => left - right).map((day) => dateKeyOf(day));
    return {
      completed: done.length,
      blocks: done.filter((entry) => entry.start !== undefined && entry.due !== undefined).length,
      plannedMinutes,
      completionRate: { done: scheduledDone, scheduled, pct: scheduled >= MIN_RATE_DENOMINATOR ? Math.round((scheduledDone / scheduled) * 100) : undefined },
      onTimeRate: { onTime: onTime.length, of: withDue.length, pct: withDue.length > 0 ? Math.round((onTime.length / withDue.length) * 100) : undefined },
      lateCompleted: late.length,
      carriedOver: carried.length,
      activeDays: activeInRange.length,
      activeScheduled,
      scheduledDays: scheduledInRange,
      avgPerActiveDay: activeInRange.length > 0 ? Math.round((done.length / activeInRange.length) * 10) / 10 : 0,
      postponeTotal,
      postponeAvg: done.length > 0 ? Math.round((postponeTotal / done.length) * 10) / 10 : 0,
      quadrants,
      tags: [...tagCounts.entries()].map(([key, count]) => ({ key, count })).sort((left, right) => right.count - left.count || (left.key < right.key ? -1 : 1)),
      plans: [...planCounts.entries()].map(([key, count]) => ({ planId: key === '' ? undefined : key, title: key === '' ? undefined : planTitle.get(key), count })).sort((left, right) => right.count - left.count),
      hours,
      // Every day of the range with its completions (the year grid draws these).
      days: (() => {
        const byDay = new Map()
        for (const entry of done) {
          const key = dateKeyOf(entry.at)
          const point = byDay.get(key) ?? { key, count: 0, onTime: 0, late: 0 }
          point.count += 1
          if (entry.firstDue !== undefined && entry.at > entry.firstDue) point.late += 1
          else point.onTime += 1
          byDay.set(key, point)
        }
        const list = []
        for (let day = from; day < to; day = addDays(day, 1)) {
          const key = dateKeyOf(day)
          list.push(byDay.get(key) ?? { key, count: 0, onTime: 0, late: 0 })
        }
        return list
      })(),
      scheduledKeys,
      carryOver: { open: carry.length, overdue: carry.filter((todo) => todo.firstDue < todayStart).length },
    };
  }

  // Trend: one point per day (week, month) or per month (year).
  const trend = [];
  if (period === 'year') {
    for (let month = 0; month < 12; month += 1) {
      const from = new Date(new Date(range.from).getFullYear(), month, 1).getTime();
      trend.push({ key: monthKeyOf(from), count: 0, onTime: 0, late: 0 });
    }
    for (const entry of completes) {
      if (entry.at < range.from || entry.at >= range.to) continue;
      const point = trend[new Date(entry.at).getMonth()];
      point.count += 1;
      if (entry.firstDue !== undefined && entry.at > entry.firstDue) point.late += 1;
      else point.onTime += 1;
    }
  } else {
    for (let day = range.from; day < range.to; day = addDays(day, 1)) trend.push({ key: dateKeyOf(day), count: 0, onTime: 0, late: 0 });
    const indexOf = new Map(trend.map((point, index) => [point.key, index]));
    for (const entry of completes) {
      if (entry.at < range.from || entry.at >= range.to) continue;
      const point = trend[indexOf.get(dateKeyOf(entry.at))];
      if (point === undefined) continue;
      point.count += 1;
      if (entry.firstDue !== undefined && entry.at > entry.firstDue) point.late += 1;
      else point.onTime += 1;
    }
  }

  // Streak and the longest run: a day with a completion extends a run, a
  // scheduled day without one ends it, a day nothing was scheduled on is
  // skipped. Today counts while it still has time left only through yesterday.
  const floor = firstRecorded === undefined ? todayStart : startOfDay(firstRecorded);
  let streak = 0;
  let cursor = activeDays.has(todayStart) ? todayStart : addDays(todayStart, -1);
  while (cursor >= floor && streak < 3660) {
    if (activeDays.has(cursor)) streak += 1;
    else if (scheduledDays.has(cursor)) break;
    cursor = addDays(cursor, -1);
  }
  let longest = 0;
  let longestPrior = 0;
  let run = 0;
  for (let day = floor; day < todayStart; day = addDays(day, 1)) {
    run = activeDays.has(day) ? run + 1 : scheduledDays.has(day) ? 0 : run;
    longestPrior = Math.max(longestPrior, run);
  }
  longest = Math.max(longestPrior, streak);

  // Plan health: progress against elapsed time, and the finish date the
  // last two weeks' pace projects.
  const planHealth = plans.map((plan) => {
    const steps = todos.filter((todo) => todo.planId === plan.id);
    if (steps.length === 0 || plan.done === true) return null;
    const doneSteps = steps.filter((step) => step.done === true).length;
    const anchors = steps.map((step) => step.firstDue ?? step.due ?? step.start).filter((ms) => ms !== undefined);
    const start = Math.min(plan.createdAt ?? Infinity, ...anchors);
    const elapsed = plan.deadline !== undefined && Number.isFinite(start) && plan.deadline > start
      ? Math.min(1, Math.max(0, (now - start) / (plan.deadline - start)))
      : undefined;
    const recent = completes.filter((entry) => entry.planId === plan.id && entry.at >= now - 14 * DAY_MS).length;
    const velocity = recent / 14;
    const remaining = steps.length - doneSteps;
    let status = 'starting';
    if (steps.length >= 5 && elapsed !== undefined && elapsed >= 0.15) {
      const progress = doneSteps / steps.length;
      status = progress >= elapsed + 0.05 ? 'ahead' : progress <= elapsed - 0.05 ? 'behind' : 'on-track';
    }
    return {
      planId: plan.id,
      title: plan.title,
      started: Number.isFinite(start) ? start : undefined,
      total: steps.length,
      done: doneSteps,
      progress: doneSteps / steps.length,
      elapsed,
      status,
      recent,
      eta: velocity > 0 ? now + (remaining / velocity) * DAY_MS : undefined,
      deadline: plan.deadline,
    };
  }).filter((health) => health !== null);

  const current = periodNumbers(range.from, range.to);
  const previousRange = periodRange(period, shiftAnchor(period, anchor, -1));
  const previous = firstRecorded !== undefined && startOfDay(firstRecorded) <= previousRange.from && previousRange.to <= now
    ? periodNumbers(previousRange.from, previousRange.to)
    : null;

  // Insights: facts worth a sentence, as ids plus the numbers the locale
  // strings fill in. The panel and the tool show at most three.
  const insights = [];
  const behind = planHealth.find((health) => health.status === 'behind');
  if (behind !== undefined) {
    insights.push({ id: 'plan-behind', params: { planId: behind.planId, title: behind.title, deadline: behind.deadline, eta: behind.eta } });
  }
  if (current.completed >= 5 && current.lateCompleted / current.completed >= 0.3) {
    insights.push({ id: 'carry-over', params: { late: current.lateCompleted, carried: current.carriedOver } });
  }
  if (current.completed >= 10 && current.quadrants.q1 / current.completed >= 0.5) {
    const q2Open = todos.filter((todo) => !todo.done && todo.priority === 'q2').length;
    insights.push({ id: 'q1-heavy', params: { q1: current.quadrants.q1, q2: current.quadrants.q2, q2Open } });
  }
  if (streak >= 2 && streak > longestPrior) insights.push({ id: 'streak-best', params: { streak } });
  if (previous !== null && current.completed > 0) {
    const share = (numbers) => numbers.quadrants.q2 / Math.max(1, numbers.completed);
    const before = Math.round(share(previous) * 100);
    const after = Math.round(share(current) * 100);
    if (after - before >= 3) insights.push({ id: 'q2-up', params: { before, after } });
  }
  if (recordedDays >= MIN_RECORDED_DAYS && current.completed > 0) {
    const peak = trend.reduce((best, point) => (point.count > best.count ? point : best), trend[0]);
    if (peak !== undefined && peak.count > 0) {
      insights.push({ id: 'peak-day', params: { key: peak.key, count: peak.count, share: Math.round((peak.count / current.completed) * 100) } });
    }
    if (recordedDays >= 14) {
      const peakHour = current.hours.indexOf(Math.max(...current.hours));
      if (current.hours[peakHour] / current.completed >= 0.3) {
        insights.push({ id: 'time-peak', params: { from: peakHour * 2, to: peakHour * 2 + 2, count: current.hours[peakHour] } });
      }
    }
  }
  // Two year-scale facts, once there are four recorded weeks to lean on: the
  // weekday that nearly always had a completion, and a month with a run of
  // empty workdays.
  if (recordedDays >= 28) {
    const weekdayTotals = new Array(8).fill(0)
    const weekdayActive = new Array(8).fill(0)
    const weekdayCounts = new Array(8).fill(0)
    const monthGaps = new Map()
    const monthWorkdays = new Map()
    const monthLate = new Map()
    // Completions per day over the whole history (the weekday average).
    const historyCounts = new Map()
    for (const entry of completes) {
      const key = dateKeyOf(entry.at)
      historyCounts.set(key, (historyCounts.get(key) ?? 0) + 1)
    }
    let cursorDay = floor
    while (cursorDay < todayStart) {
      const weekday = isoWeekdayOf(cursorDay)
      weekdayTotals[weekday] += 1
      const active = activeDays.has(cursorDay)
      if (active) weekdayActive[weekday] += 1
      weekdayCounts[weekday] += historyCounts.get(dateKeyOf(cursorDay)) ?? 0
      if (weekday <= 5) {
        const month = dateKeyOf(cursorDay).slice(0, 7)
        monthWorkdays.set(month, (monthWorkdays.get(month) ?? 0) + 1)
        if (!active) monthGaps.set(month, (monthGaps.get(month) ?? 0) + 1)
      }
      cursorDay = addDays(cursorDay, 1)
    }
    let bestWeekday
    for (let weekday = 1; weekday <= 7; weekday += 1) {
      if (weekdayTotals[weekday] < 4) continue
      const share = weekdayActive[weekday] / weekdayTotals[weekday]
      if (share >= 0.9 && (bestWeekday === undefined || share > bestWeekday.share)) {
        bestWeekday = { weekday, share, total: weekdayTotals[weekday], avg: Math.round((weekdayCounts[weekday] / weekdayTotals[weekday]) * 10) / 10 }
      }
    }
    if (bestWeekday !== undefined) {
      insights.push({ id: 'steady-weekday', params: { weekday: bestWeekday.weekday, total: bestWeekday.total, avg: bestWeekday.avg } });
    }
    for (const entry of completes) {
      if (entry.firstDue !== undefined && entry.at > entry.firstDue && entry.at >= floor) {
        const month = dateKeyOf(entry.at).slice(0, 7)
        monthLate.set(month, (monthLate.get(month) ?? 0) + 1)
      }
    }
    // A month stands out when at least five workdays are empty and they make
    // up 40% of its workdays — a weekday the user never records on (every
    // Friday off, say) stays below that line.
    const gapMonth = [...monthGaps.entries()]
      .filter(([month, count]) => count >= 5 && count / Math.max(1, monthWorkdays.get(month) ?? 1) >= 0.4)
      .sort((left, right) => right[1] - left[1] || (left[0] < right[0] ? -1 : 1))[0]
    if (gapMonth !== undefined) {
      insights.push({ id: 'gap-month', params: { month: gapMonth[0], count: gapMonth[1], late: monthLate.get(gapMonth[0]) ?? 0 } });
    }
  }
  insights.sort((left, right) => INSIGHT_IDS.indexOf(left.id) - INSIGHT_IDS.indexOf(right.id));

  return {
    period,
    anchor,
    from: range.from,
    to: range.to,
    recordedDays,
    firstRecorded,
    kpis: {
      completed: current.completed,
      blocks: current.blocks,
      plannedMinutes: current.plannedMinutes,
      completionRate: current.completionRate,
      onTimeRate: current.onTimeRate,
      lateCompleted: current.lateCompleted,
      carriedOver: current.carriedOver,
      activeDays: current.activeDays,
      activeScheduled: current.activeScheduled,
      scheduledDays: current.scheduledDays,
      avgPerActiveDay: current.avgPerActiveDay,
      postponeTotal: current.postponeTotal,
      postponeAvg: current.postponeAvg,
    },
    streak,
    longestStreak: longest,
    trend,
    quadrants: current.quadrants,
    tags: current.tags,
    plans: current.plans,
    hours: current.hours,
    days: current.days,
    scheduledKeys: current.scheduledKeys,
    planHealth,
    carryOver: current.carryOver,
    insights,
    previous: previous === null ? null : {
      completed: previous.completed,
      completionRate: previous.completionRate,
      onTimeRate: previous.onTimeRate,
      activeDays: previous.activeDays,
      quadrants: previous.quadrants,
    },
  };
}
