import { execFile } from 'node:child_process';

export class GitError extends Error {
  constructor(message, code = 'GIT_ERROR') { super(message); this.code = code; }
}

/** Run git directly (no shell). */
export function git(cwd, args, { timeoutMs = 20000, maxBuffer = 8 * 1024 * 1024, okCodes = [0] } = {}) {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, timeout: timeoutMs, maxBuffer, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } },
      (error, stdout, stderr) => {
        if (error && okCodes.includes(error.code)) { resolve(stdout); return; }
        if (error) {
          if (error.code === 'ENOENT') reject(new GitError('Git is not installed or not on PATH.', 'GIT_NOT_FOUND'));
          else reject(new GitError((stderr || error.message).trim().split('\n').slice(-3).join(' ')));
          return;
        }
        resolve(stdout);
      });
  });
}

export async function inspectRepository(rootPath) {
  try {
    const top = (await git(rootPath, ['rev-parse', '--show-toplevel'])).trim();
    let defaultBranch = null;
    try { defaultBranch = (await git(rootPath, ['symbolic-ref', '--short', 'HEAD'])).trim(); } catch { /* detached */ }
    let hasCommits = true;
    try { await git(rootPath, ['rev-parse', '--verify', 'HEAD']); } catch { hasCommits = false; }
    return { isGitRepository: true, topLevel: top, defaultBranch, hasCommits };
  } catch (error) {
    if (error.code === 'GIT_NOT_FOUND') throw error;
    return { isGitRepository: false, topLevel: null, defaultBranch: null, hasCommits: false };
  }
}

export async function currentBranch(cwd) {
  try { return (await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim(); } catch { return null; }
}

/** Parse `git status --porcelain=v1 -z`. */
export function parsePorcelain(output) {
  const entries = output.split('\0').filter(Boolean);
  const files = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const status = entry.slice(0, 2);
    const path = entry.slice(3);
    if (status[0] === 'R' || status[0] === 'C') i += 1; // skip original path
    files.push({ path, status: status.trim() || status, untracked: status === '??' });
  }
  return files;
}

export async function status(cwd) {
  const [porcelain, branch] = await Promise.all([git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all']), currentBranch(cwd)]);
  const files = parsePorcelain(porcelain);
  let stat = '';
  try { stat = (await git(cwd, ['diff', 'HEAD', '--shortstat'])).trim(); } catch { /* no commits */ }
  return { branch, files, changedCount: files.length, dirty: files.length > 0, shortStat: stat };
}

export async function fileDiff(cwd, file) {
  const current = await status(cwd);
  const entry = current.files.find(f => f.path === file);
  if (!entry) throw new GitError('File is not in the changed-file list.', 'FILE_NOT_CHANGED');
  if (entry.untracked) {
    // `git diff --no-index` exits 1 when files differ.
    const out = await git(cwd, ['diff', '--no-index', '--', process.platform === 'win32' ? 'NUL' : '/dev/null', file], { okCodes: [0, 1] }).catch(() => null);
    return { file, untracked: true, diff: out || `(new untracked file: ${file})` };
  }
  return { file, untracked: false, diff: await git(cwd, ['diff', 'HEAD', '--', file]) };
}
