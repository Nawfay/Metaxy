import { Check, ClipboardCopy, CornerDownLeft, Pencil, Plus, TerminalSquare, Trash2 } from "lucide-react"
import { useMemo, useState } from "react"
import { Button } from "@/components/ui/button"
import { api } from "@/lib/api"
import { cn, mod, timeAgo } from "@/lib/utils"
import { get, set, toast, useStore, type Note } from "@/store"
import { activateSession, newSession, pasteInto } from "@/terminal/sessions"
import { addNote, deleteNote, updateNote } from "@/workspace"
import { PanelHeader } from "./Sidebar"

function sourceLabel(n: Note) {
  const s = n.source
  if (!s) return null
  const where = s.from === "editor" ? `${s.file}${s.line ? `:${s.line}` : ""}` : s.from === "terminal" ? s.title : null
  return [where, s.branch].filter(Boolean).join(" · ")
}

function NoteCard({ n }: { n: Note }) {
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState(!n.text && !n.comment)
  const [commentDraft, setCommentDraft] = useState(n.comment ?? "")
  const [draft, setDraft] = useState(n.text)
  const canPaste = useStore((s) => !!s.activeSession && !!s.runtime[s.activeSession]?.live)
  const long = n.text.split("\n").length > 6 || n.text.length > 420
  const source = sourceLabel(n)

  const finish = () => {
    setEditing(false)
    if (!draft.trim() && !commentDraft.trim()) return deleteNote(n.id)
    if (draft !== n.text || commentDraft.trim() !== (n.comment ?? "")) {
      updateNote(n.id, draft, commentDraft)
    }
  }

  const jumpToSession = () => {
    const src = n.source
    if (!src) return
    // If a tab with this sessionId or title is already open, jump straight to it.
    const existing = get().sessions.find(
      (s) => (src.sessionId && s.sessionId === src.sessionId) || (!src.sessionId && src.title && s.title === src.title),
    )
    if (existing) {
      activateSession(existing.id)
      set({ terminalOpen: true })
      return
    }
    if (src.agentId && src.sessionId && src.cwd) {
      void newSession({
        cwd: src.cwd,
        agentId: src.agentId,
        sessionId: src.sessionId,
        title: src.title,
        isResume: true,
      }).catch((e) => toast(String(e), { error: true }))
    }
  }

  const hasSessionJump = !!(n.source?.from === "terminal" && (n.source.sessionId || n.source.title))

  return (
    <div className="group mx-2 mb-2 overflow-hidden rounded-lg border bg-background">
      {editing ? (
        <div className="space-y-1.5 p-2.5">
          <input
            autoFocus={!n.comment}
            value={commentDraft}
            onChange={(e) => setCommentDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) {
                e.preventDefault()
                finish()
              }
            }}
            placeholder="Note / title (optional)"
            className="w-full rounded border bg-background px-2 py-1 text-xs text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-1 focus:ring-ring"
          />
          <textarea
            autoFocus={!!n.comment}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) {
                e.preventDefault()
                finish()
              }
            }}
            placeholder="Quoted snippet or note body"
            rows={Math.min(12, Math.max(3, draft.split("\n").length + 1))}
            className="block w-full resize-y rounded border bg-muted/20 px-2 py-1.5 font-mono text-[11.5px] leading-relaxed focus:outline-none focus:ring-1 focus:ring-ring"
          />
        </div>
      ) : (
        <div className="px-3 py-2">
          {n.comment && (
            <p className="selectable mb-1.5 text-[12.5px] font-medium leading-snug text-foreground">{n.comment}</p>
          )}
          {n.text && (
            <div
              onClick={() => long && setExpanded(!expanded)}
              className={cn(
                "selectable whitespace-pre-wrap break-words font-mono text-[11.5px] leading-relaxed text-foreground/85",
                n.comment && "rounded-md border-l-2 bg-muted/25 px-2.5 py-1.5 text-foreground/75",
                !expanded && long && "line-clamp-6",
                long && "cursor-pointer",
              )}
            >
              {n.text}
            </div>
          )}
        </div>
      )}
      <div className="flex items-center gap-1 border-t px-2 py-1">
        {hasSessionJump ? (
          <button
            type="button"
            onClick={jumpToSession}
            title={n.source?.sessionId ? `Open or resume session ${n.source.sessionId.slice(0, 8)}…` : "Jump to tab"}
            className="inline-flex min-w-0 flex-1 items-center gap-1 truncate text-left text-[10.5px] text-muted-foreground/70 transition-colors hover:text-foreground"
          >
            <TerminalSquare className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">
              {source} · {timeAgo(n.createdAt)}
            </span>
          </button>
        ) : (
          <span className="min-w-0 flex-1 truncate text-[10.5px] text-muted-foreground/70">
            {source && <span>{source} · </span>}
            {timeAgo(n.createdAt)}
          </span>
        )}
        <span className="flex items-center opacity-60 transition-opacity group-hover:opacity-100">
          <Button
            size="icon-sm"
            title="Paste into the current tab"
            disabled={!canPaste}
            onClick={() => {
              const id = get().activeSession
              const payload = n.comment && n.text ? `${n.comment}\n\n${n.text}` : n.text || n.comment || ""
              if (id && payload && pasteInto(id, payload)) toast("pasted into tab")
            }}
          >
            <CornerDownLeft className="!size-3.5" />
          </Button>
          <Button
            size="icon-sm"
            title="Copy"
            onClick={() => {
              const payload = n.comment && n.text ? `${n.comment}\n\n${n.text}` : n.text || n.comment || ""
              void api.copyText(payload).then(() => toast("copied"))
            }}
          >
            <ClipboardCopy className="!size-3.5" />
          </Button>
          <Button
            size="icon-sm"
            title={editing ? "Done" : "Edit"}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => (editing ? finish() : setEditing(true))}
          >
            {editing ? <Check className="!size-3.5" /> : <Pencil className="!size-3.5" />}
          </Button>
          <Button size="icon-sm" title="Delete" onClick={() => deleteNote(n.id)}>
            <Trash2 className="!size-3.5" />
          </Button>
        </span>
      </div>
    </div>
  )
}

