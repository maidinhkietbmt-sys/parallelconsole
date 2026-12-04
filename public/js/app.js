import { api, connect } from './api.js';
import { openPalette, setCommands } from './command-palette.js';
import { openConnectionModal, renderConnections, renderPinned } from './connections.js';
import { markFinished, openBroadcast, renderDashboard, setCols, setInspectorOpener, startSession, stopSession, tickElapsed } from './dashboard.js';
import { closeInspector, openInspector, openSendPrompt, renderInspector } from './inspector.js';
import { initModals, isOpen } from './modals.js';
import { byId, changed, persist, state, subscribe, ui, upsert } from './store.js';
import * as terminals from './terminals.js';
import { openTaskModal, renderTasks } from './tasks.js';
import { $, $$, ACTIVE, canInput, h, toast } from './utils.js';
import { phaseLine, renderWorkflow, tickWorkflow } from './workflow.js';
import { applyTheme, nextTheme, renderActivity, renderSettings, renderWorkspaces, THEMES } from './views.js';

let focusConnection = null;
const main = $('#main');

function navigate(view, extra = {}) {
  ui.view = view;
  focusConnection = extra.focus ?? null;
  ui.focusTerminal = extra.focusTerminal ?? null; // focused once the dashboard has mounted it
  if (matchMedia('(max-width: 900px)').matches) document.body.classList.remove('sidebar-open');
  changed();
  main.focus({ preventScroll: true });
}

async function runDemo() {
  try {
    const { cols, rows } = terminals.sizeHint();
    await api.request('demo.run', { cols, rows });
    toast('Đã chạy 4 phiên demo');
    navigate('dashboard');
  } catch (e) { toast(e.message, 'error'); }
}

function render() {
  // Header
  const running = state.sessions.filter(s => ACTIVE.has(s.state)).length;
  $('#running-count').textContent = `${running} đang chạy`;
  document.title = running ? `(${running}) Parallel AI Console` : 'Parallel AI Console';
  const wsSel = $('#workspace-filter-top');
  wsSel.replaceChildren(h('option', { value: '', text: 'Mọi workspace' }), ...state.workspaces.map(w => h('option', { value: w.id, text: w.name, selected: ui.filters.workspace === w.id })));
  $$('#nav button').forEach(b => b.classList.toggle('active', b.dataset.view === ui.view));
  $$('#nav button').forEach(b => b.setAttribute('aria-current', b.dataset.view === ui.view ? 'page' : 'false'));
  renderPinned($('#pinned-connections'), id => navigate('connections', { focus: id }));
  document.body.classList.toggle('sidebar-collapsed', ui.sidebarCollapsed);

  // Preserve scroll position across re-renders of the same view
  const scroll = main.scrollTop;
  const jumping = ui.view === 'dashboard' && ui.focusTerminal; // the dashboard scrolls to that card itself
  const opts = { onNewConnection: () => openConnectionModal(), onNewTask: () => openTaskModal(), onDemo: runDemo };
  if (ui.view === 'dashboard') renderDashboard(main, opts);
  else if (ui.view === 'tasks') renderTasks(main, openInspector);
  else if (ui.view === 'connections') { renderConnections(main, focusConnection); focusConnection = null; }
  else if (ui.view === 'workspaces') renderWorkspaces(main);
  else if (ui.view === 'workflow') renderWorkflow(main, openInspector);
  else if (ui.view === 'activity') renderActivity(main);
  else if (ui.view === 'settings') renderSettings(main);
  if (!jumping) main.scrollTop = scroll;
  renderInspector($('#inspector'));
}

