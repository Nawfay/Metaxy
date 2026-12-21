import { Terminal } from "lucide-react"
import { cn } from "@/lib/utils"

/**
 * Lowkey, desaturated palette matching FileIcon.tsx & Metaxy's Aporia aesthetic.
 * Every class is a static literal so Tailwind JIT emits both light & dark tokens.
 */
const CLI_TONE = {
  claude: "text-[#b56648]/85 dark:text-[#d98c6f]/80",
  codex: "text-[#525eb3]/85 dark:text-[#8692e0]/80",
  agy: "text-[#4d6ca8]/85 dark:text-[#7e9ed6]/80",
  shell: "text-muted-foreground/80",
} as const

type IconProps = { className?: string }

const svgBase = "h-3.5 w-3.5 shrink-0"

const CLAUDE_RAYS: readonly [number, number][] = [
  [8, 1.9],
  [11.65, 3.35],
  [13.85, 6.4],
  [13.35, 9.9],
  [11.2, 13.0],
  [7.6, 13.95],
  [4.4, 12.6],
  [2.05, 9.6],
  [2.55, 5.8],
  [4.7, 3.05],
]

/** Lowkey Claude Code organic sunburst/asterisk mark. */
function ClaudeMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, CLI_TONE.claude, className)} aria-hidden="true">
      {CLAUDE_RAYS.map(([x, y], i) => (
        <line
          key={i}
          x1="8"
          y1="8"
          x2={x}
          y2={y}
          stroke="currentColor"
          strokeWidth="1.45"
          strokeLinecap="round"
        />
      ))}
      <circle cx="8" cy="8" r="1.45" fill="currentColor" />
    </svg>
  )
}

/** OpenAI Codex 6-lobe cloud outline with centered >_ prompt. */
const CODEX_CLOUD =
  "M10.73 3.28A3.05 3.05 0 0 1 13.45 8.00A3.05 3.05 0 0 1 10.73 12.72A3.05 3.05 0 0 1 5.27 12.72A3.05 3.05 0 0 1 2.55 8.00A3.05 3.05 0 0 1 5.27 3.28A3.05 3.05 0 0 1 10.73 3.28Z"

function CodexMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, CLI_TONE.codex, className)} aria-hidden="true">
      <path
        d={CODEX_CLOUD}
        fill="currentColor"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.18"
        strokeLinejoin="round"
      />
      <path
        d="M5.35 6.05L7.35 8L5.35 9.95M8.45 9.95H10.65"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Minimalist Antigravity (AGY) sweeping upward arch chevron. */
function AgyMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, CLI_TONE.agy, className)} aria-hidden="true">
      <path
        d="M2.3 13.15C4.15 12.65 5.65 3.35 8 2.45C10.35 3.35 11.85 12.65 13.7 13.15C12.2 13.25 11.05 11.95 10.1 10.45C9.4 9.25 8.8 8.65 8 8.65C7.2 8.65 6.6 9.25 5.9 10.45C4.95 11.95 3.8 13.25 2.3 13.15Z"
        fill="currentColor"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function normalizeCliId(id?: string): "claude" | "codex" | "agy" | "shell" {
  if (!id) return "shell"
  const raw = id.trim().split(/[/\\]/).pop()?.toLowerCase() ?? ""
  if (raw === "claude" || raw.startsWith("claude-")) return "claude"
  if (raw === "codex" || raw.startsWith("codex-")) return "codex"
  if (raw === "agy" || raw === "antigravity" || raw.startsWith("agy-")) return "agy"
  return "shell"
}

export function CliIcon({ id, className }: { id?: string; className?: string }) {
  switch (normalizeCliId(id)) {
    case "claude":
      return <ClaudeMark className={className} />
    case "codex":
      return <CodexMark className={className} />
    case "agy":
      return <AgyMark className={className} />
    default:
      return <Terminal className={cn(svgBase, CLI_TONE.shell, className)} />
  }
}
