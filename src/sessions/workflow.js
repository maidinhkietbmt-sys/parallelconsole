import xtermHeadless from '@xterm/headless';

const { Terminal } = xtermHeadless;

/**
 * Workflow tracking: what a running agent is doing right now, read from its own screen.
 *
 * Each running session gets a headless terminal that parses the PTY output exactly like the
 * browser does. The visible screen (plus lines that scrolled off since the last look) is matched
 * against the markers Codex and Claude Code print, which gives:
 *   - a phase: starting, working, approval (waiting for the user to allow a command), idle, ended;
 *   - the current action (the command being run or waiting for approval);
 *   - a timeline of completed steps (commands run, files edited, code explored).
 * Nothing here is sent to the agent; it only reads.
 */

export const MAX_STEPS = 60;
const SEEN_LIMIT = 400;
const SCAN_MS = 400;
const QUIET_MS = 2500; // no output for this long and no busy marker -> idle
const REDRAW_MS = 600; // output this soon after a resize is a redraw

const APPROVAL = [
  /Would you like to (run the following command|make the following edits|apply)/i, // Codex
  /Do you want to (proceed|make this edit|create|allow|run)/i, // Claude Code
  /Allow (this )?command\?/i,
  /Yes, proceed \(y\)/,
];
const BUSY = /esc to interrupt|\(esc to cancel|Working \(\d/i;
// Codex: "• Ran npm test", "• Edited src\x.js (+3 -1)". Claude Code: "● Bash(npm test)", "⏺ Update(src/x.js)".
const CODEX_STEP = /^\s*[•◦]\s+(Ran|Running|Edited|Added|Deleted|Updated|Explored|Searched(?: for)?|Read|Listed|Called)\b\s*(.*)$/;
const CLAUDE_STEP = /^\s*[●⏺]\s+(Bash|Update|Edit|MultiEdit|Write|Read|Search|Grep|Glob|LS|Fetch|WebFetch|WebSearch|Task)\((.*?)\)?\s*$/;
// Codex lists what it explored under "• Explored": "  └ Read app.js", "    Search foo in src".
const CODEX_SUBSTEP = /^\s*└\s+(Read|Search|List)\s+(.+)$/;
const FILE_COUNTS =/^(.*?)\s*\(\+(\d+)\s*-(\d+)\)\s*$/;

const KIND = {
  Ran: 'run', Running: 'run', Bash: 'run',
  Edited: 'edit', Added: 'edit', Deleted: 'edit', Updated: 'edit', Update: 'edit', Edit: 'edit', MultiEdit: 'edit', Write: 'edit',
  Explored: 'explore', Searched: 'explore', List: 'explore', 'Searched for': 'explore', Read: 'explore', Listed: 'explore', Search: 'explore', Grep: 'explore', Glob: 'explore', LS: 'explore',
  Fetch: 'web', WebFetch: 'web', WebSearch: 'web', Called: 'tool', Task: 'tool',
};

// One step per line: drop box borders and anything a redraw glued on after "└" or "•".
const clean = text => text.split(/\s└|[•◦]/u)[0].replace(/[│┃]+\s*$/u, '').replace(/\s+/g, ' ').trim();

/** Parse one screen line into a step, or null. `active` marks a step still in progress ("Running"). */
export function parseStep(line) {
  let match = CODEX_STEP.exec(line);
  const codex = Boolean(match);
  if (!match) match = CLAUDE_STEP.exec(line) || CODEX_SUBSTEP.exec(line);
  if (!match) return null;
  const [, verb, rest] = match;
  const kind = KIND[verb] ?? 'tool';
  const text = clean(rest);
  const step = { kind, verb, text, active: verb === 'Running' };
  if (kind === 'edit') {
    const counts = FILE_COUNTS.exec(text);
    // Codex always ends a finished edit with its line counts; without them it is a partial redraw.
    if (counts) Object.assign(step, { file: counts[1].replace(/\\/g, '/'), added: Number(counts[2]), removed: Number(counts[3]) });
    else if (codex) return null;
    else if (text) step.file = text.replace(/\\/g, '/');
  }
  return step;
}

/**
 * Read a screen (array of text lines, top to bottom). Pure, so it can be tested on real captures.
 * Returns { approval: {kind, command} | null, busy, steps, running }.
 */
export function analyzeScreen(lines) {
  let approval = null;
  let busy = false;
  let running = null;
  const steps = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!approval && APPROVAL.some(re => re.test(line))) {
      const kind = /edit/i.test(line) ? 'edit' : 'command';
      let command = null;
      for (let j = i + 1; j < Math.min(lines.length, i + 12) && !command; j++) {
        const m = /^\s*[│|]?\s*\$\s+(.+)$/.exec(lines[j]) || /^\s*[│|]?\s*(?:Bash|Command)\((.+)\)\s*$/.exec(lines[j]);
        if (m) command = clean(m[1]);
      }
      approval = { kind, command };
    }
    if (BUSY.test(line)) busy = true;
    const step = parseStep(line);
    if (!step) continue;
    if (step.active) running = step.text;
    else steps.push(step);
  }
  return { approval, busy, steps, running };
}

