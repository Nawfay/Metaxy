//! Watches every worktree plus the shared .git directory. File edits go out as
//! `fs-changed`; anything git-related (commits, checkouts, index updates from
//! any worktree, including ones made by other programs) goes out as `git-changed`.

use notify::{EventKind, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::BTreeSet;
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc;
use std::time::Duration;
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, State, Window};

const SKIP_DIRS: &[&str] = &["node_modules", ".git", "target", ".next", ".turbo", "__pycache__", ".venv", ".godot"];
const GIT_NOISE: &[&str] = &["objects", "logs", "metaxy", "lfs", "hooks", "FETCH_HEAD"];

#[derive(Clone, Serialize)]
struct FsChanged {
    paths: Vec<String>,
}

fn canonical(p: &str) -> PathBuf {
    std::fs::canonicalize(p).unwrap_or_else(|_| PathBuf::from(p))
}

fn in_skipped_dir(rel: &Path) -> bool {
    rel.components().any(|c| matches!(c, Component::Normal(n) if SKIP_DIRS.contains(&n.to_string_lossy().as_ref())))
}

/// One watcher per window; dropping a watcher ends its thread.
#[derive(Default)]
pub struct Watchers(Mutex<HashMap<String, notify::RecommendedWatcher>>);

impl Watchers {
    pub fn drop_for(&self, label: &str) {
        if let Ok(mut map) = self.0.lock() {
            map.remove(label);
        }
    }
}

#[tauri::command]
pub fn watch(
    app: AppHandle,
    window: Window,
    state: State<'_, crate::AppState>,
    roots: Vec<String>,
    git_dir: Option<String>,
) -> Result<(), String> {
    let label = window.label().to_string();
    state.watchers.drop_for(&label);
    if roots.is_empty() {
        return Ok(());
    }

    let roots: Vec<PathBuf> = roots.iter().map(|r| canonical(r)).collect();
    let git_dir = git_dir.map(|g| canonical(&g));
    let (tx, rx) = mpsc::channel::<notify::Result<notify::Event>>();
    let mut watcher = notify::recommended_watcher(tx).map_err(|e| e.to_string())?;
    for root in &roots {
        watcher.watch(root, RecursiveMode::Recursive).map_err(|e| e.to_string())?;
    }
    if let Some(g) = &git_dir {
        if !roots.iter().any(|r| g.starts_with(r)) {
            watcher.watch(g, RecursiveMode::Recursive).map_err(|e| e.to_string())?;
        }
    }

    let target = label.clone();
    std::thread::spawn(move || {
        let classify = |p: &Path| -> Option<bool> {
            // Some(true) = git change, Some(false) = file change, None = ignore
            if let Some(g) = &git_dir {
                if let Ok(rel) = p.strip_prefix(g) {
                    let first = rel.components().next().map(|c| c.as_os_str().to_string_lossy().into_owned());
                    if first.as_deref().is_some_and(|f| GIT_NOISE.contains(&f)) {
                        return None;
                    }
                    let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                    return (!name.ends_with(".lock")).then_some(true);
                }
            }
            let root = roots.iter().filter(|r| p.starts_with(r)).max_by_key(|r| r.as_os_str().len())?;
            let rel = p.strip_prefix(root).ok()?;
            if in_skipped_dir(rel) || p.file_name().is_some_and(|n| n == ".DS_Store") {
                return None;
            }
            Some(false)
        };

        loop {
            let Ok(first) = rx.recv() else { return };
            let mut files = BTreeSet::new();
            let mut git = false;
            let mut take = |res: notify::Result<notify::Event>| {
                let Ok(ev) = res else { return };
                if matches!(ev.kind, EventKind::Access(_)) {
                    return;
                }
                for p in ev.paths {
                    match classify(&p) {
                        Some(true) => git = true,
                        Some(false) => {
                            files.insert(p.to_string_lossy().into_owned());
                        }
                        None => {}
                    }
                }
            };
            take(first);
            // Let bursts settle (a branch switch touches hundreds of files at once).
            while let Ok(more) = rx.recv_timeout(Duration::from_millis(120)) {
                take(more);
            }
            if !files.is_empty() {
                let _ = app.emit_to(target.as_str(), "fs-changed", FsChanged { paths: files.into_iter().collect() });
            }
            if git {
                let _ = app.emit_to(target.as_str(), "git-changed", ());
            }
        }
    });

    state.watchers.0.lock().map_err(|e| e.to_string())?.insert(label, watcher);
    Ok(())
}
