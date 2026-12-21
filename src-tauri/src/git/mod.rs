//! Git, via the real git CLI so your config, hooks, signing and credentials all
//! apply. Read-only queries live here; anything that changes the repo lives in
//! `ops` and goes through the operation log in `oplog`.

pub mod ops;
pub mod oplog;
#[cfg(test)]
mod tests;

use crate::tools::{self, blocking};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread::sleep;
use std::time::Duration;

pub struct Output {
    pub ok: bool,
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

pub fn command(cwd: &Path) -> Command {
    let mut c = Command::new("git");
    c.current_dir(cwd)
        .args(["-c", "core.quotepath=off", "-c", "color.ui=never"])
        .env("PATH", tools::search_path())
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        // Reads never rewrite the index, so watching .git can't feed back into itself.
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_EDITOR", "true")
        .env("GIT_SEQUENCE_EDITOR", "true")
        .env("GIT_MERGE_AUTOEDIT", "no")
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE");
    c
}

/// Runs git, retrying briefly when another process (often an agent running git
/// in a terminal) holds the index lock.
pub fn run_with(cwd: &Path, args: &[&str], env: &[(&str, &str)]) -> Result<Output, String> {
    let mut attempt = 0;
    loop {
        let mut cmd = command(cwd);
        cmd.args(args);
        for (k, v) in env {
            cmd.env(k, v);
        }
        let out = cmd.output().map_err(|e| format!("couldn't run git: {e}"))?;
        let res = Output {
            ok: out.status.success(),
            code: out.status.code().unwrap_or(-1),
            stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
        };
        let locked = !res.ok && res.stderr.contains(".lock") && res.stderr.contains("File exists");
        if locked && attempt < 10 {
            attempt += 1;
            sleep(Duration::from_millis(200));
            continue;
        }
        return Ok(res);
    }
}

pub fn run(cwd: &Path, args: &[&str]) -> Result<Output, String> {
    run_with(cwd, args, &[])
}

/// Turns git's stderr into one readable line.
pub fn clean_error(out: &Output) -> String {
    let text = if out.stderr.trim().is_empty() { &out.stdout } else { &out.stderr };
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with("hint:"))
        .map(|l| l.trim_start_matches("fatal: ").trim_start_matches("error: "))
        .collect();
    let joined = lines.join(" ");
    if joined.is_empty() {
        format!("git exited with code {}", out.code)
    } else if joined.chars().count() > 600 {
        format!("{}…", joined.chars().take(600).collect::<String>())
    } else {
        joined
    }
}

/// Runs git and returns stdout, or a readable error.
pub fn git(cwd: &Path, args: &[&str]) -> Result<String, String> {
    let out = run(cwd, args)?;
    if out.ok {
        Ok(out.stdout)
    } else {
        Err(clean_error(&out))
    }
}

pub fn rev_parse(cwd: &Path, rev: &str) -> Option<String> {
    let out = run(cwd, &["rev-parse", "--verify", "--quiet", &format!("{rev}^{{commit}}")]).ok()?;
    out.ok.then(|| out.stdout.trim().to_string()).filter(|s| !s.is_empty())
}

pub fn git_dir(cwd: &Path) -> Result<PathBuf, String> {
    Ok(PathBuf::from(git(cwd, &["rev-parse", "--absolute-git-dir"])?.trim()))
}

pub fn common_dir(cwd: &Path) -> Result<PathBuf, String> {
    let raw = git(cwd, &["rev-parse", "--path-format=absolute", "--git-common-dir"])?;
    Ok(PathBuf::from(raw.trim()))
}

pub fn current_branch(cwd: &Path) -> Option<String> {
    let out = run(cwd, &["symbolic-ref", "--quiet", "--short", "HEAD"]).ok()?;
    out.ok.then(|| out.stdout.trim().to_string()).filter(|s| !s.is_empty())
}

pub fn branch_exists(cwd: &Path, name: &str) -> bool {
    run(cwd, &["show-ref", "--verify", "--quiet", &format!("refs/heads/{name}")])
        .map(|o| o.ok)
        .unwrap_or(false)
}

