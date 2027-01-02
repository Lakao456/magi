#!/usr/bin/env node
// Open the window. The office itself runs on the Node that ran this file, so the window gets its path.
//   node app/launch.mjs            open and return to the prompt
//   node app/launch.mjs --wait     stay until the app quits (what it prints is shown)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

let electron;
try { electron = createRequire(import.meta.url)('electron'); }
catch { console.error('The window needs Electron. Run "npm install" in this program\'s folder once, then try again.'); process.exit(1); }

const main = fileURLToPath(new URL('./main.cjs', import.meta.url));
// The new window is built from app/ui. Where that has not been done, the app opens the first window instead.
if (process.env.MAGI_WINDOW !== 'classic' && !fs.existsSync(fileURLToPath(new URL('./ui/dist/index.html', import.meta.url)))) {
  console.log('The new window has not been built here yet, so the first one opens. Build it once with: npm run ui:build');
}
const wait = process.argv.includes('--wait') || !!process.env.MAGI_SHOTS;
const child = spawn(electron, [main], {
  stdio: wait ? 'inherit' : 'ignore', detached: !wait, env: { ...process.env, MAGI_NODE: process.execPath },
});
if (wait) child.on('exit', (code) => process.exit(code ?? 0));
else { child.unref(); console.log('Magi is opening. It keeps running when the window is closed: quit it from its menu bar icon.'); }
