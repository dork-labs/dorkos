import { Button } from '@dork-labs/ui';
import { useEffect, useRef, useState } from 'react';
import { Copy } from 'lucide-react';

/** How long "Copied." stays: long enough to read, gone before the next ID is copied. */
const COPIED_MS = 2000;

/**
 * A flagged message's ID with a copy button. The server admin takes a message down by its ID, so
 * this gives it without anyone opening the message. A refused clipboard selects the ID, so the
 * person can copy it by hand, and says so until they try again.
 */
export function MessageId({ entryId }: { entryId: string }) {
  const text = useRef<HTMLElement>(null);
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (copy !== 'copied') return;
    const timer = setTimeout(() => setCopy('idle'), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copy]);
  async function copyId() {
    try {
      await navigator.clipboard.writeText(entryId);
      setCopy('copied');
    } catch {
      setCopy('failed');
      if (text.current) window.getSelection()?.selectAllChildren(text.current);
    }
  }
  return (
    <div className="small muted mb-1">
      {/* The note sits beside the button, so the moderation buttons below never move on a copy. */}
      <div className="flex items-center gap-x-2">
        <span>Message ID</span>
        <Button
          variant="ghost"
          size="sm"
          type="button"
          aria-label="Copy message ID"
          onClick={() => void copyId()}
        >
          <Copy size={14} aria-hidden="true" /> Copy
        </Button>
        <span aria-live="polite">{copy === 'copied' ? 'Copied.' : ''}</span>
      </div>
      <code ref={text} className="block font-mono break-all select-all">
        {entryId}
      </code>
      <div aria-live="polite">
        {copy === 'failed' ? 'This browser blocked copying. Copy the selected ID by hand.' : ''}
      </div>
    </div>
  );
}
