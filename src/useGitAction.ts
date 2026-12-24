import { useCallback } from "react";
import * as api from "./api";
import { useToast } from "./toast";

/** Runs a git operation, reports the result and always refreshes: a failed merge or
 *  rebase also changes the repository. Resolves to whether it succeeded. */
export function useGitAction(repoPath: string, onRefresh: () => void) {
  const toast = useToast();
  return useCallback(async <T,>(
    action: () => Promise<T>,
    success?: string | ((result: T) => string),
  ): Promise<boolean> => {
    try {
      const result = await action();
      const message = typeof success === "function" ? success(result) : success;
      if (message) toast.success(message);
      return true;
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e);
      const conflicts = /conflict/i.test(text)
        ? await api.getRepoState(repoPath).then((s) => s.conflicts, () => 0)
        : 0;
      if (conflicts > 0) {
        toast.warning(`${conflicts} file${conflicts === 1 ? " has" : "s have"} conflicts. Resolve them in the changes panel, then continue.`, 8000);
      } else {
        toast.error(text, 0);
      }
      return false;
    } finally {
      onRefresh();
    }
  }, [repoPath, onRefresh, toast]);
}
