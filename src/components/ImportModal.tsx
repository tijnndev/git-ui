import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Check, FolderOpen, Loader2, X } from "lucide-react";
import { homeDir } from "@tauri-apps/api/path";
import { open } from "@tauri-apps/plugin-dialog";
import { cloneRepo, getMainRemote } from "../api";
import type { BackupData, BackupFile, BackupProject, FolderMapping, LocalRepo } from "../backup";
import {
  decodeBackup, folderName, forEachParallel, joinPath, mapFolder, matchListed, mergeAccounts, mergeCategories,
  parentFolder, pathKey,
} from "../backup";
import type { GitHubAccount } from "../github-accounts";
import { authForUrl, loadAccounts, saveAccounts } from "../github-accounts";
import type { AppSettings } from "../settings";
import type { RecentRepo, RepoCategory } from "../types";
import ModalOverlay from "./ModalOverlay";

export interface ImportChanges {
  settings?: AppSettings;
  accounts?: GitHubAccount[];
  categories?: RepoCategory[];
  /** To add to the list, or to update. */
  repos?: RecentRepo[];
}

interface Props {
  file: BackupFile;
  settings: AppSettings;
  categories: RepoCategory[];
  repos: RecentRepo[];
  onImport: (changes: ImportChanges) => void;
  onClose: () => void;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default function ImportModal(props: Props) {
  const { file, onClose } = props;
  const [data, setData] = useState<BackupData | null>(null);
  const [busy, setBusy] = useState(false);

  // An export without a password can be shown right away.
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!file.encryption) decodeBackup(file, "").then(setData, (e) => setError(String(e)));
  }, [file]);

  return createPortal(
    <div className="dialog-layer">
      <ModalOverlay>
        <div className="modal import-modal" onKeyDown={(e) => { if (e.key === "Escape" && !busy) onClose(); }}>
          <div className="modal-header">
            <span>Import</span>
            <button type="button" className="icon-btn" onClick={onClose} disabled={busy} title="Close"><X size={14} /></button>
          </div>
          {data ? <Review {...props} data={data} onBusy={setBusy} />
            : file.encryption ? <Password file={file} onOpen={setData} onClose={onClose} />
            : <div className="import-body">{error && <p className="import-error">{error}</p>}</div>}
        </div>
      </ModalOverlay>
    </div>,
    document.body,
  );
}

function Password({ file, onOpen, onClose }: { file: BackupFile; onOpen: (data: BackupData) => void; onClose: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError(null);
    try {
      onOpen(await decodeBackup(file, password));
    } catch (e) {
      setError(String(e));
      setBusy(false);
      input.current?.select();
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)}>
      <div className="import-body">
        <label className="prompt-field">
          <span className="form-label">Password of this export</span>
          <input ref={input} type="password" className="form-input" value={password} autoComplete="off"
            onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <p className="import-error">{error}</p>}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
        <button type="submit" className="btn-primary" disabled={!password || busy}>{busy ? "Opening…" : "Open"}</button>
      </div>
    </form>
  );
}

type Place = { kind: "listed" | "found" | "missing"; path: string };
type CloneState = "waiting" | "cloning" | "done" | "skipped" | { error: string };

