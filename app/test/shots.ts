// A test run of the window: build a small made-up office in a temp folder, open the window on it with a stand-in
// for the claude program, walk it through its screens and save a picture of each. No real call is made and the
// real office (~/AgentOffice) is not touched. Run with: npm run test:window   (add a folder name to keep the pictures there)
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import type { TurnRequest } from '../../engine/src/adapters/adapter.ts';
import { FakeAdapter } from '../../engine/src/adapters/fake.ts';
import type { FakeStep } from '../../engine/src/adapters/fake.ts';
import { Engine } from '../../engine/src/engine.ts';

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const root = mkdtempSync(join(realpathSync(tmpdir()), 'office-window-'));
const home = join(root, 'home');
const shots = process.argv[2] ? resolve(process.argv[2]) : join(root, 'shots');
for (const d of [home, shots]) mkdirSync(d, { recursive: true });
const folder = (name: string) => { const d = join(root, 'work', name); mkdirSync(d, { recursive: true }); return d; };

/** A plain grey picture, so the dock has something to show. */
function png(w: number, h: number): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const door = x > w * 0.62 && x < w * 0.7 && y > h * 0.3 ? 70 : 0;
      const v = Math.round(26 + 30 * (1 - Math.abs(x / w - 0.5) * 2) * (y / h)) + door;
      raw.fill(v, y * (w * 3 + 1) + 1 + x * 3, y * (w * 3 + 1) + 4 + x * 3);
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, sum]);
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// ------------------------------------------------------------------ the made-up office

const scene = folder('scene-12');
writeFileSync(join(scene, 'frame-04.png'), png(640, 360));
writeFileSync(join(scene, 'timing.html'), '<!doctype html><title>Shot timing</title><p>Shot timing page.</p>');
const LIST = ['01  4 s  wide, 90° field of view   static', '02  3 s  mid    handheld follow', '03  5 s  close  static', '…   9 more'].join('\n');

const turns: Record<string, number> = {};
const plays: Record<string, (n: number, req: TurnRequest) => FakeStep> = {
  orchestrator: (n) => (n === 1
    ? { text: 'Passed to the Scene 12 lead, with the three-round limit.', out: [{ type: 'message', to: 'lead', kind: 'instruction', body: 'Get a 12-shot list for Scene 12 approved today. Use the writer and the critic, three rounds at most.' }] }
    : { text: 'Both agree on version 3. It needs your approval before it goes to the edit.', out: [{ type: 'review', title: 'Shot list v3 · 12 shots · 45 s', files: [join(scene, 'frame-04.png')] }] }),
  lead: (n) => (n === 1
    ? { text: 'Brief sent to the writer. The critic reviews each version before it comes back to me.', out: [{ type: 'message', to: 'writer', kind: 'instruction', body: 'Write a 12-shot list for the 45-second night corridor scene. Handheld or static only, practical light only. Report back to me once the critic has seen it.' }] }
    : {
      text: 'Version 3 is done and the critic has approved it.',
      out: [{ type: 'suggest', name: 'storyboarder', title: 'Storyboard artist', job: 'Draws the boards from the approved shot list.', brief: 'Draw boards for the 12 approved shots. The list is in the writer’s chat.', files: [], why: 'Drawing the boards is a job of its own. Hire someone for it and I will hand over the shot list.' }],
    }),
  writer: (n) => (n === 1
    ? {
      text: 'Version 2 is ready. I changed shots 4, 7 and 11 after the critic’s notes. The list and frame 04 are in the dock on the right.\n\n| # | Dur | Size | Move |\n|---|---|---|---|\n| 4 | 3 s | Full shot | Handheld, tracking behind |\n| 7 | 4 s | Medium | Static |\n| 11 | 2 s | Extreme close-up | Handheld, hold |',
      out: [
        { type: 'item', kind: 'image', title: 'Storyboard frame 04', path: join(scene, 'frame-04.png') },
        { type: 'item', kind: 'snippet', title: 'Shot list v2', text: LIST },
        { type: 'item', kind: 'link', title: 'Corridor lighting study', url: 'https://example.com/corridor-lighting-study' },
        { type: 'item', kind: 'html', title: 'Shot timing page', path: join(scene, 'timing.html') },
        { type: 'message', to: 'critic', kind: 'question', body: 'Does shot 11 still read as practical light only?' },
      ],
    }
    : { text: 'Version 3 done. Shot 11 now uses the door light only.' }),
  critic: () => ({ text: 'One problem left: shot 11 names a second light source, which breaks “practical light only”.' }),
  continuity: () => ({ error: { kind: 'other', message: 'The set plan could not be read: set_plan.json is not valid JSON (line 41).' } }),
};
const script = (req: TurnRequest): FakeStep => {
  const name = req.employee.name;
  turns[name] = (turns[name] ?? 0) + 1;
  return plays[name]?.(turns[name], req) ?? { text: `${name}: done.` };
};
const office = new Engine({ home, adapters: { claude: new FakeAdapter('claude', script), codex: new FakeAdapter('codex', script) }, config: { retryDelayMs: 0 } });
const company = office.createProject({ name: 'Company', folder: folder('company'), brief: 'The whole studio.' });
const sceneTeam = office.createProject({ name: 'Scene-12', folder: scene, brief: 'Storyboard for the night corridor scene.' });
const relight = office.createProject({ name: 'Relight', folder: folder('relight'), brief: 'The relight package.' });
const tools = office.createProject({ name: 'Tools', folder: folder('tools'), brief: 'Pipeline tools.' });
const hire = (projectId: string, name: string, title: string, vendor: 'claude' | 'codex', managerId: string | null, more: object = {}) =>
  office.addEmployee({ projectId, name, title, vendor, managerId, ...more });
