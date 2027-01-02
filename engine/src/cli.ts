#!/usr/bin/env node
// The office from a terminal. There is no window yet, so this is the whole front end:
// set up the company, talk to employees, watch a run, answer what waits for you, look through the archive.
//
//   "office talk" and "office run" are the processes that run turns (one at a time per data folder).
//   Every other command only reads or queues, and can be used while one of those is open.
import { createInterface } from 'node:readline';
import { ClaudeAdapter } from './adapters/claude.ts';
import { CodexAdapter } from './adapters/codex.ts';
import { isAbsolute, join, resolve } from 'node:path';
import { officeHome, programFolders } from './config.ts';
import { Engine, approvalText, sameName } from './engine.ts';
import type { OfficeEvent } from './engine.ts';
import { screenSafe } from './handbook.ts';
import { findClaudeSession, importClaudeSession, listClaudeSessions } from './importer.ts';
import { PACK_EXT, describePack, packChat, unpackChat } from './pack.ts';
import { TEMPLATES } from './templates.ts';
import { PERMISSIONS } from './types.ts';
import type { Approval, Employee, Permission, Profile, Tier, Vendor } from './types.ts';

// Everything this program prints goes through one filter. Much of it was written by employees, or comes out of files and
// other programs, and none of it may move the cursor, recolour the screen, or reorder what the owner reads.
for (const k of ['log', 'error'] as const) {
  const raw = console[k].bind(console);
  console[k] = (...parts: unknown[]) => raw(...parts.map((part) => screenSafe(typeof part === 'string' ? part : String(part))));
}

/** How much of a permission request is printed without being asked. A longer one must be opened before a yes counts. */
const SCREEN = 6000;
/** A yes or no typed sooner than this after a request came up was not meant for it. */
const READ_MS = 2000;

const HELP = `Magi

Talking
  office talk [<who>]                           live chat: runs turns, shows answers, asks for your yes or no
  office send <who> "message" [--file <path>]...  queue a message (it runs at once when the window, talk or run is open)
  office run [--watch]                          run turns until everything is quiet (or forever)
  office chat <who | archive id>                read one employee's whole chat
  office status                                 the company: teams, who is busy, what waits for you

Waiting for you
  office guards                                 everything that waits for a decision
  office show <id>                              a permission request in full: every field of what would run
  office allow <id> [--always] [--read]         yes (--always remembers the tool; --read: you read a long one with "show")
  office deny <id> ["why"]  |  office end <id>  no to a permission request  |  stop a held task
  office verdict <review> approved|notes|rejected ["comment"]
  office stop [<who>]  |  office resume [<who>]  cut running turns (all, or one)  |  let them run again

The company
  office project add <name> <folder> [--share <folder>]... [--brief "..."] [--budget N]
                                                the project only; give it a manager with "office hire <name> <who> --vendor claude --as manager"
  office share <project> <folder>               let a project read one more folder (a vault of notes); "unshare" takes it away
  office hire <project> <name> --vendor claude|codex [--tier orchestrator|manager|worker]
              [--as orchestrator|manager|lead|writer|builder|critic|researcher|keeper|runner] [--title "..."]
              [--job "..." (replaces the ready-made job)] [--focus "..." (added to it)]
              [--manager <name>|owner] [--model M] [--effort E] [--permission read_only|edit|edit_run|bypass]
              [--profile lean|full] [--vault-write] [--budget N] [--replaces <name>]
              (nothing said: acts without asking, on Opus; "--as runner" is Sonnet for small repeated work)
  office set <who> [--title ..] [--job ..] [--model ..] [--effort ..] [--permission ..] [--vault-write on|off] [--budget N]
                   [--office-code on|off]       may this employee change the office's own program (off for everyone at first)
                   [--keep on|off]              this chat stays, whatever a tidy-up would say
                   [--asleep on|off]            put a chat out of the way, or wake it (real mail wakes it too)
  office rename <who> <new name>                a new name; the chat and the conversation stay
  office move <who> <manager|owner>             change who a worker reports to
  office archive <who>                          let a worker go; its chat moves to the archive
  office archive                                the archive: everyone who left, and concluded projects
  office restore <archive id>                   bring someone back with the conversation they had
  office conclude <project>                     the project is over: its manager and staff move to the archive
  office reopen <project>                       open a concluded project again; its manager comes back with it

Categories (the kinds of work; an office has none until you make one)
  office categories                             the categories in your order, and what sits in each
  office category add <name> [--purpose "..."] [--persona "..."]
  office category set <name> [--name ..] [--purpose ..] [--persona ..]
  office category order <name> <name> ...       every category once; the first is home
  office category move <project> <category|none>  where a project sits; says which notes folder it reads afterwards
  office category vault <name> <folder|none>    a notes folder of its own, read by its projects in the office vault's place
  office category remove <name>                 its projects stay, in no category
  office category template magi                 Melchior, Balthasar and Casper, for an office that has none

Carrying chats over from Claude Code
  office sessions [--days N] [--all]            conversations on this machine, newest first
  office import <session id> <project> <name> [--title "..."] [--manager <name>|owner] [--model M]

Keeping a chat, or moving it to another machine
  office pack <who | archive id> [file${PACK_EXT}]   the whole chat in one file: what was said, and what the employee remembers
  office unpack <file> <project> [name] [--keep-folder <folder>]
                                                a new employee that carries on from a packed chat, asking before commands (Codex: read only);
                                                --keep-folder: work in the folder the file names, not the project's own;
                                                type that folder as "office unpack <file>" prints it
  office unpack <file>                          only say what the file holds

  office selftest                               one small real call to Claude and to Codex

<who> is project/name, or just the name when only one employee has it.
A message, a reason or a name of more than one word goes in quotes. After a bare -- nothing is read as an option,
so a word that starts with dashes can be sent: office send dev -- --watch
Tiers: the orchestrator stays for good, a manager until its project concludes, workers come and go.
Data folder: ${officeHome()}`;

