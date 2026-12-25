use crate::tools;
use serde::Serialize;
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, UNIX_EPOCH};

type SessionCache = HashMap<String, (Instant, Vec<DiscoveredSession>)>;

static DISCOVERY_CACHE: OnceLock<Mutex<SessionCache>> = OnceLock::new();
const CACHE_TTL: Duration = Duration::from_secs(8);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredSession {
    pub agent: String,
    pub session_id: String,
    pub title: String,
    pub cwd: String,
    pub updated_at: u64,
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

fn mtime_ms(path: &Path) -> u64 {
    fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn clean_preview(raw: &str) -> String {
    let single = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = single.trim();
    if trimmed.chars().count() > 72 {
        let s: String = trimmed.chars().take(71).collect();
        format!("{s}…")
    } else {
        trimmed.to_string()
    }
}

/// Collects each provided folder plus any parent directories up to its git repo root
/// (so sessions started in a parent repo or sibling worktree are all found cleanly).
fn candidate_cwds(roots: &[String]) -> Vec<PathBuf> {
    let mut list = Vec::new();
    let mut seen = HashSet::new();

    let mut push = |p: PathBuf| {
        if seen.insert(p.clone()) {
            list.push(p);
        }
    };

    for root in roots {
        if root.trim().is_empty() {
            continue;
        }
        let canon = fs::canonicalize(root).unwrap_or_else(|_| PathBuf::from(root));
        push(canon.clone());

        let git_top = Command::new("git")
            .arg("-C")
            .arg(&canon)
            .args(["rev-parse", "--show-toplevel"])
            .env("PATH", tools::search_path())
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .filter(|s| !s.is_empty())
            .map(|s| fs::canonicalize(&s).unwrap_or_else(|_| PathBuf::from(s)));

        if let Some(top) = git_top {
            if canon.starts_with(&top) && top != canon {
                let mut cur = canon.parent();
                while let Some(p) = cur {
                    push(p.to_path_buf());
                    if p == top {
                        break;
                    }
                    cur = p.parent();
                }
            }
        } else if let Some(parent) = canon.parent() {
            let is_home = home_dir().as_deref() == Some(parent);
            if !is_home && parent.parent().is_some() {
                push(parent.to_path_buf());
            }
        }
    }

    list
}

/// Claude encodes a project path by replacing every non-alphanumeric char (except `-`/`_`) with `-`.
fn claude_project_slug(path: &str) -> String {
    path.chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect()
}

fn extract_claude_title(path: &Path) -> String {
    let Ok(f) = File::open(path) else { return String::new() };
    let reader = BufReader::new(f);
    for line in reader.lines().take(40).flatten() {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
        if v.get("type").and_then(|t| t.as_str()) != Some("user") {
            continue;
        }
        if let Some(content) = v.get("message").and_then(|m| m.get("content")) {
            if let Some(s) = content.as_str() {
                let p = clean_preview(s);
                if !p.is_empty() {
                    return p;
                }
            } else if let Some(arr) = content.as_array() {
                for item in arr {
                    if let Some(s) = item.get("text").and_then(|t| t.as_str()) {
                        let p = clean_preview(s);
                        if !p.is_empty() {
                            return p;
                        }
                    }
                }
            }
        }
    }
    String::new()
}

fn scan_claude(cwds: &[PathBuf], out: &mut Vec<DiscoveredSession>) {
    let Some(home) = home_dir() else { return };
    let mut seen = HashSet::new();
    let mut files: Vec<(u64, String, String, PathBuf)> = Vec::new();
    for cwd in cwds {
        let cwd_str = cwd.to_string_lossy().into_owned();
        let dir = home.join(".claude/projects").join(claude_project_slug(&cwd_str));
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            let Some(stem) = p.file_stem().and_then(|s| s.to_str()) else { continue };
            if stem.starts_with("agent-") || !seen.insert(stem.to_string()) {
                continue;
            }
            files.push((mtime_ms(&p), stem.to_string(), cwd_str.clone(), p));
        }
    }
    files.sort_by_key(|a| Reverse(a.0));
    for (mt, stem, cwd_str, p) in files.into_iter().take(40) {
        let title = extract_claude_title(&p);
        out.push(DiscoveredSession {
            agent: "claude".into(),
            session_id: stem.clone(),
            title: if title.is_empty() { format!("session {}", &stem[..stem.len().min(8)]) } else { title },
            cwd: cwd_str,
            updated_at: mt,
        });
    }
}

fn collect_recent_jsonl(dir: &Path, out: &mut Vec<(u64, PathBuf)>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            collect_recent_jsonl(&p, out);
        } else if p.extension().and_then(|e| e.to_str()) == Some("jsonl") {
            out.push((mtime_ms(&p), p));
        }
    }
}

