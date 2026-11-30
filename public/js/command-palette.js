import { closeModal, openModal } from './modals.js';
import { h } from './utils.js';

let provider = () => [];
export function setCommands(fn) { provider = fn; }

export function openPalette() {
  const input = h('input', { placeholder: 'Gõ lệnh…', 'aria-label': 'Tìm lệnh', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'palette-list', autofocus: true });
  const list = h('ul', { id: 'palette-list', role: 'listbox' });
  let items = [];
  let index = 0;
  const draw = () => {
    const q = input.value.toLowerCase().trim();
    items = provider().filter(c => !q || c.label.toLowerCase().includes(q) || c.group?.toLowerCase().includes(q)).slice(0, 60);
    index = Math.min(index, Math.max(0, items.length - 1));
    list.replaceChildren(...items.map((c, i) => h('li', {
      role: 'option', 'aria-selected': String(i === index), id: `pal-${i}`,
      onmousedown: e => { e.preventDefault(); exec(c); },
    }, h('span', { text: c.label }), h('span', { class: 'hint', text: c.hint || c.group || '' }))));
    input.setAttribute('aria-activedescendant', items.length ? `pal-${index}` : '');
    list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  };
  const exec = c => { closeModal(); setTimeout(() => c.run(), 0); };
  input.addEventListener('input', () => { index = 0; draw(); });
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); index = Math.min(items.length - 1, index + 1); draw(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); index = Math.max(0, index - 1); draw(); }
    else if (e.key === 'Enter' && items[index]) { e.preventDefault(); exec(items[index]); }
  });
  openModal({ title: null, body: h('div', { class: 'palette' }, input, list) });
  draw();
}
