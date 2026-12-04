import { api } from './api.js';
import { closeModal, openModal } from './modals.js';
import { byId, changed, persist, providerOf, state, ui } from './store.js';
import * as terminals from './terminals.js';
import { phaseLine } from './workflow.js';
import { ACTIVE, canInput, chip, elapsed, h, modKey, providerMark, ROLE_LABEL, shortPath, STATE_LABEL, toast } from './utils.js';

const run = (promise, ok) => promise.then(r => { if (ok) toast(ok); return r; }).catch(error => { toast(error.message, 'error'); });

/** Cards that just finished get a short highlight (set by the notifier in app.js). */
const recentlyFinished = new Map(); // sessionId -> { ok, at }
export function markFinished(id, ok) { recentlyFinished.set(id, { ok, at: Date.now() }); }

function searchText(s) {
  const c = byId('connections', s.connectionId);
  const t = byId('tasks', s.taskId);
  return [c?.name, c?.accountLabel, t?.title, ...(t?.labels ?? []), s.name, ROLE_LABEL[s.role], s.branchName, s.git?.branch, s.worktreePath]
    .filter(Boolean).join(' ').toLowerCase();
}

export function visibleSessions({ ignoreState = false } = {}) {
  const f = ui.filters;
  const words = (f.q || '').toLowerCase().split(/\s+/).filter(Boolean);
  return state.sessions.filter(s => {
    if (s.archived && !ui.showArchived) return false;
    if (words.length) { const text = searchText(s); if (!words.every(w => text.includes(w))) return false; }
    if (ignoreState) return !(f.provider && providerOf(s.connectionId) !== f.provider) && !(f.task && s.taskId !== f.task) && !(f.workspace && s.workspaceId !== f.workspace);
    if (f.provider && providerOf(s.connectionId) !== f.provider) return false;
    if (f.task && s.taskId !== f.task) return false;
    if (f.workspace && s.workspaceId !== f.workspace) return false;
    if (f.state === 'active' && !ACTIVE.has(s.state)) return false;
    if (f.state && f.state !== 'active' && s.state !== f.state) return false;
    return true;
  });
}

export function startSession(id) {
  const { cols, rows } = terminals.sizeHint();
  return run(api.request('session.start', { sessionId: id, cols, rows }));
}
export const stopSession = id => run(api.request('session.stop', { sessionId: id }));

function select(label, key, options) {
  return h('label', {}, h('span', { class: 'sr-only', text: label }),
    h('select', { 'aria-label': label, onchange: e => { ui.filters[key] = e.target.value; persist('filters'); changed(); } },
      options.map(([value, text]) => h('option', { value, text, selected: ui.filters[key] === value }))));
}

function toolbar() {
  const tasks = state.tasks.filter(t => !t.archived || ui.showArchived);
  const selected = [...ui.selected].map(id => byId('sessions', id)).filter(Boolean);
  return h('div', { class: 'toolbar', role: 'toolbar', 'aria-label': 'Bộ lọc và bố cục' },
    h('input', {
      type: 'search', id: 'session-search', placeholder: 'Tìm phiên, task, nhánh…  ( / )', 'aria-label': 'Tìm phiên', value: ui.filters.q || '', spellcheck: 'false',
      oninput: e => { ui.filters.q = e.target.value; persist('filters'); changed(); },
      onkeydown: e => { if (e.key === 'Escape' && e.target.value) { e.stopPropagation(); ui.filters.q = ''; persist('filters'); changed(); } },
    }),
    select('Lọc provider', 'provider', [['', 'Mọi provider'], ...state.providers.map(p => [p.id, p.displayName])]),
    select('Lọc task', 'task', [['', 'Mọi task'], ...tasks.map(t => [t.id, t.title])]),
    select('Lọc trạng thái', 'state', [['', 'Mọi trạng thái'], ['active', 'Đang hoạt động'], ...Object.entries(STATE_LABEL)]),
    select('Lọc workspace', 'workspace', [['', 'Mọi workspace'], ...state.workspaces.map(w => [w.id, w.name])]),
    h('span', { class: 'sep' }),
    h('div', { class: 'seg', role: 'group', 'aria-label': 'Số cột' },
      [1, 2, 3, 4].map(n => h('button', { type: 'button', class: ui.cols === n ? 'on' : '', 'aria-pressed': String(ui.cols === n), title: `${n} cột (Alt+${n})`, onclick: () => setCols(n) }, String(n)))),
    h('button', { class: `button small button-secondary${ui.tall ? ' on' : ''}`, type: 'button', 'aria-pressed': String(ui.tall), onclick: () => { ui.tall = !ui.tall; persist('tall'); changed(); } }, '↕ Cao'),
    h('span', { class: 'sep' }),
    h('button', { class: 'button small button-secondary', type: 'button', disabled: !selected.some(s => !ACTIVE.has(s.state)), onclick: () => selected.filter(s => !ACTIVE.has(s.state)).forEach(s => startSession(s.id)) }, `▶ Chạy mục chọn${selected.length ? ` (${selected.length})` : ''}`),
    h('button', { class: 'button small button-secondary', type: 'button', disabled: !selected.some(s => canInput(s)), onclick: () => selected.filter(s => canInput(s)).forEach(s => stopSession(s.id)) }, '■ Dừng mục chọn'),
    h('button', { class: 'button small button-secondary', type: 'button', onclick: () => openBroadcast() }, '⇶ Phát lệnh'),
    h('button', { class: 'button small button-secondary', type: 'button', onclick: () => { const all = visibleSessions(); const allOn = all.every(s => ui.selected.has(s.id)); all.forEach(s => allOn ? ui.selected.delete(s.id) : ui.selected.add(s.id)); changed(); } }, 'Chọn tất cả'),
    h('span', { class: 'spacer' }),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: ui.showArchived, onchange: e => { ui.showArchived = e.target.checked; changed(); } }), 'Hiện lưu trữ'),
    h('span', { class: 'hint' }, h('span', { class: 'kbd', text: `${modKey}+K` }), ' bảng lệnh'));
}

