import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { spawn } from 'node-pty';

export class ProviderError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const isWindows = process.platform === 'win32';
const WIN_SCRIPT = /\.(cmd|bat)$/i;
// Characters cmd.exe would interpret. Arguments passed through a .cmd shim must not contain them.
const CMD_META = /[&|<>^%!"\r\n()]/;

/** Find an executable on PATH (with PATHEXT on Windows) or validate an absolute override. */
export function locateExecutable(name, { override, env = process.env } = {}) {
  const wanted = override || name;
  if (override && !isAbsolute(override)) throw new ProviderError('INVALID_EXECUTABLE', 'Executable override must be an absolute path.');
  const exts = isWindows ? ['', ...(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)] : [''];
  const bases = isAbsolute(wanted)
    ? [wanted]
    : (env.PATH || env.Path || '').split(delimiter).filter(Boolean).map(dir => resolve(dir, wanted));
  for (const base of bases) {
    for (const ext of exts) {
      const candidate = base + ext;
      try {
        if (!statSync(candidate).isFile()) continue;
        if (isWindows) { if (!/\.(exe|cmd|bat|com)$/i.test(candidate)) continue; }
        else accessSync(candidate, constants.X_OK);
        return candidate;
      } catch { /* try next */ }
    }
  }
  return null;
}

/** Turn {executable,args} into what node-pty should spawn. No shell is used except cmd.exe for .cmd shims, with metacharacter-free arguments only. */
/**
 * npm on Windows installs CLIs as .cmd shims that call `node <package>/bin/x.js`.
 * Resolve the script so we can launch node directly and never involve cmd.exe.
 */
export function resolveNpmShim(cmdPath, readFile = readFileSync) {
  try {
    const text = readFile(cmdPath, 'utf8');
    const match = text.match(/"%(?:~)?dp0%?\\?([^"%]+\.(?:c|m)?js)"/i);
    if (!match) return null;
    const script = join(dirname(cmdPath), match[1].replace(/\\/g, '/'));
    return existsSync(script) ? script : null;
  } catch {
    return null;
  }
}

export function spawnSpec(executable, args, env = process.env, { platformWindows = isWindows } = {}) {
  if (platformWindows && WIN_SCRIPT.test(executable)) {
    const script = resolveNpmShim(executable);
    if (script) return { file: process.execPath, args: [script, ...args] };
    const unsafe = args.find(arg => CMD_META.test(arg));
    if (unsafe !== undefined) throw new ProviderError('UNSAFE_ARGUMENT', 'Argument contains characters that cannot be passed safely to a .cmd launcher.');
    return { file: env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', executable, ...args] };
  }
  return { file: executable, args };
}

export function canPassArgs(executable, args) {
  try { spawnSpec(executable, args); return true; } catch { return false; }
}

/** Run a short non-interactive command in a PTY and capture output (used for status/help probes). */
export function runCapture(executable, args, { env, cwd, timeoutMs = 15000 } = {}) {
  return new Promise(resolvePromise => {
    let output = '';
    let done = false;
    let terminal;
    try {
      const spec = spawnSpec(executable, args, env);
      terminal = spawn(spec.file, spec.args, { cols: 200, rows: 40, cwd: cwd || process.cwd(), env });
    } catch (error) {
      resolvePromise({ exitCode: -1, output: '', error: error.message });
      return;
    }
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try { terminal.kill(); } catch { /* already gone */ }
      resolvePromise({ exitCode: -1, output, timedOut: true });
    }, timeoutMs);
    terminal.onData(data => { output = (output + data).slice(-20000); });
    terminal.onExit(({ exitCode }) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolvePromise({ exitCode, output });
    });
  });
}

/** Copy of parent env minus variables that would bypass per-connection authentication. */
export function scrubbedEnv(base, names) {
  const env = { ...base, TERM: 'xterm-256color', COLORTERM: 'truecolor' };
  for (const name of names) delete env[name];
  return env;
}
