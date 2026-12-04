import { api } from './api.js';
import { closeModal, confirmModal, openModal } from './modals.js';
import { byId, changed, state, ui } from './store.js';
import { renderDiff } from './git.js';
import { phaseLine, timeline as workflowTimeline } from './workflow.js';
import { ACTIVE, canInput, chip, elapsed, h, providerMark, ROLE_LABEL, STATE_LABEL, stripAnsi, timeAgo, toast } from './utils.js';

const run = (p, ok) => p.then(r => { if (ok) toast(ok); return r; }).catch(e => { toast(e.message, 'error'); });
const NOTE_KIND = { brief: 'Task brief', decision: 'Quyết định', test: 'Kết quả test', review: 'Review', handoff: 'Bàn giao', broadcast: 'Phát lệnh' };
const gitCache = new Map(); // sessionId -> { status, selected, diff }

export function openInspector(sessionId, tab = 'overview') {
  if (!sessionId) return;
  ui.inspector = { sessionId, tab };
  changed();
  if (tab === 'changes') loadGit(sessionId);
}
export function closeInspector() { ui.inspector = null; changed(); }

async function loadGit(sessionId) {
  const entry = gitCache.get(sessionId) ?? {};
  entry.loading = true; entry.error = null;
  gitCache.set(sessionId, entry);
  changed();
  try {
    entry.status = await api.request('session.getGitStatus', { sessionId });
    if (entry.selected && !entry.status.files.some(f => f.path === entry.selected)) { entry.selected = null; entry.diff = null; }
  } catch (e) { entry.error = e.message; }
  entry.loading = false;
  changed();
}

async function loadDiff(sessionId, file) {
  const entry = gitCache.get(sessionId);
  entry.selected = file; entry.diff = null; changed();
  try { entry.diff = (await api.request('session.getGitDiff', { sessionId, file })).diff; } catch (e) { entry.diff = `(${e.message})`; }
  changed();
}

export function renderInspector(container) {
  const insp = ui.inspector;
  const s = insp && byId('sessions', insp.sessionId);
  if (!s) { container.hidden = true; container.replaceChildren(); return; }
  container.hidden = false;
  const c = byId('connections', s.connectionId);
  const tabs = [['overview', 'Tổng quan'], ['changes', 'Thay đổi'], ['coordination', 'Điều phối'], ['log', 'Log']];
  const body = h('div', { class: 'insp-body', role: 'tabpanel', id: 'insp-panel' });
  container.replaceChildren(
    h('div', { class: 'insp-head' }, providerMark(c?.provider ?? 'demo'), h('h2', { text: `${c?.name ?? '—'} · ${ROLE_LABEL[s.role]}` }), chip(s.state, STATE_LABEL[s.state]),
      h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Đóng chi tiết', onclick: closeInspector }, '×')),
    h('div', { class: 'tabs', role: 'tablist' }, tabs.map(([id, label]) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(insp.tab === id), 'aria-controls': 'insp-panel',
      onclick: () => { insp.tab = id; if (id === 'changes') loadGit(s.id); if (id === 'log') logCache.delete(s.id); changed(); },
    }, label))),
    body);
  ({ overview, changes, coordination, log })[insp.tab]?.(body, s, c);
}

