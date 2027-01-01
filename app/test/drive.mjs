#!/usr/bin/env node
// Hands and eyes on the window for someone who has no mouse: a test, or an agent trying the app the way a person
// would. "start" opens Magi on a throw-away office of its own (never the real one), and every other command is one
// thing a person does: look, point, click, type.
//
// Nothing here reaches into the app: clicks and keys go in as real mouse and keyboard events over Chromium's
// debugging port, and "look" reads only what is on the screen. The app knows it is being driven (MAGI_DRIVE): it
// opens without taking the keyboard, leaves the login item alone, and refuses whatever would open a system dialog,
// the Finder or Terminal, because nobody is there to answer one.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const USAGE = `Drive the Magi window without a mouse, on a throw-away office.

  drive start [--app <Magi.app>] [--real] [--run <folder>]
        Open the window. Prints the run's folder: give it first to every other command, or set MAGI_RUN to it.
        --app    drive a built app (dist/Magi.app) instead of the source in this folder
        --real   use the real claude and codex programs and your sign-in (costs plan usage).
                 Without it Claude is a stand-in that costs nothing, and Codex is "not found".
        --run    keep everything in this folder (and open the office already in it) instead of a new temp folder

  drive <run> look [--all]        what is on the screen: its text, then everything that can be pressed or filled,
                                  each with the x,y of its middle
  drive <run> shot [name]         save a picture of the window; prints the file. One pixel is one x,y unit.
  drive <run> click <x> <y>       click there            (--double for a double click)
  drive <run> click "<label>"     click the one thing with that label (says so if there are several, or none)
  drive <run> hover <x> <y> | hover "<label>"     move the mouse there and leave it
  drive <run> type "<text>"       type into whatever has the cursor
  drive <run> key <name>          Enter, Escape, Tab, Backspace, Delete, ArrowDown ..., or a letter.
                                  With + for held keys: Meta+Enter, Shift+Tab, Meta+a
  drive <run> clear               empty the field that has the cursor
  drive <run> choose <x> <y> "<option>" | choose "<label>" "<option>"
                                  pick from a drop-down (the system draws its list, so it cannot be clicked)
  drive <run> scroll <x> <y> <down>     turn the wheel over that point (negative is up)
  drive <run> size <width> <height>     resize the window
  drive <run> wait <ms>
  drive <run> log                 what the app and the page have said (errors land here)
  drive <run> restart             quit and open again on the same office
  drive <run> stop                quit the app. The run's folder stays until you delete it.

  A lone / between commands runs them in one go:  drive <run> click "Name" / type "Demo" / key Tab / look

The stand-in Claude answers "plain answer" to everything. Words in a message make it do more: SLOW_STEPS (a few
seconds of visible steps), ASK_SHORT, ASK_LONG, ASK_HIDDEN (it asks permission for a command; only an employee set to
ask can), ESCAPES (control characters in its answer).`;

const fail = (/** @type {string} */ why) => { console.error(why); process.exit(1); };
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const alive = (/** @type {number} */ pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// ------------------------------------------------------------------ one run: a folder with its own office

/** @param {string} run */
const fileOf = (run) => path.join(run, 'run.json');
/** @param {string} run @returns {{ pid: number, port: number, app: string, real: boolean }} */
function info(run) {
  try { return JSON.parse(fs.readFileSync(fileOf(run), 'utf8')); } catch { return fail(`${run} is not a run's folder. "drive start" makes one and prints it.`); }
}

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = /** @type {net.AddressInfo} */ (s.address()); s.close(() => resolve(port)); });
});

/** @param {string} app  a built app (…/Magi.app) or the program inside one */
function programOf(app) {
  const at = path.resolve(app);
  if (!/\.app$/.test(at)) return at;
  const program = path.join(at, 'Contents', 'MacOS', path.basename(at, '.app'));
  if (!fs.existsSync(program)) fail(`${at} does not look like a built Magi app.`);
  return program;
}