function Review({ file, data, settings, categories, repos, onImport, onClose, onBusy }: Props & {
  data: BackupData;
  onBusy: (busy: boolean) => void;
}) {
  const hasSettings = Object.keys(data.settings).length > 0;
  const withTokens = data.accounts.filter((a) => a.token).length;
  const [takeSettings, setTakeSettings] = useState(hasSettings);
  const [takeAccounts, setTakeAccounts] = useState(withTokens > 0);
  const [takeProjects, setTakeProjects] = useState(data.projects.length + data.categories.length > 0);
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  /** Folders chosen here; they go before the translation of the home folder. */
  const [chosen, setChosen] = useState<FolderMapping[]>([]);
  const [home, setHome] = useState<string | null>(null);
  const [local, setLocal] = useState<LocalRepo[] | null>(null);
  const [places, setPlaces] = useState<Map<string, Place> | null>(null);
  const [clones, setClones] = useState<Map<string, CloneState> | null>(null);
  const [finished, setFinished] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stop = useRef(false);

  useEffect(() => {
    void homeDir().catch(() => "").then(setHome);
    // The list as it is when the window opens; it also changes while cloning.
    const found: LocalRepo[] = repos.map((r) => ({ path: r.path, remote: null }));
    void forEachParallel(found, 8, async (r) => { r.remote = await getMainRemote(r.path).catch(() => null); })
      .then(() => setLocal(found));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const targetFolder = useMemo(() => {
    const mappings = home && data.home ? [...chosen, { from: data.home, to: home }] : chosen;
    return (folder: string) => mapFolder(folder, mappings);
  }, [chosen, home, data.home]);

  // Look which projects are already on this computer.
  useEffect(() => {
    if (home === null || !local) return;
    let current = true;
    setPlaces(null);
    const targetOf = (p: BackupProject) => joinPath(targetFolder(parentFolder(p.path)), folderName(p.path));
    const listed = matchListed(data.projects, targetOf, local);
    const next = new Map<string, Place>();
    void forEachParallel(data.projects, 8, async (p) => {
      const known = listed.get(p.path);
      if (known) { next.set(p.path, { kind: "listed", path: known }); return; }
      const path = targetOf(p);
      const exists = await getMainRemote(path).then(() => true, () => false);
      next.set(p.path, { kind: exists ? "found" : "missing", path });
    }).then(() => { if (current) setPlaces(next); });
    return () => { current = false; };
  }, [data.projects, home, local, targetFolder]);

  const missing = places ? data.projects.filter((p) => places.get(p.path)?.kind === "missing") : [];
  const cloneable = missing.filter((p) => p.remote);
  const toClone = takeProjects ? cloneable.filter((p) => !excluded.has(p.path)) : [];
  const present = places ? data.projects.length - missing.length : 0;

  /** Folders of the other computer that hold projects which are not in the list here. */
  const folders = useMemo(() => {
    const groups = new Map<string, { folder: string; projects: BackupProject[] }>();
    for (const p of data.projects) {
      if (places && places.get(p.path)?.kind === "listed") continue;
      const folder = parentFolder(p.path);
      const group = groups.get(pathKey(folder)) ?? { folder, projects: [] };
      group.projects.push(p);
      groups.set(pathKey(folder), group);
    }
    return [...groups.values()].sort((a, b) => a.folder.localeCompare(b.folder));
  }, [data.projects, places]);

  const chooseFolder = async (folder: string) => {
    const picked = await open({ directory: true, multiple: false });
    if (typeof picked !== "string") return;
    setChosen((list) => [{ from: folder, to: picked }, ...list.filter((m) => pathKey(m.from) !== pathKey(folder))]);
  };

  const toggleClone = (paths: string[], on: boolean) => setExcluded((prev) => {
    const next = new Set(prev);
    for (const p of paths) { if (on) next.delete(p); else next.add(p); }
    return next;
  });

  const run = async () => {
    if (takeProjects && !places) return;
    onBusy(true);
    setError(null);
    stop.current = false;
    const states = new Map<string, CloneState>(toClone.map((p) => [p.path, "waiting"]));
    const report = (p: BackupProject, state: CloneState) => { states.set(p.path, state); setClones(new Map(states)); };
    setClones(new Map(states));
    const summary: string[] = [];
    try {
      // Accounts first: cloning needs their tokens, and categories refer to them.
      const incoming = takeAccounts ? data.accounts : data.accounts.map((a) => ({ ...a, token: "" }));
      const accounts = mergeAccounts(await loadAccounts(), incoming);
      if (takeAccounts) {
        await saveAccounts(accounts.accounts);
        onImport({ accounts: accounts.accounts });
        summary.push(plural(withTokens, "GitHub account"));
      }
      if (takeSettings) {
        // An empty key in the file must not wipe the one that is used here.
        const aiApiKey = data.settings.aiApiKey || settings.aiApiKey;
        onImport({ settings: { ...settings, ...data.settings, aiApiKey } });
        summary.push("Settings and theme");
      }
      if (takeProjects && places) {
        const merged = mergeCategories(categories, data.categories, accounts.ids);
        const entry = (p: BackupProject, path: string): RecentRepo => ({
          path, name: folderName(path), lastOpened: p.lastOpened, pinned: p.pinned,
          categoryId: merged.ids.get(p.categoryId ?? "") ?? null,
        });
        const here = data.projects.filter((p) => places.get(p.path)?.kind !== "missing");
        onImport({ categories: merged.categories, repos: here.map((p) => entry(p, places.get(p.path)!.path)) });
        if (data.categories.length) summary.push(plural(data.categories.length, "category", "categories"));
        if (here.length) summary.push(`${plural(here.length, "project")} already on this computer`);

        let cloned = 0;
        await forEachParallel(toClone, 3, async (p) => {
          if (stop.current) { report(p, "skipped"); return; }
          report(p, "cloning");
          const { path } = places.get(p.path)!;
          const accountId = merged.categories.find((c) => c.id === merged.ids.get(p.categoryId ?? ""))?.accountId;
          try {
            await cloneRepo(p.remote!, path, await authForUrl(p.remote!, accountId));
            onImport({ repos: [entry(p, path)] });
            cloned++;
            report(p, "done");
          } catch (e) {
            report(p, { error: String(e).replace(/^Cloning into .*\s*/, "") });
          }
        });
        if (cloned) summary.push(`${plural(cloned, "project")} cloned`);
      }
      setFinished(summary);
    } catch (e) {
      setError(String(e));
      setClones(null);
    } finally {
      onBusy(false);
    }
  };

  // ── Progress and result ──
  if (clones) {
    const states = [...clones.values()];
    const busy = states.filter((s) => s === "waiting" || s === "cloning").length;
    const failed = states.filter((s) => typeof s === "object").length;
    const notCloned = takeProjects ? missing.filter((p) => clones.get(p.path) !== "done") : [];
    return (
      <>
        <div className="import-body">
          {finished ? (
            <>
              <h4 className="settings-sub-title">Imported</h4>
              {finished.map((line) => <p key={line} className="import-line"><Check size={13} className="import-ok" />{line}</p>)}
              {finished.length === 0 && <p className="import-line">Nothing was changed.</p>}
              {failed > 0 && <p className="import-line"><AlertTriangle size={13} className="import-warn" />{plural(failed, "project")} could not be cloned</p>}
              {notCloned.length > 0 && (
                <p className="settings-hint">
                  Projects that are not on this computer are not in your list: {notCloned.map((p) => p.name).join(", ")}.
                  Import the same file again to try once more; nothing is added twice.
                </p>
              )}
            </>
          ) : <h4 className="settings-sub-title">{clones.size ? `Cloning: ${clones.size - busy} of ${clones.size}` : "Importing…"}</h4>}
          {clones.size > 0 && (
            <div className="import-list">
              {data.projects.filter((p) => clones.has(p.path)).map((p) => {
                const state = clones.get(p.path)!;
                return (
                  <div key={p.path} className="import-project">
                    <span className="import-state">
                      {state === "cloning" ? <Loader2 size={13} className="spin" />
                        : state === "done" ? <Check size={13} className="import-ok" />
                        : typeof state === "object" ? <AlertTriangle size={13} className="import-warn" /> : null}
                    </span>
                    <span className="import-project-text">
                      <span>{p.name}</span>
                      {typeof state === "object" ? <small className="import-error">{state.error}</small>
                        : <small>{state === "waiting" ? "Waiting" : state === "skipped" ? "Skipped" : places?.get(p.path)?.path}</small>}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div className="modal-footer">
          {finished ? <button type="button" className="btn-primary" onClick={onClose}>Done</button>
            : clones.size > 0 && <StopButton onStop={() => { stop.current = true; }} />}
        </div>
      </>
    );
  }

  // ── Choices ──
  return (
    <>
      <div className="import-body">
        <p className="settings-hint">Exported on {new Date(file.exportedAt).toLocaleString()}. Items that exist on both computers are updated from the file.</p>
        <Choice checked={takeSettings} disabled={!hasSettings} onChange={setTakeSettings} label="Settings and theme"
          detail="Replaces the settings on this computer" />
        <Choice checked={takeAccounts} disabled={!withTokens} onChange={setTakeAccounts} label="GitHub accounts"
          detail={withTokens ? data.accounts.map((a) => a.label || a.username).join(", ")
            : data.accounts.length ? `Exported without tokens. Add ${data.accounts.map((a) => a.username).join(", ")} yourself under GitHub Accounts` : "None in this file"} />
        <Choice checked={takeProjects} disabled={!data.projects.length && !data.categories.length} onChange={setTakeProjects}
          label="Projects and categories"
          detail={`${plural(data.projects.length, "project")}, ${plural(data.categories.length, "category", "categories")}`} />

        {takeProjects && data.projects.length > 0 && (
          <>
            <div className="settings-divider" />
            {!places ? <p className="import-line"><Loader2 size={13} className="spin" />Looking for your projects on this computer…</p>
              : <p className="import-line">{present} of {plural(data.projects.length, "project")} found on this computer</p>}

            {folders.length > 0 && (
              <>
                <h4 className="settings-sub-title import-sub-title">Where are they on this computer?</h4>
                <div className="import-list">
                  {folders.map(({ folder, projects }) => (
                    <div key={folder} className="import-folder">
                      <span className="import-project-text">
                        <span title={targetFolder(folder)}>{targetFolder(folder)}</span>
                        <small>{plural(projects.length, "project")} · was {folder}</small>
                      </span>
                      <button type="button" className="btn-secondary" onClick={() => void chooseFolder(folder)}>
                        <FolderOpen size={12} />Change
                      </button>
                    </div>
                  ))}
                </div>
              </>
            )}

            {missing.length > 0 && (
              <>
                <h4 className="settings-sub-title import-sub-title">Not on this computer yet</h4>
                {cloneable.length > 0 && (
                  <Choice checked={toClone.length === cloneable.length} onChange={(on) => toggleClone(cloneable.map((p) => p.path), on)}
                    label={`Clone ${cloneable.length === missing.length ? "them" : `the ${cloneable.length} that have a remote`}`}
                    detail={`${toClone.length} selected`} />
                )}
                <div className="import-list">
                  {missing.map((p) => (
                    <label key={p.path} className="import-project">
                      <input type="checkbox" checked={!!p.remote && !excluded.has(p.path)} disabled={!p.remote}
                        onChange={(e) => toggleClone([p.path], e.target.checked)} />
                      <span className="import-project-text">
                        <span>{p.name}</span>
                        <small>{p.remote ?? "No remote known, so copy this folder yourself"}</small>
                      </span>
                    </label>
                  ))}
                </div>
              </>
            )}
          </>
        )}
        {error && <p className="import-error">{error}</p>}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="btn-primary" onClick={() => void run()}
          disabled={!(takeSettings || takeAccounts || takeProjects) || (takeProjects && !places)}>
          {toClone.length ? `Import and clone ${toClone.length}` : "Import"}
        </button>
      </div>
    </>
  );
}

function StopButton({ onStop }: { onStop: () => void }) {
  const [stopping, setStopping] = useState(false);
  return (
    <button type="button" className="btn-secondary" disabled={stopping} onClick={() => { setStopping(true); onStop(); }}>
      {stopping ? "Finishing the current ones…" : "Stop cloning"}
    </button>
  );
}

function Choice({ checked, disabled, onChange, label, detail }: {
  checked: boolean; disabled?: boolean; onChange: (on: boolean) => void; label: string; detail: string;
}) {
  return (
    <label className={`import-choice${disabled ? " disabled" : ""}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="import-project-text">
        <span>{label}</span>
        <small>{detail}</small>
      </span>
    </label>
  );
}
