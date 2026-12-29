import { Channel, invoke } from "@tauri-apps/api/core"
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow"

export type RepoInfo = { active: string; root: string; commonDir: string | null; isGit: boolean; name: string }
export type Entry = { name: string; path: string; dir: boolean; ignored: boolean }
export type Hit = { path: string; line: number; text: string; start: number; end: number }

export type DiscoveredSession = {
  agent: string
  sessionId: string
  title: string
  cwd: string
  updatedAt: number
}

export type Worktree = {
  path: string
  head: string | null
  branch: string | null
  detached: boolean
  locked: boolean
  prunable: boolean
  bare: boolean
  main: boolean
}
export type FileStatus = { path: string; orig: string | null; x: string; y: string; conflict: boolean; untracked: boolean }
type Operation = { kind: string; step: number | null; total: number | null; onto: string | null }
export type Status = {
  branch: string | null
  head: string | null
  upstream: string | null
  ahead: number
  behind: number
  files: FileStatus[]
  operation: Operation | null
}
export type Branch = {
  name: string
  remote: boolean
  upstream: string | null
  ahead: number
  behind: number
  gone: boolean
  worktree: string | null
  oid: string
  date: number
  subject: string
}
export type Check = { branch: string; ahead: number; behind: number; clean: boolean | null; conflicts: string[]; touched: string[] }
export type Commit = { hash: string; short: string; subject: string; author: string; date: number; refs: string }
type CommitFile = { path: string; status: string; added: number | null; deleted: number | null }
export type CommitDetails = {
  hash: string
  short: string
  subject: string
  body: string
  author: string
  date: number
  refs: string
  parent: string | null
  files: CommitFile[]
}
export type BranchDiff = { base: string | null; files: { path: string; status: string }[] }
export type OpResult = { message: string; conflicts: boolean; worktree: string | null }
export type OpEntry = { id: string; ts: number; label: string; safety: boolean; undone: boolean }
export type NewWorktree = { path: string; branch: string; copied: string[] }
export type LandStrategy = "merge" | "squash" | "ff"
export type OpenFileRequest = { path: string; line?: number | null; preview?: boolean }

