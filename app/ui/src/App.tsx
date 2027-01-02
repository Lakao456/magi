// The window: the team on the left, tabs with a chat (or the inbox, the graph, the archive, settings) in the middle,
// and the side panel on the right. Both panels drag to a new width and fold away.
import { PanelLeft, PanelRight, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChatView } from '@/chat/Chat';
import { IconButton, Notes, StateDot, Tip } from '@/components/bits';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Dock } from '@/dock/Dock';
import { Forms } from '@/forms/Forms';
import { Team } from '@/frame/Team';
import { call, desk, platform } from '@/lib/office';
import { clip, stateOf, vendorName, type StateKey } from '@/lib/words';
import { cn } from '@/lib/utils';
import { ArchivePage } from '@/pages/Archive';
import { GraphPage } from '@/pages/Graph';
import { InboxPage } from '@/pages/Inbox';
import { SettingsPage } from '@/pages/Settings';
import { PAGES, PANEL, asksIn, attempt, checkAgain, closeTab, openForm, openTab, setPanel, toast, togglePanel, usedBy, useEveryone, useOffice, type PanelName } from '@/store';

const mac = platform === 'darwin';

// ------------------------------------------------------------------ the line between two regions

/**
 * Drag the line between two regions to set a panel's width. Dragged well past its narrowest, the panel snaps shut;
 * dragged back out, it opens again. A double click puts the width back. Arrow keys do the same from the keyboard,
 * and Enter folds the panel.
 */
function Splitter({ which, shown, onDrag }: { which: PanelName; shown: number; onDrag: (on: boolean) => void }) {
  const lim = PANEL[which];
  const sign = which === 'left' ? 1 : -1;
  const [dragging, setDragging] = useState(false);
  return (
    <div role="separator" aria-orientation="vertical" tabIndex={0} data-test={`split-${which}`}
      aria-label={which === 'left' ? 'Width of the team panel' : 'Width of the side panel'} aria-valuemin={0} aria-valuemax={lim.max} aria-valuenow={shown}
      className={cn('group/split relative z-20 -mx-1 w-2 shrink-0 cursor-col-resize outline-none')}
      onPointerDown={(ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        const el = ev.currentTarget;
        const st = useOffice.getState()[which];
        const startX = ev.clientX, startW = st.open ? st.w : 0;
        el.setPointerCapture(ev.pointerId);
        setDragging(true);
        onDrag(true);
        const move = (e: PointerEvent) => {
          const w = startW + sign * (e.clientX - startX);
          if (w < lim.min - 60) setPanel(which, { open: false }, false);
          else setPanel(which, { open: true, w: Math.round(Math.min(lim.max, Math.max(lim.min, w))) }, false);
        };
        const up = () => {
          el.removeEventListener('pointermove', move);
          el.removeEventListener('pointerup', up);
          el.removeEventListener('pointercancel', up);
          setDragging(false);
          onDrag(false);
          setPanel(which, {});
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', up);
      }}
      onDoubleClick={() => setPanel(which, { open: true, w: lim.start })}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { togglePanel(which); return; }
        const step = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0;
        if (!step) return;
        e.preventDefault();
        const st = useOffice.getState()[which];
        const w = (st.open ? st.w : lim.min - 16) + sign * step;
        if (w < lim.min) setPanel(which, { open: false }); else setPanel(which, { open: true, w: Math.min(lim.max, w) });
      }}>
      <span className={cn('absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border transition-colors group-hover/split:w-0.5 group-hover/split:bg-ring group-focus-visible/split:w-0.5 group-focus-visible/split:bg-ring', dragging && 'w-0.5 bg-ring')} />
    </div>
  );
}

// ------------------------------------------------------------------ tabs

