// WebSocket client: v1 envelope, request/ack, bounded exponential backoff.
const listeners = new Map();
const pending = new Map();
let socket = null;
let attempts = 0;
let status = 'reconnecting';
let offlineTimer = null;

export const api = {
  on(type, fn) { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)).add(fn); return () => listeners.get(type).delete(fn); },
  status: () => status,
  connected: () => socket?.readyState === WebSocket.OPEN,
  request(type, payload = {}) {
    if (!this.connected()) return Promise.reject(new Error('Dashboard đang mất kết nối tới máy chủ.'));
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      pending.set(requestId, { resolve, reject });
      socket.send(JSON.stringify({ version: 1, type, requestId, payload }));
    });
  },
  /** Fire-and-forget (high-frequency input/resize). */
  send(type, payload) {
    if (this.connected()) socket.send(JSON.stringify({ version: 1, type, payload }));
  },
};

function fire(type, payload) {
  for (const fn of listeners.get(type) ?? []) fn(payload);
}

function setStatus(next) {
  status = next;
  fire('status', next);
}

export function connect() {
  socket = new WebSocket(`ws://${location.host}/ws`);
  socket.onopen = () => {
    attempts = 0;
    clearTimeout(offlineTimer);
    setStatus('connected');
  };
  socket.onmessage = event => {
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.requestId && pending.has(msg.requestId)) {
      const { resolve, reject } = pending.get(msg.requestId);
      pending.delete(msg.requestId);
      if (msg.type === 'error') reject(Object.assign(new Error(msg.payload.message), { code: msg.payload.code }));
      else resolve(msg.payload);
      return;
    }
    fire(msg.type, msg.payload);
  };
  let opened = false;
  socket.addEventListener('open', () => { opened = true; });
  socket.onclose = () => {
    // Rejected before opening: if the access cookie is missing or stale, reload to show the sign-in page.
    if (!opened) fetch('/', { method: 'HEAD', cache: 'no-store' }).then(r => { if (r.status === 401) location.reload(); }).catch(() => {});
    for (const { reject } of pending.values()) reject(new Error('Mất kết nối. Kiểm tra trạng thái trước khi thử lại.'));
    pending.clear();
    attempts += 1;
    const delay = Math.min(15000, 500 * 2 ** Math.min(attempts, 5)) + Math.random() * 300;
    setStatus(attempts > 4 ? 'offline' : 'reconnecting');
    setTimeout(connect, delay);
  };
}