// ---------------------------------------------------------------- repo

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    /// The opened folder's own worktree root (or the folder itself outside git).
    pub active: String,
    /// The main worktree, used as the repo's identity.
    pub root: String,
    pub common_dir: Option<String>,
    pub is_git: bool,
    pub name: String,
}

fn folder_name(p: &str) -> String {
    Path::new(p).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| p.to_string())
}

pub fn repo_info(path: &Path) -> Result<RepoInfo, String> {
    let canon = std::fs::canonicalize(path).map_err(|e| e.to_string())?;
    let plain = canon.to_string_lossy().into_owned();
    let top = match run(&canon, &["rev-parse", "--show-toplevel"]) {
        Ok(o) if o.ok => o.stdout.trim().to_string(),
        _ => {
            return Ok(RepoInfo { name: folder_name(&plain), active: plain.clone(), root: plain, common_dir: None, is_git: false })
        }
    };
    let common = common_dir(&canon)?;
    let main = list_worktrees(Path::new(&top))?
        .into_iter()
        .find(|w| !w.bare)
        .map(|w| w.path)
        .unwrap_or_else(|| top.clone());
    Ok(RepoInfo {
        name: folder_name(&main),
        active: top,
        root: main,
        common_dir: Some(common.to_string_lossy().into_owned()),
        is_git: true,
    })
}

#[tauri::command]
pub async fn repo_open(path: String) -> Result<RepoInfo, String> {
    blocking(move || repo_info(Path::new(&path))).await
}

// ---------------------------------------------------------------- worktrees

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Worktree {
    pub path: String,
    pub head: Option<String>,
    pub branch: Option<String>,
    pub detached: bool,
    pub locked: bool,
    pub prunable: bool,
    pub bare: bool,
    pub main: bool,
}

pub fn list_worktrees(root: &Path) -> Result<Vec<Worktree>, String> {
    let out = git(root, &["worktree", "list", "--porcelain", "-z"])?;
    let mut list: Vec<Worktree> = Vec::new();
    let mut cur: Option<Worktree> = None;
    for field in out.split('\0') {
        if field.is_empty() {
            if let Some(w) = cur.take() {
                list.push(w);
            }
            continue;
        }
        let (key, val) = field.split_once(' ').unwrap_or((field, ""));
        match key {
            "worktree" => {
                if let Some(w) = cur.take() {
                    list.push(w);
                }
                cur = Some(Worktree {
                    path: val.to_string(),
                    head: None,
                    branch: None,
                    detached: false,
                    locked: false,
                    prunable: false,
                    bare: false,
                    main: list.is_empty(),
                });
            }
            "HEAD" => {
                if let Some(w) = cur.as_mut() {
                    w.head = Some(val.to_string()).filter(|h| !h.chars().all(|c| c == '0'));
                }
            }
            "branch" => {
                if let Some(w) = cur.as_mut() {
                    w.branch = Some(val.trim_start_matches("refs/heads/").to_string());
                }
            }
            "detached" => cur.iter_mut().for_each(|w| w.detached = true),
            "locked" => cur.iter_mut().for_each(|w| w.locked = true),
            "prunable" => cur.iter_mut().for_each(|w| w.prunable = true),
            "bare" => cur.iter_mut().for_each(|w| w.bare = true),
            _ => {}
        }
    }
    if let Some(w) = cur.take() {
        list.push(w);
    }
    Ok(list)
}

#[tauri::command]
pub async fn git_worktrees(root: String) -> Result<Vec<Worktree>, String> {
    blocking(move || list_worktrees(Path::new(&root))).await
}

