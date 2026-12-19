# dsh-plan-assistant

A plan assistant for the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) sidebar: today's agenda in a timeline or Eisenhower quadrant layout, a month calendar with drag rescheduling, multi-day plans with steps, recurring tasks, completion statistics, due-time reminders, and a shared `plan` agent tool — the panel and the agent read and write the same list.

[中文说明](README.zh.md) · [Full feature reference](docs/DETAIL.md)

![Left-sidebar entry and the Plan panel](docs/preview.svg)

## Features

- **Today** — a week strip, a timeline or 2×2 quadrant layout, a pinned group, an overdue triage card with one-click "tomorrow", and a fold for done items.
- **Calendar** — a month view; drag a todo onto another day to reschedule it (clock times are kept) or onto the undated tray to unschedule it.
- **Plans** — multi-day goals with a deadline and timed steps; a plan that owns steps derives its done state from them.
- **All** — every todo grouped by day, with search, filters, markdown/JSON import, a recoverable trash, and ICS/JSON export.
- **Stats** — week / month / year completion statistics over an append-only ledger: completed count, planned minutes, completion and on-time rates, streaks, trends, breakdowns, plan health, and up to three insights; a weekly review opens on Mondays.
- **Plan generator** — type a one-line goal; an agent researches and drafts a whole plan in a background conversation, asks only the questions that change it, and writes nothing until you confirm the preview.
- **Recurring todos** — daily / weekly / every N days / monthly rules with fixed-schedule rolling; skip one round without ending the series.
- **Due reminders** — scheduled by the Host process, so they fire while the window is closed; shown as a panel banner and, with the optional companion, as a desktop notification card with Done / Snooze / Postpone buttons.
- **Quick capture** — an optional always-on-top window on `Alt+Space` (Electron companion) with the same smart input and a live view of a running plan generation.
- **The `plan` agent tool** — 29 actions over the same data: add / edit / remove, batch steps, recurrence, reminders, statistics, trash, and the generator's `gen_*` protocol; every agent change reaches an open panel instantly over a push stream.
- **Smart input** — one line parses the date, time range, repeat rule, priority (`p1`–`p4`, or 重要 / 紧急 keywords), `#tags`, the owning plan, and the content.

## Requirements

- DeepSeek Harness `>= 0.2.2-rc.5` (verified on `0.2.2-rc.5`)
- Node.js `>= 22`
- Optional, for the quick-capture window and desktop notification cards: Electron — run `npm install` once inside the installed package's `companion/` directory (about 270 MB)

## Install

**From a plugin market.** Search for "plan assistant" or "计划助手" in the dshmarket Discover page or in a DSH Discover index that lists `dsh-plan-assistant`, then install it from its card.

**Through the agent.** Ask the agent to install the bundle `dsh-plan-assistant`; it runs `plugin_manager` with `install_bundle`.

**From a tarball or a local directory.** Download the `.tgz` attached to a [GitHub Release](https://github.com/Teletes/dsh-plan-assistant/releases), or run `npm pack dsh-plan-assistant`, then install it through `plugin_manager` `install_bundle` with the tarball path as the target, or use **Plugins › Add plugin** for a local directory.

After installation, open the **Plan** row in the left sidebar. The hotkey, reminder offsets, quiet hours, and notification channel are configured in the plugin's row config; see [docs/DETAIL.md](docs/DETAIL.md) for every key.

## Data

Everything stays on this machine: one JSON file at `$DSH_HOME/storages/plan-assistant/plans.json`, managed by the DSH Host and shared by every browser and the agent. Deletions go through a recoverable trash, and older schema versions migrate automatically on first load.

## Development

```sh
npm test        # node --test — 188 checks
```

The repository root is the package; `npm pack --dry-run` shows the published file list.

## License

[MIT](LICENSE)
