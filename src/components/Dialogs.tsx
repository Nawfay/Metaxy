import { AlertTriangle, Check, CornerDownLeft, GitFork, Loader2, RotateCcw, StickyNote } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { CliIcon } from "@/components/CliIcon"
import { FileIcon } from "@/components/FileIcon"
import { Button } from "@/components/ui/button"
import { Field, Kbd, Modal, inputClass } from "@/components/ui/modal"
import { editor } from "@/editor/controller"
import { api, type DiscoveredSession, type LandStrategy, type OpEntry } from "@/lib/api"
import { getClis } from "@/lib/clis"
import { fuzzyFilter } from "@/lib/fuzzy"
import { pathMatchesHidden } from "@/lib/settings"
import { basename, cn, dirname, mod, storage, tildify, timeAgo } from "@/lib/utils"
import { branchLabel, get, set, showTab, toast, useStore, type NoteDraft } from "@/store"
import { newSession } from "@/terminal/sessions"
import { addNote, createWorktree, createWorktreeWithFork, gitAction, landBranch, openFile, refreshGit } from "@/workspace"

const close = () => set({ dialog: null })

// ---------------------------------------------------------------- new tab

type PickOption =
  | { kind: "cli"; key: string; label: string; command: string; agentId?: string; discover?: string; hint?: string }
  | { kind: "resume"; key: string; label: string; session: DiscoveredSession }