export function NotesPanel() {
  const notes = useStore((s) => s.notes)
  const [filter, setFilter] = useState("")
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return q
      ? notes.filter(
          (n) =>
            n.text.toLowerCase().includes(q) ||
            n.comment?.toLowerCase().includes(q) ||
            sourceLabel(n)?.toLowerCase().includes(q) ||
            n.source?.agentId?.toLowerCase().includes(q),
        )
      : notes
  }, [notes, filter])

  return (
    <div className="flex h-full flex-col">
      <PanelHeader title="notes">
        <Button size="icon-sm" title="New note" onClick={() => addNote("", { from: "manual" }, true)}>
          <Plus className="!size-3.5" />
        </Button>
      </PanelHeader>
      {notes.length > 0 && (
        <div className="px-2 pb-2">
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="filter notes"
            className="w-full rounded-md border bg-background px-2 py-1.5 text-[13px] placeholder:text-muted-foreground/50 focus:outline-none focus:ring-1 focus:ring-ring"
          />
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto pb-6">
        {notes.length === 0 && (
          <div className="px-4 py-3 text-xs leading-relaxed text-muted-foreground">
            <p>
              Highlight anything an agent says in the terminal and click <span className="text-foreground">Save note</span> (or press ⇧{mod}S) to capture it with an optional comment.
            </p>
            <p className="mt-2">Click any note&apos;s ↵ button to paste that context straight into another session.</p>
          </div>
        )}
        {shown.map((n) => (
          <NoteCard key={n.id} n={n} />
        ))}
      </div>
    </div>
  )
}
