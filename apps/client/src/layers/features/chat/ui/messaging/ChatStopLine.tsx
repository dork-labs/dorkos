/**
 * "Stopped by <agent> · <chat>: <reason>" — the line a chat shows where another
 * chat's agent stopped it (spec `spin-off-chats` §6). Agents can do what
 * people can, so a stop is allowed; it is never silent. The same place draws
 * a person's "Stop all background work", and the line DorkOS leaves when it
 * ends a chat's background work itself (DOR-3844).
 *
 * @module features/chat/ui/messaging/ChatStopLine
 */
import { useNavigate } from '@tanstack/react-router';
import { CircleStop } from 'lucide-react';
import type { ChatStopNotice } from '@dorkos/shared/chat-messages';
import { toSession } from '@/layers/shared/lib';
import { backgroundStopWords } from './background-stop-words';

/**
 * One stop, as a quiet system line.
 *
 * @param props - The stop.
 */
export function ChatStopLine({ notice }: { notice: ChatStopNotice }) {
  const navigate = useNavigate();
  // One icon for both lines, so they cannot drift apart.
  const icon = <CircleStop aria-hidden className="size-3.5 shrink-0" />;
  // Background work a person or DorkOS stopped (DOR-3844): never "stopped" when some may still run.
  if (notice.background || !notice.by) {
    const words = backgroundStopWords(notice);
    return (
      <div
        data-testid="chat-stop-line"
        className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs"
      >
        {icon}
        <span>{words.line}</span>
        {words.mayRemain && <span>{words.mayRemain}</span>}
      </div>
    );
  }
  const by = notice.by;
  return (
    <div
      data-testid="chat-stop-line"
      className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs"
    >
      {icon}
      <span>
        Stopped by <span className="text-foreground/80 font-medium">{by.agentName}</span>
        {' · '}
        <button
          type="button"
          onClick={() => void navigate(toSession({ session: by.chatId }))}
          className="focus-ring hover:text-foreground underline-offset-4 hover:underline"
        >
          {by.chatTitle ?? 'another chat'}
        </button>
        {notice.reason ? `: ${notice.reason}` : ''}
      </span>
    </div>
  );
}
