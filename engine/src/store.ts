// The database. One SQLite file, plus an append-only journal of every message so the
// queue can be rebuilt by hand if the file is ever damaged.
import { DatabaseSync } from 'node:sqlite';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type {
  Approval, Category, Employee, Guard, Item, Message, MessageState, Project, Proposal, Review, Run, Vendor, VendorState,
} from './types.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, folder TEXT NOT NULL, extra_folders TEXT NOT NULL,
  brief TEXT NOT NULL, daily_call_budget INTEGER NOT NULL, headcount_cap INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'active',
  concluded_at INTEGER, category_id TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, purpose TEXT NOT NULL, persona TEXT NOT NULL, position INTEGER NOT NULL,
  vault TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS employees (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
  vendor TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL, manager_id TEXT, profile TEXT NOT NULL,
  permission TEXT NOT NULL, vault_write INTEGER NOT NULL, status TEXT NOT NULL, status_note TEXT, session_id TEXT,
  session_turns INTEGER NOT NULL, daily_call_budget INTEGER NOT NULL, fail_streak INTEGER NOT NULL,
  direct_lines TEXT NOT NULL, tier TEXT NOT NULL DEFAULT 'worker', cwd TEXT, fork_from TEXT, archived_at INTEGER,
  allow TEXT NOT NULL DEFAULT '[]', office_code INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY, employee_id TEXT NOT NULL, run_id TEXT NOT NULL, tool TEXT NOT NULL, input TEXT NOT NULL,
  state TEXT NOT NULL, note TEXT, created_at INTEGER NOT NULL, decided_at INTEGER);
CREATE TABLE IF NOT EXISTS messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, from_id TEXT NOT NULL, to_id TEXT NOT NULL,
  kind TEXT NOT NULL, body TEXT NOT NULL, files TEXT NOT NULL, thread_id TEXT NOT NULL, reply_to TEXT,
  depth INTEGER NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL, run_id TEXT, origin_run_id TEXT, guard_id TEXT, note TEXT, auto INTEGER NOT NULL, passive INTEGER NOT NULL,
  created_at INTEGER NOT NULL, delivered_at INTEGER, handled_at INTEGER, nudged_at INTEGER, escalated_at INTEGER);
CREATE INDEX IF NOT EXISTS messages_to_state ON messages (to_id, state);
CREATE INDEX IF NOT EXISTS messages_thread ON messages (thread_id);
CREATE INDEX IF NOT EXISTS messages_origin_run ON messages (origin_run_id);
CREATE INDEX IF NOT EXISTS messages_run ON messages (run_id);
CREATE INDEX IF NOT EXISTS messages_from ON messages (from_id, seq);
CREATE INDEX IF NOT EXISTS messages_to ON messages (to_id, seq);
CREATE TABLE IF NOT EXISTS runs (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, employee_id TEXT NOT NULL, vendor TEXT NOT NULL,
  status TEXT NOT NULL, error_kind TEXT, error TEXT, text TEXT NOT NULL, session_id TEXT, usage TEXT,
  started_at INTEGER NOT NULL, ended_at INTEGER);
