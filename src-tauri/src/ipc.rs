//! Local Unix-domain-socket IPC enabling `mxy` CLI session-to-session communication
//! (`mxy tabs`, `mxy read <tab>`, `mxy send <tab> <msg> [--wait]`, `mxy wait <tab>`).
//!
//! Uses only `std::os::unix::net` + `serde_json` (zero extra crates). The socket lives in
//! the user's private `temp_dir()` with `0600` permissions and is removed on app exit.

use crate::terminal::TabInfo;
use crate::AppState;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
#[cfg(unix)]
use std::os::unix::net::{UnixListener, UnixStream};

const MAX_READ_LINES: usize = 500;
const DEFAULT_READ_LINES: usize = 60;
const MAX_IPC_REQUEST_BYTES: u64 = 1024 * 1024;
const SCREEN_REPLY_TIMEOUT: Duration = Duration::from_millis(600);

pub struct IpcState {
    enabled: AtomicBool,
    socket_path: Mutex<Option<PathBuf>>,
    next_req_id: AtomicU64,
    pending: Mutex<HashMap<u64, mpsc::Sender<Option<String>>>>,
}

impl Default for IpcState {
    fn default() -> Self {
        Self {
            enabled: AtomicBool::new(true),
            socket_path: Mutex::new(None),
            next_req_id: AtomicU64::new(1),
            pending: Mutex::new(HashMap::new()),
        }
    }
}

impl IpcState {
    pub fn set_enabled(&self, enabled: bool) {
        self.enabled.store(enabled, Ordering::SeqCst);
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled.load(Ordering::SeqCst)
    }

    pub fn socket_path(&self) -> Option<PathBuf> {
        self.socket_path.lock().ok().and_then(|g| g.clone())
    }

    pub fn cleanup(&self) {
        if let Some(path) = self.socket_path() {
            let _ = std::fs::remove_file(path);
        }
    }
}

pub fn default_socket_path(identifier: &str) -> PathBuf {
    let name = if identifier.ends_with(".dev") {
        "metaxy-dev-ipc.sock"
    } else {
        "metaxy-ipc.sock"
    };
    std::env::temp_dir().join(name)
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ReadScreenEvent {
    request_id: u64,
    pty_id: String,
    lines: usize,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(tag = "op", rename_all = "camelCase")]
enum IpcRequest {
    List {
        window: Option<String>,
        all: bool,
    },
    Read {
        target: String,
        lines: usize,
        window: Option<String>,
        caller: Option<String>,
        all: bool,
    },
    Send {
        target: String,
        text: Option<String>,
        key: Option<String>,
        submit: bool,
        raw: bool,
        wait: bool,
        idle_secs: u64,
        timeout_secs: u64,
        lines: usize,
        window: Option<String>,
        caller: Option<String>,
        all: bool,
    },
    Wait {
        target: String,
        idle_secs: u64,
        timeout_secs: u64,
        lines: usize,
        window: Option<String>,
        caller: Option<String>,
        all: bool,
    },
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
struct IpcResponse {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tabs: Option<Vec<TabInfo>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tab: Option<TabInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    timed_out: Option<bool>,
}

impl IpcResponse {
    fn err(msg: impl Into<String>) -> Self {
        Self { ok: false, error: Some(msg.into()), tabs: None, tab: None, output: None, timed_out: None }
    }
}

#[tauri::command]
pub fn set_ipc_enabled(state: State<'_, AppState>, enabled: bool) {
    state.ipc.set_enabled(enabled);
}

#[tauri::command]
pub fn ipc_reply(state: State<'_, AppState>, request_id: u64, text: Option<String>) {
    let tx = state.ipc.pending.lock().ok().and_then(|mut map| map.remove(&request_id));
    if let Some(tx) = tx {
        let _ = tx.send(text);
    }
}

/// Starts the per-user Unix socket IPC server on a background thread.
pub fn start_server(app: AppHandle) {
    #[cfg(unix)]
    {
        let sock_path = default_socket_path(&app.config().identifier);
        if let Ok(mut guard) = app.state::<AppState>().ipc.socket_path.lock() {
            *guard = Some(sock_path.clone());
        }
        let _ = std::fs::remove_file(&sock_path);
        let listener = match UnixListener::bind(&sock_path) {
            Ok(l) => l,
            Err(e) => {
                eprintln!("[metaxy ipc] failed to bind {}: {e}", sock_path.display());
                return;
            }
        };
        let _ = std::fs::set_permissions(&sock_path, std::fs::Permissions::from_mode(0o600));

        thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(stream) = stream else { continue };
                let app_handle = app.clone();
                thread::spawn(move || handle_client(&app_handle, stream));
            }
        });
    }
    #[cfg(not(unix))]
    {
        let _ = app;
    }
}

