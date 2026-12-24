//! Multi-step and "power" operations: unfinished merges/rebases, conflict resolution,
//! partial staging, interactive rebase, reflog, comparing, blame and file actions.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Command;

use git2::{Oid, RepositoryState};

use crate::cli::{strip_url_secret, Git};
use crate::git_ops::{
    collect_diff, commit_info, diff_files, discard_files, open_repo, stage_files, unstage_files, worktree_path,
};
use crate::models::*;

fn msg(e: git2::Error) -> String {
    e.message().to_string()
}

// ── Unfinished operations ───────────────────────────────────────────────────

pub fn get_repo_state(repo_path: &str) -> Result<RepoState, String> {
    let repo = open_repo(repo_path)?;
    let operation = match repo.state() {
        RepositoryState::Merge => "merge",
        RepositoryState::Revert | RepositoryState::RevertSequence => "revert",
        RepositoryState::CherryPick | RepositoryState::CherryPickSequence => "cherry-pick",
        RepositoryState::Bisect => "bisect",
        RepositoryState::Rebase | RepositoryState::RebaseInteractive | RepositoryState::RebaseMerge => "rebase",
        RepositoryState::ApplyMailbox | RepositoryState::ApplyMailboxOrRebase => "am",
        _ => "none",
    };
    let read_num = |files: [&str; 2]| {
        files.iter().find_map(|f| std::fs::read_to_string(repo.path().join(f)).ok()?.trim().parse().ok())
    };
    let (step, total) = if operation == "rebase" {
        (read_num(["rebase-merge/msgnum", "rebase-apply/next"]), read_num(["rebase-merge/end", "rebase-apply/last"]))
    } else {
        (None, None)
    };
    // MERGE_MSG lists the conflicted files as comments.
    let message = if matches!(operation, "merge" | "revert" | "cherry-pick") {
        repo.message().ok().map(|m| {
            m.lines().filter(|l| !l.starts_with('#')).collect::<Vec<_>>().join("\n").trim().to_string()
        })
    } else {
        None
    };
    let conflicts = repo.index().map_err(msg)?.conflicts().map(|c| c.count()).unwrap_or(0);
    let remotes = repo.remotes().map_err(msg)?;
    let remotes_with_secret = remotes.iter().flatten()
        .filter(|n| repo.find_remote(n).ok().and_then(|r| r.url().and_then(strip_url_secret)).is_some())
        .map(str::to_string)
        .collect();

    Ok(RepoState { operation: operation.to_string(), step, total, conflicts, message, remotes_with_secret })
}

/// `action` is "continue", "skip" or "abort".
pub fn operation_action(repo_path: &str, action: &str) -> Result<String, String> {
    let op = get_repo_state(repo_path)?.operation;
    let git = Git::new(repo_path);
    match (op.as_str(), action) {
        ("none", _) => Err("There is no operation in progress.".to_string()),
        ("bisect", "abort") => git.args(["bisect", "reset"]).run(),
        ("merge", "continue" | "abort")
        | ("rebase" | "cherry-pick" | "revert" | "am", "continue" | "skip" | "abort") => {
            git.arg(&op).arg(format!("--{action}")).run()
        }
        _ => Err(format!("Cannot {action} a {op}.")),
    }
}

// ── Conflicts ───────────────────────────────────────────────────────────────

pub fn get_conflict(repo_path: &str, file_path: &str) -> Result<ConflictFile, String> {
    let repo = open_repo(repo_path)?;
    let index = repo.index().map_err(msg)?;
    let (mut has_ours, mut has_theirs, mut found) = (false, false, false);
    for c in index.conflicts().map_err(msg)?.flatten() {
        let is_file = |e: &Option<git2::IndexEntry>| e.as_ref().is_some_and(|e| e.path == file_path.as_bytes());
        if is_file(&c.ancestor) || is_file(&c.our) || is_file(&c.their) {
            found = true;
            has_ours |= c.our.is_some();
            has_theirs |= c.their.is_some();
        }
    }
    if !found {
        return Err(format!("{file_path} has no conflict."));
    }
    let content = std::fs::read(worktree_path(repo_path, file_path)?).ok()
        .filter(|b| !b.contains(&0))
        .and_then(|b| String::from_utf8(b).ok());
    Ok(ConflictFile { path: file_path.to_string(), content, has_ours, has_theirs })
}

