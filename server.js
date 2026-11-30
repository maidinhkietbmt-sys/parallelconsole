import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { accessSync, constants, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node-pty';
import { WebSocket, WebSocketServer } from 'ws';

const root = fileURLToPath(new URL('.', import.meta.url));
const home = resolve(process.env.PARALLEL_AI_DATA || join(homedir(), '.parallel-ai-console'));
const port = Number(process.env.PORT || 4173);
const address = '127.0.0.1';
const origin = `http://${address}:${port}`;
const historyLimit = 100_000;
const profileFile = join(home, 'profiles.json');
const sessions = new Map();
const actions = new Map([
  ['run', []],
  ['login', ['login']],
  ['device', ['login', '--device-auth']],
  ['status', ['login', 'status']],
  ['logout', ['logout']],
]);

process.umask(0o077);
mkdirSync(home, { recursive: true, mode: 0o700 });

let profiles = [];
try {
  profiles = JSON.parse(readFileSync(profileFile, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

function saveProfiles(next) {
  const temporary = join(home, 'profiles.tmp');
  writeFileSync(temporary, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  renameSync(temporary, profileFile);
  profiles = next;
}

function announceState() {
  broadcast({ type: 'state', profiles: publicProfiles() });
}

function publicProfiles() {
  return profiles.map(profile => {
    const session = sessions.get(profile.id);
    return {
      ...profile,
      runId: session?.runId ?? null,
      state: session?.state ?? 'idle',
      action: session?.action ?? null,
      exitCode: session?.exitCode ?? null,
    };
  });
}

function send(socket, message) {
  if (socket.readyState !== WebSocket.OPEN) return;
  if (socket.bufferedAmount > 8_000_000) {
    socket.terminate();
    return;
  }
  socket.send(JSON.stringify(message));
}

function broadcast(message) {
  for (const socket of sockets.clients) send(socket, message);
}

function normalizedFields({ name, cwd }) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 48) {
    throw new Error('Tên hồ sơ phải dài từ 1 đến 48 ký tự.');
  }
  if (typeof cwd !== 'string' || !isAbsolute(cwd) || cwd.length > 4096) {
    throw new Error('Nhập đường dẫn tuyệt đối tới thư mục làm việc.');
  }
  let directory;
  try {
    directory = realpathSync(cwd);
    if (!statSync(directory).isDirectory()) throw new Error();
    accessSync(directory, constants.R_OK | constants.X_OK);
  } catch {
    throw new Error('Thư mục làm việc không tồn tại hoặc không thể truy cập.');
  }
  return { name: name.trim(), cwd: directory };
}

function locateCodex() {
  const executable = process.env.PARALLEL_AI_CODEX || 'codex';
  const candidates = isAbsolute(executable)
    ? [executable]
    : (process.env.PATH || '').split(':').filter(Boolean).map(directory => resolve(directory, executable));

  for (const candidate of candidates) {
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  throw new Error('Không tìm thấy Codex CLI. Cài Codex CLI hoặc khai báo PARALLEL_AI_CODEX.');
}

function startSession(profile, action, message) {
  if (!actions.has(action) || (profile.kind === 'demo' && action !== 'run')) {
    throw new Error('Thao tác không hợp lệ cho hồ sơ này.');
  }
  if (sessions.get(profile.id)?.terminal) throw new Error('Hồ sơ đang có một tiến trình.');
  const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' };
  for (const name of [
    'OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'OPENAI_ACCESS_TOKEN',
    'OPENAI_IDENTITY_TOKEN_FILE', 'OPENAI_FEDERATION_RULE_ID', 'OPENAI_BASE_URL',
    'CODEX_HOME',
  ]) delete env[name];

  let executable = process.execPath;
  let args = [join(root, 'demo.js'), profile.name];
  if (profile.kind === 'codex') {
    executable = locateCodex();
    env.CODEX_HOME = join(home, 'codex', profile.id);
    mkdirSync(env.CODEX_HOME, { recursive: true, mode: 0o700 });
    args = ['-c', 'cli_auth_credentials_store="file"', ...actions.get(action)];
  }

  const terminal = spawn(executable, args, {
    name: 'xterm-256color',
    cols: size(message.cols, 80, 500),
    rows: size(message.rows, 24, 200),
    cwd: profile.cwd,
    env,
  });
  const session = { terminal, runId: randomUUID(), action, state: 'running', exitCode: null, history: '' };
  sessions.set(profile.id, session);
  terminal.onData(data => {
    session.history = (session.history + data).slice(-historyLimit);
    broadcast({ type: 'output', profileId: profile.id, runId: session.runId, data });
  });
  terminal.onExit(({ exitCode, signal }) => {
    const stopped = session.state === 'stopping';
    clearTimeout(session.killTimer);
    session.terminal = null;
    session.exitCode = exitCode;
    session.state = stopped ? 'stopped' : exitCode === 0 && !signal ? 'exited' : 'failed';
    announceState();
  });
  announceState();
}

function stopSession(session) {
  if (!session?.terminal || session.state === 'stopping') return;
  session.state = 'stopping';
  session.terminal.kill('SIGHUP');
  session.killTimer = setTimeout(() => session.terminal?.kill('SIGKILL'), 1800);
  session.killTimer.unref();
}

function size(value, fallback, maximum) {
  return Number.isInteger(value) ? Math.min(maximum, Math.max(2, value)) : fallback;
}

function handle(message) {
  if (message.type === 'create') {
    saveProfiles([...profiles, {
      id: randomUUID(), kind: 'codex', ...normalizedFields(message),
    }]);
    announceState();
    return;
  }
  if (message.type === 'createDemos') {
    if (profiles.some(profile => profile.kind === 'demo')) {
      throw new Error('Bảng đã có hồ sơ demo.');
    }
    const demos = ['Codex cá nhân', 'Codex nghiên cứu', 'Codex dự án'].map(name => ({
      id: randomUUID(), kind: 'demo', name, cwd: root,
    }));
    saveProfiles([...profiles, ...demos]);
    announceState();
    for (const profile of demos) startSession(profile, 'run', {});
    return;
  }
  const profile = profiles.find(item => item.id === message.profileId);
  if (!profile) throw new Error('Không tìm thấy hồ sơ.');
  const session = sessions.get(profile.id);
  if (message.type === 'start') {
    startSession(profile, message.action, message);
  } else if (message.type === 'stop') {
    stopSession(session);
    announceState();
  } else if (message.type === 'input') {
    if (typeof message.data === 'string' && session?.state === 'running' && session.runId === message.runId) {
      session.terminal.write(message.data);
    }
  } else if (message.type === 'resize') {
    if (session?.state === 'running' && session.runId === message.runId) {
      session.terminal.resize(size(message.cols, 80, 500), size(message.rows, 24, 200));
    }
  } else if (message.type === 'update' || message.type === 'remove') {
    if (session?.terminal) throw new Error('Dừng phiên này trước khi chỉnh sửa hoặc gỡ hồ sơ.');
    if (message.type === 'update') {
      const fields = normalizedFields(message);
      saveProfiles(profiles.map(item => item.id === profile.id ? { ...item, ...fields } : item));
    } else {
      saveProfiles(profiles.filter(item => item.id !== profile.id));
      sessions.delete(profile.id);
    }
    announceState();
  } else {
    throw new Error('Thao tác không hợp lệ.');
  }
}

const files = new Map([
  ['/', ['public/index.html', 'text/html']],
  ['/style.css', ['public/style.css', 'text/css']],
  ['/app.js', ['public/app.js', 'text/javascript']],
  ['/xterm.js', ['node_modules/@xterm/xterm/lib/xterm.js', 'text/javascript']],
  ['/xterm.css', ['node_modules/@xterm/xterm/css/xterm.css', 'text/css']],
  ['/fit.js', ['node_modules/@xterm/addon-fit/lib/addon-fit.js', 'text/javascript']],
]);

const server = createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy',
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  if (req.headers.host !== `${address}:${port}`) {
    res.writeHead(403).end();
    return;
  }
  const file = files.get(req.url);
  if (!file || req.method !== 'GET') {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'Content-Type': `${file[1]}; charset=utf-8` });
  res.end(readFileSync(join(root, file[0])));
});

const sockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
server.on('upgrade', (req, socket, head) => {
  if (req.url !== '/terminal' || req.headers.origin !== origin || req.headers.host !== `${address}:${port}`) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    return;
  }
  sockets.handleUpgrade(req, socket, head, ws => sockets.emit('connection', ws));
});
sockets.on('connection', socket => {
  socket.on('error', () => {});
  send(socket, { type: 'state', profiles: publicProfiles() });
  for (const [profileId, session] of sessions) {
    send(socket, { type: 'output', profileId, runId: session.runId, data: session.history, replay: true });
  }
  socket.on('message', raw => {
    let request;
    try {
      request = JSON.parse(raw.toString());
      if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('Yêu cầu không hợp lệ.');
      handle(request);
      if (request.requestId) send(socket, { type: 'ack', requestId: request.requestId });
    } catch (error) {
      send(socket, { type: 'error', requestId: request?.requestId, message: error.message });
    }
  });
});

server.listen(port, address, () => console.log(`Parallel AI Console • ${origin}`));
function close() {
  for (const session of sessions.values()) stopSession(session);
  for (const socket of sockets.clients) socket.terminate();
  server.close();
  setTimeout(() => process.exit(0), 2000);
}
process.once('SIGINT', close);
process.once('SIGTERM', close);