fn scan_codex(cwds: &[PathBuf], out: &mut Vec<DiscoveredSession>) {
    let Some(home) = home_dir() else { return };
    let sessions_root = home.join(".codex/sessions");
    if !sessions_root.is_dir() {
        return;
    }
    let cwd_set: HashSet<PathBuf> = cwds.iter().cloned().collect();
    let mut files = Vec::new();
    collect_recent_jsonl(&sessions_root, &mut files);
    files.sort_by_key(|a| Reverse(a.0));

    let mut found = 0;
    for (mt, path) in files.into_iter().take(250) {
        let Ok(f) = File::open(&path) else { continue };
        let mut reader = BufReader::new(f);
        let mut first = String::new();
        if reader.read_line(&mut first).is_err() || first.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(&first) else { continue };
        let payload = v.get("payload");
        let cwd_str = payload.and_then(|p| p.get("cwd")).and_then(|c| c.as_str()).unwrap_or("");
        if cwd_str.is_empty() {
            continue;
        }
        let cwd_canon = fs::canonicalize(cwd_str).unwrap_or_else(|_| PathBuf::from(cwd_str));
        if !cwd_set.contains(&cwd_canon) {
            continue;
        }
        let sid = payload
            .and_then(|p| p.get("id").or_else(|| p.get("session_id")))
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_string();
        if sid.is_empty() {
            continue;
        }

        let mut title = String::new();
        for line in reader.lines().take(25).flatten() {
            let Ok(lv) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
            let role = lv.get("payload").and_then(|p| p.get("role")).and_then(|r| r.as_str());
            if role == Some("user") {
                if let Some(arr) = lv.get("payload").and_then(|p| p.get("content")).and_then(|c| c.as_array()) {
                    for item in arr {
                        if let Some(t) = item.get("text").and_then(|x| x.as_str()) {
                            let p = clean_preview(t);
                            if !p.is_empty() && !p.starts_with('<') {
                                title = p;
                                break;
                            }
                        }
                    }
                }
                if !title.is_empty() {
                    break;
                }
            }
        }

        out.push(DiscoveredSession {
            agent: "codex".into(),
            session_id: sid.clone(),
            title: if title.is_empty() { format!("session {}", &sid[..sid.len().min(8)]) } else { title },
            cwd: cwd_canon.to_string_lossy().into_owned(),
            updated_at: mt,
        });
        found += 1;
        if found >= 25 {
            break;
        }
    }
}

fn scan_agy(cwds: &[PathBuf], out: &mut Vec<DiscoveredSession>) {
    let Some(home) = home_dir() else { return };
    let db = home.join(".gemini/antigravity-cli/conversation_summaries.db");
    if !db.exists() || cwds.is_empty() {
        return;
    }
    let cwd_strs: Vec<String> = cwds.iter().map(|c| c.to_string_lossy().into_owned()).collect();
    let clauses: Vec<String> = cwd_strs
        .iter()
        .map(|s| {
            let escaped = s.replace('\'', "''");
            format!("workspace_uris LIKE '%file://{escaped}\"%' OR workspace_uris LIKE '%file://{escaped}/\"%'")
        })
        .collect();
    let query = format!(
        "PRAGMA query_only = ON; \
         SELECT conversation_id, \
                replace(replace(COALESCE(NULLIF(title, ''), preview, ''), char(10), ' '), char(13), ' '), \
                COALESCE(CAST(strftime('%s', last_modified_time) AS INTEGER) * 1000, 0), \
                COALESCE(workspace_uris, '') \
         FROM conversation_summaries \
         WHERE parent_conversation_id = '' AND ({}) \
         ORDER BY last_modified_time DESC LIMIT 30;",
        clauses.join(" OR ")
    );
    let Ok(res) = Command::new("/usr/bin/sqlite3")
        .args(["-cmd", ".timeout 2000", "-separator", "\x1f"])
        .arg(&db)
        .arg(&query)
        .env("PATH", tools::search_path())
        .output()
    else {
        return;
    };
    if !res.status.success() {
        return;
    }
    let mut seen = HashSet::new();
    let text = String::from_utf8_lossy(&res.stdout);
    for line in text.lines() {
        let mut parts = line.split('\x1f');
        let Some(cid) = parts.next() else { continue };
        let cid = cid.trim();
        if cid.is_empty() || !seen.insert(cid.to_string()) {
            continue;
        }
        let raw_title = parts.next().unwrap_or("");
        let ts = parts.next().and_then(|s| s.trim().parse::<u64>().ok()).unwrap_or(0);
        let uris = parts.next().unwrap_or("");
        let matched_cwd = cwd_strs
            .iter()
            .find(|c| uris.contains(&format!("file://{c}\"")) || uris.contains(&format!("file://{c}/\"")))
            .cloned()
            .unwrap_or_else(|| cwd_strs[0].clone());
        let title = clean_preview(raw_title);
        out.push(DiscoveredSession {
            agent: "agy".into(),
            session_id: cid.to_string(),
            title: if title.is_empty() { format!("session {}", &cid[..cid.len().min(8)]) } else { title },
            cwd: matched_cwd,
            updated_at: ts,
        });
    }
}

