import type { IDisposable, Terminal } from "@xterm/xterm"
import { isMac } from "@/lib/utils"

// Progressive enhancement bitmask we implement from the Kitty Keyboard Protocol:
// Bit 0 (1): Disambiguate escape codes (CSI u for Esc, modified Enter/Tab/Backspace, Ctrl/Alt+ASCII).
const KITTY_DISAMBIGUATE = 1
const KITTY_SUPPORTED_MASK = KITTY_DISAMBIGUATE
const MAX_STACK_DEPTH = 64

type ScreenKind = "normal" | "alternate"

export type KeyInput = Pick<
  KeyboardEvent,
  "key" | "code" | "shiftKey" | "altKey" | "ctrlKey" | "metaKey" | "isComposing" | "keyCode"
>

const FUNCTIONAL_CODEPOINTS: Record<string, number> = {
  Enter: 13,
  Tab: 9,
  Backspace: 127,
  Escape: 27,
}

const IGNORED_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "OS", "AltGraph", "Dead", "Process"])

// Unshifted ASCII base key for physical `KeyboardEvent.code` values (used when Shift or macOS Option
// transforms `ev.key` into a shifted symbol or Option glyph).
const CODE_TO_UNSHIFTED_ASCII: Record<string, number> = {
  Space: 32,
  Minus: 45,
  Equal: 61,
  BracketLeft: 91,
  BracketRight: 93,
  Backslash: 92,
  Semicolon: 59,
  Quote: 39,
  Backquote: 96,
  Comma: 44,
  Period: 46,
  Slash: 47,
}

function unshiftedAsciiCodepoint(ev: KeyInput): number | null {
  // Prefer `ev.key` for letters so non-QWERTY layouts (Dvorak, Colemak, AZERTY) stay accurate.
  if (ev.key.length === 1) {
    const ch = ev.key.charCodeAt(0)
    if (ch >= 0x41 && ch <= 0x5a) return ch + 32 // A-Z -> a-z
    if (ch >= 0x61 && ch <= 0x7a) return ch
    if (!ev.shiftKey && ch >= 0x20 && ch <= 0x7e) return ch
  }
  // Resolve physical `ev.code` when macOS Option or Shift remapped `ev.key`.
  if (ev.code.startsWith("Key") && ev.code.length === 4) {
    const ch = ev.code.charCodeAt(3)
    if (ch >= 0x41 && ch <= 0x5a) return ch + 32
  }
  if (ev.code.startsWith("Digit") && ev.code.length === 6) {
    const ch = ev.code.charCodeAt(5)
    if (ch >= 0x30 && ch <= 0x39) return ch
  }
  if (ev.code in CODE_TO_UNSHIFTED_ASCII) {
    return CODE_TO_UNSHIFTED_ASCII[ev.code]
  }
  if (ev.key.length === 1) {
    const ch = ev.key.charCodeAt(0)
    if (ch >= 0x20 && ch <= 0x7e) return ch
  }
  return null
}

function csiParam(params: (number | number[])[], index: number, fallback: number): number {
  const v = params[index]
  if (typeof v === "number" && Number.isFinite(v)) return v
  if (Array.isArray(v) && typeof v[0] === "number" && Number.isFinite(v[0])) return v[0]
  return fallback
}

/**
 * Tracks per-screen Kitty Keyboard Protocol stacks (`CSI ?/>/</= u`) and xterm `modifyOtherKeys`
 * (`CSI > 4 ; mode m`) state, and encodes `KeyboardEvent`s accordingly.
 */
export class KeyboardProtocolState {
  private stacks: Record<ScreenKind, number[]> = { normal: [], alternate: [] }
  private flags: Record<ScreenKind, number> = { normal: 0, alternate: 0 }
  private modifyOtherKeys: 0 | 1 | 2 = 0

  currentKittyFlags(screen: ScreenKind): number {
    return this.flags[screen]
  }

  currentModifyOtherKeys(): 0 | 1 | 2 {
    return this.modifyOtherKeys
  }

