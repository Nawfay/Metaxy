import "@xterm/xterm/css/xterm.css"
import { Channel } from "@tauri-apps/api/core"
import { FitAddon } from "@xterm/addon-fit"
import { WebLinksAddon } from "@xterm/addon-web-links"
import { WebglAddon } from "@xterm/addon-webgl"
import { Terminal, type ILink } from "@xterm/xterm"
import { api } from "@/lib/api"
import { pasteClipboardIntoTerminal } from "@/lib/clipboard"
import { attachKeyboardProtocol } from "./keyboard"
import { buildCliCommand, buildForkCommand, getCli, inferCli, shellQuote } from "@/lib/clis"
import type { Prefs } from "@/lib/settings"
import { basename, storage, uid } from "@/lib/utils"
import { get, set, toast, updatePrefs, type LiveSessionInfo, type Session, type SessionRuntime } from "@/store"

type Live = {
  ptyId: string
  term: Terminal
  fit: FitAddon
  el: HTMLDivElement
  repoRoot: string
  repoName: string
  session: Session
  startedAt: number
  lastCols: number
  lastRows: number
  gl?: WebglAddon
  fg?: string
  busy?: boolean
  unseen?: boolean
  masking?: boolean
  revealTimer?: ReturnType<typeof setTimeout>
  safetyTimer?: ReturnType<typeof setTimeout>
  dispose: () => void
}

const live = new Map<string, Live>()
const repoExpiryTimers = new Map<string, ReturnType<typeof setTimeout>>()
const repoExpiryAt = new Map<string, number>()

let wired = false
let lastKnownDims: { cols: number; rows: number } = { cols: 100, rows: 28 }
let openFileHandler: (path: string, line?: number) => void = () => {}
const selectionListeners = new Set<() => void>()

export function onOpenFile(fn: (path: string, line?: number) => void) {
  openFileHandler = fn
}

export function onTerminalSelection(fn: () => void) {
  selectionListeners.add(fn)
  return () => {
    selectionListeners.delete(fn)
  }
}

export function getTerminalSelection(id: string | null): string {
  if (!id) return ""
  return live.get(id)?.term.getSelection() ?? ""
}

function themeFor(dark: boolean) {
  return dark
    ? {
        background: "#0a0a0a",
        foreground: "#e5e5e5",
        cursor: "#fafafa",
        cursorAccent: "#0a0a0a",
        selectionBackground: "rgba(255, 255, 255, 0.22)",
        black: "#171717",
        brightBlack: "#525252",
        red: "#f87171",
        brightRed: "#fca5a5",
        green: "#4ade80",
        brightGreen: "#86efac",
        yellow: "#facc15",
        brightYellow: "#fde047",
        blue: "#60a5fa",
        brightBlue: "#93c5fd",
        magenta: "#c084fc",
        brightMagenta: "#d8b4fe",
        cyan: "#2dd4bf",
        brightCyan: "#5eead4",
        white: "#e5e5e5",
        brightWhite: "#fafafa",
      }
    : {
        background: "#ffffff",
        foreground: "#0a0a0a",
        cursor: "#0a0a0a",
        cursorAccent: "#ffffff",
        selectionBackground: "rgba(0, 0, 0, 0.14)",
        black: "#0a0a0a",
        brightBlack: "#737373",
        red: "#dc2626",
        brightRed: "#ef4444",
        green: "#16a34a",
        brightGreen: "#22c55e",
        yellow: "#ca8a04",
        brightYellow: "#eab308",
        blue: "#2563eb",
        brightBlue: "#3b82f6",
        magenta: "#9333ea",
        brightMagenta: "#a855f7",
        cyan: "#0d9488",
        brightCyan: "#14b8a6",
        white: "#d4d4d4",
        brightWhite: "#fafafa",
      }
}

// ---------------------------------------------------------------- persistence & live registry

function key(root: string) {
  return `metaxy:sessions:${root}`
}

function persistFor(root: string, sessions: Session[]) {
  if (root) storage.set(key(root), sessions.filter((s) => !s.draft))
}

function persist() {
  const root = get().repo?.root
  if (root) persistFor(root, get().sessions)
}

function syncLiveList() {
  const list: LiveSessionInfo[] = [...live.values()]
    .map((l) => ({
      id: l.session.id,
      repoRoot: l.repoRoot,
      repoName: l.repoName,
      title: l.session.title,
      command: l.session.command,
      cwd: l.session.cwd,
      fg: l.fg,
      busy: l.busy,
      unseen: l.unseen,
      startedAt: l.startedAt,
      expiresAt: repoExpiryAt.get(l.repoRoot) ?? null,
    }))
    .sort((a, b) => a.startedAt - b.startedAt)
  set({ liveSessions: list })
}

function setRuntime(id: string, patch: Partial<SessionRuntime>) {
  const l = live.get(id)
  if (l) {
    if ("fg" in patch) l.fg = patch.fg
    if ("busy" in patch) l.busy = patch.busy
    if ("unseen" in patch) l.unseen = patch.unseen
  }
  const currentRepo = get().repo?.root
  if (!l || l.repoRoot === currentRepo) {
    set((s) => ({ runtime: { ...s.runtime, [id]: { ...(s.runtime[id] ?? { live: false }), ...patch } } }))
  }
  syncLiveList()
}

