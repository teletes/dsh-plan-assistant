//! The few OS calls the shell needs beyond Tauri's API: the work area of the
//! display the cursor is on (the taskbar is not part of it), showing a window
//! without activating it, and opening a URL in the system handler.

use tauri::{AppHandle, PhysicalPosition, WebviewWindow};

/// A rectangle in physical pixels.
#[derive(Clone, Copy, Debug, Default)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

/// The work area (screen minus taskbar) of the display the cursor is on,
/// falling back to the display holding the quick window, then the primary.
pub fn work_area_under_cursor(app: &AppHandle, window: &WebviewWindow) -> Rect {
    let cursor = app.cursor_position().unwrap_or(PhysicalPosition::new(0.0, 0.0));
    let (cx, cy) = (cursor.x.round() as i32, cursor.y.round() as i32);
    #[cfg(windows)]
    {
        if let Some(rect) = win32_work_area(cx, cy) {
            return rect;
        }
    }
    // Fallback: the monitor containing the cursor, then the window's own, then the primary.
    let monitors = window.available_monitors().unwrap_or_default();
    for monitor in monitors.iter() {
        let position = monitor.position();
        let size = monitor.size();
        if cx >= position.x && cy >= position.y && cx < position.x + size.width as i32 && cy < position.y + size.height as i32 {
            return Rect { x: position.x, y: position.y, w: size.width as i32, h: size.height as i32 };
        }
    }
    if let Ok(Some(monitor)) = window.current_monitor() {
        let position = monitor.position();
        let size = monitor.size();
        return Rect { x: position.x, y: position.y, w: size.width as i32, h: size.height as i32 };
    }
    if let Ok(Some(monitor)) = window.primary_monitor() {
        let position = monitor.position();
        let size = monitor.size();
        return Rect { x: position.x, y: position.y, w: size.width as i32, h: size.height as i32 };
    }
    Rect { x: 0, y: 0, w: 1920, h: 1080 }
}

#[cfg(windows)]
fn win32_work_area(cx: i32, cy: i32) -> Option<Rect> {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST};
    // SAFETY: plain Win32 calls on a point; the monitor handle is either
    // valid or null, and GetMonitorInfoW only writes into `info`.
    unsafe {
        let point = POINT { x: cx, y: cy };
        let monitor = MonitorFromPoint(point, MONITOR_DEFAULTTONEAREST);
        if monitor.is_null() {
            return None;
        }
        let mut info = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..std::mem::zeroed() };
        if GetMonitorInfoW(monitor, &mut info) == 0 {
            return None;
        }
        let work = info.rcWork;
        Some(Rect { x: work.left, y: work.top, w: work.right - work.left, h: work.bottom - work.top })
    }
}

/// Show a window without stealing focus: the reminder cards must not
/// interrupt what the user is typing.
pub fn show_inactive(window: &WebviewWindow) {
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
    let _ = window.show();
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
