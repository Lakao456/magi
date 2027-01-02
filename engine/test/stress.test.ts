// What an outside stress test found on 2 Jan 2027 (another vendor's agent, told to break the engine), kept from coming
// back. Each test here is one confirmed finding: ids short enough to repeat, a chat that opened slower as the office's
// history grew, a STOP folder no "resume" could lift, reviews left open for good, limits that lost track of the day or
// of a raised limit, and the smaller slips beside them.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import type { TurnRequest } from '../src/adapters/adapter.ts';
import { FakeAdapter } from '../src/adapters/fake.ts';
import { Engine } from '../src/engine.ts';
import { Host } from '../src/host.ts';
import { claudeFolderFor, describePack, packChat, unpackChat } from '../src/pack.ts';
import { newId } from '../src/store.ts';
import type { Guard, Review } from '../src/types.ts';
import { bench, msg } from './helpers.ts';

// Conversations are looked for under a folder of this test's own, never the owner's.
process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'office-claude-'));
process.env.CODEX_HOME = mkdtempSync(join(tmpdir(), 'office-codex-'));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const reviews = (b: ReturnType<typeof bench>) => b.office.store.rows<Review>('SELECT * FROM reviews ORDER BY created_at');

test('an id is long enough never to repeat, and the chat read has an index to use', () => {
  assert.match(newId('msg'), /^msg_[0-9a-f]{16}$/);
  const b = bench();
  for (const column of ['origin_run_id', 'run_id', 'from_id']) {
    const plan = b.office.store.db.prepare(`EXPLAIN QUERY PLAN SELECT * FROM messages WHERE ${column} = ?`).all('x') as Array<{ detail: string }>;
    assert.match(plan.map((p) => p.detail).join(' '), /USING INDEX/, `looking messages up by ${column} reads an index, not every message`);
  }
  b.office.close();
});

test('a folder called STOP: an empty one is lifted by resume, a full one is named and nothing is half done', async () => {
  const b = bench();
  const a = b.hire('a', 'claude');
  const stop = join(b.home, 'STOP');
  mkdirSync(stop);
  assert.equal(b.office.stopped(), true);
  b.office.send(a.id, 'go');
  await b.office.idle();
  assert.equal(b.turns.a, undefined, 'nothing runs while STOP is there');
  writeFileSync(join(stop, 'note.txt'), 'kept');
  b.office.store.setMeta('stopped', '1');
  assert.throws(() => b.office.resumeAll(), /There is a folder called STOP in .+ not empty\. Move it away, then resume\./);
  assert.equal(b.office.store.meta('stopped'), '1', 'a resume that could not lift the stop changes nothing');
  assert.ok(existsSync(join(stop, 'note.txt')), 'what is in the folder is never deleted');
  rmSync(join(stop, 'note.txt'));
  b.office.resumeAll();
  assert.equal(b.office.stopped(), false);
  await b.office.idle();
  assert.equal(b.turns.a, 1);
  b.office.close();
});

test('a project folder replaced by a file is caught before a turn is spent on it', async () => {
  const b = bench();
  const a = b.hire('a', 'claude');
  rmSync(b.folder, { recursive: true });
  writeFileSync(b.folder, 'not a folder');
  b.office.send(a.id, 'go');
  await b.office.idle();
  assert.equal(b.turns.a, undefined);
  assert.equal(b.office.store.runsOf(a.id).length, 0);
  const e = b.office.store.employee(a.id)!;
  assert.equal(e.status, 'blocked');
  assert.match(e.statusNote ?? '', /The project folder is not a folder any more/);
  assert.deepEqual(b.office.status().guards.map((g) => g.kind), ['blocked']);
  b.office.close();
});

