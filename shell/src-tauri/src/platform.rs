//! The few OS calls the shell needs beyond Tauri's API: the work area of the
//! display the cursor is on (the taskbar, the Dock and the menu bar are not
//! part of it), showing a window without activating it, handing the keyboard
//! back when the quick window goes away, and opening a URL in the system
//! handler. The work area comes from Tauri's own monitor query on every
//! platform (`rcWork` on Windows, `visibleFrame` on macOS). Showing without
//! activation has a Win32 call on Windows; on macOS it goes through AppKit,
//! because tao's `show` is `makeKeyAndOrderFront`, which would make a reminder
//! card the key window of an app whose quick window is being typed into.

use tauri::{AppHandle, PhysicalPosition, WebviewWindow};

/// A rectangle in physical pixels.
#[derive(Clone, Copy, Debug, Default)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

/// The work area (screen minus taskbar / Dock / menu bar) of the display the
/// cursor is on, falling back to the display holding the window, then the
/// primary display.
pub fn work_area_under_cursor(app: &AppHandle, window: &WebviewWindow) -> Rect {
    let cursor = app.cursor_position().unwrap_or(PhysicalPosition::new(0.0, 0.0));
    let monitor = window
        .monitor_from_point(cursor.x.round(), cursor.y.round())
        .ok()
        .flatten()
        .or_else(|| window.current_monitor().ok().flatten())
        .or_else(|| window.primary_monitor().ok().flatten());
    match monitor {
        Some(monitor) => {
            let area = monitor.work_area();
            Rect {
                x: area.position.x,
                y: area.position.y,
                w: area.size.width as i32,
                h: area.size.height as i32,
            }
        }
        None => Rect { x: 0, y: 0, w: 1920, h: 1080 },
    }
}

/// Show a window without stealing focus: the reminder cards must not
/// interrupt what the user is typing.
pub fn show_inactive(app: &AppHandle, window: &WebviewWindow) {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_SHOWNOACTIVATE};
        if let Ok(hwnd) = window.hwnd() {
            // SAFETY: the handle belongs to a live window of this process;
            // ShowWindow with SW_SHOWNOACTIVATE has no preconditions.
            unsafe {
                ShowWindow(hwnd.0 as windows_sys::Win32::Foundation::HWND, SW_SHOWNOACTIVATE);
            }
            return;
        }
    }
    #[cfg(target_os = "macos")]
    {
        if macos::order_front_regardless(app, window) {
            return;
        }
    }
    let _ = app;
    let _ = window.show();
}

/// Hand the keyboard back to whatever the user was doing once the quick
/// window is gone. Only macOS needs it: the hotkey activates the app to give
/// the input focus, and an active app with no window would otherwise swallow
/// every keystroke until the user clicks somewhere.
pub fn release_focus(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    macos::deactivate(app);
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// Run as an accessory: no Dock icon and no Cmd-Tab entry, the macOS
/// counterpart of the window's `skip_taskbar` (which tao ignores there).
#[cfg(target_os = "macos")]
pub fn become_accessory(app: &AppHandle) {
    if let Err(error) = app.set_activation_policy(tauri::ActivationPolicy::Accessory) {
        crate::log("warn", format!("activation policy refused: {error}"));
    }
}

/// Open a URL with the system handler: `dsh://open` focuses the DSH window.
pub fn open_url(url: &str) {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        let operation: Vec<u16> = "open\0".encode_utf16().collect();
        let target: Vec<u16> = format!("{url}\0").encode_utf16().collect();
        // SAFETY: null parent, valid null-terminated strings, no parameters.
        unsafe {
            ShellExecuteW(std::ptr::null_mut(), operation.as_ptr(), target.as_ptr(), std::ptr::null(), std::ptr::null(), SW_SHOWNORMAL);
        }
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg(url).spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = std::process::Command::new("xdg-open").arg(url).spawn();
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::c_void;

    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSApplication, NSWindow};
    use tauri::{AppHandle, WebviewWindow};

    /// A window pointer on its way to the main thread. The window outlives the
    /// closure: the shell closes its windows only through Tauri, which runs
    /// the close on that same thread, after this closure.
    struct WindowPtr(*mut c_void);
    unsafe impl Send for WindowPtr {}

    /// Bring the window to the front of its level without activating the app
    /// or making it key — `orderFrontRegardless`, the counterpart of
    /// Windows' `SW_SHOWNOACTIVATE`. False when the window has no NSWindow.
    pub fn order_front_regardless(app: &AppHandle, window: &WebviewWindow) -> bool {
        let Ok(raw) = window.ns_window() else { return false };
        if raw.is_null() {
            return false;
        }
        let pointer = WindowPtr(raw);
        app.run_on_main_thread(move || {
            // Edition 2021 captures `pointer.0` on its own — the raw pointer,
            // which is not Send — unless the wrapper is named first.
            let pointer = pointer;
            // SAFETY: Tauri hands out the window's own NSWindow for exactly
            // this use; it stays valid until the window is closed on this
            // thread, and AppKit's call is made on the main thread it requires.
            unsafe {
                (&*pointer.0.cast::<NSWindow>()).orderFrontRegardless();
            }
        })
        .is_ok()
    }

    /// Make the app inactive so the keyboard returns to the app the user was
    /// in. Nothing is hidden: reminder cards already on screen stay.
    pub fn deactivate(app: &AppHandle) {
        let _ = app.run_on_main_thread(|| {
            let Some(marker) = MainThreadMarker::new() else { return };
            NSApplication::sharedApplication(marker).deactivate();
        });
    }
}
