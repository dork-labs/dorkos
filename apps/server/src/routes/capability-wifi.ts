/**
 * The capability mount's one network rule (DOR-2969, ADR 261125-114705
 * decision 3), in one place so the mount and the census that pins every moved
 * route's reach (`http/__tests__/wifi-reach-census.test.ts`) run the same code.
 *
 * A network sign-in reads through capabilities, but acts at the computer: an
 * `act` or `destructive` capability is refused before it runs unless it
 * declares a network mode (`wifi`). Any declared mode lets the call through;
 * what each one then holds the call to is the handler's, read from request
 * facts (`context.request`), never from the mode.
 *
 * @module routes/capability-wifi
 */
import type { CapabilityDefinition } from '../services/core/capabilities/capability-definition.js';

/**
 * Whether the mount refuses this capability to a network caller before it runs.
 *
 * @param capability - The capability's tier and network mode.
 * @returns `true` for an `act` or `destructive` capability with no network mode.
 */
export function mountRefusesWifi(capability: Pick<CapabilityDefinition, 'tier' | 'wifi'>): boolean {
  return capability.tier !== 'observe' && capability.wifi === undefined;
}
