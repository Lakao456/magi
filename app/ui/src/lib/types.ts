// The shapes the office sends the window, as written down in docs/window-api.md (section 2 and 3).
// Fields the window does not use are left out; the office may add fields at any time.

export type Vendor = 'claude' | 'codex';
export type Permission = 'read_only' | 'edit' | 'edit_run' | 'bypass';
export type Tier = 'orchestrator' | 'manager' | 'worker';
export type EmployeeStatus = 'idle' | 'working' | 'paused' | 'interrupted' | 'blocked' | 'archived';
export type RunStatus = 'running' | 'ok' | 'error' | 'stopped' | 'timeout' | 'interrupted';
export type VendorState = 'unknown' | 'ok' | 'signed_out' | 'limited' | 'broken' | 'missing';

export type LiveEntry =
  | { kind: 'text'; text: string; at: number }
  | { kind: 'step'; tool: string; summary: string; at: number; done: boolean; ok: boolean | null };

export interface Employee {
  id: string;
  projectId: string;
  name: string;
  title: string;
  description: string;
  vendor: Vendor;
  model: string;
  effort: string;
  managerId: string | null;
  manager: string;
  tier: Tier;
  status: EmployeeStatus;
  statusNote: string | null;
  permission: Permission;
  vaultWrite: boolean;
  /** May change the office's own program. */
  officeCode?: boolean;
  archivedAt: number | null;
  /** Asleep: unused for a while, kept whole and out of the way. Keep: no tidy-up lets this chat go. */
  asleepAt?: number | null;
  keep?: boolean;
  keepNote?: string | null;
  sessionTurns: number;
  notOpened: boolean;
  queued: number;
  limit: string | null;
  unread: number;
  waiting: number;
  remote: { mode: 'remote' | 'terminal'; since: number; ending: boolean } | null;
  callsToday: number;
  contextTokens: number | null;
  lastRunAt: number | null;
  lastRunStatus: RunStatus | null;
  reports: number;
  live: number | null;
  /** Added by the window: the name of its project. */
  project?: string;
}

export interface Approval { id: string; employeeId: string; employee: string; tool: string; createdAt: number; text: string; long: boolean; canAlways: boolean; waitMs: number }
export interface Guard { id: string; kind: string; employeeId: string | null; detail: string; state: 'open' | 'resolved'; createdAt: number; employee: string | null }
export interface Review { id: string; requesterId: string; reviewerId: string; title: string; files: string[]; state: string; comment: string; createdAt: number; requester: string }
export interface Caps { most: Permission | null; start: Permission | null }
export interface Proposal {
  id: string; employeeId: string; runId: string; name: string; title: string; job: string; brief: string; files: string[]; why: string;
  state: string; createdAt: number; by: string; vendor: Vendor; reportsTo: string; caps: Record<Vendor, Caps>;
}

export interface VendorRow {
  vendor: Vendor; state: VendorState; detail: string | null; until: number | null; version: string | null;
  planUse: number | null; planResetsAt: number | null; checkedAt: number | null; callsToday: number; dailyCap: number;
}
export interface Project { id: string; name: string; folder: string; brief: string; shared: string[]; archived?: number; employees: Employee[] }
export interface Totals { working: number; waiting: number; unread: number; blocked: number; cut: number; callsToday: number; archived: number; asleep?: number; sortable?: number }
export interface Status { home: string; defaultPermission: Permission; stopped: boolean; vendors: VendorRow[]; totals: Totals; projects: Project[] }

export interface Message {
  id: string; fromId: string; toId: string; kind: string; body: string; files: string[]; state: string; note: string | null; createdAt: number;
}
export interface Usage { inputTokens: number; cacheRead: number; cacheWrite: number; outputTokens: number; contextTokens: number | null }
export interface Run {
  id: string; employeeId: string; vendor: Vendor; status: RunStatus; errorKind: string | null; error: string | null; text: string | null;
  usage: Usage | null; startedAt: number; endedAt: number | null;
}
export type Entry =
  | { type: 'mail'; at: number; direction: 'in' | 'out'; from: string; to: string; message: Message }
  | { type: 'asked'; at: number; id: string; tool: string; text: string; state: 'allowed' | 'denied'; note: string | null }
  | { type: 'turn'; at: number; run: Run; sentTo: string[]; mood?: 'quiet' | 'resume' | 'stopped'; after?: string };