const orchestrator = hire(company.id, 'orchestrator', 'Orchestrator', 'claude', null, { tier: 'orchestrator' });
const lead = hire(sceneTeam.id, 'lead', 'Project lead · Scene 12', 'claude', orchestrator.id, { tier: 'manager', model: 'opus' });
const writer = hire(sceneTeam.id, 'writer', 'Shot list writer', 'claude', lead.id, { description: 'Writes and revises the shot list from the brief.' });
hire(sceneTeam.id, 'critic', 'Critic', 'codex', lead.id, { permission: 'read_only' });
const continuity = hire(sceneTeam.id, 'continuity', 'Continuity checker', 'claude', lead.id, { effort: 'low' });
const relightPm = hire(relight.id, 'relight-pm', 'Project lead · Relight', 'codex', orchestrator.id, { tier: 'manager' });
hire(relight.id, 'grader', 'Grade matcher', 'claude', relightPm.id);
const temp = hire(relight.id, 'temp', 'Plate sorter', 'claude', relightPm.id);
const toolsPm = hire(tools.id, 'tools-pm', 'Project lead · Tools', 'claude', orchestrator.id, { tier: 'manager' });
const dev = hire(tools.id, 'dev', 'Pipeline developer', 'claude', toolsPm.id, { profile: 'full', permission: 'edit_run' });

office.loop(20);
office.send(orchestrator.id, 'Get a 12-shot list for Scene 12 approved today. Use the writer and the critic, three rounds at most.');
await office.idle();
office.send(writer.id, 'Keep shot 11 as the door light only. Do not add anything else.');
office.send(continuity.id, 'Check shot 9 against the set plan.');
office.send(temp.id, 'Sort the plates by lens.');
await office.idle();
office.archive(temp.id);
office.pauseEmployee(relightPm.id);
office.close();

// ------------------------------------------------------------------ the window, walked through its screens

