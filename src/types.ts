export interface CommitInfo {
  oid: string;
  short_oid: string;
  message: string;
  author_name: string;
  author_email: string;
  timestamp: number;
  parents: string[];
}

export interface BranchInfo {
  name: string;
  is_head: boolean;
  is_remote: boolean;
  upstream: string | null;
  tip_oid: string;
}

export interface FileStatus {
  path: string;
  status: string;
  staged: boolean;
}

export interface DiffLine {
  origin: string;
  content: string;
  old_lineno: number | null;
  new_lineno: number | null;
  /** Last line of the file, without a trailing newline. */
  no_newline: boolean;
}

export interface DiffHunk {
  header: string;
  old_start: number;
  new_start: number;
  lines: DiffLine[];
}

export interface FileDiff {
  path: string;
  status: string;
  binary: boolean;
  /** Not valid UTF-8: can be shown, but not staged line by line. */
  lossy: boolean;
  hunks: DiffHunk[];
}

export interface RemoteInfo {
  name: string;
  url: string;
}

export interface StashInfo {
  index: number;
  message: string;
  oid: string;
}

export interface TagInfo {
  name: string;
  oid: string;
  message: string | null;
}

export interface RepoSummary {
  path: string;
  head_branch: string | null;
  head_oid: string | null;
  is_bare: boolean;
}

export interface RecentRepo {
  path: string;
  name: string;
  lastOpened: number;
  pinned: boolean;
  categoryId?: string | null;
  /** Last known state; the launchpad checks it again. */
  hasLocalChanges?: boolean;
}

export interface RepoCategory {
  id: string;
  name: string;
  color: string;
  /** id of a GitHubAccount from Settings > GitHub Accounts, or null */
  accountId: string | null;
}

export interface BranchAheadBehind {
  name: string;
  upstream: string;
  ahead: number;
  behind: number;
}

export interface Auth {
  username: string;
  token: string;
}

export interface RepoState {
  operation: "none" | "merge" | "rebase" | "cherry-pick" | "revert" | "bisect" | "am";
  step: number | null;
  total: number | null;
  conflicts: number;
  message: string | null;
  remotes_with_secret: string[];
}

export interface ConflictFile {
  path: string;
  content: string | null;
  has_ours: boolean;
  has_theirs: boolean;
}

export interface ReflogEntry {
  index: number;
  oid: string;
  short_oid: string;
  message: string;
  timestamp: number;
}

export interface RebaseCommit {
  oid: string;
  short_oid: string;
  message: string;
  author_name: string;
}

export type RebaseAction = "pick" | "squash" | "fixup" | "drop";

export interface RebaseStep {
  oid: string;
  action: RebaseAction;
  message: string | null;
}

export interface Comparison {
  ahead: CommitInfo[];
  behind: CommitInfo[];
  ahead_count: number;
  behind_count: number;
  files: FileStatus[];
}

export interface BlameLine {
  oid: string;
  author: string;
  timestamp: number;
  summary: string;
  line: number;
  content: string;
}
