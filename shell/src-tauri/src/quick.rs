//! The quick-capture window: frameless, always on top, off the taskbar,
//! hidden the moment it loses focus unless the page pinned it, sized to its
//! content, centred on the display the cursor is on. It shows the quick page
//! the Host serves on its own origin after the token exchange (`load_page`).

use std::sync::atomic::Ordering;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::webview::PageLoadEvent;
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, Position, Size, Theme, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

use crate::{navigation_allowed, out, platform, safe_url, Shell, DSH_OPEN_URL, DEFAULT_HOTKEY, MAX_HEIGHT, MIN_HEIGHT, QUICK_LABEL, WIDTH};

/// The quick window's label, for the bridge's routing.
pub const LABEL: &str = QUICK_LABEL;

/// Create the hidden quick window.
pub fn create_window(app: &tauri::App) -> tauri::Result<WebviewWindow> {
    let allowed = app.state::<Shell>().allowed_origin.clone();
    let loads = app.state::<Shell>().page_loads.clone();
    let window = WebviewWindowBuilder::new(app, QUICK_LABEL, WebviewUrl::App("index.html".into()))
        .title("计划助手 · 快速记录")
        .inner_size(WIDTH, MIN_HEIGHT)
        .decorations(false)
        // The height follows the content and the width is fixed, so there is
        // nothing for the user to resize; the page re-fits on every resize.
        .resizable(true)
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .visible(false)
        .focused(false)
        .data_directory(crate::data_directory())
        .initialization_script(crate::init_script())
        // The window is a view onto one loopback origin: nothing else may navigate it.
        .on_navigation(move |url| navigation_allowed(&allowed.lock().unwrap_or_else(|poisoned| poisoned.into_inner()), url.as_str()))
        .on_page_load(move |_, payload| {
            if payload.event() == PageLoadEvent::Finished {
                loads.send_modify(|count| *count += 1);
            }
        })
        .build()?;
    if let (Ok(size), Ok(scale)) = (window.inner_size(), window.scale_factor()) {
        crate::log("info", format!("quick window created: {}x{} physical, scale {scale}", size.width, size.height));
    }
    let handle = app.handle().clone();
    window.on_window_event(move |event| match event {
        // Clicking anywhere else dismisses the panel — the Spotlight/Raycast
        // behaviour — unless the page pinned it.
        WindowEvent::Focused(false) => {
            let shell = handle.state::<Shell>();
            if !shell.pinned.load(Ordering::SeqCst) {
                hide(&handle);
            }
        }
        WindowEvent::ThemeChanged(theme) => emit_theme(&handle, matches!(theme, Theme::Dark)),
        _ => {}
    });
    Ok(window)
}

fn emit_theme(app: &AppHandle, dark: bool) {
    if let Some(window) = app.get_webview_window(QUICK_LABEL) {
        let _ = window.eval(&format!("window.planQuick && window.planQuick._emit && window.planQuick._emit('theme', {dark})"));
    }
}

/// Centre the window on the display the cursor is on and show it.
pub fn show(app: &AppHandle) {
    let Some(window) = app.get_webview_window(QUICK_LABEL) else { return };
    let area = platform::work_area_under_cursor(app, &window);
    let size = window.outer_size().unwrap_or_default();
    let x = area.x + (area.w - size.width as i32).max(0) / 2;
    let y = area.y + (area.h - size.height as i32).max(0) / 2;
    let _ = window.set_position(Position::Physical(PhysicalPosition::new(x, y)));
    let _ = window.show();
    // The input should be ready to type into: focus is the point of the hotkey.
    let _ = window.set_focus();
    out(json!({ "type": "shown" }));
}

/// Hide the window; a hidden window keeps its page, so the next show is instant.
/// On macOS the app was activated to give the input the keyboard, so the
/// keyboard is handed back here (a blur already did that through the other app).
pub fn hide(app: &AppHandle) {
    let Some(window) = app.get_webview_window(QUICK_LABEL) else { return };
    if !window.is_visible().unwrap_or(false) {
        return;
    }
    let _ = window.hide();
    platform::release_focus(app);
    out(json!({ "type": "hidden" }));
}

