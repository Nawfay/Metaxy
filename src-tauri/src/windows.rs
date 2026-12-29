//! Windows. Each window holds one folder. Opening a folder that's already open
//! focuses its window instead of opening it twice, and the set of open folders
//! is remembered so the next launch brings them all back.

use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, LogicalPosition, Manager, State, WebviewUrl, WebviewWindowBuilder, Window};

static NEXT: AtomicU64 = AtomicU64::new(1);
static GENERATION: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenFileRequest {
    pub path: String,
    pub line: Option<usize>,
    pub preview: bool,
}

#[derive(Clone, Debug, Default)]
pub struct LaunchRequest {
    pub dir: Option<String>,
    pub file: Option<OpenFileRequest>,
    pub window: Option<String>,
}

pub struct Windows {
    /// Folder each window should open once its page loads.
    pending: Mutex<HashMap<String, String>>,
    /// Specific file each window should open right after its folder loads.
    pending_file: Mutex<HashMap<String, OpenFileRequest>>,
    /// Repo root each window currently has open.
    repos: Mutex<HashMap<String, String>>,
    cli_taken: Mutex<bool>,
    /// When enabled, `⌘Q` / Quit menu requires a second press within `QUIT_CONFIRM_WINDOW_MS`.
    confirm_quit: AtomicBool,
    last_quit_press_ms: AtomicU64,
}

impl Default for Windows {
    fn default() -> Self {
        Self {
            pending: Mutex::new(HashMap::new()),
            pending_file: Mutex::new(HashMap::new()),
            repos: Mutex::new(HashMap::new()),
            cli_taken: Mutex::new(false),
            confirm_quit: AtomicBool::new(true),
            last_quit_press_ms: AtomicU64::new(0),
        }
    }
}

pub const QUIT_MENU_ID: &str = "metaxy-quit";
const QUIT_CONFIRM_WINDOW_MS: u64 = 1800;
const QUIT_DEBOUNCE_MS: u64 = 120;

#[derive(Debug, PartialEq, Eq)]
enum QuitDecision {
    Quit,
    Prompt,
    IgnoreBounce,
}

fn decide_quit(confirm: bool, visible_windows: usize, prev_ms: u64, now_ms: u64) -> QuitDecision {
    if !confirm || visible_windows == 0 {
        return QuitDecision::Quit;
    }
    if prev_ms > 0 {
        let elapsed = now_ms.saturating_sub(prev_ms);
        if elapsed < QUIT_DEBOUNCE_MS {
            return QuitDecision::IgnoreBounce;
        }
        if elapsed <= QUIT_CONFIRM_WINDOW_MS {
            return QuitDecision::Quit;
        }
    }
    QuitDecision::Prompt
}

#[tauri::command]
pub fn set_confirm_quit(state: State<'_, crate::AppState>, enabled: bool) {
    state.windows.confirm_quit.store(enabled, Ordering::SeqCst);
    if !enabled {
        state.windows.last_quit_press_ms.store(0, Ordering::SeqCst);
    }
}

#[tauri::command]
pub fn cancel_quit(state: State<'_, crate::AppState>) {
    state.windows.last_quit_press_ms.store(0, Ordering::SeqCst);
}

