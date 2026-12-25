import { AlertTriangle, ArrowDown, ArrowUp, Check, ChevronRight, GitBranch, MoreHorizontal, Plus } from "lucide-react"
import { useMemo, useState } from "react"
import { CliIcon } from "@/components/CliIcon"
import { Button } from "@/components/ui/button"
import type { Branch, Worktree } from "@/lib/api"
import { api } from "@/lib/api"
import { inferCli, useClis } from "@/lib/clis"
import { popup } from "@/lib/contextMenu"
import { basename, cn, plural, timeAgo, within } from "@/lib/utils"
import { branchLabel, get, set, toast, useStore, type Session } from "@/store"
import { activateSession, newSession, wakeSession } from "@/terminal/sessions"
import { gitAction, openRepo, removeWorktree, setActive, syncWorktree } from "@/workspace"
import { PanelHeader } from "./Sidebar"

type Overlap = { branch: string; files: string[] }

/** Files two worktrees are both changing (committed on the branch or not), the early sign of a conflict. */
function useOverlaps(): Record<string, Overlap[]> {
  const worktrees = useStore((s) => s.worktrees)
  const statuses = useStore((s) => s.statuses)
  const checks = useStore((s) => s.checks)
  return useMemo(() => {
    const touched = worktrees.map((w) => {
      const files = new Set<string>(w.branch ? (checks[w.branch]?.touched ?? []) : [])
      for (const f of statuses[w.path]?.files ?? []) files.add(f.path)
      return { w, files }
    })
    const out: Record<string, Overlap[]> = {}
    for (const a of touched) {
      for (const b of touched) {
        if (a === b || a.files.size === 0) continue
        const shared = [...a.files].filter((f) => b.files.has(f))
        if (shared.length) (out[a.w.path] ??= []).push({ branch: branchLabel(b.w) ?? basename(b.w.path), files: shared })
      }
    }
    return out
  }, [worktrees, statuses, checks])
}

