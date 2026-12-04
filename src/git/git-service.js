import { execFile } from 'node:child_process';

export class GitError extends Error {
  constructor(message, code = 'GIT_ERROR') { super(message); this.code = code; }
}

/** Run git directly (no shell). */
export function git(cwd, args, { timeoutMs = 20000, maxBuffer = 8 * 1024 * 1024, okCodes = [0] } = {}) {
  return new Promise((resolve, reject) => {
    // GIT_OPTIONAL_LOCKS=0: the 15 s status poll must never take index.lock while an agent is committing.
    // GIT_LITERAL_PATHSPECS=1: file names reported by git (and chosen by agents) are never read as pathspec magic.
    execFile('git', args, { cwd, timeout: timeoutMs, maxBuffer, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '1', LC_ALL: 'C' } },
      (error, stdout, stderr) => {
        if (error && okCodes.includes(error.code)) { resolve(stdout); return; }
        if (error) {
          if (error.code === 'ENOENT') reject(new GitError('Git is not installed or not on PATH.', 'GIT_NOT_FOUND'));
          else reject(new GitError((stderr || error.message).trim().split('\n').slice(-3).join(' ')));
          return;
        }
        resolve(stdout);
      }).stdin?.end();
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

function parseStatusEntries(output) {
  const entries = output.split('\0').filter(Boolean);
  const files = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const status = entry.slice(0, 2);
    const path = entry.slice(3);
    // NUL-delimited rename and copy records put the destination first.
    const originalPath = /[RC]/.test(status) ? entries[++i] : undefined;
    files.push({ path, status: status.trim() || status, untracked: status === '??', originalPath });
  }
  return files;
}

/** Parse `git status --porcelain=v1 -z`. */
export function parsePorcelain(output) {
  return parseStatusEntries(output).map(({ path, status, untracked }) => ({ path, status, untracked }));
}

function readPorcelain(cwd) {
  return git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
}

export async function status(cwd) {
  const [porcelain, branch] = await Promise.all([readPorcelain(cwd), currentBranch(cwd)]);
  const files = parsePorcelain(porcelain);
  let stat = '';
  try { stat = (await git(cwd, ['diff', 'HEAD', '--shortstat'])).trim(); } catch { /* no commits */ }
  return { branch, files, changedCount: files.length, dirty: files.length > 0, shortStat: stat };
}

async function diffBase(cwd) {
  try {
    return (await git(cwd, ['rev-parse', '--verify', 'HEAD'])).trim();
  } catch {
    return (await git(cwd, ['hash-object', '-t', 'tree', '--stdin'])).trim();
  }
}

async function untrackedDiff(cwd, file, flags = [], options = {}) {
  // Git recognizes /dev/null as the missing side of a diff on Windows too.
  const isDash = file === '-';
  // A bare dash means stdin to --no-index, even after the option separator.
  const path = isDash ? './-' : file;
  const pathFlags = isDash ? ['--no-color', '--src-prefix=a/', '--dst-prefix=b/'] : [];
  const diff = await git(cwd, ['diff', '--no-index', ...flags, ...pathFlags, '--', '/dev/null', path], { ...options, okCodes: [0, 1] });
  if (!isDash) return diff;
  // git apply rejects the dot component in the paths emitted for ./-.
  return diff.replace(/^diff --git a\/\.\/- b\/\.\/-$/m, 'diff --git a/- b/-')
    .replace(/^\+\+\+ b\/\.\/-$/m, '+++ b/-');
}

export async function fileDiff(cwd, file) {
  const entry = parseStatusEntries(await readPorcelain(cwd)).find(f => f.path === file);
  if (!entry) throw new GitError('File is not in the changed-file list.', 'FILE_NOT_CHANGED');
  if (entry.untracked) {
    const out = await untrackedDiff(cwd, file, ['--no-ext-diff', '--no-textconv']).catch(() => null);
    return { file, untracked: true, diff: out || `(new untracked file: ${file})` };
  }
  const paths = entry.originalPath ? [entry.originalPath, file] : [file];
  // Never run diff drivers or textconv filters from the repository's own config (agents can edit it).
  const diff = await git(cwd, ['diff', '--no-ext-diff', '--no-textconv', '--find-renames', await diffBase(cwd), '--', ...paths]);
  return { file, untracked: false, diff };
}

export const PATCH_LIMIT = 20 * 1024 * 1024;
const PATCH_FLAGS = ['--binary', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/'];

/**
 * Whole working-tree change set as one patch (tracked changes vs HEAD plus untracked files),
 * suitable for `git apply`. Read-only: the index and working tree are never touched.
 */
export async function workingTreePatch(cwd) {
  const current = await status(cwd);
  const parts = [];
  let size = 0;
  const add = text => {
    if (!text) return;
    size += Buffer.byteLength(text);
    if (size > PATCH_LIMIT) throw new GitError('Patch is larger than 20 MB; export it with git directly.', 'PATCH_TOO_LARGE');
    parts.push(text.endsWith('\n') ? text : `${text}\n`);
  };
  const options = { maxBuffer: PATCH_LIMIT + 1024 };
  add(await git(cwd, ['diff', ...PATCH_FLAGS, '--find-renames', await diffBase(cwd), '--'], options));
  const untracked = current.files.filter(f => f.untracked);
  if (untracked.length > 500) throw new GitError('More than 500 untracked files; export them with git directly.', 'PATCH_TOO_LARGE');
  for (const f of untracked) {
    add(await untrackedDiff(cwd, f.path, PATCH_FLAGS, options));
  }
  return { patch: parts.join(''), files: current.files.length, branch: current.branch, bytes: size };
}