/// Handles the custom `Quit Metaxy` (`⌘Q`) menu item directly in Rust so it also works
/// cleanly when zero windows are open or across multiple windows.
pub fn handle_quit_menu(app: &AppHandle) {
    let state = app.state::<crate::AppState>();
    let confirm = state.windows.confirm_quit.load(Ordering::SeqCst);
    let visible: Vec<_> = app
        .webview_windows()
        .into_values()
        .filter(|w| w.is_visible().unwrap_or(false))
        .collect();
    let now = crate::terminal::now_ms().max(1);
    let prev = state.windows.last_quit_press_ms.load(Ordering::SeqCst);

    match decide_quit(confirm, visible.len(), prev, now) {
        QuitDecision::Quit => {
            state.windows.last_quit_press_ms.store(0, Ordering::SeqCst);
            app.exit(0);
        }
        QuitDecision::IgnoreBounce => {}
        QuitDecision::Prompt => {
            state.windows.last_quit_press_ms.store(now, Ordering::SeqCst);
            if let Some(focused) = visible.iter().find(|w| w.is_focused().unwrap_or(false)) {
                let _ = focused.emit("quit-confirm-prompt", QUIT_CONFIRM_WINDOW_MS);
            } else {
                for w in &visible {
                    let _ = w.emit("quit-confirm-prompt", QUIT_CONFIRM_WINDOW_MS);
                }
            }
        }
    }
}

fn session_file(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_data_dir().ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join("windows.json"))
}

/// Saves the open folders a moment later. When the app quits, windows close
/// one after another and the process exits before this fires, so the list
/// from just before quitting survives for the next launch.
fn persist_soon(app: &AppHandle) {
    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(900));
        if GENERATION.load(Ordering::SeqCst) != generation {
            return;
        }
        let state = app.state::<crate::AppState>();
        let roots: Vec<String> = {
            let Ok(map) = state.windows.repos.lock() else { return };
            let mut list: Vec<(String, String)> = map.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
            list.sort();
            list.into_iter().map(|(_, v)| v).collect()
        };
        if let Some(file) = session_file(&app) {
            let _ = std::fs::write(file, serde_json::to_string(&roots).unwrap_or_default());
        }
    });
}

pub fn create_with_file(app: &AppHandle, path: Option<String>, file: Option<OpenFileRequest>) -> Result<String, String> {
    let label = format!("w{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let state = app.state::<crate::AppState>();
    if let Some(p) = path {
        state.windows.pending.lock().map_err(|e| e.to_string())?.insert(label.clone(), p);
    }
    if let Some(f) = file {
        state.windows.pending_file.lock().map_err(|e| e.to_string())?.insert(label.clone(), f);
    }
    let mut builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title("Metaxy")
        .inner_size(1440.0, 900.0)
        .min_inner_size(900.0, 560.0);
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(LogicalPosition::new(16.0, 22.0));
    }
    // Cascade from the window you're in.
    if let Some(focused) = app.webview_windows().values().find(|w| w.is_focused().unwrap_or(false)) {
        if let (Ok(pos), Ok(scale)) = (focused.outer_position(), focused.scale_factor()) {
            let p = pos.to_logical::<f64>(scale);
            builder = builder.position(p.x + 28.0, p.y + 28.0);
        }
    }
    builder.build().map_err(|e| e.to_string())?;
    Ok(label)
}

pub fn create(app: &AppHandle, path: Option<String>) -> Result<String, String> {
    create_with_file(app, path, None)
}

/// Focuses the window that already has this folder's repo open, if any.
fn focus_existing(app: &AppHandle, path: &str) -> Option<String> {
    let Ok(info) = crate::git::repo_info(Path::new(path)) else { return None };
    let state = app.state::<crate::AppState>();
    let label = {
        let Ok(map) = state.windows.repos.lock() else { return None };
        map.iter().find(|(_, root)| **root == info.root).map(|(l, _)| l.clone())
    }?;
    let win = app.get_webview_window(&label)?;
    let _ = win.unminimize();
    let _ = win.set_focus();
    // Let it switch to the worktree that was asked for.
    let _ = app.emit_to(label.as_str(), "open-path", info.active);
    Some(label)
}

pub fn open_or_focus(app: &AppHandle, path: String) -> Result<(), String> {
    if focus_existing(app, &path).is_some() {
        return Ok(());
    }
    create(app, Some(path)).map(|_| ())
}

