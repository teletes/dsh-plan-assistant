//! The control channel: the Host listens on a named pipe (a Unix socket
//! elsewhere) named by `PLAN_QUICK_CHANNEL`; this process connects back and
//! reads one JSON command per line. The connection closing means the Host is
//! gone, which quits the app along with its hotkey.

use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::{log, quick, toast, Shell};

/// Reader over either kind of socket endpoint.
enum Reader {
    #[cfg(windows)]
    Pipe(tokio::io::BufReader<tokio::net::windows::named_pipe::NamedPipeClient>),
    #[cfg(unix)]
    Unix(tokio::io::BufReader<tokio::net::UnixStream>),
}

impl Reader {
    async fn read_line(&mut self, buffer: &mut String) -> std::io::Result<usize> {
        buffer.clear();
        let mut line = String::new();
        let n = match self {
            #[cfg(windows)]
            Reader::Pipe(reader) => tokio::io::AsyncBufReadExt::read_line(reader, &mut line).await?,
            #[cfg(unix)]
            Reader::Unix(reader) => tokio::io::AsyncBufReadExt::read_line(reader, &mut line).await?,
        };
        *buffer = line;
        Ok(n)
    }
}

async fn connect(endpoint: &str) -> std::io::Result<Reader> {
    #[cfg(windows)]
    {
        use tokio::net::windows::named_pipe::ClientOptions;
        let client = ClientOptions::new().open(endpoint)?;
        Ok(Reader::Pipe(tokio::io::BufReader::new(client)))
    }
    #[cfg(unix)]
    {
        let stream = tokio::net::UnixStream::connect(endpoint).await?;
        Ok(Reader::Unix(tokio::io::BufReader::new(stream)))
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = endpoint;
        Err(std::io::Error::new(std::io::ErrorKind::Unsupported, "no control channel on this platform"))
    }
}

/// Connect and serve commands until the Host goes away.
pub async fn run(app: AppHandle) {
    let endpoint = std::env::var("PLAN_QUICK_CHANNEL").unwrap_or_default();
    if endpoint.trim().is_empty() {
        log("error", "PLAN_QUICK_CHANNEL is missing: start this program through the plan-assistant Host");
        app.exit(1);
        return;
    }
    let mut reader = match connect(&endpoint).await {
        Ok(reader) => reader,
        Err(error) => {
            log("error", format!("control channel failed: {error}"));
            app.exit(1);
            return;
        }
    };
    let mut buffer = String::new();
    loop {
        let read = reader.read_line(&mut buffer).await;
        match read {
            Ok(0) => break,
            Ok(_) => {}
            Err(error) => {
                log("error", format!("control channel failed: {error}"));
                break;
            }
        }
        let line = buffer.trim();
        if line.is_empty() {
            continue;
        }
        let message: Value = match serde_json::from_str(line) {
            Ok(value) => value,
            Err(_) => {
                log("warn", "ignoring a non-JSON control line");
                continue;
            }
        };
        if let Err(error) = dispatch(&app, &message).await {
            log("error", format!("control message failed: {error}"));
        }
    }
    // The Host exited or disposed the plugin: quit along with the hotkey.
    app.exit(0);
}

/// Wait for a running auth exchange / page load, the way the Electron
/// companion's `show` and `toggle` did.
async fn wait_for_loading(app: &AppHandle) {
    let mut receiver = {
        let shell = app.state::<Shell>();
        let guard = shell.loading.lock().await;
        match guard.as_ref() {
            Some(receiver) => receiver.clone(),
            None => return,
        }
    };
    let _ = tokio::time::timeout(std::time::Duration::from_secs(20), receiver.wait_for(|done| *done)).await;
}

/// One command from the Host. Unknown types are ignored on purpose.
async fn dispatch(app: &AppHandle, message: &Value) -> Result<(), String> {
    let kind = message.get("type").and_then(Value::as_str).unwrap_or("");
    match kind {
        "auth" => {
            let url = message.get("url").and_then(Value::as_str).unwrap_or("");
            let page = message.get("page").and_then(Value::as_str).unwrap_or("");
            if url.is_empty() || page.is_empty() {
                return Ok(());
            }
            quick::load_page(app, url, page).await
        }
        "hotkey" => {
            let accelerator = message.get("accelerator").and_then(Value::as_str).unwrap_or("");
            quick::set_hotkey(app.clone(), accelerator);
            Ok(())
        }
        "show" => {
            wait_for_loading(app).await;
            quick::show(app);
            Ok(())
        }
        "hide" => {
            quick::hide(app);
            Ok(())
        }
        "toggle" => {
            wait_for_loading(app).await;
            quick::toggle(app);
            Ok(())
        }
        "open-panel" => {
            quick::open_panel(app);
            Ok(())
        }
        "notify" => {
            toast::show(app, message);
            Ok(())
        }
        "notify-close" => {
            if let Some(id) = message.get("id").and_then(Value::as_str) {
                toast::close(app, id);
            }
            Ok(())
        }
        "quit" => {
            app.exit(0);
            Ok(())
        }
        _ => Ok(()),
    }
}
