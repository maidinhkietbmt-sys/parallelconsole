import assert from 'node:assert/strict';
import test from 'node:test';
import { connectClient, startApp, tempDir } from '../helpers.js';
import { analyzeScreen, exitText, parseStep, SessionWorkflow } from '../../src/sessions/workflow.js';

test('steps are read from Codex and Claude Code screen lines', () => {
  assert.deepEqual(parseStep('• Ran npm test'), { kind: 'run', verb: 'Ran', text: 'npm test', active: false });
  assert.equal(parseStep('• Running node --test').active, true);
  assert.deepEqual(parseStep('• Edited src\\git\\git-service.js (+37 -16)'),
    { kind: 'edit', verb: 'Edited', text: 'src\\git\\git-service.js (+37 -16)', active: false, file: 'src/git/git-service.js', added: 37, removed: 16 });
  // Caught halfway through a redraw: no line counts yet, so not a finished edit.
  assert.equal(parseStep('• Edited docs\\ket-qua-cpu.'), null);
  // Text glued on by a redraw is cut off.
  assert.equal(parseStep('• Ran $env:X = 1 … └ pip-unpack 12/4/2026').text, '$env:X = 1 …');
  assert.equal(parseStep('  └ Read app.js').kind, 'explore');
  assert.deepEqual(parseStep('⏺ Bash(npm run lint)'), { kind: 'run', verb: 'Bash', text: 'npm run lint', active: false });
  assert.equal(parseStep('● Update(src/app.js)').file, 'src/app.js');
  assert.equal(parseStep('just some output'), null);
});

test('approval prompts, busy markers and the running command are recognized', () => {
  const codex = analyzeScreen([
    '• Ran rg --files',
    '',
    'Would you like to run the following command?',
    '',
    '  Reason: check the tree',
    '',
    '  $ git status --short',
    '',
    '› 1. Yes, proceed (y)',
  ]);
  assert.deepEqual(codex.approval, { kind: 'command', command: 'git status --short' });
  assert.equal(codex.steps.length, 1);

  const claude = analyzeScreen(['⏺ Bash(rm -rf build)', 'Do you want to proceed?', '❯ 1. Yes']);
  assert.equal(claude.approval.kind, 'command');

  const busy = analyzeScreen(['• Running npm test', '', '• Working (12s • esc to interrupt)']);
  assert.equal(busy.busy, true);
  assert.equal(busy.running, 'npm test');
  assert.equal(busy.approval, null);
});

test('a tracker turns screen output into phases, a timeline and per-file counts', async () => {
  let clock = 1_000_000;
  const changes = [];
  const wf = new SessionWorkflow({ cols: 80, rows: 20, now: () => clock, onChange: (w, { phaseChanged }) => changes.push({ phase: w.phase, phaseChanged }) });
  const show = async text => { await new Promise(resolve => wf.term.write(text, resolve)); wf.lastOutput = clock; };

  await show('• Working (1s • esc to interrupt)\r\n• Ran npm test\r\n• Edited src/app.js (+3 -1)\r\n');
  wf.scan();
  assert.equal(wf.workflow.phase, 'working');
  assert.equal(wf.workflow.steps.length, 1, 'a line seen once is not a step yet');
  clock += 500; wf.scan();
  assert.deepEqual(wf.workflow.steps.slice(1).map(s => s.text), ['npm test', 'Edited src/app.js (+3 -1)']);
  clock += 500; wf.scan();
  assert.equal(wf.workflow.steps.length, 3, 'steps are recorded once');

  await show('\x1b[2J\x1b[HWould you like to run the following command?\r\n\r\n  $ git push\r\n');
  clock += 500; wf.scan();
  assert.equal(wf.workflow.phase, 'approval');
  assert.equal(wf.workflow.detail, 'git push');
  assert.equal(wf.workflow.approvals, 1);
  assert.equal(wf.workflow.steps.at(-1).kind, 'approval');

  await show('\x1b[2J\x1b[H› ');
  clock += 10_000; wf.scan();
  assert.equal(wf.workflow.phase, 'idle', 'quiet with no busy marker');
  assert.equal(wf.workflow.approvalMs, 10_000);
  assert.deepEqual(wf.workflow.files.map(f => [f.path, f.added, f.removed]), [['src/app.js', 3, 1]]);

  const ended = wf.end('Kết thúc bình thường');
  assert.equal(ended.phase, 'ended');
  assert.equal(ended.steps.at(-1).kind, 'end');
  assert.ok(changes.some(c => c.phaseChanged && c.phase === 'approval'));
});

test('exit codes are explained', () => {
  assert.equal(exitText(0), 'Kết thúc bình thường');
  assert.equal(exitText(1, true), 'Đã dừng theo yêu cầu');
  assert.match(exitText(-1073741510), /Ctrl\+C/);
});

test('the server tracks a running agent: steps, approval as waiting_input, and the end', async t => {
  const { app, port } = await startApp();
  t.after(() => app.close());
  const client = await connectClient(port);
  t.after(() => client.close());
  const { workspaceId } = await client.request('workspace.create', { rootPath: tempDir('pac-ws-') });
  const { connectionId } = await client.request('connection.create', { provider: 'demo', name: 'Demo' });
  const sessionId = crypto.randomUUID();
  await client.request('task.create', {
    workspaceId, title: 'Workflow', description: '', labels: [], isolate: false, start: true,
    assignments: [{ sessionId, connectionId, role: 'implementer' }],
  });
  const updated = predicate => client.waitFor(m => m.type === 'session.updated' && m.payload.session.id === sessionId && predicate(m.payload.session), 20000).then(m => m.payload.session);
  const { runId } = (await client.request('app.getState')).sessions.find(s => s.id === sessionId);
  await client.waitFor(m => m.type === 'session.output' && m.payload.sessionId === sessionId && /work/.test(m.payload.data));

  // The demo agent's "work" command prints the same markers Codex does, then asks for approval.
  await client.request('session.input', { sessionId, runId, data: 'work\r' });
  const waiting = await updated(s => s.state === 'waiting_input');
  assert.equal(waiting.workflow.phase, 'approval');
  assert.equal(waiting.workflow.detail, 'git status --short');
  assert.ok(waiting.workflow.steps.some(s => s.text === 'npm test'));
  // The edit printed just before the prompt is confirmed by the next look at the (now still) screen.
  await updated(s => s.workflow?.files.some(f => f.path === 'src/app.js' && f.added === 3));

  // Input still reaches a session that waits for approval.
  await client.request('session.input', { sessionId, runId, data: 'y\r' });
  const resumed = await updated(s => s.state === 'running' && s.workflow?.steps.some(x => x.text === 'git status --short'));
  assert.notEqual(resumed.workflow.phase, 'approval');
  await updated(s => s.workflow?.files.some(f => f.path === 'docs/demo.md'));

  await client.request('session.stop', { sessionId });
  const stopped = await updated(s => s.state === 'stopped');
  assert.equal(stopped.workflow.phase, 'ended');
  assert.equal(stopped.workflow.steps.at(-1).text, 'Đã dừng theo yêu cầu');
});
