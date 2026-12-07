import { useId } from 'react';
import { Plus, X } from 'lucide-react';
import { TELEMETRY_DESTINATION_HEADERS_MAX } from '@dorkos/shared/telemetry-destinations';
import { Button, Input } from '@/layers/shared/ui';
import type { HeaderRow } from '../../lib/telemetry-destination-lines';

interface HeaderRowsProps {
  /** The rows as typed. */
  rows: HeaderRow[];
  /** Called with every row after a change. */
  onChange: (rows: HeaderRow[]) => void;
  /** While the add is in flight. */
  disabled: boolean;
  /** The ids of the lines that describe the headers: the helper, and any problem. */
  describedBy?: string;
}

/** A fresh, empty row with an id React can key on. */
function emptyRow(): HeaderRow {
  return { id: crypto.randomUUID(), name: '', value: '' };
}

/**
 * The headers an OTLP destination sends, as name and value pairs. A value is typed once into a
 * hidden field and never shown again.
 */
export function HeaderRows({ rows, onChange, disabled, describedBy }: HeaderRowsProps) {
  const baseId = useId();
  const set = (id: string, patch: Partial<HeaderRow>) =>
    onChange(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));

  return (
    <div className="space-y-2">
      {rows.length > 0 && (
        <ul className="space-y-2">
          {rows.map((row, index) => {
            const n = index + 1;
            return (
              <li key={row.id} className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                <label htmlFor={`${baseId}-name-${row.id}`} className="sr-only">
                  Header {n} name
                </label>
                <Input
                  id={`${baseId}-name-${row.id}`}
                  value={row.name}
                  placeholder="Authorization"
                  onChange={(event) => set(row.id, { name: event.target.value })}
                  aria-describedby={describedBy}
                  autoCapitalize="off"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={disabled}
                  className="min-w-0 flex-1 basis-40 font-mono"
                />
                <label htmlFor={`${baseId}-value-${row.id}`} className="sr-only">
                  Header {n} value
                </label>
                <Input
                  id={`${baseId}-value-${row.id}`}
                  type="password"
                  value={row.value}
                  onChange={(event) => set(row.id, { value: event.target.value })}
                  aria-describedby={describedBy}
                  autoComplete="new-password"
                  disabled={disabled}
                  className="min-w-0 flex-1 basis-40 font-mono"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="max-sm:size-11"
                  aria-label={`Remove header ${n}`}
                  disabled={disabled}
                  onClick={() => onChange(rows.filter((other) => other.id !== row.id))}
                >
                  <X className="size-(--size-icon-sm)" aria-hidden />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="max-sm:h-11"
        disabled={disabled || rows.length >= TELEMETRY_DESTINATION_HEADERS_MAX}
        onClick={() => onChange([...rows, emptyRow()])}
      >
        <Plus className="size-(--size-icon-sm)" aria-hidden />
        Add header
      </Button>
    </div>
  );
}
