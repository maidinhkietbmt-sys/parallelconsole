const $ = selector => document.querySelector(selector);
const grid = $('#grid');
const profileList = $('#profile-list');
const editor = $('#editor');
const form = $('#profile-form');
const formError = $('#form-error');
const cards = new Map();
const requests = new Map();
let profiles = [];
let socket;
let editId;
let noticeTimer;

const statuses = new Map([
  ['idle', 'Sẵn sàng'],
  ['running', 'Đang chạy'],
  ['stopping', 'Đang dừng'],
  ['stopped', 'Đã dừng'],
  ['exited', 'Hoàn tất'],
  ['failed', 'Có lỗi'],
]);
const activeLabels = new Map([
  ['login', 'Đăng nhập'],
  ['device', 'Đăng nhập'],
  ['status', 'Đang kiểm tra'],
  ['logout', 'Đang đăng xuất'],
]);
const active = profile => ['running', 'stopping'].includes(profile.state);
const connected = () => socket?.readyState === WebSocket.OPEN;

function notice(message) {
  const element = $('#notice');
  element.textContent = message;
  element.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { element.hidden = true; }, 7000);
}

function send(message) {
  if (connected()) socket.send(JSON.stringify(message));
}

function command(message) {
  if (!connected()) return Promise.reject(new Error('Dashboard đang mất kết nối.'));
  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    requests.set(requestId, { resolve, reject });
    send({ ...message, requestId });
  });
}

function syncSize(card) {
  card.fit.fit();
  const { id, runId } = card.profile;
  if (active(card.profile)) {
    send({ type: 'resize', profileId: id, runId, cols: card.term.cols, rows: card.term.rows });
  }
}

function focusCard(card) {
  card.element.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  if (card.profile.runId) card.term.focus();
  else card.element.querySelector('.run').focus({ preventScroll: true });
}

async function start(card, action) {
  card.fit.fit();
  await command({
    type: 'start', profileId: card.profile.id, action,
    cols: card.term.cols, rows: card.term.rows,
  });
  focusCard(card);
}

function makeCard(profile) {
  const element = $('#card-template').content.firstElementChild.cloneNode(true);
  const get = selector => element.querySelector(selector);
  const term = new Terminal({
    cursorBlink: true,
    fontFamily: '"Cascadia Mono", Consolas, monospace',
    fontSize: 12,
    scrollback: 1200,
    theme: {
      background: '#0e120f',
      foreground: '#dce8dc',
      cursor: '#c5f378',
      selectionBackground: '#42563c',
    },
  });
  const fit = new FitAddon.FitAddon();
  const card = { element, term, fit, profile, runId: null, replaying: false };
  grid.append(element);
  term.loadAddon(fit);
  term.open(get('.terminal'));
  term.onData(data => {
    if (card.replaying || card.profile.state !== 'running') return;
    // Keep pasted text below the WebSocket frame size cap, including JSON escapes.
    const characters = [...data];
    for (let offset = 0; offset < characters.length; offset += 4096) {
      send({
        type: 'input', profileId: card.profile.id, runId: card.profile.runId,
        data: characters.slice(offset, offset + 4096).join(''),
      });
    }
  });
  card.observer = new ResizeObserver(() => syncSize(card));
  card.observer.observe(get('.terminal'));

  get('.run').onclick = () => start(card, 'run').catch(error => notice(error.message));
  get('.login').onclick = () => start(card, 'login').catch(error => notice(error.message));
  get('.stop').onclick = () => command({ type: 'stop', profileId: card.profile.id }).catch(error => notice(error.message));
  get('.expand').onclick = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await element.requestFullscreen();
      focusCard(card);
    } catch {
      notice('Trình duyệt không thể mở toàn màn hình.');
    }
  };

  const menu = get('.menu');
  menu.onclick = event => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    menu.open = false;
    const { id, kind, name } = card.profile;
    const { action } = button.dataset;
    if (action === 'edit') {
      openEditor(card.profile);
    } else if (action === 'remove') {
      const question = kind === 'demo'
        ? `Gỡ hồ sơ “${name}”?`
        : `Gỡ “${name}” khỏi dashboard? Nếu muốn đăng xuất tài khoản, hãy chọn Đăng xuất trước. Dữ liệu Codex vẫn nằm trên máy.`;
      if (confirm(question)) command({ type: 'remove', profileId: id }).catch(error => notice(error.message));
    } else {
      start(card, action).catch(error => notice(error.message));
    }
  };
  return card;
}