pub fn toggle(app: &AppHandle) {
    let Some(window) = app.get_webview_window(QUICK_LABEL) else { return };
    if window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false) {
        hide(app);
    } else {
        show(app);
    }
}

/// The hotkey callback (main thread, synchronous).
pub fn toggle_from_hotkey(app: &AppHandle) {
    toggle(app);
}

/// Focus the main DSH window and hide this one.
pub fn open_panel(app: &AppHandle) {
    hide(app);
    platform::open_url(DSH_OPEN_URL);
}

/// Make the window exactly as tall as the page's content (CSS px), keeping
/// the top edge still; taller content grows the window up to the display's limit.
pub fn fit_height(app: &AppHandle, height_css: f64) {
    let Some(window) = app.get_webview_window(QUICK_LABEL) else { return };
    if !height_css.is_finite() {
        return;
    }
    let scale = window.scale_factor().unwrap_or(1.0);
    let area = platform::work_area_under_cursor(app, &window);
    let ceiling_css = (area.h as f64 / scale - 40.0).max(MIN_HEIGHT).min(MAX_HEIGHT);
    let next = (height_css.max(MIN_HEIGHT).min(ceiling_css) * scale).round() as u32;
    let Ok(position) = window.outer_position() else { return };
    // set_size takes the client size; a frameless resizable window on Windows
    // still carries invisible resize/shadow borders, so measuring the outer
    // width and feeding it back as the inner width would grow the window by
    // that border on every fit.
    let Ok(size) = window.inner_size() else { return };
    let _ = window.set_size(Size::Physical(PhysicalSize::new(size.width, next)));
    // set_size keeps the top-left corner on most platforms; pin it explicitly.
    let _ = window.set_position(Position::Physical(PhysicalPosition::new(position.x, position.y)));
}

/// Whether the window's cookie jar holds anything for `url` — the token
/// exchange's result.
fn has_session_cookie(window: &WebviewWindow, url: &str) -> bool {
    match url.parse::<tauri::Url>() {
        Ok(parsed) => match window.cookies_for_url(parsed) {
            Ok(cookies) => !cookies.is_empty(),
            Err(error) => {
                crate::log("warn", format!("cookie lookup failed: {error}"));
                // Unknown is treated as minted: the page load that follows
                // reports the truth through the status route.
                true
            }
        },
        Err(_) => false,
    }
}

/// Authenticate the window's cookie jar, then load the quick page: navigate
/// to the Host's auth URL (its root carrying the process launch token; it
/// answers with the signed cookie and a redirect), verify the cookie, retry
/// twice when it did not land, then load the page. The full GUI briefly loads
/// in the hidden window — harmless, and the only supported way to mint the cookie.
pub async fn load_page(app: &AppHandle, auth_url: &str, page_url: &str) -> Result<(), String> {
    let origin = auth_url
        .parse::<tauri::Url>()
        .ok()
        .map(|url| url.origin().ascii_serialization())
        .unwrap_or_default();
    {
        let shell = app.state::<Shell>();
        *shell.allowed_origin.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = if origin.is_empty() { None } else { Some(origin) };
        *shell.page_url.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(page_url.to_string());
    }
    let (done, receiver) = tokio::sync::watch::channel(false);
    {
        let shell = app.state::<Shell>();
        *shell.loading.lock().await = Some(receiver);
    }
    let result = run_load(app, auth_url, page_url).await;
    let _ = done.send(true);
    let shell = app.state::<Shell>();
    *shell.loading.lock().await = None;
    result
}

