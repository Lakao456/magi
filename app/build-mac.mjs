#!/usr/bin/env node
// Build "Magi.app": a Mac app that opens like any other, with no terminal.
//   npm run build:mac                    build into dist/
//   npm run build:mac -- --install       and put it in ~/Applications, in place of the last build (quit it first)
//   npm run build:mac -- --install --login    and make it start with the Mac
// What it is: the Electron app this folder already runs, copied; this program's own files put inside it (app/,
// engine/, nothing from node_modules); its name, icon and version set; and the whole thing signed for this Mac only
// ("ad hoc": no Apple account, so a built app is not for handing to other people; they build their own from the
// source with this same command). The office itself still runs on this Mac's
// Node, found the way it is found today, and employees still use the owner's own claude and codex.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
/** @type {typeof import('./login.cjs')} */
const login = require('./login.cjs');

const NAME = 'Magi';
const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const has = (/** @type {string} */ flag) => args.includes(flag);
const fail = (/** @type {string} */ why) => { console.error(why); process.exit(1); };
const run = (/** @type {string} */ cmd, /** @type {string[]} */ a) => execFileSync(cmd, a, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });

if (process.platform !== 'darwin') fail('This builds the Mac app, so it runs on a Mac.');
for (const a of args) if (!['--install', '--login', '--keep'].includes(a)) fail(`Unknown option ${a}. Options: --install, --login, --keep.`);
if (has('--login') && !has('--install')) fail('--login goes with --install: a login item has to name a place that stays put.');

const shell = path.join(ROOT, 'node_modules', 'electron', 'dist', 'Electron.app');
if (!fs.existsSync(shell)) {
  // "npm install" brings Electron's package, and the package fetches the app itself the first time it is wanted.
  const fetch = path.join(ROOT, 'node_modules', 'electron', 'install.js');
  if (!fs.existsSync(fetch)) fail('Electron is not here. Run "npm install" in this folder once, then build again.');
  console.log('Fetching Electron, once (about 100 MB, from github.com)...');
  try { execFileSync(process.execPath, [fetch], { stdio: 'inherit', cwd: path.dirname(fetch) }); }
  catch { fail('Electron could not be fetched. Check the network, then run this again, or run it yourself: node node_modules/electron/install.js'); }
  if (!fs.existsSync(shell)) fail('Electron was fetched but its app is not where it should be (node_modules/electron/dist). Delete node_modules, run "npm install", then build again.');
}
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const icon = path.join(ROOT, 'app', 'icon', 'icon.icns');
if (!fs.existsSync(icon)) fail('The icon is missing. Run "npm run icon" once, then build again.');

// The new window is built from its source (app/ui) into plain files, fresh for every build of the app.
const uiBuilder = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
if (!fs.existsSync(uiBuilder)) fail('The window\'s build tool is not here. Run "npm install" in this folder once, then build again.');
try { execFileSync(process.execPath, [uiBuilder, 'build'], { stdio: ['ignore', 'pipe', 'inherit'], cwd: path.join(ROOT, 'app', 'ui') }); }
catch { fail('The new window could not be built (see above). Try it alone with: npm run ui:build'); }
if (!fs.existsSync(path.join(ROOT, 'app', 'ui', 'dist', 'index.html'))) fail('The new window was built but its pages are not in app/ui/dist.');

// ------------------------------------------------------------------ the app, built in dist/

const out = path.join(ROOT, 'dist', `${NAME}.app`);
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.dirname(out), { recursive: true });
run('/usr/bin/ditto', [shell, out]);

const inside = path.join(out, 'Contents');
const plist = (/** @type {string} */ file, /** @type {Record<string, string | null>} */ keys) => {
  for (const [k, v] of Object.entries(keys)) {
    if (v === null) { try { run('/usr/bin/plutil', ['-remove', k, file]); } catch { /* it was not there */ } }
    else run('/usr/bin/plutil', ['-replace', k, '-string', v, file]);
  }
};

