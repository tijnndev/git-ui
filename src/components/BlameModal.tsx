import { useEffect, useState } from "react";
import { FixedSizeList } from "react-window";
import AutoSizer from "react-virtualized-auto-sizer";
import { UserSearch, X } from "lucide-react";
import type { BlameLine } from "../types";
import * as api from "../api";
import ModalOverlay from "./ModalOverlay";

interface Props {
  repoPath: string;
  filePath: string;
  rev?: string;
  onClose: () => void;
  onSelectOid: (oid: string) => void;
}

const isLocal = (l: BlameLine) => /^0+$/.test(l.oid);

export default function BlameModal({ repoPath, filePath, rev, onClose, onSelectOid }: Props) {
  const [lines, setLines] = useState<BlameLine[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.getBlame(repoPath, filePath, rev).then(setLines).catch((e) => setError(String(e)));
  }, [repoPath, filePath, rev]);

  return (
    <ModalOverlay onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal tool-modal wide">
        <div className="modal-header">
          <UserSearch size={14} /> <span>Blame - <span className="monospace">{filePath}</span></span>
          <button className="icon-btn" onClick={onClose}><X size={14} /></button>
        </div>
        <div className="blame-body">
          {error ? <div className="empty-state"><p>{error}</p></div>
            : !lines ? <div className="loading-overlay"><div className="spinner" /></div>
            : (
              <AutoSizer>
                {({ height, width }: { height: number; width: number }) => (
                  <FixedSizeList height={height} width={width} itemCount={lines.length} itemSize={20}>
                    {({ index, style }) => {
                      const l = lines[index];
                      const first = index === 0 || lines[index - 1].oid !== l.oid;
                      const local = isLocal(l);
                      return (
                        <div style={style} className={`blame-line${first ? " first" : ""}`}>
                          <button
                            className="blame-info"
                            disabled={local}
                            title={local ? "Not committed yet" : `${l.summary}\n${l.author}, ${new Date(l.timestamp * 1000).toLocaleString()}`}
                            onClick={() => { onSelectOid(l.oid); onClose(); }}
                          >
                            {first && (local ? "Not committed yet" : (
                              <><span className="history-hash">{l.oid.slice(0, 7)}</span> {l.author}<span className="blame-date">{new Date(l.timestamp * 1000).toLocaleDateString()}</span></>
                            ))}
                          </button>
                          <span className="diff-lineno">{l.line}</span>
                          <span className="blame-content">{l.content}</span>
                        </div>
                      );
                    }}
                  </FixedSizeList>
                )}
              </AutoSizer>
            )}
        </div>
      </div>
    </ModalOverlay>
  );
}