async fn run_load(app: &AppHandle, auth_url: &str, page_url: &str) -> Result<(), String> {
    let window = app.get_webview_window(QUICK_LABEL).ok_or_else(|| "the quick window is gone".to_string())?;
    let loads = app.state::<Shell>().page_loads.clone();
    let mut minted = false;
    for _attempt in 0..3 {
        if minted {
            break;
        }
        let mut receiver = loads.subscribe();
        let before = *receiver.borrow_and_update();
        navigate(&window, auth_url)?;
        wait_for_load(&mut receiver, before).await;
        minted = has_session_cookie(&window, page_url);
        if !minted {
            tokio::time::sleep(Duration::from_millis(400)).await;
        }
    }
    if !minted {
        crate::log("error", format!("auth exchange left no session cookie for {}", safe_url(page_url)));
    }
    let mut receiver = loads.subscribe();
    let before = *receiver.borrow_and_update();
    navigate(&window, page_url)?;
    wait_for_load(&mut receiver, before).await;
    Ok(())
}

fn navigate(window: &WebviewWindow, url: &str) -> Result<(), String> {
    let parsed = url.parse::<tauri::Url>().map_err(|error| format!("invalid url {}: {error}", safe_url(url)))?;
    window.navigate(parsed).map_err(|error| format!("navigation failed: {error}"))
}

/// Wait for the next finished page load (bounded): a navigation that never
/// finishes must not keep `show` waiting forever.
async fn wait_for_load(receiver: &mut tokio::sync::watch::Receiver<u64>, before: u64) {
    let _ = tokio::time::timeout(Duration::from_secs(15), receiver.wait_for(|count| *count > before)).await;
}

/// (Re)register the global hotkey; reports which outcome the OS gave.
pub fn set_hotkey(app: AppHandle, accelerator: &str) -> bool {
    let next = if accelerator.trim().is_empty() { DEFAULT_HOTKEY } else { accelerator.trim() };
    let shell = app.state::<Shell>();
    let _ = app.global_shortcut().unregister_all();
    *shell.hotkey.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = next.to_string();
    let parsed = match next.parse::<Shortcut>() {
        Ok(hotkey) => hotkey,
        Err(error) => {
            out(json!({ "type": "log", "level": "error", "msg": format!("invalid accelerator {next}: {error}") }));
            out(json!({ "type": "hotkey-taken", "hotkey": next }));
            return false;
        }
    };
    match app.global_shortcut().register(parsed) {
        Ok(()) => {
            out(json!({ "type": "ready", "hotkey": next }));
            true
        }
        Err(error) => {
            out(json!({ "type": "log", "level": "warn", "msg": format!("hotkey registration refused: {error}") }));
            out(json!({ "type": "hotkey-taken", "hotkey": next }));
            false
        }
    }
}

/// The bridge's `info` document: the shell's current facts for the page.
pub fn info(app: &AppHandle) -> Value {
    let shell = app.state::<Shell>();
    let dark = app
        .get_webview_window(QUICK_LABEL)
        .and_then(|window| window.theme().ok())
        .map(|theme| matches!(theme, Theme::Dark))
        .unwrap_or(false);
    json!({
        "hotkey": *shell.hotkey.lock().unwrap_or_else(|poisoned| poisoned.into_inner()),
        "dark": dark,
        "pinned": shell.pinned.load(Ordering::SeqCst),
        "shell": "tauri",
    })
}

/// Set the pin from the page; `bridge.rs` routes the `pinned` command here.
pub fn set_pinned(app: &AppHandle, pinned: bool) {
    app.state::<Shell>().pinned.store(pinned, Ordering::SeqCst);
}

/// Forward the page's view of the API to the Host's status route.
pub fn report(value: &Value) {
    let report = if value.is_object() { value } else { &Value::Null };
    out(json!({
        "type": "page",
        "online": report.get("online").and_then(Value::as_bool).unwrap_or(false),
        "error": report.get("error").and_then(Value::as_str).map(|error| error.chars().take(120).collect::<String>()),
    }));
}

/// Start a drag of the window by its top bar (the page's `drag` command).
pub fn start_drag(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(QUICK_LABEL) {
        let _ = window.start_dragging();
    }
}