export const api = {
  startup: () => invoke<{ path: string | null; restore: string[]; openFile?: OpenFileRequest | null }>("startup"),
  newWindow: (path?: string) => invoke<void>("new_window", { path: path ?? null }),
  /** True when another window already had this folder and was focused. */
  focusWindowFor: (path: string) => invoke<boolean>("focus_window_for", { path }),
  registerRepo: (root: string | null) => invoke<void>("register_repo", { root }),
  cliStatus: () => invoke<{ installed: boolean; path: string }>("cli_status"),
  installCli: () => invoke<string>("install_cli"),
  confirmWithSuppress: (() => {
    let inFlight = false
    return async (opts: {
      title: string
      message: string
      okLabel: string
      cancelLabel?: string
      suppressLabel?: string
    }) => {
      if (inFlight) return { confirmed: false, suppress: false }
      inFlight = true
      try {
        return await invoke<{ confirmed: boolean; suppress: boolean }>("confirm_with_suppress", {
          title: opts.title,
          message: opts.message,
          okLabel: opts.okLabel,
          cancelLabel: opts.cancelLabel ?? "Cancel",
          suppressLabel: opts.suppressLabel ?? "Don't ask again",
        })
      } finally {
        inFlight = false
      }
    }
  })(),
  confirm: async (opts: { title: string; message: string; okLabel: string; cancelLabel?: string }) => {
    const res = await api.confirmWithSuppress({ ...opts, suppressLabel: "" })
    return res.confirmed
  },
  nativeEditAction: (action: "copy" | "cut" | "paste" | "selectAll") => invoke<void>("native_edit_action", { action }),
  setConfirmQuit: (enabled: boolean) => invoke<void>("set_confirm_quit", { enabled }),
  cancelQuit: () => invoke<void>("cancel_quit"),

  listDir: (dir: string) => invoke<Entry[]>("list_dir", { dir }),
  listFiles: (root: string) => invoke<string[]>("list_files", { root }),
  readText: (path: string) => invoke<string>("read_text", { path }),
  readBinary: (path: string) => invoke<ArrayBuffer>("read_binary", { path }),
  writeText: (path: string, content: string) => invoke<void>("write_text", { path, content }),
  pathExists: (path: string) => invoke<boolean>("path_exists", { path }),
  resolvePath: (cwd: string, candidate: string) => invoke<string | null>("resolve_path", { cwd, candidate }),
  createFile: (path: string) => invoke<void>("create_file", { path }),
  createDir: (path: string) => invoke<void>("create_dir", { path }),
  renamePath: (from: string, to: string) => invoke<void>("rename_path", { from, to }),
  duplicatePath: (path: string) => invoke<string>("duplicate_path", { path }),
  copyInto: (sources: string[], destDir: string) => invoke<string[]>("copy_into", { sources, destDir }),
  trashPath: (path: string) => invoke<void>("trash_path", { path }),
  reveal: (path: string) => invoke<void>("reveal", { path }),
  openExternal: (target: string) => invoke<void>("open_external", { target }),
  videoThumbnail: (path: string) => invoke<string | null>("video_thumbnail", { path }),
  imagePreview: (path: string) => invoke<string | null>("image_preview", { path }),
  copyText: (text: string) => invoke<void>("copy_text", { text }),
  readClipboard: () => invoke<string>("read_clipboard"),
  copyFiles: (paths: string[]) => invoke<void>("copy_files", { paths }),
  copyImage: (path: string) => invoke<void>("copy_image", { path }),
  copyImageBytes: (bytes: Uint8Array) => invoke<void>("copy_image_bytes", bytes),
  readClipboardFiles: () => invoke<{ paths: string[]; hasImage: boolean }>("read_clipboard_files"),
  pasteClipboardImage: (destDir?: string | null) => invoke<string | null>("paste_clipboard_image", { destDir: destDir ?? null }),
  notesLoad: (key: string) => invoke<string>("notes_load", { key }),
  notesSave: (key: string, data: string) => invoke<void>("notes_save", { key, data }),
  searchText: (root: string, query: string, regex: boolean, caseSensitive: boolean, limit = 2000) =>
    invoke<{ hits: Hit[]; truncated: boolean }>("search_text", { root, query, regex, caseSensitive, limit }),

  termSpawn: (
    cwd: string,
    command: string | null,
    title: string | null,
    cols: number,
    rows: number,
    onData: Channel<ArrayBuffer | string>,
  ) => invoke<string>("term_spawn", { cwd, command, title, cols, rows, onData }),
  termWrite: (id: string, data: string) => invoke<void>("term_write", { id, data }),
  termResize: (id: string, cols: number, rows: number) => invoke<void>("term_resize", { id, cols, rows }),
  termKill: (id: string) => invoke<void>("term_kill", { id }),
  termForeground: (ids: string[]) => invoke<Record<string, string>>("term_foreground", { ids }),
  termSetTitle: (id: string, title: string) => invoke<void>("term_set_title", { id, title }),
  setIpcEnabled: (enabled: boolean) => invoke<void>("set_ipc_enabled", { enabled }),
  ipcReply: (requestId: number, text: string | null) => invoke<void>("ipc_reply", { requestId, text }),
  discoverAgentSessions: (roots: string[]) => invoke<DiscoveredSession[]>("discover_agent_sessions", { roots }),
  deleteAgentSession: (agent: string, sessionId: string, cwd?: string) =>
    invoke<void>("delete_agent_session", { agent, sessionId, cwd: cwd ?? null }),

  watch: (roots: string[], gitDir: string | null) => invoke<void>("watch", { roots, gitDir }),

  repoOpen: (path: string) => invoke<RepoInfo>("repo_open", { path }),
  worktrees: (root: string) => invoke<Worktree[]>("git_worktrees", { root }),
  status: (path: string) => invoke<Status>("git_status", { path }),
  branches: (root: string) => invoke<Branch[]>("git_branches", { root }),
  defaultBranch: (root: string) => invoke<string | null>("git_default_branch", { root }),
  checks: (root: string, target: string, branches: string[]) => invoke<Check[]>("git_checks", { root, target, branches }),
  log: (path: string, limit = 30, rev?: string) => invoke<Commit[]>("git_log", { path, rev: rev ?? null, limit }),
  show: (path: string, rev: string, file: string) => invoke<string | null>("git_show", { path, rev, file }),
  branchDiff: (path: string, target: string) => invoke<BranchDiff>("git_branch_diff", { path, target }),
  commitDetails: (path: string, hash: string) => invoke<CommitDetails>("git_commit_details", { path, hash }),

  init: (path: string) => invoke<void>("git_init", { path }),
  clone: (url: string, parentDir: string, folderName?: string) =>
    invoke<string>("git_clone", { url, parentDir, folderName: folderName?.trim() || null }),
  stage: (path: string, files: string[]) => invoke<void>("git_stage", { path, files }),
  unstage: (path: string, files: string[]) => invoke<void>("git_unstage", { path, files }),
  commit: (path: string, message: string, all: boolean) => invoke<string>("git_commit", { path, message, all }),
  discard: (root: string, path: string, files: string[]) => invoke<OpResult>("git_discard", { root, path, files }),
  discardAll: (root: string, path: string) => invoke<OpResult>("git_discard_all", { root, path }),
  branchDelete: (root: string, name: string) => invoke<OpResult>("git_branch_delete", { root, name }),
  branchRename: (root: string, from: string, to: string) => invoke<OpResult>("git_branch_rename", { root, from, to }),
  switchBranch: (root: string, path: string, branch: string, createFrom?: string) =>
    invoke<OpResult>("git_switch", { root, path, branch, createFrom: createFrom ?? null }),
  worktreePath: (root: string, branch: string) => invoke<string>("git_worktree_path", { root, branch }),
  worktreeAdd: (root: string, branch: string, base: string | null, path: string | null, copy: string[]) =>
    invoke<NewWorktree>("git_worktree_add", { root, branch, base, path, copy }),
  worktreeRemove: (root: string, path: string, deleteBranch: boolean) =>
    invoke<OpResult>("git_worktree_remove", { root, path, deleteBranch }),
  sync: (root: string, path: string, target: string, rebase: boolean) => invoke<OpResult>("git_sync", { root, path, target, rebase }),
  land: (root: string, branch: string, target: string, strategy: LandStrategy, message: string | null) =>
    invoke<OpResult>("git_land", { root, branch, target, strategy, message }),
  continueOp: (path: string) => invoke<OpResult>("git_continue", { path }),
  abortOp: (root: string, path: string) => invoke<OpResult>("git_abort", { root, path }),
  skipOp: (root: string, path: string) => invoke<OpResult>("git_skip", { root, path }),
  fetch: (path: string, silent = false) => invoke<string>("git_fetch", { path, silent }),
  pull: (root: string, path: string) => invoke<OpResult>("git_pull", { root, path }),
  push: (path: string) => invoke<string>("git_push", { path }),
  undo: (root: string) => invoke<string>("git_undo", { root }),
  restoreEntry: (root: string, id: string) => invoke<string>("git_restore_entry", { root, id }),
  oplog: (root: string) => invoke<OpEntry[]>("git_oplog", { root }),
  addGitignore: (root: string, path: string, pattern: string, untrack = true) =>
    invoke<OpResult>("git_add_gitignore", { root, path, pattern, untrack }),
  applyGitignore: (root: string, path: string) => invoke<OpResult>("git_apply_gitignore", { root, path }),
  mergeCheck: (root: string, target: string, branch: string) =>
    invoke<[boolean | null, string[]]>("git_merge_check", { root, target, branch }),

  onOpenPath: (fn: (path: string) => void) => getCurrentWebviewWindow().listen<string>("open-path", (e) => fn(e.payload)),
  onOpenFile: (fn: (req: OpenFileRequest) => void) =>
    getCurrentWebviewWindow().listen<OpenFileRequest>("open-file", (e) => fn(e.payload)),
  onFsChanged: (fn: (paths: string[]) => void) =>
    getCurrentWebviewWindow().listen<{ paths: string[] }>("fs-changed", (e) => fn(e.payload.paths)),
  onGitChanged: (fn: () => void) => getCurrentWebviewWindow().listen("git-changed", () => fn()),
  onIpcReadScreen: (fn: (req: { requestId: number; ptyId: string; lines: number }) => void) =>
    getCurrentWebviewWindow().listen<{ requestId: number; ptyId: string; lines: number }>("ipc-read-screen", (e) => fn(e.payload)),
  onQuitConfirmPrompt: (fn: (durationMs: number) => void) =>
    getCurrentWebviewWindow().listen<number>("quit-confirm-prompt", (e) => fn(e.payload)),
}
