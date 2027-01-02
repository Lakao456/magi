// A chat in one file, to keep for later or to carry to another machine.
//
// The file is gzip of:   one line of JSON: who the employee is, the mail between them and the owner, each turn's last words
//                        a line break
//                        the vendor's own record of the conversation, byte for byte (what the model remembers)
//
// Unpacking makes a new employee that carries on from that record. Nothing in the file decides what the new employee may
// do or where it sits: it joins as a worker with the office's own defaults, and the record is only ever written to a new
// file of the office's naming, so nothing already on this machine is replaced.
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  closeSync, createReadStream, createWriteStream, existsSync, mkdirSync, openSync, readSync, readdirSync, realpathSync, renameSync, rmSync, statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createGunzip, createGzip } from 'node:zlib';
import type { Engine } from './engine.ts';
import { oneLine } from './handbook.ts';
import { claudeSessionsDir } from './importer.ts';
import { newId } from './store.ts';
import { USER } from './types.ts';
import type { Employee, Message, MessageKind, Run, RunStatus, Usage, Vendor } from './types.ts';

export const PACK_EXT = '.magi';
const FORMAT = 'magi-chat';
/** What a chat packed before the app was called Magi says it is. Still read. */
const FORMAT_BEFORE = 'agent-office-chat';
const VERSION = 1;
const HEAD_MAX = 64 * 1024 * 1024;
const RECORD_MAX = 8 * 1024 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,79}$/;
const ROLLOUT = /^rollout-(\d{4})-(\d{2})-(\d{2})T[0-9-]{8}-([0-9a-f-]{36})\.jsonl$/;
const KINDS = new Set<string>(['instruction', 'report', 'question', 'answer', 'note', 'review_request', 'verdict', 'system']);
const RUN_STATES = new Set<string>(['ok', 'error', 'stopped', 'timeout', 'interrupted']);

export const codexSessionsDir = () => join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');
/** The folder name Claude Code keeps a working folder's conversations under: every character that is not a letter or a digit becomes "-". */
export const claudeFolderFor = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, '-');

interface PackedMail { from: 'owner' | 'employee'; kind: string; body: string; files: string[]; at: number; run: number | null; origin: number | null; auto: boolean }
interface PackedRun { status: RunStatus; error: string | null; text: string; startedAt: number; endedAt: number | null; usage: Usage | null }
export interface PackHead {
  format: string; version: number; packedAt: number;
  employee: { name: string; title: string; description: string; vendor: Vendor; model: string; effort: string; tier: string };
  project: string;
  /** The vendor's record that follows the head, if the employee has had a turn. */
  record: { vendor: Vendor; id: string; cwd: string | null; bytes: number; name: string } | null;
  mail: PackedMail[];
  runs: PackedRun[];
}

