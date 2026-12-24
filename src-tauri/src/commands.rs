//! Tauri command handlers. `command(async)` keeps slow git calls (network, hooks) off
//! the UI thread.

use tauri::command;

use crate::cli::Auth;
use crate::models::*;
use crate::{git_ops, workflow};

#[command(async)]
pub fn get_repo_summary(repo_path: String) -> Result<RepoSummary, String> {
    git_ops::get_repo_summary(&repo_path)
}

#[command(async)]
pub fn get_all_commits(repo_path: String, limit: Option<usize>, include_remotes: Option<bool>) -> Result<Vec<CommitInfo>, String> {
    git_ops::get_all_commits(&repo_path, limit.unwrap_or(500), include_remotes.unwrap_or(true))
}

#[command(async)]
pub fn search_commits(repo_path: String, query: String, include_remotes: Option<bool>) -> Result<Vec<CommitInfo>, String> {
    git_ops::search_commits(&repo_path, &query, 1000, include_remotes.unwrap_or(true))
}

#[command(async)]
pub fn get_commit_message(repo_path: String, rev: String) -> Result<String, String> {
    git_ops::get_commit_message(&repo_path, &rev)
}

#[command(async)]
pub fn get_branches(repo_path: String) -> Result<Vec<BranchInfo>, String> {
    git_ops::get_branches(&repo_path)
}

#[command(async)]
pub fn get_status(repo_path: String) -> Result<Vec<FileStatus>, String> {
    git_ops::get_status(&repo_path)
}

#[command(async)]
pub fn get_repo_indicators(repo_path: String) -> Result<RepoIndicators, String> {
    git_ops::get_repo_indicators(&repo_path)
}

#[command(async)]
pub fn get_diff(repo_path: String, commit_oid: Option<String>, staged: Option<bool>, file_path: Option<String>) -> Result<Vec<FileDiff>, String> {
    git_ops::get_diff(&repo_path, commit_oid, staged.unwrap_or(false), file_path)
}

#[command(async)]
pub fn stage_files(repo_path: String, paths: Vec<String>) -> Result<(), String> {
    git_ops::stage_files(&repo_path, &paths)
}

#[command(async)]
pub fn unstage_files(repo_path: String, paths: Vec<String>) -> Result<(), String> {
    git_ops::unstage_files(&repo_path, &paths)
}

#[command(async)]
pub fn stage_all(repo_path: String) -> Result<(), String> {
    git_ops::stage_all(&repo_path)
}

#[command(async)]
pub fn commit(repo_path: String, message: String, amend: bool, no_verify: bool) -> Result<String, String> {
    git_ops::commit(&repo_path, &message, amend, no_verify)
}

#[command(async)]
pub fn undo_commit(repo_path: String) -> Result<String, String> {
    git_ops::undo_commit(&repo_path)
}

#[command(async)]
pub fn create_branch(repo_path: String, name: String, from_oid: Option<String>) -> Result<(), String> {
    git_ops::create_branch(&repo_path, &name, from_oid)
}

#[command(async)]
pub fn checkout_branch(repo_path: String, branch_name: String) -> Result<(), String> {
    git_ops::checkout_branch(&repo_path, &branch_name)
}

#[command(async)]
pub fn branch_unique_commits(repo_path: String, branch_name: String) -> Result<u32, String> {
    git_ops::branch_unique_commits(&repo_path, &branch_name)
}

#[command(async)]
pub fn delete_branch(repo_path: String, branch_name: String, force: bool) -> Result<(), String> {
    git_ops::delete_branch(&repo_path, &branch_name, force)
}

#[command(async)]
pub fn set_upstream(repo_path: String, branch_name: String, upstream: Option<String>) -> Result<(), String> {
    git_ops::set_upstream(&repo_path, &branch_name, upstream.as_deref())
}

#[command(async)]
pub fn get_remotes(repo_path: String) -> Result<Vec<RemoteInfo>, String> {
    git_ops::get_remotes(&repo_path)
}

#[command(async)]
pub fn fetch(repo_path: String, remote_name: String, prune: bool, auth: Option<Auth>) -> Result<(), String> {
    git_ops::fetch(&repo_path, &remote_name, prune, auth.as_ref())
}

#[command(async)]
pub fn get_tags(repo_path: String) -> Result<Vec<TagInfo>, String> {
    git_ops::get_tags(&repo_path)
}

#[command(async)]
pub fn get_stashes(repo_path: String) -> Result<Vec<StashInfo>, String> {
    git_ops::get_stashes(&repo_path)
}

#[command(async)]
pub fn stash_save(repo_path: String, message: String, include_untracked: bool, staged_only: bool, paths: Vec<String>) -> Result<(), String> {
    git_ops::stash_save(&repo_path, &message, include_untracked, staged_only, &paths)
}

#[command(async)]
pub fn stash_pop(repo_path: String, index: usize) -> Result<(), String> {
    git_ops::stash_action(&repo_path, "pop", index)
}

#[command(async)]
pub fn stash_apply(repo_path: String, index: usize) -> Result<(), String> {
    git_ops::stash_action(&repo_path, "apply", index)
}