function SessionRow({ s }: { s: Session }) {
  useClis()
  const activeSession = useStore((st) => st.activeSession)
  const rt = useStore((st) => st.runtime[s.id])
  const live = rt?.live
  const cli = inferCli({ agentId: s.agentId, command: s.command, fg: rt?.fg })
  const cliIconId = (cli?.discover && cli.discover !== "none" ? cli.discover : cli?.id) ?? s.command.trim().split(/\s+/)[0]
  return (
    <button
      onClick={() => activateSession(s.id)}
      onDoubleClick={() => !live && void wakeSession(s.id)}
      className={cn(
        "flex w-full items-center gap-2 rounded-md py-1 pl-6 pr-2 text-left text-[13px] transition-colors hover:bg-accent",
        activeSession === s.id ? "text-foreground" : "text-muted-foreground",
      )}
    >
      <CliIcon id={cliIconId} className={cn("h-3.5 w-3.5", !live && "opacity-40")} />
      <span className={cn("truncate", !live && "opacity-60")}>{s.title}</span>
      {rt?.fg && rt.fg !== s.title && <span className="truncate text-[11px] text-muted-foreground/60">{rt.fg}</span>}
      <span className="ml-auto flex shrink-0 items-center">
        {!live && <span className="text-[10px] text-muted-foreground/50">asleep</span>}
        {rt?.busy && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-muted-foreground/70" title="output streaming" />}
        {!rt?.busy && rt?.unseen && <span className="h-1.5 w-1.5 rounded-full bg-foreground" title="new output" />}
      </span>
    </button>
  )
}

function StatusLine({ w }: { w: Worktree }) {
  const st = useStore((s) => s.statuses[w.path])
  const check = useStore((s) => (w.branch ? s.checks[w.branch] : undefined))
  const target = useStore((s) => s.target)
  if (!st) return null
  const conflicts = st.files.filter((f) => f.conflict).length
  if (st.operation) {
    const step = st.operation.step && st.operation.total ? ` ${st.operation.step}/${st.operation.total}` : ""
    return (
      <p className="text-warning">
        {st.operation.kind}
        {step} in progress{conflicts ? ` · ${plural(conflicts, "conflict")}` : " · ready to continue"}
      </p>
    )
  }
  if (!w.branch) return <p>detached</p>
  if (w.branch === target || !check) {
    const parts = [w.branch === target ? "base branch" : null]
    if (st.ahead) parts.push(`${st.ahead} to push`)
    if (st.behind) parts.push(`${st.behind} to pull`)
    return <p>{parts.filter(Boolean).join(" · ") || (st.upstream ? "up to date" : "")}</p>
  }
  return (
    <p className="flex flex-wrap items-center gap-x-1.5">
      {(check.ahead > 0 || check.behind > 0) && (
        <span className="inline-flex items-center gap-0.5" title={`${check.ahead} commits not on ${target}, ${check.behind} on ${target} not here`}>
          <ArrowUp className="h-3 w-3" />
          {check.ahead}
          <ArrowDown className="ml-0.5 h-3 w-3" />
          {check.behind}
        </span>
      )}
      {check.ahead === 0 && check.behind === 0 && <span>same as {target}</span>}
      {check.ahead === 0 && check.behind > 0 && <span>· nothing new</span>}
      {check.ahead > 0 && check.clean === true && (
        <span className="inline-flex items-center gap-0.5 text-added">
          <Check className="h-3 w-3" />
          lands clean
        </span>
      )}
      {check.clean === false && (
        <span className="inline-flex items-center gap-0.5 text-warning" title={check.conflicts.join("\n")}>
          <AlertTriangle className="h-3 w-3" />
          conflicts with {target} in {check.conflicts.length === 1 ? basename(check.conflicts[0]) : plural(check.conflicts.length, "file")}
        </span>
      )}
    </p>
  )
}

function worktreeMenu(w: Worktree) {
  const { target, repo } = get()
  const onFeature = !!w.branch && w.branch !== target
  void popup([
    { label: "New Tab Here…", action: () => set({ dialog: { kind: "session", cwd: w.path } }) },
    { label: "New Shell Here", action: () => void newSession({ cwd: w.path }) },
    "-",
    onFeature && { label: `Merge ${target} Into ${w.branch}`, action: () => void syncWorktree(w.path, false) },
    onFeature && { label: `Rebase ${w.branch} Onto ${target}`, action: () => void syncWorktree(w.path, true) },
    onFeature && { label: `Land ${w.branch} on ${target}…`, action: () => set({ dialog: { kind: "land", branch: w.branch! } }) },
    onFeature && "-",
    { label: "Reveal in Finder", action: () => void api.reveal(w.path) },
    { label: "Copy Path", action: () => void api.copyText(w.path).then(() => toast("copied path")) },
    !w.main && "-",
    !w.main && { label: "Remove Worktree…", action: () => void removeWorktree(w.path, false) },
    !w.main && !!w.branch && { label: "Remove Worktree and Branch…", action: () => void removeWorktree(w.path, true) },
    repo && w.prunable && { label: "Prune (folder is gone)", action: () => void removeWorktree(w.path, false) },
  ])
}

function WorktreeRow({ w, overlaps }: { w: Worktree; overlaps: Overlap[] }) {
  const active = useStore((s) => s.active === w.path)
  const changed = useStore((s) => s.statuses[w.path]?.files.length ?? 0)
  const sessions = useStore((s) => s.sessions)
  const worktrees = useStore((s) => s.worktrees)
  const mine = sessions.filter((s) => {
    const owner = worktrees.filter((x) => within(x.path, s.cwd)).sort((a, b) => b.path.length - a.path.length)[0]
    return owner?.path === w.path
  })
  const folder = basename(w.path)

  return (
    <div
      onClick={() => setActive(w.path)}
      onContextMenu={(e) => {
        e.preventDefault()
        worktreeMenu(w)
      }}
      className={cn("group mb-1 rounded-lg py-1.5 transition-colors", active ? "bg-accent/70" : "hover:bg-accent/40")}
    >
      <div className="flex items-center gap-1.5 px-2">
        <GitBranch className={cn("h-3.5 w-3.5 shrink-0", active ? "text-foreground" : "text-muted-foreground")} />
        <span className="truncate text-sm font-medium">{branchLabel(w)}</span>
        {w.prunable && <span className="text-[10px] text-destructive">missing</span>}
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          {changed > 0 && <span className="px-1 text-[11px] text-muted-foreground" title={`${changed} uncommitted`}>{changed}</span>}
          <Button
            size="icon-sm"
            className="invisible group-hover:visible"
            title="New tab here"
            onClick={(e) => {
              e.stopPropagation()
              set({ dialog: { kind: "session", cwd: w.path } })
            }}
          >
            <Plus className="!size-3.5" />
          </Button>
          <Button
            size="icon-sm"
            className="invisible group-hover:visible"
            title="More"
            onClick={(e) => {
              e.stopPropagation()
              worktreeMenu(w)
            }}
          >
            <MoreHorizontal className="!size-3.5" />
          </Button>
        </span>
      </div>
      <div className="space-y-0.5 pl-[26px] pr-2 text-[11px] text-muted-foreground">
        {folder !== (w.branch ?? "").replace(/\//g, "-") && !w.main && <p className="truncate text-muted-foreground/60">{folder}</p>}
        <StatusLine w={w} />
        {overlaps.map((o) => (
          <p key={o.branch} className="flex items-start gap-1 text-warning/90" title={o.files.join("\n")}>
            <AlertTriangle className="mt-px h-3 w-3 shrink-0" />
            <span>
              {o.branch} is also changing {o.files.length === 1 ? basename(o.files[0]) : plural(o.files.length, "file")}
            </span>
          </p>
        ))}
      </div>
      {mine.length > 0 && (
        <div className="mt-1">
          {mine.map((s) => (
            <SessionRow key={s.id} s={s} />
          ))}
        </div>
      )}
    </div>
  )
}

function branchMenu(b: Branch) {
  const { repo, active, target } = get()
  if (!repo) return
  const shortName = b.remote ? b.name.replace(/^[^/]+\//, "") : b.name
  void popup([
    { label: "Open in New Worktree", action: () => set({ dialog: { kind: "worktree", branch: shortName } }) },
    !!active && {
      label: "Switch Current Worktree to It",
      action: () => void gitAction(`switching to ${shortName}`, () => api.switchBranch(repo.root, active, shortName), { undoable: true }),
    },
    !b.remote && b.name !== target && { label: `Land on ${target}…`, action: () => set({ dialog: { kind: "land", branch: b.name } }) },
    !b.remote && { label: "Rename Branch…", action: () => set({ dialog: { kind: "renameBranch", from: b.name } }) },
    "-",
    { label: "Copy Name", action: () => void api.copyText(b.name) },
    !b.remote && "-",
    !b.remote && {
      label: "Delete Branch",
      action: () => void gitAction(`deleting ${b.name}`, () => api.branchDelete(repo.root, b.name), { undoable: true }),
    },
  ])
}

function Branches() {
  const branches = useStore((s) => s.branches)
  const [open, setOpen] = useState(true)
  const [remote, setRemote] = useState(false)
  const local = branches.filter((b) => !b.remote && !b.worktree)
  const localNames = new Set(branches.filter((b) => !b.remote).map((b) => b.name))
  const remotes = branches.filter((b) => b.remote && !localNames.has(b.name.replace(/^[^/]+\//, "")))
  const list = remote ? remotes : local
  if (local.length === 0 && remotes.length === 0) return null

  return (
    <div className="mt-3">
      <div className="flex items-center gap-1 px-2 pb-1">
        <button onClick={() => setOpen(!open)} className="flex flex-1 items-center gap-1 text-[11px] uppercase tracking-wider text-muted-foreground/70 hover:text-foreground">
          <ChevronRight className={cn("h-3 w-3 transition-transform", open && "rotate-90")} />
          {remote ? "remote branches" : "other branches"}
          <span className="normal-case tracking-normal text-muted-foreground/50">{list.length}</span>
        </button>
        {remotes.length > 0 && (
          <button onClick={() => setRemote(!remote)} className="text-[11px] text-muted-foreground/70 hover:text-foreground">
            {remote ? "local" : "remote"}
          </button>
        )}
      </div>
      {open &&
        list.map((b) => (
          <div
            key={b.name}
            onContextMenu={(e) => {
              e.preventDefault()
              branchMenu(b)
            }}
            onDoubleClick={() => set({ dialog: { kind: "worktree", branch: b.remote ? b.name.replace(/^[^/]+\//, "") : b.name } })}
            className="group flex items-center gap-2 rounded-md px-2 py-1 hover:bg-accent/40"
            title={`${b.subject}\n\ndouble-click to open in a worktree`}
          >
            <span className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">{b.name}</span>
            {b.gone && <span className="text-[10px] text-muted-foreground/60">gone</span>}
            <span className="shrink-0 text-[11px] text-muted-foreground/50 group-hover:hidden">{timeAgo(b.date * 1000)}</span>
            <Button
              size="icon-sm"
              className="hidden group-hover:inline-flex"
              onClick={() => (b.remote ? set({ dialog: { kind: "worktree", branch: b.name.replace(/^[^/]+\//, "") } }) : branchMenu(b))}
            >
              <MoreHorizontal className="!size-3.5" />
            </Button>
          </div>
        ))}
    </div>
  )
}

export function WorktreesPanel() {
  const worktrees = useStore((s) => s.worktrees)
  const sessions = useStore((s) => s.sessions)
  const isGit = useStore((s) => s.repo?.isGit)
  const root = useStore((s) => s.repo?.root)
  const overlaps = useOverlaps()
  const stray = sessions.filter((s) => !worktrees.some((w) => within(w.path, s.cwd)))

  return (
    <div className="flex h-full flex-col">
      <PanelHeader title="worktrees">
        {isGit && (
          <Button size="icon-sm" title="New worktree (⇧⌘B)" onClick={() => set({ dialog: { kind: "worktree" } })}>
            <Plus className="!size-3.5" />
          </Button>
        )}
      </PanelHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-4">
        {worktrees.map((w) => (
          <WorktreeRow key={w.path} w={w} overlaps={overlaps[w.path] ?? []} />
        ))}
        {stray.length > 0 && (
          <div className="mt-2">
            <p className="px-2 pb-1 text-[11px] uppercase tracking-wider text-muted-foreground/70">elsewhere</p>
            {stray.map((s) => (
              <SessionRow key={s.id} s={s} />
            ))}
          </div>
        )}
        {isGit === false && root && (
          <div className="mx-2 mt-3 rounded-lg border bg-muted/15 p-3.5">
            <p className="text-xs font-medium text-foreground">Not a git repository</p>
            <p className="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">
              Initialize git to create branches and parallel worktrees for this folder.
            </p>
            <Button
              size="sm"
              variant="default"
              className="mt-3 w-full"
              onClick={() =>
                void gitAction("initializing repository", async () => {
                  await api.init(root)
                  await openRepo(root)
                  return "initialized git repository"
                })
              }
            >
              <GitBranch className="!size-3.5" />
              Initialize repository
            </Button>
          </div>
        )}
        {isGit && <Branches />}
      </div>
    </div>
  )
}
