// The two pieces of text every employee gets from the office:
//   the handbook  - who they are, who is around them, how mail works. Sent once per conversation.
//   the wake-up   - the mail waiting for them, and where their final answer will go. Sent every turn.
// Both are kept short on purpose: every word here is paid for on every employee.
import { join } from 'node:path';
import type { Config, Employee, Message, Project } from './types.ts';

export interface Neighbours { manager: Employee | null; reports: Employee[]; peers: Employee[]; lines: Employee[] }

const person = (e: Employee) => `${e.name} (${e.title})`;
const people = (xs: Employee[]) => (xs.length ? xs.map(person).join(', ') : 'none');

export const sharedNotesPath = (project: Project) => join(project.folder, 'OFFICE.md');

export function buildHandbook(e: Employee, project: Project, who: Neighbours, allowedNames: string[], config: Config): string {
  const manager = who.manager ? person(who.manager) : 'the owner (the human who runs this office)';
  const rights = e.permission === 'read_only'
    ? 'You may read files but not change them.'
    : 'You may create and edit files inside the work folder. You cannot run commands.';
  const lines = [
    `You are ${e.name}, ${e.title}, one of the AI employees in the owner's office, working on the project "${project.name}".`,
    e.description ? `Your job: ${e.description}` : '',
    '',
    'How the office works',
    `- Your manager: ${manager}. Your reports: ${people(who.reports)}. Your peers: ${people(who.peers)}.`
      + (who.lines.length ? ` Direct lines: ${people(who.lines)}.` : ''),
    '- Every employee is a separate session. You share files, not memory: a reader knows only what your message says.',
    '- Mail reaches you at the start of a turn, and the turn says where your final answer goes. To tell anyone else, use the '
      + 'office tool send_message (kinds: instruction for your reports, question, report, answer, note).',
    `- You may message only: ${allowedNames.join(', ') || 'nobody'}.`,
    '- Never wait, sleep or poll for a reply. End your turn; the office wakes you when mail arrives.',
    '- Keep messages short and complete. Point to files by absolute path instead of pasting them.',
    '- If you are blocked or need a decision, send your manager a question and end the turn.',
    '- show_item puts an image, file, page, link or snippet in front of the owner. request_review asks for a verdict on finished work.',
    `- Work folder: ${project.folder}.`
      + (project.extraFolders.length ? ` Also visible: ${project.extraFolders.join(', ')} (${e.vaultWrite ? 'you may edit there' : 'read only'}).` : ''),
    `- ${rights}`,
    `- Shared notes for this project: ${sharedNotesPath(project)}. Read them before your first task.`,
    ...(config.houseRules.length + config.extraRules.length ? ['', 'House rules', ...[...config.houseRules, ...config.extraRules].map((r) => `- ${r}`)] : []),
    ...(project.brief ? ['', `Project brief: ${project.brief}`] : []),
  ];
  return lines.filter((l, i) => l !== '' || lines[i - 1] !== '').join('\n').trim();
}

/** Where the final answer of this turn goes. */
export type Target = { to: 'owner' } | { to: 'employee'; name: string; as: string } | { to: 'nobody'; manager: string };

export interface WakeUp {
  batch: Message[];
  nameOf: (id: string) => string;
  target: Target;
  /** The last try at this mail was cut off. */
  retry: boolean;
  /** The earlier conversation could not be reopened. */
  fresh: boolean;
}

const clock = (t: number) => new Date(t).toTimeString().slice(0, 5);

export function buildWakeUp(w: WakeUp): string {
  const out: string[] = [`Office mail (${w.batch.length} ${w.batch.length === 1 ? 'message' : 'messages, oldest first'})`, ''];
  w.batch.forEach((m, i) => {
    out.push(`[${i + 1}] ${m.kind.replace('_', ' ')} from ${w.nameOf(m.fromId)}, ${clock(m.createdAt)}`);
    out.push(m.body.trim());
    if (m.files.length) out.push(`Files: ${m.files.join(', ')}`);
    if (m.note) out.push(`(Office check: ${m.note})`);
    out.push('');
  });
  const t = w.target;
  if (t.to === 'owner') out.push('Your final answer this turn is shown to the owner.');
  else if (t.to === 'employee') out.push(`Your final answer this turn is delivered to ${t.name} as ${t.as}. Use send_message only for anyone else.`);
  else out.push(`Your final answer this turn is not delivered to anyone; the owner can read it in your chat. If ${t.manager} or someone else needs to know, use send_message.`);
  if (w.retry) out.push('Note: your last turn on this mail was cut off. Nothing you sent in it was delivered; files you wrote are still on disk. Do it again from the mail above.');
  if (w.fresh) out.push('Note: your earlier conversation could not be reopened, so this is a fresh start. Check the work folder and the shared notes for what exists already.');
  return out.join('\n');
}
