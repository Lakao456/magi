// The office, end to end, with stand-in employees. No model is called and nothing costs anything.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Engine } from '../src/engine.ts';
import { bench, msg } from './helpers.ts';

const bodies = (ms: Array<{ body: string }>) => ms.map((m) => m.body);

test('two employees talk in both directions, and the owner sees the answers', async () => {
  const b = bench({
    alice: (n) => (n === 1 ? { out: [msg('bob', 'question', 'What is the number?')], text: 'I asked bob.' } : { text: 'Bob says 42.' }),
    bob: (n) => (n === 1 ? { text: '42' } : n === 2 ? { out: [msg('alice', 'question', 'Which colour?')], text: 'I asked alice.' } : { text: 'Alice says green.' }),
  });
  const alice = b.hire('alice', 'claude');
  const bob = b.hire('bob', 'codex');

  b.office.send(alice.id, 'Find out the number from bob.');
  await b.office.idle();
  assert.deepEqual(bodies(b.mail("to_id = 'user'")), ['I asked bob.', 'Bob says 42.']);
  const answer = b.mail('from_id = ? AND to_id = ?', bob.id, alice.id)[0];
  assert.equal(answer.kind, 'answer');
  assert.equal(answer.auto, true);
  assert.equal(answer.state, 'handled');
  assert.match(b.codex.calls[0].prompt, /question from alice/);
  assert.match(b.codex.calls[0].prompt, /delivered to alice as an answer/);
  assert.match(b.claude.calls[1].prompt, /answer from bob/);

  // and the other way round
  b.plays.alice = () => ({ text: 'green' });
  b.office.send(bob.id, 'Find out the colour from alice.');
  await b.office.idle();
  assert.deepEqual(bodies(b.mail("to_id = 'user' AND from_id = ?", bob.id)), ['I asked alice.', 'Alice says green.']);
  assert.equal(b.mail('from_id = ? AND to_id = ? AND kind = ?', alice.id, bob.id, 'answer')[0].body, 'green');
  assert.equal(b.office.status().guards.length, 0);
});

test('three levels: owner to lead to writer and critic, and back up', async () => {
  const b = bench({
    lead: (n) => [
      { out: [msg('writer', 'instruction', 'Write the draft.')], text: 'Started.' },
      { out: [msg('critic', 'instruction', 'Review the draft.')], text: 'Draft is in. Sent to the critic.' },
      { out: [msg('writer', 'instruction', 'Fix the two problems.')], text: 'Two problems. Back to the writer.' },
      { text: 'Done. The final draft is ready.' },
    ][n - 1],
    writer: (n) => ({ text: n === 1 ? 'Draft written.' : 'Both fixed.' }),
    critic: () => ({ text: 'Two problems: A and B.' }),
  });
  const lead = b.hire('lead', 'claude');
  const writer = b.hire('writer', 'claude', lead);
  const critic = b.hire('critic', 'codex', lead, { permission: 'read_only' });

  b.office.send(lead.id, 'Get me a reviewed draft.');
  await b.office.idle();

  assert.deepEqual([...b.claude.calls, ...b.codex.calls].map((c) => c.employee).sort(), ['critic', 'lead', 'lead', 'lead', 'lead', 'writer', 'writer']);
  assert.equal(b.mail("to_id = 'user'").at(-1)!.body, 'Done. The final draft is ready.');
  assert.deepEqual(bodies(b.mail('to_id = ? AND auto = 1', lead.id)), ['Draft written.', 'Two problems: A and B.', 'Both fixed.']);
  assert.equal(b.mail("state NOT IN ('handled','delivered')").length, 0, 'every message was read');
  assert.equal(b.office.status().guards.length, 0);
  // one thread from top to bottom
  assert.equal(new Set(b.mail().map((m) => m.threadId)).size, 1);
  assert.match(b.codex.calls[0].prompt, /instruction from lead/);
  assert.equal(b.office.store.employee(writer.id)!.sessionTurns, 2);
  assert.equal(b.office.store.employee(critic.id)!.sessionTurns, 1);
});

