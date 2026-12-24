mod backup;
mod cli;
mod models;
mod git_ops;
mod workflow;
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
            get_all_commits,
            search_commits,
            get_commit_message,
            get_branches,
            get_status,
            get_repo_indicators,
            get_diff,
            stage_files,
            unstage_files,
            stage_all,
            commit,
            undo_commit,
            create_branch,
            checkout_branch,
            branch_unique_commits,
            delete_branch,
            set_upstream,
            get_remotes,
            fetch,
            get_tags,
            get_stashes,
            stash_save,
            stash_pop,
            stash_apply,
            stash_drop,
            get_commit_files,
            init_repo,
            clone_repo,
            strip_remote_secret,
            git_push,
            push_branch,
            git_pull,
            discard_files,
            merge_branch,
            squash_merge,
            rebase_branch,
            rename_branch,
            cherry_pick,
            revert_commit,
            reset_to_commit,
            checkout_commit,
            checkout_remote_branch,
            create_tag,
            delete_tag,
            push_tags,
            delete_remote_branch,
            get_file_history,
            add_remote,
            remove_remote,
            get_branches_ahead_behind,
            open_in_explorer,
            open_terminal,
            get_repo_state,
            operation_action,
            get_conflict,
            resolve_with_side,
            save_resolution,
            get_rebase_commits,
            interactive_rebase,
            get_reflog,
            compare_refs,
            get_range_diff,
            get_blame,
            add_to_gitignore,
            tracked_matching,
            untrack_files,
            save_patch,
            set_identity,
            open_file,
            open_in_editor,
            reveal_file,
            apply_lines,
            get_remote_url,
            save_export,
            read_export,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
