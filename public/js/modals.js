import { $, h } from './utils.js';

// One shared <dialog>. showModal() gives focus trapping and Escape handling natively.
const dialog = () => $('#modal');
let onCloseHandler = null;

export function openModal({ title, body, footer = [], wide = false, className = '', onClose } = {}) {
  const d = dialog();
  if (d.open) d.close();
  onCloseHandler = onClose ?? null;
  d.style.width = wide ? 'min(900px, calc(100% - 24px))' : '';
  const content = title === null
    ? h('div', { class: `dlg ${className}` }, body)
    : h('div', { class: `dlg ${className}` },
      h('div', { class: 'dlg-head' }, h('h2', { id: 'dlg-title', text: title }),
        h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Đóng', onclick: () => closeModal() }, '×')),
      h('div', { class: 'dlg-body' }, body),
      footer.length ? h('div', { class: 'dlg-foot' }, footer) : null);
  d.replaceChildren(content);
  d.setAttribute('aria-labelledby', 'dlg-title');
  d.showModal();
  const first = d.querySelector('[autofocus], input, select, textarea, button:not(.icon-button)');
  first?.focus();
  return d;
}

export function closeModal() {
  const d = dialog();
  if (d.open) d.close();
}

export function isOpen() { return dialog().open; }

export function initModals() {
  dialog().addEventListener('close', () => {
    const fn = onCloseHandler;
    onCloseHandler = null;
    fn?.();
  });
  // Click on backdrop closes.
  dialog().addEventListener('click', event => { if (event.target === dialog()) closeModal(); });
}

export function confirmModal({ title, message, details = [], confirmLabel = 'Xác nhận', danger = false }) {
  return new Promise(resolve => {
    let result = false;
    openModal({
      title,
      body: [h('p', { text: message }), details.length ? h('dl', { class: 'kv' }, details.flatMap(([k, v]) => [h('dt', { text: k }), h('dd', { class: 'mono', text: v })])) : null],
      footer: [
        h('button', { class: 'button button-secondary', type: 'button', onclick: () => closeModal() }, 'Hủy'),
        h('button', { class: `button ${danger ? 'button-danger' : 'button-primary'}`, type: 'button', onclick: () => { result = true; closeModal(); } }, confirmLabel),
      ],
      onClose: () => resolve(result),
    });
  });
}
