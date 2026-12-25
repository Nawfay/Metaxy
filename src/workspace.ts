import { open as openDialog } from "@tauri-apps/plugin-dialog"
import { editor } from "@/editor/controller"
import { api, type Check, type LandStrategy, type OpResult, type Status } from "@/lib/api"
import { getRepoSettings } from "@/lib/clis"
import { basename, dirname, plural, relative, storage, uid, within } from "@/lib/utils"
import { get, set, showTab, toast, worktreeFor, type GitOp, type Note } from "@/store"
import { closeSession, enterHome, forkSession, liveTerminal, newSession, restoreSessions } from "@/terminal/sessions"

// ---------------------------------------------------------------- recents

const RECENT_KEY = "metaxy:recent"

export function recentRepos(): string[] {
  return storage.get<string[]>(RECENT_KEY, [])
}

function remember(root: string) {
  storage.set(RECENT_KEY, [root, ...recentRepos().filter((r) => r !== root)].slice(0, 10))
}

export function forgetRepo(root: string) {
  storage.set(RECENT_KEY, recentRepos().filter((r) => r !== root))
}

export async function pickFolder(title: string) {
  const dir = await openDialog({ directory: true, title })
  return typeof dir === "string" ? dir : null
}

// ---------------------------------------------------------------- open / close

/** Opens a folder in this window (focusing another window instead if it already has it). */
export async function openRepo(path: string) {
  if (await api.focusWindowFor(path).catch(() => false)) return
  const info = await api.repoOpen(path)
  if (get().repo) await closeRepo()
  const saved = storage.get<string | null>(`metaxy:active:${info.root}`, null)
  set({
    repo: info,
    active: info.active !== info.root ? info.active : (saved ?? info.root),
    worktrees: [],
    statuses: {},
    branches: [],
    checks: {},
    target: null,
    lastFetchedAt: null,
  })
  remember(info.root)
  void api.registerRepo(info.root)
  document.title = info.name
  restoreSessions(info.root)
  await loadNotes(info.root)
  await refreshGit()
  if (!get().worktrees.some((w) => w.path === get().active)) set({ active: info.active })
  set((s) => ({ treeTick: s.treeTick + 1, dirtyDirs: [] }))
}

export async function closeRepo() {
  await editor.closeAll()
  enterHome() // keeps live terminals running while on Home
  set({ repo: null, active: null, worktrees: [], statuses: {}, branches: [], checks: {}, target: null, lastFetchedAt: null, notes: [] })
  watched = ""
  await api.watch([], null).catch(() => {})
  void api.registerRepo(null)
  document.title = "Metaxy"
}

/** Opens a folder here if this window is empty, otherwise in its own window. */
export async function openFolder(path: string) {
  if (get().repo) await api.newWindow(path)
  else await openRepo(path)
}

export function setActive(path: string) {
  const root = get().repo?.root
  if (!root || get().active === path) return
  set((s) => ({ active: path, treeTick: s.treeTick + 1, dirtyDirs: [] }))
  storage.set(`metaxy:active:${root}`, path)
}

// ---------------------------------------------------------------- git state

let refreshing: Promise<void> | null = null
let again = false
let watched = ""

async function doRefresh() {
  const repo = get().repo
  if (!repo) return
  if (!repo.isGit) {
    const wt = { path: repo.root, head: null, branch: null, detached: false, locked: false, prunable: false, bare: false, main: true }
    set({ worktrees: [wt] })
    await rewatch([repo.root], null)
    return
  }
  const worktrees = (await api.worktrees(repo.root))
    .filter((w) => !w.bare)
    .sort((a, b) => b.path.length - a.path.length)
  const statusList = await Promise.all(worktrees.map((w) => api.status(w.path).catch(() => null)))
  const statuses: Record<string, Status> = {}
  worktrees.forEach((w, i) => {
    const st = statusList[i]
    if (st) statuses[w.path] = st
  })
  const branches = await api.branches(repo.root).catch(() => [])
  let target = get().target
  if (!target) {
    target = getRepoSettings(repo.root).target || (await api.defaultBranch(repo.root).catch(() => null))
  }
  const names = worktrees.map((w) => w.branch).filter((b): b is string => !!b)
  const checks: Record<string, Check> = {}
  if (target) {
    for (const c of await api.checks(repo.root, target, names).catch(() => [])) checks[c.branch] = c
  }
  if (get().repo?.root !== repo.root) return
  set({ worktrees, statuses, branches, target, checks })
  await rewatch(
    worktrees.map((w) => w.path),
    repo.commonDir,
  )
}

