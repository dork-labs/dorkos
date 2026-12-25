/**
 * Whether a run bound for another computer may be sent now, or what it waits
 * for (spec `space-computer-contract` §5.1, §6.4; step W15). Each wait applies
 * only to a run still `queued` and never sent, and is a wait, never a
 * refusal: nothing is cancelled because a computer cannot take a turn yet.
 *
 * @module services/runs/remote-runs/remote-admission
 */
import type { WaitReason } from '@dorkos/shared/turn-port';
import { REMOTE_COMPUTER_MIN_FEATURES } from '@dorkos/shared/wire/features';

/** What the home knows of a computer now. */
export interface RemoteComputerState {
  /** Whether its presence lease holds. */
  readonly present: boolean;
  /** The features both sides agreed on its live connection. */
  readonly agreed: readonly string[];
  /** The boot its latest applied status came from, or `null` before any. */
  readonly bootId: string | null;
  /** Whether its latest status says its outbox is full. */
  readonly outboxFull: boolean;
  /**
   * Whether it left a pause unacknowledged past its copy's end and has not
   * answered one since (§5.6, W19): its runs wait `computer_not_ready`.
   */
  readonly unhealthy?: boolean;
}

/**
 * The wait a run bound for this computer has now, or `null` when it may be sent.
 *
 * @param state - The computer as the home knows it.
 */
export function remoteComputerWait(state: RemoteComputerState): WaitReason | null {
  if (!state.present || state.bootId === null) return 'computer_away';
  if (REMOTE_COMPUTER_MIN_FEATURES.some((feature) => !state.agreed.includes(feature))) {
    return 'computer_not_ready';
  }
  if (state.unhealthy) return 'computer_not_ready';
  return state.outboxFull ? 'computer_busy' : null;
}
