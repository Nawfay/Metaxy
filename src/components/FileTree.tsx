import { ChevronRight, FilePlus, Folder, FolderPlus } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { editor } from "@/editor/controller"
import { api, type Entry } from "@/lib/api"
import { popup } from "@/lib/contextMenu"
import { startNativeFileDrag } from "@/lib/nativeDrag"
import { matchesHiddenPattern } from "@/lib/settings"
import { basename, cn, dirname, relative, storage } from "@/lib/utils"
import { get, set, toast, updatePrefs, useStore } from "@/store"
import { openLauncherTab, pasteInto } from "@/terminal/sessions"
import { addToGitignore, applyGitignore, openFile, refreshGitSoon } from "@/workspace"
import { FileIcon } from "./FileIcon"
import { PanelHeader } from "./Sidebar"

type Pending = { kind: "file" | "dir"; dir: string } | { kind: "rename"; path: string } | null
type DragItem = { path: string; isDir: boolean }
type ActiveDrag = DragItem & { x: number; y: number }

const STATUS_COLOR: Record<string, string> = {
  M: "text-warning",
  A: "text-added",
  "?": "text-added",
  D: "text-removed",
  R: "text-warning",
  U: "text-destructive",
}

function canDropInto(drag: DragItem | null, destDir: string): boolean {
  if (!drag) return false
  if (dirname(drag.path) === destDir) return false
  if (drag.path === destDir) return false
  if (drag.isDir && destDir.startsWith(drag.path + "/")) return false
  return true
}

function InlineInput({ initial, depth, onDone }: { initial: string; depth: number; onDone: (value: string | null) => void }) {
  const [value, setValue] = useState(initial)
  return (
    <div style={{ paddingLeft: 10 + depth * 12 }} className="py-0.5 pr-2">
      <input
        autoFocus
        value={value}
        onPointerDown={(e) => e.stopPropagation()}
        onFocus={(e) => {
          const dot = initial.lastIndexOf(".")
          e.currentTarget.setSelectionRange(0, dot > 0 ? dot : initial.length)
        }}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => onDone(null)}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === "Enter") onDone(value.trim() || null)
          if (e.key === "Escape") onDone(null)
        }}
        className="w-full rounded border bg-background px-1.5 py-0.5 text-[13px] focus:outline-none focus:ring-1 focus:ring-ring"
      />
    </div>
  )
}

