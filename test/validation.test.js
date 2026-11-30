import assert from 'node:assert/strict';
import test from 'node:test';
import { commandSchemas, validateEnvelope } from '../src/validation/schemas.js';

const ok = (type, payload) => validateEnvelope({ version: 1, type, requestId: 'r1', payload });

test('every command has a schema and rejects unknown fields', () => {
  for (const type of Object.keys(commandSchemas)) {
    assert.throws(() => ok(type, { __proto_bad: 1 }), /not allowed/, type);
  }
});

test('envelope checks version and type', () => {
  assert.throws(() => validateEnvelope({ version: 2, type: 'app.getState', payload: {} }), /version/);
  assert.throws(() => validateEnvelope({ version: 1, type: 'shell.exec', payload: {} }), /Unknown/);
  assert.throws(() => validateEnvelope([]), /object/);
});

test('field-level validation', () => {
  ok('connection.create', { provider: 'codex', name: 'A' });
  assert.throws(() => ok('connection.create', { provider: 'evil', name: 'A' }), /provider/);
  assert.throws(() => ok('connection.create', { provider: 'codex', name: '   ' }), /name/);
  assert.throws(() => ok('session.input', { sessionId: 'a', runId: 'b', data: 5 }), /data/);
  assert.throws(() => ok('session.resize', { sessionId: 'a', runId: 'b', cols: 9999, rows: 2 }), /cols/);
  assert.throws(() => ok('task.create', { workspaceId: 'w', title: 't', description: '', labels: [], isolate: true, start: false, assignments: [{ sessionId: 's', connectionId: 'c', role: 'admin' }] }), /assignments/);
  assert.throws(() => ok('session.start', { sessionId: '../../x' }), /sessionId/);
});
