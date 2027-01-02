// One employee's chat: who it is, the mail in and out, each turn with what it did, what waits for your answer,
// and the box you write in. Only what needs your answer is a card.
import { ChevronDown, ChevronRight, Copy } from 'lucide-react';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Confirm, StateBadge, Tip } from '@/components/bits';
import { Rich } from '@/components/Rich';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Spinner } from '@/components/ui/spinner';
import { call, desk } from '@/lib/office';
import type { Chat, Employee, Entry, Item, LiveEntry, Message, Status } from '@/lib/types';
import { base, clip, clock, count, effortName, modelName, span, stateOf, tokens, toolWord, vendorName } from '@/lib/words';
import { cn } from '@/lib/utils';
import { attempt, loadChat, openChat, openForm, refresh, showInDock, toast, useOffice, usePerson } from '@/store';
import { WaitingCards } from './cards';
import { Composer, type ComposerHandle } from './Composer';

const KIND: Record<string, string> = {
  instruction: 'instruction', report: 'report', question: 'question', answer: 'answer', note: 'note', review_request: 'review request',
  verdict: 'verdict', system: 'office',
};

// ------------------------------------------------------------------ small pieces of the thread

/** A line from the office itself, or a record of something you answered: told quietly, in the middle. */
const Sys = ({ children, title }: { children: ReactNode; title?: string }) => (
  <div title={title} className="selectable mx-auto max-w-xl text-center text-xs leading-relaxed text-muted-foreground">{children}</div>
);

function FileChips({ files }: { files: string[] }) {
  if (!files.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {files.map((f) => <span key={f} title={f} className="selectable max-w-56 truncate rounded-md border bg-muted/40 px-1.5 py-0.5 font-mono text-xs text-muted-foreground">{base(f)}</span>)}
    </div>
  );
}

/** Copy one message's words. Shows when the pointer is over the message, or the button has the keyboard. */
function CopyButton({ text }: { text: string }) {
  return (
    <Tip text="Copy these words">
      <button type="button" aria-label="Copy these words" onClick={() => desk('copy', text).then(() => toast('Copied.'), () => {})}
        className="rounded p-1 text-muted-foreground opacity-0 transition-opacity group-hover/msg:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100">
        <Copy className="size-3.5" />
      </button>
    </Tip>
  );
}

/** A very long text is shown by its start, with the rest one press away. */
function Words({ text, open, onOpen, className }: { text: string; open: boolean; onOpen: () => void; className?: string }) {
  if (text.length <= 8000 || open) return <Rich text={text} className={className} />;
  return (
    <div className="flex flex-col items-start gap-2">
      <Rich text={`${text.slice(0, 3000)}…`} className={className} />
      <Button variant="outline" size="xs" onClick={onOpen}>{`Show all of it (${count(text.length)} characters)`}</Button>
    </div>
  );
}

/** One row of a turn's log. A step that did not work is part of working, so it is told in the same calm way. */
function StepRow({ x }: { x: LiveEntry }) {
  if (x.kind === 'text') return <Rich text={x.text} className="text-muted-foreground" />;
  const end = !x.done ? 'running' : x.ok === false ? 'did not work' : '';
  return (
    <div className="selectable flex items-baseline gap-2 font-mono text-xs leading-relaxed text-muted-foreground" data-test="step">
      <span className="shrink-0 text-foreground/80">{toolWord(x.tool)}</span>
      {x.summary && <span className="min-w-0 break-words">{clip(x.summary, 150)}</span>}
      {end && <span className={cn('shrink-0', !x.done && 'text-working')}>{`(${end})`}</span>}
    </div>
  );
}

// ------------------------------------------------------------------ what became of a message

