import { Files, GitBranch, GitCompare, PanelLeftOpen, Search, StickyNote, type LucideIcon } from "lucide-react"
import { memo, useRef, useState, type ReactNode } from "react"
import { formatAccelerator, useKeybinds, type KeybindId } from "@/lib/keybinds"
import { cn, storage } from "@/lib/utils"
import { set, useStore, type SidebarTab } from "@/store"
import { ChangesPanel } from "./ChangesPanel"
import { FileTree } from "./FileTree"
import { NotesPanel } from "./NotesPanel"
import { SearchPanel } from "./SearchPanel"
import { WorktreesPanel } from "./WorktreesPanel"

const TABS: { id: SidebarTab; label: string; keybind: KeybindId; Icon: LucideIcon }[] = [
  { id: "files", label: "Files", keybind: "tabFiles", Icon: Files },
  { id: "changes", label: "Git", keybind: "tabGit", Icon: GitCompare },
  { id: "work", label: "Worktrees", keybind: "tabWorktrees", Icon: GitBranch },
  { id: "search", label: "Search", keybind: "tabSearch", Icon: Search },
  { id: "notes", label: "Notes", keybind: "tabNotes", Icon: StickyNote },
]

/** Counts and warning states shown on the tab icons. */
function useBadges(): Partial<Record<SidebarTab, { text?: string; warn?: boolean }>> {
  const changed = useStore((s) => (s.active ? (s.statuses[s.active]?.files.length ?? 0) : 0))
  const conflicted = useStore((s) => (s.active ? (s.statuses[s.active]?.files.some((f) => f.conflict) ?? false) : false))
  const notesCount = useStore((s) => s.notes.length)
  const anyWarn = useStore(
    (s) => Object.values(s.checks).some((c) => c.clean === false) || Object.values(s.statuses).some((st) => !!st.operation),
  )
  return {
    work: anyWarn ? { warn: true } : undefined,
    changes: conflicted ? { warn: true } : changed > 0 ? { text: String(changed) } : undefined,
    notes: notesCount > 0 ? { text: String(notesCount) } : undefined,
  }
}

export function PanelHeader({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex h-8 shrink-0 items-center gap-1 px-3">
      <span className="min-w-0 flex-1 truncate text-[11px] uppercase tracking-wider text-muted-foreground/70">{title}</span>
      {children}
    </div>
  )
}

const Sidebar = memo(function Sidebar() {
  const tab = useStore((s) => s.sidebarTab)
  const badges = useBadges()
  const keybinds = useKeybinds()

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-10 shrink-0 items-center gap-0.5 border-b px-2">
        {TABS.map((t) => {
          const badge = badges[t.id]
          return (
            <button
              key={t.id}
              title={`${t.label} (${formatAccelerator(keybinds[t.keybind])})`}
              onClick={() => set({ sidebarTab: t.id })}
              className={cn(
                "relative inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs transition-colors",
                tab === t.id ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
              )}
            >
              <t.Icon className="h-3.5 w-3.5 shrink-0" />
              {badge?.warn && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" />}
              {badge?.text && !badge.warn && (
                <span className="tabular-nums text-[10.5px] text-muted-foreground">{badge.text}</span>
              )}
            </button>
          )
        })}
      </div>
      <div className="min-h-0 flex-1">
        {tab === "files" && <FileTree />}
        {tab === "work" && <WorktreesPanel />}
        {tab === "changes" && <ChangesPanel />}
        {tab === "search" && <SearchPanel />}
        {tab === "notes" && <NotesPanel />}
      </div>
    </div>
  )
})

