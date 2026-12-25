//! PTY-backed terminals. Each tab is a login shell; when a tab has a command,
//! the shell runs it first and then stays open in the same folder, exactly as
//! if you had typed the command into a fresh terminal tab.
//!
//! Output streams to the owning window over a binary channel (no base64, no
//! JSON), and bursts are micro-coalesced so fast-redrawing TUIs arrive in clean
//! atomic frames instead of tearing across partial IPC chunks.

use crate::tools;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{State, Window};

static NEXT_ID: AtomicU64 = AtomicU64::new(1);
static MONO_EPOCH: OnceLock<Instant> = OnceLock::new();
const MAX_BATCH: usize = 256 * 1024;
const COALESCE_GAP: Duration = Duration::from_millis(3);
const COALESCE_MAX: Duration = Duration::from_millis(12);
const RING_CAP: usize = 64 * 1024;

/// Monotonic milliseconds since process start (immune to wall-clock NTP jumps).
pub fn now_ms() -> u64 {
    MONO_EPOCH.get_or_init(Instant::now).elapsed().as_millis() as u64
}

struct MasterSlot {
    master: Box<dyn MasterPty + Send>,
    cols: u16,
    rows: u16,
    applied_seq: u64,
}

struct FgProbe {
    id: String,
    slot: Arc<Mutex<MasterSlot>>,
    shell_pid: Option<u32>,
}

struct Session {
    master: Arc<Mutex<MasterSlot>>,
    resize_seq: Arc<AtomicU64>,
    write_tx: mpsc::Sender<Vec<u8>>,
    child: Box<dyn Child + Send + Sync>,
    owner: String,
    cwd: String,
    title: Arc<Mutex<String>>,
    command: String,
    last_output_ms: Arc<AtomicU64>,
    last_input_ms: Arc<AtomicU64>,
    output_seq: Arc<AtomicU64>,
    ring: Arc<Mutex<VecDeque<u8>>>,
}

#[derive(Clone, Copy, Debug)]
pub struct TabActivity {
    pub output_seq: u64,
    pub last_output_ms: u64,
    pub last_input_ms: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TabInfo {
    pub id: String,
    pub title: String,
    pub owner: String,
    pub cwd: String,
    pub command: String,
    pub fg: Option<String>,
    pub idle_ms: u64,
}

#[derive(Default)]
pub struct Terminals {
    sessions: Mutex<HashMap<String, Session>>,
}

/// Closes the PTY master fd immediately (delivering SIGHUP to the foreground process group)
/// and kills + reaps the shell child off the calling thread (avoiding portable-pty's 200ms sleep loop on the main thread/mutex).
fn shutdown_session(s: Session) {
    let Session { master, write_tx, mut child, .. } = s;
    drop(write_tx);
    drop(master);
    thread::spawn(move || {
        let _ = child.kill();
        let _ = child.wait();
    });
}

fn resolve_fg_names(probes: &[FgProbe]) -> HashMap<String, String> {
    let mut leaders = Vec::new();
    for probe in probes {
        if let Ok(guard) = probe.slot.lock() {
            if let Some(leader) = guard.master.process_group_leader() {
                if leader > 0 && Some(leader as u32) != probe.shell_pid {
                    leaders.push((probe.id.clone(), leader));
                }
            }
        }
    }
    let mut out = HashMap::new();
    if leaders.is_empty() {
        return out;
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
    out
}

fn map_control_key(name: &str) -> Result<&'static [u8], String> {
    match name.trim().to_ascii_lowercase().as_str() {
        "enter" | "return" | "cr" => Ok(b"\r"),
        "esc" | "escape" => Ok(b"\x1b"),
        "tab" => Ok(b"\t"),
        "shift-tab" | "btab" => Ok(b"\x1b[Z"),
        "backspace" | "bs" => Ok(b"\x7f"),
        "ctrl-c" | "c-c" | "^c" => Ok(b"\x03"),
        "ctrl-d" | "c-d" | "^d" => Ok(b"\x04"),
        "ctrl-l" | "c-l" | "^l" => Ok(b"\x0c"),
        "ctrl-u" | "c-u" | "^u" => Ok(b"\x15"),
        "ctrl-v" | "c-v" | "^v" => Ok(b"\x16"),
        "ctrl-z" | "c-z" | "^z" => Ok(b"\x1a"),
        "up" => Ok(b"\x1b[A"),
        "down" => Ok(b"\x1b[B"),
        "right" => Ok(b"\x1b[C"),
        "left" => Ok(b"\x1b[D"),
        other => Err(format!(
            "unknown key '{other}' (supported: enter, esc, tab, backspace, ctrl-c, ctrl-d, ctrl-u, ctrl-l, ctrl-v, up, down, left, right)"
        )),
    }
}

impl Terminals {
    /// Ends every terminal a window owns (the window closed or reloaded).
    pub fn kill_owned_by(&self, label: &str) {
        let doomed: Vec<Session> = {
            let Ok(mut map) = self.sessions.lock() else { return };
            let ids: Vec<String> = map.iter().filter(|(_, s)| s.owner == label).map(|(k, _)| k.clone()).collect();
            ids.into_iter().filter_map(|id| map.remove(&id)).collect()
        };
        for s in doomed {
            shutdown_session(s);
        }
    }

