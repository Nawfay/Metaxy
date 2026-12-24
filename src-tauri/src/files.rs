use crate::tools::{self, blocking};
use ignore::WalkBuilder;
use serde::Serialize;
use std::collections::hash_map::DefaultHasher;
use std::collections::HashSet;
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::UNIX_EPOCH;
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
        out.sort_by_cached_key(|e| (!e.dir, e.name.to_lowercase()));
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

/// Copies one or more external files/folders into `dest_dir` (auto-disambiguating collisions).
#[tauri::command]
pub async fn copy_into(sources: Vec<String>, dest_dir: String) -> Result<Vec<String>, String> {
    blocking(move || {
        let target_dir = PathBuf::from(&dest_dir);
        if !target_dir.is_dir() {
            return Err("destination folder doesn't exist".into());
        }
        let target_canon = fs::canonicalize(&target_dir).unwrap_or_else(|_| target_dir.clone());
        let mut created = Vec::new();

        for raw in sources {
            let src = PathBuf::from(&raw);
            if !src.exists() {
                continue;
            }
            let src_canon = fs::canonicalize(&src).unwrap_or_else(|_| src.clone());
            let is_dir = src.is_dir();
            if is_dir && (target_canon == src_canon || target_canon.starts_with(&src_canon)) {
                return Err("can't copy a folder into itself".into());
            }
            let Some(name) = src.file_name().map(|n| n.to_string_lossy().into_owned()) else {
                continue;
            };
            let mut dest = target_dir.join(&name);
            if dest.exists() {
                let (stem, ext) = if !is_dir {
                    match name.rfind('.') {
                        Some(i) if i > 0 => (name[..i].to_string(), name[i..].to_string()),
                        _ => (name.clone(), String::new()),
                    }
                } else {
                    (name.clone(), String::new())
                };
                let mut n = 2u32;
                dest = target_dir.join(format!("{stem} copy{ext}"));
                while dest.exists() {
                    dest = target_dir.join(format!("{stem} copy {n}{ext}"));
                    n += 1;
                }
            }
            if is_dir {
                copy_dir_recursive(&src, &dest)?;
            } else {
                fs::copy(&src, &dest).map_err(|e| e.to_string())?;
            }
            created.push(dest.to_string_lossy().into_owned());
        }
        Ok(created)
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

fn spawn_and_reap_open(args: &[&str]) -> Result<(), String> {
    let mut child = Command::new("open").args(args).spawn().map_err(|e| e.to_string())?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[tauri::command]
pub fn reveal(path: String) -> Result<(), String> {
    spawn_and_reap_open(&["-R", &path])
}

#[tauri::command]
pub fn open_external(target: String) -> Result<(), String> {
    spawn_and_reap_open(&[&target])
}

/// Generates (and caches) a PNG poster thumbnail for a video using macOS QuickLook (`qlmanage`)
/// with an `ffmpeg` fallback for codecs QuickLook doesn't support (e.g. WebM, MKV, OpenCV mp4v).
#[tauri::command]
pub async fn video_thumbnail(path: String) -> Result<Option<String>, String> {
    blocking(move || {
        let src = PathBuf::from(&path);
        let Ok(meta) = fs::metadata(&src) else {
            return Ok(None);
        };
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);

        let mut hasher = DefaultHasher::new();
        path.hash(&mut hasher);
        meta.len().hash(&mut hasher);
        mtime.hash(&mut hasher);
        let key = format!("{:016x}", hasher.finish());

        let cache_dir = std::env::temp_dir().join("metaxy-thumbs");
        let _ = fs::create_dir_all(&cache_dir);
        let dest = cache_dir.join(format!("{key}.png"));
        if dest.is_file() {
            return Ok(Some(dest.to_string_lossy().into_owned()));
        }

        // 1. Try macOS built-in QuickLook (`qlmanage -t -s 1024 -o <work_dir> <src>`)
        let work_dir = cache_dir.join(format!("work-{key}"));
        let _ = fs::create_dir_all(&work_dir);
        if let Ok(out) = Command::new("/usr/bin/qlmanage")
            .args(["-t", "-s", "1024", "-o"])
            .arg(&work_dir)
            .arg(&src)
            .output()
        {
            if out.status.success() {
                if let Ok(entries) = fs::read_dir(&work_dir) {
                    for entry in entries.flatten() {
                        let p = entry.path();
                        if p.extension().and_then(|e| e.to_str()) == Some("png") && fs::metadata(&p).map(|m| m.len() > 0).unwrap_or(false) {
                            let _ = fs::rename(&p, &dest);
                            let _ = fs::remove_dir_all(&work_dir);
                            if dest.is_file() {
                                return Ok(Some(dest.to_string_lossy().into_owned()));
                            }
                        }
                    }
                }
            }
        }
        let _ = fs::remove_dir_all(&work_dir);

        // 2. Fallback to `ffmpeg` (handles WebM, MKV, OpenCV mp4v, etc.)
        for ts in ["0.1", "0"] {
            let ok = Command::new("ffmpeg")
                .args(["-y", "-loglevel", "error", "-ss", ts, "-i"])
                .arg(&src)
                .args(["-frames:v", "1", "-vf", "scale='min(1280,iw)':-2"])
                .arg(&dest)
                .env("PATH", tools::search_path())
                .status()
                .map(|s| s.success())
                .unwrap_or(false);
            if ok && fs::metadata(&dest).map(|m| m.len() > 0).unwrap_or(false) {
                return Ok(Some(dest.to_string_lossy().into_owned()));
            }
            let _ = fs::remove_file(&dest);
        }

        Ok(None)
    })
    .await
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

#[tauri::command]
pub fn read_clipboard() -> Result<String, String> {
    let out = Command::new("pbpaste").output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardFiles {
    pub paths: Vec<String>,
    pub has_image: bool,
}

/// Writes one or more file/folder URLs to the native OS clipboard so they can be
/// pasted into Finder, Slack, Firefox, Desktop, or back into Metaxy.
#[tauri::command]
pub fn copy_files(paths: Vec<String>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::NSPasteboard;
        let pb = NSPasteboard::generalPasteboard();
        return write_files_to_pasteboard(&pb, &paths);
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = paths;
        Err("file clipboard not supported on this platform".into())
    }
}

#[cfg(target_os = "macos")]
fn write_files_to_pasteboard(pb: &objc2_app_kit::NSPasteboard, paths: &[String]) -> Result<(), String> {
    use objc2::rc::Retained;
    use objc2::runtime::ProtocolObject;
    use objc2_app_kit::NSPasteboardWriting;
    use objc2_foundation::{NSArray, NSString, NSURL};

    let objs: Vec<Retained<ProtocolObject<dyn NSPasteboardWriting>>> = paths
        .iter()
        .filter(|p| Path::new(p).exists())
        .map(|p| {
            let ns = NSString::from_str(p);
            let url = NSURL::fileURLWithPath(&ns);
            ProtocolObject::from_retained(url)
        })
        .collect();
    if objs.is_empty() {
        return Err("no existing files to copy".into());
    }
    let array = NSArray::from_retained_slice(&objs);
    pb.clearContents();
    if !pb.writeObjects(&array) {
        return Err("failed to write files to clipboard".into());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn read_files_from_pasteboard(pb: &objc2_app_kit::NSPasteboard) -> ClipboardFiles {
    use objc2_app_kit::NSPasteboardTypeFileURL;
    use objc2_foundation::NSURL;

    let mut paths = Vec::new();
    let mut seen = HashSet::new();

    if let Some(items) = pb.pasteboardItems() {
        for item in items.iter() {
            if let Some(url_str) = item.stringForType(unsafe { NSPasteboardTypeFileURL }) {
                let resolved = NSURL::URLWithString(&url_str)
                    .and_then(|u| u.filePathURL().or(Some(u)))
                    .and_then(|u| u.path())
                    .map(|p| p.to_string());
                if let Some(path) = resolved {
                    if Path::new(&path).exists() && seen.insert(path.clone()) {
                        paths.push(path);
                    }
                }
            }
        }
    }

    let has_image = paths.is_empty()
        && pb.types().is_some_and(|types| {
            types.iter().any(|t| {
                let s = t.to_string();
                matches!(s.as_str(), "public.png" | "public.tiff" | "public.jpeg")
            })
        });

    ClipboardFiles { paths, has_image }
}

/// Reads file/folder paths (and whether an image is available) from the native OS clipboard.
#[tauri::command]
pub fn read_clipboard_files() -> Result<ClipboardFiles, String> {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::NSPasteboard;
        let pb = NSPasteboard::generalPasteboard();
        return Ok(read_files_from_pasteboard(&pb));
    }

    #[cfg(not(target_os = "macos"))]
    {
        Ok(ClipboardFiles { paths: vec![], has_image: false })
    }
}

/// Saves a clipboard screenshot / copied image into `dest_dir` as `pasted-image.png`,
/// or into `/tmp/metaxy-clipboard/image-<ts>.png` when `dest_dir` is `None` (for terminal paste).
#[tauri::command]
pub async fn paste_clipboard_image(dest_dir: Option<String>) -> Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSPasteboard, NSPasteboardTypePNG, NSPasteboardTypeTIFF};
        use objc2_foundation::NSString;

        enum ClipImg {
            Png(Vec<u8>),
            Jpeg(Vec<u8>),
            Tiff(Vec<u8>),
        }

        let img = {
            let pb = NSPasteboard::generalPasteboard();
            let jpeg_type = NSString::from_str("public.jpeg");
            if let Some(d) = pb.dataForType(unsafe { NSPasteboardTypePNG }) {
                Some(ClipImg::Png(d.to_vec()))
            } else if let Some(d) = pb.dataForType(&jpeg_type) {
                Some(ClipImg::Jpeg(d.to_vec()))
            } else if let Some(d) = pb.dataForType(unsafe { NSPasteboardTypeTIFF }) {
                Some(ClipImg::Tiff(d.to_vec()))
            } else {
                None
            }
        };
        let Some(img) = img else {
            return Ok(None);
        };

        return blocking(move || {
            let ext = match &img {
                ClipImg::Jpeg(_) => "jpg",
                ClipImg::Png(_) | ClipImg::Tiff(_) => "png",
            };
            let dest = if let Some(dir) = dest_dir {
                let target_dir = PathBuf::from(&dir);
                if !target_dir.is_dir() {
                    return Err("destination folder doesn't exist".into());
                }
                let mut candidate = target_dir.join(format!("pasted-image.{ext}"));
                let mut n = 2u32;
                while candidate.exists() {
                    candidate = target_dir.join(format!("pasted-image-{n}.{ext}"));
                    n += 1;
                }
                candidate
            } else {
                let temp_dir = PathBuf::from("/tmp/metaxy-clipboard");
                fs::create_dir_all(&temp_dir).map_err(|e| e.to_string())?;
                // Prune temp clipboard images older than 24h so /tmp never accumulates stale screenshots.
                if let Ok(entries) = fs::read_dir(&temp_dir) {
                    let cutoff = std::time::SystemTime::now()
                        .checked_sub(std::time::Duration::from_secs(24 * 3600));
                    if let Some(cutoff) = cutoff {
                        for entry in entries.flatten() {
                            if let Ok(meta) = entry.metadata() {
                                if meta.modified().map(|m| m < cutoff).unwrap_or(false) {
                                    let _ = fs::remove_file(entry.path());
                                }
                            }
                        }
                    }
                }
                let ms = std::time::SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_millis())
                    .unwrap_or(0);
                temp_dir.join(format!("image-{ms}.{ext}"))
            };

            match img {
                ClipImg::Png(bytes) | ClipImg::Jpeg(bytes) => {
                    fs::write(&dest, bytes).map_err(|e| e.to_string())?;
                    Ok(Some(dest.to_string_lossy().into_owned()))
                }
                ClipImg::Tiff(bytes) => {
                    let ms = std::time::SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .map(|d| d.as_millis())
                        .unwrap_or(0);
                    let tmp = std::env::temp_dir().join(format!("metaxy-paste-{}-{ms}.tiff", std::process::id()));
                    fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
                    let out = Command::new("/usr/bin/sips")
                        .args(["-s", "format", "png"])
                        .arg(&tmp)
                        .arg("--out")
                        .arg(&dest)
                        .output()
                        .map_err(|e| e.to_string())?;
                    let _ = fs::remove_file(&tmp);
                    if out.status.success() && dest.is_file() {
                        Ok(Some(dest.to_string_lossy().into_owned()))
                    } else {
                        Err("couldn't convert clipboard image to PNG".into())
                    }
                }
            }
        })
        .await;
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = dest_dir;
        Ok(None)
    }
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

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypePNG};
    use objc2_foundation::NSData;

    #[test]
    fn pasteboard_roundtrips_file_urls_with_spaces_and_detects_images() {
        let dir = tempfile::tempdir().unwrap();
        let f1 = dir.path().join("screen shot 1.png");
        let f2 = dir.path().join("main.gd");
        fs::write(&f1, b"png").unwrap();
        fs::write(&f2, b"gd").unwrap();

        let pb = NSPasteboard::pasteboardWithUniqueName();
        let inputs = vec![f1.to_string_lossy().into_owned(), f2.to_string_lossy().into_owned()];
        write_files_to_pasteboard(&pb, &inputs).unwrap();

        let got = read_files_from_pasteboard(&pb);
        assert_eq!(got.paths.len(), 2);
        assert_eq!(fs::canonicalize(&got.paths[0]).unwrap(), fs::canonicalize(&f1).unwrap());
        assert_eq!(fs::canonicalize(&got.paths[1]).unwrap(), fs::canonicalize(&f2).unwrap());
        assert!(!got.has_image);

        // Now write raw PNG image bytes (no file URLs) and confirm image detection works.
        pb.clearContents();
        let png = NSData::with_bytes(&[137, 80, 78, 71, 13, 10, 26, 10]);
        assert!(pb.setData_forType(Some(&png), unsafe { NSPasteboardTypePNG }));
        let got_img = read_files_from_pasteboard(&pb);
        assert!(got_img.paths.is_empty());
        assert!(got_img.has_image);
    }
}