function updateCard(card, profile) {
  const { element, term } = card;
  const get = selector => element.querySelector(selector);
  card.profile = profile;
  if (profile.runId !== card.runId) {
    term.write('\x1bc');
    card.runId = profile.runId;
  }
  term.options.disableStdin = !connected() || profile.state !== 'running';

  const demo = profile.kind === 'demo';
  get('h2').textContent = profile.name;
  get('.directory').textContent = demo ? 'Môi trường thử nghiệm' : profile.cwd;
  get('.directory').title = demo ? '' : profile.cwd;
  get('.provider').textContent = demo ? 'Demo' : 'OpenAI · Codex';

  const badge = get('.badge');
  badge.className = `badge ${profile.state}`;
  const actionLabel = profile.state === 'running' ? activeLabels.get(profile.action) : null;
  get('.badge span').textContent = actionLabel || statuses.get(profile.state);
  badge.title = profile.exitCode === null ? '' : `Mã thoát ${profile.exitCode}`;

  const overlay = get('.terminal-empty');
  overlay.hidden = Boolean(profile.runId);
  overlay.querySelector('p').textContent = demo ? 'Mở demo để thử nhập lệnh.' : 'Đăng nhập hoặc mở Codex.';
  get('.run').textContent = demo ? 'Mở demo' : 'Mở Codex';
  get('.run').hidden = active(profile);
  get('.login').hidden = demo || active(profile);
  get('.stop').hidden = !active(profile);
  get('.stop').disabled = !connected() || profile.state === 'stopping';
  get('.stop').textContent = profile.state === 'stopping' ? 'Đang dừng…' : 'Dừng';
  for (const button of element.querySelectorAll('.run, .login, .menu-items button')) {
    button.disabled = !connected() || active(profile);
    if (button.dataset.action && button.dataset.action !== 'remove') button.hidden = demo;
  }
}

function draw() {
  const ids = new Set(profiles.map(profile => profile.id));
  for (const [id, card] of cards) {
    if (ids.has(id)) continue;
    card.observer.disconnect();
    card.term.dispose();
    card.element.remove();
    cards.delete(id);
  }

  const links = [];
  for (const profile of profiles) {
    const card = cards.get(profile.id) || makeCard(profile);
    cards.set(profile.id, card);
    updateCard(card, profile);
    const link = document.createElement('button');
    link.className = `profile-link ${profile.state}`;
    link.type = 'button';
    const name = document.createElement('span');
    name.textContent = profile.name;
    link.append(document.createElement('i'), name);
    link.onclick = () => focusCard(card);
    links.push(link);
  }
  profileList.replaceChildren(...links);

  const online = connected();
  const running = profiles.filter(active).length;
  $('#summary').textContent = `${profiles.length} hồ sơ · ${running} phiên hoạt động`;
  $('#empty').hidden = profiles.length > 0;
  $('#demo').hidden = profiles.some(profile => profile.kind === 'demo');
  for (const button of [$('#demo'), $('#add'), $('#sidebar-add')]) button.disabled = !online;
  const status = $('#connection');
  status.classList.toggle('online', online);
  status.replaceChildren(document.createElement('i'), online ? 'Đã kết nối' : 'Đang kết nối lại');
}

function connect() {
  socket = new WebSocket(`ws://${window.location.host}/terminal`);
  socket.onopen = () => {
    for (const card of cards.values()) card.runId = null;
    draw();
  };
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.type === 'state') {
      profiles = message.profiles;
      draw();
      return;
    }
    if (message.type === 'output') {
      const card = cards.get(message.profileId);
      if (card?.runId === message.runId && message.data) {
        if (message.replay) card.replaying = true;
        card.term.write(message.data, () => {
          if (message.replay) card.replaying = false;
        });
      }
      return;
    }
    const request = requests.get(message.requestId);
    requests.delete(message.requestId);
    if (message.type === 'ack') request?.resolve();
    if (message.type === 'error') {
      if (request) request.reject(new Error(message.message));
      else notice(message.message);
    }
  };
  socket.onclose = () => {
    for (const request of requests.values()) request.reject(new Error('Đã mất kết nối. Kiểm tra trạng thái trước khi thử lại.'));
    requests.clear();
    draw();
    setTimeout(connect, 1300);
  };
}

function openEditor(profile) {
  editId = profile?.id;
  $('#editor-title').textContent = profile ? 'Chỉnh sửa hồ sơ' : 'Thêm hồ sơ Codex';
  form.elements.name.value = profile?.name ?? '';
  form.elements.cwd.value = profile?.cwd ?? '';
  formError.hidden = true;
  editor.showModal();
}

form.onsubmit = async event => {
  event.preventDefault();
  const button = form.querySelector('[type="submit"]');
  button.disabled = true;
  formError.hidden = true;
  try {
    await command({
      type: editId ? 'update' : 'create', profileId: editId,
      name: form.elements.name.value, cwd: form.elements.cwd.value.trim(),
    });
    editor.close();
  } catch (error) {
    formError.textContent = error.message;
    formError.hidden = false;
  } finally {
    button.disabled = false;
  }
};
$('#add').onclick = () => openEditor();
$('#sidebar-add').onclick = () => openEditor();
$('#cancel-editor').onclick = () => editor.close();
$('#close-editor').onclick = () => editor.close();
$('#demo').onclick = async event => {
  event.currentTarget.disabled = true;
  try {
    await command({ type: 'createDemos' });
  } catch (error) {
    notice(error.message);
    draw();
  }
};

draw();
connect();
