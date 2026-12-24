//! Runs the git layer against real, temporary repositories. The modules are included by
//! path so the tests do not need the Tauri runtime.
#![allow(dead_code)]

#[path = "../src/backup.rs"]
mod backup;
#[path = "../src/cli.rs"]
mod cli;
#[path = "../src/git_ops.rs"]
mod git_ops;
#[path = "../src/models.rs"]
mod models;
#[path = "../src/workflow.rs"]
mod workflow;

// libgit2 needs this system library; the app itself gets it through Tauri.
#[cfg(windows)]
#[link(name = "advapi32")]
extern "system" {}

use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use models::*;

struct Repo(PathBuf);

impl Drop for Repo {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

impl Repo {
    fn empty() -> Repo {
        static N: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!("git-ui-test-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        std::fs::create_dir_all(&dir).unwrap();
        let r = Repo(dir);
        r.git(&["init", "-q", "-b", "main"]);
        for (k, v) in [("user.name", "T"), ("user.email", "t@example.com"), ("core.autocrlf", "false"), ("commit.gpgsign", "false")] {
            r.git(&["config", k, v]);
        }
        r
    }
    /// One commit with `a.txt`.
    fn new(content: &str) -> Repo {
        let r = Repo::empty();
        r.commit_file("a.txt", content, "base");
        r
    }
    fn p(&self) -> &str { self.0.to_str().unwrap() }
    fn git(&self, args: &[&str]) -> String {
        let out = Command::new("git").args(args).current_dir(&self.0).env("GIT_EDITOR", "true").output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8(out.stdout).unwrap()
    }
    fn write(&self, f: &str, c: &str) {
        let path = self.0.join(f);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, c).unwrap();
    }
    fn read(&self, f: &str) -> String { std::fs::read_to_string(self.0.join(f)).unwrap() }
    fn commit_file(&self, f: &str, c: &str, m: &str) -> String {
        self.write(f, c);
        self.git(&["add", "-A"]);
        self.git(&["commit", "-q", "-m", m]);
        self.head()
    }
    fn head(&self) -> String { self.git(&["rev-parse", "HEAD"]).trim().to_string() }
    fn subjects(&self) -> Vec<String> { self.git(&["log", "--format=%s"]).lines().map(String::from).collect() }
    fn status(&self) -> Vec<(String, String, bool)> {
        git_ops::get_status(self.p()).unwrap().into_iter().map(|f| (f.path, f.status, f.staged)).collect()
    }
    fn diff(&self, f: &str, staged: bool) -> FileDiff {
        git_ops::get_diff(self.p(), None, staged, Some(f.into())).unwrap().remove(0)
    }
    /// Apply the changed lines whose text is in `lines`.
    fn apply(&self, f: &str, staged: bool, lines: &[&str], action: &str) -> Result<(), String> {
        let d = self.diff(f, staged);
        let h = &d.hunks[0];
        let sel: Vec<usize> = h.lines.iter().enumerate()
            .filter(|(_, l)| l.origin != ' ' && lines.contains(&format!("{}{}", l.origin, l.content.trim_end()).as_str()))
            .map(|(i, _)| i).collect();
        assert_eq!(sel.len(), lines.len(), "{:?}", h.lines);
        workflow::apply_lines(self.p(), f, &d.status, h, &sel, d.hunks.len() == 1, action)
    }
    fn index(&self, f: &str) -> String { self.git(&["show", &format!(":{f}")]) }
    /// `main` and `feature` both changed a.txt.
    fn diverged() -> Repo {
        let r = Repo::new("1\n2\n3\n");
        r.git(&["checkout", "-q", "-b", "feature"]);
        r.commit_file("a.txt", "1\ntheirs\n3\n", "feature change");
        r.git(&["checkout", "-q", "main"]);
        r.commit_file("a.txt", "1\nours\n3\n", "main change");
        r
    }
}

fn s(v: &[&str]) -> Vec<String> { v.iter().map(|x| x.to_string()).collect() }

// ── Commits and status ──

#[test]
fn resolved_merge_keeps_both_parents() {
    let r = Repo::diverged();
    assert!(git_ops::merge_branch(r.p(), "feature").is_err());
    let st = workflow::get_repo_state(r.p()).unwrap();
    assert_eq!((st.operation.as_str(), st.conflicts), ("merge", 1));
    assert_eq!(st.message.as_deref(), Some("Merge branch 'feature'"));
    assert_eq!(r.status(), [("a.txt".into(), "conflicted".into(), false)]);
    assert!(git_ops::commit(r.p(), "too early", false, false).is_err());

    let c = workflow::get_conflict(r.p(), "a.txt").unwrap();
    assert!(c.has_ours && c.has_theirs);
    let text = c.content.unwrap();
    assert!(workflow::save_resolution(r.p(), "a.txt", "stale", "x").is_err());
    workflow::save_resolution(r.p(), "a.txt", &text, "1\nboth\n3\n").unwrap();
    git_ops::commit(r.p(), "merged", false, false).unwrap();
    assert_eq!(r.git(&["rev-list", "--parents", "-n1", "HEAD"]).split_whitespace().count(), 3);
    assert_eq!(workflow::get_repo_state(r.p()).unwrap().operation, "none");
}

#[test]
fn abort_and_sides() {
    let r = Repo::diverged();
    git_ops::merge_branch(r.p(), "feature").unwrap_err();
    workflow::operation_action(r.p(), "abort").unwrap();
    assert_eq!(r.read("a.txt"), "1\nours\n3\n");
    git_ops::merge_branch(r.p(), "feature").unwrap_err();
    workflow::resolve_with_side(r.p(), &s(&["a.txt"]), "theirs").unwrap();
    workflow::operation_action(r.p(), "continue").unwrap();
    assert_eq!(r.read("a.txt"), "1\ntheirs\n3\n");
    assert_eq!(r.subjects()[0], "Merge branch 'feature'");
}

#[test]
fn deleted_side_deletes_the_file() {
    let r = Repo::new("1\n");
    r.git(&["checkout", "-q", "-b", "feature"]);
    r.git(&["rm", "-q", "a.txt"]);
    r.git(&["commit", "-q", "-m", "delete"]);
    r.git(&["checkout", "-q", "main"]);
    r.commit_file("a.txt", "2\n", "edit");
    git_ops::merge_branch(r.p(), "feature").unwrap_err();
    let c = workflow::get_conflict(r.p(), "a.txt").unwrap();
    assert!(c.has_ours && !c.has_theirs);
    workflow::resolve_with_side(r.p(), &s(&["a.txt"]), "theirs").unwrap();
    assert!(!r.0.join("a.txt").exists());
    assert_eq!(workflow::get_repo_state(r.p()).unwrap().conflicts, 0);
}

#[test]
fn file_edited_after_staging_is_listed_twice() {
    let r = Repo::new("1\n");
    r.write("a.txt", "2\n");
    r.git(&["add", "a.txt"]);
    r.write("a.txt", "3\n");
    assert_eq!(r.status(), [("a.txt".into(), "modified".into(), true), ("a.txt".into(), "modified".into(), false)]);
}

#[test]
fn hooks_run_and_can_be_skipped() {
    let r = Repo::new("1\n");
    r.write(".git/hooks/pre-commit", "#!/bin/sh\necho blocked-by-hook\nexit 1\n");
    #[cfg(unix)]
    r.git(&["-c", "core.fileMode=true", "config", "core.hooksPath", ".git/hooks"]);
    #[cfg(unix)]
    std::fs::set_permissions(r.0.join(".git/hooks/pre-commit"), std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    r.write("a.txt", "2\n");
    git_ops::stage_all(r.p()).unwrap();
    assert!(git_ops::commit(r.p(), "x", false, false).unwrap_err().contains("blocked-by-hook"));
    git_ops::commit(r.p(), "x", false, true).unwrap();
    git_ops::commit(r.p(), "title\n\n# not a comment", true, true).unwrap();
    assert_eq!(git_ops::get_commit_message(r.p(), "HEAD").unwrap(), "title\n\n# not a comment");
}

#[test]
fn undo_keeps_changes_staged() {
    let r = Repo::new("1\n");
    r.commit_file("b.txt", "b\n", "second\n\nbody");
    assert_eq!(git_ops::undo_commit(r.p()).unwrap(), "second\n\nbody");
    assert_eq!(r.status(), [("b.txt".into(), "added".into(), true)]);
    // Also the very first commit.
    git_ops::undo_commit(r.p()).unwrap();
    assert_eq!(r.status().len(), 2);
    git_ops::unstage_files(r.p(), &s(&["a.txt"])).unwrap();
    assert!(r.status().contains(&("a.txt".into(), "untracked".into(), false)));
}

#[test]
fn paths_with_glob_characters_are_literal() {
    let r = Repo::new("1\n");
    r.write("[ab].txt", "x\n");
    r.write("b.txt", "x\n");
    r.write("dir with space/é.txt", "x\n");
    git_ops::stage_files(r.p(), &s(&["[ab].txt", "dir with space/é.txt"])).unwrap();
    let staged: Vec<_> = r.status().into_iter().filter(|f| f.2).map(|f| f.0).collect();
    assert_eq!(staged, ["[ab].txt", "dir with space/é.txt"]);
    git_ops::unstage_files(r.p(), &s(&["[ab].txt"])).unwrap();
    assert_eq!(r.status().iter().filter(|f| f.2).count(), 1);
    git_ops::discard_files(r.p(), &s(&["[ab].txt"])).unwrap();
    assert!(!r.0.join("[ab].txt").exists() && r.0.join("b.txt").exists());
    assert!(git_ops::worktree_path(r.p(), "../x").is_err());
}

// ── Partial staging ──

#[test]
fn stage_unstage_and_discard_lines() {
    let r = Repo::new("1\n2\n3\n");
    r.write("a.txt", "1\ntwo\n3\nfour\n");
    r.apply("a.txt", false, &["+four"], "stage").unwrap();
    assert_eq!(r.index("a.txt"), "1\n2\n3\nfour\n");
    r.apply("a.txt", false, &["-2", "+two"], "stage").unwrap();
    assert_eq!(r.index("a.txt"), "1\ntwo\n3\nfour\n");
    r.apply("a.txt", true, &["+four"], "unstage").unwrap();
    assert_eq!(r.index("a.txt"), "1\ntwo\n3\n");
    r.apply("a.txt", true, &["-2", "+two"], "unstage").unwrap();
    assert_eq!(r.index("a.txt"), "1\n2\n3\n");
    r.apply("a.txt", false, &["+four"], "discard").unwrap();
    assert_eq!(r.read("a.txt"), "1\ntwo\n3\n");
}

#[test]
fn stage_lines_of_new_file() {
    let r = Repo::new("1\n");
    r.write("sub dir/n\"ew.txt".replace('"', if cfg!(windows) { "'" } else { "\"" }).as_str(), "a\nb\nc\n");
    let f = r.status()[0].0.clone();
    r.apply(&f, false, &["+a", "+c"], "stage").unwrap();
    assert_eq!(r.index(&f), "a\nc\n");
    r.apply(&f, true, &["+a"], "unstage").unwrap();
    assert_eq!(r.index(&f), "c\n");
    r.apply(&f, true, &["+c"], "unstage").unwrap();
    assert_eq!(r.status(), [(f, "untracked".into(), false)]);
}

#[test]
fn partial_staging_with_crlf_worktree() {
    let r = Repo::empty();
    r.git(&["config", "core.autocrlf", "true"]);
    r.commit_file("a.txt", "1\r\n2\r\n3\r\n", "base");
    r.write("a.txt", "one\r\n2\r\nthree\r\n");
    r.apply("a.txt", false, &["-1", "+one"], "stage").unwrap();
    assert_eq!(r.index("a.txt"), "one\n2\n3\n");
    r.apply("a.txt", false, &["-3", "+three"], "discard").unwrap();
    assert_eq!(r.read("a.txt"), "one\r\n2\r\n3\r\n");
}

#[test]
fn missing_final_newline() {
    let r = Repo::new("a");
    r.write("a.txt", "a\nb");
    // Only "+b" would glue the lines together ("ab").
    assert!(r.apply("a.txt", false, &["+b"], "stage").unwrap_err().contains("newline"));
    r.apply("a.txt", false, &["-a", "+a", "+b"], "stage").unwrap();
    assert_eq!(r.index("a.txt"), "a\nb");
}

#[test]
fn stale_selection_changes_nothing() {
    let r = Repo::new("1\n2\n3\n");
    r.write("a.txt", "1\ntwo\n3\n");
    let d = r.diff("a.txt", false);
    r.commit_file("a.txt", "completely\ndifferent\n", "other");
    assert!(workflow::apply_lines(r.p(), "a.txt", "modified", &d.hunks[0], &[1, 2], true, "stage").is_err());
    assert_eq!(r.index("a.txt"), "completely\ndifferent\n");
}

// ── Branches, stash, remotes ──

#[test]
fn delete_branch_guards_unique_commits() {
    let r = Repo::diverged();
    assert_eq!(git_ops::branch_unique_commits(r.p(), "feature").unwrap(), 1);
    assert!(git_ops::delete_branch(r.p(), "feature", false).is_err());
    r.git(&["branch", "same", "main"]);
    git_ops::delete_branch(r.p(), "same", false).unwrap();
    git_ops::delete_branch(r.p(), "feature", true).unwrap();
}

#[test]
fn stash_variants() {
    let r = Repo::new("1\n");
    r.write("a.txt", "2\n");
    r.write("new.txt", "n\n");
    git_ops::stash_save(r.p(), "only new", true, false, &s(&["new.txt"])).unwrap();
    assert_eq!(r.status(), [("a.txt".into(), "modified".into(), false)]);
    git_ops::stash_save(r.p(), "rest", true, false, &[]).unwrap();
    assert!(r.status().is_empty());
    assert!(git_ops::stash_save(r.p(), "nothing", true, false, &[]).is_err());
    // Pop the older stash, not simply the newest.
    git_ops::stash_action(r.p(), "pop", 1).unwrap();
    assert!(r.0.join("new.txt").exists());
    assert_eq!(r.read("a.txt"), "1\n");
    assert_eq!(git_ops::get_stashes(r.p()).unwrap().len(), 1);
}

#[test]
fn push_pull_fetch_prune() {
    let origin = Repo::new("1\n");
    origin.git(&["config", "receive.denyCurrentBranch", "ignore"]);
    let holder = Repo::empty();
    let dest = holder.0.join("clone");
    git_ops::clone_repo(origin.p(), dest.to_str().unwrap(), None).unwrap();
    let c = Repo(dest);
    for (k, v) in [("user.name", "T"), ("user.email", "t@example.com")] { c.git(&["config", k, v]); }

    // A branch that tracks origin/main must be pushed under its own name.
    c.git(&["checkout", "-q", "-b", "feature", "origin/main"]);
    c.commit_file("f.txt", "f\n", "feature");
    git_ops::push(c.p(), None).unwrap();
    assert_eq!(origin.git(&["rev-parse", "feature"]).trim(), c.head());
    assert_eq!(origin.subjects(), ["base"]);

    origin.git(&["branch", "-D", "feature"]);
    git_ops::fetch(c.p(), "origin", true, None).unwrap();
    assert!(!git_ops::get_branches(c.p()).unwrap().iter().any(|b| b.name == "origin/feature"));

    git_ops::checkout_branch(c.p(), "main").unwrap();
    origin.commit_file("o.txt", "o\n", "remote");
    c.commit_file("l.txt", "l\n", "local");
    assert!(git_ops::pull(c.p(), "ff-only", true, None).is_err());
    // Incoming commits are visible before they are merged.
    let seen = |remotes| git_ops::get_all_commits(c.p(), 50, remotes).unwrap().iter().any(|k| k.message == "remote");
    assert!(seen(true) && !seen(false));
    git_ops::pull(c.p(), "rebase", true, None).unwrap();
    assert_eq!(c.subjects(), ["local", "remote", "base"]);

    // First push of a new branch sets its upstream.
    c.git(&["checkout", "-q", "-b", "fresh", "--no-track"]);
    git_ops::push(c.p(), None).unwrap();
    assert_eq!(c.git(&["rev-parse", "--abbrev-ref", "@{u}"]).trim(), "origin/fresh");
    git_ops::set_upstream(c.p(), "fresh", None).unwrap();
    git_ops::set_upstream(c.p(), "fresh", Some("origin/main")).unwrap();
}

#[test]
fn embedded_token_is_reported_and_removed() {
    let r = Repo::new("1\n");
    r.git(&["remote", "add", "origin", "https://me:secret@github.com/a/b.git"]);
    assert_eq!(workflow::get_repo_state(r.p()).unwrap().remotes_with_secret, ["origin"]);
    git_ops::strip_remote_secret(r.p(), "origin").unwrap();
    assert!(!r.read(".git/config").contains("secret"));
    assert!(workflow::get_repo_state(r.p()).unwrap().remotes_with_secret.is_empty());
}

#[test]
fn credentials_reach_git_but_not_the_config_or_errors() {
    let r = Repo::new("1\n");
    r.git(&["remote", "add", "origin", "https://old:stale@github.com/a/b.git"]);
    let auth = cli::Auth { username: "me".into(), token: "t0k/en".into() };
    let url = cli::Git::new(r.p()).auth_for_repo(r.p(), Some(&auth)).args(["ls-remote", "--get-url", "origin"]).stdout().unwrap();
    assert_eq!(String::from_utf8(url).unwrap().trim(), "https://me:t0k%2Fen@github.com/a/b.git");
    let shown = cli::Git::new(r.p()).auth_for_repo(r.p(), Some(&auth)).args(["ls-remote", "--get-url", "origin"]).run().unwrap();
    assert_eq!(shown, "https://me:***@github.com/a/b.git");
    assert!(!r.read(".git/config").contains("t0k"));
}

// ── History ──

fn step(oid: &str, action: &str, message: Option<&str>) -> RebaseStep {
    RebaseStep { oid: oid.into(), action: action.into(), message: message.map(String::from) }
}

#[test]
fn interactive_rebase_reorders_squashes_and_rewords() {
    let r = Repo::new("1\n");
    let b = r.commit_file("b", "b\n", "b");
    let c = r.commit_file("c", "c\n", "c");
    let d = r.commit_file("d", "d\n", "d");
    let e = r.commit_file("e", "e\n", "e");
    let list = workflow::get_rebase_commits(r.p(), &b).unwrap();
    assert_eq!(list.iter().map(|x| x.message.as_str()).collect::<Vec<_>>(), ["b", "c", "d", "e"]);
    let steps = [step(&d, "pick", None), step(&b, "pick", Some("it's \"new\"\n\nbody $HOME")), step(&c, "fixup", None), step(&e, "drop", None)];
    workflow::interactive_rebase(r.p(), &b, &steps).unwrap();
    assert_eq!(r.subjects(), ["it's \"new\"", "d", "base"]);
    assert_eq!(git_ops::get_commit_message(r.p(), "HEAD").unwrap(), "it's \"new\"\n\nbody $HOME");
    assert!(r.0.join("c").exists() && !r.0.join("e").exists());
    // Undo through the reflog.
    assert!(workflow::get_reflog(r.p(), 50).unwrap().iter().any(|x| x.oid == e));
    git_ops::reset_to_commit(r.p(), &e, "keep").unwrap();
    assert_eq!(r.subjects(), ["e", "d", "c", "b", "base"]);
}

#[test]
fn interactive_rebase_with_conflict_and_validation() {
    let r = Repo::new("1\n");
    let b = r.commit_file("a.txt", "2\n", "b");
    let c = r.commit_file("a.txt", "3\n", "c");
    assert!(workflow::interactive_rebase(r.p(), &b, &[step(&b, "squash", None), step(&c, "pick", None)]).is_err());
    assert!(workflow::interactive_rebase(r.p(), &b, &[step(&b, "pick", None)]).is_err());
    assert!(workflow::interactive_rebase(r.p(), &b, &[step(&b, "drop", None), step(&c, "drop", None)]).is_err());
    workflow::interactive_rebase(r.p(), &b, &[step(&b, "drop", None), step(&c, "pick", Some("reworded"))]).unwrap_err();
    let st = workflow::get_repo_state(r.p()).unwrap();
    assert_eq!((st.operation.as_str(), st.conflicts), ("rebase", 1));
    workflow::resolve_with_side(r.p(), &s(&["a.txt"]), "theirs").unwrap();
    workflow::operation_action(r.p(), "continue").unwrap();
    assert_eq!(r.subjects(), ["reworded", "base"]);
    assert_eq!(r.read("a.txt"), "3\n");
}

#[test]
fn skipping_a_reworded_commit_leaves_the_previous_message_alone() {
    let r = Repo::new("1\n");
    r.write("a.txt", "2\n");
    r.git(&["commit", "-qam", "b", "--date=2001-01-01T00:00:00Z"]);
    let b = r.head();
    r.write("a.txt", "3\n");
    r.git(&["commit", "-qam", "c", "--date=2002-01-01T00:00:00Z"]);
    let c = r.head();
    workflow::interactive_rebase(r.p(), &b, &[step(&b, "drop", None), step(&c, "pick", Some("reworded"))]).unwrap_err();
    workflow::operation_action(r.p(), "skip").unwrap();
    assert_eq!(r.subjects(), ["base"]);
}

#[test]
fn rebase_from_root_and_merge_guard() {
    let r = Repo::new("1\n");
    let root = r.head();
    let b = r.commit_file("b", "b\n", "b");
    workflow::interactive_rebase(r.p(), &root, &[step(&root, "pick", Some("first")), step(&b, "pick", None)]).unwrap();
    assert_eq!(r.subjects(), ["b", "first"]);
    let r = Repo::diverged();
    let from = r.head();
    r.git(&["merge", "-q", "-s", "ours", "feature"]);
    assert!(workflow::get_rebase_commits(r.p(), &from).unwrap_err().contains("merge"));
    // Reverting a merge needs a mainline.
    git_ops::revert_commit(r.p(), &r.head()).unwrap_err(); // "ours" merge: nothing to revert
}

#[test]
fn compare_blame_search() {
    let r = Repo::diverged();
    let c = workflow::compare_refs(r.p(), "main", "feature").unwrap();
    assert_eq!((c.ahead_count, c.behind_count, c.files.len()), (1, 1, 1));
    assert_eq!(c.ahead[0].message, "feature change");
    let d = workflow::get_range_diff(r.p(), "main", "feature", "a.txt").unwrap();
    // Compared with the merge base, so main's own change is not shown as removed.
    assert!(d[0].hunks[0].lines.iter().any(|l| l.origin == '-' && l.content == "2"));

    r.write("a.txt", "1\nours\n3\nlocal\n");
    let b = workflow::get_blame(r.p(), "a.txt", None).unwrap();
    assert_eq!(b.iter().map(|l| l.summary.as_str()).take(3).collect::<Vec<_>>(), ["base", "main change", "base"]);
    assert!(b[3].oid.starts_with("0000000") && b[3].content == "local" && b[3].line == 4);

    assert_eq!(git_ops::search_commits(r.p(), "FEATURE", 10, true).unwrap().len(), 1);
    assert_eq!(git_ops::search_commits(r.p(), &r.head()[..10], 10, true).unwrap().len(), 1);
}

// ── File actions ──

#[test]
fn launchpad_indicators() {
    let r = Repo::new("1\n");
    let get = || { let i = git_ops::get_repo_indicators(r.p()).unwrap(); (i.dirty, i.behind) };
    assert_eq!(get(), (false, 0));
    r.write("new.txt", "x\n");
    assert_eq!(get(), (true, 0));
    r.git(&["add", "new.txt"]);
    assert_eq!(get(), (true, 0));
    r.git(&["commit", "-qm", "two"]);
    r.git(&["branch", "up"]);
    r.git(&["reset", "-q", "--hard", "HEAD~1"]);
    r.git(&["branch", "-q", "-u", "up"]);
    assert_eq!(get(), (false, 1));
    r.write("a.txt", "2\n");
    assert_eq!(get(), (true, 1));
    assert!(git_ops::get_repo_indicators("C:/does/not/exist").is_err());
}

#[test]
fn ignoring_tracked_files() {
    let r = Repo::new("1\n");
    for f in ["src/app.tsx", "src/ui/app.tsx", "src/ui/[id].tsx", "src/ui/x.css", "lib/app.tsx"] {
        r.commit_file(f, "1\n", f);
    }
    let matching = |p: &str| workflow::tracked_matching(r.p(), &s(&[p])).unwrap();
    assert_eq!(matching("/src/app.tsx"), ["src/app.tsx"]);
    assert_eq!(matching("app.tsx"), ["lib/app.tsx", "src/app.tsx", "src/ui/app.tsx"]);
    assert_eq!(matching("/src/ui/"), ["src/ui/[id].tsx", "src/ui/app.tsx", "src/ui/x.css"]);
    assert_eq!(matching("/src/**/*.tsx"), ["src/app.tsx", "src/ui/[id].tsx", "src/ui/app.tsx"]);
    assert_eq!(matching("/src/ui/\\[id\\].tsx"), ["src/ui/[id].tsx"]);
    assert!(matching("*.log").is_empty());

    // Ignored and untracked: later edits no longer show up, the files stay on disk.
    let files = matching("/src/ui/");
    workflow::untrack_files(r.p(), &files).unwrap();
    workflow::add_to_gitignore(r.p(), &s(&["/src/ui/"])).unwrap();
    r.write("src/ui/x.css", "2\n");
    assert!(r.status().iter().all(|(p, st, staged)| p == ".gitignore" || (st == "deleted" && *staged)));

    // A staged version that exists nowhere else is not thrown away.
    r.write("a.txt", "2\n");
    r.git(&["add", "a.txt"]);
    r.write("a.txt", "3\n");
    assert!(workflow::untrack_files(r.p(), &s(&["a.txt"])).unwrap_err().contains("Unstage them first"));
}

#[test]
fn ignore_untrack_and_patch() {
    let r = Repo::new("1\n");
    r.write("logs/x [1].log", "x\n");
    r.write(".gitignore", "node_modules");
    let file = s(&["/logs/x \\[1\\].log"]);
    assert_eq!(workflow::add_to_gitignore(r.p(), &file).unwrap(), file);
    assert_eq!(r.read(".gitignore"), "node_modules\n/logs/x \\[1\\].log\n");
    assert_eq!(r.status(), [(".gitignore".into(), "untracked".into(), false)]);
    assert_eq!(workflow::add_to_gitignore(r.p(), &s(&["/logs/x \\[1\\].log", "*.log"])).unwrap(), s(&["*.log"]));
    for bad in ["", "  ", "a\nb", "# note"] {
        assert!(workflow::add_to_gitignore(r.p(), &s(&[bad])).is_err());
    }
    r.write(".gitignore", "a\r\n");
    workflow::add_to_gitignore(r.p(), &s(&["b"])).unwrap();
    assert_eq!(r.read(".gitignore"), "a\r\nb\r\n");

    r.write("a.txt", "2\n");
    let patch = r.0.join("out.patch");
    workflow::save_patch(r.p(), &s(&["a.txt"]), false, patch.to_str().unwrap()).unwrap();
    assert!(r.read("out.patch").contains("+2"));
    workflow::untrack_files(r.p(), &s(&["a.txt"])).unwrap();
    assert!(r.0.join("a.txt").exists());
    r.write("run.bat", "echo hi\n");
    assert!(workflow::open_file(r.p(), "run.bat").is_err());
}

#[test]
fn export_files_only() {
    let r = Repo::empty();
    let path = |f: &str| r.0.join(f).to_str().unwrap().to_string();
    backup::save(&path("e.json"), r#"{"app":"git-ui","data":"é"}"#).unwrap();
    assert_eq!(backup::read(&path("e.json")).unwrap(), r#"{"app":"git-ui","data":"é"}"#);

    assert!(backup::save(&path("e.json"), "{}").is_err());
    assert!(backup::read(&path("e.json")).unwrap().contains("git-ui"), "a refused save leaves the file alone");
    r.write("other.json", r#"{"token":"x"}"#);
    r.write("text", "app git-ui");
    for f in ["other.json", "text", "missing.json"] {
        assert!(backup::read(&path(f)).is_err(), "{f}");
    }
}
