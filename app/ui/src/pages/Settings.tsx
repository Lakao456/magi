// Settings, as a page of plain rows: the programs the employees run on and their sign-ins, what those programs bring
// with them, what a new employee starts with, the office's limits, and this Mac. The rows, the words and what each
// control asks of the office are those of the first window (app/renderer/settings.js). What the programs bring is
// shown as lists to open, one line or chip for each thing, never as a sentence of names.
import { Check, ChevronRight, Search, X } from 'lucide-react';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Blank, Group, Page, Section, StateBadge, Tip } from '@/components/bits';
import { Pick, type Option } from '@/components/Pick';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { call, desk } from '@/lib/office';
import type { Capabilities, Connection, Settings, Status, Vendor, VendorState } from '@/lib/types';
import { clip, clock, effortName, modelName, permissionName, permissionNote, vendorName } from '@/lib/words';
import { cn } from '@/lib/utils';
import { attempt, forgetSettings, loadSettings, openChat, openForm, refresh, toast, usedBy, useOffice } from '@/store';

// ------------------------------------------------------------------ what the office and the desktop answer with

/** What one program said to the one-word test (`selfTest`). */
interface SelfTest { ok: boolean; state: VendorState; detail: string | null }
/** `desk('loginItem')`: whether the app can open at login at all, and whether it does. */
interface LoginItem { can: boolean; on: boolean }
/** `desk('about')`, as far as this page shows it. */
interface About { version: string; built: boolean; commit: string }

/** A number as typed. Plain digits go as a number; anything else goes as typed, and the office says what is wrong with it. */
type Typed = number | string;
/** What `setSettings` may be given. */
interface Patch {
  defaultModels?: Partial<Record<Vendor, { model?: string; effort?: string }>>;
  defaultPermission?: string;
  maxConcurrent?: Partial<Record<Vendor, Typed>>;
  vendorDailyCalls?: Partial<Record<Vendor, Typed>>;
  turnMinutes?: Typed;
  quietMinutes?: Typed;
  vaultRoundDays?: Typed;
  sleepAfterDays?: Typed;
  sortAfterDays?: Typed;
  keepRawDays?: Typed;
}
/** Save one change. False when the office refused it (it has said why by then). */
type Save = (patch: Patch) => Promise<boolean>;

// ------------------------------------------------------------------ the pieces every section is built from

/**
 * One setting: its name, a line about it, and on the right whatever changes it. On a narrow page the control moves
 * under the words. The name is the first thing in the row, so whatever reads the page can tell what a control is for.
 */
function Row({ name, note, children }: { name: string; note?: ReactNode; children?: ReactNode }) {
  return (
    <div data-test="set-row" data-name={name} className="grid grid-cols-1 items-center gap-x-4 gap-y-0.5 px-3 py-2.5 @md:grid-cols-[minmax(0,1fr)_auto]">
      <div className="min-w-0 truncate font-medium @md:col-start-1" title={name}>{name}</div>
      {note ? <div className="selectable min-w-0 text-xs leading-relaxed wrap-anywhere text-muted-foreground @md:col-start-1 @md:row-start-2">{note}</div> : null}
      {children ? <div className={cn('flex min-w-0 flex-wrap items-center gap-2 pt-1.5 @md:col-start-2 @md:row-start-1 @md:justify-end @md:pt-0', note ? '@md:row-span-2' : '')}>{children}</div> : null}
    </div>
  );
}

/** The rows of one section, in the one outline they share. Rows inside it can tell how wide it is. */
const Rows = ({ children }: { children: ReactNode }) => <Group className="@container">{children}</Group>;

/** A few quiet words under a section's rows. */
const Foot = ({ children }: { children: ReactNode }) => <p className="selectable px-0.5 text-xs leading-relaxed text-muted-foreground">{children}</p>;

