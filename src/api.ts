import { invoke } from "@tauri-apps/api/core";
import type {
  Auth, BlameLine, BranchAheadBehind, BranchInfo, CommitInfo, Comparison, ConflictFile, DiffHunk, FileDiff,
  FileStatus, RebaseCommit, RebaseStep, ReflogEntry, RemoteInfo, RepoState, RepoSummary, StashInfo, TagInfo,
} from "./types";
import { withoutCredentials } from "./backup";
import type { PullStrategy } from "./settings";

// ── Reading ───────────────────────────────────────────────────────────────────

export const getRepoSummary = (repoPath: string) =>
  invoke<RepoSummary>("get_repo_summary", { repoPath });

export const getRepoState = (repoPath: string) =>
  invoke<RepoState>("get_repo_state", { repoPath });

export const getAllCommits = (repoPath: string, limit: number, includeRemotes: boolean) =>
  invoke<CommitInfo[]>("get_all_commits", { repoPath, limit, includeRemotes });

/** Searches the full history, not just the loaded part. */
export const searchCommits = (repoPath: string, query: string, includeRemotes: boolean) =>
  invoke<CommitInfo[]>("search_commits", { repoPath, query, includeRemotes });

/** Full message (subject and body). `rev` can be a hash or e.g. "HEAD". */
export const getCommitMessage = (repoPath: string, rev: string) =>
  invoke<string>("get_commit_message", { repoPath, rev });

export const getBranches = (repoPath: string) => invoke<BranchInfo[]>("get_branches", { repoPath });
export const getStatus = (repoPath: string) => invoke<FileStatus[]>("get_status", { repoPath });
/** Whether there are uncommitted changes, and how many fetched commits can be pulled. */
export const getRepoIndicators = (repoPath: string) =>
  invoke<{ dirty: boolean; behind: number }>("get_repo_indicators", { repoPath });

export const getDiff = (repoPath: string, opts: { commitOid?: string; staged?: boolean; filePath?: string }) =>
  invoke<FileDiff[]>("get_diff", { repoPath, ...opts });

export const getCommitFiles = (repoPath: string, commitOid: string) =>
  invoke<FileStatus[]>("get_commit_files", { repoPath, commitOid });

export const getFileHistory = (repoPath: string, filePath: string, limit?: number) =>
  invoke<CommitInfo[]>("get_file_history", { repoPath, filePath, limit });

export const getBlame = (repoPath: string, filePath: string, rev?: string) =>
  invoke<BlameLine[]>("get_blame", { repoPath, filePath, rev });

export const getReflog = (repoPath: string, limit?: number) =>
  invoke<ReflogEntry[]>("get_reflog", { repoPath, limit });

export const compareRefs = (repoPath: string, base: string, head: string) =>
  invoke<Comparison>("compare_refs", { repoPath, base, head });

export const getRangeDiff = (repoPath: string, base: string, head: string, filePath: string) =>
  invoke<FileDiff[]>("get_range_diff", { repoPath, base, head, filePath });

// ── Staging and committing ────────────────────────────────────────────────────

export const stageFiles = (repoPath: string, paths: string[]) => invoke<void>("stage_files", { repoPath, paths });
export const unstageFiles = (repoPath: string, paths: string[]) => invoke<void>("unstage_files", { repoPath, paths });
export const stageAll = (repoPath: string) => invoke<void>("stage_all", { repoPath });
export const discardFiles = (repoPath: string, paths: string[]) => invoke<void>("discard_files", { repoPath, paths });

export type LineAction = "stage" | "unstage" | "discard";

/** Apply only the given line indexes of a hunk. */
export const applyLines = (
  repoPath: string, diff: FileDiff, hunk: DiffHunk, selected: number[], action: LineAction,
) =>
  invoke<void>("apply_lines", {
    repoPath, filePath: diff.path, status: diff.status, hunk, selected, onlyHunk: diff.hunks.length === 1, action,
  });

export const commitChanges = (repoPath: string, message: string, opts: { amend?: boolean; noVerify?: boolean } = {}) =>
  invoke<string>("commit", { repoPath, message, amend: !!opts.amend, noVerify: !!opts.noVerify });

/** Soft-resets the last commit and returns its message. */
export const undoCommit = (repoPath: string) => invoke<string>("undo_commit", { repoPath });

export const setIdentity = (repoPath: string, name: string, email: string, global: boolean) =>
  invoke<void>("set_identity", { repoPath, name, email, global });

