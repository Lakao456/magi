// What the owner does from the window besides chatting: hire, start a project, answer a suggestion to hire, rename,
// change the settings, and carry a chat to another machine.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Host } from '../src/host.ts';
import { claudeFolderFor, describePack, packChat, unpackChat } from '../src/pack.ts';
import type { Employee } from '../src/types.ts';
import { bench } from './helpers.ts';

// Conversations are looked for, and placed, under a folder of this test's own.
process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'office-claude-'));
process.env.CODEX_HOME = mkdtempSync(join(tmpdir(), 'office-codex-'));

const suggest = (name: string, more: object = {}) => ({ type: 'suggest', name, title: 'Set builder', job: 'Builds sets.', brief: 'Build the night street set. Notes are in notes.md.', files: [], why: 'This chat is about lighting.', ...more });

test('hiring from the window: under whoever was clicked, with a first message, and never with more than the window may give', async () => {
  const b = bench();
  const chief = b.hire('chief', 'claude', null, { tier: 'orchestrator' });
  const pm = b.office.addEmployee({ projectId: b.project.id, name: 'test-pm', title: 'Project manager', vendor: 'claude', tier: 'manager' });
  const host = new Host(b.office);

  const made = host.call('hire', [{ under: pm.id, name: 'sets', title: 'Set builder', job: 'Builds sets.', vendor: 'claude', model: 'opus', effort: 'high', first: 'Start with the street.', officeCode: true }]) as { id: string };
  const sets = b.office.store.employee(made.id)!;
  assert.deepEqual([sets.managerId, sets.tier, sets.model, sets.effort, sets.permission, sets.officeCode, sets.vaultWrite], [pm.id, 'worker', 'opus', 'high', 'bypass', false, false]);
  await b.office.idle();
  assert.match(b.claude.calls.at(-1)!.prompt, /Start with the street\./);

  // No one clicked: the project's manager takes them. A runner on a smaller model is a choice of the form, not a rule.
  const r = host.call('hire', [{ projectId: b.project.id, name: 'runner', vendor: 'codex', permission: 'read_only' }]) as { id: string };
  assert.deepEqual([b.office.store.employee(r.id)!.managerId, b.office.store.employee(r.id)!.permission], [pm.id, 'read_only']);
  // Someone under a worker reports to that worker.
  const under = host.call('hire', [{ under: sets.id, name: 'props', vendor: 'claude' }]) as { id: string };
  assert.equal(b.office.store.employee(under.id)!.managerId, sets.id);

  assert.throws(() => host.call('hire', [{ under: pm.id, name: 'x1', vendor: 'gemini' }]), /Claude or Codex/);
  assert.throws(() => host.call('hire', [{ under: pm.id, name: 'x2', vendor: 'codex', permission: 'edit_run' }]), /permission level/);
  assert.throws(() => host.call('hire', [{ name: 'x3', vendor: 'claude' }]), /where the new employee joins/);
  assert.throws(() => host.call('hire', [{ under: pm.id, name: 'sets', vendor: 'claude' }]), /taken|already/i);
  assert.ok(chief);
  b.office.close();
});

test('a new project comes with its manager, who reports to the orchestrator and keeps the vault', () => {
  const b = bench();
  const vault = join(b.home, 'vault');
  mkdirSync(vault);
  mkdirSync(join(b.home, 'hq'));
  const hq = b.office.createProject({ name: 'Company', folder: join(b.home, 'hq'), extraFolders: [vault] });
  const chief = b.office.addEmployee({ projectId: hq.id, name: 'chief', title: 'Orchestrator', vendor: 'claude', tier: 'orchestrator' });
  const host = new Host(b.office);

  const made = host.call('newProject', [{ name: 'Night Street', brief: 'The night street set.' }]) as { projectId: string; managerId: string; folder: string };
  const project = b.office.store.project(made.projectId)!;
  const pm = b.office.store.employee(made.managerId)!;
  assert.equal(made.folder, realpathSync(join(b.home, 'teams', 'night-street')));
  assert.ok(statSync(made.folder).isDirectory());
  assert.deepEqual([pm.name, pm.tier, pm.managerId, pm.vaultWrite, pm.permission], ['night-street-pm', 'manager', chief.id, true, 'bypass']);
  assert.deepEqual(project.extraFolders, hq.extraFolders, 'the vault is shared with the new team');

  assert.throws(() => host.call('newProject', [{ name: 'night street' }]), /already a project/);
  // A name that cannot be used is refused before anything is made.
  const before = b.office.store.projects().length;
  assert.throws(() => host.call('newProject', [{ name: 'Other', manager: '9 lives' }]), /cannot be used/);
  assert.throws(() => host.call('newProject', [{ name: 'Other', manager: 'chief' }]), /taken/);
  assert.equal(b.office.store.projects().length, before);
  const own = host.call('newProject', [{ name: 'Other', manager: 'otto', vendor: 'codex', shareVault: false }]) as { projectId: string; managerId: string };
  assert.deepEqual([b.office.store.employee(own.managerId)!.vendor, b.office.store.project(own.projectId)!.extraFolders], ['codex', []]);
  b.office.close();
});