/** The vendor's own file for one conversation, wherever on this machine it is. */
export function findRecord(vendor: Vendor, id: string): string | null {
  if (!UUID.test(id)) return null;
  if (vendor === 'claude') {
    const root = claudeSessionsDir();
    if (!existsSync(root)) return null;
    for (const d of readdirSync(root, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const file = join(root, d.name, `${id}.jsonl`);
      if (existsSync(file)) return file;
    }
    return null;
  }
  const walk = (dir: string, depth: number): string | null => {
    let list: import('node:fs').Dirent[];
    try { list = readdirSync(dir, { withFileTypes: true }); } catch { return null; }
    for (const d of list) {
      if (d.isFile() && d.name.endsWith(`-${id}.jsonl`)) return join(dir, d.name);
      if (d.isDirectory() && depth < 3) { const hit = walk(join(dir, d.name), depth + 1); if (hit) return hit; }
    }
    return null;
  };
  return walk(codexSessionsDir(), 0);
}

/** How much of a record to take: up to the end of its last whole line, so a copy taken while it grows is still readable. */
function wholeLines(file: string, size: number): number {
  if (size <= 0) return 0;
  const fd = openSync(file, 'r');
  try {
    const step = 1024 * 1024;
    const buf = Buffer.alloc(step);
    for (let end = size; end > 0;) {
      const from = Math.max(0, end - step);
      const n = readSync(fd, buf, 0, end - from, from);
      const at = buf.subarray(0, n).lastIndexOf(10);
      if (at >= 0) return from + at + 1;
      end = from;
    }
    return 0;
  } finally { closeSync(fd); }
}

/** Write one employee's chat to a file. The employee, and the conversation it came from, are left exactly as they are. */
export async function packChat(office: Engine, employeeId: string, dest: string): Promise<{ file: string; bytes: number; turns: number; record: boolean; lost: boolean }> {
  const e = office.store.employee(employeeId);
  if (!e) throw new Error('No such employee.');
  if (e.status === 'working') throw new Error(`${e.name} is in the middle of a turn. Pack the chat when it ends.`);
  if (!dest.endsWith(PACK_EXT)) dest += PACK_EXT;
  if (existsSync(dest)) throw new Error(`There is already a file at ${dest}. Choose another name.`);
  const project = office.store.project(e.projectId);

  const sessionId = e.sessionId ?? (e.vendor === 'claude' ? e.forkFrom : null);
  const file = sessionId ? findRecord(e.vendor, sessionId) : null;
  // The program's own record of the conversation can be gone (cleaned up, or made on another machine). What was said
  // here is still worth keeping, so the chat is packed without it, and whoever packs is told what is missing.
  const bytes = file ? wholeLines(file, statSync(file).size) : 0;
  // A record with no whole line in it (empty, or cut off in its first line) is no record: nothing could carry on from it.
  const kept = !!file && bytes > 0;
  const lost = !!e.sessionId && !kept;

  const runs = office.store.runsOf(e.id, 100_000).filter((r) => r.status !== 'running');
  const index = new Map(runs.map((r, i) => [r.id, i]));
  const at = (id: string | null) => (id !== null && index.has(id) ? index.get(id)! : null);
  const mail = office.store.mailOf(e.id, 100_000)
    .filter((m) => (m.fromId === USER && m.toId === e.id) || (m.fromId === e.id && m.toId === USER))
    .map((m): PackedMail => ({ from: m.fromId === USER ? 'owner' : 'employee', kind: m.kind, body: m.body, files: m.files, at: m.createdAt, run: at(m.runId), origin: at(m.originRunId), auto: m.auto }));
  const head: PackHead = {
    format: FORMAT, version: VERSION, packedAt: Date.now(),
    employee: { name: e.name, title: e.title, description: e.description, vendor: e.vendor, model: e.model, effort: e.effort, tier: e.tier },
    project: project?.name ?? '',
    record: file && kept && sessionId ? { vendor: e.vendor, id: sessionId, cwd: e.cwd ?? project?.folder ?? null, bytes, name: basename(file) } : null,
    mail,
    runs: runs.map((r) => ({ status: r.status, error: r.error, text: r.text, startedAt: r.startedAt, endedAt: r.endedAt, usage: r.usage })),
  };

  const part = `${dest}.${process.pid}.part`;
  const gz = createGzip({ level: 6 });
  const out = createWriteStream(part, { flags: 'wx', mode: 0o600 });
  const written = new Promise<void>((resolve, reject) => { out.on('finish', () => resolve()); out.on('error', reject); gz.on('error', reject); });
  gz.pipe(out);
  try {
    gz.write(JSON.stringify(head) + '\n');
    if (file && bytes > 0) {
      for await (const chunk of createReadStream(file, { start: 0, end: bytes - 1 })) {
        if (!gz.write(chunk)) await once(gz, 'drain');
      }
    }
    gz.end();
    await written;
    renameSync(part, dest);
  } catch (err) {
    gz.destroy(); out.destroy();
    rmSync(part, { force: true });
    throw err;
  }
  return { file: dest, bytes: statSync(dest).size, turns: runs.length, record: kept, lost };
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
const time = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 4e12 ? Math.floor(v) : fallback);

/** The head of a packed chat, checked field by field. Anything that is not what it should be is refused or left out. */
function checkHead(raw: unknown): PackHead {
  const o = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, any>;
  if (o.format !== FORMAT && o.format !== FORMAT_BEFORE) throw new Error('This is not a packed Magi chat.');
  if (o.version !== VERSION) throw new Error('This chat was packed by a newer Magi. Update this one first.');
  const e = (typeof o.employee === 'object' && o.employee !== null ? o.employee : {}) as Record<string, unknown>;
  if (e.vendor !== 'claude' && e.vendor !== 'codex') throw new Error('The packed chat does not say which program it ran on.');
  let record: PackHead['record'] = null;
  if (o.record !== null && o.record !== undefined) {
    const r = o.record as Record<string, unknown>;
    if (typeof r.id !== 'string' || !UUID.test(r.id) || r.vendor !== e.vendor || typeof r.bytes !== 'number' || !(r.bytes >= 0) || r.bytes > RECORD_MAX) {
      throw new Error('The packed chat\'s conversation record is not described in a way this office can use.');
    }
    const name = text(r.name, 200);
    if (e.vendor === 'codex' && !(ROLLOUT.test(name) && name.endsWith(`-${r.id}.jsonl`))) throw new Error('The packed chat\'s Codex record has a name this office cannot place.');
    // A record of no bytes (packed before that was caught) is no record: the chat is unpacked as words only.
    if (Math.floor(r.bytes) > 0) record = { vendor: e.vendor, id: r.id, cwd: typeof r.cwd === 'string' ? r.cwd.slice(0, 2000) : null, bytes: Math.floor(r.bytes), name };
  }
  const now = Date.now();
  const runs: PackedRun[] = (Array.isArray(o.runs) ? o.runs : []).slice(0, 100_000).map((r: Record<string, unknown>) => ({
    status: (RUN_STATES.has(String(r?.status)) ? String(r.status) : 'interrupted') as RunStatus, error: r?.error ? text(r.error, 4000) : null, text: text(r?.text, 2_000_000),
    startedAt: time(r?.startedAt, now), endedAt: r?.endedAt === null ? null : time(r?.endedAt, now), usage: null,
  }));
  const slot = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < runs.length ? v : null);
  const mail: PackedMail[] = (Array.isArray(o.mail) ? o.mail : []).slice(0, 100_000).map((m: Record<string, unknown>) => ({
    from: m?.from === 'owner' ? 'owner' as const : 'employee' as const, kind: KINDS.has(String(m?.kind)) ? String(m.kind) : 'note', body: text(m?.body, 2_000_000),
    files: (Array.isArray(m?.files) ? m.files : []).filter((f): f is string => typeof f === 'string').slice(0, 20).map((f) => oneLine(f, 1000)),
    at: time(m?.at, now), run: slot(m?.run), origin: slot(m?.origin), auto: m?.auto === true,
  }));
  return {
    format: FORMAT, version: VERSION, packedAt: time(o.packedAt, now),
    employee: {
      name: text(e.name, 40), title: oneLine(text(e.title, 200), 200) || 'Employee', description: text(e.description, 4000), vendor: e.vendor,
      model: typeof e.model === 'string' && MODEL.test(e.model) ? e.model : '', effort: ['low', 'medium', 'high', 'xhigh'].includes(String(e.effort)) ? String(e.effort) : '',
      tier: text(e.tier, 20),
    },
    project: oneLine(text(o.project, 200), 200), record, mail, runs,
  };
}