    pub fn kill_all(&self) {
        let doomed: Vec<Session> = {
            let Ok(mut map) = self.sessions.lock() else { return };
            map.drain().map(|(_, s)| s).collect()
        };
        for s in doomed {
            shutdown_session(s);
        }
    }

    pub fn list_tabs(&self, window_filter: Option<&str>) -> Vec<TabInfo> {
        let now = now_ms();
        let (mut tabs, probes): (Vec<TabInfo>, Vec<FgProbe>) = {
            let Ok(map) = self.sessions.lock() else { return vec![] };
            map.iter()
                .filter(|(_, s)| window_filter.map(|w| s.owner == w).unwrap_or(true))
                .map(|(id, s)| {
                    let title = s.title.lock().map(|t| t.clone()).unwrap_or_default();
                    let last = s.last_output_ms.load(Ordering::Relaxed);
                    let info = TabInfo {
                        id: id.clone(),
                        title,
                        owner: s.owner.clone(),
                        cwd: s.cwd.clone(),
                        command: s.command.clone(),
                        fg: None,
                        idle_ms: now.saturating_sub(last),
                    };
                    let probe = FgProbe { id: id.clone(), slot: s.master.clone(), shell_pid: s.child.process_id() };
                    (info, probe)
                })
                .unzip()
        };
        let fgs = resolve_fg_names(&probes);
        for tab in &mut tabs {
            tab.fg = fgs.get(&tab.id).cloned();
        }
        tabs.sort_by(|a, b| {
            a.owner
                .cmp(&b.owner)
                .then_with(|| pty_id_num(&a.id).cmp(&pty_id_num(&b.id)))
                .then_with(|| a.id.cmp(&b.id))
        });
        tabs
    }

    pub fn resolve_tab(
        &self,
        query: &str,
        preferred_window: Option<&str>,
        caller_tab: Option<&str>,
        all_windows: bool,
        allow_self_by_name: bool,
    ) -> Result<TabInfo, String> {
        let q = query.trim();
        if q.is_empty() {
            return Err("empty tab target".into());
        }
        let filter = if all_windows { None } else { preferred_window };
        let tabs = self.list_tabs(filter);
        resolve_tab_in(&tabs, q, preferred_window, caller_tab, all_windows, allow_self_by_name)
    }

    pub fn send_to_tab(
        &self,
        id: &str,
        text: Option<&str>,
        key: Option<&str>,
        submit: bool,
        raw: bool,
    ) -> Result<(), String> {
        let (tx, last_input_ms) = {
            let map = self.sessions.lock().map_err(|e| e.to_string())?;
            map.get(id).map(|s| (s.write_tx.clone(), s.last_input_ms.clone()))
        }
        .ok_or_else(|| format!("tab '{id}' is no longer running"))?;

        if let Some(k) = key {
            let bytes = map_control_key(k)?;
            last_input_ms.store(now_ms(), Ordering::Relaxed);
            tx.send(bytes.to_vec()).map_err(|_| "tab closed".to_string())?;
            if text.is_some() {
                thread::sleep(Duration::from_millis(20));
            }
        }
        if let Some(msg) = text {
            last_input_ms.store(now_ms(), Ordering::Relaxed);
            if !raw && msg.contains(['\n', '\r']) {
                // Normalize CRLF/CR to LF and strip any embedded bracketed-paste markers before wrapping.
                let safe = msg
                    .replace("\r\n", "\n")
                    .replace('\r', "\n")
                    .replace("\x1b[200~", "")
                    .replace("\x1b[201~", "");
                let mut payload = Vec::with_capacity(safe.len() + 12);
                payload.extend_from_slice(b"\x1b[200~");
                payload.extend_from_slice(safe.as_bytes());
                payload.extend_from_slice(b"\x1b[201~");
                tx.send(payload).map_err(|_| "tab closed".to_string())?;
            } else {
                tx.send(msg.as_bytes().to_vec()).map_err(|_| "tab closed".to_string())?;
            }
            if submit {
                // Short gap so Ink/TUI prompts (Claude Code, AGY, Codex) process pasted text before Enter submits it.
                thread::sleep(Duration::from_millis(60));
                last_input_ms.store(now_ms(), Ordering::Relaxed);
                tx.send(b"\r".to_vec()).map_err(|_| "tab closed".to_string())?;
            }
        }
        Ok(())
    }

