// Everyone who has left, newest first, and the projects that concluded.
import { Blank, Group, Page, Section } from '@/components/bits';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { call } from '@/lib/office';
import { clip, plural, when } from '@/lib/words';
import { attempt, forgetSettings, openChat, refresh, toast, useOffice } from '@/store';

export function ArchivePage() {
  const a = useOffice((s) => s.archive);
  return (
    <Page name="archive" title="Archive"
      sub="Everyone who has left, newest first, and the projects that concluded. A chat stays readable here, and anyone can be brought back with the conversation they had.">
      {!a ? <Blank>Opening…</Blank>
        : !a.employees.length && !a.projects.length ? <Blank>The archive is empty. When you let a worker go, or a project concludes, they move here.</Blank>
          : <>
            {a.employees.length > 0 && (
              <Section title="Left the office" count={a.employees.length}>
                <Group>
                  {a.employees.map((e) => (
                    <div key={e.id} className="flex flex-col gap-1 px-3 py-2.5" data-test="gone-row">
                      <div className="flex items-baseline gap-2">
                        <span className="selectable min-w-0 truncate font-medium">{e.name}</span>
                        <span className="min-w-0 truncate text-muted-foreground">{e.title}</span>
                        {e.tier === 'manager' && <Badge variant="outline" className="font-normal">manager</Badge>}
                        <span className="flex-1" />
                        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{e.archivedAt ? `left ${when(e.archivedAt)}` : ''}</span>
                      </div>
                      <div className="text-xs text-muted-foreground">{[e.project, e.reportedTo && `reported to ${e.reportedTo}`, plural(e.turns, 'turn')].filter(Boolean).join(', ')}</div>
                      {e.projectEnded && <div className="text-xs text-waiting">{e.tier === 'manager' ? 'Its project has ended. Restoring it opens the project again.' : 'Its project has ended. Restore its manager first.'}</div>}
                      {e.statusNote && <div className="text-xs text-muted-foreground" data-test="left-note">{e.statusNote}</div>}
                      {e.lastWords && <p className="selectable line-clamp-3 break-words whitespace-pre-wrap text-muted-foreground">{clip(e.lastWords, 700)}</p>}
                      <div className="-ml-2 flex gap-1 pt-0.5">
                        <Button size="sm" variant="ghost" onClick={() => openChat(e.id)}>Read the chat</Button>
                        <Button size="sm" variant="ghost" data-test="restore" onClick={() => attempt(async () => {
                          const back = await call<{ id: string; name: string; was: string }>('restore', e.id);
                          if (back.name !== back.was) toast(`Back as ${back.name}: someone else is called ${back.was} now.`);
                          refresh();
                          openChat(back.id);
                        })}>Restore</Button>
                      </div>
                    </div>
                  ))}
                </Group>
              </Section>
            )}
            {a.projects.length > 0 && (
              <Section title="Concluded projects" count={a.projects.length}>
                <Group>
                  {a.projects.map((p) => (
                    <div key={p.id} className="flex flex-col gap-1 px-3 py-2.5" data-test="ended-row">
                      <div className="flex items-baseline gap-2">
                        <span className="selectable min-w-0 truncate font-medium">{p.name}</span>
                        <span className="flex-1" />
                        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{p.concludedAt ? `concluded ${when(p.concludedAt)}` : ''}</span>
                      </div>
                      {p.brief && <p className="selectable line-clamp-3 break-words whitespace-pre-wrap text-muted-foreground">{clip(p.brief, 400)}</p>}
                      <div className="-ml-2 pt-0.5">
                        <Button size="sm" variant="ghost" title="Open the project again. Its manager comes back with it; workers are restored one by one."
                          onClick={() => attempt(async () => {
                            await call('reopen', p.id);
                            toast(`${p.name} is open again. Its manager is back with it if it had one.`);
                            forgetSettings();
                            refresh();
                          })}>Reopen</Button>
                      </div>
                    </div>
                  ))}
                </Group>
              </Section>
            )}
          </>}
    </Page>
  );
}