/// Handles a second launch from `mxy` (single-instance callback):
/// - If a file was passed with `--window <label>` (e.g. from inside a Metaxy terminal),
///   opens it directly inside that exact window without spawning a new window or stealing focus.
/// - If a file was passed from an external terminal, focuses the matching repo window (or opens one)
///   and opens that file.
/// - If a directory was passed, opens or focuses that folder's window.
pub fn handle_launch(app: &AppHandle, req: LaunchRequest) -> Result<(), String> {
    if let Some(file) = req.file {
        if let Some(ref label) = req.window {
            if app.get_webview_window(label).is_some() {
                let _ = app.emit_to(label.as_str(), "open-file", file);
                return Ok(());
            }
        }
        let parent = Path::new(&file.path)
            .parent()
            .map(|p| p.to_string_lossy().into_owned())
            .or(req.dir.clone());
        if let Some(ref dir) = parent {
            if let Some(label) = focus_existing(app, dir) {
                let _ = app.emit_to(label.as_str(), "open-file", file);
                return Ok(());
            }
            return create_with_file(app, Some(dir.clone()), Some(file)).map(|_| ());
        }
        return create_with_file(app, None, Some(file)).map(|_| ());
    }
    match req.dir {
        Some(dir) => open_or_focus(app, dir),
        None => create(app, None).map(|_| ()),
    }
}

#[tauri::command]
pub fn new_window(app: AppHandle, path: Option<String>) -> Result<(), String> {
    match path {
        Some(p) => open_or_focus(&app, p),
        None => create(&app, None).map(|_| ()),
    }
}

/// True if another window had it and was focused instead.
#[tauri::command]
pub async fn focus_window_for(app: AppHandle, window: Window, path: String) -> Result<bool, String> {
    crate::tools::blocking(move || {
        let Ok(info) = crate::git::repo_info(Path::new(&path)) else { return Ok(false) };
        let state = app.state::<crate::AppState>();
        let other = {
            let map = state.windows.repos.lock().map_err(|e| e.to_string())?;
            map.iter().any(|(l, root)| *root == info.root && l != window.label())
        };
        Ok(other && focus_existing(&app, &path).is_some())
    })
    .await
}

