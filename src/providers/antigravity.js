import { locateExecutable, scrubbedEnv } from './exec.js';

export const antigravityAdapter = {
  id: 'antigravity',
  displayName: 'Google Antigravity',
  executableName: 'agy',
  envOverride: 'PARALLEL_AI_ANTIGRAVITY',
  authenticationIsolation: 'experimental',
  authNote: 'Experimental authentication isolation. agy may use system-wide Google sign-in. Parallel sessions work, but separate account identity per connection is not guaranteed. No startup flags are passed because none are verified yet.',
  supportedActions: ['run', 'login'],
  options: { model: null, mode: null, effort: null },

  detectExecutable({ connection, env }) {
    return locateExecutable('agy', { override: connection?.options?.executableOverride || env.PARALLEL_AI_ANTIGRAVITY || null, env });
  },
  getEnvironment({ env }) { return scrubbedEnv(env, []); },
  getCommand() { return { args: [], prompt: null }; },
  // The official sign-in is shown by the interactive CLI itself.
  getLoginCommand() { return { args: [] }; },
  getStatusCommand() { return null; },
  getLogoutCommand() { return null; },
  async checkStatus() { return { authState: 'unknown', detail: 'agy has no verified status command.' }; },
  getCapabilities() { return { login: true, deviceLogin: false, status: false, logout: false, initialPrompt: false }; },
};