/** Per-session tracker. `onChange(workflow, { phaseChanged })` is called at most every SCAN_MS. */
export class SessionWorkflow {
  constructor({ cols = 100, rows = 30, onChange, now = () => Date.now(), previous = null }) {
    this.term = new Terminal({ cols, rows, scrollback: 400, allowProposedApi: true });
    this.onChange = onChange;
    this.now = now;
    this.lastOutput = 0;
    this.scanned = 0; // absolute buffer line up to which scrollback was scanned
    this.seen = new Set();
    this.timer = null;
    const at = new Date(now()).toISOString();
    this.workflow = {
      phase: 'starting', since: at, detail: null, approvals: 0, approvalMs: 0,
      // Steps from earlier runs of this session are kept, so the timeline reads across restarts.
      steps: [...(previous?.steps ?? []), { at, kind: 'start', text: 'Bắt đầu chạy' }].slice(-MAX_STEPS),
      files: previous?.files ?? [],
    };
  }

  feed(data) {
    // A resize makes the agent redraw its screen; that output is not the agent working.
    if (this.now() - (this.resizedAt ?? 0) > REDRAW_MS) this.lastOutput = this.now();
    this.term.write(data, () => this.schedule());
  }

  resize(cols, rows) {
    if (cols === this.term.cols && rows === this.term.rows) return;
    this.resizedAt = this.now();
    try { this.term.resize(cols, rows); } catch { /* invalid size */ }
  }