function SessionPicker({ cwd: initialCwd }: { cwd?: string }) {
  const worktrees = useStore((s) => s.worktrees)
  const active = useStore((s) => s.active)
  const repoRoot = useStore((s) => s.repo?.root)
  const [cwd, setCwd] = useState(initialCwd ?? active ?? worktrees[0]?.path ?? "")
  const [query, setQuery] = useState("")
  const [title, setTitle] = useState("")
  const [discovered, setDiscovered] = useState<DiscoveredSession[]>([])
  const last = storage.get<string>("metaxy:lastCli", "claude")

  useEffect(() => {
    const roots = [...new Set([cwd, active, repoRoot, ...worktrees.map((w) => w.path)].filter((x): x is string => !!x))]
    if (roots.length === 0) return
    let alive = true
    void api
      .discoverAgentSessions(roots)
      .then((list) => alive && setDiscovered(list))
      .catch(() => alive && setDiscovered([]))
    return () => {
      alive = false
    }
  }, [cwd, active, repoRoot, worktrees])

  const options = useMemo<PickOption[]>(() => {
    const clis = getClis()
    const base: PickOption[] = [
      ...clis.map((c) => ({ kind: "cli" as const, key: c.id, label: c.name, command: c.command, agentId: c.id, discover: c.discover })),
      { kind: "cli", key: "shell", label: "shell", command: "", hint: "just a shell" },
    ]
    const q = query.trim().toLowerCase()
    const matchingBase = q
      ? base.filter((o) => o.kind === "cli" && (o.label.toLowerCase().includes(q) || o.command.toLowerCase().includes(q)))
      : base
    const matchingResume: PickOption[] = discovered
      .filter((s) => !q || s.title.toLowerCase().includes(q) || s.agent.toLowerCase().includes(q) || s.sessionId.toLowerCase().includes(q))
      .slice(0, 12)
      .map((s) => ({
        kind: "resume",
        key: `resume:${s.agent}:${s.sessionId}`,
        label: s.title,
        session: s,
      }))
    const list: PickOption[] = [...matchingBase, ...matchingResume]
    if (q && !base.some((o) => o.kind === "cli" && o.command.toLowerCase() === q)) {
      list.push({ kind: "cli", key: "custom", label: query.trim(), command: query.trim(), hint: "run this command" })
    }
    return list
  }, [query, discovered])

  const [index, setIndex] = useState(() => Math.max(0, options.findIndex((o) => o.key === last)))
  useEffect(() => setIndex((i) => Math.min(i, Math.max(0, options.length - 1))), [options.length])

  const launch = async (o: PickOption | undefined) => {
    if (!o) return
    close()
    try {
      if (o.kind === "resume") {
        const s = o.session
        const clis = getClis()
        const profile = clis.find((c) => c.discover === s.agent) ?? clis.find((c) => c.id === s.agent)
        const tabTitle = title.trim() || (s.title.length > 22 ? `${s.title.slice(0, 21)}…` : s.title)
        await newSession({
          cwd: s.cwd,
          agentId: profile?.id ?? s.agent,
          sessionId: s.sessionId,
          title: tabTitle,
          isResume: true,
        })
        return
      }
      if (!cwd) return
      if (o.key !== "custom") storage.set("metaxy:lastCli", o.key)
      await newSession({
        cwd,
        agentId: o.agentId,
        command: o.agentId ? undefined : o.command,
        title: title.trim() || (o.key === "custom" ? undefined : o.label.replace(" Code", "")),
      })
    } catch (e) {
      toast(String(e), { error: true })
    }
  }

  const firstResumeIdx = options.findIndex((o) => o.kind === "resume")

  return (
    <Modal onClose={close} width={520}>
      <div className="border-b p-3">
        <input
          autoFocus
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setIndex(0)
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault()
              setIndex((i) => Math.min(options.length - 1, i + 1))
            } else if (e.key === "ArrowUp") {
              e.preventDefault()
              setIndex((i) => Math.max(0, i - 1))
            } else if (e.key === "Enter") {
              e.preventDefault()
              void launch(options[index])
            } else if (!query && /^[1-9]$/.test(e.key)) {
              e.preventDefault()
              void launch(options[Number(e.key) - 1])
            }
          }}
          placeholder="pick a CLI, resume a past session, or type any command"
          spellCheck={false}
          className="w-full bg-transparent font-mono text-sm placeholder:font-sans placeholder:text-muted-foreground/50 focus:outline-none"
        />
      </div>
      <div className="max-h-80 overflow-y-auto p-1.5">
        {options.map((o, i) => (
          <div key={o.key + (o.kind === "cli" ? o.command : "")}>
            {i === firstResumeIdx && (
              <p className="mt-1.5 border-t px-2.5 pb-1 pt-2 text-[10.5px] uppercase tracking-wider text-muted-foreground/60">
                Resume past session
              </p>
            )}
            <button
              onMouseEnter={() => setIndex(i)}
              onClick={() => void launch(o)}
              className={cn("flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left", i === index && "bg-accent")}
            >
              {o.kind === "cli" ? (
                <>
                  <span className="w-4 text-center font-mono text-[11px] text-muted-foreground/60">{!query && i < 9 ? i + 1 : ""}</span>
                  <CliIcon id={o.discover && o.discover !== "none" ? o.discover : o.agentId} className="h-3.5 w-3.5" />
                  <span className="text-sm">{o.label}</span>
                  {o.command && o.command !== o.label && (
                    <span className="truncate font-mono text-xs text-muted-foreground">{o.command}</span>
                  )}
                  {o.hint && <span className="ml-auto text-[11px] text-muted-foreground/60">{o.hint}</span>}
                  {i === index && <CornerDownLeft className={cn("h-3.5 w-3.5 text-muted-foreground", !o.hint && "ml-auto")} />}
                </>
              ) : (
                <>
                  <CliIcon id={o.session.agent} className="h-3.5 w-3.5" />
                  <span className="w-10 shrink-0 font-mono text-[10.5px] text-muted-foreground">{o.session.agent}</span>
                  <span className="min-w-0 flex-1 truncate text-xs text-foreground/90">{o.label}</span>
                  <span className="shrink-0 text-[10.5px] text-muted-foreground/50">{timeAgo(o.session.updatedAt)}</span>
                  {i === index && <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
                </>
              )}
            </button>
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2 border-t px-3 py-2.5">
        <select
          value={cwd}
          onChange={(e) => setCwd(e.target.value)}
          className="min-w-0 flex-1 rounded-md border bg-background px-2 py-1 text-xs focus:outline-none"
          title="Where the tab opens"
        >
          {worktrees.map((w) => (
            <option key={w.path} value={w.path}>
              {branchLabel(w)} — {tildify(w.path)}
            </option>
          ))}
          {cwd && !worktrees.some((w) => w.path === cwd) && <option value={cwd}>{tildify(cwd)}</option>}
        </select>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="tab name (optional)"
          className="w-40 rounded-md border bg-background px-2 py-1 text-xs placeholder:text-muted-foreground/50 focus:outline-none"
        />
      </div>
    </Modal>
  )
}

// ---------------------------------------------------------------- new worktree

function NewWorktree({ branch: preset }: { branch?: string }) {
  const repo = useStore((s) => s.repo)!
  const branches = useStore((s) => s.branches)
  const target = useStore((s) => s.target)
  const free = branches.filter((b) => !b.remote && !b.worktree)
  const presetExists = !!preset && branches.some((b) => b.name === preset || b.name.endsWith(`/${preset}`))
  const [mode, setMode] = useState<"new" | "existing">(presetExists ? "existing" : "new")
  const [name, setName] = useState(preset ?? "")
  const [base, setBase] = useState(target ?? "HEAD")
  const [then, setThen] = useState<string>(() => storage.get("metaxy:wtThen", "claude"))
  const [path, setPath] = useState("")
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const b = name.trim()
    if (!b) return setPath("")
    let alive = true
    void api.worktreePath(repo.root, b).then((p) => alive && setPath(p))
    return () => {
      alive = false
    }
  }, [name, repo.root])

  const clis = getClis()
  const submit = async () => {
    const b = name.trim()
    if (!b || busy) return
    setBusy(true)
    storage.set("metaxy:wtThen", then)
    const cli = then === "none" ? null : then === "shell" ? "" : (clis.find((c) => c.id === then)?.command ?? null)
    close()
    await createWorktree({ branch: b, base: mode === "new" ? base : null, open: cli })
  }

  const localNames = branches.filter((b) => !b.remote).map((b) => b.name)
  return (
    <Modal onClose={close} width={460}>
      <form
        className="space-y-4 p-4"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <div className="flex items-center justify-between">
          <p className="text-sm font-medium">New worktree</p>
          <div className="flex rounded-md border p-0.5 text-xs">
            {(["new", "existing"] as const).map((m) => (
              <button
                type="button"
                key={m}
                onClick={() => setMode(m)}
                className={cn("rounded px-2 py-0.5", mode === m ? "bg-accent text-foreground" : "text-muted-foreground")}
              >
                {m === "new" ? "new branch" : "existing branch"}
              </button>
            ))}
          </div>
        </div>
        {mode === "new" ? (
          <>
            <Field label="branch">
              <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="feat/thing" spellCheck={false} className={cn(inputClass, "font-mono")} />
            </Field>
            <Field label="from">
              <select value={base} onChange={(e) => setBase(e.target.value)} className={inputClass}>
                {[...new Set([target ?? "HEAD", ...localNames])].map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </Field>
          </>
        ) : (
          <Field label="branch" hint="Branches not checked out anywhere. Remote-only branches are tracked automatically.">
            <input
              autoFocus
              list="metaxy-free-branches"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="branch name"
              spellCheck={false}
              className={cn(inputClass, "font-mono")}
            />
            <datalist id="metaxy-free-branches">
              {free.map((b) => (
                <option key={b.name} value={b.name} />
              ))}
            </datalist>
          </Field>
        )}
        <Field label="then open">
          <select value={then} onChange={(e) => setThen(e.target.value)} className={inputClass}>
            {clis.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
            <option value="shell">shell</option>
            <option value="none">nothing</option>
          </select>
        </Field>
        {path && <p className="truncate font-mono text-[11px] text-muted-foreground">{tildify(path)}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" onClick={close}>
            cancel
          </Button>
          <Button type="submit" size="sm" variant="default" disabled={!name.trim() || busy}>
            create
          </Button>
        </div>
      </form>
    </Modal>
  )
}

// ---------------------------------------------------------------- land

const STRATEGIES: { id: LandStrategy; label: string; hint: string }[] = [
  { id: "merge", label: "merge commit", hint: "keeps every commit, adds a merge commit" },
  { id: "squash", label: "squash", hint: "one commit with all the changes" },
  { id: "ff", label: "fast-forward", hint: "only if the branch is already up to date" },
]

function Land({ branch }: { branch: string }) {
  const repo = useStore((s) => s.repo)!
  const target = useStore((s) => s.target)!
  const check = useStore((s) => s.checks[branch])
  const hasWorktree = useStore((s) => s.worktrees.some((w) => w.branch === branch && !w.main))
  const [strategy, setStrategy] = useState<LandStrategy>(() => storage.get("metaxy:landStrategy", "merge"))
  const [message, setMessage] = useState("")
  const [cleanup, setCleanup] = useState(false)
  const [probe, setProbe] = useState<{ clean: boolean | null; files: string[] } | null>(null)

  useEffect(() => {
    let alive = true
    void api.mergeCheck(repo.root, target, branch).then(([clean, files]) => alive && setProbe({ clean, files }))
    return () => {
      alive = false
    }
  }, [repo.root, target, branch])

  const behind = check?.behind ?? 0
  const blocked = probe?.clean === false || (strategy === "ff" && behind > 0)
  const submit = async () => {
    storage.set("metaxy:landStrategy", strategy)
    close()
    await landBranch(branch, strategy, message.trim() || null, cleanup)
  }

  return (
    <Modal onClose={close} width={480}>
      <div className="space-y-4 p-4">
        <p className="text-sm">
          Land <span className="font-mono font-medium">{branch}</span> on <span className="font-mono font-medium">{target}</span>
        </p>
        <div className="rounded-lg border px-3 py-2 text-xs">
          {!probe && (
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" /> checking…
            </span>
          )}
          {probe?.clean === true && (
            <span className="flex items-center gap-1.5 text-added">
              <Check className="h-3.5 w-3.5" /> merges cleanly · {check ? `${check.ahead} commits` : ""}
            </span>
          )}
          {probe?.clean === false && (
            <div className="text-warning">
              <span className="flex items-center gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5" /> conflicts with {target}
              </span>
              <p className="mt-1 font-mono text-[11px]">{probe.files.join(", ")}</p>
              <p className="mt-1.5 text-muted-foreground">Merge or rebase {target} into the branch first and resolve them there.</p>
            </div>
          )}
          {probe?.clean === null && <span className="text-muted-foreground">couldn&apos;t test the merge</span>}
        </div>
        <div className="space-y-1">
          {STRATEGIES.map((s) => (
            <label key={s.id} className="flex cursor-pointer items-baseline gap-2 rounded-md px-1 py-1 hover:bg-accent/50">
              <input type="radio" checked={strategy === s.id} onChange={() => setStrategy(s.id)} />
              <span className="text-sm">{s.label}</span>
              <span className="text-xs text-muted-foreground">{s.id === "ff" && behind > 0 ? `${target} has ${behind} newer commits` : s.hint}</span>
            </label>
          ))}
        </div>
        {strategy !== "ff" && (
          <Field label="message (optional)">
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={2}
              placeholder={strategy === "squash" ? `${branch} + list of its commits` : `Merge branch '${branch}'`}
              className={cn(inputClass, "resize-none")}
            />
          </Field>
        )}
        {hasWorktree && (
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input type="checkbox" checked={cleanup} onChange={(e) => setCleanup(e.target.checked)} />
            then remove its worktree and branch
          </label>
        )}
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-muted-foreground/70">Undo with ⌥{mod}Z</span>
          <div className="flex gap-2">
            <Button size="sm" onClick={close}>
              cancel
            </Button>
            <Button size="sm" variant="default" disabled={blocked || !probe} onClick={() => void submit()}>
              land
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  )
}

// ---------------------------------------------------------------- quick open

function QuickOpen() {
  const root = useStore((s) => s.active)!
  const hiddenPatterns = useStore((s) => s.prefs.hiddenPatterns)
  const [files, setFiles] = useState<string[] | null>(null)
  const [query, setQuery] = useState("")
  const [index, setIndex] = useState(0)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void api
      .listFiles(root)
      .then((all) => setFiles(all.filter((f) => !pathMatchesHidden(f, hiddenPatterns))))
      .catch(() => setFiles([]))
  }, [root, hiddenPatterns])

  const recent = storage.get<string[]>(`metaxy:recentFiles:${root}`, [])
  const results = useMemo(() => {
    if (!files) return []
    if (!query.trim()) {
      const set = new Set(files)
      const r = recent.filter((f) => set.has(f))
      return [...r, ...files.filter((f) => !r.includes(f))].slice(0, 60).map((item) => ({ item, hits: [] as number[] }))
    }
    return fuzzyFilter(query, files)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, query])

  useEffect(() => {
    list.current?.querySelector(`[data-i="${index}"]`)?.scrollIntoView({ block: "nearest" })
  }, [index])

  const pick = (rel: string | undefined) => {
    if (!rel) return
    storage.set(`metaxy:recentFiles:${root}`, [rel, ...recent.filter((r) => r !== rel)].slice(0, 20))
    close()
    void openFile(`${root}/${rel}`)
  }

  return (
    <Modal onClose={close} width={560}>
      <div className="border-b p-3">
        <input
          autoFocus
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setIndex(0)
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault()
              setIndex((i) => Math.min(results.length - 1, i + 1))
            } else if (e.key === "ArrowUp") {
              e.preventDefault()
              setIndex((i) => Math.max(0, i - 1))
            } else if (e.key === "Enter") {
              e.preventDefault()
              pick(results[index]?.item)
            }
          }}
          placeholder="go to file"
          spellCheck={false}
          className="w-full bg-transparent text-sm placeholder:text-muted-foreground/50 focus:outline-none"
        />
      </div>
      <div ref={list} className="max-h-[50vh] overflow-y-auto p-1.5">
        {!files && <p className="p-3 text-xs text-muted-foreground">indexing…</p>}
        {files && results.length === 0 && <p className="p-3 text-xs text-muted-foreground">no matches</p>}
        {results.map((r, i) => {
          const name = basename(r.item)
          const nameStart = r.item.length - name.length
          const hit = new Set(r.hits)
          return (
            <button
              key={r.item}
              data-i={i}
              onMouseEnter={() => setIndex(i)}
              onClick={() => pick(r.item)}
              className={cn("flex w-full items-center gap-2 rounded-md px-2.5 py-1 text-left", i === index && "bg-accent")}
            >
              <FileIcon path={r.item} className="h-3.5 w-3.5" />
              <span className="shrink-0 text-[13px]">
                {[...name].map((ch, j) => (
                  <span key={j} className={cn(hit.has(nameStart + j) && "font-semibold text-foreground underline decoration-muted-foreground/50 underline-offset-2")}>
                    {ch}
                  </span>
                ))}
              </span>
              <span className="truncate text-[11px] text-muted-foreground/70">{r.item.includes("/") ? dirname(r.item) : ""}</span>
            </button>
          )
        })}
      </div>
    </Modal>
  )
}