#[cfg(unix)]
fn handle_client(app: &AppHandle, mut stream: UnixStream) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));

    let mut line = String::new();
    let read_res = {
        let mut reader = BufReader::new((&stream).take(MAX_IPC_REQUEST_BYTES));
        reader.read_line(&mut line)
    };
    let resp = match read_res {
        Ok(0) => return,
        Ok(_) => match serde_json::from_str::<IpcRequest>(line.trim()) {
            Ok(req) => process_request(app, req),
            Err(e) => IpcResponse::err(format!("invalid IPC request: {e}")),
        },
        Err(e) => IpcResponse::err(format!("read error: {e}")),
    };
    if let Ok(mut json) = serde_json::to_string(&resp) {
        json.push('\n');
        let _ = stream.write_all(json.as_bytes());
        let _ = stream.flush();
    }
}

fn read_rendered_screen(app: &AppHandle, tab: &TabInfo, lines: usize) -> String {
    let state = app.state::<AppState>();
    let clamped = lines.clamp(1, MAX_READ_LINES);
    let req_id = state.ipc.next_req_id.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = mpsc::channel::<Option<String>>();
    if let Ok(mut map) = state.ipc.pending.lock() {
        map.insert(req_id, tx);
    }

    let emitted = app
        .emit_to(
            tab.owner.as_str(),
            "ipc-read-screen",
            ReadScreenEvent { request_id: req_id, pty_id: tab.id.clone(), lines: clamped },
        )
        .is_ok();

    let screen = if emitted { rx.recv_timeout(SCREEN_REPLY_TIMEOUT).ok().flatten() } else { None };
    if let Ok(mut map) = state.ipc.pending.lock() {
        map.remove(&req_id);
    }

    screen.unwrap_or_else(|| {
        state
            .terminals
            .read_ring_fallback(&tab.id, clamped)
            .unwrap_or_default()
    })
}

fn wait_until_idle(
    app: &AppHandle,
    tab_id: &str,
    baseline_seq: Option<u64>,
    idle_secs: u64,
    timeout_secs: u64,
) -> bool {
    let state = app.state::<AppState>();
    let idle_ms = idle_secs.clamp(1, 60) * 1000;
    let timeout = Duration::from_secs(timeout_secs.clamp(1, 600));
    let started = Instant::now();
    let mut saw_output = baseline_seq.is_none();

    loop {
        let Some(act) = state.terminals.activity(tab_id) else {
            return false; // Tab closed/exited
        };
        if let Some(base) = baseline_seq {
            if act.output_seq > base {
                saw_output = true;
            }
        }
        let now = crate::terminal::now_ms();
        let last_active = act.last_output_ms.max(act.last_input_ms);
        let quiet_for = now.saturating_sub(last_active);
        if saw_output && quiet_for >= idle_ms {
            return false;
        }
        if started.elapsed() >= timeout {
            return true;
        }
        thread::sleep(Duration::from_millis(120));
    }
}

fn process_request(app: &AppHandle, req: IpcRequest) -> IpcResponse {
    let state = app.state::<AppState>();
    if !state.ipc.is_enabled() {
        return IpcResponse::err("CLI tab control is disabled in Metaxy Settings › General");
    }

    match req {
        IpcRequest::List { window, all } => {
            let filter = if all { None } else { window.as_deref() };
            let tabs = state.terminals.list_tabs(filter);
            IpcResponse { ok: true, error: None, tabs: Some(tabs), tab: None, output: None, timed_out: None }
        }
        IpcRequest::Read { target, lines, window, caller, all } => {
            let tab = match state
                .terminals
                .resolve_tab(&target, window.as_deref(), caller.as_deref(), all, true)
            {
                Ok(t) => t,
                Err(e) => return IpcResponse::err(e),
            };
            let output = read_rendered_screen(app, &tab, lines);
            IpcResponse { ok: true, error: None, tabs: None, tab: Some(tab), output: Some(output), timed_out: None }
        }
        IpcRequest::Send { target, text, key, submit, raw, wait, idle_secs, timeout_secs, lines, window, caller, all } => {
            let tab = match state
                .terminals
                .resolve_tab(&target, window.as_deref(), caller.as_deref(), all, false)
            {
                Ok(t) => t,
                Err(e) => return IpcResponse::err(e),
            };
            if wait && caller.as_deref() == Some(tab.id.as_str()) {
                return IpcResponse::err("cannot use --wait when sending to the calling tab itself");
            }
            let baseline_seq = state.terminals.activity(&tab.id).map(|a| a.output_seq).unwrap_or(0);
            if let Err(e) = state
                .terminals
                .send_to_tab(&tab.id, text.as_deref(), key.as_deref(), submit, raw)
            {
                return IpcResponse::err(e);
            }
            if !wait {
                return IpcResponse { ok: true, error: None, tabs: None, tab: Some(tab), output: None, timed_out: None };
            }
            let timed_out = wait_until_idle(app, &tab.id, Some(baseline_seq), idle_secs, timeout_secs);
            let output = read_rendered_screen(app, &tab, lines);
            IpcResponse {
                ok: true,
                error: None,
                tabs: None,
                tab: Some(tab),
                output: Some(output),
                timed_out: Some(timed_out),
            }
        }
        IpcRequest::Wait { target, idle_secs, timeout_secs, lines, window, caller, all } => {
            let tab = match state
                .terminals
                .resolve_tab(&target, window.as_deref(), caller.as_deref(), all, false)
            {
                Ok(t) => t,
                Err(e) => return IpcResponse::err(e),
            };
            if caller.as_deref() == Some(tab.id.as_str()) {
                return IpcResponse::err("cannot wait on the calling tab itself");
            }
            let timed_out = wait_until_idle(app, &tab.id, None, idle_secs, timeout_secs);
            let output = read_rendered_screen(app, &tab, lines);
            IpcResponse {
                ok: true,
                error: None,
                tabs: None,
                tab: Some(tab),
                output: Some(output),
                timed_out: Some(timed_out),
            }
        }
    }
}

