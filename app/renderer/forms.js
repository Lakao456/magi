// @ts-check
// What floats over the window: small menus, and the forms to hire someone, start a project, change a project, seat
// an orchestrator, and rename or move an employee. Nothing under them moves. A click outside, or Escape, puts them away.
import { btn, fill, h, effortName, modelName, permissionName, permissionNote, pickWrap, vendorName } from './dom.js';
import { S, act, attempt, call, desk, everyone, settings, toast } from './state.js';

/** @type {(() => void) | null} */
let closeOpen = null;

/**
 * Put a panel over the window, beside or under what was clicked.
 * @param {Element | null} anchor @param {HTMLElement} panel @param {'beside' | 'below' | 'below-end'} [side]
 * @returns {() => void} puts it away again
 */
export function float(anchor, panel, side = 'beside', keep = () => false) {
  closeOpen?.();
  const veil = h('div', { class: 'veil' });
  const before = /** @type {HTMLElement | null} */ (document.activeElement);
  const onKey = (/** @type {KeyboardEvent} */ e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  // A panel that grows after it opens (a note arrives, a list fills) is kept inside the window.
  const fit = new ResizeObserver(() => place());
  const close = () => {
    fit.disconnect();
    veil.remove(); panel.remove();
    document.removeEventListener('keydown', onKey, true);
    if (closeOpen === close) closeOpen = null;
    // Back to what was in use before, when it is still there.
    if (before?.isConnected && document.activeElement === document.body) before.focus();
  };
  // A click beside a form that holds typed words does not throw them away: Cancel or Escape does.
  veil.addEventListener('mousedown', () => { if (keep()) { panel.classList.remove('nudge'); void panel.offsetWidth; panel.classList.add('nudge'); } else close(); });
  document.addEventListener('keydown', onKey, true);
  document.body.append(veil, panel);
  const r = anchor?.isConnected ? anchor.getBoundingClientRect() : null;
  const w0 = panel.offsetWidth;
  let x = (innerWidth - w0) / 2, y = 80;
  if (r && side === 'beside') { x = r.right + 8; y = r.top - 12; }
  if (r && side === 'below') { x = r.left; y = r.bottom + 4; }
  if (r && side === 'below-end') { x = r.right - w0; y = r.bottom + 4; }
  const place = () => {
    const w = panel.offsetWidth, ht = panel.offsetHeight;
    panel.style.left = `${Math.round(Math.max(12, Math.min(x, innerWidth - w - 12)))}px`;
    panel.style.top = `${Math.round(Math.max(12, Math.min(y, innerHeight - ht - 12)))}px`;
  };
  place();
  fit.observe(panel);
  closeOpen = close;
  return close;
}

/** @param {Element | null} anchor @param {Array<{ label: string, sub?: string, run: () => void } | null | false>} items */
export function menu(anchor, items) {
  let close = () => {};
  const panel = h('div', { class: 'pop menu', role: 'menu' }, items.map((it) => it && h('button', { class: 'menu-item', type: 'button', role: 'menuitem', onclick: () => { close(); it.run(); } },
    it.label, it.sub && h('div', { class: 'sub' }, it.sub))));
  close = float(anchor, panel, 'below-end');
  panel.querySelector('button')?.focus();
}

const row = (/** @type {string} */ label, /** @type {any[]} */ ...kids) => h('div', { class: 'f-row' }, h('span', { class: 'f-label' }, label), kids);
const rowTop = (/** @type {string} */ label, /** @type {any[]} */ ...kids) => h('div', { class: 'f-row top' }, h('span', { class: 'f-label' }, label), kids);
const select = () => h('select', { class: 'field' });
const check = (/** @type {string} */ label, on = false, title = '') => { const box = h('input', { type: 'checkbox', checked: on }); return { box, el: h('label', { class: 'check', title }, box, label) }; };
/** A name is needed before anything is sent: said in the form's own words, beside the field. */
const named = (/** @type {HTMLInputElement} */ field, /** @type {string} */ what) => {
  const v = field.value.trim();
  if (!v) { field.focus(); throw new Error(`Give ${what} a name.`); }
  return v;
};

/**
 * A form in a floating panel. Enter in a one-line field sends it, and so does Cmd+Enter anywhere in it.
 * @param {Element | null} anchor @param {string} title @param {any[]} body @param {string} goLabel @param {() => Promise<void>} send
 * @param {any} [aside] something for the left of the buttons, such as a second, rarer thing to do
 * @returns {() => void} puts it away
 */
function form(anchor, title, body, goLabel, send, aside = null) {
  const problem = h('div', { class: 'problem', hidden: true });
  let busy = false;
  const submit = async () => {
    if (busy) return;
    busy = true; go.disabled = true; problem.hidden = true;
    try { await send(); close(); }
    catch (err) { problem.textContent = err instanceof Error ? err.message : String(err); problem.hidden = false; }
    busy = false; go.disabled = false;
  };
  const go = btn(goLabel, submit, 'go');
  const panel = h('div', { class: 'pop', role: 'dialog', 'aria-label': title }, h('div', { class: 'pop-title' }, title), body, problem,
    h('div', { class: 'actions' }, aside, aside && h('span', { class: 'grow' }), btn('Cancel', () => close(), 'quiet'), go));
  panel.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
    const el = /** @type {HTMLElement} */ (e.target);
    if (e.key === 'Enter' && !e.isComposing && (e.metaKey || e.ctrlKey || el.tagName === 'INPUT')) { e.preventDefault(); submit(); }
  });
  let typed = false;
  panel.addEventListener('input', (/** @type {Event} */ e) => { if (/** @type {HTMLElement} */ (e.target).matches('input.field, textarea.field')) typed = true; });
  const close = float(anchor, panel, 'beside', () => typed);
  /** @type {HTMLElement | null} */ (panel.querySelector('input.field, textarea.field'))?.focus();
  return close;
}