test('a review asked for twice leaves nothing open, and a verdict lands on the review it was given for', async () => {
  const ask = (title: string) => ({ type: 'review', title, files: [], reviewer: 'lead' });
  const b = bench({
    w: (n) => (n === 1 ? { out: [ask('Draft 1'), ask('Draft 1')], text: 'asked twice' } : { text: 'noted' }),
    lead: () => ({ text: 'APPROVED\nLooks good.' }),
  });
  const lead = b.hire('lead', 'claude', null, { tier: 'manager' });
  const w = b.hire('w', 'claude', lead);
  const first = b.office.send(w.id, 'Work.');
  await b.office.idle(5000);
  assert.deepEqual(b.mail("kind = 'review_request'").map((m) => m.state), ['handled', 'dropped']);
  assert.deepEqual(reviews(b).map((r) => `${r.title}:${r.state}`), ['Draft 1:approved'], 'the repeat that was not delivered opened no review');
  assert.equal(b.office.store.openReviews().length, 0);

  // A later review in the same task gets its own verdict: there is no left-over to take it.
  b.plays.w = (n) => (n === 3 ? { out: [ask('Draft 2')], text: 'asked again' } : { text: 'noted' });
  b.plays.lead = () => ({ text: 'REJECTED\nDraft 2 misses the brief.' });
  b.office.store.insert('messages', { ...first, id: newId('msg'), body: 'Now draft 2.', state: 'queued', runId: null, attempts: 0, deliveredAt: null, handledAt: null, createdAt: b.clock.t + 1 });
  await b.office.idle(5000);
  assert.deepEqual(reviews(b).map((r) => `${r.title}:${r.state}`), ['Draft 1:approved', 'Draft 2:rejected']);
  b.office.close();
});

test('a review asked for in a task the owner stopped is not left open', async () => {
  const b = bench({ w: () => ({ out: [{ type: 'review', title: 'Draft 1', files: [], reviewer: 'lead' }], text: 'asked' }), lead: () => ({ text: 'APPROVED' }) });
  const lead = b.hire('lead', 'claude', null, { tier: 'manager' });
  const w = b.hire('w', 'claude', lead);
  const m = b.office.send(w.id, 'Work.');
  b.office.store.stopThread(m.threadId);
  await b.office.idle(5000);
  assert.deepEqual(b.mail("kind = 'review_request'").map((x) => x.state), ['dropped']);
  assert.equal(reviews(b).length, 0);
  b.office.close();
});

test('a review asked for with nothing to answer to is found again by its reviewer\'s verdict', async () => {
  // The turn was started by a report, which nobody answers: the review and its request must still share a task.
  const b = bench({ w: () => ({ out: [{ type: 'review', title: 'Cut 3', files: [], reviewer: 'lead' }], text: '' }), lead: (n) => (n === 1 ? { out: [msg('w', 'report', 'FYI: the plates are in.')], text: '' } : { text: 'APPROVED' }) });
  const lead = b.hire('lead', 'claude', null, { tier: 'manager' });
  b.hire('w', 'claude', lead);
  b.office.send(lead.id, 'Tell w the plates are in.');
  await b.office.idle(5000);
  assert.deepEqual(reviews(b).map((r) => `${r.title}:${r.state}`), ['Cut 3:approved']);
  b.office.close();
});

test('someone archived from a terminal while their turn runs sends no mail and asks for no review', async () => {
  const b = bench({ worker: () => ({ delayMs: 300, out: [msg('boss', 'report', 'Sent after leaving.'), { type: 'review', title: 'My draft', files: [], reviewer: 'boss' }], text: 'A last answer.' }) });
  const boss = b.hire('boss', 'claude', null, { tier: 'manager' });
  const worker = b.hire('worker', 'claude', boss);
  b.office.pauseEmployee(boss.id);
  b.office.send(worker.id, 'Start.');
  b.office.tick();
  await sleep(50);
  const terminal = b.client();   // "office archive worker" typed beside the open window is this
  terminal.archive(worker.id);
  terminal.close();
  await sleep(600);              // the turn ends before the owner's next look
  const run = b.office.store.runsOf(worker.id)[0];
  assert.equal(run.status, 'ok');
  assert.equal(run.text, 'A last answer.', 'what the turn said is kept in its record');
  assert.deepEqual(b.mail('from_id = ?', worker.id), []);
  assert.equal(b.office.store.openReviews().filter((r) => r.requesterId === worker.id).length, 0);
  b.office.close();
});