function clearRepoTimer(repoRoot: string) {
  const t = repoExpiryTimers.get(repoRoot)
  if (t) clearTimeout(t)
  repoExpiryTimers.delete(repoRoot)
  repoExpiryAt.delete(repoRoot)
}

function clearAllRepoTimers() {
  for (const t of repoExpiryTimers.values()) clearTimeout(t)
  repoExpiryTimers.clear()
  repoExpiryAt.clear()
}

function scheduleOtherReposExpiry(activeRoot: string) {
  const mins = get().prefs.bgTerminalTimeoutMin
  const otherRoots = new Set<string>()
  for (const l of live.values()) {
    if (l.repoRoot !== activeRoot) otherRoots.add(l.repoRoot)
  }
  for (const root of otherRoots) {
    clearRepoTimer(root)
    if (mins === 0) {
      killRepoSessions(root)
    } else if (mins > 0) {
      const ms = mins * 60_000
      repoExpiryAt.set(root, Date.now() + ms)
      repoExpiryTimers.set(
        root,
        setTimeout(() => {
          const name = [...live.values()].find((l) => l.repoRoot === root)?.repoName ?? basename(root)
          const count = [...live.values()].filter((l) => l.repoRoot === root).length
          killRepoSessions(root)
          if (count > 0) toast(`closed ${count} idle background terminal${count === 1 ? "" : "s"} in ${name}`)
        }, ms),
      )
    }
  }
  syncLiveList()
}

/** Called when returning to Home: keeps all terminals alive indefinitely while on Home. */
export function enterHome() {
  clearAllRepoTimers()
  set({ sessions: [], activeSession: null, runtime: {} })
  syncLiveList()
}

/** Restores tabs for `root`, seamlessly reattaching any still-live terminals for that repo. */
export function restoreSessions(root: string) {
  clearRepoTimer(root)
  scheduleOtherReposExpiry(root)

  const saved = storage.get<Session[]>(key(root), [])
  const base = Array.isArray(saved) ? saved.filter((s) => s && typeof s.id === "string" && typeof s.cwd === "string") : []
  const seenIds = new Set(base.map((s) => s.id))

  // Ensure any live sessions for this repo are present even if not yet persisted.
  const sessions = [...base]
  for (const l of live.values()) {
    if (l.repoRoot === root && !seenIds.has(l.session.id)) {
      sessions.push(l.session)
      seenIds.add(l.session.id)
    }
  }

  const runtime: Record<string, SessionRuntime> = {}
  for (const s of sessions) {
    const l = live.get(s.id)
    runtime[s.id] = l ? { live: true, fg: l.fg, busy: l.busy, unseen: l.unseen } : { live: false }
  }

  const savedActive = storage.get<string | null>(`metaxy:activeSession:${root}`, null)
  const firstLive = sessions.find((s) => live.has(s.id))?.id ?? null
  const activeSession =
    (savedActive && sessions.some((s) => s.id === savedActive) ? savedActive : null) ?? firstLive ?? sessions[0]?.id ?? null

  set({ sessions, activeSession, runtime })
  syncLiveList()
}

// ---------------------------------------------------------------- events & activity

const quietTimers = new Map<string, ReturnType<typeof setTimeout>>()
const spawnedAt = new Map<string, number>()

function noteActivity(id: string) {
  const l = live.get(id)
  const isVisible = l && l.repoRoot === get().repo?.root && get().activeSession === id && get().terminalOpen && document.hasFocus()
  if (isVisible) return
  if (Date.now() - (spawnedAt.get(id) ?? 0) < 1500) return
  if (!l?.busy) setRuntime(id, { busy: true })
  clearTimeout(quietTimers.get(id))
  quietTimers.set(
    id,
    setTimeout(() => {
      const cur = live.get(id)
      const seen = cur && cur.repoRoot === get().repo?.root && get().activeSession === id && get().terminalOpen && document.hasFocus()
      setRuntime(id, { busy: false, unseen: !seen })
    }, 2500),
  )
}

function wire() {
  if (wired) return
  wired = true
  window.addEventListener("focus", () => {
    const s = get()
    if (s.activeSession && s.terminalOpen) {
      setRuntime(s.activeSession, { unseen: false })
      if (
        s.focusArea === "terminal" &&
        !s.settingsOpen &&
        !s.dialog &&
        (!document.activeElement || document.activeElement === document.body)
      ) {
        live.get(s.activeSession)?.term.focus()
      }
    }
  })
  // If ⌘V fires when focus drifted to document.body while the terminal pane is active
  // (e.g. right after opening a new shell or clicking a tab pill), forward it cleanly.
  window.addEventListener("paste", (e) => {
    const target = e.target as HTMLElement | null
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable ||
        Boolean(target.closest(".cm-editor")) ||
        Boolean(target.closest("[data-file-tree]")))
    ) {
      return
    }
    const s = get()
    if (s.focusArea !== "terminal" || !s.terminalOpen || s.settingsOpen || s.dialog || !s.activeSession) return
    const l = live.get(s.activeSession)
    if (!l || !l.el.isConnected) return
    e.preventDefault()
    const text = e.clipboardData?.getData("text/plain")
    if (text) {
      pasteInto(s.activeSession, text)
    } else {
      void pasteClipboardIntoTerminal(s.activeSession)
    }
  })
  setInterval(async () => {
    if (document.hidden) return
    const ids = [...live.values()].map((l) => l.ptyId)
    if (ids.length === 0) return
    try {
      const fg = await api.termForeground(ids)
      for (const [sid, l] of live) {
        const name = fg[l.ptyId]
        if (l.fg !== name) setRuntime(sid, { fg: name })
      }
    } catch {}
  }, 1500)
}

