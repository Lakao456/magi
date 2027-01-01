// The office. It owns the queue and is the only thing that starts a turn.
//
//   mail in  -> guards (loops, chains, bursts, budgets) -> queue -> one turn per employee at a time
//   turn out -> the employee's tool calls (outbox) are checked again and posted
//            -> the final answer is routed to whoever asked
//
// Nothing here talks to a model directly: that is the adapters' job.
import { EventEmitter } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { emptyUsage } from './adapters/adapter.ts';
import type { Adapter, SelfTest, TurnRequest, TurnResult } from './adapters/adapter.ts';
import { loadConfig, toolServerPath } from './config.ts';
import { buildHandbook, buildWakeUp, sharedNotesPath } from './handbook.ts';
import type { Neighbours, Target } from './handbook.ts';
import { Store, newId } from './store.ts';
import { OFFICE, USER, USER_NAME } from './types.ts';
import type {
  Config, Employee, EmployeeStatus, Guard, GuardKind, Item, Message, MessageKind, Permission, Profile, Project,
  Review, Run, Usage, Vendor, VendorState,
} from './types.ts';

export interface EngineOptions {
  home: string;
  adapters: Partial<Record<Vendor, Adapter>>;
  config?: Partial<Config>;
  /** 'owner' runs turns (one per data folder). 'client' only reads and queues; the owner picks it up. */
  role?: 'owner' | 'client';
  now?: () => number;
  toolServer?: string;
}

export interface NewProject {
  name: string; folder: string; extraFolders?: string[]; brief?: string; dailyCallBudget?: number; headcountCap?: number;
}
export interface NewEmployee {
  projectId: string; name: string; title: string; description?: string; vendor: Vendor; model?: string; effort?: string;
  managerId?: string | null; profile?: Profile; permission?: Permission; vaultWrite?: boolean; dailyCallBudget?: number;
  directLines?: string[];
}
export type OfficeEvent = { type: string; [key: string]: unknown };
export type ChatEntry =
  | { type: 'mail'; at: number; direction: 'in' | 'out'; from: string; to: string; message: Message }
  | { type: 'turn'; at: number; run: Run; sentTo: string[] };

interface Live { runId: string; vendor: Vendor; abort: AbortController; done: Promise<void>; reason: 'owner' | 'all' | 'archive' | null }
interface Hold { kind: GuardKind; threadId: string | null; pairKey: string | null; employeeId: string | null; detail: string }

const SENDABLE = new Set<string>(['instruction', 'report', 'question', 'answer', 'note']);
const REPLY_AS: Record<string, MessageKind> = { instruction: 'report', question: 'answer', review_request: 'verdict' };
const REPLY_WORD: Record<string, string> = { report: 'a report', answer: 'an answer', verdict: 'a verdict' };
const DUPLICATE_WINDOW_MS = 10 * 60_000;
const NAME = /^[a-z][a-z0-9_-]{0,23}$/i;
const RESERVED = new Set([USER, USER_NAME, OFFICE]);
const pairOf = (a: string, b: string) => [a, b].sort().join('~');
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM'; }
}

export class Engine extends EventEmitter {
  readonly home: string;
  readonly store: Store;
  readonly config: Config;
  readonly role: 'owner' | 'client';
  private adapters: Partial<Record<Vendor, Adapter>>;
  private now: () => number;
  private toolServer: string;
  private live = new Map<string, Live>();       // by employee id
  private retryAt = new Map<string, number>();
  private pauseAfter = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private dead = false;

  constructor(opts: EngineOptions) {
    super();
    this.home = opts.home;
    this.role = opts.role ?? 'owner';
    this.store = new Store(opts.home);
    this.config = loadConfig(opts.home, opts.config);
    this.adapters = opts.adapters;
    this.now = opts.now ?? Date.now;
    this.toolServer = opts.toolServer ?? toolServerPath();
    if (this.role === 'owner') {
      this.lock();
      this.recover();
    }
  }

  // ------------------------------------------------------------------ start, stop, recovery

  private get lockPath() { return join(this.home, 'engine.lock'); }
  private get stopPath() { return join(this.home, 'STOP'); }

  private lock() {
    if (existsSync(this.lockPath)) {
      const pid = Number(readFileSync(this.lockPath, 'utf8').trim());
      if (pid && pid !== process.pid && pidAlive(pid)) {
        this.store.close();
        throw new Error(`The office is already running (process ${pid}). Use that one, or stop it first.`);
      }
    }
    writeFileSync(this.lockPath, String(process.pid));
  }

  /** After a crash or a forced quit: nothing is lost and nothing re-runs by itself. */
  private recover() {
    const now = this.now();
    for (const run of this.store.runsByStatus('running')) {
      this.store.update('runs', run.id, { status: 'interrupted', errorKind: 'stopped', error: 'The office closed while this turn was running.', endedAt: now });
      for (const m of this.store.messagesOfRun(run.id)) if (m.state === 'delivered') this.requeue(m, false);
    }
    for (const e of this.store.employees()) {
      if (e.status === 'working') {
        this.setEmployee(e.id, { status: 'interrupted', statusNote: 'The office closed mid-turn. Its mail is back in the queue; resume to run it again.' });
      }
    }
  }

  /** Keep ticking until close(). For the app and for "office run --watch". */
  loop(everyMs = 1000) {
    if (!this.timer) this.timer = setInterval(() => this.tick(), everyMs);
    this.tick();
  }

  close() {
    if (this.dead) return;
    if (this.timer) clearInterval(this.timer);
    for (const l of this.live.values()) { l.reason = 'all'; l.abort.abort(); }
    this.dead = true;
    if (this.role === 'owner') {
      // Turns still running are recorded as interrupted by the next start.
      rmSync(this.lockPath, { force: true });
    }
    this.store.close();
  }

  stopped() { return this.store.meta('stopped') === '1' || existsSync(this.stopPath); }

  /** The big red button: every running turn is cut and nothing new starts until resumeAll(). */
  stopAll() {
    this.store.setMeta('stopped', '1');
    for (const l of this.live.values()) { l.reason = 'all'; l.abort.abort(); }
    this.emitEvent({ type: 'office', stopped: true });
  }

  resumeAll() {
    this.store.setMeta('stopped', '0');
    rmSync(this.stopPath, { force: true });
    for (const e of this.store.employees()) if (e.status === 'interrupted') this.setEmployee(e.id, { status: 'idle', statusNote: null });
    this.emitEvent({ type: 'office', stopped: false });
    this.kick();
  }

