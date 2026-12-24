import { GitMerge, KeyRound, Play, SkipForward, XCircle } from "lucide-react";
import type { RepoState } from "../types";
import * as api from "../api";
import { useDialogs } from "../dialogs";
import type { useGitAction } from "../useGitAction";

interface Props {
  repoPath: string;
  state: RepoState;
  run: ReturnType<typeof useGitAction>;
}

const NAMES: Record<RepoState["operation"], string> = {
  none: "", merge: "Merge", rebase: "Rebase", "cherry-pick": "Cherry-pick", revert: "Revert", bisect: "Bisect", am: "Applying patches",
};

/** Shows an unfinished merge / rebase / cherry-pick / revert and lets the user finish it. */
export default function RepoBanner({ repoPath, state, run }: Props) {
  const { confirm } = useDialogs();
  const { operation, conflicts, step, total } = state;
  const name = NAMES[operation];

  const abort = async () => {
    const ok = await confirm({
      title: `Abort ${name.toLowerCase()}`,
      message: `Go back to the state before the ${name.toLowerCase()}? Conflicts you already resolved are lost.`,
      confirmLabel: "Abort", danger: true,
    });
    if (ok) await run(() => api.operationAction(repoPath, "abort"), `${name} aborted`);
  };

  const removeSecret = async (remote: string) => {
    const ok = await confirm({
      title: "Remove stored token",
      message: `The URL of "${remote}" in .git/config contains a token in plain text. Remove it? From then on the matching account from Settings → GitHub Accounts is used, so make sure it is listed there.`,
      confirmLabel: "Remove token",
    });
    if (ok) await run(() => api.stripRemoteSecret(repoPath, remote), "Token removed from .git/config");
  };

  return (
    <>
      {(operation !== "none" || conflicts > 0) && (
        <div className="repo-banner">
          <GitMerge size={14} />
          <span className="repo-banner-text">
            {operation !== "none" && <strong>{name} in progress{step && total ? ` (${step}/${total})` : ""}</strong>}
            <span>
              {conflicts > 0
                ? `${conflicts} file${conflicts === 1 ? "" : "s"} with conflicts left`
                : operation === "bisect" ? "Continue in the terminal, or stop here" : "No conflicts left. Continue to finish"}
            </span>
          </span>
          {operation !== "none" && operation !== "bisect" && (
            <button className="btn-primary" disabled={conflicts > 0} onClick={() => void run(() => api.operationAction(repoPath, "continue"), `${name} continued`)}>
              <Play size={12} /> Continue
            </button>
          )}
          {operation !== "none" && operation !== "bisect" && operation !== "merge" && (
            <button className="btn-secondary" onClick={() => void run(() => api.operationAction(repoPath, "skip"), "Commit skipped")}>
              <SkipForward size={12} /> Skip commit
            </button>
          )}
          {operation !== "none" && (
            <button className="btn-secondary" onClick={() => void abort()}><XCircle size={12} /> Abort</button>
          )}
        </div>
      )}
      {state.remotes_with_secret.map((remote) => (
        <div key={remote} className="repo-banner">
          <KeyRound size={14} />
          <span className="repo-banner-text"><span>The token for "{remote}" is stored in plain text in .git/config.</span></span>
          <button className="btn-secondary" onClick={() => void removeSecret(remote)}>Remove token…</button>
        </div>
      ))}
    </>
  );
}
