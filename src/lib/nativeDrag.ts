import { startDrag } from "@crabnebula/tauri-plugin-drag"
import { get } from "@/store"

const activeInternalPaths = new Set<string>()
let clearTimer: ReturnType<typeof setTimeout> | undefined

function truncate(text: string, max = 28): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** Renders a crisp retina PNG drag badge matching Metaxy's monochrome theme. */
function renderDragBadge(label: string, isDir: boolean, dark: boolean): string {
  const dpr = 2
  const text = truncate(label)
  const canvas = document.createElement("canvas")
  const ctx = canvas.getContext("2d")
  if (!ctx) {
    // 1x1 transparent PNG fallback
    return "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
  }

  const font = '500 12px -apple-system, BlinkMacSystemFont, "Inter", sans-serif'
  ctx.font = font
  const textW = Math.ceil(ctx.measureText(text).width)
  const padX = 10
  const iconW = 14
  const gap = 6
  const w = Math.max(72, padX + iconW + gap + textW + padX)
  const h = 28
  const r = 7

  canvas.width = w * dpr
  canvas.height = h * dpr
  ctx.scale(dpr, dpr)

  // Rounded pill background
  ctx.beginPath()
  ctx.roundRect(0.5, 0.5, w - 1, h - 1, r)
  ctx.fillStyle = dark ? "rgba(22, 22, 22, 0.94)" : "rgba(250, 250, 250, 0.96)"
  ctx.fill()
  ctx.strokeStyle = dark ? "rgba(255, 255, 255, 0.16)" : "rgba(0, 0, 0, 0.14)"
  ctx.lineWidth = 1
  ctx.stroke()

  // Simple monochrome file or folder outline glyph
  ctx.strokeStyle = dark ? "rgba(250, 250, 250, 0.72)" : "rgba(10, 10, 10, 0.72)"
  ctx.lineWidth = 1.25
  ctx.lineCap = "round"
  ctx.lineJoin = "round"
  const ix = padX
  const iy = 8
  ctx.beginPath()
  if (isDir) {
    ctx.moveTo(ix + 1, iy + 2.5)
    ctx.lineTo(ix + 5, iy + 2.5)
    ctx.lineTo(ix + 6.5, iy + 4)
    ctx.lineTo(ix + 12.5, iy + 4)
    ctx.lineTo(ix + 12.5, iy + 11)
    ctx.lineTo(ix + 1, iy + 11)
    ctx.closePath()
  } else {
    ctx.moveTo(ix + 2.5, iy + 1)
    ctx.lineTo(ix + 8, iy + 1)
    ctx.lineTo(ix + 11.5, iy + 4.5)
    ctx.lineTo(ix + 11.5, iy + 11.5)
    ctx.lineTo(ix + 2.5, iy + 11.5)
    ctx.closePath()
    ctx.moveTo(ix + 8, iy + 1)
    ctx.lineTo(ix + 8, iy + 4.5)
    ctx.lineTo(ix + 11.5, iy + 4.5)
  }
  ctx.stroke()

  // Filename
  ctx.font = font
  ctx.fillStyle = dark ? "#fafafa" : "#0a0a0a"
  ctx.textBaseline = "middle"
  ctx.fillText(text, padX + iconW + gap, h / 2 + 0.5)

  return canvas.toDataURL("image/png")
}

/**
 * Initiates a real macOS/OS native file drag session so files/folders can be
 * dragged straight out of Metaxy into Firefox, Slack, Finder, Discord, Mail, etc.
 */
export async function startNativeFileDrag(paths: string[], label: string, isDir: boolean) {
  if (paths.length === 0) return
  clearTimeout(clearTimer)
  activeInternalPaths.clear()
  for (const p of paths) activeInternalPaths.add(p)

  const icon = renderDragBadge(label, isDir, get().dark)
  try {
    await startDrag({ item: paths, icon, mode: "copy" })
  } catch {
    // User cancelled or OS rejected drag
  } finally {
    // Keep internal flag alive briefly so same-window drop events arriving right after finish see it.
    clearTimer = setTimeout(() => activeInternalPaths.clear(), 250)
  }
}

export function isInternalNativeDrag(paths: string[]): boolean {
  if (activeInternalPaths.size === 0 || paths.length === 0) return false
  return paths.every((p) => activeInternalPaths.has(p))
}
