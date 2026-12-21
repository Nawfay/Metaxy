//! Integration tests against real temporary repositories.

use super::ops::{land, sync, worktree_add, worktree_remove};
use super::oplog::{read_log, undo_last};
use super::*;
use std::fs;
use std::path::{Path, PathBuf};

struct Repo {
    _dir: tempfile::TempDir,
    root: PathBuf,
}

fn sh(cwd: &Path, args: &[&str]) -> String {
    git(cwd, args).unwrap_or_else(|e| panic!("git {args:?} failed: {e}"))
}

fn write(p: &Path, rel: &str, text: &str) {
    let f = p.join(rel);
    fs::create_dir_all(f.parent().unwrap()).unwrap();
    fs::write(f, text).unwrap();
}

fn read(p: &Path, rel: &str) -> Option<String> {
    fs::read_to_string(p.join(rel)).ok()
}

fn repo() -> Repo {
    let dir = tempfile::tempdir().unwrap();
    let base = fs::canonicalize(dir.path()).unwrap();
    let root = base.join("proj");
    fs::create_dir(&root).unwrap();
    sh(&root, &["init", "-q", "-b", "main"]);
    for (k, v) in [("user.name", "Test"), ("user.email", "t@example.com"), ("commit.gpgsign", "false")] {
        sh(&root, &["config", k, v]);
    }
    write(&root, ".gitignore", ".env\n");
    write(&root, "a.txt", "one\ntwo\nthree\n");
    sh(&root, &["add", "-A"]);
    sh(&root, &["commit", "-q", "-m", "init"]);
    Repo { _dir: dir, root }
}

fn commit_all(wt: &Path, msg: &str) {
    sh(wt, &["add", "-A"]);
    sh(wt, &["commit", "-q", "-m", msg]);
}

#[test]
fn status_reports_every_kind_of_change() {
    let r = repo();
    write(&r.root, "a.txt", "changed\n");
    write(&r.root, "new dir/b c.txt", "x");
    write(&r.root, "staged.txt", "s");
    sh(&r.root, &["add", "staged.txt"]);
    let st = status(&r.root).unwrap();
    assert_eq!(st.branch.as_deref(), Some("main"));
    let a = st.files.iter().find(|f| f.path == "a.txt").unwrap();
    assert_eq!((a.x.as_str(), a.y.as_str()), (".", "M"));
    assert!(st.files.iter().any(|f| f.path == "new dir/b c.txt" && f.untracked));
    assert!(st.files.iter().any(|f| f.path == "staged.txt" && f.x == "A"));
    assert!(st.operation.is_none());
}

#[test]
fn worktree_add_copies_env_and_remove_is_undoable() {
    let r = repo();
    write(&r.root, ".env", "SECRET=1");
    let wt = worktree_add(&r.root, "feat/x", Some("main"), None, &[".env*".into()]).unwrap();
    let wt_path = PathBuf::from(&wt.path);
    assert!(wt.path.ends_with("proj.worktrees/feat-x"));
    assert_eq!(wt.copied, vec![".env".to_string()]);
    assert_eq!(read(&wt_path, ".env").as_deref(), Some("SECRET=1"));

    // Committed work, uncommitted edits and an untracked file.
    write(&wt_path, "a.txt", "one\ntwo\nthree\nfour\n");
    commit_all(&wt_path, "four");
    write(&wt_path, "a.txt", "dirty\n");
    write(&wt_path, "notes/todo.md", "untracked");

    worktree_remove(&r.root, &wt_path, true).unwrap();
    assert!(!wt_path.exists());
    assert!(!branch_exists(&r.root, "feat/x"));

    let label = undo_last(&r.root).unwrap();
    assert!(label.contains("remove worktree"));
    assert!(wt_path.exists());
    assert!(branch_exists(&r.root, "feat/x"));
    assert_eq!(read(&wt_path, "a.txt").as_deref(), Some("dirty\n"));
    assert_eq!(read(&wt_path, "notes/todo.md").as_deref(), Some("untracked"));
    let log = sh(&wt_path, &["log", "--format=%s", "-1"]);
    assert_eq!(log.trim(), "four");
}

