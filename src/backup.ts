// Settings → Export & import: everything needed to continue on another computer, in one
// JSON file. With a password the whole content is encrypted (PBKDF2 + AES-GCM); without
// one it never holds tokens or keys. No Tauri calls here, only the format and the merging.

import type { GitHubAccount } from "./github-accounts";
import type { AppSettings } from "./settings";
import { DEFAULT_SETTINGS } from "./settings";
import type { RecentRepo, RepoCategory } from "./types";

export interface BackupProject {
  path: string;
  name: string;
  pinned: boolean;
  lastOpened: number;
  categoryId: string | null;
  /** Where to clone it from, without credentials. */
  remote: string | null;
}

export interface BackupData {
  /** Home folder of the exporting user, to translate paths. */
  home: string;
  settings: Partial<AppSettings>;
  /** An empty token means: exported without secrets. */
  accounts: GitHubAccount[];
  categories: RepoCategory[];
  projects: BackupProject[];
}

// ── File format ───────────────────────────────────────────────────────────────

const VERSION = 1;
const ITERATIONS = 600_000;

export interface BackupFile {
  app: "git-ui";
  version: number;
  exportedAt: string;
  encryption?: { kdf: "PBKDF2-SHA256"; cipher: "AES-256-GCM"; iterations: number; salt: string; iv: string };
  /** The content itself, or base64 when encrypted. */
  data: unknown;
}

const toBase64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function deriveKey(password: string, salt: BufferSource, iterations: number): Promise<CryptoKey> {
  // The same password can be typed as different Unicode sequences on another system.
  const raw = new TextEncoder().encode(password.normalize("NFC"));
  const base = await crypto.subtle.importKey("raw", raw, "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

/** Without a password, tokens and keys are left out. */
export async function encodeBackup(data: BackupData, password: string | null): Promise<string> {
  const file: BackupFile = { app: "git-ui", version: VERSION, exportedAt: new Date().toISOString(), data: null };
  if (password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(password, salt, ITERATIONS);
    const plain = new TextEncoder().encode(JSON.stringify(data));
    file.encryption = { kdf: "PBKDF2-SHA256", cipher: "AES-256-GCM", iterations: ITERATIONS, salt: toBase64(salt), iv: toBase64(iv) };
    file.data = toBase64(new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain)));
  } else {
    file.data = withoutSecrets(data);
  }
  return JSON.stringify(file, null, 2);
}

function withoutSecrets(data: BackupData): BackupData {
  const { aiApiKey: _, ...settings } = data.settings;
  if (settings.aiBaseUrl) settings.aiBaseUrl = withoutCredentials(settings.aiBaseUrl);
  return { ...data, settings, accounts: data.accounts.map((a) => ({ ...a, token: "" })) };
}

export function parseBackup(text: string): BackupFile {
  const file = JSON.parse(text) as BackupFile;
  if (file?.app !== "git-ui" || typeof file.version !== "number") throw "This is not a Git UI export file.";
  if (file.version > VERSION) throw "This file was made by a newer version of Git UI. Update the app first.";
  return file;
}

export async function decodeBackup(file: BackupFile, password: string): Promise<BackupData> {
  if (!file.encryption) return sanitize(file.data);
  const { iterations, salt, iv } = file.encryption;
  let plain: ArrayBuffer;
  try {
    if (!(iterations > 0 && iterations <= 10_000_000)) throw new Error("iterations");
    const key = await deriveKey(password, fromBase64(salt), iterations);
    plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(iv) }, key, fromBase64(file.data as string));
  } catch {
    throw "Wrong password, or the file is damaged.";
  }
  return sanitize(JSON.parse(new TextDecoder().decode(plain)));
}