  pushKitty(screen: ScreenKind, rawFlags: number) {
    const stack = this.stacks[screen]
    if (stack.length >= MAX_STACK_DEPTH) stack.shift()
    stack.push(this.flags[screen])
    this.flags[screen] = rawFlags & KITTY_SUPPORTED_MASK
  }

  popKitty(screen: ScreenKind, count: number) {
    const n = Math.max(1, count)
    const stack = this.stacks[screen]
    let next = this.flags[screen]
    for (let i = 0; i < n; i++) {
      next = stack.length > 0 ? stack.pop()! : 0
    }
    this.flags[screen] = next
  }

  setKitty(screen: ScreenKind, rawFlags: number, mode: number) {
    const masked = rawFlags & KITTY_SUPPORTED_MASK
    if (mode === 2) {
      this.flags[screen] = (this.flags[screen] | masked) & KITTY_SUPPORTED_MASK
    } else if (mode === 3) {
      this.flags[screen] = this.flags[screen] & ~rawFlags
    } else {
      // Mode 1 (default): replace current flags without touching the stack.
      this.flags[screen] = masked
    }
  }

  setModifyOtherKeys(mode: number) {
    this.modifyOtherKeys = mode === 2 ? 2 : mode === 1 ? 1 : 0
  }

  reset() {
    this.stacks.normal.length = 0
    this.stacks.alternate.length = 0
    this.flags.normal = 0
    this.flags.alternate = 0
    this.modifyOtherKeys = 0
  }

  /**
   * Returns an encoded escape sequence if this protocol state should override xterm's default
   * encoding for `ev`, or `null` to let xterm.js handle the key normally.
   */
  encodeKey(ev: KeyInput, screen: ScreenKind, macOptionIsMeta: boolean, platformIsMac = isMac): string | null {
    // Never hijack OS shortcuts (⌘ on macOS), IME composition, or bare modifier presses.
    if (ev.metaKey || ev.isComposing || ev.keyCode === 229 || IGNORED_KEYS.has(ev.key)) {
      return null
    }

    const modBits = (ev.shiftKey ? 1 : 0) | (ev.altKey ? 2 : 0) | (ev.ctrlKey ? 4 : 0)
    const mod = modBits + 1
    const funcCode = FUNCTIONAL_CODEPOINTS[ev.key]
    const kitty = this.flags[screen]

    // 1. Kitty Keyboard Protocol — Flag 1 (Disambiguate escape codes)
    if ((kitty & KITTY_DISAMBIGUATE) !== 0) {
      if (funcCode !== undefined) {
        if (funcCode === 27) {
          // Escape is always disambiguated so apps never wait on an ESC timeout.
          return modBits === 0 ? "\x1b[27u" : `\x1b[27;${mod}u`
        }
        // Per spec, unmodified Enter / Tab / Backspace stay legacy; modified forms use CSI u.
        if (modBits > 0) {
          return `\x1b[${funcCode};${mod}u`
        }
        return null
      }

      // Disambiguate Ctrl+<key> and Alt+<key> (on macOS, respect macOptionIsMeta for bare Option+printable
      // so international layouts can still compose characters like @, €, ~, | unless Ctrl is also held).
      const encodeAltPrintable = ev.altKey && (!platformIsMac || macOptionIsMeta)
      if (ev.ctrlKey || encodeAltPrintable) {
        const cp = unshiftedAsciiCodepoint(ev)
        if (cp !== null) {
          return `\x1b[${cp};${mod}u`
        }
      }
      return null
    }

    // 2. xterm modifyOtherKeys (CSI > 4 ; 1|2 m)
    if (this.modifyOtherKeys > 0) {
      if (funcCode !== undefined && modBits > 0) {
        // In xterm mode 1, Shift+Tab keeps legacy CSI Z (`\x1b[Z`).
        if (this.modifyOtherKeys === 1 && funcCode === 9 && modBits === 1) return null
        return `\x1b[27;${mod};${funcCode}~`
      }
      if (this.modifyOtherKeys === 2 && ev.ctrlKey) {
        const cp = unshiftedAsciiCodepoint(ev)
        if (cp !== null) {
          const isPlainCtrlLetter = !ev.shiftKey && !ev.altKey && cp >= 0x61 && cp <= 0x7a
          // Disambiguate Ctrl+i (Tab), Ctrl+m (Enter), Ctrl+Shift+*, Ctrl+Alt+*, and Ctrl+digits/punctuation.
          if (!isPlainCtrlLetter || cp === 0x69 || cp === 0x6d) {
            return `\x1b[27;${mod};${cp}~`
          }
        }
      }
      return null
    }

    // 3. Legacy VT fallback: Shift+Enter -> ESC+CR (same as Option+Enter), which AGY, Claude Code,
    // Codex, OpenCode, and zsh all treat as "insert newline" instead of submitting.
    if (ev.key === "Enter" && ev.shiftKey && !ev.ctrlKey && !ev.altKey) {
      return "\x1b\r"
    }

    return null
  }
}