export function setCols(n) { ui.cols = n; persist('cols'); changed(); }

function sessionCard(s) {
  const connection = byId('connections', s.connectionId);
  const task = byId('tasks', s.taskId);
  const workspace = byId('workspaces', s.workspaceId);
  const provider = connection?.provider ?? 'demo';
  const active = ACTIVE.has(s.state);
  const flash = recentlyFinished.get(s.id);
  if (flash && Date.now() - flash.at > 1600) recentlyFinished.delete(s.id);
  const flashClass = flash && Date.now() - flash.at <= 1600 ? (flash.ok ? ' just-finished' : ' just-failed') : '';
  const termWrap = h('div', { class: `term-wrap${ui.tall ? ' tall' : ''}` });
  const termHost = h('div', { class: 'term-host-slot', style: 'height:100%' });
  termWrap.append(termHost);
  const hasOutput = terminals.has('session', s.id);
  if (!s.runId && !hasOutput) {
    termWrap.append(h('div', { class: 'term-empty' },
      h('span', { class: 'mono', text: s.state === 'draft' ? 'Phiên chưa chạy' : `${STATE_LABEL[s.state]}${s.exitCode !== null && s.exitCode !== undefined ? ` · mã thoát ${s.exitCode}` : ''}` }),
      s.note ? h('span', { class: 'hint', text: s.note }) : null,
      h('button', { class: 'button small button-primary', type: 'button', disabled: !connection, onclick: () => startSession(s.id) }, s.state === 'draft' ? '▶ Bắt đầu' : '↻ Chạy lại')));
  }
  const card = h('article', {
    class: `card ${provider}${ui.selected.has(s.id) ? ' selected' : ''}${ui.inspector?.sessionId === s.id ? ' focused' : ''}${flashClass}`,
    'aria-label': `${connection?.name ?? 'Kết nối đã gỡ'} — ${task?.title ?? ''}`, dataset: { session: s.id },
  },
  h('div', { class: 'card-head' },
    h('input', { type: 'checkbox', 'aria-label': 'Chọn phiên (chạy/dừng/phát lệnh)', title: 'Chọn để chạy, dừng hoặc phát lệnh', checked: ui.selected.has(s.id), onchange: e => { e.target.checked ? ui.selected.add(s.id) : ui.selected.delete(s.id); changed(); } }),
    providerMark(provider),
    h('div', { class: 'card-title' },
      h('h3', { text: connection?.name ?? 'Kết nối đã gỡ', title: connection?.name }),
      h('div', { class: 'sub', text: `${task?.title ?? '—'} · ${ROLE_LABEL[s.role] ?? s.role}` })),
    chip(s.state, STATE_LABEL[s.state] ?? s.state),
    h('span', { class: 'pill', dataset: { elapsed: s.id }, title: 'Thời gian chạy', text: elapsed(s.startedAt, ACTIVE.has(s.state) ? null : s.endedAt) })),
  h('div', { class: 'card-meta' },
    h('span', { title: 'Nhánh', text: `⎇ ${s.git?.branch ?? s.branchName ?? workspace?.defaultBranch ?? '—'}` }),
    h('span', { title: s.worktreePath || workspace?.rootPath, text: `▤ ${shortPath(s.worktreePath || workspace?.rootPath)}` }),
    workspace?.isGitRepository ? h('span', { title: 'Số file thay đổi (cập nhật mỗi 15 giây khi đang chạy)', text: `± ${s.git?.changedCount ?? '?'} file` }) : h('span', { text: 'không phải Git' }),
    s.git?.dirty ? h('span', { class: 'dirty', text: '● chưa commit' }) : null,
    !active && s.exitCode !== null && s.exitCode !== undefined ? h('span', { text: `exit ${s.exitCode}` }) : null),
  h('div', { class: 'phase-slot' }, phaseLine(s)),
  termWrap,
  h('div', { class: 'card-foot' },
    active
      ? h('button', { class: 'button small button-secondary', type: 'button', disabled: s.state === 'stopping', onclick: () => stopSession(s.id) }, s.state === 'stopping' ? 'Đang dừng…' : '■ Dừng')
      : h('button', { class: 'button small button-primary', type: 'button', disabled: !connection, onclick: () => startSession(s.id) }, '▶ Chạy'),
    h('span', { class: 'grow' }),
    h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Mở chi tiết phiên', title: 'Chi tiết', onclick: () => openInspector(s.id, 'overview') }, 'ⓘ'),
    h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Xem thay đổi Git', title: 'Thay đổi Git', onclick: () => openInspector(s.id, 'changes') }, '±'),
    h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Mở thư mục', title: 'Mở thư mục', onclick: () => run(api.request('session.openFolder', { sessionId: s.id }), 'Đã yêu cầu mở thư mục') }, '▤'),
    h('a', { class: 'icon-button', href: `/logs/${s.id}.log`, download: '', 'aria-label': 'Tải log', title: 'Tải log', onclick: e => { if (!s.historyPath) { e.preventDefault(); toast('Phiên chưa có log.'); } } }, '⤓'),
    h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Xóa màn hình terminal', title: 'Xóa màn hình (chỉ hiển thị)', onclick: () => terminals.clear('session', s.id) }, '⌫'),
    h('button', { class: `icon-button${s.pinned ? ' on' : ''}`, type: 'button', 'aria-label': s.pinned ? 'Bỏ ghim' : 'Ghim', 'aria-pressed': String(Boolean(s.pinned)), title: 'Ghim lên đầu nhóm', onclick: () => run(api.request('session.pin', { sessionId: s.id, pinned: !s.pinned })) }, s.pinned ? '★' : '☆'),
    h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Phóng toàn màn hình', title: 'Toàn màn hình (Esc để thoát)', onclick: () => fullscreen(card, s.id) }, '⛶')));
  card.addEventListener('focusin', () => { if (ui.focusedSession !== s.id) { ui.focusedSession = s.id; } });
  card._mountTerminal = () => {
    if (s.runId || terminals.has('session', s.id)) {
      terminals.setRun('session', s.id, s.runId, canInput(s));
      terminals.mount('session', s.id, termHost);
    }
  };
  return card;
}

async function fullscreen(card, id) {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await card.requestFullscreen();
    terminals.focus('session', id);
  } catch { toast('Trình duyệt không cho phép toàn màn hình.', 'error'); }
}

let openInspector = () => {};
export function setInspectorOpener(fn) { openInspector = fn; }

export function renderDashboard(main, { onNewConnection, onNewTask, onDemo }) {
  const sessions = visibleSessions();
  const head = h('div', { class: 'view-head' },
    h('div', {}, h('h1', { text: 'Dashboard' }),
      h('p', { text: `${state.sessions.filter(s => ACTIVE.has(s.state)).length} phiên đang chạy · ${state.sessions.filter(s => !s.archived).length} phiên · ${state.connections.length} kết nối` })),
    h('div', { class: 'actions' },
      h('button', { class: 'button button-secondary', type: 'button', onclick: onDemo }, '▶ Chạy demo'),
      h('button', { class: 'button button-primary', type: 'button', onclick: onNewTask }, '＋ Task mới')));

  if (!state.sessions.length) {
    main.replaceChildren(head, h('section', { class: 'empty' },
      h('div', { class: 'mark', style: 'width:54px;height:54px;font-size:26px', 'aria-hidden': 'true', text: '∥' }),
      h('h2', { text: state.connections.length ? 'Chưa có phiên nào' : 'Chưa có kết nối' }),
      h('p', { text: state.connections.length
        ? 'Tạo một task và giao cho một hoặc nhiều kết nối. Mỗi phiên có thể chạy trong Git worktree riêng.'
        : 'Thêm kết nối Codex, Claude Code hoặc Antigravity, hoặc chạy bốn phiên demo không cần tài khoản.' }),
      h('div', { class: 'row' },
        h('button', { class: 'button button-primary', type: 'button', onclick: state.connections.length ? onNewTask : onNewConnection }, state.connections.length ? '＋ Task mới' : '＋ Kết nối mới'),
        h('button', { class: 'button button-secondary', type: 'button', onclick: onDemo }, '▶ Chạy demo'))));
    return;
  }

  const groups = new Map();
  for (const s of sessions) (groups.get(s.taskId) ?? groups.set(s.taskId, []).get(s.taskId)).push(s);
  const grid = cards => h('div', { class: 'grid', style: `--cols:${ui.cols}` }, cards);
  const sections = [...groups.entries()]
    .sort(([a], [b]) => (byId('tasks', b)?.createdAt ?? '').localeCompare(byId('tasks', a)?.createdAt ?? ''))
    .map(([taskId, list]) => {
      const task = byId('tasks', taskId);
      const workspace = byId('workspaces', task?.workspaceId);
      const collapsed = ui.collapsed.has(taskId);
      list.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || a.createdAt.localeCompare(b.createdAt));
      const runningCount = list.filter(s => ACTIVE.has(s.state)).length;
      return h('section', { class: 'group', 'aria-label': task?.title ?? 'Task' },
        h('div', { class: 'group-head' },
          h('button', { class: 'icon-button', type: 'button', 'aria-expanded': String(!collapsed), 'aria-label': collapsed ? 'Mở rộng nhóm' : 'Thu gọn nhóm',
            onclick: () => { collapsed ? ui.collapsed.delete(taskId) : ui.collapsed.add(taskId); persist('collapsed'); changed(); } }, collapsed ? '▸' : '▾'),
          h('h2', { text: task?.title ?? 'Task' }),
          chip(task?.status === 'active' ? 'running' : task?.status === 'done' ? 'exited' : 'draft', task?.status === 'active' ? 'Đang làm' : task?.status === 'done' ? 'Xong' : 'Nháp'),
          h('span', { class: 'meta', text: `${workspace?.name ?? '—'} · ${list.length} phiên · ${runningCount} đang chạy` }),
          task?.labels?.length ? h('span', { class: 'meta', text: task.labels.map(l => `#${l}`).join(' ') }) : null,
          h('span', { style: 'flex:1' }),
          h('button', { class: 'button small button-secondary', type: 'button', onclick: () => openBroadcast(list.filter(s => canInput(s)).map(s => s.id), taskId) }, '⇶ Phát lệnh cho nhóm')),
        collapsed ? null : grid(list.map(sessionCard)));
    });
  // The view is rebuilt on every change; keep the caret in the search box while typing.
  const search = document.activeElement?.id === 'session-search' ? document.activeElement : null;
  const typingIn = document.activeElement?.closest?.('.card')?.dataset.session;
  const caret = search ? [search.selectionStart, search.selectionEnd] : null;
  main.replaceChildren(head, statStrip(), toolbar(), ...(sections.length ? sections : [h('p', { class: 'hint', text: 'Không có phiên nào khớp bộ lọc.' })]));
  if (caret) { const next = main.querySelector('#session-search'); next?.focus({ preventScroll: true }); next?.setSelectionRange(...caret); }
  for (const card of main.querySelectorAll('.card')) card._mountTerminal?.();
  // Moving a terminal into its rebuilt card drops keyboard focus; give it back.
  const focusId = ui.focusTerminal ?? (caret ? null : typingIn);
  ui.focusTerminal = null;
  if (focusId) {
    terminals.focus('session', focusId);
    main.querySelector(`.card[data-session="${focusId}"]`)?.scrollIntoView({ block: 'nearest' });
  }
}