#[test]
fn discard_is_undoable() {
    let r = repo();
    write(&r.root, "a.txt", "edited\n");
    write(&r.root, "fresh.txt", "brand new");
    let res = tauri::async_runtime::block_on(ops::git_discard(
        r.root.to_string_lossy().into(),
        r.root.to_string_lossy().into(),
        vec!["a.txt".into(), "fresh.txt".into()],
    ))
    .unwrap();
    assert!(res.message.contains("2 files"));
    assert_eq!(read(&r.root, "a.txt").as_deref(), Some("one\ntwo\nthree\n"));
    assert!(read(&r.root, "fresh.txt").is_none());

    undo_last(&r.root).unwrap();
    assert_eq!(read(&r.root, "a.txt").as_deref(), Some("edited\n"));
    assert_eq!(read(&r.root, "fresh.txt").as_deref(), Some("brand new"));
}

#[test]
fn staged_state_survives_a_round_trip() {
    let r = repo();
    write(&r.root, "a.txt", "staged version\n");
    sh(&r.root, &["add", "a.txt"]);
    write(&r.root, "a.txt", "working version\n");
    tauri::async_runtime::block_on(ops::git_discard_all(r.root.to_string_lossy().into(), r.root.to_string_lossy().into()))
        .unwrap();
    undo_last(&r.root).unwrap();
    assert_eq!(read(&r.root, "a.txt").as_deref(), Some("working version\n"));
    assert_eq!(sh(&r.root, &["show", ":a.txt"]), "staged version\n");
}

#[test]
fn merge_check_finds_conflicts_without_touching_files() {
    let r = repo();
    let wt = PathBuf::from(worktree_add(&r.root, "feat", Some("main"), None, &[]).unwrap().path);
    write(&wt, "a.txt", "one\nBRANCH\nthree\n");
    commit_all(&wt, "branch edit");
    write(&r.root, "a.txt", "one\nMAIN\nthree\n");
    commit_all(&r.root, "main edit");

    let c = check(&r.root, "main", "feat");
    assert_eq!((c.ahead, c.behind), (1, 1));
    assert_eq!(c.clean, Some(false));
    assert_eq!(c.conflicts, vec!["a.txt".to_string()]);
    assert_eq!(c.touched, vec!["a.txt".to_string()]);
    assert_eq!(read(&wt, "a.txt").as_deref(), Some("one\nBRANCH\nthree\n"));
    assert!(status(&wt).unwrap().files.is_empty());
}

#[test]
fn sync_conflict_then_abort_and_undo() {
    let r = repo();
    let wt = PathBuf::from(worktree_add(&r.root, "feat", Some("main"), None, &[]).unwrap().path);
    write(&wt, "a.txt", "one\nBRANCH\nthree\n");
    commit_all(&wt, "branch edit");
    write(&r.root, "a.txt", "one\nMAIN\nthree\n");
    commit_all(&r.root, "main edit");

    let res = sync(&r.root, &wt, "main", false).unwrap();
    assert!(res.conflicts);
    let st = status(&wt).unwrap();
    assert_eq!(st.operation.as_ref().map(|o| o.kind.as_str()), Some("merge"));
    assert_eq!(st.operation.as_ref().and_then(|o| o.onto.as_deref()), Some("main"));
    assert!(st.files.iter().any(|f| f.conflict && f.path == "a.txt"));
    let text = read(&wt, "a.txt").unwrap();
    assert!(text.contains("<<<<<<<") && text.contains("|||||||"), "zdiff3 markers expected: {text}");

    // Undo refuses mid-merge rather than making a mess.
    assert!(undo_last(&r.root).unwrap_err().contains("in progress"));
    sh(&wt, &["merge", "--abort"]);
    undo_last(&r.root).unwrap();
    assert_eq!(read(&wt, "a.txt").as_deref(), Some("one\nBRANCH\nthree\n"));
}

#[test]
fn rebase_sync_reports_progress() {
    let r = repo();
    let wt = PathBuf::from(worktree_add(&r.root, "feat", Some("main"), None, &[]).unwrap().path);
    write(&wt, "a.txt", "one\nBRANCH\nthree\n");
    commit_all(&wt, "branch edit");
    write(&r.root, "a.txt", "one\nMAIN\nthree\n");
    commit_all(&r.root, "main edit");
    let res = sync(&r.root, &wt, "main", true).unwrap();
    assert!(res.conflicts);
    let op = status(&wt).unwrap().operation.unwrap();
    assert_eq!(op.kind, "rebase");
    assert_eq!(op.onto.as_deref(), Some("main"));
    assert_eq!((op.step, op.total), (Some(1), Some(1)));
}

