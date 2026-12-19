/**
 * Client half of the plan-assistant bundle.
 *
 * Registers one global panel: a row in the left sidebar's `sidebar.panellist`
 * (id `plan`) and the panel body it selects in the layout's keyed `main` slot
 * under the same id.
 *
 * The data is shared with the Host and has two levels: plans are multi-day
 * goals with an optional deadline, todos are day-scoped tasks with an
 * optional start/due time block, notes, and an optional owning plan. The
 * panel offers five tabs:
 *
 * - Today: a day agenda with date navigation — pinned group, overdue triage
 *   (folded to its first row behind a toggle; one click postpones to
 *   tomorrow), then the day's time-blocked items on a
 *   timeline or an Eisenhower quadrant board, with in-progress and next-up
 *   highlights.
 * - Calendar: a month grid with drag rescheduling and an undated tray.
 * - Plans: one card per plan with a progress bar and deadline; expanding a
 *   card only shows its steps (reading never pops a form or steals focus).
 *   A quiet "add a step" row closes the list; clicking it turns into a
 *   one-line composer that parses the sentence into date, time, repeat,
 *   priority, and tags (shown as chips, correctable under "details") and
 *   keeps adding on Enter. Steps can be detached and the plan title edited
 *   inline. The plan generator's goal bar sits above the cards: one sentence
 *   opens a five-step wizard whose draft an agent in a background
 *   conversation researches and the panel writes after the user's
 *   confirmation.
 * - New todo / new plan: the heading's "+" opens a centered dialog whose
 *   segmented control names what is being created; the todo form opens
 *   compact (line, title, parsed chips) with the heavier fields behind a
 *   details toggle.
 * - All: the full todo list with filters, inline text/notes editing, a
 *   recoverable recently-deleted section, markdown/JSON import, and ICS/JSON
 *   export.
 * - Stats: the completion statistics of one week, month, or year, served by
 *   the Host over GET /api/plan-assistant/stats from the schema-v12
 *   completion ledger — completed count, planned minutes, completion and
 *   on-time rates, the streak (scheduled days only), the daily trend or a
 *   month heatmap, quadrant/tag/plan breakdowns, plan health, and up to
 *   three insights; a weekly review sheet opens on Mondays and on request.
 *
 * The panel reads and writes through the plugin's authenticated routes on
 * the shared `/api` channel, so the user and the agent (the `plan` tool)
 * always see the same data; a `text/event-stream` route pushes every store
 * revision so agent changes appear immediately, with the focus/interval
 * refresh kept as the fallback. While the Host half is not serving yet, the
 * panel falls back to this browser's localStorage copy (todos only) and
 * migrates those items into the shared list the first time the route answers
 * (the legacy key of the previous todo-assistant panel included).
 *
 * Written as a lazy factory for the DSH module loader: React arrives from the
 * browser module table, visible copy rides the Client locale service, and the
 * stylesheet renders as a component-local <style> element so unmounting the
 * panel removes it.
 */
window.__ModuleLoader__.load({
  id: 'dsh-plan-assistant',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    /** Locale namespace owned by this plugin. */
    const NS = 'plan.assistant';
    /** Legacy browser-storage key (the todo-assistant copy); the migration source, not the truth. */
    const STORAGE_KEY = 'dsh.todo-assistant.v1';
    /** Document-relative route on the shared `/api` channel. */
    const API_PATH = 'api/plan-assistant/items';
    /** Document-relative change-feed route (server-sent events). */
    const EVENTS_PATH = 'api/plan-assistant/events';
    /** Document-relative public status route of the quick-capture companion (quick-host.js QUICK_STATUS_PATH). */
    const QUICK_STATUS_PATH = 'plan-assistant/quick/status';
    /** Sidebar entry id; the same id addresses the `main` panel. */
    const PANEL_ID = 'plan';
    /** Longest todo text or plan title kept, matching the input and Host caps. */
    const MAX_TEXT = 500;
    /** Longest notes body kept on one todo, matching the Host cap. */
    const MAX_NOTES = 2000;
    /** Longest todo title the panel accepts — the row's one-line headline. */
    const MAX_TITLE = 20;

    const en = {
      'panel': 'Plan',
      'title': 'Plan',
      'tab.label': 'View',
      'tab.today': 'Today',
      'tab.plans': 'Plans',
      'tab.all': 'All',
      'tab.stats': 'Stats',
      'add': 'Add',
      'add.open': 'New todo or plan',
      'composer.todo': 'Todo',
      'composer.plan': 'Plan',
      'smart.label': 'Smart input (optional)',
      'smart.placeholder': 'One line fills the fields below — "tomorrow 21:00-21:30 review, daily, until 12-26, note: focus on GC"',
      'smart.plan.placeholder': 'Optional — "two-week sprint, deadline 12-26" fills the fields below',
      'add.label': 'New todo title',
      'add.time': 'Due time (optional)',
      'add.start': 'Start time (optional)',
      'field.date': 'Date',
      'start.short': 'Start',
      'end.short': 'End',
      'filter.label': 'Filter todos',
      'filter.all': 'All',
      'filter.active': 'Active',
      'filter.overdue': 'Overdue',
      'filter.completed': 'Completed',
      'count.remaining': '{count} remaining',
      'count.overdue': ', {count} overdue',
      'clear.completed': 'Clear completed',
      'remove': 'Delete: {title}',
      'list.label': 'Todo list',
      'group.overdue': 'Overdue',
      'overdue.more': '+{count} more',
      'overdue.expand': 'Show all overdue todos',
      'overdue.collapse': 'Show only the first overdue todo',
      'group.today': 'Today',
      'postpone': 'Postpone to tomorrow',
      'empty.all': 'No todos yet. Add your first one above.',
      'empty.active': 'No active todos — everything is done.',
      'empty.overdue': 'No overdue todos.',
      'empty.completed': 'No completed todos yet.',
      'empty.today': 'Nothing due today. Undated todos live in the All tab.',
      'time.today': 'Today {time}',
      'time.tomorrow': 'Tomorrow {time}',
      'status.overdue': 'Overdue',
      'due.edit': 'Edit due time',
      'due.add': 'Add a due time',
      'due.save': 'Save',
      'due.clear': 'Clear',
      'due.cancel': 'Cancel',
      'plan.new': 'New plan',
      'plan.new.placeholder': 'New plan title…',
      'plan.title.label': 'Plan title',
      'plan.deadline.label': 'Deadline (optional)',
      'deadline.by': 'by {time}',
      'deadline.edit': 'Edit deadline',
      'deadline.add': 'Add a deadline',
      'plan.view': 'View plan: {title}',
      'plan.remove': 'Delete plan: {title}',
      'plan.remove.title': 'Delete this plan?',
      'plan.remove.body': '"{title}" has {count} todo(s). Delete them with the plan, or keep them as standalone todos?',
      'plan.remove.body.empty': '"{title}" has no todos.',
      'plan.remove.all': 'Delete all ({count})',
      'plan.remove.keep': 'Delete plan only',
      'plan.remove.cancel': 'Cancel',
      'plan.remove.trash.hint': 'Deleted items go to the trash, where you can restore them.',
      'plan.complete': 'Complete plan (all steps)',
      'plan.steps.empty': 'No steps yet.',
      'plan.step.placeholder': 'Add a step…',
      'plan.step.add': 'Add',
      'plan.step.open': 'Add a step',
      'plan.step.quick.hint': 'Enter adds and keeps the line open · Esc folds',
      'plan.step.quick.plain': 'A title alone is enough — date, time, priority and #tags can be written in the line',
      'more.options': 'Details',
      'more.summary': 'date · time · priority · tags · repeat · notes',
      'dialog.close': 'Close',
      'plan.progress': '{done}/{total}',
      'plan.progress.label': 'Plan progress',
      'plan.empty': 'No plans yet. Create a plan for a bigger goal, then break it into daily todos.',
      'plan.new.hint': 'Create a plan with the + button above.',
      'plans.unavailable': 'Plans need the host connection; this browser is on its local copy.',
      'edit': 'Edit todo',
      'edit.text.label': 'Title',
      'edit.notes.label': 'Content',
      'edit.notes.placeholder': 'Content (optional)…',
      'status.now': 'In progress',
      'status.next': 'Next',
      'start.label': 'Start time',
      'day.prev': 'Previous day',
      'day.next': 'Next day',
      'day.back': 'Today',
      'day.tomorrow': 'Tomorrow',
      'day.yesterday': 'Yesterday',
      'group.done': 'Done',
      'group.undated': 'No date',
      'empty.day': 'Nothing due on this day.',
      'trash.label': 'Recently deleted',
      'trash.restore': 'Restore',
      'trash.empty': 'Empty trash',
      'trash.empty.confirm': 'Permanently remove all {count} deleted records?',
      'trash.more': '…and {count} more',
      'undo.deleted': 'Deleted: {title}',
      'undo.restore': 'Undo',
      'trash.plan': 'Plan',
      'export.ics': 'Export calendar',
      'export.json': 'Export JSON',
      'plan.step.detach': 'Remove from plan',
      'plan.step.detach.short': 'Detach',
      'plan.edit': 'Edit plan title',
      'error.action': 'The last change did not succeed. Try again.',
      'loading': 'Loading…',
      'repeat.badge': 'Recurring',
      'repeat.daily': 'Every day',
      'repeat.weekly': 'Weekly on {days}',
      'repeat.weekdays': 'Mon,Tue,Wed,Thu,Fri,Sat,Sun',
      'repeat.interval': 'Every {days} days',
      'repeat.monthly': 'Monthly on the {day}th',
      'repeat.until': ' until {date}',
      'repeat.hint': 'Recurring — the next round appears automatically after this one ends',
      'skip': 'Skip this round',
      'undo.skipped': 'Skipped: {title}',
      'search.placeholder': 'Search todos…',
      'search.label': 'Search todos',
      'search.clear': 'Clear search',
      'search.none': 'No todos match "{query}".',
      'repeat.select': 'Repeat',
      'repeat.none': 'No repeat',
      'repeat.weekly.pick': 'Weekly',
      'repeat.interval.pick': 'Every N days',
      'repeat.monthly.pick': 'Monthly',
      'repeat.until.label': 'Until',
      'plan.pick': 'Plan',
      'plan.pick.none': 'No plan',
      'plan.first.steps': 'First steps (one per line, optional)',
      'add.error.text': 'Add a title first.',
      'add.error.repeat.end': 'A recurring todo needs an end time.',
      'add.error.weekdays': 'Pick at least one weekday.',
      'add.error.date': 'Pick a date for these times.',
      'plan.error.title': 'Add a plan title first.',
      'deadline.date.label': 'Deadline date',
      'done.toggle': 'Done · {count}',
      'now.line': 'Now {time}',
      'postpone.short': 'Tomorrow',
      'priority.label': 'Priority',
      'priority.q1': 'Important & urgent',
      'priority.q2': 'Important, not urgent',
      'priority.q3': 'Urgent, not important',
      'priority.q4': 'Neither',
      'priority.urgent': 'Urgent',
      'priority.not.urgent': 'Not urgent',
      'priority.important': 'Important',
      'priority.not.important': 'Not important',
      'priority.none': 'None',
      'priority.set': 'Set priority: {level}',
      'filter.important': 'Important',
      'empty.important': 'No high-priority todos.',
      'batch.selected': '{count} selected',
      'batch.select': 'Toggle selection',
      'batch.complete': 'Complete',
      'batch.reopen': 'Reopen',
      'batch.postpone': 'Postpone 1 day',
      'batch.remove': 'Delete',
      'batch.select.all': 'Select all',
      'batch.clear': 'Clear',
      'undo.deleted.many': 'Deleted: {title} and {count} more',
      'notify.start': 'Starting: {title}',
      'notify.due': 'Due now: {title}',
      'notify.enable': 'Enable due alerts',
      'remind.label': 'Reminder',
      'remind.none': 'None',
      'remind.anchor': 'Remind at',
      'remind.anchor.start': 'Start',
      'remind.anchor.due': 'Due',
      'remind.anchor.both': 'Start and due',
      'remind.kind.start': 'start',
      'remind.kind.due': 'due',
      'remind.at': 'At time',
      'remind.before': '{minutes} min before',
      'remind.before.hour': '1 hour before',
      'remind.before.day': '1 day before',
      'remind.badge': 'Reminder: {when}',
      'remind.fired': 'Already reminded — opens the time editor',
      'remind.snoozed': 'Reminds again at {time}',
      'remind.snooze': 'Snooze {minutes} min',
      'remind.digest': '{count} todos due',
      'remind.upcoming': 'Upcoming reminders',
      'remind.upcoming.none': 'No reminders in the next 24 hours.',
      'remind.upcoming.hint': 'The Host sends each reminder when it falls due: a card at the bottom-right of your desktop while the companion is running, plus this banner whenever the panel is open.',
      'remind.companion.ready': 'Reminders pop up as a desktop card when due.',
      'remind.companion.missing': 'The companion is not running, so reminders appear only while the panel is open.',
      'remind.companion.refused': 'The notification could not be shown, so reminders appear only while the panel is open.',
      'remind.browser.enable': 'Enable browser notifications',
      'weekday.short': '{day}',
      'week.prev': 'Previous week',
      'week.next': 'Next week',
      'kbd.help': 'Keyboard shortcuts',
      'kbd.new': 'New todo or plan',
      'kbd.search': 'Search',
      'kbd.tabs': 'Switch tabs',
      'kbd.toggle': 'Complete / reopen',
      'kbd.expand': 'Expand / fold a plan',
      'kbd.edit': 'Edit text',
      'kbd.priority': 'Cycle priority',
      'kbd.select': 'Toggle selection',
      'kbd.delete': 'Delete',
      'kbd.esc': 'Clear selection / close',
      'kbd.pin': 'Pin / unpin',
      'kbd.undo': 'Undo the last deletion',
      'kbd.group.nav': 'Navigate',
      'kbd.group.actions': 'Act on the clicked row',
      'kbd.group.select': 'Selection',
      'tags.label': 'Tags',
      'tags.placeholder': 'Space-separated, e.g. 工作 通勤',
      'tags.none': 'No tags',
      'pin': 'Pin',
      'pin.remove': 'Unpin',
      'pin.group': 'Pinned · {count}',
      'stats.week': '{count} done this week',
      'stats.streak': '{count}-day streak',
      'stats.open': 'Open the statistics',
      // ── The Stats tab ──
      'stats.period.week': 'Week',
      'stats.period.month': 'Month',
      'stats.period.year': 'Year',
      'stats.locale': 'en-US',
      'stats.range.week': '{from} – {to}',
      'stats.range.month': '{month} {year}',
      'stats.range.year': '{year}',
      'stats.dow.short': 'Mo,Tu,We,Th,Fr,Sa,Su',
      'stats.legend.less': 'Less',
      'stats.legend.more': 'More',
      'stats.date.short': '{month} {day}',
      'stats.date.full': '{month} {day}',
      'stats.week.number': 'Week {number} · Monday start',
      'stats.recorded': '{count} days recorded',
      'stats.until.today': 'as of {date}',
      'stats.back.week': 'Back to this week',
      'stats.back.month': 'Back to this month',
      'stats.back.year': 'Back to this year',
      'stats.prev.week': 'Previous week',
      'stats.prev.month': 'Previous month',
      'stats.prev.year': 'Previous year',
      'stats.next.week': 'Next week',
      'stats.next.month': 'Next month',
      'stats.next.year': 'Next year',
      'stats.kpi.completed': 'Completed',
      'stats.kpi.planned': 'Planned time completed',
      'stats.kpi.planned.hint': 'The planned length (end − start) of the completed time blocks — not a focus timer.',
      'stats.kpi.completionRate': 'Completion rate',
      'stats.kpi.completionRate.hint': 'Done ÷ tasks first scheduled in this period. Catch-up from earlier periods stays out of the numerator, so old debts do not count as this week\'s result.',
      'stats.kpi.onTimeRate': 'On-time rate',
      'stats.kpi.onTimeRate.hint': 'Completed before the first due time that was set. Finishing after a postponement counts as late.',
      'stats.unit.items': 'items',
      'stats.unit.hours': 'hours',
      'stats.unit.days': 'days',
      'stats.delta.week': 'vs last week {delta}',
      'stats.delta.month': 'vs the same days last month {delta}',
      'stats.delta.year': 'vs last year {delta}',
      'stats.delta.rate.week': 'last week {pct}%',
      'stats.delta.rate.month': 'last month {pct}%',
      'stats.delta.rate.year': 'last year {pct}%',
      'stats.delta.planned': '{count} time blocks · {hours} h a day',
      'stats.delta.rate.detail': '{done} of {scheduled} scheduled tasks',
      'stats.delta.ontime.detail': '{onTime} of {of} finished before their first due time',
      'stats.delta.avg': '{count} days · {avg} a day',
      'stats.trend.title': 'Completed per day',
      'stats.trend.sub': 'by completion time',
      'stats.legend.ontime': 'On time',
      'stats.legend.late': 'Late',
      'stats.trend.avg': 'daily avg {count}',
      'stats.trend.future': '{count} days have not come yet',
      'stats.trend.peak': '{date} was the busiest with {count} items',
      'stats.trend.tip': '{date} · {count} items · {onTime} on time · {late} late',
      'stats.trend.none': 'No completions in this period yet.',
      'stats.streak.title': 'Streak',
      'stats.streak.longest': 'Best {count} days',
      'stats.streak.value': '{count} days',
      'stats.streak.streak': '{count}-day streak',
      'stats.streak.days': 'Active {done} of {total} scheduled days',
      'stats.streak.rest': 'Days without tasks do not break the streak',
      'stats.quad.title': 'Where the completions come from',
      'stats.quad.total': '{count} items',
      'stats.quad.none': '{count} not ranked.',
      'stats.quad.compare': 'Q2 share {now}%, previous period {before}%.',
      'stats.quad.nocompare': 'The comparison with the previous period appears after a full week of records.',
      'stats.tags.title': 'By tag',
      'stats.plans.title': 'By plan',
      'stats.groups.untagged': 'No tag',
      'stats.groups.noplan': 'Not in a plan',
      'stats.groups.viewall': 'Open in All',
      'stats.hours.title': 'When things get done',
      'stats.hours.hint': 'By the hour of completion; only this period\'s completions count.',
      'stats.hours.peak': 'Peak {from}:00–{to}:00, {count} items',
      'stats.hours.each': 'Each bar is 2 hours',
      'stats.hours.none': 'Too little data for a time-of-day picture.',
      'stats.health.title': 'Plan health',
      'stats.health.sub': 'Progress vs time · {count} active plans',
      'stats.health.goplans': 'Open Plans',
      'stats.health.steps': '{done} / {total} steps',
      'stats.health.meta': 'Started {start} · due {deadline} · {count} days left',
      'stats.health.meta.nodeadline': 'Started {start} · no deadline',
      'stats.health.starting': 'Just started · too early to tell',
      'stats.health.ahead': 'Expected {date} · {count} days early',
      'stats.health.behind': 'At this pace {date} · {count} days late',
      'stats.health.ontrack': 'On track · expected {date}',
      'stats.health.noprogress': 'No progress in the last two weeks',
      'stats.insights.label': 'Insights',
      'stats.insight.kind.plan': 'Plans',
      'stats.insight.kind.quad': 'Quadrants',
      'stats.insight.kind.rhythm': 'Rhythm',
      'stats.insight.plan-behind': '"{title}" is due {deadline}; at this pace it finishes on {eta}, {days} days late.',
      'stats.insight.plan-behind.reschedule': 'Reschedule',
      'stats.insight.plan-behind.agent': 'Ask the agent',
      'stats.insight.carry-over': '{late} completions were late, {carried} of them catch-up from earlier periods. More was planned than could be finished.',
      'stats.insight.carry-over.act': 'Adjust the rest of the period',
      'stats.insight.q1-heavy': 'Half of the completions came from Q1 ({q1}); Q2 only {q2}. Urgent work gets done while the important-but-not-urgent work waits.',
      'stats.insight.q1-heavy.act': 'See the {count} open Q2 tasks',
      'stats.insight.peak-day': '{date} was the busiest day with {count} items, {share}% of the period.',
      'stats.insight.peak-day.act': 'See what got done that day',
      'stats.insight.time-peak': 'The peak time is {from}:00–{to}:00 with {count} items.',
      'stats.insight.time-peak.act': 'Schedule Q2 work in that slot',
      'stats.insight.q2-up': 'The Q2 share of completions rose from {before}% to {after}%.',
      'stats.insight.streak-best': '{count} days in a row — a new best.',
      'stats.needmore.title': '{count} more days until a trend appears here',
      'stats.needmore.body': 'Trends and the comparison with the previous period need a full week of records — small samples mislead. This period so far: {days}.',
      'stats.needmore.goto': 'Back to today',
      'stats.needmore.none': 'no completions yet',
      'stats.method': 'Completion rate counts tasks first scheduled in the period; the streak only looks at days that had tasks.',
      'stats.method.link': 'Method',
      'stats.method.title': 'What the numbers count',
      'stats.method.completed.name': 'Completed',
      'stats.method.completed': 'Todos completed inside the period, counted on the day they were completed. Each round of a recurring todo counts as one; completing a reopened todo again counts once.',
      'stats.method.planned.name': 'Planned time completed',
      'stats.method.planned': 'The planned length (end − start, at most 16 hours per block) of the time blocks that were completed. It measures how long the finished work was planned to take — it is not a focus timer.',
      'stats.method.rate.name': 'Completion rate',
      'stats.method.rate': 'The share of tasks first scheduled in the period (by the first due time ever set) that are done by now. Catch-up from earlier periods stays out of the numerator; with fewer than five scheduled tasks only "done / scheduled" is shown.',
      'stats.method.ontime.name': 'On-time rate',
      'stats.method.ontime': 'The share of completions finished before the first due time that was set. Finishing after a postponement counts as late; completions without a due time are left out.',
      'stats.method.streak.name': 'Streak',
      'stats.method.streak': 'Days in a row with a completion, counted back from today (or yesterday when today has none yet). Only a day that had tasks scheduled and none completed breaks it; days nothing was scheduled on are skipped, and an unfinished today does not count.',
      'stats.method.scheduled.name': 'Scheduled days',
      'stats.method.scheduled': 'A day with at least one task whose start or due time falls on it. Active days are counted against these days only, so a free weekend never lowers the ratio.',
      'stats.method.insights.name': 'Insights',
      'stats.method.insights': 'Sentences generated by rules, at most three per screen: a plan behind schedule, many late completions, completions concentrated in Q1, the busiest day, the peak hours, a rising Q2 share, a new best streak. Facts only, each with one action you can take.',
      'stats.method.foot': 'Trends and the comparison with the previous period appear once seven days are recorded. Statistics start at the ledger\'s first record; todos completed before that carry no timestamp and are not counted.',
      'stats.local': 'Statistics need the DSH host connection.',
      'stats.review': 'Weekly review',
      // ── The year view: the 53-week grid and the monthly bars ──
      'stats.heat.title': 'Completed per day',
      'stats.heat.sub': 'Click a month to open it',
      'stats.heat.tip': '{date} · {weekday} · {count} items',
      'stats.heat.tip.today': '{date} · Today · {count} items',
      'stats.heat.tip.more': 'and {count} more',
      'stats.heat.grid': 'Completions per day in {year}, {weeks} weeks by 7 days, one week per column',
      'stats.heat.cell': '{date}, {count} items',
      'stats.heat.level.0': 'None',
      'stats.heat.level.1': 'A few',
      'stats.heat.level.2': 'Some',
      'stats.heat.level.3': 'Many',
      'stats.heat.level.4': 'A lot',
      'stats.heat.legend.norecord': 'Hatched = before recording started',
      'stats.heat.summary': '{total} completed this year · {active} active days · best streak {longest} days',
      'stats.heat.hint': 'Arrow keys move day by day, PageUp/PageDown jump a column, Home/End jump a row, Enter opens the day',
      'stats.months.title': 'By month',
      'stats.months.tip': '{month}: {count} items (from day {day})',
      'stats.months.until': '{month} was the busiest with {count} items (as of day {day})',
      'stats.months.norecord': '{month} · No records yet',
      'stats.months.late': 'Lighter bars are late completions',
      'stats.streak.year.active': 'Active days',
      'stats.streak.year.current': 'Current streak',
      'stats.streak.year.longest': 'Best streak',
      'stats.insight.steady-weekday': '{weekday} is the steadiest day: all {total} of them since recording started had a completion, {avg} items on average.',
      'stats.insight.steady-weekday.act': 'Schedule Q2 work on {weekday}',
      'stats.insight.gap-month': '{month} had {count} workdays without a completion; {late} completions that month were late.',
      'stats.insight.gap-month.act': 'Open {month}',
      // ── The weekly review sheet ──
      'review.eyebrow': 'Weekly review · {range}',
      'review.title': 'This week you completed {count} items',
      'review.completed': 'Completed',
      'review.completed.more': '{count} more than last week',
      'review.completed.fewer': '{count} fewer than last week',
      'review.completed.same': 'Same as last week',
      'review.rate': 'Completion rate · {scheduled} scheduled',
      'review.rate.delta': 'Last week {pct}%',
      'review.active': 'Active on scheduled days',
      'review.active.rest': 'The other days had no tasks',
      'review.active.none': 'No tasks were scheduled',
      'review.good': 'What went well',
      'review.note': 'Worth noting',
      'review.next': 'For next week',
      'review.good.peak': '{date} was the busiest day with {count} items',
      'review.good.q2': 'The Q2 share rose from {before}% to {after}%',
      'review.good.streak': '{count} days in a row',
      'review.good.ontime': '{pct}% finished before their first due time',
      'review.good.rate': 'Completion rate {pct}%, up from {before}%',
      'review.note.late': '{late} completions were late; {carried} of them were catch-up from earlier periods. A little more was planned than could be finished.',
      'review.note.behind': '{count} plans are behind schedule: {titles}',
      'review.note.none': 'Nothing to flag this week.',
      'review.next.carry': 'Move the {count} unfinished tasks into the first three days of next week; keep one open block a day for catch-up.',
      'review.next.none': 'Keep the same rhythm — nothing carried over.',
      'review.carry': '{open} tasks from this week are still open · {overdue} of them overdue',
      'review.carry.view': 'View',
      'review.carry.act': 'Move to next week',
      'review.agent': 'Review with the agent',
      'review.close': 'Close',
      'review.auto': 'Shown once on Mondays · can be turned off in the settings',
      'review.manual.notice': 'Review prompt copied — paste it into a conversation.',
      'review.failed': 'The review could not be started.',
      'kbd.stats': 'Statistics',
      'tab.calendar': 'Calendar',
      'cal.prev': 'Previous month',
      'cal.next': 'Next month',
      'cal.today': 'Back to today',
      'cal.more': '+{count} more',
      'cal.undated': 'Undated — drag one onto a day to schedule it',
      'cal.drop.hint': 'Drop to move to this day',
      'import': 'Import',
      'import.placeholder': 'Paste markdown (heading lines become plans, list lines become todos — dates, repeats, priorities, and #tags all parse) or a JSON backup…',
      'import.preview': 'Will create {plans} plan(s) and {todos} todo(s)',
      'import.json.merge': 'JSON backups merge: records whose id already exists are skipped.',
      'import.submit': 'Import',
      'import.empty': 'Nothing to import yet.',
      'import.done': 'Imported {plans} plan(s) and {todos} todo(s).',
      'layout.label': 'Layout',
      'layout.timeline': 'Timeline',
      'layout.quadrant': 'Quadrants',
      'kbd.layout': 'Toggle timeline / quadrants',
      'quad.unsorted': 'Unsorted',
      'quad.unsorted.hint': 'Drag onto a quadrant below to set its priority',
      'quad.unsorted.expand': 'Show all unsorted todos',
      'quad.unsorted.collapse': 'Show only the first unsorted todo',
      'quad.count': '{count} item(s)',
      'quad.empty': 'Drop here, or use the row matrix icon',
      'quad.drop.hint': 'Drop to set this quadrant',
      'quad.hint.q1': 'Do first',
      'quad.hint.q2': 'Schedule',
      'quad.hint.q3': 'Minimize',
      'quad.hint.q4': 'Consider dropping',
      'gen.goal.placeholder': 'Describe a goal in one line — a whole plan gets drafted for you',
      'gen.goal.hint': 'Deadline and daily time budget are recognized automatically · ',
      'gen.goal.example': '"Ship the plugin to the market within a week"',
      'gen.start': 'Generate plan',
      'gen.banner.title': 'Generating "{title}"',
      'gen.banner.open': 'Open conversation',
      'gen.banner.resume': 'Review',
      'gen.banner.manual': 'This host cannot open a conversation from the panel; paste the prompt into a new one and the wizard continues by itself.',
      'gen.banner.copy': 'Copy prompt',
      'gen.cancel': 'Cancel',
      'gen.stage.parsing': 'Understand',
      'gen.stage.researching': 'Research',
      'gen.stage.asking': 'Decide',
      'gen.stage.drafting': 'Draft',
      'gen.stage.preview': 'Preview',
      'gen.stage.committed': 'Written',
      'gen.stage.failed': 'Failed',
      'gen.stage.cancelled': 'Cancelled',
      'gen.rail.deadline': 'Deadline {date}',
      'gen.rail.budget': '{hours}h a day',
      'gen.rail.facts': '{count} fact(s)',
      'gen.rail.questions': '{count} question(s)',
      'gen.rail.steps': '{count} steps',
      'gen.rail.round': 'round {round}',
      'gen.wizard.title': 'Generate a plan',
      'gen.wizard.step': 'Step {n} of 5',
      'gen.wizard.notwritten': 'Nothing has been written yet',
      'gen.wizard.elapsed': 'Started {time}',
      'gen.wizard.source.session': 'Source: a background conversation',
      'gen.wizard.source.manual': 'Source: a conversation you start',
      'gen.wizard.minimize': 'Minimize',
      'gen.understand.title': 'Check what I understood',
      'gen.understand.sub': 'Each field can be edited; the research and the schedule follow these values.',
      'gen.understand.start': 'Start research',
      'gen.field.title': 'Goal title',
      'gen.field.deadline': 'Deadline',
      'gen.field.budget': 'Daily budget',
      'gen.field.budget.value': '{hours}h a day',
      'gen.field.scope': 'Scope',
      'gen.field.none': 'Not set',
      'gen.research.title': 'Researching the current state',
      'gen.research.sub': 'Facts that change the plan appear here as they are found. After each round the generator either starts drafting or asks you what is still missing.',
      'gen.research.empty': 'Waiting for the first fact…',
      'gen.research.skip': 'Skip remaining research',
      'gen.research.expect': 'Research usually takes 1–3 minutes; when the round ends the generator drafts if nothing more is missing, or asks another round of questions.',
      'gen.research.slow': 'No activity for {time}. You can keep waiting, or skip the rest of the research.',
      'gen.research.round': 'Research round {round}',
      'gen.research.decided': 'Decided so far:',
      'gen.activity.elapsed': '{time} elapsed',
      'gen.activity.starting': 'Starting the generator…',
      'gen.activity.manual': 'Waiting for the generator in your conversation to report…',
      'gen.activity.think': 'Thinking',
      'gen.activity.tool': 'Tool {name}',
      'gen.activity.running': 'Running',
      'gen.activity.done': 'Done',
      'gen.activity.failed': 'Failed',
      'gen.activity.turnEnd': 'The generator ended its turn without asking; check the conversation.',
      'gen.activity.trail': 'Recent activity',
      'gen.activity.chars': 'about {count} characters',
      'gen.drafting.title': 'Drafting the plan',
      'gen.drafting.sub': 'The research is complete: the generator turns the facts and your choices into steps, time blocks, risks and the done definition. The draft comes to you for review first — nothing is written yet.',
      'gen.drafting.basedOn': 'Based on your choices:',
      'gen.drafting.generating': 'Composing the draft',
      'gen.drafting.starting': 'Waiting for the generator to start the draft…',
      'gen.drafting.expect': 'Drafting usually takes 1–3 minutes, longer with many steps; the length counts up as it is written.',
      'gen.drafting.slow': 'No activity for {time}. The generator may still be thinking; you can minimize the wizard and come back.',
      'gen.manual.body': 'This host cannot open a conversation from the panel. Copy the prompt below into a new conversation; the wizard continues by itself.',
      'gen.manual.launchFailed': 'The background conversation could not be started ({reason}), so the wizard runs in manual mode.',
      'gen.manual.started': 'The generator is researching in the conversation you started; its facts appear here as it reports them.',
      'gen.manual.answered': 'Your answers are recorded. Copy the follow-up prompt below into that same conversation; the wizard continues by itself.',
      'gen.manual.copy.answers': 'Copy follow-up prompt',
      'gen.manual.notice.answers': 'Follow-up prompt copied — paste it into the generator conversation.',
      'gen.manual.notice.skip': 'Skip prompt copied — paste it into the generator conversation.',
      'gen.decide.title': '{count} question(s) shape the plan',
      'gen.decide.sub': 'Everything else uses the recommended defaults; you can skip all of them.',
      'gen.decide.round': 'Decision round {round}',
      'gen.decide.after': 'Once applied, the generator researches again with your answers and then drafts — or asks what is still missing (at most {max} decision rounds).',
      'gen.decide.skip': 'Skip, use recommendations',
      'gen.decide.submit': 'Apply and keep going',
      'gen.decide.recommended': 'Recommended',
      'gen.decide.facts': 'Research',
      'gen.preview.title': '{steps} steps · {days} day(s)',
      'gen.preview.buffer': '{count} buffer day(s)',
      'gen.preview.over': 'Overruns the deadline',
      'gen.preview.sub': 'Uncheck steps you do not want, edit times, drag to reorder; the total is recomputed.',
      'gen.preview.removed': '{count} removed.',
      'gen.preview.empty': 'Every step was removed.',
      'gen.preview.day.count': '{count} step(s)',
      'gen.preview.risks': 'Risks and fallbacks',
      'gen.preview.dod': 'Done definition',
      'gen.preview.back': 'Back to questions',
      'gen.preview.write': 'Write plan · {count} steps',
      'gen.preview.edit.time': 'Edit time',
      'gen.preview.start': 'Start',
      'gen.preview.end': 'End',
      'gen.preview.save': 'Save',
      'gen.preview.cancel': 'Cancel',
      'gen.write.title': 'Written to your plans',
      'gen.write.body': 'Plan "{title}" now has {count} steps.',
      'gen.write.open': 'Open the plan',
      'gen.write.close': 'Close',
      'gen.failed.title': 'The generation stopped',
      'gen.failed.retry': 'Try again',
      'gen.cancelled.title': 'This generation was cancelled',
      'gen.cancelled.sub': 'Nothing was written. Start again whenever you like.',
    };

    const zh = {
      'panel': '计划',
      'title': '计划',
      'tab.label': '视图',
      'tab.today': '今天',
      'tab.plans': '计划',
      'tab.all': '全部',
      'tab.stats': '统计',
      'add': '添加',
      'add.open': '新建待办或计划',
      'composer.todo': '待办',
      'composer.plan': '计划',
      'smart.label': '自然输入（可选）',
      'smart.placeholder': '一句话填充下方字段——"明天21:00-21:30复盘，每天，直到12月26号，内容：重点看GC"',
      'smart.plan.placeholder': '可选——"14天冲刺，截止12月26号"自动填充下方字段',
      'add.label': '新待办标题',
      'add.time': '结束时间（可选）',
      'add.start': '开始时间（可选）',
      'field.date': '日期',
      'start.short': '开始',
      'end.short': '结束',
      'filter.label': '筛选待办',
      'filter.all': '全部',
      'filter.active': '未完成',
      'filter.overdue': '逾期',
      'filter.completed': '已完成',
      'count.remaining': '剩余 {count} 项',
      'count.overdue': '，{count} 项逾期',
      'clear.completed': '清除已完成',
      'remove': '删除：{title}',
      'list.label': '待办列表',
      'group.overdue': '逾期',
      'overdue.more': '还有 {count} 项',
      'overdue.expand': '展开全部逾期任务',
      'overdue.collapse': '只显示第一条逾期任务',
      'group.today': '今天',
      'postpone': '推迟到明天',
      'empty.all': '还没有待办，在上方添加第一条吧。',
      'empty.active': '没有未完成的待办——全部完成了。',
      'empty.overdue': '没有逾期的待办。',
      'empty.completed': '还没有已完成的待办。',
      'empty.today': '今天没有待办。无日期的待办在“全部”页签里。',
      'time.today': '今天 {time}',
      'time.tomorrow': '明天 {time}',
      'status.overdue': '逾期',
      'due.edit': '修改时间',
      'due.add': '添加时间',
      'due.save': '保存',
      'due.clear': '清除',
      'due.cancel': '取消',
      'plan.new': '新建计划',
      'plan.new.placeholder': '新建计划标题…',
      'plan.title.label': '计划标题',
      'plan.deadline.label': '截止时间（可选）',
      'deadline.by': '截止 {time}',
      'deadline.edit': '修改截止时间',
      'deadline.add': '添加截止时间',
      'plan.view': '查看计划：{title}',
      'plan.remove': '删除计划：{title}',
      'plan.remove.title': '删除这个计划？',
      'plan.remove.body': '"{title}" 下有 {count} 项待办。要连同待办一起删除，还是只删计划、保留待办？',
      'plan.remove.body.empty': '"{title}" 下没有待办。',
      'plan.remove.all': '删除全部（{count} 项）',
      'plan.remove.keep': '仅删除计划',
      'plan.remove.cancel': '取消',
      'plan.remove.trash.hint': '删除的内容进入回收站，可随时恢复。',
      'plan.complete': '完成计划（全部步骤）',
      'plan.steps.empty': '还没有步骤。',
      'plan.step.placeholder': '添加一个步骤…',
      'plan.step.add': '添加',
      'plan.step.open': '添加步骤',
      'plan.step.quick.hint': '回车添加并继续 · Esc 收起',
      'plan.step.quick.plain': '只写标题也可以；日期、时间、优先级、#标签 直接写在句子里',
      'more.options': '详细选项',
      'more.summary': '日期 · 时间 · 优先级 · 标签 · 循环 · 备注',
      'dialog.close': '关闭',
      'plan.progress': '{done}/{total}',
      'plan.progress.label': '计划进度',
      'plan.empty': '还没有计划。较大的目标先建计划，再分解成每天的待办。',
      'plan.new.hint': '用上方 + 按钮新建计划。',
      'plans.unavailable': '计划需要宿主连接；当前浏览器使用本地副本，暂不可用。',
      'edit': '编辑待办',
      'edit.text.label': '标题',
      'edit.notes.label': '内容',
      'edit.notes.placeholder': '内容（可选）…',
      'status.now': '进行中',
      'status.next': '下一项',
      'start.label': '开始时间',
      'day.prev': '前一天',
      'day.next': '后一天',
      'day.back': '回到今天',
      'day.tomorrow': '明天',
      'day.yesterday': '昨天',
      'group.done': '已完成',
      'group.undated': '无日期',
      'empty.day': '这一天没有待办。',
      'trash.label': '最近删除',
      'trash.restore': '恢复',
      'trash.empty': '清空回收站',
      'trash.empty.confirm': '永久删除全部 {count} 条记录？',
      'trash.more': '…还有 {count} 条',
      'undo.deleted': '已删除：{title}',
      'undo.restore': '撤销',
      'trash.plan': '计划',
      'export.ics': '导出日历',
      'export.json': '导出 JSON',
      'plan.step.detach': '移出计划',
      'plan.step.detach.short': '移出',
      'plan.edit': '修改计划标题',
      'error.action': '刚才的操作没有成功，请重试。',
      'loading': '加载中…',
      'repeat.badge': '循环任务',
      'repeat.daily': '每天',
      'repeat.weekly': '每周 {days}',
      'repeat.weekdays': '一,二,三,四,五,六,日',
      'repeat.interval': '每 {days} 天',
      'repeat.monthly': '每月 {day} 号',
      'repeat.until': '，直到 {date}',
      'repeat.hint': '循环任务——本期结束后自动生成下一期',
      'skip': '跳过本次',
      'undo.skipped': '已跳过：{title}',
      'search.placeholder': '搜索待办…',
      'search.label': '搜索待办',
      'search.clear': '清除搜索',
      'search.none': '没有匹配“{query}”的待办。',
      'repeat.select': '循环',
      'repeat.none': '不循环',
      'repeat.weekly.pick': '每周几',
      'repeat.interval.pick': '每 N 天',
      'repeat.monthly.pick': '每月几号',
      'repeat.until.label': '直到',
      'plan.pick': '计划',
      'plan.pick.none': '不挂计划',
      'plan.first.steps': '首批步骤（每行一条，可选）',
      'add.error.text': '先填写内容。',
      'add.error.repeat.end': '循环任务需要结束时间。',
      'add.error.weekdays': '至少选择一个周几。',
      'add.error.date': '选了时间需要先选日期。',
      'plan.error.title': '先填写计划标题。',
      'deadline.date.label': '截止日期',
      'done.toggle': '已完成 · {count}',
      'now.line': '现在 {time}',
      'postpone.short': '明天',
      'priority.label': '优先级',
      'priority.q1': '重要且紧急',
      'priority.q2': '重要不紧急',
      'priority.q3': '紧急不重要',
      'priority.q4': '不重要不紧急',
      'priority.urgent': '紧急',
      'priority.not.urgent': '不紧急',
      'priority.important': '重要',
      'priority.not.important': '不重要',
      'priority.none': '无',
      'priority.set': '设置优先级：{level}',
      'filter.important': '重要',
      'empty.important': '没有高优先级的待办。',
      'batch.selected': '已选 {count} 项',
      'batch.select': '加入多选',
      'batch.complete': '完成',
      'batch.reopen': '重开',
      'batch.postpone': '推迟 1 天',
      'batch.remove': '删除',
      'batch.select.all': '全选当前视图',
      'batch.clear': '取消',
      'undo.deleted.many': '已删除：{title} 等 {count} 项',
      'notify.start': '开始了：{title}',
      'notify.due': '到期了：{title}',
      'notify.enable': '开启到期提醒',
      'remind.label': '提醒',
      'remind.none': '不提醒',
      'remind.anchor': '提醒时点',
      'remind.anchor.start': '开始时',
      'remind.anchor.due': '到期时',
      'remind.anchor.both': '开始和到期',
      'remind.kind.start': '开始',
      'remind.kind.due': '到期',
      'remind.at': '到时',
      'remind.before': '提前 {minutes} 分钟',
      'remind.before.hour': '提前 1 小时',
      'remind.before.day': '提前 1 天',
      'remind.badge': '提醒：{when}',
      'remind.fired': '已提醒过 · 点击打开时间编辑',
      'remind.snoozed': '将于 {time} 再次提醒',
      'remind.snooze': '稍后 {minutes} 分钟',
      'remind.digest': '{count} 项待办到期',
      'remind.upcoming': '即将提醒',
      'remind.upcoming.none': '未来 24 小时没有提醒。',
      'remind.upcoming.hint': '提醒由宿主在到点时发出：伴生进程运行中时在桌面右下角弹出通知卡片；面板打开时同时显示横幅。',
      'remind.companion.ready': '到点时会在桌面右下角弹出提醒卡片。',
      'remind.companion.missing': '伴生进程未运行，提醒只在面板打开时显示。',
      'remind.companion.refused': '通知卡片未能显示，提醒只在面板打开时显示。',
      'remind.browser.enable': '开启浏览器通知',
      'weekday.short': '周{day}',
      'week.prev': '上一周',
      'week.next': '下一周',
      'kbd.help': '键盘快捷键',
      'kbd.new': '新建待办或计划',
      'kbd.search': '搜索',
      'kbd.tabs': '切换页签',
      'kbd.toggle': '完成 / 重开',
      'kbd.expand': '展开 / 收起计划',
      'kbd.edit': '编辑文字',
      'kbd.priority': '切换优先级',
      'kbd.select': '加入多选',
      'kbd.delete': '删除',
      'kbd.esc': '清除选择 / 关闭',
      'kbd.pin': '置顶 / 取消置顶',
      'kbd.undo': '撤销刚才的删除',
      'kbd.group.nav': '导航',
      'kbd.group.actions': '操作点选的行',
      'kbd.group.select': '多选',
      'tags.label': '标签',
      'tags.placeholder': '空格分隔，如 工作 通勤',
      'tags.none': '无标签',
      'pin': '置顶',
      'pin.remove': '取消置顶',
      'pin.group': '置顶 · {count}',
      'stats.week': '本周完成 {count} 项',
      'stats.streak': '连续 {count} 天',
      'stats.open': '打开统计',
      // ── 统计页签 ──
      'stats.period.week': '周',
      'stats.period.month': '月',
      'stats.period.year': '年',
      'stats.locale': 'zh-CN',
      'stats.range.week': '{from} – {to}',
      'stats.range.month': '{year} 年 {month} 月',
      'stats.range.year': '{year} 年',
      'stats.dow.short': '一,二,三,四,五,六,日',
      'stats.legend.less': '少',
      'stats.legend.more': '多',
      'stats.date.short': '{month} 月 {day} 日',
      'stats.date.full': '{month} 月 {day} 日',
      'stats.week.number': '第 {number} 周 · 周一起算',
      'stats.recorded': '已记录 {count} 天',
      'stats.until.today': '截至 {date}',
      'stats.back.week': '回到本周',
      'stats.back.month': '回到本月',
      'stats.back.year': '回到今年',
      'stats.prev.week': '上一周',
      'stats.prev.month': '上个月',
      'stats.prev.year': '上一年',
      'stats.next.week': '下一周',
      'stats.next.month': '下个月',
      'stats.next.year': '下一年',
      'stats.kpi.completed': '完成',
      'stats.kpi.planned': '完成的计划时长',
      'stats.kpi.planned.hint': '已完成时间块的计划时长之和（结束 − 开始），不是专注计时。',
      'stats.kpi.completionRate': '完成率',
      'stats.kpi.completionRate.hint': '原定在本周期的任务里完成了多少。往期逾期后补完的不计入分子，旧账不算本周成绩。',
      'stats.kpi.onTimeRate': '准时率',
      'stats.kpi.onTimeRate.hint': '在最初设定的截止时间前完成。推迟之后再完成算延期。',
      'stats.unit.items': '项',
      'stats.unit.hours': '小时',
      'stats.unit.days': '天',
      'stats.delta.week': '较上周 {delta}',
      'stats.delta.month': '比上月同期 {delta}',
      'stats.delta.year': '较去年 {delta}',
      'stats.delta.rate.week': '上周 {pct}%',
      'stats.delta.rate.month': '上月同期 {pct}%',
      'stats.delta.rate.year': '去年 {pct}%',
      'stats.delta.planned': '{count} 个时间块 · 日均 {hours} 小时',
      'stats.delta.rate.detail': '原定 {scheduled} 项 · 完成 {done} 项',
      'stats.delta.ontime.detail': '{of} 项里 {onTime} 项在截止前完成',
      'stats.delta.avg': '{count} 天 · 日均 {avg} 项',
      'stats.trend.title': '每天完成',
      'stats.trend.sub': '按完成时间',
      'stats.legend.ontime': '按时',
      'stats.legend.late': '延期完成',
      'stats.trend.avg': '日均 {count}',
      'stats.trend.future': '还有 {count} 天没到',
      'stats.trend.peak': '{date} 最多，完成 {count} 项',
      'stats.trend.tip': '{date} · {count} 项 · {onTime} 按时 · {late} 延期',
      'stats.trend.none': '这个周期还没有完成。',
      'stats.streak.title': '坚持',
      'stats.streak.longest': '最长 {count} 天',
      'stats.streak.value': '{count} 天',
      'stats.streak.streak': '连续 {count} 天',
      'stats.streak.days': '有安排的日子里活跃 {done} / {total} 天',
      'stats.streak.rest': '没有安排的日子不打断',
      'stats.quad.title': '完成来自哪个象限',
      'stats.quad.total': '共 {count} 项',
      'stats.quad.none': '另有 {count} 项未分级。',
      'stats.quad.compare': 'Q2 占比 {now}%，上一周期 {before}%。',
      'stats.quad.nocompare': '记录满一周后，会显示与上一周期的比较。',
      'stats.tags.title': '按标签',
      'stats.plans.title': '按计划',
      'stats.groups.untagged': '无标签',
      'stats.groups.noplan': '不属于计划',
      'stats.groups.viewall': '在「全部」里查看',
      'stats.hours.title': '什么时间完成',
      'stats.hours.hint': '按完成时间的小时统计；只看本周期完成的项。',
      'stats.hours.peak': '高峰 {from}–{to} 点，完成 {count} 项',
      'stats.hours.each': '每格 2 小时',
      'stats.hours.none': '数据还太少，看不出时段。',
      'stats.health.title': '计划健康度',
      'stats.health.sub': '进度 vs 时间 · {count} 个进行中的计划',
      'stats.health.goplans': '去计划页',
      'stats.health.steps': '{done} / {total} 步',
      'stats.health.meta': '{start} 开始 · 截止 {deadline} · 还剩 {count} 天',
      'stats.health.meta.nodeadline': '{start} 开始 · 没有截止',
      'stats.health.starting': '刚起步 · 还看不出速度',
      'stats.health.ahead': '预计 {date} 完成 · 提前 {count} 天',
      'stats.health.behind': '按当前速度 {date} · 晚 {count} 天',
      'stats.health.ontrack': '进度正常 · 预计 {date}',
      'stats.health.noprogress': '近两周没有进展',
      'stats.insights.label': '洞察',
      'stats.insight.kind.plan': '计划',
      'stats.insight.kind.quad': '象限',
      'stats.insight.kind.rhythm': '节奏',
      'stats.insight.plan-behind': '「{title}」截止 {deadline}，按当前速度要到 {eta}，晚 {days} 天。',
      'stats.insight.plan-behind.reschedule': '重新排期',
      'stats.insight.plan-behind.agent': '让 agent 给建议',
      'stats.insight.carry-over': '{late} 项是延期后完成的，其中 {carried} 项是往期逾期补完的。排的比能做完的多一些。',
      'stats.insight.carry-over.act': '调整本周期剩余安排',
      'stats.insight.q1-heavy': '一半的完成来自 Q1（{q1} 项），Q2 只有 {q2} 项。紧急的事做得多，重要不紧急的还在排队。',
      'stats.insight.q1-heavy.act': '看 Q2 里还没做的 {count} 项',
      'stats.insight.peak-day': '{date} 完成最多，{count} 项，占 {share}%。',
      'stats.insight.peak-day.act': '看看那天做了什么',
      'stats.insight.time-peak': '高峰在 {from}–{to} 点，完成了 {count} 项。',
      'stats.insight.time-peak.act': '把 Q2 排进这个时段',
      'stats.insight.q2-up': '「重要不紧急」的完成占比从 {before}% 升到 {after}%。',
      'stats.insight.streak-best': '连续 {count} 天，是新的最长纪录。',
      'stats.needmore.title': '再记录 {count} 天，这里会出现每天的趋势',
      'stats.needmore.body': '趋势和与上一周期的比较要等记录满一个完整周（7 天）才会显示，样本太少时画出来的柱子容易误导。本周期已完成：{days}。',
      'stats.needmore.goto': '回到今天',
      'stats.needmore.none': '还没有完成',
      'stats.method': '完成率按「原定在本周期的任务」计算，连续天数只看有安排的日子。',
      'stats.method.link': '详细口径',
      'stats.method.title': '每个数字怎么算',
      'stats.method.completed.name': '完成',
      'stats.method.completed': '本周期内完成的待办数，按完成时间归日；循环任务每一期各算一项，重开后再次完成只算一次。',
      'stats.method.planned.name': '完成的计划时长',
      'stats.method.planned': '已完成时间块的计划时长之和（结束 − 开始，单块最多 16 小时）。它衡量的是「按计划做完的事有多长」，不是专注计时。',
      'stats.method.rate.name': '完成率',
      'stats.method.rate': '原定落在本周期的任务（以第一次设定的截止时间为准）里，已经完成的比例。往期逾期后补完的不计入本期分子；分母不足 5 项时只显示「完成 / 原定」。',
      'stats.method.ontime.name': '准时率',
      'stats.method.ontime': '在最初设定的截止时间前完成的占比。推迟之后再完成算延期；没有截止时间的完成不参与计算。',
      'stats.method.streak.name': '连续天数',
      'stats.method.streak': '从今天（或昨天）往前数，连续有完成的天数。有安排却一项都没完成才算中断；没有安排任务的日子跳过、不打断；今天还没结束也不算断。',
      'stats.method.scheduled.name': '有安排的日子',
      'stats.method.scheduled': '当天有任一任务的开始时间或截止时间落在这一天的日子。活跃天数只在这些日子里统计，没安排的周末不会拉低它。',
      'stats.method.insights.name': '洞察',
      'stats.method.insights': '由规则生成的陈述句，每屏最多三条：计划落后于进度、延期完成偏多、完成集中在 Q1、最忙的一天、高峰时段、Q2 占比上升、新的最长连续。只陈述事实，每条附带一个可执行的动作。',
      'stats.method.foot': '趋势图和与上一周期的比较要等记录满 7 天才显示。统计从账本的第一条记录开始，之前完成的待办没有时间戳，不计入。',
      'stats.local': '统计需要连接 DSH 宿主。',
      'stats.review': '周报',
      // ── 年视图：53 周方格与按月柱图 ──
      'stats.heat.title': '每天完成',
      'stats.heat.sub': '点月份看该月',
      'stats.heat.tip': '{date} · {weekday} · {count} 项',
      'stats.heat.tip.today': '{date} · 今天 · {count} 项',
      'stats.heat.tip.more': '还有 {count} 项',
      'stats.heat.grid': '{year} 年每天完成项数，{weeks} 周 × 7 天，每列一周',
      'stats.heat.cell': '{date}，{count} 项',
      'stats.heat.level.0': '无',
      'stats.heat.level.1': '少',
      'stats.heat.level.2': '一些',
      'stats.heat.level.3': '较多',
      'stats.heat.level.4': '多',
      'stats.heat.legend.norecord': '斜纹 = 尚无记录',
      'stats.heat.summary': '今年完成 {total} 项 · 活跃 {active} 天 · 最长连续 {longest} 天',
      'stats.heat.hint': '方向键逐日移动，PageUp / PageDown 跳到一列首尾，Home / End 跳到一行首尾，Enter 打开那天',
      'stats.months.title': '按月完成',
      'stats.months.tip': '{month} 月 {count} 项（从 {day} 日起）',
      'stats.months.until': '{month} 月最多，{count} 项（截至 {day} 日）',
      'stats.months.norecord': '{month} 月 · 尚无记录',
      'stats.months.late': '柱内浅色为延期完成',
      'stats.streak.year.active': '活跃天数',
      'stats.streak.year.current': '当前连续',
      'stats.streak.year.longest': '最长连续',
      'stats.insight.steady-weekday': '周{weekday}是最稳定的一天：记录以来的 {total} 个周{weekday}全部有完成，平均 {avg} 项。',
      'stats.insight.steady-weekday.act': '把 Q2 任务排到周{weekday}',
      'stats.insight.gap-month': '{month} 月有 {count} 个工作日没有完成；同月延期完成 {late} 项。',
      'stats.insight.gap-month.act': '看 {month} 月',
      // ── 每周回顾弹层 ──
      'review.eyebrow': '每周回顾 · {range}',
      'review.title': '这一周，你完成了 {count} 项',
      'review.completed': '完成',
      'review.completed.more': '比上周多 {count} 项',
      'review.completed.fewer': '比上周少 {count} 项',
      'review.completed.same': '与上周持平',
      'review.rate': '完成率 · 原定 {scheduled} 项',
      'review.rate.delta': '上周 {pct}%',
      'review.active': '有安排的日子里活跃',
      'review.active.rest': '其余日子没有安排',
      'review.active.none': '这一周没有安排任务',
      'review.good': '做得好的',
      'review.note': '值得注意的',
      'review.next': '下周建议',
      'review.good.peak': '{date} 完成最多，{count} 项',
      'review.good.q2': '「重要不紧急」的完成占比从 {before}% 升到 {after}%',
      'review.good.streak': '连续 {count} 天有完成',
      'review.good.ontime': '{pct}% 在最初的截止时间前完成',
      'review.good.rate': '完成率 {pct}%，上周 {before}%',
      'review.note.late': '{late} 项是延期后完成的，其中 {carried} 项是往期逾期补完的。这一周排得比能做完的多一些。',
      'review.note.behind': '{count} 个计划落后于进度：{titles}',
      'review.note.none': '这一周没有什么要特别指出的。',
      'review.next.carry': '把本周没做完的 {count} 项排进下周前三天，其余按原计划推进。每天留一个空的时间块给补做。',
      'review.next.none': '保持这个节奏——本周没有结转。',
      'review.carry': '本周还有 {open} 项没完成 · 其中 {overdue} 项已逾期',
      'review.carry.view': '查看',
      'review.carry.act': '排进下周',
      'review.agent': '让 agent 帮我复盘',
      'review.close': '关闭',
      'review.auto': '每周一显示一次 · 可在设置里关闭',
      'review.manual.notice': '复盘提示词已复制——粘贴到对话里即可。',
      'review.failed': '没能发起复盘对话。',
      'kbd.stats': '统计',
      'tab.calendar': '日历',
      'cal.prev': '上一月',
      'cal.next': '下一月',
      'cal.today': '回到今天',
      'cal.more': '+{count} 项',
      'cal.undated': '无日期待办——拖到某天即可排期',
      'cal.drop.hint': '拖到该日',
      'import': '导入',
      'import.placeholder': '粘贴 markdown（标题行成计划、列表行成待办——日期/循环/优先级/#标签 都会解析）或 JSON 备份…',
      'import.preview': '将创建 {plans} 个计划、{todos} 条待办',
      'import.json.merge': 'JSON 备份按合并导入：已存在的 id 会跳过。',
      'import.submit': '导入',
      'import.empty': '还没有可导入的内容。',
      'import.done': '已导入 {plans} 个计划、{todos} 条待办。',
      'layout.label': '布局',
      'layout.timeline': '时间轴',
      'layout.quadrant': '四象限',
      'kbd.layout': '切换时间轴 / 四象限',
      'quad.unsorted': '未分类',
      'quad.unsorted.hint': '拖到下方象限即设置优先级',
      'quad.unsorted.expand': '展开全部未分类任务',
      'quad.unsorted.collapse': '只显示第一条未分类任务',
      'quad.count': '{count} 项',
      'quad.empty': '拖到这里，或点行内矩阵图标',
      'quad.drop.hint': '拖到该象限',
      'quad.hint.q1': '先做',
      'quad.hint.q2': '安排时间',
      'quad.hint.q3': '减少干扰',
      'quad.hint.q4': '考虑放弃',
      'gen.goal.placeholder': '一句话描述目标，自动生成一整套计划',
      'gen.goal.hint': '截止时间与每天投入会自动识别 · ',
      'gen.goal.example': '「一周内完成插件开发并上线插件市场」',
      'gen.start': '生成计划',
      'gen.banner.title': '正在生成「{title}」',
      'gen.banner.open': '打开对话',
      'gen.banner.resume': '查看',
      'gen.banner.manual': '当前宿主不支持从面板发起对话；把提示词粘贴到新对话里，向导会自动继续。',
      'gen.banner.copy': '复制提示词',
      'gen.cancel': '取消',
      'gen.stage.parsing': '理解',
      'gen.stage.researching': '调研',
      'gen.stage.asking': '决策',
      'gen.stage.drafting': '拆解',
      'gen.stage.preview': '预览',
      'gen.stage.committed': '写入',
      'gen.stage.failed': '失败',
      'gen.stage.cancelled': '已取消',
      'gen.rail.deadline': '截止 {date}',
      'gen.rail.budget': '每天 {hours} 小时',
      'gen.rail.facts': '{count} 条事实',
      'gen.rail.questions': '{count} 个问题',
      'gen.rail.steps': '{count} 步',
      'gen.rail.round': '第 {round} 轮',
      'gen.wizard.title': '生成计划',
      'gen.wizard.step': '第 {n} 步 · 共 5 步',
      'gen.wizard.notwritten': '尚未写入任何内容',
      'gen.wizard.elapsed': '开始于 {time}',
      'gen.wizard.source.session': '来源：后台对话',
      'gen.wizard.source.manual': '来源：由你发起的对话',
      'gen.wizard.minimize': '收起',
      'gen.understand.title': '先确认理解是否正确',
      'gen.understand.sub': '每个字段都可以改，调研与排期会按这里的值进行。',
      'gen.understand.start': '开始调研',
      'gen.field.title': '目标',
      'gen.field.deadline': '截止',
      'gen.field.budget': '每天投入',
      'gen.field.budget.value': '每天 {hours} 小时',
      'gen.field.scope': '范围',
      'gen.field.none': '未设置',
      'gen.research.title': '正在调研现状',
      'gen.research.sub': '会影响计划的事实会随调研逐条出现在这里。每轮调研结束后，生成器要么开始起草，要么就还缺的信息向你提问。',
      'gen.research.empty': '等待第一条事实…',
      'gen.research.skip': '跳过剩余调研',
      'gen.research.expect': '调研通常需要 1–3 分钟；本轮结束后，没有缺失的信息就直接起草，否则会再问你一轮。',
      'gen.research.slow': '已有 {time} 没有新动静，可以继续等待，或跳过剩余调研。',
      'gen.research.round': '第 {round} 轮调研',
      'gen.research.decided': '已决策：',
      'gen.activity.elapsed': '已进行 {time}',
      'gen.activity.starting': '正在启动生成器…',
      'gen.activity.manual': '等待你发起的对话里的生成器汇报…',
      'gen.activity.think': '思考中',
      'gen.activity.tool': '调用工具 {name}',
      'gen.activity.running': '进行中',
      'gen.activity.done': '已完成',
      'gen.activity.failed': '失败',
      'gen.activity.turnEnd': '生成器结束了这一轮但没有提问，请查看对话。',
      'gen.activity.trail': '最近动静',
      'gen.activity.chars': '已输出约 {count} 字',
      'gen.drafting.title': '正在拆解计划',
      'gen.drafting.sub': '调研已完成：生成器正根据事实与你的选择安排步骤与时间块，并写出风险与完成定义；草稿会先给你预览，不会直接写入。',
      'gen.drafting.basedOn': '按你的选择：',
      'gen.drafting.generating': '正在生成草稿',
      'gen.drafting.starting': '等待生成器开始起草…',
      'gen.drafting.expect': '拆解通常需要 1–3 分钟，步骤多时更久；字数会随着生成实时增长。',
      'gen.drafting.slow': '已有 {time} 没有新动静，生成器可能仍在思考；可以先收起向导，稍后再看。',
      'gen.manual.body': '当前宿主不支持从面板发起对话。把提示词复制到新对话里，向导会自动继续。',
      'gen.manual.launchFailed': '后台对话启动失败（{reason}），向导已改为手动模式。',
      'gen.manual.started': '生成器正在你发起的对话里调研，事实会随它的汇报同步出现在这里。',
      'gen.manual.answered': '已记录你的回答。把下面的继续提示复制到同一个对话里，向导会自动继续。',
      'gen.manual.copy.answers': '复制继续提示',
      'gen.manual.notice.answers': '继续提示已复制，粘贴到生成器的对话里即可。',
      'gen.manual.notice.skip': '跳过提示已复制，粘贴到生成器的对话里即可。',
      'gen.decide.title': '{count} 个问题会改变计划走向',
      'gen.decide.sub': '其余细节已按推荐处理，可以直接跳过。',
      'gen.decide.round': '第 {round} 轮决策',
      'gen.decide.after': '采用后生成器会带着你的回答再调研一轮，然后直接起草，或就仍缺的信息继续提问（决策最多 {max} 轮）。',
      'gen.decide.skip': '跳过，全部按推荐',
      'gen.decide.submit': '采用所选，继续调研',
      'gen.decide.recommended': '推荐',
      'gen.decide.facts': '调研',
      'gen.preview.title': '{steps} 步 · {days} 天',
      'gen.preview.buffer': '缓冲 {count} 天',
      'gen.preview.over': '会超过截止日',
      'gen.preview.sub': '勾掉不要的步骤、改时间、拖动排序；总时长会随之重算。',
      'gen.preview.removed': '已去掉 {count} 步。',
      'gen.preview.empty': '所有步骤都已去掉。',
      'gen.preview.day.count': '{count} 步',
      'gen.preview.risks': '风险与兜底',
      'gen.preview.dod': '完成定义',
      'gen.preview.back': '返回修改问题',
      'gen.preview.write': '写入计划 · {count} 步',
      'gen.preview.edit.time': '修改时间',
      'gen.preview.start': '开始',
      'gen.preview.end': '结束',
      'gen.preview.save': '保存',
      'gen.preview.cancel': '取消',
      'gen.write.title': '已写入计划',
      'gen.write.body': '计划「{title}」已包含 {count} 步。',
      'gen.write.open': '打开计划',
      'gen.write.close': '关闭',
      'gen.failed.title': '生成中断了',
      'gen.failed.retry': '重试',
      'gen.cancelled.title': '本次生成已取消',
      'gen.cancelled.sub': '没有写入任何内容，随时可以重新开始。',
    };

    /** Tab values in toolbar order. */
    const TABS = ['today', 'calendar', 'plans', 'all', 'stats'];
    /** Filter values in toolbar order (the All tab). */
    const FILTERS = ['all', 'active', 'overdue', 'completed', 'important'];
    /** The shortcuts-help groups: a heading label key, then rows of [combos, label key].
     * One combo is a "+"-joined set of keycaps; several combos are alternatives
     * ("↑" or "↓" or "j" or "k"). */
    const KBD_HELP_GROUPS = [
      ['kbd.group.nav', [
        [['N'], 'kbd.new'],
        [['/'], 'kbd.search'],
        [['1', '2', '3', '4', '5'], 'kbd.tabs'],
        [['V'], 'kbd.layout'],
        [['?'], 'kbd.help'],
      ]],
      ['kbd.group.actions', [
        [['Space'], 'kbd.toggle'],
        [['Enter'], 'kbd.expand'],
        [['E'], 'kbd.edit'],
        [['P'], 'kbd.priority'],
        [['Shift+P'], 'kbd.pin'],
        [['Del', 'Backspace'], 'kbd.delete'],
        [['Ctrl+Z'], 'kbd.undo'],
      ]],
      ['kbd.group.select', [
        [['X'], 'kbd.select'],
        [['Esc'], 'kbd.esc'],
      ]],
    ];
    /** Mac keycaps show ⌘ where Windows and Linux show Ctrl. */
    const IS_MAC = typeof navigator !== 'undefined'
      && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
    /** Priority cycle for the P key: none → q1 → q2 → q3 → q4 → none. */
    const PRIORITY_CYCLE = [undefined, 'q1', 'q2', 'q3', 'q4'];
    /** Sort rank per Eisenhower quadrant; unset sorts last within the same due time. */
    const PRIORITY_RANK = { q1: 0, q2: 1, q3: 2, q4: 3 };
    /** Sort rank of one todo's priority; unset sorts last. */
    const priorityRankOf = (todo) => PRIORITY_RANK[todo.priority] ?? 3;
    /** The next priority in the cycle: none → high → medium → low → none. */
    const nextPriorityOf = (todo) => {
      const at = PRIORITY_CYCLE.indexOf(todo.priority);
      return PRIORITY_CYCLE[(at + 1) % PRIORITY_CYCLE.length];
    };

    // ── Legacy browser storage: the pre-share copy and the migration source ──

    /** Accept one stored record or reject it, regenerating missing ids. */
    function sanitizeItem(raw, index) {
      if (typeof raw !== 'object' || raw === null) return null;
      const text = typeof raw.text === 'string' ? raw.text.trim().slice(0, MAX_TEXT) : '';
      if (text === '') return null;
      const due = typeof raw.due === 'number' && Number.isFinite(raw.due) ? raw.due : undefined;
      const priority = raw.priority === 'high' || raw.priority === 'medium' || raw.priority === 'low'
        ? raw.priority : undefined;
      return {
        id: typeof raw.id === 'string' && raw.id !== '' ? raw.id : 'plan-' + index + '-' + Math.random().toString(36).slice(2, 10),
        text,
        ...(due !== undefined ? { due } : {}),
        ...(priority !== undefined ? { priority } : {}),
        done: raw.done === true,
        createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
      };
    }

    /** Read the legacy list; a missing or malformed store starts empty. */
    function loadLocalTodos() {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (raw === null) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        const items = [];
        for (let i = 0; i < parsed.length; i++) {
          const item = sanitizeItem(parsed[i], i);
          if (item !== null) items.push(item);
        }
        return items;
      } catch (_error) {
        return [];
      }
    }

    /** Persist the legacy list; an unavailable store keeps the session in memory. */
    function saveLocalTodos(todos) {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(todos));
      } catch (_error) {
        // Private-mode or full storage: the list still works until reload.
      }
    }

    /** Park a superseded legacy copy instead of destroying it. */
    function parkLocalTodos(todos) {
      try {
        window.localStorage.setItem(STORAGE_KEY + '.dropped', JSON.stringify(todos));
        window.localStorage.removeItem(STORAGE_KEY);
      } catch (_error) {
        // An unavailable store cannot park the copy either; clearing proceeds.
      }
    }

    // ── Shared-store route helpers (same-origin, inside the auth fence) ──

    /** GET the shared store; resolves with the parsed body. */
    async function apiGet() {
      const response = await fetch(API_PATH, {
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
      });
      if (!response.ok) throw new Error('http-' + response.status);
      return await response.json();
    }

    /**
     * POST one mutation; resolves with the parsed body.
     * @param payload - `{ action, ... }` as the route defines.
     */
    async function apiPost(payload) {
      const response = await fetch(API_PATH, {
        credentials: 'same-origin',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new Error('http-' + response.status);
      return await response.json();
    }

    /** GET the statistics of one period; resolves with the parsed body. */
    async function apiStats(period, anchor) {
      const query = 'period=' + encodeURIComponent(period) + (anchor !== null && anchor !== undefined ? '&anchor=' + encodeURIComponent(String(anchor)) : '');
      const response = await fetch(API_PATH.replace(/items$/, 'stats') + '?' + query, {
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
      });
      if (!response.ok) throw new Error('http-' + response.status);
      return await response.json();
    }

    /** Fresh unique id for a local-mode todo. */
    function createId() {
      const cryptoApi = window.crypto;
      if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
      return 'plan-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    }

    // ── Due-time formatting in the browser's own timezone and words ──

    /** Two-digit zero padding. */
    function pad2(value) {
      return String(value).padStart(2, '0');
    }

    /** Local midnight of the given time. */
    function startOfDay(ms) {
      const date = new Date(ms);
      return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    }

    // ── Reminder arithmetic (mirrors the Host's reminders.js; see test parity) ──

    /** The offsets the time editor's reminder control offers, in minutes (reminders.js REMIND_OFFSETS). */
    const REMIND_OFFSETS = [0, 10, 30, 60, 1440];

    /** The time of one anchor kind on a todo: start → its start time, else its due time. */
    function anchorTimeOf(todo, kind) {
      return kind === 'start' ? todo.start : todo.due;
    }

    /**
     * The anchors a todo's rule reminds at (store.js remindAnchorsOf): the
     * rule's `at` narrowed to the times the todo has, or the smart default —
     * its start time when it has one, else its due time.
     */
    function remindAnchorsOf(todo) {
      if (todo === undefined || todo === null || todo.remind === undefined) return [];
      const hasStart = todo.start !== undefined;
      const hasDue = todo.due !== undefined;
      const wanted = todo.remind.at !== undefined ? todo.remind.at : hasStart ? 'start' : 'due';
      if (wanted === 'both') return [...(hasStart ? ['start'] : []), ...(hasDue ? ['due'] : [])];
      if (wanted === 'start') return hasStart ? ['start'] : hasDue ? ['due'] : [];
      return hasDue ? ['due'] : hasStart ? ['start'] : [];
    }

    /**
     * The moment one anchor's reminder fires — its time minus the offset — or
     * undefined without a rule or such a time. Without `kind`, the earliest
     * anchor not yet delivered.
     */
    function remindTriggerOf(todo, kind) {
      if (todo === undefined || todo === null || todo.remind === undefined) return undefined;
      if (kind === undefined) {
        let best;
        for (const one of remindAnchorsOf(todo)) {
          if (todo.reminded !== undefined && todo.reminded[one] !== undefined) continue;
          const trigger = remindTriggerOf(todo, one);
          if (trigger !== undefined && (best === undefined || trigger < best)) best = trigger;
        }
        return best;
      }
      const anchor = anchorTimeOf(todo, kind);
      return anchor === undefined ? undefined : anchor - todo.remind.offsetMin * 60000;
    }

    /**
     * When the panel next expects a reminder for one todo: a pending snooze,
     * else the earliest trigger not yet delivered; undefined once every anchor
     * is delivered, for a done todo, or one without a rule.
     */
    function nextReminderOf(todo, now) {
      if (todo.done || todo.remind === undefined) return undefined;
      if (todo.snoozeUntil !== undefined) return todo.snoozeUntil;
      return remindTriggerOf(todo);
    }

    /** The segmented control's words for one offset: at time, N min, 1 hour, 1 day before. */
    function remindOffsetLabel(offsetMin, t) {
      if (offsetMin === 0) return t('remind.at');
      if (offsetMin === 1440) return t('remind.before.day');
      if (offsetMin === 60) return t('remind.before.hour');
      return t('remind.before', { minutes: offsetMin });
    }

    /** The words for a rule's anchor as the todo makes it: "开始时", "到期时", or both. */
    function remindAnchorLabel(todo, t) {
      const kinds = remindAnchorsOf(todo);
      if (kinds.length === 2) return t('remind.anchor.both');
      return kinds[0] === 'start' ? t('remind.anchor.start') : t('remind.anchor.due');
    }

    /**
     * The reminders inside the coming window, soonest first: one entry per
     * anchor not yet delivered — `{ todo, at, kind }` — snoozes included.
     */
    function upcomingReminders(todos, now, hours = 24) {
      const list = [];
      for (const todo of todos) {
        if (todo.done || todo.remind === undefined) continue;
        if (todo.snoozeUntil !== undefined) {
          if (todo.snoozeUntil >= now && todo.snoozeUntil < now + hours * 3600 * 1000) {
            list.push({ todo, at: todo.snoozeUntil, kind: todo.snoozeKind === 'start' ? 'start' : 'due' });
          }
          continue;
        }
        for (const kind of remindAnchorsOf(todo)) {
          if (todo.reminded !== undefined && todo.reminded[kind] !== undefined) continue;
          const at = remindTriggerOf(todo, kind);
          if (at !== undefined && at >= now && at < now + hours * 3600 * 1000) list.push({ todo, at, kind });
        }
      }
      return list.sort((left, right) => left.at - right.at);
    }

    /**
     * The reminders the Host delivered since the last look: an anchor stamp
     * (`reminded[kind]`) that grew from the value remembered for the todo,
     * and is recent (a minute). `seen` (todo id → newest stamp seen) is
     * updated in place: a todo without stamps is remembered as 0 so its first
     * delivery still counts, while a stamp seen for the first time is
     * history — the panel just opened — and never becomes a banner. Ids that
     * left the list are forgotten. Returns `[{ todo, kind }]`.
     */
    function freshReminders(todos, seen, now) {
      const fresh = [];
      for (const todo of todos) {
        const stamps = todo.reminded !== undefined && typeof todo.reminded === 'object' ? todo.reminded : {};
        const kinds = Object.keys(stamps).filter((kind) => typeof stamps[kind] === 'number');
        if (kinds.length === 0) { seen.set(todo.id, 0); continue; }
        const newest = Math.max(...kinds.map((kind) => stamps[kind]));
        const previous = seen.get(todo.id);
        seen.set(todo.id, newest);
        if (previous === undefined || newest <= previous || newest < now - 60000) continue;
        const kind = kinds.find((one) => stamps[one] === newest);
        if (kind !== undefined) fresh.push({ todo, kind });
      }
      const live = new Set(todos.map((todo) => todo.id));
      for (const id of [...seen.keys()]) if (!live.has(id)) seen.delete(id);
      return fresh;
    }

    /**
     * Format one due time for the row chip: 今天/明天 plus clock time for the
     * near days, otherwise a locale-shaped date-time. The combined Intl form
     * carries each locale's own separator (the en comma, the zh space).
     * @param ms - due epoch milliseconds.
     * @param now - current epoch milliseconds.
     * @param t - locale seat.
     * @param compactToday - drop the 今天 prefix (the overdue chip already
     *   names the day it slipped from).
     */
    function formatDue(ms, now, t, compactToday) {
      const date = new Date(ms);
      const clock = pad2(date.getHours()) + ':' + pad2(date.getMinutes());
      const days = Math.round((startOfDay(ms) - startOfDay(now)) / 86400000);
      if (days === 0) return compactToday === true ? clock : t('time.today', { time: clock });
      if (days === 1) return t('time.tomorrow', { time: clock });
      const sameYear = date.getFullYear() === new Date(now).getFullYear();
      return new Intl.DateTimeFormat(undefined, {
        ...(sameYear ? {} : { year: 'numeric' }),
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(date);
    }

    /** Decorative occupant for the plan sidebar entry; the sidebar owns the label. */
    /** Localized label of one stored repeat rule, for badges and tooltips. */
    function repeatText(repeat, t) {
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

    // ── Smart input: natural language → structured creation fields ──

    /** Local calendar key 'YYYY-MM-DD' of one epoch in the browser timezone. */
    function dateKeyOf(ms) {
      const date = new Date(ms);
      return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
    }

    /** True when one time sits at its local day's very end (23:59). */
    function isEndOfDay(ms) {
      const date = new Date(ms);
      return date.getHours() === 23 && date.getMinutes() === 59;
    }

    /** ISO weekday 1-7 (Monday-Sunday) of one epoch. */
    function isoWeekdayOf(ms) {
      const day = new Date(ms).getDay();
      return day === 0 ? 7 : day;
    }

    /** Chinese weekday characters to ISO numbers, 1 = Monday. */
    const WEEKDAY_ZH = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7 };

    /**
     * Resolve one date phrase — X月X号, YYYY-MM-DD, or MM-DD — to a local
     * calendar key; a month-day already past rolls to next year. Null when
     * the phrase is not a real date.
     */
    function resolveDateToken(token, today) {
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
     * One clock phrase to 'HH:mm': an optional part-of-day word (凌晨/早上/
     * 上午/中午/下午/傍晚/晚上) plus an hour with 点半 / 点M / :MM minutes.
     * Evening hours fold past noon; 晚上12点 and 24点 land on 23:59.
     */
    function clockOf(part, hourRaw, minuteRaw) {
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
    const CLOCK_ATOM = '(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|今晚|明晚)?(\\d{1,2})(?:[点时](半|[0-5]?\\d)?|[:：]([0-5]\\d))';

    /**
     * Parse one natural-language todo line into creation fields. Recognized
     * tokens are consumed from the title; a date word directly followed by
     * 的 (as in 准备明天的面试) stays part of the title. A single clock is
     * the start time — a point in time — unless a deadline marker or a
     * repeat rule makes it the due time; a range gives start and end. #tag
     * tokens collect into tags. Pure and offline.
     * @returns { text, date, start, end, repeat, until, planId, priority,
     *   tags } with 'YYYY-MM-DD'/'HH:mm' strings or nulls; repeat is a
     *   stored-shape rule or null; planId matches one of the given plans or
     *   null; priority is 'high' | 'medium' | 'low' or null; tags is a
     *   string array or null.
     */
    function parseSmartInput(raw, plans, todayStart) {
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
      // combine — 重要且紧急 → q1, 重要 alone → q2, 紧急 alone → q3. The
      // boundary guards keep 不重要/很重要/紧急性 in the title.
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

      // Tags: #tag tokens (several allowed), consumed from the title. A #
      // inside a word (issue#123) never matches — only standalone tokens do.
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
      // second atom inherits the first's part-of-day when it carries none
      // of its own ("晚上9点到9点半" ends at 21:30, not 09:30).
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
        // "晚上7点半提醒我吃饭" — so it becomes the start time and the
        // reminder fires then. Two exceptions keep it as the due time: a
        // deadline marker around the clock (7点半前 / 7点半之前 / 截止7点半 /
        // by 7:30 — a bare 前 only when it does not open a word of its own,
        // so "7点半前往机场" keeps 前往 in the title), and a recurring todo,
        // whose rounds anchor on their due time.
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
    function parseSmartPlanInput(raw, todayStart) {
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
     * Build one stored repeat object from picker fields, or null for 'none'.
     * An invalid in-progress rule (weekly with no weekday picked, an
     * out-of-range number) also returns null.
     */
    function buildRepeatOf(freq, weekdays, every, monthDay, until) {
      if (freq === 'none' || freq === undefined) return null;
      const untilKey = typeof until === 'string' && until !== '' ? until : undefined;
      if (freq === 'daily') return untilKey !== undefined ? { freq: 'daily', until: untilKey } : { freq: 'daily' };
      if (freq === 'weekly') {
        if (!Array.isArray(weekdays) || weekdays.length === 0) return null;
        return { freq: 'weekly', weekdays: weekdays.slice(), ...(untilKey !== undefined ? { until: untilKey } : {}) };
      }
      if (freq === 'interval') {
        const days = Math.trunc(Number(every));
        if (!Number.isFinite(days) || days < 1 || days > 365) return null;
        return { freq: 'interval', days, ...(untilKey !== undefined ? { until: untilKey } : {}) };
      }
      if (freq === 'monthly') {
        const day = Math.trunc(Number(monthDay));
        if (!Number.isFinite(day) || day < 1 || day > 31) return null;
        return { freq: 'monthly', day, ...(untilKey !== undefined ? { until: untilKey } : {}) };
      }
      return null;
    }

    /**
     * Resolve the creation forms' date/start/end inputs into the stored due
     * and start. A date with no times is due at its day's very end; a
     * cross-midnight block (end at or before start) rolls its due to the
     * next day; non-finite values drop out. Pure and offline.
     */
    function resolveTimes(date, start, end) {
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
    function parseTagsInput(raw) {
      if (typeof raw !== 'string') return [];
      const tags = [];
      for (const piece of raw.split(/[\s,，、]+/)) {
        const tag = piece.replace(/^#+/, '').trim().slice(0, 24);
        if (tag !== '' && !tags.includes(tag) && tags.length < 8) tags.push(tag);
      }
      return tags;
    }

    /** One tags array back into the input line's display form. */
    function tagsInputOf(tags) {
      return Array.isArray(tags) ? tags.join(' ') : '';
    }

    /**
     * Completion stats for the Today heading: todos completed this
     * Monday-start week, and the streak of consecutive days with a
     * completion — counting back from today (or yesterday when today has
     * none yet), skipping days nothing was scheduled on, stopping at the
     * first scheduled day without a completion or at the oldest record. The
     * same rule as shared.js `headingStats` (test/shared.test.js keeps them
     * equal); the ledger is the store's, or the todos' own done stamps when
     * no host is connected. Pure and offline.
     */
    function weekStats(todos, completions, now) {
      return headingStats(ledgerOf(todos, completions), now);
    }

    /** The completion ledger to count from: the store's when it has one, else the todos' done stamps. */
    function ledgerOf(todos, completions) {
      const list = Array.isArray(completions) ? completions : [];
      if (list.length > 0) return list;
      return (Array.isArray(todos) ? todos : [])
        .filter((todo) => todo.done === true && typeof todo.doneAt === 'number')
        .map((todo) => ({ kind: 'complete', todoId: todo.id, at: todo.doneAt, firstDue: todo.firstDue ?? todo.due, start: todo.start }));
    }

    /** The heading's two numbers over a ledger (see weekStats). */
    function headingStats(completions, now) {
      const entries = Array.isArray(completions) ? completions : [];
      const completes = entries.filter((entry) => entry.kind !== 'skip');
      const todayStart = startOfDayLocal(now);
      const week = periodRangeOf('week', now);
      const weekCount = completes.filter((entry) => entry.at >= week.from && entry.at < week.to).length;
      const active = new Set(completes.map((entry) => startOfDayLocal(entry.at)));
      const scheduled = new Set();
      for (const entry of entries) {
        if (entry.firstDue !== undefined) scheduled.add(startOfDayLocal(entry.firstDue));
        if (entry.start !== undefined) scheduled.add(startOfDayLocal(entry.start));
      }
      const floor = completes.length > 0 ? startOfDayLocal(Math.min(...completes.map((entry) => entry.at))) : todayStart;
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

    /** `ms` moved by whole local calendar days (DST-safe). */
    function addDays(ms, count) {
      const date = new Date(ms);
      date.setDate(date.getDate() + count);
      return date.getTime();
    }

    /** [from, to) of one stats period in local time (Monday weeks, calendar months and years). */
    function periodRangeOf(period, anchor) {
      if (period === 'month') {
        const date = new Date(anchor);
        return { from: new Date(date.getFullYear(), date.getMonth(), 1).getTime(), to: new Date(date.getFullYear(), date.getMonth() + 1, 1).getTime() };
      }
      if (period === 'year') {
        const date = new Date(anchor);
        return { from: new Date(date.getFullYear(), 0, 1).getTime(), to: new Date(date.getFullYear() + 1, 0, 1).getTime() };
      }
      const from = addDays(anchor, -((new Date(anchor).getDay() + 6) % 7));
      return { from: startOfDayLocal(from), to: startOfDayLocal(addDays(from, 7)) };
    }

    /** The anchor moved by whole periods, keeping the clock (the ‹ › navigation). */
    function shiftAnchorOf(period, anchor, delta) {
      if (period === 'week') return addDays(anchor, 7 * delta);
      const date = new Date(anchor);
      const day = date.getDate();
      date.setDate(1);
      if (period === 'month') date.setMonth(date.getMonth() + delta);
      else date.setFullYear(date.getFullYear() + delta);
      const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
      date.setDate(Math.min(day, lastDay));
      return date.getTime();
    }

    /** ISO week key 'YYYY-Www' of a time (Monday weeks; the week with the year's first Thursday is W01). */
    function isoWeekKey(ms) {
      const date = new Date(ms);
      const day = date.getDay() === 0 ? 7 : date.getDay();
      const thursday = addDays(date.getTime(), 4 - day);
      const year = new Date(thursday).getFullYear();
      const january4 = new Date(year, 0, 4).getTime();
      const week = Math.floor((thursday - periodRangeOf('week', january4).from) / (7 * 24 * 3600 * 1000)) + 1;
      return year + '-W' + String(week).padStart(2, '0');
    }

    /**
     * The weekly review's sentences, as locale keys with their numbers:
     * up to two things that went well, one thing worth noting, and the
     * suggestion for next week. Only facts; nothing here is a rebuke. Pure.
     */
    function reviewPoints(stats) {
      const good = [];
      const note = [];
      const next = [];
      const trend = stats.trend ?? [];
      const peak = trend.reduce((best, point) => (point.count > best.count ? point : best), trend[0]);
      if (peak !== undefined && peak.count > 0) good.push({ key: 'review.good.peak', params: { date: peak.key, count: peak.count } });
      const rate = stats.kpis.completionRate;
      const q2Now = Math.round((stats.quadrants.q2 / Math.max(1, stats.kpis.completed)) * 100);
      if (stats.previous !== null && stats.previous.completed > 0) {
        const q2Before = Math.round((stats.previous.quadrants.q2 / Math.max(1, stats.previous.completed)) * 100);
        if (q2Now - q2Before >= 3) good.push({ key: 'review.good.q2', params: { before: q2Before, after: q2Now } });
        else if (rate.pct !== undefined && stats.previous.completionRate.pct !== undefined && rate.pct > stats.previous.completionRate.pct) {
          good.push({ key: 'review.good.rate', params: { pct: rate.pct, before: stats.previous.completionRate.pct } });
        }
      }
      if (good.length < 2 && stats.streak >= 3) good.push({ key: 'review.good.streak', params: { count: stats.streak } });
      if (good.length < 2 && stats.kpis.onTimeRate.pct !== undefined && stats.kpis.onTimeRate.pct >= 70) {
        good.push({ key: 'review.good.ontime', params: { pct: stats.kpis.onTimeRate.pct } });
      }
      const behind = (stats.planHealth ?? []).filter((health) => health.status === 'behind');
      if (behind.length > 0) {
        note.push({ key: 'review.note.behind', params: { count: behind.length, titles: behind.map((health) => '「' + health.title + '」').join('、') } });
      } else if (stats.kpis.completed >= 5 && stats.kpis.lateCompleted / stats.kpis.completed >= 0.3) {
        note.push({ key: 'review.note.late', params: { late: stats.kpis.lateCompleted, carried: stats.kpis.carriedOver } });
      } else {
        note.push({ key: 'review.note.none', params: {} });
      }
      if (stats.carryOver.open > 0) next.push({ key: 'review.next.carry', params: { count: stats.carryOver.open } });
      else next.push({ key: 'review.next.none', params: {} });
      return { good: good.slice(0, 2), note: note.slice(0, 1), next };
    }

    /** Local midnight helper reused by weekStats. */
    function startOfDayLocal(ms) {
      const date = new Date(ms);
      return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    }

    /**
     * Parse pasted import text: a JSON backup ({version, plans, todos})
     * merges as-is; markdown builds plans from heading lines and todos from
     * list lines, each line re-running the smart parser so dates, repeats,
     * priorities, and #tags all land. Pure and offline.
     * @returns { kind: 'json', plans, todos } or
     *   { kind: 'md', plans: [{title, deadline?}], items: [{text, due?, start?, planIndex, priority?, tags?, repeat?, done}] }.
     */
    function parseImportText(raw, plans, todayStart) {
      const text = typeof raw === 'string' ? raw.trim() : '';
      if (text === '') return { kind: 'md', plans: [], items: [] };
      if (text.startsWith('{')) {
        try {
          const parsed = JSON.parse(text);
          if (parsed !== null && typeof parsed === 'object' && Array.isArray(parsed.todos)) {
            return {
              kind: 'json',
              plans: Array.isArray(parsed.plans) ? parsed.plans : [],
              todos: parsed.todos,
            };
          }
        } catch (_error) {
          // Not a JSON backup — fall through and read it as markdown.
        }
      }
      const outPlans = [];
      const items = [];
      const lines = text.split(/\r?\n/);
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (line === '') continue;
        const heading = line.match(/^#{1,6}\s+(.*)$/);
        if (heading !== null) {
          const planLine = parseSmartPlanInput(heading[1], todayStart);
          if (planLine.title !== '') {
            outPlans.push({
              title: planLine.title,
              ...(planLine.deadline !== null
                ? { deadline: new Date(planLine.deadline + 'T23:59:59.999').getTime() }
                : {}),
            });
          }
          continue;
        }
        const item = line.match(/^(?:[-*+]|\d+[.、)])\s+(?:\[([ xX])\]\s*)?(.*)$/);
        if (item === null) continue;
        const done = item[1] !== undefined && item[1].toLowerCase() === 'x';
        const parsed = parseSmartInput(item[2], plans, todayStart);
        if (parsed.text === '') continue;
        items.push({
          text: parsed.text,
          done,
          planIndex: outPlans.length > 0 ? outPlans.length - 1 : undefined,
          ...(parsed.date !== null ? { date: parsed.date } : {}),
          ...(parsed.start !== null ? { start: parsed.start } : {}),
          ...(parsed.end !== null ? { end: parsed.end } : {}),
          ...(parsed.repeat !== null ? { repeat: parsed.repeat } : {}),
          ...(parsed.until !== null ? { until: parsed.until } : {}),
          ...(parsed.priority !== null ? { priority: parsed.priority } : {}),
          ...(parsed.tags !== null ? { tags: parsed.tags } : {}),
          ...(parsed.notes !== null ? { notes: parsed.notes } : {}),
        });
      }
      return { kind: 'md', plans: outPlans, items };
    }

    /**
     * The calendar's 6×7 day-start matrix (Monday first) covering the given
     * month; leading/trailing cells belong to the adjacent months.
     */
    function monthMatrixOf(year, monthIndex) {
      const first = new Date(year, monthIndex, 1);
      const start = new Date(year, monthIndex, 1 - (first.getDay() + 6) % 7);
      const days = [];
      for (let i = 0; i < 42; i++) {
        const day = new Date(start);
        day.setDate(day.getDate() + i);
        days.push(day.getTime());
      }
      return days;
    }

    function PlanPanelIcon({ size }) {
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size,
        'aria-hidden': true, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.7,
        strokeLinecap: 'round', strokeLinejoin: 'round',
      },
        h('rect', { x: 7.5, y: 2.5, width: 3, height: 4.2, rx: 1.2 }),
        h('rect', { x: 13.5, y: 2.5, width: 3, height: 4.2, rx: 1.2 }),
        h('rect', { x: 2.4, y: 6.2, width: 19.2, height: 15.2, rx: 2.1 }),
        h('path', { d: 'M2.4 10.4h19.2' }),
        h('path', { d: 'm8.4 15.6 2.3 2.3 4.5-4.9' }),
      );
    }

    /** Small × glyph for the per-row delete control. */
    function RemoveGlyph() {
      return h('svg', {
        viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': true,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round',
      },
        h('path', { d: 'm4.5 4.5 7 7m7-7-7 7' }),
      );
    }

    /** Small clock glyph for the per-row add-time control. */
    function ClockGlyph() {
      return h('svg', {
        viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': true,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round',
      },
        h('circle', { cx: 8, cy: 8, r: 6 }),
        h('path', { d: 'M8 4.8V8l2.2 2.2' }),
      );
    }

    /** Small → glyph for the per-row postpone-to-tomorrow control. */
    function PostponeGlyph() {
      return h('svg', {
        viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': true,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.6,
        strokeLinecap: 'round', strokeLinejoin: 'round',
      },
        h('path', { d: 'M2.5 8h11' }),
        h('path', { d: 'm10 4.5 3.5 3.5-3.5 3.5' }),
      );
    }

    /** Small » glyph for the per-row skip-this-round control. */
    function SkipGlyph() {
      return h('svg', {
        viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': true,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.6,
        strokeLinecap: 'round', strokeLinejoin: 'round',
      },
        h('path', { d: 'm3 4 4 4-4 4' }),
        h('path', { d: 'm8.5 4 4 4-4 4' }),
      );
    }

    /** Bell glyph for the per-row reminder badge and the heading's reminder button. */
    function BellGlyph() {
      return h('svg', {
        viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': true,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.5,
        strokeLinecap: 'round', strokeLinejoin: 'round',
      },
        h('path', { d: 'M8 2.2a4.2 4.2 0 0 0-4.2 4.2c0 3-1.1 4.2-1.6 4.8-.2.2-.1.6.2.6h11.2c.3 0 .4-.4.2-.6-.5-.6-1.6-1.8-1.6-4.8A4.2 4.2 0 0 0 8 2.2Z' }),
        h('path', { d: 'M6.6 13.2a1.5 1.5 0 0 0 2.8 0' }),
      );
    }

    /** Small pencil glyph for the inline edit controls. */
    function PencilGlyph() {
      return h('svg', {
        viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': true,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.6,
        strokeLinecap: 'round', strokeLinejoin: 'round',
      },
        h('path', { d: 'M11.3 2.7a1.9 1.9 0 0 1 2.7 2.7L5.6 13.8l-3.4.7.7-3.4z' }),
      );
    }

    /** Small chevron for the done-items fold on the Today timeline. */
    function ChevronGlyph() {
      return h('svg', {
        viewBox: '0 0 16 16', width: 12, height: 12, 'aria-hidden': true,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.8,
        strokeLinecap: 'round', strokeLinejoin: 'round',
      },
        h('path', { d: 'm6 4 4 4-4 4' }),
      );
    }

    /**
     * The 2×2 Eisenhower-matrix glyph: four small squares with the active
     * quadrant filled (top-left q1, top-right q2, bottom-left q3,
     * bottom-right q4), the rest outlined.
     */
    function QuadrantGlyph(props) {
      const active = props !== null && typeof props === 'object' ? props.active : undefined;
      const cell = (id) => (active === id
        ? { fill: 'currentColor', stroke: 'none' }
        : { fill: 'none', stroke: 'currentColor' });
      return h('svg', {
        viewBox: '0 0 16 16', width: 13, height: 13, 'aria-hidden': true,
        strokeWidth: 1.4, strokeLinejoin: 'round',
      },
        h('rect', { x: 2, y: 2, width: 5, height: 5, rx: 1.2, ...cell('q1') }),
        h('rect', { x: 9, y: 2, width: 5, height: 5, rx: 1.2, ...cell('q2') }),
        h('rect', { x: 2, y: 9, width: 5, height: 5, rx: 1.2, ...cell('q3') }),
        h('rect', { x: 9, y: 9, width: 5, height: 5, rx: 1.2, ...cell('q4') }),
      );
    }

    /** Small keyboard glyph for the shortcuts-help affordance. */
    function KeyboardGlyph() {
      return h('svg', {
        viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': true,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.4,
        strokeLinecap: 'round', strokeLinejoin: 'round',
      },
        h('rect', { x: 1.5, y: 4, width: 13, height: 8, rx: 1.6 }),
        h('path', { d: 'M4 6.5h.01M6.5 6.5h.01M9 6.5h.01M11.5 6.5h.01M5 9.5h6' }),
      );
    }

    /** Small pin glyph for the per-row pin toggle and pinned markers. */
    function PinGlyph() {
      return h('svg', {
        viewBox: '0 0 16 16', width: 13, height: 13, 'aria-hidden': true,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.5,
        strokeLinecap: 'round', strokeLinejoin: 'round',
      },
        h('path', { d: 'M9.5 2.5 13.5 6.5 10 8l-2.5 4.5-1-1L5 8.5l-2.5-1L7 5z' }),
        h('path', { d: 'm5 11-2.5 2.5' }),
      );
    }

    /** Small timeline glyph for the Today layout toggle. */
    function TimelineGlyph() {
      return h('svg', {
        viewBox: '0 0 16 16', width: 13, height: 13, 'aria-hidden': true,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.5,
        strokeLinecap: 'round',
      },
        h('path', { d: 'M8 2v12' }),
        h('circle', { cx: 8, cy: 5.5, r: 2 }),
        h('circle', { cx: 8, cy: 11, r: 2 }),
      );
    }

    /** Save one generated text file through a temporary object URL. */
    function downloadText(filename, text, type) {
      const blob = new Blob([text], { type });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => { URL.revokeObjectURL(url); }, 1000);
    }

    /** Escape one ICS text value per RFC 5545. */
    function icsEscape(text) {
      return String(text)
        .replace(/\\/g, '\\\\')
        .replace(/;/g, '\\;')
        .replace(/,/g, '\\,')
        .replace(/\r?\n/g, '\\n');
    }

    /** Fold one long ICS content line at 74 octets with continuation spaces. */
    function icsFold(line) {
      if (line.length <= 74) return line;
      const parts = [line.slice(0, 74)];
      let rest = line.slice(74);
      while (rest.length > 73) {
        parts.push(' ' + rest.slice(0, 73));
        rest = rest.slice(73);
      }
      if (rest !== '') parts.push(' ' + rest);
      return parts.join('\r\n');
    }

    /** One epoch as an ICS UTC date-time: YYYYMMDDTHHMMSSZ. */
    function icsDate(ms) {
      return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    }

    /**
     * Build an ICS calendar from the current todos: a time-blocked todo
     * (start + due) exports as that exact event; a point todo exports as a
     * 30-minute event at its time. Undated todos stay out of the calendar.
     */
    function buildIcs(todos, planById) {
      const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//plan-assistant//EN', 'CALSCALE:GREGORIAN'];
      for (const todo of todos) {
        if (todo.due === undefined && todo.start === undefined) continue;
        const begin = todo.start !== undefined ? todo.start : todo.due;
        // A full block exports as its exact span; a point todo (only a due,
        // or only a start) exports as a 30-minute event at its time — a
        // zero-length VEVENT is dropped by most calendars.
        const end = todo.start !== undefined && todo.due !== undefined
          ? todo.due
          : begin + 30 * 60000;
        const plan = todo.planId !== undefined ? planById.get(todo.planId) : undefined;
        lines.push(
          'BEGIN:VEVENT',
          'UID:' + todo.id + '@plan-assistant',
          'DTSTAMP:' + icsDate(Date.now()),
          'DTSTART:' + icsDate(begin),
          'DTEND:' + icsDate(end),
          'SUMMARY:' + icsEscape(todo.text + (plan !== undefined ? ' #' + plan.title : '')),
        );
        if (todo.notes !== undefined) lines.push('DESCRIPTION:' + icsEscape(todo.notes));
        lines.push('END:VEVENT');
      }
      lines.push('END:VCALENDAR');
      return lines.map(icsFold).join('\r\n') + '\r\n';
    }

    /** One epoch as a datetime-local input value in the browser's timezone. */
    function toDueInputValue(ms) {
      const date = new Date(ms);
      return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate())
        + 'T' + pad2(date.getHours()) + ':' + pad2(date.getMinutes());
    }

    /** One day-start as a human label: 今天/明天/昨天 or a short locale date. */
    function dayLabelOf(dayStart, todayStart, t) {
      const days = Math.round((dayStart - todayStart) / 86400000);
      if (days === 0) return t('tab.today');
      if (days === 1) return t('day.tomorrow');
      if (days === -1) return t('day.yesterday');
      return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', weekday: 'short' })
        .format(new Date(dayStart));
    }

    /** One day-start as a compact numeric date (12/14) in the browser locale. */
    function shortDateOf(dayStart) {
      return new Intl.DateTimeFormat(undefined, { month: 'numeric', day: 'numeric' }).format(new Date(dayStart));
    }

    /**
     * The parsed-field chips both composers show under their smart line:
     * the date (今天/明天 prefixed when near), the time block, the repeat
     * rule, the priority quadrant, and #tags — only the fields that are
     * set, each as { key, label, value } where label is the muted field
     * name or null. Pure.
     */
    function fieldChipsOf(fields, todayStart, t) {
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

    /** Shift one time by whole local days, keeping its clock time. */
    function shiftDayBy(ms, days) {
      const date = new Date(ms);
      date.setDate(date.getDate() + days);
      return date.getTime();
    }

    /**
     * The repeat picker: one select plus conditional sub-controls (weekday
     * chips, the N stepper, the day-of-month input) and the optional until
     * date. Presentational — the parent owns the fields.
     */
    function RepeatControls(props) {
      const { t, freq, weekdays, every, monthDay, until, onFreq, onWeekdays, onEvery, onMonthDay, onUntil } = props;
      const names = t('repeat.weekdays').split(',');
      return h('div', { className: 'dsh-plan-repeat-controls' },
        h('label', { className: 'dsh-plan-time-field' },
          h('span', { className: 'dsh-plan-time-field-label' }, t('repeat.select')),
          h('select', {
            className: 'dsh-plan-select',
            value: freq,
            'aria-label': t('repeat.select'),
            onChange: (event) => { onFreq(event.target.value); },
          },
            h('option', { value: 'none' }, t('repeat.none')),
            h('option', { value: 'daily' }, t('repeat.daily')),
            h('option', { value: 'weekly' }, t('repeat.weekly.pick')),
            h('option', { value: 'interval' }, t('repeat.interval.pick')),
            h('option', { value: 'monthly' }, t('repeat.monthly.pick')),
          ),
        ),
        freq === 'weekly' ? h('div', { className: 'dsh-plan-weekdays', role: 'group', 'aria-label': t('repeat.weekly.pick') },
          [1, 2, 3, 4, 5, 6, 7].map((day) => {
            const on = weekdays.includes(day);
            return h('button', {
              key: day,
              type: 'button',
              className: on ? 'dsh-plan-weekday dsh-plan-weekday-on' : 'dsh-plan-weekday',
              'aria-pressed': on,
              onClick: () => {
                onWeekdays(on ? weekdays.filter((value) => value !== day) : [...weekdays, day].sort((left, right) => left - right));
              },
            }, names[day - 1]);
          }),
        ) : null,
        freq === 'interval' ? h('label', { className: 'dsh-plan-time-field' },
          h('span', { className: 'dsh-plan-time-field-label' }, t('repeat.interval.pick')),
          h('input', {
            className: 'dsh-plan-time', type: 'number', min: 1, max: 365, value: every,
            'aria-label': t('repeat.interval.pick'),
            onChange: (event) => { onEvery(event.target.value); },
          }),
        ) : null,
        freq === 'monthly' ? h('label', { className: 'dsh-plan-time-field' },
          h('span', { className: 'dsh-plan-time-field-label' }, t('repeat.monthly.pick')),
          h('input', {
            className: 'dsh-plan-time', type: 'number', min: 1, max: 31, value: monthDay,
            'aria-label': t('repeat.monthly.pick'),
            onChange: (event) => { onMonthDay(event.target.value); },
          }),
        ) : null,
        freq !== 'none' ? h('label', { className: 'dsh-plan-time-field' },
          h('span', { className: 'dsh-plan-time-field-label' }, t('repeat.until.label')),
          h('input', {
            className: 'dsh-plan-time', type: 'date', value: until,
            'aria-label': t('repeat.until.label'),
            onChange: (event) => { onUntil(event.target.value); },
          }),
        ) : null,
      );
    }

    /**
     * The shared creation form: one smart text line plus date / start / end /
     * repeat / plan controls. Typing live-parses the line and fills the
     * fields it recognizes — unrecognized fields keep their values, so
     * manual tweaks survive further typing. Submit reports the first missing
     * piece inline (the form's way of asking for it). `advanced` false (the
     * local fallback) hides the host-only repeat and plan controls.
     * `compact` true (the new-todo dialog) keeps the line and title only,
     * shows the parsed fields as chips, and folds the rest behind a
     * "details" toggle so the dialog opens light.
     */
    function SmartTodoForm(props) {
      const {
        t, plans, todayStart, defaultDate, fixedPlanId, advanced, compact,
        submitLabel, placeholderKey, onEscape, onSubmit,
      } = props;
      const plansList = Array.isArray(plans) ? plans : [];
      const [smart, setSmart] = React.useState('');
      const [title, setTitle] = React.useState('');
      const [date, setDate] = React.useState(typeof defaultDate === 'string' ? defaultDate : '');
      const [start, setStart] = React.useState('');
      const [end, setEnd] = React.useState('');
      const [freq, setFreq] = React.useState('none');
      const [weekdays, setWeekdays] = React.useState([]);
      const [every, setEvery] = React.useState('2');
      const [monthDay, setMonthDay] = React.useState('1');
      const [until, setUntil] = React.useState('');
      const [planId, setPlanId] = React.useState(typeof fixedPlanId === 'string' ? fixedPlanId : '');
      const [priority, setPriority] = React.useState('');
      const [tags, setTags] = React.useState('');
      const [notes, setNotes] = React.useState('');
      const [moreOpen, setMoreOpen] = React.useState(false);
      const [error, setError] = React.useState(null);
      // A hand-corrected title or notes is never overwritten by the smart
      // line again — until it is emptied or the smart line is cleared.
      const titleTouched = React.useRef(false);
      const notesTouched = React.useRef(false);
      const endRef = React.useRef(null);

      const onSmartChange = (value) => {
        setSmart(value);
        setError(null);
        if (value.trim() === '') {
          titleTouched.current = false;
          notesTouched.current = false;
          return;
        }
        const next = parseSmartInput(value, plansList, todayStart);
        // A long parsed line splits: the first MAX_TITLE characters become
        // the title, the overflow prepends to the content field.
        const titleOver = next.text.length > MAX_TITLE ? next.text.slice(MAX_TITLE).trim() : null;
        if (!titleTouched.current || title.trim() === '') {
          setTitle(titleOver !== null ? next.text.slice(0, MAX_TITLE) : next.text);
        }
        if (!notesTouched.current || notes.trim() === '') {
          const parts = [];
          if (titleOver !== null) parts.push(titleOver);
          if (next.notes !== null) parts.push(next.notes);
          if (parts.length > 0) setNotes(parts.join('\n'));
        }
        if (next.date !== null) setDate(next.date);
        if (next.start !== null) setStart(next.start);
        if (next.end !== null) setEnd(next.end);
        if (next.repeat !== null) {
          setFreq(next.repeat.freq);
          if (next.repeat.freq === 'weekly') setWeekdays(next.repeat.weekdays);
          if (next.repeat.freq === 'interval') setEvery(String(next.repeat.days));
          if (next.repeat.freq === 'monthly') setMonthDay(String(next.repeat.day));
        }
        if (next.until !== null) setUntil(next.until);
        if (next.priority !== null) setPriority(next.priority);
        if (next.tags !== null) setTags(tagsInputOf(next.tags));
        if (next.planId !== null && fixedPlanId === undefined) setPlanId(next.planId);
      };

      const reset = () => {
        setSmart('');
        setTitle('');
        setStart('');
        setEnd('');
        setFreq('none');
        setWeekdays([]);
        setUntil('');
        setNotes('');
        setPriority('');
        setTags('');
        setDate(typeof defaultDate === 'string' ? defaultDate : '');
        setPlanId(typeof fixedPlanId === 'string' ? fixedPlanId : '');
        setError(null);
        titleTouched.current = false;
        notesTouched.current = false;
      };

      const submit = (event) => {
        event.preventDefault();
        const cleanTitle = title.trim();
        if (cleanTitle === '') { setError(t('add.error.text')); return; }
        const repeat = buildRepeatOf(freq, weekdays, every, monthDay, until);
        if (freq !== 'none' && repeat === null) { setError(t('add.error.weekdays')); return; }
        if (repeat !== null && end === '') { setError(t('add.error.repeat.end')); endRef.current?.focus(); return; }
        if (date === '' && (start !== '' || end !== '')) { setError(t('add.error.date')); return; }
        const times = resolveTimes(date, start, end);
        const due = times.due;
        const startMs = times.start;
        void (async () => {
          if (await onSubmit({
            text: cleanTitle,
            ...(startMs !== null ? { start: startMs } : {}),
            ...(due !== null ? { due } : {}),
            ...(repeat !== null ? { repeat } : {}),
            ...(planId !== '' ? { planId } : {}),
            ...(priority !== '' ? { priority } : {}),
            ...(parseTagsInput(tags).length > 0 ? { tags: parseTagsInput(tags) } : {}),
            ...(notes.trim() !== '' ? { notes: notes.trim() } : {}),
          })) reset();
        })();
      };

      const chips = fieldChipsOf({
        date, start, end,
        repeat: buildRepeatOf(freq, weekdays, every, monthDay, until),
        priority, tags: parseTagsInput(tags),
      }, todayStart, t);
      return h('form', { className: 'dsh-plan-smart-form', onSubmit: submit },
        h('label', { className: 'dsh-plan-field' },
          h('span', { className: 'dsh-plan-time-field-label' }, t('smart.label')),
          h('input', {
            className: 'dsh-plan-input',
            type: 'text',
            value: smart,
            maxLength: MAX_TEXT,
            placeholder: t(placeholderKey !== undefined ? placeholderKey : 'smart.placeholder'),
            'aria-label': t('smart.label'),
            autoFocus: true,
            'data-testid': 'plan-smart-input',
            onChange: (event) => { onSmartChange(event.target.value); },
            onKeyDown: (event) => {
              if (event.key === 'Escape' && onEscape !== undefined) {
                event.preventDefault();
                event.stopPropagation();
                onEscape();
              }
            },
          }),
        ),
        h('label', { className: 'dsh-plan-field' },
          h('span', { className: 'dsh-plan-time-field-label' }, t('edit.text.label')),
          h('input', {
            className: 'dsh-plan-input',
            type: 'text',
            value: title,
            maxLength: MAX_TITLE,
            placeholder: t('add.label'),
            'aria-label': t('edit.text.label'),
            'data-testid': 'plan-title-input',
            onChange: (event) => { titleTouched.current = true; setTitle(event.target.value); },
          }),
        ),
        compact === true ? h('div', { className: 'dsh-plan-chips', 'aria-live': 'polite' },
          chips.map((chip) => h(ParsedChip, { key: chip.key, name: chip.label, value: chip.value })),
        ) : null,
        // Compact: the heavy fields wait behind a details toggle; the chips
        // above already show what the line parsed.
        compact === true ? h('button', {
          type: 'button',
          className: 'dsh-plan-more',
          'aria-expanded': moreOpen,
          'aria-controls': 'plan-todo-more',
          onClick: () => { setMoreOpen(!moreOpen); },
        }, h(ChevronGlyph), t('more.options'),
          moreOpen ? null : h('span', { className: 'dsh-plan-more-summary' }, t('more.summary'))) : null,
        compact === true && !moreOpen ? null : h('div', { className: 'dsh-plan-smart-fields', id: 'plan-todo-more' },
          h('label', { className: 'dsh-plan-time-field' },
            h('span', { className: 'dsh-plan-time-field-label' }, t('field.date')),
            h('input', {
              className: 'dsh-plan-time', type: 'date', value: date,
              'aria-label': t('field.date'),
              onChange: (event) => { setDate(event.target.value); },
            }),
          ),
          h('label', { className: 'dsh-plan-time-field' },
            h('span', { className: 'dsh-plan-time-field-label' }, t('start.short')),
            h('input', {
              className: 'dsh-plan-time', type: 'time', value: start,
              'aria-label': t('start.label'),
              onChange: (event) => { setStart(event.target.value); },
            }),
          ),
          h('label', { className: 'dsh-plan-time-field' },
            h('span', { className: 'dsh-plan-time-field-label' }, t('end.short')),
            h('input', {
              ref: endRef,
              className: 'dsh-plan-time', type: 'time', value: end,
              'aria-label': t('add.time'),
              onChange: (event) => { setEnd(event.target.value); },
            }),
          ),
          h('label', { className: 'dsh-plan-time-field' },
            h('span', { className: 'dsh-plan-time-field-label' }, t('priority.label')),
            h('select', {
              className: 'dsh-plan-select',
              value: priority,
              'aria-label': t('priority.label'),
              onChange: (event) => { setPriority(event.target.value); },
            },
              h('option', { value: '' }, t('priority.none')),
              h('option', { value: 'q1' }, t('priority.q1')),
              h('option', { value: 'q2' }, t('priority.q2')),
              h('option', { value: 'q3' }, t('priority.q3')),
              h('option', { value: 'q4' }, t('priority.q4')),
            ),
          ),
          h('label', { className: 'dsh-plan-time-field' },
            h('span', { className: 'dsh-plan-time-field-label' }, t('tags.label')),
            h('input', {
              className: 'dsh-plan-time',
              type: 'text',
              value: tags,
              maxLength: 200,
              placeholder: t('tags.placeholder'),
              'aria-label': t('tags.label'),
              onChange: (event) => { setTags(event.target.value); },
            }),
          ),
        ),
        advanced === true && (compact !== true || moreOpen) ? h(RepeatControls, {
          t, freq, weekdays, every, monthDay, until,
          onFreq: (value) => { setFreq(value); setError(null); },
          onWeekdays: setWeekdays,
          onEvery: setEvery,
          onMonthDay: setMonthDay,
          onUntil: setUntil,
        }) : null,
        advanced === true && fixedPlanId === undefined && plansList.length > 0 && (compact !== true || moreOpen) ? h('div', { className: 'dsh-plan-repeat-controls' },
          h('label', { className: 'dsh-plan-time-field' },
            h('span', { className: 'dsh-plan-time-field-label' }, t('plan.pick')),
            h('select', {
              className: 'dsh-plan-select',
              value: planId,
              'aria-label': t('plan.pick'),
              onChange: (event) => { setPlanId(event.target.value); },
            },
              h('option', { value: '' }, t('plan.pick.none')),
              plansList.slice().sort((left, right) => (left.done === right.done ? 0 : left.done ? 1 : -1))
                .map((plan) => h('option', { key: plan.id, value: plan.id }, plan.title)),
            ),
          ),
        ) : null,
        compact === true && !moreOpen ? null : h('label', { className: 'dsh-plan-field' },
          h('span', { className: 'dsh-plan-time-field-label' }, t('edit.notes.label')),
          h('textarea', {
            className: 'dsh-plan-notes-create',
            value: notes,
            maxLength: MAX_NOTES,
            placeholder: t('edit.notes.placeholder'),
            'aria-label': t('edit.notes.label'),
            'data-testid': 'plan-smart-notes',
            onChange: (event) => { notesTouched.current = true; setNotes(event.target.value); },
          }),
        ),
        error !== null ? h('p', { className: 'dsh-plan-hint', role: 'alert' }, error) : null,
        h('div', { className: 'dsh-plan-smart-actions' },
          h('button', { className: 'dsh-plan-add', type: 'submit', disabled: title.trim() === '' }, submitLabel),
        ),
      );
    }

    /**
     * The plan-creation form: an optional smart line that fills the title
     * and deadline, an editable title field, the deadline date, and the
     * optional first-steps textarea — one step per line, added with the
     * plan in one flow. A hand-corrected title is never overwritten by the
     * smart line again, until it is emptied or the line is cleared.
     */
    function SmartPlanForm(props) {
      const { t, todayStart, submitLabel, onEscape, onSubmit } = props;
      const [smart, setSmart] = React.useState('');
      const [title, setTitle] = React.useState('');
      const [deadline, setDeadline] = React.useState('');
      const [steps, setSteps] = React.useState('');
      const [error, setError] = React.useState(null);
      const titleTouched = React.useRef(false);
      const onSmartChange = (value) => {
        setSmart(value);
        setError(null);
        if (value.trim() === '') {
          titleTouched.current = false;
          return;
        }
        const next = parseSmartPlanInput(value, todayStart);
        if (!titleTouched.current || title.trim() === '') setTitle(next.title);
        if (next.deadline !== null) setDeadline(next.deadline);
      };
      const submit = (event) => {
        event.preventDefault();
        const cleanTitle = title.trim();
        if (cleanTitle === '') { setError(t('plan.error.title')); return; }
        const deadlineMs = deadline !== '' ? new Date(deadline + 'T23:59:59.999').getTime() : undefined;
        const stepLines = steps.split('\n').map((line) => line.trim()).filter((line) => line !== '');
        void (async () => {
          if (await onSubmit({
            title: cleanTitle,
            ...(deadlineMs !== undefined && Number.isFinite(deadlineMs) ? { deadline: deadlineMs } : {}),
            steps: stepLines,
          })) {
            setSmart('');
            setTitle('');
            setDeadline('');
            setSteps('');
            setError(null);
            titleTouched.current = false;
          }
        })();
      };
      return h('form', { className: 'dsh-plan-smart-form', onSubmit: submit },
        h('label', { className: 'dsh-plan-field' },
          h('span', { className: 'dsh-plan-time-field-label' }, t('smart.label')),
          h('input', {
            className: 'dsh-plan-input',
            type: 'text',
            value: smart,
            maxLength: MAX_TEXT,
            placeholder: t('smart.plan.placeholder'),
            'aria-label': t('smart.label'),
            autoFocus: true,
            'data-testid': 'plan-smart-input',
            onChange: (event) => { onSmartChange(event.target.value); },
            onKeyDown: (event) => {
              if (event.key === 'Escape' && onEscape !== undefined) {
                event.preventDefault();
                event.stopPropagation();
                onEscape();
              }
            },
          }),
        ),
        h('label', { className: 'dsh-plan-field' },
          h('span', { className: 'dsh-plan-time-field-label' }, t('plan.title.label')),
          h('input', {
            className: 'dsh-plan-input',
            type: 'text',
            value: title,
            maxLength: MAX_TEXT,
            placeholder: t('plan.new.placeholder'),
            'aria-label': t('plan.title.label'),
            'data-testid': 'plan-title-input',
            onChange: (event) => { titleTouched.current = true; setTitle(event.target.value); },
          }),
        ),
        h('div', { className: 'dsh-plan-smart-fields' },
          h('label', { className: 'dsh-plan-time-field' },
            h('span', { className: 'dsh-plan-time-field-label' }, t('deadline.date.label')),
            h('input', {
              className: 'dsh-plan-time', type: 'date', value: deadline,
              'aria-label': t('deadline.date.label'),
              onChange: (event) => { setDeadline(event.target.value); },
            }),
          ),
        ),
        h('label', { className: 'dsh-plan-field' },
          h('span', { className: 'dsh-plan-time-field-label' }, t('plan.first.steps')),
          h('textarea', {
            className: 'dsh-plan-first-steps',
            value: steps,
            'aria-label': t('plan.first.steps'),
            onChange: (event) => { setSteps(event.target.value); },
          }),
        ),
        error !== null ? h('p', { className: 'dsh-plan-hint', role: 'alert' }, error) : null,
        h('div', { className: 'dsh-plan-smart-actions' },
          h('button', { className: 'dsh-plan-add', type: 'submit', disabled: title.trim() === '' }, submitLabel),
        ),
      );
    }

    /**
     * The shared inline date-time editor: one or two datetime-local inputs
     * (the optional start field appears only for todo editing) plus save,
     * clear, and cancel — and, for todo editing, the repeat picker so a
     * rule can be changed or cleared in place. `dateOnly` mode (plan
     * deadlines) edits a plain date the caller saves as that day's end.
     */
    /** One parsed-field chip: the muted field name (when it has one) and its value. */
    function ParsedChip({ name, value }) {
      return h('span', { className: 'dsh-plan-kv' }, name !== null ? h('i', null, name) : null, value);
    }

    /**
     * The inline step composer under an expanded plan: one smart line (the
     * plan is fixed) whose parsed date, time, repeat, priority, and tags
     * show as chips, an optional details row to correct them by hand, and
     * Enter adding the step while the line stays open for the next one.
     * Escape folds back to the ghost row. It mounts only after an explicit
     * click on that row, so its focus never steals a scroll from a card
     * that merely expanded to be read.
     */
    function QuickStepForm(props) {
      const { t, plans, todayStart, submitLabel, placeholderKey, onEscape, onSubmit } = props;
      const plansList = Array.isArray(plans) ? plans : [];
      const [smart, setSmart] = React.useState('');
      const [title, setTitle] = React.useState('');
      const [date, setDate] = React.useState('');
      const [start, setStart] = React.useState('');
      const [end, setEnd] = React.useState('');
      const [freq, setFreq] = React.useState('none');
      const [weekdays, setWeekdays] = React.useState([]);
      const [every, setEvery] = React.useState('2');
      const [monthDay, setMonthDay] = React.useState('1');
      const [until, setUntil] = React.useState('');
      const [priority, setPriority] = React.useState('');
      const [tags, setTags] = React.useState('');
      const [more, setMore] = React.useState(false);
      const [error, setError] = React.useState(null);

      const clearFields = () => {
        setTitle('');
        setDate('');
        setStart('');
        setEnd('');
        setFreq('none');
        setWeekdays([]);
        setUntil('');
        setPriority('');
        setTags('');
      };

      const onSmartChange = (value) => {
        setSmart(value);
        setError(null);
        // An emptied line drops every parsed field with it, so the next
        // sentence never inherits the previous one's date or priority.
        if (value.trim() === '') { clearFields(); return; }
        const next = parseSmartInput(value, plansList, todayStart);
        setTitle(next.text);
        if (next.date !== null) setDate(next.date);
        if (next.start !== null) setStart(next.start);
        if (next.end !== null) setEnd(next.end);
        if (next.repeat !== null) {
          setFreq(next.repeat.freq);
          if (next.repeat.freq === 'weekly') setWeekdays(next.repeat.weekdays);
          if (next.repeat.freq === 'interval') setEvery(String(next.repeat.days));
          if (next.repeat.freq === 'monthly') setMonthDay(String(next.repeat.day));
        }
        if (next.until !== null) setUntil(next.until);
        if (next.priority !== null) setPriority(next.priority);
        if (next.tags !== null) setTags(tagsInputOf(next.tags));
      };

      const submit = (event) => {
        event.preventDefault();
        const cleanTitle = title.trim();
        if (cleanTitle === '') { setError(t('add.error.text')); return; }
        const repeat = buildRepeatOf(freq, weekdays, every, monthDay, until);
        if (date === '' && (start !== '' || end !== '')) { setError(t('add.error.date')); return; }
        const times = resolveTimes(date, start, end);
        const tagList = parseTagsInput(tags);
        void (async () => {
          if (await onSubmit({
            text: cleanTitle,
            ...(times.start !== null ? { start: times.start } : {}),
            ...(times.due !== null ? { due: times.due } : {}),
            ...(repeat !== null ? { repeat } : {}),
            ...(priority !== '' ? { priority } : {}),
            ...(tagList.length > 0 ? { tags: tagList } : {}),
          })) {
            setSmart('');
            clearFields();
            setError(null);
          }
        })();
      };

      const repeat = buildRepeatOf(freq, weekdays, every, monthDay, until);
      const chips = fieldChipsOf({ date, start, end, repeat, priority, tags: parseTagsInput(tags) }, todayStart, t);
      return h('form', { className: 'dsh-plan-quick', onSubmit: submit, 'data-testid': 'plan-step-quick' },
        h('div', { className: 'dsh-plan-quick-row' },
          h('span', { className: 'dsh-plan-ghost-plus', 'aria-hidden': true }),
          h('input', {
            className: 'dsh-plan-quick-input',
            type: 'text',
            value: smart,
            maxLength: MAX_TEXT,
            placeholder: t(placeholderKey !== undefined ? placeholderKey : 'plan.step.placeholder'),
            'aria-label': t('plan.step.open'),
            // Explicitly opened by the ghost-row click: focusing is the point.
            autoFocus: true,
            'data-testid': 'plan-step-quick-input',
            onChange: (event) => { onSmartChange(event.target.value); },
            onKeyDown: (event) => {
              if (event.key === 'Escape' && onEscape !== undefined) {
                event.preventDefault();
                event.stopPropagation();
                onEscape();
              }
            },
          }),
          h('div', { className: 'dsh-plan-quick-side' },
            h('button', {
              type: 'button',
              className: 'dsh-plan-more',
              'aria-expanded': more,
              'aria-controls': 'plan-step-quick-more',
              onClick: () => { setMore(!more); },
            }, h(ChevronGlyph), t('more.options')),
            h('button', { className: 'dsh-plan-add dsh-plan-add-sm', type: 'submit', disabled: title.trim() === '' }, submitLabel),
          ),
        ),
        h('div', { className: 'dsh-plan-quick-foot' },
          chips.map((chip) => h(ParsedChip, { key: chip.key, name: chip.label, value: chip.value })),
          smart.trim() === ''
            ? h('span', { className: 'dsh-plan-quick-hint' }, t('plan.step.quick.hint'))
            : (chips.length === 0 ? h('span', { className: 'dsh-plan-quick-hint' }, t('plan.step.quick.plain')) : null),
        ),
        more ? h('div', { className: 'dsh-plan-smart-fields dsh-plan-quick-more', id: 'plan-step-quick-more' },
          h('label', { className: 'dsh-plan-time-field' },
            h('span', { className: 'dsh-plan-time-field-label' }, t('field.date')),
            h('input', {
              className: 'dsh-plan-time', type: 'date', value: date,
              'aria-label': t('field.date'),
              onChange: (event) => { setDate(event.target.value); },
            }),
          ),
          h('label', { className: 'dsh-plan-time-field' },
            h('span', { className: 'dsh-plan-time-field-label' }, t('start.short')),
            h('input', {
              className: 'dsh-plan-time', type: 'time', value: start,
              'aria-label': t('start.label'),
              onChange: (event) => { setStart(event.target.value); },
            }),
          ),
          h('label', { className: 'dsh-plan-time-field' },
            h('span', { className: 'dsh-plan-time-field-label' }, t('end.short')),
            h('input', {
              className: 'dsh-plan-time', type: 'time', value: end,
              'aria-label': t('add.time'),
              onChange: (event) => { setEnd(event.target.value); },
            }),
          ),
          h('label', { className: 'dsh-plan-time-field' },
            h('span', { className: 'dsh-plan-time-field-label' }, t('priority.label')),
            h('select', {
              className: 'dsh-plan-select',
              value: priority,
              'aria-label': t('priority.label'),
              onChange: (event) => { setPriority(event.target.value); },
            },
              h('option', { value: '' }, t('priority.none')),
              h('option', { value: 'q1' }, t('priority.q1')),
              h('option', { value: 'q2' }, t('priority.q2')),
              h('option', { value: 'q3' }, t('priority.q3')),
              h('option', { value: 'q4' }, t('priority.q4')),
            ),
          ),
          h('label', { className: 'dsh-plan-time-field' },
            h('span', { className: 'dsh-plan-time-field-label' }, t('tags.label')),
            h('input', {
              className: 'dsh-plan-time',
              type: 'text',
              value: tags,
              maxLength: 200,
              placeholder: t('tags.placeholder'),
              'aria-label': t('tags.label'),
              onChange: (event) => { setTags(event.target.value); },
            }),
          ),
        ) : null,
        error !== null ? h('p', { className: 'dsh-plan-hint', role: 'alert' }, error) : null,
      );
    }

    /**
     * The paste-to-import form: markdown builds plans and todos (each line
     * re-running the smart parser), a JSON backup merges. The preview line
     * counts what will land before submit.
     */
    function ImportForm(props) {
      const { t, plans, todayStart, onSubmit, onEscape } = props;
      const [text, setText] = React.useState('');
      let parsed = { kind: 'md', plans: [], items: [] };
      try {
        parsed = parseImportText(text, plans, todayStart);
      } catch (_error) {
        // A broken paste keeps the empty preview; submit stays disabled.
      }
      const planCount = parsed.kind === 'json'
        ? (Array.isArray(parsed.plans) ? parsed.plans.length : 0)
        : parsed.plans.length;
      const todoCount = parsed.kind === 'json'
        ? (Array.isArray(parsed.todos) ? parsed.todos.length : 0)
        : parsed.items.length;
      const submit = (event) => {
        event.preventDefault();
        if (planCount === 0 && todoCount === 0) return;
        void (async () => {
          if (await onSubmit(parsed)) setText('');
        })();
      };
      return h('form', { className: 'dsh-plan-smart-form', onSubmit: submit },
        h('textarea', {
          className: 'dsh-plan-import-area',
          value: text,
          placeholder: t('import.placeholder'),
          'aria-label': t('import'),
          autoFocus: true,
          'data-testid': 'plan-import-area',
          onChange: (event) => { setText(event.target.value); },
          onKeyDown: (event) => {
            if (event.key === 'Escape' && onEscape !== undefined) {
              event.preventDefault();
              event.stopPropagation();
              onEscape();
            }
          },
        }),
        parsed.kind === 'json' ? h('p', { className: 'dsh-plan-import-hint' }, t('import.json.merge')) : null,
        planCount > 0 || todoCount > 0
          ? h('p', { className: 'dsh-plan-import-preview' }, t('import.preview', { plans: planCount, todos: todoCount }))
          : (text.trim() !== '' ? h('p', { className: 'dsh-plan-import-hint' }, t('import.empty')) : null),
        h('button', {
          type: 'submit',
          className: 'dsh-plan-add',
          disabled: planCount === 0 && todoCount === 0,
        }, t('import.submit')),
      );
    }

    /**
     * The reminder rows of the time editor: the offset segmented control
     * (`offset` in minutes or null for no reminder) and, when the todo has
     * both a start and a due time, the anchor control (`at`: start, due, or
     * both — a time block reminds when it starts by default).
     */
    function ReminderControls(props) {
      const { t, offset, onChange, at, hasBoth, onAtChange } = props;
      const options = [{ value: null, label: t('remind.none') }, ...REMIND_OFFSETS.map((minutes) => ({ value: minutes, label: remindOffsetLabel(minutes, t) }))];
      const segment = (selected, items, pick) => h('div', { className: 'dsh-plan-remind-seg' },
        items.map((option) => h('button', {
          key: option.value === null ? 'none' : String(option.value),
          type: 'button',
          className: 'dsh-plan-remind-segbtn' + (selected === option.value ? ' dsh-plan-remind-segon' : ''),
          'aria-pressed': selected === option.value,
          onClick: () => { pick(option.value); },
        }, option.label)),
      );
      return h('div', { className: 'dsh-plan-remind-row', role: 'group', 'aria-label': t('remind.label') },
        h('span', { className: 'dsh-plan-time-field-label' }, t('remind.label')),
        segment(offset, options, onChange),
        hasBoth === true ? h('div', { className: 'dsh-plan-remind-anchor' },
          h('span', { className: 'dsh-plan-remind-anchor-label' }, t('remind.anchor')),
          segment(at, [
            { value: 'start', label: t('remind.anchor.start') },
            { value: 'due', label: t('remind.anchor.due') },
            { value: 'both', label: t('remind.anchor.both') },
          ], onAtChange),
        ) : null,
      );
    }

    function DateEditor(props) {
      const {
        value, startValue, startLabel, fieldLabel, saveLabel, clearLabel, cancelLabel, canClear,
        onChange, onStartChange, onSave, onClear, onCancel, onKeyDown,
        repeat, remind, dateOnly,
      } = props;
      const hasStart = startValue !== undefined;
      const nothingToSave = value === '' && (!hasStart || startValue === '');
      const inputType = dateOnly === true ? 'date' : 'datetime-local';
      return h('div', { className: 'dsh-plan-due-edit', 'data-testid': 'plan-due-edit' },
        hasStart ? h('input', {
          className: 'dsh-plan-due-input',
          type: 'datetime-local',
          value: startValue,
          // Shifting a block's start is the common edit: focus lands there.
          autoFocus: true,
          'aria-label': startLabel,
          onChange: (event) => { onStartChange(event.target.value); },
          onKeyDown,
        }) : null,
        h('input', {
          className: 'dsh-plan-due-input',
          type: inputType,
          value,
          autoFocus: !hasStart,
          'aria-label': fieldLabel,
          onChange: (event) => { onChange(event.target.value); },
          onKeyDown,
        }),
        remind !== undefined ? h(ReminderControls, remind) : null,
        repeat !== undefined ? h(RepeatControls, repeat) : null,
        h('button', {
          type: 'button',
          className: 'dsh-plan-due-btn',
          disabled: nothingToSave,
          onClick: onSave,
        }, saveLabel),
        canClear ? h('button', {
          type: 'button',
          className: 'dsh-plan-due-btn',
          onClick: onClear,
        }, clearLabel) : null,
        h('button', {
          type: 'button',
          className: 'dsh-plan-due-btn',
          onClick: onCancel,
        }, cancelLabel),
      );
    }

    /** Panel styles, following the host pages' spacing and token usage. */
    const CSS = `
.dsh-plan-page {
  position: relative;
  display: flex;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  box-sizing: border-box;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
  font-size: 14px;
  line-height: 1.6;
  /* The Eisenhower quadrant palette — warmth encodes importance (red/yellow
     for the important row, blue/green below it); gray stays reserved for the
     unsorted inbox. light-dark() follows the host's color-scheme; the plain
     fallbacks keep older engines on the light values. */
  --plan-q1: #d5484f;
  --plan-q1: light-dark(#d5484f, #ff8585);
  --plan-q2: #9a6700;
  --plan-q2: light-dark(#9a6700, #e3b341);
  --plan-q3: #4176e6;
  --plan-q3: light-dark(#4176e6, #7aaaff);
  --plan-q4: #1a7f37;
  --plan-q4: light-dark(#1a7f37, #3fb950);
  /* The panel's own blue accent for progress, completion, and parsed-field
     chips: the host's brand-primary is near-black in DSH, which reads as a
     disabled state for these fills. */
  --plan-accent: #4176e6;
  --plan-accent: light-dark(#4176e6, #7aaaff);
}
.dsh-plan-page *, .dsh-plan-page *::before, .dsh-plan-page *::after { box-sizing: border-box; }
.dsh-plan-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
}
.dsh-plan-content {
  max-width: 960px;
  margin: 0 auto;
  padding: 0 clamp(24px, 4vw, 48px) 48px;
}
@media (max-width: 767px) {
  .dsh-plan-content { padding-inline: 20px; }
}
.dsh-plan-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 8px 16px;
  padding-top: 26px;
  margin-bottom: 4px;
}
[data-platform='darwin'] .dsh-plan-heading {
  padding-top: calc(26px + var(--dsh-frame-top-clearance, 0px));
}
.dsh-plan-eyebrow {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 600;
  line-height: 18px;
  letter-spacing: 0.05em;
}
.dsh-plan-title {
  flex: 0 1 auto;
  min-width: 0;
  margin: 4px 0 0;
  font-size: 22px;
  line-height: 30px;
  font-weight: 600;
  letter-spacing: -0.01em;
}
.dsh-plan-count {
  flex: none;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
  font-variant-numeric: tabular-nums;
}
.dsh-plan-count-overdue {
  color: var(--dsw-alias-state-error-primary);
}
.dsh-plan-form {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 14px;
}
.dsh-plan-input {
  flex: 1;
  min-width: 200px;
  height: 36px;
  padding: 0 12px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  transition: border-color 0.15s;
}
.dsh-plan-time {
  flex: none;
  width: 208px;
  height: 36px;
  padding: 0 10px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  color-scheme: light dark;
  font: inherit;
  font-size: 13px;
  transition: border-color 0.15s;
}
@media (max-width: 767px) {
  .dsh-plan-input, .dsh-plan-time { min-width: 100%; width: 100%; }
  .dsh-plan-time-field { min-width: 100%; }
}
.dsh-plan-input::placeholder { color: var(--dsw-alias-label-secondary); }
.dsh-plan-input:focus-visible,
.dsh-plan-time:focus-visible {
  outline: none;
  border-color: var(--dsw-alias-brand-primary);
}
.dsh-plan-add {
  flex: none;
  height: 36px;
  padding: 0 16px;
  border: 0;
  border-radius: 18px;
  background: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-label-primary-foreground, #fff);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  cursor: pointer;
  transition: opacity 0.15s;
}
.dsh-plan-add:disabled { cursor: default; opacity: 0.55; }
@media (hover: hover) {
  .dsh-plan-add:not(:disabled):hover { opacity: 0.9; }
}
.dsh-plan-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 22px;
  margin-top: 18px;
  border-bottom: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
}
.dsh-plan-tab {
  padding: 0 2px 9px;
  border: 0;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 14px;
  line-height: 22px;
  white-space: nowrap;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-plan-tab:hover { color: var(--dsw-alias-label-primary); }
}
.dsh-plan-tab[aria-pressed='true'] {
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
  border-bottom-color: var(--dsw-alias-brand-primary);
}
.dsh-plan-tab:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
  border-radius: 4px;
}
.dsh-plan-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 14px;
}
.dsh-plan-filter {
  display: inline-flex;
  flex: none;
  align-items: center;
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: 14px;
  background: transparent;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  font: inherit;
  font-size: 14px;
  line-height: 22px;
  white-space: nowrap;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-plan-filter:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1)); }
}
.dsh-plan-filter[aria-pressed='true'] {
  background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
}
.dsh-plan-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  margin-bottom: 14px;
}
.dsh-plan-toolbar .dsh-plan-filters { margin-bottom: 0; }
.dsh-plan-toolbar-actions {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.dsh-plan-clear {
  flex: none;
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: 14px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 13px;
  line-height: 22px;
  white-space: nowrap;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-plan-clear:hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
    color: var(--dsw-alias-label-primary);
  }
}
.dsh-plan-error {
  margin: 0 0 12px;
  padding: 8px 10px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);
  color: var(--dsw-alias-state-error-primary);
  font-size: 13px;
  line-height: 20px;
}
.dsh-plan-group {
  margin: 16px 0 4px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 600;
  line-height: 18px;
  letter-spacing: 0.02em;
  font-variant-numeric: tabular-nums;
}
.dsh-plan-group-overdue {
  color: var(--dsw-alias-state-error-primary);
}
.dsh-plan-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.dsh-plan-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 4px;
  width: 100%;
  padding: 6px 8px;
  border-radius: 12px;
}
@media (hover: hover) {
  .dsh-plan-row:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1)); }
}
.dsh-plan-main {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: flex-start;
  gap: 10px;
  padding: 2px 0;
}
.dsh-plan-check {
  appearance: none;
  -webkit-appearance: none;
  flex: none;
  width: 18px;
  height: 18px;
  margin: 2px 0 0;
  border: 1.5px solid color-mix(in srgb, var(--dsw-alias-label-primary) 30%, transparent);
  border-radius: 5px;
  background: transparent;
  cursor: pointer;
  display: grid;
  place-content: center;
  transition: background 0.12s, border-color 0.12s;
}
.dsh-plan-check::after {
  content: '';
  width: 9px;
  height: 5px;
  border-left: 2px solid var(--dsw-alias-label-primary-foreground, #fff);
  border-bottom: 2px solid var(--dsw-alias-label-primary-foreground, #fff);
  transform: rotate(-45deg) translateY(-1px);
  opacity: 0;
}
@media (hover: hover) {
  .dsh-plan-check:hover { border-color: var(--dsw-alias-brand-primary); }
}
.dsh-plan-check:checked {
  background: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary);
}
.dsh-plan-check:checked::after { opacity: 1; }
.dsh-plan-check:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
/* Todo rows lead with a priority-colored dot (gray when unranked) that
   morphs into the checkbox on hover and stays a filled, checked box once
   done. The plan-card header keeps the plain checkbox above: a plan is not
   a step. */
.dsh-plan-check.dsh-plan-dot {
  --plan-dot: color-mix(in srgb, var(--dsw-alias-label-primary) 42%, transparent);
  /* A 24px hit area around the same visual center as the old 18px box. */
  width: 24px;
  height: 24px;
  margin: -1px -3px 0 -3px;
  border-color: transparent;
  background: transparent;
  /* The dot/box (::before) and the check (::after) share one grid cell;
     center both so the check lands in the middle of the filled box. */
  place-items: center;
}
/* Ranked items: the dot, the hover box, and the done fill all take the
   quadrant color. These must outrank the base rule above, hence the
   three-class selectors. */
.dsh-plan-check.dsh-plan-dot.dsh-plan-dot-q1 { --plan-dot: var(--plan-q1); }
.dsh-plan-check.dsh-plan-dot.dsh-plan-dot-q2 { --plan-dot: var(--plan-q2); }
.dsh-plan-check.dsh-plan-dot.dsh-plan-dot-q3 { --plan-dot: var(--plan-q3); }
.dsh-plan-check.dsh-plan-dot.dsh-plan-dot-q4 { --plan-dot: var(--plan-q4); }
.dsh-plan-check.dsh-plan-dot::before,
.dsh-plan-check.dsh-plan-dot::after { grid-area: 1 / 1; }
.dsh-plan-check.dsh-plan-dot::before {
  content: '';
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--plan-dot);
  transition: width 0.16s ease, height 0.16s ease, border-radius 0.16s ease, background 0.16s ease, border-color 0.16s ease;
}
@media (hover: hover) {
  .dsh-plan-check.dsh-plan-dot:hover {
    border-color: transparent;
    background: transparent;
  }
  .dsh-plan-check.dsh-plan-dot:hover::before {
    width: 16px;
    height: 16px;
    box-sizing: border-box;
    border: 1.5px solid var(--plan-dot);
    border-radius: 5px;
    background: transparent;
  }
}
.dsh-plan-check.dsh-plan-dot:checked {
  border-color: transparent;
  background: transparent;
}
.dsh-plan-check.dsh-plan-dot:checked::before {
  width: 16px;
  height: 16px;
  border-radius: 5px;
  background: var(--plan-dot);
}
/* An unranked item completes in the panel's accent blue. */
.dsh-plan-check.dsh-plan-dot:checked:not(.dsh-plan-dot-q1):not(.dsh-plan-dot-q2):not(.dsh-plan-dot-q3):not(.dsh-plan-dot-q4) {
  --plan-dot: var(--plan-accent);
}
.dsh-plan-main-col {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}
.dsh-plan-text {
  flex: none;
  min-width: 0;
  max-width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  cursor: pointer;
}
.dsh-plan-text:focus-visible {
  outline: none;
  color: var(--dsw-alias-brand-primary);
}
@media (hover: hover) {
  .dsh-plan-text:hover { color: var(--dsw-alias-brand-primary); }
}
.dsh-plan-notes {
  min-width: 0;
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  font-size: 12px;
  line-height: 18px;
}
.dsh-plan-notes a,
.dsh-plan-notes-link {
  color: var(--dsw-alias-brand-primary);
  text-decoration: none;
}
.dsh-plan-notes a:hover,
.dsh-plan-notes-link:hover {
  text-decoration: underline;
}
.dsh-plan-notes code {
  padding: 0 4px;
  border-radius: 4px;
  background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
  font-family: var(--dsh-font-code, monospace);
  font-size: 11px;
}
.dsh-plan-notes em { font-style: italic; }
.dsh-plan-notes strong { font-weight: 600; color: var(--dsw-alias-label-secondary); }
.dsh-plan-row-done .dsh-plan-text {
  color: var(--dsw-alias-label-secondary);
  text-decoration: line-through;
}
.dsh-plan-row-now {
  box-shadow: inset 2px 0 0 var(--plan-accent);
}
.dsh-plan-overdue {
  margin-top: 12px;
  padding: 10px 12px 4px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 7%, transparent);
}
.dsh-plan-overdue .dsh-plan-group {
  margin: 0;
  padding: 0 2px 6px;
}
.dsh-plan-overdue .dsh-plan-list { gap: 0; }
.dsh-plan-overdue .dsh-plan-row {
  padding: 7px 2px;
  border-radius: 0;
}
@media (hover: hover) {
  .dsh-plan-overdue .dsh-plan-row:hover { background: transparent; }
}
.dsh-plan-overdue .dsh-plan-row + .dsh-plan-row {
  border-top: var(--dsh-hairline-width, 0.5px) solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent);
}
/* The heading doubles as the fold's toggle: the count, how many rows are
   hidden while folded, and the chevron at the far end. */
.dsh-plan-overdue-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  border: 0;
  background: transparent;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  user-select: none;
}
@media (hover: hover) {
  .dsh-plan-overdue-toggle:hover {
    background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent);
  }
}
.dsh-plan-overdue-toggle:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 2px;
  border-radius: 6px;
}
.dsh-plan-overdue-toggle svg {
  flex: none;
  margin-left: auto;
  transition: transform 0.15s ease;
}
.dsh-plan-overdue-toggle[aria-expanded='true'] svg { transform: rotate(90deg); }
.dsh-plan-overdue-more {
  color: var(--dsw-alias-label-secondary);
  font-weight: 500;
}
.dsh-plan-postpone {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  margin-top: 1px;
  padding: 0 9px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-plan-postpone:hover {
    border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 45%, transparent);
    color: var(--dsw-alias-brand-primary);
  }
}
.dsh-plan-postpone:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dsh-plan-tl {
  position: relative;
  margin: 4px 0 0;
  padding: 0;
  list-style: none;
}
.dsh-plan-tl::before {
  content: '';
  position: absolute;
  top: 10px;
  bottom: 14px;
  left: 74px;
  width: 2px;
  border-radius: 1px;
  background: var(--dsw-alias-border-l2);
}
.dsh-plan-trow {
  position: relative;
  display: flex;
  align-items: flex-start;
  padding: 2px 0;
}
.dsh-plan-ttime {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  width: 62px;
  padding: 8px 0 0;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 11.5px;
  line-height: 15px;
  text-align: right;
  white-space: nowrap;
  cursor: pointer;
  font-variant-numeric: tabular-nums;
}
.dsh-plan-ttime b {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
@media (hover: hover) {
  .dsh-plan-ttime:hover b { color: var(--dsw-alias-brand-primary); }
}
.dsh-plan-ttime:focus-visible { outline: none; }
.dsh-plan-ttime:focus-visible b {
  color: var(--dsw-alias-brand-primary);
  text-decoration: underline;
}
.dsh-plan-trow-done .dsh-plan-ttime b {
  color: var(--dsw-alias-label-secondary);
  font-weight: 400;
}
.dsh-plan-node {
  position: absolute;
  top: 11px;
  left: 70px;
  width: 10px;
  height: 10px;
  box-sizing: border-box;
  border-radius: 50%;
  background: var(--dsw-alias-bg-base);
  border: 2px solid color-mix(in srgb, var(--dsw-alias-label-primary) 28%, transparent);
}
.dsh-plan-trow-now .dsh-plan-node {
  background: var(--plan-accent);
  border-color: var(--plan-accent);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--plan-accent) 14%, transparent);
}
.dsh-plan-trow-done .dsh-plan-node {
  border-color: var(--dsw-alias-border-l2);
}
.dsh-plan-tbody {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 6px 10px;
  margin-left: 38px;
  padding: 6px 10px;
  border-radius: 12px;
}
@media (hover: hover) {
  .dsh-plan-trow:hover .dsh-plan-tbody {
    background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
  }
}
.dsh-plan-trow-now .dsh-plan-tbody {
  background: color-mix(in srgb, var(--plan-accent) 9%, transparent);
}
.dsh-plan-trow-now:hover .dsh-plan-tbody {
  background: color-mix(in srgb, var(--plan-accent) 13%, transparent);
}
.dsh-plan-tcol {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.dsh-plan-trow-next .dsh-plan-text { font-weight: 500; }
.dsh-plan-trow-done .dsh-plan-text {
  color: var(--dsw-alias-label-secondary);
  text-decoration: line-through;
}
.dsh-plan-tbody .dsh-plan-due-edit {
  flex: 1 1 100%;
  margin-top: 2px;
}
.dsh-plan-status {
  flex: none;
  display: inline-flex;
  align-items: center;
  margin-top: 2px;
  padding: 1px 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--plan-accent) 14%, transparent);
  color: var(--plan-accent);
  font-size: 12px;
  font-weight: 500;
  line-height: 18px;
  white-space: nowrap;
}
.dsh-plan-status-next {
  background: transparent;
  border: var(--dsh-hairline-width, 0.5px) solid color-mix(in srgb, var(--plan-accent) 40%, transparent);
}
.dsh-plan-status-danger {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent);
  color: var(--dsw-alias-state-error-primary);
}
.dsh-plan-acts {
  display: flex;
  flex: none;
  gap: 2px;
  visibility: hidden;
}
.dsh-plan-row:hover .dsh-plan-acts,
.dsh-plan-row:focus-within .dsh-plan-acts,
.dsh-plan-trow:hover .dsh-plan-acts,
.dsh-plan-trow:focus-within .dsh-plan-acts,
.dsh-plan-pinned-row:hover .dsh-plan-acts,
.dsh-plan-pinned-row:focus-within .dsh-plan-acts { visibility: visible; }
.dsh-plan-acts .dsh-plan-remove,
.dsh-plan-acts .dsh-plan-due-add { opacity: 1; }
@media (hover: none) {
  .dsh-plan-acts { visibility: visible; }
}
.dsh-plan-nowline {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding-left: 100px;
}
.dsh-plan-nowline::before {
  content: '';
  position: absolute;
  top: 14px;
  left: 71px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--plan-accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--plan-accent) 20%, transparent);
}
.dsh-plan-nowdash {
  flex: none;
  width: 46px;
  border-top: 1.5px dashed color-mix(in srgb, var(--plan-accent) 55%, transparent);
}
.dsh-plan-nowtext {
  color: var(--plan-accent);
  font-size: 12px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
}
.dsh-plan-done-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: 16px;
  padding: 6px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  white-space: nowrap;
  cursor: pointer;
  font-variant-numeric: tabular-nums;
}
@media (hover: hover) {
  .dsh-plan-done-toggle:hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
    color: var(--dsw-alias-label-primary);
  }
}
.dsh-plan-done-toggle:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dsh-plan-done-toggle svg { transition: transform 0.15s ease; }
.dsh-plan-done-toggle[aria-expanded='true'] svg { transform: rotate(90deg); }
.dsh-plan-text-edit {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
}
.dsh-plan-text-edit .dsh-plan-input { min-width: 0; width: 100%; height: 32px; }
.dsh-plan-notes-input {
  min-height: 48px;
  padding: 6px 12px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  resize: vertical;
  transition: border-color 0.15s;
}
.dsh-plan-notes-input:focus-visible {
  outline: none;
  border-color: var(--dsw-alias-brand-primary);
}
.dsh-plan-text-edit-actions {
  display: flex;
  gap: 4px;
}
.dsh-plan-week {
  display: flex;
  flex-wrap: wrap;
  align-items: stretch;
  gap: 8px;
  margin: 16px 0 4px;
}
.dsh-plan-week-arrow {
  flex: none;
  width: 26px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-plan-week-arrow:hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
    color: var(--dsw-alias-label-primary);
  }
}
.dsh-plan-week-arrow:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dsh-plan-week-days {
  flex: 1;
  min-width: 0;
  display: flex;
  gap: 4px;
}
.dsh-plan-week-day {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
  padding: 6px 2px 5px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  cursor: pointer;
  font-variant-numeric: tabular-nums;
}
@media (hover: hover) {
  .dsh-plan-week-day:hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
  }
}
.dsh-plan-week-day:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dsh-plan-week-wd {
  font-size: 11px;
  line-height: 14px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-plan-week-dn {
  font-size: 13px;
  font-weight: 500;
  line-height: 18px;
  color: var(--dsw-alias-label-primary);
}
.dsh-plan-week-wc {
  min-height: 14px;
  font-size: 10.5px;
  line-height: 14px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-plan-week-day.on {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent);
}
.dsh-plan-week-day.on .dsh-plan-week-wd,
.dsh-plan-week-day.on .dsh-plan-week-dn,
.dsh-plan-week-day.on .dsh-plan-week-wc {
  color: var(--dsw-alias-brand-primary);
}
.dsh-plan-week-day.today {
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--dsw-alias-brand-primary) 45%, transparent);
}
.dsh-plan-week-day.today .dsh-plan-week-wd {
  color: var(--dsw-alias-brand-primary);
}
.dsh-plan-due-now {
  background: color-mix(in srgb, var(--plan-accent) 12%, transparent);
  color: var(--plan-accent);
}
.dsh-plan-trash {
  margin-top: 24px;
}
.dsh-plan-trash-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  text-decoration: line-through;
  font-size: 13px;
  line-height: 22px;
}
.dsh-plan-list-header {
  padding: 12px 8px 2px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 600;
  line-height: 18px;
  letter-spacing: 0.02em;
  font-variant-numeric: tabular-nums;
}
.dsh-plan-list-header-overdue {
  color: var(--dsw-alias-state-error-primary);
}
.dsh-plan-time-field {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.dsh-plan-time-field-label {
  padding-left: 10px;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  font-size: 11px;
  line-height: 14px;
}
.dsh-plan-undo {
  position: sticky;
  bottom: 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 16px;
  padding: 8px 14px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-interactive-bg-hover));
  box-shadow: 0 4px 16px color-mix(in srgb, var(--dsw-alias-label-primary) 18%, transparent);
  font-size: 13px;
}
.dsh-plan-undo-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-secondary);
}
.dsh-plan-undo-btn {
  flex: none;
  height: 26px;
  padding: 0 12px;
  border: 0;
  border-radius: 13px;
  background: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-label-primary-foreground, #fff);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-plan-undo-btn:hover { opacity: 0.9; }
}
.dsh-plan-filter:focus-visible,
.dsh-plan-add:focus-visible,
.dsh-plan-clear:focus-visible,
.dsh-plan-undo-btn:focus-visible,
.dsh-plan-search-clear:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dsh-plan-trash-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.dsh-plan-trash-head .dsh-plan-group { margin: 0; }
.dsh-plan-card-title-edit {
  flex: 1;
  min-width: 120px;
  height: 28px;
  margin: 1px 0;
  padding: 0 8px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 14px;
  line-height: 22px;
}
.dsh-plan-card-title-edit:focus-visible {
  outline: none;
  border-color: var(--dsw-alias-brand-primary);
}
.dsh-plan-due {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 240px;
  overflow: hidden;
  margin-top: 1px;
  padding: 2px 8px;
  border: 0;
  border-radius: 9px;
  background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
  cursor: pointer;
}
.dsh-plan-due > strong {
  flex: none;
  font-weight: 600;
}
.dsh-plan-due,
.dsh-plan-chip {
  font-variant-numeric: tabular-nums;
}
.dsh-plan-due > span {
  overflow: hidden;
  text-overflow: ellipsis;
}
@media (hover: hover) {
  .dsh-plan-due:hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2));
    color: var(--dsw-alias-label-primary);
  }
}
.dsh-plan-due:focus-visible {
  outline: none;
  background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2));
  color: var(--dsw-alias-label-primary);
}
.dsh-plan-chip {
  flex: none;
  display: inline-flex;
  align-items: center;
  max-width: 140px;
  overflow: hidden;
  margin-top: 1px;
  padding: 2px 8px;
  border: 0;
  border-radius: 9px;
  background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
  cursor: pointer;
}
.dsh-plan-chip > span {
  overflow: hidden;
  text-overflow: ellipsis;
}
@media (hover: hover) {
  .dsh-plan-chip:hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2));
    color: var(--dsw-alias-label-primary);
  }
}
.dsh-plan-chip:focus-visible {
  outline: none;
  background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2));
  color: var(--dsw-alias-label-primary);
}
.dsh-plan-repeat {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 20px;
  margin-top: 3px;
  border-radius: 6px;
  background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.dsh-plan-search {
  position: relative;
  display: flex;
  align-items: center;
  margin-bottom: 10px;
}
.dsh-plan-search-input {
  width: 100%;
  height: 30px;
  padding: 0 30px 0 12px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 15px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 22px;
}
.dsh-plan-search-input::placeholder { color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); }
.dsh-plan-search-input:focus-visible {
  outline: none;
  border-color: var(--dsw-alias-brand-primary);
}
.dsh-plan-search-input::-webkit-search-cancel-button { display: none; }
.dsh-plan-search-clear {
  position: absolute;
  right: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 12px;
  background: transparent;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  font: inherit;
  font-size: 14px;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-plan-search-clear:hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
    color: var(--dsw-alias-label-primary);
  }
}
.dsh-plan-heading-right {
  position: relative;
  display: flex;
  flex: none;
  align-items: center;
  gap: 10px;
}
.dsh-plan-fab {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: 15px;
  background: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-label-primary-foreground, #fff);
  font: inherit;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-plan-fab:hover { opacity: 0.9; }
}
.dsh-plan-fab:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
/* The new-todo / new-plan dialog: a dimmed backdrop with a centered card,
   above the kbd help and confirm layers. */
.dsh-plan-popover-overlay {
  position: fixed;
  inset: 0;
  z-index: 70;
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 22%, transparent);
}
.dsh-plan-popover {
  position: fixed;
  top: 50%;
  left: 50%;
  z-index: 71;
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: min(520px, calc(100vw - 32px));
  max-height: calc(100vh - 48px);
  overflow: auto;
  padding: 14px 18px 18px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 16px;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  box-shadow: 0 12px 40px color-mix(in srgb, var(--dsw-alias-label-primary) 28%, transparent);
  transform: translate(-50%, -50%);
}
.dsh-plan-dialog-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.dsh-plan-dialog-close {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-plan-dialog-close:hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
    color: var(--dsw-alias-label-primary);
  }
}
.dsh-plan-dialog-close:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
/* The large segmented control: it names what the dialog creates. */
.dsh-plan-segmented {
  flex: 1;
  display: flex;
  gap: 4px;
  padding: 3px;
  border-radius: 10px;
  background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
}
.dsh-plan-segment {
  flex: 1;
  height: 32px;
  padding: 0 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 22px;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-plan-segment:hover { color: var(--dsw-alias-label-primary); }
}
.dsh-plan-segment-on {
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 1px 3px color-mix(in srgb, var(--dsw-alias-label-primary) 12%, transparent);
}
.dsh-plan-segment:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.dsh-plan-segment:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
/* The details toggle under a compact form, and the parsed-field chips. */
.dsh-plan-more {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-plan-more:hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
    color: var(--dsw-alias-label-primary);
  }
}
.dsh-plan-more:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dsh-plan-more > svg { transition: transform 0.18s; }
.dsh-plan-more[aria-expanded="true"] > svg { transform: rotate(90deg); }
.dsh-plan-more-summary {
  margin-left: 2px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-plan-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.dsh-plan-chips:empty { display: none; }
.dsh-plan-kv {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 7px;
  border: 1px solid color-mix(in srgb, var(--plan-accent) 32%, transparent);
  border-radius: 6px;
  background: color-mix(in srgb, var(--plan-accent) 9%, transparent);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.dsh-plan-kv > i {
  font-style: normal;
  color: var(--dsw-alias-label-secondary);
}
.dsh-plan-add-sm {
  height: 28px;
  padding: 0 12px;
  border-radius: 8px;
}
.dsh-plan-smart-form { display: flex; flex-direction: column; gap: 10px; }
.dsh-plan-field {
  flex: 1 1 100%;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.dsh-plan-field .dsh-plan-input { min-width: 0; width: 100%; }
.dsh-plan-smart-fields {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.dsh-plan-smart-fields .dsh-plan-time-field { flex: 1 1 auto; min-width: 96px; }
.dsh-plan-smart-fields .dsh-plan-time { width: 100%; flex: 1 1 auto; min-width: 0; }
.dsh-plan-smart-actions {
  display: flex;
}
.dsh-plan-smart-actions .dsh-plan-add { flex: 1; }
.dsh-plan-repeat-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 8px;
}
.dsh-plan-weekdays {
  display: flex;
  flex: none;
  gap: 4px;
  padding-bottom: 1px;
}
.dsh-plan-weekday {
  width: 26px;
  height: 24px;
  padding: 0;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 20px;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-plan-weekday:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1)); }
}
.dsh-plan-weekday-on {
  border-color: transparent;
  background: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-label-primary-foreground, #fff);
}
.dsh-plan-weekday:focus-visible,
.dsh-plan-segment:focus-visible,
.dsh-plan-fab:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dsh-plan-hint {
  margin: 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
}
.dsh-plan-first-steps,
.dsh-plan-notes-create {
  width: 100%;
  min-height: 64px;
  padding: 6px 8px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  resize: vertical;
}
.dsh-plan-notes-create { min-height: 44px; }
.dsh-plan-first-steps:focus-visible,
.dsh-plan-notes-create:focus-visible {
  outline: none;
  border-color: var(--dsw-alias-brand-primary);
}
.dsh-plan-select {
  height: 28px;
  padding: 0 6px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.dsh-plan-select:focus-visible {
  outline: none;
  border-color: var(--dsw-alias-brand-primary);
}
.dsh-plan-due-add {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  margin-top: 1px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.15s;
}
.dsh-plan-row:hover .dsh-plan-due-add,
.dsh-plan-row:focus-within .dsh-plan-due-add,
.dsh-plan-card-head:hover .dsh-plan-due-add,
.dsh-plan-due-add:focus-visible { opacity: 1; }
@media (hover: none) {
  .dsh-plan-due-add { opacity: 1; }
}
@media (hover: hover) {
  .dsh-plan-due-add:hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
    color: var(--dsw-alias-label-primary);
  }
}
.dsh-plan-due-add:focus-visible {
  outline: none;
  background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
  opacity: 1;
}
.dsh-plan-due-edit {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  margin-top: 1px;
}
.dsh-plan-due-input {
  height: 26px;
  padding: 0 6px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  color-scheme: light dark;
  font: inherit;
  font-size: 12px;
}
.dsh-plan-due-input:focus-visible {
  outline: none;
  border-color: var(--dsw-alias-brand-primary);
}
.dsh-plan-due-btn {
  flex: none;
  height: 26px;
  padding: 0 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
  cursor: pointer;
}
.dsh-plan-due-btn:disabled { cursor: default; opacity: 0.45; }
@media (hover: hover) {
  .dsh-plan-due-btn:not(:disabled):hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
    color: var(--dsw-alias-label-primary);
  }
}
.dsh-plan-due-btn:focus-visible {
  outline: none;
  background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
}
.dsh-plan-row-done .dsh-plan-due {
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
}
.dsh-plan-due-overdue {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent);
  color: var(--dsw-alias-state-error-primary);
}
.dsh-plan-remove {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  margin-top: 1px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.15s;
}
.dsh-plan-row:hover .dsh-plan-remove,
.dsh-plan-row:focus-within .dsh-plan-remove,
.dsh-plan-card-head:hover .dsh-plan-remove,
.dsh-plan-remove:focus-visible { opacity: 1; }
@media (hover: none) {
  .dsh-plan-remove { opacity: 1; }
}
@media (hover: hover) {
  .dsh-plan-remove:hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2));
    color: var(--dsw-alias-state-error-primary);
  }
}
.dsh-plan-remove:focus-visible {
  outline: none;
  background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2));
  color: var(--dsw-alias-state-error-primary);
  opacity: 1;
}
.dsh-plan-cards {
  margin: 0;
  padding: 0;
  list-style: none;
}
.dsh-plan-card {
  margin-bottom: 10px;
  padding: 10px 12px 12px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 14px;
}
.dsh-plan-card-head {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.dsh-plan-card-title {
  flex: 1;
  min-width: 0;
  margin: 1px 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 14px;
  line-height: 22px;
  text-align: left;
  overflow-wrap: anywhere;
  cursor: pointer;
}
.dsh-plan-card-title:focus-visible {
  outline: none;
  color: var(--dsw-alias-brand-primary);
}
.dsh-plan-card-done .dsh-plan-card-title {
  color: var(--dsw-alias-label-secondary);
  text-decoration: line-through;
}
.dsh-plan-card-count {
  flex: none;
  margin-top: 2px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
}
.dsh-plan-progress {
  height: 4px;
  margin-top: 8px;
  border-radius: 2px;
  background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
  overflow: hidden;
}
.dsh-plan-progress-fill {
  height: 100%;
  border-radius: 2px;
  background: var(--plan-accent);
}
.dsh-plan-card-body {
  margin-top: 10px;
}
/* The ghost row closing an expanded plan: one quiet line whose dashed
   placeholder sits exactly where the new step's checkbox will land. */
.dsh-plan-ghost {
  display: flex;
  align-items: center;
  gap: 6px;
  width: calc(100% - 9px);
  height: 34px;
  margin: 2px 4px 8px 5px;
  padding: 0 10px 0 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 14px;
  line-height: 22px;
  text-align: left;
  cursor: pointer;
  transition: background 0.12s;
}
@media (hover: hover) {
  .dsh-plan-ghost:hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
    color: var(--dsw-alias-label-primary);
  }
}
.dsh-plan-ghost:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: -2px;
}
.dsh-plan-ghost-plus {
  position: relative;
  flex: none;
  width: 24px;
  height: 24px;
}
.dsh-plan-ghost-plus::before {
  content: '';
  position: absolute;
  inset: 3px;
  border: 1.5px dashed color-mix(in srgb, var(--dsw-alias-label-primary) 32%, transparent);
  border-radius: 6px;
}
.dsh-plan-ghost:hover .dsh-plan-ghost-plus::before { border-color: var(--dsw-alias-brand-primary); }
/* The inline step composer: one smart line in a focus-ringed box, the
   parsed chips and a key hint under it, and the optional details row. */
.dsh-plan-quick {
  margin: 2px 4px 8px 1px;
  padding: 6px 6px 6px 4px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--plan-accent) 55%, transparent),
    0 0 0 3px color-mix(in srgb, var(--plan-accent) 14%, transparent);
}
.dsh-plan-quick-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.dsh-plan-quick-input {
  flex: 1;
  min-width: 0;
  height: 32px;
  padding: 0 6px;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
}
.dsh-plan-quick-input:focus-visible { outline: none; }
.dsh-plan-quick-input::placeholder { color: var(--dsw-alias-label-secondary); }
.dsh-plan-quick-side {
  flex: none;
  display: flex;
  align-items: center;
  gap: 2px;
}
.dsh-plan-quick-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-height: 22px;
  padding: 6px 0 0 38px;
}
.dsh-plan-quick-hint {
  margin-left: auto;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.dsh-plan-quick-more {
  margin-top: 8px;
  padding-left: 38px;
}
.dsh-plan-quick-more .dsh-plan-time { width: 100%; }
.dsh-plan-note {
  margin: 0;
  padding: 8px 10px;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
}
.dsh-plan-sel {
  flex: none;
  width: 18px;
  height: 18px;
  margin: 2px 0 0;
  padding: 0;
  border: 1.5px solid color-mix(in srgb, var(--dsw-alias-label-primary) 24%, transparent);
  border-radius: 50%;
  background: transparent;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  transition: opacity 0.15s, background 0.12s, border-color 0.12s;
}
.dsh-plan-sel::after {
  content: '';
  width: 8px;
  height: 4px;
  border-left: 2px solid var(--dsw-alias-label-primary-foreground, #fff);
  border-bottom: 2px solid var(--dsw-alias-label-primary-foreground, #fff);
  transform: rotate(-45deg) translateY(-1px);
  opacity: 0;
}
.dsh-plan-sel-show, .dsh-plan-sel-on { opacity: 1; }
.dsh-plan-row:hover .dsh-plan-sel, .dsh-plan-trow:hover .dsh-plan-sel,
.dsh-plan-row:focus-within .dsh-plan-sel, .dsh-plan-trow:focus-within .dsh-plan-sel { opacity: 1; }
@media (hover: none) {
  .dsh-plan-sel { opacity: 1; }
}
.dsh-plan-sel:hover { border-color: var(--dsw-alias-brand-primary); }
.dsh-plan-sel:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dsh-plan-sel-on {
  background: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary);
}
.dsh-plan-sel-on::after { opacity: 1; }
.dsh-plan-row-sel {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent);
}
@media (hover: hover) {
  .dsh-plan-row-sel:hover {
    background: color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent);
  }
}
.dsh-plan-trow-sel .dsh-plan-tbody {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent);
}
.dsh-plan-trow-sel:hover .dsh-plan-tbody,
.dsh-plan-trow-sel.dsh-plan-trow-now .dsh-plan-tbody {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent);
}
.dsh-plan-prio {
  flex: none;
  width: 24px;
  height: 22px;
  margin-top: 1px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.15s;
}
/* The leading dot already carries the priority color, so the quadrant
   button waits for a hover (or a keyboard focus) in every row. */
.dsh-plan-row:hover .dsh-plan-prio, .dsh-plan-trow:hover .dsh-plan-prio,
.dsh-plan-row:focus-within .dsh-plan-prio, .dsh-plan-trow:focus-within .dsh-plan-prio { opacity: 1; }
@media (hover: none) {
  .dsh-plan-prio { opacity: 1; }
}
.dsh-plan-prio-q1 { color: var(--plan-q1); }
.dsh-plan-prio-q2 { color: var(--plan-q2); }
.dsh-plan-prio-q3 { color: var(--plan-q3); }
.dsh-plan-prio-q4 { color: var(--plan-q4); }
@media (hover: hover) {
  .dsh-plan-prio:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1)); }
}
.dsh-plan-prio:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dsh-plan-prio-overlay {
  position: fixed;
  inset: 0;
  z-index: 45;
}
.dsh-plan-prio-pop {
  position: fixed;
  z-index: 46;
  width: 236px;
  padding: 10px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  box-shadow: 0 8px 28px color-mix(in srgb, var(--dsw-alias-label-primary) 20%, transparent);
}
.dsh-plan-prio-grid {
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) 1fr 1fr;
  gap: 4px;
}
.dsh-plan-prio-axis {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2px 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 16px;
  white-space: nowrap;
}
.dsh-plan-prio-cell {
  padding: 7px 4px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 17px;
  text-align: center;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
@media (hover: hover) {
  .dsh-plan-prio-cell:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1)); }
}
.dsh-plan-prio-cell:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dsh-plan-prio-cell-q1.on {
  border-color: var(--plan-q1);
  background: color-mix(in srgb, var(--plan-q1) 10%, transparent);
  color: var(--plan-q1);
  font-weight: 500;
}
.dsh-plan-prio-cell-q2.on {
  border-color: var(--plan-q2);
  background: color-mix(in srgb, var(--plan-q2) 10%, transparent);
  color: var(--plan-q2);
  font-weight: 500;
}
.dsh-plan-prio-cell-q3.on {
  border-color: var(--plan-q3);
  background: color-mix(in srgb, var(--plan-q3) 10%, transparent);
  color: var(--plan-q3);
  font-weight: 500;
}
.dsh-plan-prio-cell-q4.on {
  border-color: var(--plan-q4);
  background: color-mix(in srgb, var(--plan-q4) 10%, transparent);
  color: var(--plan-q4);
  font-weight: 500;
}
.dsh-plan-prio-clear {
  display: block;
  width: 100%;
  margin-top: 8px;
  padding: 5px 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  text-align: center;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-plan-prio-clear:hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
    color: var(--dsw-alias-label-primary);
  }
}
/* The plan-deletion confirmation: a dimmed backdrop with a centered card
   offering "delete all", "plan only", and "cancel". */
.dsh-plan-confirm-overlay {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 22%, transparent);
}
.dsh-plan-confirm {
  position: fixed;
  top: 50%;
  left: 50%;
  z-index: 61;
  width: min(380px, calc(100vw - 32px));
  padding: 18px 18px 14px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 14px;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  box-shadow: 0 12px 40px color-mix(in srgb, var(--dsw-alias-label-primary) 28%, transparent);
  transform: translate(-50%, -50%);
}
.dsh-plan-confirm-title {
  margin-bottom: 6px;
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
}
.dsh-plan-confirm-body {
  margin: 0 0 14px;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 19px;
  overflow-wrap: anywhere;
}
.dsh-plan-confirm-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}
.dsh-plan-confirm-btn {
  height: 30px;
  padding: 0 12px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 18px;
  white-space: nowrap;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-plan-confirm-btn:hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
  }
}
.dsh-plan-confirm-btn:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dsh-plan-confirm-danger {
  /* A touch deeper than the error token so white label text clears AA. */
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 92%, black);
  background: var(--dsw-alias-state-error-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 92%, black);
  color: var(--dsw-alias-label-primary-foreground, #fff);
}
@media (hover: hover) {
  .dsh-plan-confirm-danger:hover { opacity: 0.88; }
}
.dsh-plan-confirm-hint {
  margin: 10px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 16px;
}
.dsh-plan-tip {
  position: fixed;
  z-index: 47;
  max-width: 340px;
  max-height: 260px;
  overflow: auto;
  padding: 10px 12px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  box-shadow: 0 8px 28px color-mix(in srgb, var(--dsw-alias-label-primary) 20%, transparent);
  pointer-events: none;
}
.dsh-plan-tip-title {
  font-size: 13px;
  font-weight: 600;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.dsh-plan-tip-content {
  margin-top: 4px;
  font-size: 12.5px;
  line-height: 19px;
  color: var(--dsw-alias-label-secondary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.dsh-plan-kbd-focus {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: -2px;
}
/* The panel root and its rows take focus by mouse or by the j/k cursor only;
   the cursor's ring above is the one visible focus mark, so the UA ring is
   switched off for them. */
.dsh-plan-page:focus,
.dsh-plan-row:focus,
.dsh-plan-trow:focus,
.dsh-plan-card:focus,
.dsh-plan-quad-row:focus,
.dsh-plan-pinned-row:focus {
  outline: none;
}
.dsh-plan-batch {
  position: sticky;
  bottom: 8px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 16px;
  padding: 8px 12px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-interactive-bg-hover));
  box-shadow: 0 4px 16px color-mix(in srgb, var(--dsw-alias-label-primary) 18%, transparent);
}
.dsh-plan-batch-count {
  flex: none;
  margin-right: 4px;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
.dsh-plan-batch-btn {
  flex: none;
  height: 26px;
  padding: 0 10px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 13px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-plan-batch-btn:hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
  }
}
.dsh-plan-batch-btn:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dsh-plan-batch-danger { color: var(--dsw-alias-state-error-primary); }
.dsh-plan-notice {
  position: sticky;
  bottom: 8px;
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 16px;
  padding: 8px 14px;
  border: var(--dsh-hairline-width, 0.5px) solid color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, transparent);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-interactive-bg-hover));
  box-shadow: 0 4px 16px color-mix(in srgb, var(--dsw-alias-label-primary) 18%, transparent);
}
.dsh-plan-notice::before {
  content: '';
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--dsw-alias-brand-primary);
}
.dsh-plan-notice-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
}
.dsh-plan-ghostbtn {
  flex: none;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: 15px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-plan-ghostbtn:hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
    color: var(--dsw-alias-label-primary);
  }
}
.dsh-plan-ghostbtn:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dsh-plan-notify-enable {
  flex: none;
  height: 26px;
  padding: 0 10px;
  border: var(--dsh-hairline-width, 0.5px) solid color-mix(in srgb, var(--dsw-alias-brand-primary) 40%, transparent);
  border-radius: 13px;
  background: transparent;
  color: var(--dsw-alias-brand-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-plan-notify-enable:hover { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent); }
}
.dsh-plan-notify-enable:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
/* ── Due-time reminders (the per-row badge, the editor's segmented control, the heading's bell) ── */
.dsh-plan-remind {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 20px;
  margin-top: 3px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-brand-primary);
  cursor: pointer;
}
.dsh-plan-remind-fired {
  color: var(--dsw-alias-label-secondary);
  opacity: 0.75;
}
.dsh-plan-remind-snoozed {
  opacity: 0.85;
}
@media (hover: hover) {
  .dsh-plan-remind:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1)); }
}
.dsh-plan-remind:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dsh-plan-remind-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
}
.dsh-plan-remind-seg {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.dsh-plan-remind-anchor {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.dsh-plan-remind-anchor-label {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-plan-remind-pop-kind {
  flex: none;
  padding: 0 5px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent);
  color: var(--dsw-alias-brand-primary);
  font-size: 10px;
  line-height: 16px;
}
.dsh-plan-remind-segbtn {
  height: 24px;
  padding: 0 9px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 22px;
  white-space: nowrap;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-plan-remind-segbtn:hover { color: var(--dsw-alias-label-primary); }
}
.dsh-plan-remind-segbtn:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dsh-plan-remind-segon {
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 50%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent);
  color: var(--dsw-alias-brand-primary);
}
.dsh-plan-remind-btn {
  width: auto;
  gap: 4px;
  padding: 0 7px;
}
.dsh-plan-remind-btn-active { color: var(--dsw-alias-brand-primary); }
.dsh-plan-remind-count {
  font-size: 11px;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
.dsh-plan-remind-pop {
  position: absolute;
  top: calc(100% + 10px);
  right: 0;
  z-index: 50;
  width: 300px;
  max-width: calc(100vw - 32px);
  padding: 14px 16px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 14px;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  box-shadow: 0 8px 28px color-mix(in srgb, var(--dsw-alias-label-primary) 20%, transparent);
}
.dsh-plan-remind-pop-status {
  margin: 0 0 8px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-plan-remind-pop-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.dsh-plan-remind-pop-item {
  display: flex;
  align-items: baseline;
  gap: 8px;
  width: 100%;
  padding: 5px 6px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-plan-remind-pop-item:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1)); }
}
.dsh-plan-remind-pop-item:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dsh-plan-remind-pop-time {
  flex: none;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.dsh-plan-remind-pop-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsh-plan-remind-pop-ask {
  margin: 2px 0 10px;
}
.dsh-plan-remind-pop-hint {
  margin: 10px 0 0;
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-plan-notice-actions {
  display: inline-flex;
  flex: none;
  gap: 6px;
  margin-left: auto;
}
.dsh-plan-notice-btn {
  height: 24px;
  padding: 0 9px;
  border: var(--dsh-hairline-width, 0.5px) solid color-mix(in srgb, var(--dsw-alias-brand-primary) 40%, transparent);
  border-radius: 12px;
  background: transparent;
  color: var(--dsw-alias-brand-primary);
  font: inherit;
  font-size: 12px;
  line-height: 22px;
  white-space: nowrap;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-plan-notice-btn:hover { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent); }
}
.dsh-plan-notice-btn:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dsh-plan-kbd-overlay {
  position: fixed;
  inset: 0;
  z-index: 40;
}
.dsh-plan-kbd-help {
  position: absolute;
  top: calc(100% + 10px);
  right: 0;
  z-index: 50;
  width: 288px;
  max-height: calc(100vh - 120px);
  overflow-y: auto;
  padding: 14px 16px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 14px;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  box-shadow: 0 8px 28px color-mix(in srgb, var(--dsw-alias-label-primary) 20%, transparent);
}
.dsh-plan-kbd-title {
  margin-bottom: 10px;
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.dsh-plan-kbd-group + .dsh-plan-kbd-group {
  margin-top: 12px;
}
.dsh-plan-kbd-group-title {
  margin-bottom: 6px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--dsw-alias-label-secondary);
}
.dsh-plan-kbd-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.dsh-plan-kbd-list li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
/* The key side: one span per alternative ("↑" or "j"), one kbd per keycap;
   a chord's caps (Shift + P) sit tight together. */
.dsh-plan-kbd-keys {
  display: inline-flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.dsh-plan-kbd-combo {
  display: inline-flex;
  gap: 2px;
}
.dsh-plan-kbd-list kbd {
  flex: none;
  min-width: 22px;
  padding: 2px 6px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 6px;
  background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsh-font-code, monospace);
  font-size: 11px;
  line-height: 16px;
  text-align: center;
}
.dsh-plan-kbd-label {
  min-width: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
  text-align: right;
}
.dsh-plan-smart-fields .dsh-plan-select {
  width: 100%;
  height: 36px;
}
.dsh-plan-stats {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  font-size: 12px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
}
.dsh-plan-stats-streak {
  padding: 1px 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent);
  color: var(--dsw-alias-brand-primary);
  font-weight: 500;
}
.dsh-plan-tagchip {
  flex: none;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  padding: 2px 6px;
  cursor: pointer;
  white-space: nowrap;
}
@media (hover: hover) {
  .dsh-plan-tagchip:hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
    color: var(--dsw-alias-label-primary);
  }
}
.dsh-plan-tagchip:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dsh-plan-iconbtn2 {
  flex: none;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: 8px;
  background: none;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-plan-iconbtn2:hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
    color: var(--dsw-alias-label-primary);
  }
}
.dsh-plan-iconbtn2:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dsh-plan-iconbtn2-on {
  color: var(--dsw-alias-brand-primary);
}
.dsh-plan-pinned {
  margin-top: 12px;
}
.dsh-plan-pinned-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.dsh-plan-pinned-row {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 6px 10px;
  padding: 6px 8px;
  border-radius: 12px;
  border: var(--dsh-hairline-width, 0.5px) solid color-mix(in srgb, var(--dsw-alias-brand-primary) 25%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 5%, transparent);
}
@media (hover: hover) {
  .dsh-plan-pinned-row:hover {
    background: color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent);
  }
}
.dsh-plan-pinned-row-over {
  border-color: var(--dsw-alias-brand-primary);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-brand-primary);
}
.dsh-plan-pinned-time {
  flex: none;
  margin-top: 3px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.dsh-plan-cal-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 14px 0 8px;
}
.dsh-plan-cal-month {
  flex: none;
  font-size: 15px;
  font-weight: 600;
  line-height: 22px;
  font-variant-numeric: tabular-nums;
}
.dsh-plan-cal-grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 4px;
}
.dsh-plan-cal-wd {
  padding: 4px 0 2px;
  text-align: center;
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-plan-cal-cell {
  min-height: 92px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 5px 6px 6px;
  border: var(--dsh-hairline-width, 0.5px) solid transparent;
  border-radius: 10px;
  background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
}
.dsh-plan-cal-cell-out {
  opacity: 0.45;
}
.dsh-plan-cal-cell.today {
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 45%, transparent);
}
.dsh-plan-cal-cell-over {
  border-color: var(--dsw-alias-brand-primary);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent);
}
.dsh-plan-cal-date {
  flex: none;
  align-self: flex-end;
  width: 24px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 20px;
  text-align: center;
  cursor: pointer;
  font-variant-numeric: tabular-nums;
}
@media (hover: hover) {
  .dsh-plan-cal-date:hover {
    background: var(--dsw-alias-bg-layer-2, var(--dsh-hover, var(--dsw-alias-bg-base)));
    color: var(--dsw-alias-label-primary);
  }
}
.dsh-plan-cal-cell.today .dsh-plan-cal-date {
  background: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-label-primary-foreground, #fff);
  font-weight: 600;
}
.dsh-plan-cal-chip {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  padding: 2px 6px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  color: var(--dsw-alias-label-primary);
  font-size: 11.5px;
  line-height: 17px;
  cursor: pointer;
  user-select: none;
}
@media (hover: hover) {
  .dsh-plan-cal-chip:hover {
    outline: 1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 40%, transparent);
  }
}
.dsh-plan-cal-chip-q1 {
  color: var(--plan-q1);
}
.dsh-plan-cal-chip-q1 .dsh-plan-cal-dot { background: var(--plan-q1); }
.dsh-plan-cal-chip-q2 .dsh-plan-cal-dot { background: var(--plan-q2); }
.dsh-plan-cal-chip-q3 .dsh-plan-cal-dot { background: var(--plan-q3); }
.dsh-plan-cal-chip-q4 .dsh-plan-cal-dot { background: var(--plan-q4); }
.dsh-plan-cal-dot {
  flex: none;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--dsw-alias-state-error-primary);
}
.dsh-plan-cal-pin {
  flex: none;
  display: inline-flex;
  color: var(--dsw-alias-brand-primary);
}
.dsh-plan-cal-chip-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsh-plan-cal-more {
  border: 0;
  padding: 1px 6px;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 11px;
  line-height: 16px;
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
}
@media (hover: hover) {
  .dsh-plan-cal-more:hover { color: var(--dsw-alias-label-primary); }
}
.dsh-plan-cal-tray {
  margin-top: 14px;
  padding: 8px 10px 10px;
  border-radius: 12px;
  border: 1px dashed var(--dsw-alias-border-l2);
}
.dsh-plan-cal-tray-over {
  border-color: var(--dsw-alias-brand-primary);
  border-style: solid;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 6%, transparent);
}
.dsh-plan-cal-tray .dsh-plan-group { margin: 0 0 6px; }
.dsh-plan-cal-tray-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.dsh-plan-import-area {
  width: 100%;
  min-height: 160px;
  padding: 8px 12px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  resize: vertical;
}
.dsh-plan-import-area:focus-visible {
  outline: none;
  border-color: var(--dsw-alias-brand-primary);
}
.dsh-plan-import-hint,
.dsh-plan-import-preview {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
}
.dsh-plan-import-hint { color: var(--dsw-alias-label-secondary); }
.dsh-plan-import-preview { color: var(--dsw-alias-brand-primary); font-weight: 500; }
.dsh-plan-import-pop {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  z-index: 50;
  width: min(460px, 92vw);
  padding: 14px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 14px;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  box-shadow: 0 8px 28px color-mix(in srgb, var(--dsw-alias-label-primary) 20%, transparent);
}
.dsh-plan-viewtoggle {
  flex: none;
  display: flex;
  align-self: center;
  padding: 2px;
  gap: 2px;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
}
.dsh-plan-vt {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
  white-space: nowrap;
}
.dsh-plan-vt svg { display: block; }
@media (hover: hover) {
  .dsh-plan-vt:hover { color: var(--dsw-alias-label-primary); }
}
.dsh-plan-vt.on {
  background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}
.dsh-plan-vt:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dsh-plan-inbox {
  margin-top: 12px;
  padding: 10px 12px 10px;
  border: 1.5px dashed color-mix(in srgb, var(--dsw-alias-label-primary) 28%, transparent);
  border-radius: 14px;
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 3%, transparent);
}
.dsh-plan-inbox-over {
  border-color: var(--dsw-alias-brand-primary);
  border-style: solid;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 6%, transparent);
}
.dsh-plan-inbox-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 2px 6px;
}
.dsh-plan-inbox-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 3px;
  background: var(--dsw-alias-label-secondary);
}
.dsh-plan-inbox-name { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary); }
.dsh-plan-inbox-hint { color: var(--dsw-alias-label-secondary); font-size: 12px; }
.dsh-plan-inbox-count { margin-left: auto; color: var(--dsw-alias-label-secondary); font-size: 12px; font-variant-numeric: tabular-nums; }
/* The inbox heading doubles as the fold's toggle: the count stays at the far
   end, with the chevron after it; "N more" replaces the drag hint while folded. */
.dsh-plan-inbox-toggle {
  width: 100%;
  border: 0;
  border-radius: 8px;
  background: transparent;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  user-select: none;
}
@media (hover: hover) {
  .dsh-plan-inbox-toggle:hover { background: color-mix(in srgb, var(--dsw-alias-label-primary) 5%, transparent); }
}
.dsh-plan-inbox-toggle:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 2px;
}
.dsh-plan-inbox-toggle svg { flex: none; transition: transform 0.15s ease; }
.dsh-plan-inbox-toggle[aria-expanded='true'] svg { transform: rotate(90deg); }
.dsh-plan-inbox-more { color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 500; }
.dsh-plan-inbox-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.dsh-plan-matrix {
  display: grid;
  grid-template-columns: 24px 1fr 1fr;
  grid-template-rows: 22px auto auto;
  gap: 6px;
  margin-top: 10px;
}
.dsh-plan-axis-x {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
}
.dsh-plan-axis-y {
  display: flex;
  align-items: center;
  justify-content: center;
  writing-mode: vertical-rl;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.12em;
}
.dsh-plan-quad {
  min-height: 120px;
  display: flex;
  flex-direction: column;
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  border-radius: 14px;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  overflow: hidden;
  transition: border-color 0.12s, background 0.12s;
}
.dsh-plan-quad-over {
  border-color: var(--quad-c, var(--dsw-alias-brand-primary));
  background: color-mix(in srgb, var(--quad-c, var(--dsw-alias-brand-primary)) 6%, transparent);
}
.dsh-plan-quad-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 12px;
  border-bottom: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
}
.dsh-plan-quad-dot { flex: none; width: 8px; height: 8px; border-radius: 3px; }
.dsh-plan-quad-name { flex: 1; min-width: 0; font-size: 13px; font-weight: 600; }
.dsh-plan-quad-hint { flex: none; color: var(--dsw-alias-label-secondary); font-size: 11px; }
.dsh-plan-quad-count { flex: none; color: var(--dsw-alias-label-secondary); font-size: 12px; font-variant-numeric: tabular-nums; }
.dsh-plan-quad-list {
  flex: 1;
  display: flex;
  flex-direction: column;
  padding: 4px 6px 6px;
  margin: 0;
  list-style: none;
}
.dsh-plan-quad-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 4px 8px;
  padding: 6px 6px;
  border-radius: 10px;
}
@media (hover: hover) {
  .dsh-plan-quad-row:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1)); }
}
.dsh-plan-quad-time {
  flex: none;
  margin-top: 3px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.dsh-plan-quad-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px 8px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  text-align: center;
}
.dsh-plan-quad-q1 { --quad-c: var(--plan-q1); }
.dsh-plan-quad-q2 { --quad-c: var(--plan-q2); }
.dsh-plan-quad-q3 { --quad-c: var(--plan-q3); }
.dsh-plan-quad-q4 { --quad-c: var(--plan-q4); }
.dsh-plan-quad { border-color: color-mix(in srgb, var(--quad-c) 30%, transparent); }
.dsh-plan-quad .dsh-plan-quad-dot { background: var(--quad-c); }
.dsh-plan-quad .dsh-plan-quad-name { color: var(--quad-c); }
.dsh-plan-empty {
  padding: 32px 8px;
  color: var(--dsw-alias-label-secondary);
  text-align: center;
}
.dsh-plan-empty p { margin: 0; }

/* ═══ Plan generator: goal bar, banner, wizard (GENERATOR-SPEC §6) ═══ */
.dsh-plan-page { --plan-soft: color-mix(in srgb, var(--dsw-alias-brand-primary) 9%, transparent); --plan-soft-line: color-mix(in srgb, var(--dsw-alias-brand-primary) 22%, transparent); }
.dsh-plan-btn {
  flex: none; height: 32px; padding: 0 14px; border: 0; border-radius: 10px;
  background: var(--dsw-alias-brand-primary); color: var(--dsw-alias-label-primary-foreground, #fff);
  font: inherit; font-size: 14px; font-weight: 500; display: inline-flex; align-items: center; gap: 6px;
  cursor: pointer; white-space: nowrap; transition: transform .12s ease, opacity .12s ease;
}
.dsh-plan-btn:hover { opacity: .88; }
.dsh-plan-btn:active { transform: scale(.97); }
.dsh-plan-btn:disabled { opacity: .5; cursor: default; transform: none; }
.dsh-plan-btn svg { flex: none; }
.dsh-plan-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.dsh-plan-gbtn {
  flex: none; height: 32px; padding: 0 12px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px;
  background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; font-size: 14px;
  display: inline-flex; align-items: center; gap: 6px; cursor: pointer; white-space: nowrap; transition: transform .12s ease, border-color .12s ease;
}
.dsh-plan-gbtn:hover { border-color: color-mix(in srgb, var(--dsw-alias-label-primary) 40%, transparent); }
.dsh-plan-gbtn:active { transform: scale(.97); }
.dsh-plan-gbtn:disabled { opacity: .5; cursor: default; }
.dsh-plan-gbtn-danger { color: var(--dsw-alias-state-error-primary); }
.dsh-plan-linkbtn {
  min-height: 24px; padding: 2px 0; border: 0; background: none; font: inherit; font-size: 14px;
  color: var(--dsw-alias-brand-primary); cursor: pointer; display: inline-flex; align-items: center; gap: 4px;
}
.dsh-plan-linkbtn:hover { text-decoration: underline; }
.dsh-plan-kbd { font-size: 12px; color: var(--dsw-alias-label-secondary); padding: 0 6px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 5px; line-height: 20px; }

/* Goal bar */
.dsh-plan-goal { margin: 6px 0 14px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 16px; background: var(--dsw-alias-bg-base); box-shadow: 0 4px 16px color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent); }
.dsh-plan-goal:focus-within { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, transparent); box-shadow: 0 0 0 3px var(--plan-soft); }
.dsh-plan-goal-row { display: flex; align-items: flex-start; gap: 12px; padding: 14px 14px 8px 16px; }
.dsh-plan-goal-icon { flex: none; width: 28px; height: 28px; border-radius: 9px; background: color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent); color: var(--dsw-alias-brand-primary); display: grid; place-items: center; }
.dsh-plan-goal-input { flex: 1; min-width: 0; border: 0; background: none; font: inherit; font-size: 16px; font-weight: 500; line-height: 24px; color: var(--dsw-alias-label-primary); padding: 2px 0; }
.dsh-plan-goal-input:focus { outline: none; }
.dsh-plan-goal-input::placeholder { color: var(--dsw-alias-label-secondary); font-weight: 400; }
.dsh-plan-goal-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 4px 12px 12px 56px; }
.dsh-plan-goal-hint { flex: 1; min-width: 0; font-size: 12px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsh-plan-goal-example { border: 0; background: none; padding: 0; font: inherit; font-size: 12px; color: var(--dsw-alias-brand-primary); cursor: pointer; }
.dsh-plan-goal-example:hover { text-decoration: underline; }
.dsh-plan-goal-foot-r { flex: none; display: flex; align-items: center; gap: 8px; }

/* Banner + stage rail */
.dsh-plan-banner { display: flex; align-items: center; gap: 14px; margin: 4px 0 14px; padding: 10px 12px 10px 14px; border-radius: 14px; background: var(--plan-soft); box-shadow: inset 0 0 0 1px var(--plan-soft-line); }
.dsh-plan-pulse { flex: none; width: 22px; height: 22px; border-radius: 50%; background: color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent); display: grid; place-items: center; }
.dsh-plan-pulse::before { content: ''; width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-brand-primary); animation: dsh-plan-pulse 1.4s ease-in-out infinite; }
@keyframes dsh-plan-pulse { 0%, 100% { transform: scale(.8); opacity: .6; } 50% { transform: scale(1.1); opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .dsh-plan-pulse::before { animation: none; } }
.dsh-plan-banner-main { flex: 1; min-width: 0; }
.dsh-plan-banner-title { font-size: 14px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dsh-plan-banner-note { margin-top: 4px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-banner-acts { flex: none; display: flex; align-items: center; gap: 10px; }
.dsh-plan-stages { display: flex; align-items: center; margin-top: 6px; font-size: 12px; color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.dsh-plan-stages .dsh-plan-stage { display: inline-flex; align-items: center; gap: 5px; }
.dsh-plan-stages .dsh-plan-stage + .dsh-plan-stage::before { content: ''; width: 14px; height: 1px; margin: 0 7px; background: var(--dsw-alias-border-l2); }
.dsh-plan-stage-dot { flex: none; width: 18px; height: 18px; border-radius: 50%; box-sizing: border-box; border: 1.5px solid color-mix(in srgb, var(--dsw-alias-label-primary) 30%, transparent); display: inline-grid; place-items: center; font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary); }
.dsh-plan-stage-done { color: var(--dsw-alias-label-primary); }
.dsh-plan-stage-done .dsh-plan-stage-dot { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); color: #fff; }
.dsh-plan-stage-cur { color: var(--dsw-alias-label-primary); font-weight: 500; }
.dsh-plan-stage-cur .dsh-plan-stage-dot { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 3px var(--plan-soft); }
.dsh-plan-stage-check { width: 9px; height: 5px; border-left: 2px solid #fff; border-bottom: 2px solid #fff; transform: rotate(-45deg) translateY(-1px); display: block; }
.dsh-plan-stages .dsh-plan-stage-dot { width: 14px; height: 14px; }

/* Wizard overlay. The overlay is the size container (an element cannot query
   itself, hence the inner wrapper that carries the flex direction), so the
   rail adapts to the panel's width rather than the window's: the panel may
   sit in a narrow sidebar. */
.dsh-plan-wiz { position: absolute; inset: 0; z-index: 30; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); container-type: inline-size; }
.dsh-plan-wiz-inner { display: flex; width: 100%; height: 100%; }
.dsh-plan-wiz-side { flex: none; width: 236px; box-sizing: border-box; padding: 26px 18px 24px 28px; border-right: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base)); display: flex; flex-direction: column; }
.dsh-plan-wiz-goal { margin: 6px 0 18px; font-size: 14px; line-height: 21px; font-weight: 500; }
.dsh-plan-wiz-steps { list-style: none; margin: 0; padding: 0; }
.dsh-plan-wiz-steps .dsh-plan-stage { position: relative; display: flex; align-items: flex-start; gap: 10px; padding: 0 0 18px; font-size: 14px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-wiz-steps .dsh-plan-stage::before { content: ''; position: absolute; left: 10px; top: 24px; bottom: 2px; width: 1.5px; background: var(--dsw-alias-border-l2); }
.dsh-plan-wiz-steps .dsh-plan-stage:last-child::before { display: none; }
.dsh-plan-wiz-steps .dsh-plan-stage-dot { width: 22px; height: 22px; background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base)); z-index: 1; }
.dsh-plan-stage-label small { display: block; margin-top: 1px; font-size: 12px; font-weight: 400; color: var(--dsw-alias-label-secondary); }
.dsh-plan-wiz-foot { margin-top: auto; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-wiz-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.dsh-plan-wiz-body { flex: 1; min-height: 0; padding: 26px 40px 20px; overflow: auto; }
.dsh-plan-wiz-bar { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 40px 14px; border-top: 1px solid var(--dsw-alias-border-l2); }
.dsh-plan-wiz-bar-l, .dsh-plan-wiz-bar-r { display: flex; align-items: center; gap: 10px; }
.dsh-plan-bar-hint { font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-wiz-step { max-width: 820px; }
.dsh-plan-wiz-step-center { max-width: 520px; margin: 40px auto; text-align: center; }
.dsh-plan-h2 { margin: 6px 0 0; font-size: 20px; line-height: 28px; font-weight: 600; letter-spacing: -.01em; text-wrap: balance; }
.dsh-plan-sub { margin: 6px 0 0; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-wiz-note { margin-top: 14px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-decide-after { margin-top: 2px; }
.dsh-plan-wiz-actions { display: flex; align-items: center; gap: 10px; margin-top: 18px; }
.dsh-plan-wiz-actions-end { justify-content: flex-end; }
.dsh-plan-written-icon { width: 48px; height: 48px; margin: 0 auto 14px; border-radius: 24px; background: var(--dsw-alias-brand-primary); display: grid; place-items: center; }
.dsh-plan-written-icon .dsh-plan-stage-check { width: 16px; height: 9px; border-width: 3px; }

/* Understand: the parsed fields as editable chips, aligned in a grid.
   Its own class names: .dsh-plan-field is the add form's column field and
   .dsh-plan-chip the plan card's tag badge. */
.dsh-plan-fieldchips { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 8px; margin-top: 16px; }
.dsh-plan-fieldchip { display: flex; align-items: center; gap: 8px; min-width: 0; min-height: 36px; padding: 6px 12px; border-radius: 10px; border: 1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, transparent); background: var(--plan-soft); font-size: 12px; color: var(--dsw-alias-label-secondary); cursor: text; transition: border-color .12s ease, box-shadow .12s ease; }
.dsh-plan-fieldchip:focus-within { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 70%, transparent); box-shadow: 0 0 0 3px var(--plan-soft); }
.dsh-plan-fieldchip-wide { grid-column: 1 / -1; }
.dsh-plan-fieldchip-label { flex: none; min-width: 4em; line-height: 22px; white-space: nowrap; }
.dsh-plan-fieldchip-input { flex: 1 1 0; min-width: 0; height: 24px; border: 0; background: none; font: inherit; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-primary); padding: 0; color-scheme: inherit; text-overflow: ellipsis; }
.dsh-plan-fieldchip-input:focus { outline: none; }
.dsh-plan-fieldchip-static { cursor: default; }
.dsh-plan-fieldchip-scope { flex: 1 1 0; min-width: 0; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* Research: facts */
.dsh-plan-facts { list-style: none; margin: 12px 0 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.dsh-plan-fact { display: flex; align-items: center; gap: 10px; padding: 8px 12px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; background: var(--dsw-alias-bg-base); font-size: 14px; }
.dsh-plan-fact-mark { flex: none; width: 18px; height: 18px; border-radius: 50%; display: grid; place-items: center; font-size: 12px; font-weight: 700; background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-label-secondary); }
.dsh-plan-fact-ok .dsh-plan-fact-mark { background: color-mix(in srgb, var(--plan-q4) 14%, transparent); color: var(--plan-q4); }
.dsh-plan-fact-warn .dsh-plan-fact-mark { background: color-mix(in srgb, var(--plan-q2) 16%, transparent); color: var(--plan-q2); }
.dsh-plan-manual { margin-top: 14px; padding: 12px 14px; border-radius: 12px; background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-interactive-bg-hover)); font-size: 14px; line-height: 22px; }
.dsh-plan-manual p { margin: 0 0 10px; }
.dsh-plan-manual p.dsh-plan-manual-reason { color: var(--plan-q2); }
/* Research: the generator's live activity (the host-written trail) */
.dsh-plan-live { display: flex; align-items: flex-start; gap: 10px; margin-top: 14px; padding: 10px 12px; border-radius: 12px; background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-interactive-bg-hover)); transition: box-shadow .2s ease; }
.dsh-plan-live-slow { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--plan-q2) 45%, transparent); }
.dsh-plan-live .dsh-plan-pulse { width: 18px; height: 18px; margin-top: 2px; }
.dsh-plan-live .dsh-plan-pulse::before { width: 6px; height: 6px; }
.dsh-plan-live-main { flex: 1; min-width: 0; }
.dsh-plan-live-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; font-size: 14px; line-height: 22px; }
.dsh-plan-live-label { display: flex; align-items: center; gap: 4px; min-width: 0; color: var(--dsw-alias-label-primary); }
.dsh-plan-live-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsh-plan-live-time { flex: none; font-size: 12px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.dsh-plan-live-state { flex: none; display: inline-block; width: 14px; text-align: center; font-size: 12px; font-weight: 700; color: var(--dsw-alias-label-secondary); }
.dsh-plan-live-state-run { color: var(--dsw-alias-brand-primary); animation: dsh-plan-spin 1.2s linear infinite; }
.dsh-plan-live-state-done { color: var(--plan-q4); }
.dsh-plan-live-state-error { color: var(--plan-q2); }
@keyframes dsh-plan-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .dsh-plan-live-state-run { animation: none; } }
.dsh-plan-trail { list-style: none; margin: 4px 0 0; padding: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-trail-row { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.dsh-plan-trail-row time { flex: none; font-variant-numeric: tabular-nums; }
.dsh-plan-trail-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsh-plan-research-hint { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 12px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-research-hint-warn { color: var(--plan-q2); }

/* Decide: questions */
.dsh-plan-audit { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 14px; }
.dsh-plan-audit-label { font-size: 12px; color: var(--dsw-alias-label-secondary); margin-right: 2px; }
.dsh-plan-fchip { display: inline-flex; align-items: center; height: 24px; padding: 0 8px; border-radius: 6px; background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-label-secondary); font-size: 12px; white-space: nowrap; font-variant-numeric: tabular-nums; }
.dsh-plan-fchip-ok { background: color-mix(in srgb, var(--plan-q4) 12%, transparent); color: var(--plan-q4); }
.dsh-plan-fchip-warn { background: color-mix(in srgb, var(--plan-q2) 14%, transparent); color: var(--plan-q2); }
.dsh-plan-q { margin-top: 12px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 14px; background: var(--dsw-alias-bg-base); }
.dsh-plan-q-head { display: flex; align-items: baseline; gap: 10px; padding: 14px 16px 4px; }
.dsh-plan-q-n { font-size: 12px; font-weight: 600; color: var(--dsw-alias-brand-primary); font-variant-numeric: tabular-nums; }
.dsh-plan-q-title { margin: 0; font-size: 16px; font-weight: 600; }
.dsh-plan-q-why { margin: 2px 0 6px 38px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-opts { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; padding: 6px 14px 14px; }
.dsh-plan-opt { position: relative; display: flex; align-items: flex-start; gap: 10px; padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; cursor: pointer; transition: border-color .12s ease, background .12s ease; }
.dsh-plan-opt:hover { border-color: color-mix(in srgb, var(--dsw-alias-label-primary) 36%, transparent); }
.dsh-plan-opt input { position: absolute; opacity: 0; pointer-events: none; }
.dsh-plan-opt:focus-within { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.dsh-plan-radio { flex: none; width: 16px; height: 16px; margin-top: 2px; border-radius: 50%; border: 1.5px solid color-mix(in srgb, var(--dsw-alias-label-primary) 36%, transparent); box-sizing: border-box; display: grid; place-items: center; }
.dsh-plan-radio::before { content: ''; width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-brand-primary); transform: scale(0); transition: transform .14s ease; }
.dsh-plan-opt-on { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, transparent); background: var(--plan-soft); }
.dsh-plan-opt-on .dsh-plan-radio { border-color: var(--dsw-alias-brand-primary); }
.dsh-plan-opt-on .dsh-plan-radio::before { transform: scale(1); }
.dsh-plan-opt-body { min-width: 0; }
.dsh-plan-opt-label { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 14px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.dsh-plan-opt-detail { display: block; margin-top: 2px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); font-weight: 400; }
.dsh-plan-tag { display: inline-block; font-size: 12px; font-weight: 500; line-height: 18px; padding: 0 6px; border-radius: 4px; background: color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent); color: var(--dsw-alias-brand-primary); white-space: nowrap; }
.dsh-plan-tag-muted { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-label-secondary); }

/* Preview: outline + side boxes */
.dsh-plan-two { display: grid; grid-template-columns: minmax(0, 1fr) 260px; gap: 24px; align-items: start; margin-top: 4px; }
.dsh-plan-day { display: flex; align-items: center; gap: 10px; padding: 12px 6px 6px; font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.dsh-plan-day b { color: var(--dsw-alias-label-primary); font-weight: 600; }
.dsh-plan-day-line { flex: 1; height: 1px; background: var(--dsw-alias-border-l2); }
.dsh-plan-steps { list-style: none; margin: 0; padding: 0; border: 1px solid var(--dsw-alias-border-l2); border-radius: 14px; background: var(--dsw-alias-bg-base); overflow: hidden; }
.dsh-plan-step { display: flex; align-items: center; gap: 8px; padding: 6px 12px 6px 8px; border-top: 1px solid var(--dsw-alias-border-l2); font-size: 14px; }
.dsh-plan-step:first-child { border-top: 0; }
.dsh-plan-step:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1)); }
.dsh-plan-step-off .dsh-plan-step-text { color: var(--dsw-alias-label-secondary); text-decoration: line-through; }
.dsh-plan-grip { flex: none; width: 16px; color: var(--dsw-alias-label-secondary); opacity: .6; cursor: grab; user-select: none; }
.dsh-plan-step:hover .dsh-plan-grip { opacity: 1; }
.dsh-plan-pdot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-label-secondary); }
.dsh-plan-pdot-q1 { background: var(--plan-q1); }
.dsh-plan-pdot-q2 { background: var(--plan-q2); }
.dsh-plan-pdot-q3 { background: var(--plan-q3); }
.dsh-plan-pdot-q4 { background: var(--plan-q4); }
.dsh-plan-step-text { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: flex; align-items: center; gap: 8px; }
.dsh-plan-step-when { flex: none; border: 0; background: none; padding: 2px 4px; border-radius: 6px; font: inherit; font-size: 12px; color: var(--dsw-alias-label-secondary); cursor: pointer; font-variant-numeric: tabular-nums; }
.dsh-plan-step-when:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-brand-primary); }
.dsh-plan-step-note { flex: none; max-width: 220px; font-size: 12px; color: var(--dsw-alias-label-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dsh-plan-blockedit { display: flex; align-items: center; gap: 10px; margin-top: 10px; padding: 10px 12px; border-radius: 12px; background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-interactive-bg-hover)); font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-blockedit label { display: flex; align-items: center; gap: 6px; }
.dsh-plan-blockedit input { font: inherit; font-size: 12px; color: var(--dsw-alias-label-primary); }
.dsh-plan-side { display: flex; flex-direction: column; gap: 10px; }
.dsh-plan-box { border: 1px solid var(--dsw-alias-border-l2); border-radius: 14px; background: var(--dsw-alias-bg-base); padding: 12px 14px 10px; }
.dsh-plan-box-title { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary); }
.dsh-plan-box ul { list-style: none; margin: 0; padding: 0; }
.dsh-plan-box li { display: flex; align-items: flex-start; gap: 8px; padding: 5px 0; font-size: 12px; line-height: 18px; }
.dsh-plan-box li + li { border-top: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent); }
.dsh-plan-box li i { font-style: normal; color: var(--dsw-alias-label-secondary); }
.dsh-plan-risk-mark { flex: none; width: 16px; height: 16px; border-radius: 50%; display: grid; place-items: center; font-size: 11px; font-weight: 700; background: color-mix(in srgb, var(--plan-q2) 16%, transparent); color: var(--plan-q2); }
.dsh-plan-dod-mark { flex: none; width: 14px; height: 14px; margin-top: 2px; border-radius: 4px; border: 1.5px solid color-mix(in srgb, var(--dsw-alias-label-primary) 30%, transparent); box-sizing: border-box; }
@media (max-width: 900px) {
  .dsh-plan-two { grid-template-columns: minmax(0, 1fr); }
  .dsh-plan-wiz-side { width: 200px; padding-left: 20px; }
  .dsh-plan-wiz-body { padding: 20px 24px; }
  .dsh-plan-wiz-bar { padding: 12px 24px; }
  .dsh-plan-opts { grid-template-columns: 1fr; }
}
/* The same fallbacks keyed to the panel's width, not the window's. */
@container (max-width: 899px) {
  .dsh-plan-two { grid-template-columns: minmax(0, 1fr); }
  .dsh-plan-opts { grid-template-columns: 1fr; }
}
/* A narrow panel: the rail becomes a strip above the step, so the step keeps its width. */
@container (max-width: 719px) {
  .dsh-plan-wiz-inner { flex-direction: column; }
  .dsh-plan-wiz-side { width: auto; padding: 16px 20px 12px; border-right: 0; border-bottom: 1px solid var(--dsw-alias-border-l2); }
  .dsh-plan-wiz-goal { margin: 4px 0 12px; font-size: 13px; line-height: 20px; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
  .dsh-plan-wiz-steps { display: flex; align-items: center; justify-content: space-between; gap: 4px; }
  .dsh-plan-wiz-steps .dsh-plan-stage { flex: 0 1 auto; min-width: 0; align-items: center; gap: 5px; padding: 0; font-size: 12px; }
  .dsh-plan-wiz-steps .dsh-plan-stage::before { display: none; }
  .dsh-plan-wiz-steps .dsh-plan-stage-dot { width: 16px; height: 16px; }
  .dsh-plan-stage-label { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .dsh-plan-stage-label small { display: none; }
  .dsh-plan-wiz-foot { display: none; }
  .dsh-plan-wiz-body { padding: 20px 20px 16px; }
  .dsh-plan-wiz-bar { padding: 12px 20px 14px; }
}

/* ── The Stats tab (schema v12): KPI strip, trend bars, heatmap, streak, quadrants, groups, plan health, insights ── */
.dsh-plan-page { --plan-st-ok: light-dark(#17732f, #6fd67f); --plan-st-warn: light-dark(#7d5300, #f0c64a); --plan-st-track: color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent); }
.dsh-plan-st { display: flex; flex-direction: column; gap: 10px; padding-top: 4px; font-variant-numeric: tabular-nums; }
.dsh-plan-st-muted { color: var(--dsw-alias-label-secondary); }
.dsh-plan-link { min-height: 24px; padding: 2px 0; border: 0; background: none; font: inherit; font-size: 14px; color: var(--dsw-alias-brand-primary); cursor: pointer; display: inline-flex; align-items: center; gap: 4px; }
.dsh-plan-link:hover { text-decoration: underline; }
.dsh-plan-st-range { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 6px; }
.dsh-plan-st-range-title { font-size: 16px; font-weight: 600; letter-spacing: -0.01em; }
.dsh-plan-st-range-title small { margin-left: 8px; font-size: 12px; font-weight: 400; color: var(--dsw-alias-label-secondary); }
.dsh-plan-st-range-nav { display: flex; align-items: center; gap: 6px; }
.dsh-plan-st-range-nav .dsh-plan-ghostbtn { width: 28px; height: 28px; padding: 0; justify-content: center; }
.dsh-plan-st-range-nav .dsh-plan-ghostbtn:disabled { opacity: .4; cursor: default; }
.dsh-plan-st-seg { display: inline-flex; padding: 2px; border-radius: 10px; background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1)); }
.dsh-plan-st-seg-btn { height: 24px; padding: 0 10px; border: 0; border-radius: 8px; background: transparent; font: inherit; font-size: 13px; color: var(--dsw-alias-label-secondary); cursor: pointer; }
.dsh-plan-st-seg-btn:hover { color: var(--dsw-alias-label-primary); }
.dsh-plan-st-seg-on { background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-weight: 500; box-shadow: 0 1px 2px color-mix(in srgb, var(--dsw-alias-label-primary) 10%, transparent); }
.dsh-plan-st-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2); border-radius: 16px; background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base)); overflow: hidden; }
.dsh-plan-st-kpi { min-width: 0; padding: 12px 16px 11px; }
.dsh-plan-st-kpi + .dsh-plan-st-kpi { border-left: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2); }
.dsh-plan-st-kpi-label { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--dsw-alias-label-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dsh-plan-st-hint { display: inline-grid; place-items: center; width: 14px; height: 14px; border-radius: 50%; font-size: 10px; font-weight: 600; background: var(--plan-st-track); color: var(--dsw-alias-label-secondary); cursor: help; flex: none; }
.dsh-plan-st-kpi-value { display: flex; align-items: baseline; gap: 4px; margin-top: 4px; font-size: 28px; line-height: 32px; font-weight: 600; letter-spacing: -0.02em; }
.dsh-plan-st-kpi-value small { font-size: 14px; font-weight: 500; color: var(--dsw-alias-label-secondary); letter-spacing: 0; }
.dsh-plan-st-kpi-delta { margin-top: 4px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
/* Each row stretches to the taller column: the chart card grows with the
   streak + quadrants stack beside it instead of leaving a band under it. */
.dsh-plan-st-two { display: grid; grid-template-columns: minmax(0, 1fr) 268px; gap: 10px; align-items: stretch; }
.dsh-plan-st-chart-card { display: flex; flex-direction: column; }
.dsh-plan-st-chart-card .dsh-plan-st-chart { flex: 1 1 auto; min-height: 0; }
.dsh-plan-st-chart-card .dsh-plan-st-foot { margin-top: auto; }
/* A column of stacked cards in one grid cell; the card marked -grow takes the
   height the neighbouring column leaves over, so no blank forms under a chart. */
.dsh-plan-st-col { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.dsh-plan-st-col > .dsh-plan-card { margin-bottom: 0; }
.dsh-plan-st-col > .dsh-plan-st-col-grow { flex: 1 1 auto; }
.dsh-plan-st-months-card { display: flex; flex-direction: column; }
.dsh-plan-st-months-card .dsh-plan-st-months { flex: 1 1 auto; height: auto; min-height: 150px; }
.dsh-plan-st-months-card .dsh-plan-st-foot { margin-top: auto; }
.dsh-plan-st-side { display: flex; flex-direction: column; }
.dsh-plan-st-side > .dsh-plan-card:last-child { flex: 1 1 auto; }
.dsh-plan-st-side .dsh-plan-card { margin-bottom: 0; }
.dsh-plan-st-side .dsh-plan-card + .dsh-plan-card { margin-top: 10px; }
.dsh-plan-st-card { padding: 12px 14px 12px; }
.dsh-plan-st-card-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.dsh-plan-st-card-title { font-size: 14px; font-weight: 600; }
.dsh-plan-st-card-title small { margin-left: 8px; font-size: 12px; font-weight: 400; color: var(--dsw-alias-label-secondary); }
.dsh-plan-st-legend { display: flex; align-items: center; gap: 12px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-st-legend i { display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 5px; }
.dsh-plan-st-legend i.dsh-plan-st-legend-ontime { background: var(--plan-accent); }
.dsh-plan-st-legend i.dsh-plan-st-legend-late { background: color-mix(in srgb, var(--plan-accent) 45%, var(--dsw-alias-bg-base)); }
.dsh-plan-st-chart { display: block; width: 100%; height: auto; margin-top: 6px; }
.dsh-plan-st-chart text { fill: var(--dsw-alias-label-secondary); font-size: 11px; font-variant-numeric: tabular-nums; }
.dsh-plan-st-chart .dsh-plan-st-val { fill: var(--dsw-alias-label-primary); font-weight: 600; }
.dsh-plan-st-chart .dsh-plan-st-today-label { fill: var(--dsw-alias-label-primary); font-weight: 600; }
.dsh-plan-st-axis { stroke: var(--dsw-alias-border-l2); stroke-width: 1; }
.dsh-plan-st-axis-dashed { stroke-dasharray: 2 4; }
.dsh-plan-st-avg { stroke: var(--dsw-alias-label-secondary); stroke-width: 1; stroke-dasharray: 4 4; opacity: .7; }
.dsh-plan-st-bar { fill: var(--plan-accent); }
.dsh-plan-st-bar-late { fill: color-mix(in srgb, var(--plan-accent) 45%, var(--dsw-alias-bg-base)); }
.dsh-plan-st-bar-future { fill: var(--plan-st-track); }
.dsh-plan-st-today { fill: var(--plan-st-track); stroke: var(--plan-accent); stroke-width: 1.5; stroke-dasharray: 3 3; }
.dsh-plan-st-hit { fill: transparent; }
.dsh-plan-st-hit:hover { fill: color-mix(in srgb, var(--dsw-alias-label-primary) 5%, transparent); }
.dsh-plan-st-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 8px; font-size: 12px; line-height: 18px; }
.dsh-plan-st-days { display: grid; grid-template-columns: repeat(7, 1fr); gap: 6px; margin-top: 12px; }
.dsh-plan-st-day { display: flex; flex-direction: column; align-items: center; gap: 5px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-st-day i { width: 26px; height: 26px; border-radius: 50%; box-sizing: border-box; border: 1.5px solid color-mix(in srgb, var(--dsw-alias-label-primary) 18%, transparent); display: grid; place-items: center; font-style: normal; font-size: 12px; font-weight: 600; }
.dsh-plan-st-day-done i { background: var(--plan-accent); border-color: var(--plan-accent); color: light-dark(#fff, #0f1115); }
.dsh-plan-st-day-rest i { border-style: dashed; }
.dsh-plan-st-day-rest i::before { content: ''; width: 4px; height: 4px; border-radius: 50%; background: var(--dsw-alias-label-secondary); }
.dsh-plan-st-day-today i { box-shadow: 0 0 0 3px color-mix(in srgb, var(--plan-accent) 14%, transparent); border-color: var(--plan-accent); }
.dsh-plan-st-day-done span { color: var(--dsw-alias-label-primary); }
.dsh-plan-st-streak-foot { display: flex; justify-content: space-between; margin-top: 12px; padding-top: 10px; border-top: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2); font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-st-quad { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-top: 10px; }
.dsh-plan-st-q { padding: 9px 11px 8px; border-radius: 10px; background: var(--plan-st-track); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent); }
.dsh-plan-st-q-q1 { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--plan-q1) 40%, transparent); }
.dsh-plan-st-q-q2 { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--plan-q2) 45%, transparent); }
.dsh-plan-st-q-q3 { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--plan-q3) 40%, transparent); }
.dsh-plan-st-q-q4 { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--plan-q4) 40%, transparent); }
.dsh-plan-st-q-top { display: flex; align-items: center; justify-content: space-between; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-st-q-top b { font-weight: 600; color: var(--dsw-alias-label-primary); }
.dsh-plan-st-q-n { margin-top: 2px; font-size: 16px; line-height: 22px; font-weight: 600; }
.dsh-plan-st-q-bar { height: 4px; margin-top: 6px; border-radius: 2px; background: color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent); overflow: hidden; }
.dsh-plan-st-q-bar i { display: block; height: 100%; border-radius: 2px; background: var(--dsw-alias-label-secondary); }
.dsh-plan-st-q-q1 .dsh-plan-st-q-bar i { background: var(--plan-q1); }
.dsh-plan-st-q-q2 .dsh-plan-st-q-bar i { background: var(--plan-q2); }
.dsh-plan-st-q-q3 .dsh-plan-st-q-bar i { background: var(--plan-q3); }
.dsh-plan-st-q-q4 .dsh-plan-st-q-bar i { background: var(--plan-q4); }
.dsh-plan-st-quad-note { margin-top: 10px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-st-hbars { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
.dsh-plan-st-hbar { display: grid; grid-template-columns: 112px minmax(0, 1fr) 68px; align-items: center; gap: 10px; font-size: 14px; }
.dsh-plan-st-hbar-label { min-height: 24px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: inline-flex; align-items: center; text-align: left; padding: 0; }
.dsh-plan-st-hbar-link { border: 0; background: none; font: inherit; color: inherit; cursor: pointer; }
.dsh-plan-st-hbar-link:hover { color: var(--dsw-alias-brand-primary); }
.dsh-plan-st-hbar-track { height: 8px; border-radius: 4px; background: var(--plan-st-track); overflow: hidden; }
.dsh-plan-st-hbar-track i { display: block; height: 100%; border-radius: 4px; background: var(--plan-accent); }
.dsh-plan-st-hbar:nth-child(2) .dsh-plan-st-hbar-track i { background: color-mix(in srgb, var(--plan-accent) 70%, var(--dsw-alias-bg-base)); }
.dsh-plan-st-hbar:nth-child(3) .dsh-plan-st-hbar-track i { background: color-mix(in srgb, var(--plan-accent) 50%, var(--dsw-alias-bg-base)); }
.dsh-plan-st-hbar:nth-child(4) .dsh-plan-st-hbar-track i { background: color-mix(in srgb, var(--plan-accent) 34%, var(--dsw-alias-bg-base)); }
.dsh-plan-st-hbar:nth-child(5) .dsh-plan-st-hbar-track i { background: color-mix(in srgb, var(--plan-accent) 22%, var(--dsw-alias-bg-base)); }
.dsh-plan-st-hbar-n { text-align: right; white-space: nowrap; color: var(--dsw-alias-label-secondary); }
.dsh-plan-st-hbar-n b { color: var(--dsw-alias-label-primary); font-weight: 500; }
.dsh-plan-st-hours { display: grid; grid-template-columns: repeat(9, 1fr); gap: 6px; align-items: end; height: 92px; margin-top: 8px; }
.dsh-plan-st-hour { display: flex; flex-direction: column; justify-content: flex-end; align-items: center; gap: 4px; height: 100%; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-st-hour i { display: block; width: 100%; max-width: 26px; border-radius: 4px; background: var(--plan-accent); opacity: .35; }
.dsh-plan-st-hour-peak i { opacity: 1; }
.dsh-plan-st-cal { display: grid; grid-template-columns: repeat(7, 1fr); gap: 6px; margin-top: 8px; }
.dsh-plan-st-cal-dow { text-align: center; font-size: 12px; color: var(--dsw-alias-label-secondary); padding-bottom: 2px; }
.dsh-plan-st-cal-cell { aspect-ratio: 1 / .82; border-radius: 8px; background: var(--plan-st-track); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1px; }
.dsh-plan-st-cal-l1 { background: color-mix(in srgb, var(--plan-accent) 28%, var(--dsw-alias-bg-base)); }
.dsh-plan-st-cal-l2 { background: color-mix(in srgb, var(--plan-accent) 52%, var(--dsw-alias-bg-base)); }
.dsh-plan-st-cal-l3 { background: color-mix(in srgb, var(--plan-accent) 76%, var(--dsw-alias-bg-base)); }
.dsh-plan-st-cal-l4 { background: light-dark(#2f5cc4, var(--plan-accent)); }
.dsh-plan-st-cal-l4 .dsh-plan-st-cal-d, .dsh-plan-st-cal-l4 .dsh-plan-st-cal-n { color: light-dark(#fff, #0f1115); }
.dsh-plan-st-cal-l1 .dsh-plan-st-cal-d, .dsh-plan-st-cal-l2 .dsh-plan-st-cal-d, .dsh-plan-st-cal-l3 .dsh-plan-st-cal-d { color: var(--dsw-alias-label-primary); }
.dsh-plan-st-cal-today { box-shadow: 0 0 0 2px var(--plan-accent); }
.dsh-plan-st-cal-future { opacity: .55; }
.dsh-plan-st-cal-out { opacity: 0; }
.dsh-plan-st-cal-rest { background: repeating-linear-gradient(135deg, transparent 0 4px, color-mix(in srgb, var(--dsw-alias-label-primary) 14%, transparent) 4px 5px); }
.dsh-plan-st-cal-d { font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-st-cal-n { font-size: 14px; font-weight: 600; }
/* The heatmap's own "less → more" legend, under its own class so the grey track rule cannot reach the trend legend. */
.dsh-plan-st-hlegend { display: flex; align-items: center; gap: 4px; margin-top: 10px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-st-hlegend i { width: 11px; height: 11px; border-radius: 3px; background: var(--plan-st-track); }
.dsh-plan-st-hlegend i.dsh-plan-st-cal-l1 { background: color-mix(in srgb, var(--plan-accent) 28%, var(--dsw-alias-bg-base)); }
.dsh-plan-st-hlegend i.dsh-plan-st-cal-l2 { background: color-mix(in srgb, var(--plan-accent) 52%, var(--dsw-alias-bg-base)); }
.dsh-plan-st-hlegend i.dsh-plan-st-cal-l3 { background: color-mix(in srgb, var(--plan-accent) 76%, var(--dsw-alias-bg-base)); }
.dsh-plan-st-hlegend i.dsh-plan-st-cal-l4 { background: light-dark(#2f5cc4, var(--plan-accent)); }
.dsh-plan-st-hlegend-right { margin-left: auto; }
.dsh-plan-st-plans { display: flex; flex-direction: column; margin-top: 4px; }
.dsh-plan-st-plan { display: grid; grid-template-columns: minmax(0, 1fr) 150px 112px; align-items: center; gap: 14px; padding: 10px 0; }
.dsh-plan-st-plan + .dsh-plan-st-plan { border-top: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2); }
.dsh-plan-st-plan-title { display: block; max-width: 100%; padding: 0; border: 0; background: none; font: inherit; font-size: 14px; font-weight: 500; color: var(--dsw-alias-label-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-align: left; cursor: pointer; }
.dsh-plan-st-plan-title:hover { color: var(--dsw-alias-brand-primary); }
.dsh-plan-st-plan-meta { margin-top: 2px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-st-plan-progress-label { display: flex; justify-content: space-between; margin-bottom: 5px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-st-plan-progress-label b { color: var(--dsw-alias-label-primary); font-weight: 500; }
.dsh-plan-st-progress { position: relative; height: 6px; border-radius: 3px; background: var(--plan-st-track); overflow: hidden; }
.dsh-plan-st-progress i { display: block; height: 100%; border-radius: 3px; background: var(--plan-accent); }
.dsh-plan-st-progress i.dsh-plan-st-progress-ahead { background: var(--plan-st-ok); }
.dsh-plan-st-progress i.dsh-plan-st-progress-behind { background: light-dark(#9a6700, #e3b341); }
.dsh-plan-st-progress-pace { position: absolute; top: -3px; bottom: -3px; width: 2px; margin-left: -1px; border-radius: 1px; background: var(--dsw-alias-label-primary); opacity: .7; }
.dsh-plan-st-plan-eta { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); text-align: right; }
.dsh-plan-st-plan-eta-warn { color: var(--plan-st-warn); }
.dsh-plan-st-plan-eta-ok { color: var(--plan-st-ok); }
.dsh-plan-st-insights { padding: 0; }
.dsh-plan-st-insight { display: flex; align-items: flex-start; gap: 12px; padding: 12px 14px; }
.dsh-plan-st-insight + .dsh-plan-st-insight { border-top: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2); }
.dsh-plan-st-insight-kind { flex: none; width: 36px; padding-top: 2px; font-size: 12px; color: var(--dsw-alias-label-secondary); letter-spacing: .04em; }
.dsh-plan-st-insight-body { flex: 1; min-width: 0; font-size: 14px; line-height: 21px; }
.dsh-plan-st-insight-acts { display: inline-flex; gap: 10px; margin-left: 6px; }
.dsh-plan-st-insight-body .dsh-plan-link { margin-left: 6px; font-size: 14px; }
.dsh-plan-st-empty { padding: 28px 24px; text-align: center; }
.dsh-plan-st-empty h3 { margin: 0; font-size: 16px; font-weight: 600; }
.dsh-plan-st-empty p { margin: 8px 0 0; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-st-empty .dsh-plan-btn { margin-top: 14px; }
.dsh-plan-st-method { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 0 2px 8px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.dsh-plan-st-method .dsh-plan-link { font-size: 12px; }
/* The method dialog: what every number on the tab counts. A dimmed fixed
   backdrop like the new-todo dialog, with an opaque card on top. */
.dsh-plan-st-method-overlay { position: fixed; inset: 0; z-index: 70; display: flex; align-items: flex-start; justify-content: center; padding: 72px 24px 24px; box-sizing: border-box; background: color-mix(in srgb, var(--dsw-alias-label-primary) 32%, transparent); }
.dsh-plan-st-method-card { width: 560px; max-width: 100%; max-height: 100%; overflow: auto; box-sizing: border-box; padding: 18px 20px 16px; border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2); border-radius: 16px; background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base)); box-shadow: 0 12px 40px color-mix(in srgb, var(--dsw-alias-label-primary) 28%, transparent); color: var(--dsw-alias-label-primary); }
.dsh-plan-st-method-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.dsh-plan-st-method-title { margin: 0; font-size: 16px; line-height: 24px; font-weight: 600; }
.dsh-plan-st-method-list { margin: 10px 0 0; padding: 0; list-style: none; }
.dsh-plan-st-method-list li { display: grid; grid-template-columns: 104px minmax(0, 1fr); gap: 12px; padding: 10px 0; border-top: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2); font-size: 14px; line-height: 21px; }
.dsh-plan-st-method-list li:first-child { border-top: 0; }
.dsh-plan-st-method-list b { font-weight: 600; }
.dsh-plan-st-method-list span { color: var(--dsw-alias-label-secondary); }
.dsh-plan-st-method-foot { margin-top: 6px; padding-top: 10px; border-top: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2); font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
@media (max-width: 760px) { .dsh-plan-st-method-list li { grid-template-columns: minmax(0, 1fr); gap: 2px; } }
.dsh-plan-stats { padding: 2px 0; border: 0; background: none; font: inherit; text-align: left; cursor: pointer; }
.dsh-plan-stats:hover { color: var(--dsw-alias-brand-primary); }
/* The year view's 53-week grid (GitHub-style) and the monthly bars. The five
   levels are the contrast-checked accent ramp; the first two are deliberately
   light, so the text fallbacks (tooltip, summary, aria) carry the quantity. */
.dsh-plan-sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
.dsh-plan-st-heat-card { padding-bottom: 12px; }
.dsh-plan-st-heat-hint { max-width: 46%; font-size: 12px; line-height: 18px; text-align: right; }
.dsh-plan-st-heatwrap { overflow-x: auto; padding-bottom: 2px; }
.dsh-plan-st-heatbox { position: relative; box-sizing: content-box; padding-left: 18px; width: max-content; }
.dsh-plan-st-heat-months { position: relative; height: 16px; margin-left: -18px; }
.dsh-plan-st-heat-month { position: absolute; top: 0; height: 16px; padding: 0; border: 0; background: none; font: inherit; font-size: 12px; line-height: 16px; color: var(--dsw-alias-label-secondary); cursor: pointer; white-space: nowrap; }
.dsh-plan-st-heat-month:hover { color: var(--dsw-alias-brand-primary); text-decoration: underline; }
.dsh-plan-st-heat-wd { position: absolute; left: 0; top: 20px; width: 18px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-st-heat-wd span { position: absolute; left: 0; display: block; width: 12px; line-height: 10px; }
.dsh-plan-st-heat { display: grid; grid-auto-flow: column; grid-template-rows: repeat(7, 10px); grid-auto-columns: 10px; gap: 3px; width: max-content; margin-top: 4px; }
.dsh-plan-st-heat-cell { display: block; width: 10px; height: 10px; box-sizing: border-box; border-radius: 2px; background: light-dark(#eef1f6, #1b2130); box-shadow: inset 0 0 0 .5px color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent); padding: 0; }
.dsh-plan-st-heat-cell.dsh-plan-st-heat-l1 { background: light-dark(#c9dbfb, #1f3a66); }
.dsh-plan-st-heat-cell.dsh-plan-st-heat-l2 { background: light-dark(#8fb3f5, #2a5aa8); }
.dsh-plan-st-heat-cell.dsh-plan-st-heat-l3 { background: light-dark(#4176e6, #4176e6); }
.dsh-plan-st-heat-cell.dsh-plan-st-heat-l4 { background: light-dark(#2a56b8, #7aaaff); }
.dsh-plan-st-heat-cell.dsh-plan-st-heat-today { outline: 1.5px solid var(--dsw-alias-label-primary); outline-offset: 1px; }
.dsh-plan-st-heat-cell.dsh-plan-st-heat-norecord { background: repeating-linear-gradient(135deg, transparent 0 2px, color-mix(in srgb, var(--dsw-alias-label-primary) 14%, transparent) 2px 3px); box-shadow: none; }
.dsh-plan-st-heat-cell.dsh-plan-st-heat-future { opacity: .4; }
.dsh-plan-st-heat-cell:not(.dsh-plan-st-heat-future):not(.dsh-plan-st-heat-norecord) { cursor: pointer; }
.dsh-plan-st-heat-cell:not(.dsh-plan-st-heat-future):not(.dsh-plan-st-heat-norecord):hover,
.dsh-plan-st-heat-cell:not(.dsh-plan-st-heat-future):not(.dsh-plan-st-heat-norecord):focus-visible { outline: 1.5px solid var(--dsw-alias-label-primary); outline-offset: 1px; }
.dsh-plan-st-heat-out { visibility: hidden; }
.dsh-plan-st-heat-tip { position: absolute; z-index: 3; transform: translateX(-50%); max-width: 260px; padding: 6px 10px; border-radius: 8px; background: light-dark(#1f2328, #2c2c2f); color: light-dark(#fff, #f9fafb); font-size: 12px; line-height: 17px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; box-shadow: 0 6px 18px color-mix(in srgb, var(--dsw-alias-label-primary) 24%, transparent); pointer-events: auto; }
.dsh-plan-st-heat-tip::after { content: ''; position: absolute; left: 50%; bottom: -4px; width: 8px; height: 8px; background: inherit; transform: translateX(-50%) rotate(45deg); }
.dsh-plan-st-heat-tip-below::after { bottom: auto; top: -4px; }
.dsh-plan-st-heat-tip-list { margin-top: 2px; color: light-dark(#d0d7de, #c9d1d9); max-width: 240px; overflow: hidden; text-overflow: ellipsis; }
.dsh-plan-st-heat-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 10px; font-size: 12px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.dsh-plan-st-heat-foot b { color: var(--dsw-alias-label-primary); font-weight: 600; }
.dsh-plan-st-heat-legend { display: flex; align-items: center; gap: 3px; white-space: nowrap; }
.dsh-plan-st-heat-legend i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; background: light-dark(#eef1f6, #1b2130); box-shadow: inset 0 0 0 .5px color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent); }
.dsh-plan-st-heat-legend i.dsh-plan-st-heat-l1 { background: light-dark(#c9dbfb, #1f3a66); }
.dsh-plan-st-heat-legend i.dsh-plan-st-heat-l2 { background: light-dark(#8fb3f5, #2a5aa8); }
.dsh-plan-st-heat-legend i.dsh-plan-st-heat-l3 { background: light-dark(#4176e6, #4176e6); }
.dsh-plan-st-heat-legend i.dsh-plan-st-heat-l4 { background: light-dark(#2a56b8, #7aaaff); }
.dsh-plan-st-heat-legend-right { margin-left: 8px; }
/* Forced colors: level by dot size instead of color. */
@media (forced-colors: active) {
  .dsh-plan-st-heat-cell, .dsh-plan-st-heat-legend i { background: Canvas; box-shadow: inset 0 0 0 .5px GrayText; position: relative; }
  .dsh-plan-st-heat-cell::before, .dsh-plan-st-heat-legend i::before { content: ''; position: absolute; left: 50%; top: 50%; width: var(--heat-dot, 0); height: var(--heat-dot, 0); border-radius: 50%; background: CanvasText; transform: translate(-50%, -50%); }
  .dsh-plan-st-heat-l1 { --heat-dot: 2px; }
  .dsh-plan-st-heat-l2 { --heat-dot: 4px; }
  .dsh-plan-st-heat-l3 { --heat-dot: 6px; }
  .dsh-plan-st-heat-l4 { --heat-dot: 8px; }
  .dsh-plan-st-heat-norecord { background: repeating-linear-gradient(135deg, transparent 0 2px, GrayText 2px 3px); }
}
.dsh-plan-st-months { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: 8px; align-items: end; height: 150px; margin-top: 6px; }
.dsh-plan-st-month { display: flex; flex-direction: column; justify-content: flex-end; align-items: center; gap: 5px; height: 100%; font-size: 12px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.dsh-plan-st-month i { position: relative; display: block; width: 100%; max-width: 28px; min-height: 2px; border-radius: 4px 4px 0 0; background: var(--plan-accent); overflow: hidden; }
.dsh-plan-st-month i b.dsh-plan-st-month-late { position: absolute; left: 0; top: 0; width: 100%; background: color-mix(in srgb, var(--plan-accent) 45%, var(--dsw-alias-bg-base)); }
.dsh-plan-st-month-norecord i { background: repeating-linear-gradient(135deg, transparent 0 3px, color-mix(in srgb, var(--dsw-alias-label-primary) 14%, transparent) 3px 4px); }
.dsh-plan-st-month-n { font-weight: 600; color: var(--dsw-alias-label-primary); }
.dsh-plan-st-month-future { opacity: .45; }
.dsh-plan-st-year-days { grid-template-columns: repeat(3, 1fr); gap: 8px; }
.dsh-plan-st-year-cell i { width: auto; height: auto; padding: 2px 8px; border-radius: 8px; font-size: 14px; }
/* The weekly review sheet */
.dsh-plan-rv-overlay { position: absolute; inset: 0; z-index: 60; display: flex; align-items: flex-start; justify-content: center; padding: 88px 24px 24px; box-sizing: border-box; background: color-mix(in srgb, var(--dsw-alias-label-primary) 24%, transparent); }
.dsh-plan-rv { width: 600px; max-width: 100%; max-height: 100%; overflow: auto; border-radius: 20px; background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base)); box-shadow: 0 24px 64px color-mix(in srgb, var(--dsw-alias-label-primary) 24%, transparent), 0 0 0 1px var(--dsw-alias-border-l2); }
.dsh-plan-rv-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 22px 24px 0; }
.dsh-plan-rv-eyebrow { font-size: 12px; font-weight: 600; letter-spacing: .05em; color: var(--dsw-alias-label-secondary); }
.dsh-plan-rv-title { margin: 4px 0 0; font-size: 22px; line-height: 30px; font-weight: 600; letter-spacing: -0.01em; }
.dsh-plan-rv-head .dsh-plan-ghostbtn { width: 28px; height: 28px; padding: 0; justify-content: center; font-size: 18px; }
.dsh-plan-rv-body { padding: 14px 24px 8px; }
.dsh-plan-rv-recap { display: grid; grid-template-columns: repeat(3, 1fr); border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2); border-radius: 14px; overflow: hidden; }
.dsh-plan-rv-recap > div { padding: 12px 14px; }
.dsh-plan-rv-recap > div + div { border-left: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2); }
.dsh-plan-rv-n { font-size: 28px; line-height: 32px; font-weight: 600; letter-spacing: -0.02em; }
.dsh-plan-rv-n small { margin-left: 2px; font-size: 13px; font-weight: 400; color: var(--dsw-alias-label-secondary); letter-spacing: 0; }
.dsh-plan-rv-l { margin-top: 2px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-rv-d { margin-top: 3px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dsh-plan-rv-section { margin-top: 16px; }
.dsh-plan-rv-h { display: flex; align-items: center; gap: 6px; margin-bottom: 8px; font-size: 12px; font-weight: 600; letter-spacing: .04em; color: var(--dsw-alias-label-secondary); }
.dsh-plan-rv-h-ok::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--plan-st-ok); }
.dsh-plan-rv-h-warn::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: light-dark(#9a6700, #e3b341); }
.dsh-plan-rv-list { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 6px; font-size: 14px; line-height: 21px; }
.dsh-plan-rv-list li { display: flex; align-items: flex-start; gap: 10px; }
.dsh-plan-rv-list li::before { content: ''; flex: none; width: 6px; height: 6px; margin-top: 7px; border-radius: 50%; background: var(--plan-accent); }
.dsh-plan-rv-list li.dsh-plan-rv-ok::before { background: var(--plan-st-ok); }
.dsh-plan-rv-carry { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 8px; padding: 10px 12px; border-radius: 12px; background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1)); font-size: 14px; }
.dsh-plan-rv-carry-acts { display: inline-flex; align-items: center; gap: 10px; }
.dsh-plan-rv-carry-acts .dsh-plan-ghostbtn { height: 28px; }
.dsh-plan-rv-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 12px 24px 18px; }
.dsh-plan-rv-foot-r { display: flex; align-items: center; gap: 8px; }
@media (max-width: 760px) {
  .dsh-plan-st-two { grid-template-columns: minmax(0, 1fr); }
  .dsh-plan-st-kpis { grid-template-columns: 1fr 1fr; }
  .dsh-plan-st-kpi:nth-child(3) { border-left: 0; border-top: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2); }
  .dsh-plan-st-kpi:nth-child(4) { border-top: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2); }
  .dsh-plan-st-plan { grid-template-columns: minmax(0, 1fr) 120px; }
  .dsh-plan-st-plan-eta { display: none; }
  .dsh-plan-rv-recap { grid-template-columns: 1fr; }
  .dsh-plan-rv-recap > div + div { border-left: 0; border-top: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2); }
}
`;

    // ── Plan generator (the wizard; see GENERATOR-SPEC §6) ──

    /** The wizard's five stages, in order; a record's status names its stage. */
    const GEN_STAGES = ['parsing', 'researching', 'asking', 'preview', 'committed']
    /** Stage index per status; `drafting` takes the preview's slot as its "working" state. */
    const GEN_STAGE_OF = { parsing: 0, researching: 1, asking: 2, drafting: 3, preview: 3, committed: 4, failed: -1, cancelled: -1 }
    /** Statuses that still count as an unfinished generation. */
    const GEN_ACTIVE = ['parsing', 'researching', 'asking', 'drafting', 'preview']
    /** Daily budgets the Understand step offers, in minutes. */
    const GEN_BUDGETS = [120, 240, 360, 480, 600]
    /** Decision rounds a generation may run; mirrors MAX_ASK_ROUNDS in store.js (the tests keep them equal). */
    const GEN_MAX_ROUNDS = 3

    /** Sparkle glyph for the goal bar and the generate buttons. */
    function SparkGlyph(props) {
      const size = props !== undefined && props.size !== undefined ? props.size : 16
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': true,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
      },
        h('path', { d: 'M11 3l1.9 5.1L18 10l-5.1 1.9L11 17l-1.9-5.1L4 10l5.1-1.9z' }),
        h('path', { d: 'M19 14l.9 2.1L22 17l-2.1.9L19 20l-.9-2.1L16 17l2.1-.9z' }),
      );
    }

    /** Group a record's scheduled blocks by local day, earliest first. Pure. */
    function groupSchedule(record, edits) {
      if (record === null || typeof record !== 'object' || !Array.isArray(record.schedule) || record.draft === undefined) return []
      const removed = edits !== undefined && edits.removed !== undefined ? edits.removed : new Set()
      const byId = new Map(record.draft.steps.map((step) => [step.id, step]))
      const groups = new Map()
      for (const block of record.schedule) {
        const step = byId.get(block.id)
        if (step === undefined || removed.has(block.id)) continue
        const start = edits !== undefined && edits.time !== undefined && edits.time[block.id] !== undefined ? edits.time[block.id].start : block.start
        const due = edits !== undefined && edits.time !== undefined && edits.time[block.id] !== undefined ? edits.time[block.id].due : block.due
        const day = startOfDay(start)
        if (!groups.has(day)) groups.set(day, [])
        groups.get(day).push({ step, start, due })
      }
      return [...groups.entries()]
        .sort((left, right) => left[0] - right[0])
        .map(([day, blocks]) => ({ day, blocks: blocks.sort((left, right) => left.start - right.start) }))
    }

    /** Step count, day count, last due, and buffer days of a scheduled draft after local edits. Pure. */
    function draftSummary(record, edits) {
      if (record === null || typeof record !== 'object' || record.draft === undefined) return { steps: 0, days: 0 }
      const removed = edits !== undefined && edits.removed !== undefined ? edits.removed : new Set()
      const groups = groupSchedule(record, edits)
      let steps = 0
      let last = 0
      for (const group of groups) {
        for (const block of group.blocks) {
          steps += 1
          if (block.due > last) last = block.due
        }
      }
      const deadline = record.draft.deadline !== undefined ? record.draft.deadline
        : record.parsed !== undefined && record.parsed.deadline !== undefined ? record.parsed.deadline : undefined
      let bufferDays
      if (deadline !== undefined && last > 0) {
        bufferDays = Math.max(0, Math.round((startOfDay(deadline) - startOfDay(last)) / 86400000))
      }
      return { steps, days: groups.length, last, ...(bufferDays !== undefined ? { bufferDays } : {}), over: deadline !== undefined && last > deadline }
    }

    /** "6h" / "6.5h" for a daily budget in minutes. */
    function budgetHours(minutes) {
      const hours = minutes / 60
      return Number.isInteger(hours) ? String(hours) : hours.toFixed(1).replace(/\.0$/, '')
    }

    /** Seconds since `from`, re-rendered every second while `active` and the caller is mounted. */
    function useElapsed(from, active = true) {
      const [now, setNow] = React.useState(Date.now())
      React.useEffect(() => {
        if (!active) return undefined
        const timer = window.setInterval(() => { setNow(Date.now()); }, 1000)
        return () => { window.clearInterval(timer) }
      }, [active])
      const start = typeof from === 'number' && Number.isFinite(from) ? from : now
      return Math.max(0, Math.floor((now - start) / 1000))
    }

    /** "m:ss" for a duration in seconds. */
    function formatElapsed(seconds) {
      return Math.floor(seconds / 60) + ':' + pad2(seconds % 60)
    }

    /** "hh:mm:ss" on the wall clock for one activity entry. */
    function clockTime(at) {
      const date = new Date(typeof at === 'number' ? at : Date.now())
      return pad2(date.getHours()) + ':' + pad2(date.getMinutes()) + ':' + pad2(date.getSeconds())
    }

    /**
     * The research/drafting clock: seconds elapsed since `since` (the record's
     * start, or the answer time once drafting), seconds since the generator
     * last showed life, and whether that silence has passed `slowAfter`.
     */
    function useActivityClock(record, since, slowAfter) {
      const start = typeof since === 'number' && Number.isFinite(since) ? since : record.createdAt
      const elapsed = useElapsed(start)
      const lastAt = typeof record.lastActivityAt === 'number' ? Math.max(record.lastActivityAt, start) : start
      const idle = Math.max(0, elapsed - Math.floor((lastAt - start) / 1000))
      return { elapsed, idle, slow: idle >= slowAfter }
    }

    /**
     * The research round a record is on: the first before any question, one
     * more after each answered decision round.
     */
    function researchRoundOf(record) {
      const asked = record !== null && typeof record === 'object' && Number.isSafeInteger(record.askRound) && record.askRound > 0 ? record.askRound : 0
      return asked + 1
    }

    /** The choices the draft rests on: the finished decision rounds' picks plus the questions answered so far. */
    function generationPicks(record) {
      if (record === null || typeof record !== 'object') return []
      const done = Array.isArray(record.decisions) ? record.decisions : []
      const current = (Array.isArray(record.questions) ? record.questions : [])
        .filter((question) => question !== null && typeof question === 'object' && question.answer !== undefined)
        .map((question) => ({
          text: question.text,
          label: (question.options.find((option) => option !== null && typeof option === 'object' && option.id === question.answer) || question.options[0] || { label: '' }).label,
        }))
        .filter((pick) => typeof pick.label === 'string' && pick.label !== '')
      return [...done, ...current]
    }

    /**
     * The stage a record is on. Research stays on the research step across
     * every round — answered or not — until the generator declares the
     * research complete and the record turns `drafting`.
     */
    function stageOf(record) {
      const index = GEN_STAGE_OF[record.status]
      return index !== undefined ? index : -1
    }

    /**
     * The text of one activity entry — what the generator is doing in its
     * conversation, written by the host from the committed session events.
     */
    function activityLabel(entry, t) {
      if (entry.kind === 'think') return t('gen.activity.think')
      if (entry.kind === 'say') return '“' + entry.text + '”'
      if (entry.kind === 'turn-end') return t('gen.activity.turnEnd')
      return t('gen.activity.tool', { name: entry.name }) + (typeof entry.hint === 'string' && entry.hint !== '' ? ' · ' + entry.hint : '')
    }

    /** A tool entry's state glyph: running until its result, then done or failed. */
    function ActivityGlyph(props) {
      const { entry, t } = props
      if (entry === undefined || entry.kind !== 'tool') return null
      const state = entry.done === true ? (entry.error === true ? 'error' : 'done') : 'run'
      const glyph = state === 'run' ? '⟳' : state === 'done' ? '✓' : '✗'
      return h('span', { className: 'dsh-plan-live-state dsh-plan-live-state-' + state, role: 'img', 'aria-label': t('gen.activity.' + (state === 'run' ? 'running' : state === 'done' ? 'done' : 'failed')) }, glyph)
    }

    /**
     * The generator's live block: what it is doing right now (a model call in
     * progress is named by `thinkLabel`, with the characters streamed so far
     * while the answer is being composed), the time elapsed from `clock`, and
     * the trail before it. `emptyLabel` stands in before the first entry.
     */
    function LiveActivity(props) {
      const { t, record, clock, thinkLabel, emptyLabel } = props
      const activity = Array.isArray(record.activity) ? record.activity : []
      const latest = activity.length > 0 ? activity[activity.length - 1] : undefined
      // A model call whose stream is still flowing: the host refreshes the
      // stamp at least once a second while tokens arrive.
      const streaming = typeof record.streamChars === 'number' && record.streamChars > 0 && clock.idle < 3
        && (latest === undefined || latest.kind === 'think')
      const headLabel = latest === undefined ? emptyLabel
        : latest.kind === 'think' ? (streaming ? thinkLabel + ' · ' + t('gen.activity.chars', { count: record.streamChars }) : thinkLabel)
          : activityLabel(latest, t)
      return h('div', { className: 'dsh-plan-live' + (clock.slow ? ' dsh-plan-live-slow' : ''), 'data-testid': 'plan-gen-activity' },
        h('span', { className: 'dsh-plan-pulse', 'aria-hidden': 'true' }),
        h('div', { className: 'dsh-plan-live-main' },
          h('div', { className: 'dsh-plan-live-head' },
            h('span', { className: 'dsh-plan-live-label', 'aria-live': 'polite' },
              h('span', { className: 'dsh-plan-live-text' }, headLabel),
              h(ActivityGlyph, { entry: latest, t }),
            ),
            h('span', { className: 'dsh-plan-live-time' }, t('gen.activity.elapsed', { time: formatElapsed(clock.elapsed) })),
          ),
          activity.length > 1 ? h('ul', { className: 'dsh-plan-trail', 'aria-label': t('gen.activity.trail') },
            activity.slice(0, -1).reverse().slice(0, 4).map((entry, index) => h('li', { key: String(activity.length - 2 - index) + ':' + String(entry.at), className: 'dsh-plan-trail-row' },
              h('time', null, clockTime(entry.at)),
              h('span', { className: 'dsh-plan-trail-text' }, activityLabel(entry, t), ' ', h(ActivityGlyph, { entry, t })),
            )),
          ) : null,
        ),
      )
    }

    /** The manual-mode note: how the user carries prompts, with the copy button for `stage`. */
    function ManualNote(props) {
      const { t, record, stage } = props
      const started = record.facts.length > 0 || record.questions.length > 0
      const note = stage === 'answers' ? t('gen.manual.answered') : started ? t('gen.manual.started') : t('gen.manual.body')
      return h('div', { className: 'dsh-plan-manual', 'data-testid': 'plan-gen-manual' },
        record.launchError !== undefined ? h('p', { className: 'dsh-plan-manual-reason' }, t('gen.manual.launchFailed', { reason: record.launchError })) : null,
        h('p', null, note),
        stage !== null ? h('button', { type: 'button', className: 'dsh-plan-gbtn', onClick: () => { props.onCopyPrompt(stage); } }, t(stage === 'answers' ? 'gen.manual.copy.answers' : 'gen.banner.copy')) : null,
      )
    }

    /**
     * Which prompt a manual-mode record hands the user for its conversation,
     * by intent: 'copy' is the panel's main button — 'answers' once the
     * questions are answered, 'generator' before any conversation has
     * reported, null while the generator is simply working — and 'skip' is
     * the skip button — 'skip' for a running conversation, else 'generator'.
     * Session-mode records need no pasted prompt and yield null.
     */
    function manualPromptStage(record, intent = 'copy') {
      if (record === null || typeof record !== 'object' || record.mode !== 'manual' || record.sessionId !== undefined) return null
      const questions = Array.isArray(record.questions) ? record.questions : []
      const answered = questions.some((question) => question !== null && typeof question === 'object' && question.answer !== undefined)
      const started = questions.length > 0 || (Array.isArray(record.facts) ? record.facts : []).length > 0
      if (intent === 'skip') return started ? 'skip' : 'generator'
      if (answered) return 'answers'
      return started ? null : 'generator'
    }

    /** The one-line goal bar above the Plans tab: Enter or the button starts a generation. */
    function GoalBar(props) {
      const { t } = props
      const [value, setValue] = React.useState('')
      const submit = () => {
        const goal = value.trim()
        if (goal === '') return
        setValue('')
        props.onSubmit(goal)
      }
      return h('div', { className: 'dsh-plan-goal', 'data-testid': 'plan-goal' },
        h('div', { className: 'dsh-plan-goal-row' },
          h('span', { className: 'dsh-plan-goal-icon' }, h(SparkGlyph)),
          h('input', {
            className: 'dsh-plan-goal-input',
            value,
            placeholder: t('gen.goal.placeholder'),
            'aria-label': t('gen.goal.placeholder'),
            disabled: props.disabled === true,
            onChange: (event) => { setValue(event.target.value); },
            onKeyDown: (event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                submit()
              }
            },
          }),
        ),
        h('div', { className: 'dsh-plan-goal-foot' },
          h('span', { className: 'dsh-plan-goal-hint' },
            t('gen.goal.hint'),
            h('button', {
              type: 'button',
              className: 'dsh-plan-goal-example',
              onClick: () => { setValue(t('gen.goal.example')); },
            }, t('gen.goal.example')),
          ),
          h('div', { className: 'dsh-plan-goal-foot-r' },
            h('span', { className: 'dsh-plan-kbd' }, '↵'),
            h('button', {
              type: 'button',
              className: 'dsh-plan-btn',
              disabled: props.disabled === true || value.trim() === '',
              onClick: submit,
            }, h(SparkGlyph, { size: 14 }), t('gen.start')),
          ),
        ),
      );
    }

    /** The five-stage progress of one generation, horizontal (banner) or vertical (wizard rail). */
    function StageRail(props) {
      const { t, record, vertical } = props
      const current = stageOf(record)
      const stageKey = (index) => 'gen.stage.' + GEN_STAGES[index]
      return h(vertical ? 'ol' : 'div', {
        className: vertical ? 'dsh-plan-wiz-steps' : 'dsh-plan-stages',
        'aria-label': t('gen.wizard.title'),
      }, GEN_STAGES.map((stage, index) => {
        const done = current > index || record.status === 'committed'
        const current_ = current === index && record.status !== 'committed'
        return h(vertical ? 'li' : 'span', {
          key: stage,
          className: 'dsh-plan-stage' + (done ? ' dsh-plan-stage-done' : '') + (current_ ? ' dsh-plan-stage-cur' : ''),
        },
          h('span', { className: 'dsh-plan-stage-dot', 'aria-hidden': 'true' }, done ? h('span', { className: 'dsh-plan-stage-check' }) : current_ ? index + 1 : ''),
          h('span', { className: 'dsh-plan-stage-label' },
            t(stageKey(index)),
            vertical && index === 0 && record.parsed !== undefined ? h('small', null, stageHint(record, index, t)) : null,
            vertical && index === 1 && record.facts !== undefined
              ? h('small', null, t('gen.rail.facts', { count: record.facts.length }) + (researchRoundOf(record) > 1 ? ' · ' + t('gen.rail.round', { round: researchRoundOf(record) }) : ''))
              : null,
            vertical && index === 2 && record.questions !== undefined
              ? h('small', null, t('gen.rail.questions', { count: record.questions.length }) + (researchRoundOf(record) > 1 ? ' · ' + t('gen.rail.round', { round: researchRoundOf(record) - 1 }) : ''))
              : null,
            vertical && index === 3 && record.summary !== undefined ? h('small', null, t('gen.rail.steps', { count: record.draft !== undefined ? record.draft.steps.length : 0 })) : null,
          ),
        )
      }))
    }

    /** The small line under the first rail entry: what was understood. */
    function stageHint(record, index, t) {
      if (index !== 0 || record.parsed === undefined) return null
      const parts = []
      if (record.parsed.deadline !== undefined) parts.push(t('gen.rail.deadline', { date: shortDateOf(record.parsed.deadline) }))
      if (record.parsed.budgetMinPerDay !== undefined) parts.push(t('gen.rail.budget', { hours: budgetHours(record.parsed.budgetMinPerDay) }))
      return parts.length > 0 ? parts.join(' · ') : null
    }

    /** The slim banner shown while a generation runs outside the wizard. */
    function GenBanner(props) {
      const { t, record } = props
      // In manual mode the user carries prompts: the opening one until the
      // questions are answered, then the follow-up for the same conversation.
      const manual = record.mode === 'manual' && record.sessionId === undefined
      const stage = manualPromptStage(record)
      const answered = stage === 'answers'
      // Research of any round and the drafting that follows both show what the generator is doing.
      const researching = record.status === 'researching' || record.status === 'drafting'
      const elapsed = useElapsed(record.createdAt, researching)
      const activity = Array.isArray(record.activity) ? record.activity : []
      const latest = activity.length > 0 ? activity[activity.length - 1] : undefined
      return h('section', { className: 'dsh-plan-banner', 'data-testid': 'plan-gen-banner' },
        h('span', { className: 'dsh-plan-pulse', 'aria-hidden': 'true' }),
        h('div', { className: 'dsh-plan-banner-main' },
          h('div', { className: 'dsh-plan-banner-title', role: 'status' }, t('gen.banner.title', { title: record.parsed !== undefined && record.parsed.title ? record.parsed.title : record.goal })),
          h(StageRail, { t, record }),
          researching ? h('div', { className: 'dsh-plan-banner-note' },
            manual
              ? (record.launchError !== undefined ? t('gen.manual.launchFailed', { reason: record.launchError }) : t('gen.banner.manual'))
              : h(React.Fragment, null,
                h('span', { role: 'status' }, latest !== undefined ? activityLabel(latest, t) : t('gen.activity.starting')),
                ' — ',
                t('gen.activity.elapsed', { time: formatElapsed(elapsed) }),
              ),
          ) : null,
        ),
        h('div', { className: 'dsh-plan-banner-acts' },
          manual ? h('button', { type: 'button', className: 'dsh-plan-linkbtn', onClick: () => { props.onCopyPrompt(stage !== null ? stage : 'generator'); } }, t(answered ? 'gen.manual.copy.answers' : 'gen.banner.copy')) : null,
          record.status === 'preview' || record.status === 'asking'
            ? h('button', { type: 'button', className: 'dsh-plan-btn', onClick: props.onOpen }, t('gen.banner.resume'))
            : h('button', { type: 'button', className: 'dsh-plan-linkbtn', onClick: props.onOpen }, t('gen.banner.open')),
          h('button', { type: 'button', className: 'dsh-plan-gbtn', onClick: props.onCancel }, t('gen.cancel')),
        ),
      );
    }

    /**
     * One editable field of the Understand step: a chip with the field name
     * and its control in one row; `wide` chips span the whole grid row.
     */
    function FieldChip(props) {
      const { label, wide } = props
      return h('label', { className: 'dsh-plan-fieldchip' + (wide === true ? ' dsh-plan-fieldchip-wide' : '') },
        h('span', { className: 'dsh-plan-fieldchip-label' }, label),
        props.children,
      )
    }

    /** The Understand step: the parsed fields, each editable, then the start button. */
    function UnderstandStep(props) {
      const { t, record } = props
      const parsed = record.parsed !== undefined ? record.parsed : {}
      const [title, setTitle] = React.useState(parsed.title !== undefined ? parsed.title : '')
      const [deadline, setDeadline] = React.useState(parsed.deadline !== undefined ? dateKeyOf(parsed.deadline) : '')
      const [budget, setBudget] = React.useState(parsed.budgetMinPerDay !== undefined ? parsed.budgetMinPerDay : '')
      const [saving, setSaving] = React.useState(false)
      const budgets = GEN_BUDGETS.includes(budget) || budget === '' ? GEN_BUDGETS : [...GEN_BUDGETS, budget].sort((left, right) => left - right)
      const submit = async (start) => {
        const patch = {}
        if (title.trim() !== '') patch.title = title.trim()
        if (deadline !== '') {
          const end = new Date(deadline + 'T23:59:59')
          if (!Number.isNaN(end.getTime())) patch.deadline = end.getTime()
        }
        if (budget !== '') patch.budgetMinPerDay = budget
        setSaving(true)
        try {
          await props.onPatch(patch, start)
        } finally {
          setSaving(false)
        }
      }
      return h('div', { className: 'dsh-plan-wiz-step', 'data-testid': 'plan-gen-understand' },
        h('div', { className: 'dsh-plan-eyebrow' }, t('gen.wizard.step', { n: 1 })),
        h('h2', { className: 'dsh-plan-h2' }, t('gen.understand.title')),
        h('p', { className: 'dsh-plan-sub' }, t('gen.understand.sub')),
        h('div', { className: 'dsh-plan-fieldchips' },
          h(FieldChip, { label: t('gen.field.title'), wide: true },
            h('input', { className: 'dsh-plan-fieldchip-input', value: title, onChange: (event) => { setTitle(event.target.value); }, 'aria-label': t('gen.field.title') })),
          h(FieldChip, { label: t('gen.field.deadline') },
            h('input', { className: 'dsh-plan-fieldchip-input', type: 'date', value: deadline, onChange: (event) => { setDeadline(event.target.value); }, 'aria-label': t('gen.field.deadline') })),
          h(FieldChip, { label: t('gen.field.budget') },
            h('select', {
              className: 'dsh-plan-fieldchip-input',
              value: budget,
              onChange: (event) => { setBudget(event.target.value === '' ? '' : Number(event.target.value)); },
              'aria-label': t('gen.field.budget'),
            },
              h('option', { value: '' }, t('gen.field.none')),
              budgets.map((minutes) => h('option', { key: minutes, value: minutes }, t('gen.field.budget.value', { hours: budgetHours(minutes) }))),
            )),
          parsed.scope !== undefined ? h('span', { className: 'dsh-plan-fieldchip dsh-plan-fieldchip-static', title: parsed.scope },
            h('span', { className: 'dsh-plan-fieldchip-label' }, t('gen.field.scope')),
            h('span', { className: 'dsh-plan-fieldchip-scope' }, parsed.scope),
          ) : null,
        ),
        h('div', { className: 'dsh-plan-wiz-note' }, t('gen.wizard.notwritten')),
        h('div', { className: 'dsh-plan-wiz-actions' },
          h('button', { type: 'button', className: 'dsh-plan-btn', disabled: saving, onClick: () => { void submit(true); } }, h(SparkGlyph, { size: 14 }), t('gen.understand.start')),
        ),
      )
    }

    /**
     * The Research step: the generator's live activity (what it is doing in
     * its conversation, with the time elapsed and a nudge to skip when it
     * goes quiet), then the facts as the agent reports them. From the second
     * round on it also names the round and the decisions the research builds on.
     */
    function ResearchStep(props) {
      const { t, record } = props
      // In manual mode the user is the transport between the panel and a
      // conversation: the opening prompt until a conversation reports, the
      // follow-up once the questions are answered, and nothing to copy while
      // the generator is simply working.
      const manual = record.mode === 'manual' && record.sessionId === undefined
      const clock = useActivityClock(record, record.createdAt, 60)
      const round = researchRoundOf(record)
      const picks = generationPicks(record)
      return h('div', { className: 'dsh-plan-wiz-step', 'data-testid': 'plan-gen-research', 'data-round': String(round) },
        h('div', { className: 'dsh-plan-eyebrow' }, t('gen.wizard.step', { n: 2 })),
        h('h2', { className: 'dsh-plan-h2' }, t('gen.research.title')),
        h('p', { className: 'dsh-plan-sub' }, t('gen.research.sub')),
        round > 1 || picks.length > 0 ? h('div', { className: 'dsh-plan-audit', 'data-testid': 'plan-gen-decided' },
          h('span', { className: 'dsh-plan-audit-label' }, t('gen.research.round', { round }) + (picks.length > 0 ? ' · ' + t('gen.research.decided') : '')),
          picks.map((pick, index) => h('span', { key: String(index) + ':' + pick.text, className: 'dsh-plan-fchip', title: pick.text }, pick.label)),
        ) : null,
        h(LiveActivity, { t, record, clock, thinkLabel: t('gen.activity.think'), emptyLabel: manual ? t('gen.activity.manual') : t('gen.activity.starting') }),
        manual ? h(ManualNote, { t, record, stage: manualPromptStage(record), onCopyPrompt: props.onCopyPrompt }) : null,
        record.facts.length === 0
          ? h('p', { className: 'dsh-plan-note' }, t('gen.research.empty'))
          : h('ul', { className: 'dsh-plan-facts', 'aria-label': t('gen.decide.facts') },
            record.facts.map((fact) => h('li', { key: fact.id, className: 'dsh-plan-fact dsh-plan-fact-' + fact.kind },
              h('span', { className: 'dsh-plan-fact-mark', 'aria-hidden': 'true' }, fact.kind === 'ok' ? '✓' : fact.kind === 'warn' ? '!' : '·'),
              h('span', { className: 'dsh-plan-fact-text' }, fact.text),
            ))),
        h('div', { className: 'dsh-plan-research-hint' + (clock.slow ? ' dsh-plan-research-hint-warn' : '') },
          h('span', null, clock.slow ? t('gen.research.slow', { time: formatElapsed(clock.idle) }) : t('gen.research.expect')),
          clock.slow ? h('button', { type: 'button', className: 'dsh-plan-gbtn', onClick: props.onSkip }, t('gen.research.skip')) : null,
        ),
        !clock.slow ? h('div', { className: 'dsh-plan-wiz-actions' },
          h('button', { type: 'button', className: 'dsh-plan-gbtn', onClick: props.onSkip }, t('gen.research.skip')),
        ) : null,
      )
    }

    /**
     * The Drafting step: the research is complete (the generator called
     * gen_ready) and the agent composes the whole draft — one long tool call
     * that commits nothing for minutes. The step names what it is doing (the
     * stream's growing length), shows the choices the draft rests on, and
     * keeps the clock from the moment drafting began.
     */
    function DraftingStep(props) {
      const { t, record } = props
      const manual = record.mode === 'manual' && record.sessionId === undefined
      // A record that began drafting before `draftingAt` existed falls back to its answer time.
      const since = typeof record.draftingAt === 'number' ? record.draftingAt : typeof record.answeredAt === 'number' ? record.answeredAt : record.createdAt
      const clock = useActivityClock(record, since, 120)
      const picks = generationPicks(record)
      return h('div', { className: 'dsh-plan-wiz-step', 'data-testid': 'plan-gen-drafting' },
        h('div', { className: 'dsh-plan-eyebrow' }, t('gen.wizard.step', { n: 4 })),
        h('h2', { className: 'dsh-plan-h2' }, t('gen.drafting.title')),
        h('p', { className: 'dsh-plan-sub' }, t('gen.drafting.sub')),
        picks.length > 0 ? h('div', { className: 'dsh-plan-audit' },
          h('span', { className: 'dsh-plan-audit-label' }, t('gen.drafting.basedOn')),
          picks.map((pick) => h('span', { key: pick.text, className: 'dsh-plan-fchip', title: pick.text }, pick.label)),
        ) : null,
        h(LiveActivity, { t, record, clock, thinkLabel: t('gen.drafting.generating'), emptyLabel: manual ? t('gen.activity.manual') : t('gen.drafting.starting') }),
        manual ? h(ManualNote, { t, record, stage: manualPromptStage(record), onCopyPrompt: props.onCopyPrompt }) : null,
        h('div', { className: 'dsh-plan-research-hint' + (clock.slow ? ' dsh-plan-research-hint-warn' : '') },
          h('span', null, clock.slow ? t('gen.drafting.slow', { time: formatElapsed(clock.idle) }) : t('gen.drafting.expect')),
        ),
      )
    }

    /** One question with its options; the recommended one is preselected. */
    function QuestionCard(props) {
      const { t, question, value, onPick } = props
      return h('section', { className: 'dsh-plan-q', 'data-testid': 'plan-gen-question' },
        h('div', { className: 'dsh-plan-q-head' },
          h('span', { className: 'dsh-plan-q-n' }, String(props.index)),
          h('h3', { className: 'dsh-plan-q-title' }, question.text),
        ),
        question.why !== undefined ? h('div', { className: 'dsh-plan-q-why' }, question.why) : null,
        h('div', { className: 'dsh-plan-opts' }, question.options.map((option) => h('label', {
          key: option.id,
          className: 'dsh-plan-opt' + (value === option.id ? ' dsh-plan-opt-on' : ''),
        },
          h('input', { type: 'radio', name: question.id, checked: value === option.id, onChange: () => { onPick(question.id, option.id); } }),
          h('span', { className: 'dsh-plan-radio', 'aria-hidden': 'true' }),
          h('span', { className: 'dsh-plan-opt-body' },
            h('span', { className: 'dsh-plan-opt-label' }, option.label, option.recommended ? h('span', { className: 'dsh-plan-tag' }, t('gen.decide.recommended')) : null),
            option.detail !== undefined ? h('span', { className: 'dsh-plan-opt-detail' }, option.detail) : null,
          ),
        ))),
      )
    }

    /**
     * The Decide step: the agent's questions for this decision round as
     * cards, recommended answers preselected. Applying them sends the
     * generator back to research; the round and what follows are spelled out.
     */
    function DecideStep(props) {
      const { t, record } = props
      const initial = {}
      for (const question of record.questions) {
        const recommended = question.options.find((option) => option.recommended)
        initial[question.id] = question.answer !== undefined ? question.answer : recommended !== undefined ? recommended.id : question.options[0].id
      }
      const [answers, setAnswers] = React.useState(initial)
      const [sending, setSending] = React.useState(false)
      const round = researchRoundOf(record) - 1
      const picks = generationPicks(record)
      const submit = async () => {
        setSending(true)
        try {
          await props.onAnswers(answers)
        } finally {
          setSending(false)
        }
      }
      return h('div', { className: 'dsh-plan-wiz-step', 'data-testid': 'plan-gen-decide', 'data-round': String(round) },
        h('div', { className: 'dsh-plan-eyebrow' }, t('gen.wizard.step', { n: 3 }) + (round > 1 ? ' · ' + t('gen.decide.round', { round }) : '')),
        h('h2', { className: 'dsh-plan-h2' }, t('gen.decide.title', { count: record.questions.length })),
        h('p', { className: 'dsh-plan-sub' }, t('gen.decide.sub')),
        h('p', { className: 'dsh-plan-wiz-note dsh-plan-decide-after' }, t('gen.decide.after', { max: GEN_MAX_ROUNDS })),
        picks.length > 0 ? h('div', { className: 'dsh-plan-audit' },
          h('span', { className: 'dsh-plan-audit-label' }, t('gen.research.decided')),
          picks.map((pick, index) => h('span', { key: String(index) + ':' + pick.text, className: 'dsh-plan-fchip', title: pick.text }, pick.label)),
        ) : null,
        record.facts.length > 0 ? h('div', { className: 'dsh-plan-audit' },
          h('span', { className: 'dsh-plan-audit-label' }, t('gen.decide.facts')),
          record.facts.slice(-6).map((fact) => h('span', { key: fact.id, className: 'dsh-plan-fchip dsh-plan-fchip-' + fact.kind }, fact.text)),
        ) : null,
        record.questions.map((question, index) => h(QuestionCard, {
          key: question.id,
          t,
          question,
          index: index + 1,
          value: answers[question.id],
          onPick: (id, optionId) => { setAnswers({ ...answers, [id]: optionId }); },
        })),
        h('div', { className: 'dsh-plan-wiz-actions' },
          h('button', { type: 'button', className: 'dsh-plan-gbtn', disabled: sending, onClick: () => { void props.onAnswers({}); } }, t('gen.decide.skip')),
          h('button', { type: 'button', className: 'dsh-plan-btn', disabled: sending, onClick: () => { void submit(); } }, t('gen.decide.submit')),
        ),
      )
    }

    /** Inline start/due editor for one preview row. */
    function BlockTimeEditor(props) {
      const { t, block, onSave, onClose } = props
      const [start, setStart] = React.useState(toDueInputValue(block.start))
      const [due, setDue] = React.useState(toDueInputValue(block.due))
      return h('div', { className: 'dsh-plan-blockedit', role: 'group', 'aria-label': t('gen.preview.edit.time') },
        h('label', null, t('gen.preview.start'),
          h('input', { type: 'datetime-local', value: start, onChange: (event) => { setStart(event.target.value); } })),
        h('label', null, t('gen.preview.end'),
          h('input', { type: 'datetime-local', value: due, onChange: (event) => { setDue(event.target.value); } })),
        h('button', {
          type: 'button',
          className: 'dsh-plan-btn',
          onClick: () => {
            const startMs = new Date(start).getTime()
            const dueMs = new Date(due).getTime()
            if (Number.isNaN(startMs) || Number.isNaN(dueMs) || dueMs <= startMs) return
            onSave({ start: startMs, due: dueMs })
          },
        }, t('gen.preview.save')),
        h('button', { type: 'button', className: 'dsh-plan-linkbtn', onClick: onClose }, t('gen.preview.cancel')),
      )
    }

    /** The Preview step: the scheduled draft grouped by day, editable, with risks and the done definition. */
    function PreviewStep(props) {
      const { t, record } = props
      const [removed, setRemoved] = React.useState(() => new Set())
      const [time, setTime] = React.useState({})
      const [order, setOrder] = React.useState([])
      const [editing, setEditing] = React.useState(null)
      const [writing, setWriting] = React.useState(false)
      const dragRef = React.useRef(null)
      const edits = { removed, time, order }
      const groups = groupSchedule(record, edits)
      const summary = draftSummary(record, edits)
      const removedCount = record.draft.steps.length - summary.steps
      const toggle = (id) => {
        const next = new Set(removed)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        setRemoved(next)
      }
      const move = (fromId, toId) => {
        const ids = record.draft.steps.map((step) => step.id)
        const currentOrder = order.length > 0 ? order.filter((id) => ids.includes(id)).concat(ids.filter((id) => !order.includes(id))) : ids
        const from = currentOrder.indexOf(fromId)
        const to = currentOrder.indexOf(toId)
        if (from < 0 || to < 0 || from === to) return
        const next = currentOrder.slice()
        next.splice(from, 1)
        next.splice(to, 0, fromId)
        setOrder(next)
      }
      const write = async () => {
        setWriting(true)
        try {
          await props.onConfirm({
            removed: [...removed],
            time,
            order: order.filter((id) => !removed.has(id)),
          })
        } finally {
          setWriting(false)
        }
      }
      return h('div', { className: 'dsh-plan-wiz-step', 'data-testid': 'plan-gen-preview' },
        h('div', { className: 'dsh-plan-eyebrow' }, t('gen.wizard.step', { n: 4 })),
        h('h2', { className: 'dsh-plan-h2' },
          t('gen.preview.title', { steps: summary.steps, days: summary.days }),
          summary.bufferDays !== undefined ? ' · ' + t('gen.preview.buffer', { count: summary.bufferDays }) : '',
          summary.over ? ' · ' + t('gen.preview.over') : ''),
        h('p', { className: 'dsh-plan-sub' }, t('gen.preview.sub') + (removedCount > 0 ? ' ' + t('gen.preview.removed', { count: removedCount }) : '')),
        h('div', { className: 'dsh-plan-two' },
          h('div', { className: 'dsh-plan-outline' },
            groups.length === 0 ? h('p', { className: 'dsh-plan-note' }, t('gen.preview.empty')) : null,
            groups.map((group) => [
              h('div', { key: 'day-' + group.day, className: 'dsh-plan-day' },
                h('b', null, dayLabelOf(group.day, startOfDay(Date.now()), t)),
                h('span', null, t('gen.preview.day.count', { count: group.blocks.length })),
                h('span', { className: 'dsh-plan-day-line' }),
              ),
              h('ul', { key: 'steps-' + group.day, className: 'dsh-plan-steps' }, group.blocks.map((block) => {
                const step = block.step
                const off = removed.has(step.id)
                return h('li', {
                  key: step.id,
                  className: off ? 'dsh-plan-step dsh-plan-step-off' : 'dsh-plan-step',
                  draggable: true,
                  onDragStart: (event) => { dragRef.current = step.id; event.dataTransfer.effectAllowed = 'move'; },
                  onDragOver: (event) => { event.preventDefault(); },
                  onDrop: (event) => { event.preventDefault(); if (dragRef.current !== null) move(dragRef.current, step.id); dragRef.current = null; },
                },
                  h('span', { className: 'dsh-plan-grip', 'aria-hidden': 'true' }, '⠿'),
                  h('input', {
                    type: 'checkbox',
                    className: 'dsh-plan-check dsh-plan-dot',
                    checked: !off,
                    'aria-label': step.text,
                    onChange: () => { toggle(step.id); },
                  }),
                  h('span', { className: 'dsh-plan-pdot dsh-plan-pdot-' + (step.priority !== undefined ? step.priority : 'none') }),
                  h('span', { className: 'dsh-plan-step-text' }, step.text,
                    step.phase !== undefined ? h('span', { className: 'dsh-plan-tag dsh-plan-tag-muted' }, step.phase) : null),
                  h('button', {
                    type: 'button',
                    className: 'dsh-plan-step-when',
                    title: t('gen.preview.edit.time'),
                    onClick: () => { setEditing(editing === step.id ? null : step.id); },
                  }, formatDue(block.start, Date.now(), t, false) + ' – ' + formatDue(block.due, Date.now(), t, true)),
                  step.notes !== undefined ? h('span', { className: 'dsh-plan-step-note', title: step.notes }, step.notes) : null,
                )
              })),
            ]),
            h('div', { className: 'dsh-plan-wiz-note' }, t('gen.wizard.notwritten')),
          ),
          h('aside', { className: 'dsh-plan-side' },
            h('div', { className: 'dsh-plan-box' },
              h('div', { className: 'dsh-plan-box-title' }, t('gen.preview.risks'), h('span', null, String(record.draft.risks.length))),
              h('ul', null, record.draft.risks.map((risk, index) => h('li', { key: index },
                h('span', { className: 'dsh-plan-risk-mark', 'aria-hidden': 'true' }, '!'),
                h('span', null, risk.text, risk.fallback !== undefined ? h('i', null, '→ ' + risk.fallback) : null),
              ))),
            ),
            h('div', { className: 'dsh-plan-box' },
              h('div', { className: 'dsh-plan-box-title' }, t('gen.preview.dod'), h('span', null, String(record.draft.dod.length))),
              h('ul', { className: 'dsh-plan-dod' }, record.draft.dod.map((item, index) => h('li', { key: index },
                h('span', { className: 'dsh-plan-dod-mark', 'aria-hidden': 'true' }),
                h('span', null, item),
              ))),
            ),
          ),
        ),
        editing !== null ? (() => {
          const block = record.schedule.find((one) => one.id === editing)
          if (block === undefined) return null
          return h(BlockTimeEditor, {
            t,
            block: time[editing] !== undefined ? { start: time[editing].start, due: time[editing].due } : block,
            onClose: () => { setEditing(null); },
            onSave: (when) => { setTime({ ...time, [editing]: when }); setEditing(null); },
          })
        })() : null,
        h('div', { className: 'dsh-plan-wiz-actions dsh-plan-wiz-actions-end' },
          h('button', { type: 'button', className: 'dsh-plan-gbtn', onClick: props.onBack }, t('gen.preview.back')),
          h('button', {
            type: 'button',
            className: 'dsh-plan-btn',
            disabled: writing || summary.steps === 0,
            onClick: () => { void write(); },
          }, t('gen.preview.write', { count: summary.steps })),
        ),
      )
    }

    /** The wizard overlay: a stage rail on the left, the current step on the right. */
    function GeneratorWizard(props) {
      const { t, record } = props
      const stage = stageOf(record)
      let body
      if (record.status === 'failed' || record.status === 'cancelled') {
        body = h('div', { className: 'dsh-plan-wiz-step' },
          h('div', { className: 'dsh-plan-eyebrow' }, t('gen.stage.' + record.status)),
          h('h2', { className: 'dsh-plan-h2' }, record.status === 'failed' ? t('gen.failed.title') : t('gen.cancelled.title')),
          record.error !== undefined ? h('p', { className: 'dsh-plan-sub' }, record.error) : h('p', { className: 'dsh-plan-sub' }, t('gen.cancelled.sub')),
          h('div', { className: 'dsh-plan-wiz-actions' },
            record.status === 'failed' ? h('button', { type: 'button', className: 'dsh-plan-btn', onClick: props.onRetry }, t('gen.failed.retry')) : null,
            h('button', { type: 'button', className: 'dsh-plan-gbtn', onClick: props.onClose }, t('gen.write.close')),
          ),
        )
      } else if (record.status === 'committed') {
        const plan = props.plans.find((one) => one.id === record.planId)
        body = h('div', { className: 'dsh-plan-wiz-step dsh-plan-wiz-step-center', 'data-testid': 'plan-gen-written' },
          h('div', { className: 'dsh-plan-written-icon' }, h('span', { className: 'dsh-plan-stage-check' })),
          h('h2', { className: 'dsh-plan-h2' }, t('gen.write.title')),
          h('p', { className: 'dsh-plan-sub' }, t('gen.write.body', { title: plan !== undefined ? plan.title : record.draft !== undefined ? record.draft.title : record.goal, count: record.draft !== undefined ? record.draft.steps.length - (record.edits !== undefined ? record.edits.removed.length : 0) : 0 })),
          h('div', { className: 'dsh-plan-wiz-actions' },
            h('button', { type: 'button', className: 'dsh-plan-btn', onClick: () => { props.onOpenPlan(record.planId); } }, t('gen.write.open')),
            h('button', { type: 'button', className: 'dsh-plan-gbtn', onClick: props.onClose }, t('gen.write.close')),
          ),
        )
      } else if (record.status === 'parsing') {
        body = h(UnderstandStep, { t, record, onPatch: props.onPatch })
      } else if (record.status === 'asking') {
        body = h(DecideStep, { t, record, onAnswers: props.onAnswers })
      } else if (record.status === 'preview') {
        body = h(PreviewStep, { t, record, onConfirm: props.onConfirm, onBack: props.onBack })
      } else if (record.status === 'drafting') {
        // The generator declared the research complete and is composing the draft.
        body = h(DraftingStep, { t, record, onCopyPrompt: props.onCopyPrompt })
      } else {
        body = h(ResearchStep, { t, record, onSkip: props.onSkip, onCopyPrompt: props.onCopyPrompt })
      }
      const started = new Date(record.createdAt)
      // The inner wrapper carries the flex direction: the overlay is the
      // container-query container and cannot style itself by its own width.
      return h('div', { className: 'dsh-plan-wiz', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('gen.wizard.title'), 'data-testid': 'plan-gen-wizard', 'data-stage': String(stage) },
        h('div', { className: 'dsh-plan-wiz-inner' },
          h('aside', { className: 'dsh-plan-wiz-side' },
            h('div', { className: 'dsh-plan-eyebrow' }, t('gen.wizard.title')),
            h('div', { className: 'dsh-plan-wiz-goal' }, record.goal),
            h(StageRail, { t, record, vertical: true }),
            h('div', { className: 'dsh-plan-wiz-foot' },
              record.mode === 'manual' ? t('gen.wizard.source.manual') : t('gen.wizard.source.session'),
              h('br', null),
              t('gen.wizard.elapsed', { time: pad2(started.getHours()) + ':' + pad2(started.getMinutes()) }),
            ),
          ),
          h('section', { className: 'dsh-plan-wiz-main' },
            h('div', { className: 'dsh-plan-wiz-body' }, body),
            h('div', { className: 'dsh-plan-wiz-bar' },
              h('div', { className: 'dsh-plan-wiz-bar-l' },
                h('span', { className: 'dsh-plan-bar-hint' }, t('gen.wizard.notwritten')),
              ),
              h('div', { className: 'dsh-plan-wiz-bar-r' },
                GEN_ACTIVE.includes(record.status) ? h('button', { type: 'button', className: 'dsh-plan-gbtn', onClick: props.onMinimize }, t('gen.wizard.minimize')) : null,
                GEN_ACTIVE.includes(record.status) ? h('button', { type: 'button', className: 'dsh-plan-gbtn dsh-plan-gbtn-danger', onClick: props.onCancel }, t('gen.cancel')) : null,
                !GEN_ACTIVE.includes(record.status) ? h('button', { type: 'button', className: 'dsh-plan-btn', onClick: props.onClose }, t('gen.write.close')) : null,
              ),
            ),
          ),
        ),
      )
    }

    /**
     * The Plan panel body: heading with the remaining and overdue counts, the
     * Today / Calendar / Plans / All tab row, and each tab's content — the
     * day's slice with one-click postpone, the plan cards with progress bars
     * and inline step adding, and the full filterable list. Above the Plans
     * tab sits the plan generator's goal bar; a running generation shows its
     * banner under the tabs and opens the wizard overlay on demand.
     *
     * Data flow: `mode` is `'loading'` until the first route answer decides
     * between the shared store (`'api'`) and this browser's legacy copy
     * (`'local'`; todos only — plans need the host). Every todo mutation goes
     * through `run`, which routes to the shared store or the legacy copy and
     * reports failures inline; plan mutations go through `runPlan`, which
     * only exists in api mode. A one-minute clock keeps overdue marks honest
     * while the panel rests.
     * @param props - framework locale seat (`t`).
     * @returns the panel section.
     */
    // ── The Stats tab ──

    /** A left- or right-pointing chevron for the period navigation. */
    function StatsChevron(props) {
      return h('svg', {
        viewBox: '0 0 16 16', width: 12, height: 12, 'aria-hidden': true,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.8,
        strokeLinecap: 'round', strokeLinejoin: 'round',
        style: props.dir === 'left' ? { transform: 'scaleX(-1)' } : undefined,
      }, h('path', { d: 'm6 4 4 4-4 4' }));
    }

    /** Format one time with the panel's locale (the dictionaries carry it). */
    function fmtDate(t, ms, options) {
      try {
        return new Intl.DateTimeFormat(t('stats.locale'), options).format(ms);
      } catch (_error) {
        return new Date(ms).toDateString();
      }
    }

    /** The Stats tab's range title: "Dec 14 – 20" / "December 2026" / "2026". */
    function statsRangeLabel(t, stats) {
      if (stats.period === 'month') {
        return t('stats.range.month', { year: new Date(stats.from).getFullYear(), month: fmtDate(t, stats.from, { month: 'long' }) });
      }
      if (stats.period === 'year') return t('stats.range.year', { year: new Date(stats.from).getFullYear() });
      return t('stats.range.week', {
        from: fmtDate(t, stats.from, { month: 'short', day: 'numeric' }),
        to: fmtDate(t, stats.to - 1, { month: 'short', day: 'numeric' }),
      });
    }

    /** The KPI cell's third line: the comparison with the previous period, or the raw detail. */
    function kpiDetail(t, stats, kind) {
      const kpis = stats.kpis;
      const previous = stats.previous;
      const compared = previous !== null && stats.recordedDays >= 7;
      if (kind === 'completed') {
        if (!compared) return t('stats.delta.avg', { count: Math.max(1, kpis.activeDays), avg: kpis.avgPerActiveDay });
        const delta = kpis.completed - previous.completed;
        const sign = delta > 0 ? '+' : '';
        return t('stats.delta.' + stats.period, { delta: sign + delta });
      }
      if (kind === 'planned') {
        const hours = Math.round((kpis.plannedMinutes / 60 / Math.max(1, kpis.activeDays)) * 10) / 10;
        return t('stats.delta.planned', { count: stats.blocks ?? 0, hours });
      }
      if (kind === 'completionRate') {
        return compared ? t('stats.delta.rate.' + stats.period, { pct: previous.completionRate.pct ?? '—' })
          : t('stats.delta.rate.detail', { done: kpis.completionRate.done, scheduled: kpis.completionRate.scheduled });
      }
      return compared ? t('stats.delta.rate.' + stats.period, { pct: previous.onTimeRate.pct ?? '—' })
        : t('stats.delta.ontime.detail', { onTime: kpis.onTimeRate.onTime, of: kpis.onTimeRate.of });
    }

    /** One KPI cell of the strip: label (with its method hint), the number, the detail line. */
    function StatsKpi(props) {
      const { t, label, hint, value, unit, detail, detailClass } = props;
      return h('div', { className: 'dsh-plan-st-kpi' },
        h('div', { className: 'dsh-plan-st-kpi-label' }, label, hint !== undefined ? h('span', { className: 'dsh-plan-st-hint', title: hint, 'aria-label': hint }, '?') : null),
        h('div', { className: 'dsh-plan-st-kpi-value' }, value, unit !== undefined ? h('small', null, unit) : null),
        h('div', { className: 'dsh-plan-st-kpi-delta' + (detailClass !== undefined ? ' ' + detailClass : '') }, detail),
      );
    }

    /** The weekly bars: on-time and late completions per day, today outlined, future days as tracks. */
    function TrendChart(props) {
      const { t, stats, now } = props;
      const points = stats.trend;
      const todayKey = dateKeyOf(now);
      const width = 540;
      // Tall enough to stand level with the streak + quadrants stack beside it.
      const height = 300;
      const left = 28;
      const right = 540;
      const base = 250;
      const plot = 200;
      const max = Math.max(1, ...points.map((point) => point.count));
      const step = (right - left) / points.length;
      const barWidth = Math.min(36, step * 0.5);
      const total = stats.kpis.completed;
      const activeDays = Math.max(1, points.filter((point) => point.key <= todayKey).length);
      const average = Math.round((total / activeDays) * 10) / 10;
      const ticks = [0, Math.ceil(max / 2), max].filter((value, index, all) => all.indexOf(value) === index);
      let peak = points[0];
      for (const point of points) if (point.count > peak.count) peak = point;
      const future = points.filter((point) => point.key > todayKey).length;
      return h('div', null,
        h('svg', { className: 'dsh-plan-st-chart', viewBox: '0 0 ' + width + ' ' + height, preserveAspectRatio: 'xMidYMax meet', role: 'img', 'aria-labelledby': 'st-trend-title st-trend-desc' },
          h('title', { id: 'st-trend-title' }, t('stats.trend.title')),
          h('desc', { id: 'st-trend-desc' }, points.map((point) => point.key + ' ' + point.count).join(', ')),
          ticks.map((tick) => h('line', { key: 'tick' + tick, className: 'dsh-plan-st-axis' + (tick === 0 ? '' : ' dsh-plan-st-axis-dashed'), x1: left, y1: base - (tick / max) * plot, x2: right, y2: base - (tick / max) * plot })),
          ticks.map((tick) => h('text', { key: 'label' + tick, x: left - 6, y: base - (tick / max) * plot + 4, textAnchor: 'end' }, String(tick))),
          h('line', { className: 'dsh-plan-st-avg', x1: left, y1: base - (average / max) * plot, x2: right, y2: base - (average / max) * plot }),
          h('text', { x: right, y: base - (average / max) * plot - 6, textAnchor: 'end' }, t('stats.trend.avg', { count: average })),
          points.map((point, index) => {
            const center = left + step * index + step / 2;
            const onTimeHeight = (point.onTime / max) * plot;
            const lateHeight = (point.late / max) * plot;
            const isToday = point.key === todayKey;
            const isFuture = point.key > todayKey;
            const date = new Date(point.key + 'T12:00:00');
            const tip = t('stats.trend.tip', { date: fmtDate(t, date.getTime(), { month: 'short', day: 'numeric' }), count: point.count, onTime: point.onTime, late: point.late });
            // The tooltip is the column group's own title, so the bar, its
            // value label, and the empty hit area all show the same text; the
            // hit area sits on top so the hover highlight covers the whole column.
            return h('g', { key: point.key },
              h('title', null, tip),
              isToday ? h('rect', { className: 'dsh-plan-st-today', x: center - barWidth / 2 - 12, y: 12, width: barWidth + 24, height: base - 12, rx: 6 }) : null,
              isFuture ? h('rect', { className: 'dsh-plan-st-bar dsh-plan-st-bar-future', x: center - barWidth / 2, y: base - 4, width: barWidth, height: 4, rx: 2 }) : null,
              !isFuture && point.count > 0 ? h('rect', { className: 'dsh-plan-st-bar', x: center - barWidth / 2, y: base - onTimeHeight, width: barWidth, height: Math.max(0, onTimeHeight), rx: 3 }) : null,
              !isFuture && point.late > 0 ? h('rect', { className: 'dsh-plan-st-bar dsh-plan-st-bar-late', x: center - barWidth / 2, y: base - onTimeHeight - lateHeight, width: barWidth, height: lateHeight }) : null,
              !isFuture && point.count > 0 ? h('text', { className: 'dsh-plan-st-val', x: center, y: base - onTimeHeight - lateHeight - 6, textAnchor: 'middle' }, String(point.count)) : null,
              h('text', { x: center, y: base + 18, textAnchor: 'middle', className: isToday ? 'dsh-plan-st-today-label' : '' }, t('stats.dow.short').split(',')[date.getDay() === 0 ? 6 : date.getDay() - 1]),
              h('text', { x: center, y: base + 33, textAnchor: 'middle' }, String(date.getDate())),
              h('rect', { className: 'dsh-plan-st-hit', x: left + step * index, y: 10, width: step, height: base + 30 - 10 }),
            );
          }),
        ),
        h('div', { className: 'dsh-plan-st-foot' },
          h('span', null, peak.count > 0 ? t('stats.trend.peak', { date: fmtDate(t, new Date(peak.key + 'T12:00:00').getTime(), { month: 'short', day: 'numeric' }), count: peak.count }) : t('stats.trend.none')),
          future > 0 ? h('span', { className: 'dsh-plan-st-muted' }, t('stats.trend.future', { count: future })) : null,
        ),
      );
    }

    /** The month heatmap: one cell per day, shaded by completions, hatched when nothing was scheduled. */
    function HeatCalendar(props) {
      const { t, stats, now } = props;
      const counts = new Map(stats.trend.map((point) => [point.key, point.count]));
      const first = new Date(stats.from);
      const offset = (first.getDay() + 6) % 7;
      const days = Math.round((stats.to - stats.from) / (24 * 3600 * 1000));
      const todayKey = dateKeyOf(now);
      const cells = [];
      for (let index = 0; index < offset; index += 1) cells.push(h('div', { key: 'out' + index, className: 'dsh-plan-st-cal-cell dsh-plan-st-cal-out' }));
      for (let index = 0; index < days; index += 1) {
        const day = addDays(stats.from, index);
        const key = dateKeyOf(day);
        const count = counts.get(key) ?? 0;
        const level = count >= 12 ? 4 : count >= 8 ? 3 : count >= 4 ? 2 : count > 0 ? 1 : 0;
        // A past day nothing was scheduled on is hatched as a rest day.
        const rest = count === 0 && key <= todayKey && !(stats.scheduledKeys ?? []).includes(key);
        const classes = 'dsh-plan-st-cal-cell' + (level > 0 ? ' dsh-plan-st-cal-l' + level : '') + (key === todayKey ? ' dsh-plan-st-cal-today' : '') + (key > todayKey ? ' dsh-plan-st-cal-future' : '') + (rest ? ' dsh-plan-st-cal-rest' : '');
        cells.push(h('div', {
          key,
          className: classes,
          role: 'gridcell',
          'aria-label': fmtDate(t, day, { month: 'short', day: 'numeric' }) + ' · ' + count,
          title: fmtDate(t, day, { month: 'short', day: 'numeric' }) + ' · ' + count,
        }, h('span', { className: 'dsh-plan-st-cal-d' }, String(new Date(day).getDate())), count > 0 ? h('span', { className: 'dsh-plan-st-cal-n' }, String(count)) : null));
      }
      return h('div', { role: 'grid', 'aria-label': t('stats.trend.title') },
        h('div', { className: 'dsh-plan-st-cal' },
          t('stats.dow.short').split(',').map((label, index) => h('div', { key: 'dow' + index, className: 'dsh-plan-st-cal-dow' }, label)),
          cells,
        ),
        h('div', { className: 'dsh-plan-st-hlegend' },
          h('span', null, t('stats.legend.less')),
          [0, 1, 2, 3, 4].map((level) => h('i', { key: level, className: level > 0 ? 'dsh-plan-st-cal-l' + level : '' })),
          h('span', null, t('stats.legend.more')),
          h('span', { className: 'dsh-plan-st-hlegend-right' }, t('stats.streak.days', { done: stats.kpis.activeDays, total: stats.kpis.scheduledDays })),
        ),
      );
    }

    /** The 2-hour histogram of completion times (6–24). */
    function HoursChart(props) {
      const { t, stats } = props;
      const bars = stats.hours.map((count, index) => ({ count, from: index * 2 })).filter((bar) => bar.from >= 6);
      const max = Math.max(1, ...bars.map((bar) => bar.count));
      const peakIndex = stats.hours.indexOf(Math.max(...stats.hours));
      return h('div', null,
        h('div', { className: 'dsh-plan-st-hours', role: 'img', 'aria-label': t('stats.hours.peak', { from: peakIndex * 2, to: peakIndex * 2 + 2, count: stats.hours[peakIndex] }) },
          bars.map((bar) => h('div', { key: bar.from, className: 'dsh-plan-st-hour' + (Math.max(...stats.hours) > 0 && bar.count === Math.max(...stats.hours) ? ' dsh-plan-st-hour-peak' : '') },
            h('i', { style: { height: Math.max(3, Math.round((bar.count / max) * 100)) + '%' } }),
            h('span', null, String(bar.from)),
          )),
        ),
        h('div', { className: 'dsh-plan-st-foot' },
          h('span', null, Math.max(...stats.hours) > 0 ? t('stats.hours.peak', { from: peakIndex * 2, to: peakIndex * 2 + 2, count: stats.hours[peakIndex] }) : t('stats.hours.none')),
          h('span', { className: 'dsh-plan-st-muted' }, t('stats.hours.each')),
        ),
      );
    }

    /** One horizontal bar row (tags, plans). */
    function BarRow(props) {
      const { label, count, max, onClick } = props;
      return h('div', { className: 'dsh-plan-st-hbar' },
        onClick !== undefined
          ? h('button', { type: 'button', className: 'dsh-plan-st-hbar-label dsh-plan-st-hbar-link', onClick }, label)
          : h('span', { className: 'dsh-plan-st-hbar-label dsh-plan-st-muted' }, label),
        h('div', { className: 'dsh-plan-st-hbar-track' }, h('i', { style: { width: Math.round((count / Math.max(1, max)) * 100) + '%' } })),
        h('span', { className: 'dsh-plan-st-hbar-n' }, h('b', null, String(count)), ' · ' + Math.round((count / Math.max(1, props.total)) * 100) + '%'),
      );
    }

    /** The quadrant card: a 2×2 matrix of completion counts. */
    function QuadCard(props) {
      const { t, stats, lowData } = props;
      const total = Math.max(1, stats.kpis.completed);
      const cells = ['q1', 'q2', 'q3', 'q4'];
      const share = (count) => Math.round((count / total) * 100);
      const q2Now = share(stats.quadrants.q2);
      const compare = !lowData && stats.previous !== null && stats.previous.completed > 0;
      return h('div', { className: 'dsh-plan-card dsh-plan-st-card' },
        h('div', { className: 'dsh-plan-st-card-head' }, h('span', { className: 'dsh-plan-st-card-title' }, t('stats.quad.title')), h('span', { className: 'dsh-plan-st-muted' }, t('stats.quad.total', { count: stats.kpis.completed }))),
        h('div', { className: 'dsh-plan-st-quad' },
          cells.map((key) => h('div', { key, className: 'dsh-plan-st-q dsh-plan-st-q-' + key },
            h('div', { className: 'dsh-plan-st-q-top' }, h('span', null, t('priority.' + key)), h('b', null, String(stats.quadrants[key]))),
            h('div', { className: 'dsh-plan-st-q-n' }, share(stats.quadrants[key]) + '%'),
            h('div', { className: 'dsh-plan-st-q-bar' }, h('i', { style: { width: share(stats.quadrants[key]) + '%' } })),
          )),
        ),
        h('div', { className: 'dsh-plan-st-quad-note' },
          stats.quadrants.none > 0 ? t('stats.quad.none', { count: stats.quadrants.none }) : null,
          compare ? t('stats.quad.compare', { now: q2Now, before: Math.round((stats.previous.quadrants.q2 / Math.max(1, stats.previous.completed)) * 100) }) : t('stats.quad.nocompare'),
        ),
      );
    }

    /** The streak card: seven dots for the week, the streak and the best. */
    function StreakCard(props) {
      const { t, stats, now } = props;
      const todayKey = dateKeyOf(now);
      const counts = new Map(stats.trend.map((point) => [point.key, point.count]));
      const scheduled = new Set((stats.scheduledKeys ?? []).map((key) => key));
      const from = new Date(stats.from);
      const days = [];
      for (let index = 0; index < 7; index += 1) {
        const day = addDays(stats.from, index);
        const key = dateKeyOf(day);
        const count = counts.get(key) ?? 0;
        const rest = count === 0 && !scheduled.has(key) && key <= todayKey;
        days.push(h('div', { key, className: 'dsh-plan-st-day' + (count > 0 ? ' dsh-plan-st-day-done' : '') + (rest ? ' dsh-plan-st-day-rest' : '') + (key === todayKey ? ' dsh-plan-st-day-today' : '') },
          h('i', null, count > 0 ? String(count) : ''), h('span', null, t('stats.dow.short').split(',')[(from.getDay() + 6 + index) % 7])));
      }
      return h('div', { className: 'dsh-plan-card dsh-plan-st-card' },
        h('div', { className: 'dsh-plan-st-card-head' }, h('span', { className: 'dsh-plan-st-card-title' }, t('stats.streak.title')), h('span', { className: 'dsh-plan-st-muted' }, t('stats.streak.longest', { count: stats.longestStreak }))),
        h('div', { className: 'dsh-plan-st-days' }, days),
        h('div', { className: 'dsh-plan-st-streak-foot' },
          h('span', null, stats.streak >= 2 ? t('stats.streak.streak', { count: stats.streak }) + ' · ' : '', t('stats.streak.days', { done: stats.kpis.activeDays, total: stats.kpis.scheduledDays })),
        ),
      );
    }

    /** The plan health list (month view): progress against time, projected finish. */
    function PlanHealth(props) {
      const { t, stats, now } = props;
      const rows = stats.planHealth;
      if (rows.length === 0) return null;
      return h('div', { className: 'dsh-plan-card dsh-plan-st-card' },
        h('div', { className: 'dsh-plan-st-card-head' },
          h('span', { className: 'dsh-plan-st-card-title' }, t('stats.health.title'), h('small', null, t('stats.health.sub', { count: rows.length }))),
          h('button', { type: 'button', className: 'dsh-plan-link', onClick: props.onOpenPlans }, t('stats.health.goplans')),
        ),
        h('div', { className: 'dsh-plan-st-plans' }, rows.map((health) => {
          const pct = Math.round(health.progress * 100);
          const elapsed = health.elapsed !== undefined ? Math.round(health.elapsed * 100) : undefined;
          const daysLeft = health.deadline !== undefined ? Math.ceil((health.deadline - now) / (24 * 3600 * 1000)) : undefined;
          let eta;
          if (health.status === 'starting') eta = t('stats.health.starting');
          else if (health.eta === undefined) eta = t('stats.health.noprogress');
          else {
            const late = Math.round((health.eta - health.deadline) / (24 * 3600 * 1000));
            const date = fmtDate(t, health.eta, { month: 'short', day: 'numeric' });
            eta = health.deadline === undefined ? t('stats.health.ontrack', { date })
              : late > 0 ? t('stats.health.behind', { date, count: late })
                : late < 0 ? t('stats.health.ahead', { date, count: -late })
                  : t('stats.health.ontrack', { date });
          }
          const start = fmtDate(t, Math.min(health.started ?? now, now), { month: 'short', day: 'numeric' });
          return h('div', { key: health.planId, className: 'dsh-plan-st-plan' },
            h('div', { className: 'dsh-plan-st-plan-main' },
              h('button', { type: 'button', className: 'dsh-plan-st-plan-title', onClick: () => props.onOpenPlan(health.planId) }, health.title),
              h('div', { className: 'dsh-plan-st-plan-meta' }, health.deadline !== undefined
                ? t('stats.health.meta', { start, deadline: fmtDate(t, health.deadline, { month: 'short', day: 'numeric' }), count: daysLeft })
                : t('stats.health.meta.nodeadline', { start })),
            ),
            h('div', { className: 'dsh-plan-st-plan-progress' },
              h('div', { className: 'dsh-plan-st-plan-progress-label' }, h('span', null, t('stats.health.steps', { done: health.done, total: health.total })), h('b', null, pct + '%')),
              h('div', { className: 'dsh-plan-st-progress' },
                h('i', { className: health.status === 'ahead' ? 'dsh-plan-st-progress-ahead' : health.status === 'behind' ? 'dsh-plan-st-progress-behind' : '', style: { width: pct + '%' } }),
                elapsed !== undefined ? h('span', { className: 'dsh-plan-st-progress-pace', style: { left: elapsed + '%' } }) : null,
              ),
            ),
            h('div', { className: 'dsh-plan-st-plan-eta' + (health.status === 'behind' ? ' dsh-plan-st-plan-eta-warn' : health.status === 'ahead' ? ' dsh-plan-st-plan-eta-ok' : '') }, eta),
          );
        })),
      );
    }

    /** The insight list: at most three sentences, each with its action. */
    function Insights(props) {
      const { t, stats } = props;
      const list = stats.insights.slice(0, 3);
      if (list.length === 0) return null;
      const kindOf = (id) => (id === 'plan-behind' || id === 'carry-over' ? 'plan' : id === 'q1-heavy' || id === 'q2-up' ? 'quad' : 'rhythm');
      return h('div', { className: 'dsh-plan-card dsh-plan-st-card dsh-plan-st-insights', 'aria-label': t('stats.insights.label') },
        list.map((insight) => {
          const raw = insight.params;
          const days = raw.eta !== undefined && raw.deadline !== undefined ? Math.max(0, Math.round((raw.eta - raw.deadline) / (24 * 3600 * 1000))) : 0;
          const params = { ...raw, days, deadline: raw.deadline !== undefined ? fmtDate(t, raw.deadline, { month: 'short', day: 'numeric' }) : undefined, eta: raw.eta !== undefined ? fmtDate(t, raw.eta, { month: 'short', day: 'numeric' }) : undefined };
          if (raw.key !== undefined && insight.id === 'peak-day') params.date = fmtDate(t, new Date(raw.key + 'T12:00:00').getTime(), { month: 'short', day: 'numeric' });
          if (insight.id === 'steady-weekday') params.weekday = t('stats.dow.short').split(',')[raw.weekday - 1];
          if (insight.id === 'gap-month') params.month = fmtDate(t, new Date(Number(raw.month.slice(0, 4)), Number(raw.month.slice(5, 7)) - 1, 1, 12).getTime(), { month: 'short' });
          return h('div', { key: insight.id, className: 'dsh-plan-st-insight' },
            h('span', { className: 'dsh-plan-st-insight-kind' }, t('stats.insight.kind.' + kindOf(insight.id))),
            h('div', { className: 'dsh-plan-st-insight-body' },
              t('stats.insight.' + insight.id, params),
              insight.id === 'plan-behind' ? h('span', { className: 'dsh-plan-st-insight-acts' },
                h('button', { type: 'button', className: 'dsh-plan-link', onClick: () => props.onOpenPlan(raw.planId) }, t('stats.insight.plan-behind.reschedule')),
                h('button', { type: 'button', className: 'dsh-plan-link', onClick: () => props.onAgent(raw.planId) }, t('stats.insight.plan-behind.agent')),
              ) : null,
              insight.id === 'carry-over' ? h('button', { type: 'button', className: 'dsh-plan-link', onClick: props.onToday }, t('stats.insight.carry-over.act')) : null,
              insight.id === 'q1-heavy' ? h('button', { type: 'button', className: 'dsh-plan-link', onClick: props.onOpenActive }, t('stats.insight.q1-heavy.act', { count: raw.q2Open })) : null,
              insight.id === 'peak-day' ? h('button', { type: 'button', className: 'dsh-plan-link', onClick: () => props.onOpenDay(raw.key) }, t('stats.insight.peak-day.act')) : null,
              insight.id === 'time-peak' ? h('button', { type: 'button', className: 'dsh-plan-link', onClick: props.onToday }, t('stats.insight.time-peak.act')) : null,
              insight.id === 'steady-weekday' ? h('button', { type: 'button', className: 'dsh-plan-link', onClick: props.onToday }, t('stats.insight.steady-weekday.act', { weekday: params.weekday })) : null,
              insight.id === 'gap-month' ? h('button', { type: 'button', className: 'dsh-plan-link', onClick: () => props.onOpenMonth(raw.month) }, t('stats.insight.gap-month.act', { month: params.month })) : null,
            ),
          );
        }),
      );
    }

    // ── The year view: a GitHub-style 53-week grid and the monthly bars ──

    /** The grid's geometry: 10px cells, 3px gaps, an 18px weekday-label column, a 16px month-label row. */
    const HEAT_CELL = 10;
    const HEAT_GAP = 3;
    const HEAT_STEP = HEAT_CELL + HEAT_GAP;
    const HEAT_LEFT = 18;
    const HEAT_TOP = 20;
    const DAY_MS = 24 * 3600 * 1000;

    /** Which heat level a day's count bins into (the Host's thresholds, mirrored for rendering). */
    function heatLevelOf(count, period) {
      const value = Number.isFinite(count) && count > 0 ? count : 0;
      if (period === 'year') return value >= 10 ? 4 : value >= 6 ? 3 : value >= 3 ? 2 : value >= 1 ? 1 : 0;
      return value >= 12 ? 4 : value >= 8 ? 3 : value >= 4 ? 2 : value >= 1 ? 1 : 0;
    }

    /**
     * The year heatmap: one column per week (Monday-start), one row per
     * weekday, five fixed heat levels, hatched days before the first record,
     * dimmed future days, today outlined. Hover or keyboard focus shows a
     * two-line tooltip (date · weekday · count, plus up to three task
     * titles); Enter or click opens that day; month labels open the month.
     * One roving tab stop keeps the grid out of the tab order.
     */
    function YearHeatmap(props) {
      const { t, stats, now, completions } = props;
      const dowNames = t('stats.dow.short').split(',');
      const todayStart = startOfDayLocal(now);
      const todayKey = dateKeyOf(now);
      // The grid starts on the Monday of the week holding January 1st.
      const origin = startOfDayLocal(addDays(stats.from, -((new Date(stats.from).getDay() + 6) % 7)));
      const byKey = new Map((stats.days ?? []).map((point) => [point.key, point]));
      const firstRecordedStart = stats.firstRecorded !== undefined ? startOfDayLocal(stats.firstRecorded) : undefined;
      const latestRecorded = stats.firstRecorded !== undefined ? addDays(todayStart, -1) : undefined;
      const defaultFocus = firstRecordedStart === undefined ? null
        : byKey.has(todayKey) ? todayKey : dateKeyOf(addDays(todayStart, -1));
      const [tip, setTip] = React.useState(null);
      const [focusKey, setFocusKey] = React.useState(null);
      const tipTimer = React.useRef(null);
      const showTip = (cell) => {
        if (tipTimer.current !== null) { clearTimeout(tipTimer.current); tipTimer.current = null; }
        setTip(cell);
      };
      const hideTipSoon = () => {
        if (tipTimer.current !== null) clearTimeout(tipTimer.current);
        tipTimer.current = setTimeout(() => { setTip(null); tipTimer.current = null; }, 160);
      };
      const columns = Math.ceil((stats.to - origin) / (7 * DAY_MS));
      const width = HEAT_LEFT + columns * HEAT_STEP - HEAT_GAP;
      const cells = [];
      for (let column = 0; column < columns; column += 1) {
        for (let row = 0; row < 7; row += 1) {
          const dayMs = origin + (column * 7 + row) * DAY_MS;
          if (dayMs >= stats.to) { cells.push(h('i', { key: 'out-' + column + '-' + row, className: 'dsh-plan-st-heat-out', 'aria-hidden': true })); continue; }
          const key = dateKeyOf(dayMs);
          const point = byKey.get(key) ?? { key, count: 0, onTime: 0, late: 0 };
          const recorded = firstRecordedStart !== undefined && dayMs >= firstRecordedStart && dayMs <= now;
          const future = dayMs > now;
          const isToday = key === todayKey;
          const level = heatLevelOf(point.count, 'year');
          const classes = ['dsh-plan-st-heat-cell'];
          if (level > 0) classes.push('dsh-plan-st-heat-l' + level);
          if (!recorded && !future) classes.push('dsh-plan-st-heat-norecord');
          if (future) classes.push('dsh-plan-st-heat-future');
          if (isToday) classes.push('dsh-plan-st-heat-today');
          const focusable = recorded || isToday;
          const tabbable = focusable && key === (focusKey ?? defaultFocus);
          const cell = { key, column, row, point, isToday, dayMs };
          cells.push(h('i', {
            key,
            className: classes.join(' '),
            style: { '--heat-level': level },
            role: 'gridcell',
            'aria-label': recorded || isToday ? t('stats.heat.cell', { date: fmtDate(t, dayMs, { month: 'short', day: 'numeric' }), count: point.count }) : undefined,
            'aria-describedby': focusable ? 'plan-heat-level-' + level : undefined,
            'aria-hidden': focusable ? undefined : true,
            tabIndex: tabbable ? 0 : -1,
            'data-key': key,
            onMouseEnter: focusable ? () => { showTip(cell); } : undefined,
            onMouseLeave: hideTipSoon,
            onFocus: focusable ? () => { setFocusKey(key); showTip(cell); } : undefined,
            onClick: focusable ? () => { props.onOpenDay(key); } : undefined,
          }));
        }
      }
      // Month labels sit at the first week column of each month and open that month.
      const year = new Date(stats.from).getFullYear();
      const monthLabels = [];
      for (let month = 0; month < 12; month += 1) {
        const first = new Date(year, month, 1, 12).getTime();
        const column = Math.floor((startOfDayLocal(first) - origin) / (7 * DAY_MS));
        const key = year + '-' + String(month + 1).padStart(2, '0');
        monthLabels.push(h('button', {
          key,
          type: 'button',
          className: 'dsh-plan-st-heat-month',
          style: { left: (HEAT_LEFT + column * HEAT_STEP) + 'px' },
          'aria-label': fmtDate(t, first, { month: 'long', year: 'numeric' }),
          onClick: () => { props.onOpenMonth(key); },
        }, fmtDate(t, first, { month: 'short' })));
      }
      const activeKey = focusKey ?? defaultFocus;
      const moveFocus = (key, deltaColumn, deltaRow) => {
        let next = addDays(new Date(key + 'T12:00:00').getTime(), deltaColumn * 7 + deltaRow);
        for (let guard = 0; guard < 400; guard += 1) {
          const nextKey = dateKeyOf(next);
          const inRange = next >= (firstRecordedStart ?? 0) && next <= now;
          if (inRange && next < stats.to) {
            setFocusKey(nextKey);
            const cell = { key: nextKey, column: Math.floor((startOfDayLocal(next) - origin) / (7 * DAY_MS)), row: (new Date(next).getDay() + 6) % 7, point: byKey.get(nextKey) ?? { count: 0 }, isToday: nextKey === todayKey, dayMs: next };
            setTip(cell);
            return;
          }
          next = addDays(next, deltaColumn * 7 + deltaRow || 1);
        }
      };
      const onKeyDown = (event) => {
        if (activeKey === null) return;
        const date = new Date(activeKey + 'T12:00:00');
        const row = (date.getDay() + 6) % 7;
        let handled = true;
        if (event.key === 'ArrowLeft') moveFocus(activeKey, -1, 0);
        else if (event.key === 'ArrowRight') moveFocus(activeKey, 1, 0);
        else if (event.key === 'ArrowUp') moveFocus(activeKey, 0, -1);
        else if (event.key === 'ArrowDown') moveFocus(activeKey, 0, 1);
        else if (event.key === 'PageUp') moveFocus(activeKey, 0, -row);
        else if (event.key === 'PageDown') moveFocus(activeKey, 0, 6 - row);
        else if (event.key === 'Home') { const first = new Date(activeKey + 'T12:00:00'); first.setDate(first.getDate() - row); setFocusKey(dateKeyOf(first)); setTip({ key: dateKeyOf(first), column: Math.floor((startOfDayLocal(first.getTime()) - origin) / (7 * DAY_MS)), row: 0, point: byKey.get(dateKeyOf(first)) ?? { count: 0 }, isToday: false, dayMs: first.getTime() }); }
        else if (event.key === 'End') { const last = new Date(activeKey + 'T12:00:00'); last.setDate(last.getDate() + 6 - row); const lastKey = dateKeyOf(last); if (last.getTime() <= now) { setFocusKey(lastKey); setTip({ key: lastKey, column: Math.floor((startOfDayLocal(last.getTime()) - origin) / (7 * DAY_MS)), row: 6, point: byKey.get(lastKey) ?? { count: 0 }, isToday: false, dayMs: last.getTime() }); } }
        else if (event.key === 'Enter') props.onOpenDay(activeKey);
        else if (event.key === 'Escape') { setTip(null); event.stopPropagation(); return; }
        else handled = false;
        if (handled) { event.preventDefault(); event.stopPropagation(); }
      };
      // The tooltip: two lines, above the cell (below it on the top rows).
      let tooltip = null;
      if (tip !== null) {
        const dayStart = startOfDayLocal(tip.dayMs);
        const titles = (Array.isArray(completions) ? completions : [])
          .filter((entry) => entry.kind !== 'skip' && typeof entry.at === 'number' && startOfDayLocal(entry.at) === dayStart)
          .map((entry) => entry.text)
          .filter((text) => typeof text === 'string' && text !== '')
          .slice(0, 3);
        const more = Math.max(0, tip.point.count - titles.length);
        const below = tip.row <= 1;
        const left = Math.min(width - 70, Math.max(70, HEAT_LEFT + tip.column * HEAT_STEP + HEAT_CELL / 2));
        const top = below ? HEAT_TOP + tip.row * HEAT_STEP + HEAT_CELL + 10 : HEAT_TOP + tip.row * HEAT_STEP - 10;
        tooltip = h('div', {
          className: 'dsh-plan-st-heat-tip' + (below ? ' dsh-plan-st-heat-tip-below' : ''),
          style: { left: left + 'px', top: top + 'px' },
          role: 'tooltip',
          onMouseEnter: () => { showTip(tip); },
          onMouseLeave: () => { setTip(null); },
        },
          h('div', { className: 'dsh-plan-st-heat-tip-main' }, t(tip.isToday ? 'stats.heat.tip.today' : 'stats.heat.tip', {
            date: fmtDate(t, tip.dayMs, { month: 'short', day: 'numeric' }),
            weekday: dowNames[tip.row],
            count: tip.point.count,
          })),
          titles.length > 0 ? h('div', { className: 'dsh-plan-st-heat-tip-list' }, titles.join(' · '), more > 0 ? ' · ' + t('stats.heat.tip.more', { count: more }) : '') : null,
        );
      }
      // The hidden level descriptions the cells point at.
      const levelIds = h('span', { className: 'dsh-plan-sr-only' }, [0, 1, 2, 3, 4].map((level) => h('span', { key: level, id: 'plan-heat-level-' + level }, t('stats.heat.level.' + level))));
      return h('div', { className: 'dsh-plan-st-heatwrap' },
        levelIds,
        h('div', { className: 'dsh-plan-st-heatbox', style: { width: width + 'px' }, role: 'grid', 'aria-label': t('stats.heat.grid', { year, weeks: columns }), 'aria-rowcount': 7, 'aria-colcount': columns, onKeyDown },
          h('div', { className: 'dsh-plan-st-heat-months', 'aria-hidden': true }, monthLabels),
          h('div', { className: 'dsh-plan-st-heat-wd', 'aria-hidden': true }, [0, 2, 4].map((row) => h('span', { key: row, style: { top: (row * HEAT_STEP) + 'px' } }, dowNames[row]))),
          h('div', { className: 'dsh-plan-st-heat' }, cells),
          tooltip,
        ),
      );
    }

    /** The twelve monthly bars of the year view: on-time and late stacked, hatched before the first record. */
    function MonthlyBars(props) {
      const { t, stats, now } = props;
      const points = stats.trend;
      const max = Math.max(1, ...points.map((point) => point.count));
      const firstMonth = stats.firstRecorded !== undefined ? dateKeyOf(stats.firstRecorded).slice(0, 7) : undefined;
      const currentMonth = dateKeyOf(now).slice(0, 7);
      const year = new Date(stats.from).getFullYear();
      let peak = points[0];
      for (const point of points) if (point.count > peak.count) peak = point;
      const monthName = (key) => Number(key.slice(5, 7));
      return h('div', null,
        h('div', { className: 'dsh-plan-st-months', role: 'img', 'aria-label': points.map((point) => monthName(point.key) + ': ' + point.count).join(', ') },
          points.map((point) => {
            const norecord = firstMonth === undefined || point.key < firstMonth;
            const future = point.key > currentMonth;
            const month = monthName(point.key);
            const height = norecord ? 2 : Math.max(2, Math.round((point.count / max) * 100));
            const tip = norecord ? t('stats.months.norecord', { month })
              : point.key === currentMonth ? t('stats.months.until', { month, count: point.count, day: new Date(now).getDate() })
                : point.key === firstMonth ? t('stats.months.tip', { month, count: point.count, day: new Date(stats.firstRecorded).getDate() })
                  : month + ': ' + point.count;
            return h('div', { key: point.key, className: 'dsh-plan-st-month' + (norecord ? ' dsh-plan-st-month-norecord' : '') + (future ? ' dsh-plan-st-month-future' : ''), title: tip },
              h('i', { style: { height: height + '%' } }, point.late > 0 ? h('b', { className: 'dsh-plan-st-month-late', style: { height: Math.round((point.late / Math.max(1, point.count)) * 100) + '%' } }) : null),
              norecord ? null : h('b', { className: 'dsh-plan-st-month-n' }, String(point.count)),
              h('span', null, fmtDate(t, new Date(year, month - 1, 1, 12).getTime(), { month: 'short' })),
            );
          }),
        ),
        h('div', { className: 'dsh-plan-st-foot' },
          h('span', null, peak.count > 0 ? t('stats.months.until', { month: monthName(peak.key), count: peak.count, day: new Date(now).getDate() }) : ''),
          h('span', { className: 'dsh-plan-st-muted' }, t('stats.months.late')),
        ),
      );
    }

    /** The year's streak card: active days, the current streak, the best streak. */
    function YearStreakCard(props) {
      const { t, stats } = props;
      const cell = (value, label) => h('div', { key: label, className: 'dsh-plan-st-day dsh-plan-st-day-done dsh-plan-st-year-cell' }, h('i', null, String(value)), h('span', null, label));
      return h('div', { className: 'dsh-plan-card dsh-plan-st-card' },
        h('div', { className: 'dsh-plan-st-card-head' }, h('span', { className: 'dsh-plan-st-card-title' }, t('stats.streak.title'), h('small', null, String(new Date(stats.from).getFullYear())))),
        h('div', { className: 'dsh-plan-st-days dsh-plan-st-year-days' },
          cell(stats.kpis.activeDays, t('stats.streak.year.active')),
          cell(stats.streak, t('stats.streak.year.current')),
          cell(stats.longestStreak, t('stats.streak.year.longest')),
        ),
        h('div', { className: 'dsh-plan-st-streak-foot' }, h('span', null, t('stats.streak.days', { done: stats.kpis.activeDays, total: stats.kpis.scheduledDays }))),
      );
    }

    /** The Stats tab: KPI strip, trend or heatmap, streak, quadrants, groups, health, insights. */
    function StatsTab(props) {
      const { t, stats, state, period, now } = props;
      if (state === 'local') return h('p', { className: 'dsh-plan-note', role: 'status' }, t('stats.local'));
      if (state === 'error') return h('p', { className: 'dsh-plan-note', role: 'status' }, t('error.action'));
      if (state !== 'ready' || stats === null) return h('p', { className: 'dsh-plan-note', role: 'status' }, t('loading'));
      const lowData = stats.recordedDays < 7;
      const isCurrent = statsAnchorIsCurrent(period, stats.anchor, now);
      const weekNumber = period === 'week' ? Number(isoWeekKey(stats.from).slice(6)) : undefined;
      const unit = (kind) => kind === 'planned' ? t('stats.unit.hours') : kind === 'completed' ? t('stats.unit.items') : '%';
      const valueOf = (kind) => kind === 'completed' ? String(stats.kpis.completed)
        : kind === 'planned' ? String(Math.round((stats.kpis.plannedMinutes / 60) * 10) / 10)
          : String(kind === 'completionRate' ? stats.kpis.completionRate.pct : stats.kpis.onTimeRate.pct);
      const kpi = (kind, label, hint) => h(StatsKpi, {
        key: kind, t, label, hint,
        value: valueOf(kind) === 'undefined' ? '—' : valueOf(kind),
        unit: valueOf(kind) === 'undefined' ? undefined : unit(kind),
        detail: kpiDetail(t, stats, kind),
      });
      const tagMax = Math.max(1, ...stats.tags.map((one) => one.count));
      const planMax = Math.max(1, ...stats.plans.map((one) => one.count));
      const trend = stats.trend.filter((point) => point.key <= dateKeyOf(now) && point.count > 0);
      return h('div', { className: 'dsh-plan-st', 'data-testid': 'plan-stats' },
        h('div', { className: 'dsh-plan-st-range' },
          h('div', { className: 'dsh-plan-st-range-title' }, statsRangeLabel(t, stats),
            period === 'week' ? h('small', null, t('stats.week.number', { number: weekNumber })) : null,
            h('small', null, isCurrent ? t('stats.until.today', { date: fmtDate(t, now, { month: 'short', day: 'numeric' }) }) : t('stats.recorded', { count: stats.recordedDays })),
          ),
          h('div', { className: 'dsh-plan-st-range-nav' },
            !isCurrent ? h('button', { type: 'button', className: 'dsh-plan-link', onClick: props.onBack }, t('stats.back.' + period)) : null,
            h('button', { type: 'button', className: 'dsh-plan-ghostbtn', 'aria-label': t('stats.prev.' + period), title: t('stats.prev.' + period), onClick: () => props.onShift(-1) }, h(StatsChevron, { dir: 'left' })),
            h('button', { type: 'button', className: 'dsh-plan-ghostbtn', 'aria-label': t('stats.next.' + period), title: t('stats.next.' + period), disabled: isCurrent, onClick: () => props.onShift(1) }, h(StatsChevron, { dir: 'right' })),
          ),
        ),
        h('div', { className: 'dsh-plan-st-kpis' },
          kpi('completed', t('stats.kpi.completed')),
          kpi('planned', t('stats.kpi.planned'), t('stats.kpi.planned.hint')),
          kpi('completionRate', t('stats.kpi.completionRate'), t('stats.kpi.completionRate.hint')),
          kpi('onTimeRate', t('stats.kpi.onTimeRate'), t('stats.kpi.onTimeRate.hint')),
        ),
        // The year view leads with the full-width 53-week grid.
        period === 'year' && !lowData ? h('div', { className: 'dsh-plan-card dsh-plan-st-card dsh-plan-st-heat-card' },
          h('div', { className: 'dsh-plan-st-card-head' },
            h('span', { className: 'dsh-plan-st-card-title' }, t('stats.heat.title'), h('small', null, t('stats.heat.sub'))),
            h('span', { className: 'dsh-plan-st-muted dsh-plan-st-heat-hint' }, t('stats.heat.hint')),
          ),
          h(YearHeatmap, { t, stats, now, completions: props.completions, onOpenDay: props.onOpenDay, onOpenMonth: props.onOpenMonth }),
          h('div', { className: 'dsh-plan-st-heat-foot' },
            h('span', null, t('stats.heat.summary', { total: stats.kpis.completed, active: stats.kpis.activeDays, longest: stats.longestStreak })),
            h('div', { className: 'dsh-plan-st-heat-legend' },
              h('span', null, t('stats.legend.less')), [0, 1, 2, 3, 4].map((level) => h('i', { key: level, className: level > 0 ? 'dsh-plan-st-heat-l' + level : '' })),
              h('span', null, t('stats.legend.more')), h('span', { className: 'dsh-plan-st-heat-legend-right' }, t('stats.heat.legend.norecord')),
            ),
          ),
        ) : null,
        h('div', { className: 'dsh-plan-st-two' },
          lowData
            ? h('div', { className: 'dsh-plan-card dsh-plan-st-card dsh-plan-st-empty' },
              h('h3', null, t('stats.needmore.title', { count: 7 - stats.recordedDays })),
              h('p', null, t('stats.needmore.body', { days: trend.length > 0 ? trend.map((point) => fmtDate(t, new Date(point.key + 'T12:00:00').getTime(), { month: 'short', day: 'numeric' }) + ' ' + point.count).join('、') : t('stats.needmore.none') })),
              h('button', { type: 'button', className: 'dsh-plan-btn', onClick: props.onBackToToday }, t('stats.needmore.goto')),
            )
            : period === 'week'
              ? h('div', { className: 'dsh-plan-card dsh-plan-st-card dsh-plan-st-chart-card' },
                h('div', { className: 'dsh-plan-st-card-head' },
                  h('span', { className: 'dsh-plan-st-card-title' }, t('stats.trend.title'), h('small', null, t('stats.trend.sub'))),
                  h('span', { className: 'dsh-plan-st-legend' }, h('span', null, h('i', { className: 'dsh-plan-st-legend-ontime' }), t('stats.legend.ontime')), h('span', null, h('i', { className: 'dsh-plan-st-legend-late' }), t('stats.legend.late'))),
                ),
                h(TrendChart, { t, stats, now }),
              )
              : period === 'month'
                ? h('div', { className: 'dsh-plan-card dsh-plan-st-card' },
                  h('div', { className: 'dsh-plan-st-card-head' }, h('span', { className: 'dsh-plan-st-card-title' }, t('stats.trend.title'), h('small', null, statsRangeLabel(t, stats)))),
                  h(HeatCalendar, { t, stats, now }),
                )
                : h('div', { className: 'dsh-plan-st-col' },
                  h('div', { className: 'dsh-plan-card dsh-plan-st-card dsh-plan-st-months-card' },
                    h('div', { className: 'dsh-plan-st-card-head' },
                      h('span', { className: 'dsh-plan-st-card-title' }, t('stats.months.title'), h('small', null, t('stats.months.late'))),
                    ),
                    h(MonthlyBars, { t, stats, now }),
                  ),
                  // Under the bars: the year's tag breakdown, so the left column
                  // stands level with the streak + quadrants stack beside it.
                  h('div', { className: 'dsh-plan-card dsh-plan-st-card dsh-plan-st-col-grow' },
                    h('div', { className: 'dsh-plan-st-card-head' }, h('span', { className: 'dsh-plan-st-card-title' }, t('stats.tags.title')), h('button', { type: 'button', className: 'dsh-plan-link', onClick: props.onViewAll }, t('stats.groups.viewall'))),
                    h('div', { className: 'dsh-plan-st-hbars' }, stats.tags.slice(0, 5).map((one) => h(BarRow, {
                      key: one.key, label: one.key === '' ? t('stats.groups.untagged') : '#' + one.key, count: one.count, max: tagMax, total: stats.kpis.completed,
                      onClick: one.key === '' ? undefined : () => props.onTag(one.key),
                    }))),
                  ),
                ),
          h('div', { className: 'dsh-plan-st-side' },
            period === 'week' ? h(StreakCard, { t, stats, now }) : null,
            period === 'year' && !lowData ? h(YearStreakCard, { t, stats }) : null,
            h(QuadCard, { t, stats, lowData }),
            period === 'month' && !lowData ? h('div', { className: 'dsh-plan-card dsh-plan-st-card' },
              h('div', { className: 'dsh-plan-st-card-head' }, h('span', { className: 'dsh-plan-st-card-title' }, t('stats.hours.title'), h('span', { className: 'dsh-plan-st-hint', title: t('stats.hours.hint') }, '?'))),
              h(HoursChart, { t, stats }),
            ) : null,
          ),
        ),
        !lowData && period === 'week' ? h('div', { className: 'dsh-plan-st-two' },
          h('div', { className: 'dsh-plan-card dsh-plan-st-card' },
            h('div', { className: 'dsh-plan-st-card-head' }, h('span', { className: 'dsh-plan-st-card-title' }, t('stats.tags.title')), h('button', { type: 'button', className: 'dsh-plan-link', onClick: props.onViewAll }, t('stats.groups.viewall'))),
            h('div', { className: 'dsh-plan-st-hbars' }, stats.tags.slice(0, 5).map((one) => h(BarRow, {
              key: one.key, label: one.key === '' ? t('stats.groups.untagged') : '#' + one.key, count: one.count, max: tagMax, total: stats.kpis.completed,
              onClick: one.key === '' ? undefined : () => props.onTag(one.key),
            }))),
          ),
          h('div', { className: 'dsh-plan-card dsh-plan-st-card' },
            h('div', { className: 'dsh-plan-st-card-head' }, h('span', { className: 'dsh-plan-st-card-title' }, t('stats.plans.title'))),
            h('div', { className: 'dsh-plan-st-hbars' }, stats.plans.slice(0, 5).map((one) => h(BarRow, {
              key: one.planId ?? 'none', label: one.planId === undefined ? t('stats.groups.noplan') : one.title, count: one.count, max: planMax, total: stats.kpis.completed,
              onClick: one.planId === undefined ? undefined : () => props.onOpenPlan(one.planId),
            }))),
          ),
        ) : null,
        period !== 'week' ? h(PlanHealth, { t, stats, now, onOpenPlans: props.onOpenPlans, onOpenPlan: props.onOpenPlan }) : null,
        h(Insights, { t, stats, onOpenPlan: props.onOpenPlan, onAgent: props.onAgent, onToday: props.onToday, onOpenActive: props.onOpenActive, onOpenDay: props.onOpenDay, onOpenMonth: props.onOpenMonth }),
        h('div', { className: 'dsh-plan-st-method' },
          h('span', null, t('stats.method')),
          h('button', { type: 'button', className: 'dsh-plan-link', 'data-testid': 'plan-stats-method', onClick: props.onMethod }, t('stats.method.link')),
        ),
      );
    }

    /** Whether a viewed period holds `now` (the › arrow is disabled and "back" hidden then). */
    function statsAnchorIsCurrent(period, anchor, now) {
      const range = periodRangeOf(period, anchor);
      return now >= range.from && now < range.to;
    }

    /** The weekly review sheet: three numbers, what went well, worth noting, next week, carry-over. */
    function ReviewSheet(props) {
      const { t, stats } = props;
      const points = reviewPoints(stats);
      const rate = stats.kpis.completionRate;
      const previous = stats.previous;
      const delta = previous !== null ? stats.kpis.completed - previous.completed : 0;
      const scheduledDays = Math.max(stats.kpis.activeDays, stats.kpis.scheduledDays);
      return h('div', { className: 'dsh-plan-rv-overlay', role: 'presentation', onClick: props.onClose },
        h('section', { className: 'dsh-plan-rv', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'plan-review-title', onClick: (event) => event.stopPropagation() },
          h('div', { className: 'dsh-plan-rv-head' },
            h('div', null,
              h('div', { className: 'dsh-plan-rv-eyebrow' }, t('review.eyebrow', { range: statsRangeLabel(t, stats) })),
              h('h2', { className: 'dsh-plan-rv-title', id: 'plan-review-title' }, t('review.title', { count: stats.kpis.completed })),
            ),
            h('button', { type: 'button', className: 'dsh-plan-ghostbtn', 'aria-label': t('review.close'), onClick: props.onClose }, '×'),
          ),
          h('div', { className: 'dsh-plan-rv-body' },
            h('div', { className: 'dsh-plan-rv-recap' },
              h('div', null, h('div', { className: 'dsh-plan-rv-n' }, String(stats.kpis.completed), h('small', null, t('stats.unit.items'))), h('div', { className: 'dsh-plan-rv-l' }, t('review.completed')),
                h('div', { className: 'dsh-plan-rv-d' }, previous === null ? '' : delta > 0 ? t('review.completed.more', { count: delta }) : delta < 0 ? t('review.completed.fewer', { count: -delta }) : t('review.completed.same'))),
              h('div', null, h('div', { className: 'dsh-plan-rv-n' }, rate.pct !== undefined ? String(rate.pct) : rate.done + '/' + rate.scheduled, h('small', null, rate.pct !== undefined ? '%' : '')), h('div', { className: 'dsh-plan-rv-l' }, t('review.rate', { scheduled: rate.scheduled })),
                h('div', { className: 'dsh-plan-rv-d' }, previous !== null && previous.completionRate.pct !== undefined ? t('review.rate.delta', { pct: previous.completionRate.pct }) : '')),
              h('div', null, h('div', { className: 'dsh-plan-rv-n' }, String(stats.kpis.activeDays), h('small', null, t('stats.unit.days'))), h('div', { className: 'dsh-plan-rv-l' }, t('review.active')),
                h('div', { className: 'dsh-plan-rv-d' }, scheduledDays > stats.kpis.activeDays ? t('review.active.rest') : t('review.active.none'))),
            ),
            h('div', { className: 'dsh-plan-rv-section' },
              h('div', { className: 'dsh-plan-rv-h dsh-plan-rv-h-ok' }, t('review.good')),
              h('ul', { className: 'dsh-plan-rv-list' }, points.good.map((point) => h('li', { key: point.key, className: 'dsh-plan-rv-ok' }, t(point.key, point.params)))),
            ),
            h('div', { className: 'dsh-plan-rv-section' },
              h('div', { className: 'dsh-plan-rv-h dsh-plan-rv-h-warn' }, t('review.note')),
              h('ul', { className: 'dsh-plan-rv-list' }, points.note.map((point) => h('li', { key: point.key }, t(point.key, point.params)))),
            ),
            h('div', { className: 'dsh-plan-rv-section' },
              h('div', { className: 'dsh-plan-rv-h' }, t('review.next')),
              h('ul', { className: 'dsh-plan-rv-list' }, points.next.map((point) => h('li', { key: point.key }, t(point.key, point.params)))),
              stats.carryOver.open > 0 ? h('div', { className: 'dsh-plan-rv-carry' },
                h('span', null, t('review.carry', { open: stats.carryOver.open, overdue: stats.carryOver.overdue })),
                h('span', { className: 'dsh-plan-rv-carry-acts' },
                  h('button', { type: 'button', className: 'dsh-plan-link', onClick: props.onViewCarry }, t('review.carry.view')),
                  h('button', { type: 'button', className: 'dsh-plan-ghostbtn', onClick: props.onCarry }, t('review.carry.act')),
                ),
              ) : null,
            ),
          ),
          h('div', { className: 'dsh-plan-rv-foot' },
            h('span', { className: 'dsh-plan-st-muted' }, t('review.auto')),
            h('span', { className: 'dsh-plan-rv-foot-r' },
              h('button', { type: 'button', className: 'dsh-plan-ghostbtn', onClick: props.onClose }, t('review.close')),
              h('button', { type: 'button', className: 'dsh-plan-btn', onClick: props.onAgent }, t('review.agent')),
            ),
          ),
        ),
      );
    }

    function PlanPanel(props) {
      const { t } = props;
      // The legacy copy paints instantly; the shared list replaces it on load.
      const [todos, setTodos] = React.useState(loadLocalTodos);
      const [plans, setPlans] = React.useState([]);
      const [mode, setMode] = React.useState('loading');
      const [tab, setTab] = React.useState('today');
      const [filter, setFilter] = React.useState('all');
      // The All tab's live text filter over text, notes, and plan titles.
      const [search, setSearch] = React.useState('');
      // The "+" composer: whether the popover is open and which form it shows.
      const [composerOpen, setComposerOpen] = React.useState(false);
      const [composerMode, setComposerMode] = React.useState('todo');
      const [actionError, setActionError] = React.useState(false);
      const [migrating, setMigrating] = React.useState(false);
      const [now, setNow] = React.useState(() => Date.now());
      // The todo row whose due time is being edited: { id, value } with the
      // datetime-local string, or null when no editor is open.
      const [dueEdit, setDueEdit] = React.useState(null);
      // The plan card whose deadline is being edited, same shape.
      const [deadlineEdit, setDeadlineEdit] = React.useState(null);
      // The expanded plan card's id, or null when all cards are folded.
      const [expandedPlanId, setExpandedPlanId] = React.useState(null);
      // The expanded plan whose "add a step" ghost row has been clicked and
      // turned into the inline composer, or null when every card shows the
      // row. Expanding a card alone never sets this: reading stays reading.
      const [stepQuickPlanId, setStepQuickPlanId] = React.useState(null);
      // The trashed records the route reports, newest deletion first.
      const [trash, setTrash] = React.useState([]);
      // The plan generator's records, newest first; the wizard follows one by id.
      const [generations, setGenerations] = React.useState([]);
      // The completion ledger (schema v12) and the panel's durable preferences.
      const [completions, setCompletions] = React.useState([]);
      const [prefs, setPrefs] = React.useState({});
      // The Stats tab: period, viewed period (null = the current one), its numbers, and the review sheet.
      const [statsPeriod, setStatsPeriod] = React.useState('week');
      const [statsAnchor, setStatsAnchor] = React.useState(null);
      const [statsData, setStatsData] = React.useState(null);
      const [statsState, setStatsState] = React.useState('loading');
      // The "what every number counts" dialog behind the tab's method link.
      const [methodOpen, setMethodOpen] = React.useState(false);
      const [review, setReview] = React.useState(null);
      const [wizardId, setWizardId] = React.useState(null);
      // The day the Today tab is viewing: null means today itself.
      const [viewDay, setViewDay] = React.useState(null);
      // The todo whose text/notes are being edited inline: { id, text, notes }.
      const [textEdit, setTextEdit] = React.useState(null);
      // The plan whose title is being edited inline: { id, value }.
      const [planTitleEdit, setPlanTitleEdit] = React.useState(null);
      // The plan whose deletion is being confirmed: { id }, or null.
      const [planRemoveAsk, setPlanRemoveAsk] = React.useState(null);
      // The most recent deletion offered for one-click undo: { id, title, skipped? }.
      const [undoState, setUndoState] = React.useState(null);
      // The Today tab folds its done items behind one toggle; false = folded.
      const [doneOpen, setDoneOpen] = React.useState(false);
      // The overdue triage folds the same way, to a single row: it is a
      // reminder, not the day's agenda, so it stays out of the way until opened.
      const [overdueOpen, setOverdueOpen] = React.useState(false);
      // The quadrant layout's unsorted inbox folds too: one row and how many
      // more are waiting, so the matrix stays near the top of the panel.
      const [unsortedOpen, setUnsortedOpen] = React.useState(false);
      // The multi-select set of todo ids the batch bar acts on.
      const [selection, setSelection] = React.useState(() => new Set());
      // The keyboard-focused row's id (a todo or a plan card); null = none.
      const [kbdId, setKbdId] = React.useState(null);
      // The shortcuts-help popover.
      const [kbdHelpOpen, setKbdHelpOpen] = React.useState(false);
      // The latest in-panel start/due toast: { text, tag }; auto-dismisses.
      const [notice, setNotice] = React.useState(null);
      // Hides the browser-notification ask after one request, whatever the answer.
      const [notifyAsked, setNotifyAsked] = React.useState(false);
      // The heading's upcoming-reminders popover.
      const [remindOpen, setRemindOpen] = React.useState(false);
      // The companion's status (quick-host.js status route): whether its
      // native toasts carry the reminders, so the panel need not duplicate
      // them with browser notifications. null until (and unless) read.
      const [companion, setCompanion] = React.useState(null);
      // Newest reminder stamp seen per todo id (over its anchors): a value
      // that grew since the last render, and is recent, is a reminder the
      // Host delivered just now.
      const seenRemindedRef = React.useRef(new Map());
      // The All tab's search box, focused by the "/" shortcut.
      const searchRef = React.useRef(null);
      // The panel root. It is focusable by click and by code but never by Tab,
      // so a click anywhere on the panel lands focus on it and the single-key
      // shortcuts answer right away — instead of only while some button inside
      // happens to hold focus.
      const rootRef = React.useRef(null);
      React.useEffect(() => {
        // Opening the panel from the sidebar leaves focus on the sidebar entry;
        // bring it here so the first key already works. A text field that holds
        // focus (the chat composer) keeps it.
        const root = rootRef.current;
        if (root === null) return;
        const active = document.activeElement;
        const editable = active !== null && active instanceof HTMLElement
          && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable === true);
        if (!editable) root.focus({ preventScroll: true });
      }, []);
      // Focus that leaves with a removed element comes back. A dialog's
      // autofocus input (N, then Esc) or a button whose row leaves the list
      // (complete, postpone) takes the focus with it when React removes it:
      // the browser then focuses nothing at all, and no key reaches the panel.
      // Whether focus lives inside the panel is tracked here — a removal keeps
      // that flag, a deliberate move away (Tab out, focus() into the chat, a
      // click on a non-focusable spot outside) clears it — and after every
      // commit a panel that should hold focus but lost it gets it back.
      const focusInsideRef = React.useRef(false);
      React.useEffect(() => {
        const root = rootRef.current;
        if (root === null) return;
        const onFocusIn = () => { focusInsideRef.current = true; };
        const onFocusOut = (event) => {
          const next = event.relatedTarget;
          // A move within the panel changes nothing; a move to an element
          // outside is deliberate.
          if (next !== null) {
            if (!root.contains(next)) focusInsideRef.current = false;
            return;
          }
          // relatedTarget is null when the focused element is being removed
          // (it is still connected while the event fires) and when a click on
          // a non-focusable spot drops the focus: only the removal keeps the
          // flag, and that is visible once the current task has finished.
          const leaving = event.target;
          queueMicrotask(() => { if (leaving.isConnected) focusInsideRef.current = false; });
        };
        root.addEventListener('focusin', onFocusIn);
        root.addEventListener('focusout', onFocusOut);
        return () => {
          root.removeEventListener('focusin', onFocusIn);
          root.removeEventListener('focusout', onFocusOut);
        };
      }, []);
      React.useEffect(() => {
        const root = rootRef.current;
        if (root === null || !focusInsideRef.current || document.activeElement !== document.body) return;
        root.focus({ preventScroll: true });
      });
      // The keyboard cursor is per view: a row focused in one tab must not be
      // completed by a key pressed in another.
      React.useEffect(() => { setKbdId(null); }, [tab]);
      // The pinned-group drag reorder: the dragged id and the drop target.
      const dragPinnedRef = React.useRef(null);
      const [dragOverPinned, setDragOverPinned] = React.useState(null);
      // The calendar tab's viewed month: year*12 + monthIndex.
      const [calMonth, setCalMonth] = React.useState(() => {
        const nowDate = new Date();
        return nowDate.getFullYear() * 12 + nowDate.getMonth();
      });
      // The calendar drag: the dragged todo id, the hovered day, the tray.
      const calDragRef = React.useRef(null);
      const [calDragOver, setCalDragOver] = React.useState(null);
      const [calDragOverUndated, setCalDragOverUndated] = React.useState(false);
      // The All tab's paste-to-import popover.
      const [importOpen, setImportOpen] = React.useState(false);
      // The per-row quadrant picker: the todo id plus the fixed anchor point.
      const [prioPick, setPrioPick] = React.useState(null);
      // The Today tab's layout: 'timeline' or 'quadrant', remembered per browser.
      const [todayLayout, setTodayLayout] = React.useState(() => {
        try {
          return window.localStorage.getItem('dsh.plan-assistant.layout') === 'quadrant' ? 'quadrant' : 'timeline';
        } catch (_error) {
          return 'timeline';
        }
      });
      // The quadrant board's drag: the dragged todo id and the hovered target.
      const quadDragRef = React.useRef(null);
      const [quadDragOver, setQuadDragOver] = React.useState(null);
      // The hover tooltip: one row's title plus its full content.
      const [hoverTip, setHoverTip] = React.useState(null);
      const hoverTipTimer = React.useRef(null);
      const revRef = React.useRef(0);
      const migratedRef = React.useRef(false);

      /** Adopt a route response unless a newer one has already landed. */
      function applyResponse(body) {
        if (body === null || typeof body !== 'object' || !Array.isArray(body.todos)) return;
        if (typeof body.rev !== 'number' || body.rev < revRef.current) return;
        revRef.current = body.rev;
        setTodos(body.todos);
        if (Array.isArray(body.plans)) setPlans(body.plans);
        setTrash(Array.isArray(body.trash) ? body.trash : []);
        if (Array.isArray(body.generations)) setGenerations(body.generations);
        setCompletions(Array.isArray(body.completions) ? body.completions : []);
        if (body.prefs !== null && typeof body.prefs === 'object') setPrefs(body.prefs);
      }

      /** Move this browser's legacy items into the shared list, once. */
      async function migrate(body) {
        if (migratedRef.current) return;
        migratedRef.current = true;
        const local = loadLocalTodos();
        if (local.length === 0) return;
        try {
          // The first browser to arrive seeds the shared list; once it holds
          // data, a later browser's legacy copy steps aside, parked rather
          // than destroyed so its data stays recoverable.
          const planCount = Array.isArray(body.plans) ? body.plans.length : 0;
          if (body.todos.length === 0 && planCount === 0) {
            setMigrating(true);
            try {
              applyResponse(await apiPost({ action: 'replaceAll', items: local }));
            } finally {
              setMigrating(false);
            }
          }
          parkLocalTodos(local);
        } catch (_error) {
          // Leave the legacy copy in place; the next load retries the move.
          migratedRef.current = false;
        }
      }

      /**
       * Try the shared store; on success adopt it. Only the first attempt may
       * downgrade this browser to its legacy copy — a later failed refresh
       * keeps the current mode and data instead of forking them. When the
       * shared store is empty but this browser holds legacy items, the
       * seeding response replaces the empty one directly, so the panel never
       * blanks between the two.
       */
      async function syncFromApi(initial) {
        try {
          const body = await apiGet();
          setMode('api');
          const planCount = Array.isArray(body.plans) ? body.plans.length : 0;
          const willSeed = !migratedRef.current && loadLocalTodos().length > 0 && body.todos.length === 0 && planCount === 0;
          if (!willSeed) applyResponse(body);
          await migrate(body);
        } catch (_error) {
          if (initial) setMode('local');
        }
      }

      React.useEffect(() => { void syncFromApi(true); }, []);
      // The Stats tab's numbers come from the host route whenever the tab is
      // open, the viewed period changes, or the shared state was revised.
      React.useEffect(() => {
        if (tab !== 'stats') return;
        if (mode !== 'api') { setStatsState(mode === 'local' ? 'local' : 'loading'); return; }
        let cancelled = false;
        if (statsData === null) setStatsState('loading');
        void apiStats(statsPeriod, statsAnchor).then((body) => {
          if (cancelled) return;
          setStatsData(body);
          setStatsState('ready');
        }).catch(() => { if (!cancelled) setStatsState('error'); });
        return () => { cancelled = true; };
      }, [tab, mode, statsPeriod, statsAnchor, completions, plans, todos]);
      // Monday morning: last week's review pops up once, when that week has
      // at least five recorded days and was not shown yet.
      React.useEffect(() => {
        if (mode !== 'api' || review !== null) return;
        const today = new Date();
        if (today.getDay() !== 1) return;
        const lastWeek = shiftAnchorOf('week', today.getTime(), -1);
        const week = isoWeekKey(lastWeek);
        if (prefs.reviewSeenWeek === week) return;
        void apiStats('week', lastWeek).then((body) => {
          if (body.recordedDays < 5 || body.kpis.completed === 0) return;
          setReview({ stats: body, week, auto: true });
          setTab('stats');
        }).catch(() => {});
      }, [mode, prefs.reviewSeenWeek]);
      // Focus and a light visible poll re-check the shared list: they upgrade
      // a legacy-mode page once the route answers and pick up changes the
      // agent made meanwhile — including while this window stays focused.
      React.useEffect(() => {
        const refresh = () => { void syncFromApi(false); };
        window.addEventListener('focus', refresh);
        const timer = window.setInterval(() => {
          if (document.visibilityState === 'visible') refresh();
        }, 30000);
        return () => {
          window.removeEventListener('focus', refresh);
          window.clearInterval(timer);
        };
      }, []);
      // A one-minute clock re-renders overdue marks without new data.
      React.useEffect(() => {
        const timer = window.setInterval(() => { setNow(Date.now()); }, 60000);
        return () => { window.clearInterval(timer); };
      }, []);
      // The change feed: one server-sent-event stream pushes every store
      // revision, so agent mutations appear immediately. The stream reconnects
      // with a capped backoff; the focus/interval refresh above stays as the
      // fallback for compositions without the events route.
      React.useEffect(() => {
        let stopped = false;
        let failures = 0;
        const controller = new AbortController();
        async function readStream() {
          const response = await fetch(EVENTS_PATH, {
            credentials: 'same-origin',
            headers: { accept: 'text/event-stream' },
            signal: controller.signal,
          });
          if (!response.ok || response.body === null) throw new Error('http-' + response.status);
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let at;
            while ((at = buffer.indexOf('\n\n')) !== -1) {
              const frame = buffer.slice(0, at);
              buffer = buffer.slice(at + 2);
              for (const line of frame.split('\n')) {
                if (!line.startsWith('data:')) continue;
                try {
                  const payload = JSON.parse(line.slice(5));
                  if (typeof payload.rev === 'number' && payload.rev > revRef.current) {
                    void syncFromApi(false);
                  }
                } catch (_error) {
                  // A keepalive comment or a partial frame never resyncs.
                }
              }
            }
          }
        }
        void (async () => {
          while (!stopped) {
            try {
              await readStream();
              failures = 0;
            } catch (_error) {
              // A dropped or refused stream retries below.
            }
            if (stopped) break;
            failures += 1;
            await new Promise((resolve) => {
              window.setTimeout(resolve, Math.min(1000 * 2 ** Math.min(failures - 1, 5), 30000));
            });
          }
        })();
        return () => { stopped = true; controller.abort(); };
      }, []);

      // A deletion offer expires on its own.
      React.useEffect(() => {
        if (undoState === null) return undefined;
        const timer = window.setTimeout(() => { setUndoState(null); }, 8000);
        return () => { window.clearTimeout(timer); };
      }, [undoState]);

      // A plan deleted elsewhere (the agent, another browser) closes its
      // pending confirmation instead of asking about a missing record.
      React.useEffect(() => {
        if (planRemoveAsk === null) return;
        if (!plans.some((plan) => plan.id === planRemoveAsk.id)) setPlanRemoveAsk(null);
      }, [plans, planRemoveAsk]);

      const remaining = todos.reduce((count, todo) => count + (todo.done ? 0 : 1), 0);
      const overdue = todos.reduce((count, todo) => (
        count + (!todo.done && todo.due !== undefined && todo.due < now ? 1 : 0)
      ), 0);
      const completedCount = todos.length - remaining;
      const planById = new Map(plans.map((plan) => [plan.id, plan]));
      const todayStart = startOfDay(now);
      // The plan generator: the newest unfinished record, and the one the wizard shows.
      const activeGen = generations.find((record) => GEN_ACTIVE.includes(record.status)) || undefined;
      const wizardRecord = wizardId !== null ? generations.find((record) => record.id === wizardId) : undefined;
      // A record the user minimized stays minimized until another record takes over.
      const minimizedGenRef = React.useRef(null);
      React.useEffect(() => {
        if (activeGen === undefined) return;
        if (minimizedGenRef.current === activeGen.id) return;
        // Questions or a preview arrive: surface them in the wizard.
        if (wizardId === null && (activeGen.status === 'asking' || activeGen.status === 'preview')) setWizardId(activeGen.id);
      }, [activeGen, wizardId]);
      React.useEffect(() => {
        if (wizardId !== null && wizardRecord === undefined) setWizardId(null);
      }, [wizardId, wizardRecord]);
      const minimizeWizard = () => {
        minimizedGenRef.current = wizardId;
        setWizardId(null);
      }
      const viewDayStart = viewDay !== null ? viewDay : todayStart;
      const viewDayEndDate = new Date(viewDayStart);
      viewDayEndDate.setDate(viewDayEndDate.getDate() + 1);
      const viewDayEnd = viewDayEndDate.getTime();
      const viewingToday = viewDayStart === todayStart;
      // One definition of overdue everywhere: due < now. A block that slips
      // mid-day leaves the day group and joins the triage group, so the
      // header count, the filter, and the group always agree.
      const overdueTodos = todos
        .filter((todo) => !todo.done && todo.pinned !== true && todo.due !== undefined && todo.due < now)
        .sort((left, right) => {
          // Triage order: high priority first, then the oldest due time.
          const leftRank = priorityRankOf(left);
          const rightRank = priorityRankOf(right);
          if (leftRank !== rightRank) return leftRank - rightRank;
          return left.due - right.due;
        });
      // A day's slice anchors on due, falling back to start for start-only
      // todos so they still appear on their day.
      const anchorOf = (todo) => (todo.due !== undefined ? todo.due : todo.start);
      const dayTodos = todos
        .filter((todo) => {
          const anchor = anchorOf(todo);
          return anchor !== undefined && anchor >= viewDayStart && anchor < viewDayEnd;
        });
      const dayOpen = dayTodos
        .filter((todo) => !todo.done && todo.pinned !== true && (!viewingToday || todo.due === undefined || todo.due >= now))
        .sort((left, right) => anchorOf(left) - anchorOf(right));
      // The pinned slice: this day's open pinned todos, manually ordered —
      // the pinned group is their home, so the timeline and the overdue
      // card exclude them (no double display).
      const dayPinned = dayTodos
        .filter((todo) => !todo.done && todo.pinned === true && (!viewingToday || todo.due === undefined || todo.due >= now))
        .sort((left, right) => {
          const leftOrder = left.order !== undefined ? left.order : Number.POSITIVE_INFINITY;
          const rightOrder = right.order !== undefined ? right.order : Number.POSITIVE_INFINITY;
          if (leftOrder !== rightOrder) return leftOrder - rightOrder;
          return anchorOf(left) - anchorOf(right);
        });
      const dayDone = dayTodos
        .filter((todo) => todo.done)
        .sort((left, right) => anchorOf(left) - anchorOf(right));
      // The day's next time-blocked todo: the nearest upcoming start. Only
      // today has a "next" — a past or future day is being browsed, not lived.
      let nextUpId = null;
      if (viewingToday) {
        let nextUpStart = Number.POSITIVE_INFINITY;
        for (const todo of todos) {
          if (todo.done || todo.start === undefined || todo.start <= now || todo.start >= viewDayEnd) continue;
          if (todo.start < nextUpStart) {
            nextUpStart = todo.start;
            nextUpId = todo.id;
          }
        }
      }
      const dayLabel = dayLabelOf(viewDayStart, todayStart, t);
      // The heading count reflects the view: the Today tab counts the day's
      // open items plus the overdue group; other tabs count the whole list.
      const headingRemaining = tab === 'today'
        ? (viewingToday ? dayPinned.length + overdueTodos.length + dayOpen.length : dayTodos.length)
        : remaining;
      const headingOverdue = tab === 'today' && viewingToday ? overdueTodos.length : overdue;
      // Reminders: the browser notification API is the fallback for when the
      // companion cannot toast; the companion's status says whether it can;
      // the open todos with a reminder inside the coming day fill the
      // heading's bell popover.
      const canNotify = typeof window !== 'undefined' && 'Notification' in window;
      const companionToasts = companion !== null && companion.phase === 'ready'
        && companion.notify !== null && typeof companion.notify === 'object' && companion.notify.supported === true;
      // The companion is up but the OS refused its toast (notifications off):
      // a different explanation than "not running".
      const companionRefused = companion !== null && companion.notify !== null && typeof companion.notify === 'object'
        && companion.notify.supported === false && typeof companion.notify.error === 'string';
      const upcoming = upcomingReminders(todos, now);
      const searchNeedle = search.trim().toLowerCase();
      const matchesSearch = (todo) => {
        if (searchNeedle === '') return true;
        if (todo.text.toLowerCase().includes(searchNeedle)) return true;
        if (todo.notes !== undefined && todo.notes.toLowerCase().includes(searchNeedle)) return true;
        if (searchNeedle.startsWith('#') && Array.isArray(todo.tags)
          && todo.tags.some((tag) => ('#' + tag.toLowerCase()) === searchNeedle)) return true;
        if (Array.isArray(todo.tags) && todo.tags.some((tag) => tag.toLowerCase().includes(searchNeedle))) return true;
        const owner = todo.planId !== undefined ? planById.get(todo.planId) : undefined;
        return owner !== undefined && owner.title.toLowerCase().includes(searchNeedle);
      };
      const visible = todos.filter((todo) => {
        if (filter === 'active' && todo.done) return false;
        if (filter === 'completed' && !todo.done) return false;
        if (filter === 'overdue' && (todo.done || todo.due === undefined || todo.due >= now)) return false;
        if (filter === 'important' && (todo.done || (todo.priority !== 'q1' && todo.priority !== 'q2'))) return false;
        return matchesSearch(todo);
      });
      // Undone todos first — pinned floating to the top — each group by due
      // time (undated last) with priority and manual order breaking ties,
      // then done.
      const sorted = visible.slice().sort((left, right) => {
        if (left.done !== right.done) return left.done ? 1 : -1;
        const leftPin = left.pinned === true ? 0 : 1;
        const rightPin = right.pinned === true ? 0 : 1;
        if (leftPin !== rightPin) return leftPin - rightPin;
        const leftDue = left.due !== undefined ? left.due : Number.POSITIVE_INFINITY;
        const rightDue = right.due !== undefined ? right.due : Number.POSITIVE_INFINITY;
        if (leftDue !== rightDue) return leftDue - rightDue;
        const leftRank = priorityRankOf(left);
        const rightRank = priorityRankOf(right);
        if (leftRank !== rightRank) return leftRank - rightRank;
        const leftOrder = left.order !== undefined ? left.order : Number.POSITIVE_INFINITY;
        const rightOrder = right.order !== undefined ? right.order : Number.POSITIVE_INFINITY;
        if (leftOrder !== rightOrder) return leftOrder - rightOrder;
        return left.createdAt - right.createdAt;
      });
      // Active plans first by deadline (undatedlined last), then done plans.
      const sortedPlans = plans.slice().sort((left, right) => {
        if (left.done !== right.done) return left.done ? 1 : -1;
        const leftDeadline = left.deadline !== undefined ? left.deadline : Number.POSITIVE_INFINITY;
        const rightDeadline = right.deadline !== undefined ? right.deadline : Number.POSITIVE_INFINITY;
        if (leftDeadline !== rightDeadline) return leftDeadline - rightDeadline;
        return left.createdAt - right.createdAt;
      });
      const emptyKey = todos.length === 0 ? 'empty.all' : 'empty.' + filter;
      // Completion stats for the Today heading line.
      const stats = weekStats(todos, completions, now);

      /**
       * Run one todo mutation against the active store, reporting failures
       * inline.
       * @param api - shared-store call, resolves with the route body.
       * @param nextLocal - pure legacy-store update: current list to next.
       * @returns whether the mutation took effect.
       */
      async function run(api, nextLocal) {
        setActionError(false);
        const next = nextLocal(todos);
        if (mode !== 'api') {
          setTodos(next);
          saveLocalTodos(next);
          return true;
        }
        // Optimistic in api mode too: paint the change now, reconcile with
        // the route's answer, and fall back to the server truth on failure
        // (the rev guard makes the reconciliation order-safe).
        setTodos(next);
        try {
          applyResponse(await api());
          return true;
        } catch (error) {
          void syncFromApi(false);
          if (String(error && error.message) === 'http-404') {
            // The todo is already gone from the shared store (the agent got
            // there first): resync shows the truth instead of an error that
            // retrying could never fix.
            return false;
          }
          setActionError(true);
          return false;
        }
      }

      /** Run one plan mutation; plan controls only exist in api mode. */
      async function runPlan(api) {
        setActionError(false);
        if (mode !== 'api') return false;
        try {
          applyResponse(await api());
          return true;
        } catch (error) {
          if (String(error && error.message) === 'http-404') {
            void syncFromApi(false);
            return false;
          }
          setActionError(true);
          return false;
        }
      }

      // ── Plan generator actions: every write goes to the route, never to a local copy ──

      /** POST one generation.* action, adopt the returned state, and let `pick` read extra fields. */
      async function genRun(payload, pick) {
        setActionError(false);
        if (mode !== 'api') {
          setActionError(true);
          return false;
        }
        try {
          const body = await apiPost(payload);
          applyResponse(body);
          if (pick !== undefined) pick(body);
          return true;
        } catch (_error) {
          void syncFromApi(false);
          setActionError(true);
          return false;
        }
      }

      /** The goal bar's submit: a record in `parsing`, opened in the wizard. */
      const startGeneration = async (goal) => {
        await genRun({ action: 'generation.create', goal }, (body) => {
          if (body !== null && typeof body === 'object' && body.generation !== undefined) setWizardId(body.generation.id);
        });
      }

      /** The Understand step: save the edited fields, then start the research on request. */
      const patchGeneration = async (id, patch, start) => {
        if (!(await genRun({ action: 'generation.updateParsed', id, ...patch }))) return;
        if (start) await genRun({ action: 'generation.start', id });
      }

      /** The Decide step's answers go back to the conversation as the next prompt. */
      const answerGeneration = (id, answers) => genRun({ action: 'generation.answer', id, answers });
      /**
       * Skip the remaining research. Session mode tells the conversation; in
       * manual mode the user pastes the skip prompt into it — or, before any
       * conversation has reported, the opening generator prompt.
       */
      const skipGenerationResearch = (id) => {
        const stage = manualPromptStage(generations.find((one) => one.id === id), 'skip')
        if (stage === null) return genRun({ action: 'generation.skipResearch', id })
        if (stage === 'generator') return copyGenerationPrompt(id).then(() => true)
        return genRun({ action: 'generation.skipResearch', id }, (body) => { void copyPromptText(body.prompt, 'skip') })
      }

      /** The Preview step's write: the panel, not the agent, commits the plan. */
      const confirmGeneration = async (id, edits) => {
        const written = await genRun({ action: 'generation.confirm', id, edits });
        if (written) setTab('plans');
        return written;
      }

      /** Stop a generation; its record stays visible until the wizard closes. */
      const cancelGeneration = (id) => genRun({ action: 'generation.cancel', id });

      /** Start over from a failed record's goal. */
      const retryGeneration = (record) => {
        setWizardId(null);
        void startGeneration(record.goal);
      }

      /** Put one generator prompt on the clipboard and say which one it was. */
      const copyPromptText = async (text, kind) => {
        if (typeof text !== 'string') throw new Error('no prompt');
        await navigator.clipboard.writeText(text);
        setNotice({ text: t(kind === 'answers' ? 'gen.manual.notice.answers' : kind === 'skip' ? 'gen.manual.notice.skip' : 'gen.banner.manual'), tag: 'gen' });
      }

      /** Manual mode: fetch the generator prompt for the record's stage and put it on the clipboard. */
      const copyGenerationPrompt = async (id, stage) => {
        try {
          const body = await apiPost({ action: 'generation.prompt', id, ...(stage !== undefined ? { stage } : {}) });
          await copyPromptText(body.prompt, stage);
        } catch (_error) {
          setActionError(true);
        }
      }

      /** The popover's todo submit: one optimistic add, then close on success. */
      const composerSubmitTodo = (fields) => {
        const item = {
          id: createId(), text: fields.text,
          ...(fields.start !== undefined ? { start: fields.start } : {}),
          ...(fields.due !== undefined ? { due: fields.due } : {}),
          ...(fields.planId !== undefined ? { planId: fields.planId } : {}),
          ...(fields.priority !== undefined ? { priority: fields.priority } : {}),
          ...(fields.tags !== undefined ? { tags: fields.tags } : {}),
          ...(fields.repeat !== undefined ? { repeat: fields.repeat } : {}),
          ...(fields.notes !== undefined ? { notes: fields.notes } : {}),
          done: false, createdAt: Date.now(),
        };
        return run(
          () => apiPost({
            action: 'add', text: fields.text,
            ...(fields.start !== undefined ? { start: fields.start } : {}),
            ...(fields.due !== undefined ? { due: fields.due } : {}),
            ...(fields.planId !== undefined ? { planId: fields.planId } : {}),
            ...(fields.priority !== undefined ? { priority: fields.priority } : {}),
            ...(fields.tags !== undefined ? { tags: fields.tags } : {}),
            ...(fields.repeat !== undefined ? { repeat: fields.repeat } : {}),
            ...(fields.notes !== undefined ? { notes: fields.notes } : {}),
          }),
          (current) => [...current, item],
        ).then((took) => {
          if (took) {
            setComposerOpen(false);
            // A fresh todo is never completed, so keeping the completed
            // filter selected would hide it; show the new todo instead.
            if (filter === 'completed') setFilter('all');
          }
          return took;
        });
      };

      /**
       * The popover's plan submit: create the plan, then its first steps in
       * one atomic write, and land on the new card expanded and ready.
       */
      const composerSubmitPlan = ({ title, deadline, steps }) => {
        return new Promise((resolve) => {
          void (async () => {
            setActionError(false);
            if (mode !== 'api') { resolve(false); return; }
            try {
              const body = await apiPost({ action: 'addPlan', title, ...(deadline !== undefined ? { deadline } : {}) });
              applyResponse(body);
              const created = (Array.isArray(body.plans) ? body.plans : [])
                .filter((plan) => plan.title === title)
                .sort((left, right) => right.createdAt - left.createdAt)[0];
              if (steps.length > 0 && created !== undefined) {
                applyResponse(await apiPost({
                  action: 'add',
                  items: steps.map((line) => ({ text: line, planId: created.id })),
                }));
              }
              setComposerOpen(false);
              if (created !== undefined) {
                setTab('plans');
                setExpandedPlanId(created.id);
              }
              resolve(true);
            } catch (error) {
              if (String(error && error.message) === 'http-404') {
                void syncFromApi(false);
              } else {
                setActionError(true);
              }
              resolve(false);
            }
          })();
        });
      };

      /** One plan card's step submit: the plan is fixed for the form. */
      const makeStepSubmit = (planId) => (fields) => {
        const item = {
          id: createId(), text: fields.text,
          ...(fields.start !== undefined ? { start: fields.start } : {}),
          ...(fields.due !== undefined ? { due: fields.due } : {}),
          ...(fields.priority !== undefined ? { priority: fields.priority } : {}),
          ...(fields.tags !== undefined ? { tags: fields.tags } : {}),
          ...(fields.repeat !== undefined ? { repeat: fields.repeat } : {}),
          ...(fields.notes !== undefined ? { notes: fields.notes } : {}),
          planId, done: false, createdAt: Date.now(),
        };
        return run(
          () => apiPost({
            action: 'add', text: fields.text, planId,
            ...(fields.start !== undefined ? { start: fields.start } : {}),
            ...(fields.due !== undefined ? { due: fields.due } : {}),
            ...(fields.priority !== undefined ? { priority: fields.priority } : {}),
            ...(fields.tags !== undefined ? { tags: fields.tags } : {}),
            ...(fields.repeat !== undefined ? { repeat: fields.repeat } : {}),
            ...(fields.notes !== undefined ? { notes: fields.notes } : {}),
          }),
          (current) => [...current, item],
        );
      };
      const toggle = (id) => {
        void run(
          () => apiPost({ action: 'toggle', id }),
          (current) => current.map((todo) => (todo.id === id ? { ...todo, done: !todo.done } : todo)),
        );
      };
      const remove = (id) => {
        const target = todos.find((todo) => todo.id === id);
        void (async () => {
          if (await run(
            () => apiPost({ action: 'remove', id }),
            (current) => current.filter((todo) => todo.id !== id),
          )) {
            // Offer one-click undo right where the deletion happened; the
            // trash holds the record (api mode only).
            if (mode === 'api' && target !== undefined) {
              setUndoState({
                id,
                title: target.text.length > 40 ? target.text.slice(0, 40) + '…' : target.text,
              });
            }
          }
        })();
      };
      /** Cycle one todo's priority through none → high → medium → low. */
      const setTodoPriority = (item, priority) => {
        void run(
          () => apiPost({ action: 'edit', id: item.id, priority: priority === undefined ? '' : priority }),
          (current) => current.map((todo) => {
            if (todo.id !== item.id) return todo;
            const next = { ...todo };
            if (priority === undefined) delete next.priority;
            else next.priority = priority;
            return next;
          }),
        );
      };

      /** Pin or unpin one todo; the Today tab's pinned group is its home. */
      const togglePin = (item) => {
        void run(
          () => apiPost({ action: 'edit', id: item.id, pinned: item.pinned !== true }),
          (current) => current.map((todo) => {
            if (todo.id !== item.id) return todo;
            const next = { ...todo };
            if (item.pinned === true) delete next.pinned;
            else next.pinned = true;
            return next;
          }),
        );
      };

      /** Switch the Today tab between the timeline and quadrant layouts. */
      const switchLayout = (next) => {
        setTodayLayout(next);
        try { window.localStorage.setItem('dsh.plan-assistant.layout', next); } catch (_error) {
          // A blocked store keeps the choice for this session only.
        }
      };

      /**
       * Drop one dragged quad row onto a quadrant (or the unsorted inbox):
       * the target becomes the todo's quadrant — the drag is the triage.
       */
      const quadDropOn = (target) => {
        const draggedId = quadDragRef.current;
        quadDragRef.current = null;
        setQuadDragOver(null);
        if (draggedId === null) return;
        const dragged = todos.find((todo) => todo.id === draggedId);
        if (dragged === undefined) return;
        const nextPriority = target === 'unsorted' ? undefined : target;
        if (dragged.priority === nextPriority) return;
        setTodoPriority(dragged, nextPriority);
      };

      /** Drop one pinned row before another: the midpoint of the neighbors' order keys. */
      const dropOnPinned = (targetId) => {
        const draggedId = dragPinnedRef.current;
        dragPinnedRef.current = null;
        setDragOverPinned(null);
        if (draggedId === null || draggedId === targetId) return;
        const at = dayPinned.findIndex((todo) => todo.id === targetId);
        if (at === -1) return;
        const before = at > 0 ? dayPinned[at - 1].order : undefined;
        const target = dayPinned[at].order;
        let order;
        if (before !== undefined && target !== undefined) order = (before + target) / 2;
        else if (target !== undefined) order = target - 1;
        else if (before !== undefined) order = before + 1;
        else order = 0;
        void run(
          () => apiPost({ action: 'edit', id: draggedId, order }),
          (current) => current.map((todo) => (todo.id === draggedId ? { ...todo, order } : todo)),
        );
      };

      /** Toggle one todo in the multi-select set. */
      const toggleSelect = (id) => {
        setSelection((prev) => {
          const next = new Set(prev);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
      };

      /** Whether a todo waits in the quadrant layout's unsorted inbox (no usable quadrant). */
      const isUnsorted = (todo) => todo.priority === undefined || PRIORITY_RANK[todo.priority] === undefined;
      /** The current tab's keyboard/selection-addressable todo list: what is on screen, folded groups included only when open. */
      const visibleTodoList = () => {
        if (tab === 'all') return sorted;
        if (tab !== 'today') return [];
        // In the quadrant layout the inbox shows one row while folded; the rest are off screen.
        const firstUnsorted = dayOpen.find(isUnsorted);
        const open = todayLayout === 'quadrant' && !unsortedOpen
          ? dayOpen.filter((todo) => !isUnsorted(todo) || todo === firstUnsorted)
          : dayOpen;
        return [...dayPinned, ...(overdueOpen ? overdueTodos : overdueTodos.slice(0, 1)), ...open, ...(doneOpen ? dayDone : [])];
      };

      /** Select every todo the current tab shows. */
      const selectAllVisible = () => {
        setSelection(new Set(visibleTodoList().map((item) => item.id)));
      };

      /** Batch-complete every selected todo in one write. */
      const batchComplete = () => {
        const ids = [...selection];
        if (ids.length === 0) return;
        void run(
          () => apiPost({ action: 'complete', ids }),
          (current) => current.map((todo) => (selection.has(todo.id) ? { ...todo, done: true } : todo)),
        );
        setSelection(new Set());
      };

      /** Batch-reopen every selected todo in one write. */
      const batchReopen = () => {
        const ids = [...selection];
        if (ids.length === 0) return;
        void run(
          () => apiPost({ action: 'reopen', ids }),
          (current) => current.map((todo) => (selection.has(todo.id) ? { ...todo, done: false } : todo)),
        );
        setSelection(new Set());
      };

      /** Batch-postpone every selected todo by one day, keeping clock times. */
      const batchPostpone = () => {
        const ids = [...selection];
        if (ids.length === 0) return;
        const shift = (ms) => {
          const date = new Date(ms);
          date.setDate(date.getDate() + 1);
          return date.getTime();
        };
        void run(
          () => apiPost({ action: 'postponeMany', ids, days: 1 }),
          (current) => current.map((todo) => {
            if (!selection.has(todo.id)) return todo;
            const next = { ...todo };
            if (todo.due !== undefined) next.due = shift(todo.due);
            if (todo.start !== undefined) next.start = shift(todo.start);
            return next;
          }),
        );
        setSelection(new Set());
      };

      /** Batch-delete every selected todo; the undo bar restores them all. */
      const batchRemove = () => {
        const ids = [...selection];
        if (ids.length === 0) return;
        const targets = todos.filter((todo) => selection.has(todo.id));
        void (async () => {
          if (await run(
            () => apiPost({ action: 'removeMany', ids }),
            (current) => current.filter((todo) => !selection.has(todo.id)),
          )) {
            if (mode === 'api' && targets.length > 0) {
              const first = targets[0];
              setUndoState({
                ids,
                title: first.text.length > 40 ? first.text.slice(0, 40) + '…' : first.text,
              });
            }
          }
        })();
        setSelection(new Set());
      };

      const clearCompleted = () => {
        void run(
          () => apiPost({ action: 'clearCompleted' }),
          (current) => current.filter((todo) => !todo.done),
        );
      };
      /** Push one overdue todo to tomorrow: start and due shift together. */
      const postpone = (item) => {
        const shift = (ms) => {
          const date = new Date(ms);
          date.setDate(date.getDate() + 1);
          return date.getTime();
        };
        void run(
          () => apiPost({ action: 'postpone', id: item.id, days: 1 }),
          (current) => current.map((todo) => {
            if (todo.id !== item.id) return todo;
            const next = { ...todo };
            if (todo.due !== undefined) next.due = shift(todo.due);
            if (todo.start !== undefined) next.start = shift(todo.start);
            return next;
          }),
        );
      };

      /** Skip one recurring round: it goes to the trash undone, the series rolls on. */
      const skipRound = (item) => {
        void (async () => {
          if (await run(
            () => apiPost({ action: 'skip', id: item.id }),
            (current) => current.filter((todo) => todo.id !== item.id),
          )) {
            // The trash holds the skipped round; offer one-click undo like a
            // deletion (api mode only).
            if (mode === 'api') {
              setUndoState({
                id: item.id,
                title: item.text.length > 40 ? item.text.slice(0, 40) + '…' : item.text,
                skipped: true,
              });
            }
          }
        })();
      };

      /** Open the inline text/notes/tags editor for one todo row. */
      const startTextEdit = (item) => {
        setDueEdit(null);
        setTextEdit({
          id: item.id,
          text: item.text,
          notes: item.notes !== undefined ? item.notes : '',
          tags: tagsInputOf(item.tags),
        });
      };
      /** Save the open text/notes/tags editor; empty notes and tags clear the fields. */
      const saveTextEdit = () => {
        const edit = textEdit;
        if (edit === null || edit.text.trim() === '') return;
        const text = edit.text.trim();
        const notes = edit.notes.trim();
        const tags = parseTagsInput(edit.tags);
        setTextEdit(null);
        void run(
          () => apiPost({ action: 'edit', id: edit.id, text, notes, tags }),
          (current) => current.map((todo) => {
            if (todo.id !== edit.id) return todo;
            const next = { ...todo, text };
            if (notes !== '') next.notes = notes;
            else delete next.notes;
            if (tags.length > 0) next.tags = tags;
            else delete next.tags;
            return next;
          }),
        );
      };
      const onTextEditKeyDown = (event) => {
        // Enter saves from the text input; the notes textarea keeps newlines.
        if (event.key === 'Enter' && event.target.tagName !== 'TEXTAREA') {
          event.preventDefault();
          saveTextEdit();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          setTextEdit(null);
        }
      };

      /** Detach one step from its plan; it survives as a standalone todo. */
      const detachStep = (id) => {
        void run(
          () => apiPost({ action: 'edit', id, planId: '' }),
          (current) => current.map((todo) => {
            if (todo.id !== id) return todo;
            const next = { ...todo };
            delete next.planId;
            return next;
          }),
        );
      };
      /** Bring one trashed record back (the trash only exists in api mode). */
      const restoreItem = (id) => runPlan(() => apiPost({ action: 'restore', id }));
      /** Permanently discard every trashed record, after one confirm. */
      const emptyTrashAction = () => {
        if (trash.length === 0) return;
        if (!window.confirm(t('trash.empty.confirm', { count: trash.length }))) return;
        void runPlan(() => apiPost({ action: 'emptyTrash' }));
      };
      /** Download the current todos as an ICS calendar. */
      const exportIcs = () => {
        const date = new Date();
        const stamp = date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
        downloadText('plan-assistant-' + stamp + '.ics', buildIcs(todos, planById), 'text/calendar;charset=utf-8');
      };
      /** Download the current plans and todos as a JSON backup. */
      const exportJson = () => {
        const date = new Date();
        const stamp = date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
        const body = JSON.stringify({ version: 9, exportedAt: date.toISOString(), plans, todos }, null, 2);
        downloadText('plan-assistant-' + stamp + '.json', body, 'application/json;charset=utf-8');
      };

      /**
       * Run one parsed import. Markdown: each heading becomes a plan, then
       * every plan's items land in one atomic batch (smart-parsed dates,
       * repeats, priorities, and tags included). JSON: a merge — records
       * whose id already exists are skipped, and imported todos arrive
       * standalone (their old plan ids do not carry over).
       */
      const runImport = async (parsed) => {
        setActionError(false);
        if (mode !== 'api') return false;
        try {
          if (parsed.kind === 'json') {
            const known = new Set(todos.map((todo) => todo.id));
            const knownPlans = new Set(plans.map((plan) => plan.id));
            const freshTodos = (Array.isArray(parsed.todos) ? parsed.todos : [])
              .filter((todo) => todo !== null && typeof todo === 'object' && typeof todo.text === 'string' && !known.has(todo.id));
            const freshPlans = (Array.isArray(parsed.plans) ? parsed.plans : [])
              .filter((plan) => plan !== null && typeof plan === 'object' && typeof plan.title === 'string' && !knownPlans.has(plan.id));
            if (freshTodos.length > 0) {
              applyResponse(await apiPost({
                action: 'add',
                items: freshTodos.map((todo) => ({
                  text: todo.text,
                  ...(typeof todo.due === 'number' ? { due: todo.due } : {}),
                  ...(typeof todo.start === 'number' ? { start: todo.start } : {}),
                  ...(typeof todo.notes === 'string' ? { notes: todo.notes } : {}),
                  ...(typeof todo.priority === 'string' ? { priority: todo.priority } : {}),
                  ...(Array.isArray(todo.tags) ? { tags: todo.tags } : {}),
                })),
              }));
            }
            for (const plan of freshPlans) {
              applyResponse(await apiPost({
                action: 'addPlan',
                title: plan.title,
                ...(typeof plan.deadline === 'number' ? { deadline: plan.deadline } : {}),
              }));
            }
            setImportOpen(false);
            return true;
          }
          // Markdown: plans first, then each plan's items in one batch.
          const createdPlanIds = [];
          for (const plan of parsed.plans) {
            const body = await apiPost({
              action: 'addPlan',
              title: plan.title,
              ...(plan.deadline !== undefined ? { deadline: plan.deadline } : {}),
            });
            applyResponse(body);
            const created = (Array.isArray(body.plans) ? body.plans : [])
              .filter((one) => one.title === plan.title)
              .sort((left, right) => right.createdAt - left.createdAt)[0];
            createdPlanIds.push(created !== undefined ? created.id : undefined);
          }
          const groups = new Map();
          for (const item of parsed.items) {
            const planId = item.planIndex !== undefined ? createdPlanIds[item.planIndex] : undefined;
            const key = planId !== undefined ? planId : '';
            const list = groups.get(key);
            if (list !== undefined) list.push(item);
            else groups.set(key, [item]);
          }
          for (const [planId, list] of groups) {
            applyResponse(await apiPost({
              action: 'add',
              items: list.map((item) => {
                let due;
                let start;
                if (item.date !== undefined && item.end !== undefined) due = new Date(item.date + 'T' + item.end).getTime();
                if (item.date !== undefined && item.start !== undefined) start = new Date(item.date + 'T' + item.start).getTime();
                if (due === undefined && start === undefined && item.date !== undefined) due = new Date(item.date + 'T23:59:59.999').getTime();
                const repeat = item.repeat !== undefined
                  ? { ...item.repeat, ...(item.until !== undefined ? { until: item.until } : {}) }
                  : undefined;
                return {
                  text: item.text,
                  ...(start !== undefined && Number.isFinite(start) ? { start } : {}),
                  ...(due !== undefined && Number.isFinite(due) ? { due } : {}),
                  ...(repeat !== undefined ? { repeat } : {}),
                  ...(item.priority !== undefined ? { priority: item.priority } : {}),
                  ...(item.tags !== undefined ? { tags: item.tags } : {}),
                  ...(item.notes !== undefined ? { notes: item.notes } : {}),
                  ...(planId !== '' ? { planId } : {}),
                };
              }),
            }));
          }
          setImportOpen(false);
          return true;
        } catch (error) {
          if (String(error && error.message) === 'http-404') void syncFromApi(false);
          else setActionError(true);
          return false;
        }
      };
      /** Step the Today tab by whole days (DST-safe local arithmetic). */
      const shiftViewDay = (direction) => {
        const base = new Date(viewDayStart);
        base.setDate(base.getDate() + direction);
        setViewDay(base.getTime());
        setDueEdit(null);
        setTextEdit(null);
      };
      const goToday = () => {
        setViewDay(null);
        setDueEdit(null);
        setTextEdit(null);
      };
      /** Save the open plan-title editor. */
      const savePlanTitleEdit = () => {
        const edit = planTitleEdit;
        if (edit === null || edit.value.trim() === '') { setPlanTitleEdit(null); return; }
        const title = edit.value.trim();
        setPlanTitleEdit(null);
        void runPlan(() => apiPost({ action: 'editPlan', id: edit.id, title }));
      };
      const onPlanTitleEditKeyDown = (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          savePlanTitleEdit();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          setPlanTitleEdit(null);
        }
      };

      const togglePlan = (id) => {
        void runPlan(() => apiPost({ action: 'togglePlan', id }));
      };
      /** Ask before deleting a plan: the dialog offers all / plan only / cancel. */
      const removePlan = (id) => {
        hideTip();
        setPlanRemoveAsk({ id });
      };
      /**
       * Run the confirmed deletion. cascade trashes the plan's steps too
       * (they keep their planId); the undo bar restores the plan first and
       * the steps after, which re-attaches them.
       */
      const confirmPlanRemove = (cascade) => {
        const ask = planRemoveAsk;
        if (ask === null) return;
        setPlanRemoveAsk(null);
        const plan = plans.find((item) => item.id === ask.id);
        const stepIds = todos.filter((todo) => todo.planId === ask.id).map((todo) => todo.id);
        void (async () => {
          if (!await runPlan(() => apiPost({ action: 'removePlan', id: ask.id, cascade }))) return;
          if (mode !== 'api' || plan === undefined) return;
          const title = plan.title.length > 40 ? plan.title.slice(0, 40) + '…' : plan.title;
          setUndoState(cascade && stepIds.length > 0
            ? { ids: [plan.id, ...stepIds], title }
            : { id: plan.id, title });
        })();
      };

      /** Open the inline time editor for one todo row (times + repeat rule). */
      const startDueEdit = (item) => {
        setTextEdit(null);
        setDueEdit({
          id: item.id,
          value: item.due !== undefined ? toDueInputValue(item.due) : '',
          start: item.start !== undefined ? toDueInputValue(item.start) : '',
          remind: item.remind !== undefined ? item.remind.offsetMin : null,
          // The anchor the control shows: the rule's own, else what the todo would pick.
          remindAt: item.remind !== undefined && item.remind.at !== undefined ? item.remind.at : item.start !== undefined ? 'start' : 'due',
          freq: item.repeat !== undefined ? item.repeat.freq : 'none',
          weekdays: item.repeat !== undefined && item.repeat.freq === 'weekly' ? item.repeat.weekdays.slice() : [],
          every: item.repeat !== undefined && item.repeat.freq === 'interval' ? String(item.repeat.days) : '2',
          monthDay: item.repeat !== undefined && item.repeat.freq === 'monthly' ? String(item.repeat.day) : '1',
          until: item.repeat !== undefined && item.repeat.until !== undefined ? item.repeat.until : '',
        });
      };
      /** Save the open editor: times and the repeat rule write together. */
      const saveDueEdit = () => {
        const edit = dueEdit;
        if (edit === null) return;
        if (edit.value === '' && edit.start === '') return;
        let due = edit.value !== '' ? new Date(edit.value).getTime() : null;
        let start = edit.start !== '' ? new Date(edit.start).getTime() : null;
        if ((due !== null && !Number.isFinite(due)) || (start !== null && !Number.isFinite(start))) {
          setDueEdit(null);
          return;
        }
        // A reversed block is almost always a transposition: swap it back.
        if (start !== null && due !== null && start > due) {
          const swapped = start;
          start = due;
          due = swapped;
        }
        const repeat = buildRepeatOf(edit.freq, edit.weekdays, edit.every, edit.monthDay, edit.until);
        // The reminder saves with the times: a number sets the offset, null
        // clears the rule; with both a start and a due time, the anchor the
        // control shows goes along (start, due, or both). Both re-arm it on
        // the Host (a new anchor).
        const hasBoth = due !== null && start !== null;
        const remind = typeof edit.remind === 'number'
          ? { offsetMin: edit.remind, ...(hasBoth && typeof edit.remindAt === 'string' ? { at: edit.remindAt } : {}) }
          : null;
        setDueEdit(null);
        void run(
          () => apiPost({ action: 'edit', id: edit.id, due, start, repeat, remind }),
          (current) => current.map((todo) => {
            if (todo.id !== edit.id) return todo;
            const next = { ...todo };
            if (due === null) delete next.due;
            else next.due = due;
            if (start === null) delete next.start;
            else next.start = start;
            // 'none' clears the rule in place — the editor's clear path.
            if (repeat === null) { delete next.repeat; delete next.spawned; }
            else next.repeat = repeat;
            if (remind === null) delete next.remind;
            else next.remind = remind;
            delete next.reminded;
            delete next.snoozeUntil;
            delete next.snoozeKind;
            return next;
          }),
        );
      };
      /** Clear the edited row's times (both due and start). */
      const clearDueEdit = () => {
        const edit = dueEdit;
        if (edit === null) return;
        setDueEdit(null);
        void run(
          () => apiPost({ action: 'edit', id: edit.id, due: null, start: null }),
          (current) => current.map((todo) => {
            if (todo.id !== edit.id) return todo;
            const next = { ...todo };
            delete next.due;
            delete next.start;
            // No time left: the Host drops the reminder with its anchor.
            delete next.remind;
            delete next.reminded;
            delete next.snoozeUntil;
            delete next.snoozeKind;
            return next;
          }),
        );
      };
      const onDueEditKeyDown = (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          saveDueEdit();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          setDueEdit(null);
        }
      };

      /** Save the open plan-deadline editor: a plain date lands at its end. */
      const saveDeadlineEdit = () => {
        const edit = deadlineEdit;
        if (edit === null || edit.value === '') return;
        const parsed = new Date(edit.value + 'T23:59:59.999').getTime();
        if (!Number.isFinite(parsed)) { setDeadlineEdit(null); return; }
        setDeadlineEdit(null);
        void runPlan(() => apiPost({ action: 'planDeadline', id: edit.id, deadline: parsed }));
      };
      /** Clear the edited plan's deadline. */
      const clearDeadlineEdit = () => {
        const edit = deadlineEdit;
        if (edit === null) return;
        setDeadlineEdit(null);
        void runPlan(() => apiPost({ action: 'planDeadline', id: edit.id }));
      };

      // ── Keyboard shortcuts ──

      // The keyboard cursor is the row the user clicked (rowProps below); the
      // row keys — Space, Enter, E, P, X, Del — act on it. There is no key
      // that moves it from row to row: the arrow keys keep their native
      // scrolling, and a click is the way to pick a row.
      const kbdTodo = kbdId !== null ? todos.find((todo) => todo.id === kbdId) : undefined;
      const kbdPlan = kbdId !== null ? plans.find((plan) => plan.id === kbdId) : undefined;
      /** Every row takes focus by mouse (never by Tab) and a mouse-down on it
       * makes it the keyboard cursor too, so Space, E, P, X and Del act on the
       * row that was just clicked. */
      const rowProps = (id) => ({ tabIndex: -1, onMouseDown: () => setKbdId(id) });

      /** Restore what the undo bar holds, in list order; the bar's button and Ctrl/Cmd+Z share it. */
      const undoRestore = () => {
        if (undoState === null) return;
        const { id, ids } = undoState;
        setUndoState(null);
        // Restore in list order, one request at a time: a plan comes before
        // its cascaded steps so the steps find their owner.
        const queue = ids !== undefined ? ids : [id];
        void queue.reduce((chain, one) => chain.then(() => restoreItem(one)), Promise.resolve());
      };

      /** The panel's shortcut map; inputs and open popovers keep their keys. */
      const onPanelKeyDown = (event) => {
        // An IME mid-composition owns its keys (key "Process", keyCode 229).
        if (event.nativeEvent.isComposing === true || event.keyCode === 229) return;
        const target = event.target;
        const tag = target !== null && typeof target === 'object' && typeof target.tagName === 'string'
          ? target.tagName : '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
          || (target !== null && typeof target === 'object' && target.isContentEditable === true)) return;
        // Ctrl/Cmd+Z restores the deletion the undo bar offers; a text field
        // above kept its own undo, and every other chord stays the host's.
        if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey
          && (event.key === 'z' || event.key === 'Z')) {
          event.preventDefault();
          undoRestore();
          return;
        }
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        // A focused button keeps Space/Enter for its native click.
        if (tag === 'BUTTON' && (event.key === ' ' || event.key === 'Enter')) return;
        // Letters follow the physical key: Caps Lock never turns j or k into a
        // different shortcut, and Shift alone picks the uppercase variant.
        const raw = event.key;
        const key = typeof raw === 'string' && raw.length === 1 && /[a-z]/i.test(raw)
          ? (event.shiftKey ? raw.toUpperCase() : raw.toLowerCase()) : raw;
        if (key === 'Escape') {
          if (planRemoveAsk !== null) { setPlanRemoveAsk(null); return; }
          if (selection.size > 0) { setSelection(new Set()); return; }
          if (kbdHelpOpen) { setKbdHelpOpen(false); return; }
          if (methodOpen) { setMethodOpen(false); return; }
          if (review !== null) { closeReview(); return; }
          if (importOpen) { setImportOpen(false); return; }
          if (prioPick !== null) { setPrioPick(null); return; }
          if (kbdId !== null) { setKbdId(null); return; }
          if (composerOpen) { setComposerOpen(false); }
          return;
        }
        // An open dialog or popover keeps every other shortcut.
        if (composerOpen || kbdHelpOpen || importOpen || prioPick !== null || planRemoveAsk !== null || review !== null || methodOpen) return;
        if (key === '?') { event.preventDefault(); setKbdHelpOpen(true); return; }
        if (key === 'n' || key === 'N') { event.preventDefault(); setComposerOpen(true); return; }
        if (key === '/') {
          event.preventDefault();
          setTab('all');
          window.requestAnimationFrame(() => { if (searchRef.current !== null) searchRef.current.focus(); });
          return;
        }
        if (key === '1') { event.preventDefault(); setTab('today'); return; }
        if (key === '2') { event.preventDefault(); setTab('calendar'); return; }
        if (key === '3') { event.preventDefault(); setTab('plans'); return; }
        if (key === '4') { event.preventDefault(); setTab('all'); return; }
        if (key === '5') { event.preventDefault(); setTab('stats'); return; }
        if (key === 'v' || key === 'V') {
          event.preventDefault();
          if (tab === 'today') switchLayout(todayLayout === 'timeline' ? 'quadrant' : 'timeline');
          return;
        }
        if (kbdId === null) return;
        if (key === ' ') {
          event.preventDefault();
          if (kbdTodo !== undefined) toggle(kbdTodo.id);
          else if (kbdPlan !== undefined) togglePlan(kbdPlan.id);
          return;
        }
        // Enter on a focused plan card expands or folds it — reading only;
        // the step composer still waits for its own row.
        if (key === 'Enter' && kbdPlan !== undefined) {
          event.preventDefault();
          setExpandedPlanId(expandedPlanId === kbdPlan.id ? null : kbdPlan.id);
          setStepQuickPlanId(null);
          return;
        }
        if (key === 'e' || key === 'E') {
          event.preventDefault();
          if (kbdTodo !== undefined) startTextEdit(kbdTodo);
          else if (kbdPlan !== undefined) setPlanTitleEdit({ id: kbdPlan.id, value: kbdPlan.title });
          return;
        }
        if (key === 'p') {
          if (kbdTodo !== undefined) {
            event.preventDefault();
            setTodoPriority(kbdTodo, nextPriorityOf(kbdTodo));
          }
          return;
        }
        if (key === 'P') {
          if (kbdTodo !== undefined) {
            event.preventDefault();
            togglePin(kbdTodo);
          }
          return;
        }
        if (key === 'x' || key === 'X') {
          if (kbdTodo !== undefined) {
            event.preventDefault();
            toggleSelect(kbdTodo.id);
          }
          return;
        }
        if (key === 'Delete' || key === 'Backspace') {
          event.preventDefault();
          if (kbdTodo !== undefined) remove(kbdTodo.id);
          else if (kbdPlan !== undefined) removePlan(kbdPlan.id);
        }
      };

      // ── Reminders the Host delivered (SSE-driven; nothing polls) ──

      /** Re-read the companion's status so the popover and the fallback know whether it toasts. */
      const refreshCompanion = async () => {
        if (mode !== 'api') return null;
        try {
          const response = await fetch(QUICK_STATUS_PATH, { credentials: 'same-origin', headers: { accept: 'application/json' } });
          if (!response.ok) return null;
          const body = await response.json();
          setCompanion(body !== null && typeof body === 'object' ? body : null);
          return body;
        } catch (_error) {
          return null;
        }
      };

      React.useEffect(() => {
        if (mode !== 'api') return undefined;
        void refreshCompanion();
        return undefined;
      }, [mode]);

      /**
       * Show the banner for reminders that just landed, with the complete /
       * snooze / postpone actions. A browser notification goes out only when
       * the companion is not toasting the same reminder itself.
       */
      const fireReminders = (list) => {
        const ids = list.map((entry) => entry.todo.id);
        const short = (todo) => (todo.text.length > 40 ? todo.text.slice(0, 40) + '…' : todo.text);
        const text = list.length === 1
          ? t(list[0].kind === 'start' ? 'notify.start' : 'notify.due', { title: short(list[0].todo) })
          : t('remind.digest', { count: list.length });
        setNotice({ text, todoIds: ids, kinds: list.map((entry) => entry.kind) });
        if (!canNotify || Notification.permission !== 'granted') return;
        void (async () => {
          const status = await refreshCompanion();
          const toasts = status !== null && status.phase === 'ready'
            && status.notify !== null && typeof status.notify === 'object' && status.notify.supported === true;
          if (toasts) return;
          try {
            const note = new Notification(t('panel'), { body: text, tag: 'plan-reminder' });
            note.onclick = () => { window.focus(); };
          } catch (_error) {
            // Notifications are best-effort; the banner already shows.
          }
        })();
      };

      React.useEffect(() => {
        if (notice === null) return undefined;
        // A reminder banner with actions stays twice as long as a plain one.
        const timer = window.setTimeout(() => { setNotice(null); }, notice.todoIds !== undefined ? 12000 : 6000);
        return () => { window.clearTimeout(timer); };
      }, [notice]);

      React.useEffect(() => {
        // The SSE route pushes every store revision; a reminder the Host
        // just delivered shows up as a grown anchor stamp (see freshReminders).
        const fresh = freshReminders(todos, seenRemindedRef.current, Date.now());
        if (fresh.length > 0) fireReminders(fresh);
      }, [todos]);

      /** Complete every todo of a banner in one write. */
      const completeIds = (ids) => {
        const wanted = new Set(ids);
        void run(
          () => apiPost({ action: 'complete', ids }),
          (current) => current.map((todo) => (wanted.has(todo.id) ? { ...todo, done: true } : todo)),
        );
      };

      /** Postpone every todo of a banner by N minutes: start and due move together and the reminder re-arms at the new time. */
      const postponeMinutes = (ids, minutes = 10) => {
        const wanted = new Set(ids);
        const delta = minutes * 60000;
        void run(
          () => apiPost({ action: 'shift', ids, minutes }),
          (current) => current.map((todo) => {
            if (!wanted.has(todo.id)) return todo;
            const next = { ...todo };
            if (todo.due !== undefined) next.due = todo.due + delta;
            if (todo.start !== undefined) next.start = todo.start + delta;
            delete next.reminded;
            delete next.snoozeUntil;
            delete next.snoozeKind;
            return next;
          }),
        );
      };

      /** Postpone every todo of a banner to tomorrow, keeping clock times. */
      const postponeIds = (ids) => {
        const wanted = new Set(ids);
        const shift = (ms) => {
          const date = new Date(ms);
          date.setDate(date.getDate() + 1);
          return date.getTime();
        };
        void run(
          () => apiPost({ action: 'postponeMany', ids, days: 1 }),
          (current) => current.map((todo) => {
            if (!wanted.has(todo.id)) return todo;
            const next = { ...todo };
            if (todo.due !== undefined) next.due = shift(todo.due);
            if (todo.start !== undefined) next.start = shift(todo.start);
            delete next.reminded;
            delete next.snoozeUntil;
            delete next.snoozeKind;
            return next;
          }),
        );
      };

      /**
       * Render one notes body as safe inline nodes: URLs link out, **bold**,
       * *italic*, and `code` emphasize, newlines split lines. Built as React
       * elements — never innerHTML — so hostile text cannot inject markup.
       */
      const renderNotesInline = (notes) => {
        const parts = [];
        let key = 0;
        const urlPattern = /(https?:\/\/[^\s<>"')\]]+)/g;
        const emphasize = (segment, segmentKey) => {
          // Bold, then italic, then code — left to right, no nesting.
          const nodes = [];
          let at = 0;
          const pattern = /\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`/g;
          let match;
          while ((match = pattern.exec(segment)) !== null) {
            if (match.index > at) nodes.push(segment.slice(at, match.index));
            if (match[1] !== undefined) nodes.push(h('strong', { key: segmentKey + 'b' + (key += 1) }, match[1]));
            else if (match[2] !== undefined) nodes.push(h('em', { key: segmentKey + 'i' + (key += 1) }, match[2]));
            else nodes.push(h('code', { key: segmentKey + 'c' + (key += 1) }, match[3]));
            at = match.index + match[0].length;
          }
          if (at < segment.length) nodes.push(segment.slice(at));
          return nodes;
        };
        const lines = String(notes).split(/\n/);
        for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
          let at = 0;
          let match;
          urlPattern.lastIndex = 0;
          while ((match = urlPattern.exec(lines[lineIndex])) !== null) {
            if (match.index > at) parts.push(...emphasize(lines[lineIndex].slice(at, match.index), 't' + key));
            parts.push(h('a', {
              key: 'u' + (key += 1),
              className: 'dsh-plan-notes-link',
              href: match[1],
              target: '_blank',
              rel: 'noopener noreferrer',
            }, match[1].length > 48 ? match[1].slice(0, 48) + '…' : match[1]));
            at = match.index + match[0].length;
          }
          if (at < lines[lineIndex].length) parts.push(...emphasize(lines[lineIndex].slice(at), 't' + key));
          if (lineIndex < lines.length - 1) parts.push(h('br', { key: 'br' + (key += 1) }));
        }
        return parts;
      };

      /** The per-row tag chips; clicking one searches it on the All tab. */
      const renderTagChips = (item) => (
        Array.isArray(item.tags) && item.tags.length > 0
          ? item.tags.map((tag) => h('button', {
            key: tag,
            type: 'button',
            className: 'dsh-plan-tagchip',
            'aria-label': t('search.label') + ': #' + tag,
            title: '#' + tag,
            onClick: () => {
              setTab('all');
              setSearch('#' + tag);
            },
          }, '#' + tag))
          : null
      );

      /** The clock half of a reminder stamp: HH:MM. */
      const clockOf = (ms) => {
        const date = new Date(ms);
        return pad2(date.getHours()) + ':' + pad2(date.getMinutes());
      };

      /**
       * The per-row reminder badge: a bell beside the due chip for an open
       * todo with a rule, its tooltip naming the anchor ("开始时 · 到时"),
       * dimmed once every anchor was delivered, with the snooze time while
       * one is pending. Clicking opens the time editor, where the rule lives.
       */
      const renderRemindBadge = (item) => {
        if (item.remind === undefined || item.done) return null;
        const snoozed = item.snoozeUntil !== undefined;
        const kinds = remindAnchorsOf(item);
        const stamps = item.reminded !== undefined && typeof item.reminded === 'object' ? item.reminded : {};
        const fired = kinds.length > 0 && kinds.every((kind) => stamps[kind] !== undefined) && !snoozed;
        const pending = kinds.filter((kind) => stamps[kind] === undefined);
        const title = snoozed
          ? t('remind.snoozed', { time: clockOf(item.snoozeUntil) })
          : fired ? t('remind.fired')
            : t('remind.badge', {
              when: (kinds.length > 1 && pending.length === 1 ? (pending[0] === 'start' ? t('remind.anchor.start') : t('remind.anchor.due')) + ' · ' : '')
                + remindOffsetLabel(item.remind.offsetMin, t),
            });
        return h('button', {
          type: 'button',
          className: 'dsh-plan-remind' + (snoozed ? ' dsh-plan-remind-snoozed' : fired ? ' dsh-plan-remind-fired' : ''),
          title,
          'aria-label': title,
          'data-testid': 'plan-remind-badge',
          onClick: () => { startDueEdit(item); },
        }, h(BellGlyph));
      };

      /** The per-row pin toggle in the hover actions. */
      const renderPinToggle = (item) => h('button', {
        type: 'button',
        className: 'dsh-plan-iconbtn2' + (item.pinned === true ? ' dsh-plan-iconbtn2-on' : ''),
        'aria-label': item.pinned === true ? t('pin.remove') : t('pin'),
        title: item.pinned === true ? t('pin.remove') : t('pin'),
        onClick: () => { togglePin(item); },
      }, h(PinGlyph));

      /** The notes display line under a row's text, when not editing. */
      const renderNotesLine = (item) => (
        (textEdit === null || textEdit.id !== item.id) && item.notes !== undefined
          ? h('span', {
            className: 'dsh-plan-notes',
            onMouseEnter: (event) => { showTip(item, event.currentTarget); },
            onMouseLeave: hideTip,
          }, renderNotesInline(item.notes))
          : null
      );

      /**
       * Show the title + full-content tooltip for one row after a short
       * beat, anchored under the hovered element (flipping above near the
       * viewport bottom). Nothing pops when the row already shows all of it.
       */
      const showTip = (item, target) => {
        if (hoverTipTimer.current !== null) window.clearTimeout(hoverTipTimer.current);
        hoverTipTimer.current = window.setTimeout(() => {
          const content = item.notes !== undefined ? item.notes : null;
          if (content === null && item.text.length <= MAX_TITLE) return;
          const rect = target.getBoundingClientRect();
          const flipUp = rect.bottom + 180 > window.innerHeight;
          setHoverTip({
            title: item.text,
            content,
            left: Math.min(rect.left, Math.max(8, window.innerWidth - 352)),
            top: flipUp ? undefined : rect.bottom + 6,
            bottom: flipUp ? window.innerHeight - rect.top + 6 : undefined,
          });
        }, 220);
      };

      /** Hide the tooltip at once; a quick sweep never pops it. */
      const hideTip = () => {
        if (hoverTipTimer.current !== null) {
          window.clearTimeout(hoverTipTimer.current);
          hoverTipTimer.current = null;
        }
        setHoverTip((prev) => (prev === null ? prev : null));
      };

      React.useEffect(() => () => {
        if (hoverTipTimer.current !== null) window.clearTimeout(hoverTipTimer.current);
      }, []);

      /** The inline text/tags/notes editor or the plain text button, shared by every row kind. */
      const renderTextOrEditor = (item) => (
        textEdit !== null && textEdit.id === item.id
          ? h('div', { className: 'dsh-plan-text-edit' },
            h('input', {
              className: 'dsh-plan-input',
              type: 'text',
              value: textEdit.text,
              maxLength: MAX_TITLE,
              autoFocus: true,
              'aria-label': t('edit.text.label'),
              onChange: (event) => { setTextEdit({ ...textEdit, text: event.target.value }); },
              onKeyDown: onTextEditKeyDown,
            }),
            h('input', {
              className: 'dsh-plan-input',
              type: 'text',
              value: textEdit.tags,
              maxLength: 200,
              placeholder: t('tags.placeholder'),
              'aria-label': t('tags.label'),
              onChange: (event) => { setTextEdit({ ...textEdit, tags: event.target.value }); },
              onKeyDown: onTextEditKeyDown,
            }),
            h('textarea', {
              className: 'dsh-plan-notes-input',
              value: textEdit.notes,
              maxLength: MAX_NOTES,
              placeholder: t('edit.notes.placeholder'),
              'aria-label': t('edit.notes.label'),
              onChange: (event) => { setTextEdit({ ...textEdit, notes: event.target.value }); },
              onKeyDown: onTextEditKeyDown,
            }),
            h('div', { className: 'dsh-plan-text-edit-actions' },
              h('button', {
                type: 'button',
                className: 'dsh-plan-due-btn',
                disabled: textEdit.text.trim() === '',
                onClick: saveTextEdit,
              }, t('due.save')),
              h('button', {
                type: 'button',
                className: 'dsh-plan-due-btn',
                onClick: () => { setTextEdit(null); },
              }, t('due.cancel')),
            ),
          )
          : h('button', {
            type: 'button',
            className: 'dsh-plan-text',
            onClick: () => { startTextEdit(item); },
            onMouseEnter: (event) => { showTip(item, event.currentTarget); },
            onMouseLeave: hideTip,
          }, item.text)
      );

      /** The per-row multi-select circle, shared by both row kinds. */
      const renderSelectToggle = (item) => {
        const selected = selection.has(item.id);
        const className = 'dsh-plan-sel'
          + (selected ? ' dsh-plan-sel-on' : '')
          + (selection.size > 0 ? ' dsh-plan-sel-show' : '');
        return h('button', {
          type: 'button',
          className,
          'aria-pressed': selected,
          'aria-label': t('batch.select'),
          title: t('batch.select'),
          onClick: () => { toggleSelect(item.id); },
        });
      };

      /**
       * The row's leading control: a priority-colored dot (gray when
       * unranked) that turns into the checkbox on hover and stays a filled,
       * checked box once done. One click completes or reopens the todo.
       */
      const renderLeadCheck = (item, label) => h('input', {
        type: 'checkbox',
        className: 'dsh-plan-check dsh-plan-dot' + (item.priority !== undefined ? ' dsh-plan-dot-' + item.priority : ''),
        checked: item.done,
        'aria-label': label,
        'data-testid': 'plan-lead-check',
        onChange: () => { toggle(item.id); },
      });

      /** The per-row quadrant button: click opens the 2×2 picker at the button. */
      const renderPriorityToggle = (item) => {
        const prio = item.priority;
        const className = 'dsh-plan-prio' + (prio !== undefined ? ' dsh-plan-prio-' + prio : '');
        return h('button', {
          type: 'button',
          className,
          'aria-label': t('priority.set', { level: prio === undefined ? t('priority.none') : t('priority.' + prio) }),
          title: prio === undefined ? t('priority.label') : t('priority.' + prio),
          onClick: (event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setPrioPick({
              id: item.id,
              left: rect.left,
              top: rect.bottom + 4,
              bottom: window.innerHeight - rect.top + 4,
            });
          },
        }, h(QuadrantGlyph, { active: prio }));
      };

      /** One todo row, shared by every list the panel renders. */
      const renderTodoRow = (item, showPlanChip, onDetach) => {
        const isOverdue = !item.done && item.due !== undefined && item.due < now;
        const inProgress = !item.done && item.start !== undefined && item.start <= now
          && (item.due === undefined || item.due > now);
        const editingTime = dueEdit !== null && dueEdit.id === item.id;
        const editingText = textEdit !== null && textEdit.id === item.id;
        const plan = showPlanChip && item.planId !== undefined ? planById.get(item.planId) : undefined;
        const shortTitle = item.text.length > 80 ? item.text.slice(0, 80) + '…' : item.text;
        const hasTime = item.due !== undefined || item.start !== undefined;
        // Computed only for rows that carry a time: an undated todo would
        // otherwise reach formatDue(undefined), whose Intl formatter throws
        // RangeError: Invalid time value and blanks the whole panel.
        const chipText = hasTime ? (() => {
          if (item.start !== undefined && item.due !== undefined) {
            if (startOfDay(item.start) === startOfDay(item.due)) {
              const from = new Date(item.start);
              const to = new Date(item.due);
              return pad2(from.getHours()) + ':' + pad2(from.getMinutes())
                + '–' + pad2(to.getHours()) + ':' + pad2(to.getMinutes());
            }
            // Cross-day blocks keep their dates; a bare clock pair would read
            // as one day.
            return formatDue(item.start, now, t, false) + ' – ' + formatDue(item.due, now, t, false);
          }
          if (item.start !== undefined) return formatDue(item.start, now, t, true);
          return formatDue(item.due, now, t, isOverdue);
        })() : null;
        const chipPrefix = isOverdue ? t('status.overdue')
          : inProgress ? t('status.now')
            : (item.id === nextUpId ? t('status.next') : null);
        const rowClass = (item.done ? 'dsh-plan-row dsh-plan-row-done'
          : inProgress ? 'dsh-plan-row dsh-plan-row-now' : 'dsh-plan-row')
          + (selection.has(item.id) ? ' dsh-plan-row-sel' : '')
          + (kbdId === item.id ? ' dsh-plan-kbd-focus' : '');
        return h('li', {
          key: item.id,
          className: rowClass,
          'data-kbd-id': item.id,
          ...rowProps(item.id),
        },
          renderSelectToggle(item),
          renderLeadCheck(item, shortTitle),
          h('div', { className: 'dsh-plan-main-col' },
            renderTextOrEditor(item),
            !editingText && item.notes !== undefined
              ? h('span', { className: 'dsh-plan-notes', title: item.notes }, renderNotesInline(item.notes)) : null,
          ),
          renderPriorityToggle(item),
          item.repeat !== undefined ? h('span', {
            className: 'dsh-plan-repeat',
            title: (repeatText(item.repeat, t) || '') + ' · ' + t('repeat.hint'),
            'aria-label': t('repeat.badge'),
          }, '↻') : null,
          editingTime ? h(DateEditor, {
            value: dueEdit.value,
            startValue: dueEdit.start,
            startLabel: t('start.label'),
            fieldLabel: t('add.time'),
            saveLabel: t('due.save'),
            clearLabel: t('due.clear'),
            cancelLabel: t('due.cancel'),
            canClear: item.due !== undefined || item.start !== undefined,
            remind: {
              t,
              offset: dueEdit.remind,
              onChange: (value) => { setDueEdit({ ...dueEdit, remind: value }); },
              at: dueEdit.remindAt,
              hasBoth: dueEdit.value !== '' && dueEdit.start !== '',
              onAtChange: (value) => { setDueEdit({ ...dueEdit, remindAt: value }); },
            },
            repeat: {
              t,
              freq: dueEdit.freq,
              weekdays: dueEdit.weekdays,
              every: dueEdit.every,
              monthDay: dueEdit.monthDay,
              until: dueEdit.until,
              onFreq: (value) => { setDueEdit({ ...dueEdit, freq: value }); },
              onWeekdays: (value) => { setDueEdit({ ...dueEdit, weekdays: value }); },
              onEvery: (value) => { setDueEdit({ ...dueEdit, every: value }); },
              onMonthDay: (value) => { setDueEdit({ ...dueEdit, monthDay: value }); },
              onUntil: (value) => { setDueEdit({ ...dueEdit, until: value }); },
            },
            onChange: (value) => { setDueEdit({ ...dueEdit, value }); },
            onStartChange: (start) => { setDueEdit({ ...dueEdit, start }); },
            onSave: saveDueEdit,
            onClear: clearDueEdit,
            onCancel: () => { setDueEdit(null); },
            onKeyDown: onDueEditKeyDown,
          })
            : hasTime ? h('button', {
              type: 'button',
              className: isOverdue ? 'dsh-plan-due dsh-plan-due-overdue'
                : inProgress ? 'dsh-plan-due dsh-plan-due-now' : 'dsh-plan-due',
              'aria-label': t('due.edit'),
              'data-testid': 'plan-due-chip',
              onClick: () => { startDueEdit(item); },
            },
              chipPrefix !== null ? h('strong', null, chipPrefix, ' · ') : null,
              h('span', null, chipText),
            )
              : h('button', {
                type: 'button',
                className: 'dsh-plan-due-add',
                'aria-label': t('due.add'),
                onClick: () => { startDueEdit(item); },
              }, h(ClockGlyph)),
          renderRemindBadge(item),
          isOverdue ? h('button', {
            type: 'button',
            className: 'dsh-plan-postpone',
            'aria-label': t('postpone'),
            title: t('postpone'),
            onClick: () => { postpone(item); },
          }, h(PostponeGlyph), t('postpone.short')) : null,
          item.repeat !== undefined && !item.done ? h('button', {
            type: 'button',
            className: 'dsh-plan-due-add',
            'aria-label': t('skip'),
            title: t('skip'),
            onClick: () => { skipRound(item); },
          }, h(SkipGlyph)) : null,
          onDetach !== undefined ? h('button', {
            type: 'button',
            className: 'dsh-plan-chip',
            'aria-label': t('plan.step.detach'),
            title: t('plan.step.detach'),
            onClick: () => { onDetach(item.id); },
          }, h('span', null, t('plan.step.detach.short'))) : null,
          plan !== undefined ? h('button', {
            type: 'button',
            className: 'dsh-plan-chip',
            'aria-label': t('plan.view', { title: plan.title }),
            onClick: () => {
              setTab('plans');
              setExpandedPlanId(plan.id);
            },
          }, h('span', null, '#' + plan.title)) : null,
          renderTagChips(item),
          h('span', { className: 'dsh-plan-acts' },
            renderPinToggle(item),
            h('button', {
              type: 'button',
              className: 'dsh-plan-remove',
              // The label quotes the text but stays short for screen readers
              // when a todo runs long; the title tooltip carries it in full.
              'aria-label': t('remove', { title: shortTitle }),
              title: t('remove', { title: item.text }),
              onClick: () => { remove(item.id); },
            }, h(RemoveGlyph)),
          ),
        );
      };

      /**
       * One Today-tab timeline row: the block's clock on a left rail, the
       * body to its right. A same-day block puts start and end in the rail
       * column (no duplicate chip); a cross-day block keeps its dates on a
       * chip; a start-only row trails an arrow. Clicking the clock opens
       * the shared time editor inside the row body.
       */
      const renderTimelineRow = (item) => {
        const isOverdue = !item.done && item.due !== undefined && item.due < now;
        const inProgress = !item.done && item.start !== undefined && item.start <= now
          && (item.due === undefined || item.due > now);
        const editingTime = dueEdit !== null && dueEdit.id === item.id;
        const editingText = textEdit !== null && textEdit.id === item.id;
        const plan = item.planId !== undefined ? planById.get(item.planId) : undefined;
        const shortTitle = item.text.length > 80 ? item.text.slice(0, 80) + '…' : item.text;
        const clockOf = (ms) => pad2(new Date(ms).getHours()) + ':' + pad2(new Date(ms).getMinutes());
        const sameDayBlock = item.start !== undefined && item.due !== undefined
          && startOfDay(item.start) === startOfDay(item.due);
        const timeChildren = [];
        if (item.start !== undefined) timeChildren.push(h('b', { key: 'start' }, clockOf(item.start)));
        else if (item.due !== undefined) timeChildren.push(h('b', { key: 'due' }, clockOf(item.due)));
        if (sameDayBlock) timeChildren.push(h('span', { key: 'end' }, clockOf(item.due)));
        if (item.start !== undefined && item.due === undefined) timeChildren.push(h('span', { key: 'open' }, '→'));
        const crossChip = !sameDayBlock && item.start !== undefined && item.due !== undefined
          ? formatDue(item.start, now, t, false) + ' – ' + formatDue(item.due, now, t, false)
          : null;
        const statusText = isOverdue ? t('status.overdue')
          : inProgress ? t('status.now')
            : (item.id === nextUpId ? t('status.next') : null);
        const statusClass = isOverdue ? 'dsh-plan-status dsh-plan-status-danger'
          : inProgress ? 'dsh-plan-status'
            : (item.id === nextUpId ? 'dsh-plan-status dsh-plan-status-next' : null);
        const rowClass = (item.done ? 'dsh-plan-trow dsh-plan-trow-done'
          : inProgress ? 'dsh-plan-trow dsh-plan-trow-now'
            : (item.id === nextUpId ? 'dsh-plan-trow dsh-plan-trow-next' : 'dsh-plan-trow'))
          + (selection.has(item.id) ? ' dsh-plan-trow-sel' : '')
          + (kbdId === item.id ? ' dsh-plan-kbd-focus' : '');
        return h('li', {
          key: item.id,
          className: rowClass,
          'data-kbd-id': item.id,
          ...rowProps(item.id),
        },
          h('button', {
            type: 'button',
            className: 'dsh-plan-ttime',
            'aria-label': t('due.edit'),
            title: t('due.edit'),
            onClick: () => { startDueEdit(item); },
          }, timeChildren),
          h('span', { className: 'dsh-plan-node', 'aria-hidden': 'true' }),
          h('div', { className: 'dsh-plan-tbody' },
            renderSelectToggle(item),
            renderLeadCheck(item, shortTitle),
            h('div', { className: 'dsh-plan-tcol' },
              renderTextOrEditor(item),
              !editingText && item.notes !== undefined
                ? h('span', { className: 'dsh-plan-notes', title: item.notes }, renderNotesInline(item.notes)) : null,
            ),
            statusClass !== null ? h('span', { className: statusClass }, statusText) : null,
            renderPriorityToggle(item),
            item.repeat !== undefined ? h('span', {
              className: 'dsh-plan-repeat',
              title: (repeatText(item.repeat, t) || '') + ' · ' + t('repeat.hint'),
              'aria-label': t('repeat.badge'),
            }, '↻') : null,
            crossChip !== null ? h('button', {
              type: 'button',
              className: 'dsh-plan-due',
              'aria-label': t('due.edit'),
              title: t('due.edit'),
              onClick: () => { startDueEdit(item); },
            }, h('span', null, crossChip)) : null,
            renderRemindBadge(item),
            plan !== undefined ? h('button', {
              type: 'button',
              className: 'dsh-plan-chip',
              'aria-label': t('plan.view', { title: plan.title }),
              onClick: () => {
                setTab('plans');
                setExpandedPlanId(plan.id);
              },
            }, h('span', null, '#' + plan.title)) : null,
            renderTagChips(item),
            h('span', { className: 'dsh-plan-acts' },
              renderPinToggle(item),
              item.repeat !== undefined && !item.done ? h('button', {
                type: 'button',
                className: 'dsh-plan-due-add',
                'aria-label': t('skip'),
                title: t('skip'),
                onClick: () => { skipRound(item); },
              }, h(SkipGlyph)) : null,
              h('button', {
                type: 'button',
                className: 'dsh-plan-remove',
                'aria-label': t('remove', { title: shortTitle }),
                title: t('remove', { title: item.text }),
                onClick: () => { remove(item.id); },
              }, h(RemoveGlyph)),
            ),
            editingTime ? h(DateEditor, {
              value: dueEdit.value,
              startValue: dueEdit.start,
              startLabel: t('start.label'),
              fieldLabel: t('add.time'),
              saveLabel: t('due.save'),
              clearLabel: t('due.clear'),
              cancelLabel: t('due.cancel'),
              canClear: item.due !== undefined || item.start !== undefined,
              remind: {
                t,
                offset: dueEdit.remind,
                onChange: (value) => { setDueEdit({ ...dueEdit, remind: value }); },
                at: dueEdit.remindAt,
                hasBoth: dueEdit.value !== '' && dueEdit.start !== '',
                onAtChange: (value) => { setDueEdit({ ...dueEdit, remindAt: value }); },
              },
              repeat: {
                t,
                freq: dueEdit.freq,
                weekdays: dueEdit.weekdays,
                every: dueEdit.every,
                monthDay: dueEdit.monthDay,
                until: dueEdit.until,
                onFreq: (value) => { setDueEdit({ ...dueEdit, freq: value }); },
                onWeekdays: (value) => { setDueEdit({ ...dueEdit, weekdays: value }); },
                onEvery: (value) => { setDueEdit({ ...dueEdit, every: value }); },
                onMonthDay: (value) => { setDueEdit({ ...dueEdit, monthDay: value }); },
                onUntil: (value) => { setDueEdit({ ...dueEdit, until: value }); },
              },
              onChange: (value) => { setDueEdit({ ...dueEdit, value }); },
              onStartChange: (start) => { setDueEdit({ ...dueEdit, start }); },
              onSave: saveDueEdit,
              onClear: clearDueEdit,
              onCancel: () => { setDueEdit(null); },
              onKeyDown: onDueEditKeyDown,
            }) : null,
          ),
        );
      };

      /** One plan card: header with progress and deadline, expandable steps. */
      const renderPlanCard = (plan) => {
        const steps = todos
          .filter((todo) => todo.planId === plan.id)
          .sort((left, right) => {
            if (left.done !== right.done) return left.done ? 1 : -1;
            const leftDue = left.due !== undefined ? left.due : Number.POSITIVE_INFINITY;
            const rightDue = right.due !== undefined ? right.due : Number.POSITIVE_INFINITY;
            if (leftDue !== rightDue) return leftDue - rightDue;
            const leftRank = priorityRankOf(left);
            const rightRank = priorityRankOf(right);
            if (leftRank !== rightRank) return leftRank - rightRank;
            return left.createdAt - right.createdAt;
          });
        const doneCount = steps.filter((step) => step.done).length;
        const expanded = expandedPlanId === plan.id;
        const deadlineOverdue = !plan.done && plan.deadline !== undefined && plan.deadline < now;
        const editingDeadline = deadlineEdit !== null && deadlineEdit.id === plan.id;
        const editingTitle = planTitleEdit !== null && planTitleEdit.id === plan.id;
        const shortTitle = plan.title.length > 80 ? plan.title.slice(0, 80) + '…' : plan.title;
        return h('li', {
          key: plan.id,
          className: (plan.done ? 'dsh-plan-card dsh-plan-card-done' : 'dsh-plan-card')
            + (kbdId === plan.id ? ' dsh-plan-kbd-focus' : ''),
          'data-kbd-id': plan.id,
          ...rowProps(plan.id),
        },
          h('div', { className: 'dsh-plan-card-head' },
            h('input', {
              type: 'checkbox',
              className: 'dsh-plan-check',
              checked: plan.done,
              'aria-label': t('plan.complete'),
              onChange: () => { togglePlan(plan.id); },
            }),
            editingTitle ? h('input', {
              className: 'dsh-plan-card-title-edit',
              type: 'text',
              value: planTitleEdit.value,
              maxLength: MAX_TEXT,
              autoFocus: true,
              'aria-label': t('plan.title.label'),
              onChange: (event) => { setPlanTitleEdit({ id: plan.id, value: event.target.value }); },
              onKeyDown: onPlanTitleEditKeyDown,
            })
              : h('button', {
                type: 'button',
                className: 'dsh-plan-card-title',
                'aria-expanded': expanded,
                onClick: () => {
                  const next = expanded ? null : plan.id;
                  setExpandedPlanId(next);
                  setDeadlineEdit(null);
                  // A toggle folds any open step composer with its card.
                  setStepQuickPlanId(null);
                },
              }, plan.title),
            editingTitle ? h('button', {
              type: 'button',
              className: 'dsh-plan-due-btn',
              disabled: planTitleEdit.value.trim() === '',
              onClick: savePlanTitleEdit,
            }, t('due.save')) : null,
            editingTitle ? h('button', {
              type: 'button',
              className: 'dsh-plan-due-btn',
              onClick: () => { setPlanTitleEdit(null); },
            }, t('due.cancel')) : null,
            !editingTitle ? h('button', {
              type: 'button',
              className: 'dsh-plan-due-add',
              'aria-label': t('plan.edit'),
              title: t('plan.edit'),
              onClick: () => { setPlanTitleEdit({ id: plan.id, value: plan.title }); },
            }, h(PencilGlyph)) : null,
            h('span', { className: 'dsh-plan-card-count' },
              t('plan.progress', { done: doneCount, total: steps.length })),
            editingDeadline ? h(DateEditor, {
              value: deadlineEdit.value,
              fieldLabel: t('deadline.date.label'),
              saveLabel: t('due.save'),
              clearLabel: t('due.clear'),
              cancelLabel: t('due.cancel'),
              canClear: plan.deadline !== undefined,
              dateOnly: true,
              onChange: (value) => { setDeadlineEdit({ id: plan.id, value }); },
              onSave: saveDeadlineEdit,
              onClear: clearDeadlineEdit,
              onCancel: () => { setDeadlineEdit(null); },
              onKeyDown: onDueEditKeyDown,
            })
              : plan.deadline !== undefined ? h('button', {
                type: 'button',
                className: deadlineOverdue ? 'dsh-plan-due dsh-plan-due-overdue' : 'dsh-plan-due',
                'aria-label': t('deadline.edit'),
                onClick: () => { setDeadlineEdit({ id: plan.id, value: dateKeyOf(plan.deadline) }); },
              },
                deadlineOverdue ? h('strong', null, t('status.overdue'), ' · ') : null,
                h('span', null, t('deadline.by', {
                  // A day-granular deadline (its 23:59) reads as a plain date.
                  time: isEndOfDay(plan.deadline)
                    ? dayLabelOf(startOfDay(plan.deadline), todayStart, t)
                    : formatDue(plan.deadline, now, t, deadlineOverdue),
                })),
              )
                : h('button', {
                  type: 'button',
                  className: 'dsh-plan-due-add',
                  'aria-label': t('deadline.add'),
                  onClick: () => { setDeadlineEdit({ id: plan.id, value: '' }); },
                }, h(ClockGlyph)),
            h('button', {
              type: 'button',
              className: 'dsh-plan-remove',
              'aria-label': t('plan.remove', { title: shortTitle }),
              onClick: () => { removePlan(plan.id); },
            }, h(RemoveGlyph)),
          ),
          steps.length > 0 ? h('div', {
            className: 'dsh-plan-progress',
            role: 'progressbar',
            'aria-label': t('plan.progress.label'),
            'aria-valuemin': 0,
            'aria-valuemax': steps.length,
            'aria-valuenow': doneCount,
          }, h('div', {
            className: 'dsh-plan-progress-fill',
            style: { width: Math.round((doneCount / steps.length) * 100) + '%' },
          })) : null,
          expanded ? h('div', { className: 'dsh-plan-card-body' },
            steps.length === 0
              ? h('p', { className: 'dsh-plan-note' }, t('plan.steps.empty'))
              : h('ul', { className: 'dsh-plan-list', 'aria-label': t('list.label') },
                steps.map((step) => renderTodoRow(step, false, detachStep))),
            // The card body ends with one quiet "add a step" row; only a
            // click on it opens the composer, so expanding a plan to read
            // its steps never pops a form or scrolls the panel.
            stepQuickPlanId === plan.id
              ? h(QuickStepForm, {
                key: 'step-quick-' + plan.id,
                t,
                plans,
                todayStart,
                submitLabel: t('plan.step.add'),
                placeholderKey: 'plan.step.placeholder',
                onEscape: () => { setStepQuickPlanId(null); },
                onSubmit: makeStepSubmit(plan.id),
              })
              : h('button', {
                type: 'button',
                className: 'dsh-plan-ghost',
                'aria-label': t('plan.step.open'),
                'data-testid': 'plan-step-ghost',
                onClick: () => { setStepQuickPlanId(plan.id); },
              }, h('span', { className: 'dsh-plan-ghost-plus', 'aria-hidden': true }), t('plan.step.open')),
          ) : null,
        );
      };

      const errorLine = actionError
        ? h('p', { className: 'dsh-plan-error', role: 'alert' }, t('error.action'))
        : null;
      // The week strip: the Monday-start window around the viewed day, one
      // cell per day with its open-todo count; the arrows jump a whole week.
      const weekNames = t('repeat.weekdays').split(',');
      const weekStartDate = new Date(viewDayStart);
      weekStartDate.setDate(weekStartDate.getDate() - (weekStartDate.getDay() + 6) % 7);
      const weekStart = weekStartDate.getTime();
      const openCountOn = (dayStart) => {
        const end = new Date(dayStart);
        end.setDate(end.getDate() + 1);
        return todos.filter((todo) => {
          if (todo.done) return false;
          const anchor = anchorOf(todo);
          return anchor !== undefined && anchor >= dayStart && anchor < end.getTime();
        }).length;
      };
      const weekCells = [];
      for (let i = 0; i < 7; i++) {
        const day = new Date(weekStart);
        day.setDate(day.getDate() + i);
        const start = day.getTime();
        const isViewed = start === viewDayStart;
        const isToday = start === todayStart;
        const count = openCountOn(start);
        weekCells.push(h('button', {
          key: String(start),
          type: 'button',
          className: 'dsh-plan-week-day' + (isViewed ? ' on' : '') + (isToday ? ' today' : ''),
          'aria-pressed': isViewed,
          'aria-current': isToday ? 'date' : undefined,
          'data-testid': isViewed ? 'plan-day-label' : undefined,
          onClick: () => { setViewDay(isToday ? null : start); setDueEdit(null); setTextEdit(null); },
        },
          h('span', { className: 'dsh-plan-week-wd' }, t('weekday.short', { day: weekNames[isoWeekdayOf(start) - 1] })),
          h('span', { className: 'dsh-plan-week-dn' }, shortDateOf(start)),
          h('span', { className: 'dsh-plan-week-wc' }, count > 0 ? String(count) : ''),
        ));
      }
      const dayNav = h('div', { className: 'dsh-plan-week', role: 'group', 'aria-label': t('tab.today') },
        h('button', {
          type: 'button',
          className: 'dsh-plan-week-arrow',
          'aria-label': t('week.prev'),
          onClick: () => { shiftViewDay(-7); },
        }, '‹'),
        h('div', { className: 'dsh-plan-week-days' }, weekCells),
        h('button', {
          type: 'button',
          className: 'dsh-plan-week-arrow',
          'aria-label': t('week.next'),
          onClick: () => { shiftViewDay(7); },
        }, '›'),
        h('div', { className: 'dsh-plan-viewtoggle', role: 'group', 'aria-label': t('layout.label') },
          h('button', {
            type: 'button',
            className: 'dsh-plan-vt' + (todayLayout === 'timeline' ? ' on' : ''),
            'aria-pressed': todayLayout === 'timeline',
            title: t('layout.timeline'),
            onClick: () => { switchLayout('timeline'); },
          }, h(TimelineGlyph), t('layout.timeline')),
          h('button', {
            type: 'button',
            className: 'dsh-plan-vt' + (todayLayout === 'quadrant' ? ' on' : ''),
            'aria-pressed': todayLayout === 'quadrant',
            title: t('layout.quadrant'),
            onClick: () => { switchLayout('quadrant'); },
          }, h(QuadrantGlyph, { active: undefined }), t('layout.quadrant')),
        ),
        !viewingToday ? h('button', {
          type: 'button',
          className: 'dsh-plan-clear',
          onClick: goToday,
        }, t('day.back')) : null,
      );
      // The timeline: open items hang on the rail; today's view plants a
      // "now" line between what has begun and what is still ahead.
      const timelineRows = [];
      if (viewingToday && dayOpen.length > 0) {
        const nowClock = pad2(new Date(now).getHours()) + ':' + pad2(new Date(now).getMinutes());
        const nowLine = h('li', { key: 'nowline', className: 'dsh-plan-nowline' },
          h('span', { className: 'dsh-plan-nowdash' }),
          h('span', { className: 'dsh-plan-nowtext' }, t('now.line', { time: nowClock })));
        let planted = false;
        for (const item of dayOpen) {
          if (!planted && anchorOf(item) > now) {
            timelineRows.push(nowLine);
            planted = true;
          }
          timelineRows.push(renderTimelineRow(item));
        }
        if (!planted) timelineRows.push(nowLine);
      } else {
        for (const item of dayOpen) timelineRows.push(renderTimelineRow(item));
      }

      // ── The quadrant layout: the day's open todos triaged by matrix ──

      /** One compact time label for a quad row (same-day span, or a clock). */
      const quadTimeOf = (item) => {
        const clockOf = (ms) => pad2(new Date(ms).getHours()) + ':' + pad2(new Date(ms).getMinutes());
        if (item.start !== undefined && item.due !== undefined
          && startOfDay(item.start) === startOfDay(item.due)) return clockOf(item.start) + '–' + clockOf(item.due);
        if (item.start !== undefined && item.due === undefined) return clockOf(item.start) + ' →';
        if (item.start !== undefined) return clockOf(item.start);
        if (item.due !== undefined) return clockOf(item.due);
        return '';
      };
      // The day's open todos by quadrant; unprioritized ones wait in the inbox.
      const quadBuckets = { q1: [], q2: [], q3: [], q4: [], unsorted: [] };
      for (const item of dayOpen) {
        if (item.priority !== undefined && PRIORITY_RANK[item.priority] !== undefined) quadBuckets[item.priority].push(item);
        else quadBuckets.unsorted.push(item);
      }
      /** One compact quadrant-board row: draggable, time as a chip. */
      const renderQuadRow = (item) => {
        const isOverdue = !item.done && item.due !== undefined && item.due < now;
        const inProgress = !item.done && item.start !== undefined && item.start <= now
          && (item.due === undefined || item.due > now);
        const statusText = isOverdue ? t('status.overdue')
          : inProgress ? t('status.now')
            : (item.id === nextUpId ? t('status.next') : null);
        const statusClass = isOverdue ? 'dsh-plan-status dsh-plan-status-danger'
          : inProgress ? 'dsh-plan-status'
            : (item.id === nextUpId ? 'dsh-plan-status dsh-plan-status-next' : null);
        const time = quadTimeOf(item);
        const shortTitle = item.text.length > 80 ? item.text.slice(0, 80) + '…' : item.text;
        return h('li', {
          key: item.id,
          className: 'dsh-plan-quad-row'
            + (selection.has(item.id) ? ' dsh-plan-row-sel' : '')
            + (kbdId === item.id ? ' dsh-plan-kbd-focus' : ''),
          draggable: true,
          'data-kbd-id': item.id,
          ...rowProps(item.id),
          onDragStart: (event) => {
            quadDragRef.current = item.id;
            if (event.dataTransfer !== null) {
              event.dataTransfer.effectAllowed = 'move';
              try { event.dataTransfer.setData('text/plain', item.id); } catch (_error) { /* older engines */ }
            }
          },
          onDragEnd: () => { quadDragRef.current = null; setQuadDragOver(null); },
        },
          renderSelectToggle(item),
          renderLeadCheck(item, shortTitle),
          h('div', { className: 'dsh-plan-main-col' },
            renderTextOrEditor(item),
            renderNotesLine(item),
          ),
          statusClass !== null ? h('span', { className: statusClass }, statusText) : null,
          item.repeat !== undefined ? h('span', {
            className: 'dsh-plan-repeat',
            title: (repeatText(item.repeat, t) || '') + ' · ' + t('repeat.hint'),
            'aria-label': t('repeat.badge'),
          }, '↻') : null,
          time !== '' ? h('span', { className: 'dsh-plan-quad-time' }, time) : null,
          h('span', { className: 'dsh-plan-acts' },
            renderPriorityToggle(item),
            renderPinToggle(item),
            h('button', {
              type: 'button',
              className: 'dsh-plan-remove',
              'aria-label': t('remove', { title: shortTitle }),
              title: t('remove', { title: item.text }),
              onClick: () => { remove(item.id); },
            }, h(RemoveGlyph)),
          ),
        );
      };
      /** One matrix cell: a quadrant panel that doubles as a drop zone. */
      const renderQuadCell = (quadrant) => {
        const items = quadBuckets[quadrant];
        return h('section', {
          className: 'dsh-plan-quad dsh-plan-quad-' + quadrant
            + (quadDragOver === quadrant ? ' dsh-plan-quad-over' : ''),
          'aria-label': t('priority.' + quadrant),
          onDragOver: (event) => { event.preventDefault(); setQuadDragOver(quadrant); },
          onDragLeave: () => { setQuadDragOver((prev) => (prev === quadrant ? null : prev)); },
          onDrop: (event) => { event.preventDefault(); quadDropOn(quadrant); },
        },
          h('div', { className: 'dsh-plan-quad-head' },
            h('span', { className: 'dsh-plan-quad-dot' }),
            h('span', { className: 'dsh-plan-quad-name' }, t('priority.' + quadrant)),
            h('span', { className: 'dsh-plan-quad-hint' }, t('quad.hint.' + quadrant)),
            h('span', { className: 'dsh-plan-quad-count' }, String(items.length)),
          ),
          items.length > 0
            ? h('ul', { className: 'dsh-plan-quad-list' }, items.map(renderQuadRow))
            : h('div', { className: 'dsh-plan-quad-empty' }, t('quad.empty')),
        );
      };
      const quadrantArea = h('div', null,
        quadBuckets.unsorted.length > 0 ? h('section', {
          className: 'dsh-plan-inbox' + (quadDragOver === 'unsorted' ? ' dsh-plan-inbox-over' : ''),
          'aria-label': t('quad.unsorted'),
          'data-testid': 'plan-inbox',
          onDragOver: (event) => { event.preventDefault(); setQuadDragOver('unsorted'); },
          onDragLeave: () => { setQuadDragOver((prev) => (prev === 'unsorted' ? null : prev)); },
          // A row dropped here clears its quadrant and joins the inbox: open
          // the fold so the row it lands on is seen, not hidden.
          onDrop: (event) => { event.preventDefault(); setUnsortedOpen(true); quadDropOn('unsorted'); },
        },
          // The heading is the fold: collapsed shows the first unsorted row and
          // how many more are waiting in place of the drag hint.
          h('button', {
            type: 'button',
            className: 'dsh-plan-inbox-head dsh-plan-inbox-toggle',
            'aria-expanded': unsortedOpen,
            'aria-controls': 'plan-inbox-list',
            title: t(unsortedOpen ? 'quad.unsorted.collapse' : 'quad.unsorted.expand'),
            'data-testid': 'plan-inbox-toggle',
            onClick: () => { setUnsortedOpen(!unsortedOpen); },
          },
            h('span', { className: 'dsh-plan-inbox-dot', 'aria-hidden': 'true' }),
            h('span', { className: 'dsh-plan-inbox-name' }, t('quad.unsorted')),
            !unsortedOpen && quadBuckets.unsorted.length > 1
              ? h('span', { className: 'dsh-plan-inbox-more' }, t('overdue.more', { count: quadBuckets.unsorted.length - 1 }))
              : h('span', { className: 'dsh-plan-inbox-hint' }, t('quad.unsorted.hint')),
            h('span', { className: 'dsh-plan-inbox-count' }, t('quad.count', { count: quadBuckets.unsorted.length })),
            h(ChevronGlyph)),
          h('ul', { className: 'dsh-plan-inbox-list', id: 'plan-inbox-list' },
            (unsortedOpen ? quadBuckets.unsorted : quadBuckets.unsorted.slice(0, 1)).map(renderQuadRow)),
        ) : null,
        h('div', { className: 'dsh-plan-matrix', role: 'grid', 'aria-label': t('layout.quadrant') },
          h('span', null),
          h('div', { className: 'dsh-plan-axis-x' }, t('priority.urgent')),
          h('div', { className: 'dsh-plan-axis-x' }, t('priority.not.urgent')),
          h('div', { className: 'dsh-plan-axis-y' }, t('priority.important')),
          renderQuadCell('q1'),
          renderQuadCell('q2'),
          h('div', { className: 'dsh-plan-axis-y' }, t('priority.not.important')),
          renderQuadCell('q3'),
          renderQuadCell('q4'),
        ),
      );

      const todayBlock = h('div', null,
        dayNav,
        errorLine,
        dayPinned.length > 0 ? h('section', { className: 'dsh-plan-pinned', 'aria-label': t('pin.group', { count: dayPinned.length }) },
          h('div', { className: 'dsh-plan-group' }, t('pin.group', { count: dayPinned.length })),
          h('ul', { className: 'dsh-plan-pinned-list' },
            dayPinned.map((item) => h('li', {
              key: item.id,
              className: 'dsh-plan-pinned-row'
                + (dragOverPinned === item.id ? ' dsh-plan-pinned-row-over' : '')
                + (selection.has(item.id) ? ' dsh-plan-row-sel' : '')
                + (kbdId === item.id ? ' dsh-plan-kbd-focus' : ''),
              draggable: true,
              'data-kbd-id': item.id,
              ...rowProps(item.id),
              onDragStart: (event) => {
                dragPinnedRef.current = item.id;
                if (event.dataTransfer !== null) {
                  event.dataTransfer.effectAllowed = 'move';
                  try { event.dataTransfer.setData('text/plain', item.id); } catch (_error) { /* older engines */ }
                }
              },
              onDragOver: (event) => { event.preventDefault(); setDragOverPinned(item.id); },
              onDragLeave: () => { setDragOverPinned((prev) => (prev === item.id ? null : prev)); },
              onDrop: (event) => { event.preventDefault(); dropOnPinned(item.id); },
              onDragEnd: () => { dragPinnedRef.current = null; setDragOverPinned(null); },
            },
              renderSelectToggle(item),
              renderLeadCheck(item, item.text.length > 80 ? item.text.slice(0, 80) + '…' : item.text),
              h('div', { className: 'dsh-plan-main-col' },
                renderTextOrEditor(item),
                renderNotesLine(item),
              ),
              item.due !== undefined
                ? h('span', { className: 'dsh-plan-pinned-time' }, formatDue(item.due, now, t, false)) : null,
              renderPriorityToggle(item),
              renderTagChips(item),
              h('span', { className: 'dsh-plan-acts' },
                renderPinToggle(item),
                h('button', {
                  type: 'button',
                  className: 'dsh-plan-remove',
                  'aria-label': t('remove', { title: item.text }),
                  title: t('remove', { title: item.text }),
                  onClick: () => { remove(item.id); },
                }, h(RemoveGlyph)),
              ),
            )),
          ),
        ) : null,
        viewingToday && overdueTodos.length > 0 ? h('section', { className: 'dsh-plan-overdue', 'data-testid': 'plan-overdue' },
          // The heading is the fold: collapsed shows the first overdue row and
          // how many more there are; opened shows them all.
          h('button', {
            type: 'button',
            className: 'dsh-plan-group dsh-plan-group-overdue dsh-plan-overdue-toggle',
            'aria-expanded': overdueOpen,
            'aria-controls': 'plan-overdue-list',
            title: t(overdueOpen ? 'overdue.collapse' : 'overdue.expand'),
            'data-testid': 'plan-overdue-toggle',
            onClick: () => { setOverdueOpen(!overdueOpen); },
          },
            t('group.overdue'), ' · ', String(overdueTodos.length),
            !overdueOpen && overdueTodos.length > 1
              ? h('span', { className: 'dsh-plan-overdue-more' }, t('overdue.more', { count: overdueTodos.length - 1 }))
              : null,
            h(ChevronGlyph)),
          h('ul', { className: 'dsh-plan-list', id: 'plan-overdue-list', 'aria-label': t('group.overdue') },
            (overdueOpen ? overdueTodos : overdueTodos.slice(0, 1)).map((item) => renderTodoRow(item, true))),
        ) : null,
        ...(todayLayout === 'quadrant' ? [quadrantArea] : [
          dayOpen.length > 0 ? h('div', { className: 'dsh-plan-group' },
            (viewingToday ? t('group.today') : dayLabel), ' · ', String(dayOpen.length)) : null,
          timelineRows.length > 0 ? h('ul', { className: 'dsh-plan-tl', 'aria-label': t('group.today') },
            timelineRows) : null,
        ]),
        dayDone.length > 0 ? h('button', {
          type: 'button',
          className: 'dsh-plan-done-toggle',
          'aria-expanded': doneOpen,
          onClick: () => { setDoneOpen(!doneOpen); },
        }, t('done.toggle', { count: dayDone.length }), h(ChevronGlyph)) : null,
        doneOpen && dayDone.length > 0 ? h('ul', { className: 'dsh-plan-tl', 'aria-label': t('group.done') },
          dayDone.map((item) => renderTimelineRow(item))) : null,
        (!viewingToday || overdueTodos.length === 0) && dayOpen.length === 0 && dayDone.length === 0
          ? (mode === 'loading' || migrating
            ? h('p', { className: 'dsh-plan-note', role: 'status' }, t('loading'))
            : h('div', { className: 'dsh-plan-empty', role: 'status' },
              h('p', null, viewingToday ? t('empty.today') : t('empty.day'))))
          : null,
      );

      // ── The Calendar tab: a month grid whose chips drag between days ──

      /** Drop a dragged chip onto one day: shift by whole days, or schedule an undated chip. */
      const calDropOnDay = (dayStart) => {
        const draggedId = calDragRef.current;
        calDragRef.current = null;
        setCalDragOver(null);
        setCalDragOverUndated(false);
        if (draggedId === null) return;
        const dragged = todos.find((todo) => todo.id === draggedId);
        if (dragged === undefined) return;
        const anchor = dragged.due !== undefined ? dragged.due : dragged.start;
        if (anchor === undefined) {
          // An undated tray chip landed on a day: it becomes that day's todo.
          const due = new Date(dayStart);
          due.setHours(23, 59, 59, 999);
          void run(
            () => apiPost({ action: 'edit', id: draggedId, due: due.getTime() }),
            (current) => current.map((todo) => (todo.id === draggedId ? { ...todo, due: due.getTime() } : todo)),
          );
          return;
        }
        const days = Math.round((dayStart - startOfDay(anchor)) / 86400000);
        if (days === 0) return;
        // A selected chip carries its whole selection with it.
        const ids = selection.has(draggedId) ? [...selection] : [draggedId];
        void run(
          () => apiPost({ action: 'postponeMany', ids, days }),
          (current) => current.map((todo) => {
            if (!ids.includes(todo.id)) return todo;
            const next = { ...todo };
            if (todo.due !== undefined) next.due = shiftDayBy(todo.due, days);
            if (todo.start !== undefined) next.start = shiftDayBy(todo.start, days);
            return next;
          }),
        );
        if (ids.length > 1) setSelection(new Set());
      };

      /** Drop a dated chip back onto the tray: its times clear. */
      const calDropOnUndated = () => {
        const draggedId = calDragRef.current;
        calDragRef.current = null;
        setCalDragOver(null);
        setCalDragOverUndated(false);
        if (draggedId === null) return;
        const dragged = todos.find((todo) => todo.id === draggedId);
        if (dragged === undefined || dragged.due === undefined) return;
        void run(
          () => apiPost({ action: 'edit', id: draggedId, due: null }),
          (current) => current.map((todo) => {
            if (todo.id !== draggedId) return todo;
            const next = { ...todo };
            delete next.due;
            delete next.start;
            delete next.repeat;
            delete next.spawned;
            return next;
          }),
        );
      };

      const calYear = Math.floor(calMonth / 12);
      const calMonthIndex = ((calMonth % 12) + 12) % 12;
      const calMatrix = monthMatrixOf(calYear, calMonthIndex);
      const calMonthLabel = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'long' })
        .format(new Date(calYear, calMonthIndex, 1));
      const calTodayStart = startOfDay(now);
      const calIsCurrentMonth = new Date(now).getFullYear() === calYear && new Date(now).getMonth() === calMonthIndex;
      // Open todos grouped by their anchor day for the grid chips.
      const calTodosByDay = new Map();
      for (const todo of todos) {
        if (todo.done) continue;
        const anchor = todo.due !== undefined ? todo.due : todo.start;
        if (anchor === undefined) continue;
        const dayStart = startOfDay(anchor);
        const list = calTodosByDay.get(dayStart);
        if (list !== undefined) list.push(todo);
        else calTodosByDay.set(dayStart, [todo]);
      }
      const calUndated = todos.filter((todo) => !todo.done && todo.due === undefined && todo.start === undefined);
      /** One calendar chip's shared drag wiring. */
      const calChipDrag = (todo) => ({
        draggable: true,
        onDragStart: (event) => {
          calDragRef.current = todo.id;
          if (event.dataTransfer !== null) {
            event.dataTransfer.effectAllowed = 'move';
            try { event.dataTransfer.setData('text/plain', todo.id); } catch (_error) { /* older engines */ }
          }
        },
        onDragEnd: () => {
          calDragRef.current = null;
          setCalDragOver(null);
          setCalDragOverUndated(false);
        },
      });
      /** Jump to the Today tab viewing one day. */
      const calGoToDay = (dayStart, isToday) => {
        setTab('today');
        setViewDay(isToday ? null : dayStart);
        setDueEdit(null);
        setTextEdit(null);
      };
      const calendarBlock = mode === 'loading'
        ? h('p', { className: 'dsh-plan-note', role: 'status' }, t('loading'))
        : h('div', null,
          errorLine,
          h('div', { className: 'dsh-plan-cal-head' },
            h('button', {
              type: 'button',
              className: 'dsh-plan-week-arrow',
              'aria-label': t('cal.prev'),
              onClick: () => { setCalMonth(calMonth - 1); },
            }, '‹'),
            h('span', { className: 'dsh-plan-cal-month' }, calMonthLabel),
            h('button', {
              type: 'button',
              className: 'dsh-plan-week-arrow',
              'aria-label': t('cal.next'),
              onClick: () => { setCalMonth(calMonth + 1); },
            }, '›'),
            !calIsCurrentMonth ? h('button', {
              type: 'button',
              className: 'dsh-plan-clear',
              onClick: () => {
                const date = new Date();
                setCalMonth(date.getFullYear() * 12 + date.getMonth());
              },
            }, t('cal.today')) : null,
          ),
          h('div', { className: 'dsh-plan-cal-grid', role: 'grid' },
            weekNames.map((name) => h('div', { key: name, className: 'dsh-plan-cal-wd' }, t('weekday.short', { day: name }))),
            calMatrix.map((dayStart) => {
              const inMonth = new Date(dayStart).getMonth() === calMonthIndex;
              const isToday = dayStart === calTodayStart;
              const dayTodos = calTodosByDay.get(dayStart) || [];
              const shown = dayTodos.slice(0, 3);
              const more = dayTodos.length - shown.length;
              return h('div', {
                key: String(dayStart),
                className: 'dsh-plan-cal-cell'
                  + (inMonth ? '' : ' dsh-plan-cal-cell-out')
                  + (isToday ? ' today' : '')
                  + (calDragOver === dayStart ? ' dsh-plan-cal-cell-over' : ''),
                role: 'gridcell',
                onDragOver: (event) => { event.preventDefault(); setCalDragOver(dayStart); },
                onDragLeave: () => { setCalDragOver((prev) => (prev === dayStart ? null : prev)); },
                onDrop: (event) => { event.preventDefault(); calDropOnDay(dayStart); },
              },
                h('button', {
                  type: 'button',
                  className: 'dsh-plan-cal-date',
                  onClick: () => { calGoToDay(dayStart, isToday); },
                }, String(new Date(dayStart).getDate())),
                shown.map((todo) => h('div', {
                  key: todo.id,
                  className: 'dsh-plan-cal-chip'
                    + (todo.priority !== undefined ? ' dsh-plan-cal-chip-' + todo.priority : '')
                    + (todo.pinned === true ? ' dsh-plan-cal-chip-pin' : ''),
                  title: todo.text,
                  onClick: () => { calGoToDay(dayStart, isToday); },
                  ...calChipDrag(todo),
                },
                  todo.priority !== undefined
                    ? h('span', { className: 'dsh-plan-cal-dot' }) : null,
                  todo.pinned === true ? h('span', { className: 'dsh-plan-cal-pin' }, h(PinGlyph)) : null,
                  h('span', { className: 'dsh-plan-cal-chip-text' }, todo.text.length > 10 ? todo.text.slice(0, 10) + '…' : todo.text),
                )),
                more > 0 ? h('button', {
                  type: 'button',
                  className: 'dsh-plan-cal-more',
                  onClick: () => { calGoToDay(dayStart, isToday); },
                }, t('cal.more', { count: more })) : null,
              );
            }),
          ),
          calUndated.length > 0 ? h('div', {
            className: 'dsh-plan-cal-tray' + (calDragOverUndated ? ' dsh-plan-cal-tray-over' : ''),
            onDragOver: (event) => { event.preventDefault(); setCalDragOverUndated(true); },
            onDragLeave: () => { setCalDragOverUndated(false); },
            onDrop: (event) => { event.preventDefault(); calDropOnUndated(); },
          },
            h('div', { className: 'dsh-plan-group' }, t('cal.undated')),
            h('div', { className: 'dsh-plan-cal-tray-chips' },
              calUndated.map((todo) => h('div', {
                key: todo.id,
                className: 'dsh-plan-cal-chip'
                  + (todo.priority !== undefined ? ' dsh-plan-cal-chip-' + todo.priority : '')
                  + (todo.pinned === true ? ' dsh-plan-cal-chip-pin' : ''),
                title: todo.text,
                onClick: () => { setTab('all'); },
                ...calChipDrag(todo),
              },
                todo.priority !== undefined
                  ? h('span', { className: 'dsh-plan-cal-dot' }) : null,
                h('span', { className: 'dsh-plan-cal-chip-text' }, todo.text.length > 14 ? todo.text.slice(0, 14) + '…' : todo.text),
              )),
            ),
          ) : null,
        );

      const plansBlock = mode === 'loading'
        ? h('p', { className: 'dsh-plan-note', role: 'status' }, t('loading'))
        : h('div', null,
        // The plan generator's goal bar sits on top of the Plans tab (api mode only).
        mode === 'api' ? h(GoalBar, { key: 'goal', t, onSubmit: (goal) => { void startGeneration(goal); } }) : null,
        mode !== 'api'
          ? h('p', { className: 'dsh-plan-note' }, t('plans.unavailable'))
          : h('p', { className: 'dsh-plan-note' }, t('plan.new.hint')),
        errorLine,
        mode === 'api' && plans.length === 0 && !migrating
          ? h('div', { className: 'dsh-plan-empty', role: 'status' },
            h('p', null, t('plan.empty')))
          : null,
        mode === 'api' && sortedPlans.length > 0
          ? h('ul', { className: 'dsh-plan-cards', 'aria-label': t('tab.plans'), 'data-testid': 'plan-cards' },
            sortedPlans.map((plan) => renderPlanCard(plan)))
          : null,
      );

      // The All tab interleaves day headers between its rows so a long list
      // stays navigable; the homogeneous completed filter keeps a flat list.
      const doneVisible = sorted.filter((item) => item.done).length;
      const allRows = [];
      if (filter !== 'completed' && sorted.length > 0) {
        const dayCounts = new Map();
        for (const item of sorted) {
          if (item.done) continue;
          const day = item.due !== undefined ? startOfDay(item.due) : null;
          dayCounts.set(day, (dayCounts.get(day) || 0) + 1);
        }
        let previousDay;
        let doneHeaderShown = false;
        for (const item of sorted) {
          if (item.done) {
            if (!doneHeaderShown) {
              doneHeaderShown = true;
              allRows.push(h('li', {
                key: 'done-header',
                className: 'dsh-plan-list-header',
              }, t('group.done'), ' · ', String(doneVisible)));
            }
            allRows.push(renderTodoRow(item, true));
            continue;
          }
          const day = item.due !== undefined ? startOfDay(item.due) : null;
          if (day !== previousDay) {
            previousDay = day;
            const overdueDay = day !== null && day < todayStart;
            allRows.push(h('li', {
              key: 'day-' + (day === null ? 'none' : String(day)),
              className: overdueDay
                ? 'dsh-plan-list-header dsh-plan-list-header-overdue'
                : 'dsh-plan-list-header',
            },
              (day === null ? t('group.undated') : dayLabelOf(day, todayStart, t)),
              ' · ', String(dayCounts.get(day) || 0)));
          }
          allRows.push(renderTodoRow(item, true));
        }
      }

      // ── The Stats tab and the weekly review ──

      /** Move the viewed period by one; the anchor stays inside the new period. */
      const shiftStats = (delta) => {
        const base = statsAnchor === null ? now : statsAnchor;
        setStatsAnchor(shiftAnchorOf(statsPeriod, base, delta));
      };

      /** Show last week's review: its numbers first, marked seen when it closes. */
      const openReview = async () => {
        const lastWeek = shiftAnchorOf('week', statsAnchor === null ? now : statsAnchor, -1);
        try {
          const body = await apiStats('week', lastWeek);
          setReview({ stats: body, week: isoWeekKey(lastWeek) });
        } catch (_error) {
          setActionError(true);
        }
      };

      /** Close the review and remember the week it covered. */
      const closeReview = () => {
        const week = review !== null ? review.week : null;
        setReview(null);
        if (week !== null && prefs.reviewSeenWeek !== week) {
          setPrefs({ ...prefs, reviewSeenWeek: week });
          void apiPost({ action: 'review.seen', week }).then(applyResponse).catch(() => {});
        }
      };

      /**
       * Ask the agent for a review (or, with a plan id, scheduling advice for
       * that plan): the host starts a conversation with the prompt, or hands
       * the prompt back for the clipboard when it cannot.
       */
      const agentReview = async (planId) => {
        const period = review !== null ? review.stats : statsData;
        if (mode !== 'api' || period === null) return;
        try {
          const body = await apiPost({ action: 'review.agent', from: period.from, to: period.to, ...(planId !== undefined ? { planId } : {}) });
          if (body !== null && typeof body === 'object' && body.launched !== true && typeof body.prompt === 'string') {
            await navigator.clipboard.writeText(body.prompt);
            setNotice({ text: t('review.manual.notice'), tag: 'gen' });
          }
          if (review !== null) closeReview();
        } catch (_error) {
          setActionError(true);
        }
      };

      /** "Move to next week": the period's open, due tasks shift to next week's Monday, clock times kept. */
      const carryToNextWeek = () => {
        if (review === null) return;
        const ids = todos.filter((todo) => !todo.done && todo.firstDue !== undefined && todo.firstDue < review.stats.to && todo.due !== undefined).map((todo) => todo.id);
        if (ids.length === 0) return;
        const nextMonday = periodRangeOf('week', now).to;
        const days = Math.max(1, Math.round((nextMonday - startOfDayLocal(now)) / (24 * 3600 * 1000)));
        void run(() => apiPost({ action: 'postpone', ids, days }), (list) => list);
      };

      const statsBlock = h(StatsTab, {
        t,
        stats: statsData,
        state: statsState,
        period: statsPeriod,
        now,
        onShift: shiftStats,
        onBack: () => { setStatsAnchor(null); },
        onBackToToday: () => { setViewDay(null); setTab('today'); },
        onToday: () => { setViewDay(null); setTab('today'); },
        onOpenPlans: () => { setTab('plans'); },
        onOpenPlan: (planId) => { setExpandedPlanId(planId); setTab('plans'); },
        onViewAll: () => { setTab('all'); },
        onTag: (tag) => { setSearch('#' + tag); setTab('all'); },
        onOpenActive: () => { setFilter('active'); setSearch(''); setTab('all'); },
        onOpenDay: (key) => { setViewDay(new Date(key + 'T12:00:00').getTime()); setTab('today'); },
        onOpenMonth: (monthKey) => {
          // A month label or a gap-month insight: the month view of that month (the 15th at noon sits safely inside).
          setStatsPeriod('month');
          setStatsAnchor(new Date(Number(monthKey.slice(0, 4)), Number(monthKey.slice(5, 7)) - 1, 15, 12).getTime());
        },
        completions,
        onAgent: (planId) => { void agentReview(planId); },
        onMethod: () => { setMethodOpen(true); },
      });

      const allBlock = h('div', null,
        errorLine,
        h('div', { className: 'dsh-plan-search' },
          h('input', {
            ref: searchRef,
            className: 'dsh-plan-search-input',
            type: 'search',
            value: search,
            placeholder: t('search.placeholder'),
            'aria-label': t('search.label'),
            'data-testid': 'plan-search',
            onChange: (event) => { setSearch(event.target.value); },
            onKeyDown: (event) => {
              // Escape clears an active search before anything else consumes it.
              if (event.key === 'Escape' && search !== '') {
                event.preventDefault();
                event.stopPropagation();
                setSearch('');
              }
            },
          }),
          search !== '' ? h('button', {
            type: 'button',
            className: 'dsh-plan-search-clear',
            'aria-label': t('search.clear'),
            title: t('search.clear'),
            onClick: () => { setSearch(''); },
          }, '×') : null,
        ),
        h('div', { className: 'dsh-plan-toolbar' },
          h('div', { className: 'dsh-plan-filters', role: 'group', 'aria-label': t('filter.label') },
            FILTERS.map((value) => h('button', {
              key: value,
              type: 'button',
              className: 'dsh-plan-filter',
              'aria-pressed': filter === value,
              onClick: () => { setFilter(value); },
            }, t('filter.' + value))),
          ),
          h('div', { className: 'dsh-plan-toolbar-actions' },
            completedCount > 0 ? h('button', {
              type: 'button',
              className: 'dsh-plan-clear',
              onClick: clearCompleted,
            }, t('clear.completed')) : null,
            h('button', {
              type: 'button',
              className: 'dsh-plan-clear',
              'aria-label': t('export.ics'),
              title: t('export.ics'),
              onClick: exportIcs,
            }, t('export.ics')),
            h('button', {
              type: 'button',
              className: 'dsh-plan-clear',
              'aria-label': t('export.json'),
              title: t('export.json'),
              onClick: exportJson,
            }, t('export.json')),
            h('button', {
              type: 'button',
              className: 'dsh-plan-clear',
              'aria-expanded': importOpen,
              onClick: () => { setImportOpen(!importOpen); },
            }, t('import')),
            importOpen ? h('div', {
              className: 'dsh-plan-kbd-overlay',
              onClick: () => { setImportOpen(false); },
            }) : null,
            importOpen ? h('div', {
              className: 'dsh-plan-import-pop',
              role: 'dialog',
              'aria-label': t('import'),
              'data-testid': 'plan-import',
            },
              h(ImportForm, {
                t,
                plans,
                todayStart,
                onSubmit: runImport,
                onEscape: () => { setImportOpen(false); },
              }),
            ) : null,
          ),
        ),
        sorted.length === 0
          ? (mode === 'loading' || migrating
            ? h('p', { className: 'dsh-plan-note', role: 'status' }, t('loading'))
            : h('div', { className: 'dsh-plan-empty', role: 'status' },
              h('p', null, searchNeedle !== '' ? t('search.none', { query: search.trim() }) : t(emptyKey))))
          : h('ul', {
            className: 'dsh-plan-list',
            'aria-label': t('list.label'),
            'data-testid': 'plan-list',
          },
            allRows.length > 0 ? allRows : sorted.map((item) => renderTodoRow(item, true))),
        mode === 'api' && trash.length > 0 ? h('div', { className: 'dsh-plan-trash' },
          h('div', { className: 'dsh-plan-trash-head' },
            h('div', { className: 'dsh-plan-group' }, t('trash.label'), ' · ', String(trash.length)),
            h('button', {
              type: 'button',
              className: 'dsh-plan-clear',
              onClick: emptyTrashAction,
            }, t('trash.empty')),
          ),
          h('ul', { className: 'dsh-plan-list', 'aria-label': t('trash.label') },
            trash.slice(0, 10).map((entry) => h('li', {
              key: entry.record.id,
              className: 'dsh-plan-row dsh-plan-row-done',
            },
              h('span', { className: 'dsh-plan-trash-text' },
                (entry.kind === 'todo' && entry.record.repeat !== undefined ? '↻ ' : '')
                + (entry.kind === 'plan' ? t('trash.plan') + ' · ' + entry.record.title : entry.record.text)),
              h('button', {
                type: 'button',
                className: 'dsh-plan-due-btn',
                onClick: () => { restoreItem(entry.record.id); },
              }, t('trash.restore')),
            ))),
          trash.length > 10 ? h('p', { className: 'dsh-plan-note' },
            t('trash.more', { count: trash.length - 10 })) : null,
        ) : null,
      );

      return h('section', {
        className: 'dsh-plan-page',
        'aria-label': t('title'),
        'data-testid': 'plan-panel',
        tabIndex: -1,
        ref: rootRef,
        onKeyDown: onPanelKeyDown,
      },
        h('style', null, CSS),
        // The plan generator's wizard covers the panel while one record is open.
        wizardRecord !== undefined ? h(GeneratorWizard, {
          key: 'gen-wizard',
          t,
          record: wizardRecord,
          plans,
          onPatch: (patch, start) => patchGeneration(wizardRecord.id, patch, start),
          onAnswers: (answers) => answerGeneration(wizardRecord.id, answers),
          onSkip: () => skipGenerationResearch(wizardRecord.id),
          onConfirm: (edits) => confirmGeneration(wizardRecord.id, edits),
          onBack: () => { setTab('plans'); setWizardId(null); },
          onCancel: () => { void cancelGeneration(wizardRecord.id); },
          onClose: () => { setWizardId(null); },
          onMinimize: minimizeWizard,
          onRetry: () => { retryGeneration(wizardRecord); },
          onCopyPrompt: (stage) => { void copyGenerationPrompt(wizardRecord.id, stage); },
          onOpenPlan: (planId) => { setWizardId(null); setTab('plans'); setExpandedPlanId(planId); },
        }) : null,
        composerOpen ? h('div', {
          className: 'dsh-plan-popover-overlay',
          onClick: () => { setComposerOpen(false); },
        }) : null,
        // The new-todo / new-plan dialog: a centered card over a dimmed
        // backdrop. The segmented control names what is being created; the
        // todo form opens compact (line, title, parsed chips) with the rest
        // behind its details toggle, so the dialog never opens as a wall
        // of fields.
        composerOpen ? h('div', {
          className: 'dsh-plan-popover',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('add.open'),
          'data-testid': 'plan-composer',
        },
          h('div', { className: 'dsh-plan-dialog-head' },
            h('div', { className: 'dsh-plan-segmented', role: 'tablist', 'aria-label': t('add.open') },
              h('button', {
                type: 'button',
                role: 'tab',
                className: composerMode === 'todo' ? 'dsh-plan-segment dsh-plan-segment-on' : 'dsh-plan-segment',
                'aria-selected': composerMode === 'todo',
                onClick: () => { setComposerMode('todo'); },
              }, t('composer.todo')),
              h('button', {
                type: 'button',
                role: 'tab',
                className: composerMode === 'plan' ? 'dsh-plan-segment dsh-plan-segment-on' : 'dsh-plan-segment',
                'aria-selected': composerMode === 'plan',
                disabled: mode !== 'api',
                onClick: () => { setComposerMode('plan'); },
              }, t('composer.plan')),
            ),
            h('button', {
              type: 'button',
              className: 'dsh-plan-dialog-close',
              'aria-label': t('dialog.close'),
              title: t('dialog.close'),
              onClick: () => { setComposerOpen(false); },
            }, h(RemoveGlyph)),
          ),
          composerMode === 'plan'
            ? h(SmartPlanForm, {
              key: 'plan',
              t,
              todayStart,
              submitLabel: t('plan.new'),
              onEscape: () => { setComposerOpen(false); },
              onSubmit: composerSubmitPlan,
            })
            : h(SmartTodoForm, {
              key: 'todo',
              t,
              plans,
              todayStart,
              defaultDate: dateKeyOf(viewDayStart),
              advanced: mode === 'api',
              compact: true,
              submitLabel: t('add'),
              onEscape: () => { setComposerOpen(false); },
              onSubmit: composerSubmitTodo,
            }),
        ) : null,
        h('div', { className: 'dsh-plan-scroll' },
          h('div', { className: 'dsh-plan-content' },
            h('div', { className: 'dsh-plan-heading' },
              h('div', null,
                h('div', { className: 'dsh-plan-eyebrow' }, t('title')),
                h('h1', { className: 'dsh-plan-title' }, t('tab.' + tab)),
                stats.weekCount > 0 || stats.streak >= 2 ? h('button', {
                  type: 'button',
                  className: 'dsh-plan-stats',
                  title: t('stats.open'),
                  'aria-label': t('stats.open'),
                  'data-testid': 'plan-stats-link',
                  onClick: () => { setStatsPeriod('week'); setStatsAnchor(null); setTab('stats'); },
                },
                  h('span', null, t('stats.week', { count: stats.weekCount })),
                  stats.streak >= 2 ? h('span', { className: 'dsh-plan-stats-streak' }, t('stats.streak', { count: stats.streak })) : null,
                ) : null,
              ),
              h('div', { className: 'dsh-plan-heading-right' },
                tab === 'stats' ? h('div', { className: 'dsh-plan-st-seg', role: 'tablist', 'aria-label': t('tab.stats') },
                  ['week', 'month', 'year'].map((value) => h('button', {
                    key: value,
                    type: 'button',
                    role: 'tab',
                    'aria-selected': statsPeriod === value,
                    className: 'dsh-plan-st-seg-btn' + (statsPeriod === value ? ' dsh-plan-st-seg-on' : ''),
                    onClick: () => { setStatsPeriod(value); setStatsAnchor(null); },
                  }, t('stats.period.' + value))),
                ) : null,
                tab === 'stats' ? h('button', {
                  type: 'button',
                  className: 'dsh-plan-ghostbtn',
                  'data-testid': 'plan-review-open',
                  onClick: () => { void openReview(); },
                }, t('stats.review')) : null,
                h('span', { className: 'dsh-plan-count', 'aria-live': 'polite' },
                  t('count.remaining', { count: headingRemaining }),
                  headingOverdue > 0 ? h('span', { className: 'dsh-plan-count-overdue' }, t('count.overdue', { count: headingOverdue })) : null,
                ),
                h('button', {
                  type: 'button',
                  className: 'dsh-plan-ghostbtn dsh-plan-remind-btn' + (upcoming.length > 0 ? ' dsh-plan-remind-btn-active' : ''),
                  'aria-label': t('remind.upcoming'),
                  title: t('remind.upcoming'),
                  'aria-expanded': remindOpen,
                  'data-testid': 'plan-remind-button',
                  onClick: () => {
                    setRemindOpen(!remindOpen);
                    if (!remindOpen) void refreshCompanion();
                  },
                }, h(BellGlyph), upcoming.length > 0 ? h('span', { className: 'dsh-plan-remind-count' }, upcoming.length) : null),
                remindOpen ? h('div', {
                  className: 'dsh-plan-kbd-overlay',
                  onClick: () => { setRemindOpen(false); },
                }) : null,
                remindOpen ? h('div', { className: 'dsh-plan-remind-pop', role: 'dialog', 'aria-label': t('remind.upcoming') },
                  h('div', { className: 'dsh-plan-kbd-title' }, t('remind.upcoming')),
                  h('p', {
                    className: 'dsh-plan-remind-pop-status',
                    'data-testid': 'plan-remind-status',
                    title: companionRefused ? companion.notify.error : undefined,
                  },
                    companionToasts ? t('remind.companion.ready')
                      : companionRefused ? t('remind.companion.refused') : t('remind.companion.missing')),
                  upcoming.length === 0
                    ? h('p', { className: 'dsh-plan-remind-pop-status' }, t('remind.upcoming.none'))
                    : h('ul', { className: 'dsh-plan-remind-pop-list' },
                      upcoming.map(({ todo, at, kind }) => h('li', { key: todo.id + ':' + kind },
                        h('button', {
                          type: 'button',
                          className: 'dsh-plan-remind-pop-item',
                          title: todo.text,
                          onClick: () => { setRemindOpen(false); startDueEdit(todo); },
                        },
                          h('span', { className: 'dsh-plan-remind-pop-time' }, formatDue(at, now, t, true)),
                          h('span', { className: 'dsh-plan-remind-pop-kind', 'data-kind': kind }, t('remind.kind.' + kind)),
                          h('span', { className: 'dsh-plan-remind-pop-text' }, todo.text),
                        ),
                      )),
                    ),
                  // The fallback: ask the browser once when the companion
                  // cannot toast and the browser has not been asked yet.
                  !companionToasts && canNotify && !notifyAsked && Notification.permission === 'default'
                    ? h('button', {
                      type: 'button',
                      className: 'dsh-plan-notify-enable dsh-plan-remind-pop-ask',
                      onClick: () => {
                        setNotifyAsked(true);
                        void Notification.requestPermission();
                      },
                    }, t('remind.browser.enable'))
                    : null,
                  h('p', { className: 'dsh-plan-remind-pop-hint' }, t('remind.upcoming.hint')),
                ) : null,
                h('button', {
                  type: 'button',
                  className: 'dsh-plan-ghostbtn',
                  'aria-label': t('kbd.help'),
                  title: t('kbd.help'),
                  'aria-expanded': kbdHelpOpen,
                  onClick: () => { setKbdHelpOpen(!kbdHelpOpen); },
                }, h(KeyboardGlyph)),
                kbdHelpOpen ? h('div', {
                  className: 'dsh-plan-kbd-overlay',
                  onClick: () => { setKbdHelpOpen(false); },
                }) : null,
                kbdHelpOpen ? h('div', { className: 'dsh-plan-kbd-help', role: 'dialog', 'aria-label': t('kbd.help') },
                  h('div', { className: 'dsh-plan-kbd-title' }, t('kbd.help')),
                  KBD_HELP_GROUPS.map(([groupKey, rows]) => h('div', { key: groupKey, className: 'dsh-plan-kbd-group' },
                    h('div', { className: 'dsh-plan-kbd-group-title' }, t(groupKey)),
                    h('ul', { className: 'dsh-plan-kbd-list' },
                      rows.map(([combos, labelKey]) => h('li', { key: labelKey },
                        h('span', { className: 'dsh-plan-kbd-keys' },
                          combos.map((combo) => h('span', { key: combo, className: 'dsh-plan-kbd-combo' },
                            combo.split('+').map((cap) => h('kbd', { key: cap }, cap === 'Ctrl' && IS_MAC ? '⌘' : cap)),
                          )),
                        ),
                        h('span', { className: 'dsh-plan-kbd-label' }, t(labelKey)),
                      )),
                    ),
                  )),
                ) : null,
                h('button', {
                  type: 'button',
                  className: 'dsh-plan-fab',
                  'aria-label': t('add.open'),
                  title: t('add.open'),
                  'aria-expanded': composerOpen,
                  onClick: () => { setComposerOpen(true); },
                }, '+'),
              ),
            ),
            h('nav', { className: 'dsh-plan-tabs', 'aria-label': t('tab.label') },
              TABS.map((value) => h('button', {
                key: value,
                type: 'button',
                className: 'dsh-plan-tab',
                'aria-pressed': tab === value,
                onClick: () => { setTab(value); },
              }, t('tab.' + value))),
            ),
            // A running generation shows its progress under the tabs while the wizard is closed.
            activeGen !== undefined && wizardId === null
              ? h(GenBanner, {
                key: 'gen-banner',
                t,
                record: activeGen,
                onOpen: () => { minimizedGenRef.current = null; setWizardId(activeGen.id); },
                onCancel: () => { void cancelGeneration(activeGen.id); },
                onCopyPrompt: (stage) => { void copyGenerationPrompt(activeGen.id, stage); },
              })
              : null,
            tab === 'today' ? todayBlock : tab === 'calendar' ? calendarBlock : tab === 'plans' ? plansBlock : tab === 'all' ? allBlock : statsBlock,
            methodOpen ? h('div', { className: 'dsh-plan-st-method-overlay', role: 'presentation', onClick: () => { setMethodOpen(false); } },
              h('section', { className: 'dsh-plan-st-method-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'plan-stats-method-title', onClick: (event) => event.stopPropagation() },
                h('div', { className: 'dsh-plan-st-method-head' },
                  h('h2', { className: 'dsh-plan-st-method-title', id: 'plan-stats-method-title' }, t('stats.method.title')),
                  h('button', { type: 'button', className: 'dsh-plan-dialog-close', 'aria-label': t('review.close'), onClick: () => { setMethodOpen(false); } }, '×'),
                ),
                h('ul', { className: 'dsh-plan-st-method-list' },
                  ['completed', 'planned', 'rate', 'ontime', 'streak', 'scheduled', 'insights'].map((key) => h('li', { key },
                    h('b', null, t('stats.method.' + key + '.name')),
                    h('span', null, t('stats.method.' + key)),
                  )),
                ),
                h('div', { className: 'dsh-plan-st-method-foot' }, t('stats.method.foot')),
              ),
            ) : null,
            review !== null ? h(ReviewSheet, {
              key: 'review',
              t,
              stats: review.stats,
              onClose: closeReview,
              onAgent: () => { void agentReview(); },
              onCarry: carryToNextWeek,
              onViewCarry: () => { setFilter('overdue'); setSearch(''); closeReview(); setTab('all'); },
            }) : null,
            undoState !== null ? h('div', { className: 'dsh-plan-undo', role: 'status' },
              h('span', { className: 'dsh-plan-undo-text' },
                undoState.ids !== undefined
                  ? t('undo.deleted.many', { title: undoState.title, count: undoState.ids.length - 1 })
                  : t(undoState.skipped === true ? 'undo.skipped' : 'undo.deleted', { title: undoState.title })),
              h('button', {
                type: 'button',
                className: 'dsh-plan-undo-btn',
                onClick: undoRestore,
              }, t('undo.restore')),
            ) : null,
            notice !== null ? h('div', { className: 'dsh-plan-notice', role: 'status' },
              h('span', { className: 'dsh-plan-notice-text' }, notice.text),
              notice.todoIds !== undefined ? h('span', { className: 'dsh-plan-notice-actions', role: 'group', 'aria-label': t('remind.label') },
                h('button', {
                  type: 'button',
                  className: 'dsh-plan-notice-btn',
                  'data-testid': 'plan-notice-complete',
                  onClick: () => { completeIds(notice.todoIds); setNotice(null); },
                }, t('batch.complete')),
                h('button', {
                  type: 'button',
                  className: 'dsh-plan-notice-btn',
                  'data-testid': 'plan-notice-snooze',
                  onClick: () => { postponeMinutes(notice.todoIds, 10); setNotice(null); },
                }, t('remind.snooze', { minutes: 10 })),
                h('button', {
                  type: 'button',
                  className: 'dsh-plan-notice-btn',
                  'data-testid': 'plan-notice-postpone',
                  onClick: () => { postponeIds(notice.todoIds); setNotice(null); },
                }, t('postpone.short')),
              ) : null,
            ) : null,
            selection.size > 0 ? h('div', {
              className: 'dsh-plan-batch',
              role: 'toolbar',
              'aria-label': t('batch.selected', { count: selection.size }),
            },
              h('span', { className: 'dsh-plan-batch-count' }, t('batch.selected', { count: selection.size })),
              h('button', { type: 'button', className: 'dsh-plan-batch-btn', onClick: batchComplete }, t('batch.complete')),
              h('button', { type: 'button', className: 'dsh-plan-batch-btn', onClick: batchReopen }, t('batch.reopen')),
              h('button', { type: 'button', className: 'dsh-plan-batch-btn', onClick: batchPostpone }, t('batch.postpone')),
              h('button', { type: 'button', className: 'dsh-plan-batch-btn dsh-plan-batch-danger', onClick: batchRemove }, t('batch.remove')),
              h('button', { type: 'button', className: 'dsh-plan-batch-btn', onClick: selectAllVisible }, t('batch.select.all')),
              h('button', { type: 'button', className: 'dsh-plan-batch-btn', onClick: () => { setSelection(new Set()); } }, t('batch.clear')),
            ) : null,
            prioPick !== null ? h('div', {
              className: 'dsh-plan-prio-overlay',
              onClick: () => { setPrioPick(null); },
            }) : null,
            prioPick !== null ? (() => {
              const target = todos.find((todo) => todo.id === prioPick.id);
              const current = target !== undefined ? target.priority : undefined;
              const pick = (value) => {
                if (target !== undefined) setTodoPriority(target, value);
                setPrioPick(null);
              };
              const cell = (id) => h('button', {
                type: 'button',
                className: 'dsh-plan-prio-cell dsh-plan-prio-cell-' + id + (current === id ? ' on' : ''),
                onClick: () => { pick(id); },
              }, t('priority.' + id));
              // Flip the popover above the button when it would clip below.
              const flipUp = prioPick.top + 300 > window.innerHeight;
              return h('div', {
                className: 'dsh-plan-prio-pop',
                role: 'dialog',
                'aria-label': t('priority.label'),
                style: {
                  left: Math.min(prioPick.left, Math.max(8, window.innerWidth - 252)),
                  ...(flipUp ? { bottom: prioPick.bottom } : { top: prioPick.top }),
                },
              },
                h('div', { className: 'dsh-plan-prio-grid' },
                  h('span', { className: 'dsh-plan-prio-corner' }),
                  h('span', { className: 'dsh-plan-prio-axis' }, t('priority.urgent')),
                  h('span', { className: 'dsh-plan-prio-axis' }, t('priority.not.urgent')),
                  h('span', { className: 'dsh-plan-prio-axis' }, t('priority.important')),
                  cell('q1'),
                  cell('q2'),
                  h('span', { className: 'dsh-plan-prio-axis' }, t('priority.not.important')),
                  cell('q3'),
                  cell('q4'),
                ),
                h('button', {
                  type: 'button',
                  className: 'dsh-plan-prio-clear',
                  onClick: () => { pick(undefined); },
                }, t('priority.none')),
              );
            })() : null,
            planRemoveAsk !== null ? (() => {
              const plan = plans.find((item) => item.id === planRemoveAsk.id);
              if (plan === undefined) return null;
              const stepCount = todos.filter((todo) => todo.planId === plan.id).length;
              const shortTitle = plan.title.length > 40 ? plan.title.slice(0, 40) + '…' : plan.title;
              const close = () => { setPlanRemoveAsk(null); };
              return [
                h('div', { key: 'overlay', className: 'dsh-plan-confirm-overlay', onClick: close }),
                h('div', {
                  key: 'dialog',
                  className: 'dsh-plan-confirm',
                  role: 'alertdialog',
                  'aria-modal': 'true',
                  'aria-labelledby': 'dsh-plan-confirm-title',
                  'aria-describedby': 'dsh-plan-confirm-body',
                  'data-testid': 'plan-remove-confirm',
                },
                  h('div', { className: 'dsh-plan-confirm-title', id: 'dsh-plan-confirm-title' }, t('plan.remove.title')),
                  h('p', { className: 'dsh-plan-confirm-body', id: 'dsh-plan-confirm-body' },
                    stepCount > 0
                      ? t('plan.remove.body', { title: shortTitle, count: stepCount })
                      : t('plan.remove.body.empty', { title: shortTitle })),
                  h('div', { className: 'dsh-plan-confirm-actions' },
                    // Cancel takes focus: a stray Enter never deletes anything.
                    h('button', {
                      type: 'button',
                      className: 'dsh-plan-confirm-btn',
                      autoFocus: true,
                      'data-testid': 'plan-remove-cancel',
                      onClick: close,
                    }, t('plan.remove.cancel')),
                    h('button', {
                      type: 'button',
                      className: 'dsh-plan-confirm-btn',
                      'data-testid': 'plan-remove-keep',
                      onClick: () => { confirmPlanRemove(false); },
                    }, t('plan.remove.keep')),
                    stepCount > 0 ? h('button', {
                      type: 'button',
                      className: 'dsh-plan-confirm-btn dsh-plan-confirm-danger',
                      'data-testid': 'plan-remove-all',
                      onClick: () => { confirmPlanRemove(true); },
                    }, t('plan.remove.all', { count: stepCount })) : null,
                  ),
                  h('p', { className: 'dsh-plan-confirm-hint' }, t('plan.remove.trash.hint')),
                ),
              ];
            })() : null,
            hoverTip !== null ? h('div', {
              className: 'dsh-plan-tip',
              role: 'tooltip',
              style: { left: hoverTip.left, top: hoverTip.top, bottom: hoverTip.bottom },
            },
              h('div', { className: 'dsh-plan-tip-title' }, hoverTip.title),
              hoverTip.content !== null
                ? h('div', { className: 'dsh-plan-tip-content' }, hoverTip.content)
                : null,
            ) : null,
          ),
        ),
      );
    }

    return {
      inject: ['slots', 'locale'],
      // Pure helpers exposed for the bundled tests; the loader ignores them.
      __test: { parseSmartInput, parseSmartPlanInput, buildRepeatOf, resolveTimes, fieldChipsOf, parseImportText, weekStats, headingStats, ledgerOf, addDays, periodRangeOf, shiftAnchorOf, isoWeekKey, reviewPoints, kpiDetail, statsRangeLabel, heatLevelOf, StatsTab, YearHeatmap, MonthlyBars, ReviewSheet, groupSchedule, draftSummary, budgetHours, manualPromptStage, researchRoundOf, generationPicks, GEN_MAX_ROUNDS, QuickStepForm, SmartTodoForm, remindTriggerOf, nextReminderOf, remindOffsetLabel, remindAnchorsOf, anchorTimeOf, upcomingReminders, freshReminders, REMIND_OFFSETS },
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'plan-assistant: dictionaries');
        const t = ctx.locale.bind(NS);
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
        }, PlanPanel));
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 20,
          locale: NS,
          label: () => t('panel'),
        }, PlanPanelIcon));
      },
    };
  },
});