#[tauri::command]
pub fn register_repo(app: AppHandle, window: Window, root: Option<String>, state: State<'_, crate::AppState>) -> Result<(), String> {
    {
        let mut map = state.windows.repos.lock().map_err(|e| e.to_string())?;
        match root {
            Some(r) => map.insert(window.label().to_string(), r),
            None => map.remove(window.label()),
        };
    }
    persist_soon(&app);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Startup {
    /// Folder this window should open right away.
    path: Option<String>,
    /// Folders from last time to reopen (only for the first window of a launch).
    restore: Vec<String>,
    /// Specific file to open right after the folder loads.
    open_file: Option<OpenFileRequest>,
}

#[tauri::command]
pub fn startup(app: AppHandle, window: Window, state: State<'_, crate::AppState>) -> Result<Startup, String> {
    // Reap any terminals owned by this window in case the webview reloaded (e.g. ⌘R in dev).
    state.terminals.kill_owned_by(window.label());
    let pending_path = state.windows.pending.lock().map_err(|e| e.to_string())?.remove(window.label());
    let pending_file = state.windows.pending_file.lock().map_err(|e| e.to_string())?.remove(window.label());
    if pending_path.is_some() || pending_file.is_some() {
        return Ok(Startup { path: pending_path, restore: vec![], open_file: pending_file });
    }
    let mut taken = state.windows.cli_taken.lock().map_err(|e| e.to_string())?;
    if window.label() != "main" || *taken {
        return Ok(Startup { path: None, restore: vec![], open_file: None });
    }
    *taken = true;
    let argv: Vec<String> = std::env::args().collect();
    let cwd = std::env::current_dir().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    let mut req = launch_from_args(&argv, &cwd);
    if req.dir.is_none() && req.file.is_none() {
        if let Ok(raw) = std::env::var("METAXY_PATH") {
            req = launch_from_args(&["metaxy".into(), raw], &cwd);
        }
    }
    if req.dir.is_some() || req.file.is_some() {
        return Ok(Startup { path: req.dir, restore: vec![], open_file: req.file });
    }
    let restore = session_file(&app)
        .and_then(|f| std::fs::read_to_string(f).ok())
        .and_then(|t| serde_json::from_str::<Vec<String>>(&t).ok())
        .unwrap_or_default()
        .into_iter()
        .filter(|p| Path::new(p).is_dir())
        .collect();
    Ok(Startup { path: None, restore, open_file: None })
}

/// A window closed: end its terminals, stop its watcher, forget its folder.
pub fn closed(app: &AppHandle, label: &str) {
    let state = app.state::<crate::AppState>();
    state.terminals.kill_owned_by(label);
    state.watchers.drop_for(label);
    let removed = state.windows.repos.lock().map(|mut m| m.remove(label).is_some()).unwrap_or(false);
    if removed {
        persist_soon(app);
    }
}

/// Splits an optional `:line` suffix (e.g. `src/App.tsx:42`) when the whole string isn't a real file.
fn split_path_and_line(raw: &str) -> (&str, Option<usize>) {
    if Path::new(raw).exists() {
        return (raw, None);
    }
    if let Some((base, tail)) = raw.rsplit_once(':') {
        if let Ok(line) = tail.parse::<usize>() {
            if line > 0 && !base.is_empty() {
                return (base, Some(line));
            }
        }
    }
    (raw, None)
}

/// Parses CLI arguments handed to `mxy` (`mxy .`, `mxy file.ts:42`, `mxy -p preview.html`, `--window w1`).
pub fn launch_from_args(argv: &[String], cwd: &str) -> LaunchRequest {
    let mut preview = false;
    let mut window: Option<String> = None;
    let mut target_arg: Option<String> = None;

    let mut i = 1;
    while i < argv.len() {
        match argv[i].as_str() {
            "-p" | "--preview" => preview = true,
            "--window" | "-w" => {
                if let Some(val) = argv.get(i + 1) {
                    if !val.is_empty() {
                        window = Some(val.clone());
                    }
                    i += 1;
                }
            }
            s if s.starts_with("--window=") => {
                let val = s.trim_start_matches("--window=");
                if !val.is_empty() {
                    window = Some(val.to_string());
                }
            }
            s if s.starts_with('-') => {}
            s => {
                if target_arg.is_none() {
                    target_arg = Some(s.to_string());
                }
            }
        }
        i += 1;
    }

    let Some(raw) = target_arg else {
        return LaunchRequest { dir: None, file: None, window };
    };
    let (base, line) = split_path_and_line(&raw);
    let p = Path::new(base);
    let full = if p.is_absolute() { p.to_path_buf() } else { Path::new(cwd).join(p) };
    let canon = std::fs::canonicalize(&full).unwrap_or(full);

    if canon.is_file() {
        let dir = canon.parent().map(|d| d.to_string_lossy().into_owned());
        let file = OpenFileRequest {
            path: canon.to_string_lossy().into_owned(),
            line,
            preview,
        };
        return LaunchRequest { dir, file: Some(file), window };
    }
    if canon.is_dir() {
        return LaunchRequest {
            dir: Some(canon.to_string_lossy().into_owned()),
            file: None,
            window,
        };
    }
    LaunchRequest { dir: None, file: None, window }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliStatus {
    pub installed: bool,
    pub path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmResult {
    pub confirmed: bool,
    pub suppress: bool,
}

/// Shows a native macOS `NSAlert` via `runModal()` (avoiding `rfd`'s sheet deadlock),
/// with an optional native "Don't ask again" checkbox when `suppress_label` is non-empty.
/// Guarded so concurrent callers (e.g. rapid ⌘W) can never stack modal alerts.
#[tauri::command]
pub async fn confirm_with_suppress(
    app: AppHandle,
    title: String,
    message: String,
    ok_label: String,
    cancel_label: String,
    suppress_label: String,
) -> Result<ConfirmResult, String> {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSAlert, NSAlertFirstButtonReturn, NSAlertStyle, NSControlStateValueOn};
        use objc2_foundation::{MainThreadMarker, NSString};
        use std::sync::atomic::{AtomicBool, Ordering};

        static ALERT_OPEN: AtomicBool = AtomicBool::new(false);
        struct AlertGuard;
        impl Drop for AlertGuard {
            fn drop(&mut self) {
                ALERT_OPEN.store(false, Ordering::SeqCst);
            }
        }

        if ALERT_OPEN.swap(true, Ordering::SeqCst) {
            return Ok(ConfirmResult { confirmed: false, suppress: false });
        }
        let guard = AlertGuard;

        let (tx, rx) = std::sync::mpsc::channel::<ConfirmResult>();
        let dispatched = app.run_on_main_thread(move || {
            let _guard = guard;
            let Some(mtm) = MainThreadMarker::new() else {
                let _ = tx.send(ConfirmResult { confirmed: false, suppress: false });
                return;
            };
            let alert = NSAlert::new(mtm);
            alert.setAlertStyle(NSAlertStyle::Warning);
            alert.setMessageText(&NSString::from_str(&title));
            alert.setInformativeText(&NSString::from_str(&message));
            alert.addButtonWithTitle(&NSString::from_str(&ok_label));
            alert.addButtonWithTitle(&NSString::from_str(&cancel_label));
            let show_suppress = !suppress_label.is_empty();
            if show_suppress {
                alert.setShowsSuppressionButton(true);
                if let Some(btn) = alert.suppressionButton() {
                    btn.setTitle(&NSString::from_str(&suppress_label));
                }
            }
            let response = alert.runModal();
            let confirmed = response == NSAlertFirstButtonReturn;
            let suppress = show_suppress
                && alert
                    .suppressionButton()
                    .map(|b| b.state() == NSControlStateValueOn)
                    .unwrap_or(false);
            let _ = tx.send(ConfirmResult { confirmed, suppress });
        });
        if let Err(e) = dispatched {
            return Err(e.to_string());
        }

        crate::tools::blocking(move || rx.recv().map_err(|e| e.to_string())).await
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, title, message, ok_label, cancel_label, suppress_label);
        Ok(ConfirmResult { confirmed: true, suppress: false })
    }
}

