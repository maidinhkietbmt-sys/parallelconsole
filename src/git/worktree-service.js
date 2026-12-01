import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve, isAbsolute, sep } from 'node:path';
import { git, GitError } from './git-service.js';

export const WORKTREE_DIR = join('.parallel-ai-console', 'worktrees');

// Inside a linked worktree, Git for Windows addresses the main repository by absolute path and
// fails past ~260 characters ("'$GIT_DIR' too big"), so deep repositories cannot host worktrees.
export const MAX_WINDOWS_ROOT = 150;
const TOO_DEEP = 'The repository path is too long for Git worktrees on Windows (Git limits paths to 260 characters). Move the repository to a shorter folder such as C:\\code\\<name>, or run without isolated worktrees.';
export function worktreePathProblem(workspaceRoot, platform = process.platform) {
  return platform === 'win32' && workspaceRoot.length > MAX_WINDOWS_ROOT
    ? `Repository path is ${workspaceRoot.length} characters long; Git worktrees on Windows need it under ${MAX_WINDOWS_ROOT}. Move it to a shorter folder, or turn off isolated worktrees.`
    : null;
}
const SLUG_MAX = 40;

export function slugify(title) {
  const slug = String(title)
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/g, '');
  return slug || 'task';
}

export function shortId(id) {
  return String(id).replace(/[^a-z0-9]/gi, '').slice(0, 4).toLowerCase() || '0000';
}

export function branchName(title, sessionId) {
  return `pac/${slugify(title)}/${shortId(sessionId)}`;
}

export function worktreeBase(workspaceRoot) {
  return resolve(workspaceRoot, WORKTREE_DIR);
}

/** True only if target is strictly below base after resolution. */
export function isContained(base, target) {
  const rel = relative(resolve(base), resolve(target));
  return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel) && !rel.split(sep).includes('..');
}

export function worktreePath(workspaceRoot, sessionId) {
  const base = worktreeBase(workspaceRoot);
  // Kept short on purpose: Windows Git refuses worktrees whose metadata path passes 260 characters,
  // which a full 36-character id pushed over the limit for repositories in deep folders.
  const target = resolve(base, `s-${String(sessionId).replace(/[^a-z0-9]/gi, '').slice(0, 8).toLowerCase() || '00000000'}`);
  if (!isContained(base, target)) throw new GitError('Worktree path escapes the approved base directory.', 'PATH_ESCAPE');
  return target;
}

export function plan(workspaceRoot, title, sessionId) {
  return { sessionId, branchName: branchName(title, sessionId), worktreePath: worktreePath(workspaceRoot, sessionId) };
}

function ensureExcluded(workspaceRoot) {
  try {
    const exclude = join(workspaceRoot, '.git', 'info', 'exclude');
    if (!existsSync(join(workspaceRoot, '.git'))) return;
    const current = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
    if (!current.includes('/.parallel-ai-console/')) {
      mkdirSync(dirname(exclude), { recursive: true });
      appendFileSync(exclude, `${current.endsWith('\n') || !current ? '' : '\n'}/.parallel-ai-console/\n`);
    }
  } catch { /* best effort; worktrees still work */ }
}

export async function createWorktree(workspaceRoot, { branchName: branch, worktreePath: target, baseRef }) {
  const base = worktreeBase(workspaceRoot);
  if (!isContained(base, target)) throw new GitError('Worktree path escapes the approved base directory.', 'PATH_ESCAPE');
  if (existsSync(target)) throw new GitError('Worktree directory already exists.', 'WORKTREE_EXISTS');
  if (baseRef && !/^[\w./-]{1,200}$/.test(baseRef)) throw new GitError('Invalid starting ref.', 'INVALID_REF');
  mkdirSync(base, { recursive: true });
  // Re-check through symlinks after the base exists.
  if (!isContained(realpathSync(base), join(realpathSync(base), relative(base, target)))) throw new GitError('Worktree base resolves outside the workspace.', 'PATH_ESCAPE');
  ensureExcluded(workspaceRoot);
  await git(workspaceRoot, ['check-ref-format', '--branch', branch]);
  // Pass the path relative to the repository (git runs there). With an absolute path, Git for
  // Windows builds an absolute $GIT_DIR for the checkout and fails with "'$GIT_DIR' too big"
  // once the repository sits more than ~200 characters deep.
  try {
    await git(workspaceRoot, ['worktree', 'add', '-b', branch, '--', relative(workspaceRoot, target), ...(baseRef ? [baseRef] : [])]);
  } catch (error) {
    if (/GIT_DIR' too big|Filename too long/i.test(error.message)) throw new GitError(TOO_DEEP, 'PATH_TOO_LONG');
    throw error;
  }
  return target;
}

export async function removeWorktree(workspaceRoot, target, { force = false } = {}) {
  const base = worktreeBase(workspaceRoot);
  if (!isContained(base, target)) throw new GitError('Refusing to remove a path outside the worktree base.', 'PATH_ESCAPE');
  await git(workspaceRoot, ['worktree', 'remove', ...(force ? ['--force'] : []), '--', relative(workspaceRoot, target)]);
}

export async function listWorktrees(workspaceRoot) {
  const out = await git(workspaceRoot, ['worktree', 'list', '--porcelain']);
  return out.split('\n\n').filter(Boolean).map(block => {
    const lines = Object.fromEntries(block.split('\n').map(line => [line.split(' ')[0], line.slice(line.indexOf(' ') + 1)]));
    return { path: lines.worktree, branch: lines.branch?.replace('refs/heads/', '') ?? null };
  });
}

export async function pruneWorktrees(workspaceRoot) {
  await git(workspaceRoot, ['worktree', 'prune']);
}
