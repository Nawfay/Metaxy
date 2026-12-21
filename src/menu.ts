import { getVersion } from "@tauri-apps/api/app"
import { CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu } from "@tauri-apps/api/menu"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { api } from "@/lib/api"
import { syncClisFromStorage } from "@/lib/clis"
import { getKeybind, onKeybindsChange, syncKeybindsFromStorage, type KeybindId } from "@/lib/keybinds"
import { ask } from "@tauri-apps/plugin-dialog"
import { editor } from "@/editor/controller"
import { basename, relative, tildify } from "@/lib/utils"
import { get, set, setTheme, showTab, syncSharedSettingsFromStorage, toast, useStore, worktreeFor } from "@/store"
import { closeSession, cycleSession, liveTerminal, newSession, openLauncherTab } from "@/terminal/sessions"
import { checkForUpdates } from "@/updater"
import {
  closeRepo,
  openFolder,
  pickFolder,
  recentRepos,
  refreshGit,
  saveSelectionAsNote,
  syncWorktree,
  undoGit,
} from "@/workspace"

let installed = false
let recentMenu: Submenu | null = null
let acceleratorsPaused = false
const accelItems: Partial<Record<KeybindId, MenuItem | CheckMenuItem>> = {}

function syncAccelerators() {
  for (const [id, it] of Object.entries(accelItems) as [KeybindId, MenuItem | CheckMenuItem][]) {
    void it.setAccelerator(acceleratorsPaused ? null : getKeybind(id))
  }
}

/** Temporarily clears native menu accelerators while recording a new shortcut so any combo reaches the webview. */
export function setMenuAcceleratorsPaused(paused: boolean) {
  if (acceleratorsPaused === paused) return
  acceleratorsPaused = paused
  syncAccelerators()
}

const sep = () => PredefinedMenuItem.new({ item: "Separator" })

function item(text: string, action: () => void, accelerator?: string, id?: string) {
  return MenuItem.new({ id, text, accelerator, action })
}

async function boundItem(keybind: KeybindId, text: string, action: () => void) {
  const it = await MenuItem.new({ text, accelerator: getKeybind(keybind), action })
  accelItems[keybind] = it
  return it
}

async function chooseFolder() {
  const dir = await pickFolder("Open a folder")
  if (dir) await openFolder(dir).catch((e) => toast(String(e), { error: true }))
}

export async function newShellHere() {
  const cwd = get().active
  if (cwd) {
    set({ terminalOpen: true })
    await newSession({ cwd })
  }
}

/** ⌘W closes whatever you're looking at: an editor tab, else a terminal tab. */
async function closeTab() {
  const { focusArea, current, activeSession, runtime, sessions } = get()
  if (focusArea === "editor" && current) return editor.close(current)
  if (activeSession) {
    const fg = runtime[activeSession]?.fg
    if (fg) {
      const title = sessions.find((s) => s.id === activeSession)?.title ?? "this tab"
      if (!(await ask(`${fg} is still running in ${title}. Close it anyway?`, { title: "Close tab", kind: "warning", okLabel: "Close" })))
        return
    }
    return closeSession(activeSession)
  }
  if (current) return editor.close(current)
}

async function refreshRecent() {
  if (!recentMenu) return
  const items = await recentMenu.items()
  for (const i of items) await recentMenu.remove(i)
  const recents = recentRepos()
  if (recents.length === 0) {
    await recentMenu.append(await MenuItem.new({ text: "No recent folders", enabled: false }))
    return
  }
  for (const r of recents) {
    await recentMenu.append(await item(`${basename(r)} — ${tildify(r)}`, () => void openFolder(r).catch((e) => toast(String(e), { error: true }))))
  }
}

