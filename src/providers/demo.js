import { join } from 'node:path';
import { appRoot } from '../config.js';
import { scrubbedEnv } from './exec.js';

export const demoAdapter = {
  id: 'demo',
  displayName: 'Demo',
  executableName: 'node',
  envOverride: null,
  authenticationIsolation: 'none',
  authNote: 'Demo sessions run a local Node.js program and need no account.',
  supportedActions: ['run'],
  options: { model: null, mode: null, effort: null },
  detectExecutable() { return process.execPath; },
  getEnvironment({ env }) { return scrubbedEnv(env, []); },
  getCommand({ session }) {
    return { args: [join(appRoot, 'demo.js'), session?.name || 'Demo'], prompt: null };
  },
  getLoginCommand() { return null; },
  getStatusCommand() { return null; },
  getLogoutCommand() { return null; },
  async checkStatus() { return { authState: 'authenticated', detail: 'Demo needs no sign-in.' }; },
  getCapabilities() { return { login: false, deviceLogin: false, status: false, logout: false, initialPrompt: false }; },
};
