// Codex, driven headless: "codex exec --json", one process per turn, resumed by thread id.
// Checked against codex-cli 0.169.0-alpha.11.1 on 1 Jan 2027. This program is an alpha that updates with the
// ChatGPT app, so the self-test below runs at every launch.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { classifyError, emptyUsage, lastWords, timeoutText } from './adapter.ts';
import type { Adapter, SelfTest, TurnRequest, TurnResult } from './adapter.ts';
import { fromEnv } from '../config.ts';
import { capture, runProc } from './proc.ts';

const BIN = fromEnv('CODEX_BIN') || 'codex';
type Json = Record<string, any>;
/** A TOML basic string. JSON escaping is a subset of TOML's. */
const q = (s: string) => JSON.stringify(s);

export function codexArgs(req: TurnRequest, lastPath: string): string[] {
  const e = req.employee;
  const bypass = e.permission === 'bypass';
  const sandbox = e.permission === 'read_only' ? 'read-only' : 'workspace-write';
  // Sandbox, working root and extra writable folders belong to "exec" itself and must come before "resume".
  // "Act without asking" is Codex's own switch for it: no sandbox and no approvals.
  const pre = bypass ? ['exec', '--dangerously-bypass-approvals-and-sandbox', '-C', req.cwd] : ['exec', '-s', sandbox, '-C', req.cwd];
  if (!bypass && sandbox === 'workspace-write') for (const d of req.writableDirs) pre.push('--add-dir', d);
  const env = Object.entries(req.toolEnv).map(([k, v]) => `${k}=${q(v)}`).join(',');
  const flags = [
    '--skip-git-repo-check', '--json', '-o', lastPath,
    '--ignore-user-config',                       // the owner's config names a model the plan rejects from the CLI
    '-m', e.model,
    '-c', `model_reasoning_effort=${q(e.effort || 'medium')}`,
    '-c', `mcp_servers.office.command=${q(process.execPath)}`,
    '-c', `mcp_servers.office.args=[${q(req.toolServerPath)}]`,
    '-c', `mcp_servers.office.env={${env}}`,
    // Without this, headless Codex refuses every call to the tool server ("requires approval").
    '-c', 'mcp_servers.office.default_tools_approval_mode="approve"',
  ];
  // Codex has no system-prompt flag we have verified, so a new conversation starts with the handbook.
  const prompt = req.sessionId ? req.prompt : `[Office handbook — read once, it stays true]\n${req.handbook}\n\n${req.prompt}`;
  return req.sessionId ? [...pre, 'resume', ...flags, req.sessionId, prompt] : [...pre, ...flags, prompt];
}

export class CodexAdapter implements Adapter {
  readonly vendor = 'codex' as const;

