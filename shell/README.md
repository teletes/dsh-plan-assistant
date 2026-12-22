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
    src/platform.rs   work area, show-without-activation, activation and focus hand-back (macOS), open URL
  ui/                 the pages the shell serves itself
    index.html        placeholder until the Host's `auth` command navigates
    toast.html        the reminder card (same as companion/toast.html)
```

## Build

Requirements: Rust ≥ 1.94 (stable); on Windows the Visual Studio 2022 Build
Tools (MSVC) and WebView2 Runtime (preinstalled on Windows 11 and most Windows
10 machines); on macOS the Xcode command line tools (`xcode-select --install`)
— the webview is the system WKWebView, nothing to install.

```sh
cd shell/src-tauri
cargo build --release          # → target/release/dsh-plan-assistant-shell[.exe]
```

The release profile is tuned for size (`opt-level = "s"`, LTO, stripped): the
Windows binary is about 3.3 MB.

The program is written against Tauri's cross-platform API; what differs per
platform lives in `src/platform.rs`: the work area comes from Tauri's monitor
query everywhere (`rcWork` on Windows, `visibleFrame` on macOS), a card is
shown without activation through `ShowWindow(SW_SHOWNOACTIVATE)` on Windows
and `NSWindow.orderFrontRegardless` on macOS, and on macOS the app takes the
*accessory* activation policy (no Dock icon, since tao ignores
`skip_taskbar` there), hands the keyboard back with `NSApplication.deactivate`
when the quick window hides, and builds its cards `focusable(false)` +
`accept_first_mouse(true)` so they never steal the key window and answer the
first click. On macOS the page bridge is reached at `plan-quick://localhost`
instead of `http://plan-quick.localhost`; both the Rust side and the pages'
CSP know both forms. A Windows machine can type-check the macOS build with
`rustup target add aarch64-apple-darwin && cargo check --target aarch64-apple-darwin`
(the `objc2-exception-helper` build script needs a C compiler for the Apple
target, so patch it with a stub whose `build.rs` is empty for that check only).

## Verify

The quick-capture smoke test drives the real page inside the real shell over
the Chromium DevTools Protocol (WebView2 takes the port from
`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`, which the harness sets):

```sh
PLAN_QUICK_TEST_SHELL=shell/src-tauri/target/release/dsh-plan-assistant-shell.exe \
  node testkit/quick-smoke.mjs
```

WKWebView has no DevTools port, so on macOS the same script runs in its
protocol-only mode: the page's own report through the bridge (the `page`
event) proves the custom-scheme fetch, the auth exchange and the store load,
and the window and card commands are checked through the protocol alone:

```sh
PLAN_QUICK_SMOKE_PROTOCOL_ONLY=1 node testkit/quick-smoke.mjs
```

## Pack and publish

```sh
node scripts/pack-shell.mjs --platform win32-x64 --binary shell/src-tauri/target/release/dsh-plan-assistant-shell.exe
node scripts/pack-shell.mjs --platform darwin-arm64 --binary shell/src-tauri/target/release/dsh-plan-assistant-shell
node scripts/pack-shell.mjs --platform <os>-<arch> --binary ... --publish
```

Each platform is a small npm package (`dsh-plan-assistant-shell-<os>-<arch>`)
with `os` / `cpu` fields, listed in the plugin's `optionalDependencies`, so
installing the plugin brings exactly one of them. On macOS the binary travels
inside a minimal `dsh-plan-assistant-shell.app` (`Contents/MacOS/`, an
`Info.plist` with `LSUIElement` and `NSHighResolutionCapable`, the icon): a
bare executable there gets no Retina scaling and shows a Dock icon. The Host's
resolver (`quick-host.js` `shellExecutable`) knows that layout. The wrapper is
plain file layout, so the script writes it on any host; the binary itself is
built by `.github/workflows/shell.yml` on each platform (the Intel build
cross-compiles on the ARM runner) and cannot be cross-compiled from Windows.
The workflow restores the executable bit before publishing, because GitHub
artifacts travel without file modes.

## Environment

| Variable | Meaning |
|---|---|
| `PLAN_QUICK_CHANNEL` | The control channel endpoint (named by the Host). Required. |
| `PLAN_QUICK_HOTKEY` | The accelerator to register at startup (`Alt+Space` by default). |
| `PLAN_QUICK_DATA_DIR` | Overrides the WebView profile directory. WebView2 (Windows) is the only webview that honours it: the smoke tests use a private one, because a second instance on a live companion's folder is refused (`0x8007139F`). On macOS and Linux the system webview keeps its default store. |

The WebView's profile (cookies) lives under `%LOCALAPPDATA%\dsh-plan-assistant\companion`
on Windows; on macOS the system WebKit store keeps it under `~/Library/WebKit/`
(keyed by the bundle identifier, `dev.teletes.dsh-plan-assistant.shell`), and
Linux's WebKitGTK under `~/.local/share/` — never inside the package directory.