#[command(async)]
pub fn stash_drop(repo_path: String, index: usize) -> Result<(), String> {
    git_ops::stash_action(&repo_path, "drop", index)
}

#[command(async)]
pub fn get_commit_files(repo_path: String, commit_oid: String) -> Result<Vec<FileStatus>, String> {
    git_ops::get_commit_files(&repo_path, &commit_oid)
}

#[command(async)]
pub fn init_repo(repo_path: String) -> Result<(), String> {
    git_ops::init_repo(&repo_path)
}

#[command(async)]
pub fn clone_repo(url: String, dest: String, auth: Option<Auth>) -> Result<(), String> {
    git_ops::clone_repo(&url, &dest, auth.as_ref())
}

#[command(async)]
pub fn strip_remote_secret(repo_path: String, remote: String) -> Result<(), String> {
    git_ops::strip_remote_secret(&repo_path, &remote)
}

#[command(async)]
pub fn git_push(repo_path: String, auth: Option<Auth>) -> Result<String, String> {
    git_ops::push(&repo_path, auth.as_ref())
}

#[command(async)]
pub fn push_branch(repo_path: String, remote: String, branch: String, force: bool, auth: Option<Auth>) -> Result<String, String> {
    git_ops::push_branch(&repo_path, &remote, &branch, force, auth.as_ref())
}

#[command(async)]
pub fn git_pull(repo_path: String, strategy: String, prune: bool, auth: Option<Auth>) -> Result<String, String> {
    git_ops::pull(&repo_path, &strategy, prune, auth.as_ref())
}

#[command(async)]
pub fn discard_files(repo_path: String, paths: Vec<String>) -> Result<(), String> {
    git_ops::discard_files(&repo_path, &paths)
}

#[command(async)]
pub fn merge_branch(repo_path: String, branch_name: String) -> Result<String, String> {
    git_ops::merge_branch(&repo_path, &branch_name)
}

#[command(async)]
pub fn squash_merge(repo_path: String, branch_name: String) -> Result<String, String> {
    git_ops::squash_merge(&repo_path, &branch_name)
}

#[command(async)]
pub fn rebase_branch(repo_path: String, onto_branch: String) -> Result<(), String> {
    git_ops::rebase_branch(&repo_path, &onto_branch)
}

#[command(async)]
pub fn rename_branch(repo_path: String, old_name: String, new_name: String) -> Result<(), String> {
    git_ops::rename_branch(&repo_path, &old_name, &new_name)
}

#[command(async)]
pub fn cherry_pick(repo_path: String, commit_oid: String) -> Result<(), String> {
    git_ops::cherry_pick(&repo_path, &commit_oid)
}

#[command(async)]
pub fn revert_commit(repo_path: String, commit_oid: String) -> Result<(), String> {
    git_ops::revert_commit(&repo_path, &commit_oid)
}

#[command(async)]
pub fn reset_to_commit(repo_path: String, commit_oid: String, mode: String) -> Result<(), String> {
    git_ops::reset_to_commit(&repo_path, &commit_oid, &mode)
}

#[command(async)]
pub fn checkout_commit(repo_path: String, commit_oid: String) -> Result<(), String> {
    git_ops::checkout_commit(&repo_path, &commit_oid)
}

#[command(async)]
pub fn checkout_remote_branch(repo_path: String, remote_branch: String) -> Result<(), String> {
    git_ops::checkout_remote_branch(&repo_path, &remote_branch)
}

#[command(async)]
pub fn create_tag(repo_path: String, name: String, commit_oid: String, message: Option<String>) -> Result<(), String> {
    git_ops::create_tag(&repo_path, &name, &commit_oid, message.as_deref())
}

#[command(async)]
pub fn delete_tag(repo_path: String, name: String) -> Result<(), String> {
    git_ops::delete_tag(&repo_path, &name)
}

#[command(async)]
pub fn push_tags(repo_path: String, tag_name: Option<String>, remote: String, auth: Option<Auth>) -> Result<(), String> {
    git_ops::push_tags(&repo_path, tag_name.as_deref(), &remote, auth.as_ref())
}

#[command(async)]
pub fn delete_remote_branch(repo_path: String, remote: String, branch: String, auth: Option<Auth>) -> Result<(), String> {
    git_ops::delete_remote_branch(&repo_path, &remote, &branch, auth.as_ref())
}

#[command(async)]
pub fn get_file_history(repo_path: String, file_path: String, limit: Option<usize>) -> Result<Vec<CommitInfo>, String> {
    git_ops::get_file_history(&repo_path, &file_path, limit.unwrap_or(200))
}

#[command(async)]
pub fn add_remote(repo_path: String, name: String, url: String) -> Result<(), String> {
    git_ops::add_remote(&repo_path, &name, &url)
}

#[command(async)]
pub fn remove_remote(repo_path: String, name: String) -> Result<(), String> {
    git_ops::remove_remote(&repo_path, &name)
}

#[command(async)]
pub fn get_branches_ahead_behind(repo_path: String) -> Result<Vec<BranchAheadBehind>, String> {
    git_ops::get_branches_ahead_behind(&repo_path)
}