async function rewatch(roots: string[], gitDir: string | null) {
  const sig = JSON.stringify([roots, gitDir])
  if (sig === watched) return
  watched = sig
  await api.watch(roots, gitDir).catch((e) => console.error("watch failed", e))
}

/** Re-reads all git state. Calls made while one is running collapse into one more pass. */
export function refreshGit(): Promise<void> {
  if (refreshing) {
    again = true
    return refreshing
  }
  refreshing = (async () => {
    try {
      do {
        again = false
        await doRefresh()
      } while (again)
    } catch (e) {
      console.error("git refresh failed", e)
    } finally {
      refreshing = null
    }
  })()
  return refreshing
}

let soonTimer: ReturnType<typeof setTimeout> | undefined
export function refreshGitSoon(ms = 250) {
  clearTimeout(soonTimer)
  soonTimer = setTimeout(() => void refreshGit(), ms)
}

// File edits only change `git status` for the worktree they're in, so only
// that worktree is re-read (branches and merge checks depend on commits, which
// arrive as git-changed instead).
const statusQueue = new Set<string>()
let statusTimer: ReturnType<typeof setTimeout> | undefined
function refreshStatusSoon(worktree: string) {
  statusQueue.add(worktree)
  clearTimeout(statusTimer)
  statusTimer = setTimeout(async () => {
    const paths = [...statusQueue]
    statusQueue.clear()
    const results = await Promise.all(paths.map((p) => api.status(p).then((st) => [p, st] as const).catch(() => null)))
    set((s) => {
      const statuses = { ...s.statuses }
      for (const r of results) if (r) statuses[r[0]] = r[1]
      return { statuses }
    })
  }, 300)
}

export function setTarget(target: string) {
  set({ target })
  void refreshGit()
}

/** Runs a git action with a busy indicator, a toast, and an undo button for destructive ones. */
export async function gitAction<T>(
  label: string,
  fn: () => Promise<T>,
  opts: { undoable?: boolean; op?: GitOp } = {},
): Promise<T | null> {
  set({ gitBusy: label, gitOp: opts.op ?? "other" })
  try {
    const res = await fn()
    const r = res as unknown as OpResult | string | undefined
    if (r && typeof r === "object" && "conflicts" in r && r.conflicts) {
      if (r.worktree) setActive(r.worktree)
      showTab("changes")
      toast("stopped on conflicts — resolve them in changes", { ms: 6000 })
    } else {
      const message = typeof r === "string" ? r : r && typeof r === "object" && "message" in r ? r.message : label
      toast(message, opts.undoable ? { action: { label: "undo", run: () => void undoGit() } } : {})
    }
    return res
  } catch (e) {
    toast(String(e), { error: true })
    return null
  } finally {
    set({ gitBusy: null, gitOp: null })
    await refreshGit()
  }
}

export async function pullGit(wt?: string) {
  const root = get().repo?.root
  const targetWt = wt ?? get().active
  if (!root || !targetWt) return
  await gitAction("pulling", () => api.pull(root, targetWt), { undoable: true, op: "pull" })
}

export async function pushGit(wt?: string) {
  const targetWt = wt ?? get().active
  if (!targetWt) return
  await gitAction("pushing", () => api.push(targetWt), { op: "push" })
}

const fetchInFlightByRepo = new Map<string, Promise<void>>()

