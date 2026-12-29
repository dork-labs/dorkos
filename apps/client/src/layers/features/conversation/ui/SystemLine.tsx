/**
 * The lane's informational line: a status the server sent about the turn.
 *
 * Moved out of `LaneContent` (past the line ceiling) when the full computer's
 * wait gained a way out (DOR-3441). When every slot under the agent-chat limit
 * is taken, the server marks the wait `reason: 'machine_full'`, and the line
 * offers that limit: the Control Center opens with "Agent chats at once" in
 * view and focused. The Claude agents limit sends the same words with no
 * reason, so the line offers nothing for it; its row is right below that one.
 *
 * @module features/conversation/ui/SystemLine
 */
import { Info } from 'lucide-react';
import { useAppStore } from '@/layers/shared/model';
import { type LaneState } from '../model/lane-state';

/**
 * An informational runtime event: a hook that just ran, or a wait for a slot.
 *
 * @internal
 */
export function SystemLine({ state }: { state: Extract<LaneState, { kind: 'turn-system' }> }) {
  const openControlCenterAt = useAppStore((s) => s.openControlCenterAt);
  return (
    <span data-testid="lane-system" className="flex min-w-0 items-center gap-2">
      <Info
        aria-hidden="true"
        className="text-muted-foreground/60 size-(--size-icon-xs) shrink-0"
      />
      <span className="text-muted-foreground/70 truncate">{state.message}</span>
      {state.reason === 'machine_full' && (
        <button
          type="button"
          onClick={() => openControlCenterAt('agent-chats')}
          className="focus-ring text-muted-foreground hover:text-foreground shrink-0 rounded underline underline-offset-2"
        >
          Change limit
        </button>
      )}
    </span>
  );
}
