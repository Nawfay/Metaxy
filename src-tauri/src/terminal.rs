//! PTY-backed terminals. Each tab is a login shell; when a tab has a command,
//! the shell runs it first and then stays open in the same folder, exactly as
//! if you had typed the command into a fresh terminal tab.
//!
//! Output streams to the owning window over a binary channel (no base64, no
//! JSON), and bursts are micro-coalesced so fast-redrawing TUIs arrive in clean
//! atomic frames instead of tearing across partial IPC chunks.

use crate::tools;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{State, Window};

static NEXT_ID: AtomicU64 = AtomicU64::new(1);
const MAX_BATCH: usize = 256 * 1024;
const COALESCE_GAP: Duration = Duration::from_millis(3);
const COALESCE_MAX: Duration = Duration::from_millis(12);

struct MasterSlot {
    master: Box<dyn MasterPty + Send>,
    cols: u16,
    rows: u16,
    applied_seq: u64,
}

struct Session {
    master: Arc<Mutex<MasterSlot>>,
    resize_seq: Arc<AtomicU64>,
    write_tx: mpsc::Sender<Vec<u8>>,
    child: Box<dyn Child + Send + Sync>,
    owner: String,
}

#[derive(Default)]
pub struct Terminals {
    sessions: Mutex<HashMap<String, Session>>,
}

fn kill_and_reap(mut child: Box<dyn Child + Send + Sync>) {
    let _ = child.kill();
    thread::spawn(move || {
        let _ = child.wait();
    });
}

impl Terminals {
    /// Ends every terminal a window owns (the window closed).
    pub fn kill_owned_by(&self, label: &str) {
        if let Ok(mut map) = self.sessions.lock() {
            let ids: Vec<String> = map.iter().filter(|(_, s)| s.owner == label).map(|(k, _)| k.clone()).collect();
            for id in ids {
                if let Some(s) = map.remove(&id) {
                    kill_and_reap(s.child);
                }
            }
        }
    }

    pub fn kill_all(&self) {
        if let Ok(mut map) = self.sessions.lock() {
            for (_, s) in map.drain() {
                kill_and_reap(s.child);
            }
        }
    }
}

fn clamp_dims(cols: u16, rows: u16) -> (u16, u16) {
    (cols.max(20), rows.max(4))
}

fn size(cols: u16, rows: u16) -> PtySize {
    let (c, r) = clamp_dims(cols, rows);
    PtySize { rows: r, cols: c, pixel_width: 0, pixel_height: 0 }
}

fn quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

#[tauri::command]
pub fn term_spawn(
    window: Window,
    state: State<'_, crate::AppState>,
    cwd: String,
    command: Option<String>,
    cols: u16,
    rows: u16,
    on_data: Channel<InvokeResponseBody>,
) -> Result<String, String> {
    let (init_cols, init_rows) = clamp_dims(cols, rows);
    let pair = native_pty_system().openpty(size(init_cols, init_rows)).map_err(|e| e.to_string())?;

    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let mut cmd = CommandBuilder::new(&shell);
    match command.as_deref().map(str::trim).filter(|c| !c.is_empty()) {
        // A newline (not `;`) so a trailing comment in the command can't swallow the exec.
        Some(c) => cmd.args(["-l", "-i", "-c", &format!("{c}\nexec {} -l", quote(&shell))]),
        None => cmd.arg("-l"),
    }
    cmd.cwd(&cwd);
    // `npm run tauri dev` leaks npm_* variables that confuse nvm and friends.
    let leaked: Vec<String> = std::env::vars()
        .map(|(k, _)| k)
        .filter(|k| k.starts_with("npm_") || k == "INIT_CWD")
        .collect();
    for k in leaked {
        cmd.env_remove(k);
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "Metaxy");
    cmd.env("METAXY_WINDOW", window.label());
    cmd.env("PATH", tools::search_path());
    if std::env::var_os("LANG").is_none() {
        cmd.env("LANG", "en_US.UTF-8");
    }

    let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pair.slave);

    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let mut writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let id = format!("pty-{}", NEXT_ID.fetch_add(1, Ordering::Relaxed));

    // Dedicated writer thread so `term_write` never blocks the main thread or holds the global mutex.
    let (write_tx, write_rx) = mpsc::channel::<Vec<u8>>();
    thread::spawn(move || {
        while let Ok(bytes) = write_rx.recv() {
            if writer.write_all(&bytes).is_err() {
                break;
            }
            let _ = writer.flush();
        }
    });

    state.terminals.sessions.lock().map_err(|e| e.to_string())?.insert(
        id.clone(),
        Session {
            master: Arc::new(Mutex::new(MasterSlot { master: pair.master, cols: init_cols, rows: init_rows, applied_seq: 0 })),
            resize_seq: Arc::new(AtomicU64::new(0)),
            write_tx,
            child,
            owner: window.label().to_string(),
        },
    );

    // Reader: bounded channel applies backpressure if the webview falls behind on huge output.
    let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(64);
    thread::spawn(move || {
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if tx.send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
            }
        }
    });

    // Sender: micro-coalesces burst reads (~3ms gap, max 12ms) so TUI redraws arrive cleanly in one frame.
    thread::spawn(move || {
        while let Ok(first) = rx.recv() {
            let mut batch = first;
            let deadline = Instant::now() + COALESCE_MAX;
            while batch.len() < MAX_BATCH {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break;
                }
                match rx.recv_timeout(COALESCE_GAP.min(remaining)) {
                    Ok(more) => batch.extend_from_slice(&more),
                    Err(_) => break,
                }
            }
            if on_data.send(InvokeResponseBody::Raw(batch)).is_err() {
                return;
            }
        }
        let _ = on_data.send(InvokeResponseBody::Json("\"exit\"".into()));
    });

    Ok(id)
}

