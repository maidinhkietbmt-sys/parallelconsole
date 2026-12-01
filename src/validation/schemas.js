// Minimal declarative validator: every WebSocket payload is checked before reaching a service.
export class ValidationError extends Error {
  constructor(message) { super(message); this.code = 'INVALID_INPUT'; }
}

const UUID = /^[A-Za-z0-9-]{1,64}$/;
export const ROLES = ['implementer', 'reviewer', 'tester', 'planner', 'debugger', 'none'];
export const NOTE_KINDS = ['brief', 'decision', 'test', 'review', 'handoff', 'broadcast'];

export const t = {
  id: { check: v => typeof v === 'string' && UUID.test(v), msg: 'an id' },
  str: (max, min = 0) => ({ check: v => typeof v === 'string' && v.length <= max && v.trim().length >= min, msg: `a string (${min}-${max} chars)` }),
  int: (min, max) => ({ check: v => Number.isInteger(v) && v >= min && v <= max, msg: `an integer ${min}-${max}` }),
  bool: { check: v => typeof v === 'boolean', msg: 'a boolean' },
  oneOf: values => ({ check: v => values.includes(v), msg: `one of ${values.join(', ')}` }),
  nullable: inner => ({ check: v => v === null || inner.check(v), msg: `${inner.msg} or null` }),
  array: (inner, max) => ({ check: v => Array.isArray(v) && v.length <= max && v.every(x => inner.check(x)), msg: `an array (max ${max}) of ${inner.msg}` }),
  object: shape => ({ check: v => { try { validate(shape, v); return true; } catch { return false; } }, msg: 'a valid object', shape }),
};

const opt = schema => ({ ...schema, optional: true });

export function validate(shape, value, path = 'payload') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ValidationError(`${path} must be an object`);
  for (const key of Object.keys(value)) if (!(key in shape)) throw new ValidationError(`${path}.${key} is not allowed`);
  for (const [key, schema] of Object.entries(shape)) {
    const v = value[key];
    if (v === undefined) { if (schema.optional) continue; throw new ValidationError(`${path}.${key} is required`); }
    if (schema.shape) validate(schema.shape, v, `${path}.${key}`);
    else if (!schema.check(v)) throw new ValidationError(`${path}.${key} must be ${schema.msg}`);
  }
  return value;
}

// Model names become a CLI argument value: never let one start with "-" and be read as another flag.
const MODEL = { check: v => typeof v === 'string' && /^\s*(?:[A-Za-z0-9][\w.:/@+[\]-]{0,79})?\s*$/.test(v), msg: 'a model name (letters, digits, . _ - : / @ + [ ])' };

const providerOptions = {
  model: opt(t.nullable(MODEL)),
  mode: opt(t.nullable(t.str(40))),
  effort: opt(t.nullable(t.str(20))),
};
const connectionFields = {
  name: t.str(48, 1),
  accountLabel: opt(t.str(64)),
  executableOverride: opt(t.nullable(t.str(4096))),
  defaultModel: opt(t.nullable(MODEL)),
  defaultMode: opt(t.nullable(t.str(40))),
  defaultEffort: opt(t.nullable(t.str(20))),
  pinned: opt(t.bool),
  enabled: opt(t.bool),
};
const assignment = t.object({
  sessionId: t.id, connectionId: t.id, role: t.oneOf(ROLES), ...providerOptions,
});

