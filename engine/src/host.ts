// The office, for the window.
//
//   window (can reach nothing by itself) -> the app's main process (a short list of calls) -> this file -> Engine
//
// The app's main process starts this file with the system's Node and the two talk over the channel they were started
// with. No port is opened, so nothing else on the machine can reach the office through here. Every call is checked
// again on this side, and every piece of text that leaves for the screen goes through the same filter the terminal uses.
import { closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, isAbsolute, join } from 'node:path';
import type { StreamEvent } from './adapters/adapter.ts';
import { ALWAYS_ASK, ClaudeAdapter, TOOL_NAME } from './adapters/claude.ts';
import { CodexAdapter } from './adapters/codex.ts';
import { capture } from './adapters/proc.ts';
import { fromEnv, officeHome, programFolders } from './config.ts';
import { Engine, approvalText, sameName } from './engine.ts';
import type { ChatEntry, OfficeEvent } from './engine.ts';
import { oneLine, screenSafe } from './handbook.ts';
import { describePack, packChat, unpackChat } from './pack.ts';
import { CATEGORY_TEMPLATES, TEMPLATES } from './templates.ts';
import { PERMISSIONS, USER, USER_NAME } from './types.ts';
import type { Approval, Category, Config, Employee, Guard, Item, Message, Permission, Proposal, Review, Run, Usage, Vendor } from './types.ts';

/** A yes sooner than this after a request reached the window was not meant for it. The same number the terminal uses. */
export const READ_MS = 2000;
/** A request longer than this must have been read to its end before a yes counts. The same number the terminal uses. */
export const SCREEN = 6000;

const IMAGE = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.bmp']);
const VIDEO = new Set(['.mp4', '.mov', '.webm', '.m4v']);
/** Files the window may hand to their usual app. Anything that could run as a program is only ever shown in its folder. */
const OPENABLE = new Set([...IMAGE, ...VIDEO, '.pdf', '.txt', '.md', '.json', '.csv', '.tsv', '.log', '.srt', '.vtt', '.html', '.htm',
  '.wav', '.mp3', '.m4a', '.aac', '.flac', '.tif', '.tiff', '.exr', '.psd', '.svg']);

const MODELS: Record<Vendor, string[]> = { claude: ['fable', 'opus', 'sonnet', 'haiku'], codex: [] };
const EFFORTS = ['low', 'medium', 'high', 'xhigh'];
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,79}$/;
const LIVE_MAX = 400;
/** What each program can be held to. Codex has no "ask me first" that the office can carry to the window. */
const LEVELS: Record<Vendor, Permission[]> = { claude: ['bypass', 'edit_run', 'edit', 'read_only'], codex: ['bypass', 'edit', 'read_only'] };
const VENDORS: Vendor[] = ['claude', 'codex'];
const EMPLOYEE_NAME = /^[a-z][a-z0-9_-]{0,23}$/i;
const PROGRAM = { claude: fromEnv('CLAUDE_BIN') || 'claude', codex: fromEnv('CODEX_BIN') || 'codex', antigravity: fromEnv('AGY_BIN') || 'agy' };

/** How a turn that did not end well is drawn. Only what has stopped for good and needs the owner is 'stopped'. */
type Mood = 'quiet' | 'resume' | 'stopped';

export type LiveEntry =
  | { kind: 'text'; text: string; at: number }
  | { kind: 'step'; tool: string; summary: string; at: number; done: boolean; ok: boolean | null };
interface LiveRun { runId: string; startedAt: number; log: LiveEntry[] }

/** What the window is told when something happens. Small on purpose: the window asks again for what it shows. */
export type WindowEvent =
  | { type: 'run.start'; employeeId: string; runId: string; startedAt: number }
  | { type: 'run.end'; employeeId: string; runId: string }
  | { type: 'live'; employeeId: string; runId: string; index: number; entry: LiveEntry }
  | { type: 'changed'; what: string; ids: string[] }
  | { type: 'trouble'; text: string };

/** Nothing written by an employee, a file or another program may hide or reorder what is on screen. */
export function clean<T>(v: T): T {
  if (typeof v === 'string') return screenSafe(v) as T;
  if (Array.isArray(v)) return v.map(clean) as T;
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) o[screenSafe(k)] = clean(x);
    return o as T;
  }
  return v;
}