/** Fetches from remote and refreshes all git status. When `silent` is true (auto-fetch), network errors are ignored quietly. */
export function fetchGit(opts: { silent?: boolean } = {}): Promise<void> {
  const repo = get().repo
  const wt = get().active
  if (!repo || !repo.isGit || !wt) return refreshGit()

  const existing = fetchInFlightByRepo.get(repo.root)
  if (existing) return existing

  const repoRoot = repo.root
  const silent = !!opts.silent
  const started = Date.now()
  const promise = (async () => {
    set(silent ? { gitFetching: true } : { gitFetching: true, gitBusy: "fetching", gitOp: "fetch" })
    try {
      const result = await api.fetch(wt, silent)
      if (get().repo?.root !== repoRoot) return
      await refreshGit()
      if (get().repo?.root !== repoRoot) return
      if (result !== "no remote") set({ lastFetchedAt: Date.now() })
      if (!silent) {
        const st = get().statuses[wt]
        if (result === "no remote") {
          toast("refreshed git status")
        } else if (st && st.behind > 0) {
          toast(`fetched · ${plural(st.behind, "commit")} to pull`, {
            action: { label: "Pull", run: () => void pullGit(wt) },
          })
        } else {
          toast("fetched · up to date")
        }
      }
    } catch (e) {
      if (get().repo?.root !== repoRoot) return
      await refreshGit()
      if (!silent && get().repo?.root === repoRoot) toast(String(e), { error: true })
    } finally {
      // Keep manual spin visible briefly so even instant fetches give unmistakable feedback.
      if (!silent && get().repo?.root === repoRoot) {
        const elapsed = Date.now() - started
        if (elapsed < 400) await new Promise((r) => setTimeout(r, 400 - elapsed))
      }
      fetchInFlightByRepo.delete(repoRoot)
      if (get().repo?.root === repoRoot) {
        set((s) => ({
          gitFetching: false,
          gitBusy: !silent && s.gitOp === "fetch" ? null : s.gitBusy,
          gitOp: !silent && s.gitOp === "fetch" ? null : s.gitOp,
        }))
      }
    }
  })()
  fetchInFlightByRepo.set(repoRoot, promise)
  return promise
}

export async function undoGit() {
  const root = get().repo?.root
  if (!root) return
  await editor.flush()
  set({ gitBusy: "undoing", gitOp: "other" })
  try {
    const label = await api.undo(root)
    for (const f of get().files) void editor.external(f)
    set((s) => ({ treeTick: s.treeTick + 1, dirtyDirs: [] }))
    toast(`undid: ${label}`)
  } catch (e) {
    toast(String(e), { error: true })
  } finally {
    set({ gitBusy: null, gitOp: null })
    await refreshGit()
  }
}

// ---------------------------------------------------------------- worktrees

async function addAndActivateWorktree(branch: string, base: string | null): Promise<string | null> {
  const repo = get().repo
  if (!repo) return null
  const settings = getRepoSettings(repo.root)
  const res = await gitAction(`creating ${branch}`, async () => {
    const wt = await api.worktreeAdd(repo.root, branch, base, null, settings.copy)
    const extra = wt.copied.length ? ` · copied ${wt.copied.join(", ")}` : ""
    return { message: `created ${wt.branch}${extra}`, conflicts: false, worktree: null, path: wt.path }
  })
  if (!res) return null
  setActive(res.path)
  if (settings.setup.trim()) await newSession({ cwd: res.path, command: settings.setup, title: "setup" })
  return res.path
}

export async function createWorktree(opts: { branch: string; base: string | null; open: string | null }) {
  const path = await addAndActivateWorktree(opts.branch, opts.base)
  if (path && opts.open !== null) await newSession({ cwd: path, command: opts.open })
}

export async function removeWorktree(path: string, deleteBranch: boolean) {
  const repo = get().repo
  if (!repo) return
  const w = get().worktrees.find((x) => x.path === path)
  const dirty = get().statuses[path]?.files.length ?? 0
  const running = get().sessions.filter((s) => within(path, s.cwd))
  const what = deleteBranch && w?.branch ? `the worktree and the branch ${w.branch}` : "this worktree"
  const detail = [
    dirty ? `It has ${dirty} uncommitted change${dirty === 1 ? "" : "s"}.` : "",
    running.length ? `${running.length} tab${running.length === 1 ? "" : "s"} open in it will close.` : "",
    "Everything is snapshotted first, so git › undo brings it back.",
  ]
    .filter(Boolean)
    .join(" ")
  if (!(await api.confirm({ title: "Remove worktree", message: `Remove ${what}?\n\n${detail}`, okLabel: "Remove" }))) return
  running.forEach((s) => closeSession(s.id))
  for (const f of get().files.filter((f) => within(path, f))) await editor.close(f)
  if (get().active === path) setActive(repo.root)
  await gitAction("removing worktree", () => api.worktreeRemove(repo.root, path, deleteBranch), { undoable: true })
}