/** @param {string} run @param {{ app: string, real: boolean }} o */
async function open(run, o) {
  const home = path.join(run, 'home'), profile = path.join(run, 'profile');
  for (const d of [home, profile, path.join(run, 'shots'), path.join(run, 'work')]) fs.mkdirSync(d, { recursive: true });
  const port = await freePort();
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env, MAGI_HOME: home, MAGI_DRIVE: profile, MAGI_NODE: process.execPath };
  for (const k of Object.keys(env)) if (k.startsWith('AGENT_OFFICE_') || k === 'MAGI_SHOTS' || k === 'ELECTRON_RUN_AS_NODE') delete env[k];
  if (!o.real) {
    const standIn = path.join(run, 'claude-stand-in');
    fs.writeFileSync(standIn, `#!/bin/sh\nexec "${process.execPath}" "${path.join(HERE, 'stand-in-claude.mjs')}" "$@"\n`, { mode: 0o755 });
    Object.assign(env, { MAGI_CLAUDE_BIN: standIn, MAGI_CODEX_BIN: path.join(run, 'no-codex-here'), MAGI_AGY_BIN: path.join(run, 'no-agy-here') });
  }
  let program, args;
  if (o.app) { program = programOf(o.app); args = [`--remote-debugging-port=${port}`]; }
  else {
    try { program = createRequire(import.meta.url)('electron'); } catch { fail('The window needs Electron. Run "npm install" in this program\'s folder once, then try again.'); }
    args = [`--remote-debugging-port=${port}`, path.join(ROOT, 'app', 'main.cjs')];
  }
  const log = fs.openSync(path.join(run, 'app.log'), 'a');
  const child = spawn(/** @type {string} */ (program), args, { env, detached: true, stdio: ['ignore', log, log] });
  child.unref();
  fs.writeFileSync(fileOf(run), JSON.stringify({ pid: child.pid, port, app: o.app, real: o.real }, null, 1));
  // Ready when the page is up and has drawn its first screen.
  for (let i = 0; i < 150; i++) {
    await sleep(200);
    if (!alive(/** @type {number} */ (child.pid))) fail(`The app stopped as it started. What it said:\n${tail(path.join(run, 'app.log'), 30)}`);
    const c = await connect(run, true);
    if (!c) continue;
    const drawn = await c.evaluate('!!document.querySelector(".welcome, .row")').catch(() => false);
    c.close();
    if (drawn) return;
  }
  fail(`The window did not come up in 30 seconds. What the app said:\n${tail(path.join(run, 'app.log'), 30)}`);
}

/** @param {string} run */
async function quit(run) {
  const { pid } = info(run);
  if (!pid || !alive(pid)) return false;
  process.kill(pid, 'SIGTERM');
  for (let i = 0; i < 50 && alive(pid); i++) await sleep(100);
  if (alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone meanwhile */ } await sleep(300); }
  return true;
}

/** @param {string} file @param {number} n */
function tail(file, n) {
  try { return fs.readFileSync(file, 'utf8').split('\n').slice(-n).join('\n').trim() || '(nothing)'; } catch { return '(nothing)'; }
}

// ------------------------------------------------------------------ the debugging port

/**
 * @param {string} run @param {boolean} [quiet]  null instead of stopping when the page is not there (yet)
 * @returns {Promise<any>}
 */
async function connect(run, quiet = false) {
  const { port } = info(run);
  const no = (/** @type {string} */ why) => (quiet ? null : fail(why));
  let list;
  try { list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); }
  catch { return no('The app of this run is not answering. "drive <run> log" shows what it last said; "drive <run> restart" opens it again.'); }
  const page = list.find((/** @type {any} */ t) => t.type === 'page' && String(t.url).startsWith('office://'));
  if (!page) return no('The app is running but its window is not open.');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  const opened = await new Promise((resolve) => { ws.addEventListener('open', () => resolve(true), { once: true }); ws.addEventListener('error', () => resolve(false), { once: true }); });
  if (!opened) return no('The window would not let this program connect.');
  let seq = 0;
  /** @type {Map<number, { resolve: (v: any) => void, reject: (e: Error) => void }>} */
  const waiting = new Map();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data));
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.error) w.reject(new Error(m.error.message)); else w.resolve(m.result);
  });
  const send = (/** @type {string} */ method, params = {}) => new Promise((resolve, reject) => { waiting.set(++seq, { resolve, reject }); ws.send(JSON.stringify({ id: seq, method, params })); });
  const evaluate = async (/** @type {string} */ expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  return { send, evaluate, close: () => ws.close() };
}

