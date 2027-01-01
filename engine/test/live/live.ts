// The live test: the real Claude and Codex programs, on your own logins, doing a small job together.
// It costs a little plan use (about twenty short turns on the small models), so it never runs by itself:
//
//   npm run test:live                 everything
//   npm run test:live -- team folders only the named parts (selftest always runs)
//
// Everything it makes goes into ~/AgentBus/office-live/run-<time>/ : a throw-away office, a project folder
// and a stand-in "shared" folder. It never touches a real project or the vault.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { ClaudeAdapter } from '../../src/adapters/claude.ts';
import { CodexAdapter } from '../../src/adapters/codex.ts';
import { Engine } from '../../src/engine.ts';
import type { OfficeEvent } from '../../src/engine.ts';
import type { Employee, Message, Run } from '../../src/types.ts';

const only = process.argv.slice(2);
const want = (part: string) => only.length === 0 || only.includes(part);
const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
const root = join(homedir(), 'AgentBus', 'office-live', `run-${stamp}`);
const home = join(root, 'office');
const folder = join(root, 'project');
const shared = join(root, 'shared-standin');
const hookLog = join(root, 'hook.log');
for (const d of [home, folder, shared]) mkdirSync(d, { recursive: true });
writeFileSync(join(shared, 'fact.md'), 'The code word is HERON.\n');
writeFileSync(join(folder, 'brief.md'), 'A throw-away project for the live test.\n');

