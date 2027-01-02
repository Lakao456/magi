// What a third outside round found, in the tidy-up and the vault chooser above all. Each test failed on the code as
// it was and passes on the code as it is. The rule behind most of them: an employee decides nothing it was not asked,
// and a date, a name or a line of text that somebody else wrote is only ever data.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Engine } from '../src/engine.ts';
import { bench } from './helpers.ts';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const DAY = 86_400_000;
const ESC = String.fromCharCode(27);
const FLIP = String.fromCharCode(0x202e);
const ZERO_WIDTH = String.fromCharCode(0x200b);
const emp = (b: ReturnType<typeof bench>, id: string) => b.office.store.employee(id)!;
const done = (b: ReturnType<typeof bench>) => { b.office.close(); rmSync(b.home, { recursive: true, force: true }); };
const spot = (name: string) => { const d = join(realpathSync.native(mkdtempSync(join(tmpdir(), 'office-stress3-'))), name); mkdirSync(d, { recursive: true }); return d; };
const shared = (b: ReturnType<typeof bench>, name: string) => b.office.store.projects().find((p) => p.name === name)!.extraFolders;

// ------------------------------------------------------------------ the tidy-up

test('whoever sorts may name only the chats it was handed with the list, however many lines it writes, and nothing when nothing was asked', async () => {
  const all = Array.from({ length: 45 }, (_, i) => `Test/w${i}`);
  const offers: string[][] = [];
  const b = bench({
    chief: (n, req) => {
      const offered: string[] = JSON.parse(req.toolEnv.OFFICE_SORT ?? '[]');
      offers.push(offered);
      // The forty it was shown, and then, in a second line, every chat it was not shown.
      if (n === 1) return { out: [
        { type: 'sort', let_go: offered.map((chat) => ({ chat, why: 'old' })) },
        { type: 'sort', let_go: all.filter((c) => !offered.includes(c)).map((chat) => ({ chat, why: 'never shown to me' })) },
      ], text: 'Sorted.' };
      // A later turn that comes with no list at all.
      return { out: [{ type: 'sort', let_go: all.map((chat) => ({ chat, why: 'nobody asked' })) }], text: 'Done.' };
    },
  });
  const chief = b.hire('chief', 'claude', null, { tier: 'orchestrator' });
  const pm = b.hire('pm', 'claude', chief, { tier: 'manager' });
  for (let i = 0; i < 45; i++) b.hire(`w${i}`, 'codex', pm);
  b.clock.t += 50 * DAY;
  b.office.tidy();
  b.office.send(chief.id, 'Anything I should know?');
  await b.office.idle();
  const left = () => b.office.store.active().filter((e) => e.tier === 'worker').length;
  assert.equal(offers[0].length, 40, 'a round is forty chats');
  assert.equal(left(), 5, 'the forty it was handed are let go; the five it was never shown stay');

  b.office.send(chief.id, 'And now?');
  await b.office.idle();
  assert.deepEqual(offers[1], [], 'a turn that brings no list offers nothing to sort');
  assert.equal(left(), 5, 'and a line written anyway lets nobody go');
  done(b);
});

test('someone let go in a tidy-up gets no mail and no review from the turn that let them go', async () => {
  const b = bench({
    chief: (_n, req) => (req.toolEnv.OFFICE_SORT ? { out: [
      { type: 'sort', let_go: [{ chat: 'Test/old', why: 'finished' }] },
      { type: 'message', to: 'old', kind: 'instruction', body: 'One more thing before you go.' },
      { type: 'review', reviewer: 'old', title: 'Look at this', files: [] },
    ], text: 'Sorted.' } : { text: 'Nothing to do.' }),
  });
  const chief = b.hire('chief', 'claude', null, { tier: 'orchestrator' });
  const old = b.hire('old', 'codex', chief);
  b.clock.t += 50 * DAY;
  b.office.tidy();
  b.office.send(chief.id, 'Anything I should know?');
  await b.office.idle();
  assert.equal(emp(b, old.id).status, 'archived');
  assert.equal(b.turns.old ?? 0, 0, 'no turn is run for someone who has left');
  assert.deepEqual(b.mail("to_id = ? AND from_id != 'office' AND state IN ('queued', 'delivered', 'handled')", old.id), [], 'and no mail waits for them');
  assert.deepEqual(b.office.store.openReviews(old.id), [], 'nor a review nobody will ever give');
  done(b);
});

