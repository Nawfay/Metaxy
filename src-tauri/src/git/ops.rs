//! Everything that changes a repo. Mutations are serialized through one lock so
//! Metaxy never races itself, and destructive ones go through `oplog::Recorder`.

use super::oplog::{self, Recorder};
use super::{
    branch_exists, check, clean_error, current_branch, git, list_worktrees, merge_check, operation, rev_parse, run,
    status,
};
use crate::tools::blocking;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

static LOCK: Mutex<()> = Mutex::new(());
/// Serializes network/remote-ref operations (`fetch`/`pull`/`push`) so background fetches
/// never race `pull`/`push` on `packed-refs` while keeping local `stage`/`commit` unblocked.
static REMOTE_LOCK: Mutex<()> = Mutex::new(());

/// Runs a mutation on a worker thread while holding the repo-wide lock.
async fn locked<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    blocking(move || {
        let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        f()
    })
    .await
}

fn heads(name: &str) -> String {
    format!("refs/heads/{name}")
}

fn valid_branch_name(cwd: &Path, name: &str) -> Result<(), String> {
    let out = run(cwd, &["check-ref-format", "--branch", name])?;
    if out.ok {
        Ok(())
    } else {
        Err(format!("\"{name}\" isn't a valid branch name"))
    }
}

fn worktree_of(root: &Path, branch: &str) -> Option<String> {
    list_worktrees(root).ok()?.into_iter().find(|w| w.branch.as_deref() == Some(branch)).map(|w| w.path)
}

fn has_staged(wt: &Path) -> bool {
    run(wt, &["diff", "--cached", "--quiet"]).map(|o| o.code == 1).unwrap_or(false)
}

fn ensure_idle(wt: &Path) -> Result<(), String> {
    match operation(wt) {
        Some(op) => Err(format!("a {} is in progress in {}; finish or abort it first", op.kind, wt.display())),
        None => Ok(()),
    }
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OpResult {
    pub message: String,
    /// Set when the operation stopped on conflicts that need resolving.
    pub conflicts: bool,
    /// The worktree where those conflicts are, if any.
    pub worktree: Option<String>,
}

fn done(message: impl Into<String>) -> OpResult {
    OpResult { message: message.into(), conflicts: false, worktree: None }
}

// ---------------------------------------------------------------- basics

#[tauri::command]
pub async fn git_init(path: String) -> Result<(), String> {
    locked(move || git(Path::new(&path), &["init", "--quiet"]).map(|_| ())).await
}

fn infer_repo_dir_name(url: &str) -> Option<String> {
    let trimmed = url.trim().trim_end_matches('/');
    let last = trimmed.rsplit(['/', ':']).next()?.trim();
    let stripped = last.strip_suffix(".git").unwrap_or(last).trim();
    if stripped.is_empty() || stripped == "." || stripped == ".." {
        None
    } else {
        Some(stripped.to_string())
    }
}

#[tauri::command]
pub async fn git_clone(url: String, parent_dir: String, folder_name: Option<String>) -> Result<String, String> {
    blocking(move || {
        let url = url.trim().to_string();
        if url.is_empty() {
            return Err("enter a git repository URL".into());
        }
        let parent = PathBuf::from(&parent_dir);
        if !parent.is_dir() {
            return Err("destination folder doesn't exist".into());
        }
        let name = match folder_name.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
            Some(custom) => custom,
            None => infer_repo_dir_name(&url)
                .ok_or_else(|| "couldn't determine folder name from URL — enter a folder name".to_string())?,
        };
        if name.contains('/') || name.contains('\\') || name == "." || name == ".." {
            return Err("folder name can't contain path separators".into());
        }
        let dest = parent.join(&name);
        if dest.exists() {
            return Err(format!("{} already exists", dest.display()));
        }
        let dest_str = dest.to_string_lossy().to_string();
        git(&parent, &["clone", "--", &url, &dest_str])?;
        Ok(dest.canonicalize().unwrap_or(dest).to_string_lossy().into_owned())
    })
    .await
}

#[tauri::command]
pub async fn git_stage(path: String, files: Vec<String>) -> Result<(), String> {
    locked(move || {
        let mut args = vec!["add", "-A", "--"];
        args.extend(files.iter().map(String::as_str));
        git(Path::new(&path), &args).map(|_| ())
    })
    .await
}

