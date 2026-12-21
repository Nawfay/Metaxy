import { useEffect, useState } from "react"
import { editor } from "@/editor/controller"
import { useStore } from "@/store"

/** Live sandboxed HTML preview with a short typing debounce so edits don't flash the iframe every keystroke. */
export function HtmlView({ path, reloadTick }: { path: string; reloadTick: number }) {
  const editTick = useStore((s) => s.editTick)
  const [srcDoc, setSrcDoc] = useState(() => editor.getText(path))

  // Immediate update when switching files or pressing manual reload.
  useEffect(() => {
    setSrcDoc(editor.getText(path))
  }, [path, reloadTick])

  // Debounced update while typing or receiving external agent edits.
  useEffect(() => {
    const t = setTimeout(() => {
      setSrcDoc(editor.getText(path))
    }, 180)
    return () => clearTimeout(t)
  }, [path, editTick])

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
