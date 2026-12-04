import { randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, statSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
import { spawn as ptySpawn } from 'node-pty';
import { getProvider } from '../providers/index.js';
import { canPassArgs, ensureSpawnHelper, ProviderError, spawnSpec } from '../providers/exec.js';
import { ACTIVE, INPUT_STATES, transition } from './state-machine.js';
import { exitText, SessionWorkflow } from './workflow.js';

const now = () => new Date().toISOString();
const clampSize = (v, fallback, max) => (Number.isInteger(v) ? Math.min(max, Math.max(2, v)) : fallback);

export class AppError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/**
 * Owns PTY processes. Sessions: one process per session, many sessions per connection.
 * Connection terminals: one login/logout terminal per connection.
 */
export class SessionManager {
  constructor({ store, config, emit, spawn = ptySpawn }) {
    this.store = store;
    this.config = config;
    this.emit = emit;
    this.spawn = spawn;
    this.runtime = new Map(); // sessionId -> runtime
    this.connectionTerminals = new Map(); // connectionId -> runtime
    if (spawn === ptySpawn) ensureSpawnHelper();
    this.logDir = join(config.dataDir, 'logs');
    mkdirSync(this.logDir, { recursive: true, mode: 0o700 });
    // Processes do not survive a server restart; record that truthfully.
    for (const session of store.list('sessions')) {
      if (ACTIVE.has(session.state) || session.state === 'queued') {
        session.state = session.state === 'queued' ? 'draft' : 'stopped';
        session.endedAt ??= now();
        session.note = 'Interrupted by dashboard restart';
        if (session.workflow && session.workflow.phase !== 'ended') Object.assign(session.workflow, { phase: 'ended', detail: null, since: session.endedAt });
      }
    }
    if (store.exists) store.save();
  }

  // ---------- helpers ----------
  resolveLaunch(connection, { executableOnly = false } = {}) {
    if (!connection) throw new AppError('NOT_FOUND', 'Connection not found.');
    if (connection.enabled === false) throw new AppError('CONNECTION_DISABLED', 'This connection is disabled.');
    const provider = getProvider(connection.provider);
    const executable = provider.detectExecutable({ connection, env: this.config.env });
    if (!executable) {
      throw new AppError('EXECUTABLE_NOT_FOUND', `${provider.displayName} CLI (${provider.executableName}) was not found. Install it or set an executable path on the connection.`);
    }
    if (executableOnly) return { provider, executable };
    if (connection.configDir) mkdirSync(connection.configDir, { recursive: true, mode: 0o700 });
    const env = provider.getEnvironment({ connection, env: this.config.env });
    return { provider, executable, env };
  }

  setState(session, to, extra = {}) {
    session.state = transition(session.state, to);
    Object.assign(session, extra, { updatedAt: now() });
    this.store.save();
    this.emit('session.updated', { session: this.publicSession(session) });
  }

  publicSession(session) {
    const rt = this.runtime.get(session.id);
    return { ...session, runId: rt?.runId ?? null, pid: rt?.pid ?? null };
  }

  writeLog(rt, data) {
    if (!rt.logStream || rt.logBytes > this.config.logLimit) return;
    rt.logBytes += Buffer.byteLength(data);
    if (rt.logBytes > this.config.logLimit) {
      rt.logStream.write('\n[parallel-ai-console] log size limit reached; further output is only kept in memory.\n');
      return;
    }
    rt.logStream.write(data);
  }

  // ---------- sessions ----------
  start(sessionId, { cols, rows, sendPrompt = true } = {}) {
    const session = this.store.get('sessions', sessionId);
    if (!session) throw new AppError('NOT_FOUND', 'Session not found.');
    if (this.runtime.has(session.id) || ACTIVE.has(session.state)) throw new AppError('SESSION_ACTIVE', 'Session is already running.');
    const connection = this.store.get('connections', session.connectionId);
    const workspace = this.store.get('workspaces', session.workspaceId);
    const task = this.store.get('tasks', session.taskId);
    if (!workspace) throw new AppError('NOT_FOUND', 'Workspace not found.');
    const cwd = session.worktreePath || workspace.rootPath;
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new AppError('CWD_MISSING', 'Working directory does not exist or is not accessible.');
    const { provider, executable, env } = this.resolveLaunch(connection);

    // Build the whole command before any state change, so a failure here cannot leave
    // the session stuck in "starting" (which would block every later start).
    const prompt = sendPrompt && provider.getCapabilities().initialPrompt ? buildPrompt(task, session) : null;
    const command = provider.getCommand({ connection, session, prompt });
    let args = command.args;
    let promptNote = null;
    if (command.prompt) {
      if (canPassArgs(executable, [...args, command.prompt])) args = [...args, command.prompt];
      else promptNote = 'Task prompt was not passed on the command line because it contains characters a Windows .cmd launcher cannot take safely. Use "Send task prompt" on the card.';
    }

    this.setState(session, 'queued');
    this.setState(session, 'starting', { startedAt: now(), endedAt: null, exitCode: null, note: null });

    const historyPath = join(this.logDir, `${session.id}.log`);
    const rt = { runId: randomUUID(), history: '', logBytes: 0, logStream: null, killTimer: null };
    try {
      if (existsSync(historyPath) && statSync(historyPath).size > this.config.logLimit) truncateSync(historyPath, 0);
      rt.logBytes = existsSync(historyPath) ? statSync(historyPath).size : 0;
      rt.logStream = createWriteStream(historyPath, { flags: 'a', mode: 0o600 });
      rt.logStream.on('error', () => { rt.logStream = null; });
    } catch { rt.logStream = null; /* logging is best effort; the terminal still runs */ }
    this.writeLog(rt, `\n===== run ${rt.runId} · ${now()} · ${provider.displayName} =====\n`);

    let terminal;
    try {
      const spec = spawnSpec(executable, args, env);
      terminal = this.spawn(spec.file, spec.args, {
        name: 'xterm-256color', cols: clampSize(cols, 100, 500), rows: clampSize(rows, 30, 200), cwd, env,
      });
    } catch (error) {
      if (!(error instanceof ProviderError)) console.error(`[session ${session.id}] spawn failed:`, error.message);
      rt.logStream?.end();
      this.setState(session, 'failed', { endedAt: now(), note: error instanceof ProviderError ? error.message : 'Process could not be started.' });
      throw new AppError('SPAWN_FAILED', error instanceof ProviderError ? error.message : 'Process could not be started.');
    }
    rt.terminal = terminal;
    rt.pid = terminal.pid;
    rt.workflow = new SessionWorkflow({
      cols: clampSize(cols, 100, 500), rows: clampSize(rows, 30, 200), previous: session.workflow,
      onChange: (workflow, { phaseChanged }) => this.workflowChanged(session.id, rt, workflow, phaseChanged),
    });
    session.workflow = rt.workflow.workflow;
    this.runtime.set(session.id, rt);
    this.setState(session, 'running', { historyPath });
    if (promptNote) this.pushOutput(session.id, rt, `\x1b[33m[parallel-ai-console] ${promptNote}\x1b[0m\r\n`);

    terminal.onData(data => this.pushOutput(session.id, rt, data));
    terminal.onExit(({ exitCode, signal }) => {
      clearTimeout(rt.killTimer);
      this.runtime.delete(session.id);
      this.writeLog(rt, `\n===== exit ${exitCode}${signal ? ` signal ${signal}` : ''} · ${now()} =====\n`);
      rt.logStream?.end();
      const current = this.store.get('sessions', session.id);
      if (!current) return;
      const to = current.state === 'stopping' ? 'stopped' : exitCode === 0 && !signal ? 'exited' : 'failed';
      current.workflow = rt.workflow.end(exitText(exitCode, to === 'stopped'));
      this.setState(current, to, { exitCode, endedAt: now() });
    });
    return { runId: rt.runId };
  }

  pushOutput(sessionId, rt, data) {
    rt.history = (rt.history + data).slice(-this.config.historyLimit);
    this.writeLog(rt, data);
    rt.workflow?.feed(data);
    this.emit('session.output', { sessionId, runId: rt.runId, data });
  }

  stop(sessionId) {
    const session = this.store.get('sessions', sessionId);
    const rt = this.runtime.get(sessionId);
    if (!session || !rt?.terminal) throw new AppError('NOT_RUNNING', 'Session is not running.');
    if (session.state === 'stopping') return;
    this.setState(session, 'stopping');
    const term = rt.terminal;
    try { term.kill(process.platform === 'win32' ? undefined : 'SIGHUP'); } catch { /* exited */ }
    rt.killTimer = setTimeout(() => {
      // Only the PTY we spawned for this session is force-killed.
      if (this.runtime.get(sessionId) === rt) { try { term.kill(process.platform === 'win32' ? undefined : 'SIGKILL'); } catch { /* gone */ } }
    }, 2000);
    rt.killTimer.unref?.();
  }

  input(sessionId, runId, data) {
    const session = this.store.get('sessions', sessionId);
    const rt = this.runtime.get(sessionId);
    if (!session || !rt || rt.runId !== runId || !INPUT_STATES.has(session.state)) {
      throw new AppError('STALE_SESSION', 'Session is not accepting input (stopped or a newer run exists).');
    }
    rt.terminal.write(data);
  }

  resize(sessionId, runId, cols, rows) {
    const rt = this.runtime.get(sessionId);
    if (rt && rt.runId === runId) { try { rt.terminal.resize(cols, rows); } catch { /* exited */ } rt.workflow?.resize(cols, rows); }
  }

  /**
   * The agent's screen shows a new phase or step. An approval prompt moves the session to
   * waiting_input (and back), so every client sees "waiting for you" without reading the terminal.
   */
  workflowChanged(sessionId, rt, workflow, phaseChanged) {
    const session = this.store.get('sessions', sessionId);
    if (!session || this.runtime.get(sessionId) !== rt) return;
    session.workflow = workflow;
    const want = workflow.phase === 'approval' ? 'waiting_input' : 'running';
    if (phaseChanged && INPUT_STATES.has(session.state) && session.state !== want) {
      this.setState(session, want);
      this.onWorkflowPhase?.(session, workflow);
      return;
    }
    if (phaseChanged) this.store.save();
    this.emit('session.updated', { session: this.publicSession(session) });
  }

  replay() {
    const out = [];
    for (const [sessionId, rt] of this.runtime) out.push({ sessionId, runId: rt.runId, data: rt.history });
    for (const [connectionId, rt] of this.connectionTerminals) out.push({ connectionId, runId: rt.runId, data: rt.history, action: rt.action, state: rt.state });
    return out;
  }

  isActive(sessionId) { return this.runtime.has(sessionId); }

  // ---------- connection terminals (login / logout) ----------
  async startConnectionTerminal(connectionId, action, { mode, cols, rows } = {}) {
    const connection = this.store.get('connections', connectionId);
    const existing = this.connectionTerminals.get(connectionId);
    if (existing?.state === 'running') throw new AppError('SESSION_ACTIVE', 'A sign-in terminal is already open for this connection.');
    const { provider, executable, env } = this.resolveLaunch(connection);
    const caps = provider.probe ? await provider.probe({ executable, env }) : null;
    const command = action === 'login' ? provider.getLoginCommand({ connection, mode, caps }) : provider.getLogoutCommand({ connection, caps });
    if (!command) throw new AppError('UNSUPPORTED', `${provider.displayName} has no supported ${action} command.`);
    if (mode === 'device' && !provider.getCapabilities(caps).deviceLogin) throw new AppError('UNSUPPORTED', 'Device-code sign-in is not supported by this provider.');
    const spec = spawnSpec(executable, command.args, env);
    let terminal;
    try {
      terminal = this.spawn(spec.file, spec.args, {
        name: 'xterm-256color', cols: clampSize(cols, 100, 500), rows: clampSize(rows, 24, 200),
        cwd: connection.configDir || this.config.dataDir, env,
      });
    } catch {
      throw new AppError('SPAWN_FAILED', `${provider.displayName} ${action} terminal could not be started.`);
    }
    const rt = { runId: randomUUID(), terminal, history: '', action, state: 'running', exitCode: null };
    this.connectionTerminals.set(connectionId, rt);
    const announce = () => this.emit('connection.terminal', { connectionId, runId: rt.runId, action, state: rt.state, exitCode: rt.exitCode });
    terminal.onData(data => {
      rt.history = (rt.history + data).slice(-this.config.historyLimit);
      this.emit('connection.output', { connectionId, runId: rt.runId, data });
    });
    terminal.onExit(({ exitCode }) => {
      rt.state = exitCode === 0 ? 'exited' : 'failed';
      rt.exitCode = exitCode;
      rt.terminal = null;
      announce();
      this.onConnectionTerminalExit?.(connectionId, action, exitCode);
    });
    announce();
    return { runId: rt.runId };
  }

  connectionInput(connectionId, runId, data) {
    const rt = this.connectionTerminals.get(connectionId);
    if (!rt?.terminal || rt.runId !== runId) throw new AppError('STALE_SESSION', 'Terminal is not running.');
    rt.terminal.write(data);
  }

  connectionResize(connectionId, runId, cols, rows) {
    const rt = this.connectionTerminals.get(connectionId);
    if (rt?.terminal && rt.runId === runId) { try { rt.terminal.resize(cols, rows); } catch { /* exited */ } }
  }

  stopConnectionTerminal(connectionId) {
    const rt = this.connectionTerminals.get(connectionId);
    if (rt?.terminal) { try { rt.terminal.kill(); } catch { /* gone */ } }
  }

  activeCountFor(connectionId) {
    return this.store.list('sessions').filter(s => s.connectionId === connectionId && this.runtime.has(s.id)).length;
  }

  shutdown() {
    for (const rt of this.runtime.values()) { try { rt.terminal?.kill(); } catch { /* gone */ } }
    for (const rt of this.connectionTerminals.values()) { try { rt.terminal?.kill(); } catch { /* gone */ } }
  }
}

export const ROLE_TEMPLATES = {
  implementer: 'You are the implementer for this task. Make the change in this working directory.',
  reviewer: 'You are the reviewer for this task. Review the code and report issues; do not rewrite large parts.',
  tester: 'You are the tester for this task. Add or run tests and report results.',
  planner: 'You are the planner for this task. Produce a step-by-step plan before any code change.',
  debugger: 'You are the debugger for this task. Find the root cause and propose a minimal fix.',
};

export function buildPrompt(task, session) {
  if (!task) return null;
  const parts = [];
  if (session.role && ROLE_TEMPLATES[session.role]) parts.push(ROLE_TEMPLATES[session.role]);
  parts.push(`Task: ${task.title}`);
  if (task.description?.trim()) parts.push(task.description.trim());
  return parts.join('\n\n');
}
