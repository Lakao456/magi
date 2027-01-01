// @ts-check
// Settings, as a page of plain rows: the programs the employees run on and their sign-ins, what those programs bring
// with them, what a new employee starts with, the office's limits, and this Mac.
import { btn, effortName, fill, h, modelName, permissionName, pickWrap, vendorName } from './dom.js';
import { S, act, attempt, call, desk, settings, toast } from './state.js';

export function settingsView() {
  const body = h('div');
  const el = h('div', { class: 'page' }, h('div', { class: 'col' }, h('h1', { class: 'title' }, 'Settings'), body));
  /** @type {any} */ let st = null;
  /** @type {any[] | null} */ let conns = null;
  /** @type {any} */ let caps = null;
  /** @type {any} */ let mac = null;
  /** @type {any} */ let about = null;
  let started = false, testing = false, reading = false, asking = false;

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
    const i = h('input', { class: 'field num', inputMode: 'numeric', value: String(value), title, maxLength: 6 });
    i.addEventListener('change', () => save(patch(Number(i.value.trim()))));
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

  async function test() {
    testing = true; draw();
    await attempt(() => call('selfTest'));
    testing = false;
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
    const extra = o?.state === 'limited' ? ` At its plan limit${until}.` : o?.state === 'broken' ? ` Not working${o.detail ? `: ${o.detail}` : ''}.` : '';
    const text = `${c.detail}.${c.version ? ` ${c.version}.` : ''}${extra}${c.hireable ? '' : ' Not used by employees yet.'}`.replace(/\.\./g, '.');
    const bad = !c.found || c.signedIn === false || o?.state === 'limited' || o?.state === 'broken' || o?.state === 'signed_out';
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
      listed('Claude connectors', cc ? `${cc.length}${needs ? `, ${needs} ${needs === 1 ? 'needs' : 'need'} a sign-in` : ''}` : 'Could not be read.',
        cc?.length ? cc.flatMap((/** @type {any} */ c, /** @type {number} */ i) => [i > 0 && ', ', c.name,
          c.state === 'sign-in' ? h('span', { class: 'c-waiting' }, ' (needs a sign-in)') : c.state === 'off' ? ' (off)' : '']) : null),
      listed('Claude skills', `${cs.length} on this Mac`, cs.length ? cs.join(', ') : null),
      listed('Claude plugins', cp ? `${cp.filter((/** @type {any} */ p) => p.on).length} on` : 'Could not be read.',
        cp?.length ? cp.map((/** @type {any} */ p) => `${p.name}${p.on ? '' : ' (off)'}`).join(', ') : null),
      listed('Codex connectors', xc ? `${xc.length}. Used when a Codex chat is opened in Terminal.` : 'Could not be read.',
        xc?.length ? xc.map((/** @type {any} */ c) => c.name).join(', ') : null),
      row('', 'Connectors are signed in to from the program itself, in Terminal.', btn('Read again', readCaps, 'quiet')),
    ];
  }

  function draw() {
    if (!st) { fill(body, h('div', { class: 'empty' }, 'Opening…')); return; }
    const keep = el.scrollTop;
    const names = /** @type {string[]} */ (st.vendors.map((/** @type {any} */ v) => v.vendor));
    const each = (/** @type {Record<string, number>} */ now, /** @type {string} */ key) => names.flatMap((v) => [
      h('span', { class: 'who-for' }, vendorName(v)), num(now[v], (n) => ({ [key]: { [v]: n } }))]);
    fill(body,
      group('Connections', btn(testing ? 'Testing…' : 'Test all', test, 'quiet small', { disabled: testing, title: 'One small real call to each, to see that the sign-in still works.' }),
        btn(asking ? 'Checking…' : 'Check again', askPrograms, 'quiet small', { disabled: asking })),
      conns ? conns.map(connection) : row('Asking the programs…', null),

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
      row('Permission', st.defaultPermission === 'bypass' ? 'Never asks before acting.' : '',
        choice(st.permissions.map((/** @type {string} */ p) => [p, permissionName(p)]), st.defaultPermission, (p) => save({ defaultPermission: p }))),

      group('Limits'),
      row('Working at once', null, each(st.maxConcurrent, 'maxConcurrent')),
      row('Turns a day', '0 for no limit', each(st.vendorDailyCalls, 'vendorDailyCalls')),
      row('Longest turn', 'minutes', num(st.turnMinutes, (n) => ({ turnMinutes: n }))),
      row('Silence before a turn is cut', 'minutes, 0 for never', num(st.quietMinutes, (n) => ({ quietMinutes: n }))),
      row('Vault tidy-up', 'every so many days, 0 for never', num(st.vaultRoundDays, (n) => ({ vaultRoundDays: n }))),

      group('This Mac'),
      mac?.can ? row('Open when I log in', 'It waits in the menu bar.', (() => {
        const box = h('input', { type: 'checkbox', checked: mac.on });
        box.addEventListener('change', async () => { await attempt(() => desk('setLoginItem', box.checked)); mac = await desk('loginItem').catch(() => mac); draw(); });
        return h('label', { class: 'check' }, box);
      })()) : row('Open when I log in', 'Offered by the installed app.'),
      row('Data folder', st.home, btn('Show in Finder', () => attempt(() => desk('openHome')), 'quiet')),
      row('Version', about ? `${about.version}${about.commit ? ` (${String(about.commit).slice(0, 7)})` : ''}${about.built ? '' : ', run from its source folder'}` : ''),

      group('Chats'),
      (() => {
        const into = h('select', { class: 'pick', title: 'The project it joins' }, st.projects.map((/** @type {any} */ p) => h('option', { value: p.id }, p.name)));
        return row('Packed chats', 'Move a chat to another Mac, or keep one aside.', st.projects.length > 0 && pickWrap(into),
          st.projects.length > 0 && btn('Bring in…', () => attempt(async () => {
            const made = await desk('unpackChat', into.value);
            if (made) { act.refresh(); act.openChat(made.id); }
          })));
      })());
    el.scrollTop = keep;
  }

  return {
    el,
    update: () => { if (!started) { started = true; draw(); load(); } },
    tick: () => {},
    focus: () => {},
  };
}
