// The cards that wait for an answer. Only what needs the owner's decision is a card, and each answers one thing.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { call } from '@/lib/office';
import type { Approval, Guard, Proposal, Review } from '@/lib/types';
import { base, clip, clock, vendorName, when } from '@/lib/words';
import { cn } from '@/lib/utils';
import { attempt, openChat, openForm, toast } from '@/store';

/** A yes sooner than this after a request came up was not meant for it. The office checks the same thing. */
const READ_MS = 2000;
/** Out of view for longer than this, and the reading time starts again. */
const GAP_MS = 700;

/**
 * Requests on screen, by request and by the place showing it (a chat, or the inbox): since when it has been in view
 * there without a break, when it was last seen there, and whether its end has been seen. Kept outside the cards so
 * that drawing a card again does not start its reading time again.
 */
const seen = new Map<string, { at: number; last: number; read: boolean }>();

/**
 * Whether any of an element can be seen right now: drawn, inside the window, and not cut away by a box it scrolls in.
 * Anything it cannot be sure of counts as not seen.
 */
function onScreen(el: Element | null): boolean {
  if (!el || !el.isConnected || document.hidden) return false;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  let top = Math.max(r.top, 0), bottom = Math.min(r.bottom, window.innerHeight), left = Math.max(r.left, 0), right = Math.min(r.right, window.innerWidth);
  for (let p = el.parentElement; p; p = p.parentElement) {
    const st = getComputedStyle(p);
    if (st.display === 'none' || st.visibility !== 'visible' || Number(st.opacity) === 0) return false;
    if (st.overflowX !== 'visible' || st.overflowY !== 'visible') {
      const c = p.getBoundingClientRect();
      top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom); left = Math.max(left, c.left); right = Math.min(right, c.right);
    }
  }
  return bottom - top >= 1 && right - left >= 1;
}

/** The frame every waiting card shares: what kind of thing it is, when, and from whom. */
function Waiting({ kind, tag, red = false, meta, title, id, children, actions, openId }: {
  kind: string; tag: string; red?: boolean; meta?: ReactNode; title: ReactNode; id: string; children?: ReactNode; actions: ReactNode; openId?: string | null;
}) {
  return (
    <Card size="sm" data-test="card" data-kind={kind} data-id={id} className={cn('gap-3 border-waiting/40 bg-card', red && 'border-destructive/50')}>
      <CardHeader className="gap-1">
        <div className="flex items-center gap-2 text-xs">
          <span className={cn('font-medium tracking-wide uppercase', red ? 'text-destructive' : 'text-waiting')}>{tag}</span>
          {meta && <span className="text-muted-foreground">{meta}</span>}
          <span className="flex-1" />
          {openId && <Button variant="ghost" size="xs" onClick={() => openChat(openId)}>Open chat</Button>}
        </div>
        <CardTitle className="selectable text-sm leading-snug font-medium">{title}</CardTitle>
      </CardHeader>
      {children && <CardContent className="flex flex-col gap-2.5">{children}</CardContent>}
      <CardFooter className="flex-wrap gap-2">{actions}</CardFooter>
    </Card>
  );
}

/**
 * A permission request, whole. The yes buttons stay off until it has been on screen long enough to read, and until
 * the end of it has been scrolled into view. Each button answers this one request and no other.
 * `list`: shown in the inbox, not in its own chat.
 */
