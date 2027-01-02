// The housekeeping nobody should have to do by hand: chats that go unused fall asleep, the orchestrator says which
// sleeping chats the work will come back to and which can go, and the raw output of old turns is removed.
// Nothing here starts a turn by itself, and nothing is deleted that cannot be brought back.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import type { TurnRequest } from '../src/adapters/adapter.ts';
import { toolServerPath } from '../src/config.ts';
import { Host } from '../src/host.ts';
import { bench, msg } from './helpers.ts';

const DAY = 86_400_000;
const emp = (b: ReturnType<typeof bench>, id: string) => b.office.store.employee(id)!;

test('a chat nobody has used for two weeks goes to sleep, and real mail wakes it', async () => {
  const b = bench();
  const pm = b.hire('pm', 'claude', null, { tier: 'manager' });
  const used = b.hire('used', 'claude', pm), stale = b.hire('stale', 'codex', pm), waiting = b.hire('waiting', 'codex', pm);
  b.clock.t += 13 * DAY;
  b.office.send(used.id, 'Still on this.');
  await b.office.idle();
  b.clock.t += 2 * DAY;
  b.office.pauseEmployee(waiting.id);
  b.office.send(waiting.id, 'For when you are back.');

  assert.deepEqual(b.office.tidy().asleep, ['stale']);
  assert.ok(emp(b, stale.id).asleepAt !== null);
  assert.equal(emp(b, used.id).asleepAt, null, 'used two days ago');
  assert.equal(emp(b, pm.id).asleepAt, null, 'a manager is the project, not a chat: it does not sleep');
  assert.equal(emp(b, waiting.id).asleepAt, null, 'someone with mail waiting is not put away');
  assert.equal(emp(b, stale.id).status, 'idle', 'asleep is a mark on a chat that is otherwise as it was');

  // A new colleague is announced to everyone by the office: a notice, which wakes nobody.
  b.hire('newcomer', 'claude', pm);
  assert.ok(emp(b, stale.id).asleepAt !== null, 'an office notice does not wake a sleeping chat');
  b.office.send(stale.id, 'Back to you.');
  assert.equal(emp(b, stale.id).asleepAt, null, 'a message from the owner does');
  await b.office.idle();
  assert.equal(b.turns.stale, 1);
  assert.deepEqual(b.office.tidy().asleep, [], 'and it is not put straight back');
  b.office.close();
});

