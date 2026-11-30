/**
 * The deps of the A1 train's bucket t6 domain (DOR-4978), built for
 * {@link module:startup/steps/capabilities}: the claim feed, only where its
 * hand routes were mounted (Relay on and the claim feed's store up).
 *
 * @module startup/steps/capability-wiring/t6-capability-deps
 */
import type { CapabilityDeps } from '../../../services/core/capabilities/capability-definition.js';
import { claimFeedDepsFrom } from '../../../services/relay/claim-feed/claim-feed-capabilities.js';
import type { HonoApiDeps } from '../../../http/hono-api.js';

/**
 * The bucket's deps, from the route deps the hand routes held.
 *
 * @param deps - The route deps startup built.
 */
export function t6CapabilityDeps(
  deps: Pick<HonoApiDeps, 'relay' | 'unclaimedChats'>
): Pick<CapabilityDeps, 'claimFeedDeps'> {
  return claimFeedDepsFrom(deps.relay !== undefined, deps.unclaimedChats);
}
