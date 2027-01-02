// What the window knows. It holds nothing of its own: it asks the office, keeps the answers here, and reads them
// again when told something changed. Components read with `useOffice(selector)`; the functions below change it.
import { useMemo } from 'react';
import { create } from 'zustand';
import { call, desk, listen } from '@/lib/office';
import type { Archive, Chat, Employee, Inbox, Live, OfficeEvent, OfficeState, Project, Proposal, Settings, Status } from '@/lib/types';

/**
 * These pages and the program behind them are updated together. A window opened again after an update, while the
 * program from before it is still running, would be asking for things that program has never heard of.
 * Keep in step with PAGES_VERSION in app/main.cjs.
 */
export const PAGES_VERSION = 4;

export const PAGES: Record<string, string> = { inbox: 'Inbox', graph: 'Team graph', archive: 'Archive', settings: 'Settings' };
/** How wide each side panel may be dragged, and where it starts. */
export const PANEL = { left: { min: 200, max: 420, start: 260 }, dock: { min: 280, max: 640, start: 360 } } as const;
export type PanelName = keyof typeof PANEL;

export interface Note { id: number; text: string; kind: 'info' | 'bad' }

/** A form the window can put up. One at a time. */
export type FormRequest =
  | { kind: 'hire'; under?: Employee; projectId?: string; projectName?: string; asManager?: boolean; proposal?: Proposal }
  | { kind: 'project' }
  | { kind: 'projectEdit'; project: Project }
  | { kind: 'rename'; employee: Employee }
  | { kind: 'orchestrator' };

interface State {
  /** False until the app has said which version of the pages it expects. `stale`: it expects another one. */
  started: boolean;
  stale: boolean;
  office: OfficeState;
  status: Status | null;
  /** Open tabs: "chat:<employee id>", "inbox", "graph", "archive" or "settings". */
  tabs: string[];
  active: string;
  chats: Record<string, Chat>;
  /** Turns running now, by employee. */
  live: Record<string, Live>;
  dock: { open: boolean; tab: 'preview' | 'stats'; w: number; flash: string };
  /** `closed` holds the projects ("<id>") and managers ("e:<id>") whose rows are folded away. */
  left: { open: boolean; w: number; closed: string[] };
  /** What the forms need: models, levels, ready-made jobs. Read once, and again after a change. */
  settings: Settings | null;
  filter: string;
  /** The employee picked in the team graph. */
  picked: string;
  inbox: Inbox | null;
  archive: Archive | null;
  checking: boolean;
  form: FormRequest | null;
  notes: Note[];
}

export const useOffice = create<State>(() => ({
  started: false,
  stale: false,
  office: { state: 'starting', text: '', home: '' },
  status: null,
  tabs: [],
  active: '',
  chats: {},
  live: {},
  dock: { open: true, tab: 'preview', w: PANEL.dock.start, flash: '' },
  left: { open: true, w: PANEL.left.start, closed: [] },
  settings: null,
  filter: '',
  picked: '',
  inbox: null,
  archive: null,
  checking: false,
  form: null,
  notes: [],
}));

const get = useOffice.getState;
const set = useOffice.setState;

// ------------------------------------------------------------------ reading what is known

/** Every employee at work now, in one list, each with the name of its project. */
export const everyoneIn = (status: Status | null): Employee[] => (status?.projects ?? []).flatMap((p) => p.employees.map((e) => ({ ...e, project: p.name })));
export const everyone = () => everyoneIn(get().status);
/** One employee by id: from the team if it is there, else from its open chat (someone who has left). */
export const personIn = (s: Pick<State, 'status' | 'chats'>, id: string): Employee | null => everyoneIn(s.status).find((e) => e.id === id) ?? s.chats[id]?.employee ?? null;
export const person = (id: string) => personIn(get(), id);
/** Whose items and numbers the side panel shows: the open chat, or the person picked in the team graph. */
export const dockForIn = (s: Pick<State, 'active' | 'picked'>) => (s.active.startsWith('chat:') ? s.active.slice(5) : s.active === 'graph' ? s.picked : '');
/** Whether anyone runs on this program. One that is not installed matters only then. */
export const usedBy = (status: Status | null, vendor: string) => everyoneIn(status).some((e) => e.vendor === vendor);
/** How many things wait for the owner: decisions, and chats cut off that wait for a Resume. */
export const asksIn = (status: Status | null) => (status ? status.totals.waiting + (status.totals.cut ?? 0) : 0);

