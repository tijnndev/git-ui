import { useState, useRef, useEffect, useLayoutEffect } from "react";
import {
  Check, Copy, Download, FolderInput, FolderOpen, FolderPlus, FolderSearch, GitBranch, Key, Pencil, Pin, PinOff, Plus,
  RefreshCw, Search, SlidersHorizontal, SquareCheck, Terminal, Trash2, X,
} from "lucide-react";
import type { RecentRepo, RepoCategory } from "../types";
import { ACCOUNTS_CHANGED, loadAccounts } from "../github-accounts";
import type { GitHubAccount } from "../github-accounts";
import { cloneRepo, openInExplorer, openTerminal } from "../api";
import { useRepoIndicators } from "../useRepoIndicators";
import { open } from "@tauri-apps/plugin-dialog";
import { matchesSearch } from "../search";
import ModalOverlay from "./ModalOverlay";
import { useDialogs } from "../dialogs";
import { useToast } from "../toast";
import { useContextMenu, type MenuEntry } from "./ContextMenu";
import RepoCard from "./RepoCard";

const PRESET_COLORS = [
  "#009280", "#6366f1", "#f05050", "#e8b84b",
  "#00c896", "#818cf8", "#f97316", "#ec4899",
];

// ── Clone Dialog ─────────────────────────────────────────────

interface GhRepo {
  id: number;
  name: string;
  full_name: string;
  clone_url: string;
  ssh_url: string;
  description: string | null;
  private: boolean;
  language: string | null;
  stargazers_count: number;
  updated_at: string;
  owner: { login: string };
}

interface CloneDialogProps {
  onClose: () => void;
  onCloned: (path: string, categoryId: string | null) => void;
  existingRepoNames: Set<string>;
  categories: RepoCategory[];
}

