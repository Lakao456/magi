// Claude Code, driven headless: one process per turn, resumed by conversation id.
// Every flag here was checked against claude 2.1.295 on 1 Jan 2027.
import { randomUUID } from 'node:crypto';
import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Employee, Permission } from '../types.ts';
import { classifyError, emptyUsage, lastWords, timeoutText } from './adapter.ts';
import { fromEnv } from '../config.ts';
import type { Adapter, SelfTest, TurnRequest, TurnResult } from './adapter.ts';
import { capture, runProc } from './proc.ts';

const BIN = fromEnv('CLAUDE_BIN') || 'claude';

/** Built-in tools by permission level. Commands (Bash) stay off until approvals exist in the window. */
const TOOLS: Record<Permission, string[]> = {
  read_only: ['Read', 'Glob', 'Grep'],
  edit: ['Read', 'Glob', 'Grep', 'Write', 'Edit'],
  edit_run: ['Read', 'Glob', 'Grep', 'Write', 'Edit'],
  bypass: ['Read', 'Glob', 'Grep', 'Write', 'Edit'],   // not used to cut anything down: see "bypass" below
};
// sort_chats is only offered to whoever the office asks to sort sleeping chats (OFFICE_SORT), and the office checks each name again.
export const OFFICE_TOOLS = ['mcp__office__send_message', 'mcp__office__show_item', 'mcp__office__request_review', 'mcp__office__suggest_employee', 'mcp__office__sort_chats'];
const GATE = 'mcp__office__approve';

/**
 * Someone with the owner's whole setup and the "ask before acting" right: edits in its own folders go through,
 * and every other step that needs permission (a command, another tool, a file elsewhere) is put to the owner.
 */
export const asksOwner = (e: Pick<Employee, 'vendor' | 'profile' | 'permission'>) => e.vendor === 'claude' && e.profile === 'full' && e.permission === 'edit_run';