/// Forwards standard Cocoa editing selectors (`copy:`, `cut:`, `paste:`, `selectAll:`)
/// to the macOS First Responder when a native panel/sheet (e.g. NSOpenPanel) has focus.
#[tauri::command]
pub fn native_edit_action(app: AppHandle, action: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use objc2::sel;
        use objc2_app_kit::NSApplication;
        use objc2_foundation::MainThreadMarker;

        let selector = match action.as_str() {
            "copy" => sel!(copy:),
            "cut" => sel!(cut:),
            "paste" => sel!(paste:),
            "selectAll" => sel!(selectAll:),
            _ => return Ok(()),
        };
        let _ = app.run_on_main_thread(move || {
            if let Some(mtm) = MainThreadMarker::new() {
                let ns_app = NSApplication::sharedApplication(mtm);
                unsafe {
                    ns_app.sendAction_to_from(selector, None, None);
                }
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, action);
    }
    Ok(())
}

fn mxy_link_path() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME").ok_or("HOME not set")?;
    Ok(PathBuf::from(home).join(".local/bin/mxy"))
}

#[tauri::command]
pub fn cli_status() -> Result<CliStatus, String> {
    let path = mxy_link_path()?;
    Ok(CliStatus { installed: path.exists(), path: path.to_string_lossy().into_owned() })
}