// The program itself, and the helper programs Electron starts for the page and the graphics, under the app's own name.
fs.renameSync(path.join(inside, 'MacOS', 'Electron'), path.join(inside, 'MacOS', NAME));
for (const kind of ['', ' (GPU)', ' (Plugin)', ' (Renderer)']) {
  const was = `Electron Helper${kind}`, now = `${NAME} Helper${kind}`;
  const helper = path.join(inside, 'Frameworks', `${now}.app`);
  fs.renameSync(path.join(inside, 'Frameworks', `${was}.app`), helper);
  fs.renameSync(path.join(helper, 'Contents', 'MacOS', was), path.join(helper, 'Contents', 'MacOS', now));
  plist(path.join(helper, 'Contents', 'Info.plist'), { CFBundleName: now, CFBundleDisplayName: now, CFBundleExecutable: now, CFBundleIdentifier: `${login.APP_ID}.helper` });
}
plist(path.join(inside, 'Info.plist'), {
  CFBundleName: NAME, CFBundleDisplayName: NAME, CFBundleExecutable: NAME, CFBundleIdentifier: login.APP_ID,
  CFBundleIconFile: 'icon.icns', CFBundleShortVersionString: pkg.version, CFBundleVersion: pkg.version,
  LSApplicationCategoryType: 'public.app-category.productivity',
  // Nothing in this app uses the camera, the microphone, Bluetooth or the network; it should not be able to ask.
  ElectronAsarIntegrity: null, NSAppTransportSecurity: null, NSAudioCaptureUsageDescription: null, NSBluetoothAlwaysUsageDescription: null,
  NSBluetoothPeripheralUsageDescription: null, NSCameraUsageDescription: null, NSMicrophoneUsageDescription: null,
});

const res = path.join(inside, 'Resources');
fs.rmSync(path.join(res, 'default_app.asar'), { force: true });
fs.rmSync(path.join(res, 'electron.icns'), { force: true });
fs.copyFileSync(icon, path.join(res, 'icon.icns'));

// This program's own files, as plain files (the office's Node reads the engine straight from here).
const payload = path.join(res, 'app');
const copy = (/** @type {string} */ rel) => fs.cpSync(path.join(ROOT, rel), path.join(payload, rel), { recursive: true, errorOnExist: true, verbatimSymlinks: true });
fs.mkdirSync(payload);
for (const rel of ['app/main.cjs', 'app/preload.cjs', 'app/files.cjs', 'app/env.cjs', 'app/login.cjs', 'app/renderer', 'app/ui/dist',
  'app/icon/trayTemplate.png', 'app/icon/trayTemplate@2x.png', 'engine/src', 'engine/office-tool']) {
  fs.mkdirSync(path.dirname(path.join(payload, rel)), { recursive: true });
  copy(rel);
}
fs.writeFileSync(path.join(payload, 'package.json'), JSON.stringify({
  name: pkg.name, productName: NAME, version: pkg.version, private: true, type: pkg.type, main: 'app/main.cjs', engines: pkg.engines,
}, null, 2) + '\n');

/** The Node that is building this, by the name that survives an update (a Homebrew link) when there is one. */
function nodeByName() {
  for (const dir of String(process.env.PATH ?? '').split(path.delimiter)) {
    const named = path.join(dir, 'node');
    try { if (path.isAbsolute(named) && fs.realpathSync(named) === fs.realpathSync(process.execPath)) return named; } catch { /* not there */ }
  }
  return process.execPath;
}
let commit = '';
try { commit = run('/usr/bin/git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD']).trim() + (run('/usr/bin/git', ['-C', ROOT, 'status', '--porcelain']).trim() ? '+changes' : ''); } catch { /* not a checkout */ }
fs.writeFileSync(path.join(payload, 'build.json'), JSON.stringify({
  name: NAME, version: pkg.version, commit, builtAt: new Date().toISOString(),
  source: ROOT,                       // closed to employees like the app itself: the next build is made from it
  node: nodeByName(),                 // the office runs on this Node
  path: process.env.PATH ?? '',       // used only if the owner's shell does not answer when the app starts
}, null, 2) + '\n');

