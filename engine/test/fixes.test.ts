// What a button-by-button tester found on 2 Jan 2027, kept from coming back: daily limits that nag or cannot be left
// for tomorrow, messages that cannot be taken back, projects left with nobody or half made, and a terminal that
// answered a typing mistake with a stack of code.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runProc } from '../src/adapters/proc.ts';
import { Engine } from '../src/engine.ts';
import { Host } from '../src/host.ts';
import { packChat } from '../src/pack.ts';
import { bench } from './helpers.ts';

// Conversations are looked for under a folder of this test's own, never the owner's.
process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'office-claude-'));
process.env.CODEX_HOME = mkdtempSync(join(tmpdir(), 'office-codex-'));

const DAY = 24 * 3600_000;
type Row = { id: string; name: string; limit: string | null; unread: number; waiting: number };
/** Everyone the window is shown, wherever the status keeps them. */
function rows(host: Host): Row[] {
  const found: Row[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (!v || typeof v !== 'object') return;
    const o = v as Record<string, unknown>;
    if (typeof o.id === 'string' && typeof o.name === 'string' && 'limit' in o && 'unread' in o) found.push(o as unknown as Row);
    Object.values(o).forEach(walk);
  };
  walk(host.call('status', []));
  return found;
}

test('a project\'s daily limit: "until tomorrow" is asked once, said beside the employee, and lifted the next day', async () => {
  const b = bench();
  b.office.store.update('projects', b.project.id, { dailyCallBudget: 1 });
  const a = b.hire('a', 'claude');
  const host = new Host(b.office);
  b.office.send(a.id, 'one');
  await b.office.idle();
  const two = b.office.send(a.id, 'two');
  await b.office.idle();
  const [g] = b.office.status().guards;
  assert.equal(g.kind, 'budget');
  assert.match(g.detail, /The project Test used 1 turn today; the limit is 1\. Waiting mail stays queued until tomorrow, or allow 10 more\./);

  b.office.resolveGuard(g.id, 'stop');
  await b.office.idle();
  assert.deepEqual([b.turns.a, b.office.status().guards.length, b.office.store.message(two.id)!.state], [1, 0, 'queued'], 'held, and not asked again today');
  assert.match(rows(host).find((r) => r.id === a.id)!.limit ?? '', /reached today's limit of 1 turns/);

  b.clock.t += DAY;
  await b.office.idle();
  assert.deepEqual([b.turns.a, b.office.store.message(two.id)!.state, rows(host).find((r) => r.id === a.id)!.limit], [2, 'handled', null]);
  b.office.close();
});

test('a daily limit that is raised, or allowed ten more, takes its question away', async () => {
  const b = bench();
  const a = b.hire('a', 'claude', null, { dailyCallBudget: 1 });
  b.office.send(a.id, 'one');
  await b.office.idle();
  b.office.send(a.id, 'two');
  await b.office.idle();
  assert.equal(b.office.status().guards.length, 1);
  b.office.store.update('employees', a.id, { dailyCallBudget: 2 });
  await b.office.idle();
  assert.deepEqual([b.office.status().guards.length, b.turns.a], [0, 2], 'the limit no longer holds: nothing is left to answer');

  b.office.send(a.id, 'three');
  await b.office.idle();
  const [g] = b.office.status().guards;
  assert.match(g.detail, /a used 2 turns today; the limit is 2\./);
  b.office.resolveGuard(g.id, 'allow');
  await b.office.idle();
  assert.equal(b.turns.a, 3);
  b.office.close();
});

test('a message nobody has read yet can be taken back, and only that', async () => {
  const b = bench();
  const a = b.hire('a', 'claude');
  const c = b.hire('c', 'claude');
  const host = new Host(b.office);
  b.office.pauseEmployee(a.id);
  const m = b.office.send(a.id, 'wait, not this');
  assert.equal(host.call('withdraw', [m.id]), true);
  const gone = b.office.store.message(m.id)!;
  assert.deepEqual([gone.state, gone.note], ['dropped', 'Taken back by you before it was read.']);
  assert.throws(() => host.call('withdraw', [m.id]), /read already/);

  b.office.send(c.id, 'go');
  await b.office.idle();
  const answer = b.mail('from_id = ?', c.id)[0];
  assert.ok(answer, 'c answered');
  assert.throws(() => host.call('withdraw', [answer.id]), /Only a message of your own/);
  b.office.resumeEmployee(a.id);
  await b.office.idle();
  assert.equal(b.turns.a ?? 0, 0, 'what was taken back is never read');
  b.office.close();
});

test('a project with nobody to run it: it is reopened as it is, and its next hire can be its manager', () => {
  const b = bench();
  const host = new Host(b.office);
  b.hire('w', 'claude');
  host.call('conclude', [b.project.id]);
  assert.equal(b.office.store.project(b.project.id)!.status, 'concluded');
  assert.deepEqual(host.call('reopen', [b.project.id]), { id: b.project.id, name: 'Test' });
  assert.equal(b.office.store.project(b.project.id)!.status, 'active');

  const boss = b.office.store.employee((host.call('hire', [{ projectId: b.project.id, name: 'boss', vendor: 'claude', asManager: true }]) as { id: string }).id)!;
  assert.deepEqual([boss.tier, boss.managerId, boss.title.length > 0, boss.description.length > 0], ['manager', null, true, true]);
  // There is one manager: asking again hires a worker under the one who is there.
  const next = b.office.store.employee((host.call('hire', [{ projectId: b.project.id, name: 'second', vendor: 'claude', asManager: true }]) as { id: string }).id)!;
  assert.deepEqual([next.tier, next.managerId], ['worker', boss.id]);

  // A project that had a manager gets them back when it is reopened.
  host.call('conclude', [b.project.id]);
  assert.equal(b.office.store.employee(boss.id)!.status, 'archived');
  host.call('reopen', [b.project.id]);
  assert.deepEqual([b.office.store.project(b.project.id)!.status, b.office.store.employee(boss.id)!.status === 'archived'], ['active', false]);
  b.office.close();
});

test('a project\'s folder: other scripts keep their letters, a taken name is numbered, and a missing one is made only when asked', () => {
  const b = bench();
  const host = new Host(b.office);
  type Made = { projectId: string; managerId: string; folder: string };
  const hindi = host.call('newProject', [{ name: 'रात की गली' }]) as Made;
  assert.ok(existsSync(hindi.folder));
  assert.match(hindi.folder.normalize('NFC'), /\/teams\/रात-की-गली$/u);
  assert.equal(b.office.store.employee(hindi.managerId)!.name, 'project-pm', 'the manager\'s name is an address people type: plain letters');

  const one = host.call('newProject', [{ name: 'Night Street' }]) as Made;
  const two = host.call('newProject', [{ name: 'Night-Street!' }]) as Made;
  assert.deepEqual([one.folder, two.folder], [realpathSync(join(b.home, 'teams', 'night-street')), realpathSync(join(b.home, 'teams', 'night-street-2'))]);
  assert.deepEqual([b.office.store.employee(one.managerId)!.name, b.office.store.employee(two.managerId)!.name], ['night-street-pm', 'night-street-pm-2']);

  const want = join(realpathSync(b.home), 'new-place');
  const count = () => [b.office.store.projects().length, b.office.store.active().length];
  const before = count();
  assert.throws(() => host.call('newProject', [{ name: 'Third', folder: want }]), /That folder is not there yet/);
  assert.throws(() => host.call('newProject', [{ name: 'Third', folder: join(want, 'deeper', 'still'), createFolder: true }]), /There is no folder at/);
  assert.deepEqual([existsSync(want), count()], [false, before], 'a refusal makes nothing');
  const third = host.call('newProject', [{ name: 'Third', folder: want, createFolder: true }]) as Made;
  assert.equal(third.folder, want);

  // Two projects in one folder would write over each other's notes.
  const after = count();
  assert.throws(() => host.call('newProject', [{ name: 'Fourth', folder: want }]), /Third already works in that folder/);
  assert.deepEqual(count(), after);
  b.office.close();
});

test('a folder nothing can be written in is refused before anything is made', { skip: process.getuid?.() === 0 }, () => {
  const b = bench();
  const host = new Host(b.office);
  const locked = join(realpathSync(b.home), 'locked');
  mkdirSync(locked);
  chmodSync(locked, 0o555);
  try {
    const before = [b.office.store.projects().length, b.office.store.active().length];
    assert.throws(() => host.call('newProject', [{ name: 'Locked', folder: locked }]), /Nothing can be written in that folder/);
    assert.deepEqual([b.office.store.projects().length, b.office.store.active().length, readdirSync(locked)], [...before, []]);
  } finally { chmodSync(locked, 0o755); }
  b.office.close();
});

test('a turn that could not start because the program is not there is not counted against anyone', async () => {
  const b = bench({
    a: (n) => (n === 1 ? { error: { kind: 'missing', message: 'The claude program was not found on this Mac.' } } : { text: 'done' }),
    // A turn that did run and failed is counted, whatever its last words were: wording alone never frees a turn.
    liar: () => ({ error: { kind: 'other', message: 'Error: spawn /nowhere/claude ENOENT' } }),
  });
  const a = b.hire('a', 'claude', null, { dailyCallBudget: 1 });
  const host = new Host(b.office);
  const m = b.office.send(a.id, 'go');
  await b.office.idle();
  assert.deepEqual([b.office.store.vendorState('claude').state, b.office.store.message(m.id)!.state, b.office.status().guards.length], ['missing', 'queued', 0]);
  const today = (host.call('status', []) as { vendors: Array<{ vendor: string; callsToday: number }> }).vendors;
  assert.ok(today.every((v) => v.callsToday === 0), 'nothing was asked of anyone');

  await b.office.selfTest('claude');
  await b.office.idle();
  assert.deepEqual([b.office.store.message(m.id)!.state, b.office.status().guards.length], ['handled', 0], 'its one turn of the day was still there');

  const liar = b.hire('liar', 'codex', null, { dailyCallBudget: 1 });
  b.office.send(liar.id, 'go');
  await b.office.idle();
  const codex = (host.call('status', []) as { vendors: Array<{ vendor: string; state: string; callsToday: number }> }).vendors.find((v) => v.vendor === 'codex')!;
  assert.ok(codex.callsToday >= 1 && codex.state !== 'missing', `counted, and the program is not taken for missing (${codex.callsToday}, ${codex.state})`);
  assert.equal(b.turns.liar, 1, 'its one turn of the day is spent');
  b.office.close();
});

test('"the program is missing" comes only from the system refusing to start it, never from what was printed', async () => {
  const here = realpathSync(tmpdir());
  const quiet = { timeoutMs: 10_000, onLine: () => {} };
  const none = await runProc(join(here, 'no-such-program-here'), [], { cwd: here, ...quiet });
  assert.deepEqual([none.missing, none.code], [true, null]);
  // A program that runs and only says those words is there.
  const says = await runProc(process.execPath, ['-e', 'console.error("Error: spawn claude ENOENT"); process.exit(1)'], { cwd: here, ...quiet });
  assert.deepEqual([says.missing, says.code], [false, 1]);
  // A folder to work in that is gone is refused by the system in the same words; it is not the program that is missing.
  const nowhere = await runProc(process.execPath, ['-e', '0'], { cwd: join(here, 'no-such-folder-here'), ...quiet });
  assert.equal(nowhere.missing, false);
});

test('a chat whose conversation record is gone is still packed, and says so', async () => {
  const b = bench();
  const a = b.hire('a', 'claude');
  b.office.send(a.id, 'hello');
  await b.office.idle();
  assert.ok(b.office.store.employee(a.id)!.sessionId, 'the stand-in names a conversation, and keeps no record of it');
  const packed = await packChat(b.office, a.id, join(b.home, 'a.magi-chat'));
  assert.deepEqual([packed.lost, packed.record, packed.turns, existsSync(packed.file)], [true, false, 1, true]);
  b.office.close();
});

test('the terminal answers a mistake in one plain line, and changes nothing', () => {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'office-cli-'));
  const folder = join(home, 'project');
  mkdirSync(folder);
  const setup = new Engine({ home, role: 'client', adapters: {} });
  setup.createProject({ name: 'Test', folder });
  setup.close();
  const nowhere = join(home, 'not-a-program');
  const env = { ...process.env, MAGI_HOME: home, MAGI_CLAUDE_BIN: nowhere, MAGI_CODEX_BIN: nowhere, MAGI_AGY_BIN: nowhere };
  const office = (...args: string[]) => {
    const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('../src/cli.ts', import.meta.url)), ...args], { env, encoding: 'utf8', timeout: 20_000 });
    return { code: r.status, said: `${r.stdout}${r.stderr}`.trim() };
  };
  const plain = (said: string) => { assert.ok(!/\n\s+at /.test(said) && !/node:internal|Error:/.test(said), `not a stack of code: ${said}`); assert.equal(said.split('\n').length, 1, said); };

  for (const [args, says] of [
    [['frobnicate'], /frobnicate/],
    [['hire', 'Test', 'dev', '--vendor', 'claude', '--wat', '1'], /"office hire" has no option --wat/],
    [['hire', 'Test', 'dev', '--vendor', 'claude', '--effort', 'enormous'], /"enormous" is not an effort/],
    [['hire', 'Test', 'dev', '--vendor', 'claude', '--model', 'gpt 9'], /Claude has no model called/],
    [['hire', 'Test', 'dev', '--vendor', 'codex', '--permission', 'edit_run'], /Codex cannot stop and ask/],
    [['hire', 'Test', 'dev', '--vendor', 'claude', '--budget', '1e3'], /whole number of turns/],
    [['hire', 'Test'], /Say the project and the new name/],
    [['project', 'add', 'Solo'], /Say the name and the folder/],
  ] as Array<[string[], RegExp]>) {
    const r = office(...args);
    assert.notEqual(r.code, 0, args.join(' '));
    assert.match(r.said, says);
    plain(r.said);
  }
  const check = new Engine({ home, role: 'client', adapters: {} });
  assert.deepEqual([check.store.projects().length, check.store.active().length], [1, 0]);
  check.close();

  // What the hints say to type does work.
  assert.equal(office('hire', 'Test', 'boss', '--vendor', 'claude', '--as', 'manager').code, 0);
  const done = new Engine({ home, role: 'client', adapters: {} });
  assert.deepEqual(done.store.active().map((e) => [e.name, e.tier]), [['boss', 'manager']]);
  done.close();
});
