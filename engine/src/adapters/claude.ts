// Claude Code, driven headless: one process per turn, resumed by conversation id.
// Every flag here was checked against claude 2.1.295 on 1 Jan 2027.
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Permission } from '../types.ts';
import { classifyError, emptyUsage } from './adapter.ts';
import type { Adapter, SelfTest, TurnRequest, TurnResult } from './adapter.ts';
import { capture, runProc } from './proc.ts';

const BIN = process.env.AGENT_OFFICE_CLAUDE_BIN || 'claude';

/** Built-in tools by permission level. Commands (Bash) stay off until approvals exist in the window. */
const TOOLS: Record<Permission, string[]> = {
  read_only: ['Read', 'Glob', 'Grep'],
  edit: ['Read', 'Glob', 'Grep', 'Write', 'Edit'],
  edit_run: ['Read', 'Glob', 'Grep', 'Write', 'Edit'],
};
export const OFFICE_TOOLS = ['mcp__office__send_message', 'mcp__office__show_item', 'mcp__office__request_review'];

type Json = Record<string, any>;

function summarize(input: Json | undefined): string {
  if (!input) return '';
  const v = input.file_path ?? input.path ?? input.pattern ?? input.command ?? input.to ?? input.title;
  return String(v ?? JSON.stringify(input)).slice(0, 120);
}

/** Folders the employee may read but not change become deny rules for the file-editing tools. */
function denyRules(req: TurnRequest): string[] {
  const readOnly = req.addDirs.filter((d) => !req.writableDirs.includes(d));
  return readOnly.flatMap((d) => [`Edit(/${d}/**)`, `Write(/${d}/**)`]);
}

export function claudeArgs(req: TurnRequest, newSessionId: string): string[] {
  const e = req.employee;
  const mcpPath = join(req.runDir, 'claude_mcp.json');
  writeFileSync(mcpPath, JSON.stringify({
    mcpServers: { office: { command: process.execPath, args: [req.toolServerPath], env: req.toolEnv } },
  }));
  // The prompt must sit right after -p: several options below take a list and would swallow it.
  const args = ['-p', req.prompt, '--output-format', 'stream-json', '--verbose', '--model', e.model];
  if (e.effort) args.push('--effort', e.effort);
  args.push('--permission-mode', 'dontAsk', '--mcp-config', mcpPath);
  if (e.profile === 'full') {
    // The owner's whole Claude Code setup, plus the office tools.
    args.push('--allowedTools', OFFICE_TOOLS.join(','));
  } else {
    const tools = TOOLS[e.permission];
    const settings: Json = { ...(req.claudeSettings ?? {}) };
    const deny = denyRules(req);
    if (deny.length) settings.permissions = { ...(settings.permissions ?? {}), deny: [...(settings.permissions?.deny ?? []), ...deny] };
    args.push(
      '--restricted',                 // no user settings, no command tools, file tools confined to the working folders
      '--strict-mcp-config',          // only the office tool server
      '--disable-slash-commands',     // no skills listing
      '--tools', tools.join(','),
      '--allowedTools', [...tools, ...OFFICE_TOOLS].join(','),
      '--settings', JSON.stringify(settings),
    );
  }
  args.push('--append-system-prompt', req.handbook);
  args.push(...(req.sessionId ? ['--resume', req.sessionId] : ['--session-id', newSessionId]));
  if (req.addDirs.length) args.push('--add-dir', ...req.addDirs);
  return args;
}

export class ClaudeAdapter implements Adapter {
  readonly vendor = 'claude' as const;