// ------------------------------------------------------------------ what is on the screen

/** Runs in the page. Reads what a person could see: the text, and each thing that takes a click or typing. */
const SCAN = `(() => {
  const vw = innerWidth, vh = innerHeight;
  const one = (s) => String(s ?? '').replace(/\\s+/g, ' ').trim();
  const box = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.bottom <= 0 || r.right <= 0 || r.top >= vh || r.left >= vw) return null;
    const cs = getComputedStyle(el);
    return cs.visibility === 'hidden' || cs.display === 'none' ? null : r;
  };
  const faint = (el) => { for (let n = el; n && n !== document.body; n = n.parentElement) if (Number(getComputedStyle(n).opacity) < 0.05) return true; return false; };
  const fieldLabel = (el) => one(el.getAttribute('aria-label')) || one(el.getAttribute('title')) || one(el.getAttribute('placeholder'))
    || one(el.closest('.f-row')?.querySelector('.f-label')?.textContent) || one(el.closest('.set-row')?.firstElementChild?.textContent) || one(el.closest('label')?.innerText) || one(el.getAttribute('name'));
  // The words on the page, a line for each piece of text. The lists inside drop-downs are left out (they are given
  // with the drop-down below), and so is anything that is not being shown.
  const said = () => {
    const lines = [];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const t = one(n.textContent), el = n.parentElement;
      if (!t || !el || el.closest('select, option, script, style, template')) continue;
      if (el.checkVisibility && !el.checkVisibility({ checkVisibilityCSS: true })) continue;
      lines.push(t);
    }
    return lines.join('\\n');
  };
  const out = [];
  for (const el of document.querySelectorAll('button, a[href], input, textarea, select, summary, [role="button"], [role="menuitem"], [role="tab"], [contenteditable="true"], [tabindex]:not([tabindex="-1"])')) {
    const r = box(el);
    if (!r) continue;
    const tag = el.tagName.toLowerCase();
    const x = Math.round(Math.min(Math.max(r.left + r.width / 2, 1), vw - 1)), y = Math.round(Math.min(Math.max(r.top + r.height / 2, 1), vh - 1));
    const top = document.elementFromPoint(x, y);
    const c = { x, y, off: !!el.disabled || el.getAttribute('aria-disabled') === 'true', hover: faint(el), under: !!top && !(el.contains(top) || top.contains(el)) };
    if (tag === 'select') Object.assign(c, { kind: 'drop-down', label: fieldLabel(el), value: one(el.selectedOptions[0]?.textContent), options: [...el.options].map((o) => one(o.textContent)) });
    else if (tag === 'textarea' || (tag === 'input' && !['checkbox', 'radio', 'button', 'submit'].includes(el.type)) || el.isContentEditable) Object.assign(c, { kind: 'field', label: fieldLabel(el), value: String(el.value ?? el.innerText ?? '').slice(0, 200) });
    else if (tag === 'input') Object.assign(c, { kind: el.type === 'radio' ? 'radio' : 'tick box', label: fieldLabel(el), value: el.checked ? 'on' : 'off' });
    else Object.assign(c, { kind: el.getAttribute('role') === 'tab' ? 'tab' : tag === 'a' ? 'link' : 'button', label: one(el.getAttribute('aria-label')) || one(el.innerText) || one(el.getAttribute('title')) });
    out.push(c);
  }
  return { size: [vw, vh], title: document.title, focus: (() => { const a = document.activeElement; return a && a !== document.body ? (fieldLabel(a) || one(a.innerText).slice(0, 60) || a.tagName.toLowerCase()) : ''; })(), text: said(), controls: out };
})()`;