const dayStart = (now: number) => { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime(); };
const str = (v: unknown, what: string, max = 400): string => {
  if (typeof v !== 'string') throw new Error(`The window sent a ${what} the office cannot use.`);
  // What shows as nothing is nothing: a field of invisible characters is an empty field.
  if (!screenSafe(v).trim()) throw new Error(`Fill in the ${what} first.`);
  if (v.length > max) throw new Error(`That ${what} is too long: ${max} characters at most.`);
  return v;
};
/** The owner is "you" on their own screen. No employee can be called "owner", so the name is theirs alone. */
const you = (name: string) => (name === USER_NAME ? 'you' : name);
/** Kinds of file whose first lines the side panel shows as they are. */
const TEXT = new Set(['.txt', '.md', '.json', '.csv', '.tsv', '.log', '.srt', '.vtt']);
const PEEK = 6000;
/** A short name made of whole words of a longer one: "website-redesign-2027" within 20 is "website-redesign". */
const whole_words = (slug: string, max: number) => {
  let out = '';
  for (const w of slug.split('-')) { const next = out ? `${out}-${w}` : w; if (next.length > max) break; out = next; }
  return out || slug.slice(0, max).replace(/-+$/, '');
};
const obj = (v: unknown) => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
const whole = (v: unknown, what: string, min: number, max: number): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,9}$/.test(v.trim()) ? Number(v.trim()) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${what} must be a whole number from ${min} to ${max}.`);
  return n;
};
/** The owner said yes to one set of facts. If they are different now, the yes was to something else. */
const CHANGED = 'That changed while you were deciding. Try again.';
const hhmm = (t: number) => new Date(t).toTimeString().slice(0, 5);
const RANGES = {
  maxConcurrent: [1, 8], vendorDailyCalls: [0, 100_000], turnMinutes: [5, 1440], quietMinutes: [0, 720], vaultRoundDays: [0, 365],
  sleepAfterDays: [0, 3650], sortAfterDays: [0, 3650], keepRawDays: [0, 3650],
} as const satisfies Record<string, readonly [number, number]>;

export class Host {
  readonly office: Engine;
  /** Set by whoever carries events to the window. */
  tell: (ev: WindowEvent) => void = () => {};
  private now: () => number;
  private live = new Map<string, LiveRun>();
  private shown = new Map<string, number>();   // approval id -> when it first went to the window
  private found: { at: number; value: Record<Vendor, boolean> } | null = null;
  private methods: Record<string, (...args: unknown[]) => unknown>;

  constructor(office: Engine, now: () => number = Date.now) {
    this.office = office;
    this.now = now;
    office.on('event', (ev: OfficeEvent) => { try { this.watch(ev); } catch (err) { this.tell({ type: 'trouble', text: String(err) }); } });
    const id = (v: unknown) => str(v, 'name', 80);
    this.methods = {
      status: () => this.status(),
      chat: (e) => this.chat(id(e)),
      inbox: () => this.inbox(),
      archivePage: () => { const a = this.office.archivePage(); return { ...a, employees: a.employees.map((e) => ({ ...e, reportedTo: you(e.reportedTo) })) }; },
      steps: (run) => this.steps(id(run)),
      markRead: (e) => { this.office.markRead(id(e)); return true; },
      send: (e, text, files) => this.send(id(e), text, files),
      decide: (a, action, opts) => this.decide(id(a), action, opts),
      guard: (g, action) => {
        if (action !== 'allow' && action !== 'stop') throw new Error('A guard is answered with allow or stop.');
        return this.office.resolveGuard(id(g), action);
      },
      verdict: (r, state, comment) => {
        if (state !== 'approved' && state !== 'approved_with_notes' && state !== 'rejected') throw new Error('Not a verdict.');
        return this.office.verdict(id(r), state, typeof comment === 'string' ? comment.slice(0, 4000) : '');
      },
      stop: (e) => { this.office.stopEmployee(id(e)); return true; },
      pause: (e) => { this.office.pauseEmployee(id(e)); return true; },
      resume: (e) => { this.office.resumeEmployee(id(e)); return true; },
      stopAll: () => { this.office.stopAll(); return true; },
      resumeAll: () => { this.office.resumeAll(); return true; },
      set: (e, patch) => this.set(id(e), patch),
      rename: (e, name) => this.office.renameEmployee(id(e), str(name, 'name', 40)).name,
      archive: (e) => { this.office.archive(id(e)); return true; },
      keep: (e, on, note) => { const x = this.office.keepEmployee(id(e), on === true, typeof note === 'string' ? note.slice(0, 200) : ''); return { keep: x.keep, keepNote: x.keepNote }; },
      rest: (e, asleep) => { const x = this.office.restEmployee(id(e), asleep === true); return { asleepAt: x.asleepAt }; },
      sortNow: () => this.office.sortNow(),
      restore: (e) => { const was = this.office.store.employee(id(e))?.name ?? ''; const back = this.office.restore(id(e)); return { id: back.id, name: back.name, was }; },
      reopen: (p) => { const x = this.office.reopenProject(id(p)); return { id: x.id, name: x.name }; },
      withdraw: (m) => { this.office.withdraw(id(m)); return true; },
      markAllRead: () => { for (const from of new Set(this.waiting().unread.map((m) => m.fromId))) this.office.markRead(from); return true; },
      selfTest: () => this.office.selfTest(),
      settings: () => this.settings(),
      setSettings: (patch) => this.setSettings(patch),
      connections: () => this.connections(),
      hire: (spec) => this.hire(spec),
      newProject: (spec) => this.newProject(spec),
      proposal: (p, action, over) => this.proposal(id(p), action, over),
      remoteEnd: (e) => { this.office.endRemote(id(e)); return true; },
      capabilities: () => this.capabilities(),
      programs: () => this.programs(),
      setProject: (p, patch) => this.setProject(id(p), patch),
      conclude: (p) => { this.office.concludeProject(id(p)); return true; },
      move: (e, boss) => { this.office.reparent(id(e), boss === null || boss === '' ? null : id(boss)); return true; },
      orchestrator: (spec) => this.orchestrator(spec),
      // For the app's main process only: the Finder is opened on a folder the office names, never one the page does.
      projectFolder: (p) => { const x = this.office.store.project(id(p)); if (!x) throw new Error('No such project.'); return x.folder; },
      // For the app's main process only: it opens the terminal, with the file the office wrote for it.
      remoteStart: (e, mode) => this.office.startRemote(id(e), mode === 'terminal' ? 'terminal' : 'remote').script,
      // For the app's main process only: the window never gets a path to act on, it names an item.
      itemRef: (i) => this.itemRef(id(i)),
      // For the app's main process only: the owner picks the file in a dialog the page cannot drive.
      packTo: (e, path) => packChat(this.office, id(e), this.filePath(path)),
      packInfo: (path) => describePack(this.filePath(path)),
      unpackFrom: (path, project, keepFolder) => this.unpackFrom(this.filePath(path), id(project), typeof keepFolder === 'string' && keepFolder.length <= 300 ? keepFolder : null),
      // For the app's main process only: the vault widens what employees read, so its folder comes from a system
      // dialog the page cannot drive, and the owner says yes to the path as the disk resolves it.
      vaultPlan: (path) => this.vaultPlan(path),
      vaultSet: (path) => {
        if (path === null) return this.office.setVault(null);
        // The path that was shown is the one that is shared: a folder swapped for a link in between is refused.
        if (this.vaultPlan(path).folder !== path) throw new Error('That folder changed while you were choosing. Choose it again.');
        return this.office.setVault(this.filePath(path));
      },
      // Categories: the kinds of work. What one is called and how work is done there is the page's to set.
      addCategory: (spec) => this.categoryView(this.office.addCategory({ name: '', ...this.categorySpec(spec) })),
      setCategory: (c, patch) => this.categoryView(this.office.updateCategory(id(c), this.categorySpec(patch))),
      orderCategories: (ids) => this.office.orderCategories(Array.isArray(ids) ? ids.map((x) => id(x)) : []).map((c) => c.id),
      categoryTemplate: (key) => this.office.applyCategoryTemplate(str(key, 'name', 40)).map((c) => this.categoryView(c)),
      // For the app's main process only: where a project sits, and a category's own notes folder, decide what
      // employees read. The owner is asked in a box the page cannot drive, and says yes to what that box showed.
      movePlan: (p, c) => this.movePlan(id(p), c === null ? null : id(c)),
      moveSet: (p, c, check) => this.moveSet(id(p), c === null ? null : id(c), check),
      categoryRemovePlan: (c) => this.removePlan(id(c)),
      categoryRemove: (c, check) => {
        if (this.removePlan(id(c)).check !== check) throw new Error(CHANGED);
        return this.office.removeCategory(id(c));
      },
      categoryVaultPlan: (c, path) => this.categoryVaultPlan(id(c), path),
      categoryVaultSet: (c, path, check) => {
        const plan = this.categoryVaultPlan(id(c), path);
        // The path that was shown is the one that is shared: a folder swapped for a link in between is refused.
        if (path !== null && plan.folder !== path) throw new Error('That folder changed while you were choosing. Choose it again.');
        if (plan.check !== check) throw new Error(CHANGED);
        return this.office.setCategoryVault(id(c), path === null ? null : this.filePath(path));
      },
    };
  }

  call(method: string, args: unknown[]): unknown {
    const fn = Object.hasOwn(this.methods, method) ? this.methods[method] : undefined;
    if (!fn) throw new Error(`The office does not know the request "${String(method).slice(0, 40)}".`);
    return fn(...args);
  }

  // ------------------------------------------------------------------ what happens, passed on

  private watch(ev: OfficeEvent) {
    const eid = typeof ev.employeeId === 'string' ? ev.employeeId : '';
    if (ev.type === 'run.start') {
      const run: LiveRun = { runId: String(ev.runId), startedAt: this.now(), log: [] };
      this.live.set(eid, run);
      this.tell({ type: 'run.start', employeeId: eid, runId: run.runId, startedAt: run.startedAt });
    } else if (ev.type === 'stream') {
      const run = this.live.get(eid);
      if (!run || run.runId !== ev.runId) return;
      const s = ev.event as StreamEvent;
      let index = -1;
      if (s.type === 'text') {
        index = run.log.push({ kind: 'text', text: s.text.slice(0, 8000), at: this.now() }) - 1;
      } else if (s.type === 'step' && s.phase === 'start') {
        index = run.log.push({ kind: 'step', tool: s.tool, summary: s.summary, at: this.now(), done: false, ok: null }) - 1;
      } else if (s.type === 'step') {
        index = run.log.findLastIndex((x) => x.kind === 'step' && !x.done && (!s.tool || x.tool === s.tool));
        if (index < 0) index = run.log.findLastIndex((x) => x.kind === 'step' && !x.done);
        if (index >= 0) { const x = run.log[index]; if (x.kind === 'step') { x.done = true; x.ok = s.ok ?? null; } }
        else index = run.log.push({ kind: 'step', tool: s.tool, summary: s.summary, at: this.now(), done: true, ok: s.ok ?? null }) - 1;
      }
      if (index < 0) return;
      if (run.log.length > LIVE_MAX) return;   // a very long turn: the count still shows, the rows stop growing
      this.tell({ type: 'live', employeeId: eid, runId: run.runId, index, entry: run.log[index] });
    } else if (ev.type === 'run.end') {
      const run = this.live.get(eid);
      if (run) {
        this.live.delete(eid);
        // Kept beside the turn's other records, so "what did it do" can be answered later without reading raw logs.
        try { writeFileSync(join(this.office.home, 'runs', run.runId, 'steps.json'), JSON.stringify(run.log.slice(0, LIVE_MAX))); } catch { /* a convenience only */ }
      }
      this.tell({ type: 'run.end', employeeId: eid, runId: String(ev.runId) });
      this.tell({ type: 'changed', what: 'run', ids: [eid] });
    } else if (ev.type === 'approval') {
      const a = ev.approval as Approval | undefined;
      if (!a) return;
      if (a.state === 'open') { if (!this.shown.has(a.id)) this.shown.set(a.id, this.now()); } else this.shown.delete(a.id);
      this.tell({ type: 'changed', what: 'approval', ids: [a.employeeId] });
    } else if (ev.type === 'message') {
      const m = ev.message as Message;
      this.tell({ type: 'changed', what: 'message', ids: [m.fromId, m.toId] });
    } else if (ev.type === 'guard') {
      const g = ev.guard as Guard | undefined;
      this.tell({ type: 'changed', what: 'guard', ids: g?.employeeId ? [g.employeeId] : [] });
    } else if (ev.type === 'review') {
      const r = ev.review as Review | undefined;
      this.tell({ type: 'changed', what: 'review', ids: r ? [r.requesterId, r.reviewerId] : [] });
    } else if (ev.type === 'item') {
      this.tell({ type: 'changed', what: 'item', ids: [(ev.item as Item).employeeId] });
    } else if (ev.type === 'employee') {
      const e = ev.employee as Employee | undefined;
      this.tell({ type: 'changed', what: 'employee', ids: e ? [e.id] : [] });
    } else if (ev.type === 'proposal') {
      const p = ev.proposal as Proposal | undefined;
      this.tell({ type: 'changed', what: 'proposal', ids: p ? [p.employeeId] : [] });
    } else if (ev.type === 'engine.error') {
      this.tell({ type: 'trouble', text: String(ev.error ?? 'Something went wrong in the office.') });
    } else {
      this.tell({ type: 'changed', what: ev.type, ids: [] });
    }
  }

  // ------------------------------------------------------------------ what the window reads

  private waiting() {
    const store = this.office.store;
    return {
      approvals: store.openApprovals(),
      guards: store.openGuards(),
      reviews: store.openReviews(USER),
      proposals: store.openProposals(),
      unread: store.rows<Message>("SELECT * FROM messages WHERE to_id = 'user' AND state = 'delivered' ORDER BY seq"),
    };
  }

  private row(e: Employee, w: ReturnType<Host['waiting']>, since: number) {
    const store = this.office.store;
    const last = store.runsOf(e.id, 1)[0] as Run | undefined;
    const out = this.office.remoteOf(e.id);
    const shared = store.project(e.projectId)?.extraFolders.length ?? 0;
    const queued = store.queuedFor(e.id).filter((m) => !m.passive).length;
    const hold = queued > 0 && e.status === 'idle' ? this.office.budgetHold(e, this.now()) : null;
    return {
      /** Today's limit holds its mail back: said in the chat, so a message that waits is not a riddle. */
      limit: hold ? `${hold.who} reached today's limit of ${hold.cap + hold.extra} turns` : null,
      /** Answers it sent the owner that have not been read yet. Not a decision: drawn apart from what needs one. */
      unread: w.unread.filter((m) => m.fromId === e.id).length,
      /** Its chat is open in a terminal (and, for 'remote', on Remote Control): the office sends it nothing meanwhile. */
      remote: out ? { mode: out.mode, since: out.startedAt, ending: out.askedEnd !== null } : null,
      id: e.id, projectId: e.projectId, name: e.name, title: e.title, description: e.description, vendor: e.vendor, model: e.model,
      effort: e.effort, managerId: e.managerId, manager: e.managerId ? this.office.nameOf(e.managerId) : USER_NAME, tier: e.tier,
      status: e.status, statusNote: e.statusNote, permission: e.permission, profile: e.profile, officeCode: e.officeCode,
      /** Asleep: unused for a while, kept whole and out of the way; real mail wakes it. Keep: never let go in a tidy-up. */
      asleepAt: e.asleepAt, keep: e.keep, keepNote: e.keepNote,
      vaultWrite: e.vaultWrite && shared > 0 && e.permission !== 'read_only', archivedAt: e.archivedAt, sessionTurns: e.sessionTurns,
      /** A chat carried over from outside that has not had a turn here yet. */
      notOpened: !!e.forkFrom && !e.sessionId && e.status === 'idle',
      queued,
      callsToday: store.callsSince(since, { employeeId: e.id }),
      contextTokens: last?.usage?.contextTokens ?? null, lastRunAt: last?.startedAt ?? null, lastRunStatus: last?.status ?? null,
      reports: e.status === 'archived' ? 0 : store.reports(e.id).length,
      waiting: w.approvals.filter((a) => a.employeeId === e.id).length + w.guards.filter((g) => g.employeeId === e.id).length
        + w.reviews.filter((r) => r.requesterId === e.id).length + w.proposals.filter((p) => p.employeeId === e.id).length,
      live: this.live.get(e.id)?.startedAt ?? null,
    };
  }

  status() {
    const store = this.office.store;
    const since = dayStart(this.now());
    const w = this.waiting();
    const employees = store.active();
    const gone = store.archived();
    return {
      home: this.office.home,
      stopped: this.office.stopped(),
      defaultPermission: this.office.config.defaultPermission,
      vendors: (['claude', 'codex'] as Vendor[]).map((v) => ({ ...store.vendorState(v), callsToday: store.callsSince(since, { vendor: v }),
        dailyCap: this.office.config.vendorDailyCalls[v] })),
      totals: {
        working: employees.filter((e) => e.status === 'working').length,
        waiting: w.approvals.length + w.guards.length + w.reviews.length + w.proposals.length,
        unread: w.unread.length,
        blocked: employees.filter((e) => e.status === 'blocked').length,
        /** Cut off when the office last closed: they wait for a Resume, nothing is wrong with them. */
        cut: employees.filter((e) => e.status === 'interrupted').length,
        callsToday: store.callsSince(since, {}),
        archived: gone.length,
        /** Chats out of the way, and how many of those have slept long enough for the orchestrator to sort. */
        asleep: employees.filter((e) => e.asleepAt !== null).length,
        sortable: this.office.sortable(this.now()).length,
      },
      categories: this.categories(since, employees),
      projects: store.projects().filter((p) => p.status === 'active').map((p) => ({
        id: p.id, name: p.name, folder: p.folder, brief: p.brief, shared: p.extraFolders, categoryId: p.categoryId ?? null,
        /** How many of its people are in the archive: let go by hand or in a tidy-up, and restorable. */
        archived: gone.filter((e) => e.projectId === p.id).length,
        employees: store.employees(p.id).filter((e) => e.status !== 'archived').map((e) => this.row(e, w, since)),
      })),
    };
  }

  /** The categories in the owner's order, each with what is in it and what it has used today. */
  private categories(since: number, employees: Employee[]) {
    const store = this.office.store;
    const all = store.categories();
    if (!all.length) return [];
    const used = new Map<string, { calls: number; in: number; cached: number; out: number }>();
    const rows = store.rows<{ categoryId: string; usage: Usage | null; errorKind: string | null }>(
      `SELECT p.category_id AS category_id, r.usage AS usage, r.error_kind AS error_kind FROM runs r JOIN employees e ON e.id = r.employee_id
       JOIN projects p ON p.id = e.project_id WHERE r.started_at >= ? AND r.counted = 1 AND p.category_id IS NOT NULL`, since);
    for (const r of rows) {
      const u = used.get(r.categoryId) ?? { calls: 0, in: 0, cached: 0, out: 0 };
      // A turn that never began because the program is not on this machine asked nothing of anyone.
      if (r.errorKind !== 'missing') u.calls++;
      u.in += (r.usage?.inputTokens ?? 0) + (r.usage?.cacheWrite ?? 0);
      u.cached += r.usage?.cacheRead ?? 0;
      u.out += r.usage?.outputTokens ?? 0;
      used.set(r.categoryId, u);
    }
    const projects = store.projects().filter((p) => p.status === 'active');
    return all.map((c, i) => {
      const mine = new Set(projects.filter((p) => p.categoryId === c.id).map((p) => p.id));
      const staff = employees.filter((e) => mine.has(e.projectId));
      const u = used.get(c.id);
      return {
        ...this.categoryView(c), position: i, home: i === 0, projects: [...mine],
        employees: staff.length, working: staff.filter((e) => e.status === 'working').length,
        callsToday: u?.calls ?? 0, tokensToday: { in: u?.in ?? 0, cached: u?.cached ?? 0, out: u?.out ?? 0 },
      };
    });
  }
  private categoryView(c: Category) { return { id: c.id, name: c.name, purpose: c.purpose, persona: c.persona, position: c.position, vault: c.vault }; }
  private categorySpec(v: unknown): { name?: string; purpose?: string; persona?: string } {
    const s = obj(v);
    const out: { name?: string; purpose?: string; persona?: string } = {};
    if (s.name !== undefined) out.name = str(s.name, 'category name', 200);
    if (s.purpose !== undefined) out.purpose = typeof s.purpose === 'string' ? s.purpose.slice(0, 2000) : '';
    if (s.persona !== undefined) {
      if (typeof s.persona !== 'string' || s.persona.length > 20_000) throw new Error('The window sent a persona the office cannot use.');
      out.persona = s.persona;
    }
    return out;
  }

  private approvalView(a: Approval) {
    const t = approvalText(a);
    if (a.state === 'open' && !this.shown.has(a.id)) this.shown.set(a.id, this.now());
    return {
      id: a.id, employeeId: a.employeeId, employee: this.office.nameOf(a.employeeId), tool: a.tool, createdAt: a.createdAt,
      /** Every field of what would run, as the owner decides on it. */
      text: t.text, long: t.text.length > SCREEN,
      canAlways: !ALWAYS_ASK.has(a.tool) && TOOL_NAME.test(a.tool),
      waitMs: Math.max(0, READ_MS - (this.now() - (this.shown.get(a.id) ?? this.now()))),
    };
  }
  private guardView(g: Guard) { return { ...g, employee: g.employeeId ? this.office.nameOf(g.employeeId) : null }; }
  private reviewView(r: Review) { return { ...r, requester: this.office.nameOf(r.requesterId) }; }
  private proposalView(p: Proposal) {
    const by = this.office.store.employee(p.employeeId);
    const boss = by ? (by.tier === 'worker' ? (by.managerId ? this.office.nameOf(by.managerId) : USER_NAME) : by.name) : USER_NAME;
    // What the new employee may be given on each program without the owner saying more: never above the one who asks.
    const none = { most: 'read_only' as Permission | null, start: 'read_only' as Permission };
    const caps = { claude: by ? this.office.suggestedPermission(by, 'claude') : none, codex: by ? this.office.suggestedPermission(by, 'codex') : none };
    return { ...p, by: by?.name ?? '', vendor: by?.vendor ?? 'claude', reportsTo: boss, caps };
  }

  /**
   * Each turn that did not end well, with how it should be drawn. A problem the office is already dealing with (it
   * tries again, it waits for the plan, it carried on) is told quietly. Only what has stopped for good is 'stopped'.
   */
  private moods(e: Employee, entries: ChatEntry[]) {
    const store = this.office.store;
    const last = store.runsOf(e.id, 1)[0] as Run | undefined;
    const vendor = store.vendorState(e.vendor);
    const queued = store.queuedFor(e.id).length > 0;
    return entries.map((en) => {
      if (en.type !== 'turn' || en.run.status === 'ok' || en.run.status === 'running') return en;
      const r = en.run;
      const latest = last?.id === r.id;
      let mood: Mood = 'quiet';
      let after = '';
      if (r.status === 'stopped') after = '';
      else if (store.messagesOfRun(r.id).some((m) => m.state === 'failed')) mood = 'stopped';
      else if (latest && e.status === 'blocked') mood = 'stopped';
      else if (latest && e.status === 'interrupted') mood = 'resume';
      else if (r.errorKind === 'auth') { if (latest && vendor.state === 'signed_out') mood = 'stopped'; else after = 'carried on once the sign-in was back'; }
      else if (r.errorKind === 'missing') after = latest && vendor.state === 'missing' ? 'it waits until the program is installed' : 'carried on once the program was there';
      else if (r.errorKind === 'limit') after = latest && vendor.state === 'limited' ? `it carries on when the plan resets${vendor.until ? ` (${hhmm(vendor.until)})` : ''}` : 'carried on when the plan reset';
      else if (r.status === 'interrupted') after = latest ? '' : 'carried on afterwards';
      else after = latest ? (queued && e.status === 'idle' ? 'trying again' : '') : 'tried again';
      return { ...en, mood, after };
    });
  }

  /** Everything that waits for the owner, in one list. */
  inbox() {
    const w = this.waiting();
    return {
      approvals: w.approvals.map((a) => this.approvalView(a)),
      guards: w.guards.map((g) => this.guardView(g)),
      reviews: w.reviews.map((r) => this.reviewView(r)),
      proposals: w.proposals.map((p) => this.proposalView(p)),
      unread: w.unread.map((m) => ({ id: m.id, fromId: m.fromId, from: this.office.nameOf(m.fromId), kind: m.kind, body: m.body.slice(0, 600), createdAt: m.createdAt })),
      /** Cut off when the office last closed: nothing is wrong with them, and nothing runs until the owner says so. */
      cut: this.office.store.active().filter((e) => e.status === 'interrupted')
        .map((e) => ({ id: e.id, name: e.name, title: e.title, project: this.office.store.project(e.projectId)?.name ?? '' })),
    };
  }

  /**
   * A shown file, and what may be done with it. A name can be a link to something else (a "picture" that leads to a
   * program), so the kind is read from the place the name really leads to, never from the name, and that place is the
   * one handed on to be displayed or opened.
   */
  private itemFacts(i: Item) {
    const isFile = isAbsolute(i.ref);
    let file: string | null = null;
    if (isFile) {
      try { const real = realpathSync.native(i.ref); if (statSync(real).isFile()) file = real; } catch { /* not there */ }
    }
    const ext = file ? extname(file).toLowerCase() : '';
    // A plain text file shows its first lines in the side panel. Read from where the name really leads, like the rest.
    let peek: string | null = null;
    if (file && !i.text && TEXT.has(ext)) {
      try {
        // Opened without following a link and without waiting, then looked at again: what is read is a plain file,
        // even if the name was pointed somewhere else (a pipe that never answers, say) since it was checked.
        const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
        try {
          const st = fstatSync(fd);
          if (st.isFile()) {
            const buf = Buffer.alloc(Math.min(st.size, PEEK));
            const n = readSync(fd, buf, 0, buf.length, 0);
            peek = buf.subarray(0, n).toString('utf8') + (st.size > PEEK ? '\n…' : '');
          }
        } finally { closeSync(fd); }
        if (peek?.includes('\u0000')) peek = null;   // not text after all
      } catch { /* shown as a file without its text */ }
    }
    const view = {
      id: i.id, runId: i.runId, kind: i.kind, title: i.title, ref: i.ref, text: i.text, peek, createdAt: i.createdAt, isFile,
      present: isFile ? file !== null : true,
      media: file ? (IMAGE.has(ext) ? 'image' : VIDEO.has(ext) ? 'video' : null) : null,
      openable: file !== null && OPENABLE.has(ext),
      link: /^https?:\/\//i.test(i.ref),
    };
    return { file, view };
  }

  private itemView(i: Item) { return this.itemFacts(i).view; }

  /** For the app's main process: where an item really is, and what may be done with it. */
  private itemRef(id: string) {
    const i = this.office.store.row<Item>('SELECT * FROM items WHERE id = ?', id);
    if (!i) throw new Error('No such item.');
    const { file, view: v } = this.itemFacts(i);
    return { ref: i.ref, file, isFile: v.isFile, present: v.present, media: v.media, openable: v.openable, link: v.link, text: i.text };
  }

  private stats(e: Employee, since: number) {
    // A turn that came in with an unpacked chat happened elsewhere, on another day's count.
    const runs = this.office.store.runsOf(e.id, 500).filter((r) => r.startedAt >= since && r.counted !== false);
    const hours = Array.from({ length: 24 }, () => 0);
    let workMs = 0, tokensIn = 0, tokensCached = 0, tokensOut = 0;
    for (const r of runs) {
      hours[new Date(r.startedAt).getHours()]++;
      workMs += (r.endedAt ?? this.now()) - r.startedAt;
      tokensIn += (r.usage?.inputTokens ?? 0) + (r.usage?.cacheWrite ?? 0);
      tokensCached += r.usage?.cacheRead ?? 0;
      tokensOut += r.usage?.outputTokens ?? 0;
    }
    return { calls: runs.length, failed: runs.filter((r) => r.status === 'error' || r.status === 'timeout').length, workMs, tokensIn, tokensCached, tokensOut, hours };
  }

  /** One employee's whole desk: the chat, what it has shown, what waits for the owner there, and today's numbers. */
  chat(id: string) {
    const store = this.office.store;
    const e = store.employee(id);
    if (!e) throw new Error('No such employee.');
    const since = dayStart(this.now());
    const w = this.waiting();
    const project = store.project(e.projectId);
    const chain: Array<{ id: string; name: string; title: string }> = [];
    for (let at: Employee | undefined = e, n = 0; at && n < 12; at = at.managerId ? store.employee(at.managerId) : undefined, n++) {
      chain.unshift({ id: at.id, name: at.name, title: at.title });
    }
    const current = this.office.config.defaultModels[e.vendor];
    const live = this.live.get(e.id);
    return {
      employee: this.row(e, w, since),
      project: project ? { id: project.id, name: project.name, folder: project.folder, brief: project.brief, shared: project.extraFolders, categoryId: project.categoryId ?? null } : null,
      chain,
      entries: this.moods(e, this.office.chat(id, 200)).map((en) => (en.type === 'turn' ? { ...en, sentTo: en.sentTo.map(you) }
        // A request that was answered: what was asked, in short, and what the owner said to it.
        : en.type === 'asked' ? { type: 'asked' as const, at: en.at, id: en.approval.id, tool: en.approval.tool, text: approvalText(en.approval, 600).text, state: en.approval.state, note: en.approval.note }
        : { ...en, from: you(en.from), to: you(en.to) })),
      /** Names for the ids that appear in the mail, so the window can say who is above, below or beside. */
      below: e.status === 'archived' ? [] : store.reports(e.id).map((x) => x.id),
      items: store.itemsOf(id).map((i) => this.itemView(i)),
      approvals: w.approvals.filter((a) => a.employeeId === id).map((a) => this.approvalView(a)),
      guards: w.guards.filter((g) => g.employeeId === id).map((g) => this.guardView(g)),
      reviews: w.reviews.filter((r) => r.requesterId === id).map((r) => this.reviewView(r)),
      proposals: w.proposals.filter((p) => p.employeeId === id).map((p) => this.proposalView(p)),
      permissions: [...new Set([...LEVELS[e.vendor], e.permission])].sort((a, b) => PERMISSIONS.indexOf(b) - PERMISSIONS.indexOf(a)),
      live: live ? { runId: live.runId, startedAt: live.startedAt, log: live.log.slice(0, LIVE_MAX) } : null,
      stats: this.stats(e, since),
      models: [...new Set([e.model, ...MODELS[e.vendor], current.model])],
      efforts: [...new Set([...(e.effort ? [e.effort] : []), ...EFFORTS])],
    };
  }

  /** What a finished turn did, step by step. */
  steps(runId: string): LiveEntry[] {
    const run = this.office.store.run_(runId);
    if (!run) throw new Error('No such turn.');
    try {
      const log = JSON.parse(readFileSync(join(this.office.home, 'runs', run.id, 'steps.json'), 'utf8'));
      return Array.isArray(log) ? log.slice(0, LIVE_MAX) : [];
    } catch { return []; }
  }

  // ------------------------------------------------------------------ what the window may change

  private send(id: string, text: unknown, files: unknown) {
    const body = str(text, 'message', 200_000);
    const list = Array.isArray(files) ? files.slice(0, 20).map((f) => str(f, 'file name', 2000)) : [];
    for (const f of list) if (!isAbsolute(f) || !existsSync(f)) throw new Error(`That file is not there: ${f}`);
    return this.office.send(id, body, { files: list }).id;
  }

  /**
   * The owner's yes or no to one request. The same rules as in the terminal: a yes counts only for the request it names,
   * only once that request has been in front of the owner long enough to be read, and a long one only when read to its end.
   */
  private decide(id: string, action: unknown, opts: unknown) {
    if (action !== 'allow' && action !== 'deny') throw new Error('A request is answered with allow or deny.');
    const o = (typeof opts === 'object' && opts !== null ? opts : {}) as { note?: unknown; always?: unknown; read?: unknown };
    const a = this.office.store.approval(id);
    if (!a) throw new Error('No such request.');
    if (action === 'allow' && a.state === 'open') {
      const since = this.shown.get(id);
      if (since === undefined || this.now() - since < READ_MS) throw new Error('That request only just came up. Read it first, then answer.');
      if (approvalText(a).text.length > SCREEN && o.read !== true) throw new Error('That is a long request. Read it to the end first, then answer.');
    }
    const done = this.office.decide(id, action, { note: typeof o.note === 'string' ? o.note : undefined, always: o.always === true });
    return { id: done.id, state: done.state };
  }

  private model(v: unknown): string | undefined {
    if (v === undefined || v === null || v === '') return undefined;
    if (typeof v !== 'string' || !MODEL_NAME.test(v)) throw new Error('That is not a model name.');
    return v;
  }
  private effort(v: unknown): string | undefined {
    if (v === undefined || v === null || v === '') return undefined;
    if (typeof v !== 'string' || !EFFORTS.includes(v)) throw new Error('That is not an effort level.');
    return v;
  }
  private permission(v: unknown, vendor: Vendor): Permission | undefined {
    if (v === undefined || v === null || v === '') return undefined;
    if (typeof v !== 'string' || !LEVELS[vendor].includes(v as Permission)) throw new Error('That is not a permission level this employee can have.');
    return v as Permission;
  }
  private vendor(v: unknown): Vendor {
    if (v !== 'claude' && v !== 'codex') throw new Error('Say which program the employee runs on: Claude or Codex.');
    return v;
  }
  /** What choosing this vault (or none) would do, in names: for the question the app asks before it is done. */
  private vaultPlan(path: unknown) {
    const plan = this.office.vaultPlan(path === null ? null : this.filePath(path));
    const names = (list: Array<{ name: string }>) => list.map((x) => x.name);
    return { folder: plan.folder, was: plan.was, projects: names(plan.projects), later: names(plan.later), overlap: names(plan.overlap), writers: names(plan.writers), free: names(plan.free) };
  }

  /** What moving this project would do, in names, and `check`: the same facts as one string, which comes back with the owner's yes. */
  private movePlan(projectId: string, categoryId: string | null) {
    const plan = this.office.movePlan(projectId, categoryId);
    const names = (list: Array<{ name: string }>) => list.map((x) => x.name);
    const view = { project: plan.project.name, from: plan.from?.name ?? null, to: plan.to?.name ?? null, gains: plan.gains, loses: plan.loses, writers: names(plan.writers), free: names(plan.free) };
    return { ...view, check: JSON.stringify(view) };
  }
  private moveSet(projectId: string, categoryId: string | null, check: unknown) {
    if (this.movePlan(projectId, categoryId).check !== check) throw new Error(CHANGED);
    const p = this.office.moveProject(projectId, categoryId);
    return { project: p.name, category: p.categoryId ? this.office.store.category(p.categoryId)?.name ?? null : null };
  }
  private removePlan(categoryId: string) {
    const plan = this.office.removePlan(categoryId);
    const names = (list: Array<{ name: string }>) => list.map((x) => x.name);
    const view = { name: plan.category.name, projects: names(plan.projects), later: names(plan.later), gains: plan.gains, loses: plan.loses, stays: names(plan.stays), writers: names(plan.writers), free: names(plan.free) };
    return { ...view, check: JSON.stringify(view) };
  }
  private categoryVaultPlan(categoryId: string, path: unknown) {
    const plan = this.office.categoryVaultPlan(categoryId, path === null ? null : this.filePath(path));
    const names = (list: Array<{ name: string }>) => list.map((x) => x.name);
    const view = {
      category: plan.category.name, folder: plan.folder, was: plan.was, next: plan.next, projects: names(plan.projects), later: names(plan.later),
      overlap: names(plan.overlap), strips: names(plan.strips), sheds: [...new Set(plan.sheds.flatMap((x) => x.folders))], stays: names(plan.stays), writers: names(plan.writers), free: names(plan.free),
    };
    return { ...view, check: JSON.stringify(view) };
  }

  private filePath(v: unknown): string {
    let p = str(v, 'file name', 2000).trim();
    // "~" is the owner's home folder, as it is everywhere else on a Mac.
    if (p === '~' || p.startsWith('~/')) p = join(homedir(), p.slice(1));
    if (!isAbsolute(p)) throw new Error('Write the folder out in full, starting with / or ~/.');
    return p;
  }

  /**
   * From the chat's message box: which model answers, how hard it thinks, what it may do without asking, and its title.
   * Whether an employee may change the office's own program is never set from the window.
   */
  private set(id: string, patch: unknown) {
    const p = obj(patch);
    const now = this.office.store.employee(id);
    if (!now) throw new Error('No such employee.');
    const next: { model?: string; effort?: string; permission?: Permission; title?: string } = {};
    if (p.model !== undefined) next.model = this.model(p.model) ?? now.model;
    if (p.effort !== undefined) next.effort = this.effort(p.effort) ?? now.effort;
    if (p.permission !== undefined) next.permission = this.permission(p.permission, now.vendor) ?? now.permission;
    if (p.title !== undefined) {
      const title = oneLine(str(p.title, 'title', 200), 120);
      if (!title) throw new Error('A title cannot be empty.');
      next.title = title;
    }
    const e = this.office.updateEmployee(id, next);
    return { model: e.model, effort: e.effort, permission: e.permission, title: e.title };
  }

  // ------------------------------------------------------------------ hiring, and new projects

  /** A new worker, under the employee the owner clicked on, or under the project's manager. */
  private hire(spec: unknown) {
    const s = obj(spec);
    // Said before anyone is hired: a first message too long to send would leave a new employee with nothing to do.
    if (typeof s.first === 'string' && Buffer.byteLength(s.first.trim()) > 200_000) throw new Error('The first message is too long for one message. Put the long part in a file and attach it.');
    const store = this.office.store;
    const under = typeof s.under === 'string' ? store.employee(s.under) : undefined;
    const project = under ? store.project(under.projectId) : typeof s.projectId === 'string' ? store.project(s.projectId) : undefined;
    if (!project || (under && under.status === 'archived')) throw new Error('Say where the new employee joins.');
    const vendor = this.vendor(s.vendor);
    // A project that has no manager (made from the terminal, or left without one) gets one here; nobody else is hired as one.
    const lead = s.asManager === true && !under && !store.employees(project.id).some((x) => x.tier === 'manager' && x.status !== 'archived');
    const e = this.office.addEmployee({
      projectId: project.id, tier: lead ? 'manager' : 'worker', name: str(s.name, 'name', 40), title: oneLine(typeof s.title === 'string' ? s.title : '', 120) || (lead ? TEMPLATES.manager.title : 'Employee'),
      description: (typeof s.job === 'string' ? s.job.trim().slice(0, 4000) : '')
        || (lead ? (project.extraFolders.length ? TEMPLATES.manager.description : TEMPLATES.manager.description.replace(/ You also keep this project's knowledge in the owner's vault\.$/, '')) : ''),
      vendor, model: this.model(s.model), effort: this.effort(s.effort),
      permission: this.permission(s.permission, vendor), vaultWrite: s.vaultWrite === true,
      managerId: lead ? undefined : under ? under.id : store.employees(project.id).find((x) => x.tier === 'manager' && x.status !== 'archived')?.id ?? null,
    });
    const first = typeof s.first === 'string' ? s.first.trim().slice(0, 200_000) : '';
    if (first) this.office.send(e.id, first);
    return { id: e.id, name: e.name };
  }

  /** A new project, with the project manager who runs it. The manager reports to the orchestrator and keeps the vault like the others. */
  private newProject(spec: unknown) {
    const s = obj(spec);
    const store = this.office.store;
    const name = oneLine(str(s.name, 'project name', 80), 60);
    if (!name) throw new Error('A project needs a name.');
    // "Café Launch" is "cafe-launch": Latin letters lose their accents, other scripts stay as they are written, and the rest becomes a dash.
    const spelled = name.normalize('NFKD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
    const folderName = [...spelled].slice(0, 40).join('').replace(/-+$/, '') || 'project';
    // The manager's name is an address other employees type, so it is made of plain letters only.
    const slug = spelled.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'project';
    const vendor = this.vendor(s.vendor ?? 'claude');
    const taken = (n: string) => store.active().some((x) => x.name.toLowerCase() === n.toLowerCase());
    let manager = typeof s.manager === 'string' ? s.manager.trim() : '';
    if (!manager) {
      // Made from whole words of the project's name, and numbered if someone already has it.
      const stem = whole_words(slug, 20);
      const made = `${/^[a-z]/.test(stem) ? stem : `team-${stem}`.slice(0, 20).replace(/-+$/, '')}-pm`;
      manager = made;
      for (let i = 2; taken(manager) && i < 50; i++) manager = `${made.slice(0, 21)}-${i}`;
    }
    // Checked before anything is made, so a refused name does not leave a project behind with nobody to run it.
    if (store.projects().some((x) => sameName(x.name, name))) throw new Error(`There is already a project called ${name}.`);
    if (!EMPLOYEE_NAME.test(manager)) throw new Error(`"${manager}" cannot be used as the manager's name: up to 24 letters, digits, - or _, starting with a letter.`);
    if (taken(manager)) throw new Error(`The name ${manager} is taken. Give the manager another.`);
    const model = this.model(s.model);
    const effort = this.effort(s.effort);
    const permission = this.permission(s.permission, vendor);
    const category = s.categoryId === undefined || s.categoryId === null || s.categoryId === '' ? null : store.category(str(s.categoryId, 'name', 80));
    if (category === undefined) throw new Error('No such category.');
    let folder: string;
    /** A folder made here, for this project: taken away again if the project is not made after all. */
    let made: string | null = null;
    if (typeof s.folder === 'string' && s.folder.trim()) {
      folder = this.filePath(s.folder);
      if (!existsSync(folder)) {
        // Only ever one new folder, in a place that is already there, and only when the owner has said so.
        if (!existsSync(dirname(folder))) throw new Error(`There is no folder at ${dirname(folder)} to make it in. Check the path.`);
        if (s.createFolder !== true) throw new Error(`That folder is not there yet: ${folder}`);
        mkdirSync(folder);
        made = folder;
      }
    } else {
      // A folder of its own in the office: numbered when another project already has that name's folder.
      const taken = new Set(store.projects().map((p) => p.folder.toLowerCase()));
      const spot = (n: string) => { const at = join(this.office.home, 'teams', n); try { return realpathSync.native(at); } catch { return at; } };
      let n = folderName;
      for (let i = 2; taken.has(spot(n).toLowerCase()) && i < 500; i++) n = `${folderName}-${i}`;
      folder = join(this.office.home, 'teams', n);
      if (!existsSync(folder)) made = folder;
      mkdirSync(folder, { recursive: true });
    }
    const undo = () => { if (!made) return; try { rmSync(join(made, 'OFFICE.md'), { force: true }); rmdirSync(made); } catch { /* something else is in it by now: it stays */ } };
    // The shared folders (the vault) are the ones the orchestrator's own project has.
    // A project made in a category that has notes of its own reads those in the vault's place.
    const chief = store.active().find((x) => x.tier === 'orchestrator');
    const shared = s.shareVault === false ? [] : category?.vault ? [category.vault] : chief ? store.project(chief.projectId)?.extraFolders ?? [] : [];
    let project;
    try { project = this.office.createProject({ name, folder, extraFolders: shared, categoryId: category?.id ?? null, brief: typeof s.brief === 'string' ? s.brief.trim().slice(0, 4000) : '' }); }
    catch (err) { undo(); throw err; }
    const t = TEMPLATES.manager;
    // The line about the vault is only for a project that has one.
    const job = shared.length ? t.description : t.description.replace(/ You also keep this project's knowledge in the owner's vault\.$/, '');
    // A project is never left behind with nobody to run it.
    let m;
    try { m = this.office.addEmployee({ projectId: project.id, tier: 'manager', name: manager, title: t.title, description: job, vendor, model, effort, permission }); }
    catch (err) { this.office.removeEmptyProject(project.id); undo(); throw err; }
    return { projectId: project.id, managerId: m.id, folder: project.folder };
  }

  /** A project's name and brief, from the window. Its folder and what it shares are not changed from here. */
  private setProject(id: string, patch: unknown) {
    const p = obj(patch);
    const next: { name?: string; brief?: string } = {};
    if (p.name !== undefined) next.name = oneLine(str(p.name, 'project name', 80), 60);
    if (p.brief !== undefined) next.brief = typeof p.brief === 'string' ? p.brief.trim().slice(0, 4000) : '';
    const done = this.office.updateProject(id, next);
    return { id: done.id, name: done.name, brief: done.brief };
  }

  /** An orchestrator, seated above the project managers. Its own small project folder is made inside the office. */
  private orchestrator(spec: unknown) {
    const s = obj(spec);
    const vendor = this.vendor(s.vendor ?? 'claude');
    // Its own folder, and nobody else's: "company", or the next free one when a project already works there.
    const used = new Set(this.office.store.projects().filter((p) => !(p.status === 'active' && p.name.toLowerCase() === 'company')).map((p) => p.folder.toLowerCase()));
    const spot = (n: string) => { const at = join(this.office.home, 'teams', n); try { return realpathSync.native(at); } catch { return at; } };
    let seat = 'company';
    for (let i = 2; used.has(spot(seat).toLowerCase()) && i < 500; i++) seat = `company-${i}`;
    const folder = join(this.office.home, 'teams', seat);
    mkdirSync(folder, { recursive: true });
    const t = TEMPLATES.orchestrator;
    const e = this.office.addOrchestrator({
      name: str(s.name, 'name', 40), title: t.title, description: t.description.replace(/ You also keep the owner's vault in order across projects\.$/, ''),
      vendor, model: this.model(s.model), effort: this.effort(s.effort), permission: this.permission(s.permission, vendor),
    }, folder);
    return { id: e.id, name: e.name };
  }

  /** The owner's answer to a suggestion to hire: take it up (as suggested, or with changes), or let it go. */
  private proposal(id: string, action: unknown, over: unknown) {
    if (action === 'dismiss') { this.office.dismissProposal(id); return true; }
    if (action !== 'hire') throw new Error('A suggestion is answered with hire or dismiss.');
    const o = obj(over);
    const p = this.office.store.proposal(id);
    const by = p ? this.office.store.employee(p.employeeId) : undefined;
    if (!p || !by) throw new Error('No such suggestion.');
    const vendor = o.vendor === undefined ? by.vendor : this.vendor(o.vendor);
    const e = this.office.hireProposal(id, {
      vendor, model: this.model(o.model), effort: this.effort(o.effort), permission: this.permission(o.permission, vendor), raise: o.raise === true,
      ...(typeof o.name === 'string' && o.name ? { name: str(o.name, 'name', 40) } : {}),
      ...(typeof o.title === 'string' && o.title.trim() ? { title: oneLine(o.title, 120) } : {}),
      // A job the owner emptied stays empty: the suggester's text comes back only when the owner sent none at all.
      ...(typeof o.job === 'string' ? { description: o.job.trim().slice(0, 4000) } : {}),
      ...(typeof o.brief === 'string' ? { brief: o.brief.slice(0, 200_000) } : {}),
      ...(Array.isArray(o.files) ? { files: o.files.filter((x): x is string => typeof x === 'string').slice(0, 20) } : {}),
    });
    return { id: e.id, name: e.name };
  }

  private async unpackFrom(path: string, projectId: string, keepFolder: string | null) {
    const e = await unpackChat(this.office, path, { projectId, keepFolder });
    this.tell({ type: 'changed', what: 'employee', ids: [e.id] });
    return { id: e.id, name: e.name };
  }

  // ------------------------------------------------------------------ settings, and the programs behind the employees

  settings() {
    const c = this.office.config;
    const store = this.office.store;
    return {
      home: this.office.home,
      defaultModels: c.defaultModels, defaultPermission: c.defaultPermission, maxConcurrent: c.maxConcurrent, vendorDailyCalls: c.vendorDailyCalls,
      turnMinutes: Math.round(c.callTimeoutMs / 60_000), quietMinutes: Math.round(c.quietTimeoutMs / 60_000), vaultRoundDays: c.vaultRoundDays,
      /** Housekeeping: days until an unused chat sleeps, days until a sleeping one is sorted, days a turn's raw output is kept. 0 = never. */
      sleepAfterDays: c.sleepAfterDays, sortAfterDays: c.sortAfterDays, keepRawDays: c.keepRawDays,
      vendors: VENDORS.map((v) => ({ vendor: v, models: [...new Set([c.defaultModels[v].model, ...MODELS[v]])], levels: LEVELS[v] })),
      efforts: EFFORTS, permissions: PERMISSIONS,
      /** What each number may be, so the window can say it beside the field and not only after a mistake. */
      ranges: RANGES,
      /** Ready-made jobs for the hire form. The two that run things are not hired this way. */
      templates: Object.entries(TEMPLATES).filter(([k]) => k !== 'orchestrator' && k !== 'manager')
        .map(([key, t]) => ({ key, title: t.title, job: t.description, model: t.model ?? null, permission: t.permission ?? null, vaultWrite: t.vaultWrite === true })),
      projects: store.projects().filter((p) => p.status === 'active').map((p) => ({ id: p.id, name: p.name, categoryId: p.categoryId ?? null })),
      /** Ready-made sets of categories, with their text, for an office that has none. */
      categoryTemplates: Object.entries(CATEGORY_TEMPLATES).map(([key, t]) => ({ key, name: t.name, about: t.about, categories: t.categories })),
      hasOrchestrator: store.active().some((e) => e.tier === 'orchestrator'),
      orchestrator: (() => { const c = store.active().find((e) => e.tier === 'orchestrator'); return c ? { id: c.id, name: c.name } : null; })(),
      /** The folders a new project is given to read: those of the orchestrator's own project. */
      vault: (() => { const c = store.active().find((e) => e.tier === 'orchestrator'); return c ? store.project(c.projectId)?.extraFolders ?? [] : []; })(),
      /** Whether any project shares a folder at all: the vault settings mean nothing without one. */
      anyShared: store.projects().some((p) => p.status === 'active' && p.extraFolders.length > 0),
    };
  }

  /** Every number and name is checked here; the rest of config.json (house rules, a guard hook) is never touched from the window. */
  private setSettings(patch: unknown) {
    const p = obj(patch);
    const c = this.office.config;
    const next: Partial<Config> = {};
    if (p.defaultModels !== undefined) {
      const m = obj(p.defaultModels);
      const out = { ...c.defaultModels };
      for (const v of VENDORS) {
        if (m[v] === undefined) continue;
        const one = obj(m[v]);
        out[v] = { model: this.model(one.model) ?? c.defaultModels[v].model, effort: this.effort(one.effort) ?? c.defaultModels[v].effort };
      }
      next.defaultModels = out;
    }
    if (p.defaultPermission !== undefined) {
      if (typeof p.defaultPermission !== 'string' || !PERMISSIONS.includes(p.defaultPermission as Permission)) throw new Error('That is not a permission level.');
      next.defaultPermission = p.defaultPermission as Permission;
    }
    const perVendor = (v: unknown, what: string, min: number, max: number, now: Record<Vendor, number>) => {
      const m = obj(v);
      const out = { ...now };
      for (const k of VENDORS) if (m[k] !== undefined) out[k] = whole(m[k], what, min, max);
      return out;
    };
    if (p.maxConcurrent !== undefined) next.maxConcurrent = perVendor(p.maxConcurrent, 'Working at once', ...RANGES.maxConcurrent, c.maxConcurrent);
    if (p.vendorDailyCalls !== undefined) next.vendorDailyCalls = perVendor(p.vendorDailyCalls, 'Turns a day', ...RANGES.vendorDailyCalls, c.vendorDailyCalls);
    if (p.turnMinutes !== undefined) next.callTimeoutMs = whole(p.turnMinutes, 'Longest turn, in minutes,', ...RANGES.turnMinutes) * 60_000;
    if (p.quietMinutes !== undefined) next.quietTimeoutMs = whole(p.quietMinutes, 'Cut a silent turn after, in minutes,', ...RANGES.quietMinutes) * 60_000;
    if (p.vaultRoundDays !== undefined) next.vaultRoundDays = whole(p.vaultRoundDays, 'Vault tidy-up, in days,', ...RANGES.vaultRoundDays);
    if (p.sleepAfterDays !== undefined) next.sleepAfterDays = whole(p.sleepAfterDays, 'Days until an unused chat sleeps', ...RANGES.sleepAfterDays);
    if (p.sortAfterDays !== undefined) next.sortAfterDays = whole(p.sortAfterDays, 'Days until a sleeping chat is sorted', ...RANGES.sortAfterDays);
    if (p.keepRawDays !== undefined) next.keepRawDays = whole(p.keepRawDays, 'Days a turn\'s raw output is kept', ...RANGES.keepRawDays);
    // A turn is cut at its longest anyway, so a longer silence than that would never be reached.
    const longest = next.callTimeoutMs ?? c.callTimeoutMs;
    const silence = next.quietTimeoutMs ?? c.quietTimeoutMs;
    if ((next.callTimeoutMs !== undefined || next.quietTimeoutMs !== undefined) && silence > longest) {
      throw new Error(`A silent turn cannot be given longer (${Math.round(silence / 60_000)} minutes) than the longest a turn may run (${Math.round(longest / 60_000)} minutes).`);
    }
    if (!Object.keys(next).length) throw new Error('Nothing to change.');
    this.office.setConfig(next);
    return this.settings();
  }

  /**
   * The programs the employees run on, and whether each is signed in. Asked of the programs themselves, with their own
   * status commands: the office never reads a login file, and never passes on who the account belongs to.
   */
  private async connections() {
    const store = this.office.store;
    const version = async (bin: string) => { const v = await capture(bin, ['--version']); return v.code === 0 ? (v.out.split('\n').find((l) => /\d/.test(l) && !/warning/i.test(l)) ?? '').trim().slice(0, 60) : null; };
    const claude = async () => {
      const v = await version(PROGRAM.claude);
      if (v === null) return { found: false, version: null, signedIn: null as boolean | null, detail: 'The claude program was not found on this Mac.' };
      const s = await capture(PROGRAM.claude, ['auth', 'status', '--json']);
      try {
        const j = JSON.parse(s.out.slice(s.out.indexOf('{'), s.out.lastIndexOf('}') + 1)) as Record<string, unknown>;
        const plan = typeof j.subscriptionType === 'string' && /^[a-z0-9 _-]{1,20}$/i.test(j.subscriptionType) ? `${j.subscriptionType[0].toUpperCase()}${j.subscriptionType.slice(1)} plan` : '';
        return { found: true, version: v, signedIn: j.loggedIn === true, detail: j.loggedIn === true ? (plan ? `Signed in, ${plan}` : 'Signed in') : 'Not signed in' };
      } catch { return { found: true, version: v, signedIn: null, detail: 'Its sign-in could not be read. Use Test.' }; }
    };
    const codex = async () => {
      const v = await version(PROGRAM.codex);
      if (v === null) return { found: false, version: null, signedIn: null as boolean | null, detail: 'The codex program was not found on this Mac.' };
      const s = await capture(PROGRAM.codex, ['login', 'status']);
      const yes = /logged in/i.test(s.out) && !/not logged in/i.test(s.out);
      return { found: true, version: v, signedIn: yes, detail: yes ? (/chatgpt/i.test(s.out) ? 'Signed in with ChatGPT' : 'Signed in') : 'Not signed in' };
    };
    const antigravity = async () => {
      const v = await version(PROGRAM.antigravity);
      if (v === null) return { found: false, version: null, signedIn: null as boolean | null, detail: 'The agy program was not found on this Mac.' };
      const s = await capture(PROGRAM.antigravity, ['login', '--status']);
      return { found: true, version: v, signedIn: s.code === 0, detail: s.code === 0 ? 'Signed in' : 'Not signed in' };
    };
    const [a, b, g] = await Promise.all([claude(), codex(), antigravity()]);
    const officeView = (v: Vendor) => { const s = store.vendorState(v); return { state: s.state, detail: s.detail, checkedAt: s.checkedAt, planUse: s.planUse, until: s.until }; };
    return [
      { key: 'claude', name: 'Claude', maker: 'Anthropic', program: 'claude', hireable: true, ...a, office: officeView('claude') },
      { key: 'codex', name: 'Codex', maker: 'OpenAI (ChatGPT)', program: 'codex', hireable: true, ...b, office: officeView('codex') },
      { key: 'antigravity', name: 'Antigravity', maker: 'Google (Gemini)', program: 'agy', hireable: false, ...g, office: null },
    ];
  }

  /**
   * Whether each program is on this machine at all, for the forms that hire. Asked of the program (its version), and
   * kept for a minute. A program that was missing and is there now is tested again, so its employees stop waiting.
   */
  private async programs() {
    if (!this.found || this.now() - this.found.at > 60_000) {
      const has = async (bin: string) => (await capture(bin, ['--version']).catch(() => ({ code: 1 }))).code === 0;
      const [claude, codex] = await Promise.all([has(PROGRAM.claude), has(PROGRAM.codex)]);
      this.found = { at: this.now(), value: { claude, codex } };
      for (const v of VENDORS) {
        if (this.found.value[v] && this.office.store.vendorState(v).state === 'missing') void this.office.selfTest(v).catch(() => {});
      }
    }
    return this.found.value;
  }

  /**
   * What the programs bring with them, as they list it themselves: connectors (tool servers), plugins and skills.
   * Names and a state only. Where a connector lives (a command, an address) is never passed on: it can hold a key.
   */
  private async capabilities() {
    const NAME = /^[\w .:@/+-]{1,80}$/;
    const lines = async (bin: string, args: string[]) => { const r = await capture(bin, args, 60_000).catch(() => null); return r && r.code === 0 ? r.out.split('\n') : null; };
    const claudeConnectors = async () => {
      const out = await lines(PROGRAM.claude, ['mcp', 'list']);
      if (!out) return null;
      return out.flatMap((l) => {
        const m = /^(.+?): .* - (\S)\s*(.*)$/.exec(l.trim());
        if (!m || !NAME.test(m[1])) return [];
        const state = /connected/i.test(m[3]) ? 'ok' : /auth/i.test(m[3]) ? 'sign-in' : 'off';
        return [{ name: m[1].replace(/^plugin:([^:]+):\1$/, '$1').replace(/^plugin:/, '').replace(/^claude\.ai /, ''), from: m[1].startsWith('plugin:') ? 'plugin' : m[1].startsWith('claude.ai ') ? 'claude.ai' : 'yours', state }];
      });
    };
    const claudePlugins = async () => {
      const out = await lines(PROGRAM.claude, ['plugin', 'list']);
      if (!out) return null;
      const list: Array<{ name: string; on: boolean }> = [];
      for (const l of out) {
        const head = /^\s*❯\s+(\S+)/.exec(l);
        if (head && NAME.test(head[1])) list.push({ name: head[1].replace(/@.*$/, ''), on: true });
        else if (/^\s*Status:/.test(l) && list.length) list[list.length - 1].on = /enabled/i.test(l) && !/disabled/i.test(l);
      }
      return list;
    };
    const codexConnectors = async () => {
      const out = await lines(PROGRAM.codex, ['mcp', 'list']);
      if (!out) return null;
      return out.slice(1).map((l) => l.trim().split(/\s{2,}/)[0]).filter((n) => n && NAME.test(n)).map((name) => ({ name }));
    };
    const skills = () => {
      try {
        return readdirSync(join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'skills'), { withFileTypes: true })
          .filter((d) => (d.isDirectory() || d.isSymbolicLink()) && NAME.test(d.name) && !d.name.startsWith('.')).map((d) => d.name).sort();
      } catch { return []; }
    };
    const [connectors, plugins, codex] = await Promise.all([claudeConnectors(), claudePlugins(), codexConnectors()]);
    const [hasClaude, hasCodex] = await Promise.all([capture(PROGRAM.claude, ['--version']).then((v) => v.code === 0, () => false), capture(PROGRAM.codex, ['--version']).then((v) => v.code === 0, () => false)]);
    /** Why a list is empty-handed: said beside it, so "could not be read" is never the whole story. */
    const why = { claude: hasClaude ? 'The claude program did not answer when asked for this list.' : 'Claude is not installed on this Mac.',
      codex: hasCodex ? 'The codex program did not answer when asked for this list.' : 'Codex is not installed on this Mac.' };
    return { claude: { connectors, plugins, skills: skills() }, codex: { connectors: codex }, why };
  }
}

