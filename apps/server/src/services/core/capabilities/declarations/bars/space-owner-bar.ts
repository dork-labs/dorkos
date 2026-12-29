/**
 * What a capability about the owner's spaces may declare (DOR-4978, `routes/space-owner-bar.ts`):
 * the `space-owner` bar and a spaces gate go together, so one added later can't answer while the
 * spaces experiment is off.
 *
 * @module services/core/capabilities/declarations/bars/space-owner-bar
 */
import { SPACE_GATES, SPACE_OWNER_CHECKS } from '@dorkos/shared/capabilities';
import type { CapabilityDefinition } from '../../capability-definition.js';

/**
 * Refuse a `space-owner` bar without a gate from the closed list, or a gate or an extra check
 * without the bar.
 *
 * @param capability - The capability being composed.
 * @param fail - Throws naming what the declaration may not have.
 */
export function assertSpaceOwnerBar(
  capability: Pick<CapabilityDefinition, 'surfaces'>,
  fail: (why: string) => never
): void {
  const http = capability.surfaces.http;
  const barred = http?.callerBar === 'space-owner';
  if (http?.spaceGate !== undefined && !barred) {
    fail('has a spaces gate but not the space-owner bar');
  }
  if (http?.spaceOwnerCheck !== undefined && !barred) {
    fail('names a space-owner check but not the space-owner bar');
  }
  if (!barred) return;
  if (!SPACE_GATES.some((gate) => gate === http.spaceGate)) {
    fail('has the space-owner bar, so it names its spaces gate from the closed list');
  }
  const extra = http.spaceOwnerCheck;
  if (extra !== undefined && !SPACE_OWNER_CHECKS.some((check) => check === extra)) {
    fail('has the space-owner bar, so its extra check is from the closed list');
  }
}