test('the handbook names manager, reports and who may be messaged', async () => {
  let seen = '';
  const b = bench({ writer: (_n, req) => { seen = req.handbook; return { text: 'ok' }; } });
  const lead = b.hire('lead', 'claude');
  const writer = b.hire('writer', 'claude', lead);
  b.hire('critic', 'codex', lead);
  b.hire('intern', 'codex', writer);
  b.office.send(writer.id, 'hello');
  await b.office.idle();
  assert.match(seen, /You are writer/);
  assert.match(seen, /Your manager: lead \(lead\)\. Your reports: intern \(intern\)\. Your peers: critic \(critic\)\./);
  assert.match(seen, /You may message only: lead, intern, critic\./);
  assert.match(seen, /Never open, print, copy or move login or token files/);
  assert.ok(existsSync(join(b.folder, 'OFFICE.md')), 'the shared notes file was made');
});

test('a message to someone outside the allowed list is refused, and the sender is told', async () => {
  const b = bench({ intern: () => ({ out: [msg('lead', 'note', 'Psst, boss of my boss.'), msg('owner', 'note', 'Hello owner.')], text: 'sent' }) });
  const lead = b.hire('lead', 'claude');
  const writer = b.hire('writer', 'claude', lead);
  const intern = b.hire('intern', 'codex', writer);
  b.office.send(intern.id, 'Do a thing.');
  await b.office.idle();
  assert.equal(b.mail('from_id = ? AND to_id = ?', intern.id, lead.id).length, 0);
  assert.equal(b.mail("from_id = ? AND to_id = 'user' AND auto = 0", intern.id).length, 0);
  const note = b.mail("from_id = 'office' AND to_id = ?", intern.id)[0];
  assert.match(note.body, /you may not message lead, owner/);
  assert.equal(note.passive, true, 'the note does not cost a turn by itself');
  assert.equal(b.turns.intern, 1);
});

test('a loop between two employees is stopped at the round cap, and the owner decides', async () => {
  const b = bench({
    ping: (n) => ({ out: [msg('pong', 'instruction', `Again, round ${n}.`)], text: `ping turn ${n}` }),
    pong: (n) => ({ text: `pong turn ${n}` }),
  }, { chainLimit: 50 });
  const ping = b.hire('ping', 'claude');
  const pong = b.hire('pong', 'codex');
  b.office.send(ping.id, 'Keep improving it with pong.');
  await b.office.idle();

  // 3 rounds = 6 messages between the pair; the 7th waits
  assert.equal(b.mail("state = 'handled' AND ((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?))", ping.id, pong.id, pong.id, ping.id).length, 6);
  const held = b.mail("state = 'held'");
  assert.equal(held.length, 1);
  let guards = b.office.status().guards;
  assert.equal(guards.length, 1);
  assert.equal(guards[0].kind, 'round_cap');
  assert.match(guards[0].detail, /ping and pong have gone back and forth 3 times/);
  assert.equal(b.turns.pong, 3);

  // allow: two more rounds, then it waits again
  b.office.resolveGuard(guards[0].id, 'allow');
  await b.office.idle();
  assert.equal(b.turns.pong, 5);
  guards = b.office.status().guards;
  assert.equal(guards.length, 1);

  // end it: the held message is dropped and the thread is closed for good
  b.office.resolveGuard(guards[0].id, 'stop');
  await b.office.idle();
  assert.equal(b.turns.pong, 5);
  assert.equal(b.mail("state = 'held'").length, 0);
  assert.equal(b.mail("state = 'dropped'").length, 1);
  assert.equal(b.office.status().guards.length, 0);
  assert.equal(b.office.store.threadStopped(held[0].threadId), true);
});

test('a task passed down too many levels is held at the chain limit', async () => {
  const pass = (to: string) => () => ({ out: [msg(to, 'instruction', `Pass it on to ${to}.`)], text: 'passed' });
  const b = bench({ a: pass('b'), b: pass('c'), c: pass('d'), d: () => ({ text: 'finally' }) }, { chainLimit: 2 });
  const a = b.hire('a', 'claude');
  const bb = b.hire('b', 'claude', a);
  const c = b.hire('c', 'codex', bb);
  const d = b.hire('d', 'codex', c);
  b.office.send(a.id, 'Start the chain.');
  await b.office.idle();
  const g = b.office.status().guards;
  assert.equal(g.length, 1);
  assert.equal(g[0].kind, 'chain_limit');
  assert.equal(b.turns.d, undefined);
  b.office.resolveGuard(g[0].id, 'allow');
  await b.office.idle();
  assert.equal(b.turns.d, 1);
  void d;
});