CREATE INDEX IF NOT EXISTS runs_employee ON runs (employee_id, started_at);
CREATE TABLE IF NOT EXISTS guards (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, employee_id TEXT, thread_id TEXT, pair_key TEXT, detail TEXT NOT NULL,
  state TEXT NOT NULL, resolution TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS allowances (key TEXT PRIMARY KEY, extra INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS stopped_threads (thread_id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY, employee_id TEXT NOT NULL, run_id TEXT, kind TEXT NOT NULL, title TEXT NOT NULL,
  ref TEXT NOT NULL, text TEXT, present INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY, requester_id TEXT NOT NULL, reviewer_id TEXT NOT NULL, title TEXT NOT NULL, files TEXT NOT NULL,
  state TEXT NOT NULL, comment TEXT, thread_id TEXT NOT NULL, created_at INTEGER NOT NULL, decided_at INTEGER);
CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY, employee_id TEXT NOT NULL, run_id TEXT, name TEXT NOT NULL, title TEXT NOT NULL, job TEXT NOT NULL,
  brief TEXT NOT NULL, files TEXT NOT NULL, why TEXT NOT NULL, state TEXT NOT NULL, hired_id TEXT, created_at INTEGER NOT NULL,
  decided_at INTEGER);
CREATE TABLE IF NOT EXISTS vendor_state (
  vendor TEXT PRIMARY KEY, state TEXT NOT NULL, detail TEXT, until INTEGER, version TEXT, plan_use REAL,
  plan_resets_at INTEGER, checked_at INTEGER);
`;

const JSON_FIELDS = new Set(['extraFolders', 'files', 'directLines', 'usage', 'allow', 'input']);
const BOOL_FIELDS = new Set(['vaultWrite', 'present', 'auto', 'passive', 'officeCode', 'counted', 'keep']);
const snake = (s: string) => s.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());
const camel = (s: string) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

type Row = Record<string, unknown>;
type SqlValue = null | number | bigint | string;

function encode(obj: object): Record<string, SqlValue> {
  const out: Record<string, SqlValue> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    if (JSON_FIELDS.has(k)) out[snake(k)] = v === null ? null : JSON.stringify(v);
    else if (BOOL_FIELDS.has(k)) out[snake(k)] = v ? 1 : 0;
    else out[snake(k)] = (typeof v === 'string' && v.includes('\u0000') ? v.replaceAll('\u0000', '\uFFFD') : v) as SqlValue;
  }
  return out;
}

function decode<T>(row: Row | undefined): T | undefined {
  if (!row) return undefined;
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) {
    if (k === 'seq') continue;
    const key = camel(k);
    if (JSON_FIELDS.has(key)) out[key] = v === null ? null : JSON.parse(v as string);
    else if (BOOL_FIELDS.has(key)) out[key] = v === 1;
    else out[key] = v;
  }
  return out as T;
}

/**
 * Changes of house policy that were also applied to people already employed (see Engine.policies). An office made
 * after a policy already has it in its defaults, so a new database is marked as having them all.
 */
export const POLICIES = ['policy:2027-01-02'];

/**
 * A name for one record. Sixteen hex digits: with eight, an office that keeps its history would sooner or later make
 * the same one twice (about one chance in ten by thirty thousand messages), and a repeat at the end of a turn loses
 * that turn's answer. Ids are opaque text everywhere, so older, shorter ones stay as they are.
 */
export const newId = (prefix: string) => `${prefix}_${randomBytes(8).toString('hex')}`;

export class Store {
  readonly db: DatabaseSync;
  readonly dir: string;
  private journalPath: string;
  /** Journal lines of a change that is not kept yet (see tx). */
  private held: string[] | null = null;

  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
    const newborn = !existsSync(join(dir, 'office.db'));
    this.db = new DatabaseSync(join(dir, 'office.db'));
    this.db.exec('PRAGMA busy_timeout = 3000; PRAGMA journal_mode = WAL;');
    this.db.exec(SCHEMA);
    if (newborn) for (const key of POLICIES) this.db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').run(key, 'done');
    // Columns added after the first release: an older database gains them on open.
    this.ensureColumn('projects', 'status', "TEXT NOT NULL DEFAULT 'active'");
    this.ensureColumn('projects', 'concluded_at', 'INTEGER');
    this.ensureColumn('projects', 'category_id', 'TEXT');
    this.ensureColumn('employees', 'tier', "TEXT NOT NULL DEFAULT 'worker'");
    this.ensureColumn('employees', 'cwd', 'TEXT');
    this.ensureColumn('employees', 'fork_from', 'TEXT');
    this.ensureColumn('employees', 'archived_at', 'INTEGER');
    this.ensureColumn('employees', 'allow', "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn('employees', 'office_code', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('employees', 'asleep_at', 'INTEGER');
    this.ensureColumn('employees', 'keep', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('employees', 'keep_note', 'TEXT');
    this.ensureColumn('runs', 'counted', 'INTEGER NOT NULL DEFAULT 1');
    this.journalPath = join(dir, 'journal.jsonl');
  }

  close() { this.db.close(); }

  private ensureColumn(table: string, column: string, definition: string) {
    const have = (this.db.prepare(`PRAGMA table_info(${table})`).all() as Row[]).some((c) => c.name === column);
    if (!have) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }

  // ---- generic helpers
  private run(sql: string, ...params: SqlValue[]) { return this.db.prepare(sql).run(...params); }
  rows<T>(sql: string, ...params: SqlValue[]): T[] {
    return (this.db.prepare(sql).all(...params) as Row[]).map((r) => decode<T>(r) as T);
  }
  row<T>(sql: string, ...params: SqlValue[]): T | undefined {
    return decode<T>(this.db.prepare(sql).get(...params) as Row | undefined);
  }
  scalar(sql: string, ...params: SqlValue[]): number {
    const r = this.db.prepare(sql).get(...params) as Row | undefined;
    return r ? Number(Object.values(r)[0] ?? 0) : 0;
  }
  insert(table: string, obj: object) {
    const e = encode(obj);
    const cols = Object.keys(e);
    this.run(`INSERT INTO ${table} (${cols.map((c) => `"${c}"`).join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
      ...Object.values(e));
  }
  update(table: string, id: string, patch: object, idCol = 'id') {
    const e = encode(patch);
    const cols = Object.keys(e);
    if (!cols.length) return;
    this.run(`UPDATE ${table} SET ${cols.map((c) => `"${c}" = ?`).join(', ')} WHERE ${idCol} = ?`, ...Object.values(e), id);
  }
  /** All of it or none of it. Inside another such step it simply joins that one. */
  tx<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    // The journal is written once the change is kept: a line for a row that was rolled back would be a record of
    // something that never happened.
    this.held = [];
    try {
      const r = fn();
      this.db.exec('COMMIT');
      const lines = this.held;
      this.held = null;
      for (const line of lines) this.append(line);
      return r;
    } catch (err) {
      this.held = null;
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw err;
    }
  }

  // ---- projects and employees
  project(id: string) { return this.row<Project>('SELECT * FROM projects WHERE id = ?', id); }
  projects() { return this.rows<Project>('SELECT * FROM projects ORDER BY created_at'); }
  removeProject(id: string) { this.run('DELETE FROM projects WHERE id = ?', id); }
  /** The categories, in the owner's order. */
  categories() { return this.rows<Category>('SELECT * FROM categories ORDER BY position, created_at, rowid'); }
  category(id: string) { return this.row<Category>('SELECT * FROM categories WHERE id = ?', id); }
  removeCategory(id: string) { this.run('DELETE FROM categories WHERE id = ?', id); }
  employee(id: string) { return this.row<Employee>('SELECT * FROM employees WHERE id = ?', id); }
  employees(projectId?: string) {
    return projectId
      ? this.rows<Employee>("SELECT * FROM employees WHERE project_id = ? AND status != 'archived' ORDER BY created_at, rowid", projectId)
      : this.rows<Employee>("SELECT * FROM employees WHERE status != 'archived' ORDER BY created_at, rowid");
  }
  /** Everyone still employed, in every project. */
  /**
   * When this employee was last written to, last wrote, or last worked. The office's own notices do not count, and
   * neither does history that came in with a packed chat. Each is the newest row of an index, not a count.
   */
  lastUsed(id: string, now: number): number {
    const newest = (sql: string, ...params: SqlValue[]) => this.rows<{ t: number }>(sql, ...params)[0]?.t ?? 0;
    // Nothing dated after now counts: a chat brought in from a file carries whatever dates the file gives it. And
    // mail that was never delivered (taken back, refused, dropped with its task) was not a use of the chat.
    return Math.max(
      newest('SELECT started_at AS t FROM runs WHERE employee_id = ? AND counted = 1 AND started_at <= ? ORDER BY started_at DESC LIMIT 1', id, now),
      newest("SELECT created_at AS t FROM messages WHERE to_id = ? AND from_id != 'office' AND state != 'dropped' AND created_at <= ? ORDER BY seq DESC LIMIT 1", id, now),
      newest('SELECT created_at AS t FROM messages WHERE from_id = ? AND created_at <= ? ORDER BY seq DESC LIMIT 1', id, now),
    );
  }
  active() { return this.rows<Employee>("SELECT * FROM employees WHERE status != 'archived' ORDER BY created_at, rowid"); }
  archived() { return this.rows<Employee>("SELECT * FROM employees WHERE status = 'archived' ORDER BY archived_at DESC, rowid DESC"); }
  reports(managerId: string) {
    return this.rows<Employee>("SELECT * FROM employees WHERE manager_id = ? AND status != 'archived' ORDER BY created_at, rowid", managerId);
  }

  // ---- messages
  addMessage(m: Message) {
    this.insert('messages', m);
    this.journal({ op: 'message', ...m });
  }
  setMessage(id: string, patch: Partial<Message>) {
    this.update('messages', id, patch);
    this.journal({ op: 'message.update', id, ...patch });
  }
  message(id: string) { return this.row<Message>('SELECT * FROM messages WHERE id = ?', id); }
  queuedFor(employeeId: string) {
    return this.rows<Message>("SELECT * FROM messages WHERE to_id = ? AND state = 'queued' ORDER BY seq", employeeId);
  }
  recipientsWithQueuedMail(): string[] {
    return (this.db.prepare("SELECT to_id, MIN(seq) s FROM messages WHERE state = 'queued' AND to_id != 'user' GROUP BY to_id ORDER BY s")
      .all() as Row[]).map((r) => r.to_id as string);
  }
  messagesByState(state: MessageState) {
    return this.rows<Message>('SELECT * FROM messages WHERE state = ? ORDER BY seq', state);
  }
  messagesFromRun(runId: string) { return this.rows<Message>('SELECT * FROM messages WHERE origin_run_id = ? ORDER BY seq', runId); }
  messagesOfRun(runId: string) { return this.rows<Message>('SELECT * FROM messages WHERE run_id = ? ORDER BY seq', runId); }
  /** Everything to or from one employee, oldest first: its chat. */
  mailOf(employeeId: string, limit = 500) {
    return this.rows<Message>('SELECT * FROM (SELECT * FROM messages WHERE to_id = ? OR from_id = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq',
      employeeId, employeeId, limit);
  }
  /** Live messages between two parties inside one thread (held and dropped ones do not count). */
  pairCountInThread(threadId: string, a: string, b: string) {
    return this.scalar(`SELECT COUNT(*) FROM messages WHERE thread_id = ? AND state NOT IN ('held','dropped')
      AND ((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?))`, threadId, a, b, b, a);
  }
  pairCountSince(a: string, b: string, since: number) {
    return this.scalar(`SELECT COUNT(*) FROM messages WHERE created_at >= ? AND state NOT IN ('held','dropped')
      AND ((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?))`, since, a, b, b, a);
  }
  lastBetween(fromId: string, toId: string) {
    return this.row<Message>("SELECT * FROM messages WHERE from_id = ? AND to_id = ? AND state != 'dropped' ORDER BY seq DESC LIMIT 1", fromId, toId);
  }
  repliedSince(fromId: string, toId: string, threadId: string, afterCreatedAt: number) {
    return this.scalar(`SELECT COUNT(*) FROM messages WHERE from_id = ? AND to_id = ? AND thread_id = ? AND created_at >= ?
      AND state != 'dropped'`, fromId, toId, threadId, afterCreatedAt) > 0;
  }
  heldBy(guardId: string) { return this.rows<Message>("SELECT * FROM messages WHERE guard_id = ? AND state = 'held' ORDER BY seq", guardId); }

  // ---- runs
  run_(id: string) { return this.row<Run>('SELECT * FROM runs WHERE id = ?', id); }
  runsOf(employeeId: string, limit = 200) {
    return this.rows<Run>('SELECT * FROM (SELECT * FROM runs WHERE employee_id = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq', employeeId, limit);
  }
  runsByStatus(status: string) { return this.rows<Run>('SELECT * FROM runs WHERE status = ? ORDER BY seq', status); }
  callsSince(since: number, by: { employeeId?: string; projectId?: string; vendor?: Vendor }) {
    // A turn that never began because the program is not on this machine asked nothing of anyone: it is not counted.
    const real = "(error_kind IS NULL OR error_kind != 'missing') AND counted = 1";
    if (by.employeeId) return this.scalar(`SELECT COUNT(*) FROM runs WHERE started_at >= ? AND employee_id = ? AND ${real}`, since, by.employeeId);
    if (by.vendor) return this.scalar(`SELECT COUNT(*) FROM runs WHERE started_at >= ? AND vendor = ? AND ${real}`, since, by.vendor);
    if (by.projectId) return this.scalar(`SELECT COUNT(*) FROM runs r JOIN employees e ON e.id = r.employee_id
      WHERE r.started_at >= ? AND e.project_id = ? AND (r.error_kind IS NULL OR r.error_kind != 'missing') AND r.counted = 1`, since, by.projectId);
    return this.scalar(`SELECT COUNT(*) FROM runs WHERE started_at >= ? AND ${real}`, since);
  }

  // ---- guards
  guard(id: string) { return this.row<Guard>('SELECT * FROM guards WHERE id = ?', id); }
  openGuards() { return this.rows<Guard>("SELECT * FROM guards WHERE state = 'open' ORDER BY created_at, rowid"); }
  openGuard(kind: string, key: { threadId?: string | null; pairKey?: string | null; employeeId?: string | null }) {
    return this.rows<Guard>("SELECT * FROM guards WHERE state = 'open' AND kind = ?", kind).find((g) =>
      (key.threadId === undefined || g.threadId === key.threadId) &&
      (key.pairKey === undefined || g.pairKey === key.pairKey) &&
      (key.employeeId === undefined || g.employeeId === key.employeeId));
  }
  allowance(key: string) { return this.scalar('SELECT extra FROM allowances WHERE key = ?', key); }
  addAllowance(key: string, extra: number) {
    this.run('INSERT INTO allowances (key, extra) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET extra = extra + excluded.extra', key, extra);
  }
  meta(key: string): string | null {
    const r = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as Row | undefined;
    return r ? (r.value as string) : null;
  }
  setMeta(key: string, value: string) { this.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', key, value); }
  stopThread(threadId: string) { this.run('INSERT OR IGNORE INTO stopped_threads (thread_id) VALUES (?)', threadId); }
  threadStopped(threadId: string) { return this.scalar('SELECT COUNT(*) FROM stopped_threads WHERE thread_id = ?', threadId) > 0; }

  // ---- approvals
  approval(id: string) { return this.row<Approval>('SELECT * FROM approvals WHERE id = ?', id); }
  openApprovals(runId?: string) {
    return runId
      ? this.rows<Approval>("SELECT * FROM approvals WHERE state = 'open' AND run_id = ? ORDER BY created_at, rowid", runId)
      : this.rows<Approval>("SELECT * FROM approvals WHERE state = 'open' ORDER BY created_at, rowid");
  }

  // ---- suggestions to hire
  proposal(id: string) { return this.row<Proposal>('SELECT * FROM proposals WHERE id = ?', id); }
  openProposals(employeeId?: string) {
    return employeeId
      ? this.rows<Proposal>("SELECT * FROM proposals WHERE state = 'open' AND employee_id = ? ORDER BY created_at, rowid", employeeId)
      : this.rows<Proposal>("SELECT * FROM proposals WHERE state = 'open' ORDER BY created_at, rowid");
  }

  // ---- items, reviews, vendors
  itemsOf(employeeId: string) { return this.rows<Item>('SELECT * FROM items WHERE employee_id = ? ORDER BY created_at DESC, rowid DESC', employeeId); }
  review(id: string) { return this.row<Review>('SELECT * FROM reviews WHERE id = ?', id); }
  openReviews(reviewerId?: string) {
    return reviewerId
      ? this.rows<Review>("SELECT * FROM reviews WHERE state = 'open' AND reviewer_id = ? ORDER BY created_at", reviewerId)
      : this.rows<Review>("SELECT * FROM reviews WHERE state = 'open' ORDER BY created_at");
  }
  vendorState(vendor: Vendor): VendorState {
    return this.row<VendorState>('SELECT * FROM vendor_state WHERE vendor = ?', vendor) ??
      { vendor, state: 'unknown', detail: null, until: null, version: null, planUse: null, planResetsAt: null, checkedAt: null };
  }
  setVendorState(vendor: Vendor, patch: Partial<VendorState>) {
    const next = { ...this.vendorState(vendor), ...patch, vendor };
    const e = encode(next);
    const cols = Object.keys(e);
    this.run(`INSERT OR REPLACE INTO vendor_state (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, ...Object.values(e));
  }

  private journal(entry: object) {
    const line = JSON.stringify({ t: Date.now(), ...entry }) + '\n';
    if (this.held) this.held.push(line); else this.append(line);
  }
  private append(line: string) {
    try { appendFileSync(this.journalPath, line); } catch { /* the database is the source of truth */ }
  }
}