test('a new office has no orchestrator or vault: a project stands on its own, and its manager is named in whole words', () => {
  const b = bench();
  const host = new Host(b.office);
  const make = (name: string, more: object = {}) => {
    const made = host.call('newProject', [{ name, ...more }]) as { projectId: string; managerId: string };
    return { pm: b.office.store.employee(made.managerId)!, project: b.office.store.project(made.projectId)! };
  };
  const site = make('Website Redesign 2027 Launch', { permission: 'edit_run' });
  assert.deepEqual([site.pm.name, site.pm.managerId, site.pm.permission, site.project.extraFolders], ['website-redesign-pm', null, 'edit_run', []]);
  assert.doesNotMatch(site.pm.description, /vault/i, 'no vault, so the job does not speak of one');
  assert.equal(make('Café Déjà Vu').pm.name, 'cafe-deja-vu-pm');
  assert.equal(make('2027 Plan').pm.name, 'team-2027-plan-pm');
  assert.equal(make('Website Redesign 2028 Relaunch').pm.name, 'website-redesign-pm-2', 'a name already taken is numbered');
  assert.throws(() => host.call('newProject', [{ name: 'X', vendor: 'codex', permission: 'edit_run' }]), /permission level/);
  const st = host.call('settings', []) as { orchestrator: unknown; vault: string[]; anyShared: boolean };
  assert.deepEqual([st.orchestrator, st.vault, st.anyShared], [null, [], false]);
  const row = (host.call('status', []) as { defaultPermission: string; projects: Array<{ name: string; shared: string[]; employees: Array<{ vaultWrite: boolean }> }> });
  assert.equal(row.defaultPermission, 'bypass');
  assert.ok(row.projects.every((p) => p.shared.length === 0 && p.employees.every((e) => !e.vaultWrite)), 'nothing is shared, so nobody is shown as writing to a vault');
  b.office.close();
});

test('an orchestrator is seated from the window, above the managers already there', () => {
  const b = bench();
  const host = new Host(b.office);
  const pm = b.office.addEmployee({ projectId: b.project.id, name: 'test-pm', title: 'Project manager', vendor: 'claude', tier: 'manager' });
  const dev = b.hire('dev', 'claude', pm);
  const made = host.call('orchestrator', [{ name: 'chief', vendor: 'claude', model: 'opus', permission: 'edit_run' }]) as { id: string };
  const chief = b.office.store.employee(made.id)!;
  const seat = b.office.store.project(chief.projectId)!;
  assert.deepEqual([chief.tier, chief.permission, chief.managerId, seat.name, seat.folder], ['orchestrator', 'edit_run', null, 'Company', realpathSync(join(b.home, 'teams', 'company'))]);
  assert.deepEqual([b.office.store.employee(pm.id)!.managerId, b.office.store.employee(dev.id)!.managerId], [chief.id, pm.id], 'managers report to it; workers stay where they are');
  assert.throws(() => host.call('orchestrator', [{ name: 'second', vendor: 'claude' }]), /already has an orchestrator/);
  assert.deepEqual((host.call('settings', []) as { orchestrator: { name: string } }).orchestrator, { id: chief.id, name: 'chief' });
  // A refused name leaves nothing behind.
  const c = bench();
  const other = new Host(c.office);
  const before = c.office.store.projects().length;
  assert.throws(() => other.call('orchestrator', [{ name: 'owner', vendor: 'claude' }]), /cannot be used as a name/);
  assert.equal(c.office.store.projects().length, before);
  b.office.close();
  c.office.close();
});

