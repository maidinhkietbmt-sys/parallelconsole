import assert from 'node:assert/strict';
import test from 'node:test';
import { canTransition, transition } from '../../src/sessions/state-machine.js';

test('valid lifecycle transitions', () => {
  let s = 'draft';
  for (const next of ['queued', 'starting', 'running', 'stopping', 'stopped', 'queued']) s = transition(s, next);
  assert.equal(s, 'queued');
});

test('invalid transitions are rejected', () => {
  assert.equal(canTransition('draft', 'running'), false);
  assert.equal(canTransition('stopped', 'running'), false);
  assert.throws(() => transition('exited', 'stopping'), /cannot move/);
});
