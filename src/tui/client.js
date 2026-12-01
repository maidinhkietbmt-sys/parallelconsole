import { WebSocket } from 'ws';

/** WebSocket client for the v1 protocol, used by the terminal UI (same API the browser uses). */
export function connect({ port, address = '127.0.0.1', token }) {
  return new Promise((resolve, reject) => {
    const headers = { Origin: `http://${address}:${port}`, Host: `${address}:${port}` };
    if (token) headers.Cookie = `pac_token=${token}`;
    const ws = new WebSocket(`ws://${address}:${port}/ws`, { headers });
    const listeners = new Map();
    const pending = new Map();
    // Server pushes (state snapshot, output replay) arrive right after "open"; hold them until the UI is wired.
    let started = false;
    const queue = [];
    const client = {
      ws,
      start() { started = true; for (const [type, payload] of queue.splice(0)) fire(type, payload); },
      on(type, fn) { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)).add(fn); },
      request(type, payload = {}) {
        if (ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Mất kết nối tới máy chủ.'));
        const requestId = crypto.randomUUID();
        return new Promise((ok, fail) => {
          pending.set(requestId, { ok, fail });
          ws.send(JSON.stringify({ version: 1, type, requestId, payload }));
        });
      },
      send(type, payload) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ version: 1, type, payload })); },
      close() { ws.close(); },
    };
    const fire = (type, payload) => {
      if (!started) { queue.push([type, payload]); return; }
      for (const fn of listeners.get(type) ?? []) fn(payload);
    };
    ws.on('message', raw => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (msg.requestId && pending.has(msg.requestId)) {
        const { ok, fail } = pending.get(msg.requestId);
        pending.delete(msg.requestId);
        if (msg.type === 'error') fail(Object.assign(new Error(msg.payload.message), { code: msg.payload.code }));
        else ok(msg.payload);
        return;
      }
      fire(msg.type, msg.payload);
    });
    ws.on('close', () => {
      for (const { fail } of pending.values()) fail(new Error('Mất kết nối tới máy chủ.'));
      pending.clear();
      fire('close');
    });
    ws.once('open', () => resolve(client));
    ws.once('error', reject);
    ws.once('unexpected-response', (_req, res) => reject(Object.assign(new Error(`Máy chủ từ chối kết nối (HTTP ${res.statusCode}).`), { status: res.statusCode })));
  });
}