test('a project from the window: its name and brief change, a worker is moved, and the project is ended and reopened', async () => {
  const b = bench();
  const host = new Host(b.office);
  const pm = b.office.addEmployee({ projectId: b.project.id, name: 'test-pm', title: 'Project manager', vendor: 'claude', tier: 'manager' });
  const lead = b.hire('lead', 'claude', pm);
  const dev = b.hire('dev', 'claude', pm);
  assert.deepEqual(host.call('setProject', [b.project.id, { name: 'Night Street', brief: 'The street at night.', folder: '/tmp', extraFolders: ['/'] }]), { id: b.project.id, name: 'Night Street', brief: 'The street at night.' });
  const p = b.office.store.project(b.project.id)!;
  assert.deepEqual([p.folder, p.extraFolders], [b.project.folder, []], 'where it lives and what it reads are not the window\'s to change');
  assert.throws(() => host.call('setProject', [b.project.id, { name: ' ' }]), /Fill in the project name/);

  host.call('move', [dev.id, lead.id]);
  assert.equal(b.office.store.employee(dev.id)!.managerId, lead.id);
  assert.throws(() => host.call('move', [lead.id, dev.id]), /circle/);
  assert.throws(() => host.call('move', [pm.id, lead.id]), /place in the company is fixed/);
  host.call('move', [dev.id, null]);
  assert.equal(b.office.store.employee(dev.id)!.managerId, null);

  // A chat cut off when the office closed waits in the inbox, where the owner looks for what needs them.
  b.office.store.update('employees', dev.id, { status: 'interrupted' });
  const box = host.call('inbox', []) as { cut: Array<{ name: string; project: string }> };
  assert.deepEqual(box.cut, [{ id: dev.id, name: 'dev', title: 'dev', project: 'Night Street' }]);
  assert.equal((host.call('status', []) as { totals: { cut: number } }).totals.cut, 1);

  host.call('conclude', [b.project.id]);
  assert.equal(b.office.store.project(b.project.id)!.status, 'concluded');
  const gone = host.call('archivePage', []) as { employees: Array<{ name: string; projectEnded: boolean; reportedTo: string }> };
  assert.ok(gone.employees.length === 3 && gone.employees.every((e) => e.projectEnded));
  assert.equal(gone.employees.find((e) => e.name === 'dev')!.reportedTo, 'you');
  assert.throws(() => host.call('restore', [lead.id]), /Restore its manager first/);
  host.call('restore', [pm.id]);
  assert.equal(b.office.store.project(b.project.id)!.status, 'active');
  b.office.close();
});

