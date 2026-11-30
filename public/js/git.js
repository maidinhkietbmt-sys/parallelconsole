import { h } from './utils.js';

/** Render a unified diff as classed text lines (never HTML). */
export function renderDiff(text) {
  const lines = text.split('\n').slice(0, 5000);
  return h('div', { class: 'diff', role: 'region', 'aria-label': 'Diff' }, lines.map(line => {
    let cls = '';
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') || line.startsWith('index ')) cls = 'meta';
    else if (line.startsWith('+')) cls = 'add';
    else if (line.startsWith('-')) cls = 'del';
    else if (line.startsWith('@@')) cls = 'hunk';
    return h('div', { class: cls, text: line || ' ' });
  }));
}

export const STATUS_LABEL = { M: 'Sửa', A: 'Thêm', D: 'Xóa', R: 'Đổi tên', C: 'Chép', '??': 'Mới', U: 'Xung đột' };
