import { HighlightStyle, syntaxHighlighting } from "@codemirror/language"
import { EditorView } from "@codemirror/view"
import { tags as t } from "@lezer/highlight"

const v = (name: string) => `hsl(var(--${name}))`

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.modifier], color: v("syn-keyword") },
  { tag: [t.string, t.special(t.string), t.regexp, t.character], color: v("syn-string") },
  { tag: [t.number, t.bool, t.null, t.atom, t.constant(t.name), t.standard(t.name)], color: v("syn-number") },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: v("syn-comment"), fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName], color: v("syn-function") },
  { tag: [t.typeName, t.className, t.namespace, t.definition(t.typeName)], color: v("syn-type") },
  { tag: [t.propertyName, t.attributeName], color: v("syn-property") },
  { tag: [t.tagName], color: v("syn-function") },
  { tag: [t.punctuation, t.bracket, t.operator, t.separator], color: v("syn-punct") },
  { tag: t.heading, fontWeight: "600", color: v("foreground") },
  { tag: t.strong, fontWeight: "600" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.link, textDecoration: "underline" },
  { tag: [t.meta, t.processingInstruction], color: v("muted-foreground") },
  { tag: t.invalid, color: v("destructive") },
])

const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "12.5px", backgroundColor: v("editor-bg"), color: v("foreground") },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace',
    lineHeight: "1.55",
  },
  ".cm-content": { padding: "8px 0 40vh", caretColor: v("foreground") },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: v("foreground") },
  ".cm-gutters": {
    backgroundColor: v("editor-gutter"),
    borderRight: `1px solid hsl(var(--border) / 0.65)`,
    color: "hsl(var(--muted-foreground) / 0.55)",
  },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 10px 0 14px", minWidth: "40px" },
  ".cm-activeLine": { backgroundColor: "hsl(var(--muted) / 0.55)" },
  ".cm-activeLineGutter": { backgroundColor: "hsl(var(--muted) / 0.55)", color: v("foreground") },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "hsl(var(--muted-foreground) / 0.25) !important",
  },
  ".cm-selectionMatch": { backgroundColor: "hsl(var(--muted-foreground) / 0.16)" },
  ".cm-matchingBracket, &.cm-focused .cm-matchingBracket": {
    backgroundColor: "hsl(var(--muted-foreground) / 0.2)",
    outline: "none",
  },
  ".cm-foldGutter .cm-gutterElement": { padding: "0 4px", color: "hsl(var(--muted-foreground) / 0.6)" },
  ".cm-foldPlaceholder": { backgroundColor: v("muted"), border: "none", color: v("muted-foreground") },
  ".cm-tooltip": {
    backgroundColor: v("background"),
    border: `1px solid ${v("border")}`,
    borderRadius: "6px",
    overflow: "hidden",
  },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: v("accent"), color: v("foreground") },
  ".cm-panels": { backgroundColor: v("background"), color: v("foreground") },
  ".cm-panels.cm-panels-top": { borderBottom: `1px solid ${v("border")}` },
  ".cm-panels.cm-panels-bottom": { borderTop: `1px solid ${v("border")}` },
  ".cm-search": { fontSize: "12px", padding: "6px 10px" },
  ".cm-search input, .cm-search button": { borderRadius: "5px", fontSize: "12px" },
  ".cm-textfield": { border: `1px solid ${v("border")}`, backgroundColor: v("background") },
  ".cm-button": { backgroundImage: "none", backgroundColor: v("muted"), border: `1px solid ${v("border")}` },
  ".cm-searchMatch": { backgroundColor: "hsl(var(--warning) / 0.25)" },
  ".cm-searchMatch-selected": { backgroundColor: "hsl(var(--warning) / 0.5)" },
})

export const editorTheme = [theme, syntaxHighlighting(highlight)]
