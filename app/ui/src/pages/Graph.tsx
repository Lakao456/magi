// The team as a tree: you at the top, then whoever reports to you, and so on down. Workers under one manager are
// stacked, so a wide team still fits a screen. A dashed box is an empty place: press it to add who, or what, goes there.
import { Minus, Plus } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { Blank, IconButton, Page, StateDot, Tip, toneText } from '@/components/bits';
import { Button } from '@/components/ui/button';
import type { Employee, Project } from '@/lib/types';
import { clip, effortName, modelName, plural, stateOf, vendorName } from '@/lib/words';
import { cn } from '@/lib/utils';
import { openChat, openForm, pick, setDockTab, setPanel, useOffice } from '@/store';

// ------------------------------------------------------------------ where every box goes

/** How large each kind of box is. The sizes are fixed, so nothing moves when a name or a state changes. */
const PERSON = { w: 176, h: 88 }, HEAD = { w: 176, h: 48 }, YOU = { w: 208, h: 68 }, SLOT = { w: 176, h: 36 };
/** The room between boxes side by side, between a box and the row under it, and between boxes in a stack. */
const GX = 24, GY = 36, SG = 10;
/** A stack starts this far in from the box it hangs under, and the line down its side runs this far in. */
const INDENT = 24, TRUNK = 12;
/** Empty room around the whole tree. */
const PAD = 32;
const MIN_ZOOM = 0.6, MAX_ZOOM = 1.5, STEP = 1.2;
/** The stage is never shorter than this; in a very low window the page scrolls instead. */
const MIN_H = 320;

type What =
  | { kind: 'you' }
  | { kind: 'person'; e: Employee }
  | { kind: 'project'; p: Project; staff: number }
  | { kind: 'slot'; slot: 'hire'; under: Employee }
  | { kind: 'slot'; slot: 'manager'; p: Project }
  | { kind: 'slot'; slot: 'project' };
type Slot = Extract<What, { kind: 'slot' }>;

/** One box and what hangs under it. `side`: what hangs under it always goes side by side, never in a stack. */
interface Twig { key: string; what: What; w: number; h: number; kids: Twig[]; side: boolean }
/** One box, placed. */
interface Box { key: string; what: What; x: number; y: number; w: number; h: number }
/** Every box in reading order, the lines between them as one path, and the room the whole tree takes. */
interface Plan { boxes: Box[]; lines: string; width: number; height: number }
/** The room a box takes with all that hangs under it, and where a line from above meets it (`ax`, from its left). */
interface Shape { w: number; h: number; ax: number; put: (x: number, y: number) => void }
/** The same, as one column of a row: `from` is the height of the line it hangs from. */
interface Col { w: number; h: number; ax: number; put: (x: number, y: number, from: number) => void }

const twig = (key: string, what: What, size: { w: number; h: number }, kids: Twig[] = [], side = false): Twig => ({ key, what, ...size, kids, side });

/**
 * Who hangs under whom: you, the orchestrator if there is one, the projects, each project's manager, then the people.
 * The empty places are part of the tree: a manager for a project that has none, a hire under everyone who leads, and
 * one new project beside the others.
 */
function grow(projects: Project[]): Twig {
  const level: Twig[] = [];
  for (const p of projects) {
    const staff = p.employees.filter((e) => e.tier !== 'orchestrator');
    // The orchestrator's own project has nobody else in it: the orchestrator stands above the projects instead.
    if (!staff.length && p.employees.length) continue;
    const here = new Set(staff.map((e) => e.id));
    const met = new Set<string>();
    const person = (e: Employee, depth: number): Twig => {
      met.add(e.id);
      const kids = depth < 8 ? staff.filter((x) => x.managerId === e.id && !met.has(x.id)).map((x) => person(x, depth + 1)) : [];
      // A project's manager, and anyone who already has people, gets a place for one more.
      if (e.tier === 'manager' || kids.length) kids.push(twig(`hire:${e.id}`, { kind: 'slot', slot: 'hire', under: e }, SLOT));
      return twig(`e:${e.id}`, { kind: 'person', e }, PERSON, kids);
    };
    const kids = staff.filter((e) => !e.managerId || !here.has(e.managerId)).map((e) => person(e, 0));
    // A project with nobody to run it (made from the terminal, say) is given its manager first.
    if (!staff.some((e) => e.tier === 'manager')) kids.unshift(twig(`manager:${p.id}`, { kind: 'slot', slot: 'manager', p }, SLOT));
    level.push(twig(`p:${p.id}`, { kind: 'project', p, staff: staff.length }, HEAD, kids));
  }
  level.push(twig('new-project', { kind: 'slot', slot: 'project' }, HEAD));
  // Whoever runs the whole company sits above the projects, not inside one.
  const chiefs = projects.flatMap((p) => p.employees.filter((e) => e.tier === 'orchestrator'));
  const top = chiefs.length
    ? [twig(`e:${chiefs[0].id}`, { kind: 'person', e: chiefs[0] }, PERSON, level, true), ...chiefs.slice(1).map((e) => twig(`e:${e.id}`, { kind: 'person', e }, PERSON))]
    : level;
  return twig('you', { kind: 'you' }, YOU, top, true);
}