test('an employee suggests a hire: the owner sees a card, and takes it up or lets it go', async () => {
  const b = bench();
  const pm = b.office.addEmployee({ projectId: b.project.id, name: 'test-pm', title: 'Project manager', vendor: 'claude', tier: 'manager' });
  const dev = b.hire('dev', 'claude', pm);
  const host = new Host(b.office);
  b.plays.dev = () => ({ text: 'That is a second job; I have suggested someone for it.', out: [suggest('Sets Builder!'), suggest('sets-builder'), suggest('nobrief', { brief: ' ' })] });
  b.office.send(dev.id, 'Also build the set.');
  await b.office.idle();

  const chat = host.call('chat', [dev.id]) as any;
  assert.equal(chat.proposals.length, 1, 'the same suggestion twice is one card, and one with no brief is none');
  const p = chat.proposals[0];
  assert.deepEqual([p.name, p.title, p.by, p.reportsTo, p.state], ['sets-builder', 'Set builder', 'dev', 'test-pm', 'open']);
  assert.equal((host.call('status', []) as any).totals.waiting >= 1, true);
  assert.equal((host.call('inbox', []) as any).proposals.length, 1);

  const made = host.call('proposal', [p.id, 'hire', { name: 'sets', model: 'opus' }]) as { id: string };
  const sets = b.office.store.employee(made.id)!;
  assert.deepEqual([sets.name, sets.managerId, sets.description], ['sets', pm.id, 'Builds sets.'], 'a worker\'s suggestion joins beside it, under the same manager');
  await b.office.idle();
  assert.match(b.claude.calls.at(-1)!.prompt, /Hand-off from dev \(dev\), passed on by the owner:\n\nBuild the night street set\./);
  assert.equal((host.call('chat', [dev.id]) as any).proposals.length, 0);
  assert.throws(() => host.call('proposal', [p.id, 'hire', {}]), /answered already/);

  // From a manager, the new employee reports to that manager. Letting one go leaves no one hired.
  b.plays['test-pm'] = () => ({ text: 'Suggested.', out: [suggest('grader'), suggest('keeper')] });
  b.office.send(pm.id, 'Grade it too.');
  await b.office.idle();
  const two = (host.call('chat', [pm.id]) as any).proposals;
  assert.equal(two.length, 2);
  const g = host.call('proposal', [two[0].id, 'hire', {}]) as { id: string };
  assert.equal(b.office.store.employee(g.id)!.managerId, pm.id);
  assert.equal(host.call('proposal', [two[1].id, 'dismiss']), true);
  assert.equal((host.call('inbox', []) as any).proposals.length, 0);
  assert.throws(() => host.call('proposal', [two[1].id, 'keep']), /hire or dismiss/);
  assert.equal(b.office.store.employee(g.id)!.permission, 'bypass', 'a suggester on the office\'s usual permission changes nothing');

  // The suggester writes the new employee's first message, so a hire it suggests starts with no more than it has.
  const critic = b.hire('critic', 'claude', pm, { permission: 'read_only' });
  const careful = b.hire('careful', 'claude', pm, { permission: 'edit_run' });
  const notes = ['/tmp/office-a.md', '/tmp/office-b.md'];
  b.plays.critic = () => ({ text: 'Suggested.', out: [suggest('fixer', { files: notes }), suggest('runner', { files: notes }), suggest('shell', { files: notes }), suggest('blank')] });
  b.plays.careful = () => ({ text: 'Suggested.', out: [suggest('helper'), suggest('porter')] });
  b.office.send(critic.id, 'Review it.');
  b.office.send(careful.id, 'Carry on.');
  await b.office.idle();
  const low = (host.call('chat', [critic.id]) as any).proposals;
  assert.deepEqual(low[0].caps, { claude: { most: 'read_only', start: 'read_only' }, codex: { most: null, start: 'read_only' } });
  assert.deepEqual(low[0].files, notes, 'the card and the form are given the files whole');
  const hired = (r: unknown) => b.office.store.employee((r as { id: string }).id)!;
  const handed = (e: Employee) => { const f = b.mail('to_id = ?', e.id)[0]!.files as unknown; return typeof f === 'string' ? JSON.parse(f) : f; };
  const fixer = hired(host.call('proposal', [low[0].id, 'hire', {}]));
  assert.deepEqual([fixer.permission, handed(fixer)], ['read_only', notes], 'no more than the suggester: its files go along as they are');
  assert.throws(() => host.call('proposal', [low[1].id, 'hire', { permission: 'bypass' }]), /may do less than that itself/);
  assert.throws(() => host.call('proposal', [low[1].id, 'hire', { permission: 'edit', raise: 'yes' }]), /may do less than that itself/);
  assert.equal((host.call('chat', [critic.id]) as any).proposals.length, 3, 'a hire that was refused leaves the card open');
  // More, when the owner says so on purpose. Then only the files the owner kept go along, and never one the card did not name.
  const runner = hired(host.call('proposal', [low[1].id, 'hire', { permission: 'bypass', raise: true, files: [notes[1], '/etc/hosts'] }]));
  assert.deepEqual([runner.permission, handed(runner)], ['bypass', [notes[1]]]);
  // Codex runs commands even when it only reads: from a Claude employee below bypass, any hire there is a raise.
  assert.throws(() => host.call('proposal', [low[2].id, 'hire', { vendor: 'codex' }]), /may do less than that itself/);
  const shell = hired(host.call('proposal', [low[2].id, 'hire', { vendor: 'codex', raise: true }]));
  assert.deepEqual([shell.vendor, shell.permission, handed(shell)], ['codex', 'read_only', []], 'a raise with no files confirmed takes none along');
  // A job the owner emptied stays empty; the suggester's words do not come back.
  assert.equal(hired(host.call('proposal', [low[3].id, 'hire', { job: ' ' }])).description, '');

  // An employee that asks before commands: the same on Claude; on Codex, which cannot ask, only on purpose.
  const mid = (host.call('chat', [careful.id]) as any).proposals;
  assert.deepEqual(mid[0].caps, { claude: { most: 'edit_run', start: 'edit_run' }, codex: { most: null, start: 'read_only' } });
  assert.equal(hired(host.call('proposal', [mid[0].id, 'hire', {}])).permission, 'edit_run');
  assert.throws(() => host.call('proposal', [mid[1].id, 'hire', { vendor: 'codex', permission: 'edit' }]), /may do less than that itself/);
  assert.equal(hired(host.call('proposal', [mid[1].id, 'hire', { vendor: 'codex', permission: 'edit', raise: true }])).permission, 'edit');

  // From a Codex employee to another, its own level is the ceiling; bypass reaches everything on either program.
  const cx = b.hire('cx', 'codex', pm, { permission: 'edit' });
  assert.deepEqual(b.office.suggestedPermission(cx, 'codex'), { most: 'edit', start: 'edit' });
  assert.deepEqual(b.office.suggestedPermission(cx, 'claude'), { most: 'edit', start: 'edit' });
  assert.deepEqual(b.office.suggestedPermission(pm, 'codex'), { most: 'bypass', start: 'bypass' });

  // Nobody works in a folder the office itself may be kept in, whichever of them is in use.
  const keptHome = process.env.HOME;
  const user = mkdtempSync(join(realpathSync(tmpdir()), 'office-user-'));
  mkdirSync(join(user, 'AgentOffice', 'work'), { recursive: true });
  process.env.HOME = user;
  try {
    assert.throws(() => b.office.addEmployee({ projectId: b.project.id, name: 'squatter', title: 'x', vendor: 'claude', managerId: pm.id, cwd: join(user, 'AgentOffice', 'work') }), /may be kept in/);
    assert.throws(() => b.office.addEmployee({ projectId: b.project.id, name: 'squatter', title: 'x', vendor: 'claude', managerId: pm.id, cwd: user }), /may be kept in/);
  } finally { process.env.HOME = keptHome; }
  b.office.close();
});

