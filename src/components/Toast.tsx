import { cn } from "@/lib/utils"
import { set, useStore } from "@/store"

export function Toast() {
  const toast = useStore((s) => s.toast)
  if (!toast) return null
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-5 z-[60] flex justify-center px-4">
      <div
        className={cn(
          "pointer-events-auto flex max-w-xl items-center gap-3 rounded-lg border bg-background px-3.5 py-2 text-sm shadow-lg",
          toast.error && "border-destructive/40",
        )}
      >
        <span className={cn("selectable", toast.error ? "text-destructive" : "text-foreground")}>{toast.message}</span>
        {toast.action && (
          <button
            className="shrink-0 font-medium text-foreground underline-offset-2 hover:underline"
            onClick={() => {
              toast.action!.run()
              set({ toast: null })
            }}
          >
            {toast.action.label}
          </button>
        )}
        <button className="shrink-0 text-xs text-muted-foreground hover:text-foreground" onClick={() => set({ toast: null })}>
          ✕
        </button>
      </div>
    </div>
  )
}