export async function syncWorktree(path: string, rebase: boolean) {
  const { repo, target } = get()
  if (!repo || !target) return
  await editor.flush()
  await gitAction(rebase ? `rebasing onto ${target}` : `merging ${target}`, () => api.sync(repo.root, path, target, rebase), {
    undoable: true,
  })
}

export async function landBranch(branch: string, strategy: LandStrategy, message: string | null, cleanup: boolean) {
  const { repo, target } = get()
  if (!repo || !target) return false
  await editor.flush()
  const res = await gitAction(`landing ${branch}`, () => api.land(repo.root, branch, target, strategy, message), { undoable: true })
  if (!res || res.conflicts) return false
  if (cleanup) {
    const wt = get().worktrees.find((w) => w.branch === branch)
    if (wt && !wt.main) await removeWorktree(wt.path, true)
  }
  return true
}

// ---------------------------------------------------------------- changes

export async function openDiff(path: string, opts: { rev: string; label: string; wt: string }) {
  await editor.open(path)
  const original = await api.show(opts.wt, opts.rev, relative(opts.wt, path)).catch(() => null)
  editor.setDiff(path, original ?? "", { rev: opts.rev, label: opts.label })
}

export async function openCommitFileDiff(
  wt: string,
  commitInfo: { hash: string; short: string; subject: string; parent: string | null },
  relPath: string,
) {
  const [before, after] = await Promise.all([
    commitInfo.parent ? api.show(wt, commitInfo.parent, relPath).catch(() => null) : Promise.resolve(null),
    api.show(wt, commitInfo.hash, relPath).catch(() => null),
  ])
  if (before === null && after === null) {
    toast("binary or unavailable file in this commit")
    return
  }
  set({
    editorOpen: true,
    commitPreview: {
      wt,
      hash: commitInfo.hash,
      short: commitInfo.short,
      subject: commitInfo.subject,
      file: relPath,
      before: before ?? "",
      after: after ?? "",
    },
  })
}

export function closeDiff(path: string) {
  editor.setDiff(path, null)
}

export async function discardFiles(wt: string, files: string[]) {
  const root = get().repo?.root
  if (!root || files.length === 0) return
  await editor.flush()
  await gitAction("discarding", () => api.discard(root, wt, files), { undoable: true })
  for (const f of files) void editor.external(`${wt}/${f}`)
}

export async function commit(wt: string, message: string, all: boolean) {
  await editor.flush()
  const res = await gitAction("committing", async () => `committed ${await api.commit(wt, message, all)}`, { op: "commit" })
  return res !== null
}

export async function addToGitignore(wt: string, pattern: string) {
  const root = get().repo?.root
  if (!root) return
  await editor.flush()
  await gitAction("updating .gitignore", () => api.addGitignore(root, wt, pattern, true), { undoable: true })
  const gi = `${wt}/.gitignore`
  if (editor.isOpen(gi)) void editor.external(gi)
  set((s) => ({ treeTick: s.treeTick + 1, dirtyDirs: [] }))
}

export async function applyGitignore(wt: string) {
  const root = get().repo?.root
  if (!root) return
  await editor.flush()
  await gitAction("applying .gitignore", () => api.applyGitignore(root, wt), { undoable: true })
  set((s) => ({ treeTick: s.treeTick + 1, dirtyDirs: [] }))
}

// ---------------------------------------------------------------- files

export async function openFile(path: string, line?: number) {
  await editor.open(path, line)
  if (line) editor.gotoLine(line)
}

export async function onFsChanged(paths: string[]) {
  const { worktrees, active, repo, files } = get()
  for (const p of paths) {
    if (editor.isOpen(p)) void editor.external(p)
    const w = worktreeFor(p, worktrees)
    if (w && repo?.isGit) refreshStatusSoon(w.path)
    if (active && within(active, p)) {
      pendingDirtyDirs.add(dirname(p))
      pendingDirtyDirs.add(p)
    } else if (files.includes(p)) {
      // Allow open media tabs from another worktree to live-refresh too.
      pendingDirtyDirs.add(p)
    }
  }
  if (pendingDirtyDirs.size > 0) bumpTree()
}