interface Channel {
  send?(message: unknown, callback?: (error: Error | null) => void): boolean;
  on(event: 'message', listener: (message: unknown) => void): unknown;
}

/** Carry calls and events over a process channel. */
export function serve(host: Host, channel: Channel, onClose: () => void = () => {}) {
  const post = (m: unknown) => { try { channel.send?.(m); } catch { /* the window went away */ } };
  host.tell = (ev) => post({ ev: clean(ev) });
  channel.on('message', (raw) => {
    const m = (typeof raw === 'object' && raw !== null ? raw : {}) as { id?: unknown; method?: unknown; args?: unknown };
    if (typeof m.id !== 'number' || typeof m.method !== 'string') return;
    if (m.method === 'close') { post({ id: m.id, ok: true, result: true }); onClose(); return; }
    Promise.resolve()
      .then(() => host.call(m.method as string, Array.isArray(m.args) ? m.args : []))
      .then((result) => post({ id: m.id, ok: true, result: clean(result ?? null) }),
        (err) => post({ id: m.id, ok: false, error: screenSafe(err instanceof Error ? err.message : String(err)) }));
  });
}

function start() {
  let office: Engine;
  try {
    office = new Engine({ home: officeHome(), role: 'owner', adapters: { claude: new ClaudeAdapter(), codex: new CodexAdapter() }, program: programFolders() });
  } catch (err) {
    process.send!({ fatal: screenSafe(err instanceof Error ? err.message : String(err)) }, () => process.exit(2));
    return;
  }
  let closed = false;
  const bye = () => {
    if (closed) return;
    closed = true;
    try { office.close(); } catch { /* closing anyway */ }
    setTimeout(() => process.exit(0), 50);
  };
  serve(new Host(office), process, bye);
  process.on('disconnect', bye);
  process.on('SIGTERM', bye);
  process.on('SIGINT', bye);
  process.on('SIGHUP', bye);
  process.on('uncaughtException', (err) => { process.send?.({ ev: { type: 'trouble', text: screenSafe(`The office hit a fault: ${err.message}`) } }); });
  office.loop();
  process.send!({ ready: true, home: office.home });
}

if (process.send && fromEnv('HOST') === '1') start();
