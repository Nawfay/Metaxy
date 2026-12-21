import { useEffect, useState } from "react"
import { storage } from "./utils"

export type CliDiscoverKind = "claude" | "codex" | "agy" | "none"

/** A CLI tool you can open, resume, or fork in a terminal tab. */
export type Cli = {
  id: string
  name: string
  /** Command to start a fresh session (e.g. `claude`, `codex`, `agy`). */
  command: string
  /** Optional command to start a fresh session with a pre-generated `{id}` (e.g. `claude --session-id {id}`). */
  newWithIdCommand?: string
  /** Command template to resume by `{id}` (e.g. `claude --resume {id}`). */
  resumeCommand?: string
  /** Optional fallback command to continue the most recent session when no ID is known. */
  continueCommand?: string
  /** Command template to fork a session by `{id}` (e.g. `claude --resume {id} --fork-session`, `codex fork {id}`). */
  forkCommand?: string
  /** Optional fallback command to fork the most recent session when no ID is known. */
  forkLastCommand?: string
  /** Built-in session auto-discovery provider, or `none` for custom CLIs. */
  discover?: CliDiscoverKind
}

export const DEFAULT_CLIS: Cli[] = [
  {
    id: "claude",
    name: "Claude Code",
    command: "claude",
    newWithIdCommand: "claude --session-id {id}",
    resumeCommand: "claude --resume {id}",
    continueCommand: "claude --continue",
    forkCommand: "claude --resume {id} --fork-session",
    forkLastCommand: "claude --continue --fork-session",
    discover: "claude",
  },
  {
    id: "codex",
    name: "Codex",
    command: "codex",
    resumeCommand: "codex resume {id}",
    continueCommand: "codex resume --last",
    forkCommand: "codex fork {id}",
    forkLastCommand: "codex fork --last",
    discover: "codex",
  },
  {
    id: "agy",
    name: "AGY",
    command: "agy",
    resumeCommand: "agy --resume {id}",
    continueCommand: "agy --continue",
    discover: "agy",
  },
]

const KEY = "metaxy:clis"
const listeners = new Set<() => void>()

function emit() {
  for (const fn of listeners) fn()
}

export function syncClisFromStorage() {
  emit()
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key === KEY || e.key === null) emit()
  })
}

function hydrate(c: Cli): Cli {
  const def = DEFAULT_CLIS.find((d) => d.id === c.id || d.command === c.command.trim())
  if (!def) return { discover: "none", ...c }
  return {
    ...def,
    ...c,
    resumeCommand: c.resumeCommand ?? def.resumeCommand,
    newWithIdCommand: c.newWithIdCommand ?? def.newWithIdCommand,
    continueCommand: c.continueCommand ?? def.continueCommand,
    forkCommand: c.forkCommand ?? def.forkCommand,
    forkLastCommand: c.forkLastCommand ?? def.forkLastCommand,
    discover: c.discover ?? def.discover,
  }
}

export function getClis(): Cli[] {
  const saved = storage.get<Cli[] | null>(KEY, null)
  if (!Array.isArray(saved) || saved.length === 0) return DEFAULT_CLIS
  return saved.filter((c) => c && typeof c.command === "string" && c.command.trim()).map(hydrate)
}

export function getCli(id?: string): Cli | undefined {
  if (!id) return undefined
  return getClis().find((c) => c.id === id)
}

export function inferCli(opts: { agentId?: string; command?: string; fg?: string }): Cli | undefined {
  const clis = getClis()
  if (opts.agentId) {
    const exact = clis.find((c) => c.id === opts.agentId || c.discover === opts.agentId)
    if (exact) return exact
  }
  const cmdFirst = opts.command?.trim().split(/\s+/)[0]?.toLowerCase()
  const fg = opts.fg?.trim().toLowerCase()
  for (const c of clis) {
    const base = c.command.trim().split(/\s+/)[0]?.toLowerCase()
    if ((cmdFirst && (cmdFirst === base || cmdFirst === c.id)) || (fg && (fg === base || fg === c.id))) {
      return c
    }
  }
  return undefined
}

export function useClis(): Cli[] {
  const [list, setList] = useState<Cli[]>(getClis)
  useEffect(() => {
    const fn = () => setList(getClis())
    listeners.add(fn)
    return () => {
      listeners.delete(fn)
    }
  }, [])
  return list
}

export function saveClis(list: Cli[]) {
  const cleaned = list
    .map((c) => ({
      ...c,
      id: c.id.trim() || `cli-${Date.now().toString(36)}`,
      name: c.name.trim() || c.command.trim().split(/\s+/)[0],
      command: c.command.trim(),
      resumeCommand: c.resumeCommand?.trim() || undefined,
      newWithIdCommand: c.newWithIdCommand?.trim() || undefined,
      continueCommand: c.continueCommand?.trim() || undefined,
      forkCommand: c.forkCommand?.trim() || undefined,
      forkLastCommand: c.forkLastCommand?.trim() || undefined,
      discover: c.discover ?? "none",
    }))
    .filter((c) => c.command)
  storage.set(KEY, cleaned)
  emit()
}

export function resetClis() {
  storage.set(KEY, null)
  emit()
}

export function shellQuote(val: string): string {
  if (/^[A-Za-z0-9_.:@/-]+$/.test(val)) return val
  return `'${val.replace(/'/g, "'\\''")}'`
}

/** Builds the shell command to run inside a PTY for starting or resuming a CLI session. */
export function buildCliCommand(cli: Cli, opts: { sessionId?: string; isResume?: boolean }): string {
  const { sessionId, isResume } = opts
  if (isResume) {
    if (sessionId && cli.resumeCommand) {
      return cli.resumeCommand.includes("{id}")
        ? cli.resumeCommand.replace(/\{id\}/g, shellQuote(sessionId))
        : `${cli.resumeCommand} ${shellQuote(sessionId)}`
    }
    if (cli.continueCommand) return cli.continueCommand
    return cli.command
  }
  if (sessionId && cli.newWithIdCommand) {
    return cli.newWithIdCommand.includes("{id}")
      ? cli.newWithIdCommand.replace(/\{id\}/g, shellQuote(sessionId))
      : `${cli.newWithIdCommand} ${shellQuote(sessionId)}`
  }
  return cli.command
}

/** Builds a native fork command if supported by `cli`, or null when a context-handoff fork should be used. */
export function buildForkCommand(cli: Cli, sessionId?: string): string | null {
  if (sessionId && cli.forkCommand) {
    return cli.forkCommand.includes("{id}")
      ? cli.forkCommand.replace(/\{id\}/g, shellQuote(sessionId))
      : `${cli.forkCommand} ${shellQuote(sessionId)}`
  }
  if (cli.forkLastCommand) return cli.forkLastCommand
  return null
}

/** Per-repo settings that shape new worktrees. */
export type RepoSettings = {
  /** Gitignored files to copy into new worktrees (matched by file name). */
  copy: string[]
  /** Command to run in a new tab right after a worktree is created. */
  setup: string
  /** Branch work lands on; empty means detect it. */
  target: string
}

export function getRepoSettings(root: string): RepoSettings {
  return { copy: [".env*", ".envrc"], setup: "", target: "", ...storage.get<Partial<RepoSettings>>(`metaxy:repo:${root}`, {}) }
}

export function saveRepoSettings(root: string, s: RepoSettings) {
  storage.set(`metaxy:repo:${root}`, s)
}
