import xtermHeadless from '@xterm/headless';

const { Terminal } = xtermHeadless;

/** SGR parameters for one xterm buffer cell ('' = default style). */
export function cellStyle(cell) {
  const p = [];
  if (cell.isBold()) p.push(1);
  if (cell.isDim()) p.push(2);
  if (cell.isItalic()) p.push(3);
  if (cell.isUnderline()) p.push(4);
  if (cell.isInverse()) p.push(7);
  if (cell.isInvisible()) p.push(8);
  if (cell.isStrikethrough()) p.push(9);
  if (cell.isFgRGB()) { const c = cell.getFgColor(); p.push(38, 2, (c >> 16) & 255, (c >> 8) & 255, c & 255); }
  else if (cell.isFgPalette()) { const c = cell.getFgColor(); p.push(...(c < 8 ? [30 + c] : c < 16 ? [90 + c - 8] : [38, 5, c])); }
  if (cell.isBgRGB()) { const c = cell.getBgColor(); p.push(48, 2, (c >> 16) & 255, (c >> 8) & 255, c & 255); }
  else if (cell.isBgPalette()) { const c = cell.getBgColor(); p.push(...(c < 8 ? [40 + c] : c < 16 ? [100 + c - 8] : [48, 5, c])); }
  return p.join(';');
}

/**
 * One headless terminal per session (or sign-in terminal). It parses the PTY output exactly like
 * the browser's xterm.js does, and the TUI copies its visible cells into the screen grid.
 */
export class Pane {
  constructor(kind, id, onChange) {
    this.kind = kind;
    this.id = id;
    this.onChange = onChange;
    this.runId = null;
    this.scroll = 0; // lines scrolled back from the bottom
    this.sentSize = null; // `${runId}:${cols}x${rows}` last sent to the server
    this.term = new Terminal({ cols: 80, rows: 24, scrollback: 5000, allowProposedApi: true });
    this.cell = null;
  }

  get key() { return `${this.kind}:${this.id}`; }

  setRun(runId) {
    if (runId && runId !== this.runId) {
      this.term.reset();
      this.runId = runId;
      this.scroll = 0;
    }
  }

  write(runId, data, replay = false) {
    if (runId && runId !== this.runId) this.setRun(runId);
    if (replay) this.term.reset();
    this.term.write(data, () => this.onChange());
  }

  resize(cols, rows) {
    cols = Math.max(2, cols);
    rows = Math.max(2, rows);
    if (this.term.cols !== cols || this.term.rows !== rows) this.term.resize(cols, rows);
  }

  scrollBy(lines) {
    const max = this.term.buffer.active.baseY;
    this.scroll = Math.max(0, Math.min(max, this.scroll + lines));
    this.onChange();
  }

  /** Copy the visible part of the buffer into the screen at (x, y), w×h cells. */
  draw(screen, x, y, w, h) {
    const buffer = this.term.buffer.active;
    const top = Math.max(0, buffer.viewportY - this.scroll);
    for (let row = 0; row < h; row++) {
      const line = buffer.getLine(top + row);
      let col = 0;
      if (line) {
        for (let cx = 0; cx < Math.min(w, line.length); cx++) {
          this.cell = line.getCell(cx, this.cell ?? undefined);
          const width = this.cell.getWidth();
          if (width === 0) continue;
          const chars = this.cell.getChars() || ' ';
          screen.set(x + cx, y + row, chars, cellStyle(this.cell), width);
          col = cx + width;
        }
      }
      for (; col < w; col++) screen.set(x + col, y + row, ' ', '');
    }
  }

  /** Cursor position relative to the pane, or null when scrolled back. */
  cursor() {
    if (this.scroll) return null;
    const b = this.term.buffer.active;
    return { x: b.cursorX, y: b.cursorY };
  }

  /** Translate arrow keys when the app inside asked for "application cursor keys" (DECCKM). */
  encodeInput(data) {
    let out = data;
    if (this.term.modes.applicationCursorKeysMode) out = out.replace(/\x1b\[([ABCDHF])/g, '\x1bO$1');
    if (!this.term.modes.bracketedPasteMode) out = out.replace(/\x1b\[20[01]~/g, '');
    return out;
  }

  dispose() { this.term.dispose(); }
}
