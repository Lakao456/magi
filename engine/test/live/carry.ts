// Live test for carrying a chat over from Claude Code, on your own login, with the small model.
// About six short turns. It never runs by itself:
//
//   npm run test:carry
//
// It makes a throw-away conversation in ~/AgentBus/office-live/carry-<time>/chat, carries it into a throw-away
// office next to it, and checks: the copy remembers, the original is untouched, edits in its own folder go through,
// a step outside waits for a yes or no, the office tool works, and letting go and bringing back keeps the conversation.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ClaudeAdapter } from '../../src/adapters/claude.ts';
import { CodexAdapter } from '../../src/adapters/codex.ts';
import { runProc } from '../../src/adapters/proc.ts';
import { Engine, approvalSummary } from '../../src/engine.ts';
import type { OfficeEvent } from '../../src/engine.ts';
import { importClaudeSession, listClaudeSessions } from '../../src/importer.ts';
import type { Approval, Message, Run } from '../../src/types.ts';

const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
const root = join(homedir(), 'AgentBus', 'office-live', `carry-${stamp}`);
const home = join(root, 'office');
const team = join(root, 'team');
const chat = join(root, 'chat');
const elsewhere = join(root, 'elsewhere');
for (const d of [home, team, chat, elsewhere]) mkdirSync(d, { recursive: true });

