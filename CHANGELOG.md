# Changelog

## v0.1.14

### Calx Language Support
- Added lazy-loaded syntax highlighting for **Calx** (`.calx` files and ` ```calx ` Markdown code fences) based on Calx's official grammar, including keywords, primitive types, `///` doc comments, `@` attributes, numeric type suffixes, `{expr}` string interpolation, and multi-line raw strings (`#"..."#` / `##"..."##` / `###"..."###`).
- Added the official Calx `C-x` monogram file icon in Metaxy's muted file-tree palette.

## v0.1.13

### Fast-Typing & Terminal Input Fixes
- Fixed duplicated uppercase text and blank space gaps during fast/aggressive typing on macOS `WKWebView` (works around `xterm.js` `#6078` by keeping the hidden helper textarea cleared whenever not actively composing IME text).
- Added a strict FIFO write queue with burst coalescing for terminal input so rapid keystrokes can never overtake each other across Tauri IPC.

## v0.1.12

### PDF Viewer Zoom Controls
- Added a dedicated top toolbar to the built-in PDF viewer with a grouped **Zoom Out / Fit / Zoom In** control pill, clean preset zoom stepping (`25%`–`400%`), Fit Width button, page badge (`1 / 12`), dark-page invert toggle, Copy File, and Open in Default App.
- Added **`⌘+`**, **`⌘-`**, and **`⌘0`** keyboard zoom shortcuts while viewing PDFs (alongside trackpad pinch-to-zoom).

### Accidental Quit Protection (`⌘Q`)
- Added **Settings › General › Press `⌘Q` twice to quit** (enabled by default, synced across all open windows).
- Pressing `⌘Q` once shows a top-center countdown HUD (`Press ⌘Q again to quit`, cancellable with `Esc`); pressing `⌘Q` again within `1.8s` quits cleanly across all windows (and still quits immediately when zero windows are open).

## v0.1.11

### Built-in PDF Reader
- Added a lazy-loaded multi-page PDF reader (`pdfjs-dist`, zero startup overhead until you open a `.pdf`) streamed over raw binary Tauri IPC (`read_binary`).
- Supports Retina canvas rendering with virtualized off-screen bitmap release, selectable text layer (`⌘C` copy), trackpad pinch-to-zoom & fit-width controls, page counter, dark-mode page invert toggle, right-click context menu, and flash-free live reload when a PDF is regenerated on disk.

## v0.1.10

### Terminal Keyboard Protocol (Kitty & `modifyOtherKeys`)
- Added **Kitty Keyboard Protocol** Flag 1 (`Disambiguate escape codes`: `CSI ? u`, `CSI > u`, `CSI < u`, `CSI = u`) with separate normal/alternate screen stacks and reset handling (`RIS` / `DECSTR`).
- Added **xterm `modifyOtherKeys`** support (`CSI > 4 ; 1|2 m` and `CSI ? 4 m` query) plus a legacy VT fallback mapping `Shift+Enter` to `\x1b\r`.
- Fixes `Shift+Enter` newline insertion across **AGY CLI, Claude Code, Codex, OpenCode, and `zsh`**, while unlocking disambiguated `Ctrl+Enter`, `Shift+Tab`, `Option+Backspace`, `Ctrl+I` / `Ctrl+M` / `Ctrl+[`, and zero-delay `Escape` in modern TUIs and Vim/Neovim.

## v0.1.9

### Session-to-session communication (`mxy`)
- Terminal tabs and CLI agents (Claude Code, AGY, Codex, OpenCode, shells, dev servers) can now discover, read, and message each other over a private per-user Unix socket (`chmod 0600`):
  - `mxy tabs [--all] [--json]` — list open terminal tabs in the current window (or across all windows with `--all`)
  - `mxy read <target> [-n 60]` — read the clean rendered screen from another tab
  - `mxy send <target> [--wait] <message>` — send and submit a message to another tab (supports multi-line stdin, bracketed paste, `--key ctrl-c`, and `--wait` to return once the tab finishes responding)
  - `mxy wait <target> [--idle 4]` — wait for a tab to finish responding and print its rendered output
- Window-scoped by default (`METAXY_WINDOW`, `METAXY_TAB`, `METAXY_IPC`, `METAXY_BIN`), with an opt-out toggle in **Settings › General › Allow CLI tab control (`mxy`)**.
- Existing `~/.local/bin/mxy` launchers automatically refresh on launch so no manual reinstall is needed.

### Open Media, HEIC & SVG Copy
- Native macOS **HEIC / HEIF / HIF / TIFF** viewing (and automatic `sips` fallback for misnamed images) with cached previews, file icons, zoom, dimensions, and lossless copy.
- Right-click context menu and `⌘C` directly on open images, SVGs, video thumbnails, and audio files (`Copy Image`, `Copy SVG Code`, `Copy Thumbnail Image`, `Copy File`, `Paste Path into Terminal`, `Reveal in Finder`, `Open in Default App`), plus a Copy toolbar button and editor tab menu actions.
- Direct binary IPC clipboard transfer with crisp SVG rasterization and immediate canvas cleanup.

### Fixes & Cleanup
- Replaced `pbcopy`/`pbpaste` subprocesses with in-process macOS `NSPasteboard` (fixes UTF-8/emoji issues on Finder-launched builds) and tightened clipboard focus routing across CodeMirror, preview iframes, MediaView, and xterm.
- Moved PTY kill/reap off the main thread and cleaned up owned PTYs on webview reload.
- Serialized Git fetch/pull/push operations, added timeouts on silent background fetches, ignored `FETCH_HEAD` watcher noise, and fixed remote branch switching/worktree creation.
- Fixed renaming/moving open binary media tabs, async tab-close races, `OpLog` restore buffer reloads, and symlink-preserving recursive directory copies.
- Pruned dead code and eliminated all Rust Clippy and Vite build warnings.

## v0.1.8
- Unified `Edit › Cut / Copy / Paste / Select All` routing across File Tree, Terminal, Editor, and previews (fixing `⌘V` image/file paste on macOS WKWebView).
- Added background Git auto-fetch setting, spinning fetch/refresh feedback, and inline Git action status.
- Targeted `MediaView` refresh on file changes and reaped spawned child processes cleanly.

## v0.1.7
- Native macOS `NSPasteboard` file copy, cut, and paste into and out of the file explorer.
- File tree performance optimizations (GPU drag pill, batched directory refresh, cached sorting, `.godot` skip).
- Switched CI release workflow to a single `macos-15-intel` cross-compile job for reliable `aarch64` + `x86_64` builds.

## v0.1.6
- Multi-select in the file tree (`Shift+Click`, `⌘Click`, `⌘A`) with bulk trash, copy, drag, and context menu actions.
- Replaced blocking dialog sheets with standalone native `NSAlert` modals.
- Improved empty-image handling and auto-retry in `MediaView`.

## v0.1.5
- Added Godot & GDScript / GDShader / `.tscn` / `.tres` syntax highlighting and custom muted file icons.
- Fixed terminal OSC 8 / web / file links and PTY/xterm width synchronization on resize.

## v0.1.4
- Reliable terminal paste for agent CLIs, Astro/MDX syntax highlighting, and window-aware `mxy` file & `-p` preview launcher.

## v0.1.3
- Smoother TUI resize transitions and native "Don't ask again" Trash confirmation option.

## v0.1.2
- Native drag-and-drop files into and out of Metaxy (Finder, Slack, Firefox, etc.) and video poster thumbnails.

## v0.1.1
- Cross-window sync for shortcuts, preferences, theme, and CLI presets; deduplicated branch/worktree switcher, right-click branch rename, and empty-state watermark.

## v0.1.0
- Initial release of Metaxy: lean native macOS workspace for coding alongside CLI agents with Git worktrees, file explorer, CodeMirror 6 editor, live previews, and hidden-file controls.