test('the orchestrator sorts sleeping chats: what the work will come back to stays, the rest is archived and can be restored', async () => {
  const seen: TurnRequest[] = [];
  const b = bench({
    chief: (_n, req) => {
      seen.push(req);
      return { out: [{ type: 'sort',
        keep: [{ chat: 'Test/jai-house', why: 'the script goes back to this location' }],
        let_go: [{ chat: 'Test/old-test', why: 'a one-off check' }, { chat: 'Test/busy', why: 'not on the list' }, { chat: 'Test/pm' }, { chat: 'Elsewhere/old-test' }] }],
        text: 'Kept jai-house, let old-test go.' };
    },
  });
  const chief = b.hire('chief', 'claude', null, { tier: 'orchestrator' });
  const pm = b.hire('pm', 'claude', chief, { tier: 'manager' });
  const jai = b.hire('jai-house', 'claude', pm, { title: 'Set build, Jai house' });
  const old = b.hire('old-test', 'codex', pm), unsure = b.hire('unsure', 'codex', pm), busy = b.hire('busy', 'codex', pm);
  b.clock.t += 31 * DAY;
  b.office.send(busy.id, 'Carry on.');
  await b.office.idle();

  b.office.tidy();   // the hourly round may have run already, with the turn above
  assert.deepEqual(b.office.store.active().filter((e) => e.asleepAt !== null).map((e) => e.name).sort(), ['jai-house', 'old-test', 'unsure']);
  assert.equal(b.mail("from_id = 'office' AND to_id = ? AND body LIKE 'Tidy-up:%'", chief.id).length, 1, 'whoever sorts finds the list with their mail');
  assert.equal(b.office.tick().started, 0, 'and no turn is started for it: the office never runs one by itself');
  assert.deepEqual(b.office.tidy().asked, [], 'asked once, not at every tidy-up');
  assert.equal(b.turns.chief ?? 0, 0);

  b.office.send(chief.id, 'Anything I should know?');
  await b.office.idle();
  assert.match(seen[0].prompt, /Tidy-up: these 3 chats have been asleep/);
  assert.match(seen[0].prompt, /\{"chat":"Test\/jai-house","title":"Set build, Jai house","job":"","lastUsedDaysAgo":31,"turns":0\}/);
  assert.deepEqual(JSON.parse(seen[0].toolEnv.OFFICE_SORT).sort(), ['Test/jai-house', 'Test/old-test', 'Test/unsure']);

  assert.equal(emp(b, jai.id).keep, true);
  assert.equal(emp(b, jai.id).keepNote, 'chief: the script goes back to this location');
  assert.ok(emp(b, jai.id).asleepAt !== null, 'kept means it stays, asleep and whole');
  assert.equal(emp(b, jai.id).status, 'idle');
  assert.equal(emp(b, old.id).status, 'archived');
  assert.match(emp(b, old.id).statusNote ?? '', /^Let go in a tidy-up by chief: a one-off check\. Restore/);
  assert.equal(emp(b, busy.id).status, 'idle', 'a chat that is in use cannot be named');
  assert.equal(emp(b, pm.id).status, 'idle', 'and neither can a manager');
  assert.equal(emp(b, unsure.id).status, 'idle', 'one left out stays asleep');
  assert.equal(emp(b, unsure.id).keep, false);
  assert.deepEqual(b.office.sortable().map((e) => e.name), ['unsure'], 'and is asked about again; the kept one never is');

  // Nothing was deleted: the owner brings the chat back, and it is not put away again at the next tidy-up.
  const back = b.office.restore(old.id);
  assert.equal(back.status, 'idle');
  assert.equal(back.asleepAt, null);
  assert.deepEqual(b.office.tidy().asleep, []);
  b.office.close();
});

test('only whoever is asked may sort, and without an orchestrator each manager sorts its own project', async () => {
  const seen: Record<string, TurnRequest> = {};
  const line = { type: 'sort', let_go: [{ chat: 'Test/a-old' }, { chat: 'Other/b-old' }] };
  const b = bench({
    rogue: (_n, req) => { seen.rogue = req; return { out: [line], text: 'tried' }; },
    pm: (_n, req) => { seen.pm = req; return { out: [line], text: 'sorted' }; },
  });
  const pm = b.hire('pm', 'claude', null, { tier: 'manager' });
  const rogue = b.hire('rogue', 'codex', pm), aOld = b.hire('a-old', 'codex', pm);
  mkdirSync(join(b.home, 'other'));
  const other = b.office.createProject({ name: 'Other', folder: join(b.home, 'other'), brief: '' });
  const pm2 = b.office.addEmployee({ projectId: other.id, name: 'pm2', title: 'pm2', vendor: 'claude', managerId: null, tier: 'manager' });
  const bOld = b.office.addEmployee({ projectId: other.id, name: 'b-old', title: 'b-old', vendor: 'codex', managerId: pm2.id });
  b.clock.t += 40 * DAY;
  b.office.tidy();
  assert.ok(emp(b, aOld.id).asleepAt !== null && emp(b, bOld.id).asleepAt !== null);

  b.office.send(rogue.id, 'Go.');
  await b.office.idle();
  assert.equal(seen.rogue.toolEnv.OFFICE_SORT, undefined, 'a worker is not given the tool');
  assert.equal(emp(b, aOld.id).status, 'idle', 'and a line it writes anyway sorts nothing');

  b.office.send(pm.id, 'Go.');
  await b.office.idle();
  assert.deepEqual(JSON.parse(seen.pm.toolEnv.OFFICE_SORT), ['Test/a-old'], 'a manager is given its own project');
  assert.equal(emp(b, aOld.id).status, 'archived');
  assert.equal(emp(b, bOld.id).status, 'idle', 'and cannot let go a chat of another project');
  b.office.close();
});

