import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import {
  AlertTriangle, Check, ChevronDown, Code, Copy, Edit3, EyeOff, FileDown, FileText, FolderOpen, History, Minus,
  Package, Plus, RotateCcw, ShieldOff, Sparkles, Trash2, Undo2, Upload, UserSearch,
} from "lucide-react";
import { save } from "@tauri-apps/plugin-dialog";
import type { FileStatus, RepoState } from "../types";
import type { AppSettings } from "../settings";
import * as api from "../api";
import { generateCommitMessage } from "../ai";
import { resolveAuth } from "../github-accounts";
import { useToast } from "../toast";
import { useDialogs } from "../dialogs";
import { useGitAction } from "../useGitAction";
import { useContextMenu, type MenuEntry } from "./ContextMenu";
import { sideLabels } from "../conflicts";
import { escapePattern, ignoreOptions } from "../gitignore";
import { suggestCommitTitle, formatCommitMessage, fileBaseName } from "../commitMessage";

interface Props {
  repoPath: string;
  status: FileStatus[];
  repoState: RepoState | null;
  onRefresh: () => void;
  categoryAccountId?: string | null;
  selectedFile?: string | null;
  selectedStaged?: boolean;
  onSelectFile?: (path: string, staged: boolean) => void;
  onOpenFileHistory: (path: string) => void;
  onOpenBlame: (path: string) => void;
  width?: number;
  settings: AppSettings;
}

const fileKey = (f: { path: string; staged: boolean }) => `${f.staged ? "s" : "u"}:${f.path}`;
const NO_IDENTITY = /user\.(name|email)|tell me who you are|useConfigOnly/i;