/** One backslash. */
const BS = String.fromCharCode(92);
const time = (t: number | null) => (t ? new Date(t).toTimeString().slice(0, 8) : '--:--:--');
const day = (t: number | null) => (t ? new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'never');
const clip = (s: string, n = 160) => { const one = s.replace(/\s+/g, ' ').trim(); return one.length > n ? one.slice(0, n - 1) + '…' : one; };
const size = (b: number) => (b > 1e6 ? `${(b / 1e6).toFixed(0)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
const TIERS: Tier[] = ['orchestrator', 'manager', 'worker'];
const NOT_A_PERMISSION = `A permission is one of: ${PERMISSIONS.join(', ')}.`;
const EFFORT_NAMES = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The options each command understands. One it does not know is a mistake worth naming, never something to skip. */
const OPTIONS: Record<string, string[]> = {
  project: ['share', 'brief', 'budget'], category: ['name', 'purpose', 'persona'],
  hire: ['vendor', 'tier', 'as', 'title', 'job', 'focus', 'manager', 'model', 'effort', 'permission', 'profile', 'vault-write', 'budget', 'replaces', 'office-code'],
  set: ['title', 'job', 'model', 'effort', 'permission', 'vault-write', 'budget', 'office-code', 'forget-allowed', 'keep', 'asleep'],
  send: ['file'], run: ['watch', 'minutes'], allow: ['always', 'read'], sessions: ['days', 'all'], import: ['title', 'manager', 'model'], unpack: ['keep-folder'],
};
/**
 * The options that are switches: said bare they mean yes, and the word after one is not its value. These are the ones
 * read below as a plain yes. Every other option needs a value, and is refused without one: it is never taken to say "true".
 */
const SWITCHES: Record<string, string[]> = { set: ['forget-allowed'], run: ['watch'], allow: ['always', 'read'], sessions: ['all'] };
/** Said bare or with a value: "office hire --vault-write" is a yes, and so is "--vault-write on", as "office set" writes it. */
const BARE_OR_VALUE: Record<string, string[]> = { hire: ['vault-write'] };
/** The options that may be said several times, a value each time. Any other is said once: of two, one would go unread. */
const REPEATED = ['share', 'file'];
/** The options whose value is a length of time, in days or minutes: a number above zero. */
const SPANS = ['days', 'minutes'];
/**
 * Every command, with the most plain words it reads. A word too many is refused, never dropped: a message typed
 * without its quotes would otherwise go out cut to its first word, and the command would say it went well.
 */
const WORDS: Record<string, number> = {
  selftest: 0, status: 0, guards: 0, sessions: 0, run: 0, categories: 0,
  talk: 1, chat: 1, show: 1, allow: 1, end: 1, stop: 1, resume: 1, set: 1, archive: 1, fire: 1, restore: 1, conclude: 1, reopen: 1,
  send: 2, deny: 2, hire: 2, rename: 2, move: 2, share: 2, unshare: 2, pack: 2,
  verdict: 3, project: 3, import: 3, unpack: 3,
  // "order" names every category there is.
  category: 21,
};
/** What an option looks like. Anything else is text, so a sentence in quotes may start with dashes. */
const OPTION = /^--[a-z][a-z-]*$/;
/** What a table holds under a name, and never what every object carries: "toString" is not a template. */
const own = <T>(table: Record<string, T>, key: string): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);

/** The words after the command, sorted into plain words and options. Whatever is wrong with an option is said here. */
function parse(cmd: string, argv: string[]) {
  const pos: string[] = [];
  // Made with nothing in it, so that "--constructor" is an option nobody has and not something found on every object.
  const flags: Record<string, string[]> = Object.create(null);
  const known = own(OPTIONS, cmd) ?? [];
  const switches = own(SWITCHES, cmd) ?? [];
  const either = own(BARE_OR_VALUE, cmd) ?? [];
  let dashed: string | undefined;   // the first word that starts with dashes and was still read as text
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    // A bare "--" ends the options: everything after it is text, whatever it starts with.
    if (a === '--') { pos.push(...argv.slice(i + 1)); break; }
    if (!OPTION.test(a)) { if (/^--\S+$/.test(a)) dashed ??= a; pos.push(a); continue; }
    const key = a.slice(2);
    if (!known.includes(key)) throw new Error(`"office ${cmd}" has no option --${key}. "office help" lists what it takes.`);
    const next = argv[i + 1];
    const given = next !== undefined && next !== '--' && !OPTION.test(next);
    let value = 'true';
    if (switches.includes(key)) { /* a yes; the next word is not this option's */ }
    else if (given) { value = next; i++; if (!value.trim()) throw new Error(`--${key} was given nothing. Leave the option out, or give it a value.`); }
    else if (!either.includes(key)) throw new Error(`--${key} needs a value.`);
    if (flags[key] && !REPEATED.includes(key) && !switches.includes(key)) throw new Error(`--${key} is given more than once. Say it once.`);
    if (SPANS.includes(key) && !(Number(value) > 0 && Number.isFinite(Number(value)))) throw new Error(`--${key} is a number above zero. "${value}" is not one.`);
    (flags[key] ??= []).push(value);
  }
  return { pos, flags, dashed, flag: (k: string): string | undefined => flags[k]?.[0] };
}

/** Text as it is typed so that it arrives as one word: in double quotes, or single ones where a shell would read something inside double. */
const inQuotes = (s: string) => (/["$`\\]/.test(s) ? `'${s.split("'").join(`'${BS}''`)}'` : `"${s}"`);
const asTyped = (s: string) => (/^[\w@%+=:,.\/-]+$/.test(s) ? s : inQuotes(s));

/** More plain words than the command reads: refused with what to type instead. The words are never joined here, nor dropped. */
function checkWords(cmd: string, pos: string[], dashed: string | undefined) {
  const max = WORDS[cmd];
  // A word in dashes that is no option of this command (a capital in it, a digit) is never quietly taken as text:
  // "office deny <id> --Force" would deny, and "office send dev --Watch" would send the word.
  if (dashed && pos.length <= max) throw new Error(`"${dashed}" is not an option of "office ${cmd}" (an option is written --name in small letters). If it is text, put -- before it: office ${cmd} ${pos.filter((w) => w !== dashed).map(asTyped).join(' ')} -- ${dashed}`);
  if (pos.length <= max) return;
  const count = `"office ${cmd}" takes ${max ? many(max, 'word') : 'no words'}, got ${pos.length}: ${clip(pos.join(' '), 200)}.`;
  // Which of the two was meant cannot be told from here, so the line covers both and suggests no command to paste.
  if (dashed) throw new Error(`${count} "${dashed}" was read as a word, not an option: an option is written --name value in small letters, and a text of more than one word goes in quotes.`);
  const rest = (from: number) => inQuotes(pos.slice(from).join(' '));
  if (cmd === 'send') throw new Error(`Put the message in quotes: office send ${asTyped(pos[0])} ${rest(1)}`);
  if (cmd === 'deny') throw new Error(`Put the reason in quotes: office deny ${asTyped(pos[0])} ${rest(1)}`);
  if (cmd === 'verdict') throw new Error(`Put the comment in quotes: office verdict ${asTyped(pos[0])} ${asTyped(pos[1])} ${rest(2)}`);
  throw new Error(`${count} ${max ? 'A name or a text of more than one word goes in quotes.' : '"office help" shows how it is written.'}`);
}

/** "on" or "off" and nothing else: a word that is neither is named, not quietly taken for off. */
function onOff(name: string, v: string): boolean {
  if (v !== 'on' && v !== 'off') throw new Error(`Say --${name} on or --${name} off.`);
  return v === 'on';
}
/** A daily limit: a whole number, 0 for none. */
function limit(v: string | undefined): number {
  if (v === undefined) return 0;
  if (!/^\d{1,7}$/.test(v)) throw new Error(`--budget is a whole number of turns a day, 0 for no limit. "${v}" is not one.`);
  return Number(v);
}
function checkEffort(v: string | undefined) {
  if (v !== undefined && v !== 'default' && !EFFORT_NAMES.includes(v)) throw new Error(`"${v}" is not an effort. It is one of: ${EFFORT_NAMES.join(', ')}.`);
}
function checkModel(vendor: Vendor, v: string | undefined) {
  if (v === undefined) return;
  const ok = vendor === 'claude' ? /^((fable|opus|sonnet|haiku|default|best|opusplan)|claude-[a-z0-9.-]+)(\[1m\])?$/i.test(v) : /^[a-z0-9][a-z0-9._:-]{1,60}$/i.test(v);
  if (!ok) throw new Error(vendor === 'claude' ? `Claude has no model called "${v}". Use fable, opus, sonnet or haiku, or a full name that starts with claude-.` : `"${v}" is not a model name.`);
}
/** Codex cannot stop and ask before a command, so that level is not its to have. */
function checkLevel(vendor: Vendor, p: Permission | undefined) {
  if (vendor === 'codex' && p === 'edit_run') throw new Error('Codex cannot stop and ask before a command. Give it bypass, edit or read_only.');
}

/** "project/name", or a bare name when only one current employee has it. */
function who(office: Engine, ref: string | undefined): Employee {
  if (!ref) throw new Error('Say who: project/name.');
  if (ref.includes('/')) { const [project, name] = ref.split('/'); return office.find(project, name); }
  const hits = office.store.active().filter((e) => e.name.toLowerCase() === ref.toLowerCase());
  if (hits.length === 1) return hits[0];
  throw new Error(hits.length ? `${hits.length} employees are called ${ref}. Write it as project/name.` : `Nobody here is called "${ref}". "office status" lists everyone.`);
}

function printCategories(office: Engine) {
  const all = office.categories();
  if (!all.length) { console.log('No categories. Make one with "office category add <name>", or the ready-made three with "office category template magi".'); return; }
  const projects = office.store.projects().filter((p) => p.status === 'active');
  all.forEach((c, i) => {
    console.log(`${c.name}${i === 0 ? '  (home)' : ''}${c.purpose ? `  ${c.purpose}` : ''}`);
    if (c.vault) console.log(`  its own notes: ${c.vault}`);
    if (c.persona) console.log(`  ${clip(c.persona, 300)}`);
    const mine = projects.filter((p) => p.categoryId === c.id);
    console.log(`  ${mine.length ? mine.map((p) => p.name).join(', ') : 'no project yet'}`);
  });
  const loose = projects.filter((p) => !p.categoryId);
  if (loose.length) console.log(`In no category: ${loose.map((p) => p.name).join(', ')}`);
}

function projectNamed(office: Engine, name: string | undefined) {
  const p = office.store.projects().find((x) => x.name.toLowerCase() === (name ?? '').toLowerCase());
  if (!p) throw new Error(`No project called "${name}".`);
  return p;
}

/**
 * A permission request as the owner decides on it: the tool and every field of what it would be given.
 * Up to `max` characters; when that is not all of it, the last line says so and says how to read the rest.
 */
function approvalLines(office: Engine, a: Approval, how: string, max = SCREEN): { lines: string[]; complete: boolean } {
  const t = approvalText(a, max);
  const lines = [`  [${a.id}] ${office.nameOf(a.employeeId)} asks for this:`, ...t.text.split('\n').map((l) => `      ${l}`)];
  if (!t.complete) lines.push(`      ... and ${t.hidden} more characters that are NOT shown here. Read all of it first: ${how} ${a.id}`);
  return { lines, complete: t.complete };
}

function printApproval(office: Engine, a: Approval) {
  for (const l of approvalLines(office, a, 'office show').lines) console.log(l);
}

/** What an event looks like in the terminal: no lines for the many events that are not worth one. */
function eventLines(office: Engine, ev: OfficeEvent, focus: string | null = null): string[] {
  const out: string[] = [];
  const console = { log: (s: string) => { out.push(s); } };
  const name = (id: unknown) => office.nameOf(String(id));
  const t = time(Date.now());
  if (ev.type === 'run.start') console.log(`${t}  ${name(ev.employeeId)} starts a turn (${ev.mail} in the mail)`);
  else if (ev.type === 'run.end') {
    const u = ev.usage as { inputTokens: number; cacheRead: number; cacheWrite: number; outputTokens: number; contextTokens: number | null } | undefined;
    const use = u ? `  [in ${u.inputTokens} + cached ${u.cacheRead} + cache-write ${u.cacheWrite}, out ${u.outputTokens}${u.contextTokens ? `, context ${u.contextTokens}` : ''}]` : '';
    console.log(`${t}  ${name(ev.employeeId)} ${ev.status === 'ok' ? 'finished' : `ended: ${ev.status} (${ev.errorKind}: ${clip(String(ev.error ?? ''), 200)})`}${use}`);
    if (ev.text) console.log(ev.employeeId === focus ? `\n${String(ev.text).trim()}\n` : `          ${clip(String(ev.text), 400)}`);
  } else if (ev.type === 'message') {
    const m = ev.message as { fromId: string; toId: string; kind: string; state: string; body: string; passive: boolean; auto: boolean; note: string | null };
    if (m.passive || (m.auto && m.fromId === focus)) return out;   // the turn's own last words were just printed in full
    if (focus !== null && m.fromId === 'user') return out;       // in a live chat, your own line is already on screen
    const tag = m.state === 'held' ? ' (ON HOLD)' : m.state === 'dropped' ? ` (dropped: ${m.note})` : '';
    console.log(`${t}  ${name(m.fromId)} -> ${name(m.toId)}  ${m.kind}${tag}: ${clip(m.body)}`);
  } else if (ev.type === 'stream') {
    const e = ev.event as { type: string; phase?: string; tool?: string; summary?: string };
    if (e.type === 'step' && e.phase === 'start') console.log(`${t}    ${name(ev.employeeId)} uses ${e.tool} ${clip(e.summary ?? '', 80)}`);
  } else if (ev.type === 'guard') {
    const g = ev.guard as { id: string; state: string; kind: string; detail: string };
    if (g.state === 'open') console.log(`${t}  NEEDS YOU [${g.id}] ${g.kind}: ${g.detail}`);
  } else if (ev.type === 'approval') {
    const a = ev.approval as Approval;
    if (a.state === 'open') {
      console.log(`${t}  NEEDS YOUR YES OR NO`);
      for (const l of approvalLines(office, a, 'office show').lines) console.log(l);
      console.log(`      office allow ${a.id}   |   office deny ${a.id} "why"`);
    } else console.log(`${t}  [${a.id}] ${a.state === 'allowed' ? 'allowed' : a.state === 'denied' ? 'refused' : `not answered (${a.note ?? 'expired'})`}`);
  } else if (ev.type === 'vendor') {
    const v = ev.vendor as { vendor: string; state: string; detail: string | null };
    if (v.state !== 'ok' && v.state !== 'unknown') console.log(`${t}  ${v.vendor} is ${v.state}: ${clip(v.detail ?? '')}`);
  } else if (ev.type === 'engine.error') console.log(`${t}  OFFICE ERROR ${ev.error}`);
  return out;
}
const printEvent = (office: Engine, ev: OfficeEvent) => { for (const l of eventLines(office, ev)) console.log(l); };


function printStatus(office: Engine) {
  const s = office.status();
  if (s.stopped) console.log('STOPPED. Nothing runs until "office resume".\n');
  for (const v of s.vendors) {
    console.log(`${v.vendor.padEnd(7)} ${v.state.padEnd(10)} ${many(v.callsToday, 'turn')} today`
      + (v.planUse != null ? `, plan used ${Math.round(v.planUse * 100)}%` : '') + (v.state === 'limited' && v.until ? `, back at ${time(v.until)}` : '')
      + (v.detail && v.state !== 'ok' ? `  ${clip(v.detail, 100)}` : ''));
  }
  for (const p of s.projects) {
    if (p.status === 'concluded') continue;
    const sits = s.categories.find((c) => c.id === p.categoryId);
    console.log(`\n${p.name}${sits ? `  [${sits.name}]` : ''}  (${p.folder})`);
    const here = new Set(p.employees.map((e) => e.id));
    const kids = (boss: string | null, depth: number) => {
      for (const e of p.employees.filter((x) => (boss ? x.managerId === boss : !x.managerId || !here.has(x.managerId)))) {
        const mark = e.tier === 'orchestrator' ? 'ORCHESTRATOR ' : e.tier === 'manager' ? 'MANAGER ' : '';
        const state = e.forkFrom && !e.sessionId && e.status === 'idle' ? 'not opened' : e.asleepAt !== null && e.status === 'idle' ? (e.keep ? 'asleep, kept' : 'asleep') : e.status;
        console.log(`${'  '.repeat(depth + 1)}${e.name.padEnd(20)} ${state.padEnd(11)} ${mark}${clip(e.title, 44)}  (${e.vendor} ${e.model}${e.effort ? `/${e.effort}` : ''})`
          + (e.queued ? `  mail ${e.queued}` : '') + (e.callsToday ? `  turns today ${e.callsToday}` : '') + (e.contextTokens ? `  context ${e.contextTokens}` : '')
          + (e.reviewsWaiting ? `  reviews ${e.reviewsWaiting}` : '')
          + (!boss && e.managerId ? `  reports to ${e.manager}` : '')
          + (e.statusNote ? `\n${'  '.repeat(depth + 2)}${clip(e.statusNote, 200)}` : ''));
        kids(e.id, depth + 1);
      }
    };
    kids(null, 0);
    if (!p.employees.length) console.log('  (nobody yet)');
  }
  const gone = office.store.archived().length;
  const over = s.projects.filter((p) => p.status === 'concluded').length;
  if (gone || over) console.log(`\nArchive: ${gone} employee${gone === 1 ? '' : 's'}${over ? `, ${over} concluded project${over === 1 ? '' : 's'}` : ''}. "office archive" shows them.`);
  if (s.approvals.length) { console.log('\nWaiting for your yes or no ("office allow <id>" or "office deny <id>"):'); for (const a of s.approvals) printApproval(office, a); }
  if (s.guards.length) { console.log('\nWaiting for you:'); for (const g of s.guards) console.log(`  [${g.id}] ${g.kind}: ${g.detail}`); }
  if (s.reviewsForOwner.length) { console.log('\nReviews for you:'); for (const r of s.reviewsForOwner) console.log(`  [${r.id}] ${r.title} (from ${office.nameOf(r.requesterId)})${r.comment ? `  ${clip(r.comment, 120)}` : ''}`); }
  if (s.unreadForOwner.length) console.log(`\n${s.unreadForOwner.length} unread message${s.unreadForOwner.length === 1 ? '' : 's'} for you. Read with "office chat <who>".`);
}

function printChat(office: Engine, e: Employee) {
  if (e.forkFrom) console.log(`(Carried over from the Claude Code conversation ${e.forkFrom}. What was said there is not repeated here; ${e.name} remembers it.)`);
  for (const c of office.chat(e.id)) {
    if (c.type === 'mail') {
      const m = c.message;
      const state = m.state === 'held' ? ' [on hold]' : m.state === 'dropped' ? ' [dropped]' : m.state === 'failed' ? ' [failed]' : m.state === 'queued' ? ' [waiting]' : '';
      console.log(`\n${time(c.at)}  ${c.from} -> ${c.to}  (${m.kind})${state}\n${m.body.trim()}${m.files.length ? `\nFiles: ${m.files.join(', ')}` : ''}`);
    } else if (c.type === 'asked') {
      const a = c.approval;
      console.log(`\n${time(c.at)}  ${e.name} asked to use ${a.tool}: ${a.state === 'allowed' ? 'you said yes' : 'you said no'}${a.note ? ` (${clip(a.note, 200)})` : ''}`);
    } else {
      const r = c.run;
      const u = r.usage;
      console.log(`\n${time(c.at)}  ${e.name}'s turn: ${r.status}${r.error ? ` (${clip(r.error, 200)})` : ''}`
        + (c.sentTo.length ? `  -> delivered to ${c.sentTo.join(', ')}` : '')
        + (u ? `  [in ${u.inputTokens}, cached ${u.cacheRead}, out ${u.outputTokens}]` : '')
        + (r.text ? `\n${r.text.trim()}` : ''));
    }
  }
}

