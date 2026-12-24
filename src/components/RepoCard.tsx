import { ArrowDown, Check, MoreHorizontal, Pin } from "lucide-react";
import type { RecentRepo } from "../types";

// ── Helpers ────────────────────────────────────────────────────────────────────

/** "git-ui" → GU, "chat.lokalis.ai" → CL, "myApp" → MA, "tesseract" → TE. */
export function repoInitials(name: string): string {
  const words = name.replace(/([a-z])([A-Z])/g, "$1 $2").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const text = words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? name).slice(0, 2);
  return text.toUpperCase();
}

const AVATAR_COLORS = 8;

/** The same name always gets the same colour. */
function avatarColor(name: string): number {
  let hash = 2166136261; // FNV-1a
  for (const c of name) hash = Math.imul(hash ^ c.codePointAt(0)!, 16777619);
  return ((hash ^ (hash >>> 15)) >>> 0) % AVATAR_COLORS;
}

function relativeTime(ts: number, now: number): string {
  const minutes = Math.floor((now - ts) / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  const sameYear = new Date(ts).getFullYear() === new Date(now).getFullYear();
  return new Date(ts).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: sameYear ? undefined : "numeric" });
}

// ── Card ───────────────────────────────────────────────────────────────────────

interface Props {
  repo: RecentRepo;
  /** The larger card of "Pick up where you left off". */
  large?: boolean;
  categoryName?: string;
  /** Fetched commits that can be pulled. */
  behind: number;
  now: number;
  selected: boolean;
  /** Some card is selected: a click selects instead of opens. */
  selecting: boolean;
  onOpen: () => void;
  onToggleSelect: () => void;
  onMenu: (e: React.MouseEvent) => void;
}

export default function RepoCard({ repo, large, categoryName, behind, now, selected, selecting, onOpen, onToggleSelect, onMenu }: Props) {
  const time = relativeTime(repo.lastOpened, now);
  const dirty = !!repo.hasLocalChanges;
  const pull = behind > 0 && (
    <span className="repo-behind" title={`${behind} commit${behind === 1 ? "" : "s"} to pull`}><ArrowDown size={11} />{behind}</span>
  );

  return (
    <div
      className={`repo-card${large ? " large" : ""}${selected ? " selected" : ""}${selecting ? " selecting" : ""}`}
      data-path={repo.path}
      role="button"
      tabIndex={0}
      aria-pressed={selecting ? selected : undefined}
      onClick={(e) => (selecting || e.ctrlKey || e.metaKey ? onToggleSelect() : onOpen())}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter") onOpen();
        if (e.key === " ") { e.preventDefault(); onToggleSelect(); }
      }}
      onContextMenu={onMenu}
    >
      <div className="repo-card-main">
        <button
          type="button"
          tabIndex={-1}
          className={`repo-avatar avatar-${avatarColor(repo.name)}`}
          title={selected ? "Deselect" : "Select"}
          aria-label={`${selected ? "Deselect" : "Select"} ${repo.name}`}
          onClick={(e) => { e.stopPropagation(); onToggleSelect(); }}
        >
          <span className="repo-avatar-text">{repoInitials(repo.name)}</span>
          <span className="repo-avatar-check"><Check size={large ? 18 : 15} strokeWidth={3} /></span>
        </button>
        <div className="repo-card-info">
          <div className="repo-card-name">
            <span title={repo.name}>{repo.name}</span>
            {repo.pinned && <Pin size={11} className="repo-pin" aria-label="Pinned" />}
          </div>
          <div className="repo-card-sub">{large ? categoryName ?? "Uncategorized" : time}</div>
        </div>
        {!large && (pull || dirty) && (
          <div className="repo-card-state">
            {pull}
            {dirty && <span className="repo-dirty">Uncommitted</span>}
          </div>
        )}
        <button type="button" tabIndex={-1} className="icon-btn repo-more" title="More actions" aria-label={`More actions for ${repo.name}`} onClick={onMenu}>
          <MoreHorizontal size={15} />
        </button>
      </div>
      {large && (
        <div className="repo-card-footer">
          <span className={dirty ? "repo-dirty" : undefined}>{dirty ? "Uncommitted changes" : "No local changes"}</span>
          {pull}
          <span className="repo-card-time">{time}</span>
        </div>
      )}
    </div>
  );
}