/**
 * Read a packed chat: the head, and then, if `to` gives a place, the record written there. The record is only ever
 * written to a file that does not exist yet.
 */
async function readPack(file: string, to?: (head: PackHead) => string | null): Promise<PackHead> {
  if (!existsSync(file) || !statSync(file).isFile()) throw new Error(`There is no file at ${file}.`);
  const src = createReadStream(file);
  const gz = createGunzip();
  src.on('error', (err) => gz.destroy(err));
  src.pipe(gz);
  let head: PackHead | null = null;
  let kept: Buffer[] = [];
  let size = 0;
  let out: ReturnType<typeof createWriteStream> | null = null;
  let part = '';
  let wrote = 0;
  try {
    for await (const chunk of gz as AsyncIterable<Buffer>) {
      let rest: Buffer = chunk;
      if (!head) {
        const nl = chunk.indexOf(10);
        if (nl < 0) { kept.push(chunk); size += chunk.length; if (size > HEAD_MAX) throw new Error('This is not a packed Magi chat.'); continue; }
        kept.push(chunk.subarray(0, nl));
        let parsed: unknown;
        try { parsed = JSON.parse(Buffer.concat(kept).toString('utf8')); } catch { throw new Error('This is not a packed Magi chat.'); }
        kept = [];
        head = checkHead(parsed);
        rest = chunk.subarray(nl + 1);
        const dest = to?.(head) ?? null;
        if (!dest || !head.record) break;
        part = dest;
        mkdirSync(dirname(dest), { recursive: true });
        out = createWriteStream(dest, { flags: 'wx', mode: 0o600 });
        await once(out, 'open');
      }
      if (!out || !rest.length) continue;
      wrote += rest.length;
      if (wrote > (head.record?.bytes ?? 0)) throw new Error('The packed chat holds more than it says it does, so it was not unpacked.');
      if (!out.write(rest)) await once(out, 'drain');
    }
    if (!head) throw new Error('This is not a packed Magi chat.');
    if (out) {
      out.end();
      await once(out, 'finish');
      if (wrote !== head.record!.bytes) throw new Error('The packed chat is cut short: part of the conversation is missing, so it was not unpacked.');
    }
    return head;
  } catch (err) {
    out?.destroy();
    if (part) rmSync(part, { force: true });
    if ((err as NodeJS.ErrnoException)?.code === 'Z_DATA_ERROR' || (err as NodeJS.ErrnoException)?.code === 'Z_BUF_ERROR') throw new Error('This is not a packed Magi chat, or the file is damaged.');
    throw err;
  } finally {
    src.destroy(); gz.destroy();
  }
}