// ── Unfinished operations and conflicts ───────────────────────────────────────

export const operationAction = (repoPath: string, action: "continue" | "skip" | "abort") =>
  invoke<string>("operation_action", { repoPath, action });

export const getConflict = (repoPath: string, filePath: string) =>
  invoke<ConflictFile>("get_conflict", { repoPath, filePath });

export const resolveWithSide = (repoPath: string, paths: string[], side: "ours" | "theirs") =>
  invoke<void>("resolve_with_side", { repoPath, paths, side });

export const saveResolution = (repoPath: string, filePath: string, expected: string, content: string) =>
  invoke<void>("save_resolution", { repoPath, filePath, expected, content });

// ── Branches ──────────────────────────────────────────────────────────────────

export const createBranch = (repoPath: string, name: string, fromOid?: string) =>
  invoke<void>("create_branch", { repoPath, name, fromOid });

export const checkoutBranch = (repoPath: string, branchName: string) =>
  invoke<void>("checkout_branch", { repoPath, branchName });

export const checkoutRemoteBranch = (repoPath: string, remoteBranch: string) =>
  invoke<void>("checkout_remote_branch", { repoPath, remoteBranch });

/** Commits that would be lost if this branch were deleted. */
export const branchUniqueCommits = (repoPath: string, branchName: string) =>
  invoke<number>("branch_unique_commits", { repoPath, branchName });

export const deleteBranch = (repoPath: string, branchName: string, force: boolean) =>
  invoke<void>("delete_branch", { repoPath, branchName, force });

export const renameBranch = (repoPath: string, oldName: string, newName: string) =>
  invoke<void>("rename_branch", { repoPath, oldName, newName });

export const setUpstream = (repoPath: string, branchName: string, upstream: string | null) =>
  invoke<void>("set_upstream", { repoPath, branchName, upstream });

export const mergeBranch = (repoPath: string, branchName: string) =>
  invoke<string>("merge_branch", { repoPath, branchName });

export const squashMerge = (repoPath: string, branchName: string) =>
  invoke<string>("squash_merge", { repoPath, branchName });

export const rebaseBranch = (repoPath: string, ontoBranch: string) =>
  invoke<void>("rebase_branch", { repoPath, ontoBranch });

export const getBranchesAheadBehind = (repoPath: string) =>
  invoke<BranchAheadBehind[]>("get_branches_ahead_behind", { repoPath });

// ── History ───────────────────────────────────────────────────────────────────

export const cherryPick = (repoPath: string, commitOid: string) => invoke<void>("cherry_pick", { repoPath, commitOid });
export const revertCommit = (repoPath: string, commitOid: string) => invoke<void>("revert_commit", { repoPath, commitOid });

export type ResetMode = "soft" | "mixed" | "hard" | "keep";
export const resetToCommit = (repoPath: string, commitOid: string, mode: ResetMode) =>
  invoke<void>("reset_to_commit", { repoPath, commitOid, mode });

export const checkoutCommit = (repoPath: string, commitOid: string) =>
  invoke<void>("checkout_commit", { repoPath, commitOid });

export const getRebaseCommits = (repoPath: string, fromOid: string) =>
  invoke<RebaseCommit[]>("get_rebase_commits", { repoPath, fromOid });

export const interactiveRebase = (repoPath: string, fromOid: string, steps: RebaseStep[]) =>
  invoke<string>("interactive_rebase", { repoPath, fromOid, steps });

// ── Tags and stashes ──────────────────────────────────────────────────────────

export const getTags = (repoPath: string) => invoke<TagInfo[]>("get_tags", { repoPath });

export const createTag = (repoPath: string, name: string, commitOid: string, message?: string) =>
  invoke<void>("create_tag", { repoPath, name, commitOid, message: message ?? null });

export const deleteTag = (repoPath: string, name: string) => invoke<void>("delete_tag", { repoPath, name });

export const getStashes = (repoPath: string) => invoke<StashInfo[]>("get_stashes", { repoPath });

export const stashSave = (
  repoPath: string, message: string,
  opts: { includeUntracked?: boolean; stagedOnly?: boolean; paths?: string[] } = {},
) =>
  invoke<void>("stash_save", {
    repoPath, message, includeUntracked: !!opts.includeUntracked, stagedOnly: !!opts.stagedOnly, paths: opts.paths ?? [],
  });

