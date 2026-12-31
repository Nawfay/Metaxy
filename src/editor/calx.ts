import { LanguageSupport, StreamLanguage, type StringStream } from "@codemirror/language"

const CALX_KEYWORDS = new Set([
  // Control flow
  "if",
  "else",
  "match",
  "while",
  "for",
  "in",
  "loop",
  "break",
  "continue",
  "return",
  "try",
  "fail",
  "checkout",
  "parallel",
  // Declarations & bindings
  "fn",
  "struct",
  "enum",
  "interface",
  "type",
  "impl",
  "let",
  "var",
  "const",
  // Modules & imports
  "module",
  "import",
  "as",
  // Modifiers
  "pub",
  "mut",
  "own",
  "dyn",
  "unsafe",
  "extern",
  // Word operators
  "and",
  "or",
  "not",
  // Self
  "self",
  "Self",
])

const CALX_BUILTINS = new Set([
  "print",
  "println",
  "eprint",
  "eprintln",
  "panic",
  "assert",
  "some",
  "ok",
  "err",
])

const CALX_PRIMITIVES = new Set([
  "bool",
  "i8",
  "i16",
  "i32",
  "i64",
  "u8",
  "u16",
  "u32",
  "u64",
  "usize",
  "f32",
  "f64",
  "char",
  "rune",
  "str",
])

type StringFrame = { kind: "double" } | { kind: "raw"; hashes: number }

type InterpFrame = {
  str: StringFrame
  braceDepth: number
}

type CalxState = {
  inString: StringFrame | null
  interpStack: InterpFrame[]
  expectFn: boolean
  expectType: boolean
  expectNamespace: boolean
  afterDot: boolean
}

const RAW_END_RE: Record<number, RegExp> = {
  1: /^"#(?!\{)/,
  2: /^"##(?!\{)/,
  3: /^"###(?!\{)/,
}

const RAW_INTERP_RE: Record<number, RegExp> = {
  1: /^#\{/,
  2: /^##\{/,
  3: /^###\{/,
}

