import { indentWithTab, selectAll as selectAllCmd } from "@codemirror/commands"
import { LanguageDescription, indentUnit } from "@codemirror/language"
import { languages as builtinLanguages } from "@codemirror/language-data"
import { openSearchPanel } from "@codemirror/search"

const extraLanguages: LanguageDescription[] = [
  LanguageDescription.of({
    name: "Astro",
    alias: ["astro"],
    extensions: ["astro"],
    load: () => import("@fazelstudio/codemirror-lang-astro").then((m) => m.astro()),
  }),
  LanguageDescription.of({
    name: "Calx",
    alias: ["calx"],
    extensions: ["calx"],
    load: () => import("./calx").then((m) => m.calx()),
  }),
  LanguageDescription.of({
    name: "GDScript",
    alias: ["gdscript", "gd"],
    extensions: ["gd"],
    load: () => import("./godot").then((m) => m.gdscript()),
  }),
  LanguageDescription.of({
    name: "GDShader",
    alias: ["gdshader", "glsl", "shader"],
    extensions: ["gdshader", "gdshaderinc", "glsl", "vert", "frag", "comp", "geom", "tesc", "tese"],
    load: () => import("./godot").then((m) => m.gdshader()),
  }),
  LanguageDescription.of({
    name: "Godot Resource",
    alias: ["godot", "tscn", "tres"],
    extensions: ["tscn", "tres", "godot", "import", "gdextension", "escn", "uid"],
    load: () => import("./godot").then((m) => m.godotResource()),
  }),
  LanguageDescription.of({
    name: "MDX",
    alias: ["mdx"],
    extensions: ["mdx"],
    load: () => import("@codemirror/lang-markdown").then((m) => m.markdown({ codeLanguages: languages })),
  }),
]

export const languages: LanguageDescription[] = [...extraLanguages, ...builtinLanguages]
import { getChunks, goToNextChunk, goToPreviousChunk, unifiedMergeView } from "@codemirror/merge"
import { Annotation, Compartment, EditorSelection, EditorState, type Extension, type TransactionSpec } from "@codemirror/state"
import { EditorView, keymap, type ViewUpdate } from "@codemirror/view"
import { basicSetup } from "codemirror"
import { isBinaryMediaFile, isHtmlFile, isMarkdownFile } from "@/components/FileIcon"
import { api } from "@/lib/api"
import type { Prefs } from "@/lib/settings"
import { basename } from "@/lib/utils"
import { get, set, toast, worktreeFor, type DiffView } from "@/store"
import { conflictCount, conflictField } from "./conflicts"
import { editorTheme } from "./theme"

/** Marks edits that came from disk so they don't trigger a save back. */
const fromDisk = Annotation.define<boolean>()
const language = new Compartment()
const diff = new Compartment()
const wrapComp = new Compartment()
const tabSizeComp = new Compartment()
const styleComp = new Compartment()

function fontStyleExt(prefs: Prefs) {
  return EditorView.theme({
    "&": { fontSize: `${prefs.editorFontSize}px` },
    ".cm-scroller": { lineHeight: String(prefs.editorLineHeight) },
  })
}

function tabExt(size: number) {
  return [EditorState.tabSize.of(size), indentUnit.of(" ".repeat(size))]
}

function patch(record: Record<string, boolean>, key: string, value: boolean) {
  if (Boolean(record[key]) === value) return record
  const next = { ...record }
  if (value) next[key] = true
  else delete next[key]
  return next
}

/** The smallest single replacement that turns `a` into `b` (keeps cursors stable). */
function minimalChange(a: string, b: string) {
  let start = 0
  const max = Math.min(a.length, b.length)
  while (start < max && a.charCodeAt(start) === b.charCodeAt(start)) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a.charCodeAt(endA - 1) === b.charCodeAt(endB - 1)) {
    endA--
    endB--
  }
  return { from: start, to: endA, insert: b.slice(start, endB) }
}

class Controller {
  private view: EditorView | null = null
  private states = new Map<string, EditorState>()
  private scroll = new Map<string, number>()
  private disk = new Map<string, string>()
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private current: string | null = null

  attach(host: HTMLElement) {
    this.view = new EditorView({ parent: host, state: EditorState.create({ extensions: [editorTheme, EditorView.editable.of(false)] }) })
    this.view.contentDOM.addEventListener("focus", () => set({ focusArea: "editor" }))
    if (this.current && this.states.has(this.current)) this.view.setState(this.states.get(this.current)!)
  }

  detach() {
    if (this.view && this.current) this.states.set(this.current, this.view.state)
    this.view?.destroy()
    this.view = null
  }