  // ------------------------------------------------------------------ projects and employees

  createProject(p: NewProject): Project {
    if (!p.name.trim()) throw new Error('A project needs a name.');
    if (!isAbsolute(p.folder) || !existsSync(p.folder)) throw new Error(`The project folder must be an existing absolute path: ${p.folder}`);
    for (const d of p.extraFolders ?? []) if (!isAbsolute(d) || !existsSync(d)) throw new Error(`Shared folder not found: ${d}`);
    if (this.store.projects().some((x) => x.name.toLowerCase() === p.name.toLowerCase())) throw new Error(`There is already a project called ${p.name}.`);
    const project: Project = {
      id: newId('prj'), name: p.name.trim(), folder: p.folder, extraFolders: p.extraFolders ?? [], brief: p.brief ?? '',
      dailyCallBudget: p.dailyCallBudget ?? 0, headcountCap: p.headcountCap ?? 0, createdAt: this.now(),
    };
    this.store.insert('projects', project);
    const notes = sharedNotesPath(project);
    if (!existsSync(notes)) {
      writeFileSync(notes, `# ${project.name}: shared notes\n\nEvery employee on this project reads this file first and keeps it current.\n`
        + 'Put here what the next reader must know: decisions, where things are, what is done. Keep it short.\n'
        + (project.brief ? `\n## Brief\n\n${project.brief}\n` : ''));
    }
    this.emitEvent({ type: 'project', project });
    return project;
  }

  addEmployee(n: NewEmployee): Employee {
    const project = this.need(this.store.project(n.projectId), 'project');
    if (!NAME.test(n.name) || RESERVED.has(n.name.toLowerCase())) throw new Error(`"${n.name}" cannot be used as a name: up to 24 letters, digits, - or _, starting with a letter.`);
    const staff = this.store.employees(project.id);
    if (staff.some((x) => x.name.toLowerCase() === n.name.toLowerCase())) throw new Error(`${project.name} already has an employee called ${n.name}.`);
    if (n.managerId && !staff.some((x) => x.id === n.managerId)) throw new Error('The manager must be an employee of the same project.');
    for (const id of n.directLines ?? []) if (!this.store.employee(id)) throw new Error(`Direct line to an unknown employee: ${id}`);
    const def = this.config.defaultModels[n.vendor];
    const e: Employee = {
      id: newId('emp'), projectId: project.id, name: n.name, title: n.title, description: n.description ?? '', vendor: n.vendor,
      model: n.model || def.model, effort: n.effort ?? def.effort, managerId: n.managerId ?? null, profile: n.profile ?? 'lean',
      permission: n.permission ?? 'edit', vaultWrite: n.vaultWrite ?? false, status: 'idle', statusNote: null, sessionId: null,
      sessionTurns: 0, dailyCallBudget: n.dailyCallBudget ?? 0, failStreak: 0, directLines: n.directLines ?? [], createdAt: this.now(),
    };
    this.store.insert('employees', e);
    const boss = e.managerId ? this.nameOf(e.managerId) : USER_NAME;
    this.tellNeighbours(e, `Office update: ${e.name} (${e.title}) has joined and reports to ${boss}. You may message them.`);
    this.emitEvent({ type: 'employee', employee: e });
    return e;
  }

  updateEmployee(id: string, patch: Partial<Pick<Employee, 'title' | 'description' | 'model' | 'effort' | 'permission' | 'profile' | 'vaultWrite' | 'dailyCallBudget' | 'directLines'>>) {
    this.need(this.store.employee(id), 'employee');
    this.setEmployee(id, patch);
    return this.store.employee(id)!;
  }

  /** Move an employee under another manager (null = straight under the owner). */
  reparent(id: string, managerId: string | null) {
    const e = this.need(this.store.employee(id), 'employee');
    if (managerId) {
      const boss = this.need(this.store.employee(managerId), 'manager');
      if (boss.projectId !== e.projectId) throw new Error('The manager must be in the same project.');
      for (let up: Employee | undefined = boss; up; up = up.managerId ? this.store.employee(up.managerId) : undefined) {
        if (up.id === e.id) throw new Error(`${boss.name} already reports to ${e.name}; that would make a circle.`);
      }
    }
    const before = this.neighbourIds(e);
    this.setEmployee(id, { managerId });
    const moved = this.store.employee(id)!;
    const boss = managerId ? this.nameOf(managerId) : USER_NAME;
    const text = `Office update: ${e.name} (${e.title}) now reports to ${boss}.`;
    for (const other of new Set([...before, ...this.neighbourIds(moved)])) this.tellIfInSession(other, `${text} You may message only: ${this.allowedFor(this.store.employee(other)!).map((a) => a.name).join(', ')}.`);
    this.tellIfInSession(id, `Office update: you now report to ${boss}. You may message only: ${this.allowedFor(moved).map((a) => a.name).join(', ')}.`);
    return moved;
  }

  /** Let an employee go. Its reports move up to its manager; its waiting mail is dropped. */
  archive(id: string) {
    const e = this.need(this.store.employee(id), 'employee');
    for (const r of this.store.reports(id)) this.reparent(r.id, e.managerId);
    const l = this.live.get(id);
    if (l) { l.reason = 'archive'; l.abort.abort(); }
    for (const m of this.store.queuedFor(id)) this.store.setMessage(m.id, { state: 'dropped', note: `Not delivered: ${e.name} has left.` });
    this.setEmployee(id, { status: 'archived', statusNote: null });
    this.tellNeighbours(e, `Office update: ${e.name} (${e.title}) has left. Do not message them.`);
  }

  /** Everyone this employee may write to. The tool server gets this list, and the engine checks it again. */
  allowedFor(e: Employee): Array<{ id: string; name: string }> {
    const staff = this.store.employees(e.projectId);
    const out = new Map<string, string>();
    if (e.managerId) { const m = staff.find((x) => x.id === e.managerId); if (m) out.set(m.id, m.name); }
    else out.set(USER, USER_NAME);
    for (const x of staff) {
      if (x.id === e.id) continue;
      if (x.managerId === e.id || x.managerId === e.managerId) out.set(x.id, x.name);
    }
    for (const id of e.directLines) { const x = this.store.employee(id); if (x && x.status !== 'archived') out.set(x.id, x.name); }
    return [...out].map(([id, name]) => ({ id, name }));
  }

