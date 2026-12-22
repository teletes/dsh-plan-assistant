//! Native shell for the plan-assistant DSH plugin (Tauri 2).
//!
//! The DSH Host cannot open windows or register OS-level hotkeys, so it spawns
//! this program and talks to it: commands arrive as one JSON object per line
//! on a named pipe (a Unix socket elsewhere) named by `PLAN_QUICK_CHANNEL`,
//! events go back as one JSON object per line on stdout. The shell owns the
//! `Alt+Space` hotkey (`PLAN_QUICK_HOTKEY`), the quick-capture window that
//! shows the Host-served page, and the reminder cards.
//!
//! Same wire protocol as the Electron companion it replaces (see
//! `../quick-host.js`); `docs/SHELL-DESIGN.zh.md` describes the design.

mod bridge;
mod channel;
mod platform;
mod quick;
mod toast;

use std::io::Write;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tauri::{Manager, RunEvent};
use tauri_plugin_global_shortcut::GlobalShortcutExt;

/// The quick-capture window's label.
pub const QUICK_LABEL: &str = "quick";
/// Fixed logical width of the quick window.
pub const WIDTH: f64 = 640.0;
pub const MIN_HEIGHT: f64 = 160.0;
pub const MAX_HEIGHT: f64 = 760.0;
pub const DEFAULT_HOTKEY: &str = "Alt+Space";
/// The protocol the DSH desktop shell registers; `dsh://open` focuses its main window.
pub const DSH_OPEN_URL: &str = "dsh://open";

/// The page bridge's URL base: Tauri maps a custom scheme to
/// `http://<scheme>.localhost` on Windows and `<scheme>://localhost` elsewhere.
pub fn bridge_base() -> &'static str {
    if cfg!(windows) {
        "http://plan-quick.localhost"
    } else {
        "plan-quick://localhost"
    }
}

/// Shared state, managed by Tauri.
pub struct Shell {
    /// The accelerator currently registered.
    pub hotkey: Mutex<String>,
    /// Whether the page pinned the window (keep it open on blur).
    pub pinned: AtomicBool,
    /// The only origin the quick window may navigate to (shared with its
    /// navigation handler).
    pub allowed_origin: Arc<Mutex<Option<String>>>,
    /// The quick page URL, once the Host sent `auth`.
    pub page_url: Mutex<Option<String>>,
    /// Set while the auth exchange / page load is running; `show` and `toggle`
    /// wait for its flag to turn true.
    pub loading: tokio::sync::Mutex<Option<tokio::sync::watch::Receiver<bool>>>,
    /// Counts finished page loads; the auth flow waits for the next one.
    pub page_loads: tokio::sync::watch::Sender<u64>,
    /// The reminder cards.
    pub toasts: Mutex<toast::ToastHost>,
}

/// Write one event line to the Host; a closed pipe is never fatal.
pub fn out(message: Value) {
    let mut stdout = std::io::stdout().lock();
    let _ = writeln!(stdout, "{message}");
    let _ = stdout.flush();
}

/// A diagnostic line for the Host's status route.
pub fn log(level: &str, message: impl AsRef<str>) {
    out(json!({ "type": "log", "level": level, "msg": message.as_ref() }));
}

/// Drop the query and fragment: the auth URL carries the launch token.
pub fn safe_url(url: &str) -> String {
    url.split('?').next().unwrap_or("").split('#').next().unwrap_or("").to_string()
}

/// The page bridge's initialization script: defines `window.planQuick` and
/// `window.planToast` on top of the custom protocol (see `bridge.rs`), and
/// turns a drag on the top bar into a `drag` command (Tauri's own drag region
/// needs IPC permissions the remote page does not have).
fn init_script() -> String {
    format!(
        r#"(function () {{
  var base = {base:?};
  function post(cmd, body) {{
    return fetch(base + '/' + cmd, {{ method: 'POST', body: JSON.stringify(body || {{}}) }})
      .then(function (r) {{ return r.json(); }}).catch(function () {{ return null; }});
  }}
  var listeners = {{ theme: [], show: [], hide: [] }};
  function on(name, listener) {{ listeners[name].push(listener); return function () {{ listeners[name] = listeners[name].filter(function (l) {{ return l !== listener; }}); }}; }}
  function emit(name, payload) {{ listeners[name].slice().forEach(function (l) {{ try {{ l(payload); }} catch (e) {{}} }}); }}
  window.planQuick = {{
    hide: function () {{ return post('hide'); }},
    setPinned: function (pinned) {{ return post('pinned', {{ pinned: pinned === true }}); }},
    openPanel: function () {{ return post('open-panel'); }},
    fitHeight: function (height) {{ return post('height', {{ height: Math.round(Number(height) || 0) }}); }},
    info: function () {{ return fetch(base + '/info').then(function (r) {{ return r.json(); }}); }},
    report: function (value) {{ return post('report', value || {{}}); }},
    onTheme: function (listener) {{ return on('theme', listener); }},
    _emit: function (name, payload) {{ emit(name, payload); }},
  }};
  window.planToast = {{
    onShow: function (listener) {{ return on('show', listener); }},
    onHide: function (listener) {{ return on('hide', listener); }},
    fitHeight: function (height) {{ return post('toast-height', {{ height: Math.round(Number(height) || 0) }}); }},
    act: function (index) {{ return post('toast-action', {{ index: Math.round(Number(index) || 0) }}); }},
    dismiss: function () {{ return post('toast-dismiss'); }},
    open: function () {{ return post('toast-open'); }},
    _emit: function (name, payload) {{ emit(name, payload); }},
  }};
  document.addEventListener('mousedown', function (event) {{
    if (event.button !== 0 || !event.target || !event.target.closest) return;
    var top = event.target.closest('.qc-top');
    if (!top) return;
    if (event.target !== top && event.target.closest('.qc-top > *')) return;
    post('drag');
  }}, true);
}})();"#,
        base = bridge_base()
    )
}

