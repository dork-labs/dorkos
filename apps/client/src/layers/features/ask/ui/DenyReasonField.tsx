/**
 * The optional "why" beside a refusal: one line the agent gets with it.
 *
 * @module features/ask/ui/DenyReasonField
 */
import { Input } from '@/layers/shared/ui';
import { DENY_REASON_MAX_LENGTH } from '@dorkos/shared/schemas';

/** What {@link DenyReasonField} takes. */
interface DenyReasonFieldProps {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  /** Send the refusal with this reason. */
  onSend: () => void;
}

/** The reason field on an approval card. Enter sends the refusal, never the approval. */
export function DenyReasonField({ value, disabled, onChange, onSend }: DenyReasonFieldProps) {
  return (
    <div className="mb-2">
      <Input
        autoFocus
        value={value}
        maxLength={DENY_REASON_MAX_LENGTH}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          // An Enter that picks a word in a Japanese or Chinese keyboard sends nothing, and
          // neither does the held Enter that opened this field.
          if (e.key !== 'Enter' || e.repeat || e.nativeEvent.isComposing) return;
          e.preventDefault();
          onSend();
        }}
        placeholder="Why not? The agent sees this."
        aria-label="Reason for not allowing"
        className="text-xs"
      />
    </div>
  );
}