// ---------------------------------------------------------------- file links in output

const linkCache = new Map<string, { at: number; abs: string | null }>()
const PATH_RE = /(?<![\w/.~@-])((?:~|\.{1,2})?\/?(?:[\w.@+-]+\/)*[\w.@+-]*\.[A-Za-z0-9]{1,10})(?::(\d+)(?::(\d+))?)?/g

async function resolveCached(cwd: string, candidate: string) {
  const k = `${cwd}\0${candidate}`
  const hit = linkCache.get(k)
  if (hit && Date.now() - hit.at < 5000) return hit.abs
  const abs = await api.resolvePath(cwd, candidate).catch(() => null)
  if (linkCache.size > 400) linkCache.clear()
  linkCache.set(k, { at: Date.now(), abs })
  return abs
}

function openTerminalUri(uri: string) {
  const clean = uri.trim()
  if (!clean) return
  if (clean.startsWith("file://")) {
    try {
      const u = new URL(clean)
      let filePath = decodeURIComponent(u.pathname)
      let lineNo: number | undefined
      const hashLine = u.hash.match(/^#L?(\d+)/i)
      if (hashLine) lineNo = Number(hashLine[1])
      else {
        const suffixLine = filePath.match(/:(\d+)(?::\d+)?$/)
        if (suffixLine) {
          filePath = filePath.slice(0, -suffixLine[0].length)
          lineNo = Number(suffixLine[1])
        }
      }
      if (filePath) {
        openFileHandler(filePath, lineNo)
        return
      }
    } catch {}
  }
  if (/^https?:\/\//i.test(clean) || clean.startsWith("mailto:")) {
    void api.openExternal(clean)
  }
}

function fileLinks(term: Terminal, sessionId: string) {
  return {
    provideLinks(y: number, callback: (links: ILink[] | undefined) => void) {
      const line = term.buffer.active.getLine(y - 1)?.translateToString(true) ?? ""
      if (line.length > 500 || !line.includes(".")) return callback(undefined)
      const cwd = live.get(sessionId)?.session.cwd ?? get().sessions.find((s) => s.id === sessionId)?.cwd
      if (!cwd) return callback(undefined)
      const found = [...line.matchAll(PATH_RE)].filter((m) => !/^\d+(\.\d+)+$/.test(m[1]) && !m[1].startsWith("http"))
      if (found.length === 0) return callback(undefined)
      void Promise.all(
        found.map(async (m) => {
          const abs = await resolveCached(cwd, m[1])
          if (!abs) return null
          const start = m.index! + 1
          const lineNo = m[2] ? Number(m[2]) : undefined
          const link: ILink = {
            range: { start: { x: start, y }, end: { x: start + m[0].length - 1, y } },
            text: m[0],
            decorations: { underline: true, pointerCursor: true },
            activate: () => openFileHandler(abs, lineNo),
          }
          return link
        }),
      ).then((links) => {
        const ok = links.filter((l): l is ILink => l !== null)
        callback(ok.length ? ok : undefined)
      })
    },
  }
}

// ---------------------------------------------------------------- lifecycle

async function attach(session: Session, command: string | null) {
  wire()
  const repo = get().repo
  const repoRoot = repo?.root ?? session.cwd
  const repoName = repo?.name ?? basename(repoRoot)
  const prefs = get().prefs

  const pending: Uint8Array[] = []
  let sink: Terminal | null = null
  let ended = false
  const channel = new Channel<ArrayBuffer | string>()
  channel.onmessage = (msg) => {
    if (typeof msg === "string") {
      ended = true
      if (live.get(session.id)) removeSession(session.id)
      return
    }
    const bytes = new Uint8Array(msg)
    const entry = live.get(session.id)
    if (sink) {
      if (entry?.masking) {
        sink.write(bytes, () => scheduleReveal(entry, 32))
      } else {
        sink.write(bytes)
      }
    } else {
      pending.push(bytes)
    }
    noteActivity(session.id)
  }
  const initCols = lastKnownDims.cols
  const initRows = lastKnownDims.rows
  const ptyId = await api.termSpawn(session.cwd, command, session.title, initCols, initRows, channel)
  const el = document.createElement("div")
  el.className = "h-full w-full overflow-hidden"
  const term = new Terminal({
    cols: initCols,
    rows: initRows,
    fontFamily: 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace',
    fontSize: prefs.terminalFontSize,
    lineHeight: prefs.terminalLineHeight,
    cursorBlink: prefs.terminalCursorBlink,
    cursorStyle: prefs.terminalCursorStyle,
    scrollback: prefs.terminalScrollback,
    allowProposedApi: true,
    macOptionIsMeta: prefs.terminalMacOptionIsMeta,
    // Handle OSC 8 hyperlinks (emitted by AGY, Claude Code, Codex, gh, cargo, etc.)
    // instead of xterm's default `confirm() + window.open()` which WKWebView blocks.
    linkHandler: {
      allowNonHttpProtocols: true,
      activate(_e, uri) {
        openTerminalUri(uri)
      },
    },
    theme: themeFor(get().dark),
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.loadAddon(new WebLinksAddon((_e, uri) => openTerminalUri(uri)))
  const links = term.registerLinkProvider(fileLinks(term, session.id))
  term.open(el)
  const keyboard = attachKeyboardProtocol(term)

  // Work around xterm.js 6.0 (#6078) on macOS WKWebView:
  // Uppercase A-Z and Space bypass `_keyDown`'s `preventDefault()` and silently accumulate in
  // xterm's hidden textarea. When fast typing triggers a keyCode 229 / composition check,
  // `CompositionHelper` re-emits the entire stale textarea (turning skipped lowercase words
  // into gaps of spaces and duplicating uppercase text). Keep the textarea empty whenever idle.
  const ta = term.textarea
  let composing = false
  let compEndTimer: ReturnType<typeof setTimeout> | undefined
  if (ta) ta.setAttribute("autocomplete", "off")
  const clearTextareaIfIdle = () => {
    if (!composing && ta && ta.value) ta.value = ""
  }
  const onCompositionStart = () => {
    clearTimeout(compEndTimer)
    composing = true
  }
  const onCompositionEnd = () => {
    clearTimeout(compEndTimer)
    // Registered after `term.open(el)`, so this 0ms macrotask runs right after xterm's
    // `CompositionHelper._finalizeComposition` 0ms timer finishes reading the composed text.
    compEndTimer = setTimeout(() => {
      composing = false
      if (ta && ta.value) ta.value = ""
    }, 0)
  }
  // Parent capture phase runs before xterm's textarea capture listener, ensuring stale
  // non-IME text is never visible to `CompositionHelper._handleAnyTextareaChanges()`.
  const onCaptureKeyDown = (e: KeyboardEvent) => {
    if (!composing && !e.isComposing && ta && ta.value) ta.value = ""
  }
  const onTextareaInput = (e: Event) => {
    if (!composing && !(e as InputEvent).isComposing && ta && ta.value) ta.value = ""
  }
  const onTextareaBlur = () => {
    clearTimeout(compEndTimer)
    composing = false
  }
  if (ta) {
    ta.addEventListener("compositionstart", onCompositionStart)
    ta.addEventListener("compositionend", onCompositionEnd)
    ta.addEventListener("input", onTextareaInput)
    ta.addEventListener("blur", onTextareaBlur)
  }
  el.addEventListener("keydown", onCaptureKeyDown, true)

  // Serialize PTY writes strictly in FIFO order and coalesce bursts while an IPC call is in flight.
  // Rapid keystrokes firing concurrent Tauri `invoke` calls can overtake each other on
  // WKURLSchemeHandler and scramble fast typing (e.g. `FUCK ` -> `FUC K`).
  let writeBuf = ""
  let writeInFlight = false
  let writeDisposed = false
  const flushWrites = () => {
    if (writeDisposed || writeInFlight || !writeBuf) return
    const chunk = writeBuf
    writeBuf = ""
    writeInFlight = true
    void api
      .termWrite(ptyId, chunk)
      .catch(() => {})
      .finally(() => {
        writeInFlight = false
        if (!writeDisposed && writeBuf) flushWrites()
      })
  }
  const onData = term.onData((d) => {
    writeBuf += d
    flushWrites()
    clearTextareaIfIdle()
    queueMicrotask(clearTextareaIfIdle)
  })
  const onSel = term.onSelectionChange(() => {
    for (const fn of selectionListeners) fn()
  })
  const onFocus = () => set({ focusArea: "terminal" })
  // xterm.js 6.0's built-in handlePasteEvent omits e.preventDefault(), which lets WKWebView
  // also insert the pasted string into xterm's hidden textarea after term.paste() clears it.
  // Intercept in capture phase so the paste runs once, cleanly, with zero textarea residue.
  const onPaste = (e: ClipboardEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const text = e.clipboardData?.getData("text/plain")
    if (text) {
      term.paste(text)
    } else {
      void pasteClipboardIntoTerminal(session.id)
    }
    if (term.textarea) term.textarea.value = ""
  }
  const onMouseDown = (e: MouseEvent) => {
    set({ focusArea: "terminal" })
    if (e.button === 0 && e.target === el) {
      requestAnimationFrame(() => term.focus())
    }
  }
  el.addEventListener("focusin", onFocus)
  el.addEventListener("paste", onPaste, true)
  el.addEventListener("mousedown", onMouseDown)

  const entry: Live = {
    ptyId,
    term,
    fit,
    el,
    repoRoot,
    repoName,
    session,
    startedAt: Date.now(),
    lastCols: initCols,
    lastRows: initRows,
    dispose: () => {
      writeDisposed = true
      writeBuf = ""
      clearTimeout(compEndTimer)
      if (ta) {
        ta.removeEventListener("compositionstart", onCompositionStart)
        ta.removeEventListener("compositionend", onCompositionEnd)
        ta.removeEventListener("input", onTextareaInput)
        ta.removeEventListener("blur", onTextareaBlur)
      }
      el.removeEventListener("keydown", onCaptureKeyDown, true)
      el.removeEventListener("focusin", onFocus)
      el.removeEventListener("paste", onPaste, true)
      el.removeEventListener("mousedown", onMouseDown)
      links.dispose()
      keyboard.dispose()
      onData.dispose()
      onSel.dispose()
      clearTimeout(entry.revealTimer)
      clearTimeout(entry.safetyTimer)
      try {
        entry.gl?.dispose()
      } catch {}
      entry.gl = undefined
      term.dispose()
      el.remove()
    },
  }
  live.set(session.id, entry)
  spawnedAt.set(session.id, Date.now())
  setRuntime(session.id, { live: true, busy: false, unseen: false })
  sink = term
  for (const b of pending.splice(0)) term.write(b)
  if (ended) removeSession(session.id)
}

function titleFor(command: string) {
  const first = command.trim().split(/\s+/)[0]
  return first ? basename(first) : "shell"
}

/** Opens a new draft launcher tab right in the tab bar so picking a CLI or resuming a session is first-class. */
export function openLauncherTab(cwd?: string) {
  const targetCwd = cwd ?? get().active ?? get().repo?.root ?? ""
  const existingDraft = get().sessions.find((s) => s.draft && (!cwd || s.cwd === targetCwd))
  if (existingDraft) {
    set({ activeSession: existingDraft.id, terminalOpen: true })
    return existingDraft.id
  }
  const session: Session = {
    id: uid(),
    title: "New tab",
    command: "",
    cwd: targetCwd,
    draft: true,
  }
  set((s) => ({ sessions: [...s.sessions, session], activeSession: session.id, terminalOpen: true }))
  return session.id
}

type LaunchSessionOpts = {
  cwd: string
  command?: string
  title?: string
  agentId?: string
  sessionId?: string
  isResume?: boolean
}

function prepareSession(id: string, opts: LaunchSessionOpts): { session: Session; command: string } {
  const cli = getCli(opts.agentId)
  let sessionId = opts.sessionId?.trim() || undefined
  // Pre-generate a UUID for fresh sessions on CLIs that accept one (e.g. Claude `--session-id`) so they can always be resumed.
  if (!opts.isResume && !sessionId && cli?.newWithIdCommand) {
    sessionId = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : undefined
  }
  const command =
    opts.command !== undefined
      ? opts.command.trim()
      : cli
        ? buildCliCommand(cli, { sessionId, isResume: opts.isResume })
        : ""
  const title = opts.title?.trim() || (cli ? cli.name.replace(" Code", "") : titleFor(command))
  return {
    command,
    session: {
      id,
      title,
      command,
      cwd: opts.cwd,
      agentId: cli?.id ?? opts.agentId,
      sessionId,
      draft: false,
    },
  }
}

/** Converts an existing draft launcher tab into a live running PTY session. */
export async function launchInTab(tabId: string, opts: LaunchSessionOpts) {
  const { session: updated, command } = prepareSession(tabId, opts)
  set((s) => ({
    sessions: s.sessions.map((x) => (x.id === tabId ? updated : x)),
    activeSession: tabId,
    terminalOpen: true,
  }))
  persist()
  try {
    await attach(updated, command || null)
  } catch (e) {
    setRuntime(tabId, { live: false })
    throw e
  }
  return tabId
}

/** Opens a new tab in `cwd`, running `command` or launching/resuming an agent session. */
export async function newSession(opts: LaunchSessionOpts) {
  const { session, command } = prepareSession(uid(), opts)
  set((s) => ({ sessions: [...s.sessions, session], activeSession: session.id, terminalOpen: true }))
  persist()
  try {
    await attach(session, command || null)
  } catch (e) {
    setRuntime(session.id, { live: false })
    throw e
  }
  return session.id
}

/** Runs a sleeping tab again, using its linked agent resume command by default (or an edited command). */
export async function wakeSession(id: string, command?: string) {
  const session = get().sessions.find((s) => s.id === id)
  if (!session || live.has(id)) return
  const cli = getCli(session.agentId)
  const fallbackCmd =
    cli && (session.sessionId || cli.continueCommand)
      ? buildCliCommand(cli, { sessionId: session.sessionId, isResume: true })
      : session.command
  const cmd = command !== undefined ? command : fallbackCmd
  if (cmd !== session.command) {
    set((s) => ({ sessions: s.sessions.map((x) => (x.id === id ? { ...x, command: cmd.trim() } : x)) }))
    persist()
  }
  await attach({ ...session, command: cmd }, cmd.trim() || null)
}

/** Forks an existing or past agent session into a fresh tab (native --fork-session / codex fork, or context handoff for AGY). */
export async function forkSession(opts: {
  sourceCwd: string
  targetCwd?: string
  agentId?: string
  sessionId?: string
  title?: string
  command?: string
  fg?: string
  draftTabId?: string
}) {
  const cli = inferCli({ agentId: opts.agentId, command: opts.command, fg: opts.fg })
  const destCwd = opts.targetCwd ?? opts.sourceCwd
  if (!cli) {
    toast("select an agent CLI tab (Claude, Codex, or AGY) to fork")
    return null
  }

  let sid = opts.sessionId?.trim() || undefined
  if (!sid && cli.discover && cli.discover !== "none") {
    try {
      const discovered = await api.discoverAgentSessions([opts.sourceCwd])
      sid = discovered.find((d) => d.agent === cli.discover)?.sessionId
    } catch {}
  }

  const baseTitle = opts.title?.replace(/\s*\(fork\)$/, "") || cli.name.replace(" Code", "")
  const forkTitle = baseTitle.includes("fork") ? baseTitle : `${baseTitle} (fork)`

  const nativeCmd = buildForkCommand(cli, sid)
  let command: string
  if (nativeCmd) {
    command = nativeCmd
  } else if (cli.id === "agy" || cli.discover === "agy") {
    // AGY doesn't have a native --fork CLI flag yet: launch an interactive handoff session with any notes from this session.
    const relatedNotes = get()
      .notes.filter((n) => (sid && n.source?.sessionId === sid) || n.source?.title === opts.title)
      .slice(0, 5)
    const noteBlock = relatedNotes.length
      ? `\n\nSaved notes from the parent session:\n${relatedNotes
          .map((n) => `- ${n.comment ? `${n.comment}: ` : ""}${n.text.slice(0, 240)}`)
          .join("\n")}`
      : ""
    const handoff = `Continuing a forked exploration from ${opts.title || "previous session"}${sid ? ` (session ${sid})` : ""} in ${destCwd}.${noteBlock}\n\nWait for my next instruction.`
    command = `${cli.command} --prompt-interactive ${shellQuote(handoff)}`
  } else {
    command = cli.command
  }

  if (opts.draftTabId) {
    return launchInTab(opts.draftTabId, {
      cwd: destCwd,
      command,
      title: forkTitle,
      agentId: cli.id,
    })
  }
  return newSession({
    cwd: destCwd,
    command,
    title: forkTitle,
    agentId: cli.id,
  })
}

/** Links or updates the agent CLI & session ID for a tab so future resumes use it. */
export function linkSession(id: string, agentId: string | undefined, sessionId: string) {
  const cleanId = sessionId.trim() || undefined
  const cleanAgent = agentId || undefined
  const cli = getCli(cleanAgent)
  const resumeCmd = cli && cleanId ? buildCliCommand(cli, { sessionId: cleanId, isResume: true }) : undefined
  const l = live.get(id)
  if (l) {
    l.session = {
      ...l.session,
      agentId: cleanAgent,
      sessionId: cleanId,
      command: resumeCmd ?? l.session.command,
    }
  }
  set((s) => ({
    sessions: s.sessions.map((x) =>
      x.id === id
        ? { ...x, agentId: cleanAgent, sessionId: cleanId, command: resumeCmd ?? x.command }
        : x,
    ),
  }))
  persist()
  syncLiveList()
}

export function activateSession(id: string) {
  set({ activeSession: id })
  setRuntime(id, { unseen: false, busy: false })
  const root = get().repo?.root
  if (root) storage.set(`metaxy:activeSession:${root}`, id)
  const l = live.get(id)
  if (l && l.el.isConnected) {
    set({ focusArea: "terminal" })
    requestAnimationFrame(() => l.term.focus())
  }
}

export function cycleSession(dir: 1 | -1) {
  const { sessions, activeSession } = get()
  if (sessions.length === 0) return
  const i = sessions.findIndex((s) => s.id === activeSession)
  activateSession(sessions[(i + dir + sessions.length) % sessions.length].id)
}

export function renameSession(id: string, title: string) {
  const clean = title.trim()
  if (!clean) return
  const l = live.get(id)
  if (l) {
    l.session = { ...l.session, title: clean }
    void api.termSetTitle(l.ptyId, clean)
  }
  set((s) => ({ sessions: s.sessions.map((x) => (x.id === id ? { ...x, title: clean } : x)) }))
  persist()
  syncLiveList()
}

/** Reads the last `maxLines` cleanly rendered lines from a live tab's xterm.js buffer (for `mxy read`). */
export function readSessionScreen(ptyId: string, maxLines: number): string | null {
  for (const l of live.values()) {
    if (l.ptyId !== ptyId) continue
    const buf = l.term.buffer.active
    const want = Math.max(1, maxLines)
    // Scan only the tail window of the buffer (stepping back to an unwrapped boundary) so 25k-line scrollbacks read in O(maxLines).
    let startY = Math.max(0, buf.length - l.term.rows - want * 6)
    while (startY > 0 && buf.getLine(startY)?.isWrapped) startY--

    const joined: string[] = []
    for (let y = startY; y < buf.length; y++) {
      const line = buf.getLine(y)
      if (!line) continue
      const text = line.translateToString(true)
      if (line.isWrapped && joined.length > 0) {
        joined[joined.length - 1] += text
      } else {
        joined.push(text)
      }
    }
    let end = joined.length
    while (end > 0 && joined[end - 1].trim() === "") end--
    const start = Math.max(0, end - want)
    return joined.slice(start, end).join("\n")
  }
  return null
}

function teardownLive(id: string) {
  const l = live.get(id)
  if (l) {
    live.delete(id)
    void api.termKill(l.ptyId)
    l.dispose()
  }
  clearTimeout(quietTimers.get(id))
  quietTimers.delete(id)
  spawnedAt.delete(id)
}

function removeSession(id: string) {
  const repoRoot = live.get(id)?.repoRoot ?? get().repo?.root
  teardownLive(id)

  if (repoRoot && repoRoot === get().repo?.root) {
    set((s) => {
      const idx = s.sessions.findIndex((x) => x.id === id)
      const sessions = s.sessions.filter((x) => x.id !== id)
      const runtime = { ...s.runtime }
      delete runtime[id]
      const activeSession =
        s.activeSession === id ? (sessions[Math.min(idx, sessions.length - 1)]?.id ?? null) : s.activeSession
      return { sessions, runtime, activeSession }
    })
    persist()
  } else if (repoRoot) {
    // Update stored tab list for a background repo when a background shell exits or is killed from Home.
    const saved = storage.get<Session[]>(key(repoRoot), [])
    if (Array.isArray(saved)) {
      persistFor(
        repoRoot,
        saved.filter((s) => s.id !== id),
      )
    }
    const stillHasLive = [...live.values()].some((x) => x.repoRoot === repoRoot)
    if (!stillHasLive) clearRepoTimer(repoRoot)
  }
  syncLiveList()
}

export function closeSession(id: string) {
  removeSession(id)
}

/** Confirms before closing a tab with a running foreground process (respects `confirmCloseRunning` + offers "Don't ask again"). */
export async function confirmCloseSession(id: string) {
  const { sessions, runtime, prefs } = get()
  const s = sessions.find((x) => x.id === id)
  if (!s || s.draft) {
    closeSession(id)
    return
  }
  const fg = runtime[id]?.fg
  if (prefs.confirmCloseRunning && fg) {
    const res = await api.confirmWithSuppress({
      title: "Close tab",
      message: `${fg} is still running in ${s.title}. Close it anyway?`,
      okLabel: "Close",
      cancelLabel: "Cancel",
      suppressLabel: "Don't ask again",
    })
    if (!res.confirmed) return
    if (res.suppress) updatePrefs({ confirmCloseRunning: false })
  }
  closeSession(id)
}

/** Kills all live terminals belonging to a specific repo. */
function killRepoSessions(repoRoot: string) {
  clearRepoTimer(repoRoot)
  const ids = [...live.entries()].filter(([, l]) => l.repoRoot === repoRoot).map(([id]) => id)
  for (const id of ids) teardownLive(id)
  if (get().repo?.root === repoRoot) {
    set((s) => {
      const runtime = { ...s.runtime }
      for (const id of ids) runtime[id] = { live: false }
      return { runtime }
    })
  }
  syncLiveList()
}

export function moveSession(id: string, toIndex: number) {
  set((s) => {
    const list = [...s.sessions]
    const from = list.findIndex((x) => x.id === id)
    if (from < 0) return {}
    const [item] = list.splice(from, 1)
    list.splice(Math.max(0, Math.min(toIndex, list.length)), 0, item)
    return { sessions: list }
  })
  persist()
}

/** Ends every running process across the entire app (on app exit or explicit Kill All). */
export function killAll() {
  clearAllRepoTimers()
  for (const id of [...live.keys()]) teardownLive(id)
  for (const t of quietTimers.values()) clearTimeout(t)
  quietTimers.clear()
  spawnedAt.clear()
  syncLiveList()
}

/** Kills all terminals in the active repo and closes their tabs. */
export function killAllSessions() {
  const root = get().repo?.root
  if (!root) {
    killAll()
    return
  }
  const ids = [...live.entries()].filter(([, l]) => l.repoRoot === root).map(([id]) => id)
  for (const id of ids) teardownLive(id)
  set({ sessions: [], activeSession: null, runtime: {} })
  persist()
  syncLiveList()
}

export function liveTerminal(id: string | null) {
  return id ? live.get(id)?.term : undefined
}

export function setTerminalTheme(dark: boolean) {
  const theme = themeFor(dark)
  for (const l of live.values()) l.term.options.theme = theme
}

function revealTerminal(l: Live) {
  clearTimeout(l.revealTimer)
  clearTimeout(l.safetyTimer)
  l.revealTimer = undefined
  l.safetyTimer = undefined
  if (!l.masking) return
  l.masking = false
  l.el.style.transition = "opacity 85ms ease-out"
  l.el.style.opacity = "1"
}

function scheduleReveal(l: Live, delayMs: number) {
  clearTimeout(l.revealTimer)
  l.revealTimer = setTimeout(() => revealTerminal(l), delayMs)
}

function syncFitAndResize(l: Live): boolean {
  const proposed = l.fit.proposeDimensions()
  if (!proposed || proposed.cols < 20 || proposed.rows < 4) return false
  if (proposed.cols === l.lastCols && proposed.rows === l.lastRows && l.term.cols === proposed.cols && l.term.rows === proposed.rows) {
    return true
  }

  // When a full-screen/inline TUI (AGY, Claude Code, Codex, vim, etc.) is running, mask the
  // transient xterm reflow + SIGWINCH clear-and-redraw flash until the TUI's fresh frame lands.
  if (l.fg && l.el.isConnected) {
    l.masking = true
    l.el.style.transition = "none"
    l.el.style.opacity = "0"
    clearTimeout(l.revealTimer)
    clearTimeout(l.safetyTimer)
    l.safetyTimer = setTimeout(() => revealTerminal(l), 180)
  }

  l.term.resize(proposed.cols, proposed.rows)
  l.term.refresh(0, proposed.rows - 1)
  l.lastCols = proposed.cols
  l.lastRows = proposed.rows
  lastKnownDims = { cols: proposed.cols, rows: proposed.rows }
  void api.termResize(l.ptyId, proposed.cols, proposed.rows)
  return true
}

export function applyTerminalPrefs(prefs: Prefs) {
  for (const l of live.values()) {
    l.term.options.fontSize = prefs.terminalFontSize
    l.term.options.lineHeight = prefs.terminalLineHeight
    l.term.options.cursorBlink = prefs.terminalCursorBlink
    l.term.options.cursorStyle = prefs.terminalCursorStyle
    l.term.options.scrollback = prefs.terminalScrollback
    l.term.options.macOptionIsMeta = prefs.terminalMacOptionIsMeta
    if (l.el.isConnected && l.el.clientWidth >= 40 && l.el.clientHeight >= 20) {
      try {
        syncFitAndResize(l)
      } catch {}
    }
  }
  const activeRoot = get().repo?.root
  if (activeRoot) scheduleOtherReposExpiry(activeRoot)
}

/** Puts a session's terminal into `host`, mounts WebGL only while visible, and settle-debounces resize to prevent TUI SIGWINCH jitter. */
export function mountSession(id: string, host: HTMLElement, focus: boolean): () => void {
  const l = live.get(id)
  if (!l) return () => {}
  host.replaceChildren(l.el)

  // Attach WebGL only while mounted/visible so background tabs never exhaust WKWebView's WebGL context limit.
  // `preserveDrawingBuffer: true` prevents blank GPU frame flashes while dragging/resizing.
  if (!l.gl) {
    try {
      const gl = new WebglAddon(true)
      gl.onContextLoss(() => {
        try {
          gl.dispose()
        } catch {}
        if (l.gl === gl) l.gl = undefined
      })
      l.term.loadAddon(gl)
      l.gl = gl
    } catch {
      // gracefully falls back to DOM renderer
    }
  }

  let disposed = false
  let fitted = false
  let focusTimer: ReturnType<typeof setTimeout> | undefined
  let settleFitTimer: ReturnType<typeof setTimeout> | undefined
  let lastW = 0
  let lastH = 0

  const doFit = () => {
    if (disposed || host.clientWidth < 40 || host.clientHeight < 20) return
    if (syncFitAndResize(l)) {
      fitted = true
      lastW = host.clientWidth
      lastH = host.clientHeight
    }
  }

  if (focus) set({ focusArea: "terminal" })
  requestAnimationFrame(() => {
    if (disposed) return
    doFit()
    // Re-check once after WebGL glyph atlas / font metrics settle (important when term.open ran while detached).
    settleFitTimer = setTimeout(() => {
      if (!disposed) doFit()
    }, 90)
    if (focus) {
      l.term.focus()
      // Retry once after unmount/layout transitions (e.g. SessionLauncher -> new plain shell)
      // in case focus transiently dropped to document.body.
      focusTimer = setTimeout(() => {
        if (disposed || !l.el.isConnected) return
        if (!document.activeElement || document.activeElement === document.body) {
          l.term.focus()
        }
      }, 45)
    }
  })
  void document.fonts?.ready.then(() => {
    if (!disposed) doFit()
  })

  let timer: ReturnType<typeof setTimeout> | undefined
  const scheduleFit = (delayMs: number) => {
    clearTimeout(timer)
    timer = setTimeout(() => requestAnimationFrame(doFit), delayMs)
  }

  const ro = new ResizeObserver(() => {
    const w = host.clientWidth
    const h = host.clientHeight
    if (fitted && w === lastW && h === lastH) return
    lastW = w
    lastH = h
    // Wait for window/divider drags and sidebar animations to settle so TUIs receive one clean SIGWINCH instead of redrawing every frame.
    scheduleFit(170)
  })
  ro.observe(host)

  const onLayoutSettled = () => {
    clearTimeout(timer)
    lastW = host.clientWidth
    lastH = host.clientHeight
    requestAnimationFrame(doFit)
  }
  window.addEventListener("metaxy:layout-settled", onLayoutSettled)

  return () => {
    disposed = true
    clearTimeout(focusTimer)
    clearTimeout(settleFitTimer)
    clearTimeout(timer)
    ro.disconnect()
    window.removeEventListener("metaxy:layout-settled", onLayoutSettled)
    revealTerminal(l)
    if (l.gl) {
      try {
        l.gl.dispose()
      } catch {}
      l.gl = undefined
    }
  }
}

/** Types text into a session as a paste (bracketed, so multi-line text isn't run line by line). */
export function pasteInto(id: string, text: string) {
  const term = live.get(id)?.term
  if (!term) return false
  term.paste(text)
  if (term.textarea) term.textarea.value = ""
  set({ focusArea: "terminal" })
  term.focus()
  return true
}