// ---------------------------------------------------------------- git history

function OpLog() {
  const root = useStore((s) => s.repo?.root)!
  const [entries, setEntries] = useState<OpEntry[] | null>(null)
  const load = () => void api.oplog(root).then(setEntries).catch((e) => toast(String(e), { error: true }))
  useEffect(load, [root])

  const restore = async (e: OpEntry) => {
    await editor.flush()
    set({ gitBusy: "restoring", gitOp: "other" })
    try {
      await api.restoreEntry(root, e.id)
      for (const f of get().files) void editor.external(f)
      set((s) => ({ treeTick: s.treeTick + 1, dirtyDirs: [] }))
      toast(`restored state from before: ${e.label}`)
      load()
    } catch (err) {
      toast(String(err), { error: true })
    } finally {
      set({ gitBusy: null, gitOp: null })
      await refreshGit()
    }
  }

  return (
    <Modal onClose={close} width={520}>
      <div className="border-b px-4 py-3">
        <p className="text-sm font-medium">Git actions</p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Everything destructive Metaxy did, newest first. Restoring puts branches and files back to how they were right before that action.
        </p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {entries?.length === 0 && <p className="p-3 text-xs text-muted-foreground">Nothing yet.</p>}
        {entries?.map((e) => (
          <div key={e.id} className="group flex items-center gap-2 rounded-md px-2.5 py-1.5 hover:bg-accent/50">
            <span className={cn("min-w-0 flex-1 truncate text-[13px]", (e.undone || e.safety) && "text-muted-foreground")}>
              {e.label}
              {e.undone && <span className="ml-1.5 text-[11px]">· undone</span>}
            </span>
            <span className="shrink-0 text-[11px] text-muted-foreground/60">{timeAgo(e.ts)}</span>
            <Button size="icon-sm" className="invisible group-hover:visible" title="Restore to before this" onClick={() => void restore(e)}>
              <RotateCcw className="!size-3.5" />
            </Button>
          </div>
        ))}
      </div>
    </Modal>
  )
}