test('the owner has the last word: keep, sleep, wake, and "sort them now"', async () => {
  const b = bench({ chief: () => ({ out: [{ type: 'sort', let_go: [{ chat: 'Test/bkc' }, { chat: 'Test/scrap' }] }], text: 'sorted' }) });
  const chief = b.hire('chief', 'claude', null, { tier: 'orchestrator' });
  const bkc = b.hire('bkc', 'claude', chief), scrap = b.hire('scrap', 'codex', chief);
  const host = new Host(b.office, () => b.clock.t);
  assert.throws(() => host.call('sortNow', []), /No chat has slept long enough/);

  host.call('keep', [bkc.id, true, 'BKC comes back in act three']);
  assert.throws(() => host.call('rest', [chief.id, true]), /does not sleep/);
  host.call('rest', [bkc.id, true]);
  b.clock.t += 45 * DAY;
  b.office.tidy();
  const row = (id: string) => (host.call('status', []) as { projects: Array<{ employees: Array<{ id: string; asleepAt: number | null; keep: boolean; keepNote: string | null }> }> })
    .projects.flatMap((p) => p.employees).find((e) => e.id === id)!;
  assert.ok(row(bkc.id).asleepAt !== null && row(bkc.id).keep);
  assert.equal(row(bkc.id).keepNote, 'BKC comes back in act three');
  const totals = (host.call('status', []) as { totals: { asleep: number; sortable: number } }).totals;
  assert.deepEqual([totals.asleep, totals.sortable], [2, 1], 'two asleep; only the one not kept is up for sorting');

  assert.deepEqual(host.call('sortNow', []), { asked: ['chief'], chats: 1 });
  // The list holds titles and jobs the owner did not write, so it is never sent as the owner's own word.
  const asked = b.office.store.queuedFor(chief.id).filter((m) => /sort_chats/.test(m.body));
  assert.ok(asked.length > 0 && asked.every((m) => m.fromId === 'office'), 'the office\'s note, every time');
  assert.equal(asked.at(-1)!.passive, false, 'and this one starts a turn');
  await b.office.idle();
  assert.equal(emp(b, scrap.id).status, 'archived');
  assert.equal(emp(b, bkc.id).status, 'idle', 'what the owner keeps is never let go, whoever names it');
  assert.deepEqual((host.call('status', []) as { projects: Array<{ name: string; archived: number }> }).projects.map((p) => [p.name, p.archived]), [['Test', 1]],
    'each project says how many of its people are in the archive');

  host.call('rest', [bkc.id, false]);
  assert.equal(emp(b, bkc.id).asleepAt, null);
  assert.deepEqual(b.office.tidy().asleep, [], 'woken by the owner counts as used');
  host.call('keep', [bkc.id, false]);
  assert.equal(emp(b, bkc.id).keep, false);

  const s = host.call('settings', []) as { sleepAfterDays: number; sortAfterDays: number; keepRawDays: number };
  assert.deepEqual([s.sleepAfterDays, s.sortAfterDays, s.keepRawDays], [14, 30, 14]);
  host.call('setSettings', [{ sleepAfterDays: 0 }]);
  b.clock.t += 400 * DAY;
  assert.deepEqual(b.office.tidy().asleep, [], 'set to 0, nothing is put to sleep');
  assert.throws(() => host.call('setSettings', [{ sortAfterDays: -1 }]), /Days until a sleeping chat is sorted/);
  b.office.close();
});

