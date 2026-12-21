import { useEffect, useState } from "react"
import { isMac, storage } from "./utils"

export type KeybindGroup = "Workspace" | "Panels & Sidebar" | "Terminal & Editor" | "Git & Worktrees"

export const KEYBIND_GROUPS: readonly KeybindGroup[] = [
  "Workspace",
  "Panels & Sidebar",
  "Terminal & Editor",
  "Git & Worktrees",
]

export const KEYBIND_DEFS = [
  { id: "openFolder", label: "Open folder…", group: "Workspace", defaultAccel: "CmdOrCtrl+O" },
  { id: "newWindow", label: "New window", group: "Workspace", defaultAccel: "CmdOrCtrl+Shift+N" },
  { id: "quickOpen", label: "Quick open file…", group: "Workspace", defaultAccel: "CmdOrCtrl+P" },
  { id: "save", label: "Save active file", group: "Workspace", defaultAccel: "CmdOrCtrl+S" },
  { id: "closeTab", label: "Close active tab", group: "Workspace", defaultAccel: "CmdOrCtrl+W" },
  { id: "closeFolder", label: "Return to Home", group: "Workspace", defaultAccel: "CmdOrCtrl+Shift+W" },
  { id: "settings", label: "Settings & shortcuts", group: "Workspace", defaultAccel: "CmdOrCtrl+," },

  { id: "toggleSidebar", label: "Toggle sidebar", group: "Panels & Sidebar", defaultAccel: "CmdOrCtrl+\\" },
  { id: "toggleEditor", label: "Toggle editor", group: "Panels & Sidebar", defaultAccel: "CmdOrCtrl+E" },
  { id: "toggleTerminal", label: "Toggle terminal", group: "Panels & Sidebar", defaultAccel: "CmdOrCtrl+J" },
  { id: "tabFiles", label: "Show files", group: "Panels & Sidebar", defaultAccel: "CmdOrCtrl+1" },
  { id: "tabGit", label: "Show git", group: "Panels & Sidebar", defaultAccel: "CmdOrCtrl+2" },
  { id: "tabWorktrees", label: "Show worktrees", group: "Panels & Sidebar", defaultAccel: "CmdOrCtrl+3" },
  { id: "tabSearch", label: "Show search", group: "Panels & Sidebar", defaultAccel: "CmdOrCtrl+4" },
  { id: "tabNotes", label: "Show notes", group: "Panels & Sidebar", defaultAccel: "CmdOrCtrl+5" },

  { id: "newTab", label: "New terminal tab", group: "Terminal & Editor", defaultAccel: "CmdOrCtrl+T" },
  { id: "newShell", label: "New plain shell", group: "Terminal & Editor", defaultAccel: "CmdOrCtrl+Shift+T" },
  { id: "nextTab", label: "Next terminal tab", group: "Terminal & Editor", defaultAccel: "CmdOrCtrl+Shift+]" },
  { id: "prevTab", label: "Previous terminal tab", group: "Terminal & Editor", defaultAccel: "CmdOrCtrl+Shift+[" },
  { id: "clearTerminal", label: "Clear terminal", group: "Terminal & Editor", defaultAccel: "CmdOrCtrl+K" },
  { id: "find", label: "Find in file", group: "Terminal & Editor", defaultAccel: "CmdOrCtrl+F" },
  { id: "findInFiles", label: "Find across files", group: "Terminal & Editor", defaultAccel: "CmdOrCtrl+Shift+F" },
  { id: "copyPath", label: "Copy active file path", group: "Terminal & Editor", defaultAccel: "CmdOrCtrl+Alt+C" },
  { id: "copyRelPath", label: "Copy relative file path", group: "Terminal & Editor", defaultAccel: "CmdOrCtrl+Shift+Alt+C" },
  { id: "saveNote", label: "Save selection to notes", group: "Terminal & Editor", defaultAccel: "CmdOrCtrl+Shift+S" },

  { id: "newWorktree", label: "New worktree…", group: "Git & Worktrees", defaultAccel: "CmdOrCtrl+Shift+B" },
  { id: "commit", label: "Focus commit message", group: "Git & Worktrees", defaultAccel: "CmdOrCtrl+Shift+C" },
  { id: "undoGit", label: "Undo last git action", group: "Git & Worktrees", defaultAccel: "CmdOrCtrl+Alt+Z" },
  { id: "refreshGit", label: "Refresh git status", group: "Git & Worktrees", defaultAccel: "CmdOrCtrl+R" },
] as const

export type KeybindId = (typeof KEYBIND_DEFS)[number]["id"]
export type KeybindMap = Record<KeybindId, string>

const STORAGE_KEY = "metaxy:keybinds"

const DEFAULTS: KeybindMap = Object.fromEntries(KEYBIND_DEFS.map((d) => [d.id, d.defaultAccel])) as KeybindMap

