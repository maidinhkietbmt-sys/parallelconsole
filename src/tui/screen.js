// Cell-grid screen with line diffing: compose everything into cells, then only rewrite rows that changed.

const WIDE = [
  [0x1100, 0x115f], [0x2e80, 0x303e], [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf],
  [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe4f], [0xff00, 0xff60], [0xffe0, 0xffe6],
  [0x1f300, 0x1f64f], [0x1f900, 0x1f9ff], [0x20000, 0x3fffd],
];

/** Terminal column width of one code point (0 for combining marks, 2 for East Asian wide / emoji). */
export function charWidth(cp) {
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if ((cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || cp === 0xfe0f) return 0;
  for (const [a, b] of WIDE) if (cp >= a && cp <= b) return 2;
  return 1;
}

export function textWidth(text) {
  let w = 0;
  for (const ch of String(text).normalize('NFC')) w += charWidth(ch.codePointAt(0));
  return w;
}

/** Cut text to at most `max` columns, adding an ellipsis when something was cut. */
export function truncate(text, max) {
  text = String(text).normalize('NFC');
  if (textWidth(text) <= max) return text;
  let out = '';
  let w = 0;
  for (const ch of text) {
    const cw = charWidth(ch.codePointAt(0));
    if (w + cw > max - 1) break;
    out += ch;
    w += cw;
  }
  return `${out}…`;
}

export const padEnd = (text, width) => text + ' '.repeat(Math.max(0, width - textWidth(text)));

export class Screen {
  constructor(cols, rows) { this.resize(cols, rows); }

  resize(cols, rows) {
    this.cols = Math.max(1, cols);
    this.rows = Math.max(1, rows);
    this.previous = [];
    this.clear();
  }

  clear() {
    // Each cell: [chars, style]. chars '' marks the right half of a wide character.
    this.grid = Array.from({ length: this.rows }, () => Array.from({ length: this.cols }, () => [' ', '']));
  }

  set(x, y, chars, style = '', width = 1) {
    if (y < 0 || y >= this.rows || x < 0 || x >= this.cols) return;
    if (width === 2 && x + 1 >= this.cols) { this.grid[y][x] = [' ', style]; return; }
    this.grid[y][x] = [chars, style];
    if (width === 2) this.grid[y][x + 1] = ['', style];
  }

  /** Write text from (x, y), clipped to `max` columns. Returns the column after the text. */
  text(x, y, text, style = '', max = this.cols - x) {
    const end = x + max;
    for (const ch of String(text).normalize('NFC')) {
      const w = charWidth(ch.codePointAt(0));
      if (w === 0) continue;
      if (x + w > end) break;
      this.set(x, y, ch, style, w);
      x += w;
    }
    return x;
  }

  fill(x, y, w, h, chars = ' ', style = '') {
    for (let r = y; r < y + h; r++) for (let c = x; c < x + w; c++) this.set(c, r, chars, style);
  }

  box(x, y, w, h, style) {
    if (w < 2 || h < 2) return;
    this.set(x, y, '┌', style); this.set(x + w - 1, y, '┐', style);
    this.set(x, y + h - 1, '└', style); this.set(x + w - 1, y + h - 1, '┘', style);
    for (let c = x + 1; c < x + w - 1; c++) { this.set(c, y, '─', style); this.set(c, y + h - 1, '─', style); }
    for (let r = y + 1; r < y + h - 1; r++) { this.set(x, r, '│', style); this.set(x + w - 1, r, '│', style); }
  }

  serializeRow(y) {
    let out = '';
    let style = null;
    for (const [chars, s] of this.grid[y]) {
      if (chars === '') continue;
      if (s !== style) { out += `\x1b[0${s ? `;${s}` : ''}m`; style = s; }
      out += chars;
    }
    return `${out}\x1b[0m`;
  }

  /** Escape sequence that brings the real terminal up to date. `force` repaints every row. */
  flush(force = false) {
    let out = '';
    for (let y = 0; y < this.rows; y++) {
      const row = this.serializeRow(y);
      if (force || this.previous[y] !== row) { out += `\x1b[${y + 1};1H${row}`; this.previous[y] = row; }
    }
    return out;
  }
}

/**
 * Grid for `count` panes in a W×H area. Terminal cells are about twice as tall as wide,
 * so the score favours panes whose shape is closest to "wide enough to read code".
 */
export function layoutGrid(count, width, height, { minWidth = 34, minHeight = 7 } = {}) {
  if (count <= 0) return { rects: [], capacity: 0 };
  let best = null;
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    const w = Math.floor(width / cols);
    const h = Math.floor(height / rows);
    if (w < minWidth || h < minHeight) continue;
    const score = Math.min(w / 2.4, h) * Math.sqrt(Math.min(w, 120));
    if (!best || score > best.score) best = { cols, rows, score };
  }
  if (!best) {
    // Too many panes for this terminal: show as many as fit and page through the rest.
    const cols = Math.max(1, Math.floor(width / minWidth));
    const rows = Math.max(1, Math.floor(height / minHeight));
    const capacity = Math.max(1, Math.min(count, cols * rows));
    return { ...layoutGrid(capacity, width, height, { minWidth, minHeight: Math.min(minHeight, height) }), capacity };
  }
  const rects = [];
  for (let i = 0; i < count; i++) {
    const row = Math.floor(i / best.cols);
    const inRow = Math.min(best.cols, count - row * best.cols); // last row stretches across the width
    const col = i - row * best.cols;
    const x0 = Math.floor((col * width) / inRow);
    const x1 = Math.floor(((col + 1) * width) / inRow);
    const y0 = Math.floor((row * height) / best.rows);
    const y1 = Math.floor(((row + 1) * height) / best.rows);
    rects.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0, row, col });
  }
  return { rects, capacity: count, cols: best.cols, rows: best.rows };
}