/** Runs in the page: where to click for a label. Things that take a click first, then any text that says exactly that. */
const FIND = (/** @type {string} */ label) => `(() => {
  const want = ${JSON.stringify(label)}.replace(/\\s+/g, ' ').trim().toLowerCase();
  const scan = ${SCAN};
  const is = (s) => String(s ?? '').toLowerCase() === want;
  let hits = scan.controls.filter((c) => is(c.label) && !c.under);
  if (!hits.length) hits = scan.controls.filter((c) => String(c.label ?? '').toLowerCase().includes(want) && !c.under);
  if (!hits.length) {
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (n.textContent.replace(/\\s+/g, ' ').trim().toLowerCase() !== want) continue;
      const r = n.parentElement.getBoundingClientRect();
      if (r.width < 1 || r.height < 1 || r.top >= innerHeight || r.bottom <= 0) continue;
      hits.push({ kind: 'text', label: n.textContent.trim(), x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
    }
  }
  return hits;
})()`;

/** @param {any} c */
const line = (c) => {
  const marks = [c.kind, c.off && 'off', c.hover && 'shows on hover', c.under && 'under something else'].filter(Boolean).join(', ');
  const value = c.kind === 'drop-down' ? ` = "${c.value}"  (${c.options.join(' | ')})` : 'value' in c ? ` = "${c.value}"` : '';
  return `[${marks}] "${c.label}"${value}  at ${c.x},${c.y}`;
};

// ------------------------------------------------------------------ keys

const NAMED = /** @type {Record<string, { code: string, vk: number, text?: string }>} */ ({
  Enter: { code: 'Enter', vk: 13, text: '\r' }, Escape: { code: 'Escape', vk: 27 }, Tab: { code: 'Tab', vk: 9 }, Backspace: { code: 'Backspace', vk: 8 },
  Delete: { code: 'Delete', vk: 46 }, Space: { code: 'Space', vk: 32, text: ' ' }, ArrowUp: { code: 'ArrowUp', vk: 38 }, ArrowDown: { code: 'ArrowDown', vk: 40 },
  ArrowLeft: { code: 'ArrowLeft', vk: 37 }, ArrowRight: { code: 'ArrowRight', vk: 39 }, Home: { code: 'Home', vk: 36 }, End: { code: 'End', vk: 35 },
  PageUp: { code: 'PageUp', vk: 33 }, PageDown: { code: 'PageDown', vk: 34 },
});
const HELD = /** @type {Record<string, number>} */ ({ alt: 1, option: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, command: 4, shift: 8 });

/** @param {any} c @param {string} combo */
async function press(c, combo) {
  const parts = combo.split('+');
  const name = parts.pop() || '+';
  let modifiers = 0;
  for (const p of parts) { const m = HELD[p.toLowerCase()]; if (!m) fail(`"${p}" is not a key that can be held. Use Meta, Ctrl, Alt or Shift.`); modifiers |= m; }
  const named = NAMED[name] ?? NAMED[name[0].toUpperCase() + name.slice(1)];
  let key = name, code = '', vk = 0, text;
  if (named) ({ code, vk, text } = named, key = name === 'Space' ? ' ' : named.code);
  else if (name.length === 1) { key = modifiers & 8 ? name.toUpperCase() : name; code = /[a-z]/i.test(name) ? `Key${name.toUpperCase()}` : /\d/.test(name) ? `Digit${name}` : ''; vk = name.toUpperCase().charCodeAt(0); text = key; }
  else fail(`"${name}" is not a key this knows. Keys: ${Object.keys(NAMED).join(', ')}, or one letter.`);
  // A key held with Meta, Ctrl or Alt is a command, not a letter.
  if (modifiers & 7) text = undefined;
  // Select-all on a Mac is an editing command of the system, which a bare key event does not carry by itself.
  const commands = (modifiers & 4) && key.toLowerCase() === 'a' ? ['selectAll'] : undefined;
  await c.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers, ...(text ? { text } : {}), ...(commands ? { commands } : {}) });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
}

// ------------------------------------------------------------------ the commands

