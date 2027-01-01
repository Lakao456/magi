// A stand-in for the whole claude program, for a driven run of the window (drive.mjs): no model, no sign-in, no cost.
// It answers the few things the office asks the program itself (its version, whether it is signed in, the self-test)
// and hands every real turn to the stand-in the tests use, which answers "plain answer" and acts on a few words in
// the prompt (see engine/test/fake-claude.mjs).
const a = process.argv.slice(2);
const say = (/** @type {unknown} */ o) => process.stdout.write(`${typeof o === 'string' ? o : JSON.stringify(o)}\n`);

if (a[0] === '--version') { say('0.0.0 (stand-in for Claude Code: no model, no cost)'); process.exit(0); }
if (a[0] === 'auth' && a[1] === 'status') { say({ loggedIn: true, subscriptionType: 'stand-in' }); process.exit(0); }
if (a.includes('--no-session-persistence')) {
  // The self-test: one small call that answers "ok".
  say({ type: 'system', subtype: 'init', session_id: 'stand-in' });
  say({ type: 'assistant', message: { id: 'msg_1', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: 'ok' }] } });
  say({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 'stand-in', usage: { input_tokens: 1, output_tokens: 1 } });
  process.exit(0);
}
// Lists of connectors, plugins and skills: a stand-in has none.
if (!a.includes('-p') || !a.includes('--mcp-config')) process.exit(1);
await import('../../engine/test/fake-claude.mjs');
