import { RangeSetBuilder, StateField, type EditorState, type Text } from "@codemirror/state"
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view"

/** One `<<<<<<< … >>>>>>>` block. Positions are document offsets. */
export type Conflict = {
  from: number
  to: number
  ours: [number, number]
  base: [number, number] | null
  theirs: [number, number]
  oursLabel: string
  theirsLabel: string
  markerLines: number[]
}

export function findConflicts(doc: Text): Conflict[] {
  const out: Conflict[] = []
  let cur: Partial<Conflict> & { markerLines: number[]; oursFrom?: number; baseFrom?: number; theirsFrom?: number } = { markerLines: [] }
  let state: "none" | "ours" | "base" | "theirs" = "none"
  for (let n = 1; n <= doc.lines; n++) {
    const line = doc.line(n)
    const text = line.text
    const next = Math.min(line.to + 1, doc.length)
    if (text.startsWith("<<<<<<<")) {
      cur = { from: line.from, oursFrom: next, oursLabel: text.slice(7).trim(), markerLines: [n] }
      state = "ours"
    } else if (state === "ours" && text.startsWith("|||||||")) {
      cur.ours = [cur.oursFrom!, line.from]
      cur.baseFrom = next
      cur.markerLines.push(n)
      state = "base"
    } else if ((state === "ours" || state === "base") && /^=======\s*$/.test(text)) {
      if (state === "ours") cur.ours = [cur.oursFrom!, line.from]
      else cur.base = [cur.baseFrom!, line.from]
      cur.theirsFrom = next
      cur.markerLines.push(n)
      state = "theirs"
    } else if (state === "theirs" && text.startsWith(">>>>>>>")) {
      cur.markerLines.push(n)
      out.push({
        from: cur.from!,
        to: line.to,
        ours: cur.ours!,
        base: cur.base ?? null,
        theirs: [cur.theirsFrom!, line.from],
        oursLabel: cur.oursLabel ?? "",
        theirsLabel: text.slice(7).trim(),
        markerLines: cur.markerLines,
      })
      state = "none"
    }
  }
  return out
}

export function conflictCount(state: EditorState) {
  return findConflicts(state.doc).length
}

type Choice = "ours" | "theirs" | "both" | "base"

function resolve(view: EditorView, c: Conflict, choice: Choice) {
  const doc = view.state.doc
  const slice = ([a, b]: [number, number]) => doc.sliceString(a, b)
  const text =
    choice === "ours"
      ? slice(c.ours)
      : choice === "theirs"
        ? slice(c.theirs)
        : choice === "base" && c.base
          ? slice(c.base)
          : slice(c.ours) + slice(c.theirs)
  const to = Math.min(c.to + 1, doc.length)
  view.dispatch({ changes: { from: c.from, to, insert: text }, userEvent: "input.resolve" })
}

class Bar extends WidgetType {
  constructor(readonly c: Conflict) {
    super()
  }
  eq(other: Bar) {
    return other.c.from === this.c.from && other.c.to === this.c.to
  }
  toDOM(view: EditorView) {
    const el = document.createElement("div")
    el.className = "cm-conflict-bar"
    const label = (text: string) => {
      const s = document.createElement("span")
      s.textContent = text
      el.append(s)
    }
    const button = (text: string, choice: Choice, title: string) => {
      const b = document.createElement("button")
      b.textContent = text
      b.title = title
      b.onmousedown = (e) => {
        e.preventDefault()
        // Positions may have shifted since render; re-find this block.
        const fresh = findConflicts(view.state.doc).find((x) => x.from === this.c.from) ?? this.c
        resolve(view, fresh, choice)
      }
      el.append(b)
    }
    button("keep current", "ours", `keep the ${this.c.oursLabel || "current"} side`)
    button("keep incoming", "theirs", `keep the ${this.c.theirsLabel || "incoming"} side`)
    button("keep both", "both", "keep current, then incoming")
    if (this.c.base) button("keep original", "base", "drop both sides and keep what was there before")
    label(`current: ${this.c.oursLabel || "HEAD"} · incoming: ${this.c.theirsLabel || "?"}`)
    return el
  }
  ignoreEvent() {
    return true
  }
}

function build(state: EditorState): DecorationSet {
  const conflicts = findConflicts(state.doc)
  if (conflicts.length === 0) return Decoration.none
  const b = new RangeSetBuilder<Decoration>()
  const doc = state.doc
  for (const c of conflicts) {
    b.add(c.from, c.from, Decoration.widget({ widget: new Bar(c), side: -1, block: true }))
    const first = doc.lineAt(c.from).number
    const last = doc.lineAt(c.to).number
    for (let n = first; n <= last; n++) {
      const line = doc.line(n)
      let cls = "cm-conflict-theirs"
      if (c.markerLines.includes(n)) cls = "cm-conflict-marker"
      else if (line.from >= c.ours[0] && line.from < c.ours[1]) cls = "cm-conflict-ours"
      else if (c.base && line.from >= c.base[0] && line.from < c.base[1]) cls = "cm-conflict-base"
      b.add(line.from, line.from, Decoration.line({ class: cls }))
    }
  }
  return b.finish()
}

/** Inline merge-conflict resolution: tinted sides plus keep current / incoming / both. */
export const conflictField = StateField.define<DecorationSet>({
  create: build,
  update(deco, tr) {
    return tr.docChanged ? build(tr.state) : deco
  },
  provide: (f) => EditorView.decorations.from(f),
})