function overview(body, s, c) {
  const task = byId('tasks', s.taskId);
  const ws = byId('workspaces', s.workspaceId);
  const p = state.providers.find(x => x.id === c?.provider);
  const timeline = [['Tạo', s.createdAt], ['Bắt đầu', s.startedAt], ['Kết thúc', s.endedAt]].filter(([, t]) => t);
  body.append(
    h('section', {}, h('h3', { text: 'Task' }), h('p', { style: 'margin:6px 0 4px;font-weight:700', text: task?.title ?? '—' }), h('pre', { class: 'block', text: task?.description || '(không có mô tả)' })),
    h('dl', { class: 'kv' },
      h('dt', { text: 'Provider' }), h('dd', { text: p?.displayName ?? c?.provider }),
      h('dt', { text: 'Kết nối' }), h('dd', { text: c?.name ?? '(đã gỡ)' }),
      h('dt', { text: 'Vai trò' }), h('dd', { text: ROLE_LABEL[s.role] }),
      h('dt', { text: 'Tùy chọn' }), h('dd', { text: [s.providerOptions?.model, s.providerOptions?.mode, s.providerOptions?.effort].filter(Boolean).join(' · ') || 'mặc định' }),
      h('dt', { text: 'Nhánh' }), h('dd', { class: 'mono', text: s.git?.branch ?? s.branchName ?? '—' }),
      h('dt', { text: 'Worktree' }), h('dd', { class: 'mono', text: s.worktreePath ?? '(dùng chung workspace)' }),
      h('dt', { text: 'CWD' }), h('dd', { class: 'mono', text: s.worktreePath || ws?.rootPath }),
      h('dt', { text: 'Thời gian' }), h('dd', { text: elapsed(s.startedAt, ACTIVE.has(s.state) ? null : s.endedAt) }),
      h('dt', { text: 'Kết quả' }), h('dd', { text: s.exitCode !== null && s.exitCode !== undefined ? `mã thoát ${s.exitCode}` : ACTIVE.has(s.state) ? 'đang chạy' : '—' }),
      s.pid ? h('dt', { text: 'PID' }) : null, s.pid ? h('dd', { class: 'mono', text: String(s.pid) }) : null),
    s.note ? h('div', { class: 'note-box', text: s.note }) : null,
    h('section', {}, h('h3', { text: 'Dòng thời gian' }), h('div', { class: 'timeline' }, timeline.map(([k, t]) => h('div', {}, h('span', { class: 'muted', text: `${k}: ` }), timeAgo(t))))),
    s.workflow ? h('section', {}, h('h3', { text: 'Workflow' }), phaseLine(s), workflowTimeline(s.workflow, 30)) : null,
    h('div', { class: 'actions' },
      canInput(s) ? h('button', { class: 'button small button-secondary', type: 'button', onclick: () => sendPrompt(s, `Task: ${task?.title}\n\n${task?.description ?? ''}`.trim(), 'Gửi lại prompt task') }, 'Gửi prompt task') : null,
      !ACTIVE.has(s.state) ? h('button', { class: 'button small button-secondary', type: 'button', onclick: () => run(api.request('session.archive', { sessionId: s.id, archived: !s.archived }), s.archived ? 'Đã bỏ lưu trữ' : 'Đã lưu trữ phiên') }, s.archived ? 'Bỏ lưu trữ' : 'Lưu trữ phiên') : null,
      !ACTIVE.has(s.state) ? h('button', { class: 'button small button-danger', type: 'button', onclick: () => removeSession(s) }, 'Xóa phiên…') : null));
}

async function removeSession(s) {
  let removeWt = false;
  let force = false;
  let dirty = null;
  if (s.worktreePath) {
    try { dirty = (await api.request('session.getGitStatus', { sessionId: s.id })).dirty; } catch { dirty = null; }
  }
  const err = h('p', { class: 'form-error', hidden: true });
  openModal({
    title: 'Xóa phiên',
    body: [
      h('p', { text: 'Bản ghi phiên bị xóa khỏi dashboard. Mặc định giữ nguyên nhánh và worktree.' }),
      s.worktreePath ? h('dl', { class: 'kv' },
        h('dt', { text: 'Worktree' }), h('dd', { class: 'mono', text: s.worktreePath }),
        h('dt', { text: 'Nhánh' }), h('dd', { class: 'mono', text: s.branchName }),
        h('dt', { text: 'Thay đổi chưa commit' }), h('dd', { text: dirty === null ? 'không xác định' : dirty ? 'CÓ' : 'không' })) : null,
      s.worktreePath ? h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: e => { removeWt = e.target.checked; } }), 'Xóa luôn thư mục worktree (nhánh vẫn được giữ)') : null,
      s.worktreePath && dirty ? h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: e => { force = e.target.checked; } }), 'Cho phép bỏ thay đổi chưa commit (--force)') : null,
      err],
    footer: [h('button', { class: 'button button-secondary', type: 'button', onclick: () => closeModal() }, 'Hủy'),
      h('button', { class: 'button button-danger', type: 'button', onclick: async () => {
        try {
          await api.request('session.remove', { sessionId: s.id, removeWorktree: removeWt, force, confirmPath: removeWt ? s.worktreePath : null });
          closeModal(); closeInspector(); toast('Đã xóa phiên');
        } catch (e) { err.textContent = e.message; err.hidden = false; }
      } }, 'Xóa')],
  });
}

