// The command given words it was not meant to get: too many, none where one is needed, the same option twice, text
// that starts with dashes, and names every JavaScript object carries. What it refuses, it refuses in one plain line
// and changes nothing. Each call is the real command in a process of its own, on an office in a temp folder, with the
// claude and codex programs pointed at nothing. Nothing here runs a turn.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Engine } from '../src/engine.ts';
import type { Message, Review } from '../src/types.ts';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

/** An office with one project and one employee, the command run on it, and a look at what it holds afterwards. */
function desk() {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'office-args-'));
  const folder = join(home, 'project');
  mkdirSync(folder);
  const setup = new Engine({ home, role: 'client', adapters: {} });
  const project = setup.createProject({ name: 'Test', folder });
  const dev = setup.addEmployee({ projectId: project.id, name: 'dev', title: 'Dev', vendor: 'claude', description: 'Build things.' });
  setup.close();
  const nowhere = join(home, 'not-a-program');
  // Conversations are looked for under a folder of this test's own, never the owner's.
  const env = { ...process.env, MAGI_CLAUDE_BIN: nowhere, MAGI_CODEX_BIN: nowhere, MAGI_AGY_BIN: nowhere, CLAUDE_CONFIG_DIR: join(home, 'claude-config'), CODEX_HOME: join(home, 'codex-home') };
  const officeAt = (at: string, ...args: string[]) => {
    const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { env: { ...env, MAGI_HOME: at }, encoding: 'utf8', timeout: 20_000 });
    return { code: r.status, said: `${r.stdout}${r.stderr}`.trim() };
  };
  const look = <T>(fn: (e: Engine) => T): T => { const e = new Engine({ home, role: 'client', adapters: {} }); try { return fn(e); } finally { e.close(); } };
  return {
    home, folder, dev, officeAt, look,
    office: (...args: string[]) => officeAt(home, ...args),
    me: () => look((e) => e.store.employee(dev.id)!),
    queued: () => look((e) => e.store.queuedFor(dev.id)),
  };
}

/** Refused: not a success, one line, and a sentence rather than a stack of code or a raw error. */
function refused(r: { code: number | null; said: string }, says: RegExp | string) {
  assert.notEqual(r.code, 0, r.said);
  if (typeof says === 'string') assert.equal(r.said, says); else assert.match(r.said, says);
  assert.ok(!/\n\s+at /.test(r.said) && !/node:internal|Error:|is not a function/.test(r.said), `not a stack of code: ${r.said}`);
  assert.equal(r.said.split('\n').length, 1, r.said);
}

test('words typed without their quotes are refused whole, never sent cut to the first one', () => {
  const d = desk();

  refused(d.office('send', 'dev', 'hello', 'world', 'dropped!'), 'Put the message in quotes: office send dev "hello world dropped!"');
  refused(d.office('send', 'dev', 'delete', 'the', 'drafts,', 'not', 'the', 'finals'), /^Put the message in quotes: /);
  assert.deepEqual(d.queued(), [], 'nothing was queued');
  // What the line says to type does work, and sends all of it.
  assert.equal(d.office('send', 'dev', 'hello world dropped!').code, 0);
  assert.deepEqual(d.queued().map((m) => m.body), ['hello world dropped!']);

  // A verdict and a refusal would lose their words the same way.
  const review: Review = { id: 'rev_cliargs1', requesterId: d.dev.id, reviewerId: 'user', title: 'Cut 3', files: [], state: 'open', comment: null, threadId: 'thr_cliargs1', createdAt: Date.now(), decidedAt: null };
  d.look((e) => e.store.insert('reviews', review));
  refused(d.office('verdict', review.id, 'rejected', 'too', 'long,', 'trim', 'the', 'ending'), `Put the comment in quotes: office verdict ${review.id} rejected "too long, trim the ending"`);
  assert.deepEqual(d.look((e) => [e.store.review(review.id)!.state, e.store.rows<Message>("SELECT * FROM messages WHERE kind = 'verdict'").length]), ['open', 0]);
  refused(d.office('deny', 'apr_none', 'not', 'on', 'this', 'machine'), 'Put the reason in quotes: office deny apr_none "not on this machine"');

  // Any other command says how many words it takes and what it got.
  refused(d.office('rename', 'dev', 'dev2', 'extra', 'words'), /^"office rename" takes 2 words, got 4: dev dev2 extra words\. .*in quotes/);
  assert.equal(d.me().name, 'dev');
  refused(d.office('status', 'dev'), /^"office status" takes no words, got 1: dev\./);
  // Text that would be read by a shell inside double quotes is shown in single ones, so that it can be pasted.
  refused(d.office('send', 'dev', 'it', 'costs', '$5'), "Put the message in quotes: office send dev 'it costs $5'");
  // An option written in a way the command does not read is pointed at, not folded into the message.
  refused(d.office('send', 'dev', 'hi', '--file=notes.txt'), /"--file=notes\.txt" was read as a word, not an option/);
  assert.equal(d.queued().length, 1, 'only the one message that was typed right');
});

