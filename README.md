# dsh-plan-assistant

[![npm](https://img.shields.io/npm/v/dsh-plan-assistant)](https://www.npmjs.com/package/dsh-plan-assistant)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![DeepSeek Harness](https://img.shields.io/badge/DeepSeek%20Harness-%E2%89%A5%200.2.2--rc.5-4176e6)](https://github.com/deepseek-ai/deepseek-harness)

A plan assistant for the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) sidebar: a **Plan** panel with today's agenda, a drag-to-reschedule calendar, multi-day plans, recurring tasks, statistics and reminders — plus a `plan` agent tool, so the agent reads and writes the same list you see. Type a one-line goal and an agent drafts a whole plan for you; nothing is written until you confirm the preview.

[中文说明](README.zh.md) · [Full feature reference](docs/DETAIL.md) · [Changelog](CHANGELOG.md)

![Left-sidebar entry and the Plan panel](docs/preview.svg)

## Highlights

The panel has five tabs — **Today**, **Calendar**, **Plans**, **All**, **Stats** — and the optional quick-capture window and the `plan` agent tool share the same data; a change made in one shows up in the others instantly.

- **Today** — a week strip and a timeline or 2×2 Eisenhower quadrant layout (switch with one click or `V`), a pinned group, an overdue triage card with one-click "→ Tomorrow", and a fold for done items.
- **Calendar** — a month view; drag a todo onto another day to reschedule it (clock times kept) or onto the undated tray to unschedule it.
- **Plans** — multi-day goals with a deadline and timed steps; a plan that owns steps derives its done state from them.
- **Plan generator** — type a one-line goal; an agent researches and drafts the plan in a background conversation, asks only the questions that change it, and the panel writes it — with timed steps — only after you confirm the preview.
- **Recurring todos** — daily / weekly on chosen weekdays / every N days / monthly, with fixed-schedule rolling; skip one round without ending the series.
- **Reminders** — scheduled by the DSH Host process, so they fire while the window is closed: a panel banner, and with the optional companion a desktop notification card with Done / Snooze / Postpone buttons.
- **Stats** — week / month / year completion statistics over an append-only ledger: completed count, planned minutes, completion and on-time rates, streaks, trends, breakdowns, plan health, up to three insights, and a Monday weekly review.
- **Smart input** — one line parses the date, time range, repeat rule, priority (`p1`–`p4`), `#tags`, the owning plan, and the content.
- **The `plan` agent tool** — 30 actions over the same data: add / edit / remove, batch steps, recurrence, reminders, statistics, trash, and the generator's `gen_*` protocol; every agent change reaches an open panel instantly over a push stream.
- **Quick capture** — an optional always-on-top window on `Alt+Space` with the same smart input and a live view of a running plan generation.
- **Import and export** — markdown / JSON import with a live preview, ICS / JSON export, and a recoverable trash.

## Quick start

1. [Install](#install) the plugin, then open **Plan** in the left sidebar.
2. Press `N`, type one line, press Enter:

   ```text
   明天 15:00-16:00 整理 Redis 缓存穿透笔记 p1 #面试 备注：带上网上的那篇文章
   12/26 15:00-16:00 Sort Redis cache notes p1 #interview note: bring the article
   ```

   Either line becomes a 15:00–16:00 time block on that day, in quadrant q1, tagged, with the text after `备注：` / `note:` as its content. Date and repeat words are Chinese (`明天`, `每周三`, `重要且紧急`); numeric dates, clocks, `p1`–`p4`, `#tags`, and `note:` work in any language. Every parsed field shows as a chip you can correct before saving.

3. Ask the agent in any conversation — it uses the same list through the `plan` tool:

   > Add a plan "Ship the plugin to the market" with a deadline in a week and one step per day.
   > What did I get done this week, and is my planning on track?

   Or type the goal into the bar at the top of the **Plans** tab and let the plan generator research and draft it with you.

The [full feature reference](docs/DETAIL.md) describes every tab, the 30 tool actions, and the edge cases.

## Install

**From a plugin market.** Search for "plan assistant" or "计划助手" on the dshmarket Discover page (the [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) catalogue), then install it from its card.

**From the command line.**

```sh
dsh plugin add dsh-plan-assistant
```

**Through the agent.** Ask the agent to install the bundle `dsh-plan-assistant`; it runs `plugin_manager` with `install_bundle`.

**From a tarball or a local directory.** Download the `.tgz` attached to a [GitHub Release](https://github.com/Teletes/dsh-plan-assistant/releases), or run `npm pack`, then install it through `plugin_manager` `install_bundle` with the tarball path as the target, or use **Plugins › Add plugin** for a local directory.

A release published less than 24 hours ago may not resolve yet; name the version explicitly, for example `dsh plugin add dsh-plan-assistant@1.5.0`.

After installation, open the **Plan** row in the left sidebar.

### Optional: quick capture and desktop notification cards

The floating window and the notification cards need the Electron companion. Run this once inside the installed package's `companion/` directory (downloads Electron, about 270 MB), then restart DSH:

```sh
npm install
```

Without the companion everything else works, and reminders still show as panel banners.

## Configuration

Settings live in the plugin's row config (**Plugins › Plan assistant**).

| Key | Default | Meaning |
|---|---|---|
| `hotkey` | `Alt+Space` | Global hotkey of the quick-capture window. |
| `companion` | `true` | Start the Electron companion (quick capture and notification cards). |
| `companionExecutable` | — | Path to a custom Electron binary. |
| `defaultRemindOffsetMin` | `0` | Reminder offset for new timed todos; `0` = at the time, `null` = no default reminder. |
| `quietHours` | — | `{ "from": "22:00", "to": "08:00" }` — reminders inside the window wait for its end. |
| `snoozeMinutes` | `10` | How long "Postpone 10 min" postpones. |
| `reminderChannel` | `auto` | `window` forces the desktop card, `native` forces system notifications, `auto` uses the card on Windows and Linux and native notifications on macOS. |
| `language` | `zh` | Language of the notification text, `zh` or `en`. |
| `defaultBlockMinutes` | `60` | End-time length a start-only todo gets; `0` keeps it a bare point in time. |

## Keyboard shortcuts

`N` new · `/` search · `1`–`5` switch tabs · `V` timeline / quadrants · `↑` `↓` (or `j` `k`) move focus · `Space` complete / reopen · `E` edit inline · `P` cycle priority · `Shift+P` pin · `X` toggle selection · `A` select all visible · `Del` delete (undoable) · `Esc` clear or close · `?` the full list

## Data

Everything stays on this machine: one JSON file at `$DSH_HOME/storages/plan-assistant/plans.json`, written by the DSH Host and shared by every browser and the agent. Deletions go through a recoverable trash (7 days, up to 50 records), the completion ledger keeps three years, and older schema versions migrate automatically on first load. The plugin itself talks only to the local Host. The plan generator runs as an ordinary agent conversation, so the goal and whatever the agent reads while researching go to your configured model provider.

## Requirements

- DeepSeek Harness `>= 0.2.2-rc.5` (verified on `0.2.2-rc.5`).
- Optional, for the quick-capture window and the notification cards: the Electron 33 companion (see [Install](#install)).

## Development

The repository root is the package; `npm pack --dry-run` lists the published files.

```sh
npm test                            # node --test — 188 checks
node testkit/stats-render-smoke.mjs # renders the Stats tab's views
node testkit/quick-smoke.mjs        # quick-capture window with the real companion and a fake Host
node testkit/toast-smoke.mjs        # reminder notification cards
```

The two companion smoke tests need the Electron binary from `companion/` (the `npm install` above).

## License

[MIT](LICENSE)