  private neighbours(e: Employee): Neighbours {
    const staff = this.store.employees(e.projectId);
    return {
      manager: staff.find((x) => x.id === e.managerId) ?? null,
      reports: staff.filter((x) => x.managerId === e.id),
      peers: staff.filter((x) => x.id !== e.id && x.managerId === e.managerId),
      lines: e.directLines.map((id) => this.store.employee(id)).filter((x): x is Employee => !!x && x.status !== 'archived'),
    };
  }
  private neighbourIds(e: Employee) { return this.allowedFor(e).map((a) => a.id).filter((id) => id !== USER); }
  private tellNeighbours(e: Employee, text: string) { for (const id of this.neighbourIds(e)) this.tellIfInSession(id, text); }
  /** The handbook is fixed once a conversation has begun, so later changes travel as office mail. */
  private tellIfInSession(id: string, text: string) {
    const x = this.store.employee(id);
    if (x && x.sessionId && x.status !== 'archived') this.officeNote(id, text);
  }

  nameOf(id: string): string {
    if (id === USER) return USER_NAME;
    if (id === OFFICE) return 'the office (automatic)';
    return this.store.employee(id)?.name ?? id;
  }

  find(projectName: string, employeeName: string): Employee {
    const project = this.need(this.store.projects().find((p) => p.name.toLowerCase() === projectName.toLowerCase()), `project "${projectName}"`);
    return this.need(this.store.employees(project.id).find((e) => e.name.toLowerCase() === employeeName.toLowerCase()), `employee "${employeeName}" in ${project.name}`);
  }

  private need<T>(v: T | undefined | null, what: string): T {
    if (v === undefined || v === null) throw new Error(`No such ${what}.`);
    return v;
  }

  private setEmployee(id: string, patch: Partial<Employee>) {
    this.store.update('employees', id, patch);
    this.emitEvent({ type: 'employee', employee: this.store.employee(id) });
  }

  // ------------------------------------------------------------------ mail

  /** A message from the owner. It starts a new thread and is never held back. */
  send(toId: string, body: string, opts: { kind?: MessageKind; files?: string[] } = {}): Message {
    const e = this.need(this.store.employee(toId), 'employee');
    if (e.status === 'archived') throw new Error(`${e.name} has left the office.`);
    if (!body.trim()) throw new Error('The message is empty.');
    const files = opts.files ?? [];
    const m = this.addMessage({ fromId: USER, toId, kind: opts.kind ?? 'instruction', body, files, note: this.missing(files) });
    this.kick();
    return m;
  }

  private addMessage(m: Partial<Message> & Pick<Message, 'fromId' | 'toId' | 'kind' | 'body'>): Message {
    const full: Message = {
      id: newId('msg'), files: [], threadId: newId('thr'), replyTo: null, depth: 0, state: 'queued', attempts: 0, runId: null,
      originRunId: null, guardId: null, note: null, auto: false, passive: false, createdAt: this.now(), deliveredAt: null,
      handledAt: null, nudgedAt: null, escalatedAt: null, ...m,
    };
    this.store.addMessage(full);
    this.emitEvent({ type: 'message', message: full });
    return full;
  }

  /** Mail written by code. Passive notes are read at the next wake-up and never cause one. */
  private officeNote(toId: string, body: string, threadId?: string, passive = true) {
    return this.addMessage({ fromId: OFFICE, toId, kind: 'system', body, passive, ...(threadId ? { threadId } : {}) });
  }

  private missing(files: string[]): string | null {
    const gone = files.filter((f) => !isAbsolute(f) || !existsSync(f));
    return gone.length ? `not found on disk: ${gone.join(', ')}` : null;
  }

  /** A message from one employee to someone else. Every guard sits here. */
  private post(from: Employee, toId: string, kind: MessageKind, body: string, files: string[], trigger: Message | null,
    originRunId: string | null, auto: boolean): Message {
    const now = this.now();
    const threadId = trigger?.threadId ?? newId('thr');
    const draft = {
      fromId: from.id, toId, kind, body, files, threadId, replyTo: trigger?.id ?? null, depth: (trigger?.depth ?? -1) + 1,
      originRunId, auto, note: this.missing(files),
    };
    if (toId === USER) return this.addMessage({ ...draft, state: 'delivered', deliveredAt: now });
    if (this.store.threadStopped(threadId)) return this.addMessage({ ...draft, state: 'dropped', note: 'Not delivered: the owner stopped this task.' });
    const last = this.store.lastBetween(from.id, toId);
    if (last && last.state !== 'dropped' && last.kind === kind && last.body === body && now - last.createdAt < DUPLICATE_WINDOW_MS) {
      return this.addMessage({ ...draft, state: 'dropped', note: 'Not delivered: the same message was just sent.' });
    }
    const hold = this.gate(draft);
    if (hold) return this.addMessage({ ...draft, state: 'held', guardId: this.ensureGuard(hold).id });
    return this.addMessage(draft);
  }

  /** Should this message wait for the owner? Held and dropped mail is not counted, so a re-check after "allow" is honest. */
  private gate(m: Pick<Message, 'fromId' | 'toId' | 'threadId' | 'depth'>): Hold | null {
    const c = this.config;
    const pair = pairOf(m.fromId, m.toId);
    const who = `${this.nameOf(m.fromId)} and ${this.nameOf(m.toId)}`;
    const rounds = this.store.pairCountInThread(m.threadId, m.fromId, m.toId);
    if (rounds >= c.roundCap * 2 + this.store.allowance(`round_cap:${m.threadId}:${pair}`)) {
      return { kind: 'round_cap', threadId: m.threadId, pairKey: pair, employeeId: null,
        detail: `${who} have gone back and forth ${Math.floor(rounds / 2)} times on one task. Their next message is on hold.` };
    }
    if (m.depth > c.chainLimit + this.store.allowance(`chain_limit:${m.threadId}`)) {
      return { kind: 'chain_limit', threadId: m.threadId, pairKey: null, employeeId: null,
        detail: `One task has been passed along ${m.depth - 1} times. The next message (${this.nameOf(m.fromId)} to ${this.nameOf(m.toId)}) is on hold.` };
    }
    const recent = this.store.pairCountSince(m.fromId, m.toId, this.now() - c.pairRate.windowMs);
    if (recent >= c.pairRate.count) {
      return { kind: 'pair_rate', threadId: null, pairKey: pair, employeeId: null,
        detail: `${who} exchanged ${recent} messages in ${Math.round(c.pairRate.windowMs / 60_000)} minutes. The next one is on hold.` };
    }
    return null;
  }

