import { create } from "zustand"
import type { Branch, Check, RepoInfo, Status, Worktree } from "@/lib/api"
import { DEFAULT_PREFS, loadPrefs, savePrefs, type Prefs, type PreviewMode } from "@/lib/settings"
import { storage } from "@/lib/utils"

export type SidebarTab = "files" | "work" | "changes" | "search" | "notes"
export type TerminalDock = "right" | "bottom"
export type GitOp = "fetch" | "pull" | "push" | "commit" | "other"

/** A terminal tab. Remembered per repo; reopening reruns `command` (or resumes `sessionId`) in `cwd`. */
export type Session = {
  id: string
  title: string
  command: string
  cwd: string
  agentId?: string
  sessionId?: string
  /** True while this tab is still showing the inline CLI & session launcher. */
  draft?: boolean
}

export type SessionRuntime = {
  live: boolean
  /** Foreground program, when something other than the shell is running. */
  fg?: string
  /** Output is streaming in a tab you're not looking at. */
  busy?: boolean
  /** Output arrived since you last looked, and has since stopped. */
  unseen?: boolean
}

export type Note = {
  id: string
  /** Optional user annotation written on top of the captured snippet. */
  comment?: string
  text: string
  createdAt: number
  source?: {
    from: "terminal" | "editor" | "manual"
    title?: string
    branch?: string | null
    file?: string
    line?: number
    agentId?: string
    sessionId?: string
    cwd?: string
  }
}

export type NoteDraft = {
  text: string
  source?: Note["source"]
}

export type LiveSessionInfo = {
  id: string
  repoRoot: string
  repoName: string
  title: string
  command: string
  cwd: string
  fg?: string
  busy?: boolean
  unseen?: boolean
  startedAt: number
  expiresAt: number | null
}

export type Dialog =
  | { kind: "session"; cwd?: string }
  | { kind: "newBranch" }
  | { kind: "renameBranch"; from: string }
  | { kind: "worktree"; branch?: string }
  | {
      kind: "forkWorktree"
      sourceCwd: string
      agentId?: string
      sessionId?: string
      title?: string
      command?: string
    }
  | { kind: "land"; branch: string }
  | { kind: "quickopen" }
  | { kind: "oplog" }
  | null

export type DiffView = { rev: string; label: string }

export type CommitPreview = {
  wt: string
  hash: string
  short: string
  subject: string
  file: string
  before: string
  after: string
}

export type Toast = { id: number; message: string; error?: boolean; action?: { label: string; run: () => void } }

export type OsDropTarget =
  | { kind: "dir"; dir: string }
  | { kind: "terminal" }
  | { kind: "editor" }
  | { kind: "home" }
  | null

export type State = {
  dark: boolean
  repo: RepoInfo | null
  /** The worktree the file tree, changes and new tabs default to. */
  active: string | null
  worktrees: Worktree[]
  statuses: Record<string, Status>
  branches: Branch[]
  /** Branch work lands on (usually main). */
  target: string | null
  checks: Record<string, Check>
  gitBusy: string | null
  gitOp: GitOp | null
  /** True while either a manual or background `git fetch` is running. */
  gitFetching: boolean
  lastFetchedAt: number | null

  sidebarOpen: boolean
  sidebarTab: SidebarTab
  editorOpen: boolean
  terminalOpen: boolean
  terminalDock: TerminalDock
  settingsOpen: boolean
  focusArea: "editor" | "terminal"
  prefs: Prefs

  files: string[]
  current: string | null
  dirty: Record<string, boolean>
  diskChanged: Record<string, boolean>
  fileErrors: Record<string, string>
  diffs: Record<string, DiffView>
  previewOverrides: Record<string, PreviewMode>
  commitPreview: CommitPreview | null

  sessions: Session[]
  activeSession: string | null
  runtime: Record<string, SessionRuntime>
  /** All currently running PTY sessions across all repos (survives going Home / switching repos). */
  liveSessions: LiveSessionInfo[]

  notes: Note[]
  noteDraft: NoteDraft | null
  dialog: Dialog
  toast: Toast | null
  osDropTarget: OsDropTarget
  /** Bumped to make panels re-focus their main input. */
  focusTick: { commit: number; search: number }
  treeTick: number
  /** Specific directories that changed on disk (empty means full tree refresh). */
  dirtyDirs: string[]
  /** Bumped on edits to previewed/diffed/conflicted files. */
  editTick: number
}