/// Resolve whole files with one side. If that side deleted the file, it is deleted.
pub fn resolve_with_side(repo_path: &str, paths: &[String], side: &str) -> Result<(), String> {
    for path in paths {
        let conflict = get_conflict(repo_path, path)?;
        let (flag, exists) = match side {
            "ours" => ("--ours", conflict.has_ours),
            "theirs" => ("--theirs", conflict.has_theirs),
            _ => return Err(format!("Unknown side: {side}")),
        };
        if exists {
            Git::new(repo_path).args(["checkout", flag]).path(path).run()?;
            stage_files(repo_path, std::slice::from_ref(path))?;
        } else {
            Git::new(repo_path).args(["rm", "-q", "-f"]).path(path).run()?;
        }
    }
    Ok(())
}

/// Save a hand-resolved file and mark it as resolved. `expected` is the content the
/// user was looking at; if the file changed since, nothing is written.
pub fn save_resolution(repo_path: &str, file_path: &str, expected: &str, content: &str) -> Result<(), String> {
    let full = worktree_path(repo_path, file_path)?;
    let current = std::fs::read(&full).map_err(|e| e.to_string())?;
    if current != expected.as_bytes() {
        return Err("The file changed on disk in the meantime. Reopen it and try again.".to_string());
    }
    std::fs::write(&full, content).map_err(|e| e.to_string())?;
    stage_files(repo_path, &[file_path.to_string()])
}

// ── Partial staging ─────────────────────────────────────────────────────────

fn quote_path(prefix: &str, path: &str) -> String {
    let full = format!("{prefix}{path}");
    if !full.chars().any(|c| c == '"' || c == '\\' || c.is_control()) {
        return full;
    }
    let mut out = String::from("\"");
    for b in full.bytes() {
        match b {
            b'"' => out.push_str("\\\""),
            b'\\' => out.push_str("\\\\"),
            0x20..=0x7e => out.push(b as char),
            _ => out.push_str(&format!("\\{b:03o}")),
        }
    }
    out.push('"');
    out
}

/// Build a patch with only the selected changed lines of `hunk`. With `reverse` the
/// patch will be applied backwards, so unselected additions become context instead.
fn build_patch(path: &str, hunk: &DiffHunk, selected: &HashSet<usize>, reverse: bool, new_file_mode: Option<&str>) -> Result<String, String> {
    let mut body = String::new();
    let (mut old_count, mut new_count) = (0u32, 0u32);
    // Whether the last line emitted on each side ended without a newline.
    let (mut old_ended, mut new_ended) = (false, false);

    for (i, line) in hunk.lines.iter().enumerate() {
        let origin = match line.origin {
            ' ' => ' ',
            o if selected.contains(&i) => o,
            '+' if reverse => ' ',
            '-' if !reverse => ' ',
            _ => continue,
        };
        let (on_old, on_new) = (origin != '+', origin != '-');
        if (on_old && old_ended) || (on_new && new_ended) {
            return Err("This file has no newline at the end. Include the line next to your selection as well.".to_string());
        }
        old_count += on_old as u32;
        new_count += on_new as u32;
        body.push(origin);
        body.push_str(&line.content);
        body.push('\n');
        if line.no_newline {
            body.push_str("\\ No newline at end of file\n");
            old_ended |= on_old;
            new_ended |= on_new;
        }
    }

    let (a, b) = (quote_path("a/", path), quote_path("b/", path));
    let mut patch = format!("diff --git {a} {b}\n");
    match new_file_mode {
        Some(mode) => patch.push_str(&format!("new file mode {mode}\n--- /dev/null\n+++ {b}\n")),
        None => patch.push_str(&format!("--- {a}\n+++ {b}\n")),
    }
    patch.push_str(&format!(
        "@@ -{},{} +{},{} @@\n{}",
        hunk.old_start, old_count, hunk.new_start, new_count, body
    ));
    Ok(patch)
}

fn file_mode(path: &Path) -> Result<&'static str, String> {
    let meta = std::fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err("Only regular files can be staged line by line.".to_string());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o111 != 0 {
            return Ok("100755");
        }
    }
    Ok("100644")
}

