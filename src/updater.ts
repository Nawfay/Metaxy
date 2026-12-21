import { relaunch } from "@tauri-apps/plugin-process"
import { check, type Update } from "@tauri-apps/plugin-updater"
import { editor } from "@/editor/controller"
import { toast } from "@/store"
import { killAll } from "@/terminal/sessions"

let busy = false

async function install(update: Update) {
  if (busy) return
  busy = true
  try {
    toast(`downloading Metaxy ${update.version}…`, { ms: 60_000 })
    await update.downloadAndInstall()
    await editor.flush()
    killAll()
    await relaunch()
  } catch (e) {
    toast(`update failed: ${String(e).replace(/^Error: /, "")}`, { error: true })
  } finally {
    busy = false
  }
}

export async function checkForUpdates(interactive = false) {
  if (busy) return
  if (import.meta.env.DEV && !interactive) return
  try {
    const update = await check()
    if (!update) {
      if (interactive) toast("Metaxy is up to date")
      return
    }
    toast(`Metaxy ${update.version} available`, {
      ms: 15_000,
      action: {
        label: "install & restart",
        run: () => void install(update),
      },
    })
  } catch (e) {
    if (interactive) toast(`update check failed: ${String(e).replace(/^Error: /, "")}`, { error: true })
  }
}
