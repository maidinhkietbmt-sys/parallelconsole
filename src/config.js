import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const appRoot = fileURLToPath(new URL('..', import.meta.url));

export function loadConfig(env = process.env) {
  const dataDir = resolve(env.PARALLEL_AI_DATA || join(homedir(), '.parallel-ai-console'));
  const port = Number(env.PORT || 4173);
  return {
    dataDir,
    port,
    address: '127.0.0.1',
    historyLimit: 100_000,
    logLimit: 5 * 1024 * 1024,
    env,
  };
}
