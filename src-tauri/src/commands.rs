use tauri::command;
use std::process::Command;
use crate::models::*;
use crate::git_ops;

fn git_cmd() -> Command {
    let mut cmd = Command::new("git");
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Inject `username:token@` into an HTTPS remote URL so git can authenticate
/// without relying on a credential helper.
fn inject_credentials_into_url(url: &str, username: &str, token: &str) -> String {
    if let Some(pos) = url.find("://") {
        let (scheme, rest) = url.split_at(pos + 3);
        format!("{}{}:{}@{}", scheme, username, token, rest)
    } else {
        url.to_string()
    }
}

/// Look up the URL of a named remote using git2.
fn resolve_remote_url(repo_path: &str, remote: &str) -> Result<String, String> {
    use git2::Repository;
    let repo = Repository::open(repo_path).map_err(|e| e.to_string())?;
    let rem = repo.find_remote(remote).map_err(|e| e.to_string())?;
    Ok(rem.url().unwrap_or("").to_string())
}

/// Return the short name of the current (HEAD) branch, or `None` if HEAD is
/// detached.
fn current_branch_name(repo_path: &str) -> Option<String> {
    use git2::Repository;
    let repo = Repository::open(repo_path).ok()?;
    let head = repo.head().ok()?;
    let name = head.shorthand().map(|s| s.to_string());
    name
}

/// Return `true` if the current (HEAD) branch tracks an upstream
/// (branch.*.merge is set). `false` for a detached HEAD or a branch with no
/// tracking upstream.
fn current_branch_has_upstream(repo_path: &str) -> bool {
    use git2::{Repository, BranchType};
    let repo = match Repository::open(repo_path) {
        Ok(r) => r,
        Err(_) => return false,
    };
    let head = match repo.head() {
        Ok(h) => h,
        Err(_) => return false,
    };
    if !head.is_branch() {
        return false;
    }
    let name = match head.shorthand() {
        Some(n) => n,
        None => return false,
    };
    let branch = match repo.find_branch(name, BranchType::Local) {
        Ok(b) => b,
        Err(_) => return false,
    };
    let has_upstream = branch.upstream().is_ok();
    has_upstream
}

/// From `https://user:token@github.com/path` extract `https://user:token@github.com/`
/// and `https://github.com/` so we can build a git `url.<auth>.insteadOf=<clean>` rule.
fn url_bases(auth_url: &str) -> Option<(String, String)> {
    let scheme_end = auth_url.find("://")?;
    let scheme = &auth_url[..scheme_end + 3]; // "https://"
    let rest = &auth_url[scheme_end + 3..];
    let at = rest.find('@')?;
    let userinfo = &rest[..at];               // "user:token"
    let after_at = &rest[at + 1..];
    let host_end = after_at.find('/').unwrap_or(after_at.len());
    let host = &after_at[..host_end];         // "github.com"
    let auth_base = format!("{}{}@{}/", scheme, userinfo, host);
    let clean_base = format!("{}{}/", scheme, host);
    Some((auth_base, clean_base))
}

#[command]
pub fn get_repo_summary(repo_path: String) -> Result<RepoSummary, String> {
    git_ops::get_repo_summary(&repo_path)
}

#[command]
pub fn get_commits(repo_path: String, branch: Option<String>, limit: Option<usize>) -> Result<Vec<CommitInfo>, String> {
    git_ops::get_commits(&repo_path, branch, limit.unwrap_or(500))
}

#[command]
pub fn get_all_commits(repo_path: String, limit: Option<usize>) -> Result<Vec<CommitInfo>, String> {
    git_ops::get_all_commits(&repo_path, limit.unwrap_or(500))
}

#[command]
pub fn get_branches(repo_path: String) -> Result<Vec<BranchInfo>, String> {
    git_ops::get_branches(&repo_path)
}

#[command]
pub fn get_status(repo_path: String) -> Result<Vec<FileStatus>, String> {
    git_ops::get_status(&repo_path)
}

#[command]
pub fn is_repo_dirty(repo_path: String) -> Result<bool, String> {
    git_ops::is_repo_dirty(&repo_path)
}

#[command]
pub fn get_diff(repo_path: String, commit_oid: Option<String>, staged: Option<bool>) -> Result<Vec<FileDiff>, String> {
    git_ops::get_diff(&repo_path, commit_oid, staged.unwrap_or(false))
}

#[command]
pub fn stage_file(repo_path: String, file_path: String) -> Result<(), String> {
    git_ops::stage_file(&repo_path, &file_path)
}

#[command]
pub fn unstage_file(repo_path: String, file_path: String) -> Result<(), String> {
    git_ops::unstage_file(&repo_path, &file_path)
}

#[command]
pub fn stage_all(repo_path: String) -> Result<(), String> {
    git_ops::stage_all(&repo_path)
}

#[command]
pub fn commit(repo_path: String, message: String) -> Result<String, String> {
    git_ops::commit(&repo_path, &message)
}

#[command]
pub fn create_branch(repo_path: String, name: String, from_oid: Option<String>) -> Result<(), String> {
    git_ops::create_branch(&repo_path, &name, from_oid)
}

#[command]
pub fn checkout_branch(repo_path: String, branch_name: String) -> Result<(), String> {
    git_ops::checkout_branch(&repo_path, &branch_name)
}

#[command]
pub fn delete_branch(repo_path: String, branch_name: String) -> Result<(), String> {
    git_ops::delete_branch(&repo_path, &branch_name)
}

#[command]
pub fn get_remotes(repo_path: String) -> Result<Vec<RemoteInfo>, String> {
    git_ops::get_remotes(&repo_path)
}

#[command]
pub fn fetch(repo_path: String, remote_name: String) -> Result<(), String> {
    git_ops::fetch(&repo_path, &remote_name)
}

#[command]
pub fn get_tags(repo_path: String) -> Result<Vec<TagInfo>, String> {
    git_ops::get_tags(&repo_path)
}

#[command]
pub fn get_stashes(repo_path: String) -> Result<Vec<StashInfo>, String> {
    git_ops::get_stashes(&repo_path)
}

#[command]
pub fn stash_save(repo_path: String, message: String) -> Result<(), String> {
    git_ops::stash_save(&repo_path, &message)
}

#[command]
pub fn stash_pop(repo_path: String) -> Result<(), String> {
    git_ops::stash_pop(&repo_path)
}

#[command]
pub fn get_commit_files(repo_path: String, commit_oid: String) -> Result<Vec<FileStatus>, String> {
    git_ops::get_commit_files(&repo_path, &commit_oid)
}

#[command]
pub fn init_repo(repo_path: String) -> Result<(), String> {
    git_ops::init_repo(&repo_path)
}

#[command]
pub fn clone_repo(url: String, dest: String) -> Result<(), String> {
    git_ops::clone_repo(&url, &dest)
}

#[command]
pub fn git_push(repo_path: String, remote: Option<String>, branch: Option<String>) -> Result<String, String> {
    let remote_name = remote.unwrap_or_else(|| "origin".to_string());

    let mut cmd = git_cmd();
    // Disable interactive prompting and the credential helper so git never blocks
    // waiting for terminal input in this windowless process.
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    cmd.arg("-c").arg("credential.helper=");
    cmd.arg("push").arg(&remote_name);
    if let Some(ref b) = branch {
        cmd.arg(b);
    }

    let output = cmd
        .current_dir(&repo_path)
        .output()
        .map_err(|e| format!("Failed to run git: {}", e))?;

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    let combined = format!("{}{}", stdout, stderr).trim().to_string();

    if output.status.success() {
        Ok(if combined.is_empty() { "Push successful".to_string() } else { combined })
    } else {
        Err(if combined.is_empty() { "git push failed".to_string() } else { combined })
    }
}

#[command]
pub fn get_remote_url(repo_path: String, remote: String) -> Result<String, String> {
    use git2::Repository;
    let repo = Repository::open(&repo_path).map_err(|e| e.to_string())?;
    let rem = repo.find_remote(&remote).map_err(|e| e.to_string())?;
    Ok(rem.url().unwrap_or("").to_string())
}

#[command]
pub fn git_pull(repo_path: String, remote: Option<String>) -> Result<String, String> {
    let arg = remote.unwrap_or_else(|| "origin".to_string());

    let mut cmd = git_cmd();

    // Never allow git to open an interactive prompt (/dev/tty or a GUI dialog).
    // This process has no terminal, so any attempt to prompt for credentials would
    // produce "bash: /dev/tty: No such device or address" and a fatal error.
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    // Always disable the credential helper so git never tries to invoke one.
    cmd.arg("-c").arg("credential.helper=");

    // `arg` is either a plain remote name (e.g. "origin") or an authenticated
    // HTTPS URL (e.g. "https://user:token@github.com/foo/bar.git") supplied by
    // the frontend. When it is an authenticated URL we use git's
    // url.<auth>.insteadOf rewriting so the stored remote URL (without
    // credentials) is transparently rewritten to the authenticated URL before
    // git touches the network.
    let is_https_with_userinfo = (arg.starts_with("http://") || arg.starts_with("https://"))
        && arg
            .find("://")
            .map(|i| arg[i + 3..].contains('@'))
            .unwrap_or(false);

    // When the current branch tracks an upstream, run a plain `git pull` so git
    // merges that upstream (branch.*.merge / @{u}) instead of the remote's
    // default branch. `git pull <remote>` would merge the remote's HEAD (e.g.
    // main) and silently report "Already up to date" even when the upstream has
    // new commits. If the branch has no upstream, fall back to `git pull <arg>`
    // (the legacy behavior) and surface an actionable hint on failure.
    let has_upstream = current_branch_has_upstream(&repo_path);

    if is_https_with_userinfo {
        // Use git's url.insteadOf rewriting so the stored remote URL (without
        // credentials) is transparently rewritten to the authenticated URL before
        // git touches the network.  This is more reliable than overriding
        // remote.<name>.url because git uses the rewritten URL directly rather
        // than re-resolving credentials through the (now-disabled) helper.
        if let Some((auth_base, clean_base)) = url_bases(&arg) {
            cmd.arg("-c")
                .arg(format!("url.{}.insteadOf={}", auth_base, clean_base));
        }
    }

    if has_upstream {
        cmd.arg("pull");
    } else {
        cmd.arg("pull").arg(&arg);
    }

    let output = cmd
        .current_dir(&repo_path)
        .output()
        .map_err(|e| format!("Failed to run git: {}", e))?;

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    let combined = format!("{}{}", stdout, stderr).trim().to_string();

    if output.status.success() {
        Ok(if combined.is_empty() { "Already up to date.".to_string() } else { combined })
    } else {
        // When the branch has no upstream, git fails with "There is no tracking
        // information for the current branch". Surface an actionable hint.
        if combined.contains("no tracking information") {
            let branch = current_branch_name(&repo_path).unwrap_or_else(|| "<branch>".to_string());
            // Default to the conventional remote name; the user can adjust.
            return Err(format!(
                "Branch '{}' has no upstream. Set one with: git branch --set-upstream-to=origin/{} {}",
                branch, branch, branch
            ));
        }
        Err(if combined.is_empty() { "git pull failed".to_string() } else { combined })
    }
}

#[command]
pub fn discard_file(repo_path: String, file_path: String) -> Result<(), String> {
    git_ops::discard_file(&repo_path, &file_path)
}

#[command]
pub fn merge_branch(repo_path: String, branch_name: String) -> Result<String, String> {
    git_ops::merge_branch(&repo_path, &branch_name)
}

#[command]
pub fn rename_branch(repo_path: String, old_name: String, new_name: String) -> Result<(), String> {
    git_ops::rename_branch(&repo_path, &old_name, &new_name)
}

#[command]
pub fn amend_commit(repo_path: String, message: String) -> Result<String, String> {
    git_ops::amend_commit(&repo_path, &message)
}

#[command]
pub fn stash_drop(repo_path: String, index: usize) -> Result<(), String> {
    git_ops::stash_drop(&repo_path, index)
}

#[command]
pub fn cherry_pick(repo_path: String, commit_oid: String) -> Result<(), String> {
    git_ops::cherry_pick(&repo_path, &commit_oid)
}

#[command]
pub fn revert_commit(repo_path: String, commit_oid: String) -> Result<(), String> {
    git_ops::revert_commit(&repo_path, &commit_oid)
}

#[command]
pub fn reset_to_commit(repo_path: String, commit_oid: String, mode: String) -> Result<(), String> {
    git_ops::reset_to_commit(&repo_path, &commit_oid, &mode)
}

#[command]
pub fn checkout_commit(repo_path: String, commit_oid: String) -> Result<(), String> {
    git_ops::checkout_commit(&repo_path, &commit_oid)
}

#[command]
pub fn create_tag(repo_path: String, name: String, commit_oid: String, message: Option<String>) -> Result<(), String> {
    git_ops::create_tag(&repo_path, &name, &commit_oid, message.as_deref())
}

#[command]
pub fn delete_tag(repo_path: String, name: String) -> Result<(), String> {
    git_ops::delete_tag(&repo_path, &name)
}

#[command]
pub fn get_file_history(repo_path: String, file_path: String, limit: Option<usize>) -> Result<Vec<crate::models::CommitInfo>, String> {
    git_ops::get_file_history(&repo_path, &file_path, limit.unwrap_or(200))
}

#[command]
pub fn add_remote(repo_path: String, name: String, url: String) -> Result<(), String> {
    git_ops::add_remote(&repo_path, &name, &url)
}

#[command]
pub fn remove_remote(repo_path: String, name: String) -> Result<(), String> {
    git_ops::remove_remote(&repo_path, &name)
}

#[command]
pub fn fetch_all(repo_path: String) -> Result<(), String> {
    git_ops::fetch_all(&repo_path)
}

#[command]
pub fn open_in_explorer(path: String) -> Result<(), String> {
    git_ops::open_in_explorer(&path)
}

#[command]
pub fn open_terminal(path: String) -> Result<(), String> {
    git_ops::open_terminal(&path)
}

#[command]
pub fn discard_all(repo_path: String) -> Result<(), String> {
    git_ops::discard_all(&repo_path)
}

#[command]
pub fn push_tag(repo_path: String, tag_name: String, remote: String) -> Result<(), String> {
    git_ops::push_tag(&repo_path, &tag_name, &remote)
}

#[command]
pub fn push_all_tags(repo_path: String, remote: String) -> Result<(), String> {
    git_ops::push_all_tags(&repo_path, &remote)
}

#[command]
pub fn delete_remote_branch(repo_path: String, remote: String, branch: String) -> Result<(), String> {
    git_ops::delete_remote_branch(&repo_path, &remote, &branch)
}

#[command]
pub fn squash_merge(repo_path: String, branch_name: String) -> Result<String, String> {
    git_ops::squash_merge(&repo_path, &branch_name)
}

#[command]
pub fn get_branches_ahead_behind(repo_path: String) -> Result<Vec<crate::models::BranchAheadBehind>, String> {
    git_ops::get_branches_ahead_behind(&repo_path)
}

#[command]
pub fn get_head_behind(repo_path: String) -> Result<u32, String> {
    git_ops::get_head_behind(&repo_path)
}

#[command]
pub fn rebase_branch(repo_path: String, onto_branch: String) -> Result<(), String> {
    git_ops::rebase_branch(&repo_path, &onto_branch)
}

#[command]
pub fn checkout_remote_branch(repo_path: String, remote_branch: String) -> Result<(), String> {
    git_ops::checkout_remote_branch(&repo_path, &remote_branch)
}

#[command]
pub fn stash_apply(repo_path: String, index: usize) -> Result<(), String> {
    git_ops::stash_apply(&repo_path, index)
}

#[command]
pub fn push_upstream(repo_path: String, remote: String, branch: String, username: Option<String>, token: Option<String>) -> Result<String, String> {
    let mut cmd = git_cmd();
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    cmd.arg("-c").arg("credential.helper=");
    if let (Some(user), Some(tok)) = (&username, &token) {
        let url = resolve_remote_url(&repo_path, &remote)?;
        let auth_url = inject_credentials_into_url(&url, user, tok);
        if let Some((auth_base, clean_base)) = url_bases(&auth_url) {
            cmd.arg("-c").arg(format!("url.{}.insteadOf={}", auth_base, clean_base));
        }
    }
    cmd.arg("push").arg("-u").arg(&remote).arg(&branch);
    let output = cmd
        .current_dir(&repo_path)
        .output()
        .map_err(|e| format!("Failed to run git: {}", e))?;
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    let combined = format!("{}{}", stdout, stderr).trim().to_string();
    if output.status.success() {
        Ok(if combined.is_empty() { "Push successful".to_string() } else { combined })
    } else {
        Err(if combined.is_empty() { "git push failed".to_string() } else { combined })
    }
}

#[command]
pub fn force_push(repo_path: String, remote: String, branch: String, username: Option<String>, token: Option<String>) -> Result<String, String> {
    let mut cmd = git_cmd();
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    cmd.arg("-c").arg("credential.helper=");
    if let (Some(user), Some(tok)) = (&username, &token) {
        let url = resolve_remote_url(&repo_path, &remote)?;
        let auth_url = inject_credentials_into_url(&url, user, tok);
        if let Some((auth_base, clean_base)) = url_bases(&auth_url) {
            cmd.arg("-c").arg(format!("url.{}.insteadOf={}", auth_base, clean_base));
        }
    }
    cmd.arg("push").arg("--force-with-lease").arg(&remote).arg(&branch);
    let output = cmd
        .current_dir(&repo_path)
        .output()
        .map_err(|e| format!("Failed to run git: {}", e))?;
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    let combined = format!("{}{}", stdout, stderr).trim().to_string();
    if output.status.success() {
        Ok(if combined.is_empty() { "Force push successful".to_string() } else { combined })
    } else {
        Err(if combined.is_empty() { "git push --force-with-lease failed".to_string() } else { combined })
    }
}