const bin = join(root, 'claude-stand-in');
writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${here('../../engine/test/fake-claude.mjs')}" "$@"\n`);
chmodSync(bin, 0o755);
const open = (id: string) => `__office.act.openChat(${JSON.stringify(id)}); 0`;
/** What the buttons of the permission cards say, and whether each can be pressed. */
const buttons = `[...document.querySelectorAll('.card.ask .btn')].map((b) => b.textContent + (b.disabled ? ' (off)' : ' (on)')).join(', ')`;
/** Every permission card on the page: whether it is in a tab that is showing, and whether its yes can be pressed. */
const cards = `[...document.querySelectorAll('.card.ask')].map((c) => (c.offsetParent === null ? 'hidden' : 'shown') + ':' + (c.querySelector('.btn.go').disabled ? 'off' : 'on')).join(' ')`;
const plan = [
  { size: [1600, 1000], wait: 1500, shot: '01-start' },
  { js: open(writer.id), wait: 1200, shot: '02-chat' },
  // The picture in the dock comes through the window's own file reader; a broken one has no size.
  { js: `({ pictureShown: [...document.querySelectorAll('.dock img, img')].some((i) => i.complete && i.naturalWidth > 0) })` },
  { js: `document.querySelector('.msgs button.line')?.click(); 0`, wait: 600, shot: '03-chat-log-open' },
  { js: `({ picks: [...document.querySelectorAll('.chat:not([hidden]) .composer .pick')].map((p) => p.value).join(' | ') })` },
  { js: `__office.S.dock.tab = 'stats'; __office.act.render(); 0`, wait: 500, shot: '04-statistics' },
  { js: open(orchestrator.id), wait: 1200, shot: '05-review' },
  { js: open(continuity.id), wait: 1200, shot: '06-problem' },
  { js: `__office.S.dock.tab = 'preview'; ${open(dev.id)}`, wait: 900 },
  { js: `__office.call('send', ${JSON.stringify(dev.id)}, 'SLOW_STEPS please', []).then(() => 0)`, wait: 2600, shot: '07-live-steps' },
  { wait: 4200 },
  // A window that is not showing counts as not in front of anyone, and this test window never shows. So for the
  // permission steps the page is told whether it is showing, which also lets the run hide it on purpose.
  { js: `window.__hid = false; Object.defineProperty(document, 'hidden', { get: () => window.__hid }); __office.call('send', ${JSON.stringify(dev.id)}, 'ASK_SHORT please', []).then(() => 0)`, wait: 1300, shot: '08-permission-just-up' },
  { js: buttons, wait: 1600, shot: '09-permission-ready' },
  { js: buttons, wait: 100 },
  { js: `window.__hid = true; 0`, wait: 450 },
  { js: `({ windowHidden: ${cards} })`, wait: 50 },
  { js: `window.__hid = false; 0`, wait: 2400 },
  { js: `({ windowBack: ${cards} })`, wait: 50 },
  { js: `__office.openTab('inbox'); 0`, wait: 900, shot: '10-waiting-for-you' },
  { js: `({ away: ${cards} })`, wait: 50 },
  { js: `__office.openTab('chat:' + ${JSON.stringify(dev.id)}); 0`, wait: 350 },
  { js: `({ justBack: ${cards} })`, wait: 2300 },
  { js: `({ afterReading: ${cards} })`, wait: 50 },
  { js: `[...document.querySelectorAll('.card.ask')].find((c) => c.offsetParent !== null)?.querySelector('.btn.go')?.click(); 0`, wait: 1800, shot: '11-after-yes' },
  { js: `__office.openTab('graph'); 0`, wait: 900 },
  { js: `document.querySelectorAll('button.node')[2]?.click(); 0`, wait: 900, shot: '12-graph' },
  { js: `__office.openTab('archive'); 0`, wait: 900, shot: '13-archive' },
  { js: `__office.S.left.open = false; __office.S.dock.open = false; ${open(lead.id)}`, wait: 1200, shot: '14-panels-collapsed' },
  { js: `({ shut: [document.querySelector('.left').offsetWidth, document.querySelector('.dock').offsetWidth] })` },
  // The panels open again, at widths set the way a drag sets them; the suggestion to hire is a card in the chat.
  { js: `__office.S.left.open = true; __office.S.dock.open = true; __office.S.left.w = 320; __office.S.dock.w = 300; __office.act.render(); 0`, wait: 600, shot: '14b-panels-resized' },
  { js: `({ wide: [document.querySelector('.left').offsetWidth, document.querySelector('.dock').offsetWidth], suggestion: document.querySelectorAll('.chat:not([hidden]) .cards .card').length })` },
  { js: `__office.S.left.w = 260; __office.S.dock.w = 360; __office.act.render(); [...document.querySelectorAll('.chat:not([hidden]) .cards .btn.go')].pop()?.click(); 0`, wait: 900, shot: '14c-hire-from-suggestion' },
  { js: `({ hireForm: document.querySelector('.pop .pop-title')?.textContent ?? '', fields: document.querySelectorAll('.pop .field').length })` },
  { js: `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); [...document.querySelectorAll('.tree .row')].find((r) => r.textContent.startsWith('lead'))?.querySelector('.add')?.click(); 0`, wait: 900, shot: '14d-hire-under-a-manager' },
  { js: `({ hireUnder: document.querySelector('.pop .pop-title')?.textContent ?? '' })` },
  { js: `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); document.querySelector('.tree .section .add')?.click(); 0`, wait: 900, shot: '14e-new-project' },
  { js: `({ projectForm: document.querySelector('.pop .pop-title')?.textContent ?? '' })` },
  { js: `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); __office.openTab('settings'); 0`, wait: 2500, shot: '14f-settings' },
  { js: `({ settingsRows: document.querySelectorAll('.page .set-row').length, popLeft: document.querySelectorAll('.pop').length })` },
  { js: `${open(lead.id)}`, wait: 600 },
  { js: `__office.call('stopAll').then(() => 0)`, wait: 900, shot: '15-stopped' },
  { js: `__office.call('resumeAll').then(() => 0)`, wait: 1200 },
  // The sign-out is put on the page only: a real one would hold every Claude employee in this run.
  { js: `__office.S.status.vendors[0].state = 'signed_out'; __office.S.status.vendors[0].detail = 'Not signed in.'; __office.act.render(); 0`, wait: 80, shot: '16-signed-out' },
  // An answer counts as read once its chat is in front of the owner. The test window is hidden, so it is told it has focus.
  { js: `document.hasFocus = () => true; ${open(writer.id)}`, wait: 1500 },
  { js: `({ unreadAfterLooking: __office.S.status.projects.flatMap((p) => p.employees).find((e) => e.id === ${JSON.stringify(writer.id)}).waiting })` },
  { js: `[document.querySelectorAll('.tab').length, document.querySelectorAll('.row').length, __office.S.status.totals]` },
];
writeFileSync(join(shots, 'plan.json'), JSON.stringify(plan, null, 1));

