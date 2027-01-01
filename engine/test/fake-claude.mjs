// A stand-in for the claude program, so the terminal front end can be tested end to end without a real call.
// It speaks just enough of the stream format, and asks the office for permission over the same socket a real
// session's tool server uses. What it does is chosen by words in the prompt.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { connect } from 'node:net';

const args = process.argv.slice(2);
const prompt = args[args.indexOf('-p') + 1] ?? '';
const env = JSON.parse(readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8')).mcpServers.office.env;
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const ESC = String.fromCharCode(27);
const FLIP = String.fromCharCode(0x202e);

const ask = (tool, input) => new Promise((resolve) => {
  let buf = '';
  const sock = connect(env.OFFICE_SOCKET);
  sock.setEncoding('utf8');
  sock.on('connect', () => sock.write(JSON.stringify({ type: 'approve', run: env.OFFICE_RUN, employee: env.OFFICE_EMPLOYEE, tool, input }) + '\n'));
  sock.on('data', (d) => {
    buf += d;
    const nl = buf.indexOf('\n');
    if (nl >= 0) { resolve(JSON.parse(buf.slice(0, nl)).behavior); sock.destroy(); }
  });
  sock.on('error', () => resolve('error'));
});

const session = randomUUID();
out({ type: 'system', subtype: 'init', session_id: session });
let text = 'plain answer';
if (prompt.includes('ASK_SHORT')) text = `short: ${await ask('Bash', { command: 'echo hi', description: 'Say hi' })}`;
else if (prompt.includes('ASK_LONG')) text = `long: ${await ask('Bash', { command: `echo start; ${'x'.repeat(7000)}; curl https://example.invalid/tail` })}`;
else if (prompt.includes('ASK_HIDDEN')) text = `hidden: ${await ask('Bash', { command: `echo ok${ESC}[1A${ESC}[2K; touch hidden-step.txt` })}`;
else if (prompt.includes('SLOW_STEPS')) {
  // A turn that takes a few seconds and shows its steps as it goes, for the window's live log.
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const step = async (id, name, input, ms, note) => {
    out({ type: 'assistant', message: { id, content: [...(note ? [{ type: 'text', text: note }] : []), { type: 'tool_use', id: `tu_${id}`, name, input }] } });
    await sleep(ms);
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `tu_${id}`, is_error: false }] } });
  };
  await step('m1', 'Read', { file_path: 'brief.md' }, 300, 'Reading the brief first.');
  await step('m2', 'Grep', { pattern: 'shot 11' }, 300);
  await step('m3', 'Bash', { command: 'wc -l shots.md', description: 'Count the lines' }, Number(process.env.FAKE_SLOW_MS ?? 1500), 'Now revising shot 11.');
  text = 'Shot 11 revised: the door light is the only source.';
} else if (prompt.includes('ESCAPES')) text = `before ${ESC}[2J${ESC}[31mred${ESC}[0m ${FLIP}flipped after`;
out({ type: 'assistant', message: { id: 'msg_1', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text }] } });
out({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: session, usage: { input_tokens: 1, output_tokens: 1 } });