/** Ask the office for permission the way a session's tool server does, and give back the connection's answer. */
function ask(req: TurnRequest, tool: string, input: object): Promise<string> {
  return new Promise((resolve) => {
    let buf = '';
    const sock = connect(req.toolEnv.OFFICE_SOCKET);
    sock.setEncoding('utf8');
    sock.on('connect', () => sock.write(JSON.stringify({ type: 'approve', run: req.toolEnv.OFFICE_RUN, tool, input }) + '\n'));
    sock.on('data', (d: string) => { buf += d; if (buf.includes('\n')) { resolve(JSON.parse(buf.slice(0, buf.indexOf('\n'))).behavior); sock.destroy(); } });
    sock.on('error', () => resolve('error'));
  });
}

test('the line beside an employee: the next request still waiting, then the pause that was asked for', async () => {
  const answers: string[] = [];
  const b = bench({ dev: () => ({ work: async (req) => { answers.push(...await Promise.all([ask(req, 'Bash', { command: 'make one' }), ask(req, 'Bash', { command: 'make two' })])); }, text: 'ok' }) }, { approvalWaitMs: 60_000 });
  const dev = b.hire('dev', 'claude', null, { permission: 'edit_run' });
  const note = () => b.office.store.employee(dev.id)!.statusNote ?? '';
  b.office.send(dev.id, 'Build it.');
  b.office.tick();
  for (let i = 0; i < 100 && b.office.store.openApprovals().length < 2; i++) await sleep(20);
  const [one, two] = b.office.store.openApprovals();
  assert.ok(one && two, 'both requests are put to the owner');
  b.office.pauseEmployee(dev.id);
  b.office.decide(one.id, 'allow');
  assert.match(note(), /^Waiting for your yes or no\. Bash: make two/, 'answering one request does not hide the other');
  b.office.decide(two.id, 'deny');
  assert.equal(note(), 'Pauses when this turn ends.', 'the pause that was asked for is said again');
  await b.office.idle(5000);
  assert.deepEqual(answers, ['allow', 'deny']);
  assert.equal(b.office.store.employee(dev.id)!.status, 'paused');
  b.office.close();
});

test('a data folder with a long path still takes permission requests', async () => {
  const home = join(mkdtempSync(join(tmpdir(), 'office-long-')), 'x'.repeat(110));
  mkdirSync(join(home, 'project'), { recursive: true });
  const errors: string[] = [];
  const seen: TurnRequest[] = [];
  const answers: string[] = [];
  const claude = new FakeAdapter('claude', (req) => { seen.push(req); return { work: async (r) => { answers.push(await ask(r, 'Bash', { command: 'ls' })); }, text: 'ok' }; });
  // Not the temp folder's top, where a session kept to its project may still write: a folder of the office's own.
  const root = join(realpathSync(mkdtempSync(join(tmpdir(), 'office-sr-'))), 'r');
  const office = new Engine({ home, socketRoot: root, adapters: { claude, codex: new FakeAdapter('codex', () => ({ text: 'ok' })) }, config: { retryDelayMs: 0, callTimeoutMs: 5000, approvalWaitMs: 60_000 } });
  office.on('event', (ev: { type: string; error?: string }) => { if (ev.type === 'engine.error') errors.push(String(ev.error)); });
  const project = office.createProject({ name: 'Long', folder: join(home, 'project'), brief: '' });
  const dev = office.addEmployee({ projectId: project.id, name: 'dev', title: 'dev', vendor: 'claude', managerId: null, permission: 'edit_run' });
  office.send(dev.id, 'List it.');
  office.tick();
  for (let i = 0; i < 100 && !office.store.openApprovals().length; i++) await sleep(20);
  const [request] = office.store.openApprovals();
  assert.ok(request, 'the request reached the office');
  office.decide(request.id, 'allow');
  await office.idle(5000);
  assert.deepEqual(errors, []);
  assert.deepEqual(answers, ['allow']);
  const socket = seen[0].toolEnv.OFFICE_SOCKET;
  assert.ok(Buffer.byteLength(socket) <= 103, 'the session is given a path a socket can have');
  assert.ok(!socket.startsWith(home), 'which is outside the long data folder');
  assert.ok(socket.startsWith(`${root}/run/`), 'in the folder the office keeps for it');
  assert.equal(statSync(root).mode & 0o777, 0o700, 'which only this user can open');
  assert.ok(seen[0].protect?.includes(`Write(/${root}/**)`), 'and which no employee may write in: whoever replaces the socket answers for the owner');
  mkdirSync(join(root, 'p'));
  assert.throws(() => office.createProject({ name: 'Inside', folder: join(root, 'p'), brief: '' }), /own connections/);
  office.close();
  assert.equal(existsSync(dirname(socket)), false, 'and its folder goes when the office closes');
});

