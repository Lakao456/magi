// @ts-check
'use strict';
// The app's main process. It does four things and nothing else:
//   1. shows one window, whose page can reach nothing by itself (no Node, no files, no network);
//   2. starts the office (engine/src/host.ts) with the system's Node and talks to it over a private channel;
//   3. passes a short list of requests from the page to the office, and does the few desktop things the page
//      may ask for (pick files to attach, copy text, open or reveal something an employee has shown);
//   4. keeps the office running when the window is closed: an icon in the menu bar opens the window again, and the
//      built app can start with the Mac (no window, only that icon).
// The page never hands over a path: it names an item, and the office says where that item is and what may be done with it.
const { app, BrowserWindow, Menu, Tray, clipboard, dialog, ipcMain, nativeImage, powerMonitor, protocol, session, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { MOVED, openPlain, privateCopy } = require('./files.cjs');
const { findNode, officeEnv } = require('./env.cjs');
const login = require('./login.cjs');

const ROOT = path.resolve(__dirname, '..');
/**
 * The window's pages. There are two windows for now: the new one (app/ui, built into app/ui/dist) and the first one
 * (plain pages in renderer/), kept as a way back. Which one opens: MAGI_WINDOW if it is set ("ui" or "classic"), else
 * what the owner last chose in the View menu, else the new one. A new window that has not been built falls back to
 * the first. Both are the same office seen through different pages: changing windows never touches a running turn.
 */
const PAGES_CLASSIC = path.join(__dirname, 'renderer');
const PAGES_UI = path.join(__dirname, 'ui', 'dist');
const HAS_UI = fs.existsSync(path.join(PAGES_UI, 'index.html'));
/** @type {'ui' | 'classic'} */
let WINDOW = 'classic';
let PAGES = PAGES_CLASSIC;
/** @param {unknown} name */
function pickWindow(name) {
  WINDOW = name !== 'classic' && HAS_UI ? 'ui' : 'classic';
  PAGES = WINDOW === 'ui' ? PAGES_UI : PAGES_CLASSIC;
}
pickWindow(process.env.MAGI_WINDOW || 'ui');
/**
 * Goes up whenever the pages start to need something new from this program. The pages ask for it first: a window
 * opened again after an update, while the program from before the update is still running, says so instead of breaking.
 */
const PAGES_VERSION = 4;
const HOST = path.join(ROOT, 'engine', 'src', 'host.ts');
const ORIGIN = 'office://app';
const SHOTS = process.env.MAGI_SHOTS || '';
/**
 * A driven run (app/test/drive.mjs): someone without hands, a test or an agent, works the window over the debugging
 * port. MAGI_DRIVE is the folder for this run's own window settings. Such a run opens without taking the keyboard,
 * never touches the login item, and refuses whatever would open a system dialog, the Finder or Terminal, since nobody
 * is there to answer one.
 */
const DRIVE = SHOTS ? '' : process.env.MAGI_DRIVE || '';
const NEEDS_A_PERSON = new Set(['pickFiles', 'revealItem', 'openItem', 'packChat', 'unpackChat', 'pickFolder', 'chooseVault', 'dropVault', 'removeCategory', 'chooseCategoryVault', 'dropCategoryVault', 'connect', 'remote', 'setLoginItem', 'openHome', 'openFolder']);
const MAC = process.platform === 'darwin';
/** Started with the Mac, or by anything else that wants the office without its window. */
const QUIET = process.argv.includes(login.BACKGROUND);
/** The built app itself, when this is one (.../Magi.app). Empty when run from the source. */
const BUNDLE = app.isPackaged && MAC && /\.app$/.test(path.resolve(process.execPath, '..', '..', '..')) ? path.resolve(process.execPath, '..', '..', '..') : '';
/** What the build wrote into the app: where it was built from, and the Node and PATH it was built with. */
const BUILT = readBuilt();
/** Starting with the Mac is offered by the built app only: a login item has to name a place that stays put. */
const CAN_LOGIN = !!BUNDLE && !SHOTS && !DRIVE;

function readBuilt() {
  if (!app.isPackaged) return null;
  try {
    const b = JSON.parse(fs.readFileSync(path.join(ROOT, 'build.json'), 'utf8'));
    const text = (/** @type {unknown} */ v) => (typeof v === 'string' ? v : '');
    return { source: text(b.source), node: text(b.node), path: text(b.path), commit: text(b.commit).slice(0, 40) };
  } catch { return null; }
}

/** Everything the page may ask the office. Anything else is refused here, before it gets there. */
const PAGE_MAY = new Set(['status', 'chat', 'inbox', 'archivePage', 'steps', 'markRead', 'send', 'decide', 'guard', 'verdict',
  'stop', 'pause', 'resume', 'stopAll', 'resumeAll', 'set', 'archive', 'restore', 'selfTest',
  'rename', 'hire', 'newProject', 'proposal', 'settings', 'setSettings', 'connections', 'capabilities', 'remoteEnd',
  // A project's name and brief, its end, a worker's place in it, and the one orchestrator. What a project may read
  // beside its own folder is not among them: the vault is chosen in a system dialog (DESK.chooseVault), and any
  // other folder is shared from a terminal.
  'programs', 'setProject', 'conclude', 'move', 'orchestrator',
  // The tidy-up: a chat marked to stay, a chat put to sleep or woken, and asking for the sleeping ones to be sorted.
  'keep', 'rest', 'sortNow',
  // Opening a concluded project again, taking back a message nobody has read, and marking answers as read.
  'reopen', 'withdraw', 'markAllRead',
  // Categories: what one is called, what it is for, how work is done there, and their order. Which project sits in
  // which, and a category's own notes folder, change what employees read: those are DESK actions, with a box.
  'addCategory', 'setCategory', 'orderCategories', 'categoryTemplate']);

/** Magi's own version. Run from its source folder, Electron would give its own number, so the package is asked. */
function ownVersion() {
  if (app.isPackaged) return app.getVersion();
  try { return String(require(path.join(__dirname, '..', 'package.json')).version); } catch { return app.getVersion(); }
}

/** Signing in is done by each program itself, in a terminal. These are the only commands the app ever starts for it. */
const SIGN_IN = /** @type {Record<string, { name: string, run: string }>} */ ({
  claude: { name: 'Claude', run: 'claude auth login' },
  codex: { name: 'Codex', run: 'codex login' },
  antigravity: { name: 'Antigravity', run: 'agy login' },
});

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  // What a built window may also carry. (A font file is served, but the content policy still has no rule that lets one load.)
  '.png': 'image/png', '.webp': 'image/webp', '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2',
};
const MEDIA = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.bmp': 'image/bmp',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
};
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' office:; media-src office:; connect-src 'none'; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** @type {BrowserWindow | null} */
let win = null;
/** @type {import('node:child_process').ChildProcess | null} */
let host = null;
let seq = 0;
/** @type {Map<number, { resolve: (v: any) => void, reject: (e: Error) => void }>} */
const pending = new Map();
/** @type {{ state: 'starting' | 'ready' | 'failed' | 'closed', text: string, home: string }} */
let office = { state: 'starting', text: '', home: '' };
let quitting = false;
let starting = false;
/** The Mac is shutting down, restarting or logging out: the app leaves at once and asks nothing. */
let powerOff = false;
/** @type {Tray | null} */
let tray = null;
/** For the menu bar: how many employees are in a turn, and how many things wait for the owner. */
let counts = { working: 0, waiting: 0 };
/** @type {ReturnType<typeof setTimeout> | null} */
let countTimer = null;
const startedAt = Date.now();