test('the same message sent twice is delivered once', async () => {
  const b = bench({ a: () => ({ out: [msg('b', 'note', 'FYI the file moved.'), msg('b', 'note', 'FYI the file moved.')], text: 'told b' }) });
  const a = b.hire('a', 'claude');
  const bb = b.hire('b', 'codex');
  b.office.send(a.id, 'Tell b.');
  await b.office.idle();
  const sent = b.mail('from_id = ? AND to_id = ?', a.id, bb.id);
  assert.deepEqual(sent.map((m) => m.state), ['handled', 'dropped']);
  assert.equal(b.turns.b, 1);
});

test('a turn is cut mid-way, its mail waits, and it runs again on resume', async () => {
  const b = bench({ a: (n) => (n === 1 ? { hang: true } : { text: 'done after resume' }) }, { callTimeoutMs: 60_000 });
  const a = b.hire('a', 'claude');
  const m = b.office.send(a.id, 'Long job.');
  assert.equal(b.office.tick().started, 1);
  assert.equal(b.office.store.employee(a.id)!.status, 'working');

  b.office.stopEmployee(a.id);
  await b.office.idle();
  assert.equal(b.office.store.runsOf(a.id)[0].status, 'stopped');
  assert.equal(b.office.store.message(m.id)!.state, 'queued');
  assert.equal(b.office.store.message(m.id)!.attempts, 0, 'a stop does not count as a failed try');
  assert.equal(b.office.store.employee(a.id)!.status, 'paused');
  assert.equal(b.turns.a, 1, 'nothing re-runs by itself');

  b.office.resumeEmployee(a.id);
  await b.office.idle();
  assert.equal(b.office.store.message(m.id)!.state, 'handled');
  assert.match(b.claude.calls[1].prompt, /your last turn on this mail ended before its final answer.*carry on from there/);
  assert.equal(b.mail("to_id = 'user'").at(-1)!.body, 'done after resume');
});

test('the stop button cuts everything, and resume picks it all up', async () => {
  const b = bench({ a: (n) => (n === 1 ? { hang: true } : { text: 'a done' }), b: (n) => (n === 1 ? { hang: true } : { text: 'b done' }) }, { callTimeoutMs: 60_000 });
  const a = b.hire('a', 'claude');
  const bb = b.hire('b', 'codex');
  b.office.send(a.id, 'one');
  b.office.send(bb.id, 'two');
  assert.equal(b.office.tick().started, 2);
  b.office.stopAll();
  await b.office.idle();
  assert.equal(b.mail("state = 'queued'").length, 2);
  b.office.send(a.id, 'three');
  await b.office.idle();
  assert.equal(b.turns.a, 1, 'nothing starts while stopped');
  b.office.resumeAll();
  await b.office.idle();
  assert.equal(b.mail("state = 'queued'").length, 0);
  assert.equal(b.mail("to_id = 'user'").length, 2);
});

test('a STOP file in the data folder stops the office too', async () => {
  const b = bench();
  const a = b.hire('a', 'claude');
  writeFileSync(join(b.home, 'STOP'), '');
  b.office.send(a.id, 'hello');
  await b.office.idle();
  assert.equal(b.turns.a, undefined);
  b.office.resumeAll();
  await b.office.idle();
  assert.equal(b.turns.a, 1);
});

