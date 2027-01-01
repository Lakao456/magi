// Start a vendor program, read its output line by line, and be able to stop it for certain.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export interface ProcResult {
  code: number | null;
  stderr: string;             // last few KB
  /** 'timeout': ran past the longest a turn may take. 'quiet': printed nothing for too long. */
  ended: 'exit' | 'timeout' | 'quiet' | 'stopped';
  durationMs: number;
}

export interface ProcOptions {
  cwd: string;
  env?: Record<string, string>;
  timeoutMs: number;
  /** Stop the program when it has printed nothing for this long. 0 or absent = never. */
  quietMs?: number;
  signal?: AbortSignal;
  onLine: (line: string) => void;
}

const isWin = process.platform === 'win32';

/** If the office was started from inside a Claude Code session, its children must not inherit that session's wiring. */
const PARENT_SESSION = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_TMPDIR|CLAUDE_AGENT_SDK_VERSION|CLAUDE_CODE_(SESSION|CHILD|MESSAGING|ENTRYPOINT|EXECPATH|TMPDIR|STARTER|STARTUP|QUESTION|HOST|EMIT|ENABLE|MAX_TOOL|MAX_CONCURRENT).*)$/;
export function childEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !PARENT_SESSION.test(k)) env[k] = v;
  return { ...env, ...extra };
}

/** Kill the program and everything it started. Polite first, then not. */
function killTree(pid: number) {
  if (isWin) {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  const send = (sig: NodeJS.Signals) => { try { process.kill(-pid, sig); } catch { try { process.kill(pid, sig); } catch { /* gone */ } } };
  send('SIGTERM');
  setTimeout(() => send('SIGKILL'), 5000).unref();
}

export function runProc(cmd: string, args: string[], opts: ProcOptions): Promise<ProcResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    let ended: ProcResult['ended'] = 'exit';
    let stderr = '';
    let settled = false;
    let child: ReturnType<typeof spawn>;
    const finish = (code: number | null, extra = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(quiet);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ code, stderr: (stderr + extra).slice(-4000), ended, durationMs: Date.now() - started });
    };
    const onAbort = () => { ended = 'stopped'; if (child?.pid) killTree(child.pid); };
    const timer = setTimeout(() => { ended = 'timeout'; if (child?.pid) killTree(child.pid); }, opts.timeoutMs);
    let quiet: ReturnType<typeof setTimeout> | undefined;
    /** Anything the program prints shows it is alive. */
    const alive = () => {
      if (!opts.quietMs || opts.quietMs <= 0 || settled) return;
      clearTimeout(quiet);
      quiet = setTimeout(() => { if (ended === 'exit') { ended = 'quiet'; if (child?.pid) killTree(child.pid); } }, opts.quietMs);
    };
    alive();
    try {
      child = spawn(cmd, args, {
        cwd: opts.cwd,
        env: childEnv(opts.env),
        stdio: ['ignore', 'pipe', 'pipe'],   // stdin closed: some programs wait on it otherwise
        detached: !isWin,                    // its own process group, so the whole tree can be stopped
        windowsHide: true,
      });
    } catch (err) {
      finish(null, String(err));
      return;
    }
    if (opts.signal?.aborted) onAbort();
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', (err) => finish(null, String(err)));
    child.stderr!.setEncoding('utf8');
    child.stderr!.on('data', (d: string) => { alive(); stderr = (stderr + d).slice(-8000); });
    const rl = createInterface({ input: child.stdout! });
    rl.on('line', (line) => { alive(); try { opts.onLine(line); } catch { /* a bad line must not kill the run */ } });
    child.on('close', (code) => finish(code));
  });
}

/** Run a short command and capture its output (version checks). */
export async function capture(cmd: string, args: string[], timeoutMs = 15000): Promise<{ code: number | null; out: string }> {
  let out = '';
  const r = await runProc(cmd, args, { cwd: process.cwd(), timeoutMs, onLine: (l) => { out += l + '\n'; } });
  return { code: r.code, out: (out + r.stderr).trim() };
}