/// Stage, unstage or discard the selected lines of one hunk. `git apply` verifies the
/// context, so nothing happens when the file no longer matches what was displayed.
/// `status` is the diff status of the file, `only_hunk` whether this is its only hunk.
pub fn apply_lines(
    repo_path: &str, file_path: &str, status: &str, hunk: &DiffHunk, selected: &[usize], only_hunk: bool, action: &str,
) -> Result<(), String> {
    let selected: HashSet<usize> = selected.iter().copied()
        .filter(|&i| hunk.lines.get(i).is_some_and(|l| l.origin != ' '))
        .collect();
    if selected.is_empty() {
        return Err("Select at least one changed line.".to_string());
    }
    let everything = only_hunk && selected.len() == hunk.lines.iter().filter(|l| l.origin != ' ').count();
    if status != "modified" && everything {
        let paths = [file_path.to_string()];
        return match action {
            "stage" => stage_files(repo_path, &paths),
            "unstage" => unstage_files(repo_path, &paths),
            _ => discard_files(repo_path, &paths),
        };
    }
    if status == "deleted" && action != "stage" {
        return Err("A deleted file can only be restored as a whole.".to_string());
    }
    let reverse = action != "stage";
    let mode = if status == "untracked" && !reverse {
        Some(file_mode(&worktree_path(repo_path, file_path)?)?)
    } else {
        None
    };
    let patch = build_patch(file_path, hunk, &selected, reverse, mode)?;
    let mut git = Git::new(repo_path).args(["apply", "--whitespace=nowarn"]);
    if action != "discard" { git = git.arg("--cached"); }
    if reverse { git = git.arg("--reverse"); }
    git.arg("-").stdin(patch).run().map(drop)
}

// ── Interactive rebase ──────────────────────────────────────────────────────

/// Commits from `from_oid` up to HEAD, oldest first.
pub fn get_rebase_commits(repo_path: &str, from_oid: &str) -> Result<Vec<RebaseCommit>, String> {
    let repo = open_repo(repo_path)?;
    let from = Oid::from_str(from_oid).and_then(|o| repo.find_commit(o)).map_err(msg)?;
    let head = repo.head().and_then(|h| h.peel_to_commit()).map_err(msg)?;
    if head.id() != from.id() && !repo.graph_descendant_of(head.id(), from.id()).map_err(msg)? {
        return Err("This commit is not part of the current branch.".to_string());
    }
    let mut walk = repo.revwalk().map_err(msg)?;
    walk.set_sorting(git2::Sort::TOPOLOGICAL | git2::Sort::REVERSE).map_err(msg)?;
    walk.push(head.id()).map_err(msg)?;
    for parent in from.parent_ids() {
        walk.hide(parent).map_err(msg)?;
    }
    let mut commits = Vec::new();
    for oid in walk {
        let commit = oid.and_then(|o| repo.find_commit(o)).map_err(msg)?;
        if commit.parent_count() > 1 {
            return Err("There is a merge commit in this range. Interactive rebase would flatten it, so choose a later commit.".to_string());
        }
        let oid = commit.id().to_string();
        commits.push(RebaseCommit {
            short_oid: oid[..7].to_string(),
            oid,
            message: String::from_utf8_lossy(commit.message_bytes()).trim_end().to_string(),
            author_name: commit.author().name().unwrap_or("Unknown").to_string(),
        });
    }
    Ok(commits)
}

fn shell_quote(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\\', "/").replace('\'', r"'\''"))
}

