// Small pieces used all over the window: a state shown as a word with a shape, a button with a hint, a second
// press for things that cannot be taken back lightly, the shell of a page, and the notes at the bottom.
import { X } from 'lucide-react';
import { useState, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { StateKey } from '@/lib/words';
import { cn } from '@/lib/utils';
import { dismiss, useOffice } from '@/store';

// ------------------------------------------------------------------ state

/** How each state looks. A state is never told by colour alone: the word is always there, and the dot has a shape. */
const TONE: Record<StateKey, { text: string; dot: string }> = {
  waiting: { text: 'text-waiting', dot: 'bg-waiting' },
  resume: { text: 'text-waiting', dot: 'bg-waiting' },
  blocked: { text: 'text-destructive', dot: 'rounded-[2px] bg-destructive' },
  working: { text: 'text-working', dot: 'animate-pulse bg-working' },
  new: { text: 'text-fresh', dot: 'bg-fresh' },
  remote: { text: 'text-muted-foreground', dot: 'bg-transparent ring-1 ring-muted-foreground' },
  paused: { text: 'text-muted-foreground', dot: 'bg-transparent ring-1 ring-muted-foreground' },
  idle: { text: 'text-muted-foreground', dot: 'bg-muted-foreground/50' },
  gone: { text: 'text-muted-foreground', dot: 'bg-muted-foreground/30' },
};
export const toneText = (key: StateKey) => TONE[key].text;

/** A small dot in the state's colour and shape. */
export function StateDot({ state, className }: { state: StateKey; className?: string }) {
  return <span aria-hidden className={cn('inline-block size-1.5 shrink-0 rounded-full', TONE[state].dot, className)} />;
}

/** A state as a badge: the dot, then the word. */
export function StateBadge({ state, children, className }: { state: StateKey; children: ReactNode; className?: string }) {
  return (
    <Badge variant="outline" data-state-key={state} className={cn('gap-1.5 font-normal', TONE[state].text, className)}>
      <StateDot state={state} />
      {children}
    </Badge>
  );
}

// ------------------------------------------------------------------ hints

/** Anything with a hint that shows on hover or focus. `children` is the one element the hint belongs to. */
export function Tip({ text, side = 'bottom', children }: { text: ReactNode; side?: 'top' | 'bottom' | 'left' | 'right'; children: ReactElement }) {
  if (!text) return children;
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent side={side} className="max-w-72 whitespace-pre-line">{text}</TooltipContent>
    </Tooltip>
  );
}

/** A button that is only an icon. Its hint is also its name for a screen reader. */
export function IconButton({ label, side, className, children, ...props }: { label: string; side?: 'top' | 'bottom' | 'left' | 'right' } & Omit<ComponentProps<typeof Button>, 'aria-label'>) {
  return (
    <Tip text={label} side={side}>
      <Button variant="ghost" size="icon-sm" aria-label={label} className={cn('text-muted-foreground hover:text-foreground', className)} {...props}>{children}</Button>
    </Tip>
  );
}

// ------------------------------------------------------------------ a second press

/**
 * Two presses on purpose: the first only says what will happen, the second does it.
 * `trigger` is the button shown; `action` is what the second press says.
 */
export function Confirm({ trigger, title, text, action, danger = false, onConfirm, align = 'end' }: {
  trigger: ReactElement; title: string; text: ReactNode; action: string; danger?: boolean; onConfirm: () => void; align?: 'start' | 'center' | 'end';
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={trigger} />
      <PopoverContent align={align} className="w-80 gap-3 p-3" data-test="confirm">
        <PopoverHeader>
          <PopoverTitle>{title}</PopoverTitle>
          <PopoverDescription>{text}</PopoverDescription>
        </PopoverHeader>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>Cancel</Button>
          <Button variant={danger ? 'destructive' : 'default'} size="sm" data-test="confirm-go" onClick={() => { setOpen(false); onConfirm(); }}>{action}</Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ------------------------------------------------------------------ pages that are not a chat

/** The shell of a page: a title, a line under it, and the rest in one readable column that scrolls. */
export function Page({ title, sub, actions, wide = false, children, name }: { title: string; sub?: ReactNode; actions?: ReactNode; /** `full`: as wide as the window allows, for a drawing rather than a column of text. */ wide?: boolean | 'full'; children: ReactNode; name: string }) {
  return (
    <div className="h-full overflow-y-auto" data-test={`page-${name}`}>
      <div className={cn('mx-auto flex w-full flex-col gap-6 px-8 pt-6 pb-16', wide === 'full' ? 'max-w-none' : wide ? 'max-w-5xl' : 'max-w-3xl')}>
        <header className="flex items-start gap-4">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
            {sub && <p className="text-muted-foreground">{sub}</p>}
          </div>
          {actions}
        </header>
        {children}
      </div>
    </div>
  );
}

/** One group on a page: a small heading with an optional count and action, then its rows. */
export function Section({ title, count, action, note, children, className }: { title: string; count?: number; action?: ReactNode; note?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('flex flex-col gap-2.5', className)}>
      <div className="flex min-h-7 items-center gap-2">
        <h2 className="text-sm font-medium">{title}</h2>
        {count !== undefined && <Badge variant="secondary" className="tabular-nums">{count}</Badge>}
        <span className="flex-1" />
        {action}
      </div>
      {note && <p className="-mt-1.5 text-muted-foreground">{note}</p>}
      {children}
    </section>
  );
}

/** Rows that belong together: one quiet outline around all of them and a hairline between, never a box per row. */
export function Group({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('divide-y overflow-hidden rounded-lg border bg-card/50', className)} {...props} />;
}

/** Nothing here, said plainly. */
export function Blank({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('rounded-lg border border-dashed px-4 py-8 text-center text-muted-foreground', className)}>{children}</div>;
}

// ------------------------------------------------------------------ notes at the bottom of the window

/** Short notes from the office. They sit above the writing box, not over it, and go by themselves. */
export function Notes() {
  const notes = useOffice((s) => s.notes);
  if (!notes.length) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-28 z-[60] flex flex-col items-center gap-2 px-6" role="status" aria-live="polite" data-test="notes">
      {notes.map((n) => (
        <div key={n.id} className={cn('selectable pointer-events-auto flex max-w-xl items-start gap-3 rounded-lg border bg-popover px-3.5 py-2.5 text-popover-foreground shadow-lg',
          n.kind === 'bad' && 'border-destructive/50')}>
          <span className={cn('min-w-0 flex-1 break-words', n.kind === 'bad' && 'text-destructive')}>{n.text}</span>
          <button type="button" aria-label="Dismiss" className="mt-0.5 shrink-0 text-muted-foreground hover:text-foreground" onClick={() => dismiss(n.id)}><X className="size-3.5" /></button>
        </div>
      ))}
    </div>
  );
}