/**
 * The choices every employee has: the program it runs on, its model, how hard it thinks, what it may do. Under them
 * goes `note`: what the chosen permission means, in one line, and a word when the program is not on this Mac. A hire
 * that an employee suggested starts from what that employee has (caps), not from the office's usual permission.
 * @param {any} st @param {string} vendorNow @param {Record<string, { most: string | null, start: string }>} [caps]
 */
function runsOn(st, vendorNow, caps) {
  const vendor = select(), model = select(), effort = select(), permission = select();
  vendor.setAttribute('aria-label', 'Program'); vendor.title = 'The program it runs on';
  model.setAttribute('aria-label', 'Model'); model.title = 'Which model answers';
  effort.setAttribute('aria-label', 'Effort'); effort.title = 'How hard it thinks';
  permission.setAttribute('aria-label', 'Permission');
  const note = h('div', { class: 'f-hint' });
  /** Whether each program is installed here; not known until the office has looked. @type {Record<string, boolean> | null} */
  let found = null;
  const cur = vendorNow;
  fill(vendor, st.vendors.map((/** @type {any} */ v) => h('option', { value: v.vendor, selected: v.vendor === cur }, vendorName(v.vendor))));
  const say = () => {
    const gone = !!found && found[vendor.value] === false;
    fill(note, permissionNote(permission.value, vendor.value),
      gone && h('div', { class: 'c-waiting' }, `${vendorName(vendor.value)} is not installed on this Mac. This employee waits until it is.`));
  };
  /** @param {{ model?: string | null, permission?: string | null }} [keep] */
  const lay = (keep = {}) => {
    const v = st.vendors.find((/** @type {any} */ x) => x.vendor === vendor.value) ?? st.vendors[0];
    const d = st.defaultModels[v.vendor];
    const m = keep.model && v.models.includes(keep.model) ? keep.model : d.model;
    fill(model, v.models.map((/** @type {string} */ x) => h('option', { value: x, selected: x === m }, modelName(x))));
    fill(effort, st.efforts.map((/** @type {string} */ x) => h('option', { value: x, selected: x === d.effort }, effortName(x))));
    const usual = caps?.[v.vendor]?.start ?? st.defaultPermission;
    const p = keep.permission && v.levels.includes(keep.permission) ? keep.permission : v.levels.includes(usual) ? usual : v.levels[v.levels.length - 1];
    fill(permission, v.levels.map((/** @type {string} */ x) => h('option', { value: x, selected: x === p }, permissionName(x, v.vendor))));
    say();
  };
  vendor.addEventListener('change', () => lay());
  permission.addEventListener('change', say);
  lay();
  call('programs').then((f) => { found = f; say(); }, () => {});
  return { vendor, model, effort, permission, note, lay };
}

/**
 * Hire someone: under the employee whose plus was clicked, into a project, or as an employee suggested from a chat.
 * @param {Element | null} anchor @param {{ under?: any, projectId?: string, projectName?: string, proposal?: any, asManager?: boolean }} o
 */
