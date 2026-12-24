use git2::{BranchType, Oid, Repository, StatusOptions};
use std::path::Path;
use std::process::Command;

use crate::cli::{hidden_command, strip_url_secret, Auth, Git};
use crate::models::*;

pub fn open_repo(repo_path: &str) -> Result<Repository, String> {
    Repository::open(repo_path).map_err(|e| e.message().to_string())
}

pub fn commit_info(commit: &git2::Commit) -> CommitInfo {
    let oid = commit.id().to_string();
    let author = commit.author();
    CommitInfo {
        short_oid: oid[..7].to_string(),
        oid,
        message: commit.summary().unwrap_or("").to_string(),
        author_name: author.name().unwrap_or("Unknown").to_string(),
        author_email: author.email().unwrap_or("").to_string(),
        timestamp: commit.time().seconds(),
        parents: commit.parent_ids().map(|p| p.to_string()).collect(),
    }
}

pub fn get_repo_summary(repo_path: &str) -> Result<RepoSummary, String> {
    let repo = open_repo(repo_path)?;
    let head_branch = repo.head().ok().and_then(|h| {
        if h.is_branch() {
            h.shorthand().map(|s| s.to_string())
        } else {
            h.peel_to_commit().ok().map(|c| format!("HEAD detached at {}", &c.id().to_string()[..7]))
        }
    });
    let head_oid = repo.head().ok()
        .and_then(|h| h.peel_to_commit().ok())
        .map(|c| c.id().to_string());

    Ok(RepoSummary {
        path: repo_path.to_string(),
        head_branch,
        head_oid,
        is_bare: repo.is_bare(),
    })
}

/// Walk every commit reachable from HEAD, local branches and (optionally) remote branches.
fn walk_all<'r>(repo: &'r Repository, include_remotes: bool) -> Result<git2::Revwalk<'r>, git2::Error> {
    let mut revwalk = repo.revwalk()?;
    revwalk.set_sorting(git2::Sort::TIME | git2::Sort::TOPOLOGICAL)?;
    revwalk.push_glob("refs/heads/*")?;
    if include_remotes {
        revwalk.push_glob("refs/remotes/*")?;
    }
    // A detached HEAD is on no branch; an unborn HEAD has no commit to push.
    if let Some(oid) = repo.head().ok().and_then(|h| h.target()) {
        revwalk.push(oid)?;
    }
    Ok(revwalk)
}

pub fn get_all_commits(repo_path: &str, limit: usize, include_remotes: bool) -> Result<Vec<CommitInfo>, String> {
    let repo = open_repo(repo_path)?;
    let walk = walk_all(&repo, include_remotes).map_err(|e| e.message().to_string())?;
    let mut commits = Vec::new();
    for oid in walk.take(limit) {
        let commit = oid.and_then(|o| repo.find_commit(o)).map_err(|e| e.message().to_string())?;
        commits.push(commit_info(&commit));
    }
    Ok(commits)
}

/// Search the full history on message, author and hash.
pub fn search_commits(repo_path: &str, query: &str, limit: usize, include_remotes: bool) -> Result<Vec<CommitInfo>, String> {
    let repo = open_repo(repo_path)?;
    let q = query.trim().to_lowercase();
    let walk = walk_all(&repo, include_remotes).map_err(|e| e.message().to_string())?;
    let mut commits = Vec::new();
    for oid in walk {
        let commit = oid.and_then(|o| repo.find_commit(o)).map_err(|e| e.message().to_string())?;
        let author = commit.author();
        let hit = String::from_utf8_lossy(commit.message_bytes()).to_lowercase().contains(&q)
            || String::from_utf8_lossy(author.name_bytes()).to_lowercase().contains(&q)
            || String::from_utf8_lossy(author.email_bytes()).to_lowercase().contains(&q)
            || commit.id().to_string().starts_with(&q);
        if hit {
            commits.push(commit_info(&commit));
            if commits.len() >= limit {
                break;
            }
        }
    }
    Ok(commits)
}

pub fn get_commit_message(repo_path: &str, rev: &str) -> Result<String, String> {
    let repo = open_repo(repo_path)?;
    let commit = repo.revparse_single(rev)
        .and_then(|o| o.peel_to_commit())
        .map_err(|e| e.message().to_string())?;
    Ok(String::from_utf8_lossy(commit.message_bytes()).trim_end().to_string())
}