export default function WorkingDirectory({
  repoPath, status, repoState, onRefresh, categoryAccountId, selectedFile, selectedStaged, onSelectFile,
  onOpenFileHistory, onOpenBlame, width, settings,
}: Props) {
  const [commitTitle, setCommitTitle] = useState("");
  const [commitDescription, setCommitDescription] = useState("");
  const commitTitleEdited = useRef(false);
  const lastAutoTitle = useRef("");
  const [committing, setCommitting] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [amend, setAmend] = useState(false);
  const [stashMsg, setStashMsg] = useState("");
  const [pushing, setPushing] = useState(false);
  /** Files selected with Ctrl/Shift+click, always within one of the two lists. */
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const anchor = useRef<string | null>(null);
  const toast = useToast();
  const { confirm, prompt } = useDialogs();
  const run = useGitAction(repoPath, onRefresh);

  const staged = useMemo(() => status.filter((f) => f.staged), [status]);
  const conflicted = useMemo(() => status.filter((f) => f.status === "conflicted"), [status]);
  const unstaged = useMemo(() => status.filter((f) => !f.staged && f.status !== "conflicted"), [status]);
  const stagedSuggestionKey =
    staged.length === 1 ? `${staged[0].path}:${staged[0].status}` : `count:${staged.length}`;

  // Forget selected files that are gone.
  useEffect(() => {
    const keys = new Set(status.map(fileKey));
    setSelection((prev) => ([...prev].every((k) => keys.has(k)) ? prev : new Set([...prev].filter((k) => keys.has(k)))));
  }, [status]);

  useEffect(() => {
    commitTitleEdited.current = false;
    lastAutoTitle.current = "";
    setCommitTitle("");
    setCommitDescription("");
    setAmend(false);
    setSelection(new Set());
  }, [repoPath]);

  useEffect(() => {
    if (commitTitleEdited.current) return;
    if (staged.length === 1) {
      const suggested = suggestCommitTitle(staged[0]);
      lastAutoTitle.current = suggested;
      setCommitTitle(suggested);
    } else if (lastAutoTitle.current) {
      lastAutoTitle.current = "";
      setCommitTitle("");
    }
  }, [stagedSuggestionKey, staged]);

  /** Fill the form with an existing message, without overwriting what the user typed. */
  const prefillMessage = useCallback((message: string) => {
    if (commitTitleEdited.current) return;
    const [title, ...rest] = message.split("\n");
    commitTitleEdited.current = true;
    lastAutoTitle.current = title;
    setCommitTitle(title);
    setCommitDescription(rest.join("\n").trim());
  }, []);

  // Git already prepared a message for a merge, cherry-pick or revert.
  const preparedMessage = repoState?.message;
  useEffect(() => {
    if (preparedMessage) prefillMessage(preparedMessage);
  }, [preparedMessage, prefillMessage]);

  const toggleAmend = (on: boolean) => {
    setAmend(on);
    if (on) api.getCommitMessage(repoPath, "HEAD").then(prefillMessage, () => {});
    else if (commitTitle === lastAutoTitle.current) resetForm(); // untouched, so take it back
  };

  const resetForm = () => {
    commitTitleEdited.current = false;
    lastAutoTitle.current = "";
    setCommitTitle("");
    setCommitDescription("");
    setAmend(false);
  };

  const stage = (files: FileStatus[]) => run(() => api.stageFiles(repoPath, files.map((f) => f.path)));
  const unstage = (files: FileStatus[]) => run(() => api.unstageFiles(repoPath, files.map((f) => f.path)));

  /** Ask for a name and e-mail address when git has none. */
  const askIdentity = async (): Promise<boolean> => {
    const v = await prompt({
      title: "Who is committing?",
      message: "Git needs a name and e-mail address for your commits.",
      confirmLabel: "Save and commit",
      fields: [
        { key: "name", label: "Name", required: true },
        { key: "email", label: "E-mail address", required: true },
        { key: "scope", label: "Use for", options: [{ value: "global", label: "All repositories" }, { value: "local", label: "Only this repository" }] },
      ],
    });
    if (!v) return false;
    await api.setIdentity(repoPath, v.name, v.email, v.scope === "global");
    return true;
  };

  const canCommit = !!commitTitle.trim() && (staged.length > 0 || amend || repoState?.operation === "merge")
    && conflicted.length === 0 && !committing && !generating;

  const handleCommit = async (opts: { noVerify?: boolean; push?: boolean } = {}) => {
    if (!canCommit) return;
    const message = formatCommitMessage(commitTitle, commitDescription);
    const doCommit = () => api.commitChanges(repoPath, message, { amend, noVerify: opts.noVerify });
    setCommitting(true);
    try {
      try {
        await doCommit();
      } catch (e) {
        if (!NO_IDENTITY.test(String(e))) throw e;
        if (!await askIdentity()) return;
        await doCommit();
      }
      toast.success(amend ? "Commit amended" : "Commit created");
      resetForm();
      onRefresh();
      if (opts.push) await handlePush();
    } catch (e) {
      toast.error(String(e), 0);
      onRefresh(); // a hook may have changed files
    } finally {
      setCommitting(false);
    }
  };

  const handleUndoCommit = async () => {
    const ok = await confirm({
      title: "Undo last commit",
      message: "Take back the last commit? Its changes stay staged. If it was already pushed, you will need a force-push afterwards.",
      confirmLabel: "Undo commit",
    });
    if (!ok) return;
    await run(async () => {
      const message = await api.undoCommit(repoPath);
      if (!commitTitle.trim()) commitTitleEdited.current = false;
      prefillMessage(message);
    }, "Commit undone, changes are staged");
  };

  const handleGenerate = async () => {
    if (staged.length === 0 || generating) return;
    setGenerating(true);
    try {
      const diffs = await api.getDiff(repoPath, { staged: true });
      const { title, description } = await generateCommitMessage(settings, staged, diffs);
      if (!title.trim()) {
        throw new Error("Model returned an empty commit message.");
      }
      commitTitleEdited.current = true;
      lastAutoTitle.current = title;
      setCommitTitle(title);
      setCommitDescription(description);
    } catch (e) {
      toast.error(String(e));
    } finally {
      setGenerating(false);
    }
  };

  const discard = async (files: FileStatus[]) => {
    const untracked = files.filter((f) => f.status === "untracked").length;
    const one = files.length === 1 ? `"${files[0].path}"` : `${files.length} files`;
    const ok = await confirm({
      title: untracked === files.length ? "Delete" : "Discard changes",
      message: untracked === files.length
        ? `Delete ${one}? ${files.length === 1 ? "This file is" : "These files are"} not in git, so this cannot be undone.`
        : `Discard the unstaged changes in ${one}?${untracked ? ` ${untracked} of them are new and will be deleted.` : ""} This cannot be undone.`,
      confirmLabel: untracked === files.length ? "Delete" : "Discard",
      danger: true,
    });
    if (ok) await run(() => api.discardFiles(repoPath, files.map((f) => f.path)));
  };

  const discardAll = async () => {
    const tracked = unstaged.filter((f) => f.status !== "untracked").length;
    if (tracked === 0) return;
    const ok = await confirm({
      title: "Discard all changes",
      message: `Discard the unstaged changes in ${tracked} tracked file(s)? New files are kept. This cannot be undone.`,
      confirmLabel: "Discard all", danger: true,
    });
    if (ok) await run(() => api.discardFiles(repoPath, unstaged.filter((f) => f.status !== "untracked").map((f) => f.path)), "All tracked changes discarded");
  };

  const stash = async (message: string, opts: { stagedOnly?: boolean; paths?: string[] } = {}) =>
    run(
      () => api.stashSave(repoPath, message || "WIP stash", {
        // Explicitly chosen files are always stashed, even when they are new.
        includeUntracked: settings.stashIncludeUntracked || !!opts.paths, ...opts,
      }),
      "Changes stashed",
    );

  const promptStash = async (title: string, opts: { stagedOnly?: boolean; paths?: string[] } = {}) => {
    const v = await prompt({
      title, confirmLabel: "Stash",
      fields: [{ key: "message", label: "Message (optional)", placeholder: "WIP stash" }],
    });
    if (v) await stash(v.message, opts);
  };

  const handlePush = async () => {
    setPushing(true);
    await run(
      async () => api.gitPush(repoPath, await resolveAuth(repoPath, categoryAccountId)),
      (msg) => msg || "Push successful",
    );
    setPushing(false);
  };

  const resolve = (files: FileStatus[], side: "ours" | "theirs") =>
    run(() => api.resolveWithSide(repoPath, files.map((f) => f.path), side), files.length === 1 ? `Resolved ${files[0].path}` : `Resolved ${files.length} files`);

  const markResolved = async (files: FileStatus[]) => {
    const ok = await confirm({
      title: "Mark as resolved",
      message: "Stage the current content as the resolution? Make sure no conflict markers (<<<<<<<) are left.",
      confirmLabel: "Mark resolved",
    });
    if (ok) await stage(files);
  };

  const exportPatch = async (files: FileStatus[], isStaged: boolean) => {
    const dest = await save({
      defaultPath: `${files.length === 1 ? fileBaseName(files[0].path) : "changes"}.patch`,
      filters: [{ name: "Patch", extensions: ["patch", "diff"] }],
    });
    if (dest) await run(() => api.savePatch(repoPath, files.map((f) => f.path), isStaged, dest), "Patch saved");
  };

  const ignore = async (patterns: string[]) => {
    let untrack: string[] = [];
    try {
      const tracked = await api.trackedMatching(repoPath, patterns);
      // A new file that is only staged can be taken out of the index without consequences.
      const onlyStaged = tracked.every((p) =>
        status.some((f) => f.path === p && f.staged && f.status === "added")
        && !status.some((f) => f.path === p && !f.staged && f.status === "deleted"));
      if (tracked.length > 0 && !onlyStaged) {
        const names = tracked.slice(0, 3).join(", ") + (tracked.length > 3 ? ` and ${tracked.length - 3} more` : "");
        const v = await prompt({
          title: "Already tracked by git",
          message: `.gitignore has no effect on files that git already tracks. This rule matches ${tracked.length} of them: ${names}.`,
          confirmLabel: "Add to .gitignore",
          fields: [{
            key: "mode", label: "For these files", options: [
              { value: "untrack", label: "Stop tracking, keep them on my disk" },
              { value: "keep", label: "Keep tracking, only add the rule" },
            ],
          }],
          note: "If you stop tracking a file, it is deleted for others when they pull your commit.",
        });
        if (!v) return;
        if (v.mode === "untrack") untrack = tracked;
      } else untrack = tracked;
    } catch (e) {
      toast.error(String(e), 0);
      return;
    }
    await run(async () => {
      if (untrack.length) await api.untrackFiles(repoPath, untrack);
      return api.addToGitignore(repoPath, patterns);
    }, (added) => {
      if (!added.length) return untrack.length ? "No longer tracked" : "Already in .gitignore";
      return `Added ${added.length === 1 ? added[0] : `${added.length} rules`} to .gitignore`;
    });
  };

  const ignoreCustom = async (path: string) => {
    const v = await prompt({
      title: "Add to .gitignore",
      message: "Use * for any name, ** for any number of folders, / at the start for the root of the repository and / at the end for a folder.",
      confirmLabel: "Add",
      fields: [{ key: "pattern", label: "Pattern", value: `/${escapePattern(path)}`, required: true }],
    });
    if (v) await ignore([v.pattern]);
  };

  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => toast.success("Copied"), (e) => toast.error(String(e)));

  // ── Selection ───────────────────────────────────────────────────────────────

  const handleRowClick = (e: React.MouseEvent, f: FileStatus, list: FileStatus[]) => {
    const key = fileKey(f);
    const listKeys = list.map(fileKey);
    if (e.shiftKey && anchor.current && listKeys.includes(anchor.current)) {
      const [a, b] = [listKeys.indexOf(anchor.current), listKeys.indexOf(key)].sort((x, y) => x - y);
      setSelection(new Set(listKeys.slice(a, b + 1)));
      return;
    }
    anchor.current = key;
    if (e.ctrlKey || e.metaKey) {
      setSelection((prev) => {
        const next = new Set([...prev].filter((k) => listKeys.includes(k)));
        if (!next.delete(key)) next.add(key);
        return next;
      });
      return;
    }
    setSelection(new Set([key]));
    onSelectFile?.(f.path, f.staged);
  };

  // ── Context menus ───────────────────────────────────────────────────────────

  const handleRowMenu = (e: React.MouseEvent, f: FileStatus) => {
    const key = fileKey(f);
    if (!selection.has(key)) {
      setSelection(new Set([key]));
      anchor.current = key;
    }
    openFileMenu(e, key);
  };

  const openFileMenu = useContextMenu((key: string) => {
    const f = status.find((x) => fileKey(x) === key);
    if (!f) return null;
    const list = f.status === "conflicted" ? conflicted : f.staged ? staged : unstaged;
    const files = selection.has(key) ? list.filter((x) => selection.has(fileKey(x))) : [f];
    const paths = files.map((x) => x.path);
    const one = files.length === 1 ? f : null;
    const n = one ? "" : ` ${files.length} files`;
    const tracked = files.every((x) => x.status !== "untracked");
    const allNew = files.every((x) => x.status === "untracked");
    const onDisk = one && one.status !== "deleted";
    const icon = 13;

    let main: MenuEntry[];
    if (f.status === "conflicted") {
      const labels = sideLabels(repoState?.operation);
      main = [
        one && { label: "Resolve conflict…", icon: <AlertTriangle size={icon} />, onClick: () => onSelectFile?.(one.path, false) },
        { label: labels.ours, icon: <Check size={icon} />, onClick: () => void resolve(files, "ours") },
        { label: labels.theirs, icon: <Check size={icon} />, onClick: () => void resolve(files, "theirs") },
        "separator",
        { label: "Mark as resolved…", icon: <Plus size={icon} />, onClick: () => void markResolved(files) },
      ];
    } else if (f.staged) {
      main = [
        { label: `Unstage${n}`, icon: <Minus size={icon} />, onClick: () => void unstage(files) },
        { label: `Stash${n}…`, icon: <Package size={icon} />, onClick: () => void promptStash(`Stash${n || ` ${fileBaseName(f.path)}`}`, { paths }) },
      ];
    } else {
      main = [
        { label: `Stage${n}`, icon: <Plus size={icon} />, onClick: () => void stage(files) },
        { label: `Stash${n}…`, icon: <Package size={icon} />, onClick: () => void promptStash(`Stash${n || ` ${fileBaseName(f.path)}`}`, { paths }) },
        {
          label: allNew ? `Delete${n}…` : `Discard changes${n && ` in${n}`}…`, danger: true,
          icon: allNew ? <Trash2 size={icon} /> : <Undo2 size={icon} />, onClick: () => void discard(files),
        },
      ];
    }

    return { title: one ? one.path : `${files.length} files selected`, items: [
      ...main,
      "separator",
      f.status !== "conflicted" && !paths.includes(".gitignore") && {
        label: "Add to .gitignore", icon: <EyeOff size={icon} />, submenu: [
          ...ignoreOptions(paths).flatMap((group): MenuEntry[] => [
            ...group.map((o) => ({
              label: o.label, hint: o.hint, tooltip: o.patterns.join("\n"), onClick: () => void ignore(o.patterns),
            })),
            "separator",
          ]),
          one && { label: "Custom pattern…", onClick: () => void ignoreCustom(one.path) },
        ],
      },
      "separator",
      onDisk && { label: "Open file", icon: <FileText size={icon} />, onClick: () => void run(() => api.openFile(repoPath, one.path)) },
      onDisk && { label: "Open in editor", icon: <Code size={icon} />, hint: settings.externalEditor, onClick: () => void run(() => api.openInEditor(repoPath, one.path, settings.externalEditor)) },
      one && { label: "Show in folder", icon: <FolderOpen size={icon} />, onClick: () => void run(() => api.revealFile(repoPath, one.path)) },
      "separator",
      one && !["untracked", "added"].includes(one.status) && { label: "File history", icon: <History size={icon} />, onClick: () => onOpenFileHistory(one.path) },
      one && one.status === "modified" && { label: "Blame", icon: <UserSearch size={icon} />, onClick: () => onOpenBlame(one.path) },
      tracked && f.status !== "conflicted" && { label: "Save as patch…", icon: <FileDown size={icon} />, onClick: () => void exportPatch(files, f.staged) },
      "separator",
      {
        label: "Copy", icon: <Copy size={icon} />, submenu: [
          { label: one ? "File name" : "File names", onClick: () => void copy(paths.map(fileBaseName).join("\n")) },
          { label: "Relative path", onClick: () => void copy(paths.join("\n")) },
          { label: "Full path", onClick: () => void copy(paths.map((p) => toFullPath(repoPath, p)).join("\n")) },
        ],
      },
    ] };
  });

  const openStagedMenu = useContextMenu(() => ({ items: [
    { label: "Unstage all", icon: <Minus size={13} />, disabled: !staged.length, onClick: () => void unstage(staged) },
    { label: "Stash staged changes only…", icon: <Package size={13} />, disabled: !staged.length, onClick: () => void promptStash("Stash staged changes", { stagedOnly: true }) },
    { label: "Save staged changes as patch…", icon: <FileDown size={13} />, disabled: !staged.length, onClick: () => void exportPatch(staged, true) },
  ] }));

  const openUnstagedMenu = useContextMenu(() => {
    const tracked = unstaged.filter((f) => f.status !== "untracked");
    return { items: [
      { label: "Stage all", icon: <Plus size={13} />, disabled: !unstaged.length, onClick: () => void stage(unstaged) },
      { label: "Stash all changes…", icon: <Package size={13} />, disabled: !status.length, onClick: () => void promptStash("Stash all changes") },
      { label: "Save changes as patch…", icon: <FileDown size={13} />, disabled: !tracked.length, onClick: () => void exportPatch(tracked, false) },
      "separator",
      { label: "Discard all tracked changes…", icon: <RotateCcw size={13} />, danger: true, disabled: !tracked.length, onClick: () => void discardAll() },
    ] };
  });

  const openCommitMenu = useContextMenu(() => ({ items: [
    { label: amend ? "Amend" : "Commit", icon: <Check size={13} />, hint: "Ctrl+Enter", disabled: !canCommit, onClick: () => void handleCommit() },
    !amend && { label: "Commit and push", icon: <Upload size={13} />, disabled: !canCommit, onClick: () => void handleCommit({ push: true }) },
    { label: `${amend ? "Amend" : "Commit"} without hooks`, icon: <ShieldOff size={13} />, hint: "--no-verify", disabled: !canCommit, onClick: () => void handleCommit({ noVerify: true }) },
    "separator",
    { label: "Undo last commit…", icon: <Undo2 size={13} />, disabled: !!repoState && repoState.operation !== "none", onClick: () => void handleUndoCommit() },
  ] }));

  const fileRow = (f: FileStatus, list: FileStatus[], actions: React.ReactNode) => {
    const key = fileKey(f);
    const isOpen = selectedFile === f.path && !!selectedStaged === f.staged;
    const shown = f.status === "untracked" ? "added" : f.status;
    return (
      <div
        key={key}
        className={`file-item${isOpen ? " selected" : ""}${selection.size > 1 && selection.has(key) ? " multi-selected" : ""}`}
        onClick={(e) => handleRowClick(e, f, list)}
        onContextMenu={(e) => handleRowMenu(e, f)}
        title={f.path}
      >
        <span className={`status-badge status-${shown}`}>{f.status === "conflicted" ? "!" : shown[0].toUpperCase()}</span>
        <span className="file-path">{f.path}</span>
        {actions}
      </div>
    );
  };

  const rowButton = (title: string, icon: React.ReactNode, onClick: () => void, danger = false) => (
    <button className={`icon-btn${danger ? " danger" : ""}`} title={title} onClick={(e) => { e.stopPropagation(); onClick(); }}>{icon}</button>
  );

  return (
    <div className="changes-sidebar" style={width !== undefined ? { width } : undefined}>
      <div className="wd-file-sections">
        {conflicted.length > 0 && (
          <div className="wd-section">
            <div className="wd-section-header conflict"><span>Conflicts ({conflicted.length})</span></div>
            {conflicted.map((f) => fileRow(f, conflicted,
              rowButton("Mark as resolved", <Check size={10} />, () => void markResolved([f]))))}
          </div>
        )}
        <div className="wd-section">
          <div className="wd-section-header" onContextMenu={openStagedMenu}>
            <span>Staged Changes ({staged.length})</span>
            {staged.length > 0 && rowButton("Unstage all", <Minus size={12} />, () => void unstage(staged))}
          </div>
          {staged.length === 0
            ? <div className="empty-files">No staged changes</div>
            : staged.map((f) => fileRow(f, staged, rowButton("Unstage", <Minus size={10} />, () => void unstage([f]))))}
        </div>

        <div className="wd-section">
          <div className="wd-section-header" onContextMenu={openUnstagedMenu}>
            <span>Unstaged Changes ({unstaged.length})</span>
            {unstaged.length > 0 && (
              <>
                {rowButton("Discard all tracked changes", <RotateCcw size={12} />, () => void discardAll(), true)}
                {rowButton("Stage all", <Plus size={12} />, () => void stage(unstaged))}
              </>
            )}
          </div>
          {unstaged.length === 0
            ? <div className="empty-files">{status.length ? "No unstaged changes" : "Working tree clean"}</div>
            : unstaged.map((f) => fileRow(f, unstaged, (
              <>
                {rowButton(f.status === "untracked" ? "Delete file" : "Discard changes", <Trash2 size={10} />, () => void discard([f]), true)}
                {rowButton("Stage", <Plus size={10} />, () => void stage([f]))}
              </>
            )))}
        </div>
      </div>

      <div
        className="commit-form"
        onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void handleCommit(); } }}
      >
        <input
          className="commit-input commit-title-input"
          placeholder="Summary (required)"
          value={commitTitle}
          onChange={(e) => {
            commitTitleEdited.current = e.target.value !== "";
            setCommitTitle(e.target.value);
          }}
        />
        <textarea
          className="commit-input commit-description-input"
          placeholder="Description (optional)"
          value={commitDescription}
          onChange={(e) => setCommitDescription(e.target.value)}
          rows={2}
        />
        <label className="amend-label">
          <input type="checkbox" checked={amend} onChange={(e) => toggleAmend(e.target.checked)} />
          <Edit3 size={11} />
          Amend last commit
        </label>
        <div className="commit-actions-section">
          <div className="split-button" onContextMenu={openCommitMenu}>
            <button className="btn-primary" onClick={() => void handleCommit()} disabled={!canCommit}>
              <Check size={14} />
              {committing ? (amend ? "Amending..." : "Committing...") : (amend ? "Amend Commit" : "Commit")}
            </button>
            <button className="btn-primary split-button-more" onClick={openCommitMenu} title="More commit options" aria-label="More commit options">
              <ChevronDown size={13} />
            </button>
          </div>
          <button
            className="btn-secondary"
            onClick={handleGenerate}
            disabled={staged.length === 0 || committing || generating || !settings.aiBaseUrl.trim()}
            title={
              settings.aiBaseUrl.trim()
                ? "Generate commit message with AI"
                : "Configure AI base URL in Settings → AI"
            }
          >
            <Sparkles size={14} />
          </button>
        </div>

        <div className="stash-form">
          <input
            placeholder="Stash message (optional)"
            value={stashMsg}
            onChange={(e) => setStashMsg(e.target.value)}
          />
          <button
            className="btn-secondary"
            onClick={async () => { if (await stash(stashMsg)) setStashMsg(""); }}
            disabled={status.length === 0 || conflicted.length > 0}
          >
            <Package size={14} />
            Stash
          </button>
        </div>

        <button
          className="btn-secondary"
          style={{ justifyContent: "center" }}
          onClick={() => void handlePush()}
          disabled={pushing}
        >
          <Upload size={14} />
          {pushing ? "Pushing..." : "Push to remote"}
        </button>
      </div>
    </div>
  );
}

function toFullPath(repoPath: string, path: string): string {
  const windows = repoPath.includes("\\");
  const root = repoPath.replace(/[\\/]+$/, "");
  return windows ? `${root}\\${path.replace(/\//g, "\\")}` : `${root}/${path}`;
}