/** Why a queued message has not started, when the reason is known. */
function queuedWhy(e: Employee, status: Status | null): string {
  const v = (status?.vendors ?? []).find((x) => x.vendor === e.vendor);
  if (status?.stopped) return 'waiting: the office is stopped';
  if (e.remote) return 'waiting: the chat is out of the office';
  if (e.status === 'paused') return 'waiting: paused';
  if (e.status === 'blocked' || e.status === 'interrupted') return 'waiting: it needs a Resume first';
  if (v?.state === 'signed_out') return 'waiting: the sign-in needs fixing first';
  if (v?.state === 'limited') return 'waiting: the plan limit has been reached';
  if (v?.state === 'missing') return `waiting: ${vendorName(v.vendor)} is not installed on this Mac`;
  if (v?.state === 'broken') return 'waiting: the program behind this employee is not working';
  if (e.limit) return `waiting until tomorrow: ${e.limit}`;
  return 'waiting its turn';
}
/** What became of a message, when that is worth a word. */
function fate(m: Message, e: Employee, status: Status | null): { text: string; bad: boolean } {
  const bad = m.state === 'failed' || m.state === 'dropped';
  const text = m.state === 'queued' ? queuedWhy(e, status) : m.state === 'held' ? 'on hold: it waits for your decision' : m.state === 'failed' ? 'could not be delivered'
    : m.state === 'dropped' ? `not delivered${m.note ? `: ${String(m.note).replace(/^not delivered:\s*/i, '')}` : ''}` : m.note ?? '';
  return { text, bad };
}
function FateNote({ m, e, status }: { m: Message; e: Employee; status: Status | null }) {
  const f = fate(m, e, status);
  if (!f.text) return null;
  return <div className={cn('text-xs', f.bad ? 'text-destructive' : 'text-muted-foreground')}>{f.text[0].toUpperCase() + f.text.slice(1)}</div>;
}

// ------------------------------------------------------------------ the thread

interface ThreadProps {
  id: string; chat: Chat; e: Employee; status: Status | null;
  logs: Record<string, LiveEntry[] | null>; toggleLog: (runId: string) => void;
  unfolded: Set<string>; unfold: (key: string) => void;
  takeBack: (m: Message) => void;
}