function printArchive(office: Engine) {
  const page = office.archivePage();
  if (!page.employees.length && !page.projects.length) { console.log('The archive is empty.'); return; }
  if (page.employees.length) console.log('Archive: employees who left, newest first\n');
  for (const e of page.employees) {
    console.log(`  ${e.id}  ${e.name}  (${e.project}; ${e.tier === 'worker' ? '' : `${e.tier}, `}${clip(e.title, 50)}; ${e.vendor} ${e.model})`);
    console.log(`      left ${day(e.archivedAt)}; ${e.turns ? `${e.turns} turn${e.turns === 1 ? '' : 's'} here, last on ${day(e.lastActiveAt)}` : 'no turns here'}; reported to ${e.reportedTo}`
      + (e.forkFrom ? '; carried over from Claude Code' : ''));
    if (e.lastWords) console.log(`      last words: ${clip(e.lastWords, 200)}`);
  }
  if (page.employees.length) console.log('\n  Read a chat: office chat <id>     Bring back: office restore <id>');
  if (page.projects.length) {
    console.log('\nConcluded projects');
    for (const p of page.projects) console.log(`  ${p.name}  concluded ${day(p.concludedAt)}  (${p.folder})   reopen: office reopen "${p.name}"`);
  }
}

function printGuards(office: Engine) {
  const s = office.status();
  const cut = office.store.active().filter((e) => e.status === 'interrupted');
  if (!s.guards.length && !s.reviewsForOwner.length && !s.approvals.length && !cut.length) console.log('Nothing is waiting for you.');
  for (const e of cut) console.log(`${e.name} was cut off when the office last closed, and waits for a go.\n    office resume ${e.name}`);
  for (const a of s.approvals) { printApproval(office, a); console.log(`    office allow ${a.id}   |   office deny ${a.id} "why"`); }
  for (const g of s.guards) console.log(`[${g.id}] ${g.kind}: ${g.detail}\n    office allow ${g.id}   |   office end ${g.id}`);
  for (const r of s.reviewsForOwner) console.log(`[${r.id}] review: ${r.title} (from ${office.nameOf(r.requesterId)})${r.files.length ? `\n    ${r.files.join('\n    ')}` : ''}\n    office verdict ${r.id} approved|notes|rejected "comment"`);
}