pub fn interactive_rebase(repo_path: &str, from_oid: &str, steps: &[RebaseStep]) -> Result<String, String> {
    let repo = open_repo(repo_path)?;
    if repo.state() != RepositoryState::Clean {
        return Err("Finish or abort the current operation first.".to_string());
    }
    let current = get_rebase_commits(repo_path, from_oid)?;
    let expected: HashSet<&str> = current.iter().map(|c| c.oid.as_str()).collect();
    let given: HashSet<&str> = steps.iter().map(|s| s.oid.as_str()).collect();
    if expected != given || steps.len() != current.len() {
        return Err("The branch changed in the meantime. Reopen the rebase window.".to_string());
    }
    match steps.iter().find(|s| s.action != "drop") {
        None => return Err("Keep at least one commit.".to_string()),
        Some(s) if s.action != "pick" => return Err("The first commit has nothing before it to be squashed into.".to_string()),
        _ => {}
    }

    // Lives in the git dir: `exec` lines may still run after a conflict was resolved.
    let dir: PathBuf = repo.path().join("git-ui-rebase");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let mut todo = String::new();
    let mut pending: Option<String> = None;
    for (i, step) in steps.iter().enumerate() {
        match step.action.as_str() {
            "pick" => {
                todo.extend(pending.take());
                if let Some(message) = step.message.as_deref().filter(|m| !m.trim().is_empty()) {
                    let file = dir.join(format!("message-{i}"));
                    std::fs::write(&file, message).map_err(|e| e.to_string())?;
                    let commit = Oid::from_str(&step.oid).and_then(|o| repo.find_commit(o)).map_err(msg)?;
                    // The author date survives a rebase. If the user skips this commit after a
                    // conflict, HEAD is another commit and must not get this message.
                    pending = Some(format!(
                        "exec test \"$(git log -1 --format=%at)\" != {} || git commit --amend --no-verify --allow-empty -F {}\n",
                        commit.author().when().seconds(),
                        shell_quote(&file),
                    ));
                }
            }
            "squash" | "fixup" | "drop" => {}
            other => return Err(format!("Unknown action: {other}")),
        }
        todo.push_str(&format!("{} {}\n", step.action, step.oid));
    }
    todo.extend(pending);
    let todo_file = dir.join("todo");
    std::fs::write(&todo_file, todo).map_err(|e| e.to_string())?;

    let from = Oid::from_str(from_oid).and_then(|o| repo.find_commit(o)).map_err(msg)?;
    let base = from.parent_id(0).map(|p| p.to_string()).unwrap_or_else(|_| "--root".to_string());
    Git::new(repo_path)
        .config("rebase.autoSquash", "false")
        .env("GIT_SEQUENCE_EDITOR", &format!("cp {}", shell_quote(&todo_file)))
        .args(["rebase", "-i", &base])
        .run()
}

// ── Reflog, compare, blame ──────────────────────────────────────────────────

pub fn get_reflog(repo_path: &str, limit: usize) -> Result<Vec<ReflogEntry>, String> {
    let repo = open_repo(repo_path)?;
    let reflog = repo.reflog("HEAD").map_err(msg)?;
    Ok(reflog.iter().take(limit).enumerate().map(|(index, e)| {
        let oid = e.id_new().to_string();
        ReflogEntry {
            index,
            short_oid: oid[..7].to_string(),
            oid,
            message: e.message().unwrap_or("").to_string(),
            timestamp: e.committer().when().seconds(),
        }
    }).collect())
}

/// Tree diff from the merge base of `base` and `head` to `head`, like a pull request.
fn range_diff<'r>(repo: &'r git2::Repository, base: Oid, head: Oid, path: Option<&str>) -> Result<git2::Diff<'r>, String> {
    let from = repo.merge_base(base, head).unwrap_or(base);
    let tree = |oid| repo.find_commit(oid).and_then(|c| c.tree()).map_err(msg);
    let mut opts = git2::DiffOptions::new();
    if let Some(p) = path {
        opts.pathspec(p).disable_pathspec_match(true);
    }
    repo.diff_tree_to_tree(Some(&tree(from)?), Some(&tree(head)?), Some(&mut opts)).map_err(msg)
}

fn resolve(repo: &git2::Repository, rev: &str) -> Result<Oid, String> {
    repo.revparse_single(rev).and_then(|o| o.peel_to_commit()).map(|c| c.id()).map_err(msg)
}

pub fn compare_refs(repo_path: &str, base: &str, head: &str) -> Result<Comparison, String> {
    const LIMIT: usize = 500;
    let repo = open_repo(repo_path)?;
    let (b, h) = (resolve(&repo, base)?, resolve(&repo, head)?);
    let only_in = |include: Oid, exclude: Oid| -> Result<Vec<CommitInfo>, String> {
        let mut walk = repo.revwalk().map_err(msg)?;
        walk.set_sorting(git2::Sort::TIME | git2::Sort::TOPOLOGICAL).map_err(msg)?;
        walk.push(include).map_err(msg)?;
        walk.hide(exclude).map_err(msg)?;
        walk.take(LIMIT)
            .map(|o| o.and_then(|o| repo.find_commit(o)).map(|c| commit_info(&c)).map_err(msg))
            .collect()
    };
    let files = diff_files(&range_diff(&repo, b, h, None)?);
    let (ahead_count, behind_count) = repo.graph_ahead_behind(h, b).map_err(msg)?;
    Ok(Comparison {
        ahead: only_in(h, b)?,
        behind: only_in(b, h)?,
        ahead_count,
        behind_count,
        files,
    })
}

