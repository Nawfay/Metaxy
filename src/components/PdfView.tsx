import { Copy, ExternalLink, FileText, Loader2, Maximize2, SunMoon, ZoomIn, ZoomOut } from "lucide-react"
import * as pdfjs from "pdfjs-dist"
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist"
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { api } from "@/lib/api"
import { registerMediaClipboard } from "@/lib/clipboard"
import { shellQuote } from "@/lib/clis"
import { popup } from "@/lib/contextMenu"
import { basename, cn, relative, storage } from "@/lib/utils"
import { get, set, toast, useStore, worktreeFor } from "@/store"
import { pasteInto } from "@/terminal/sessions"

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

const GAP = 14
const PAD = 20
const ZOOM_STEPS = [0.25, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4]

type Size = { w: number; h: number }
type Loaded = { doc: PDFDocumentProxy; sizes: Size[] }

function releaseCanvases(host: HTMLElement | null) {
  if (!host) return
  for (const canvas of host.querySelectorAll("canvas")) {
    canvas.width = 0
    canvas.height = 0
  }
  host.replaceChildren()
}

function PdfPage(props: {
  doc: PDFDocumentProxy
  index: number
  size: Size
  maxW: number
  fit: boolean
  scale: number
  renderScale: number
  root: HTMLElement | null
  invert: boolean
}) {
  const { doc, index, size, maxW, fit, scale, renderScale, root, invert } = props
  const wrap = useRef<HTMLDivElement>(null)
  const canvasHost = useRef<HTMLDivElement>(null)
  const textHost = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { root, rootMargin: "1200px 0px" })
    io.observe(el)
    return () => io.disconnect()
  }, [root])

  useEffect(() => {
    if (!visible) {
      // Release off-screen page bitmaps so long PDFs stay light on WKWebView GPU memory.
      releaseCanvases(canvasHost.current)
      textHost.current?.replaceChildren()
      return
    }
    let task: RenderTask | null = null
    let textLayer: pdfjs.TextLayer | null = null
    let cancelled = false
    let pendingCanvas: HTMLCanvasElement | null = null

    void (async () => {
      const page = await doc.getPage(index + 1)
      if (cancelled) return
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const viewport = page.getViewport({ scale: renderScale * dpr })
      // Render off-screen and swap in atomically so live reloads and zooms never flash blank.
      const canvas = document.createElement("canvas")
      pendingCanvas = canvas
      canvas.width = Math.max(1, Math.floor(viewport.width))
      canvas.height = Math.max(1, Math.floor(viewport.height))
      canvas.className = "block h-full w-full"
      const ctx = canvas.getContext("2d")
      if (!ctx) return
      task = page.render({ canvasContext: ctx, viewport })
      await task.promise
      if (cancelled) {
        canvas.width = 0
        canvas.height = 0
        return
      }
      pendingCanvas = null
      const host = canvasHost.current
      if (host) {
        for (const old of host.querySelectorAll("canvas")) {
          old.width = 0
          old.height = 0
        }
        host.replaceChildren(canvas)
      } else {
        canvas.width = 0
        canvas.height = 0
      }

      if (textHost.current) {
        const textContent = await page.getTextContent()
        if (cancelled || !textHost.current) return
        const layerEl = document.createElement("div")
        layerEl.className = "textLayer"
        textLayer = new pdfjs.TextLayer({
          textContentSource: textContent,
          container: layerEl,
          viewport: page.getViewport({ scale: renderScale }),
        })
        await textLayer.render()
        if (!cancelled && textHost.current) textHost.current.replaceChildren(layerEl)
      }
    })().catch(() => {
      if (pendingCanvas) {
        pendingCanvas.width = 0
        pendingCanvas.height = 0
      }
    })

    return () => {
      cancelled = true
      task?.cancel()
      textLayer?.cancel()
      if (pendingCanvas) {
        pendingCanvas.width = 0
        pendingCanvas.height = 0
      }
    }
  }, [doc, index, renderScale, visible])

  useEffect(() => {
    const host = canvasHost.current
    return () => releaseCanvases(host)
  }, [])

  const boxStyle: React.CSSProperties & { "--scale-factor": number } = fit
    ? {
        width: size.w === maxW ? "100%" : `${(size.w / maxW) * 100}%`,
        aspectRatio: `${size.w} / ${size.h}`,
        "--scale-factor": renderScale,
      }
    : {
        width: size.w * scale,
        height: size.h * scale,
        "--scale-factor": scale,
      }

  return (
    <div
      ref={wrap}
      data-page={index + 1}
      className="relative shrink-0 overflow-hidden rounded-[2px] bg-white shadow-[0_1px_4px_rgb(0_0_0/0.18),0_0_0_1px_rgb(0_0_0/0.06)]"
      style={boxStyle}
    >
      <div ref={canvasHost} className={cn("h-full w-full", invert && "[filter:invert(0.92)_hue-rotate(180deg)]")} />
      <div ref={textHost} className="absolute inset-0" />
    </div>
  )
}

