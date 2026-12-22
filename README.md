# dsh-plan-assistant

[![npm](https://img.shields.io/npm/v/dsh-plan-assistant)](https://www.npmjs.com/package/dsh-plan-assistant)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![DeepSeek Harness](https://img.shields.io/badge/DeepSeek%20Harness-%E2%89%A5%200.2.2--rc.5-4176e6)](https://github.com/deepseek-ai/deepseek-harness)

**A plan and to-do panel for the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) sidebar — plus an agent that plans with you.** Type one line to schedule a task, drag it to another day to move it, turn a goal into a step-by-step plan, and get reminded even while the window is closed. Press `Alt+Space` in any application to jot something down.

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

| **Capture anywhere · `Alt+Space`**                                                                                | **Capture anywhere · drafting a plan**                                                                                     |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| [![The quick-capture window opened from any application with Alt+Space](docs/screenshots/quick-capture.png)](docs/screenshots/quick-capture.png) | [![The quick-capture window in Plan mode, following the plan generator](docs/screenshots/quick-plan.png)](docs/screenshots/quick-plan.png) |
| A small window summoned from any application with `Alt+Space`: type a line, see it parsed into removable chips, press Enter to save — with a compact Today list below. | Switch to **Plan**, type a goal and press Enter: the window follows the generator's progress live; the draft is confirmed in the panel before anything is written. |

## What you can do with it

- **Plan the day in one line.** Press `N` and type `明天 15:00-16:00 整理 Redis 缓存穿透笔记 p1 #面试 备注：带上那篇文章`. The date, time block, priority, tag and note become chips you can correct before saving. Numeric dates and clocks work in any language: `12/26 15:00-16:00 Sort Redis notes p1 #interview note: bring the article`.
- **Capture from anywhere.** Press `Alt+Space` in any application, type a line, press Enter — no need to switch back to DSH. Switch the window to **Plan** and type a goal, and the plan generator starts drafting in the background with its progress shown right there.
- **Move things by dragging.** Drop a todo on another day in the calendar to reschedule it, or on the undated tray to clear its time. One click pushes everything overdue to tomorrow.
- **Break a goal into steps.** Create a plan with a deadline and timed steps — or type the goal into the bar at the top of the **Plans** tab and let the plan generator research and draft it in a background conversation. It asks only the questions that change the plan, and nothing is written until you confirm the preview.
- **Let the agent manage the list.** In any conversation, ask: *"Add a plan to ship the plugin within a week, one step per day"* or *"What did I get done this week?"* The `plan` tool (30 actions) reads and writes the same list, and every change appears in the panel instantly.
- **Get reminded on time.** Reminders are scheduled by the DSH Host, so they fire while the window is closed: a banner in the panel and, with the optional companion, a desktop card with Done / Snooze / Postpone.
- **Repeat and review.** Recurring todos (daily / weekly / every N days / monthly), a Monday weekly review with week / month / year statistics.

## Quick start

1. **Install** it: `dsh plugin add dsh-plan-assistant`, or from the plugin market (see [Install](#install)).
2. **Open** it: click **Plan** in the left sidebar.
3. **Add** a task: press `N`, type a line, press Enter. Press `?` to see every shortcut. The keys work as soon as the panel is open or clicked — no need to click a button first.
4. **Capture anywhere**: press `Alt+Space` in any application, type a line, press Enter. This needs the companion, a one-time install (see [Install](#install)).

## Capture from anywhere with `Alt+Space`

No need to switch back to DSH: in any application, press `Alt+Space` and a small always-on-top window opens at the centre of the screen your cursor is on, with the input already focused.

- **Add a todo.** Type a line such as `12/26 15:00-16:00 Sort Redis notes p1 #interview`. The date, time, priority and tag are parsed into chips you can remove one by one; press Enter to save.
- **Draft a plan.** Switch to **Plan**, type a goal such as `prepare the year-end review in two weeks`, press Enter. The plan generator starts working in a background conversation and the window shows live which stage it is on (Understand → Research → Decide → Draft → Preview → Write); when a question is waiting or the draft is ready, **Answer** or **Review draft** takes you to the panel. As in the panel, nothing is written before you confirm the preview.

Below the input is a compact **Today**: the overdue card, pinned items, the quadrant or timeline layout and the folded done line. The window, the panel and the agent share one list, so what you capture here shows up in the panel at once.

The window hides when it loses focus (the pin icon keeps it open), closes on `Esc`, moves by dragging its top bar, is exactly as tall as its content, and follows the system's light or dark mode. Set `hotkey` in the configuration to change the key; if another application owns it, the plugin never fights for it — pick another combination and restart DSH.

> `Alt+Space` quick capture and the reminder cards come from a native program of about 3 MB (`dsh-plan-assistant-shell-<platform>`, built on Tauri 2 and the system WebView) that is installed with the plugin as an optional dependency — nothing else to set up; see [Install](#install).

## Install

```sh
dsh plugin add dsh-plan-assistant
```

Or search for "plan assistant" / "计划助手" on the dshmarket Discover page.

**Turn on `Alt+Space` quick capture and the desktop notification cards.** Both come from a native program of about 3 MB (Tauri 2 plus the WebView the operating system ships: WebView2 on Windows, part of Windows 11 and preinstalled on most Windows 10 machines; WKWebView on macOS). It is published as five platform packages — `dsh-plan-assistant-shell-win32-x64`, `-darwin-arm64`, `-darwin-x64`, `-linux-x64` and `-linux-arm64` — listed in the plugin's `optionalDependencies`, so installing the plugin brings exactly the one matching your system: no Node, no `npm install`, no Electron download. Restart DSH after installing and `Alt+Space` works.

The plugin's status reports which backend is in use through its `backend` field: `shell` is the native program, `electron` the development fallback (see `companion/README.md`). While a platform package is not published yet, or on a platform without one, the `companionExecutable` config row can point at a binary you built yourself (`cd shell/src-tauri && cargo build --release`, the result is under `target/release/`); without either, everything else works as usual and reminders still show as panel banners.

**On macOS.** The native program supports macOS 10.15 and later too, with one package per architecture (`dsh-plan-assistant-shell-darwin-arm64` for Apple silicon, `-darwin-x64` for Intel), installed with the plugin like on Windows. The package holds a `dsh-plan-assistant-shell.app` that the Host starts in the background: no Dock icon, no Cmd+Tab entry, and no Accessibility or other permission to grant. The default `Alt+Space` hotkey is `⌥Space` (Option+Space) on a Mac; if it clashes with an input method or another app, set `hotkey` in the configuration to another combination (for example `CmdOrCtrl+Shift+Space`). Reminder cards are window cards on macOS exactly as on Windows, not system notifications. A package installed through npm or pnpm runs as is; a build you downloaded or copied elsewhere may be stopped by Gatekeeper on first launch ("cannot be opened because the developer cannot be verified") — run `xattr -dr com.apple.quarantine <path>/dsh-plan-assistant-shell.app` in Terminal. To build it on a Mac yourself: with the Xcode command line tools installed, run `cd shell/src-tauri && cargo build --release`, then `node scripts/pack-shell.mjs --platform darwin-arm64 --binary shell/src-tauri/target/release/dsh-plan-assistant-shell`, and put the resulting `dist/dsh-plan-assistant-shell-darwin-arm64/` into the plugin's `node_modules/`, or point `PLAN_QUICK_SHELL` at the executable inside it; `PLAN_QUICK_SMOKE_PROTOCOL_ONLY=1 node testkit/quick-smoke.mjs` verifies it. The webview's cookies are kept by the system WebKit store (under `~/Library/WebKit/`), the counterpart of `%LOCALAPPDATA%\dsh-plan-assistant\companion` on Windows.

More ways to install:

<details>
<summary><strong>Market, agent, tarball, local directory</strong></summary>

**From a plugin market.** Search for "plan assistant" or "计划助手" on the dshmarket Discover page (the [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) catalogue), then install it from its card.

**Through the agent.** Ask the agent to install the bundle `dsh-plan-assistant`; it runs `plugin_manager` with `install_bundle`.

**From a tarball or a local directory.** Download the `.tgz` attached to a [GitHub Release](https://github.com/Teletes/dsh-plan-assistant/releases), or run `npm pack`, then install it through `plugin_manager` `install_bundle` with the tarball path as the target, or use **Plugins › Add plugin** for a local directory.

A release published less than 24 hours ago may not resolve yet; name the version explicitly, for example `dsh plugin add dsh-plan-assistant@1.7.0`.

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
| `companionExecutable`    | —           | Path to a custom quick-capture program; takes precedence over the native shell installed with the plugin. The `PLAN_QUICK_SHELL` environment variable does the same. |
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
npm test                            # node --test — 194 checks
node testkit/stats-render-smoke.mjs # renders the Stats tab's views
node testkit/quick-smoke.mjs        # quick-capture window with the real companion and a fake Host
node testkit/toast-smoke.mjs        # reminder notification cards
python testkit/readme-shots.py tour # refresh the README screenshots from the running app
node testkit/quick-shot.mjs         # refresh the two quick-capture README screenshots
companion\node_modules\electron\dist\electron.exe testkit\kbd-focus-smoke.cjs   # the shortcuts' focus mechanics in a real browser
```

The two companion smoke tests use the Electron binary from `companion/` by default; set `PLAN_QUICK_TEST_SHELL=<executable>` to drive the native shell instead (for example `PLAN_QUICK_TEST_SHELL=shell/src-tauri/target/release/dsh-plan-assistant-shell.exe`) and check the same page through WebView2's DevTools protocol. The keyboard focus smoke and the quick-capture screenshot script still need Electron (the `npm install` above). Building, verifying and packing the native shell is described in [shell/README.md](shell/README.md).

## License

[MIT](LICENSE)
