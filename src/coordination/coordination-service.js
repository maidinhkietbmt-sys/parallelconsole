import { AppError } from '../sessions/session-manager.js';

export function createNote(store, { taskId, kind, title, body, sourceSessionId = null }) {
  if (!store.get('tasks', taskId)) throw new AppError('NOT_FOUND', 'Task not found.');
  const time = new Date().toISOString();
  return store.insert('notes', { id: crypto.randomUUID(), taskId, kind, title: title.trim(), body, sourceSessionId, createdAt: time, updatedAt: time });
}

export function updateNote(store, { noteId, ...patch }) {
  const note = store.update('notes', noteId, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
  if (!note) throw new AppError('NOT_FOUND', 'Note not found.');
  return note;
}

/**
 * Write a user-reviewed message to each running target. All targets are validated
 * first; nothing is written if any target is stopped or stale.
 */
export const ENTER_DELAY_MS = 200;

export function broadcast(manager, store, targets, text, { enterDelayMs = ENTER_DELAY_MS } = {}) {
  const problems = [];
  for (const { sessionId, runId } of targets) {
    const session = store.get('sessions', sessionId);
    const rt = manager.runtime.get(sessionId);
    if (!session) problems.push(`${sessionId}: not found`);
    else if (!rt) problems.push(`${session.name}: not running`);
    else if (rt.runId !== runId) problems.push(`${session.name}: run changed, refresh and review again`);
    else if (!['running', 'waiting_input'].includes(session.state)) problems.push(`${session.name}: cannot receive input (${session.state})`);
  }
  if (problems.length) throw new AppError('BROADCAST_REJECTED', `Broadcast not sent. ${problems.join('; ')}`);
  const [body, enter] = submissionParts(text);
  for (const { sessionId, runId } of targets) manager.input(sessionId, runId, body);
  // Enter goes in a separate write. Codex and Claude Code treat a fast burst of input as a paste,
  // so an Enter in the same write only adds to the draft instead of sending it.
  const timer = setTimeout(() => {
    for (const { sessionId, runId } of targets) { try { manager.input(sessionId, runId, enter); } catch { /* session ended meanwhile */ } }
  }, enterDelayMs);
  timer.unref?.();
  return targets.length;
}

/** Single line: typed text + Enter. Multi-line: bracketed paste so TUIs receive it as one message. */
export function encodeSubmission(text) {
  return submissionParts(text).join('');
}

/** [body, enter]: what to type, and the key that submits it (sent separately, after a short pause). */
export function submissionParts(text) {
  // Reviewed text is prose. Drop control characters (a pasted Ctrl-C or ESC could interrupt or
  // drive the TUI) and any bracketed-paste markers that would end the paste block early.
  const normalized = text.replace(/\r\n?/g, '\n')
    .replace(/\x1b\[20[01]~/g, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
  if (!normalized.includes('\n')) return [normalized, '\r'];
  return [`\x1b[200~${normalized}\x1b[201~`, '\r'];
}
