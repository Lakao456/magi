// Carry an existing Claude Code conversation over into the office.
//
// Claude Code keeps every conversation as a file under ~/.claude/projects/<folder>/<id>.jsonl. An employee made from
// one starts its first turn as a *copy* of that conversation (--resume <id> --fork-session), in the same folder the
// conversation ran in, so the original stays exactly as it is and can still be open elsewhere.
//
// Only the few lines that describe a conversation are read here: its folder, its titles, its model.
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Engine } from './engine.ts';
import type { Employee } from './types.ts';
import { oneLine } from './handbook.ts';

export interface FoundSession {
  id: string;
  file: string;
  /** The folder the conversation ran in. It can only be reopened from there. */
  cwd: string | null;
  /** The name the owner gave it, else the automatic one, else its first words. */
  title: string;
  model: string | null;
  lastActive: number;
  bytes: number;
  /** One of the office's own employee sessions, not a chat of the owner's. */
  fromOffice: boolean;
}

export const claudeSessionsDir = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** These files reach hundreds of megabytes, so only the two ends are read. */
function ends(file: string, bytes: number, head = 300_000, tail = 500_000): string[] {
  const fd = openSync(file, 'r');
  try {
    const read = (from: number, len: number) => { const b = Buffer.alloc(len); return b.subarray(0, readSync(fd, b, 0, len, from)).toString('utf8'); };
    if (bytes <= head + tail) return read(0, bytes).split('\n');
    return [...read(0, head).split('\n').slice(0, -1), ...read(bytes - tail, tail).split('\n').slice(1)];
  } finally { closeSync(fd); }
}

function describe(file: string, id: string): FoundSession | null {
  const st = statSync(file);
  let cwd: string | null = null;
  let custom: string | null = null;
  let auto: string | null = null;
  let first: string | null = null;
  let model: string | null = null;
  let spoke = false;
  for (const line of ends(file, st.size)) {
    if (!line || line.length > 400_000) continue;   // the long lines are request records, not conversation
    let o: Record<string, any>;
    try { o = JSON.parse(line); } catch { continue; }
    if (typeof o !== 'object' || o === null || Array.isArray(o) || o.isSidechain) continue;   // a line that is valid JSON and no record
    if (!cwd && typeof o.cwd === 'string') cwd = o.cwd;
    if (o.type === 'custom-title' && typeof o.customTitle === 'string') custom = o.customTitle;
    else if (o.type === 'ai-title' && typeof o.aiTitle === 'string') auto = o.aiTitle;
    else if (o.type === 'summary' && typeof o.summary === 'string') auto = auto ?? o.summary;
    else if (o.type === 'assistant') { spoke = true; if (typeof o.message?.model === 'string' && !o.message.model.startsWith('<')) model = o.message.model; }
    else if (o.type === 'user' && !first) {
      const c = o.message?.content;
      const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((x) => x?.type === 'text').map((x) => x.text).join(' ') : '';
      if (text.trim() && !text.trimStart().startsWith('<')) first = text.trim();
    }
  }
  if (!spoke) return null;   // an empty or sub-agent file
  const title = oneLine(custom ?? auto ?? first ?? '', 120) || 'Untitled conversation';
  // The model a file names goes on a command line later: only something that reads as a Claude model is kept.
  if (model && !/^claude-[a-z0-9.-]+(\[1m\])?$/i.test(model)) model = null;
  return { id, file, cwd, title, model, lastActive: st.mtimeMs, bytes: st.size, fromOffice: !!first?.startsWith('Office mail (') };
}

/** Conversations on this machine, most recent first. */
export function listClaudeSessions(opts: { sinceMs?: number; dir?: string } = {}): FoundSession[] {
  const root = opts.dir ?? claudeSessionsDir();
  if (!existsSync(root)) return [];
  const out: FoundSession[] = [];
  for (const folder of readdirSync(root, { withFileTypes: true })) {
    if (!folder.isDirectory()) continue;
    const dir = join(root, folder.name);
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const name = entry.name;
      // Only a plain file: a link is somebody else's file, and a pipe never finishes being read.
      if (!entry.isFile() || !name.endsWith('.jsonl')) continue;
      const id = name.slice(0, -6);
      if (!ID.test(id)) continue;
      const file = join(dir, name);
      try {
        if (opts.sinceMs && statSync(file).mtimeMs < opts.sinceMs) continue;
        const s = describe(file, id);
        if (s) out.push(s);
      } catch { /* unreadable, or gone since it was listed: leave it out */ }
    }
  }
  return out.sort((a, b) => b.lastActive - a.lastActive);
}

/** By full id or by its first characters. */
export function findClaudeSession(idOrStart: string, dir?: string): FoundSession {
  const q = idOrStart.toLowerCase();
  if (q.length < 6) throw new Error('Give at least the first six characters of the conversation id.');
  const hits = listClaudeSessions({ dir }).filter((s) => s.id.startsWith(q));
  if (!hits.length) throw new Error(`No Claude Code conversation starts with "${idOrStart}".`);
  if (hits.length > 1) throw new Error(`"${idOrStart}" fits ${hits.length} conversations. Give more of the id.`);
  return hits[0];
}

export interface ImportAs { projectId: string; name: string; title?: string; description?: string; managerId?: string | null; model?: string; effort?: string }

/**
 * Make an employee that continues this conversation. It keeps the owner's whole Claude Code setup (the conversation
 * was built with it), works in the conversation's own folder, may edit the project's shared folders as it could before,
 * and asks the owner before any other step that needs permission, as it did where it came from.
 */
export function importClaudeSession(office: Engine, s: FoundSession, as: ImportAs): Employee {
  if (!s.cwd || !existsSync(s.cwd)) throw new Error(`"${s.title}" ran in ${s.cwd ?? 'an unknown folder'}, which is not there now. Attach that disk or folder and try again.`);
  const twin = office.store.active().find((e) => e.forkFrom === s.id);
  if (twin) throw new Error(`"${s.title}" is already in the office as ${twin.name}.`);
  return office.addEmployee({
    projectId: as.projectId, name: as.name, managerId: as.managerId ?? null, vendor: 'claude',
    title: as.title ?? s.title, description: as.description ?? `Continue the conversation "${s.title}", carried over from Claude Code.`,
    model: as.model ?? s.model ?? undefined, effort: as.effort ?? '', profile: 'full', permission: 'edit_run', vaultWrite: true,
    cwd: s.cwd, forkFrom: s.id,
  });
}
