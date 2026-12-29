import { getCurrentWebview } from "@tauri-apps/api/webview"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { useEffect, useState } from "react"
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels"
import markWireframeDark from "@/assets/mark-wireframe-dark.svg"
import markWireframeLight from "@/assets/mark-wireframe-light.svg"
import { Dialogs } from "@/components/Dialogs"
import { EditorArea } from "@/components/EditorArea"
import { SessionArea } from "@/components/SessionArea"
import { SettingsView } from "@/components/SettingsView"
import { SidebarColumn } from "@/components/Sidebar"
import { Toast } from "@/components/Toast"
import { TopBar } from "@/components/TopBar"
import { Kbd } from "@/components/ui/modal"
import { Welcome } from "@/components/Welcome"
import { editor } from "@/editor/controller"
import { api, type OpenFileRequest } from "@/lib/api"
import { shellQuote } from "@/lib/clis"
import { isInternalNativeDrag } from "@/lib/nativeDrag"
import { basename, dirname, mod, plural } from "@/lib/utils"
import { installMenu } from "@/menu"
import { get, set, toast, useStore, type OsDropTarget } from "@/store"
import { applyTerminalPrefs, killAll, onOpenFile, pasteInto, readSessionScreen, setTerminalTheme } from "@/terminal/sessions"
import { checkForUpdates } from "@/updater"
import { fetchGit, onFsChanged, openFile, openRepo, refreshGit, refreshGitSoon, setActive } from "@/workspace"

function hitTestDropTarget(pos: { x: number; y: number }): OsDropTarget {
  if (!get().repo) return { kind: "home" }
  const dpr = window.devicePixelRatio || 1
  const x = pos.x / dpr
  const y = pos.y / dpr
  const els = document.elementsFromPoint(x, y)
  for (const el of els) {
    if (!(el instanceof HTMLElement)) continue
    if (el.dataset.dropDir) return { kind: "dir", dir: el.dataset.dropDir }
    if (el.dataset.dropZone === "terminal") return { kind: "terminal" }
    if (el.dataset.dropZone === "editor") return { kind: "editor" }
  }
  return null
}

async function handleOsDrop(paths: string[], target: OsDropTarget) {
  if (!paths.length) return
  const fromInside = isInternalNativeDrag(paths)

  if (!get().repo || target?.kind === "home") {
    if (fromInside) return
    await openRepo(paths[0]).catch((e) => toast(String(e), { error: true }))
    return
  }

  if (target?.kind === "terminal") {
    const id = get().activeSession
    const quoted = paths.map(shellQuote).join(" ") + " "
    if (id && pasteInto(id, quoted)) {
      toast(paths.length === 1 ? `pasted ${basename(paths[0])} into terminal` : `pasted ${paths.length} paths into terminal`)
    } else {
      toast("open a running terminal tab to drop paths into it")
    }
    return
  }

  if (target?.kind === "dir") {
    if (fromInside) {
      // Moving a file dragged out of Metaxy back onto another folder inside the FileTree
      const movedDirs = new Set<string>([target.dir])
      let moved = 0
      for (const p of paths) {
        const oldParent = dirname(p)
        if (oldParent === target.dir || target.dir === p || target.dir.startsWith(p + "/")) continue
        const dest = `${target.dir}/${basename(p)}`
        if (await api.pathExists(dest)) {
          toast(`${basename(dest)} already exists in ${basename(target.dir)}`, { error: true })
          continue
        }
        await editor.flush()
        await api.renamePath(p, dest)
        editor.renamed(p, dest)
        movedDirs.add(oldParent)
        moved++
      }
      if (moved > 0) {
        set((s) => ({ dirtyDirs: [...movedDirs], treeTick: s.treeTick + 1 }))
        refreshGitSoon(150)
      }
      return
    }
    try {
      const created = await api.copyInto(paths, target.dir)
      if (created.length > 0) {
        set((s) => ({ dirtyDirs: [target.dir], treeTick: s.treeTick + 1 }))
        refreshGitSoon(150)
        toast(`copied ${plural(created.length, "item")} into ${basename(target.dir)}`)
      }
    } catch (e) {
      toast(String(e), { error: true })
    }
    return
  }

  if (target?.kind === "editor") {
    for (const p of paths) {
      await openFile(p).catch(() => {})
    }
    return
  }
}

let started = false

async function handleOpenFileRequest(req: OpenFileRequest) {
  if (!get().repo) {
    const parent = dirname(req.path)
    if (parent) await openRepo(parent).catch(() => {})
  }
  if (req.preview) {
    set((s) => ({
      editorOpen: true,
      previewOverrides: { ...s.previewOverrides, [req.path]: "preview" },
    }))
  } else {
    set({ editorOpen: true })
  }
  await openFile(req.path, req.line ?? undefined)
}

