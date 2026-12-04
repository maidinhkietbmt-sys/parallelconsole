import { Pane } from './pane.js';
import { layoutGrid, padEnd, Screen, textWidth, truncate } from './screen.js';

const PREFIX = '\x02'; // Ctrl+B, as in tmux
const MOUSE_REPORT = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;
const ACTIVE = new Set(['starting', 'running', 'waiting_input', 'stopping']);
const INPUT = new Set(['running', 'waiting_input']);
const STATE_LABEL = {
  draft: 'Nháp', queued: 'Xếp hàng', starting: 'Đang khởi động', running: 'Đang chạy', waiting_input: 'Chờ duyệt',
  stopping: 'Đang dừng', stopped: 'Đã dừng', exited: 'Hoàn tất', failed: 'Lỗi',
};
const STATE_STYLE = { running: '38;5;78', waiting_input: '38;5;221', starting: '38;5;221', queued: '38;5;221', stopping: '38;5;221', failed: '38;5;203', exited: '38;5;245', stopped: '38;5;245', draft: '38;5;245' };
// Workflow phases read by the server from each agent's screen (src/sessions/workflow.js).
const PHASE = {
  starting: ['◌', 'Đang khởi động', '38;5;39'], working: ['⚙', 'Đang làm', '38;5;78'], approval: ['⏸', 'Chờ bạn duyệt', '38;5;221;1'],
  idle: ['☕', 'Rảnh, chờ lệnh', '38;5;245'], ended: ['■', 'Đã kết thúc', '38;5;245'],
};
const STEP_ICON = { start: '▶', end: '■', run: '$', edit: '✎', explore: '⌕', web: '⌁', tool: '◆', approval: '⏸' };
function phaseOf(s) {
  if (!ACTIVE.has(s.state)) return null;
  if (s.state === 'starting') return 'starting';
  return s.workflow?.phase && s.workflow.phase !== 'ended' ? s.workflow.phase : 'working';
}
function since(iso) {
  const s = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${Math.floor(s / 3600)}h${String(Math.floor(s / 60) % 60).padStart(2, '0')}m`;
}
const PROVIDER = { codex: ['CX', '38;5;36'], claude: ['CC', '38;5;173'], antigravity: ['AG', '38;5;111'], demo: ['DM', '38;5;141'] };
const ROLES = { i: 'implementer', r: 'reviewer', t: 'tester', p: 'planner', d: 'debugger', '-': 'none', n: 'none' };
const ROLE_CYCLE = ['implementer', 'reviewer', 'tester', 'planner', 'debugger'];
const S = { bar: '48;5;236;38;5;252', barDim: '48;5;236;38;5;245', accent: '38;5;39;1', border: '38;5;240', dim: '38;5;245', key: '48;5;238;38;5;255;1', warn: '38;5;221', bad: '38;5;203', ok: '38;5;78' };

function elapsed(start, end) {
  if (!start) return '';
  const s = Math.max(0, Math.floor(((end ? Date.parse(end) : Date.now()) - Date.parse(start)) / 1000));
  const p = n => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
}

/** Split raw terminal input into keys: escape sequences stay whole, everything else is one code point. */
export function tokenize(data) {
  const out = [];
  for (let i = 0; i < data.length;) {
    if (data[i] === '\x1b' && (data[i + 1] === '[' || data[i + 1] === 'O')) {
      let j = i + 2;
      while (j < data.length && !/[@-~]/.test(data[j])) j++;
      out.push(data.slice(i, j + 1));
      i = j + 1;
    } else {
      const ch = String.fromCodePoint(data.codePointAt(i));
      out.push(ch);
      i += ch.length;
    }
  }
  return out;
}

/** "1 2" → [1,2], "1x3 2" → [1,1,1,2]. Returns null when the text is not valid for `max` connections. */
export function parseAssignments(text, max) {
  const out = [];
  for (const token of text.trim().split(/[\s,]+/).filter(Boolean)) {
    const m = token.match(/^(\d+)(?:[x*](\d+))?$/i);
    if (!m) return null;
    const index = Number(m[1]);
    const times = Number(m[2] ?? 1);
    if (index < 1 || index > max || times < 1 || times > 12) return null;
    for (let i = 0; i < times; i++) out.push(index);
  }
  return out.length && out.length <= 12 ? out : null;
}

export function parseRoles(text, count) {
  const given = text.trim().toLowerCase().split(/[\s,]+/).filter(Boolean)
    .map(t => ROLES[t] ?? (Object.values(ROLES).includes(t) ? t : null));
  if (given.includes(null)) return null;
  return Array.from({ length: count }, (_, i) => given[i] ?? (given.length ? 'none' : count === 1 ? 'implementer' : ROLE_CYCLE[i % ROLE_CYCLE.length]));
}

/**
 * Terminal UI: every session is a pane in a tmux-like grid. Keys go to the focused pane;
 * Ctrl+B starts a command (Ctrl+B ? lists them).
 */
export class TerminalUI {
  constructor({ client, input, output, cols, rows, cwd, embedded = false, webUrl = null, openUrl = () => {}, onExit = () => {} }) {
    Object.assign(this, { client, input, output, cwd, embedded, webUrl, openUrl, onExit });
    this.state = { providers: [], connections: [], workspaces: [], tasks: [], sessions: [] };
    this.screen = new Screen(cols, rows);
    this.panes = new Map();
    this.focusKey = null;
    this.zoom = false;
    this.activeOnly = false;
    this.mode = 'normal';
    this.prompt = null;
    this.overlay = null;
    this.message = null;
    this.layout = { items: [], rects: [] };
    this.scheduled = null;
    this.forceNext = true;
    this.closed = false;
    this.pendingMouse = '';
  }

  // ---------- lifecycle ----------
  start() {
    const c = this.client;
    c.on('app.state', snapshot => { Object.assign(this.state, snapshot); this.syncPanes(); this.render(); });
    c.on('session.updated', ({ session }) => this.upsertSession(session));
    c.on('connection.updated', ({ connection }) => { this.upsert('connections', connection); this.render(); });
    c.on('connection.terminal', info => {
      const conn = this.state.connections.find(x => x.id === info.connectionId);
      if (conn) conn.terminal = { runId: info.runId, action: info.action, state: info.state, exitCode: info.exitCode };
      if (info.state !== 'running') this.say(`${info.action === 'login' ? 'Đăng nhập' : 'Đăng xuất'} “${conn?.name ?? ''}” kết thúc (${info.state === 'exited' ? 'thành công' : `mã ${info.exitCode}`}).`, info.state === 'exited' ? 'ok' : 'bad');
      this.syncPanes();
      this.render();
    });
    c.on('session.output', ({ sessionId, runId, data }) => this.pane('session', sessionId).write(runId, data));
    c.on('connection.output', ({ connectionId, runId, data }) => this.pane('connection', connectionId).write(runId, data));
    c.on('session.outputReplay', item => {
      if (item.sessionId) this.pane('session', item.sessionId).write(item.runId, item.data, true);
      else if (item.connectionId && item.state === 'running') this.pane('connection', item.connectionId).write(item.runId, item.data, true);
    });
    c.on('close', () => { if (!this.closed) { this.say('Mất kết nối tới máy chủ. Nhấn Ctrl+B q để thoát.', 'bad'); } });
    this.onData = data => this.handleInput(String(data));
    this.input.on('data', this.onData);
    this.output.write('\x1b[?1049h\x1b[?2004h\x1b[?1000h\x1b[?1006h\x1b[?25l\x1b[2J');
    this.ticker = setInterval(() => { if (this.state.sessions.some(s => ACTIVE.has(s.state))) this.render(); }, 1000);
    this.ticker.unref?.();
    c.start();
    this.render();
  }

  stop() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.ticker);
    clearTimeout(this.scheduled);
    clearTimeout(this.escapeTimer);
    this.input.off?.('data', this.onData);
    this.output.write('\x1b[0m\x1b[?1006l\x1b[?1000l\x1b[?2004l\x1b[?25h\x1b[?1049l');
    for (const pane of this.panes.values()) pane.dispose();
  }

  resize(cols, rows) {
    this.screen.resize(cols, rows);
    this.forceNext = true;
    this.render();
  }

  // ---------- state ----------
  upsert(list, record) {
    const i = this.state[list].findIndex(x => x.id === record.id);
    if (i === -1) this.state[list].push(record); else this.state[list][i] = record;
  }

  upsertSession(session) {
    const before = this.state.sessions.find(s => s.id === session.id)?.state;
    this.upsert('sessions', session);
    if (session.runId) this.pane('session', session.id).setRun(session.runId);
    if (before && ACTIVE.has(before) && (session.state === 'exited' || session.state === 'failed')) {
      const ok = session.state === 'exited';
      this.say(`${ok ? '✓ Hoàn tất' : `✗ Lỗi (mã ${session.exitCode ?? '?'})`}: ${this.sessionName(session)}`, ok ? 'ok' : 'bad');
      this.output.write('\x07');
    }
    this.syncPanes();
    this.render();
  }

  pane(kind, id) {
    const key = `${kind}:${id}`;
    let pane = this.panes.get(key);
    if (!pane) { pane = new Pane(kind, id, () => this.render()); this.panes.set(key, pane); }
    return pane;
  }

  syncPanes() {
    const live = new Set([...this.state.sessions.map(s => `session:${s.id}`), ...this.state.connections.map(c => `connection:${c.id}`)]);
    for (const [key, pane] of this.panes) if (!live.has(key)) { pane.dispose(); this.panes.delete(key); }
  }

  /** Panes to show: running sign-in terminals first, then sessions grouped by newest task. */
  items() {
    const logins = this.state.connections.filter(c => c.terminal?.state === 'running').map(c => ({ kind: 'connection', id: c.id, record: c }));
    const taskOrder = new Map(this.state.tasks.map(t => [t.id, t.createdAt ?? '']));
    const sessions = this.state.sessions
      .filter(s => !s.archived && (!this.activeOnly || ACTIVE.has(s.state)))
      .sort((a, b) => (taskOrder.get(b.taskId) ?? '').localeCompare(taskOrder.get(a.taskId) ?? '') || a.createdAt.localeCompare(b.createdAt))
      .map(s => ({ kind: 'session', id: s.id, record: s }));
    return [...logins, ...sessions];
  }

  focused() {
    const items = this.items();
    return items.find(i => `${i.kind}:${i.id}` === this.focusKey) ?? items[0] ?? null;
  }

  sessionName(s) {
    const c = this.state.connections.find(x => x.id === s.connectionId);
    const t = this.state.tasks.find(x => x.id === s.taskId);
    return `${c?.name ?? '?'} · ${s.role !== 'none' ? `${s.role} · ` : ''}${t?.title ?? ''}`;
  }

  say(text, tone = 'info') {
    this.message = { text, tone, at: Date.now() };
    clearTimeout(this.messageTimer);
    this.messageTimer = setTimeout(() => { this.message = null; this.render(); }, tone === 'bad' ? 10000 : 5000);
    this.messageTimer.unref?.();
    this.render();
  }

  // ---------- rendering ----------
  render() {
    if (this.closed || this.scheduled) return;
    this.scheduled = setTimeout(() => { this.scheduled = null; this.draw(); }, 16);
  }

  draw() {
    if (this.closed) return;
    const sc = this.screen;
    sc.clear();
    const { cols, rows } = sc;
    const items = this.items();
    const focus = this.focused();
    this.focusKey = focus ? `${focus.kind}:${focus.id}` : null;

    // Top bar
    sc.fill(0, 0, cols, 1, ' ', S.bar);
    const running = this.state.sessions.filter(s => ACTIVE.has(s.state)).length;
    const failed = this.state.sessions.filter(s => s.state === 'failed' && !s.archived).length;
    let x = sc.text(1, 0, '∥ Parallel AI Console', `${S.bar};1`);
    x = sc.text(x, 0, `  ${running} đang chạy`, running ? `${S.bar};38;5;78` : S.barDim);
    if (failed) x = sc.text(x, 0, ` · ${failed} lỗi`, `${S.bar};38;5;203`);
    x = sc.text(x, 0, ` · ${items.length} ô${this.activeOnly ? ' (chỉ đang chạy)' : ''}`, S.barDim);
    const right = `${this.embedded ? 'máy chủ nhúng' : 'đã nối máy chủ'} · Ctrl+B ? trợ giúp `;
    if (x + textWidth(right) + 2 < cols) sc.text(cols - textWidth(right), 0, right, S.barDim);

    // Panes
    const area = { x: 0, y: 1, w: cols, h: Math.max(1, rows - 2) };
    let shown = [];
    let rects = [];
    let pageInfo = '';
    if (items.length) {
      if (this.zoom && focus) {
        shown = [focus];
        rects = [{ x: 0, y: 0, w: area.w, h: area.h }];
      } else {
        const grid = layoutGrid(items.length, area.w, area.h);
        const index = Math.max(0, items.indexOf(focus));
        const page = Math.floor(index / grid.capacity);
        shown = items.slice(page * grid.capacity, page * grid.capacity + grid.capacity);
        rects = layoutGrid(shown.length, area.w, area.h).rects;
        if (items.length > grid.capacity) pageInfo = `trang ${page + 1}/${Math.ceil(items.length / grid.capacity)} · Ctrl+B Tab để chuyển`;
        this.gridCols = layoutGrid(shown.length, area.w, area.h).cols ?? 1;
        this.pageStart = page * grid.capacity;
      }
      shown.forEach((item, i) => this.drawPane(item, rects[i], area, item === focus, items.indexOf(item) + 1));
    } else {
      const lines = ['Chưa có phiên nào.', '', 'Ctrl+B n   tạo task mới (giao cho một hoặc nhiều agent)', 'Ctrl+B c   thêm kết nối Codex / Claude Code / Antigravity', 'Ctrl+B d   chạy 4 phiên demo, không cần tài khoản', 'Ctrl+B ?   mọi phím tắt'];
      lines.forEach((line, i) => sc.text(Math.max(0, Math.floor((cols - 56) / 2)), Math.floor(rows / 2) - 3 + i, line, i === 0 ? '1' : S.dim));
    }
    this.layout = { items, shown, rects, area };

    // Bottom bar
    const y = rows - 1;
    sc.fill(0, y, cols, 1, ' ', S.bar);
    let cursor = null;
    if (this.prompt) {
      const label = ` ${this.prompt.label} `;
      const lx = sc.text(0, y, label, `${S.bar};1;38;5;39`);
      const room = cols - lx - 1;
      let value = this.prompt.value;
      while (textWidth(value) > room - 1) value = value.slice(1);
      const end = sc.text(lx, y, value, S.bar);
      cursor = { x: end, y };
    } else if (this.mode === 'prefix') {
      this.keyHints(y, [['?', 'trợ giúp'], ['n', 'task'], ['c', 'kết nối'], ['s', 'chạy/dừng'], ['b', 'phát lệnh'], ['z', 'phóng to'], ['Tab', 'ô kế'], ['PgUp', 'cuộn'], ['q', 'thoát']], 'Ctrl+B ');
    } else if (this.message) {
      sc.text(1, y, truncate(this.message.text, cols - 2), `${S.bar};${S[this.message.tone] ?? ''}`.replace(/;$/, ''));
    } else {
      const hint = pageInfo || (focus ? 'Gõ để nhập vào ô đang chọn · Ctrl+B rồi một phím để ra lệnh' : '');
      sc.text(1, y, truncate(hint, cols - 2), S.barDim);
    }

    if (this.overlay) this.drawOverlay();

    // Cursor: the focused live pane's cursor, or the prompt caret.
    if (!cursor && !this.overlay && focus && this.mode === 'normal') {
      const i = shown.indexOf(focus);
      const pane = this.panes.get(this.focusKey);
      const pos = pane?.runId && this.isLive(focus) ? pane.cursor() : null;
      if (i >= 0 && pos) {
        const r = rects[i];
        if (pos.x < r.w - 2 && pos.y < r.h - 2) cursor = { x: area.x + r.x + 1 + pos.x, y: area.y + r.y + 1 + pos.y };
      }
    }
    let out = sc.flush(this.forceNext);
    this.forceNext = false;
    out += cursor ? `\x1b[${cursor.y + 1};${cursor.x + 1}H\x1b[?25h` : '\x1b[?25l';
    this.output.write(out);
  }

  keyHints(y, pairs, lead = '') {
    let x = 1;
    if (lead) x = this.screen.text(x, y, lead, `${S.bar};1;38;5;39`);
    for (const [k, label] of pairs) {
      if (x + textWidth(k) + textWidth(label) + 3 > this.screen.cols) break;
      x = this.screen.text(x, y, ` ${k} `, S.key);
      x = this.screen.text(x, y, ` ${label}  `, S.bar);
    }
  }

  isLive(item) {
    if (item.kind === 'connection') return item.record.terminal?.state === 'running';
    return INPUT.has(item.record.state) && Boolean(item.record.runId);
  }

  drawPane(item, rect, area, isFocused, number) {
    const sc = this.screen;
    const x = area.x + rect.x;
    const y = area.y + rect.y;
    const { w, h } = rect;
    sc.box(x, y, w, h, isFocused ? S.accent : S.border);
    const pane = this.pane(item.kind, item.id);
    const innerW = w - 2;
    const innerH = h - 2;
    let title;
    let tx = x + 2;
    if (item.kind === 'session') {
      const s = item.record;
      const c = this.state.connections.find(cn => cn.id === s.connectionId);
      const [mark, markStyle] = PROVIDER[c?.provider] ?? ['??', S.dim];
      tx = sc.text(tx, y, ` ${number} `, isFocused ? S.key : S.dim);
      tx = sc.text(tx, y, ` ${mark} `, `${markStyle};1`);
      const phase = phaseOf(s);
      const time = elapsed(s.startedAt, ACTIVE.has(s.state) ? null : s.endedAt);
      if (phase) {
        const [icon, label, style] = PHASE[phase];
        tx = sc.text(tx, y, `${icon} ${label}${s.workflow?.since ? ` ${since(s.workflow.since)}` : ''} `, style);
        title = `· ${this.sessionName(s)}${time ? ` · ${time}` : ''}${s.branchName ? ` · ⎇ ${s.branchName}` : ''} `;
      } else {
        tx = sc.text(tx, y, '● ', STATE_STYLE[s.state] ?? '');
        title = `${this.sessionName(s)} · ${STATE_LABEL[s.state] ?? s.state}${time ? ` · ${time}` : ''}${s.branchName ? ` · ⎇ ${s.branchName}` : ''} `;
      }
    } else {
      tx = sc.text(tx, y, ` ${number} `, isFocused ? S.key : S.dim);
      title = ` Đăng nhập: ${item.record.name} `;
    }
    sc.text(tx, y, truncate(title, Math.max(0, x + w - 2 - tx)), isFocused ? '1' : '');

    if (innerW < 2 || innerH < 1) return;
    pane.resize(innerW, innerH);
    this.syncSize(item, pane, innerW, innerH);
    if (pane.runId) pane.draw(sc, x + 1, y + 1, innerW, innerH);
    else {
      const s = item.record;
      const lines = item.kind === 'session'
        ? [s.state === 'draft' ? 'Phiên chưa chạy.' : `${STATE_LABEL[s.state] ?? s.state}${s.exitCode != null ? ` · mã thoát ${s.exitCode}` : ''}`, s.note ?? '', 'Ctrl+B s để chạy']
        : ['Đang mở terminal đăng nhập…'];
      lines.filter(Boolean).forEach((line, i) => sc.text(x + 2, y + 1 + Math.floor(innerH / 2) - 1 + i, truncate(line, innerW - 2), i === lines.length - 1 ? S.dim : ''));
    }
    if (pane.scroll) sc.text(x + 2, y + h - 1, ` ↑ đang xem lại ${pane.scroll} dòng · gõ phím bất kỳ để về cuối `, S.warn);
    else if (item.kind === 'session' && pane.runId && !this.isLive(item) && h > 2) sc.text(x + 2, y + h - 1, ' đã dừng · Ctrl+B s để chạy lại ', S.dim);
    else if (item.kind === 'session' && h > 2 && item.record.workflow?.detail && phaseOf(item.record)) {
      // What the agent is running, or the command waiting for approval, on the bottom border.
      const phase = phaseOf(item.record);
      sc.text(x + 2, y + h - 1, truncate(` ${PHASE[phase][0]} ${item.record.workflow.detail} `, w - 4), PHASE[phase][2]);
    }
  }

  syncSize(item, pane, cols, rows) {
    const runId = item.kind === 'session' ? item.record.runId : item.record.terminal?.runId;
    if (!runId || !this.isLive(item)) return;
    const key = `${runId}:${cols}x${rows}`;
    if (pane.sentSize === key) return;
    pane.sentSize = key;
    if (item.kind === 'session') this.client.send('session.resize', { sessionId: item.id, runId, cols, rows });
    else this.client.send('connection.terminalResize', { connectionId: item.id, runId, cols, rows });
  }

  drawOverlay() {
    const sc = this.screen;
    const { title } = this.overlay;
    const lines = this.overlay.build?.() ?? this.overlay.lines;
    const width = Math.min(sc.cols - 4, Math.max(textWidth(title) + 6, ...lines.map(l => textWidth(l) + 4)));
    const height = Math.min(sc.rows - 3, lines.length + 2);
    const x = Math.floor((sc.cols - width) / 2);
    const y = Math.max(1, Math.floor((sc.rows - height) / 2) - 1);
    sc.fill(x, y, width, height, ' ', '48;5;235');
    sc.box(x, y, width, height, '48;5;235;38;5;39');
    sc.text(x + 2, y, ` ${title} `, '48;5;235;38;5;39;1');
    lines.slice(0, height - 2).forEach((line, i) => sc.text(x + 2, y + 1 + i, padEnd(truncate(line, width - 4), width - 4), '48;5;235;38;5;252'));
  }

  // ---------- input ----------
  handleInput(data) {
    clearTimeout(this.escapeTimer);
    data = this.pendingMouse + data;
    this.pendingMouse = data.match(/\x1b(?:\[(?:<[\d;]*)?)?(?![\s\S])/)?.[0] ?? '';
    if (this.pendingMouse) data = data.slice(0, -this.pendingMouse.length);
    // A lone Escape can be a key or the first byte of a mouse report.
    if (this.pendingMouse === '\x1b') {
      this.escapeTimer = setTimeout(() => {
        this.pendingMouse = '';
        this.handleKeys('\x1b');
      }, 25);
    }
    let start = 0;
    for (const match of data.matchAll(MOUSE_REPORT)) {
      if (match.index > start) this.handleKeys(data.slice(start, match.index));
      if (!this.closed && !this.prompt && !this.overlay) this.handleMouse(match);
      start = match.index + match[0].length;
    }
    if (!this.closed && start < data.length) this.handleKeys(data.slice(start));
  }

  handleMouse([, button, col, row, action]) {
    if (action !== 'M') return;
    const { area, rects, shown } = this.layout;
    if (!area || Number(row) >= this.screen.rows) return;
    const x = Number(col) - 1 - area.x;
    const y = Number(row) - 1 - area.y;
    const index = rects.findIndex(r => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h);
    const item = shown[index];
    if (!item) return;
    const code = Number(button) & ~28; // Ignore Shift, Alt and Ctrl modifiers.
    if (code === 64 || code === 65) this.pane(item.kind, item.id).scrollBy(code === 64 ? 3 : -3);
    else if (code >= 0 && code <= 2) {
      this.focusKey = `${item.kind}:${item.id}`;
      this.render();
    }
  }

  handleKeys(data) {
    if (this.prompt) { for (const key of tokenize(data)) this.promptKey(key); return; }
    if (this.overlay && this.mode === 'normal' && !this.overlay.sticky) { this.overlay = null; this.render(); return; }
    let rest = data;
    while (rest) {
      if (this.mode === 'prefix') {
        const [key] = tokenize(rest);
        rest = rest.slice(key.length);
        this.mode = 'normal';
        this.command(key);
        if (this.prompt) { if (rest) this.handleKeys(rest); return; }
        this.render();
        continue;
      }
      const at = rest.indexOf(PREFIX);
      const chunk = at === -1 ? rest : rest.slice(0, at);
      if (chunk) this.sendToFocused(chunk);
      if (at === -1) break;
      this.mode = 'prefix';
      rest = rest.slice(at + 1);
      this.render();
    }
  }

  sendToFocused(data) {
    const item = this.focused();
    if (!item) return;
    const pane = this.pane(item.kind, item.id);
    if (pane.scroll) { pane.scroll = 0; this.render(); }
    if (!this.isLive(item)) {
      if (!this.message || Date.now() - this.message.at > 1500) this.say('Ô này không chạy. Nhấn Ctrl+B s để chạy.', 'warn');
      return;
    }
    const encoded = pane.encodeInput(data);
    const chars = [...encoded];
    for (let i = 0; i < chars.length; i += 4000) {
      const part = chars.slice(i, i + 4000).join('');
      if (item.kind === 'session') this.client.send('session.input', { sessionId: item.id, runId: item.record.runId, data: part });
      else this.client.send('connection.terminalInput', { connectionId: item.id, runId: item.record.terminal.runId, data: part });
    }
  }

  moveFocus(delta) {
    const items = this.items();
    if (!items.length) return;
    const i = Math.max(0, items.indexOf(this.focused()));
    const next = items[(i + delta + items.length) % items.length];
    this.focusKey = `${next.kind}:${next.id}`;
  }

  focusIndex(n) {
    const item = this.items()[n - 1];
    if (item) this.focusKey = `${item.kind}:${item.id}`;
  }

  command(key) {
    const focus = this.focused();
    const pane = focus && this.pane(focus.kind, focus.id);
    const page = () => Math.max(3, (pane?.term.rows ?? 20) - 2);
    const cols = this.gridCols ?? 1;
    switch (key) {
      case PREFIX: this.sendToFocused(PREFIX); break;
      case '\x1b': break;
      case '?': this.help(); break;
      case '\t': case 'o': this.moveFocus(1); break;
      case '\x1b[Z': this.moveFocus(-1); break;
      case '\x1b[C': case '\x1bOC': case 'l': this.moveFocus(1); break;
      case '\x1b[D': case '\x1bOD': case 'h': this.moveFocus(-1); break;
      case '\x1b[B': case '\x1bOB': case 'j': this.moveFocus(cols); break;
      case '\x1b[A': case '\x1bOA': case 'k': this.moveFocus(-cols); break;
      case '\x1b[5~': case '[': pane?.scrollBy(page()); break;
      case '\x1b[6~': case ']': pane?.scrollBy(-page()); break;
      case 'z': this.zoom = !this.zoom; this.forceNext = true; break;
      case 'f': this.activeOnly = !this.activeOnly; this.say(this.activeOnly ? 'Chỉ hiện phiên đang chạy.' : 'Hiện mọi phiên chưa lưu trữ.'); break;
      case 'n': this.newTask(); break;
      case 'c': this.newConnection(); break;
      case 'd': this.demo(); break;
      case 's': this.toggleRun(focus); break;
      case 'a': this.archive(focus); break;
      case 'b': this.broadcast(focus); break;
      case 'w': this.openWeb(); break;
      case 't': this.workflowBoard(); break;
      case 'q': this.quit(); break;
      default:
        if (/^[1-9]$/.test(key)) this.focusIndex(Number(key));
        else this.say(`Ctrl+B ${JSON.stringify(key).slice(1, -1)} chưa có lệnh. Ctrl+B ? để xem danh sách.`, 'warn');
    }
  }

  /** Live board of every running (or recently tracked) session: phase, current action, last steps. */
  workflowBoard() {
    this.overlay = {
      title: 'Workflow · nhấn phím bất kỳ để đóng',
      build: () => {
        const sessions = this.state.sessions.filter(s => !s.archived && (ACTIVE.has(s.state) || s.workflow))
          .sort((a, b) => Number(ACTIVE.has(b.state)) - Number(ACTIVE.has(a.state)));
        if (!sessions.length) return ['Chưa có phiên nào đang chạy.'];
        const lines = [];
        for (const s of sessions) {
          const phase = phaseOf(s) ?? 'ended';
          const wf = s.workflow;
          const [icon, label] = PHASE[phase];
          lines.push(`${icon} ${this.sessionName(s)}`);
          lines.push(`   ${label}${wf?.since && phase !== 'ended' ? ` · ${since(wf.since)}` : ''}${wf?.detail ? ` · ${wf.detail}` : ''}`);
          if (wf) {
            const added = wf.files.reduce((n, f) => n + f.added, 0);
            const removed = wf.files.reduce((n, f) => n + f.removed, 0);
            lines.push(`   ${wf.steps.filter(x => x.kind === 'run').length} lệnh · ${wf.files.length} file +${added} −${removed} · ${wf.approvals} lần duyệt`);
            for (const step of wf.steps.slice(-3).reverse()) lines.push(`     ${STEP_ICON[step.kind] ?? '•'} ${step.text}`);
          }
          lines.push('');
        }
        return lines.slice(0, -1);
      },
    };
  }

  help() {
    this.overlay = {
      title: 'Phím tắt (nhấn Ctrl+B rồi phím)',
      lines: [
        'n        Task mới: giao một prompt cho một hoặc nhiều agent',
        'c        Kết nối mới (Codex, Claude Code, Antigravity, Demo)',
        'd        Chạy 4 phiên demo',
        's        Chạy / dừng phiên đang chọn',
        'a        Lưu trữ (ẩn) phiên đã dừng',
        'b        Phát lệnh có duyệt tới các phiên đang chạy của task',
        'Tab ←→↑↓ Chuyển ô (hoặc h j k l, 1–9 nhảy tới ô số)',
        'z        Phóng to / thu nhỏ ô đang chọn',
        'PgUp PgDn hoặc [ ]   Cuộn lại lịch sử ô đang chọn',
        'f        Chỉ hiện phiên đang chạy / hiện tất cả',
        't        Workflow: mỗi agent đang làm gì, chờ duyệt gì, các bước gần nhất',
        'w        Mở dashboard web trong trình duyệt',
        'Ctrl+B   Gửi Ctrl+B vào ô đang chọn',
        'q        Thoát',
        '',
        'Mọi phím khác (kể cả Ctrl+C) đi thẳng vào ô đang chọn.',
        'Nhấn phím bất kỳ để đóng.',
      ],
    };
  }

  // ---------- prompts ----------
  ask(label, initial = '') {
    return new Promise(resolve => {
      this.prompt = { label, value: initial, resolve };
      this.render();
    });
  }

  async confirm(label, defaultYes = true) {
    const answer = await this.ask(`${label} (${defaultYes ? 'Y/n' : 'y/N'})`);
    if (answer === null) return false;
    return answer.trim() ? /^(y|yes|c|có|co)$/i.test(answer.trim()) : defaultYes;
  }

  promptKey(key) {
    const p = this.prompt;
    const finish = value => { this.prompt = null; p.resolve(value); this.render(); };
    if (key === '\r' || key === '\n') return finish(p.value);
    if (key === '\x1b' || key === '\x03' || key === PREFIX) return finish(null);
    if (key === '\x7f' || key === '\b') p.value = [...p.value].slice(0, -1).join('');
    else if (key === '\x15') p.value = '';
    else if (key === '\x17') p.value = p.value.replace(/\S+\s*$/, '');
    else if (key.length && !key.startsWith('\x1b') && key.codePointAt(0) >= 32) p.value += key;
    this.render();
  }

  /** Size a new pane will roughly get once `extra` panes are added, used as the PTY's first size. */
  sizeHint(extra) {
    const { cols, rows } = this.screen;
    const grid = layoutGrid(this.items().length + extra, cols, rows - 2);
    const r = grid.rects[grid.rects.length - 1] ?? { w: cols, h: rows - 2 };
    return { cols: Math.max(20, r.w - 2), rows: Math.max(5, r.h - 2) };
  }

  async run(promise, ok) {
    try { const r = await promise; if (ok) this.say(ok, 'ok'); return r; } catch (error) { this.say(error.message, 'bad'); return undefined; }
  }

  async demo() {
    const r = await this.run(this.client.request('demo.run', this.sizeHint(4)), 'Đã chạy 4 phiên demo. Gõ vào ô đang chọn; gõ exit để kết thúc.');
    if (r?.taskId) this.focusFirstOfTask(r.taskId);
  }

  focusFirstOfTask(taskId) {
    const s = this.state.sessions.find(x => x.taskId === taskId);
    if (s) { this.focusKey = `session:${s.id}`; this.render(); }
  }

  async newTask() {
    const connections = this.state.connections.filter(c => c.enabled !== false);
    if (!connections.length) {
      if (await this.confirm('Chưa có kết nối nào. Thêm kết nối bây giờ?')) await this.newConnection();
      return;
    }
    const ws = await this.run(this.client.request('workspace.create', { rootPath: this.cwd }));
    if (!ws) return;
    const prompt = await this.ask('Prompt cho task (Enter để tiếp, Esc để hủy):');
    if (!prompt?.trim()) return;
    this.overlay = {
      sticky: true,
      title: 'Giao cho kết nối nào?',
      lines: [...connections.map((c, i) => `${i + 1}. ${c.name}  ·  ${c.provider}  ·  ${c.authState ?? ''}`), '', 'Ví dụ: "1"  ·  "1 2"  ·  "1x3" = ba phiên của kết nối 1'],
    };
    let picks = null;
    while (!picks) {
      const text = await this.ask('Kết nối:', '1');
      if (text === null) { this.overlay = null; return; }
      picks = parseAssignments(text, connections.length);
      if (!picks) this.say('Không hiểu. Nhập số thứ tự kết nối, ví dụ "1 2" hoặc "1x3".', 'warn');
    }
    this.overlay = {
      sticky: true,
      title: 'Vai trò từng phiên',
      lines: [...picks.map((n, i) => `Phiên ${i + 1}: ${connections[n - 1].name}`), '', 'i=implementer  r=reviewer  t=tester  p=planner  d=debugger  -=không', 'Bỏ trống: implementer, reviewer, tester… theo thứ tự'],
    };
    let roles = null;
    while (!roles) {
      const text = await this.ask('Vai trò:');
      if (text === null) { this.overlay = null; return; }
      roles = parseRoles(text, picks.length);
      if (!roles) this.say('Vai trò không hợp lệ. Dùng i r t p d hoặc -.', 'warn');
    }
    this.overlay = null;
    const title = prompt.trim().split('\n')[0].slice(0, 120);
    const preview = await this.run(this.client.request('task.preview', { workspaceId: ws.workspaceId, title, isolate: true, sessionIds: [] }));
    if (!preview) return;
    let isolate = false;
    if (preview.workspace.isGitRepository && !preview.problems.length) isolate = await this.confirm(`Tạo Git worktree riêng cho mỗi phiên trong ${preview.workspace.rootPath}?`);
    const r = await this.run(this.client.request('task.create', {
      workspaceId: ws.workspaceId, title, description: prompt.trim(), labels: [], isolate, start: true, ...this.sizeHint(picks.length),
      assignments: picks.map((n, i) => ({ sessionId: crypto.randomUUID(), connectionId: connections[n - 1].id, role: roles[i] })),
    }));
    if (!r) return;
    if (r.errors?.length) this.say(`Có lỗi: ${r.errors.join('; ')}`, 'bad');
    else this.say(`Đã tạo task “${title}” với ${picks.length} phiên.`, 'ok');
    this.focusFirstOfTask(r.taskId);
  }

  async newConnection() {
    const providers = this.state.providers;
    this.overlay = {
      sticky: true,
      title: 'Provider',
      lines: providers.map((p, i) => `${i + 1}. ${p.displayName}  ·  ${p.availability === 'available' ? 'CLI sẵn sàng' : p.availability === 'missingExecutable' ? `chưa cài ${p.executableName}` : 'chưa rõ'}  ·  ${p.isolationLabel}`),
    };
    const pick = await this.ask(`Chọn provider (1-${providers.length}):`);
    this.overlay = null;
    const provider = providers[Number(pick) - 1];
    if (!provider) { if (pick !== null) this.say('Không có provider đó.', 'warn'); return; }
    const name = await this.ask('Tên kết nối:', provider.displayName);
    if (!name?.trim()) return;
    const created = await this.run(this.client.request('connection.create', { provider: provider.id, name: name.trim().slice(0, 48) }), `Đã thêm kết nối “${name.trim()}”.`);
    if (!created || provider.id === 'demo') return;
    if (!(await this.confirm('Đăng nhập ngay trong một ô terminal?'))) return;
    const device = provider.capabilities?.deviceLogin ? await this.confirm('Đăng nhập bằng mã thiết bị (không cần callback trình duyệt)?', false) : false;
    const login = await this.run(this.client.request('connection.login', { connectionId: created.connectionId, ...(device ? { mode: 'device' } : {}), ...this.sizeHint(1) }));
    if (login) { this.focusKey = `connection:${created.connectionId}`; this.say('Làm theo hướng dẫn đăng nhập trong ô vừa mở.'); }
  }

  async toggleRun(item) {
    if (!item || item.kind !== 'session') return;
    const s = item.record;
    if (ACTIVE.has(s.state)) await this.run(this.client.request('session.stop', { sessionId: s.id }), 'Đang dừng phiên…');
    else {
      const pane = this.pane('session', s.id);
      await this.run(this.client.request('session.start', { sessionId: s.id, cols: pane.term.cols, rows: pane.term.rows }));
    }
  }

  async archive(item) {
    if (!item || item.kind !== 'session') return;
    if (ACTIVE.has(item.record.state)) { this.say('Dừng phiên trước (Ctrl+B s) rồi mới lưu trữ.', 'warn'); return; }
    await this.run(this.client.request('session.archive', { sessionId: item.id, archived: true }), 'Đã lưu trữ phiên (vẫn thấy trong dashboard web).');
  }

  async broadcast(item) {
    const running = this.state.sessions.filter(s => INPUT.has(s.state) && s.runId);
    const taskId = item?.kind === 'session' ? item.record.taskId : null;
    const targets = taskId ? running.filter(s => s.taskId === taskId) : running;
    if (!targets.length) { this.say('Không có phiên nào đang chạy để nhận.', 'warn'); return; }
    this.overlay = { sticky: true, title: `Phát lệnh tới ${targets.length} phiên`, lines: targets.map(s => `• ${this.sessionName(s)}`) };
    const text = await this.ask('Nội dung:');
    if (!text?.trim()) { this.overlay = null; return; }
    const ok = await this.confirm(`Gửi “${truncate(text, 40)}” tới ${targets.length} phiên?`);
    this.overlay = null;
    if (!ok) return;
    await this.run(this.client.request('broadcast.send', { targets: targets.map(s => ({ sessionId: s.id, runId: s.runId })), text, taskId }), `Đã gửi tới ${targets.length} phiên.`);
  }

  openWeb() {
    if (!this.webUrl) { this.say('Không biết địa chỉ dashboard web.', 'warn'); return; }
    this.openUrl(this.webUrl);
    this.say('Đã mở dashboard web trong trình duyệt.');
  }

  async quit() {
    const running = this.state.sessions.filter(s => ACTIVE.has(s.state)).length;
    if (this.embedded && running && !(await this.confirm(`Thoát sẽ dừng ${running} phiên đang chạy. Thoát?`, false))) return;
    this.stop();
    this.onExit();
  }
}
