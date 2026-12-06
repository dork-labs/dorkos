/**
 * From the network, the owner may lower a connection's power, never raise it
 * (DOR-4977, Security t2d 12-04).
 *
 * The network list passes a few connection writes on to their route
 * (`NETWORK_OWNER_LOWERING_ROUTES` in `services/core/auth/sessions/network-level.ts`):
 * pause, leave an agent out, stop sharing with every agent, take back an
 * agent's yes, remove an event subscription, turn writes back off. The list
 * can't see who is asking, so each route asks here. From the network a write
 * goes on only when both hold:
 *
 * - it proves the owner in person (`personProof`): their own sign-in cookie,
 *   from the app's own page, on a device they let run agents. A device they
 *   did not let run agents gets nothing new, and neither does a copied cookie
 *   of its sign-in, since the hold belongs to the sign-in;
 * - it does not raise. The route works out `raises` itself, from the parsed
 *   body and what is stored, never from a flag the client sends. When it
 *   can't tell, that counts as a raise.
 *
 * A request from anywhere else is not this guard's business: it returns
 * `undefined` and the route's other bars decide. The capability mount runs it
 * for a `lowers-power` capability behind the account-decision bar
 * (`capability-dispatch.ts`); the moved pause keeps the same rule in its
 * handler, from `context.request` (`owner-account-capabilities.ts`).
 *
 * @module routes/network-owner-lowers
 */
import { personProof } from '../services/todos/caller.js';
import { isFromNetwork, NOT_FROM_NETWORK } from '../services/core/auth/sessions/network-level.js';
import { NETWORK_RAISE_REFUSAL } from '../services/core/auth/sessions/network-raise-guard.js';
import { NOT_FROM_THIS_DEVICE } from '../services/connectors/resources/owner-refusals.js';

/** A refusal from the network, in the shape the routes send. */
export interface NetworkOwnerLowersRefusal {
  /** The sentence the person reads. */
  readonly error: string;
  /** Always {@link NOT_FROM_NETWORK}. */
  readonly code: typeof NOT_FROM_NETWORK;
}

/**
 * Refuse a network write unless the owner's own sign-in makes it and it does
 * not raise.
 *
 * @param facts - The request's facts, carrying the session gate's verified user.
 * @param raises - Whether the write raises power, worked out by the route from
 *   the parsed body and stored state; `undefined` when it can't be told.
 * @returns The refusal, or `undefined` when the write may go on.
 */
export function refuseNetworkUnlessOwnerLowers(
  facts: Parameters<typeof personProof>[0],
  raises: boolean | undefined
): NetworkOwnerLowersRefusal | undefined {
  if (!isFromNetwork(facts)) return undefined;
  if (raises !== false) return { error: NETWORK_RAISE_REFUSAL, code: NOT_FROM_NETWORK };
  if (!personProof(facts)) return { error: NOT_FROM_THIS_DEVICE.detail, code: NOT_FROM_NETWORK };
  return undefined;
}