test('a plan limit pauses one vendor only, and it comes back when the window passes', async () => {
  let limited = true;
  const b = bench({
    x: () => (limited ? { error: { kind: 'limit', message: 'usage limit reached', resetAt: b.clock.t + 3_600_000 } } : { text: 'codex is back' }),
    c: () => ({ text: 'claude fine' }),
  });
  const c = b.hire('c', 'claude');
  const x = b.hire('x', 'codex');
  const mx = b.office.send(x.id, 'codex job');
  b.office.send(c.id, 'claude job');
  await b.office.idle();
  assert.equal(b.office.store.vendorState('codex').state, 'limited');
  assert.notEqual(b.office.store.vendorState('claude').state, 'limited');
  assert.equal(b.office.store.message(mx.id)!.state, 'queued');
  assert.equal(b.office.store.message(mx.id)!.attempts, 0);
  assert.equal(b.office.store.employee(x.id)!.status, 'idle');
  assert.equal(b.turns.c, 1);

  b.office.send(c.id, 'another claude job');
  await b.office.idle();
  assert.equal(b.turns.c, 2, 'claude keeps working');
  assert.equal(b.turns.x, 1, 'codex is not called again while limited');

  limited = false;
  b.clock.t += 3_700_000;
  await b.office.idle();
  assert.equal(b.office.store.message(mx.id)!.state, 'handled');
  assert.equal(b.office.store.vendorState('codex').state, 'ok');
});

test('a signed-out vendor holds its mail until the self-test passes again', async () => {
  let signedOut = true;
  const b = bench({ a: () => (signedOut ? { error: { kind: 'auth', message: 'Not logged in' } } : { text: 'hello' }) });
  const a = b.hire('a', 'claude');
  const m = b.office.send(a.id, 'hi');
  await b.office.idle();
  assert.equal(b.office.store.vendorState('claude').state, 'signed_out');
  assert.equal(b.office.store.message(m.id)!.state, 'queued');
  assert.equal(b.turns.a, 1);
  signedOut = false;
  await b.office.selfTest('claude');
  await b.office.idle();
  assert.equal(b.office.store.message(m.id)!.state, 'handled');
});

test('closing the office mid-turn loses no mail', async () => {
  const b = bench({ a: (n) => (n === 1 ? { hang: true } : { text: 'a done' }) }, { callTimeoutMs: 60_000, maxConcurrent: { claude: 1, codex: 1 } });
  const a = b.hire('a', 'claude');
  const a2 = b.hire('a2', 'claude');
  const m1 = b.office.send(a.id, 'first');
  const m2 = b.office.send(a2.id, 'second (never started)');
  assert.equal(b.office.tick().started, 1, 'one at a time per vendor here');
  b.office.close();                                  // as good as a crash: the turn is still marked running

  const office = b.reopen();
  assert.equal(office.store.runsByStatus('running').length, 0);
  assert.equal(office.store.runsByStatus('interrupted').length, 1);
  assert.equal(office.store.message(m1.id)!.state, 'queued');
  assert.equal(office.store.employee(a.id)!.status, 'interrupted');
  await office.idle();
  assert.equal(office.store.message(m2.id)!.state, 'handled', 'untouched mail simply runs');
  assert.equal(office.store.message(m1.id)!.state, 'queued', 'the interrupted one waits for the owner');
  office.resumeAll();
  await office.idle();
  assert.equal(office.store.message(m1.id)!.state, 'handled');
  assert.ok(readFileSync(join(b.home, 'journal.jsonl'), 'utf8').includes(m1.id), 'the journal has every message');
  office.close();
});

test('a failing employee: two tries per message, then the owner is asked; three failures block it', async () => {
  let broken = true;
  const b = bench({ a: () => (broken ? { error: { kind: 'other', message: 'exploded' } } : { text: 'recovered' }) });
  const boss = b.hire('boss', 'claude');
  const a = b.hire('a', 'codex', boss);
  b.plays.boss = (n) => (n === 1 ? { out: [msg('a', 'instruction', 'Do it.')], text: 'asked a' } : { text: 'noted' });
  b.office.send(boss.id, 'Get a to do it.');
  await b.office.idle();
  const m = b.mail('to_id = ?', a.id)[0];
  assert.equal(m.state, 'failed');
  assert.equal(b.turns.a, 2);
  let g = b.office.status().guards;
  assert.deepEqual(g.map((x) => x.kind), ['failed_delivery']);
  assert.match(b.mail("from_id = 'office' AND to_id = ?", boss.id)[0].body, /could not be delivered/);

  b.office.resolveGuard(g[0].id, 'allow');           // try again: third failure in a row
  await b.office.idle();
  assert.equal(b.office.store.employee(a.id)!.status, 'blocked');
  g = b.office.status().guards;
  assert.deepEqual(g.map((x) => x.kind), ['blocked']);
  assert.equal(b.turns.a, 3);

  broken = false;
  b.office.resolveGuard(g[0].id, 'allow');
  await b.office.idle();
  assert.equal(b.office.store.message(m.id)!.state, 'handled');
  assert.equal(b.office.store.employee(a.id)!.status, 'idle');
  assert.equal(b.office.status().guards.length, 0);
});

