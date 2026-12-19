# Changelog

All notable changes to this project are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project follows [Semantic Versioning](https://semver.org/).

## [1.5.0] - 2026-12-19

First public release as the npm package `dsh-plan-assistant`. Development versions before 1.5.0 were installed locally only and never published.

### Added

- Plan panel in the DeepSeek Harness left sidebar with five tabs: **Today** (timeline or Eisenhower quadrant layout, pinned group, overdue triage), **Calendar** (month view with drag rescheduling), **Plans** (progress cards, first-batch steps, cascaded delete), **All** (search, filters, markdown/JSON import, recoverable trash, ICS/JSON export), and **Stats** (week / month / year completion statistics over an append-only ledger, with a Monday weekly review).
- Smart input that parses the date, time range, repeat rule, `until` date, priority, `#tags`, owning plan, and content from one line.
- Recurring todos (daily, weekly on chosen weekdays, every N days, monthly) with fixed-schedule rolling and a per-round skip.
- Due-time reminders scheduled by the Host process, delivered as a panel banner and — through the optional Electron companion — as desktop notification cards with Done / Snooze / Postpone actions; quiet hours and snooze.
- Plan generator: a five-step wizard in which an agent researches and drafts a whole plan in a background conversation, asks only the questions that change it, and writes nothing until the draft is confirmed.
- The shared `plan` agent tool (30 actions), including the generator's `gen_*` protocol, with live push sync to every open panel.
- Quick-capture floating window on a global hotkey (`Alt+Space`) through the optional Electron companion.
- 188 automated checks under `npm test`.

### Fixed

- The `plan` tool's declared output schema omitted the schema v12 `firstDue` and `postponeCount` fields, so the DSH tool executor refused every result that carried items (`add`, `list`, `today`, …) as invalid output. Both fields are declared now, and a test validates every action's result against the declared schema.
- A batch `add` with `items[]` now joins the caller's top-level `planId` when an item names no plan of its own, so "add a plan, then add its steps" works in one write.

[1.5.0]: https://github.com/Teletes/dsh-plan-assistant/releases/tag/v1.5.0
