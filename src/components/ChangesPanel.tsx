import { ArrowDown, ArrowUp, ChevronRight, GitBranch, GitCommitHorizontal, Loader2, Minus, MoreHorizontal, Plus, RefreshCw, Undo2 } from "lucide-react"
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { api, type BranchDiff, type Commit, type CommitDetails, type FileStatus } from "@/lib/api"
import { shellQuote } from "@/lib/clis"
import { popup } from "@/lib/contextMenu"
import { basename, cn, dirname, mod, plural, timeAgo } from "@/lib/utils"
import { get, set, toast, useStore } from "@/store"
import { pasteInto } from "@/terminal/sessions"
import {
  addToGitignore,
  applyGitignore,
  commit,
  discardFiles,
  fetchGit,
  gitAction,
  openCommitFileDiff,
  openDiff,
  openFile,
  openRepo,
  pullGit,
  pushGit,
  refreshGit,
  syncWorktree,
  undoGit,
} from "@/workspace"
import { FileIcon } from "./FileIcon"
import { PanelHeader } from "./Sidebar"

const LETTER_COLOR: Record<string, string> = {
  M: "text-warning",
  A: "text-added",
  D: "text-removed",
  R: "text-warning",
  C: "text-warning",
  T: "text-warning",
  U: "text-destructive",
}

function Section({
  title,
  count,
  children,
  actions,
  defaultOpen = true,
}: {
  title: string
  count?: number
  children: ReactNode
  actions?: ReactNode
  defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className="mt-2">
      <div className="group flex h-6 items-center gap-1 px-2">
        <button
          onClick={() => setOpen(!open)}
          className="flex flex-1 items-center gap-1 text-[11px] uppercase tracking-wider text-muted-foreground/70 hover:text-foreground"
        >
          <ChevronRight className={cn("h-3 w-3 transition-transform", open && "rotate-90")} />
          {title}
          {count !== undefined && <span className="normal-case tracking-normal text-muted-foreground/50">{count}</span>}
        </button>
        <span className="invisible flex items-center group-hover:visible">{actions}</span>
      </div>
      {open && children}
    </div>
  )
}

