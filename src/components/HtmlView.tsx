import { useEffect, useRef, useState } from "react"
import { editor } from "@/editor/controller"
import { useStore } from "@/store"

/** Live sandboxed HTML preview with a short typing debounce so edits don't flash the iframe every keystroke. */
export function HtmlView({ path, reloadTick }: { path: string; reloadTick: number }) {
  const editTick = useStore((s) => s.editTick)
  const [srcDoc, setSrcDoc] = useState(() => editor.getText(path))
  const prevRef = useRef({ path, reloadTick })

  // Immediate update when switching files or pressing manual reload; debounced while typing or receiving external edits.
  useEffect(() => {
    const immediate = prevRef.current.path !== path || prevRef.current.reloadTick !== reloadTick
    prevRef.current = { path, reloadTick }
    if (immediate) {
      setSrcDoc(editor.getText(path))
      return
    }
    const t = setTimeout(() => {
      const next = editor.getText(path)
      setSrcDoc((prev) => (prev === next ? prev : next))
    }, 180)
    return () => clearTimeout(t)
  }, [path, reloadTick, editTick])

  return (
    <div className="h-full w-full bg-white">
      <iframe
        key={`${path}:${reloadTick}`}
        title={path}
        srcDoc={srcDoc}
        sandbox="allow-scripts allow-forms allow-modals allow-popups"
        className="h-full w-full border-0 bg-white"
      />
    </div>
  )
}
