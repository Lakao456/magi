// Runs in a terminal window, started by the file the office wrote for one employee (see remote.ts).
// It starts the program named in the spec with the terminal as its screen, notes which process that is so the office
// can ask for the chat back, and leaves a mark when it ends. It reads nothing else and decides nothing.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { childEnv } from './adapters/proc.ts';
import type { RemoteSpec } from './remote.ts';

const file = process.argv[2] ?? '';
if (!file || !existsSync(file)) {
  console.log('\n  This chat has already been taken back by the office. Open it again from there.\n');
  process.exit(0);
}
const spec = JSON.parse(readFileSync(file, 'utf8')) as RemoteSpec;
let marked = false;
const mark = (code: number) => {
  if (marked) return;
  marked = true;
  try { writeFileSync(spec.doneFile, JSON.stringify({ code, at: Date.now() })); } catch { /* the office sees that the process is gone */ }
};

console.log(`\n${spec.banner.map((l) => `  ${l}`).join('\n')}\n`);
const child = spawn(spec.bin, spec.args, { cwd: spec.cwd, env: childEnv(spec.env), stdio: 'inherit' });
try { writeFileSync(spec.pidFile, String(child.pid ?? '')); } catch { /* as above */ }
// Ctrl-C belongs to the program on screen. Closing the window, or the office asking for the chat back, ends it.
process.on('SIGINT', () => {});
for (const sig of ['SIGHUP', 'SIGTERM'] as const) process.on(sig, () => { try { child.kill('SIGHUP'); } catch { /* gone */ } });
child.on('error', (err) => {
  console.error(`\n  ${spec.bin} could not be started: ${err.message}\n`);
  mark(127);
  process.exit(127);
});
child.on('exit', (code) => {
  mark(code ?? 0);
  console.log('\n  The chat is back with the office. You can close this window.\n');
  process.exit(code ?? 0);
});
process.on('exit', () => mark(-1));
