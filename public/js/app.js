import { api, connect } from './api.js';
import { openPalette, setCommands } from './command-palette.js';
import { openConnectionModal, renderConnections, renderPinned } from './connections.js';
import { openBroadcast, renderDashboard, setCols, setInspectorOpener, startSession, stopSession, tickElapsed } from './dashboard.js';
import { closeInspector, openInspector, openSendPrompt, renderInspector } from './inspector.js';
import { initModals, isOpen } from './modals.js';
import { byId, changed, persist, state, subscribe, ui, upsert } from './store.js';
import * as terminals from './terminals.js';
import { openTaskModal, renderTasks } from './tasks.js';
import { $, $$, ACTIVE, h, toast } from './utils.js';
import { applyTheme, renderActivity, renderSettings, renderWorkspaces } from './views.js';

let focusConnection = null;
const main = $('#main');

function navigate(view, extra = {}) {
  ui.view = view;
  focusConnection = extra.focus ?? null;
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
  const wsSel = $('#workspace-filter-top');
  wsSel.replaceChildren(h('option', { value: '', text: 'Mọi workspace' }), ...state.workspaces.map(w => h('option', { value: w.id, text: w.name, selected: ui.filters.workspace === w.id })));
  $$('#nav button').forEach(b => b.classList.toggle('active', b.dataset.view === ui.view));
  $$('#nav button').forEach(b => b.setAttribute('aria-current', b.dataset.view === ui.view ? 'page' : 'false'));
  renderPinned($('#pinned-connections'), id => navigate('connections', { focus: id }));
  document.body.classList.toggle('sidebar-collapsed', ui.sidebarCollapsed);

  // Preserve scroll position across re-renders of the same view
  const scroll = main.scrollTop;
  const opts = { onNewConnection: () => openConnectionModal(), onNewTask: () => openTaskModal(), onDemo: runDemo };
  if (ui.view === 'dashboard') renderDashboard(main, opts);
  else if (ui.view === 'tasks') renderTasks(main, openInspector);
  else if (ui.view === 'connections') { renderConnections(main, focusConnection); focusConnection = null; }
  else if (ui.view === 'workspaces') renderWorkspaces(main);
  else if (ui.view === 'activity') renderActivity(main);
  else if (ui.view === 'settings') renderSettings(main);
  main.scrollTop = scroll;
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
api.on('session.updated', ({ session }) => { upsert('sessions', session); changed(); });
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
$('#theme').onclick = () => { ui.theme = ui.theme === 'black' ? 'slate' : 'black'; persist('theme'); applyTheme(); terminals.applyPrefs(); };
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
    ...['dashboard', 'tasks', 'connections', 'workspaces', 'activity', 'settings'].map(v => ({ label: `Đi tới ${$(`#nav [data-view="${v}"]`).textContent.trim()}`, group: 'Điều hướng', run: () => navigate(v) })),
    ...[1, 2, 3, 4].map(n => ({ label: `Bố cục ${n} cột`, group: 'Bố cục', hint: `Alt+${n}`, run: () => setCols(n) })),
    { label: 'Dừng mọi phiên đang chạy', group: 'Phiên', run: () => state.sessions.filter(s => s.state === 'running').forEach(s => stopSession(s.id)) },
    { label: 'Đổi chủ đề đen / slate', group: 'Giao diện', run: () => $('#theme').click() },
  ];
  for (const s of state.sessions.filter(x => !x.archived)) {
    const c = byId('connections', s.connectionId);
    const t = byId('tasks', s.taskId);
    const name = `${c?.name ?? '?'} · ${t?.title ?? ''}`;
    cmds.push({ label: `Chi tiết: ${name}`, group: 'Phiên', run: () => openInspector(s.id, 'overview') });
    if (s.state === 'running') {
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
setInterval(tickElapsed, 1000);
changed();
connect();