// A selector must hand back the same thing for the same state (a fresh list every time would draw the component
// again without end), so lists that are worked out are worked out here, from pieces that stay the same.
/** Everyone at work now, for a component. */
export function useEveryone(): Employee[] {
  const status = useOffice((s) => s.status);
  return useMemo(() => everyoneIn(status), [status]);
}
/** One employee, for a component: from the team, else from its open chat. */
export function usePerson(id: string): Employee | null {
  const status = useOffice((s) => s.status);
  const fromChat = useOffice((s) => s.chats[id]?.employee ?? null);
  return useMemo(() => (id ? everyoneIn(status).find((e) => e.id === id) ?? fromChat : null), [status, fromChat, id]);
}

// ------------------------------------------------------------------ short notes at the bottom of the window

let noteId = 0;
/** A short note at the bottom of the window. The same words twice are still one note. */
export function toast(text: string, kind: 'info' | 'bad' = 'info') {
  const id = ++noteId;
  set((s) => ({ notes: [...s.notes.filter((n) => n.text !== text), { id, text, kind }].slice(-4) }));
  setTimeout(() => dismiss(id), kind === 'bad' ? 9000 : 4000);
}
export const dismiss = (id: number) => set((s) => ({ notes: s.notes.filter((n) => n.id !== id) }));

/** Run something the owner clicked, and say so if the office refuses. Gives `undefined` when it was refused. */
export async function attempt<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try { return await fn(); }
  catch (err) { toast(err instanceof Error ? err.message : String(err), 'bad'); return undefined; }
}

// ------------------------------------------------------------------ kept through a quit: tabs, panels, drafts

const KEY = 'magi.window.v1';
function remember() {
  const s = get();
  try {
    localStorage.setItem(KEY, JSON.stringify({ tabs: s.tabs, active: s.active, dock: { open: s.dock.open, tab: s.dock.tab, w: s.dock.w }, leftOpen: s.left.open, leftW: s.left.w, closed: s.left.closed }));
  } catch { /* remembering is a nicety */ }
}
const width = (v: unknown, p: { min: number; max: number; start: number }) => (typeof v === 'number' && v >= p.min && v <= p.max ? Math.round(v) : p.start);
function recall() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (!v) return;
    set((s) => ({
      tabs: Array.isArray(v.tabs) ? v.tabs.filter((t: unknown) => typeof t === 'string').slice(0, 30) : s.tabs,
      active: typeof v.active === 'string' ? v.active : s.active,
      dock: v.dock ? { open: v.dock.open !== false, tab: v.dock.tab === 'stats' ? 'stats' : 'preview', w: width(v.dock.w, PANEL.dock), flash: '' } : s.dock,
      left: { open: v.leftOpen !== false, w: width(v.leftW, PANEL.left), closed: Array.isArray(v.closed) ? v.closed.filter((t: unknown) => typeof t === 'string') : [] },
    }));
  } catch { /* start clean */ }
}

export interface Draft { text: string; files: string[] }
const DRAFTS = 'magi.drafts.v1';
const drafts = new Map<string, Draft>();
let draftTimer = 0;
/** What is typed but not sent, by employee. Kept through a quit, like the tabs are. */
export const draftOf = (id: string): Draft => {
  let d = drafts.get(id);
  if (!d) { d = { text: '', files: [] }; drafts.set(id, d); }
  return d;
};
/** Written a moment after the last key. */
export function keepDraft(id: string, d: Draft) {
  drafts.set(id, d);
  clearTimeout(draftTimer);
  draftTimer = window.setTimeout(() => {
    try {
      const out: Record<string, Draft> = {};
      for (const [k, v] of drafts) if (v.text.trim() || v.files.length) out[k] = { text: v.text.slice(0, 200_000), files: v.files.slice(0, 20) };
      localStorage.setItem(DRAFTS, JSON.stringify(out));
    } catch { /* a draft too large to keep is still on screen */ }
  }, 300);
}
function recallDrafts() {
  try {
    const v = JSON.parse(localStorage.getItem(DRAFTS) ?? 'null');
    if (!v || typeof v !== 'object') return;
    for (const [id, d] of Object.entries(v as Record<string, Draft>).slice(0, 200)) {
      if (d && typeof d.text === 'string') drafts.set(id, { text: d.text, files: Array.isArray(d.files) ? d.files.filter((f) => typeof f === 'string') : [] });
    }
  } catch { /* start clean */ }
}

