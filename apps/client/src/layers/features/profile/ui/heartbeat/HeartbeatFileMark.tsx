/**
 * The mark a `HEARTBEAT.md` carries: that a marked chat changed it, since when, which chat, and the owner's button to clear it.
 *
 * @module features/profile/ui/heartbeat/HeartbeatFileMark
 */
import type { HeartbeatStatus } from '@dorkos/shared/heartbeat-schemas';
import { Button } from '@/layers/shared/ui';
import { formatRelativeTime, toSession } from '@/layers/shared/lib';
import { useSafeNavigate } from '@/layers/shared/model';
import { useClearHeartbeatMark } from '@/layers/entities/heartbeat';

/** Props for {@link HeartbeatFileMark}. */
export interface HeartbeatFileMarkProps {
  /** The agent's Mesh id. */
  agentId: string;
  /** The mark, as the status reports it. */
  mark: NonNullable<HeartbeatStatus['fileMark']>;
  /** Whether the person just saved the file here, which leaves the mark on. */
  justSaved: boolean;
  /** The moment "5m ago" is read from, passed in so a ticking parent redraws it. */
  now: number;
}

/** The mark, and what to do about it. */
export function HeartbeatFileMark({ agentId, mark, justSaved }: HeartbeatFileMarkProps) {
  const clear = useClearHeartbeatMark(agentId);
  const navigate = useSafeNavigate();
  const { sessionId, since } = mark;
  return (
    <div className="space-y-2" data-slot="heartbeat-file-mark">
      {justSaved && (
        <p role="status" className="text-sm font-medium">
          Saved. This file is still marked.
        </p>
      )}
      <p className="text-sm">
        Someone else’s words may be in this file. Read it before you clear the mark.
      </p>
      {since && (
        <p className="text-muted-foreground text-xs">
          Marked{' '}
          <time dateTime={since} title={new Date(since).toLocaleString()}>
            {formatRelativeTime(since)}
          </time>
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          disabled={clear.isPending}
          onClick={() => clear.mutate(mark.version)}
        >
          Clear the mark
        </Button>
        {sessionId && navigate && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void navigate(toSession({ session: sessionId }))}
          >
            Open the marked chat
          </Button>
        )}
      </div>
      {clear.isError && (
        <p role="alert" className="text-destructive text-sm">
          Couldn’t clear it. Read the file again, then retry.
        </p>
      )}
    </div>
  );
}