test('text that starts with dashes can be sent: in quotes, or after a bare --', () => {
  const d = desk();
  const r = d.office('send', 'dev', '--', '--verbose breaks the build');
  assert.equal(r.code, 0, r.said);
  assert.deepEqual(d.queued().map((m) => m.body), ['--verbose breaks the build']);

  // A sentence is not an option, so it needs no mark. One word that looks like an option does.
  assert.equal(d.office('send', 'dev', '-- important note').code, 0);
  assert.equal(d.office('send', 'dev', '--', '--watch').code, 0);
  refused(d.office('send', 'dev', '--watch'), /^"office send" has no option --watch\./);
  assert.deepEqual(d.queued().map((m) => m.body), ['--verbose breaks the build', '-- important note', '--watch']);

  // After the mark nothing is an option, and an option before it is still read.
  const note = join(d.folder, 'note.txt');
  writeFileSync(note, 'a note');
  assert.equal(d.office('send', 'dev', '--file', note, '--', '--file').code, 0);
  assert.deepEqual(d.queued().slice(-1).map((m) => [m.body, m.files]), [['--file', [note]]]);
  // An option's own value may start with dashes when it is a sentence.
  assert.equal(d.office('set', 'dev', '--title', '-- Dev, on nights --').code, 0);
  assert.equal(d.me().title, '-- Dev, on nights --');
});

test('an option given without its value is refused, and never becomes the word "true"', () => {
  const d = desk();
  const before = d.me();

  refused(d.office('set', 'dev', '--title'), '--title needs a value.');
  refused(d.office('set', 'dev', '--job'), '--job needs a value.');
  refused(d.office('set', 'dev', '--title', '--model', 'sonnet'), '--title needs a value.');
  refused(d.office('set', 'dev', '--title', '--', 'Boss'), '--title needs a value.');
  assert.deepEqual(d.me(), before, 'the title, the job and the model are as they were');

  refused(d.office('send', 'dev', 'hi', '--file'), '--file needs a value.');
  assert.deepEqual(d.queued(), []);
  refused(d.office('project', 'add', 'P2', d.folder, '--brief'), '--brief needs a value.');
  refused(d.office('hire', 'Test', 'w1', '--vendor', 'claude', '--title', '--model', 'opus'), '--title needs a value.');
  refused(d.office('hire', 'Test', 'w1', '--vendor'), '--vendor needs a value.');
  assert.deepEqual(d.look((e) => [e.store.projects().length, e.store.active().length]), [1, 1]);

  // A length of time is a number above zero.
  refused(d.office('sessions', '--days', 'bogus'), '--days is a number above zero. "bogus" is not one.');
  refused(d.office('sessions', '--days'), '--days needs a value.');
  refused(d.office('sessions', '--days', '0'), /--days is a number above zero/);
  refused(d.office('run', '--minutes', 'soon'), '--minutes is a number above zero. "soon" is not one.');
  refused(d.office('run', '--minutes', '-5'), /--minutes is a number above zero/);
  const r = d.office('sessions', '--days', '3');
  assert.deepEqual([r.code, r.said], [0, 'No Claude Code conversations in the last 3 days.']);
});