/// Build and run the app. Returns the process exit code.
pub fn run() {
    let app = match tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        quick::toggle_from_hotkey(app);
                    }
                })
                .build(),
        )
        .register_uri_scheme_protocol("plan-quick", bridge::handle)
        .setup(|app| {
            let (tx, _) = tokio::sync::watch::channel(0u64);
            app.manage(Shell {
                hotkey: Mutex::new(DEFAULT_HOTKEY.to_string()),
                pinned: AtomicBool::new(false),
                allowed_origin: Arc::new(Mutex::new(None)),
                page_url: Mutex::new(None),
                loading: tokio::sync::Mutex::new(None),
                page_loads: tx,
                toasts: Mutex::new(toast::ToastHost::new()),
            });
            // macOS: no Dock icon and no Cmd-Tab entry — a companion, not an app
            // the user switches to (the bundle's LSUIElement says the same for
            // a packaged copy; this also covers a bare binary).
            #[cfg(target_os = "macos")]
            platform::become_accessory(app.handle());
            quick::create_window(app)?;
            // The Host names the hotkey in the launch environment so the grab
            // is right from the first moment; a later `hotkey` command re-registers it.
            let configured = std::env::var("PLAN_QUICK_HOTKEY")
                .ok()
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| DEFAULT_HOTKEY.to_string());
            quick::set_hotkey(app.handle().clone(), &configured);
            toast::report_capability(app.handle().clone());
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move { channel::run(handle).await });
            Ok(())
        })
        .build(tauri::generate_context!())
    {
        Ok(app) => app,
        // A setup failure (most often WebView2 refusing the user-data folder
        // because another instance with different browser options holds it)
        // is reported on the protocol the Host reads, not as a panic on stderr.
        Err(error) => {
            log("error", format!("the shell could not start: {error}"));
            std::process::exit(1);
        }
    };
    app.run(|app, event| {
        if let RunEvent::Exit = event {
            let _ = app.global_shortcut().unregister_all();
            if let Some(shell) = app.try_state::<Shell>() {
                if let Ok(mut toasts) = shell.toasts.lock() {
                    toasts.dispose();
                }
            }
        }
    });
}

/// The user-data directory both windows share: cookies persist here and
/// nothing is written into the plugin's package directory. `PLAN_QUICK_DATA_DIR`
/// overrides it — the smoke tests use a private directory, because WebView2
/// refuses a second process on a user-data folder whose browser options
/// differ (`0x8007139F`), and a test instance asks for a DevTools port while
/// a live companion does not. WebView2 (Windows) is the only webview that
/// honours the setting; on macOS and Linux the system webview keeps its own
/// default store, which persists the same way.
pub fn data_directory() -> std::path::PathBuf {
    if let Some(dir) = std::env::var_os("PLAN_QUICK_DATA_DIR").filter(|value| !value.is_empty()) {
        return std::path::PathBuf::from(dir);
    }
    let base = dirs_data_base();
    base.join("dsh-plan-assistant").join("companion")
}

fn dirs_data_base() -> std::path::PathBuf {
    if cfg!(windows) {
        std::env::var_os("LOCALAPPDATA").map(std::path::PathBuf::from).unwrap_or_else(std::env::temp_dir)
    } else if cfg!(target_os = "macos") {
        std::env::var_os("HOME")
            .map(|home| std::path::PathBuf::from(home).join("Library").join("Application Support"))
            .unwrap_or_else(std::env::temp_dir)
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(std::path::PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|home| std::path::PathBuf::from(home).join(".local").join("share")))
            .unwrap_or_else(std::env::temp_dir)
    }
}

/// Whether `url` belongs to `allowed_origin` (or is the app's own placeholder page).
pub fn navigation_allowed(allowed: &Option<String>, url: &str) -> bool {
    match allowed {
        None => url.starts_with("tauri://") || url.starts_with("http://tauri.localhost") || url == "about:blank",
        Some(origin) => url == origin || url.starts_with(&format!("{origin}/")) || url.starts_with("tauri://") || url.starts_with("http://tauri.localhost"),
    }
}