// ------------------------------------------------------------------ asking the office

let refreshing: ReturnType<typeof setTimeout> | null = null;
/** Read the whole office again, soon. Many calls in a row are one read. */
export function refresh() {
  if (refreshing) return;
  refreshing = setTimeout(async () => {
    refreshing = null;
    if (get().office.state !== 'ready') return;
    const status = await call<Status>('status').catch(() => null);
    if (status) set({ status });
  }, 80);
}

const loading = new Map<string, ReturnType<typeof setTimeout>>();
/** Read one employee's chat again, soon. */
export function loadChat(id: string): Promise<void> {
  return new Promise((resolve) => {
    clearTimeout(loading.get(id));
    loading.set(id, setTimeout(async () => {
      loading.delete(id);
      const chat = await call<Chat>('chat', id).catch((err: Error) => { toast(err.message, 'bad'); return null; });
      if (chat) {
        set((s) => ({ chats: { ...s.chats, [id]: chat }, live: chat.live && !s.live[id] ? { ...s.live, [id]: chat.live } : s.live }));
        read(id);
      }
      resolve();
    }, 60));
  });
}

/** What this employee sent you counts as read once its chat is in front of you. */
export function read(id: string) {
  const s = get();
  const chat = s.chats[id];
  if (!chat || s.active !== `chat:${id}` || !document.hasFocus()) return;
  const open = chat.approvals.length + chat.guards.length + chat.reviews.length + (chat.proposals?.length ?? 0);
  if ((chat.employee.unread ?? 0) > 0 || chat.employee.waiting > open) call('markRead', id).then(refresh, () => {});
}

async function loadPage() {
  const s = get();
  if (s.tabs.includes('inbox')) { const inbox = await call<Inbox>('inbox').catch(() => null); if (inbox) set({ inbox }); }
  if (s.tabs.includes('archive')) { const archive = await call<Archive>('archivePage').catch(() => null); if (archive) set({ archive }); }
}

/** The models, levels and ready-made jobs the forms offer. Kept until something changes them. */
export async function loadSettings(fresh = false): Promise<Settings> {
  const have = get().settings;
  if (have && !fresh) return have;
  const settings = await call<Settings>('settings');
  set({ settings });
  return settings;
}
export const forgetSettings = () => set({ settings: null });

/** Ask both programs whether they still work (one small real message each), then read the office again. */
export async function checkAgain() {
  set({ checking: true });
  await attempt(() => call('selfTest'));
  set({ checking: false });
  refresh();
}

// ------------------------------------------------------------------ tabs, panels, forms

export function openTab(key: string) {
  if (!key.startsWith('chat:') && !Object.hasOwn(PAGES, key)) return;
  set((s) => ({ tabs: s.tabs.includes(key) ? s.tabs : [...s.tabs, key], active: key }));
  remember();
  if (key.startsWith('chat:')) void loadChat(key.slice(5));
  else void loadPage();
}
export const openChat = (id: string) => openTab(`chat:${id}`);

export function closeTab(key: string) {
  const s = get();
  const at = s.tabs.indexOf(key);
  if (at < 0) return;
  const tabs = s.tabs.filter((t) => t !== key);
  const active = s.active === key ? tabs[Math.min(at, tabs.length - 1)] ?? '' : s.active;
  set({ tabs, active });
  remember();
  if (active.startsWith('chat:')) void loadChat(active.slice(5));
}

export function togglePanel(which: PanelName) {
  set((s) => ({ [which]: { ...s[which], open: !s[which].open } }) as Partial<State>);
  remember();
}
/** Set a panel's width, or open or shut it. `keep: false` while a drag is still going. */
export function setPanel(which: PanelName, patch: { open?: boolean; w?: number }, keep = true) {
  set((s) => ({ [which]: { ...s[which], ...patch } }) as Partial<State>);
  if (keep) remember();
}
export function setDockTab(tab: 'preview' | 'stats') {
  set((s) => ({ dock: { ...s.dock, tab } }));
  remember();
}
/** Open the side panel on Preview and point at one item for a moment. */
export function showInDock(itemId: string) {
  set((s) => ({ dock: { ...s.dock, open: true, tab: 'preview', flash: itemId } }));
  remember();
  setTimeout(() => set((s) => (s.dock.flash === itemId ? { dock: { ...s.dock, flash: '' } } : s)), 1400);
}
/** Fold or unfold a project ("<id>") or the people under a manager ("e:<id>") in the team panel. */
export function fold(key: string) {
  set((s) => ({ left: { ...s.left, closed: s.left.closed.includes(key) ? s.left.closed.filter((k) => k !== key) : [...s.left.closed, key] } }));
  remember();
}
export const setFilter = (filter: string) => set({ filter });
/** Pick someone in the team graph: the side panel then shows them. */
export function pick(id: string) {
  set({ picked: id });
  if (id && !get().chats[id]) void loadChat(id);
}
export const openForm = (form: FormRequest) => set({ form });
export const closeForm = () => set({ form: null });

