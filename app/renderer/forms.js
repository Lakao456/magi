// @ts-check
// What floats over the window: small menus, and the forms to hire someone, start a project and rename an employee.
// Nothing under them moves. A click outside, or Escape, puts them away.
import { btn, effortName, fill, h, modelName, permissionName, pickWrap, vendorName } from './dom.js';
import { S, act, call, desk, settings, toast } from './state.js';

/** @type {(() => void) | null} */
let closeOpen = null;

/**
 * Put a panel over the window, beside or under what was clicked.
 * @param {Element | null} anchor @param {HTMLElement} panel @param {'beside' | 'below' | 'below-end'} [side]
 * @returns {() => void} puts it away again
 */
export function float(anchor, panel, side = 'beside') {
  closeOpen?.();
  const veil = h('div', { class: 'veil' });
  const onKey = (/** @type {KeyboardEvent} */ e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  const close = () => {
    veil.remove(); panel.remove();
    document.removeEventListener('keydown', onKey, true);
    if (closeOpen === close) closeOpen = null;
  };
  veil.addEventListener('mousedown', close);
  document.addEventListener('keydown', onKey, true);
  document.body.append(veil, panel);
  const r = anchor?.isConnected ? anchor.getBoundingClientRect() : null;
  const w = panel.offsetWidth, ht = panel.offsetHeight;
  let x = (innerWidth - w) / 2, y = 80;
  if (r && side === 'beside') { x = r.right + 8; y = r.top - 12; }
  if (r && side === 'below') { x = r.left; y = r.bottom + 4; }
  if (r && side === 'below-end') { x = r.right - w; y = r.bottom + 4; }
  panel.style.left = `${Math.round(Math.max(12, Math.min(x, innerWidth - w - 12)))}px`;
  panel.style.top = `${Math.round(Math.max(12, Math.min(y, innerHeight - ht - 12)))}px`;
  closeOpen = close;
  return close;
}

/** @param {Element} anchor @param {Array<{ label: string, sub?: string, run: () => void } | null | false>} items */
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
const check = (/** @type {string} */ label, on = false) => { const box = h('input', { type: 'checkbox', checked: on }); return { box, el: h('label', { class: 'check' }, box, label) }; };

/**
 * A form in a floating panel. Enter in a one-line field sends it, and so does Cmd+Enter anywhere in it.
 * @param {Element | null} anchor @param {string} title @param {any[]} body @param {string} goLabel @param {() => Promise<void>} send
 */
function form(anchor, title, body, goLabel, send) {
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
    h('div', { class: 'actions' }, btn('Cancel', () => close(), 'quiet'), go));
  panel.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
    const el = /** @type {HTMLElement} */ (e.target);
    if (e.key === 'Enter' && !e.isComposing && (e.metaKey || e.ctrlKey || el.tagName === 'INPUT')) { e.preventDefault(); submit(); }
  });
  const close = float(anchor, panel);
  /** @type {HTMLElement | null} */ (panel.querySelector('input.field, textarea.field'))?.focus();
}

/**
 * The choices every employee has: the program it runs on, its model, how hard it thinks, what it may do. A hire that
 * an employee suggested starts from what that employee has (caps), not from the office's usual permission.
 * @param {any} st @param {string} vendorNow @param {Record<string, { most: string | null, start: string }>} [caps]
 */
function runsOn(st, vendorNow, caps) {
  const vendor = select(), model = select(), effort = select(), permission = select();
  fill(vendor, st.vendors.map((/** @type {any} */ v) => h('option', { value: v.vendor, selected: v.vendor === vendorNow }, vendorName(v.vendor))));
  /** @param {{ model?: string | null, permission?: string | null }} [keep] */
  const lay = (keep = {}) => {
    const v = st.vendors.find((/** @type {any} */ x) => x.vendor === vendor.value) ?? st.vendors[0];
    const d = st.defaultModels[v.vendor];
    const m = keep.model && v.models.includes(keep.model) ? keep.model : d.model;
    fill(model, v.models.map((/** @type {string} */ x) => h('option', { value: x, selected: x === m }, modelName(x))));
    fill(effort, st.efforts.map((/** @type {string} */ x) => h('option', { value: x, selected: x === d.effort }, effortName(x))));
    const usual = caps?.[v.vendor]?.start ?? st.defaultPermission;
    const p = keep.permission && v.levels.includes(keep.permission) ? keep.permission : v.levels.includes(usual) ? usual : v.levels[v.levels.length - 1];
    fill(permission, v.levels.map((/** @type {string} */ x) => h('option', { value: x, selected: x === p }, permissionName(x))));
  };
  vendor.addEventListener('change', () => lay());
  lay();
  return { vendor, model, effort, permission, lay };
}

