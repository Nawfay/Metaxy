<img src="src-tauri/icons/icon.svg" width="64" height="64" alt="Metaxy" />

# Metaxy

A calm, lean desktop IDE built for working alongside terminal coding agents. Terminals, git, and code sit side by side with zero clutter.

![Metaxy editor, file tree, and agent terminal](docs/workspace.jpg)

## Features

**Terminals & Agents**
- First-class terminal launcher (`⌘T`) with built-in profiles for **Claude Code**, **Codex**, **AGY**, plain shells, and custom commands.
- Auto-discovers past agent sessions across your repo and worktrees so you can **resume** or **fork** directly into a new tab or a parallel worktree.
- Terminals stay alive when returning Home or switching repos, with a live session tracker on the Home screen.
- Dock terminals on the right or bottom, drag to reorder tabs, and highlight any terminal output to save a note (`⇧⌘S`).

**Git & Worktrees**
- Full branch switcher in the top bar (switch, create, rename, delete) alongside parallel git worktrees.
- Live merge-tree conflict radar warns before branches collide, with inline conflict resolution (`zdiff3`), commit history hover cards & diffs, `.gitignore` actions, and undoable git operations (`⌥⌘Z`).
- Start new projects, clone repositories (HTTPS or SSH), or initialize git right from the app.

**Editor & Previews**
- CodeMirror 6 with syntax highlighting, autosave, quick open (`⌘P`), ripgrep project search (`⇧⌘F`), drag-and-drop file tree, and custom muted language icons.
- Built-in rendered preview & split views for **Markdown**, **HTML**, **SVG**, and native **images, video, and audio**.
- Full tabbed **Settings** (`⌘,`) with live editor/terminal customization, configurable Agent CLIs, and an interactive **Keyboard Shortcuts** editor.
- Install the `mxy` command in PATH from **Settings › General** to launch from any terminal with `mxy .`.

## Install (macOS)

Download the latest `.dmg` from [Releases](https://github.com/Nawfay/Metaxy/releases) and drag `Metaxy.app` into `/Applications`.

Because builds aren't Apple-notarized yet, run once if macOS blocks opening it:

```sh
xattr -cr /Applications/Metaxy.app
```

Metaxy checks for signed updates automatically on startup (or via **Metaxy › Check for Updates…**).

## Development

```sh
npm install
npm run tauri dev
```

Run Rust backend tests:

```sh
cd src-tauri && cargo test
```
