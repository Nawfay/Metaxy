import { LanguageSupport, StreamLanguage, type StringStream } from "@codemirror/language"

/* -------------------------------------------------------------------------- */
/*  GDScript (.gd)                                                            */
/* -------------------------------------------------------------------------- */

const GD_KEYWORDS = new Set([
  "func",
  "class",
  "class_name",
  "extends",
  "signal",
  "enum",
  "const",
  "var",
  "static",
  "if",
  "elif",
  "else",
  "for",
  "while",
  "match",
  "when",
  "break",
  "continue",
  "pass",
  "return",
  "await",
  "yield",
  "and",
  "or",
  "not",
  "in",
  "is",
  "as",
  "assert",
  "breakpoint",
  "preload",
  "load",
  "super",
  "self",
  "set",
  "get",
  "abstract",
  "trait",
])

const GD_TYPES = new Set([
  "void",
  "bool",
  "int",
  "float",
  "String",
  "StringName",
  "NodePath",
  "Vector2",
  "Vector2i",
  "Vector3",
  "Vector3i",
  "Vector4",
  "Vector4i",
  "Rect2",
  "Rect2i",
  "Transform2D",
  "Transform3D",
  "Plane",
  "Quaternion",
  "AABB",
  "Basis",
  "Projection",
  "Color",
  "RID",
  "Object",
  "Callable",
  "Signal",
  "Dictionary",
  "Array",
  "Variant",
  "PackedByteArray",
  "PackedInt32Array",
  "PackedInt64Array",
  "PackedFloat32Array",
  "PackedFloat64Array",
  "PackedStringArray",
  "PackedVector2Array",
  "PackedVector3Array",
  "PackedColorArray",
  "PackedVector4Array",
])

const GD_CONSTANTS = new Set(["PI", "TAU", "INF", "NAN"])

type GdState = {
  triple: '"""' | "'''" | null
  expectFunc: boolean
  expectClass: boolean
  afterDot: boolean
  endsWithColon: boolean
  lastIndent: number
}

function readQuoted(stream: StringStream, quote: string, raw = false): void {
  while (!stream.eol()) {
    const ch = stream.next()
    if (!raw && ch === "\\") {
      stream.next()
      continue
    }
    if (ch === quote) break
  }
}

