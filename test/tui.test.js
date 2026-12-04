import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import test from 'node:test';
import { parseAssignments, parseRoles, TerminalUI, tokenize } from '../src/tui/app.js';
import { connect } from '../src/tui/client.js';
import { Pane } from '../src/tui/pane.js';
import { layoutGrid, Screen, textWidth, truncate } from '../src/tui/screen.js';
import { startApp, tempDir } from './helpers.js';

const plain = text => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

test('layout fills the area, stretches the last row and pages when panes do not fit', () => {
  const four = layoutGrid(4, 160, 46);
  assert.equal(four.capacity, 4);
  assert.equal(four.cols, 2);
  for (const r of four.rects) { assert.ok(r.w >= 34 && r.h >= 7); assert.ok(r.x + r.w <= 160 && r.y + r.h <= 46); }
  const three = layoutGrid(3, 160, 46);
  const last = three.rects.at(-1);
  if (three.cols === 2) assert.equal(last.w, 160, 'a lone pane in the last row spans the width');
  const many = layoutGrid(40, 80, 22);
  assert.ok(many.capacity < 40 && many.rects.length === many.capacity);
  assert.equal(layoutGrid(0, 80, 24).rects.length, 0);
});

test('screen measures wide text and only rewrites changed rows', () => {
  assert.equal(textWidth('Tiếng Việt'), 10);
  assert.equal(textWidth('中文'), 4);
  assert.equal(truncate('abcdefgh', 5), 'abcd…');
  const sc = new Screen(10, 3);
  sc.text(0, 0, 'hello', '1');
  const first = sc.flush();
  assert.match(first, /\x1b\[1;1H\x1b\[0;1mhello/);
  assert.equal(sc.flush(), '', 'nothing changed');
  sc.text(0, 2, '中x');
  const second = sc.flush();
  assert.match(second, /\x1b\[3;1H/);
  assert.doesNotMatch(second, /\x1b\[1;1H/);
});

test('keys, assignments and roles parse like the prompts promise', () => {
  assert.deepEqual(tokenize('ab\x1b[A\x1b[5~\x1bOBé'), ['a', 'b', '\x1b[A', '\x1b[5~', '\x1bOB', 'é']);
  assert.deepEqual(parseAssignments('1 2', 2), [1, 2]);
  assert.deepEqual(parseAssignments('1x3,2', 2), [1, 1, 1, 2]);
  assert.equal(parseAssignments('3', 2), null);
  assert.equal(parseAssignments('abc', 2), null);
  assert.deepEqual(parseRoles('', 2), ['implementer', 'reviewer']);
  assert.deepEqual(parseRoles('r -', 3), ['reviewer', 'none', 'none']);
  assert.equal(parseRoles('zz', 1), null);
});

test('tokenize keeps SGR mouse presses and releases whole', () => {
  const press = '\x1b[<0;42;12M';
  const release = '\x1b[<0;42;12m';
  assert.deepEqual(tokenize('a' + press + release + 'b'), ['a', press, release, 'b']);
});

test('terminal UI routes mouse events to panes without forwarding them to sessions', async t => {
  const client = new EventEmitter();
  const sent = [];
  client.start = () => {};
  client.send = (type, payload) => sent.push({ type, ...payload });
  const input = new PassThrough();
  const output = new PassThrough();
  let screen = '';
  output.on('data', chunk => { screen += chunk.toString(); });
  const ui = new TerminalUI({ client, input, output, cols: 140, rows: 44 });
  t.after(() => ui.stop());
  ui.start();
  assert.ok(screen.includes('\x1b[?1000h\x1b[?1006h'));
  client.emit('app.state', {
    sessions: ['first', 'second'].map(id => ({ id, runId: id, state: 'running', createdAt: id })),
  });
  ui.draw();

  const [first, second] = ui.layout.rects;
  const { area } = ui.layout;
  const mouse = (button, rect, action = 'M', row = area.y + rect.y + 2) =>
    '\x1b[<' + button + ';' + (area.x + rect.x + 2) + ';' + row + action;
  const pane = ui.pane('session', 'second');
  pane.setRun('second');
  await new Promise(resolve => pane.term.write('history\r\n'.repeat(60), resolve));

  assert.equal(ui.focusKey, 'session:first');
  input.write(mouse(64, second));
  assert.equal(pane.scroll, 3);
  assert.equal(ui.focusKey, 'session:first');
  input.write(mouse(65, second));
  assert.equal(pane.scroll, 0);

  const click = mouse(0, second);
  input.write(click.slice(0, 5));
  input.write(click.slice(5));
  assert.equal(ui.focusKey, 'session:second');
  input.write(mouse(0, first, 'm') + mouse(0, first, 'M', 1) + mouse(0, first, 'M', 44));
  assert.equal(ui.focusKey, 'session:second');

  input.write('\x02?');
  input.write(mouse(0, first) + mouse(64, second));
  assert.ok(ui.overlay);
  assert.equal(ui.focusKey, 'session:second');
  assert.equal(pane.scroll, 0);
  input.write('x');
  const answer = ui.ask('Nội dung', 'abc');
  input.write(mouse(0, first) + mouse(64, second) + '\r');
  assert.equal(await answer, 'abc');
  assert.equal(ui.focusKey, 'session:second');
  assert.equal(pane.scroll, 0);

  input.write(mouse(1, first));
  assert.equal(ui.focusKey, 'session:first');
  input.write('before' + mouse(2, second) + 'after');
  assert.equal(ui.focusKey, 'session:second');
  assert.deepEqual(sent.filter(event => event.type === 'session.input'), [
    { type: 'session.input', sessionId: 'first', runId: 'first', data: 'before' },
    { type: 'session.input', sessionId: 'second', runId: 'second', data: 'after' },
  ]);
  ui.stop();
  assert.ok(screen.includes('\x1b[?1006l\x1b[?1000l'));
});

test('pane copies colours from the terminal and translates arrows in application-cursor mode', async () => {
  const pane = new Pane('session', 'x', () => {});
  pane.resize(20, 3);
  await new Promise(r => pane.term.write('\x1b[1;31mE\x1b[0m\x1b[38;2;1;2;3mR\x1b[?1h', r));
  const sc = new Screen(20, 3);
  pane.draw(sc, 0, 0, 20, 3);
  assert.deepEqual(sc.grid[0][0], ['E', '1;31']);
  assert.deepEqual(sc.grid[0][1], ['R', '38;2;1;2;3']);
  assert.equal(pane.encodeInput('\x1b[A'), '\x1bOA');
  pane.dispose();
});

test('terminal UI drives real demo sessions end to end', async t => {
  const { app, port, token } = await startApp();
  t.after(() => app.close());
  const client = await connect({ port, token });
  const input = new PassThrough();
  input.setEncoding('utf8');
  let screen = '';
  const output = new Writable({ write(chunk, _enc, done) { screen += chunk.toString(); done(); } });
  let exited = false;
  const ui = new TerminalUI({ client, input, output, cols: 140, rows: 44, cwd: tempDir('pac-tui-ws-'), onExit: () => { exited = true; } });
  t.after(() => { ui.stop(); client.close(); });
  ui.start();
  const waitFor = async (predicate, label) => {
    for (let i = 0; i < 160; i++) { if (predicate()) return; await new Promise(r => setTimeout(r, 50)); }
    throw new Error(`timeout: ${label}\n${plain(screen).slice(-1500)}`);
  };

  await waitFor(() => plain(screen).includes('Chưa có phiên nào'), 'empty state');
  input.write('\x02?');
  await waitFor(() => plain(screen).includes('Phím tắt'), 'help overlay');
  input.write('x'); // any key closes help

  input.write('\x02d');
  await waitFor(() => ui.items().length === 4 && ui.items().every(i => i.record.state === 'running'), 'four running demo panes');
  await waitFor(() => plain(screen).includes('Demo implementer #1'), 'demo output rendered in a pane');

  // Typing goes to the focused pane only.
  const focused = ui.focused();
  input.write('xin chao\r');
  await waitFor(() => plain(screen).includes('Đã nhận') && plain(screen).includes('xin chao'), 'echo from the focused session');

  // Workflow: the pane title shows the phase, Ctrl+B t lists what each agent is doing.
  input.write('work\r');
  await waitFor(() => ui.state.sessions.find(s => s.id === focused.id).state === 'waiting_input', 'approval detected');
  await waitFor(() => plain(screen).includes('Chờ bạn duyệt') && plain(screen).includes('⏸ git status --short'), 'phase in the pane title and the command on its border');
  input.write('\x02t');
  await waitFor(() => ui.overlay?.title.startsWith('Workflow') && plain(screen).includes('lần duyệt'), 'workflow board');
  input.write('x'); // any key closes the board
  assert.equal(ui.overlay, null);
  input.write('y\r');
  await waitFor(() => ui.state.sessions.find(s => s.id === focused.id).state === 'running', 'approved, back to running');

  // Ctrl+B Tab moves focus; Ctrl+B s stops the focused session.
  input.write('\x02\t');
  await waitFor(() => ui.focused().id !== focused.id, 'focus moved');
  const second = ui.focused();
  input.write('\x02s');
  await waitFor(() => ui.state.sessions.find(s => s.id === second.id).state === 'stopped', 'session stopped from the TUI');

  // Reviewed broadcast: prompt, confirm, then every running pane of the task receives it.
  input.write('\x02b');
  await waitFor(() => ui.prompt?.label === 'Nội dung:', 'broadcast prompt');
  input.write('tin-chung\r');
  await waitFor(() => ui.prompt?.label.startsWith('Gửi'), 'broadcast confirmation');
  input.write('\r');
  await waitFor(() => (plain(screen).match(/tin-chung/g) ?? []).length >= 3, 'broadcast reached running panes');

  input.write('\x02q');
  await waitFor(() => exited, 'quit');
});