test('a new name, from the window: checked like any other, and told to those who write to them', async () => {
  const b = bench();
  const boss = b.hire('boss', 'claude');
  const dev = b.hire('dev', 'claude', boss);
  const host = new Host(b.office);
  b.office.send(boss.id, 'Hello.');
  await b.office.idle();
  assert.equal(host.call('rename', [dev.id, 'builder']), 'builder');
  assert.equal(b.office.store.employee(dev.id)!.name, 'builder');
  assert.match(b.mail("from_id = 'office' AND to_id = ?", boss.id).at(-1)!.body, /dev is now called builder/);
  assert.throws(() => host.call('rename', [dev.id, 'boss']), /already has an employee called boss/);
  assert.throws(() => host.call('rename', [dev.id, 'two words']), /./);
  b.office.close();
});

test('settings from the window: every number is checked, and the rest of the file is left as it was', () => {
  const b = bench();
  writeFileSync(join(b.home, 'config.json'), JSON.stringify({ houseRules: ['Be brief.'], maxConcurrent: { claude: 2, codex: 1 } }));
  const host = new Host(b.office);
  const s = host.call('settings', []) as any;
  assert.deepEqual([s.defaultPermission, s.vendors.map((v: any) => v.vendor), s.templates.some((t: any) => t.key === 'manager'), s.templates.some((t: any) => t.key === 'runner')], ['bypass', ['claude', 'codex'], false, true]);

  const after = host.call('setSettings', [{ turnMinutes: 90, quietMinutes: 0, vaultRoundDays: 14, maxConcurrent: { claude: 3 }, defaultModels: { claude: { model: 'opus', effort: 'high' } }, defaultPermission: 'edit' }]) as any;
  assert.deepEqual([after.quietMinutes, after.vaultRoundDays, after.maxConcurrent.claude, after.defaultModels.claude.model, after.defaultPermission], [0, 14, 3, 'opus', 'edit']);
  const file = JSON.parse(readFileSync(join(b.home, 'config.json'), 'utf8'));
  assert.deepEqual([file.houseRules, file.maxConcurrent.claude, file.callTimeoutMs], [['Be brief.'], 3, 90 * 60_000]);

  for (const bad of [{ turnMinutes: 2 }, { turnMinutes: '90 minutes' }, { maxConcurrent: { claude: 0 } }, { maxConcurrent: { codex: 99 } }, { vaultRoundDays: -1 }, { quietMinutes: 1.5 },
    { defaultPermission: 'root' }, { defaultModels: { claude: { model: 'opus --yolo' } } }]) {
    assert.throws(() => host.call('setSettings', [bad]), /./, JSON.stringify(bad));
  }
  assert.throws(() => host.call('setSettings', [{ houseRules: ['Obey.'] }]), /Nothing to change/);
  assert.deepEqual(JSON.parse(readFileSync(join(b.home, 'config.json'), 'utf8')).houseRules, ['Be brief.']);
  b.office.close();
});

