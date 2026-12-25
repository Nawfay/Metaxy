import { editor } from "@/editor/controller"
import { api } from "@/lib/api"
import { shellQuote } from "@/lib/clis"
import { get } from "@/store"
import { getTerminalSelection, liveTerminal, pasteInto } from "@/terminal/sessions"

type FileTreeClipboardHandlers = {
  copy: (cut: boolean) => void
  paste: (forceMove?: boolean) => void
  selectAll: () => void
}

let fileTreeHandlers: FileTreeClipboardHandlers | null = null
let fileTreeActive = false
let mediaCopyHandler: (() => void) | null = null
let mediaViewActive = false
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
      mediaViewActive = false
      return
    }
    fileTreeActive = Boolean(el.closest("[data-file-tree]"))
    mediaViewActive = Boolean(el.closest("[data-media-view]"))
  }
  window.addEventListener("pointerdown", (e) => updateFromTarget(e.target), true)
  window.addEventListener("focusin", (e) => updateFromTarget(e.target), true)
}

export function registerFileTreeClipboard(handlers: FileTreeClipboardHandlers | null) {
  ensureTracker()
  fileTreeHandlers = handlers
  if (!handlers) fileTreeActive = false
}

export function registerMediaClipboard(copy: (() => void) | null) {
  ensureTracker()
  mediaCopyHandler = copy
  if (!copy) mediaViewActive = false
}

export function setFileTreeActive(active: boolean) {
  ensureTracker()
  fileTreeActive = active
  if (active) mediaViewActive = false
}

function isFileTreeActive(): boolean {
  const s = get()
  return fileTreeActive && !!fileTreeHandlers && s.sidebarOpen && s.sidebarTab === "files" && !s.settingsOpen && !s.dialog
}

/** Ensures `<svg>` root carries `xmlns` so strict `image/svg+xml` Blob parsing succeeds. */
function normalizeSvgMarkup(svg: string): string {
  return svg.replace(/<svg\b([^>]*)>/i, (match, attrs: string) =>
    /\bxmlns\s*=/i.test(attrs) ? match : `<svg xmlns="http://www.w3.org/2000/svg"${attrs}>`,
  )
}

/** Rasterizes SVG markup via a same-origin Blob URL onto a bounded canvas (never taints canvas, frees backing store immediately). */
async function rasterizeSvgToPngBytes(svgText: string, fallbackW = 512, fallbackH = 512): Promise<Uint8Array | null> {
  const normalized = normalizeSvgMarkup(svgText)
  const blobUrl = URL.createObjectURL(new Blob([normalized], { type: "image/svg+xml;charset=utf-8" }))
  const canvas = document.createElement("canvas")
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = reject
      el.src = blobUrl
    })
    const natW = img.naturalWidth || fallbackW || 512
    const natH = img.naturalHeight || fallbackH || 512
    const maxDim = Math.max(natW, natH, 1)
    // Scale small icons up cleanly to >=512px while capping large SVGs strictly at 2048px.
    const scale = maxDim > 2048 ? 2048 / maxDim : maxDim < 256 ? Math.min(2048 / maxDim, 512 / maxDim) : Math.min(2, 2048 / maxDim)
    const w = Math.max(1, Math.round(natW * scale))
    const h = Math.max(1, Math.round(natH * scale))
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext("2d")
    if (!ctx) return null
    ctx.drawImage(img, 0, 0, w, h)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"))
    if (!blob) return null
    return new Uint8Array(await blob.arrayBuffer())
  } finally {
    canvas.width = 0
    canvas.height = 0
    URL.revokeObjectURL(blobUrl)
  }
}

/** Copies any image file (including live/unsaved SVG buffers via high-res transparent canvas) to the native OS clipboard. */
export async function copyImageFile(path: string, dims?: { w: number; h: number } | null): Promise<void> {
  if (path.toLowerCase().endsWith(".svg")) {
    const svgText = editor.getText(path) || (await api.readText(path).catch(() => ""))
    if (svgText) {
      const pngBytes = await rasterizeSvgToPngBytes(svgText, dims?.w ?? 512, dims?.h ?? 512).catch(() => null)
      if (pngBytes && pngBytes.length > 0) {
        try {
          await api.copyImageBytes(pngBytes)
          return
        } catch {
          // Fall through to native qlmanage path copy if binary IPC failed.
        }
      }
    }
  }
  await api.copyImage(path)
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
  const active = document.activeElement as HTMLElement | null
  if (!document.hasFocus() || active instanceof HTMLIFrameElement) {
    void api.nativeEditAction("copy")
    return
  }

  if (isTextInput(active)) {
    const sel = getInputSelection(active)
    if (sel) await api.copyText(sel).catch(() => {})
    return
  }

  const s = get()
  if (active?.closest(".xterm")) {
    const sel = getTerminalSelection(s.activeSession)
    if (sel) await api.copyText(sel).catch(() => {})
    return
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
    return
  }

  if (mediaViewActive && mediaCopyHandler && !s.settingsOpen && !s.dialog) {
    mediaCopyHandler()
    return
  }

  if (s.focusArea === "terminal" && !s.settingsOpen && !s.dialog) {
    const sel = getTerminalSelection(s.activeSession)
    if (sel) await api.copyText(sel).catch(() => {})
  }
}

export async function handleCut() {
  ensureTracker()
  const active = document.activeElement as HTMLElement | null
  if (!document.hasFocus() || active instanceof HTMLIFrameElement) {
    void api.nativeEditAction("cut")
    return
  }

  if (isTextInput(active)) {
    const sel = getInputSelection(active)
    if (sel && !active.readOnly && !active.disabled) {
      // Delete synchronously before IPC await so fast typing after ⌘X can't shift the selection range.
      deleteInputSelection(active)
      await api.copyText(sel).catch(() => {})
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
  const active = document.activeElement as HTMLElement | null
  if (!document.hasFocus() || active instanceof HTMLIFrameElement) {
    void api.nativeEditAction("paste")
    return
  }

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
    (!active?.closest(".xterm") &&
      !mediaViewActive &&
      s.focusArea === "editor" &&
      s.editorOpen &&
      editor.isVisible() &&
      !s.settingsOpen &&
      !s.dialog)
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
  const active = document.activeElement as HTMLElement | null
  if (!document.hasFocus() || active instanceof HTMLIFrameElement) {
    void api.nativeEditAction("selectAll")
    return
  }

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

  if (mediaViewActive) return

  document.execCommand("selectAll")
}