function tokenDoubleString(stream: StringStream, state: CalxState): string {
  const ch = stream.peek()
  if (ch === '"') {
    stream.next()
    state.inString = null
    return "string"
  }
  if (ch === "\\") {
    if (stream.match(/^\\(?:[ntr0\\"'{}]|u\{[0-9A-Fa-f]{1,6}\})/)) {
      return "string.special"
    }
    stream.next()
    if (!stream.eol()) stream.next()
    return "invalid"
  }
  if (ch === "{") {
    stream.next()
    state.interpStack.push({ str: state.inString!, braceDepth: 0 })
    state.inString = null
    state.expectFn = false
    state.expectType = false
    state.expectNamespace = false
    state.afterDot = false
    return "punctuation"
  }
  if (ch === "}") {
    stream.next()
    return "invalid"
  }
  stream.next()
  while (!stream.eol()) {
    const next = stream.peek()
    if (next === '"' || next === "\\" || next === "{" || next === "}") break
    stream.next()
  }
  return "string"
}

function tokenRawString(stream: StringStream, state: CalxState, hashes: number): string {
  if (stream.match(RAW_INTERP_RE[hashes])) {
    state.interpStack.push({ str: state.inString!, braceDepth: 0 })
    state.inString = null
    state.expectFn = false
    state.expectType = false
    state.expectNamespace = false
    state.afterDot = false
    return "punctuation"
  }
  if (stream.match(RAW_END_RE[hashes])) {
    state.inString = null
    return "string"
  }
  stream.next()
  while (!stream.eol()) {
    const next = stream.peek()
    if (next === '"' || next === "#") break
    stream.next()
  }
  return "string"
}

const calxLang = StreamLanguage.define<CalxState>({
  name: "calx",
  startState: () => ({
    inString: null,
    interpStack: [],
    expectFn: false,
    expectType: false,
    expectNamespace: false,
    afterDot: false,
  }),
  copyState: (s) => ({
    inString: s.inString ? { ...s.inString } : null,
    interpStack: s.interpStack.map((f) => ({ str: { ...f.str }, braceDepth: f.braceDepth })),
    expectFn: s.expectFn,
    expectType: s.expectType,
    expectNamespace: s.expectNamespace,
    afterDot: s.afterDot,
  }),
  token(stream, state) {
    if (stream.sol()) {
      // Regular `"..."` strings end at EOL per the Calx lexer; raw `#"..."#` strings may span lines.
      if (state.inString?.kind === "double") state.inString = null
      state.afterDot = false
      state.expectNamespace = false
      if (!state.inString && stream.match(/^#!.*$/)) return "comment"
    }

    if (state.inString) {
      return state.inString.kind === "double"
        ? tokenDoubleString(stream, state)
        : tokenRawString(stream, state, state.inString.hashes)
    }

    if (stream.eatSpace()) return null

    // Comments: `///` (not `////`) is a doc comment; `//` is a regular line comment.
    if (stream.match(/^\/\/\/(?!\/)/)) {
      stream.skipToEnd()
      return "docComment"
    }
    if (stream.match(/^\/\//)) {
      stream.skipToEnd()
      return "comment"
    }

    // Attributes: `@packet`, `@command`, `@std.inline`
    if (stream.match(/^@[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*/)) {
      state.expectFn = false
      state.expectType = false
      state.expectNamespace = false
      state.afterDot = false
      return "attributeName"
    }

    // Raw strings: `#"..."#`, `##"..."##`, `###"..."###`
    const rawOpen = stream.match(/^(#{1,3})"/)
    if (rawOpen && Array.isArray(rawOpen)) {
      state.inString = { kind: "raw", hashes: rawOpen[1].length }
      state.expectFn = false
      state.expectType = false
      state.expectNamespace = false
      state.afterDot = false
      return "string"
    }

    // Prefixed strings (`t"..."`)
    if (stream.match(/^[A-Za-z_][A-Za-z0-9_]*(?=")/)) {
      state.expectFn = false
      state.expectType = false
      state.expectNamespace = false
      state.afterDot = false
      return "typeName"
    }

    // Double-quoted strings
    if (stream.eat('"')) {
      state.inString = { kind: "double" }
      state.expectFn = false
      state.expectType = false
      state.expectNamespace = false
      state.afterDot = false
      return "string"
    }

    // Character literals
    if (stream.match(/^'(?:[^'\\\n]|\\(?:[ntr0\\"'{}]|u\{[0-9A-Fa-f]{1,6}\}))'/)) {
      state.afterDot = false
      return "character"
    }

    // Numbers with optional type suffix (`255u8`, `1.0f32`, `0xFF_00`); keep `0..3` as range.
    if (
      stream.match(
        /^(?:0[xX][0-9A-Fa-f_]+|0[oO][0-7_]+|0[bB][01_]+|[0-9][0-9_]*(?:\.[0-9][0-9_]*)?(?:[eE][+-]?[0-9][0-9_]*)?)(?:[A-Za-z_][A-Za-z0-9_]*)?/,
      )
    ) {
      state.afterDot = false
      return "number"
    }

    // Braces (tracking nested braces inside string interpolation)
    const peek = stream.peek()
    if (peek === "{") {
      stream.next()
      state.afterDot = false
      state.expectNamespace = false
      if (state.interpStack.length > 0) {
        state.interpStack[state.interpStack.length - 1].braceDepth++
      }
      return "bracket"
    }
    if (peek === "}") {
      stream.next()
      state.afterDot = false
      state.expectNamespace = false
      if (state.interpStack.length > 0) {
        const top = state.interpStack[state.interpStack.length - 1]
        if (top.braceDepth === 0) {
          state.interpStack.pop()
          state.inString = top.str
          return "punctuation"
        }
        top.braceDepth--
      }
      return "bracket"
    }

    // Identifiers, keywords, builtins, primitives, types, constants, calls
    if (stream.match(/^[A-Za-z_][A-Za-z0-9_]*/)) {
      const word = stream.current()
      const wasFn = state.expectFn
      const wasType = state.expectType
      const wasNamespace = state.expectNamespace
      const wasDot = state.afterDot
      state.expectFn = false
      state.expectType = false
      state.expectNamespace = false
      state.afterDot = false

      if (wasFn) return "variableName.function"
      if (wasType) return "typeName"
      if (wasNamespace) {
        if (stream.peek() === ".") state.expectNamespace = true
        return "namespace"
      }

      if (!wasDot) {
        if (word === "true" || word === "false") return "bool"
        if (word === "none") return "null"
        if (CALX_KEYWORDS.has(word)) {
          if (word === "fn") state.expectFn = true
          else if (word === "struct" || word === "enum" || word === "interface" || word === "type") state.expectType = true
          else if (word === "module" || word === "import") state.expectNamespace = true
          return "keyword"
        }
        if (CALX_PRIMITIVES.has(word)) return "typeName"
      }

      const isCall = /^\s*\(/.test(stream.string.slice(stream.pos))
      if (!wasDot && isCall && CALX_BUILTINS.has(word)) return "variableName.function"
      if (/^(?:[A-Z][A-Z0-9_]*[A-Z0-9]|[A-Z][A-Z0-9]*_[A-Z0-9_]*)$/.test(word)) return "variableName.constant"
      if (/^[A-Z][A-Za-z0-9_]*$/.test(word)) return "typeName"
      if (isCall) return wasDot ? "propertyName.function" : "variableName.function"
      if (wasDot) return "propertyName"
      return "variableName"
    }

    // Multi-character operators
    if (stream.match(/^(?:->|=>|\.\.=|\.\.|\?\?|\?\.|>>>=|<<=|>>=|==|!=|<=|>=|>>>|<<|>>|[-+*/%&|^]=)/)) {
      state.afterDot = false
      state.expectNamespace = false
      return "operator"
    }

    const ch = stream.next()!
    if (ch === ".") {
      if (!state.expectNamespace) state.afterDot = true
      return "punctuation"
    }
    state.afterDot = false
    state.expectNamespace = false
    if ("()[]".includes(ch)) return "bracket"
    if (",;:".includes(ch)) return "punctuation"
    if ("+-*/%&|^~<>!=?".includes(ch)) return "operator"
    return null
  },
  languageData: {
    commentTokens: { line: "//" },
    closeBrackets: { brackets: ["(", "[", "{", '"', "'"] },
  },
})

export function calx(): LanguageSupport {
  return new LanguageSupport(calxLang)
}
