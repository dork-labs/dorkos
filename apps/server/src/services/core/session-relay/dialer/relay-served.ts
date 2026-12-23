/**
 * Hand one home request the computer serves from its own stores to that
 * store (`wire-clients/hub-served.ts` routes them): an agent's facts to its
 * copies of its agents (W11), a rules copy to its rules copies (W10). With no
 * such store, the home is answered with the feature it would need.
 *
 * @module services/core/session-relay/dialer/relay-served
 */
import type { RelayComputerFrame } from '@dorkos/shared/session-relay';
import { wireFeatureRefusal } from '@dorkos/shared/wire/features';
import type { ServedRequest } from '../wire-clients/hub-served.js';
import type { RelayDialerDeps } from './relay-dialer-types.js';

/**
 * Serve one request from its store.
 *
 * @param read - The routed request.
 * @param deps - The stores the dialer was given.
 * @param emit - Send a frame back to the home on this connection.
 */
export function serveFromStore(
  read: ServedRequest,
  deps: Pick<RelayDialerDeps, 'agents' | 'rules'>,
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
  const error = wireFeatureRefusal(read.kind === 'agents' ? 'agents.sync' : 'rules.copy');
  emit({ type: 'error', id: read.frame.id, ok: false, error });
}
