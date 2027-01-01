// A whole office in a temp folder, with scripted stand-ins for Claude and Codex.
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TurnRequest } from '../src/adapters/adapter.ts';
import { FakeAdapter } from '../src/adapters/fake.ts';
import type { FakeStep } from '../src/adapters/fake.ts';
import { Engine } from '../src/engine.ts';
import type { NewEmployee } from '../src/engine.ts';
import type { Config, Employee, Message, Project } from '../src/types.ts';

/** What each employee does on its 1st, 2nd, ... turn. */
export type Plays = Record<string, (turn: number, req: TurnRequest) => FakeStep>;

export const msg = (to: string, kind: string, body: string, files: string[] = []) => ({ type: 'message', to, kind, body, files });

export interface Bench {
  home: string;
  folder: string;
  clock: { t: number };
  office: Engine;
  claude: FakeAdapter;
  codex: FakeAdapter;
  project: Project;
  plays: Plays;
  turns: Record<string, number>;
  hire: (name: string, vendor: 'claude' | 'codex', manager?: Employee | null, extra?: Partial<NewEmployee>) => Employee;
  mail: (where?: string, ...params: Array<string | number>) => Message[];
  reopen: (role?: 'owner' | 'client') => Engine;
  /** A second window on the same office: it reads and decides, the first one runs the turns. */
  client: () => Engine;
}

export function bench(plays: Plays = {}, config: Partial<Config> = {}): Bench {
  const home = mkdtempSync(join(tmpdir(), 'office-test-'));
  const folder = join(home, 'project');
  mkdirSync(folder);
  const clock = { t: new Date(2027, 0, 2, 10, 0, 0).getTime() };
  const turns: Record<string, number> = {};
  const script = (req: TurnRequest): FakeStep => {
    const name = req.employee.name;
    turns[name] = (turns[name] ?? 0) + 1;
    const play = b.plays[name];
    return play ? play(turns[name], req) : { text: `${name} done` };
  };
  const claude = new FakeAdapter('claude', script);
  const codex = new FakeAdapter('codex', script);
  const cfg: Partial<Config> = { retryDelayMs: 0, callTimeoutMs: 2000, vendorDailyCalls: { claude: 0, codex: 0 }, ...config };
  const open = (role: 'owner' | 'client' = 'owner') => new Engine({ home, role, adapters: { claude, codex }, config: cfg, now: () => (clock.t += 1) });
  const office = open();
  const project = office.createProject({ name: 'Test', folder, brief: 'A test project.' });
  const b: Bench = {
    home, folder, clock, office, claude, codex, project, plays, turns,
    hire: (name, vendor, manager = null, extra = {}) => b.office.addEmployee({ projectId: project.id, name, title: name, vendor, managerId: manager?.id ?? null, ...extra }),
    mail: (where = '1=1', ...params) => b.office.store.rows<Message>(`SELECT * FROM messages WHERE ${where} ORDER BY seq`, ...params),
    reopen: (role = 'owner') => { b.office = open(role); return b.office; },
    client: () => open('client'),
  };
  return b;
}
