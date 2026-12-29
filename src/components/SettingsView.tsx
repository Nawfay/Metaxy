import {
  ArrowLeft,
  Code2,
  Command,
  GitBranch,
  Keyboard,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  TerminalSquare,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react"
import { useEffect, useState } from "react"
import { CliIcon } from "@/components/CliIcon"
import { Button } from "@/components/ui/button"
import { Field, Kbd, inputClass } from "@/components/ui/modal"
import { api, type LandStrategy } from "@/lib/api"
import { DEFAULT_CLIS, getClis, getRepoSettings, resetClis, saveClis, saveRepoSettings, type Cli, type CliDiscoverKind } from "@/lib/clis"
import {
  KEYBIND_DEFS,
  KEYBIND_GROUPS,
  eventToAccelerator,
  formatAccelerator,
  resetAllKeybinds,
  resetKeybind,
  setKeybind,
  useKeybinds,
  type KeybindId,
} from "@/lib/keybinds"
import { DEFAULT_HIDDEN_PATTERNS, DEFAULT_PREFS, type CursorStyle, type PreviewMode } from "@/lib/settings"
import { cn, storage } from "@/lib/utils"
import { setMenuAcceleratorsPaused } from "@/menu"
import { get, resetPrefs, set, setTheme, toast, updatePrefs, useStore, type TerminalDock } from "@/store"
import { checkForUpdates } from "@/updater"
import { refreshGit, setTarget } from "@/workspace"

type SectionId = "general" | "editor" | "terminal" | "clis" | "git" | "shortcuts"

const SECTIONS: { id: SectionId; label: string; Icon: LucideIcon }[] = [
  { id: "general", label: "General", Icon: SlidersHorizontal },
  { id: "editor", label: "Editor", Icon: Code2 },
  { id: "terminal", label: "Terminal", Icon: TerminalSquare },
  { id: "clis", label: "Agent CLIs", Icon: Command },
  { id: "git", label: "Git & Worktrees", Icon: GitBranch },
  { id: "shortcuts", label: "Shortcuts", Icon: Keyboard },
]

function ToggleRow({
  label,
  description,
  checked,
  onChange,
}: {
  label: string
  description: string
  checked: boolean
  onChange: (next: boolean) => void
}) {
  return (
    <div className="flex items-center justify-between gap-6 py-3">
      <div className="min-w-0">
        <p className="text-sm text-foreground">{label}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={cn(
          "relative h-5 w-9 shrink-0 rounded-full border transition-colors",
          checked ? "border-foreground bg-foreground" : "border-border bg-muted",
        )}
      >
        <span
          className={cn(
            "block h-3.5 w-3.5 rounded-full transition-transform",
            checked ? "translate-x-[18px] bg-background" : "translate-x-[2px] bg-muted-foreground/70",
          )}
        />
      </button>
    </div>
  )
}

function ControlRow({
  label,
  description,
  children,
}: {
  label: string
  description: string
  children: React.ReactNode
}) {
  return (
    <div className="flex items-center justify-between gap-6 py-3">
      <div className="min-w-0">
        <p className="text-sm text-foreground">{label}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

function Segmented<T extends string | number>({
  value,
  options,
  onChange,
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
}) {
  return (
    <div className="inline-flex rounded-md border p-0.5 text-xs">
      {options.map((opt) => (
        <button
          key={String(opt.value)}
          type="button"
          onClick={() => onChange(opt.value)}
          className={cn(
            "rounded px-2.5 py-1 transition-colors",
            value === opt.value ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  )
}

function Stepper({
  value,
  min,
  max,
  step = 1,
  suffix = "px",
  onChange,
}: {
  value: number
  min: number
  max: number
  step?: number
  suffix?: string
  onChange: (v: number) => void
}) {
  const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n * 10) / 10))
  return (
    <div className="inline-flex items-center rounded-md border text-xs">
      <button
        type="button"
        disabled={value <= min}
        onClick={() => onChange(clamp(value - step))}
        className="px-2.5 py-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-30"
      >
        −
      </button>
      <span className="min-w-[48px] text-center font-mono tabular-nums text-foreground">
        {value}
        {suffix}
      </span>
      <button
        type="button"
        disabled={value >= max}
        onClick={() => onChange(clamp(value + step))}
        className="px-2.5 py-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-30"
      >
        +
      </button>
    </div>
  )
}

export function SettingsView() {
  const repo = useStore((s) => s.repo)
  const branches = useStore((s) => s.branches)
  const dark = useStore((s) => s.dark)
  const terminalDock = useStore((s) => s.terminalDock)
  const prefs = useStore((s) => s.prefs)

  const [section, setSection] = useState<SectionId>("general")
  const [clis, setClis] = useState<Cli[]>(getClis)
  const [clisDirty, setClisDirty] = useState(false)
  const [repoSettings, setRepoSettings] = useState(() => (repo ? getRepoSettings(repo.root) : null))
  const [repoDirty, setRepoDirty] = useState(false)
  const [landStrategy, setLandStrategy] = useState<LandStrategy>(() => storage.get("metaxy:landStrategy", "merge"))
  const [wtThen, setWtThen] = useState<string>(() => storage.get("metaxy:wtThen", "claude"))
  const [cliInstalled, setCliInstalled] = useState<boolean | null>(null)
  const keybinds = useKeybinds()
  const [recording, setRecording] = useState<KeybindId | null>(null)
  const [conflict, setConflict] = useState<string | null>(null)
  const [shortcutFilter, setShortcutFilter] = useState("")
  const [newHidden, setNewHidden] = useState("")

  useEffect(() => {
    void api.cliStatus().then((s) => setCliInstalled(s.installed)).catch(() => {})
  }, [])

  useEffect(() => {
    setRepoSettings(repo ? getRepoSettings(repo.root) : null)
    setRepoDirty(false)
  }, [repo?.root])

  useEffect(() => {
    setMenuAcceleratorsPaused(recording !== null)
    return () => setMenuAcceleratorsPaused(false)
  }, [recording])

  const close = () => {
    setRecording(null)
    setConflict(null)
    set({ settingsOpen: false })
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (recording) {
        e.preventDefault()
        e.stopPropagation()
        if (e.key === "Escape") {
          setRecording(null)
          setConflict(null)
          return
        }
        const accel = eventToAccelerator(e)
        if (!accel) return
        const dupe = KEYBIND_DEFS.find((d) => d.id !== recording && keybinds[d.id].toLowerCase() === accel.toLowerCase())
        if (dupe) {
          setConflict(`${formatAccelerator(accel)} is already used by "${dupe.label}"`)
          return
        }
        setKeybind(recording, accel)
        setRecording(null)
        setConflict(null)
        return
      }
      if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [recording, keybinds])

  const hasCustomKeybinds = KEYBIND_DEFS.some((d) => keybinds[d.id] !== d.defaultAccel)

  const patchCli = (i: number, p: Partial<Cli>) => {
    setClis((list) => list.map((c, j) => (j === i ? { ...c, ...p } : c)))
    setClisDirty(true)
  }

  const commitClis = () => {
    saveClis(clis)
    setClis(getClis())
    setClisDirty(false)
    toast("agent CLIs saved")
  }

  const commitRepoSettings = () => {
    if (!repo || !repoSettings) return
    saveRepoSettings(repo.root, repoSettings)
    if (repoSettings.target && repoSettings.target !== get().target) setTarget(repoSettings.target)
    else if (!repoSettings.target) {
      set({ target: null })
      void refreshGit()
    }
    setRepoDirty(false)
    toast("repo settings saved")
  }

  const hasCustomPrefs = JSON.stringify(prefs) !== JSON.stringify(DEFAULT_PREFS)

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-background">
      {/* Top bar aligned with Aporia/Metaxy header height & macOS traffic lights */}
      <header data-tauri-drag-region className="flex h-11 shrink-0 items-center gap-2 border-b pl-[88px] pr-3">
        <button
          type="button"
          onClick={close}
          className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back</span>
        </button>
        <span className="text-muted-foreground/30">/</span>
        <h1 className="text-sm font-medium">Settings</h1>
        <div data-tauri-drag-region className="flex-1 self-stretch" />
        <Kbd>Esc</Kbd>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Left navigation rail */}
        <nav className="flex w-52 shrink-0 flex-col gap-0.5 border-r p-2">
          {SECTIONS.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setSection(id)}
              className={cn(
                "flex h-8 items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] transition-colors",
                section === id ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
              )}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{label}</span>
            </button>
          ))}

          {hasCustomPrefs && (
            <button
              type="button"
              onClick={() => {
                resetPrefs()
                toast("preferences reset to defaults")
              }}
              className="mt-auto inline-flex h-8 items-center gap-2 rounded-md px-2.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset defaults</span>
            </button>
          )}
        </nav>

        {/* Main settings content */}
        <main className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
          <div className="mx-auto max-w-2xl">
            {section === "general" && (
              <div className="space-y-6">
                <div>
                  <h2 className="text-base font-medium">General</h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">Appearance, layout, and background session behavior.</p>
                </div>
                <div className="divide-y divide-border/60 border-t">
                  <ToggleRow
                    label="Dark mode"
                    description="Switch between dark and light monochrome appearance."
                    checked={dark}
                    onChange={(next) => setTheme(next)}
                  />
                  <ControlRow
                    label="Terminal dock position"
                    description="Place the terminal pane beside or underneath the editor."
                  >
                    <Segmented<TerminalDock>
                      value={terminalDock}
                      options={[
                        { value: "right", label: "Right" },
                        { value: "bottom", label: "Bottom" },
                      ]}
                      onChange={(v) => set({ terminalDock: v })}
                    />
                  </ControlRow>
                  <ControlRow
                    label="Background terminals on project switch"
                    description="Terminals always stay alive on Home. When you open a different project, keep previous project terminals alive for this long before closing them."
                  >
                    <select
                      value={prefs.bgTerminalTimeoutMin}
                      onChange={(e) => updatePrefs({ bgTerminalTimeoutMin: Number(e.target.value) })}
                      className="h-8 rounded-md border bg-background px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                    >
                      <option value={-1}>Keep forever (until quit)</option>
                      <option value={60}>1 hour</option>
                      <option value={30}>30 minutes</option>
                      <option value={10}>10 minutes</option>
                      <option value={0}>Close immediately</option>
                    </select>
                  </ControlRow>
                  <ControlRow
                    label="Auto-fetch from remote"
                    description="Periodically run git fetch in the background so incoming commits show up automatically."
                  >
                    <select
                      value={prefs.gitAutoFetchSec}
                      onChange={(e) =>
                        updatePrefs({ gitAutoFetchSec: Number(e.target.value) as 0 | 60 | 180 | 300 | 600 })
                      }
                      className="h-8 rounded-md border bg-background px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                    >
                      <option value={0}>Off</option>
                      <option value={60}>Every 1 minute</option>
                      <option value={180}>Every 3 minutes</option>
                      <option value={300}>Every 5 minutes</option>
                      <option value={600}>Every 10 minutes</option>
                    </select>
                  </ControlRow>
                  <ToggleRow
                    label="Confirm before closing busy tabs"
                    description="Prompt before closing a terminal tab while a foreground process (like Claude or Codex) is running."
                    checked={prefs.confirmCloseRunning}
                    onChange={(next) => updatePrefs({ confirmCloseRunning: next })}
                  />
                  <ToggleRow
                    label="Confirm before moving files to Trash"
                    description="Ask for confirmation before moving a file or folder to the Trash from the file tree."
                    checked={prefs.confirmTrash}
                    onChange={(next) => updatePrefs({ confirmTrash: next })}
                  />
                  <ToggleRow
                    label="Press ⌘Q twice to quit"
                    description="Require pressing ⌘Q a second time within 1.8 seconds to quit Metaxy, preventing accidental quits when reaching for ⌘W or ⌘Tab."
                    checked={prefs.confirmQuit}
                    onChange={(next) => updatePrefs({ confirmQuit: next })}
                  />
                  <ToggleRow
                    label="Allow CLI tab control (mxy)"
                    description="Let terminals and agents (like AGY or Claude Code) list, read, and message other tabs in the same window via `mxy tabs`, `mxy read`, and `mxy send`."
                    checked={prefs.cliSessionControl}
                    onChange={(next) => updatePrefs({ cliSessionControl: next })}
                  />
                  <ControlRow
                    label="Shell command (mxy)"
                    description="Install `mxy` into ~/.local/bin so you can open folders from any terminal with `mxy .`."
                  >
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={async () => {
                        try {
                          const p = await api.installCli()
                          setCliInstalled(true)
                          toast(`installed mxy at ${p}`)
                        } catch (e) {
                          toast(String(e), { error: true })
                        }
                      }}
                    >
                      {cliInstalled ? "Reinstall mxy" : "Install mxy"}
                    </Button>
                  </ControlRow>
                  <ControlRow
                    label="Updates"
                    description="Check GitHub Releases for a newer signed build of Metaxy."
                  >
                    <Button size="sm" variant="outline" onClick={() => void checkForUpdates(true)}>
                      Check for updates
                    </Button>
                  </ControlRow>
                </div>

                <div className="space-y-3 border-t pt-5">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <p className="text-sm font-medium">Hidden files &amp; folders</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        Names or wildcard patterns (like <span className="font-mono">__pycache__</span> or <span className="font-mono">*.pyc</span>) never shown in the file tree or Quick Open. Right-click any item in the file tree to hide it.
                      </p>
                    </div>
                    {JSON.stringify(prefs.hiddenPatterns) !== JSON.stringify(DEFAULT_HIDDEN_PATTERNS) && (
                      <button
                        type="button"
                        onClick={() => updatePrefs({ hiddenPatterns: [...DEFAULT_HIDDEN_PATTERNS] })}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Defaults
                      </button>
                    )}
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault()
                      const clean = newHidden.trim().replace(/\/+$/, "")
                      if (!clean) return
                      if (!prefs.hiddenPatterns.includes(clean)) {
                        updatePrefs({ hiddenPatterns: [...prefs.hiddenPatterns, clean] })
                      }
                      setNewHidden("")
                    }}
                    className="flex items-center gap-2"
                  >
                    <input
                      value={newHidden}
                      onChange={(e) => setNewHidden(e.target.value)}
                      placeholder="Add name or glob (e.g. __pycache__, node_modules, *.pyc)"
                      spellCheck={false}
                      className={cn(inputClass, "h-8 flex-1 font-mono text-xs")}
                    />
                    <Button type="submit" size="sm" variant="outline" disabled={!newHidden.trim()}>
                      <Plus className="!size-3.5" />
                      Add
                    </Button>
                  </form>

                  {prefs.hiddenPatterns.length === 0 ? (
                    <p className="text-xs text-muted-foreground/60">No hidden patterns — showing all files and folders.</p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {prefs.hiddenPatterns.map((pat) => (
                        <span
                          key={pat}
                          className="inline-flex items-center gap-1.5 rounded-md border bg-muted/35 px-2 py-0.5 font-mono text-xs text-foreground/90"
                        >
                          <span>{pat}</span>
                          <button
                            type="button"
                            title={`Show "${pat}" again`}
                            onClick={() => updatePrefs({ hiddenPatterns: prefs.hiddenPatterns.filter((p) => p !== pat) })}
                            className="rounded text-muted-foreground/70 transition-colors hover:text-destructive"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {section === "editor" && (
              <div className="space-y-6">
                <div>
                  <h2 className="text-base font-medium">Editor</h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">Changes apply immediately to all open files.</p>
                </div>
                <div className="divide-y divide-border/60 border-t">
                  <ControlRow label="Font size" description="Code editor text size in pixels.">
                    <Stepper
                      value={prefs.editorFontSize}
                      min={11}
                      max={18}
                      step={0.5}
                      onChange={(v) => updatePrefs({ editorFontSize: v })}
                    />
                  </ControlRow>
                  <ControlRow label="Line height" description="Vertical rhythm between lines of code.">
                    <Segmented<number>
                      value={prefs.editorLineHeight}
                      options={[
                        { value: 1.35, label: "Compact" },
                        { value: 1.55, label: "Normal" },
                        { value: 1.75, label: "Relaxed" },
                      ]}
                      onChange={(v) => updatePrefs({ editorLineHeight: v })}
                    />
                  </ControlRow>
                  <ToggleRow
                    label="Word wrap"
                    description="Wrap long lines to fit the editor width."
                    checked={prefs.editorWordWrap}
                    onChange={(next) => updatePrefs({ editorWordWrap: next })}
                  />
                  <ControlRow label="Tab size" description="Number of spaces per indentation level.">
                    <Segmented<2 | 4 | 8>
                      value={prefs.editorTabSize}
                      options={[
                        { value: 2, label: "2" },
                        { value: 4, label: "4" },
                        { value: 8, label: "8" },
                      ]}
                      onChange={(v) => updatePrefs({ editorTabSize: v })}
                    />
                  </ControlRow>
                  <ControlRow label="Auto-save" description="Automatically save edits after typing pauses, or save manually with ⌘S.">
                    <Segmented<0 | 400 | 1000 | 2000>
                      value={prefs.editorAutoSaveMs}
                      options={[
                        { value: 0, label: "Off" },
                        { value: 400, label: "400ms" },
                        { value: 1000, label: "1s" },
                        { value: 2000, label: "2s" },
                      ]}
                      onChange={(v) => updatePrefs({ editorAutoSaveMs: v })}
                    />
                  </ControlRow>
                  <ControlRow label="Default Markdown view" description="How .md files open by default. Switch anytime from the editor header.">
                    <Segmented<PreviewMode>
                      value={prefs.mdDefaultMode}
                      options={[
                        { value: "preview", label: "Preview" },
                        { value: "split", label: "Split" },
                        { value: "raw", label: "Raw" },
                      ]}
                      onChange={(v) => updatePrefs({ mdDefaultMode: v })}
                    />
                  </ControlRow>
                  <ControlRow label="Default HTML view" description="How .html files open by default. Renders in a live sandboxed preview.">
                    <Segmented<PreviewMode>
                      value={prefs.htmlDefaultMode}
                      options={[
                        { value: "preview", label: "Preview" },
                        { value: "split", label: "Split" },
                        { value: "raw", label: "Raw" },
                      ]}
                      onChange={(v) => updatePrefs({ htmlDefaultMode: v })}
                    />
                  </ControlRow>
                </div>
              </div>
            )}

            {section === "terminal" && (
              <div className="space-y-6">
                <div>
                  <h2 className="text-base font-medium">Terminal</h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">Live settings applied to every running xterm session.</p>
                </div>
                <div className="divide-y divide-border/60 border-t">
                  <ControlRow label="Font size" description="Terminal monospace text size in pixels.">
                    <Stepper
                      value={prefs.terminalFontSize}
                      min={11}
                      max={18}
                      step={0.5}
                      onChange={(v) => updatePrefs({ terminalFontSize: v })}
                    />
                  </ControlRow>
                  <ControlRow label="Line height" description="Vertical spacing between terminal rows.">
                    <Segmented<number>
                      value={prefs.terminalLineHeight}
                      options={[
                        { value: 1.15, label: "Tight" },
                        { value: 1.3, label: "Normal" },
                        { value: 1.45, label: "Loose" },
                      ]}
                      onChange={(v) => updatePrefs({ terminalLineHeight: v })}
                    />
                  </ControlRow>
                  <ControlRow label="Cursor style" description="Shape of the active terminal cursor.">
                    <Segmented<CursorStyle>
                      value={prefs.terminalCursorStyle}
                      options={[
                        { value: "block", label: "Block" },
                        { value: "bar", label: "Bar" },
                        { value: "underline", label: "Underline" },
                      ]}
                      onChange={(v) => updatePrefs({ terminalCursorStyle: v })}
                    />
                  </ControlRow>
                  <ToggleRow
                    label="Cursor blink"
                    description="Blink the cursor in focused terminal panes."
                    checked={prefs.terminalCursorBlink}
                    onChange={(next) => updatePrefs({ terminalCursorBlink: next })}
                  />
                  <ControlRow label="Scrollback buffer" description="Maximum lines of terminal history retained per tab.">
                    <Segmented<number>
                      value={prefs.terminalScrollback}
                      options={[
                        { value: 2000, label: "2k" },
                        { value: 5000, label: "5k" },
                        { value: 10000, label: "10k" },
                        { value: 25000, label: "25k" },
                      ]}
                      onChange={(v) => updatePrefs({ terminalScrollback: v })}
                    />
                  </ControlRow>
                  <ToggleRow
                    label="Option key acts as Meta"
                    description="Send Alt/Meta escape sequences when pressing Option on macOS (useful for tmux, emacs, readline)."
                    checked={prefs.terminalMacOptionIsMeta}
                    onChange={(next) => updatePrefs({ terminalMacOptionIsMeta: next })}
                  />
                </div>
              </div>
            )}

            {section === "clis" && (
              <div className="space-y-5">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h2 className="text-base font-medium">Agent CLIs</h2>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      Configure CLI tools shown in the terminal launcher and session resume menu. Use <span className="font-mono">{"{id}"}</span> where the saved session ID goes.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      resetClis()
                      setClis(DEFAULT_CLIS)
                      setClisDirty(false)
                      toast("agent CLIs reset to defaults")
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Reset
                  </button>
                </div>

                <div className="space-y-3 border-t pt-4">
                  {clis.map((c, i) => (
                    <div key={c.id} className="space-y-2 rounded-lg border bg-muted/15 p-3">
                      <div className="flex items-center gap-2">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border bg-background/60">
                          <CliIcon id={c.discover && c.discover !== "none" ? c.discover : c.id} className="h-4 w-4" />
                        </div>
                        <input
                          value={c.name}
                          onChange={(e) => patchCli(i, { name: e.target.value })}
                          placeholder="Name (e.g. Claude Code)"
                          className={cn(inputClass, "w-40")}
                        />
                        <input
                          value={c.command}
                          onChange={(e) => patchCli(i, { command: e.target.value })}
                          placeholder="Launch command (e.g. claude)"
                          spellCheck={false}
                          className={cn(inputClass, "flex-1 font-mono text-[13px]")}
                        />
                        <Button
                          size="icon"
                          title="Remove"
                          onClick={() => {
                            setClis(clis.filter((_, j) => j !== i))
                            setClisDirty(true)
                          }}
                        >
                          <Trash2 className="!size-3.5" />
                        </Button>
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        <label className="space-y-1">
                          <span className="text-[11px] text-muted-foreground">Resume by ID</span>
                          <input
                            value={c.resumeCommand ?? ""}
                            onChange={(e) => patchCli(i, { resumeCommand: e.target.value })}
                            placeholder="claude --resume {id}"
                            spellCheck={false}
                            className={cn(inputClass, "h-8 font-mono text-xs")}
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-[11px] text-muted-foreground">Fork by ID</span>
                          <input
                            value={c.forkCommand ?? ""}
                            onChange={(e) => patchCli(i, { forkCommand: e.target.value })}
                            placeholder="claude --resume {id} --fork-session"
                            spellCheck={false}
                            className={cn(inputClass, "h-8 font-mono text-xs")}
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-[11px] text-muted-foreground">Auto-discover</span>
                          <select
                            value={c.discover ?? "none"}
                            onChange={(e) => patchCli(i, { discover: e.target.value as CliDiscoverKind })}
                            className={cn(inputClass, "h-8 text-xs")}
                          >
                            <option value="none">Manual / link ID</option>
                            <option value="claude">Claude Code</option>
                            <option value="codex">Codex</option>
                            <option value="agy">AGY</option>
                          </select>
                        </label>
                      </div>
                    </div>
                  ))}

                  <div className="flex items-center justify-between pt-1">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setClis([
                          ...clis,
                          {
                            id: `cli-${Date.now().toString(36)}`,
                            name: "",
                            command: "",
                            resumeCommand: "",
                            discover: "none",
                          },
                        ])
                        setClisDirty(true)
                      }}
                    >
                      <Plus className="!size-3.5" /> Add CLI
                    </Button>
                    <Button size="sm" variant="default" disabled={!clisDirty} onClick={commitClis}>
                      Save CLIs
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {section === "git" && (
              <div className="space-y-6">
                <div>
                  <h2 className="text-base font-medium">Git &amp; Worktrees</h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">Defaults for landing branches and spawning worktrees.</p>
                </div>

                <div className="divide-y divide-border/60 border-t">
                  <ControlRow label="Default land strategy" description="How feature worktree branches merge back into your base branch.">
                    <Segmented<LandStrategy>
                      value={landStrategy}
                      options={[
                        { value: "merge", label: "Merge" },
                        { value: "squash", label: "Squash" },
                        { value: "ff", label: "Fast-forward" },
                      ]}
                      onChange={(v) => {
                        setLandStrategy(v)
                        storage.set("metaxy:landStrategy", v)
                      }}
                    />
                  </ControlRow>
                  <ControlRow label="After creating a worktree" description="What terminal tab to launch automatically in a brand-new worktree.">
                    <select
                      value={wtThen}
                      onChange={(e) => {
                        setWtThen(e.target.value)
                        storage.set("metaxy:wtThen", e.target.value)
                      }}
                      className="h-8 rounded-md border bg-background px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                    >
                      {clis.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                      <option value="shell">Plain shell</option>
                      <option value="none">Nothing</option>
                    </select>
                  </ControlRow>
                </div>

                {repo && repoSettings ? (
                  <div className="space-y-4 border-t pt-5">
                    <div>
                      <p className="text-sm font-medium">This repository · {repo.name}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">Per-repo overrides stored locally for this folder.</p>
                    </div>
                    <Field label="Base branch" hint="Where work lands, and what every worktree is compared against.">
                      <select
                        value={repoSettings.target}
                        onChange={(e) => {
                          setRepoSettings({ ...repoSettings, target: e.target.value })
                          setRepoDirty(true)
                        }}
                        className={inputClass}
                      >
                        <option value="">Detect automatically</option>
                        {branches
                          .filter((b) => !b.remote)
                          .map((b) => (
                            <option key={b.name} value={b.name}>
                              {b.name}
                            </option>
                          ))}
                      </select>
                    </Field>
                    <Field label="Copy into new worktrees" hint="Gitignored files copied into fresh worktrees, comma separated (* supported).">
                      <input
                        value={repoSettings.copy.join(", ")}
                        onChange={(e) => {
                          setRepoSettings({
                            ...repoSettings,
                            copy: e.target.value
                              .split(",")
                              .map((x) => x.trim())
                              .filter(Boolean),
                          })
                          setRepoDirty(true)
                        }}
                        spellCheck={false}
                        className={cn(inputClass, "font-mono text-[13px]")}
                      />
                    </Field>
                    <Field label="Setup command" hint="Runs in a dedicated tab right after a worktree is created (e.g. npm install).">
                      <input
                        value={repoSettings.setup}
                        onChange={(e) => {
                          setRepoSettings({ ...repoSettings, setup: e.target.value })
                          setRepoDirty(true)
                        }}
                        placeholder="none"
                        spellCheck={false}
                        className={cn(inputClass, "font-mono text-[13px]")}
                      />
                    </Field>
                    <div className="flex justify-end">
                      <Button size="sm" variant="default" disabled={!repoDirty} onClick={commitRepoSettings}>
                        Save repo settings
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-lg border border-dashed p-4 text-xs text-muted-foreground">
                    Open a git repository to configure per-repo base branch, gitignored file copies, and worktree setup commands.
                  </div>
                )}
              </div>
            )}

            {section === "shortcuts" && (
              <div className="space-y-5">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h2 className="text-base font-medium">Keyboard Shortcuts</h2>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      Click any shortcut to rebind it (include a modifier like ⌘, Ctrl, or Alt). Press Esc to cancel.
                    </p>
                  </div>
                  {hasCustomKeybinds && (
                    <button
                      type="button"
                      onClick={() => {
                        resetAllKeybinds()
                        setRecording(null)
                        setConflict(null)
                        toast("shortcuts reset to defaults")
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Reset all
                    </button>
                  )}
                </div>

                <div className="space-y-2 border-t pt-4">
                  <input
                    value={shortcutFilter}
                    onChange={(e) => setShortcutFilter(e.target.value)}
                    placeholder="Filter shortcuts…"
                    spellCheck={false}
                    className={cn(inputClass, "h-8 text-xs")}
                  />
                  {conflict && <p className="text-xs text-destructive">{conflict}</p>}
                </div>

                <div className="space-y-5">
                  {KEYBIND_GROUPS.map((group) => {
                    const q = shortcutFilter.trim().toLowerCase()
                    const defs = KEYBIND_DEFS.filter(
                      (d) =>
                        d.group === group &&
                        (!q ||
                          d.label.toLowerCase().includes(q) ||
                          formatAccelerator(keybinds[d.id]).toLowerCase().includes(q) ||
                          keybinds[d.id].toLowerCase().includes(q)),
                    )
                    if (defs.length === 0) return null
                    return (
                      <div key={group}>
                        <p className="pb-1.5 text-[11px] uppercase tracking-wider text-muted-foreground/70">{group}</p>
                        <div className="divide-y divide-border/50 rounded-lg border">
                          {defs.map((def) => {
                            const accel = keybinds[def.id]
                            const isRec = recording === def.id
                            const modified = accel !== def.defaultAccel
                            return (
                              <div key={def.id} className="flex items-center justify-between gap-3 px-3.5 py-2 text-sm">
                                <span className="truncate text-foreground/90">{def.label}</span>
                                <div className="flex shrink-0 items-center gap-1.5">
                                  {modified && !isRec && (
                                    <button
                                      type="button"
                                      title={`Reset to ${formatAccelerator(def.defaultAccel)}`}
                                      onClick={() => {
                                        resetKeybind(def.id)
                                        setConflict(null)
                                      }}
                                      className="inline-flex items-center gap-1 rounded-md border border-border/70 px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                                    >
                                      <RotateCcw className="h-2.5 w-2.5" />
                                      <span>reset</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setConflict(null)
                                      setRecording(isRec ? null : def.id)
                                    }}
                                    className={cn(
                                      "min-w-[68px] rounded-md border px-2 py-0.5 text-center font-mono text-[11px] transition-colors",
                                      isRec
                                        ? "border-foreground bg-foreground text-background"
                                        : modified
                                          ? "border-foreground/30 bg-muted/60 text-foreground hover:border-foreground/50"
                                          : "bg-muted/40 text-muted-foreground hover:border-muted-foreground/50 hover:text-foreground",
                                    )}
                                  >
                                    {isRec ? "press keys…" : formatAccelerator(accel)}
                                  </button>
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        </main>
      </div>
    </div>
  )
}
