import { useEffect, type ReactNode } from "react"
import { cn } from "@/lib/utils"

export function Modal({
  onClose,
  children,
  width = 460,
  className,
}: {
  onClose: () => void
  children: ReactNode
  width?: number
  className?: string
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [onClose])

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/10 pt-[12vh] dark:bg-black/40"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        style={{ width }}
        className={cn("flex max-h-[72vh] flex-col overflow-hidden rounded-xl border bg-background shadow-2xl", className)}
      >
        {children}
      </div>
    </div>
  )
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-muted-foreground/70">{hint}</span>}
    </label>
  )
}

export const inputClass =
  "w-full rounded-md border bg-background px-2.5 py-1.5 text-sm placeholder:text-muted-foreground/50 focus:outline-none focus:ring-1 focus:ring-ring"

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded border px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground/70">{children}</kbd>
  )
}