// ---------------------------------------------------------------- CLI client (`Metaxy --ctl ...`)

fn resolve_client_socket() -> PathBuf {
    if let Ok(p) = std::env::var("METAXY_IPC") {
        if !p.is_empty() {
            return PathBuf::from(p);
        }
    }
    let prod = std::env::temp_dir().join("metaxy-ipc.sock");
    if prod.exists() {
        return prod;
    }
    let dev = std::env::temp_dir().join("metaxy-dev-ipc.sock");
    if dev.exists() {
        return dev;
    }
    prod
}

#[cfg(unix)]
fn send_ipc(sock: &Path, req: &IpcRequest, read_timeout: Duration) -> Result<IpcResponse, String> {
    let mut stream = UnixStream::connect(sock).map_err(|_| {
        format!(
            "cannot connect to running Metaxy instance ({}). Is Metaxy open?",
            sock.display()
        )
    })?;
    let _ = stream.set_read_timeout(Some(read_timeout));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));

    let mut payload = serde_json::to_string(req).map_err(|e| e.to_string())?;
    payload.push('\n');
    stream.write_all(payload.as_bytes()).map_err(|e| e.to_string())?;
    stream.flush().map_err(|e| e.to_string())?;

    let mut line = String::new();
    let mut reader = BufReader::new(&stream);
    reader.read_line(&mut line).map_err(|e| format!("failed waiting for Metaxy response: {e}"))?;
    if line.trim().is_empty() {
        return Err("empty response from Metaxy".into());
    }
    serde_json::from_str::<IpcResponse>(line.trim()).map_err(|e| format!("invalid response: {e}"))
}

fn print_ctl_help(sub: Option<&str>) {
    match sub {
        Some("tabs" | "ls" | "sessions") => {
            println!("Usage: mxy tabs [--all] [--json]\n");
            println!("List open terminal tabs in the current Metaxy window (or all windows with --all).");
        }
        Some("read" | "peek") => {
            println!("Usage: mxy read <target> [-n|--lines <N>] [--all] [--json]\n");
            println!("Read the last N rendered lines (default 60) from another tab.");
            println!("Target can be a tab ID (pty-2), title (claude, agy), or running command.");
        }
        Some("send") => {
            println!("Usage: mxy send <target> [options] [message...]\n");
            println!("Send text or a keystroke to another Metaxy terminal tab (reads stdin if no message given).");
            println!("  --wait, -w          wait until the tab finishes responding and print its output");
            println!("  --idle <sec>        seconds of silence before --wait completes (default: 4)");
            println!("  --timeout <sec>     max seconds for --wait (default: 180)");
            println!("  -n, --lines <N>     lines to print when --wait finishes (default: 60)");
            println!("  --no-enter          type text without pressing Enter");
            println!("  --raw               send raw text without bracketed-paste wrapping");
            println!("  --key <name>        send a control key (enter, esc, tab, ctrl-c, ctrl-d, up, down)");
            println!("  --all               search tabs across all Metaxy windows");
            println!("  --json              output JSON");
        }
        Some("wait") => {
            println!("Usage: mxy wait <target> [--idle <sec>] [--timeout <sec>] [-n|--lines <N>] [--all] [--json]\n");
            println!("Wait for a tab to produce output and go quiet, then print its rendered screen.");
        }
        _ => {
            println!("Metaxy CLI session commands:");
            println!("  mxy tabs [--all] [--json]               list open terminal tabs");
            println!("  mxy read <target> [-n 60]               read rendered screen output from a tab");
            println!("  mxy send <target> [--wait] <message>    send a message to another tab (e.g. agy -> claude)");
            println!("  mxy wait <target> [--idle 4]            wait for a tab to finish responding and print output");
        }
    }
}

