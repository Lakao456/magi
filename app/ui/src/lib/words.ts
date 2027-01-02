// Words for numbers, times, programs, models and states. The same wording as the first window (app/renderer/dom.js).
import type { Employee } from './types';

const two = (n: number) => String(n).padStart(2, '0');
export const clock = (t: number) => { const d = new Date(t); return `${two(d.getHours())}:${two(d.getMinutes())}`; };

/** A time, with the date when it was not today. */
export function when(t: number | null | undefined): string {
  if (!t) return '';
  const d = new Date(t), now = new Date();
  if (d.toDateString() === now.toDateString()) return clock(t);
  const date = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
  return `${date}, ${clock(t)}`;
}

export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

export function count(n: number | null | undefined): string {
  if (n === null || n === undefined) return '–';
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e4) return `${Math.round(n / 1e3)}k`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(n);
}

export const clip = (s: string, n = 160) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
export const initial = (name: string) => (name.trim()[0] ?? '?').toUpperCase();
export const base = (p: string) => p.split('/').filter(Boolean).pop() ?? p;
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const VENDOR: Record<string, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };
export const vendorName = (v: string) => VENDOR[v] ?? v;

/** "claude-opus-5-5" reads "Opus 5.5". */
export function modelName(model: string): string {
  const parts = model.replace(/^claude-/, '').replace(/\[.*\]$/, '').split('-').filter(Boolean);
  const words: string[] = [];
  for (const p of parts) {
    const last = words[words.length - 1];
    if (/^\d+$/.test(p) && last && /^\d+(\.\d+)*$/.test(last)) words[words.length - 1] = `${last}.${p}`;
    else if (/^gpt$/i.test(p)) words.push('GPT');
    else words.push(/^\d/.test(p) ? p : p[0].toUpperCase() + p.slice(1));
  }
  return words.join(' ') || model;
}
export const effortName = (e: string) => (e === 'xhigh' ? 'Extra high' : e ? e[0].toUpperCase() + e.slice(1) : 'Default');
export const tokens = (n: number) => `${count(n)} ${n === 1 ? 'token' : 'tokens'}`;

// What each permission level is called, and what it means in one line. The names say what happens, since the
// levels' own names (bypass, edit_run, edit, read_only) do not. Codex cannot ask before a step, so its middle level
// is a different thing from Claude's and is named differently.
const PERMISSION: Record<string, string> = { bypass: 'Bypass permissions', edit_run: 'Ask before commands', edit: 'Edit files, no commands', read_only: 'Read only' };
const PERMISSION_CODEX: Record<string, string> = { edit: 'Work inside its folders' };
const PERMISSION_NOTE: Record<string, Record<string, string>> = {
  claude: {
    bypass: 'Never asks. Edits files anywhere, runs commands and uses every tool your Claude Code has.',
    edit_run: 'Edits files in its own folders. Asks you before a command or any other step.',
    edit: 'Edits files in its own folders. Commands and other tools are refused.',
    read_only: 'Reads its folders. Changes nothing and runs nothing.',
  },
  codex: {
    bypass: 'Never asks. Edits files anywhere and runs commands, outside Codex’s sandbox.',
    edit: 'Edits files and runs commands inside its own folders, kept there by Codex’s sandbox. It cannot ask you first.',
    read_only: 'Reads, and runs commands that change nothing, inside Codex’s sandbox.',
  },
};
export const permissionName = (p: string, vendor?: string) => (vendor === 'codex' && PERMISSION_CODEX[p]) || PERMISSION[p] || p;
export const permissionNote = (p: string, vendor?: string) => PERMISSION_NOTE[vendor === 'codex' ? 'codex' : 'claude'][p] ?? '';

/** How a tool is named in a sentence: the office's own tools and connectors read as what they are. */
export const toolWord = (t: string) => t.replace(/^mcp__office__/, 'Office: ').replace(/^mcp__([^_]+)__/, '$1: ');

export type StateKey = 'gone' | 'remote' | 'blocked' | 'resume' | 'waiting' | 'working' | 'new' | 'paused' | 'idle';
export interface StateWord { key: StateKey; label: string; word: string }

/**
 * What to call the state an employee is in. `word` is what the team panel shows beside the name: nothing at all when
 * there is nothing to say. Waiting and resume wait for the owner, blocked has stopped, the rest is calm.
 */
export function stateOf(e: Pick<Employee, 'status' | 'remote' | 'waiting' | 'unread' | 'notOpened' | 'queued'> & Pick<Partial<Employee>, 'asleepAt' | 'keep'>): StateWord {
  if (e.status === 'archived') return { key: 'gone', label: 'Left the office', word: '' };
  if (e.remote) return e.remote.mode === 'remote' ? { key: 'remote', label: 'On Remote Control', word: 'On remote' } : { key: 'remote', label: 'Open in Terminal', word: 'In Terminal' };
  if (e.status === 'blocked') return { key: 'blocked', label: 'Stopped', word: 'Stopped' };
  if (e.status === 'interrupted') return { key: 'resume', label: 'Needs a Resume', word: 'Needs a Resume' };
  if (e.waiting > 0) return { key: 'waiting', label: 'Needs you', word: 'Needs you' };
  if (e.status === 'working') return { key: 'working', label: 'Working', word: 'Working' };
  // An answer you have not read yet. Nothing to decide, so it does not ask for attention the same way.
  if (e.unread > 0) return { key: 'new', label: 'New answer', word: 'New' };
  if (e.status === 'paused') return { key: 'paused', label: 'Paused', word: 'Paused' };
  // Out of the way after a while without use. Nothing is wrong and nothing is lost: writing to it wakes it.
  if (e.asleepAt != null && !e.queued) return { key: 'idle', label: e.keep ? 'Asleep, and kept' : 'Asleep', word: e.keep ? 'Kept' : 'Asleep' };
  if (e.notOpened) return { key: 'idle', label: 'Not opened yet', word: '' };
  return { key: 'idle', label: e.queued ? 'In the queue' : 'At rest', word: e.queued ? 'Queued' : '' };
}
