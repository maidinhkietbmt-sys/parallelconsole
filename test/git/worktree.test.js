import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileDiff, status } from '../../src/git/git-service.js';
import { branchName, createWorktree, isContained, plan, removeWorktree, slugify, worktreeBase, worktreePath, worktreePathProblem } from '../../src/git/worktree-service.js';
import { tempDir } from '../helpers.js';

test('slug is ASCII-safe, bounded and deterministic', () => {
  assert.equal(slugify('Add rate-limit tests!'), 'add-rate-limit-tests');
  assert.equal(slugify('Thêm kiểm thử đăng nhập'), 'them-kiem-thu-dang-nhap');
  assert.equal(slugify('../../etc/passwd ~^:?*[\\'), 'etc-passwd');
  assert.equal(slugify('!!!'), 'task');
  assert.ok(slugify('x'.repeat(200)).length <= 40);
  assert.equal(branchName('Add rate-limit tests', 'a12b9999-0000'), 'pac/add-rate-limit-tests/a12b');
  execFileSync('git', ['check-ref-format', '--branch', branchName('a..b @{x} lock.lock', 'zz')]);
});

test('containment check rejects escapes', () => {
  const base = '/repo/.parallel-ai-console/worktrees';
  assert.equal(isContained(base, `${base}/session-1`), true);
  assert.equal(isContained(base, base), false);
  assert.equal(isContained(base, '/repo/other'), false);
  assert.equal(isContained(base, `${base}/../../x`), false);
  assert.equal(isContained(worktreeBase('/repo'), worktreePath('/repo', '../../evil')), true);
  assert.match(worktreePath('/repo', 'ABCDEF12-3456-7890-abcd-ef1234567890'), /[\\/]s-abcdef12$/, 'short folder name');
  assert.equal(worktreePathProblem('C:\\code\\app', 'win32'), null);
  assert.match(worktreePathProblem(`C:\\${'x'.repeat(200)}`, 'win32'), /too long|characters/);
  assert.equal(worktreePathProblem(`/${'x'.repeat(300)}`, 'linux'), null);
});

test('creates, inspects and removes a worktree', async () => {
  const repo = tempDir('pac-repo-');
  const g = (...args) => execFileSync('git', args, { cwd: repo });
  g('init', '-q', '-b', 'main');
  g('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const p = plan(repo, 'Add tests', 'abcd1234');
  await createWorktree(repo, p);
  assert.ok(existsSync(p.worktreePath));
  writeFileSync(join(p.worktreePath, 'new.txt'), 'hello\n');
  const st = await status(p.worktreePath);
  assert.equal(st.branch, 'pac/add-tests/abcd');
  assert.equal(st.changedCount, 1);
  const diff = await fileDiff(p.worktreePath, 'new.txt');
  assert.match(diff.diff, /\+hello/);
  await assert.rejects(fileDiff(p.worktreePath, '../secret'), /changed-file list/);
  // main repo stays clean (worktree dir excluded)
  assert.equal((await status(repo)).changedCount, 0);
  await removeWorktree(repo, p.worktreePath, { force: true });
  assert.equal(existsSync(p.worktreePath), false);
  await assert.rejects(removeWorktree(repo, repo), /outside the worktree base/);
});