export async function hireForm(anchor, o) {
  const st = await settings().catch((/** @type {Error} */ err) => { toast(err.message, 'bad'); return null; });
  if (!st) return;
  const p = o.proposal;
  const name = h('input', { class: 'field', maxLength: 24, placeholder: 'a-short-name', spellcheck: false, value: p?.name ?? '' });
  const title = h('input', { class: 'field', maxLength: 120, placeholder: 'What they are, in a few words', value: p?.title ?? '' });
  const job = h('textarea', { class: 'field', rows: 3, maxLength: 4000, placeholder: 'What this employee is for', value: p?.job ?? '' });
  const first = h('textarea', { class: 'field', rows: p ? 5 : 2, maxLength: 200000, placeholder: 'What should it start on? Optional.', value: p?.brief ?? '' });
  const on = runsOn(st, p?.vendor ?? o.under?.vendor ?? 'claude', p?.caps);
  // The one who suggests a hire also writes its first message. Giving the new employee more than that one has is the
  // owner's call, made on purpose: said here before the hire, and sent as such.
  // The same goes for the files it attached: each is listed whole, and only those left ticked go along.
  const cap = () => p?.caps?.[on.vendor.value];
  const raised = () => { const c = cap(); return !!c && (c.most === null || st.permissions.indexOf(on.permission.value) > st.permissions.indexOf(c.most)); };
  const attached = (p?.files ?? []).map((/** @type {string} */ f) => ({ f, pick: check(f, true) }));
  const kept = () => attached.filter((/** @type {any} */ a) => a.pick.box.checked).map((/** @type {any} */ a) => a.f);
  const more = h('div', { class: 'f-note', hidden: true });
  const tell = () => {
    more.hidden = !raised();
    if (more.hidden) return;
    const has = permissionName(p.caps[p.vendor]?.most ?? 'read_only', p.vendor).toLowerCase();
    const n = kept().length;
    more.textContent = (cap().most === null ? `${vendorName(on.vendor.value)} runs commands even when it only reads. That is more than ${p.by} may do (${has}). ` : `More than ${p.by} may do (${has}). `)
      + `${p.by} wrote the job and the hand-off${n ? ` and attached ${n === 1 ? 'the file' : `the ${n} files`} below` : ''}: read them before you hire.`;
  };
  for (const a of attached) a.pick.box.addEventListener('change', tell);
  on.permission.addEventListener('change', tell);
  on.vendor.addEventListener('change', tell);
  tell();
  // The vault is the folders this project shares for reading. Where there are none, there is nothing to tick.
  const project = (S.status?.projects ?? []).find((/** @type {any} */ x) => x.id === (o.under?.projectId ?? o.projectId));
  const shared = /** @type {string[]} */ (project?.shared ?? []);
  const vault = check('May also write to the project’s shared notes (its vault)', false, shared.join('\n'));
  const template = select();
  fill(template, h('option', { value: '' }, 'A blank employee'), st.templates.filter((/** @type {any} */ t) => shared.length > 0 || !t.vaultWrite).map((/** @type {any} */ t) => h('option', { value: t.key }, t.title)));
  let filled = { title: '', job: '' };
  template.addEventListener('change', () => {
    const t = st.templates.find((/** @type {any} */ x) => x.key === template.value);
    if (!t) {
      // Back to blank: what the ready-made job filled in goes, what you typed stays, and the choices are the usual ones.
      if (title.value === filled.title) title.value = '';
      if (job.value === filled.job) job.value = '';
      filled = { title: '', job: '' };
      on.lay();
      vault.box.checked = false;
      return;
    }
    // A ready-made job fills in what is empty, and what the last ready-made job put there. What you typed stays.
    if (!title.value.trim() || title.value === filled.title) title.value = t.title;
    if (!job.value.trim() || job.value === filled.job) job.value = t.job;
    filled = { title: t.title, job: t.job };
    on.lay({ model: on.vendor.value === 'claude' ? t.model : null, permission: t.permission });
    vault.box.checked = t.vaultWrite;
  });
  const lead = !!o.asManager && !p && !o.under;
  if (lead) title.placeholder = 'Project manager';
  if (lead) job.placeholder = 'Empty: the usual job of a project manager';
  const heading = p ? `Hire ${p.name}` : lead ? `A manager for ${o.projectName ?? 'this project'}` : o.under ? `New employee under ${o.under.name}` : `New employee in ${o.projectName ?? 'this project'}`;
  form(anchor, heading, [
    p && h('div', { class: 'pop-note' }, `Suggested by ${p.by}. Reports to ${p.reportsTo}.`),
    lead && h('div', { class: 'pop-note' }, 'This project has nobody to run it yet. Its manager takes your requests, hires and instructs the workers, and answers to you.'),
    !p && !lead && row('Start from', pickWrap(template)),
    row('Name', name), row('Title', title), rowTop('Job', job),
    row('Works with', pickWrap(on.vendor), pickWrap(on.model), pickWrap(on.effort)),
    row('Permission', pickWrap(on.permission)),
    on.note,
    p && more,
    !p && shared.length > 0 && row('', vault.el),
    rowTop(p ? 'Hand-off' : 'First message', first),
    attached.length > 0 && rowTop('Files', h('div', { class: 'f-files' }, attached.map((/** @type {any} */ a) => a.pick.el))),
  ], 'Hire', async () => {
    const spec = { name: named(name, 'the new employee'), title: title.value.trim(), job: job.value.trim(), vendor: on.vendor.value, model: on.model.value, effort: on.effort.value, permission: on.permission.value };
    const made = p ? await call('proposal', p.id, 'hire', { ...spec, brief: first.value, files: kept(), raise: raised() })
      : await call('hire', { ...spec, under: o.under?.id, projectId: o.projectId, asManager: lead, vaultWrite: shared.length > 0 && vault.box.checked, first: first.value });
    act.refresh();
    act.openChat(made.id);
  });
}

