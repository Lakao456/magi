// What every vendor module must do. The engine only ever talks to this contract,
// so adding a vendor later means writing one file.
import type { Employee, ErrorKind, Usage, Vendor } from '../types.ts';

/** One line of progress from a running turn, already translated out of the vendor's own format. */
export type StreamEvent =
  | { type: 'text'; text: string }
  | { type: 'step'; phase: 'start' | 'end'; tool: string; summary: string; ok?: boolean }
  | { type: 'session'; sessionId: string }
  | { type: 'plan'; utilization: number | null; resetsAt: number | null; status: string | null }
  | { type: 'raw'; line: string };

export interface TurnRequest {
  employee: Employee;
  prompt: string;
  handbook: string;
  /** null on the first turn of a conversation. */
  sessionId: string | null;
  /** First turn only: begin as a copy of this outside conversation instead of an empty one. The original is not changed. */
  forkFrom?: string | null;
  cwd: string;
  /** Other folders the employee may see (and change, if writableDirs lists them too). */
  addDirs: string[];
  writableDirs: string[];
  /** A scratch folder for this one turn: tool config, the outbox, the vendor's last message. */
  runDir: string;
  /** Environment for the office tool server: who is calling, whom they may message, where to write. */
  toolEnv: Record<string, string>;
  toolServerPath: string;
  timeoutMs: number;
  /** Cut the turn when the program has printed nothing for this long. 0 or absent = never. */
  quietMs?: number;
  signal: AbortSignal;
  onEvent?: (e: StreamEvent) => void;
  claudeSettings?: Record<string, unknown> | null;
  /** Ready-made rules that keep the office's own files out of reach of the file-editing tools. */
  protect?: string[];
}

export interface TurnError { kind: ErrorKind; message: string; resetAt?: number }

export interface TurnResult {
  ok: boolean;
  text: string;
  /** The conversation id to resume next time. May be set even when the turn failed. */
  sessionId: string | null;
  /** The vendor no longer has the conversation we tried to resume: start a new one next time. */
  sessionLost?: boolean;
  usage: Usage;
  /** The vendor reported totals for the whole conversation so far, not for this turn. */
  usageIsRunningTotal?: boolean;
  error?: TurnError;
  plan?: { utilization: number | null; resetsAt: number | null; status: string | null };
  durationMs: number;
}

export interface SelfTest {
  ok: boolean;
  version: string | null;
  state: 'ok' | 'signed_out' | 'limited' | 'broken' | 'missing';
  detail: string;
  plan?: { utilization: number | null; resetsAt: number | null; status: string | null };
}

export interface Adapter {
  vendor: Vendor;
  runTurn(req: TurnRequest): Promise<TurnResult>;
  selfTest(): Promise<SelfTest>;
}

/** Why a turn was cut for time, in words for the owner. */
export function timeoutText(ended: 'timeout' | 'quiet', req: Pick<TurnRequest, 'timeoutMs' | 'quietMs'>): string {
  const min = (ms: number) => `${Math.max(1, Math.round(ms / 60_000))} min`;
  return ended === 'quiet'
    ? `nothing came from the program for ${min(req.quietMs ?? 0)}, so the turn was taken to be stuck`
    : `the turn was still running after ${min(req.timeoutMs)}, the longest a turn may take`;
}

export const emptyUsage = (): Usage => ({
  inputTokens: 0, cacheRead: 0, cacheWrite: 0, outputTokens: 0, contextTokens: null, requests: null, listCostUsd: null,
});

/**
 * The line of a program's last output that says what went wrong. The end of that output is often a stack of
 * "at ..." lines, and the cause is the line above them.
 */
export function lastWords(output: string, max = 300): string {
  const lines = output.split('\n').map((l) => l.trim())
    .filter((l) => l && !/(^|\s)at\s.+:\d+(:\d+)?\)?$/.test(l) && !/^at\s/.test(l) && !/^Node\.js v\d/.test(l) && !/^[\^~\s]+$/.test(l) && !/^[{}[\]],?$/.test(l));
  const named = lines.findLast((l) => /error|failed|denied|refused|not found|cannot|could not|unable|ENOENT|EACCES/i.test(l));
  return (named ?? lines.at(-1) ?? '').slice(0, max);
}

/** Sort a failure message into the few kinds the router treats differently. */
export function classifyError(message: string): ErrorKind {
  const m = message.toLowerCase();
  if (/not logged in|not signed in|sign in|log ?in required|authentication|unauthori[sz]ed|\b401\b|oauth|invalid api key|credentials/.test(m)) return 'auth';
  if (/usage limit|rate limit|rate_limit|limit reached|quota|too many requests|\b429\b|out of credits/.test(m)) return 'limit';
  if (/model/.test(m) && /not supported|not found|unknown|unavailable|does not exist|no access|invalid/.test(m)) return 'model';
  if (/timed out|timeout/.test(m)) return 'timeout';
  return 'other';
}