function CloneDialog({ onClose, onCloned, existingRepoNames, categories }: CloneDialogProps) {
  const [accounts, setAccounts] = useState<GitHubAccount[]>([]);
  const [accountId, setAccountId] = useState<string>("");
  const [reposByOwner, setReposByOwner] = useState<Map<string, GhRepo[]>>(new Map());
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<GhRepo | null>(null);
  const [dest, setDest] = useState("");
  const [folderName, setFolderName] = useState("");
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [useSSH, setUseSSH] = useState(false);
  const [cloning, setCloning] = useState(false);
  const [cloneError, setCloneError] = useState<string | null>(null);

  const selectedAccount = accounts.find((a) => a.id === accountId) ?? null;

  // Load accounts from persistent store on mount
  useEffect(() => {
    loadAccounts().then((list) => {
      setAccounts(list);
      if (list.length > 0) setAccountId((prev) => prev || list[0].id);
    });
  }, []);

  // Auto-select category when the chosen account matches a category's authentication
  useEffect(() => {
    if (!accountId) {
      setCategoryId(null);
      return;
    }
    const match = categories.find((c) => c.accountId === accountId);
    setCategoryId(match?.id ?? null);
  }, [accountId, categories]);

  // Fetch all repos (personal + orgs) whenever account changes
  useEffect(() => {
    if (!selectedAccount?.token) { setReposByOwner(new Map()); return; }
    setLoading(true);
    setFetchError(null);
    setSelected(null);
    setReposByOwner(new Map());

    const headers = { Authorization: `token ${selectedAccount.token}`, Accept: "application/vnd.github+json" };

    const fetchAllPages = async (): Promise<GhRepo[]> => {
      let page = 1;
      let all: GhRepo[] = [];
      while (true) {
        const res = await fetch(
          `https://api.github.com/user/repos?per_page=100&page=${page}&sort=updated&affiliation=owner,collaborator,organization_member`,
          { headers }
        );
        if (!res.ok) throw new Error(`GitHub API error: ${res.status} ${res.statusText}`);
        const data: GhRepo[] = await res.json();
        all = [...all, ...data];
        if (data.length < 100) break;
        page++;
      }
      return all;
    };

    fetchAllPages()
      .then((repos) => {
        // Group by owner.login; personal first, then orgs alphabetically
        const username = selectedAccount.username.toLowerCase();
        const grouped = new Map<string, GhRepo[]>();
        // Personal first
        for (const r of repos) {
          if (r.owner.login.toLowerCase() === username) {
            if (!grouped.has(r.owner.login)) grouped.set(r.owner.login, []);
            grouped.get(r.owner.login)!.push(r);
          }
        }
        // Then orgs alphabetically
        const orgEntries: [string, GhRepo[]][] = [];
        for (const r of repos) {
          if (r.owner.login.toLowerCase() !== username) {
            const existing = orgEntries.find(([k]) => k === r.owner.login);
            if (existing) existing[1].push(r);
            else orgEntries.push([r.owner.login, [r]]);
          }
        }
        orgEntries.sort(([a], [b]) => a.localeCompare(b));
        for (const [org, orgRepos] of orgEntries) grouped.set(org, orgRepos);
        setReposByOwner(grouped);
      })
      .catch((e) => setFetchError(String(e)))
      .finally(() => setLoading(false));
  }, [accountId]);

  // Auto-set folder name when repo selected
  useEffect(() => {
    if (selected) setFolderName(selected.name);
  }, [selected]);

  const q = search.trim();
  // Build filtered sections: Map<owner, GhRepo[]>
  const filteredByOwner = new Map<string, GhRepo[]>();
  for (const [owner, repos] of reposByOwner) {
    const filtered = repos.filter((r) =>
      !existingRepoNames.has(r.name.toLowerCase()) &&
      (q === "" ||
        matchesSearch(r.name, q) ||
        matchesSearch(r.full_name, q) ||
        matchesSearch(r.description ?? "", q))
    );
    if (filtered.length > 0) filteredByOwner.set(owner, filtered);
  }

  const pickDest = async () => {
    const sel = await open({ directory: true, multiple: false });
    if (sel && typeof sel === "string") setDest(sel);
  };

  const handleClone = async () => {
    if (!selected || !dest || !folderName) return;
    const url = useSSH ? selected.ssh_url : selected.clone_url;
    // Passed separately so the token never ends up in .git/config.
    const auth = !useSSH && selectedAccount
      ? { username: selectedAccount.username, token: selectedAccount.token }
      : undefined;
    const finalDest = dest.replace(/\\/g, "/") + "/" + folderName;
    setCloning(true);
    setCloneError(null);
    try {
      await cloneRepo(url, finalDest, auth);
      onCloned(finalDest, categoryId);
    } catch (e) {
      setCloneError(String(e));
    } finally {
      setCloning(false);
    }
  };

  return (
    <ModalOverlay onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal clone-modal">
        <div className="modal-header">
          <span>Clone Repository</span>
          <button className="icon-btn" onClick={onClose}><X size={14} /></button>
        </div>

        <div className="clone-modal-body">
          {/* Left: repo browser */}
          <div className="clone-browser">
            {accounts.length === 0 ? (
              <div className="clone-no-accounts">
                No GitHub accounts configured.
                <br />Go to <strong>Settings → GitHub Accounts</strong> to add one.
              </div>
            ) : (
              <>
                {/* Account selector */}
                <div className="clone-account-bar">
                  {accounts.map((a) => (
                    <button
                      key={a.id}
                      className={`clone-account-btn${accountId === a.id ? " active" : ""}`}
                      onClick={() => setAccountId(a.id)}
                    >
                      <span className="clone-account-avatar">{(a.label || a.username)[0].toUpperCase()}</span>
                      {a.label || a.username}
                    </button>
                  ))}
                </div>

                {/* Search */}
                <div className="clone-search-row">
                  <Search size={13} className="clone-search-icon" />
                  <input
                    className="form-input clone-search-input"
                    placeholder="Search repositories…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    autoFocus
                  />
                </div>

                {/* Repo list */}
                <div className="clone-repo-list">
                  {loading && <div className="clone-list-hint">Loading repositories…</div>}
                  {fetchError && <div className="clone-list-hint error">{fetchError}</div>}
                  {!loading && !fetchError && filteredByOwner.size === 0 && (
                    <div className="clone-list-hint">No repositories found</div>
                  )}
                  {!loading && !fetchError && Array.from(filteredByOwner.entries()).map(([owner, repos]) => (
                    <div key={owner}>
                      <div className="clone-owner-header">{owner}</div>
                      {repos.map((r) => (
                        <button
                          key={r.id}
                          className={`clone-repo-item${selected?.id === r.id ? " active" : ""}`}
                          onClick={() => setSelected(r)}
                        >
                          <div className="clone-repo-item-top">
                            <span className="clone-repo-name">{r.name}</span>
                            {r.private && <span className="clone-repo-badge private">Private</span>}
                            {r.language && <span className="clone-repo-badge lang">{r.language}</span>}
                          </div>
                          {r.description && (
                            <div className="clone-repo-desc">{r.description}</div>
                          )}
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>

          {/* Right: clone options */}
          <div className="clone-options">
            {selected ? (
              <>
                <div className="clone-selected-name">
                  <GitBranch size={14} />
                  {selected.full_name}
                  {selected.private && <span className="clone-repo-badge private" style={{ marginLeft: 6 }}>Private</span>}
                </div>

                <div className="clone-url-toggle">
                  <button
                    className={`clone-url-tab${!useSSH ? " active" : ""}`}
                    onClick={() => setUseSSH(false)}
                  >HTTPS</button>
                  <button
                    className={`clone-url-tab${useSSH ? " active" : ""}`}
                    onClick={() => setUseSSH(true)}
                  >SSH</button>
                </div>
                <input
                  className="form-input"
                  readOnly
                  value={useSSH ? selected.ssh_url : selected.clone_url}
                  style={{ marginBottom: 12, fontSize: 11, color: "var(--text-muted)" }}
                />

                <label className="form-label">Destination folder</label>
                <div className="form-input-row" style={{ marginBottom: 12 }}>
                  <input
                    className="form-input"
                    placeholder="Choose a folder…"
                    value={dest}
                    readOnly
                    style={{ flex: 1, cursor: "pointer" }}
                    onClick={pickDest}
                  />
                  <button className="btn-secondary" style={{ flexShrink: 0 }} onClick={pickDest}>
                    <FolderSearch size={13} />
                  </button>
                </div>

                <label className="form-label">Folder name</label>
                <input
                  className="form-input"
                  value={folderName}
                  onChange={(e) => setFolderName(e.target.value)}
                  style={{ marginBottom: 12 }}
                />

                <label className="form-label">Category</label>
                <select
                  className="form-input form-select"
                  value={categoryId ?? ""}
                  onChange={(e) => setCategoryId(e.target.value === "" ? null : e.target.value)}
                  style={{ marginBottom: 6 }}
                >
                  <option value="">Uncategorized</option>
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>{cat.name}</option>
                  ))}
                </select>

                {dest && folderName && (
                  <div className="form-section-hint">Will clone into: {dest}/{folderName}</div>
                )}
                {cloneError && (
                  <div className="form-section-hint" style={{ color: "var(--danger)", marginTop: 8 }}>{cloneError}</div>
                )}
              </>
            ) : (
              <div className="clone-no-selection">
                <GitBranch size={32} />
                <p>Select a repository to clone</p>
              </div>
            )}
          </div>
        </div>

        <div className="modal-footer">
          <button className="btn-secondary" onClick={onClose} disabled={cloning}>Cancel</button>
          <button
            className="btn-primary"
            onClick={handleClone}
            disabled={!selected || !dest || !folderName || cloning}
          >
            <Download size={13} />
            {cloning ? "Cloning…" : "Clone"}
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
}

// ── Category Form Modal ──────────────────────────────────────

interface CategoryFormProps {
  initial?: RepoCategory;
  onSave: (cat: Omit<RepoCategory, "id">) => void;
  onClose: () => void;
}

function CategoryForm({ initial, onSave, onClose }: CategoryFormProps) {
  const [name, setName] = useState(initial?.name ?? "");
  const [color, setColor] = useState(initial?.color ?? PRESET_COLORS[0]);
  const [accountId, setAccountId] = useState<string>(initial?.accountId ?? "");
  const [accounts, setAccounts] = useState<GitHubAccount[]>([]);

  useEffect(() => { loadAccounts().then(setAccounts); }, []);

  const handleSave = () => {
    if (!name.trim()) return;
    onSave({
      name: name.trim(),
      color,
      accountId: accountId || null,
    });
  };

  return (
    <ModalOverlay onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal category-form-modal">
        <div className="modal-header">
          <span>{initial ? "Edit Category" : "New Category"}</span>
          <button className="icon-btn" onClick={onClose}><X size={14} /></button>
        </div>
        <div className="modal-body category-form-body">
          <label className="form-label">Name</label>
          <input
            className="form-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Work, Personal, Client"
            autoFocus
            onKeyDown={(e) => e.key === "Enter" && handleSave()}
          />

          <label className="form-label" style={{ marginTop: 16 }}>Color</label>
          <div className="color-swatches">
            {PRESET_COLORS.map((c) => (
              <button
                key={c}
                className={`color-swatch${color === c ? " selected" : ""}`}
                style={{ background: c }}
                onClick={() => setColor(c)}
                title={c}
              />
            ))}
          </div>

          <div className="form-section-header">
            <Key size={12} />
            Authentication
            <span className="form-section-hint">optional - uses accounts from Settings → GitHub Accounts</span>
          </div>

          {accounts.length === 0 ? (
            <p className="form-no-accounts">No accounts saved yet. Add one in <strong>Settings → GitHub Accounts</strong>.</p>
          ) : (
            <>
              <label className="form-label">Account</label>
              <select
                className="form-input form-select"
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
              >
                <option value="">- None -</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label ? `${a.label} (${a.username})` : a.username}
                  </option>
                ))}
              </select>
            </>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" onClick={handleSave} disabled={!name.trim()}>
            {initial ? "Save Changes" : "Create Category"}
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
}

// ── Status bar ───────────────────────────────────────────────

/** Shows the path of the repository under the pointer or focus. Keeps its own state, so
 *  moving over the cards does not render the whole page. */
function StatusBar({ area, children }: { area: React.RefObject<HTMLElement>; children: React.ReactNode }) {
  const [path, setPath] = useState<string | null>(null);
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const show = (e: Event) => setPath((e.target as Element).closest?.("[data-path]")?.getAttribute("data-path") ?? null);
    const clear = () => setPath(null);
    el.addEventListener("mouseover", show);
    el.addEventListener("focusin", show);
    el.addEventListener("mouseleave", clear);
    el.addEventListener("focusout", clear);
    return () => {
      el.removeEventListener("mouseover", show);
      el.removeEventListener("focusin", show);
      el.removeEventListener("mouseleave", clear);
      el.removeEventListener("focusout", clear);
    };
  }, [area]);
  return <div className="home-status">{path ?? children}</div>;
}

// ── Main Component ────────────────────────────────────────────

interface Props {
  onOpenRepo: () => void;
  onOpenMultiple: () => void;
  recentRepos: RecentRepo[];
  categories: RepoCategory[];
  onSelectRecent: (path: string) => void;
  onPinToggle: (path: string) => void;
  onRemove: (path: string) => void;
  onCreateCategory: (cat: Omit<RepoCategory, "id">) => void;
  onUpdateCategory: (cat: RepoCategory) => void;
  onDeleteCategory: (id: string) => void;
  onAssignCategory: (repoPath: string, categoryId: string | null) => void;
  onBulkAssignCategory: (paths: string[], categoryId: string | null) => void;
  onAddToLaunchpad: (path: string, categoryId?: string | null) => void;
  onLocalChanges: (path: string, dirty: boolean) => void;
}

type Filter = "all" | "dirty" | "clean";

/** A category, or the repositories without one (id null). */
interface Group {
  id: string | null;
  name: string;
  color?: string;
  category?: RepoCategory;
  repos: RecentRepo[];
}

const MIN_CARD_WIDTH = 300;
const GRID_GAP = 10;
/** Rows shown per category before "Show all". */
const COLLAPSED_ROWS = 3;

export default function WelcomeScreen({
  onOpenRepo, onOpenMultiple, recentRepos, categories,
  onSelectRecent, onPinToggle, onRemove,
  onCreateCategory, onUpdateCategory, onDeleteCategory, onAssignCategory, onBulkAssignCategory,
  onAddToLaunchpad, onLocalChanges,
}: Props) {
  const { confirm } = useDialogs();
  const toast = useToast();
  const [showCategoryForm, setShowCategoryForm] = useState(false);
  const [showCloneDialog, setShowCloneDialog] = useState(false);
  const [editingCategory, setEditingCategory] = useState<RepoCategory | null>(null);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  /** Group chosen in the sidebar; undefined shows everything. */
  const [scope, setScope] = useState<string | null | undefined>(undefined);
  const [expanded, setExpanded] = useState<Set<string | null>>(new Set());
  const [columns, setColumns] = useState(3);
  const [now, setNow] = useState(Date.now);
  const [ghAccounts, setGhAccounts] = useState<GitHubAccount[]>([]);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const { behind, scanning, rescan } = useRepoIndicators(recentRepos, onLocalChanges);

  useEffect(() => {
    const load = () => void loadAccounts().then(setGhAccounts);
    load();
    window.addEventListener(ACCOUNTS_CHANGED, load);
    return () => window.removeEventListener(ACCOUNTS_CHANGED, load);
  }, []);

  // Keep "4 min ago" correct.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  // The number of columns also decides how many cards a collapsed category shows.
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const measure = () => {
      const style = getComputedStyle(el);
      const width = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      setColumns(Math.min(5, Math.max(1, Math.floor((width + GRID_GAP) / (MIN_CARD_WIDTH + GRID_GAP)))));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const clearSelection = () => setSelectedPaths(new Set());
  const selecting = selectedPaths.size > 0;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target;
      const inOtherField = target !== searchInputRef.current && (
        target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
        || (target instanceof HTMLElement && target.isContentEditable));
      if (inOtherField) return;
      if ((e.ctrlKey || e.metaKey) && e.key === "f") {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
      if (e.key === "Escape") setSelectedPaths((prev) => (prev.size ? new Set() : prev));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const toggleSelect = (path: string) => setSelectedPaths((prev) => {
    const next = new Set(prev);
    if (!next.delete(path)) next.add(path);
    return next;
  });

  // ── Groups ──────────────────────────────────────────────────

  const groupOf = (r: RecentRepo) => (categories.some((c) => c.id === r.categoryId) ? r.categoryId! : null);
  const allGroups: Group[] = categories.map((c) => ({
    id: c.id, name: c.name, color: c.color, category: c, repos: recentRepos.filter((r) => r.categoryId === c.id),
  }));
  const loose = recentRepos.filter((r) => groupOf(r) === null);
  if (loose.length > 0) allGroups.push({ id: null, name: categories.length ? "Uncategorized" : "Repositories", repos: loose });

  const query = search.trim();
  const matches = (r: RecentRepo) =>
    (!query || matchesSearch(r.name, query) || matchesSearch(r.path, query))
    && (filter === "all" || !!r.hasLocalChanges === (filter === "dirty"));
  const narrowed = !!query || filter !== "all";

  const scoped = allGroups.find((g) => g.id === scope);
  const groups = (scoped ? [scoped] : allGroups)
    .map((g) => ({ ...g, repos: g.repos.filter(matches).sort((a, b) => Number(b.pinned) - Number(a.pinned)) }))
    .filter((g) => !narrowed || g.repos.length > 0);
  const firstMatch = groups[0]?.repos[0];

  const recent = !scoped && !narrowed && recentRepos.length > 3
    ? [...recentRepos].sort((a, b) => b.lastOpened - a.lastOpened).slice(0, Math.min(4, Math.max(2, columns)))
    : [];
  const dirtyCount = recentRepos.filter((r) => r.hasLocalChanges).length;

  // ── Menus ───────────────────────────────────────────────────

  const run = (action: Promise<void>) => { action.catch((e) => toast.error(String(e))); };

  const removeCategory = async (cat: RepoCategory) => {
    if (await confirm({
      title: "Delete category", confirmLabel: "Delete", danger: true,
      message: `Delete category "${cat.name}"? Repositories will become uncategorized.`,
    })) onDeleteCategory(cat.id);
  };

  /** Choices for "Move to category"; `current` gets a check mark. */
  const categoryItems = (current: string | null | undefined, move: (id: string | null) => void): MenuEntry[] => [
    ...categories.map((c) => ({
      label: c.name,
      icon: current === c.id ? <Check size={13} /> : <span className="category-swatch" style={{ background: c.color }} />,
      onClick: () => move(c.id),
    })),
    categories.length > 0 && "separator",
    { label: "Uncategorized", icon: current === null ? <Check size={13} /> : <span className="category-swatch" />, onClick: () => move(null) },
    { label: "New category…", icon: <Plus size={13} />, onClick: () => setShowCategoryForm(true) },
  ];

  const moveSelection = (id: string | null) => { onBulkAssignCategory([...selectedPaths], id); clearSelection(); };

  const openMoveMenu = useContextMenu(() => (selecting ? { items: categoryItems(undefined, moveSelection) } : null));

  const openRepoMenu = useContextMenu((path: string) => {
    const repo = recentRepos.find((r) => r.path === path);
    if (!repo) return null;
    if (selecting && selectedPaths.has(repo.path) && selectedPaths.size > 1) {
      return { title: `${selectedPaths.size} repositories selected`, items: [
        { label: "Move to category", icon: <FolderInput size={13} />, submenu: categoryItems(undefined, moveSelection) },
        { label: "Clear selection", icon: <X size={13} />, onClick: clearSelection },
      ] };
    }
    return { title: repo.name, items: [
      { label: "Open", icon: <GitBranch size={13} />, onClick: () => onSelectRecent(repo.path) },
      { label: "Open terminal", icon: <Terminal size={13} />, onClick: () => run(openTerminal(repo.path)) },
      { label: "Show in folder", icon: <FolderOpen size={13} />, onClick: () => run(openInExplorer(repo.path)) },
      { label: "Copy path", icon: <Copy size={13} />, onClick: () => run(navigator.clipboard.writeText(repo.path)) },
      "separator",
      { label: repo.pinned ? "Unpin" : "Pin to top", icon: repo.pinned ? <PinOff size={13} /> : <Pin size={13} />, onClick: () => onPinToggle(repo.path) },
      { label: "Move to category", icon: <FolderInput size={13} />, submenu: categoryItems(groupOf(repo), (id) => onAssignCategory(repo.path, id)) },
      { label: selectedPaths.has(repo.path) ? "Deselect" : "Select", icon: <SquareCheck size={13} />, hint: "Ctrl+click", onClick: () => toggleSelect(repo.path) },
      "separator",
      { label: "Remove from list", icon: <Trash2 size={13} />, danger: true, onClick: () => onRemove(repo.path) },
    ] };
  });

  const openCategoryMenu = useContextMenu((id: string) => {
    const cat = categories.find((c) => c.id === id);
    return cat ? { title: cat.name, items: categoryMenuItems(cat) } : null;
  });
  const categoryMenuItems = (cat: RepoCategory): MenuEntry[] => [
    { label: "Edit category…", icon: <Pencil size={13} />, onClick: () => setEditingCategory(cat) },
    { label: "Delete category…", icon: <Trash2 size={13} />, danger: true, onClick: () => void removeCategory(cat) },
  ];

  const openFilterMenu = useContextMenu(() => {
    const option = (value: Filter, label: string, count: number) => ({
      label, hint: String(count), icon: filter === value && <Check size={13} />, onClick: () => setFilter(value),
    });
    return { items: [
      option("all", "All repositories", recentRepos.length),
      option("dirty", "With uncommitted changes", dirtyCount),
      option("clean", "Without changes", recentRepos.length - dirtyCount),
    ] };
  });

  // ── Rendering ───────────────────────────────────────────────

  const card = (repo: RecentRepo, large = false) => (
    <RepoCard
      key={repo.path}
      repo={repo}
      large={large}
      categoryName={categories.find((c) => c.id === repo.categoryId)?.name}
      behind={behind.get(repo.path) ?? 0}
      now={now}
      selected={selectedPaths.has(repo.path)}
      selecting={selecting}
      onOpen={() => onSelectRecent(repo.path)}
      onToggleSelect={() => toggleSelect(repo.path)}
      onMenu={(e) => openRepoMenu(e, repo.path)}
    />
  );

  const section = (g: Group) => {
    const account = g.category?.accountId && ghAccounts.find((a) => a.id === g.category!.accountId);
    const limit = columns * COLLAPSED_ROWS;
    const canCollapse = !scoped && !narrowed && g.repos.length > limit;
    const open = !canCollapse || expanded.has(g.id);
    // Repositories with changes are never hidden behind "Show all".
    const shown = open ? g.repos : g.repos.filter((r, i) => i < limit || r.hasLocalChanges);
    const toggle = () => setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(g.id)) next.add(g.id);
      return next;
    });
    return (
      <section key={g.id ?? "none"} className="home-section">
        <div className="home-section-header">
          <h2>{g.name}</h2>
          <span className="home-count">{g.repos.length}</span>
          {account && <span className="home-account" title={`Signs in to GitHub as ${account.username}`}><Key size={12} />{account.label || account.username}</span>}
          {g.category && (
            <div className="home-section-actions">
              <button className="icon-btn" title="Edit category" onClick={() => setEditingCategory(g.category!)}><Pencil size={14} /></button>
              <button className="icon-btn danger" title="Delete category" onClick={() => void removeCategory(g.category!)}><Trash2 size={14} /></button>
            </div>
          )}
        </div>
        {g.repos.length > 0
          ? <div className="home-grid">{shown.map((r) => card(r))}</div>
          : <p className="home-hint">Nothing here yet. Right-click a repository and choose Move to category.</p>}
        {canCollapse && (open || shown.length < g.repos.length) && (
          <button className="home-link" onClick={toggle}>{open ? "Show less" : `Show all ${g.repos.length}`}</button>
        )}
      </section>
    );
  };

  const navItem = (id: string | null | undefined, name: string, repos: RecentRepo[], color?: string, category?: RepoCategory) => {
    const changed = repos.filter((r) => r.hasLocalChanges).length;
    const active = id === undefined ? !scoped : scoped?.id === id;
    return (
      <button
        key={String(id)}
        className={`home-nav-item${active ? " active" : ""}`}
        aria-current={active || undefined}
        onClick={() => { setScope(id); bodyRef.current?.scrollTo({ top: 0 }); }}
        onContextMenu={category && ((e) => openCategoryMenu(e, category.id))}
      >
        <span className="category-swatch" style={color ? { background: color } : undefined} />
        <span className="home-nav-name" title={name}>{name}</span>
        {changed > 0 && <span className="home-nav-dirty" title={`${changed} with uncommitted changes`} />}
        <span className="home-nav-count">{repos.length}</span>
      </button>
    );
  };

  return (
    <div className="home">
      <div className="home-layout">
        <nav className="home-nav" aria-label="Categories">
          {navItem(undefined, "All repos", recentRepos)}
          {categories.length > 0 && allGroups.map((g) => navItem(g.id, g.name, g.repos, g.color, g.category))}
          <button className="home-nav-item home-nav-new" onClick={() => setShowCategoryForm(true)}>
            <Plus size={14} />
            <span className="home-nav-name">New category</span>
          </button>
        </nav>

        <main className="home-main">
          <div className="home-toolbar">
            <div className="home-search">
              <Search size={15} />
              <input
                ref={searchInputRef}
                type="text"
                placeholder="Find a repository"
                aria-label="Find a repository"
                spellCheck={false}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && query && firstMatch) onSelectRecent(firstMatch.path);
                  if (e.key === "Escape") setSearch("");
                }}
              />
              {search && <button className="icon-btn" title="Clear search" onClick={() => setSearch("")}><X size={14} /></button>}
            </div>
            {selecting ? (
              <>
                <span className="home-selected">{selectedPaths.size} selected</span>
                <button className="home-btn" onClick={openMoveMenu}><FolderInput size={15} />Move to category</button>
                <button className="home-btn" onClick={clearSelection}><X size={15} />Clear</button>
              </>
            ) : (
              <>
                <button className="home-btn" onClick={() => setShowCloneDialog(true)}><Download size={15} />Clone</button>
                <button className="home-btn" onClick={onOpenMultiple}><FolderPlus size={15} />Add folders</button>
                <button className="home-btn primary" onClick={onOpenRepo}>Open repository</button>
              </>
            )}
            <button className="home-btn quiet" title="Check all repositories for changes" aria-label="Check all repositories for changes" disabled={scanning || recentRepos.length === 0} onClick={rescan}>
              <RefreshCw size={15} className={scanning ? "spin" : undefined} />
            </button>
            <button className={`home-btn quiet${filter !== "all" ? " on" : ""}`} title="Filter" aria-label="Filter" onClick={openFilterMenu}>
              <SlidersHorizontal size={15} />
            </button>
          </div>

          <div className="home-body" ref={bodyRef} style={{ "--columns": columns, "--gap": `${GRID_GAP}px` } as React.CSSProperties}>
            {recentRepos.length === 0 && categories.length === 0 ? (
              <div className="home-empty">
                <GitBranch size={40} />
                <h2>No repositories yet</h2>
                <p>Open a repository, add several folders at once or clone one from GitHub.</p>
              </div>
            ) : (
              <>
                {recent.length > 0 && (
                  <section className="home-section">
                    <div className="home-section-header"><h2>Pick up where you left off</h2></div>
                    <div className="home-grid" style={{ "--columns": recent.length } as React.CSSProperties}>{recent.map((r) => card(r, true))}</div>
                  </section>
                )}
                {groups.map(section)}
                {narrowed && groups.length === 0 && (
                  <div className="home-empty">
                    <Search size={32} />
                    <h2>{query ? `Nothing found for "${query}"` : filter === "dirty" ? "No uncommitted changes" : "Every repository has changes"}</h2>
                    <button className="home-btn" onClick={() => { setSearch(""); setFilter("all"); setScope(undefined); }}>Show all repositories</button>
                  </div>
                )}
              </>
            )}
          </div>
        </main>
      </div>

      <StatusBar area={bodyRef}>
        {recentRepos.length} repositor{recentRepos.length === 1 ? "y" : "ies"}{dirtyCount > 0 && `, ${dirtyCount} with uncommitted changes`}
      </StatusBar>

      {(showCategoryForm || editingCategory) && (
        <CategoryForm
          initial={editingCategory ?? undefined}
          onSave={(cat) => {
            if (editingCategory) {
              onUpdateCategory({ ...cat, id: editingCategory.id });
            } else {
              onCreateCategory(cat);
            }
            setShowCategoryForm(false);
            setEditingCategory(null);
          }}
          onClose={() => {
            setShowCategoryForm(false);
            setEditingCategory(null);
          }}
        />
      )}
      {showCloneDialog && (
        <CloneDialog
          onClose={() => setShowCloneDialog(false)}
          categories={categories}
          existingRepoNames={new Set(recentRepos.map((r) => r.name.toLowerCase()))}
          onCloned={(path, categoryId) => {
            onAddToLaunchpad(path, categoryId);
            setShowCloneDialog(false);
          }}
        />
      )}
    </div>
  );
}

