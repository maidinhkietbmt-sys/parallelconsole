import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileDiff, parsePorcelain, status, workingTreePatch } from '../../src/git/git-service.js';
import { tempDir } from '../helpers.js';

function runGit(cwd, args, input) {
  return execFileSync('git', args, { cwd, input, encoding: 'utf8' });
}

function createRepo(t) {
  const cwd = tempDir('pac-git-');
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => runGit(cwd, args);
  git('init', '-q', '-b', 'main');
  git('config', 'core.autocrlf', 'false');
  git('config', 'core.precomposeunicode', 'true');
  git('config', 'status.renames', 'true');
  return {
    cwd,
    git,
    write: (file, text) => writeFileSync(join(cwd, file), text),
    commit: () => {
      git('add', '--all');
      git('-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base');
    },
  };
}

test('status and file diff preserve spaces, Unicode and a leading dash', async t => {
  const { cwd, write, commit } = createRepo(t);
  const names = ['with spaces.txt', 't\u00e0i li\u1ec7u.md', '-x.txt'];
  for (const name of names) write(name, 'before\n');
  commit();
  for (const name of names) write(name, 'after\n');

  const current = await status(cwd);
  assert.deepEqual(current.files.map(entry => entry.path).sort(), names.toSorted());
  for (const name of names) {
    const result = await fileDiff(cwd, name);
    assert.equal(result.file, name);
    assert.equal(result.untracked, false);
    assert.match(result.diff, /^-before$/m);
    assert.match(result.diff, /^\+after$/m);
  }
});

test('porcelain and file diff use the staged rename destination', async t => {
  const { cwd, git, write, commit } = createRepo(t);
  write('a.txt', 'line one\nline two\nline three\nline four\n');
  commit();
  git('mv', '--', 'a.txt', 'b.txt');
  write('b.txt', 'line one\nline two\nline three\nline four\nextra\n');
  git('add', '--', 'b.txt');

  const entries = parsePorcelain(git('status', '--porcelain=v1', '-z', '--untracked-files=all'));
  assert.deepEqual(entries, [{ path: 'b.txt', status: 'R', untracked: false }]);
  assert.deepEqual((await status(cwd)).files, entries);
  const { diff } = await fileDiff(cwd, 'b.txt');
  assert.match(diff, /^rename from a\.txt$/m);
  assert.match(diff, /^rename to b\.txt$/m);
  assert.match(diff, /^\+extra$/m);
});

test('a deleted tracked file has a removal diff', async t => {
  const { cwd, write, commit } = createRepo(t);
  write('delete.txt', 'remove me\n');
  commit();
  rmSync(join(cwd, 'delete.txt'));

  assert.deepEqual((await status(cwd)).files, [{ path: 'delete.txt', status: 'D', untracked: false }]);
  const { diff } = await fileDiff(cwd, 'delete.txt');
  assert.match(diff, /^deleted file mode /m);
  assert.match(diff, /^-remove me$/m);
});

test('untracked files in new directories are listed and diffed by full path', async t => {
  const { cwd, write, commit } = createRepo(t);
  write('base.txt', 'base\n');
  commit();
  mkdirSync(join(cwd, 'new dir'));
  write('new dir/child.txt', 'nested content\n');
  write('-', 'literal dash content\n');

  assert.deepEqual((await status(cwd)).files, [
    { path: '-', status: '??', untracked: true },
    { path: 'new dir/child.txt', status: '??', untracked: true },
  ]);
  const result = await fileDiff(cwd, 'new dir/child.txt');
  assert.equal(result.untracked, true);
  assert.match(result.diff, /^new file mode /m);
  assert.match(result.diff, /^\+nested content$/m);
  assert.match((await fileDiff(cwd, '-')).diff, /^\+literal dash content$/m);
});

test('the whole patch applies to a fresh clone of the base commit', async t => {
  const { cwd, git, write, commit } = createRepo(t);
  write('modify.txt', 'before\n');
  write('delete.txt', 'remove me\n');
  write('old name.txt', 'rename me\n');
  commit();
  const cloneDir = tempDir('pac-git-clone-');
  t.after(() => rmSync(cloneDir, { recursive: true, force: true }));
  git('clone', '-q', '-c', 'core.autocrlf=false', '--', cwd, cloneDir);

  git('config', 'diff.noprefix', 'true');
  write('modify.txt', 'after\n');
  rmSync(join(cwd, 'delete.txt'));
  git('mv', '--', 'old name.txt', 'new name.txt');
  write('staged.txt', 'staged addition\n');
  git('add', '--', 'staged.txt');
  write('-', 'untracked addition\n');

  const { patch, files, bytes } = await workingTreePatch(cwd);
  assert.equal(files, 5);
  assert.equal(bytes, Buffer.byteLength(patch));
  assert.match(patch, /^\+after$/m);
  assert.match(patch, /^-remove me$/m);
  assert.match(patch, /^rename to new name\.txt$/m);
  assert.match(patch, /^\+staged addition$/m);
  assert.match(patch, /^\+untracked addition$/m);
  runGit(cloneDir, ['apply', '--check', '-'], patch);
});

test('status and patch work before the first commit', async t => {
  const { cwd, git, write } = createRepo(t);
  write('first.txt', 'first untracked file\n');
  assert.deepEqual((await status(cwd)).files, [{ path: 'first.txt', status: '??', untracked: true }]);
  write('staged.txt', 'first staged file\n');
  git('add', '--', 'staged.txt');

  const { patch, files } = await workingTreePatch(cwd);
  assert.equal(files, 2);
  assert.match(patch, /^\+first untracked file$/m);
  assert.match(patch, /^\+first staged file$/m);
  assert.match((await fileDiff(cwd, 'staged.txt')).diff, /^\+first staged file$/m);
});
