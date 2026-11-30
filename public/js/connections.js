import { api } from './api.js';
import { closeModal, confirmModal, openModal } from './modals.js';
import { state } from './store.js';
import * as terminals from './terminals.js';
import { AUTH_LABEL, AVAIL_LABEL, chip, h, providerMark, timeAgo, toast } from './utils.js';

const run = (p, ok) => p.then(r => { if (ok) toast(ok); return r; }).catch(e => { toast(e.message, 'error'); });

export function openLogin(connectionId, mode = 'browser') {
  const { cols, rows } = terminals.sizeHint();
  return run(api.request('connection.login', { connectionId, mode, cols, rows }).then(() => {
    window.dispatchEvent(new CustomEvent('pac:navigate', { detail: { view: 'connections', focus: connectionId } }));
  }));
}

function connectionCard(c) {
  const provider = state.providers.find(p => p.id === c.provider);
  const caps = c.capabilities || {};
  const term = c.terminal;
  const termSlot = h('div', { class: 'conn-term' });
  const card = h('article', { class: 'row-card', id: `conn-${c.id}`, 'aria-label': c.name },
    h('div', { class: 'top' },
      providerMark(c.provider),
      h('h3', { text: c.name }),
      c.accountLabel ? h('span', { class: 'chip', text: c.accountLabel }) : null,
      chip(c.authState, AUTH_LABEL[c.authState] ?? c.authState),
      chip(c.availability, AVAIL_LABEL[c.availability] ?? c.availability),
      chip(c.isolation === 'experimental' ? 'experimental' : 'unknown', c.isolationLabel),
      h('span', { style: 'flex:1' }),
      h('span', { class: 'pill', text: `${c.activeSessions} phiên chạy` })),
    h('dl', { class: 'kv' },
      h('dt', { text: 'Provider' }), h('dd', { text: provider?.displayName ?? c.provider }),
      h('dt', { text: 'Kiểm tra lần cuối' }), h('dd', { text: timeAgo(c.lastCheckedAt) + (c.authDetail ? ` · ${c.authDetail}` : '') }),
      c.configDir ? h('dt', { text: 'Thư mục cấu hình' }) : null, c.configDir ? h('dd', { class: 'mono', text: c.configDir }) : null,
      h('dt', { text: 'CLI' }), h('dd', { class: 'mono', text: c.options?.executableOverride || provider?.executable || `${provider?.executableName} (không tìm thấy trên PATH)` }),
      (c.options?.defaultModel || c.options?.defaultMode || c.options?.defaultEffort) ? h('dt', { text: 'Mặc định' }) : null,
      (c.options?.defaultModel || c.options?.defaultMode || c.options?.defaultEffort) ? h('dd', { text: [c.options.defaultModel, c.options.defaultMode, c.options.defaultEffort].filter(Boolean).join(' · ') }) : null),
    c.authNote ? h('div', { class: 'note-box', text: c.authNote }) : null,
    h('div', { class: 'actions' },
      caps.login ? h('button', { class: 'button small button-primary', type: 'button', disabled: term?.state === 'running' || !c.enabled, onclick: () => openLogin(c.id) }, 'Đăng nhập') : null,
      caps.deviceLogin ? h('button', { class: 'button small button-secondary', type: 'button', disabled: term?.state === 'running' || !c.enabled, onclick: () => openLogin(c.id, 'device') }, 'Đăng nhập bằng mã') : null,
      h('button', { class: 'button small button-secondary', type: 'button', disabled: c.authState === 'checking' || !c.enabled, onclick: () => run(api.request('connection.check', { connectionId: c.id }).then(r => toast(`${c.name}: ${AUTH_LABEL[r.authState] ?? r.authState}`))) }, 'Kiểm tra trạng thái'),
      caps.logout ? h('button', { class: 'button small button-secondary', type: 'button', disabled: term?.state === 'running' || !c.enabled, onclick: () => run(api.request('connection.logout', { connectionId: c.id })) }, 'Đăng xuất') : null,
      h('button', { class: 'button small button-secondary', type: 'button', onclick: () => openConnectionModal(c) }, 'Sửa'),
      h('button', { class: 'button small button-secondary', type: 'button', onclick: () => run(api.request('connection.update', { connectionId: c.id, pinned: !c.pinned })) }, c.pinned ? 'Bỏ ghim' : 'Ghim'),
      h('button', { class: 'button small button-secondary', type: 'button', onclick: () => run(api.request('connection.update', { connectionId: c.id, enabled: !c.enabled })) }, c.enabled ? 'Tắt' : 'Bật'),
      h('button', { class: 'button small button-danger', type: 'button', onclick: async () => {
        if (await confirmModal({ title: 'Gỡ kết nối?', message: 'Chỉ gỡ metadata khỏi dashboard. Thư mục cấu hình (và thông tin đăng nhập trong đó) vẫn nằm trên đĩa. Muốn kết thúc đăng nhập, hãy Đăng xuất trước.', details: c.configDir ? [['Thư mục', c.configDir]] : [], confirmLabel: 'Gỡ', danger: true })) run(api.request('connection.remove', { connectionId: c.id }), 'Đã gỡ kết nối');
      } }, 'Gỡ')),
    term || terminals.has('connection', c.id) ? h('div', { class: 'field' },
      h('div', { class: 'top' }, h('b', { text: `Terminal ${term?.action === 'logout' ? 'đăng xuất' : 'đăng nhập'}` }),
        chip(term?.state ?? 'exited', term?.state === 'running' ? 'Đang chạy' : `Đã đóng${term?.exitCode !== null && term?.exitCode !== undefined ? ` · mã ${term.exitCode}` : ''}`),
        term?.state === 'running' ? h('button', { class: 'button small button-secondary', type: 'button', onclick: () => run(api.request('connection.terminalStop', { connectionId: c.id })) }, 'Đóng terminal') : null),
      h('p', { class: 'hint', text: 'Làm theo hướng dẫn của CLI chính thức. Đăng nhập trong trình duyệt do provider kiểm soát; dashboard không đọc mật khẩu hay token.' }),
      termSlot) : null);
  card._mount = () => {
    if (term || terminals.has('connection', c.id)) {
      terminals.setRun('connection', c.id, term?.runId ?? null, term?.state === 'running');
      terminals.mount('connection', c.id, termSlot);
    }
  };
  return card;
}

