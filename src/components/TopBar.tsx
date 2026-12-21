import { Check, ChevronDown, Code2, FolderGit2, GitBranch, Loader2, PanelLeft, Plus, Settings, TerminalSquare } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import logoHybrid from "@/assets/logo-hybrid.svg"
import { Button } from "@/components/ui/button"
import { api, type Branch, type Worktree } from "@/lib/api"
import { popup } from "@/lib/contextMenu"
import { formatAccelerator, useKeybinds } from "@/lib/keybinds"
import { cn, tildify } from "@/lib/utils"
import { branchLabel, get, set, toast, useStore } from "@/store"
import { killAllSessions, newSession, openLauncherTab } from "@/terminal/sessions"
import { closeRepo, gitAction, removeWorktree, setActive } from "@/workspace"

function WorktreeSwitcher() {
  const repoRoot = useStore((s) => s.repo?.root)
  const worktrees = useStore((s) => s.worktrees)
  const branches = useStore((s) => s.branches)
  const active = useStore((s) => s.active)
  const statuses = useStore((s) => s.statuses)
  const isGit = useStore((s) => s.repo?.isGit)
  const keybinds = useKeybinds()
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState("")
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) {
      setFilter("")
      return
    }
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false)
    window.addEventListener("mousedown", close)
    window.addEventListener("keydown", onKey)
    return () => {
      window.removeEventListener("mousedown", close)
      window.removeEventListener("keydown", onKey)
    }
  }, [open])

  const localBranches = useMemo(() => branches.filter((b) => !b.remote), [branches])
  const remoteBranches = useMemo(() => {
    const localSet = new Set(localBranches.map((b) => b.name))
    return branches.filter((b) => b.remote && !localSet.has(b.name.replace(/^[^/]+\//, "")))
  }, [branches, localBranches])

  if (!isGit || !repoRoot || !active) return null
  const current = worktrees.find((w) => w.path === active)
  const currentBranch = current?.branch ?? statuses[active]?.branch ?? null
  const op = statuses[active]?.operation

  const hasMultiWorktrees = worktrees.length > 1
  const q = filter.trim().toLowerCase()
  const visibleLocal = hasMultiWorktrees ? localBranches.filter((b) => !b.worktree) : localBranches
  const filteredLocal = q ? visibleLocal.filter((b) => b.name.toLowerCase().includes(q)) : visibleLocal
  const filteredRemote = q ? remoteBranches.filter((b) => b.name.toLowerCase().includes(q)) : remoteBranches.slice(0, 8)
  const filteredWorktrees = q
    ? worktrees.filter((w) => (branchLabel(w) ?? "").toLowerCase().includes(q) || w.path.toLowerCase().includes(q))
    : worktrees

  const worktreeContextMenu = (w: Worktree) => {
    void popup([
      Boolean(w.branch) && {
        label: `Rename ${w.branch}…`,
        action: () => {
          setOpen(false)
          set({ dialog: { kind: "renameBranch", from: w.branch! } })
        },
      },
      Boolean(w.branch) && {
        label: "Copy Branch Name",
        action: () => void api.copyText(w.branch!).then(() => toast("copied branch name")),
      },
      Boolean(w.branch) && "-",
      { label: "Reveal Folder in Finder", action: () => void api.reveal(w.path) },
      { label: "Copy Folder Path", action: () => void api.copyText(w.path).then(() => toast("copied folder path")) },
      !w.main && "-",
      !w.main && {
        label: "Remove Worktree…",
        action: () => {
          setOpen(false)
          void removeWorktree(w.path, false)
        },
      },
      !w.main &&
        Boolean(w.branch) && {
          label: "Remove Worktree and Branch…",
          action: () => {
            setOpen(false)
            void removeWorktree(w.path, true)
          },
        },
    ])
  }

  const switchToBranch = (b: Branch) => {
    setOpen(false)
    if (b.worktree) {
      setActive(b.worktree)
      return
    }
    const targetName = b.remote ? b.name.replace(/^[^/]+\//, "") : b.name
    if (targetName === currentBranch) return
    void gitAction(`switching to ${targetName}`, () => api.switchBranch(repoRoot, active, targetName), { undoable: true })
  }

  const branchContextMenu = (b: Branch) => {
    const shortName = b.remote ? b.name.replace(/^[^/]+\//, "") : b.name
    void popup([
      !b.worktree && {
        label: `Switch to ${shortName}`,
        action: () => switchToBranch(b),
      },
      {
        label: "Open in New Worktree",
        action: () => {
          setOpen(false)
          set({ dialog: { kind: "worktree", branch: shortName } })
        },
      },
      !b.remote && {
        label: "Rename Branch…",
        action: () => {
          setOpen(false)
          set({ dialog: { kind: "renameBranch", from: b.name } })
        },
      },
      "-",
      { label: "Copy Branch Name", action: () => void api.copyText(b.name).then(() => toast("copied branch name")) },
      !b.remote && !b.worktree && "-",
      !b.remote &&
        !b.worktree && {
          label: "Delete Branch",
          action: () => {
            setOpen(false)
            void gitAction(`deleting ${b.name}`, () => api.branchDelete(repoRoot, b.name), { undoable: true })
          },
        },
    ])
  }

  const showFilter = localBranches.length + remoteBranches.length + worktrees.length > 6

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          void popup([
            Boolean(currentBranch) && {
              label: `Rename ${currentBranch}…`,
              action: () => set({ dialog: { kind: "renameBranch", from: currentBranch! } }),
            },
            Boolean(currentBranch) && {
              label: "Copy Branch Name",
              action: () => void api.copyText(currentBranch!).then(() => toast("copied branch name")),
            },
            Boolean(currentBranch) && "-",
            { label: "New Branch…", action: () => set({ dialog: { kind: "newBranch" } }) },
            { label: "New Worktree…", action: () => set({ dialog: { kind: "worktree" } }) },
          ])
        }}
        title="Switch branch or worktree (right-click for branch actions)"
        className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <GitBranch className="h-3.5 w-3.5 shrink-0" />
        <span className="max-w-[220px] truncate">{branchLabel(current) ?? currentBranch ?? "…"}</span>
        {op && <span className="text-[11px] text-warning">{op.kind}</span>}
        <ChevronDown className="h-3 w-3 opacity-60" />
      </button>
      {open && (
        <div className="absolute left-0 top-full z-40 mt-1 flex max-h-[70vh] w-80 flex-col overflow-hidden rounded-lg border bg-background shadow-xl">
          {showFilter && (
            <div className="border-b p-2">
              <input
                autoFocus
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter branches…"
                spellCheck={false}
                className="w-full rounded-md border bg-muted/25 px-2.5 py-1 text-xs placeholder:text-muted-foreground/50 focus:outline-none focus:ring-1 focus:ring-ring"
              />
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-y-auto py-1">
            {hasMultiWorktrees && filteredWorktrees.length > 0 && (
              <div>
                <p className="px-3 py-1 text-[10px] uppercase tracking-wider text-muted-foreground/60">Worktrees</p>
                {filteredWorktrees.map((w) => (
                  <button
                    key={w.path}
                    onClick={() => {
                      setActive(w.path)
                      setOpen(false)
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      worktreeContextMenu(w)
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent"
                  >
                    <Check className={cn("h-3.5 w-3.5 shrink-0", w.path === active ? "opacity-100" : "opacity-0")} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium">{branchLabel(w)}</span>
                      <span className="block truncate text-[10.5px] text-muted-foreground/65">{tildify(w.path)}</span>
                    </span>
                    {(statuses[w.path]?.files.length ?? 0) > 0 && (
                      <span className="text-[10.5px] tabular-nums text-muted-foreground">{statuses[w.path].files.length}</span>
                    )}
                  </button>
                ))}
              </div>
            )}

            {(!hasMultiWorktrees || filteredLocal.length > 0) && (
              <div className={cn(hasMultiWorktrees && filteredWorktrees.length > 0 && "mt-1 border-t pt-1")}>
                <p className="px-3 py-1 text-[10px] uppercase tracking-wider text-muted-foreground/60">
                  {hasMultiWorktrees ? "Other branches" : "Branches"}
                </p>
                {filteredLocal.length === 0 ? (
                  <p className="px-3 py-1.5 text-xs text-muted-foreground/60">
                    {localBranches.length === 0 ? "No commits yet" : "No matching branches"}
                  </p>
                ) : (
                  filteredLocal.map((b) => {
                    const isCurrent = b.name === currentBranch
                    return (
                      <button
                        key={b.name}
                        onClick={() => switchToBranch(b)}
                        onContextMenu={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          branchContextMenu(b)
                        }}
                        title={`Switch to ${b.name}`}
                        className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent"
                      >
                        <Check className={cn("h-3.5 w-3.5 shrink-0", isCurrent ? "opacity-100" : "opacity-0")} />
                        <span className={cn("min-w-0 flex-1 truncate text-xs", isCurrent && "font-medium text-foreground")}>{b.name}</span>
                      </button>
                    )
                  })
                )}
              </div>
            )}

            {filteredRemote.length > 0 && (
              <div className="mt-1 border-t pt-1">
                <p className="px-3 py-1 text-[10px] uppercase tracking-wider text-muted-foreground/60">Remote</p>
                {filteredRemote.map((b) => (
                  <button
                    key={b.name}
                    onClick={() => switchToBranch(b)}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      branchContextMenu(b)
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent"
                  >
                    <span className="h-3.5 w-3.5 shrink-0" />
                    <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{b.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="border-t py-1">
            <button
              onClick={() => {
                setOpen(false)
                set({ dialog: { kind: "newBranch" } })
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>New branch…</span>
            </button>
            <button
              onClick={() => {
                setOpen(false)
                set({ dialog: { kind: "worktree" } })
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <FolderGit2 className="h-3.5 w-3.5" />
              <span>New worktree…</span>
              <span className="ml-auto text-[10.5px] text-muted-foreground/60">{formatAccelerator(keybinds.newWorktree)}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export function TopBar() {
  const name = useStore((s) => s.repo?.name)
  const root = useStore((s) => s.repo?.root)
  const active = useStore((s) => s.active)
  const isGit = useStore((s) => s.repo?.isGit)
  const sidebarOpen = useStore((s) => s.sidebarOpen)
  const editorOpen = useStore((s) => s.editorOpen)
  const terminalOpen = useStore((s) => s.terminalOpen)
  const dark = useStore((s) => s.dark)
  const busy = useStore((s) => s.gitBusy)
  const liveCount = useStore((s) => Object.values(s.runtime).filter((r) => r.live).length)
  const keybinds = useKeybinds()

  return (
    <header data-tauri-drag-region className="flex h-11 shrink-0 items-center gap-2 border-b pl-[84px] pr-2">
      <Button
        size="icon"
        onClick={() => set({ sidebarOpen: !sidebarOpen })}
        title={`${sidebarOpen ? "Hide" : "Show"} sidebar (${formatAccelerator(keybinds.toggleSidebar)})`}
        aria-label="Toggle sidebar"
        className={cn(!sidebarOpen && "text-foreground")}
      >
        <PanelLeft />
      </Button>
      <button
        onClick={() => void closeRepo()}
        title={`Back to Metaxy (${formatAccelerator(keybinds.closeFolder)})`}
        aria-label="Back to Metaxy"
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-opacity hover:opacity-80"
      >
        <img
          src={logoHybrid}
          alt="Metaxy"
          draggable={false}
          className={cn("h-[18px] w-[18px] select-none", !dark && "invert")}
        />
      </button>
      <div
        data-tauri-drag-region
        onContextMenu={(e) => {
          const targetDir = active ?? root
          if (!targetDir) return
          e.preventDefault()
          void popup([
            { label: "Reveal Folder in Finder", action: () => void api.reveal(targetDir) },
            { label: "Copy Folder Path", action: () => void api.copyText(targetDir).then(() => toast("copied folder path")) },
            "-",
            { label: "New Shell Here", action: () => void newSession({ cwd: targetDir }) },
            { label: "Open in New Window", action: () => void api.newWindow(targetDir) },
          ])
        }}
        className="flex min-w-0 items-center gap-1.5"
      >
        <span className="truncate text-sm font-medium">{name}</span>
        {isGit && <span className="text-muted-foreground/40">/</span>}
        <WorktreeSwitcher />
      </div>

      <div data-tauri-drag-region className="flex-1 self-stretch" />

      {busy && (
        <span className="mr-1 flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" />
          {busy}
        </span>
      )}

      <Button
        size="icon"
        active={editorOpen}
        title={`${editorOpen ? "Hide" : "Show"} editor (${formatAccelerator(keybinds.toggleEditor)})`}
        aria-label="Toggle editor"
        onClick={() => set({ editorOpen: !editorOpen })}
      >
        <Code2 />
      </Button>
      <Button
        size="icon"
        active={terminalOpen}
        title={`${terminalOpen ? "Hide" : "Show"} terminal${!terminalOpen && liveCount > 0 ? ` (${liveCount} running)` : ""} (${formatAccelerator(keybinds.toggleTerminal)})`}
        aria-label="Toggle terminal"
        className="relative"
        onClick={() => set({ terminalOpen: !terminalOpen })}
        onContextMenu={(e) => {
          e.preventDefault()
          void popup([
            { label: terminalOpen ? "Hide Terminal" : "Show Terminal", action: () => set({ terminalOpen: !terminalOpen }) },
            { label: "New Tab…", action: () => openLauncherTab() },
            {
              label: "New Shell",
              action: () => {
                const cwd = get().active
                if (cwd) void newSession({ cwd })
              },
            },
            "-",
            {
              label: liveCount > 0 ? `Kill All Terminals (${liveCount})` : "Kill All Terminals",
              enabled: liveCount > 0,
              action: () => {
                killAllSessions()
                set({ terminalOpen: false })
                toast("killed all terminals")
              },
            },
          ])
        }}
      >
        <TerminalSquare />
        {!terminalOpen && liveCount > 0 && <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-added" />}
      </Button>
      <Button
        size="icon"
        title={`Settings (${formatAccelerator(keybinds.settings)})`}
        aria-label="Settings"
        onClick={() => set({ settingsOpen: true })}
      >
        <Settings />
      </Button>
    </header>
  )
}
