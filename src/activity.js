import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteText } from './storage.js';

const MAX_ITEMS = 200;
const MAX_LINES = 1000;

export class Activity {
  constructor(dataDir) {
    this.file = join(dataDir, 'activity.jsonl');
    this.items = [];
    this.lineCount = 0;
    this.needsNewline = false;

    let contents;
    try {
      contents = readFileSync(this.file, 'utf8');
    } catch {
      return;
    }
    if (!contents) return;

    const lines = contents.split('\n');
    this.needsNewline = !contents.endsWith('\n');
    if (!this.needsNewline) lines.pop();
    this.lineCount = lines.length;

    for (let index = lines.length - 1; index >= 0 && this.items.length < MAX_ITEMS; index--) {
      try {
        const item = JSON.parse(lines[index]);
        if (typeof item?.id === 'string' && typeof item.text === 'string' && typeof item.at === 'string') {
          this.items.push(item);
        }
      } catch {
        // Skip malformed lines, including an incomplete final write.
      }
    }
  }

  add(text) {
    const item = { id: randomUUID(), text, at: new Date().toISOString() };
    this.items.unshift(item);
    this.items.length = Math.min(this.items.length, MAX_ITEMS);

    try {
      const prefix = this.needsNewline ? '\n' : '';
      appendFileSync(this.file, prefix + JSON.stringify(item) + '\n', { mode: 0o600 });
      this.needsNewline = false;
      this.lineCount++;
      if (this.lineCount > MAX_LINES) this.#compact();
    } catch {
      // Keep serving the in-memory feed when persistence fails.
    }

    this.onAdd?.(item);
  }

  #compact() {
    const lines = this.items.slice().reverse().map(item => JSON.stringify(item));
    atomicWriteText(this.file, lines.join('\n') + '\n');
    this.lineCount = lines.length;
  }

  list() { return this.items; }
}
