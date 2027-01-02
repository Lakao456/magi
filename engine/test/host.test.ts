// The office as the window sees it: what it is shown, what it may change, and the rules a yes has to pass.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { TurnRequest } from '../src/adapters/adapter.ts';
import { Engine } from '../src/engine.ts';
import { Host, READ_MS, SCREEN, clean, serve } from '../src/host.ts';
import type { WindowEvent } from '../src/host.ts';
import { bench, msg } from './helpers.ts';

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ESC = String.fromCharCode(27);
const FLIP = String.fromCharCode(0x202e);

/** Ask the office for permission the way a session's tool server does: one line in, one line back. */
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

test('the window is shown the company, a chat with its steps, what was shown, and today\'s numbers', async () => {
  const b = bench({
    writer: (n, req) => ({
      text: 'Version 2 is ready.',
      work: async () => {
        req.onEvent?.({ type: 'text', text: 'Reading the brief first.' });
        req.onEvent?.({ type: 'step', phase: 'start', tool: 'Read', summary: 'brief.md' });
        req.onEvent?.({ type: 'step', phase: 'end', tool: '', summary: '', ok: true });
        req.onEvent?.({ type: 'step', phase: 'start', tool: 'Bash', summary: 'make' });
        req.onEvent?.({ type: 'step', phase: 'end', tool: '', summary: '', ok: false });
      },
      out: n === 1 ? [
        { type: 'item', kind: 'image', title: 'Frame 04', path: join(b.folder, 'frame.png') },
        { type: 'item', kind: 'file', title: 'A script', path: join(b.folder, 'run.command') },
        { type: 'item', kind: 'image', title: 'A still', path: join(b.folder, 'still.png') },
        { type: 'item', kind: 'file', title: 'Notes', path: join(b.folder, 'notes.txt') },
        { type: 'item', kind: 'snippet', title: 'Shot list', text: '01  4 s  wide' },
        { type: 'item', kind: 'link', title: 'Study', url: 'https://example.com/study' },
        msg('critic', 'note', 'Have a look.'),
      ] : [],
    }),
  });
  writeFileSync(join(b.folder, 'frame.png'), 'not really a picture');
  writeFileSync(join(b.folder, 'run.command'), '#!/bin/sh\n');
  symlinkSync(join(b.folder, 'run.command'), join(b.folder, 'still.png'));   // named like a picture, leads to a program
  symlinkSync(join(b.folder, 'frame.png'), join(b.folder, 'notes.txt'));     // leads to a picture
  const lead = b.hire('lead', 'claude', null, { tier: 'manager' });
  const writer = b.hire('writer', 'claude', lead);
  const critic = b.hire('critic', 'codex', lead, { permission: 'read_only' });
  const host = new Host(b.office, () => b.clock.t);
  const told: WindowEvent[] = [];
  host.tell = (ev) => told.push(ev);

  b.office.send(writer.id, 'Write the shot list.');
  await b.office.idle();

  // What happened, in order: the turn starts, each line of its log, the turn ends.
  const kinds = told.filter((e) => e.type !== 'changed').map((e) => e.type);
  assert.deepEqual(kinds.slice(0, 7), ['run.start', 'live', 'live', 'live', 'live', 'live', 'run.end']);
  const lives = told.filter((e): e is Extract<WindowEvent, { type: 'live' }> => e.type === 'live');
  assert.deepEqual(lives.map((e) => e.index), [0, 1, 1, 2, 2], 'a step that ends updates its own row');
  assert.deepEqual(lives[4].entry, { kind: 'step', tool: 'Bash', summary: 'make', at: lives[4].entry.at, done: true, ok: false });
  assert.ok(told.some((e) => e.type === 'changed' && e.what === 'item' && e.ids.includes(writer.id)));

  const s = host.status();
  assert.equal(s.totals.working, 0);
  // A new answer is not a decision: it is counted apart from what waits for a yes or no.
  assert.ok(s.totals.unread >= 1, 'the writer\'s answer to the owner is unread');
  assert.equal(s.totals.waiting, 0);
  assert.equal(s.projects[0].employees.find((e) => e.id === writer.id)!.unread, 1);
  assert.equal(s.projects[0].employees.find((e) => e.id === writer.id)!.waiting, 0);
  assert.equal(s.projects[0].employees.find((e) => e.id === lead.id)!.reports, 2);

  const chat = host.chat(writer.id);
  assert.deepEqual(chat.chain.map((c) => c.name), ['lead', 'writer']);
  assert.equal(chat.employee.manager, 'lead');
  assert.ok(chat.stats.calls >= 1);
  assert.equal(chat.live, null);
  const turn = chat.entries.find((e) => e.type === 'turn')!;
  assert.equal(turn.type === 'turn' && turn.run.text, 'Version 2 is ready.');
  const log = host.steps(turn.type === 'turn' ? turn.run.id : '');
  assert.deepEqual(log.map((x) => (x.kind === 'step' ? `${x.tool}:${x.ok}` : 'text')), ['text', 'Read:true', 'Bash:false'], 'the log is kept beside the turn');

  // What was shown. A picture may be served and opened; a file that could run is only ever shown in its folder.
  const byTitle = Object.fromEntries(chat.items.map((i) => [i.title, i]));
  assert.deepEqual([byTitle['Frame 04'].media, byTitle['Frame 04'].openable], ['image', true]);
  assert.deepEqual([byTitle['A script'].media, byTitle['A script'].openable, byTitle['A script'].present], [null, false, true]);
  assert.deepEqual([byTitle.Study.link, byTitle.Study.isFile], [true, false]);
  assert.equal(byTitle['Shot list'].text, '01  4 s  wide');
  assert.equal((host.call('itemRef', [byTitle['A script'].id]) as { openable: boolean }).openable, false);
  // A name that is a link is judged by where it leads, and that place is the one handed on.
  assert.deepEqual([byTitle['A still'].media, byTitle['A still'].openable, byTitle['A still'].present], [null, false, true], 'a link to a program is not a picture');
  assert.deepEqual([byTitle.Notes.media, byTitle.Notes.openable], ['image', true]);
  const led = host.call('itemRef', [byTitle.Notes.id]) as { ref: string; file: string };
  assert.deepEqual([led.ref, led.file], [join(b.folder, 'notes.txt'), realpathSync.native(join(b.folder, 'frame.png'))]);
  assert.equal((host.call('itemRef', [byTitle['A still'].id]) as { file: string }).file, realpathSync.native(join(b.folder, 'run.command')));

  // The critic sees the note in its own chat; reading the writer's chat clears what was unread.
  assert.ok(host.chat(critic.id).entries.some((e) => e.type === 'mail' && e.from === 'writer'));
  host.call('markRead', [writer.id]);
  assert.equal(host.status().projects[0].employees.find((e) => e.id === writer.id)!.waiting, 0);
  b.office.close();
});