export const useStore = create<State>(() => ({
  dark: document.documentElement.classList.contains("dark"),
  repo: null,
  active: null,
  worktrees: [],
  statuses: {},
  branches: [],
  target: null,
  checks: {},
  gitBusy: null,
  gitOp: null,
  gitFetching: false,
  lastFetchedAt: null,

  sidebarOpen: storage.get("metaxy:sidebarOpen", true),
  sidebarTab: storage.get<SidebarTab>("metaxy:sidebarTab:v2", "files"),
  editorOpen: storage.get("metaxy:editorOpen", true),
  terminalOpen: storage.get("metaxy:terminalOpen", true),
  terminalDock: storage.get<TerminalDock>("metaxy:terminalDock", "right"),
  settingsOpen: false,
  focusArea: "terminal",
  prefs: loadPrefs(),

  files: [],
  current: null,
  dirty: {},
  diskChanged: {},
  fileErrors: {},
  diffs: {},
  previewOverrides: {},
  commitPreview: null,

  sessions: [],
  activeSession: null,
  runtime: {},
  liveSessions: [],

  notes: [],
  noteDraft: null,
  dialog: null,
  toast: null,
  osDropTarget: null,
  focusTick: { commit: 0, search: 0 },
  treeTick: 0,
  dirtyDirs: [],
  editTick: 0,
}))

export const get = useStore.getState
export const set = useStore.setState

let syncingFromStorage = false

useStore.subscribe((s, prev) => {
  if (s.sidebarOpen !== prev.sidebarOpen) storage.set("metaxy:sidebarOpen", s.sidebarOpen)
  if (s.sidebarTab !== prev.sidebarTab) storage.set("metaxy:sidebarTab:v2", s.sidebarTab)
  if (s.editorOpen !== prev.editorOpen) storage.set("metaxy:editorOpen", s.editorOpen)
  if (s.terminalOpen !== prev.terminalOpen) storage.set("metaxy:terminalOpen", s.terminalOpen)
  if (s.terminalDock !== prev.terminalDock) storage.set("metaxy:terminalDock", s.terminalDock)
  if (!syncingFromStorage && s.prefs !== prev.prefs) savePrefs(s.prefs)
})

/** Re-reads shared prefs & theme from localStorage when modified in another Metaxy window. */
export function syncSharedSettingsFromStorage() {
  syncingFromStorage = true
  try {
    const nextPrefs = loadPrefs()
    if (JSON.stringify(nextPrefs) !== JSON.stringify(get().prefs)) {
      set({ prefs: nextPrefs })
    }
    try {
      const savedTheme = localStorage.getItem("metaxy:theme")
      if (savedTheme === "dark" || savedTheme === "light") {
        const nextDark = savedTheme === "dark"
        if (nextDark !== get().dark) {
          document.documentElement.classList.toggle("dark", nextDark)
          set({ dark: nextDark })
        }
      }
    } catch {}
  } finally {
    syncingFromStorage = false
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key === "metaxy:prefs" || e.key === "metaxy:theme" || e.key === null) {
      syncSharedSettingsFromStorage()
    }
  })
}

export function updatePrefs(patch: Partial<Prefs>) {
  set((s) => ({ prefs: { ...s.prefs, ...patch } }))
}

export function resetPrefs() {
  set({ prefs: { ...DEFAULT_PREFS } })
}

export function setTheme(dark: boolean) {
  document.documentElement.classList.toggle("dark", dark)
  try {
    localStorage.setItem("metaxy:theme", dark ? "dark" : "light")
  } catch {}
  set({ dark })
}

let toastId = 0
let toastTimer: ReturnType<typeof setTimeout> | undefined

export function toast(message: string, opts: { error?: boolean; action?: Toast["action"]; ms?: number } = {}) {
  const id = ++toastId
  set({ toast: { id, message, error: opts.error, action: opts.action } })
  clearTimeout(toastTimer)
  toastTimer = setTimeout(
    () => {
      if (get().toast?.id === id) set({ toast: null })
    },
    opts.ms ?? (opts.error ? 9000 : opts.action ? 7000 : 3500),
  )
}

export function showTab(tab: SidebarTab) {
  set({ sidebarTab: tab, sidebarOpen: true })
}

export function moveFile(fromIndex: number, toIndex: number) {
  set((s) => {
    if (fromIndex < 0 || fromIndex >= s.files.length) return {}
    const list = [...s.files]
    const [item] = list.splice(fromIndex, 1)
    const clamped = Math.max(0, Math.min(toIndex, list.length))
    list.splice(clamped, 0, item)
    return { files: list }
  })
}

/** The worktree that contains a path (worktrees are kept sorted by descending path length for zero-alloc lookup). */
export function worktreeFor(path: string, worktrees = get().worktrees): Worktree | undefined {
  return worktrees.find((w) => path === w.path || path.startsWith(w.path + "/"))
}

export function branchLabel(w: Worktree | undefined) {
  if (!w) return null
  return w.branch ?? (w.head ? `detached ${w.head.slice(0, 7)}` : "no commits")
}