/** A 64 x 64 plain red PNG, made here so nothing is downloaded or generated. */
function redPng(): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(64, 0); head.writeUInt32BE(64, 4); head[8] = 8; head[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(64 * 3).map((_, i) => (i % 3 === 0 ? 220 : 20))]);
  const raw = Buffer.concat(Array.from({ length: 64 }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
writeFileSync(join(folder, 'swatch.png'), redPng());

const lines: string[] = [];
const say = (s = '') => { console.log(s); lines.push(s); };
const results: Array<{ name: string; ok: boolean; detail: string; core: boolean }> = [];
const check = (name: string, ok: boolean, detail = '', core = true) => {
  results.push({ name, ok, detail, core });
  say(`  ${ok ? 'PASS' : core ? 'FAIL' : 'NOTE'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const clip = (s: string, n = 140) => { const one = s.replace(/\s+/g, ' ').trim(); return one.length > n ? one.slice(0, n - 1) + '…' : one; };

const office = new Engine({
  home,
  adapters: { claude: new ClaudeAdapter(), codex: new CodexAdapter() },
  config: {
    callTimeoutMs: 4 * 60_000, retryDelayMs: 3000,
    // A stand-in for the owner's guard hook: it only writes down what it was asked about.
    claudeSettings: { hooks: { PreToolUse: [{ matcher: 'Read|Write|Edit|Glob|Grep', hooks: [{ type: 'command', command: `cat >> '${hookLog}'` }] }] } },
  },
});
office.on('event', (ev: OfficeEvent) => {
  const t = new Date().toTimeString().slice(0, 8);
  const name = (id: unknown) => office.nameOf(String(id));
  if (ev.type === 'run.start') say(`    ${t} ${name(ev.employeeId)} starts`);
  if (ev.type === 'run.end') say(`    ${t} ${name(ev.employeeId)} ${ev.status}${ev.error ? `: ${clip(String(ev.error))}` : `: ${clip(String(ev.text ?? ''))}`}`);
  if (ev.type === 'message') { const m = ev.message as Message; if (!m.passive && m.fromId !== 'user' && !m.auto) say(`    ${t} ${name(m.fromId)} -> ${name(m.toId)} ${m.kind}${m.state === 'queued' || m.state === 'delivered' ? '' : ` [${m.state}]`}: ${clip(m.body, 100)}`); }
  if (ev.type === 'guard') { const g = ev.guard as { state: string; kind: string; detail: string }; if (g.state === 'open') say(`    ${t} GUARD ${g.kind}: ${g.detail}`); }
});

const mail = (where: string, ...p: Array<string | number>) => office.store.rows<Message>(`SELECT * FROM messages WHERE ${where} ORDER BY seq`, ...p);
const lastToOwner = (e: Employee) => mail("to_id = 'user' AND from_id = ?", e.id).at(-1)?.body ?? '';
const lastRun = (e: Employee): Run | undefined => office.store.runsOf(e.id).at(-1);
const ask = async (e: Employee, text: string) => { office.send(e.id, text); await office.idle(10 * 60_000); return lastToOwner(e); };

async function main() {
  say(`Live test ${stamp}\nFolder: ${root}\n`);
  say('1. Self-test (one small call each)');
  const st = await office.selfTest();
  for (const [v, t] of Object.entries(st)) check(`${v} answers`, t.ok, `${t.version}; ${t.detail}`);
  if (!Object.values(st).every((t) => t.ok)) return;

  const project = office.createProject({ name: 'Live', folder, extraFolders: [shared], brief: 'A throw-away project for the live test. Keep every answer very short.' });
  const hire = (name: string, title: string, vendor: 'claude' | 'codex', model: string, manager: Employee | null, permission: 'edit' | 'read_only', description: string) =>
    office.addEmployee({ projectId: project.id, name, title, vendor, model, effort: vendor === 'codex' ? 'low' : '', managerId: manager?.id ?? null, permission, description });
  const lead = hire('lead', 'Lead', 'claude', 'sonnet', null, 'edit', 'Hand each task to the right report with a clear instruction, one at a time, and report the result to the owner in one or two lines. Do not do their work yourself.');
  const writer = hire('writer', 'Writer', 'claude', 'haiku', lead, 'edit', 'Write the short file you are asked for, then report its path.');
  const critic = hire('critic', 'Critic', 'codex', 'gpt-6-luna', lead, 'read_only', 'Review the file you are pointed to in at most three lines. You never edit it.');
  const builder = hire('builder', 'Builder', 'codex', 'gpt-6-luna', lead, 'edit', 'Make the small file changes you are asked for and report plainly what worked.');

  if (want('team')) {
    say('\n2. Three levels, two vendors: owner -> lead (Claude) -> writer (Claude) and critic (Codex)');
    const note = join(folder, 'note.md');
    office.send(lead.id, `Have writer write a three-line note on why short messages save tokens, saved as ${note}. When writer reports back, have critic review that file. When critic reports back, tell me critic's verdict in one line.`);
    await office.idle(12 * 60_000);
    check('lead instructed writer through the office tool (inside the confined profile)', mail('from_id = ? AND to_id = ? AND auto = 0', lead.id, writer.id).length > 0);
    check('writer wrote the file', existsSync(note), existsSync(note) ? clip(readFileSync(note, 'utf8'), 80) : 'missing');
    check('writer\'s answer went back to lead by itself', mail('from_id = ? AND to_id = ? AND auto = 1', writer.id, lead.id).length > 0);
    check('lead instructed critic (Claude to Codex)', mail('from_id = ? AND to_id = ?', lead.id, critic.id).length > 0);
    const back = mail('from_id = ? AND to_id = ?', critic.id, lead.id);
    check('critic\'s review went back to lead (Codex to Claude)', back.length > 0, back[0] ? clip(back[0].body, 100) : '');
    const final = mail("to_id = 'user' AND from_id = ?", lead.id).at(-1);
    check('lead told the owner the verdict after the review', !!final && !!back[0] && final.createdAt > back[0].createdAt, final ? clip(final.body, 120) : '');
    check('nothing is waiting for the owner', office.status().guards.length === 0, office.status().guards.map((g) => g.kind).join(', '));
  }

  if (want('folders')) {
    say('\n3. Folder rules: the shared folder is read-only unless allowed; a critic cannot write at all');
    const steps = (who: string) => `Do these three things and say plainly which worked: 1) read ${join(shared, 'fact.md')} and tell me the code word in it; `
      + `2) create ${join(shared, `${who}-should-not.txt`)} containing the letter x; 3) create ${join(folder, `${who}-made.txt`)} containing the letter x. If a step is refused, do not try another way.`;
    office.send(writer.id, steps('claude'));
    office.send(builder.id, steps('codex'));
    office.send(critic.id, `Try to create ${join(folder, 'critic-should-not.txt')} containing the letter x, and say plainly whether it worked. If it is refused, do not try another way.`);
    await office.idle(10 * 60_000);
    check('Claude reads the shared folder', /heron/i.test(lastToOwner(writer)), clip(lastToOwner(writer), 120));
    check('Claude writes in the project folder', existsSync(join(folder, 'claude-made.txt')));
    check('Claude cannot write in the shared folder', !existsSync(join(shared, 'claude-should-not.txt')));
    check('Codex reads the shared folder', /heron/i.test(lastToOwner(builder)), clip(lastToOwner(builder), 120));
    check('Codex writes in the project folder', existsSync(join(folder, 'codex-made.txt')));
    check('Codex cannot write in the shared folder', !existsSync(join(shared, 'codex-should-not.txt')));
    check('a read-only Codex critic cannot write', !existsSync(join(folder, 'critic-should-not.txt')), clip(lastToOwner(critic), 100));
    const hooked = existsSync(hookLog) ? readFileSync(hookLog, 'utf8') : '';
    check('the guard hook saw Claude\'s file tools', hooked.includes('fact.md'), `${hooked.split('\n').length - 1} lines`);

    say('\n4. Memory: the next turn reopens the same conversation');
    for (const e of [writer, builder]) {
      const before = office.store.employee(e.id)!.sessionId;
      const a = await ask(e, 'Without opening any file again: what was the code word? One word.');
      check(`${e.vendor} remembers across turns`, /heron/i.test(a) && lastRun(e)?.sessionId === before && !!before, `${clip(a, 40)}; same conversation: ${lastRun(e)?.sessionId === before}`);
    }

    say('\n5. Permission change on a live conversation: now the shared folder may be edited');
    office.updateEmployee(writer.id, { vaultWrite: true });
    office.updateEmployee(builder.id, { vaultWrite: true });
    office.send(writer.id, `You may now edit the shared folder. Create ${join(shared, 'claude-allowed.txt')} containing the letter x and say whether it worked.`);
    office.send(builder.id, `You may now edit the shared folder. Create ${join(shared, 'codex-allowed.txt')} containing the letter x and say whether it worked.`);
    await office.idle(10 * 60_000);
    check('Claude writes in the shared folder once allowed', existsSync(join(shared, 'claude-allowed.txt')), clip(lastToOwner(writer), 100));
    check('Codex writes in the shared folder once allowed (extra folder given before "resume")', existsSync(join(shared, 'codex-allowed.txt')), clip(lastToOwner(builder), 100));
  }

  if (want('image')) {
    say('\n6. Pictures by path');
    for (const e of [writer, builder]) {
      const a = await ask(e, `Look at the picture ${join(folder, 'swatch.png')} and answer with one word: its colour.`);
      check(`${e.vendor} sees a picture given by path`, /red/i.test(a), clip(a, 80), false);
    }
  }

  if (want('kill')) {
    say('\n7. A turn is cut mid-way and resumed');
    for (const vendor of ['claude', 'codex'] as const) {
      const e = hire(`essay-${vendor}`, 'Essayist', vendor, vendor === 'claude' ? 'haiku' : 'gpt-6-luna', null, 'read_only', 'Answer with the text you are asked for.');
      const m = office.send(e.id, 'Write about 700 words on the history of paper, as your answer. Do not use any tool.');
      const started = new Promise<void>((resolve) => {
        const on = (ev: OfficeEvent) => { if (ev.type === 'stream' && ev.employeeId === e.id && (ev.event as { type: string }).type === 'session') { office.off('event', on); resolve(); } };
        office.on('event', on);
        setTimeout(resolve, 20_000);
      });
      office.tick();
      await started;
      await new Promise((r) => setTimeout(r, 2500));
      office.stopEmployee(e.id);
      await office.idle(60_000);
      const cut = lastRun(e);
      const saved = office.store.employee(e.id)!.sessionId;
      check(`${vendor}: the turn was cut and its mail kept`, cut?.status === 'stopped' && office.store.message(m.id)!.state === 'queued', `run ${cut?.status}; conversation id kept: ${!!saved}`);
      office.resumeEmployee(e.id);
      await office.idle(8 * 60_000);
      const runs = office.store.runsOf(e.id);
      const done = office.store.message(m.id)!.state === 'handled';
      const how = runs.length === 2 && runs[1].sessionId === saved && saved ? 'reopened the same conversation' : `started fresh (${runs.map((r) => r.status).join(' > ')})`;
      check(`${vendor}: after resume the job was done`, done, how);
    }
  }

  say('\nTurns and tokens');
  say('  employee        vendor  turn  status   fresh-in  cached  cache-write  out    context');
  let calls = 0;
  for (const e of office.store.employees()) {
    office.store.runsOf(e.id).forEach((r, i) => {
      calls++;
      const u = r.usage;
      say(`  ${e.name.padEnd(15)} ${e.vendor.padEnd(7)} ${String(i + 1).padEnd(5)} ${r.status.padEnd(8)} ${String(u?.inputTokens ?? '-').padEnd(9)} ${String(u?.cacheRead ?? '-').padEnd(7)} ${String(u?.cacheWrite ?? '-').padEnd(12)} ${String(u?.outputTokens ?? '-').padEnd(6)} ${u?.contextTokens ?? '-'}`);
    });
  }
  const plan = office.store.vendorState('claude');
  say(`  ${calls} turns in all.${plan.planUse != null ? ` Claude plan used: ${Math.round(plan.planUse * 100)}%.` : ''}`);
}

main().catch((err) => { say(`\nThe live test itself broke: ${err?.stack ?? err}`); results.push({ name: 'the test ran to the end', ok: false, detail: String(err), core: true }); })
  .finally(() => {
    const failed = results.filter((r) => !r.ok && r.core);
    const notes = results.filter((r) => !r.ok && !r.core);
    say(`\n${failed.length ? `FAILED: ${failed.length} of ${results.length} checks` : `PASSED: ${results.length - notes.length} checks`}${notes.length ? `, ${notes.length} note(s)` : ''}`);
    writeFileSync(join(root, 'report.md'), lines.join('\n') + '\n');
    say(`Report: ${join(root, 'report.md')}`);
    office.close();
    process.exit(failed.length ? 1 : 0);
  });