  async runTurn(req: TurnRequest): Promise<TurnResult> {
    const newId = randomUUID();
    const args = claudeArgs(req, newId);
    let sawInit = false;
    let sessionId: string | null = null;
    let result: Json | null = null;
    let lastUsage: Json | null = null;
    let plan: TurnResult['plan'];
    const seen = new Set<string>();

    const proc = await runProc(BIN, args, {
      cwd: req.cwd, timeoutMs: req.timeoutMs, signal: req.signal,
      onLine: (line) => {
        req.onEvent?.({ type: 'raw', line });
        let ev: Json;
        try { ev = JSON.parse(line); } catch { return; }
        if (ev.type === 'system' && ev.subtype === 'init') {
          sawInit = true;
          sessionId = ev.session_id ?? null;
          if (sessionId) req.onEvent?.({ type: 'session', sessionId });
        } else if (ev.type === 'assistant' && ev.message) {
          if (ev.message.id) seen.add(ev.message.id);
          if (ev.message.usage) lastUsage = ev.message.usage;
          for (const b of ev.message.content ?? []) {
            if (b.type === 'text' && b.text) req.onEvent?.({ type: 'text', text: b.text });
            if (b.type === 'tool_use') req.onEvent?.({ type: 'step', phase: 'start', tool: b.name, summary: summarize(b.input) });
          }
        } else if (ev.type === 'user' && Array.isArray(ev.message?.content)) {
          for (const b of ev.message.content) {
            if (b.type === 'tool_result') req.onEvent?.({ type: 'step', phase: 'end', tool: '', summary: '', ok: !b.is_error });
          }
        } else if (ev.type === 'rate_limit_event' && ev.rate_limit_info) {
          const i = ev.rate_limit_info;
          const win = i.unifiedWindows?.[i.rateLimitType] ?? Object.values(i.unifiedWindows ?? {})[0] as Json | undefined;
          plan = {
            utilization: typeof win?.utilization === 'number' ? win.utilization : null,
            resetsAt: typeof i.resetsAt === 'number' ? i.resetsAt * 1000 : null,
            status: i.status ?? null,
          };
          req.onEvent?.({ type: 'plan', ...plan });
        } else if (ev.type === 'result') {
          result = ev;
        }
      },
    });

    const usage = emptyUsage();
    const r = result as Json | null;
    if (r?.usage) {
      usage.inputTokens = r.usage.input_tokens ?? 0;
      usage.cacheRead = r.usage.cache_read_input_tokens ?? 0;
      usage.cacheWrite = r.usage.cache_creation_input_tokens ?? 0;
      usage.outputTokens = r.usage.output_tokens ?? 0;
      usage.listCostUsd = typeof r.total_cost_usd === 'number' ? r.total_cost_usd : null;
    }
    const lu = lastUsage as Json | null;
    if (lu) usage.contextTokens = (lu.input_tokens ?? 0) + (lu.cache_read_input_tokens ?? 0) + (lu.cache_creation_input_tokens ?? 0);
    usage.requests = seen.size || null;

    const base = { sessionId: sawInit ? sessionId : null, usage, plan, durationMs: proc.durationMs };
    if (proc.ended === 'stopped') return { ...base, ok: false, text: '', error: { kind: 'stopped', message: 'stopped' } };
    if (proc.ended === 'timeout') return { ...base, ok: false, text: '', error: { kind: 'timeout', message: `no answer in ${Math.round(req.timeoutMs / 1000)} s` } };

    if (r && !r.is_error && r.subtype === 'success') {
      return { ...base, ok: true, text: String(r.result ?? '') };
    }
    const message = String(r?.result || r?.subtype || proc.stderr.trim().slice(-600) || `claude ended with no result (exit ${proc.code})`);
    const limited = plan?.status && plan.status !== 'allowed' && plan.status !== 'allowed_warning';
    const kind = limited ? 'limit' : r ? classifyError(message) : proc.code === 0 ? 'format' : classifyError(message);
    const sessionLost = !!req.sessionId && /no conversation found|session.*(not found|does not exist)/i.test(message + proc.stderr);
    return {
      ...base, ok: false, text: '', sessionLost,
      error: { kind, message, ...(kind === 'limit' && plan?.resetsAt ? { resetAt: plan.resetsAt } : {}) },
    };
  }

  async selfTest(): Promise<SelfTest> {
    const v = await capture(BIN, ['--version']);
    if (v.code !== 0) return { ok: false, version: null, state: 'broken', detail: `claude not found or not runnable: ${v.out.slice(0, 200)}` };
    const version = v.out.split('\n')[0].trim();
    let init = false;
    let result: Json | null = null;
    let plan: SelfTest['plan'];
    const proc = await runProc(BIN, ['-p', 'Reply with the single word ok.', '--output-format', 'stream-json', '--verbose',
      '--model', 'haiku', '--restricted', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--disable-slash-commands',
      '--tools', 'Read', '--permission-mode', 'dontAsk', '--no-session-persistence'], {
      cwd: process.cwd(), timeoutMs: 120000,
      onLine: (line) => {
        let ev: Json;
        try { ev = JSON.parse(line); } catch { return; }
        if (ev.type === 'system' && ev.subtype === 'init' && ev.session_id) init = true;
        if (ev.type === 'rate_limit_event' && ev.rate_limit_info) {
          const i = ev.rate_limit_info;
          const win = Object.values(i.unifiedWindows ?? {})[0] as Json | undefined;
          plan = { utilization: win?.utilization ?? null, resetsAt: i.resetsAt ? i.resetsAt * 1000 : null, status: i.status ?? null };
        }
        if (ev.type === 'result') result = ev;
      },
    });
    const r = result as Json | null;
    if (r && !r.is_error && init && typeof r.result === 'string' && r.usage && typeof r.session_id === 'string') {
      return { ok: true, version, state: 'ok', detail: `answered "${r.result.trim().slice(0, 20)}" in ${Math.round(proc.durationMs / 1000)} s`, plan };
    }
    const message = String(r?.result || proc.stderr.trim().slice(-300) || `no usable answer (exit ${proc.code})`);
    const kind = classifyError(message);
    const state = kind === 'auth' ? 'signed_out' : kind === 'limit' ? 'limited' : 'broken';
    return { ok: false, version, state, detail: r && init ? message : `output not as expected: ${message}`, plan };
  }
}
