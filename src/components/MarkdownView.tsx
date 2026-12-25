import DOMPurify from "dompurify"
import { marked } from "marked"
import { useEffect, useMemo, useRef, useState } from "react"
import { editor } from "@/editor/controller"
import { api } from "@/lib/api"
import { dirname } from "@/lib/utils"
import { set, toast, useStore } from "@/store"
import { openFile } from "@/workspace"

marked.setOptions({ gfm: true, breaks: false })

export function MarkdownView({ path }: { path: string }) {
  const editTick = useStore((s) => s.editTick)
  const containerRef = useRef<HTMLDivElement>(null)
  const [text, setText] = useState(() => editor.getText(path))
  const prevPathRef = useRef(path)

  // Immediate refresh on file switch; debounced while typing so split mode never blocks keystrokes on large docs.
  useEffect(() => {
    if (prevPathRef.current !== path) {
      prevPathRef.current = path
      setText(editor.getText(path))
      return
    }
    const t = setTimeout(() => {
      const next = editor.getText(path)
      setText((prev) => (prev === next ? prev : next))
    }, 150)
    return () => clearTimeout(t)
  }, [path, editTick])

  const html = useMemo(() => {
    const raw = marked.parse(text, { async: false }) as string
    return DOMPurify.sanitize(raw, {
      USE_PROFILES: { html: true },
      ADD_ATTR: ["type", "checked", "disabled"],
    })
  }, [text])

  // Enable checkboxes & inject lightweight Copy buttons when rendered HTML changes.
  useEffect(() => {
    const root = containerRef.current
    if (!root) return
    for (const cb of root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
      cb.disabled = false
      cb.classList.add("cursor-pointer")
    }
    for (const pre of root.querySelectorAll<HTMLPreElement>("pre")) {
      if (pre.querySelector(".md-copy-btn")) continue
      pre.style.position = "relative"
      const btn = document.createElement("button")
      btn.type = "button"
      btn.textContent = "Copy"
      btn.className = "md-copy-btn"
      pre.appendChild(btn)
    }
  }, [html])

  // Single delegated click & change handler (zero per-element teardown/rebind churn).
  const handleChange = (e: React.ChangeEvent<HTMLElement>) => {
    const target = e.target as HTMLInputElement
    if (target.tagName !== "INPUT" || target.type !== "checkbox") return
    const root = containerRef.current
    if (!root) return
    const all = [...root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    const idx = all.indexOf(target)
    if (idx >= 0) editor.toggleMarkdownCheckbox(path, idx)
  }

  const handleClick = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement
    const copyBtn = target.closest<HTMLButtonElement>(".md-copy-btn")
    if (copyBtn) {
      e.stopPropagation()
      const pre = copyBtn.closest("pre")
      const code = pre?.querySelector("code")?.textContent ?? pre?.textContent ?? ""
      void api.copyText(code)
      copyBtn.textContent = "Copied"
      setTimeout(() => {
        copyBtn.textContent = "Copy"
      }, 1200)
      return
    }
    const anchor = target.closest("a")
    if (!anchor) return
    e.preventDefault()
    const href = anchor.getAttribute("href")
    if (!href) return
    if (/^https?:\/\//i.test(href) || href.startsWith("mailto:")) {
      void api.openExternal(href)
      return
    }
    if (href.startsWith("#")) {
      const id = decodeURIComponent(href.slice(1))
      const el = containerRef.current?.querySelector(`[id="${CSS.escape(id)}"]`)
      el?.scrollIntoView({ behavior: "smooth" })
      return
    }
    const cleanHref = href.split("#")[0].split("?")[0]
    if (!cleanHref) return
    void api
      .resolvePath(dirname(path), cleanHref)
      .then((abs) => {
        if (abs) void openFile(abs)
        else toast(`file not found: ${cleanHref}`)
      })
      .catch(() => {})
  }

  return (
    <div
      ref={containerRef}
      onPointerDown={() => set({ focusArea: "editor" })}
      className="h-full w-full overflow-y-auto bg-[hsl(var(--editor-bg))] px-8 py-7"
    >
      <article
        className="md-prose selectable mx-auto max-w-2xl"
        onClick={handleClick}
        onChange={handleChange}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  )
}