pub fn get_range_diff(repo_path: &str, base: &str, head: &str, file_path: &str) -> Result<Vec<FileDiff>, String> {
    let repo = open_repo(repo_path)?;
    let (b, h) = (resolve(&repo, base)?, resolve(&repo, head)?);
    let diff = range_diff(&repo, b, h, Some(file_path))?;
    collect_diff(&diff)
}

pub fn get_blame(repo_path: &str, file_path: &str, rev: Option<&str>) -> Result<Vec<BlameLine>, String> {
    let mut git = Git::new(repo_path).args(["blame", "--porcelain"]);
    if let Some(r) = rev { git = git.arg(r); }
    let out = git.path(file_path).stdout()?;
    let text = String::from_utf8_lossy(&out);

    let mut commits: HashMap<String, (String, i64, String)> = HashMap::new();
    let mut lines = Vec::new();
    let (mut oid, mut number) = (String::new(), 0u32);
    for raw in text.split('\n') {
        if let Some(content) = raw.strip_prefix('\t') {
            let (author, timestamp, summary) = commits.get(&oid).cloned().unwrap_or_default();
            let content = content.trim_end_matches('\r').to_string();
            lines.push(BlameLine { oid: oid.clone(), author, timestamp, summary, line: number, content });
            continue;
        }
        let (key, value) = raw.split_once(' ').unwrap_or((raw, ""));
        let entry = |c: &mut HashMap<String, (String, i64, String)>, f: &dyn Fn(&mut (String, i64, String))| {
            f(c.entry(oid.clone()).or_default())
        };
        match key {
            "author" => entry(&mut commits, &|e| e.0 = value.to_string()),
            "author-time" => entry(&mut commits, &|e| e.1 = value.parse().unwrap_or(0)),
            "summary" => entry(&mut commits, &|e| e.2 = value.to_string()),
            k if k.len() >= 40 && k.bytes().all(|b| b.is_ascii_hexdigit()) => {
                number = value.split(' ').nth(1).and_then(|n| n.parse().ok()).unwrap_or(0);
                oid = k.to_string();
            }
            _ => {}
        }
    }
    Ok(lines)
}

// ── File actions ────────────────────────────────────────────────────────────

fn check_patterns(patterns: &[String]) -> Result<(), String> {
    for p in patterns {
        if p.trim().is_empty() || p.contains(['\n', '\r', '\0']) || p.starts_with('#') {
            return Err(format!("Not a valid .gitignore pattern: \"{}\"", p.trim()));
        }
    }
    Ok(())
}

/// Append patterns to the .gitignore in the root. Returns the ones that were not in it yet.
pub fn add_to_gitignore(repo_path: &str, patterns: &[String]) -> Result<Vec<String>, String> {
    check_patterns(patterns)?;
    let ignore = Path::new(repo_path).join(".gitignore");
    let mut bytes = match std::fs::read(&ignore) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(e) => return Err(e.to_string()),
    };
    let text = String::from_utf8_lossy(&bytes).into_owned();
    let added: Vec<String> = patterns.iter().filter(|p| !text.lines().any(|l| l == p.as_str())).cloned().collect();
    if added.is_empty() {
        return Ok(added);
    }
    let eol: &[u8] = if text.contains("\r\n") { b"\r\n" } else { b"\n" };
    if !bytes.is_empty() && !bytes.ends_with(b"\n") { bytes.extend_from_slice(eol); }
    for pattern in &added {
        bytes.extend_from_slice(pattern.as_bytes());
        bytes.extend_from_slice(eol);
    }
    std::fs::write(&ignore, bytes).map_err(|e| e.to_string())?;
    Ok(added)
}

