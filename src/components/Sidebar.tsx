import { useState, useEffect, useMemo } from "react";
import {
  GitBranch, Tag, Package, Cloud, ChevronDown,
  ChevronRight, Plus, Trash2, Check, Circle,
  GitMerge, Edit2, X, RefreshCw, Link, Upload, Download, Shuffle, GitCompare, Copy, ArrowDownToLine, Unlink
} from "lucide-react";
import type { BranchInfo, RepoSummary, TagInfo, StashInfo, RemoteInfo, BranchAheadBehind } from "../types";
import * as api from "../api";
import { useToast } from "../toast";
import { resolveAuth } from "../github-accounts";
import { useDialogs } from "../dialogs";
import { useGitAction } from "../useGitAction";
import { useContextMenu, type MenuEntry } from "./ContextMenu";
import type { AppSettings } from "../settings";
import { describePullTooltip } from "../pullTooltip";

interface Props {
  branches: BranchInfo[];
  tags: TagInfo[];
  repoPath: string;
  onRefresh: () => void;
  repoSummary: RepoSummary | null;
  /** Changes on every refresh, to reload what the sidebar fetches itself. */
  refreshKey: number;
  categoryAccountId?: string | null;
  settings: AppSettings;
  onPull: () => void;
  onPullMenu: (e: React.MouseEvent) => void;
  pulling: boolean;
  onCompare: (base: string, head: string) => void;
}
export default function Sidebar({
  branches, tags, repoPath, onRefresh, repoSummary, refreshKey, categoryAccountId, settings,
  onPull, onPullMenu, pulling, onCompare,
}: Props) {
  const [localOpen, setLocalOpen] = useState(true);
  const [tagsOpen, setTagsOpen] = useState(false);
  const [stashOpen, setStashOpen] = useState(false);
  const [showNewBranch, setShowNewBranch] = useState(false);
  const [newBranchName, setNewBranchName] = useState("");
  const [newBranchBasedOn, setNewBranchBasedOn] = useState("");
  const [renamingBranch, setRenamingBranch] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [stashes, setStashes] = useState<StashInfo[]>([]);
  const [newTagName, setNewTagName] = useState("");
  const [showNewTag, setShowNewTag] = useState(false);
  const [remoteOpen, setRemoteOpen] = useState(true);
  const [remotes, setRemotes] = useState<RemoteInfo[]>([]);
  const [showAddRemote, setShowAddRemote] = useState(false);
  const [newRemoteName, setNewRemoteName] = useState("");
  const [newRemoteUrl, setNewRemoteUrl] = useState("");
  const [fetchingRemote, setFetchingRemote] = useState<string | null>(null);
  const [fetchingAll, setFetchingAll] = useState(false);
  const [pushingBranch, setPushingBranch] = useState<string | null>(null);
  const [aheadBehind, setAheadBehind] = useState<Map<string, { ahead: number; behind: number }>>(new Map());
  const [pushingTag, setPushingTag] = useState<string | null>(null);
  const [deletingRemoteBranch, setDeletingRemoteBranch] = useState<string | null>(null);
  const [checkoutPending, setCheckoutPending] = useState<string | null>(null);
  const toast = useToast();
  const { confirm, prompt } = useDialogs();
  const run = useGitAction(repoPath, onRefresh);
  const auth = (remote = "origin") => resolveAuth(repoPath, categoryAccountId, remote);

  const loadRemotes = () => {
    api.getRemotes(repoPath).then(setRemotes).catch(() => setRemotes([]));
  };

  const loadAheadBehind = () => {
    api.getBranchesAheadBehind(repoPath).then((data) => {
      const m = new Map<string, { ahead: number; behind: number }>();
      data.forEach((ab: BranchAheadBehind) => m.set(ab.name, { ahead: ab.ahead, behind: ab.behind }));
      setAheadBehind(m);
    }).catch(() => {});
  };

  const localBranches = branches.filter((b) => !b.is_remote);
  const remoteBranches = branches.filter((b) => b.is_remote);

  const headBranchName = repoSummary?.head_branch ?? null;
  // Prefer summary (true HEAD symref); avoid localBranches.find(is_head) alone - multiple
  // branches can share HEAD's commit and the first match was often wrong (e.g. main).
  const currentLocalBranchName =
    headBranchName && !headBranchName.startsWith("HEAD detached")
      ? headBranchName
      : localBranches.find((b) => b.is_head)?.name ?? "";

  const sortedLocalBranches = useMemo(
    () =>
      [...localBranches].sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
      ),
    [localBranches],
  );

  const sortedRemoteBranches = useMemo(
    () =>
      [...remoteBranches].sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
      ),
    [remoteBranches],
  );

  /** Remotes shown in branch picker: drop symbolic refs like origin/HEAD and branches already present as locals. */
  const remotesForBranchPicker = useMemo(() => {
    const localNames = new Set(localBranches.map((b) => b.name));
    return sortedRemoteBranches.filter((r) => {
      if (r.name.endsWith("/HEAD")) return false;
      const i = r.name.indexOf("/");
      if (i === -1) return true;
      const tail = r.name.slice(i + 1);
      if (localNames.has(tail)) return false;
      return true;
    });
  }, [sortedRemoteBranches, localBranches]);

  const allBranchesForBase = useMemo(
    () => [...sortedLocalBranches, ...remotesForBranchPicker],
    [sortedLocalBranches, remotesForBranchPicker],
  );

  const hasBranchChoices =
    sortedLocalBranches.length + remotesForBranchPicker.length > 0;

  const handleBranchSelect = async (value: string) => {
    if (!value || checkoutPending) return;
    if (value === currentLocalBranchName) return;
    const isRemote = remoteBranches.some((r) => r.name === value);
    setCheckoutPending(value);
    await run(() => (isRemote ? api.checkoutRemoteBranch(repoPath, value) : api.checkoutBranch(repoPath, value)));
    setCheckoutPending(null);
  };

  useEffect(() => {
    if (!repoPath) return;
    api.getStashes(repoPath).then(setStashes).catch(() => setStashes([]));
    loadRemotes();
    loadAheadBehind();
  }, [repoPath, refreshKey]);

  const submitNewBranch = async () => {
    const name = newBranchName.trim();
    if (!name) return;
    if (!allBranchesForBase.length) {
      toast.error("Fetch the repository to load branches first.", 0);
      return;
    }
    const base = allBranchesForBase.find((b) => b.name === newBranchBasedOn);
    const ok = await run(async () => {
      await api.createBranch(repoPath, name, base?.tip_oid);
      await api.checkoutBranch(repoPath, name);
    });
    if (ok) {
      setNewBranchName("");
      setShowNewBranch(false);
    }
  };

  // ── Local branches ──────────────────────────────────────────────────────────

  const deleteBranch = async (name: string) => {
    let unique = 0;
    try { unique = await api.branchUniqueCommits(repoPath, name); }
    catch (e) { toast.error(String(e), 0); return; }
    const ok = await confirm({
      title: "Delete branch",
      message: unique > 0
        ? `"${name}" has ${unique} commit${unique === 1 ? "" : "s"} that exist on no other branch, remote or tag. Delete it anyway? You can only get them back through the reflog.`
        : `Delete "${name}"? All its commits also exist on another branch, remote or tag.`,
      confirmLabel: unique > 0 ? "Delete and lose commits" : "Delete",
      danger: true,
    });
    if (ok) await run(() => api.deleteBranch(repoPath, name, unique > 0), `Branch "${name}" deleted`);
  };

  const startRename = (name: string) => {
    setRenamingBranch(name);
    setRenameValue(name);
  };

  const commitRename = async () => {
    const [from, to] = [renamingBranch, renameValue.trim()];
    setRenamingBranch(null);
    if (from && to && to !== from) await run(() => api.renameBranch(repoPath, from, to));
  };

  const pushBranch = async (name: string, force = false) => {
    if (force && !await confirm({
      title: "Force-push", danger: true, confirmLabel: "Force-push",
      message: `Overwrite "${name}" on origin with your version? Git refuses if someone else pushed since your last fetch (--force-with-lease).`,
    })) return;
    setPushingBranch(name);
    await run(async () => api.pushBranch(repoPath, "origin", name, force, await auth()), `Pushed ${name}`);
    setPushingBranch(null);
  };

  const rebaseOnto = async (name: string) => {
    if (await confirm({
      title: "Rebase", confirmLabel: "Rebase",
      message: `Move the commits of "${currentLocalBranchName}" on top of "${name}"? This rewrites them.`,
    })) await run(() => api.rebaseBranch(repoPath, name), `Rebased onto ${name}`);
  };

  const squashMerge = async (name: string) => {
    if (await confirm({
      title: "Squash-merge", confirmLabel: "Squash-merge",
      message: `Combine all changes of "${name}" into the current branch? They will be staged, but not committed.`,
    })) await run(() => api.squashMerge(repoPath, name), "Changes are staged, commit when ready");
  };

  const chooseUpstream = async (b: BranchInfo) => {
    const candidates = sortedRemoteBranches.filter((r) => !r.name.endsWith("/HEAD"));
    if (candidates.length === 0) { toast.info("There are no remote branches yet. Fetch or push first."); return; }
    const guess = candidates.find((r) => r.name.slice(r.name.indexOf("/") + 1) === b.name);
    const v = await prompt({
      title: `Upstream of ${b.name}`, confirmLabel: "Set upstream",
      message: "The upstream is what this branch pulls from and is compared with.",
      fields: [{
        key: "upstream", label: "Remote branch", value: b.upstream ?? guess?.name,
        options: candidates.map((r) => ({ value: r.name, label: r.name })),
      }],
    });
    if (v) await run(() => api.setUpstream(repoPath, b.name, v.upstream), `${b.name} now tracks ${v.upstream}`);
  };

  const copyText = (text: string) => void navigator.clipboard.writeText(text).then(() => toast.success("Copied"), (e) => toast.error(String(e)));

  const openBranchMenu = useContextMenu((name: string) => {
    const b = localBranches.find((x) => x.name === name);
    return b ? { title: b.name, items: branchMenuItems(b) } : null;
  });
  const branchMenuItems = (b: BranchInfo): MenuEntry[] => [
    !b.is_head && { label: "Checkout", icon: <Check size={13} />, onClick: () => void handleBranchSelect(b.name) },
    { label: "Push", icon: <Upload size={13} />, onClick: () => void pushBranch(b.name) },
    { label: "Force-push…", icon: <Upload size={13} />, danger: true, onClick: () => void pushBranch(b.name, true) },
    { label: "Set upstream…", icon: <Link size={13} />, hint: b.upstream ?? "none", onClick: () => void chooseUpstream(b) },
    b.upstream && { label: "Remove upstream", icon: <Unlink size={13} />, onClick: () => void run(() => api.setUpstream(repoPath, b.name, null), `${b.name} no longer tracks a remote branch`) },
    "separator",
    !b.is_head && { label: "Merge into current", icon: <GitMerge size={13} />, onClick: () => void run(() => api.mergeBranch(repoPath, b.name), `Merged ${b.name}`) },
    !b.is_head && { label: "Squash-merge into current…", icon: <GitMerge size={13} />, onClick: () => void squashMerge(b.name) },
    !b.is_head && { label: "Rebase current onto this…", icon: <Shuffle size={13} />, onClick: () => void rebaseOnto(b.name) },
    !b.is_head && { label: "Compare with current", icon: <GitCompare size={13} />, onClick: () => onCompare(currentLocalBranchName || "HEAD", b.name) },
    b.is_head && b.upstream && { label: "Compare with upstream", icon: <GitCompare size={13} />, onClick: () => onCompare(b.upstream!, b.name) },
    "separator",
    { label: "Rename", icon: <Edit2 size={13} />, onClick: () => startRename(b.name) },
    { label: "Copy name", icon: <Copy size={13} />, onClick: () => copyText(b.name) },
    !b.is_head && { label: "Delete…", icon: <Trash2 size={13} />, danger: true, onClick: () => void deleteBranch(b.name) },
  ];

  // ── Remotes ─────────────────────────────────────────────────────────────────

  const fetchOne = async (name: string) =>
    api.fetchRemote(repoPath, name, settings.fetchPrune, await auth(name));

  const fetchAll = async () => {
    setFetchingAll(true);
    await run(async () => {
      // Each remote can belong to another account, and one failing must not stop the rest.
      const failed: string[] = [];
      for (const r of remotes) await fetchOne(r.name).catch((e) => failed.push(`${r.name}: ${e}`));
      if (failed.length) throw failed.join("\n");
    });
    setFetchingAll(false);
  };

  const submitNewRemote = async () => {
    const [name, url] = [newRemoteName.trim(), newRemoteUrl.trim()];
    if (name && url && await run(() => api.addRemote(repoPath, name, url))) {
      setNewRemoteName(""); setNewRemoteUrl(""); setShowAddRemote(false);
    }
  };

  const removeRemote = async (name: string) => {
    if (await confirm({ title: "Remove remote", message: `Remove the remote "${name}" from this repository? Nothing is deleted on the server.`, confirmLabel: "Remove", danger: true })) {
      await run(() => api.removeRemote(repoPath, name));
    }
  };

  const deleteRemoteBranch = async (fullName: string) => {
    // fullName is "origin/feature" - split into remote + branch
    const slash = fullName.indexOf("/");
    if (slash === -1) return;
    const [remote, branch] = [fullName.slice(0, slash), fullName.slice(slash + 1)];
    if (!await confirm({ title: "Delete remote branch", message: `Delete "${branch}" on ${remote}, for everyone? This cannot be undone here.`, confirmLabel: "Delete", danger: true })) return;
    setDeletingRemoteBranch(fullName);
    await run(async () => api.deleteRemoteBranch(repoPath, remote, branch, await auth(remote)), `Deleted ${fullName}`);
    setDeletingRemoteBranch(null);
  };

  const openRemoteBranchMenu = useContextMenu((name: string) => {
    const b = remoteBranches.find((x) => x.name === name);
    return b ? { title: b.name, items: remoteBranchMenuItems(b) } : null;
  });
  const remoteBranchMenuItems = (b: BranchInfo): MenuEntry[] => [
    { label: "Checkout as local branch", icon: <ArrowDownToLine size={13} />, onClick: () => void handleBranchSelect(b.name) },
    { label: "Merge into current", icon: <GitMerge size={13} />, onClick: () => void run(() => api.mergeBranch(repoPath, b.name), `Merged ${b.name}`) },
    { label: "Rebase current onto this…", icon: <Shuffle size={13} />, onClick: () => void rebaseOnto(b.name) },
    { label: "Compare with current", icon: <GitCompare size={13} />, onClick: () => onCompare(currentLocalBranchName || "HEAD", b.name) },
    "separator",
    { label: "Copy name", icon: <Copy size={13} />, onClick: () => copyText(b.name) },
    { label: "Delete on remote…", icon: <Trash2 size={13} />, danger: true, onClick: () => void deleteRemoteBranch(b.name) },
  ];

  // ── Tags ────────────────────────────────────────────────────────────────────

  const pushTag = async (name: string | null) => {
    setPushingTag(name);
    await run(async () => api.pushTags(repoPath, name, "origin", await auth()), name ? `Pushed tag ${name}` : "Pushed all tags");
    setPushingTag(null);
  };

  const submitNewTag = async () => {
    const name = newTagName.trim();
    if (!name) return;
    const ok = await run(async () => {
      const { head_oid } = await api.getRepoSummary(repoPath);
      if (!head_oid) throw "There is no commit to tag yet.";
      await api.createTag(repoPath, name, head_oid);
    });
    if (ok) { setNewTagName(""); setShowNewTag(false); }
  };

  const deleteTag = async (name: string) => {
    if (await confirm({ title: "Delete tag", message: `Delete the local tag "${name}"?`, confirmLabel: "Delete", danger: true })) {
      await run(() => api.deleteTag(repoPath, name));
    }
  };

  const openTagMenu = useContextMenu((name: string) => {
    const t = tags.find((x) => x.name === name);
    return t ? { title: t.name, items: tagMenuItems(t) } : null;
  });
  const tagMenuItems = (t: TagInfo): MenuEntry[] => [
    { label: "Push to origin", icon: <Upload size={13} />, onClick: () => void pushTag(t.name) },
    { label: "Compare with current", icon: <GitCompare size={13} />, onClick: () => onCompare(t.oid, "HEAD") },
    { label: "Copy name", icon: <Copy size={13} />, onClick: () => copyText(t.name) },
    "separator",
    { label: "Delete…", icon: <Trash2 size={13} />, danger: true, onClick: () => void deleteTag(t.name) },
  ];

  // ── Stashes ─────────────────────────────────────────────────────────────────

  const stashApply = (index: number) => void run(() => api.stashApply(repoPath, index), "Stash applied");
  const stashPop = (index: number) => void run(() => api.stashPop(repoPath, index), "Stash applied and removed");
  const stashDrop = async (s: StashInfo) => {
    if (await confirm({ title: "Drop stash", message: `Delete the stash "${s.message}"? Its changes are lost.`, confirmLabel: "Drop", danger: true })) {
      await run(() => api.stashDrop(repoPath, s.index));
    }
  };

  const openStashMenu = useContextMenu((oid: string) => {
    // By oid: the index shifts when another stash is added or removed.
    const s = stashes.find((x) => x.oid === oid);
    return s ? { title: s.message, items: stashMenuItems(s) } : null;
  });
  const stashMenuItems = (s: StashInfo): MenuEntry[] => [
    { label: "Apply", hint: "keep stash", icon: <Download size={13} />, onClick: () => stashApply(s.index) },
    { label: "Pop", hint: "remove stash", icon: <Check size={13} />, onClick: () => stashPop(s.index) },
    "separator",
    { label: "Drop…", icon: <Trash2 size={13} />, danger: true, onClick: () => void stashDrop(s) },
  ];

  return (
    <div className="sidebar">
      <div className="sidebar-section">
        <div className="section-header">
          <span className="section-title">Repository</span>
          <button
            className={`icon-btn${pulling ? " spin-btn" : ""}`}
            title={`${describePullTooltip(repoSummary?.head_branch ?? null, branches)}\nRight-click for more options`}
            onClick={onPull}
            onContextMenu={onPullMenu}
          >
            <Download size={12} className={pulling ? "spin" : ""} />
          </button>
        </div>
        <div className="repo-info repo-branch-toolbar">
          <div className="branch-select-row">
            <GitBranch size={14} className="branch-select-icon" aria-hidden />
            <select
              className="branch-select"
              aria-label="Current branch"
              value={currentLocalBranchName}
              disabled={!!checkoutPending || !hasBranchChoices}
              onChange={(e) => {
                const v = e.target.value;
                if (v) void handleBranchSelect(v);
              }}
            >
              {!currentLocalBranchName && hasBranchChoices && (
                <option value="" disabled>
                  Detached HEAD - select branch
                </option>
              )}
              {!hasBranchChoices && (
                <option value="">(no branches - fetch remotes)</option>
              )}
              {sortedLocalBranches.length > 0 && (
                <optgroup label="Local">
                  {sortedLocalBranches.map((b) => (
                    <option key={`local:${b.name}`} value={b.name}>
                      {b.name}
                    </option>
                  ))}
                </optgroup>
              )}
              {remotesForBranchPicker.length > 0 && (
                <optgroup label="Remote">
                  {remotesForBranchPicker.map((b) => (
                    <option key={`remote:${b.name}`} value={b.name}>
                      {b.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
            <button
              type="button"
              className="icon-btn branch-add-btn"
              title="New branch…"
              onClick={() => {
                if (showNewBranch) {
                  setShowNewBranch(false);
                  return;
                }
                setNewBranchBasedOn(
                  currentLocalBranchName ||
                    sortedLocalBranches[0]?.name ||
                    remotesForBranchPicker[0]?.name ||
                    "",
                );
                setShowNewBranch(true);
              }}
            >
              <Plus size={14} />
            </button>
          </div>
          {showNewBranch && (
            <div className="new-branch-panel">
              <input
                className="new-branch-panel-input"
                autoFocus
                value={newBranchName}
                onChange={(e) => setNewBranchName(e.target.value)}
                placeholder="Name of new branch…"
                onKeyDown={(e) => {
                  if (e.key === "Enter") void submitNewBranch();
                  if (e.key === "Escape") {
                    setShowNewBranch(false);
                    setNewBranchName("");
                  }
                }}
              />
              <label className="new-branch-panel-label">
                Based on
                <select
                  className="branch-select branch-select-inline"
                  value={
                    allBranchesForBase.some((b) => b.name === newBranchBasedOn)
                      ? newBranchBasedOn
                      : allBranchesForBase[0]?.name ?? ""
                  }
                  onChange={(e) => setNewBranchBasedOn(e.target.value)}
                >
                  {sortedLocalBranches.length > 0 && (
                    <optgroup label="Local">
                      {sortedLocalBranches.map((b) => (
                        <option key={`nb:local:${b.name}`} value={b.name}>
                          {b.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {remotesForBranchPicker.length > 0 && (
                    <optgroup label="Remote">
                      {remotesForBranchPicker.map((b) => (
                        <option key={`nb:remote:${b.name}`} value={b.name}>
                          {b.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </label>
              <div className="new-branch-panel-actions">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setShowNewBranch(false);
                    setNewBranchName("");
                  }}
                >
                  Cancel
                </button>
                <button type="button" className="btn-primary" onClick={() => void submitNewBranch()}>
                  Create branch
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Local Branches */}
      <div className="sidebar-section">
        <div
          className="section-header clickable"
          onClick={() => setLocalOpen(!localOpen)}
        >
          {localOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <GitBranch size={12} />
          <span className="section-title">Local Branches</span>
          <span className="badge">{localBranches.length}</span>
        </div>

        {localOpen && localBranches.map((b) => (
          <div
            key={b.name}
            className={`branch-item ${b.is_head ? "active" : ""}${checkoutPending === b.name ? " branch-item-checkout-pending" : ""}`}
            onContextMenu={(e) => openBranchMenu(e, b.name)}
            onDoubleClick={() => void handleBranchSelect(b.name)}
          >
            {renamingBranch === b.name ? (
              <div className="new-branch-form" style={{ flex: 1 }}>
                <input
                  autoFocus
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitRename();
                    if (e.key === "Escape") setRenamingBranch(null);
                  }}
                  onBlur={commitRename}
                />
                <button onClick={commitRename}><Check size={12} /></button>
              </div>
            ) : (
              <>
                <span className="branch-item-label">
                  {b.is_head && <span className="head-indicator"><Circle size={7} fill="currentColor" /></span>}
                  <span className="branch-name">{b.name}</span>
                  {checkoutPending === b.name && (
                    <RefreshCw size={11} className="branch-checkout-spinner spin" aria-hidden />
                  )}
                  {(() => { const ab = aheadBehind.get(b.name); return ab && (ab.ahead > 0 || ab.behind > 0) ? (
                    <span className="branch-ab">
                      {ab.ahead > 0 && <span title={`${ab.ahead} commit(s) ahead`}>↑{ab.ahead}</span>}
                      {ab.behind > 0 && <span title={`${ab.behind} commit(s) behind`}>↓{ab.behind}</span>}
                    </span>
                  ) : null; })()}
                </span>
                <button
                  className={`icon-btn${pushingBranch === b.name ? " spin-btn" : ""}`}
                  onClick={() => void pushBranch(b.name)}
                  title={`Push ${b.name}`}
                >
                  <Upload size={10} className={pushingBranch === b.name ? "spin" : ""} />
                </button>
              </>
            )}
          </div>
        ))}
      </div>

      {/* Remotes */}
      <div className="sidebar-section">
        <div
          className="section-header clickable"
          onClick={() => setRemoteOpen(!remoteOpen)}
        >
          {remoteOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <Cloud size={12} />
          <span className="section-title">Remotes</span>
          <span className="badge">{remotes.length}</span>
          <button
            className={`icon-btn${fetchingAll ? " spin-btn" : ""}`}
            title="Fetch all remotes"
            onClick={(e) => { e.stopPropagation(); void fetchAll(); }}
          >
            <RefreshCw size={11} className={fetchingAll ? "spin" : ""} />
          </button>
          <button
            className="icon-btn"
            title="Add remote"
            onClick={(e) => { e.stopPropagation(); setShowAddRemote((v) => !v); setRemoteOpen(true); }}
          >
            <Plus size={12} />
          </button>
        </div>

        {showAddRemote && (
          <div className="new-branch-form" style={{ flexDirection: "column", gap: 4, padding: "6px 8px" }}>
            <input
              autoFocus
              value={newRemoteName}
              onChange={(e) => setNewRemoteName(e.target.value)}
              placeholder="remote name (e.g. origin)"
              style={{ width: "100%" }}
            />
            <div style={{ display: "flex", gap: 4 }}>
              <input
                value={newRemoteUrl}
                onChange={(e) => setNewRemoteUrl(e.target.value)}
                placeholder="URL"
                style={{ flex: 1 }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void submitNewRemote();
                  if (e.key === "Escape") { setShowAddRemote(false); setNewRemoteName(""); setNewRemoteUrl(""); }
                }}
              />
              <button onClick={() => void submitNewRemote()}><Check size={12} /></button>
            </div>
          </div>
        )}

        {remoteOpen && remotes.map((r) => (
          <div key={r.name} className="branch-item remote">
            <Link size={10} style={{ opacity: 0.6, flexShrink: 0 }} />
            <span className="branch-name" title={r.url.replace(/\/\/[^/@]*@/, "//")} style={{ flex: 1 }}>{r.name}</span>
            <button
              className={`icon-btn${fetchingRemote === r.name ? " spin-btn" : ""}`}
              title={`Fetch ${r.name}`}
              onClick={async () => {
                setFetchingRemote(r.name);
                await run(() => fetchOne(r.name));
                setFetchingRemote(null);
              }}
            >
              <RefreshCw size={10} className={fetchingRemote === r.name ? "spin" : ""} />
            </button>
            <button
              className="icon-btn danger"
              title={`Remove remote ${r.name}`}
              onClick={() => void removeRemote(r.name)}
            >
              <Trash2 size={10} />
            </button>
          </div>
        ))}

        {/* Remote Branches (collapsed under Remotes) */}
        {remoteOpen && remotesForBranchPicker.length > 0 && (
          <div style={{ borderTop: "1px solid var(--border)", marginTop: 4, paddingTop: 4 }}>
            {remotesForBranchPicker.map((b) => (
              <div key={b.name} className="branch-item remote" style={{ paddingLeft: 20 }} onContextMenu={(e) => openRemoteBranchMenu(e, b.name)}>
                <GitBranch size={10} style={{ opacity: 0.5, flexShrink: 0 }} />
                <span className="branch-name" style={{ flex: 1 }}>{b.name}</span>
                <button
                  className="icon-btn"
                  title={`Create a local branch tracking ${b.name}`}
                  onClick={() => void handleBranchSelect(b.name)}
                >
                  <GitBranch size={10} />
                </button>
                <button
                  className={`icon-btn danger${deletingRemoteBranch === b.name ? " spin-btn" : ""}`}
                  title={`Delete remote branch ${b.name}`}
                  onClick={() => void deleteRemoteBranch(b.name)}
                >
                  <Trash2 size={10} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Tags */}
      <div className="sidebar-section">
        <div
          className="section-header clickable"
          onClick={() => setTagsOpen(!tagsOpen)}
        >
          {tagsOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <Tag size={12} />
          <span className="section-title">Tags</span>
          <span className="badge">{tags.length}</span>
          <button
            className="icon-btn"
            onClick={(e) => { e.stopPropagation(); void pushTag(null); }}
            title="Push all tags to origin"
          >
            <Upload size={11} />
          </button>
          <button
            className="icon-btn"
            onClick={(e) => { e.stopPropagation(); setShowNewTag((v) => !v); setTagsOpen(true); }}
            title="Create tag on HEAD"
          >
            <Plus size={12} />
          </button>
        </div>
        {showNewTag && (
          <div className="new-branch-form">
            <input
              autoFocus
              value={newTagName}
              onChange={(e) => setNewTagName(e.target.value)}
              placeholder="tag-name"
              onKeyDown={(e) => {
                if (e.key === "Enter") void submitNewTag();
                if (e.key === "Escape") { setShowNewTag(false); setNewTagName(""); }
              }}
            />
            <button onClick={() => void submitNewTag()}><Check size={12} /></button>
          </div>
        )}
        {tagsOpen && tags.map((t) => (
          <div key={t.name} className="branch-item" onContextMenu={(e) => openTagMenu(e, t.name)}>
            <Tag size={10} style={{ opacity: 0.6, flexShrink: 0 }} />
            <span className="branch-name" style={{ flex: 1 }}>{t.name}</span>
            <button
              className={`icon-btn${pushingTag === t.name ? " spin-btn" : ""}`}
              title={`Push tag ${t.name} to origin`}
              onClick={() => void pushTag(t.name)}
            >
              <Upload size={10} className={pushingTag === t.name ? "spin" : ""} />
            </button>
            <button
              className="icon-btn danger"
              title="Delete tag"
              onClick={() => void deleteTag(t.name)}
            >
              <Trash2 size={10} />
            </button>
          </div>
        ))}
      </div>

      {/* Stashes */}
      <div className="sidebar-section">
        <div
          className="section-header clickable"
          onClick={() => setStashOpen(!stashOpen)}
        >
          {stashOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <Package size={12} />
          <span className="section-title">Stashes</span>
          <span className="badge">{stashes.length}</span>
        </div>
        {stashOpen && stashes.map((s) => (
          <div key={s.index} className="branch-item" onContextMenu={(e) => openStashMenu(e, s.oid)}>
            <span className="branch-name" style={{ flex: 1 }}>{s.message}</span>
            <button
              className="icon-btn"
              title="Apply stash (keep in stash list)"
              onClick={() => stashApply(s.index)}
            >
              <Download size={10} />
            </button>
            <button
              className="icon-btn"
              title="Pop stash (apply & remove)"
              onClick={() => stashPop(s.index)}
            >
              <Check size={10} />
            </button>
            <button
              className="icon-btn danger"
              title="Drop stash"
              onClick={() => void stashDrop(s)}
            >
              <X size={10} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
