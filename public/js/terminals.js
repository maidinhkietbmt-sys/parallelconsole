import { api } from './api.js';
import { state, ui } from './store.js';
import { h } from './utils.js';

// One xterm per session / connection terminal; the host element is moved between renders, never recreated.
const terms = new Map(); // key -> { term, fit, host, runId, replaying, kind, id }

const theme = () => ({
  background: getComputedStyle(document.documentElement).getPropertyValue('--terminal').trim() || '#000',
  foreground: '#e6e6e6', cursor: '#4da3ff', selectionBackground: '#33415588',
});

function create(key, kind, id) {
  const host = h('div', { class: 'term-host' });
  const term = new Terminal({
    cursorBlink: true, fontFamily: 'ui-monospace, "JetBrains Mono", "Cascadia Mono", Consolas, monospace',
    fontSize: ui.fontSize, scrollback: 3000, theme: theme(), allowProposedApi: false,
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  const entry = { term, fit, host, runId: null, replaying: false, kind, id, opened: false };
  term.onData(data => {
    if (entry.replaying || !entry.runId || !entry.live) return;
    const chars = [...data];
    for (let i = 0; i < chars.length; i += 4096) {
      const chunk = chars.slice(i, i + 4096).join('');
      if (kind === 'session') api.send('session.input', { sessionId: id, runId: entry.runId, data: chunk });
      else api.send('connection.terminalInput', { connectionId: id, runId: entry.runId, data: chunk });
    }
  });
  entry.observer = new ResizeObserver(() => resize(entry));
  entry.observer.observe(host);
  terms.set(key, entry);
  return entry;
}

function resize(entry) {
  if (!entry.opened || !entry.host.isConnected || entry.host.clientWidth < 20) return;
  try { entry.fit.fit(); } catch { return; }
  if (!entry.runId) return;
  const { cols, rows } = entry.term;
  if (entry.kind === 'session') api.send('session.resize', { sessionId: entry.id, runId: entry.runId, cols, rows });
  else api.send('connection.terminalResize', { connectionId: entry.id, runId: entry.runId, cols, rows });
}

export function get(kind, id) {
  const key = `${kind}:${id}`;
  return terms.get(key) ?? create(key, kind, id);
}

/** Attach a terminal host into a container (after it is in the DOM). */
export function mount(kind, id, container) {
  const entry = get(kind, id);
  if (entry.host.parentElement !== container) container.replaceChildren(entry.host);
  if (!entry.opened) { entry.term.open(entry.host); entry.opened = true; }
  requestAnimationFrame(() => resize(entry));
  return entry;
}

export function sizeHint() {
  // Reasonable initial size before the card is measured.
  return { cols: 100, rows: 28 };
}

/** A new run clears the screen; a finished run keeps its last output visible (input disabled). */
export function setRun(kind, id, runId, live = Boolean(runId)) {
  const entry = get(kind, id);
  if (runId && entry.runId !== runId) {
    entry.term.reset();
    entry.runId = runId;
  }
  entry.live = live;
  entry.term.options.disableStdin = !live;
}

export function write(kind, id, runId, data, replay = false) {
  const entry = get(kind, id);
  if (runId && entry.runId !== runId) setRun(kind, id, runId);
  if (replay) {
    entry.term.reset();
    entry.replaying = true;
    entry.term.write(data, () => { entry.replaying = false; });
  } else entry.term.write(data);
}

export function has(kind, id) { return terms.has(`${kind}:${id}`); }

export function focus(kind, id) { terms.get(`${kind}:${id}`)?.term.focus(); }
export function clear(kind, id) { terms.get(`${kind}:${id}`)?.term.clear(); }
export function text(kind, id) {
  const entry = terms.get(`${kind}:${id}`);
  if (!entry) return '';
  const buf = entry.term.buffer.active;
  const lines = [];
  for (let i = 0; i < buf.length; i++) lines.push(buf.getLine(i)?.translateToString(true) ?? '');
  return lines.join('\n').replace(/\s+$/, '') + '\n';
}

export function dispose(kind, id) {
  const key = `${kind}:${id}`;
  const entry = terms.get(key);
  if (!entry) return;
  entry.observer.disconnect();
  entry.term.dispose();
  entry.host.remove();
  terms.delete(key);
}

export function prune() {
  const sessions = new Set(state.sessions.map(s => s.id));
  const connections = new Set(state.connections.map(c => c.id));
  for (const entry of [...terms.values()]) {
    if (entry.kind === 'session' && !sessions.has(entry.id)) dispose('session', entry.id);
    if (entry.kind === 'connection' && !connections.has(entry.id)) dispose('connection', entry.id);
  }
}

export function applyPrefs() {
  for (const entry of terms.values()) {
    entry.term.options.fontSize = ui.fontSize;
    entry.term.options.theme = theme();
    resize(entry);
  }
}

export function refit() { for (const entry of terms.values()) resize(entry); }
