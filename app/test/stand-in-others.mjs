#!/usr/bin/env node
// Stand-ins for the two other programs a window test would otherwise find on the Mac it runs on: Codex and
// Antigravity. They answer what the office asks at a start (is it there, is it signed in, does it answer a test,
// which connectors does it have) from made-up facts, so a test never sends a message on anyone's real plan and never
// shows what is set up on the machine. The first argument says which program this is: "codex" or "agy".
const [which, ...a] = process.argv.slice(2);
const say = (/** @type {string} */ text) => process.stdout.write(`${text}\n`);

if (which === 'agy') {
  if (a[0] === '--version') { say('0.0.0 (stand-in for Antigravity: no model, no cost)'); process.exit(0); }
  // Signed in is an exit code here, as with the real one.
  process.exit(a[0] === 'login' && a[1] === '--status' ? 0 : 1);
}

if (which !== 'codex') process.exit(1);
if (a[0] === '--version') { say('codex-cli 0.0.0 (stand-in for Codex: no model, no cost)'); process.exit(0); }
if (a[0] === 'login' && a[1] === 'status') { say('Logged in using ChatGPT'); process.exit(0); }
if (a[0] === 'mcp' && a[1] === 'list') {
  say(['Name            Command   Args   Status',
    'shot-database   shotdb    mcp    enabled',
    'render-farm     farmctl   mcp    enabled',
    'asset-library   uvx       lib    enabled',
  ].join('\n'));
  process.exit(0);
}
if (a[0] === 'exec') {
  // One turn, in the program's own stream of events: it starts, says one word, and ends with what it used.
  say(JSON.stringify({ type: 'thread.started', thread_id: 'stand-in-thread' }));
  say(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'ok' } }));
  say(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 } }));
  process.exit(0);
}
process.exit(1);
