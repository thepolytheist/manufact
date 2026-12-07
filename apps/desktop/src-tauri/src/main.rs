//! The desktop app: the web app in a native window, with the simulation sidecar bundled.
//!
//! On start it runs the sidecar (`manufact-sim`, installed next to this executable), reads the
//! address it listens on, and tells the page through `window.__MANUFACT__` before the page loads.
//! The page still runs the sim in its own Web Worker unless the user switches to the sidecar in
//! Settings. The sidecar's stdin is a pipe from this process: when the app goes, for any reason,
//! the sidecar sees it close and exits.
//!
//! `MANUFACT_SMOKE=worker|sidecar` runs a smoke test instead (see `scripts/smoke.js`): exit 0 once
//! a scenario runs on that engine, 1 on an error or after 60 s.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::Duration;

use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

const SIDECAR_START_TIMEOUT: Duration = Duration::from_secs(15);
const SMOKE_TIMEOUT: Duration = Duration::from_secs(60);

/// The running sidecar, so it can be stopped when the app exits.
struct Sidecar(Mutex<Option<Child>>);

fn sidecar_path() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| format!("can't find the app's own path: {e}"))?;
    let dir = exe.parent().ok_or("the app has no folder")?;
    let name = if cfg!(windows) { "manufact-sim.exe" } else { "manufact-sim" };
    Ok(dir.join(name))
}

/// Starts the sidecar on a free port and returns it with the address it printed.
fn start_sidecar() -> Result<(Child, String), String> {
    let path = sidecar_path()?;
    let mut command = Command::new(&path);
    command
        .args(["--port", "0", "--exit-with-stdin"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command.spawn().map_err(|e| format!("can't start {}: {e}", path.display()))?;
    let stdout = child.stdout.take().ok_or("the sidecar has no stdout")?;
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut lines = BufReader::new(stdout).lines();
        if let Some(Ok(first)) = lines.next() {
            let _ = tx.send(first);
        }
        // Keep draining, so the sidecar never blocks on a full pipe.
        for _ in lines {}
    });
    let line = match rx.recv_timeout(SIDECAR_START_TIMEOUT) {
        Ok(line) => line,
        Err(_) => {
            let _ = child.kill();
            return Err("the sidecar didn't say where it listens".into());
        }
    };
    let url = serde_json::from_str::<serde_json::Value>(&line)
        .ok()
        .and_then(|v| v.get("listening").and_then(|u| u.as_str()).map(str::to_owned))
        .filter(|u| u.starts_with("ws://127.0.0.1:"));
    match url {
        Some(url) => Ok((child, url)),
        None => {
            let _ = child.kill();
            Err(format!("the sidecar printed {line:?}, not its address"))
        }
    }
}

#[tauri::command]
fn smoke_report(app: AppHandle, ok: bool, detail: String) {
    eprintln!("smoke {}: {detail}", if ok { "passed" } else { "failed" });
    stop_sidecar(&app);
    app.exit(if ok { 0 } else { 1 });
}

fn stop_sidecar(app: &AppHandle) {
    if let Some(state) = app.try_state::<Sidecar>() {
        if let Some(mut child) = state.0.lock().map(|mut c| c.take()).unwrap_or(None) {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn main() {
    let smoke = std::env::var("MANUFACT_SMOKE").ok().filter(|m| m == "worker" || m == "sidecar");
    let mut builder = tauri::Builder::default();
    if smoke.is_some() {
        builder = builder.invoke_handler(tauri::generate_handler![smoke_report]);
    }
    let app = builder
        .setup(move |app| {
            let mut info = serde_json::Map::new();
            match start_sidecar() {
                Ok((child, url)) => {
                    info.insert("sidecar".into(), url.into());
                    app.manage(Sidecar(Mutex::new(Some(child))));
                }
                Err(problem) => eprintln!("sidecar unavailable: {problem}; the app uses its Web Worker"),
            }
            if let Some(mode) = &smoke {
                info.insert("smoke".into(), mode.clone().into());
            }
            let mut script = format!("window.__MANUFACT__ = Object.freeze({});\n", serde_json::Value::Object(info));
            if smoke.is_some() {
                script.push_str(include_str!("../scripts/smoke.js"));
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(SMOKE_TIMEOUT);
                    eprintln!("smoke failed: no result within {}s", SMOKE_TIMEOUT.as_secs());
                    stop_sidecar(&handle);
                    handle.exit(1);
                });
            }
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Manufact")
                .inner_size(1400.0, 900.0)
                .min_inner_size(900.0, 600.0)
                .initialization_script(&script)
                .build()?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the app failed to start");
    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            stop_sidecar(handle);
        }
    });
}
