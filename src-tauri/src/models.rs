use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct CommitInfo {
    pub oid: String,
    pub short_oid: String,
    pub message: String,
    pub author_name: String,
    pub author_email: String,
    pub timestamp: i64,
    pub parents: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct BranchInfo {
    pub name: String,
    pub is_head: bool,
    pub is_remote: bool,
    pub upstream: Option<String>,
    pub tip_oid: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct FileStatus {
    pub path: String,
    pub status: String,
    pub staged: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct DiffHunk {
    pub header: String,
    pub old_start: u32,
    pub new_start: u32,
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct DiffLine {
    pub origin: char,
    pub content: String,
    pub old_lineno: Option<u32>,
    pub new_lineno: Option<u32>,
    /// The line is the last one of its file and has no trailing newline.
    #[serde(default)]
    pub no_newline: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct FileDiff {
    pub path: String,
    pub status: String,
    pub binary: bool,
    /// Content was not valid UTF-8, so it must not be used to build a patch.
    pub lossy: bool,
    pub hunks: Vec<DiffHunk>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct RemoteInfo {
    pub name: String,
    pub url: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct StashInfo {
    pub index: usize,
    pub message: String,
    pub oid: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct TagInfo {
    pub name: String,
    pub oid: String,
    pub message: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct RepoSummary {
    pub path: String,
    pub head_branch: Option<String>,
    pub head_oid: Option<String>,
    pub is_bare: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct BranchAheadBehind {
    pub name: String,
    pub upstream: String,
    pub ahead: u32,
    pub behind: u32,
}

/// An unfinished merge / rebase / cherry-pick / revert, if any.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct RepoState {
    /// "none", "merge", "rebase", "cherry-pick", "revert", "bisect" or "am"
    pub operation: String,
    pub step: Option<u32>,
    pub total: Option<u32>,
    pub conflicts: usize,
    /// Commit message git prepared for this operation.
    pub message: Option<String>,
    /// Remotes whose URL in .git/config contains a password or token.
    pub remotes_with_secret: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ConflictFile {
    pub path: String,
    /// Working tree content including conflict markers; `None` when binary or missing.
    pub content: Option<String>,
    pub has_ours: bool,
    pub has_theirs: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ReflogEntry {
    pub index: usize,
    pub oid: String,
    pub short_oid: String,
    pub message: String,
    pub timestamp: i64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct RebaseCommit {
    pub oid: String,
    pub short_oid: String,
    pub message: String,
    pub author_name: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct RebaseStep {
    pub oid: String,
    /// "pick", "squash", "fixup" or "drop"
    pub action: String,
    /// New message for a picked commit (applied after its squashes/fixups).
    pub message: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Comparison {
    pub ahead: Vec<CommitInfo>,
    pub behind: Vec<CommitInfo>,
    pub ahead_count: usize,
    pub behind_count: usize,
    pub files: Vec<FileStatus>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct BlameLine {
    pub oid: String,
    pub author: String,
    pub timestamp: i64,
    pub summary: String,
    pub line: u32,
    pub content: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct RepoIndicators {
    pub dirty: bool,
    pub behind: u32,
}