// ---------------------------------------------------------------- fork into worktree

function ForkWorktree({
  sourceCwd,
  agentId,
  sessionId,
  title,
  command,
}: {
  sourceCwd: string
  agentId?: string
  sessionId?: string
  title?: string
  command?: string
}) {
  const repo = useStore((s) => s.repo)!
  const branches = useStore((s) => s.branches)
  const target = useStore((s) => s.target)
  const activeBranch = useStore((s) => (s.active ? s.statuses[s.active]?.branch : null))
  const defaultSlug = (title ?? agentId ?? "session")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 20)
  const [name, setName] = useState(`fork/${defaultSlug || "explore"}`)
  const [base, setBase] = useState(activeBranch ?? target ?? "HEAD")
  const [path, setPath] = useState("")
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const b = name.trim()
    if (!b) return setPath("")
    let alive = true
    void api.worktreePath(repo.root, b).then((p) => alive && setPath(p))
    return () => {
      alive = false
    }
  }, [name, repo.root])

  const submit = async () => {
    const b = name.trim()
    if (!b || busy) return
    setBusy(true)
    close()
    await createWorktreeWithFork({ branch: b, base, sourceCwd, agentId, sessionId, title, command })
  }

  const localNames = branches.filter((b) => !b.remote).map((b) => b.name)

  return (
    <Modal onClose={close} width={460}>
      <form
        className="space-y-4 p-4"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <div className="flex items-center gap-2">
          <GitFork className="h-4 w-4 text-muted-foreground" />
          <p className="text-sm font-medium">Fork session into new worktree</p>
        </div>
        <p className="text-xs text-muted-foreground">
          Creates an isolated git worktree branch and launches a forked copy of <span className="text-foreground">{title ?? agentId ?? "this session"}</span> inside it.
        </p>
        <Field label="new branch">
          <input
            autoFocus
            value={name}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setName(e.target.value)}
            placeholder="fork/idea"
            spellCheck={false}
            className={cn(inputClass, "font-mono")}
          />
        </Field>
        <Field label="branch from">
          <select value={base} onChange={(e) => setBase(e.target.value)} className={inputClass}>
            {[...new Set([activeBranch ?? "HEAD", target ?? "HEAD", ...localNames])].map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </Field>
        {path && <p className="truncate font-mono text-[11px] text-muted-foreground">{tildify(path)}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" onClick={close}>
            cancel
          </Button>
          <Button type="submit" size="sm" variant="default" disabled={!name.trim() || busy}>
            fork &amp; create
          </Button>
        </div>
      </form>
    </Modal>
  )
}

