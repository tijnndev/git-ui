import type { AppSettings } from "./settings";
import type { FileDiff, FileStatus } from "./types";

export function chatCompletionsUrl(baseUrl: string): string {
  let base = baseUrl.trim().replace(/\/+$/, "");
  if (!base) return "";
  if (base.endsWith("/chat/completions")) return base;
  if (base.endsWith("/v1")) return `${base}/chat/completions`;
  return `${base}/v1/chat/completions`;
}

/** Lower = more important for commit-message context. */
function diffPriority(path: string): number {
  const p = path.replace(/\\/g, "/").toLowerCase();
  if (
    p.endsWith("package-lock.json") ||
    p.endsWith("yarn.lock") ||
    p.endsWith("pnpm-lock.yaml") ||
    p.endsWith("cargo.lock") ||
    p.includes("/gen/schemas/") ||
    p.endsWith(".lock")
  ) {
    return 100;
  }
  if (
    /(^|\/)(package\.json|cargo\.toml|tauri\.conf\.json)$/.test(p) ||
    p.includes("/capabilities/")
  ) {
    return 40;
  }
  if (p.includes("/styles/") || p.endsWith(".css")) return 20;
  if (/\.(tsx?|jsx?|rs|go|py)$/.test(p)) return 0;
  return 10;
}

export function fileDiffsToPatch(diffs: FileDiff[], maxChars = 24_000): string {
  const ordered = [...diffs].sort((a, b) => diffPriority(a.path) - diffPriority(b.path));
  const parts: string[] = [];
  let used = 0;
  for (const file of ordered) {
    const hunkText = file.hunks
      .map((h) => {
        const lines = h.lines
          .map((l) => `${l.origin === " " ? " " : l.origin}${l.content}`)
          .join("\n");
        return `${h.header}\n${lines}`;
      })
      .join("\n");
    const block = `diff -- ${file.path}\n${hunkText}\n`;
    if (used + block.length > maxChars) {
      parts.push("…(diff truncated)");
      break;
    }
    parts.push(block);
    used += block.length;
  }
  return parts.join("\n");
}

export function sanitizeGeneratedMessage(raw: string): string {
  let text = raw.trim();
  if (text.startsWith("```")) {
    text = text.replace(/^```[a-zA-Z]*\n?/, "").replace(/\n?```$/, "").trim();
  }
  const lower = text.toLowerCase();
  for (const prefix of ["commit message:", "message:", "subject:", "summary:"]) {
    if (lower.startsWith(prefix)) {
      text = text.slice(prefix.length).trim();
      break;
    }
  }
  return text.replace(/^["'`]+|["'`]+$/g, "").trim();
}

export function splitCommitMessage(message: string): { title: string; description: string } {
  const cleaned = sanitizeGeneratedMessage(message);
  const idx = cleaned.indexOf("\n");
  if (idx < 0) return { title: cleaned, description: "" };
  const title = cleaned.slice(0, idx).trim();
  const description = cleaned.slice(idx + 1).replace(/^\n+/, "").trim();
  return { title, description };
}

const SYSTEM_PROMPT =
  "You write git commit messages for staged changes.\n" +
  "Reply with ONLY the commit message — no quotes, markdown fences, labels, or preamble.\n" +
  "Format: imperative subject line (<=72 chars), then optionally a blank line and 1–3 short body lines.\n" +
  "\n" +
  "Prioritize the user-facing intent / product change. Lead with features, fixes, or behavior.\n" +
  "Treat version bumps, lockfiles, generated schemas, and dependency pins as supporting detail — " +
  "mention them only briefly in the body if useful, never as the subject unless that is the only change.\n" +
  "Do not list every touched file or package. Do not invent files that are not staged.\n" +
  "If several themes appear, pick the primary one for the subject and fold the rest into the body.";

export async function generateCommitMessage(
  settings: Pick<AppSettings, "aiBaseUrl" | "aiApiKey">,
  staged: FileStatus[],
  diffs: FileDiff[],
): Promise<{ title: string; description: string }> {
  const url = chatCompletionsUrl(settings.aiBaseUrl);
  if (!url) {
    throw new Error("Configure an AI base URL in Settings → AI.");
  }
  if (staged.length === 0) {
    throw new Error("Stage at least one file first.");
  }

  const orderedFiles = [...staged].sort((a, b) => diffPriority(a.path) - diffPriority(b.path));
  const fileList = orderedFiles.map((f) => `- ${f.path} (${f.status})`).join("\n");
  const patch = fileDiffsToPatch(diffs);
  const userContent =
    "Write a commit message for these staged changes.\n" +
    "Focus on what the change accomplishes for the product, not packaging noise.\n\n" +
    `Staged files (most relevant first):\n${fileList}\n\n` +
    (patch
      ? `Staged diff (source files first; lockfiles may be truncated):\n\`\`\`diff\n${patch}\n\`\`\`\n`
      : "(No textual staged patch available — infer from the file list.)\n");

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const key = settings.aiApiKey.trim();
  if (key) headers.Authorization = `Bearer ${key}`;

  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: "default",
      temperature: 0.2,
      max_tokens: 220,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: userContent },
      ],
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`AI request failed (${res.status}): ${body.slice(0, 240) || res.statusText}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string }; text?: string }>;
  };
  const content =
    data.choices?.[0]?.message?.content ??
    data.choices?.[0]?.text ??
    "";
  if (!String(content).trim()) {
    throw new Error("Model returned an empty commit message.");
  }
  return splitCommitMessage(String(content));
}
