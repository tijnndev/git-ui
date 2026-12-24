import { useEffect, useState } from "react";
import { ArrowLeftRight, GitCompare, X } from "lucide-react";
import type { BranchInfo, CommitInfo, Comparison, FileDiff } from "../types";
import * as api from "../api";
import DiffViewer from "./DiffViewer";
import ModalOverlay from "./ModalOverlay";

interface Props {
  repoPath: string;
  branches: BranchInfo[];
  /** Branch names or commit hashes. */
  initialBase: string;
  initialHead: string;
  onClose: () => void;
  onSelectCommit: (c: CommitInfo) => void;
}

/** Compare two branches the way a pull request does: from their common ancestor. */
export default function CompareModal({ repoPath, branches, initialBase, initialHead, onClose, onSelectCommit }: Props) {
  const [base, setBase] = useState(initialBase);
  const [head, setHead] = useState(initialHead);
  const [tab, setTab] = useState<"files" | "ahead" | "behind">("files");
  const [result, setResult] = useState<Comparison | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<string | null>(null);
  const [diff, setDiff] = useState<FileDiff | null>(null);

  useEffect(() => {
    let cancelled = false;
    setResult(null); setError(null); setFile(null);
    api.compareRefs(repoPath, base, head)
      .then((r) => { if (!cancelled) setResult(r); })
      .catch((e) => { if (!cancelled) setError(String(e)); });
    return () => { cancelled = true; };
  }, [repoPath, base, head]);

  useEffect(() => {
    let cancelled = false;
    setDiff(null);
    if (file) {
      api.getRangeDiff(repoPath, base, head, file)
        .then((d) => { if (!cancelled) setDiff(d[0] ?? null); })
        .catch((e) => { if (!cancelled) setError(String(e)); });
    }
    return () => { cancelled = true; };
  }, [repoPath, base, head, file]);

  const names = branches.filter((b) => !b.name.endsWith("/HEAD")).map((b) => b.name);
  const picker = (value: string, onChange: (v: string) => void) => (
    <select className="form-input" value={value} onChange={(e) => onChange(e.target.value)}>
      {!names.includes(value) && <option value={value}>{value.slice(0, 10)}</option>}
      {names.map((n) => <option key={n} value={n}>{n}</option>)}
    </select>
  );
  const commits = tab === "ahead" ? result?.ahead : result?.behind;

  return (
    <ModalOverlay onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal tool-modal wide">
        <div className="modal-header">
          <GitCompare size={14} /> <span>Compare</span>
          <button className="icon-btn" onClick={onClose}><X size={14} /></button>
        </div>
        <div className="compare-bar">
          <span className="form-label">Base</span>{picker(base, setBase)}
          <button className="icon-btn" title="Swap" onClick={() => { setBase(head); setHead(base); }}><ArrowLeftRight size={13} /></button>
          <span className="form-label">Compare</span>{picker(head, setHead)}
        </div>
        <div className="compare-tabs">
          <button className={tab === "files" ? "active" : ""} onClick={() => setTab("files")}>Changed files ({result?.files.length ?? "…"})</button>
          <button className={tab === "ahead" ? "active" : ""} onClick={() => setTab("ahead")}>Ahead ({result?.ahead_count ?? "…"})</button>
          <button className={tab === "behind" ? "active" : ""} onClick={() => setTab("behind")}>Behind ({result?.behind_count ?? "…"})</button>
        </div>
        {error ? <div className="empty-state"><p>{error}</p></div>
          : !result ? <div className="loading-overlay"><div className="spinner" /></div>
          : tab === "files" ? (
            <div className="commit-detail-body">
              <div className="commit-files-panel">
                {result.files.length === 0 && <div className="empty-files">No differences</div>}
                {result.files.map((f) => (
                  <div key={f.path} className={`file-item ${file === f.path ? "selected" : ""}`} onClick={() => setFile(f.path)} title={f.path}>
                    <span className={`status-badge status-${f.status}`}>{f.status[0].toUpperCase()}</span>
                    <span className="file-path">{f.path}</span>
                  </div>
                ))}
              </div>
              <div className="diff-panel">
                {diff ? <DiffViewer diff={diff} /> : <div className="empty-state"><p>Select a file to view its diff</p></div>}
              </div>
            </div>
          ) : (
            <div className="modal-body">
              {commits!.length === 0 && <div className="empty-state"><p>No commits</p></div>}
              {commits!.map((c) => (
                <div key={c.oid} className="history-row" onClick={() => { onSelectCommit(c); onClose(); }}>
                  <span className="monospace history-hash">{c.short_oid}</span>
                  <span className="history-msg">{c.message}</span>
                  <span className="history-author">{c.author_name}</span>
                  <span className="history-date">{new Date(c.timestamp * 1000).toLocaleDateString()}</span>
                </div>
              ))}
            </div>
          )}
      </div>
    </ModalOverlay>
  );
}
