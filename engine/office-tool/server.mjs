#!/usr/bin/env node
// The office tool server: the one thing every employee session has in common, whatever the vendor.
// It speaks MCP over stdio, has no dependencies, and only appends lines to an outbox file.
// The engine reads that file when the turn ends, checks every line again, and does the delivery.
//
//   OFFICE_EMPLOYEE  the caller's name
//   OFFICE_ALLOWED   JSON list of names the caller may message
//   OFFICE_OUTBOX    the file to append to
import { appendFileSync } from 'node:fs';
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
];

const text = (s, isError = false) => ({ content: [{ type: 'text', text: s }], isError });
const write = (line) => appendFileSync(OUTBOX, JSON.stringify({ ...line, from: ME, ts: Date.now() }) + '\n');

function call(name, a) {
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
      reply(req.id, { result: call(p.name, p.arguments || {}) });
    } else if (req.method === 'ping') {
      reply(req.id, { result: {} });
    } else {
      reply(req.id, { error: { code: -32601, message: `no method ${req.method}` } });
    }
  } catch (err) {
    reply(req.id, { result: text(`The office tool failed: ${err}`, true) });
  }
});
