import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const COLLECTIONS = ['connections', 'workspaces', 'tasks', 'sessions', 'notes'];

const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES']);
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function atomicWriteJson(file, value) {
  atomicWriteText(file, JSON.stringify(value, null, 2) + '\n');
}

/** Write to a temporary file, then rename over the target, so readers never see a half-written file. */
export function atomicWriteText(file, text) {
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, text, { mode: 0o600 });
  // On Windows, antivirus or a file indexer can hold the target open for a moment; retry briefly.
  for (let attempt = 0; ; attempt++) {
    try { renameSync(temporary, file); return; } catch (error) {
      if (!RETRYABLE.has(error.code) || attempt >= 6) throw error;
      pause(15 * (attempt + 1));
    }
  }
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

/** Metadata store. Holds no credentials: config directories are referenced by path only. */
export class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = join(dataDir, 'state.json');
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    let raw;
    try {
      raw = readJson(this.file, null);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      // A truncated or hand-edited state.json must not keep the dashboard from starting.
      // Keep the broken file next to it for recovery and start with empty metadata.
      this.recoveredFrom = join(dataDir, `state.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
      renameSync(this.file, this.recoveredFrom);
      raw = null;
    }
    this.exists = Boolean(raw);
    this.data = { version: 2, migratedLegacy: false };
    for (const name of COLLECTIONS) this.data[name] = Array.isArray(raw?.[name]) ? raw[name] : [];
    if (raw?.migratedLegacy) this.data.migratedLegacy = true;
  }

  save() {
    atomicWriteJson(this.file, this.data);
    this.exists = true;
  }

  list(name) { return this.data[name]; }
  get(name, id) { return this.data[name].find(item => item.id === id) ?? null; }

  insert(name, record) {
    this.data[name].push(record);
    this.save();
    return record;
  }

  update(name, id, patch) {
    const record = this.get(name, id);
    if (!record) return null;
    Object.assign(record, patch, { updatedAt: new Date().toISOString() });
    this.save();
    return record;
  }

  remove(name, id) {
    const before = this.data[name].length;
    this.data[name] = this.data[name].filter(item => item.id !== id);
    if (this.data[name].length !== before) this.save();
  }
}
