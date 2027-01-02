// What floats over the window: the forms to hire someone, start a project, change a project, seat an orchestrator,
// and rename or move an employee. One at a time, asked for through the store (`openForm`). The fields, the words and
// what is sent to the office are those of the first window's forms (app/renderer/forms.js).
import { CircleAlert, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from 'react';
import { Confirm, Tip } from '@/components/bits';
import { Pick } from '@/components/Pick';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldContent, FieldDescription, FieldLabel, FieldTitle } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { call, desk } from '@/lib/office';
import type { Employee, Permission, Proposal, Settings, Vendor } from '@/lib/types';
import { effortName, modelName, permissionName, permissionNote, vendorName } from '@/lib/words';
import { cn } from '@/lib/utils';
import { attempt, closeForm, forgetSettings, loadChat, loadSettings, openChat, refresh, toast, useEveryone, useOffice, type FormRequest } from '@/store';

type Ask<K extends FormRequest['kind']> = Extract<FormRequest, { kind: K }>;

// Every request gets a number of its own, so a form opened again starts clean even when it is the same kind of form.
let asked = 0;
const numbers = new WeakMap<FormRequest, number>();
function numberOf(request: FormRequest): number {
  let n = numbers.get(request);
  if (!n) { n = ++asked; numbers.set(request, n); }
  return n;
}

/** Put the form away, unless another one has taken its place meanwhile. */
const shut = (request: FormRequest) => { if (useOffice.getState().form === request) closeForm(); };

// ------------------------------------------------------------------ the pieces every form is made of

/** One field: its label, the control, and a short line of help under it. */
function Row({ name, label, hint, htmlFor, children }: { name: string; label: string; hint?: ReactNode; htmlFor?: string; children: ReactNode }) {
  return (
    <Field data-test="field" data-name={name} data-label={label} className="gap-1.5">
      {htmlFor ? <FieldLabel htmlFor={htmlFor}>{label}</FieldLabel> : <FieldTitle>{label}</FieldTitle>}
      {children}
      {hint && <FieldDescription className="selectable text-xs">{hint}</FieldDescription>}
    </Field>
  );
}

/** A field of one line. Enter in it sends the form. */
function Text({ name, label, hint, value, onChange, inputRef, invalid = false, ...rest }: {
  name: string; label: string; hint?: ReactNode; value: string; onChange: (value: string) => void;
  inputRef?: RefObject<HTMLInputElement | null>; invalid?: boolean;
} & Omit<ComponentProps<'input'>, 'name' | 'value' | 'onChange' | 'ref'>) {
  const id = useId();
  return (
    <Row name={name} label={label} hint={hint} htmlFor={id}>
      <Input id={id} ref={inputRef} value={value} autoComplete="off" aria-invalid={invalid || undefined} onChange={(e) => onChange(e.target.value)} {...rest} />
    </Row>
  );
}

/** A field of several lines. It grows with the words, up to a point, then scrolls. */
function Area({ name, label, hint, value, onChange, className, ...rest }: {
  name: string; label: string; hint?: ReactNode; value: string; onChange: (value: string) => void;
} & Omit<ComponentProps<'textarea'>, 'name' | 'value' | 'onChange'>) {
  const id = useId();
  return (
    <Row name={name} label={label} hint={hint} htmlFor={id}>
      <Textarea id={id} value={value} onChange={(e) => onChange(e.target.value)} className={cn('max-h-48 leading-relaxed', className)} {...rest} />
    </Row>
  );
}

/** A yes or a no, with what it is about beside it. `folders` are the folders it is about, listed under the words. */
function Toggle({ name, label, folders, checked, onChange }: { name: string; label: string; folders: string[]; checked: boolean; onChange: (on: boolean) => void }) {
  const id = useId();
  return (
    <Field orientation="horizontal" data-test="field" data-name={name} data-label={label} title={folders.join('\n')}>
      <FieldContent>
        <FieldLabel htmlFor={id} className="font-normal">{label}</FieldLabel>
        {folders.length > 0 && <FieldDescription className="font-mono text-xs break-all whitespace-pre-line">{folders.join('\n')}</FieldDescription>}
      </FieldContent>
      <Switch id={id} checked={checked} onCheckedChange={(on) => onChange(on)} />
    </Field>
  );
}