function FileRow({ wt, f, kind }: { wt: string; f: FileStatus; kind: "conflict" | "staged" | "unstaged" }) {
  const current = useStore((s) => s.current)
  const abs = `${wt}/${f.path}`
  const letter = kind === "conflict" ? "U" : f.untracked ? "A" : kind === "staged" ? f.x : f.y
  const deleted = letter === "D"

  const open = () => {
    if (deleted) return
    if (kind === "conflict" || f.untracked || letter === "A") void openFile(abs)
    else void openDiff(abs, { rev: "HEAD", label: "since last commit", wt })
  }

  const menu = () => {
    const name = basename(f.path)
    const dot = name.lastIndexOf(".")
    const extPattern = dot > 0 ? `*${name.slice(dot)}` : null
    const isGitignore = name === ".gitignore"
    void popup([
      !deleted && { label: "Open File", action: () => void openFile(abs) },
      !deleted && kind !== "conflict" && { label: "Show Changes", action: open },
      "-",
      kind === "staged" && { label: "Unstage", action: () => void api.unstage(wt, [f.path]).then(refreshGit) },
      kind !== "staged" && { label: kind === "conflict" ? "Mark Resolved" : "Stage", action: () => void api.stage(wt, [f.path]).then(refreshGit) },
      kind !== "conflict" && { label: "Discard Changes", action: () => void discardFiles(wt, [f.path]) },
      "-",
      !isGitignore && { label: "Add to .gitignore", action: () => void addToGitignore(wt, f.path) },
      !isGitignore && Boolean(extPattern) && { label: `Ignore all ${extPattern}`, action: () => void addToGitignore(wt, extPattern!) },
      isGitignore && { label: "Apply / Refresh .gitignore", action: () => void applyGitignore(wt) },
      "-",
      { label: "Reveal in Finder", action: () => void api.reveal(abs) },
      Boolean(get().activeSession && get().runtime[get().activeSession!]?.live) && {
        label: "Paste Path into Terminal",
        action: () => {
          const id = get().activeSession
          if (id && pasteInto(id, shellQuote(f.path))) toast("pasted path into terminal")
        },
      },
      "-",
      { label: "Copy Path", action: () => void api.copyText(abs).then(() => toast("copied path")) },
      { label: "Copy Relative Path", action: () => void api.copyText(f.path).then(() => toast("copied relative path")) },
      { label: "Copy Name", action: () => void api.copyText(name).then(() => toast("copied name")) },
    ])
  }

  return (
    <div
      onClick={open}
      onContextMenu={(e) => {
        e.preventDefault()
        menu()
      }}
      className={cn(
        "group flex items-center gap-1.5 rounded-md py-[3px] pl-6 pr-1 text-[13px] hover:bg-accent",
        current === abs && "bg-accent",
        !deleted && "cursor-pointer",
      )}
      title={f.orig ? `${f.orig} → ${f.path}` : f.path}
    >
      <FileIcon path={f.path} className={cn("h-3.5 w-3.5", deleted && "opacity-50")} />
      <span className={cn("truncate", deleted && "text-muted-foreground line-through")}>{basename(f.path)}</span>
      <span className="truncate text-[11px] text-muted-foreground/60">{dirname(f.path) === "/" || !f.path.includes("/") ? "" : dirname(f.path)}</span>
      <span className="ml-auto flex shrink-0 items-center">
        <span className="hidden items-center group-hover:flex">
          {kind !== "conflict" && (
            <Button
              size="icon-sm"
              title="Discard changes"
              onClick={(e) => {
                e.stopPropagation()
                void discardFiles(wt, [f.path])
              }}
            >
              <Undo2 className="!size-3.5" />
            </Button>
          )}
          {kind === "staged" ? (
            <Button
              size="icon-sm"
              title="Unstage"
              onClick={(e) => {
                e.stopPropagation()
                void api.unstage(wt, [f.path]).then(refreshGit)
              }}
            >
              <Minus className="!size-3.5" />
            </Button>
          ) : (
            <Button
              size="icon-sm"
              title={kind === "conflict" ? "Mark resolved" : "Stage"}
              onClick={(e) => {
                e.stopPropagation()
                void api.stage(wt, [f.path]).then(refreshGit)
              }}
            >
              <Plus className="!size-3.5" />
            </Button>
          )}
        </span>
        <span className={cn("w-4 text-center font-mono text-[10px]", LETTER_COLOR[letter] ?? "text-muted-foreground")}>{letter}</span>
      </span>
    </div>
  )
}

