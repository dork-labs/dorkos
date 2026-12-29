/**
 * The capability mount's one network rule (DOR-2969, ADR 261125-114705
 * decision 3), in one place so the mount and the census that pins every moved
 * route's reach (`http/__tests__/network-reach-census.test.ts`) run the same code.
 *
 * A network sign-in reads through capabilities, but acts at the computer: an
 * `act` or `destructive` capability is refused before it runs unless it
 * declares a network mode (`network`). Any declared mode lets the call through;
 * what each one then holds the call to is the handler's, read from request
 * facts (`context.request`), never from the mode.
 *
 * A mode covers a capability's path and its id alike. The few the network reaches by
 * their path alone are on one list, {@link NETWORK_BY_PATH_ONLY}.
 *
 * @module routes/capability-network
 */
import type { CapabilityDefinition } from '../services/core/capabilities/capability-definition.js';

/**
 * Whether the mount refuses this capability to a network caller before it runs.
 *
 * @param capability - The capability's tier and network mode.
 * @returns `true` for an `act` or `destructive` capability with no network mode.
 */
export function mountRefusesNetwork(
  capability: Pick<CapabilityDefinition, 'tier' | 'network'>
): boolean {
  return capability.tier !== 'observe' && capability.network === undefined;
}

/**
 * The capabilities a network caller reaches by their own path and never by id
 * (`POST /api/capabilities/{id}/invoke`), each with why. Reviewed: a line here needs Security.
 *
 * - `connectors.cancel_held_action`: the Cancel button on a held action works from another
 *   device through the path. By id it is a tool's door, which acts at this computer.
 *
 * @internal Exported for testing.
 */
export const NETWORK_BY_PATH_ONLY: ReadonlySet<string> = new Set(['connectors.cancel_held_action']);

/**
 * Whether one door refuses this capability to a network caller before it runs.
 *
 * @param capability - The capability's id, tier and network mode.
 * @param rest - Whether the call came through the capability's own path, not by id.
 * @returns `true` when the mount refuses it at every door, or when it is by id and on the list.
 */
export function doorRefusesNetwork(
  capability: Pick<CapabilityDefinition, 'id' | 'tier' | 'network'>,
  rest: boolean
): boolean {
  return mountRefusesNetwork(capability) || (!rest && NETWORK_BY_PATH_ONLY.has(capability.id));
}