function changes(body, s) {
  const entry = gitCache.get(s.id);
  body.append(h('div', { class: 'actions' }, h('button', { class: 'button small button-secondary', type: 'button', onclick: () => loadGit(s.id) }, entry?.loading ? 'Đang tải…' : '↻ Làm mới')));
  if (!entry || entry.loading && !entry.status) { body.append(h('p', { class: 'hint', text: 'Đang đọc trạng thái Git…' })); return; }
  if (entry.error) { body.append(h('p', { class: 'form-error', text: entry.error })); return; }
  const st = entry.status;
  body.append(
    h('dl', { class: 'kv' }, h('dt', { text: 'Nhánh' }), h('dd', { class: 'mono', text: st.branch ?? '—' }),
      h('dt', { text: 'File thay đổi' }), h('dd', { text: String(st.changedCount) }),
      h('dt', { text: 'Thống kê' }), h('dd', { class: 'mono', text: st.shortStat || '—' })),
    st.files.length ? h('div', { class: 'files', role: 'list' }, st.files.map(f => h('button', {
      type: 'button', role: 'listitem', class: entry.selected === f.path ? 'on' : '', onclick: () => loadDiff(s.id, f.path),
    }, h('span', { class: 'st', text: f.status }), h('span', { text: f.path })))) : h('p', { class: 'hint', text: 'Không có thay đổi.' }),
    entry.selected ? h('section', {}, h('h3', { text: entry.selected }), entry.diff === null ? h('p', { class: 'hint', text: 'Đang tải diff…' }) : renderDiff(entry.diff)) : null,
    h('p', { class: 'hint', text: 'Dashboard không tự commit, merge hay push. Hãy tự quyết định trong thư mục worktree.' }),
    st.files.length ? h('div', { class: 'actions' },
      h('a', { class: 'button small button-secondary', href: `/diff/${s.id}.patch`, download: '', title: 'Toàn bộ thay đổi (kể cả file mới) thành một file .patch dùng được với git apply' }, '⤓ Tải .patch'),
      h('button', { class: 'button small button-secondary', type: 'button', title: 'Ghi patch ra file chỉ-đọc rồi soạn bàn giao cho phiên reviewer', onclick: () => exportForReviewer(s) }, 'Xuất patch cho reviewer…')) : null,
    st.files.length ? h('button', { class: 'button small button-secondary', type: 'button', onclick: () => {
      const summary = `Thay đổi của ${byId('connections', s.connectionId)?.name} trên nhánh ${st.branch}:\n${st.files.map(f => `- ${f.status} ${f.path}`).join('\n')}\n${st.shortStat}\n\nWorktree: ${s.worktreePath ?? ''}\nHãy review các thay đổi này.`;
      noteEditor(s, { kind: 'handoff', title: `Bàn giao từ ${byId('connections', s.connectionId)?.name}`, body: summary, sourceSessionId: s.id });
    } }, 'Tạo ghi chú bàn giao từ diff') : null);
}

/** Write a read-only patch file, then open the reviewed handoff dialog pointing a reviewer at it. */
async function exportForReviewer(s) {
  try {
    const r = await api.request('session.exportDiff', { sessionId: s.id });
    const author = byId('connections', s.connectionId)?.name ?? 'phiên';
    handoff(s.taskId, {
      title: `Review the patch from ${author}`,
      body: `Patch file (read-only): ${r.path}\nBranch: ${r.branch ?? '-'}\nFiles changed: ${r.files}\n\nRead the patch and review it. Report bugs, risks and missing tests with file and line references. Do not edit the patch file.`,
    }, s.id);
  } catch (e) { toast(e.message, 'error'); }
}