/** A whole tool, by name. Remembered permissions are never patterns: a pattern could mean more than the owner saw. */
export const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,120}$/;
/** These are asked about every time, whatever was remembered: what they do depends entirely on their input. */
export const ALWAYS_ASK = new Set(['Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'PowerShell']);

type Json = Record<string, any>;

function summarize(input: Json | undefined): string {
  if (!input) return '';
  const v = input.file_path ?? input.path ?? input.pattern ?? input.command ?? input.to ?? input.title;
  return String(v ?? JSON.stringify(input)).slice(0, 120);
}

/** Characters that mean something inside a permission rule. A folder with one of these cannot be fenced off safely. */
export const RULE_UNSAFE = /[*?[\]{}()!\\\n\r]/;

/** Every spelling of a folder that the vendor might resolve it to: as given, without a trailing slash, the real path behind links, and that path as the disk spells it. */
export function spellings(dir: string): string[] {
  const out = new Set<string>();
  const trim = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p);
  out.add(trim(dir));
  try { out.add(trim(realpathSync(dir))); } catch { /* not on disk: the given spelling is all there is */ }
  // The system's own answer also gives the letter case the disk uses, which matters where "Folder" and "folder" are one place.
  try { out.add(trim(realpathSync.native(dir))); } catch { /* as above */ }
  return [...out];
}

/** Folders the employee may read but not change become deny rules for the file-editing tools. */
export function denyRules(req: Pick<TurnRequest, 'addDirs' | 'writableDirs'>): string[] {
  const writable = new Set(req.writableDirs.flatMap(spellings));
  const rules = new Set<string>();
  for (const dir of req.addDirs) {
    const all = spellings(dir);
    if (all.some((p) => writable.has(p))) continue;
    for (const p of all) {
      // createProject refuses such folders; if one gets here anyway, fail closed rather than write a rule that means something else.
      if (RULE_UNSAFE.test(p)) throw new Error(`The shared folder "${p}" has a character that cannot be used in a read-only rule. Rename it or allow editing.`);
      rules.add(`Edit(/${p}/**)`);
      rules.add(`Write(/${p}/**)`);
    }
  }
  return [...rules];
}

export function claudeArgs(req: TurnRequest, newSessionId: string): string[] {
  const e = req.employee;
  const mcpPath = join(req.runDir, 'claude_mcp.json');
  writeFileSync(mcpPath, JSON.stringify({
    mcpServers: { office: { command: process.execPath, args: [req.toolServerPath], env: req.toolEnv } },
  }));
  // A conversation carried over from outside has its own first instructions, so the handbook rides in with the first mail.
  const prompt = !req.sessionId && req.forkFrom
    ? `[This conversation now continues inside the Magi app. What came before still stands. Office handbook, read once, it stays true]\n${req.handbook}\n\n${req.prompt}`
    : req.prompt;
  // The prompt must sit right after -p: several options below take a list and would swallow it.
  const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--model', e.model];
  if (e.effort) args.push('--effort', e.effort);
  const tools = TOOLS[e.permission];
  // "Act without asking" means Claude Code's own bypass mode with the owner's whole setup: it is never the cut-down one.
  const bypass = e.permission === 'bypass';
  const full = e.profile === 'full' || bypass;
  const lookOnly = full && e.permission === 'read_only';
  const deny = [...denyRules(req), ...(req.protect ?? [])];
  // With the owner's whole setup come the owner's own "always allow" rules. For someone who may only read, the tools
  // that change things are refused by name, which outranks any such rule.
  if (lookOnly) deny.push('Edit', 'Write', 'NotebookEdit', 'Bash', ...(process.platform === 'win32' ? ['PowerShell'] : []));
  // The office's own safeguards (a hook that guards a folder, say) go to every employee, whichever setup they have.
  const settings: Json = { ...(req.claudeSettings ?? {}) };
  if (deny.length) settings.permissions = { ...(settings.permissions ?? {}), deny: [...(settings.permissions?.deny ?? []), ...deny] };
  if (full) {
    // The owner's whole Claude Code setup (their settings, hooks, tool servers and skills), plus the office tools.
    // Reading is free and edits inside its own folders go through. Whatever the owner's own settings allow stays allowed.
    // Every other step that needs permission is refused, or, for someone who asks before acting, waits for the owner's yes.
    // Someone who acts without asking is not asked about anything. The rules above that refuse (the office's own files,
    // folders it may only read) are still handed over and still hold for the file tools; a command can get around them.
    const ask = asksOwner(e);
    args.push('--permission-mode', lookOnly ? 'dontAsk' : bypass ? 'bypassPermissions' : 'acceptEdits', '--mcp-config', mcpPath);
    // Read-only means read-only: the three reading tools and the office's own, nothing from other tool servers.
    if (lookOnly) args.push('--tools', TOOLS.read_only.join(','), '--strict-mcp-config');
    if (ask) args.push('--permission-prompt-tool', GATE);
    if (!bypass) args.push('--allowedTools', [...TOOLS.read_only, ...OFFICE_TOOLS, ...(ask ? e.allow.filter((t) => TOOL_NAME.test(t) && !ALWAYS_ASK.has(t)) : [])].join(','));
  } else {
    args.push('--permission-mode', 'dontAsk', '--mcp-config', mcpPath);
    args.push(
      '--restricted',                 // no user settings, no command tools, file tools confined to the working folders
      '--strict-mcp-config',          // only the office tool server
      '--disable-slash-commands',     // no skills listing
      '--tools', tools.join(','),
      '--allowedTools', [...tools, ...OFFICE_TOOLS].join(','),
    );
  }
  args.push('--settings', JSON.stringify(settings));
  args.push('--append-system-prompt', req.handbook);
  if (req.sessionId) args.push('--resume', req.sessionId);
  else if (req.forkFrom) args.push('--resume', req.forkFrom, '--fork-session');   // a copy: the original chat is left as it is
  else args.push('--session-id', newSessionId);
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
      cwd: req.cwd, timeoutMs: req.timeoutMs, quietMs: req.quietMs, signal: req.signal,
      // A step that waits for the owner's yes is one long tool call: it must be allowed to take as long as the turn may.
      env: { MCP_TOOL_TIMEOUT: String(req.timeoutMs) },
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
    if (proc.ended === 'timeout' || proc.ended === 'quiet') return { ...base, ok: false, text: '', error: { kind: 'timeout', message: timeoutText(proc.ended, req) } };
    if (proc.missing) return { ...base, ok: false, text: '', error: { kind: 'missing', message: 'The claude program was not found on this Mac.' } };

    if (r && !r.is_error && r.subtype === 'success') {
      return { ...base, ok: true, text: String(r.result ?? '') };
    }
    // What went wrong is sorted by everything the program said last; what the owner is shown is the line that names it.
    const tail = proc.stderr.trim().slice(-600);
    const message = String(r?.result || r?.subtype || lastWords(tail) || `claude ended with no result (exit ${proc.code})`);
    const limited = plan?.status && plan.status !== 'allowed' && plan.status !== 'allowed_warning';
    const kind = limited ? 'limit' : r ? classifyError(message) : proc.code === 0 ? 'format' : classifyError(tail || message);
    const sessionLost = !!req.sessionId && /no conversation found|session.*(not found|does not exist)/i.test(message + proc.stderr);
    return {
      ...base, ok: false, text: '', sessionLost,
      error: { kind, message, ...(kind === 'limit' && plan?.resetsAt ? { resetAt: plan.resetsAt } : {}) },
    };
  }

  async selfTest(): Promise<SelfTest> {
    const v = await capture(BIN, ['--version']);
    if (v.code !== 0) {
      return v.missing ? { ok: false, version: null, state: 'missing', detail: 'The claude program was not found on this Mac.' }
        : { ok: false, version: null, state: 'broken', detail: `claude could not be run: ${lastWords(v.out, 200)}` };
    }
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
    const tail = proc.stderr.trim().slice(-300);
    const message = String(r?.result || lastWords(tail) || `no usable answer (exit ${proc.code})`);
    const kind = classifyError(r?.result ? message : tail || message);
    const state = kind === 'auth' ? 'signed_out' : kind === 'limit' ? 'limited' : 'broken';
    return { ok: false, version, state, detail: r && init ? message : `output not as expected: ${message}`, plan };
  }
}