export const commandSchemas = {
  'app.getState': {},
  'connection.create': { provider: t.oneOf(['codex', 'claude', 'antigravity', 'demo']), ...connectionFields },
  'connection.update': { connectionId: t.id, ...Object.fromEntries(Object.entries(connectionFields).map(([k, v]) => [k, opt(v)])) },
  'connection.remove': { connectionId: t.id },
  'connection.check': { connectionId: t.id },
  'connection.login': { connectionId: t.id, mode: opt(t.oneOf(['browser', 'device'])), cols: opt(t.int(2, 500)), rows: opt(t.int(2, 200)) },
  'connection.logout': { connectionId: t.id, cols: opt(t.int(2, 500)), rows: opt(t.int(2, 200)) },
  'connection.terminalStop': { connectionId: t.id },
  'connection.terminalInput': { connectionId: t.id, runId: t.id, data: t.str(16384) },
  'connection.terminalResize': { connectionId: t.id, runId: t.id, cols: t.int(2, 500), rows: t.int(2, 200) },
  'provider.detect': {},
  'demo.run': { cols: opt(t.int(2, 500)), rows: opt(t.int(2, 200)) },
  'workspace.create': { rootPath: t.str(4096, 1), name: opt(t.str(64)) },
  'workspace.update': { workspaceId: t.id, name: t.str(64, 1) },
  'workspace.remove': { workspaceId: t.id },
  'task.preview': { workspaceId: t.id, title: t.str(120, 1), isolate: t.bool, sessionIds: t.array(t.id, 12) },
  'task.create': {
    workspaceId: t.id, title: t.str(120, 1), description: t.str(20000), labels: t.array(t.str(32, 1), 10),
    isolate: t.bool, baseRef: opt(t.nullable(t.str(200))), start: t.bool, assignments: t.array(assignment, 12),
    cols: opt(t.int(2, 500)), rows: opt(t.int(2, 200)),
  },
  'task.update': { taskId: t.id, title: opt(t.str(120, 1)), description: opt(t.str(20000)), labels: opt(t.array(t.str(32, 1), 10)), status: opt(t.oneOf(['draft', 'active', 'done'])) },
  'task.archive': { taskId: t.id },
  'session.create': { taskId: t.id, sessionId: t.id, connectionId: t.id, role: t.oneOf(ROLES), isolate: t.bool, ...providerOptions },
  'session.start': { sessionId: t.id, cols: opt(t.int(2, 500)), rows: opt(t.int(2, 200)), sendPrompt: opt(t.bool) },
  'session.stop': { sessionId: t.id },
  'session.input': { sessionId: t.id, runId: t.id, data: t.str(16384) },
  'session.resize': { sessionId: t.id, runId: t.id, cols: t.int(2, 500), rows: t.int(2, 200) },
  'session.archive': { sessionId: t.id, archived: t.bool },
  'session.remove': { sessionId: t.id, removeWorktree: t.bool, force: opt(t.bool), confirmPath: opt(t.nullable(t.str(4096))) },
  'session.openFolder': { sessionId: t.id },
  'session.getGitStatus': { sessionId: t.id },
  'session.getGitDiff': { sessionId: t.id, file: t.str(4096, 1) },
  'session.pin': { sessionId: t.id, pinned: t.bool },
  'session.exportDiff': { sessionId: t.id },
  'git.pruneWorktrees': { workspaceId: t.id },
  'broadcast.send': { targets: t.array(t.object({ sessionId: t.id, runId: t.id }), 32), text: t.str(16000, 1), taskId: opt(t.nullable(t.id)) },
  'coordination.note.create': { taskId: t.id, kind: t.oneOf(NOTE_KINDS), title: t.str(120, 1), body: t.str(20000), sourceSessionId: opt(t.nullable(t.id)) },
  'coordination.note.update': { noteId: t.id, title: opt(t.str(120, 1)), body: opt(t.str(20000)), kind: opt(t.oneOf(NOTE_KINDS)) },
  'coordination.note.remove': { noteId: t.id },
  'coordination.handoff.send': { sessionId: t.id, runId: t.id, text: t.str(16000, 1), noteId: opt(t.nullable(t.id)) },
};

export function validateEnvelope(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) throw new ValidationError('Message must be an object');
  if (message.version !== 1) throw new ValidationError('Unsupported protocol version');
  if (typeof message.type !== 'string' || !Object.hasOwn(commandSchemas, message.type)) throw new ValidationError('Unknown command');
  if (message.requestId !== undefined && !t.id.check(message.requestId)) throw new ValidationError('Invalid requestId');
  validate(commandSchemas[message.type], message.payload ?? {});
  return message;
}