fn shorten_home(path: &str) -> String {
    if let Ok(home) = std::env::var("HOME") {
        return shorten_home_with(path, &home);
    }
    path.to_string()
}

fn shorten_home_with(path: &str, home: &str) -> String {
    let home = home.trim_end_matches('/');
    if !home.is_empty() {
        if path == home {
            return "~".into();
        }
        if let Some(rest) = path.strip_prefix(home).and_then(|r| r.strip_prefix('/')) {
            return format!("~/{rest}");
        }
    }
    path.to_string()
}

#[derive(Debug)]
struct ParsedCtl {
    cmd: String,
    json_out: bool,
    req: IpcRequest,
    sock_timeout: Duration,
}

#[derive(Debug, PartialEq, Eq)]
enum CtlOutcome {
    Help(Option<String>),
    Err(String),
}

#[derive(Default)]
struct CtlOpts {
    all: bool,
    json_out: bool,
    lines: Option<usize>,
    submit: Option<bool>,
    raw: bool,
    wait: bool,
    idle_secs: Option<u64>,
    timeout_secs: Option<u64>,
    key: Option<String>,
    window_override: Option<String>,
}

fn parse_u64_opt(flag: &str, val: &str, min: u64, max: u64) -> Result<u64, CtlOutcome> {
    val.parse::<u64>()
        .map(|n| n.clamp(min, max))
        .map_err(|_| CtlOutcome::Err(format!("invalid number '{val}' for {flag}")))
}

/// Consumes one option starting at `tokens[i]`. Returns the new index after the option (or `None` if `tokens[i]` is not a known flag).
fn consume_ctl_opt(cmd: &str, tokens: &[String], i: usize, opts: &mut CtlOpts) -> Result<Option<usize>, CtlOutcome> {
    let tok = tokens[i].as_str();
    let take_val = |flag: &str| -> Result<&str, CtlOutcome> {
        tokens
            .get(i + 1)
            .map(String::as_str)
            .filter(|v| !v.is_empty())
            .ok_or_else(|| CtlOutcome::Err(format!("mxy {cmd}: option '{flag}' requires a value")))
    };

    match tok {
        "-h" | "--help" => Err(CtlOutcome::Help(Some(cmd.to_string()))),
        "--all" | "-a" => {
            opts.all = true;
            Ok(Some(i + 1))
        }
        "--json" => {
            opts.json_out = true;
            Ok(Some(i + 1))
        }
        "--no-enter" if cmd == "send" => {
            opts.submit = Some(false);
            Ok(Some(i + 1))
        }
        "--raw" if cmd == "send" => {
            opts.raw = true;
            Ok(Some(i + 1))
        }
        "--wait" | "-w" if cmd == "send" => {
            opts.wait = true;
            Ok(Some(i + 1))
        }
        "-n" | "--lines" => {
            let v = take_val(tok)?;
            opts.lines = Some(parse_u64_opt(tok, v, 1, MAX_READ_LINES as u64)? as usize);
            Ok(Some(i + 2))
        }
        s if s.starts_with("--lines=") => {
            let v = &s["--lines=".len()..];
            opts.lines = Some(parse_u64_opt("--lines", v, 1, MAX_READ_LINES as u64)? as usize);
            Ok(Some(i + 1))
        }
        "--idle" if matches!(cmd, "send" | "wait") => {
            let v = take_val(tok)?;
            opts.idle_secs = Some(parse_u64_opt(tok, v, 1, 60)?);
            Ok(Some(i + 2))
        }
        s if s.starts_with("--idle=") && matches!(cmd, "send" | "wait") => {
            let v = &s["--idle=".len()..];
            opts.idle_secs = Some(parse_u64_opt("--idle", v, 1, 60)?);
            Ok(Some(i + 1))
        }
        "--timeout" if matches!(cmd, "send" | "wait") => {
            let v = take_val(tok)?;
            opts.timeout_secs = Some(parse_u64_opt(tok, v, 1, 600)?);
            Ok(Some(i + 2))
        }
        s if s.starts_with("--timeout=") && matches!(cmd, "send" | "wait") => {
            let v = &s["--timeout=".len()..];
            opts.timeout_secs = Some(parse_u64_opt("--timeout", v, 1, 600)?);
            Ok(Some(i + 1))
        }
        "--key" if cmd == "send" => {
            let v = take_val(tok)?;
            opts.key = Some(v.to_string());
            Ok(Some(i + 2))
        }
        s if s.starts_with("--key=") && cmd == "send" => {
            let v = &s["--key=".len()..];
            if v.is_empty() {
                return Err(CtlOutcome::Err("mxy send: option '--key' requires a key name".into()));
            }
            opts.key = Some(v.to_string());
            Ok(Some(i + 1))
        }
        "--window" => {
            let v = take_val(tok)?;
            opts.window_override = Some(v.to_string());
            Ok(Some(i + 2))
        }
        s if s.starts_with("--window=") => {
            let v = &s["--window=".len()..];
            if v.is_empty() {
                return Err(CtlOutcome::Err(format!("mxy {cmd}: option '--window' requires a window id")));
            }
            opts.window_override = Some(v.to_string());
            Ok(Some(i + 1))
        }
        _ => Ok(None),
    }
}