const Thread = memo(function Thread({ id, chat, e, status, logs, toggleLog, unfolded, unfold, takeBack }: ThreadProps) {
  const byRun = useMemo(() => {
    const map = new Map<string, Item[]>();
    for (const it of chat.items) if (it.runId) map.set(it.runId, [...(map.get(it.runId) ?? []), it]);
    return map;
  }, [chat.items]);
  const lastTurn = useMemo(() => [...chat.entries].reverse().find((en) => en.type === 'turn' && en.run.status !== 'running'), [chat.entries]);

  function mail(en: Extract<Entry, { type: 'mail' }>) {
    const m = en.message;
    if (m.fromId === 'office') return <Sys>{m.body}</Sys>;
    const word = KIND[m.kind] ?? m.kind;
    if (en.direction === 'in' && m.fromId === 'user') {
      // Your own words: the one block in the thread.
      const f = fate(m, e, status);
      return (
        <div className="group/msg flex flex-col items-end gap-1" data-test="msg-mine">
          <div className="max-w-[85%] rounded-2xl rounded-br-md bg-secondary px-3.5 py-2 text-secondary-foreground">
            <Words text={m.body} open={unfolded.has(m.id)} onOpen={() => unfold(m.id)} />
          </div>
          <FileChips files={m.files} />
          <div className={cn('flex items-center gap-2 text-xs', f.bad ? 'text-destructive' : 'text-muted-foreground')}>
            <CopyButton text={m.body} />
            <span>{[clock(m.createdAt), m.kind !== 'instruction' && word, f.text].filter(Boolean).join(', ')}</span>
            {/* Not read yet: it can still be taken back, and comes back into the box to change. */}
            {m.state === 'queued' && (
              <Tip text="Nobody has read it yet. Take it out of the queue; its words come back into the box.">
                <Button variant="outline" size="xs" data-test="take-back" onClick={() => takeBack(m)}>Take back</Button>
              </Tip>
            )}
          </div>
        </div>
      );
    }
    if (en.direction === 'in') {
      const from = m.fromId === e.managerId ? 'manager' : chat.below.includes(m.fromId) ? 'from below' : 'peer';
      return (
        <div className="group/msg flex flex-col gap-1" data-test="msg">
          <div className="flex items-baseline gap-2">
            <button type="button" className="font-medium hover:underline" onClick={() => openChat(m.fromId)}>{en.from}</button>
            <span className="text-xs text-muted-foreground">{`${from}, ${word}`}</span>
            <span className="text-xs text-muted-foreground tabular-nums">{clock(m.createdAt)}</span>
            <CopyButton text={m.body} />
          </div>
          <Rich text={m.body} />
          <FileChips files={m.files} />
          <FateNote m={m} e={e} status={status} />
        </div>
      );
    }
    // Something it sent to someone else during a turn.
    return (
      <div className="group/msg flex flex-col gap-1 border-l-2 pl-3" data-test="msg">
        <div className="flex items-baseline gap-2">
          <span className="font-medium">{e.name}</span>
          <span className="text-xs text-muted-foreground">{`${word} to ${en.to}`}</span>
          <span className="text-xs text-muted-foreground tabular-nums">{clock(m.createdAt)}</span>
          {m.toId !== 'user' && <Button variant="ghost" size="xs" onClick={() => openChat(m.toId)}>Open that chat</Button>}
          <CopyButton text={m.body} />
        </div>
        <Rich text={m.body} />
        <FileChips files={m.files} />
        <FateNote m={m} e={e} status={status} />
      </div>
    );
  }

  /** A permission request that was answered: what was asked, and what you said. */
  const asked = (en: Extract<Entry, { type: 'asked' }>) => (
    <Sys title={en.text}>
      {`${en.state === 'allowed' ? 'You allowed' : 'You denied'} ${toolWord(en.tool)} at ${clock(en.at)}: ${clip(String(en.text).replace(/\s+/g, ' '), 160)}`}
      {en.state === 'denied' && en.note && <div>{`Your reason: ${en.note}`}</div>}
    </Sys>
  );

  /**
   * One turn: its answer if it gave one, then a single line that opens into the steps. A turn that was cut and tried
   * again is told in the same quiet line. It asks for attention when it waits for a Resume, and is red only when the
   * chat has stopped.
   */
  function turn(en: Extract<Entry, { type: 'turn' }>) {
    const r = en.run;
    if (r.status === 'running') return null;
    const u = r.usage;
    const ok = r.status === 'ok';
    const took = r.endedAt ? span(r.endedAt - r.startedAt) : '';
    let said = took ? `Worked for ${took}` : 'Turn finished';
    let tone = 'text-muted-foreground';
    if (!ok) {
      const what = r.status === 'stopped' ? 'Stopped' : r.status === 'interrupted' ? 'Cut off when the office closed' : r.status === 'timeout' ? 'Ran out of time' : 'Ended with a problem';
      said = `${what}${took ? ` after ${took}` : ''}${en.after ? `, ${en.after}` : ''}`;
      if (en.mood === 'resume') { tone = 'text-waiting'; said += '. Needs a Resume'; }
      if (en.mood === 'stopped') { tone = 'text-destructive'; if (r.error) said += `: ${clip(r.error, 200)}`; }
    }
    const open = Object.hasOwn(logs, r.id);
    const log = logs[r.id];
    const rows = (log ?? []).filter((x) => x.kind === 'step');
    const nums = u ? `Read ${count(u.inputTokens + u.cacheWrite)}${u.cacheRead ? `, reused ${count(u.cacheRead)}` : ''}, wrote ${tokens(u.outputTokens)}.` : '';
    const line = (
      <button type="button" data-test="turn-line" aria-expanded={open} title={open ? 'Hide the steps' : 'Show the steps'} onClick={() => toggleLog(r.id)}
        className={cn('selectable flex w-fit max-w-full items-start gap-1 rounded-md py-0.5 pr-2 text-left text-xs hover:bg-muted', tone)}>
        {open ? <ChevronDown className="mt-0.5 size-3.5 shrink-0" /> : <ChevronRight className="mt-0.5 size-3.5 shrink-0" />}
        <span className="min-w-0 break-words">{said}</span>
      </button>
    );
    const steps = open && (
      <div className="flex flex-col gap-1 rounded-lg border bg-muted/30 px-3 py-2.5" data-test="steps">
        {!ok && r.error && <div className="selectable text-xs text-muted-foreground">{r.error}</div>}
        {log === null ? <div className="flex items-center gap-2 text-xs text-muted-foreground"><Spinner className="size-3" />Reading…</div>
          : rows.length ? rows.map((x, i) => <StepRow key={i} x={x} />)
            : <div className="text-xs text-muted-foreground">{log && log.length ? 'It used no tools in this turn: it read the message and answered.' : 'No steps were recorded for this turn.'}</div>}
        {nums && <div className="mt-1 text-xs text-muted-foreground tabular-nums" title="Tokens are the pieces of text the model reads and writes: about four letters each. Reused ones were read again from this chat’s memory, which counts for far less of your plan.">{nums}</div>}
      </div>
    );
    // The one card: only for the latest turn, and only when nothing else on screen already asks the same question.
    const waits = e.status === 'blocked' || e.status === 'interrupted' || e.status === 'paused';
    const card = en === lastTurn && !ok && (en.mood === 'stopped' || en.mood === 'resume') && !chat.guards.some((g) => g.kind === 'blocked') && (waits || r.errorKind === 'auth') && (
      <Card size="sm" data-test="card" data-kind="turn" className={cn('gap-3', en.mood === 'stopped' ? 'border-destructive/50' : 'border-waiting/40')}>
        <CardHeader className="gap-1">
          <span className={cn('text-xs font-medium tracking-wide uppercase', en.mood === 'stopped' ? 'text-destructive' : 'text-waiting')}>{en.mood === 'stopped' ? 'Stopped' : 'Needs a Resume'}</span>
          <CardTitle className="text-sm leading-snug font-medium">
            {en.mood === 'resume' ? 'This turn was cut off when the office closed. Nothing runs again until you say so.'
              : r.errorKind === 'auth' ? 'The sign-in behind this employee has stopped working.' : 'This chat has stopped.'}
          </CardTitle>
        </CardHeader>
        {en.mood === 'stopped' && r.error && <CardContent><p className="selectable whitespace-pre-wrap">{r.error}</p></CardContent>}
        <CardFooter className="gap-2">
          {waits && <Button size="sm" onClick={() => attempt(() => call('resume', id))}>Resume</Button>}
          {r.errorKind === 'auth' && <Button size="sm" variant={waits ? 'outline' : 'default'} onClick={() => attempt(() => call('selfTest'))}>Check the sign-in</Button>}
        </CardFooter>
      </Card>
    );
    if (!r.text) return <div className="flex flex-col gap-1.5" data-test="turn">{line}{steps}{card}</div>;
    const items = byRun.get(r.id) ?? [];
    return (
      <div className="group/msg flex flex-col gap-1.5" data-test="turn">
        <div className="flex items-baseline gap-2">
          <span className="font-medium">{e.name}</span>
          <span className="text-xs text-muted-foreground tabular-nums">{clock(r.endedAt ?? r.startedAt)}</span>
          {en.sentTo.length > 0 && <span className="text-xs text-muted-foreground">{`answer went to ${en.sentTo.join(', ')}`}</span>}
          <CopyButton text={r.text} />
        </div>
        <Words text={r.text} open={unfolded.has(r.id)} onOpen={() => unfold(r.id)} />
        {items.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span>Shown in the side panel:</span>
            {items.map((it) => <Button key={it.id} variant="outline" size="xs" className="max-w-56" onClick={() => showInDock(it.id)}><span className="truncate">{it.title}</span></Button>)}
          </div>
        )}
        {line}{steps}{card}
      </div>
    );
  }

  const list: ReactNode[] = [];
  let lastDay = '';
  for (const en of chat.entries) {
    const row = en.type === 'mail' ? mail(en) : en.type === 'asked' ? asked(en) : turn(en);
    if (!row) continue;
    const d = new Date(en.at).toDateString();
    if (d !== lastDay) {
      list.push(
        <div key={`day-${d}`} className="flex items-center gap-3 py-1 text-xs text-muted-foreground" data-test="day">
          <span className="h-px flex-1 bg-border" />
          <span>{d === new Date().toDateString() ? 'Today' : new Date(en.at).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}</span>
          <span className="h-px flex-1 bg-border" />
        </div>,
      );
      lastDay = d;
    }
    const key = en.type === 'mail' ? `m-${en.message.id}-${en.direction}` : en.type === 'asked' ? `a-${en.id}` : `t-${en.run.id}`;
    list.push(<div key={key}>{row}</div>);
  }
  if (!list.length) {
    return (
      <div className="py-16 text-center text-muted-foreground" data-test="empty">
        {e.notOpened ? `This chat was carried over from outside the office. ${e.name} picks up where that conversation left off as soon as you write.`
          : e.status === 'archived' ? 'Nothing was said in this chat.' : `Nothing here yet. Write to ${e.name} below.`}
      </div>
    );
  }
  return <div className="flex flex-col gap-5" data-test="msgs">{list}</div>;
});

