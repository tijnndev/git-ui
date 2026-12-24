import { useEffect, useMemo, useState } from "react";
import { Check, ExternalLink } from "lucide-react";
import type { ConflictFile, RepoState } from "../types";
import * as api from "../api";
import { buildResolution, parseConflicts, sideLabels, type Choice } from "../conflicts";

interface Props {
  repoPath: string;
  filePath: string;
  operation: RepoState["operation"] | undefined;
  editor: string;
  /** Runs an action, reports errors and refreshes. */
  run: (action: () => Promise<unknown>, success?: string) => Promise<boolean>;
}

const CONTEXT = 4;

export default function ConflictView({ repoPath, filePath, operation, editor, run }: Props) {
  const [file, setFile] = useState<ConflictFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [choices, setChoices] = useState<(Choice | undefined)[]>([]);

  useEffect(() => {
    let cancelled = false;
    const load = () => api.getConflict(repoPath, filePath).then(
      (f) => {
        if (cancelled) return;
        // Keep the choices unless the file really changed (e.g. edited externally).
        setFile((prev) => {
          if (prev && prev.path === f.path && prev.content === f.content) return prev;
          setChoices([]);
          return f;
        });
        setError(null);
      },
      (e) => { if (!cancelled) setError(String(e)); },
    );
    void load();
    window.addEventListener("focus", load);
    return () => { cancelled = true; window.removeEventListener("focus", load); };
  }, [repoPath, filePath]);

  const segments = useMemo(() => (file?.content == null ? null : parseConflicts(file.content)), [file]);
  const total = segments?.filter((s) => s.type === "conflict").length ?? 0;
  const decided = choices.filter(Boolean).length;
  const labels = sideLabels(operation);

  if (error) return <div className="empty-state"><p>{error}</p></div>;
  if (!file) return <div className="loading-overlay"><div className="spinner" /></div>;

  const wholeFile = (side: "ours" | "theirs", exists: boolean) => (
    <button
      className="btn-secondary"
      onClick={() => void run(() => api.resolveWithSide(repoPath, [filePath], side), `Resolved ${filePath}`)}
    >
      {labels[side]}{exists ? "" : " (deletes the file)"}
    </button>
  );

  const choose = (index: number, choice: Choice) =>
    setChoices((c) => { const next = [...c]; next[index] = choice; return next; });

  let conflictIndex = -1;
  return (
    <div className="conflict-view">
      <div className="conflict-toolbar">
        <span className="conflict-count">
          {segments && total > 0 ? `${decided} of ${total} conflicts decided` : "Whole file"}
        </span>
        {wholeFile("ours", file.has_ours)}
        {wholeFile("theirs", file.has_theirs)}
        <button className="btn-secondary" onClick={() => void run(() => api.openInEditor(repoPath, filePath, editor))}>
          <ExternalLink size={12} /> Open in editor
        </button>
        {segments && total > 0 && (
          <button
            className="btn-primary"
            disabled={decided < total}
            onClick={() => void run(
              () => api.saveResolution(repoPath, filePath, file.content!, buildResolution(segments, choices)),
              `Resolved ${filePath}`,
            )}
          >
            <Check size={12} /> Save and mark resolved
          </button>
        )}
        {segments && total === 0 && file.has_ours && file.has_theirs && (
          <button className="btn-primary" onClick={() => void run(() => api.stageFiles(repoPath, [filePath]), `Resolved ${filePath}`)}>
            <Check size={12} /> Mark resolved
          </button>
        )}
      </div>

      {!segments ? (
        <div className="empty-state">
          <p>{file.content == null
            ? "This file is binary or was deleted on one side. Choose which version to keep."
            : "The conflict markers in this file are incomplete. Fix them in your editor or choose one version."}</p>
        </div>
      ) : (
        <div className="conflict-body">
          {segments.map((s, i) => {
            if (s.type === "text") {
              const hidden = s.lines.length - CONTEXT * 2;
              const lines = hidden > 0
                ? [...s.lines.slice(0, i === 0 ? 0 : CONTEXT), null, ...s.lines.slice(i === segments.length - 1 ? s.lines.length : -CONTEXT)]
                : s.lines;
              return lines.map((l, li) => (
                <div key={`${i}-${li}`} className={l === null ? "conflict-gap" : "conflict-line"}>{l === null ? "⋯" : l || " "}</div>
              ));
            }
            const index = ++conflictIndex;
            const choice = choices[index];
            const block = (side: "ours" | "theirs", lines: string[], label: string) => (
              <div className={`conflict-side ${side}${choice && choice !== side && choice !== "both" ? " rejected" : ""}`}>
                <div className="conflict-side-label">{side === "ours" ? "Current" : "Incoming"}{label && ` · ${label}`}</div>
                {lines.length === 0 ? <div className="conflict-line conflict-empty">(no lines)</div>
                  : lines.map((l, li) => <div key={li} className="conflict-line">{l || " "}</div>)}
              </div>
            );
            return (
              <div key={i} className={`conflict-block${choice ? " decided" : ""}`}>
                <div className="conflict-actions">
                  {(["ours", "theirs", "both"] as const).map((c) => (
                    <button key={c} className={choice === c ? "active" : ""} onClick={() => choose(index, c)}>
                      {c === "ours" ? "Accept current" : c === "theirs" ? "Accept incoming" : "Accept both"}
                    </button>
                  ))}
                </div>
                {block("ours", s.ours, s.oursLabel)}
                {block("theirs", s.theirs, s.theirsLabel)}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