/** A new project, with the project manager who will run it. @param {Element | null} anchor */
export async function projectForm(anchor) {
  const st = await settings().catch((/** @type {Error} */ err) => { toast(err.message, 'bad'); return null; });
  if (!st) return;
  const name = h('input', { class: 'field', maxLength: 60, placeholder: 'What the project is called' });
  const folder = h('input', { class: 'field', maxLength: 2000, placeholder: 'Empty: a new folder in Magi’s data folder', spellcheck: false, title: 'A folder of its own, written in full: /Users/you/… or ~/…' });
  // A long path is read from its end: that is the part that tells folders apart.
  const toEnd = () => { folder.title = folder.value; folder.scrollLeft = folder.scrollWidth; };
  folder.addEventListener('blur', toEnd);
  const brief = h('textarea', { class: 'field', rows: 3, maxLength: 4000, placeholder: 'What the project is for. Its manager reads this first.' });
  const manager = h('input', { class: 'field', maxLength: 24, placeholder: 'Made from the project name', spellcheck: false });
  const on = runsOn(st, 'claude');
  const hasVault = (st.vault ?? []).length > 0;
  const vault = check('Its employees may read the company’s shared notes (the vault)', true, (st.vault ?? []).join('\n'));
  /** The folder the owner was told is missing, and may now say yes to making. */
  let makeIt = '';
  const choose = btn('Choose…', async () => { const picked = await desk('pickFolder').catch(() => null); if (typeof picked === 'string') { folder.value = picked; toEnd(); } });
  form(anchor, 'New project', [
    row('Name', name), row('Folder', folder, choose), rowTop('Brief', brief), row('Manager', manager),
    row('Works with', pickWrap(on.vendor), pickWrap(on.model), pickWrap(on.effort)),
    row('Permission', pickWrap(on.permission)),
    on.note,
    hasVault && row('', vault.el),
    h('div', { class: 'pop-note foot' }, 'The project comes with a manager, who gets the choices above. Magi keeps one file of its own in the project folder: OFFICE.md, the notes everyone on the project reads first.'),
  ], 'Create project', async () => {
    const where = folder.value.trim();
    const spec = { name: named(name, 'the project'), folder: where || undefined, brief: brief.value.trim(), manager: manager.value.trim() || undefined,
      vendor: on.vendor.value, model: on.model.value, effort: on.effort.value, permission: on.permission.value, shareVault: hasVault && vault.box.checked };
    let made;
    try { made = await call('newProject', { ...spec, createFolder: !!where && where === makeIt }); }
    catch (err) {
      // The office makes a folder only when told to: the first press says it is not there, the second makes it.
      if (err instanceof Error && /^That folder is not there yet/.test(err.message)) { makeIt = where; throw new Error(`${err.message}. Press Create project again to make it.`); }
      throw err;
    }
    S.settings = null;
    act.refresh();
    act.openChat(made.managerId);
  });
}

/**
 * A project as it is: its name and brief to change, where it lives, and the way to end it.
 * @param {Element | null} anchor @param {any} p a project from the office's status
 */