test('the raw output of old turns goes after two weeks; what the turn did and said stays', async () => {
  const b = bench({ a: () => ({ out: [msg('b', 'note', 'hello')], text: 'done' }) });
  const a = b.hire('a', 'claude');
  b.hire('b', 'codex');
  b.office.send(a.id, 'First.');
  await b.office.idle();
  const [old] = b.office.store.runsOf(a.id);
  const dir = (run: string) => join(b.home, 'runs', run);
  writeFileSync(join(dir(old.id), 'stream.jsonl'), '{"raw":true}\n');
  writeFileSync(join(dir(old.id), 'steps.json'), '[]');
  b.clock.t += 15 * DAY;
  b.office.send(a.id, 'Second.');
  await b.office.idle();
  const recent = b.office.store.runsOf(a.id).find((r) => r.id !== old.id)!;
  writeFileSync(join(dir(recent.id), 'stream.jsonl'), '{"raw":true}\n');

  b.office.tidy();
  assert.equal(existsSync(join(dir(old.id), 'stream.jsonl')), false);
  assert.equal(existsSync(join(dir(old.id), 'prompt.txt')), false);
  assert.equal(readFileSync(join(dir(old.id), 'steps.json'), 'utf8'), '[]', 'the steps the window shows are kept');
  assert.equal(b.office.store.run_(old.id)!.text, 'done', 'and so is the record');
  assert.equal(existsSync(join(dir(recent.id), 'stream.jsonl')), true, 'a recent turn keeps everything');
  assert.equal(existsSync(join(dir(recent.id), 'prompt.txt')), true);
  b.office.close();
});

test('the tool server offers sort_chats only to whoever sorts, and takes only the chats it was given', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'office-sort-'));
  const outbox = join(dir, 'outbox.jsonl');
  const serve = async (env: Record<string, string>, calls: Array<Record<string, unknown>>) => {
    writeFileSync(outbox, '');
    const child = spawn(process.execPath, [toolServerPath()], { env: { ...process.env, OFFICE_EMPLOYEE: 'chief', OFFICE_ALLOWED: '[]', OFFICE_OUTBOX: outbox, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
    const replies = new Map<number, (v: { result: { tools?: Array<{ name: string }>; content?: Array<{ text: string }>; isError?: boolean } }) => void>();
    createInterface({ input: child.stdout }).on('line', (l) => { const r = JSON.parse(l); replies.get(r.id)?.(r); });
    let id = 0;
    const rpc = (method: string, params: object = {}) => new Promise<{ result: { tools?: Array<{ name: string }>; content?: Array<{ text: string }>; isError?: boolean } }>((resolve) => {
      id += 1;
      replies.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
    try {
      await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
      const tools = (await rpc('tools/list')).result.tools!.map((t) => t.name);
      const answers: Array<{ text: string; isError: boolean }> = [];
      for (const args of calls) {
        const r = (await rpc('tools/call', { name: 'sort_chats', arguments: args })).result;
        answers.push({ text: r.content![0].text, isError: r.isError === true });
      }
      return { tools, answers };
    } finally { child.kill(); }
  };

  const plain = await serve({}, [{ let_go: [{ chat: 'Test/x' }] }]);
  assert.ok(!plain.tools.includes('sort_chats'));
  assert.equal(plain.answers[0].isError, true);
  assert.equal(readFileSync(outbox, 'utf8'), '');

  const judge = await serve({ OFFICE_SORT: '["Test/jai-house","Test/old-test"]' }, [
    { let_go: [{ chat: 'Test/someone-else' }] },
    { keep: [{ chat: 'Test/jai-house' }], let_go: [{ chat: 'Test/jai-house' }] },
    { keep: [{ chat: 'Test/jai-house', why: 'comes back' }], let_go: [{ chat: 'Test/old-test' }] },
  ]);
  assert.ok(judge.tools.includes('sort_chats'));
  assert.deepEqual(judge.answers.map((a) => a.isError), [true, true, false]);
  assert.match(judge.answers[0].text, /not on the list/);
  const lines = readFileSync(outbox, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 1, 'only the call that named listed chats, each once, is written down');
  assert.deepEqual([lines[0].type, lines[0].keep, lines[0].let_go], ['sort', [{ chat: 'Test/jai-house', why: 'comes back' }], [{ chat: 'Test/old-test', why: '' }]]);
});
