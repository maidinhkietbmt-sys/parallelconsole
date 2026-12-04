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
- **Workflow view**: what every agent is doing right now. The server reads each agent's own screen (Codex and Claude Code markers) and shows the phase (working, **waiting for your approval**, idle, ended) with time in phase, the command being run or waiting for approval, files edited with `+/-` line counts, and a timeline of the latest steps. A session waiting for approval moves to the `waiting_input` state, so every view sees it; the dashboard card shows the same phase line, and **Mở terminal để duyệt** jumps to its terminal. Nothing is sent to the agent. Try it with the demo: type `work` in a demo terminal.
- **Inspector**: Overview, Changes (Git status, changed files, file-level diff), Coordination (notes and handoffs) and Log.
- **Reviewed coordination**: broadcast and handoff always show the targets and the final text before anything is written to a terminal. Agents never read each other's terminals.
- **Patch export**: download a session's whole change set (including new files) as a `.patch` for `git apply`, or write it to a read-only file and hand it to a reviewer session in one step.
- **Finish notifications**: a toast and card highlight when a session ends on its own, plus optional desktop notifications. The tab title shows the running count.
- **Command palette** (`Ctrl/Cmd+K`), search (`/`), status tiles that double as filters, layouts with 1 to 4 columns, and system, black, slate or light themes.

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
npm run start:open   # or: npm start, then open the printed link
# click "Chạy demo" (Run demo)
```

`npm start` prints a link of the form `http://127.0.0.1:4173/?token=…`. Open that link once; the browser then keeps an HttpOnly cookie, so `http://127.0.0.1:4173` works afterwards. The token is stored in `access-token` in the data directory and stays the same across restarts. Delete that file to issue a new one.

This starts four demo terminals. Type into them, broadcast a message, reload the tab, stop sessions and restart them.

## Terminal UI (`pac`)

The same sessions can be run from a terminal without a browser. Each session is a pane in a tmux-like grid.

```bash
npm run tui:demo        # four demo panes
npm run tui             # open in the current folder (it becomes the workspace for new tasks)
npm link && pac ~/code/my-repo   # optional: install the `pac` command globally
```

Keys go straight to the focused pane, including `Ctrl+C`. Press `Ctrl+B`, then:

| Key | Action |
| --- | --- |
| `n` | New task: prompt, which connections (`1 2`, `1x3`), roles, optional worktree per session |
| `c` | New connection, with an optional sign-in pane (`codex login`, `claude auth login`, …) |
| `d` | Run the four demo sessions |
| `s` / `a` | Start or stop the focused session / archive it |
| `b` | Reviewed broadcast to the running sessions of the focused task |
| `Tab`, arrows, `h j k l`, `1`–`9` | Move focus |
| `z` | Zoom the focused pane |
| `PgUp` `PgDn` or `[` `]` | Scroll the focused pane's history |
| `f` | Show only running sessions |
| `t` | Workflow board: each agent's phase, current command, counts and latest steps (live) |
| `w` | Open the web dashboard |
| `Ctrl+B` | Send a literal `Ctrl+B` |
| Mouse | Click a pane to focus it, wheel to scroll its history (hold `Shift` to select text in most terminals) |
| `?` / `q` | Help / quit |

If the web server (`npm start`) is already running, `pac` connects to it: the browser and the terminal show the same sessions, and sessions keep running after you quit `pac`. Otherwise `pac` runs the server inside itself, logs to `tui-server.log` in the data directory, and quitting stops its sessions (it asks first). While it runs, the web dashboard is available too (`Ctrl+B w`).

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
| Model / mode / effort flags | model, effort, run mode | model, permission mode | none passed (unverified) |

**Codex run modes** map to Codex's own flags and never disable its sandbox: `read-only`, `on-request`, `approve-for-me`, and `workspace-write` (writes only inside the session's folder, never asks; meant for unattended agents in their own worktree). On Windows, when Codex runs with its non-admin sandbox, it may still ask before every command; answer in the session or pick another mode.

### Multiple-account caveats

- **Codex**: each connection has a separate `CODEX_HOME`. Sign in to each one with the account you want. If two connections use browser login at the same time, they may compete for the same OAuth callback port, so sign in one at a time.
- **Claude Code**: `CLAUDE_CONFIG_DIR` separates configuration. On macOS, credentials may be stored in the system Keychain, so two connections may show the same account. Use **Check status** to see which account each connection has.
- **Antigravity**: labeled **Experimental**. `agy` may use system-wide Google sign-in. Parallel sessions work, but the app does not claim that each connection has its own account.

## Git worktrees

When you choose **Tạo Git worktree riêng cho mỗi phiên**, every session gets:

```
branch    pac/<task-slug>/<4-char-id>
worktree  <workspace>/.parallel-ai-console/worktrees/s-<8-char-id>
```

- The resolved path is checked to stay inside `.parallel-ai-console/worktrees` before Git runs.
- `/.parallel-ai-console/` is added to the repository's `.git/info/exclude`, so the main checkout stays clean.
- The repository needs at least one commit. You can optionally give a starting ref.
- The dashboard never commits, merges, pushes or opens pull requests. Review the **Changes** tab, then work in the worktree folder yourself.
- Removing a session keeps its branch and worktree by default. Removing the worktree needs a confirmation that shows the absolute path, the branch and whether there are uncommitted changes.
- **Changes → ⤓ Tải .patch** downloads tracked changes against `HEAD` plus untracked files as one patch (limit 20 MB). **Xuất patch cho reviewer…** writes the same patch to `exports/` in the data directory as a read-only file, then opens the reviewed handoff dialog with its path filled in.
- The background status poll runs with `GIT_OPTIONAL_LOCKS=0`, so it never holds `index.lock` while an agent commits.

