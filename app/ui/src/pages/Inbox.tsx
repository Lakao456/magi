// Everything that waits for the owner, across every team, and below it the answers not read yet.
import { useMemo } from 'react';
import { ApprovalCard, GuardCard, ProposalCard, ReviewCard } from '@/chat/cards';
import { Blank, Group, Page, Section } from '@/components/bits';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { call } from '@/lib/office';
import type { Inbox } from '@/lib/types';
import { clip, when } from '@/lib/words';
import { attempt, openChat, refresh, toast, useOffice } from '@/store';

type Unread = Inbox['unread'][number];

/** A name that opens that person's chat. */
const Who = ({ id, name }: { id: string; name: string }) => (
  <button type="button" className="min-w-0 truncate font-medium underline-offset-4 hover:underline" onClick={() => openChat(id)}>{name}</button>
);

export function InboxPage() {
  const box = useOffice((s) => s.inbox);
  // Answers to read are not decisions: one row per employee, newest words shown, and all of them cleared in one press.
  const senders = useMemo(() => {
    const by = new Map<string, Unread[]>();
    for (const m of box?.unread ?? []) by.set(m.fromId, [...(by.get(m.fromId) ?? []), m]);
    return [...by.values()];
  }, [box]);

  const proposals = box?.proposals ?? [];
  const cut = box?.cut ?? [];
  const total = box ? box.approvals.length + box.guards.length + box.reviews.length + proposals.length + box.unread.length + cut.length : 0;

  return (
    <Page name="inbox" title="Inbox" sub="Everything that needs your answer, across every team, and below it the answers you have not read yet.">
      {!box ? <Blank>Opening…</Blank> : !total ? <Blank>Nothing is waiting for you.</Blank> : <>
        {cut.length > 0 && (
          <Section title="Cut off, waiting for a Resume" count={cut.length}
            note="Their turns were cut when the office last closed. Nothing is wrong with them: each carries on from where it was when you resume.">
            <Group>
              {cut.map((e) => (
                <div key={e.id} className="flex items-center gap-3 px-3 py-2" data-test="cut-row">
                  <div className="flex min-w-0 flex-1 items-baseline gap-2">
                    <Who id={e.id} name={e.name} />
                    <span className="truncate text-muted-foreground">{[e.title, e.project].filter(Boolean).join(', ')}</span>
                  </div>
                  <Button size="sm" onClick={() => attempt(async () => { await call('resume', e.id); toast(`${e.name} carries on.`); })}>Resume</Button>
                  <Button size="sm" variant="ghost" onClick={() => openChat(e.id)}>Open chat</Button>
                </div>
              ))}
            </Group>
          </Section>
        )}
        {box.approvals.length > 0 && (
          <Section title="Permission requests" count={box.approvals.length}>
            {box.approvals.map((a) => <ApprovalCard key={a.id} a={a} list />)}
          </Section>
        )}
        {box.guards.length > 0 && (
          <Section title="Held by the office" count={box.guards.length}>
            {box.guards.map((g) => <GuardCard key={g.id} g={g} list />)}
          </Section>
        )}
        {box.reviews.length > 0 && (
          <Section title="Reviews" count={box.reviews.length}>
            {box.reviews.map((r) => <ReviewCard key={r.id} r={r} list />)}
          </Section>
        )}
        {proposals.length > 0 && (
          <Section title="Suggestions to hire" count={proposals.length}>
            {proposals.map((p) => <ProposalCard key={p.id} p={p} list />)}
          </Section>
        )}
        {senders.length > 0 && (
          <Section title="New answers, nothing to decide" count={box.unread.length}
            action={<Button size="sm" variant="ghost" data-test="mark-read" onClick={() => attempt(async () => { await call('markAllRead'); refresh(); })}>Mark all read</Button>}>
            <Group>
              {senders.map((theirs) => {
                const last = theirs[theirs.length - 1];
                return (
                  <div key={last.fromId} className="flex flex-col gap-1 px-3 py-2.5" data-test="unread-row">
                    <div className="flex items-baseline gap-2">
                      <Who id={last.fromId} name={last.from} />
                      {theirs.length === 1 ? <span className="text-xs text-muted-foreground">{last.kind}</span> : <Badge variant="secondary" className="tabular-nums">{`${theirs.length} new`}</Badge>}
                      <span className="flex-1" />
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{when(last.createdAt)}</span>
                    </div>
                    <p className="selectable line-clamp-3 break-words whitespace-pre-wrap text-muted-foreground">{clip(last.body, 500)}</p>
                  </div>
                );
              })}
            </Group>
          </Section>
        )}
      </>}
    </Page>
  );
}
