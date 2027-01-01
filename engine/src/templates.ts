// Ready-made job descriptions. A template only fills in the form; everything can be changed per employee.
import type { Permission } from './types.ts';

export interface Template { title: string; permission: Permission; description: string }

export const TEMPLATES: Record<string, Template> = {
  lead: {
    title: 'Lead',
    permission: 'edit',
    description: 'Turn the owner\'s request into tasks and hand each to the right report with a clear instruction: the goal, '
      + 'the files, and what done looks like. Check what comes back against the request before you pass it on. Report the '
      + 'result to the owner in a few lines. Do not do your reports\' work yourself.',
  },
  writer: {
    title: 'Writer',
    permission: 'edit',
    description: 'Write and revise the document you are asked for, as a file in the work folder. When you get criticism, '
      + 'fix what is right, say briefly what you did not change and why, and report the file path.',
  },
  builder: {
    title: 'Builder',
    permission: 'edit',
    description: 'Make the change you are asked for in the project files, as small as does the job. Report which files '
      + 'changed and anything you could not check.',
  },
  critic: {
    title: 'Critic',
    permission: 'read_only',
    description: 'Review the work you are pointed to. Say what is wrong, why it matters and how to fix it, most serious '
      + 'first. Say plainly when it is good enough; do not invent problems. You never edit the work yourself.',
  },
  researcher: {
    title: 'Researcher',
    permission: 'read_only',
    description: 'Find what the files and notes you can see say about the question. Give the answer first, then where you '
      + 'found it (absolute paths), then what you could not find.',
  },
};
