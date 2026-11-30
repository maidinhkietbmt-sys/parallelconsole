import { locateExecutable, runCapture, scrubbedEnv } from './exec.js';
import { pickDefaults, stripNull } from './codex.js';

const SCRUB = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR',
  'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX'];
const MODES = ['default', 'acceptEdits', 'plan'];
const probeCache = new Map();

export const claudeAdapter = {
  id: 'claude',
  displayName: 'Claude Code',
  executableName: 'claude',
  envOverride: 'PARALLEL_AI_CLAUDE',
  authenticationIsolation: 'independent-config-directory',
  authNote: 'Each connection gets its own CLAUDE_CONFIG_DIR. On macOS, Claude Code may keep credentials in the system Keychain, so separate account identity is not guaranteed there. Verify with "Check status".',
  supportedActions: ['run', 'login', 'status', 'logout'],
  options: { model: 'free', mode: MODES, effort: null },

  detectExecutable({ connection, env }) {
    return locateExecutable('claude', { override: connection?.options?.executableOverride || env.PARALLEL_AI_CLAUDE || null, env });
  },
  getEnvironment({ connection, env }) {
    const result = scrubbedEnv(env, SCRUB);
    result.CLAUDE_CONFIG_DIR = connection.configDir;
    return result;
  },
  getCommand({ connection, session, prompt }) {
    const opts = { ...pickDefaults(connection), ...stripNull(session?.providerOptions) };
    const args = [];
    if (opts.model) args.push('--model', opts.model);
    if (opts.mode && MODES.includes(opts.mode)) args.push('--permission-mode', opts.mode);
    return { args, prompt: prompt || null };
  },
  /** Discover whether this CLI version has the `auth` subcommand rather than assuming it. */
  async probe({ executable, env }) {
    if (probeCache.has(executable)) return probeCache.get(executable);
    const help = await runCapture(executable, ['auth', '--help'], { env, timeoutMs: 10000 });
    const caps = { authSubcommand: help.exitCode === 0 && /status/i.test(help.output) };
    probeCache.set(executable, caps);
    return caps;
  },
  getLoginCommand({ caps }) {
    // Older CLIs: the interactive session shows the official /login flow on first run.
    return { args: caps?.authSubcommand ? ['auth', 'login'] : [] };
  },
  getStatusCommand() { return { args: ['auth', 'status'] }; },
  getLogoutCommand({ caps }) { return caps?.authSubcommand ? { args: ['auth', 'logout'] } : null; },
  async checkStatus({ executable, env, cwd }) {
    const caps = await this.probe({ executable, env });
    if (!caps.authSubcommand) return { authState: 'unknown', detail: 'This Claude Code version has no "auth status" command.' };
    const result = await runCapture(executable, this.getStatusCommand().args, { env, cwd });
    if (result.timedOut || result.exitCode === -1) return { authState: 'unknown', detail: 'Status check did not finish.' };
    return { authState: result.exitCode === 0 ? 'authenticated' : 'authenticationRequired' };
  },
  getCapabilities(caps) { return { login: true, deviceLogin: false, status: Boolean(caps?.authSubcommand), logout: Boolean(caps?.authSubcommand), initialPrompt: true }; },
};
