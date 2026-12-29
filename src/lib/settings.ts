import { storage } from "./utils"

export type CursorStyle = "block" | "bar" | "underline"
export type PreviewMode = "preview" | "split" | "raw"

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
  confirmTrash: boolean
  /** Require pressing ⌘Q twice within 1.8s before quitting Metaxy. */
  confirmQuit: boolean
  /** Minutes to keep another project's terminals alive after switching repos. -1 = forever, 0 = kill immediately. Always infinite while on Home. */
  bgTerminalTimeoutMin: number
  /** Seconds between automatic background `git fetch` checks (0 = off). */
  gitAutoFetchSec: 0 | 60 | 180 | 300 | 600
  /** Allow `mxy tabs / read / send / wait` CLI commands to inspect and message live tabs in the same window. */
  cliSessionControl: boolean
  /** Folder/file names or glob patterns (e.g. "__pycache__", "*.pyc") never shown in the file tree or quick open. */
  hiddenPatterns: string[]
}

export const DEFAULT_HIDDEN_PATTERNS: string[] = [
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  "Thumbs.db",
]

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
  confirmTrash: true,
  confirmQuit: true,
  bgTerminalTimeoutMin: 30,
  gitAutoFetchSec: 180,
  cliSessionControl: true,
  hiddenPatterns: DEFAULT_HIDDEN_PATTERNS,
}

const KEY = "metaxy:prefs"

export function loadPrefs(): Prefs {
  const saved = storage.get<Partial<Prefs>>(KEY, {})
  return {
    ...DEFAULT_PREFS,
    ...saved,
    hiddenPatterns: Array.isArray(saved.hiddenPatterns) ? saved.hiddenPatterns : DEFAULT_HIDDEN_PATTERNS,
  }
}

export function savePrefs(prefs: Prefs) {
  storage.set(KEY, prefs)
}

function globMatch(pattern: string, text: string): boolean {
  let pi = 0
  let ti = 0
  let star = -1
  let mark = 0
  while (ti < text.length) {
    if (pi < pattern.length && (pattern[pi] === "?" || pattern[pi] === text[ti])) {
      pi++
      ti++
    } else if (pi < pattern.length && pattern[pi] === "*") {
      star = pi++
      mark = ti
    } else if (star !== -1) {
      pi = star + 1
      ti = ++mark
    } else {
      return false
    }
  }
  while (pi < pattern.length && pattern[pi] === "*") pi++
  return pi === pattern.length
}

/** True when a single file or folder name matches any user-configured hidden pattern. */
export function matchesHiddenPattern(name: string, patterns: readonly string[]): boolean {
  for (const raw of patterns) {
    const p = raw.trim().replace(/\/+$/, "")
    if (!p) continue
    if (p.includes("*") || p.includes("?")) {
      if (globMatch(p, name)) return true
    } else if (name === p) {
      return true
    }
  }
  return false
}

/** True when any segment of a relative path matches a hidden pattern. */
export function pathMatchesHidden(relPath: string, patterns: readonly string[]): boolean {
  if (patterns.length === 0) return false
  for (const seg of relPath.split("/")) {
    if (seg && matchesHiddenPattern(seg, patterns)) return true
  }
  return false
}
