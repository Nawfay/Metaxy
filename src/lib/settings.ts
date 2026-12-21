import { storage } from "./utils"

export type CursorStyle = "block" | "bar" | "underline"
export type PreviewMode = "preview" | "split" | "raw"
export type MarkdownMode = PreviewMode

export type Prefs = {
  // Editor
  editorFontSize: number
  editorLineHeight: number
  editorWordWrap: boolean
  editorTabSize: 2 | 4 | 8
  editorAutoSaveMs: 0 | 400 | 1000 | 2000
  mdDefaultMode: PreviewMode
  htmlDefaultMode: PreviewMode

  // Terminal
  terminalFontSize: number
  terminalLineHeight: number
  terminalCursorBlink: boolean
  terminalCursorStyle: CursorStyle
  terminalScrollback: number
  terminalMacOptionIsMeta: boolean

  // General / lifecycle
  confirmCloseRunning: boolean
  /** Minutes to keep another project's terminals alive after switching repos. -1 = forever, 0 = kill immediately. Always infinite while on Home. */
  bgTerminalTimeoutMin: number
}

export const DEFAULT_PREFS: Prefs = {
  editorFontSize: 13,
  editorLineHeight: 1.55,
  editorWordWrap: true,
  editorTabSize: 2,
  editorAutoSaveMs: 400,
  mdDefaultMode: "preview",
  htmlDefaultMode: "preview",

  terminalFontSize: 12.5,
  terminalLineHeight: 1.3,
  terminalCursorBlink: true,
  terminalCursorStyle: "block",
  terminalScrollback: 10000,
  terminalMacOptionIsMeta: false,

  confirmCloseRunning: true,
  bgTerminalTimeoutMin: 30,
}

const KEY = "metaxy:prefs"

export function loadPrefs(): Prefs {
  const saved = storage.get<Partial<Prefs>>(KEY, {})
  return { ...DEFAULT_PREFS, ...saved }
}

export function savePrefs(prefs: Prefs) {
  storage.set(KEY, prefs)
}
