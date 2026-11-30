import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const COLLECTIONS = ['connections', 'workspaces', 'tasks', 'sessions', 'notes'];

export function atomicWriteJson(file, value) {
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  renameSync(temporary, file);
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
    const raw = readJson(this.file, null);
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