/** Counts by outcome; each tile toggles the state filter. */
function statStrip() {
  const pool = visibleSessions({ ignoreState: true });
  const tiles = [
    ['', 'Tất cả', pool.length],
    ['active', 'Đang chạy', pool.filter(s => ACTIVE.has(s.state)).length, 'running'],
    ['failed', 'Lỗi', pool.filter(s => s.state === 'failed').length, 'failed'],
    ['exited', 'Hoàn tất', pool.filter(s => s.state === 'exited').length, 'exited'],
    ['draft', 'Chưa chạy', pool.filter(s => s.state === 'draft').length],
  ];
  return h('div', { class: 'stats', role: 'group', 'aria-label': 'Thống kê phiên' }, tiles.map(([value, label, count, tone]) => h('button', {
    type: 'button', class: `stat${tone ? ` ${tone}` : ''}${ui.filters.state === value ? ' on' : ''}`, 'aria-pressed': String(ui.filters.state === value),
    title: value ? `Chỉ hiện: ${label}` : 'Bỏ lọc trạng thái',
    onclick: () => { ui.filters.state = ui.filters.state === value ? '' : value; persist('filters'); changed(); },
  }, h('b', { text: String(count) }), label)));
}

export function tickElapsed() {
  for (const el of document.querySelectorAll('[data-elapsed]')) {
    const s = byId('sessions', el.dataset.elapsed);
    if (s && ACTIVE.has(s.state)) el.textContent = elapsed(s.startedAt);
  }
}

