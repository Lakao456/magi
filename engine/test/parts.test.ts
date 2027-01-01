// The small parts on their own: the office tool server (a real process, no model) and the command lines we build.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import type { TurnRequest } from '../src/adapters/adapter.ts';
import { classifyError } from '../src/adapters/adapter.ts';
import { claudeArgs } from '../src/adapters/claude.ts';
import { codexArgs } from '../src/adapters/codex.ts';
import { loadConfig, toolServerPath } from '../src/config.ts';
import { buildWakeUp } from '../src/handbook.ts';
import type { Employee, Message } from '../src/types.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'office-parts-'));

const employee = (over: Partial<Employee> = {}): Employee => ({
  id: 'emp_1', projectId: 'prj_1', name: 'writer', title: 'Writer', description: '', vendor: 'claude', model: 'sonnet', effort: 'medium',
  managerId: null, profile: 'lean', permission: 'edit', vaultWrite: false, status: 'idle', statusNote: null, sessionId: null,
  sessionTurns: 0, dailyCallBudget: 0, failStreak: 0, directLines: [], createdAt: 0, ...over,
});

const request = (over: Partial<TurnRequest> = {}): TurnRequest => ({
  employee: employee(), prompt: 'THE PROMPT', handbook: 'THE HANDBOOK', sessionId: null, cwd: '/work', addDirs: ['/vault'], writableDirs: [],
  runDir: tmp(), toolEnv: { OFFICE_EMPLOYEE: 'writer', OFFICE_ALLOWED: '["lead"]', OFFICE_OUTBOX: '/x/outbox.jsonl' },
  toolServerPath: '/srv/server.mjs', timeoutMs: 1000, signal: new AbortController().signal, ...over,
});

