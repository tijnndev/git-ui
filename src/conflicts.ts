import type { RepoState } from "./types";

export type Segment =
  | { type: "text"; lines: string[] }
  | { type: "conflict"; ours: string[]; theirs: string[]; oursLabel: string; theirsLabel: string };

export type Choice = "ours" | "theirs" | "both";

/** Split a file with conflict markers into segments. Null when the markers are malformed.
 *  Lines keep their "\r", so line endings survive a round trip. */
export function parseConflicts(content: string): Segment[] | null {
  const segments: Segment[] = [];
  let text: string[] = [];
  let conflict: Extract<Segment, { type: "conflict" }> | null = null;
  let side: "ours" | "base" | "theirs" = "ours";

  for (const line of content.split("\n")) {
    const bare = line.replace(/\r$/, "");
    if (/^<{7}( |$)/.test(bare)) {
      if (conflict) return null;
      if (text.length) segments.push({ type: "text", lines: text });
      text = [];
      conflict = { type: "conflict", ours: [], theirs: [], oursLabel: bare.slice(8), theirsLabel: "" };
      side = "ours";
    } else if (conflict && side === "ours" && /^\|{7}( |$)/.test(bare)) {
      side = "base"; // only present with merge.conflictStyle = diff3 / zdiff3
    } else if (conflict && side !== "theirs" && bare === "=======") {
      side = "theirs";
    } else if (conflict && side === "theirs" && /^>{7}( |$)/.test(bare)) {
      conflict.theirsLabel = bare.slice(8);
      segments.push(conflict);
      conflict = null;
    } else if (!conflict) {
      text.push(line);
    } else if (side !== "base") {
      conflict[side].push(line);
    }
  }
  if (conflict) return null;
  if (text.length) segments.push({ type: "text", lines: text });
  return segments;
}

export function buildResolution(segments: Segment[], choices: (Choice | undefined)[]): string {
  let n = 0;
  return segments.flatMap((s) => {
    if (s.type === "text") return s.lines;
    const choice = choices[n++];
    return choice === "both" ? [...s.ours, ...s.theirs] : choice === "theirs" ? s.theirs : s.ours;
  }).join("\n");
}

/** Git swaps the two sides during a rebase: "ours" is then the branch you rebase onto. */
export function sideLabels(operation: RepoState["operation"] | undefined): { ours: string; theirs: string } {
  return operation === "rebase"
    ? { ours: "Use version of the new base", theirs: "Use version of your commit" }
    : { ours: "Use current branch version", theirs: "Use incoming version" };
}
