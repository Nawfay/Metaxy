import { editor } from "@/editor/controller"
import { api } from "@/lib/api"
import { shellQuote } from "@/lib/clis"
import { get } from "@/store"
import { getTerminalSelection, liveTerminal, pasteInto } from "@/terminal/sessions"

export type FileTreeClipboardHandlers = {
  copy: (cut: boolean) => void
  paste: (forceMove?: boolean) => void
  selectAll: () => void
}

let fileTreeHandlers: FileTreeClipboardHandlers | null = null
let fileTreeActive = false
let trackerInstalled = false

const TEXT_INPUT_TYPES = new Set(["", "text", "search", "url", "email", "password", "tel", "number"])

function isTextInput(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement {
  if (el instanceof HTMLTextAreaElement) return !el.classList.contains("xterm-helper-textarea")
  if (el instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has((el.type || "").toLowerCase())
  return false
}

function getInputSelection(el: HTMLInputElement | HTMLTextAreaElement): string {
  try {
    const start = el.selectionStart
    const end = el.selectionEnd
    if (start !== null && end !== null && end > start) return el.value.slice(start, end)
  } catch {
    // Some input types (e.g. number) disallow selectionStart in WebKit.
  }
  return ""
}

function setInputRangeText(el: HTMLInputElement | HTMLTextAreaElement, text: string) {
  if (el.readOnly || el.disabled) return
  el.focus()
  if (document.execCommand("insertText", false, text)) return
  try {
    const start = el.selectionStart ?? el.value.length
    const end = el.selectionEnd ?? el.value.length
    const next = el.value.slice(0, start) + text + el.value.slice(end)
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set
    if (setter) setter.call(el, next)
    else el.value = next
    el.setSelectionRange(start + text.length, start + text.length)
    el.dispatchEvent(new Event("input", { bubbles: true }))
  } catch {}
}

function deleteInputSelection(el: HTMLInputElement | HTMLTextAreaElement) {
  if (el.readOnly || el.disabled) return
  el.focus()
  if (document.execCommand("delete", false)) return
  setInputRangeText(el, "")
}

function ensureTracker() {
  if (trackerInstalled || typeof window === "undefined") return
  trackerInstalled = true
  const updateFromTarget = (target: EventTarget | null) => {
    const el = target instanceof Element ? target : null
    if (!el) return
    if (isTextInput(el) || el.closest(".cm-editor") || el.closest(".xterm")) {
      fileTreeActive = false
      return
    }
    fileTreeActive = Boolean(el.closest("[data-file-tree]"))
  }
  window.addEventListener("pointerdown", (e) => updateFromTarget(e.target), true)
  window.addEventListener("focusin", (e) => updateFromTarget(e.target), true)
}

export function registerFileTreeClipboard(handlers: FileTreeClipboardHandlers | null) {
  ensureTracker()
  fileTreeHandlers = handlers
  if (!handlers) fileTreeActive = false
}

export function setFileTreeActive(active: boolean) {
  ensureTracker()
  fileTreeActive = active
}

export function isFileTreeActive(): boolean {
  const s = get()
  return fileTreeActive && !!fileTreeHandlers && s.sidebarOpen && s.sidebarTab === "files" && !s.settingsOpen && !s.dialog
}

/** Pastes clipboard files, plain text, or a clipboard screenshot/image (saved to a temp PNG) into a live terminal tab. */
export async function pasteClipboardIntoTerminal(sessionId: string): Promise<boolean> {
  try {
    const clip = await api.readClipboardFiles().catch(() => ({ paths: [], hasImage: false }))
    if (clip.paths.length > 0) {
      return pasteInto(sessionId, clip.paths.map(shellQuote).join(" "))
    }
    const text = await api.readClipboard().catch(() => "")
    if (text) {
      return pasteInto(sessionId, text)
    }
    if (clip.hasImage) {
      const imgPath = await api.pasteClipboardImage(null).catch(() => null)
      if (imgPath) {
        return pasteInto(sessionId, shellQuote(imgPath))
      }
    }
  } catch {}
  return false
}

export async function handleCopy() {
  ensureTracker()
  if (!document.hasFocus()) {
    void api.nativeEditAction("copy")
    return
  }

  const active = document.activeElement as HTMLElement | null
  if (isTextInput(active)) {
    const sel = getInputSelection(active)
    if (sel) await api.copyText(sel).catch(() => {})
    return
  }

  const s = get()
  if (active?.closest(".xterm") || (s.focusArea === "terminal" && !isFileTreeActive() && !editor.hasFocus())) {
    const sel = getTerminalSelection(s.activeSession)
    if (sel) {
      await api.copyText(sel).catch(() => {})
      return
    }
  }

  if (editor.hasFocus()) {
    const sel = editor.selectedText()
    if (sel) await api.copyText(sel).catch(() => {})
    return
  }

  const domSel = window.getSelection()?.toString() ?? ""
  if (domSel) {
    await api.copyText(domSel).catch(() => {})
    return
  }

  if (isFileTreeActive()) {
    fileTreeHandlers!.copy(false)
  }
}

export async function handleCut() {
  ensureTracker()
  if (!document.hasFocus()) {
    void api.nativeEditAction("cut")
    return
  }

  const active = document.activeElement as HTMLElement | null
  if (isTextInput(active)) {
    const sel = getInputSelection(active)
    if (sel && !active.readOnly && !active.disabled) {
      await api.copyText(sel).catch(() => {})
      deleteInputSelection(active)
    }
    return
  }

  if (editor.hasFocus()) {
    const cut = editor.cutSelection()
    if (cut) await api.copyText(cut).catch(() => {})
    return
  }

  if (isFileTreeActive()) {
    fileTreeHandlers!.copy(true)
  }
}

export async function handlePaste() {
  ensureTracker()
  if (!document.hasFocus()) {
    void api.nativeEditAction("paste")
    return
  }

  const active = document.activeElement as HTMLElement | null
  if (isTextInput(active)) {
    const text = await api.readClipboard().catch(() => "")
    if (text) setInputRangeText(active, text)
    return
  }

  if (isFileTreeActive()) {
    fileTreeHandlers!.paste(false)
    return
  }

  const s = get()
  if (
    editor.hasFocus() ||
    (!active?.closest(".xterm") && s.focusArea === "editor" && s.editorOpen && editor.isVisible() && !s.settingsOpen && !s.dialog)
  ) {
    const text = await api.readClipboard().catch(() => "")
    if (text) editor.pasteText(text)
    return
  }

  if (
    (active?.closest(".xterm") || (s.focusArea === "terminal" && s.terminalOpen && !s.settingsOpen && !s.dialog)) &&
    s.activeSession
  ) {
    await pasteClipboardIntoTerminal(s.activeSession)
  }
}

export function handleSelectAll() {
  ensureTracker()
  if (!document.hasFocus()) {
    void api.nativeEditAction("selectAll")
    return
  }

  const active = document.activeElement as HTMLElement | null
  if (isTextInput(active)) {
    active.select()
    return
  }

  if (editor.hasFocus()) {
    editor.selectAll()
    return
  }

  const s = get()
  if (active?.closest(".xterm")) {
    liveTerminal(s.activeSession)?.selectAll()
    return
  }

  if (isFileTreeActive()) {
    fileTreeHandlers!.selectAll()
    return
  }

  document.execCommand("selectAll")
}
