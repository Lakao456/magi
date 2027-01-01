// An employee's chat, opened in a terminal for the owner: the program's own full screen (every command, connector and
// skill it has), and for Claude its Remote Control, so the same chat can be carried on from a phone or from claude.ai.
//
// While a chat is out like this, the office starts no turn for that employee: two programs must never write to one
// conversation. Mail for them waits. What they send with the office tools while out is still delivered.
//
// Checked against claude 2.1.295 on 2 Jan 2027: "claude --resume <id> --remote-control <name>" keeps the conversation's
// id and record, shows "Continue here, on your phone, or at claude.ai/code/...", and leaves cleanly on a hang-up signal.
// It needs a real terminal: in a folder Claude Code has not been opened in by hand, it first asks whether to trust it.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TurnRequest } from './adapters/adapter.ts';
import { denyRules } from './adapters/claude.ts';
import { fromEnv } from './config.ts';
import { claudeSessionsDir } from './importer.ts';

/** 'remote' = in a terminal and on Remote Control (Claude only). 'terminal' = in a terminal only. */
export type RemoteMode = 'remote' | 'terminal';

/** One chat that is out of the office's hands, kept in the office's records until it is back. */
export interface RemoteState {
  mode: RemoteMode;
  startedAt: number;
  /** The conversation it runs in. For someone who has had no turn yet, a new one of the office's choosing. */
  sessionId: string;
  fresh: boolean;
  dir: string;
  /** The turn this sitting is recorded as, and the one its messages are filed under. */
  runId: string;
  /** How much of what it sent with the office tools has been delivered. */
  outboxAt: number;
  /** When the owner asked for it back. */
  askedEnd: number | null;
}

/** What the launcher in the terminal is told to run. */
export interface RemoteSpec {
  bin: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  pidFile: string;
  doneFile: string;
  banner: string[];
}

const CLAUDE = fromEnv('CLAUDE_BIN') || 'claude';
const CODEX = fromEnv('CODEX_BIN') || 'codex';
const q = (s: string) => JSON.stringify(s);

/** One word of a shell command, whatever is in it. */
export const shellWord = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The file a terminal runs. Only three paths of the office's own making go into it; everything else is in the spec. */
export function commandFile(node: string, launcher: string, spec: string): string {
  return `#!/bin/sh\n# Made by Magi. Opens one employee's chat in this terminal, with the program's own sign-in.\nexec ${shellWord(node)} --disable-warning=ExperimentalWarning ${shellWord(launcher)} ${shellWord(spec)}\n`;
}

const SITTING = (mode: RemoteMode) => `\n\nRight now the owner is talking to you directly, ${mode === 'remote' ? 'in a terminal or from another device over Remote Control' : 'in a terminal'}, not through office mail. `
  + 'Answer them as you would in any conversation. Office mail addressed to you waits until this sitting ends. You can still use the office tools to write to the people you may message.';

type Need = Pick<TurnRequest, 'employee' | 'handbook' | 'cwd' | 'addDirs' | 'writableDirs' | 'claudeSettings' | 'protect' | 'toolEnv' | 'toolServerPath'>;

/**
 * The same employee, the same conversation, the same fences, in the program's interactive form. The owner is at the
 * keyboard, so what the office would carry to the window as a request is asked by the program itself, on screen.
 */
export function remoteCommand(req: Need, o: { mode: RemoteMode; sessionId: string; fresh: boolean; mcpPath: string }): { bin: string; args: string[] } {
  const e = req.employee;
  const bypass = e.permission === 'bypass';
  const lookOnly = e.permission === 'read_only';
  if (e.vendor === 'claude') {
    const deny = [...denyRules(req), ...(req.protect ?? [])];
    if (lookOnly) deny.push('Edit', 'Write', 'NotebookEdit', 'Bash');
    const settings: Record<string, any> = { ...(req.claudeSettings ?? {}) };
    if (deny.length) settings.permissions = { ...(settings.permissions ?? {}), deny: [...(settings.permissions?.deny ?? []), ...deny] };
    const args = [o.fresh ? '--session-id' : '--resume', o.sessionId, '--model', e.model];
    if (e.effort) args.push('--effort', e.effort);
    args.push('--permission-mode', bypass ? 'bypassPermissions' : lookOnly ? 'default' : 'acceptEdits', '--mcp-config', o.mcpPath,
      '--settings', JSON.stringify(settings), '--append-system-prompt', req.handbook + SITTING(o.mode), '--name', e.name);
    if (o.mode === 'remote') args.push('--remote-control', e.name);
    // Last: it takes a list, and would swallow whatever came after it.
    if (req.addDirs.length) args.push('--add-dir', ...req.addDirs);
    return { bin: CLAUDE, args };
  }
  const env = Object.entries(req.toolEnv).map(([k, v]) => `${k}=${q(v)}`).join(',');
  const args = ['resume', o.sessionId, '-m', e.model, '-C', req.cwd];
  if (bypass) args.push('--dangerously-bypass-approvals-and-sandbox');
  else {
    args.push('-s', lookOnly ? 'read-only' : 'workspace-write');
    if (!lookOnly) for (const d of req.writableDirs) args.push('--add-dir', d);
  }
  args.push('-c', `model_reasoning_effort=${q(e.effort || 'medium')}`,
    '-c', `mcp_servers.office.command=${q(process.execPath)}`, '-c', `mcp_servers.office.args=[${q(req.toolServerPath)}]`, '-c', `mcp_servers.office.env={${env}}`);
  return { bin: CODEX, args };
}

/** The process the launcher started, if it has started one. */
export function remotePid(dir: string): number | null {
  try { const n = Number(readFileSync(join(dir, 'pid'), 'utf8').trim()); return Number.isInteger(n) && n > 1 ? n : null; } catch { return null; }
}
export const remoteDone = (dir: string) => existsSync(join(dir, 'done'));
export function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** Whether Claude Code has a record of this conversation for this folder. */
export function claudeRecord(cwd: string, sessionId: string): boolean {
  return existsSync(join(claudeSessionsDir(), cwd.replace(/[^A-Za-z0-9]/g, '-'), `${sessionId}.jsonl`));
}