function coordination(body, s) {
  const task = byId('tasks', s.taskId);
  const notes = state.notes.filter(n => n.taskId === s.taskId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  body.append(
    h('p', { class: 'hint', text: 'Điều phối do người dùng kiểm soát. Không có nội dung nào được chuyển giữa các agent nếu bạn chưa xem và bấm gửi.' }),
    h('div', { class: 'actions' },
      h('button', { class: 'button small button-primary', type: 'button', onclick: () => noteEditor(s, { kind: 'decision', title: '', body: '' }) }, '＋ Ghi chú'),
      h('button', { class: 'button small button-secondary', type: 'button', onclick: () => window.dispatchEvent(new CustomEvent('pac:broadcast', { detail: { ids: state.sessions.filter(x => x.taskId === s.taskId && canInput(x)).map(x => x.id), taskId: s.taskId } })) }, '⇶ Phát lệnh cho task')),
    h('h3', { text: `Ghi chú của “${task?.title ?? ''}”` }),
    notes.length ? h('div', { style: 'display:grid;gap:8px' }, notes.map(n => h('article', { class: 'note' },
      h('header', {}, h('span', { class: 'chip', text: NOTE_KIND[n.kind] ?? n.kind }), h('b', { text: n.title }), h('span', { class: 'hint', text: timeAgo(n.createdAt) })),
      h('p', { text: n.body }),
      h('div', { class: 'actions' },
        h('button', { class: 'button small button-secondary', type: 'button', onclick: () => handoff(s.taskId, n) }, 'Gửi tới phiên…'),
        h('button', { class: 'button small button-secondary', type: 'button', onclick: () => noteEditor(s, n) }, 'Sửa'),
        h('button', { class: 'button small button-danger', type: 'button', onclick: async () => { if (await confirmModal({ title: 'Xóa ghi chú?', message: n.title, confirmLabel: 'Xóa', danger: true })) run(api.request('coordination.note.remove', { noteId: n.id })); } }, 'Xóa'))))) : h('p', { class: 'hint', text: 'Chưa có ghi chú.' }));
}

function noteEditor(s, note) {
  const v = { kind: note.kind, title: note.title, body: note.body };
  const err = h('p', { class: 'form-error', hidden: true });
  openModal({
    title: note.id ? 'Sửa ghi chú' : 'Ghi chú mới', wide: true,
    body: [
      h('div', { class: 'two' },
        h('label', { class: 'field' }, h('span', { text: 'Loại' }), h('select', { onchange: e => { v.kind = e.target.value; } }, Object.entries(NOTE_KIND).map(([k, t]) => h('option', { value: k, text: t, selected: k === v.kind })))),
        h('label', { class: 'field' }, h('span', { text: 'Tiêu đề' }), h('input', { value: v.title, maxlength: 120, autofocus: true, oninput: e => { v.title = e.target.value; } }))),
      h('label', { class: 'field' }, h('span', { text: 'Nội dung' }), h('textarea', { rows: 10, value: v.body, oninput: e => { v.body = e.target.value; } })), err],
    footer: [h('button', { class: 'button button-secondary', type: 'button', onclick: () => closeModal() }, 'Hủy'),
      h('button', { class: 'button button-primary', type: 'button', onclick: async () => {
        try {
          if (!v.title.trim()) throw new Error('Nhập tiêu đề.');
          if (note.id) await api.request('coordination.note.update', { noteId: note.id, ...v });
          else await api.request('coordination.note.create', { taskId: s.taskId, ...v, sourceSessionId: note.sourceSessionId ?? null });
          closeModal(); toast('Đã lưu ghi chú');
          ui.inspector = { sessionId: s.id, tab: 'coordination' }; changed();
        } catch (e) { err.textContent = e.message; err.hidden = false; }
      } }, 'Lưu')],
  });
}

/** Handoff: user picks a running destination and edits the complete final prompt before it is sent. */
function handoff(taskId, note, excludeSessionId = null) {
  const running = state.sessions.filter(x => canInput(x) && x.runId && x.id !== excludeSessionId);
  if (!running.length) { toast('Không có phiên nào đang chạy để nhận.', 'error'); return; }
  let target = running.find(x => x.taskId === taskId && x.role === 'reviewer') ?? running.find(x => x.role === 'reviewer') ?? running[0];
  const text = h('textarea', { rows: 12, value: `${note.title}\n\n${note.body}` });
  const err = h('p', { class: 'form-error', hidden: true });
  openModal({
    title: 'Gửi bàn giao', wide: true,
    body: [
      h('label', { class: 'field' }, h('span', { text: 'Phiên nhận' }), h('select', { onchange: e => { target = byId('sessions', e.target.value); } },
        running.map(x => h('option', { value: x.id, text: `${byId('connections', x.connectionId)?.name} · ${ROLE_LABEL[x.role]} · ${byId('tasks', x.taskId)?.title}`, selected: x.id === target.id })))),
      h('label', { class: 'field' }, h('span', { text: 'Prompt cuối cùng (sửa được, gửi đúng như hiển thị)' }), text), err],
    footer: [h('button', { class: 'button button-secondary', type: 'button', onclick: () => closeModal() }, 'Hủy'),
      h('button', { class: 'button button-primary', type: 'button', onclick: async () => {
        try {
          const fresh = byId('sessions', target.id);
          await api.request('coordination.handoff.send', { sessionId: fresh.id, runId: fresh.runId, text: text.value, noteId: note.id ?? null });
          closeModal(); toast('Đã gửi bàn giao');
        } catch (e) { err.textContent = e.message; err.hidden = false; }
      } }, 'Gửi')],
  });
}

function sendPrompt(s, initial, title) {
  const text = h('textarea', { rows: 10, value: initial });
  const err = h('p', { class: 'form-error', hidden: true });
  const go = async () => {
    try { await api.request('coordination.handoff.send', { sessionId: s.id, runId: byId('sessions', s.id).runId, text: text.value }); closeModal(); toast('Đã gửi'); }
    catch (e) { err.textContent = e.message; err.hidden = false; }
  };
  text.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); go(); } });
  openModal({ title, wide: true, body: [h('p', { class: 'hint', text: 'Xem lại trước khi gửi vào terminal.' }), text, err],
    footer: [h('button', { class: 'button button-secondary', type: 'button', onclick: () => closeModal() }, 'Hủy'), h('button', { class: 'button button-primary', type: 'button', onclick: go }, 'Gửi')] });
}

