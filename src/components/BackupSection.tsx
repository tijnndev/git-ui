import { useState } from "react";
import { Download, Upload } from "lucide-react";
import { homeDir } from "@tauri-apps/api/path";
import { open, save } from "@tauri-apps/plugin-dialog";
import { getMainRemote, readExport, saveExport } from "../api";
import type { BackupFile, BackupProject } from "../backup";
import { encodeBackup, folderName, forEachParallel, parseBackup } from "../backup";
import { loadAccounts } from "../github-accounts";
import type { AppSettings } from "../settings";
import { useToast } from "../toast";
import type { RecentRepo, RepoCategory } from "../types";
import type { ImportChanges } from "./ImportModal";
import ImportModal from "./ImportModal";

const MIN_PASSWORD = 8;
const FILTERS = [{ name: "Git UI export", extensions: ["json"] }];

export default function BackupSection({ settings, unsaved, categories, repos, onImport }: {
  settings: AppSettings;
  unsaved: boolean;
  categories: RepoCategory[];
  repos: RecentRepo[];
  onImport: (changes: ImportChanges) => void;
}) {
  const toast = useToast();
  const [secrets, setSecrets] = useState(true);
  const [password, setPassword] = useState("");
  const [repeated, setRepeated] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ path: string; withoutRemote: string[] } | null>(null);
  const [file, setFile] = useState<BackupFile | null>(null);

  const problem = !secrets ? null
    : password.length < MIN_PASSWORD ? `Choose a password of at least ${MIN_PASSWORD} characters.`
    : password !== repeated ? "The passwords are not the same."
    : null;

  const handleExport = async () => {
    const now = new Date();
    const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
    try {
      const path = await save({ defaultPath: `git-ui-${date}.json`, filters: FILTERS });
      if (!path) return;
      setBusy(true);
      setResult(null);
      const remotes = new Map<string, string | null>();
      await forEachParallel(repos, 8, async (r) => {
        // A project that was moved or deleted is still exported, only without its address.
        remotes.set(r.path, await getMainRemote(r.path).catch(() => null));
      });
      const projects: BackupProject[] = repos.map((r) => ({
        path: r.path, name: r.name, pinned: r.pinned, lastOpened: r.lastOpened,
        categoryId: r.categoryId ?? null, remote: remotes.get(r.path) ?? null,
      }));
      const accounts = await loadAccounts();
      const data = { home: await homeDir(), settings, accounts, categories, projects };
      await saveExport(path, await encodeBackup(data, secrets ? password : null));
      setPassword("");
      setRepeated("");
      setResult({ path, withoutRemote: projects.filter((p) => !p.remote).map((p) => p.name) });
      toast.success("Export saved");
    } catch (e) {
      toast.error(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async () => {
    try {
      const path = await open({ multiple: false, filters: FILTERS });
      if (typeof path === "string") setFile(parseBackup(await readExport(path)));
    } catch (e) {
      toast.error(String(e));
    }
  };

  return (
    <div className="settings-section">
      <h3 className="settings-section-title">Export & import</h3>
      <p className="settings-hint">
        Take everything to another computer in one file: settings and theme, GitHub accounts, categories and
        your list of projects. The other computer finds the projects it already has and can clone the rest.
      </p>

      <div className="settings-divider" />
      <h4 className="settings-sub-title">Export</h4>
      <div className="settings-row">
        <label className="settings-label">Include GitHub tokens and the AI key</label>
        <button type="button" className={`settings-toggle ${secrets ? "on" : ""}`} role="switch" aria-checked={secrets}
          aria-label="Include GitHub tokens and the AI key" onClick={() => setSecrets(!secrets)}>
          <span className="settings-toggle-knob" />
        </button>
      </div>
      {secrets ? (
        <>
          <div className="settings-row">
            <label className="settings-label" htmlFor="export-password">Password</label>
            <input id="export-password" type="password" className="settings-text-input" value={password}
              onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          </div>
          <div className="settings-row">
            <label className="settings-label" htmlFor="export-repeat">Repeat password</label>
            <input id="export-repeat" type="password" className="settings-text-input" value={repeated}
              onChange={(e) => setRepeated(e.target.value)} autoComplete="new-password" />
          </div>
          <p className="settings-hint">
            The whole file is encrypted with this password. It is not stored anywhere, so without it the file
            cannot be opened.
          </p>
        </>
      ) : (
        <p className="settings-hint">
          The file is not encrypted. It has no tokens or keys, but anyone can read the rest, such as project names.
        </p>
      )}
      {unsaved && <p className="settings-hint backup-warning">You have unsaved settings. They are not in the export until you save them.</p>}
      <div className="backup-actions">
        <button type="button" className="btn-primary" disabled={busy || !!problem} onClick={() => void handleExport()}>
          <Download size={13} />
          {busy ? "Exporting…" : "Export…"}
        </button>
        {problem && password && <span className="settings-hint">{problem}</span>}
      </div>
      {result && (
        <p className="settings-hint backup-result">
          Saved as {folderName(result.path)}.
          {result.withoutRemote.length > 0 && (
            <> These projects have no remote, so copy them yourself if you need them: {result.withoutRemote.join(", ")}.</>
          )}
        </p>
      )}

      <div className="settings-divider" />
      <h4 className="settings-sub-title">Import</h4>
      <p className="settings-hint">
        You first see what is in the file and choose what to take over. Nothing on this computer is removed.
      </p>
      <div className="backup-actions">
        <button type="button" className="btn-primary" onClick={() => void handleImport()}>
          <Upload size={13} />
          Import…
        </button>
      </div>

      <div className="settings-divider" />
      <p className="settings-hint">
        Not in the file: SSH keys, your global git configuration, and work you have not pushed yet.
      </p>

      {file && (
        <ImportModal file={file} settings={settings} categories={categories} repos={repos}
          onImport={onImport} onClose={() => setFile(null)} />
      )}
    </div>
  );
}