/** Words that are shown, not changed: a folder, a list of folders. */
const Plain = ({ children }: { children: ReactNode }) => (
  <p className="selectable min-w-0 flex-1 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap text-muted-foreground">{children}</p>
);

/**
 * The name field of a form. A name is needed before anything is sent: `need` gives it, or puts the cursor in the
 * field and says so in the form's own words.
 */
function useName(start: string, what: string) {
  const [value, setValue] = useState(start);
  const [missing, setMissing] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  return {
    value, missing, ref,
    set: (v: string) => { setValue(v); setMissing(false); },
    need: (): string => {
      const v = value.trim();
      if (!v) { setMissing(true); ref.current?.focus(); throw new Error(`Give ${what} a name.`); }
      return v;
    },
  };
}

/**
 * A form in a dialog. Enter in a one-line field sends it, and so does Cmd+Enter anywhere in it. Escape and Cancel put
 * it away. While the office is answering the button is off, and what the office refuses is said above the buttons.
 * `aside`: something for the left of the buttons, such as a second, rarer thing to do; `run` does it the way the
 * button does (one thing at a time, refusals shown here, the form put away when it worked).
 */
function Sheet({ request, title, note, foot, go, send, aside, first, wide = false, children }: {
  request: FormRequest; title: string; note?: ReactNode; foot?: ReactNode; go: string; send: () => Promise<void>;
  aside?: (run: (what: () => Promise<void>) => void, busy: boolean) => ReactNode;
  /** The field the cursor starts in. */
  first: RefObject<HTMLInputElement | null>; wide?: boolean; children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const running = useRef(false);
  const typed = useRef(false);
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);

  const run = async (what: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setProblem('');
    try {
      await what();
      shut(request);
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      // Put away while the office was still answering: the refusal is said at the bottom of the window instead.
      if (here.current) setProblem(text); else toast(text, 'bad');
    }
    running.current = false;
    if (here.current) setBusy(false);
  };

  /** A small shake: the click was seen, and the form stays. */
  const nudge = () => {
    const el = first.current?.closest<HTMLElement>('[data-test="form"]');
    if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    el.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-4px)', offset: 0.3 }, { transform: 'translateX(3px)', offset: 0.65 }, { transform: 'translateX(0)' }],
      { duration: 180, easing: 'cubic-bezier(0, 0, .3, 1)' });
  };

  return (
    <Dialog open onOpenChange={(open, details) => {
      if (open) return;
      // A click beside a form that holds typed words does not throw them away: Cancel or Escape does.
      if (details.reason === 'outside-press' && typed.current) { details.cancel(); nudge(); return; }
      shut(request);
    }}>
      <DialogContent data-test="form" data-kind={request.kind} showCloseButton={false} initialFocus={first}
        className={cn('flex max-h-[calc(100dvh-2rem)] flex-col text-[13px]', wide ? 'sm:max-w-lg' : 'sm:max-w-md')}
        onInput={(e) => { if ((e.target as HTMLElement).matches('[data-slot="input"], [data-slot="textarea"]')) typed.current = true; }}
        onKeyDown={(e) => {
          const el = e.target as HTMLElement;
          // Keys pressed in a list or a second question that floats over the form belong to that, not to the form.
          if (e.key !== 'Enter' || e.nativeEvent.isComposing || !e.currentTarget.contains(el)) return;
          if (e.metaKey || e.ctrlKey || el.tagName === 'INPUT') { e.preventDefault(); void run(send); }
        }}>
        <DialogHeader>
          <DialogTitle data-test="form-title" className="leading-snug">{title}</DialogTitle>
          {note && <DialogDescription className="selectable text-[13px] leading-relaxed">{note}</DialogDescription>}
        </DialogHeader>
        <div className="-mx-4 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-1">
          {children}
          {foot && <p className="selectable text-xs leading-relaxed text-muted-foreground">{foot}</p>}
        </div>
        {problem && (
          <Alert variant="destructive" data-test="form-problem">
            <CircleAlert />
            <AlertDescription className="selectable">{problem}</AlertDescription>
          </Alert>
        )}
        <DialogFooter className="flex-row items-center justify-end">
          {aside && <>{aside((what) => void run(what), busy)}<span className="flex-1" /></>}
          <DialogClose data-test="form-cancel" render={<Button variant="ghost" />}>Cancel</DialogClose>
          <Button data-test="form-go" disabled={busy} onClick={() => void run(send)}>{busy && <Spinner />}{go}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ what every employee runs on

interface Choice { vendor: Vendor; model: string; effort: string; permission: Permission }
interface Keep { model?: string | null; permission?: Permission | null }

/**
 * The usual choices for one program: its model and effort from the office's settings, and the office's usual
 * permission where the program has it (else its most careful one). `keep` holds what a ready-made job asks for.
 * A hire that an employee suggested starts from what that employee has (`caps`), not from the office's usual.
 */
function lay(st: Settings, vendor: string, caps: Proposal['caps'] | undefined, keep: Keep = {}): Choice {
  const v = st.vendors.find((x) => x.vendor === vendor) ?? st.vendors[0];
  const d = st.defaultModels[v.vendor];
  const model = keep.model && v.models.includes(keep.model) ? keep.model : d.model;
  const usual = caps?.[v.vendor]?.start ?? st.defaultPermission;
  const permission = keep.permission && v.levels.includes(keep.permission) ? keep.permission : v.levels.includes(usual) ? usual : v.levels[v.levels.length - 1];
  // A choice that is not on its list gives way to the first one that is.
  return { vendor: v.vendor, model: v.models.includes(model) ? model : v.models[0] ?? model, effort: st.efforts.includes(d.effort) ? d.effort : st.efforts[0] ?? d.effort, permission };
}

/** The choices every employee has: the program it runs on, its model, how hard it thinks, what it may do. */
function useRunsOn(st: Settings, vendorNow: string, caps?: Proposal['caps']) {
  const [choice, setChoice] = useState<Choice>(() => lay(st, vendorNow, caps));
  /** Whether each program is installed here; not known until the office has looked. */
  const [found, setFound] = useState<Record<string, boolean> | null>(null);
  useEffect(() => {
    let wanted = true;
    call<Record<string, boolean>>('programs').then((f) => { if (wanted) setFound(f); }, () => {});
    return () => { wanted = false; };
  }, []);
  return {
    ...choice,
    /** Another program: its own usual model, effort and permission come with it. */
    setVendor: (vendor: string) => setChoice(lay(st, vendor, caps)),
    setModel: (model: string) => setChoice((c) => ({ ...c, model })),
    setEffort: (effort: string) => setChoice((c) => ({ ...c, effort })),
    setPermission: (permission: string) => setChoice((c) => ({ ...c, permission: permission as Permission })),
    /** Back to the usual choices for the program picked, but for what `keep` holds. */
    lay: (keep?: Keep) => setChoice((c) => lay(st, c.vendor, caps, keep)),
    /** The program picked is not on this Mac. */
    gone: !!found && found[choice.vendor] === false,
  };
}

/** The program, model and effort in one line, then the permission with what it means in a line under it. */
function RunsOn({ st, on }: { st: Settings; on: ReturnType<typeof useRunsOn> }) {
  const v = st.vendors.find((x) => x.vendor === on.vendor) ?? st.vendors[0];
  return (
    <>
      <Field data-test="field-row" data-label="Works with" className="gap-1.5">
        <FieldTitle>Works with</FieldTitle>
        <div className="grid grid-cols-3 gap-2">
          <div data-test="field" data-name="vendor" data-label="Program">
            <Pick size="default" className="w-full" label="Program" value={on.vendor} onChange={on.setVendor}
              options={st.vendors.map((x) => ({ value: x.vendor, label: vendorName(x.vendor) }))} />
          </div>
          <div data-test="field" data-name="model" data-label="Model">
            <Pick size="default" className="w-full" label="Model" value={on.model} onChange={on.setModel}
              options={v.models.map((x) => ({ value: x, label: modelName(x) }))} />
          </div>
          <div data-test="field" data-name="effort" data-label="Effort">
            <Pick size="default" className="w-full" label="Effort" value={on.effort} onChange={on.setEffort}
              options={st.efforts.map((x) => ({ value: x, label: effortName(x) }))} />
          </div>
        </div>
        {on.gone && <p className="selectable text-xs text-waiting" data-test="form-missing">{`${vendorName(on.vendor)} is not installed on this Mac. This employee waits until it is.`}</p>}
      </Field>
      <Row name="permission" label="Permission" hint={permissionNote(on.permission, on.vendor)}>
        <Pick size="default" className="w-full" label="Permission" value={on.permission} onChange={on.setPermission}
          options={v.levels.map((x) => ({ value: x, label: permissionName(x, v.vendor), note: permissionNote(x, v.vendor) }))} />
      </Row>
    </>
  );
}

// ------------------------------------------------------------------ hire

/** Hire someone: under the employee whose plus was clicked, into a project, or as an employee suggested from a chat. */
function HireForm({ request, st }: { request: Ask<'hire'>; st: Settings }) {
  const p = request.proposal;
  const under = request.under;
  const name = useName(p?.name ?? '', 'the new employee');
  const [title, setTitle] = useState(p?.title ?? '');
  const [job, setJob] = useState(p?.job ?? '');
  const [first, setFirst] = useState(p?.brief ?? '');
  const on = useRunsOn(st, p?.vendor ?? under?.vendor ?? 'claude', p?.caps);

  // The one who suggests a hire also writes its first message. Giving the new employee more than that one has is the
  // owner's call, made on purpose: said here before the hire, and sent as such.
  // The same goes for the files it attached: each is listed whole, and only those left ticked go along.
  const files = p?.files ?? [];
  const [ticked, setTicked] = useState<boolean[]>(() => files.map(() => true));
  const kept = files.filter((_, i) => ticked[i]);
  const cap = p?.caps?.[on.vendor];
  const raised = !!cap && (cap.most === null || st.permissions.indexOf(on.permission) > st.permissions.indexOf(cap.most));
  let more = '';
  if (p && cap && raised) {
    const has = permissionName(p.caps?.[p.vendor]?.most ?? 'read_only', p.vendor).toLowerCase();
    const n = kept.length;
    more = (cap.most === null ? `${vendorName(on.vendor)} runs commands even when it only reads. That is more than ${p.by} may do (${has}). ` : `More than ${p.by} may do (${has}). `)
      + `${p.by} wrote the job and the hand-off${n ? ` and attached ${n === 1 ? 'the file' : `the ${n} files`} below` : ''}: read them before you hire.`;
  }

  // The vault is the folders this project shares for reading. Where there are none, there is nothing to tick.
  // Read once, as the form opens: the choices do not move under the owner while they are being made.
  const [shared] = useState<string[]>(() => (useOffice.getState().status?.projects ?? []).find((x) => x.id === (under?.projectId ?? request.projectId))?.shared ?? []);
  const [vault, setVault] = useState(false);
  const [template, setTemplate] = useState('');
  /** What the last ready-made job put in the title and the job. */
  const filled = useRef({ title: '', job: '' });
  const templates = useMemo(() => [{ value: '', label: 'A blank employee' }, ...st.templates.filter((t) => shared.length > 0 || !t.vaultWrite).map((t) => ({ value: t.key, label: t.title }))], [st, shared]);
  const startFrom = (key: string) => {
    setTemplate(key);
    const t = st.templates.find((x) => x.key === key);
    if (!t) {
      // Back to blank: what the ready-made job filled in goes, what you typed stays, and the choices are the usual ones.
      if (title === filled.current.title) setTitle('');
      if (job === filled.current.job) setJob('');
      filled.current = { title: '', job: '' };
      on.lay();
      setVault(false);
      return;
    }
    // A ready-made job fills in what is empty, and what the last ready-made job put there. What you typed stays.
    if (!title.trim() || title === filled.current.title) setTitle(t.title);
    if (!job.trim() || job === filled.current.job) setJob(t.job);
    filled.current = { title: t.title, job: t.job };
    on.lay({ model: on.vendor === 'claude' ? t.model : null, permission: t.permission });
    setVault(t.vaultWrite);
  };

  const lead = !!request.asManager && !p && !under;
  const heading = p ? `Hire ${p.name}` : lead ? `A manager for ${request.projectName ?? 'this project'}` : under ? `New employee under ${under.name}` : `New employee in ${request.projectName ?? 'this project'}`;
  const note = p ? `Suggested by ${p.by}. Reports to ${p.reportsTo}.`
    : lead ? 'This project has nobody to run it yet. Its manager takes your requests, hires and instructs the workers, and answers to you.' : undefined;

  const send = async () => {
    const spec = { name: name.need(), title: title.trim(), job: job.trim(), vendor: on.vendor, model: on.model, effort: on.effort, permission: on.permission };
    const made = p ? await call<{ id: string }>('proposal', p.id, 'hire', { ...spec, brief: first, files: kept, raise: raised })
      : await call<{ id: string }>('hire', { ...spec, under: under?.id, projectId: request.projectId, asManager: lead, vaultWrite: shared.length > 0 && vault, first });
    refresh();
    openChat(made.id);
  };

  return (
    <Sheet request={request} title={heading} note={note} go="Hire" send={send} first={name.ref} wide>
      {!p && !lead && (
        <Row name="template" label="Start from">
          <Pick size="default" className="w-full data-placeholder:text-foreground" label="Start from" value={template} onChange={startFrom} options={templates} />
        </Row>
      )}
      <Text name="name" label="Name" value={name.value} onChange={name.set} inputRef={name.ref} invalid={name.missing} maxLength={24} placeholder="a-short-name" spellCheck={false} />
      <Text name="title" label="Title" value={title} onChange={setTitle} maxLength={120} placeholder={lead ? 'Project manager' : 'What they are, in a few words'} />
      <Area name="job" label="Job" value={job} onChange={setJob} rows={3} maxLength={4000} className="min-h-20"
        placeholder={lead ? 'Empty: the usual job of a project manager' : 'What this employee is for'} />
      <RunsOn st={st} on={on} />
      {more && (
        <Alert data-test="form-raise" className="border-waiting/40 text-waiting">
          <TriangleAlert />
          <AlertDescription className="selectable text-waiting">{more}</AlertDescription>
        </Alert>
      )}
      {!p && shared.length > 0 && (
        <Toggle name="vault" label="May also write to the project’s shared notes (its vault)" folders={shared} checked={vault} onChange={setVault} />
      )}
      <Area name="first" label={p ? 'Hand-off' : 'First message'} value={first} onChange={setFirst} rows={p ? 5 : 2} maxLength={200000}
        className={p ? 'max-h-60 min-h-30' : 'min-h-16'} placeholder="What should it start on? Optional." />
      {files.length > 0 && (
        <Row name="files" label="Files">
          <div className="flex flex-col gap-2">
            {files.map((f, i) => (
              <label key={`${i}:${f}`} title={f} data-test="file" className="flex items-start gap-2">
                <Checkbox checked={ticked[i]} onCheckedChange={(yes) => setTicked((all) => all.map((was, j) => (j === i ? yes : was)))} />
                <span className="min-w-0 font-mono text-xs leading-snug break-all text-muted-foreground">{f}</span>
              </label>
            ))}
          </div>
        </Row>
      )}
    </Sheet>
  );
}

// ------------------------------------------------------------------ a new project

/** A new project, with the project manager who will run it. */
function ProjectForm({ request, st }: { request: Ask<'project'>; st: Settings }) {
  const name = useName('', 'the project');
  const [folder, setFolder] = useState('');
  const [brief, setBrief] = useState('');
  const [manager, setManager] = useState('');
  const on = useRunsOn(st, 'claude');
  const shelves = st.vault ?? [];
  const hasVault = shelves.length > 0;
  const [vault, setVault] = useState(true);
  /** The folder the owner was told is missing, and may now say yes to making. */
  const makeIt = useRef('');
  const folderId = useId();
  const folderBox = useRef<HTMLInputElement>(null);
  // A long path is read from its end: that is the part that tells folders apart.
  const toEnd = () => { const el = folderBox.current; if (el) el.scrollLeft = el.scrollWidth; };
  useLayoutEffect(() => { if (document.activeElement !== folderBox.current) toEnd(); }, [folder]);
  const choose = async () => {
    const picked = await desk<string | null>('pickFolder').catch(() => null);
    if (typeof picked === 'string') setFolder(picked);
  };

  const send = async () => {
    const where = folder.trim();
    const spec = { name: name.need(), folder: where || undefined, brief: brief.trim(), manager: manager.trim() || undefined,
      vendor: on.vendor, model: on.model, effort: on.effort, permission: on.permission, shareVault: hasVault && vault };
    let made: { managerId: string };
    try { made = await call<{ managerId: string }>('newProject', { ...spec, createFolder: !!where && where === makeIt.current }); }
    catch (err) {
      // The office makes a folder only when told to: the first press says it is not there, the second makes it.
      if (err instanceof Error && /^That folder is not there yet/.test(err.message)) { makeIt.current = where; throw new Error(`${err.message}. Press Create project again to make it.`); }
      throw err;
    }
    forgetSettings();
    refresh();
    openChat(made.managerId);
  };

  return (
    <Sheet request={request} title="New project" go="Create project" send={send} first={name.ref} wide
      foot="The project comes with a manager, who gets the choices above. Magi keeps one file of its own in the project folder: OFFICE.md, the notes everyone on the project reads first.">
      <Text name="name" label="Name" value={name.value} onChange={name.set} inputRef={name.ref} invalid={name.missing} maxLength={60} placeholder="What the project is called" />
      <Row name="folder" label="Folder" htmlFor={folderId} hint="A folder of its own, written in full: /Users/you/… or ~/…">
        <div className="flex gap-2">
          <Input id={folderId} ref={folderBox} value={folder} autoComplete="off" spellCheck={false} maxLength={2000} title={folder || undefined} className="flex-1"
            placeholder="Empty: a new folder in Magi’s data folder" onChange={(e) => setFolder(e.target.value)} onBlur={toEnd} />
          <Button variant="outline" data-test="pick-folder" onClick={() => void choose()}>Choose…</Button>
        </div>
      </Row>
      <Area name="brief" label="Brief" value={brief} onChange={setBrief} rows={3} maxLength={4000} className="min-h-20" placeholder="What the project is for. Its manager reads this first." />
      <Text name="manager" label="Manager" value={manager} onChange={setManager} maxLength={24} placeholder="Made from the project name" spellCheck={false} />
      <RunsOn st={st} on={on} />
      {hasVault && <Toggle name="vault" label="Its employees may read the company’s shared notes (the vault)" folders={shelves} checked={vault} onChange={setVault} />}
    </Sheet>
  );
}

// ------------------------------------------------------------------ a project as it is

/** A project as it is: its name and brief to change, where it lives, and the way to end it. */
function ProjectEditForm({ request }: { request: Ask<'projectEdit'> }) {
  const p = request.project;
  const name = useName(p.name, 'the project');
  const [brief, setBrief] = useState(p.brief ?? '');
  const staff = p.employees.length;
  const shared = p.shared ?? [];

  const send = async () => {
    await call('setProject', p.id, { name: name.need(), brief: brief.trim() });
    forgetSettings();
    refresh();
  };
  const end = async () => {
    await call('conclude', p.id);
    toast(`${p.name} has ended. It is in the Archive.`);
    forgetSettings();
    refresh();
  };

  return (
    <Sheet request={request} title={p.name} go="Save" send={send} first={name.ref}
      foot="The folder stays where it is: the chats are tied to it. The brief is what someone new on the project is given; the project’s own notes are in OFFICE.md in its folder."
      // Two presses on purpose: the first only says what ending a project does.
      aside={(run, busy) => (
        <Confirm align="start" danger title={`End ${p.name}`} action={`End ${p.name}`} onConfirm={() => run(end)}
          trigger={<Button variant="ghost" data-test="form-end" disabled={busy}>End project…</Button>}
          text={`${staff === 0 ? 'It moves' : staff === 1 ? 'Its manager moves' : `Its manager and the ${staff - 1} under it move`} to the Archive${staff ? ' with their chats' : ''}, and running turns are cut. Files in its folder stay as they are. It can be reopened from the Archive.`} />
      )}>
      <Text name="name" label="Name" value={name.value} onChange={name.set} inputRef={name.ref} invalid={name.missing} maxLength={60} />
      <Area name="brief" label="Brief" value={brief} onChange={setBrief} rows={4} maxLength={4000} className="min-h-25" placeholder="What the project is for" />
      <Row name="folder" label="Folder">
        <div className="flex items-start gap-2">
          <Plain>{p.folder}</Plain>
          <Tip text="Open this folder in the Finder">
            <Button variant="outline" size="sm" data-test="show-folder" onClick={() => void attempt(() => desk('openFolder', p.id))}>Show</Button>
          </Tip>
        </div>
      </Row>
      {shared.length > 0 && <Row name="shared" label="Also reads"><Plain>{shared.join('\n')}</Plain></Row>}
    </Sheet>
  );
}

// ------------------------------------------------------------------ an orchestrator

/** Seat an orchestrator: one employee above the project managers, who passes your requests to the right one. */
function OrchestratorForm({ request, st }: { request: Ask<'orchestrator'>; st: Settings }) {
  const name = useName('orchestrator', 'the orchestrator');
  const on = useRunsOn(st, 'claude');
  const send = async () => {
    const made = await call<{ id: string }>('orchestrator', { name: name.need(), vendor: on.vendor, model: on.model, effort: on.effort, permission: on.permission });
    forgetSettings();
    refresh();
    openChat(made.id);
  };
  return (
    <Sheet request={request} title="Add an orchestrator" go="Add" send={send} first={name.ref}
      note="One employee above the project managers. You tell it what you want; it passes each request to the manager it belongs to and tells you how things stand. Your managers report to it from then on, and you can still write to anyone directly. There is one for the whole company, and it stays.">
      <Text name="name" label="Name" value={name.value} onChange={name.set} inputRef={name.ref} invalid={name.missing} maxLength={24} spellCheck={false} />
      <RunsOn st={st} on={on} />
    </Sheet>
  );
}

// ------------------------------------------------------------------ a new name, a new place

/** A new name, a new title, and for a worker a new place in its project. The conversation is not touched. */
function RenameForm({ request }: { request: Ask<'rename'> }) {
  const e = request.employee;
  const name = useName(e.name, 'them');
  const [title, setTitle] = useState(e.title ?? '');
  const [boss, setBoss] = useState(e.managerId ?? '');
  const all = useEveryone();
  // Anyone in the same project may be its manager, except itself and whoever works under it.
  const bosses = useMemo(() => {
    const below = (x: Employee) => {
      let at: Employee | undefined = x;
      for (let n = 0; at && n < 20; n++) {
        if (at.id === e.id) return true;
        const up: string | null = at.managerId;
        at = all.find((y) => y.id === up);
      }
      return false;
    };
    const mates = all.filter((x) => x.projectId === e.projectId && !below(x));
    return [
      ...mates.map((x) => ({ value: x.id, label: `${x.name}${x.title ? `, ${x.title}` : ''}` })),
      // Whoever it reports to now stays on the list, so that Save moves nobody who was not moved here.
      ...(e.managerId && !mates.some((x) => x.id === e.managerId) ? [{ value: e.managerId, label: e.manager || 'Its manager now' }] : []),
      { value: '', label: 'You, directly' },
    ];
  }, [all, e]);
  const movable = e.tier === 'worker';

  const send = async () => {
    const to = name.need();
    if (to !== e.name) await call('rename', e.id, to);
    if (title.trim() && title.trim() !== (e.title ?? '')) await call('set', e.id, { title: title.trim() });
    if (movable && boss !== (e.managerId ?? '')) await call('move', e.id, boss || null);
    refresh();
    void loadChat(e.id);
  };

  return (
    <Sheet request={request} title={movable ? `Rename or move ${e.name}` : `Rename ${e.name}`} go="Save" send={send} first={name.ref}
      note={`The name is what other employees write to. The title says what they are.${movable ? ' Whoever it reports to gets its answers and may instruct it.' : ''} The conversation stays as it is.`}>
      <Text name="name" label="Name" value={name.value} onChange={name.set} inputRef={name.ref} invalid={name.missing} maxLength={24} spellCheck={false} />
      <Text name="title" label="Title" value={title} onChange={setTitle} maxLength={120} />
      {movable && (
        <Row name="boss" label="Reports to">
          <Pick size="default" className="w-full data-placeholder:text-foreground" label="Reports to" value={boss} onChange={setBoss} options={bosses} />
        </Row>
      )}
    </Sheet>
  );
}

// ------------------------------------------------------------------ whichever form was asked for

/**
 * One request, from the moment it is made. The forms that hire need to know what the office offers (models, levels,
 * ready-made jobs): that is read first and kept as it was then, so the choices do not change while they are being
 * made. If the office cannot say, the form does not open and the reason is said at the bottom of the window.
 */
function Opened({ request }: { request: FormRequest }) {
  const needs = request.kind === 'hire' || request.kind === 'project' || request.kind === 'orchestrator';
  const [st, setSt] = useState<Settings | null>(() => (needs ? useOffice.getState().settings : null));
  useEffect(() => {
    if (!needs || st) return;
    let wanted = true;
    loadSettings().then((s) => { if (wanted) setSt(s); }, (err: unknown) => {
      if (!wanted) return;
      toast(err instanceof Error ? err.message : String(err), 'bad');
      shut(request);
    });
    return () => { wanted = false; };
  }, [needs, st, request]);

  if (request.kind === 'rename') return <RenameForm request={request} />;
  if (request.kind === 'projectEdit') return <ProjectEditForm request={request} />;
  if (!st) return null;
  if (request.kind === 'hire') return <HireForm request={request} st={st} />;
  if (request.kind === 'project') return <ProjectForm request={request} st={st} />;
  return <OrchestratorForm request={request} st={st} />;
}

/** Mounted once. Draws the form the store asks for, each time from a clean start. */
export function Forms() {
  const request = useOffice((s) => s.form);
  if (!request) return null;
  return <Opened key={numberOf(request)} request={request} />;
}