  private ensureGuard(h: Hold): Guard {
    const open = this.store.openGuard(h.kind, { threadId: h.threadId, pairKey: h.pairKey, employeeId: h.employeeId });
    if (open) return open;
    const g: Guard = { id: newId('grd'), ...h, state: 'open', resolution: null, createdAt: this.now() };
    this.store.insert('guards', g);
    this.emitEvent({ type: 'guard', guard: g });
    return g;
  }

  private requeue(m: Message, counted: boolean) {
    // deliveredAt stays: it tells the next wake-up that this mail was tried before.
    this.store.setMessage(m.id, { state: 'queued', runId: null, attempts: counted ? m.attempts : Math.max(0, m.attempts - 1) });
  }

  // ------------------------------------------------------------------ guards: the owner's answer

  /** allow = let it continue a bit further; stop = end it here. */
  resolveGuard(id: string, action: 'allow' | 'stop'): Guard {
    const g = this.need(this.store.guard(id), 'guard');
    if (g.state !== 'open') return g;
    const held = this.store.heldBy(g.id);
    let keepOpen = false;

    if (g.kind === 'round_cap' || g.kind === 'chain_limit' || g.kind === 'pair_rate') {
      if (action === 'allow') {
        if (g.kind === 'round_cap') this.store.addAllowance(`round_cap:${g.threadId}:${g.pairKey}`, 4);   // two more rounds
        if (g.kind === 'chain_limit') this.store.addAllowance(`chain_limit:${g.threadId}`, this.config.chainLimit);
        for (const m of held) {
          const again: Hold | null = g.kind === 'pair_rate' ? null : this.gate(m);
          if (!again) this.store.setMessage(m.id, { state: 'queued', guardId: null });
          else if (again.kind === g.kind) keepOpen = true;
          else this.store.setMessage(m.id, { guardId: this.ensureGuard(again).id });
        }
      } else {
        const threads = new Set(held.map((m) => m.threadId));
        if (g.threadId) threads.add(g.threadId);
        for (const t of threads) this.store.stopThread(t);
        for (const m of held) this.store.setMessage(m.id, { state: 'dropped', note: 'Not delivered: the owner stopped this task.' });
      }
    } else if (g.kind === 'budget') {
      if (action === 'allow') this.store.addAllowance(`budget:${g.pairKey}`, 10);
      else if (g.employeeId) this.setEmployee(g.employeeId, { status: 'paused', statusNote: 'Paused by the owner at its daily limit.' });
      else keepOpen = true;   // a project or vendor limit simply holds until tomorrow
    } else if (g.kind === 'failed_delivery') {
      const failed = this.store.rows<Message>("SELECT * FROM messages WHERE guard_id = ? AND state = 'failed' ORDER BY seq", g.id);
      for (const m of failed) {
        if (action === 'allow') this.store.setMessage(m.id, { state: 'queued', attempts: 0, guardId: null, runId: null });
        else this.store.setMessage(m.id, { state: 'dropped', note: 'Dropped by the owner after it could not be delivered.' });
      }
      if (action === 'allow' && g.employeeId) this.retryAt.delete(g.employeeId);   // the fail streak stands: one more failure may block it
    } else if (g.kind === 'blocked' && g.employeeId) {
      if (action === 'allow') this.resumeEmployee(g.employeeId);
      else this.setEmployee(g.employeeId, { status: 'paused', statusNote: 'Left paused by the owner.' });
    }

    if (!keepOpen) this.store.update('guards', g.id, { state: 'resolved', resolution: action });
    this.emitEvent({ type: 'guard', guard: this.store.guard(g.id) });
    this.kick();
    return this.store.guard(g.id)!;
  }

  // ------------------------------------------------------------------ one employee: stop, pause, resume

  /** Cut the running turn now. Its mail goes back in the queue and waits for resumeEmployee(). */
  stopEmployee(id: string) {
    const e = this.need(this.store.employee(id), 'employee');
    const l = this.live.get(id);
    if (l) { l.reason = 'owner'; l.abort.abort(); }
    // A client cannot reach the process; the owner sees the status on its next tick and cuts the turn.
    if (e.status !== 'archived') this.setEmployee(id, { status: 'paused', statusNote: 'Stopped by the owner. Its mail is back in the queue.' });
  }

  /** Let the running turn finish, then take no more mail until resumed. */
  pauseEmployee(id: string) {
    const e = this.need(this.store.employee(id), 'employee');
    if (this.live.has(id)) this.pauseAfter.add(id);
    else if (e.status !== 'archived') this.setEmployee(id, { status: 'paused', statusNote: 'Paused by the owner.' });
  }

  resumeEmployee(id: string) {
    const e = this.need(this.store.employee(id), 'employee');
    if (e.status === 'archived' || e.status === 'working') return;
    this.pauseAfter.delete(id);
    this.retryAt.delete(id);
    this.setEmployee(id, { status: 'idle', statusNote: null, failStreak: 0 });
    const g = this.store.openGuard('blocked', { employeeId: id });
    if (g) this.store.update('guards', g.id, { state: 'resolved', resolution: 'allow' });
    this.kick();
  }

  /** Forget the conversation: the next turn starts clean, with the handbook again. Saves tokens on a long-lived employee. */
  freshSession(id: string) {
    this.need(this.store.employee(id), 'employee');
    this.setEmployee(id, { sessionId: null, sessionTurns: 0 });
  }

  // ------------------------------------------------------------------ reviews

  /** The owner's verdict on a review that is waiting for them. */
  verdict(reviewId: string, state: 'approved' | 'approved_with_notes' | 'rejected', comment = ''): Review {
    const r = this.need(this.store.review(reviewId), 'review');
    if (r.state !== 'open') throw new Error('That review is already decided.');
    if (r.reviewerId !== USER) throw new Error(`That review is with ${this.nameOf(r.reviewerId)}, not with you.`);
    this.store.update('reviews', r.id, { state, comment, decidedAt: this.now() });
    const label = state === 'approved' ? 'APPROVED' : state === 'rejected' ? 'REJECTED' : 'APPROVED WITH NOTES';
    const thread = this.store.threadStopped(r.threadId) ? {} : { threadId: r.threadId };
    this.addMessage({ fromId: USER, toId: r.requesterId, kind: 'verdict', body: `${label}: ${r.title}${comment ? `\n${comment}` : ''}`, files: r.files, ...thread });
    this.kick();
    return this.store.review(r.id)!;
  }

