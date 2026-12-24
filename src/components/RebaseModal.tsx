import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Edit3, ListOrdered, X } from "lucide-react";
import type { RebaseAction, RebaseCommit, RebaseStep } from "../types";
import * as api from "../api";
import { useDialogs } from "../dialogs";
import ModalOverlay from "./ModalOverlay";

interface Props {
  repoPath: string;
  fromOid: string;
  onClose: () => void;
  onStart: (steps: RebaseStep[]) => void;
}

interface Row extends RebaseCommit { action: RebaseAction; newMessage: string | null }

const ACTIONS: { value: RebaseAction; label: string }[] = [
  { value: "pick", label: "Keep" },
  { value: "squash", label: "Squash into previous (join messages)" },
  { value: "fixup", label: "Squash into previous (drop message)" },
  { value: "drop", label: "Remove commit" },
];

/** Interactive rebase: reorder, squash, reword and drop commits. Oldest commit on top. */
export default function RebaseModal({ repoPath, fromOid, onClose, onStart }: Props) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { prompt } = useDialogs();

  useEffect(() => {
    api.getRebaseCommits(repoPath, fromOid)
      .then((cs) => setRows(cs.map((c) => ({ ...c, action: "pick", newMessage: null }))))
      .catch((e) => setError(String(e)));
  }, [repoPath, fromOid]);

  const update = (i: number, change: Partial<Row>) =>
    setRows((rs) => rs!.map((r, j) => (j === i ? { ...r, ...change } : r)));

  const move = (i: number, by: -1 | 1) => setRows((rs) => {
    const next = [...rs!];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    return next;
  });

  const reword = async (i: number) => {
    const row = rows![i];
    const v = await prompt({
      title: `Message of ${row.short_oid}`,
      confirmLabel: "Save",
      fields: [{ key: "message", label: "Commit message", value: row.newMessage ?? row.message, multiline: true, required: true }],
    });
    if (v) update(i, { newMessage: v.message === row.message ? null : v.message });
  };

  const firstKept = rows?.find((r) => r.action !== "drop");
  const problem = !rows ? null
    : !firstKept ? "Keep at least one commit."
    : firstKept.action !== "pick" ? "The first commit cannot be squashed: there is nothing before it."
    : null;

  return (
    <ModalOverlay>
      <div className="modal tool-modal">
        <div className="modal-header">
          <ListOrdered size={14} /> <span>Interactive rebase</span>
          <button className="icon-btn" onClick={onClose}><X size={14} /></button>
        </div>
        <div className="modal-body">
          {error ? <div className="empty-state"><p>{error}</p></div>
            : !rows ? <div className="loading-overlay"><div className="spinner" /></div>
            : rows.map((r, i) => (
              <div key={r.oid} className={`rebase-row action-${r.action}`}>
                <button className="icon-btn" disabled={i === 0} onClick={() => move(i, -1)} title="Move up"><ArrowUp size={12} /></button>
                <button className="icon-btn" disabled={i === rows.length - 1} onClick={() => move(i, 1)} title="Move down"><ArrowDown size={12} /></button>
                <select className="form-input rebase-action" value={r.action} onChange={(e) => update(i, { action: e.target.value as RebaseAction })}>
                  {ACTIONS.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
                </select>
                <span className="monospace history-hash">{r.short_oid}</span>
                <span className="history-msg">{(r.newMessage ?? r.message).split("\n")[0]}{r.newMessage && <em> (edited)</em>}</span>
                <span className="history-author">{r.author_name}</span>
                <button className="icon-btn" disabled={r.action !== "pick"} onClick={() => void reword(i)} title="Edit message"><Edit3 size={12} /></button>
              </div>
            ))}
        </div>
        <div className="modal-footer">
          <span className="tool-modal-note">{problem ?? "Oldest commit first. This rewrites history: commits that are already pushed need a force-push afterwards."}</span>
          <button className="btn-secondary" onClick={onClose}>Cancel</button>
          <button
            className="btn-primary"
            disabled={!rows || !!problem}
            onClick={() => onStart(rows!.map((r) => ({ oid: r.oid, action: r.action, message: r.action === "pick" ? r.newMessage : null })))}
          >
            Start rebase
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
}