// ---- server events ----
api.on('status', status => {
  const el = $('#ws-indicator');
  el.className = `conn-indicator ${status}`;
  el.lastElementChild.textContent = { connected: 'Đã kết nối', reconnecting: 'Đang kết nối lại', offline: 'Mất kết nối' }[status];
  $$('#new-task, #new-connection').forEach(b => { b.disabled = status !== 'connected'; });
});
api.on('app.state', snapshot => {
  Object.assign(state, snapshot);
  terminals.prune();
  for (const id of [...ui.selected]) if (!byId('sessions', id)) ui.selected.delete(id);
  changed();
});
const withoutWorkflow = ({ workflow, updatedAt, ...rest }) => JSON.stringify(rest);
api.on('session.updated', ({ session }) => {
  const previous = byId('sessions', session.id);
  const before = previous?.state;
  upsert('sessions', session);
  // Workflow-only updates arrive several times a second while an agent works. On the dashboard,
  // patch the card's phase line in place: a full re-render would move the terminals and drop focus.
  if (previous && ui.view === 'dashboard' && withoutWorkflow(previous) === withoutWorkflow(session)) {
    const line = $(`.card[data-session="${session.id}"] .phase-slot`);
    if (line) line.replaceChildren(...[phaseLine(session)].filter(Boolean));
    if (ui.inspector?.sessionId === session.id) renderInspector($('#inspector'));
    return;
  }
  if (before && ACTIVE.has(before) && (session.state === 'exited' || session.state === 'failed')) notifyFinished(session);
  changed();
});

/** A session ended on its own (not stopped by the user): toast, highlight, optional desktop notification. */
function notifyFinished(s) {
  const ok = s.state === 'exited';
  const name = `${byId('connections', s.connectionId)?.name ?? 'Phiên'} · ${byId('tasks', s.taskId)?.title ?? ''}`;
  const text = ok ? `Hoàn tất: ${name}` : `Lỗi (mã thoát ${s.exitCode ?? '?'}): ${name}`;
  markFinished(s.id, ok);
  toast(text, ok ? 'info' : 'error');
  if (ui.notify && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
    const n = new Notification('Parallel AI Console', { body: text, tag: `pac-${s.id}` });
    n.onclick = () => { window.focus(); openInspector(s.id, 'overview'); n.close(); };
  }
}
api.on('connection.updated', ({ connection }) => { upsert('connections', connection); changed(); });
api.on('coordination.note.updated', ({ note }) => { upsert('notes', note); changed(); });
api.on('activity.added', ({ item }) => { state.activity.unshift(item); state.activity.length = Math.min(200, state.activity.length); if (ui.view === 'activity') changed(); });
api.on('session.output', ({ sessionId, runId, data }) => terminals.write('session', sessionId, runId, data));
api.on('session.outputReplay', item => {
  if (item.sessionId) terminals.write('session', item.sessionId, item.runId, item.data, true);
  else if (item.connectionId) terminals.write('connection', item.connectionId, item.runId, item.data, true);
});
api.on('connection.output', ({ connectionId, runId, data }) => terminals.write('connection', connectionId, runId, data));
api.on('connection.terminal', info => {
  const c = byId('connections', info.connectionId);
  if (c) { c.terminal = { runId: info.runId, action: info.action, state: info.state, exitCode: info.exitCode }; changed(); }
});

// ---- chrome ----
$('#nav').addEventListener('click', e => { const b = e.target.closest('button[data-view]'); if (b) navigate(b.dataset.view); });
$('#new-task').onclick = () => openTaskModal();
$('#new-connection').onclick = () => openConnectionModal();
$('#open-palette').onclick = openPalette;
$('#theme').onclick = () => {
  ui.theme = nextTheme(); persist('theme'); applyTheme(); terminals.applyPrefs();
  toast(`Giao diện: ${THEMES.find(([k]) => k === ui.theme)?.[1]}`);
  if (ui.view === 'settings') changed();
};
$('#toggle-sidebar').onclick = () => {
  if (matchMedia('(max-width: 900px)').matches) document.body.classList.toggle('sidebar-open');
  else { ui.sidebarCollapsed = !ui.sidebarCollapsed; persist('sidebarCollapsed'); changed(); setTimeout(terminals.refit, 50); }
};
$('#workspace-filter-top').onchange = e => { ui.filters.workspace = e.target.value; persist('filters'); changed(); };
window.addEventListener('pac:navigate', e => navigate(e.detail.view, e.detail));
window.addEventListener('pac:broadcast', e => openBroadcast(e.detail.ids, e.detail.taskId));
setInspectorOpener(openInspector);