  private recordVerdict(reviewer: Employee, request: Message, text: string) {
    const r = this.store.openReviews(reviewer.id).find((x) => x.requesterId === request.fromId && x.threadId === request.threadId);
    if (!r) return;
    const head = text.slice(0, 240).toLowerCase();
    const state = /reject/.test(head) ? 'rejected' : /with notes/.test(head) ? 'approved_with_notes' : /approve/.test(head) ? 'approved' : null;
    if (state) this.store.update('reviews', r.id, { state, comment: text, decidedAt: this.now() });
    else this.store.update('reviews', r.id, { reviewerId: USER, comment: `${reviewer.name} answered without a clear verdict, so it is yours to decide. They said: ${text.slice(0, 600)}` });
    this.emitEvent({ type: 'review', review: this.store.review(r.id) });
  }

  // ------------------------------------------------------------------ the clock

  private kick() { if (this.timer && !this.dead) setImmediate(() => { if (!this.dead) this.tick(); }); }

  /** Start every turn that may start now. Safe to call as often as you like. */
  tick(): { started: number; waitMs: number | null } {
    if (this.dead || this.role !== 'owner') return { started: 0, waitMs: null };
    const now = this.now();
    this.sweep(now);
    const stopped = this.stopped();
    // Stops asked for from another process (the command line, later the window) arrive as state.
    for (const [id, l] of this.live) {
      if (l.abort.signal.aborted) continue;
      if (stopped) { l.reason = 'all'; l.abort.abort(); continue; }
      const status = this.store.employee(id)?.status;
      if (status === 'paused' && !this.pauseAfter.has(id)) { l.reason = 'owner'; l.abort.abort(); }
      if (status === 'archived') { l.reason = 'archive'; l.abort.abort(); }
    }
    if (stopped) return { started: 0, waitMs: null };

    let started = 0;
    let waitMs: number | null = null;
    const busy: Record<string, number> = {};
    for (const l of this.live.values()) busy[l.vendor] = (busy[l.vendor] ?? 0) + 1;

    for (const id of this.store.recipientsWithQueuedMail()) {
      const e = this.store.employee(id);
      if (!e || e.status !== 'idle' || this.live.has(id)) continue;
      if (!this.adapters[e.vendor]) continue;
      if (!this.store.queuedFor(id).some((m) => !m.passive)) continue;
      const vs = this.store.vendorState(e.vendor).state;
      if (vs === 'signed_out' || vs === 'limited' || vs === 'broken') continue;
      if ((busy[e.vendor] ?? 0) >= this.config.maxConcurrent[e.vendor]) continue;
      const at = this.retryAt.get(id);
      if (at && at > now) { waitMs = Math.min(waitMs ?? Infinity, at - now); continue; }
      if (this.overBudget(e, now)) continue;
      this.begin(e);
      busy[e.vendor] = (busy[e.vendor] ?? 0) + 1;
      started++;
    }
    return { started, waitMs };
  }

  /** Run until nothing is running and nothing can start. For tests and for "office run". */
  async idle(maxMs = 30 * 60_000): Promise<void> {
    const deadline = Date.now() + maxMs;
    for (;;) {
      if (this.dead) return;
      if (Date.now() > deadline) throw new Error('The office did not settle in time.');
      const { started, waitMs } = this.tick();
      // The short sleep keeps the clock ticking during a long turn, so a stop from another window is seen.
      if (this.live.size) {
        let t: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([...[...this.live.values()].map((l) => l.done), new Promise<void>((r) => { t = setTimeout(r, 1000); })]);
        clearTimeout(t);
        continue;
      }
      if (started) continue;
      if (waitMs !== null) { await sleep(Math.min(Math.max(waitMs, 5), 500)); continue; }
      return;
    }
  }

  private sweep(now: number) {
    for (const v of Object.keys(this.adapters) as Vendor[]) {
      const s = this.store.vendorState(v);
      if (s.state === 'limited' && s.until !== null && s.until <= now) {
        this.setVendor(v, { state: 'unknown', detail: 'The limit window has passed.', until: null });
      }
    }
    const today = new Date(this.dayStart(now)).toISOString().slice(0, 10);
    for (const g of this.store.openGuards()) {
      if (g.kind === 'budget' && g.pairKey && !g.pairKey.endsWith(today)) this.store.update('guards', g.id, { state: 'resolved', resolution: 'new day' });
    }
    const late = this.store.rows<Message>(
      "SELECT * FROM messages WHERE kind = 'question' AND state IN ('queued','held','failed') AND escalated_at IS NULL AND created_at < ? AND to_id != 'user' AND from_id != 'user'",
      now - this.config.questionSlaMs);
    for (const m of late) {
      const to = this.store.employee(m.toId);
      const why = !to ? 'gone' : to.status === 'idle' ? `waiting (${this.store.vendorState(to.vendor).state})` : to.status;
      const g = this.ensureGuard({ kind: 'unanswered', threadId: m.threadId, pairKey: null, employeeId: m.toId,
        detail: `${this.nameOf(m.fromId)} asked ${this.nameOf(m.toId)} a question ${Math.round((now - m.createdAt) / 60_000)} minutes ago and it has not been read: ${this.nameOf(m.toId)} is ${why}.` });
      this.store.setMessage(m.id, { escalatedAt: now, guardId: m.guardId ?? g.id });
      if (m.fromId !== OFFICE) this.officeNote(m.fromId, `${this.nameOf(m.toId)} has not read your question yet (${why}). The owner has been told. Carry on with what does not depend on it.`, m.threadId);
    }
  }

  private dayStart(now: number) { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime(); }

