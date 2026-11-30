import { api } from './api.js';
import { closeModal, confirmModal, openModal } from './modals.js';
import { byId, state, ui } from './store.js';
import * as terminals from './terminals.js';
import { ACTIVE, AUTH_LABEL, chip, h, modKey, providerMark, ROLE_LABEL, STATE_LABEL, toast } from './utils.js';

const run = (p, ok) => p.then(r => { if (ok) toast(ok); return r; }).catch(e => { toast(e.message, 'error'); });
const DEFAULT_ROLES = ['implementer', 'reviewer', 'tester', 'planner'];

export function openTaskModal({ workspaceId = ui.filters.workspace || state.workspaces[0]?.id || '' } = {}) {
  const v = { workspaceId, newPath: '', title: '', description: '', labels: '', isolate: true, baseRef: '' };
  const picks = new Map(); // connectionId -> { sessionId, role, model, mode, effort }
  let previewData = null;
  const err = h('p', { class: 'form-error', hidden: true });
  const previewBox = h('pre', { class: 'block', 'aria-live': 'polite', text: 'Bấm “Xem trước” để thấy chính xác nhánh và worktree sẽ được tạo.' });
  const assignList = h('div', { style: 'display:grid;gap:8px' });
  const baseRef = h('input', { placeholder: 'main', class: 'mono', spellcheck: 'false', 'aria-label': 'Ref gốc', oninput: e => { v.baseRef = e.target.value; invalidate(); } });

  const wsSelect = h('select', { 'aria-label': 'Workspace', onchange: e => { v.workspaceId = e.target.value; invalidate(); } },
    h('option', { value: '', text: state.workspaces.length ? '— Chọn workspace —' : '— Chưa có workspace, nhập đường dẫn bên dưới —' }),
    state.workspaces.map(w => h('option', { value: w.id, text: `${w.name}${w.isGitRepository ? '' : ' (không phải Git)'} — ${w.rootPath}`, selected: w.id === v.workspaceId })));
  const newPath = h('input', { placeholder: '/duong/dan/tuyet/doi/toi/repo  hoặc  C:\\Users\\ban\\repo', class: 'mono', spellcheck: 'false', oninput: e => { v.newPath = e.target.value; } });
  const addWs = h('button', { class: 'button button-secondary', type: 'button', onclick: async () => {
    if (!v.newPath.trim()) return;
    try {
      const { workspaceId: id } = await api.request('workspace.create', { rootPath: v.newPath.trim() });
      const w = await waitFor(() => byId('workspaces', id));
      wsSelect.append(h('option', { value: id, text: `${w.name} — ${w.rootPath}` }));
      wsSelect.value = id; v.workspaceId = id; newPath.value = ''; v.newPath = '';
      toast(`Đã thêm workspace ${w.name}`); invalidate();
    } catch (e) { showError(e.message); }
  } }, 'Thêm');

  function invalidate() { previewData = null; previewBox.textContent = 'Thông tin đã thay đổi — bấm “Xem trước” lại.'; refreshButtons(); }

  function drawAssignments() {
    const usable = state.connections.filter(c => c.enabled !== false);
    if (!usable.length) { assignList.replaceChildren(h('p', { class: 'hint', text: 'Chưa có kết nối. Tạo kết nối trước (Codex, Claude Code, Antigravity hoặc Demo).' })); return; }
    assignList.replaceChildren(...usable.map((c, index) => {
      const p = state.providers.find(x => x.id === c.provider);
      const pick = picks.get(c.id);
      const opts = p?.options ?? {};
      const box = h('input', { type: 'checkbox', checked: Boolean(pick), 'aria-label': `Giao cho ${c.name}`, onchange: e => {
        if (e.target.checked) picks.set(c.id, { sessionId: crypto.randomUUID(), role: DEFAULT_ROLES[picks.size % DEFAULT_ROLES.length], model: c.options?.defaultModel || '', mode: c.options?.defaultMode || '', effort: c.options?.defaultEffort || '' });
        else picks.delete(c.id);
        drawAssignments(); invalidate();
      } });
      const field = (key, el) => { el.addEventListener('change', e => { pick[key] = e.target.value; invalidate(); }); return el; };
      return h('div', { class: `assign${pick ? ' on' : ''}` }, box,
        h('div', { style: 'display:grid;gap:8px;min-width:0' },
          h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' }, providerMark(c.provider), h('b', { text: c.name }),
            chip(c.authState, AUTH_LABEL[c.authState] ?? c.authState), c.availability !== 'available' ? chip('unavailable', 'Thiếu CLI') : null),
          pick ? h('div', { class: 'opts' },
            field('role', h('select', { 'aria-label': 'Vai trò' }, Object.entries(ROLE_LABEL).map(([k, t]) => h('option', { value: k, text: t, selected: pick.role === k })))),
            opts.model ? field('model', h('input', { 'aria-label': 'Model', placeholder: 'model (tùy chọn)', value: pick.model })) : h('span', { class: 'hint', text: '—' }),
            Array.isArray(opts.mode) ? field('mode', h('select', { 'aria-label': 'Chế độ' }, h('option', { value: '', text: 'chế độ mặc định' }), opts.mode.map(m => h('option', { value: m, text: m, selected: pick.mode === m })))) : h('span'),
            Array.isArray(opts.effort) ? field('effort', h('select', { 'aria-label': 'Mức suy luận' }, h('option', { value: '', text: 'effort mặc định' }), opts.effort.map(m => h('option', { value: m, text: m, selected: pick.effort === m })))) : h('span'))
            : null,
          pick && index >= 0 && c.provider === 'antigravity' ? h('p', { class: 'hint', text: 'Antigravity: không truyền cờ khởi chạy nào (chưa xác minh). Prompt không tự gửi; dùng phát lệnh sau khi phiên mở.' }) : null));
    }));
  }

  async function doPreview() {
    err.hidden = true;
    if (!v.workspaceId) return showError('Chọn hoặc thêm workspace.');
    if (!v.title.trim()) return showError('Nhập tiêu đề task.');
    if (!picks.size) return showError('Chọn ít nhất một kết nối.');
    try {
      previewData = await api.request('task.preview', { workspaceId: v.workspaceId, title: v.title.trim(), isolate: v.isolate, sessionIds: [...picks.values()].map(p => p.sessionId) });
      const lines = [];
      [...picks.entries()].forEach(([cid, p], i) => {
        const c = byId('connections', cid);
        const plan = previewData.sessions[i];
        lines.push(`${c.name} / ${ROLE_LABEL[p.role]}${[p.model, p.mode, p.effort].filter(Boolean).length ? `  [${[p.model, p.mode, p.effort].filter(Boolean).join(', ')}]` : ''}`);
        lines.push(`  Nhánh      ${plan.branchName ?? '(thư mục không phải Git)'}`);
        lines.push(`  Worktree   ${plan.worktreePath}${v.isolate ? '' : '  (dùng chung workspace)'}`);
        lines.push('');
      });
      if (v.isolate && v.baseRef.trim()) lines.push(`Tạo từ ref: ${v.baseRef.trim()}`);
      if (previewData.problems.length) lines.push(`⚠ ${previewData.problems.join(' ')}`);
      previewBox.textContent = lines.join('\n');
    } catch (e) { showError(e.message); previewData = null; }
    refreshButtons();
  }

  async function submit(start) {
    if (!previewData) { await doPreview(); if (!previewData) return; }
    if (previewData.problems.length) return showError(previewData.problems.join(' '));
    const { cols, rows } = terminals.sizeHint();
    try {
      const result = await api.request('task.create', {
        workspaceId: v.workspaceId, title: v.title.trim(), description: v.description,
        labels: v.labels.split(',').map(s => s.trim()).filter(Boolean).slice(0, 10).map(s => s.slice(0, 32)),
        isolate: v.isolate, baseRef: v.isolate && v.baseRef.trim() ? v.baseRef.trim() : null, start, cols, rows,
        assignments: [...picks.entries()].map(([connectionId, p]) => ({ sessionId: p.sessionId, connectionId, role: p.role, model: p.model || null, mode: p.mode || null, effort: p.effort || null })),
      });
      closeModal();
      if (result.errors?.length) toast(`Task đã tạo, nhưng: ${result.errors.join(' | ')}`, 'error');
      else toast(start ? 'Đã tạo task và khởi chạy phiên' : 'Đã tạo task nháp');
      window.dispatchEvent(new CustomEvent('pac:navigate', { detail: { view: 'dashboard' } }));
    } catch (e) { showError(e.message); }
  }

  function showError(message) { err.textContent = message; err.hidden = false; }
  const createDraft = h('button', { class: 'button button-secondary', type: 'button', onclick: () => submit(false) }, 'Chỉ tạo nháp');
  const createStart = h('button', { class: 'button button-primary', type: 'button', onclick: () => submit(true) }, 'Tạo và chạy phiên');
  function refreshButtons() { createStart.textContent = previewData ? 'Tạo và chạy phiên' : 'Xem trước rồi tạo và chạy'; }

  const description = h('textarea', { rows: 6, placeholder: 'Mô tả chi tiết việc cần làm. Nội dung này được gửi làm prompt đầu tiên (Codex, Claude Code).', oninput: e => { v.description = e.target.value; } });
  description.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); submit(true); } });
  openModal({
    title: 'Task mới', wide: true,
    body: [
      h('div', { class: 'two' },
        h('label', { class: 'field' }, h('span', { text: 'Workspace' }), wsSelect),
        h('div', { class: 'field' }, h('span', { class: 'hint', text: 'Hoặc thêm workspace mới (đường dẫn tuyệt đối)' }), h('div', { style: 'display:flex;gap:6px' }, newPath, addWs))),
      h('div', { class: 'two' },
        h('label', { class: 'field' }, h('span', { text: 'Tiêu đề' }), h('input', { maxlength: 120, placeholder: 'Thêm test cho rate limit', autofocus: true, oninput: e => { v.title = e.target.value; invalidate(); } })),
        h('label', { class: 'field' }, h('span', { text: 'Nhãn (phân cách bằng dấu phẩy)' }), h('input', { placeholder: 'backend, tests', oninput: e => { v.labels = e.target.value; } }))),
      h('label', { class: 'field' }, h('span', { text: 'Prompt chi tiết' }), description),
      h('div', { style: 'display:flex;gap:16px;flex-wrap:wrap;align-items:center' },
        h('label', { class: 'check' }, h('input', { type: 'radio', name: 'mode', checked: true, onchange: () => { v.isolate = true; baseRef.disabled = false; invalidate(); } }), 'Tạo Git worktree riêng cho mỗi phiên'),
        h('label', { class: 'check' }, h('input', { type: 'radio', name: 'mode', onchange: () => { v.isolate = false; baseRef.disabled = true; invalidate(); } }), 'Dùng thư mục workspace hiện tại'),
        h('label', { class: 'field', style: 'flex:1;min-width:180px' }, h('span', { class: 'hint', text: 'Ref gốc (tùy chọn, mặc định HEAD)' }), baseRef)),
      h('div', { class: 'field' }, h('span', { text: 'Giao cho kết nối' }), assignList),
      h('div', {}, h('div', { style: 'display:flex;align-items:center;gap:8px;margin-bottom:6px' }, h('b', { text: 'Xem trước thực thi' }), h('button', { class: 'button small button-secondary', type: 'button', onclick: doPreview }, 'Xem trước')), previewBox),
      err,
    ],
    footer: [h('span', { class: 'hint', style: 'margin-right:auto' }, h('span', { class: 'kbd', text: `${modKey}+Enter` }), ' tạo và chạy'),
      h('button', { class: 'button button-secondary', type: 'button', onclick: () => closeModal() }, 'Hủy'), createDraft, createStart],
  });
  drawAssignments();
}