  private stateOf(path: string) {
    return path === this.current && this.view ? this.view.state : this.states.get(path)
  }

  private apply(path: string, spec: TransactionSpec) {
    if (path === this.current && this.view) {
      this.view.dispatch(spec)
      this.states.set(path, this.view.state)
    } else {
      const st = this.states.get(path)
      if (st) this.states.set(path, st.update(spec).state)
    }
  }

  private create(path: string, text: string): EditorState {
    const prefs = get().prefs
    const extensions: Extension[] = [
      basicSetup,
      keymap.of([indentWithTab]),
      editorTheme,
      styleComp.of(fontStyleExt(prefs)),
      wrapComp.of(prefs.editorWordWrap ? EditorView.lineWrapping : []),
      tabSizeComp.of(tabExt(prefs.editorTabSize)),
      language.of([]),
      diff.of([]),
      conflictField,
      EditorView.updateListener.of((u) => this.onUpdate(path, u)),
    ]
    return EditorState.create({ doc: text, extensions })
  }

  applyPrefs(prefs: Prefs) {
    const effects = [
      styleComp.reconfigure(fontStyleExt(prefs)),
      wrapComp.reconfigure(prefs.editorWordWrap ? EditorView.lineWrapping : []),
      tabSizeComp.reconfigure(tabExt(prefs.editorTabSize)),
    ]
    for (const path of this.states.keys()) {
      this.apply(path, { effects })
    }
    if (this.current && this.view && !this.states.has(this.current)) {
      this.view.dispatch({ effects })
    }
  }

  private async loadLanguage(path: string) {
    const desc = LanguageDescription.matchFilename(languages, basename(path))
    if (!desc) return
    try {
      const support = await desc.load()
      if (this.stateOf(path)) this.apply(path, { effects: language.reconfigure(support) })
    } catch {}
  }

  private onUpdate(path: string, u: ViewUpdate) {
    if (!u.docChanged) return
    const st = get()
    const w = worktreeFor(path, st.worktrees)
    const isConflicted = !!w && !!st.statuses[w.path]?.files.some((f) => f.conflict && `${w.path}/${f.path}` === path)
    if (st.diffs[path] || isMarkdownFile(path) || isHtmlFile(path) || isConflicted) {
      set((s) => ({ editTick: s.editTick + 1 }))
    }
    if (u.transactions.every((t) => t.annotation(fromDisk))) return
    set((s) => ({ dirty: patch(s.dirty, path, true) }))
    clearTimeout(this.timers.get(path))
    const delay = st.prefs.editorAutoSaveMs
    if (delay > 0) {
      this.timers.set(path, setTimeout(() => void this.save(path), delay))
    }
  }

  async open(path: string, line?: number) {
    if (isBinaryMediaFile(path)) {
      set((s) => {
        const fileErrors = { ...s.fileErrors }
        delete fileErrors[path]
        return {
          files: s.files.includes(path) ? s.files : [...s.files, path],
          current: path,
          editorOpen: true,
          commitPreview: null,
          fileErrors,
        }
      })
      this.show(path)
      return
    }
    if (!this.states.has(path) && path !== this.current) {
      try {
        const text = await api.readText(path)
        this.disk.set(path, text)
        this.states.set(path, this.create(path, text))
        void this.loadLanguage(path)
        set((s) => {
          const fileErrors = { ...s.fileErrors }
          delete fileErrors[path]
          return { fileErrors }
        })
      } catch (e) {
        set((s) => ({ fileErrors: { ...s.fileErrors, [path]: String(e) } }))
      }
    }
    set((s) => ({ files: s.files.includes(path) ? s.files : [...s.files, path], current: path, editorOpen: true, commitPreview: null }))
    this.show(path)
    if (line) this.gotoLine(line)
  }

  /** Puts a file's state into the view. */
  show(path: string) {
    if (!this.view) {
      this.current = path
      return
    }
    if (this.current === path && this.states.has(path)) {
      return
    }
    if (this.current && this.current !== path && this.states.has(this.current)) {
      this.states.set(this.current, this.view.state)
      this.scroll.set(this.current, this.view.scrollDOM.scrollTop)
    }
    this.current = path
    const st = this.states.get(path)
    if (st) {
      this.view.setState(st)
      const top = this.scroll.get(path)
      if (top !== undefined) requestAnimationFrame(() => this.view && (this.view.scrollDOM.scrollTop = top))
    } else {
      this.view.setState(EditorState.create({ extensions: [editorTheme, EditorView.editable.of(false)] }))
    }
  }

