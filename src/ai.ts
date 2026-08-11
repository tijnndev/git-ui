import type { AppSettings } from "./settings";
import type { FileDiff, FileStatus } from "./types";

export function chatCompletionsUrl(baseUrl: string): string {
  let base = baseUrl.trim().replace(/\/+$/, "");
  if (!base) return "";
  if (base.endsWith("/chat/completions")) return base;
  if (base.endsWith("/v1")) return `${base}/chat/completions`;
  return `${base}/v1/chat/completions`;
}

export function fileDiffsToPatch(diffs: FileDiff[], maxChars = 24_000): string {
  const parts: string[] = [];
  let used = 0;
  for (const file of diffs) {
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

  const fileList = staged.map((f) => `- ${f.path} (${f.status})`).join("\n");
  const patch = fileDiffsToPatch(diffs);
  const userContent =
    `Staged files:\n${fileList}\n\n` +
    (patch
      ? `Staged diff:\n\`\`\`diff\n${patch}\n\`\`\`\n`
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
        {
          role: "system",
          content:
            "You write concise git commit messages for staged changes. " +
            "Reply with ONLY the commit message text — no quotes, no markdown fences, no preamble. " +
            "First line: short subject (<=72 chars). Optionally a blank line then 1–3 short body lines. " +
            "Focus on why/what changed; do not invent files that are not staged.",
        },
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