test('a turn that never answers is timed out', async () => {
  const b = bench({ a: (n) => (n === 1 ? { hang: true } : { text: 'second try worked' }) }, { callTimeoutMs: 60 });
  const a = b.hire('a', 'claude');
  b.office.send(a.id, 'hello?');
  await b.office.idle();
  assert.deepEqual(b.office.store.runsOf(a.id).map((r) => r.status), ['timeout', 'ok']);
});

test('a lost conversation starts fresh instead of failing', async () => {
  const b = bench({ a: (n) => (n === 2 ? { error: { kind: 'other', message: 'No conversation found' }, sessionLost: true } : { text: `turn ${n}` }) });
  const a = b.hire('a', 'claude');
  b.office.send(a.id, 'one');
  await b.office.idle();
  assert.ok(b.office.store.employee(a.id)!.sessionId);
  b.office.send(a.id, 'two');
  await b.office.idle();
  assert.equal(b.claude.calls[2].sessionId, null);
  assert.match(b.claude.calls[2].prompt, /fresh start/);
  assert.equal(b.mail("to_id = 'user'").at(-1)!.body, 'turn 3');
});

test('a daily limit holds mail until the owner allows more', async () => {
  const b = bench();
  const a = b.hire('a', 'claude', null, { dailyCallBudget: 1 });
  b.office.send(a.id, 'one');
  await b.office.idle();
  b.office.send(a.id, 'two');
  await b.office.idle();
  assert.equal(b.turns.a, 1);
  const g = b.office.status().guards;
  assert.equal(g[0].kind, 'budget');
  b.office.resolveGuard(g[0].id, 'allow');
  await b.office.idle();
  assert.equal(b.turns.a, 2);
});

test('reviews: an employee reviewer answers with a verdict; the owner can be the reviewer too', async () => {
  const b = bench({
    writer: (n) => (n === 1 ? { out: [{ type: 'review', title: 'Draft v1', files: [], reviewer: null }], text: 'Asked for review.' } : { text: 'Thanks.' }),
    lead: (n) => (n === 1 ? { out: [msg('writer', 'instruction', 'Write and get it reviewed.')], text: 'started' }
      : n === 2 ? { text: 'APPROVED WITH NOTES\nFix the title.' }
        : { out: [{ type: 'review', title: 'Final for the owner', files: [] }], text: 'Sent you the final for review.' }),
  });
  const lead = b.hire('lead', 'codex');
  const writer = b.hire('writer', 'claude', lead);
  b.office.send(lead.id, 'Go.');
  await b.office.idle();
  const verdict = b.mail("kind = 'verdict' AND to_id = ?", writer.id)[0];
  assert.match(verdict.body, /APPROVED WITH NOTES/);
  const reviews = b.office.store.rows<{ state: string; title: string }>('SELECT * FROM reviews ORDER BY created_at');
  assert.equal(reviews[0].state, 'approved_with_notes');

  // now one for the owner
  b.office.send(lead.id, 'Send me the final for review.');
  await b.office.idle();
  const mine = b.office.status().reviewsForOwner;
  assert.equal(mine.length, 1);
  b.plays.lead = () => ({ text: 'Understood, reworking.' });
  b.office.verdict(mine[0].id, 'rejected', 'Too long.');
  await b.office.idle();
  assert.match(b.codex.calls.at(-1)!.prompt, /verdict from owner[\s\S]*REJECTED: Final for the owner\nToo long\./);
  assert.equal(b.office.status().reviewsForOwner.length, 0);
});

