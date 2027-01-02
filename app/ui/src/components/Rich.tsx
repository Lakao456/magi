// An employee's words, laid out: paragraphs, headings, lists, bold, italics, code, links and tables.
// Everything that came from an employee, a file or another program is put on the page as text, never as markup.
// A link never takes the window anywhere: a press copies its address.
import { memo, type ReactNode } from 'react';
import { desk } from '@/lib/office';
import { cn } from '@/lib/utils';
import { toast } from '@/store';

const copyLink = (url: string) => { desk('copy', url).then(() => toast('Link copied.'), () => {}); };

function Link({ url, children }: { url: string; children: ReactNode }) {
  return (
    <button type="button" title={`${url}\nPress to copy the address`} onClick={() => copyLink(url)}
      className="inline cursor-pointer text-left underline decoration-muted-foreground/60 underline-offset-2 hover:decoration-foreground">
      {children}
    </button>
  );
}

const INLINE = /\*\*([^*\n]+)\*\*|`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"')\]]+)|(?<![\w*])\*([^*\s][^*\n]*?)\*(?![\w*])|(?<![\w_])_([^_\s][^_\n]*?)_(?![\w_])/g;

function inline(t: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0, key = 0;
  for (const m of t.matchAll(INLINE)) {
    const at = m.index ?? 0;
    if (at > last) out.push(t.slice(last, at));
    if (m[1] !== undefined) out.push(<strong key={key++} className="font-semibold">{m[1]}</strong>);
    else if (m[2] !== undefined) out.push(<code key={key++} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.92em]">{m[2]}</code>);
    else if (m[3] !== undefined) out.push(<Link key={key++} url={m[4]}>{m[3]}</Link>);
    else if (m[5] !== undefined) out.push(<Link key={key++} url={m[5]}>{m[5]}</Link>);
    else out.push(<em key={key++}>{m[6] ?? m[7]}</em>);
    last = at + m[0].length;
  }
  if (last < t.length) out.push(t.slice(last));
  return out;
}

function table(lines: string[], key: number) {
  const rows = lines.map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
  const rule = (r: string[]) => r.every((c) => /^:?-{2,}:?$/.test(c) || c === '');
  const body = rows.filter((r) => !rule(r));
  const headed = rows.length > 1 && rule(rows[1]);
  return (
    <div key={key} className="my-1 overflow-x-auto rounded-md border">
      <table className="w-full border-collapse text-left text-[0.95em]">
        <tbody>
          {body.map((r, i) => (
            <tr key={i} className={cn('border-b last:border-b-0', headed && i === 0 && 'bg-muted/50')}>
              {r.map((c, j) => (headed && i === 0
                ? <th key={j} className="px-2.5 py-1.5 font-medium">{inline(c)}</th>
                : <td key={j} className="px-2.5 py-1.5 align-top">{inline(c)}</td>))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const BULLET = /^\s*(?:[-*•]|\d{1,3}[.)])\s+(.*)$/;

function blocks(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let key = 0;
  text.split('```').forEach((part, i) => {
    if (i % 2) {
      out.push(<pre key={key++} className="my-1 overflow-x-auto rounded-md border bg-muted/40 px-3 py-2 font-mono text-[0.92em] leading-relaxed whitespace-pre">{part.replace(/^[A-Za-z0-9_+-]*\n/, '').replace(/\n+$/, '')}</pre>);
      return;
    }
    let para: string[] = [];
    let rows: string[] = [];
    let list: { ordered: boolean; items: string[] } | null = null;
    const endPara = () => { const t = para.join('\n').trim(); if (t) out.push(<p key={key++} className="whitespace-pre-wrap">{inline(t)}</p>); para = []; };
    const endRows = () => { if (rows.length) out.push(table(rows, key++)); rows = []; };
    const endList = () => {
      if (!list) return;
      const items = list.items.map((t, j) => <li key={j}>{inline(t)}</li>);
      out.push(list.ordered ? <ol key={key++} className="list-decimal space-y-0.5 pl-5">{items}</ol> : <ul key={key++} className="list-disc space-y-0.5 pl-5">{items}</ul>);
      list = null;
    };
    for (const line of part.split('\n')) {
      if (/^\s*\|.*\|\s*$/.test(line)) { endPara(); endList(); rows.push(line); continue; }
      endRows();
      const head = /^#{1,4}\s+(.*)$/.exec(line);
      if (head) { endPara(); endList(); out.push(<div key={key++} className="mt-1 font-semibold">{inline(head[1])}</div>); continue; }
      const item = BULLET.exec(line);
      if (item) {
        endPara();
        const ordered = /^\s*\d/.test(line);
        if (list && list.ordered !== ordered) endList();
        list ??= { ordered, items: [] };
        list.items.push(item[1]);
        continue;
      }
      if (!line.trim()) { endPara(); endList(); continue; }
      // A line that goes on under a list item belongs to that item.
      if (list && /^\s{2,}\S/.test(line)) { list.items[list.items.length - 1] += `\n${line.trim()}`; continue; }
      endList();
      para.push(line);
    }
    endPara();
    endRows();
    endList();
  });
  return out;
}

/** Plain text with the little structure employees use. */
export const Rich = memo(function Rich({ text, className }: { text: string | null | undefined; className?: string }) {
  return <div className={cn('selectable flex flex-col gap-2 leading-relaxed break-words', className)}>{blocks(String(text ?? ''))}</div>;
});
