/**
 * The bars every owner's telemetry door takes: the destination doors
 * (DOR-5000) and "Forget this install" (DOR-5010). Person-only, the owner at
 * this computer, no agent and no program key.
 *
 * @module services/telemetry/sink/telemetry-doors
 */
import type { HttpSurface } from '@dorkos/shared/capabilities';

import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import { DESTINATION_SENTENCES, destinationRefusal } from './destination-refusals.js';

/** What the person bar's refusals say on these doors. */
const PERSON_COPY = {
  code: 'person_only',
  subject: 'where usage data goes',
  agent: 'Agents can’t see or change where usage data goes. The owner sets it in Settings.',
} as const;

/** Why no agent reaches these, for the catalog. */
export const PERSON_ONLY_NOTE =
  'where a person’s usage data goes, and the keys for it; no agent sees it';

/**
 * The person-only door every telemetry capability takes.
 *
 * @param method - The HTTP method.
 * @param path - The route path.
 * @param extra - Anything this door sets beyond the shared bars.
 */
export function telemetryDoor(
  method: HttpSurface['method'],
  path: string,
  extra: Partial<HttpSurface> = {}
): HttpSurface {
  return {
    method,
    path,
    stability: 'preview',
    audience: 'person',
    callerBar: 'person',
    personCopy: PERSON_COPY,
    noStore: true,
    ...extra,
  };
}

/** The person, never a key or an agent. */
function requirePerson(context: CapabilityHandlerContext): void {
  if (context.personBar?.caller !== 'person') {
    throw destinationRefusal('TELEMETRY_DESTINATION_PERSON_ONLY', DESTINATION_SENTENCES.personOnly);
  }
}

/**
 * The owner, at this computer: every telemetry door, the reads included.
 *
 * @param context - The request's handler context.
 */
export function requireTelemetryFrontDoor(context: CapabilityHandlerContext): void {
  requirePerson(context);
  if (context.request?.frontDoorOwner) return;
  throw destinationRefusal(
    'TELEMETRY_DESTINATION_FRONT_DOOR',
    context.request?.frontDoorElsewhere
      ? DESTINATION_SENTENCES.elsewhere
      : DESTINATION_SENTENCES.notTheOwner
  );
}
