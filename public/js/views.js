import { api } from './api.js';
import { confirmModal } from './modals.js';
import { changed, persist, state, ui } from './store.js';
import * as terminals from './terminals.js';
import { AVAIL_LABEL, chip, h, modKey, providerMark, timeAgo, toast } from './utils.js';

const run = (p, ok) => p.then(r => { if (ok) toast(ok); return r; }).catch(e => { toast(e.message, 'error'); });

export function renderWorkspaces(main) {
  const input = h('input', { placeholder: '/duong/dan/tuyet/doi/toi/repo', class: 'mono', spellcheck: 'false', style: 'flex:1;min-width:220px', 'aria-label': 'Đường dẫn workspace' });
  const add = () => input.value.trim() && run(api.request('workspace.create', { rootPath: input.value.trim() }), 'Đã thêm workspace').then(() => { input.value = ''; });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') add(); });
  main.replaceChildren(
    h('div', { class: 'view-head' }, h('div', {}, h('h1', { text: 'Workspaces' }), h('p', { text: 'Thư mục nguồn, thường là Git repository. Worktree được tạo trong <workspace>/.parallel-ai-console/worktrees.' }))),
    h('div', { class: 'toolbar' }, input, h('button', { class: 'button button-primary', type: 'button', onclick: add }, '＋ Thêm workspace')),
    h('div', { class: 'list' }, state.workspaces.map(w => {
      const sessions = state.sessions.filter(s => s.workspaceId === w.id);
      return h('article', { class: 'row-card' },
        h('div', { class: 'top' }, h('h3', { text: w.name }), chip(w.isGitRepository ? 'available' : 'unknown', w.isGitRepository ? `Git · ${w.defaultBranch ?? 'detached'}` : 'Không phải Git'),
          h('span', { style: 'flex:1' }), h('span', { class: 'pill', text: `${sessions.length} phiên · ${sessions.filter(s => s.worktreePath).length} worktree` })),
        h('p', { class: 'mono hint', text: w.rootPath }),
        h('div', { class: 'actions' },
          h('button', { class: 'button small button-secondary', type: 'button', onclick: () => { const name = prompt('Tên workspace', w.name); if (name?.trim()) run(api.request('workspace.update', { workspaceId: w.id, name: name.trim() })); } }, 'Đổi tên'),
          w.isGitRepository ? h('button', { class: 'button small button-secondary', type: 'button', onclick: async () => {
            if (await confirmModal({ title: 'Dọn metadata worktree cũ?', message: 'Chạy "git worktree prune": chỉ xóa metadata của worktree mà thư mục đã không còn. Không xóa file nào.', details: [['Repository', w.rootPath]], confirmLabel: 'Chạy prune' })) run(api.request('git.pruneWorktrees', { workspaceId: w.id }), 'Đã prune');
          } }, 'git worktree prune') : null,
          h('button', { class: 'button small button-danger', type: 'button', onclick: async () => {
            if (await confirmModal({ title: 'Gỡ workspace?', message: 'Chỉ gỡ khỏi dashboard; không xóa file.', details: [['Đường dẫn', w.rootPath]], confirmLabel: 'Gỡ', danger: true })) run(api.request('workspace.remove', { workspaceId: w.id }), 'Đã gỡ');
          } }, 'Gỡ')));
    })));
}

export function renderActivity(main) {
  main.replaceChildren(
    h('div', { class: 'view-head' }, h('div', {}, h('h1', { text: 'Hoạt động' }), h('p', { text: 'Sự kiện gần đây của máy chủ (giữ trong bộ nhớ, tối đa 200).' }))),
    state.activity.length ? h('table', { class: 'simple' }, h('tbody', {}, state.activity.map(a => h('tr', {}, h('td', { class: 'mono hint', style: 'white-space:nowrap', text: timeAgo(a.at) }), h('td', { text: a.text })))))
      : h('p', { class: 'hint', text: 'Chưa có hoạt động.' }));
}