/// Peels recognized trailing `send` flags from the end of `msg_tokens` (e.g. `mxy send claude "hi" --wait --idle 3`),
/// while leaving at least 1 message token intact and leaving mid-sentence flags (like `run ls -a`) untouched.
fn peel_trailing_send_opts(msg_tokens: &mut Vec<String>, opts: &mut CtlOpts) {
    while msg_tokens.len() >= 2 {
        let len = msg_tokens.len();
        // Check 1-token trailing flag at `len - 1`
        let mut probe = CtlOpts::default();
        if let Ok(Some(next)) = consume_ctl_opt("send", msg_tokens, len - 1, &mut probe) {
            if next == len && msg_tokens[len - 1].starts_with('-') {
                let _ = consume_ctl_opt("send", msg_tokens, len - 1, opts);
                msg_tokens.pop();
                continue;
            }
        }
        // Check 2-token valued trailing flag at `len - 2` (leaving >= 1 message token before it)
        if len >= 3 && msg_tokens[len - 2].starts_with('-') {
            let mut probe2 = CtlOpts::default();
            if let Ok(Some(next)) = consume_ctl_opt("send", msg_tokens, len - 2, &mut probe2) {
                if next == len {
                    let _ = consume_ctl_opt("send", msg_tokens, len - 2, opts);
                    msg_tokens.truncate(len - 2);
                    continue;
                }
            }
        }
        break;
    }
}