/** What a packed chat holds, without unpacking it. */
export async function describePack(file: string) {
  const h = await readPack(file);
  return { employee: h.employee, project: h.project, packedAt: h.packedAt, turns: h.runs.length, mail: h.mail.length, record: h.record ? { vendor: h.record.vendor, bytes: h.record.bytes } : null, folder: packedFolder(h.record?.cwd) };
}

/**
 * The folder a packed chat says its conversation ran in, as this machine's disk resolves it. Null when there is no such
 * folder here, and also when its path could not be put in front of the owner whole and exactly as it is (too long, or
 * holding characters a screen does not show): a folder that cannot be shown truthfully is never offered.
 * What the owner is shown, what they agree to and what is used are this one string.
 */
function packedFolder(cwd: string | null | undefined): string | null {
  if (!cwd) return null;
  try {
    const there = realpathSync.native(cwd);
    if (there.length > 300 || oneLine(there, 400) !== there) return null;
    return statSync(there).isDirectory() ? there : null;
  } catch { return null; }
}

/**
 * What someone brought in from a file may do, whatever this office gives its own hires. A Claude employee asks before
 * every command. Codex has no way to ask, so a Codex employee may only read until the owner says otherwise.
 */
export const UNPACKED_PERMISSION = { claude: 'edit_run', codex: 'read_only' } as const;

/**
 * Bring a packed chat into a project as a new employee. They remember the packed conversation and carry on from it; the
 * mail between them and the owner, and each turn's last words, are shown in their chat as history.
 *
 * A packed chat is someone's words and someone's conversation record, and it may have come from anywhere. So nothing in
 * it sets what the new employee may do: they join as a worker under the project's manager and ask before commands
 * (Codex, which cannot ask: read only), even in an office whose own hires act without asking. The owner raises that
 * once they trust what the file holds. They work in the project's own folder. The folder the file names is used only
 * when the owner was shown it and agreed: keepFolder is that very path, as describePack gave it, and anything else stops.
 */
