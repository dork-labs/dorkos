/**
 * Whether the turn one wake asked for is still live (ADR `261214-165920`): its
 * wake has not made its run yet, or a run of that run's chain has not ended. A
 * chain counts whole, so a turn a restart continued stays live in its
 * continuation, and a person's own turn in their Direct chat counts by its run,
 * not by whether the chat is streaming.
 *
 * @module services/runs/effects/wake-turn-live
 */
import { wakeStartKey, type WakeSourceKind } from '@dorkos/shared/turn-port';
import type { RunStore } from '../run-store.js';
import { RUN_ENDS } from '../run-turn-stream.js';
import type { EffectStore } from './effect-store.js';

/** The wake states in which its run is still to be made. */
const WAKE_OPEN = new Set(['pending', 'leased']);

/**
 * Whether one wake's turn is live.
 *
 * Two endings still owe the turn: a restart ended the chain's last run and recovery decided to
 * continue it but has not made the continuation yet; and a run a live turn took in (`superseded`
 * by a join), whose words now run in that turn, so it is live while its chat has an open run.
 *
 * @param record - The run record's runs and outbox.
 * @param record.store - The runs.
 * @param record.effects - The outbox the wake was saved in.
 * @param sourceKind - The wake's source kind.
 * @param eventId - The event id the source minted for it.
 * @returns False for a wake never saved, one that ended with no run, or a chain that ended.
 */
export function wakeTurnLive(
  record: {
    store: Pick<RunStore, 'findByStartKey' | 'runsInChain' | 'shownRunsOf'>;
    effects: Pick<EffectStore, 'byKey' | 'hasOpen'>;
  },
  sourceKind: WakeSourceKind,
  eventId: string
): boolean {
  const key = wakeStartKey(sourceKind, eventId);
  const wake = record.effects.byKey(key);
  if (!wake) return false;
  if (WAKE_OPEN.has(wake.state)) return true;
  const first = record.store.findByStartKey(key);
  if (!first) return false;
  const chain = record.store.runsInChain(first.chainId);
  if (chain.some((run) => !RUN_ENDS.has(run.status))) return true;
  const last = chain.reduce((a, b) => (b.attempt > a.attempt ? b : a));
  if (last.endingDetail.restart === 'continued') {
    return record.effects.hasOpen('continue_after_restart', last.sessionId);
  }
  if (last.status === 'superseded') return record.store.shownRunsOf(last.sessionId).open.length > 0;
  return false;
}