/** The turn running now: what it has said and done so far, and for how long. */
function LiveBox({ id, onGrow }: { id: string; onGrow: () => void }) {
  const live = useOffice((s) => s.live[id]);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [live?.runId]);   // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { onGrow(); });
  if (!live) return null;
  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-working/30 bg-working/5 px-3 py-2.5" data-test="live">
      {live.log.map((x, i) => (x ? <StepRow key={i} x={x} /> : null))}
      <div className="flex items-center gap-2 text-xs text-working tabular-nums"><Spinner className="size-3" />{`Working for ${span(Date.now() - live.startedAt)}`}</div>
    </div>
  );
}

// ------------------------------------------------------------------ who it is, and what you can do with it

function Head({ id, e }: { id: string; e: Employee }) {
  const gone = e.status === 'archived';
  const st = stateOf(e);
  const act = (what: string) => () => void attempt(() => call(what, id));
  /** The chat leaves the office for a while: a Terminal window opens with the program itself. */
  const goOut = (mode: 'remote' | 'terminal') => attempt(async () => {
    await desk('remote', id, mode);
    toast(mode === 'remote' ? 'A Terminal window opened. The chat is now on Remote Control under this name.' : 'A Terminal window opened with this chat.');
    refresh();
  });
  const pack = () => attempt(async () => {
    const r = await desk<{ name: string; record: boolean; lost: boolean } | null>('packChat', id, e.name);
    if (r) toast(r.lost ? `Packed as ${r.name}: what was said only. The program’s own record of this conversation is not on this Mac any more.`
      : `Packed as ${r.name}${r.record ? '' : ', without a conversation record'}.`);
  });
  const restore = () => attempt(async () => {
    const back = await call<{ id: string; name: string; was: string }>('restore', id);
    if (back.name !== back.was) toast(`Back as ${back.name}: someone else is called ${back.was} now. Rename them from the chat if you like.`);
    refresh();
    openChat(back.id);
  });
  const facts = [
    `${vendorName(e.vendor)} ${modelName(e.model)}${e.effort ? `, ${effortName(e.effort).toLowerCase()} effort` : ''}`,
    e.reports > 0 && `Manages ${e.reports}`,
    e.queued > 0 && `${e.queued} in the queue`,
  ].filter(Boolean) as string[];

  return (
    <header className="flex flex-col gap-2 border-b px-6 pt-4 pb-3" data-test="chat-head">
      {/* In a narrow window the buttons move under the name, so the name is never squeezed away. */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <div className="flex min-w-48 flex-1 items-center gap-2">
          <h1 className="selectable min-w-0 truncate text-lg font-semibold tracking-tight" title={e.name}>{e.name}</h1>
          <StateBadge state={st.key} className="shrink-0">{st.label}</StateBadge>
        </div>
        {!gone && (
          <div className="-mx-2 flex flex-wrap items-center gap-0.5">
            <Button variant="ghost" size="sm" onClick={() => openForm({ kind: 'rename', employee: e })}>Rename</Button>
            <Tip text="Write this chat to one file, to keep or to move to another Mac."><Button variant="ghost" size="sm" onClick={() => void pack()}>Pack chat</Button></Tip>
            {!e.remote && (
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button variant="ghost" size="sm" />}>Remote<ChevronDown data-icon="inline-end" /></DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-80">
                  {e.vendor === 'claude' && (
                    <DropdownMenuItem onClick={() => void goOut('remote')} className="flex-col items-start gap-0.5">
                      <span>Open on Remote Control</span>
                      <span className="text-xs text-muted-foreground">Carry on from your phone or claude.ai/code. A Terminal window opens here and stays open.</span>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onClick={() => void goOut('terminal')} className="flex-col items-start gap-0.5">
                    <span>Open in Terminal</span>
                    <span className="text-xs text-muted-foreground">The program itself for this chat, in a Terminal window on this Mac.</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {!e.remote && e.status === 'idle' && <Button variant="ghost" size="sm" onClick={act('pause')}>Pause</Button>}
            {/* Two presses on purpose: the first only says what letting go does. */}
            {!e.remote && e.tier === 'worker' && e.status !== 'working' && (
              <Confirm trigger={<Button variant="ghost" size="sm">Let go</Button>} title={`Let ${e.name} go`} action={`Let ${e.name} go`} danger
                text={`The chat moves to the Archive and can be restored from there.${e.reports > 0 ? ' Whoever works under it moves up one level.' : ''} Mail it has not read is dropped.`}
                onConfirm={() => void attempt(async () => { await call('archive', id); toast(`${e.name} is in the Archive.`); refresh(); })} />
            )}
          </div>
        )}
        <div className="flex shrink-0 items-center gap-1.5 empty:hidden">
          {gone ? <Button size="sm" onClick={() => void restore()}>Restore</Button>
            : e.remote ? null
              // A pause asked for mid-turn takes hold when the turn ends: said at once, so the press is not a riddle.
              : e.status === 'working' ? <>
                {/^Pauses when/.test(e.statusNote ?? '') ? <Button variant="outline" size="sm" disabled>Pausing after this turn</Button>
                  : <Tip text="Let this turn finish, then take no more mail until you resume."><Button variant="outline" size="sm" onClick={act('pause')}>Pause</Button></Tip>}
                <Tip text="Cut this turn now. Its mail goes back in the queue."><Button variant="destructive" size="sm" data-test="stop" onClick={act('stop')}>Stop</Button></Tip>
              </>
                : e.status !== 'idle' ? <Button size="sm" data-test="resume" onClick={act('resume')}>Resume</Button> : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
        {/* The dot comes after each fact, so a line that wraps never starts with one. */}
        {e.title && <span className="flex min-w-0 max-w-[32rem] after:ml-2 after:shrink-0 after:text-muted-foreground after:content-['·']" title={e.title}><span className="selectable truncate text-foreground/80">{e.title}</span></span>}
        {facts.map((f) => <span key={f} className="after:ml-2 after:content-['·']">{f}</span>)}
        <span>
          Reports to {e.managerId ? <button type="button" className="font-medium text-foreground/80 hover:underline" onClick={() => openChat(e.managerId!)}>{e.manager}</button> : 'you'}
        </span>
      </div>
      {e.remote && (
        <Alert className="mt-1" data-test="out">
          <AlertTitle>{`${e.remote.mode === 'remote' ? 'On Remote Control' : 'Open in Terminal'} since ${clock(e.remote.since)}`}</AlertTitle>
          <AlertDescription>
            {e.remote.ending ? 'Closing it now…'
              : `${e.remote.mode === 'remote' ? 'Find it on your phone or at claude.ai/code, under this name.' : 'It is in a Terminal window on this Mac.'} The office holds its mail until you take it back.`}
          </AlertDescription>
          <AlertAction><Button size="sm" variant="outline" disabled={e.remote.ending} onClick={() => void attempt(() => call('remoteEnd', id))}>Take back</Button></AlertAction>
        </Alert>
      )}
      {!e.remote && e.statusNote && <p className="selectable text-xs text-muted-foreground" title={e.statusNote} data-test="status-note">{e.statusNote}</p>}
    </header>
  );
}

// ------------------------------------------------------------------ the chat

export function ChatView({ id, shown }: { id: string; shown: boolean }) {
  const chat = useOffice((s) => s.chats[id]);
  const status = useOffice((s) => s.status);
  const person = usePerson(id);
  const e = person ?? chat?.employee ?? null;

  /** Logs of finished turns the owner opened. `null` while one is being read. */
  const [logs, setLogs] = useState<Record<string, LiveEntry[] | null>>({});
  /** Long messages the owner opened in full. */
  const [unfolded, setUnfolded] = useState<Set<string>>(() => new Set());
  const scroll = useRef<HTMLDivElement>(null);
  const col = useRef<HTMLDivElement>(null);
  const composer = useRef<ComposerHandle>(null);
  // The newest message stays in view when the thread's box changes size: a banner appears, the window or a panel is
  // resized, the writing box grows. `jump`: go to the end whatever the scroll position (first draw, just sent).
  const pinned = useRef(true);
  const jump = useRef(true);

  const toBottom = () => { const el = scroll.current; if (el) el.scrollTop = el.scrollHeight; };
  const nearBottom = () => { const el = scroll.current; return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 80; };

  useLayoutEffect(() => {
    if (!chat) return;
    if (jump.current || pinned.current) toBottom();
    jump.current = false;
  }, [chat]);
  useEffect(() => {
    const el = scroll.current, inner = col.current;
    if (!el || !inner) return;
    const ro = new ResizeObserver(() => { if (pinned.current) toBottom(); });
    ro.observe(el);
    ro.observe(inner);
    return () => ro.disconnect();
  }, [!!chat]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (shown) { if (pinned.current) toBottom(); composer.current?.focus(); } }, [shown]);

  const logsNow = useRef(logs);
  logsNow.current = logs;
  const toggleLog = useMemo(() => (runId: string) => {
    if (Object.hasOwn(logsNow.current, runId)) {
      setLogs((have) => { const next = { ...have }; delete next[runId]; return next; });
      return;
    }
    setLogs((have) => ({ ...have, [runId]: null }));
    void attempt(() => call<LiveEntry[]>('steps', runId)).then((log) => setLogs((now) => (Object.hasOwn(now, runId) ? { ...now, [runId]: Array.isArray(log) ? log : [] } : now)));
  }, []);
  const unfold = useMemo(() => (key: string) => setUnfolded((s) => new Set(s).add(key)), []);
  const takeBack = useMemo(() => (m: Message) => void attempt(async () => {
    await call('withdraw', m.id);
    composer.current?.restore(m.body);
    void loadChat(id);
  }), [id]);

  if (!chat || !e) {
    return <div hidden={!shown} className="flex h-full items-center justify-center gap-2 text-muted-foreground" data-test="chat"><Spinner />Opening…</div>;
  }
  const gone = e.status === 'archived';
  const foot = status?.stopped ? 'The office is stopped: this waits in the queue until you resume.'
    : e.remote ? 'It is out of the office: this waits until you take it back.' : 'Enter sends. Shift+Enter makes a new line.';

  return (
    <div hidden={!shown} className={cn('h-full min-h-0 flex-col', shown && 'flex')} data-test="chat" data-id={id}>
      <Head id={id} e={e} />
      <div ref={scroll} className="min-h-0 flex-1 overflow-y-auto" data-test="scroll" onScroll={() => { pinned.current = nearBottom(); }}>
        <div ref={col} className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-6 py-5">
          <Thread id={id} chat={chat} e={e} status={status} logs={logs} toggleLog={toggleLog} unfolded={unfolded} unfold={unfold} takeBack={takeBack} />
          <LiveBox id={id} onGrow={() => { if (pinned.current) toBottom(); }} />
          <div className="flex flex-col gap-3 empty:hidden" data-test="cards">
            <WaitingCards approvals={chat.approvals} guards={chat.guards} reviews={chat.reviews} proposals={chat.proposals ?? []} />
          </div>
        </div>
      </div>
      <div className="mx-auto w-full max-w-3xl px-6 pt-1 pb-3">
        {gone
          ? <div className="rounded-xl border border-dashed px-4 py-3 text-center text-muted-foreground" data-test="left-bar">{`${e.name} has left the office. Restore them to write to them again.`}</div>
          : <Composer ref={composer} id={id} chat={chat} e={e} foot={foot} onSent={() => { jump.current = true; pinned.current = true; }} />}
      </div>
    </div>
  );
}