export function renderSettings(main) {
  const set = (key, value) => { ui[key] = value; persist(key); applyTheme(); terminals.applyPrefs(); changed(); };
  main.replaceChildren(
    h('div', { class: 'view-head' }, h('div', {}, h('h1', { text: 'Cài đặt' }))),
    h('div', { class: 'list' },
      h('article', { class: 'row-card' }, h('h3', { text: 'Giao diện' }),
        h('div', { class: 'actions' },
          h('div', { class: 'seg', role: 'group', 'aria-label': 'Chủ đề' }, THEMES.map(([k, t]) => h('button', { type: 'button', class: ui.theme === k ? 'on' : '', 'aria-pressed': String(ui.theme === k), onclick: () => set('theme', k) }, t))),
          h('label', { class: 'check' }, 'Cỡ chữ terminal ', h('input', { type: 'number', min: 9, max: 22, value: String(ui.fontSize), style: 'width:70px', onchange: e => set('fontSize', Math.min(22, Math.max(9, Number(e.target.value) || 12))) })))),
      h('article', { class: 'row-card' }, h('h3', { text: 'Thông báo' }),
        h('p', { class: 'hint', text: 'Khi một phiên kết thúc hoặc lỗi, dashboard luôn hiện thông báo nhỏ và tô sáng thẻ. Bật thêm thông báo hệ thống để biết cả khi bạn đang ở cửa sổ khác.' }),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: ui.notify, onchange: async e => {
          if (!e.target.checked) { ui.notify = false; persist('notify'); return; }
          if (!('Notification' in window)) { toast('Trình duyệt này không hỗ trợ thông báo hệ thống.', 'error'); e.target.checked = false; return; }
          const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
          ui.notify = permission === 'granted';
          e.target.checked = ui.notify;
          persist('notify');
          if (!ui.notify) toast('Trình duyệt đã chặn thông báo. Cho phép trong cài đặt trang để bật.', 'error');
        } }), 'Thông báo hệ thống khi phiên kết thúc')),
      h('article', { class: 'row-card' }, h('div', { class: 'top' }, h('h3', { text: 'Provider & CLI' }), h('span', { style: 'flex:1' }), h('button', { class: 'button small button-secondary', type: 'button', onclick: () => run(api.request('provider.detect'), 'Đã dò lại') }, '↻ Dò lại')),
        h('table', { class: 'simple' }, h('thead', {}, h('tr', {}, ['Provider', 'CLI', 'Trạng thái', 'Cô lập đăng nhập'].map(x => h('th', { text: x })))),
          h('tbody', {}, state.providers.map(p => h('tr', {}, h('td', {}, providerMark(p.id), ' ', p.displayName), h('td', { class: 'mono', text: p.executable ?? p.executableName }),
            h('td', {}, chip(p.availability, AVAIL_LABEL[p.availability])), h('td', { text: p.isolationLabel })))))),
      h('article', { class: 'row-card' }, h('h3', { text: 'Phím tắt' }),
        h('table', { class: 'simple' }, h('tbody', {}, [
          [`${modKey}+K`, 'Bảng lệnh'], ['/', 'Tìm phiên trên Dashboard'], [`${modKey}+Alt+N`, 'Task mới (Ctrl+N bị trình duyệt giữ)'], [`${modKey}+Shift+Alt+N`, 'Kết nối mới'],
          [`${modKey}+Enter`, 'Gửi prompt trong hộp thoại đang mở'], [`${modKey}+Shift+Enter`, 'Phát lệnh đã duyệt'], ['Alt+1 … Alt+4', 'Đổi số cột'], ['Esc', 'Đóng hộp thoại / thoát toàn màn hình / đóng chi tiết'],
        ].map(([k, d]) => h('tr', {}, h('td', {}, h('span', { class: 'kbd', text: k })), h('td', { text: d })))))),
      h('article', { class: 'row-card' }, h('h3', { text: 'Dữ liệu' }),
        h('p', { class: 'hint', text: 'Metadata nằm trong state.json ở thư mục dữ liệu (PARALLEL_AI_DATA hoặc ~/.parallel-ai-console). Thông tin đăng nhập do CLI tự lưu trong thư mục cấu hình của từng kết nối; dashboard không đọc hay hiển thị nội dung các thư mục đó.' }))));
}

export const THEMES = [['auto', 'Theo hệ thống'], ['black', 'Đen'], ['slate', 'Slate'], ['light', 'Sáng']];
const darkQuery = matchMedia('(prefers-color-scheme: dark)');

export function applyTheme() {
  const theme = ui.theme === 'auto' ? (darkQuery.matches ? 'black' : 'light') : ui.theme;
  document.documentElement.dataset.theme = THEMES.some(([k]) => k === theme) ? theme : 'black';
}
darkQuery.addEventListener?.('change', () => { if (ui.theme === 'auto') { applyTheme(); terminals.applyPrefs(); } });

export function nextTheme() {
  const order = THEMES.map(([k]) => k);
  return order[(order.indexOf(ui.theme) + 1) % order.length];
}