export function renderConnections(main, focusId) {
  const head = h('div', { class: 'view-head' },
    h('div', {}, h('h1', { text: 'Kết nối' }), h('p', { text: 'Mỗi kết nối là một ngữ cảnh đăng nhập chính thức của một CLI. Một kết nối có thể chạy nhiều phiên.' })),
    h('div', { class: 'actions' },
      h('button', { class: 'button button-secondary', type: 'button', onclick: () => run(api.request('provider.detect'), 'Đã dò lại CLI') }, '↻ Dò lại CLI'),
      h('button', { class: 'button button-primary', type: 'button', onclick: () => openConnectionModal() }, '＋ Kết nối mới')));
  const cards = state.connections.map(connectionCard);
  main.replaceChildren(head, cards.length ? h('div', { class: 'list' }, cards)
    : h('section', { class: 'empty' }, h('h2', { text: 'Chưa có kết nối' }), h('p', { text: 'Thêm Codex, Claude Code, Antigravity hoặc Demo.' }),
      h('button', { class: 'button button-primary', type: 'button', onclick: () => openConnectionModal() }, '＋ Kết nối mới')));
  for (const card of cards) card._mount();
  if (focusId) document.getElementById(`conn-${focusId}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

/** 4-step wizard: provider → details → detection → save. Never asks for tokens or passwords. */
export function openConnectionModal(existing = null) {
  let step = existing ? 2 : 1;
  let providerId = existing?.provider ?? null;
  const v = {
    name: existing?.name ?? '', accountLabel: existing?.accountLabel ?? '',
    executableOverride: existing?.options?.executableOverride ?? '', defaultModel: existing?.options?.defaultModel ?? '',
    defaultMode: existing?.options?.defaultMode ?? '', defaultEffort: existing?.options?.defaultEffort ?? '',
  };
  const err = h('p', { class: 'form-error', hidden: true });
  const body = h('div', { style: 'display:grid;gap:14px' });
  const foot = h('div', { style: 'display:contents' });

  const provider = () => state.providers.find(p => p.id === providerId);
  const input = (key, label, attrs = {}) => h('label', { class: 'field' }, h('span', { text: label }),
    h('input', { value: v[key], oninput: e => { v[key] = e.target.value; }, ...attrs }));
  const choice = (key, label, values) => h('label', { class: 'field' }, h('span', { text: label }),
    h('select', { onchange: e => { v[key] = e.target.value; } }, h('option', { value: '', text: 'Mặc định của CLI' }), values.map(x => h('option', { value: x, text: x, selected: v[key] === x }))));

  function draw() {
    const p = provider();
    const steps = h('div', { class: 'steps', 'aria-label': `Bước ${step}/4` }, ['Provider', 'Thông tin', 'Kiểm tra', 'Lưu'].map((t, i) => h('span', { class: i + 1 === step ? 'on' : '', text: `${i + 1}. ${t}` })));
    let content;
    if (step === 1) {
      content = h('div', { class: 'provider-pick', role: 'radiogroup', 'aria-label': 'Chọn provider' }, state.providers.map(pr => h('button', {
        type: 'button', role: 'radio', 'aria-checked': String(pr.id === providerId), class: pr.id === providerId ? 'on' : '',
        onclick: () => { providerId = pr.id; if (!v.name) v.name = `${pr.displayName} ${state.connections.filter(c => c.provider === pr.id).length + 1}`; draw(); },
      }, h('span', { style: 'display:flex;gap:8px;align-items:center' }, providerMark(pr.id), h('b', { text: pr.displayName })),
      h('small', { text: AVAIL_LABEL[pr.availability] ?? pr.availability }),
      h('small', { text: pr.isolationLabel }))));
    } else if (step === 2) {
      const opts = p?.options ?? {};
      content = h('div', { style: 'display:grid;gap:12px' },
        h('div', { class: 'two' }, input('name', 'Tên kết nối', { maxlength: 48, required: true, placeholder: 'Codex cá nhân', autofocus: true }), input('accountLabel', 'Nhãn tài khoản (tùy chọn)', { maxlength: 64, placeholder: 'ChatGPT Plus / Claude Max…' })),
        p?.id !== 'demo' ? input('executableOverride', 'Đường dẫn CLI (tùy chọn, tuyệt đối)', { maxlength: 4096, placeholder: p?.executable || `/duong/dan/toi/${p?.executableName}`, spellcheck: 'false', class: 'mono' }) : null,
        opts.model ? input('defaultModel', 'Model mặc định (tùy chọn)', { maxlength: 80, placeholder: 'để trống = mặc định của CLI' }) : null,
        h('div', { class: 'two' }, Array.isArray(opts.mode) ? choice('defaultMode', 'Chế độ mặc định', opts.mode) : null, Array.isArray(opts.effort) ? choice('defaultEffort', 'Mức suy luận mặc định', opts.effort) : null),
        !opts.model && !opts.mode && !opts.effort && p?.id !== 'demo' ? h('p', { class: 'hint', text: 'Provider này chưa có tùy chọn khởi chạy đã được xác minh, nên dashboard không truyền cờ nào.' }) : null);
    } else if (step === 3) {
      content = h('div', { style: 'display:grid;gap:12px' },
        h('dl', { class: 'kv' },
          h('dt', { text: 'Dò CLI' }), h('dd', {}, chip(p.availability, AVAIL_LABEL[p.availability]), ' ', h('span', { class: 'mono', text: v.executableOverride || p.executable || p.executableName })),
          h('dt', { text: 'Thư mục do app quản lý' }), h('dd', { class: 'mono', text: p.id === 'demo' ? 'Không cần' : '<thư mục dữ liệu>/connections/<id>' }),
          h('dt', { text: 'Mức cô lập' }), h('dd', {}, chip(p.isolation === 'experimental' ? 'experimental' : 'unknown', p.isolationLabel))),
        h('div', { class: 'note-box', text: p.authNote }),
        p.availability !== 'available' && !v.executableOverride ? h('p', { class: 'form-error', text: `Không tìm thấy "${p.executableName}". Bạn vẫn có thể lưu, nhưng cần cài CLI hoặc điền đường dẫn trước khi chạy.` }) : null);
    } else {
      content = h('div', { style: 'display:grid;gap:8px' },
        h('p', { text: `Sẵn sàng ${existing ? 'cập nhật' : 'tạo'} kết nối “${v.name}” (${p.displayName}).` }),
        p.capabilities.login && !existing ? h('p', { class: 'hint', text: '“Lưu và đăng nhập” mở terminal chạy lệnh đăng nhập chính thức của CLI.' }) : null);
    }
    body.replaceChildren(steps, content, err);

    const back = step > (existing ? 2 : 1) ? h('button', { class: 'button button-secondary', type: 'button', onclick: () => { step -= 1; draw(); } }, '← Quay lại') : null;
    const cancel = h('button', { class: 'button button-secondary', type: 'button', onclick: () => closeModal() }, 'Hủy');
    const next = step < 4 ? h('button', { class: 'button button-primary', type: 'button', disabled: step === 1 && !providerId, onclick: () => {
      if (step === 2 && !v.name.trim()) { showError('Nhập tên kết nối.'); return; }
      if (step === 2 && v.executableOverride && !/^([A-Za-z]:[\\/]|\/)/.test(v.executableOverride)) { showError('Đường dẫn CLI phải là đường dẫn tuyệt đối.'); return; }
      err.hidden = true; step += 1; draw();
    } }, 'Tiếp →') : null;
    const save = withLogin => h('button', { class: `button ${withLogin ? 'button-primary' : 'button-secondary'}`, type: 'button', onclick: () => submit(withLogin) }, withLogin ? 'Lưu và đăng nhập' : 'Lưu kết nối');
    foot.replaceChildren(back, cancel, next, step === 4 ? save(false) : null, step === 4 && !existing && p?.capabilities?.login ? save(true) : null);
  }
  function showError(message) { err.textContent = message; err.hidden = false; }
  async function submit(withLogin) {
    const payload = {
      name: v.name.trim(), accountLabel: v.accountLabel.trim(),
      executableOverride: v.executableOverride.trim() || null, defaultModel: v.defaultModel.trim() || null,
      defaultMode: v.defaultMode || null, defaultEffort: v.defaultEffort || null,
    };
    try {
      if (existing) {
        await api.request('connection.update', { connectionId: existing.id, ...payload });
        toast('Đã lưu kết nối');
        closeModal();
      } else {
        const { connectionId } = await api.request('connection.create', { provider: providerId, ...payload });
        closeModal();
        toast('Đã tạo kết nối');
        if (withLogin) await openLogin(connectionId);
        else window.dispatchEvent(new CustomEvent('pac:navigate', { detail: { view: 'connections', focus: connectionId } }));
      }
    } catch (e) { showError(e.message); }
  }
  openModal({ title: existing ? 'Sửa kết nối' : 'Kết nối mới', body, footer: [foot], wide: true });
  draw();
}

export function renderPinned(container, onClick) {
  const list = state.connections.filter(c => c.pinned);
  container.replaceChildren(...(list.length ? list.map(c => h('button', { type: 'button', onclick: () => onClick(c.id), title: c.name },
    providerMark(c.provider), h('span', { style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap', text: c.name }),
    h('span', { class: 'pill', text: String(c.activeSessions) }),
    h('span', { class: 'sub', text: AUTH_LABEL[c.authState] ?? c.authState }))) : [h('p', { class: 'hint', style: 'padding:0 10px', text: 'Ghim kết nối trong trang Kết nối.' })]));
}