const Rail = memo(function Rail() {
  const tab = useStore((s) => s.sidebarTab)
  const badges = useBadges()
  const keybinds = useKeybinds()

  return (
    <div className="flex h-full w-full flex-col items-center gap-1 py-2">
      {TABS.map((t) => {
        const badge = badges[t.id]
        return (
          <button
            key={t.id}
            title={`${t.label} (${formatAccelerator(keybinds[t.keybind])})`}
            onClick={() => set({ sidebarTab: t.id, sidebarOpen: true })}
            className={cn(
              "relative flex h-8 w-8 items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-foreground",
              tab === t.id ? "text-foreground" : "text-muted-foreground",
            )}
          >
            <t.Icon className="h-4 w-4" />
            {badge?.warn && <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-warning" />}
            {badge?.text && !badge.warn && (
              <span className="absolute -right-0.5 -top-0.5 min-w-[14px] rounded-full bg-accent px-1 text-center text-[9px] leading-[14px] text-foreground">
                {badge.text}
              </span>
            )}
          </button>
        )
      })}
      <button
        title={`Expand sidebar (${formatAccelerator(keybinds.toggleSidebar)})`}
        onClick={() => set({ sidebarOpen: true })}
        className="mt-auto flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground/60 transition-colors hover:bg-accent hover:text-foreground"
      >
        <PanelLeftOpen className="h-4 w-4" />
      </button>
    </div>
  )
})

const RAIL = 44
const MIN_W = 180
const MAX_W = 460

/** The left column; collapsing slides it down to an icon rail. Drag updates DOM width via rAF to avoid React re-renders per pixel. */
export function SidebarColumn() {
  const open = useStore((s) => s.sidebarOpen)
  const [width, setWidth] = useState(() => storage.get("metaxy:sidebarWidth", 252))
  const [dragging, setDragging] = useState(false)
  const aside = useRef<HTMLElement>(null)
  const inner = useRef<HTMLDivElement>(null)

  const startDrag = (e: React.PointerEvent) => {
    e.preventDefault()
    const el = e.currentTarget as HTMLElement
    el.setPointerCapture(e.pointerId)
    setDragging(true)
    const left = aside.current!.getBoundingClientRect().left
    let latest = width
    let raf = 0
    const move = (ev: PointerEvent) => {
      latest = Math.min(MAX_W, Math.max(MIN_W, ev.clientX - left))
      if (!raf) {
        raf = requestAnimationFrame(() => {
          raf = 0
          if (aside.current) aside.current.style.width = `${latest}px`
          if (inner.current) inner.current.style.width = `${latest}px`
        })
      }
    }
    const up = () => {
      if (raf) cancelAnimationFrame(raf)
      setDragging(false)
      setWidth(latest)
      storage.set("metaxy:sidebarWidth", latest)
      el.removeEventListener("pointermove", move)
      el.removeEventListener("pointerup", up)
      el.removeEventListener("pointercancel", up)
      window.dispatchEvent(new Event("metaxy:layout-settled"))
    }
    el.addEventListener("pointermove", move)
    el.addEventListener("pointerup", up)
    el.addEventListener("pointercancel", up)
  }

  return (
    <aside
      ref={aside}
      style={{ width: open ? width : RAIL }}
      onTransitionEnd={(e) => {
        if (e.target === aside.current && e.propertyName === "width") {
          window.dispatchEvent(new Event("metaxy:layout-settled"))
        }
      }}
      className={cn("relative h-full shrink-0 overflow-hidden border-r", !dragging && "transition-[width] duration-150 ease-out")}
    >
      <div
        ref={inner}
        style={{ width }}
        className={cn("absolute inset-y-0 left-0 transition-opacity duration-150", open ? "opacity-100 delay-75" : "pointer-events-none opacity-0")}
        aria-hidden={!open}
      >
        <Sidebar />
      </div>
      <div
        style={{ width: RAIL }}
        className={cn("absolute inset-y-0 left-0 transition-opacity duration-150", open ? "pointer-events-none opacity-0" : "opacity-100 delay-75")}
        aria-hidden={open}
      >
        <Rail />
      </div>
      {open && (
        <div
          onPointerDown={startDrag}
          className={cn(
            "absolute inset-y-0 right-0 z-10 w-1.5 cursor-col-resize transition-colors hover:bg-muted-foreground/25",
            dragging && "bg-muted-foreground/40",
          )}
        />
      )}
    </aside>
  )
}