// The licences that go with what is inside: this program's own, and Electron's and Chromium's.
const licences = path.join(res, 'licenses');
fs.mkdirSync(licences);
for (const f of ['LICENSE', 'NOTICE', 'TRADEMARKS.md']) fs.copyFileSync(path.join(ROOT, f), path.join(licences, f));
for (const f of fs.readdirSync(path.join(ROOT, 'licenses'))) fs.copyFileSync(path.join(ROOT, 'licenses', f), path.join(licences, f));
for (const [from, to] of [['LICENSE', 'Electron LICENSE'], ['LICENSES.chromium.html', 'Chromium LICENSES.html']]) {
  const file = path.join(ROOT, 'node_modules', 'electron', 'dist', from);
  if (fs.existsSync(file)) fs.copyFileSync(file, path.join(licences, to));
}

// Changed, so signed again. Without a signature that matches, macOS on Apple chips does not start the app at all.
run('/usr/bin/xattr', ['-cr', out]);
run('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', out]);
run('/usr/bin/codesign', ['--verify', '--deep', '--strict', out]);
console.log(`Built ${out} (${pkg.version}${commit ? `, ${commit}` : ''}).`);

// ------------------------------------------------------------------ into ~/Applications

/**
 * A build from before the app was called Magi makes way: its app in ~/Applications (only if it really is that build,
 * and only when it is not running) and its login item. The office's data is not touched; Magi opens the same office.
 */
function retireBefore() {
  const was = path.join(os.homedir(), 'Applications', `${login.BEFORE.name}.app`);
  if (fs.existsSync(was)) {
    let id = '';
    try { id = run('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', path.join(was, 'Contents', 'Info.plist')]).trim(); } catch { /* not an app */ }
    let running = '';
    try { running = run('/usr/bin/pgrep', ['-f', path.join(was, 'Contents', 'MacOS', login.BEFORE.name)]).trim(); } catch { /* none */ }
    if (id !== login.BEFORE.appId) console.log(`${was} is not a build of this app, so it was left alone.`);
    else if (running) fail(`${login.BEFORE.name} (this app under its old name) is running. Quit it first, then run this again. The new build is in ${out}.`);
    else { fs.rmSync(was, { recursive: true, force: true }); console.log(`Removed ${was}: the same app under its old name.`); }
  }
  if (login.retireBefore(os.homedir())) console.log(`Removed the old name's login item.${has('--login') ? '' : ' Add --login to have Magi start with the Mac.'}`);
}

if (has('--install')) {
  const dest = path.join(os.homedir(), 'Applications', `${NAME}.app`);
  const program = path.join(dest, 'Contents', 'MacOS', NAME);
  if (fs.existsSync(dest)) {
    let id = '';
    try { id = run('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', path.join(dest, 'Contents', 'Info.plist')]).trim(); } catch { /* not an app */ }
    if (id !== login.APP_ID) fail(`${dest} is there already and is not a build of this app. It was left alone.`);
    let running = '';
    try { running = run('/usr/bin/pgrep', ['-f', program]).trim(); } catch { /* none */ }
    if (running) fail(`Magi is running. Quit it first (its menu bar icon, then Quit Magi), then run this again. The new build is in ${out}.`);
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  retireBefore();
  const fresh = `${dest}.new`, old = `${dest}.old`;
  fs.rmSync(fresh, { recursive: true, force: true });
  fs.rmSync(old, { recursive: true, force: true });
  run('/usr/bin/ditto', [out, fresh]);
  if (fs.existsSync(dest)) fs.renameSync(dest, old);
  fs.renameSync(fresh, dest);
  fs.rmSync(old, { recursive: true, force: true });
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', dest]);
  if (!has('--keep')) fs.rmSync(out, { recursive: true, force: true });
  console.log(`Installed ${dest}. Open it from the Finder, Spotlight or Launchpad.`);
  if (has('--login')) {
    const file = login.enable(os.homedir(), program);
    console.log(`It starts with the Mac from the next login (${file}). Switch it off in the app's menu, or in System Settings > General > Login Items.`);
  }
} else {
  console.log(`Open it with: open "${out}"`);
  console.log('To put it in ~/Applications instead: npm run build:mac -- --install   (add --login to start it with the Mac)');
}
