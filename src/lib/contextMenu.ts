import { Menu, MenuItem, PredefinedMenuItem } from "@tauri-apps/api/menu"

export type MenuEntry = { label: string; action: () => void; enabled?: boolean } | "-" | null | false

/** Shows a native context menu at the cursor. */
export async function popup(entries: MenuEntry[]) {
  const clean = entries.filter((e): e is Exclude<MenuEntry, null | false> => !!e)
  const items = await Promise.all(
    clean.map((e) =>
      e === "-"
        ? PredefinedMenuItem.new({ item: "Separator" })
        : MenuItem.new({ text: e.label, enabled: e.enabled ?? true, action: e.action }),
    ),
  )
  const menu = await Menu.new({ items })
  await menu.popup()
}
