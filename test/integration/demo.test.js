import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { connectClient, startApp, tempDir } from '../helpers.js';

const ids = n => Array.from({ length: n }, () => crypto.randomUUID());

test('four demo sessions run concurrently, replay on reconnect, broadcast, stop and stale protection', async t => {
  const { app, port } = await startApp();
  t.after(() => app.close());
  const client = await connectClient(port);
  t.after(() => client.close());

  const workspaceRoot = tempDir('pac-ws-');
  const { workspaceId } = await client.request('workspace.create', { rootPath: workspaceRoot });
  const { connectionId } = await client.request('connection.create', { provider: 'demo', name: 'Demo A' });
  const sessionIds = ids(4);
  const created = await client.request('task.create', {
    workspaceId, title: 'Demo task', description: 'Try things', labels: ['demo'], isolate: false, start: true,
    assignments: sessionIds.map(sessionId => ({ sessionId, connectionId, role: 'implementer' })),
  });
  assert.deepEqual(created.errors, []);
  const state = await client.request('app.getState');
  const running = state.sessions.filter(s => s.state === 'running');
  assert.equal(running.length, 4, 'four concurrent sessions');
  assert.equal(new Set(running.map(s => s.runId)).size, 4);
  for (const s of running) await client.waitFor(m => m.type === 'session.output' && m.payload.sessionId === s.id && /demo/i.test(m.payload.data));

  // Broadcast to two sessions
  const targets = running.slice(0, 2).map(s => ({ sessionId: s.id, runId: s.runId }));
  const { sent } = await client.request('broadcast.send', { targets, text: 'hello-all' });
  assert.equal(sent, 2);
  for (const tgt of targets) await client.waitFor(m => m.type === 'session.output' && m.payload.sessionId === tgt.sessionId && m.payload.data.includes('hello-all'));

  // Reconnect gets snapshot + replay
  const second = await connectClient(port);
  t.after(() => second.close());
  await second.waitFor(m => m.type === 'app.state' && m.payload.sessions.length === 4);
  const replay = await second.waitFor(m => m.type === 'session.outputReplay' && m.payload.sessionId === targets[0].sessionId);
  assert.match(replay.payload.data, /hello-all/);
  assert.ok(replay.payload.data.length <= 100_000);

  // Stop one, then stale input/broadcast is rejected
  await client.request('session.stop', { sessionId: targets[0].sessionId });
  await client.waitFor(m => m.type === 'session.updated' && m.payload.session.id === targets[0].sessionId && m.payload.session.state === 'stopped');
  await assert.rejects(client.request('session.input', { ...targets[0], data: 'x' }), e => e.code === 'STALE_SESSION');
  await assert.rejects(client.request('broadcast.send', { targets, text: 'again' }), e => e.code === 'BROADCAST_REJECTED');

  // Restart gives a new runId; old runId stays stale
  const { runId } = await client.request('session.start', { sessionId: targets[0].sessionId });
  assert.notEqual(runId, targets[0].runId);
  await assert.rejects(client.request('session.input', { ...targets[0], data: 'x' }), e => e.code === 'STALE_SESSION');

  // Persistent log, no environment dump
  const s0 = (await client.request('app.getState')).sessions.find(s => s.id === targets[1].sessionId);
  const log = readFileSync(s0.historyPath, 'utf8');
  assert.match(log, /hello-all/);
  assert.doesNotMatch(log, /PATH=/);
});

test('isolated worktrees per session and git status via protocol', async t => {
  const { app, port } = await startApp();
  t.after(() => app.close());
  const client = await connectClient(port);
  t.after(() => client.close());
  const repo = tempDir('pac-repo-');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: repo });
  const { workspaceId } = await client.request('workspace.create', { rootPath: repo });
  const { connectionId } = await client.request('connection.create', { provider: 'demo', name: 'Demo' });
  const sessionIds = ids(2);
  const preview = await client.request('task.preview', { workspaceId, title: 'Add tests', isolate: true, sessionIds });
  assert.deepEqual(preview.problems, []);
  assert.equal(preview.sessions[0].branchName, `pac/add-tests/${sessionIds[0].replace(/-/g, '').slice(0, 4)}`);
  const res = await client.request('task.create', {
    workspaceId, title: 'Add tests', description: '', labels: [], isolate: true, start: false,
    assignments: sessionIds.map(sessionId => ({ sessionId, connectionId, role: 'tester' })),
  });
  assert.deepEqual(res.errors, []);
  const st = await client.request('session.getGitStatus', { sessionId: sessionIds[0] });
  assert.equal(st.branch, preview.sessions[0].branchName);
  await assert.rejects(client.request('session.remove', { sessionId: sessionIds[0], removeWorktree: true, confirmPath: '/wrong' }), e => e.code === 'CONFIRMATION_REQUIRED');
  await client.request('session.remove', { sessionId: sessionIds[0], removeWorktree: true, confirmPath: preview.sessions[0].worktreePath });
});

test('websocket rejects foreign origin', async t => {
  const { app, port } = await startApp();
  t.after(() => app.close());
  const { WebSocket } = await import('ws');
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Origin: 'http://evil.example' } });
  await new Promise(resolve => { ws.on('error', resolve); ws.on('unexpected-response', resolve); });
});