function answer(office: Engine, id: string, action: 'allow' | 'deny' | 'end', opts: { always?: boolean; note?: string; read?: boolean } = {}) {
  if (id.startsWith('apr_')) {
    const before = office.store.approval(id);
    if (!before) throw new Error(`There is no request ${id}.`);
    if (before.state !== 'open') { console.log(`Too late: [${id}] was ${before.state === 'expired' ? 'no longer waiting' : before.state}.`); return; }
    // A yes is to the whole request. One too long to have been printed by "status" or "guards" has to be opened first.
    if (action === 'allow' && !opts.read && !approvalText(before, SCREEN).complete) {
      throw new Error(`[${id}] is longer than what has been shown to you. Read all of it with "office show ${id}", then "office allow ${id} --read".`);
    }
    const a = office.decide(id, action === 'allow' ? 'allow' : 'deny', opts);
    console.log(a.state === 'allowed' ? `Allowed [${id}]${opts.always ? `, and ${office.nameOf(a.employeeId)} may use ${a.tool} from now on without asking` : ''}.`
      : a.state === 'denied' ? `Refused [${id}].` : `Too late: [${id}] was ${a.state === 'expired' ? 'no longer waiting' : a.state}.`);
  } else {
    const before = office.store.guard(id);
    if (!before) throw new Error(`Nothing is waiting under the id ${id}. "office guards" lists what is.`);
    const g = office.resolveGuard(id, action === 'allow' ? 'allow' : 'stop');
    console.log(g.state !== 'resolved' ? 'Still open: part of it is still on hold.'
      : action === 'allow' ? 'Done: allowed to continue.' : before.kind === 'budget' ? 'Done: its mail waits until tomorrow.' : 'Done: stopped there.');
  }
}

const TALK_HELP = `  Type a message and press Enter to send it to the employee named in the prompt.
  y / n / a        answer the permission request named in the prompt: yes, no, or yes and always allow that tool
                   (only one request is up at a time; the next is shown, in full, after you answer)
  /show [id]       a permission request in full   /allow <id>  /deny <id> [why]   answer one by its id
  /to <who>        talk to someone else        /status    the company
  /chat            this employee's chat so far   /guards    what waits for you
  /end <id>        stop a held task
  /stop            cut this employee's turn      /resume    let it run again
  /archive         the archive page             /quit      close the office`;