pub fn get_branches(repo_path: &str) -> Result<Vec<BranchInfo>, String> {
    let repo = open_repo(repo_path)?;
    // Match the branch HEAD points at, not every branch whose tip equals HEAD's commit
    // (otherwise main + feature at the same commit would both be "current").
    let head_branch_name = repo.head().ok()
        .filter(|h| h.is_branch())
        .and_then(|h| h.shorthand().map(|s| s.to_string()));

    let mut branches = Vec::new();

    for branch_result in repo.branches(Some(BranchType::Local)).map_err(|e| e.message().to_string())? {
        let (branch, _) = branch_result.map_err(|e| e.message().to_string())?;
        let name = branch.name().map_err(|e| e.message().to_string())?
            .unwrap_or("").to_string();
        let tip = branch.get().peel_to_commit().map_err(|e| e.message().to_string())?;
        let is_head = head_branch_name.as_ref().map(|hb| hb == &name).unwrap_or(false);
        let upstream = branch.upstream().ok()
            .and_then(|u| u.name().ok().flatten().map(|s| s.to_string()));

        branches.push(BranchInfo {
            name,
            is_head,
            is_remote: false,
            upstream,
            tip_oid: tip.id().to_string(),
        });
    }

    for branch_result in repo.branches(Some(BranchType::Remote)).map_err(|e| e.message().to_string())? {
        let (branch, _) = branch_result.map_err(|e| e.message().to_string())?;
        let name = branch.name().map_err(|e| e.message().to_string())?
            .unwrap_or("").to_string();
        let tip = branch.get().peel_to_commit().map_err(|e| e.message().to_string())?;

        branches.push(BranchInfo {
            name,
            is_head: false,
            is_remote: true,
            upstream: None,
            tip_oid: tip.id().to_string(),
        });
    }

    Ok(branches)
}

/// One entry per file per side: a file that was edited again after staging is listed
/// both as staged and as unstaged.
pub fn get_status(repo_path: &str) -> Result<Vec<FileStatus>, String> {
    use git2::Status as S;
    let repo = open_repo(repo_path)?;
    let mut opts = StatusOptions::new();
    opts.include_untracked(true).recurse_untracked_dirs(true);

    let statuses = repo.statuses(Some(&mut opts)).map_err(|e| e.message().to_string())?;
    let mut result = Vec::new();

    for entry in statuses.iter() {
        let path = String::from_utf8_lossy(entry.path_bytes()).to_string();
        let s = entry.status();
        let mut push = |status: &str, staged: bool| {
            result.push(FileStatus { path: path.clone(), status: status.to_string(), staged });
        };
        if s.contains(S::CONFLICTED) {
            push("conflicted", false);
            continue;
        }
        let index = [
            (S::INDEX_NEW, "added"), (S::INDEX_MODIFIED, "modified"), (S::INDEX_DELETED, "deleted"),
            (S::INDEX_RENAMED, "renamed"), (S::INDEX_TYPECHANGE, "modified"),
        ];
        if let Some((_, name)) = index.iter().find(|(flag, _)| s.contains(*flag)) {
            push(name, true);
        }
        let worktree = [
            (S::WT_NEW, "untracked"), (S::WT_MODIFIED, "modified"), (S::WT_DELETED, "deleted"),
            (S::WT_RENAMED, "renamed"), (S::WT_TYPECHANGE, "modified"),
        ];
        if let Some((_, name)) = worktree.iter().find(|(flag, _)| s.contains(*flag)) {
            push(name, false);
        }
    }

    Ok(result)
}

/// What the launchpad shows per repository, from a single git process.
pub fn get_repo_indicators(repo_path: &str) -> Result<RepoIndicators, String> {
    let out = Git::new(repo_path)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .args(["status", "--porcelain=v2", "--branch", "--ignore-submodules"])
        .stdout()?;
    let text = String::from_utf8_lossy(&out);
    let behind = text
        .lines()
        .find_map(|l| l.strip_prefix("# branch.ab ")?.split_once(" -")?.1.parse().ok())
        .unwrap_or(0); // no upstream
    Ok(RepoIndicators { dirty: text.lines().any(|l| !l.starts_with('#')), behind })
}

