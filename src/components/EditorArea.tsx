import { LanguageDescription } from "@codemirror/language"
import { getChunks, goToNextChunk, goToPreviousChunk, unifiedMergeView } from "@codemirror/merge"
import { Compartment, EditorState } from "@codemirror/state"
import { EditorView, lineNumbers } from "@codemirror/view"
import { ChevronDown, ChevronUp, Columns2, ExternalLink, Eye, EyeOff, GitCommitHorizontal, RotateCw, X } from "lucide-react"
import { lazy, Suspense, useEffect, useRef, useState } from "react"
import markWireframeDark from "@/assets/mark-wireframe-dark.svg"
import markWireframeLight from "@/assets/mark-wireframe-light.svg"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/modal"
import { editor, languages } from "@/editor/controller"
import { editorTheme } from "@/editor/theme"
import { api } from "@/lib/api"
import { copyImageFile } from "@/lib/clipboard"
import { shellQuote } from "@/lib/clis"
import { popup } from "@/lib/contextMenu"
import { startNativeFileDrag } from "@/lib/nativeDrag"
import type { PreviewMode } from "@/lib/settings"
import { useTabReorder } from "@/lib/useTabReorder"
import { basename, cn, mod, plural, relative } from "@/lib/utils"
import { branchLabel, get, moveFile, set, toast, useStore, worktreeFor, type CommitPreview } from "@/store"
import { pasteInto } from "@/terminal/sessions"
import { addToGitignore, closeDiff, openFile, refreshGit } from "@/workspace"
import { FileIcon, isBinaryMediaFile, isHtmlFile, isMarkdownFile, isPdfFile, isSvgFile, mediaKind } from "./FileIcon"
import { HtmlView } from "./HtmlView"
import { MarkdownView } from "./MarkdownView"
import { MediaView } from "./MediaView"

const PdfView = lazy(() => import("./PdfView"))

