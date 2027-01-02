// The team panel: the pages, then everyone by project, then how much of each program has been used today.
// The top and the foot stay put; only the list of people scrolls. Rows never reorder themselves under the pointer.
import { Archive, ChevronDown, ChevronRight, Ellipsis, Inbox, ListChecks, Moon, Network, PanelLeft, Pin, PinOff, Plus, Search, Settings as Gear, Sun, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { IconButton, StateDot, Tip, toneText } from '@/components/bits';
import type { Employee, Project, VendorRow } from '@/lib/types';
import { effortName, modelName, stateOf, vendorName, type StateKey } from '@/lib/words';
import { cn } from '@/lib/utils';
import { call } from '@/lib/office';
import { asksIn, attempt, fold, openChat, openForm, openTab, refresh, setFilter, toast, togglePanel, usedBy, useEveryone, useOffice } from '@/store';

/** The state a folded project shows: the most pressing one among its people. */
function worst(list: Employee[]): { key: StateKey; word: string } | null {
  const order: StateKey[] = ['blocked', 'resume', 'waiting', 'working', 'new'];
  const key = order.find((k) => list.some((e) => stateOf(e).key === k));
  return key ? { key, word: key === 'blocked' ? 'Stopped' : key === 'resume' ? 'Needs a Resume' : key === 'waiting' ? 'Needs you' : key === 'new' ? 'New' : 'Working' } : null;
}

/** Employees of one project, each with how deep it sits, and whether anyone works under it. */
function tree(list: Employee[], closed: string[]) {
  const here = new Set(list.map((e) => e.id));
  const out: Array<{ e: Employee; depth: number; kids: boolean }> = [];
  const walk = (parent: string | null, depth: number) => {
    for (const e of list) {
      const top = !e.managerId || !here.has(e.managerId);
      if (parent === null ? !top : e.managerId !== parent) continue;
      const kids = list.some((x) => x.managerId === e.id);
      out.push({ e, depth, kids });
      if (kids && depth < 8 && !closed.includes(`e:${e.id}`)) walk(e.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** One line of the panel. The name takes the room; a state word and the row's own buttons follow. */
function Row({ active = false, depth = 0, icon, label, sub, hint, state, twist, actions, onClick, test = 'row', name, dim = false }: {
  active?: boolean; depth?: number; icon?: ReactNode; label: string; sub?: string; hint?: string; state?: { key: StateKey; word: string } | null; dim?: boolean;
  twist?: { open: boolean; label: string; onToggle: () => void } | null; actions?: ReactNode; onClick: () => void; test?: string; name?: string;
}) {
  return (
    <div data-test={test} data-name={name ?? label} data-active={active || undefined}
      className={cn('group/row flex h-7 items-center rounded-md pr-1 text-sidebar-foreground/85 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-within:bg-sidebar-accent',
        active && 'bg-sidebar-accent font-medium text-sidebar-accent-foreground')}
      style={{ paddingLeft: 4 + depth * 14 }}>
      {twist
        ? <button type="button" aria-label={twist.label} aria-expanded={twist.open} onClick={twist.onToggle} className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground">
          {twist.open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        </button>
        : twist === null ? <span className="size-5 shrink-0" /> : null}
      <button type="button" title={hint} onClick={onClick} className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring">
        {icon}
        <span className={cn('min-w-0 truncate', dim && 'opacity-60')}>{label}</span>
        {sub && <span className="min-w-0 shrink-[2] truncate text-xs font-normal text-muted-foreground">{sub}</span>}
        {state && (
          <span className={cn('ml-auto flex shrink-0 items-center gap-1.5 pl-1 text-xs font-normal', toneText(state.key))} data-test="row-state">
            <StateDot state={state.key} />{state.word}
          </span>
        )}
      </button>
      {actions && <div className="flex shrink-0 items-center opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100">{actions}</div>}
    </div>
  );
}

/** A small button on a row: it shows when the row is pointed at or has the keyboard. */
function RowButton({ label, onClick, children, test }: { label: string; onClick: () => void; children: ReactNode; test?: string }) {
  return (
    <Tip text={label} side="right">
      <button type="button" aria-label={label} data-test={test} onClick={onClick}
        className="flex size-6 items-center justify-center rounded text-muted-foreground outline-none hover:bg-background/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring">
        {children}
      </button>
    </Tip>
  );
}

const Heading = ({ children, action }: { children: ReactNode; action?: ReactNode }) => (
  <div className="sticky top-0 z-10 flex h-7 items-center bg-sidebar pr-1 pl-2.5 text-xs font-medium text-muted-foreground" data-test="section">
    <span className="flex-1">{children}</span>{action}
  </div>
);

/** The two marks of the tidy-up, set by hand: this chat stays whatever a tidy-up says, and this chat is out of the way. */
const keepIt = (e: Employee) => attempt(async () => {
  await call('keep', e.id, !e.keep);
  toast(e.keep ? `${e.name} is no longer marked to keep.` : `${e.name} is kept: no tidy-up lets it go.`);
  refresh();
});
const restIt = (e: Employee, asleep: boolean) => attempt(async () => { await call('rest', e.id, asleep); refresh(); });

function PersonRow({ e, depth, kids, closed, active, showProject = false }: { e: Employee; depth: number; kids: boolean; closed: string[]; active: string; showProject?: boolean }) {
  const st = stateOf(e);
  const shut = closed.includes(`e:${e.id}`);
  const asleep = e.asleepAt != null;
  const about = `${e.title ? `${e.title}. ` : ''}${vendorName(e.vendor)} ${modelName(e.model)}${e.effort ? `, ${effortName(e.effort).toLowerCase()} effort` : ''}`;
  return (
    <Row name={e.name} label={e.name} sub={showProject ? e.project : undefined} depth={depth} active={active === `chat:${e.id}`} onClick={() => openChat(e.id)} dim={asleep}
      hint={`${about}${asleep ? '. Asleep: kept whole, and writing to it wakes it' : ''}${e.keep ? `. Kept${e.keepNote ? ` (${e.keepNote})` : ''}` : ''}`}
      state={st.word ? { key: st.key, word: st.word } : null}
      twist={kids ? { open: !shut, label: `${shut ? 'Show' : 'Hide'} who works under ${e.name}`, onToggle: () => fold(`e:${e.id}`) } : null}
      actions={<>
        {e.tier === 'worker' && (
          <RowButton test="keep" label={e.keep ? `Stop keeping ${e.name}: a tidy-up may let it go` : `Keep ${e.name}: no tidy-up lets it go`} onClick={() => keepIt(e)}>
            {e.keep ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
          </RowButton>
        )}
        {e.tier === 'worker' && (asleep
          ? <RowButton test="wake" label={`Wake ${e.name}`} onClick={() => restIt(e, false)}><Sun className="size-3.5" /></RowButton>
          : <RowButton test="sleep" label={`Put ${e.name} to sleep: out of the way until it is written to`} onClick={() => restIt(e, true)}><Moon className="size-3.5" /></RowButton>)}
        <RowButton test="add" label={`Hire someone under ${e.name}`} onClick={() => openForm({ kind: 'hire', under: e })}><Plus className="size-3.5" /></RowButton>
      </>} />
  );
}

function ProjectRows({ p, closed, active, sortable }: { p: Project; closed: string[]; active: string; sortable: number }) {
  const staff = p.employees.filter((e) => e.tier !== 'orchestrator');
  // Chats asleep with nothing to say and nobody under them are gathered under one folded line, out of the way.
  const resting = staff.filter((e) => e.asleepAt != null && e.status === 'idle' && !e.waiting && !e.unread && !e.queued && !staff.some((x) => x.managerId === e.id));
  const awake = staff.filter((e) => !resting.includes(e));
  const restOpen = closed.includes(`z:${p.id}`);
  // The orchestrator's own project has nobody else in it: it is shown under "Company", not here.
  if (!staff.length && p.employees.length) return null;
  const open = !closed.includes(p.id);
  const hasManager = staff.some((e) => e.tier === 'manager');
  return (
    <>
      <Row test="row-project" label={p.name} hint={p.brief || p.name} onClick={() => fold(p.id)} state={open ? null : worst(staff)}
        twist={{ open, label: `${open ? 'Fold' : 'Unfold'} ${p.name}`, onToggle: () => fold(p.id) }}
        actions={<>
          <RowButton label={`${p.name}: its brief and folder, rename it, or end it`} onClick={() => openForm({ kind: 'projectEdit', project: p })}><Ellipsis className="size-3.5" /></RowButton>
          {/* A project with nobody to run it (made from the terminal, say) is given its manager first. */}
          {hasManager
            ? <RowButton test="add" label={`Hire someone into ${p.name}`} onClick={() => openForm({ kind: 'hire', projectId: p.id, projectName: p.name })}><Plus className="size-3.5" /></RowButton>
            : <RowButton test="add" label={`Give ${p.name} a manager`} onClick={() => openForm({ kind: 'hire', projectId: p.id, projectName: p.name, asManager: true })}><Plus className="size-3.5" /></RowButton>}
        </>} />
      {open && tree(awake, closed).map(({ e, depth, kids }) => <PersonRow key={e.id} e={e} depth={depth + 1} kids={kids} closed={closed} active={active} />)}
      {open && resting.length > 0 && (
        <>
          <Row test="row-asleep" name={`${p.name} asleep`} label="Asleep" sub={String(resting.length)} depth={1} dim onClick={() => fold(`z:${p.id}`)}
            hint="Chats nobody has used for a while. Each is kept whole; writing to one wakes it."
            twist={{ open: restOpen, label: `${restOpen ? 'Hide' : 'Show'} the sleeping chats of ${p.name}`, onToggle: () => fold(`z:${p.id}`) }}
            actions={sortable > 0 && (
              <RowButton test="sort-now" label="Ask for the sleeping chats to be sorted now: which stay, which are archived" onClick={() => attempt(async () => {
                const r = await call<{ asked: string[]; chats: number }>('sortNow');
                toast(`${r.asked.join(' and ')} ${r.asked.length === 1 ? 'is' : 'are'} sorting ${r.chats} sleeping ${r.chats === 1 ? 'chat' : 'chats'}.`);
                refresh();
              })}><ListChecks className="size-3.5" /></RowButton>
            )} />
          {restOpen && resting.map((e) => <PersonRow key={e.id} e={e} depth={2} kids={false} closed={closed} active={active} />)}
        </>
      )}
      {open && !staff.length && <div className="py-1 pl-9 text-xs text-muted-foreground">Nobody here yet.</div>}
    </>
  );
}

/** Turns today for one program, as a gauge when there is a limit to read it against. */
function Use({ v, used }: { v: VendorRow; used: boolean }) {
  const bad = v.state === 'signed_out' || v.state === 'limited' || v.state === 'broken' || (v.state === 'missing' && used);
  const turns = `${v.callsToday} ${v.callsToday === 1 ? 'turn' : 'turns'} today`;
  const word = v.state === 'signed_out' ? 'signed out' : v.state === 'limited' ? 'at its plan limit' : v.state === 'broken' ? 'not working' : v.state === 'missing' ? 'not installed'
    : v.planUse !== null ? `${turns}, ${Math.round(v.planUse * 100)}% of plan` : turns;
  // The gauge reads the share of the plan when the program reports one, else the share of the office's own daily limit.
  const share = v.planUse !== null ? v.planUse : v.dailyCap ? v.callsToday / v.dailyCap : null;
  return (
    <div className="flex flex-col gap-1 px-2.5 py-1" data-test="use"
      title={`Turns ${vendorName(v.vendor)} has run today, out of the ${v.dailyCap || 'unlimited'} the office allows.${v.planUse !== null ? ' Then the share of your plan used, as the program itself reports it.' : ''}`}>
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-sidebar-foreground/85">{vendorName(v.vendor)}</span>
        <span className={cn('truncate tabular-nums', bad ? 'text-waiting' : 'text-muted-foreground')}>{word}</span>
      </div>
      {share !== null && !bad && (
        <div className="h-1 overflow-hidden rounded-full bg-sidebar-accent" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.min(1, share) * 100)} aria-label={`${vendorName(v.vendor)} used today`}>
          <div className={cn('h-full rounded-full', share >= 0.9 ? 'bg-waiting' : 'bg-foreground/45')} style={{ width: `${Math.max(2, Math.min(100, share * 100))}%` }} />
        </div>
      )}
    </div>
  );
}

export function Team() {
  const status = useOffice((s) => s.status);
  const active = useOffice((s) => s.active);
  const closed = useOffice((s) => s.left.closed);
  const filter = useOffice((s) => s.filter);
  const all = useEveryone();
  const asks = asksIn(status);
  const t = status?.totals;
  const q = filter.trim().toLowerCase();
  const chiefs = all.filter((e) => e.tier === 'orchestrator');

  return (
    <div className="flex h-full w-full min-w-0 flex-col bg-sidebar text-sidebar-foreground" data-test="team">
      <div className="drag flex h-11 shrink-0 items-center justify-end px-2">
        <IconButton label="Hide the team panel (Cmd-B)" onClick={() => togglePanel('left')}><PanelLeft /></IconButton>
      </div>
      <div className="px-2 pb-2">
        <div className="flex h-7 items-center gap-1.5 rounded-md border border-sidebar-border bg-background/40 px-2 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/40">
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input value={filter} onChange={(ev) => setFilter(ev.target.value)} placeholder="Find someone" aria-label="Find an employee or a project" data-test="find"
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground" />
          {filter && <button type="button" aria-label="Clear" className="text-muted-foreground hover:text-foreground" onClick={() => setFilter('')}><X className="size-3.5" /></button>}
        </div>
      </div>
      {status && (
        <nav className="flex flex-col gap-px px-2 pb-2" aria-label="Pages">
          <Row test="row-page" label="Inbox" icon={<Inbox className="size-4 text-muted-foreground" />} active={active === 'inbox'} onClick={() => openTab('inbox')}
            state={asks ? { key: 'waiting', word: `${asks} ${asks === 1 ? 'needs' : 'need'} you` } : t?.unread ? { key: 'new', word: `${t.unread} new` } : null} />
          <Row test="row-page" label="Team graph" icon={<Network className="size-4 text-muted-foreground" />} active={active === 'graph'} onClick={() => openTab('graph')} />
          <Row test="row-page" label="Archive" icon={<Archive className="size-4 text-muted-foreground" />} active={active === 'archive'} onClick={() => openTab('archive')}
            sub={t?.archived ? String(t.archived) : undefined} />
        </nav>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2" data-test="tree">
        {status && (q ? (() => {
          const hit = all.filter((e) => `${e.name} ${e.title} ${e.project}`.toLowerCase().includes(q));
          const projects = status.projects.filter((p) => p.name.toLowerCase().includes(q) && p.employees.some((e) => e.tier !== 'orchestrator'));
          return (
            <>
              <Heading>Found</Heading>
              {/* Two people can share a name in different projects, so each is shown with its project. */}
              {hit.map((e) => <PersonRow key={e.id} e={e} depth={0} kids={false} closed={closed} active={active} showProject />)}
              {projects.map((p) => <Row key={p.id} test="row-project" label={p.name} sub="project" twist={null} onClick={() => { setFilter(''); if (closed.includes(p.id)) fold(p.id); }} />)}
              {!hit.length && !projects.length && <div className="px-2.5 py-1 text-muted-foreground">No one matches.</div>}
            </>
          );
        })() : (
          <>
            {/* Whoever runs the whole company sits above the projects, not inside one. */}
            {chiefs.length > 0 && <><Heading>Company</Heading>{chiefs.map((e) => <PersonRow key={e.id} e={e} depth={0} kids={false} closed={closed} active={active} />)}</>}
            <Heading action={<RowButton test="add-project" label="New project" onClick={() => openForm({ kind: 'project' })}><Plus className="size-3.5" /></RowButton>}>Projects</Heading>
            {status.projects.map((p) => <ProjectRows key={p.id} p={p} closed={closed} active={active} sortable={t?.sortable ?? 0} />)}
          </>
        ))}
      </div>
      {status && (
        <div className="flex shrink-0 flex-col gap-px border-t border-sidebar-border px-2 py-2">
          {status.vendors.map((v) => <Use key={v.vendor} v={v} used={usedBy(status, v.vendor)} />)}
          <Row test="row-page" label="Settings" icon={<Gear className="size-4 text-muted-foreground" />} active={active === 'settings'} onClick={() => openTab('settings')} />
        </div>
      )}
    </div>
  );
}