test('a question nobody reads is raised with the owner', async () => {
  const b = bench({ a: () => ({ out: [msg('b', 'question', 'Which file?')], text: 'asked b' }) }, { questionSlaMs: 60_000 });
  const a = b.hire('a', 'claude');
  const bb = b.hire('b', 'codex');
  b.office.pauseEmployee(bb.id);
  b.office.send(a.id, 'Ask b.');
  await b.office.idle();
  assert.equal(b.office.status().guards.length, 0);
  b.clock.t += 120_000;
  await b.office.idle();
  const g = b.office.status().guards;
  assert.equal(g[0].kind, 'unanswered');
  assert.match(g[0].detail, /a asked b a question/);
  assert.equal(b.turns.a, 1, 'telling a about it does not cost a turn');
});

test('missing files named in a message are flagged to the reader', async () => {
  const b = bench({ a: () => ({ out: [msg('b', 'report', 'The render is done.', ['/nope/render.png'])], text: 'reported' }) });
  const a = b.hire('a', 'claude');
  b.hire('b', 'codex');
  b.office.send(a.id, 'Report to b.');
  await b.office.idle();
  assert.match(b.codex.calls[0].prompt, /Office check: not found on disk: \/nope\/render\.png/);
});

test('moving and letting go: no circles, reports move up, waiting mail is dropped', async () => {
  const b = bench();
  const lead = b.hire('lead', 'claude');
  const mid = b.hire('mid', 'claude', lead);
  const low = b.hire('low', 'codex', mid);
  assert.throws(() => b.office.reparent(lead.id, low.id), /circle/);
  assert.throws(() => b.hire('owner', 'claude'), /cannot be used as a name/);
  assert.throws(() => b.hire('lead', 'codex'), /already has an employee/);
  b.office.pauseEmployee(mid.id);
  const m = b.office.send(mid.id, 'never read');
  b.office.archive(mid.id);
  assert.equal(b.office.store.employee(low.id)!.managerId, lead.id);
  assert.equal(b.office.store.message(m.id)!.state, 'dropped');
  assert.deepEqual(b.office.allowedFor(b.office.store.employee(low.id)!).map((x) => x.name), ['lead']);
  assert.throws(() => b.office.send(mid.id, 'hello?'), /has left/);
});

test('one office per data folder; a second window can still queue mail for it', async () => {
  const b = bench();
  const a = b.hire('a', 'claude');
  writeFileSync(join(b.home, 'engine.lock'), String(process.ppid));   // a different, living process
  assert.throws(() => new Engine({ home: b.home, adapters: {} }), /already running/);
  writeFileSync(join(b.home, 'engine.lock'), String(process.pid));
  const client = new Engine({ home: b.home, role: 'client', adapters: {} });
  client.send(a.id, 'from the other window');
  assert.equal(client.tick().started, 0, 'a client never runs turns');
  client.close();
  await b.office.idle();
  assert.equal(b.turns.a, 1);
  assert.ok(existsSync(join(b.home, 'engine.lock')));
});

test('the chat shows mail and turns in order', async () => {
  const b = bench({ lead: (n) => (n === 1 ? { out: [msg('w', 'instruction', 'Write.')], text: 'Asked w.' } : { text: 'All done.' }), w: () => ({ text: 'Written.' }) });
  const lead = b.hire('lead', 'claude');
  b.hire('w', 'codex', lead);
  b.office.send(lead.id, 'Go.');
  await b.office.idle();
  const chat = b.office.chat(lead.id).map((c) => (c.type === 'mail' ? `${c.from}>${c.to}:${c.message.body}` : c.type === 'turn' ? `turn:${c.run.text}` : `asked:${c.approval.tool}`));
  assert.deepEqual(chat, ['owner>lead:Go.', 'lead>w:Write.', 'turn:Asked w.', 'w>lead:Written.', 'turn:All done.']);
  assert.equal(b.office.status().unreadForOwner.length, 2);
  b.office.markRead(lead.id);
  assert.equal(b.office.status().unreadForOwner.length, 0);
});

