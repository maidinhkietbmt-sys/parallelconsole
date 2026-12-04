// Workflow view: what every agent is doing right now, read by the server from its screen.
import { byId, changed, state, ui } from './store.js';
import { ACTIVE, h, providerMark, ROLE_LABEL } from './utils.js';

export const PHASE = {
  starting: { label: 'Đang khởi động', icon: '◌' },
  working: { label: 'Đang làm', icon: '⚙' },
  approval: { label: 'Chờ bạn duyệt', icon: '⏸' },
  idle: { label: 'Rảnh, chờ lệnh', icon: '☕' },
  ended: { label: 'Đã kết thúc', icon: '■' },
};
const STEP_ICON = { start: '▶', end: '■', run: '$', edit: '✎', explore: '⌕', web: '⌁', tool: '◆', approval: '⏸' };
const STEP_LABEL = { run: 'Chạy lệnh', edit: 'Sửa file', explore: 'Đọc / tìm', web: 'Web', tool: 'Công cụ', approval: 'Chờ duyệt', start: 'Bắt đầu', end: 'Kết thúc' };

const clock = iso => new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
export function duration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor(s / 60) % 60).padStart(2, '0')}m`;
}

/** The phase a session is in. Sessions that never ran with workflow tracking fall back to their state. */
export function phaseOf(s) {
  if (!ACTIVE.has(s.state)) return s.workflow ? 'ended' : null;
  if (s.state === 'starting') return 'starting';
  return s.workflow?.phase && s.workflow.phase !== 'ended' ? s.workflow.phase : 'working';
}

/** One line for a dashboard card: "⏸ Chờ bạn duyệt · 1m 02s · npm test". */
export function phaseLine(s) {
  const phase = phaseOf(s);
  if (!phase || phase === 'ended') return null;
  const wf = s.workflow;
  return h('div', { class: `phase-line ${phase}`, role: 'status', title: wf?.detail ?? PHASE[phase].label },
    h('span', { class: 'phase-icon', 'aria-hidden': 'true', text: PHASE[phase].icon }),
    h('b', { text: PHASE[phase].label }),
    wf?.since ? h('span', { class: 'mono', dataset: { since: wf.since }, text: duration(Date.now() - Date.parse(wf.since)) }) : null,
    wf?.detail ? h('code', { text: wf.detail }) : null);
}

function stats(wf) {
  const count = kind => wf.steps.filter(x => x.kind === kind).length;
  const added = wf.files.reduce((n, f) => n + f.added, 0);
  const removed = wf.files.reduce((n, f) => n + f.removed, 0);
  const waited = wf.approvalMs + (wf.phase === 'approval' ? Date.now() - Date.parse(wf.since) : 0);
  return h('div', { class: 'wf-stats' },
    h('span', { title: 'Lệnh đã chạy (trong các bước còn giữ)' }, h('b', { text: String(count('run')) }), ' lệnh'),
    h('span', { title: 'File đã sửa' }, h('b', { text: String(wf.files.length) }), ' file ', h('span', { class: 'add', text: `+${added}` }), ' ', h('span', { class: 'del', text: `−${removed}` })),
    h('span', { title: 'Lần đọc / tìm code' }, h('b', { text: String(count('explore')) }), ' lần đọc'),
    h('span', { title: 'Số lần chờ duyệt và tổng thời gian chờ' }, h('b', { text: String(wf.approvals) }), ` lần duyệt · chờ ${duration(waited)}`));
}

/** Newest-first list of steps. */
export function timeline(wf, limit = 14) {
  const steps = wf.steps.slice(-limit).reverse();
  return h('ol', { class: 'wf-timeline', 'aria-label': 'Các bước gần nhất, mới nhất trước' }, steps.map(step => h('li', { class: `step ${step.kind}` },
    h('span', { class: 'step-icon', title: STEP_LABEL[step.kind] ?? step.kind, 'aria-label': STEP_LABEL[step.kind] ?? step.kind, text: STEP_ICON[step.kind] ?? '•' }),
    h('time', { class: 'mono', datetime: step.at, text: clock(step.at) }),
    h('span', { class: 'step-text', title: step.text, text: step.text }))));
}

function files(wf) {
  if (!wf.files.length) return null;
  const recent = wf.files.slice().sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 6);
  return h('ul', { class: 'wf-files', 'aria-label': 'File đã sửa' }, recent.map(f => h('li', {},
    h('span', { class: 'mono path', title: f.path, text: f.path }),
    h('span', { class: 'mono add', text: `+${f.added}` }), h('span', { class: 'mono del', text: `−${f.removed}` }))),
  wf.files.length > recent.length ? h('li', { class: 'hint', text: `và ${wf.files.length - recent.length} file khác` }) : null);
}

function lane(s, openInspector) {
  const c = byId('connections', s.connectionId);
  const phase = phaseOf(s) ?? 'ended';
  const wf = s.workflow;
  return h('article', { class: `wf-lane ${phase}`, 'aria-label': `${c?.name ?? 'Phiên'}: ${PHASE[phase].label}` },
    h('header', {},
      providerMark(c?.provider ?? 'demo'),
      h('div', { class: 'grow' }, h('h3', { text: c?.name ?? 'Kết nối đã gỡ' }), h('div', { class: 'sub', text: ROLE_LABEL[s.role] ?? s.role })),
      h('button', { class: 'icon-button', type: 'button', title: 'Chi tiết phiên', 'aria-label': 'Chi tiết phiên', onclick: () => openInspector(s.id, 'overview') }, 'ⓘ')),
    h('div', { class: `wf-phase ${phase}` },
      h('span', { class: 'phase-icon', 'aria-hidden': 'true', text: PHASE[phase].icon }),
      h('b', { text: PHASE[phase].label }),
      wf?.since ? (ACTIVE.has(s.state)
        ? h('span', { class: 'mono', dataset: { since: wf.since }, text: duration(Date.now() - Date.parse(wf.since)) })
        : h('time', { class: 'mono', datetime: wf.since, text: clock(wf.since) })) : null),
    wf?.detail ? h('code', { class: 'wf-detail', title: wf.detail, text: wf.detail }) : null,
    phase === 'approval' ? h('button', { class: 'button small button-primary', type: 'button', onclick: () => {
      window.dispatchEvent(new CustomEvent('pac:navigate', { detail: { view: 'dashboard', focusTerminal: s.id } }));
    } }, 'Mở terminal để duyệt') : null,
    wf ? stats(wf) : h('p', { class: 'hint', text: 'Phiên này chạy trước khi có theo dõi workflow. Chạy lại để thấy các bước.' }),
    wf ? files(wf) : null,
    wf ? timeline(wf) : null);
}

export function renderWorkflow(main, openInspector) {
  const visible = state.sessions.filter(s => !s.archived && (ACTIVE.has(s.state) || s.workflow));
  const counts = Object.fromEntries(Object.keys(PHASE).map(k => [k, visible.filter(s => (phaseOf(s) ?? 'ended') === k).length]));
  const tasks = state.tasks.filter(t => visible.some(s => s.taskId === t.id))
    .sort((a, b) => Number(visible.some(s => s.taskId === b.id && ACTIVE.has(s.state))) - Number(visible.some(s => s.taskId === a.id && ACTIVE.has(s.state))));
  main.replaceChildren(
    h('div', { class: 'view-head' }, h('div', {},
      h('h1', { text: 'Workflow' }),
      h('p', { text: 'Mỗi agent đang làm gì: pha hiện tại, lệnh đang chạy hoặc chờ duyệt, file đã sửa và các bước gần nhất. Máy chủ đọc từ màn hình của agent, không gửi gì vào phiên.' }))),
    h('div', { class: 'stats', role: 'group', 'aria-label': 'Số phiên theo pha' },
      ['approval', 'working', 'idle', 'ended'].map(k => h('div', { class: `stat ${k === 'approval' && counts[k] ? 'warn' : ''}` }, h('b', { text: String(counts[k]) }), PHASE[k].label))),
    ...(tasks.length ? tasks.map(t => {
      const sessions = visible.filter(s => s.taskId === t.id)
        .sort((a, b) => ['approval', 'working', 'starting', 'idle', 'ended'].indexOf(phaseOf(a) ?? 'ended') - ['approval', 'working', 'starting', 'idle', 'ended'].indexOf(phaseOf(b) ?? 'ended'));
      return h('section', { class: 'group' },
        h('div', { class: 'group-head' }, h('h2', { text: t.title }), h('span', { class: 'meta', text: `${sessions.length} phiên` })),
        h('div', { class: 'wf-lanes' }, sessions.map(s => lane(s, openInspector))));
    }) : [h('p', { class: 'hint', text: 'Chưa có phiên nào đang chạy. Tạo task hoặc chạy một phiên để thấy workflow.' })]));
}

/** Refresh "time in phase" counters once a second without re-rendering. */
export function tickWorkflow() {
  for (const el of document.querySelectorAll('[data-since]')) el.textContent = duration(Date.now() - Date.parse(el.dataset.since));
}

/** Re-render the workflow view when a session changes. */
export function onSessionUpdated() { if (ui.view === 'workflow') changed(); }
