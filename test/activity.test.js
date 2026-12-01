import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Activity } from '../src/activity.js';

function dataDirectory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'activity-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('activity survives a restart in newest-first order', t => {
  const dir = dataDirectory(t);
  const activity = new Activity(dir);
  activity.add('first');
  activity.add('second');

  const restarted = new Activity(dir);
  assert.deepEqual(restarted.list(), activity.list());
  assert.deepEqual(restarted.list().map(item => item.text), ['second', 'first']);
});

test('activity skips malformed lines and can append after a partial line', t => {
  const dir = dataDirectory(t);
  const first = { id: '1', text: 'first', at: '2026-01-01T00:00:00.000Z' };
  const second = { ...first, id: '2', text: 'second' };
  writeFileSync(join(dir, 'activity.jsonl'), [
    JSON.stringify(first), 'invalid JSON', 'null', '{}', JSON.stringify(second), '{"id":',
  ].join('\n'));

  const activity = new Activity(dir);
  assert.deepEqual(activity.list(), [second, first]);
  activity.add('third');
  assert.deepEqual(new Activity(dir).list(), activity.list());
});

test('activity compacts after 1000 lines and keeps the newest 200', t => {
  const dir = dataDirectory(t);
  const file = join(dir, 'activity.jsonl');
  const activity = new Activity(dir);
  for (let index = 0; index < 1000; index++) activity.add(`event ${index}`);
  assert.equal(readFileSync(file, 'utf8').trimEnd().split('\n').length, 1000);

  const restarted = new Activity(dir);
  assert.equal(restarted.list().length, 200);
  restarted.add('event 1000');
  const lines = readFileSync(file, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(lines.map(item => item.text), Array.from({ length: 200 }, (_, index) => `event ${801 + index}`));
  assert.deepEqual(new Activity(dir).list(), lines.reverse());
});

test('activity still updates the feed when the file cannot be written', t => {
  const dir = dataDirectory(t);
  mkdirSync(join(dir, 'activity.jsonl'));
  const activity = new Activity(dir);
  const emitted = [];
  activity.onAdd = item => emitted.push(item);

  activity.add('still visible');

  assert.equal(activity.list()[0].text, 'still visible');
  assert.deepEqual(emitted, activity.list());
});
