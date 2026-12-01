import assert from 'node:assert/strict';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { antigravityAdapter } from '../../src/providers/antigravity.js';
import { claudeAdapter } from '../../src/providers/claude.js';
import { CODEX_MODES, codexAdapter } from '../../src/providers/codex.js';
import { locateExecutable, scrubbedEnv } from '../../src/providers/exec.js';
import { tempDir } from '../helpers.js';

const connection = (provider, options = {}) => ({ id: 'c1', provider, configDir: '/data/connections/c1', options: { executableOverride: null, defaultModel: null, defaultMode: null, defaultEffort: null, ...options } });

test('codex command, env and isolation', () => {
  const env = codexAdapter.getEnvironment({ connection: connection('codex'), env: { PATH: '/bin', OPENAI_API_KEY: 'secret', CODEX_HOME: '/other' } });
  assert.equal(env.CODEX_HOME, '/data/connections/c1');
  assert.equal(env.OPENAI_API_KEY, undefined);
  const cmd = codexAdapter.getCommand({ connection: connection('codex', { defaultModel: 'gpt-5' }), session: { providerOptions: { effort: 'high' } }, prompt: 'do it' });
  assert.deepEqual(cmd.args, ['-c', 'cli_auth_credentials_store="file"', '-m', 'gpt-5', '-c', 'model_reasoning_effort="high"']);
  assert.equal(cmd.prompt, 'do it');
  const unattended = codexAdapter.getCommand({ connection: connection('codex', { defaultMode: 'workspace-write' }), session: {}, prompt: null });
  assert.deepEqual(unattended.args.slice(-4), ['--sandbox', 'workspace-write', '--ask-for-approval', 'never']);
  const bogus = codexAdapter.getCommand({ connection: connection('codex'), session: { providerOptions: { mode: '--dangerously-bypass-approvals-and-sandbox' } }, prompt: null });
  assert.deepEqual(bogus.args, ['-c', 'cli_auth_credentials_store="file"'], 'unknown modes pass no flags');
  assert.ok(!Object.values(CODEX_MODES).flat().some(a => /dangerously|bypass/.test(a)), 'no mode disables the sandbox');
  assert.deepEqual(codexAdapter.getLoginCommand({ mode: 'device' }).args.slice(-2), ['login', '--device-auth']);
  assert.equal(codexAdapter.authenticationIsolation, 'independent-config-directory');
});

test('claude uses CLAUDE_CONFIG_DIR, validated mode and probed auth subcommand', () => {
  const env = claudeAdapter.getEnvironment({ connection: connection('claude'), env: { ANTHROPIC_API_KEY: 'x' } });
  assert.equal(env.CLAUDE_CONFIG_DIR, '/data/connections/c1');
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  const cmd = claudeAdapter.getCommand({ connection: connection('claude'), session: { providerOptions: { mode: 'plan', model: 'opus' } } });
  assert.deepEqual(cmd.args, ['--model', 'opus', '--permission-mode', 'plan']);
  assert.deepEqual(claudeAdapter.getCommand({ connection: connection('claude'), session: { providerOptions: { mode: 'bypassPermissions' } } }).args, []);
  assert.deepEqual(claudeAdapter.getLoginCommand({ caps: { authSubcommand: true } }).args, ['auth', 'login']);
  assert.deepEqual(claudeAdapter.getLoginCommand({ caps: { authSubcommand: false } }).args, []);
  assert.equal(claudeAdapter.getLogoutCommand({ caps: { authSubcommand: false } }), null);
});

test('antigravity is experimental and passes no unverified flags', () => {
  assert.equal(antigravityAdapter.authenticationIsolation, 'experimental');
  assert.deepEqual(antigravityAdapter.getCommand({ connection: connection('antigravity'), session: { providerOptions: { model: 'x' } } }).args, []);
  assert.equal(antigravityAdapter.getStatusCommand(), null);
});

test('executable detection via PATH and override', () => {
  if (process.platform === 'win32') return;
  const dir = tempDir();
  const exe = join(dir, 'codex');
  writeFileSync(exe, '#!/bin/sh\n');
  chmodSync(exe, 0o755);
  assert.equal(locateExecutable('codex', { env: { PATH: dir } }), exe);
  assert.equal(locateExecutable('codex', { env: { PATH: '/nonexistent' } }), null);
  assert.equal(locateExecutable('codex', { override: exe, env: {} }), exe);
  assert.throws(() => locateExecutable('codex', { override: 'relative/codex', env: {} }), /absolute/);
  assert.equal(codexAdapter.detectExecutable({ connection: null, env: { PATH: '/nope', PARALLEL_AI_CODEX: exe } }), exe);
});

test('scrubbed env removes credentials', () => {
  const env = scrubbedEnv({ A: '1', SECRET: 's' }, ['SECRET']);
  assert.equal(env.SECRET, undefined);
  assert.equal(env.A, '1');
});

test('npm .cmd shim resolves to a direct node launch (no cmd.exe)', async () => {
  const { mkdirSync } = await import('node:fs');
  const { resolveNpmShim, spawnSpec } = await import('../../src/providers/exec.js');
  const dir = tempDir();
  mkdirSync(join(dir, 'node_modules', '@openai', 'codex', 'bin'), { recursive: true });
  writeFileSync(join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js'), '');
  const shim = join(dir, 'codex.cmd');
  writeFileSync(shim, '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n');
  assert.equal(resolveNpmShim(shim), join(dir, 'node_modules/@openai/codex/bin/codex.js'));
  const spec = spawnSpec(shim, ['-c', 'cli_auth_credentials_store="file"', 'login'], {}, { platformWindows: true });
  assert.equal(spec.file, process.execPath);
  assert.deepEqual(spec.args.slice(1), ['-c', 'cli_auth_credentials_store="file"', 'login']);
  // Unknown shim format with metacharacters is refused rather than passed to a shell.
  const other = join(dir, 'other.cmd');
  writeFileSync(other, '@echo off\r\nsomething.exe %*\r\n');
  assert.throws(() => spawnSpec(other, ['a&b'], {}, { platformWindows: true }), /cannot be passed safely/);
  assert.deepEqual(spawnSpec(other, ['safe'], { ComSpec: 'cmd.exe' }, { platformWindows: true }), { file: 'cmd.exe', args: ['/d', '/s', '/c', other, 'safe'] });
});