function waitFor(fn, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => { const r = fn(); if (r) resolve(r); else if (Date.now() - start > timeout) reject(new Error('Hết thời gian chờ máy chủ.')); else setTimeout(tick, 50); };
    tick();
  });
}

export function renderTasks(main, openInspector) {
  const tasks = state.tasks.filter(t => ui.showArchived || !t.archived).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  main.replaceChildren(
    h('div', { class: 'view-head' }, h('div', {}, h('h1', { text: 'Tasks' }), h('p', { text: 'Mỗi task gom các phiên được giao. Lưu trữ task giữ nguyên nhánh và worktree.' })),
      h('div', { class: 'actions' },
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: ui.showArchived, onchange: e => { ui.showArchived = e.target.checked; renderTasks(main, openInspector); } }), 'Hiện lưu trữ'),
        h('button', { class: 'button button-primary', type: 'button', onclick: () => openTaskModal() }, '＋ Task mới'))),
    tasks.length ? h('div', { class: 'list' }, tasks.map(t => {
      const sessions = state.sessions.filter(s => s.taskId === t.id);
      const ws = byId('workspaces', t.workspaceId);
      return h('article', { class: 'row-card' },
        h('div', { class: 'top' }, h('h3', { text: t.title }), chip(t.archived ? 'stopped' : t.status === 'active' ? 'running' : 'draft', t.archived ? 'Lưu trữ' : t.status),
          t.labels.map(l => h('span', { class: 'chip', text: `#${l}` })), h('span', { style: 'flex:1' }), h('span', { class: 'hint', text: ws?.name ?? '' })),
        t.description ? h('p', { class: 'hint', style: 'white-space:pre-wrap;max-height:4.5em;overflow:hidden', text: t.description }) : null,
        h('table', { class: 'simple' }, h('thead', {}, h('tr', {}, ['Phiên', 'Vai trò', 'Trạng thái', 'Nhánh', ''].map(x => h('th', { text: x })))),
          h('tbody', {}, sessions.map(s => {
            const c = byId('connections', s.connectionId);
            return h('tr', {}, h('td', {}, providerMark(c?.provider ?? 'demo'), ' ', c?.name ?? '—'), h('td', { text: ROLE_LABEL[s.role] }),
              h('td', {}, chip(s.state, STATE_LABEL[s.state])), h('td', { class: 'mono', text: s.branchName ?? '—' }),
              h('td', {}, h('button', { class: 'button small button-secondary', type: 'button', onclick: () => openInspector(s.id, 'overview') }, 'Chi tiết')));
          }))),
        h('div', { class: 'actions' },
          h('button', { class: 'button small button-secondary', type: 'button', onclick: () => addSession(t) }, '＋ Thêm phiên'),
          h('button', { class: 'button small button-secondary', type: 'button', onclick: () => openInspector(sessions[0]?.id, 'coordination') , disabled: !sessions.length }, 'Điều phối'),
          !t.archived ? h('button', { class: 'button small button-secondary', type: 'button', disabled: sessions.some(s => ACTIVE.has(s.state)), onclick: async () => {
            if (await confirmModal({ title: 'Lưu trữ task?', message: 'Task và các phiên được ẩn khỏi dashboard. Nhánh và worktree được giữ nguyên.', confirmLabel: 'Lưu trữ' })) run(api.request('task.archive', { taskId: t.id }), 'Đã lưu trữ');
          } }, 'Lưu trữ') : null));
    })) : h('section', { class: 'empty' }, h('h2', { text: 'Chưa có task' }), h('button', { class: 'button button-primary', type: 'button', onclick: () => openTaskModal() }, '＋ Task mới')));
}