  private overBudget(e: Employee, now: number): boolean {
    const since = this.dayStart(now);
    const day = new Date(since).toISOString().slice(0, 10);
    const project = this.store.project(e.projectId);
    const checks: Array<{ key: string; cap: number; used: () => number; who: string; employeeId: string | null }> = [
      { key: `employee:${e.id}:${day}`, cap: e.dailyCallBudget, used: () => this.store.callsSince(since, { employeeId: e.id }), who: e.name, employeeId: e.id },
      { key: `project:${e.projectId}:${day}`, cap: project?.dailyCallBudget ?? 0, used: () => this.store.callsSince(since, { projectId: e.projectId }), who: `the project ${project?.name}`, employeeId: null },
      { key: `vendor:${e.vendor}:${day}`, cap: this.config.vendorDailyCalls[e.vendor], used: () => this.store.callsSince(since, { vendor: e.vendor }), who: `all ${e.vendor} employees together`, employeeId: null },
    ];
    for (const c of checks) {
      if (!c.cap) continue;
      const used = c.used();
      if (used >= c.cap + this.store.allowance(`budget:${c.key}`)) {
        this.ensureGuard({ kind: 'budget', threadId: null, pairKey: c.key, employeeId: c.employeeId,
          detail: `${c.who} reached today's limit of ${c.cap} turns (${used} used). Waiting mail stays queued until tomorrow, or allow 10 more.` });
        return true;
      }
    }
    return false;
  }

  // ------------------------------------------------------------------ one turn

  private begin(e: Employee) {
    const adapter = this.adapters[e.vendor]!;
    const project = this.store.project(e.projectId)!;
    const batch = this.store.queuedFor(e.id);
    const now = this.now();
    const runId = newId('run');
    const runDir = join(this.home, 'runs', runId);
    mkdirSync(runDir, { recursive: true });
    const outbox = join(runDir, 'outbox.jsonl');
    writeFileSync(outbox, '');

    this.store.tx(() => {
      this.store.insert('runs', { id: runId, employeeId: e.id, vendor: e.vendor, status: 'running', errorKind: null, error: null,
        text: '', sessionId: e.sessionId, usage: null, startedAt: now, endedAt: null });
      for (const m of batch) this.store.setMessage(m.id, { state: 'delivered', runId, deliveredAt: now, attempts: m.attempts + 1 });
    });
    this.setEmployee(e.id, { status: 'working', statusNote: null });

    // Whoever last asked for something gets the final answer. Reports, answers and notes never do.
    const asks = batch.filter((m) => REPLY_AS[m.kind] && m.fromId !== OFFICE);
    const trigger = asks[asks.length - 1] ?? null;
    const primary = trigger ?? [...batch].reverse().find((m) => !m.passive) ?? batch[batch.length - 1] ?? null;
    const who = this.neighbours(e);
    const allowed = this.allowedFor(e);
    // Someone who reports straight to the owner always answers the owner, asked or not.
    const target: Target = !trigger
      ? (who.manager ? { to: 'nobody', manager: who.manager.name } : { to: 'owner' })
      : trigger.fromId === USER ? { to: 'owner' }
        : { to: 'employee', name: this.nameOf(trigger.fromId), as: REPLY_WORD[REPLY_AS[trigger.kind]] };
    const freshKey = `fresh:${e.id}`;
    const fresh = this.store.meta(freshKey) === '1';
    if (fresh) this.store.setMeta(freshKey, '0');
    const prompt = buildWakeUp({ batch, nameOf: (id) => this.nameOf(id), target, retry: !fresh && !!e.sessionId && batch.some((m) => m.deliveredAt !== null), fresh });

    const abort = new AbortController();
    const req: TurnRequest = {
      employee: e, prompt, handbook: buildHandbook(e, project, who, allowed.map((a) => a.name), this.config),
      sessionId: e.sessionId, cwd: project.folder, addDirs: project.extraFolders,
      writableDirs: e.vaultWrite ? project.extraFolders : [], runDir,
      toolEnv: { OFFICE_EMPLOYEE: e.name, OFFICE_ALLOWED: JSON.stringify(allowed.map((a) => a.name)), OFFICE_OUTBOX: outbox },
      toolServerPath: this.toolServer, timeoutMs: this.config.callTimeoutMs, signal: abort.signal,
      claudeSettings: this.config.claudeSettings,
      onEvent: (ev) => {
        if (ev.type === 'raw') { try { appendFileSync(join(runDir, 'stream.jsonl'), ev.line + '\n'); } catch { /* a debugging aid only */ } return; }
        this.emitEvent({ type: 'stream', employeeId: e.id, runId, event: ev });
      },
    };
    writeFileSync(join(runDir, 'prompt.txt'), prompt);
    this.emitEvent({ type: 'run.start', runId, employeeId: e.id, mail: batch.length });

    const done = (async () => {
      let result: TurnResult;
      try { result = await adapter.runTurn(req); }
      catch (err) {
        result = { ok: false, text: '', sessionId: null, usage: emptyUsage(), durationMs: 0, error: { kind: 'other', message: `The ${e.vendor} connector broke: ${err}` } };
      }
      if (this.dead) return;
      try { this.finish(e.id, runId, trigger, primary, outbox, result); }
      catch (err) {
        this.live.delete(e.id);
        this.setEmployee(e.id, { status: 'interrupted', statusNote: `The office hit an error after this turn: ${err}` });
        this.emitEvent({ type: 'engine.error', error: String(err) });
      }
      this.kick();
    })();
    this.live.set(e.id, { runId, vendor: e.vendor, abort, done, reason: null });
  }

