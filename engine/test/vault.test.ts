// The vault: one folder of notes for the whole office, chosen by the owner. It widens what employees read, so the
// window can only ask for the choice to be made; the folder itself reaches the office from the app's own dialog.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Host } from '../src/host.ts';
import { bench } from './helpers.ts';

const spot = (name: string) => { const d = join(realpathSync.native(mkdtempSync(join(tmpdir(), 'magi-vault-'))), name); mkdirSync(d, { recursive: true }); return d; };
const shared = (b: ReturnType<typeof bench>, name: string) => b.office.store.projects().find((p) => p.name === name)!.extraFolders;

test('the vault is chosen for the orchestrator\'s project and everyone who shares it, and changing it follows them', () => {
  const b = bench();
  const notes = spot('notes'), other = spot('other'), own = spot('own');
  assert.throws(() => b.office.setVault(notes), /Add an orchestrator first/);

  const chief = b.hire('chief', 'claude', null, { tier: 'orchestrator' });
  b.hire('pm', 'claude', chief, { tier: 'manager', vaultWrite: true });
  b.office.createProject({ name: 'Second', folder: spot('second') });
  assert.throws(() => b.office.setVault(null), /No vault is shared/);

  // No vault before: every active project gets it.
  const plan = b.office.vaultPlan(notes);
  assert.deepEqual(plan.projects.map((p) => p.name).sort(), ['Second', 'Test']);
  assert.deepEqual(plan.writers.map((e) => e.name).sort(), ['chief', 'pm'], 'the question names who may write there');
  b.hire('runner', 'codex', chief, { permission: 'bypass' });
  assert.deepEqual(b.office.vaultPlan(notes).free.map((e) => e.name), ['runner'], 'and, apart, who works with permissions bypassed: nothing holds their commands back');
  assert.deepEqual(shared(b, 'Test'), [], 'asking what it would do changes nothing');
  assert.deepEqual(b.office.setVault(notes).projects.sort(), ['Second', 'Test']);
  assert.deepEqual(shared(b, 'Test'), [notes]);
  assert.deepEqual(shared(b, 'Second'), [notes]);

  // A project that opted out, and one that shares a folder of its own, are left alone by a change.
  const out = b.office.createProject({ name: 'Out', folder: spot('out') });
  const apart = b.office.createProject({ name: 'Apart', folder: spot('apart'), extraFolders: [own] });
  b.office.setVault(other);
  assert.deepEqual(shared(b, 'Test'), [other]);
  assert.deepEqual(shared(b, 'Second'), [other]);
  assert.deepEqual(b.office.store.project(out.id)!.extraFolders, []);
  assert.deepEqual(b.office.store.project(apart.id)!.extraFolders, [own]);

  // A project that concluded while it shared the vault loses it with a change: reopened, it does not still read the
  // old folder. It is not given the new one: the owner's yes names who reads and writes today, and nobody is there.
  const second = b.office.store.projects().find((p) => p.name === 'Second')!;
  b.office.store.update('projects', second.id, { status: 'concluded', concludedAt: b.clock.t });
  const change = b.office.vaultPlan(notes);
  assert.deepEqual([change.projects.map((p) => p.name), change.later.map((p) => p.name)], [['Test'], ['Second']], 'the question names it, apart');
  b.office.setVault(notes);
  assert.deepEqual(shared(b, 'Test'), [notes]);
  assert.deepEqual(shared(b, 'Second'), [], 'the old folder is taken away and the new one is not handed over');
  b.office.setVault(null);
  assert.deepEqual(shared(b, 'Test'), []);
  assert.deepEqual(b.office.store.project(apart.id)!.extraFolders, [own]);
  b.office.close();
});

test('a vault must be a real folder the office may share, and the path the owner saw is the one that is shared', () => {
  const b = bench();
  b.hire('chief', 'claude', null, { tier: 'orchestrator' });
  const notes = spot('notes');
  const file = join(notes, 'a.md');
  writeFileSync(file, 'x');
  assert.throws(() => b.office.setVault(file));
  assert.throws(() => b.office.setVault(join(notes, 'missing')));
  assert.throws(() => b.office.setVault(b.office.home), /data folder/);
  assert.throws(() => b.office.setVault('/'), /cannot be/);

  const host = new Host(b.office);
  // The window has no way in: it can only name the two dialogs, and the office's side of them is not on its list.
  const link = join(spot('links'), 'notes');
  symlinkSync(notes, link);
  assert.equal((host.call('vaultPlan', [link]) as { folder: string }).folder, notes, 'the question shows the folder as the disk resolves it');
  assert.throws(() => host.call('vaultSet', [link]), /changed while you were choosing/, 'a name that is not the real folder is refused');
  assert.throws(() => host.call('vaultSet', ['notes']), /in full/);
  assert.deepEqual(host.call('vaultSet', [notes]), { folder: notes, projects: ['Test'] });
  assert.deepEqual((host.call('settings', []) as { vault: string[] }).vault, [notes]);
  assert.deepEqual(host.call('vaultSet', [null]), { folder: null, projects: ['Test'] });
  b.office.close();
});
