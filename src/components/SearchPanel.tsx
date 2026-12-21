import { CaseSensitive, Loader2, Regex } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { api, type Hit } from "@/lib/api"
import { popup } from "@/lib/contextMenu"
import { basename, cn, dirname } from "@/lib/utils"
import { toast, useStore } from "@/store"
import { openFile } from "@/workspace"
import { FileIcon } from "./FileIcon"
import { PanelHeader } from "./Sidebar"

function Toggle({ on, onClick, title, children }: { on: boolean; onClick: () => void; title: string; children: React.ReactNode }) {
  return (
    <button
      title={title}
      onClick={onClick}
      className={cn("rounded p-0.5 transition-colors", on ? "bg-accent text-foreground" : "text-muted-foreground/60 hover:text-foreground")}
    >
      {children}
    </button>
  )
}

export function SearchPanel() {
  const root = useStore((s) => s.active)
  const tick = useStore((s) => s.focusTick.search)
  const [query, setQuery] = useState("")
  const [regex, setRegex] = useState(false)
  const [cased, setCased] = useState(false)
  const [result, setResult] = useState<{ hits: Hit[]; truncated: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [tick])

  useEffect(() => {
    if (!root || !query) {
      setResult(null)
      setError(null)
      return
    }
    let alive = true
    const t = setTimeout(async () => {
      setLoading(true)
      try {
        const r = await api.searchText(root, query, regex, cased)
        if (alive) {
          setResult(r)
          setError(null)
        }
      } catch (e) {
        if (alive) setError(String(e))
      } finally {
        if (alive) setLoading(false)
      }
    }, 200)
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [root, query, regex, cased])

  const groups = useMemo(() => {
    const map = new Map<string, Hit[]>()
    for (const h of result?.hits ?? []) {
      const list = map.get(h.path) ?? []
      list.push(h)
      map.set(h.path, list)
    }
    return [...map.entries()]
  }, [result])

  if (!root) return null
  return (
    <div className="flex h-full flex-col">
      <PanelHeader title="search">{loading && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}</PanelHeader>
      <div className="px-2 pb-2">
        <div className="flex items-center gap-1 rounded-md border bg-background px-2 focus-within:ring-1 focus-within:ring-ring">
          <input
            ref={input}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="search files"
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent py-1.5 text-[13px] placeholder:text-muted-foreground/50 focus:outline-none"
          />
          <Toggle on={cased} onClick={() => setCased(!cased)} title="Match case">
            <CaseSensitive className="h-3.5 w-3.5" />
          </Toggle>
          <Toggle on={regex} onClick={() => setRegex(!regex)} title="Regular expression">
            <Regex className="h-3.5 w-3.5" />
          </Toggle>
        </div>
        {error && <p className="selectable pt-1.5 text-[11px] text-destructive">{error}</p>}
        {result && (
          <p className="pt-1.5 text-[11px] text-muted-foreground">
            {result.hits.length === 0
              ? "no results"
              : `${result.hits.length}${result.truncated ? "+" : ""} results in ${groups.length} files`}
          </p>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-6">
        {groups.map(([path, hits]) => (
          <div key={path} className="mb-1.5">
            <button
              onClick={() => void openFile(`${root}/${path}`)}
              onContextMenu={(e) => {
                e.preventDefault()
                const abs = `${root}/${path}`
                void popup([
                  { label: "Open File", action: () => void openFile(abs) },
                  { label: "Reveal in Finder", action: () => void api.reveal(abs) },
                  "-",
                  { label: "Copy Path", action: () => void api.copyText(abs).then(() => toast("copied path")) },
                  { label: "Copy Relative Path", action: () => void api.copyText(path).then(() => toast("copied relative path")) },
                  { label: "Copy Name", action: () => void api.copyText(basename(path)).then(() => toast("copied name")) },
                ])
              }}
              className="flex w-full items-center gap-1.5 rounded-md px-2 py-[3px] text-left hover:bg-accent"
              title={path}
            >
              <FileIcon path={path} className="h-3.5 w-3.5" />
              <span className="truncate text-[13px] font-medium">{basename(path)}</span>
              <span className="truncate text-[11px] text-muted-foreground/60">{path.includes("/") ? dirname(path) : ""}</span>
              <span className="ml-auto shrink-0 text-[11px] text-muted-foreground/60">{hits.length}</span>
            </button>
            {hits.map((h) => (
              <button
                key={`${h.line}:${h.start}`}
                onClick={() => void openFile(`${root}/${path}`, h.line)}
                className="flex w-full items-baseline gap-2 rounded-md py-[2px] pl-4 pr-2 text-left hover:bg-accent"
              >
                <span className="w-7 shrink-0 text-right font-mono text-[10px] text-muted-foreground/50">{h.line}</span>
                <span className="truncate font-mono text-[11.5px] text-muted-foreground">
                  {h.text.slice(0, h.start)}
                  <span className="rounded-sm bg-warning/25 text-foreground">{h.text.slice(h.start, h.end)}</span>
                  {h.text.slice(h.end)}
                </span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
