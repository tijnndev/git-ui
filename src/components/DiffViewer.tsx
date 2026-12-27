import { useCallback, useEffect, useState } from "react";
import { Copy, Minus, Plus, Undo2 } from "lucide-react";
import type { DiffHunk, FileDiff } from "../types";
import type { LineAction } from "../api";
import { useContextMenu } from "./ContextMenu";

interface Props {
  diff: FileDiff;
  /** Makes the diff interactive: hunks and single lines can be (un)staged or discarded. */
  editable?: {
    staged: boolean;
    onApply: (hunk: DiffHunk, lines: number[], action: LineAction) => void;
  };
}

const changedLines = (hunk: DiffHunk) =>
  hunk.lines.flatMap((l, i) => (l.origin === " " ? [] : [i]));

export default function DiffViewer({ diff, editable }: Props) {
  // Lines can only be combined within one hunk.
  const [selection, setSelection] = useState<{ hunk: number; lines: Set<number>; last: number } | null>(null);

  useEffect(() => setSelection(null), [diff]);

  const toggleLine = useCallback((hi: number, li: number, extend: boolean) => {
    setSelection((prev) => {
      const same = prev?.hunk === hi ? prev : null;
      const lines = new Set(same?.lines);
      if (extend && same) {
        const [from, to] = [Math.min(same.last, li), Math.max(same.last, li)];
        for (let i = from; i <= to; i++) if (diff.hunks[hi].lines[i].origin !== " ") lines.add(i);
      } else if (!lines.delete(li)) {
        lines.add(li);
      }
      return lines.size ? { hunk: hi, lines, last: li } : null;
    });
  }, [diff]);

  const canEdit = !!editable && !diff.binary && !diff.lossy;
  // Restoring part of a deleted file is not something git can express.
  const canSelectLines = canEdit && !(diff.status === "deleted" && editable.staged);
  const canDiscard = canEdit && !editable.staged && diff.status !== "deleted";
  const mainAction: LineAction = editable?.staged ? "unstage" : "stage";
  const mainLabel = editable?.staged ? "Unstage" : "Stage";
  const MainIcon = editable?.staged ? Minus : Plus;

  const openLineMenu = useContextMenu((hunk: DiffHunk, li: number) => {
    // After a change to the file, the line numbers point to other lines.
    const hi = diff.hunks.indexOf(hunk);
    if (!canEdit || hi < 0) return null;
    const line = hunk.lines[li];
    const isSelected = selection?.hunk === hi && selection.lines.has(li);
    const lines = isSelected ? [...selection.lines] : line.origin === " " ? [] : [li];
    const n = lines.length;
    const what = n === 1 ? "line" : `${n} lines`;
    return { items: [
      canSelectLines && n > 0 && {
        label: `${mainLabel} ${what}`, icon: <MainIcon size={13} />,
        onClick: () => editable.onApply(hunk, lines, mainAction),
      },
      { label: `${mainLabel} hunk`, icon: <MainIcon size={13} />, onClick: () => editable.onApply(hunk, changedLines(hunk), mainAction) },
      "separator",
      canDiscard && n > 0 && {
        label: `Discard ${what}…`, icon: <Undo2 size={13} />, danger: true,
        onClick: () => editable.onApply(hunk, lines, "discard"),
      },
      canDiscard && {
        label: "Discard hunk…", icon: <Undo2 size={13} />, danger: true,
        onClick: () => editable.onApply(hunk, changedLines(hunk), "discard"),
      },
      "separator",
      { label: "Copy line", icon: <Copy size={13} />, onClick: () => void navigator.clipboard.writeText(line.content) },
    ] };
  });

  return (
    <div className="diff-viewer">
      <div className="diff-file-header">{diff.path}</div>
      {diff.hunks.length === 0 && (
        <div className="empty-files">{diff.binary ? "Binary file - no text diff available" : "No text changes (empty file or only file mode changed)"}</div>
      )}
      {canSelectLines && diff.hunks.length > 0 && (
        <div className="diff-tip">Click line numbers to select single lines, Shift+click for a range.</div>
      )}
      {diff.hunks.map((hunk, hi) => {
        const picked = selection?.hunk === hi ? [...selection.lines] : null;
        const lines = picked ?? changedLines(hunk);
        const what = picked ? `${picked.length} line${picked.length === 1 ? "" : "s"}` : "hunk";
        return (
          <div key={hi} className="diff-hunk">
            <div className="diff-hunk-header">
              <span className="diff-hunk-range">{hunk.header}</span>
              {canEdit && (
                <span className="diff-hunk-actions">
                  {canDiscard && (
                    <button className="danger" onClick={() => editable.onApply(hunk, lines, "discard")}>
                      <Undo2 size={11} /> Discard {what}
                    </button>
                  )}
                  <button onClick={() => editable.onApply(hunk, lines, mainAction)}>
                    <MainIcon size={11} /> {mainLabel} {what}
                  </button>
                </span>
              )}
            </div>
            <div className="diff-lines">
              {hunk.lines.map((line, li) => {
                const changed = line.origin !== " ";
                const cls = line.origin === "+" ? "diff-add" : line.origin === "-" ? "diff-del" : "diff-ctx";
                const selectable = canSelectLines && changed;
                const selected = !!picked && selection!.lines.has(li);
                return (
                  <div
                    key={li}
                    className={`diff-line ${cls}${selected ? " diff-selected" : ""}`}
                    // With text selected, the webview's own menu offers copy.
                    onContextMenu={canEdit ? (e) => { if (!window.getSelection()?.toString()) openLineMenu(e, hunk, li); } : undefined}
                  >
                    <span
                      className={`diff-gutter${selectable ? " selectable" : ""}`}
                      onMouseDown={selectable ? (e) => e.preventDefault() : undefined}
                      onClick={selectable ? (e) => toggleLine(hi, li, e.shiftKey) : undefined}
                    >
                      <span className="diff-lineno old">{line.old_lineno ?? ""}</span>
                      <span className="diff-lineno new">{line.new_lineno ?? ""}</span>
                      <span className="diff-origin" aria-hidden="true" />
                    </span>
                    <span className="diff-content">
                      {line.content}
                      {line.no_newline && <span className="diff-no-newline" title="No newline at end of file"> ⊘</span>}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