/**
 * Attaches Kitty Keyboard Protocol (Flag 1: disambiguate) and xterm `modifyOtherKeys` support
 * to an opened xterm.js `Terminal` instance.
 */
export function attachKeyboardProtocol(term: Terminal): IDisposable {
  const proto = new KeyboardProtocolState()
  const screen = (): ScreenKind => (term.buffer.active.type === "alternate" ? "alternate" : "normal")

  const disposables: IDisposable[] = [
    // Query current Kitty keyboard flags: CSI ? u -> reply CSI ? <flags> u
    term.parser.registerCsiHandler({ prefix: "?", final: "u" }, () => {
      term.input(`\x1b[?${proto.currentKittyFlags(screen())}u`, false)
      return true
    }),
    // Push Kitty keyboard flags: CSI > [flags] u
    term.parser.registerCsiHandler({ prefix: ">", final: "u" }, (params) => {
      proto.pushKitty(screen(), csiParam(params, 0, 0))
      return true
    }),
    // Pop Kitty keyboard flags: CSI < [count] u
    term.parser.registerCsiHandler({ prefix: "<", final: "u" }, (params) => {
      proto.popKitty(screen(), csiParam(params, 0, 1))
      return true
    }),
    // Set/update Kitty keyboard flags: CSI = flags [; mode] u
    term.parser.registerCsiHandler({ prefix: "=", final: "u" }, (params) => {
      proto.setKitty(screen(), csiParam(params, 0, 0), csiParam(params, 1, 1))
      return true
    }),
    // xterm XTMODKEYS query: CSI ? 4 m -> reply CSI > 4 ; <mode> m
    term.parser.registerCsiHandler({ prefix: "?", final: "m" }, (params) => {
      if (csiParam(params, 0, -1) === 4) {
        term.input(`\x1b[>4;${proto.currentModifyOtherKeys()}m`, false)
        return true
      }
      return false
    }),
    // xterm XTMODKEYS: CSI > 4 [; mode] m (enable/disable modifyOtherKeys)
    term.parser.registerCsiHandler({ prefix: ">", final: "m" }, (params) => {
      if (params.length === 0) {
        proto.setModifyOtherKeys(0)
        return false
      }
      if (csiParam(params, 0, -1) === 4) {
        proto.setModifyOtherKeys(csiParam(params, 1, 0))
        return true
      }
      return false
    }),
    // Reset protocol stacks on Full Reset (RIS: ESC c) and Soft Reset (DECSTR: CSI ! p).
    // Return false so xterm.js still performs its built-in reset.
    term.parser.registerEscHandler({ final: "c" }, () => {
      proto.reset()
      return false
    }),
    term.parser.registerCsiHandler({ intermediates: "!", final: "p" }, () => {
      proto.reset()
      return false
    }),
  ]

  term.attachCustomKeyEventHandler((ev) => {
    if (ev.type !== "keydown" && ev.type !== "keypress") return true
    const seq = proto.encodeKey(ev, screen(), Boolean(term.options.macOptionIsMeta))
    if (seq === null) return true
    ev.preventDefault()
    if (ev.type === "keydown") term.input(seq, true)
    return false
  })

  return {
    dispose() {
      for (const d of disposables) d.dispose()
    },
  }
}