#[tauri::command]
pub async fn git_unstage(path: String, files: Vec<String>) -> Result<(), String> {
    locked(move || {
        let wt = Path::new(&path);
        let mut args = if rev_parse(wt, "HEAD").is_some() {
            vec!["restore", "--staged", "--"]
        } else {
            vec!["rm", "--cached", "-r", "-q", "--"]
        };
        args.extend(files.iter().map(String::as_str));
        git(wt, &args).map(|_| ())
    })
    .await
}

/// Commits what's staged; with `all`, stages everything first.
#[tauri::command]
pub async fn git_commit(path: String, message: String, all: bool) -> Result<String, String> {
    locked(move || {
        let wt = Path::new(&path);
        if message.trim().is_empty() {
            return Err("write a commit message first".into());
        }
        if all {
            git(wt, &["add", "-A"])?;
        }
        if !has_staged(wt) && rev_parse(wt, "HEAD").is_some() {
            return Err("nothing to commit".into());
        }
        git(wt, &["commit", "--quiet", "-m", &message])?;
        Ok(git(wt, &["rev-parse", "--short", "HEAD"])?.trim().to_string())
    })
    .await
}

/// Throws away changes to specific files (recoverable through undo).
#[tauri::command]
pub async fn git_discard(root: String, path: String, files: Vec<String>) -> Result<OpResult, String> {
    locked(move || {
        let wt = PathBuf::from(&path);
        let label = if files.len() == 1 { format!("discard {}", files[0]) } else { format!("discard {} files", files.len()) };
        let rec = Recorder::begin(Path::new(&root), &label, &[&wt], &[])?;
        let has_head = rev_parse(&wt, "HEAD").is_some();
        let st = status(&wt)?;
        for f in &files {
            let entry = st.files.iter().find(|s| &s.path == f);
            let in_head = has_head && run(&wt, &["cat-file", "-e", &format!("HEAD:{f}")]).map(|o| o.ok).unwrap_or(false);
            if in_head {
                git(&wt, &["restore", "--source=HEAD", "--staged", "--worktree", "--", f])?;
            } else {
                if entry.is_some_and(|e| !e.untracked) {
                    git(&wt, &["rm", "--cached", "--force", "--quiet", "--ignore-unmatch", "--", f])?;
                }
                let full = wt.join(f);
                if full.is_dir() {
                    fs::remove_dir_all(&full).map_err(|e| e.to_string())?;
                } else if full.exists() {
                    fs::remove_file(&full).map_err(|e| e.to_string())?;
                }
            }
            if let Some(orig) = entry.and_then(|e| e.orig.as_ref()) {
                git(&wt, &["restore", "--source=HEAD", "--staged", "--worktree", "--", orig])?;
            }
        }
        rec.commit()?;
        Ok(done(label))
    })
    .await
}

#[tauri::command]
pub async fn git_discard_all(root: String, path: String) -> Result<OpResult, String> {
    locked(move || {
        let wt = PathBuf::from(&path);
        ensure_idle(&wt)?;
        if rev_parse(&wt, "HEAD").is_none() {
            return Err("no commits yet, so there's nothing to go back to".into());
        }
        let rec = Recorder::begin(Path::new(&root), "discard all changes", &[&wt], &[])?;
        git(&wt, &["reset", "--hard", "--quiet", "HEAD"])?;
        git(&wt, &["clean", "-fdq"])?;
        rec.commit()?;
        Ok(done("discarded all changes"))
    })
    .await
}

// ---------------------------------------------------------------- branches

#[tauri::command]
pub async fn git_branch_delete(root: String, name: String) -> Result<OpResult, String> {
    locked(move || {
        let r = Path::new(&root);
        if let Some(wt) = worktree_of(r, &name) {
            return Err(format!("{name} is checked out in {wt}"));
        }
        let rec = Recorder::begin(r, &format!("delete branch {name}"), &[], &[heads(&name)])?;
        git(r, &["branch", "-D", &name])?;
        rec.commit()?;
        Ok(done(format!("deleted {name}")))
    })
    .await
}

