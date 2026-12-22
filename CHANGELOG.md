# Changelog

All notable changes to this project are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project follows [Semantic Versioning](https://semver.org/).

## [1.6.2] - 2026-12-22

### Added

- The README now presents the `Alt+Space` quick-capture window as a feature of its own — two screenshots (`docs/screenshots/quick-capture.png`, `quick-plan.png`, captured by `testkit/quick-shot.mjs`), a dedicated section, a quick-start step, and the companion's one-time `npm install` moved out of the folded install notes. `screenshots.json` declares both for plugin storefronts (eight images, the list's maximum, so the composite hero image is no longer declared) and is part of the npm tarball now.

### Fixed

- The quick-capture window's "elapsed" clock stayed at `0:00` for the first sixteen minutes of a plan generation: it was given seconds where milliseconds were expected. `testkit/quick-smoke.mjs` checks the clock against a generation that started two minutes earlier.
- A statistics test fixed its trash entries to calendar dates, so the store's seven-day trash retention dropped them on load once that date had passed; the entries are deleted "an hour ago" now.

## [1.6.1] - 2026-12-20

### Fixed

- The README's screenshots are part of the npm tarball now (`docs/screenshots/*.png` were referenced but not shipped, so the package page and every storefront that reads the README showed broken images).

### Added

- A `screenshots.json` beside `package.json` that declares the seven tab screenshots for plugin storefronts.

## [1.6.0] - 2026-12-20

### Added

- README screenshots of every tab (captured from the running panel by `testkit/readme-shots.py`) and a raster storefront icon (`assets/icon-256.png`, rendered from `icon.svg` by `testkit/icon-raster.cjs`).

### Removed

- The `↑`/`↓`/`j`/`k` "move focus" shortcut and the `A` "select all visible" shortcut. The keyboard cursor is the row you click (the batch bar keeps its own select-all button), the arrow keys are left to the browser, and the quick-capture window's list cursor is gone the same way.

### Fixed

- Pressing `N` and then `Esc` left every shortcut dead until the panel was clicked again: the composer's autofocused input took the focus with it when the dialog unmounted, the browser then focused nothing, and no key reached the panel. The same happened after any click on a button whose row then left the list (complete, postpone). The panel now tracks whether focus lives inside it and, after every commit, brings the focus back when a removal dropped it — a deliberate move away (Tab into the chat, a click outside) still leaves it gone.
- Keyboard shortcuts only answered while a button inside the panel happened to hold focus: the panel root is focusable by click and by code now (`tabindex=-1`, never in the Tab order), opening the panel brings focus to it unless a text field holds it, and clicking a row makes that row the keyboard cursor *and* moves DOM focus onto it — so `N`, `/`, `Space`, `E`, `P`, `X` and `Del` work right after a click, and `Space`/`Enter` act on the clicked row instead of re-clicking the last-clicked button.
- `p` was case-sensitive, so Caps Lock turned it into the pin key; letters now follow the physical key and only Shift picks the uppercase variant. An IME composition no longer fires shortcuts, and switching tabs clears the cursor so a key never acts on a row that is not visible.

### Changed

- The shortcuts help (`?`) is grouped into Navigate / Act on the clicked row / Selection with every chord drawn as separate keycaps (⌘ on macOS).
- `Ctrl/Cmd+Z` restores the deletion the undo bar offers, through the same restore path as its button.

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

[1.6.2]: https://github.com/Teletes/dsh-plan-assistant/releases/tag/v1.6.2
[1.6.1]: https://github.com/Teletes/dsh-plan-assistant/releases/tag/v1.6.1
[1.6.0]: https://github.com/Teletes/dsh-plan-assistant/releases/tag/v1.6.0
[1.5.0]: https://github.com/Teletes/dsh-plan-assistant/releases/tag/v1.5.0