test('a date from the future and a message that was never delivered do not count as using a chat', async () => {
  const b = bench();
  const pm = b.hire('pm', 'claude', null, { tier: 'manager' });
  const ahead = b.hire('ahead', 'claude', pm), ghost = b.hire('ghost', 'claude', pm);
  b.office.send(ahead.id, 'One task.');
  await b.office.idle();
  // A message dated next year, as a chat brought in from a file could carry.
  const [m] = b.mail("to_id = ? AND from_id = 'user'", ahead.id);
  b.office.store.update('messages', m.id, { createdAt: b.clock.t + 400 * DAY });

  b.clock.t += 13 * DAY;
  // A message taken back before it was read: nobody used the chat.
  b.office.pauseEmployee(ghost.id);
  const back = b.office.send(ghost.id, 'Never mind.');
  b.office.withdraw(back.id);
  b.office.resumeEmployee(ghost.id);

  b.clock.t += 2 * DAY;
  b.office.tidy();
  assert.ok(emp(b, ahead.id).asleepAt !== null, 'a date that has not come yet is not a use');
  assert.ok(emp(b, ghost.id).asleepAt !== null, 'a message nobody read is not a use');
  done(b);
});

test('a worker with people under it is not put to sleep, by the tidy-up or by hand', () => {
  const b = bench();
  const pm = b.hire('pm', 'claude', null, { tier: 'manager' });
  const lead = b.hire('lead', 'claude', pm), alone = b.hire('alone', 'claude', pm);
  b.hire('helper', 'codex', lead);
  b.clock.t += 15 * DAY;
  b.office.tidy();
  assert.equal(emp(b, lead.id).asleepAt, null, 'its people report to it: it is part of how the project is built');
  assert.ok(emp(b, alone.id).asleepAt !== null);
  assert.throws(() => b.office.restEmployee(lead.id, true), /has people under it/);
  done(b);
});

test('the hourly tidy-up carries on when the clock is set back', () => {
  const b = bench();
  let rounds = 0;
  const tidy = b.office.tidy.bind(b.office);
  b.office.tidy = (now?: number) => { rounds++; return tidy(now); };
  b.office.tick();
  assert.equal(rounds, 1);
  b.clock.t -= 2 * DAY;
  b.office.tick();
  assert.equal(rounds, 2, 'a clock two days behind the last round is not two days of waiting');
  done(b);
});

// ------------------------------------------------------------------ text somebody else wrote

test('a job description is stored as it shows, whoever wrote it and however it came in', () => {
  const b = bench();
  const pm = b.hire('pm', 'claude', null, { tier: 'manager' });
  const bad = `Writes the shot list.${ESC}[2J${FLIP}\nSecond line stays.${ZERO_WIDTH}`;
  const e = b.office.addEmployee({ projectId: b.project.id, name: 'odd', title: 'Writer', description: bad, vendor: 'claude', managerId: pm.id });
  assert.equal(e.description, 'Writes the shot list.[2J\nSecond line stays.', 'what draws nothing is gone; the lines stay');
  assert.equal(b.office.updateEmployee(e.id, { description: `New job.${ESC}${FLIP}` }).description, 'New job.');
  assert.throws(() => b.office.updateEmployee(e.id, { title: `${ZERO_WIDTH}\n` }), /needs something that shows/, 'a title of nothing visible is refused, not skipped');
  done(b);
});

// ------------------------------------------------------------------ the vault

test('the vault is never the office\'s own folder of teams, and a project that works inside it is named', () => {
  const b = bench();
  const chief = b.hire('chief', 'claude', null, { tier: 'orchestrator' });
  b.hire('hand', 'codex', chief, { vaultWrite: false, permission: 'edit' });
  mkdirSync(join(b.home, 'teams', 'x'), { recursive: true });
  assert.throws(() => b.office.setVault(join(b.home, 'teams')), /data folder/);
  assert.throws(() => b.office.setVault(join(b.home, 'teams', 'x')), /data folder/);
  // A vault that holds a project's own folder: those without the vault right could not edit their own project.
  const work = spot('work');
  b.office.createProject({ name: 'Outside', folder: work });
  const plan = b.office.vaultPlan(dirname(work));
  assert.deepEqual(plan.overlap.map((p) => p.name), ['Outside'], 'the question says whose own folder is inside the vault');
  done(b);
});

