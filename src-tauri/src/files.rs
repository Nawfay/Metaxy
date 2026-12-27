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
const MAX_BINARY: u64 = 200 * 1024 * 1024;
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
pub async fn read_binary(path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = blocking(move || {
        let meta = fs::metadata(&path).map_err(|e| e.to_string())?;
        if meta.len() > MAX_BINARY {
            return Err("file too large to preview inline (over 200 MB)".into());
        }
        fs::read(&path).map_err(|e| e.to_string())
    })
    .await?;
    Ok(tauri::ipc::Response::new(bytes))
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
        #[cfg(unix)]
        if ft.is_symlink() {
            let link_target = fs::read_link(&from).map_err(|e| e.to_string())?;
            std::os::unix::fs::symlink(link_target, &to).map_err(|e| e.to_string())?;
            continue;
        }
        if ft.is_dir() {
            copy_dir_recursive(&from, &to)?;
        } else {
            fs::copy(&from, &to).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn unique_copy_dest(dir: &Path, name: &str, is_dir: bool) -> PathBuf {
    let (stem, ext) = if !is_dir {
        match name.rfind('.') {
            Some(i) if i > 0 => (&name[..i], &name[i..]),
            _ => (name, ""),
        }
    } else {
        (name, "")
    };
    let mut dest = dir.join(format!("{stem} copy{ext}"));
    let mut n = 2u32;
    while dest.exists() {
        dest = dir.join(format!("{stem} copy {n}{ext}"));
        n += 1;
    }
    dest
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
        let name = src.file_name().ok_or("invalid path")?.to_string_lossy();
        let dest = unique_copy_dest(parent, &name, is_dir);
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
                dest = unique_copy_dest(&target_dir, &name, is_dir);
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

/// Converts macOS-native image formats that WKWebView can't reliably decode directly
/// (HEIC, HEIF, HIF, TIFF, or misnamed files) into a cached browser-friendly image via `sips`.
#[tauri::command]
pub async fn image_preview(path: String) -> Result<Option<String>, String> {
    blocking(move || render_image_preview(&path)).await
}

#[cfg(target_os = "macos")]
fn render_image_preview(path: &str) -> Result<Option<String>, String> {
    let src = PathBuf::from(path);
    let Ok(meta) = fs::metadata(&src) else {
        return Ok(None);
    };
    if !meta.is_file() || meta.len() == 0 {
        return Ok(None);
    }
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    // JPEG keeps 12–48MP iPhone HEIC photos crisp, tiny, and ~5x faster than PNG while preserving EXIF orientation.
    // TIFF and unknown fallbacks stay lossless PNG to preserve transparency.
    let use_jpeg = matches!(ext.as_str(), "heic" | "heif" | "hif");
    let out_ext = if use_jpeg { "jpg" } else { "png" };

    let mut hasher = DefaultHasher::new();
    "img-preview".hash(&mut hasher);
    out_ext.hash(&mut hasher);
    path.hash(&mut hasher);
    meta.len().hash(&mut hasher);
    mtime.hash(&mut hasher);
    let key = format!("{:016x}", hasher.finish());

    let cache_dir = std::env::temp_dir().join("metaxy-thumbs");
    let _ = fs::create_dir_all(&cache_dir);
    let dest = cache_dir.join(format!("img-{key}.{out_ext}"));
    if fs::metadata(&dest).map(|m| m.is_file() && m.len() > 0).unwrap_or(false) {
        return Ok(Some(dest.to_string_lossy().into_owned()));
    }

    let tmp = cache_dir.join(format!(
        "img-{key}-{}-{}.{out_ext}",
        std::process::id(),
        next_tmp_seq()
    ));
    let mut cmd = Command::new("/usr/bin/sips");
    if use_jpeg {
        cmd.args(["-s", "format", "jpeg", "-s", "formatOptions", "92"]);
    } else {
        cmd.args(["-s", "format", "png"]);
    }
    let ok = cmd
        .arg(&src)
        .arg("--out")
        .arg(&tmp)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);

    if ok
        && fs::metadata(&tmp).map(|m| m.len() > 0).unwrap_or(false)
        && (fs::rename(&tmp, &dest).is_ok() || dest.is_file())
    {
        let _ = fs::remove_file(&tmp);
        return Ok(Some(dest.to_string_lossy().into_owned()));
    }
    let _ = fs::remove_file(&tmp);
    Ok(None)
}

#[cfg(not(target_os = "macos"))]
fn render_image_preview(_path: &str) -> Result<Option<String>, String> {
    Ok(None)
}

#[cfg(target_os = "macos")]
fn next_tmp_seq() -> u64 {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(1);
    SEQ.fetch_add(1, Ordering::Relaxed)
}

#[tauri::command]
pub fn copy_text(text: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use objc2::rc::autoreleasepool;
        use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};
        use objc2_foundation::NSString;

        autoreleasepool(|_| {
            let pb = NSPasteboard::generalPasteboard();
            pb.clearContents();
            let ns = NSString::from_str(&text);
            if pb.setString_forType(&ns, unsafe { NSPasteboardTypeString }) {
                Ok(())
            } else {
                Err("failed to write text to clipboard".into())
            }
        })
    }

    #[cfg(not(target_os = "macos"))]
    {
        use std::io::Write;
        let mut child = Command::new("pbcopy")
            .env("LANG", "en_US.UTF-8")
            .stdin(std::process::Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        child.stdin.take().ok_or("no stdin")?.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        child.wait().map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[tauri::command]
pub fn read_clipboard() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        use objc2::rc::autoreleasepool;
        use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};

        Ok(autoreleasepool(|_| {
            let pb = NSPasteboard::generalPasteboard();
            pb.stringForType(unsafe { NSPasteboardTypeString })
                .map(|s| s.to_string())
                .unwrap_or_default()
        }))
    }

    #[cfg(not(target_os = "macos"))]
    {
        let out = Command::new("pbpaste").env("LANG", "en_US.UTF-8").output().map_err(|e| e.to_string())?;
        if out.status.success() {
            Ok(String::from_utf8_lossy(&out.stdout).into_owned())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
        }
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
        write_files_to_pasteboard(&pb, &paths)
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = paths;
        Err("file clipboard not supported on this platform".into())
    }
}