/**
 * Where every box goes. What hangs under a box goes in a row below it, and the box sits over the middle of that row.
 * Boxes with nothing under them are the exception: two or more of them go in one stack, one below the other.
 */
function arrange(root: Twig): Plan {
  const boxes: Box[] = [];
  const d: string[] = [];
  const own = (t: Twig, x: number, y: number) => { boxes.push({ key: t.key, what: t.what, x, y, w: t.w, h: t.h }); };

  /** Boxes with nothing under them, one below the other, each on a short line off the one that runs down their side. */
  function list(leaves: Twig[]): Col {
    const w = INDENT + Math.max(...leaves.map((k) => k.w));
    const h = leaves.reduce((a, k) => a + k.h, 0) + SG * (leaves.length - 1);
    return {
      w, h, ax: TRUNK,
      put(x, y, from) {
        let top = y, last = y;
        for (const k of leaves) {
          last = top + k.h / 2;
          own(k, x + INDENT, top);
          d.push(`M${x + TRUNK} ${last}H${x + INDENT}`);
          top += k.h + SG;
        }
        d.push(`M${x + TRUNK} ${from}V${last}`);
      },
    };
  }

  /** One box with all that hangs under it, as a column of a row. */
  function column(t: Twig): Col {
    const s = shape(t);
    return { w: s.w, h: s.h, ax: s.ax, put(x, y, from) { d.push(`M${x + s.ax} ${from}V${y}`); s.put(x, y); } };
  }

  function shape(t: Twig): Shape {
    if (!t.kids.length) return { w: t.w, h: t.h, ax: t.w / 2, put: (x, y) => own(t, x, y) };
    const leaves = t.kids.filter((k) => !k.kids.length);
    const stacked = !t.side && leaves.length > 1;
    if (stacked && leaves.length === t.kids.length) {
      // Only a stack: it hangs straight under the box, a little way in.
      const l = list(leaves);
      return { w: Math.max(t.w, l.w), h: t.h + SG + l.h, ax: t.w / 2, put: (x, y) => { own(t, x, y); l.put(x, y + t.h + SG, y + t.h); } };
    }
    // A row: everyone who leads gets a column, and those who do not share the last one as a stack.
    const cols = stacked ? [...t.kids.filter((k) => k.kids.length).map(column), list(leaves)] : t.kids.map(column);
    const at: number[] = [];
    let total = 0;
    for (const c of cols) { at.push(total); total += c.w + GX; }
    total -= GX;
    const first = at[0] + cols[0].ax, last = at[at.length - 1] + cols[cols.length - 1].ax;
    // The box sits over the middle of where the lines come down. If that puts it left of the row, the row moves right.
    const left = Math.round((first + last) / 2 - t.w / 2);
    const shift = Math.max(0, -left), nx = left + shift;
    return {
      w: Math.max(total + shift, nx + t.w), h: t.h + GY + Math.max(...cols.map((c) => c.h)), ax: nx + t.w / 2,
      put(x, y) {
        own(t, x + nx, y);
        const bar = y + t.h + GY / 2;
        d.push(`M${x + nx + t.w / 2} ${y + t.h}V${bar}`);
        if (last > first) d.push(`M${x + shift + first} ${bar}H${x + shift + last}`);
        cols.forEach((c, i) => c.put(x + shift + at[i], y + t.h + GY, bar));
      },
    };
  }

  const whole = shape(root);
  whole.put(0, 0);
  return { boxes, lines: d.join(''), width: whole.w, height: whole.h };
}

// ------------------------------------------------------------------ the boxes

const place = (b: Box): CSSProperties => ({ left: b.x, top: b.y, width: b.w, height: b.h });