// ---- command palette ----
setCommands(() => {
  const cmds = [
    { label: 'Task mới', group: 'Tạo', run: () => openTaskModal() },
    { label: 'Kết nối mới', group: 'Tạo', run: () => openConnectionModal() },
    { label: 'Chạy demo (4 phiên)', group: 'Tạo', run: runDemo },
    { label: 'Phát lệnh tới phiên đã chọn', group: 'Điều phối', run: () => openBroadcast() },
    ...['dashboard', 'workflow', 'tasks', 'connections', 'workspaces', 'activity', 'settings'].map(v => ({ label: `Đi tới ${$(`#nav [data-view="${v}"]`).textContent.trim()}`, group: 'Điều hướng', run: () => navigate(v) })),
    ...[1, 2, 3, 4].map(n => ({ label: `Bố cục ${n} cột`, group: 'Bố cục', hint: `Alt+${n}`, run: () => setCols(n) })),
    { label: 'Dừng mọi phiên đang chạy', group: 'Phiên', run: () => state.sessions.filter(s => canInput(s)).forEach(s => stopSession(s.id)) },
    { label: 'Đổi chủ đề (hệ thống / đen / slate / sáng)', group: 'Giao diện', run: () => $('#theme').click() },
    { label: 'Tìm phiên', group: 'Điều hướng', hint: '/', run: () => { navigate('dashboard'); setTimeout(() => $('#session-search')?.focus(), 30); } },
    { label: 'Chỉ hiện phiên lỗi', group: 'Bộ lọc', run: () => { ui.filters.state = 'failed'; persist('filters'); navigate('dashboard'); } },
    { label: 'Xóa mọi bộ lọc', group: 'Bộ lọc', run: () => { Object.assign(ui.filters, { q: '', provider: '', task: '', state: '', workspace: '' }); persist('filters'); changed(); } },
  ];
  for (const s of state.sessions.filter(x => !x.archived)) {
    const c = byId('connections', s.connectionId);
    const t = byId('tasks', s.taskId);
    const name = `${c?.name ?? '?'} · ${t?.title ?? ''}`;
    cmds.push({ label: `Chi tiết: ${name}`, group: 'Phiên', run: () => openInspector(s.id, 'overview') });
    if (canInput(s)) {
      cmds.push({ label: `Dừng: ${name}`, group: 'Phiên', run: () => stopSession(s.id) });
      cmds.push({ label: `Gửi prompt: ${name}`, group: 'Phiên', run: () => openSendPrompt(s.id) });
      cmds.push({ label: `Focus terminal: ${name}`, group: 'Phiên', run: () => { navigate('dashboard'); setTimeout(() => terminals.focus('session', s.id), 80); } });
    } else if (!ACTIVE.has(s.state)) cmds.push({ label: `Chạy: ${name}`, group: 'Phiên', run: () => startSession(s.id) });
  }
  for (const c of state.connections) cmds.push({ label: `Kết nối: ${c.name}`, group: 'Kết nối', run: () => navigate('connections', { focus: c.id }) });
  return cmds;
});

// ---- keyboard ----
document.addEventListener('keydown', e => {
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (mod && key === 'k') { e.preventDefault(); openPalette(); return; }
  if (e.key === '/' && !mod && !e.altKey && !isOpen() && !e.target.closest?.('input, textarea, select, [contenteditable], .term-host')) {
    e.preventDefault();
    if (ui.view !== 'dashboard') navigate('dashboard');
    setTimeout(() => $('#session-search')?.focus(), 30);
    return;
  }
  if (mod && key === 'n') { e.preventDefault(); if (e.shiftKey) openConnectionModal(); else openTaskModal(); return; }
  if (mod && e.shiftKey && e.key === 'Enter' && !isOpen()) { e.preventDefault(); openBroadcast(); return; }
  if (mod && e.key === 'Enter' && !isOpen() && ui.focusedSession) { e.preventDefault(); openSendPrompt(ui.focusedSession); return; }
  if ((e.altKey || (mod && !e.shiftKey)) && /^[1-4]$/.test(e.key) && ui.view === 'dashboard' && !isOpen()) { e.preventDefault(); setCols(Number(e.key)); return; }
  if (e.key === 'Escape' && !isOpen() && !document.fullscreenElement && ui.inspector && !e.target.closest?.('.term-host')) { closeInspector(); }
});
document.addEventListener('fullscreenchange', () => setTimeout(terminals.refit, 60));

// ---- boot ----
applyTheme();
initModals();
subscribe(render);
setInterval(() => { tickElapsed(); tickWorkflow(); }, 1000);
changed();
connect();
