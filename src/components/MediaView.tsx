import { convertFileSrc } from "@tauri-apps/api/core"
import { Copy, ExternalLink, Film, Grid2x2, Maximize2, Minus, Music, Plus } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { editor } from "@/editor/controller"
import { api } from "@/lib/api"
import { copyImageFile, registerMediaClipboard } from "@/lib/clipboard"
import { shellQuote } from "@/lib/clis"
import { popup } from "@/lib/contextMenu"
import { basename, cn, relative } from "@/lib/utils"
import { get, set, toast, useStore, worktreeFor } from "@/store"
import { pasteInto } from "@/terminal/sessions"
import { isSvgFile, mediaKind, needsNativeImagePreview } from "./FileIcon"

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return ""
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${String(s).padStart(2, "0")}`
}

export function MediaView({ path }: { path: string }) {
  const kind = mediaKind(path)
  const isSvg = isSvgFile(path)
  const nativePreview = kind === "image" && needsNativeImagePreview(path)
  const [version, setVersion] = useState(0)
  const [zoom, setZoom] = useState<number | "fit">("fit")
  const [checker, setChecker] = useState(false)
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null)
  const [duration, setDuration] = useState<number | null>(null)
  const [posterPath, setPosterPath] = useState<string | null>(null)
  const [poster, setPoster] = useState<string | null>(null)
  const [preview, setPreview] = useState<{ path: string; version: number; src: string } | null>(null)
  const [fallbackTried, setFallbackTried] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setVersion(0)
    setZoom("fit")
    setDims(null)
    setDuration(null)
    setPosterPath(null)
    setPoster(null)
    setPreview(null)
    setFallbackTried(null)
    setFailed(false)
  }, [path])

  // Subscribe imperatively so unrelated repo edits never re-render MediaView; only reload when THIS file changes.
  useEffect(() => {
    return useStore.subscribe((s, prev) => {
      if (s.treeTick !== prev.treeTick && s.dirtyDirs.includes(path)) {
        setVersion((v) => v + 1)
        setFallbackTried(null)
        setFailed(false)
      }
    })
  }, [path])

  useEffect(() => {
    if (!nativePreview) return
    let alive = true
    void api
      .imagePreview(path)
      .then((converted) => {
        if (!alive) return
        if (converted) {
          setPreview({ path, version, src: convertFileSrc(converted) })
        } else {
          setFailed(true)
        }
      })
      .catch(() => {
        if (alive) setFailed(true)
      })
    return () => {
      alive = false
    }
  }, [path, nativePreview, version])

  useEffect(() => {
    if (kind !== "video") return
    let alive = true
    void api
      .videoThumbnail(path)
      .then((thumb) => {
        if (alive && thumb) {
          setPosterPath(thumb)
          setPoster(convertFileSrc(thumb))
        }
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [path, kind, version])

  // Cache-bust only when this specific file changed so agent-regenerated PNGs/SVGs/videos refresh live without bloating WebKit's image cache.
  const directSrc = useMemo(() => (version === 0 ? convertFileSrc(path) : `${convertFileSrc(path)}?v=${version}`), [path, version])
  const activePreview = preview && preview.path === path && preview.version === version ? preview.src : null
  const src = nativePreview ? (activePreview ?? "") : (activePreview ?? directSrc)
  const waitingPreview = nativePreview && !activePreview && !failed

  const copyImagePixels = useCallback(async () => {
    try {
      await copyImageFile(path, dims)
      toast("copied image")
    } catch (err) {
      toast(String(err), { error: true })
    }
  }, [path, dims])

  const copyFileObject = useCallback(async () => {
    try {
      await api.copyFiles([path])
      toast(`copied ${basename(path)}`)
    } catch (err) {
      toast(String(err), { error: true })
    }
  }, [path])

  const copySvgMarkup = useCallback(async () => {
    try {
      const text = editor.getText(path) || (await api.readText(path))
      await api.copyText(text)
      toast("copied SVG markup")
    } catch (err) {
      toast(String(err), { error: true })
    }
  }, [path])

  // Keep a stable ref so `onLoad` -> `setDims` never unregisters and resets `mediaViewActive`.
  const copyRef = useRef<() => void>(() => {})
  copyRef.current = () => {
    if (kind === "image" && !failed) void copyImagePixels()
    else void copyFileObject()
  }

  useEffect(() => {
    registerMediaClipboard(() => copyRef.current())
    return () => registerMediaClipboard(null)
  }, [])

  const openContextMenu = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    set({ focusArea: "editor" })
    const st = get()
    const w = worktreeFor(path, st.worktrees)
    const relBase = w?.path ?? st.active
    const relPath = relBase ? relative(relBase, path) : basename(path)
    const activeTab = st.activeSession
    const canPaste = !!activeTab && !!st.runtime[activeTab]?.live

    void popup([
      kind === "image" && !failed && { label: "Copy Image", action: () => void copyImagePixels() },
      isSvg && { label: "Copy SVG Code", action: () => void copySvgMarkup() },
      kind === "video" &&
        Boolean(posterPath) && {
          label: "Copy Thumbnail Image",
          action: () =>
            void api
              .copyImage(posterPath!)
              .then(() => toast("copied thumbnail"))
              .catch((err) => toast(String(err), { error: true })),
        },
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

  if (failed) {
    return (
      <div
        data-media-view={path}
        onPointerDown={() => set({ focusArea: "editor" })}
        onContextMenu={openContextMenu}
        className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground"
      >
        {poster && (
          <img
            src={poster}
            alt={basename(path)}
            className="max-h-[60%] max-w-full rounded-lg border object-contain shadow-lg"
          />
        )}
        <p>
          {kind === "image"
            ? "Couldn't display this image (the file may be empty or corrupted)."
            : "This media format can't be played inline in WebKit."}
        </p>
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
    )
  }

  if (kind === "video") {
    return (
      <div
        data-media-view={path}
        onPointerDown={() => set({ focusArea: "editor" })}
        onContextMenu={openContextMenu}
        className="relative flex h-full w-full flex-col bg-background"
      >
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden p-6">
          <video
            key={src}
            src={`${src}#t=0.001`}
            poster={poster ?? undefined}
            controls
            playsInline
            preload="auto"
            onLoadedMetadata={(e) => {
              const v = e.currentTarget
              if (v.videoWidth && v.videoHeight) setDims({ w: v.videoWidth, h: v.videoHeight })
              if (Number.isFinite(v.duration) && v.duration > 0) setDuration(v.duration)
            }}
            onError={() => setFailed(true)}
            className="max-h-full max-w-full rounded-lg border bg-black shadow-lg outline-none"
          />
        </div>
        <div className="flex h-8 shrink-0 items-center justify-between border-t px-3 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5 truncate">
            <Film className="h-3 w-3 shrink-0" />
            <span className="truncate">{basename(path)}</span>
            {dims && (
              <span className="font-mono text-muted-foreground/70">
                · {dims.w} × {dims.h}
              </span>
            )}
            {duration !== null && (
              <span className="font-mono text-muted-foreground/70">· {formatDuration(duration)}</span>
            )}
          </span>
          <div className="flex items-center gap-0.5">
            <Button size="icon-sm" title="Copy file" onClick={() => void copyFileObject()}>
              <Copy className="!size-3" />
            </Button>
            <Button size="icon-sm" title="Open in default app" onClick={() => void api.openExternal(path)}>
              <ExternalLink className="!size-3" />
            </Button>
          </div>
        </div>
      </div>
    )
  }

  if (kind === "audio") {
    return (
      <div
        data-media-view={path}
        onPointerDown={() => set({ focusArea: "editor" })}
        onContextMenu={openContextMenu}
        className="flex h-full w-full flex-col items-center justify-center gap-4 p-6"
      >
        <div className="flex w-full max-w-md flex-col items-center gap-3 rounded-xl border bg-muted/20 p-6">
          <Music className="h-8 w-8 text-muted-foreground/70" />
          <p className="max-w-full truncate text-sm font-medium text-foreground">{basename(path)}</p>
          <audio key={src} src={src} controls preload="metadata" onError={() => setFailed(true)} className="mt-1 w-full" />
        </div>
      </div>
    )
  }

  // Image (PNG, JPG, WebP, GIF, SVG, AVIF, BMP, ICO, HEIC, HEIF, TIFF)
  const stepZoom = (dir: 1 | -1) => {
    setZoom((prev) => {
      const cur = prev === "fit" ? 1 : prev
      const next = Math.round((cur + dir * 0.25) * 100) / 100
      return Math.min(4, Math.max(0.25, next))
    })
  }

  const pathRef = useRef(path)
  pathRef.current = path

  const handleImageError = () => {
    const attemptKey = `${path}#${version}`
    // If WebKit can't decode directly (e.g. a `.jpg` that actually holds HEIC bytes), fall back to macOS `sips` once.
    if (!nativePreview && !activePreview && fallbackTried !== attemptKey) {
      setFallbackTried(attemptKey)
      void api
        .imagePreview(path)
        .then((converted) => {
          if (pathRef.current !== path) return
          if (converted) setPreview({ path, version, src: convertFileSrc(converted) })
          else setFailed(true)
        })
        .catch(() => {
          if (pathRef.current === path) setFailed(true)
        })
      return
    }
    setFailed(true)
  }

  return (
    <div
      data-media-view={path}
      onPointerDown={() => set({ focusArea: "editor" })}
      onContextMenu={openContextMenu}
      className="relative flex h-full w-full flex-col bg-background"
    >
      <div
        className={cn(
          "flex min-h-0 flex-1 items-center justify-center overflow-auto p-6",
          checker && "media-checker",
        )}
      >
        {waitingPreview ? (
          <span className="text-xs text-muted-foreground/70">Rendering image…</span>
        ) : (
          <img
            key={src}
            src={src}
            alt={basename(path)}
            draggable={false}
            onLoad={(e) => {
              const img = e.currentTarget
              if (img.naturalWidth && img.naturalHeight) setDims({ w: img.naturalWidth, h: img.naturalHeight })
            }}
            onError={handleImageError}
            style={zoom === "fit" ? undefined : { width: dims ? dims.w * zoom : undefined, maxWidth: "none", maxHeight: "none" }}
            className={cn(
              "select-none rounded-md shadow-sm",
              zoom === "fit" && "max-h-full max-w-full object-contain",
            )}
          />
        )}
      </div>

      <div className="flex h-8 shrink-0 items-center justify-between border-t px-3 text-[11px] text-muted-foreground">
        <span className="truncate font-mono text-muted-foreground/75">
          {dims ? `${dims.w} × ${dims.h}` : basename(path)}
        </span>
        <div className="flex items-center gap-0.5">
          <Button size="icon-sm" title="Copy image (⌘C)" onClick={() => void copyImagePixels()}>
            <Copy className="!size-3" />
          </Button>
          <Button size="icon-sm" active={checker} title="Toggle transparency grid" onClick={() => setChecker((c) => !c)}>
            <Grid2x2 className="!size-3" />
          </Button>
          <Button size="icon-sm" title="Zoom out" onClick={() => stepZoom(-1)}>
            <Minus className="!size-3" />
          </Button>
          <button
            type="button"
            onClick={() => setZoom(zoom === "fit" ? 1 : "fit")}
            title="Toggle Fit / 100%"
            className="min-w-[40px] rounded px-1.5 py-0.5 text-center font-mono text-[10.5px] transition-colors hover:bg-accent hover:text-foreground"
          >
            {zoom === "fit" ? "Fit" : `${Math.round(zoom * 100)}%`}
          </button>
          <Button size="icon-sm" title="Zoom in" onClick={() => stepZoom(1)}>
            <Plus className="!size-3" />
          </Button>
          <Button size="icon-sm" title="Fit to pane" onClick={() => setZoom("fit")}>
            <Maximize2 className="!size-3" />
          </Button>
          <Button size="icon-sm" title="Open in default app" onClick={() => void api.openExternal(path)}>
            <ExternalLink className="!size-3" />
          </Button>
        </div>
      </div>
    </div>
  )
}