export function projectEditForm(anchor, p) {
  const name = h('input', { class: 'field', maxLength: 60, value: p.name });
  const brief = h('textarea', { class: 'field', rows: 4, maxLength: 4000, placeholder: 'What the project is for', value: p.brief ?? '' });
  const staff = p.employees.length;
  // Two presses on purpose: the first only says what ending a project does.
  const end = btn('End project…', (ev) => menu(/** @type {Element} */ (ev.currentTarget), [
    { label: `End ${p.name}`, sub: `${staff === 0 ? 'It moves' : staff === 1 ? 'Its manager moves' : `Its manager and the ${staff - 1} under it move`} to the Archive${staff ? ' with their chats' : ''}, and running turns are cut. Files in its folder stay as they are. It can be reopened from the Archive.`,
      run: () => attempt(async () => { await call('conclude', p.id); toast(`${p.name} has ended. It is in the Archive.`); S.settings = null; act.refresh(); }) },
  ]), 'quiet');
  form(anchor, p.name, [
    row('Name', name), rowTop('Brief', brief),
    rowTop('Folder', h('div', { class: 'f-text' }, p.folder), btn('Show', () => attempt(() => desk('openFolder', p.id)), 'quiet small', { title: 'Open this folder in the Finder' })),
    (p.shared ?? []).length > 0 && rowTop('Also reads', h('div', { class: 'f-text' }, p.shared.join('\n'))),
    h('div', { class: 'pop-note foot' }, 'The folder stays where it is: the chats are tied to it. The brief is what someone new on the project is given; the project’s own notes are in OFFICE.md in its folder.'),
  ], 'Save', async () => {
    await call('setProject', p.id, { name: named(name, 'the project'), brief: brief.value.trim() });
    S.settings = null;
    act.refresh();
  }, end);
}

/** Seat an orchestrator: one employee above the project managers, who passes your requests to the right one. @param {Element | null} anchor */
export async function orchestratorForm(anchor) {
  const st = await settings().catch((/** @type {Error} */ err) => { toast(err.message, 'bad'); return null; });
  if (!st) return;
  const name = h('input', { class: 'field', maxLength: 24, spellcheck: false, value: 'orchestrator' });
  const on = runsOn(st, 'claude');
  form(anchor, 'Add an orchestrator', [
    h('div', { class: 'pop-note' }, 'One employee above the project managers. You tell it what you want; it passes each request to the manager it belongs to and tells you how things stand. Your managers report to it from then on, and you can still write to anyone directly. There is one for the whole company, and it stays.'),
    row('Name', name),
    row('Works with', pickWrap(on.vendor), pickWrap(on.model), pickWrap(on.effort)),
    row('Permission', pickWrap(on.permission)),
    on.note,
  ], 'Add', async () => {
    const made = await call('orchestrator', { name: named(name, 'the orchestrator'), vendor: on.vendor.value, model: on.model.value, effort: on.effort.value, permission: on.permission.value });
    S.settings = null;
    act.refresh();
    act.openChat(made.id);
  });
}

/**
 * A new name, a new title, and for a worker a new place in its project. The conversation is not touched.
 * @param {Element | null} anchor @param {any} e
 */
export function renameForm(anchor, e) {
  const name = h('input', { class: 'field', maxLength: 24, spellcheck: false, value: e.name });
  const title = h('input', { class: 'field', maxLength: 120, value: e.title ?? '' });
  // Anyone in the same project may be its manager, except itself and whoever works under it.
  const all = everyone();
  const below = (/** @type {any} */ x) => { for (let at = x, n = 0; at && n < 20; at = all.find((y) => y.id === at.managerId), n++) if (at.id === e.id) return true; return false; };
  const mates = all.filter((x) => x.projectId === e.projectId && !below(x));
  const boss = select();
  fill(boss, mates.map((x) => h('option', { value: x.id, selected: x.id === e.managerId }, `${x.name}${x.title ? `, ${x.title}` : ''}`)),
    h('option', { value: '', selected: !e.managerId }, 'You, directly'));
  const movable = e.tier === 'worker';
  form(anchor, movable ? `Rename or move ${e.name}` : `Rename ${e.name}`, [
    h('div', { class: 'pop-note' }, `The name is what other employees write to. The title says what they are.${movable ? ' Whoever it reports to gets its answers and may instruct it.' : ''} The conversation stays as it is.`),
    row('Name', name), row('Title', title),
    movable && row('Reports to', pickWrap(boss)),
  ], 'Save', async () => {
    const to = named(name, 'them');
    if (to !== e.name) await call('rename', e.id, to);
    if (title.value.trim() && title.value.trim() !== (e.title ?? '')) await call('set', e.id, { title: title.value.trim() });
    if (movable && boss.value !== (e.managerId ?? '')) await call('move', e.id, boss.value || null);
    act.refresh();
    act.loadChat(e.id);
  });
}
