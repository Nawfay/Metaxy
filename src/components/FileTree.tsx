import { ChevronRight, FilePlus, Folder, FolderPlus, X } from "lucide-react"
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
type ActiveDrag = { items: DragItem[]; initX: number; initY: number }

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform)

function entriesEqual(a: Entry[] | undefined, b: Entry[]): boolean {
  if (!a || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].path !== b[i].path || a[i].name !== b[i].name || a[i].dir !== b[i].dir || a[i].ignored !== b[i].ignored) {
      return false
    }
  }
  return true
}

const STATUS_COLOR: Record<string, string> = {
  M: "text-warning",
  A: "text-added",
  "?": "text-added",
  D: "text-removed",
  R: "text-warning",
  U: "text-destructive",
}

/** Drops entries whose ancestor folder is already in the list so bulk move/trash/drag never double-acts. */
function pruneNested<T extends { path: string; isDir?: boolean; dir?: boolean }>(items: T[]): T[] {
  const dirs = items.filter((i) => i.isDir ?? i.dir).map((i) => i.path)
  if (dirs.length === 0) return items
  return items.filter((i) => !dirs.some((d) => i.path !== d && i.path.startsWith(d + "/")))
}

function canDropItemInto(item: DragItem, destDir: string): boolean {
  if (dirname(item.path) === destDir) return false
  if (item.path === destDir) return false
  if (item.isDir && destDir.startsWith(item.path + "/")) return false
  return true
}

function canDropInto(items: DragItem[] | null, destDir: string): boolean {
  if (!items || items.length === 0) return false
  // Disallow dropping if any dragged folder is destDir or an ancestor of destDir.
  for (const item of items) {
    if (item.path === destDir) return false
    if (item.isDir && destDir.startsWith(item.path + "/")) return false
  }
  return items.some((item) => canDropItemInto(item, destDir))
}

