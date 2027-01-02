// @ts-check
// What the window knows, and the two ways out of it: ask the office, ask the desktop.
import { h } from './dom.js';

/** @type {{ platform: string, call: (m: string, a: unknown[]) => Promise<any>, desk: (m: string, a: unknown[]) => Promise<any>, on: (fn: (ev: any) => void) => void }} */
const bridge = /** @type {any} */ (window).office;
export const platform = bridge.platform;
export const listen = bridge.on;

/** Ask the office. @param {string} method @param {...unknown} args @returns {Promise<any>} */
export async function call(method, ...args) {
  const r = await bridge.call(method, args);
  if (!r.ok) throw new Error(r.error);
  return r.result;
}
/** Ask the desktop. @param {string} action @param {...unknown} args @returns {Promise<any>} */
export async function desk(action, ...args) {
  const r = await bridge.desk(action, args);
  if (!r.ok) throw new Error(r.error);
  return r.result;
}

export const S = {
  /** @type {{ state: string, text: string, home: string }} */
  office: { state: 'starting', text: '', home: '' },
  /** @type {any} */
  status: null,
  /** Open tabs: "chat:<employee id>", "inbox", "graph" or "archive". @type {string[]} */
  tabs: [],
  active: '',
  /** @type {Map<string, any>} */
  chats: new Map(),
  /** Turns running now, by employee. @type {Map<string, { runId: string, startedAt: number, log: any[] }>} */
  live: new Map(),
  /** What is typed but not sent, by employee. @type {Map<string, { text: string, files: string[] }>} */
  drafts: new Map(),
  dock: { open: true, tab: 'preview', w: 360 },
  /** `closed` holds the projects ("<id>") and managers ("e:<id>") whose rows are folded away. */
  left: { open: true, w: 260, /** @type {Set<string>} */ closed: new Set() },
  /** What the hire forms need: models, levels, ready-made jobs. Read once, and again after a change. @type {any} */
  settings: null,
  filter: '',
  /** The employee picked in the graph. */
  picked: '',
  zoom: 0,   // 0 = fit
  /** @type {any} */
  inbox: null,
  /** @type {any} */
  archive: null,
  checking: false,
};

/** Things one part of the window asks another to do. Filled in by app.js. */
export const act = {
  /** @type {(id: string) => void} */ openChat: () => {},
  /** @type {(key: string) => void} */ openTab: () => {},
  /** @type {(key: string) => void} */ closeTab: () => {},
  /** @type {(id: string) => Promise<void>} */ loadChat: async () => {},
  /** @type {() => void} */ render: () => {},
  /** @type {() => void} */ renderDock: () => {},
  /** @type {() => void} */ refresh: () => {},
};

/** How wide each side panel may be dragged, and where it starts. */
export const PANEL = { left: { min: 200, max: 420, start: 260 }, dock: { min: 280, max: 640, start: 360 } };
const width = (/** @type {unknown} */ v, /** @type {{ min: number, max: number, start: number }} */ p) => (typeof v === 'number' && v >= p.min && v <= p.max ? Math.round(v) : p.start);

const KEY = 'magi.window.v1';
export function remember() {
  try {
    localStorage.setItem(KEY, JSON.stringify({ tabs: S.tabs, active: S.active, dock: S.dock, leftOpen: S.left.open, leftW: S.left.w, closed: [...S.left.closed] }));
  } catch { /* remembering is a nicety */ }
}
export function recall() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (!v) return;
    if (Array.isArray(v.tabs)) S.tabs = v.tabs.filter((/** @type {unknown} */ t) => typeof t === 'string').slice(0, 30);
    if (typeof v.active === 'string') S.active = v.active;
    if (v.dock) S.dock = { open: v.dock.open !== false, tab: v.dock.tab === 'stats' ? 'stats' : 'preview', w: width(v.dock.w, PANEL.dock) };
    S.left.open = v.leftOpen !== false;
    S.left.w = width(v.leftW, PANEL.left);
    if (Array.isArray(v.closed)) S.left.closed = new Set(v.closed);
  } catch { /* start clean */ }
}

const DRAFTS = 'magi.drafts.v1';
let draftTimer = 0;
/** What is typed but not sent is kept through a quit, like the tabs are. Written a moment after the last key. */
export function keepDrafts() {
  clearTimeout(draftTimer);
  draftTimer = window.setTimeout(() => {
    try {
      const out = /** @type {Record<string, { text: string, files: string[] }>} */ ({});
      for (const [id, d] of S.drafts) if (d.text.trim() || d.files.length) out[id] = { text: d.text.slice(0, 200_000), files: d.files.slice(0, 20) };
      localStorage.setItem(DRAFTS, JSON.stringify(out));
    } catch { /* a draft too large to keep is still on screen */ }
  }, 300);
}
export function recallDrafts() {
  try {
    const v = JSON.parse(localStorage.getItem(DRAFTS) ?? 'null');
    if (!v || typeof v !== 'object') return;
    for (const [id, d] of Object.entries(v).slice(0, 200)) {
      if (d && typeof d.text === 'string') S.drafts.set(id, { text: d.text, files: Array.isArray(d.files) ? d.files.filter((/** @type {unknown} */ f) => typeof f === 'string') : [] });
    }
  } catch { /* start clean */ }
}

/** The models, levels and ready-made jobs the forms offer. Kept until something changes them. */
export async function settings(fresh = false) {
  if (!S.settings || fresh) S.settings = await call('settings');
  return S.settings;
}

/** Every employee at work now, in one list. @returns {any[]} */
export const everyone = () => (S.status?.projects ?? []).flatMap((/** @type {any} */ p) => p.employees.map((/** @type {any} */ e) => ({ ...e, project: p.name })));
/** @param {string} id @returns {any} */
export const person = (id) => everyone().find((e) => e.id === id) ?? S.chats.get(id)?.employee ?? null;

/** A short note at the bottom of the window. @param {string} text @param {'info' | 'bad'} [kind] */
export function toast(text, kind = 'info') {
  let box = document.querySelector('.toasts');
  if (!box) { box = h('div', { class: 'toasts' }); document.body.append(box); }
  // The same words twice are still one note: it stays a little longer instead of piling up.
  for (const old of box.children) if (old.textContent === text) old.remove();
  const el = h('div', { class: `toast ${kind}` }, text);
  box.append(el);
  setTimeout(() => el.remove(), kind === 'bad' ? 9000 : 4000);
}

/** Run something the owner clicked, and say so if the office refuses. @param {() => Promise<unknown>} fn */
export async function attempt(fn) {
  try { return await fn(); }
  catch (err) { toast(err instanceof Error ? err.message : String(err), 'bad'); return undefined; }
}
