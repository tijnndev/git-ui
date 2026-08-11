mod models;
mod git_ops;
mod commands;

use commands::*;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .invoke_handler(tauri::generate_handler![
            get_repo_summary,
            get_commits,
            get_all_commits,
            get_branches,
            get_status,
            is_repo_dirty,
            get_diff,
            stage_file,
            unstage_file,
            stage_all,
            commit,
            create_branch,
            checkout_branch,
            delete_branch,
            get_remotes,
            fetch,
            get_tags,
            get_stashes,
            stash_save,
            stash_pop,
            get_commit_files,
            init_repo,
            clone_repo,
            git_push,
            get_remote_url,
            git_pull,
            discard_file,
            merge_branch,
            rename_branch,
            amend_commit,
            stash_drop,
            cherry_pick,
            revert_commit,
            reset_to_commit,
            checkout_commit,
            create_tag,
            delete_tag,
            get_file_history,
            add_remote,
            remove_remote,
            fetch_all,
            open_in_explorer,
            rebase_branch,
            checkout_remote_branch,
            stash_apply,
            push_upstream,
            force_push,
            open_terminal,
            discard_all,
            push_tag,
            push_all_tags,
            delete_remote_branch,
            squash_merge,
            get_branches_ahead_behind,
            get_head_behind,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