/** A name on its own, in the letters of a file or a command. The whole of it is the hint when it is cut short. */
function Chip({ name, word, className, ...props }: { name: string; word?: string; className?: string; 'data-test'?: string; 'data-name'?: string }) {
  return (
    <span title={name} className={cn('selectable inline-flex h-6 max-w-full items-center gap-1.5 rounded-md border bg-muted/40 px-1.5 font-mono text-xs', word && 'border-dashed bg-transparent text-muted-foreground', className)} {...props}>
      <span className="truncate">{name}</span>
      {word && <span className="shrink-0 font-sans">{word}</span>}
    </span>
  );
}

/** The choices of a drop-down by name, with the one in use added if the office no longer lists it. */
const choices = (all: string[], now: string, name: (v: string) => string): Option[] => (now && !all.includes(now) ? [now, ...all] : all).map((v) => ({ value: v, label: name(v) }));

/**
 * A whole number, typed. It is saved on Enter or when the field is left, and only if it was changed. A number the
 * office refuses goes back to what is stored.
 */
function Num({ value, label, onCommit }: { value: number; label: string; onCommit: (typed: Typed) => Promise<boolean> }) {
  const [text, setText] = useState(String(value));
  const [from, setFrom] = useState(value);
  // Saved, here or somewhere else: show what is stored now.
  if (value !== from) { setFrom(value); setText(String(value)); }
  const commit = async () => {
    if (text === String(value)) return;
    const v = text.trim();
    const ok = await onCommit(/^\d+$/.test(v) ? Number(v) : v);
    if (!ok) setText(String(value));
  };
  return (
    <Input inputMode="numeric" maxLength={6} value={text} title={label} aria-label={label} data-test="num" spellCheck={false} autoComplete="off"
      className="h-7 w-[4.5rem] px-2 text-right tabular-nums"
      onChange={(e) => setText(e.target.value)} onBlur={() => void commit()} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
  );
}

// ------------------------------------------------------------------ connections

/** One program: what it says about itself, how the office's last test of it went, and its own sign-in. */
function ConnectionRow({ c, used }: { c: Connection; used: boolean }) {
  const o = c.office;
  const until = o?.until ? ` until ${new Date(o.until).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : '';
  const extra = !c.found ? '' : o?.state === 'limited' ? ` At its plan limit${until}.` : o?.state === 'broken' ? ` Not working${o.detail ? `: ${clip(o.detail, 200)}` : ''}.`
    : o?.state === 'ok' && o.checkedAt ? ` Answered a test at ${clock(o.checkedAt)}.` : '';
  // A program that is not on this Mac is only a problem when someone is meant to run on it.
  const absent = !c.found ? (used ? ' Its employees wait until it is installed.' : c.hireable ? ' Nobody runs on it, so nothing is missing. Install it if you want employees on it.' : '') : '';
  const text = `${c.detail}.${c.version ? ` ${c.version}.` : ''}${extra}${absent}${c.hireable ? '' : ' Not used by employees yet.'}`.replace(/\.\./g, '.');
  const bad = c.found ? c.signedIn === false || o?.state === 'limited' || o?.state === 'broken' || o?.state === 'signed_out' : used;
  // The same thing in two words, to be read at a glance down the rows.
  const word = !c.found ? 'Not installed' : o?.state === 'limited' ? 'At its plan limit' : o?.state === 'broken' ? 'Not working'
    : c.signedIn === false || o?.state === 'signed_out' ? 'Signed out' : c.signedIn ? 'Signed in' : '';
  return (
    <Row name={c.name} note={text}>
      {word && <StateBadge state={bad && c.hireable ? 'waiting' : 'idle'}>{word}</StateBadge>}
      {c.found && (
        <Tip text={`Opens Terminal and runs ${c.program}'s own sign-in. The office sees none of it.`}>
          <Button size="sm" variant={!c.signedIn && c.hireable ? 'default' : 'outline'} data-test="sign-in" onClick={() => void attempt(async () => {
            await desk('connect', c.key);
            toast(`A Terminal window opened with ${c.name}'s own sign-in. When it is done, press Check again.`);
          })}>{c.signedIn ? 'Sign in again…' : 'Sign in…'}</Button>
        </Tip>
      )}
    </Row>
  );
}

// ------------------------------------------------------------------ the company