export function ApprovalCard({ a, list = false }: { a: Approval; list?: boolean }) {
  const text = useRef<HTMLPreElement>(null);
  const end = useRef<HTMLSpanElement>(null);
  const born = useRef(Date.now());
  const [ready, setReady] = useState(false);
  const [hint, setHint] = useState('');
  const [note, setNote] = useState('');

  const place = `${a.id}|${list ? 'list' : 'chat'}`;
  const mine = () => {
    let s = seen.get(place);
    if (!s) { s = { at: 0, last: 0, read: false }; seen.set(place, s); }
    return s;
  };

  // A yes is only on offer for a request that is in front of the owner: the reading time counts while the request is
  // on screen in this place and starts again if it leaves, and "read to the end" is only ever set by the end being on
  // screen. A card in a tab that is not showing, scrolled out of sight, or in a hidden window earns nothing.
  useEffect(() => {
    let timer = 0;
    const check = () => {
      clearTimeout(timer);
      const s = mine();
      const up = onScreen(text.current);
      const now = Date.now();
      if (up) {
        if (!s.at || now - s.last > GAP_MS) s.at = now;
        s.last = now;
        if (onScreen(end.current)) s.read = true;
      }
      const left = up ? Math.max(READ_MS - (now - s.at), a.waitMs - (now - born.current)) : READ_MS;
      setReady(up && left <= 0 && s.read);
      setHint(!up ? '' : !s.read ? 'Scroll to the end of the request before you answer.' : left > 0 ? 'Read it first.' : '');
      timer = window.setTimeout(check, up && left > 0 ? Math.min(left + 40, 250) : 250);
    };
    const el = text.current;
    el?.addEventListener('scroll', check);
    timer = window.setTimeout(check, 60);
    return () => { clearTimeout(timer); el?.removeEventListener('scroll', check); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place, a.waitMs]);

  const go = (action: 'allow' | 'deny', always = false) => attempt(() => call('decide', a.id, action, { read: mine().read, always, note: note.trim() || undefined }));

  return (
    <Waiting kind="ask" id={a.id} tag="Needs your answer" meta={clock(a.createdAt)} openId={list ? a.employeeId : null}
      title={`${a.employee} asks to use ${a.tool}`}
      actions={<>
        <Button size="sm" data-test="yes" disabled={!ready} onClick={() => go('allow')}>Allow once</Button>
        {a.canAlways && <Button size="sm" variant="outline" data-test="always" disabled={!ready} onClick={() => go('allow', true)}>{`Always allow ${a.tool}`}</Button>}
        <Button size="sm" variant="ghost" data-test="no" onClick={() => go('deny')}>Deny</Button>
        <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={400} placeholder="If no: why not (optional)" className="h-7 min-w-40 flex-1" />
      </>}>
      <p className="text-muted-foreground">This is everything it would be given. Nothing runs until you answer.</p>
      <pre ref={text} tabIndex={0} data-test="ask-text"
        className="selectable max-h-72 overflow-auto rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
        {a.text}<span ref={end} className="inline-block h-px w-px" />
      </pre>
      <p className="min-h-4 text-xs text-waiting" aria-live="polite">{hint}</p>
    </Waiting>
  );
}

/** What each kind of hold is called, and what its two answers say. */
const GUARD: Record<string, [string, string, string]> = {
  round_cap: ['Back and forth too many times', 'Two more rounds', 'Stop this task'],
  chain_limit: ['A long chain of hand-offs', 'Let it continue', 'Stop this task'],
  pair_rate: ['Two employees are writing to each other very fast', 'Let them through', 'Stop this task'],
  budget: ['Daily limit reached', 'Ten more turns today', 'Hold until tomorrow'],
  failed_delivery: ['A message could not be delivered', 'Try again', 'Drop it'],
  blocked: ['This chat has stopped', 'Resume', 'Leave paused'],
};

/** Something the office is holding until you decide. Red only when a chat has stopped for good. */
export function GuardCard({ g, list = false }: { g: Guard; list?: boolean }) {
  const words = GUARD[g.kind];
  const red = g.kind === 'blocked';
  const go = (action: 'allow' | 'stop') => attempt(async () => {
    await call('guard', g.id, action);
    if (g.kind === 'budget' && action === 'stop') toast('Held until tomorrow. To let them go sooner, raise "Turns a day" in Settings.');
  });
  return (
    <Waiting kind="guard" id={g.id} red={red} tag={red ? 'Stopped' : 'Needs your answer'} meta={[g.employee, when(g.createdAt)].filter(Boolean).join(', ')}
      openId={list ? g.employeeId : null} title={words ? words[0] : g.kind.replace(/_/g, ' ')}
      actions={words
        ? <><Button size="sm" data-test="yes" onClick={() => go('allow')}>{words[1]}</Button><Button size="sm" variant="ghost" onClick={() => go('stop')}>{words[2]}</Button></>
        : <Button size="sm" variant="outline" onClick={() => go('allow')}>Dismiss</Button>}>
      <p className="selectable whitespace-pre-wrap">{g.detail}</p>
    </Waiting>
  );
}

/** Notes typed into a review that has not been answered yet, so they survive the card being drawn again. */
const reviewNotes = new Map<string, string>();

/** Files as chips: the name, with the whole path as the hint. */
function Files({ files, label }: { files: string[]; label?: string }) {
  if (!files.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      {label && <span>{label}</span>}
      {files.map((f) => <span key={f} title={f} className="selectable max-w-56 truncate rounded-md border bg-muted/40 px-1.5 py-0.5 font-mono">{base(f)}</span>)}
    </div>
  );
}

export function ReviewCard({ r, list = false }: { r: Review; list?: boolean }) {
  const [notes, setNotes] = useState(() => reviewNotes.get(r.id) ?? '');
  const box = useRef<HTMLTextAreaElement>(null);
  const go = (state: 'approved' | 'approved_with_notes' | 'rejected') => {
    if (state !== 'approved' && !notes.trim()) { toast('Write a line of notes first.', 'bad'); box.current?.focus(); return; }
    void attempt(async () => { await call('verdict', r.id, state, notes.trim()); reviewNotes.delete(r.id); });
  };
  return (
    <Waiting kind="review" id={r.id} tag="Review" meta={`from ${r.requester}`} openId={list ? r.requesterId : null} title={r.title}
      actions={<>
        <Button size="sm" data-test="yes" onClick={() => go('approved')}>Approve</Button>
        <Button size="sm" variant="outline" onClick={() => go('approved_with_notes')}>Approve with notes</Button>
        <Button size="sm" variant="ghost" onClick={() => go('rejected')}>Reject</Button>
      </>}>
      {r.comment && <p className="selectable whitespace-pre-wrap">{r.comment}</p>}
      <Files files={r.files} />
      <Textarea ref={box} rows={2} value={notes} placeholder={'Notes for the employee (needed for "with notes" and "reject")'}
        onChange={(e) => { setNotes(e.target.value); reviewNotes.set(r.id, e.target.value); }} />
    </Waiting>
  );
}

/** An employee saw its chat grow past its job and suggests someone new for the rest. */
export function ProposalCard({ p, list = false }: { p: Proposal; list?: boolean }) {
  return (
    <Waiting kind="proposal" id={p.id} tag="Suggestion" meta={list ? `from ${p.by}, ${when(p.createdAt)}` : when(p.createdAt)} openId={list ? p.employeeId : null}
      title={p.why || `Hire ${p.name} and carry on there?`}
      actions={<>
        <Button size="sm" data-test="yes" onClick={() => openForm({ kind: 'hire', proposal: p })}>{`Hire ${p.name}…`}</Button>
        <Button size="sm" variant="ghost" onClick={() => attempt(() => call('proposal', p.id, 'dismiss'))}>Dismiss</Button>
      </>}>
      <p className="text-muted-foreground">{`${p.name}, ${p.title || 'a new employee'}, under ${p.reportsTo}, on ${vendorName(p.vendor)}`}</p>
      {p.job && <p className="selectable line-clamp-4 whitespace-pre-wrap">{clip(p.job, 500)}</p>}
      <Files files={p.files} label="Files it would hand over:" />
    </Waiting>
  );
}

/** Every card that waits in one place, in the order they are always shown. */
export function WaitingCards({ approvals, guards, reviews, proposals, list = false }: { approvals: Approval[]; guards: Guard[]; reviews: Review[]; proposals: Proposal[]; list?: boolean }) {
  return (
    <>
      {approvals.map((a) => <ApprovalCard key={a.id} a={a} list={list} />)}
      {guards.map((g) => <GuardCard key={g.id} g={g} list={list} />)}
      {reviews.map((r) => <ReviewCard key={r.id} r={r} list={list} />)}
      {proposals.map((p) => <ProposalCard key={p.id} p={p} list={list} />)}
    </>
  );
}