## Local data

All metadata lives in `~/.parallel-ai-console/`. You can change this with `PARALLEL_AI_DATA`.

| Path | Content |
| --- | --- |
| `state.json` | connections, workspaces, tasks, sessions, notes (metadata only) |
| `connections/<id>/` | per-connection provider config directory, written by the CLI |
| `codex/<id>/` | v0.1 Codex homes, kept for migrated profiles |
| `logs/<session>.log` | per-session terminal log, 5 MB cap per session |
| `access-token` | dashboard access token (mode 0600) |
| `activity.jsonl` | activity feed, newest 200 shown, compacted past 1000 lines |
| `exports/*.patch` | read-only patches exported for reviewers |
| `state.corrupt-*.json` | an unreadable `state.json`, set aside so the app can still start |
| `profiles.backup-*.json` | backup made before migrating v0.1 profiles |

Writes are atomic: the app writes a temporary file, then renames it. Files are created with mode 0600 and directories with 0700 where the OS supports it. The app has no API that lists or reads config directories.

**Migration from v0.1**: on first start, `profiles.json` is backed up and every valid Codex profile becomes a connection with the **same id and the same `CODEX_HOME`**, so existing logins keep working. A valid `cwd` becomes a workspace. Demo profiles and malformed records are skipped and written to a migration report. The migration runs only once.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port (default 4173) |
| `PARALLEL_AI_DATA` | data directory |
| `PARALLEL_AI_CODEX`, `PARALLEL_AI_CLAUDE`, `PARALLEL_AI_ANTIGRAVITY` | executable path overrides |
| `PARALLEL_AI_AUTH` | `off` turns the access token off (not recommended on shared machines) |
| `PARALLEL_AI_OPEN` | `1` opens the browser on start, same as `--open` |

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl/Cmd+K` | Command palette |
| `/` | Search sessions on the dashboard (`Esc` clears) |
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
- Every HTTP request and the WebSocket need the access token cookie (`HttpOnly`, `SameSite=Strict`). The Origin check stops other websites; the token also stops other local processes and other users of the same machine, which can send any `Origin` header they like.
- Text sent by broadcast, handoff or "send prompt" has control characters and bracketed-paste markers removed, so a pasted `Ctrl+C` or escape sequence cannot interrupt or steer a session.
- Model names are checked so a value such as `--dangerously-skip-permissions` cannot become an extra CLI flag.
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
                           logs, state machine,
                           workflow: phase + steps
                           read from the screen)    diff,     broadcast)
                                                   worktrees)
```

## Development

```bash
npm run dev      # restart on change
npm test         # node --test (29 tests: concurrent demo sessions, real git worktrees, access token, patch export, terminal UI end to end)
npm run lint     # eslint, correctness rules only
npm run check    # lint + test
```

Tests never run real logins. They use the demo provider and temporary Git repositories.

## Roadmap

- Record a GIF of the demo for this README.
- `waiting_input` state, once a CLI offers a reliable explicit signal.
- Verify account isolation for Codex and Antigravity against their official CLI behavior.
- A full-screen session route for mobile. Today the mobile view shows stacked cards, and each card can go fullscreen.

Contributions are welcome. Keep provider-specific code inside `src/providers/*`, add tests for new commands, and run `npm run check`.

---

## Tiếng Việt

Parallel AI Console là dashboard chạy trên máy của bạn để mở và theo dõi nhiều phiên Codex, Claude Code và Antigravity song song. Mỗi phiên có thể chạy trong một Git worktree riêng.

**Chạy nhanh:** `npm ci`, rồi `npm run start:open` (trình duyệt tự mở), rồi bấm **Chạy demo**. Nếu dùng `npm start`, hãy mở đường dẫn có `?token=…` được in ra. Chỉ cần mở một lần, sau đó trình duyệt nhớ token bằng cookie.

**Chạy trong terminal (không cần trình duyệt):** `npm run tui:demo` để thử, hoặc `npm run tui` trong thư mục dự án. Mỗi phiên là một ô, giống tmux. Tên ô cho biết agent đang làm, đang **chờ bạn duyệt** hay đang rảnh, và viền dưới hiện lệnh đang chạy. Mọi phím (kể cả Ctrl+C) đi vào ô đang chọn. Nhấn **Ctrl+B** rồi:
- `n`: task mới
- `c`: kết nối mới
- `d`: demo
- `s`: chạy/dừng
- `b`: phát lệnh
- `Tab` hoặc mũi tên: chuyển ô
- `z`: phóng to
- `t`: workflow (agent nào đang làm gì, đang chờ duyệt lệnh nào)
- `PgUp`: cuộn
- `?`: trợ giúp
- `q`: thoát

Nếu `npm start` đang chạy, `pac` nối vào máy chủ đó và các phiên vẫn chạy tiếp sau khi thoát `pac`.

**Mới ở v0.3:**
- Token truy cập: tiến trình khác hay người dùng khác trên cùng máy không điều khiển được terminal của bạn. Tắt bằng `PARALLEL_AI_AUTH=off`.
- Tab **Thay đổi** có **⤓ Tải .patch** và **Xuất patch cho reviewer…**. Nút thứ hai ghi patch ra file chỉ-đọc rồi mở hộp thoại bàn giao.
- Thông báo khi phiên kết thúc hoặc lỗi. Có thể bật thêm thông báo hệ thống trong **Cài đặt**.
- Tìm phiên bằng phím `/`. Các ô thống kê (đang chạy, lỗi, hoàn tất) cũng là bộ lọc.
- Thêm giao diện **Sáng** và **Theo hệ thống**.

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