const gdscriptLang = StreamLanguage.define<GdState>({
  name: "gdscript",
  startState: () => ({
    triple: null,
    expectFunc: false,
    expectClass: false,
    afterDot: false,
    endsWithColon: false,
    lastIndent: 0,
  }),
  copyState: (s) => ({ ...s }),
  indent(state, _textAfter, cx) {
    if (state.endsWithColon) return state.lastIndent + cx.unit
    return null
  },
  token(stream, state) {
    if (stream.sol()) {
      state.lastIndent = stream.indentation()
      state.endsWithColon = false
      state.afterDot = false
    }

    if (state.triple) {
      const end = state.triple
      while (!stream.eol()) {
        if (stream.match(end)) {
          state.triple = null
          break
        }
        if (stream.next() === "\\") stream.next()
      }
      return "string"
    }

    if (stream.eatSpace()) return null

    // Comments (# and ## doc comments)
    if (stream.peek() === "#") {
      const isDoc = stream.match(/^##/)
      stream.skipToEnd()
      return isDoc ? "docComment" : "comment"
    }

    // Any real token clears endsWithColon unless this token itself is `:`
    state.endsWithColon = false

    // Godot 4 annotations: @export, @onready, @tool, @rpc, etc.
    if (stream.match(/^@[A-Za-z_]\w*/)) {
      state.expectFunc = false
      state.expectClass = false
      state.afterDot = false
      return "attributeName"
    }

    // Triple-quoted strings
    if (stream.match('"""')) {
      state.triple = '"""'
      state.expectFunc = false
      state.expectClass = false
      state.afterDot = false
      return "string"
    }
    if (stream.match("'''")) {
      state.triple = "'''"
      state.expectFunc = false
      state.expectClass = false
      state.afterDot = false
      return "string"
    }

    // Raw strings: r"..." / r'...'
    if (stream.match(/^r(?=["'])/)) {
      const q = stream.next()!
      readQuoted(stream, q, true)
      state.afterDot = false
      return "string"
    }

    // NodePath (^"..."), StringName (&"..."), quoted node refs ($"...", %"..."), bare node refs ($Node/Path, %Unique)
    if (stream.match(/^[\^&$%](?=["'])/)) {
      const q = stream.next()!
      readQuoted(stream, q)
      state.afterDot = false
      return "string.special"
    }
    if (stream.match(/^[$%](?:\.\.\/)*[A-Za-z_]\w*(?:\/[A-Za-z_]\w*)*/)) {
      state.afterDot = false
      return "string.special"
    }

    // Regular strings
    const peek = stream.peek()
    if (peek === '"' || peek === "'") {
      stream.next()
      readQuoted(stream, peek)
      state.expectFunc = false
      state.expectClass = false
      state.afterDot = false
      return "string"
    }

    // Numbers: hex, binary, float, int
    if (
      stream.match(/^0[xX][0-9a-fA-F_]+/) ||
      stream.match(/^0[bB][01_]+/) ||
      stream.match(/^(?:\d[\d_]*\.(?:\d[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?/) ||
      stream.match(/^\d[\d_]*(?:[eE][+-]?\d[\d_]*)?/)
    ) {
      state.afterDot = false
      return "number"
    }

    // Identifiers & keywords
    if (stream.match(/^[A-Za-z_]\w*/)) {
      const word = stream.current()
      const wasFunc = state.expectFunc
      const wasClass = state.expectClass
      const wasDot = state.afterDot
      state.expectFunc = false
      state.expectClass = false
      state.afterDot = false

      if (wasFunc) return "variableName.function"
      if (wasClass) return "className"

      if (!wasDot) {
        if (word === "true" || word === "false") return "bool"
        if (word === "null") return "null"
        if (GD_CONSTANTS.has(word)) return "variableName.constant"
        if (GD_KEYWORDS.has(word)) {
          if (word === "func") state.expectFunc = true
          else if (word === "class" || word === "class_name" || word === "extends") state.expectClass = true
          return "keyword"
        }
        if (GD_TYPES.has(word)) return "typeName"
      }

      const isCall = /^\s*\(/.test(stream.string.slice(stream.pos))
      if (isCall) {
        if (!wasDot && /^[A-Z][A-Za-z0-9]*$/.test(word)) return "typeName"
        return wasDot ? "propertyName.function" : "variableName.function"
      }
      if (/^[A-Z][A-Z0-9_]+$/.test(word)) return "variableName.constant"
      if (wasDot) return "propertyName"
      if (/^[A-Z][A-Za-z0-9]*$/.test(word)) return "typeName"
      return "variableName"
    }

    // Multi-char operators
    if (stream.match(/^(?:->|:=|==|!=|<=|>=|<<=|>>=|<<|>>|\*\*|\&\&|\|\||[+\-*/%&|^]=)/)) {
      state.afterDot = false
      return "operator"
    }

    const ch = stream.next()!
    if (ch === ".") {
      state.afterDot = true
      return "punctuation"
    }
    state.afterDot = false
    if (ch === ":") {
      state.endsWithColon = true
      return "punctuation"
    }
    if ("()[]{}".includes(ch)) return "bracket"
    if (",;".includes(ch)) return "punctuation"
    if ("+-*/%&|^~<>!=".includes(ch)) return "operator"
    return null
  },
  languageData: {
    commentTokens: { line: "#" },
    closeBrackets: { brackets: ["(", "[", "{", '"', "'"] },
  },
})

/* -------------------------------------------------------------------------- */
/*  GDShader (.gdshader, .gdshaderinc) & GLSL                                 */
/* -------------------------------------------------------------------------- */

const SHADER_KEYWORDS = new Set([
  "shader_type",
  "render_mode",
  "group_uniforms",
  "uniform",
  "global",
  "instance",
  "varying",
  "const",
  "struct",
  "in",
  "out",
  "inout",
  "flat",
  "smooth",
  "lowp",
  "mediump",
  "highp",
  "precision",
  "if",
  "else",
  "for",
  "while",
  "do",
  "switch",
  "case",
  "default",
  "break",
  "continue",
  "return",
  "discard",
  "layout",
  "buffer",
  "shared",
  "coherent",
  "volatile",
  "restrict",
  "readonly",
  "writeonly",
])

const SHADER_TYPES = new Set([
  "void",
  "bool",
  "int",
  "uint",
  "float",
  "double",
  "bvec2",
  "bvec3",
  "bvec4",
  "ivec2",
  "ivec3",
  "ivec4",
  "uvec2",
  "uvec3",
  "uvec4",
  "vec2",
  "vec3",
  "vec4",
  "dvec2",
  "dvec3",
  "dvec4",
  "mat2",
  "mat3",
  "mat4",
  "mat2x2",
  "mat2x3",
  "mat2x4",
  "mat3x2",
  "mat3x3",
  "mat3x4",
  "mat4x2",
  "mat4x3",
  "mat4x4",
  "sampler2D",
  "isampler2D",
  "usampler2D",
  "sampler2DArray",
  "isampler2DArray",
  "usampler2DArray",
  "sampler3D",
  "isampler3D",
  "usampler3D",
  "samplerCube",
  "samplerCubeArray",
  "samplerExternalOES",
])

const SHADER_HINTS = new Set([
  "spatial",
  "canvas_item",
  "particles",
  "sky",
  "fog",
  "source_color",
  "hint_color",
  "hint_range",
  "hint_enum",
  "hint_default_white",
  "hint_default_black",
  "hint_default_transparent",
  "hint_anisotropy",
  "hint_normal",
  "hint_roughness_r",
  "hint_roughness_g",
  "hint_roughness_b",
  "hint_roughness_a",
  "hint_roughness_normal",
  "hint_roughness_gray",
  "hint_screen_texture",
  "hint_depth_texture",
  "hint_normal_roughness_texture",
  "filter_nearest",
  "filter_linear",
  "filter_nearest_mipmap",
  "filter_linear_mipmap",
  "filter_nearest_mipmap_anisotropic",
  "filter_linear_mipmap_anisotropic",
  "repeat_enable",
  "repeat_disable",
  "blend_mix",
  "blend_add",
  "blend_sub",
  "blend_mul",
  "cull_back",
  "cull_front",
  "cull_disabled",
  "unshaded",
  "depth_draw_opaque",
  "depth_draw_always",
  "depth_draw_never",
  "depth_prepass_alpha",
  "depth_test_disabled",
  "world_vertex_coords",
  "skip_vertex_transform",
  "diffuse_burley",
  "diffuse_lambert",
  "diffuse_lambert_wrap",
  "diffuse_toon",
  "specular_schlick_ggx",
  "specular_toon",
  "specular_disabled",
])

type ShaderState = {
  inBlockComment: boolean
  afterDot: boolean
}

const gdshaderLang = StreamLanguage.define<ShaderState>({
  name: "gdshader",
  startState: () => ({ inBlockComment: false, afterDot: false }),
  copyState: (s) => ({ ...s }),
  token(stream, state) {
    if (state.inBlockComment) {
      while (!stream.eol()) {
        if (stream.match("*/")) {
          state.inBlockComment = false
          break
        }
        stream.next()
      }
      return "blockComment"
    }

    if (stream.eatSpace()) return null

    // Comments
    if (stream.match("//")) {
      stream.skipToEnd()
      return "lineComment"
    }
    if (stream.match("/*")) {
      state.inBlockComment = true
      return "blockComment"
    }

    // Preprocessor (#include, #define, #ifdef, ...)
    if (stream.match(/^#[A-Za-z_]\w*/)) {
      state.afterDot = false
      return "meta"
    }

    // Strings (e.g. #include "res://...")
    if (stream.peek() === '"') {
      stream.next()
      readQuoted(stream, '"')
      state.afterDot = false
      return "string"
    }

    // Numbers
    if (
      stream.match(/^0[xX][0-9a-fA-F]+[uU]?/) ||
      stream.match(/^(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?[fF]?/) ||
      stream.match(/^\d+(?:[eE][+-]?\d+)?[uUfF]?/)
    ) {
      state.afterDot = false
      return "number"
    }

    // Identifiers
    if (stream.match(/^[A-Za-z_]\w*/)) {
      const word = stream.current()
      const wasDot = state.afterDot
      state.afterDot = false

      if (!wasDot) {
        if (word === "true" || word === "false") return "bool"
        if (SHADER_KEYWORDS.has(word)) return "keyword"
        if (SHADER_TYPES.has(word)) return "typeName"
        if (SHADER_HINTS.has(word)) return "attributeName"
      }

      if (/^[A-Z][A-Z0-9_]+$/.test(word) || word === "E") return "variableName.constant"
      const isCall = /^\s*\(/.test(stream.string.slice(stream.pos))
      if (isCall) return wasDot ? "propertyName.function" : "variableName.function"
      if (wasDot) return "propertyName"
      return "variableName"
    }

    if (stream.match(/^(?:==|!=|<=|>=|&&|\|\||<<|>>|\+\+|--|[+\-*/%&|^]=)/)) {
      state.afterDot = false
      return "operator"
    }

    const ch = stream.next()!
    if (ch === ".") {
      state.afterDot = true
      return "punctuation"
    }
    state.afterDot = false
    if ("()[]{}".includes(ch)) return "bracket"
    if (",;:?".includes(ch)) return "punctuation"
    if ("+-*/%&|^~<>!=".includes(ch)) return "operator"
    return null
  },
  languageData: {
    commentTokens: { line: "//", block: { open: "/*", close: "*/" } },
    closeBrackets: { brackets: ["(", "[", "{", '"'] },
  },
})

/* -------------------------------------------------------------------------- */
/*  Godot Scene / Resource / Config (.tscn, .tres, .godot, .import, .uid)     */
/* -------------------------------------------------------------------------- */

type ResState = {
  inHeader: boolean
  headerStart: boolean
}

const godotResourceLang = StreamLanguage.define<ResState>({
  name: "godot-resource",
  startState: () => ({ inHeader: false, headerStart: false }),
  copyState: (s) => ({ ...s }),
  token(stream, state) {
    if (stream.sol()) {
      state.inHeader = false
      state.headerStart = false
    }

    if (stream.eatSpace()) return null

    // Comments (; or #)
    if (!state.inHeader && (stream.peek() === ";" || stream.peek() === "#")) {
      stream.skipToEnd()
      return "comment"
    }

    // Section header start `[gd_scene ...]` / `[node ...]` / `[application]`
    if (stream.sol() && stream.peek() === "[") {
      stream.next()
      state.inHeader = true
      state.headerStart = true
      return "bracket"
    }
    if (state.inHeader && stream.peek() === "]") {
      stream.next()
      state.inHeader = false
      state.headerStart = false
      return "bracket"
    }

    // Bare Godot URI (e.g. .uid files containing `uid://...`)
    if (stream.match(/^(?:uid|res|user):\/\/[^\s"'(),\]]+/)) {
      return "string.special"
    }

    // Quoted strings (including NodePath &"..." / ^"...")
    if (stream.match(/^[&^](?=")/)) {
      stream.next()
      readQuoted(stream, '"')
      return "string.special"
    }
    if (stream.peek() === '"') {
      stream.next()
      readQuoted(stream, '"')
      return "string"
    }

    // Inside `[header attr=val ...]`
    if (state.inHeader) {
      if (state.headerStart && stream.match(/^[A-Za-z_][\w.-]*/)) {
        state.headerStart = false
        return "tagName"
      }
      if (stream.match(/^[A-Za-z_][\w./:-]*(?=\s*=)/)) {
        return "attributeName"
      }
    }

    // Property key at start of line: `config/name=...` or `transform = ...`
    if (stream.sol() && stream.match(/^[A-Za-z_][\w./:-]*(?=\s*=)/)) {
      return "propertyName"
    }

    // Numbers
    if (
      stream.match(/^0[xX][0-9a-fA-F]+/) ||
      stream.match(/^-?(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?/) ||
      stream.match(/^-?\d+(?:[eE][+-]?\d+)?/)
    ) {
      return "number"
    }

    // Identifiers: booleans, null, Variant constructors (Transform3D, Vector3, ExtResource, ...)
    if (stream.match(/^[A-Za-z_]\w*/)) {
      const word = stream.current()
      if (word === "true" || word === "false") return "bool"
      if (word === "null") return "null"
      if (word === "inf" || word === "nan" || word === "INF" || word === "NAN") return "number"
      if (/^[A-Z][A-Za-z0-9_]*$/.test(word)) return "typeName"
      return "variableName"
    }

    const ch = stream.next()!
    if ("()[]{}".includes(ch)) return "bracket"
    if (ch === "=") return "operator"
    if (",;:".includes(ch)) return "punctuation"
    return null
  },
  languageData: {
    commentTokens: { line: ";" },
    closeBrackets: { brackets: ["(", "[", "{", '"'] },
  },
})

export function gdscript(): LanguageSupport {
  return new LanguageSupport(gdscriptLang)
}

export function gdshader(): LanguageSupport {
  return new LanguageSupport(gdshaderLang)
}

export function godotResource(): LanguageSupport {
  return new LanguageSupport(godotResourceLang)
}
