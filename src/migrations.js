import { copyFileSync, existsSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { atomicWriteJson, readJson } from './storage.js';

const now = () => new Date().toISOString();
const ID = /^[A-Za-z0-9-]{1,64}$/;

/**
 * Migrates v0.1 profiles.json into connections + workspaces.
 * Idempotent, non-destructive (backup first), never creates tasks or sessions.
 */
export function migrateLegacyProfiles(store, { dataDir = store.dataDir, clock = now } = {}) {
  if (store.data.migratedLegacy) return { migrated: 0, skipped: [], alreadyDone: true };
  const legacyFile = join(dataDir, 'profiles.json');
  const legacy = readJson(legacyFile, null);
  if (!Array.isArray(legacy)) {
    store.data.migratedLegacy = true;
    store.save();
    return { migrated: 0, skipped: [], alreadyDone: false };
  }
  const stamp = clock().replace(/[:.]/g, '-');
  copyFileSync(legacyFile, join(dataDir, `profiles.backup-${stamp}.json`));

  const report = { migrated: 0, skipped: [] };
  for (const [index, record] of legacy.entries()) {
    try {
      if (!record || typeof record !== 'object') throw new Error('not an object');
      if (record.kind === 'demo') { report.skipped.push({ index, reason: 'demo profile not migrated' }); continue; }
      if (record.kind !== 'codex') throw new Error(`unknown kind ${record.kind}`);
      if (typeof record.id !== 'string' || !ID.test(record.id)) throw new Error('invalid id');
      if (typeof record.name !== 'string' || !record.name.trim()) throw new Error('invalid name');
      if (store.get('connections', record.id)) continue;
      const time = clock();
      store.data.connections.push({
        id: record.id,
        provider: 'codex',
        name: record.name.trim().slice(0, 48),
        accountLabel: '',
        // Preserve the established CODEX_HOME location of v0.1.
        configDir: join(dataDir, 'codex', record.id),
        authState: 'unknown',
        lastCheckedAt: null,
        enabled: true,
        pinned: false,
        createdAt: time,
        updatedAt: time,
        options: { executableOverride: null, defaultModel: null, defaultMode: null, defaultEffort: null },
      });
      if (typeof record.cwd === 'string' && isAbsolute(record.cwd)) {
        const rootPath = resolve(record.cwd);
        const valid = existsSync(rootPath) && statSync(rootPath).isDirectory();
        if (valid && !store.data.workspaces.some(w => w.rootPath === rootPath)) {
          store.data.workspaces.push({
            id: crypto.randomUUID(), name: rootPath.split(/[\\/]/).filter(Boolean).pop() || rootPath,
            rootPath, isGitRepository: false, defaultBranch: null, createdAt: time, updatedAt: time,
          });
        }
      }
      report.migrated += 1;
    } catch (error) {
      report.skipped.push({ index, reason: error.message });
    }
  }
  store.data.migratedLegacy = true;
  store.save();
  if (report.skipped.length) atomicWriteJson(join(dataDir, `migration-report-${stamp}.json`), report);
  return report;
}