// AGENT_OFFICE_APP names a built app's program (.../Agent Office.app/Contents/MacOS/Agent Office): the same walk-through,
// on the app as it is installed, with nothing from a terminal's environment handed to it but what is set here.
const built = process.env.AGENT_OFFICE_APP;
const run = spawnSync(built || process.execPath, built ? [] : [here('../launch.mjs'), '--wait'], {
  stdio: 'inherit', timeout: 120_000,
  env: { ...process.env, AGENT_OFFICE_HOME: home, AGENT_OFFICE_CLAUDE_BIN: bin, AGENT_OFFICE_SHOTS: shots, FAKE_SLOW_MS: '5000' },
});
console.log(`Window test run ended with code ${run.status}. Pictures and out.json are in:\n${shots}`);
if (run.status !== 0) process.exit(run.status ?? 1);

// The pictures are for a person to look at. These are the facts the run can check by itself.
const out: unknown[] = JSON.parse(readFileSync(join(shots, 'out.json'), 'utf8'));
const problems: string[] = [];
for (const x of out) if (typeof x === 'string' && x.startsWith('ERROR')) problems.push(`a step failed: ${x}`);
if (!out.includes('Allow once (off), Deny (on)')) problems.push('the yes button was not held back when the request came up');
if (!out.includes('Allow once (on), Deny (on)')) problems.push('the yes button never became available');
const fact = (name: string): string => {
  const hit = out.find((x) => typeof x === 'object' && x !== null && name in x) as Record<string, string> | undefined;
  return hit ? String(hit[name]) : '(missing)';
};
// A yes is on offer only for a request in front of the owner: not in a hidden window, not in a tab that is not
// showing, and not the moment it comes back into view.
if (fact('windowHidden') !== 'shown:off') problems.push(`yes stayed on in a hidden window (${fact('windowHidden')})`);
if (fact('windowBack') !== 'shown:on') problems.push(`yes did not come back once the window showed again (${fact('windowBack')})`);
if (!fact('away').includes('hidden:off') || fact('away').includes('hidden:on')) problems.push(`yes was on for a card in a tab that was not showing (${fact('away')})`);
if (!fact('justBack').includes('shown:off') || fact('justBack').includes(':on')) problems.push(`yes was on the moment its card came back into view (${fact('justBack')})`);
if (!fact('afterReading').includes('shown:on') || fact('afterReading').includes('hidden:on')) problems.push(`yes was not on after the request had been in view (${fact('afterReading')})`);
if (fact('pictureShown') !== 'true') problems.push(`the picture an employee showed did not load in the dock (${fact('pictureShown')})`);
// The newer parts of the window: the three choices in the message box, panels that fold and resize, the forms, settings.
if (fact('picks').split(' | ').length !== 3 || !fact('picks').includes('bypass')) problems.push(`the message box does not offer model, effort and permission (${fact('picks')})`);
if (fact('shut') !== '0,0') problems.push(`a folded panel still takes room (${fact('shut')})`);
if (fact('wide') !== '320,300') problems.push(`the panels did not take their new widths (${fact('wide')})`);
if (fact('suggestion') !== '1') problems.push(`the suggestion to hire is not a card in the chat (${fact('suggestion')})`);
if (fact('hireForm') !== 'Hire storyboarder') problems.push(`the hire form did not open from the suggestion (${fact('hireForm')})`);
if (fact('hireUnder') !== 'New employee under lead') problems.push(`the plus on a manager did not open the hire form (${fact('hireUnder')})`);
if (fact('projectForm') !== 'New project') problems.push(`the plus by Projects did not open the project form (${fact('projectForm')})`);
if (!(Number(fact('settingsRows')) >= 12) || fact('popLeft') !== '0') problems.push(`the settings page is not all there, or a form stayed open (${fact('settingsRows')} rows, ${fact('popLeft')} forms)`);
const looked = out.find((x): x is { unreadAfterLooking: number } => typeof x === 'object' && x !== null && 'unreadAfterLooking' in x);
if (looked?.unreadAfterLooking !== 0) problems.push(`an answer stayed unread with its chat open (${JSON.stringify(looked)})`);
for (const name of plan.map((step) => step.shot).filter(Boolean)) if (!existsSync(join(shots, `${name}.png`))) problems.push(`no picture for ${name}`);
if (problems.length) { console.error(`Window test FAILED:\n- ${problems.join('\n- ')}`); process.exit(1); }
console.log('Window test passed.');
