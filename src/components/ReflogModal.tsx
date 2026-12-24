import { useEffect, useState } from "react";
import { GitBranch, History, Undo2, X } from "lucide-react";
import type { ReflogEntry } from "../types";
import * as api from "../api";
import { useDialogs } from "../dialogs";
import type { useGitAction } from "../useGitAction";
import ModalOverlay from "./ModalOverlay";

interface Props {
  repoPath: string;
  run: ReturnType<typeof useGitAction>;
  onClose: () => void;
}

/** Every position HEAD has had, to undo a reset, rebase, merge or lost commit. */
export default function ReflogModal({ repoPath, run, onClose }: Props) {
  const [entries, setEntries] = useState<ReflogEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { confirm, prompt } = useDialogs();

  useEffect(() => {
    api.getReflog(repoPath).then(setEntries).catch((e) => setError(String(e)));
  }, [repoPath]);

  const restore = async (e: ReflogEntry) => {
    const ok = await confirm({
      title: "Go back to this point",
      message: `Move the current branch to ${e.short_oid} ("${e.message}")? Uncommitted changes are kept; git refuses if they would be overwritten. You can undo this from the same list.`,
      confirmLabel: "Go back",
    });
    if (ok && await run(() => api.resetToCommit(repoPath, e.oid, "keep"), `Moved to ${e.short_oid}`)) onClose();
  };

  const branch = async (e: ReflogEntry) => {
    const v = await prompt({
      title: `New branch at ${e.short_oid}`, confirmLabel: "Create branch",
      fields: [{ key: "name", label: "Branch name", required: true }],
    });
    if (v && await run(() => api.createBranch(repoPath, v.name, e.oid), `Branch "${v.name}" created`)) onClose();
  };

  return (
    <ModalOverlay onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal tool-modal">
        <div className="modal-header">
          <History size={14} /> <span>Undo history (reflog)</span>
          <button className="icon-btn" onClick={onClose}><X size={14} /></button>
        </div>
        <div className="modal-body">
          {error ? <div className="empty-state"><p>{error}</p></div>
            : !entries ? <div className="loading-overlay"><div className="spinner" /></div>
            : entries.length === 0 ? <div className="empty-state"><p>No history yet</p></div>
            : entries.map((e) => (
              <div key={e.index} className="history-row static">
                <span className="monospace history-hash">{e.short_oid}</span>
                <span className="history-msg" title={e.message}>{e.message}</span>
                <span className="history-date">{new Date(e.timestamp * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                {e.index === 0 ? <span className="badge">now</span> : (
                  <>
                    <button className="icon-btn" title="Go back to this point" onClick={() => void restore(e)}><Undo2 size={13} /></button>
                    <button className="icon-btn" title="Create a branch here" onClick={() => void branch(e)}><GitBranch size={13} /></button>
                  </>
                )}
              </div>
            ))}
        </div>
      </div>
    </ModalOverlay>
  );
}