function Tabs({
  previewKind,
  previewMode,
  onChangePreviewMode,
  onReloadHtml,
}: {
  previewKind: "md" | "html" | "svg" | null
  previewMode: PreviewMode | null
  onChangePreviewMode: (m: PreviewMode) => void
  onReloadHtml: () => void
}) {
  const files = useStore((s) => s.files)
  const current = useStore((s) => s.current)
  const commitPreview = useStore((s) => s.commitPreview)
  const dirty = useStore((s) => s.dirty)
  const worktrees = useStore((s) => s.worktrees)
  const active = useStore((s) => s.active)
  const isGit = useStore((s) => !!s.repo?.isGit)
  const tabsRef = useRef<HTMLDivElement>(null)

  const { drag, insertIndex, suppressClickRef, startDrag } = useTabReorder(tabsRef, moveFile, (fromIndex) => {
    const filePath = useStore.getState().files[fromIndex]
    if (filePath) void startNativeFileDrag([filePath], basename(filePath), false)
  })

  return (
    <div className="flex h-10 shrink-0 items-center gap-1 border-b px-2">
      <div ref={tabsRef} className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        {files.map((f, i) => {
          const w = worktreeFor(f, worktrees)
          const elsewhere = w && w.path !== active
          const isActive = !commitPreview && f === current
          const isDragging = drag?.fromIndex === i
          const dropEdge =
            drag && insertIndex !== null && drag.fromIndex !== i
              ? insertIndex === i
                ? "left"
                : insertIndex === files.length && i === files.length - 1
                  ? "right"
                  : null
              : null
          return (
            <div
              key={f}
              data-reorder-idx={i}
              onPointerDown={(e) => startDrag(e, i, f)}
              onMouseDown={(e) => e.button === 1 && void editor.close(f)}
              onClick={() => {
                if (suppressClickRef.current) return
                set({ commitPreview: null })
                void editor.open(f)
              }}
              onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
                const relBase = w?.path ?? active
                const relPath = relBase ? relative(relBase, f) : basename(f)
                const toRight = files.slice(i + 1)
                const activeTab = get().activeSession
                const canPaste = !!activeTab && !!get().runtime[activeTab]?.live
                void popup([
                  { label: "Close", action: () => void editor.close(f) },
                  { label: "Close Others", enabled: files.length > 1, action: () => files.filter((x) => x !== f).forEach((x) => void editor.close(x)) },
                  { label: "Close Tabs to the Right", enabled: toRight.length > 0, action: () => toRight.forEach((x) => void editor.close(x)) },
                  { label: "Close All", action: () => void editor.closeAll() },
                  "-",
                  { label: "Reveal in Finder", action: () => void api.reveal(f) },
                  { label: "Open in Default App", action: () => void api.openExternal(f) },
                  canPaste && {
                    label: "Paste Path into Terminal",
                    action: () => {
                      if (activeTab && pasteInto(activeTab, shellQuote(relPath))) toast("pasted path into terminal")
                    },
                  },
                  "-",
                  mediaKind(f) === "image" && {
                    label: "Copy Image",
                    action: () =>
                      void copyImageFile(f)
                        .then(() => toast("copied image"))
                        .catch((err) => toast(String(err), { error: true })),
                  },
                  {
                    label: "Copy File",
                    action: () =>
                      void api
                        .copyFiles([f])
                        .then(() => toast(`copied ${basename(f)}`))
                        .catch((err) => toast(String(err), { error: true })),
                  },
                  "-",
                  { label: "Copy Path", action: () => void api.copyText(f).then(() => toast("copied path")) },
                  { label: "Copy Relative Path", action: () => void api.copyText(relPath).then(() => toast("copied relative path")) },
                  { label: "Copy Name", action: () => void api.copyText(basename(f)).then(() => toast("copied name")) },
                  Boolean(isGit && w && basename(f) !== ".gitignore") && "-",
                  Boolean(isGit && w && basename(f) !== ".gitignore") && {
                    label: "Add to .gitignore",
                    action: () => void addToGitignore(w!.path, relative(w!.path, f)),
                  },
                ])
              }}
              title={f}
              className={cn(
                "group relative flex h-6 max-w-[210px] shrink-0 cursor-pointer select-none items-center gap-1.5 rounded-md px-2 text-xs transition-colors",
                isActive ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
                isDragging && "opacity-35",
              )}
            >
              {dropEdge === "left" && <span className="pointer-events-none absolute -left-0.5 inset-y-0.5 w-0.5 rounded-full bg-foreground/80" />}
              {dropEdge === "right" && <span className="pointer-events-none absolute -right-0.5 inset-y-0.5 w-0.5 rounded-full bg-foreground/80" />}
              <FileIcon path={f} className="h-3 w-3" />
              <span className="truncate">{basename(f)}</span>
              {elsewhere && <span className="max-w-[72px] truncate text-[10px] text-muted-foreground/60">{branchLabel(w)}</span>}
              <button
                onClick={(e) => {
                  e.stopPropagation()
                  void editor.close(f)
                }}
                title="Close file"
                className="ml-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded text-muted-foreground/60 hover:text-foreground"
              >
                {dirty[f] ? <span className="h-1.5 w-1.5 rounded-full bg-foreground/70 group-hover:hidden" /> : null}
                <X className={cn("h-3 w-3", dirty[f] ? "hidden group-hover:block" : isActive ? "opacity-80" : "opacity-0 group-hover:opacity-100")} />
              </button>
            </div>
          )
        })}

        {commitPreview && (
          <div className="flex h-6 max-w-[240px] shrink-0 items-center gap-1.5 rounded-md bg-accent px-2 text-xs text-foreground">
            <GitCommitHorizontal className="h-3 w-3 shrink-0 text-muted-foreground" />
            <span className="truncate">{basename(commitPreview.file)}</span>
            <span className="shrink-0 font-mono text-[10px] text-muted-foreground">{commitPreview.short}</span>
            <button
              onClick={() => set({ commitPreview: null })}
              title="Close commit diff"
              className="ml-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded text-muted-foreground/70 hover:text-foreground"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}
      </div>

      {previewMode && (
        <div className="flex shrink-0 items-center gap-0.5 border-l pl-1">
          {previewKind === "html" && previewMode !== "raw" && (
            <Button size="icon-sm" title="Reload HTML preview" onClick={onReloadHtml}>
              <RotateCw className="!size-3" />
            </Button>
          )}
          {previewKind === "html" && current && (
            <Button size="icon-sm" title="Open in default browser" onClick={() => void api.openExternal(current)}>
              <ExternalLink className="!size-3" />
            </Button>
          )}
          <Button
            size="icon-sm"
            active={previewMode === "preview"}
            title={previewMode === "preview" ? "Switch to raw source" : "Rendered preview"}
            onClick={() => onChangePreviewMode(previewMode === "preview" ? "raw" : "preview")}
          >
            {previewMode === "preview" ? <Eye className="!size-3.5" /> : <EyeOff className="!size-3.5" />}
          </Button>
          <Button
            size="icon-sm"
            active={previewMode === "split"}
            title={previewMode === "split" ? "Exit split view" : "Split raw + preview"}
            onClick={() => onChangePreviewMode(previewMode === "split" ? "raw" : "split")}
          >
            <Columns2 className="!size-3.5" />
          </Button>
        </div>
      )}

      {drag && (
        <div
          style={{ left: drag.x + 12, top: drag.y + 10 }}
          className="pointer-events-none fixed z-50 flex items-center gap-1.5 rounded-md border bg-background/95 px-2 py-1 text-xs text-foreground shadow-lg"
        >
          <FileIcon path={drag.label} className="h-3 w-3" />
          <span>{basename(drag.label)}</span>
        </div>
      )}
    </div>
  )
}