// ---------------------------------------------------------------- status

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FileStatus {
    pub path: String,
    pub orig: Option<String>,
    /// Index (staged) state, `.` when unchanged.
    pub x: String,
    /// Working tree state, `.` when unchanged.
    pub y: String,
    pub conflict: bool,
    pub untracked: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Operation {
    pub kind: String,
    pub step: Option<u32>,
    pub total: Option<u32>,
    /// What's being merged in or rebased onto, when git records it.
    pub onto: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub branch: Option<String>,
    pub head: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub files: Vec<FileStatus>,
    pub operation: Option<Operation>,
}

fn read_trim(p: PathBuf) -> Option<String> {
    std::fs::read_to_string(p).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

pub fn operation(wt: &Path) -> Option<Operation> {
    let gd = git_dir(wt).ok()?;
    let short = |s: &str| s.trim_start_matches("refs/heads/").to_string();
    for dir in ["rebase-merge", "rebase-apply"] {
        let d = gd.join(dir);
        if d.is_dir() {
            let (step, total) = if dir == "rebase-merge" {
                (read_trim(d.join("msgnum")), read_trim(d.join("end")))
            } else {
                (read_trim(d.join("next")), read_trim(d.join("last")))
            };
            let am = d.join("applying").exists();
            let onto = read_trim(d.join("onto")).map(|oid| {
                let names = run(wt, &["name-rev", "--name-only", "--refs=refs/heads/*", &oid]).ok();
                names
                    .filter(|o| o.ok)
                    .map(|o| o.stdout.trim().to_string())
                    .filter(|n| !n.is_empty() && n != "undefined")
                    .map(|n| n.split(['~', '^']).next().unwrap_or(&n).to_string())
                    .unwrap_or_else(|| oid.chars().take(8).collect())
            });
            return Some(Operation {
                kind: if am { "am" } else { "rebase" }.into(),
                step: step.and_then(|s| s.parse().ok()),
                total: total.and_then(|s| s.parse().ok()),
                onto,
            });
        }
    }
    let simple = [("MERGE_HEAD", "merge"), ("CHERRY_PICK_HEAD", "cherry-pick"), ("REVERT_HEAD", "revert")];
    for (file, kind) in simple {
        if let Some(oid) = read_trim(gd.join(file)) {
            let oid = oid.lines().next().unwrap_or("").to_string();
            let onto = if kind == "merge" {
                read_trim(gd.join("MERGE_MSG"))
                    .and_then(|m| m.lines().next().map(str::to_string))
                    .and_then(|l| l.split('\'').nth(1).map(short))
            } else {
                None
            }
            .or_else(|| Some(oid.chars().take(8).collect()));
            return Some(Operation { kind: kind.into(), step: None, total: None, onto });
        }
    }
    None
}

pub fn status(wt: &Path) -> Result<Status, String> {
    let out = git(wt, &["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"])?;
    let mut st = Status { branch: None, head: None, upstream: None, ahead: 0, behind: 0, files: vec![], operation: None };
    let mut fields = out.split('\0');
    while let Some(f) = fields.next() {
        if f.is_empty() {
            continue;
        }
        if let Some(h) = f.strip_prefix("# ") {
            let (k, v) = h.split_once(' ').unwrap_or((h, ""));
            match k {
                "branch.oid" if v != "(initial)" => st.head = Some(v.to_string()),
                "branch.head" if v != "(detached)" => st.branch = Some(v.to_string()),
                "branch.upstream" => st.upstream = Some(v.to_string()),
                "branch.ab" => {
                    for part in v.split(' ') {
                        if let Some(n) = part.strip_prefix('+') {
                            st.ahead = n.parse().unwrap_or(0);
                        } else if let Some(n) = part.strip_prefix('-') {
                            st.behind = n.parse().unwrap_or(0);
                        }
                    }
                }
                _ => {}
            }
            continue;
        }
        let kind = f.as_bytes()[0];
        match kind {
            b'1' | b'2' => {
                let parts: Vec<&str> = f.splitn(if kind == b'1' { 9 } else { 10 }, ' ').collect();
                let xy = parts.get(1).copied().unwrap_or("..");
                let path = parts.last().copied().unwrap_or("").to_string();
                let orig = if kind == b'2' { fields.next().map(str::to_string) } else { None };
                st.files.push(FileStatus {
                    path,
                    orig,
                    x: xy[..1].to_string(),
                    y: xy[1..2].to_string(),
                    conflict: false,
                    untracked: false,
                });
            }
            b'u' => {
                let parts: Vec<&str> = f.splitn(11, ' ').collect();
                let xy = parts.get(1).copied().unwrap_or("UU");
                st.files.push(FileStatus {
                    path: parts.last().copied().unwrap_or("").to_string(),
                    orig: None,
                    x: xy[..1].to_string(),
                    y: xy[1..2].to_string(),
                    conflict: true,
                    untracked: false,
                });
            }
            b'?' => st.files.push(FileStatus {
                path: f[2..].to_string(),
                orig: None,
                x: "?".into(),
                y: "?".into(),
                conflict: false,
                untracked: true,
            }),
            _ => {}
        }
    }
    st.operation = operation(wt);
    Ok(st)
}

#[tauri::command]
pub async fn git_status(path: String) -> Result<Status, String> {
    blocking(move || status(Path::new(&path))).await
}

// ---------------------------------------------------------------- branches

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Branch {
    pub name: String,
    pub remote: bool,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub gone: bool,
    pub worktree: Option<String>,
    pub oid: String,
    pub date: i64,
    pub subject: String,
}

fn parse_track(t: &str) -> (u32, u32, bool) {
    let t = t.trim_matches(['[', ']']);
    let mut ahead = 0;
    let mut behind = 0;
    for part in t.split(", ") {
        if let Some(n) = part.strip_prefix("ahead ") {
            ahead = n.parse().unwrap_or(0);
        } else if let Some(n) = part.strip_prefix("behind ") {
            behind = n.parse().unwrap_or(0);
        }
    }
    (ahead, behind, t == "gone")
}

pub fn branches(root: &Path) -> Result<Vec<Branch>, String> {
    let fmt = "%(refname)%00%(upstream:short)%00%(upstream:track)%00%(worktreepath)%00%(objectname)%00%(committerdate:unix)%00%(subject)";
    let out = git(root, &["for-each-ref", &format!("--format={fmt}"), "--sort=-committerdate", "refs/heads", "refs/remotes"])?;
    let mut list = Vec::new();
    for line in out.lines() {
        let f: Vec<&str> = line.split('\0').collect();
        if f.len() < 7 {
            continue;
        }
        let (name, remote) = if let Some(n) = f[0].strip_prefix("refs/heads/") {
            (n.to_string(), false)
        } else if let Some(n) = f[0].strip_prefix("refs/remotes/") {
            if n.ends_with("/HEAD") {
                continue;
            }
            (n.to_string(), true)
        } else {
            continue;
        };
        let (ahead, behind, gone) = parse_track(f[2]);
        list.push(Branch {
            name,
            remote,
            upstream: Some(f[1].to_string()).filter(|s| !s.is_empty()),
            ahead,
            behind,
            gone,
            worktree: Some(f[3].to_string()).filter(|s| !s.is_empty()),
            oid: f[4].to_string(),
            date: f[5].parse().unwrap_or(0),
            subject: f[6..].join(" "),
        });
    }
    Ok(list)
}

#[tauri::command]
pub async fn git_branches(root: String) -> Result<Vec<Branch>, String> {
    blocking(move || branches(Path::new(&root))).await
}

/// The branch work usually lands on: origin's HEAD, else main/master, else
/// whatever the main worktree has checked out.
pub fn default_branch(root: &Path) -> Option<String> {
    if let Ok(o) = run(root, &["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]) {
        if o.ok {
            let name = o.stdout.trim().trim_start_matches("origin/").to_string();
            if branch_exists(root, &name) {
                return Some(name);
            }
        }
    }
    for name in ["main", "master", "trunk", "develop"] {
        if branch_exists(root, name) {
            return Some(name.to_string());
        }
    }
    current_branch(root)
}

#[tauri::command]
pub async fn git_default_branch(root: String) -> Result<Option<String>, String> {
    blocking(move || Ok(default_branch(Path::new(&root)))).await
}

// ---------------------------------------------------------------- checks

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub branch: String,
    /// Commits on the branch that the target doesn't have.
    pub ahead: u32,
    /// Commits on the target that the branch doesn't have.
    pub behind: u32,
    /// None when it couldn't be tested (unrelated histories, missing target).
    pub clean: Option<bool>,
    pub conflicts: Vec<String>,
    /// Files this branch changed since it forked from the target.
    pub touched: Vec<String>,
}

/// Merges in memory (`git merge-tree`) so nothing on disk is touched.
pub fn merge_check(root: &Path, target: &str, branch: &str) -> (Option<bool>, Vec<String>) {
    let Ok(out) = run(root, &["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", target, branch]) else {
        return (None, vec![]);
    };
    match out.code {
        0 => (Some(true), vec![]),
        1 => {
            let mut files: Vec<String> = out.stdout.split('\0').skip(1).filter(|s| !s.is_empty()).map(str::to_string).collect();
            files.dedup();
            (Some(false), files)
        }
        _ => (None, vec![]),
    }
}

pub fn check(root: &Path, target: &str, branch: &str) -> Check {
    let counts = git(root, &["rev-list", "--left-right", "--count", &format!("{target}...{branch}")]).unwrap_or_default();
    let mut nums = counts.split_whitespace().map(|n| n.parse::<u32>().unwrap_or(0));
    let behind = nums.next().unwrap_or(0);
    let ahead = nums.next().unwrap_or(0);
    let (clean, conflicts) = if ahead == 0 { (Some(true), vec![]) } else { merge_check(root, target, branch) };
    let touched = git(root, &["diff", "--name-only", "-z", &format!("{target}...{branch}")])
        .map(|o| o.split('\0').filter(|s| !s.is_empty()).map(str::to_string).collect())
        .unwrap_or_default();
    Check { branch: branch.to_string(), ahead, behind, clean, conflicts, touched }
}

#[tauri::command]
pub async fn git_checks(root: String, target: String, branches: Vec<String>) -> Result<Vec<Check>, String> {
    blocking(move || {
        let root = PathBuf::from(root);
        if rev_parse(&root, &target).is_none() {
            return Ok(vec![]);
        }
        Ok(branches.iter().filter(|b| **b != target).map(|b| check(&root, &target, b)).collect())
    })
    .await
}

// ---------------------------------------------------------------- history & content

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    hash: String,
    short: String,
    subject: String,
    author: String,
    date: i64,
    refs: String,
}

#[tauri::command]
pub async fn git_log(path: String, rev: Option<String>, limit: u32) -> Result<Vec<Commit>, String> {
    blocking(move || {
        let wt = PathBuf::from(path);
        if rev_parse(&wt, "HEAD").is_none() {
            return Ok(vec![]);
        }
        let n = format!("-n{limit}");
        let mut args = vec!["log", &n, "--format=%H%x00%h%x00%s%x00%an%x00%at%x00%D"];
        let rev = rev.unwrap_or_else(|| "HEAD".into());
        args.push(&rev);
        args.push("--");
        let out = git(&wt, &args)?;
        Ok(out
            .lines()
            .filter_map(|l| {
                let f: Vec<&str> = l.split('\0').collect();
                (f.len() >= 6).then(|| Commit {
                    hash: f[0].into(),
                    short: f[1].into(),
                    subject: f[2].into(),
                    author: f[3].into(),
                    date: f[4].parse().unwrap_or(0),
                    refs: f[5].into(),
                })
            })
            .collect())
    })
    .await
}

/// File content at a revision (`:` for the index). None if it doesn't exist there or is binary.
#[tauri::command]
pub async fn git_show(path: String, rev: String, file: String) -> Result<Option<String>, String> {
    blocking(move || {
        let spec = if rev == ":" { format!(":{file}") } else { format!("{rev}:{file}") };
        let out = command(Path::new(&path)).args(["show", &spec]).output().map_err(|e| e.to_string())?;
        if !out.status.success() || out.stdout.iter().take(8000).any(|&b| b == 0) {
            return Ok(None);
        }
        Ok(String::from_utf8(out.stdout).ok())
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchChange {
    path: String,
    status: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchDiff {
    /// Where the branch forked from the target; the "before" side of every diff.
    base: Option<String>,
    files: Vec<BranchChange>,
}

/// Everything this worktree changed since it forked from `target`, committed or not.
#[tauri::command]
pub async fn git_branch_diff(path: String, target: String) -> Result<BranchDiff, String> {
    blocking(move || {
        let wt = PathBuf::from(path);
        let Ok(base) = git(&wt, &["merge-base", &target, "HEAD"]) else {
            return Ok(BranchDiff { base: None, files: vec![] });
        };
        let base = base.trim().to_string();
        let out = git(&wt, &["diff", "--name-status", "-z", "--no-renames", &base])?;
        let mut files = Vec::new();
        let mut it = out.split('\0').filter(|s| !s.is_empty());
        while let (Some(st), Some(p)) = (it.next(), it.next()) {
            files.push(BranchChange { path: p.to_string(), status: st.chars().next().unwrap_or('M').to_string() });
        }
        for f in status(&wt)?.files.into_iter().filter(|f| f.untracked) {
            files.push(BranchChange { path: f.path, status: "A".into() });
        }
        files.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(BranchDiff { base: Some(base), files })
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitFile {
    path: String,
    status: String,
    added: Option<u32>,
    deleted: Option<u32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitDetails {
    hash: String,
    short: String,
    subject: String,
    body: String,
    author: String,
    date: i64,
    refs: String,
    parent: Option<String>,
    files: Vec<CommitFile>,
}

#[tauri::command]
pub async fn git_commit_details(path: String, hash: String) -> Result<CommitDetails, String> {
    blocking(move || {
        let wt = PathBuf::from(path);
        let meta = git(&wt, &["show", "-s", "--format=%H%x00%h%x00%s%x00%b%x00%an%x00%at%x00%D%x00%P", &hash])?;
        let parts: Vec<&str> = meta.trim_end_matches('\n').split('\0').collect();
        if parts.len() < 8 {
            return Err("could not read commit metadata".into());
        }
        let parent = parts[7].split_whitespace().next().map(str::to_string);

        let ns = git(&wt, &["diff-tree", "--root", "--no-commit-id", "-r", "--name-status", "-z", "--no-renames", &hash])?;
        let mut status_map = std::collections::HashMap::<String, String>::new();
        let mut order = Vec::<String>::new();
        let mut it = ns.split('\0').filter(|s| !s.is_empty());
        while let (Some(st), Some(p)) = (it.next(), it.next()) {
            let letter = st.chars().next().unwrap_or('M').to_string();
            if !status_map.contains_key(p) {
                order.push(p.to_string());
            }
            status_map.insert(p.to_string(), letter);
        }

        let numstat = git(&wt, &["diff-tree", "--root", "--no-commit-id", "-r", "--numstat", "-z", "--no-renames", &hash]).unwrap_or_default();
        let mut stats = std::collections::HashMap::<String, (Option<u32>, Option<u32>)>::new();
        for rec in numstat.split('\0').filter(|s| !s.is_empty()) {
            let mut cols = rec.splitn(3, '\t');
            if let (Some(a), Some(d), Some(p)) = (cols.next(), cols.next(), cols.next()) {
                stats.insert(p.to_string(), (a.parse::<u32>().ok(), d.parse::<u32>().ok()));
            }
        }

        let files = order
            .into_iter()
            .map(|p| {
                let (added, deleted) = stats.get(&p).copied().unwrap_or((None, None));
                CommitFile {
                    status: status_map.get(&p).cloned().unwrap_or_else(|| "M".into()),
                    path: p,
                    added,
                    deleted,
                }
            })
            .collect();

        Ok(CommitDetails {
            hash: parts[0].into(),
            short: parts[1].into(),
            subject: parts[2].into(),
            body: parts[3].trim().into(),
            author: parts[4].into(),
            date: parts[5].parse().unwrap_or(0),
            refs: parts[6].into(),
            parent,
            files,
        })
    })
    .await
}