#[command(async)]
pub fn open_in_explorer(path: String) -> Result<(), String> {
    git_ops::open_in_explorer(&path)
}

#[command(async)]
pub fn open_terminal(path: String) -> Result<(), String> {
    git_ops::open_terminal(&path)
}

#[command(async)]
pub fn get_repo_state(repo_path: String) -> Result<RepoState, String> {
    workflow::get_repo_state(&repo_path)
}

#[command(async)]
pub fn operation_action(repo_path: String, action: String) -> Result<String, String> {
    workflow::operation_action(&repo_path, &action)
}

#[command(async)]
pub fn get_conflict(repo_path: String, file_path: String) -> Result<ConflictFile, String> {
    workflow::get_conflict(&repo_path, &file_path)
}

#[command(async)]
pub fn resolve_with_side(repo_path: String, paths: Vec<String>, side: String) -> Result<(), String> {
    workflow::resolve_with_side(&repo_path, &paths, &side)
}

#[command(async)]
pub fn save_resolution(repo_path: String, file_path: String, expected: String, content: String) -> Result<(), String> {
    workflow::save_resolution(&repo_path, &file_path, &expected, &content)
}

#[command(async)]
pub fn get_rebase_commits(repo_path: String, from_oid: String) -> Result<Vec<RebaseCommit>, String> {
    workflow::get_rebase_commits(&repo_path, &from_oid)
}

#[command(async)]
pub fn interactive_rebase(repo_path: String, from_oid: String, steps: Vec<RebaseStep>) -> Result<String, String> {
    workflow::interactive_rebase(&repo_path, &from_oid, &steps)
}

#[command(async)]
pub fn get_reflog(repo_path: String, limit: Option<usize>) -> Result<Vec<ReflogEntry>, String> {
    workflow::get_reflog(&repo_path, limit.unwrap_or(200))
}

#[command(async)]
pub fn compare_refs(repo_path: String, base: String, head: String) -> Result<Comparison, String> {
    workflow::compare_refs(&repo_path, &base, &head)
}

#[command(async)]
pub fn get_range_diff(repo_path: String, base: String, head: String, file_path: String) -> Result<Vec<FileDiff>, String> {
    workflow::get_range_diff(&repo_path, &base, &head, &file_path)
}

#[command(async)]
pub fn get_blame(repo_path: String, file_path: String, rev: Option<String>) -> Result<Vec<BlameLine>, String> {
    workflow::get_blame(&repo_path, &file_path, rev.as_deref())
}

#[command(async)]
pub fn add_to_gitignore(repo_path: String, patterns: Vec<String>) -> Result<Vec<String>, String> {
    workflow::add_to_gitignore(&repo_path, &patterns)
}

#[command(async)]
pub fn tracked_matching(repo_path: String, patterns: Vec<String>) -> Result<Vec<String>, String> {
    workflow::tracked_matching(&repo_path, &patterns)
}

#[command(async)]
pub fn untrack_files(repo_path: String, paths: Vec<String>) -> Result<(), String> {
    workflow::untrack_files(&repo_path, &paths)
}

#[command(async)]
pub fn save_patch(repo_path: String, paths: Vec<String>, staged: bool, dest: String) -> Result<(), String> {
    workflow::save_patch(&repo_path, &paths, staged, &dest)
}

#[command(async)]
pub fn set_identity(repo_path: String, name: String, email: String, global: bool) -> Result<(), String> {
    workflow::set_identity(&repo_path, &name, &email, global)
}

#[command(async)]
pub fn open_file(repo_path: String, file_path: String) -> Result<(), String> {
    workflow::open_file(&repo_path, &file_path)
}

#[command(async)]
pub fn open_in_editor(repo_path: String, file_path: String, editor: String) -> Result<(), String> {
    workflow::open_in_editor(&repo_path, &file_path, &editor)
}

#[command(async)]
pub fn reveal_file(repo_path: String, file_path: String) -> Result<(), String> {
    workflow::reveal_file(&repo_path, &file_path)
}

#[command(async)]
#[allow(clippy::too_many_arguments)]
pub fn apply_lines(repo_path: String, file_path: String, status: String, hunk: DiffHunk, selected: Vec<usize>, only_hunk: bool, action: String) -> Result<(), String> {
    workflow::apply_lines(&repo_path, &file_path, &status, &hunk, &selected, only_hunk, &action)
}

/// Used by the frontend to pick the account that belongs to a remote.
#[command(async)]
pub fn get_remote_url(repo_path: String, remote: String) -> Result<String, String> {
    let repo = git_ops::open_repo(&repo_path)?;
    let rem = repo.find_remote(&remote).map_err(|e| e.message().to_string())?;
    Ok(rem.url().unwrap_or("").to_string())
}

#[command(async)]
pub fn save_export(path: String, contents: String) -> Result<(), String> {
    crate::backup::save(&path, &contents)
}

#[command(async)]
pub fn read_export(path: String) -> Result<String, String> {
    crate::backup::read(&path)
}
