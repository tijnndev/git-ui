import { getCurrentWindow } from "@tauri-apps/api/window";
import { FolderOpen, RefreshCw, Minus, Square, X, GitBranch, LayoutGrid, Settings, Download, Terminal, GitCompare, History } from "lucide-react";
import * as api from "../api";

// Stable reference - created once at module load, not per render
const appWindow = getCurrentWindow();

interface Props {
  title: string;
  repoPath: string | null;
  onOpenRepo: () => void;
  onRefresh: () => void;
  onGoHome: (() => void) | null;
  onOpenSettings: () => void;
  onPull?: () => void;
  onPullMenu?: (e: React.MouseEvent) => void;
  onCompare?: () => void;
  onReflog?: () => void;
  pulling?: boolean;
  pullTooltip?: string;
}

export default function TitleBar({ title, repoPath, onOpenRepo, onRefresh, onGoHome, onOpenSettings, onPull, onPullMenu, onCompare, onReflog, pulling, pullTooltip }: Props) {

  return (
    <div className="titlebar">
      <div className="titlebar-left" data-tauri-drag-region>
        <div className="titlebar-icon">
          <GitBranch size={16} />
        </div>
        <span className="titlebar-title">{title}</span>
      </div>
      {repoPath && (
        <span className="titlebar-path" data-tauri-drag-region title={repoPath}>
          {repoPath}
        </span>
      )}
      <div className="titlebar-drag-fill" data-tauri-drag-region />
      <div className="titlebar-actions">
        {onGoHome && (
          <button className="titlebar-btn" onClick={onGoHome} title="Launchpad">
            <LayoutGrid size={14} />
          </button>
        )}
        {repoPath && (
          <button className="titlebar-btn" onClick={onOpenRepo} title="Open Repository">
            <FolderOpen size={14} />
          </button>
        )}
        {repoPath && onPull && (
          <button className="titlebar-btn" onClick={onPull} onContextMenu={onPullMenu} disabled={pulling} title={`${pullTooltip ?? "Pull"}\nRight-click for more options`}>
            <Download size={14} />
          </button>
        )}
        {repoPath && onCompare && (
          <button className="titlebar-btn" onClick={onCompare} title="Compare branches">
            <GitCompare size={14} />
          </button>
        )}
        {repoPath && onReflog && (
          <button className="titlebar-btn" onClick={onReflog} title="Undo history (reflog)">
            <History size={14} />
          </button>
        )}
        {repoPath && (
          <button className="titlebar-btn" onClick={() => api.openTerminal(repoPath)} title="Open terminal in repo">
            <Terminal size={14} />
          </button>
        )}
        {repoPath && (
          <button className="titlebar-btn" onClick={onRefresh} title="Refresh (Ctrl+R)">
            <RefreshCw size={14} className={pulling ? "spin" : ""} />
          </button>
        )}
        <button className={`titlebar-btn${repoPath ? "" : " quiet"}`} onClick={onOpenSettings} title="Settings">
          <Settings size={14} />
        </button>
      </div>
      <div className="titlebar-controls">
        <button className="win-btn minimize" onMouseDown={(e) => { e.stopPropagation(); appWindow.minimize(); }}>
          <Minus size={10} />
        </button>
        <button className="win-btn maximize" onMouseDown={(e) => { e.stopPropagation(); appWindow.toggleMaximize(); }}>
          <Square size={10} />
        </button>
        <button className="win-btn close" onMouseDown={(e) => { e.stopPropagation(); appWindow.close(); }}>
          <X size={10} />
        </button>
      </div>
    </div>
  );
}