/** Runs once per window: menu, event wiring, and opening whatever this window was launched for. */
async function start() {
  if (started) return
  started = true
  void installMenu()
  onOpenFile((path, line) => void openFile(path, line))
  void api.onFsChanged((paths) => void onFsChanged(paths))
  void api.onGitChanged(() => refreshGitSoon(150))
  void api.onOpenPath(async (path) => {
    const info = await api.repoOpen(path).catch(() => null)
    if (info && info.root === get().repo?.root) setActive(info.active)
  })
  void api.onOpenFile((req) => void handleOpenFileRequest(req))
  void api.onIpcReadScreen((req) => {
    void api.ipcReply(req.requestId, readSessionScreen(req.ptyId, req.lines))
  })
  void getCurrentWebview().onDragDropEvent((event) => {
    const payload = event.payload
    if (payload.type === "enter" || payload.type === "over") {
      const next = hitTestDropTarget(payload.position)
      const prev = get().osDropTarget
      if (prev?.kind !== next?.kind || (prev?.kind === "dir" && next?.kind === "dir" && prev.dir !== next.dir)) {
        set({ osDropTarget: next })
      }
    } else if (payload.type === "leave") {
      if (get().osDropTarget !== null) set({ osDropTarget: null })
    } else if (payload.type === "drop") {
      const target = hitTestDropTarget(payload.position)
      set({ osDropTarget: null })
      void handleOsDrop(payload.paths, target)
    }
  })

  const win = getCurrentWindow()
  void win.onFocusChanged(({ payload: focused }) => {
    if (focused) {
      if (get().repo) void refreshGit()
    } else void editor.flush()
  })
  void win.onCloseRequested(async () => {
    await editor.flush()
    killAll()
  })

  try {
    const { path, restore, openFile: initialFile } = await api.startup()
    if (path) await openRepo(path)
    else if (restore.length) {
      await openRepo(restore[0])
      for (const p of restore.slice(1)) await api.newWindow(p)
    }
    if (initialFile) await handleOpenFileRequest(initialFile)
  } catch (e) {
    toast(String(e), { error: true })
  }

  setTimeout(() => void checkForUpdates(false), 3000)
}

function Workspace() {
  const editorOpen = useStore((s) => s.editorOpen)
  const terminalOpen = useStore((s) => s.terminalOpen)
  const terminalDock = useStore((s) => s.terminalDock)
  const dark = useStore((s) => s.dark)

  // Discrete panel toggles (⌘E, ⌘J, dock flip) settle immediately — snap terminal size on the next frame instead of waiting 170ms.
  useEffect(() => {
    const id = requestAnimationFrame(() => window.dispatchEvent(new Event("metaxy:layout-settled")))
    return () => cancelAnimationFrame(id)
  }, [editorOpen, terminalOpen, terminalDock])

  return (
    <div className="flex h-full flex-col">
      <TopBar />
      <div className="flex min-h-0 flex-1">
        <SidebarColumn />
        <div className="min-w-0 flex-1">
          {!editorOpen && !terminalOpen ? (
            <div className="flex h-full flex-col items-center justify-center gap-5 px-6 select-none text-sm text-muted-foreground">
              <img
                src={dark ? markWireframeDark : markWireframeLight}
                alt=""
                draggable={false}
                className="pointer-events-none h-44 w-44 opacity-[0.07] dark:opacity-[0.09]"
              />
              <div className="flex flex-col items-center gap-3">
                <p className="text-xs text-muted-foreground/70">Both editor and terminal are hidden.</p>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => set({ editorOpen: true })}
                    className="rounded-md border bg-muted/40 px-3 py-1.5 text-xs text-foreground transition-colors hover:bg-accent"
                  >
                    Show Editor
                  </button>
                  <button
                    onClick={() => set({ terminalOpen: true })}
                    className="rounded-md border bg-muted/40 px-3 py-1.5 text-xs text-foreground transition-colors hover:bg-accent"
                  >
                    Show Terminal
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <PanelGroup
              key={terminalDock}
              direction={terminalDock === "bottom" ? "vertical" : "horizontal"}
              autoSaveId={`metaxy:split:${terminalDock}`}
            >
              {editorOpen && (
                <Panel id="editor" order={1} defaultSize={terminalOpen ? (terminalDock === "bottom" ? 60 : 50) : 100} minSize={20}>
                  <EditorArea />
                </Panel>
              )}
              {editorOpen && terminalOpen && (
                <PanelResizeHandle
                  onDragging={(dragging) => {
                    if (!dragging) window.dispatchEvent(new Event("metaxy:layout-settled"))
                  }}
                />
              )}
              {terminalOpen && (
                <Panel id="terminals" order={2} defaultSize={editorOpen ? (terminalDock === "bottom" ? 40 : 50) : 100} minSize={15}>
                  <SessionArea />
                </Panel>
              )}
            </PanelGroup>
          )}
        </div>
      </div>
    </div>
  )
}

