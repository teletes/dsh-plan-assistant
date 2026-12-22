# plan-assistant companion

The Electron companion — the **development fallback** for the quick-capture
window. Since 1.7.0 the window is owned by the native shell in `../shell/`
(Tauri 2, about 3 MB, installed with the plugin); this Electron program is
what runs on a development machine that has `npm install`ed here and no shell
package. Both speak the same wire protocol, and the Host side
(`../quick-host.js`) launches whichever it finds first. The design is in
`../docs/SHELL-DESIGN.zh.md`.

The DSH Host plugin cannot open windows or register OS-level hotkeys, so it
spawns this program and talks to it; the window shows the quick page the Host
serves on its loopback origin.

## How it is launched

The Host (`../quick-host.js`) resolves `node_modules/electron/dist/electron.exe`
inside this directory and runs it with this directory as the app, through
`node:child_process` (the way the official open-in-app plugin launches
desktop applications). It deliberately does not use the Harness `subprocess`
service: on Windows Desktop that service starts targets through its
restricted-token Job runner, which an Electron process cannot come up under.
Before launching, the Host starts a named-pipe server (a Unix socket
elsewhere) and hands the companion two environment entries:

| Variable | Meaning |
|---|---|
| `PLAN_QUICK_CHANNEL` | The control channel endpoint; the companion connects back and reads one JSON command per line. |
| `PLAN_QUICK_HOTKEY` | The accelerator to register at startup (`Alt+Space` by default). |

The Host also removes `ELECTRON_RUN_AS_NODE` from the child's environment —
the DSH Host itself runs with that flag, and the companion must be a real
Electron app. Control messages the other way travel as one JSON object per
line on the companion's stdout (`ready`, `hotkey-taken`, `shown`, `hidden`,
`log`). An Electron main process cannot read a piped stdin on Windows, which
is why the channel is a socket and not stdin.

Commands the Host may send: `auth { url, page }`, `hotkey { accelerator }`,
`show`, `hide`, `toggle`, `open-panel`, `quit`, and the two reminder
commands `notify { id, title, body, actions[] }` / `notify-close { id }`.
The `auth` URL is the Host origin's root carrying the process launch token;
the window navigates to it once to obtain the signed cookie, then loads the
quick page.

## Reminders (desktop notification cards)

Due-time reminders are scheduled by the Host (`../reminders.js`) and shown
here, so they appear while the DSH window is closed. After `ready` the
companion reports `{"type":"notify-capability","supported":true,"actions":true,"native":…,"channel":"window"|"native"}`;
every reminder then reports `notify-shown`, `notify-click` (the companion
already focused the DSH window through `dsh://open`), `notify-action` with
the pressed `actionIndex` (0 = complete, 1 = snooze, 2 = postpone — the Host
owns the meaning), `notify-closed` when its card left, or `notify-failed`
with a reason. `notify-close` recalls a reminder whose todos were finished
elsewhere.

**The default channel on Windows and Linux is the companion's own card**
(`toast.js` + `toast.html` + `toast-preload.js`): a frameless, transparent,
always-on-top window at the bottom-right of the display the cursor is on,
shown with `showInactive()` so nothing the user is typing is interrupted.
It carries the action buttons, closes on an action, the ×, a click (which
also opens DSH), or after 45 seconds, and at most three stack at once. It
does not depend on the OS notification toggle — which matters because
Windows refuses toasts from an unpackaged `electron.exe` whenever
notifications are off (`WPN_E_NOTIFICATION_TYPE_DISABLED`, `0x803E0114`),
and because Electron 33 gives native toasts no buttons on Windows
(`Notification.actions` is darwin-only there).

Native OS notifications are used when the Host sends `channel: "native"`
(the plugin config `reminderChannel: "native"`), or on macOS with the
default `auto`, where their buttons work. `channel: "window"` forces the
card. `testkit/toast-probe.cjs` (run with the companion's electron.exe)
diagnoses whether a machine shows native toasts at all — Electron's
documentation notes that an unpackaged `electron.exe` may need a Start Menu
shortcut registering its Application User Model ID before Windows shows
them; `testkit/toast-smoke.mjs` runs the card channel end to end:

```sh
node testkit/toast-smoke.mjs       # from the package root
```

## Install

```sh
npm install            # Electron 33.4.11; the binary download is cached by npm
```

If the postinstall download stalls behind a mirror, install with
`ELECTRON_SKIP_BINARY_DOWNLOAD=1` and unpack an `electron-v33.4.11-win32-x64.zip`
into `node_modules/electron/dist/`, then write `electron.exe` into
`node_modules/electron/path.txt`.

## "Not connected to the DSH host"

The window shows that strip whenever its `/api` call is refused, and the
status route (`/plan-assistant/quick/status`) names the reason in `pageState`
(`http-401` = no session cookie) with the navigation trail in `events`
(`nav start/redirect`, `http <status> … (set-cookie)`; query strings never
appear there, the auth URL carries the launch token). The cookie is minted
by navigating the hidden window to the Host's root with the launch token
(`auth { url, page }`), which answers `303` with the signed cookie. One
race is guarded against explicitly (`loadPage`): the window's initial
`about:blank` load must finish before the auth navigation starts — a late
`finish` from it otherwise resolves the auth navigation's promise early and
the quick page's load cuts the token exchange short, leaving no cookie —
and the exchange is verified by the cookie it leaves, retried twice when it
did not.

## Manual check

```sh
node ../testkit/quick-smoke.mjs
```

spins up a fake Host (same routes, a fake token, an in-memory store), spawns
this companion the way the Host does, and drives the page over the Chromium
DevTools Protocol: hotkey registration, auth navigation, rendering, adding a
todo, pin/hide, content-fit resizing.

## Page bridge

`preload.js` exposes `window.planQuick` to the page: `hide()`,
`setPinned(boolean)`, `openPanel()`, `fitHeight(px)`, `info()` and
`onTheme(listener)`. Nothing about the plan data goes through it — the page
talks to the Host's `/api/plan-assistant/*` routes with its cookie.
