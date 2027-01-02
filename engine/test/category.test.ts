// Categories: the kinds of work an owner sorts projects under. An office has none until one is made. A category says
// how work is done in it (its persona), keeps its managers among themselves, and may have a notes folder of its own
// that its projects read in the office vault's place. Where a project sits decides what its employees read, so the
// window can only name the project and the category: the folder and the yes come from the app.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Host } from '../src/host.ts';
import type { Category, Employee, Project } from '../src/types.ts';
import { bench, msg } from './helpers.ts';

type Bench = ReturnType<typeof bench>;
const spot = (name: string) => { const d = join(realpathSync.native(mkdtempSync(join(tmpdir(), 'magi-cat-'))), name); mkdirSync(d, { recursive: true }); return d; };
const done = (b: Bench) => { b.office.close(); rmSync(b.home, { recursive: true, force: true }); };
const project = (b: Bench, name: string) => b.office.store.projects().find((p) => p.name === name)!;
const shared = (b: Bench, name: string) => project(b, name).extraFolders;
const allowed = (b: Bench, e: Employee) => b.office.allowedFor(b.office.store.employee(e.id)!).map((a) => a.name).sort();

/** A project with its manager, in a category or in none. */
function team(b: Bench, name: string, manager: string, chief: Employee, category: Category | null, vendor: 'claude' | 'codex' = 'claude'): { project: Project; pm: Employee } {
  const p = b.office.createProject({ name, folder: spot(name.toLowerCase()), categoryId: category?.id ?? null });
  return { project: p, pm: b.office.addEmployee({ projectId: p.id, name: manager, title: 'Project manager', vendor, tier: 'manager', managerId: chief.id }) };
}

test('an office has no categories until one is made: names, order, the ready-made three, and taking one away', () => {
  const b = bench();
  assert.deepEqual(b.office.categories(), []);
  assert.deepEqual(b.office.status().categories, []);
  assert.equal(b.project.categoryId, null);

  assert.throws(() => b.office.addCategory({ name: '  ' }), /needs a name/);
  assert.throws(() => b.office.applyCategoryTemplate('toString'), /no such template/);
  const made = b.office.applyCategoryTemplate('magi');
  assert.deepEqual(made.map((c) => [c.name, c.purpose, c.position]), [['Melchior', 'Work', 0], ['Balthasar', 'Passion projects and R&D', 1], ['Casper', 'Everyday life', 2]]);
  assert.ok(made.every((c) => c.persona.length > 40 && c.vault === null));
  assert.throws(() => b.office.applyCategoryTemplate('magi'), /categories already/);

  assert.throws(() => b.office.addCategory({ name: 'casper' }), /already a category called casper/);
  assert.throws(() => b.office.updateCategory(made[0].id, { name: 'CASPER' }), /already a category/);
  assert.throws(() => b.office.updateCategory(made[0].id, { persona: 'x'.repeat(2001) }), /at most 2000 characters/);
  assert.equal(b.office.updateCategory(made[0].id, { name: 'MELCHIOR', purpose: 'Work\nand more' }).purpose, 'Work and more', 'a purpose is one line');
  assert.equal(b.office.categories()[0].name, 'MELCHIOR', 'its own name in other capitals is not a clash');

  // The order is the owner's: every category once, the first is home.
  assert.throws(() => b.office.orderCategories([made[2].id, made[0].id]), /every category once/);
  assert.throws(() => b.office.orderCategories([made[2].id, made[0].id, made[0].id]), /every category once/);
  assert.deepEqual(b.office.orderCategories([made[2].id, made[0].id, made[1].id]).map((c) => c.name), ['Casper', 'MELCHIOR', 'Balthasar']);

  // Taking one away closes the gap it leaves in the order.
  assert.deepEqual(b.office.removeCategory(made[0].id), { name: 'MELCHIOR', projects: [] });
  assert.deepEqual(b.office.categories().map((c) => [c.name, c.position]), [['Casper', 0], ['Balthasar', 1]]);
  assert.throws(() => b.office.removeCategory(made[0].id), /No such category/);

  for (let i = 0; i < 18; i++) b.office.addCategory({ name: `Kind ${i}` });
  assert.throws(() => b.office.addCategory({ name: 'One too many' }), /at most 20 categories/);
  assert.throws(() => b.office.createProject({ name: 'Lost', folder: spot('lost'), categoryId: 'cat_nothing' }), /No such category/);
  done(b);
});

