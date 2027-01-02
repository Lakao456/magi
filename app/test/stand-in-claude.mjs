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
// The lists the office asks the program for, in the program's own layout: a few made-up connectors and plugins, so the
// window has something to show where it lists what employees can use. (Skills are folders, read by the office itself.)
if (a[0] === 'mcp' && a[1] === 'list') {
  say(['Checking MCP server health...', '',
    'plugin:design-files:design-files: https://example.com/mcp (HTTP) - ✓ Connected',
    'plugin:browser:browser: npx browser-tools - ✓ Connected',
    'plugin:storyboards:boards: https://example.com/boards (HTTP) - ! Needs authentication',
    'claude.ai Calendar: https://example.com/calendar - ✓ Connected',
    'claude.ai Mail: https://example.com/mail - ! Needs authentication',
    'claude.ai Meeting notes: https://example.com/notes - ✓ Connected',
    'claude.ai Drive: https://example.com/drive - ! Needs authentication',
    'claude.ai Chat: https://example.com/chat - ✓ Connected',
    'render-farm: farmctl mcp - ✓ Connected',
    'asset-library: uvx asset-library-mcp - ✓ Connected',
    'colour-pipeline: node colour.mjs - ✗ Failed to connect',
    'review-sheets: https://example.com/sheets (HTTP) - ! Needs authentication',
    'shot-database: https://example.com/shots (SSE) - ! Needs authentication',
  ].join('\n'));
  process.exit(0);
}
if (a[0] === 'plugin' && a[1] === 'list') {
  say(['Installed plugins:', '',
    '  ❯ design-files@example-plugins', '    Version: 2.1.0', '    Scope: user', '    Status: ✔ enabled', '',
    '  ❯ browser@example-plugins', '    Version: 0.9.2', '    Scope: user', '    Status: ✔ enabled', '',
    '  ❯ storyboards@example-plugins', '    Version: 1.4.0', '    Scope: user', '    Status: ✔ enabled', '',
    '  ❯ old-exporter@example-plugins', '    Version: 0.3.1', '    Scope: user', '    Status: ✘ disabled',
  ].join('\n'));
  process.exit(0);
}
if (!a.includes('-p') || !a.includes('--mcp-config')) process.exit(1);
await import('../../engine/test/fake-claude.mjs');