  schedule() {
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; this.scan(); }, SCAN_MS);
    this.timer.unref?.();
  }

  /** { scrolled: lines that scrolled off since the last scan, visible: the screen }. */
  readLines() {
    const buffer = this.term.buffer.active;
    const line = y => buffer.getLine(y)?.translateToString(true) ?? '';
    const scrolled = [];
    for (let y = Math.max(this.scanned, buffer.baseY - 200, 0); y < buffer.baseY; y++) scrolled.push(line(y));
    const visible = [];
    for (let y = buffer.baseY; y < buffer.length; y++) visible.push(line(y));
    this.scanned = buffer.baseY;
    return { scrolled, visible };
  }

  scan() {
    const { scrolled, visible } = this.readLines();
    const result = analyzeScreen(visible);
    // Scrollback never gets redrawn, so its steps are final; only the screen needs a second look.
    const settled = analyzeScreen(scrolled).steps.map(step => ({ ...step, settled: true }));
    this.apply({ ...result, steps: [...settled, ...result.steps] });
    // Re-check later: "no output for a while" turns working into idle without new output,
    // and steps seen once are confirmed by a second look.
    if ((this.workflow.phase === 'working' || this.candidates?.size) && !this.closed) {
      clearTimeout(this.quietTimer);
      this.quietTimer = setTimeout(() => this.scan(), this.candidates?.size ? SCAN_MS + 100 : QUIET_MS + 100);
      this.quietTimer.unref?.();
    }
  }

  apply({ approval, busy, steps, running }) {
    if (this.closed) return;
    const wf = this.workflow;
    const at = new Date(this.now()).toISOString();
    let dirty = false;
    // A step counts once the same line shows up in two scans in a row: a line caught halfway
    // through a redraw (cut off or glued to another) almost never repeats exactly.
    const previous = this.candidates ?? new Map(); // key -> when it was first seen
    this.candidates = new Map();
    for (const step of steps) {
      const key = `${step.verb}:${step.text}`;
      if (!step.text || this.seen.has(key)) continue;
      if (!step.settled && !previous.has(key)) { this.candidates.set(key, at); continue; }
      const seenAt = previous.get(key) ?? at;
      this.seen.add(key);
      if (this.seen.size > SEEN_LIMIT) this.seen.delete(this.seen.values().next().value);
      wf.steps.push({ at: seenAt, kind: step.kind, text: step.verb === 'Ran' || step.verb === 'Bash' ? step.text : `${step.verb} ${step.text}` });
      if (step.file) {
        const existing = wf.files.find(f => f.path === step.file);
        if (existing) { existing.added += step.added ?? 0; existing.removed += step.removed ?? 0; existing.at = at; }
        else wf.files.push({ path: step.file, added: step.added ?? 0, removed: step.removed ?? 0, at });
      }
      dirty = true;
    }
    // Confirmed steps carry the time they first appeared, which can be before a newer entry.
    wf.steps.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    if (wf.steps.length > MAX_STEPS) wf.steps.splice(0, wf.steps.length - MAX_STEPS);
    if (wf.files.length > 100) wf.files.splice(0, wf.files.length - 100);

    const quiet = this.now() - this.lastOutput > QUIET_MS;
    const phase = approval ? 'approval' : busy || !quiet ? 'working' : 'idle';
    const detail = approval
      ? (approval.command ?? (approval.kind === 'edit' ? 'sửa file' : null))
      : phase === 'working' ? running : null;
    const phaseChanged = phase !== wf.phase;
    if (phaseChanged) {
      if (wf.phase === 'approval') wf.approvalMs += this.now() - Date.parse(wf.since);
      if (phase === 'approval') {
        wf.approvals++;
        wf.steps.push({ at, kind: 'approval', text: `Chờ duyệt: ${detail ?? 'lệnh'}` });
      }
      wf.phase = phase;
      wf.since = at;
      dirty = true;
    }
    if (detail !== wf.detail) { wf.detail = detail; dirty = true; }
    if (dirty) this.onChange?.(wf, { phaseChanged });
  }

  /** The run ended: freeze the workflow. */
  end(text) {
    this.closed = true;
    clearTimeout(this.timer);
    clearTimeout(this.quietTimer);
    const wf = this.workflow;
    const at = new Date(this.now()).toISOString();
    if (wf.phase === 'approval') wf.approvalMs += this.now() - Date.parse(wf.since);
    wf.phase = 'ended';
    wf.since = at;
    wf.detail = null;
    wf.steps.push({ at, kind: 'end', text });
    if (wf.steps.length > MAX_STEPS) wf.steps.splice(0, wf.steps.length - MAX_STEPS);
    this.term.dispose();
    return wf;
  }
}

/** Human-readable reason for a process exit code (Windows codes are shown in hex). */
export function exitText(exitCode, stopped) {
  if (stopped) return 'Đã dừng theo yêu cầu';
  if (exitCode === 0) return 'Kết thúc bình thường';
  const known = { [-1073741510]: 'bị dừng bằng Ctrl+C (0xC000013A)', 130: 'bị dừng bằng Ctrl+C', 137: 'bị buộc dừng (SIGKILL)', 143: 'bị dừng (SIGTERM)' };
  return `Lỗi · mã thoát ${exitCode}${known[exitCode] ? ` · ${known[exitCode]}` : ''}`;
}