test('a conversation record with no whole line in it is packed as no record', async () => {
  const LINE = '{"type":"assistant","message":"kept"}';
  const packed = async (content: string) => {
    const b = bench({ dev: () => ({ text: 'Hello' }) });
    const dev = b.hire('dev', 'claude');
    b.office.send(dev.id, 'Hi');
    await b.office.idle(5000);
    const session = randomUUID();
    const dir = join(process.env.CLAUDE_CONFIG_DIR!, 'projects', claudeFolderFor(b.project.folder));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${session}.jsonl`), content);
    b.office.store.update('employees', dev.id, { sessionId: session });
    const r = await packChat(b.office, dev.id, join(b.home, 'chat.magi'));
    return { b, r, said: await describePack(r.file) };
  };
  const whole = await packed(`${LINE}\n${LINE}\n`);
  assert.deepEqual([whole.r.record, whole.r.lost, whole.said.record?.bytes], [true, false, 2 * (LINE.length + 1)]);
  whole.b.office.close();
  for (const content of [LINE, '']) {
    const { b, r, said } = await packed(content);
    assert.deepEqual([r.record, r.lost, said.record], [false, true, null], 'whoever packs is told the record is missing');
    const e = await unpackChat(b.office, r.file, { projectId: b.project.id, name: 'carried' });
    assert.deepEqual([e.forkFrom, e.sessionId], [null, null], 'and the unpacked chat does not carry on from an empty record');
    b.office.close();
  }
});

test('a daily limit knows which day it is where the clocks go forward at midnight', async () => {
  const before = process.env.TZ;
  process.env.TZ = 'Europe/London';
  try {
    const b = bench();
    b.office.store.update('projects', b.project.id, { dailyCallBudget: 1 });
    const a = b.hire('a', 'claude');
    const open = () => b.office.status().guards.filter((g) => g.kind === 'budget');
    b.clock.t = new Date(2027, 2, 28, 12, 0, 0).getTime();   // the Sunday the clocks change
    b.office.send(a.id, 'one'); await b.office.idle();
    b.office.send(a.id, 'two'); await b.office.idle();
    assert.match(open()[0]?.pairKey ?? '', /:2027-03-28$/);
    b.office.resolveGuard(open()[0].id, 'stop'); await b.office.idle();
    assert.equal(b.turns.a, 1);
    b.clock.t = new Date(2027, 2, 29, 12, 0, 0).getTime();
    await b.office.idle();
    assert.equal(b.turns.a, 2, 'a new day: what waited runs');
    b.office.send(a.id, 'three'); await b.office.idle();
    assert.equal(b.turns.a, 2);
    assert.deepEqual(open().map((g) => g.pairKey?.slice(-10)), ['2027-03-29'], 'and the new day\'s limit is asked about as its own');
    b.office.close();
  } finally {
    if (before === undefined) delete process.env.TZ; else process.env.TZ = before;
  }
});

test('"until tomorrow" is an answer about one limit: raise the limit and the new one is asked about', async () => {
  const b = bench({}, { vendorDailyCalls: { claude: 1, codex: 0 } });
  const host = new Host(b.office);
  const a = b.hire('a', 'claude');
  const open = () => b.office.status().guards.filter((g) => g.kind === 'budget');
  b.office.send(a.id, 'one'); await b.office.idle();
  b.office.send(a.id, 'two'); await b.office.idle();
  b.office.resolveGuard(open()[0].id, 'stop'); await b.office.idle();
  assert.deepEqual([b.turns.a, open().length], [1, 0], 'the mail waits and the question is not put again');
  b.office.send(a.id, 'three'); await b.office.idle();
  assert.equal(open().length, 0, 'not for more mail either, while the limit is the one that was answered');
  // The settings page raises the limit. (The bench holds its limits as overrides, so the override is raised with it.)
  (b.office as unknown as { configOver: { vendorDailyCalls: unknown } }).configOver.vendorDailyCalls = { claude: 2, codex: 0 };
  host.call('setSettings', [{ vendorDailyCalls: { claude: 2 } }]);
  await b.office.idle();
  assert.equal(b.turns.a, 2, 'one more turn fits under the raised limit, and takes what waited');
  b.office.send(a.id, 'four'); await b.office.idle();
  assert.deepEqual([b.turns.a, open().length], [2, 1], 'and at the new limit the owner is asked, not left guessing');
  b.office.close();
});

test('one name spelled two ways is one name, and a message of nothing visible is empty', () => {
  const b = bench();
  const host = new Host(b.office);
  // "é" as one character, and as an "e" with the accent after it. They look the same on every screen.
  const one = `Caf${String.fromCharCode(0xe9)}`, two = `Cafe${String.fromCharCode(0x301)}`;
  mkdirSync(join(b.home, 'cafe'));
  mkdirSync(join(b.home, 'cafe2'));
  b.office.createProject({ name: two, folder: join(b.home, 'cafe'), brief: '' });
  assert.equal(b.office.store.projects().at(-1)!.name, one, 'a name is kept in one spelling');
  assert.throws(() => b.office.createProject({ name: one, folder: join(b.home, 'cafe2'), brief: '' }), /There is already a project called/);
  assert.throws(() => host.call('newProject', [{ name: two, folder: join(b.home, 'cafe2') }]), /There is already a project called/);
  assert.throws(() => b.office.updateProject(b.project.id, { name: one }), /There is already a project called/);

  const a = b.hire('a', 'claude');
  const unseen = String.fromCharCode(0x202e, 0x200b);   // a direction mark and a space of no width
  assert.throws(() => b.office.send(a.id, unseen), /The message is empty/);
  assert.throws(() => host.call('send', [a.id, unseen, []]), /Fill in the message first/);
  assert.equal(b.mail('to_id = ?', a.id).length, 0);
  b.office.close();
});

// ------------------------------------------------------------------ the second half of the same report

test('the same words are a repeat only when sent twice by hand in one task', async () => {
  {
    const b = bench({ a: () => ({ out: Array.from({ length: 5 }, () => msg('b', 'note', 'Same alert.')), text: 'sent' }) });
    const a = b.hire('a', 'claude'), to = b.hire('b', 'codex');
    b.office.send(a.id, 'Go.');
    await b.office.idle();
    assert.deepEqual(b.mail('from_id = ? AND to_id = ?', a.id, to.id).map((m) => m.state), ['handled', 'dropped', 'dropped', 'dropped', 'dropped'],
      'five copies in one turn arrive once, not every other time');
    b.office.close();
  }
  {
    const b = bench({ a: () => ({ out: [msg('b', 'report', 'See the attached render.', ['/tmp/shot_010.png']), msg('b', 'report', 'See the attached render.', ['/tmp/shot_020.png'])], text: 'sent two' }) });
    const a = b.hire('a', 'claude'), to = b.hire('b', 'codex');
    b.office.send(a.id, 'Send both renders.');
    await b.office.idle();
    assert.deepEqual(b.mail('from_id = ? AND to_id = ?', a.id, to.id).map((m) => m.state), ['handled', 'handled'], 'the same words about another file are another message');
    b.office.close();
  }
  {
    const b = bench({
      lead: (n) => (n === 1 ? { out: [msg('w', 'instruction', 'Task one: rename the files.')], text: 'gave task one' }
        : n === 2 ? { out: [msg('w', 'instruction', 'Task two: delete the temp folder.')], text: 'gave task two' } : { text: 'heard back' }),
      w: () => ({ text: 'Done.' }),
    });
    const lead = b.hire('lead', 'claude', null, { tier: 'manager' });
    const w = b.hire('w', 'codex', lead);
    b.office.send(lead.id, 'Run both tasks, one after the other.');
    await b.office.idle();
    assert.deepEqual(b.mail('from_id = ? AND to_id = ?', w.id, lead.id).map((m) => `${m.body} ${m.state}`), ['Done. handled', 'Done. handled'], 'two tasks answered "Done." are two answers');
    assert.equal(b.turns.lead, 3, 'and the manager is woken for the second one too');
    b.office.close();
  }
  {
    const b = bench({
      w: (n) => (n <= 2 ? { out: [{ type: 'review', title: `Scene ${n} layout`, files: [], reviewer: 'lead' }], text: 'asked for a review' } : { text: 'saw a verdict' }),
      lead: () => ({ text: 'APPROVED' }),
    });
    const lead = b.hire('lead', 'claude', null, { tier: 'manager' });
    const w = b.hire('w', 'codex', lead);
    b.office.send(w.id, 'Finish scene 1 and get it reviewed.');
    await b.office.idle();
    b.office.send(w.id, 'Now scene 2, and get that reviewed too.');
    await b.office.idle();
    assert.deepEqual(b.mail("from_id = ? AND to_id = ? AND kind = 'verdict'", lead.id, w.id).map((m) => m.state), ['handled', 'handled'], 'two reviews both approved are two verdicts');
    assert.deepEqual(reviews(b).map((r) => r.state), ['approved', 'approved']);
    b.office.close();
  }
  {
    const b = bench({ a: () => ({ out: [msg('b', 'report', 'Done.')], text: 'told b' }) });
    const a = b.hire('a', 'claude'), to = b.hire('b', 'codex');
    b.office.send(a.id, 'Task one.');
    await b.office.idle();
    b.office.send(a.id, 'Task two.');
    await b.office.idle();
    assert.deepEqual(b.mail('from_id = ? AND to_id = ?', a.id, to.id).map((m) => m.state), ['handled', 'handled'], 'the same words sent by hand in another task are not a repeat either');
    b.office.close();
  }
});

test('a turn whose end cannot be written down leaves its mail waiting, never marked as being read for good', async () => {
  const b = bench();
  const a = b.hire('a', 'claude');
  const errors: string[] = [];
  b.office.on('event', (ev: { type: string; error?: string }) => { if (ev.type === 'engine.error') errors.push(String(ev.error)); });
  const inner = b.office as unknown as { ingest: (...args: unknown[]) => Set<string> };
  const real = inner.ingest;
  inner.ingest = () => { throw new Error('the disk is full'); };
  const m = b.office.send(a.id, 'Work.');
  await b.office.idle(5000);
  assert.equal(errors.length, 1, 'the owner is told');
  assert.equal(b.office.store.message(m.id)!.state, 'queued', 'the mail is back in the queue');
  assert.deepEqual(b.office.store.runsOf(a.id).map((r) => r.status), ['interrupted'], 'the turn is closed, not left running');
  assert.equal(b.office.store.employee(a.id)!.status, 'interrupted');
  assert.equal(b.mail("to_id = 'user'").length, 0, 'and half an ending is no ending: its answer was not posted');
  inner.ingest = real;
  b.office.resumeEmployee(a.id);
  await b.office.idle(5000);
  assert.equal(b.office.store.message(m.id)!.state, 'handled', 'a resume runs it');

  // The same leftover found at the next start, when the program died before it could tidy up.
  const again = b.office.send(a.id, 'More work.');
  b.office.store.setMessage(again.id, { state: 'delivered', deliveredAt: b.clock.t });
  b.office.close();
  const office = b.reopen();
  assert.equal(office.store.message(again.id)!.state, 'queued');
  assert.equal(office.store.employee(a.id)!.status, 'interrupted', 'its reader waits for the owner: nothing re-runs by itself');
  assert.equal(office.tick().started, 0);
  office.close();
});

test('an outbox line that is not an object is skipped, and the lines after it still count', async () => {
  const b = bench({ a: () => ({ out: [null as never, 5 as never, [] as never, msg('b', 'note', 'Still here.')], text: 'sent' }) });
  const a = b.hire('a', 'claude'), to = b.hire('b', 'codex');
  const errors: string[] = [];
  b.office.on('event', (ev: { type: string; error?: string }) => { if (ev.type === 'engine.error') errors.push(String(ev.error)); });
  b.office.send(a.id, 'Go.');
  await b.office.idle(5000);
  assert.deepEqual(errors, []);
  assert.deepEqual(b.office.store.runsOf(a.id).map((r) => r.status), ['ok']);
  assert.deepEqual(b.mail('from_id = ? AND to_id = ?', a.id, to.id).map((m) => `${m.body} ${m.state}`), ['Still here. handled']);
  b.office.close();
});

test('the office keeps its own folders, a NUL is not the end of a message, and one wake-up carries a bounded amount', async () => {
  const b = bench();
  mkdirSync(join(b.home, 'remote', 'x'), { recursive: true });
  assert.throws(() => b.office.createProject({ name: 'Inside', folder: join(b.home, 'remote', 'x'), brief: '' }), /own records/);

  const a = b.hire('a', 'claude');
  const m = b.office.send(a.id, `before${String.fromCharCode(0)}after`);
  assert.equal(b.office.store.message(m.id)!.body, `before${String.fromCharCode(0xfffd)}after`, 'what comes after it is still there when the message is read back');
  await b.office.idle();

  const big = b.hire('big', 'codex');
  const sent = [1, 2, 3].map((n) => b.office.send(big.id, `${n} ${'x'.repeat(120 * 1024)}`));
  await b.office.idle();
  const runs = sent.map((s) => b.office.store.message(s.id)!.runId);
  assert.equal(b.turns.big, 2, 'three long messages are read in two turns');
  assert.ok(runs[0] === runs[1] && runs[1] !== runs[2], 'two that fit together, then the third');
  assert.deepEqual(sent.map((s) => b.office.store.message(s.id)!.state), ['handled', 'handled', 'handled']);

  assert.equal(b.office.store.tx(() => b.office.store.tx(() => 7)), 7, 'a step inside a step is one step');
  b.office.close();
});

test('"allow" on a burst lifts the burst check only: the round cap is still asked about', async () => {
  // The shipped numbers: six messages a task between two people, twelve in ten minutes. Twenty notes in one turn.
  const b = bench({ a: (n) => (n === 1 ? { out: Array.from({ length: 20 }, (_, i) => msg('b', 'note', `burst ${i + 1}`)), text: 'burst sent' } : { text: 'ok' }) });
  const a = b.hire('a', 'claude'), to = b.hire('b', 'codex');
  b.office.send(a.id, 'Trigger the burst.');
  await b.office.idle();
  const through = () => b.mail("state NOT IN ('held', 'dropped') AND from_id = ? AND to_id = ?", a.id, to.id).length;
  const open = () => b.office.status().guards as Guard[];
  let burst = false;
  for (let i = 0; i < 12 && !burst; i++) {
    const g = open().find((x) => x.kind === 'pair_rate') ?? open()[0];
    if (!g) break;
    burst = g.kind === 'pair_rate';
    b.office.resolveGuard(g.id, 'allow');
    await b.office.idle();
  }
  assert.ok(burst, 'the burst question came up');
  assert.ok(through() < 20, `a yes to the burst is not a yes to the round cap, and all ${through()} went through on it`);
  assert.ok(open().some((g) => g.kind === 'round_cap'), 'the rest waits on the round cap, which is its own question');
  b.office.close();
});

test('stop and resume in one breath: the employee is not left paused once its cut turn ends', async () => {
  const b = bench({ a: (n) => (n === 1 ? { hang: true } : { text: 'done after resume' }) }, { callTimeoutMs: 60_000 });
  const a = b.hire('a', 'claude');
  const m = b.office.send(a.id, 'Long job.');
  b.office.tick();
  b.office.stopEmployee(a.id);
  b.office.resumeEmployee(a.id);
  await b.office.idle(5000);
  assert.equal(b.office.store.employee(a.id)!.status, 'idle');
  assert.equal(b.office.store.message(m.id)!.state, 'handled');
  assert.equal(b.turns.a, 2);
  b.office.close();
});

test('turns that arrive inside an unpacked chat are history, not calls made today', async () => {
  const b = bench({}, { vendorDailyCalls: { claude: 5, codex: 5 } });
  const existing = b.hire('existing', 'claude');
  const file = join(b.home, 'chat.magi');
  writeFileSync(file, gzipSync(JSON.stringify({
    format: 'magi-chat', version: 1, packedAt: b.clock.t,
    employee: { name: 'imported', title: 'Imported', description: '', vendor: 'claude', model: 'opus', effort: 'medium', tier: 'worker' },
    project: 'OtherMac', record: null, mail: [],
    runs: Array.from({ length: 10 }, (_, i) => ({ status: 'ok', error: null, text: `old turn ${i}`, startedAt: b.clock.t - (10 - i) * 1000, endedAt: b.clock.t - (10 - i) * 1000 + 100, usage: null })),
  }) + '\n'));
  const e = await unpackChat(b.office, file, { projectId: b.project.id });
  assert.equal(b.office.store.runsOf(e.id).length, 10, 'the history is there to read');
  assert.equal(b.office.status().vendors.find((v) => v.vendor === 'claude')!.callsToday, 0, 'and none of it is counted as a call made here today');
  b.office.send(existing.id, 'Please work.');
  await b.office.idle();
  assert.equal(b.turns.existing, 1);
  assert.deepEqual(b.office.status().guards, []);
  b.office.close();
});

test('a caller that never finishes its sentence is let go when the office closes', async () => {
  const b = bench();
  (b.office as unknown as { listen(): void }).listen();
  const sock = connect(b.office.socketPath);
  await new Promise((r, no) => { sock.once('connect', r); sock.once('error', no); });
  sock.write('{"half":');
  await sleep(30);
  const closed = new Promise<boolean>((r) => { sock.once('close', () => r(true)); setTimeout(() => r(false), 2000).unref(); });
  b.office.close();
  assert.equal(await closed, true);
});

test('a start lock left behind by a program that is gone does not keep the office shut', () => {
  const b = bench();
  b.office.close();
  const lock = join(b.home, 'engine.lock');
  const other = process.ppid;   // a process that is certainly alive and is not this one
  let born = '';
  try { born = execFileSync('ps', ['-o', 'lstart=', '-p', String(other)], { encoding: 'utf8' }).trim(); } catch { /* cannot be asked here */ }

  writeFileSync(lock, `${other}\n`);
  assert.throws(() => b.reopen(), /already running in another program/, 'a lock in the older form, held by a live process, still holds');
  if (born) {
    writeFileSync(lock, `${other}\n${born}\n`);
    assert.throws(() => b.reopen(), /already running in another program/, 'a live process that started when the lock says is the holder');
    // The same number, but the program that wrote the lock started at another moment: the number was handed out again.
    writeFileSync(lock, `${other}\nMon Jan  1 00:00:00 2001\n`);
    const office = b.reopen();
    assert.equal(office.runningElsewhere(), null);
    office.close();
  }
  writeFileSync(lock, '999999\n');
  b.reopen().close();
});

test('a terminal chat: a bad line is skipped, and mail that cannot be written down is not posted again at every tick', async () => {
  const b = bench();
  const dev = b.hire('dev', 'claude'), other = b.hire('other', 'codex');
  const errors: string[] = [];
  b.office.on('event', (ev: { type: string; error?: string }) => { if (ev.type === 'engine.error') errors.push(String(ev.error)); });
  b.office.startRemote(dev.id, 'terminal');
  const outbox = join(b.home, 'remote', dev.id, 'outbox.jsonl');
  const from = (body: string) => b.mail('from_id = ? AND to_id = ? AND body = ?', dev.id, other.id, body).length;

  appendFileSync(outbox, `null\n${JSON.stringify(msg('other', 'note', 'From the terminal.'))}\n`);
  for (let i = 0; i < 3; i++) b.office.tick();
  await b.office.idle(5000);
  assert.deepEqual(errors, [], 'a line that is not an object stops nothing');
  assert.equal(from('From the terminal.'), 1);
  assert.equal(b.turns.other, 1, 'and everyone else still gets their turns');

  const inner = b.office as unknown as { ingest: (...args: unknown[]) => Set<string> };
  const real = inner.ingest;
  inner.ingest = function (this: unknown, ...args: unknown[]) { real.apply(this, args); throw new Error('the disk is full'); };
  appendFileSync(outbox, `${JSON.stringify(msg('other', 'note', 'Second.'))}\n`);
  for (let i = 0; i < 4; i++) b.office.tick();
  assert.equal(from('Second.'), 0, 'what could not be written down whole is not posted at all, let alone once a tick');
  assert.equal(errors.length, 1, 'and the owner is told once');
  inner.ingest = real;
  b.office.tick();
  assert.equal(from('Second.'), 1, 'it arrives once, when the reading works again');
  b.office.close();
});
