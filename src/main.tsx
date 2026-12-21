import { invoke } from "@tauri-apps/api/core"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import App from "./App"
import "./index.css"

if (import.meta.env.DEV) {
  const forward = (level: string, message: string) => void invoke("log_webview", { level, message }).catch(() => {})
  window.addEventListener("error", (e) => forward("error", `${e.message} @ ${e.filename}:${e.lineno}`))
  window.addEventListener("unhandledrejection", (e) => forward("rejection", String(e.reason?.stack ?? e.reason)))
  const original = console.error
  console.error = (...args: unknown[]) => {
    forward("console", args.map(String).join(" "))
    original(...args)
  }
  forward("info", "webview loaded")
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
