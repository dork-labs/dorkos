import { useEffect, useLayoutEffect, useRef, type ChangeEvent } from 'react';
import { ExternalLink } from 'lucide-react';
import { normalizePairingCode } from '@dorkos/shared/community-wire';
import { Button, Input, Label } from '@/layers/shared/ui';
import { formatPairingCode, type CommunityCodeEntry } from '../model/community-code';

/** Props for {@link CommunityCodeForm}. */
interface CommunityCodeFormProps {
  /** The space's address. */
  address: string;
  /** The approval page, or `null` when this app no longer has its link. */
  approvalHref: string | null;
  entry: CommunityCodeEntry;
}

/** The title and the line under it, for the dialog that holds the code step. */
export function communityCodeHeading(label: string): { title: string; description: string } {
  return {
    title: `Enter the code from ${label}`,
    description: 'It’s on the page where you approved.',
  };
}

/** The one field that takes a space's code, with what the last try came to. */
export function CommunityCodeForm({ address, approvalHref, entry }: CommunityCodeFormProps) {
  const input = useRef<HTMLInputElement>(null);
  /** How many code characters stand before the caret after an edit, so the dash never moves it. */
  const caret = useRef<number | null>(null);
  const fieldId = `${entry.formId}-code`;
  const errorId = `${entry.formId}-error`;

  useEffect(() => input.current?.focus(), []);
  // A refused code stays, selected, so the next keystroke replaces it.
  useEffect(() => {
    if (entry.error) input.current?.select();
  }, [entry.error, entry.tries]);
  useLayoutEffect(() => {
    if (caret.current === null) return;
    const at = formatPairingCode(entry.code.replace('-', '').slice(0, caret.current)).length;
    caret.current = null;
    input.current?.setSelectionRange(at, at);
  });

  function change(event: ChangeEvent<HTMLInputElement>) {
    const { value, selectionStart } = event.target;
    caret.current = normalizePairingCode(value.slice(0, selectionStart ?? value.length)).length;
    entry.change(value);
  }

  return (
    <form
      id={entry.formId}
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        entry.submit();
      }}
    >
      <p className="text-muted-foreground text-xs break-all">{address}</p>
      <div className="space-y-1.5">
        <Label htmlFor={fieldId}>Code</Label>
        <Input
          ref={input}
          id={fieldId}
          className="h-12 font-mono text-xl tracking-widest"
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={entry.error ? true : undefined}
          aria-describedby={entry.error ? errorId : undefined}
          value={entry.code}
          onChange={change}
          // Read-only rather than disabled while it is checked, so focus stays here.
          readOnly={entry.isPending}
        />
        {entry.error && (
          <p key={entry.tries} id={errorId} role="alert" className="text-destructive text-sm">
            {entry.error}
          </p>
        )}
      </div>
      {approvalHref ? (
        // Tall enough to tap on a phone.
        <Button asChild variant="link" className="h-11 p-0 has-[>svg]:px-0 md:h-auto">
          <a href={approvalHref} target="_blank" rel="noopener noreferrer">
            Open the page again
            <ExternalLink className="size-(--size-icon-xs)" aria-hidden />
          </a>
        </Button>
      ) : (
        <p className="text-muted-foreground text-sm">
          Closed the page? Choose Don’t connect, then connect again.
        </p>
      )}
    </form>
  );
}

/** Props for {@link CommunityCodeActions}. */
interface CommunityCodeActionsProps {
  entry: CommunityCodeEntry;
  /** Ending the wait is under way. */
  declining: boolean;
  onDecline: () => void;
}

/** The code step's two buttons, for a dialog's footer. */
export function CommunityCodeActions({ entry, declining, onDecline }: CommunityCodeActionsProps) {
  return (
    <>
      <Button
        type="button"
        variant="secondary"
        disabled={declining || entry.isPending}
        onClick={onDecline}
      >
        Don’t connect
      </Button>
      <Button type="submit" form={entry.formId} disabled={!entry.canSubmit || declining}>
        {entry.isPending ? 'Connecting…' : 'Connect'}
      </Button>
    </>
  );
}