    pub fn activity(&self, id: &str) -> Option<TabActivity> {
        let map = self.sessions.lock().ok()?;
        let s = map.get(id)?;
        Some(TabActivity {
            output_seq: s.output_seq.load(Ordering::Relaxed),
            last_output_ms: s.last_output_ms.load(Ordering::Relaxed),
            last_input_ms: s.last_input_ms.load(Ordering::Relaxed),
        })
    }

    pub fn read_ring_fallback(&self, id: &str, max_lines: usize) -> Option<String> {
        let raw: Vec<u8> = {
            let map = self.sessions.lock().ok()?;
            let s = map.get(id)?;
            let ring = s.ring.lock().ok()?;
            ring.iter().copied().collect()
        };
        let cleaned = crate::ipc::strip_ansi(&raw);
        let lines: Vec<&str> = cleaned.lines().collect();
        let end = lines.iter().rposition(|l| !l.trim().is_empty()).map(|i| i + 1).unwrap_or(0);
        let start = end.saturating_sub(max_lines);
        Some(lines[start..end].join("\n"))
    }
}

fn pty_id_num(id: &str) -> u64 {
    id.strip_prefix("pty-").and_then(|n| n.parse().ok()).unwrap_or(u64::MAX)
}

fn resolve_tab_in(
    tabs: &[TabInfo],
    query: &str,
    preferred_window: Option<&str>,
    caller_tab: Option<&str>,
    all_windows: bool,
    allow_self_by_name: bool,
) -> Result<TabInfo, String> {
    if tabs.is_empty() {
        return Err("no live terminal tabs found (use --all to search other windows)".into());
    }
    let ql = query.to_ascii_lowercase();

    // 1. Exact tab ID (e.g. `pty-2`) always wins, even if self.
    if let Some(t) = tabs.iter().find(|t| t.id.eq_ignore_ascii_case(query)) {
        return Ok(t.clone());
    }

    // Prefer tabs other than the caller when matching by name/command.
    let pick = |candidates: Vec<&TabInfo>| -> Result<Option<TabInfo>, String> {
        if candidates.is_empty() {
            return Ok(None);
        }
        let non_self: Vec<&TabInfo> = candidates
            .iter()
            .copied()
            .filter(|t| caller_tab.map(|c| t.id != c).unwrap_or(true))
            .collect();
        if non_self.is_empty() && !allow_self_by_name {
            return Err(format!(
                "target '{query}' matched only the calling tab ({}); open another tab or specify '{}' explicitly",
                candidates[0].id, candidates[0].id
            ));
        }
        let pool = if !non_self.is_empty() { non_self } else { candidates };
        let in_win: Vec<&TabInfo> = preferred_window
            .map(|w| pool.iter().copied().filter(|t| t.owner == w).collect())
            .unwrap_or_default();
        let final_pool = if !in_win.is_empty() { in_win } else { pool };
        if final_pool.len() == 1 {
            return Ok(Some(final_pool[0].clone()));
        }
        let list = final_pool
            .iter()
            .map(|t| format!("{} ({})", t.id, t.title))
            .collect::<Vec<_>>()
            .join(", ");
        Err(format!("ambiguous target '{query}' — matches: {list}. Specify an ID like {}", final_pool[0].id))
    };

    // 2. Exact case-insensitive title match
    if let Some(t) = pick(tabs.iter().filter(|t| t.title.to_ascii_lowercase() == ql).collect())? {
        return Ok(t);
    }
    // 3. Exact case-insensitive foreground process match
    if let Some(t) = pick(
        tabs.iter()
            .filter(|t| t.fg.as_deref().map(|f| f.to_ascii_lowercase() == ql).unwrap_or(false))
            .collect(),
    )? {
        return Ok(t);
    }
    // 4. Substring match on title, fg, or command
    if let Some(t) = pick(
        tabs.iter()
            .filter(|t| {
                t.title.to_ascii_lowercase().contains(&ql)
                    || t.fg.as_deref().map(|f| f.to_ascii_lowercase().contains(&ql)).unwrap_or(false)
                    || t.command.to_ascii_lowercase().contains(&ql)
            })
            .collect(),
    )? {
        return Ok(t);
    }

    let available = tabs
        .iter()
        .map(|t| format!("{} ({})", t.id, t.title))
        .collect::<Vec<_>>()
        .join(", ");
    let hint = if !all_windows && preferred_window.is_some() {
        " (use --all to search other windows)"
    } else {
        ""
    };
    Err(format!("no tab matching '{query}'. Available: {available}{hint}"))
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
#[allow(clippy::too_many_arguments)]
pub fn term_spawn(
    window: Window,
    state: State<'_, crate::AppState>,
    cwd: String,
    command: Option<String>,
    title: Option<String>,
    cols: u16,
    rows: u16,
    on_data: Channel<InvokeResponseBody>,
) -> Result<String, String> {
    let (init_cols, init_rows) = clamp_dims(cols, rows);
    let pair = native_pty_system().openpty(size(init_cols, init_rows)).map_err(|e| e.to_string())?;

    let id = format!("pty-{}", NEXT_ID.fetch_add(1, Ordering::Relaxed));
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let mut cmd = CommandBuilder::new(&shell);
    let raw_cmd = command.as_deref().map(str::trim).filter(|c| !c.is_empty()).unwrap_or("");
    match raw_cmd {
        "" => cmd.arg("-l"),
        // A newline (not `;`) so a trailing comment in the command can't swallow the exec.
        c => cmd.args(["-l", "-i", "-c", &format!("{c}\nexec {} -l", quote(&shell))]),
    };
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
    cmd.env("METAXY_TAB", &id);
    if let Ok(exe) = std::env::current_exe() {
        cmd.env("METAXY_BIN", exe.to_string_lossy().as_ref());
    }
    if let Some(sock) = state.ipc.socket_path() {
        cmd.env("METAXY_IPC", sock.to_string_lossy().as_ref());
    }
    cmd.env("PATH", tools::search_path());
    if std::env::var_os("LANG").is_none() {
        cmd.env("LANG", "en_US.UTF-8");
    }

    let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pair.slave);

    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let mut writer = pair.master.take_writer().map_err(|e| e.to_string())?;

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

    let init_ms = now_ms();
    let last_output_ms = Arc::new(AtomicU64::new(init_ms));
    let last_input_ms = Arc::new(AtomicU64::new(init_ms));
    let output_seq = Arc::new(AtomicU64::new(0));
    let ring = Arc::new(Mutex::new(VecDeque::with_capacity(4096)));
    let tab_title = title
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| if raw_cmd.is_empty() { "Shell".into() } else { raw_cmd.split_whitespace().next().unwrap_or("Shell").into() });