function CommitDiffView({ preview }: { preview: CommitPreview }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const prefs = useStore((s) => s.prefs)
  const [chunks, setChunks] = useState(0)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const langComp = new Compartment()
    const state = EditorState.create({
      doc: preview.after,
      extensions: [
        lineNumbers(),
        editorTheme,
        EditorView.theme({
          "&": { fontSize: `${prefs.editorFontSize}px` },
          ".cm-scroller": { lineHeight: String(prefs.editorLineHeight) },
        }),
        prefs.editorWordWrap ? EditorView.lineWrapping : [],
        EditorView.editable.of(false),
        EditorState.readOnly.of(true),
        langComp.of([]),
        unifiedMergeView({
          original: preview.before,
          mergeControls: false,
          gutter: true,
          highlightChanges: true,
          syntaxHighlightDeletions: true,
          collapseUnchanged: { margin: 4, minSize: 10 },
        }),
      ],
    })
    const view = new EditorView({ parent: host, state })
    viewRef.current = view
    setChunks(getChunks(view.state)?.chunks.length ?? 0)

    const desc = LanguageDescription.matchFilename(languages, basename(preview.file))
    let alive = true
    if (desc) {
      void desc.load().then((support) => {
        if (alive && viewRef.current === view) {
          view.dispatch({ effects: langComp.reconfigure(support) })
        }
      })
    }

    return () => {
      alive = false
      view.destroy()
      viewRef.current = null
    }
  }, [preview.hash, preview.file, preview.before, preview.after, prefs.editorFontSize, prefs.editorLineHeight, prefs.editorWordWrap])

  return (
    <div onPointerDown={() => set({ focusArea: "editor" })} className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b bg-muted/20 px-3 text-xs">
        <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="shrink-0 font-mono text-[11px] text-foreground">{preview.short}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground" title={preview.subject}>
          {preview.file} · {preview.subject}
        </span>
        <span className="shrink-0 text-[11px] text-muted-foreground/70">
          {chunks === 0 ? "no diff" : plural(chunks, "hunk")}
        </span>
        <Button size="icon-sm" title="Previous change" onClick={() => viewRef.current && goToPreviousChunk(viewRef.current)}>
          <ChevronUp className="!size-3.5" />
        </Button>
        <Button size="icon-sm" title="Next change" onClick={() => viewRef.current && goToNextChunk(viewRef.current)}>
          <ChevronDown className="!size-3.5" />
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            set({ commitPreview: null })
            void openFile(`${preview.wt}/${preview.file}`)
          }}
        >
          open current
        </Button>
        <Button size="sm" onClick={() => set({ commitPreview: null })}>
          done
        </Button>
      </div>
      <div ref={hostRef} className="min-h-0 flex-1 overflow-hidden" />
    </div>
  )
}

