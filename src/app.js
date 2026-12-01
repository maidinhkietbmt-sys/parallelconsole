import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { cookieHeader, loadToken, LOCKED_PAGE, readCookie, tokenMatches } from './auth.js';
import { appRoot } from './config.js';
import { migrateLegacyProfiles } from './migrations.js';
import { SessionManager } from './sessions/session-manager.js';
import { Store } from './storage.js';
import { createHandlers } from './websocket/handlers.js';
import { dispatch, envelope } from './websocket/protocol.js';

const STATIC = new Map([
  ['/', ['public/index.html', 'text/html']],
  ['/style.css', ['public/style.css', 'text/css']],
  ['/xterm.js', ['node_modules/@xterm/xterm/lib/xterm.js', 'text/javascript']],
  ['/xterm.css', ['node_modules/@xterm/xterm/css/xterm.css', 'text/css']],
  ['/fit.js', ['node_modules/@xterm/addon-fit/lib/addon-fit.js', 'text/javascript']],
  ...['app', 'api', 'store', 'terminals', 'dashboard', 'connections', 'tasks', 'git', 'modals', 'command-palette', 'utils', 'inspector', 'views']
    .map(name => [`/js/${name}.js`, [`public/js/${name}.js`, 'text/javascript']]),
]);

class Activity {
  constructor() { this.items = []; }
  add(text) {
    this.items.unshift({ id: crypto.randomUUID(), text, at: new Date().toISOString() });
    this.items.length = Math.min(this.items.length, 200);
    this.onAdd?.(this.items[0]);
  }
  list() { return this.items; }
}

export function createApp(config, { log = console.log } = {}) {
  const store = new Store(config.dataDir);
  if (store.recoveredFrom) log(`state.json was unreadable; it was moved to ${store.recoveredFrom} and the dashboard started with empty metadata.`);
  const migration = migrateLegacyProfiles(store);
  if (migration.migrated) log(`Migrated ${migration.migrated} legacy Codex profile(s).`);
  if (migration.skipped?.length) log(`Skipped ${migration.skipped.length} legacy record(s); see migration report in ${config.dataDir}.`);

  // Resolved from the real listening port (supports port 0 in tests).
  const allowedHosts = new Set();
  const allowedOrigins = new Set();
  const allowPort = actual => {
    for (const host of [`${config.address}:${actual}`, `localhost:${actual}`]) { allowedHosts.add(host); allowedOrigins.add(`http://${host}`); }
  };
  let sockets;

  const emit = (type, payload) => {
    if (!sockets) return;
    const text = JSON.stringify(envelope(type, payload));
    for (const socket of sockets.clients) send(socket, text);
  };
  const activity = new Activity();
  activity.onAdd = item => emit('activity.added', { item });
  const manager = new SessionManager({ store, config, emit });
  const { handlers, snapshot, stop, exportPatch } = createHandlers({ store, manager, config, emit, activity });
  const token = config.auth === false ? null : loadToken(config.dataDir);

  function send(socket, text) {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > 8_000_000) { socket.terminate(); return; }
    socket.send(text);
  }

  const authorized = req => !token || tokenMatches(token, readCookie(req.headers.cookie));

  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    if (!allowedHosts.has(req.headers.host)) { res.writeHead(403).end(); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }).end(); return; }
    const [url, query = ''] = (req.url || '/').split('?');
    if (token && !authorized(req)) {
      const given = new URLSearchParams(query).get('token');
      if (url === '/' && tokenMatches(token, given)) {
        // Exchange the one-time URL token for a cookie and drop it from the address bar.
        res.writeHead(302, { 'Set-Cookie': cookieHeader(token), Location: '/' }).end();
        return;
      }
      if (url === '/') res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' }).end(LOCKED_PAGE);
      else res.writeHead(401).end();
      return;
    }
    const diffMatch = url.match(/^\/diff\/([A-Za-z0-9-]{1,64})\.patch$/);
    if (diffMatch) {
      try {
        const { patch, sessionName } = await exportPatch(diffMatch[1]);
        res.writeHead(200, { 'Content-Type': 'text/x-diff; charset=utf-8', 'Content-Disposition': `attachment; filename="${sessionName}.patch"` });
        res.end(patch);
      } catch (error) { res.writeHead(error.code === 'NOT_FOUND' ? 404 : 409, { 'Content-Type': 'text/plain; charset=utf-8' }).end(error.message); }
      return;
    }
    const logMatch = url.match(/^\/logs\/([A-Za-z0-9-]{1,64})\.log$/);
    if (logMatch) {
      const session = store.get('sessions', logMatch[1]);
      if (!session?.historyPath) { res.writeHead(404).end(); return; }
      try {
        const body = readFileSync(session.historyPath);
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="session-${session.id.slice(0, 8)}.log"` });
        res.end(body);
      } catch { res.writeHead(404).end(); }
      return;
    }
    const file = STATIC.get(url);
    if (!file) { res.writeHead(404).end(); return; }
    try {
      res.writeHead(200, { 'Content-Type': `${file[1]}; charset=utf-8` });
      res.end(readFileSync(join(appRoot, file[0])));
    } catch { res.writeHead(404).end(); }
  });

  sockets = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/ws' || !allowedOrigins.has(req.headers.origin) || !allowedHosts.has(req.headers.host) || !authorized(req)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(req, socket, head, ws => sockets.emit('connection', ws));
  });
  sockets.on('connection', socket => {
    socket.on('error', () => {});
    send(socket, JSON.stringify(envelope('app.state', snapshot())));
    for (const item of manager.replay()) send(socket, JSON.stringify(envelope('session.outputReplay', item)));
    socket.on('message', async raw => {
      const { reply } = await dispatch(handlers, raw.toString());
      if (reply) send(socket, JSON.stringify(reply));
    });
  });

  return {
    server, store, manager, token,
    listen: () => new Promise(resolve => server.listen(config.port, config.address, () => { allowPort(server.address().port); resolve(server.address()); })),
    close: () => new Promise(resolve => {
      stop();
      manager.shutdown();
      for (const socket of sockets.clients) socket.terminate();
      server.close(() => resolve());
    }),
  };
}
