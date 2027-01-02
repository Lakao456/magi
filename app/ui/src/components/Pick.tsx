// One choice from a short list, shown by its name (the office's own values, such as "xhigh" or "edit_run", never show).
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';

export interface Option { value: string; label: string; note?: string; disabled?: boolean }

export function Pick({ value, options, onChange, label, size = 'sm', className, disabled, placeholder, quiet = false }: {
  value: string; options: Option[]; onChange: (value: string) => void; label: string; size?: 'sm' | 'default'; className?: string;
  disabled?: boolean; placeholder?: string;
  /** Drawn as plain text with a small arrow, for a row of choices that should not look like three boxes. */
  quiet?: boolean;
}) {
  return (
    <Select items={options} value={value} disabled={disabled} onValueChange={(v) => { if (typeof v === 'string' && v !== value) onChange(v); }}>
      <SelectTrigger size={size} aria-label={label} title={label} data-test="pick" data-value={value}
        className={cn('max-w-full', quiet && 'border-transparent bg-transparent px-2 text-muted-foreground hover:bg-muted hover:text-foreground dark:bg-transparent dark:hover:bg-muted', className)}>
        {/* One line, cut short with an ellipsis when the place for it is narrow. */}
        <SelectValue placeholder={placeholder} className="block! min-w-0 truncate" />
      </SelectTrigger>
      <SelectContent align="start" alignItemWithTrigger={false} className="max-w-96 min-w-44">
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value} disabled={o.disabled} title={o.note}>
            {o.note ? (
              <span className="flex flex-col items-start gap-0.5 py-0.5 whitespace-normal">
                <span>{o.label}</span>
                <span className="text-xs leading-snug text-muted-foreground">{o.note}</span>
              </span>
            ) : o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
