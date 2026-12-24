// GitHub account (Personal Access Token) storage.
// Stored via tauri-plugin-store (same backing file as settings) so that accounts
// persist across both dev and production builds. Previously used localStorage,
// which is scoped to the webview origin and therefore did NOT survive switching
// between `tauri dev` (http://localhost:…) and the production app (tauri://localhost).

import { storeGet, storeSet } from "./store";
import { getRemoteUrl } from "./api";
import type { Auth } from "./types";

export interface GitHubAccount {
  id: string;        // random uuid
  label: string;     // user-facing alias, e.g. "work" or "personal"
  username: string;  // GitHub username
  token: string;     // Personal Access Token (classic or fine-grained)
}

const STORE_KEY = "github_accounts";
/** Window event, so an open home page picks up accounts changed in the settings. */
export const ACCOUNTS_CHANGED = "github-accounts-changed";
const LEGACY_LS_KEY = "git_ui_github_accounts";

export async function loadAccounts(): Promise<GitHubAccount[]> {
  // Try tauri-plugin-store first
  const stored = await storeGet<GitHubAccount[]>(STORE_KEY);
  if (stored && stored.length > 0) return stored;

  // One-time migration from localStorage (only present on the current origin)
  try {
    const raw = localStorage.getItem(LEGACY_LS_KEY);
    if (raw) {
      const migrated = JSON.parse(raw) as GitHubAccount[];
      if (migrated.length > 0) {
        await storeSet(STORE_KEY, migrated);
        localStorage.removeItem(LEGACY_LS_KEY);
        return migrated;
      }
    }
  } catch {
    // ignore
  }

  return [];
}

export async function saveAccounts(accounts: GitHubAccount[]): Promise<void> {
  await storeSet(STORE_KEY, accounts);
  window.dispatchEvent(new Event(ACCOUNTS_CHANGED));
}

/** Tokens are only ever used for GitHub over HTTPS (not for SSH or other hosts). */
function parseGitHubHttps(remoteUrl: string): URL | null {
  try {
    const u = new URL(remoteUrl);
    const isGitHub = u.hostname === "github.com" || u.hostname.endsWith(".github.com");
    return u.protocol === "https:" && isGitHub ? u : null;
  } catch {
    return null; // e.g. git@github.com:owner/repo.git
  }
}

/** Find the best matching account for a remote URL.
 *  Prefers an account whose username appears in the URL path; falls back to first. */
export function findAccountForUrl(
  remoteUrl: string,
  accounts: GitHubAccount[],
): GitHubAccount | null {
  const u = parseGitHubHttps(remoteUrl);
  if (!u || accounts.length === 0) return null;
  const path = u.pathname.toLowerCase();
  return accounts.find((a) => path.startsWith(`/${a.username.toLowerCase()}/`)) ?? accounts[0];
}

/** Credentials for talking to `remote`: the category's account if one is assigned,
 *  otherwise the best match. `undefined` when the remote needs none of our accounts. */
export async function resolveAuth(
  repoPath: string,
  categoryAccountId: string | null | undefined,
  remote = "origin",
): Promise<Auth | undefined> {
  return authForUrl(await getRemoteUrl(repoPath, remote).catch(() => ""), categoryAccountId);
}

/** Same as resolveAuth, for a repository that is not on disk yet. */
export async function authForUrl(
  remoteUrl: string,
  categoryAccountId: string | null | undefined,
): Promise<Auth | undefined> {
  if (!parseGitHubHttps(remoteUrl)) return undefined;

  const accounts = await loadAccounts();
  if (categoryAccountId) {
    const assigned = accounts.find((a) => a.id === categoryAccountId);
    // A silent fallback could push with the wrong account.
    if (!assigned) {
      throw "No GitHub account found for this category. Go to Settings → GitHub Accounts and re-add your account.";
    }
    return { username: assigned.username, token: assigned.token };
  }
  const account = findAccountForUrl(remoteUrl, accounts);
  return account ? { username: account.username, token: account.token } : undefined;
}

/** Web address of a GitHub remote (HTTPS or SSH), without credentials. */
export function gitHubWebUrl(remoteUrl: string): string | null {
  const ssh = remoteUrl.match(/^(?:ssh:\/\/)?git@github\.com[:/](.+?)(?:\.git)?\/?$/);
  if (ssh) return `https://github.com/${ssh[1]}`;
  const u = parseGitHubHttps(remoteUrl);
  return u ? `https://${u.hostname}${u.pathname.replace(/(\.git)?\/?$/, "")}` : null;
}
