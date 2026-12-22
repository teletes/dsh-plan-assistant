//! The reminder cards: frameless, transparent, always-on-top windows stacked
//! at the bottom-right of the display the cursor is on, each with the action
//! buttons the Host sent. They show without stealing focus, close on an
//! action, on the ×, on a click (which also opens the DSH window), or after
//! `AUTO_CLOSE`; at most `MAX_VISIBLE` stand at once, the oldest making room.
//!
//! The page (`ui/toast.html`) is local and static; it receives one payload
//! per show, reports its content height so the window fits the card, and
//! sends back the pressed action index, dismiss, and open through the page
//! bridge. This module holds the window bookkeeping only; the ids and their
//! meaning stay with the Host, which hears every press back over stdout.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::webview::PageLoadEvent;
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, Position, Size, Theme, WebviewUrl, WebviewWindowBuilder,
    WindowEvent,
};

use crate::{navigation_allowed, out, platform, Shell};

/// Card width (the page adds its own margins inside), logical px.
pub const WIDTH: f64 = 360.0;
/// Shortest card; the real height is the page's.
pub const MIN_HEIGHT: f64 = 90.0;
/// Tallest card, so a long title never covers the screen.
pub const MAX_HEIGHT: f64 = 260.0;
/// Distance from the work-area edges.
pub const MARGIN: f64 = 8.0;
/// Vertical distance between stacked cards (the page's shadow lives here).
pub const GAP: f64 = 2.0;
/// Most cards on screen at once.
pub const MAX_VISIBLE: usize = 3;
/// A card nobody acted on leaves after this long.
pub const AUTO_CLOSE: Duration = Duration::from_secs(45);
/// The leave animation the page plays (`.leaving`).
pub const LEAVE: Duration = Duration::from_millis(180);

/// One live card.
struct Card {
    id: String,
    label: String,
    /// Height in physical px, as the page reported it.
    height: u32,
    shown: bool,
    closing: Arc<AtomicBool>,
}

/// The cards on screen, oldest first.
pub struct ToastHost {
    live: Vec<Card>,
    seq: u64,
}

/// Run `apply` with the toast host locked; the guard never leaves this call,
/// so no window operation below runs while the host is borrowed.
fn with_host<R>(app: &AppHandle, apply: impl FnOnce(&mut ToastHost, &AppHandle) -> R) -> Option<R> {
    let shell = app.state::<Shell>();
    let mut host = shell.toasts.lock().ok()?;
    Some(apply(&mut host, app))
}

impl ToastHost {
    pub fn new() -> Self {
        Self { live: Vec::new(), seq: 0 }
    }

    fn index_of(&self, id: &str) -> Option<usize> {
        self.live.iter().position(|card| card.id == id)
    }

    fn index_of_label(&self, label: &str) -> Option<usize> {
        self.live.iter().position(|card| card.label == label)
    }

    /// The geometry all cards share: the cursor display's work area and its scale.
    fn geometry(&self, app: &AppHandle) -> Option<(platform::Rect, f64)> {
        let window = self.live.first().and_then(|card| app.get_webview_window(&card.label))?;
        let scale = window.scale_factor().unwrap_or(1.0);
        Some((platform::work_area_under_cursor(app, &window), scale))
    }

    /// Lay the cards out bottom-up from the work area's bottom-right corner.
    fn layout(&self, app: &AppHandle, area: platform::Rect, scale: f64) {
        let right = area.x + area.w - (MARGIN * scale).round() as i32;
        let mut bottom = area.y + area.h - (MARGIN * scale).round() as i32;
        for card in self.live.iter().rev() {
            let Some(window) = app.get_webview_window(&card.label) else { continue };
            let x = right - (WIDTH * scale).round() as i32;
            let y = bottom - card.height as i32;
            let _ = window.set_position(Position::Physical(PhysicalPosition::new(x, y)));
            let _ = window.set_size(Size::Physical(PhysicalSize::new((WIDTH * scale).round() as u32, card.height)));
            bottom = y - (GAP * scale).round() as i32;
        }
    }

    fn relayout(&self, app: &AppHandle) {
        if let Some((area, scale)) = self.geometry(app) {
            self.layout(app, area, scale);
        }
    }