// ---------------------------------------------------------------- quick note composer

function QuickNoteModal({ draft }: { draft: NoteDraft }) {
  const [comment, setComment] = useState("")
  const [text, setText] = useState(draft.text)
  const dismiss = () => set({ noteDraft: null })

  const save = (openPanel = false) => {
    addNote(text, draft.source, false, comment)
    dismiss()
    if (openPanel) showTab("notes")
    toast("saved to notes")
  }

  const fromLabel =
    draft.source?.from === "editor"
      ? `${draft.source.file}${draft.source.line ? `:${draft.source.line}` : ""}`
      : draft.source?.title ?? "terminal"

  return (
    <Modal onClose={dismiss} width={500}>
      <form
        className="space-y-3 p-4"
        onSubmit={(e) => {
          e.preventDefault()
          save(false)
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <StickyNote className="h-4 w-4 text-muted-foreground" />
            <p className="text-sm font-medium">Save to Notes</p>
          </div>
          <span className="truncate text-[11px] text-muted-foreground/70">
            from {fromLabel}
            {draft.source?.branch ? ` · ${draft.source.branch}` : ""}
          </span>
        </div>

        <input
          autoFocus
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          placeholder="Add a short note or label (optional)…"
          className={inputClass}
        />

        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              save(false)
            }
          }}
          rows={Math.min(8, Math.max(3, text.split("\n").length))}
          className={cn(inputClass, "resize-y bg-muted/25 font-mono text-xs leading-relaxed")}
        />

        <div className="flex items-center justify-between pt-1">
          <span className="text-[11px] text-muted-foreground/60">
            <Kbd>↵</Kbd> save · <Kbd>Esc</Kbd> cancel
          </span>
          <div className="flex gap-2">
            <Button type="button" size="sm" onClick={dismiss}>
              Cancel
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => save(true)}>
              Save &amp; view
            </Button>
            <Button type="submit" size="sm" variant="default">
              Save note
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  )
}