/** @param {any} c @param {string[]} a  either "x y" or one label @returns {Promise<{ x: number, y: number, what: string, used: number }>} */
async function point(c, a) {
  if (a.length >= 2 && /^\d+(\.\d+)?$/.test(a[0]) && /^\d+(\.\d+)?$/.test(a[1])) return { x: Number(a[0]), y: Number(a[1]), what: `${a[0]},${a[1]}`, used: 2 };
  if (!a.length) fail('Say where: an x and a y, or a label in quotes.');
  const hits = await c.evaluate(FIND(a[0]));
  if (!hits.length) fail(`Nothing on the screen is labelled "${a[0]}". "look" lists what is there.`);
  const exact = hits.filter((/** @type {any} */ h) => String(h.label).toLowerCase() === a[0].trim().toLowerCase());
  const pick = exact.length === 1 ? exact : hits;
  if (pick.length > 1) fail(`${pick.length} things are labelled "${a[0]}". Use the x,y of the one you mean:\n${pick.map(line).join('\n')}`);
  return { x: pick[0].x, y: pick[0].y, what: `"${pick[0].label}" at ${pick[0].x},${pick[0].y}`, used: 1 };
}

let shotCount = 0;
/** @param {string} run @param {any} c @param {string} cmd @param {string[]} a */
async function act(run, c, cmd, a) {
  if (cmd === 'look') {
    const s = await c.evaluate(SCAN);
    const text = s.text.replace(/\n{3,}/g, '\n\n').trim();
    const cut = !a.includes('--all') && text.length > 6000;
    console.log(`Window ${s.size[0]}x${s.size[1]}${s.focus ? `. The cursor is in: ${s.focus}` : ''}\n\n--- what it says\n${cut ? `${text.slice(0, 6000)}\n… (${text.length - 6000} more characters: look --all)` : text}`);
    console.log(`\n--- what can be pressed or filled (x,y is its middle)\n${s.controls.map(line).join('\n') || '(nothing)'}`);
    return;
  }
  if (cmd === 'shot') {
    const s = await c.evaluate('[innerWidth, innerHeight, devicePixelRatio]');
    const r = await c.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: s[0], height: s[1], scale: 1 / s[2] } });
    const n = fs.readdirSync(path.join(run, 'shots')).length + 1 + shotCount++;
    const file = path.join(run, 'shots', `${String(n).padStart(3, '0')}${a[0] ? `-${a[0].replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 40)}` : ''}.png`);
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    console.log(file);
    return;
  }
  if (cmd === 'click' || cmd === 'hover') {
    const double = a.includes('--double');
    const p = await point(c, a.filter((x) => x !== '--double'));
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await sleep(150);
    if (cmd === 'click') {
      for (let n = 1; n <= (double ? 2 : 1); n++) {
        await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', buttons: 1, clickCount: n });
        await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: n });
      }
    }
    console.log(`${cmd === 'click' ? (double ? 'Double-clicked' : 'Clicked') : 'The mouse is over'} ${p.what}.`);
    return;
  }
  if (cmd === 'type') { if (a[0] === undefined) fail('Say what to type, in quotes.'); await c.send('Input.insertText', { text: a[0] }); console.log(`Typed ${a[0].length} character${a[0].length === 1 ? '' : 's'}.`); return; }
  if (cmd === 'key') { if (!a[0]) fail('Say which key.'); await press(c, a[0]); console.log(`Pressed ${a[0]}.`); return; }
  if (cmd === 'clear') {
    const had = await c.evaluate(`(() => { const el = document.activeElement; if (!el || !('value' in el) || typeof el.select !== 'function') return null; el.select(); return el.value.length; })()`);
    if (had === null) fail('The cursor is not in a field. Click one first.');
    if (had > 0) await press(c, 'Backspace');
    console.log(`Cleared the field (${had} character${had === 1 ? '' : 's'}).`);
    return;
  }
  if (cmd === 'choose') {
    const p = await point(c, a);
    const option = a[p.used];
    if (option === undefined) fail('Say which option, in quotes, after where the drop-down is.');
    const r = await c.evaluate(`(() => {
      const at = document.elementFromPoint(${p.x}, ${p.y});
      const sel = at?.closest('select') ?? at?.querySelector?.('select') ?? at?.parentElement?.querySelector('select');
      if (!sel) return { error: 'There is no drop-down there.' };
      if (sel.disabled) return { error: 'That drop-down is off.' };
      const want = ${JSON.stringify(option)}.trim().toLowerCase();
      const o = [...sel.options].find((x) => x.textContent.replace(/\\s+/g, ' ').trim().toLowerCase() === want);
      if (!o) return { error: 'It has no such option. It has: ' + [...sel.options].map((x) => x.textContent.trim()).join(' | ') };
      if (o.disabled) return { error: 'That option is off.' };
      sel.value = o.value;
      sel.dispatchEvent(new Event('input', { bubbles: true }));
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return { now: o.textContent.trim() };
    })()`);
    if (r.error) fail(r.error);
    console.log(`Chose "${r.now}".`);
    return;
  }
  if (cmd === 'scroll') {
    const [x, y, dy] = a.map(Number);
    if (![x, y, dy].every(Number.isFinite)) fail('scroll takes an x, a y and how far down (negative for up).');
    await c.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: dy });
    console.log(`Turned the wheel ${dy} at ${x},${y}.`);
    return;
  }
  if (cmd === 'size') {
    const [w, h] = a.map(Number);
    if (![w, h].every((n) => Number.isFinite(n) && n >= 200 && n <= 6000)) fail('size takes a width and a height.');
    const now = await c.evaluate(`(async () => { window.resizeTo(${w}, ${h}); await new Promise((r) => setTimeout(r, 400)); return [outerWidth, outerHeight, innerWidth, innerHeight]; })()`);
    console.log(`The window is now ${now[0]}x${now[1]} (the page inside: ${now[2]}x${now[3]}).${now[0] !== w || now[1] !== h ? ' The app did not take the size asked for: it has a smallest size.' : ''}`);
    return;
  }
  if (cmd === 'wait') { await sleep(Math.min(Math.max(Number(a[0]) || 0, 0), 120_000)); return; }
  fail(`"${cmd}" is not something this does.\n\n${USAGE}`);
}

