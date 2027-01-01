// The office, for the window.
//
//   window (can reach nothing by itself) -> the app's main process (a short list of calls) -> this file -> Engine
//
// The app's main process starts this file with the system's Node and the two talk over the channel they were started
// with. No port is opened, so nothing else on the machine can reach the office through here. Every call is checked
// again on this side, and every piece of text that leaves for the screen goes through the same filter the terminal uses.
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { extname, isAbsolute, join } from 'node:path';
import type { StreamEvent } from './adapters/adapter.ts';
import { ALWAYS_ASK, ClaudeAdapter, TOOL_NAME } from './adapters/claude.ts';
import { CodexAdapter } from './adapters/codex.ts';
import { officeHome } from './config.ts';
import { Engine, approvalText } from './engine.ts';
import type { OfficeEvent } from './engine.ts';
import { screenSafe } from './handbook.ts';
import { USER, USER_NAME } from './types.ts';
import type { Approval, Employee, Guard, Item, Message, Review, Run, Vendor } from './types.ts';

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
  if (typeof v !== 'string' || !v || v.length > max) throw new Error(`The window sent a ${what} the office cannot use.`);
  return v;
};

export class Host {
  readonly office: Engine;
  /** Set by whoever carries events to the window. */
  tell: (ev: WindowEvent) => void = () => {};
  private now: () => number;
  private live = new Map<string, LiveRun>();
  private shown = new Map<string, number>();   // approval id -> when it first went to the window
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
      archivePage: () => this.office.archivePage(),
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
      archive: (e) => { this.office.archive(id(e)); return true; },
      restore: (e) => this.office.restore(id(e)).id,
      selfTest: () => this.office.selfTest(),
      // For the app's main process only: the window never gets a path to act on, it names an item.
      itemRef: (i) => this.itemRef(id(i)),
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
      unread: store.rows<Message>("SELECT * FROM messages WHERE to_id = 'user' AND state = 'delivered' ORDER BY seq"),
    };
  }

  private row(e: Employee, w: ReturnType<Host['waiting']>, since: number) {
    const store = this.office.store;
    const last = store.runsOf(e.id, 1)[0] as Run | undefined;
    return {
      id: e.id, projectId: e.projectId, name: e.name, title: e.title, description: e.description, vendor: e.vendor, model: e.model,
      effort: e.effort, managerId: e.managerId, manager: e.managerId ? this.office.nameOf(e.managerId) : USER_NAME, tier: e.tier,
      status: e.status, statusNote: e.statusNote, permission: e.permission, profile: e.profile, officeCode: e.officeCode,
      archivedAt: e.archivedAt, sessionTurns: e.sessionTurns,
      /** A chat carried over from outside that has not had a turn here yet. */
      notOpened: !!e.forkFrom && !e.sessionId && e.status === 'idle',
      queued: store.queuedFor(e.id).filter((m) => !m.passive).length,
      callsToday: store.callsSince(since, { employeeId: e.id }),
      contextTokens: last?.usage?.contextTokens ?? null, lastRunAt: last?.startedAt ?? null, lastRunStatus: last?.status ?? null,
      reports: e.status === 'archived' ? 0 : store.reports(e.id).length,
      waiting: w.approvals.filter((a) => a.employeeId === e.id).length + w.guards.filter((g) => g.employeeId === e.id).length
        + w.reviews.filter((r) => r.requesterId === e.id).length + w.unread.filter((m) => m.fromId === e.id).length,
      live: this.live.get(e.id)?.startedAt ?? null,
    };
  }

  status() {
    const store = this.office.store;
    const since = dayStart(this.now());
    const w = this.waiting();
    const employees = store.active();
    return {
      home: this.office.home,
      stopped: this.office.stopped(),
      vendors: (['claude', 'codex'] as Vendor[]).map((v) => ({ ...store.vendorState(v), callsToday: store.callsSince(since, { vendor: v }),
        dailyCap: this.office.config.vendorDailyCalls[v] })),
      totals: {
        working: employees.filter((e) => e.status === 'working').length,
        waiting: w.approvals.length + w.guards.length + w.reviews.length + w.unread.length,
        blocked: employees.filter((e) => e.status === 'blocked' || e.status === 'interrupted').length,
        callsToday: store.callsSince(since, {}),
        archived: store.archived().length,
      },
      projects: store.projects().filter((p) => p.status === 'active').map((p) => ({
        id: p.id, name: p.name, folder: p.folder, brief: p.brief,
        employees: store.employees(p.id).filter((e) => e.status !== 'archived').map((e) => this.row(e, w, since)),
      })),
    };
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

  /** Everything that waits for the owner, in one list. */
  inbox() {
    const w = this.waiting();
    return {
      approvals: w.approvals.map((a) => this.approvalView(a)),
      guards: w.guards.map((g) => this.guardView(g)),
      reviews: w.reviews.map((r) => this.reviewView(r)),
      unread: w.unread.map((m) => ({ id: m.id, fromId: m.fromId, from: this.office.nameOf(m.fromId), kind: m.kind, body: m.body.slice(0, 600), createdAt: m.createdAt })),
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
    const view = {
      id: i.id, runId: i.runId, kind: i.kind, title: i.title, ref: i.ref, text: i.text, createdAt: i.createdAt, isFile,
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
    const runs = this.office.store.runsOf(e.id, 500).filter((r) => r.startedAt >= since);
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
      project: project ? { id: project.id, name: project.name, folder: project.folder } : null,
      chain,
      entries: this.office.chat(id, 200),
      /** Names for the ids that appear in the mail, so the window can say who is above, below or beside. */
      below: e.status === 'archived' ? [] : store.reports(e.id).map((x) => x.id),
      items: store.itemsOf(id).map((i) => this.itemView(i)),
      approvals: w.approvals.filter((a) => a.employeeId === id).map((a) => this.approvalView(a)),
      guards: w.guards.filter((g) => g.employeeId === id).map((g) => this.guardView(g)),
      reviews: w.reviews.filter((r) => r.requesterId === id).map((r) => this.reviewView(r)),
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

  /** From the chat's message box: which model answers, and how hard it thinks. Nothing else is changed from the window yet. */
  private set(id: string, patch: unknown) {
    const p = (typeof patch === 'object' && patch !== null ? patch : {}) as { model?: unknown; effort?: unknown };
    const next: { model?: string; effort?: string } = {};
    if (p.model !== undefined) {
      if (typeof p.model !== 'string' || !MODEL_NAME.test(p.model)) throw new Error('That is not a model name.');
      next.model = p.model;
    }
    if (p.effort !== undefined) {
      if (typeof p.effort !== 'string' || !EFFORTS.includes(p.effort)) throw new Error('That is not an effort level.');
      next.effort = p.effort;
    }
    const e = this.office.updateEmployee(id, next);
    return { model: e.model, effort: e.effort };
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
    office = new Engine({ home: officeHome(), role: 'owner', adapters: { claude: new ClaudeAdapter(), codex: new CodexAdapter() } });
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
  process.on('uncaughtException', (err) => { process.send?.({ ev: { type: 'trouble', text: screenSafe(`The office hit a fault: ${err.message}`) } }); });
  office.loop();
  process.send!({ ready: true, home: office.home });
}

if (process.send && process.env.AGENT_OFFICE_HOST === '1') start();
