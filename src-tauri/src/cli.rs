//! Thin builder around the `git` executable.
//!
//! Everything that writes to a repository or talks to a remote goes through here, so
//! hooks, commit signing, LFS filters and the user's own git config are respected.

use std::io::Write;
use std::process::{Command, Stdio};

use serde::Deserialize;

/// GitHub credentials for a single git invocation. Never written to disk.
#[derive(Deserialize, Clone)]
pub struct Auth {
    pub username: String,
    pub token: String,
}

/// Plain `Command` that never spawns a visible console window on Windows.
pub fn hidden_command(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

pub struct Git {
    cmd: Command,
    name: String,
    stdin: Option<Vec<u8>>,
    config: Vec<(String, String)>,
    secrets: Vec<String>,
}

impl Git {
    /// Run inside a repository.
    pub fn new(repo_path: &str) -> Self {
        let mut git = Self::detached();
        git.cmd.current_dir(repo_path);
        git
    }

    /// Run without a repository (e.g. `git clone`).
    pub fn detached() -> Self {
        let mut cmd = hidden_command("git");
        // There is no terminal behind this process: never prompt, never open an editor.
        cmd.env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_EDITOR", "true")
            .env("GIT_MERGE_AUTOEDIT", "no");
        Git { cmd, name: String::new(), stdin: None, config: Vec::new(), secrets: Vec::new() }
    }

    pub fn arg(mut self, arg: impl AsRef<str>) -> Self {
        let arg = arg.as_ref();
        if self.name.is_empty() {
            self.name = arg.to_string();
        }
        self.cmd.arg(arg);
        self
    }

    pub fn args<I, S>(mut self, args: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        for a in args {
            self = self.arg(a);
        }
        self
    }

    pub fn env(mut self, key: &str, value: &str) -> Self {
        self.cmd.env(key, value);
        self
    }

    /// Set a config value for this invocation only. Passed through the environment, so
    /// it does not show up in the process list.
    pub fn config(mut self, key: impl Into<String>, value: impl Into<String>) -> Self {
        self.config.push((key.into(), value.into()));
        self
    }

    pub fn stdin(mut self, data: impl Into<Vec<u8>>) -> Self {
        self.stdin = Some(data.into());
        self
    }

    /// Pass paths via stdin: no command line length limit, and names such as
    /// `[slug].tsx` are taken literally instead of as a glob.
    pub fn paths(self, paths: &[String]) -> Self {
        self.args(["--pathspec-from-file=-", "--pathspec-file-nul"])
            .env("GIT_LITERAL_PATHSPECS", "1")
            .stdin(paths.join("\0"))
    }

    /// A single literal path as the final argument.
    pub fn path(self, path: &str) -> Self {
        self.env("GIT_LITERAL_PATHSPECS", "1").args(["--", path])
    }

    /// Authenticate against the GitHub remotes among `urls`.
    pub fn auth(mut self, auth: Option<&Auth>, urls: &[String]) -> Self {
        let Some(auth) = auth else { return self };
        let user = percent_encode(&auth.username);
        let token = percent_encode(&auth.token);
        // Only our token may be used: a credential helper could supply another account.
        self = self.config("credential.helper", "");
        for (auth_base, stored_base) in auth_rules(urls, &user, &token) {
            self = self.config(format!("url.{auth_base}.insteadOf"), stored_base);
        }
        self.secrets.push(auth.token.clone());
        self.secrets.push(token);
        self
    }

    /// Same as [`Git::auth`], for every remote configured in the repository.
    pub fn auth_for_repo(self, repo_path: &str, auth: Option<&Auth>) -> Self {
        if auth.is_none() {
            return self;
        }
        let urls = remote_urls(repo_path);
        self.auth(auth, &urls)
    }

    fn execute(mut self) -> Result<(bool, Vec<u8>, Vec<u8>, String, Vec<String>), String> {
        if !self.config.is_empty() {
            self.cmd.env("GIT_CONFIG_COUNT", self.config.len().to_string());
            for (i, (k, v)) in self.config.iter().enumerate() {
                self.cmd.env(format!("GIT_CONFIG_KEY_{i}"), k);
                self.cmd.env(format!("GIT_CONFIG_VALUE_{i}"), v);
            }
        }
        self.cmd
            .stdin(if self.stdin.is_some() { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = self.cmd.spawn().map_err(|e| format!("Failed to run git: {e}"))?;
        // Write from a separate thread so a full output pipe cannot deadlock us.
        let writer = self.stdin.take().and_then(|data| {
            child.stdin.take().map(|mut pipe| {
                std::thread::spawn(move || {
                    let _ = pipe.write_all(&data);
                })
            })
        });
        let out = child.wait_with_output().map_err(|e| format!("Failed to run git: {e}"))?;
        if let Some(w) = writer {
            let _ = w.join();
        }
        Ok((out.status.success(), out.stdout, out.stderr, self.name, self.secrets))
    }

    /// Run and return the combined, trimmed output. A non-zero exit becomes `Err`.
    pub fn run(self) -> Result<String, String> {
        let (ok, stdout, stderr, name, secrets) = self.execute()?;
        let text = redact(
            format!("{}{}", String::from_utf8_lossy(&stdout), String::from_utf8_lossy(&stderr)),
            &secrets,
        );
        let text = text.trim().to_string();
        match (ok, text.is_empty()) {
            (true, _) => Ok(text),
            (false, false) => Err(text),
            (false, true) => Err(format!("git {name} failed")),
        }
    }

    /// Run and return raw stdout only.
    pub fn stdout(self) -> Result<Vec<u8>, String> {
        let (ok, stdout, stderr, name, secrets) = self.execute()?;
        if ok {
            return Ok(stdout);
        }
        let err = redact(String::from_utf8_lossy(&stderr).trim().to_string(), &secrets);
        Err(if err.is_empty() { format!("git {name} failed") } else { err })
    }
}

fn redact(mut text: String, secrets: &[String]) -> String {
    for s in secrets.iter().filter(|s| !s.is_empty()) {
        text = text.replace(s.as_str(), "***");
    }
    text
}

fn remote_urls(repo_path: &str) -> Vec<String> {
    let Ok(repo) = git2::Repository::open(repo_path) else { return Vec::new() };
    let Ok(names) = repo.remotes() else { return Vec::new() };
    let mut urls = Vec::new();
    for name in names.iter().flatten() {
        if let Ok(remote) = repo.find_remote(name) {
            urls.extend(remote.url().map(str::to_string));
            urls.extend(remote.pushurl().map(str::to_string));
        }
    }
    urls
}

/// Split an HTTPS URL into (userinfo, host, rest-after-host).
fn split_https(url: &str) -> Option<(Option<&str>, &str, &str)> {
    let rest = url.strip_prefix("https://")?;
    let end = rest.find('/').unwrap_or(rest.len());
    let (authority, tail) = rest.split_at(end);
    Some(match authority.rfind('@') {
        Some(at) => (Some(&authority[..at]), &authority[at + 1..], tail),
        None => (None, authority, tail),
    })
}

fn is_github_host(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    host == "github.com" || host.ends_with(".github.com")
}

/// `insteadOf` rules (authenticated base, stored base). Tokens are only ever sent to
/// GitHub over HTTPS. URLs that already embed (possibly expired) credentials match too.
fn auth_rules(urls: &[String], user: &str, token: &str) -> Vec<(String, String)> {
    let mut rules: Vec<(String, String)> = Vec::new();
    for url in urls {
        let Some((userinfo, host, _)) = split_https(url) else { continue };
        if !is_github_host(host) {
            continue;
        }
        let stored = match userinfo {
            Some(u) => format!("https://{u}@{host}/"),
            None => format!("https://{host}/"),
        };
        let rule = (format!("https://{user}:{token}@{host}/"), stored);
        if !rules.contains(&rule) {
            rules.push(rule);
        }
    }
    rules
}

/// Remove `user:secret@` from an HTTPS URL. `None` when it holds no secret; a bare
/// username is fine, unless it is a GitHub token used as username.
pub fn strip_url_secret(url: &str) -> Option<String> {
    let (userinfo, host, tail) = split_https(url)?;
    let userinfo = userinfo?;
    if !userinfo.contains(':') && !["ghp_", "gho_", "ghu_", "ghs_"].iter().any(|p| userinfo.starts_with(p)) && !userinfo.starts_with("github_pat_") {
        return None;
    }
    Some(format!("https://{host}{tail}"))
}

fn percent_encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_only_go_to_github_over_https() {
        let urls: Vec<String> = [
            "https://github.com/a/b.git", "https://old:stale@github.com/a/c.git", "https://evilgithub.com/a/b.git",
            "https://github.com@evil.com/a", "http://github.com/a/b.git", "git@github.com:a/b.git",
        ].map(String::from).to_vec();
        assert_eq!(auth_rules(&urls, "me", "tok"), [
            ("https://me:tok@github.com/".to_string(), "https://github.com/".to_string()),
            ("https://me:tok@github.com/".to_string(), "https://old:stale@github.com/".to_string()),
        ]);
    }

    #[test]
    fn strips_only_secrets() {
        assert_eq!(strip_url_secret("https://u:t@github.com/a/b.git").as_deref(), Some("https://github.com/a/b.git"));
        assert_eq!(strip_url_secret("https://ghp_abc@github.com/a").as_deref(), Some("https://github.com/a"));
        assert_eq!(strip_url_secret("https://tijn@github.com/a"), None);
        assert_eq!(strip_url_secret("https://github.com/a"), None);
    }
}