pub fn get_diff(repo_path: &str, commit_oid: Option<String>, staged: bool, file_path: Option<String>) -> Result<Vec<FileDiff>, String> {
    let repo = open_repo(repo_path)?;
    let mut opts = git2::DiffOptions::new();
    if let Some(ref p) = file_path {
        opts.pathspec(p).disable_pathspec_match(true);
    }
    let diff = if let Some(oid_str) = commit_oid {
        let commit = Oid::from_str(&oid_str)
            .and_then(|oid| repo.find_commit(oid))
            .map_err(|e| e.message().to_string())?;
        let tree = commit.tree().map_err(|e| e.message().to_string())?;
        let parent_tree = commit.parent(0).ok().and_then(|p| p.tree().ok());
        repo.diff_tree_to_tree(parent_tree.as_ref(), Some(&tree), Some(&mut opts))
    } else if staged {
        let head_tree = repo.head().ok()
            .and_then(|h| h.peel_to_commit().ok())
            .and_then(|c| c.tree().ok());
        repo.diff_tree_to_index(head_tree.as_ref(), None, Some(&mut opts))
    } else {
        opts.include_untracked(true)
            .recurse_untracked_dirs(true)
            .show_untracked_content(true);
        repo.diff_index_to_workdir(None, Some(&mut opts))
    }.map_err(|e| e.message().to_string())?;
    collect_diff(&diff)
}

fn delta_status(status: git2::Delta) -> &'static str {
    match status {
        git2::Delta::Added => "added",
        git2::Delta::Untracked => "untracked",
        git2::Delta::Deleted => "deleted",
        git2::Delta::Renamed => "renamed",
        git2::Delta::Conflicted => "conflicted",
        _ => "modified",
    }
}

fn delta_path(delta: &git2::DiffDelta) -> String {
    delta.new_file().path_bytes()
        .or_else(|| delta.old_file().path_bytes())
        .map(|p| String::from_utf8_lossy(p).to_string())
        .unwrap_or_default()
}

pub fn collect_diff(diff: &git2::Diff) -> Result<Vec<FileDiff>, String> {
    let mut file_diffs: Vec<FileDiff> = Vec::new();

    diff.print(git2::DiffFormat::Patch, |delta, hunk, line| {
        let path = delta_path(&delta);
        // Lines arrive grouped per file.
        if file_diffs.last().map(|f| f.path != path).unwrap_or(true) {
            file_diffs.push(FileDiff {
                path,
                status: delta_status(delta.status()).to_string(),
                binary: false,
                lossy: false,
                hunks: Vec::new(),
            });
        }
        let file_diff = file_diffs.last_mut().unwrap();
        if delta.flags().is_binary() {
            file_diff.binary = true;
        }

        if let Some(h) = hunk {
            let header = String::from_utf8_lossy(h.header()).trim().to_string();
            if file_diff.hunks.last().map(|h: &DiffHunk| h.header != header).unwrap_or(true) {
                file_diff.hunks.push(DiffHunk {
                    header,
                    old_start: h.old_start(),
                    new_start: h.new_start(),
                    lines: Vec::new(),
                });
            }
        }
        let Some(hunk) = file_diff.hunks.last_mut() else { return true };

        match line.origin() {
            origin @ (' ' | '+' | '-') => {
                let content = String::from_utf8_lossy(line.content());
                if matches!(content, std::borrow::Cow::Owned(_)) {
                    file_diff.lossy = true;
                }
                hunk.lines.push(DiffLine {
                    origin,
                    content: content.strip_suffix('\n').unwrap_or(&content).to_string(),
                    old_lineno: line.old_lineno(),
                    new_lineno: line.new_lineno(),
                    no_newline: false,
                });
            }
            // "\ No newline at end of file" belongs to the line before it.
            '=' | '>' | '<' => {
                if let Some(last) = hunk.lines.last_mut() {
                    last.no_newline = true;
                }
            }
            _ => {}
        }
        true
    }).map_err(|e| e.message().to_string())?;

    Ok(file_diffs)
}

pub fn stage_files(repo_path: &str, paths: &[String]) -> Result<(), String> {
    if paths.is_empty() { return Ok(()); }
    // `git add` handles new, modified, and deleted paths, and marks conflicts as resolved.
    Git::new(repo_path).args(["add", "-A"]).paths(paths).run().map(drop)
}

pub fn unstage_files(repo_path: &str, paths: &[String]) -> Result<(), String> {
    if paths.is_empty() { return Ok(()); }
    // Also works before the first commit.
    Git::new(repo_path).args(["reset", "-q"]).paths(paths).run().map(drop)
}

pub fn stage_all(repo_path: &str) -> Result<(), String> {
    Git::new(repo_path).args(["add", "-A"]).run().map(drop)
}