  private finish(employeeId: string, runId: string, trigger: Message | null, primary: Message | null, outbox: string, result: TurnResult) {
    const reason = this.live.get(employeeId)?.reason ?? null;
    this.live.delete(employeeId);
    const now = this.now();
    const e = this.store.employee(employeeId)!;
    const batch = this.store.messagesOfRun(runId).filter((m) => m.state === 'delivered');
    const err = result.error;
    const status: Run['status'] = result.ok ? 'ok' : err?.kind === 'stopped' ? 'stopped' : err?.kind === 'timeout' ? 'timeout' : 'error';
    const usage = result.usageIsRunningTotal ? this.turnUsage(e, runId, result) : result.usage;
    this.store.update('runs', runId, { status, errorKind: err?.kind ?? null, error: err?.message ?? null, text: result.text,
      sessionId: result.sessionId, usage, endedAt: now });
    if (result.plan) this.setVendor(e.vendor, { planUse: result.plan.utilization, planResetsAt: result.plan.resetsAt });
    const gone = e.status === 'archived';
    const pausedMeanwhile = this.pauseAfter.delete(e.id) || e.status === 'paused';
    const session = result.sessionId ?? e.sessionId;
    /** Put the employee back at its desk. A pause asked for during the turn wins over everything but "blocked". */
    const rest = (patch: Partial<Employee> = {}) => {
      if (gone) return;
      const paused = pausedMeanwhile && patch.status !== 'blocked';
      this.setEmployee(e.id, {
        status: 'idle', statusNote: null, ...patch,
        ...(paused ? { status: 'paused' as EmployeeStatus, statusNote: e.status === 'paused' ? e.statusNote : 'Paused by the owner.' } : {}),
      });
    };

    if (result.ok) {
      for (const m of batch) this.store.setMessage(m.id, { state: 'handled', handledAt: now });
      if (this.store.vendorState(e.vendor).state !== 'ok') this.setVendor(e.vendor, { state: 'ok', detail: null, until: null, checkedAt: now });
      rest({ sessionId: session, sessionTurns: e.sessionTurns + 1, failStreak: 0 });
      this.retryAt.delete(e.id);
      const sent = this.ingest(e, runId, primary, outbox);
      const text = result.text.trim();
      if (trigger && text) {
        const kind = REPLY_AS[trigger.kind] ?? 'report';
        const target = trigger.fromId === USER ? null : this.store.employee(trigger.fromId);
        if (trigger.fromId === USER) this.post(e, USER, kind, text, [], trigger, runId, true);
        else if (target && target.status !== 'archived' && !sent.has(target.id)) this.post(e, target.id, kind, text, [], trigger, runId, true);
        if (trigger.kind === 'review_request') this.recordVerdict(e, trigger, text);
      } else if (!trigger && text && !e.managerId) {
        this.post(e, USER, 'report', text, [], primary, runId, true);
      }
      this.emitEvent({ type: 'run.end', runId, employeeId: e.id, status, text, usage });
      return;
    }

    const message = err?.message ?? 'no reason given';
    const uncounted = () => { for (const m of batch) gone ? this.store.setMessage(m.id, { state: 'dropped', note: `Not delivered: ${e.name} has left.` }) : this.requeue(m, false); };

    if (err?.kind === 'stopped') {
      uncounted();
      if (reason === 'all') rest({ sessionId: session });
      else if (!gone) this.setEmployee(e.id, { status: 'paused', statusNote: 'Stopped by the owner. Its mail is back in the queue.', sessionId: session });
    } else if (err?.kind === 'auth') {
      uncounted();
      this.setVendor(e.vendor, { state: 'signed_out', detail: message.slice(0, 300), checkedAt: now });
      rest({ sessionId: session });
    } else if (err?.kind === 'limit') {
      uncounted();
      this.setVendor(e.vendor, { state: 'limited', detail: message.slice(0, 300), until: err.resetAt ?? now + 30 * 60_000, checkedAt: now });
      rest({ sessionId: session });
    } else if (err?.kind === 'model') {
      uncounted();
      rest({ status: 'blocked', statusNote: `The model "${e.model}" was refused. Choose another, then resume.` });
      this.ensureGuard({ kind: 'blocked', threadId: null, pairKey: null, employeeId: e.id, detail: `${e.name}: the model "${e.model}" was refused (${message.slice(0, 200)}). Change the model, then resume.` });
    } else if (result.sessionLost && e.sessionId) {
      uncounted();
      this.store.setMeta(`fresh:${e.id}`, '1');
      rest({ sessionId: null, sessionTurns: 0 });
    } else {
      const streak = e.failStreak + 1;
      const failed = batch.filter((m) => m.attempts >= this.config.maxAttempts);
      for (const m of batch) if (!failed.includes(m)) gone ? this.store.setMessage(m.id, { state: 'dropped' }) : this.requeue(m, true);
      if (failed.length) {
        const g = this.ensureGuard({ kind: 'failed_delivery', threadId: null, pairKey: null, employeeId: e.id,
          detail: `${e.name} could not take ${failed.length} message${failed.length === 1 ? '' : 's'} after ${this.config.maxAttempts} tries. Last error: ${message.slice(0, 200)}` });
        for (const m of failed) {
          this.store.setMessage(m.id, { state: 'failed', guardId: g.id });
          if (m.fromId !== USER && m.fromId !== OFFICE) this.officeNote(m.fromId, `Your ${m.kind} to ${e.name} could not be delivered: ${e.name} is failing. The owner has been told. Do not wait for it.`, m.threadId);
        }
      }
      if (streak >= 3) {
        rest({ status: 'blocked', statusNote: `Three turns failed in a row. Last error: ${message.slice(0, 200)}`, failStreak: streak, sessionId: session });
        this.ensureGuard({ kind: 'blocked', threadId: null, pairKey: null, employeeId: e.id, detail: `${e.name} failed three turns in a row and is paused. Last error: ${message.slice(0, 200)}` });
      } else {
        rest({ failStreak: streak, sessionId: session });
        this.retryAt.set(e.id, now + this.config.retryDelayMs);
      }
    }
    this.emitEvent({ type: 'run.end', runId, employeeId: e.id, status, error: message, errorKind: err?.kind });
  }

  /** Turn a conversation's running totals into this turn's share, using the total kept with the turn before. */
  private turnUsage(e: Employee, runId: string, r: TurnResult): Usage {
    const keys = ['inputTokens', 'cacheRead', 'cacheWrite', 'outputTokens'] as const;
    const total = { inputTokens: r.usage.inputTokens, cacheRead: r.usage.cacheRead, cacheWrite: r.usage.cacheWrite, outputTokens: r.usage.outputTokens };
    const prev = r.sessionId
      ? this.store.runsOf(e.id, 50).reverse().find((x) => x.id !== runId && x.sessionId === r.sessionId && x.usage?.sessionTotal)?.usage?.sessionTotal ?? null
      : null;
    if (keys.every((k) => total[k] === 0)) return { ...r.usage, sessionTotal: prev };   // cut before the vendor reported anything
    const out: Usage = { ...r.usage, sessionTotal: total };
    for (const k of keys) out[k] = Math.max(0, total[k] - (prev?.[k] ?? 0));
    return out;
  }

