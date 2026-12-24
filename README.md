# Git UI

A lightweight, self-contained Git client built with [Tauri v2](https://tauri.app/) (Rust backend + React/TypeScript frontend). Designed for developers who manage multiple GitHub repositories across different accounts or organisations, without relying on system credential helpers or a browser-based OAuth flow.

---

## Features

### Repository management
- Open any local Git repository via a folder picker, or add several at once
- Clone any repository from your GitHub accounts, over HTTPS or SSH
- The home page shows your latest repositories first, followed by every category. Choose a category in the sidebar to see only that one
- See at a glance which repositories need attention: "Uncommitted" for staged, unstaged or new files, and a blue number for fetched commits you can pull. Repositories with changes are never hidden behind "Show all"
- This updates by itself: when the home page opens, when the window gets focus and every 30 seconds. Filter on repositories with or without changes
- **Right-click a repository** to open it, its folder or a terminal, copy its path, pin it to the top of its category, move it to a category or remove it from the list
- Select several repositories with Ctrl+click or by clicking their icon, and move them to a category together
- Ctrl+F searches by name or path; Enter opens the first result
- Assign repositories to **categories** (colour-coded groups, each with its own GitHub account) so the right credentials are always used automatically

### Commit graph
- Visualised with D3.js - shows all branches as coloured lanes with merge lines
- Columns: commit message, author, date, short hash (each individually toggleable)
- Click any commit to inspect its diff, changed files, and full metadata
- Includes commits that only exist on remote branches, so fetched work is visible before you pull (can be turned off)
- Load older commits on demand, or press Enter in the search bar to search the full history
- **Right-click a commit** to check out, branch, tag, cherry-pick, revert, reset, compare, undo or start an interactive rebase

### History
- **Interactive rebase**: reorder, squash, reword and remove commits
- **Undo history (reflog)**: go back to any earlier position of HEAD, for example after a reset or rebase
- **Compare** two branches: changed files, commits ahead and commits behind
- **Blame** and file history
- Undo the last commit, keeping its changes staged

### Branching
- Create branches from any commit or existing branch
- Checkout local branches with a single click
- **Right-click any branch** in the sidebar for the full action menu:
  - Push / Force-push to origin
  - Rename
  - Merge into current branch
  - Squash-merge into current branch
  - Rebase current branch onto this branch
  - Compare with the current branch
  - Set or remove the upstream
  - Delete (warns when commits exist nowhere else)

### Working directory
- Stage / unstage files, hunks or single lines; Ctrl/Shift+click selects several files
- **Right-click a file** to stage, unstage, stash, discard, ignore, open, blame, copy its path or save a patch
- **Add to .gitignore** at any level of the path: only this file, every file with that name, any parent folder, all files with that extension (everywhere or in one folder), or your own pattern
- Ignoring a file that git already tracks has no effect by itself, so the app offers to stop tracking it while keeping it on disk
- Inline unified diff viewer with line colouring
- Commit with a message (Ctrl+Enter), amend the last commit, or commit and push in one step
- Generate a commit message with AI (Settings → AI)
- Commits go through the git CLI, so hooks and GPG/SSH signing work

### Conflicts
- A banner shows an unfinished merge, rebase, cherry-pick or revert, with buttons to continue, skip or abort
- Resolve conflicts one by one (current, incoming or both), or pick one side for a whole file

### Remote operations
- Pull from the tracked upstream branch; merge, rebase or fast-forward only (Settings → Git, or right-click the pull button)
- Push with ahead/behind indicators per branch
- Force-push with `--force-with-lease`
- Fetch individual remotes or all remotes at once, optionally pruning deleted branches
- Add / remove remotes
- Delete remote branches
- Push tags individually or all at once

### Stash
- Stash everything, only staged changes or selected files, with or without new files
- Pop, apply, or drop individual stash entries

### Authentication
- Store multiple GitHub accounts (Personal Access Tokens - classic or fine-grained)
- Assign an account to a category; every repository in that category uses it automatically
- Tokens are handed to git per command through its environment (`url.<auth>.insteadOf`) and only for github.com over HTTPS. They are never written to `.git/config`
- SSH remotes use your own SSH setup
- Settings and accounts persist across app updates via `tauri-plugin-store`

### Appearance & settings
- Fully customisable dark theme - edit any colour token from the Settings panel
- Adjust graph row height, lane width, font sizes, and max commit count
- Custom CSS field for arbitrary overrides
- Animated menus and dialogs, which follow the reduced-motion setting of your system

### Export & import
- **Settings → Export & import** takes everything to another computer in one file: settings and theme, GitHub accounts, categories and your list of projects
- The file is encrypted with a password you choose (AES-256-GCM, key from PBKDF2). You can also export without tokens and keys; that file needs no password and is readable JSON
- Importing shows what is in the file first. Choose which parts to take over and where your project folders are on this computer
- Projects that are already there are recognised, also under another folder name, and missing ones can be cloned from their remote
- Nothing is removed, and importing the same file twice adds nothing twice
- SSH keys, your global git configuration and uncommitted or unpushed work are not in the file

---

## Tech stack

| Layer | Technology |
|---|---|
| Desktop shell | Tauri v2 |
| Frontend | React 18 + TypeScript, Vite |
| Reading | libgit2 via `git2-rs` (status, diff, log, branches, tags) |
| Writing and network | Git CLI, so hooks, signing, LFS and your git config are respected |
| Commit graph | D3.js |
| Icons | Lucide React |
| Persistence | `tauri-plugin-store` (JSON file, survives dev↔prod origin changes) |
| Virtualised lists | `react-window` |

---

## Prerequisites

- [Node.js](https://nodejs.org/) ≥ 18
- [Rust](https://rustup.rs/) (stable toolchain)
- [Tauri CLI prerequisites](https://tauri.app/start/prerequisites/) for your OS
- Git 2.35 or newer on `PATH`

---

## Development

```bash
# Install frontend dependencies
npm install

# Start the app in dev mode (hot-reload frontend + Rust rebuild on change)
npm run tauri dev
```

```bash
# Test the git layer against temporary repositories
cd src-tauri && cargo test --test git
```

The Vite dev server runs on `http://localhost:1420`. Tauri opens the native window pointing at it.

---

## Building

```bash
# Produce an optimised installer for your platform
npm run tauri build
```

Output is placed in `src-tauri/target/release/bundle/`. On Windows this produces an `.msi` and a `.exe` NSIS installer.

The release profile uses `opt-level = "s"`, LTO, and `codegen-units = 1` for a minimal binary size.

---

## Project structure

```
git-ui/
├── src/                        # React frontend
│   ├── components/
│   │   ├── CommitGraph.tsx     # Commit graph, search and commit menu
│   │   ├── CommitDetail.tsx    # Diff & metadata panel
│   │   ├── DiffViewer.tsx      # Unified diff, staging per hunk or line
│   │   ├── ConflictView.tsx    # Conflict resolution
│   │   ├── RepoBanner.tsx      # Unfinished merge / rebase / cherry-pick
│   │   ├── ContextMenu.tsx     # Animated context menu (useContextMenu)
│   │   ├── Sidebar.tsx         # Branches / tags / remotes / stash
│   │   ├── WorkingDirectory.tsx# Staging area & commit form
│   │   ├── SettingsPage.tsx    # App settings & account management
│   │   ├── BackupSection.tsx   # Export & import in the settings
│   │   ├── ImportModal.tsx     # Preview, folder mapping, cloning missing projects
│   │   ├── *Modal.tsx          # Rebase, reflog, compare, blame, confirm
│   │   ├── RepoCard.tsx        # Repository on the home page
│   │   ├── ModalOverlay.tsx    # Backdrop of every modal, with open/close animation
│   │   └── WelcomeScreen.tsx   # Home page: sidebar, categories, search, clone
│   ├── dialogs.tsx             # Awaitable confirm / prompt dialogs
│   ├── useGitAction.ts         # Run a git action: report result, refresh
│   ├── useRepoIndicators.ts    # Checks all repositories for changes
│   ├── gitignore.ts            # Builds the .gitignore choices for a path
│   ├── github-accounts.ts      # PAT storage & choosing the account per remote
│   ├── backup.ts               # Export file: format, encryption, merging, paths
│   ├── settings.ts             # AppSettings schema & defaults
│   ├── api.ts                  # Typed wrappers around Tauri commands
│   ├── store.ts                # tauri-plugin-store helpers
│   └── types.ts                # Shared TypeScript interfaces
├── src-tauri/
│   ├── src/
│   │   ├── commands.rs         # Tauri command handlers
│   │   ├── cli.rs              # Runs the git CLI, including credentials
│   │   ├── git_ops.rs          # Status, diff, commits, branches, remotes, stash
│   │   ├── workflow.rs         # Conflicts, partial staging, rebase, reflog, blame
│   │   ├── backup.rs           # Reads and writes the export file
│   │   ├── models.rs           # Serde structs shared with frontend
│   │   └── lib.rs              # Tauri builder & command registration
│   ├── tests/git.rs            # Integration tests
│   ├── Cargo.toml
│   └── tauri.conf.json
└── package.json
```

---

## GitHub account setup

1. Generate a [Personal Access Token](https://github.com/settings/tokens) with `repo` scope (classic) or the specific repository permissions you need (fine-grained).
2. Open **Settings → GitHub Accounts** inside the app and add the token with a label (e.g. *work*, *personal*).
3. Create a **category** with **New category** on the home page and assign the account to it.
4. Right-click a repository on the home page and choose **Move to category**.

Push, pull, and fetch for that repository will now use the linked token automatically.
