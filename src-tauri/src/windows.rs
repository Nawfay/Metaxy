//! Windows. Each window holds one folder. Opening a folder that's already open
//! focuses its window instead of opening it twice, and the set of open folders
//! is remembered so the next launch brings them all back.

use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, LogicalPosition, Manager, State, WebviewUrl, WebviewWindowBuilder, Window};

static NEXT: AtomicU64 = AtomicU64::new(1);
static GENERATION: AtomicU64 = AtomicU64::new(0);

#[derive(Default)]
pub struct Windows {
    /// Folder each window should open once its page loads.
    pending: Mutex<HashMap<String, String>>,
    /// Repo root each window currently has open.
    repos: Mutex<HashMap<String, String>>,
    cli_taken: Mutex<bool>,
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

pub fn create(app: &AppHandle, path: Option<String>) -> Result<String, String> {
    let label = format!("w{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let state = app.state::<crate::AppState>();
    if let Some(p) = path {
        state.windows.pending.lock().map_err(|e| e.to_string())?.insert(label.clone(), p);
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

/// Focuses the window that already has this folder's repo open, if any.
fn focus_existing(app: &AppHandle, path: &str) -> bool {
    let Ok(info) = crate::git::repo_info(Path::new(path)) else { return false };
    let state = app.state::<crate::AppState>();
    let label = {
        let Ok(map) = state.windows.repos.lock() else { return false };
        map.iter().find(|(_, root)| **root == info.root).map(|(l, _)| l.clone())
    };
    let Some(label) = label else { return false };
    let Some(win) = app.get_webview_window(&label) else { return false };
    let _ = win.unminimize();
    let _ = win.set_focus();
    // Let it switch to the worktree that was asked for.
    let _ = app.emit_to(label.as_str(), "open-path", info.active);
    true
}

pub fn open_or_focus(app: &AppHandle, path: String) -> Result<(), String> {
    if focus_existing(app, &path) {
        return Ok(());
    }
    create(app, Some(path)).map(|_| ())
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
        Ok(other && focus_existing(&app, &path))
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
}

#[tauri::command]
pub fn startup(app: AppHandle, window: Window, state: State<'_, crate::AppState>) -> Result<Startup, String> {
    if let Some(p) = state.windows.pending.lock().map_err(|e| e.to_string())?.remove(window.label()) {
        return Ok(Startup { path: Some(p), restore: vec![] });
    }
    let mut taken = state.windows.cli_taken.lock().map_err(|e| e.to_string())?;
    if window.label() != "main" || *taken {
        return Ok(Startup { path: None, restore: vec![] });
    }
    *taken = true;
    let from_args = std::env::args().skip(1).find(|a| !a.starts_with('-'));
    let cli = from_args
        .or_else(|| std::env::var("METAXY_PATH").ok())
        .and_then(|raw| {
            let p = Path::new(&raw);
            let target = if p.is_file() { p.parent()? } else { p };
            target.is_dir().then(|| std::fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf()).to_string_lossy().into_owned())
        });
    if cli.is_some() {
        return Ok(Startup { path: cli, restore: vec![] });
    }
    let restore = session_file(&app)
        .and_then(|f| std::fs::read_to_string(f).ok())
        .and_then(|t| serde_json::from_str::<Vec<String>>(&t).ok())
        .unwrap_or_default()
        .into_iter()
        .filter(|p| Path::new(p).is_dir())
        .collect();
    Ok(Startup { path: None, restore })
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

/// A path handed to a second launch (`mxy some/dir` or `mxy file.ts`), resolved against its cwd.
pub fn path_from_args(argv: &[String], cwd: &str) -> Option<String> {
    let arg = argv.iter().skip(1).find(|a| !a.starts_with('-'))?;
    let p = Path::new(arg);
    let full = if p.is_absolute() { p.to_path_buf() } else { Path::new(cwd).join(p) };
    let dir = if full.is_file() { full.parent()?.to_path_buf() } else { full };
    dir.is_dir()
        .then(|| std::fs::canonicalize(&dir).unwrap_or(dir).to_string_lossy().into_owned())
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

/// Shows a native macOS `NSAlert` with a native "Don't ask again" checkbox (`showsSuppressionButton`).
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

        let (tx, rx) = std::sync::mpsc::channel::<ConfirmResult>();
        app.run_on_main_thread(move || {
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
            alert.setShowsSuppressionButton(true);
            if let Some(btn) = alert.suppressionButton() {
                btn.setTitle(&NSString::from_str(&suppress_label));
            }
            let response = alert.runModal();
            let confirmed = response == NSAlertFirstButtonReturn;
            let suppress = alert
                .suppressionButton()
                .map(|b| b.state() == NSControlStateValueOn)
                .unwrap_or(false);
            let _ = tx.send(ConfirmResult { confirmed, suppress });
        })
        .map_err(|e| e.to_string())?;

        return crate::tools::blocking(move || rx.recv().map_err(|e| e.to_string())).await;
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, title, message, ok_label, cancel_label, suppress_label);
        Ok(ConfirmResult { confirmed: true, suppress: false })
    }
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
         # Metaxy CLI launcher — open folders with `mxy .` or `mxy path/to/folder`\n\
         BIN=\"\"\n\
         for candidate in \\\n\
           \"/Applications/Metaxy.app/Contents/MacOS/Metaxy\" \\\n\
           \"$HOME/Applications/Metaxy.app/Contents/MacOS/Metaxy\" \\\n\
           '{exe_str}'; do\n\
           if [ -x \"$candidate\" ]; then\n\
             BIN=\"$candidate\"\n\
             break\n\
           fi\n\
         done\n\
         if [ -z \"$BIN\" ]; then\n\
           echo \"mxy: Metaxy binary not found\" >&2\n\
           exit 1\n\
         fi\n\
         if [ \"$#\" -eq 0 ]; then\n\
           nohup \"$BIN\" >/dev/null 2>&1 &\n\
           exit 0\n\
         fi\n\
         TARGET=\"$1\"\n\
         if [ -d \"$TARGET\" ]; then\n\
           TARGET=\"$(cd \"$TARGET\" && pwd)\"\n\
         elif [ -f \"$TARGET\" ]; then\n\
           TARGET=\"$(cd \"$(dirname \"$TARGET\")\" && pwd)/$(basename \"$TARGET\")\"\n\
         fi\n\
         nohup \"$BIN\" \"$TARGET\" >/dev/null 2>&1 &\n"
    );
    std::fs::write(&dest, script).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
    }
    Ok(dest.to_string_lossy().into_owned())
}
