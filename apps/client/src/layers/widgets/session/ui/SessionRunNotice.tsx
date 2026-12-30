import { Clock, RotateCcw, Unplug } from 'lucide-react';
import type { RunNotice } from '@dorkos/shared/run-schemas';
import { useSessionRunNotice, useSessionRunNoticeComputer } from '@/layers/entities/session';
import { Notice } from '@/layers/shared/ui';

/**
 * The lines that name the other computer the run ran on (`space-computer-contract`
 * §5.2), by the home's own name for it, or "the other computer" when it keeps none.
 */
const COMPUTER_LINES = {
  lost_contact_unknown: (name?: string) =>
    `Lost touch with ${name ?? 'the other computer'} during this reply. How it ended is unknown.`,
  computer_restarted: (name?: string) =>
    `${name ?? 'The other computer'} restarted during this reply, so it stopped. Send a message to continue.`,
  waiting_on_computer: (name?: string) => `Waiting to hear from ${name ?? 'the other computer'}.`,
} satisfies Partial<Record<RunNotice, (name?: string) => string>>;

/** What each other run line says (spec `turns-survive-restarts` §7.4). */
const RUN_NOTICE_LINES: Record<Exclude<RunNotice, keyof typeof COMPUTER_LINES>, string> = {
  restart_stopped: 'DorkOS restarted during this reply, so it stopped. Send a message to continue.',
  restart_continued: 'DorkOS restarted during this reply. The agent is picking it back up.',
  restart_waited_on_you: 'DorkOS restarted while this waited on you. Send a message to continue.',
  restart_chain_cap:
    'DorkOS restarted during this reply again. It stopped; send a message to retry.',
  extension_stop_pending: 'Stop requested. Waiting for the computer to confirm.',
  waited_too_long: 'This message waited too long and was not sent.',
};

/**
 * The chat's run notice, read from the run record so every window sees it.
 * A Stop remains pending until the computer confirms it.
 */
export function SessionRunNotice({ sessionId }: { sessionId: string | null }) {
  const notice = useSessionRunNotice(sessionId ?? '');
  const computer = useSessionRunNoticeComputer(sessionId ?? '');
  if (!sessionId || notice === null) return null;
  const line =
    notice in COMPUTER_LINES
      ? COMPUTER_LINES[notice as keyof typeof COMPUTER_LINES](computer)
      : RUN_NOTICE_LINES[notice as keyof typeof RUN_NOTICE_LINES];
  const Icon =
    notice === 'extension_stop_pending' ||
    notice === 'waiting_on_computer' ||
    notice === 'waited_too_long'
      ? Clock
      : notice === 'lost_contact_unknown'
        ? Unplug
        : RotateCcw;
  return (
    <div className="mx-4 mb-2">
      <Notice role="status" aria-live="polite" className="flex items-start gap-2">
        {/* mt-0.5 centres the 16px icon on the first 20px line, at any width. */}
        <Icon aria-hidden className="text-muted-foreground mt-0.5 size-4 shrink-0" />
        <p>{line}</p>
      </Notice>
    </div>
  );
}
