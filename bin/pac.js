#!/usr/bin/env node
// Terminal UI for Parallel AI Console: `pac [folder]`, `pac demo`, `pac --help`.
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { format } from 'node:util';
import { loadToken } from '../src/auth.js';
import { loadConfig } from '../src/config.js';
import { connect } from '../src/tui/client.js';
import { TerminalUI } from '../src/tui/app.js';

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(`Parallel AI Console — giao diện terminal

  pac [thư mục]     Mở TUI; task mới dùng thư mục này làm workspace (mặc định: thư mục hiện tại)
  pac demo          Mở TUI và chạy ngay 4 phiên demo
  pac --help        Trợ giúp

Trong TUI: nhấn Ctrl+B rồi ? để xem phím tắt. Ctrl+B q để thoát.
Nếu máy chủ web (npm start) đang chạy, pac nối vào đó và các phiên vẫn chạy sau khi thoát.
Nếu chưa, pac tự chạy máy chủ bên trong; thoát pac sẽ dừng các phiên.`);
  process.exit(0);
}
if (!process.stdin.isTTY || !process.stdout.isTTY) {
  console.error('pac cần một terminal tương tác (TTY).');
  process.exit(1);
}

const demo = args[0] === 'demo';
const folder = resolve(demo || !args[0] ? process.cwd() : args[0]);
if (!existsSync(folder) || !statSync(folder).isDirectory()) {
  console.error(`Không tìm thấy thư mục: ${folder}`);
  process.exit(1);
}

const config = loadConfig();
const open = url => {
  const [cmd, cmdArgs] = process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  execFile(cmd, cmdArgs, { windowsHide: true }, () => {});
};

let embedded = null;
let client;
const token = config.auth ? loadToken(config.dataDir) : null;
try {
  client = await connect({ port: config.port, address: config.address, token });
} catch (error) {
  if (error.code !== 'ECONNREFUSED') {
    console.error(`Không nối được máy chủ ở ${config.address}:${config.port}: ${error.message}`);
    console.error('Nếu cổng đang bị chương trình khác dùng, đặt PORT=<cổng khác>.');
    process.exit(1);
  }
  // No server yet: run one in this process. Its console output would corrupt the screen, so it goes to a file.
  const logFile = join(config.dataDir, 'tui-server.log');
  const toFile = (...parts) => { try { appendFileSync(logFile, `${new Date().toISOString()} ${format(...parts)}\n`); } catch { /* ignore */ } };
  console.log = toFile;
  console.error = toFile;
  console.warn = toFile;
  const { createApp } = await import('../src/app.js');
  embedded = createApp(config, { log: toFile });
  await embedded.listen();
  client = await connect({ port: config.port, address: config.address, token: embedded.token });
}

const webUrl = `http://${config.address}:${config.port}/${token ? `?token=${token}` : ''}`;
let ui;
const restore = () => { try { ui?.stop(); process.stdin.setRawMode(false); } catch { /* already restored */ } };
const exit = async (code = 0) => {
  restore();
  client.close();
  if (embedded) await Promise.race([embedded.close(), new Promise(r => setTimeout(r, 2500))]);
  process.exit(code);
};

process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.setEncoding('utf8');
ui = new TerminalUI({
  client, input: process.stdin, output: process.stdout,
  cols: process.stdout.columns || 100, rows: process.stdout.rows || 30,
  cwd: folder, embedded: Boolean(embedded), webUrl, openUrl: open, onExit: () => exit(0),
});
process.stdout.on('resize', () => ui.resize(process.stdout.columns, process.stdout.rows));
process.on('uncaughtException', error => { restore(); console.error(error); process.exit(1); });
process.once('SIGTERM', () => exit(0));
ui.start();
if (demo) ui.demo();
