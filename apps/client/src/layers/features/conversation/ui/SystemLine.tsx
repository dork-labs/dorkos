/**
 * The lane's informational line: a status the server sent about the turn.
 *
 * Moved out of `LaneContent` (past the line ceiling) when the full computer's
 * wait gained a way out (DOR-3441). The server names the limit that holds the
 * turn as the wait's `reason`, and the line offers that limit's row in the
 * Control Center. A wait with no reason, or one this build does not know,
 * offers nothing: no row would change it.
 *
 * @module features/conversation/ui/SystemLine
 */
import { Info } from 'lucide-react';
import { ChangeLimitButton } from '@/layers/entities/config';
import type { ControlCenterRow } from '@/layers/shared/model';
import { type LaneState } from '../model/lane-state';

/** The limit each wait's reason names. */
const LIMIT_OF_REASON = new Map<string | undefined, ControlCenterRow>([
  ['machine_full', 'agent-chats'],
  ['claude_agents_full', 'claude-agents'],
]);

/**
 * An informational runtime event: a hook that just ran, or a wait for a slot.
 *
 * @internal
 */
export function SystemLine({ state }: { state: Extract<LaneState, { kind: 'turn-system' }> }) {
  const limit = LIMIT_OF_REASON.get(state.reason);
  return (
    <span data-testid="lane-system" className="flex min-w-0 items-center gap-2">
      <Info
        aria-hidden="true"
        className="text-muted-foreground/60 size-(--size-icon-xs) shrink-0"
      />
      <span className="text-muted-foreground/70 truncate">{state.message}</span>
      {limit !== undefined && <ChangeLimitButton row={limit} />}
    </span>
  );
}
