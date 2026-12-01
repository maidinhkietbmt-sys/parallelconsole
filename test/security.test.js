import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { loadToken } from '../src/auth.js';
import { broadcast, encodeSubmission } from '../src/coordination/coordination-service.js';
import { ensureSpawnHelper } from '../src/providers/exec.js';
import { Store } from '../src/storage.js';
import { validateEnvelope } from '../src/validation/schemas.js';
import { connectClient, startApp, tempDir } from './helpers.js';

function get(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers: { Host: `127.0.0.1:${port}`, ...headers } }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('access token: HTTP and WebSocket need the cookie; the URL token is exchanged for it', async t => {
  const { app, port, token } = await startApp();
  t.after(() => app.close());
  assert.match(token, /^[A-Za-z0-9_-]{32,}$/);

  assert.equal((await get(port, '/')).status, 401);
  assert.equal((await get(port, '/js/app.js')).status, 401);
  assert.equal((await get(port, '/?token=wrong')).status, 401);

  const exchange = await get(port, `/?token=${token}`);
  assert.equal(exchange.status, 302);
  assert.equal(exchange.headers.location, '/');
  const cookie = exchange.headers['set-cookie'][0];
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);

  assert.equal((await get(port, '/', { Cookie: `pac_token=${token}` })).status, 200);

  // A local process that knows the port but not the token cannot open the socket.
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Origin: `http://127.0.0.1:${port}` } });
  const outcome = await new Promise(resolve => { ws.on('open', () => resolve('open')); ws.on('error', () => resolve('rejected')); ws.on('unexpected-response', () => resolve('rejected')); });
  assert.equal(outcome, 'rejected');
  ws.terminate();

  const client = await connectClient(port);
  t.after(() => client.close());
  assert.ok(await client.request('app.getState'));
});

test('access token can be turned off and is stable across restarts', async t => {
  const off = await startApp({ PARALLEL_AI_AUTH: 'off' });
  t.after(() => off.app.close());
  assert.equal(off.token, null);
  assert.equal((await get(off.port, '/')).status, 200);

  const dir = tempDir('pac-token-');
  assert.equal(loadToken(dir), loadToken(dir), 'bookmarked links keep working after a restart');
  assert.match(loadToken(join(dir, 'not', 'created', 'yet')), /^[A-Za-z0-9_-]{32,}$/, 'works before the data directory exists');
});

test('broadcast text cannot smuggle control keys or end the bracketed paste', () => {
  assert.equal(encodeSubmission('stop\x03 now'), 'stop now\r');
  assert.equal(encodeSubmission('a\x1b[201~\nrm -rf'), '\x1b[200~a\nrm -rf\x1b[201~\r');
  assert.equal(encodeSubmission('tab\tkept'), 'tab\tkept\r');
});

test('broadcast types the text first and presses Enter in a separate write', async () => {
  const writes = [];
  const session = { id: 's1', name: 'S', state: 'running' };
  const manager = { runtime: new Map([['s1', { runId: 'r1' }]]), input: (id, runId, data) => writes.push(data) };
  const store = { get: () => session };
  assert.equal(broadcast(manager, store, [{ sessionId: 's1', runId: 'r1' }], 'run the tests', { enterDelayMs: 20 }), 1);
  assert.deepEqual(writes, ['run the tests'], 'no Enter in the same burst (TUIs would treat it as part of a paste)');
  await new Promise(r => setTimeout(r, 60));
  assert.deepEqual(writes, ['run the tests', '\r']);
});

test('model names cannot be read as extra CLI flags', () => {
  const env = model => ({ version: 1, type: 'session.create', payload: { taskId: 'a', sessionId: 'b', connectionId: 'c', role: 'none', isolate: false, model } });
  for (const ok of ['gpt-5.1-codex', 'sonnet[1m]', 'claude-opus-4-5', 'org/model:latest', '', null]) assert.doesNotThrow(() => validateEnvelope(env(ok)), String(ok));
  for (const bad of ['--dangerously-skip-permissions', '-c', 'a b', 'x;y']) assert.throws(() => validateEnvelope(env(bad)), /model/, bad);
});

test('node-pty spawn-helper gets its executable bit back when install scripts did not run', { skip: process.platform === 'win32' && 'POSIX permissions only' }, () => {
  const root = tempDir('pac-pty-');
  const dir = join(root, 'prebuilds', 'darwin-arm64');
  mkdirSync(dir, { recursive: true });
  const helper = join(dir, 'spawn-helper');
  writeFileSync(helper, '#!/bin/sh\n', { mode: 0o644 });
  assert.deepEqual(ensureSpawnHelper({ platform: 'darwin', root }), [helper]);
  assert.ok(statSync(helper).mode & 0o100);
  assert.deepEqual(ensureSpawnHelper({ platform: 'darwin', root }), [], 'idempotent');
});

test('a corrupt state.json is set aside instead of crashing the server', () => {
  const dir = tempDir('pac-corrupt-');
  writeFileSync(join(dir, 'state.json'), '{"connections": [');
  const store = new Store(dir);
  assert.ok(store.recoveredFrom);
  assert.deepEqual(store.list('sessions'), []);
  assert.ok(readdirSync(dir).some(f => f.startsWith('state.corrupt-')));
  store.save();
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')).sessions, []);
});

test('session patch export: download route and read-only reviewer file', async t => {
  const { app, port, token } = await startApp();
  t.after(() => app.close());
  const client = await connectClient(port);
  t.after(() => client.close());
  const repo = tempDir('pac-patch-');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  execFileSync('git', ['add', '.'], { cwd: repo });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'init'], { cwd: repo });
  const { workspaceId } = await client.request('workspace.create', { rootPath: repo });
  const { connectionId } = await client.request('connection.create', { provider: 'demo', name: 'Demo' });
  const sessionId = crypto.randomUUID();
  await client.request('task.create', { workspaceId, title: 'Patch me', description: '', labels: [], isolate: true, start: false, assignments: [{ sessionId, connectionId, role: 'implementer' }] });

  await assert.rejects(client.request('session.exportDiff', { sessionId }), e => e.code === 'NO_CHANGES');

  const { worktreePath } = (await client.request('app.getState')).sessions.find(s => s.id === sessionId);
  writeFileSync(join(worktreePath, 'a.txt'), 'one\ntwo\n');
  writeFileSync(join(worktreePath, 'new file.txt'), 'hello\n');

  const exported = await client.request('session.exportDiff', { sessionId });
  assert.equal(exported.files, 2);
  const patch = readFileSync(exported.path, 'utf8');
  assert.match(patch, /\+two/);
  assert.match(patch, /new file\.txt/);
  if (process.platform !== 'win32') assert.equal(statSync(exported.path).mode & 0o222, 0, 'export is read-only');

  // The patch applies cleanly to a fresh checkout of the base commit.
  const check = tempDir('pac-apply-');
  execFileSync('git', ['clone', '-q', repo, check]);
  execFileSync('git', ['apply', '--check', exported.path], { cwd: check });

  const download = await get(port, `/diff/${sessionId}.patch`, { Cookie: `pac_token=${token}` });
  assert.equal(download.status, 200);
  assert.match(download.headers['content-disposition'], /attachment; filename=".+\.patch"/);
  assert.match(download.body, /\+two/);
  assert.equal((await get(port, `/diff/${sessionId}.patch`)).status, 401);
  assert.equal((await get(port, `/diff/${crypto.randomUUID()}.patch`, { Cookie: `pac_token=${token}` })).status, 404);
});