    state.terminals.sessions.lock().map_err(|e| e.to_string())?.insert(
        id.clone(),
        Session {
            master: Arc::new(Mutex::new(MasterSlot { master: pair.master, cols: init_cols, rows: init_rows, applied_seq: 0 })),
            resize_seq: Arc::new(AtomicU64::new(0)),
            write_tx,
            child,
            owner: window.label().to_string(),
            cwd,
            title: Arc::new(Mutex::new(tab_title)),
            command: raw_cmd.to_string(),
            last_output_ms: last_output_ms.clone(),
            last_input_ms,
            output_seq: output_seq.clone(),
            ring: ring.clone(),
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
                    last_output_ms.store(now_ms(), Ordering::Relaxed);
                    output_seq.fetch_add(1, Ordering::Relaxed);
                    if let Ok(mut r) = ring.lock() {
                        let slice = &buf[..n];
                        let total = r.len() + slice.len();
                        if total > RING_CAP {
                            let drop_n = (total - RING_CAP).min(r.len());
                            r.drain(..drop_n);
                        }
                        let take_from = slice.len().saturating_sub(RING_CAP);
                        r.extend(&slice[take_from..]);
                    }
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
pub fn term_set_title(state: State<'_, crate::AppState>, id: String, title: String) -> Result<(), String> {
    let slot = {
        let map = state.terminals.sessions.lock().map_err(|e| e.to_string())?;
        map.get(&id).map(|s| s.title.clone())
    };
    if let Some(slot) = slot {
        if let Ok(mut guard) = slot.lock() {
            *guard = title;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn term_write(state: State<'_, crate::AppState>, id: String, data: String) -> Result<(), String> {
    let target = {
        let map = state.terminals.sessions.lock().map_err(|e| e.to_string())?;
        map.get(&id).map(|s| (s.write_tx.clone(), s.last_input_ms.clone()))
    };
    if let Some((tx, last_input_ms)) = target {
        last_input_ms.store(now_ms(), Ordering::Relaxed);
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
        shutdown_session(s);
    }
    Ok(())
}

/// Name of the program running in the foreground, or nothing when the shell is
/// idle at its prompt. Runs asynchronously off the main thread.
#[tauri::command]
pub async fn term_foreground(state: State<'_, crate::AppState>, ids: Vec<String>) -> Result<HashMap<String, String>, String> {
    let probes: Vec<FgProbe> = {
        let map = state.terminals.sessions.lock().map_err(|e| e.to_string())?;
        ids.iter()
            .filter_map(|id| {
                let s = map.get(id)?;
                Some(FgProbe { id: id.clone(), slot: s.master.clone(), shell_pid: s.child.process_id() })
            })
            .collect()
    };

    tools::blocking(move || Ok(resolve_fg_names(&probes))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk(id: &str, title: &str, owner: &str, fg: Option<&str>) -> TabInfo {
        TabInfo {
            id: id.into(),
            title: title.into(),
            owner: owner.into(),
            cwd: "/tmp".into(),
            command: "".into(),
            fg: fg.map(str::to_string),
            idle_ms: 0,
        }
    }

    #[test]
    fn resolves_tabs_by_id_title_fg_and_excludes_self() {
        let tabs = vec![
            mk("pty-1", "AGY", "main", Some("agy")),
            mk("pty-2", "Claude", "main", Some("claude")),
            mk("pty-3", "Shell", "main", Some("zsh")),
        ];
        assert_eq!(resolve_tab_in(&tabs, "pty-2", Some("main"), Some("pty-1"), false, false).unwrap().id, "pty-2");
        assert_eq!(resolve_tab_in(&tabs, "claude", Some("main"), Some("pty-1"), false, false).unwrap().id, "pty-2");
        assert_eq!(resolve_tab_in(&tabs, "zsh", Some("main"), Some("pty-1"), false, false).unwrap().id, "pty-3");

        // When send/wait matches only the caller tab by name, refuse self-targeting instead of injecting into self
        let self_err = resolve_tab_in(&tabs, "agy", Some("main"), Some("pty-1"), false, false).unwrap_err();
        assert!(self_err.contains("calling tab"));
        // Read (`allow_self_by_name = true`) and explicit ID (`pty-1`) still work
        assert_eq!(resolve_tab_in(&tabs, "agy", Some("main"), Some("pty-1"), false, true).unwrap().id, "pty-1");
        assert_eq!(resolve_tab_in(&tabs, "pty-1", Some("main"), Some("pty-1"), false, false).unwrap().id, "pty-1");

        // Duplicate titles report ambiguity clearly
        let dupes = vec![
            mk("pty-1", "Claude", "main", Some("claude")),
            mk("pty-2", "Claude", "main", Some("claude")),
            mk("pty-3", "Claude", "main", Some("claude")),
        ];
        let err = resolve_tab_in(&dupes, "claude", Some("main"), Some("pty-1"), false, false).unwrap_err();
        assert!(err.contains("ambiguous"));
        assert!(err.contains("pty-2"));
        assert!(err.contains("pty-3"));
    }

    #[test]
    fn natural_pty_id_order() {
        assert!(pty_id_num("pty-2") < pty_id_num("pty-10"));
    }

    #[test]
    fn maps_control_keys() {
        assert_eq!(map_control_key("ctrl-c").unwrap(), b"\x03");
        assert_eq!(map_control_key("enter").unwrap(), b"\r");
        assert_eq!(map_control_key("esc").unwrap(), b"\x1b");
        assert!(map_control_key("bogus").is_err());
    }
}
