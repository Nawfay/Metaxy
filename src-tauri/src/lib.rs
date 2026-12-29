mod agents;
mod files;
mod git;
mod ipc;
mod search;
mod terminal;
mod tools;
mod watch;
mod windows;

use tauri::{Manager, RunEvent, WindowEvent};

pub use ipc::ctl_main;

#[derive(Default)]
pub struct AppState {
    pub watchers: watch::Watchers,
    pub terminals: terminal::Terminals,
    pub windows: windows::Windows,
    pub ipc: ipc::IpcState,
}

#[tauri::command]
fn log_webview(level: String, message: String) {
    eprintln!("[webview {level}] {message}");
}

pub fn run() {
    let builder = tauri::Builder::default()
        // A second launch (e.g. `mxy .`, `mxy file.ts:42`, or `mxy -p preview.html`) routes here.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let req = windows::launch_from_args(&argv, &cwd);
            let _ = windows::handle_launch(app, req);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_drag::init())
        .plugin(tauri_plugin_process::init());
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    let app = builder
        .manage(AppState::default())
        .setup(|app| {
            ipc::start_server(app.handle().clone());
            windows::refresh_installed_cli();
            Ok(())
        })
        .on_menu_event(|app, event| {
            if event.id() == windows::QUIT_MENU_ID {
                windows::handle_quit_menu(app);
            }
        })
        .on_window_event(|window, event| {
            if let WindowEvent::Destroyed = event {
                windows::closed(window.app_handle(), window.label());
            }
        })
        .invoke_handler(tauri::generate_handler![
            log_webview,
            windows::startup,
            windows::new_window,
            windows::focus_window_for,
            windows::register_repo,
            windows::cli_status,
            windows::install_cli,
            windows::confirm_with_suppress,
            windows::native_edit_action,
            windows::set_confirm_quit,
            windows::cancel_quit,
            files::list_dir,
            files::list_files,
            files::read_text,
            files::read_binary,
            files::write_text,
            files::path_exists,
            files::resolve_path,
            files::create_file,
            files::create_dir,
            files::rename_path,
            files::duplicate_path,
            files::copy_into,
            files::trash_path,
            files::reveal,
            files::open_external,
            files::video_thumbnail,
            files::image_preview,
            files::copy_text,
            files::read_clipboard,
            files::copy_files,
            files::copy_image,
            files::copy_image_bytes,
            files::read_clipboard_files,
            files::paste_clipboard_image,
            files::notes_load,
            files::notes_save,
            search::search_text,
            terminal::term_spawn,
            terminal::term_write,
            terminal::term_resize,
            terminal::term_kill,
            terminal::term_foreground,
            terminal::term_set_title,
            ipc::set_ipc_enabled,
            ipc::ipc_reply,
            agents::discover_agent_sessions,
            agents::delete_agent_session,
            watch::watch,
            git::repo_open,
            git::git_worktrees,
            git::git_status,
            git::git_branches,
            git::git_default_branch,
            git::git_checks,
            git::git_log,
            git::git_show,
            git::git_branch_diff,
            git::git_commit_details,
            git::ops::git_init,
            git::ops::git_clone,
            git::ops::git_stage,
            git::ops::git_unstage,
            git::ops::git_commit,
            git::ops::git_discard,
            git::ops::git_discard_all,
            git::ops::git_branch_delete,
            git::ops::git_branch_rename,
            git::ops::git_switch,
            git::ops::git_worktree_path,
            git::ops::git_worktree_add,
            git::ops::git_worktree_remove,
            git::ops::git_sync,
            git::ops::git_land,
            git::ops::git_continue,
            git::ops::git_abort,
            git::ops::git_skip,
            git::ops::git_fetch,
            git::ops::git_pull,
            git::ops::git_push,
            git::ops::git_undo,
            git::ops::git_restore_entry,
            git::ops::git_oplog,
            git::ops::git_merge_check,
            git::ops::git_add_gitignore,
            git::ops::git_apply_gitignore,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Metaxy");

    app.run(|handle, event| match event {
        // Clicking the dock icon with no windows open starts a fresh one.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { has_visible_windows: false, .. } => {
            let _ = windows::create(handle, None);
        }
        // Terminals end with the app; clean up IPC socket and nothing keeps running after quit.
        RunEvent::Exit => {
            let state = handle.state::<AppState>();
            state.ipc.cleanup();
            state.terminals.kill_all();
        }
        _ => {}
    });
}
