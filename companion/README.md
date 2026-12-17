# plan-assistant companion

The Electron half of the plan-assistant quick-capture window. The DSH Host
plugin cannot open windows or register OS-level hotkeys, so it spawns this
program and talks to it; the window shows the quick page the Host serves on
its loopback origin.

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

## Reminders (native notifications)

Due-time reminders are scheduled by the Host (`../reminders.js`) and offered
here as native toasts, so they show while the DSH window is closed. After
`ready` the companion reports `{"type":"notify-capability","supported":…,"actions":…}`;
every toast then reports `notify-shown`, `notify-click` (the companion
already focused the DSH window through `dsh://open`), `notify-action` with
the pressed `actionIndex` (0 = complete, 1 = snooze — the Host owns the
meaning) or `notify-failed` with the OS's reason, which the Host records on
its status route (`notify.error`) so the panel can explain and fall back to
its own banner. `notify-close` recalls a toast whose todos were finished
elsewhere; the id is the toast's Tag on Windows.

Two platform facts shape this:

- **Action buttons are macOS-only in Electron 33** (`Notification.actions`
  is `@platform darwin` in its typings). On Windows the toast is the
  attention-getter and the panel's banner carries the actions; the protocol
  already carries `actions`, so a newer Electron shows them without a change.
- **Windows must have notifications on** — globally (Settings → System →
  Notifications) and for this app. With them off, every toast fails with
  `WPN_E_NOTIFICATION_TYPE_DISABLED` (`0x803E0114`), which the Host treats
  as "companion not toasting" and shows the banner alone. Electron's
  documentation also notes that an unpackaged `electron.exe` may need a
  Start Menu shortcut registering its Application User Model ID before
  Windows shows its toasts; `testkit/toast-probe.cjs` tells which case
  applies on a machine:

  ```sh
  # from the package root, with ELECTRON_RUN_AS_NODE unset
  companion\node_modules\electron\dist\electron.exe testkit\toast-probe.cjs
  ```

## Install

```sh
npm install            # Electron 33.4.11; the binary download is cached by npm
```

If the postinstall download stalls behind a mirror, install with
`ELECTRON_SKIP_BINARY_DOWNLOAD=1` and unpack an `electron-v33.4.11-win32-x64.zip`
into `node_modules/electron/dist/`, then write `electron.exe` into
`node_modules/electron/path.txt`.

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