/// Commit through the git CLI: hooks run, signing is applied, and an unfinished merge
/// gets both of its parents.
pub fn commit(repo_path: &str, message: &str, amend: bool, no_verify: bool) -> Result<String, String> {
    let mut git = Git::new(repo_path)
        // Fail with a clear message instead of inventing an identity.
        .args(["-c", "user.useConfigOnly=true", "commit", "-F", "-"])
        .stdin(message);
    if amend { git = git.arg("--amend"); }
    if no_verify { git = git.arg("--no-verify"); }
    git.run()
}

/// Take back the last commit, keeping its changes staged. Returns its message.
pub fn undo_commit(repo_path: &str) -> Result<String, String> {
    let repo = open_repo(repo_path)?;
    if repo.state() != git2::RepositoryState::Clean {
        return Err("Finish or abort the current operation first.".to_string());
    }
    let head = repo.head().and_then(|h| h.peel_to_commit()).map_err(|e| e.message().to_string())?;
    let message = get_commit_message(repo_path, "HEAD")?;
    match head.parent_count() {
        0 => Git::new(repo_path).args(["update-ref", "-d", "HEAD"]).run()?,
        1 => Git::new(repo_path).args(["reset", "--soft", "HEAD~1"]).run()?,
        _ => return Err("The last commit is a merge. Use the reflog to go back instead.".to_string()),
    };
    Ok(message)
}

pub fn create_branch(repo_path: &str, name: &str, from_oid: Option<String>) -> Result<(), String> {
    let repo = open_repo(repo_path)?;
    let commit = if let Some(oid_str) = from_oid {
        let oid = Oid::from_str(&oid_str).map_err(|e| e.message().to_string())?;
        repo.find_commit(oid).map_err(|e| e.message().to_string())?
    } else {
        repo.head().map_err(|e| e.message().to_string())?
            .peel_to_commit().map_err(|e| e.message().to_string())?
    };
    repo.branch(name, &commit, false).map_err(|e| e.message().to_string())?;
    Ok(())
}

pub fn checkout_branch(repo_path: &str, branch_name: &str) -> Result<(), String> {
    Git::new(repo_path).args(["checkout", branch_name, "--"]).run().map(drop)
}

/// Number of commits that would become unreachable if this local branch were deleted.
pub fn branch_unique_commits(repo_path: &str, branch_name: &str) -> Result<u32, String> {
    let out = Git::new(repo_path)
        .args([
            "rev-list", "--count", &format!("refs/heads/{branch_name}"), "--not",
            &format!("--exclude={branch_name}"), "--branches", "--remotes", "--tags",
        ])
        .stdout()?;
    String::from_utf8_lossy(&out).trim().parse().map_err(|_| "unexpected git output".to_string())
}

pub fn delete_branch(repo_path: &str, branch_name: &str, force: bool) -> Result<(), String> {
    if !force {
        let n = branch_unique_commits(repo_path, branch_name)?;
        if n > 0 {
            return Err(format!("Branch '{branch_name}' has {n} commit(s) that exist nowhere else."));
        }
    }
    Git::new(repo_path).args(["branch", "-D", "--", branch_name]).run().map(drop)
}

pub fn set_upstream(repo_path: &str, branch_name: &str, upstream: Option<&str>) -> Result<(), String> {
    let git = Git::new(repo_path).arg("branch");
    match upstream {
        Some(u) => git.arg(format!("--set-upstream-to={u}")).arg(branch_name),
        None => git.args(["--unset-upstream", branch_name]),
    }.run().map(drop)
}

pub fn get_remotes(repo_path: &str) -> Result<Vec<RemoteInfo>, String> {
    let repo = open_repo(repo_path)?;
    let remote_names = repo.remotes().map_err(|e| e.message().to_string())?;
    let mut result = Vec::new();
    for name in remote_names.iter().flatten() {
        let remote = repo.find_remote(name).map_err(|e| e.message().to_string())?;
        result.push(RemoteInfo {
            name: name.to_string(),
            url: remote.url().unwrap_or("").to_string(),
        });
    }
    Ok(result)
}

pub fn fetch(repo_path: &str, remote_name: &str, prune: bool, auth: Option<&Auth>) -> Result<(), String> {
    let mut git = Git::new(repo_path).auth_for_repo(repo_path, auth).arg("fetch");
    if prune { git = git.arg("--prune"); }
    git.arg(remote_name).run().map(drop)
}