/** Pick someone. As in the first window, the side panel then opens on their numbers. */
function choose(id: string) {
  pick(id);
  const { dock } = useOffice.getState();
  if (!dock.open) setPanel('dock', { open: true }, dock.tab === 'stats');
  if (dock.tab !== 'stats') setDockTab('stats');
}

/**
 * One employee: the name, what it is, the state it is in, and what it runs on. A press picks it; a double click
 * opens its chat. The keyboard has no double click, so Enter on the one already picked opens the chat.
 */
function PersonBox({ b, e, on }: { b: Box; e: Employee; on: boolean }) {
  const st = stateOf(e);
  // It waits for the owner: something to decide, or a chat that was cut off and needs a Resume.
  const asks = e.waiting > 0 || st.key === 'waiting' || st.key === 'resume';
  const runs = `${vendorName(e.vendor)} ${modelName(e.model)}`;
  const effort = e.effort ? effortName(e.effort).toLowerCase() : '';
  return (
    <button type="button" data-test="node" data-id={e.id} data-state-key={st.key} data-picked={on || undefined} aria-current={on ? 'true' : undefined}
      title="Click for its numbers. Double-click to open the chat." style={place(b)}
      onClick={() => choose(e.id)} onDoubleClick={() => openChat(e.id)}
      onKeyDown={(ev) => { if (ev.key === 'Enter' && on && !ev.repeat) { ev.preventDefault(); openChat(e.id); } }}
      className={cn('absolute flex cursor-default flex-col overflow-hidden rounded-md border bg-card px-2.5 py-2 text-left outline-none transition-colors hover:bg-accent focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50',
        asks && 'border-waiting/70 bg-[color-mix(in_oklch,var(--card),var(--waiting)_10%)] hover:bg-[color-mix(in_oklch,var(--accent),var(--waiting)_10%)]',
        on && 'border-foreground/60 ring-1 ring-foreground/60')}>
      <span className="truncate leading-5 font-medium" title={e.name}>{e.name}</span>
      {e.title && <span className="truncate text-xs text-muted-foreground" title={e.title}>{e.title}</span>}
      <span className="mt-auto flex items-center gap-1.5 text-xs">
        <span className={cn('flex min-w-0 items-center gap-1.5', toneText(st.key), asks && 'font-medium')} data-test="node-state">
          <StateDot state={st.key} /><span className="truncate">{st.word || st.label}</span>
        </span>
        {e.waiting > 0 && <span className="ml-auto shrink-0 text-waiting" data-test="node-asks">{e.waiting} to answer</span>}
      </span>
      <span className="truncate text-[11px] leading-4 text-muted-foreground" title={`${runs}${effort ? `, ${effort} effort` : ''}`}>{runs}{effort ? `, ${effort}` : ''}</span>
    </button>
  );
}

/** The heading over one project's people. */
function ProjectBox({ b, p, staff }: { b: Box; p: Project; staff: number }) {
  return (
    <div data-test="node-project" data-id={p.id} title={p.brief ? `${p.name}: ${clip(p.brief, 240)}` : p.name} style={place(b)}
      className="absolute flex flex-col justify-center overflow-hidden rounded-md border px-2.5">
      <span className="truncate leading-5 font-medium">{p.name}</span>
      <span className="truncate text-[11px] leading-4 text-muted-foreground">{staff ? `Project, ${plural(staff, 'person', 'people')}` : 'Project, nobody here yet'}</span>
    </div>
  );
}

/** An empty place, drawn dashed. A press opens the form that fills it. */
function SlotBox({ b, what }: { b: Box; what: Slot }) {
  const word = what.slot === 'hire' ? 'Hire' : what.slot === 'manager' ? 'Manager' : 'New project';
  const label = what.slot === 'hire' ? `Hire someone under ${what.under.name}` : what.slot === 'manager' ? `Give ${what.p.name} a manager` : 'New project';
  const fill = () => openForm(what.slot === 'hire' ? { kind: 'hire', under: what.under }
    : what.slot === 'manager' ? { kind: 'hire', projectId: what.p.id, projectName: what.p.name, asManager: true } : { kind: 'project' });
  return (
    <button type="button" data-test="slot" data-kind={what.slot} data-id={what.slot === 'hire' ? what.under.id : what.slot === 'manager' ? what.p.id : undefined}
      aria-label={label} title={label} style={place(b)} onClick={fill}
      className="absolute flex cursor-default items-center justify-center rounded-md border border-dashed border-foreground/20 text-xs text-muted-foreground outline-none transition-colors hover:border-foreground/50 hover:text-foreground focus-visible:border-ring focus-visible:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
      {`+ ${word}`}
    </button>
  );
}

