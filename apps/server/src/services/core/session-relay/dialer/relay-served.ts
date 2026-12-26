/**
 * Hand one home request the computer serves from its own stores to that
 * store (`wire-clients/hub-served.ts` routes them): an agent's facts to its
 * copies of its agents (W11), a rules copy to its rules copies (W10), a turn's
 * whole start to what takes it (W15). With no such store, the home is answered
 * with the feature it would need.
 *
 * @module services/core/session-relay/dialer/relay-served
 */
import type { RelayComputerFrame } from '@dorkos/shared/session-relay';
import { wireFeatureRefusal, type AgentComputerFeature } from '@dorkos/shared/wire/features';
import type { ServedRequest } from '../wire-clients/hub-served.js';
import type { RelayDialerDeps } from './relay-dialer-types.js';

/** The feature a request names when no store here takes it. */
const NEEDED = {
  agents: 'agents.sync',
  rules: 'rules.copy',
  turn: 'turn.start.run',
} as const satisfies Record<ServedRequest['kind'], AgentComputerFeature>;

/** The feature a turn request names: a start's, each W16 operation's own, or W19's. */
function neededFor(read: ServedRequest): AgentComputerFeature {
  if (read.kind !== 'turn' || read.frame.request.op === 'turn.start') return NEEDED[read.kind];
  const op = read.frame.request.op;
  return op === 'agent.resume' ? 'agent.pause' : op;
}

/**
 * Serve one request from its store.
 *
 * @param read - The routed request.
 * @param deps - The stores the dialer was given.
 * @param emit - Send a frame back to the home on this connection.
 */
export function serveFromStore(
  read: ServedRequest,
  deps: Pick<RelayDialerDeps, 'agents' | 'rules' | 'turns'>,
  emit: (frame: RelayComputerFrame) => void
): void {
  if (read.kind === 'agents' && deps.agents) {
    deps.agents.handle(read.frame, emit, read.launch);
    return;
  }
  if (read.kind === 'rules' && deps.rules) {
    deps.rules.handle(read.frame, emit);
    return;
  }
  if (read.kind === 'turn' && deps.turns) {
    deps.turns.handle(read.frame, emit);
    return;
  }
  const error = wireFeatureRefusal(neededFor(read));
  emit({ type: 'error', id: read.frame.id, ok: false, error });
}