#[tauri::command]
pub async fn git_branch_rename(root: String, from: String, to: String) -> Result<OpResult, String> {
    locked(move || {
        let r = Path::new(&root);
        valid_branch_name(r, &to)?;
        if branch_exists(r, &to) {
            return Err(format!("{to} already exists"));
        }
        let rec = Recorder::begin(r, &format!("rename {from} to {to}"), &[], &[heads(&from), heads(&to)])?;
        git(r, &["branch", "-m", &from, &to])?;
        rec.commit()?;
        Ok(done(format!("renamed to {to}")))
    })
    .await
}

/// Switches a worktree to another branch (creating it from `base` if asked).
#[tauri::command]
pub async fn git_switch(root: String, path: String, branch: String, create_from: Option<String>) -> Result<OpResult, String> {
    locked(move || {
        let wt = PathBuf::from(&path);
        ensure_idle(&wt)?;
        if let Some(other) = worktree_of(Path::new(&root), &branch) {
            return Err(format!("{branch} is already checked out in {other}"));
        }
        let rec = Recorder::begin(Path::new(&root), &format!("switch to {branch}"), &[&wt], &[])?;
        match &create_from {
            Some(base) => {
                valid_branch_name(&wt, &branch)?;
                git(&wt, &["switch", "--no-track", "-c", &branch, base])?
            }
            None => git(&wt, &["switch", &branch])?,
        };
        rec.commit()?;
        Ok(done(format!("switched to {branch}")))
    })
    .await
}

// ---------------------------------------------------------------- worktrees

