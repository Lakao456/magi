// Shared shapes. Plain data only: everything here is stored in SQLite or sent to the window.

export type Vendor = 'claude' | 'codex';
/**
 * read_only: looks, changes nothing. edit: changes files in its own folders, nothing else. edit_run: the same, and asks
 * the owner before any other step. bypass: acts without asking (files anywhere, commands, every tool).
 */
export type Permission = 'read_only' | 'edit' | 'edit_run' | 'bypass';
export const PERMISSIONS: Permission[] = ['read_only', 'edit', 'edit_run', 'bypass'];
export type Profile = 'lean' | 'standard' | 'full';
/** orchestrator: one, for the life of the company. manager: runs a project until it concludes. worker: comes and goes. */
export type Tier = 'orchestrator' | 'manager' | 'worker';
export type EmployeeStatus = 'idle' | 'working' | 'paused' | 'interrupted' | 'blocked' | 'archived';
export type MessageKind =
  | 'instruction' | 'report' | 'question' | 'answer' | 'note' | 'review_request' | 'verdict' | 'system';
export type MessageState = 'queued' | 'delivered' | 'handled' | 'failed' | 'held' | 'dropped';
export type RunStatus = 'running' | 'ok' | 'error' | 'stopped' | 'timeout' | 'interrupted';
export type ErrorKind = 'auth' | 'limit' | 'model' | 'timeout' | 'stopped' | 'format' | 'missing' | 'other';
export type GuardKind =
  | 'round_cap' | 'chain_limit' | 'pair_rate' | 'budget' | 'failed_delivery' | 'duplicate'
  | 'missing_files' | 'blocked' | 'unanswered';

/** The human. Employees address them as "owner". */
export const USER = 'user';
export const USER_NAME = 'owner';
/** Mail written by code, never by a model. */
export const OFFICE = 'office';

/**
 * A kind of work the owner sorts projects under: what it is for, and how work is done there. The first in the order
 * is home. None exist until the owner makes one.
 */
export interface Category {
  id: string;
  name: string;             // one line, unique whatever the capitals
  purpose: string;          // a short label: "Work"
  persona: string;          // how work is done there; read by everyone in its projects
  position: number;         // place in the owner's order, from 0
  /** Its own folder of notes, read by its projects in place of the office vault. null = they read the office vault. */
  vault: string | null;
  createdAt: number;
}

export interface Project {
  id: string;
  name: string;
  folder: string;
  extraFolders: string[];
  /** The category it sits in, or null for none. */
  categoryId: string | null;
  brief: string;
  dailyCallBudget: number; // 0 = no cap
  headcountCap: number;    // how many employees a manager may add without asking; 0 = always ask
  status: 'active' | 'concluded';
  concludedAt: number | null;
  createdAt: number;
}

export interface Employee {
  id: string;
  projectId: string;
  name: string;            // short, unique inside the project; this is the address others use
  title: string;
  description: string;
  vendor: Vendor;
  model: string;
  effort: string;
  managerId: string | null; // null = reports to the owner
  profile: Profile;
  permission: Permission;
  vaultWrite: boolean;      // may change files in the shared extra folders (the vault)
  status: EmployeeStatus;
  statusNote: string | null;
  sessionId: string | null;
  sessionTurns: number;
  dailyCallBudget: number;  // 0 = no cap
  failStreak: number;
  directLines: string[];    // extra employee ids it may message
  tier: Tier;
  cwd: string | null;       // its own working folder; null = the project folder
  /** A conversation from outside the office (a Claude Code session id) that this employee continues as a copy of. */
  forkFrom: string | null;
  archivedAt: number | null;
  /** Tools the owner said it may always use without being asked again (tool names, e.g. an MCP tool). */
  allow: string[];
  /** The owner has said this employee works on the office's own program and may change its files. Off for everyone else. */
  officeCode: boolean;
  /** Set by the office when a chat has gone unused for a while: kept whole, out of the way. Real mail wakes it. */
  asleepAt: number | null;
  /** Never let go in a tidy-up, however long it sleeps: the work will come back to it. Set by whoever sorts, or by the owner. */
  keep: boolean;
  keepNote: string | null;
  createdAt: number;
}

/** An employee wants to use something that needs the owner's yes. The turn waits for the answer. */
export interface Approval {
  id: string;
  employeeId: string;
  runId: string;
  tool: string;
  input: Record<string, unknown>;
  state: 'open' | 'allowed' | 'denied' | 'expired';
  note: string | null;
  createdAt: number;
  decidedAt: number | null;
}

