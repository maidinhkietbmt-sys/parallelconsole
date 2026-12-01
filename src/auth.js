import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Per-install access token. The Host/Origin checks stop other websites, but any local
 * process (or another user on a shared machine) could still open the WebSocket and drive
 * the terminals. The token closes that gap: the browser gets it once from the printed URL,
 * keeps it in an HttpOnly SameSite=Strict cookie, and every request must carry it.
 */
export const COOKIE = 'pac_token';
const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;

export function loadToken(dataDir) {
  const file = join(dataDir, 'access-token');
  try {
    const existing = readFileSync(file, 'utf8').trim();
    if (TOKEN_RE.test(existing)) return existing;
  } catch { /* first start */ }
  const token = randomBytes(32).toString('base64url');
  mkdirSync(dataDir, { recursive: true, mode: 0o700 }); // `pac` can run before the server ever created it
  writeFileSync(file, `${token}\n`, { mode: 0o600 });
  return token;
}

export function readCookie(header, name = COOKIE) {
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}

export function tokenMatches(expected, given) {
  if (typeof given !== 'string' || given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

export const cookieHeader = token => `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`;

export const LOCKED_PAGE = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Parallel AI Console</title>
<style>body{font:15px/1.5 system-ui,sans-serif;background:#0b0f14;color:#e6edf3;display:grid;place-items:center;min-height:100vh;margin:0}main{max-width:520px;padding:28px;border:1px solid #263241;border-radius:12px;background:#121923}code{background:#000;padding:2px 6px;border-radius:4px}p{color:#8b98a9}</style></head>
<body><main><h1>Cần liên kết truy cập</h1><p>Mở đường dẫn có <code>?token=…</code> được in trong cửa sổ đã chạy <code>npm start</code>, hoặc chạy <code>npm start -- --open</code> để tự mở trình duyệt.</p>
<p lang="en">Open the link with <code>?token=…</code> printed by <code>npm start</code>, or run <code>npm start -- --open</code>.</p></main></body></html>`;
