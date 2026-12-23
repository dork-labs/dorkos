import { useState } from 'react';
import { BellRing, ChevronDown } from 'lucide-react';
import { useMutation } from '@tanstack/react-query';
import {
  STOP_WAITING,
  useChatWakes,
  waitingWakesLine,
  watchingLine,
  watchRowDetail,
} from '@/layers/entities/session';
import { useTransport } from '@/layers/shared/model';
import { cn } from '@/layers/shared/lib';
import { Button, Notice } from '@/layers/shared/ui';

/** Said on a row whose stop did not go through. */
const STOP_FAILED = 'Couldn’t stop it. Try again.';

/**
 * The line above the composer while the chat waits on something (spec
 * `one-wake-and-watchers` §8.2): what it waits on and until when, and how many
 * wakes have no turn yet. Tapping it opens a short list with **Stop waiting**
 * on each row. Nothing shows when the chat waits on nothing.
 *
 * Labels and app names are a mini app's words, so they are plain text only.
 */
export function SessionWakesLine({ sessionId }: { sessionId: string }) {
  const { watching, waiting } = useChatWakes(sessionId);
  const [open, setOpen] = useState(false);
  const watchLine = watchingLine(watching);
  const waitLine = waitingWakesLine(
    waiting.length,
    waiting.find((wake) => wake.waitReason !== null)?.waitReason
  );
  if (!watchLine && !waitLine) return null;
  const canOpen = watching.length > 0;
  return (
    <Notice role="status" aria-live="polite" className="mb-2" data-testid="session-wakes-line">
      <div className="flex items-start gap-2">
        {/* mt-0.5 centres the 16px icon on the first 20px line, at any width. */}
        <BellRing
          aria-hidden
          className="text-muted-foreground mt-0.5 size-(--size-icon-sm) shrink-0"
        />
        <p className="min-w-0 flex-1 break-words">
          {[watchLine, waitLine].filter(Boolean).join(' · ')}
        </p>
        {canOpen && (
          <Button
            variant="ghost"
            size="icon-sm"
            className="shrink-0"
            aria-expanded={open}
            aria-label={open ? 'Hide what this chat waits on' : 'Show what this chat waits on'}
            onClick={() => setOpen((was) => !was)}
          >
            <ChevronDown
              aria-hidden
              className={cn('size-(--size-icon-sm) transition-transform', open && 'rotate-180')}
            />
          </Button>
        )}
      </div>
      {open && canOpen && (
        <ul className="mt-2 flex flex-col gap-2 md:gap-1" data-testid="session-wakes-list">
          {watching.map((watch) => (
            <WatchRow
              key={watch.id}
              id={watch.id}
              label={watch.label}
              detail={watchRowDetail(watch)}
            />
          ))}
        </ul>
      )}
    </Notice>
  );
}

/** One watch in the list, with its **Stop waiting** button. */
function WatchRow({ id, label, detail }: { id: string; label: string; detail: string }) {
  const transport = useTransport();
  const stop = useMutation({ mutationFn: () => transport.stopWaiting(id) });
  return (
    <li className="flex items-center gap-2" data-testid="session-wakes-row">
      <div className="min-w-0 flex-1">
        <p className="truncate">{label}</p>
        <p className="text-muted-foreground truncate text-xs">
          {stop.isError ? STOP_FAILED : detail}
        </p>
      </div>
      <Button
        variant="ghost"
        size="sm"
        className="shrink-0"
        disabled={stop.isPending || stop.isSuccess}
        onClick={() => stop.mutate()}
      >
        {STOP_WAITING}
      </Button>
    </li>
  );
}
