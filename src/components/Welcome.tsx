import { FolderOpen, FolderPlus, GitBranch, Loader2, Settings, X } from "lucide-react"
import { useState } from "react"
import markWireframeDark from "@/assets/mark-wireframe-dark.svg"
import markWireframeLight from "@/assets/mark-wireframe-light.svg"
import { CliIcon } from "@/components/CliIcon"
import { Button } from "@/components/ui/button"
import { Kbd, Modal, inputClass } from "@/components/ui/modal"
import { api } from "@/lib/api"
import { inferCli } from "@/lib/clis"
import { popup } from "@/lib/contextMenu"
import { formatAccelerator, useKeybinds } from "@/lib/keybinds"
import { basename, cn, storage, tildify } from "@/lib/utils"
import { set, toast, useStore, type LiveSessionInfo } from "@/store"
import { activateSession, killAll, killLiveSession } from "@/terminal/sessions"
import { forgetRepo, openRepo, pickFolder, recentRepos } from "@/workspace"
import { ThemeToggle } from "./ThemeToggle"

function inferRepoName(url: string): string {
  const cleaned = url.trim().replace(/\/+$/, "")
  const last = cleaned.split(/[/:]/).pop() ?? ""
  return last.replace(/\.git$/i, "")
}

function CloneDialog({ onClose }: { onClose: () => void }) {
  const [url, setUrl] = useState("")
  const [parentDir, setParentDir] = useState(() => storage.get<string>("metaxy:cloneDir", ""))
  const [folderName, setFolderName] = useState("")
  const [cloning, setCloning] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const inferred = inferRepoName(url)
  const effectiveName = folderName.trim() || inferred

  const chooseDir = async () => {
    const dir = await pickFolder("Choose folder to clone into")
    if (dir) {
      setParentDir(dir)
      storage.set("metaxy:cloneDir", dir)
    }
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!url.trim()) return setError("paste a git repository URL")
    let dir = parentDir
    if (!dir) {
      const picked = await pickFolder("Choose folder to clone into")
      if (!picked) return
      dir = picked
      setParentDir(picked)
      storage.set("metaxy:cloneDir", picked)
    }
    setCloning(true)
    setError(null)
    try {
      const cloned = await api.clone(url.trim(), dir, folderName.trim() || undefined)
      onClose()
      await openRepo(cloned)
    } catch (err) {
      setError(String(err).replace(/^Error: /, ""))
    } finally {
      setCloning(false)
    }
  }

  return (
    <Modal onClose={() => !cloning && onClose()} width={460}>
      <form onSubmit={(e) => void submit(e)} className="space-y-4 p-4">
        <div className="flex items-center justify-between">
          <p className="text-sm font-medium">Clone repository</p>
          <Button type="button" size="icon-sm" disabled={cloning} onClick={onClose}>
            <X className="!size-3.5" />
          </Button>
        </div>

        <label className="block space-y-1.5">
          <span className="text-xs text-muted-foreground">repository URL</span>
          <input
            autoFocus
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://github.com/user/repo.git or git@github.com:user/repo.git"
            spellCheck={false}
            disabled={cloning}
            className={cn(inputClass, "font-mono text-xs")}
          />
        </label>

        <div className="space-y-1.5">
          <span className="text-xs text-muted-foreground">destination folder</span>
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1 truncate rounded-md border bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground">
              {parentDir ? tildify(parentDir) : "choose folder…"}
            </div>
            <Button type="button" size="sm" variant="outline" disabled={cloning} onClick={() => void chooseDir()}>
              <FolderOpen className="!size-3.5" />
              browse
            </Button>
          </div>
        </div>

        <label className="block space-y-1.5">
          <span className="text-xs text-muted-foreground">folder name (optional)</span>
          <input
            value={folderName}
            onChange={(e) => setFolderName(e.target.value)}
            placeholder={inferred || "repo-name"}
            spellCheck={false}
            disabled={cloning}
            className={cn(inputClass, "font-mono text-xs")}
          />
        </label>

        {parentDir && effectiveName && (
          <p className="truncate font-mono text-[11px] text-muted-foreground/70">
            {tildify(`${parentDir}/${effectiveName}`)}
          </p>
        )}

        {error && <p className="selectable text-xs text-destructive">{error}</p>}

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" size="sm" disabled={cloning} onClick={onClose}>
            cancel
          </Button>
          <Button type="submit" size="sm" variant="default" disabled={cloning || !url.trim()}>
            {cloning ? (
              <span className="flex items-center gap-1.5">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> cloning…
              </span>
            ) : (
              "clone"
            )}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("")
  const [parentDir, setParentDir] = useState(() =>
    storage.get<string>("metaxy:projectsDir", storage.get<string>("metaxy:cloneDir", "")),
  )
  const [initGit, setInitGit] = useState(true)
  const [addReadme, setAddReadme] = useState(false)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const chooseDir = async () => {
    const dir = await pickFolder("Choose parent folder for new project")
    if (dir) {
      setParentDir(dir)
      storage.set("metaxy:projectsDir", dir)
    }
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const clean = name.trim()
    if (!clean) return setError("enter a project name")
    if (clean.includes("/") || clean.includes("\\") || clean === "." || clean === "..") {
      return setError("project name can't contain path separators")
    }
    let dir = parentDir
    if (!dir) {
      const picked = await pickFolder("Choose parent folder for new project")
      if (!picked) return
      dir = picked
      setParentDir(picked)
      storage.set("metaxy:projectsDir", picked)
    }
    const target = `${dir.replace(/\/+$/, "")}/${clean}`
    setCreating(true)
    setError(null)
    try {
      if (await api.pathExists(target)) {
        setError(`${tildify(target)} already exists`)
        return
      }
      await api.createDir(target)
      if (addReadme) {
        await api.writeText(`${target}/README.md`, `# ${clean}\n`)
      }
      if (initGit) {
        await api.init(target)
      }
      onClose()
      await openRepo(target)
    } catch (err) {
      setError(String(err).replace(/^Error: /, ""))
    } finally {
      setCreating(false)
    }
  }

  return (
    <Modal onClose={() => !creating && onClose()} width={440}>
      <form onSubmit={(e) => void submit(e)} className="space-y-4 p-4">
        <div className="flex items-center justify-between">
          <p className="text-sm font-medium">New project</p>
          <Button type="button" size="icon-sm" disabled={creating} onClick={onClose}>
            <X className="!size-3.5" />
          </Button>
        </div>

        <label className="block space-y-1.5">
          <span className="text-xs text-muted-foreground">project name</span>
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="my-project"
            spellCheck={false}
            disabled={creating}
            className={cn(inputClass, "font-mono text-xs")}
          />
        </label>

        <div className="space-y-1.5">
          <span className="text-xs text-muted-foreground">location</span>
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1 truncate rounded-md border bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground">
              {parentDir ? tildify(parentDir) : "choose folder…"}
            </div>
            <Button type="button" size="sm" variant="outline" disabled={creating} onClick={() => void chooseDir()}>
              <FolderOpen className="!size-3.5" />
              browse
            </Button>
          </div>
        </div>

        <div className="space-y-2 pt-0.5">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground hover:text-foreground">
            <input
              type="checkbox"
              checked={initGit}
              onChange={(e) => setInitGit(e.target.checked)}
              disabled={creating}
              className="rounded border-border"
            />
            <span>Initialize git repository</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground hover:text-foreground">
            <input
              type="checkbox"
              checked={addReadme}
              onChange={(e) => setAddReadme(e.target.checked)}
              disabled={creating}
              className="rounded border-border"
            />
            <span>Create README.md</span>
          </label>
        </div>

        {parentDir && name.trim() && (
          <p className="truncate font-mono text-[11px] text-muted-foreground/70">
            {tildify(`${parentDir.replace(/\/+$/, "")}/${name.trim()}`)}
          </p>
        )}

        {error && <p className="selectable text-xs text-destructive">{error}</p>}

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" size="sm" disabled={creating} onClick={onClose}>
            cancel
          </Button>
          <Button type="submit" size="sm" variant="default" disabled={creating || !name.trim()}>
            {creating ? (
              <span className="flex items-center gap-1.5">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> creating…
              </span>
            ) : (
              "create"
            )}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

export function Welcome() {
  const [recents, setRecents] = useState(recentRepos)
  const [modal, setModal] = useState<"clone" | "new" | null>(null)
  const [error, setError] = useState<string | null>(null)
  const dark = useStore((s) => s.dark)
  const liveSessions = useStore((s) => s.liveSessions)
  const osDropHome = useStore((s) => s.osDropTarget?.kind === "home")
  const keybinds = useKeybinds()

  const run = async (fn: () => Promise<void>) => {
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError(String(e))
    }
  }

  const open = () =>
    run(async () => {
      const dir = await pickFolder("Open a folder")
      if (dir) await openRepo(dir)
    })

  const resumeLive = (item: LiveSessionInfo) =>
    run(async () => {
      await openRepo(item.repoRoot)
      activateSession(item.id)
      set({ terminalOpen: true })
    })

  return (
    <div className={cn("relative flex h-full flex-col", osDropHome && "ring-2 ring-inset ring-foreground/35")}>
      {osDropHome && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-background/70 backdrop-blur-[2px]">
          <div className="rounded-xl border bg-background px-5 py-3 text-sm font-medium text-foreground shadow-xl">
            Drop folder to open in Metaxy
          </div>
        </div>
      )}
      <div data-tauri-drag-region className="flex h-11 shrink-0 items-center justify-end gap-1 px-3">
        <Button
          size="icon"
          onClick={() => set({ settingsOpen: true })}
          title={`Settings (${formatAccelerator(keybinds.settings)})`}
          aria-label="Settings"
        >
          <Settings />
        </Button>
        <ThemeToggle />
      </div>

      <div className="flex flex-1 items-center justify-center overflow-y-auto px-6 pb-16">
        <div className="flex w-full max-w-md flex-col items-center text-center">
          <img
            src={dark ? markWireframeDark : markWireframeLight}
            alt="Metaxy"
            draggable={false}
            className="mb-5 h-28 w-28 select-none opacity-95"
          />

          <h1 className="text-xl font-medium tracking-tight">Metaxy</h1>
          <p className="mt-2.5 max-w-xs text-sm leading-relaxed text-muted-foreground">
            Open a folder, start a new project, or clone a repository to work with files, terminals, and git side by side.
          </p>

          <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
            <button
              onClick={open}
              className="inline-flex items-center gap-2 rounded-lg border bg-muted/40 px-3.5 py-2 text-sm text-foreground transition-colors hover:bg-accent"
            >
              <span>Open folder</span>
              <Kbd>{formatAccelerator(keybinds.openFolder)}</Kbd>
            </button>
            <button
              onClick={() => setModal("new")}
              className="inline-flex items-center gap-1.5 rounded-lg border bg-muted/40 px-3.5 py-2 text-sm text-foreground transition-colors hover:bg-accent"
            >
              <FolderPlus className="h-3.5 w-3.5 text-muted-foreground" />
              <span>New project</span>
            </button>
            <button
              onClick={() => setModal("clone")}
              className="inline-flex items-center gap-1.5 rounded-lg border bg-muted/40 px-3.5 py-2 text-sm text-foreground transition-colors hover:bg-accent"
            >
              <GitBranch className="h-3.5 w-3.5 text-muted-foreground" />
              <span>Clone repo</span>
            </button>
          </div>

          {liveSessions.length > 0 && (
            <div className="mt-8 w-full max-w-sm border-t pt-4 text-left">
              <div className="flex items-center justify-between pb-1.5">
                <p className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-muted-foreground/70">
                  <span className="h-1.5 w-1.5 rounded-full bg-added" />
                  <span>Running terminals ({liveSessions.length})</span>
                </p>
                <button
                  type="button"
                  onClick={() => {
                    killAll()
                    toast("killed all running terminals")
                  }}
                  className="text-[11px] text-muted-foreground/70 transition-colors hover:text-destructive"
                >
                  Kill all
                </button>
              </div>
              <div className="space-y-0.5">
                {liveSessions.map((item) => {
                  const cli = inferCli({ command: item.command, fg: item.fg })
                  return (
                    <div
                      key={item.id}
                      className="group -mx-2 flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent"
                    >
                      <button
                        type="button"
                        onClick={() => resumeLive(item)}
                        title={`Jump to ${item.title} in ${item.repoName}`}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        <CliIcon id={cli?.discover ?? cli?.id ?? item.command.split(/\s+/)[0]} className="h-3.5 w-3.5" />
                        <span className="truncate text-sm text-foreground">{item.title}</span>
                        {item.fg && item.fg !== item.title && (
                          <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground/70">{item.fg}</span>
                        )}
                        <span className="truncate text-xs text-muted-foreground/60">· {item.repoName}</span>
                        <span
                          className={cn(
                            "ml-auto h-1.5 w-1.5 shrink-0 rounded-full",
                            item.busy ? "animate-pulse bg-muted-foreground" : item.unseen ? "bg-foreground" : "bg-added/80",
                          )}
                        />
                      </button>
                      <button
                        type="button"
                        title="Kill terminal"
                        onClick={() => killLiveSession(item.id)}
                        className="invisible shrink-0 rounded p-0.5 text-muted-foreground/60 transition-colors hover:text-destructive group-hover:visible"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {recents.length > 0 && (
            <div className="mt-8 w-full max-w-sm border-t pt-4 text-left">
              <p className="pb-1.5 text-[11px] uppercase tracking-wider text-muted-foreground/60">Recent</p>
              <div className="space-y-0.5">
                {recents.map((r) => {
                  const runningHere = liveSessions.filter((s) => s.repoRoot === r).length
                  return (
                    <div
                      key={r}
                      onContextMenu={(e) => {
                        e.preventDefault()
                        void popup([
                          { label: "Open", action: () => void run(() => openRepo(r)) },
                          { label: "Open in New Window", action: () => void api.newWindow(r) },
                          "-",
                          { label: "Reveal in Finder", action: () => void api.reveal(r) },
                          { label: "Copy Path", action: () => void api.copyText(r).then(() => toast("copied path")) },
                          "-",
                          {
                            label: "Remove from Recents",
                            action: () => {
                              forgetRepo(r)
                              setRecents(recentRepos())
                            },
                          },
                        ])
                      }}
                      className="group -mx-2 flex items-center rounded-md px-2 py-1.5 hover:bg-accent"
                    >
                      <button className="flex min-w-0 flex-1 items-baseline gap-2 text-left" onClick={() => run(() => openRepo(r))}>
                        <span className="shrink-0 text-sm">{basename(r)}</span>
                        <span className="truncate text-xs text-muted-foreground/60">{tildify(r)}</span>
                      </button>
                      {runningHere > 0 && (
                        <span
                          title={`${runningHere} running terminal${runningHere === 1 ? "" : "s"}`}
                          className="ml-2 inline-flex shrink-0 items-center gap-1 text-[10.5px] tabular-nums text-muted-foreground"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-added" />
                          {runningHere}
                        </span>
                      )}
                      <button
                        title="Remove from recents"
                        className="invisible ml-2 text-muted-foreground/60 hover:text-foreground group-hover:visible"
                        onClick={() => {
                          forgetRepo(r)
                          setRecents(recentRepos())
                        }}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {error && <p className="selectable mt-4 text-xs text-destructive">{error}</p>}
        </div>
      </div>

      {modal === "clone" && <CloneDialog onClose={() => setModal(null)} />}
      {modal === "new" && <NewProjectDialog onClose={() => setModal(null)} />}
    </div>
  )
}