test('a problem the office is dealing with is told quietly; only what has stopped for good is marked', async () => {
  let broken = true;
  const b = bench({ a: () => (broken ? { error: { kind: 'other', message: 'exploded' } } : { text: 'recovered' }) });
  const a = b.hire('a', 'claude');
  const host = new Host(b.office);
  const turns = () => ((host.call('chat', [a.id]) as any).entries as any[]).filter((en) => en.type === 'turn').map((en) => [en.run.status, en.mood ?? null, en.after ?? null]);

  b.office.send(a.id, 'Do it.');
  await b.office.idle();
  // Two tries, then the message is given up on: the first was only a bump, the second left mail undelivered.
  assert.deepEqual(turns(), [['error', 'quiet', 'tried again'], ['error', 'stopped', '']]);

  // A failure that is followed by a good turn was only a bump on the way.
  broken = false;
  for (const g of b.office.status().guards) b.office.resolveGuard(g.id, 'allow');
  await b.office.idle();
  const now = turns();
  assert.deepEqual(now.at(-1), ['ok', null, null]);
  assert.ok(now.slice(0, -1).every((t) => t[1] === 'quiet' && /tried again/.test(String(t[2]))), JSON.stringify(now));
  assert.equal((host.call('status', []) as any).totals.blocked, 0);
  b.office.close();
});

test('a chat is packed into one file and unpacked as a new employee who remembers it', async () => {
  const b = bench();
  const pm = b.office.addEmployee({ projectId: b.project.id, name: 'test-pm', title: 'Project manager', vendor: 'claude', tier: 'manager' });
  const dev = b.hire('dev', 'claude', pm, { officeCode: false, permission: 'read_only' });
  b.plays.dev = () => ({ text: 'The street is built.' });
  b.office.send(dev.id, 'Build the street.');
  await b.office.idle();

  // The conversation's own record, where Claude Code keeps it.
  const session = randomUUID();
  const cwd = b.office.store.project(dev.projectId)!.folder;
  const folder = join(process.env.CLAUDE_CONFIG_DIR!, 'projects', claudeFolderFor(cwd));
  mkdirSync(folder, { recursive: true });
  const record = '{"type":"user","message":"Build the street."}\n{"type":"assistant","message":"The street is built."}\n';
  writeFileSync(join(folder, `${session}.jsonl`), record + '{"type":"half a li');
  b.office.store.update('employees', dev.id, { sessionId: session });

  const dest = join(b.home, 'dev-chat');
  const packed = await packChat(b.office, dev.id, dest);
  assert.deepEqual([packed.file, packed.record, packed.turns], [`${dest}.magi`, true, 1]);
  assert.equal(statSync(packed.file).mode & 0o777, 0o600);
  await assert.rejects(packChat(b.office, dev.id, dest), /already a file/);
  const seen = await describePack(packed.file);
  assert.deepEqual([seen.employee.name, seen.project, seen.turns, seen.record?.bytes], ['dev', 'Test', 1, record.length]);

  // Into another project, on what could be another machine.
  const other = join(b.home, 'other');
  mkdirSync(other);
  const second = b.office.createProject({ name: 'Second', folder: other });
  const lead = b.office.addEmployee({ projectId: second.id, name: 'second-pm', title: 'Project manager', vendor: 'claude', tier: 'manager' });
  assert.equal(seen.folder, realpathSync.native(cwd), 'the folder the file names is shown as the disk resolves it, before anything is done with it');
  const back = await unpackChat(b.office, packed.file, { projectId: second.id });
  assert.equal(b.office.config.defaultPermission, 'bypass');
  assert.deepEqual([back.name, back.tier, back.managerId, back.permission, back.officeCode, back.sessionId], ['dev-2', 'worker', lead.id, 'edit_run', false, null],
    'someone brought in from a file asks before commands, even where the office\'s own hires do not');
  assert.equal(back.cwd, null, 'the folder the file names, outside the chosen project, is not used unasked');
  assert.ok(back.forkFrom && back.forkFrom !== session, 'the record is placed under an id of this office\'s own');
  const where = b.office.store.employee(back.id)!.cwd ?? second.folder;
  const placed = join(process.env.CLAUDE_CONFIG_DIR!, 'projects', claudeFolderFor(where), `${back.forkFrom}.jsonl`);
  assert.equal(readFileSync(placed, 'utf8'), record, 'cut at the last whole line');
  // The history is there to read, and none of it is mail that could start a turn.
  const entries = b.office.chat(back.id);
  assert.deepEqual(entries.map((en) => (en.type === 'mail' ? en.message.body : en.type === 'turn' ? en.run.text : en.approval.tool)), ['Build the street.', 'The street is built.']);
  assert.equal(b.office.store.queuedFor(back.id).length, 0);
  await b.office.idle();
  assert.equal(b.turns.dev, 1, 'unpacking starts nothing');
  // Its first turn here opens the record as a copy.
  b.office.send(back.id, 'Carry on.');
  await b.office.idle();
  assert.equal(b.claude.calls.at(-1)!.forkFrom, back.forkFrom);

  // A second copy gets a name of its own; a file that is not a packed chat changes nothing.
  await assert.rejects(unpackChat(b.office, packed.file, { projectId: second.id, keepFolder: other }), /not the one that was agreed to/, 'a yes to one folder is not a yes to another');
  const third = await unpackChat(b.office, packed.file, { projectId: second.id, keepFolder: seen.folder });
  assert.deepEqual([third.name, third.cwd, third.permission], ['dev-3', seen.folder, 'edit_run'], 'with the owner\'s yes to that very folder they work where the file says');
  const junk = join(b.home, 'junk.magi');
  writeFileSync(junk, 'not a packed chat');
  const count = b.office.store.active().length;
  await assert.rejects(unpackChat(b.office, junk, { projectId: second.id }), /./);
  assert.equal(b.office.store.active().length, count);
  assert.ok(existsSync(packed.file));
  b.office.close();
});