// ---------------------------------------------------------------- new / rename branch

function NewBranch() {
  const repo = useStore((s) => s.repo)!
  const active = useStore((s) => s.active)!
  const branches = useStore((s) => s.branches)
  const currentBranch = useStore((s) => s.worktrees.find((w) => w.path === active)?.branch ?? s.statuses[active]?.branch ?? null)
  const target = useStore((s) => s.target)
  const [name, setName] = useState("")
  const [base, setBase] = useState(currentBranch ?? target ?? "HEAD")
  const [busy, setBusy] = useState(false)

  const localNames = branches.filter((b) => !b.remote).map((b) => b.name)
  const baseChoices = [...new Set([currentBranch, target, "HEAD", ...localNames].filter((x): x is string => Boolean(x)))]

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const clean = name.trim()
    if (!clean) return
    setBusy(true)
    try {
      close()
      await gitAction(`creating ${clean}`, () => api.switchBranch(repo.root, active, clean, base), { undoable: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal onClose={close} width={440}>
      <form onSubmit={(e) => void submit(e)} className="space-y-4 p-4">
        <div>
          <p className="text-sm font-medium">New branch</p>
          <p className="mt-0.5 text-xs text-muted-foreground">Creates and switches to the new branch in your current folder.</p>
        </div>
        <Field label="branch name">
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="feat/my-change"
            spellCheck={false}
            className={cn(inputClass, "font-mono")}
          />
        </Field>
        <Field label="from">
          <select value={base} onChange={(e) => setBase(e.target.value)} className={inputClass}>
            {baseChoices.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" onClick={close}>
            cancel
          </Button>
          <Button type="submit" size="sm" variant="default" disabled={!name.trim() || busy}>
            create &amp; switch
          </Button>
        </div>
      </form>
    </Modal>
  )
}

function RenameBranch({ from }: { from: string }) {
  const repo = useStore((s) => s.repo)!
  const [to, setTo] = useState(from)
  const [busy, setBusy] = useState(false)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const clean = to.trim()
    if (!clean || clean === from) return close()
    setBusy(true)
    try {
      close()
      await gitAction(`renaming ${from}`, () => api.branchRename(repo.root, from, clean), { undoable: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal onClose={close} width={420}>
      <form onSubmit={(e) => void submit(e)} className="space-y-4 p-4">
        <p className="text-sm font-medium">
          Rename branch <span className="font-mono text-muted-foreground">{from}</span>
        </p>
        <Field label="new name">
          <input
            autoFocus
            value={to}
            onChange={(e) => setTo(e.target.value)}
            spellCheck={false}
            className={cn(inputClass, "font-mono")}
          />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" onClick={close}>
            cancel
          </Button>
          <Button type="submit" size="sm" variant="default" disabled={!to.trim() || to.trim() === from || busy}>
            rename
          </Button>
        </div>
      </form>
    </Modal>
  )
}

export function Dialogs() {
  const dialog = useStore((s) => s.dialog)
  const noteDraft = useStore((s) => s.noteDraft)
  const hasRepo = useStore((s) => !!s.repo)

  const modal = (() => {
    if (!dialog || !hasRepo) return null
    switch (dialog.kind) {
      case "session":
        return <SessionPicker cwd={dialog.cwd} />
      case "newBranch":
        return <NewBranch />
      case "renameBranch":
        return <RenameBranch from={dialog.from} />
      case "worktree":
        return <NewWorktree branch={dialog.branch} />
      case "forkWorktree":
        return (
          <ForkWorktree
            sourceCwd={dialog.sourceCwd}
            agentId={dialog.agentId}
            sessionId={dialog.sessionId}
            title={dialog.title}
            command={dialog.command}
          />
        )
      case "land":
        return <Land branch={dialog.branch} />
      case "quickopen":
        return <QuickOpen />
      case "oplog":
        return <OpLog />
    }
  })()

  return (
    <>
      {modal}
      {hasRepo && noteDraft && <QuickNoteModal draft={noteDraft} />}
    </>
  )
}
