# Parallel AI Console

> Run Codex, Claude Code, and Antigravity side by side.

Parallel AI Console is a local-first browser dashboard that launches, observes, and coordinates multiple AI coding CLI sessions in isolated workspaces.

![Dashboard with four demo sessions running in parallel](docs/dashboard.png)

*Tiếng Việt: xem [phần cuối](#tiếng-việt).*

## Features

- **Connections**: official login contexts for Codex, Claude Code, Google Antigravity and a Demo provider. One connection can run many sessions.
- **Tasks and task groups**: one prompt is assigned to several connections, each with a role (implementer, reviewer, tester, planner, debugger).
- **Git worktree isolation**: every session can get its own branch `pac/<task-slug>/<id>` and its own worktree. You see the exact branch and path before anything is created.
- **Live terminals**: xterm.js terminals with output replay after a browser reload, a persistent per-session log, and logs you can download.
- **Inspector**: Overview, Changes (Git status, changed files, file-level diff), Coordination (notes and handoffs) and Log.
- **Reviewed coordination**: broadcast and handoff always show the targets and the final text before anything is written to a terminal. Agents never read each other's terminals.
- **Command palette** (`Ctrl/Cmd+K`), layouts with 1 to 4 columns, filters, and black or slate themes.

## Requirements

- Node.js 22 or later, npm, Git.
- Linux, macOS or Windows. On Windows, native PowerShell works. WSL2 is still the smoothest option for `node-pty`.
- The provider CLIs you want to use:

| Provider | Install | Executable |
| --- | --- | --- |
| Codex | `npm install -g @openai/codex` | `codex` |
| Claude Code | see Anthropic's Claude Code docs | `claude` |
| Google Antigravity | see Google's Antigravity docs | `agy` |

If `node-pty` has to compile, install Python 3, `make` and a C/C++ toolchain. With npm 11 or later, approve its install script: `npm install-scripts approve node-pty && npm rebuild node-pty`.

## Quick start (demo, no account)

```bash
npm ci
npm start
# open http://127.0.0.1:4173 and click "Chạy demo" (Run demo)
```

This starts four demo terminals. Type into them, broadcast a message, reload the tab, stop sessions and restart them.

## Connection setup

1. Open **Kết nối mới** (New Connection), or press `Ctrl/Cmd+Alt+N`.
2. Pick a provider. Give the connection a name and an optional account label. You can also set an absolute CLI path and default model, mode and effort where the provider supports them.
3. Read the detection result and the isolation label.
4. Click **Lưu và đăng nhập** (Save and sign in). A terminal opens and runs the official login command:
   - **Codex**: `codex login`, or `codex login --device-auth` for **Đăng nhập bằng mã**. The app gives each connection its own `CODEX_HOME` with a file-based credential store.
   - **Claude Code**: `claude auth login` when the installed CLI has the `auth` subcommand. The app checks for it first. Older versions show the `/login` flow inside the interactive CLI. Each connection gets its own `CLAUDE_CONFIG_DIR`.
   - **Antigravity**: runs `agy` interactively and you sign in through its own flow.
5. Click **Kiểm tra trạng thái** (Check status). The result is stored with a timestamp.

The dashboard never asks for passwords, tokens or API keys. It also never reads them. Inherited credential environment variables such as `OPENAI_API_KEY` and `ANTHROPIC_API_KEY` are removed before a provider starts, so they cannot override a connection's own login.

## Provider capability matrix

| Capability | Codex | Claude Code | Antigravity |
| --- | --- | --- | --- |
| Parallel sessions | Yes | Yes | Yes |
| Per-connection app config directory | Yes (`CODEX_HOME`) | Yes (`CLAUDE_CONFIG_DIR`) | No (provider-dependent) |
| Independent account isolation | Verify with CLI | Verified on Linux with 2.1.x; macOS Keychain may share | Experimental |
| Git worktree sessions | Yes | Yes | Yes |
| Official interactive login | Yes | Yes | Yes (inside `agy`) |
| Status / logout commands | Yes | Yes, if `claude auth` exists | No |
| Task prompt passed at start | Yes | Yes | No (send it with broadcast) |
| Model / mode / effort flags | model, effort | model, permission mode | none passed (unverified) |

### Multiple-account caveats

- **Codex**: each connection has a separate `CODEX_HOME`. Sign in to each one with the account you want. If two connections use browser login at the same time, they may compete for the same OAuth callback port, so sign in one at a time.
- **Claude Code**: `CLAUDE_CONFIG_DIR` separates configuration. On macOS, credentials may be stored in the system Keychain, so two connections may show the same account. Use **Check status** to see which account each connection has.
- **Antigravity**: labeled **Experimental**. `agy` may use system-wide Google sign-in. Parallel sessions work, but the app does not claim that each connection has its own account.

## Git worktrees

When you choose **Tạo Git worktree riêng cho mỗi phiên**, every session gets:

```
branch    pac/<task-slug>/<4-char-id>
worktree  <workspace>/.parallel-ai-console/worktrees/session-<id>
```

- The resolved path is checked to stay inside `.parallel-ai-console/worktrees` before Git runs.
- `/.parallel-ai-console/` is added to the repository's `.git/info/exclude`, so the main checkout stays clean.
- The repository needs at least one commit. You can optionally give a starting ref.
- The dashboard never commits, merges, pushes or opens pull requests. Review the **Changes** tab, then work in the worktree folder yourself.
- Removing a session keeps its branch and worktree by default. Removing the worktree needs a confirmation that shows the absolute path, the branch and whether there are uncommitted changes.

## Local data

All metadata lives in `~/.parallel-ai-console/`. You can change this with `PARALLEL_AI_DATA`.

| Path | Content |
| --- | --- |
| `state.json` | connections, workspaces, tasks, sessions, notes (metadata only) |
| `connections/<id>/` | per-connection provider config directory, written by the CLI |
| `codex/<id>/` | v0.1 Codex homes, kept for migrated profiles |
| `logs/<session>.log` | per-session terminal log, 5 MB cap per session |
| `profiles.backup-*.json` | backup made before migrating v0.1 profiles |

Writes are atomic: the app writes a temporary file, then renames it. Files are created with mode 0600 and directories with 0700 where the OS supports it. The app has no API that lists or reads config directories.

**Migration from v0.1**: on first start, `profiles.json` is backed up and every valid Codex profile becomes a connection with the **same id and the same `CODEX_HOME`**, so existing logins keep working. A valid `cwd` becomes a workspace. Demo profiles and malformed records are skipped and written to a migration report. The migration runs only once.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port (default 4173) |
| `PARALLEL_AI_DATA` | data directory |
| `PARALLEL_AI_CODEX`, `PARALLEL_AI_CLAUDE`, `PARALLEL_AI_ANTIGRAVITY` | executable path overrides |

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl/Cmd+K` | Command palette |
| `Ctrl/Cmd+Alt+N` | New task (most browsers reserve plain `Ctrl+N`) |
| `Ctrl/Cmd+Shift+Alt+N` | New connection |
| `Ctrl/Cmd+Enter` | Send the prompt in the open dialog, or open "send prompt" for the focused session |
| `Ctrl/Cmd+Shift+Enter` | Reviewed broadcast |
| `Alt+1` to `Alt+4` | Grid columns (browsers reserve `Ctrl+1` to `Ctrl+4`) |
| `Esc` | Close dialog, exit fullscreen, or close the inspector |

## Troubleshooting

- **"CLI was not found"**: install the CLI, set an absolute path on the connection, or set `PARALLEL_AI_*`. Then click **Dò lại CLI** (Re-detect).
- **PowerShell: "running scripts is disabled"**: run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`, or call `npm.cmd` and `codex.cmd`.
- **Terminal does not start / `node-pty` errors**: rebuild with `npm rebuild node-pty`. With npm 11, approve the script first. On Windows, install the Visual Studio Build Tools or use WSL2.
- **Windows `.cmd` launchers**: npm shims such as `codex.cmd` are resolved to their Node.js script and started directly, with no shell. For any other `.cmd` launcher, arguments that contain `cmd.exe` metacharacters are refused, and the task prompt is not passed at start. Use **Gửi prompt task** (Send task prompt) in the inspector instead.
- **Login callback fails**: use **Đăng nhập bằng mã** (Codex device code), or sign in one connection at a time.
- **Worktree errors**: the workspace must be a Git repository with at least one commit, and the branch must not already exist. Run **git worktree prune** from the Workspaces view after you delete worktree folders by hand.

## Security model

- The server listens only on `127.0.0.1`. HTTP `Host` and WebSocket `Origin` are checked, and unknown paths and methods are rejected.
- Responses use `Cache-Control: no-store`, a strict CSP, `nosniff` and `no-referrer`.
- Every WebSocket message uses a versioned envelope (`{ version: 1, type, requestId, payload }`) and is checked against a schema with unknown fields rejected. Error replies carry a code and a message only. They never include stack traces or environment values.
- Providers return `{ executable, args, env }`, which are passed straight to `node-pty` with no shell. The only exception is a Windows `.cmd` shim, which runs through `cmd.exe` and only with arguments that contain no metacharacters.
- Terminal output is never inserted as HTML.
- Stopping a session kills only that session's own PTY process.

## Architecture

```
browser (public/js/*)  ──WebSocket v1──▶  src/websocket/handlers.js
                                              │
         ┌────────────────────┬───────────────┼──────────────────┬───────────────────┐
  providers/* adapters   sessions/session-manager   git/*   coordination/*   storage + migrations
  (command, env, status)  (node-pty, ring buffer,  (status,  (notes, reviewed  (state.json, atomic)
                           logs, state machine)    diff,     broadcast)
                                                   worktrees)
```

## Development

```bash
npm run dev      # restart on change
npm test         # node --test (18 tests, includes 4 concurrent demo sessions and real git worktrees)
npm run lint     # eslint, correctness rules only
npm run check    # lint + test
```

Tests never run real logins. They use the demo provider and temporary Git repositories.

## Roadmap

- Record a GIF of the demo for this README.
- `waiting_input` state, once a CLI offers a reliable explicit signal.
- Verify account isolation for Codex and Antigravity against their official CLI behavior.
- A full-screen session route for mobile. Today the mobile view shows stacked cards, and each card can go fullscreen.
- An option to export a diff as a read-only file for reviewer sessions.

Contributions are welcome. Keep provider-specific code inside `src/providers/*`, add tests for new commands, and run `npm run check`.

---

## Tiếng Việt

Parallel AI Console là dashboard chạy trên máy của bạn để mở và theo dõi nhiều phiên Codex, Claude Code và Antigravity song song. Mỗi phiên có thể chạy trong một Git worktree riêng.

**Chạy nhanh:** `npm ci`, rồi `npm start`, rồi mở http://127.0.0.1:4173 và bấm **Chạy demo**.

**Cách dùng:**
1. Vào **Kết nối mới**, chọn provider, rồi bấm **Lưu và đăng nhập**. Terminal sẽ chạy lệnh đăng nhập chính thức của CLI.
2. Bấm **Kiểm tra trạng thái** để xem kết nối đã đăng nhập chưa.
3. Vào **Task mới**:
   - Chọn workspace.
   - Viết prompt.
   - Chọn các kết nối và vai trò cho từng kết nối.
   - Bật **Tạo Git worktree riêng**.
   - Bấm **Xem trước** để thấy chính xác nhánh và thư mục sẽ được tạo.
   - Bấm **Tạo và chạy phiên**.
4. Theo dõi các terminal. Mở **ⓘ** để xem tab Thay đổi (diff), Điều phối (ghi chú, bàn giao) và Log.
5. **Phát lệnh** và **Bàn giao** luôn cho bạn xem lại nội dung trước khi gửi.

**Lưu ý về nhiều tài khoản:**
- Codex và Claude Code có thư mục cấu hình riêng cho từng kết nối.
- Trên macOS, Claude Code có thể dùng chung Keychain, nên các kết nối có thể ra cùng một tài khoản.
- Antigravity đang ở mức **thử nghiệm**. Chạy song song được, nhưng không đảm bảo mỗi kết nối là một tài khoản riêng.

**Trên Windows:** nếu PowerShell báo chặn script, chạy `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` hoặc dùng `npm.cmd`.

**An toàn:** ứng dụng không đọc mật khẩu hay token. Nó không tự commit, merge hay push. Chạy agent trên máy của bạn có rủi ro, nên hãy xem diff trước khi đưa thay đổi vào nhánh chính.

License: MIT.