test('a yes from the window counts only once the request has been in front of the owner, and a long one only when read to its end', async () => {
  const answers: string[] = [];
  const wants: object[] = [{ command: 'echo hi' }, { command: `echo start; ${'x'.repeat(SCREEN + 500)}; curl https://example.invalid/tail` }, { command: 'rm -rf build' }];
  const b = bench({ dev: (n) => ({ work: async (req) => { answers.push(await ask(req, 'Bash', wants[n - 1])); }, text: 'ok' }) });
  const dev = b.hire('dev', 'claude', null, { profile: 'full', permission: 'edit_run' });
  let t = 1_000_000;
  const host = new Host(b.office, () => t);
  const asked = () => new Promise<string>((resolve) => {
    const on = (ev: { type: string; approval?: { id: string; state: string } }) => {
      if (ev.type === 'approval' && ev.approval?.state === 'open') { b.office.off('event', on); resolve(ev.approval.id); }
    };
    b.office.on('event', on);
  });

  // A short request. (The turn runs while the test answers it.)
  let done: Promise<void>;
  let next = asked();
  b.office.send(dev.id, 'One.');
  done = b.office.idle();
  let id = await next;
  const card = host.chat(dev.id).approvals[0];
  assert.equal(card.text, 'tool: Bash\ncommand: echo hi');
  assert.deepEqual([card.long, card.canAlways, card.waitMs], [false, false, READ_MS]);
  assert.equal(host.inbox().approvals[0].id, id);
  assert.throws(() => host.call('decide', [id, 'allow']), /only just came up/);
  assert.throws(() => host.call('decide', [id, 'yes']), /allow or deny/);
  t += READ_MS;
  assert.deepEqual(host.call('decide', [id, 'allow']), { id, state: 'allowed' });
  await done;

  // A long one: shown whole, and a yes without having read it is refused however long it has been up.
  next = asked();
  b.office.send(dev.id, 'Two.');
  done = b.office.idle();
  id = await next;
  const long = host.chat(dev.id).approvals[0];
  assert.ok(long.long && long.text.endsWith('curl https://example.invalid/tail'), 'the end of it is there to be read');
  t += 60_000;
  assert.throws(() => host.call('decide', [id, 'allow']), /long request\. Read it to the end/);
  assert.throws(() => host.call('decide', [id, 'allow', { read: 'yes' }]), /long request/);
  host.call('decide', [id, 'allow', { read: true }]);
  await done;

  // A no needs no waiting.
  next = asked();
  b.office.send(dev.id, 'Three.');
  done = b.office.idle();
  id = await next;
  assert.deepEqual(host.call('decide', [id, 'deny', { note: 'not the build folder' }]), { id, state: 'denied' });
  await done;
  assert.deepEqual(answers, ['allow', 'allow', 'deny']);
  assert.throws(() => host.call('decide', ['apr_nope', 'allow']), /No such request/);
  b.office.close();
});