app.setName('Magi');
// A test run keeps its own settings and does not get in the way of the real window.
if (SHOTS) app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'magi-shots-')));
else if (DRIVE) app.setPath('userData', path.resolve(DRIVE));
// The owner's own choice of window, unless this run was told which one to open.
if (!process.env.MAGI_WINDOW) pickWindow(readPrefs().window === 'classic' ? 'classic' : 'ui');
protocol.registerSchemesAsPrivileged([{ scheme: 'office', privileges: { standard: true, secure: true, stream: true } }]);

// ------------------------------------------------------------------ the office process

/** @type {Promise<NodeJS.ProcessEnv> | null} */
let envOnce = null;
/**
 * The environment the office and its employees run in. Opened from a terminal, it is already the owner's. The built
 * app, opened from the Finder or at login, has almost none, so it asks the owner's shell for the PATH once.
 */
function officeEnvOnce() {
  envOnce ??= app.isPackaged ? officeEnv(process.env, { builtPath: BUILT?.path }) : Promise.resolve({ ...process.env });
  return envOnce;
}

/** @param {typeof office.state} state */
function setOffice(state, text = '', home = office.home) {
  office = { state, text, home };
  win?.webContents.send('office:event', { type: 'office', ...office });
  if (state !== 'ready') counts = { working: 0, waiting: 0 };
  drawTray();
}

async function startOffice() {
  if (host || starting) return;
  starting = true;
  setOffice('starting');
  /** @type {NodeJS.ProcessEnv} */
  let env;
  try { env = { ...(await officeEnvOnce()), MAGI_HOST: '1' }; } finally { starting = false; }
  if (host || quitting) return;
  delete env.ELECTRON_RUN_AS_NODE;
  // The built app and the folder it was built from are part of the program: the office closes both to employees.
  if (BUNDLE) env.MAGI_SEALED = BUNDLE;
  if (BUILT?.source) env.MAGI_SOURCE = BUILT.source;
  const node = findNode({ named: process.env.MAGI_NODE, built: BUILT?.node, pathList: env.PATH });
  if (!node) { setOffice('failed', 'Node was not found on this machine. The office needs Node 24 or newer.'); return; }
  const child = spawn(node, ['--disable-warning=ExperimentalWarning', HOST], { env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  host = child;
  let said = '';
  child.stdout?.on('data', () => {});
  child.stderr?.on('data', (d) => { said = (said + d).slice(-3000); });
  child.on('message', (/** @type {any} */ m) => {
    if (!m || typeof m !== 'object') return;
    if (m.ready) { setOffice('ready', '', String(m.home ?? '')); recount(); }
    else if (m.fatal) setOffice('failed', String(m.fatal));
    else if (m.ev) { win?.webContents.send('office:event', m.ev); if (m.ev.type !== 'live') recount(); }
    else if (typeof m.id === 'number') {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.ok) p.resolve(m.result); else p.reject(new Error(String(m.error ?? 'The office refused.')));
    }
  });
  child.on('error', (err) => setOffice('failed', `The office could not start: ${err.message}`));
  child.on('exit', (code) => {
    if (host === child) host = null;
    for (const p of pending.values()) p.reject(new Error('The office closed.'));
    pending.clear();
    if (office.state !== 'failed' && !quitting) setOffice(office.state === 'starting' ? 'failed' : 'closed', said.trim() || `The office stopped (code ${code}).`);
  });
}

/** @param {string} method @param {unknown[]} [args] @returns {Promise<any>} */
function ask(method, args = []) {
  return new Promise((resolve, reject) => {
    const child = host;
    if (!child || !child.connected || office.state !== 'ready') { reject(new Error('The office is not running.')); return; }
    const id = ++seq;
    pending.set(id, { resolve, reject });
    child.send({ id, method, args }, (err) => { if (err) { pending.delete(id); reject(new Error('The office is not running.')); } });
  });
}

function closeOffice() {
  return new Promise((resolve) => {
    const child = host;
    if (!child) { resolve(true); return; }
    const kill = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, 4000);
    child.once('exit', () => { clearTimeout(kill); resolve(true); });
    try { child.send({ id: ++seq, method: 'close', args: [] }); } catch { try { child.kill(); } catch { /* gone */ } }
  });
}

// ------------------------------------------------------------------ what the page may ask for

/** Only our own page, in our own window, is answered. @param {Electron.IpcMainInvokeEvent} e */
function fromOurPage(e) {
  return !!win && e.sender === win.webContents && (e.senderFrame?.url ?? '').startsWith(ORIGIN + '/');
}

