#!/usr/bin/env node
// The office from a terminal. There is no window yet, so this is the whole front end:
// set up the company, talk to employees, watch a run, answer what waits for you, look through the archive.
//
//   "office talk" and "office run" are the processes that run turns (one at a time per data folder).
//   Every other command only reads or queues, and can be used while one of those is open.
import { createInterface } from 'node:readline';
import { ClaudeAdapter } from './adapters/claude.ts';
import { CodexAdapter } from './adapters/codex.ts';
import { officeHome } from './config.ts';
import { Engine, approvalSummary } from './engine.ts';
import type { OfficeEvent } from './engine.ts';
import { findClaudeSession, importClaudeSession, listClaudeSessions } from './importer.ts';
import { TEMPLATES } from './templates.ts';
import type { Approval, Employee, Permission, Profile, Tier, Vendor } from './types.ts';

const HELP = `Agent Office

Talking
  office talk [<who>]                           live chat: runs turns, shows answers, asks for your yes or no
  office send <who> "message" [--file <path>]...  queue a message (runs when talk or run is open)
  office run [--watch]                          run turns until everything is quiet (or forever)
  office chat <who | archive id>                read one employee's whole chat
  office status                                 the company: teams, who is busy, what waits for you

Waiting for you
  office guards                                 everything that waits for a decision
  office allow <id> [--always]                  yes (for a permission request, --always remembers the tool)
  office deny <id> ["why"]  |  office end <id>  no to a permission request  |  stop a held task
  office verdict <review> approved|notes|rejected ["comment"]
  office stop [<who>]  |  office resume [<who>]  cut running turns (all, or one)  |  let them run again

The company
  office project add <name> <folder> [--share <folder>]... [--brief "..."] [--budget N]
  office hire <project> <name> --vendor claude|codex [--tier orchestrator|manager|worker]
              [--as orchestrator|manager|lead|writer|builder|critic|researcher] [--title "..."]
              [--job "..." (replaces the ready-made job)] [--focus "..." (added to it)]
              [--manager <name>|owner] [--model M] [--effort E] [--permission read_only|edit|edit_run]
              [--profile lean|full] [--vault-write] [--budget N] [--replaces <name>]
  office set <who> [--title ..] [--job ..] [--model ..] [--effort ..] [--permission ..] [--vault-write on|off] [--budget N]
  office move <who> <manager|owner>             change who a worker reports to
  office archive <who>                          let a worker go; its chat moves to the archive
  office archive                                the archive: everyone who left, and concluded projects
  office restore <archive id>                   bring someone back with the conversation they had
  office conclude <project>                     the project is over: its manager and staff move to the archive

Carrying chats over from Claude Code
  office sessions [--days N] [--all]            conversations on this machine, newest first
  office import <session id> <project> <name> [--title "..."] [--manager <name>|owner] [--model M]

  office selftest                               one small real call to Claude and to Codex

<who> is project/name, or just the name when only one employee has it.
Tiers: the orchestrator stays for good, a manager until its project concludes, workers come and go.
Data folder: ${officeHome()}`;

function parse(argv: string[]) {
  const pos: string[] = [];
  const flags: Record<string, string[]> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) (flags[key] ??= []).push('true');
    else { (flags[key] ??= []).push(next); i++; }
  }
  return { pos, flags, flag: (k: string) => flags[k]?.[0] };
}