/// Files in the index that match the patterns. Git keeps tracking those, whatever
/// .gitignore says.
pub fn tracked_matching(repo_path: &str, patterns: &[String]) -> Result<Vec<String>, String> {
    check_patterns(patterns)?;
    let out = Git::new(repo_path)
        .args(["ls-files", "--cached", "--ignored", "-z"])
        .args(patterns.iter().map(|p| format!("--exclude={p}")))
        .stdout()?;
    let mut files: Vec<String> =
        out.split(|b| *b == 0).filter(|p| !p.is_empty()).map(|p| String::from_utf8_lossy(p).into_owned()).collect();
    files.dedup(); // a conflicted file is listed once per side
    Ok(files)
}

/// Remove files from the index but keep them on disk.
pub fn untrack_files(repo_path: &str, paths: &[String]) -> Result<(), String> {
    // Without --force git refuses when a staged version exists nowhere else.
    Git::new(repo_path).args(["rm", "-r", "-q", "--cached"]).paths(paths).run().map(drop).map_err(|e| {
        if e.contains("staged content different") {
            "Some of these files have staged changes that differ from the file on disk. Unstage them first, then try again.".to_string()
        } else {
            e
        }
    })
}

pub fn save_patch(repo_path: &str, paths: &[String], staged: bool, dest: &str) -> Result<(), String> {
    let mut git = Git::new(repo_path).args(["diff", "--binary", "--no-color", "--no-ext-diff"]);
    if staged { git = git.arg("--cached"); }
    let patch = git.env("GIT_LITERAL_PATHSPECS", "1").arg("--").args(paths).stdout()?;
    if patch.is_empty() {
        return Err("There are no changes to save.".to_string());
    }
    std::fs::write(dest, patch).map_err(|e| e.to_string())
}

pub fn set_identity(repo_path: &str, name: &str, email: &str, global: bool) -> Result<(), String> {
    let scope = if global { "--global" } else { "--local" };
    for (key, value) in [("user.name", name), ("user.email", email)] {
        Git::new(repo_path).args(["config", scope, key, value]).run()?;
    }
    Ok(())
}

/// Open a file with its default application. Programs and scripts are refused, because
/// "opening" those would run them.
pub fn open_file(repo_path: &str, file_path: &str) -> Result<(), String> {
    const RUNNABLE: &[&str] = &[
        "exe", "bat", "cmd", "com", "msi", "scr", "pif", "ps1", "vbs", "vbe", "js", "jse", "wsf", "wsh", "hta",
        "lnk", "url", "reg", "cpl", "msc", "jar", "sh", "command", "app", "desktop", "py", "pyw",
    ];
    let full = worktree_path(repo_path, file_path)?;
    let ext = full.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if RUNNABLE.contains(&ext.as_str()) {
        return Err(format!("Opening a .{ext} file could run it. Use \"Open in editor\" instead."));
    }
    if !full.exists() {
        return Err("This file no longer exists on disk.".to_string());
    }
    crate::git_ops::open_in_explorer(&full.to_string_lossy())
}

pub fn open_in_editor(repo_path: &str, file_path: &str, editor: &str) -> Result<(), String> {
    let full = worktree_path(repo_path, file_path)?;
    let editor = editor.trim();
    if editor.is_empty() {
        return Err("Set an external editor in Settings → Git first.".to_string());
    }
    // VS Code and Cursor install a .cmd launcher on Windows, which needs its full name.
    let candidates = if cfg!(windows) { vec![format!("{editor}.cmd"), editor.to_string()] } else { vec![editor.to_string()] };
    for program in &candidates {
        if crate::cli::hidden_command(program).current_dir(repo_path).arg(&full).spawn().is_ok() {
            return Ok(());
        }
    }
    Err(format!("Could not start \"{editor}\". Check the editor command in Settings → Git."))
}

pub fn reveal_file(repo_path: &str, file_path: &str) -> Result<(), String> {
    let full = worktree_path(repo_path, file_path)?;
    // A deleted file cannot be selected; show the closest folder that still exists.
    if !full.exists() {
        let dir = full.ancestors().find(|p| p.exists()).unwrap_or(Path::new(repo_path));
        return crate::git_ops::open_in_explorer(&dir.to_string_lossy());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        Command::new("explorer").raw_arg(format!("/select,\"{}\"", full.display())).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    Command::new("open").arg("-R").arg(&full).spawn().map_err(|e| e.to_string())?;
    #[cfg(target_os = "linux")]
    Command::new("xdg-open").arg(full.parent().unwrap_or(Path::new(repo_path))).spawn().map_err(|e| e.to_string())?;
    Ok(())
}