/**
 * Hire someone: under the employee whose plus was clicked, into a project, or as an employee suggested from a chat.
 * @param {Element | null} anchor @param {{ under?: any, projectId?: string, projectName?: string, proposal?: any }} o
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
    const has = permissionName(p.caps[p.vendor]?.most ?? 'read_only').toLowerCase();
    const n = kept().length;
    more.textContent = (cap().most === null ? `${vendorName(on.vendor.value)} runs commands even when it only reads. That is more than ${p.by} may do (${has}). ` : `More than ${p.by} may do (${has}). `)
      + `${p.by} wrote the job and the hand-off${n ? ` and attached ${n === 1 ? 'the file' : `the ${n} files`} below` : ''}: read them before you hire.`;
  };
  for (const a of attached) a.pick.box.addEventListener('change', tell);
  on.permission.addEventListener('change', tell);
  on.vendor.addEventListener('change', tell);
  tell();
  const vault = check('May write to the vault');
  const template = select();
  fill(template, h('option', { value: '' }, 'A blank employee'), st.templates.map((/** @type {any} */ t) => h('option', { value: t.key }, t.title)));
  let filled = { title: '', job: '' };
  template.addEventListener('change', () => {
    const t = st.templates.find((/** @type {any} */ x) => x.key === template.value);
    if (!t) return;
    // A ready-made job fills in what is empty, and what the last ready-made job put there. What you typed stays.
    if (!title.value.trim() || title.value === filled.title) title.value = t.title;
    if (!job.value.trim() || job.value === filled.job) job.value = t.job;
    filled = { title: t.title, job: t.job };
    on.lay({ model: on.vendor.value === 'claude' ? t.model : null, permission: t.permission });
    vault.box.checked = t.vaultWrite;
  });
  const heading = p ? `Hire ${p.name}` : o.under ? `New employee under ${o.under.name}` : `New employee in ${o.projectName ?? 'this project'}`;
  form(anchor, heading, [
    p && h('div', { class: 'pop-note' }, `Suggested by ${p.by}. Reports to ${p.reportsTo}.`),
    !p && row('Start from', pickWrap(template)),
    row('Name', name), row('Title', title), rowTop('Job', job),
    row('Works with', pickWrap(on.vendor), pickWrap(on.model), pickWrap(on.effort)),
    row('Permission', pickWrap(on.permission)),
    p && more,
    !p && row('', vault.el),
    rowTop(p ? 'Hand-off' : 'First message', first),
    attached.length > 0 && rowTop('Files', h('div', { class: 'f-files' }, attached.map((/** @type {any} */ a) => a.pick.el))),
  ], 'Hire', async () => {
    const spec = { name: name.value.trim(), title: title.value.trim(), job: job.value.trim(), vendor: on.vendor.value, model: on.model.value, effort: on.effort.value, permission: on.permission.value };
    const made = p ? await call('proposal', p.id, 'hire', { ...spec, brief: first.value, files: kept(), raise: raised() })
      : await call('hire', { ...spec, under: o.under?.id, projectId: o.projectId, vaultWrite: vault.box.checked, first: first.value });
    act.refresh();
    act.openChat(made.id);
  });
}

/** A new project, with the project manager who will run it. @param {Element | null} anchor */
export async function projectForm(anchor) {
  const st = await settings().catch((/** @type {Error} */ err) => { toast(err.message, 'bad'); return null; });
  if (!st) return;
  const name = h('input', { class: 'field', maxLength: 60, placeholder: 'What the project is called' });
  const folder = h('input', { class: 'field', maxLength: 2000, placeholder: 'A new folder inside the office', spellcheck: false });
  const brief = h('textarea', { class: 'field', rows: 3, maxLength: 4000, placeholder: 'What the project is for. Its manager reads this first.' });
  const manager = h('input', { class: 'field', maxLength: 24, placeholder: 'Made from the project name', spellcheck: false });
  const on = runsOn(st, 'claude');
  const vault = check('Its employees may use the vault', true);
  const choose = btn('Choose…', async () => { const picked = await desk('pickFolder').catch(() => null); if (typeof picked === 'string') folder.value = picked; });
  form(anchor, 'New project', [
    row('Name', name), row('Folder', folder, choose), rowTop('Brief', brief), row('Manager', manager),
    row('Works with', pickWrap(on.vendor), pickWrap(on.model), pickWrap(on.effort)),
    st.hasOrchestrator && row('', vault.el),
  ], 'Create project', async () => {
    const made = await call('newProject', { name: name.value.trim(), folder: folder.value.trim() || undefined, brief: brief.value.trim(), manager: manager.value.trim() || undefined,
      vendor: on.vendor.value, model: on.model.value, effort: on.effort.value, shareVault: vault.box.checked });
    S.settings = null;
    act.refresh();
    act.openChat(made.managerId);
  });
}

/** A new name, a new title, or both. The conversation is not touched. @param {Element | null} anchor @param {any} e */
export function renameForm(anchor, e) {
  const name = h('input', { class: 'field', maxLength: 24, spellcheck: false, value: e.name });
  const title = h('input', { class: 'field', maxLength: 120, value: e.title ?? '' });
  form(anchor, `Rename ${e.name}`, [
    h('div', { class: 'pop-note' }, 'The name is what other employees write to. The title says what they are. The conversation stays as it is.'),
    row('Name', name), row('Title', title),
  ], 'Save', async () => {
    if (name.value.trim() !== e.name) await call('rename', e.id, name.value.trim());
    if (title.value.trim() && title.value.trim() !== (e.title ?? '')) await call('set', e.id, { title: title.value.trim() });
    act.refresh();
    act.loadChat(e.id);
  });
}