async function talk(office: Engine, first: Employee | null) {
  let cur = first;
  // Permission requests. Only one is "up" at a time, and y / n / a answer that one and no other: it is named in the
  // prompt, it was printed whole, and it has been on screen long enough to have been meant.
  const waiting: string[] = [];          // open requests, oldest first
  const read = new Set<string>();        // requests printed here in full
  let up = null as { id: string; at: number } | null;
  let settled: string | null = null;     // the last request whose outcome was printed
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const prompt = () => {
    rl.setPrompt(`${cur ? `you -> ${cur.name}` : 'nobody chosen'}${up ? `  (y / n / a answers ${up.id})` : ''}> `);
    rl.prompt(true);
  };
  const raise = (id: string, heading: string): string[] => {
    const a = office.store.approval(id);
    if (!a || a.state !== 'open') return [];
    const v = approvalLines(office, a, '/show');
    if (v.complete) read.add(id);
    up = { id, at: Date.now() };
    return [heading, ...v.lines, v.complete
      ? `  y = yes   n = no   a = yes, and always allow this tool        (this answers ${id})`
      : `  Not all of it is shown, so y and a are off until you have read it: /show ${id}        n = no`];
  };
  const decideHere = (id: string, action: 'allow' | 'deny', opts: { always?: boolean; note?: string } = {}) => {
    const a = office.store.approval(id);
    if (!a) throw new Error(`There is no request ${id}.`);
    if (a.state !== 'open') { console.log(`[${id}] is no longer waiting (${a.state}).`); return; }
    settled = null;
    // Said before it is done: the outcome, and the next request if there is one, are printed by the events this raises.
    console.log(`Answering [${id}] from ${office.nameOf(a.employeeId)}: ${action === 'deny' ? 'no' : opts.always ? `yes, and ${a.tool} is allowed from now on` : 'yes'}.`);
    const after = office.decide(id, action, opts);
    if (settled !== id) console.log(`[${id}] ${after.state === 'allowed' ? 'allowed' : after.state === 'denied' ? 'refused' : after.state}.`);
  };
  office.on('event', (ev: OfficeEvent) => {
    let lines: string[];
    if (ev.type === 'approval') {
      const a = ev.approval as Approval;
      const t = time(Date.now());
      if (a.state === 'open') {
        if (!waiting.includes(a.id)) waiting.push(a.id);
        lines = up
          ? [`${t}  Another request is waiting: [${a.id}] from ${office.nameOf(a.employeeId)}. It is shown after [${up.id}] is answered. y / n / a still answer [${up.id}].`]
          : raise(a.id, `${t}  NEEDS YOUR YES OR NO`);
      } else {
        lines = eventLines(office, ev, cur?.id ?? '');
        settled = a.id;
        const i = waiting.indexOf(a.id);
        if (i >= 0) waiting.splice(i, 1);
        read.delete(a.id);
        if (up?.id === a.id) {
          up = null;
          while (waiting.length && !up) {
            const next = raise(waiting[0], `${t}  NEXT REQUEST. This is a different one; read it before you answer.`);
            if (next.length) lines.push(...next); else waiting.shift();
          }
        }
      }
    } else lines = eventLines(office, ev, cur?.id ?? '');
    // What the employee in front of you says is read as it arrives.
    if (cur && ((ev.type === 'run.end' && ev.employeeId === cur.id) || (ev.type === 'message' && (ev.message as { fromId: string }).fromId === cur.id))) setImmediate(() => { try { office.markRead(cur!.id); } catch { /* closing */ } });
    if (!lines.length) return;
    process.stdout.write('\r\x1b[K');
    for (const l of lines) console.log(l);
    prompt();
  });
  office.loop();
  console.log(`The office is open.${cur ? ` You are talking to ${cur.name}.` : ' Choose someone with /to <who>; /status lists everyone.'} /help shows the commands, /quit closes.`);
  if (cur?.forkFrom && !cur.sessionId) console.log(`${cur.name} is a chat carried over from Claude Code. Its first turn reloads that whole conversation, so it is the slow and costly one.`);
  prompt();
  for await (const raw of rl) {
    const line = raw.trim();
    try {
      const low = line.toLowerCase();
      if (!line) { /* nothing */ }
      else if (up && ['y', 'yes', 'n', 'no', 'a', 'always'].includes(low)) {
        const { id, at } = up;
        const yes = !low.startsWith('n');
        if (office.store.approval(id)?.state !== 'open') console.log(`[${id}] is no longer waiting. Nothing was answered.`);
        else if (Date.now() - at < READ_MS) console.log(`[${id}] came up less than ${READ_MS / 1000} seconds ago, so that was not taken as an answer to it. Read it, then answer again.`);
        else if (yes && !read.has(id)) console.log(`Not all of [${id}] has been shown. Read it with /show ${id}, then answer.`);
        else decideHere(id, yes ? 'allow' : 'deny', { always: low.startsWith('a') });
      } else if (line.startsWith('/')) {
        const [cmd, ...args] = line.slice(1).split(/\s+/);
        if (cmd === 'quit' || cmd === 'exit') break;
        else if (cmd === 'help') console.log(TALK_HELP);
        else if (cmd === 'to') { cur = who(office, args[0]); console.log(`Now talking to ${cur.name} (${clip(cur.title, 60)}).${cur.forkFrom && !cur.sessionId ? ' Its first turn reloads the whole carried-over conversation.' : ''}`); }
        else if (cmd === 'status') printStatus(office);
        else if (cmd === 'guards') printGuards(office);
        else if (cmd === 'archive') printArchive(office);
        else if (cmd === 'chat') { if (cur) { printChat(office, cur); office.markRead(cur.id); } }
        else if (cmd === 'show') {
          const id = args[0] ?? up?.id ?? '';
          const a = office.store.approval(id);
          if (!a) console.log(id ? `There is no request ${id}.` : 'No request is waiting.');
          else {
            for (const l of approvalLines(office, a, '/show', Infinity).lines) console.log(l);
            console.log(`  (end of [${a.id}]; ${a.state === 'open' ? 'waiting for your answer' : a.state})`);
            if (a.state === 'open') { read.add(a.id); if (up?.id === a.id) up.at = Date.now(); }
          }
        } else if ((cmd === 'allow' || cmd === 'deny') && (args[0] ?? '').startsWith('apr_')) {
          // By id, so it cannot land on another request. A yes still needs the whole request to have been on screen.
          if (cmd === 'allow' && !read.has(args[0])) console.log(`You have not been shown all of [${args[0]}] here. Read it with /show ${args[0]}, then /allow ${args[0]}.`);
          else decideHere(args[0], cmd, { always: args.includes('always') || args.includes('--always'), note: cmd === 'deny' ? args.slice(1).join(' ') : undefined });
        } else if (cmd === 'allow' || cmd === 'deny' || cmd === 'end') answer(office, args[0] ?? '', cmd);
        else if (cmd === 'stop') { if (cur) { office.stopEmployee(cur.id); console.log(`${cur.name} is stopped. Its mail stays queued; /resume lets it run again.`); } }
        else if (cmd === 'resume') { if (office.stopped()) office.resumeAll(); if (cur) office.resumeEmployee(cur.id); console.log('Running again.'); }
        else console.log(`No command /${cmd}. /help lists them.`);
      } else if (!cur) console.log('Choose someone first: /to <who>.');
      else {
        cur = office.store.employee(cur.id) ?? cur;
        if (cur.status === 'archived') console.log(`${cur.name} is in the archive. "/to" someone else, or restore them.`);
        else { const m = office.send(cur.id, line); if (m.note) console.log(`(${m.note})`); }
      }
    } catch (err) {
      console.log(String(err instanceof Error ? err.message : err));
    }
    prompt();
  }
  rl.close();
  console.log('\nClosing. Turns still running are cut; their mail stays queued.');
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === 'help' || cmd === '--help') { console.log(HELP); return; }

  // Whatever is wrong with how the command was typed is said before the office is opened. A mistyped command then
  // makes no data folder, and a refused one has changed nothing.
  if (!Object.hasOwn(WORDS, cmd)) { console.error(`There is no command "${cmd}". "office help" lists them all.`); process.exitCode = 2; return; }
  const { pos, flags, flag, dashed } = parse(cmd, rest);
  if (cmd === 'project' && pos[0] !== 'add') { console.error('Say what to do with a project: office project add <name> <folder>'); process.exitCode = 2; return; }
  checkWords(cmd, pos, dashed);
  const owner = cmd === 'run' || cmd === 'talk';
  const office = new Engine({ home: officeHome(), role: owner ? 'owner' : 'client', adapters: { claude: new ClaudeAdapter(), codex: new CodexAdapter() }, program: programFolders() });

  try {
    if (cmd === 'selftest') {
      console.log('Checking both programs with one small call each...');
      const r = await office.selfTest();
      for (const [v, t] of Object.entries(r)) console.log(`  ${v.padEnd(7)} ${t.ok ? 'OK    ' : 'FAILED'}  ${t.version ?? 'not found'}  ${t.detail}`
        + (t.plan?.utilization != null ? `  (plan used: ${Math.round(t.plan.utilization * 100)}%)` : ''));
      process.exitCode = Object.values(r).every((t) => t.ok) ? 0 : 1;

    } else if (cmd === 'project' && pos[0] === 'add') {
      if (!pos[1] || !pos[2]) throw new Error('Say the name and the folder: office project add <name> <folder>');
      const p = office.createProject({ name: pos[1], folder: resolve(pos[2]), extraFolders: (flags.share ?? []).map((d) => resolve(d)), brief: flag('brief') ?? '', dailyCallBudget: limit(flag('budget')) });
      console.log(`Project ${p.name} created. Work folder: ${p.folder}${p.extraFolders.length ? `; shared: ${p.extraFolders.join(', ')}` : ''}`);
      console.log(`It has nobody yet. Give it a manager: office hire "${p.name}" <name> --vendor claude --as manager`);

    } else if (cmd === 'categories') {
      printCategories(office);

    } else if (cmd === 'category') {
      const [what, ...words] = pos;
      const named = (name: string | undefined) => {
        const c = office.categories().find((x) => sameName(x.name, name ?? ''));
        if (!c) throw new Error(`No category called "${name}". "office categories" lists them.`);
        return c;
      };
      const takes = (n: number, how: string) => { if (words.length !== n) throw new Error(`Say it like this: office category ${how}`); };
      const stayed = (list: Array<{ name: string }>) => (list.length ? ` ${list.map((x) => x.name).join(', ')} ${list.length === 1 ? 'keeps its' : 'keep their'} own work in a folder that overlaps those notes, and ${list.length === 1 ? 'goes' : 'go'} on working there.` : '');
      const reads = (gains: string[], loses: string[]) => (gains.length ? ` Its employees now read ${gains.join(', ')}.` : '') + (loses.length ? ` They are no longer given ${loses.join(', ')}.` : '');
      if (what === 'add') {
        takes(1, 'add <name> [--purpose "..."] [--persona "..."]');
        const c = office.addCategory({ name: words[0], purpose: flag('purpose'), persona: flag('persona') });
        console.log(`Category ${c.name} added${c.position === 0 ? ', and it is home' : ''}. Put a project in it: office category move <project> ${asTyped(c.name)}`);
      } else if (what === 'set') {
        takes(1, 'set <name> [--name ..] [--purpose ..] [--persona ..]');
        if (flag('name') === undefined && flag('purpose') === undefined && flag('persona') === undefined) throw new Error('Say what to change: --name, --purpose or --persona.');
        const c = office.updateCategory(named(words[0]).id, { name: flag('name'), purpose: flag('purpose'), persona: flag('persona') });
        console.log(`${c.name}: ${c.purpose || 'no purpose written'}. ${c.persona ? `Persona: ${clip(c.persona, 300)}` : 'No persona written.'}`);
      } else if (what === 'order') {
        if (!words.length) throw new Error('Name every category once, in the order you want: office category order <name> <name> ...');
        const all = office.orderCategories(words.map((w) => named(w).id));
        console.log(`The order is now: ${all.map((c) => c.name).join(', ')}. ${all[0].name} is home.`);
      } else if (what === 'move') {
        takes(2, 'move <project> <category|none>');
        const p = projectNamed(office, words[0]);
        const to = words[1].toLowerCase() === 'none' ? null : named(words[1]);
        const plan = office.movePlan(p.id, to?.id ?? null);
        office.moveProject(p.id, to?.id ?? null);
        console.log(`${p.name} is ${to ? `in ${to.name}` : 'in no category'} now.${reads(plan.gains, plan.loses)}`);
      } else if (what === 'vault') {
        takes(2, 'vault <name> <folder|none>');
        const c = named(words[0]);
        const folder = words[1].toLowerCase() === 'none' ? null : resolve(words[1]);
        const plan = office.categoryVaultPlan(c.id, folder);
        const r = office.setCategoryVault(c.id, folder);
        const also = [...new Set(plan.sheds.flatMap((x) => x.folders))];
        console.log((r.folder ? `${c.name} has its own notes folder: ${r.folder}. ${r.projects.length ? `${r.projects.join(', ')} read it in the office vault's place.` : 'The projects you put there will read it.'} No other project is given it.`
          : `${c.name} has no notes folder of its own any more.${r.projects.length ? ` ${r.projects.join(', ')} read the office vault again.` : ''}`)
          + (also.length ? ` Its projects also stop sharing what overlaps the old notes: ${also.join(', ')}.` : '')
          + (plan.strips.length ? ` ${plan.strips.map((x) => x.name).join(', ')} (concluded, outside ${c.name}) no longer shares a folder that overlaps it.` : '')
          + stayed(plan.stays));
      } else if (what === 'remove') {
        takes(1, 'remove <name>');
        const c = named(words[0]);
        const plan = office.removePlan(c.id);
        const r = office.removeCategory(c.id);
        console.log(`Category ${r.name} removed.${r.projects.length ? ` ${r.projects.join(', ')} ${r.projects.length === 1 ? 'sits' : 'sit'} in no category now.` : ''}${reads(plan.gains, plan.loses)}${stayed(plan.stays)}`);
      } else if (what === 'template') {
        takes(1, 'template magi');
        const made = office.applyCategoryTemplate(words[0]);
        console.log(`Made ${made.map((c) => `${c.name} (${c.purpose})`).join(', ')}. ${made[0].name} is home. Put projects in them: office category move <project> <category>`);
      } else throw new Error('Say what to do with a category: add, set, order, move, vault, remove or template. "office help" shows each.');

    } else if (cmd === 'share' || cmd === 'unshare') {
      if (!pos[0] || !pos[1]) throw new Error(`Say which project and which folder: office ${cmd} <project> <folder>`);
      const p = office.shareFolder(projectNamed(office, pos[0]).id, resolve(pos[1]), cmd === 'share');
      console.log(cmd === 'share' ? `${p.name} may now read ${p.extraFolders.at(-1)}. Employees with the vault right may also write there.`
        : `${p.name} no longer shares that folder.${p.extraFolders.length ? ` It still shares: ${p.extraFolders.join(', ')}` : ''}`);

    } else if (cmd === 'conclude' || cmd === 'reopen') {
      if (!pos[0]) throw new Error(`Say which project: office ${cmd} <project>`);
      const p = projectNamed(office, pos[0]);
      if (cmd === 'reopen') {
        if (p.status !== 'concluded') throw new Error(`${p.name} is open already.`);
        office.reopenProject(p.id);
        const lead = office.store.employees(p.id).find((e) => e.tier === 'manager' && e.status !== 'archived');
        console.log(`${p.name} is open again${lead ? `, and ${lead.name} is back to run it` : `. It has no manager: office hire "${p.name}" <name> --vendor claude --as manager`}. "office archive" lists who else can be brought back.`);
      } else {
        const staff = office.store.employees(p.id).filter((e) => e.status !== 'archived').length;
        office.concludeProject(p.id);
        console.log(`${p.name} has concluded. ${many(staff, 'employee')} moved to the archive with their chats. Open it again with: office reopen "${p.name}"`);
      }

    } else if (cmd === 'hire') {
      if (!pos[0] || !pos[1]) throw new Error('Say the project and the new name: office hire <project> <name> --vendor claude|codex');
      const project = projectNamed(office, pos[0]);
      const tier = (flag('tier') ?? (flag('as') === 'orchestrator' ? 'orchestrator' : flag('as') === 'manager' ? 'manager' : 'worker')) as Tier;
      if (!TIERS.includes(tier)) throw new Error('A tier is orchestrator, manager or worker.');
      const tpl = flag('as') ? own(TEMPLATES, flag('as')!) : tier !== 'worker' ? TEMPLATES[tier] : undefined;
      if (flag('as') && !tpl) throw new Error(`No template "${flag('as')}". There are: ${Object.keys(TEMPLATES).join(', ')}.`);
      const vendor = flag('vendor') as Vendor;
      if (vendor !== 'claude' && vendor !== 'codex') throw new Error('Say --vendor claude or --vendor codex.');
      // Nothing said: the template's own level if it has one (a critic only reads), else the office's default.
      const permission = (flag('permission') as Permission | undefined) ?? tpl?.permission;
      if (permission !== undefined && !PERMISSIONS.includes(permission)) throw new Error(NOT_A_PERMISSION);
      checkLevel(vendor, flag('permission') as Permission | undefined);
      checkModel(vendor, flag('model'));
      checkEffort(flag('effort'));
      if (flag('profile') !== undefined && flag('profile') !== 'lean' && flag('profile') !== 'full') throw new Error('Say --profile lean or --profile full.');
      if (flag('vault-write') !== undefined && flag('vault-write') !== 'true' && flag('vault-write') !== 'on') throw new Error('--vault-write takes no value here: leave it out for no.');
      const officeCode = flag('office-code') ? onOff('office-code', flag('office-code')!) : false;
      const common = {
        name: pos[1], vendor, description: [flag('job') ?? tpl?.description, flag('focus')].filter(Boolean).join(' ') || undefined, permission,
        model: flag('model') ?? (vendor === 'claude' ? tpl?.model : undefined), effort: flag('effort'),
        profile: flag('profile') as Profile | undefined, vaultWrite: flag('vault-write') ? true : tpl?.vaultWrite, dailyCallBudget: limit(flag('budget')),
        officeCode,
      };
      let e: Employee;
      if (flag('replaces')) {
        const old = office.find(project.name, flag('replaces')!);
        e = office.replaceEmployee(old.id, { ...common, title: flag('title') ?? (flag('as') ? tpl?.title : undefined) });
        console.log(`${old.name} is in the archive; ${e.name} has taken the desk.`);
      } else {
        // A worker joins under the project's manager unless told otherwise.
        const boss = flag('manager');
        const managerId = boss === 'owner' ? null : boss ? office.find(project.name, boss).id
          : tier === 'worker' ? office.store.employees(project.id).find((x) => x.tier === 'manager')?.id ?? null : undefined;
        e = office.addEmployee({ ...common, projectId: project.id, tier, managerId, title: flag('title') ?? tpl?.title ?? 'Employee' });
      }
      console.log(`${e.name} hired as ${e.title}${e.tier === 'worker' ? '' : ` (${e.tier})`} (${e.vendor} ${e.model}${e.effort ? `, ${e.effort} effort` : ''}; ${e.permission}); reports to ${e.managerId ? office.nameOf(e.managerId) : 'you'}.`);

    } else if (cmd === 'set') {
      const e = who(office, pos[0]);
      const patch: Parameters<Engine['updateEmployee']>[1] = {};
      if (flag('title')) patch.title = flag('title');
      if (flag('job')) patch.description = flag('job');
      if (flag('model')) { checkModel(e.vendor, flag('model')); patch.model = flag('model'); }
      if (flag('effort')) { checkEffort(flag('effort')); patch.effort = flag('effort') === 'default' ? '' : flag('effort'); }
      if (flag('permission')) {
        if (!PERMISSIONS.includes(flag('permission') as Permission)) throw new Error(NOT_A_PERMISSION);
        checkLevel(e.vendor, flag('permission') as Permission);
        patch.permission = flag('permission') as Permission;
      }
      if (flag('vault-write')) patch.vaultWrite = onOff('vault-write', flag('vault-write')!);
      if (flag('budget')) patch.dailyCallBudget = limit(flag('budget'));
      if (flag('forget-allowed')) patch.allow = [];
      if (flag('office-code')) patch.officeCode = onOff('office-code', flag('office-code')!);
      // Resting and keeping are the tidy-up's two marks; they are set on their own, with or without other changes.
      // Every value is read before anything is changed, and the changes are one step: all of them, or none.
      const keep = flag('keep') ? onOff('keep', flag('keep')!) : undefined;
      const asleep = flag('asleep') ? onOff('asleep', flag('asleep')!) : undefined;
      if (!Object.keys(patch).length && keep === undefined && asleep === undefined) throw new Error('Nothing to change. See "office help".');
      const rest: string[] = [];
      const now = office.store.tx(() => {
        if (keep !== undefined) rest.push(office.keepEmployee(e.id, keep).keep ? 'kept: no tidy-up lets this chat go' : 'no longer marked to keep');
        if (asleep !== undefined) rest.push(office.restEmployee(e.id, asleep).asleepAt !== null ? 'asleep: out of the way until it gets mail' : 'awake');
        return Object.keys(patch).length ? office.updateEmployee(e.id, patch) : null;
      });
      if (rest.length) console.log(`${e.name}: ${rest.join('; ')}.`);
      if (now) {
        console.log(`${now.name}: ${now.title} (${now.vendor} ${now.model}${now.effort ? `/${now.effort}` : ''}; ${now.permission}${now.vaultWrite && now.permission !== 'read_only' ? '; may edit shared folders' : ''}${now.officeCode ? "; MAY CHANGE THE OFFICE'S OWN PROGRAM" : ''}). `
          + 'A model or job change applies from the next turn; the job text only reaches a conversation that has not started yet.');
      }

    } else if (cmd === 'rename') {
      const e = who(office, pos[0]);
      if (!pos[1]) throw new Error('Say the new name: office rename <who> <new name>.');
      const now = office.renameEmployee(e.id, pos[1]);
      console.log(`${e.name} is now ${now.name}. Their chat and conversation stay as they are; they and the people around them have been told.`);

    } else if (cmd === 'pack') {
      const e = pos[0]?.startsWith('emp_') ? office.store.employee(pos[0]) : who(office, pos[0]);
      if (!e) throw new Error(`Nobody in the office or the archive has the id ${pos[0]}.`);
      const stamp = new Date().toISOString().slice(0, 10);
      const dest = pos[1] ? (isAbsolute(pos[1]) ? pos[1] : resolve(pos[1])) : join(process.cwd(), `${e.name} ${stamp}${PACK_EXT}`);
      const r = await packChat(office, e.id, dest);
      console.log(`${e.name}'s chat is packed: ${r.file} (${size(r.bytes)}, ${r.turns} turn${r.turns === 1 ? '' : 's'}${r.lost ? '; what was said only' : r.record ? '' : '; no conversation to carry yet'}).`);
      if (r.lost) console.log(`The program's own record of this conversation is not on this machine any more, so the file holds what was said, not what ${e.name} remembers.`);
      console.log('It holds the whole conversation. Keep it as you would keep the chat itself. Nothing here was changed.');

    } else if (cmd === 'unpack') {
      if (!pos[0]) throw new Error('Say which file: office unpack <file> <project> [name].');
      const file = isAbsolute(pos[0]) ? pos[0] : resolve(pos[0]);
      if (!pos[1]) {
        const d = await describePack(file);
        console.log(`${d.employee.name} (${clip(d.employee.title, 60)}; ${d.employee.vendor} ${d.employee.model || 'default model'}), from the project ${d.project || 'unknown'}.`);
        console.log(`Packed ${day(d.packedAt)}: ${d.turns} turn${d.turns === 1 ? '' : 's'}, ${d.mail} message${d.mail === 1 ? '' : 's'}${d.record ? `, conversation record ${size(d.record.bytes)}` : ', no conversation record'}.`);
        // The folder's name comes from the file and is printed to be copied into a shell, so it is quoted in the one way
        // a shell reads nothing into: single quotes, with any single quote inside written out.
        const quoted = d.folder ? `'${d.folder.split("'").join(`'${BS}''`)}'` : '';
        if (d.folder) console.log(`It worked in ${d.folder}\nThat folder is used only if you say so by typing it: --keep-folder ${quoted}\nOtherwise the project's own.`);
        console.log('Bring it in: office unpack <file> <project> [name]. Only a file you packed yourself or trust.');
      } else {
        const project = projectNamed(office, pos[1]);
        // The yes to a folder is the folder itself, typed by the owner. The file is never asked what to agree to.
        const keepFolder = flag('keep-folder') ?? null;
        if (keepFolder === 'true') throw new Error('Say which folder: --keep-folder <folder>, typed as "office unpack <file>" prints it. Leave the option out to work in the project\'s own folder.');
        const e = await unpackChat(office, file, { projectId: project.id, name: pos[2], keepFolder });
        console.log(`${e.name} has joined ${project.name} (${e.vendor} ${e.model}; ${e.permission}), reporting to ${e.managerId ? office.nameOf(e.managerId) : 'you'}.`);
        console.log('They remember the packed conversation and carry on from it when you first write to them.');
        console.log(`${e.permission === 'read_only' ? 'They can read but change nothing: Codex cannot ask before a step.' : 'They ask before commands.'} To change that: office set ${e.name} --permission bypass`);
      }

    } else if (cmd === 'move') {
      const e = who(office, pos[0]);
      if (!pos[1]) throw new Error('Say who they report to: office move <who> <manager|owner>');
      const boss = pos[1] === 'owner' ? null : office.find(office.store.project(e.projectId)!.name, pos[1]).id;
      office.reparent(e.id, boss);
      console.log(`${e.name} now reports to ${boss ? office.nameOf(boss) : 'you'}.`);

    } else if (cmd === 'archive' && !pos[0]) {
      printArchive(office);

    } else if (cmd === 'fire' || cmd === 'archive') {
      const e = who(office, pos[0]);
      office.archive(e.id);
      console.log(`${e.name} has left; the chat is in the archive as ${e.id}. Their reports moved up one level. "office restore ${e.id}" brings them back.`);

    } else if (cmd === 'restore') {
      if (!pos[0]) throw new Error('Say who: office restore <archive id>. "office archive" lists them.');
      const was = office.store.employee(pos[0])?.name;
      if (!was) throw new Error(`Nobody in the archive has the id ${pos[0]}. "office archive" lists them.`);
      const e = office.restore(pos[0]);
      if (e.name !== was) console.log(`The name ${was} was taken meanwhile, so they are ${e.name} now. "office rename ${e.name} <new name>" changes it.`);
      console.log(`${e.name} is back in ${office.store.project(e.projectId)?.name}, reporting to ${e.managerId ? office.nameOf(e.managerId) : 'you'}, with the conversation they had.`);

    } else if (cmd === 'sessions') {
      const days = flag('days') ? Number(flag('days')) : 14;
      // The office's own sessions (its employees' conversations, and the copies it made) are not chats to carry over.
      const own = new Set(office.store.rows<Employee>('SELECT * FROM employees WHERE session_id IS NOT NULL').map((e) => e.sessionId));
      const list = listClaudeSessions({ sinceMs: Date.now() - days * 86_400_000 }).filter((s) => flag('all') || (!s.fromOffice && !own.has(s.id)));
      const inOffice = new Map(office.store.employees().filter((e) => e.forkFrom).map((e) => [e.forkFrom!, e.name]));
      if (!list.length) console.log(`No Claude Code conversations in the last ${days} days.`);
      for (const s of list) {
        console.log(`${s.id.slice(0, 8)}  ${day(s.lastActive).padEnd(15)} ${size(s.bytes).padStart(7)}  ${clip(s.title, 70)}${inOffice.has(s.id) ? `   [in the office as ${inOffice.get(s.id)}]` : ''}`);
        console.log(`          ${s.model ?? 'model unknown'}   ${s.cwd ?? 'folder unknown'}`);
      }
      if (list.length) console.log(`\n${list.length} conversation${list.length === 1 ? '' : 's'} from the last ${days} days. Carry one over: office import <id> <project> <name>`);

    } else if (cmd === 'import') {
      const s = findClaudeSession(pos[0] ?? '');
      const project = projectNamed(office, pos[1]);
      const boss = flag('manager');
      const managerId = boss === 'owner' ? null : boss ? office.find(project.name, boss).id : office.store.employees(project.id).find((x) => x.tier === 'manager')?.id ?? null;
      checkModel('claude', flag('model'));
      const e = importClaudeSession(office, s, { projectId: project.id, name: pos[2], title: flag('title'), managerId, model: flag('model') });
      console.log(`"${clip(s.title, 80)}" is now ${project.name}/${e.name} (${e.model}), reporting to ${managerId ? office.nameOf(managerId) : 'you'}.`);
      console.log('It continues as a copy: the chat in Claude Code stays as it is. The copy is taken when you first write to it here.');

    } else if (cmd === 'status') {
      printStatus(office);

    } else if (cmd === 'send') {
      const e = who(office, pos[0]);
      if (!pos[1]) throw new Error('What should the message say?');
      const m = office.send(e.id, pos[1], { files: flags.file ?? [] });
      console.log(office.runningElsewhere() ? `Sent to ${e.name}${m.note ? ` (${m.note})` : ''}. The open office is running it now.`
        : `Queued for ${e.name}${m.note ? ` (${m.note})` : ''}. It runs when the window, "office talk" or "office run" is open.`);

    } else if (cmd === 'talk') {
      await talk(office, pos[0] ? who(office, pos[0]) : null);

    } else if (cmd === 'run') {
      office.on('event', (ev: OfficeEvent) => printEvent(office, ev));
      // Every signal that ends this program closes the office first, or the vendor programs it started would run on
      // with no one to hear them: Ctrl-C, a plain "kill", and the terminal window being closed.
      for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]] as const) {
        process.on(sig, () => {
          try { console.log('\nClosing. Turns still running are cut; their mail stays queued.'); } catch { /* the terminal is gone */ }
          office.close();
          process.exit(code);
        });
      }
      if (flag('watch')) { office.loop(); console.log('The office is open. Ctrl-C closes it.'); await new Promise(() => {}); }
      await office.idle(Number(flag('minutes') ?? 60) * 60_000);
      const s = office.status();
      console.log(`Quiet now.${s.guards.length ? ` ${s.guards.length} thing(s) wait for you: "office guards".` : ''}${s.stopped ? ' The office is STOPPED.' : ''}`);

    } else if (cmd === 'chat') {
      const e = pos[0]?.startsWith('emp_') ? office.store.employee(pos[0]) : who(office, pos[0]);
      if (!e) throw new Error(`Nobody in the office or the archive has the id ${pos[0]}.`);
      printChat(office, e);
      office.markRead(e.id);

    } else if (cmd === 'guards') {
      printGuards(office);

    } else if (cmd === 'show') {
      const a = office.store.approval(pos[0] ?? '');
      if (!a) throw new Error(pos[0] ? `There is no request ${pos[0]}. "office guards" lists what is waiting.` : 'Say which request: office show <id>.');
      for (const l of approvalLines(office, a, 'office show', Infinity).lines) console.log(l);
      console.log(`  (end of [${a.id}]; ${a.state === 'open' ? `waiting: office allow ${a.id} --read   |   office deny ${a.id} "why"` : a.state})`);

    } else if (cmd === 'allow' || cmd === 'end' || cmd === 'deny') {
      if (!pos[0]) throw new Error(`Say which: office ${cmd} <id>. "office guards" lists what is waiting, with each id.`);
      answer(office, pos[0], cmd, { always: !!flag('always'), read: !!flag('read'), note: cmd === 'deny' ? pos[1] : undefined });

    } else if (cmd === 'verdict') {
      const state = pos[1] === 'approved' ? 'approved' : pos[1] === 'rejected' ? 'rejected' : pos[1] === 'notes' ? 'approved_with_notes' : null;
      if (!state) throw new Error('Say approved, notes or rejected.');
      if (!pos[0] || !office.store.review(pos[0])) throw new Error(pos[0] ? `There is no review ${pos[0]}. "office guards" lists what is waiting.` : 'Say which review: office verdict <review> approved|notes|rejected');
      const r = office.verdict(pos[0], state, pos[2] ?? '');
      console.log(`Verdict sent to ${office.nameOf(r.requesterId)}.`);

    } else if (cmd === 'stop') {
      if (pos[0]) { const e = who(office, pos[0]); office.stopEmployee(e.id); console.log(`${e.name} is stopped. Its mail stays queued.`); }
      else { office.stopAll(); console.log('Everything is stopped. Mail stays queued. "office resume" lifts it.'); }

    } else if (cmd === 'resume') {
      if (pos[0]) { const e = who(office, pos[0]); office.resumeEmployee(e.id); console.log(`${e.name} may work again.`); }
      else { office.resumeAll(); console.log('The office may run again.'); }

    } else {
      // Not reached while every command in WORDS has a branch above. One added there without a branch still says so.
      console.error(`There is no command "${cmd}". "office help" lists them all.`);
      process.exitCode = 2;
    }
  } finally {
    office.close();
  }
}

main().catch((err) => { console.error(String(err instanceof Error ? err.message : err)); process.exit(1); });