#[test]
fn land_into_checked_out_target_and_undo() {
    let r = repo();
    let wt = PathBuf::from(worktree_add(&r.root, "feat", Some("main"), None, &[]).unwrap().path);
    write(&wt, "b.txt", "feature");
    commit_all(&wt, "add b");
    let before = rev_parse(&r.root, "main").unwrap();

    land(&r.root, "feat", "main", "merge", None).unwrap();
    assert_eq!(read(&r.root, "b.txt").as_deref(), Some("feature"));
    let parents = sh(&r.root, &["log", "-1", "--format=%P"]);
    assert_eq!(parents.split_whitespace().count(), 2, "expected a merge commit");

    undo_last(&r.root).unwrap();
    assert_eq!(rev_parse(&r.root, "main").unwrap(), before);
    assert!(read(&r.root, "b.txt").is_none());
}

#[test]
fn land_without_checkout_uses_plumbing() {
    let r = repo();
    // Move the main worktree off `main` so it isn't checked out anywhere.
    sh(&r.root, &["switch", "-q", "-c", "elsewhere"]);
    sh(&r.root, &["branch", "feat", "main"]);
    let wt = PathBuf::from(worktree_add(&r.root, "feat", None, None, &[]).unwrap().path);
    write(&wt, "b.txt", "feature");
    commit_all(&wt, "add b");
    write(&wt, "c.txt", "more");
    commit_all(&wt, "add c");
    let before = rev_parse(&r.root, "main").unwrap();

    land(&r.root, "feat", "main", "squash", None).unwrap();
    let tree = sh(&r.root, &["ls-tree", "--name-only", "main"]);
    assert!(tree.contains("b.txt") && tree.contains("c.txt"));
    let msg = sh(&r.root, &["log", "-1", "--format=%B", "main"]);
    assert!(msg.contains("* add b") && msg.contains("* add c"), "{msg}");
    assert_eq!(sh(&r.root, &["log", "-1", "--format=%P", "main"]).trim(), before, "squash has one parent");

    undo_last(&r.root).unwrap();
    assert_eq!(rev_parse(&r.root, "main").unwrap(), before);
}

#[test]
fn land_refuses_conflicting_branch() {
    let r = repo();
    let wt = PathBuf::from(worktree_add(&r.root, "feat", Some("main"), None, &[]).unwrap().path);
    write(&wt, "a.txt", "one\nBRANCH\nthree\n");
    commit_all(&wt, "branch edit");
    write(&r.root, "a.txt", "one\nMAIN\nthree\n");
    commit_all(&r.root, "main edit");
    let err = land(&r.root, "feat", "main", "merge", None).unwrap_err();
    assert!(err.contains("conflicts with main in a.txt"), "{err}");
    assert!(status(&r.root).unwrap().operation.is_none());
}

#[test]
fn undo_walks_back_and_log_records_safety() {
    let r = repo();
    sh(&r.root, &["branch", "one"]);
    sh(&r.root, &["branch", "two"]);
    tauri::async_runtime::block_on(ops::git_branch_delete(r.root.to_string_lossy().into(), "one".into())).unwrap();
    tauri::async_runtime::block_on(ops::git_branch_delete(r.root.to_string_lossy().into(), "two".into())).unwrap();
    assert_eq!(undo_last(&r.root).unwrap(), "delete branch two");
    assert_eq!(undo_last(&r.root).unwrap(), "delete branch one");
    assert!(branch_exists(&r.root, "one") && branch_exists(&r.root, "two"));
    assert!(undo_last(&r.root).is_err());
    let log = read_log(&r.root).unwrap();
    assert_eq!(log.iter().filter(|e| e.safety).count(), 2);
}

#[test]
fn worktrees_and_branches_list() {
    let r = repo();
    worktree_add(&r.root, "feat/y", Some("main"), None, &[]).unwrap();
    let wts = list_worktrees(&r.root).unwrap();
    assert_eq!(wts.len(), 2);
    assert!(wts[0].main && wts[0].branch.as_deref() == Some("main"));
    assert_eq!(wts[1].branch.as_deref(), Some("feat/y"));
    let bs = branches(&r.root).unwrap();
    assert!(bs.iter().any(|b| b.name == "feat/y" && b.worktree.is_some()));
    assert_eq!(default_branch(&r.root).as_deref(), Some("main"));
    let info = repo_info(Path::new(&wts[1].path)).unwrap();
    assert_eq!(info.root, wts[0].path);
    assert_eq!(info.active, wts[1].path);
}