const argv = process.argv.slice(2);
if (!argv.length || ['help', '--help', '-h'].includes(argv[0])) { console.log(USAGE); process.exit(0); }

if (argv[0] === 'start') {
  const flag = (/** @type {string} */ name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] ?? fail(`${name} needs a value.`) : ''; };
  const run = flag('--run') ? path.resolve(flag('--run')) : fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'magi-drive-'));
  fs.mkdirSync(run, { recursive: true });
  if (fs.existsSync(fileOf(run)) && alive(info(run).pid)) fail(`That run is open already. "drive ${run} stop" closes it.`);
  const real = argv.includes('--real');
  await open(run, { app: flag('--app') ? path.resolve(flag('--app')) : '', real });
  console.log(`${run}\n\nThe window is open on a new, empty office in that folder (${real ? 'the real claude and codex programs: turns use your plan' : 'Claude is a stand-in that costs nothing; Codex is "not found"'}).\nA folder for projects to work in: ${path.join(run, 'work')}\nNext: drive "${run}" look`);
  process.exit(0);
}

const run = fs.existsSync(path.join(argv[0], 'run.json')) ? path.resolve(argv.shift() ?? '') : process.env.MAGI_RUN ? path.resolve(process.env.MAGI_RUN) : fail(`Say which run: its folder first, or MAGI_RUN. "drive start" opens one.\n\n${USAGE}`);
/** @type {string[][]} */
const steps = [[]];
for (const x of argv) { if (x === '/') steps.push([]); else steps[steps.length - 1].push(x); }

for (const [i, [cmd, ...a]] of steps.entries()) {
  if (!cmd) continue;
  if (i > 0) await sleep(400);
  if (cmd === 'stop') { console.log((await quit(run)) ? 'The app has quit.' : 'The app was not running.'); continue; }
  if (cmd === 'restart') { await quit(run); const was = info(run); await open(run, { app: was.app, real: was.real }); console.log('Quit and opened again, on the same office.'); continue; }
  if (cmd === 'log') { console.log(`--- the page\n${tail(path.join(run, 'profile', 'console.log'), 60)}\n\n--- the app\n${tail(path.join(run, 'app.log'), 40)}`); continue; }
  const c = await connect(run);
  try { await act(run, c, cmd, a); } finally { c.close(); }
}
process.exit(0);
