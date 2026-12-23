import { BellOff } from 'lucide-react';
import type { EndedWatch } from '@dorkos/shared/wake-schemas';
import { endedWatchLine } from '@/layers/entities/session';

/**
 * The quiet line a watch leaves in the chat where it ended (spec
 * `one-wake-and-watchers` §8.4): its time limit, a person, its app, or its
 * app's removal. The label and the app's name are plain text.
 *
 * @param props - The ended watch.
 */
export function WakeEndedLine({ watch }: { watch: EndedWatch }) {
  return (
    <div
      data-testid="wake-ended-line"
      className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs"
    >
      <BellOff aria-hidden className="size-(--size-icon-xs) shrink-0" />
      <span className="min-w-0 break-words">{endedWatchLine(watch)}</span>
    </div>
  );
}