/** Choosing the vault, or dropping it: the app asks in its own dialogs, and answers null when the owner backs out. */
const vault = (action: 'chooseVault' | 'dropVault') => attempt(async () => {
  const r = await desk<{ folder: string | null; projects: string[] } | null>(action);
  if (!r) return;
  toast(r.folder ? `${r.projects.length === 1 ? r.projects[0] : `${r.projects.length} projects`} may now read ${r.folder}.` : 'The vault is no longer shared.');
  refresh();
  await loadSettings();
});

function Company({ st, status }: { st: Settings; status: Status | null }) {
  const sharing = useMemo(() => (status?.projects ?? []).filter((p) => (p.shared ?? []).length > 0), [status]);
  const boss = st.orchestrator;
  return (
    <Section title="Company">
      <Rows>
        {boss
          ? <Row name="Orchestrator" note={`${boss.name}. It sits above the project managers and passes your requests to the right one.`}>
            <Button size="sm" variant="outline" onClick={() => openChat(boss.id)}>Open chat</Button>
          </Row>
          : <Row name="Orchestrator" note="None. You write to each project manager yourself. An orchestrator is one employee above them who passes your requests on.">
            <Button size="sm" variant="outline" data-test="add-orchestrator" onClick={() => openForm({ kind: 'orchestrator' })}>Add…</Button>
          </Row>}
        <div>
          <Row name="Shared notes (the vault)" note={st.anyShared ? 'Folders of notes that projects may read, beside their own folder.'
            : 'None. A vault is a folder of notes, an Obsidian vault for example, that a project may read beside its own folder.'}>
            {boss && (
              <span className="flex gap-1.5">
                {st.vault.length > 0 && <Button size="sm" variant="ghost" data-test="drop-vault" onClick={() => vault('dropVault')}>Stop sharing</Button>}
                <Button size="sm" variant="outline" data-test="choose-vault" onClick={() => vault('chooseVault')}>{st.vault.length ? 'Change…' : 'Choose…'}</Button>
              </span>
            )}
          </Row>
          {sharing.length > 0 && (
            <ul className="flex flex-col gap-1.5 px-3 pb-3">
              {sharing.map((p) => (
                <li key={p.id} data-test="share-row" data-name={p.name} className="flex flex-col gap-1 @md:flex-row @md:items-start @md:gap-3">
                  <span className="min-w-0 truncate text-xs leading-6 text-muted-foreground @md:w-40 @md:shrink-0" title={p.name}>{p.name}</span>
                  <span className="flex min-w-0 flex-1 flex-wrap gap-1.5">{p.shared.map((f) => <Chip key={f} name={f} />)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Rows>
      <Foot>{boss ? 'The vault is chosen in a system dialog, and you confirm the folder there: nothing in this window can widen what employees read by itself. Any other folder is shared from a terminal: '
        : 'With an orchestrator, one vault is chosen here for every project. Without one, sharing is set from a terminal: '}
        <code className="font-mono text-foreground">{'office share <project> <folder>'}</code>.</Foot>
    </Section>
  );
}

// ------------------------------------------------------------------ what the programs bring with them

/** One thing a program brings: its name, where it comes from if that is known, and a word when it is not simply on. */
interface CapItem { name: string; from?: string; word?: string; waiting?: boolean }

/** Where a Claude connector comes from, in words. */
const FROM: Record<string, string> = { plugin: 'from a plugin', 'claude.ai': 'from claude.ai', yours: 'your own' };

/**
 * One kind of thing (connectors, skills, plugins): how many there are, then the list itself, folded away until it is
 * asked for. More than a handful and it gets a box to find one in. A list that could not be read says why.
 */
function CapGroup({ name, what, items, why, alert, note, look }: {
  name: string; what: string; items: CapItem[] | null; why: string; alert?: string; note?: string; look: 'rows' | 'chips';
}) {
  const [open, setOpen] = useState(false);
  const [find, setFind] = useState('');
  const q = find.trim().toLowerCase();
  // Two things may share a name (a connector from a plugin and one of your own), so each keeps its place in the list.
  const hits = useMemo(() => (items ?? []).map((it, at) => ({ ...it, at })).filter((it) => !q || `${it.name} ${it.from ?? ''} ${it.word ?? ''}`.toLowerCase().includes(q)), [items, q]);

  const said = items ? note : why;
  const head = (
    <>
      <span className="shrink-0 font-medium">{name}</span>
      {items
        ? <Badge variant="secondary" className="tabular-nums" data-test="cap-count">{items.length}</Badge>
        : <Badge variant="outline" className="font-normal text-muted-foreground">Could not be read</Badge>}
      {alert && <StateBadge state="waiting">{alert}</StateBadge>}
      <span className="min-w-0 flex-1 text-xs text-muted-foreground">{said}</span>
    </>
  );
  const line = 'flex w-full items-center gap-2 px-3 py-2.5 text-left';
  // Nothing to unfold: the same line, without the arrow.
  if (!items?.length) return <div data-test="set-row" data-name={name} className={line}>{head}<span aria-hidden className="order-first size-3.5 shrink-0" /></div>;

  return (
    <Collapsible open={open} onOpenChange={setOpen} data-test="cap-group">
      <CollapsibleTrigger data-test="set-row" data-name={name}
        className={cn(line, 'group/cap outline-none hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset')}>
        {head}
        <ChevronRight aria-hidden className="order-first size-3.5 shrink-0 text-muted-foreground transition-transform group-data-panel-open/cap:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-2 pr-3 pb-3 pl-8.5" data-test="cap-list">
        {items.length > 8 && (
          <div className="flex items-center gap-2.5">
            <InputGroup className="h-7 max-w-64">
              <InputGroupAddon><Search className="size-3.5" /></InputGroupAddon>
              <InputGroupInput value={find} onChange={(e) => setFind(e.target.value)} placeholder={`Filter ${what}`} aria-label={`Filter ${name}`} data-test="cap-filter"
                spellCheck={false} autoComplete="off" className="h-7" />
              {find && (
                <InputGroupAddon align="inline-end">
                  <InputGroupButton size="icon-xs" aria-label="Clear the filter" onClick={() => setFind('')}><X /></InputGroupButton>
                </InputGroupAddon>
              )}
            </InputGroup>
            {q && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{`${hits.length} of ${items.length}`}</span>}
          </div>
        )}
        {!hits.length ? <p className="text-xs text-muted-foreground">Nothing matches.</p>
          : look === 'rows' ? (
            <ul className="divide-y">
              {hits.map((it) => (
                <li key={it.at} data-test="cap-item" data-name={it.name} className="flex min-h-8 min-w-0 items-center gap-2 py-1">
                  <span className="selectable min-w-0 truncate" title={it.name}>{it.name}</span>
                  {it.from && <span className="shrink-0 text-xs text-muted-foreground">{it.from}</span>}
                  <span className="flex-1" />
                  {it.word && (it.waiting
                    ? <StateBadge state="waiting" className="shrink-0">{it.word}</StateBadge>
                    : <Badge variant="outline" className="shrink-0 font-normal text-muted-foreground">{it.word}</Badge>)}
                </li>
              ))}
            </ul>
          ) : (
            <ul className="flex flex-wrap gap-1.5">
              {hits.map((it) => <li key={it.at} className="flex min-w-0"><Chip name={it.name} word={it.word} data-test="cap-item" data-name={it.name} /></li>)}
            </ul>
          )}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Connectors, skills and plugins, read from the programs themselves when asked: it takes a few seconds. */
function CanUse() {
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [reading, setReading] = useState(false);
  const read = async () => {
    if (reading) return;
    setReading(true);
    const got = await attempt(() => call<Capabilities>('capabilities'));
    if (got) setCaps(got);
    setReading(false);
  };

  if (!caps) {
    return (
      <Section title="What your employees can use">
        <Rows>
          <Row name="Connectors, skills and plugins" note={reading ? 'Reading…' : 'Read from the programs themselves. Takes a few seconds.'}>
            {reading ? <Spinner className="size-3.5 text-muted-foreground" /> : <Button size="sm" variant="outline" data-test="caps-show" onClick={() => void read()}>Show</Button>}
          </Row>
        </Rows>
      </Section>
    );
  }

  const cc = caps.claude.connectors, cp = caps.claude.plugins, cs = caps.claude.skills ?? [], xc = caps.codex.connectors;
  const needs = (cc ?? []).filter((c) => c.state === 'sign-in').length;
  return (
    <Section title="What your employees can use"
      action={<Button size="sm" variant="ghost" disabled={reading} data-test="caps-again" onClick={() => void read()}>{reading ? 'Reading…' : 'Read again'}</Button>}>
      <Rows>
        <CapGroup name="Claude connectors" what="connectors" look="rows" why={caps.why?.claude ?? ''}
          alert={needs ? `${needs} ${needs === 1 ? 'needs' : 'need'} a sign-in` : undefined}
          items={cc ? cc.map((c) => ({ name: c.name, from: FROM[c.from], word: c.state === 'sign-in' ? 'Needs a sign-in' : c.state === 'off' ? 'Off' : undefined, waiting: c.state === 'sign-in' })) : null} />
        <CapGroup name="Claude skills" what="skills" look="chips" why="" note="on this Mac" items={cs.map((s) => ({ name: s }))} />
        <CapGroup name="Claude plugins" what="plugins" look="chips" why={caps.why?.claude ?? ''} note={cp ? `${cp.filter((p) => p.on).length} on` : undefined}
          items={cp ? cp.map((p) => ({ name: p.name, word: p.on ? undefined : 'Off' })) : null} />
        <CapGroup name="Codex connectors" what="connectors" look="chips" why={caps.why?.codex ?? ''} note="Used when a Codex chat is opened in Terminal."
          items={xc ? xc.map((c) => ({ name: c.name })) : null} />
      </Rows>
      <Foot>Connectors are signed in to from the program itself, in Terminal.</Foot>
    </Section>
  );
}

// ------------------------------------------------------------------ new employees

function Starters({ st, save }: { st: Settings; save: Save }) {
  const levels = useMemo(() => [...st.permissions].reverse(), [st.permissions]);
  return (
    <Section title="New employees">
      <Rows>
        {st.vendors.map((v) => {
          const d = st.defaultModels[v.vendor];
          const who = vendorName(v.vendor);
          return (
            <Fragment key={v.vendor}>
              <Row name={`${who} model`}>
                <Pick label={`${who} model`} value={d?.model ?? ''} options={choices(v.models, d?.model ?? '', modelName)}
                  onChange={(model) => void save({ defaultModels: { [v.vendor]: { model } } })} />
              </Row>
              <Row name={`${who} effort`}>
                <Pick label={`${who} effort`} value={d?.effort ?? ''} placeholder={effortName(d?.effort ?? '')} options={choices(st.efforts, d?.effort ?? '', effortName)}
                  onChange={(effort) => void save({ defaultModels: { [v.vendor]: { effort } } })} />
              </Row>
            </Fragment>
          );
        })}
        <div>
          <Row name="Permission" note="What a new employee may do without asking you.">
            <Pick label="Permission" value={st.defaultPermission} options={levels.map((p) => ({ value: p, label: permissionName(p) }))}
              onChange={(p) => void save({ defaultPermission: p })} />
          </Row>
          {/* What each level means, with the one chosen marked by more than its colour. */}
          <dl className="grid grid-cols-1 gap-x-3 gap-y-1.5 px-3 pb-3 text-xs leading-relaxed @md:grid-cols-[auto_minmax(0,1fr)]">
            {levels.map((p) => {
              const on = p === st.defaultPermission;
              return (
                <Fragment key={p}>
                  <dt data-chosen={on || undefined} className={cn('flex items-center gap-1.5', on ? 'font-medium text-foreground' : 'text-muted-foreground')}>
                    <Check aria-hidden className={cn('size-3 shrink-0', !on && 'invisible')} />
                    {permissionName(p)}{on && <span className="sr-only"> (chosen)</span>}
                  </dt>
                  <dd className={cn('selectable pl-[1.125rem] @md:pl-0', on ? 'text-foreground' : 'text-muted-foreground')}>{permissionNote(p, 'claude')}</dd>
                </Fragment>
              );
            })}
          </dl>
        </div>
      </Rows>
      <Foot>Codex cannot ask you first. Its levels are Bypass permissions, Work inside its folders and Read only, and a new Codex employee starts on Read only when the choice above is Ask before commands.</Foot>
      <Foot>Each employee can be changed afterwards, from the bottom of its chat.</Foot>
    </Section>
  );
}

// ------------------------------------------------------------------ limits

function Limits({ st, save }: { st: Settings; save: Save }) {
  const names = st.vendors.map((v) => v.vendor);
  /** "1 to 8": what a number may be, said beside it. */
  const range = (key: string) => { const r = st.ranges?.[key]; return r ? `${r[0]} to ${r[1].toLocaleString('en-GB')}` : ''; };
  /** One number for each program, each with the program's name before it. */
  const each = (now: Record<Vendor, number>, key: 'maxConcurrent' | 'vendorDailyCalls', what: string) => names.map((v) => (
    <label key={v} className="flex items-center gap-1.5">
      <span className="text-xs text-muted-foreground">{vendorName(v)}</span>
      <Num value={now[v] ?? 0} label={`${what}, ${vendorName(v)}`} onCommit={(n) => save(key === 'maxConcurrent' ? { maxConcurrent: { [v]: n } } : { vendorDailyCalls: { [v]: n } })} />
    </label>
  ));
  return (
    <Section title="Limits">
      <Rows>
        <Row name="Working at once" note={`How many employees of each program run a turn at the same time: ${range('maxConcurrent')}.`}>{each(st.maxConcurrent, 'maxConcurrent', 'Working at once')}</Row>
        <Row name="Turns a day" note={`For each program, all its employees together. 0 for no limit; at most ${range('vendorDailyCalls').split(' to ')[1] ?? ''}.`}>{each(st.vendorDailyCalls, 'vendorDailyCalls', 'Turns a day')}</Row>
        <Row name="Longest turn" note={`In minutes, ${range('turnMinutes')}.`}>
          <Num value={st.turnMinutes} label="Longest turn, in minutes" onCommit={(n) => save({ turnMinutes: n })} />
        </Row>
        <Row name="Cut a silent turn after" note="In minutes, 0 for never. Not longer than the longest turn.">
          <Num value={st.quietMinutes} label="Cut a silent turn after, in minutes" onCommit={(n) => save({ quietMinutes: n })} />
        </Row>
        {st.anyShared && (
          <Row name="Vault tidy-up" note={`Every so many days, 0 for never; ${range('vaultRoundDays')}.`}>
            <Num value={st.vaultRoundDays} label="Vault tidy-up, in days" onCommit={(n) => save({ vaultRoundDays: n })} />
          </Row>
        )}
        <Row name="Put unused chats to sleep after" note="In days, 0 for never. A sleeping chat is kept whole and moves out of the way; writing to it wakes it.">
          <Num value={st.sleepAfterDays} label="Put unused chats to sleep after, in days" onCommit={(n) => save({ sleepAfterDays: n })} />
        </Row>
        <Row name="Sort sleeping chats after" note={`In days, 0 for never. ${st.hasOrchestrator ? 'The orchestrator' : 'Each project\u2019s manager'} then says which to keep and which to archive. Anything archived can be restored.`}>
          <Num value={st.sortAfterDays} label="Sort sleeping chats after, in days" onCommit={(n) => save({ sortAfterDays: n })} />
        </Row>
        <Row name="Keep a turn's raw output for" note="In days, 0 for good. What a turn did and said is always kept; this is only what its program printed.">
          <Num value={st.keepRawDays} label="Keep a turn's raw output for, in days" onCommit={(n) => save({ keepRawDays: n })} />
        </Row>
      </Rows>
    </Section>
  );
}

// ------------------------------------------------------------------ this Mac, and chats carried between Macs

function ThisMac({ st, mac, about, onLogin }: { st: Settings; mac: LoginItem | null; about: About | null; onLogin: (on: boolean) => void }) {
  const version = about ? `${about.version}${about.commit ? ` (${String(about.commit).slice(0, 7)})` : ''}${about.built ? '' : ', run from its source folder'}` : '';
  return (
    <Section title="This Mac">
      <Rows>
        {mac?.can
          ? <Row name="Open when I log in" note="It waits in the menu bar.">
            <Switch checked={mac.on} onCheckedChange={(on) => onLogin(on)} aria-label="Open when I log in" data-test="login-item" />
          </Row>
          : <Row name="Open when I log in" note="Offered by the installed app." />}
        <Row name="Data folder" note={<><code className="font-mono">{st.home}</code>. Everything Magi keeps is here: the chats, and the folders of projects made without one of their own.</>}>
          <Button size="sm" variant="outline" data-test="open-home" onClick={() => void attempt(() => desk('openHome'))}>Show in Finder</Button>
        </Row>
        <Row name="Version">{version ? <span className="selectable text-right text-muted-foreground tabular-nums">{version}</span> : null}</Row>
      </Rows>
    </Section>
  );
}

function Chats({ st }: { st: Settings }) {
  const [picked, setPicked] = useState('');
  const any = st.projects.length > 0;
  // The project it joins: the one picked while it still exists, else the first.
  const into = st.projects.some((p) => p.id === picked) ? picked : st.projects[0]?.id ?? '';
  return (
    <Section title="Chats">
      <Rows>
        <Row name="Packed chats" note={any ? 'Move a chat to another Mac, or keep one aside. "Pack chat" in a chat’s header writes the file; here one is brought in.'
          : 'Move a chat to another Mac, or keep one aside. A packed chat is brought into a project, so make a project first.'}>
          {any ? <>
            <Pick label="The project it joins" value={into} options={st.projects.map((p) => ({ value: p.id, label: p.name }))} onChange={setPicked} className="max-w-44" />
            <Button size="sm" variant="secondary" data-test="bring-in" onClick={() => void attempt(async () => {
              const made = await desk<{ id: string; name: string } | null>('unpackChat', into);
              if (made) { refresh(); openChat(made.id); }
            })}>Bring in…</Button>
          </> : null}
        </Row>
      </Rows>
    </Section>
  );
}

// ------------------------------------------------------------------ the page

export function SettingsPage() {
  const stored = useOffice((s) => s.settings);
  const status = useOffice((s) => s.status);
  const checking = useOffice((s) => s.checking);
  const shown = useOffice((s) => s.active === 'settings');

  // The window drops its copy of the settings whenever something changes them (a save, a new project, a terminal).
  // The page keeps showing the last ones it had while they are read again, so a save never blanks it.
  const [kept, setKept] = useState<Settings | null>(stored);
  useEffect(() => { if (stored) setKept(stored); }, [stored]);
  const st = stored ?? kept;

  // Read once, when the page is first in front, and again when something else in the window changed what is shown
  // here (a new orchestrator, say). `tries` is only there to run this again after a press on "Try again".
  const [failed, setFailed] = useState('');
  const [tries, setTries] = useState(0);
  const loading = useRef(false);
  useEffect(() => {
    if (!shown || stored || loading.current) return;
    loading.current = true;
    loadSettings().then(() => setFailed(''), (err: unknown) => { const why = err instanceof Error ? err.message : String(err); setFailed(why); toast(why, 'bad'); })
      .finally(() => { loading.current = false; });
  }, [shown, stored, tries]);

  const save = useCallback<Save>(async (patch) => {
    const next = await attempt(() => call<Settings>('setSettings', patch));
    if (!next) return false;
    // The forms read the window's copy: it is dropped, so the next one to ask gets what was just saved.
    forgetSettings();
    setKept(next);
    return true;
  }, []);

  // Whether each program is installed and signed in. Asking costs nothing.
  const [conns, setConns] = useState<Connection[] | null>(null);
  const [asking, setAsking] = useState(false);
  const askingNow = useRef(false);
  const askPrograms = useCallback(async () => {
    if (askingNow.current) return;
    askingNow.current = true;
    setAsking(true);
    const list = await call<Connection[]>('connections').catch(() => null);
    if (list) setConns(list);
    askingNow.current = false;
    setAsking(false);
  }, []);

  const [mac, setMac] = useState<LoginItem | null>(null);
  const [about, setAbout] = useState<About | null>(null);
  const begun = useRef(false);
  useEffect(() => {
    if (!shown || begun.current) return;
    begun.current = true;
    void Promise.all([desk<LoginItem>('loginItem').catch(() => null), desk<About>('about').catch(() => null)]).then(([m, a]) => { setMac(m); setAbout(a); });
    void askPrograms();
  }, [shown, askPrograms]);

  // A test has just ended, started here or from the line under the tabs: the rows say how it went.
  const wasChecking = useRef(checking);
  useEffect(() => {
    const ended = wasChecking.current && !checking;
    wasChecking.current = checking;
    if (ended && begun.current) void askPrograms();
  }, [checking, askPrograms]);

  /** One small real call to each program. What came of it is said at once, and stays on each row. */
  const testAll = async () => {
    if (useOffice.getState().checking) return;
    // The same flag the line under the tabs uses, so a test is never started twice. The store's own `checkAgain`
    // makes the same call but keeps the answer to itself, and the answer is what is said here.
    useOffice.setState({ checking: true });
    const r = await attempt(() => call<Record<string, SelfTest>>('selfTest'));
    useOffice.setState({ checking: false });
    if (r) {
      const said = Object.entries(r).map(([v, t]) => `${vendorName(v)} ${t.ok ? 'answered' : t.state === 'missing' ? 'is not installed' : 'did not answer'}`);
      toast(`${said.join('. ')}.`, Object.values(r).some((t) => !t.ok && t.state !== 'missing') ? 'bad' : 'info');
    }
    refresh();
  };

  const setLogin = async (on: boolean) => {
    const before = mac;
    setMac((m) => (m ? { ...m, on } : m));
    await attempt(() => desk('setLoginItem', on));
    setMac(await desk<LoginItem>('loginItem').catch(() => before));
  };

  if (!st) {
    return (
      <Page name="settings" title="Settings">
        {failed
          ? <Blank className="flex flex-col items-center gap-3"><span className="selectable">{failed}</span><Button size="sm" variant="outline" onClick={() => { setFailed(''); setTries((n) => n + 1); }}>Try again</Button></Blank>
          : <Blank>Opening…</Blank>}
      </Page>
    );
  }

  return (
    <Page name="settings" title="Settings">
      <Section title="Connections" action={<>
        <Tip text="One small real call to each program, to see that it answers. Each call uses a little of that plan.">
          <Button size="sm" variant="ghost" disabled={checking} data-test="test-all" onClick={() => void testAll()}>{checking ? 'Testing…' : 'Test all'}</Button>
        </Tip>
        <Tip text="Ask each program again whether it is installed and signed in. Uses nothing.">
          <Button size="sm" variant="ghost" disabled={asking} data-test="check-again" onClick={() => void askPrograms()}>{asking ? 'Checking…' : 'Check again'}</Button>
        </Tip>
      </>}>
        <Rows>
          {conns ? conns.map((c) => <ConnectionRow key={c.key} c={c} used={usedBy(status, c.key)} />)
            : <Row name="Asking the programs…"><Spinner className="size-3.5 text-muted-foreground" /></Row>}
        </Rows>
        <Foot>{'Magi uses the programs already on this Mac, with the sign-in each of them keeps itself. "Check again" only asks them. "Test all" sends each one a one-word message, which counts against that plan like any other.'}</Foot>
      </Section>
      <Company st={st} status={status} />
      <CanUse />
      <Starters st={st} save={save} />
      <Limits st={st} save={save} />
      <ThisMac st={st} mac={mac} about={about} onLogin={(on) => void setLogin(on)} />
      <Chats st={st} />
    </Page>
  );
}
