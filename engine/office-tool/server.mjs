#!/usr/bin/env node
// The office tool server: the one thing every employee session has in common, whatever the vendor.
// It speaks MCP over stdio, has no dependencies, and only appends lines to an outbox file.
// The engine reads that file when the turn ends, checks every line again, and does the delivery.
//
//   OFFICE_EMPLOYEE  the caller's name
//   OFFICE_ALLOWED   JSON list of names the caller may message
//   OFFICE_OUTBOX    the file to append to
//   OFFICE_SOCKET    only for employees who ask before acting: where the office listens for such requests
//   OFFICE_RUN       the turn this session belongs to
//   OFFICE_SORT      only for whoever sorts sleeping chats: JSON list of the chats it may name
import { appendFileSync } from 'node:fs';
import { connect } from 'node:net';
import { createInterface } from 'node:readline';

const ME = process.env.OFFICE_EMPLOYEE || 'unknown';
const OUTBOX = process.env.OFFICE_OUTBOX || '';
let ALLOWED = [];
try { ALLOWED = JSON.parse(process.env.OFFICE_ALLOWED || '[]'); } catch { /* stays empty: nothing can be sent */ }

const TOOLS = [
  {
    name: 'send_message',
    description: 'Send a message to a colleague or your manager. The office delivers it after your turn; do not wait for '
      + 'the answer. Use it for anyone other than the person your final answer already goes to. Point to files by absolute path; never paste long content.',
    inputSchema: {
      type: 'object', required: ['to', 'kind', 'body'],
      properties: {
        to: { type: 'string', description: 'name of the recipient' },
        kind: { type: 'string', enum: ['instruction', 'report', 'question', 'answer', 'note'] },
        body: { type: 'string' },
        files: { type: 'array', items: { type: 'string' }, description: 'absolute paths the message refers to' },
      },
    },
  },
  {
    name: 'show_item',
    description: 'Show the owner something in the preview dock: an image, video, file, HTML page, link or short snippet.',
    inputSchema: {
      type: 'object', required: ['title', 'kind'],
      properties: {
        title: { type: 'string' },
        kind: { type: 'string', enum: ['image', 'video', 'snippet', 'link', 'html', 'file'] },
        path: { type: 'string', description: 'absolute path, for files' },
        url: { type: 'string', description: 'for links' },
        text: { type: 'string', description: 'for snippets, at most 40 lines' },
      },
    },
  },
  {
    name: 'request_review',
    description: 'Ask for a verdict on finished work before it goes further. The reviewer answers Approved, Approved with notes, or Rejected.',
    inputSchema: {
      type: 'object', required: ['title'],
      properties: {
        title: { type: 'string' },
        files: { type: 'array', items: { type: 'string' }, description: 'absolute paths to review' },
        reviewer: { type: 'string', description: 'name; leave out to ask your manager' },
      },
    },
  },
  {
    name: 'suggest_employee',
    description: 'Suggest to the owner that a piece of work gets its own employee: when it has grown past your job, deserves a '
      + 'conversation of its own, or has split into separate streams. The owner hires with one click and your brief becomes their first mail. '
      + 'Say in your answer that you suggested it, then carry on with what is yours. Do not wait for the hire.',
    inputSchema: {
      type: 'object', required: ['name', 'title', 'job', 'brief'],
      properties: {
        name: { type: 'string', description: 'a short name in lower case: letters, digits and "-", for example "set-dresser"' },
        title: { type: 'string', description: 'their job title' },
        job: { type: 'string', description: 'their standing job, in two or three sentences' },
        brief: { type: 'string', description: 'the hand-off: the goal, what is known so far, where the files are, what done looks like' },
        files: { type: 'array', items: { type: 'string' }, description: 'absolute paths the brief refers to, such as a hand-off note' },
        why: { type: 'string', description: 'one line: why this should not stay in your conversation' },
      },
    },
  },
];

// Sleeping chats that have gone unused for a long time are sorted by one employee (the orchestrator, or a project's
// manager). Only that session is given the list, and the engine checks every name again.
let SORT = [];
try { SORT = JSON.parse(process.env.OFFICE_SORT || '[]'); } catch { /* stays empty: the tool is not offered */ }
if (Array.isArray(SORT) && SORT.length) {
  const entry = {
    type: 'object', required: ['chat'],
    properties: { chat: { type: 'string', enum: SORT }, why: { type: 'string', description: 'a few words' } },
  };
  TOOLS.push({
    name: 'sort_chats',
    description: 'Sort chats that have been asleep and unused for a long time. keep: the ones the work will come back to '
      + '(a location, a character, a pipeline that is still part of the project); they stay asleep, whole, and are not asked about again. '
      + 'let_go: the rest; they are archived, nothing is deleted, and the owner can restore any of them. '
      + 'Leave out any you cannot judge. Then say in your answer what you sorted.',
    inputSchema: {
      type: 'object',
      properties: { keep: { type: 'array', items: entry }, let_go: { type: 'array', items: entry } },
    },
  });
}

// Claude Code calls this one itself, before a step that needs the owner's yes. The model never sees it.
// The question goes to the office over a connection opened from here, and the answer comes back on that same
// connection, so nothing an employee can write to disk can stand in for the owner's answer.
const SOCKET = process.env.OFFICE_SOCKET || '';
const APPROVE = {
  name: 'approve',
  description: 'Used by the office itself to ask the owner before a step that needs permission. Never call it.',
  inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } } },
};
if (SOCKET) TOOLS.push(APPROVE);