export interface Message {
  id: string;
  fromId: string;           // employee id, USER or OFFICE
  toId: string;             // employee id or USER
  kind: MessageKind;
  body: string;
  files: string[];
  threadId: string;
  replyTo: string | null;
  depth: number;
  state: MessageState;
  attempts: number;
  runId: string | null;          // the recipient's turn this was delivered in
  originRunId: string | null;    // the sender's turn this was written in
  guardId: string | null;
  note: string | null;
  auto: boolean;            // the sender's final answer, routed by the office (not sent with the tool)
  passive: boolean;         // read at the next wake-up, but does not cause one
  createdAt: number;
  deliveredAt: number | null;
  handledAt: number | null;
  nudgedAt: number | null;
  escalatedAt: number | null;
}

export interface Usage {
  inputTokens: number;      // fresh input
  cacheRead: number;
  cacheWrite: number;
  outputTokens: number;
  contextTokens: number | null; // size of the conversation on the last request, when the vendor says
  requests: number | null;
  listCostUsd: number | null;
  /** Codex counts per conversation, not per turn: the running total is kept here so the next turn can subtract. */
  sessionTotal?: { inputTokens: number; cacheRead: number; cacheWrite: number; outputTokens: number } | null;
}

export interface Run {
  id: string;
  employeeId: string;
  vendor: Vendor;
  status: RunStatus;
  errorKind: ErrorKind | null;
  error: string | null;
  text: string;
  sessionId: string | null;
  usage: Usage | null;
  startedAt: number;
  endedAt: number | null;
  /** False for a turn that came in with an unpacked chat: it happened elsewhere and is on no limit or count here. */
  counted?: boolean;
}

export interface Guard {
  id: string;
  kind: GuardKind;
  employeeId: string | null;
  threadId: string | null;
  pairKey: string | null;
  detail: string;
  state: 'open' | 'resolved';
  resolution: string | null;
  createdAt: number;
}

export interface Item {
  id: string;
  employeeId: string;
  runId: string | null;
  kind: string;             // image | video | snippet | link | html | file
  title: string;
  ref: string;              // absolute path or URL
  text: string | null;      // for snippets
  present: boolean;         // the file was on disk when it was shown
  createdAt: number;
}

export interface Review {
  id: string;
  requesterId: string;
  reviewerId: string;       // employee id or USER
  title: string;
  files: string[];
  state: 'open' | 'approved' | 'approved_with_notes' | 'rejected';
  comment: string | null;
  threadId: string;
  createdAt: number;
  decidedAt: number | null;
}

/** An employee's suggestion that a piece of work gets its own employee. The owner hires from it with one click, or lets it go. */
export interface Proposal {
  id: string;
  employeeId: string;       // who suggested it
  runId: string | null;
  name: string;
  title: string;
  job: string;
  brief: string;            // the hand-off: becomes the new employee's first mail
  files: string[];
  why: string;
  state: 'open' | 'hired' | 'dismissed';
  hiredId: string | null;
  createdAt: number;
  decidedAt: number | null;
}

export interface VendorState {
  vendor: Vendor;
  /** 'missing': the program is not installed on this machine. 'broken': it is there and does not work. */
  state: 'unknown' | 'ok' | 'signed_out' | 'limited' | 'broken' | 'missing';
  detail: string | null;
  until: number | null;       // for 'limited': when the plan resets
  version: string | null;
  planUse: number | null;     // 0..1, when the vendor reports it
  planResetsAt: number | null;
  checkedAt: number | null;
}

export interface Config {
  maxConcurrent: Record<Vendor, number>;
  vendorDailyCalls: Record<Vendor, number>; // 0 = no cap
  /** The longest one turn may run, however busy it is. */
  callTimeoutMs: number;
  /** A turn whose program has printed nothing for this long is taken to be stuck, and is cut. 0 = never. */
  quietTimeoutMs: number;
  roundCap: number;
  chainLimit: number;
  pairRate: { count: number; windowMs: number };
  maxAttempts: number;
  retryDelayMs: number;
  questionSlaMs: number;
  /** How long a turn waits for the owner's yes or no before the request counts as refused. */
  approvalWaitMs: number;
  defaultModels: Record<Vendor, { model: string; effort: string }>;
  /** What a new employee may do when the hire does not say. */
  defaultPermission: Permission;
  /** How often a manager or the orchestrator is reminded to go through the vault, in days. 0 = never. */
  vaultRoundDays: number;
  /** A worker's chat nobody has used for this many days goes to sleep: kept whole, out of the way. 0 = never. */
  sleepAfterDays: number;
  /** A sleeping chat unused for this many days is put to the orchestrator: keep it, or let it go (archived, restorable). 0 = never asked. */
  sortAfterDays: number;
  /** What a turn's program printed is kept this many days, then removed. What the turn did and said stays. 0 = kept for good. */
  keepRawDays: number;
  houseRules: string[];
  /** Your own rules, added after the house rules (set in config.json). */
  extraRules: string[];
  /** Extra settings handed to every lean Claude session, e.g. a guard hook. */
  claudeSettings: Record<string, unknown> | null;
}
