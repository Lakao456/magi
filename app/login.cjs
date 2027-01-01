// @ts-check
'use strict';
// "Start at login" on a Mac: one small file in the owner's own LaunchAgents folder that names the built app and the
// word --background. macOS reads that folder at every login and lists what it finds under System Settings > General >
// Login Items, where the owner can switch it off as well. Nothing is installed anywhere else, and nothing needs a
// password. Everything in the file is fixed here except the place the app is in.
const fs = require('node:fs');
const path = require('node:path');

const LABEL = 'local.magi.login';
const APP_ID = 'local.magi';
/** What this app was before it was called Magi. A build under the old name is replaced, and its login item with it. */
const BEFORE = { name: 'Agent Office', appId: 'local.agent-office', label: 'local.agent-office.login' };
const BACKGROUND = '--background';

/** @param {string} home */
const fileFor = (home) => path.join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`);

/** @param {string} s */
const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The file's whole text for one place the app's program is in.
 * @param {string} program  the program inside the app: .../Magi.app/Contents/MacOS/Magi
 */
function plist(program) {
  // A path is only ever written as it is: absolute, and with nothing in it that is not text.
  // eslint-disable-next-line no-control-regex
  if (!path.isAbsolute(program) || /[\u0000-\u001f\u007f]/.test(program)) throw new Error('The app is in a place that cannot be written into a login item.');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>${LABEL}</string>
	<key>ProgramArguments</key>
	<array>
		<string>${xml(program)}</string>
		<string>${BACKGROUND}</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>ProcessType</key>
	<string>Interactive</string>
	<key>LimitLoadToSessionType</key>
	<string>Aqua</string>
	<key>AssociatedBundleIdentifiers</key>
	<array>
		<string>${APP_ID}</string>
	</array>
</dict>
</plist>
`;
}

/**
 * 'on': this app starts at login. 'moved': a login item is there but names another place (the app was moved, or
 * another copy set it). 'off': none.
 * @param {string} home @param {string} program
 * @returns {'on' | 'moved' | 'off'}
 */
function status(home, program) {
  let text;
  try { text = fs.readFileSync(fileFor(home), 'utf8'); } catch { return 'off'; }
  return text === plist(program) ? 'on' : 'moved';
}

/** @param {string} home @param {string} program */
function enable(home, program) {
  const file = fileFor(home);
  const text = plist(program);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Written whole under another name first, so a half-written file is never what macOS finds. A link left at either
  // name is replaced, not followed.
  const part = `${file}.${process.pid}.part`;
  fs.rmSync(part, { force: true });
  fs.writeFileSync(part, text, { mode: 0o644, flag: 'wx' });
  fs.renameSync(part, file);
  return file;
}

/** @param {string} home */
function disable(home) {
  fs.rmSync(fileFor(home), { force: true });
}

/**
 * The login item of the app under its old name, taken away: left there, it would start a second copy at every login
 * (or name an app that is gone).
 * @param {string} home @returns {boolean} whether there was one
 */
function retireBefore(home) {
  const file = path.join(home, 'Library', 'LaunchAgents', `${BEFORE.label}.plist`);
  if (!fs.existsSync(file)) return false;
  fs.rmSync(file, { force: true });
  return true;
}

module.exports = { APP_ID, BACKGROUND, BEFORE, LABEL, disable, enable, fileFor, plist, retireBefore, status };