test('the same option twice is refused, except the ones that are meant to repeat', () => {
  const d = desk();
  const before = d.me().model;
  refused(d.office('set', 'dev', '--model', 'sonnet', '--model', 'NOT_A_MODEL!!!'), '--model is given more than once. Say it once.');
  refused(d.office('set', 'dev', '--model', 'sonnet', '--title', 'Lead', '--model', 'haiku'), /--model is given more than once/);
  assert.deepEqual([d.me().model, d.me().title], [before, 'Dev']);
  refused(d.office('hire', 'Test', 'twin', '--vendor', 'claude', '--vendor', 'codex'), /--vendor is given more than once/);
  assert.deepEqual(d.look((e) => e.store.active().map((x) => x.name)), ['dev']);

  // Files on a message and shared folders on a project are each said once per file or folder.
  const files = ['a.txt', 'b.txt'].map((f) => { const p = join(d.folder, f); writeFileSync(p, f); return p; });
  const sent = d.office('send', 'dev', 'see these', '--file', files[0], '--file', files[1]);
  assert.equal(sent.code, 0, sent.said);
  assert.deepEqual(d.queued().map((m) => m.files), [files]);
  const shared = ['notes', 'vault'].map((f) => { const p = join(d.home, f); mkdirSync(p); return p; });
  const work = join(d.home, 'second');
  mkdirSync(work);
  const made = d.office('project', 'add', 'Second', work, '--share', shared[0], '--share', shared[1]);
  assert.equal(made.code, 0, made.said);
  assert.deepEqual(d.look((e) => e.store.projects().find((p) => p.name === 'Second')!.extraFolders), shared);
});

test('a command that does not exist opens nothing, so the data folder is not made', () => {
  const d = desk();
  const fresh = join(d.home, 'never-made');
  const r = d.officeAt(fresh, 'frobnicate');
  refused(r, 'There is no command "frobnicate". "office help" lists them all.');
  assert.equal(r.code, 2);
  assert.equal(existsSync(fresh), false, 'a typing mistake made no office');
  refused(d.officeAt(fresh, 'frobnicate', '--title'), /There is no command "frobnicate"/);
  refused(d.officeAt(fresh, 'toString', '--foo'), 'There is no command "toString". "office help" lists them all.');
  refused(d.officeAt(fresh, 'project', 'remove', 'Test'), /Say what to do with a project/);
  // A command typed wrong is refused before the office is opened, too.
  refused(d.officeAt(fresh, 'status', '--wat'), /"office status" has no option --wat/);
  refused(d.officeAt(fresh, 'send', 'dev', 'hello', 'world'), /Put the message in quotes/);
  assert.equal(existsSync(fresh), false);

  // The help opens nothing either, and a real command still makes the office, as before.
  const help = d.officeAt(fresh, 'help');
  assert.equal(help.code, 0);
  assert.match(help.said, /office send <who> "message"/);
  assert.equal(existsSync(fresh), false);
  assert.equal(d.officeAt(fresh, 'status').code, 0);
  assert.equal(existsSync(join(fresh, 'office.db')), true);
});

