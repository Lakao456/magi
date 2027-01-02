// The box you write in: the words, files to go with them, which model answers, how hard it thinks, and what it may
// do without asking. Enter sends; Shift+Enter makes a new line. What is typed is kept until it is sent.
import { ArrowUp, Paperclip, X } from 'lucide-react';
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { IconButton } from '@/components/bits';
import { Pick } from '@/components/Pick';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { call, desk } from '@/lib/office';
import type { Chat, Employee } from '@/lib/types';
import { base, effortName, modelName, permissionName, permissionNote } from '@/lib/words';
import { attempt, draftOf, keepDraft, toast } from '@/store';

export interface ComposerHandle {
  focus(): void;
  /** Put words back into the box, if it is empty. Says whether it did. */
  restore(text: string): boolean;
}

export const Composer = forwardRef<ComposerHandle, { id: string; chat: Chat; e: Employee; foot: string; onSent: () => void }>(function Composer({ id, chat, e, foot, onSent }, ref) {
  const [text, setText] = useState(() => draftOf(id).text);
  const [files, setFiles] = useState<string[]>(() => draftOf(id).files);
  const [sending, setSending] = useState(false);
  const [bypass, setBypass] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => { keepDraft(id, { text, files }); }, [id, text, files]);

  // The box grows with the words, up to a point, then scrolls.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.overflowY = el.scrollHeight > 220 ? 'auto' : 'hidden';
    el.style.height = `${Math.min(220, el.scrollHeight)}px`;
  }, [text]);

  useImperativeHandle(ref, () => ({
    focus: () => box.current?.focus(),
    restore: (words) => {
      if (text.trim()) return false;
      setText(words);
      box.current?.focus();
      return true;
    },
  }), [text]);

  async function send() {
    const words = text.trim();
    if (!words || sending) return;
    setSending(true);
    const ok = await attempt(async () => { await call('send', id, words, files); return true; });
    setSending(false);
    if (!ok) return;
    setText('');
    setFiles([]);
    box.current?.focus();
    onSent();
  }

  async function attach() {
    const picked = await attempt(() => desk<string[]>('pickFiles'));
    if (!Array.isArray(picked) || !picked.length) return;
    setFiles((f) => [...new Set([...f, ...picked])].slice(0, 20));
  }

  const setPermission = (to: string) => attempt(async () => {
    await call('set', id, { permission: to });
    toast(`${e.name}: ${permissionName(to, e.vendor).toLowerCase()}, from its next turn.`);
  });

  return (
    <div className="flex flex-col gap-1.5" data-test="composer">
      <div className="rounded-xl border bg-card shadow-xs transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30">
        <textarea ref={box} rows={1} value={text} placeholder={`Message ${e.name}`} data-test="write"
          className="block w-full resize-none bg-transparent px-3.5 pt-3 pb-1 leading-relaxed outline-none placeholder:text-muted-foreground"
          onChange={(ev) => setText(ev.target.value)}
          onKeyDown={(ev) => { if (ev.key === 'Enter' && !ev.shiftKey && !ev.nativeEvent.isComposing) { ev.preventDefault(); void send(); } }} />
        {files.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-3 pt-1">
            {files.map((f) => (
              <span key={f} title={f} className="flex max-w-60 items-center gap-1 rounded-md border bg-muted/50 py-0.5 pr-0.5 pl-2 font-mono text-xs">
                <span className="truncate">{base(f)}</span>
                <button type="button" aria-label={`Remove ${base(f)}`} className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground" onClick={() => setFiles((all) => all.filter((x) => x !== f))}><X className="size-3" /></button>
              </span>
            ))}
          </div>
        )}
        <div className="flex items-center gap-0.5 px-1.5 py-1.5">
          <IconButton label="Attach files" side="top" className="shrink-0" onClick={() => void attach()}><Paperclip /></IconButton>
          {/* In a narrow window the three choices give way (their words are cut short) so that Send stays inside the box. */}
          <div className="flex min-w-0 flex-1 items-center gap-0.5 *:min-w-0 *:shrink *:first:shrink-0">
          <Pick quiet label="Which model answers" value={e.model} onChange={(model) => void attempt(() => call('set', id, { model }))}
            options={chat.models.map((m) => ({ value: m, label: modelName(m) }))} />
          <Pick quiet label="How hard it thinks" value={e.effort} placeholder="Default effort" onChange={(effort) => void attempt(() => call('set', id, { effort }))}
            options={chat.efforts.map((x) => ({ value: x, label: `${effortName(x)} effort` }))} />
          <Pick quiet label={`What it may do without asking. Now: ${permissionNote(e.permission, e.vendor)}`} value={e.permission}
            // Acting without asking is given on purpose: the first press only says what it means.
            onChange={(to) => { if (to === 'bypass' && e.permission !== 'bypass') setBypass(true); else void setPermission(to); }}
            options={chat.permissions.map((p) => ({ value: p, label: permissionName(p, e.vendor), note: permissionNote(p, e.vendor) }))} />
          </div>
          <Button size="icon-sm" aria-label="Send" title="Send" data-test="send" disabled={sending || !text.trim()} className="shrink-0 rounded-full" onClick={() => void send()}><ArrowUp /></Button>
        </div>
      </div>
      <p className="px-1 text-xs text-muted-foreground">{foot}</p>

      <AlertDialog open={bypass} onOpenChange={setBypass}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{`Let ${e.name} act without asking`}</AlertDialogTitle>
            <AlertDialogDescription>From its next turn it changes files and runs commands without asking you first.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction data-test="confirm-go" onClick={() => { setBypass(false); void setPermission('bypass'); }}>Let it act without asking</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
});
