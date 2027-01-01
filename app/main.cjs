// @ts-check
'use strict';
// The window's main process. It does three things and nothing else:
//   1. shows one window, whose page can reach nothing by itself (no Node, no files, no network);
//   2. starts the office (engine/src/host.ts) with the system's Node and talks to it over a private channel;
//   3. passes a short list of requests from the page to the office, and does the few desktop things the page
//      may ask for (pick files to attach, copy text, open or reveal something an employee has shown).
// The page never hands over a path: it names an item, and the office says where that item is and what may be done with it.
const { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, protocol, session, shell } = require('electron');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { MOVED, openPlain, privateCopy } = require('./files.cjs');

const ROOT = path.resolve(__dirname, '..');
const PAGES = path.join(__dirname, 'renderer');
const HOST = path.join(ROOT, 'engine', 'src', 'host.ts');
const ORIGIN = 'office://app';
const SHOTS = process.env.AGENT_OFFICE_SHOTS || '';

/** Everything the page may ask the office. Anything else is refused here, before it gets there. */
const PAGE_MAY = new Set(['status', 'chat', 'inbox', 'archivePage', 'steps', 'markRead', 'send', 'decide', 'guard', 'verdict',
  'stop', 'pause', 'resume', 'stopAll', 'resumeAll', 'set', 'archive', 'restore', 'selfTest']);

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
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

app.setName('Agent Office');
// A test run keeps its own settings and does not get in the way of the real window.
if (SHOTS) app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'agent-office-shots-')));
protocol.registerSchemesAsPrivileged([{ scheme: 'office', privileges: { standard: true, secure: true, stream: true } }]);

// ------------------------------------------------------------------ the office process

function findNode() {
  const named = process.env.AGENT_OFFICE_NODE;
  if (named && fs.existsSync(named)) return named;
  for (const p of ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node']) if (fs.existsSync(p)) return p;
  try { return execFileSync('/bin/sh', ['-lc', 'command -v node'], { encoding: 'utf8' }).trim() || null; } catch { return null; }
}

/** @param {typeof office.state} state */
function setOffice(state, text = '', home = office.home) {
  office = { state, text, home };
  win?.webContents.send('office:event', { type: 'office', ...office });
}

function startOffice() {
  const node = findNode();
  if (!node) { setOffice('failed', 'Node was not found on this machine. The office needs Node 24 or newer.'); return; }
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env, AGENT_OFFICE_HOST: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  setOffice('starting');
  const child = spawn(node, ['--disable-warning=ExperimentalWarning', HOST], { env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  host = child;
  let said = '';
  child.stdout?.on('data', () => {});
  child.stderr?.on('data', (d) => { said = (said + d).slice(-3000); });
  child.on('message', (/** @type {any} */ m) => {
    if (!m || typeof m !== 'object') return;
    if (m.ready) setOffice('ready', '', String(m.home ?? ''));
    else if (m.fatal) setOffice('failed', String(m.fatal));
    else if (m.ev) win?.webContents.send('office:event', m.ev);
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

/** @type {Record<string, (...args: any[]) => unknown>} */
const DESK = {
  state: () => office,
  restart: () => { if (!host) startOffice(); return true; },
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
    width: 1600, height: 1000, minWidth: 1080, minHeight: 680, show: false, title: 'Agent Office', backgroundColor: '#0a0a09',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true,
      devTools: !app.isPackaged, backgroundThrottling: !SHOTS,
    },
  });
  const w = win;
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-attach-webview', (e) => e.preventDefault());
  if (!SHOTS) w.once('ready-to-show', () => w.show());
  w.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    ask('status').then((s) => Number(s?.totals?.working ?? 0), () => 0).then((busy) => {
      if (busy > 0) {
        const pick = dialog.showMessageBoxSync(w, {
          type: 'warning', buttons: ['Keep working', 'Quit'], defaultId: 0, cancelId: 0,
          message: busy === 1 ? 'One employee is in the middle of a turn.' : `${busy} employees are in the middle of a turn.`,
          detail: 'Quitting cuts those turns. Their mail goes back in the queue, and nothing is lost.',
        });
        if (pick === 0) return;
      }
      app.quit();
    });
  });
  w.on('closed', () => { win = null; });
  w.loadURL(ORIGIN + '/index.html');
  if (SHOTS) w.webContents.once('did-finish-load', () => { takeShots(w).catch((err) => { console.error(err); }).finally(() => app.quit()); });
}

function menu() {
  const tell = (/** @type {string} */ what) => () => win?.webContents.send('office:event', { type: 'menu', what });
  /** @type {Electron.MenuItemConstructorOptions[]} */
  const template = [
    ...(process.platform === 'darwin' ? [/** @type {Electron.MenuItemConstructorOptions} */ ({ role: 'appMenu' })] : []),
    { label: 'File', submenu: [{ label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: tell('close-tab') }, { type: 'separator' }, { role: 'quit' }] },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { label: 'Team Graph', accelerator: 'CmdOrCtrl+G', click: tell('graph') },
      { label: 'Waiting for You', accelerator: 'CmdOrCtrl+I', click: tell('inbox') },
      { label: 'Archive', click: tell('archive') },
      { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' },
      ...(app.isPackaged ? [] : [/** @type {Electron.MenuItemConstructorOptions} */ ({ type: 'separator' }), /** @type {Electron.MenuItemConstructorOptions} */ ({ role: 'reload' }), /** @type {Electron.MenuItemConstructorOptions} */ ({ role: 'toggleDevTools' })]),
    ] },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/**
 * A test run: drive the page through a list of steps and save pictures of it. Used to check the window against the
 * design without a person clicking through it. AGENT_OFFICE_SHOTS is the folder; plan.json in it lists the steps.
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

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    protocol.handle('office', servePage);
    // The page has no business with the camera, the network, or anything else a web page can ask for.
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
    session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
      cb({ cancel: !/^(office|devtools|chrome-devtools|blob|data):/.test(details.url) });
    });
    // Copies made for opening belong to one run of the window.
    fs.rmSync(opened(), { recursive: true, force: true });
    menu();
    startOffice();
    openWindow();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (e) => {
    if (quitting) return;
    e.preventDefault();
    quitting = true;
    closeOffice().then(() => app.quit());
  });
}
