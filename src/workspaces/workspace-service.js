import { existsSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, resolve } from 'node:path';
import { inspectRepository } from '../git/git-service.js';
import { AppError } from '../sessions/session-manager.js';

export async function createWorkspace(store, { rootPath, name }) {
  if (!isAbsolute(rootPath.trim())) throw new AppError('INVALID_PATH', 'Workspace path must be absolute.');
  let real;
  try {
    real = realpathSync(resolve(rootPath.trim()));
    if (!statSync(real).isDirectory()) throw new Error();
  } catch {
    throw new AppError('INVALID_PATH', 'Workspace folder does not exist or is not accessible.');
  }
  const existing = store.list('workspaces').find(w => w.rootPath === real);
  if (existing) return existing;
  const repo = await inspectRepository(real).catch(() => ({ isGitRepository: false, defaultBranch: null }));
  const time = new Date().toISOString();
  return store.insert('workspaces', {
    id: crypto.randomUUID(),
    name: (name?.trim() || basename(real) || real).slice(0, 64),
    rootPath: real,
    isGitRepository: repo.isGitRepository,
    defaultBranch: repo.defaultBranch,
    hasCommits: repo.hasCommits ?? false,
    createdAt: time,
    updatedAt: time,
  });
}

export async function refreshWorkspace(store, workspace) {
  if (!existsSync(workspace.rootPath)) return workspace;
  const repo = await inspectRepository(workspace.rootPath).catch(() => null);
  if (!repo) return workspace;
  return store.update('workspaces', workspace.id, { isGitRepository: repo.isGitRepository, defaultBranch: repo.defaultBranch, hasCommits: repo.hasCommits });
}