test('names that every JavaScript object has are not options, commands or templates', () => {
  const d = desk();
  refused(d.office('status', '--toString'), /^"office status" takes no words, got 1: --toString\. "--toString" was read as a word, not an option/);
  refused(d.office('status', '--constructor', 'x'), /^"office status" has no option --constructor\./);
  refused(d.office('status', '--__proto__', 'x'), /"--__proto__" was read as a word, not an option/);
  refused(d.office('set', 'dev', '--constructor', 'x'), /^"office set" has no option --constructor\./);
  refused(d.office('constructor'), /There is no command "constructor"/);

  // "toString" is no more a template than any other word that is not one.
  const odd = d.office('hire', 'Test', 'ghost', '--vendor', 'claude', '--as', 'toString');
  const none = d.office('hire', 'Test', 'ghost', '--vendor', 'claude', '--as', 'nosuch');
  refused(odd, /^No template "toString"\. There are: orchestrator, manager, /);
  refused(none, /^No template "nosuch"\. There are: orchestrator, manager, /);
  assert.equal(odd.said, none.said.replace('nosuch', 'toString'));
  assert.deepEqual(d.look((e) => e.store.active().map((x) => x.name)), ['dev']);
});

test('a switch said bare still works, and the word after it is not swallowed', () => {
  const d = desk();
  d.look((e) => e.updateEmployee(d.dev.id, { allow: ['Bash'] }));
  assert.deepEqual(d.me().allow, ['Bash']);
  const forgot = d.office('set', 'dev', '--forget-allowed');
  assert.equal(forgot.code, 0, forgot.said);
  assert.deepEqual(d.me().allow, []);

  // On "hire", --vault-write is a yes said bare; written as "office set" has it, it is still read.
  for (const [name, ...how] of [['bare', '--vault-write'], ['first', '--vault-write', '--title', 'Keeper'], ['worded', '--vault-write', 'on']]) {
    const r = d.office('hire', 'Test', name, '--vendor', 'claude', ...how);
    assert.equal(r.code, 0, r.said);
  }
  assert.deepEqual(d.look((e) => e.store.active().filter((x) => x.name !== 'dev').map((x) => [x.name, x.vaultWrite, x.title])), [['bare', true, 'Employee'], ['first', true, 'Keeper'], ['worded', true, 'Employee']]);
  refused(d.office('hire', 'Test', 'no', '--vendor', 'claude', '--vault-write', 'off'), '--vault-write takes no value here: leave it out for no.');

  const all = d.office('sessions', '--all');
  assert.deepEqual([all.code, all.said], [0, 'No Claude Code conversations in the last 14 days.']);
  assert.equal(d.office('sessions', '--all', '--days', '2').code, 0);
  // The switches of "allow" are read whichever side of the id they are on: what is refused here is the id, which nothing has.
  refused(d.office('allow', 'grd_none', '--always', '--read'), /^Nothing is waiting under the id grd_none\./);
  refused(d.office('allow', '--always', 'grd_none'), /^Nothing is waiting under the id grd_none\./);
  // A word after a switch is a word too many, not a value quietly taken for a yes.
  refused(d.office('set', 'dev', '--forget-allowed', 'off'), /^"office set" takes 1 word, got 2: dev off\./);
});

test('"hire" refuses --office-code with anything but on or off, as "set" does', () => {
  const d = desk();
  refused(d.office('hire', 'Test', 'coder', '--vendor', 'claude', '--office-code', 'banana'), 'Say --office-code on or --office-code off.');
  refused(d.office('set', 'dev', '--office-code', 'banana'), 'Say --office-code on or --office-code off.');
  refused(d.office('hire', 'Test', 'coder', '--vendor', 'claude', '--office-code'), '--office-code needs a value.');
  assert.deepEqual(d.look((e) => e.store.active().map((x) => x.name)), ['dev']);

  assert.equal(d.office('hire', 'Test', 'coder', '--vendor', 'claude', '--office-code', 'on').code, 0);
  assert.equal(d.office('hire', 'Test', 'reader', '--vendor', 'claude', '--office-code', 'off').code, 0);
  assert.deepEqual(d.look((e) => e.store.active().filter((x) => x.name !== 'dev').map((x) => [x.name, x.officeCode])), [['coder', true], ['reader', false]]);
});