export default function PdfView({ path }: { path: string }) {
  const scroller = useRef<HTMLDivElement>(null)
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null)
  const [version, setVersion] = useState(0)
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [zoom, setZoom] = useState<number | "fit">(() => storage.get("metaxy:pdfZoom", "fit"))
  const [invert, setInvert] = useState<boolean>(() => storage.get("metaxy:pdfInvert", false))
  const [width, setWidth] = useState(0)
  const [page, setPage] = useState(1)
  const anchor = useRef(0)

  useEffect(() => {
    setVersion(0)
    setPage(1)
    setLoadError(null)
    anchor.current = 0
    if (scroller.current) scroller.current.scrollTop = 0
  }, [path])

  // Subscribe imperatively so unrelated repo edits never re-render PdfView; reload live when THIS PDF changes.
  useEffect(() => {
    return useStore.subscribe((s, prev) => {
      if (s.treeTick !== prev.treeTick && s.dirtyDirs.includes(path)) {
        setVersion((v) => v + 1)
      }
    })
  }, [path])

  useEffect(() => {
    let cancelled = false
    let pendingDoc: PDFDocumentProxy | null = null
    void (async () => {
      try {
        const raw = await api.readBinary(path)
        if (cancelled) return
        const bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw as unknown as number[])
        const doc = await pdfjs.getDocument({ data: bytes, isEvalSupported: false }).promise
        pendingDoc = doc
        const sizes: Size[] = []
        for (let i = 1; i <= doc.numPages; i++) {
          const vp = (await doc.getPage(i)).getViewport({ scale: 1 })
          sizes.push({ w: vp.width, h: vp.height })
        }
        if (cancelled) {
          void doc.destroy()
          return
        }
        pendingDoc = null
        setLoadError(null)
        setLoaded({ doc, sizes })
      } catch (e) {
        if (!cancelled) {
          setLoaded(null)
          setLoadError(String(e))
        }
      }
    })()
    return () => {
      cancelled = true
      if (pendingDoc) void pendingDoc.destroy()
    }
  }, [path, version])

  useEffect(() => () => void loaded?.doc.destroy(), [loaded])

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    setScrollEl(el)
    setWidth(el.clientWidth)
    let timer: ReturnType<typeof setTimeout> | undefined
    const ro = new ResizeObserver(() => {
      clearTimeout(timer)
      timer = setTimeout(() => setWidth(el.clientWidth), 90)
    })
    ro.observe(el)
    return () => {
      clearTimeout(timer)
      ro.disconnect()
    }
  }, [])

  const sizes = loaded?.sizes ?? []
  const maxW = sizes.length ? Math.max(...sizes.map((s) => s.w)) : 612
  const scale = zoom === "fit" ? Math.max(0.2, Math.min(2.5, (Math.max(width, 200) - PAD * 2) / maxW)) : zoom

  // Re-rasterize only once zoom settles; CSS stretches existing bitmaps smoothly in the meantime.
  const [renderScale, setRenderScale] = useState(scale)
  useEffect(() => {
    const t = setTimeout(() => setRenderScale(scale), 120)
    return () => clearTimeout(t)
  }, [scale])

  const tops = useMemo(() => {
    const out: number[] = []
    let y = PAD
    for (const s of sizes) {
      out.push(y)
      y += s.h * scale + GAP
    }
    return out
  }, [sizes, scale])

  useLayoutEffect(() => {
    const el = scroller.current
    if (el && el.scrollHeight > el.clientHeight) {
      el.scrollTop = anchor.current * el.scrollHeight - el.clientHeight / 2
    }
  }, [scale])

  const onScroll = () => {
    const el = scroller.current
    if (!el || el.scrollHeight <= 0) return
    anchor.current = (el.scrollTop + el.clientHeight / 2) / el.scrollHeight
    const probe = el.scrollTop + el.clientHeight / 3
    let p = 1
    for (let i = 0; i < tops.length; i++) {
      if (tops[i] <= probe) p = i + 1
    }
    setPage(p)
  }

  // Trackpad pinch / Ctrl+wheel zoom
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return
      e.preventDefault()
      setZoom((z) => {
        const cur = z === "fit" ? scale : z
        return Math.min(4, Math.max(0.25, cur * Math.exp(-e.deltaY * 0.01)))
      })
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [scale])

  useEffect(() => {
    storage.set("metaxy:pdfZoom", zoom)
  }, [zoom])

  const copyFileObject = useCallback(async () => {
    try {
      await api.copyFiles([path])
      toast(`copied ${basename(path)}`)
    } catch (err) {
      toast(String(err), { error: true })
    }
  }, [path])

  const copyRef = useRef<() => void>(() => {})
  copyRef.current = () => void copyFileObject()

  useEffect(() => {
    registerMediaClipboard(() => copyRef.current())
    return () => registerMediaClipboard(null)
  }, [])

  const openContextMenu = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    set({ focusArea: "editor" })
    const sel = window.getSelection()?.toString() ?? ""
    const st = get()
    const w = worktreeFor(path, st.worktrees)
    const relBase = w?.path ?? st.active
    const relPath = relBase ? relative(relBase, path) : basename(path)
    const activeTab = st.activeSession
    const canPaste = !!activeTab && !!st.runtime[activeTab]?.live

    void popup([
      Boolean(sel) && { label: "Copy", action: () => void api.copyText(sel).then(() => toast("copied text")) },
      { label: "Copy File", action: () => void copyFileObject() },
      "-",
      canPaste && {
        label: "Paste Path into Terminal",
        action: () => {
          if (activeTab && pasteInto(activeTab, shellQuote(relPath))) toast("pasted path into terminal")
        },
      },
      { label: "Copy Path", action: () => void api.copyText(path).then(() => toast("copied path")) },
      { label: "Copy Relative Path", action: () => void api.copyText(relPath).then(() => toast("copied relative path")) },
      { label: "Copy Name", action: () => void api.copyText(basename(path)).then(() => toast("copied name")) },
      "-",
      { label: "Reveal in Finder", action: () => void api.reveal(path) },
      { label: "Open in Default App", action: () => void api.openExternal(path) },
    ])
  }

  const stepZoom = useCallback(
    (dir: 1 | -1) => {
      setZoom((z) => {
        const cur = z === "fit" ? scale : z
        if (dir > 0) {
          return ZOOM_STEPS.find((s) => s > cur + 0.01) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]
        }
        for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) {
          if (ZOOM_STEPS[i] < cur - 0.01) return ZOOM_STEPS[i]
        }
        return ZOOM_STEPS[0]
      })
    },
    [scale],
  )

  // Keyboard zoom shortcuts (⌘+ / ⌘- / ⌘0) when the PDF viewer is focused.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return
      const st = get()
      if (st.focusArea !== "editor" || st.settingsOpen || st.dialog) return
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return
      if (e.key === "=" || e.key === "+") {
        e.preventDefault()
        stepZoom(1)
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault()
        stepZoom(-1)
      } else if (e.key === "0") {
        e.preventDefault()
        setZoom("fit")
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [stepZoom])

  return (
    <div
      data-media-view={path}
      onPointerDown={() => set({ focusArea: "editor" })}
      onContextMenu={openContextMenu}
      className="relative flex h-full w-full flex-col bg-background"
    >
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b bg-background px-3 text-xs text-muted-foreground">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <FileText className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate text-foreground/90">{basename(path)}</span>
          {loaded && (
            <span className="shrink-0 rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
              {page} / {sizes.length}
            </span>
          )}
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          <div className="inline-flex items-center gap-0.5 rounded-md border bg-muted/30 p-0.5">
            <Button
              size="icon-sm"
              title="Zoom out (⌘-)"
              disabled={scale <= ZOOM_STEPS[0] + 0.005}
              onClick={() => stepZoom(-1)}
            >
              <ZoomOut className="!size-3.5" />
            </Button>
            <button
              type="button"
              onClick={() => setZoom(zoom === "fit" ? 1 : "fit")}
              title="Toggle Fit / 100% (⌘0)"
              className="min-w-[46px] rounded px-1.5 py-0.5 text-center font-mono text-[11px] tabular-nums text-foreground/90 transition-colors hover:bg-accent hover:text-foreground"
            >
              {zoom === "fit" ? "Fit" : `${Math.round(scale * 100)}%`}
            </button>
            <Button
              size="icon-sm"
              title="Zoom in (⌘+)"
              disabled={scale >= ZOOM_STEPS[ZOOM_STEPS.length - 1] - 0.005}
              onClick={() => stepZoom(1)}
            >
              <ZoomIn className="!size-3.5" />
            </Button>
          </div>
          <Button size="icon-sm" active={zoom === "fit"} title="Fit width (⌘0)" onClick={() => setZoom("fit")}>
            <Maximize2 className="!size-3.5" />
          </Button>
          <span className="mx-0.5 h-4 w-px bg-border" />
          <Button
            size="icon-sm"
            active={invert}
            title="Invert pages for dark mode"
            onClick={() => {
              const next = !invert
              setInvert(next)
              storage.set("metaxy:pdfInvert", next)
            }}
          >
            <SunMoon className="!size-3.5" />
          </Button>
          <Button size="icon-sm" title="Copy file" onClick={() => void copyFileObject()}>
            <Copy className="!size-3.5" />
          </Button>
          <Button size="icon-sm" title="Open in default app" onClick={() => void api.openExternal(path)}>
            <ExternalLink className="!size-3.5" />
          </Button>
        </div>
      </div>

      <div
        ref={scroller}
        onScroll={onScroll}
        className="relative min-h-0 flex-1 overflow-auto bg-[hsl(var(--editor-bg))]"
      >
        {loaded ? (
          <div
            className="mx-auto flex flex-col items-center"
            style={{
              gap: GAP,
              padding: PAD,
              width: zoom === "fit" ? "100%" : Math.max(width, maxW * scale + PAD * 2),
            }}
          >
            {sizes.map((s, i) => (
              <PdfPage
                key={`${path}:${i}`}
                doc={loaded.doc}
                index={i}
                size={s}
                maxW={maxW}
                fit={zoom === "fit"}
                scale={scale}
                renderScale={renderScale}
                root={scrollEl}
                invert={invert}
              />
            ))}
          </div>
        ) : loadError ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
            <p>Couldn&apos;t open this PDF ({loadError}).</p>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" onClick={() => void copyFileObject()}>
                <Copy className="!size-3.5" />
                Copy file
              </Button>
              <Button size="sm" variant="outline" onClick={() => void api.openExternal(path)}>
                <ExternalLink className="!size-3.5" />
                Open in default app
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground/70">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>Loading PDF…</span>
          </div>
        )}
      </div>
    </div>
  )
}