#[tauri::command]
pub fn term_write(state: State<'_, crate::AppState>, id: String, data: String) -> Result<(), String> {
    let tx = {
        let map = state.terminals.sessions.lock().map_err(|e| e.to_string())?;
        map.get(&id).map(|s| s.write_tx.clone())
    };
    if let Some(tx) = tx {
        let _ = tx.send(data.into_bytes());
    }
    Ok(())
}

#[tauri::command]
pub async fn term_resize(state: State<'_, crate::AppState>, id: String, cols: u16, rows: u16) -> Result<(), String> {
    // Capture a monotonic sequence number synchronously before entering `spawn_blocking`
    // so rapid consecutive resizes can never apply out of order and desync PTY cols from xterm.
    let target = {
        let map = state.terminals.sessions.lock().map_err(|e| e.to_string())?;
        map.get(&id).map(|s| (s.master.clone(), s.resize_seq.fetch_add(1, Ordering::SeqCst) + 1))
    };
    let Some((slot, seq)) = target else {
        return Ok(());
    };
    let (next_cols, next_rows) = clamp_dims(cols, rows);
    tools::blocking(move || {
        let mut guard = slot.lock().map_err(|e| e.to_string())?;
        if seq < guard.applied_seq {
            return Ok(());
        }
        guard.applied_seq = seq;
        if guard.cols == next_cols && guard.rows == next_rows {
            return Ok(());
        }
        guard.master.resize(size(next_cols, next_rows)).map_err(|e| e.to_string())?;
        guard.cols = next_cols;
        guard.rows = next_rows;
        Ok(())
    })
    .await
}

#[tauri::command]
pub fn term_kill(state: State<'_, crate::AppState>, id: String) -> Result<(), String> {
    let session = state.terminals.sessions.lock().map_err(|e| e.to_string())?.remove(&id);
    if let Some(s) = session {
        kill_and_reap(s.child);
    }
    Ok(())
}

/// Name of the program running in the foreground, or nothing when the shell is
/// idle at its prompt. Runs asynchronously off the main thread.
#[tauri::command]
pub async fn term_foreground(state: State<'_, crate::AppState>, ids: Vec<String>) -> Result<HashMap<String, String>, String> {
    let slots: Vec<(String, Arc<Mutex<MasterSlot>>, Option<u32>)> = {
        let map = state.terminals.sessions.lock().map_err(|e| e.to_string())?;
        ids.iter()
            .filter_map(|id| {
                let s = map.get(id)?;
                Some((id.clone(), s.master.clone(), s.child.process_id()))
            })
            .collect()
    };

    tools::blocking(move || {
        let mut leaders = Vec::new();
        for (id, slot, shell_pid) in slots {
            if let Ok(guard) = slot.lock() {
                if let Some(leader) = guard.master.process_group_leader() {
                    if Some(leader as u32) != shell_pid {
                        leaders.push((id, leader));
                    }
                }
            }
        }
        let mut out = HashMap::new();
        if leaders.is_empty() {
            return Ok(out);
        }
        let pids: Vec<String> = leaders.iter().map(|(_, p)| p.to_string()).collect();
        let ps = std::process::Command::new("ps")
            .args(["-o", "pid=,comm=", "-p", &pids.join(",")])
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
            .unwrap_or_default();
        let names: HashMap<i32, String> = ps
            .lines()
            .filter_map(|l| {
                let l = l.trim();
                let (pid, comm) = l.split_once(char::is_whitespace)?;
                let name = comm.trim().rsplit('/').next()?.trim_start_matches('-').to_string();
                Some((pid.parse().ok()?, name))
            })
            .collect();
        for (id, pid) in leaders {
            out.insert(id, names.get(&pid).cloned().unwrap_or_else(|| "process".into()));
        }
        Ok(out)
    })
    .await
}