/// Current branch as (name, remote it tracks, branch name on that remote).
fn head_tracking(repo: &Repository) -> Option<(String, Option<(String, String)>)> {
    let head = repo.head().ok().filter(|h| h.is_branch())?;
    let name = head.shorthand()?.to_string();
    let config = repo.config().ok()?;
    let remote = config.get_string(&format!("branch.{name}.remote")).ok();
    let merge = config.get_string(&format!("branch.{name}.merge")).ok()
        .and_then(|m| m.strip_prefix("refs/heads/").map(str::to_string));
    Some((name, remote.zip(merge)))
}

pub fn push(repo_path: &str, auth: Option<&Auth>) -> Result<String, String> {
    let repo = open_repo(repo_path)?;
    let (branch, tracking) = head_tracking(&repo)
        .ok_or("HEAD is detached. Check out a branch before pushing.")?;
    let git = Git::new(repo_path)
        .config("credential.helper", "")
        .auth_for_repo(repo_path, auth)
        .arg("push");
    match tracking {
        // First push: set the upstream so later pulls know what to merge.
        None => git.args(["-u", "origin", &branch]),
        // Always push to the branch of the same name. A feature branch that tracks
        // origin/main must not end up on main.
        Some((remote, _)) => git.args([&remote, &branch]),
    }.run()
}

pub fn push_branch(repo_path: &str, remote: &str, branch: &str, force: bool, auth: Option<&Auth>) -> Result<String, String> {
    let git = Git::new(repo_path)
        .config("credential.helper", "")
        .auth_for_repo(repo_path, auth)
        .arg("push");
    if force { git.arg("--force-with-lease") } else { git.arg("-u") }
        .args([remote, branch])
        .run()
}

pub fn pull(repo_path: &str, strategy: &str, prune: bool, auth: Option<&Auth>) -> Result<String, String> {
    let repo = open_repo(repo_path)?;
    let (branch, tracking) = head_tracking(&repo)
        .ok_or("HEAD is detached. Check out a branch before pulling.")?;
    let mut git = Git::new(repo_path)
        .config("credential.helper", "")
        .auth_for_repo(repo_path, auth)
        .arg("pull");
    git = match strategy {
        "merge" => git.args(["--no-rebase", "--ff"]),
        "rebase" => git.arg("--rebase"),
        "ff-only" => git.arg("--ff-only"),
        _ => git, // whatever the user's git config says
    };
    if prune { git = git.arg("--prune"); }
    if tracking.is_some() {
        return git.run();
    }
    git.args(["origin", &branch]).run().map_err(|e| {
        if e.contains("couldn't find remote ref") {
            format!("Branch '{branch}' has no upstream and does not exist on origin. Push it first, or right-click the branch and choose \"Set upstream\".")
        } else {
            e
        }
    })
}

pub fn get_tags(repo_path: &str) -> Result<Vec<TagInfo>, String> {
    let repo = open_repo(repo_path)?;
    let mut tags = Vec::new();
    let tag_names = repo.tag_names(None).map_err(|e| e.message().to_string())?;
    for name in tag_names.iter().flatten() {
        let reference = repo.find_reference(&format!("refs/tags/{}", name))
            .map_err(|e| e.message().to_string())?;
        let oid = reference.peel_to_commit()
            .map(|c| c.id())
            .or_else(|_| reference.target().ok_or_else(|| "no target".to_string()))
            .map_err(|e| e.to_string())?;
        let message = reference.peel_to_tag().ok()
            .and_then(|t| t.message().map(|m| m.to_string()));
        tags.push(TagInfo {
            name: name.to_string(),
            oid: oid.to_string(),
            message,
        });
    }
    Ok(tags)
}

pub fn get_stashes(repo_path: &str) -> Result<Vec<StashInfo>, String> {
    let mut repo = open_repo(repo_path)?;
    let mut stashes = Vec::new();
    repo.stash_foreach(|index, message, oid| {
        stashes.push(StashInfo {
            index,
            message: message.to_string(),
            oid: oid.to_string(),
        });
        true
    }).map_err(|e| e.message().to_string())?;
    Ok(stashes)
}

/// Stash everything, only `paths`, or only what is staged.
pub fn stash_save(repo_path: &str, message: &str, include_untracked: bool, staged_only: bool, paths: &[String]) -> Result<(), String> {
    let mut git = Git::new(repo_path).args(["stash", "push", "-m", message]);
    if staged_only {
        git = git.arg("--staged");
    } else if include_untracked {
        git = git.arg("--include-untracked");
    }
    if !paths.is_empty() { git = git.paths(paths); }
    let out = git.run()?;
    if out.contains("No local changes to save") { return Err(out); }
    Ok(())
}

