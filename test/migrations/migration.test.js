import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { migrateLegacyProfiles } from '../../src/migrations.js';
import { Store } from '../../src/storage.js';
import { tempDir } from '../helpers.js';

test('migrates legacy codex profiles idempotently with backup and report', () => {
  const dataDir = tempDir();
  const cwd = tempDir('pac-proj-');
  const legacy = [
    { id: 'legacy-1', kind: 'codex', name: 'Codex personal', cwd },
    { id: 'legacy-2', kind: 'codex', name: 'Codex bad cwd', cwd: 'relative/path' },
    { id: 'demo-1', kind: 'demo', name: 'Demo', cwd },
    { kind: 'codex', name: 'no id' },
    'garbage',
  ];
  writeFileSync(join(dataDir, 'profiles.json'), JSON.stringify(legacy));
  const store = new Store(dataDir);
  const report = migrateLegacyProfiles(store);
  assert.equal(report.migrated, 2);
  assert.equal(report.skipped.length, 3);
  const c = store.get('connections', 'legacy-1');
  assert.equal(c.provider, 'codex');
  assert.equal(c.configDir, join(dataDir, 'codex', 'legacy-1'));
  assert.equal(store.list('workspaces').length, 1);
  assert.equal(store.list('tasks').length, 0);
  assert.equal(store.list('sessions').length, 0);
  const files = readdirSync(dataDir);
  assert.ok(files.some(f => f.startsWith('profiles.backup-')));
  assert.ok(files.some(f => f.startsWith('migration-report-')));
  assert.deepEqual(JSON.parse(readFileSync(join(dataDir, 'profiles.json'), 'utf8')), legacy, 'legacy file untouched');

  const again = migrateLegacyProfiles(new Store(dataDir));
  assert.equal(again.alreadyDone, true);
  assert.equal(new Store(dataDir).list('connections').length, 2);
});