export function FileTree() {
  const root = useStore((s) => s.active)
  const tick = useStore((s) => s.treeTick)
  const current = useStore((s) => s.current)
  const files = useStore((s) => (s.active ? s.statuses[s.active]?.files : undefined))
  const [children, setChildren] = useState<Record<string, Entry[]>>({})
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [pending, setPending] = useState<Pending>(null)
  const [drag, setDrag] = useState<ActiveDrag | null>(null)
  const [dropDir, setDropDir] = useState<string | null>(null)

  const treeRef = useRef<HTMLDivElement>(null)
  const suppressClickRef = useRef(false)
  const expandTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const storeKey = `metaxy:expanded:${root}`

  const load = useCallback(async (dir: string) => {
    try {
      const list = await api.listDir(dir)
      setChildren((c) => ({ ...c, [dir]: list }))
    } catch {
      setChildren((c) => {
        const next = { ...c }
        delete next[dir]
        return next
      })
    }
  }, [])

  // New root: restore what was expanded there.
  useEffect(() => {
    if (!root) return
    const saved = new Set(storage.get<string[]>(storeKey, []))
    setExpanded(saved)
    setChildren({})
    void load(root)
    saved.forEach((d) => void load(d))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root])

  // Anything changed on disk: reload only the dirty directories (or all expanded dirs if dirtyDirs is empty).
  useEffect(() => {
    if (!root || tick === 0) return
    const dirty = useStore.getState().dirtyDirs
    if (dirty.length === 0) {
      void load(root)
      expanded.forEach((d) => void load(d))
      return
    }
    const dirtySet = new Set(dirty)
    if (dirtySet.has(root)) void load(root)
    expanded.forEach((d) => {
      if (dirtySet.has(d)) void load(d)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick])

  const expandFolder = useCallback(
    (dir: string) => {
      setExpanded((prev) => {
        if (prev.has(dir)) return prev
        const next = new Set(prev)
        next.add(dir)
        storage.set(storeKey, [...next])
        void load(dir)
        return next
      })
    },
    [load, storeKey],
  )

  const toggle = (dir: string) => {
    const next = new Set(expanded)
    if (next.has(dir)) next.delete(dir)
    else {
      next.add(dir)
      void load(dir)
    }
    setExpanded(next)
    storage.set(storeKey, [...next])
  }

  const status = useMemo(() => {
    const map = new Map<string, string>()
    const dirs = new Set<string>()
    for (const f of files ?? []) {
      const letter = f.conflict ? "U" : f.untracked ? "?" : f.y !== "." ? f.y : f.x
      map.set(f.path, letter)
      let d = dirname(f.path)
      while (d && d !== "/" && d !== ".") {
        dirs.add(d)
        d = d.includes("/") ? dirname(d) : ""
      }
    }
    return { map, dirs }
  }, [files])

  if (!root) return null

  const create = async (kind: "file" | "dir", dir: string, name: string) => {
    const path = `${dir}/${name}`
    try {
      if (kind === "file") {
        await api.createFile(path)
        await load(dirname(path))
        await openFile(path)
      } else {
        await api.createDir(path)
        await load(dir)
      }
    } catch (e) {
      toast(String(e), { error: true })
    }
  }

  const move = async (from: string, destDir: string, isDir: boolean) => {
    const to = `${destDir}/${basename(from)}`
    if (to === from) return
    try {
      if (await api.pathExists(to)) {
        toast(`${basename(to)} already exists in ${basename(destDir)}`, { error: true })
        return
      }
      await editor.flush()
      await api.renamePath(from, to)
      editor.renamed(from, to)

      // Remap expanded folder paths if a directory was moved.
      if (isDir) {
        setExpanded((prev) => {
          let changed = false
          const next = new Set<string>()
          for (const d of prev) {
            if (d === from || d.startsWith(from + "/")) {
              next.add(to + d.slice(from.length))
              changed = true
            } else {
              next.add(d)
            }
          }
          if (changed) storage.set(storeKey, [...next])
          return changed ? next : prev
        })
      }

      const oldParent = dirname(from)
      await Promise.all([load(oldParent), load(destDir)])
      if (isDir) void load(to)
      refreshGitSoon(150)
    } catch (e) {
      toast(String(e), { error: true })
    }
  }

  const rename = async (from: string, name: string) => {
    const to = `${dirname(from)}/${name}`
    if (to === from) return
    try {
      await editor.flush()
      await api.renamePath(from, to)
      editor.renamed(from, to)
      await load(dirname(from))
      refreshGitSoon(150)
    } catch (e) {
      toast(String(e), { error: true })
    }
  }

  const trash = async (e: Entry) => {
    if (get().prefs.confirmTrash) {
      const res = await api.confirmWithSuppress({
        title: "Delete",
        message: `Move ${e.name} to the Trash?`,
        okLabel: "Move to Trash",
        cancelLabel: "Cancel",
        suppressLabel: "Don't ask again",
      })
      if (!res.confirmed) return
      if (res.suppress) updatePrefs({ confirmTrash: false })
    }
    try {
      for (const f of get().files.filter((f) => f === e.path || f.startsWith(e.path + "/"))) await editor.close(f)
      await api.trashPath(e.path)
      await load(dirname(e.path))
      refreshGitSoon(150)
      toast(`moved ${e.name} to Trash`)
    } catch (err) {
      toast(String(err), { error: true })
    }
  }

  // Pointer-based drag & drop (works reliably inside Tauri WKWebView where HTML5 draggable is intercepted).
  const startDrag = (e: React.PointerEvent, item: DragItem) => {
    if (e.button !== 0) return
    const startX = e.clientX
    const startY = e.clientY
    let dragging = false
    let currentDrop: string | null = null
    let currentHoverDir: string | null = null

    const findTarget = (x: number, y: number): { dir: string | null; isFolderRow: boolean } => {
      const els = document.elementsFromPoint(x, y)
      for (const el of els) {
        const target = (el as HTMLElement).closest?.("[data-drop-dir]") as HTMLElement | null
        if (!target) continue
        const dir = target.dataset.dropDir ?? null
        const isFolderRow = target.dataset.dropFolder === "1"
        if (dir && canDropInto(item, dir)) return { dir, isFolderRow }
        if (dir) return { dir: null, isFolderRow: false }
      }
      return { dir: null, isFolderRow: false }
    }

    const cleanup = () => {
      clearTimeout(expandTimer.current)
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
      window.removeEventListener("pointercancel", onCancel)
      window.removeEventListener("keydown", onKey)
      document.body.style.userSelect = ""
      setDrag(null)
      setDropDir(null)
    }

    const onCancel = () => {
      cleanup()
      setTimeout(() => {
        suppressClickRef.current = false
      }, 0)
    }

    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") onCancel()
    }

    const onMove = (ev: PointerEvent) => {
      if (!dragging) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return
        dragging = true
        suppressClickRef.current = true
        document.body.style.userSelect = "none"
      }

      // Hand off seamlessly to a real macOS/OS native file drag once the cursor leaves the FileTree
      // or reaches the window edge (or Option/Alt is held), so files drop straight into Firefox, Slack, Finder, or Terminal.
      const treeRect = treeRef.current?.getBoundingClientRect()
      const leftTree =
        treeRect != null &&
        (ev.clientX < treeRect.left + 8 ||
          ev.clientX > treeRect.right - 2 ||
          ev.clientY < treeRect.top + 4 ||
          ev.clientY > treeRect.bottom - 4)
      const nearWindowEdge =
        ev.clientX <= 12 ||
        ev.clientX >= window.innerWidth - 12 ||
        ev.clientY <= 12 ||
        ev.clientY >= window.innerHeight - 12
      if (leftTree || nearWindowEdge || ev.altKey) {
        cleanup()
        setTimeout(() => {
          suppressClickRef.current = false
        }, 0)
        void startNativeFileDrag([item.path], basename(item.path), item.isDir)
        return
      }

      setDrag({ ...item, x: ev.clientX, y: ev.clientY })
      const hit = findTarget(ev.clientX, ev.clientY)
      if (hit.dir !== currentDrop) {
        currentDrop = hit.dir
        currentHoverDir = hit.isFolderRow ? hit.dir : null
        setDropDir(hit.dir)
        clearTimeout(expandTimer.current)
        if (currentHoverDir) {
          const dirToOpen = currentHoverDir
          expandTimer.current = setTimeout(() => expandFolder(dirToOpen), 450)
        }
      }
    }

    const onUp = () => {
      const destDir = currentDrop
      const shouldExpand = currentHoverDir
      const wasDragging = dragging
      cleanup()
      if (wasDragging) {
        setTimeout(() => {
          suppressClickRef.current = false
        }, 0)
      }
      if (wasDragging && destDir && canDropInto(item, destDir)) {
        if (shouldExpand) expandFolder(shouldExpand)
        void move(item.path, destDir, item.isDir)
      }
    }

    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp)
    window.addEventListener("pointercancel", onCancel)
    window.addEventListener("keydown", onKey)
  }

  const isGit = useStore((s) => !!s.repo?.isGit)
  const hiddenPatterns = useStore((s) => s.prefs.hiddenPatterns)
  const osDropDir = useStore((s) => (s.osDropTarget?.kind === "dir" ? s.osDropTarget.dir : null))
  const activeDropDir = dropDir ?? osDropDir

  const duplicate = async (e: Entry) => {
    try {
      await editor.flush()
      const created = await api.duplicatePath(e.path)
      await load(dirname(e.path))
      if (!e.dir) await openFile(created)
      refreshGitSoon(150)
    } catch (err) {
      toast(String(err), { error: true })
    }
  }

  const collapseAll = () => {
    setExpanded(new Set())
    storage.set(storeKey, [])
  }

  const refreshTree = () => {
    void load(root)
    expanded.forEach((d) => void load(d))
  }

  const hidePattern = (pat: string) => {
    const clean = pat.trim().replace(/\/+$/, "")
    if (!clean) return
    const prev = get().prefs.hiddenPatterns
    if (prev.includes(clean)) {
      toast(`"${clean}" is already hidden`)
      return
    }
    updatePrefs({ hiddenPatterns: [...prev, clean] })
    toast(`hiding "${clean}" in file tree`, {
      action: {
        label: "Undo",
        run: () => updatePrefs({ hiddenPatterns: get().prefs.hiddenPatterns.filter((p) => p !== clean) }),
      },
    })
  }

  const menu = (e: Entry) => {
    const dir = e.dir ? e.path : dirname(e.path)
    const rel = relative(root, e.path)
    const pattern = e.dir ? `${rel}/` : rel
    const dot = !e.dir ? e.name.lastIndexOf(".") : -1
    const extPattern = dot > 0 ? `*${e.name.slice(dot)}` : null
    const isGitignore = e.name === ".gitignore"

    const activeTab = get().activeSession
    const canPaste = !!activeTab && !!get().runtime[activeTab]?.live

    void popup([
      !e.dir && { label: "Open in Default App", action: () => void api.openExternal(e.path) },
      { label: "New File…", action: () => setPending({ kind: "file", dir }) },
      { label: "New Folder…", action: () => setPending({ kind: "dir", dir }) },
      { label: "New Terminal Here…", action: () => openLauncherTab(dir) },
      canPaste && {
        label: "Paste Path into Terminal",
        action: () => {
          if (activeTab && pasteInto(activeTab, rel)) toast("pasted path into terminal")
        },
      },
      "-",
      isGit && !isGitignore && { label: "Add to .gitignore", action: () => void addToGitignore(root, pattern) },
      isGit && !isGitignore && Boolean(extPattern) && { label: `Ignore all ${extPattern}`, action: () => void addToGitignore(root, extPattern!) },
      isGit && isGitignore && { label: "Apply / Refresh .gitignore", action: () => void applyGitignore(root) },
      "-",
      { label: `Never Show "${e.name}"`, action: () => hidePattern(e.name) },
      Boolean(extPattern) && { label: `Never Show "${extPattern}"`, action: () => hidePattern(extPattern!) },
      "-",
      { label: "Duplicate", action: () => void duplicate(e) },
      { label: "Rename…", action: () => setPending({ kind: "rename", path: e.path }) },
      { label: "Reveal in Finder", action: () => void api.reveal(e.path) },
      "-",
      { label: "Copy Path", action: () => void api.copyText(e.path).then(() => toast("copied path")) },
      { label: "Copy Relative Path", action: () => void api.copyText(rel).then(() => toast("copied relative path")) },
      { label: "Copy Name", action: () => void api.copyText(e.name).then(() => toast("copied name")) },
      "-",
      { label: "Move to Trash", action: () => void trash(e) },
    ])
  }

  const renderDir = (dir: string, depth: number): React.ReactNode => {
    const rawList = children[dir]
    if (!rawList) return null
    const list = hiddenPatterns.length > 0 ? rawList.filter((e) => !matchesHiddenPattern(e.name, hiddenPatterns)) : rawList
    const creating = pending && pending.kind !== "rename" && pending.dir === dir ? pending.kind : null
    return (
      <>
        {creating && (
          <InlineInput
            initial=""
            depth={depth}
            onDone={(v) => {
              setPending(null)
              if (v) void create(creating, dir, v)
            }}
          />
        )}
        {list.map((e) => {
          if (pending?.kind === "rename" && pending.path === e.path) {
            return (
              <InlineInput
                key={e.path}
                initial={e.name}
                depth={depth}
                onDone={(v) => {
                  setPending(null)
                  if (v) void rename(e.path, v)
                }}
              />
            )
          }
          const rel = relative(root, e.path)
          const letter = status.map.get(rel)
          const open = expanded.has(e.path)
          const isDraggingThis = drag?.path === e.path
          const isDropTarget = e.dir && activeDropDir === e.path
          return (
            <div key={e.path}>
              <button
                data-drop-dir={e.dir ? e.path : dirname(e.path)}
                data-drop-folder={e.dir ? "1" : undefined}
                onPointerDown={(ev) => startDrag(ev, { path: e.path, isDir: e.dir })}
                onClick={() => {
                  if (suppressClickRef.current) return
                  if (e.dir) toggle(e.path)
                  else void openFile(e.path)
                }}
                onContextMenu={(ev) => {
                  ev.preventDefault()
                  ev.stopPropagation()
                  menu(e)
                }}
                style={{ paddingLeft: 8 + depth * 12 }}
                className={cn(
                  "flex w-full select-none items-center gap-1.5 rounded-md py-[3px] pr-2 text-left text-[13px] transition-colors hover:bg-accent",
                  current === e.path ? "bg-accent text-foreground" : "text-foreground/85",
                  e.ignored && "opacity-45",
                  isDraggingThis && "opacity-40",
                  isDropTarget && "bg-accent text-foreground ring-1 ring-foreground/35",
                )}
              >
                {e.dir ? (
                  <ChevronRight className={cn("h-3 w-3 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
                ) : (
                  <FileIcon path={e.path} className="ml-3 h-3.5 w-3.5" />
                )}
                <span className={cn("truncate", letter && STATUS_COLOR[letter])}>{e.name}</span>
                {e.dir && status.dirs.has(rel) && <span className="ml-1 h-1 w-1 shrink-0 rounded-full bg-warning/70" />}
                {letter && (
                  <span className={cn("ml-auto shrink-0 pl-2 font-mono text-[10px]", STATUS_COLOR[letter])}>
                    {letter === "?" ? "U" : letter === "U" ? "!" : letter}
                  </span>
                )}
              </button>
              {e.dir && open && renderDir(e.path, depth + 1)}
            </div>
          )
        })}
      </>
    )
  }

  return (
    <div className="flex h-full flex-col">
      <PanelHeader title={basename(root)} />
      <div
        ref={treeRef}
        data-drop-dir={root}
        className={cn(
          "min-h-0 flex-1 overflow-y-auto px-1.5 pb-4 transition-colors",
          activeDropDir === root && "bg-accent/35 ring-1 ring-inset ring-foreground/25",
        )}
        onContextMenu={(e) => {
          if (e.target !== e.currentTarget) return
          e.preventDefault()
          void popup([
            { label: "New File…", action: () => setPending({ kind: "file", dir: root }) },
            { label: "New Folder…", action: () => setPending({ kind: "dir", dir: root }) },
            { label: "New Terminal Here…", action: () => openLauncherTab(root) },
            "-",
            { label: "Reveal Folder in Finder", action: () => void api.reveal(root) },
            { label: "Copy Folder Path", action: () => void api.copyText(root).then(() => toast("copied folder path")) },
            { label: "Collapse All Folders", action: collapseAll },
            { label: "Refresh", action: refreshTree },
            "-",
            { label: "Manage Hidden Files…", action: () => set({ settingsOpen: true }) },
            isGit && { label: "Apply / Refresh .gitignore", action: () => void applyGitignore(root) },
          ])
        }}
      >
        {renderDir(root, 0)}
      </div>
      <div className="flex h-7 shrink-0 items-center gap-1 border-t px-2 text-[11px] text-muted-foreground">
        <button
          type="button"
          title="New file"
          onClick={() => setPending({ kind: "file", dir: root })}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-accent hover:text-foreground"
        >
          <FilePlus className="h-3 w-3" />
          <span>File</span>
        </button>
        <button
          type="button"
          title="New folder"
          onClick={() => setPending({ kind: "dir", dir: root })}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-accent hover:text-foreground"
        >
          <FolderPlus className="h-3 w-3" />
          <span>Folder</span>
        </button>
      </div>

      {drag && (
        <div
          style={{ left: drag.x + 12, top: drag.y + 10 }}
          className="pointer-events-none fixed z-50 flex items-center gap-1.5 rounded-md border bg-background/95 px-2 py-1 text-xs text-foreground shadow-lg"
        >
          {drag.isDir ? <Folder className="h-3.5 w-3.5 text-muted-foreground" /> : <FileIcon path={drag.path} />}
          <span>{basename(drag.path)}</span>
        </div>
      )}
    </div>
  )
}