/// `action` is "pop", "apply" or "drop".
pub fn stash_action(repo_path: &str, action: &str, index: usize) -> Result<(), String> {
    Git::new(repo_path).args(["stash", action, &format!("stash@{{{index}}}")]).run().map(drop)
}

pub fn get_commit_files(repo_path: &str, commit_oid: &str) -> Result<Vec<FileStatus>, String> {
    let repo = open_repo(repo_path)?;
    let commit = Oid::from_str(commit_oid)
        .and_then(|oid| repo.find_commit(oid))
        .map_err(|e| e.message().to_string())?;
    let tree = commit.tree().map_err(|e| e.message().to_string())?;
    let parent_tree = commit.parent(0).ok().and_then(|p| p.tree().ok());
    let diff = repo.diff_tree_to_tree(parent_tree.as_ref(), Some(&tree), None)
        .map_err(|e| e.message().to_string())?;
    Ok(diff_files(&diff))
}

pub fn diff_files(diff: &git2::Diff) -> Vec<FileStatus> {
    diff.deltas()
        .map(|d| FileStatus { path: delta_path(&d), status: delta_status(d.status()).to_string(), staged: true })
        .collect()
}

pub fn init_repo(repo_path: &str) -> Result<(), String> {
    Repository::init(repo_path).map_err(|e| e.message().to_string())?;
    Ok(())
}

/// Clone. `url` is stored as-is in .git/config; credentials only live in this process.
pub fn clone_repo(url: &str, dest: &str, auth: Option<&Auth>) -> Result<(), String> {
    Git::detached()
        .auth(auth, &[url.to_string()])
        .args(["clone", "--", url, dest])
        .run()
        .map(drop)
}

/// Remove an embedded token from a remote URL that an older version stored in .git/config.
pub fn strip_remote_secret(repo_path: &str, remote: &str) -> Result<(), String> {
    let repo = open_repo(repo_path)?;
    let url = repo.find_remote(remote)
        .map_err(|e| e.message().to_string())?
        .url().unwrap_or("").to_string();
    let clean = strip_url_secret(&url).ok_or("This remote URL contains no credentials.")?;
    repo.remote_set_url(remote, &clean).map_err(|e| e.message().to_string())
}

/// Throw away unstaged changes; untracked files are deleted.
pub fn discard_files(repo_path: &str, paths: &[String]) -> Result<(), String> {
    let mut tracked = Vec::new();
    for path in paths {
        if !is_path_untracked(repo_path, path)? {
            tracked.push(path.clone());
            continue;
        }
        let full_path = worktree_path(repo_path, path)?;
        // symlink_metadata: a link is removed itself, never what it points to.
        match std::fs::symlink_metadata(&full_path) {
            Err(_) => {}
            Ok(m) if m.is_dir() => std::fs::remove_dir_all(&full_path).map_err(|e| e.to_string())?,
            Ok(_) => std::fs::remove_file(&full_path).map_err(|e| e.to_string())?,
        }
    }
    if tracked.is_empty() { return Ok(()); }
    Git::new(repo_path).arg("restore").paths(&tracked).run().map(drop)
}

/// Absolute path of a repo-relative path; refuses anything that escapes the repo.
pub fn worktree_path(repo_path: &str, file_path: &str) -> Result<std::path::PathBuf, String> {
    use std::path::Component;
    let rel = Path::new(file_path);
    if file_path.is_empty() || !rel.components().all(|c| matches!(c, Component::Normal(_))) {
        return Err(format!("Invalid path: {file_path}"));
    }
    Ok(Path::new(repo_path).components().chain(rel.components()).collect())
}

fn is_path_untracked(repo_path: &str, file_path: &str) -> Result<bool, String> {
    let repo = open_repo(repo_path)?;
    let mut opts = StatusOptions::new();
    opts.include_untracked(true).recurse_untracked_dirs(true)
        .pathspec(file_path).disable_pathspec_match(true);
    let statuses = repo.statuses(Some(&mut opts)).map_err(|e| e.message().to_string())?;
    for entry in statuses.iter() {
        if entry.path() == Some(file_path) && entry.status().contains(git2::Status::WT_NEW) {
            return Ok(true);
        }
    }
    Ok(false)
}

pub fn merge_branch(repo_path: &str, branch_name: &str) -> Result<String, String> {
    Git::new(repo_path).args(["merge", branch_name]).run()
}