  async runTurn(req: TurnRequest): Promise<TurnResult> {
    const last = join(req.runDir, 'codex_last.txt');
    rmSync(last, { force: true });
    let sessionId: string | null = req.sessionId;
    let started = false;
    let failure: string | null = null;
    let lastText = '';
    const usage = emptyUsage();

    const proc = await runProc(BIN, codexArgs(req, last), {
      cwd: req.cwd, timeoutMs: req.timeoutMs, quietMs: req.quietMs, signal: req.signal,
      onLine: (line) => {
        req.onEvent?.({ type: 'raw', line });
        let ev: Json;
        try { ev = JSON.parse(line); } catch { return; }
        const it: Json | undefined = ev.item;
        if (ev.type === 'thread.started' && ev.thread_id) {
          started = true;
          sessionId = ev.thread_id;
          req.onEvent?.({ type: 'session', sessionId: ev.thread_id });
        } else if (ev.type === 'item.started' && it) {
          if (it.type === 'command_execution') req.onEvent?.({ type: 'step', phase: 'start', tool: 'shell', summary: String(it.command ?? '').slice(0, 120) });
          if (it.type === 'mcp_tool_call') req.onEvent?.({ type: 'step', phase: 'start', tool: `${it.server}.${it.tool}`, summary: '' });
        } else if (ev.type === 'item.completed' && it) {
          if (it.type === 'agent_message' && it.text) { lastText = it.text; req.onEvent?.({ type: 'text', text: it.text }); }
          if (it.type === 'command_execution') req.onEvent?.({ type: 'step', phase: 'end', tool: 'shell', summary: '', ok: it.exit_code === 0 });
          if (it.type === 'mcp_tool_call') req.onEvent?.({ type: 'step', phase: 'end', tool: `${it.server}.${it.tool}`, summary: '', ok: it.status === 'completed' && !it.error });
          if (it.type === 'file_change') req.onEvent?.({ type: 'step', phase: 'end', tool: 'edit', summary: JSON.stringify(it.changes ?? '').slice(0, 120), ok: true });
        } else if (ev.type === 'turn.completed' && ev.usage) {
          const u = ev.usage;
          usage.cacheRead = u.cached_input_tokens ?? 0;
          usage.inputTokens = Math.max(0, (u.input_tokens ?? 0) - usage.cacheRead);
          usage.cacheWrite = u.cache_write_input_tokens ?? 0;
          usage.outputTokens = u.output_tokens ?? 0;
        } else if (ev.type === 'turn.failed') {
          failure = String(ev.error?.message ?? 'turn failed');
        } else if (ev.type === 'error') {
          failure = String(ev.message ?? 'error');
        }
      },
    });

    // turn.completed carries the conversation's running totals (seen live: 58k, 73k, 105k, 137k over four turns).
    const base = { sessionId, usage, usageIsRunningTotal: true, durationMs: proc.durationMs };
    if (proc.ended === 'stopped') return { ...base, ok: false, text: '', error: { kind: 'stopped', message: 'stopped' } };
    if (proc.ended === 'timeout' || proc.ended === 'quiet') return { ...base, ok: false, text: '', error: { kind: 'timeout', message: timeoutText(proc.ended, req) } };
    if (proc.missing) return { ...base, ok: false, text: '', error: { kind: 'missing', message: 'The codex program was not found on this Mac.' } };
    const text = (existsSync(last) ? readFileSync(last, 'utf8') : lastText).trim();
    const f = failure as string | null;
    if (!f && text) return { ...base, ok: true, text };

    const tail = proc.stderr.trim().slice(-600);
    const message = f ?? (lastWords(tail) || `codex returned nothing (exit ${proc.code})`);
    const kind = f || proc.code !== 0 ? classifyError(f ?? (tail || message)) : 'format';
    const sessionLost = !!req.sessionId && !started && /no (such )?(session|thread|rollout|conversation)|not found/i.test(message);
    return { ...base, ok: false, text: '', sessionLost, error: { kind, message } };
  }

  async selfTest(): Promise<SelfTest> {
    const v = await capture(BIN, ['--version']);
    if (v.code !== 0) {
      return v.missing ? { ok: false, version: null, state: 'missing', detail: 'The codex program was not found on this Mac.' }
        : { ok: false, version: null, state: 'broken', detail: `codex could not be run: ${lastWords(v.out, 200)}` };
    }
    const version = v.out.split('\n')[0].trim();
    const model = fromEnv('CODEX_TEST_MODEL') || 'gpt-6-luna';
    let thread = false;
    let done = false;
    let text = '';
    let failure: string | null = null;
    const proc = await runProc(BIN, ['exec', '-s', 'read-only', '--skip-git-repo-check', '--json', '--ignore-user-config', '--ephemeral',
      '-m', model, '-c', 'model_reasoning_effort="low"', 'Reply with the single word ok.'], {
      cwd: process.cwd(), timeoutMs: 120000,
      onLine: (line) => {
        let ev: Json;
        try { ev = JSON.parse(line); } catch { return; }
        if (ev.type === 'thread.started' && ev.thread_id) thread = true;
        if (ev.type === 'turn.completed' && ev.usage) done = true;
        if (ev.type === 'item.completed' && ev.item?.type === 'agent_message') text = ev.item.text ?? '';
        if (ev.type === 'turn.failed') failure = String(ev.error?.message ?? 'turn failed');
        if (ev.type === 'error') failure = String(ev.message ?? 'error');
      },
    });
    const f = failure as string | null;
    if (thread && done && text && !f) {
      return { ok: true, version, state: 'ok', detail: `answered "${text.trim().slice(0, 20)}" in ${Math.round(proc.durationMs / 1000)} s (model ${model})` };
    }
    const tail = proc.stderr.trim().slice(-300);
    const message = f ?? (lastWords(tail) || `no usable answer (exit ${proc.code})`);
    const kind = classifyError(f ?? (tail || message));
    const state = kind === 'auth' ? 'signed_out' : kind === 'limit' ? 'limited' : 'broken';
    return { ok: false, version, state, detail: f ? message : `output not as expected: ${message}` };
  }
}