const time = (t: number | null) => (t ? new Date(t).toTimeString().slice(0, 8) : '--:--:--');
const day = (t: number | null) => (t ? new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'never');
const clip = (s: string, n = 160) => { const one = s.replace(/\s+/g, ' ').trim(); return one.length > n ? one.slice(0, n - 1) + '…' : one; };
const size = (b: number) => (b > 1e6 ? `${(b / 1e6).toFixed(0)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
const TIERS: Tier[] = ['orchestrator', 'manager', 'worker'];
const PERMISSIONS: Permission[] = ['read_only', 'edit', 'edit_run'];

/** "project/name", or a bare name when only one current employee has it. */
function who(office: Engine, ref: string | undefined): Employee {
  if (!ref) throw new Error('Say who: project/name.');
  if (ref.includes('/')) { const [project, name] = ref.split('/'); return office.find(project, name); }
  const hits = office.store.active().filter((e) => e.name.toLowerCase() === ref.toLowerCase());
  if (hits.length === 1) return hits[0];
  throw new Error(hits.length ? `${hits.length} employees are called ${ref}. Write it as project/name.` : `Nobody here is called "${ref}". "office status" lists everyone.`);
}

function projectNamed(office: Engine, name: string | undefined) {
  const p = office.store.projects().find((x) => x.name.toLowerCase() === (name ?? '').toLowerCase());
  if (!p) throw new Error(`No project called "${name}".`);
  return p;
}

function printApproval(office: Engine, a: Approval) {
  console.log(`  [${a.id}] ${office.nameOf(a.employeeId)} asks to use ${clip(approvalSummary(a), 400)}`);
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
    if (a.state === 'open') console.log(`${t}  NEEDS YOUR YES OR NO\n  [${a.id}] ${office.nameOf(a.employeeId)} asks to use ${clip(approvalSummary(a), 400)}`);
    else console.log(`${t}  [${a.id}] ${a.state === 'allowed' ? 'allowed' : a.state === 'denied' ? 'refused' : `not answered (${a.note ?? 'expired'})`}`);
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
    console.log(`${v.vendor.padEnd(7)} ${v.state.padEnd(10)} ${v.callsToday} turns today`
      + (v.planUse != null ? `, plan used ${Math.round(v.planUse * 100)}%` : '') + (v.state === 'limited' && v.until ? `, back at ${time(v.until)}` : '')
      + (v.detail && v.state !== 'ok' ? `  ${clip(v.detail, 100)}` : ''));
  }
  for (const p of s.projects) {
    if (p.status === 'concluded') continue;
    console.log(`\n${p.name}  (${p.folder})`);
    const here = new Set(p.employees.map((e) => e.id));
    const kids = (boss: string | null, depth: number) => {
      for (const e of p.employees.filter((x) => (boss ? x.managerId === boss : !x.managerId || !here.has(x.managerId)))) {
        const mark = e.tier === 'orchestrator' ? 'ORCHESTRATOR ' : e.tier === 'manager' ? 'MANAGER ' : '';
        const state = e.forkFrom && !e.sessionId && e.status === 'idle' ? 'not opened' : e.status;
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
    for (const p of page.projects) console.log(`  ${p.name}  concluded ${day(p.concludedAt)}  (${p.folder})   reopen by restoring its manager`);
  }
}

function printGuards(office: Engine) {
  const s = office.status();
  if (!s.guards.length && !s.reviewsForOwner.length && !s.approvals.length) console.log('Nothing is waiting for you.');
  for (const a of s.approvals) { printApproval(office, a); console.log(`    office allow ${a.id}   |   office deny ${a.id} "why"`); }
  for (const g of s.guards) console.log(`[${g.id}] ${g.kind}: ${g.detail}\n    office allow ${g.id}   |   office end ${g.id}`);
  for (const r of s.reviewsForOwner) console.log(`[${r.id}] review: ${r.title} (from ${office.nameOf(r.requesterId)})${r.files.length ? `\n    ${r.files.join('\n    ')}` : ''}\n    office verdict ${r.id} approved|notes|rejected "comment"`);
}

function answer(office: Engine, id: string, action: 'allow' | 'deny' | 'end', opts: { always?: boolean; note?: string } = {}) {
  if (id.startsWith('apr_')) {
    const a = office.decide(id, action === 'allow' ? 'allow' : 'deny', opts);
    console.log(a.state === 'allowed' ? `Allowed${opts.always ? `, and ${office.nameOf(a.employeeId)} may use ${a.tool} from now on without asking` : ''}.`
      : a.state === 'denied' ? 'Refused.' : `Too late: that request was ${a.state === 'expired' ? 'no longer waiting' : a.state}.`);
  } else {
    const g = office.resolveGuard(id, action === 'allow' ? 'allow' : 'stop');
    console.log(g.state === 'resolved' ? `Done: ${action === 'allow' ? 'allowed to continue' : 'stopped there'}.` : 'Still open: part of it is still on hold.');
  }
}

const TALK_HELP = `  Type a message and press Enter to send it to the employee named in the prompt.
  y / n / a        answer the oldest permission request: yes, no, or yes and always allow that tool
  /to <who>        talk to someone else        /status    the company
  /chat            this employee's chat so far   /guards    what waits for you
  /allow <id>  /deny <id> [why]  /end <id>       answer a specific request or hold
  /stop            cut this employee's turn      /resume    let it run again
  /archive         the archive page             /quit      close the office`;

async function talk(office: Engine, first: Employee | null) {
  let cur = first;
  const waiting: string[] = [];   // open permission requests, oldest first
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const prompt = () => { rl.setPrompt(cur ? `you -> ${cur.name}> ` : 'nobody chosen> '); rl.prompt(true); };
  office.on('event', (ev: OfficeEvent) => {
    if (ev.type === 'approval') {
      const a = ev.approval as Approval;
      if (a.state === 'open') waiting.push(a.id); else { const i = waiting.indexOf(a.id); if (i >= 0) waiting.splice(i, 1); }
    }
    const lines = eventLines(office, ev, cur?.id ?? '');
    if (ev.type === 'approval' && (ev.approval as Approval).state === 'open') lines.push('  y = yes   n = no   a = yes, and always allow this tool');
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
      else if (waiting.length && ['y', 'yes', 'n', 'no', 'a', 'always'].includes(low)) {
        answer(office, waiting[0], low.startsWith('n') ? 'deny' : 'allow', { always: low.startsWith('a') });
      } else if (line.startsWith('/')) {
        const [cmd, ...args] = line.slice(1).split(/\s+/);
        if (cmd === 'quit' || cmd === 'exit') break;
        else if (cmd === 'help') console.log(TALK_HELP);
        else if (cmd === 'to') { cur = who(office, args[0]); console.log(`Now talking to ${cur.name} (${clip(cur.title, 60)}).${cur.forkFrom && !cur.sessionId ? ' Its first turn reloads the whole carried-over conversation.' : ''}`); }
        else if (cmd === 'status') printStatus(office);
        else if (cmd === 'guards') printGuards(office);
        else if (cmd === 'archive') printArchive(office);
        else if (cmd === 'chat') { if (cur) { printChat(office, cur); office.markRead(cur.id); } }
        else if (cmd === 'allow' || cmd === 'deny' || cmd === 'end') answer(office, args[0] ?? '', cmd, { always: args.includes('always') || args.includes('--always'), note: cmd === 'deny' ? args.slice(1).join(' ') : undefined });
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
  const { pos, flags, flag } = parse(rest);
  if (!cmd || cmd === 'help' || cmd === '--help') { console.log(HELP); return; }

  const owner = cmd === 'run' || cmd === 'talk';
  const office = new Engine({ home: officeHome(), role: owner ? 'owner' : 'client', adapters: { claude: new ClaudeAdapter(), codex: new CodexAdapter() } });

  try {
    if (cmd === 'selftest') {
      console.log('Checking both programs with one small call each...');
      const r = await office.selfTest();
      for (const [v, t] of Object.entries(r)) console.log(`  ${v.padEnd(7)} ${t.ok ? 'OK    ' : 'FAILED'}  ${t.version ?? 'not found'}  ${t.detail}`
        + (t.plan?.utilization != null ? `  (plan used: ${Math.round(t.plan.utilization * 100)}%)` : ''));
      process.exitCode = Object.values(r).every((t) => t.ok) ? 0 : 1;

    } else if (cmd === 'project' && pos[0] === 'add') {
      const p = office.createProject({ name: pos[1], folder: pos[2], extraFolders: flags.share ?? [], brief: flag('brief') ?? '', dailyCallBudget: Number(flag('budget') ?? 0) });
      console.log(`Project ${p.name} created. Work folder: ${p.folder}${p.extraFolders.length ? `; shared: ${p.extraFolders.join(', ')}` : ''}`);

    } else if (cmd === 'conclude') {
      const p = projectNamed(office, pos[0]);
      const staff = office.store.employees(p.id).length;
      office.concludeProject(p.id);
      console.log(`${p.name} has concluded. ${staff} employee${staff === 1 ? '' : 's'} moved to the archive with their chats. Restoring its manager reopens it.`);

    } else if (cmd === 'hire') {
      const project = projectNamed(office, pos[0]);
      const tier = (flag('tier') ?? (flag('as') === 'orchestrator' ? 'orchestrator' : flag('as') === 'manager' ? 'manager' : 'worker')) as Tier;
      if (!TIERS.includes(tier)) throw new Error('A tier is orchestrator, manager or worker.');
      const tpl = flag('as') ? TEMPLATES[flag('as')!] : tier !== 'worker' ? TEMPLATES[tier] : undefined;
      if (flag('as') && !tpl) throw new Error(`No template "${flag('as')}". There are: ${Object.keys(TEMPLATES).join(', ')}.`);
      const vendor = flag('vendor') as Vendor;
      if (vendor !== 'claude' && vendor !== 'codex') throw new Error('Say --vendor claude or --vendor codex.');
      const permission = (flag('permission') as Permission | undefined) ?? tpl?.permission ?? 'edit';
      if (!PERMISSIONS.includes(permission)) throw new Error('A permission is read_only, edit or edit_run.');
      const common = {
        name: pos[1], vendor, description: [flag('job') ?? tpl?.description, flag('focus')].filter(Boolean).join(' ') || undefined, permission, model: flag('model'), effort: flag('effort'),
        profile: flag('profile') as Profile | undefined, vaultWrite: !!flag('vault-write'), dailyCallBudget: Number(flag('budget') ?? 0),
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
      if (flag('model')) patch.model = flag('model');
      if (flag('effort')) patch.effort = flag('effort') === 'default' ? '' : flag('effort');
      if (flag('permission')) { if (!PERMISSIONS.includes(flag('permission') as Permission)) throw new Error('A permission is read_only, edit or edit_run.'); patch.permission = flag('permission') as Permission; }
      if (flag('vault-write')) patch.vaultWrite = flag('vault-write') !== 'off';
      if (flag('budget')) patch.dailyCallBudget = Number(flag('budget'));
      if (flag('forget-allowed')) patch.allow = [];
      if (!Object.keys(patch).length) throw new Error('Nothing to change. See "office help".');
      const now = office.updateEmployee(e.id, patch);
      console.log(`${now.name}: ${now.title} (${now.vendor} ${now.model}${now.effort ? `/${now.effort}` : ''}; ${now.permission}${now.vaultWrite ? '; may edit shared folders' : ''}). `
        + 'A model or job change applies from the next turn; the job text only reaches a conversation that has not started yet.');

    } else if (cmd === 'move') {
      const e = who(office, pos[0]);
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
      const e = office.restore(pos[0] ?? '');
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
      const e = importClaudeSession(office, s, { projectId: project.id, name: pos[2], title: flag('title'), managerId, model: flag('model') });
      console.log(`"${clip(s.title, 80)}" is now ${project.name}/${e.name} (${e.model}), reporting to ${managerId ? office.nameOf(managerId) : 'you'}.`);
      console.log('It continues as a copy: the chat in Claude Code stays as it is. The copy is taken when you first write to it here.');

    } else if (cmd === 'status') {
      printStatus(office);

    } else if (cmd === 'send') {
      const e = who(office, pos[0]);
      if (!pos[1]) throw new Error('What should the message say?');
      const m = office.send(e.id, pos[1], { files: flags.file ?? [] });
      console.log(`Queued for ${e.name}${m.note ? ` (${m.note})` : ''}. It runs when "office talk" or "office run" is open.`);

    } else if (cmd === 'talk') {
      await talk(office, pos[0] ? who(office, pos[0]) : null);

    } else if (cmd === 'run') {
      office.on('event', (ev: OfficeEvent) => printEvent(office, ev));
      process.on('SIGINT', () => { console.log('\nClosing. Turns still running are cut; their mail stays queued.'); office.close(); process.exit(130); });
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

    } else if (cmd === 'allow' || cmd === 'end' || cmd === 'deny') {
      answer(office, pos[0] ?? '', cmd, { always: !!flag('always'), note: cmd === 'deny' ? pos[1] : undefined });

    } else if (cmd === 'verdict') {
      const state = pos[1] === 'approved' ? 'approved' : pos[1] === 'rejected' ? 'rejected' : pos[1] === 'notes' ? 'approved_with_notes' : null;
      if (!state) throw new Error('Say approved, notes or rejected.');
      const r = office.verdict(pos[0], state, pos[2] ?? '');
      console.log(`Verdict sent to ${office.nameOf(r.requesterId)}.`);

    } else if (cmd === 'stop') {
      if (pos[0]) { const e = who(office, pos[0]); office.stopEmployee(e.id); console.log(`${e.name} is stopped. Its mail stays queued.`); }
      else { office.stopAll(); console.log('Everything is stopped. Mail stays queued. "office resume" lifts it.'); }

    } else if (cmd === 'resume') {
      if (pos[0]) { const e = who(office, pos[0]); office.resumeEmployee(e.id); console.log(`${e.name} may work again.`); }
      else { office.resumeAll(); console.log('The office may run again.'); }

    } else {
      console.log(HELP);
      process.exitCode = 2;
    }
  } finally {
    office.close();
  }
}

main().catch((err) => { console.error(String(err instanceof Error ? err.message : err)); process.exit(1); });
