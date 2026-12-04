# Changelog

## 0.3.0

### Security
- Access token for HTTP and WebSocket. The browser gets it once from the printed link and keeps it in an `HttpOnly`, `SameSite=Strict` cookie. Before this, any local process could open the WebSocket with a forged `Origin` header and type into the terminals. Set `PARALLEL_AI_AUTH=off` to turn it off.
- Broadcast, handoff and "send prompt" text has control characters and bracketed-paste end markers removed.
- Model names that could be read as an extra CLI flag (for example `--dangerously-skip-permissions`) are rejected.
- Git runs with literal pathspecs, so file names chosen by an agent are never read as pathspec magic.
- `X-Frame-Options: DENY` is sent alongside the existing CSP.

### Fixes
- Broadcast, handoff and "send prompt" now press Enter in a separate write. Codex and Claude Code treated text+Enter as one paste and never submitted it.
- Worktree folders are named `s-<8 chars>`, and repositories too deep for Git worktrees on Windows get a clear warning in the task preview instead of `'$GIT_DIR' too big`.
- Git: diffs of renamed files, staged files in a repository with no commits, and untracked files on Windows now work. Diffs and patches never run diff drivers or textconv filters from the repository's config.
- The access token can be created before the data directory exists.
- The background git status poll no longer takes `index.lock` (`GIT_OPTIONAL_LOCKS=0`). Before, it could make an agent's `git commit` fail.
- An unreadable `state.json` is moved to `state.corrupt-<time>.json` and the app starts. Before, it crashed on start.
- Atomic state writes retry briefly when Windows reports `EPERM`, `EBUSY` or `EACCES`, for example while antivirus holds the file.
- A session can no longer get stuck in "starting" when its command cannot be built. Before, it could not be started again.
- A sign-in terminal that fails to spawn now reports `SPAWN_FAILED` instead of an internal error.
- The client ignores malformed server messages. When its cookie is missing or stale, it reloads to the sign-in page.

### Built with itself
Part of this release was made by running Parallel AI Console on its own repository: three Codex sessions worked in parallel, with Claude as orchestrator reviewing and approving each command. Their work: TUI mouse support, the persistent activity feed, and the Git edge-case fixes. The run itself exposed the worktree path-length, Enter-submission and Codex run-mode issues fixed below.

### Features
- **Workflow view** (web) and **Ctrl+B t** (TUI): what each agent is doing right now, read by the server from the agent's own screen: phase (working, waiting for your approval, idle, ended) and time in it, the command running or waiting for approval, files edited with line counts, and a timeline of steps. A session showing an approval prompt is now `waiting_input` ("Chờ duyệt"), and the activity feed records it. Dashboard cards and TUI pane titles show the phase. The demo agent has a `work` command that acts like a coding agent, approval prompt included.
- Typing into a terminal keeps focus when the dashboard re-renders; workflow updates patch the card in place.
- Codex run modes (`read-only`, `on-request`, `approve-for-me`, `workspace-write`); none disables the sandbox.
- TUI mouse support: click to focus a pane, wheel to scroll it. Mouse reports never reach agent sessions.
- The activity feed is saved to `activity.jsonl` and survives restarts.
- **Terminal UI (`pac`)**: sessions as panes in a tmux-like grid, with no browser needed. Panes are rendered through `@xterm/headless`, so full-screen CLIs such as Codex and Claude Code draw correctly. `Ctrl+B` starts a command: new task, new connection with a sign-in pane, start/stop, reviewed broadcast, zoom, scrollback, paging. `pac` attaches to a running server, or runs one inside itself.
- Patch export: download a session's whole change set as a `.patch`, or write a read-only copy for a reviewer and open the handoff dialog with its path filled in.
- Finish notifications: a toast and card highlight, optional desktop notifications, and the running count in the tab title.
- Dashboard search (`/`) and status tiles that also act as filters.
- Light and system-following themes.
- `npm run start:open` and `--open` open the dashboard with its token.