function readStored(): KeybindMap {
  return { ...DEFAULTS, ...storage.get<Partial<KeybindMap>>(STORAGE_KEY, {}) }
}

let current: KeybindMap = readStored()
const listeners = new Set<() => void>()

function emit() {
  for (const fn of listeners) fn()
}

/** Re-reads keybinds from localStorage (e.g. when another Metaxy window changed them) and notifies listeners if anything changed. */
export function syncKeybindsFromStorage() {
  const next = readStored()
  const changed = KEYBIND_DEFS.some((d) => next[d.id] !== current[d.id])
  if (!changed) return
  current = next
  emit()
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key === STORAGE_KEY || e.key === null) syncKeybindsFromStorage()
  })
}

export function getKeybinds(): KeybindMap {
  return current
}

export function getKeybind(id: KeybindId): string {
  return current[id]
}

export function setKeybind(id: KeybindId, accel: string) {
  current = { ...current, [id]: accel }
  persist()
}

export function resetKeybind(id: KeybindId) {
  current = { ...current, [id]: DEFAULTS[id] }
  persist()
}

export function resetAllKeybinds() {
  current = { ...DEFAULTS }
  storage.set(STORAGE_KEY, {})
  emit()
}

function persist() {
  const overrides: Partial<KeybindMap> = {}
  for (const d of KEYBIND_DEFS) {
    if (current[d.id] !== d.defaultAccel) overrides[d.id] = current[d.id]
  }
  storage.set(STORAGE_KEY, overrides)
  emit()
}

export function onKeybindsChange(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function useKeybinds(): KeybindMap {
  const [map, setMap] = useState(current)
  useEffect(() => onKeybindsChange(() => setMap(current)), [])
  return map
}

/** Formats a Tauri accelerator like `CmdOrCtrl+Shift+N` for display (`⇧⌘N` on macOS). */
export function formatAccelerator(accel: string): string {
  const parts = accel.split("+")
  const key = parts[parts.length - 1] ?? ""
  const mods = new Set(parts.slice(0, -1))
  const prettyKey =
    key === "Enter"
      ? "↵"
      : key === "Backspace"
        ? "⌫"
        : key === "Escape"
          ? "Esc"
          : key === "Space"
            ? "Space"
            : key.length === 1
              ? key.toUpperCase()
              : key

  if (isMac) {
    let out = ""
    if (mods.has("Control")) out += "⌃"
    if (mods.has("Alt")) out += "⌥"
    if (mods.has("Shift")) out += "⇧"
    if (mods.has("CmdOrCtrl") || mods.has("Command")) out += "⌘"
    return out + prettyKey
  }

  const list: string[] = []
  if (mods.has("CmdOrCtrl") || mods.has("Control")) list.push("Ctrl")
  if (mods.has("Alt")) list.push("Alt")
  if (mods.has("Shift")) list.push("Shift")
  list.push(prettyKey)
  return list.join("+")
}

const IGNORE_KEYS = new Set(["Meta", "Control", "Alt", "Shift", "CapsLock", "Tab"])

function normalizeKey(e: KeyboardEvent): string | null {
  if (IGNORE_KEYS.has(e.key)) return null
  if (e.key === "Enter") return "Enter"
  if (e.key === "Backspace") return "Backspace"
  if (e.key === " ") return "Space"
  if (/^F([1-9]|1[0-2])$/.test(e.key)) return e.key
  // Use e.code for shifted digits/letters so Cmd+Shift+1 doesn't become "!"
  if (/^Key[A-Z]$/.test(e.code)) return e.code.slice(3)
  if (/^Digit[0-9]$/.test(e.code)) return e.code.slice(5)
  const punct: Record<string, string> = {
    Backslash: "\\",
    Comma: ",",
    Period: ".",
    Slash: "/",
    Semicolon: ";",
    Quote: "'",
    BracketLeft: "[",
    BracketRight: "]",
    Minus: "-",
    Equal: "=",
    Backquote: "`",
  }
  if (e.code in punct) return punct[e.code]
  if (e.key.length === 1) return e.key.toUpperCase()
  return null
}

/** Converts a KeyboardEvent into a Tauri accelerator string (requires Cmd/Ctrl/Control/Alt). */
export function eventToAccelerator(e: KeyboardEvent): string | null {
  const key = normalizeKey(e)
  if (!key) return null
  const primary = isMac ? e.metaKey : e.ctrlKey
  const macCtrl = isMac && e.ctrlKey
  if (!primary && !e.altKey && !macCtrl) return null
  const parts: string[] = []
  if (primary) parts.push("CmdOrCtrl")
  if (macCtrl) parts.push("Control")
  if (e.altKey) parts.push("Alt")
  if (e.shiftKey) parts.push("Shift")
  parts.push(key)
  return parts.join("+")
}

export function matchesAccelerator(e: KeyboardEvent, accel: string): boolean {
  const actual = eventToAccelerator(e)
  return actual !== null && actual.toLowerCase() === accel.toLowerCase()
}
