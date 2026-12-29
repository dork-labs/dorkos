/**
 * What a capability behind one of the connector doors' own bars may declare
 * (`ConnectorCallerBar`, DOR-4978), checked as the registry is composed. Called by
 * `../narrow-declarations.ts`, which has already refused another bar's own words.
 *
 * @module services/core/capabilities/declarations/bars/connector-bars
 */
import { CONNECTOR_PROGRAM_DOORS } from '@dorkos/shared/capabilities';

import type { CapabilityDefinition } from '../../capability-definition.js';

/**
 * The `connector-program` bar admits only a program by its own verified key, at the connector doors
 * made for one, so like the `program` bar it takes nothing that would let anyone else in or put a
 * second bar beside it: no person-only audience or hint, no MCP surface, no network mode and no
 * hold of either kind. It names its door from the closed list, and only reads declare it: a write a
 * program may make is a decision of its own.
 *
 * @param capability - The capability being composed, declaring the bar.
 * @param fail - Throws naming what the declaration may not have.
 */
export function assertConnectorProgramBar(
  capability: Pick<CapabilityDefinition, 'tier' | 'network' | 'confirmFirst' | 'surfaces'>,
  fail: (why: string) => never
): void {
  const http = capability.surfaces.http!;
  const has = 'has the connector-program bar, so it';
  if (!CONNECTOR_PROGRAM_DOORS.some((door) => door === http.connectorProgramDoor)) {
    fail(`${has} names its door from the closed list`);
  }
  if (http.method !== 'get' || capability.tier !== 'observe') fail(`${has} is a read`);
  if (http.audience !== undefined) fail(`${has} has no audience`);
  if (http.agentsUse !== undefined) fail(`${has} names no hint`);
  if (capability.surfaces.mcp !== undefined) fail(`${has} has no MCP surface`);
  if (capability.network !== undefined) fail(`${has} has no network mode`);
  if (capability.confirmFirst !== undefined || http.stepUp !== undefined)
    fail(`${has} has no hold`);
}

/**
 * The `connector-requester` bar admits a program by its own verified key and the owner in the app,
 * so it is read as proof of neither: no person-only audience or hint, no MCP surface and no hold,
 * which is a person's yes. It only asks for a change, which the owner still decides, so its one
 * network mode is `handler-rules`: the bar is the hand route's own, network callers included.
 *
 * @param capability - The capability being composed, declaring the bar.
 * @param fail - Throws naming what the declaration may not have.
 */
export function assertConnectorRequesterBar(
  capability: Pick<CapabilityDefinition, 'network' | 'confirmFirst' | 'surfaces'>,
  fail: (why: string) => never
): void {
  const http = capability.surfaces.http!;
  const has = 'has the connector-requester bar, so it';
  if (http.audience !== undefined) fail(`${has} has no audience`);
  if (http.agentsUse !== undefined) fail(`${has} names no hint`);
  if (capability.surfaces.mcp !== undefined) fail(`${has} has no MCP surface`);
  if (capability.network !== undefined && capability.network !== 'handler-rules') {
    fail(`${has} has no network mode but handler-rules`);
  }
  if (capability.confirmFirst !== undefined || http.stepUp !== undefined) {
    fail(`${has} has no hold`);
  }
}
