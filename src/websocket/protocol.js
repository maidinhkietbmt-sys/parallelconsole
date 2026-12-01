import { validateEnvelope } from '../validation/schemas.js';

export const PROTOCOL_VERSION = 1;

export function envelope(type, payload, requestId) {
  return { version: PROTOCOL_VERSION, type, ...(requestId ? { requestId } : {}), payload };
}

const SAFE_CODES = new Set(['INVALID_INPUT', 'NOT_FOUND', 'EXECUTABLE_NOT_FOUND', 'INVALID_EXECUTABLE', 'SESSION_ACTIVE',
  'NOT_RUNNING', 'STALE_SESSION', 'CWD_MISSING', 'SPAWN_FAILED', 'UNSUPPORTED', 'CONNECTION_DISABLED', 'INVALID_STATE',
  'INVALID_PATH', 'NOT_GIT', 'NO_COMMITS', 'GIT_ERROR', 'GIT_NOT_FOUND', 'PATH_ESCAPE', 'WORKTREE_EXISTS', 'INVALID_REF',
  'FILE_NOT_CHANGED', 'BROADCAST_REJECTED', 'CONFIRMATION_REQUIRED', 'DUPLICATE', 'IN_USE', 'UNSAFE_ARGUMENT', 'UNKNOWN_PROVIDER', 'PATCH_TOO_LARGE', 'NO_CHANGES', 'PATH_TOO_LONG']);

/** Errors carry code + message only; unknown errors never leak stack traces or environment. */
export function errorPayload(error) {
  if (SAFE_CODES.has(error?.code)) return { code: error.code, message: error.message, details: null };
  return { code: 'INTERNAL', message: 'Unexpected server error. See the server console.', details: null };
}

export async function dispatch(handlers, raw) {
  let message;
  try {
    message = JSON.parse(raw);
  } catch {
    return { reply: envelope('error', { code: 'INVALID_INPUT', message: 'Message is not valid JSON.', details: null }) };
  }
  const requestId = typeof message?.requestId === 'string' ? message.requestId : undefined;
  try {
    validateEnvelope(message);
    const result = await handlers[message.type](message.payload ?? {});
    return { reply: requestId ? envelope('ack', result ?? null, requestId) : null };
  } catch (error) {
    if (!SAFE_CODES.has(error?.code)) console.error(`[${message?.type}]`, error);
    return { reply: envelope('error', errorPayload(error), requestId) };
  }
}