function OperationBanner({ wt }: { wt: string }) {
  const st = useStore((s) => s.statuses[wt])
  const root = useStore((s) => s.repo?.root)!
  const op = st?.operation
  if (!op) return null
  const conflicts = st.files.filter((f) => f.conflict).length
  const step = op.step && op.total ? ` (${op.step}/${op.total})` : ""
  const what =
    op.kind === "rebase" ? `rebasing onto ${op.onto ?? "…"}${step}` : op.kind === "merge" ? `merging ${op.onto ?? "…"}` : `${op.kind} in progress${step}`
  return (
    <div className="mx-2 mb-2 rounded-lg border border-warning/40 bg-warning/5 px-3 py-2">
      <p className="text-xs text-foreground">{what}</p>
      <p className="mt-0.5 text-[11px] text-muted-foreground">
        {conflicts ? `${plural(conflicts, "file")} with conflicts. Resolve each one, then continue.` : "All conflicts resolved."}
      </p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <Button
          size="sm"
          variant={conflicts ? "outline" : "default"}
          disabled={conflicts > 0}
          onClick={() => void gitAction("continuing", () => api.continueOp(wt))}
        >
          continue
        </Button>
        {(op.kind === "rebase" || op.kind === "cherry-pick") && (
          <Button size="sm" variant="outline" onClick={() => void gitAction("skipping", () => api.skipOp(root, wt), { undoable: true })}>
            skip commit
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          onClick={async () => {
            if (
              await api.confirm({
                title: "Abort",
                message: `Abort the ${op.kind}? Your branch goes back to how it was before it started.`,
                okLabel: "Abort",
              })
            )
              void gitAction("aborting", () => api.abortOp(root, wt), { undoable: true })
          }}
        >
          abort
        </Button>
      </div>
    </div>
  )
}

function CommitBox({ wt, staged, total }: { wt: string; staged: number; total: number }) {
  const [message, setMessage] = useState(() => sessionStorage.getItem(`metaxy:msg:${wt}`) ?? "")
  const ref = useRef<HTMLTextAreaElement>(null)
  const tick = useStore((s) => s.focusTick.commit)
  const op = useStore((s) => s.statuses[wt]?.operation)
  const committing = useStore((s) => s.gitOp === "commit")
  const gitBusy = useStore((s) => !!s.gitBusy)

  useEffect(() => {
    if (tick) ref.current?.focus()
  }, [tick])
  useEffect(() => {
    sessionStorage.setItem(`metaxy:msg:${wt}`, message)
  }, [wt, message])

  if (op || total === 0) return null
  const all = staged === 0
  const submit = async () => {
    if (gitBusy || !message.trim()) return
    if (await commit(wt, message, all)) setMessage("")
  }
  return (
    <div className="mx-2 mb-1">
      <textarea
        ref={ref}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault()
            void submit()
          }
        }}
        rows={message.includes("\n") ? 4 : 2}
        placeholder="commit message"
        className="w-full resize-none rounded-md border bg-background px-2.5 py-1.5 text-[13px] placeholder:text-muted-foreground/50 focus:outline-none focus:ring-1 focus:ring-ring"
      />
      <Button
        size="sm"
        variant="default"
        className="mt-1 w-full"
        disabled={gitBusy || !message.trim()}
        onClick={() => void submit()}
        title={`${mod}↵`}
      >
        {committing ? (
          <>
            <Loader2 className="!size-3 animate-spin" />
            committing…
          </>
        ) : all ? (
          `commit all ${total}`
        ) : (
          `commit ${staged} staged`
        )}
      </Button>
    </div>
  )
}

function BranchReview({ wt }: { wt: string }) {
  const target = useStore((s) => s.target)
  const branch = useStore((s) => s.statuses[wt]?.branch)
  const check = useStore((s) => (branch ? s.checks[branch] : undefined))
  const tick = useStore((s) => s.statuses[wt])
  const [diff, setDiff] = useState<BranchDiff | null>(null)

  useEffect(() => {
    if (!target || !branch || branch === target) return setDiff(null)
    let alive = true
    void api.branchDiff(wt, target).then((d) => alive && setDiff(d)).catch(() => alive && setDiff(null))
    return () => {
      alive = false
    }
  }, [wt, target, branch, tick])

  if (!target || !branch || branch === target || !diff?.base) return null
  return (
    <Section
      title={`vs ${target}`}
      count={diff.files.length}
      actions={
        <Button size="icon-sm" title={`Merge ${target} into ${branch}`} onClick={() => void syncWorktree(wt, false)}>
          <RefreshCw className="!size-3" />
        </Button>
      }
    >
      <div className="px-2 pb-1 pl-6 text-[11px] text-muted-foreground">
        {check && (
          <span>
            {plural(check.ahead, "commit")} ahead, {check.behind} behind
            {check.clean === false ? ` · conflicts in ${check.conflicts.map(basename).join(", ")}` : ""}
          </span>
        )}
        <div className="mt-1 flex flex-wrap gap-x-2">
          {check && check.behind > 0 && (
            <>
              <button className="hover:text-foreground hover:underline" onClick={() => void syncWorktree(wt, false)}>
                merge {target} in
              </button>
              <button className="hover:text-foreground hover:underline" onClick={() => void syncWorktree(wt, true)}>
                rebase onto {target}
              </button>
            </>
          )}
          {check && check.ahead > 0 && (
            <button className="hover:text-foreground hover:underline" onClick={() => set({ dialog: { kind: "land", branch } })}>
              land on {target}…
            </button>
          )}
        </div>
      </div>
      {diff.files.map((f) => {
        const abs = `${wt}/${f.path}`
        return (
          <div
            key={f.path}
            onClick={() => f.status !== "D" && void openDiff(abs, { rev: diff.base!, label: `since branching from ${target}`, wt })}
            className={cn("flex items-center gap-1.5 rounded-md py-[3px] pl-6 pr-1 text-[13px] hover:bg-accent", f.status !== "D" && "cursor-pointer")}
            title={f.path}
          >
            <FileIcon path={f.path} className={cn("h-3.5 w-3.5", f.status === "D" && "opacity-50")} />
            <span className={cn("truncate", f.status === "D" && "text-muted-foreground line-through")}>{basename(f.path)}</span>
            <span className="truncate text-[11px] text-muted-foreground/60">{f.path.includes("/") ? dirname(f.path) : ""}</span>
            <span className={cn("ml-auto w-4 shrink-0 text-center font-mono text-[10px]", LETTER_COLOR[f.status])}>{f.status}</span>
          </div>
        )
      })}
    </Section>
  )
}