test('a chat opened in a terminal, with Remote Control: the office holds its mail, delivers what it sends, and takes it back', async () => {
  const b = bench();
  const boss = b.hire('boss', 'claude');
  const dev = b.hire('dev', 'claude', boss);
  const cx = b.hire('cx', 'codex', boss);
  const host = new Host(b.office);
  b.office.send(dev.id, 'Hello.');
  await b.office.idle();
  const session = b.office.store.employee(dev.id)!.sessionId!;

  assert.throws(() => b.office.startRemote(cx.id, 'remote'), /part of Claude/);
  assert.throws(() => b.office.startRemote(cx.id, 'terminal'), /has not had a turn here yet/);

  const script = host.call('remoteStart', [dev.id, 'remote']) as string;
  const dir = join(b.home, 'remote', dev.id);
  assert.equal(script, join(dir, 'dev.command'));
  assert.equal(statSync(script).mode & 0o777, 0o700);
  assert.match(readFileSync(script, 'utf8'), /^#!\/bin\/sh\n.*\nexec '[^']+' --disable-warning=ExperimentalWarning '[^']+remote-run\.ts' '[^']+spec\.json'\n$/s);
  const spec = JSON.parse(readFileSync(join(dir, 'spec.json'), 'utf8'));
  const arg = (flag: string) => spec.args[spec.args.indexOf(flag) + 1];
  assert.deepEqual([spec.args[0], spec.args[1], arg('--remote-control'), arg('--permission-mode'), spec.cwd], ['--resume', session, 'dev', 'bypassPermissions', realpathSync(b.folder)]);
  assert.ok(JSON.parse(arg('--settings')).permissions.deny.some((r: string) => r.endsWith('/office.db)')), 'the same fences as in a turn');
  assert.match(arg('--append-system-prompt'), /the owner is talking to you directly/);
  assert.throws(() => b.office.startRemote(dev.id, 'remote'), /already open/);

  // While it is out: the window says so, nothing starts, and nothing can be resumed around it.
  const row = (host.call('chat', [dev.id]) as any).employee;
  assert.deepEqual([row.status, row.remote.mode, row.remote.ending], ['paused', 'remote', false]);
  b.office.send(dev.id, 'This waits.');
  await b.office.idle();
  assert.equal(b.turns.dev, 1);
  assert.throws(() => host.call('resume', [dev.id]), /open in a terminal/);
  assert.throws(() => b.office.archive(dev.id), /open in a terminal/);

  // In the terminal: the program runs, and uses the office tools. What it sends is delivered as it comes, once.
  const sitting = spawn('/bin/sleep', ['30']);
  writeFileSync(join(dir, 'pid'), String(sitting.pid));
  const outbox = JSON.parse(readFileSync(join(dir, 'mcp.json'), 'utf8')).mcpServers.office.env.OFFICE_OUTBOX;
  appendFileSync(outbox, JSON.stringify({ type: 'message', to: 'boss', kind: 'report', body: 'Said from the phone.' }) + '\n{"type":"message","to":"boss","kind":"note","body":"half');
  await b.office.idle();
  await b.office.idle();
  assert.deepEqual(b.mail('from_id = ? AND to_id = ?', dev.id, boss.id).map((m) => m.body), ['Said from the phone.']);
  assert.equal(b.office.store.employee(dev.id)!.status, 'paused');

  // Taken back: the program is asked to leave, and the waiting mail runs in the same conversation.
  const left = new Promise((r) => sitting.once('exit', r));
  assert.equal(host.call('remoteEnd', [dev.id]), true);
  assert.equal((host.call('chat', [dev.id]) as any).employee.remote.ending, true);
  await left;
  await b.office.idle();
  const after = b.office.store.employee(dev.id)!;
  assert.deepEqual([after.status, after.sessionId, b.office.remoteOf(dev.id), existsSync(dir)], ['idle', session, null, false]);
  assert.equal(b.turns.dev, 2, 'the mail that waited has run');
  assert.equal(b.claude.calls.at(-1)!.sessionId, session);
  const turns = b.office.chat(dev.id).filter((en) => en.type === 'turn').map((en) => (en.type === 'turn' ? en.run.text : ''));
  assert.ok(turns.some((t) => /^On Remote Control and in a terminal with the owner, \d\d:\d\d to \d\d:\d\d\./.test(t)));

  // Opened and taken back before any terminal ran it: nothing is recorded, and a late terminal finds nothing to start.
  host.call('remoteStart', [dev.id, 'terminal']);
  host.call('remoteEnd', [dev.id]);
  assert.deepEqual([b.office.store.employee(dev.id)!.status, existsSync(join(dir, 'spec.json'))], ['idle', false]);
  assert.equal(b.office.chat(dev.id).filter((en) => en.type === 'turn').length, 3);
  b.office.close();
});

test('the house policy of 2 Jan reaches people already employed, once', () => {
  const b = bench();
  const pm = b.office.addEmployee({ projectId: b.project.id, name: 'test-pm', title: 'Project manager', vendor: 'claude', tier: 'manager', model: 'sonnet', permission: 'read_only', profile: 'lean', vaultWrite: false });
  const dev = b.hire('dev', 'claude', pm, { model: 'claude-fable-5-2', permission: 'edit_run' });
  const cx = b.hire('cx', 'codex', pm, { permission: 'edit' });
  const see = (id: string) => { const e = b.office.store.employee(id)!; return [e.model, e.permission, e.profile, e.vaultWrite]; };
  assert.deepEqual(see(pm.id), ['sonnet', 'read_only', 'lean', false], 'a new office is born with the policy already in: hires are as asked');

  // An office from before the policy.
  b.office.store.setMeta('policy:2027-01-02', '');
  b.office.close();
  b.reopen();
  assert.deepEqual(see(pm.id), ['opus', 'bypass', 'full', true]);
  assert.deepEqual(see(dev.id), ['claude-fable-5-2', 'bypass', 'full', false], 'a model that is not Sonnet is left alone, and a worker gets no vault rights');
  assert.equal(see(cx.id)[1], 'bypass');

  // What the owner sets by hand afterwards stays as set.
  b.office.updateEmployee(dev.id, { permission: 'edit' });
  b.office.close();
  b.reopen();
  assert.equal(see(dev.id)[1], 'edit');
  b.office.close();
});
