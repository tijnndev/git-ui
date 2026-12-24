import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { Download, GitMerge, Shuffle, FastForward, X } from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import TitleBar from "./components/TitleBar";
import Sidebar from "./components/Sidebar";
import CommitGraph from "./components/CommitGraph";
import CommitDetail from "./components/CommitDetail";
import WorkingDirectory from "./components/WorkingDirectory";
import WelcomeScreen from "./components/WelcomeScreen";
import ResizableSplit from "./components/ResizableSplit";
import SettingsPage from "./components/SettingsPage";
import FileHistory from "./components/FileHistory";
import DiffViewer from "./components/DiffViewer";
import ConflictView from "./components/ConflictView";
import RepoBanner from "./components/RepoBanner";
import RebaseModal from "./components/RebaseModal";
import ReflogModal from "./components/ReflogModal";
import CompareModal from "./components/CompareModal";
import BlameModal from "./components/BlameModal";
import { useContextMenu } from "./components/ContextMenu";
import type { CommitInfo, BranchInfo, FileStatus, RepoSummary, RecentRepo, TagInfo, RepoCategory, FileDiff, DiffHunk, RepoState } from "./types";
import type { AppSettings, PullStrategy } from "./settings";
import { loadSettings, saveSettings, DEFAULT_SETTINGS, applySettings } from "./settings";
import { storeGet, storeSet } from "./store";
import { nanoid } from "./nanoid";
import * as api from "./api";
import { mergeRepos } from "./backup";
import { resolveAuth } from "./github-accounts";
import { useToast } from "./toast";
import { useDialogs } from "./dialogs";
import { useGitAction } from "./useGitAction";
import { describePullTooltip } from "./pullTooltip";

function repoName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

async function loadRecentRepos(): Promise<RecentRepo[]> {
  const raw = await storeGet<unknown[]>("recent_repos");
  if (!Array.isArray(raw) || raw.length === 0) return [];
  // Migrate from old string[] format
  if (typeof raw[0] === "string") {
    return (raw as string[]).map((p) => ({
      path: p, name: repoName(p), lastOpened: Date.now(), pinned: false,
    }));
  }
  return raw as RecentRepo[];
}

