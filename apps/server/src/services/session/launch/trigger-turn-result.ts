/**
 * What one `triggerTurn` attempt answers, kept beside it so the turn's
 * own file stays about launching the turn.
 *
 * @module services/session/launch/trigger-turn-result
 */
import type { QueuedWaitingOn } from '@dorkos/shared/types';

/** Outcome of a `triggerTurn` attempt. */
export interface TriggerTurnResult {
  /** True when the lock was acquired and the turn started. */
  accepted: boolean;
  /** The canonical session id to return in the 202 body (when accepted). */
  canonicalId?: string;
  /** Its run was asked to stop before the runtime was called: nothing ran (DOR-5562). */
  stopped?: true;
  /** The host stopped before protected claim; leave durable work for another boot. */
  suspended?: true;
  /** A durable protected-source budget wait; no runtime effect has been claimed. */
  deferred?: { reason: string; nextEligibleAt: string };
  /**
   * Starting the turn would have ended the agent's background work, so no turn
   * was started and the lock is free again (DOR-2065). The message stays
   * queued, showing this.
   */
  held?: QueuedWaitingOn;
}
