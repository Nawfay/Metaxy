import { Moon, Sun } from "lucide-react"
import { Button } from "@/components/ui/button"
import { setTheme, useStore } from "@/store"

export function ThemeToggle() {
  const dark = useStore((s) => s.dark)
  return (
    <Button size="icon" onClick={() => setTheme(!dark)} aria-label="Toggle theme" title="Toggle theme" className="relative">
      <Sun className="rotate-0 scale-100 transition-all dark:-rotate-90 dark:scale-0" />
      <Moon className="absolute rotate-90 scale-0 transition-all dark:rotate-0 dark:scale-100" />
    </Button>
  )
}