function AnyBox({ b, picked }: { b: Box; picked: string }) {
  const w = b.what;
  if (w.kind === 'person') return <PersonBox b={b} e={w.e} on={picked === w.e.id} />;
  if (w.kind === 'project') return <ProjectBox b={b} p={w.p} staff={w.staff} />;
  if (w.kind === 'slot') return <SlotBox b={b} what={w} />;
  return (
    <div data-test="node-you" style={place(b)} className="absolute flex flex-col justify-center overflow-hidden rounded-md border px-2.5">
      <span className="leading-5 font-medium">You</span>
      <span className="text-xs leading-4 text-muted-foreground">The owner. Everyone answers to you in the end.</span>
    </div>
  );
}

// ------------------------------------------------------------------ the page

export function GraphPage() {
  const projects = useOffice((s) => s.status?.projects);
  const picked = useOffice((s) => s.picked);
  const plan = useMemo(() => (projects?.length ? arrange(grow(projects)) : null), [projects]);
  const drawn = !!plan;

  const stage = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  /** The stage as drawn, its frame included. Its height is what the page has left under the heading. */
  const [view, setView] = useState({ w: 0, h: 0 });
  /** `null` fits the whole tree in view, and goes on fitting it as the window changes. */
  const [zoom, setZoom] = useState<number | null>(null);
  /** Counted up to put the tree back where it starts: its top in view, and its middle in the middle. */
  const [home, setHome] = useState(0);

  // Fit shows the whole tree when it can, at full size at most. Below 60% nobody can read it: from there on it is moved about instead.
  const fit = plan && view.w ? Math.min(1, Math.max(MIN_ZOOM, Math.min((view.w - 2 - 2 * PAD) / plan.width, (view.h - 2 - 2 * PAD) / plan.height))) : 1;
  const z = zoom ?? fit;

  /** The zoom on the page now, and the one last asked for: several turns of a wheel can come before the page is drawn again. */
  const shown = useRef(1), asked = useRef(1);
  /** The point that stays put through a change of zoom: where it is in the window, and where in the tree. */
  const hold = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null);

  const zoomBy = useCallback((f: number, at?: { x: number; y: number }) => {
    const el = stage.current, lay = layer.current;
    if (!el || !lay) return;
    const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, asked.current * f));
    if (next === asked.current) return;
    const r = el.getBoundingClientRect(), l = lay.getBoundingClientRect();
    const x = at?.x ?? r.left + r.width / 2, y = at?.y ?? r.top + r.height / 2;
    hold.current = { x, y, tx: (x - l.left) / shown.current, ty: (y - l.top) / shown.current };
    asked.current = next;
    setZoom(next);
  }, []);

  useLayoutEffect(() => {
    shown.current = z;
    asked.current = z;
    const h = hold.current, el = stage.current, lay = layer.current;
    hold.current = null;
    if (!h || !el || !lay) return;
    const l = lay.getBoundingClientRect();
    el.scrollLeft += l.left + h.tx * z - h.x;
    el.scrollTop += l.top + h.ty * z - h.y;
  }, [z]);

  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
    el.scrollTop = 0;
  }, [home]);

  // The page is one column that scrolls, so the stage is given its height here: down to the foot of the page.
  useLayoutEffect(() => {
    const el = stage.current;
    const page = el?.closest<HTMLElement>('[data-test="page-graph"]');
    if (!el || !page) return;
    let first = true;
    const measure = () => {
      // Nothing can be measured while another tab is in front.
      if (!page.clientHeight || !el.offsetWidth) return;
      const top = el.getBoundingClientRect().top - page.getBoundingClientRect().top + page.scrollTop;
      const w = el.offsetWidth, h = Math.max(MIN_H, Math.floor(page.clientHeight - top - 24));
      setView((v) => (v.w === w && v.h === h ? v : { w, h }));
      if (first) { first = false; setHome((n) => n + 1); }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(page);
    ro.observe(el);
    return () => ro.disconnect();
  }, [drawn]);

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    // A pinch arrives as a wheel with Ctrl held. React's own wheel listener cannot stop the page from taking it.
    const wheel = (ev: WheelEvent) => {
      // Two fingers without a key move the tree about: the stage scrolls by itself.
      if (!ev.ctrlKey && !ev.metaKey) return;
      ev.preventDefault();
      // One notch of a mouse wheel is about one press of a button; a pinch follows the fingers.
      const by = Math.max(-18, Math.min(18, ev.deltaMode ? ev.deltaY * 18 : ev.deltaY));
      zoomBy(Math.exp(-by / 100), { x: ev.clientX, y: ev.clientY });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [drawn, zoomBy]);

  /** Puts away a drag that is still going. */
  const drag = useRef<(() => void) | null>(null);
  useEffect(() => () => drag.current?.(), []);
  /** Drag the background to move the tree about. A press on a box is that box's own. */
  const grab = (ev: ReactPointerEvent<HTMLDivElement>) => {
    const el = ev.currentTarget;
    if (ev.button !== 0 || (ev.target as Element).closest('button')) return;
    // So is a press on a scroll bar.
    const r = el.getBoundingClientRect();
    if (ev.clientX >= r.left + el.clientLeft + el.clientWidth || ev.clientY >= r.top + el.clientTop + el.clientHeight) return;
    drag.current?.();
    const x = ev.clientX, y = ev.clientY, left = el.scrollLeft, top = el.scrollTop;
    const move = (e: PointerEvent) => { el.scrollLeft = left - (e.clientX - x); el.scrollTop = top - (e.clientY - y); };
    const done = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', done);
      el.removeEventListener('pointercancel', done);
      drag.current = null;
    };
    el.setPointerCapture(ev.pointerId);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', done);
    el.addEventListener('pointercancel', done);
    drag.current = done;
  };

  const cw = plan ? Math.round(plan.width * z) + 2 * PAD : 0, ch = plan ? Math.round(plan.height * z) + 2 * PAD : 0;
  const roams = view.w > 0 && (cw > view.w - 2 || ch > view.h - 2);

  return (
    <Page name="graph" wide="full" title="Team graph" sub="You at the top, then whoever reports to you, and so on down. A dashed box is an empty place: press it to fill it."
      actions={plan && (
        <div className="flex shrink-0 items-center gap-0.5" data-test="zoom-bar">
          <IconButton label="Zoom out" data-test="zoom-out" disabled={z <= MIN_ZOOM + 0.001} onClick={() => zoomBy(1 / STEP)}><Minus /></IconButton>
          <span className="w-11 text-center text-xs text-muted-foreground tabular-nums" data-test="zoom">{Math.round(z * 100)}%</span>
          <IconButton label="Zoom in" data-test="zoom-in" disabled={z >= MAX_ZOOM - 0.001} onClick={() => zoomBy(STEP)}><Plus /></IconButton>
          <Tip text="Show the whole team. A team too large to read that small is shown in part: drag it, or scroll with two fingers.">
            <Button variant="ghost" size="sm" data-test="zoom-fit" aria-pressed={zoom === null} onClick={() => { hold.current = null; setZoom(null); setHome((n) => n + 1); }}>Fit</Button>
          </Tip>
        </div>
      )}>
      {projects && !plan && (
        <Blank>
          <div className="flex flex-col items-center gap-3" data-test="graph-empty">
            <p className="max-w-md">Nobody works here yet. Start with a project: it comes with a manager you can talk to, and you add more people under it as the work grows.</p>
            <Button size="sm" onClick={() => openForm({ kind: 'project' })}>New project…</Button>
          </div>
        </Blank>
      )}
      {plan && (
        <div ref={stage} data-test="graph-stage" role="group" aria-label="The team, as a tree" onPointerDown={grab} style={{ height: view.h || 420 }}
          className={cn('-mb-10 overflow-auto overscroll-contain rounded-lg border', roams && 'cursor-grab active:cursor-grabbing')}>
          <div className="relative mx-auto" style={{ width: cw, height: ch }}>
            <div ref={layer} data-test="graph-layer" className="absolute origin-top-left" style={{ left: PAD, top: PAD, width: plan.width, height: plan.height, transform: `scale(${z})` }}>
              <svg aria-hidden width={plan.width} height={plan.height} className="pointer-events-none absolute top-0 left-0 overflow-visible">
                <path d={plan.lines} fill="none" strokeWidth={1} vectorEffect="non-scaling-stroke" shapeRendering="crispEdges" className="stroke-border" />
              </svg>
              {plan.boxes.map((b) => <AnyBox key={b.key} b={b} picked={picked} />)}
            </div>
          </div>
        </div>
      )}
    </Page>
  );
}
