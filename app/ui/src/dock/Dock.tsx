// The panel on the right: what an employee has shown (Preview), and its numbers for today (Statistics).
import { useEffect, useRef, type ReactNode } from 'react';
import { Group, toneText } from '@/components/bits';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { call, desk } from '@/lib/office';
import type { Chat, Employee, Item } from '@/lib/types';
import { effortName, modelName, permissionName, permissionNote, plural, span, stateOf, tokens, vendorName, when } from '@/lib/words';
import { cn } from '@/lib/utils';
import { attempt, dockForIn, openChat, setDockTab, toast, useOffice, usePerson } from '@/store';

const KIND: Record<string, string> = { image: 'Image', video: 'Video', snippet: 'Snippet', link: 'Link', html: 'Page', file: 'File' };

/** The end of a long path is the part worth reading. */
function shortRef(ref: string) {
  const r = ref.replace(/^https?:\/\//, '');
  if (r.length <= 52) return r;
  const tail = r.slice(-50);
  const cut = tail.indexOf('/');
  return `…${cut >= 0 && cut < 24 ? tail.slice(cut) : tail}`;
}

/** One thing an employee has shown: the thing itself, its name, where it is, and what can be done with it. */
function ItemCard({ it, flash }: { it: Item; flash: boolean }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => { if (flash) el.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [flash]);
  // A snippet is its own text. A text file is shown by its first lines, read from the file as it is now.
  const words = it.text || it.peek;
  const where = it.ref && !it.text ? it.ref : '';
  const reveal = () => attempt(() => desk('revealItem', it.id));
  const open = () => attempt(() => desk('openItem', it.id));
  return (
    <div ref={el} data-test="item" data-item={it.id} className={cn('overflow-hidden rounded-lg border bg-card transition-shadow duration-300', flash && 'ring-2 ring-ring')}>
      {words ? <pre className="selectable max-h-56 overflow-auto border-b bg-muted/40 px-3 py-2 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">{words}</pre>
        : it.media === 'image' ? <img className="block max-h-80 w-full border-b bg-muted/30 object-contain" src={`office://item/${it.id}`} alt={it.title} />
          : it.media === 'video' ? <video className="block max-h-80 w-full border-b bg-black" src={`office://item/${it.id}`} controls preload="metadata" />
            : it.link ? null
              : <div className="flex h-20 items-center justify-center border-b bg-muted/30 text-xs text-muted-foreground">{!it.present ? 'not on disk any more' : it.kind === 'html' ? 'page' : 'file'}</div>}
      <div className="flex flex-col gap-1 px-3 pt-2.5 pb-2">
        <div className="selectable truncate font-medium" title={it.title}>{it.title}</div>
        <div className="flex min-w-0 items-baseline gap-1 text-xs text-muted-foreground">
          <span className="shrink-0">{[KIND[it.kind] ?? it.kind, when(it.createdAt)].filter(Boolean).join(', ')}{where ? ',' : ''}</span>
          {where && (it.isFile && it.present
            ? <button type="button" className="min-w-0 truncate underline-offset-2 hover:text-foreground hover:underline" title={`${where}\nShow it in its folder`} onClick={reveal}>{shortRef(where)}</button>
            : <span className="selectable min-w-0 truncate" title={where}>{shortRef(where)}</span>)}
        </div>
        <div className="-ml-2 flex flex-wrap gap-0.5 pt-0.5">
          <Button variant="ghost" size="xs" onClick={() => attempt(async () => { await desk('copyItem', it.id); toast('Copied.'); })}>Copy</Button>
          {it.isFile && it.present && <Button variant="ghost" size="xs" onClick={reveal}>Show in folder</Button>}
          {it.link ? <Button variant="ghost" size="xs" onClick={open}>Open in browser</Button>
            : it.openable && (
              <Button variant="ghost" size="xs" onClick={open}
                title={it.kind === 'html'
                  ? 'Opens a read-only copy of this one file in your browser. If the page needs the files beside it, use "Show in folder".'
                  : 'Opens a read-only copy. To work on the file itself, use "Show in folder".'}>
                {it.kind === 'html' ? 'Open in browser' : 'Open'}
              </Button>
            )}
        </div>
      </div>
    </div>
  );
}

function Preview({ chat, e, flash }: { chat: Chat; e: Employee; flash: string }) {
  if (!chat.items.length) return <Nothing>{`Nothing shown yet. When ${e.name} shows you a picture, a clip, a snippet, a link or a page, it appears here.`}</Nothing>;
  return <div className="flex flex-col gap-3">{chat.items.map((it) => <ItemCard key={it.id} it={it} flash={flash === it.id} />)}</div>;
}

/** Calls in each hour of today, as 24 bars. The hour it is now stands out. */
function Chart({ hours }: { hours: number[] }) {
  const top = Math.max(1, ...hours);
  const now = new Date().getHours();
  return (
    <div data-test="chart">
      <div className="flex h-14 items-end gap-px">
        {hours.map((n, i) => (
          <div key={i} className="flex h-full flex-1 items-end" title={`${String(i).padStart(2, '0')}:00, ${plural(n, 'call')}`}>
            <div className={cn('w-full rounded-t-[2px]', n ? (i === now ? 'bg-foreground/75' : 'bg-muted-foreground/45') : i === now ? 'bg-foreground/40' : 'bg-border')}
              style={{ height: n ? `${Math.max(8, Math.round((n / top) * 100))}%` : 1 }} />
          </div>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[11px] text-muted-foreground tabular-nums">{['00', '06', '12', '18', '23'].map((t) => <span key={t}>{t}</span>)}</div>
    </div>
  );
}

function Row({ k, v, tone, title }: { k: string; v: ReactNode; tone?: string; title?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 px-3 py-1.5" title={title || undefined} data-test="stat">
      <span className={cn('shrink-0 text-muted-foreground', title && 'cursor-help underline decoration-border decoration-dotted underline-offset-4')}>{k}</span>
      <span className={cn('selectable min-w-0 truncate text-right tabular-nums', tone)}>{v}</span>
    </div>
  );
}

const Label = ({ children, className }: { children: ReactNode; className?: string }) => <h3 className={cn('mt-2 text-xs font-medium text-muted-foreground', className)}>{children}</h3>;

function Stats({ chat, e, id }: { chat: Chat; e: Employee; id: string }) {
  const inChat = useOffice((s) => s.active === `chat:${id}`);
  const st = stateOf(e);
  const s = chat.stats;
  const gone = e.status === 'archived';
  const folder = chat.project?.folder ?? '';
  const proposals = chat.proposals ?? [];
  const waiting = chat.approvals.length + chat.guards.length + chat.reviews.length + proposals.length;
  return (
    <div className="flex flex-col gap-2.5">
      <div>
        <div className="selectable truncate text-base font-semibold" title={e.name}>{e.name}</div>
        <div className="selectable truncate text-muted-foreground">{[e.title, chat.project?.name].filter(Boolean).join(', ')}</div>
      </div>
      {!inChat && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => openChat(id)}>Open chat</Button>
          {!gone && !e.remote && e.status === 'working' && <Button size="sm" variant="outline" onClick={() => attempt(() => call('stop', id))}>Stop</Button>}
          {!gone && !e.remote && (e.status === 'paused' || e.status === 'blocked' || e.status === 'interrupted') && <Button size="sm" variant="outline" onClick={() => attempt(() => call('resume', id))}>Resume</Button>}
        </div>
      )}
      <Group>
        <Row k="Status" v={st.label} tone={toneText(st.key)} />
        <Row k="Runs on" v={`${vendorName(e.vendor)} ${modelName(e.model)}`} />
        <Row k="Effort" v={effortName(e.effort)} />
        <Row k="May" v={permissionName(e.permission, e.vendor)} title={permissionNote(e.permission, e.vendor)} />
        {e.vaultWrite && <Row k="Shared notes" v="May write to them" title="The folders this project shares for reading (its vault). This employee may also write there." />}
        {folder && <Row k="Works in" v={shortRef(folder)} title={folder} />}
        {e.officeCode && <Row k="Also" v="May change the office’s own program" tone="text-waiting" />}
      </Group>
      <Label>Today</Label>
      <Group>
        <Row k="Working time" v={span(s.workMs)} />
        <Row k="Calls" v={s.failed ? `${s.calls}, ${s.failed} cut short` : String(s.calls)} />
        <Row k="Read" v={tokens(s.tokensIn)} title="Tokens are the pieces of text the model reads and writes: about four letters each." />
        <Row k="Reused" v={tokens(s.tokensCached)} title="Read again from the chat’s memory. These count for far less of your plan." />
        <Row k="Wrote" v={tokens(s.tokensOut)} title="What it wrote: answers, and the steps it took." />
      </Group>
      <Label>This conversation</Label>
      <Group>
        <Row k="Size" v={e.contextTokens ? tokens(e.contextTokens) : '–'} title="How much this employee carries in mind each turn. A long conversation is shortened by the program itself when it fills up." />
        <Row k="Turns" v={String(e.sessionTurns)} />
      </Group>
      <Label>Calls per hour</Label>
      <Chart hours={s.hours} />
      {e.description && <>
        <Label>The job</Label>
        <p className="selectable leading-relaxed whitespace-pre-wrap text-muted-foreground">{e.description}</p>
      </>}
      {waiting > 0 && <>
        <Label className="text-waiting">{`Needs you: ${waiting}`}</Label>
        <Group className="border-waiting/40" data-test="needs">
          {chat.approvals.map((a) => <div key={a.id} className="truncate px-3 py-1.5">{`Wants to use ${a.tool}`}</div>)}
          {chat.guards.map((g) => <div key={g.id} className="line-clamp-2 px-3 py-1.5">{g.detail}</div>)}
          {chat.reviews.map((r) => <div key={r.id} className="truncate px-3 py-1.5">{`Review: ${r.title}`}</div>)}
          {proposals.map((p) => <div key={p.id} className="truncate px-3 py-1.5">{`Suggests hiring ${p.name}`}</div>)}
        </Group>
        {!inChat && <div><Button size="sm" variant="outline" onClick={() => openChat(id)}>Answer in the chat</Button></div>}
      </>}
    </div>
  );
}

const Nothing = ({ children }: { children: ReactNode }) => <p className="px-2 py-10 text-center leading-relaxed text-muted-foreground" data-test="dock-empty">{children}</p>;

export function Dock() {
  const id = useOffice(dockForIn);
  const tab = useOffice((s) => s.dock.tab);
  const flash = useOffice((s) => s.dock.flash);
  const chat = useOffice((s) => (id ? s.chats[id] : undefined));
  const e = usePerson(id);
  return (
    <div className="flex h-full w-full min-w-0 flex-col bg-sidebar text-sidebar-foreground">
      <div className="drag flex h-11 shrink-0 items-center border-b px-2">
        <Tabs value={tab} onValueChange={(v) => setDockTab(v === 'stats' ? 'stats' : 'preview')} className="no-drag">
          <TabsList>
            <TabsTrigger value="preview" data-test="dock-tab" data-on={tab === 'preview'}>Preview</TabsTrigger>
            <TabsTrigger value="stats" data-test="dock-tab" data-on={tab === 'stats'}>Statistics</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      {/* One scrolling box per person and tab, so each starts at its top. */}
      <div key={`${id}|${tab}`} className="min-h-0 flex-1 overflow-y-auto p-3" data-test="dock-body">
        {!id ? <Nothing>Open a chat, or pick someone in the team graph, to see what they have shown and their numbers for today.</Nothing>
          : !chat || !e ? <Nothing>Opening…</Nothing>
            : tab === 'preview' ? <Preview chat={chat} e={e} flash={flash} /> : <Stats chat={chat} e={e} id={id} />}
      </div>
    </div>
  );
}
