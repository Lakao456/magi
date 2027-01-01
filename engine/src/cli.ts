#!/usr/bin/env node
// The office from a terminal. Phase 1 has no window, so this is the whole front end:
// enough to set up a project, talk to employees, watch a run and answer the guards.
//
//   "office run" is the one process that runs turns. Every other command only reads or queues.
import { ClaudeAdapter } from './adapters/claude.ts';
import { CodexAdapter } from './adapters/codex.ts';
import { officeHome } from './config.ts';
import { Engine } from './engine.ts';
import type { OfficeEvent } from './engine.ts';
import { TEMPLATES } from './templates.ts';
import type { Permission, Vendor } from './types.ts';

const HELP = `Agent Office (engine)

  office selftest                               one small real call to Claude and to Codex
  office project add <name> <folder> [--share <folder>]... [--brief "..."] [--budget N]
  office hire <project> <name> --vendor claude|codex [--as lead|writer|builder|critic|researcher]
              [--title "..."] [--job "..."] [--manager <name>] [--model M] [--effort E]
              [--permission read_only|edit] [--vault-write] [--budget N]
  office move <project>/<name> <manager|owner>  change who someone reports to
  office fire <project>/<name>
  office status
  office send <project>/<name> "message" [--file <path>]...
  office run [--watch]                          run turns until everything is quiet (or forever)
  office chat <project>/<name>
  office guards                                 things waiting for your decision
  office allow <guard>  |  office end <guard>   let it continue  |  stop it there
  office verdict <review> approved|notes|rejected ["comment"]
  office stop [<project>/<name>]                cut running turns (all, or one employee)
  office resume [<project>/<name>]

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
const clip = (s: string, n = 160) => { const one = s.replace(/\s+/g, ' ').trim(); return one.length > n ? one.slice(0, n - 1) + '…' : one; };

function printEvent(office: Engine, ev: OfficeEvent) {
  const name = (id: unknown) => office.nameOf(String(id));
  const t = time(Date.now());
  if (ev.type === 'run.start') console.log(`${t}  ${name(ev.employeeId)} starts a turn (${ev.mail} in the mail)`);
  else if (ev.type === 'run.end') {
    const u = ev.usage as { inputTokens: number; cacheRead: number; cacheWrite: number; outputTokens: number; contextTokens: number | null } | undefined;
    const use = u ? `  [in ${u.inputTokens} + cached ${u.cacheRead} + cache-write ${u.cacheWrite}, out ${u.outputTokens}${u.contextTokens ? `, context ${u.contextTokens}` : ''}]` : '';
    console.log(`${t}  ${name(ev.employeeId)} ${ev.status === 'ok' ? 'finished' : `ended: ${ev.status} (${ev.errorKind}: ${clip(String(ev.error ?? ''), 200)})`}${use}`);
    if (ev.text) console.log(`          ${clip(String(ev.text), 400)}`);
  } else if (ev.type === 'message') {
    const m = ev.message as { fromId: string; toId: string; kind: string; state: string; body: string; passive: boolean; note: string | null };
    if (m.passive) return;
    const tag = m.state === 'held' ? ' (ON HOLD)' : m.state === 'dropped' ? ` (dropped: ${m.note})` : '';
    console.log(`${t}  ${name(m.fromId)} -> ${name(m.toId)}  ${m.kind}${tag}: ${clip(m.body)}`);
  } else if (ev.type === 'stream') {
    const e = ev.event as { type: string; phase?: string; tool?: string; summary?: string };
    if (e.type === 'step' && e.phase === 'start') console.log(`${t}    ${name(ev.employeeId)} uses ${e.tool} ${clip(e.summary ?? '', 80)}`);
  } else if (ev.type === 'guard') {
    const g = ev.guard as { id: string; state: string; kind: string; detail: string };
    if (g.state === 'open') console.log(`${t}  NEEDS YOU [${g.id}] ${g.kind}: ${g.detail}`);
  } else if (ev.type === 'vendor') {
    const v = ev.vendor as { vendor: string; state: string; detail: string | null };
    if (v.state !== 'ok' && v.state !== 'unknown') console.log(`${t}  ${v.vendor} is ${v.state}: ${clip(v.detail ?? '')}`);
  } else if (ev.type === 'engine.error') console.log(`${t}  OFFICE ERROR ${ev.error}`);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { pos, flags, flag } = parse(rest);
  if (!cmd || cmd === 'help' || cmd === '--help') { console.log(HELP); return; }

  const owner = cmd === 'run';
  const office = new Engine({ home: officeHome(), role: owner ? 'owner' : 'client', adapters: { claude: new ClaudeAdapter(), codex: new CodexAdapter() } });
  const who = (ref: string) => {
    const [project, name] = ref.split('/');
    if (!project || !name) throw new Error(`Write it as project/name, not "${ref}".`);
    return office.find(project, name);
  };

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

    } else if (cmd === 'hire') {
      const project = office.store.projects().find((p) => p.name.toLowerCase() === (pos[0] ?? '').toLowerCase());
      if (!project) throw new Error(`No project called "${pos[0]}".`);
      const tpl = flag('as') ? TEMPLATES[flag('as')!] : undefined;
      if (flag('as') && !tpl) throw new Error(`No template "${flag('as')}". There are: ${Object.keys(TEMPLATES).join(', ')}.`);
      const vendor = flag('vendor') as Vendor;
      if (vendor !== 'claude' && vendor !== 'codex') throw new Error('Say --vendor claude or --vendor codex.');
      const manager = flag('manager') && flag('manager') !== 'owner' ? office.find(project.name, flag('manager')!).id : null;
      const e = office.addEmployee({
        projectId: project.id, name: pos[1], vendor, managerId: manager,
        title: flag('title') ?? tpl?.title ?? 'Employee', description: flag('job') ?? tpl?.description ?? '',
        permission: (flag('permission') as Permission | undefined) ?? tpl?.permission ?? 'edit',
        model: flag('model'), effort: flag('effort'), vaultWrite: !!flag('vault-write'), dailyCallBudget: Number(flag('budget') ?? 0),
      });
      console.log(`${e.name} hired as ${e.title} (${e.vendor} ${e.model}${e.effort ? `, ${e.effort} effort` : ''}; ${e.permission}); reports to ${manager ? office.nameOf(manager) : 'you'}.`);

    } else if (cmd === 'move') {
      const e = who(pos[0]);
      const boss = pos[1] === 'owner' ? null : office.find(pos[0].split('/')[0], pos[1]).id;
      office.reparent(e.id, boss);
      console.log(`${e.name} now reports to ${boss ? office.nameOf(boss) : 'you'}.`);

    } else if (cmd === 'fire') {
      const e = who(pos[0]);
      office.archive(e.id);
      console.log(`${e.name} has left. Their reports moved up one level.`);

    } else if (cmd === 'status') {
      const s = office.status();
      if (s.stopped) console.log('STOPPED. Nothing runs until "office resume".\n');
      for (const v of s.vendors) {
        console.log(`${v.vendor.padEnd(7)} ${v.state.padEnd(10)} ${v.callsToday} turns today`
          + (v.planUse != null ? `, plan used ${Math.round(v.planUse * 100)}%` : '') + (v.state === 'limited' && v.until ? `, back at ${time(v.until)}` : '')
          + (v.detail && v.state !== 'ok' ? `  ${clip(v.detail, 100)}` : ''));
      }
      for (const p of s.projects) {
        console.log(`\n${p.name}  (${p.folder})`);
        const kids = (boss: string | null, depth: number) => {
          for (const e of p.employees.filter((x) => x.managerId === boss)) {
            console.log(`${'  '.repeat(depth + 1)}${e.name.padEnd(12)} ${e.title.padEnd(12)} ${e.status.padEnd(11)} ${e.vendor} ${e.model}${e.effort ? `/${e.effort}` : ''}`
              + `  mail ${e.queued}  turns today ${e.callsToday}` + (e.contextTokens ? `  context ${e.contextTokens}` : '')
              + (e.reviewsWaiting ? `  reviews ${e.reviewsWaiting}` : '') + (e.statusNote ? `\n${'  '.repeat(depth + 2)}${e.statusNote}` : ''));
            kids(e.id, depth + 1);
          }
        };
        kids(null, 0);
      }
      if (s.guards.length) { console.log('\nWaiting for you:'); for (const g of s.guards) console.log(`  [${g.id}] ${g.kind}: ${g.detail}`); }
      if (s.reviewsForOwner.length) { console.log('\nReviews for you:'); for (const r of s.reviewsForOwner) console.log(`  [${r.id}] ${r.title} (from ${office.nameOf(r.requesterId)})${r.comment ? `  ${clip(r.comment, 120)}` : ''}`); }
      if (s.unreadForOwner.length) console.log(`\n${s.unreadForOwner.length} unread message${s.unreadForOwner.length === 1 ? '' : 's'} for you. Read with "office chat <project>/<name>".`);

    } else if (cmd === 'send') {
      const e = who(pos[0]);
      if (!pos[1]) throw new Error('What should the message say?');
      const m = office.send(e.id, pos[1], { files: flags.file ?? [] });
      console.log(`Queued for ${e.name}${m.note ? ` (${m.note})` : ''}. It runs when "office run" is going.`);

    } else if (cmd === 'run') {
      office.on('event', (ev: OfficeEvent) => printEvent(office, ev));
      process.on('SIGINT', () => { console.log('\nClosing. Turns still running are cut; their mail stays queued.'); office.close(); process.exit(130); });
      if (flag('watch')) { office.loop(); console.log('The office is open. Ctrl-C closes it.'); await new Promise(() => {}); }
      await office.idle(Number(flag('minutes') ?? 60) * 60_000);
      const s = office.status();
      console.log(`Quiet now.${s.guards.length ? ` ${s.guards.length} thing(s) wait for you: "office guards".` : ''}${s.stopped ? ' The office is STOPPED.' : ''}`);

    } else if (cmd === 'chat') {
      const e = who(pos[0]);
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
      office.markRead(e.id);

    } else if (cmd === 'guards') {
      const s = office.status();
      if (!s.guards.length && !s.reviewsForOwner.length) console.log('Nothing is waiting for you.');
      for (const g of s.guards) console.log(`[${g.id}] ${g.kind}: ${g.detail}\n    office allow ${g.id}   |   office end ${g.id}`);
      for (const r of s.reviewsForOwner) console.log(`[${r.id}] review: ${r.title} (from ${office.nameOf(r.requesterId)})${r.files.length ? `\n    ${r.files.join('\n    ')}` : ''}\n    office verdict ${r.id} approved|notes|rejected "comment"`);

    } else if (cmd === 'allow' || cmd === 'end') {
      const g = office.resolveGuard(pos[0], cmd === 'allow' ? 'allow' : 'stop');
      console.log(g.state === 'resolved' ? `Done: ${cmd === 'allow' ? 'allowed to continue' : 'stopped there'}.` : 'Still open: part of it is still on hold.');

    } else if (cmd === 'verdict') {
      const state = pos[1] === 'approved' ? 'approved' : pos[1] === 'rejected' ? 'rejected' : pos[1] === 'notes' ? 'approved_with_notes' : null;
      if (!state) throw new Error('Say approved, notes or rejected.');
      const r = office.verdict(pos[0], state, pos[2] ?? '');
      console.log(`Verdict sent to ${office.nameOf(r.requesterId)}.`);

    } else if (cmd === 'stop') {
      if (pos[0]) { const e = who(pos[0]); office.stopEmployee(e.id); console.log(`${e.name} is stopped. Its mail stays queued.`); }
      else { office.stopAll(); console.log('Everything is stopped. Mail stays queued. "office resume" lifts it.'); }

    } else if (cmd === 'resume') {
      if (pos[0]) { const e = who(pos[0]); office.resumeEmployee(e.id); console.log(`${e.name} may work again.`); }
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