test('a category\'s persona reaches everyone in its projects and nobody else, and the orchestrator is told who sits where', async () => {
  const books: Record<string, string[]> = {};
  const note = (name: string) => (_n: number, req: { handbook: string }) => { (books[name] ??= []).push(req.handbook); return { text: 'ok' }; };
  const b = bench({ chief: note('chief'), 'work-pm': note('work-pm'), maker: note('maker'), 'life-pm': note('life-pm'), 'loose-pm': note('loose-pm') });
  const chief = b.hire('chief', 'claude', null, { tier: 'orchestrator' });
  const [work, life] = [b.office.addCategory({ name: 'Melchior', purpose: 'Work', persona: 'Crisp and exact.' }), b.office.addCategory({ name: 'Casper', purpose: 'Everyday life', persona: 'Warm and playful.' })];
  const a = team(b, 'Film', 'work-pm', chief, work);
  const maker = b.office.addEmployee({ projectId: a.project.id, name: 'maker', title: 'Builder', vendor: 'codex', managerId: a.pm.id });
  const c = team(b, 'Home', 'life-pm', chief, life);
  const loose = team(b, 'Odd', 'loose-pm', chief, null);

  for (const e of [chief, a.pm, maker, c.pm, loose.pm]) b.office.send(e.id, 'Hello.');
  await b.office.idle();
  assert.match(books['work-pm'][0], /belongs to the category "Melchior" \(Work\)\.\nHow work is done in Melchior: Crisp and exact\./);
  assert.match(books.maker[0], /How work is done in Melchior: Crisp and exact\./, 'a worker in the project reads it too');
  assert.match(books['life-pm'][0], /How work is done in Casper: Warm and playful\./);
  assert.doesNotMatch(books['life-pm'][0], /Melchior|Crisp/, 'another category\'s persona is not told');
  assert.doesNotMatch(books['loose-pm'][0], /category/, 'a project in no category is told of none');
  assert.doesNotMatch(books.chief[0], /How work is done in/, 'the orchestrator sits above them and takes on no persona');
  assert.match(books.chief[0], /- Melchior \(Work\): work-pm\n- Casper \(Everyday life\): life-pm\n- In no category: loose-pm\n/, 'it is told which manager sits where');

  // Claude is handed the handbook with every turn: the new text is there next time. Codex, in a conversation that
  // began before, is sent it as mail.
  b.office.updateCategory(work.id, { persona: 'Measure twice.' });
  const told = b.mail('to_id = ? AND from_id = ?', maker.id, 'office').at(-1)!;
  assert.match(told.body, /category "Melchior" \(Work\)\. How work is done in Melchior: Measure twice\./);
  assert.equal(b.mail('to_id = ? AND from_id = ?', a.pm.id, 'office').filter((m) => /Measure twice/.test(m.body)).length, 0, 'Claude reads it in the handbook, not twice');
  b.office.send(a.pm.id, 'Again.');
  await b.office.idle();
  assert.match(books['work-pm'][1], /How work is done in Melchior: Measure twice\./);
  assert.doesNotMatch(books['work-pm'][1], /Crisp/);
  done(b);
});

test('managers are each other\'s peers inside one category; what crosses goes through the orchestrator', async () => {
  const b = bench({ 'film-pm': (n) => (n === 2 ? { out: [msg('home-pm', 'note', 'What is in your notes?'), msg('ad-pm', 'note', 'Hello.')], text: 'sent' } : { text: 'ok' }) });
  const chief = b.hire('chief', 'claude', null, { tier: 'orchestrator' });
  const [work, life] = [b.office.addCategory({ name: 'Melchior' }), b.office.addCategory({ name: 'Casper' })];
  const film = team(b, 'Film', 'film-pm', chief, work);
  const ad = team(b, 'Ad', 'ad-pm', chief, work);
  const home = team(b, 'Home', 'home-pm', chief, life);
  const odd = team(b, 'Odd', 'odd-pm', chief, null);
  const odder = team(b, 'Odder', 'odder-pm', chief, null);

  assert.deepEqual(allowed(b, film.pm), ['ad-pm', 'chief']);
  assert.deepEqual(allowed(b, home.pm), ['chief'], 'alone in its category: only the orchestrator');
  assert.deepEqual(allowed(b, odd.pm), ['chief', 'odder-pm'], 'those in no category are peers among themselves');
  assert.deepEqual(allowed(b, chief).sort(), ['ad-pm', 'film-pm', 'home-pm', 'odd-pm', 'odder-pm', 'owner'], 'the orchestrator writes to them all');

  // A message across categories is not delivered, and the sender is told who it may write to.
  b.office.send(film.pm.id, 'Start.');
  await b.office.idle();
  b.office.send(film.pm.id, 'Ask around.');
  await b.office.idle();
  assert.equal(b.mail('to_id = ?', home.pm.id).length, 0);
  assert.equal(b.mail('to_id = ? AND from_id = ?', ad.pm.id, film.pm.id).length, 1);
  assert.match(b.mail('to_id = ? AND from_id = ?', film.pm.id, 'office').at(-1)!.body, /you may not message home-pm/);

  // A direct line is the owner's way across.
  b.office.updateEmployee(film.pm.id, { directLines: [home.pm.id] });
  assert.deepEqual(allowed(b, film.pm), ['ad-pm', 'chief', 'home-pm']);
  b.office.updateEmployee(film.pm.id, { directLines: [] });

  // Moving a project changes who its manager may write to, and whoever is in a conversation is told.
  b.office.moveProject(film.project.id, life.id);
  assert.deepEqual(allowed(b, film.pm), ['chief', 'home-pm']);
  assert.deepEqual(allowed(b, ad.pm), ['chief']);
  assert.match(b.mail('to_id = ? AND from_id = ?', film.pm.id, 'office').at(-1)!.body, /changed which project sits in which category\. You may message only: chief, home-pm\./);
  assert.equal(b.mail('to_id = ? AND from_id = ?', home.pm.id, 'office').length, 0, 'someone with no conversation yet reads it in the handbook');

  // Taking the category away leaves its projects with those in none.
  b.office.removeCategory(life.id);
  assert.deepEqual(allowed(b, film.pm), ['chief', 'home-pm', 'odd-pm', 'odder-pm']);
  assert.equal(project(b, 'Film').categoryId, null);
  assert.equal(odder.project.categoryId, null);
  done(b);
});