fn parse_ctl_args(
    args: &[String],
    caller_window: Option<String>,
    caller_tab: Option<String>,
    stdin_text: Option<String>,
) -> Result<ParsedCtl, CtlOutcome> {
    let Some(cmd) = args.first().map(String::as_str) else {
        return Err(CtlOutcome::Help(None));
    };
    if matches!(cmd, "-h" | "--help" | "help") {
        return Err(CtlOutcome::Help(args.get(1).cloned()));
    }
    if !matches!(cmd, "tabs" | "ls" | "sessions" | "read" | "peek" | "send" | "wait") {
        return Err(CtlOutcome::Err(format!("mxy: unknown command '{cmd}' (try `mxy --help`)")));
    }

    let rest = &args[1..];
    let mut opts = CtlOpts::default();
    let mut positional: Vec<String> = Vec::new();

    if cmd == "send" {
        if let Some(dd) = rest.iter().position(|a| a == "--") {
            let mut i = 0;
            while i < dd {
                if let Some(next) = consume_ctl_opt(cmd, rest, i, &mut opts)? {
                    i = next;
                } else if rest[i].starts_with('-') {
                    return Err(CtlOutcome::Err(format!(
                        "mxy send: unknown option '{}' (try `mxy send --help`)",
                        rest[i]
                    )));
                } else {
                    positional.push(rest[i].clone());
                    i += 1;
                }
            }
            positional.extend(rest[dd + 1..].iter().cloned());
        } else {
            let mut i = 0;
            while i < rest.len() {
                if let Some(next) = consume_ctl_opt(cmd, rest, i, &mut opts)? {
                    i = next;
                } else if rest[i].starts_with('-') {
                    return Err(CtlOutcome::Err(format!(
                        "mxy send: unknown option '{}' (try `mxy send --help`)",
                        rest[i]
                    )));
                } else {
                    positional.push(rest[i].clone());
                    i += 1;
                    // Once we have `<target>` AND the start of `<message>`, stop greedy left-flag scanning
                    // so words like `-a` or `-n` inside an unquoted message aren't eaten out of the middle.
                    if positional.len() >= 2 {
                        let mut msg_tokens: Vec<String> = vec![positional.pop().unwrap()];
                        msg_tokens.extend(rest[i..].iter().cloned());
                        peel_trailing_send_opts(&mut msg_tokens, &mut opts);
                        positional.extend(msg_tokens);
                        break;
                    }
                }
            }
        }
    } else {
        let mut i = 0;
        while i < rest.len() {
            if rest[i] == "--" {
                positional.extend(rest[i + 1..].iter().cloned());
                break;
            }
            if let Some(next) = consume_ctl_opt(cmd, rest, i, &mut opts)? {
                i = next;
            } else if rest[i].starts_with('-') {
                return Err(CtlOutcome::Err(format!(
                    "mxy {cmd}: unknown option '{}' (try `mxy {cmd} --help`)",
                    rest[i]
                )));
            } else {
                positional.push(rest[i].clone());
                i += 1;
            }
        }
    }

    let lines = opts.lines.unwrap_or(DEFAULT_READ_LINES);
    let submit = opts.submit.unwrap_or(true);
    let idle_secs = opts.idle_secs.unwrap_or(4);
    let timeout_secs = opts.timeout_secs.unwrap_or(180);
    let target_window = opts.window_override.or(caller_window);

    let (req, sock_timeout) = match cmd {
        "tabs" | "ls" | "sessions" => {
            if let Some(extra) = positional.first() {
                return Err(CtlOutcome::Err(format!("mxy {cmd}: unexpected argument '{extra}'")));
            }
            (IpcRequest::List { window: target_window, all: opts.all }, Duration::from_secs(10))
        }
        "read" | "peek" => {
            let Some(target) = positional.first().cloned() else {
                return Err(CtlOutcome::Err("mxy read: missing <target> (run `mxy tabs` to see open tabs)".into()));
            };
            if let Some(extra) = positional.get(1) {
                return Err(CtlOutcome::Err(format!("mxy {cmd}: unexpected argument '{extra}'")));
            }
            (
                IpcRequest::Read { target, lines, window: target_window, caller: caller_tab, all: opts.all },
                Duration::from_secs(10),
            )
        }
        "send" => {
            let Some(target) = positional.first().cloned() else {
                return Err(CtlOutcome::Err("mxy send: missing <target> (run `mxy tabs` to see open tabs)".into()));
            };
            let text = if positional.len() > 1 {
                Some(positional[1..].join(" "))
            } else if opts.key.is_none() {
                stdin_text.and_then(|buf| {
                    let trimmed = buf.trim_end_matches(['\r', '\n']).to_string();
                    (!trimmed.is_empty()).then_some(trimmed)
                })
            } else {
                None
            };
            if text.is_none() && opts.key.is_none() {
                return Err(CtlOutcome::Err("mxy send: missing <message> or --key".into()));
            }
            let read_to = if opts.wait {
                Duration::from_secs(timeout_secs + 15)
            } else {
                Duration::from_secs(10)
            };
            (
                IpcRequest::Send {
                    target,
                    text,
                    key: opts.key,
                    submit,
                    raw: opts.raw,
                    wait: opts.wait,
                    idle_secs,
                    timeout_secs,
                    lines,
                    window: target_window,
                    caller: caller_tab,
                    all: opts.all,
                },
                read_to,
            )
        }
        "wait" => {
            let Some(target) = positional.first().cloned() else {
                return Err(CtlOutcome::Err("mxy wait: missing <target>".into()));
            };
            if let Some(extra) = positional.get(1) {
                return Err(CtlOutcome::Err(format!("mxy wait: unexpected argument '{extra}'")));
            }
            (
                IpcRequest::Wait {
                    target,
                    idle_secs,
                    timeout_secs,
                    lines,
                    window: target_window,
                    caller: caller_tab,
                    all: opts.all,
                },
                Duration::from_secs(timeout_secs + 15),
            )
        }
        _ => unreachable!(),
    };

    Ok(ParsedCtl { cmd: cmd.to_string(), json_out: opts.json_out, req, sock_timeout })
}