export async function installMenu() {
  if (installed) return
  installed = true
  const repoOnly: MenuItem[] = []
  const need = async (m: Promise<MenuItem>) => {
    const it = await m
    repoOnly.push(it)
    return it
  }

  const version = await getVersion().catch(() => "0.1.0")
  const app = await Submenu.new({
    text: "Metaxy",
    items: [
      await PredefinedMenuItem.new({ item: { About: { name: "Metaxy", version } } }),
      await item("Check for Updates…", () => void checkForUpdates(true)),
      await sep(),
      await boundItem("settings", "Settings & Shortcuts…", () => set((s) => ({ settingsOpen: !s.settingsOpen }))),
      await item("Install 'mxy' Command in PATH…", () => {
        void api
          .installCli()
          .then((p) => toast(`installed mxy at ${p}`))
          .catch((e) => toast(String(e), { error: true }))
      }),
      await sep(),
      await PredefinedMenuItem.new({ item: "Services" }),
      await sep(),
      await PredefinedMenuItem.new({ item: "Hide" }),
      await PredefinedMenuItem.new({ item: "HideOthers" }),
      await PredefinedMenuItem.new({ item: "ShowAll" }),
      await sep(),
      await PredefinedMenuItem.new({ item: "Quit" }),
    ],
  })

  recentMenu = await Submenu.new({ text: "Open Recent", items: [] })
  await refreshRecent()

  const file = await Submenu.new({
    text: "File",
    items: [
      await boundItem("newWindow", "New Window", () => void api.newWindow()),
      await boundItem("openFolder", "Open Folder…", () => void chooseFolder()),
      recentMenu,
      await sep(),
      await need(boundItem("quickOpen", "Quick Open…", () => set({ dialog: { kind: "quickopen" } }))),
      await need(boundItem("save", "Save", () => void editor.flush())),
      await sep(),
      await need(boundItem("closeTab", "Close Tab", () => void closeTab())),
      await need(boundItem("closeFolder", "Close Folder", () => void closeRepo())),
    ],
  })

  const edit = await Submenu.new({
    text: "Edit",
    items: [
      await PredefinedMenuItem.new({ item: "Undo" }),
      await PredefinedMenuItem.new({ item: "Redo" }),
      await sep(),
      await PredefinedMenuItem.new({ item: "Cut" }),
      await PredefinedMenuItem.new({ item: "Copy" }),
      await PredefinedMenuItem.new({ item: "Paste" }),
      await PredefinedMenuItem.new({ item: "SelectAll" }),
      await sep(),
      await need(boundItem("find", "Find", () => editor.find())),
      await need(
        boundItem("findInFiles", "Find in Files", () => {
          showTab("search")
          set((s) => ({ focusTick: { ...s.focusTick, search: s.focusTick.search + 1 } }))
        }),
      ),
      await sep(),
      await need(
        boundItem("copyPath", "Copy Active File Path", () => {
          const p = get().current
          if (p) void api.copyText(p).then(() => toast("copied path"))
        }),
      ),
      await need(
        boundItem("copyRelPath", "Copy Relative File Path", () => {
          const p = get().current
          if (!p) return
          const base = worktreeFor(p)?.path ?? get().active
          const rel = base ? relative(base, p) : basename(p)
          void api.copyText(rel).then(() => toast("copied relative path"))
        }),
      ),
      await sep(),
      await need(boundItem("saveNote", "Save Selection to Notes", () => void saveSelectionAsNote())),
    ],
  })

  const session = await Submenu.new({
    text: "Terminal",
    items: [
      await need(boundItem("newTab", "New Tab…", () => openLauncherTab())),
      await need(boundItem("newShell", "New Shell", () => void newShellHere())),
      await sep(),
      await need(boundItem("nextTab", "Next Tab", () => cycleSession(1))),
      await need(boundItem("prevTab", "Previous Tab", () => cycleSession(-1))),
      await sep(),
      await need(boundItem("clearTerminal", "Clear", () => liveTerminal(get().activeSession)?.clear())),
    ],
  })

  const gitMenu = await Submenu.new({
    text: "Git",
    items: [
      await need(boundItem("newWorktree", "New Worktree…", () => set({ dialog: { kind: "worktree" } }))),
      await need(
        boundItem("commit", "Commit…", () => {
          showTab("changes")
          set((s) => ({ focusTick: { ...s.focusTick, commit: s.focusTick.commit + 1 } }))
        }),
      ),
      await sep(),
      await need(item("Merge Base Branch Into This One", () => get().active && void syncWorktree(get().active!, false))),
      await need(item("Rebase This Branch Onto Base", () => get().active && void syncWorktree(get().active!, true))),
      await need(
        item("Land This Branch…", () => {
          const w = get().worktrees.find((x) => x.path === get().active)
          if (w?.branch && w.branch !== get().target) set({ dialog: { kind: "land", branch: w.branch } })
          else toast("switch to a worktree on a feature branch first")
        }),
      ),
      await sep(),
      await need(boundItem("undoGit", "Undo Last Git Action", () => void undoGit())),
      await need(item("Git History…", () => set({ dialog: { kind: "oplog" } }))),
      await sep(),
      await need(boundItem("refreshGit", "Refresh", () => void refreshGit())),
    ],
  })

  const sidebar = await CheckMenuItem.new({
    text: "Sidebar",
    accelerator: getKeybind("toggleSidebar"),
    checked: get().sidebarOpen,
    action: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  })
  accelItems.toggleSidebar = sidebar

  const editorPane = await CheckMenuItem.new({
    text: "Editor",
    accelerator: getKeybind("toggleEditor"),
    checked: get().editorOpen,
    action: () => set((s) => ({ editorOpen: !s.editorOpen })),
  })
  accelItems.toggleEditor = editorPane

  const terminalPane = await CheckMenuItem.new({
    text: "Terminal",
    accelerator: getKeybind("toggleTerminal"),
    checked: get().terminalOpen,
    action: () => set((s) => ({ terminalOpen: !s.terminalOpen })),
  })
  accelItems.toggleTerminal = terminalPane

  const dark = await CheckMenuItem.new({ text: "Dark Mode", checked: get().dark, action: () => setTheme(!get().dark) })

  const view = await Submenu.new({
    text: "View",
    items: [
      sidebar,
      editorPane,
      terminalPane,
      await sep(),
      await need(boundItem("tabFiles", "Files", () => showTab("files"))),
      await need(boundItem("tabGit", "Git", () => showTab("changes"))),
      await need(boundItem("tabWorktrees", "Worktrees", () => showTab("work"))),
      await need(boundItem("tabSearch", "Search", () => showTab("search"))),
      await need(boundItem("tabNotes", "Notes", () => showTab("notes"))),
      await sep(),
      dark,
      await PredefinedMenuItem.new({ item: "Fullscreen" }),
    ],
  })

  const windowMenu = await Submenu.new({
    text: "Window",
    items: [
      await PredefinedMenuItem.new({ item: "Minimize" }),
      await PredefinedMenuItem.new({ item: "Maximize" }),
    ],
  })

  // The menu bar is shared by every window, so each window installs its own
  // menu (wired to its own state) whenever it comes to the front.
  const menu = await Menu.new({ items: [app, file, edit, session, gitMenu, view, windowMenu] })
  const activate = async () => {
    syncKeybindsFromStorage()
    syncSharedSettingsFromStorage()
    syncClisFromStorage()
    syncAccelerators()
    await menu.setAsAppMenu()
    await windowMenu.setAsWindowsMenuForNSApp().catch(() => {})
    await refreshRecent()
  }
  await activate()
  void getCurrentWindow().onFocusChanged(({ payload: focused }) => focused && void activate())

  onKeybindsChange(syncAccelerators)

  const sync = async () => {
    const s = get()
    await sidebar.setChecked(s.sidebarOpen)
    await editorPane.setChecked(s.editorOpen)
    await terminalPane.setChecked(s.terminalOpen)
    await dark.setChecked(s.dark)
  }
  let hasRepo = !!get().repo
  for (const it of repoOnly) await it.setEnabled(hasRepo)
  useStore.subscribe((s, prev) => {
    if (
      s.sidebarOpen !== prev.sidebarOpen ||
      s.editorOpen !== prev.editorOpen ||
      s.terminalOpen !== prev.terminalOpen ||
      s.dark !== prev.dark
    )
      void sync()
    if (!!s.repo !== hasRepo) {
      hasRepo = !!s.repo
      for (const it of repoOnly) void it.setEnabled(hasRepo)
    }
    if (s.repo?.root !== prev.repo?.root) void refreshRecent()
  })
}