function askOwner(a) {
  const refuse = (message) => ({ behavior: 'deny', message });
  return new Promise((resolve) => {
    let buf = '';
    let done = false;
    const end = (v) => { if (!done) { done = true; resolve(v); sock.destroy(); } };
    const sock = connect(SOCKET);
    sock.setEncoding('utf8');
    sock.on('connect', () => sock.write(JSON.stringify({ type: 'approve', run: process.env.OFFICE_RUN || '', employee: ME, tool: a.tool_name || '', input: a.input || {} }) + '\n'));
    sock.on('data', (d) => {
      buf += d;
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      let ans;
      try { ans = JSON.parse(buf.slice(0, nl)); } catch { return end(refuse('The office gave no usable answer, so this was not allowed.')); }
      end(ans.behavior === 'allow' ? { behavior: 'allow', updatedInput: a.input || {} } : refuse(ans.message || 'The owner said no.'));
    });
    sock.on('error', () => end(refuse('The owner cannot be asked right now (the office is not listening), so this was not allowed. Say in your answer what you need.')));
    sock.on('close', () => end(refuse('The office closed before the owner answered, so this was not allowed.')));
  });
}

const text = (s, isError = false) => ({ content: [{ type: 'text', text: s }], isError });
const write = (line) => appendFileSync(OUTBOX, JSON.stringify({ ...line, from: ME, ts: Date.now() }) + '\n');

function call(name, a) {
  if (name === 'approve') return SOCKET ? askOwner(a).then((v) => text(JSON.stringify(v))) : text(JSON.stringify({ behavior: 'deny', message: 'Not allowed.' }));
  if (!OUTBOX) return text('The office is not reachable from this session.', true);
  if (name === 'send_message') {
    if (!a.to || !a.body) return text('Both "to" and "body" are needed.', true);
    if (!ALLOWED.includes(a.to)) return text(`Not sent: you (${ME}) may only message ${ALLOWED.join(', ') || 'nobody'}.`, true);
    write({ type: 'message', to: a.to, kind: a.kind || 'note', body: a.body, files: a.files || [] });
    return text(`Queued for ${a.to}. The office delivers it when your turn ends.`);
  }
  if (name === 'show_item') {
    if (!a.path && !a.url && !a.text) return text('Give a path, a url or text.', true);
    write({ type: 'item', title: a.title || 'Untitled', kind: a.kind || 'file', path: a.path, url: a.url, text: a.text });
    return text('Shown in the dock.');
  }
  if (name === 'request_review') {
    if (a.reviewer && !ALLOWED.includes(a.reviewer)) return text(`Not sent: you (${ME}) may only ask ${ALLOWED.join(', ') || 'nobody'}.`, true);
    write({ type: 'review', title: a.title || 'Review', files: a.files || [], reviewer: a.reviewer || null });
    return text('Review requested. You will be woken with the verdict.');
  }
  if (name === 'suggest_employee') {
    if (!a.name || !a.title || !a.job || !a.brief) return text('A name, a title, the job and a hand-off brief are all needed.', true);
    write({ type: 'suggest', name: a.name, title: a.title, job: a.job, brief: a.brief, files: a.files || [], why: a.why || '' });
    return text('Suggested to the owner. Say so in your answer, and carry on with what is yours. Do not wait for the hire.');
  }
  if (name === 'sort_chats') {
    if (!Array.isArray(SORT) || !SORT.length) return text('There is nothing to sort right now.', true);
    const pick = (v) => (Array.isArray(v) ? v : []).filter((x) => x && typeof x === 'object' && typeof x.chat === 'string');
    const keep = pick(a.keep), letGo = pick(a.let_go);
    const unknown = [...keep, ...letGo].map((x) => x.chat).filter((c) => !SORT.includes(c));
    if (unknown.length) return text(`Not sorted: ${unknown.join(', ')} ${unknown.length === 1 ? 'is' : 'are'} not on the list. The chats you may name: ${SORT.join(', ')}.`, true);
    if (!keep.length && !letGo.length) return text('Name at least one chat under keep or let_go.', true);
    const both = keep.map((x) => x.chat).filter((c) => letGo.some((y) => y.chat === c));
    if (both.length) return text(`${both.join(', ')} ${both.length === 1 ? 'is' : 'are'} under both keep and let_go. Choose one.`, true);
    write({ type: 'sort', keep: keep.map((x) => ({ chat: x.chat, why: String(x.why || '') })), let_go: letGo.map((x) => ({ chat: x.chat, why: String(x.why || '') })) });
    return text(`Noted: ${keep.length} kept, ${letGo.length} let go. It takes effect when your turn ends. Say in your answer which, in a line or two.`);
  }
  return text(`Unknown tool ${name}`, true);
}

const reply = (id, body) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\n');

createInterface({ input: process.stdin }).on('line', (line) => {
  let req;
  try { req = JSON.parse(line); } catch { return; }
  if (req.id === undefined || req.id === null) return;           // a notification
  const p = req.params || {};
  try {
    if (req.method === 'initialize') {
      reply(req.id, { result: { protocolVersion: p.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'office', version: '0.1.0' } } });
    } else if (req.method === 'tools/list') {
      reply(req.id, { result: { tools: TOOLS } });
    } else if (req.method === 'tools/call') {
      Promise.resolve(call(p.name, p.arguments || {}))
        .then((result) => reply(req.id, { result }), (err) => reply(req.id, { result: text(`The office tool failed: ${err}`, true) }));
    } else if (req.method === 'ping') {
      reply(req.id, { result: {} });
    } else {
      reply(req.id, { error: { code: -32601, message: `no method ${req.method}` } });
    }
  } catch (err) {
    reply(req.id, { result: text(`The office tool failed: ${err}`, true) });
  }
});
