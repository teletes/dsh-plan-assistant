# plan-assistant shell

The native companion of the quick-capture window: a Tauri 2 program of about
3 MB that owns the `Alt+Space` global hotkey, the frameless always-on-top
window showing the Host-served quick page, and the reminder cards. It
replaces the Electron companion in `../companion/` (kept for development
machines) and speaks the same wire protocol, so the Host side did not change.
The design is in [`../docs/SHELL-DESIGN.zh.md`](../docs/SHELL-DESIGN.zh.md).

```
shell/
  src-tauri/          the Rust program
    src/lib.rs        state, the Tauri builder, the page bridge's init script
    src/channel.rs    the control channel (named pipe / Unix socket) and commands
    src/quick.rs      the quick window: create, show, hide, fit, auth, hotkey
    src/toast.rs      the reminder cards
    src/bridge.rs     the `plan-quick://` page bridge (page → Rust)
    src/platform.rs   work area, show-without-activation, open URL
  ui/                 the pages the shell serves itself
    index.html        placeholder until the Host's `auth` command navigates
    toast.html        the reminder card (same as companion/toast.html)
```

## Build

Requirements: Rust ≥ 1.94 (stable), the Visual Studio 2022 Build Tools (MSVC)
on Windows, and WebView2 Runtime (preinstalled on Windows 11 and most Windows
10 machines).

```sh
cd shell/src-tauri
cargo build --release          # → target/release/dsh-plan-assistant-shell.exe
```

The release profile is tuned for size (`opt-level = "s"`, LTO, stripped): the
Windows binary is about 3.2 MB.

## Verify

The quick-capture smoke test drives the real page inside the real shell over
the Chromium DevTools Protocol (WebView2 takes the port from
`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`, which the harness sets):

```sh
PLAN_QUICK_TEST_SHELL=shell/src-tauri/target/release/dsh-plan-assistant-shell.exe \
  node testkit/quick-smoke.mjs
```

## Pack and publish

```sh
node scripts/pack-shell.mjs --platform win32-x64 --binary shell/src-tauri/target/release/dsh-plan-assistant-shell.exe
node scripts/pack-shell.mjs --platform win32-x64 --binary ... --publish
```

Each platform is a small npm package (`dsh-plan-assistant-shell-<os>-<arch>`)
with `os` / `cpu` fields, listed in the plugin's `optionalDependencies`, so
installing the plugin brings exactly one of them. macOS and Linux binaries
are built by `.github/workflows/shell.yml`; they cannot be cross-compiled
from Windows.

## Environment

| Variable | Meaning |
|---|---|
| `PLAN_QUICK_CHANNEL` | The control channel endpoint (named by the Host). Required. |
| `PLAN_QUICK_HOTKEY` | The accelerator to register at startup (`Alt+Space` by default). |
| `PLAN_QUICK_DATA_DIR` | Overrides the WebView profile directory (the smoke tests use a private one; a second instance on a live companion's folder is refused by WebView2). |

The WebView's profile (cookies) lives under `%LOCALAPPDATA%\dsh-plan-assistant\companion`
on Windows (`~/Library/Application Support/...` on macOS, `~/.local/share/...`
elsewhere), never inside the package directory.