test('the tool server lists its tools, queues an allowed message and refuses the rest', async () => {
  const dir = tmp();
  const outbox = join(dir, 'outbox.jsonl');
  writeFileSync(outbox, '');
  const child = spawn(process.execPath, [toolServerPath()], {
    env: { ...process.env, OFFICE_EMPLOYEE: 'writer', OFFICE_ALLOWED: '["lead","critic"]', OFFICE_OUTBOX: outbox },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const replies = new Map<number, (v: any) => void>();
  createInterface({ input: child.stdout }).on('line', (line) => { const r = JSON.parse(line); replies.get(r.id)?.(r); });
  let id = 0;
  const rpc = (method: string, params: object = {}) => new Promise<any>((resolve) => {
    id += 1;
    replies.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  try {
    const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
    assert.equal(init.result.serverInfo.name, 'office');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const list = await rpc('tools/list');
    assert.deepEqual(list.result.tools.map((t: { name: string }) => t.name), ['send_message', 'show_item', 'request_review']);

    const ok = await rpc('tools/call', { name: 'send_message', arguments: { to: 'critic', kind: 'question', body: 'Is it good?', files: ['/a.md'] } });
    assert.equal(ok.result.isError, false);
    const no = await rpc('tools/call', { name: 'send_message', arguments: { to: 'ceo', kind: 'note', body: 'hello' } });
    assert.equal(no.result.isError, true);
    assert.match(no.result.content[0].text, /may only message lead, critic/);
    await rpc('tools/call', { name: 'show_item', arguments: { title: 'Plan', kind: 'file', path: '/a.md' } });
    await rpc('tools/call', { name: 'request_review', arguments: { title: 'Draft' } });
    const bad = await rpc('tools/call', { name: 'request_review', arguments: { title: 'Draft', reviewer: 'ceo' } });
    assert.equal(bad.result.isError, true);

    const lines = readFileSync(outbox, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(lines.map((l) => l.type), ['message', 'item', 'review']);
    assert.equal(lines[0].to, 'critic');
    assert.equal(lines[0].from, 'writer');
  } finally {
    child.kill();
  }
});

test('claude: the prompt follows -p, lean sessions are confined, shared folders are read-only unless allowed', () => {
  const lean = claudeArgs(request(), 'new-id');
  assert.equal(lean[0], '-p');
  assert.equal(lean[1], 'THE PROMPT');
  for (const flag of ['--restricted', '--strict-mcp-config', '--disable-slash-commands']) assert.ok(lean.includes(flag), flag);
  assert.equal(lean[lean.indexOf('--tools') + 1], 'Read,Glob,Grep,Write,Edit');
  assert.ok(!lean.join(' ').includes('Bash'), 'no command tool in phase 1');
  const settings = JSON.parse(lean[lean.indexOf('--settings') + 1]);
  assert.deepEqual(settings.permissions.deny, ['Edit(//vault/**)', 'Write(//vault/**)']);
  assert.deepEqual(lean.slice(lean.indexOf('--session-id'), lean.indexOf('--session-id') + 2), ['--session-id', 'new-id']);
  assert.deepEqual(lean.slice(-2), ['--add-dir', '/vault']);
  assert.equal(lean[lean.indexOf('--append-system-prompt') + 1], 'THE HANDBOOK');

  const resumed = claudeArgs(request({ sessionId: 'abc', writableDirs: ['/vault'], claudeSettings: { hooks: { PreToolUse: [] } } }), 'unused');
  assert.deepEqual(resumed.slice(resumed.indexOf('--resume'), resumed.indexOf('--resume') + 2), ['--resume', 'abc']);
  const s2 = JSON.parse(resumed[resumed.indexOf('--settings') + 1]);
  assert.equal(s2.permissions, undefined, 'nothing is denied when the folder is writable');
  assert.ok(s2.hooks, 'the owner\'s guard hook travels with every lean session');

  const critic = claudeArgs(request({ employee: employee({ permission: 'read_only' }) }), 'x');
  assert.equal(critic[critic.indexOf('--tools') + 1], 'Read,Glob,Grep');
});

test('codex: sandbox and folder come before "resume", the tool server is pre-approved', () => {
  const first = codexArgs(request({ employee: employee({ vendor: 'codex', model: 'gpt-6-luna', permission: 'read_only' }) }), '/run/last.txt');
  assert.deepEqual(first.slice(0, 5), ['exec', '-s', 'read-only', '-C', '/work']);
  assert.ok(!first.includes('resume'));
  assert.ok(first.includes('mcp_servers.office.default_tools_approval_mode="approve"'));
  assert.ok(first.includes('--ignore-user-config'));
  assert.match(first.at(-1)!, /^\[Office handbook[^\n]*\nTHE HANDBOOK\n\nTHE PROMPT$/);
  assert.ok(first.some((a) => a.startsWith('mcp_servers.office.env={OFFICE_EMPLOYEE="writer"')));

  const later = codexArgs(request({ employee: employee({ vendor: 'codex', model: 'gpt-6-luna' }), sessionId: 'thread-1', writableDirs: ['/vault'] }), '/run/last.txt');
  assert.deepEqual(later.slice(0, 8), ['exec', '-s', 'workspace-write', '-C', '/work', '--add-dir', '/vault', 'resume']);
  assert.deepEqual(later.slice(-2), ['thread-1', 'THE PROMPT']);
});

test('failures are sorted into the kinds the office treats differently', () => {
  assert.equal(classifyError('Not logged in · Please run /login'), 'auth');
  assert.equal(classifyError("You've hit your usage limit. Try again at 4pm."), 'limit');
  assert.equal(classifyError('The model gpt-x is not supported when using Codex with a ChatGPT account'), 'model');
  assert.equal(classifyError('request timed out'), 'timeout');
  assert.equal(classifyError('something else entirely'), 'other');
});

test('the wake-up text says where the final answer goes', () => {
  const m = (over: Partial<Message>): Message => ({
    id: 'm', fromId: 'emp_lead', toId: 'emp_1', kind: 'instruction', body: 'Write it.', files: ['/a.md'], threadId: 't', replyTo: null, depth: 1,
    state: 'delivered', attempts: 1, runId: 'r', originRunId: null, guardId: null, note: null, auto: false, passive: false, createdAt: 0,
    deliveredAt: 0, handledAt: null, nudgedAt: null, escalatedAt: null, ...over,
  });
  const nameOf = (id: string) => (id === 'emp_lead' ? 'lead' : id);
  const a = buildWakeUp({ batch: [m({})], nameOf, target: { to: 'employee', name: 'lead', as: 'a report' }, retry: false, fresh: false });
  assert.match(a, /^Office mail \(1 message\)\n\n\[1\] instruction from lead, \d\d:\d\d\nWrite it\.\nFiles: \/a\.md\n\nYour final answer this turn is delivered to lead as a report\./);
  const b = buildWakeUp({ batch: [m({ kind: 'report' }), m({ kind: 'note' })], nameOf, target: { to: 'nobody', manager: 'lead' }, retry: true, fresh: false });
  assert.match(b, /2 messages, oldest first/);
  assert.match(b, /not delivered to anyone/);
  assert.match(b, /cut off/);
});

test('a config file changes one number without losing the rest', () => {
  const home = tmp();
  writeFileSync(join(home, 'config.json'), JSON.stringify({ maxConcurrent: { codex: 1 }, roundCap: 5, claudeSettings: { hooks: {} } }));
  const c = loadConfig(home);
  assert.deepEqual(c.maxConcurrent, { claude: 2, codex: 1 });
  assert.equal(c.roundCap, 5);
  assert.equal(c.chainLimit, 8);
  assert.deepEqual(c.claudeSettings, { hooks: {} });
});