export default function App() {
  const toast = useToast();
  const [repoPath, setRepoPath] = useState<string | null>(null);
  const [repoSummary, setRepoSummary] = useState<RepoSummary | null>(null);
  const [commits, setCommits] = useState<CommitInfo[]>([]);
  const [branches, setBranches] = useState<BranchInfo[]>([]);
  const [status, setStatus] = useState<FileStatus[]>([]);
  const [selectedCommit, setSelectedCommit] = useState<CommitInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadIdRef = useRef(0);
  const [recentRepos, setRecentRepos] = useState<RecentRepo[]>([]);
  const [tags, setTags] = useState<TagInfo[]>([]);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [showSettings, setShowSettings] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [fileHistoryPath, setFileHistoryPath] = useState<string | null>(null);
  const [categories, setCategories] = useState<RepoCategory[]>([]);
  const [changesFile, setChangesFile] = useState<string | null>(null);
  const [changesStaged, setChangesStaged] = useState(false);
  const [changesDiff, setChangesDiff] = useState<FileDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [repoState, setRepoState] = useState<RepoState | null>(null);
  /** Bumped on every refresh so components reload what they fetch themselves. */
  const [refreshKey, setRefreshKey] = useState(0);
  const [commitLimit, setCommitLimit] = useState<number | null>(null);
  const [rebaseFrom, setRebaseFrom] = useState<string | null>(null);
  const [showReflog, setShowReflog] = useState(false);
  const [compare, setCompare] = useState<{ base: string; head: string } | null>(null);
  const [blame, setBlame] = useState<{ path: string; rev?: string } | null>(null);
  const { confirm } = useDialogs();
  const openMenu = useContextMenu();
  const [rightPanelWidth, setRightPanelWidth] = useState(280);
  const rightDragging = useRef(false);
  const rightDragStartX = useRef(0);
  const rightDragStartW = useRef(0);

  const onRightHandleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    rightDragging.current = true;
    rightDragStartX.current = e.clientX;
    rightDragStartW.current = rightPanelWidth;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  }, [rightPanelWidth]);

  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      if (!rightDragging.current) return;
      const delta = rightDragStartX.current - e.clientX;
      setRightPanelWidth(Math.max(180, Math.min(520, rightDragStartW.current + delta)));
    };
    const onMouseUp = () => {
      if (!rightDragging.current) return;
      rightDragging.current = false;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, []);

  // Load persisted data from store on first render
  useEffect(() => {
    loadSettings().then((s) => { setSettings(s); applySettings(s); });
    loadRecentRepos().then(setRecentRepos);
    storeGet<RepoCategory[]>("categories").then((c) => setCategories(c ?? []));
  }, []);  // eslint-disable-line react-hooks/exhaustive-deps

  const recentReposRef = useRef(recentRepos);
  recentReposRef.current = recentRepos;

  const saveRecentRepos = useCallback((repos: RecentRepo[]) => {
    recentReposRef.current = repos;
    setRecentRepos(repos);
    storeSet("recent_repos", repos);
  }, []);

  /** Remember whether a repository has changes, for the dot on the launchpad. */
  const setLocalChanges = useCallback((path: string, hasLocalChanges: boolean) => {
    const repos = recentReposRef.current;
    if (!repos.some((r) => r.path === path && !!r.hasLocalChanges !== hasLocalChanges)) return;
    saveRecentRepos(repos.map((r) => (r.path === path ? { ...r, hasLocalChanges } : r)));
  }, [saveRecentRepos]);

  const saveCategories = useCallback((cats: RepoCategory[]) => {
    setCategories(cats);
    storeSet("categories", cats);
  }, []);

  const handleCreateCategory = useCallback((cat: Omit<RepoCategory, "id">) => {
    saveCategories([...categories, { ...cat, id: nanoid() }]);
  }, [categories, saveCategories]);

  const handleUpdateCategory = useCallback((cat: RepoCategory) => {
    saveCategories(categories.map((c) => (c.id === cat.id ? cat : c)));
  }, [categories, saveCategories]);

  const handleDeleteCategory = useCallback((id: string) => {
    saveCategories(categories.filter((c) => c.id !== id));
    saveRecentRepos(recentRepos.map((r) => (r.categoryId === id ? { ...r, categoryId: null } : r)));
  }, [categories, saveCategories, recentRepos, saveRecentRepos]);

  const handleAssignCategory = useCallback((repoPath: string, categoryId: string | null) => {
    saveRecentRepos(recentRepos.map((r) => (r.path === repoPath ? { ...r, categoryId } : r)));
  }, [recentRepos, saveRecentRepos]);

  const handleBulkAssignCategory = useCallback((paths: string[], categoryId: string | null) => {
    const set = new Set(paths);
    saveRecentRepos(recentRepos.map((r) => (set.has(r.path) ? { ...r, categoryId } : r)));
  }, [recentRepos, saveRecentRepos]);

  const maxCommits = commitLimit ?? settings.graphMaxCommits;
  const loadOptions = useRef({ limit: maxCommits, remotes: settings.graphShowRemotes });
  loadOptions.current = { limit: maxCommits, remotes: settings.graphShowRemotes };

  /** Read everything about a repository. Results of an outdated call are dropped. */
  const fetchRepo = useCallback(async (path: string) => {
    const loadId = ++loadIdRef.current;
    const { limit, remotes } = loadOptions.current;
    try {
      const [summary, fileStatus, state, allBranches, allTags] = await Promise.all([
        api.getRepoSummary(path),
        api.getStatus(path),
        api.getRepoState(path),
        api.getBranches(path),
        api.getTags(path),
      ]);
      if (loadId !== loadIdRef.current) return;
      setRepoSummary(summary);
      setStatus(fileStatus);
      setRepoState(state);
      setBranches(allBranches);
      setTags(allTags);
      setRefreshKey((k) => k + 1);
      setLocalChanges(path, fileStatus.length > 0);

      const allCommits = await api.getAllCommits(path, limit, remotes);
      if (loadId !== loadIdRef.current) return;
      setCommits(allCommits);
    } catch (e) {
      if (loadId !== loadIdRef.current) return;
      setError(String(e));
    }
  }, [setLocalChanges]);

  const loadRepo = useCallback(async (path: string) => {
    // Show the repo page instantly - clear stale data synchronously so
    // React renders the skeleton UI in the same tick, before any await.
    setRepoPath(path);
    setRepoSummary(null);
    setRepoState(null);
    setCommits([]);
    setCommitLimit(null);
    setBranches([]);
    setTags([]);
    setStatus([]);
    setSelectedCommit(null);
    setChangesFile(null);
    setChangesDiff(null);
    setError(null);

    const known = recentReposRef.current;
    const existing = known.find((r) => r.path === path);
    const entry: RecentRepo = {
      path,
      name: repoName(path),
      lastOpened: Date.now(),
      pinned: existing?.pinned ?? false,
      categoryId: existing?.categoryId ?? null,
      hasLocalChanges: existing?.hasLocalChanges,
    };
    saveRecentRepos([entry, ...known.filter((r) => r.path !== path)]);
    loadOptions.current.limit = settings.graphMaxCommits;
    await fetchRepo(path);
  }, [saveRecentRepos, fetchRepo, settings.graphMaxCommits]);

  const openRepo = useCallback(async () => {
    const selected = await open({ directory: true, multiple: false });
    if (selected && typeof selected === "string") {
      loadRepo(selected);
    }
  }, [loadRepo]);

  const openMultipleRepos = useCallback(async () => {
    const selected = await open({ directory: true, multiple: true });
    if (!selected) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    const now = Date.now();
    let updated = [...recentRepos];
    for (const p of paths) {
      if (!updated.find((r) => r.path === p)) {
        updated = [{ path: p, name: repoName(p), lastOpened: now, pinned: false, categoryId: null }, ...updated];
      }
    }
    saveRecentRepos(updated);
  }, [recentRepos, saveRecentRepos]);

  // refresh never resets anything
  const refresh = useCallback(() => {
    if (repoPath) void fetchRepo(repoPath);
  }, [repoPath, fetchRepo]);

  // Reload when the graph should show more, fewer or other commits.
  const loadedOptions = useRef("");
  useEffect(() => {
    const key = `${repoPath}|${maxCommits}|${settings.graphShowRemotes}`;
    const sameRepo = loadedOptions.current.startsWith(`${repoPath}|`);
    if (sameRepo && loadedOptions.current !== key) refresh();
    loadedOptions.current = key;
  }, [repoPath, maxCommits, settings.graphShowRemotes, refresh]);

  const run = useGitAction(repoPath ?? "", refresh);

  const goHome = useCallback(() => {
    loadIdRef.current++;
    setRepoPath(null);
    setRepoState(null);
    setRepoSummary(null);
    setCommits([]);
    setBranches([]);
    setStatus([]);
    setTags([]);
    setSelectedCommit(null);
    setChangesFile(null);
    setChangesDiff(null);
    setError(null);
  }, []);

  const handleSelectChangesFile = useCallback((filePath: string, staged: boolean) => {
    setChangesFile(filePath);
    setChangesStaged(staged);
  }, []);

  const closeChangesFile = useCallback(() => {
    setChangesFile(null);
    setChangesDiff(null);
  }, []);

  const changesEntry = status.find((f) => f.path === changesFile && f.staged === changesStaged);
  const changesConflicted = changesEntry?.status === "conflicted";

  // Load the diff of the selected file, and keep it up to date while it is open.
  const [diffTick, setDiffTick] = useState(0);
  const shownDiff = useRef("");
  useEffect(() => {
    if (!repoPath || !changesFile || changesConflicted) {
      shownDiff.current = "";
      setChangesDiff(null);
      setDiffLoading(false);
      return;
    }
    const target = `${repoPath}|${changesStaged}|${changesFile}`;
    const isNew = !shownDiff.current.startsWith(target);
    if (isNew) { setChangesDiff(null); setDiffLoading(true); }
    let cancelled = false;
    api.getDiff(repoPath, { staged: changesStaged, filePath: changesFile })
      .then((diffs) => {
        if (cancelled) return;
        const diff = diffs[0] ?? null;
        // Replacing the diff clears the line selection, so only do it for real changes.
        const signature = `${target}|${JSON.stringify(diff)}`;
        if (signature !== shownDiff.current) setChangesDiff(diff);
        shownDiff.current = signature;
        setDiffLoading(false);
      })
      .catch((e) => {
        if (cancelled) return;
        console.error(e);
        setDiffLoading(false);
      });
    return () => { cancelled = true; };
  }, [repoPath, changesFile, changesStaged, changesConflicted, refreshKey, diffTick]);

  // The open file was staged, unstaged, committed or discarded: follow it or go back.
  useEffect(() => {
    if (!changesFile || changesEntry) return;
    const other = status.find((f) => f.path === changesFile);
    if (other) setChangesStaged(other.staged);
    else closeChangesFile();
  }, [status, changesFile, changesEntry, closeChangesFile]);

  const handleApplyLines = useCallback(async (hunk: DiffHunk, lines: number[], action: api.LineAction) => {
    if (!repoPath || !changesDiff) return;
    if (action === "discard" && !await confirm({
      title: "Discard changes", danger: true, confirmLabel: "Discard",
      message: `Discard ${lines.length} changed line${lines.length === 1 ? "" : "s"} in "${changesDiff.path}"? This cannot be undone.`,
    })) return;
    await run(() => api.applyLines(repoPath, changesDiff, hunk, lines, action));
  }, [repoPath, changesDiff, confirm, run]);

  const categoryAccountId = useMemo(
    () => categories.find((c) => c.id === recentRepos.find((r) => r.path === repoPath)?.categoryId)?.accountId ?? null,
    [categories, recentRepos, repoPath],
  );

  const handlePull = useCallback(async (strategy: PullStrategy = settings.pullStrategy) => {
    if (!repoPath || pulling) return;
    setPulling(true);
    setError(null);
    await run(
      async () => api.gitPull(repoPath, strategy, settings.fetchPrune, await resolveAuth(repoPath, categoryAccountId)),
      (msg) => msg || "Already up to date",
    );
    setPulling(false);
  }, [repoPath, pulling, run, categoryAccountId, settings.pullStrategy, settings.fetchPrune]);

  const openPullMenu = useCallback((e: React.MouseEvent) => openMenu(e, [
    { label: "Pull", icon: <Download size={13} />, hint: "default", onClick: () => void handlePull() },
    "separator",
    { label: "Pull and merge", icon: <GitMerge size={13} />, onClick: () => void handlePull("merge") },
    { label: "Pull and rebase my commits", icon: <Shuffle size={13} />, onClick: () => void handlePull("rebase") },
    { label: "Pull only if fast-forward", icon: <FastForward size={13} />, onClick: () => void handlePull("ff-only") },
  ]), [openMenu, handlePull]);

  const openCompare = useCallback((base: string, head: string) => setCompare({ base, head }), []);
  const compareDefault = useCallback(() => {
    const current = branches.find((b) => b.is_head);
    const main = branches.find((b) => ["main", "master"].includes(b.name) && !b.is_head);
    openCompare(main?.name ?? current?.upstream ?? current?.name ?? "HEAD", current?.name ?? "HEAD");
  }, [branches, openCompare]);

  /** Show a commit that may not be loaded in the graph. */
  const selectOid = useCallback(async (oid: string) => {
    if (!repoPath) return;
    const loaded = commits.find((c) => c.oid === oid);
    if (loaded) { setSelectedCommit(loaded); return; }
    try {
      const [found] = await api.searchCommits(repoPath, oid, true);
      if (found) setSelectedCommit(found);
      else toast.info("This commit is not on any branch.");
    } catch (e) { toast.error(String(e)); }
  }, [repoPath, commits, toast]);

  const togglePin = useCallback((path: string) => {
    const updated = recentRepos.map((r) =>
      r.path === path ? { ...r, pinned: !r.pinned } : r
    );
    saveRecentRepos(updated);
  }, [recentRepos, saveRecentRepos]);

  const removeRecent = useCallback((path: string) => {
    saveRecentRepos(recentRepos.filter((r) => r.path !== path));
  }, [recentRepos, saveRecentRepos]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "r") {
        e.preventDefault();
        refresh();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [refresh]);

  // Auto-refresh changes and unfinished operations every 3 seconds
  const autoRefreshRef = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => {
    if (!repoPath) return;
    let stopped = false;
    autoRefreshRef.current = setInterval(async () => {
      try {
        const [newStatus, newState] = await Promise.all([api.getStatus(repoPath), api.getRepoState(repoPath)]);
        if (stopped) return;
        setRepoState((prev) => (JSON.stringify(prev) === JSON.stringify(newState) ? prev : newState));
        setDiffTick((t) => t + 1);
        setStatus((prev) => {
          const prevKey = prev.map((f) => `${f.path}:${f.status}:${f.staged}`).sort().join("|");
          const newKey = newStatus.map((f) => `${f.path}:${f.status}:${f.staged}`).sort().join("|");
          if (prevKey !== newKey) return newStatus;
          return prev;
        });
      } catch {
        // ignore errors during polling
      }
    }, 3000);
    return () => {
      stopped = true;
      if (autoRefreshRef.current !== null) clearInterval(autoRefreshRef.current);
    };
  }, [repoPath]);

  const pullTooltip = useMemo(
    () => describePullTooltip(repoSummary?.head_branch ?? null, branches),
    [repoSummary?.head_branch, branches],
  );

  // saveSettings is async but fire-and-forget is fine here
  const updateSettings = (s: AppSettings) => { saveSettings(s); applySettings(s); setSettings(s); };
  const settingsPage = showSettings && (
    <SettingsPage
      settings={settings}
      categories={categories}
      repos={recentRepos}
      onSave={(s) => { updateSettings(s); setShowSettings(false); }}
      onImport={(changes) => {
        if (changes.settings) updateSettings(changes.settings);
        if (changes.categories) saveCategories(changes.categories);
        if (changes.repos) saveRecentRepos(mergeRepos(recentReposRef.current, changes.repos));
      }}
      onClose={() => setShowSettings(false)}
    />
  );

  if (!repoPath) {
    return (
      <div className="app">
        <TitleBar title="Git UI" repoPath={null} onOpenRepo={openRepo} onRefresh={() => {}} onGoHome={null} onOpenSettings={() => setShowSettings(true)} />
        <WelcomeScreen
          onOpenRepo={openRepo}
          onOpenMultiple={openMultipleRepos}
          recentRepos={recentRepos}
          categories={categories}
          onSelectRecent={(path) => loadRepo(path)}
          onPinToggle={togglePin}
          onRemove={removeRecent}
          onCreateCategory={handleCreateCategory}
          onUpdateCategory={handleUpdateCategory}
          onDeleteCategory={handleDeleteCategory}
          onAssignCategory={handleAssignCategory}
          onBulkAssignCategory={handleBulkAssignCategory}
          onLocalChanges={setLocalChanges}
          onAddToLaunchpad={(path, categoryId = null) => {
            const name = repoName(path);
            const existing = recentRepos.find((r) => r.path === path);
            if (!existing) {
              saveRecentRepos([{ path, name, lastOpened: Date.now(), pinned: false, categoryId }, ...recentRepos]);
            } else {
              saveRecentRepos(recentRepos.map((r) => (r.path === path ? { ...r, categoryId } : r)));
            }
          }}
        />
        {settingsPage}
      </div>
    );
  }

  return (
    <div className="app">
      <TitleBar
        title={repoSummary?.head_branch ?? "Git UI"}
        repoPath={repoPath}
        onOpenRepo={openRepo}
        onRefresh={refresh}
        onGoHome={goHome}
        onOpenSettings={() => setShowSettings(true)}
        onPull={() => void handlePull()}
        onPullMenu={openPullMenu}
        onCompare={compareDefault}
        onReflog={() => setShowReflog(true)}
        pulling={pulling}
        pullTooltip={pullTooltip}
      />
      {error && (
        <div className="error-banner">
          <span>{error}</span>
          <button onClick={() => setError(null)} style={{ display: "flex", alignItems: "center" }}><X size={12} /></button>
        </div>
      )}
      {repoState && <RepoBanner repoPath={repoPath} state={repoState} run={run} />}
      <div className="main-layout">
        <Sidebar
          branches={branches}
          tags={tags}
          repoPath={repoPath}
          onRefresh={refresh}
          repoSummary={repoSummary}
          refreshKey={refreshKey}
          categoryAccountId={categoryAccountId}
          settings={settings}
          onPull={() => void handlePull()}
          onPullMenu={openPullMenu}
          pulling={pulling}
          onCompare={openCompare}
        />
        <div className="content-area">
          <ResizableSplit
              top={
                changesFile ? (
                  <div className="diff-main-area">
                    <div className="diff-back-bar">
                      <button className="diff-back-btn" onClick={closeChangesFile} title="Back to graph">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="15 18 9 12 15 6" />
                        </svg>
                      </button>
                      <span className="diff-back-path">{changesFile}</span>
                    </div>
                    {changesConflicted ? (
                      <ConflictView repoPath={repoPath} filePath={changesFile} operation={repoState?.operation} editor={settings.externalEditor} run={run} />
                    ) : diffLoading ? (
                      <div className="loading-overlay"><div className="spinner" /></div>
                    ) : changesDiff ? (
                      <div className="diff-panel" style={{ flex: 1, overflow: "auto" }}>
                        <DiffViewer diff={changesDiff} editable={{ staged: changesStaged, onApply: (h, l, a) => void handleApplyLines(h, l, a) }} />
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <CommitGraph
                    commits={commits}
                    branches={branches}
                    tags={tags}
                    selectedCommit={selectedCommit}
                    onSelectCommit={setSelectedCommit}
                    settings={settings}
                    repoPath={repoPath}
                    onRefresh={refresh}
                    headOid={repoSummary?.head_oid ?? null}
                    onLoadMore={commits.length >= maxCommits ? () => setCommitLimit(maxCommits + settings.graphMaxCommits) : undefined}
                    onInteractiveRebase={setRebaseFrom}
                    onCompare={openCompare}
                  />
                )
              }
              bottom={
                selectedCommit ? (
                  <CommitDetail
                    commit={selectedCommit}
                    repoPath={repoPath}
                    onClose={() => setSelectedCommit(null)}
                    onRefresh={refresh}
                    onOpenFileHistory={setFileHistoryPath}
                    onOpenBlame={(path, rev) => setBlame({ path, rev })}
                  />
                ) : (
                  <div className="empty-state">
                    <span>Select a commit to view details</span>
                  </div>
                )
              }
            />
          </div>
        <div
          className="resizable-handle-v"
          onMouseDown={onRightHandleMouseDown}
        >
          <div className="resizable-handle-grip-v" />
        </div>
        <WorkingDirectory
          repoPath={repoPath}
          status={status}
          repoState={repoState}
          onRefresh={refresh}
          categoryAccountId={categoryAccountId}
          onOpenFileHistory={setFileHistoryPath}
          onOpenBlame={(path) => setBlame({ path })}
          selectedFile={changesFile}
          selectedStaged={changesStaged}
          onSelectFile={handleSelectChangesFile}
          width={rightPanelWidth}
          settings={settings}
        />
      </div>
      {settingsPage}
      {fileHistoryPath && repoPath && (
        <FileHistory
          repoPath={repoPath}
          filePath={fileHistoryPath}
          onClose={() => setFileHistoryPath(null)}
          onSelectCommit={(c) => { setSelectedCommit(c); setFileHistoryPath(null); }}
        />
      )}
      {rebaseFrom && (
        <RebaseModal
          repoPath={repoPath}
          fromOid={rebaseFrom}
          onClose={() => setRebaseFrom(null)}
          onStart={(steps) => {
            setRebaseFrom(null);
            void run(() => api.interactiveRebase(repoPath, rebaseFrom, steps), "Rebase finished");
          }}
        />
      )}
      {showReflog && <ReflogModal repoPath={repoPath} run={run} onClose={() => setShowReflog(false)} />}
      {compare && (
        <CompareModal
          key={`${compare.base}|${compare.head}`}
          repoPath={repoPath}
          branches={branches}
          initialBase={compare.base}
          initialHead={compare.head}
          onClose={() => setCompare(null)}
          onSelectCommit={setSelectedCommit}
        />
      )}
      {blame && (
        <BlameModal repoPath={repoPath} filePath={blame.path} rev={blame.rev} onClose={() => setBlame(null)} onSelectOid={(oid) => void selectOid(oid)} />
      )}
    </div>
  );
}
