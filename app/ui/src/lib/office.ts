// The window's two ways out (ask the office, ask the desktop) and the one channel its news arrives on.
// The app puts `window.office` there before the page runs (app/preload.cjs). Everything it may ask is listed in
// docs/window-api.md.
import type { OfficeEvent } from './types';

type Envelope = { ok: true; result: unknown } | { ok: false; error: string };
interface Bridge {
  platform: string;
  call(method: string, args: unknown[]): Promise<Envelope>;
  desk(action: string, args: unknown[]): Promise<Envelope>;
  on(fn: (ev: OfficeEvent) => void): void;
}

const bridge = (window as unknown as { office: Bridge }).office;

export const platform = bridge.platform;

/** Ask the office. A refusal arrives as a thrown Error whose message is a sentence to show. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function call<T = any>(method: string, ...args: unknown[]): Promise<T> {
  const r = await bridge.call(method, args);
  if (!r.ok) throw new Error(r.error);
  return r.result as T;
}

/** Ask the desktop: dialogs, the clipboard, the Finder, Terminal. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function desk<T = any>(action: string, ...args: unknown[]): Promise<T> {
  const r = await bridge.desk(action, args);
  if (!r.ok) throw new Error(r.error);
  return r.result as T;
}

// The app's listener cannot be taken away again, so it is set once, here, and handed on to whoever asks.
const listeners = new Set<(ev: OfficeEvent) => void>();
bridge.on((ev) => { for (const fn of [...listeners]) fn(ev); });

/** Hear what the office says. Returns the way to stop listening. */
export function listen(fn: (ev: OfficeEvent) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