#[tauri::command]
pub async fn discover_agent_sessions(roots: Vec<String>) -> Result<Vec<DiscoveredSession>, String> {
    let mut key_roots = roots.clone();
    key_roots.sort();
    key_roots.dedup();
    let cache_key = key_roots.join("\0");
    let cache = DISCOVERY_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some((at, list)) = guard.get(&cache_key) {
            if at.elapsed() < CACHE_TTL {
                return Ok(list.clone());
            }
        }
    }

    let result = tools::blocking(move || {
        let cwds = candidate_cwds(&roots);
        let mut out = Vec::new();
        scan_claude(&cwds, &mut out);
        scan_codex(&cwds, &mut out);
        scan_agy(&cwds, &mut out);
        out.sort_by_key(|a| Reverse(a.updated_at));
        out.truncate(40);
        Ok(out)
    })
    .await?;

    if let Ok(mut guard) = cache.lock() {
        if guard.len() > 32 {
            guard.clear();
        }
        guard.insert(cache_key, (Instant::now(), result.clone()));
    }
    Ok(result)
}

fn trash_or_remove(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    if let Ok(out) = Command::new("/usr/bin/trash").arg(path).output() {
        if out.status.success() {
            return Ok(());
        }
    }
    if path.is_dir() {
        fs::remove_dir_all(path).map_err(|e| e.to_string())
    } else {
        fs::remove_file(path).map_err(|e| e.to_string())
    }
}

fn delete_claude_session(session_id: &str, cwd: Option<&str>) -> Result<(), String> {
    let home = home_dir().ok_or_else(|| "could not determine home directory".to_string())?;
    let projects = home.join(".claude/projects");
    let mut removed = false;

    if let Some(dir_str) = cwd {
        let canon = fs::canonicalize(dir_str).unwrap_or_else(|_| PathBuf::from(dir_str));
        let proj = projects.join(claude_project_slug(&canon.to_string_lossy()));
        let jsonl = proj.join(format!("{session_id}.jsonl"));
        if jsonl.exists() {
            trash_or_remove(&jsonl)?;
            removed = true;
        }
        let subdir = proj.join(session_id);
        if subdir.is_dir() {
            trash_or_remove(&subdir)?;
        }
    }

    if !removed {
        if let Ok(entries) = fs::read_dir(&projects) {
            for entry in entries.flatten() {
                let p = entry.path();
                if !p.is_dir() {
                    continue;
                }
                let jsonl = p.join(format!("{session_id}.jsonl"));
                if jsonl.exists() {
                    trash_or_remove(&jsonl)?;
                    let subdir = p.join(session_id);
                    if subdir.is_dir() {
                        let _ = trash_or_remove(&subdir);
                    }
                    removed = true;
                    break;
                }
            }
        }
    }

    if removed {
        Ok(())
    } else {
        Err("session file not found".into())
    }
}

fn delete_codex_session(session_id: &str) -> Result<(), String> {
    let home = home_dir().ok_or_else(|| "could not determine home directory".to_string())?;
    let root = home.join(".codex/sessions");
    if !root.is_dir() {
        return Err("codex sessions folder not found".into());
    }
    let mut files = Vec::new();
    collect_recent_jsonl(&root, &mut files);
    for (_, path) in files {
        let matched_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .map(|n| n.contains(session_id))
            .unwrap_or(false);
        let matched_header = if matched_name {
            true
        } else {
            let Ok(f) = File::open(&path) else { continue };
            let mut reader = BufReader::new(f);
            let mut first = String::new();
            if reader.read_line(&mut first).is_err() || first.is_empty() {
                continue;
            }
            serde_json::from_str::<serde_json::Value>(&first)
                .ok()
                .and_then(|v| {
                    v.get("payload")
                        .and_then(|p| p.get("id").or_else(|| p.get("session_id")))
                        .and_then(|s| s.as_str())
                        .map(|s| s == session_id)
                })
                .unwrap_or(false)
        };
        if matched_header {
            trash_or_remove(&path)?;
            return Ok(());
        }
    }
    Err("codex session file not found".into())
}

fn delete_agy_session(session_id: &str) -> Result<(), String> {
    let out = Command::new("agy")
        .args(["conversations", "clean", "--yes", session_id])
        .env("PATH", tools::search_path())
        .output()
        .map_err(|e| format!("couldn't run agy: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        Err(if !stderr.is_empty() {
            stderr
        } else if !stdout.is_empty() {
            stdout
        } else {
            "agy conversations clean failed".into()
        })
    }
}

#[tauri::command]
pub async fn delete_agent_session(agent: String, session_id: String, cwd: Option<String>) -> Result<(), String> {
    let sid = session_id.trim().to_string();
    if sid.is_empty() || sid.starts_with('-') || sid.contains('/') || sid.contains('\\') || sid.contains("..") {
        return Err("invalid session ID".into());
    }
    let agent_lc = agent.trim().to_lowercase();
    tools::blocking(move || {
        match agent_lc.as_str() {
            "claude" => delete_claude_session(&sid, cwd.as_deref())?,
            "codex" => delete_codex_session(&sid)?,
            "agy" => delete_agy_session(&sid)?,
            other => return Err(format!("deleting {other} sessions isn't supported")),
        }
        if let Some(cache) = DISCOVERY_CACHE.get() {
            if let Ok(mut guard) = cache.lock() {
                guard.clear();
            }
        }
        Ok(())
    })
    .await
}