/** Keep only what this version knows, with the type it expects. */
function sanitize(raw: unknown): BackupData {
  const obj = (v: unknown) => (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? v.map(obj) : []);
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const data = obj(raw);
  const settings = Object.fromEntries(Object.entries(obj(data.settings)).filter(([key, value]) =>
    Object.keys(DEFAULT_SETTINGS).includes(key) && typeof value === typeof DEFAULT_SETTINGS[key as keyof AppSettings]));
  return {
    home: str(data.home),
    settings: settings as Partial<AppSettings>,
    accounts: list(data.accounts).filter((a) => str(a.id) && str(a.username))
      .map((a) => ({ id: str(a.id), label: str(a.label), username: str(a.username), token: str(a.token) })),
    categories: list(data.categories).filter((c) => str(c.id) && str(c.name))
      .map((c) => ({ id: str(c.id), name: str(c.name), color: str(c.color), accountId: str(c.accountId) || null })),
    projects: list(data.projects).filter((p) => str(p.path)).map((p) => ({
      path: str(p.path),
      name: str(p.name) || folderName(str(p.path)),
      pinned: p.pinned === true,
      lastOpened: typeof p.lastOpened === "number" ? p.lastOpened : 0,
      categoryId: str(p.categoryId) || null,
      remote: str(p.remote) || null,
    })),
  };
}

// ── Remote URLs ───────────────────────────────────────────────────────────────