  async save(path: string) {
    clearTimeout(this.timers.get(path))
    this.timers.delete(path)
    const st = this.stateOf(path)
    if (!st) return
    const text = st.doc.toString()
    if (text !== this.disk.get(path)) {
      this.disk.set(path, text)
      try {
        await api.writeText(path, text)
      } catch (e) {
        toast(`couldn't save ${basename(path)}: ${e}`, { error: true })
        return
      }
    }
    set((s) => ({ dirty: patch(s.dirty, path, false), diskChanged: patch(s.diskChanged, path, false) }))
  }

  async flush() {
    await Promise.all([...this.timers.keys()].map((p) => this.save(p)))
  }

  /** A file changed on disk (an agent, a formatter, git…). */
  async external(path: string) {
    const st = this.stateOf(path)
    if (!st) return
    let text: string
    try {
      text = await api.readText(path)
    } catch {
      return // deleted or unreadable: keep the buffer so nothing is lost
    }
    const known = this.disk.get(path)
    if (text === known) return
    const cur = this.stateOf(path)
    if (!cur) return
    const buffer = cur.doc.toString()
    if (buffer === text) {
      this.disk.set(path, text)
      return
    }
    if (buffer === known || !get().dirty[path]) {
      this.disk.set(path, text)
      this.apply(path, { changes: minimalChange(buffer, text), annotations: [fromDisk.of(true)] })
      set((s) => ({ dirty: patch(s.dirty, path, false) }))
      return
    }
    // You have unsaved edits and the file changed underneath them.
    this.disk.set(path, text)
    set((s) => ({ diskChanged: patch(s.diskChanged, path, true) }))
  }

  async reloadFromDisk(path: string) {
    const text = await api.readText(path)
    this.disk.set(path, text)
    const st = this.stateOf(path)
    if (st) this.apply(path, { changes: minimalChange(st.doc.toString(), text), annotations: [fromDisk.of(true)] })
    clearTimeout(this.timers.get(path))
    this.timers.delete(path)
    set((s) => ({ dirty: patch(s.dirty, path, false), diskChanged: patch(s.diskChanged, path, false) }))
  }

  async keepMine(path: string) {
    this.disk.set(path, "\0") // force a write
    await this.save(path)
  }

  async close(path: string) {
    await this.save(path)
    this.states.delete(path)
    this.disk.delete(path)
    this.scroll.delete(path)
    const { files, current } = get()
    const idx = files.indexOf(path)
    const rest = files.filter((f) => f !== path)
    const next = current === path ? (rest[Math.min(idx, rest.length - 1)] ?? null) : current
    set((s) => {
      const diffs = { ...s.diffs }
      delete diffs[path]
      const previewOverrides = { ...s.previewOverrides }
      delete previewOverrides[path]
      const fileErrors = { ...s.fileErrors }
      delete fileErrors[path]
      return { files: rest, current: next, diffs, previewOverrides, fileErrors, editorOpen: rest.length > 0 ? s.editorOpen : false }
    })
    if (this.current === path) this.current = null
    if (next) this.show(next)
  }

  async closeAll() {
    await this.flush()
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
    this.states.clear()
    this.disk.clear()
    this.scroll.clear()
    this.current = null
    this.view?.setState(EditorState.create({ extensions: [editorTheme] }))
    set({ files: [], current: null, dirty: {}, diskChanged: {}, diffs: {}, previewOverrides: {}, fileErrors: {}, commitPreview: null })
  }

  /** Follows a rename or move so open buffers, media tabs, disk snapshots, scroll, and autosave timers keep working cleanly. */
  renamed(from: string, to: string) {
    const remapPath = (p: string) => (p === from || p.startsWith(from + "/") ? to + p.slice(from.length) : null)
    const allTracked = new Set<string>([...this.states.keys(), ...get().files])
    const remapped = new Map<string, string>()

    for (const path of allTracked) {
      const dest = remapPath(path)
      if (!dest) continue
      remapped.set(path, dest)
      if (this.states.has(path)) {
        this.states.set(dest, this.states.get(path)!)
        this.states.delete(path)
      }
      if (this.disk.has(path)) {
        this.disk.set(dest, this.disk.get(path)!)
        this.disk.delete(path)
      }
      if (this.scroll.has(path)) {
        this.scroll.set(dest, this.scroll.get(path)!)
        this.scroll.delete(path)
      }
      const pendingTimer = this.timers.get(path)
      if (pendingTimer) {
        clearTimeout(pendingTimer)
        this.timers.delete(path)
        const delay = get().prefs.editorAutoSaveMs
        if (delay > 0) this.timers.set(dest, setTimeout(() => void this.save(dest), delay))
      }
      if (this.current === path) this.current = dest
    }

    if (remapped.size === 0) return

    set((s) => {
      const remapRecord = <V,>(rec: Record<string, V>) => {
        let changed = false
        const next: Record<string, V> = {}
        for (const [k, v] of Object.entries(rec)) {
          const dest = remapped.get(k)
          if (dest) {
            next[dest] = v
            changed = true
          } else {
            next[k] = v
          }
        }
        return changed ? next : rec
      }
      return {
        files: s.files.map((f) => remapped.get(f) ?? f),
        current: s.current ? (remapped.get(s.current) ?? s.current) : null,
        dirty: remapRecord(s.dirty),
        diskChanged: remapRecord(s.diskChanged),
        diffs: remapRecord(s.diffs),
        previewOverrides: remapRecord(s.previewOverrides),
        fileErrors: remapRecord(s.fileErrors),
      }
    })
  }