pub fn rename_branch(repo_path: &str, old_name: &str, new_name: &str) -> Result<(), String> {
    let repo = open_repo(repo_path)?;
    let mut branch = repo.find_branch(old_name, BranchType::Local)
        .map_err(|e| e.message().to_string())?;
    branch.rename(new_name, false).map_err(|e| e.message().to_string())?;
    Ok(())
}

/// Merge commits need to know which parent is the mainline.
fn mainline_args(repo_path: &str, commit_oid: &str) -> Result<&'static [&'static str], String> {
    let repo = open_repo(repo_path)?;
    let commit = Oid::from_str(commit_oid)
        .and_then(|oid| repo.find_commit(oid))
        .map_err(|e| e.message().to_string())?;
    Ok(if commit.parent_count() > 1 { &["-m", "1"] } else { &[] })
}

pub fn cherry_pick(repo_path: &str, commit_oid: &str) -> Result<(), String> {
    let mainline = mainline_args(repo_path, commit_oid)?;
    Git::new(repo_path).arg("cherry-pick").args(mainline).arg(commit_oid).run().map(drop)
}

pub fn revert_commit(repo_path: &str, commit_oid: &str) -> Result<(), String> {
    let mainline = mainline_args(repo_path, commit_oid)?;
    Git::new(repo_path).args(["revert", "--no-edit"]).args(mainline).arg(commit_oid).run().map(drop)
}

pub fn reset_to_commit(repo_path: &str, commit_oid: &str, mode: &str) -> Result<(), String> {
    let flag = match mode {
        "soft" => "--soft",
        "hard" => "--hard",
        // Moves the branch but refuses to touch files with local changes.
        "keep" => "--keep",
        _ => "--mixed",
    };
    Git::new(repo_path).args(["reset", flag, commit_oid]).run().map(drop)
}

pub fn checkout_commit(repo_path: &str, commit_oid: &str) -> Result<(), String> {
    Git::new(repo_path).args(["checkout", "--detach", commit_oid]).run().map(drop)
}

pub fn create_tag(repo_path: &str, name: &str, commit_oid: &str, message: Option<&str>) -> Result<(), String> {
    match message.filter(|m| !m.trim().is_empty()) {
        Some(msg) => Git::new(repo_path)
            .args(["-c", "user.useConfigOnly=true", "tag", "-a", "-F", "-", "--", name, commit_oid])
            .stdin(msg),
        None => Git::new(repo_path).args(["tag", "--no-sign", "--", name, commit_oid]),
    }.run().map(drop)
}

pub fn delete_tag(repo_path: &str, name: &str) -> Result<(), String> {
    let repo = open_repo(repo_path)?;
    repo.tag_delete(name).map_err(|e| e.message().to_string())?;
    Ok(())
}

pub fn get_file_history(repo_path: &str, file_path: &str, limit: usize) -> Result<Vec<CommitInfo>, String> {
    // Use git log with --follow to handle renames
    let out = Git::new(repo_path)
        .args([
            "log",
            &format!("--max-count={limit}"),
            "--follow",
            "--pretty=format:%H%x1f%h%x1f%s%x1f%an%x1f%ae%x1f%ct%x1f%P",
        ])
        .path(file_path)
        .stdout()?;
    let stdout = String::from_utf8_lossy(&out);
    let mut commits = Vec::new();
    for line in stdout.lines() {
        let parts: Vec<&str> = line.splitn(7, '\x1f').collect();
        if parts.len() < 6 { continue; }
        let parents: Vec<String> = if parts.len() == 7 && !parts[6].is_empty() {
            parts[6].split_whitespace().map(|s| s.to_string()).collect()
        } else {
            vec![]
        };
        commits.push(CommitInfo {
            oid: parts[0].to_string(),
            short_oid: parts[1].to_string(),
            message: parts[2].to_string(),
            author_name: parts[3].to_string(),
            author_email: parts[4].to_string(),
            timestamp: parts[5].parse().unwrap_or(0),
            parents,
        });
    }
    Ok(commits)
}

pub fn add_remote(repo_path: &str, name: &str, url: &str) -> Result<(), String> {
    let repo = open_repo(repo_path)?;
    repo.remote(name, url).map_err(|e| e.message().to_string())?;
    Ok(())
}

pub fn remove_remote(repo_path: &str, name: &str) -> Result<(), String> {
    let repo = open_repo(repo_path)?;
    repo.remote_delete(name).map_err(|e| e.message().to_string())?;
    Ok(())
}