// ------------------------------------------------------------------ what the office tells us

async function boot() {
  const status = await call<Status>('status').catch(() => null);
  // Tabs remembered from last time, minus chats that no longer exist.
  const known = new Set(everyoneIn(status).map((e) => `chat:${e.id}`));
  set((s) => {
    const tabs = s.tabs.filter((t) => (t.startsWith('chat:') ? known.has(t) : Object.hasOwn(PAGES, t)));
    return { status, settings: null, tabs, active: tabs.includes(s.active) ? s.active : tabs[0] ?? '' };
  });
  const { active } = get();
  if (active.startsWith('chat:')) void loadChat(active.slice(5));
  void loadPage();
}

function hear(ev: OfficeEvent) {
  const s = get();
  if (ev.type === 'office') {
    const was = s.office.state;
    set({ office: { state: ev.state, text: ev.text, home: ev.home } });
    if (ev.state === 'ready' && was !== 'ready') void boot();
  } else if (ev.type === 'run.start') {
    set({ live: { ...s.live, [ev.employeeId]: { runId: ev.runId, startedAt: ev.startedAt, log: [] } } });
    refresh();
  } else if (ev.type === 'live') {
    const l = s.live[ev.employeeId];
    if (!l || l.runId !== ev.runId) return;
    const log = l.log.slice();
    log[ev.index] = ev.entry;
    set({ live: { ...s.live, [ev.employeeId]: { ...l, log } } });
  } else if (ev.type === 'run.end') {
    const live = { ...s.live };
    delete live[ev.employeeId];
    set({ live });
  } else if (ev.type === 'changed') {
    refresh();
    // Something changed the office from outside this window (a terminal): what is open is read again.
    const ids = new Set(ev.ids ?? []);
    const shown = dockForIn(s);
    if (ev.what === 'outside' || ev.what === 'project' || ev.what === 'config') {
      set({ settings: null });
      if (s.active.startsWith('chat:')) ids.add(s.active.slice(5));
      if (shown) ids.add(shown);
    }
    for (const id of ids) if (s.tabs.includes(`chat:${id}`) || shown === id) void loadChat(id);
    if (s.tabs.includes('inbox') || s.tabs.includes('archive')) void loadPage();
  } else if (ev.type === 'trouble') {
    toast(ev.text, 'bad');
  } else if (ev.type === 'menu') {
    if (ev.what === 'close-tab') { if (s.active) closeTab(s.active); }
    else if (ev.what === 'toggle-left') togglePanel('left');
    else if (ev.what === 'toggle-dock') togglePanel('dock');
    else openTab(ev.what);
  }
}

let begun = false;
/** Called once, when the page opens. */
export async function start() {
  if (begun) return;
  begun = true;
  const fits = await desk<{ pages: number }>('about').then((a) => a?.pages === PAGES_VERSION, () => false);
  if (!fits) { set({ started: true, stale: true }); return; }
  recall();
  recallDrafts();
  set({ started: true });
  listen(hear);
  desk<OfficeState>('state').then((office) => { set({ office }); if (office.state === 'ready') void boot(); }, () => {});
  setInterval(refresh, 30_000);
  window.addEventListener('focus', () => { const a = get().active; if (a.startsWith('chat:')) read(a.slice(5)); });
}

// For the test run that takes pictures of the window, and for a person poking at it from the console.
// The page's own world: nothing outside it can reach this.
(window as unknown as Record<string, unknown>).__office = {
  get S() { return get(); },
  set,
  call,
  openTab,
  closeTab,
  togglePanel,
  setPanel,
  setDockTab,
  act: { openChat, openTab, closeTab, loadChat, refresh, render: () => {} },
};