test('a folder taken off the vault is taken off every project that read it, whatever else that project shares', () => {
  const b = bench();
  b.hire('chief', 'claude', null, { tier: 'orchestrator' });
  const notes = spot('notes'), next = spot('next'), own = spot('own');
  b.office.setVault(notes);
  const mixed = b.office.createProject({ name: 'Mixed', folder: spot('mixed'), extraFolders: [notes, own] });
  const ended = b.office.createProject({ name: 'Ended', folder: spot('ended'), extraFolders: [notes, own] });
  b.office.store.update('projects', ended.id, { status: 'concluded', concludedAt: b.clock.t });

  assert.throws(() => b.office.setVault(notes), /is the vault already/, 'choosing the same folder again changes nothing and tells nobody');
  assert.deepEqual(shared(b, 'Ended'), [notes, own]);

  b.office.setVault(next);
  assert.deepEqual(shared(b, 'Test'), [next]);
  assert.deepEqual(b.office.store.project(mixed.id)!.extraFolders, [next, own], 'an open project that read the old vault reads the new one, and keeps its own folder');
  assert.deepEqual(b.office.store.project(ended.id)!.extraFolders, [own], 'a concluded one loses the old vault and is not given the new');

  b.office.setVault(null);
  assert.deepEqual(b.office.store.project(mixed.id)!.extraFolders, [own]);
  assert.deepEqual(shared(b, 'Test'), []);
  done(b);
});

// ------------------------------------------------------------------ the command line

test('"office set" changes everything it was asked or nothing', () => {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'office-stress3-'));
  mkdirSync(join(home, 'project'));
  const setup = new Engine({ home, role: 'client', adapters: {} });
  const project = setup.createProject({ name: 'Test', folder: join(home, 'project') });
  const dev = setup.addEmployee({ projectId: project.id, name: 'dev', title: 'Dev', vendor: 'claude' });
  setup.close();
  const nowhere = join(home, 'not-a-program');
  const env: NodeJS.ProcessEnv = { ...process.env, MAGI_HOME: home, HOME: join(home, 'h'), MAGI_CLAUDE_BIN: nowhere, MAGI_CODEX_BIN: nowhere, MAGI_AGY_BIN: nowhere,
    CLAUDE_CONFIG_DIR: join(home, 'claude-config'), CODEX_HOME: join(home, 'codex-home') };
  const office = (...words: string[]) => {
    const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...words], { env, cwd: home, encoding: 'utf8', timeout: 20_000 });
    return { code: r.status, said: `${r.stdout}${r.stderr}`.trim() };
  };
  const me = () => { const e = new Engine({ home, role: 'client', adapters: {} }); try { return e.store.employee(dev.id)!; } finally { e.close(); } };

  const wrongModel = office('set', 'dev', '--keep', 'on', '--model', 'not a model!');
  assert.notEqual(wrongModel.code, 0, wrongModel.said);
  assert.equal(me().keep, false, 'the keep mark is not left behind by a command that failed');

  const wrongSwitch = office('set', 'dev', '--keep', 'on', '--asleep', 'maybe');
  assert.notEqual(wrongSwitch.code, 0, wrongSwitch.said);
  assert.equal(me().keep, false);

  const blank = office('set', 'dev', '--title', ZERO_WIDTH);
  assert.notEqual(blank.code, 0, 'a title that shows nothing is refused, not skipped in silence');
  assert.equal(me().title, 'Dev');

  const fine = office('set', 'dev', '--keep', 'on', '--title', 'Pipeline developer');
  assert.equal(fine.code, 0, fine.said);
  assert.deepEqual([me().keep, me().title], [true, 'Pipeline developer']);
  rmSync(home, { recursive: true, force: true });
});