/** @param {() => Promise<unknown> | unknown} fn */
async function answer(fn) {
  try { return { ok: true, result: await fn() }; }
  catch (err) { return { ok: false, error: err instanceof Error ? err.message : String(err) }; }
}

ipcMain.handle('office:call', (e, method, args) => answer(() => {
  if (!fromOurPage(e)) throw new Error('Not allowed.');
  if (typeof method !== 'string' || !PAGE_MAY.has(method)) throw new Error('The window may not ask for that.');
  return ask(method, Array.isArray(args) ? args : []);
}));

/** A list of names as a sentence reads it: "A", "A and B", "A, B and C". @param {string[]} list */
const names = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);

/** @type {Record<string, (...args: any[]) => unknown>} */
const DESK = {
  state: () => office,
  restart: () => { startOffice(); return true; },
  pickFiles: async () => {
    if (!win) return [];
    const r = await dialog.showOpenDialog(win, { title: 'Attach files', properties: ['openFile', 'multiSelections'] });
    return r.canceled ? [] : r.filePaths.slice(0, 20);
  },
  copy: (text) => { clipboard.writeText(String(text ?? '').slice(0, 2_000_000)); return true; },
  copyItem: async (id) => {
    const it = await ask('itemRef', [String(id)]);
    clipboard.writeText(it.text ?? it.ref);
    return true;
  },
  revealItem: async (id) => {
    const it = await ask('itemRef', [String(id)]);
    if (!it.isFile || !it.present) throw new Error('That file is not on disk any more.');
    shell.showItemInFolder(it.ref);
    return true;
  },
  openItem: async (id) => {
    const it = await ask('itemRef', [String(id)]);
    if (it.link) { await shell.openExternal(it.ref); return true; }
    if (!it.isFile || !it.present) throw new Error('That file is not on disk any more.');
    // Opening hands the file to whatever app owns its type. That is only done for kinds that cannot run as a program.
    if (!it.openable) throw new Error('This kind of file is not opened from here. Use "Show in folder" and open it yourself.');
    // What is opened is a read-only copy in the window's own folder, never the name in the employee's folder: that
    // name could be pointed at something else between the check and the opening.
    const trouble = await shell.openPath(await privateCopy(opened(), String(id), sameFile(it)));
    if (trouble) throw new Error(trouble);
    return true;
  },
  // A chat, written to one file the owner names, to keep or to carry to another machine.
  packChat: async (id, suggested) => {
    if (!win) return null;
    const name = String(suggested ?? 'chat').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 60) || 'chat';
    const r = await dialog.showSaveDialog(win, { title: 'Pack this chat', defaultPath: `${name}.magi`, filters: [{ name: 'Magi chat', extensions: ['magi'] }] });
    if (r.canceled || !r.filePath) return null;
    // The dialog has already asked about replacing a file of that name; the office itself never writes over one.
    try { fs.rmSync(r.filePath, { force: true }); } catch { /* the office says so if it is still there */ }
    const done = await ask('packTo', [String(id), r.filePath]);
    shell.showItemInFolder(done.file);
    return { name: path.basename(done.file), bytes: done.bytes, turns: done.turns, record: done.record, lost: done.lost === true };
  },
  // A packed chat, picked by the owner, joins a project as a new employee. The owner sees what is in it first.
  unpackChat: async (projectId) => {
    if (!win) return null;
    const r = await dialog.showOpenDialog(win, { title: 'Bring in a packed chat', properties: ['openFile'], filters: [{ name: 'Magi chat', extensions: ['magi', 'aochat'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    const info = await ask('packInfo', [r.filePaths[0]]);
    const when = new Date(Number(info.packedAt) || 0).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    // The folder is a claim the file makes, so it is the owner's to accept, and off unless ticked. It is shown as the
    // disk resolves it, and that same path goes back with the yes: the office refuses if the two ever differ.
    const keep = typeof info.folder === 'string' && info.folder.length > 0;
    const codex = info.employee.vendor === 'codex';
    const sure = await dialog.showMessageBox(win, {
      type: 'question', buttons: ['Bring in', 'Cancel'], defaultId: 1, cancelId: 1,
      message: `Bring in ${info.employee.name} (${info.employee.title})?`,
      detail: `Packed ${when} from the project "${info.project}". ${info.turns} ${info.turns === 1 ? 'turn' : 'turns'}${info.record ? ', with the conversation it remembers' : ', with no conversation record'}.\n\n`
        + 'Only bring in a file you packed yourself or trust: it holds what this employee remembers and was told.\n\n'
        + (codex ? 'They join read-only, whatever your other employees do: Codex cannot ask before a step, so they can read but change nothing.'
          : 'They join asking before commands, whatever your other employees do.')
        + ' Change that in the chat\'s message box once you are happy with it.'
        + (keep ? '' : '\n\nThey work in the project\'s own folder.'),
      ...(keep ? { checkboxLabel: `Work in the folder the file names: ${info.folder}`, checkboxChecked: false } : {}),
    });
    if (sure.response !== 0) return null;
    return ask('unpackFrom', [r.filePaths[0], String(projectId), keep && sure.checkboxChecked === true ? info.folder : null]);
  },
  pickFolder: async () => {
    if (!win) return null;
    const r = await dialog.showOpenDialog(win, { title: 'Choose the project\'s folder', properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0] ?? null;
  },
  // The vault: a folder of notes that projects may read beside their own. It widens what employees read, so the
  // page passes nothing: the folder comes from the system dialog, and the owner says yes to the real path here.
  chooseVault: async () => {
    if (!win) return null;
    const r = await dialog.showOpenDialog(win, { title: 'Choose the vault', message: 'Choose the folder of notes your projects may read', buttonLabel: 'Choose', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const plan = await ask('vaultPlan', [r.filePaths[0]]);
    const sure = await dialog.showMessageBox(win, {
      type: 'question', buttons: ['Share This Folder', 'Cancel'], defaultId: 1, cancelId: 1,
      message: `Let your employees read "${path.basename(plan.folder)}"?`,
      detail: `${plan.folder}\n\nEveryone in ${names(plan.projects)} will be able to read everything in this folder, from their next turn.`
        + ' So will anyone you hire or restore into them later, with the rights they have then.'
        + (plan.later.length ? `\n\n${names(plan.later)} concluded while sharing the old folder. Reopened, ${plan.later.length === 1 ? 'it reads' : 'they read'} neither folder until you share one again from a terminal.` : '')
        + (plan.overlap.length ? `\n\n${names(plan.overlap)} ${plan.overlap.length === 1 ? 'keeps its' : 'keep their'} own work in a folder that overlaps this one. Where the two overlap, only employees with the vault right will be able to change files with their file tools.` : '')
        + (plan.writers.length ? `\n\n${names(plan.writers)} may also change files there (the vault right).` : '')
        // Said as it is: a bypassed employee's commands are not held back by anything the office sets.
        + (plan.free.length ? `\n\n${names(plan.free)} ${plan.free.length === 1 ? 'works' : 'work'} with permissions bypassed: nothing stops a command of theirs from changing or deleting files there.` : '')
        + (!plan.writers.length && !plan.free.length ? '\n\nNobody may change files there until you give an employee the vault right or bypassed permissions.' : '')
        + (plan.was.length ? `\n\nIt takes the place of ${plan.was.join(', ')}.` : ''),
    });
    if (sure.response !== 0) return null;
    return ask('vaultSet', [plan.folder]);
  },
  dropVault: async () => {
    if (!win) return null;
    const plan = await ask('vaultPlan', [null]);
    const sure = await dialog.showMessageBox(win, {
      type: 'question', buttons: ['Stop Sharing', 'Cancel'], defaultId: 1, cancelId: 1,
      message: 'Stop sharing the vault?',
      detail: `${plan.was.join('\n')}\n\n${names([...plan.projects, ...plan.later])} will no longer read it, from their next turn. Nothing in the folder is changed.`
        + '\n\nAn employee with permissions bypassed can still reach any folder on this Mac through a command: this takes the folder off what they are given and told about.',
    });
    if (sure.response !== 0) return null;
    return ask('vaultSet', [null]);
  },
  // A project's category. Where it sits can decide which notes folder its employees read, so the page names the
  // project and the category and nothing else, and when what is read would change the owner is asked here first.
  moveProject: async (projectId, categoryId) => {
    if (!win) return null;
    const to = categoryId === null || categoryId === undefined ? null : String(categoryId);
    const plan = await ask('movePlan', [String(projectId), to]);
    if (plan.gains.length || plan.loses.length) {
      if (DRIVE) throw new Error('Not in a driven test run: this opens a system dialog, the Finder or Terminal, and nobody is there to answer it.');
      const sure = await dialog.showMessageBox(win, {
        type: 'question', buttons: ['Move', 'Cancel'], defaultId: 1, cancelId: 1,
        message: plan.to ? `Move "${plan.project}" to ${plan.to}?` : `Take "${plan.project}" out of ${plan.from}?`,
        detail: 'This changes which notes its employees read, from their next turn.'
          + (plan.gains.length ? `\n\nThey will read everything in:\n${plan.gains.join('\n')}\nSo will anyone you hire or restore into the project later, with the rights they have then.` : '')
          + (plan.loses.length ? `\n\nThey will no longer be given:\n${plan.loses.join('\n')}` : '')
          + (plan.writers.length ? `\n\n${names(plan.writers)} may also change files in what they are given (the vault right).` : '')
          + (plan.free.length ? `\n\n${names(plan.free)} ${plan.free.length === 1 ? 'works' : 'work'} with permissions bypassed: nothing stops a command of theirs from changing or deleting files there.` : '')
          + (plan.loses.length ? '\n\nAn employee with permissions bypassed can still reach any folder on this Mac through a command: a folder taken away is only left off what they are given and told about.' : ''),
      });
      if (sure.response !== 0) return null;
    }
    return ask('moveSet', [String(projectId), to, plan.check]);
  },
  removeCategory: async (categoryId) => {
    if (!win) return null;
    const plan = await ask('categoryRemovePlan', [String(categoryId)]);
    const all = [...plan.projects, ...plan.later];
    const sure = await dialog.showMessageBox(win, {
      type: 'question', buttons: ['Remove', 'Cancel'], defaultId: 1, cancelId: 1,
      message: `Remove the category "${plan.name}"?`,
      detail: (all.length ? `${names(all)} ${all.length === 1 ? 'stays, and sits' : 'stay, and sit'} in no category.` : 'No project is in it.')
        + ' Nobody is let go and no chat is lost. Its persona is no longer part of what their employees are told.'
        + (plan.gains.length ? `\n\nFrom their next turn their employees will read everything in:\n${plan.gains.join('\n')}` : '')
        + (plan.loses.length ? `\n\nThey will no longer be given:\n${plan.loses.join('\n')}` : '')
        + (plan.stays.length ? `\n\n${names(plan.stays)} ${plan.stays.length === 1 ? 'keeps its' : 'keep their'} own work in a folder that overlaps the category's notes, and ${plan.stays.length === 1 ? 'goes' : 'go'} on working there.` : '')
        + (plan.later.length ? `\n\n${names(plan.later)} concluded. Reopened, ${plan.later.length === 1 ? 'it reads' : 'they read'} no notes folder of this category, and no folder that overlaps one.` : '')
        + (plan.writers.length ? `\n\n${names(plan.writers)} may also change files in what they are given (the vault right).` : '')
        + (plan.free.length ? `\n\n${names(plan.free)} ${plan.free.length === 1 ? 'works' : 'work'} with permissions bypassed: nothing stops a command of theirs from changing or deleting files there.` : ''),
    });
    if (sure.response !== 0) return null;
    return ask('categoryRemove', [String(categoryId), plan.check]);
  },
  // A category's own folder of notes, read by its projects in the vault's place. As with the vault, the page passes
  // no path: the folder comes from the system dialog, and the owner says yes to the real path here.
  chooseCategoryVault: async (categoryId) => {
    if (!win) return null;
    const r = await dialog.showOpenDialog(win, { title: 'Choose the notes folder', message: 'Choose the folder of notes this category\'s projects read', buttonLabel: 'Choose', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const plan = await ask('categoryVaultPlan', [String(categoryId), r.filePaths[0]]);
    const sure = await dialog.showMessageBox(win, {
      type: 'question', buttons: ['Use This Folder', 'Cancel'], defaultId: 1, cancelId: 1,
      message: `Give ${plan.category} the notes folder "${path.basename(plan.folder)}"?`,
      detail: `${plan.folder}\n\n`
        + (plan.projects.length ? `Everyone in ${names(plan.projects)} will be able to read everything in this folder, from their next turn. So will anyone you hire or restore into them later, with the rights they have then.`
          : `No project in ${plan.category} reads a notes folder yet. Those you make there or move there will read this one.`)
        + (plan.was.length && plan.projects.length ? `\n\nIt takes the place of ${plan.was.join(', ')} for them.` : '')
        + (plan.sheds.length ? `\n\n${plan.category}'s projects, open or concluded, also stop sharing what overlaps the old notes folder:\n${plan.sheds.join('\n')}` : '')
        + (plan.stays.length ? `\n\n${names(plan.stays)} ${plan.stays.length === 1 ? 'keeps its' : 'keep their'} own work in a folder that overlaps the old notes folder, and ${plan.stays.length === 1 ? 'goes' : 'go'} on working there.` : '')
        + `\n\nNo project outside ${plan.category} is given this folder, a folder inside it or one that holds it, or told about it. That is not a lock: an employee with permissions bypassed can reach any folder on this Mac through a command.`
        + (plan.strips.length ? `\n\n${names(plan.strips)} concluded outside ${plan.category} and shared a folder that overlaps this one. ${plan.strips.length === 1 ? 'It stops' : 'They stop'} sharing that folder: reopened, ${plan.strips.length === 1 ? 'it does' : 'they do'} not read these notes.` : '')
        + (plan.later.length ? `\n\n${names(plan.later)} concluded. Reopened, ${plan.later.length === 1 ? 'it reads' : 'they read'} neither the old folder nor this one until you share one again from a terminal.` : '')
        + (plan.overlap.length ? `\n\n${names(plan.overlap)} ${plan.overlap.length === 1 ? 'keeps its' : 'keep their'} own work in a folder that overlaps this one. Where the two overlap, only employees with the vault right will be able to change files with their file tools.` : '')
        + (plan.writers.length ? `\n\n${names(plan.writers)} may also change files there (the vault right).` : '')
        + (plan.free.length ? `\n\n${names(plan.free)} ${plan.free.length === 1 ? 'works' : 'work'} with permissions bypassed: nothing stops a command of theirs from changing or deleting files there.` : '')
        + (plan.projects.length && !plan.writers.length && !plan.free.length ? '\n\nNobody may change files there until you give an employee the vault right or bypassed permissions.' : ''),
    });
    if (sure.response !== 0) return null;
    return ask('categoryVaultSet', [String(categoryId), plan.folder, plan.check]);
  },
  dropCategoryVault: async (categoryId) => {
    if (!win) return null;
    const plan = await ask('categoryVaultPlan', [String(categoryId), null]);
    const sure = await dialog.showMessageBox(win, {
      type: 'question', buttons: ['Stop Using It', 'Cancel'], defaultId: 1, cancelId: 1,
      message: `Take the notes folder off ${plan.category}?`,
      detail: `${plan.was.join('\n')}\n\n`
        + (plan.projects.length ? `${names(plan.projects)} will no longer be given it, from their next turn.` : `No project in ${plan.category} reads it now.`)
        + (plan.projects.length && plan.next.length ? ` Their employees will read the office vault in its place:\n${plan.next.join('\n')}` : '')
        + ' Nothing in the folder is changed.'
        + (plan.sheds.length ? `\n\n${plan.category}'s projects, open or concluded, also stop sharing what overlaps it:\n${plan.sheds.join('\n')}` : '')
        + (plan.stays.length ? `\n\n${names(plan.stays)} ${plan.stays.length === 1 ? 'keeps its' : 'keep their'} own work in a folder that overlaps it, and ${plan.stays.length === 1 ? 'goes' : 'go'} on working there.` : '')
        + (plan.next.length && plan.writers.length ? `\n\n${names(plan.writers)} may also change files in the office vault (the vault right).` : '')
        + (plan.next.length && plan.free.length ? `\n\n${names(plan.free)} ${plan.free.length === 1 ? 'works' : 'work'} with permissions bypassed: nothing stops a command of theirs from changing or deleting files there.` : '')
        + '\n\nAn employee with permissions bypassed can still reach any folder on this Mac through a command: this takes the folder off what they are given and told about.',
    });
    if (sure.response !== 0) return null;
    return ask('categoryVaultSet', [String(categoryId), null, plan.check]);
  },
  // Sign in to one of the programs: a terminal opens and the program's own sign-in runs there. The app sees none of it.
  connect: async (key) => {
    const to = Object.hasOwn(SIGN_IN, String(key)) ? SIGN_IN[String(key)] : null;
    if (!to) throw new Error('There is no such program to sign in to.');
    const env = await officeEnvOnce();
    const dir = path.join(app.getPath('userData'), 'sign-in');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `Sign in to ${to.name}.command`);
    const word = (/** @type {string} */ s) => `'${s.replace(/'/g, `'\\''`)}'`;
    fs.writeFileSync(file, ['#!/bin/sh', '# Made by Magi. Runs the program\'s own sign-in; the office is told nothing.',
      `export PATH=${word(env.PATH ?? '/usr/local/bin:/usr/bin:/bin')}`, 'echo', `echo "  Signing in to ${to.name}, with its own sign-in. Nothing is passed to Magi."`, 'echo',
      to.run, 'echo', 'echo "  Done. Back in Magi, press Check."', 'echo', ''].join('\n'), { mode: 0o700 });
    fs.chmodSync(file, 0o700);
    const trouble = await shell.openPath(file);
    if (trouble) throw new Error(trouble);
    return true;
  },
  // An employee's chat in a terminal, for Claude with Remote Control. The office writes the file; this only opens it.
  remote: async (id, mode) => {
    const script = await ask('remoteStart', [String(id), mode === 'terminal' ? 'terminal' : 'remote']);
    const trouble = await shell.openPath(String(script));
    if (trouble) { await ask('remoteEnd', [String(id)]).catch(() => {}); throw new Error(`The terminal could not be opened: ${trouble}`); }
    return true;
  },
  loginItem: () => {
    if (!CAN_LOGIN) return { can: false, on: false };
    let on = false;
    try { on = login.status(os.homedir(), process.execPath) === 'on'; } catch { /* shown as off */ }
    return { can: true, on };
  },
  setLoginItem: (on) => {
    if (!CAN_LOGIN) throw new Error('Starting with the Mac is offered by the installed app only.');
    if (on === true) login.enable(os.homedir(), process.execPath); else login.disable(os.homedir());
    menu();
    drawTray();
    return true;
  },
  about: () => ({ pages: PAGES_VERSION, version: ownVersion(), built: !!BUNDLE, source: BUILT?.source ?? '', commit: BUILT?.commit ?? '', home: office.home }),
  openHome: async () => {
    if (!office.home) throw new Error('The office is not running.');
    const trouble = await shell.openPath(office.home);
    if (trouble) throw new Error(trouble);
    return true;
  },
  // A project's folder, shown in the Finder. Shown, never opened: a folder can be an app, and opening one would start it.
  openFolder: async (projectId) => {
    const folder = String(await ask('projectFolder', [String(projectId)]));
    if (!fs.existsSync(folder)) throw new Error('That folder is not on disk any more.');
    shell.showItemInFolder(folder);
    return true;
  },
};

/** The window's own folder for copies of files being opened. No employee works in it or may write to it. */
const opened = () => path.join(app.getPath('userData'), 'opened');

/**
 * The file an item really leads to, checked again at the moment of use. The office decided what may be done with it
 * from this exact place; if the name now leads anywhere else (a link swapped in since), it is not touched.
 * @param {{ file?: string | null }} it
 */
function sameFile(it) {
  let now = '';
  try { now = it.file ? fs.realpathSync.native(it.file) : ''; } catch { /* gone */ }
  if (!it.file || now !== it.file) throw new Error(MOVED);
  return it.file;
}

ipcMain.handle('office:desk', (e, action, args) => answer(() => {
  if (!fromOurPage(e)) throw new Error('Not allowed.');
  const fn = typeof action === 'string' && Object.hasOwn(DESK, action) ? DESK[action] : null;
  if (!fn) throw new Error('The window may not ask for that.');
  if (DRIVE && NEEDS_A_PERSON.has(action)) throw new Error('Not in a driven test run: this opens a system dialog, the Finder or Terminal, and nobody is there to answer it.');
  return fn(...(Array.isArray(args) ? args : []));
}));

// ------------------------------------------------------------------ the page itself, and what employees have shown

/** @param {Request} request */
async function servePage(request) {
  const gone = () => new Response('Not here.', { status: 404 });
  const url = new URL(request.url);
  if (url.host === 'app') {
    const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const file = path.join(PAGES, path.normalize(rel));
    const type = MIME[/** @type {keyof typeof MIME} */ (path.extname(file))];
    if (!file.startsWith(PAGES + path.sep) || !type) return gone();
    try {
      const body = await fs.promises.readFile(file);
      return new Response(new Uint8Array(body), { headers: { 'content-type': type, 'content-security-policy': CSP, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
    } catch { return gone(); }
  }
  if (url.host === 'item') {
    // A picture or clip an employee has shown, by the item's id. Only those two kinds are ever served.
    const it = await ask('itemRef', [url.pathname.slice(1)]).catch(() => null);
    if (!it || !it.media) return gone();
    try { return await serveMedia(sameFile(it), request); } catch { return gone(); }
  }
  return gone();
}

/**
 * The bytes of one picture or clip, read here and handed to the page. The page itself never gets to name a file,
 * and nothing in the window loads file: addresses. The file is opened once, as a plain file and not through a link,
 * and read from that; a clip is sent in the pieces the player asks for.
 * @param {string} file @param {Request} request
 */
async function serveMedia(file, request) {
  const gone = () => new Response('Not here.', { status: 404 });
  const type = MEDIA[/** @type {keyof typeof MEDIA} */ (path.extname(file).toLowerCase())];
  const plain = type ? await openPlain(file) : null;
  if (!plain) return gone();
  const { fh, st } = plain;
  try {
    let start = 0, end = st.size - 1, status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '');
    if (range && (range[1] || range[2])) {
      if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(end, Number(range[2])); }
      else start = Math.max(0, st.size - Number(range[2]));
      if (start > end) { await fh.close(); return new Response('', { status: 416, headers: { 'content-range': `bytes */${st.size}` } }); }
      status = 206;
    }
    /** @type {Record<string, string>} */
    const headers = { 'content-type': type, 'content-length': String(Math.max(0, end - start + 1)), 'accept-ranges': 'bytes', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
    if (status === 206) headers['content-range'] = `bytes ${start}-${end}/${st.size}`;
    if (st.size === 0) { await fh.close(); return new Response(null, { status, headers }); }
    // The stream closes the file when it ends or is dropped.
    return new Response(/** @type {any} */ (Readable.toWeb(fh.createReadStream({ start, end }))), { status, headers });
  } catch (err) {
    await fh.close().catch(() => {});
    throw err;
  }
}

// ------------------------------------------------------------------ the window

function openWindow() {
  win = new BrowserWindow({
    // A driven run gets a window whose picture an agent can read at full size: one pixel of it is one x,y to click.
    width: DRIVE ? 1440 : 1600, height: DRIVE ? 900 : 1000, minWidth: 1080, minHeight: 680, show: false, title: 'Magi', backgroundColor: '#111111',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    // The window's own top row is 44 high: the three buttons sit in the middle of it.
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 16, y: 15 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true,
      devTools: !app.isPackaged || !!DRIVE, backgroundThrottling: !SHOTS && !DRIVE,
    },
  });
  const w = win;
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-attach-webview', (e) => e.preventDefault());
  if (!SHOTS) w.once('ready-to-show', () => (DRIVE ? w.showInactive() : w.show()));
  w.on('close', (e) => {
    if (quitting || SHOTS) return;
    // Closing the window does not stop the office: employees finish their turns, and the menu bar icon opens the
    // window again. Stopping the office is Quit.
    e.preventDefault();
    tellOnce(w);
    const hide = () => { w.hide(); if (MAC) app.dock?.hide(); };
    if (w.isFullScreen()) { w.once('leave-full-screen', hide); w.setFullScreen(false); } else hide();
  });
  w.on('closed', () => { win = null; });
  if (DRIVE) {
    // Whoever drives has no eyes on the console: what the page says, and every error in it, goes to a file of the run.
    // The page is also told it has the keyboard: the window opens behind the owner's own work, and a yes to a request
    // is otherwise offered only to someone looking at it.
    const said = path.join(path.resolve(DRIVE), 'console.log');
    w.webContents.on('console-message', (/** @type {any} */ e, /** @type {any[]} */ ...old) => {
      // Newer Electron hands over one object; older ones, the parts one by one.
      const [level, message, lineNo, source] = typeof e?.message === 'string' ? [e.level, e.message, e.lineNumber, e.sourceId] : old;
      const word = typeof level === 'number' ? ['log', 'info', 'warning', 'error'][level] ?? String(level) : String(level);
      try { fs.appendFileSync(said, `${new Date().toISOString()} ${word === 'error' ? 'ERROR' : word} ${message} (${path.basename(String(source))}:${lineNo})\n`); } catch { /* the run's folder is gone */ }
    });
    w.webContents.on('did-finish-load', () => { w.webContents.executeJavaScript('document.hasFocus = () => true; 0', true).catch(() => {}); });
  }
  w.loadURL(ORIGIN + '/index.html');
  if (SHOTS) w.webContents.once('did-finish-load', () => { takeShots(w).catch((err) => { console.error(err); }).finally(() => app.quit()); });
}

/** The window, in front. Made if it is not there: the app can run for days without one. */
function showWindow() {
  if (MAC) app.dock?.show().catch(() => {});
  if (!win) { openWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// A function, not a constant: it is asked for while this file is still being read (the choice of window, above).
function prefsFile() { return path.join(app.getPath('userData'), 'prefs.json'); }
/** What the app itself remembers between runs (not the office's data). @returns {Record<string, unknown>} */
function readPrefs() {
  try { const p = JSON.parse(fs.readFileSync(prefsFile(), 'utf8')); if (p && typeof p === 'object' && !Array.isArray(p)) return p; } catch { /* first time */ }
  return {};
}
/** @param {Record<string, unknown>} patch */
function writePrefs(patch) {
  try { fs.writeFileSync(prefsFile(), JSON.stringify({ ...readPrefs(), ...patch })); return true; } catch { return false; }
}

/** Said once, the first time the window is closed: the office did not stop. @param {BrowserWindow} w */
function tellOnce(w) {
  const prefs = readPrefs();
  if (prefs.toldBackground || DRIVE) return;
  dialog.showMessageBoxSync(w, {
    type: 'info', buttons: ['OK'], message: 'Magi keeps running',
    detail: 'The office stays open in the menu bar, so employees can finish what they are doing. Click its icon there to open this window again.\n\nTo stop the office, choose Quit Magi from that icon, or press Command-Q.',
  });
  writePrefs({ toldBackground: true });   // if that fails, it is said again next time
}

// ------------------------------------------------------------------ the menu bar icon, and starting with the Mac

/** Ask the office for its two numbers a little after something changed, not on every event. */
function recount() {
  if (SHOTS || countTimer) return;
  countTimer = setTimeout(() => {
    countTimer = null;
    ask('status').then((s) => ({ working: Number(s?.totals?.working) || 0, waiting: Number(s?.totals?.waiting) || 0 }), () => null).then((c) => {
      if (!c || (c.working === counts.working && c.waiting === counts.waiting)) return;
      counts = c;
      drawTray();
    });
  }, 700);
}

/** Only numbers and fixed words go in this menu: nothing an employee wrote. */
function drawTray() {
  if (!tray) return;
  const parts = [counts.working ? `${counts.working} working` : '', counts.waiting ? `${counts.waiting} waiting for you` : ''].filter(Boolean);
  const line = office.state === 'ready' ? (parts.join(', ') || 'Nobody is working')
    : office.state === 'starting' ? 'The office is starting' : 'The office is not running';
  /** @type {Electron.MenuItemConstructorOptions[]} */
  const items = [{ label: 'Open Magi', click: () => showWindow() }, { type: 'separator' }, { label: line, enabled: false }];
  if (CAN_LOGIN) items.push({ type: 'separator' }, loginItem());
  items.push({ type: 'separator' }, { label: 'Quit Magi', click: () => app.quit() });
  tray.setContextMenu(Menu.buildFromTemplate(items));
  tray.setToolTip(`Magi: ${line}`);
  if (MAC) tray.setTitle(counts.waiting > 0 ? ` ${counts.waiting}` : '');
}

function makeTray() {
  if (SHOTS || tray) return;
  const picture = nativeImage.createFromPath(path.join(__dirname, 'icon', 'trayTemplate.png'));
  picture.setTemplateImage(true);
  tray = new Tray(picture);
  drawTray();
}

/** @returns {Electron.MenuItemConstructorOptions} */
function loginItem() {
  let on = false;
  try { on = login.status(os.homedir(), process.execPath) === 'on'; } catch { /* shown as off */ }
  return {
    label: 'Start at Login', type: 'checkbox', checked: on,
    click: (item) => {
      try { if (item.checked) login.enable(os.homedir(), process.execPath); else login.disable(os.homedir()); }
      catch (err) { dialog.showErrorBox('Start at Login', err instanceof Error ? err.message : String(err)); }
      menu();
      drawTray();
    },
  };
}

function menu() {
  const tell = (/** @type {string} */ what) => () => win?.webContents.send('office:event', { type: 'menu', what });
  /** @type {Electron.MenuItemConstructorOptions[]} */
  const appMenu = [{ role: 'about' }, { type: 'separator' }, { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => { showWindow(); tell('settings')(); } }, { type: 'separator' },
    ...(CAN_LOGIN ? [loginItem(), /** @type {Electron.MenuItemConstructorOptions} */ ({ type: 'separator' })] : []),
    { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }];
  /** @type {Electron.MenuItemConstructorOptions[]} */
  const template = [
    ...(MAC ? [/** @type {Electron.MenuItemConstructorOptions} */ ({ label: app.name, submenu: appMenu })] : []),
    { label: 'File', submenu: [{ label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: tell('close-tab') }, { role: 'close', accelerator: 'Shift+CmdOrCtrl+W' }, { type: 'separator' }, { role: 'quit' }] },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { label: 'Team Graph', accelerator: 'CmdOrCtrl+G', click: tell('graph') },
      { label: 'Waiting for You', accelerator: 'CmdOrCtrl+I', click: tell('inbox') },
      { label: 'Archive', click: tell('archive') },
      ...(MAC ? [] : [/** @type {Electron.MenuItemConstructorOptions} */ ({ label: 'Settings', accelerator: 'CmdOrCtrl+,', click: tell('settings') })]),
      { type: 'separator' },
      { label: 'Show or Hide the Team Panel', accelerator: 'CmdOrCtrl+B', click: tell('toggle-left') },
      { label: 'Show or Hide the Side Panel', accelerator: 'Alt+CmdOrCtrl+B', click: tell('toggle-dock') },
      // The first window, kept as a way back while the new one is young. Only the pages change: the office runs on.
      ...(HAS_UI ? [/** @type {Electron.MenuItemConstructorOptions} */ ({ type: 'separator' }), /** @type {Electron.MenuItemConstructorOptions} */ ({
        label: 'Use the Classic Window', type: 'checkbox', checked: WINDOW === 'classic',
        click: (item) => { pickWindow(item.checked ? 'classic' : 'ui'); writePrefs({ window: WINDOW }); menu(); win?.loadURL(ORIGIN + '/index.html'); },
      })] : []),
      { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' },
      ...(app.isPackaged ? [] : [/** @type {Electron.MenuItemConstructorOptions} */ ({ type: 'separator' }), /** @type {Electron.MenuItemConstructorOptions} */ ({ role: 'reload' }), /** @type {Electron.MenuItemConstructorOptions} */ ({ role: 'toggleDevTools' })]),
    ] },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/**
 * A test run: drive the page through a list of steps and save pictures of it. Used to check the window against the
 * design without a person clicking through it. MAGI_SHOTS is the folder; plan.json in it lists the steps.
 * @param {BrowserWindow} w
 */
async function takeShots(w) {
  const wait = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
  /** @type {Array<{ js?: string, wait?: number, shot?: string, size?: [number, number] }>} */
  const plan = JSON.parse(fs.readFileSync(path.join(SHOTS, 'plan.json'), 'utf8'));
  for (let i = 0; i < 100 && office.state === 'starting'; i++) await wait(100);
  const out = [];
  for (const step of plan) {
    if (step.size) w.setContentSize(step.size[0], step.size[1]);
    if (step.js) out.push(await w.webContents.executeJavaScript(step.js, true).catch((err) => `ERROR ${err}`));
    await wait(step.wait ?? 300);
    if (step.shot) fs.writeFileSync(path.join(SHOTS, `${step.shot}.png`), (await w.webContents.capturePage()).toPNG());
  }
  fs.writeFileSync(path.join(SHOTS, 'out.json'), JSON.stringify(out, null, 1));
}

/** Quit was asked for. Yes, unless employees are in a turn and the owner would rather let them finish. */
function sureToQuit() {
  if (counts.working < 1 || powerOff || SHOTS || DRIVE) return true;
  /** @type {Electron.MessageBoxSyncOptions} */
  const box = {
    type: 'warning', buttons: ['Keep working', 'Quit'], defaultId: 0, cancelId: 0,
    message: counts.working === 1 ? 'One employee is in the middle of a turn.' : `${counts.working} employees are in the middle of a turn.`,
    detail: 'Quitting cuts those turns. Their mail goes back in the queue, and nothing is lost.\n\nTo let them finish, keep the office running: closing the window does not stop it.',
  };
  return (win && win.isVisible() ? dialog.showMessageBoxSync(win, box) : dialog.showMessageBoxSync(box)) === 1;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Started with the Mac: no Dock icon and no window until the owner asks for one.
  if (QUIET && MAC) app.dock?.hide();
  // Opened again while it runs (from the Finder, the Dock, or a second copy): that means "show me the window".
  app.on('second-instance', (_e, argv) => { if (!argv.includes(login.BACKGROUND)) showWindow(); });
  app.on('activate', () => { if (!QUIET || Date.now() - startedAt > 3000) showWindow(); });
  app.whenReady().then(() => {
    protocol.handle('office', servePage);
    // The page has no business with the camera, the network, or anything else a web page can ask for.
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
    session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
      cb({ cancel: !/^(office|devtools|chrome-devtools|blob|data):/.test(details.url) });
    });
    // Copies made for opening belong to one run of the window.
    fs.rmSync(opened(), { recursive: true, force: true });
    powerMonitor.on('shutdown', () => { powerOff = true; });
    menu();
    makeTray();
    startOffice();
    if (QUIET && !SHOTS) { if (MAC) app.dock?.hide(); } else openWindow();
  });
  // No window is the normal state of an office that runs in the background.
  app.on('window-all-closed', () => { if (SHOTS) app.quit(); });
  app.on('before-quit', (e) => {
    if (quitting) return;
    if (powerOff) {
      // The Mac is going down. Holding it up would cancel the shutdown; the office closes itself when this app is gone.
      quitting = true;
      try { host?.send({ id: ++seq, method: 'close', args: [] }); } catch { /* it sees the channel close */ }
      return;
    }
    e.preventDefault();
    if (!sureToQuit()) return;
    quitting = true;
    closeOffice().then(() => app.quit());
  });
}