pub fn open_in_explorer(path: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    Command::new("explorer").arg(path).spawn().map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    Command::new("open").arg(path).spawn().map_err(|e| e.to_string())?;
    #[cfg(target_os = "linux")]
    Command::new("xdg-open").arg(path).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

pub fn open_terminal(path: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        // Try Windows Terminal first, fall back to cmd
        if Command::new("wt").args(["-d", path]).spawn().is_ok() {
            return Ok(());
        }
        Command::new("cmd")
            .args(["/C", "start", "/d", path, "cmd"])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    Command::new("open").args(["-a", "Terminal", path]).spawn().map_err(|e| e.to_string())?;
    #[cfg(target_os = "linux")]
    {
        for term in &["x-terminal-emulator", "gnome-terminal", "konsole", "xfce4-terminal", "xterm"] {
            if Command::new(term).args(["--working-directory", path]).spawn().is_ok() {
                return Ok(());
            }
        }
        return Err("No terminal emulator found".to_string());
    }
    Ok(())
}

/// Push one tag, or all tags when `tag_name` is `None`.
pub fn push_tags(repo_path: &str, tag_name: Option<&str>, remote: &str, auth: Option<&Auth>) -> Result<(), String> {
    let git = Git::new(repo_path).auth_for_repo(repo_path, auth).args(["push", remote]);
    match tag_name {
        Some(t) => git.arg(format!("refs/tags/{t}")),
        None => git.arg("--tags"),
    }.run().map(drop)
}

pub fn delete_remote_branch(repo_path: &str, remote: &str, branch: &str, auth: Option<&Auth>) -> Result<(), String> {
    Git::new(repo_path)
        .auth_for_repo(repo_path, auth)
        .args(["push", remote, "--delete", &format!("refs/heads/{branch}")])
        .run()
        .map(drop)
}

pub fn squash_merge(repo_path: &str, branch_name: &str) -> Result<String, String> {
    Git::new(repo_path).args(["merge", "--squash", branch_name]).run()
}

pub fn get_branches_ahead_behind(repo_path: &str) -> Result<Vec<crate::models::BranchAheadBehind>, String> {
    let out = hidden_command("git")
        .args(["for-each-ref", "--format=%(refname:short)|%(upstream:short)", "refs/heads"])
        .current_dir(repo_path)
        .output()
        .map_err(|e| format!("Failed to run git: {}", e))?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    let mut result = Vec::new();
    for line in stdout.lines() {
        let mut parts = line.splitn(2, '|');
        let branch = match parts.next() { Some(s) => s.trim(), None => continue };
        let upstream = match parts.next() { Some(s) => s.trim(), None => continue };
        if upstream.is_empty() { continue; }
        let ahead: u32 = hidden_command("git")
            .args(["rev-list", "--count", &format!("{}..{}", upstream, branch)])
            .current_dir(repo_path)
            .output()
            .ok()
            .and_then(|o| String::from_utf8(o.stdout).ok())
            .and_then(|s| s.trim().parse().ok())
            .unwrap_or(0);
        let behind: u32 = hidden_command("git")
            .args(["rev-list", "--count", &format!("{}..{}", branch, upstream)])
            .current_dir(repo_path)
            .output()
            .ok()
            .and_then(|o| String::from_utf8(o.stdout).ok())
            .and_then(|s| s.trim().parse().ok())
            .unwrap_or(0);
        result.push(crate::models::BranchAheadBehind {
            name: branch.to_string(),
            upstream: upstream.to_string(),
            ahead,
            behind,
        });
    }
    Ok(result)
}

pub fn rebase_branch(repo_path: &str, onto_branch: &str) -> Result<(), String> {
    Git::new(repo_path).args(["rebase", onto_branch]).run().map(drop)
}

pub fn checkout_remote_branch(repo_path: &str, remote_branch: &str) -> Result<(), String> {
    // Derive local branch name: "origin/feature" → "feature"
    let local_name = remote_branch.split_once('/').map(|(_, b)| b).unwrap_or(remote_branch);
    let repo = open_repo(repo_path)?;
    // Branch may already exist locally - just switch to it
    if repo.find_branch(local_name, BranchType::Local).is_ok() {
        return checkout_branch(repo_path, local_name);
    }
    Git::new(repo_path).args(["checkout", "-b", local_name, "--track", remote_branch]).run().map(drop)
}