test('a category\'s own notes folder is read in the office vault\'s place, by its projects and no others', () => {
  const b = bench();
  const chief = b.hire('chief', 'claude', null, { tier: 'orchestrator' });
  const notes = spot('second-brain'), third = spot('third-brain'), other = spot('other');
  const [work, life] = [b.office.addCategory({ name: 'Melchior' }), b.office.addCategory({ name: 'Casper' })];
  const film = team(b, 'Film', 'film-pm', chief, work);
  const home = team(b, 'Home', 'home-pm', chief, life);
  b.office.createProject({ name: 'Out', folder: spot('out'), categoryId: life.id });
  b.office.setVault(notes);
  b.office.shareFolder(project(b, 'Out').id, notes, false);   // a project that reads no vault
  assert.deepEqual([shared(b, 'Film'), shared(b, 'Home'), shared(b, 'Out')], [[notes], [notes], []]);

  // What may not be a category's folder.
  assert.throws(() => b.office.setCategoryVault(life.id, null), /no notes folder of its own/);
  assert.throws(() => b.office.setCategoryVault(life.id, notes), /is the office vault/);
  assert.throws(() => b.office.setCategoryVault(life.id, b.office.home), /data folder/);
  assert.throws(() => b.office.setCategoryVault(life.id, join(third, 'missing')), /existing folder/);

  // The question names who reads it, who writes, and changes nothing.
  const plan = b.office.categoryVaultPlan(life.id, third);
  assert.deepEqual([plan.projects.map((p) => p.name), plan.was, plan.next, plan.writers.map((e) => e.name), plan.strips], [['Home'], [notes], [third], ['home-pm'], []]);
  assert.deepEqual(shared(b, 'Home'), [notes]);
  assert.deepEqual(b.office.setCategoryVault(life.id, third), { folder: third, projects: ['Home'] });
  assert.deepEqual([shared(b, 'Film'), shared(b, 'Home'), shared(b, 'Out'), shared(b, 'Test')], [[notes], [third], [], [notes]], 'nobody outside the category is given it, and a project that reads no vault still reads none');
  assert.equal(b.office.categories().find((c) => c.id === life.id)!.vault, third);
  assert.throws(() => b.office.setCategoryVault(work.id, third), /notes folder of Casper\. A folder is one category's own/);
  assert.throws(() => b.office.setCategoryVault(life.id, third), /already/);
  assert.throws(() => b.office.setVault(third), /notes folder of the category Casper/, 'and it cannot become everyone\'s by being made the vault');
  assert.throws(() => b.office.shareFolder(film.project.id, third), /only its own projects read\. Put Film in Casper/, 'nor one project\'s by being shared from a terminal');
  assert.throws(() => b.office.createProject({ name: 'Side', folder: spot('side'), extraFolders: [third] }), /only its own projects read/);

  // A project made there reads it; the window's form says which category.
  const host = new Host(b.office);
  const made = host.call('newProject', [{ name: 'Money', categoryId: life.id }]) as { projectId: string };
  assert.deepEqual(b.office.store.project(made.projectId)!.extraFolders, [third]);
  assert.equal(b.office.store.project(made.projectId)!.categoryId, life.id);
  assert.throws(() => host.call('newProject', [{ name: 'Nowhere', categoryId: 'cat_none' }]), /No such category/);
  assert.equal(project(b, 'Nowhere'), undefined, 'and nothing is made');

  // Moving in and out swaps what is read, and says so first.
  const into = b.office.movePlan(film.project.id, life.id);
  assert.deepEqual([into.gains, into.loses, into.writers.map((e) => e.name)], [[third], [notes], ['film-pm']]);
  b.office.moveProject(film.project.id, life.id);
  assert.deepEqual(shared(b, 'Film'), [third]);
  assert.deepEqual(b.office.movePlan(film.project.id, work.id).gains, [notes]);
  b.office.moveProject(film.project.id, work.id);
  assert.deepEqual(shared(b, 'Film'), [notes]);
  const none = b.office.movePlan(project(b, 'Out').id, null);
  assert.deepEqual([none.gains, none.loses], [[], []]);
  b.office.moveProject(project(b, 'Out').id, null);
  assert.deepEqual(shared(b, 'Out'), [], 'a project that reads no vault reads none where it goes');

  // The office vault changes for those who read it, and not for the category that has its own.
  b.office.setVault(other);
  assert.deepEqual([shared(b, 'Film'), shared(b, 'Home'), shared(b, 'Money')], [[other], [third], [third]]);

  // The orchestrator sits above the categories.
  assert.throws(() => b.office.moveProject(b.project.id, life.id), /where the orchestrator sits/);

  // A project that concluded there is not handed a folder chosen while nobody worked in it.
  b.office.concludeProject(made.projectId);
  assert.throws(() => b.office.moveProject(made.projectId, work.id), /has concluded/);
  const swap = spot('fourth');
  const change = b.office.categoryVaultPlan(life.id, swap);
  assert.deepEqual([change.projects.map((p) => p.name), change.later.map((p) => p.name)], [['Home'], ['Money']]);
  b.office.setCategoryVault(life.id, swap);
  assert.deepEqual([shared(b, 'Home'), shared(b, 'Money')], [[swap], []]);

  // Without its own folder the category reads the office vault again; and removing a category does the same.
  assert.deepEqual(b.office.setCategoryVault(life.id, null), { folder: null, projects: ['Home'] });
  assert.deepEqual(shared(b, 'Home'), [other]);
  b.office.setCategoryVault(life.id, third);
  const gone = b.office.removePlan(life.id);
  assert.deepEqual([gone.projects.map((p) => p.name), gone.later.map((p) => p.name), gone.gains, gone.loses], [['Home'], ['Money'], [other], [third]]);
  b.office.removeCategory(life.id);
  assert.deepEqual([shared(b, 'Home'), project(b, 'Home').categoryId, project(b, 'Money').categoryId], [[other], null, null]);
  done(b);
});

test('a category\'s notes folder overlaps nothing a project outside it is given: no folder inside it, none around it', async () => {
  const b = bench();
  const chief = b.hire('chief', 'claude', null, { tier: 'orchestrator' });
  const root = spot('root'), notes = join(root, 'notes'), inner = join(notes, 'Personal');
  const area = spot('area'), third = join(area, 'third'), deep = join(third, 'deep'), diary = join(third, 'diary');
  for (const d of [inner, deep, diary]) mkdirSync(d, { recursive: true });
  const [work, life, odd] = ['Melchior', 'Casper', 'Balthasar'].map((name) => b.office.addCategory({ name }));
  const film = team(b, 'Film', 'film-pm', chief, work);
  const home = team(b, 'Home', 'home-pm', chief, life);
  b.office.setVault(notes);

  // A folder inside the vault everyone reads, or around it, is not a folder of the category's own.
  assert.throws(() => b.office.setCategoryVault(life.id, inner), /is inside the office vault/);
  assert.throws(() => b.office.setCategoryVault(life.id, root), /holds the office vault/);
  b.office.setCategoryVault(life.id, third);
  assert.throws(() => b.office.setCategoryVault(odd.id, deep), /is inside the notes folder of Casper\. A folder is one category's own/);

  // The vault, a shared folder, a project's own folder and a working folder: none is part of those notes or holds them.
  assert.throws(() => b.office.setVault(area), /holds the notes folder of the category Casper/);
  assert.throws(() => b.office.setVault(deep), /is inside the notes folder of the category Casper/);
  assert.throws(() => b.office.shareFolder(film.project.id, deep), /is inside the notes folder of the category Casper, which only its own projects read/);
  assert.throws(() => b.office.shareFolder(film.project.id, area), /holds the notes folder of the category Casper/);
  assert.throws(() => b.office.createProject({ name: 'Side', folder: spot('side'), extraFolders: [deep] }), /is inside the notes folder of the category Casper/);
  assert.throws(() => b.office.createProject({ name: 'Side', folder: deep }), /is inside the notes folder of the category Casper/);
  assert.throws(() => b.office.createProject({ name: 'Side', folder: area, categoryId: work.id }), /holds the notes folder of the category Casper/);
  assert.equal(project(b, 'Side'), undefined, 'and nothing is made');
  assert.throws(() => b.office.addEmployee({ projectId: film.project.id, name: 'lodger', title: 'Builder', vendor: 'claude', managerId: film.pm.id, cwd: deep }), /is inside the notes folder of the category Casper/);
  assert.deepEqual([shared(b, 'Film'), shared(b, 'Test')], [[notes], [notes]]);

  // Its own projects may work and read there: that is what the folder is for.
  b.office.shareFolder(home.project.id, deep);
  const kept = team(b, 'Diary', 'diary-pm', chief, life);
  b.office.addEmployee({ projectId: kept.project.id, name: 'keeper', title: 'Writer', vendor: 'claude', managerId: kept.pm.id, cwd: diary });

  // Leaving the category, a project takes no part of its notes along; one that works inside them stays.
  const out = b.office.movePlan(home.project.id, null);
  assert.deepEqual([out.gains, out.loses], [[notes], [third, deep]]);
  b.office.moveProject(home.project.id, work.id);
  assert.deepEqual(shared(b, 'Home'), [notes]);
  assert.throws(() => b.office.moveProject(kept.project.id, null), /Diary keeps its work in a folder that overlaps .*the notes folder of Casper/);
  assert.equal(project(b, 'Diary').categoryId, life.id);

  // A folder that a project outside the category already works in or reads is refused, by name.
  const lot = spot('lot'), shed = join(lot, 'shed'), yard = spot('yard');
  mkdirSync(shed);
  b.office.shareFolder(film.project.id, shed);
  assert.throws(() => b.office.categoryVaultPlan(odd.id, lot), /Film reads a folder that overlaps .* and is not in Balthasar/);
  assert.throws(() => b.office.categoryVaultPlan(odd.id, shed), /Film reads a folder that overlaps/);
  assert.throws(() => b.office.categoryVaultPlan(odd.id, film.project.folder), /Film keeps its work in a folder that overlaps/);
  const roamer = b.office.addEmployee({ projectId: film.project.id, name: 'roamer', title: 'Builder', vendor: 'claude', managerId: film.pm.id, cwd: yard });
  assert.throws(() => b.office.categoryVaultPlan(odd.id, yard), /Film keeps its work in a folder that overlaps/);
  b.office.archive(roamer.id);
  assert.throws(() => b.office.categoryVaultPlan(odd.id, yard), /Film keeps its work in a folder that overlaps/, 'someone in the archive comes back to the folder they had');
  assert.equal(b.office.categoryVaultPlan(work.id, lot).folder, lot, 'the category they are in may have it');

  // A project that concluded outside the category stops sharing what overlaps the folder: reopened, it does not read those notes.
  const old = team(b, 'Old', 'old-pm', chief, null);
  const barn = spot('barn'), loft = join(barn, 'loft');
  mkdirSync(loft);
  b.office.shareFolder(old.project.id, barn);
  b.office.concludeProject(old.project.id);
  assert.throws(() => b.office.categoryVaultPlan(odd.id, old.project.folder), /Old \(concluded\) keeps its work in a folder that overlaps/);
  assert.deepEqual(b.office.categoryVaultPlan(odd.id, loft).strips.map((p) => p.name), ['Old']);
  assert.deepEqual(shared(b, 'Old'), [barn], 'asking changes nothing');
  b.office.setCategoryVault(odd.id, loft);
  assert.deepEqual(shared(b, 'Old'), []);
  b.office.reopenProject(old.project.id);
  assert.deepEqual(shared(b, 'Old'), []);

  // Whatever the records say by the time a project comes back, or a turn starts, is checked again.
  b.office.concludeProject(old.project.id);
  b.office.store.update('projects', old.project.id, { extraFolders: [barn, notes] });
  b.office.reopenProject(old.project.id);
  assert.deepEqual(shared(b, 'Old'), [notes], 'a folder that holds another category\'s notes is left behind');
  b.office.store.update('projects', film.project.id, { extraFolders: [notes, loft] });
  b.plays['film-pm'] = () => ({ text: 'ok' });
  b.office.send(film.pm.id, 'Go.');
  await b.office.idle();
  assert.equal(b.turns['film-pm'] ?? 0, 0, 'no turn starts with another category\'s notes in hand');
  assert.match(b.office.store.employee(film.pm.id)!.statusNote ?? '', /is the notes folder of the category Balthasar, which only its own projects read/);
  done(b);
});

test('what overlaps a category\'s notes goes with them: on a change of folder and when the category is removed', () => {
  const b = bench();
  const chief = b.hire('chief', 'claude', null, { tier: 'orchestrator' });
  const notes = spot('notes'), third = spot('third'), deep = join(third, 'deep'), desk = join(third, 'desk'), fourth = spot('fourth');
  for (const d of [deep, desk]) mkdirSync(d);
  const life = b.office.addCategory({ name: 'Casper' });
  const home = team(b, 'Home', 'home-pm', chief, life);
  const money = team(b, 'Money', 'money-pm', chief, life);
  const out = b.office.createProject({ name: 'Out', folder: spot('out'), categoryId: life.id });
  b.office.setVault(notes);
  b.office.shareFolder(out.id, notes, false);   // reads no vault, and later one part of the category's notes
  b.office.setCategoryVault(life.id, third);
  const past = team(b, 'Past', 'past-pm', chief, life);
  for (const p of [home.project, out, past.project]) b.office.shareFolder(p.id, deep);
  b.office.addEmployee({ projectId: money.project.id, name: 'clerk', title: 'Writer', vendor: 'claude', managerId: money.pm.id, cwd: desk });
  b.office.concludeProject(past.project.id);
  assert.deepEqual([shared(b, 'Home'), shared(b, 'Money'), shared(b, 'Out'), shared(b, 'Past')], [[third, deep], [third], [deep], [deep]]);

  // Another folder in its place: a part of the old notes is not kept by anyone, and the question says so.
  const change = b.office.categoryVaultPlan(life.id, fourth);
  assert.deepEqual(change.sheds.map((x) => [x.project.name, x.folders]), [['Home', [deep]], ['Out', [deep]], ['Past', [deep]]]);
  assert.deepEqual(change.stays.map((p) => p.name), ['Money'], 'and who goes on working inside them');
  const host = new Host(b.office);
  const view = host.call('categoryVaultPlan', [life.id, fourth]) as { sheds: string[]; stays: string[]; check: string };
  assert.deepEqual([view.sheds, view.stays], [[deep], ['Money']]);
  assert.ok(view.check.includes(deep), 'the yes is for these facts');
  b.office.setCategoryVault(life.id, fourth);
  assert.deepEqual([shared(b, 'Home'), shared(b, 'Money'), shared(b, 'Out'), shared(b, 'Past')], [[fourth], [fourth], [], []]);

  // Taking the notes folder off the category does the same.
  b.office.setCategoryVault(life.id, third);
  b.office.shareFolder(home.project.id, deep);
  assert.deepEqual(b.office.categoryVaultPlan(life.id, null).sheds.map((x) => [x.project.name, x.folders]), [['Home', [deep]]]);
  b.office.setCategoryVault(life.id, null);
  assert.deepEqual(shared(b, 'Home'), [notes]);

  // And so does removing the category: nobody is left reading a part of what it said they no longer read.
  b.office.setCategoryVault(life.id, third);
  for (const p of [home.project, out]) b.office.shareFolder(p.id, deep);
  const gone = team(b, 'Gone', 'gone-pm', chief, life);
  b.office.shareFolder(gone.project.id, deep);
  b.office.concludeProject(gone.project.id);
  const plan = b.office.removePlan(life.id);
  assert.deepEqual([plan.gains, plan.loses, plan.stays.map((p) => p.name)], [[notes], [third, deep], ['Money']]);
  const shown = host.call('categoryRemovePlan', [life.id]) as { loses: string[]; stays: string[] };
  assert.deepEqual([shown.loses, shown.stays], [[third, deep], ['Money']]);
  b.office.removeCategory(life.id);
  assert.deepEqual([shared(b, 'Home'), shared(b, 'Money'), shared(b, 'Out'), shared(b, 'Gone')], [[notes], [notes], [], []]);
  done(b);
});

test('a folder a Codex sandbox could not be kept out of is not handed over by a move, and the orchestrator sits in no category', () => {
  const b = bench();
  const chief = b.hire('chief', 'claude', null, { tier: 'orchestrator' });
  const root = spot('root'), notes = join(root, 'notes'), third = spot('third');
  mkdirSync(notes);
  const life = b.office.addCategory({ name: 'Casper' });
  const home = team(b, 'Home', 'home-pm', chief, life);
  b.office.setCategoryVault(life.id, third);
  b.office.setVault(notes);
  assert.deepEqual(shared(b, 'Home'), [third]);

  // Someone under Codex's sandbox whose own folder holds the vault could change it without the vault right.
  b.office.addEmployee({ projectId: home.project.id, name: 'boxed', title: 'Builder', vendor: 'codex', managerId: home.pm.id, permission: 'edit', cwd: root });
  assert.throws(() => b.office.moveProject(home.project.id, null), /boxed works under Codex's sandbox in a folder that overlaps/);
  assert.equal(project(b, 'Home').categoryId, life.id);

  // And nobody seats the orchestrator in a project that is in a category.
  const late = bench();
  const cat = late.office.addCategory({ name: 'Melchior' });
  late.office.moveProject(late.project.id, cat.id);
  assert.throws(() => late.hire('chief', 'claude', null, { tier: 'orchestrator' }), /sits above the categories/);
  done(late);
  done(b);
});

test('the window names a project and a category; what is read changes only on the yes the app was given', async () => {
  const b = bench();
  const chief = b.hire('chief', 'claude', null, { tier: 'orchestrator' });
  const host = new Host(b.office);
  const notes = spot('second-brain'), third = spot('third-brain');
  const film = team(b, 'Film', 'film-pm', chief, null);
  b.office.setVault(notes);

  // What the page may do by itself: make, describe and order categories.
  const cats = host.call('categoryTemplate', ['magi']) as Array<{ id: string; name: string }>;
  const [work, , life] = cats;
  assert.deepEqual(Object.keys(cats[0]).sort(), ['id', 'name', 'persona', 'position', 'purpose', 'vault']);
  assert.equal((host.call('setCategory', [work.id, { persona: 'Plain words.' }]) as { persona: string }).persona, 'Plain words.');
  assert.throws(() => host.call('addCategory', [{ purpose: 'No name' }]), /needs a name/);
  assert.throws(() => host.call('setCategory', [work.id, { persona: 7 }]), /cannot use/);
  assert.deepEqual(host.call('orderCategories', [[life.id, work.id, cats[1].id]]), [life.id, work.id, cats[1].id]);
  host.call('orderCategories', [[work.id, cats[1].id, life.id]]);
  const templates = (host.call('settings', []) as { categoryTemplates: Array<{ key: string; categories: Array<{ name: string }> }> }).categoryTemplates;
  assert.deepEqual(templates.map((t) => [t.key, t.categories.map((c) => c.name)]), [['magi', ['Melchior', 'Balthasar', 'Casper']]]);

  // The app's side: the owner says yes to one set of facts, and a yes to other facts is refused.
  const link = join(spot('links'), 'third');
  symlinkSync(third, link);
  const shown = host.call('categoryVaultPlan', [life.id, link]) as { folder: string; check: string; category: string };
  assert.deepEqual([shown.folder, shown.category], [third, 'Casper'], 'the question shows the folder as the disk resolves it');
  assert.throws(() => host.call('categoryVaultSet', [life.id, link, shown.check]), /changed while you were choosing/);
  assert.throws(() => host.call('categoryVaultSet', [life.id, third, 'something else']), /changed while you were deciding/);
  assert.deepEqual(host.call('categoryVaultSet', [life.id, third, shown.check]), { folder: third, projects: [] });

  const move = host.call('movePlan', [film.project.id, life.id]) as { gains: string[]; loses: string[]; writers: string[]; check: string };
  assert.deepEqual([move.gains, move.loses, move.writers], [[third], [notes], ['film-pm']]);
  // Someone joins the project after the box was shown: the yes named other people, so it does not count.
  b.office.addEmployee({ projectId: film.project.id, name: 'runner', title: 'Runner', vendor: 'claude', managerId: film.pm.id, permission: 'bypass' });
  assert.throws(() => host.call('moveSet', [film.project.id, life.id, move.check]), /changed while you were deciding/);
  assert.deepEqual(project(b, 'Film').extraFolders, [notes]);
  const again = host.call('movePlan', [film.project.id, life.id]) as { free: string[]; check: string };
  assert.deepEqual(again.free, ['runner']);
  assert.deepEqual(host.call('moveSet', [film.project.id, life.id, again.check]), { project: 'Film', category: 'Casper' });
  assert.deepEqual(project(b, 'Film').extraFolders, [third]);

  // What the window reads: each category with what is in it and what it used today.
  b.office.send(film.pm.id, 'Hello.');
  await b.office.idle();
  const status = host.call('status', []) as { categories: Array<Record<string, unknown>>; projects: Array<{ name: string; categoryId: string | null }> };
  assert.deepEqual(status.categories.map((c) => [c.name, c.position, c.home, c.vault, (c.projects as string[]).length, c.employees, c.callsToday, c.tokensToday]), [
    ['Melchior', 0, true, null, 0, 0, 0, { in: 0, cached: 0, out: 0 }],
    ['Balthasar', 1, false, null, 0, 0, 0, { in: 0, cached: 0, out: 0 }],
    ['Casper', 2, false, third, 1, 2, 1, { in: 100, cached: 0, out: 20 }],
  ]);
  assert.deepEqual(status.projects.map((p) => [p.name, p.categoryId]), [['Test', null], ['Film', life.id]]);
  assert.equal((host.call('chat', [film.pm.id]) as { project: { categoryId: string } }).project.categoryId, life.id);

  const remove = host.call('categoryRemovePlan', [life.id]) as { projects: string[]; gains: string[]; loses: string[]; check: string };
  assert.deepEqual([remove.projects, remove.gains, remove.loses], [['Film'], [notes], [third]]);
  assert.throws(() => host.call('categoryRemove', [life.id, '']), /changed while you were deciding/);
  assert.deepEqual(host.call('categoryRemove', [life.id, remove.check]), { name: 'Casper', projects: ['Film'] });
  assert.deepEqual(project(b, 'Film').extraFolders, [notes]);

  // The page's own list holds none of the calls that change what is read: those are reached through the app's boxes.
  const main = readFileSync(fileURLToPath(new URL('../../app/main.cjs', import.meta.url)), 'utf8');
  const may = main.slice(main.indexOf('const PAGE_MAY'), main.indexOf(']);', main.indexOf('const PAGE_MAY')));
  for (const name of ['addCategory', 'setCategory', 'orderCategories', 'categoryTemplate']) assert.ok(may.includes(`'${name}'`), `${name} is the page's to call`);
  for (const name of ['movePlan', 'moveSet', 'categoryRemovePlan', 'categoryRemove', 'categoryVaultPlan', 'categoryVaultSet', 'vaultSet']) assert.ok(!may.includes(`'${name}'`), `${name} is not`);
  done(b);
});

test('an office made before there were categories opens as it was, with none', () => {
  const b = bench();
  const chief = b.hire('chief', 'claude', null, { tier: 'orchestrator' });
  b.hire('pm', 'claude', chief, { tier: 'manager' });
  // What an older program left behind: no table of categories, and projects that do not say where they sit.
  b.office.store.db.exec('DROP TABLE categories; ALTER TABLE projects DROP COLUMN category_id;');
  b.office.close();
  const office = b.reopen();
  assert.deepEqual(office.categories(), []);
  assert.equal(office.store.project(b.project.id)!.categoryId, null);
  assert.deepEqual((new Host(office).call('status', []) as { categories: unknown[]; projects: Array<{ categoryId: null }> }).projects.map((p) => p.categoryId), [null]);
  const cat = office.addCategory({ name: 'Melchior' });
  const second = office.createProject({ name: 'Second', folder: spot('second') });
  assert.equal(office.moveProject(second.id, cat.id).categoryId, cat.id);
  done(b);
});

test('the terminal makes, fills and removes categories, and says what a move changes', () => {
  const b = bench();
  b.hire('chief', 'claude', null, { tier: 'orchestrator' });
  const second = spot('Second');
  b.office.createProject({ name: 'Second', folder: second });
  const third = spot('third-brain');
  b.office.close();
  const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
  const nowhere = join(b.home, 'not-a-program');
  const office = (...args: string[]) => {
    const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], {
      env: { ...process.env, MAGI_HOME: b.home, MAGI_CLAUDE_BIN: nowhere, MAGI_CODEX_BIN: nowhere, MAGI_AGY_BIN: nowhere }, encoding: 'utf8', timeout: 20_000,
    });
    return `${r.stdout}${r.stderr}`.trim();
  };
  assert.match(office('categories'), /No categories/);
  assert.match(office('category', 'template', 'magi'), /Made Melchior \(Work\), Balthasar \(Passion projects and R&D\), Casper \(Everyday life\)\. Melchior is home/);
  assert.match(office('category', 'vault', 'casper', third), /Casper has its own notes folder: .*third-brain\. The projects you put there will read it\. No other project is given it/);
  assert.match(office('category', 'move', 'Second', 'Casper'), /Second is in Casper now\. Its employees now read .*third-brain\./);
  assert.match(office('category', 'move', 'Second', 'Nowhere'), /No category called "Nowhere"/);
  assert.match(office('category', 'set', 'Balthasar', '--purpose', 'Experiments'), /Balthasar: Experiments\./);
  assert.match(office('category', 'order', 'Casper', 'Melchior'), /every category once/);
  assert.match(office('category', 'order', 'Casper', 'Melchior', 'Balthasar'), /The order is now: Casper, Melchior, Balthasar\. Casper is home/);
  const list = office('categories');
  assert.match(list, /Casper  \(home\)  Everyday life\n  its own notes: .*third-brain\n[^\n]+\n  Second\n/);
  assert.match(office('status'), /Second  \[Casper\]/);
  assert.match(office('category', 'remove', 'Casper'), /Category Casper removed\. Second sits in no category now\. They are no longer given .*third-brain\./);
  assert.match(office('category', 'shuffle'), /Say what to do with a category/);
  rmSync(b.home, { recursive: true, force: true });
});
