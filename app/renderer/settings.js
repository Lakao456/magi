// @ts-check
// Settings, as a page of plain rows: the programs the employees run on and their sign-ins, what those programs bring
// with them, what a new employee starts with, the office's limits, and this Mac.
import { btn, clip, clock, effortName, fill, h, modelName, permissionName, permissionNote, pickWrap, vendorName } from './dom.js';
import { orchestratorForm } from './forms.js';
import { S, act, attempt, call, desk, everyone, settings, toast } from './state.js';

export function settingsView() {
  const body = h('div');
  const el = h('div', { class: 'page' }, h('div', { class: 'col' }, h('h1', { class: 'title' }, 'Settings'), body));
  /** @type {any} */ let st = null;
  /** @type {any[] | null} */ let conns = null;
  /** @type {any} */ let caps = null;
  /** @type {any} */ let mac = null;
  /** @type {any} */ let about = null;
  let started = false, testing = false, reading = false, asking = false, again = false;

  const group = (/** @type {string} */ title, /** @type {any[]} */ ...right) => h('div', { class: 'group' }, h('span', null, title), h('span', null, right));
  /** @param {string} name @param {string | [string, string] | null} note @param {any[]} right */
  const row = (name, note, ...right) => h('div', { class: 'set-row' }, h('span', { class: 'set-name' }, name),
    h('span', { class: `set-note ${Array.isArray(note) ? note[1] : ''}` }, Array.isArray(note) ? note[0] : note ?? ''), right);
  /** @param {Array<[string, string]>} options @param {string} value @param {(v: string) => void} onchange */
  const choice = (options, value, onchange) => {
    const s = h('select', { class: 'pick' }, options.map(([v, label]) => h('option', { value: v, selected: v === value }, label)));
    s.addEventListener('change', () => onchange(s.value));
    return pickWrap(s);
  };
  /** @param {number} value @param {(n: number) => any} patch @param {string} [title] */
  const num = (value, patch, title = '') => {
    const i = h('input', { class: 'field num', inputMode: 'numeric', value: String(value), title, 'aria-label': title || null, maxLength: 6 });
    // Only plain digits are a number here; anything else goes to the office as typed, and it says what is wrong with it.
    i.addEventListener('change', () => { const v = i.value.trim(); save(patch(/** @type {any} */ (/^\d+$/.test(v) ? Number(v) : v))); });
    i.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => { if (e.key === 'Enter') i.blur(); });
    return i;
  };

  /** @param {any} patch */
  async function save(patch) {
    const next = await attempt(() => call('setSettings', patch));
    if (next) { st = next; S.settings = next; }
    draw();
  }

  async function askPrograms() {
    if (asking) return;
    asking = true; draw();
    conns = (await call('connections').catch(() => null)) ?? conns;
    asking = false; draw();
  }

  async function load() {
    st = await settings(true).catch((/** @type {Error} */ err) => { toast(err.message, 'bad'); return null; });
    draw();
    [mac, about] = await Promise.all([desk('loginItem').catch(() => null), desk('about').catch(() => null)]);
    draw();
    await askPrograms();
  }

  /** One small real call to each program. What came of it is said at once, and stays on each row. */
  async function test() {
    testing = true; draw();
    const r = await attempt(() => call('selfTest'));
    testing = false;
    if (r) {
      const said = Object.entries(r).map(([v, t]) => `${vendorName(v)} ${/** @type {any} */ (t).ok ? 'answered' : /** @type {any} */ (t).state === 'missing' ? 'is not installed' : 'did not answer'}`);
      toast(`${said.join('. ')}.`, Object.values(r).some((t) => !/** @type {any} */ (t).ok && /** @type {any} */ (t).state !== 'missing') ? 'bad' : 'info');
    }
    act.refresh();
    await askPrograms();
  }

  async function readCaps() {
    reading = true; draw();
    caps = (await attempt(() => call('capabilities'))) ?? caps;
    reading = false; draw();
  }

  /** @param {any} c */
  function connection(c) {
    const o = c.office;
    const until = o?.until ? ` until ${new Date(o.until).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : '';
    const extra = !c.found ? '' : o?.state === 'limited' ? ` At its plan limit${until}.` : o?.state === 'broken' ? ` Not working${o.detail ? `: ${clip(o.detail, 200)}` : ''}.`
      : o?.state === 'ok' && o.checkedAt ? ` Answered a test at ${clock(o.checkedAt)}.` : '';
    // A program that is not on this Mac is only a problem when someone is meant to run on it.
    const used = everyone().some((e) => e.vendor === c.key);
    const absent = !c.found ? (used ? ' Its employees wait until it is installed.' : c.hireable ? ' Nobody runs on it, so nothing is missing. Install it if you want employees on it.' : '') : '';
    const text = `${c.detail}.${c.version ? ` ${c.version}.` : ''}${extra}${absent}${c.hireable ? '' : ' Not used by employees yet.'}`.replace(/\.\./g, '.');
    const bad = c.found ? c.signedIn === false || o?.state === 'limited' || o?.state === 'broken' || o?.state === 'signed_out' : used;
    return row(c.name, [text, bad && c.hireable ? 'c-waiting' : ''],
      c.found && btn(c.signedIn ? 'Sign in again…' : 'Sign in…', () => attempt(async () => {
        await desk('connect', c.key);
        toast(`A Terminal window opened with ${c.name}'s own sign-in. When it is done, press Check again.`);
      }), c.signedIn ? 'quiet' : '', { title: `Opens Terminal and runs ${c.program}'s own sign-in. The office sees none of it.` }));
  }

  /** @param {string} name @param {string} note @param {any} list */
  const listed = (name, note, list) => [row(name, note), list && h('div', { class: 'list-note' }, list)];

  function capabilities() {
    if (!caps) return row('Connectors, skills and plugins', reading ? 'Reading…' : 'Read from the programs themselves. Takes a few seconds.', !reading && btn('Show', readCaps, 'quiet'));
    const cc = caps.claude.connectors, cp = caps.claude.plugins, cs = caps.claude.skills ?? [], xc = caps.codex.connectors;
    const needs = (cc ?? []).filter((/** @type {any} */ c) => c.state === 'sign-in').length;
    return [
      listed('Claude connectors', cc ? `${cc.length}${needs ? `, ${needs} ${needs === 1 ? 'needs' : 'need'} a sign-in` : ''}` : `Could not be read. ${caps.why?.claude ?? ''}`,
        cc?.length ? cc.flatMap((/** @type {any} */ c, /** @type {number} */ i) => [i > 0 && ', ', c.name,
          c.state === 'sign-in' ? h('span', { class: 'c-waiting' }, ' (needs a sign-in)') : c.state === 'off' ? ' (off)' : '']) : null),
      listed('Claude skills', `${cs.length} on this Mac`, cs.length ? cs.join(', ') : null),
      listed('Claude plugins', cp ? `${cp.filter((/** @type {any} */ p) => p.on).length} on` : `Could not be read. ${caps.why?.claude ?? ''}`,
        cp?.length ? cp.map((/** @type {any} */ p) => `${p.name}${p.on ? '' : ' (off)'}`).join(', ') : null),
      listed('Codex connectors', xc ? `${xc.length}. Used when a Codex chat is opened in Terminal.` : `Could not be read. ${caps.why?.codex ?? ''}`,
        xc?.length ? xc.map((/** @type {any} */ c) => c.name).join(', ') : null),
      row('', 'Connectors are signed in to from the program itself, in Terminal.', btn('Read again', readCaps, 'quiet')),
    ];
  }

  function draw() {
    if (!st) { fill(body, h('div', { class: 'empty' }, 'Opening…')); return; }
    const keep = el.scrollTop;
    const names = /** @type {string[]} */ (st.vendors.map((/** @type {any} */ v) => v.vendor));
    /** "1 to 8": what a number may be, said beside it. @param {string} key */
    const range = (key) => { const r = st.ranges?.[key]; return r ? `${r[0]} to ${r[1].toLocaleString('en-GB')}` : ''; };
    const each = (/** @type {Record<string, number>} */ now, /** @type {string} */ key, /** @type {string} */ what) => names.flatMap((v) => [
      h('span', { class: 'who-for' }, vendorName(v)), num(now[v], (n) => ({ [key]: { [v]: n } }), `${what}, ${vendorName(v)}`)]);
    fill(body,
      group('Connections', btn(testing ? 'Testing…' : 'Test all', test, 'quiet small', { disabled: testing, title: 'One small real call to each program, to see that it answers. Each call uses a little of that plan.' }),
        btn(asking ? 'Checking…' : 'Check again', askPrograms, 'quiet small', { disabled: asking, title: 'Ask each program again whether it is installed and signed in. Uses nothing.' })),
      conns ? conns.map(connection) : row('Asking the programs…', null),
      h('div', { class: 'list-note flat' }, 'Magi uses the programs already on this Mac, with the sign-in each of them keeps itself. "Check again" only asks them. "Test all" sends each one a one-word message, which counts against that plan like any other.'),

      group('Company'),
      st.orchestrator
        ? row('Orchestrator', `${st.orchestrator.name}. It sits above the project managers and passes your requests to the right one.`, btn('Open chat', () => act.openChat(st.orchestrator.id), 'quiet'))
        : row('Orchestrator', 'None. You write to each project manager yourself. An orchestrator is one employee above them who passes your requests on.', btn('Add…', (ev) => orchestratorForm(/** @type {Element} */ (ev.currentTarget)), 'quiet')),
      row('Shared notes (the vault)', st.anyShared ? 'Folders of notes that projects may read, beside their own folder.' : 'None. A vault is a folder of notes, an Obsidian vault for example, that a project may read beside its own folder.'),
      h('div', { class: 'list-note' }, (S.status?.projects ?? []).filter((/** @type {any} */ p) => (p.shared ?? []).length > 0).map((/** @type {any} */ p) => h('div', null, `${p.name}: ${p.shared.join(', ')}`)),
        h('div', null, 'Sharing is set from a terminal, so nothing in this window can widen what employees read: ', h('code', null, 'office share <project> <folder>'), '.')),

      group('What your employees can use'),
      capabilities(),

      group('New employees'),
      st.vendors.map((/** @type {any} */ v) => {
        const d = st.defaultModels[v.vendor];
        return [
          row(`${vendorName(v.vendor)} model`, null, choice(v.models.map((/** @type {string} */ m) => [m, modelName(m)]), d.model, (m) => save({ defaultModels: { [v.vendor]: { model: m } } }))),
          row(`${vendorName(v.vendor)} effort`, null, choice(st.efforts.map((/** @type {string} */ x) => [x, effortName(x)]), d.effort, (x) => save({ defaultModels: { [v.vendor]: { effort: x } } }))),
        ];
      }),
      row('Permission', 'What a new employee may do without asking you.',
        choice([...st.permissions].reverse().map((/** @type {string} */ p) => [p, permissionName(p)]), st.defaultPermission, (p) => save({ defaultPermission: p }))),
      h('div', { class: 'list-note' }, [...st.permissions].reverse().map((/** @type {string} */ p) => h('div', { class: p === st.defaultPermission ? 'chosen' : '' }, `${permissionName(p)}: ${permissionNote(p, 'claude')}`)),
        h('div', null, 'Codex cannot ask you first. Its levels are Bypass permissions, Work inside its folders and Read only, and a new Codex employee starts on Read only when the choice above is Ask before commands.'),
        h('div', null, 'Each employee can be changed afterwards, from the bottom of its chat.')),

      group('Limits'),
      row('Working at once', `How many employees of each program run a turn at the same time: ${range('maxConcurrent')}.`, each(st.maxConcurrent, 'maxConcurrent', 'Working at once')),
      row('Turns a day', `For each program, all its employees together. 0 for no limit; at most ${range('vendorDailyCalls').split(' to ')[1] ?? ''}.`, each(st.vendorDailyCalls, 'vendorDailyCalls', 'Turns a day')),
      row('Longest turn', `In minutes, ${range('turnMinutes')}.`, num(st.turnMinutes, (n) => ({ turnMinutes: n }), 'Longest turn, in minutes')),
      row('Cut a silent turn after', `In minutes, 0 for never. Not longer than the longest turn.`, num(st.quietMinutes, (n) => ({ quietMinutes: n }), 'Cut a silent turn after, in minutes')),
      st.anyShared && row('Vault tidy-up', `Every so many days, 0 for never; ${range('vaultRoundDays')}.`, num(st.vaultRoundDays, (n) => ({ vaultRoundDays: n }), 'Vault tidy-up, in days')),

      group('This Mac'),
      mac?.can ? row('Open when I log in', 'It waits in the menu bar.', (() => {
        const box = h('input', { type: 'checkbox', checked: mac.on });
        box.addEventListener('change', async () => { await attempt(() => desk('setLoginItem', box.checked)); mac = await desk('loginItem').catch(() => mac); draw(); });
        return h('label', { class: 'check' }, box);
      })()) : row('Open when I log in', 'Offered by the installed app.'),
      row('Data folder', `${st.home}. Everything Magi keeps is here: the chats, and the folders of projects made without one of their own.`, btn('Show in Finder', () => attempt(() => desk('openHome')), 'quiet')),
      row('Version', about ? `${about.version}${about.commit ? ` (${String(about.commit).slice(0, 7)})` : ''}${about.built ? '' : ', run from its source folder'}` : ''),

      group('Chats'),
      (() => {
        const into = h('select', { class: 'pick', title: 'The project it joins' }, st.projects.map((/** @type {any} */ p) => h('option', { value: p.id }, p.name)));
        return row('Packed chats', st.projects.length > 0 ? 'Move a chat to another Mac, or keep one aside. "Pack chat" in a chat’s header writes the file; here one is brought in.'
          : 'Move a chat to another Mac, or keep one aside. A packed chat is brought into a project, so make a project first.', st.projects.length > 0 && pickWrap(into),
          st.projects.length > 0 && btn('Bring in…', () => attempt(async () => {
            const made = await desk('unpackChat', into.value);
            if (made) { act.refresh(); act.openChat(made.id); }
          })));
      })());
    el.scrollTop = keep;
  }

  return {
    el,
    // Read once, and again when something else in the window changed what is shown here (a new orchestrator, say).
    update: () => {
      if (!started) { started = true; draw(); load(); }
      else if (!S.settings && !again) { again = true; settings(true).then((next) => { st = next; }, () => {}).then(() => { again = false; draw(); }); }
    },
    tick: () => {},
    focus: () => {},
  };
}
