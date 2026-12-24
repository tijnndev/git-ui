import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RecentRepo } from "./types";
import { getRepoIndicators } from "./api";

const RESCAN_MS = 30_000;
const PARALLEL = Math.min(8, Math.max(2, Math.floor((navigator.hardwareConcurrency || 4) / 2)));

/** Outlives the launchpad, so the numbers are there at once when you come back to it. */
let lastBehind: ReadonlyMap<string, number> = new Map();

/** Keeps the change indicators of all repositories up to date while the launchpad is
 *  open: right away, when the window gets focus, and every 30 seconds. Every result is
 *  shown as soon as it is in, so one slow repository does not hold up the others. */
export function useRepoIndicators(repos: RecentRepo[], onLocalChanges: (path: string, dirty: boolean) => void) {
  const [behind, setBehind] = useState(lastBehind);
  const [scanning, setScanning] = useState(false);
  const paths = useRef<string[]>([]);
  paths.current = repos.map((r) => r.path);
  const report = useRef(onLocalChanges);
  report.current = onLocalChanges;
  const running = useRef(false);
  const again = useRef(false);
  const mounted = useRef(true);

  const scan = useCallback(async (showProgress: boolean) => {
    if (showProgress) setScanning(true);
    if (running.current) { again.current = true; return; }
    running.current = true;
    do {
      again.current = false;
      const queue = [...paths.current];
      const worker = async () => {
        for (let path = queue.shift(); path !== undefined && mounted.current; path = queue.shift()) {
          // A repository that was moved or deleted has nothing to show.
          const result = await getRepoIndicators(path).catch(() => ({ dirty: false, behind: 0 }));
          if (!mounted.current) return;
          report.current(path, result.dirty);
          if ((lastBehind.get(path) ?? 0) !== result.behind) {
            const next = new Map(lastBehind).set(path, result.behind);
            lastBehind = next;
            setBehind(next);
          }
        }
      };
      await Promise.all(Array.from({ length: PARALLEL }, worker));
    } while (again.current && mounted.current);
    running.current = false;
    if (mounted.current) setScanning(false);
  }, []);

  // Also scan when repositories are added; their order does not matter.
  const pathKey = useMemo(() => repos.map((r) => r.path).sort().join("\n"), [repos]);
  useEffect(() => { if (pathKey) void scan(true); }, [pathKey, scan]);

  useEffect(() => {
    mounted.current = true;
    const quiet = () => { if (document.visibilityState === "visible") void scan(false); };
    const timer = setInterval(quiet, RESCAN_MS);
    window.addEventListener("focus", quiet);
    return () => {
      mounted.current = false;
      clearInterval(timer);
      window.removeEventListener("focus", quiet);
    };
  }, [scan]);

  return { behind, scanning, rescan: useCallback(() => void scan(true), [scan]) };
}
