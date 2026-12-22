import { ask } from "@tauri-apps/plugin-dialog"
import {
  ChevronDown,
  CornerDownLeft,
  GitBranch,
  GitFork,
  PanelBottom,
  PanelRight,
  Plus,
  RotateCcw,
  StickyNote,
  Terminal,
  Trash2,
  X,
} from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { CliIcon } from "@/components/CliIcon"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/modal"
import { api, type DiscoveredSession } from "@/lib/api"
import { buildCliCommand, getCli, inferCli, useClis, type Cli } from "@/lib/clis"
import { popup } from "@/lib/contextMenu"
import { formatAccelerator, useKeybinds } from "@/lib/keybinds"
import { useTabReorder } from "@/lib/useTabReorder"
import { basename, cn, mod, tildify } from "@/lib/utils"
import { branchLabel, set, toast, useStore, worktreeFor, type Session, type TerminalDock } from "@/store"
import {
  activateSession,
  closeSession,
  forkSession,
  getTerminalSelection,
  launchInTab,
  linkSession,
  liveTerminal,
  moveSession,
  mountSession,
  newSession,
  onTerminalSelection,
  openLauncherTab,
  pasteInto,
  renameSession,
  wakeSession,
} from "@/terminal/sessions"
import { saveSelectionAsNote } from "@/workspace"

const DOCK_OPTIONS: { value: TerminalDock; label: string; Icon: typeof PanelRight }[] = [
  { value: "right", label: "Dock right", Icon: PanelRight },
  { value: "bottom", label: "Dock bottom", Icon: PanelBottom },
]