fn glob_match(pattern: &str, name: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let n: Vec<char> = name.chars().collect();
    let (mut pi, mut ni, mut star, mut mark) = (0, 0, None, 0);
    while ni < n.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == n[ni]) {
            pi += 1;
            ni += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = Some(pi);
            mark = ni;
            pi += 1;
        } else if let Some(s) = star {
            pi = s + 1;
            mark += 1;
            ni = mark;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

/// Copies gitignored files (like `.env`) that a fresh checkout won't have.
fn copy_ignored(from: &Path, to: &Path, patterns: &[String]) -> Vec<String> {
    if patterns.is_empty() {
        return vec![];
    }
    let Ok(out) = git(from, &["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]) else {
        return vec![];
    };
    let mut copied = Vec::new();
    for rel in out.split('\0').filter(|s| !s.is_empty() && !s.ends_with('/')) {
        let name = Path::new(rel).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        if !patterns.iter().any(|p| glob_match(p.trim(), &name)) {
            continue;
        }
        let dest = to.join(rel);
        if dest.exists() {
            continue;
        }
        if let Some(parent) = dest.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if fs::copy(from.join(rel), &dest).is_ok() {
            copied.push(rel.to_string());
        }
    }
    copied
}

pub fn default_worktree_path(root: &Path, branch: &str) -> PathBuf {
    let name = root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "repo".into());
    let slug: String = branch.chars().map(|c| if c == '/' || c.is_whitespace() { '-' } else { c }).collect();
    root.parent().unwrap_or(root).join(format!("{name}.worktrees")).join(slug)
}

#[tauri::command]
pub fn git_worktree_path(root: String, branch: String) -> String {
    default_worktree_path(Path::new(&root), &branch).to_string_lossy().into_owned()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewWorktree {
    pub path: String,
    pub branch: String,
    pub copied: Vec<String>,
}

/// Adds a worktree. With `base`, creates `branch` from it; otherwise checks out
/// an existing local branch (or tracks `origin/<branch>` if only that exists).
pub fn worktree_add(root: &Path, branch: &str, base: Option<&str>, path: Option<&str>, copy: &[String]) -> Result<NewWorktree, String> {
    valid_branch_name(root, branch)?;
    let dest = path.map(PathBuf::from).unwrap_or_else(|| default_worktree_path(root, branch));
    if dest.exists() && fs::read_dir(&dest).map(|mut d| d.next().is_some()).unwrap_or(true) {
        return Err(format!("{} already exists", dest.display()));
    }
    let _ = run(root, &["worktree", "prune"]);
    let d = dest.to_string_lossy().into_owned();
    match base {
        Some(base) => {
            if branch_exists(root, branch) {
                return Err(format!("{branch} already exists; pick it from existing branches instead"));
            }
            git(root, &["worktree", "add", "--no-track", "-b", branch, &d, base])?;
        }
        None if branch_exists(root, branch) => {
            if let Some(wt) = worktree_of(root, branch) {
                return Err(format!("{branch} is already checked out in {wt}"));
            }
            git(root, &["worktree", "add", &d, branch])?;
        }
        None => {
            let remote = format!("origin/{branch}");
            if rev_parse(root, &remote).is_none() {
                return Err(format!("no branch called {branch}"));
            }
            git(root, &["worktree", "add", "--track", "-b", branch, &d, &remote])?;
        }
    }
    let canon = fs::canonicalize(&dest).unwrap_or(dest);
    let copied = copy_ignored(root, &canon, copy);
    Ok(NewWorktree { path: canon.to_string_lossy().into_owned(), branch: branch.to_string(), copied })
}

#[tauri::command]
pub async fn git_worktree_add(
    root: String,
    branch: String,
    base: Option<String>,
    path: Option<String>,
    copy: Vec<String>,
) -> Result<NewWorktree, String> {
    locked(move || worktree_add(Path::new(&root), branch.trim(), base.as_deref(), path.as_deref(), &copy)).await
}

/// Removes a worktree even if it has changes; everything in it is snapshotted
/// first, so undo brings it back exactly.
pub fn worktree_remove(root: &Path, path: &Path, delete_branch: bool) -> Result<OpResult, String> {
    let wts = list_worktrees(root)?;
    let p = path.to_string_lossy();
    let wt = wts.iter().find(|w| w.path == p).ok_or("not a worktree of this repo")?;
    if wt.main {
        return Err("the main worktree can't be removed".into());
    }
    let branch = wt.branch.clone();
    let refs: Vec<String> = branch.iter().filter(|_| delete_branch).map(|b| heads(b)).collect();
    let label = match &branch {
        Some(b) if delete_branch => format!("remove worktree and branch {b}"),
        Some(b) => format!("remove worktree {b}"),
        None => format!("remove worktree {}", path.display()),
    };
    let existed = path.exists();
    let snap: Vec<&Path> = if existed { vec![path] } else { vec![] };
    let mut rec = Recorder::begin(root, &label, &snap, &refs)?;
    if existed {
        git(root, &["worktree", "remove", "--force", "--force", &p])?;
    } else {
        git(root, &["worktree", "prune"])?;
    }
    if let (true, Some(b)) = (delete_branch, &branch) {
        git(root, &["branch", "-D", b])?;
    }
    rec.mark_removed(path);
    rec.commit()?;
    Ok(done(label))
}

#[tauri::command]
pub async fn git_worktree_remove(root: String, path: String, delete_branch: bool) -> Result<OpResult, String> {
    locked(move || worktree_remove(Path::new(&root), Path::new(&path), delete_branch)).await
}

// ---------------------------------------------------------------- sync & land

/// Brings `target` into the worktree's branch, by merge or rebase.
pub fn sync(root: &Path, wt: &Path, target: &str, rebase: bool) -> Result<OpResult, String> {
    ensure_idle(wt)?;
    let branch = current_branch(wt).ok_or("this worktree isn't on a branch")?;
    if branch == target {
        return Err(format!("this worktree is on {target} itself"));
    }
    let label = if rebase { format!("rebase {branch} onto {target}") } else { format!("merge {target} into {branch}") };
    let rec = Recorder::begin(root, &label, &[wt], &[])?;
    let out = if rebase {
        run(wt, &["-c", "merge.conflictStyle=zdiff3", "rebase", "--autostash", target])?
    } else {
        run(wt, &["-c", "merge.conflictStyle=zdiff3", "merge", "--no-edit", target])?
    };
    if out.ok {
        rec.commit()?;
        return Ok(done(if rebase { format!("rebased onto {target}") } else { format!("merged {target}") }));
    }
    if operation(wt).is_some() {
        rec.commit()?;
        return Ok(OpResult {
            message: "stopped on conflicts".into(),
            conflicts: true,
            worktree: Some(wt.to_string_lossy().into_owned()),
        });
    }
    Err(clean_error(&out))
}

#[tauri::command]
pub async fn git_sync(root: String, path: String, target: String, rebase: bool) -> Result<OpResult, String> {
    locked(move || sync(Path::new(&root), Path::new(&path), &target, rebase)).await
}

/// Lands `branch` on `target`. If the target is checked out somewhere, it's
/// merged there; otherwise the merge is done purely in git's object store so
/// no files are touched.
pub fn land(root: &Path, branch: &str, target: &str, strategy: &str, message: Option<&str>) -> Result<OpResult, String> {
    let c = check(root, target, branch);
    if c.ahead == 0 {
        return Err(format!("{branch} has nothing that {target} doesn't already have"));
    }
    if c.clean == Some(false) {
        return Err(format!(
            "{branch} conflicts with {target} in {}; sync it first and resolve them there",
            c.conflicts.join(", ")
        ));
    }
    let can_ff = c.behind == 0;
    if strategy == "ff" && !can_ff {
        return Err(format!("{target} has moved on; rebase {branch} onto it first"));
    }
    let default_msg = if strategy == "squash" {
        let subjects = git(root, &["log", "--reverse", "--format=%s", &format!("{target}..{branch}")]).unwrap_or_default();
        format!("{branch}\n\n{}", subjects.lines().map(|s| format!("* {s}")).collect::<Vec<_>>().join("\n"))
    } else {
        format!("Merge branch '{branch}'")
    };
    let msg = message.map(str::trim).filter(|m| !m.is_empty()).map(str::to_string).unwrap_or(default_msg);

    let host = worktree_of(root, target).map(PathBuf::from);
    let label = format!("land {branch} on {target}");
    match host {
        Some(w) => {
            ensure_idle(&w)?;
            if has_staged(&w) {
                return Err(format!("{target}'s worktree has staged changes; commit or unstage them first"));
            }
            let rec = Recorder::begin(root, &label, &[&w], &[heads(target)])?;
            let out = match strategy {
                "ff" => run(&w, &["merge", "--ff-only", branch])?,
                "squash" => {
                    let o = run(&w, &["merge", "--squash", branch])?;
                    if o.ok {
                        run(&w, &["commit", "--quiet", "-m", &msg])?
                    } else {
                        o
                    }
                }
                _ => run(&w, &["-c", "merge.conflictStyle=zdiff3", "merge", "--no-ff", "-m", &msg, branch])?,
            };
            if !out.ok {
                if operation(&w).is_some() {
                    rec.commit()?;
                    return Ok(OpResult {
                        message: "stopped on conflicts".into(),
                        conflicts: true,
                        worktree: Some(w.to_string_lossy().into_owned()),
                    });
                }
                return Err(clean_error(&out));
            }
            rec.commit()?;
        }
        None => {
            let rec = Recorder::begin(root, &label, &[], &[heads(target)])?;
            let old = rev_parse(root, target).ok_or("target branch not found")?;
            let tip = rev_parse(root, branch).ok_or("branch not found")?;
            let new = if strategy == "ff" {
                tip
            } else {
                let mt = run(root, &["merge-tree", "--write-tree", "--no-messages", target, branch])?;
                if mt.code != 0 {
                    return Err(format!("{branch} conflicts with {target}; sync it first"));
                }
                let tree = mt.stdout.lines().next().unwrap_or("").trim().to_string();
                let mut args: Vec<&str> = vec!["commit-tree", tree.as_str(), "-p", old.as_str()];
                if strategy != "squash" {
                    args.extend(["-p", tip.as_str()]);
                }
                args.extend(["-m", msg.as_str()]);
                git(root, &args)?.trim().to_string()
            };
            git(root, &["update-ref", "-m", &label, &heads(target), &new, &old])?;
            rec.commit()?;
        }
    }
    Ok(done(format!("landed {branch} on {target}")))
}

#[tauri::command]
pub async fn git_land(root: String, branch: String, target: String, strategy: String, message: Option<String>) -> Result<OpResult, String> {
    locked(move || land(Path::new(&root), &branch, &target, &strategy, message.as_deref())).await
}

// ---------------------------------------------------------------- in-progress operations

#[tauri::command]
pub async fn git_continue(path: String) -> Result<OpResult, String> {
    locked(move || {
        let wt = PathBuf::from(&path);
        let op = operation(&wt).ok_or("nothing in progress")?;
        if status(&wt)?.files.iter().any(|f| f.conflict) {
            return Err("there are still unresolved conflicts".into());
        }
        let out = match op.kind.as_str() {
            "merge" => run(&wt, &["commit", "--no-edit", "--quiet"])?,
            "rebase" => run(&wt, &["-c", "merge.conflictStyle=zdiff3", "rebase", "--continue"])?,
            "am" => run(&wt, &["am", "--continue"])?,
            kind => run(&wt, &[kind, "--continue"])?,
        };
        if out.ok {
            return Ok(done(format!("{} finished", op.kind)));
        }
        if operation(&wt).is_some() && status(&wt)?.files.iter().any(|f| f.conflict) {
            return Ok(OpResult { message: "next step has conflicts".into(), conflicts: true, worktree: Some(path) });
        }
        Err(clean_error(&out))
    })
    .await
}

#[tauri::command]
pub async fn git_abort(root: String, path: String) -> Result<OpResult, String> {
    locked(move || {
        let wt = PathBuf::from(&path);
        let op = operation(&wt).ok_or("nothing in progress")?;
        // Snapshot first: aborting throws away any conflict resolution done so far.
        let rec = Recorder::begin(Path::new(&root), &format!("abort {}", op.kind), &[&wt], &[])?;
        let kind = if op.kind == "am" { "am" } else { op.kind.as_str() };
        git(&wt, &[kind, "--abort"])?;
        rec.commit()?;
        Ok(done(format!("{} aborted", op.kind)))
    })
    .await
}

#[tauri::command]
pub async fn git_skip(root: String, path: String) -> Result<OpResult, String> {
    locked(move || {
        let wt = PathBuf::from(&path);
        let op = operation(&wt).ok_or("nothing in progress")?;
        if !matches!(op.kind.as_str(), "rebase" | "cherry-pick" | "am") {
            return Err(format!("a {} can't skip steps", op.kind));
        }
        let rec = Recorder::begin(Path::new(&root), &format!("skip a {} step", op.kind), &[&wt], &[])?;
        let out = run(&wt, &["-c", "merge.conflictStyle=zdiff3", &op.kind, "--skip"])?;
        rec.commit()?;
        if out.ok {
            return Ok(done("skipped"));
        }
        if operation(&wt).is_some() {
            return Ok(OpResult { message: "next step has conflicts".into(), conflicts: true, worktree: Some(path) });
        }
        Err(clean_error(&out))
    })
    .await
}

// ---------------------------------------------------------------- remotes

#[tauri::command]
pub async fn git_fetch(path: String, silent: Option<bool>) -> Result<String, String> {
    let is_silent = silent.unwrap_or(false);
    blocking(move || {
        let _remote_guard = REMOTE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let cwd = Path::new(&path);
        let remotes = run(cwd, &["remote"])?;
        if remotes.stdout.trim().is_empty() {
            return Ok("no remote".into());
        }
        let mut args = vec![
            "-c",
            "http.lowSpeedLimit=1000",
            "-c",
            "http.lowSpeedTime=15",
        ];
        // Prevent background auto-fetch from popping OpenSSH passphrase dialogs or hanging indefinitely.
        if is_silent && std::env::var_os("GIT_SSH_COMMAND").is_none() {
            args.extend_from_slice(&["-c", "core.sshCommand=ssh -o BatchMode=yes -o ConnectTimeout=10"]);
        }
        args.extend_from_slice(&["fetch", "--all", "--prune", "--quiet"]);
        git(cwd, &args).map(|_| "fetched".into())
    })
    .await
}

#[tauri::command]
pub async fn git_pull(root: String, path: String) -> Result<OpResult, String> {
    locked(move || {
        let _remote_guard = REMOTE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let wt = PathBuf::from(&path);
        ensure_idle(&wt)?;
        let rec = Recorder::begin(Path::new(&root), "pull", &[&wt], &[])?;
        let out = run(&wt, &["pull", "--ff-only", "--quiet"])?;
        if !out.ok {
            let err = clean_error(&out);
            if err.contains("Not possible to fast-forward") || err.contains("diverg") {
                return Err("your branch and its remote have both moved; sync or rebase instead of pulling".into());
            }
            return Err(err);
        }
        rec.commit()?;
        Ok(done("pulled"))
    })
    .await
}

#[tauri::command]
pub async fn git_push(path: String) -> Result<String, String> {
    locked(move || {
        let _remote_guard = REMOTE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let wt = PathBuf::from(&path);
        let st = status(&wt)?;
        let branch = st.branch.ok_or("not on a branch")?;
        if st.upstream.is_some() {
            git(&wt, &["push", "--quiet"])?;
        } else {
            git(&wt, &["push", "--quiet", "--set-upstream", "origin", &branch])?;
        }
        Ok(format!("pushed {branch}"))
    })
    .await
}

// ---------------------------------------------------------------- undo

#[tauri::command]
pub async fn git_undo(root: String) -> Result<String, String> {
    locked(move || oplog::undo_last(Path::new(&root))).await
}

#[tauri::command]
pub async fn git_restore_entry(root: String, id: String) -> Result<String, String> {
    locked(move || oplog::restore_entry(Path::new(&root), &id)).await
}

#[tauri::command]
pub async fn git_oplog(root: String) -> Result<Vec<oplog::Entry>, String> {
    blocking(move || {
        let mut log = oplog::read_log(Path::new(&root))?;
        log.reverse();
        log.truncate(100);
        Ok(log)
    })
    .await
}

/// Conflict check for one pair, used before landing so the dialog can warn early.
#[tauri::command]
pub async fn git_merge_check(root: String, target: String, branch: String) -> Result<(Option<bool>, Vec<String>), String> {
    blocking(move || Ok(merge_check(Path::new(&root), &target, &branch))).await
}

// ---------------------------------------------------------------- gitignore

/// Lists all currently-tracked files in `wt` that now match `.gitignore`.
fn ignored_tracked_files(wt: &Path) -> Result<Vec<String>, String> {
    let raw = git(wt, &["ls-files", "-i", "--exclude-standard", "-c", "-z"])?;
    Ok(raw.split('\0').filter(|s| !s.is_empty()).map(str::to_string).collect())
}

/// Untracks `files` from the git index while keeping them untouched on disk.
fn untrack_files(wt: &Path, files: &[String]) -> Result<usize, String> {
    for chunk in files.chunks(200) {
        let mut args = vec!["rm", "--cached", "--quiet", "--"];
        args.extend(chunk.iter().map(String::as_str));
        git(wt, &args)?;
    }
    Ok(files.len())
}

/// Appends a pattern to `<worktree>/.gitignore` (avoiding duplicates) and optionally untracks
/// any already-tracked files that now match `.gitignore`.
#[tauri::command]
pub async fn git_add_gitignore(root: String, path: String, pattern: String, untrack: bool) -> Result<OpResult, String> {
    locked(move || {
        let wt = PathBuf::from(&path);
        let pat = pattern.trim().to_string();
        if pat.is_empty() {
            return Err("empty gitignore pattern".into());
        }
        let gi = wt.join(".gitignore");
        let existing = fs::read_to_string(&gi).unwrap_or_default();
        let already = existing.lines().any(|l| l.trim() == pat);

        let rec = Recorder::begin(Path::new(&root), &format!("add {pat} to .gitignore"), &[&wt], &[])?;
        if !already {
            let mut next = existing;
            if !next.is_empty() && !next.ends_with('\n') {
                next.push('\n');
            }
            next.push_str(&pat);
            next.push('\n');
            fs::write(&gi, next).map_err(|e| e.to_string())?;
        }
        let untracked = if untrack {
            let matched = ignored_tracked_files(&wt)?;
            untrack_files(&wt, &matched)?
        } else {
            0
        };
        rec.commit()?;

        let msg = match (already, untracked) {
            (true, 0) => format!("{pat} is already in .gitignore"),
            (true, n) => format!("{pat} already in .gitignore · untracked {n} {}", if n == 1 { "file" } else { "files" }),
            (false, 0) => format!("added {pat} to .gitignore"),
            (false, n) => format!("added {pat} to .gitignore · untracked {n} {}", if n == 1 { "file" } else { "files" }),
        };
        Ok(done(msg))
    })
    .await
}

/// Applies `.gitignore` retroactively by untracking any currently-tracked files that now match it.
#[tauri::command]
pub async fn git_apply_gitignore(root: String, path: String) -> Result<OpResult, String> {
    locked(move || {
        let wt = PathBuf::from(&path);
        let matched = ignored_tracked_files(&wt)?;
        if matched.is_empty() {
            return Ok(done(".gitignore refreshed (no tracked files matched)"));
        }
        let rec = Recorder::begin(Path::new(&root), "apply .gitignore", &[&wt], &[])?;
        let n = untrack_files(&wt, &matched)?;
        rec.commit()?;
        Ok(done(format!("applied .gitignore · untracked {n} {}", if n == 1 { "file" } else { "files" })))
    })
    .await
}
