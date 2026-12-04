import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

export const tempDir = (prefix = 'pac-') => mkdtempSync(join(tmpdir(), prefix));

const tokens = new Map(); // port -> access token of the app listening there

export async function startApp(env = {}) {
  const dataDir = tempDir('pac-data-');
  const config = { ...loadConfig({ ...process.env, ...env }), dataDir, port: 0 };
  const app = createApp(config, { log: () => {} });
  const { port } = await app.listen();
  config.port = port;
  tokens.set(port, app.token);
  return { app, config, port, dataDir, token: app.token };
}

/** Minimal client speaking the v1 envelope. Host/Origin must be the configured loopback address. */
export async function connectClient(port, realPort = port, token = tokens.get(port)) {
  const headers = { Origin: `http://127.0.0.1:${port}`, Host: `127.0.0.1:${port}` };
  if (token) headers.Cookie = `pac_token=${token}`;
  const ws = new WebSocket(`ws://127.0.0.1:${realPort}/ws`, { headers });
  const events = [];
  const pending = new Map();
  const listeners = new Set();
  ws.on('message', raw => {
    const msg = JSON.parse(raw.toString());
    if (msg.requestId && pending.has(msg.requestId)) {
      const { resolve, reject } = pending.get(msg.requestId);
      pending.delete(msg.requestId);
      if (msg.type === 'error') reject(Object.assign(new Error(msg.payload.message), { code: msg.payload.code }));
      else resolve(msg.payload);
      return;
    }
    events.push(msg);
    for (const l of listeners) l(msg);
  });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  return {
    ws, events,
    request(type, payload = {}) {
      const requestId = crypto.randomUUID();
      return new Promise((resolve, reject) => {
        pending.set(requestId, { resolve, reject });
        ws.send(JSON.stringify({ version: 1, type, requestId, payload }));
      });
    },
    waitFor(predicate, timeoutMs = 8000) {
      const hit = events.find(predicate);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { listeners.delete(fn); reject(new Error('timeout waiting for event')); }, timeoutMs);
        const fn = msg => { if (predicate(msg)) { clearTimeout(timer); listeners.delete(fn); resolve(msg); } };
        listeners.add(fn);
      });
    },
    close: () => ws.close(),
  };
}