function parseRefs(refs: string): string[] {
  if (!refs.trim()) return []
  return refs
    .split(",")
    .map((r) => r.trim().replace(/^HEAD -> /, ""))
    .filter((r) => r && r !== "origin/HEAD")
    .slice(0, 2)
}

function CommitHoverCard({
  commit: c,
  details,
  rect,
  onEnter,
  onLeave,
  onPickFile,
}: {
  commit: Commit
  details: CommitDetails | undefined
  rect: { left: number; top: number }
  onEnter: () => void
  onLeave: () => void
  onPickFile: (d: CommitDetails, filePath: string) => void
}) {
  const totalAdded = details?.files.reduce((sum, f) => sum + (f.added ?? 0), 0) ?? 0
  const totalDeleted = details?.files.reduce((sum, f) => sum + (f.deleted ?? 0), 0) ?? 0
  const refs = parseRefs(c.refs)
  const top = Math.max(52, Math.min(rect.top - 12, window.innerHeight - 310))
  const left = Math.min(rect.left + 8, window.innerWidth - 360)

  return (
    <div
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      style={{ top, left }}
      className="fixed z-50 w-[340px] overflow-hidden rounded-xl border bg-background shadow-2xl"
    >
      <div className="border-b px-3.5 py-2.5">
        <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0" />
          <span className="font-mono text-foreground">{c.short}</span>
          {refs.map((r) => (
            <span key={r} className="truncate rounded bg-accent px-1.5 py-0.5 font-mono text-[10px] text-foreground/90">
              {r}
            </span>
          ))}
          <span className="ml-auto shrink-0">{timeAgo(c.date * 1000)}</span>
        </div>
        <p className="mt-1.5 text-[13px] font-medium leading-snug text-foreground">{c.subject}</p>
        {details?.body && (
          <p className="mt-1.5 max-h-20 overflow-y-auto whitespace-pre-wrap text-[11.5px] leading-relaxed text-muted-foreground">
            {details.body}
          </p>
        )}
        <div className="mt-2 flex items-center gap-2 text-[11px] text-muted-foreground/75">
          <span className="truncate">{c.author}</span>
          <span>·</span>
          <span className="shrink-0">{new Date(c.date * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
        </div>
      </div>

      <div className="max-h-48 overflow-y-auto px-1.5 py-1.5">
        {!details ? (
          <p className="px-2 py-1 text-xs text-muted-foreground/60">loading changed files…</p>
        ) : details.files.length === 0 ? (
          <p className="px-2 py-1 text-xs text-muted-foreground/60">no file changes</p>
        ) : (
          <>
            <div className="flex items-center justify-between px-2 pb-1 text-[10.5px] text-muted-foreground/70">
              <span>{plural(details.files.length, "file")} changed</span>
              <span className="font-mono">
                <span className="text-added">+{totalAdded}</span> <span className="text-removed">−{totalDeleted}</span>
              </span>
            </div>
            {details.files.slice(0, 14).map((f) => (
              <button
                key={f.path}
                type="button"
                onClick={() => onPickFile(details, f.path)}
                title={`${f.path} · click to view diff`}
                className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs transition-colors hover:bg-accent"
              >
                <span className={cn("w-3 shrink-0 font-mono text-[10px]", LETTER_COLOR[f.status] ?? "text-muted-foreground")}>
                  {f.status}
                </span>
                <FileIcon path={f.path} className="h-3 w-3" />
                <span className="min-w-0 flex-1 truncate text-foreground/90">{basename(f.path)}</span>
                {f.path.includes("/") && (
                  <span className="max-w-[90px] truncate text-[10px] text-muted-foreground/50">{dirname(f.path)}</span>
                )}
                {(f.added !== null || f.deleted !== null) && (
                  <span className="shrink-0 font-mono text-[10px] tabular-nums">
                    {f.added ? <span className="text-added">+{f.added}</span> : null}
                    {f.deleted ? <span className="ml-1 text-removed">−{f.deleted}</span> : null}
                  </span>
                )}
              </button>
            ))}
            {details.files.length > 14 && (
              <p className="px-2 pt-1 text-[10.5px] text-muted-foreground/60">
                +{details.files.length - 14} more — click commit to expand all
              </p>
            )}
          </>
        )}
      </div>

      <div className="flex items-center justify-between border-t bg-muted/20 px-3 py-1.5 text-[10.5px] text-muted-foreground">
        <span>Click a file for diff</span>
        <button
          type="button"
          className="hover:text-foreground hover:underline"
          onClick={() => {
            void api.copyText(c.hash)
            onLeave()
          }}
        >
          copy {c.short}
        </button>
      </div>
    </div>
  )
}

function History({ wt }: { wt: string }) {
  const head = useStore((s) => s.statuses[wt]?.head)
  const commitPreview = useStore((s) => s.commitPreview)
  const [limit, setLimit] = useState(30)
  const [commits, setCommits] = useState<Commit[]>([])
  const [expanded, setExpanded] = useState<string | null>(null)
  const [cache, setCache] = useState<Record<string, CommitDetails>>({})
  const [hover, setHover] = useState<{ commit: Commit; rect: { left: number; top: number } } | null>(null)

  const openTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    setCache({})
    setExpanded(null)
    setHover(null)
  }, [wt])

  useEffect(() => {
    let alive = true
    void api.log(wt, limit).then((c) => alive && setCommits(c)).catch(() => {})
    return () => {
      alive = false
    }
  }, [wt, head, limit])

  useEffect(() => {
    return () => {
      clearTimeout(openTimer.current)
      clearTimeout(closeTimer.current)
    }
  }, [])

  const loadDetails = useCallback(
    async (hash: string) => {
      if (cache[hash]) return cache[hash]
      try {
        const d = await api.commitDetails(wt, hash)
        setCache((prev) => ({ ...prev, [hash]: d }))
        return d
      } catch {
        return undefined
      }
    },
    [wt, cache],
  )

  const handleRowEnter = (c: Commit, el: HTMLElement) => {
    clearTimeout(closeTimer.current)
    clearTimeout(openTimer.current)
    const box = el.getBoundingClientRect()
    const asideRight = el.closest("aside")?.getBoundingClientRect().right ?? box.right
    openTimer.current = setTimeout(() => {
      setHover({ commit: c, rect: { left: asideRight, top: box.top } })
      void loadDetails(c.hash)
    }, 200)
  }

  const scheduleCloseHover = () => {
    clearTimeout(openTimer.current)
    clearTimeout(closeTimer.current)
    closeTimer.current = setTimeout(() => setHover(null), 160)
  }

  const toggleExpand = (c: Commit) => {
    setHover(null)
    clearTimeout(openTimer.current)
    if (expanded === c.hash) {
      setExpanded(null)
    } else {
      setExpanded(c.hash)
      void loadDetails(c.hash)
    }
  }

  const inspectFile = (d: CommitDetails, filePath: string) => {
    setHover(null)
    void openCommitFileDiff(wt, d, filePath)
  }

  if (commits.length === 0) return null

  return (
    <Section title="history" count={commits.length} defaultOpen={true}>
      <div className="space-y-0.5">
        {commits.map((c) => {
          const isOpen = expanded === c.hash
          const details = cache[c.hash]
          const refs = parseRefs(c.refs)
          return (
            <div key={c.hash}>
              <button
                type="button"
                onClick={() => toggleExpand(c)}
                onMouseEnter={(e) => handleRowEnter(c, e.currentTarget)}
                onMouseLeave={scheduleCloseHover}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setHover(null)
                  void popup([
                    {
                      label: isOpen ? "Collapse Files" : "Inspect Commit Files",
                      action: () => toggleExpand(c),
                    },
                    "-",
                    { label: "Copy Commit Hash", action: () => void api.copyText(c.hash) },
                    { label: "Copy Commit Message", action: () => void api.copyText(c.subject) },
                  ])
                }}
                className={cn(
                  "flex w-full items-start gap-1.5 rounded-md py-1.5 pl-2 pr-2 text-left transition-colors hover:bg-accent",
                  isOpen && "bg-accent/70",
                )}
              >
                <ChevronRight
                  className={cn("mt-0.5 h-3 w-3 shrink-0 text-muted-foreground/60 transition-transform", isOpen && "rotate-90")}
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] leading-tight text-foreground/90">{c.subject}</p>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground/60">
                    <span className="font-mono">{c.short}</span>
                    <span>·</span>
                    <span className="truncate">{c.author}</span>
                    <span className="ml-auto shrink-0">{timeAgo(c.date * 1000)}</span>
                  </div>
                  {refs.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {refs.map((r) => (
                        <span key={r} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[9.5px] text-muted-foreground">
                          {r}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </button>

              {isOpen && (
                <div className="mb-1 ml-3 border-l pl-2">
                  {!details ? (
                    <p className="px-2 py-1 text-[11px] text-muted-foreground/60">loading files…</p>
                  ) : details.files.length === 0 ? (
                    <p className="px-2 py-1 text-[11px] text-muted-foreground/60">no file changes</p>
                  ) : (
                    details.files.map((f) => {
                      const activeDiff = commitPreview?.hash === c.hash && commitPreview.file === f.path
                      return (
                        <button
                          key={f.path}
                          type="button"
                          onClick={() => inspectFile(details, f.path)}
                          title={`${f.path} · click to view commit diff`}
                          className={cn(
                            "flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs transition-colors hover:bg-accent",
                            activeDiff ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          <span className={cn("w-3 shrink-0 font-mono text-[10px]", LETTER_COLOR[f.status] ?? "text-muted-foreground")}>
                            {f.status}
                          </span>
                          <FileIcon path={f.path} className="h-3 w-3" />
                          <span className="min-w-0 flex-1 truncate">{basename(f.path)}</span>
                          {(f.added !== null || f.deleted !== null) && (
                            <span className="shrink-0 font-mono text-[10px] tabular-nums">
                              {f.added ? <span className="text-added">+{f.added}</span> : null}
                              {f.deleted ? <span className="ml-1 text-removed">−{f.deleted}</span> : null}
                            </span>
                          )}
                        </button>
                      )
                    })
                  )}
                </div>
              )}
            </div>
          )
        })}

        {commits.length >= limit && (
          <button
            type="button"
            onClick={() => setLimit((n) => n + 30)}
            className="mt-1 w-full rounded-md py-1 text-center text-[11px] text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground"
          >
            Load more commits…
          </button>
        )}
      </div>

      {hover && (
        <CommitHoverCard
          commit={hover.commit}
          details={cache[hover.commit.hash]}
          rect={hover.rect}
          onEnter={() => clearTimeout(closeTimer.current)}
          onLeave={scheduleCloseHover}
          onPickFile={inspectFile}
        />
      )}
    </Section>
  )
}

export function ChangesPanel() {
  const wt = useStore((s) => s.active)
  const st = useStore((s) => (s.active ? s.statuses[s.active] : undefined))
  const isGit = useStore((s) => s.repo?.isGit)
  const root = useStore((s) => s.repo?.root)
  const gitBusy = useStore((s) => s.gitBusy)
  const gitOp = useStore((s) => s.gitOp)
  const gitFetching = useStore((s) => s.gitFetching)
  const lastFetchedAt = useStore((s) => s.lastFetchedAt)
  if (!wt || !root) return null
  if (!isGit) {
    return (
      <div className="flex h-full flex-col">
        <PanelHeader title="git" />
        <div className="px-3 py-3">
          <div className="rounded-lg border bg-muted/15 p-3.5">
            <p className="text-xs font-medium text-foreground">Not a git repository</p>
            <p className="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">
              Initialize git in this folder to track changes, view diffs, create branches, and use worktrees.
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
        </div>
      </div>
    )
  }
  if (!st) return <div className="p-4 text-xs text-muted-foreground">Loading…</div>

  const conflicts = st.files.filter((f) => f.conflict)
  const staged = st.files.filter((f) => !f.conflict && !f.untracked && f.x !== ".")
  const unstaged = st.files.filter((f) => !f.conflict && (f.untracked || f.y !== "."))
  const pulling = gitOp === "pull"
  const pushing = gitOp === "push"
  const busy = !!gitBusy
  const hasBehind = !!st.upstream && st.behind > 0
  const hasAhead = !!st.upstream && st.ahead > 0

  return (
    <div className="flex h-full flex-col">
      <PanelHeader title={st.branch ?? "detached"}>
        <Button
          size={hasBehind ? "sm" : "icon-sm"}
          disabled={busy}
          title={hasBehind ? `Pull ${plural(st.behind, "commit")} from ${st.upstream}` : "Pull"}
          className={cn(hasBehind && "h-6 gap-0.5 bg-accent/70 px-1.5 text-[11px] text-foreground hover:bg-accent")}
          onClick={() => void pullGit(wt)}
        >
          {pulling ? <Loader2 className="!size-3 animate-spin" /> : <ArrowDown className="!size-3.5" />}
          {hasBehind && !pulling && <span className="font-mono text-[10.5px] tabular-nums">{st.behind}</span>}
        </Button>
        <Button
          size={hasAhead ? "sm" : "icon-sm"}
          disabled={busy}
          title={
            !st.upstream && st.branch
              ? `Publish "${st.branch}" to origin`
              : hasAhead
                ? `Push ${plural(st.ahead, "commit")} to ${st.upstream}`
                : "Push"
          }
          className={cn(hasAhead && "h-6 gap-0.5 bg-accent/70 px-1.5 text-[11px] text-foreground hover:bg-accent")}
          onClick={() => void pushGit(wt)}
        >
          {pushing ? <Loader2 className="!size-3 animate-spin" /> : <ArrowUp className="!size-3.5" />}
          {hasAhead && !pushing && <span className="font-mono text-[10.5px] tabular-nums">{st.ahead}</span>}
        </Button>
        <Button
          size="icon-sm"
          disabled={gitFetching || busy}
          title={
            gitFetching
              ? "Fetching from remote…"
              : lastFetchedAt
                ? (() => {
                    const ago = timeAgo(lastFetchedAt)
                    return `Fetch & refresh (${ago === "now" ? "fetched just now" : `fetched ${ago} ago`})`
                  })()
                : "Fetch & refresh"
          }
          onClick={() => void fetchGit()}
        >
          <RefreshCw className={cn("!size-3", gitFetching && "animate-spin text-foreground")} />
        </Button>
        <Button
          size="icon-sm"
          title="More git actions"
          onClick={() =>
            void popup([
              { label: "New Branch…", action: () => set({ dialog: { kind: "newBranch" } }) },
              Boolean(st.branch) && { label: `Rename ${st.branch}…`, action: () => set({ dialog: { kind: "renameBranch", from: st.branch! } }) },
              "-",
              { label: "Fetch from Remote", action: () => void fetchGit() },
              "-",
              { label: "Apply / Refresh .gitignore", action: () => void applyGitignore(wt) },
              {
                label: "Open .gitignore",
                action: async () => {
                  const gi = `${wt}/.gitignore`
                  if (!(await api.pathExists(gi))) await api.createFile(gi)
                  void openFile(gi)
                },
              },
              "-",
              { label: "Undo Last Git Action", action: () => void undoGit() },
              { label: "Git Action Log…", action: () => set({ dialog: { kind: "oplog" } }) },
            ])
          }
        >
          <MoreHorizontal className="!size-3.5" />
        </Button>
      </PanelHeader>
      {(gitBusy || gitFetching) && (
        <div className="mx-2 mb-1.5 flex items-center gap-1.5 rounded-md border bg-muted/25 px-2.5 py-1 text-[11px] text-muted-foreground">
          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-foreground/75" />
          <span className="truncate">{gitBusy ? `${gitBusy}…` : "fetching from remote…"}</span>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-6">
        <OperationBanner wt={wt} />
        <CommitBox wt={wt} staged={staged.length} total={st.files.length} />
        {st.files.length === 0 && !st.operation && (
          <div className="px-3 py-2">
            <p className="text-xs text-muted-foreground">Working tree clean.</p>
            {(hasBehind || hasAhead) && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {hasBehind && (
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => void pullGit(wt)}>
                    {pulling ? <Loader2 className="!size-3 animate-spin" /> : <ArrowDown className="!size-3" />}
                    Pull {st.behind}
                  </Button>
                )}
                {hasAhead && (
                  <Button size="sm" variant="default" disabled={busy} onClick={() => void pushGit(wt)}>
                    {pushing ? <Loader2 className="!size-3 animate-spin" /> : <ArrowUp className="!size-3" />}
                    Push {st.ahead}
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
        {conflicts.length > 0 && (
          <Section title="conflicts" count={conflicts.length}>
            {conflicts.map((f) => (
              <FileRow key={f.path} wt={wt} f={f} kind="conflict" />
            ))}
          </Section>
        )}
        {staged.length > 0 && (
          <Section
            title="staged"
            count={staged.length}
            actions={
              <Button size="icon-sm" title="Unstage all" onClick={() => void api.unstage(wt, staged.map((f) => f.path)).then(refreshGit)}>
                <Minus className="!size-3" />
              </Button>
            }
          >
            {staged.map((f) => (
              <FileRow key={f.path} wt={wt} f={f} kind="staged" />
            ))}
          </Section>
        )}
        {unstaged.length > 0 && (
          <Section
            title="changes"
            count={unstaged.length}
            actions={
              <>
                <Button
                  size="icon-sm"
                  title="Discard all changes"
                  onClick={async () => {
                    if (
                      await api.confirm({
                        title: "Discard",
                        message: `Discard all ${plural(st.files.length, "uncommitted change")}, staged or not? Git › Undo brings them back.`,
                        okLabel: "Discard",
                      })
                    )
                      void gitAction("discarding", () => api.discardAll(get().repo!.root, wt), { undoable: true })
                  }}
                >
                  <Undo2 className="!size-3" />
                </Button>
                <Button size="icon-sm" title="Stage all" onClick={() => void api.stage(wt, unstaged.map((f) => f.path)).then(refreshGit)}>
                  <Plus className="!size-3" />
                </Button>
              </>
            }
          >
            {unstaged.map((f) => (
              <FileRow key={f.path} wt={wt} f={f} kind="unstaged" />
            ))}
          </Section>
        )}
        <BranchReview wt={wt} />
        <History wt={wt} />
      </div>
    </div>
  )
}
