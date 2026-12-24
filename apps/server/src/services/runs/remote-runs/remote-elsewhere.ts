/**
 * For a hand-over path that hands a run to this Mac's face at once (a
 * hand-over now, a prepared launch): whether the run belongs to another
 * computer instead, by the one rule every path asks (`remote-target.ts`).
 * Such a run is never handed to this Mac's face: it waits with its reason, or
 * goes to the `start_turn` handler's remote hand-over at once (spec
 * `space-computer-contract` §6.1, §6.4; step W15).
 *
 * @module services/runs/remote-runs/remote-elsewhere
 */
import type { WaitReason } from '@dorkos/shared/turn-port';
import type { RemoteStartDeps } from '../effects/handlers/start-remote.js';
import type { StartTurns } from '../effects/start-turns.js';
import type { TurnRun } from '../run-store.js';
import { remoteTargetOf } from './remote-target.js';

/** Where a run that must not be handed over here went. */
export type ElsewhereAnswer =
  /** It runs here, as before. */
  | { readonly kind: 'here' }
  /** It belongs to another computer and waits for this. */
  | { readonly kind: 'waits'; readonly wait: WaitReason }
  /** It belongs to another computer; the `start_turn` handler sends it now. */
  | { readonly kind: 'sent_on' };

/**
 * Whether a run belongs to another computer, and if so leave it to the
 * remote hand-over.
 *
 * @param remote - The remote hand-over, when one is composed.
 * @param starts - The `start_turn` effects.
 * @param run - The run, `queued`.
 */
export function leaveToRemote(
  remote: RemoteStartDeps | undefined,
  starts: Pick<StartTurns, 'waiting' | 'reopen'>,
  run: TurnRun
): ElsewhereAnswer {
  if (!remote) return { kind: 'here' };
  const target = remoteTargetOf(remote, run.sessionId, run.agentId ?? undefined);
  if (target.kind === 'here') return { kind: 'here' };
  if (target.kind === 'wait') {
    starts.waiting(run.id, target.wait);
    return { kind: 'waits', wait: target.wait };
  }
  starts.reopen(run, 0);
  return { kind: 'sent_on' };
}

/**
 * Whether a start not yet saved belongs to another computer: a prepared
 * launch, which runs only in this Mac's own chat, is refused for such an agent.
 *
 * @param remote - The remote hand-over, when one is composed.
 * @param sessionId - The chat.
 * @param agentId - The agent.
 */
export function belongsElsewhere(
  remote: RemoteStartDeps | undefined,
  sessionId: string,
  agentId: string | undefined
): boolean {
  return remote !== undefined && remoteTargetOf(remote, sessionId, agentId).kind !== 'here';
}
