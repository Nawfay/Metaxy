use crate::tools::blocking;
use ignore::WalkBuilder;
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::{AppHandle, Manager};

const MAX_TEXT: u64 = 8 * 1024 * 1024;
const MAX_FILES: usize = 60_000;

/// Noise that never belongs in the tree, even when not gitignored.
pub fn is_noise(name: &str) -> bool {
    matches!(name, ".git" | ".DS_Store")
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    name: String,
    path: String,
    dir: bool,
    ignored: bool,
}

/// One directory level. Gitignored entries are kept but flagged so the tree can dim them.
#[tauri::command]
pub async fn list_dir(dir: String) -> Result<Vec<Entry>, String> {
    blocking(move || {
        let base = PathBuf::from(&dir);
        let visible: HashSet<PathBuf> = WalkBuilder::new(&base)
            .max_depth(Some(1))
            .hidden(false)
            .parents(true)
            .require_git(false)
            .build()
            .flatten()
            .map(|e| e.into_path())
            .collect();
        let mut out = Vec::new();
        for entry in fs::read_dir(&base).map_err(|e| e.to_string())?.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if is_noise(&name) {
                continue;
            }
            let path = entry.path();
            let dir = match entry.file_type() {
                Ok(ft) if ft.is_symlink() => fs::metadata(&path).map(|m| m.is_dir()).unwrap_or(false),
                Ok(ft) => ft.is_dir(),
                Err(_) => false,
            };
            out.push(Entry {
                ignored: !visible.contains(&path),
                path: path.to_string_lossy().into_owned(),
                name,
                dir,
            });
        }
        out.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
        Ok(out)
    })
    .await
}

/// Every non-ignored file under root, relative, for quick open.
#[tauri::command]
pub async fn list_files(root: String) -> Result<Vec<String>, String> {
    blocking(move || {
        let base = PathBuf::from(&root);
        let mut out = Vec::new();
        let walker = WalkBuilder::new(&base)
            .hidden(false)
            .require_git(false)
            .filter_entry(|e| !is_noise(&e.file_name().to_string_lossy()))
            .build();
        for entry in walker.flatten() {
            if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
                continue;
            }
            if let Ok(rel) = entry.path().strip_prefix(&base) {
                out.push(rel.to_string_lossy().into_owned());
            }
            if out.len() >= MAX_FILES {
                break;
            }
        }
        out.sort();
        Ok(out)
    })
    .await
}

#[tauri::command]
pub async fn read_text(path: String) -> Result<String, String> {
    blocking(move || {
        let meta = fs::metadata(&path).map_err(|e| e.to_string())?;
        if meta.len() > MAX_TEXT {
            return Err("too large to open".into());
        }
        let bytes = fs::read(&path).map_err(|e| e.to_string())?;
        if bytes.iter().take(8000).any(|&b| b == 0) {
            return Err("binary file".into());
        }
        String::from_utf8(bytes).map_err(|_| "binary file".into())
    })
    .await
}

#[tauri::command]
pub async fn write_text(path: String, content: String) -> Result<(), String> {
    blocking(move || fs::write(&path, content).map_err(|e| e.to_string())).await
}

#[tauri::command]
pub fn path_exists(path: String) -> bool {
    Path::new(&path).exists()
}

/// Resolves a path printed in terminal output against the tab's folder.
#[tauri::command]
pub async fn resolve_path(cwd: String, candidate: String) -> Result<Option<String>, String> {
    blocking(move || {
        let expanded = match candidate.strip_prefix("~/") {
            Some(rest) => match std::env::var_os("HOME") {
                Some(h) => PathBuf::from(h).join(rest),
                None => return Ok(None),
            },
            None => PathBuf::from(&candidate),
        };
        let full = if expanded.is_absolute() { expanded } else { Path::new(&cwd).join(expanded) };
        Ok(full.is_file().then(|| fs::canonicalize(&full).unwrap_or(full).to_string_lossy().into_owned()))
    })
    .await
}

#[tauri::command]
pub fn create_file(path: String) -> Result<(), String> {
    let p = Path::new(&path);
    if p.exists() {
        return Err("already exists".into());
    }
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(p, "").map_err(|e| e.to_string())
}

#[tauri::command]
pub fn create_dir(path: String) -> Result<(), String> {
    if Path::new(&path).exists() {
        return Err("already exists".into());
    }
    fs::create_dir_all(&path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn rename_path(from: String, to: String) -> Result<(), String> {
    if Path::new(&to).exists() {
        return Err("a file with that name already exists".into());
    }
    if let Some(parent) = Path::new(&to).parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::rename(&from, &to).map_err(|e| e.to_string())
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    for entry in fs::read_dir(src).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        let ft = entry.file_type().map_err(|e| e.to_string())?;
        if ft.is_dir() {
            copy_dir_recursive(&from, &to)?;
        } else {
            fs::copy(&from, &to).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// Duplicates a file or folder right beside it (`foo copy.ext`, `foo copy 2.ext`, ...).
#[tauri::command]
pub async fn duplicate_path(path: String) -> Result<String, String> {
    blocking(move || {
        let src = PathBuf::from(&path);
        if !src.exists() {
            return Err("file not found".into());
        }
        let parent = src.parent().ok_or("cannot duplicate root")?;
        let is_dir = src.is_dir();
        let name = src.file_name().ok_or("invalid path")?.to_string_lossy().into_owned();
        let (stem, ext) = if !is_dir {
            match name.rfind('.') {
                Some(i) if i > 0 => (name[..i].to_string(), name[i..].to_string()),
                _ => (name.clone(), String::new()),
            }
        } else {
            (name.clone(), String::new())
        };

        let mut dest = parent.join(format!("{stem} copy{ext}"));
        let mut n = 2u32;
        while dest.exists() {
            dest = parent.join(format!("{stem} copy {n}{ext}"));
            n += 1;
        }
        if is_dir {
            copy_dir_recursive(&src, &dest)?;
        } else {
            fs::copy(&src, &dest).map_err(|e| e.to_string())?;
        }
        Ok(dest.to_string_lossy().into_owned())
    })
    .await
}

/// Moves to the macOS Trash so deletes are recoverable.
#[tauri::command]
pub fn trash_path(path: String) -> Result<(), String> {
    let out = Command::new("/usr/bin/trash").arg(&path).output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

#[tauri::command]
pub fn reveal(path: String) -> Result<(), String> {
    Command::new("open").args(["-R", &path]).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn open_external(target: String) -> Result<(), String> {
    Command::new("open").arg(&target).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn copy_text(text: String) -> Result<(), String> {
    use std::io::Write;
    let mut child = Command::new("pbcopy")
        .stdin(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    child.stdin.take().ok_or("no stdin")?.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    child.wait().map_err(|e| e.to_string())?;
    Ok(())
}

fn notes_file(app: &AppHandle, key: &str) -> Result<PathBuf, String> {
    let safe: String = key
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect();
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("notes");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(format!("{safe}.json")))
}

/// Notes live in app data, keyed by repo, so they never end up in a commit.
#[tauri::command]
pub fn notes_load(app: AppHandle, key: String) -> Result<String, String> {
    let file = notes_file(&app, &key)?;
    Ok(fs::read_to_string(file).unwrap_or_else(|_| "[]".into()))
}

#[tauri::command]
pub fn notes_save(app: AppHandle, key: String, data: String) -> Result<(), String> {
    let file = notes_file(&app, &key)?;
    let tmp = file.with_extension("json.tmp");
    fs::write(&tmp, data).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &file).map_err(|e| e.to_string())
}