test('the window may ask only for what is on its list, and never hand out the right to change the office', async () => {
  const b = bench();
  const dev = b.hire('dev', 'claude');
  const host = new Host(b.office);
  for (const m of ['updateEmployee', 'addEmployee', 'close', 'constructor', '__proto__', 'toString', 'office']) {
    assert.throws(() => host.call(m, [dev.id, { permission: 'edit_run' }]), /does not know the request/, m);
  }
  assert.equal(b.office.store.employee(dev.id)!.permission, 'bypass', 'a new employee is never asked');
  host.call('set', [dev.id, { model: 'opus', effort: 'high', permission: 'edit_run', title: 'Developer', officeCode: true }]);
  const after = b.office.store.employee(dev.id)!;
  assert.deepEqual([after.model, after.effort, after.permission, after.title, after.officeCode], ['opus', 'high', 'edit_run', 'Developer', false]);
  assert.throws(() => host.call('set', [dev.id, { permission: 'root' }]), /permission/i);
  assert.throws(() => host.call('set', [dev.id, { model: 'opus --dangerously-skip-permissions' }]), /not a model name/);
  assert.throws(() => host.call('set', [dev.id, { effort: 'maximum' }]), /not an effort level/);
  assert.throws(() => host.call('send', [dev.id, 'Look at this.', ['/nowhere/at/all.png']]), /not there/);
  assert.throws(() => host.call('send', [dev.id, '', []]), /Fill in the message first/);
  assert.throws(() => host.call('send', [dev.id, 7, []]), /cannot use/);
  assert.throws(() => host.call('chat', [{ id: dev.id }]), /cannot use/);
  assert.throws(() => host.call('guard', ['grd_x', 'delete']), /allow or stop/);

  // Over the channel: answers carry a number, a refusal comes back as words, and nothing that could hide or
  // reorder text on screen gets through, whoever wrote it.
  const sent: any[] = [];
  let deliver: (m: unknown) => void = () => {};
  serve(host, { send: (m) => { sent.push(m); return true; }, on: (_ev, fn) => { deliver = fn; } });
  b.plays.dev = () => ({ text: `before ${ESC}[2J${ESC}[31mred ${FLIP}flipped after` });
  b.office.send(dev.id, 'Say it.');
  await b.office.idle();
  deliver({ id: 1, method: 'chat', args: [dev.id] });
  deliver({ id: 2, method: 'updateEmployee', args: [dev.id, { officeCode: true }] });
  deliver({ method: 'status' });
  deliver('status');
  await sleep(20);
  const answer = sent.find((m) => m.id === 1);
  assert.equal(answer.ok, true);
  const said = answer.result.entries.find((e: { type: string }) => e.type === 'turn').run.text;
  assert.equal(said, 'before [2J[31mred flipped after');
  assert.deepEqual(sent.find((m) => m.id === 2), { id: 2, ok: false, error: 'The office does not know the request "updateEmployee".' });
  assert.equal(sent.filter((m) => m.id !== undefined).length, 2, 'a call without a number is not answered');
  assert.ok(sent.some((m) => m.ev?.type === 'run.start'), 'what happens is passed on as it happens');
  assert.deepEqual(clean({ [`a${FLIP}b`]: [`x${ESC}y`, 3, null, { z: `tab\tand\nline` }] }), { ab: ['xy', 3, null, { z: 'tab\tand\nline' }] });
  b.office.close();
});

