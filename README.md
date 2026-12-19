# dsh-plan-assistant

[![npm](https://img.shields.io/npm/v/dsh-plan-assistant)](https://www.npmjs.com/package/dsh-plan-assistant)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![DeepSeek Harness](https://img.shields.io/badge/DeepSeek%20Harness-%E2%89%A5%200.2.2--rc.5-4176e6)](https://github.com/deepseek-ai/deepseek-harness)

**A plan and to-do panel for the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) sidebar — plus an agent that plans with you.** Type one line to schedule a task, drag it to another day to move it, turn a goal into a step-by-step plan, and get reminded even while the window is closed.

[中文说明](README.zh.md) · [Full feature reference](docs/DETAIL.md) · [Changelog](CHANGELOG.md)

![The Plan entry in the left sidebar and the Plan panel](docs/screenshots/hero.png)

## What it looks like

| **Today · timeline**                                                                                                        | **Today · quadrants**                                                                                           |
| --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| [![Today tab in the timeline layout](docs/screenshots/today-timeline.png)](docs/screenshots/today-timeline.png)             | [![Today tab in the quadrant layout](docs/screenshots/today-quadrant.png)](docs/screenshots/today-quadrant.png) |
| The day's time blocks on a clock rail, a week strip, the overdue card with one-click "→ Tomorrow", and pinned items on top. | The same day as a 2×2 Eisenhower matrix — drag a row into a quadrant to set its priority.                       |

| **Calendar**                                                                       | **Plans**                                                                           |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| [![Calendar tab](docs/screenshots/calendar.png)](docs/screenshots/calendar.png)         | [![Plans tab](docs/screenshots/plans.png)](docs/screenshots/plans.png)              |
| A month view. Drag a todo onto another day to reschedule it; clock times are kept. | Multi-day goals with a deadline and timed steps. A plan is done when its steps are. |

| **Stats**                                                                               | **All**                                                                                             |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| [![Stats tab](docs/screenshots/stats.png)](docs/screenshots/stats.png)                  | [![All tab](docs/screenshots/all.png)](docs/screenshots/all.png)                                    |
| Completion statistics for the week, month or year: rates, streaks, trends and insights. | Every todo with search, filters, markdown / JSON import, ICS / JSON export and a recoverable trash. |

## What you can do with it

- **Plan the day in one line.** Press `N` and type `明天 15:00-16:00 整理 Redis 缓存穿透笔记 p1 #面试 备注：带上那篇文章`. The date, time block, priority, tag and note become chips you can correct before saving. Numeric dates and clocks work in any language: `12/26 15:00-16:00 Sort Redis notes p1 #interview note: bring the article`.
- **Move things by dragging.** Drop a todo on another day in the calendar to reschedule it, or on the undated tray to clear its time. One click pushes everything overdue to tomorrow.
- **Break a goal into steps.** Create a plan with a deadline and timed steps — or type the goal into the bar at the top of the **Plans** tab and let the plan generator research and draft it in a background conversation. It asks only the questions that change the plan, and nothing is written until you confirm the preview.
- **Let the agent manage the list.** In any conversation, ask: *"Add a plan to ship the plugin within a week, one step per day"* or *"What did I get done this week?"* The `plan` tool (30 actions) reads and writes the same list, and every change appears in the panel instantly.
- **Get reminded on time.** Reminders are scheduled by the DSH Host, so they fire while the window is closed: a banner in the panel and, with the optional companion, a desktop card with Done / Snooze / Postpone.
- **Repeat, review, capture anywhere.** Recurring todos (daily / weekly / every N days / monthly), a Monday weekly review with week / month / year statistics, and an optional `Alt+Space` quick-capture window.

## Quick start

1. **Install** it: `dsh plugin add dsh-plan-assistant`, or from the plugin market (see [Install](#install)).
2. **Open** it: click **Plan** in the left sidebar.
3. **Add** a task: press `N`, type a line, press Enter. Press `?` to see every shortcut. The keys work as soon as the panel is open or clicked — no need to click a button first.

## Install

```sh
dsh plugin add dsh-plan-assistant
```

Or search for "plan assistant" / "计划助手" on the dshmarket Discover page. More ways:

<details>
<summary><strong>Market, agent, tarball, local directory, optional companion</strong></summary>

**From a plugin market.** Search for "plan assistant" or "计划助手" on the dshmarket Discover page (the [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) catalogue), then install it from its card.

**Through the agent.** Ask the agent to install the bundle `dsh-plan-assistant`; it runs `plugin_manager` with `install_bundle`.

**From a tarball or a local directory.** Download the `.tgz` attached to a [GitHub Release](https://github.com/Teletes/dsh-plan-assistant/releases), or run `npm pack`, then install it through `plugin_manager` `install_bundle` with the tarball path as the target, or use **Plugins › Add plugin** for a local directory.

A release published less than 24 hours ago may not resolve yet; name the version explicitly, for example `dsh plugin add dsh-plan-assistant@1.5.0`.

**Optional: quick capture and desktop notification cards.** The floating window and the notification cards need the Electron companion. Run `npm install` once inside the installed package's `companion/` directory (downloads Electron, about 270 MB), then restart DSH. Without it everything else works, and reminders still show as panel banners.

</details>

## Configuration

Settings live in the plugin's row config (**Plugins › Plan assistant**). The defaults:

| Key                      | Default     | Meaning                                                                               |
| ------------------------ | ----------- | ------------------------------------------------------------------------------------- |
| `hotkey`                 | `Alt+Space` | Global hotkey of the quick-capture window.                                            |
| `companion`              | `true`      | Start the Electron companion (quick capture and notification cards).                  |
| `defaultRemindOffsetMin` | `0`         | Reminder offset for new timed todos; `0` = at the time, `null` = no default reminder. |
| `snoozeMinutes`          | `10`        | How long "Postpone 10 min" postpones.                                                 |
| `defaultBlockMinutes`    | `60`        | End-time length a start-only todo gets; `0` keeps it a bare point in time.            |

<details>
<summary><strong>All keys</strong></summary>

| Key                      | Default     | Meaning                                                                                                                                              |
| ------------------------ | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hotkey`                 | `Alt+Space` | Global hotkey of the quick-capture window.                                                                                                           |
| `companion`              | `true`      | Start the Electron companion (quick capture and notification cards).                                                                                 |
| `companionExecutable`    | —           | Path to a custom Electron binary.                                                                                                                    |
| `defaultRemindOffsetMin` | `0`         | Reminder offset for new timed todos; `0` = at the time, `null` = no default reminder.                                                                |
| `quietHours`             | —           | `{ "from": "22:00", "to": "08:00" }` — reminders inside the window wait for its end.                                                                 |
| `snoozeMinutes`          | `10`        | How long "Postpone 10 min" postpones.                                                                                                                |
| `reminderChannel`        | `auto`      | `window` forces the desktop card, `native` forces system notifications, `auto` uses the card on Windows and Linux and native notifications on macOS. |
| `language`               | `zh`        | Language of the notification text, `zh` or `en`.                                                                                                     |
| `defaultBlockMinutes`    | `60`        | End-time length a start-only todo gets; `0` keeps it a bare point in time.                                                                           |

</details>

<details>
<summary><strong>Keyboard shortcuts</strong></summary>

The shortcuts answer as soon as the panel has focus — it takes focus when opened or clicked anywhere, and a row you click becomes the keyboard cursor, so the row keys act on it right away. There is no key that moves the cursor from row to row: click the row you want.

| | |
|---|---|
| **Navigate** | `N` new · `/` search · `1`–`5` switch tabs · `V` timeline / quadrants · `?` this list |
| **Act on the clicked row** | `Space` complete / reopen · `Enter` expand / fold a plan · `E` edit inline · `P` cycle priority · `Shift+P` pin · `Del` or `Backspace` delete · `Ctrl/Cmd+Z` undo the last deletion |
| **Selection** | `X` toggle selection · `Esc` clear or close |

Letters follow the physical key, so Caps Lock never turns `j` into a different shortcut; text fields and open dialogs keep their keys.

</details>

## Data

Everything stays on this machine: one JSON file at `$DSH_HOME/storages/plan-assistant/plans.json`, written by the DSH Host and shared by every browser and the agent. Deletions go through a recoverable trash (7 days, up to 50 records), the completion ledger keeps three years, and older schema versions migrate automatically on first load. The plugin itself talks only to the local Host. The plan generator runs as an ordinary agent conversation, so the goal and whatever the agent reads while researching go to your configured model provider.

## Requirements

- DeepSeek Harness `>= 0.2.2-rc.5` (verified on `0.2.2-rc.5`).
- Optional, for the quick-capture window and the notification cards: the Electron 33 companion (see [Install](#install)).

## Development

The repository root is the package; `npm pack --dry-run` lists the published files.

```sh
npm test                            # node --test — 191 checks
node testkit/stats-render-smoke.mjs # renders the Stats tab's views
node testkit/quick-smoke.mjs        # quick-capture window with the real companion and a fake Host
node testkit/toast-smoke.mjs        # reminder notification cards
companion\node_modules\electron\dist\electron.exe testkit\kbd-focus-smoke.cjs   # the shortcuts' focus mechanics in a real browser
python testkit/readme-shots.py tour # refresh the README screenshots from the running app
```

The two companion smoke tests and the keyboard focus smoke need the Electron binary from `companion/` (the `npm install` above).

## License

[MIT](LICENSE)
