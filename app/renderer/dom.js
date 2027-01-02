// @ts-check
// Small helpers for building the page. Everything that came from an employee, a file or another program is put on the
// page as text, never as markup: there is no innerHTML anywhere in the window.

/**
 * @param {string} tag
 * @param {Record<string, any> | null} [props]
 * @param {...any} kids
 * @returns {any}
 */
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style') Object.assign(el.style, v);
      else if (k === 'data') Object.assign(el.dataset, v);
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k in el) /** @type {any} */ (el)[k] = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  add(el, kids);
  return el;
}

/** @param {Element} el @param {any} kids */
export function add(el, kids) {
  for (const kid of [kids].flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

/** Replace what an element holds. @param {Element} el @param {...any} kids */
export function fill(el, ...kids) {
  el.replaceChildren();
  return add(el, kids);
}

/** @param {string} ns @param {string} tag @param {Record<string, string | number>} attrs */
export function svg(tag, attrs = {}, ns = 'http://www.w3.org/2000/svg') {
  const el = document.createElementNS(ns, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

/** @param {string} label @param {(e: MouseEvent) => void} onclick @param {string} [kind] @param {Record<string, any>} [more] */
export const btn = (label, onclick, kind = '', more = {}) => h('button', { class: `btn ${kind}`.trim(), type: 'button', onclick, ...more }, label);

/** The window's own few icons: one stroke, 16 by 16, drawn in the colour of the text around them. */
const ICONS = /** @type {Record<string, string>} */ ({
  plus: 'M8 3.5v9M3.5 8h9',
  right: 'M6 4l4 4-4 4',
  down: 'M4 6l4 4 4-4',
  'panel-left': 'M2.5 3.5h11v9h-11zM6 3.5v9',
  'panel-right': 'M2.5 3.5h11v9h-11zM10 3.5v9',
  up: 'M8 12.5v-9M4.5 7L8 3.5 11.5 7',
  clip: 'M10.6 5.4l-4.3 4.3a1.2 1.2 0 001.7 1.7l4.6-4.6a2.4 2.4 0 00-3.4-3.4L4.5 8.1a3.6 3.6 0 005.1 5.1l3.6-3.6',
  x: 'M4.5 4.5l7 7M11.5 4.5l-7 7',
  more: 'M3 8a.7.7 0 101.4 0a.7.7 0 10-1.4 0M7.3 8a.7.7 0 101.4 0a.7.7 0 10-1.4 0M11.6 8a.7.7 0 101.4 0a.7.7 0 10-1.4 0',
});
/** @param {string} name @param {number} [size] */
export function icon(name, size = 16) {
  const s = svg('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', class: 'ic', 'aria-hidden': 'true' });
  s.append(svg('path', { d: ICONS[name] ?? '', stroke: 'currentColor', 'stroke-width': 1.3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  return s;
}
/** A button that is only an icon. @param {string} name @param {string} title @param {(e: MouseEvent) => void} onclick @param {string} [cls] */
export const ibtn = (name, title, onclick, cls = '') => h('button', { class: `ibtn ${cls}`.trim(), type: 'button', title, 'aria-label': title, onclick }, icon(name));
/** A choice drawn as plain text with a small arrow. @param {HTMLSelectElement} select */
export const pickWrap = (select) => h('span', { class: 'pick-wrap' }, select, icon('down', 12));

// ------------------------------------------------------------------ words for numbers and times

const two = (/** @type {number} */ n) => String(n).padStart(2, '0');
export const clock = (/** @type {number} */ t) => { const d = new Date(t); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
/** A time, with the date when it was not today. @param {number | null} t */
export function when(t) {
  if (!t) return '';
  const d = new Date(t), now = new Date();
  if (d.toDateString() === now.toDateString()) return clock(t);
  const date = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
  return `${date}, ${clock(t)}`;
}
/** @param {number} ms */
export function span(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}
/** @param {number | null | undefined} n */
export function count(n) {
  if (n === null || n === undefined) return '–';
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e4) return `${Math.round(n / 1e3)}k`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(n);
}
export const clip = (/** @type {string} */ s, n = 160) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
export const initial = (/** @type {string} */ name) => (name.trim()[0] ?? '?').toUpperCase();

const VENDOR = /** @type {Record<string, string>} */ ({ claude: 'Claude', codex: 'Codex' });
export const vendorName = (/** @type {string} */ v) => VENDOR[v] ?? v;
/** "claude-opus-5-5" reads "Opus 5.5". @param {string} model */
export function modelName(model) {
  const parts = model.replace(/^claude-/, '').replace(/\[.*\]$/, '').split('-').filter(Boolean);
  const words = [];
  for (const p of parts) {
    const last = words[words.length - 1];
    if (/^\d+$/.test(p) && last && /^\d+(\.\d+)*$/.test(last)) words[words.length - 1] = `${last}.${p}`;
    else if (/^gpt$/i.test(p)) words.push('GPT');
    else words.push(/^\d/.test(p) ? p : p[0].toUpperCase() + p.slice(1));
  }
  return words.join(' ') || model;
}
export const effortName = (/** @type {string} */ e) => (e === 'xhigh' ? 'Extra high' : e ? e[0].toUpperCase() + e.slice(1) : 'Default');

/** `n` tokens, said properly for one. @param {number} n */
export const tokens = (n) => `${count(n)} ${n === 1 ? 'token' : 'tokens'}`;

// What each permission level is called, and what it means in one line. The names say what happens, since the
// levels' own names (bypass, edit_run, edit, read_only) do not. Codex cannot ask before a step, so its middle level
// is a different thing from Claude's and is named differently.
const PERMISSION = /** @type {Record<string, string>} */ ({ bypass: 'Bypass permissions', edit_run: 'Ask before commands', edit: 'Edit files, no commands', read_only: 'Read only' });
const PERMISSION_CODEX = /** @type {Record<string, string>} */ ({ edit: 'Work inside its folders' });
const PERMISSION_NOTE = /** @type {Record<string, Record<string, string>>} */ ({
  claude: {
    bypass: 'Never asks. Edits files anywhere, runs commands and uses every tool your Claude Code has.',
    edit_run: 'Edits files in its own folders. Asks you before a command or any other step.',
    edit: 'Edits files in its own folders. Commands and other tools are refused.',
    read_only: 'Reads its folders. Changes nothing and runs nothing.',
  },
  codex: {
    bypass: 'Never asks. Edits files anywhere and runs commands, outside Codex’s sandbox.',
    edit: 'Edits files and runs commands inside its own folders, kept there by Codex’s sandbox. It cannot ask you first.',
    read_only: 'Reads, and runs commands that change nothing, inside Codex’s sandbox.',
  },
});
/** @param {string} p @param {string} [vendor] */
export const permissionName = (p, vendor) => (vendor === 'codex' && PERMISSION_CODEX[p]) || PERMISSION[p] || p;
/** @param {string} p @param {string} [vendor] */
export const permissionNote = (p, vendor) => PERMISSION_NOTE[vendor === 'codex' ? 'codex' : 'claude'][p] ?? '';

/**
 * What to call the state an employee is in. `word` is what the team panel shows beside the name: nothing at all when
 * there is nothing to say. Amber (waiting, resume) waits for the owner, red (blocked) has stopped, the rest is grey.
 * @param {any} e
 */
export function stateOf(e) {
  if (e.status === 'archived') return { key: 'gone', label: 'Left the office', word: '' };
  if (e.remote) return e.remote.mode === 'remote' ? { key: 'remote', label: 'On Remote Control', word: 'On remote' } : { key: 'remote', label: 'Open in Terminal', word: 'In Terminal' };
  if (e.status === 'blocked') return { key: 'blocked', label: 'Stopped', word: 'Stopped' };
  if (e.status === 'interrupted') return { key: 'resume', label: 'Needs a Resume', word: 'Needs a Resume' };
  if (e.waiting > 0) return { key: 'waiting', label: 'Needs you', word: 'Needs you' };
  if (e.status === 'working') return { key: 'working', label: 'Working', word: 'Working' };
  // An answer you have not read yet. Nothing to decide, so it is not amber.
  if (e.unread > 0) return { key: 'new', label: 'New answer', word: 'New' };
  if (e.status === 'paused') return { key: 'paused', label: 'Paused', word: 'Paused' };
  if (e.notOpened) return { key: 'idle', label: 'Not opened yet', word: '' };
  return { key: 'idle', label: e.queued ? 'In the queue' : 'At rest', word: e.queued ? 'Queued' : '' };
}

// ------------------------------------------------------------------ an employee's words, laid out

/** @param {string} t */
function inline(t) {
  const out = [];
  const re = /\*\*([^*\n]+)\*\*|`([^`\n]+)`/g;
  let last = 0;
  for (let m = re.exec(t); m; m = re.exec(t)) {
    if (m.index > last) out.push(t.slice(last, m.index));
    out.push(m[1] !== undefined ? h('strong', null, m[1]) : h('code', null, m[2]));
    last = re.lastIndex;
  }
  if (last < t.length) out.push(t.slice(last));
  return out;
}

/** @param {string[]} lines */
function table(lines) {
  const rows = lines.map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
  const body = rows.filter((r) => !r.every((c) => /^:?-{2,}:?$/.test(c) || c === ''));
  const headed = rows.length > 1 && rows[1].every((c) => /^:?-{2,}:?$/.test(c));
  return h('div', { class: 'table-wrap' }, h('table', null, body.map((r, i) => h('tr', null, r.map((c) => h(headed && i === 0 ? 'th' : 'td', null, inline(c)))))));
}

/**
 * Plain text with the little structure employees use: paragraphs, headings, bold, code and tables.
 * @param {string | null | undefined} text
 */
export function rich(text) {
  /** @type {any[]} */
  const out = [];
  String(text ?? '').split('```').forEach((part, i) => {
    if (i % 2) { out.push(h('pre', { class: 'code' }, part.replace(/^[A-Za-z0-9_+-]*\n/, '').replace(/\n+$/, ''))); return; }
    /** @type {string[]} */ let para = [];
    /** @type {string[]} */ let rows = [];
    const endPara = () => { const t = para.join('\n').trim(); if (t) out.push(h('div', { class: 'para' }, inline(t))); para = []; };
    const endRows = () => { if (rows.length) out.push(table(rows)); rows = []; };
    for (const line of part.split('\n')) {
      if (/^\s*\|.*\|\s*$/.test(line)) { endPara(); rows.push(line); continue; }
      endRows();
      const head = /^#{1,4}\s+(.*)$/.exec(line);
      if (head) { endPara(); out.push(h('div', { class: 'head' }, inline(head[1]))); continue; }
      if (!line.trim()) { endPara(); continue; }
      para.push(line);
    }
    endPara();
    endRows();
  });
  return out;
}