function Banner() {
  const current = useStore((s) => s.current)
  const diff = useStore((s) => (s.current ? s.diffs[s.current] : undefined))
  const diskChanged = useStore((s) => (s.current ? s.diskChanged[s.current] : false))
  const conflicted = useStore((s) => {
    if (!s.current) return false
    const w = worktreeFor(s.current)
    return !!w && !!s.statuses[w.path]?.files.some((f) => f.conflict && `${w.path}/${f.path}` === s.current)
  })
  useStore((s) => s.editTick)
  if (!current) return null

  if (diskChanged)
    return (
      <div className="flex h-9 shrink-0 items-center gap-2 border-b bg-warning/5 px-3 text-xs">
        <span className="h-1.5 w-1.5 rounded-full bg-warning" />
        <span className="flex-1 text-muted-foreground">Changed on disk while you had unsaved edits.</span>
        <Button size="sm" variant="outline" onClick={() => void editor.reloadFromDisk(current)}>
          use disk version
        </Button>
        <Button size="sm" variant="default" onClick={() => void editor.keepMine(current)}>
          keep mine
        </Button>
      </div>
    )

  if (conflicted) {
    const left = editor.conflicts(current)
    const w = worktreeFor(current)
    return (
      <div className="flex h-9 shrink-0 items-center gap-2 border-b bg-warning/5 px-3 text-xs">
        <span className="h-1.5 w-1.5 rounded-full bg-warning" />
        <span className="flex-1 text-muted-foreground">
          {left > 0 ? `${plural(left, "conflict")} left in this file` : "No conflict markers left."}
        </span>
        <Button
          size="sm"
          variant={left > 0 ? "outline" : "default"}
          onClick={async () => {
            await editor.save(current)
            if (w) await api.stage(w.path, [relative(w.path, current)])
            await refreshGit()
          }}
        >
          mark resolved
        </Button>
      </div>
    )
  }

  if (diff) {
    const chunks = editor.chunkCount(current)
    return (
      <div className="flex h-9 shrink-0 items-center gap-1 border-b px-3 text-xs">
        <span className="flex-1 text-muted-foreground">
          {chunks === 0 ? "No changes" : plural(chunks, "change")} {diff.label}
        </span>
        <Button size="icon-sm" title="Previous change" onClick={() => editor.prevChunk()}>
          <ChevronUp className="!size-3.5" />
        </Button>
        <Button size="icon-sm" title="Next change" onClick={() => editor.nextChunk()}>
          <ChevronDown className="!size-3.5" />
        </Button>
        <Button size="sm" onClick={() => closeDiff(current)}>
          done
        </Button>
      </div>
    )
  }
  return null
}

