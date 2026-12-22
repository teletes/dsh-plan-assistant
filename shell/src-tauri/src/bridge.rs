//! The page bridge: a custom URI scheme (`plan-quick://`) that the
//! initialization script's `window.planQuick` / `window.planToast` call, and
//! `eval` for the other direction. Not Tauri IPC: the quick page is a remote
//! page on the Host's dynamic origin, and IPC capabilities would have to
//! enumerate that origin, whereas a custom protocol is reachable from any
//! page the webview shows and exposes exactly the commands below and nothing
//! else. Requests are "simple" fetches (text bodies) so no preflight is
//! needed; every answer carries `Access-Control-Allow-Origin: *`.

use std::borrow::Cow;

use serde_json::{json, Value};
use tauri::{http::Request, http::Response, AppHandle, Manager, UriSchemeContext};

use crate::{quick, toast, Shell};

type Reply = Response<Cow<'static, [u8]>>;

/// The `register_uri_scheme_protocol` handler.
pub fn handle(context: UriSchemeContext<'_, tauri::Wry>, request: Request<Vec<u8>>) -> Reply {
    let app = context.app_handle().clone();
    let label = context.webview_label().to_string();
    let command = request.uri().path().trim_start_matches('/').to_string();
    let method = request.method().as_str();
    let body: Value = if request.body().is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(request.body()).unwrap_or(Value::Null)
    };
    let result = if method == "OPTIONS" {
        Ok(json!(null))
    } else {
        dispatch(&app, &label, &command, &body)
    };
    let (status, payload) = match result {
        Ok(value) => (200, value),
        Err(error) => (400, json!({ "error": error })),
    };
    Response::builder()
        .status(status)
        .header("Content-Type", "application/json; charset=utf-8")
        .header("Access-Control-Allow-Origin", "*")
        .header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        .header("Access-Control-Allow-Headers", "*")
        .header("Cache-Control", "no-store")
        .body(Cow::Owned(payload.to_string().into_bytes()))
        .unwrap_or_else(|_| Response::builder().status(500).body(Cow::Borrowed(&b"{}"[..])).unwrap_or_else(|_| unreachable!()))
}

/// One bridge command. The quick window and the toast windows share the
/// protocol; the toast commands are routed by the calling window's label.
fn dispatch(app: &AppHandle, label: &str, command: &str, body: &Value) -> Result<Value, String> {
    match command {
        "info" => Ok(quick::info(app)),
        "hide" => {
            if label == quick::LABEL {
                quick::hide(app);
            }
            Ok(json!({ "ok": true }))
        }
        "pinned" => {
            quick::set_pinned(app, body.get("pinned").and_then(Value::as_bool).unwrap_or(false));
            Ok(json!({ "ok": true }))
        }
        "open-panel" => {
            quick::open_panel(app);
            Ok(json!({ "ok": true }))
        }
        "height" => {
            if label == quick::LABEL {
                quick::fit_height(app, body.get("height").and_then(Value::as_f64).unwrap_or(0.0));
            }
            Ok(json!({ "ok": true }))
        }
        "report" => {
            quick::report(body);
            Ok(json!({ "ok": true }))
        }
        "drag" => {
            if label == quick::LABEL {
                quick::start_drag(app);
            }
            Ok(json!({ "ok": true }))
        }
        "toast-height" => {
            let height = body.get("height").and_then(Value::as_f64).unwrap_or(0.0);
            with_toasts(app, |host| host.on_height(app, label, height));
            Ok(json!({ "ok": true }))
        }
        "toast-action" => {
            let index = body.get("index").and_then(Value::as_i64).unwrap_or(-1);
            with_toasts(app, |host| host.on_action(app, label, index));
            Ok(json!({ "ok": true }))
        }
        "toast-dismiss" => {
            with_toasts(app, |host| host.on_dismiss(app, label));
            Ok(json!({ "ok": true }))
        }
        "toast-open" => {
            with_toasts(app, |host| host.on_open(app, label));
            Ok(json!({ "ok": true }))
        }
        other => Err(format!("unknown plan-quick command: {other}")),
    }
}

fn with_toasts(app: &AppHandle, apply: impl FnOnce(&mut toast::ToastHost)) {
    let shell = app.state::<Shell>();
    let mut host = match shell.toasts.lock() {
        Ok(host) => host,
        Err(_) => return,
    };
    apply(&mut host);
}
