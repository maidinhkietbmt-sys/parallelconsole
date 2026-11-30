import { antigravityAdapter } from './antigravity.js';
import { claudeAdapter } from './claude.js';
import { codexAdapter } from './codex.js';
import { demoAdapter } from './demo.js';

export const providers = new Map([codexAdapter, claudeAdapter, antigravityAdapter, demoAdapter].map(p => [p.id, p]));

export function getProvider(id) {
  const provider = providers.get(id);
  if (!provider) throw Object.assign(new Error('Unknown provider.'), { code: 'UNKNOWN_PROVIDER' });
  return provider;
}

export const ISOLATION_LABELS = {
  'independent-config-directory': 'Independent configuration directory',
  shared: 'Shared system authentication',
  experimental: 'Experimental',
  none: 'No account',
};

export function describeProviders(env) {
  return [...providers.values()].map(p => {
    let availability = 'unknown';
    let executable = null;
    try {
      executable = p.detectExecutable({ connection: null, env });
      availability = executable ? 'available' : 'missingExecutable';
    } catch { availability = 'unknown'; }
    return {
      id: p.id, displayName: p.displayName, executableName: p.executableName,
      availability, executable,
      isolation: p.authenticationIsolation, isolationLabel: ISOLATION_LABELS[p.authenticationIsolation],
      authNote: p.authNote, options: p.options, capabilities: p.getCapabilities(),
    };
  });
}
