/** Build DOM safely: strings are always text nodes, never HTML. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'style') el.style.cssText = value;
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key === 'value') el.value = value;
    else if (key in el && typeof value !== 'string') el[key] = value;
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function toast(message, kind = 'info') {
  const el = h('div', { class: `toast ${kind}`, role: kind === 'error' ? 'alert' : 'status', text: message });
  $('#toasts').append(el);
  setTimeout(() => el.remove(), kind === 'error' ? 8000 : 3500);
}

export function elapsed(startedAt, endedAt) {
  if (!startedAt) return '—';
  const s = Math.max(0, Math.floor(((endedAt ? Date.parse(endedAt) : Date.now()) - Date.parse(startedAt)) / 1000));
  const p = n => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
}

export function timeAgo(iso) {
  if (!iso) return 'chưa kiểm tra';
  const d = new Date(iso);
  return d.toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
}

export function shortPath(path, keep = 2) {
  if (!path) return '';
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length <= keep ? path : `…/${parts.slice(-keep).join('/')}`;
}

export const stripAnsi = text => text.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)|\x1b[@-Z\\-_]/g, '');

export const PROVIDER_LETTER = { codex: 'CX', claude: 'CC', antigravity: 'AG', demo: 'DM' };
export const providerMark = provider => h('span', { class: `pmark ${provider}`, 'aria-hidden': 'true', text: PROVIDER_LETTER[provider] || '?' });

export const STATE_LABEL = {
  draft: 'Nháp', queued: 'Xếp hàng', starting: 'Đang khởi động', running: 'Đang chạy', waiting_input: 'Chờ duyệt',
  stopping: 'Đang dừng', stopped: 'Đã dừng', exited: 'Hoàn tất', failed: 'Lỗi',
};
export const AUTH_LABEL = {
  unknown: 'Chưa rõ', checking: 'Đang kiểm tra', authenticated: 'Đã đăng nhập', authenticationRequired: 'Cần đăng nhập',
  unavailable: 'Thiếu CLI', disabled: 'Đã tắt',
};
export const AVAIL_LABEL = { available: 'CLI sẵn sàng', missingExecutable: 'Không tìm thấy CLI', unsupportedPlatform: 'Không hỗ trợ', unknown: 'Chưa rõ' };
export const ROLE_LABEL = { implementer: 'Implementer', reviewer: 'Reviewer', tester: 'Tester', planner: 'Planner', debugger: 'Debugger', none: 'Không vai trò' };

export const chip = (state, label) => h('span', { class: `chip ${state}` }, h('i'), label);
export const ACTIVE = new Set(['starting', 'running', 'waiting_input', 'stopping']);
export const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
export const modKey = isMac ? '⌘' : 'Ctrl';
/** Sessions that take typed input: running, or waiting for the user to approve something. */
export const canInput = s => s.state === 'running' || s.state === 'waiting_input';