/** An older version could store a token inside a remote URL; that must not travel along. */
export function withoutCredentials(url: string): string {
  if (!/^(https?|ssh):\/\//i.test(url)) return url;
  try {
    const u = new URL(url);
    if (!u.username && !u.password) return url;
    u.password = "";
    if (u.protocol !== "ssh:") u.username = "";
    return u.toString();
  } catch {
    return url.replace(/\/\/[^/]*@/, "//");
  }
}

/** The same for the HTTPS and SSH address of one repository. */
export function remoteKey(url: string): string {
  const scp = url.match(/^(?:[^@/\\]+@)?([^:/\\]{2,}):(?!\/\/)(.+)$/);
  let key = scp ? `${scp[1]}/${scp[2]}` : url;
  if (!scp && /^[a-z]+:\/\/./i.test(url)) {
    try { const u = new URL(url); key = u.hostname + u.pathname; } catch { /* compare it as it is */ }
  }
  return key.replace(/[\\/]+/g, "/").replace(/\/$/, "").replace(/\.git$/i, "").toLowerCase();
}

// ── Paths ─────────────────────────────────────────────────────────────────────

const isWindowsPath = (path: string) => /^([a-z]:|\\\\)/i.test(path);
const trimEnd = (path: string) => (path.length > 1 ? path.replace(/[\\/]+$/, "") : path);

/** For comparing paths: Windows does not care about case or the kind of slash. */
export function pathKey(path: string): string {
  const key = trimEnd(path.replace(/[\\/]+/g, "/"));
  return isWindowsPath(path) ? key.toLowerCase() : key;
}

export const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
export const parentFolder = (path: string) => trimEnd(path).replace(/[\\/]+[^\\/]*$/, "") || "/";

export function joinPath(folder: string, ...names: string[]): string {
  const windows = isWindowsPath(folder);
  const base = trimEnd(windows ? folder.replace(/\//g, "\\") : folder);
  return [base === "/" ? "" : base, ...names].join(windows ? "\\" : "/");
}

export interface FolderMapping { from: string; to: string }

/** Where a folder of the other computer is on this one, going by the most specific
 *  mapping. The first one wins when two are equally specific. */
export function mapFolder(folder: string, mappings: FolderMapping[]): string {
  const key = pathKey(folder);
  let best: FolderMapping | null = null;
  for (const m of mappings) {
    const from = pathKey(m.from);
    if (!from || (key !== from && !key.startsWith(from === "/" ? from : `${from}/`))) continue;
    if (!best || from.length > pathKey(best.from).length) best = m;
  }
  if (!best) return joinPath(folder);
  const rest = folder.replace(/[\\/]+/g, "/").slice(pathKey(best.from).length).split("/").filter(Boolean);
  return joinPath(best.to, ...rest);
}

// ── Merging ───────────────────────────────────────────────────────────────────
// Nothing is removed. Whatever exists on both sides is updated from the file.

type IdMap = Map<string, string>;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function mergeAccounts(current: GitHubAccount[], incoming: GitHubAccount[]) {
  const accounts = [...current];
  const ids: IdMap = new Map();
  /** Not here yet, and the file has no token for them. */
  const withoutToken: GitHubAccount[] = [];
  for (const acc of incoming) {
    const free = (a: GitHubAccount) => ![...ids.values()].includes(a.id);
    const match = current.find((a) => a.id === acc.id)
      ?? current.find((a) => free(a) && same(a.username, acc.username) && same(a.label, acc.label))
      // Several tokens can belong to one user, so only a guess when there is nothing to add.
      ?? (acc.token ? undefined : current.find((a) => same(a.username, acc.username)));
    if (match) {
      ids.set(acc.id, match.id);
      if (acc.token) accounts[current.indexOf(match)] = { ...acc, id: match.id };
    } else if (acc.token) {
      ids.set(acc.id, acc.id);
      accounts.push(acc);
    } else {
      withoutToken.push(acc);
    }
  }
  return { accounts, ids, withoutToken };
}

export function mergeCategories(current: RepoCategory[], incoming: RepoCategory[], accountIds: IdMap) {
  const categories = [...current];
  const ids: IdMap = new Map();
  for (const cat of incoming) {
    const i = categories.findIndex((c) => c.id === cat.id);
    const index = i >= 0 ? i : categories.findIndex((c) => same(c.name, cat.name));
    const accountId = accountIds.get(cat.accountId ?? "") ?? null;
    if (index >= 0) {
      const existing = categories[index];
      ids.set(cat.id, existing.id);
      categories[index] = { ...cat, id: existing.id, accountId: accountId ?? existing.accountId };
    } else {
      ids.set(cat.id, cat.id);
      categories.push({ ...cat, accountId });
    }
  }
  return { categories, ids };
}

export function mergeRepos(current: RecentRepo[], incoming: RecentRepo[]): RecentRepo[] {
  const repos = new Map(current.map((r) => [pathKey(r.path), r]));
  for (const repo of incoming) {
    const existing = repos.get(pathKey(repo.path));
    repos.set(pathKey(repo.path), existing ? {
      ...existing,
      pinned: repo.pinned,
      categoryId: repo.categoryId ?? existing.categoryId,
      lastOpened: Math.max(existing.lastOpened, repo.lastOpened),
    } : repo);
  }
  return [...repos.values()].sort((a, b) => b.lastOpened - a.lastOpened);
}

// ── Finding the projects ──────────────────────────────────────────────────────

export interface LocalRepo { path: string; remote: string | null }

/** Projects that are already in the list on this computer: at the expected place, or a
 *  clone of the same repository somewhere else. Returns project path → local path. */
export function matchListed(projects: BackupProject[], targetOf: (p: BackupProject) => string, local: LocalRepo[]) {
  const matches = new Map<string, string>();
  const free = new Map(local.map((r) => [pathKey(r.path), r]));
  const take = (p: BackupProject, r: LocalRepo | undefined) => {
    if (!r) return;
    matches.set(p.path, r.path);
    free.delete(pathKey(r.path));
  };
  for (const p of projects) take(p, free.get(pathKey(targetOf(p))));
  for (const p of projects) {
    if (matches.has(p.path) || !p.remote) continue;
    const key = remoteKey(p.remote);
    take(p, [...free.values()].find((r) => r.remote && remoteKey(r.remote) === key));
  }
  return matches;
}

/** Run `fn` for every item, a few at a time. */
export async function forEachParallel<T>(items: T[], parallel: number, fn: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  const worker = async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await fn(item);
  };
  await Promise.all(Array.from({ length: Math.min(parallel, items.length) }, worker));
}