function QuitPrompt() {
  const [prompt, setPrompt] = useState<{ nonce: number; durationMs: number } | null>(null)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let unlisten: (() => void) | null = null
    let alive = true
    void api
      .onQuitConfirmPrompt((durationMs) => {
        if (!alive) return
        clearTimeout(timer)
        setPrompt((prev) => ({ nonce: (prev?.nonce ?? 0) + 1, durationMs }))
        timer = setTimeout(() => setPrompt(null), durationMs)
      })
      .then((fn) => {
        if (alive) unlisten = fn
        else fn()
      })
    return () => {
      alive = false
      clearTimeout(timer)
      unlisten?.()
    }
  }, [])

  useEffect(() => {
    if (!prompt) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPrompt(null)
        void api.cancelQuit()
      }
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [prompt])

  if (!prompt) return null
  return (
    <div className="pointer-events-none fixed inset-x-0 top-14 z-[70] flex justify-center px-4">
      <div className="relative overflow-hidden rounded-lg border bg-background/95 px-3.5 py-2 text-xs text-foreground shadow-xl backdrop-blur-sm">
        <div className="flex items-center gap-2">
          <span>Press</span>
          <Kbd>{mod}Q</Kbd>
          <span>again to quit</span>
        </div>
        <div
          key={prompt.nonce}
          className="absolute inset-x-0 bottom-0 h-[2px] origin-left bg-foreground/45"
          style={{ animation: `quit-countdown ${prompt.durationMs}ms linear forwards` }}
        />
      </div>
    </div>
  )
}

export default function App() {
  const repoRoot = useStore((s) => s.repo?.root)
  const isGit = useStore((s) => !!s.repo?.isGit)
  const hasRepo = !!repoRoot
  const settingsOpen = useStore((s) => s.settingsOpen)
  const dark = useStore((s) => s.dark)
  const prefs = useStore((s) => s.prefs)

  useEffect(() => {
    void start()
  }, [])

  // Periodic background `git fetch` when enabled in Settings.
  useEffect(() => {
    if (!repoRoot || !isGit || prefs.gitAutoFetchSec <= 0) return
    const run = () => {
      if (document.hidden || get().gitBusy) return
      void fetchGit({ silent: true })
    }
    const initial = setTimeout(run, 2000)
    const interval = setInterval(run, prefs.gitAutoFetchSec * 1000)
    return () => {
      clearTimeout(initial)
      clearInterval(interval)
    }
  }, [repoRoot, isGit, prefs.gitAutoFetchSec])

  // Suppress WebKit's default context menu ("Reload") everywhere except editable inputs or selected text.
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return
      const target = e.target as HTMLElement | null
      if (target?.closest("input, textarea, [contenteditable='true'], .cm-content, .xterm")) return
      const sel = window.getSelection()?.toString() ?? ""
      if (sel.trim().length > 0) return
      e.preventDefault()
    }
    window.addEventListener("contextmenu", onContextMenu)
    return () => window.removeEventListener("contextmenu", onContextMenu)
  }, [])

  useEffect(() => setTerminalTheme(dark), [dark])

  useEffect(() => {
    void api.setIpcEnabled(prefs.cliSessionControl)
  }, [prefs.cliSessionControl])

  useEffect(() => {
    void api.setConfirmQuit(prefs.confirmQuit)
  }, [prefs.confirmQuit])

  useEffect(() => {
    editor.applyPrefs(prefs)
  }, [prefs.editorFontSize, prefs.editorLineHeight, prefs.editorWordWrap, prefs.editorTabSize])

  useEffect(() => {
    applyTerminalPrefs(prefs)
  }, [
    prefs.terminalFontSize,
    prefs.terminalLineHeight,
    prefs.terminalCursorBlink,
    prefs.terminalCursorStyle,
    prefs.terminalScrollback,
    prefs.terminalMacOptionIsMeta,
    prefs.bgTerminalTimeoutMin,
  ])

  return (
    <>
      {hasRepo ? <Workspace /> : <Welcome />}
      {settingsOpen && <SettingsView />}
      <Dialogs />
      <Toast />
      <QuitPrompt />
    </>
  )
}
