import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { broadcast, createNote, encodeSubmission, updateNote } from '../coordination/coordination-service.js';
import { fileDiff, status as gitStatus, workingTreePatch } from '../git/git-service.js';
import { createWorktree, plan as planWorktree, pruneWorktrees, removeWorktree, slugify, worktreePathProblem } from '../git/worktree-service.js';
import { describeProviders, getProvider, ISOLATION_LABELS } from '../providers/index.js';
import { AppError } from '../sessions/session-manager.js';
import { createWorkspace, refreshWorkspace } from '../workspaces/workspace-service.js';

const now = () => new Date().toISOString();

export function createHandlers({ store, manager, config, emit, activity }) {
  const providerCache = { at: 0, list: [] };
  const providersInfo = (force = false) => {
    if (force || Date.now() - providerCache.at > 30000) {
      providerCache.list = describeProviders(config.env);
      providerCache.at = Date.now();
    }
    return providerCache.list;
  };

  const publicConnection = c => {
    const provider = getProvider(c.provider);
    let availability = 'unknown';
    try { availability = provider.detectExecutable({ connection: c, env: config.env }) ? 'available' : 'missingExecutable'; } catch { availability = 'unknown'; }
    const runtimeTerminal = manager.connectionTerminals.get(c.id);
    return {
      ...c,
      authState: c.enabled === false ? 'disabled' : availability === 'missingExecutable' ? 'unavailable' : c.authState,
      availability,
      isolation: provider.authenticationIsolation,
      isolationLabel: ISOLATION_LABELS[provider.authenticationIsolation],
      authNote: provider.authNote,
      capabilities: provider.getCapabilities(c.caps),
      activeSessions: manager.activeCountFor(c.id),
      terminal: runtimeTerminal ? { runId: runtimeTerminal.runId, action: runtimeTerminal.action, state: runtimeTerminal.state, exitCode: runtimeTerminal.exitCode } : null,
    };
  };

  const snapshot = () => ({
    providers: providersInfo(),
    connections: store.list('connections').map(publicConnection),
    workspaces: store.list('workspaces'),
    tasks: store.list('tasks'),
    sessions: store.list('sessions').map(s => manager.publicSession(s)),
    notes: store.list('notes'),
    activity: activity.list(),
  });
  const pushState = () => emit('app.state', snapshot());
  manager.onWorkflowPhase = (session, workflow) => {
    if (workflow.phase === 'approval') activity.add(`“${session.name}” đang chờ duyệt${workflow.detail ? `: ${workflow.detail}` : ''}`);
  };
  const connectionUpdated = c => emit('connection.updated', { connection: publicConnection(c) });

  const need = (name, id, label) => {
    const record = store.get(name, id);
    if (!record) throw new AppError('NOT_FOUND', `${label} not found.`);
    return record;
  };

  async function checkConnection(connectionId) {
    const connection = need('connections', connectionId, 'Connection');
    store.update('connections', connection.id, { authState: 'checking' });
    connectionUpdated(connection);
    let result;
    try {
      const { provider, executable, env } = manager.resolveLaunch(connection);
      if (provider.probe) connection.caps = await provider.probe({ executable, env });
      result = await provider.checkStatus({ executable, env, cwd: connection.configDir || config.dataDir });
    } catch (error) {
      result = { authState: error.code === 'EXECUTABLE_NOT_FOUND' ? 'unavailable' : 'unknown', detail: error.message };
    }
    store.update('connections', connection.id, { authState: result.authState, authDetail: result.detail ?? null, lastCheckedAt: now(), caps: connection.caps ?? null });
    connectionUpdated(connection);
    activity.add(`Status of “${connection.name}”: ${result.authState}`);
    return result;
  }
  manager.onConnectionTerminalExit = (connectionId, action) => {
    if (store.get('connections', connectionId)) checkConnection(connectionId).catch(() => {});
    activity.add(`${action} terminal closed for connection ${store.get('connections', connectionId)?.name ?? ''}`);
  };

  function buildConnection(payload) {
    const provider = getProvider(payload.provider);
    const id = crypto.randomUUID();
    const time = now();
    return {
      id,
      provider: provider.id,
      name: payload.name.trim(),
      accountLabel: payload.accountLabel?.trim() ?? '',
      configDir: provider.id === 'demo' ? null : join(config.dataDir, 'connections', id),
      authState: provider.id === 'demo' ? 'authenticated' : 'unknown',
      lastCheckedAt: null,
      enabled: true,
      pinned: Boolean(payload.pinned),
      createdAt: time,
      updatedAt: time,
      options: {
        executableOverride: payload.executableOverride?.trim() || null,
        defaultModel: payload.defaultModel?.trim() || null,
        defaultMode: payload.defaultMode || null,
        defaultEffort: payload.defaultEffort || null,
      },
    };
  }

  function sessionsOfTask(taskId) { return store.list('sessions').filter(s => s.taskId === taskId); }

  async function createSessionRecord({ task, workspace, connection, sessionId, role, isolate, baseRef, providerOptions }) {
    if (store.get('sessions', sessionId)) throw new AppError('DUPLICATE', 'Session id already exists.');
    const provider = getProvider(connection.provider);
    let branchName = null;
    let worktreePath = null;
    if (isolate) {
      if (!workspace.isGitRepository) throw new AppError('NOT_GIT', 'Workspace is not a Git repository; isolated worktrees need Git.');
      if (!workspace.hasCommits) throw new AppError('NO_COMMITS', 'Repository has no commits yet; make an initial commit before creating worktrees.');
      ({ branchName, worktreePath } = planWorktree(workspace.rootPath, task.title, sessionId));
      await createWorktree(workspace.rootPath, { branchName, worktreePath, baseRef });
    }
    const time = now();
    const count = sessionsOfTask(task.id).length + 1;
    return store.insert('sessions', {
      id: sessionId,
      taskId: task.id,
      workspaceId: workspace.id,
      connectionId: connection.id,
      name: `${provider.displayName} ${role !== 'none' ? role : 'session'} #${count}`,
      role,
      state: 'draft',
      branchName,
      worktreePath,
      historyPath: null,
      startedAt: null,
      endedAt: null,
      exitCode: null,
      pinned: false,
      archived: false,
      git: null,
      providerOptions: {
        model: providerOptions.model?.trim() || null,
        mode: providerOptions.mode || null,
        effort: providerOptions.effort || null,
      },
      createdAt: time,
      updatedAt: time,
    });
  }

  async function refreshGit(session) {
    const workspace = store.get('workspaces', session.workspaceId);
    const cwd = session.worktreePath || workspace?.rootPath;
    if (!cwd || !existsSync(cwd) || !workspace?.isGitRepository) return null;
    const result = await gitStatus(cwd);
    const summary = { branch: result.branch, changedCount: result.changedCount, dirty: result.dirty, shortStat: result.shortStat, checkedAt: now() };
    const changed = JSON.stringify(summary.changedCount) !== JSON.stringify(session.git?.changedCount) || summary.branch !== session.git?.branch;
    session.git = summary;
    if (changed) { store.save(); emit('session.updated', { session: manager.publicSession(session) }); }
    return result;
  }

  /** Full change set of a session as a patch. Used by the download route and by reviewer exports. */
  async function exportPatch(sessionId) {
    const session = need('sessions', sessionId, 'Session');
    const workspace = need('workspaces', session.workspaceId, 'Workspace');
    const cwd = session.worktreePath || workspace.rootPath;
    if (!workspace.isGitRepository || !existsSync(cwd)) throw new AppError('NOT_GIT', 'This session does not run in a Git repository.');
    const result = await workingTreePatch(cwd);
    if (!result.patch) throw new AppError('NO_CHANGES', 'This session has no changes to export.');
    return { ...result, session, sessionName: `${slugify(session.name)}-${session.id.slice(0, 8)}` };
  }

  // Periodic changed-file count for running sessions.
  const gitTimer = setInterval(() => {
    const recent = Date.now() - 30000;
    for (const session of store.list('sessions')) {
      if (manager.isActive(session.id) || (session.endedAt && Date.parse(session.endedAt) > recent)) refreshGit(session).catch(() => {});
    }
  }, 15000);
  gitTimer.unref?.();

  const handlers = {
    'app.getState': () => snapshot(),
    'provider.detect': () => { providersInfo(true); pushState(); },

    'demo.run': async payload => {
      const dir = join(config.dataDir, 'demo-workspace');
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const workspace = await createWorkspace(store, { rootPath: dir, name: 'Demo workspace' });
      let connection = store.list('connections').find(c => c.provider === 'demo');
      if (!connection) connection = store.insert('connections', buildConnection({ provider: 'demo', name: 'Demo', pinned: true }));
      return handlers['task.create']({
        workspaceId: workspace.id, title: 'Demo: four parallel sessions', description: 'Type into each terminal, broadcast a message, stop and restart sessions.',
        labels: ['demo'], isolate: false, start: true, cols: payload.cols, rows: payload.rows,
        assignments: ['implementer', 'reviewer', 'tester', 'planner'].map(role => ({ sessionId: crypto.randomUUID(), connectionId: connection.id, role })),
      });
    },
    'connection.create': async payload => {
      const connection = store.insert('connections', buildConnection(payload));
      activity.add(`Connection “${connection.name}” created`);
      pushState();
      return { connectionId: connection.id };
    },
    'connection.update': payload => {
      const connection = need('connections', payload.connectionId, 'Connection');
      const patch = {};
      if (payload.name !== undefined) patch.name = payload.name.trim();
      if (payload.accountLabel !== undefined) patch.accountLabel = payload.accountLabel.trim();
      if (payload.pinned !== undefined) patch.pinned = payload.pinned;
      if (payload.enabled !== undefined) patch.enabled = payload.enabled;
      const options = { ...connection.options };
      for (const [key, field] of [['executableOverride', 'executableOverride'], ['defaultModel', 'defaultModel'], ['defaultMode', 'defaultMode'], ['defaultEffort', 'defaultEffort']]) {
        if (payload[key] !== undefined) options[field] = payload[key]?.trim?.() || null;
      }
      patch.options = options;
      if (payload.enabled === true && connection.authState === 'disabled') patch.authState = 'unknown';
      store.update('connections', connection.id, patch);
      connectionUpdated(connection);
      pushState();
    },
    'connection.remove': payload => {
      const connection = need('connections', payload.connectionId, 'Connection');
      if (manager.activeCountFor(connection.id) || manager.connectionTerminals.get(connection.id)?.terminal) {
        throw new AppError('SESSION_ACTIVE', 'Stop the sessions of this connection first.');
      }
      if (store.list('sessions').some(s => s.connectionId === connection.id)) {
        throw new AppError('IN_USE', 'Remove or archive the sessions that use this connection first.');
      }
      // Metadata only: the provider config directory is kept on disk.
      store.remove('connections', connection.id);
      activity.add(`Connection “${connection.name}” removed (config directory kept on disk)`);
      pushState();
    },
    'connection.check': payload => checkConnection(payload.connectionId),
    'connection.login': async payload => {
      const r = await manager.startConnectionTerminal(payload.connectionId, 'login', payload);
      activity.add(`Sign-in terminal opened for “${store.get('connections', payload.connectionId).name}”`);
      return r;
    },
    'connection.logout': payload => manager.startConnectionTerminal(payload.connectionId, 'logout', payload),
    'connection.terminalStop': payload => manager.stopConnectionTerminal(payload.connectionId),
    'connection.terminalInput': payload => manager.connectionInput(payload.connectionId, payload.runId, payload.data),
    'connection.terminalResize': payload => manager.connectionResize(payload.connectionId, payload.runId, payload.cols, payload.rows),

    'workspace.create': async payload => {
      const workspace = await createWorkspace(store, payload);
      activity.add(`Workspace “${workspace.name}” added`);
      pushState();
      return { workspaceId: workspace.id };
    },
    'workspace.update': payload => {
      need('workspaces', payload.workspaceId, 'Workspace');
      store.update('workspaces', payload.workspaceId, { name: payload.name.trim() });
      pushState();
    },
    'workspace.remove': payload => {
      need('workspaces', payload.workspaceId, 'Workspace');
      if (store.list('tasks').some(t => t.workspaceId === payload.workspaceId)) throw new AppError('IN_USE', 'Archive or remove the tasks in this workspace first.');
      store.remove('workspaces', payload.workspaceId);
      pushState();
    },

    'task.preview': async payload => {
      let workspace = need('workspaces', payload.workspaceId, 'Workspace');
      workspace = await refreshWorkspace(store, workspace);
      const problems = [];
      if (payload.isolate && !workspace.isGitRepository) problems.push('Workspace is not a Git repository.');
      if (payload.isolate && workspace.isGitRepository && !workspace.hasCommits) problems.push('Repository has no commits yet.');
      const deep = payload.isolate && worktreePathProblem(workspace.rootPath);
      if (deep) problems.push(deep);
      return {
        workspace: { rootPath: workspace.rootPath, isGitRepository: workspace.isGitRepository, defaultBranch: workspace.defaultBranch },
        problems,
        sessions: payload.sessionIds.map(id => payload.isolate
          ? planWorktree(workspace.rootPath, payload.title, id)
          : { sessionId: id, branchName: workspace.defaultBranch ? `${workspace.defaultBranch} (shared)` : null, worktreePath: workspace.rootPath }),
      };
    },
    'task.create': async payload => {
      let workspace = need('workspaces', payload.workspaceId, 'Workspace');
      workspace = await refreshWorkspace(store, workspace);
      const connections = payload.assignments.map(a => need('connections', a.connectionId, 'Connection'));
      if (new Set(payload.assignments.map(a => a.sessionId)).size !== payload.assignments.length) throw new AppError('DUPLICATE', 'Duplicate session ids.');
      const time = now();
      const task = store.insert('tasks', {
        id: crypto.randomUUID(), workspaceId: workspace.id, title: payload.title.trim(), description: payload.description,
        status: payload.start && payload.assignments.length ? 'active' : 'draft', labels: payload.labels, archived: false, createdAt: time, updatedAt: time,
      });
      createNote(store, { taskId: task.id, kind: 'brief', title: 'Shared task brief', body: payload.description });
      const created = [];
      const errors = [];
      for (const [index, a] of payload.assignments.entries()) {
        try {
          created.push(await createSessionRecord({ task, workspace, connection: connections[index], sessionId: a.sessionId, role: a.role, isolate: payload.isolate, baseRef: payload.baseRef, providerOptions: a }));
        } catch (error) { errors.push(`${connections[index].name}: ${error.message}`); }
      }
      pushState();
      if (payload.start) {
        for (const session of created) {
          try { manager.start(session.id, { cols: payload.cols, rows: payload.rows }); } catch (error) { errors.push(`${session.name}: ${error.message}`); }
        }
      }
      activity.add(`Task “${task.title}” created with ${created.length} session(s)`);
      pushState();
      return { taskId: task.id, errors };
    },
    'task.update': payload => {
      need('tasks', payload.taskId, 'Task');
      const { taskId, ...patch } = payload;
      store.update('tasks', taskId, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
      pushState();
    },
    'task.archive': payload => {
      need('tasks', payload.taskId, 'Task');
      if (sessionsOfTask(payload.taskId).some(s => manager.isActive(s.id))) throw new AppError('SESSION_ACTIVE', 'Stop the task sessions first.');
      // Archiving keeps branches and worktrees.
      store.update('tasks', payload.taskId, { archived: true, status: 'done' });
      for (const s of sessionsOfTask(payload.taskId)) store.update('sessions', s.id, { archived: true });
      pushState();
    },

    'session.create': async payload => {
      const task = need('tasks', payload.taskId, 'Task');
      const workspace = await refreshWorkspace(store, need('workspaces', task.workspaceId, 'Workspace'));
      const connection = need('connections', payload.connectionId, 'Connection');
      await createSessionRecord({ task, workspace, connection, sessionId: payload.sessionId, role: payload.role, isolate: payload.isolate, providerOptions: payload });
      pushState();
    },
    'session.start': payload => {
      const r = manager.start(payload.sessionId, payload);
      activity.add(`Session “${store.get('sessions', payload.sessionId).name}” started`);
      return r;
    },
    'session.stop': payload => { manager.stop(payload.sessionId); },
    'session.input': payload => manager.input(payload.sessionId, payload.runId, payload.data),
    'session.resize': payload => manager.resize(payload.sessionId, payload.runId, payload.cols, payload.rows),
    'session.pin': payload => {
      need('sessions', payload.sessionId, 'Session');
      const s = store.update('sessions', payload.sessionId, { pinned: payload.pinned });
      emit('session.updated', { session: manager.publicSession(s) });
    },
    'session.archive': payload => {
      need('sessions', payload.sessionId, 'Session');
      if (manager.isActive(payload.sessionId)) throw new AppError('SESSION_ACTIVE', 'Stop the session first.');
      const s = store.update('sessions', payload.sessionId, { archived: payload.archived });
      emit('session.updated', { session: manager.publicSession(s) });
    },
    'session.remove': async payload => {
      const session = need('sessions', payload.sessionId, 'Session');
      if (manager.isActive(session.id)) throw new AppError('SESSION_ACTIVE', 'Stop the session first.');
      if (payload.removeWorktree && session.worktreePath) {
        if (payload.confirmPath !== session.worktreePath) throw new AppError('CONFIRMATION_REQUIRED', 'Worktree removal must be confirmed with its exact path.');
        const workspace = need('workspaces', session.workspaceId, 'Workspace');
        if (existsSync(session.worktreePath)) await removeWorktree(workspace.rootPath, session.worktreePath, { force: Boolean(payload.force) });
        activity.add(`Worktree removed: ${session.worktreePath} (branch ${session.branchName} kept)`);
      }
      store.remove('sessions', session.id);
      pushState();
    },
    'session.openFolder': payload => {
      const session = need('sessions', payload.sessionId, 'Session');
      const workspace = need('workspaces', session.workspaceId, 'Workspace');
      const folder = session.worktreePath || workspace.rootPath;
      if (!existsSync(folder)) throw new AppError('CWD_MISSING', 'Folder no longer exists.');
      const opener = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
      execFile(opener, [folder], { windowsHide: true }, () => {});
      return { path: folder };
    },
    'session.getGitStatus': async payload => {
      const session = need('sessions', payload.sessionId, 'Session');
      const result = await refreshGit(session);
      if (!result) throw new AppError('NOT_GIT', 'This session does not run in a Git repository.');
      emit('session.gitStatus', { sessionId: session.id, status: result });
      return result;
    },
    'session.getGitDiff': async payload => {
      const session = need('sessions', payload.sessionId, 'Session');
      const workspace = need('workspaces', session.workspaceId, 'Workspace');
      const result = await fileDiff(session.worktreePath || workspace.rootPath, payload.file);
      return result;
    },
    'session.exportDiff': async payload => {
      const { patch, files, branch, bytes, session, sessionName } = await exportPatch(payload.sessionId);
      const dir = join(config.dataDir, 'exports');
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const path = join(dir, `${sessionName}-${now().replace(/[:.]/g, '-')}.patch`);
      // Read-only so a reviewer agent can read it but not "fix" the evidence in place.
      writeFileSync(path, patch, { mode: 0o444 });
      activity.add(`Patch exported for “${session.name}” (${files} file(s))`);
      return { path, files, branch, bytes };
    },
    'git.pruneWorktrees': async payload => {
      const workspace = need('workspaces', payload.workspaceId, 'Workspace');
      await pruneWorktrees(workspace.rootPath);
      activity.add(`Pruned stale worktree metadata in “${workspace.name}”`);
    },

    'broadcast.send': payload => {
      const sent = broadcast(manager, store, payload.targets, payload.text);
      if (payload.taskId && store.get('tasks', payload.taskId)) {
        createNote(store, { taskId: payload.taskId, kind: 'broadcast', title: `Broadcast to ${sent} session(s)`, body: payload.text });
        pushState();
      }
      activity.add(`Broadcast sent to ${sent} session(s)`);
      return { sent };
    },
    'coordination.note.create': payload => {
      const note = createNote(store, payload);
      emit('coordination.note.updated', { note });
      return { noteId: note.id };
    },
    'coordination.note.update': payload => {
      const note = updateNote(store, payload);
      emit('coordination.note.updated', { note });
    },
    'coordination.note.remove': payload => {
      need('notes', payload.noteId, 'Note');
      store.remove('notes', payload.noteId);
      pushState();
    },
    'coordination.handoff.send': payload => {
      const session = need('sessions', payload.sessionId, 'Session');
      broadcast(manager, store, [{ sessionId: session.id, runId: payload.runId }], payload.text);
      createNote(store, { taskId: session.taskId, kind: 'handoff', title: `Handoff sent to ${session.name}`, body: payload.text });
      activity.add(`Handoff sent to “${session.name}”`);
      pushState();
    },
  };

  return { handlers, snapshot, pushState, stop: () => clearInterval(gitTimer), encodeSubmission, exportPatch };
}