const pendingDirtyDirs = new Set<string>()
let treeTimer: ReturnType<typeof setTimeout> | undefined
function bumpTree() {
  clearTimeout(treeTimer)
  treeTimer = setTimeout(() => {
    const dirs = [...pendingDirtyDirs]
    pendingDirtyDirs.clear()
    set((s) => ({ treeTick: s.treeTick + 1, dirtyDirs: dirs }))
  }, 150)
}

// ---------------------------------------------------------------- notes

let notesKey: string | null = null

async function loadNotes(root: string) {
  notesKey = root
  try {
    const parsed = JSON.parse(await api.notesLoad(root))
    set({ notes: Array.isArray(parsed) ? parsed : [] })
  } catch {
    set({ notes: [] })
  }
}

let notesTimer: ReturnType<typeof setTimeout> | undefined
function saveNotes() {
  const key = notesKey
  if (!key) return
  clearTimeout(notesTimer)
  notesTimer = setTimeout(() => void api.notesSave(key, JSON.stringify(get().notes)).catch((e) => toast(String(e), { error: true })), 300)
}

export function addNote(text: string, source?: Note["source"], blank = false, comment?: string) {
  const clean = text.replace(/[ \t]+$/gm, "").replace(/^\n+|\n+$/g, "")
  const cleanComment = comment?.trim() || undefined
  if (!clean && !cleanComment && !blank) return
  const note: Note = { id: uid(), comment: cleanComment, text: clean, createdAt: Date.now(), source }
  set((s) => ({ notes: [note, ...s.notes] }))
  saveNotes()
  return note
}

export function updateNote(id: string, text: string, comment?: string) {
  const cleanComment = comment !== undefined ? comment.trim() || undefined : undefined
  set((s) => ({
    notes: s.notes.map((n) =>
      n.id === id ? { ...n, text, comment: comment !== undefined ? cleanComment : n.comment } : n,
    ),
  }))
  saveNotes()
}

export function deleteNote(id: string) {
  const note = get().notes.find((n) => n.id === id)
  set((s) => ({ notes: s.notes.filter((n) => n.id !== id) }))
  saveNotes()
  if (note)
    toast("note deleted", {
      action: {
        label: "undo",
        run: () => {
          set((s) => ({ notes: [note, ...s.notes].sort((a, b) => b.createdAt - a.createdAt) }))
          saveNotes()
        },
      },
    })
}

/** Captures the current selection (terminal or editor) into the inline Quick-Note composer so you can optionally annotate it. */
export async function saveSelectionAsNote() {
  const { focusArea, activeSession, sessions, worktrees } = get()
  if (focusArea === "editor") {
    const sel = editor.selection()
    const file = get().current
    if (sel && file) {
      const w = worktreeFor(file, worktrees)
      set({
        noteDraft: {
          text: sel.text,
          source: { from: "editor", file: w ? relative(w.path, file) : basename(file), line: sel.line, branch: w?.branch },
        },
      })
      return
    }
  }
  const term = liveTerminal(activeSession)
  const text = term?.getSelection() ?? ""
  if (!text.trim()) {
    toast("select some text first")
    return
  }
  const s = sessions.find((x) => x.id === activeSession)
  set({
    noteDraft: {
      text,
      source: {
        from: "terminal",
        title: s?.title,
        branch: s ? worktreeFor(s.cwd, worktrees)?.branch : null,
        agentId: s?.agentId,
        sessionId: s?.sessionId,
        cwd: s?.cwd,
      },
    },
  })
}

/** Creates a git worktree and immediately launches a forked agent session inside it. */
export async function createWorktreeWithFork(opts: {
  branch: string
  base: string | null
  sourceCwd: string
  agentId?: string
  sessionId?: string
  title?: string
  command?: string
}) {
  const path = await addAndActivateWorktree(opts.branch, opts.base)
  if (!path) return
  await forkSession({
    sourceCwd: opts.sourceCwd,
    targetCwd: path,
    agentId: opts.agentId,
    sessionId: opts.sessionId,
    title: opts.title ? `${opts.title} (${opts.branch})` : undefined,
    command: opts.command,
  })
}