export const stashPop = (repoPath: string, index: number) => invoke<void>("stash_pop", { repoPath, index });
export const stashApply = (repoPath: string, index: number) => invoke<void>("stash_apply", { repoPath, index });
export const stashDrop = (repoPath: string, index: number) => invoke<void>("stash_drop", { repoPath, index });

// ── Remotes ───────────────────────────────────────────────────────────────────
// `auth` comes from resolveAuth() in github-accounts.ts.

export const getRemotes = (repoPath: string) => invoke<RemoteInfo[]>("get_remotes", { repoPath });
export const getRemoteUrl = (repoPath: string, remote: string) => invoke<string>("get_remote_url", { repoPath, remote });
/** Where a repository can be cloned from, without credentials: origin, or else the first
 *  remote. Rejects when there is no repository at `repoPath`. */
export async function getMainRemote(repoPath: string): Promise<string | null> {
  const remotes = await getRemotes(repoPath);
  const url = (remotes.find((r) => r.name === "origin") ?? remotes[0])?.url;
  return url ? withoutCredentials(url) : null;
}
export const addRemote = (repoPath: string, name: string, url: string) => invoke<void>("add_remote", { repoPath, name, url });
export const removeRemote = (repoPath: string, name: string) => invoke<void>("remove_remote", { repoPath, name });

/** Remove a token that an older version stored inside the remote URL. */
export const stripRemoteSecret = (repoPath: string, remote: string) =>
  invoke<void>("strip_remote_secret", { repoPath, remote });

export const fetchRemote = (repoPath: string, remoteName: string, prune: boolean, auth?: Auth) =>
  invoke<void>("fetch", { repoPath, remoteName, prune, auth });

export const gitPull = (repoPath: string, strategy: PullStrategy, prune: boolean, auth?: Auth) =>
  invoke<string>("git_pull", { repoPath, strategy, prune, auth });

/** Push the current branch. */
export const gitPush = (repoPath: string, auth?: Auth) => invoke<string>("git_push", { repoPath, auth });

export const pushBranch = (repoPath: string, remote: string, branch: string, force: boolean, auth?: Auth) =>
  invoke<string>("push_branch", { repoPath, remote, branch, force, auth });

/** Push one tag, or all of them when `tagName` is null. */
export const pushTags = (repoPath: string, tagName: string | null, remote: string, auth?: Auth) =>
  invoke<void>("push_tags", { repoPath, tagName, remote, auth });

export const deleteRemoteBranch = (repoPath: string, remote: string, branch: string, auth?: Auth) =>
  invoke<void>("delete_remote_branch", { repoPath, remote, branch, auth });

export const initRepo = (repoPath: string) => invoke<void>("init_repo", { repoPath });

export const cloneRepo = (url: string, dest: string, auth?: Auth) => invoke<void>("clone_repo", { url, dest, auth });

// ── Export & import ───────────────────────────────────────────────────────────

export const saveExport = (path: string, contents: string) => invoke<void>("save_export", { path, contents });
export const readExport = (path: string) => invoke<string>("read_export", { path });

// ── Files and external programs ───────────────────────────────────────────────

/** Returns the patterns that were not in .gitignore yet. */
export const addToGitignore = (repoPath: string, patterns: string[]) =>
  invoke<string[]>("add_to_gitignore", { repoPath, patterns });

/** Tracked files that match the patterns; .gitignore alone has no effect on those. */
export const trackedMatching = (repoPath: string, patterns: string[]) =>
  invoke<string[]>("tracked_matching", { repoPath, patterns });

export const untrackFiles = (repoPath: string, paths: string[]) => invoke<void>("untrack_files", { repoPath, paths });

export const savePatch = (repoPath: string, paths: string[], staged: boolean, dest: string) =>
  invoke<void>("save_patch", { repoPath, paths, staged, dest });

export const openFile = (repoPath: string, filePath: string) => invoke<void>("open_file", { repoPath, filePath });
export const openInEditor = (repoPath: string, filePath: string, editor: string) =>
  invoke<void>("open_in_editor", { repoPath, filePath, editor });
export const revealFile = (repoPath: string, filePath: string) => invoke<void>("reveal_file", { repoPath, filePath });
export const openInExplorer = (path: string) => invoke<void>("open_in_explorer", { path });
export const openTerminal = (path: string) => invoke<void>("open_terminal", { path });