/// Entrypoint invoked by `Metaxy --ctl <subcommand> ...` before Tauri/AppKit initializes.
pub fn ctl_main() -> i32 {
    #[cfg(not(unix))]
    {
        eprintln!("mxy: CLI tab control is only supported on Unix/macOS");
        return 1;
    }

    #[cfg(unix)]
    {
        let args: Vec<String> = std::env::args().skip(2).collect();
        let caller_window = std::env::var("METAXY_WINDOW").ok().filter(|s| !s.is_empty());
        let caller_tab = std::env::var("METAXY_TAB").ok().filter(|s| !s.is_empty());

        // Only read piped stdin when `send` has no positional message tokens.
        let needs_stdin = args.first().map(String::as_str) == Some("send") && !atty_stdin() && {
            // Quick check: if `--help` or `-h` isn't the command, read stdin lazily only when needed.
            true
        };
        let stdin_provider = || -> Option<String> {
            if !needs_stdin {
                return None;
            }
            let mut buf = String::new();
            let _ = std::io::stdin().read_to_string(&mut buf);
            Some(buf)
        };

        // Parse once without consuming stdin; if `send` lacked a message/key and stdin is piped, re-parse with stdin.
        let parsed = match parse_ctl_args(&args, caller_window.clone(), caller_tab.clone(), None) {
            Err(CtlOutcome::Err(ref msg)) if needs_stdin && msg.contains("missing <message>") => {
                parse_ctl_args(&args, caller_window, caller_tab, stdin_provider())
            }
            other => other,
        };

        let ParsedCtl { cmd, json_out, req, sock_timeout } = match parsed {
            Ok(p) => p,
            Err(CtlOutcome::Help(sub)) => {
                print_ctl_help(sub.as_deref());
                return 0;
            }
            Err(CtlOutcome::Err(msg)) => {
                eprintln!("{msg}");
                return 2;
            }
        };

        let sock = resolve_client_socket();
        let resp = match send_ipc(&sock, &req, sock_timeout) {
            Ok(r) => r,
            Err(e) => {
                eprintln!("mxy: {e}");
                return 1;
            }
        };

        if !resp.ok {
            eprintln!("mxy: {}", resp.error.unwrap_or_else(|| "unknown error".into()));
            return 1;
        }

        if json_out {
            println!("{}", serde_json::to_string_pretty(&resp).unwrap_or_default());
            return 0;
        }

        match cmd.as_str() {
            "tabs" | "ls" | "sessions" => {
                let tabs = resp.tabs.unwrap_or_default();
                if tabs.is_empty() {
                    println!("No live terminal tabs.");
                    return 0;
                }
                let self_id = std::env::var("METAXY_TAB").ok();
                println!("{:<2} {:<8} {:<16} {:<12} {:<8} CWD", "", "ID", "TITLE", "FG", "WINDOW");
                for t in tabs {
                    let mark = if self_id.as_deref() == Some(t.id.as_str()) { "*" } else { " " };
                    let fg = t.fg.as_deref().unwrap_or("-");
                    println!(
                        "{:<2} {:<8} {:<16} {:<12} {:<8} {}",
                        mark,
                        t.id,
                        t.title,
                        fg,
                        t.owner,
                        shorten_home(&t.cwd)
                    );
                }
            }
            "read" | "peek" | "wait" => {
                if let Some(out) = resp.output {
                    println!("{out}");
                }
                if resp.timed_out == Some(true) {
                    eprintln!("[timed out waiting for tab to become idle]");
                    return 124;
                }
            }
            "send" => {
                if let Some(out) = resp.output {
                    println!("{out}");
                } else if let Some(tab) = resp.tab {
                    println!("sent to {} ({})", tab.title, tab.id);
                }
                if resp.timed_out == Some(true) {
                    eprintln!("[timed out waiting for tab to become idle]");
                    return 124;
                }
            }
            _ => {}
        }
        0
    }
}

#[cfg(unix)]
fn atty_stdin() -> bool {
    use std::io::IsTerminal;
    std::io::stdin().is_terminal()
}