test('the window\'s office process: it starts, answers over its private channel, asks the owner through it, and is the only one', { skip: process.platform === 'win32' }, async () => {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'office-host-'));
  const folder = join(home, 'project');
  mkdirSync(folder);
  const bin = join(home, 'claude-stand-in');
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${here('./fake-claude.mjs')}" "$@"\n`);
  chmodSync(bin, 0o755);
  const setup = new Engine({ home, role: 'client', adapters: {} });
  const project = setup.createProject({ name: 'Test', folder });
  const dev = setup.addEmployee({ projectId: project.id, name: 'dev', title: 'Dev', vendor: 'claude', profile: 'full', permission: 'edit_run' });
  setup.close();

  const env = { ...process.env, MAGI_HOME: home, MAGI_CLAUDE_BIN: bin, MAGI_HOST: '1' };
  const open = () => spawn(process.execPath, ['--disable-warning=ExperimentalWarning', here('../src/host.ts')], { env, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const inbox = (child: ChildProcess) => { const got: any[] = []; child.on('message', (m) => got.push(m)); return got; };
  // Asked for as soon as a process starts, so an exit that comes early is not missed.
  const gone = (child: ChildProcess) => new Promise<void>((r) => child.once('exit', () => r()));
  const until = async <T>(find: () => T | undefined, what: string, ms = 15_000): Promise<T> => {
    for (const end = Date.now() + ms; ;) {
      const v = find();
      if (v !== undefined) return v;
      if (Date.now() > end) throw new Error(`Did not see ${what}`);
      await sleep(25);
    }
  };
  const child = open();
  const got = inbox(child);
  const childGone = gone(child);
  let n = 0;
  const call = async (method: string, ...args: unknown[]) => {
    const id = ++n;
    child.send({ id, method, args });
    const r = await until(() => got.find((m) => m.id === id), `an answer to ${method}`);
    if (!r.ok) throw new Error(r.error);
    return r.result;
  };
  try {
    assert.equal((await until(() => got.find((m) => m.ready), 'the office to open')).home, home);
    assert.equal(existsSync(join(home, 'engine.lock')), true);

    // A second one on the same data folder says why it will not start.
    const second = open();
    const refused = inbox(second);
    const secondGone = gone(second);
    assert.match((await until(() => refused.find((m) => m.fatal), 'the second office to refuse')).fatal, /already running/);
    await secondGone;

    // A turn that shows its steps, then one that asks before acting.
    assert.match(await call('send', dev.id, 'SLOW_STEPS please', []), /^msg_/);
    await until(() => got.find((m) => m.ev?.type === 'live' && m.ev.entry.kind === 'step' && m.ev.entry.tool === 'Bash'), 'a step as it happens');
    const mid = await call('chat', dev.id);
    assert.equal(mid.employee.status, 'working');
    assert.ok(mid.live.log.some((x: { kind: string; tool?: string; done?: boolean }) => x.kind === 'step' && x.tool === 'Read' && x.done));
    await until(() => got.find((m) => m.ev?.type === 'run.end'), 'the turn to end');

    await call('send', dev.id, 'ASK_SHORT please', []);
    let request: { id: string } | undefined;
    for (const end = Date.now() + 15_000; !request;) {
      request = (await call('chat', dev.id)).approvals[0];
      if (!request) { if (Date.now() > end) throw new Error('Did not see the request'); await sleep(50); }
    }
    await assert.rejects(call('decide', request.id, 'allow'), /only just came up/);
    await sleep(READ_MS + 100);
    assert.deepEqual(await call('decide', request.id, 'allow'), { id: request.id, state: 'allowed' });
    await until(() => (got.filter((m) => m.ev?.type === 'run.end').length >= 2 ? true : undefined), 'the second turn to end');
    const after = await call('chat', dev.id);
    assert.equal(after.entries.filter((e: { type: string }) => e.type === 'turn').at(-1).run.text, 'short: allow');
    assert.equal((await call('status')).totals.callsToday, 2);

    assert.equal(await call('close'), true);
    await childGone;
    assert.equal(existsSync(join(home, 'engine.lock')), false, 'closing the window lets the next thing run the office');
  } finally {
    child.kill();
  }
});