const logCache = new Map();
function log(body, s) {
  const pre = h('pre', { class: 'block', style: 'max-height:none', text: 'Đang tải log…' });
  body.append(h('div', { class: 'actions' },
    h('a', { class: 'button small button-secondary', href: `/logs/${s.id}.log`, download: '' }, '⤓ Tải log'),
    h('button', { class: 'button small button-secondary', type: 'button', onclick: () => { logCache.delete(s.id); changed(); } }, '↻ Làm mới')), pre);
  if (!s.historyPath) { pre.textContent = 'Phiên chưa chạy lần nào.'; return; }
  const cached = logCache.get(s.id);
  if (cached !== undefined) { pre.textContent = cached; return; }
  fetch(`/logs/${s.id}.log`, { cache: 'no-store' }).then(r => (r.ok ? r.text() : Promise.reject(new Error('Không đọc được log')))).then(t => {
    const clean = stripAnsi(t).slice(-200_000);
    logCache.set(s.id, clean);
    pre.textContent = clean || '(log trống)';
    pre.scrollTop = pre.scrollHeight;
  }).catch(e => { pre.textContent = e.message; });
}

export function openSendPrompt(sessionId) {
  const s = byId('sessions', sessionId);
  if (s && canInput(s)) sendPrompt(s, '', 'Gửi prompt tới phiên');
}