  gotoLine(line: number) {
    const view = this.view
    if (!view) return
    const n = Math.max(1, Math.min(line, view.state.doc.lines))
    const pos = view.state.doc.line(n).from
    view.dispatch({ selection: EditorSelection.cursor(pos), effects: EditorView.scrollIntoView(pos, { y: "center" }) })
    view.focus()
  }

  hasFocus(): boolean {
    return !!this.view?.hasFocus
  }

  isVisible(): boolean {
    if (!this.view || !this.view.dom.isConnected || this.view.dom.offsetParent === null) return false
    return getComputedStyle(this.view.dom).visibility !== "hidden"
  }

  selectedText(): string {
    const view = this.view
    if (!view) return ""
    const parts: string[] = []
    for (const r of view.state.selection.ranges) {
      if (!r.empty) parts.push(view.state.sliceDoc(r.from, r.to))
    }
    return parts.join("\n")
  }

  cutSelection(): string {
    const view = this.view
    if (!view || view.state.readOnly) return ""
    const text = this.selectedText()
    if (!text) return ""
    view.dispatch(view.state.replaceSelection(""), { scrollIntoView: true, userEvent: "delete.cut" })
    return text
  }

  pasteText(text: string): boolean {
    const view = this.view
    if (!view || !text || view.state.readOnly) return false
    view.dispatch(view.state.replaceSelection(text), { scrollIntoView: true, userEvent: "input.paste" })
    view.focus()
    return true
  }

  selectAll(): boolean {
    const view = this.view
    if (!view) return false
    return selectAllCmd(view)
  }

  selection(): { text: string; line: number } | null {
    const view = this.view
    if (!view) return null
    const sel = view.state.selection.main
    if (sel.empty) return null
    return { text: view.state.sliceDoc(sel.from, sel.to), line: view.state.doc.lineAt(sel.from).number }
  }

  /** Shows the file as a diff against `original`, still editable. */
  setDiff(path: string, original: string | null, view?: DiffView) {
    const ext =
      original === null
        ? []
        : unifiedMergeView({
            original,
            mergeControls: false,
            gutter: true,
            highlightChanges: true,
            syntaxHighlightDeletions: true,
            collapseUnchanged: { margin: 4, minSize: 10 },
          })
    this.apply(path, { effects: diff.reconfigure(ext) })
    set((s) => {
      const diffs = { ...s.diffs }
      if (view && original !== null) diffs[path] = view
      else delete diffs[path]
      return { diffs }
    })
  }

  chunkCount(path: string) {
    const st = this.stateOf(path)
    return st ? (getChunks(st)?.chunks.length ?? 0) : 0
  }

  conflicts(path: string) {
    const st = this.stateOf(path)
    return st ? conflictCount(st) : 0
  }

  nextChunk() {
    if (this.view) goToNextChunk(this.view)
  }

  prevChunk() {
    if (this.view) goToPreviousChunk(this.view)
  }

  find() {
    if (!this.view) return
    this.view.focus()
    openSearchPanel(this.view)
  }

  isOpen(path: string) {
    return this.states.has(path) || this.current === path
  }

  getText(path: string): string {
    return this.stateOf(path)?.doc.toString() ?? this.disk.get(path) ?? ""
  }

  toggleMarkdownCheckbox(path: string, index: number) {
    const st = this.stateOf(path)
    if (!st) return
    const doc = st.doc.toString()
    const re = /^([ \t]*(?:[-*+]|\d+[.)])[ \t]+\[)([ xX])(\])/gm
    let i = 0
    let match: RegExpExecArray | null
    while ((match = re.exec(doc)) !== null) {
      if (i === index) {
        const from = match.index + match[1].length
        const to = from + 1
        const next = match[2] === " " ? "x" : " "
        this.apply(path, { changes: { from, to, insert: next } })
        return
      }
      i++
    }
  }
}

export const editor = new Controller()
