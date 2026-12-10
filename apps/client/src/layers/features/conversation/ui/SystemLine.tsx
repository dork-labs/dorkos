/**
 * The lane's informational line: a status the server sent about the turn.
 *
 * Moved out of `LaneContent` (past the line ceiling) when the slot wait gained a
 * way out (DOR-3441). When every agent slot on this computer is taken, the
 * line says so and offers the limits that decide it, in the Control Center:
 * "Agent chats at once" and "Scheduled runs at once". Before, the person read
 * the wait with nothing to press.
 *
 * @module features/conversation/ui/SystemLine
 */
import { Info } from 'lucide-react';
import { SLOT_WAIT_TEXT } from '@dorkos/shared/schemas';
import { useAppStore } from '@/layers/shared/model';
import { type LaneState } from '../model/lane-state';

/** The button on a slot wait, which opens the Control Center at its limits. */
export const SLOT_WAIT_ACTION = 'Change limit';

/**
 * An informational runtime event: a hook that just ran, or a wait for a slot.
 *
 * @internal
 */
export function SystemLine({ state }: { state: Extract<LaneState, { kind: 'turn-system' }> }) {
  const setControlCenterOpen = useAppStore((s) => s.setControlCenterOpen);
  const slotWait = state.message === SLOT_WAIT_TEXT;
  return (
    <span data-testid="lane-system" className="flex min-w-0 items-center gap-2">
      <Info aria-hidden="true" className="text-muted-foreground/60 size-3 shrink-0" />
      <span className="text-muted-foreground/70 truncate">{state.message}</span>
      {slotWait && (
        <button
          type="button"
          onClick={() => setControlCenterOpen(true)}
          className="focus-ring text-muted-foreground hover:text-foreground shrink-0 rounded underline underline-offset-2"
        >
          {SLOT_WAIT_ACTION}
        </button>
      )}
    </span>
  );
}