/// Silently refreshes `~/.local/bin/mxy` on app launch if the user already installed it,
/// so updates automatically pick up new CLI commands without manual reinstall.
pub fn refresh_installed_cli() {
    let Ok(dest) = mxy_link_path() else { return };
    if let Ok(existing) = std::fs::read_to_string(&dest) {
        if existing.contains("# Metaxy CLI launcher") {
            let _ = install_cli();
        }
    }
}

/// Installs the `mxy` shell launcher at `~/.local/bin/mxy` pointing to this Metaxy binary.
#[tauri::command]
pub fn install_cli() -> Result<String, String> {
    let dest = mxy_link_path()?;
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe_str = exe.to_string_lossy().replace('\'', "'\\''");
    let script = format!(
        "#!/bin/sh\n\
         # Metaxy CLI launcher\n\
         #   mxy [folder]                        open or focus a folder\n\
         #   mxy <file[:line]>                   open a file in the current Metaxy window\n\
         #   mxy -p <file>                       open a file directly in rendered preview mode\n\
         #   mxy tabs [--all] [--json]           list open terminal tabs\n\
         #   mxy read <tab> [-n 60]              read rendered output from another tab\n\
         #   mxy send <tab> [--wait] <message>   send a message to another tab\n\
         #   mxy wait <tab> [--idle 4]           wait for a tab to finish and print its output\n\
         BIN=\"\"\n\
         if [ -n \"$METAXY_BIN\" ] && [ -x \"$METAXY_BIN\" ]; then\n\
           BIN=\"$METAXY_BIN\"\n\
         else\n\
           for candidate in \\\n\
             \"/Applications/Metaxy.app/Contents/MacOS/Metaxy\" \\\n\
             \"$HOME/Applications/Metaxy.app/Contents/MacOS/Metaxy\" \\\n\
             '{exe_str}'; do\n\
             if [ -x \"$candidate\" ]; then\n\
               BIN=\"$candidate\"\n\
               break\n\
             fi\n\
           done\n\
         fi\n\
         if [ -z \"$BIN\" ]; then\n\
           echo \"mxy: Metaxy binary not found\" >&2\n\
           exit 1\n\
         fi\n\
         case \"$1\" in\n\
           tabs|ls|sessions|read|peek|send|wait|help)\n\
             exec \"$BIN\" --ctl \"$@\"\n\
             ;;\n\
         esac\n\
         PREVIEW=\"\"\n\
         WIN=\"\"\n\
         TARGET=\"\"\n\
         while [ \"$#\" -gt 0 ]; do\n\
           case \"$1\" in\n\
             -h|--help|-help)\n\
               echo \"Usage: mxy [options] [folder | file[:line]]\"\n\
               echo \"  -p, --preview        open HTML/Markdown/SVG files in rendered preview\"\n\
               echo \"  -w, --window <id>    target a specific Metaxy window (defaults to \\$METAXY_WINDOW for files)\"\n\
               echo \"\"\n\
               echo \"Session commands (talk between terminal tabs):\"\n\
               echo \"  mxy tabs [--all] [--json]               list open terminal tabs\"\n\
               echo \"  mxy read <target> [-n 60]               read rendered screen output from a tab\"\n\
               echo \"  mxy send <target> [--wait] <message>    send a message to another tab\"\n\
               echo \"  mxy wait <target> [--idle 4]            wait for a tab to finish and print output\"\n\
               exit 0\n\
               ;;\n\
             -p|--preview)\n\
               PREVIEW=\"--preview\"\n\
               ;;\n\
             -w|--window)\n\
               if [ \"$#\" -lt 2 ]; then\n\
                 echo \"mxy: $1 requires a window id\" >&2\n\
                 exit 2\n\
               fi\n\
               shift\n\
               WIN=\"$1\"\n\
               ;;\n\
             --window=*)\n\
               WIN=\"${{1#--window=}}\"\n\
               ;;\n\
             *)\n\
               if [ -z \"$TARGET\" ]; then TARGET=\"$1\"; fi\n\
               ;;\n\
           esac\n\
           shift\n\
         done\n\
         if [ -z \"$TARGET\" ]; then\n\
           nohup \"$BIN\" >/dev/null 2>&1 &\n\
           exit 0\n\
         fi\n\
         LINE=\"\"\n\
         BASE=\"$TARGET\"\n\
         if [ ! -e \"$BASE\" ]; then\n\
           MAYBE_LINE=\"${{BASE##*:}}\"\n\
           MAYBE_BASE=\"${{BASE%:*}}\"\n\
           case \"$MAYBE_LINE\" in\n\
             ''|*[!0-9]*) ;;\n\
             *) if [ -f \"$MAYBE_BASE\" ]; then BASE=\"$MAYBE_BASE\"; LINE=\":$MAYBE_LINE\"; fi ;;\n\
           esac\n\
         fi\n\
         IS_FILE=0\n\
         if [ -d \"$BASE\" ]; then\n\
           TARGET=\"$(cd \"$BASE\" && pwd)\"\n\
         elif [ -f \"$BASE\" ]; then\n\
           IS_FILE=1\n\
           TARGET=\"$(cd \"$(dirname \"$BASE\")\" && pwd)/$(basename \"$BASE\")$LINE\"\n\
         else\n\
           echo \"mxy: '$TARGET' is not a file, folder, or command (try 'mxy --help')\" >&2\n\
           exit 1\n\
         fi\n\
         if [ -z \"$WIN\" ] && [ \"$IS_FILE\" -eq 1 ] && [ -n \"$METAXY_WINDOW\" ]; then\n\
           WIN=\"$METAXY_WINDOW\"\n\
         fi\n\
         set --\n\
         if [ -n \"$PREVIEW\" ]; then set -- \"$@\" \"$PREVIEW\"; fi\n\
         if [ -n \"$WIN\" ]; then set -- \"$@\" --window \"$WIN\"; fi\n\
         set -- \"$@\" \"$TARGET\"\n\
         nohup \"$BIN\" \"$@\" >/dev/null 2>&1 &\n"
    );
    std::fs::write(&dest, script).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
    }
    Ok(dest.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_file_line_preview_and_window() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("demo.html");
        std::fs::write(&file, "<h1>hi</h1>").unwrap();
        let cwd = dir.path().to_string_lossy().into_owned();

        let req = launch_from_args(
            &["mxy".into(), "-p".into(), "--window".into(), "w2".into(), "demo.html:12".into()],
            &cwd,
        );
        assert_eq!(req.window.as_deref(), Some("w2"));
        let f = req.file.expect("file request");
        assert!(f.preview);
        assert_eq!(f.line, Some(12));
        assert!(f.path.ends_with("demo.html"));
    }

    #[test]
    fn parses_directory_target() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().to_string_lossy().into_owned();
        let req = launch_from_args(&["mxy".into(), ".".into()], &cwd);
        assert!(req.file.is_none());
        assert!(req.dir.is_some());
    }

    #[test]
    fn quit_confirm_state_machine() {
        // Disabled or no visible windows -> quit immediately.
        assert_eq!(decide_quit(false, 2, 0, 1000), QuitDecision::Quit);
        assert_eq!(decide_quit(true, 0, 0, 1000), QuitDecision::Quit);
        // First press arms prompt; rapid bounce is ignored; second press in window quits; expired press re-prompts.
        assert_eq!(decide_quit(true, 1, 0, 1000), QuitDecision::Prompt);
        assert_eq!(decide_quit(true, 1, 1000, 1050), QuitDecision::IgnoreBounce);
        assert_eq!(decide_quit(true, 1, 1000, 1500), QuitDecision::Quit);
        assert_eq!(decide_quit(true, 1, 1000, 2800), QuitDecision::Quit);
        assert_eq!(decide_quit(true, 1, 1000, 2801), QuitDecision::Prompt);
    }
}
