import { useRef, useState } from "react"

export type TabDrag = {
  fromIndex: number
  label: string
  x: number
  y: number
}

/**
 * Pointer-based horizontal tab drag-to-reorder.
 * Works reliably inside Tauri WKWebView where HTML5 `draggable` is intercepted.
 */
export function useTabReorder(
  containerRef: React.RefObject<HTMLElement | null>,
  onMove: (fromIndex: number, toIndex: number) => void,
  onDragOut?: (fromIndex: number) => void,
) {
  const [drag, setDrag] = useState<TabDrag | null>(null)
  const [insertIndex, setInsertIndex] = useState<number | null>(null)
  const suppressClickRef = useRef(false)

  const startDrag = (e: React.PointerEvent, fromIndex: number, label: string) => {
    if (e.button !== 0) return
    const targetEl = e.target as HTMLElement | null
    if (targetEl?.closest("button, input")) return

    const startX = e.clientX
    const startY = e.clientY
    let dragging = false
    let latestInsert: number | null = null

    const computeInsert = (clientX: number): number | null => {
      const container = containerRef.current
      if (!container) return null
      const items = [...container.querySelectorAll<HTMLElement>("[data-reorder-idx]")]
      if (items.length <= 1) return null
      for (let i = 0; i < items.length; i++) {
        const rect = items[i].getBoundingClientRect()
        if (clientX < rect.left + rect.width / 2) return i
      }
      return items.length
    }

    const cleanup = () => {
      window.removeEventListener("pointermove", onMoveEv)
      window.removeEventListener("pointerup", onUp)
      window.removeEventListener("pointercancel", onCancel)
      window.removeEventListener("keydown", onKey)
      document.body.style.userSelect = ""
      setDrag(null)
      setInsertIndex(null)
    }

    const onCancel = () => {
      cleanup()
      setTimeout(() => {
        suppressClickRef.current = false
      }, 0)
    }

    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") onCancel()
    }

    const onMoveEv = (ev: PointerEvent) => {
      if (!dragging) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return
        dragging = true
        suppressClickRef.current = true
        document.body.style.userSelect = "none"
      }

      if (onDragOut) {
        const rect = containerRef.current?.getBoundingClientRect()
        const outsideBarY = rect ? ev.clientY < rect.top - 24 || ev.clientY > rect.bottom + 32 : Math.abs(ev.clientY - startY) > 36
        const nearEdge =
          ev.clientX <= 10 ||
          ev.clientX >= window.innerWidth - 10 ||
          ev.clientY <= 10 ||
          ev.clientY >= window.innerHeight - 10
        if (outsideBarY || nearEdge) {
          cleanup()
          setTimeout(() => {
            suppressClickRef.current = false
          }, 0)
          onDragOut(fromIndex)
          return
        }
      }

      setDrag({ fromIndex, label, x: ev.clientX, y: ev.clientY })
      const slot = computeInsert(ev.clientX)
      latestInsert = slot
      setInsertIndex(slot)
    }

    const onUp = () => {
      const wasDragging = dragging
      const slot = latestInsert
      cleanup()
      if (wasDragging) {
        setTimeout(() => {
          suppressClickRef.current = false
        }, 0)
      }
      if (wasDragging && slot !== null) {
        const toIndex = slot > fromIndex ? slot - 1 : slot
        if (toIndex !== fromIndex) onMove(fromIndex, toIndex)
      }
    }

    window.addEventListener("pointermove", onMoveEv)
    window.addEventListener("pointerup", onUp)
    window.addEventListener("pointercancel", onCancel)
    window.addEventListener("keydown", onKey)
  }

  return { drag, insertIndex, suppressClickRef, startDrag }
}