export function EditorArea() {
  const host = useRef<HTMLDivElement>(null)
  const current = useStore((s) => s.current)
  const dark = useStore((s) => s.dark)
  const osDropEditor = useStore((s) => s.osDropTarget?.kind === "editor")
  const commitPreview = useStore((s) => s.commitPreview)
  const error = useStore((s) => (s.current ? s.fileErrors[s.current] : undefined))
  const hasDiff = useStore((s) => (s.current ? !!s.diffs[s.current] : false))
  const defaultMdMode = useStore((s) => s.prefs.mdDefaultMode)
  const defaultHtmlMode = useStore((s) => s.prefs.htmlDefaultMode)
  const modeOverrides = useStore((s) => s.previewOverrides)
  const [htmlReloadTick, setHtmlReloadTick] = useState(0)

  useEffect(() => {
    editor.attach(host.current!)
    return () => editor.detach()
  }, [])

  const isBinaryMedia = !!current && !commitPreview && isBinaryMediaFile(current)

  const previewKind: "md" | "html" | "svg" | null =
    current && !error && !commitPreview && !hasDiff && !isBinaryMedia
      ? isMarkdownFile(current)
        ? "md"
        : isHtmlFile(current)
          ? "html"
          : isSvgFile(current)
            ? "svg"
            : null
      : null

  const previewMode: PreviewMode | null = previewKind
    ? (modeOverrides[current!] ?? (previewKind === "md" ? defaultMdMode : previewKind === "html" ? defaultHtmlMode : "preview"))
    : null

  const hideEditor = !current || !!error || !!commitPreview || isBinaryMedia || previewMode === "preview"

  const renderPreview = () => {
    if (!current || !previewKind) return null
    if (previewKind === "md") return <MarkdownView path={current} />
    if (previewKind === "html") return <HtmlView path={current} reloadTick={htmlReloadTick} />
    return <MediaView path={current} />
  }

  return (
    <div
      data-drop-zone="editor"
      className={cn(
        "relative flex h-full min-w-0 flex-col bg-background",
        osDropEditor && "ring-2 ring-inset ring-foreground/30",
      )}
    >
      {osDropEditor && (
        <div className="pointer-events-none absolute inset-x-0 bottom-4 z-30 flex justify-center">
          <span className="rounded-md border bg-background/95 px-2.5 py-1 text-xs text-foreground shadow-lg">
            Drop to open in editor
          </span>
        </div>
      )}
      <Tabs
        previewKind={previewKind}
        previewMode={previewMode}
        onChangePreviewMode={(m) => {
          if (current) set((s) => ({ previewOverrides: { ...s.previewOverrides, [current]: m } }))
        }}
        onReloadHtml={() => setHtmlReloadTick((n) => n + 1)}
      />
      {!commitPreview && !isBinaryMedia && <Banner />}
      <div className="relative flex min-h-0 flex-1 bg-[hsl(var(--editor-bg))]">
        <div
          ref={host}
          className={cn(
            previewMode === "split" ? "min-w-0 flex-1 border-r" : "absolute inset-0",
            hideEditor && "invisible pointer-events-none",
          )}
        />
        {isBinaryMedia && current && (
          <div className="absolute inset-0">
            {isPdfFile(current) ? (
              <Suspense
                fallback={
                  <div className="flex h-full items-center justify-center text-xs text-muted-foreground/70">
                    Loading PDF…
                  </div>
                }
              >
                <PdfView path={current} />
              </Suspense>
            ) : (
              <MediaView path={current} />
            )}
          </div>
        )}
        {previewMode === "preview" && current && <div className="absolute inset-0">{renderPreview()}</div>}
        {previewMode === "split" && current && <div className="min-w-0 flex-1">{renderPreview()}</div>}
        {commitPreview && <CommitDiffView preview={commitPreview} />}
        {!commitPreview && error && (
          <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-muted-foreground">
            <div>
              <p>
                Can&apos;t show {current ? basename(current) : "this file"}: {error}.
              </p>
              {current && (
                <button
                  className="mt-2 text-xs text-foreground underline-offset-2 hover:underline"
                  onClick={() => void api.openExternal(current)}
                >
                  open in default app
                </button>
              )}
            </div>
          </div>
        )}
        {!commitPreview && !current && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-5 px-6 select-none">
            <img
              src={dark ? markWireframeDark : markWireframeLight}
              alt=""
              draggable={false}
              className="pointer-events-none h-44 w-44 opacity-[0.07] dark:opacity-[0.09]"
            />
            <div className="flex flex-col items-center gap-2 text-xs text-muted-foreground/60">
              <button
                onClick={() => set({ dialog: { kind: "quickopen" } })}
                className="flex items-center gap-3 rounded-md px-2.5 py-1 transition-colors hover:bg-accent hover:text-foreground"
              >
                <span>Quick Open File</span>
                <Kbd>{mod}P</Kbd>
              </button>
              <button
                onClick={() => set({ sidebarOpen: true, sidebarTab: "search" })}
                className="flex items-center gap-3 rounded-md px-2.5 py-1 transition-colors hover:bg-accent hover:text-foreground"
              >
                <span>Find in Files</span>
                <Kbd>⇧{mod}F</Kbd>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
