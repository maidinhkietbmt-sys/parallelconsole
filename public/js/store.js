// Client-side state mirror + UI preferences.
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(`pac2.${k}`)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(`pac2.${k}`, JSON.stringify(v)); } catch { /* storage unavailable */ } };

export const state = {
  providers: [], connections: [], workspaces: [], tasks: [], sessions: [], notes: [], activity: [],
  connectionTerminals: new Map(),
};

export const ui = {
  view: 'dashboard',
  inspector: null, // { sessionId, tab }
  selected: new Set(),
  collapsed: new Set(load('collapsed', [])),
  filters: { q: '', ...load('filters', { provider: '', task: '', state: '', workspace: '' }) },
  notify: load('notify', false), // desktop notification when a session finishes
  cols: load('cols', 2),
  tall: load('tall', false),
  theme: load('theme', 'black'),
  fontSize: load('fontSize', 12),
  showArchived: false,
  sidebarCollapsed: load('sidebarCollapsed', false),
};

export function persist(key) { save(key, key === 'collapsed' ? [...ui.collapsed] : ui[key]); }

const subscribers = new Set();
let scheduled = false;
export function subscribe(fn) { subscribers.add(fn); }
export function changed() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => { scheduled = false; for (const fn of subscribers) fn(); });
}

export const byId = (list, id) => state[list].find(x => x.id === id) ?? null;
export function upsert(list, record) {
  const i = state[list].findIndex(x => x.id === record.id);
  if (i === -1) state[list].push(record); else state[list][i] = record;
}
export const providerOf = connectionId => byId('connections', connectionId)?.provider ?? 'demo';
