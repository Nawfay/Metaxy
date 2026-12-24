import { convertFileSrc } from "@tauri-apps/api/core"
import { ExternalLink, Film, Grid2x2, Maximize2, Minus, Music, Plus } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { Button } from "@/components/ui/button"
import { api } from "@/lib/api"
import { basename, cn } from "@/lib/utils"
import { useStore } from "@/store"
import { mediaKind } from "./FileIcon"

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return ""
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${String(s).padStart(2, "0")}`
}

export function MediaView({ path }: { path: string }) {
  const kind = mediaKind(path)
  const treeTick = useStore((s) => s.treeTick)
  const dirtyDirs = useStore((s) => s.dirtyDirs)
  const [version, setVersion] = useState(0)
  const [zoom, setZoom] = useState<number | "fit">("fit")
  const [checker, setChecker] = useState(false)
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null)
  const [duration, setDuration] = useState<number | null>(null)
  const [poster, setPoster] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setVersion(0)
    setZoom("fit")
    setDims(null)
    setDuration(null)
    setPoster(null)
    setFailed(false)
  }, [path])

  // Only bust cache / retry decode when THIS media file itself changed on disk (not on unrelated repo edits).
  useEffect(() => {
    if (treeTick === 0) return
    if (dirtyDirs.includes(path)) {
      setVersion((v) => v + 1)
      setFailed(false)
    }
  }, [treeTick, dirtyDirs, path])

  useEffect(() => {
    if (kind !== "video") return
    let alive = true
    void api
      .videoThumbnail(path)
      .then((thumb) => {
        if (alive && thumb) setPoster(convertFileSrc(thumb))
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [path, kind, version])

  // Cache-bust only when this specific file changed so agent-regenerated PNGs/SVGs/videos refresh live without bloating WebKit's image cache.
  const src = useMemo(() => (version === 0 ? convertFileSrc(path) : `${convertFileSrc(path)}?v=${version}`), [path, version])

  if (failed) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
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
        <Button size="sm" variant="outline" onClick={() => void api.openExternal(path)}>
          <ExternalLink className="!size-3.5" />
          Open in default app
        </Button>
      </div>
    )
  }

  if (kind === "video") {
    return (
      <div className="relative flex h-full w-full flex-col bg-background">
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
          <Button size="icon-sm" title="Open in default app" onClick={() => void api.openExternal(path)}>
            <ExternalLink className="!size-3" />
          </Button>
        </div>
      </div>
    )
  }

  if (kind === "audio") {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-4 p-6">
        <div className="flex w-full max-w-md flex-col items-center gap-3 rounded-xl border bg-muted/20 p-6">
          <Music className="h-8 w-8 text-muted-foreground/70" />
          <p className="max-w-full truncate text-sm font-medium text-foreground">{basename(path)}</p>
          <audio key={src} src={src} controls preload="metadata" onError={() => setFailed(true)} className="mt-1 w-full" />
        </div>
      </div>
    )
  }

  // Image (PNG, JPG, WebP, GIF, SVG, AVIF, BMP, ICO)
  const stepZoom = (dir: 1 | -1) => {
    setZoom((prev) => {
      const cur = prev === "fit" ? 1 : prev
      const next = Math.round((cur + dir * 0.25) * 100) / 100
      return Math.min(4, Math.max(0.25, next))
    })
  }

  return (
    <div className="relative flex h-full w-full flex-col bg-background">
      <div
        className={cn(
          "flex min-h-0 flex-1 items-center justify-center overflow-auto p-6",
          checker && "media-checker",
        )}
      >
        <img
          key={src}
          src={src}
          alt={basename(path)}
          draggable={false}
          onLoad={(e) => {
            const img = e.currentTarget
            if (img.naturalWidth && img.naturalHeight) setDims({ w: img.naturalWidth, h: img.naturalHeight })
          }}
          onError={() => setFailed(true)}
          style={zoom === "fit" ? undefined : { width: dims ? dims.w * zoom : undefined, maxWidth: "none", maxHeight: "none" }}
          className={cn(
            "select-none rounded-md shadow-sm",
            zoom === "fit" && "max-h-full max-w-full object-contain",
          )}
        />
      </div>

      <div className="flex h-8 shrink-0 items-center justify-between border-t px-3 text-[11px] text-muted-foreground">
        <span className="truncate font-mono text-muted-foreground/75">
          {dims ? `${dims.w} × ${dims.h}` : basename(path)}
        </span>
        <div className="flex items-center gap-0.5">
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
