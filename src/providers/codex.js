import { locateExecutable, runCapture, scrubbedEnv } from './exec.js';

const SCRUB = ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'OPENAI_ACCESS_TOKEN',
  'OPENAI_IDENTITY_TOKEN_FILE', 'OPENAI_FEDERATION_RULE_ID', 'OPENAI_BASE_URL', 'CODEX_HOME'];
const EFFORTS = ['minimal', 'low', 'medium', 'high'];
const BASE = ['-c', 'cli_auth_credentials_store="file"'];
// Run modes map to Codex's own sandbox/approval flags. None of them disables the sandbox.
// "workspace-write" lets an agent work unattended: it may only write inside its own working
// directory (the session worktree) and never stops to ask.
export const CODEX_MODES = {
  'read-only': ['--sandbox', 'read-only', '--ask-for-approval', 'on-request'],
  'on-request': ['--sandbox', 'workspace-write', '--ask-for-approval', 'on-request'],
  'approve-for-me': ['--approve-for-me'],
  'workspace-write': ['--sandbox', 'workspace-write', '--ask-for-approval', 'never'],
};

export const codexAdapter = {
  id: 'codex',
  displayName: 'Codex',
  executableName: 'codex',
  envOverride: 'PARALLEL_AI_CODEX',
  authenticationIsolation: 'independent-config-directory',
  authNote: 'Each connection gets its own CODEX_HOME and file-based credential store. Sign in with the account you want for this connection.',
  supportedActions: ['run', 'login', 'deviceLogin', 'status', 'logout'],
  options: { model: 'free', mode: Object.keys(CODEX_MODES), effort: EFFORTS },

  detectExecutable({ connection, env }) {
    return locateExecutable('codex', { override: connection?.options?.executableOverride || env.PARALLEL_AI_CODEX || null, env });
  },
  getEnvironment({ connection, env }) {
    const result = scrubbedEnv(env, SCRUB);
    result.CODEX_HOME = connection.configDir;
    return result;
  },
  getCommand({ connection, session, prompt }) {
    const opts = { ...pickDefaults(connection), ...stripNull(session?.providerOptions) };
    const args = [...BASE];
    if (opts.model) args.push('-m', opts.model);
    if (opts.effort && EFFORTS.includes(opts.effort)) args.push('-c', `model_reasoning_effort="${opts.effort}"`);
    if (opts.mode && Object.hasOwn(CODEX_MODES, opts.mode)) args.push(...CODEX_MODES[opts.mode]);
    return { args, prompt: prompt || null };
  },
  getLoginCommand({ mode }) { return { args: [...BASE, 'login', ...(mode === 'device' ? ['--device-auth'] : [])] }; },
  getStatusCommand() { return { args: [...BASE, 'login', 'status'] }; },
  getLogoutCommand() { return { args: [...BASE, 'logout'] }; },
  async checkStatus({ executable, env, cwd }) {
    const result = await runCapture(executable, this.getStatusCommand().args, { env, cwd });
    if (result.timedOut || result.exitCode === -1) return { authState: 'unknown', detail: 'Status check did not finish.' };
    return { authState: result.exitCode === 0 ? 'authenticated' : 'authenticationRequired' };
  },
  getCapabilities() { return { login: true, deviceLogin: true, status: true, logout: true, initialPrompt: true }; },
};

export function pickDefaults(connection) {
  const o = connection?.options || {};
  return stripNull({ model: o.defaultModel, mode: o.defaultMode, effort: o.defaultEffort });
}
export function stripNull(object = {}) {
  return Object.fromEntries(Object.entries(object || {}).filter(([, v]) => v !== null && v !== undefined && v !== ''));
}