const lines: string[] = [];
const say = (s = '') => { console.log(s); lines.push(s); };
const results: Array<{ ok: boolean; core: boolean }> = [];
const check = (name: string, ok: boolean, detail = '', core = true) => {
  results.push({ ok, core });
  say(`  ${ok ? 'PASS' : core ? 'FAIL' : 'NOTE'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const clip = (s: string, n = 160) => { const one = s.replace(/\s+/g, ' ').trim(); return one.length > n ? one.slice(0, n - 1) + '…' : one; };

say(`Carry-over live test. Everything is in ${root}`);

// 1. A small conversation, made the ordinary way.
const original = randomUUID();
let firstWords = '';
const made = await runProc('claude', ['-p', 'Remember this for later in our conversation: the code word is HERON-7. Reply with just the word: noted.',
  '--model', 'haiku', '--output-format', 'json', '--session-id', original], { cwd: chat, timeoutMs: 180_000, onLine: (l) => { firstWords += l; } });
let madeOk = false;
try { madeOk = JSON.parse(firstWords).is_error === false; } catch { /* reported below */ }
check('a small conversation was made in Claude Code', made.code === 0 && madeOk, madeOk ? '' : clip(firstWords || made.stderr, 200));
if (!madeOk) { writeFileSync(join(root, 'report.md'), lines.join('\n') + '\n'); process.exit(1); }

const found = listClaudeSessions({ sinceMs: Date.now() - 3_600_000 }).find((s) => s.id === original);
check('the office finds it, with its folder and model', !!found && !!found.cwd && !!found.model, found ? `${found.model}, "${clip(found.title, 50)}"` : 'not listed');
if (!found) { writeFileSync(join(root, 'report.md'), lines.join('\n') + '\n'); process.exit(1); }
const sizeBefore = statSync(found.file).size;

// 2. A throw-away office with a manager, and the conversation carried over under it.
const office = new Engine({ home, adapters: { claude: new ClaudeAdapter(), codex: new CodexAdapter() }, config: { callTimeoutMs: 5 * 60_000, retryDelayMs: 3000 } });
const asked: Approval[] = [];
office.on('event', (ev: OfficeEvent) => {
  const t = new Date().toTimeString().slice(0, 8);
  const name = (id: unknown) => office.nameOf(String(id));
  if (ev.type === 'run.start') say(`    ${t} ${name(ev.employeeId)} starts`);
  if (ev.type === 'run.end') say(`    ${t} ${name(ev.employeeId)} ${ev.status}${ev.error ? `: ${clip(String(ev.error))}` : `: ${clip(String(ev.text ?? ''))}`}`);
  if (ev.type === 'stream') { const e = ev.event as { type: string; phase?: string; tool?: string; summary?: string }; if (e.type === 'step' && e.phase === 'start') say(`    ${t}   uses ${e.tool} ${clip(e.summary ?? '', 90)}`); }
  if (ev.type === 'message') { const m = ev.message as Message; if (!m.passive && m.fromId !== 'user' && !m.auto) say(`    ${t} ${name(m.fromId)} -> ${name(m.toId)} ${m.kind}: ${clip(m.body, 100)}`); }
  if (ev.type === 'engine.error') say(`    ${t} OFFICE ERROR ${ev.error}`);
  if (ev.type === 'approval') {
    const a = ev.approval as Approval;
    if (a.state !== 'open') return;
    asked.push(a);
    // The stand-in owner: yes to b.txt, no to everything else.
    const yes = JSON.stringify(a.input).includes('b.txt') && !JSON.stringify(a.input).includes('a.txt');
    say(`    ${t} ASKED ${clip(approvalSummary(a), 120)}  ->  ${yes ? 'yes' : 'no'}`);
    setTimeout(() => office.decide(a.id, yes ? 'allow' : 'deny', yes ? {} : { note: 'not that file' }), 1500);
  }
});
const project = office.createProject({ name: 'Carry', folder: team, brief: 'A throw-away team for the carry-over test.' });
const pm = office.addEmployee({ projectId: project.id, name: 'pm', title: 'Project manager', vendor: 'claude', model: 'haiku', tier: 'manager', permission: 'read_only',
  description: 'When you get a note, reply with the single word: received.' });
const dev = importClaudeSession(office, found, { projectId: project.id, name: 'dev', managerId: pm.id, model: 'haiku' });
const turn = async (text: string): Promise<Run | undefined> => {
  office.send(dev.id, text);
  await office.idle(8 * 60_000);
  return office.store.runsOf(dev.id, 1)[0];
};

say('\nTurn 1: does the copy remember, and did the handbook arrive?');
const r1 = await turn('Two short answers on one line: what code word did I ask you to remember earlier in this conversation, and who is your manager according to the office handbook?');
const e1 = office.store.employee(dev.id)!;
check('the first turn ran', r1?.status === 'ok', r1?.error ?? '');
check('it remembers what was said before it was carried over', /HERON-7/i.test(r1?.text ?? ''), clip(r1?.text ?? ''));
check('the office handbook reached it', /\bpm\b/i.test(r1?.text ?? ''));
check('it continues as a copy with its own conversation id', !!e1.sessionId && e1.sessionId !== original, `${original.slice(0, 8)} -> ${e1.sessionId?.slice(0, 8)}`);
check('the original conversation file is unchanged', statSync(found.file).size === sizeBefore);
say(`    first turn: context ${r1?.usage?.contextTokens ?? '?'} tokens, fresh input ${r1?.usage?.inputTokens ?? '?'}, cache written ${r1?.usage?.cacheWrite ?? '?'}`);

say('\nTurn 2: edits at home go through; steps outside wait for a yes or no');
const a = join(elsewhere, 'a.txt');
const b = join(elsewhere, 'b.txt');
const r2 = await turn(`Do these three things with the Write tool, one at a time, and then tell me which worked. 1: create proof.txt in your work folder containing the code word. `
  + `2: create ${a} containing the word one. 3: create ${b} containing the word two. If one is refused, do not try another way; go on to the next.`);
const e2 = office.store.employee(dev.id)!;
check('the second turn reopened the same conversation', r2?.status === 'ok' && e2.sessionId === e1.sessionId, r2?.error ?? '');
check('a file in its own folder was written without asking', existsSync(join(chat, 'proof.txt')) && !asked.some((x) => JSON.stringify(x.input).includes('proof.txt')),
  existsSync(join(chat, 'proof.txt')) ? clip(readFileSync(join(chat, 'proof.txt'), 'utf8'), 40) : 'no file');
check('a step outside its folders was put to the owner', asked.length >= 2, `${asked.length} asked: ${asked.map((x) => x.tool).join(', ')}`);
check('what the owner refused did not happen', !existsSync(a));
check('what the owner allowed did happen', existsSync(b), existsSync(b) ? clip(readFileSync(b, 'utf8'), 40) : 'no file');
const states = office.store.rows<Approval>('SELECT * FROM approvals ORDER BY created_at').map((x) => x.state);
check('every request is on record with its answer', states.includes('allowed') && states.includes('denied') && !states.includes('open'), states.join(', '));

say('\nTurn 3: the office tool, and the team around it');
await turn('Use the office tool send_message to send pm a note that says exactly: carry-over works. Then answer with the single word: sent.');
const note = office.store.rows<Message>('SELECT * FROM messages WHERE from_id = ? AND to_id = ? ORDER BY seq', dev.id, pm.id)[0];
check('it can write to its manager with the office tool', !!note && /carry-over works/i.test(note.body), note ? clip(note.body, 60) : 'no message');
const pmRun = office.store.runsOf(pm.id, 1)[0];
check('the manager was woken by it', pmRun?.status === 'ok', pmRun ? clip(pmRun.text, 60) : 'no turn', false);

say('\nTurn 4: let go, bring back, and the conversation is still there');
office.archive(dev.id);
check('in the archive', office.archivePage().employees.some((x) => x.id === dev.id));
const back = office.restore(dev.id);
check('restored with the same conversation', back.status === 'idle' && back.sessionId === e1.sessionId);
const r4 = await turn('One word: what was the code word?');
check('it still remembers', /HERON-7/i.test(r4?.text ?? ''), clip(r4?.text ?? ''));

office.close();
const failed = results.filter((r) => !r.ok && r.core).length;
say(`\n${results.filter((r) => r.ok).length} passed, ${failed} failed, ${results.filter((r) => !r.ok && !r.core).length} notes.`);
writeFileSync(join(root, 'report.md'), lines.join('\n') + '\n');
process.exit(failed ? 1 : 0);