export interface Item {
  id: string; runId: string | null; kind: string; title: string; ref: string | null; text: string | null; peek: string | null; createdAt: number;
  isFile: boolean; present: boolean; media: 'image' | 'video' | null; openable: boolean; link: boolean;
}
export interface Live { runId: string; startedAt: number; log: LiveEntry[] }
export interface Stats { calls: number; failed: number; workMs: number; tokensIn: number; tokensCached: number; tokensOut: number; hours: number[] }
export interface Chat {
  employee: Employee;
  project: { id: string; name: string; folder: string; brief: string; shared: string[] } | null;
  chain: Array<{ id: string; name: string; title: string }>;
  entries: Entry[];
  below: string[];
  items: Item[];
  approvals: Approval[];
  guards: Guard[];
  reviews: Review[];
  proposals: Proposal[];
  permissions: Permission[];
  live: Live | null;
  stats: Stats;
  models: string[];
  efforts: string[];
}

export interface Inbox {
  approvals: Approval[]; guards: Guard[]; reviews: Review[]; proposals: Proposal[];
  unread: Array<{ id: string; fromId: string; from: string; kind: string; body: string; createdAt: number }>;
  cut: Array<{ id: string; name: string; title: string; project: string }>;
}

export interface ArchivedEmployee {
  id: string; projectId: string; name: string; title: string; vendor: Vendor; model: string; tier: Tier; archivedAt: number | null;
  project: string; reportedTo: string; turns: number; lastActiveAt: number | null; lastWords: string | null; projectEnded: boolean;
  /** Why it was let go, when a tidy-up did it. */
  statusNote?: string | null;
}
export interface ArchivedProject { id: string; name: string; folder: string; brief: string; concludedAt: number | null; createdAt: number }
export interface Archive { employees: ArchivedEmployee[]; projects: ArchivedProject[] }

export interface Template { key: string; title: string; job: string; model: string | null; permission: Permission | null; vaultWrite: boolean }
export interface Settings {
  home: string;
  defaultPermission: Permission;
  defaultModels: Record<Vendor, { model: string; effort: string }>;
  maxConcurrent: Record<Vendor, number>;
  vendorDailyCalls: Record<Vendor, number>;
  turnMinutes: number;
  quietMinutes: number;
  vaultRoundDays: number;
  sleepAfterDays: number;
  sortAfterDays: number;
  keepRawDays: number;
  vendors: Array<{ vendor: Vendor; models: string[]; levels: Permission[] }>;
  efforts: string[];
  permissions: Permission[];
  ranges: Record<string, [number, number]>;
  templates: Template[];
  projects: Array<{ id: string; name: string }>;
  hasOrchestrator: boolean;
  orchestrator: { id: string; name: string } | null;
  vault: string[];
  anyShared: boolean;
}

export interface Connection {
  key: 'claude' | 'codex' | 'antigravity'; name: string; maker: string; program: string; hireable: boolean; found: boolean;
  version: string | null; signedIn: boolean | null; detail: string;
  office: { state: VendorState; detail: string | null; checkedAt: number | null; planUse: number | null; until: number | null } | null;
}
export interface Capabilities {
  claude: {
    connectors: Array<{ name: string; from: 'plugin' | 'claude.ai' | 'yours'; state: 'ok' | 'sign-in' | 'off' }> | null;
    plugins: Array<{ name: string; on: boolean }> | null;
    skills: string[] | null;
  };
  codex: { connectors: Array<{ name: string }> | null };
  why: { claude: string; codex: string };
}

export type OfficeState = { state: 'starting' | 'ready' | 'failed' | 'closed'; text: string; home: string };

export type OfficeEvent =
  | ({ type: 'office' } & OfficeState)
  | { type: 'menu'; what: string }
  | { type: 'run.start'; employeeId: string; runId: string; startedAt: number }
  | { type: 'live'; employeeId: string; runId: string; index: number; entry: LiveEntry }
  | { type: 'run.end'; employeeId: string; runId: string }
  | { type: 'changed'; what: string; ids: string[] }
  | { type: 'trouble'; text: string };
