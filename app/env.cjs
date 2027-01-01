// @ts-check
'use strict';
// What an app opened from the Finder or at login does not get: the owner's own PATH. Without it the office cannot find
// Node, and no employee can find claude, codex, git or anything else installed by hand. A terminal gives all of this
// for free, so only the built app needs it. Nothing here reads a login or a token; it asks the shell two names.
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MARK = '__agent_office_env__';
/** Shells whose "-ilc" and "$PATH" mean what is assumed below. Anyone else's shell is not asked. */
const SHELLS = new Set(['zsh', 'bash', 'sh', 'ksh', 'dash']);
const USUAL = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
const LANG = /^[A-Za-z0-9_.@-]{1,40}$/;

/**
 * Folders from PATH-style lists: in order, each once, absolute ones only.
 * @param {...(string | null | undefined)} lists
 */
function dirs(...lists) {
  /** @type {string[]} */
  const out = [];
  for (const list of lists) {
    for (const d of String(list ?? '').split(path.delimiter)) {
      if (d && path.isAbsolute(d) && !d.includes('\0') && !d.includes('\n') && !out.includes(d)) out.push(d);
    }
  }
  return out;
}

/**
 * What the shell printed between the marks: PATH on the first line, LANG on the second. Anything a start-up file
 * printed before or after is ignored.
 * @param {string} said
 */
function readShell(said) {
  const a = said.indexOf(MARK), b = said.lastIndexOf(MARK);
  if (a < 0 || b <= a) return null;
  const [p = '', lang = ''] = said.slice(a + MARK.length, b).split('\n');
  const found = dirs(p);
  return found.length ? { path: found.join(path.delimiter), lang: LANG.test(lang) ? lang : '' } : null;
}

/**
 * Ask the owner's login shell for its PATH and LANG, the way a new terminal window would have them.
 * @param {string} shell @param {number} [ms]
 * @returns {Promise<{ path: string, lang: string } | null>}
 */
function askShell(shell, ms = 5000) {
  return new Promise((resolve) => {
    if (!shell || !path.isAbsolute(shell) || !SHELLS.has(path.basename(shell))) { resolve(null); return; }
    const child = execFile(shell, ['-ilc', `printf '%s%s\\n%s%s' '${MARK}' "$PATH" "$LANG" '${MARK}'`],
      { timeout: ms, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 1 << 20, env: { ...process.env, DISABLE_AUTO_UPDATE: 'true' } },
      (_err, out) => resolve(readShell(String(out ?? ''))));
    child.on('error', () => resolve(null));
    child.stdin?.end();       // a start-up file that asks a question gets no answer and moves on
  });
}

/**
 * The environment for the office and everything it starts.
 * @param {NodeJS.ProcessEnv} base
 * @param {{ shell?: string, builtPath?: string, ask?: typeof askShell }} [opts]  builtPath: the PATH the app was built under, used if the shell does not answer
 */
async function officeEnv(base, opts = {}) {
  const ask = opts.ask ?? askShell;
  let shell = opts.shell;
  if (shell === undefined) { try { shell = os.userInfo().shell ?? ''; } catch { shell = ''; } }
  const got = await ask(shell).catch(() => null);
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...base };
  env.PATH = dirs(got?.path, got ? '' : opts.builtPath, base.PATH, USUAL.join(path.delimiter)).join(path.delimiter);
  if (!env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = got?.lang || 'en_US.UTF-8';
  return env;
}

/** @param {string} file */
function isProgram(file) {
  try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; }
}

/**
 * The Node the office runs on: the one named, else the one the app was built with, else the first one on the PATH.
 * @param {{ named?: string, built?: string, pathList?: string }} from
 */
function findNode(from) {
  const name = process.platform === 'win32' ? 'node.exe' : 'node';
  for (const p of [from.named, from.built, ...dirs(from.pathList, USUAL.join(path.delimiter)).map((d) => path.join(d, name))]) {
    if (p && path.isAbsolute(p) && isProgram(p)) return p;
  }
  return null;
}

module.exports = { MARK, askShell, dirs, findNode, officeEnv, readShell };