/// Strips ANSI CSI/OSC/DCS/charset escape sequences cleanly (and UTF-8 safely) for fallback ring-buffer reads.
pub fn strip_ansi(raw: &[u8]) -> String {
    let text = String::from_utf8_lossy(raw);
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();

    while let Some(ch) = chars.next() {
        if ch == '\x1b' {
            let Some(&next) = chars.peek() else { break };
            match next {
                '[' => {
                    // CSI: ESC [ (parameter/intermediate 0x20..=0x3f)* (final 0x40..=0x7e)
                    chars.next();
                    for c in chars.by_ref() {
                        if ('\x40'..='\x7e').contains(&c) || !c.is_ascii() {
                            break;
                        }
                    }
                }
                ']' | 'P' | 'X' | '^' | '_' => {
                    // OSC / DCS / SOS / PM / APC: terminated by BEL (0x07) or ST (ESC \)
                    chars.next();
                    while let Some(c) = chars.next() {
                        if c == '\x07' {
                            break;
                        }
                        if c == '\x1b' && chars.peek() == Some(&'\\') {
                            chars.next();
                            break;
                        }
                    }
                }
                c if ('\x20'..='\x2f').contains(&c) => {
                    // nF sequence (e.g. `ESC ( B` charset selection): intermediate bytes + 1 final byte
                    chars.next();
                    while let Some(&ic) = chars.peek() {
                        if ('\x20'..='\x2f').contains(&ic) {
                            chars.next();
                        } else {
                            break;
                        }
                    }
                    if chars.peek().is_some_and(|c| c.is_ascii()) {
                        chars.next();
                    }
                }
                _ => {
                    chars.next();
                }
            }
            continue;
        }
        if ch == '\r' {
            // Ignore CR before LF; standalone CR overwrites current line
            if chars.peek() != Some(&'\n') {
                if let Some(pos) = out.rfind('\n') {
                    out.truncate(pos + 1);
                } else {
                    out.clear();
                }
            }
        } else if ch == '\x08' {
            if !out.ends_with('\n') {
                out.pop();
            }
        } else if !ch.is_control() || ch == '\n' || ch == '\t' {
            out.push(ch);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn svec(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_string()).collect()
    }

    #[test]
    fn strip_ansi_cleans_csi_osc_charset_utf8_and_cr() {
        let input = "\x1b]8;;https://example.com\x07link\x1b]8;;\x07 \x1b[32mgreen\x1b[0m\x1b(B\nloading...\rready!\x08\n\x1b…ok".as_bytes();
        let cleaned = strip_ansi(input);
        assert_eq!(cleaned, "link green\nready\nok");
    }

    #[test]
    fn shorten_home_respects_directory_boundary() {
        assert_eq!(shorten_home_with("/Users/nawaf", "/Users/nawaf"), "~");
        assert_eq!(shorten_home_with("/Users/nawaf/proj", "/Users/nawaf/"), "~/proj");
        assert_eq!(shorten_home_with("/Users/nawaf2/proj", "/Users/nawaf"), "/Users/nawaf2/proj");
    }

    #[test]
    fn parse_ctl_args_handles_send_flags_and_preserves_message_tokens() {
        // Trailing flags after quoted message
        let p = parse_ctl_args(&svec(&["send", "claude", "fix the bug", "--wait", "--idle", "3"]), None, None, None).unwrap();
        match p.req {
            IpcRequest::Send { target, text, wait, idle_secs, .. } => {
                assert_eq!(target, "claude");
                assert_eq!(text.as_deref(), Some("fix the bug"));
                assert!(wait);
                assert_eq!(idle_secs, 3);
            }
            _ => panic!("expected Send"),
        }

        // Unquoted multi-word message containing `-a` and `-n` mid-sentence is NOT mangled
        let p = parse_ctl_args(
            &svec(&["send", "claude", "run", "ls", "-a", "and", "grep", "-n", "5", "foo.rs"]),
            None,
            None,
            None,
        )
        .unwrap();
        match p.req {
            IpcRequest::Send { text, all, lines, .. } => {
                assert_eq!(text.as_deref(), Some("run ls -a and grep -n 5 foo.rs"));
                assert!(!all);
                assert_eq!(lines, DEFAULT_READ_LINES);
            }
            _ => panic!("expected Send"),
        }

        // `--` allows literal `--help` or leading-dash message without triggering help or unknown-option
        let p = parse_ctl_args(&svec(&["send", "claude", "--", "--help", "-v"]), None, None, None).unwrap();
        match p.req {
            IpcRequest::Send { text, .. } => assert_eq!(text.as_deref(), Some("--help -v")),
            _ => panic!("expected Send"),
        }

        // Unknown flags after `<target>` are rejected instead of silently swallowed or sent
        assert!(matches!(
            parse_ctl_args(&svec(&["read", "claude", "--bogus"]), None, None, None),
            Err(CtlOutcome::Err(_))
        ));
        assert!(matches!(
            parse_ctl_args(&svec(&["send", "claude", "--bogus", "hi"]), None, None, None),
            Err(CtlOutcome::Err(_))
        ));
        assert!(matches!(
            parse_ctl_args(&svec(&["read", "claude", "-n", "abc"]), None, None, None),
            Err(CtlOutcome::Err(_))
        ));
    }

    #[cfg(unix)]
    #[test]
    fn unix_socket_json_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let sock = dir.path().join("test-ipc.sock");
        let listener = UnixListener::bind(&sock).unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut line = String::new();
            BufReader::new(&stream).read_line(&mut line).unwrap();
            let req: IpcRequest = serde_json::from_str(line.trim()).unwrap();
            assert!(matches!(req, IpcRequest::List { all: true, .. }));
            let resp = IpcResponse { ok: true, error: None, tabs: Some(vec![]), tab: None, output: None, timed_out: None };
            let mut out = serde_json::to_string(&resp).unwrap();
            out.push('\n');
            stream.write_all(out.as_bytes()).unwrap();
        });
        let resp = send_ipc(&sock, &IpcRequest::List { window: None, all: true }, Duration::from_secs(2)).unwrap();
        assert!(resp.ok);
        assert_eq!(resp.tabs.unwrap().len(), 0);
        server.join().unwrap();
    }
}
