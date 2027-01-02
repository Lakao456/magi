// What the office says is what happens. The list a sorter is shown is the list it may act on; the question the owner
// answers about a vault names everyone who could change files there; and a project the question says will read
// neither folder reads neither. Each of these was found by the check that runs on every push.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { NewEmployee } from '../src/engine.ts';
import { bench } from './helpers.ts';

const DAY = 86_400_000;
const emp = (b: ReturnType<typeof bench>, id: string) => b.office.store.employee(id)!;
const done = (b: ReturnType<typeof bench>) => { b.office.close(); rmSync(b.home, { recursive: true, force: true }); };
const spot = (name: string) => { const d = join(realpathSync.native(mkdtempSync(join(tmpdir(), 'office-said-'))), name); mkdirSync(d, { recursive: true }); return d; };

test('whoever sorts is offered the chats its list showed, not ones that came due after the list was written', async () => {
  const offers: string[][] = [];
  const b = bench({
    chief: (_n, req) => {
      offers.push(JSON.parse(req.toolEnv.OFFICE_SORT ?? '[]'));
      return { out: [{ type: 'sort', let_go: [{ chat: 'Test/early', why: 'finished' }, { chat: 'Test/late', why: 'I only know its name' }] }], text: 'Sorted.' };
    },
  });
  const chief = b.hire('chief', 'claude', null, { tier: 'orchestrator' });
  const early = b.hire('early', 'codex', chief);
  b.clock.t += 10 * DAY;
  const late = b.hire('late', 'codex', chief);
  b.clock.t += 25 * DAY;
  // Both are asleep by now; only the first has gone unused long enough to be sorted, so the list names it alone.
  assert.deepEqual(b.office.tidy().asked, ['chief']);
  const list = b.mail('to_id = ? AND state = ?', chief.id, 'queued').at(-1)!;
  assert.match(list.body, /"chat":"Test\/early"/);
  assert.doesNotMatch(list.body, /Test\/late/);

  // The list waits for a turn that happens anyway. By then the second chat has come due as well.
  b.clock.t += 6 * DAY;
  assert.deepEqual(b.office.sortable().map((e) => e.name).sort(), ['early', 'late']);
  b.office.send(chief.id, 'Anything to tidy?');
  await b.office.idle();
  assert.deepEqual(offers[0], ['Test/early'], 'the tool offers what the list showed');
  assert.equal(emp(b, early.id).status, 'archived');
  assert.equal(emp(b, late.id).status, 'idle', 'a chat the list never described is not let go');
  done(b);
});

test('a folder that overlaps where a sandboxed Codex employee works is not shared, and nobody is put there afterwards', () => {
  const b = bench();
  b.hire('chief', 'claude', null, { tier: 'orchestrator' });
  const root = spot('work'), notes = join(root, 'notes'), desk = spot('desk');
  mkdirSync(notes);
  const site = b.office.createProject({ name: 'Site', folder: root });
  const add = (name: string, extra: Partial<NewEmployee>) => b.office.addEmployee({ projectId: site.id, name, title: name, vendor: 'codex', ...extra });

  // Codex keeps an employee in with one sandbox, which cannot close a folder inside the one it opens. So the vault
  // right would not hold for cody in a vault that lies in the project's folder, or holds it.
  const cody = add('cody', { permission: 'edit_run' });
  const gone = add('gone', { permission: 'edit' });
  b.office.archive(gone.id);
  assert.throws(() => b.office.vaultPlan(notes), /cody works under Codex's sandbox/);
  assert.throws(() => b.office.vaultPlan(dirname(root)), /cody/);
  assert.throws(() => b.office.shareFolder(site.id, notes), /cody/);
  // The same for a folder of their own.
  const away = b.hire('away', 'codex', null, { permission: 'edit', cwd: desk });
  assert.throws(() => b.office.vaultPlan(desk), /away/);
  b.office.updateEmployee(away.id, { permission: 'read_only' });

  // Read-only, bypassed (named apart in the question) or holding the vault right: each is what the question says.
  b.office.updateEmployee(cody.id, { permission: 'read_only' });
  const plan = b.office.vaultPlan(notes);
  assert.deepEqual(plan.overlap.map((p) => p.name), ['Site']);
  assert.deepEqual(b.office.vaultPlan(desk).overlap.map((p) => p.name), ['Test'], 'a project is named when one of its people works in the overlap');
  b.office.setVault(notes);

  // Once it is shared, nobody is moved into the gap.
  assert.throws(() => b.office.updateEmployee(cody.id, { permission: 'edit_run' }), /vault right/);
  assert.equal(emp(b, cody.id).permission, 'read_only');
  b.office.updateEmployee(cody.id, { permission: 'edit_run', vaultWrite: true });
  assert.throws(() => b.office.updateEmployee(cody.id, { vaultWrite: false }), /vault right/);
  b.office.updateEmployee(cody.id, { title: 'Still cody' });
  assert.throws(() => add('dex', { permission: 'edit' }), /Codex's sandbox/);
  add('dex', { permission: 'read_only' });
  add('rex', { permission: 'bypass' });
  b.office.addEmployee({ projectId: site.id, name: 'clo', title: 'clo', vendor: 'claude', permission: 'edit_run' });

  // Someone who left before the folder was shared comes back read-only, and is told why.
  const back = b.office.restore(gone.id);
  assert.equal(back.permission, 'read_only');
  assert.match(back.statusNote ?? '', /read-only/);
  done(b);
});

test('a concluded project that read the old vault reads neither folder when it is reopened, as the question says', () => {
  const b = bench();
  b.hire('chief', 'claude', null, { tier: 'orchestrator' });
  const old = spot('old'), next = spot('next');
  b.office.setVault(old);
  const past = b.office.createProject({ name: 'Past', folder: spot('past'), extraFolders: [old, next] });
  b.office.store.update('projects', past.id, { status: 'concluded', concludedAt: b.clock.t });
  assert.deepEqual(b.office.vaultPlan(next).later.map((p) => p.name), ['Past']);
  b.office.setVault(next);
  assert.deepEqual(b.office.store.project(past.id)!.extraFolders, []);
  done(b);
});