    /// Forget a card (its window is gone or going): the Host hears it left,
    /// and the rest settle into its place.
    fn remove(&mut self, app: &AppHandle, id: &str) -> Option<String> {
        let index = self.index_of(id)?;
        let label = self.live.remove(index).label;
        out(json!({ "type": "notify-closed", "id": id }));
        self.relayout(app);
        Some(label)
    }

    /// Start one card's leave: the page plays its animation, then the window goes.
    fn leave(&mut self, app: &AppHandle, index: usize) {
        let card = &self.live[index];
        if card.closing.swap(true, Ordering::SeqCst) {
            return;
        }
        if let Some(window) = app.get_webview_window(&card.label) {
            let _ = window.eval("window.planToast && window.planToast._emit && window.planToast._emit('hide')");
        }
        let app = app.clone();
        let id = card.id.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(LEAVE).await;
            let closed = with_host(&app, |host, app| host.remove(app, &id)).flatten();
            if let Some(label) = closed {
                if let Some(window) = app.get_webview_window(&label) {
                    let _ = window.close();
                }
            }
        });
    }

    /// Close one card by id; false when no such card is on screen.
    pub fn close(&mut self, app: &AppHandle, id: &str) -> bool {
        match self.index_of(id) {
            Some(index) => {
                self.leave(app, index);
                true
            }
            None => false,
        }
    }

    /// Make room: the oldest cards leave first when the stack is full.
    fn evict(&mut self, app: &AppHandle) {
        while self.live.len() >= MAX_VISIBLE {
            match self.live.iter().position(|card| !card.closing.load(Ordering::SeqCst)) {
                Some(index) => self.leave(app, index),
                None => break,
            }
        }
    }

    /// Show one card (the Host's `notify` message). The page's first height
    /// report puts it on screen.
    pub fn show(&mut self, app: &AppHandle, message: &Value) -> bool {
        let id = message
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                let millis = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
                format!("plan-reminder-{millis:x}")
            });
        let text = |key: &str, fallback: &str| {
            message
                .get(key)
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
                .unwrap_or(fallback)
                .to_string()
        };
        let actions: Vec<String> = message
            .get("actions")
            .and_then(Value::as_array)
            .map(|items| items.iter().filter_map(Value::as_str).filter(|label| !label.is_empty()).take(3).map(str::to_string).collect())
            .unwrap_or_default();
        // A re-shown id replaces the card that carried it.
        self.close(app, &id);
        self.evict(app);
        self.seq += 1;
        let label = format!("toast-{}", self.seq);
        let (loaded_tx, loaded_rx) = tokio::sync::watch::channel(false);
        let loaded = loaded_tx;
        let builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("toast.html".into()))
            .title("计划助手 · 提醒")
            .inner_size(WIDTH, MIN_HEIGHT)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .skip_taskbar(true)
            .always_on_top(true)
            .visible_on_all_workspaces(true)
            .visible(false)
            .focused(false)
            .data_directory(crate::data_directory());
        #[cfg(target_os = "macos")]
        let builder = builder
            // tao's `show` is `makeKeyAndOrderFront`: a card that can never be
            // key cannot pull the keyboard away from the quick window being
            // typed into when a reminder arrives.
            .focusable(false)
            // The first click on an inactive app's window is swallowed by
            // default; a card must answer its × and buttons at once.
            .accept_first_mouse(true);
        let window = match builder
            .initialization_script(crate::init_script())
            // The page is the only thing this window may show.
            .on_navigation(|url| navigation_allowed(&None, url.as_str()))
            .on_page_load(move |_, payload| {
                if payload.event() == PageLoadEvent::Finished {
                    let _ = loaded.send(true);
                }
            })
            .build()
        {
            Ok(window) => window,
            Err(error) => {
                out(json!({ "type": "notify-failed", "id": id, "error": format!("toast window could not be created: {error}") }));
                return false;
            }
        };
        let closing = Arc::new(AtomicBool::new(false));
        let closing_flag = closing.clone();
        let app_for_destroyed = app.clone();
        let id_for_destroyed = id.clone();
        window.on_window_event(move |event| {
            if let WindowEvent::Destroyed = event {
                if closing_flag.swap(true, Ordering::SeqCst) {
                    return;
                }
                let app = app_for_destroyed.clone();
                let id = id_for_destroyed.clone();
                tauri::async_runtime::spawn(async move {
                    with_host(&app, |host, app| host.remove(app, &id));
                });
            }
        });
        let dark = window.theme().map(|theme| matches!(theme, Theme::Dark)).unwrap_or(false);
        let payload = json!({
            "app": text("app", "计划助手"),
            "title": text("title", "计划助手"),
            "body": message.get("body").and_then(Value::as_str).unwrap_or(""),
            "actions": actions,
            "theme": if dark { "dark" } else { "light" },
        });
        let scale = window.scale_factor().unwrap_or(1.0);
        self.live.push(Card { id: id.clone(), label: label.clone(), height: (MIN_HEIGHT * scale).round() as u32, shown: false, closing });
        self.relayout(app);
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            // The payload is delivered once the page is up (bounded wait).
            let mut ready = loaded_rx;
            let _ = tokio::time::timeout(Duration::from_secs(10), ready.wait_for(|flag| *flag)).await;
            let Some(window) = app.get_webview_window(&label) else {
                with_host(&app, |host, app| {
                    out(json!({ "type": "notify-failed", "id": id, "error": "toast window closed before it was shown" }));
                    host.remove(app, &id);
                });
                return;
            };
            let _ = window.eval(&format!("window.planToast && window.planToast._emit && window.planToast._emit('show', {payload})"));
        });
        true
    }

    /// The page reported its content height (CSS px): fit the card, and on
    /// the first report show it without activation and start the auto-close timer.
    pub fn on_height(&mut self, app: &AppHandle, label: &str, height_css: f64) {
        let Some(index) = self.index_of_label(label) else { return };
        if !height_css.is_finite() || height_css <= 0.0 {
            return;
        }
        let Some(window) = app.get_webview_window(label) else { return };
        let scale = window.scale_factor().unwrap_or(1.0);
        let area = platform::work_area_under_cursor(app, &window);
        let ceiling = ((area.h as f64 - 2.0 * MARGIN * scale) / scale).max(MIN_HEIGHT).min(MAX_HEIGHT);
        self.live[index].height = (height_css.max(MIN_HEIGHT).min(ceiling) * scale).round() as u32;
        if !self.live[index].shown && !self.live[index].closing.load(Ordering::SeqCst) {
            self.live[index].shown = true;
            self.layout(app, area, scale);
            platform::show_inactive(app, &window);
            let id = self.live[index].id.clone();
            out(json!({ "type": "notify-shown", "id": id }));
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(AUTO_CLOSE).await;
                with_host(&app, |host, app| host.close(app, &id));
            });
        } else {
            self.layout(app, area, scale);
        }
    }

    /// A button was pressed: the Host owns the meaning of the index.
    pub fn on_action(&mut self, app: &AppHandle, label: &str, index: i64) {
        if let Some(index_of) = self.index_of_label(label) {
            out(json!({ "type": "notify-action", "id": self.live[index_of].id, "actionIndex": index }));
            self.leave(app, index_of);
        }
    }

    /// The × was pressed.
    pub fn on_dismiss(&mut self, app: &AppHandle, label: &str) {
        if let Some(index) = self.index_of_label(label) {
            self.leave(app, index);
        }
    }

    /// The card body was clicked: open DSH, then close.
    pub fn on_open(&mut self, app: &AppHandle, label: &str) {
        if let Some(index) = self.index_of_label(label) {
            out(json!({ "type": "notify-click", "id": self.live[index].id }));
            crate::quick::open_panel(app);
            self.leave(app, index);
        }
    }

    /// Plugin disposal: every card leaves at once.
    pub fn dispose(&mut self) {
        self.live.clear();
    }
}

/// Report what this shell can do with reminders (sent once after ready).
pub fn report_capability(_app: AppHandle) {
    out(json!({ "type": "notify-capability", "supported": true, "actions": true, "native": false, "channel": "window" }));
}

/// The Host's `notify` message.
pub fn show(app: &AppHandle, message: &Value) {
    with_host(app, |host, app| host.show(app, message));
}

/// The Host's `notify-close { id }`: its todos were finished elsewhere.
pub fn close(app: &AppHandle, id: &str) {
    with_host(app, |host, app| host.close(app, id));
}
