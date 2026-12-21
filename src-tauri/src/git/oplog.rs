//! The safety net. Before anything destructive (discard, branch delete,
//! worktree removal, merge, rebase, abort…) Metaxy records where every
//! affected branch pointed and snapshots every affected worktree, including
//! uncommitted and untracked files, into hidden commits under
//! `refs/metaxy/snapshots/`. Undo puts all of it back.
//!
//! Undo snapshots the current state first, so undoing never loses anything
//! either. The log lives in the shared git dir (`.git/metaxy/oplog.jsonl`) and
//! the refs are local only; nothing here is ever pushed.

use super::{clean_error, common_dir, git, list_worktrees, operation, rev_parse, run, run_with};
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    /// Commit HEAD pointed at (None on an unborn branch).
    pub head: Option<String>,
    /// Branch HEAD was on (`refs/heads/x`), None when detached.
    pub head_ref: Option<String>,
    /// Staged state; None when the index had unresolved conflicts.
    pub index: Option<String>,
    /// Every non-ignored file in the worktree, as a commit.
    pub files: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RefState {
    pub name: String,
    pub oid: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WtState {
    pub path: String,
    pub snap: Snapshot,
    /// The worktree was removed by the operation; undo re-creates it.
    #[serde(default)]
    pub removed: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: String,
    pub ts: u64,
    pub label: String,
    pub refs: Vec<RefState>,
    pub worktrees: Vec<WtState>,
    /// Safety entries are taken right before an undo; they're restorable but
    /// skipped by "undo last".
    #[serde(default)]
    pub safety: bool,
    #[serde(default)]
    pub undone: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[serde(untagged)]
enum Line {
    Entry(Entry),
    Undone { undone: String },
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn log_path(root: &Path) -> Result<PathBuf, String> {
    let dir = common_dir(root)?.join("metaxy");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("oplog.jsonl"))
}

fn append(root: &Path, line: &Line) -> Result<(), String> {
    let mut f = OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path(root)?)
        .map_err(|e| e.to_string())?;
    let text = serde_json::to_string(line).map_err(|e| e.to_string())?;
    writeln!(f, "{text}").map_err(|e| e.to_string())
}

pub fn read_log(root: &Path) -> Result<Vec<Entry>, String> {
    let text = fs::read_to_string(log_path(root)?).unwrap_or_default();
    let mut entries: Vec<Entry> = Vec::new();
    for line in text.lines() {
        match serde_json::from_str::<Line>(line) {
            Ok(Line::Entry(e)) => entries.push(e),
            Ok(Line::Undone { undone }) => {
                if let Some(e) = entries.iter_mut().find(|e| e.id == undone) {
                    e.undone = true;
                }
            }
            Err(_) => {}
        }
    }
    Ok(entries)
}

fn ref_oid(root: &Path, name: &str) -> Option<String> {
    let out = run(root, &["rev-parse", "--verify", "--quiet", name]).ok()?;
    out.ok.then(|| out.stdout.trim().to_string()).filter(|s| !s.is_empty())
}

/// Captures a worktree exactly as it is, without touching its index or files.
pub fn snapshot(wt: &Path, id: &str, n: usize) -> Result<Snapshot, String> {
    let head = rev_parse(wt, "HEAD");
    let head_ref = run(wt, &["symbolic-ref", "--quiet", "HEAD"])
        .ok()
        .filter(|o| o.ok)
        .map(|o| o.stdout.trim().to_string());
    let index = run(wt, &["write-tree"]).ok().filter(|o| o.ok).map(|o| o.stdout.trim().to_string());

    // Stage everything into a private copy of the index (keeping its stat
    // cache, so this stays fast on big repos) and turn that into a commit.
    let real_index = PathBuf::from(git(wt, &["rev-parse", "--path-format=absolute", "--git-path", "index"])?.trim());
    let tmp = common_dir(wt)?.join("metaxy").join(format!("index-{id}-{n}"));
    fs::create_dir_all(tmp.parent().unwrap()).map_err(|e| e.to_string())?;
    let _ = fs::remove_file(&tmp);
    if real_index.exists() {
        fs::copy(&real_index, &tmp).map_err(|e| e.to_string())?;
    }
    let tmp_s = tmp.to_string_lossy().into_owned();
    let env = [("GIT_INDEX_FILE", tmp_s.as_str())];
    let result = (|| {
        let add = run_with(wt, &["add", "-A", "--", "."], &env)?;
        if !add.ok {
            return Err(clean_error(&add));
        }
        let tree = run_with(wt, &["write-tree"], &env)?;
        if !tree.ok {
            return Err(clean_error(&tree));
        }
        Ok(tree.stdout.trim().to_string())
    })();
    let _ = fs::remove_file(&tmp);
    let tree = result?;

    let mut args = vec!["commit-tree".to_string(), "--no-gpg-sign".into(), tree, "-m".into(), "metaxy snapshot".into()];
    if let Some(h) = &head {
        args.push("-p".into());
        args.push(h.clone());
    }
    let args_ref: Vec<&str> = args.iter().map(String::as_str).collect();
    let commit = run_with(
        wt,
        &args_ref,
        &[
            ("GIT_AUTHOR_NAME", "Metaxy"),
            ("GIT_AUTHOR_EMAIL", "metaxy@localhost"),
            ("GIT_COMMITTER_NAME", "Metaxy"),
            ("GIT_COMMITTER_EMAIL", "metaxy@localhost"),
        ],
    )?;
    if !commit.ok {
        return Err(clean_error(&commit));
    }
    let files = commit.stdout.trim().to_string();
    git(wt, &["update-ref", &format!("refs/metaxy/snapshots/{id}-{n}"), &files])?;
    Ok(Snapshot { head, head_ref, index, files })
}

/// Records state, runs `op`, and logs the entry if anything may have changed.
pub struct Recorder {
    root: PathBuf,
    entry: Entry,
}

impl Recorder {
    pub fn begin(root: &Path, label: &str, worktrees: &[&Path], refs: &[String]) -> Result<Self, String> {
        let id = format!("{:x}", now_ms());
        let mut wts = Vec::new();
        for (n, wt) in worktrees.iter().enumerate() {
            let snap = snapshot(wt, &id, n).map_err(|e| format!("couldn't snapshot {} first: {e}", wt.display()))?;
            wts.push(WtState { path: wt.to_string_lossy().into_owned(), snap, removed: false });
        }
        let refs = refs.iter().map(|r| RefState { name: r.clone(), oid: ref_oid(root, r) }).collect();
        Ok(Recorder {
            root: root.to_path_buf(),
            entry: Entry { id, ts: now_ms(), label: label.to_string(), refs, worktrees: wts, safety: false, undone: false },
        })
    }

    pub fn mark_removed(&mut self, wt: &Path) {
        let p = wt.to_string_lossy();
        for w in self.entry.worktrees.iter_mut().filter(|w| w.path == p) {
            w.removed = true;
        }
    }

    pub fn commit(self) -> Result<Entry, String> {
        append(&self.root, &Line::Entry(self.entry.clone()))?;
        Ok(self.entry)
    }
}

/// Puts a worktree back exactly as the snapshot recorded it.
fn restore(wt: &Path, snap: &Snapshot) -> Result<(), String> {
    let cur_ref = run(wt, &["symbolic-ref", "--quiet", "HEAD"]).ok().filter(|o| o.ok).map(|o| o.stdout.trim().to_string());
    if cur_ref != snap.head_ref {
        match (&snap.head_ref, &snap.head) {
            (Some(r), _) => {
                git(wt, &["checkout", "--force", r.trim_start_matches("refs/heads/")])?;
            }
            (None, Some(h)) => {
                git(wt, &["checkout", "--force", "--detach", h])?;
            }
            _ => {}
        }
    }
    if let Some(h) = &snap.head {
        git(wt, &["reset", "--hard", "--quiet", h])?;
    }
    git(wt, &["clean", "-fdq"])?;
    let out = run(wt, &["restore", &format!("--source={}", snap.files), "--worktree", "--", "."])?;
    if !out.ok && !out.stderr.contains("did not match") {
        return Err(clean_error(&out));
    }
    if let Some(i) = &snap.index {
        git(wt, &["read-tree", i])?;
    }
    let _ = run(wt, &["update-index", "-q", "--refresh"]);
    Ok(())
}

fn checked_out_in(root: &Path, branch_ref: &str) -> Option<String> {
    let short = branch_ref.trim_start_matches("refs/heads/");
    list_worktrees(root)
        .ok()?
        .into_iter()
        .find(|w| w.branch.as_deref() == Some(short))
        .map(|w| w.path)
}

pub fn undo_entry(root: &Path, entry: &Entry) -> Result<(), String> {
    for w in entry.worktrees.iter().filter(|w| !w.removed && Path::new(&w.path).exists()) {
        if let Some(op) = operation(Path::new(&w.path)) {
            return Err(format!("{} has a {} in progress; finish or abort it first", w.path, op.kind));
        }
    }

    // Safety first: snapshot what's there now so this undo can be undone too.
    let existing: Vec<PathBuf> = entry
        .worktrees
        .iter()
        .filter(|w| Path::new(&w.path).exists())
        .map(|w| PathBuf::from(&w.path))
        .collect();
    let existing_refs: Vec<&Path> = existing.iter().map(PathBuf::as_path).collect();
    let names: Vec<String> = entry.refs.iter().map(|r| r.name.clone()).collect();
    let mut safety = Recorder::begin(root, &format!("before undoing: {}", entry.label), &existing_refs, &names)?;
    safety.entry.safety = true;
    safety.commit()?;

    // Branch positions, except ones a snapshot below will set via reset.
    let restored_by_snapshot: Vec<String> = entry.worktrees.iter().filter_map(|w| w.snap.head_ref.clone()).collect();
    for r in &entry.refs {
        if restored_by_snapshot.contains(&r.name) {
            continue;
        }
        if let Some(wt) = checked_out_in(root, &r.name) {
            if !entry.worktrees.iter().any(|w| w.path == wt) {
                return Err(format!("{} is checked out in {wt}; switch it away first", r.name));
            }
        }
        match &r.oid {
            Some(oid) => git(root, &["update-ref", &r.name, oid])?,
            None => git(root, &["update-ref", "-d", &r.name])?,
        };
    }

    // Removed worktrees come back first, then every snapshot is applied.
    let _ = run(root, &["worktree", "prune"]);
    for w in entry.worktrees.iter().filter(|w| w.removed && !Path::new(&w.path).exists()) {
        let short = w.snap.head_ref.as_deref().map(|r| r.trim_start_matches("refs/heads/").to_string());
        match (&short, &w.snap.head) {
            (Some(b), Some(h)) if checked_out_in(root, &format!("refs/heads/{b}")).is_none() => {
                if ref_oid(root, &format!("refs/heads/{b}")).is_none() {
                    git(root, &["branch", b, h])?;
                }
                git(root, &["worktree", "add", &w.path, b])?;
            }
            (_, Some(h)) => {
                git(root, &["worktree", "add", "--detach", &w.path, h])?;
            }
            _ => return Err(format!("can't recreate {} (it had no commits)", w.path)),
        };
    }
    for w in &entry.worktrees {
        restore(Path::new(&w.path), &w.snap)?;
    }

    append(root, &Line::Undone { undone: entry.id.clone() })
}

/// Undoes the most recent operation that hasn't been undone yet.
pub fn undo_last(root: &Path) -> Result<String, String> {
    let log = read_log(root)?;
    let Some(entry) = log.iter().rev().find(|e| !e.undone && !e.safety) else {
        return Err("nothing to undo".into());
    };
    undo_entry(root, entry)?;
    Ok(entry.label.clone())
}

/// Restores any logged state, including the safety snapshots taken before undos.
pub fn restore_entry(root: &Path, id: &str) -> Result<String, String> {
    let log = read_log(root)?;
    let entry = log.iter().find(|e| e.id == id).ok_or("no such entry")?;
    undo_entry(root, entry)?;
    Ok(entry.label.clone())
}