export async function unpackChat(office: Engine, file: string, as: { projectId: string; name?: string; keepFolder?: string | null }): Promise<Employee> {
  const project = office.store.project(as.projectId);
  if (!project) throw new Error('No such project.');
  const seen = await readPack(file);

  // A name nobody here has: the packed one, or that with a number after it.
  const taken = new Set(office.store.active().map((x) => x.name.toLowerCase()));
  const base = (as.name ?? seen.employee.name).trim() || 'employee';
  let name = base;
  if (!as.name) for (let n = 2; taken.has(name.toLowerCase()) && n < 100; n++) name = `${base.slice(0, 21)}-${n}`;

  // Where the file says the conversation ran is a claim, and it would decide which folder the employee may edit freely
  // and whose project settings load. So it counts only as the path the owner was shown and agreed to, resolved again now.
  let own: string | null = null;
  if (as.keepFolder !== undefined && as.keepFolder !== null) {
    const there = packedFolder(seen.record?.cwd);
    if (there === null || there !== as.keepFolder) throw new Error('The folder this file names is not the one that was agreed to. Nothing was changed.');
    if (there !== project.folder) own = there;
  }
  const cwd = own ?? project.folder;

  let placed: string | null = null;
  let session: string | null = null;
  if (seen.record) {
    const r = seen.record;
    if (r.vendor === 'claude') {
      // A new id of this office's choosing: the new employee's first turn opens this file as a copy and carries on from it.
      session = randomUUID();
      const folder = claudeFolderFor(cwd);
      if (folder.length > 200) throw new Error(`The folder ${cwd} has too long a path for Claude Code to keep a carried-over conversation under. Use a project with a shorter path.`);
      placed = join(claudeSessionsDir(), folder, `${session}.jsonl`);
    } else {
      const m = ROLLOUT.exec(r.name)!;
      if (office.store.rows<Employee>('SELECT * FROM employees WHERE session_id = ?', r.id).length || findRecord('codex', r.id)) {
        throw new Error('This Codex conversation is already on this machine. Codex has no way to open a conversation as a copy, so it was not unpacked a second time.');
      }
      session = r.id;
      placed = join(codexSessionsDir(), m[1], m[2], m[3], r.name);
    }
    if (existsSync(placed)) throw new Error(`There is already a conversation record at ${placed}. Nothing was changed.`);
    await readPack(file, () => placed);
  }

  let e: Employee;
  try {
    const managerId = office.store.employees(project.id).find((x) => x.tier === 'manager')?.id ?? null;
    e = office.addEmployee({
      // It joins as a worker whatever it was before, and its title says so: two orchestrators would be one too many.
      projectId: project.id, name, title: seen.employee.tier === 'orchestrator' || seen.employee.tier === 'manager' ? `Former ${seen.employee.title.charAt(0).toLowerCase()}${seen.employee.title.slice(1)}`.slice(0, 200) : seen.employee.title,
      description: seen.employee.description, vendor: seen.employee.vendor,
      model: seen.employee.model || undefined, effort: seen.employee.effort, managerId, tier: 'worker', cwd: own,
      permission: UNPACKED_PERMISSION[seen.employee.vendor],
      forkFrom: seen.employee.vendor === 'claude' ? session : null,
    });
  } catch (err) {
    if (placed) rmSync(placed, { force: true });
    throw err;
  }
  // Codex carries on in the conversation itself; Claude opens its copy on the first turn.
  if (seen.employee.vendor === 'codex' && session) office.store.update('employees', e.id, { sessionId: session });

  // The history, for the owner to read. Every piece is settled: none of it is mail that could start a turn.
  office.store.tx(() => {
    const ids = seen.runs.map(() => newId('run'));
    seen.runs.forEach((r, i) => office.store.insert('runs', {
      id: ids[i], employeeId: e.id, vendor: e.vendor, status: r.status, errorKind: null, error: r.error, text: r.text, sessionId: null,
      usage: null, startedAt: r.startedAt, endedAt: r.endedAt ?? r.startedAt, counted: false,
    }));
    for (const m of seen.mail) {
      const msg: Message = {
        id: newId('msg'), fromId: m.from === 'owner' ? USER : e.id, toId: m.from === 'owner' ? e.id : USER, kind: m.kind as MessageKind, body: m.body, files: m.files,
        threadId: newId('thr'), replyTo: null, depth: 0, state: 'handled', attempts: 1, runId: m.run === null ? null : ids[m.run],
        originRunId: m.origin === null ? null : ids[m.origin], guardId: null, note: null, auto: m.auto, passive: false, createdAt: m.at,
        deliveredAt: m.at, handledAt: m.at, nudgedAt: null, escalatedAt: null,
      };
      office.store.addMessage(msg);
    }
  });
  return office.store.employee(e.id)!;
}