test('Codex-style running totals are turned into per-turn numbers', async () => {
  const b = bench({ x: (n) => ({ text: `turn ${n}`, runningTotal: [{ inputTokens: 100, cacheRead: 50, outputTokens: 10 }, { inputTokens: 180, cacheRead: 120, outputTokens: 25 }][n - 1] }) });
  const x = b.hire('x', 'codex');
  b.office.send(x.id, 'one');
  await b.office.idle();
  b.office.send(x.id, 'two');
  await b.office.idle();
  const [first, second] = b.office.store.runsOf(x.id).map((r) => r.usage!);
  assert.deepEqual([first.inputTokens, first.cacheRead, first.outputTokens], [100, 50, 10]);
  assert.deepEqual([second.inputTokens, second.cacheRead, second.outputTokens], [80, 70, 15]);
  assert.equal(second.sessionTotal!.inputTokens, 180);
});

test('someone restored gets back whoever worked under them, unless they were moved since', () => {
  const b = bench();
  const lead = b.hire('lead', 'claude');
  const mid = b.hire('mid', 'claude', lead);
  const other = b.hire('other', 'claude', lead);
  const low = b.hire('low', 'codex', mid);
  const kept = b.hire('kept', 'codex', mid);
  const under = () => [low, kept].map((x) => b.office.store.employee(x.id)!.managerId);
  b.office.archive(mid.id);
  assert.deepEqual(under(), [lead.id, lead.id]);
  b.office.reparent(kept.id, other.id);   // moved on purpose while mid was away: that stands
  assert.throws(() => b.office.reparent(mid.id, other.id), /has left/);
  b.office.restore(mid.id);
  assert.deepEqual(under(), [mid.id, other.id]);
  // Nothing is remembered past the restore: letting mid go again and bringing it back seats only who is under it now.
  b.office.archive(mid.id);
  b.office.restore(mid.id);
  assert.deepEqual(under(), [mid.id, other.id]);
  b.office.close();
});

test('a program that is not on this machine: its employees wait, and the others carry on', async () => {
  const b = bench();
  const a = b.hire('a', 'claude');
  const x = b.hire('x', 'codex');
  b.codex.health = { ok: false, version: null, state: 'missing', detail: 'The codex program was not found on this Mac.' };
  await b.office.selfTest();
  assert.equal(b.office.store.vendorState('codex').state, 'missing');
  b.office.send(a.id, 'go');
  const m = b.office.send(x.id, 'go');
  await b.office.idle();
  assert.deepEqual([b.turns.a, b.turns.x ?? 0, b.office.store.message(m.id)!.state], [1, 0, 'queued']);
  b.codex.health = { ok: true, version: 'fake 1.0', state: 'ok', detail: 'fake' };
  await b.office.selfTest('codex');
  await b.office.idle();
  assert.deepEqual([b.turns.x, b.office.store.message(m.id)!.state], [1, 'handled']);
  b.office.close();
});

test('a project is given one more folder to read, and it is taken away again', () => {
  const b = bench();
  const notes = join(b.home, 'notes');
  mkdirSync(notes);
  assert.deepEqual(b.office.shareFolder(b.project.id, notes).extraFolders, [realpathSync(notes)]);
  assert.equal(b.office.shareFolder(b.project.id, notes).extraFolders.length, 1, 'the same folder twice is one folder');
  assert.throws(() => b.office.shareFolder(b.project.id, join(b.home, 'nowhere')), /existing folder/);
  assert.deepEqual(b.office.shareFolder(b.project.id, notes, false).extraFolders, []);
  assert.throws(() => b.office.shareFolder(b.project.id, notes, false), /does not share/);
  b.office.close();
});

test('a change made from a terminal is noticed by the window that runs the office', () => {
  const b = bench();
  const a = b.hire('a', 'claude');
  const seen: string[] = [];
  b.office.on('event', (ev: { type: string }) => seen.push(ev.type));
  b.office.tick();
  b.office.tick();
  assert.ok(!seen.includes('outside'), 'its own changes are not news to it');
  const other = b.client();
  other.send(a.id, 'queued from a terminal');
  other.close();
  b.office.tick();
  assert.ok(seen.includes('outside'));
  b.office.close();
});