function addSession(task) {
  const ws = byId('workspaces', task.workspaceId);
  const v = { connectionId: state.connections[0]?.id ?? '', role: 'reviewer', isolate: Boolean(ws?.isGitRepository) };
  const err = h('p', { class: 'form-error', hidden: true });
  openModal({
    title: `Thêm phiên vào “${task.title}”`,
    body: [
      h('label', { class: 'field' }, h('span', { text: 'Kết nối' }), h('select', { onchange: e => { v.connectionId = e.target.value; } }, state.connections.map(c => h('option', { value: c.id, text: c.name })))),
      h('label', { class: 'field' }, h('span', { text: 'Vai trò' }), h('select', { onchange: e => { v.role = e.target.value; } }, Object.entries(ROLE_LABEL).map(([k, t]) => h('option', { value: k, text: t, selected: k === v.role })))),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: v.isolate, disabled: !ws?.isGitRepository, onchange: e => { v.isolate = e.target.checked; } }), 'Tạo Git worktree riêng'), err],
    footer: [h('button', { class: 'button button-secondary', type: 'button', onclick: () => closeModal() }, 'Hủy'),
      h('button', { class: 'button button-primary', type: 'button', onclick: async () => {
        try { await api.request('session.create', { taskId: task.id, sessionId: crypto.randomUUID(), connectionId: v.connectionId, role: v.role, isolate: v.isolate }); closeModal(); toast('Đã thêm phiên (nháp)'); }
        catch (e) { err.textContent = e.message; err.hidden = false; }
      } }, 'Thêm phiên')],
  });
}