/** Reviewed broadcast: user sees targets and exact message before sending. */
export function openBroadcast(preselected = null, taskId = null) {
  const running = state.sessions.filter(s => canInput(s) && s.runId);
  const initial = new Set(preselected ?? [...ui.selected].filter(id => running.some(s => s.id === id)));
  const text = h('textarea', { rows: 6, placeholder: 'Tin nhắn gửi tới các phiên được chọn…', 'aria-label': 'Nội dung phát lệnh', autofocus: true });
  const preview = h('pre', { class: 'block', 'aria-live': 'polite' });
  const err = h('p', { class: 'form-error', hidden: true });
  const boxes = running.map(s => {
    const c = byId('connections', s.connectionId);
    return h('label', { class: 'check' }, h('input', { type: 'checkbox', value: s.id, checked: initial.has(s.id), onchange: update }),
      providerMark(c?.provider ?? 'demo'), `${c?.name ?? '?'} · ${byId('tasks', s.taskId)?.title ?? ''} · ${ROLE_LABEL[s.role] ?? s.role}`);
  });
  const sendBtn = h('button', { class: 'button button-primary', type: 'button', onclick: send }, 'Gửi');
  function targets() { return boxes.map(b => b.querySelector('input')).filter(i => i.checked).map(i => byId('sessions', i.value)).filter(Boolean); }
  function update() {
    const t = targets();
    preview.textContent = `→ ${t.length} phiên\n\n${text.value || '(trống)'}`;
    sendBtn.disabled = !t.length || !text.value.trim();
    sendBtn.textContent = `Gửi tới ${t.length} phiên`;
  }
  async function send() {
    const t = targets();
    err.hidden = true;
    try {
      await api.request('broadcast.send', { targets: t.map(s => ({ sessionId: s.id, runId: s.runId })), text: text.value, taskId });
      toast(`Đã gửi tới ${t.length} phiên`);
      closeModal();
    } catch (error) { err.textContent = error.message; err.hidden = false; }
  }
  text.addEventListener('input', update);
  text.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'Enter') { e.preventDefault(); if (!sendBtn.disabled) send(); } });
  openModal({
    title: 'Phát lệnh có duyệt',
    body: [
      h('p', { class: 'hint', text: 'Chỉ phiên đang chạy mới nhận được. Xem lại nội dung trước khi gửi; nhiều dòng sẽ được dán như một khối.' }),
      h('div', { class: 'field' }, h('span', { class: 'hint', text: 'Phiên nhận' }), running.length ? h('div', { class: 'targets' }, boxes) : h('p', { class: 'hint', text: 'Không có phiên nào đang chạy.' })),
      h('label', { class: 'field' }, h('span', { text: 'Nội dung' }), text),
      h('div', {}, h('h3', { class: 'hint', text: 'Xem trước' }), preview), err,
    ],
    footer: [h('span', { class: 'hint', style: 'margin-right:auto' }, h('span', { class: 'kbd', text: `${modKey}+Shift+Enter` }), ' để gửi'),
      h('button', { class: 'button button-secondary', type: 'button', onclick: () => closeModal() }, 'Hủy'), sendBtn],
  });
  update();
}