function shellQuote(path: string): string {
  return /[\s"'\\$`!#&*()[\]{};<>?|]/.test(path) ? `'${path.replace(/'/g, "'\\''")}'` : path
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
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<string | null>(null)
  const [cutPaths, setCutPaths] = useState<Set<string>>(new Set())

  const treeRef = useRef<HTMLDivElement>(null)
  const dragPillRef = useRef<HTMLDivElement>(null)
  const suppressClickRef = useRef(false)
  const expandTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const lastClipOpRef = useRef(0)
  const clipActionsRef = useRef<{
    copy: (cut: boolean) => void
    paste: (forceMove?: boolean) => void
  }>({ copy: () => {}, paste: () => {} })

  const storeKey = `metaxy:expanded:${root}`

  const loadMany = useCallback(async (dirs: string[]) => {
    const unique = [...new Set(dirs)]
    if (unique.length === 0) return
    const results = await Promise.all(
      unique.map(async (dir) => {
        try {
          return { dir, list: await api.listDir(dir) as Entry[] | null }
        } catch {
          return { dir, list: null as Entry[] | null }
        }
      }),
    )
    setChildren((prev) => {
      let changed = false
      const next = { ...prev }
      for (const { dir, list } of results) {
        if (list === null) {
          if (dir in next) {
            delete next[dir]
            changed = true
          }
        } else if (!entriesEqual(prev[dir], list)) {
          next[dir] = list
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [])

  const load = useCallback((dir: string) => loadMany([dir]), [loadMany])

  // New root: restore what was expanded there in a single batched update.
  useEffect(() => {
    if (!root) return
    const saved = new Set(storage.get<string[]>(storeKey, []))
    setExpanded(saved)
    setChildren({})
    setSelected(new Set())
    setAnchor(null)
    setCutPaths(new Set())
    void loadMany([root, ...saved])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root])

  // Anything changed on disk: reload only the dirty directories in one batch (skips re-render when entries are unchanged).
  useEffect(() => {
    if (!root || tick === 0) return
    const dirty = useStore.getState().dirtyDirs
    if (dirty.length === 0) {
      void loadMany([root, ...expanded])
      return
    }
    const dirtySet = new Set(dirty)
    const toLoad: string[] = []
    if (dirtySet.has(root)) toLoad.push(root)
    expanded.forEach((d) => {
      if (dirtySet.has(d)) toLoad.push(d)
    })
    if (toLoad.length > 0) void loadMany(toLoad)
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

  const isGit = useStore((s) => !!s.repo?.isGit)
  const hiddenPatterns = useStore((s) => s.prefs.hiddenPatterns)
  const osDropDir = useStore((s) => (s.osDropTarget?.kind === "dir" ? s.osDropTarget.dir : null))
  const activeDropDir = dropDir ?? osDropDir

  const { visibleEntries, entryMap } = useMemo(() => {
    const visible: Entry[] = []
    const byPath = new Map<string, Entry>()
    if (!root) return { visibleEntries: visible, entryMap: byPath }
    const walk = (dir: string) => {
      const raw = children[dir]
      if (!raw) return
      const list = hiddenPatterns.length > 0 ? raw.filter((e) => !matchesHiddenPattern(e.name, hiddenPatterns)) : raw
      for (const e of list) {
        visible.push(e)
        byPath.set(e.path, e)
        if (e.dir && expanded.has(e.path)) walk(e.path)
      }
    }
    walk(root)
    return { visibleEntries: visible, entryMap: byPath }
  }, [root, children, expanded, hiddenPatterns])

  const selectedEntries = useMemo(() => {
    if (selected.size === 0) return []
    const out: Entry[] = []
    for (const e of visibleEntries) {
      if (selected.has(e.path)) out.push(e)
    }
    return out
  }, [selected, visibleEntries])

  // Catch native macOS Edit › Copy / Cut / Paste DOM clipboard events when focus is inside the file tree.
  useEffect(() => {
    const isTreeFocused = () => {
      const el = document.activeElement as HTMLElement | null
      if (!el || !treeRef.current?.contains(el)) return false
      if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable) return false
      const sel = window.getSelection()
      if (sel && !sel.isCollapsed) return false
      return true
    }
    const onCopy = (e: ClipboardEvent) => {
      if (!isTreeFocused()) return
      e.preventDefault()
      e.stopPropagation()
      clipActionsRef.current.copy(false)
    }
    const onCut = (e: ClipboardEvent) => {
      if (!isTreeFocused()) return
      e.preventDefault()
      e.stopPropagation()
      clipActionsRef.current.copy(true)
    }
    const onPaste = (e: ClipboardEvent) => {
      if (!isTreeFocused()) return
      e.preventDefault()
      e.stopPropagation()
      clipActionsRef.current.paste(false)
    }
    window.addEventListener("copy", onCopy, true)
    window.addEventListener("cut", onCut, true)
    window.addEventListener("paste", onPaste, true)
    return () => {
      window.removeEventListener("copy", onCopy, true)
      window.removeEventListener("cut", onCut, true)
      window.removeEventListener("paste", onPaste, true)
    }
  }, [])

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

  const moveMany = async (rawItems: DragItem[], destDir: string) => {
    const items = pruneNested(rawItems).filter((item) => canDropItemInto(item, destDir))
    if (items.length === 0) return
    await editor.flush()
    const parentsToReload = new Set<string>([destDir])
    const movedDirs: string[] = []
    const movedPaths = new Set<string>()
    const dirRemaps: { from: string; to: string }[] = []

    for (const item of items) {
      const from = item.path
      const to = `${destDir}/${basename(from)}`
      if (to === from) continue
      try {
        if (await api.pathExists(to)) {
          toast(`${basename(to)} already exists in ${basename(destDir)}`, { error: true })
          continue
        }
        await api.renamePath(from, to)
        editor.renamed(from, to)
        parentsToReload.add(dirname(from))
        movedPaths.add(to)
        if (item.isDir) {
          dirRemaps.push({ from, to })
          movedDirs.push(to)
        }
      } catch (e) {
        toast(String(e), { error: true })
      }
    }

    if (dirRemaps.length > 0) {
      setExpanded((prev) => {
        let changed = false
        const next = new Set<string>()
        for (const d of prev) {
          let mapped = d
          for (const { from, to } of dirRemaps) {
            if (mapped === from || mapped.startsWith(from + "/")) {
              mapped = to + mapped.slice(from.length)
              changed = true
              break
            }
          }
          next.add(mapped)
        }
        if (changed) storage.set(storeKey, [...next])
        return changed ? next : prev
      })
    }

    await loadMany([...parentsToReload, ...movedDirs])
    if (movedPaths.size > 0) {
      setSelected(movedPaths)
      refreshGitSoon(150)
    }
  }

  const rename = async (from: string, name: string) => {
    const to = `${dirname(from)}/${name}`
    if (to === from) return
    try {
      await editor.flush()
      await api.renamePath(from, to)
      editor.renamed(from, to)
      setSelected((prev) => {
        if (!prev.has(from)) return prev
        const next = new Set(prev)
        next.delete(from)
        next.add(to)
        return next
      })
      if (anchor === from) setAnchor(to)
      await load(dirname(from))
      refreshGitSoon(150)
    } catch (e) {
      toast(String(e), { error: true })
    }
  }

  const trashMany = async (rawEntries: Entry[]) => {
    const entries = pruneNested(rawEntries)
    if (entries.length === 0) return
    if (get().prefs.confirmTrash) {
      const msg =
        entries.length === 1
          ? `Move ${entries[0].name} to the Trash?`
          : `Move ${entries.length} items to the Trash?`
      const res = await api.confirmWithSuppress({
        title: "Delete",
        message: msg,
        okLabel: "Move to Trash",
        cancelLabel: "Cancel",
        suppressLabel: "Don't ask again",
      })
      if (!res.confirmed) return
      if (res.suppress) updatePrefs({ confirmTrash: false })
    }
    const parents = new Set<string>()
    let trashed = 0
    for (const e of entries) {
      try {
        for (const f of get().files.filter((f) => f === e.path || f.startsWith(e.path + "/"))) await editor.close(f)
        await api.trashPath(e.path)
        parents.add(dirname(e.path))
        trashed++
      } catch (err) {
        toast(String(err), { error: true })
      }
    }
    if (trashed > 0) {
      setSelected(new Set())
      setAnchor(null)
      await loadMany([...parents])
      refreshGitSoon(150)
      toast(trashed === 1 ? `moved ${entries[0].name} to Trash` : `moved ${trashed} items to Trash`)
    }
  }

  // Pointer-based drag & drop (works reliably inside Tauri WKWebView where HTML5 draggable is intercepted).
  const startDrag = (e: React.PointerEvent, item: DragItem) => {
    if (e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey) return
    const items: DragItem[] =
      selected.has(item.path) && selectedEntries.length > 1
        ? pruneNested(selectedEntries.map((en) => ({ path: en.path, isDir: en.dir })))
        : [item]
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
        if (dir && canDropInto(items, dir)) return { dir, isFolderRow }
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
        setDrag({ items, initX: ev.clientX, initY: ev.clientY })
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
        const label = items.length > 1 ? `${items.length} items` : basename(items[0].path)
        void startNativeFileDrag(
          items.map((i) => i.path),
          label,
          items.length === 1 && items[0].isDir,
        )
        return
      }

      // Update floating drag pill position directly via GPU transform (zero React re-renders during drag).
      if (dragPillRef.current) {
        dragPillRef.current.style.transform = `translate3d(${ev.clientX + 12}px, ${ev.clientY + 10}px, 0)`
      }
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
      if (wasDragging && destDir && canDropInto(items, destDir)) {
        if (shouldExpand) expandFolder(shouldExpand)
        void moveMany(items, destDir)
      }
    }

    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp)
    window.addEventListener("pointercancel", onCancel)
    window.addEventListener("keydown", onKey)
  }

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
    void loadMany([root, ...expanded])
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

  const handleRowClick = (ev: React.MouseEvent, e: Entry) => {
    if (suppressClickRef.current) return
    const toggleMod = IS_MAC ? ev.metaKey : ev.ctrlKey

    if (ev.shiftKey) {
      const anchorPath = anchor ?? (current && entryMap.has(current) ? current : null)
      const fromIdx = anchorPath ? visibleEntries.findIndex((v) => v.path === anchorPath) : -1
      const toIdx = visibleEntries.findIndex((v) => v.path === e.path)
      if (fromIdx !== -1 && toIdx !== -1) {
        const [lo, hi] = fromIdx <= toIdx ? [fromIdx, toIdx] : [toIdx, fromIdx]
        const next = toggleMod ? new Set(selected) : new Set<string>()
        for (let i = lo; i <= hi; i++) next.add(visibleEntries[i].path)
        setSelected(next)
        if (!anchor) setAnchor(anchorPath)
      } else {
        setSelected(new Set([e.path]))
        setAnchor(e.path)
      }
      return
    }

    if (toggleMod) {
      const next = new Set(selected)
      // If starting a multi-select from an open file with no explicit selection yet, include it too.
      if (next.size === 0 && current && current !== e.path && entryMap.has(current)) {
        next.add(current)
      }
      if (next.has(e.path)) next.delete(e.path)
      else next.add(e.path)
      setSelected(next)
      setAnchor(e.path)
      return
    }

    setSelected(new Set([e.path]))
    setAnchor(e.path)
    if (e.dir) toggle(e.path)
    else void openFile(e.path)
  }

  const copyEntries = async (rawEntries: Entry[], cut = false) => {
    const targets = pruneNested(rawEntries)
    if (targets.length === 0) return
    try {
      await api.copyFiles(targets.map((t) => t.path))
      setCutPaths(cut ? new Set(targets.map((t) => t.path)) : new Set())
      const verb = cut ? "cut" : "copied"
      toast(targets.length === 1 ? `${verb} ${targets[0].name}` : `${verb} ${targets.length} items`)
    } catch (err) {
      toast(String(err), { error: true })
    }
  }

  const pasteIntoDir = async (destDir: string, forceMove = false) => {
    try {
      const clip = await api.readClipboardFiles()
      if (clip.paths.length > 0) {
        const isCutMatch =
          cutPaths.size > 0 && clip.paths.length === cutPaths.size && clip.paths.every((p) => cutPaths.has(p))
        const canMove = isCutMatch || (forceMove && clip.paths.every((p) => p.startsWith(root + "/")))
        if (canMove) {
          const items: DragItem[] = clip.paths.map((p) => ({ path: p, isDir: entryMap.get(p)?.dir ?? false }))
          if (!canDropInto(items, destDir)) {
            toast("can't move into that folder", { error: true })
            return
          }
          if (destDir !== root) expandFolder(destDir)
          await moveMany(items, destDir)
          setCutPaths(new Set())
          toast(items.length === 1 ? `moved ${basename(items[0].path)}` : `moved ${items.length} items`)
          return
        }
        const created = await api.copyInto(clip.paths, destDir)
        if (created.length > 0) {
          if (destDir !== root) expandFolder(destDir)
          await load(destDir)
          setSelected(new Set(created))
          setAnchor(created[0])
          refreshGitSoon(150)
          toast(created.length === 1 ? `pasted ${basename(created[0])}` : `pasted ${created.length} items`)
        }
        return
      }
      if (clip.hasImage) {
        const created = await api.pasteClipboardImage(destDir)
        if (created) {
          if (destDir !== root) expandFolder(destDir)
          await load(destDir)
          setSelected(new Set([created]))
          setAnchor(created)
          refreshGitSoon(150)
          toast(`pasted ${basename(created)}`)
        }
      }
    } catch (err) {
      toast(String(err), { error: true })
    }
  }

  const keyboardPasteDir = (): string => {
    if (selectedEntries.length === 1) {
      return selectedEntries[0].dir ? selectedEntries[0].path : dirname(selectedEntries[0].path)
    }
    if (selectedEntries.length > 1) {
      return dirname(selectedEntries[0].path)
    }
    return root
  }

  const triggerClip = (fn: () => void) => {
    const now = Date.now()
    if (now - lastClipOpRef.current < 150) return
    lastClipOpRef.current = now
    fn()
  }

  clipActionsRef.current = {
    copy: (cut) =>
      triggerClip(() => {
        if (selectedEntries.length > 0) void copyEntries(selectedEntries, cut)
      }),
    paste: (forceMove = false) =>
      triggerClip(() => {
        void pasteIntoDir(keyboardPasteDir(), forceMove)
      }),
  }

  const pasteMenuLabel = (clip: { paths: string[]; hasImage: boolean }): string | null => {
    if (clip.paths.length > 0) {
      const isCutMatch =
        cutPaths.size > 0 && clip.paths.length === cutPaths.size && clip.paths.every((p) => cutPaths.has(p))
      const count = clip.paths.length
      if (isCutMatch) return count === 1 ? "Move Item Here" : `Move ${count} Items Here`
      return count === 1 ? "Paste" : `Paste ${count} Items`
    }
    if (clip.hasImage) return "Paste Image"
    return null
  }

  const menu = async (e: Entry) => {
    const activeTab = get().activeSession
    const canPasteTerminal = !!activeTab && !!get().runtime[activeTab]?.live
    const clip = await api.readClipboardFiles().catch(() => ({ paths: [], hasImage: false }))
    const pasteLabel = pasteMenuLabel(clip)

    // Multi-item context menu when right-clicking an item that is part of a multi-selection.
    if (selected.has(e.path) && selectedEntries.length > 1) {
      const targets = pruneNested(selectedEntries)
      const count = targets.length
      const filesOnly = targets.filter((t) => !t.dir)
      const rels = targets.map((t) => relative(root, t.path))
      const pasteDir = dirname(e.path)

      void popup([
        filesOnly.length > 0 && {
          label: filesOnly.length === 1 ? "Open Selected File" : `Open ${filesOnly.length} Files`,
          action: () => {
            for (const f of filesOnly) void openFile(f.path)
          },
        },
        canPasteTerminal && {
          label: `Paste ${count} Paths into Terminal`,
          action: () => {
            if (activeTab && pasteInto(activeTab, rels.map(shellQuote).join(" "))) {
              toast(`pasted ${count} paths into terminal`)
            }
          },
        },
        "-",
        isGit && {
          label: `Add ${count} Items to .gitignore`,
          action: async () => {
            for (const t of targets) {
              if (t.name === ".gitignore") continue
              const rel = relative(root, t.path)
              await addToGitignore(root, t.dir ? `${rel}/` : rel)
            }
          },
        },
        "-",
        { label: `Cut ${count} Items`, action: () => void copyEntries(targets, true) },
        { label: `Copy ${count} Items`, action: () => void copyEntries(targets, false) },
        Boolean(pasteLabel) && { label: pasteLabel!, action: () => void pasteIntoDir(pasteDir) },
        "-",
        {
          label: `Copy ${count} Paths`,
          action: () => void api.copyText(targets.map((t) => t.path).join("\n")).then(() => toast(`copied ${count} paths`)),
        },
        {
          label: `Copy ${count} Relative Paths`,
          action: () => void api.copyText(rels.join("\n")).then(() => toast(`copied ${count} relative paths`)),
        },
        {
          label: `Copy ${count} Names`,
          action: () => void api.copyText(targets.map((t) => t.name).join("\n")).then(() => toast(`copied ${count} names`)),
        },
        "-",
        { label: `Move ${count} Items to Trash`, action: () => void trashMany(targets) },
      ])
      return
    }

    // Right-clicking an unselected item selects just that item.
    setSelected(new Set([e.path]))
    setAnchor(e.path)

    const dir = e.dir ? e.path : dirname(e.path)
    const rel = relative(root, e.path)
    const pattern = e.dir ? `${rel}/` : rel
    const dot = !e.dir ? e.name.lastIndexOf(".") : -1
    const extPattern = dot > 0 ? `*${e.name.slice(dot)}` : null
    const isGitignore = e.name === ".gitignore"

    void popup([
      !e.dir && { label: "Open in Default App", action: () => void api.openExternal(e.path) },
      { label: "New File…", action: () => setPending({ kind: "file", dir }) },
      { label: "New Folder…", action: () => setPending({ kind: "dir", dir }) },
      { label: "New Terminal Here…", action: () => openLauncherTab(dir) },
      canPasteTerminal && {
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
      { label: "Cut", action: () => void copyEntries([e], true) },
      { label: "Copy", action: () => void copyEntries([e], false) },
      Boolean(pasteLabel) && { label: pasteLabel!, action: () => void pasteIntoDir(dir) },
      { label: "Duplicate", action: () => void duplicate(e) },
      { label: "Rename…", action: () => setPending({ kind: "rename", path: e.path }) },
      { label: "Reveal in Finder", action: () => void api.reveal(e.path) },
      "-",
      { label: "Copy Path", action: () => void api.copyText(e.path).then(() => toast("copied path")) },
      { label: "Copy Relative Path", action: () => void api.copyText(rel).then(() => toast("copied relative path")) },
      { label: "Copy Name", action: () => void api.copyText(e.name).then(() => toast("copied name")) },
      "-",
      { label: "Move to Trash", action: () => void trashMany([e]) },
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
          const isDraggingThis = !!drag?.items.some((i) => i.path === e.path)
          const isDropTarget = e.dir && activeDropDir === e.path
          const isSelected = selected.has(e.path)
          const isMulti = selectedEntries.length > 1
          const isCut = cutPaths.has(e.path)
          return (
            <div key={e.path}>
              <button
                data-drop-dir={e.dir ? e.path : dirname(e.path)}
                data-drop-folder={e.dir ? "1" : undefined}
                onPointerDown={(ev) => startDrag(ev, { path: e.path, isDir: e.dir })}
                onClick={(ev) => handleRowClick(ev, e)}
                onContextMenu={(ev) => {
                  ev.preventDefault()
                  ev.stopPropagation()
                  void menu(e)
                }}
                style={{ paddingLeft: 8 + depth * 12 }}
                className={cn(
                  "flex w-full select-none items-center gap-1.5 rounded-md py-[3px] pr-2 text-left text-[13px] transition-colors hover:bg-accent",
                  isMulti && isSelected
                    ? "bg-accent text-foreground ring-1 ring-inset ring-foreground/20"
                    : current === e.path
                      ? "bg-accent text-foreground"
                      : isSelected
                        ? "bg-accent/60 text-foreground"
                        : "text-foreground/85",
                  (e.ignored || isCut) && "opacity-45",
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
        tabIndex={-1}
        data-file-tree="1"
        data-drop-dir={root}
        onClick={(e) => {
          if (e.target === e.currentTarget && selected.size > 0) {
            setSelected(new Set())
          }
        }}
        onKeyDown={(e) => {
          if (pending) return
          if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
          if (e.key === "Escape") {
            if (selected.size > 0 || cutPaths.size > 0) {
              e.preventDefault()
              setSelected(new Set())
              setCutPaths(new Set())
            }
            return
          }
          const mod = IS_MAC ? e.metaKey : e.ctrlKey
          const lower = e.key.toLowerCase()
          if (mod && !e.altKey && lower === "a") {
            e.preventDefault()
            setSelected(new Set(visibleEntries.map((v) => v.path)))
            return
          }
          if (mod && !e.altKey && !e.shiftKey && lower === "c" && selectedEntries.length > 0) {
            e.preventDefault()
            e.stopPropagation()
            clipActionsRef.current.copy(false)
            return
          }
          if (mod && !e.altKey && !e.shiftKey && lower === "x" && selectedEntries.length > 0) {
            e.preventDefault()
            e.stopPropagation()
            clipActionsRef.current.copy(true)
            return
          }
          if (mod && !e.shiftKey && lower === "v") {
            e.preventDefault()
            e.stopPropagation()
            clipActionsRef.current.paste(IS_MAC && e.altKey)
            return
          }
          if ((e.key === "Backspace" || e.key === "Delete") && selectedEntries.length > 0) {
            if (!IS_MAC || e.metaKey || e.key === "Delete" || selectedEntries.length > 1) {
              e.preventDefault()
              void trashMany(selectedEntries)
            }
          }
        }}
        className={cn(
          "min-h-0 flex-1 overflow-y-auto px-1.5 pb-4 outline-none transition-colors",
          activeDropDir === root && "bg-accent/35 ring-1 ring-inset ring-foreground/25",
        )}
        onContextMenu={(e) => {
          if (e.target !== e.currentTarget) return
          e.preventDefault()
          void (async () => {
            const clip = await api.readClipboardFiles().catch(() => ({ paths: [], hasImage: false }))
            const pasteLabel = pasteMenuLabel(clip)
            void popup([
              { label: "New File…", action: () => setPending({ kind: "file", dir: root }) },
              { label: "New Folder…", action: () => setPending({ kind: "dir", dir: root }) },
              { label: "New Terminal Here…", action: () => openLauncherTab(root) },
              Boolean(pasteLabel) && "-",
              Boolean(pasteLabel) && { label: pasteLabel!, action: () => void pasteIntoDir(root) },
              "-",
              { label: "Reveal Folder in Finder", action: () => void api.reveal(root) },
              { label: "Copy Folder Path", action: () => void api.copyText(root).then(() => toast("copied folder path")) },
              { label: "Collapse All Folders", action: collapseAll },
              { label: "Refresh", action: refreshTree },
              "-",
              { label: "Manage Hidden Files…", action: () => set({ settingsOpen: true }) },
              isGit && { label: "Apply / Refresh .gitignore", action: () => void applyGitignore(root) },
            ])
          })()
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
        {selectedEntries.length > 1 && (
          <button
            type="button"
            title="Clear selection (Esc)"
            onClick={() => setSelected(new Set())}
            className="ml-auto inline-flex items-center gap-1 rounded bg-accent px-1.5 py-0.5 text-[10.5px] text-foreground transition-colors hover:bg-accent/80"
          >
            <span>{selectedEntries.length} selected</span>
            <X className="h-2.5 w-2.5 text-muted-foreground" />
          </button>
        )}
      </div>

      {drag && (
        <div
          ref={dragPillRef}
          style={{ left: 0, top: 0, transform: `translate3d(${drag.initX + 12}px, ${drag.initY + 10}px, 0)` }}
          className="pointer-events-none fixed z-50 flex items-center gap-1.5 rounded-md border bg-background/95 px-2 py-1 text-xs text-foreground shadow-lg will-change-transform"
        >
          {drag.items.length === 1 ? (
            <>
              {drag.items[0].isDir ? (
                <Folder className="h-3.5 w-3.5 text-muted-foreground" />
              ) : (
                <FileIcon path={drag.items[0].path} />
              )}
              <span>{basename(drag.items[0].path)}</span>
            </>
          ) : (
            <>
              <FileIcon path={drag.items[0].path} />
              <span>{drag.items.length} items</span>
            </>
          )}
        </div>
      )}
    </div>
  )
}
