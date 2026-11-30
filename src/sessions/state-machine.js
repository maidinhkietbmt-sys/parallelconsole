// waiting_input is part of the model but never set: no CLI gives a reliable explicit signal yet.
export const TRANSITIONS = {
  draft: ['queued'],
  queued: ['starting', 'draft'],
  starting: ['running', 'failed'],
  running: ['waiting_input', 'stopping', 'exited', 'failed'],
  waiting_input: ['running', 'stopping', 'exited', 'failed'],
  stopping: ['stopped', 'exited', 'failed'],
  // Terminal states may be re-queued for a new run of the same session (new runId).
  stopped: ['queued'],
  exited: ['queued'],
  failed: ['queued'],
};
export const ACTIVE = new Set(['starting', 'running', 'waiting_input', 'stopping']);
export const INPUT_STATES = new Set(['running', 'waiting_input']);

export function canTransition(from, to) {
  return Boolean(TRANSITIONS[from]?.includes(to));
}

export function transition(from, to) {
  if (!canTransition(from, to)) {
    throw Object.assign(new Error(`Session cannot move from ${from} to ${to}.`), { code: 'INVALID_STATE' });
  }
  return to;
}