  /** Read what the employee did with the office tool during the turn. Every line is checked again here. */
  private ingest(e: Employee, runId: string, trigger: Message | null, outbox: string): Set<string> {
    const sent = new Set<string>();
    let lines: string[];
    try { lines = readFileSync(outbox, 'utf8').split('\n').filter(Boolean); } catch { return sent; }
    const allowed = this.allowedFor(e);
    const refused = new Set<string>();
    const paths = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 20) : []);

    for (const line of lines) {
      let o: Record<string, unknown>;
      try { o = JSON.parse(line); } catch { continue; }
      if (o.type === 'message') {
        const to = allowed.find((a) => a.name === o.to);
        if (!to || typeof o.body !== 'string' || !o.body.trim()) { refused.add(String(o.to)); continue; }
        const kind = (SENDABLE.has(String(o.kind)) ? o.kind : 'note') as MessageKind;
        this.post(e, to.id, kind, o.body, paths(o.files), trigger, runId, false);
        sent.add(to.id);
      } else if (o.type === 'item') {
        const ref = String(o.path ?? o.url ?? '');
        const item: Item = { id: newId('itm'), employeeId: e.id, runId, kind: String(o.kind ?? 'file'), title: String(o.title ?? 'Untitled').slice(0, 200),
          ref, text: typeof o.text === 'string' ? o.text.slice(0, 8000) : null, present: o.path ? existsSync(String(o.path)) : true, createdAt: this.now() };
        this.store.insert('items', item);
        this.emitEvent({ type: 'item', item });
      } else if (o.type === 'review') {
        const reviewer = o.reviewer ? allowed.find((a) => a.name === o.reviewer) : { id: e.managerId ?? USER, name: '' };
        if (!reviewer) { refused.add(String(o.reviewer)); continue; }
        const files = paths(o.files);
        const title = String(o.title ?? 'Review').slice(0, 200);
        const review: Review = { id: newId('rev'), requesterId: e.id, reviewerId: reviewer.id, title, files, state: 'open', comment: null,
          threadId: trigger?.threadId ?? newId('thr'), createdAt: this.now(), decidedAt: null };
        this.store.insert('reviews', review);
        this.emitEvent({ type: 'review', review });
        if (reviewer.id !== USER) {
          this.post(e, reviewer.id, 'review_request',
            `Please review: ${title}\nStart your answer with one of APPROVED, APPROVED WITH NOTES or REJECTED, then give your reasons in a few lines.`,
            files, trigger, runId, false);
          sent.add(reviewer.id);
        }
      }
    }
    if (refused.size) {
      this.officeNote(e.id, `Not delivered: you may not message ${[...refused].join(', ')}. You may message only: ${allowed.map((a) => a.name).join(', ')}.`, trigger?.threadId);
    }
    return sent;
  }

  // ------------------------------------------------------------------ vendors

  private setVendor(vendor: Vendor, patch: Partial<VendorState>) {
    this.store.setVendorState(vendor, patch);
    this.emitEvent({ type: 'vendor', vendor: this.store.vendorState(vendor) });
  }

  /** One small real call per vendor. Run at launch and whenever a vendor looks wrong. */
  async selfTest(only?: Vendor): Promise<Record<string, SelfTest>> {
    const out: Record<string, SelfTest> = {};
    await Promise.all((Object.keys(this.adapters) as Vendor[]).filter((v) => !only || v === only).map(async (v) => {
      let t: SelfTest;
      try { t = await this.adapters[v]!.selfTest(); }
      catch (err) { t = { ok: false, version: null, state: 'broken', detail: `The self-test itself failed: ${err}` }; }
      out[v] = t;
      this.setVendor(v, { state: t.state, detail: t.detail, version: t.version, checkedAt: this.now(),
        until: t.state === 'limited' ? t.plan?.resetsAt ?? this.now() + 30 * 60_000 : null,
        ...(t.plan ? { planUse: t.plan.utilization, planResetsAt: t.plan.resetsAt } : {}) });
    }));
    this.kick();
    return out;
  }

  // ------------------------------------------------------------------ what the window (or the command line) reads

  status() {
    const since = this.dayStart(this.now());
    const reviews = this.store.openReviews();
    return {
      stopped: this.stopped(),
      vendors: (['claude', 'codex'] as Vendor[]).map((v) => ({ ...this.store.vendorState(v), callsToday: this.store.callsSince(since, { vendor: v }) })),
      projects: this.store.projects().map((p) => ({
        ...p,
        employees: this.store.employees(p.id).map((e) => {
          const last = this.store.runsOf(e.id, 1)[0];
          return {
            ...e, manager: e.managerId ? this.nameOf(e.managerId) : USER_NAME,
            queued: this.store.queuedFor(e.id).filter((m) => !m.passive).length,
            reviewsWaiting: reviews.filter((r) => r.reviewerId === e.id || r.requesterId === e.id).length,
            callsToday: this.store.callsSince(since, { employeeId: e.id }),
            contextTokens: last?.usage?.contextTokens ?? null, lastRunAt: last?.startedAt ?? null, lastRunStatus: last?.status ?? null,
          };
        }),
      })),
      guards: this.store.openGuards(),
      reviewsForOwner: reviews.filter((r) => r.reviewerId === USER),
      unreadForOwner: this.store.rows<Message>("SELECT * FROM messages WHERE to_id = 'user' AND state = 'delivered' ORDER BY seq"),
    };
  }

  /** One employee's chat: mail in and out, and each turn with what it said. */
  chat(employeeId: string, limit = 200): ChatEntry[] {
    const entries: ChatEntry[] = [];
    const runs = this.store.runsOf(employeeId, limit);
    const ended = new Map(runs.map((r) => [r.id, r.endedAt ?? r.startedAt]));
    for (const m of this.store.mailOf(employeeId, limit)) {
      if (m.fromId === employeeId && m.auto) continue;   // the turn itself shows that text
      // What it sent during a turn sits just above that turn's final words.
      const at = (m.fromId === employeeId && m.originRunId && ended.get(m.originRunId)) || m.createdAt;
      entries.push({ type: 'mail', at, direction: m.toId === employeeId ? 'in' : 'out', from: this.nameOf(m.fromId), to: this.nameOf(m.toId), message: m });
    }
    for (const run of runs) {
      const sentTo = this.store.messagesFromRun(run.id).filter((m) => m.auto).map((m) => this.nameOf(m.toId));
      entries.push({ type: 'turn', at: run.endedAt ?? run.startedAt, run, sentTo });
    }
    return entries.sort((a, b) => a.at - b.at || (a.type === 'mail' ? 0 : 1) - (b.type === 'mail' ? 0 : 1));
  }

  /** The owner has read what this employee sent them. */
  markRead(employeeId: string) {
    for (const m of this.store.rows<Message>("SELECT * FROM messages WHERE to_id = 'user' AND from_id = ? AND state = 'delivered'", employeeId)) {
      this.store.setMessage(m.id, { state: 'handled', handledAt: this.now() });
    }
  }

  private emitEvent(ev: OfficeEvent) { this.emit('event', ev); }
}