#[cfg(target_os = "macos")]
fn write_files_to_pasteboard(pb: &objc2_app_kit::NSPasteboard, paths: &[String]) -> Result<(), String> {
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::runtime::ProtocolObject;
    use objc2_app_kit::NSPasteboardWriting;
    use objc2_foundation::{NSArray, NSString, NSURL};

    autoreleasepool(|_| {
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
    })
}

#[cfg(target_os = "macos")]
fn read_files_from_pasteboard(pb: &objc2_app_kit::NSPasteboard) -> ClipboardFiles {
    use objc2::rc::autoreleasepool;
    use objc2_app_kit::NSPasteboardTypeFileURL;
    use objc2_foundation::NSURL;

    autoreleasepool(|_| {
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
    })
}

#[cfg(target_os = "macos")]
fn write_png_to_pasteboard(bytes: &[u8]) -> Result<(), String> {
    if bytes.is_empty() {
        return Err("image is empty".into());
    }
    use objc2::rc::autoreleasepool;
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypePNG};
    use objc2_foundation::NSData;

    autoreleasepool(|_| {
        let pb = NSPasteboard::generalPasteboard();
        pb.clearContents();
        let data = NSData::with_bytes(bytes);
        if !pb.setData_forType(Some(&data), unsafe { NSPasteboardTypePNG }) {
            return Err("failed to write image to clipboard".into());
        }
        Ok(())
    })
}

/// Writes PNG image pixels from a file path to the native OS clipboard so images (PNG, JPG, WebP, GIF, SVG, etc.)
/// can be pasted directly into Slack, Discord, Messages, Figma, Docs, or Metaxy.
#[tauri::command]
pub async fn copy_image(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let bytes = blocking(move || load_as_png_bytes(Path::new(&path))).await?;
        write_png_to_pasteboard(&bytes)
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        Err("image clipboard not supported on this platform".into())
    }
}

/// Writes raw PNG bytes sent over binary IPC (with JSON-array fallback for Tauri `postMessage` IPC in dev).
#[tauri::command]
pub fn copy_image_bytes(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        match request.body() {
            tauri::ipc::InvokeBody::Raw(bytes) => write_png_to_pasteboard(bytes),
            tauri::ipc::InvokeBody::Json(serde_json::Value::Array(arr)) => {
                let mut bytes = Vec::with_capacity(arr.len());
                for v in arr {
                    let Some(n) = v.as_u64().and_then(|n| u8::try_from(n).ok()) else {
                        return Err("invalid PNG byte array".into());
                    };
                    bytes.push(n);
                }
                write_png_to_pasteboard(&bytes)
            }
            _ => Err("expected raw PNG bytes".into()),
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = request;
        Err("image clipboard not supported on this platform".into())
    }
}

#[cfg(target_os = "macos")]
fn load_as_png_bytes(src: &Path) -> Result<Vec<u8>, String> {
    const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
    if !src.is_file() {
        return Err("image file not found".into());
    }
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if ext == "png" {
        let bytes = fs::read(src).map_err(|e| e.to_string())?;
        if bytes.starts_with(PNG_MAGIC) {
            return Ok(bytes);
        }
    }
    let seq = next_tmp_seq();
    if ext == "svg" {
        let work_dir = std::env::temp_dir().join(format!("metaxy-svg-{}-{seq}", std::process::id()));
        let _ = fs::create_dir_all(&work_dir);
        let res = Command::new("/usr/bin/qlmanage")
            .args(["-t", "-s", "2048", "-o"])
            .arg(&work_dir)
            .arg(src)
            .output();
        let mut rendered = None;
        if let Ok(out) = res {
            if out.status.success() {
                if let Ok(entries) = fs::read_dir(&work_dir) {
                    for entry in entries.flatten() {
                        let p = entry.path();
                        if p.extension().and_then(|e| e.to_str()) == Some("png") {
                            rendered = fs::read(&p).ok();
                            break;
                        }
                    }
                }
            }
        }
        let _ = fs::remove_dir_all(&work_dir);
        return rendered.ok_or_else(|| "couldn't render SVG to PNG".into());
    }

    let dest = std::env::temp_dir().join(format!("metaxy-copy-img-{}-{seq}.png", std::process::id()));
    let res = Command::new("/usr/bin/sips")
        .args(["-s", "format", "png"])
        .arg(src)
        .arg("--out")
        .arg(&dest)
        .output();
    let bytes = res
        .ok()
        .filter(|o| o.status.success())
        .and_then(|_| fs::read(&dest).ok());
    let _ = fs::remove_file(&dest);
    bytes.ok_or_else(|| "couldn't convert image to PNG".into())
}