function shortAgo(ts: number): string {
  if (!ts) return ""
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (s < 60) return "now"
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86400)}d`
}

function discoveryRoots(): string[] {
  const { active, repo, worktrees } = useStore.getState()
  const setRoots = new Set<string>()
  if (active) setRoots.add(active)
  if (repo?.root) setRoots.add(repo.root)
  for (const w of worktrees) setRoots.add(w.path)
  return [...setRoots]
}

async function confirmClose(s: Session) {
  if (s.draft) {
    closeSession(s.id)
    return
  }
  const { runtime, prefs } = useStore.getState()
  const fg = runtime[s.id]?.fg
  if (
    prefs.confirmCloseRunning &&
    fg &&
    !(await ask(`${fg} is still running in ${s.title}. Close it anyway?`, { title: "Close tab", kind: "warning", okLabel: "Close" }))
  )
    return
  closeSession(s.id)
}

function openForkWorktreeDialog(s: Session, fg?: string) {
  const cli = inferCli({ agentId: s.agentId, command: s.command, fg })
  set({
    dialog: {
      kind: "forkWorktree",
      sourceCwd: s.cwd,
      agentId: cli?.id ?? s.agentId,
      sessionId: s.sessionId,
      title: s.title,
      command: s.command,
    },
  })
}

function LinkSessionBar({ s, onDone }: { s: Session; onDone: () => void }) {
  const clis = useClis()
  const [agentId, setAgentId] = useState(s.agentId ?? clis[0]?.id ?? "")
  const [sid, setSid] = useState(s.sessionId ?? "")

  const save = () => {
    linkSession(s.id, agentId || undefined, sid)
    toast(sid.trim() ? "linked session id" : "cleared session id")
    onDone()
  }

  return (
    <div className="flex shrink-0 items-center gap-1.5 border-b bg-muted/25 px-2.5 py-1.5 text-xs">
      <span className="shrink-0 text-muted-foreground">Session:</span>
      <select
        value={agentId}
        onChange={(e) => setAgentId(e.target.value)}
        className="h-6 rounded border bg-background px-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
      >
        <option value="">Shell</option>
        {clis.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <input
        autoFocus
        value={sid}
        onChange={(e) => setSid(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") save()
          if (e.key === "Escape") onDone()
        }}
        placeholder="session id (paste or leave blank)"
        className="h-6 min-w-0 flex-1 rounded border bg-background px-2 font-mono text-[11px] placeholder:font-sans placeholder:text-muted-foreground/50 focus:outline-none focus:ring-1 focus:ring-ring"
      />
      <Button size="sm" onClick={save} className="h-6 px-2 text-[11px]">
        Save
      </Button>
      <Button size="icon-sm" onClick={onDone} title="Cancel">
        <X className="!size-3" />
      </Button>
    </div>
  )
}

function Tab({
  s,
  index,
  isDragging,
  dropEdge,
  suppressClickRef,
  onStartDrag,
  onLink,
}: {
  s: Session
  index: number
  isDragging: boolean
  dropEdge: "left" | "right" | null
  suppressClickRef: React.MutableRefObject<boolean>
  onStartDrag: (e: React.PointerEvent, index: number, label: string) => void
  onLink: () => void
}) {
  const active = useStore((st) => st.activeSession === s.id)
  const rt = useStore((st) => st.runtime[s.id])
  const isGit = useStore((st) => !!st.repo?.isGit)
  const multi = useStore((st) => st.worktrees.length > 1)
  const branch = useStore((st) => (!s.draft && multi ? branchLabel(worktreeFor(s.cwd, st.worktrees)) : null))
  const [renaming, setRenaming] = useState(false)

  const cli = !s.draft ? inferCli({ agentId: s.agentId, command: s.command, fg: rt?.fg }) : undefined

  const menu = () => {
    if (s.draft) {
      void popup([{ label: "Close Tab", action: () => closeSession(s.id) }])
      return
    }
    void popup([
      Boolean(cli) && {
        label: "Fork Session Here",
        action: () =>
          void forkSession({
            sourceCwd: s.cwd,
            agentId: cli?.id ?? s.agentId,
            sessionId: s.sessionId,
            title: s.title,
            command: s.command,
            fg: rt?.fg,
          }).catch((e) => toast(String(e), { error: true })),
      },
      Boolean(cli && isGit) && {
        label: "Fork into New Worktree…",
        action: () => openForkWorktreeDialog(s, rt?.fg),
      },
      Boolean(cli) && "-",
      { label: "Rename…", action: () => setRenaming(true) },
      { label: s.sessionId ? "Edit Session ID…" : "Link Session ID…", action: onLink },
      Boolean(s.sessionId) && {
        label: "Copy Session ID",
        action: () => {
          void api.copyText(s.sessionId!)
          toast("copied session id")
        },
      },
      "-",
      { label: "Duplicate", action: () => void newSession({ cwd: s.cwd, command: s.command, title: s.title, agentId: s.agentId }) },
      { label: "New Shell in Same Folder", action: () => void newSession({ cwd: s.cwd }) },
      "-",
      { label: "Reveal Folder in Finder", action: () => void api.reveal(s.cwd) },
      { label: "Copy Folder Path", action: () => void api.copyText(s.cwd) },
      "-",
      { label: "Close Tab", action: () => void confirmClose(s) },
    ])
  }

  const hasDot = !s.draft && (rt?.busy || rt?.unseen)
  const tip = s.draft
    ? "Choose a CLI or resume a past session"
    : [s.command || "shell", tildify(s.cwd), s.sessionId ? `id: ${s.sessionId.slice(0, 8)}…` : null, !rt?.live ? "sleeping" : null]
        .filter(Boolean)
        .join(" · ")

  return (
    <div
      data-reorder-idx={index}
      onPointerDown={(e) => !renaming && onStartDrag(e, index, s.title)}
      onClick={() => {
        if (suppressClickRef.current) return
        activateSession(s.id)
      }}
      onDoubleClick={(e) => {
        if (s.draft) return
        e.stopPropagation()
        setRenaming(true)
      }}
      onMouseDown={(e) => e.button === 1 && void confirmClose(s)}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
        menu()
      }}
      title={tip}
      className={cn(
        "group relative flex h-6 shrink-0 cursor-pointer select-none items-center gap-1.5 rounded-md px-2 text-xs transition-colors",
        active ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
        !s.draft && !rt?.live && "opacity-65",
        isDragging && "opacity-35",
      )}
    >
      {dropEdge === "left" && <span className="pointer-events-none absolute -left-0.5 inset-y-0.5 w-0.5 rounded-full bg-foreground/80" />}
      {dropEdge === "right" && <span className="pointer-events-none absolute -right-0.5 inset-y-0.5 w-0.5 rounded-full bg-foreground/80" />}
      {s.draft ? <Plus className="h-3 w-3 shrink-0" /> : <CliIcon id={cli?.discover ?? cli?.id} className="h-3 w-3" />}
      {renaming ? (
        <input
          autoFocus
          defaultValue={s.title}
          onClick={(e) => e.stopPropagation()}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={(e) => {
            renameSession(s.id, e.currentTarget.value)
            setRenaming(false)
          }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === "Enter") e.currentTarget.blur()
            if (e.key === "Escape") setRenaming(false)
          }}
          className="h-4 w-24 rounded border bg-background px-1 text-xs text-foreground focus:outline-none"
        />
      ) : (
        <span className="max-w-[150px] truncate">{s.title}</span>
      )}
      {branch && <span className="max-w-[72px] truncate text-[10px] text-muted-foreground/60">{branch}</span>}
      <span className="relative ml-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center">
        {!s.draft && rt?.busy && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-muted-foreground/70 group-hover:hidden" />}
        {!s.draft && !rt?.busy && rt?.unseen && <span className="h-1.5 w-1.5 rounded-full bg-foreground group-hover:hidden" />}
        <button
          onClick={(e) => {
            e.stopPropagation()
            void confirmClose(s)
          }}
          className={cn(
            "items-center justify-center rounded text-muted-foreground/60 hover:text-foreground",
            hasDot ? "hidden group-hover:flex" : "flex",
          )}
          title="Close tab"
        >
          <X className="h-3 w-3" />
        </button>
      </span>
    </div>
  )
}

function Sleeping({ s }: { s: Session }) {
  const w = useStore((st) => worktreeFor(s.cwd, st.worktrees))
  const cli = getCli(s.agentId)
  const suggestedCmd =
    cli && (s.sessionId || cli.continueCommand)
      ? buildCliCommand(cli, { sessionId: s.sessionId, isResume: true })
      : s.command
  const [command, setCommand] = useState(suggestedCmd)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setCommand(suggestedCmd), [s.id, suggestedCmd])
  const run = async (cmd: string) => {
    try {
      await wakeSession(s.id, cmd)
    } catch (e) {
      setError(String(e))
    }
  }
  return (
    <div className="flex h-full items-center justify-center p-6">
      <form
        className="w-full max-w-md"
        onSubmit={(e) => {
          e.preventDefault()
          void run(command)
        }}
      >
        <p className="text-sm font-medium">{s.title}</p>
        <p className="mt-0.5 truncate text-xs text-muted-foreground">
          {tildify(s.cwd)}
          {w?.branch ? ` · ${w.branch}` : ""}
        </p>
        <div className="mt-4 flex items-center gap-2 rounded-lg border bg-muted/30 px-3 py-2 focus-within:ring-1 focus-within:ring-ring">
          <span className="font-mono text-xs text-muted-foreground">$</span>
          <input
            autoFocus
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder="shell"
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent font-mono text-[13px] placeholder:text-muted-foreground/50 focus:outline-none"
          />
          <Kbd>↵</Kbd>
        </div>
        <p className="mt-2 text-[11px] text-muted-foreground/70">
          {s.sessionId
            ? `Linked session ${s.sessionId.slice(0, 8)}… — press Enter to resume, or edit the command.`
            : "This tab was open last time. Edit the command first if you want, or clear it for a plain shell."}
        </p>
        {error && <p className="selectable mt-2 text-xs text-destructive">{error}</p>}
        <div className="mt-4 flex gap-2">
          <Button type="submit" size="sm" variant="default">
            {s.sessionId ? "resume" : "run"}
          </Button>
          {cli && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                void forkSession({
                  sourceCwd: s.cwd,
                  agentId: cli.id,
                  sessionId: s.sessionId,
                  title: s.title,
                  command: s.command,
                }).catch((e) => setError(String(e)))
              }
            >
              <GitFork className="!size-3" />
              fork
            </Button>
          )}
          <Button type="button" size="sm" variant="outline" onClick={() => void run("")}>
            shell only
          </Button>
          <Button type="button" size="sm" onClick={() => closeSession(s.id)}>
            close tab
          </Button>
        </div>
      </form>
    </div>
  )
}

/** First-class full-pane CLI & session launcher shown in new draft tabs (or when 0 tabs are open). */
function SessionLauncher({ draftTab }: { draftTab?: Session }) {
  const activeCwd = useStore((s) => s.active)
  const repoRoot = useStore((s) => s.repo?.root)
  const isGit = useStore((s) => !!s.repo?.isGit)
  const worktrees = useStore((s) => s.worktrees)
  const sessionsCount = useStore((s) => s.sessions.length)
  const clis = useClis()

  const [cwd, setCwd] = useState(draftTab?.cwd || activeCwd || repoRoot || "")
  const [query, setQuery] = useState("")
  const [discovered, setDiscovered] = useState<DiscoveredSession[]>([])
  const [loading, setLoading] = useState(true)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setCwd(draftTab?.cwd || activeCwd || repoRoot || "")
  }, [draftTab?.id, draftTab?.cwd, activeCwd, repoRoot])

  useEffect(() => {
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [draftTab?.id])

  useEffect(() => {
    let alive = true
    setLoading(true)
    void api
      .discoverAgentSessions(discoveryRoots())
      .then((list) => alive && setDiscovered(list))
      .catch(() => alive && setDiscovered([]))
      .finally(() => alive && setLoading(false))
    return () => {
      alive = false
    }
  }, [activeCwd, repoRoot, draftTab?.id])

  const q = query.trim().toLowerCase()

  const filteredClis = useMemo(() => {
    const items: { key: string; name: string; command: string; cli?: Cli }[] = [
      ...clis.map((c) => ({ key: c.id, name: c.name, command: c.command, cli: c })),
      { key: "shell", name: "Shell", command: "interactive shell" },
    ]
    if (!q) return items
    return items.filter((it) => it.name.toLowerCase().includes(q) || it.command.toLowerCase().includes(q))
  }, [clis, q])

  const deleteDiscovered = async (s: DiscoveredSession) => {
    const ok = await ask(`Delete "${s.title}" (${s.agent})?`, {
      title: "Delete session",
      kind: "warning",
      okLabel: "Delete",
    })
    if (!ok) return
    try {
      await api.deleteAgentSession(s.agent, s.sessionId, s.cwd)
      setDiscovered((list) => list.filter((x) => !(x.agent === s.agent && x.sessionId === s.sessionId)))
      toast(`deleted ${s.agent} session`)
    } catch (e) {
      toast(String(e).replace(/^Error: /, ""), { error: true })
    }
  }

  const filteredSessions = useMemo(() => {
    if (!q) return discovered.slice(0, 12)
    return discovered
      .filter(
        (s) =>
          s.title.toLowerCase().includes(q) ||
          s.agent.toLowerCase().includes(q) ||
          s.sessionId.toLowerCase().includes(q),
      )
      .slice(0, 12)
  }, [discovered, q])

  const start = async (opts: {
    cwd: string
    command?: string
    title?: string
    agentId?: string
    sessionId?: string
    isResume?: boolean
  }) => {
    try {
      if (draftTab) await launchInTab(draftTab.id, opts)
      else await newSession(opts)
    } catch (e) {
      toast(String(e), { error: true })
    }
  }

  const startCli = (item: { key: string; name: string; cli?: Cli }) => {
    if (!cwd) return
    if (item.cli) {
      void start({ cwd, agentId: item.cli.id })
    } else {
      void start({ cwd, command: "", title: "shell" })
    }
  }

  const resumeSession = (s: DiscoveredSession) => {
    const profile = clis.find((c) => c.discover === s.agent) ?? clis.find((c) => c.id === s.agent)
    const title = s.title.length > 22 ? `${s.title.slice(0, 21)}…` : s.title
    void start({
      cwd: s.cwd,
      agentId: profile?.id ?? s.agent,
      sessionId: s.sessionId,
      title,
      isResume: true,
    })
  }

  const forkDiscovered = (s: DiscoveredSession) => {
    const profile = clis.find((c) => c.discover === s.agent) ?? clis.find((c) => c.id === s.agent)
    const title = s.title.length > 18 ? `${s.title.slice(0, 17)}…` : s.title
    void forkSession({
      sourceCwd: s.cwd,
      agentId: profile?.id ?? s.agent,
      sessionId: s.sessionId,
      title,
      draftTabId: draftTab?.id,
    }).catch((e) => toast(String(e), { error: true }))
  }

  const runCustomOrFirst = () => {
    const raw = query.trim()
    if (!raw) {
      if (filteredClis[0]) startCli(filteredClis[0])
      return
    }
    const exactCli = filteredClis.find(
      (c) => c.name.toLowerCase() === raw.toLowerCase() || c.command.toLowerCase() === raw.toLowerCase(),
    )
    if (exactCli) {
      startCli(exactCli)
      return
    }
    if (filteredClis.length === 1 && filteredSessions.length === 0) {
      startCli(filteredClis[0])
      return
    }
    if (filteredClis.length === 0 && filteredSessions.length === 1) {
      resumeSession(filteredSessions[0])
      return
    }
    if (!cwd) return
    void start({ cwd, command: raw })
  }

  const currentWt = worktreeFor(cwd, worktrees)

  return (
    <div className="flex h-full flex-col overflow-y-auto px-6 py-7">
      <div className="mx-auto flex w-full max-w-lg flex-col">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm font-medium text-foreground">Start a session</h2>
            <p className="mt-0.5 truncate text-xs text-muted-foreground">
              {branchLabel(currentWt) ?? tildify(cwd)}
            </p>
          </div>
          {worktrees.length > 1 && (
            <div className="flex shrink-0 items-center gap-1.5 rounded-md border bg-muted/30 px-2 py-1">
              <GitBranch className="h-3 w-3 text-muted-foreground" />
              <select
                value={cwd}
                onChange={(e) => setCwd(e.target.value)}
                title="Worktree folder"
                className="max-w-[160px] bg-transparent text-xs text-foreground focus:outline-none"
              >
                {worktrees.map((w) => (
                  <option key={w.path} value={w.path}>
                    {branchLabel(w)}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Command / filter bar */}
        <form
          onSubmit={(e) => {
            e.preventDefault()
            runCustomOrFirst()
          }}
          className="mt-4 flex items-center gap-2 rounded-lg border bg-muted/25 px-3 py-2 focus-within:ring-1 focus-within:ring-ring"
        >
          <span className="font-mono text-xs text-muted-foreground">$</span>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && draftTab && sessionsCount > 1) {
                e.preventDefault()
                closeSession(draftTab.id)
              } else if (!query && /^[1-9]$/.test(e.key)) {
                const idx = Number(e.key) - 1
                if (filteredClis[idx]) {
                  e.preventDefault()
                  startCli(filteredClis[idx])
                }
              }
            }}
            placeholder="Pick a CLI, filter past sessions, or run any command…"
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent font-mono text-[13px] placeholder:font-sans placeholder:text-muted-foreground/50 focus:outline-none"
          />
          <Kbd>↵</Kbd>
        </form>

        {/* First-class CLI grid */}
        {filteredClis.length > 0 && (
          <div className="mt-5">
            <p className="pb-2 text-[11px] uppercase tracking-wider text-muted-foreground/60">Agents &amp; Shell</p>
            <div className="grid grid-cols-2 gap-2">
              {filteredClis.map((it, i) => (
                <button
                  key={it.key}
                  type="button"
                  onClick={() => startCli(it)}
                  className="group flex items-center gap-2.5 rounded-lg border bg-muted/20 px-3 py-2.5 text-left transition-colors hover:border-foreground/25 hover:bg-accent"
                >
                  <CliIcon id={it.cli?.discover ?? it.cli?.id} className="h-5 w-5" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium text-foreground">{it.name}</p>
                    <p className="truncate font-mono text-[11px] text-muted-foreground/70">{it.command}</p>
                  </div>
                  {!query && i < 9 && (
                    <span className="shrink-0 font-mono text-[10px] text-muted-foreground/50 group-hover:text-muted-foreground">
                      {i + 1}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Run custom command CTA */}
        {query.trim() && (
          <button
            type="button"
            onClick={() => cwd && void start({ cwd, command: query.trim() })}
            className="mt-3 flex items-center gap-2 rounded-lg border border-dashed px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Terminal className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">
              Run <span className="font-mono text-foreground">{query.trim()}</span>
            </span>
            <CornerDownLeft className="ml-auto h-3.5 w-3.5 shrink-0" />
          </button>
        )}

        {/* Auto-discovered past sessions with one-click Resume OR Fork */}
        <div className="mt-6 border-t pt-4">
          <div className="flex items-center justify-between pb-1.5">
            <p className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-muted-foreground/60">
              <RotateCcw className="h-3 w-3" />
              <span>Resume or fork past session</span>
            </p>
            <button
              type="button"
              onClick={() => set({ settingsOpen: true })}
              className="text-[11px] text-muted-foreground/60 transition-colors hover:text-foreground"
            >
              Configure CLIs
            </button>
          </div>
          {loading && discovered.length === 0 ? (
            <p className="px-1 py-2 text-xs text-muted-foreground/60">Scanning Claude, Codex, and AGY sessions…</p>
          ) : filteredSessions.length === 0 ? (
            <p className="px-1 py-2 text-xs text-muted-foreground/60">
              {query.trim() ? "No matching past sessions" : "No past agent sessions found for this folder"}
            </p>
          ) : (
            <div className="space-y-0.5">
              {filteredSessions.map((s) => {
                const otherDir = cwd && s.cwd && s.cwd !== cwd
                return (
                  <div
                    key={`${s.agent}:${s.sessionId}`}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      const profile = clis.find((c) => c.discover === s.agent) ?? clis.find((c) => c.id === s.agent)
                      void popup([
                        { label: "Resume Session", action: () => resumeSession(s) },
                        { label: "Fork Session Here", action: () => forkDiscovered(s) },
                        isGit && {
                          label: "Fork into New Worktree…",
                          action: () =>
                            set({
                              dialog: {
                                kind: "forkWorktree",
                                sourceCwd: s.cwd,
                                agentId: profile?.id ?? s.agent,
                                sessionId: s.sessionId,
                                title: s.title.slice(0, 22),
                              },
                            }),
                        },
                        "-",
                        {
                          label: "Copy Session ID",
                          action: () => {
                            void api.copyText(s.sessionId)
                            toast("copied session id")
                          },
                        },
                        "-",
                        {
                          label: "Delete Session…",
                          action: () => void deleteDiscovered(s),
                        },
                      ])
                    }}
                    className="group flex items-center gap-1 rounded-md px-2 py-1 transition-colors hover:bg-accent"
                  >
                    <button
                      type="button"
                      title={`Resume: ${s.title}\n${s.cwd}`}
                      onClick={() => resumeSession(s)}
                      className="flex min-w-0 flex-1 items-center gap-2.5 py-0.5 text-left text-xs"
                    >
                      <span className="inline-flex shrink-0 items-center gap-1.5 rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground group-hover:bg-background/60">
                        <CliIcon id={s.agent} className="h-3 w-3" />
                        <span>{s.agent}</span>
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[13px] text-foreground/90">{s.title}</span>
                      {otherDir && (
                        <span className="shrink-0 font-mono text-[10px] text-muted-foreground/50">{basename(s.cwd)}</span>
                      )}
                    </button>
                    <button
                      type="button"
                      title="Fork this session into a new branch of the conversation"
                      onClick={() => forkDiscovered(s)}
                      className="hidden shrink-0 items-center gap-1 rounded border border-border/70 bg-background/80 px-1.5 py-0.5 text-[10.5px] text-muted-foreground transition-colors hover:text-foreground group-hover:inline-flex"
                    >
                      <GitFork className="h-2.5 w-2.5" />
                      <span>Fork</span>
                    </button>
                    <button
                      type="button"
                      title="Delete session"
                      onClick={() => void deleteDiscovered(s)}
                      className="hidden shrink-0 items-center justify-center rounded border border-border/70 bg-background/80 p-1 text-muted-foreground transition-colors hover:border-destructive/50 hover:text-destructive group-hover:inline-flex"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                    <span className="shrink-0 pl-1 text-[10.5px] tabular-nums text-muted-foreground/50 group-hover:hidden">
                      {shortAgo(s.updatedAt)}
                    </span>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export function SessionArea() {
  const sessions = useStore((s) => s.sessions)
  const activeId = useStore((s) => s.activeSession)
  const osDropTerminal = useStore((s) => s.osDropTarget?.kind === "terminal")
  const keybinds = useKeybinds()
  const dock = useStore((s) => s.terminalDock)
  const isGit = useStore((s) => !!s.repo?.isGit)
  const activeRt = useStore((s) => (s.activeSession ? s.runtime[s.activeSession] : undefined))
  const live = !!activeRt?.live

  const host = useRef<HTMLDivElement>(null)
  const tabsRef = useRef<HTMLDivElement>(null)
  const [linkingId, setLinkingId] = useState<string | null>(null)
  const [hasSelection, setHasSelection] = useState(false)

  const { drag, insertIndex, suppressClickRef, startDrag } = useTabReorder(tabsRef, (from, to) => {
    const s = useStore.getState().sessions[from]
    if (s) moveSession(s.id, to)
  })

  const active = sessions.find((s) => s.id === activeId)
  const linkingSession = linkingId ? sessions.find((s) => s.id === linkingId) ?? null : null
  const activeCli = active && !active.draft ? inferCli({ agentId: active.agentId, command: active.command, fg: activeRt?.fg }) : undefined

  useEffect(() => {
    if (!activeId || !live || active?.draft || !host.current) return
    return mountSession(activeId, host.current, true)
  }, [activeId, live, active?.draft, dock])

  useEffect(() => {
    const update = () => setHasSelection(Boolean(getTerminalSelection(useStore.getState().activeSession).trim()))
    update()
    return onTerminalSelection(update)
  }, [activeId, live])

  const handleTerminalContextMenu = (e: React.MouseEvent) => {
    if (!active || active.draft || !live) return
    e.preventDefault()
    e.stopPropagation()
    // Stop before xterm's own contextmenu listener runs its browser-menu hack
    // (which moves the hidden textarea to z-index: 1000 and fills it with selectionText).
    e.nativeEvent.stopPropagation()
    const sel = getTerminalSelection(active.id)
    void popup([
      Boolean(sel.trim()) && {
        label: "Save Selection to Notes…",
        action: () => void saveSelectionAsNote(),
      },
      Boolean(sel.trim()) && {
        label: "Copy",
        action: () => void api.copyText(sel),
      },
      {
        label: "Paste",
        action: () => {
          void api
            .readClipboard()
            .then((txt) => txt && pasteInto(active.id, txt))
            .catch(() => {})
        },
      },
      "-",
      Boolean(activeCli) && {
        label: "Fork Session Here",
        action: () =>
          void forkSession({
            sourceCwd: active.cwd,
            agentId: activeCli?.id ?? active.agentId,
            sessionId: active.sessionId,
            title: active.title,
            command: active.command,
            fg: activeRt?.fg,
          }).catch((err) => toast(String(err), { error: true })),
      },
      Boolean(activeCli && isGit) && {
        label: "Fork into New Worktree…",
        action: () => openForkWorktreeDialog(active, activeRt?.fg),
      },
      Boolean(activeCli) && "-",
      {
        label: "Clear Terminal",
        action: () => liveTerminal(active.id)?.clear(),
      },
    ])
  }

  return (
    <div className="relative flex h-full min-w-0 flex-col bg-background">
      <div className={cn("flex shrink-0 items-center gap-1 border-b px-2", dock === "bottom" ? "h-8" : "h-10")}>
        <div ref={tabsRef} className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {sessions.map((s, i) => {
            const dropEdge =
              drag && insertIndex !== null && drag.fromIndex !== i
                ? insertIndex === i
                  ? "left"
                  : insertIndex === sessions.length && i === sessions.length - 1
                    ? "right"
                    : null
                : null
            return (
              <Tab
                key={s.id}
                s={s}
                index={i}
                isDragging={drag?.fromIndex === i}
                dropEdge={dropEdge}
                suppressClickRef={suppressClickRef}
                onStartDrag={startDrag}
                onLink={() => setLinkingId(s.id)}
              />
            )
          })}
          <Button
            size="icon-sm"
            className="shrink-0"
            title={`New terminal tab (${mod}T)`}
            onClick={() => openLauncherTab()}
          >
            <Plus className="!size-3.5" />
          </Button>
        </div>

        <div className="flex shrink-0 items-center gap-0.5 border-l pl-1">
          {active && activeCli && (
            <Button
              size="icon-sm"
              title="Fork this agent session (right-click for new worktree)"
              onClick={() =>
                void forkSession({
                  sourceCwd: active.cwd,
                  agentId: activeCli.id,
                  sessionId: active.sessionId,
                  title: active.title,
                  command: active.command,
                  fg: activeRt?.fg,
                }).catch((e) => toast(String(e), { error: true }))
              }
              onContextMenu={(e) => {
                e.preventDefault()
                void popup([
                  {
                    label: "Fork Session Here",
                    action: () =>
                      void forkSession({
                        sourceCwd: active.cwd,
                        agentId: activeCli.id,
                        sessionId: active.sessionId,
                        title: active.title,
                        command: active.command,
                        fg: activeRt?.fg,
                      }).catch((err) => toast(String(err), { error: true })),
                  },
                  isGit && {
                    label: "Fork into New Worktree…",
                    action: () => openForkWorktreeDialog(active, activeRt?.fg),
                  },
                ])
              }}
            >
              <GitFork className="!size-3.5" />
            </Button>
          )}
          {DOCK_OPTIONS.map(({ value, label, Icon }) => (
            <Button
              key={value}
              size="icon-sm"
              active={dock === value}
              title={label}
              onClick={() => set({ terminalDock: value })}
            >
              <Icon className="!size-3.5" />
            </Button>
          ))}
          <Button
            size="icon-sm"
            onClick={() => set({ terminalOpen: false })}
            title={`Hide terminal — keeps sessions running (${mod}J)`}
          >
            <ChevronDown className="!size-3.5" />
          </Button>
        </div>
      </div>

      {linkingSession && !linkingSession.draft && <LinkSessionBar s={linkingSession} onDone={() => setLinkingId(null)} />}

      <div
        data-drop-zone="terminal"
        className={cn("relative min-h-0 flex-1", osDropTerminal && "ring-2 ring-inset ring-foreground/35")}
      >
        {osDropTerminal && (
          <div className="pointer-events-none absolute inset-x-0 bottom-4 z-30 flex justify-center">
            <span className="rounded-md border bg-background/95 px-2.5 py-1 text-xs text-foreground shadow-lg">
              Drop to paste file path into terminal
            </span>
          </div>
        )}
        {sessions.length === 0 && <SessionLauncher />}
        {active?.draft && <SessionLauncher draftTab={active} />}
        {active && !active.draft && !live && <Sleeping s={active} />}
        <div
          ref={host}
          onContextMenuCapture={handleTerminalContextMenu}
          className={cn("absolute inset-0", (!active || active.draft || !live) && "hidden")}
        />
        {active && !active.draft && live && hasSelection && (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void saveSelectionAsNote()}
            title={`Save highlighted text to Notes (${formatAccelerator(keybinds.saveNote)})`}
            className="absolute bottom-3 right-4 z-20 inline-flex items-center gap-1.5 rounded-md border bg-background/95 px-2.5 py-1 text-xs text-foreground shadow-lg backdrop-blur-sm transition-colors hover:bg-accent"
          >
            <StickyNote className="h-3 w-3 text-muted-foreground" />
            <span>Save note</span>
            <Kbd>{formatAccelerator(keybinds.saveNote)}</Kbd>
          </button>
        )}
      </div>

      {drag && (
        <div
          style={{ left: drag.x + 12, top: drag.y + 10 }}
          className="pointer-events-none fixed z-50 flex items-center gap-1.5 rounded-md border bg-background/95 px-2 py-1 text-xs text-foreground shadow-lg"
        >
          {(() => {
            const ds = sessions[drag.fromIndex]
            const dc = ds && !ds.draft ? inferCli({ agentId: ds.agentId, command: ds.command }) : undefined
            return <CliIcon id={dc?.discover ?? dc?.id} className="h-3 w-3" />
          })()}
          <span>{drag.label}</span>
        </div>
      )}
    </div>
  )
}