function TabsBar() {
  const tabs = useOffice((s) => s.tabs);
  const active = useOffice((s) => s.active);
  const status = useOffice((s) => s.status);
  const chats = useOffice((s) => s.chats);
  const leftOpen = useOffice((s) => s.left.open);
  const dockOpen = useOffice((s) => s.dock.open);
  const all = useEveryone();
  const strip = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });

  // With more tabs than fit, the strip scrolls sideways and fades at the edge where more are. It stays where you
  // scrolled it; a tab that has just been opened is brought into view.
  const edges = () => {
    const el = strip.current;
    if (!el) return;
    setMore({ left: el.scrollLeft > 2, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2 });
  };
  useLayoutEffect(() => {
    const el = strip.current;
    const on = el?.querySelector<HTMLElement>('[data-on="true"]');
    if (el && on) {
      const box = el.getBoundingClientRect(), r = on.getBoundingClientRect();
      if (r.left < box.left + 24) el.scrollLeft -= box.left + 24 - r.left;
      else if (r.right > box.right - 24) el.scrollLeft += r.right - (box.right - 24);
    }
    edges();
  }, [active, tabs.length]);
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const ro = new ResizeObserver(edges);
    ro.observe(el);
    // A mouse wheel moves the strip sideways; React's own wheel listener cannot stop the page from taking it.
    const wheel = (e: WheelEvent) => { if (!e.deltaX && e.deltaY && el.scrollWidth > el.clientWidth) { el.scrollLeft += e.deltaY; e.preventDefault(); } };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => { ro.disconnect(); el.removeEventListener('wheel', wheel); };
  }, []);

  return (
    <div className="drag flex h-11 shrink-0 items-center gap-1 border-b px-2" data-test="tabs">
      {!leftOpen && <>
        {mac && <span className="w-[68px] shrink-0" />}
        <IconButton label="Show the team panel (Cmd-B)" onClick={() => togglePanel('left')}><PanelLeft /></IconButton>
      </>}
      <div ref={strip} onScroll={edges} role="tablist" aria-label="Open tabs"
        className={cn('flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]',
          more.left && more.right ? '[mask-image:linear-gradient(to_right,transparent,black_28px,black_calc(100%-28px),transparent)]'
            : more.left ? '[mask-image:linear-gradient(to_right,transparent,black_28px)]' : more.right ? '[mask-image:linear-gradient(to_right,black_calc(100%-28px),transparent)]' : '')}>
        {tabs.map((key) => {
          let label = PAGES[key] ?? 'Chat';
          let state: StateKey | null = key === 'inbox' && asksIn(status) ? 'waiting' : null;
          if (key.startsWith('chat:')) {
            const e = all.find((x) => x.id === key.slice(5)) ?? chats[key.slice(5)]?.employee;
            label = e ? e.name : 'Chat';
            const k = e ? stateOf(e).key : null;
            state = k === 'waiting' || k === 'resume' || k === 'blocked' || k === 'working' ? k : null;
          }
          const on = active === key;
          return (
            <div key={key} data-test="tab" data-on={on} data-key={key} title={label}
              className={cn('group/tab flex h-7 max-w-48 min-w-24 shrink-0 items-center rounded-md border border-transparent pr-0.5 pl-2.5 text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                on && 'border-border bg-muted text-foreground')}>
              <button type="button" role="tab" aria-selected={on} onClick={() => openTab(key)} className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left outline-none">
                {state && <StateDot state={state} />}
                <span className="truncate">{label}</span>
              </button>
              <button type="button" aria-label={`Close ${label}`} title="Close" onClick={() => closeTab(key)}
                className={cn('flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 group-hover/tab:opacity-100 hover:bg-background hover:text-foreground focus-visible:opacity-100', on && 'opacity-100')}>
                <X className="size-3" />
              </button>
            </div>
          );
        })}
      </div>
      <span className="min-w-4 flex-1 self-stretch" />
      {status && (status.stopped
        ? <Tip text="Lifts Stop all. Anyone you paused one by one stays paused until you resume them."><Button size="sm" data-test="resume-all" className="shrink-0" onClick={() => void attempt(() => call('resumeAll'))}>Resume the office</Button></Tip>
        : <Tip text="Cut every running turn now. Nothing new starts until you resume."><Button size="sm" variant="outline" data-test="stop-all" className="shrink-0" onClick={() => void attempt(() => call('stopAll'))}>Stop all</Button></Tip>)}
      <IconButton label={`${dockOpen ? 'Hide' : 'Show'} the side panel (Opt-Cmd-B)`} className="shrink-0" onClick={() => togglePanel('dock')}><PanelRight /></IconButton>
    </div>
  );
}

// ------------------------------------------------------------------ the one line under the tabs

/** Only when the whole office needs you: stopped, a sign-in gone, or chats cut off. */
function Banner() {
  const office = useOffice((s) => s.office);
  const status = useOffice((s) => s.status);
  const checking = useOffice((s) => s.checking);
  const all = useEveryone();
  if (office.state !== 'ready' || !status) return null;
  const line = (tone: 'stop' | 'warn', text: ReactNode, actions?: ReactNode, title?: string) => (
    <div role="status" data-test="banner" data-tone={tone} title={title}
      className={cn('flex shrink-0 items-center gap-3 border-b px-4 py-2', tone === 'stop' ? 'bg-destructive/10 text-destructive' : 'bg-waiting/10')}>
      <StateDot state={tone === 'stop' ? 'blocked' : 'waiting'} />
      <span className="selectable min-w-0 flex-1">{text}</span>
      {actions}
    </div>
  );
  if (status.stopped) return line('stop', 'The office is stopped. Nothing runs until you resume. What you send waits in the queue.');
  const down = status.vendors.find((v) => v.state === 'signed_out' || v.state === 'limited' || v.state === 'broken' || (v.state === 'missing' && usedBy(status, v.vendor)));
  if (down) {
    const name = vendorName(down.vendor);
    const until = down.until ? ` until ${new Date(down.until).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : '';
    const text = down.state === 'signed_out' ? `${name} is signed out, so its employees wait.`
      : down.state === 'limited' ? `${name} has reached its plan limit${until}. Its employees carry on when it is back.`
        : down.state === 'missing' ? `${name} is not installed on this Mac, so its employees wait. Install it, then check again.`
          : `${name} is not working, so its employees wait.`;
    return line('warn', `${text}${down.detail && down.state !== 'missing' ? ` It said: ${clip(down.detail, 160)}` : ''}`, <>
      {down.state === 'signed_out' && <Button size="sm" variant="outline" onClick={() => void attempt(async () => { await desk('connect', down.vendor); toast('A Terminal window opened with the sign-in. When it is done, press Check again.'); })}>Sign in…</Button>}
      <Button size="sm" variant="outline" disabled={checking} onClick={() => void checkAgain()}>{checking ? 'Checking…' : 'Check again'}</Button>
    </>, down.detail ?? '');
  }
  const cut = all.filter((e) => e.status === 'interrupted');
  if (cut.length) {
    return line('warn', cut.length === 1 ? `${cut[0].name} was cut off when the office last closed. It waits for a Resume.` : `${cut.length} chats were cut off when the office last closed. They wait for a Resume.`,
      <Button size="sm" variant="outline" onClick={() => void attempt(async () => { for (const e of cut) await call('resume', e.id); })}>{cut.length === 1 ? 'Resume' : 'Resume them all'}</Button>);
  }
  return null;
}

// ------------------------------------------------------------------ when no tab is open, or the office is not running

function Welcome({ title, children, actions, busy = false }: { title: string; children?: ReactNode; actions?: ReactNode; busy?: boolean }) {
  return (
    <div className="flex h-full items-center justify-center p-8" data-test="welcome">
      <div className="flex max-w-lg flex-col items-center gap-3 text-center">
        <h1 className="flex items-center gap-2.5 text-xl font-semibold tracking-tight">{busy && <Spinner />}{title}</h1>
        {children}
        {actions && <div className="mt-2 flex flex-wrap justify-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}
const Para = ({ children }: { children: ReactNode }) => <p className="selectable leading-relaxed text-muted-foreground">{children}</p>;

function Middle() {
  const office = useOffice((s) => s.office);
  const status = useOffice((s) => s.status);
  const tabs = useOffice((s) => s.tabs);
  const active = useOffice((s) => s.active);
  const all = useEveryone();

  if (office.state !== 'ready') {
    const twice = /already running/i.test(office.text);
    if (office.state === 'starting') return <Welcome busy title="Opening the office…" />;
    return (
      <Welcome title={twice ? 'The office is already open somewhere else' : 'The office is not running'}
        actions={<Button data-test="try-again" onClick={() => void attempt(() => desk('restart'))}>Try again</Button>}>
        <Para>{twice ? 'Only one thing can run turns at a time, and something else is doing it now (another window, or “office talk” or “office run” in a terminal). Close that, then try again. Nothing is lost.' : office.text}</Para>
      </Welcome>
    );
  }
  const open = !!active && tabs.includes(active);
  const asks = asksIn(status);
  return (
    <>
      {!open && status && all.length === 0 && (
        // A new office has nobody in it yet. Say what the app is and where to start.
        <Welcome title="Welcome to Magi" actions={<>
          <Button data-test="new-project" onClick={() => openForm({ kind: 'project' })}>New project…</Button>
          <Button variant="outline" onClick={() => openTab('settings')}>Check Claude and Codex</Button>
        </>}>
          <Para>Magi runs a company of AI employees on the Claude Code and Codex programs you already use, with your own sign-in. Start with a project: it comes with a manager you can talk to, and you add more people under it as the work grows.</Para>
          {status.defaultPermission === 'bypass' && <Para>As set now, a new employee works on “Bypass permissions”: it acts without asking you, with everything your Claude Code can do on this Mac. You can pick something stricter in the New project form, or for everyone in Settings.</Para>}
        </Welcome>
      )}
      {!open && !(status && all.length === 0) && (
        <Welcome title="Pick someone to talk to" actions={asks > 0 ? <Button variant="outline" onClick={() => openTab('inbox')}>{`Inbox: ${asks}`}</Button> : undefined}>
          <Para>Every employee on the left has its own chat. Open one to write to it, see what it is doing, and answer what it asks.</Para>
        </Welcome>
      )}
      {/* Every open tab stays drawn, so what is typed, scrolled to or half-read in one is still there on return. */}
      {tabs.map((key) => {
        const shown = key === active;
        if (key.startsWith('chat:')) return <ChatView key={key} id={key.slice(5)} shown={shown} />;
        return (
          <div key={key} hidden={!shown} className="h-full min-h-0">
            {key === 'inbox' ? <InboxPage /> : key === 'graph' ? <GraphPage /> : key === 'archive' ? <ArchivePage /> : <SettingsPage />}
          </div>
        );
      })}
    </>
  );
}

// ------------------------------------------------------------------ the whole window

export function App() {
  const started = useOffice((s) => s.started);
  const stale = useOffice((s) => s.stale);
  const left = useOffice((s) => s.left);
  const dock = useOffice((s) => s.dock);
  const [wide, setWide] = useState(() => window.innerWidth);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    const on = () => setWide(window.innerWidth);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);

  if (!started) return null;
  if (stale) {
    return (
      <div className="drag flex h-full items-center justify-center p-8" data-test="stale">
        <div className="flex max-w-lg flex-col gap-3 text-center">
          <h1 className="text-xl font-semibold tracking-tight">Magi was updated while it was open</h1>
          <p className="leading-relaxed text-muted-foreground">Quit Magi and open it again to finish the update. Employees who are working carry on until you quit; a turn that is cut off by quitting waits for your Resume.</p>
        </div>
      </div>
    );
  }

  // The widths as drawn. On a narrow window the panels give way before the chat does; what you chose is kept.
  let lw = left.open ? left.w : 0, dw = dock.open ? dock.w : 0;
  const over = lw + dw - (wide - 420);
  if (over > 0) {
    const fromDock = Math.min(over, Math.max(0, dw - PANEL.dock.min));
    dw -= fromDock;
    lw -= Math.min(over - fromDock, Math.max(0, lw - PANEL.left.min));
  }
  const ease = dragging ? '' : 'transition-[width] duration-150 ease-out motion-reduce:transition-none';

  return (
    <div className={cn('flex h-full bg-background text-foreground', dragging && 'cursor-col-resize select-none')} data-test="window">
      {/* Nothing inside a shut panel can be tabbed to or read out. */}
      <aside aria-label="Team" data-test="left" inert={!left.open} className={cn('shrink-0 overflow-hidden', ease)} style={{ width: lw }}>
        <div className="h-full" style={{ width: left.open ? lw : left.w }}><Team /></div>
      </aside>
      <Splitter which="left" shown={lw} onDrag={setDragging} />
      <main className="flex min-w-0 flex-1 flex-col">
        <TabsBar />
        <Banner />
        <div className="min-h-0 flex-1" data-test="view"><Middle /></div>
      </main>
      <Splitter which="dock" shown={dw} onDrag={setDragging} />
      <aside aria-label="Side panel" data-test="dock" inert={!dock.open} className={cn('shrink-0 overflow-hidden', ease)} style={{ width: dw }}>
        <div className="h-full" style={{ width: dock.open ? dw : dock.w }}><Dock /></div>
      </aside>
      <Forms />
      <Notes />
    </div>
  );
}
