// A stand-in vendor for tests: it answers from a script, and "uses the office tool" by writing
// the same outbox lines the real tool server writes. No model, no network, no cost.
import { appendFileSync } from 'node:fs';
import type { Vendor } from '../types.ts';
import { emptyUsage } from './adapter.ts';
import type { Adapter, SelfTest, TurnError, TurnRequest, TurnResult } from './adapter.ts';

export interface FakeStep {
  text?: string;
  /** Lines for the outbox, exactly as the tool server would write them. */
  out?: Array<Record<string, unknown>>;
  error?: TurnError;
  delayMs?: number;
  /** Never finish until stopped or timed out. */
  hang?: boolean;
  sessionLost?: boolean;
  /** Something the turn does while it runs (for example, ask the owner for permission). A stop cuts it short. */
  work?: (req: TurnRequest) => Promise<void>;
  /** Report usage the way Codex does: as the conversation's running total. */
  runningTotal?: { inputTokens: number; cacheRead: number; outputTokens: number };
}

export type FakeScript = (req: TurnRequest, callNumber: number) => FakeStep;

export class FakeAdapter implements Adapter {
  readonly vendor: Vendor;
  readonly calls: Array<{ employee: string; prompt: string; sessionId: string | null; forkFrom: string | null; cwd: string }> = [];
  script: FakeScript;
  health: SelfTest = { ok: true, version: 'fake 1.0', state: 'ok', detail: 'fake' };

  constructor(vendor: Vendor, script: FakeScript) {
    this.vendor = vendor;
    this.script = script;
  }

  async runTurn(req: TurnRequest): Promise<TurnResult> {
    const n = this.calls.length + 1;
    this.calls.push({ employee: req.employee.name, prompt: req.prompt, sessionId: req.sessionId, forkFrom: req.forkFrom ?? null, cwd: req.cwd });
    const step = this.script(req, n);
    const started = Date.now();
    const sessionId = req.sessionId ?? `fake-${req.employee.name}-${n}`;
    const waited = await new Promise<'done' | 'stopped' | 'timeout'>((resolve) => {
      if (req.signal.aborted) return resolve('stopped');
      const onAbort = () => resolve('stopped');
      req.signal.addEventListener('abort', onAbort, { once: true });
      if (step.hang) setTimeout(() => resolve('timeout'), req.timeoutMs).unref();
      else setTimeout(() => (step.work ? step.work(req).then(() => resolve('done'), () => resolve('done')) : resolve('done')), step.delayMs ?? 0);
    });
    const base = { sessionId, usage: { ...emptyUsage(), inputTokens: 100, outputTokens: 20, requests: 1 }, durationMs: Date.now() - started };
    if (waited === 'stopped') return { ...base, ok: false, text: '', error: { kind: 'stopped', message: 'stopped' } };
    if (waited === 'timeout') return { ...base, ok: false, text: '', error: { kind: 'timeout', message: 'no answer in time' } };
    if (step.error) return { ...base, ok: false, text: '', error: step.error, sessionLost: step.sessionLost };
    for (const line of step.out ?? []) appendFileSync(req.toolEnv.OFFICE_OUTBOX, JSON.stringify(line) + '\n');
    if (step.runningTotal) return { ...base, ok: true, text: step.text ?? '', usageIsRunningTotal: true, usage: { ...emptyUsage(), ...step.runningTotal } };
    return { ...base, ok: true, text: step.text ?? '' };
  }

  async selfTest(): Promise<SelfTest> { return this.health; }
}