/// Reads file/folder paths (and whether an image is available) from the native OS clipboard.
#[tauri::command]
pub fn read_clipboard_files() -> Result<ClipboardFiles, String> {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::NSPasteboard;
        let pb = NSPasteboard::generalPasteboard();
        Ok(read_files_from_pasteboard(&pb))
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

        let img = objc2::rc::autoreleasepool(|_| {
            let pb = NSPasteboard::generalPasteboard();
            let jpeg_type = NSString::from_str("public.jpeg");
            if let Some(d) = pb.dataForType(unsafe { NSPasteboardTypePNG }) {
                Some(ClipImg::Png(d.to_vec()))
            } else if let Some(d) = pb.dataForType(&jpeg_type) {
                Some(ClipImg::Jpeg(d.to_vec()))
            } else {
                pb.dataForType(unsafe { NSPasteboardTypeTIFF }).map(|d| ClipImg::Tiff(d.to_vec()))
            }
        });
        let Some(img) = img else {
            return Ok(None);
        };

        blocking(move || {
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
                // Per-user private temp dir (0700 on macOS) instead of world-readable /tmp.
                let temp_dir = std::env::temp_dir().join("metaxy-clipboard");
                fs::create_dir_all(&temp_dir).map_err(|e| e.to_string())?;
                // Prune temp clipboard images older than 24h so temp dir never accumulates stale screenshots.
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
                let seq = next_tmp_seq();
                temp_dir.join(format!("image-{ms}-{seq}.{ext}"))
            };

            match img {
                ClipImg::Png(bytes) | ClipImg::Jpeg(bytes) => {
                    fs::write(&dest, bytes).map_err(|e| e.to_string())?;
                    Ok(Some(dest.to_string_lossy().into_owned()))
                }
                ClipImg::Tiff(bytes) => {
                    let seq = next_tmp_seq();
                    let tmp = std::env::temp_dir().join(format!("metaxy-paste-{}-{seq}.tiff", std::process::id()));
                    fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
                    let res = Command::new("/usr/bin/sips")
                        .args(["-s", "format", "png"])
                        .arg(&tmp)
                        .arg("--out")
                        .arg(&dest)
                        .output();
                    let _ = fs::remove_file(&tmp);
                    if res.map(|o| o.status.success()).unwrap_or(false) && dest.is_file() {
                        Ok(Some(dest.to_string_lossy().into_owned()))
                    } else {
                        Err("couldn't convert clipboard image to PNG".into())
                    }
                }
            }
        })
        .await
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

        // Verify UTF-8 symbols, emojis, and RTF-like plain text round-trip losslessly via NSPasteboardTypeString.
        use objc2_app_kit::NSPasteboardTypeString;
        use objc2_foundation::NSString;
        let sample = "{\\rtf1 ⌘C · hello… 🚀 مرحبا}";
        pb.clearContents();
        assert!(pb.setString_forType(&NSString::from_str(sample), unsafe { NSPasteboardTypeString }));
        let read_back = pb.stringForType(unsafe { NSPasteboardTypeString }).unwrap().to_string();
        assert_eq!(read_back, sample);
    }

    #[test]
    fn renders_and_caches_heic_preview() {
        let dir = tempfile::tempdir().unwrap();
        let src_png = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("icons/icon.png");
        let heic = dir.path().join("photo.heic");
        let status = Command::new("/usr/bin/sips")
            .args(["-s", "format", "heic"])
            .arg(&src_png)
            .arg("--out")
            .arg(&heic)
            .output()
            .unwrap()
            .status;
        assert!(status.success(), "sips should create test HEIC");

        let heic_str = heic.to_string_lossy().into_owned();
        let first = render_image_preview(&heic_str).unwrap().expect("preview path");
        assert!(first.ends_with(".jpg"));
        let bytes = fs::read(&first).unwrap();
        assert!(bytes.starts_with(&[0xFF, 0xD8, 0xFF]), "preview should be valid JPEG");

        let second = render_image_preview(&heic_str).unwrap().expect("cached preview path");
        assert_eq!(first, second);
        let _ = fs::remove_file(&first);
    }
}
