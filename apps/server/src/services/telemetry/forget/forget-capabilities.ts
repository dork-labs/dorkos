/**
 * "Forget this install", as the owner's doors on `/api/telemetry-forget` (DOR-5010).
 *
 * | Capability                 | Path                        |
 * | -------------------------- | --------------------------- |
 * | `telemetry.forget_status`  | `GET /api/telemetry-forget`  |
 * | `telemetry.forget_install` | `POST /api/telemetry-forget` |
 *
 * They ride the destination doors' domain and bars (`sink/telemetry-doors.ts`):
 * person-only, the owner at this computer, no MCP surface. No agent forgets an
 * install for the person.
 *
 * @module services/telemetry/forget/forget-capabilities
 */
import { z } from 'zod';
import {
  TelemetryForgetResultSchema,
  TelemetryForgetStatusSchema,
} from '@dorkos/shared/telemetry-forget';

import {
  defineCapability,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import {
  PERSON_ONLY_NOTE,
  requireTelemetryFrontDoor,
  telemetryDoor,
} from '../sink/telemetry-doors.js';
import { forgetInstall, forgetInstallStatus, type ForgetInstallDeps } from './forget-install.js';

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** Where the usage-data id lives and how to read the link, for "Forget this install". */
    telemetryForgetDeps?: Omit<ForgetInstallDeps, 'audit'>;
  }
}

/** What the person bar's refusals say on these doors. */
const FORGET_PERSON_COPY = {
  code: 'person_only',
  subject: 'forgetting this install',
  agent: 'Agents can’t forget this install. The owner does it in Settings › Privacy & data.',
} as const;

/** The deps with the request's audit, or a wiring bug. */
function forgetDepsOf(deps: CapabilityDeps, audit: ForgetInstallDeps['audit']): ForgetInstallDeps {
  if (!deps.telemetryForgetDeps) {
    throw new Error('Telemetry forget capability invoked without its deps.');
  }
  return { ...deps.telemetryForgetDeps, audit };
}

/**
 * The two forget capabilities.
 *
 * @param auditOf - The request-scoped audit the destination doors record with.
 */
export function forgetCapabilities(auditOf: (deps: CapabilityDeps) => ForgetInstallDeps['audit']) {
  const status = defineCapability({
    id: 'telemetry.forget_status',
    title: 'See whether this install can be forgotten',
    description:
      'Whether "Forget this install" is offered, how this computer stands with a DorkOS account, ' +
      'and when this install was last forgotten. Only the owner, at this computer.',
    tier: 'observe',
    area: null,
    areaNote: PERSON_ONLY_NOTE,
    input: z.object({}),
    output: TelemetryForgetStatusSchema,
    surfaces: {
      http: telemetryDoor('get', '/api/telemetry-forget', { personCopy: FORGET_PERSON_COPY }),
    },
    invoke: async (deps, _input, context) => {
      requireTelemetryFrontDoor(context);
      return forgetInstallStatus(forgetDepsOf(deps, auditOf(deps)));
    },
  });

  const forget = defineCapability({
    id: 'telemetry.forget_install',
    title: 'Forget this install',
    description:
      'Give this install a new anonymous usage-data id, and ask dorkos.ai to delete what was ' +
      'sent under the old one. On a computer linked to a DorkOS account, ask for its usage ' +
      'events to be removed from the account instead. The id changes only when the request is confirmed. Only ' +
      'the owner, at this computer.',
    tier: 'act',
    area: null,
    areaNote: PERSON_ONLY_NOTE,
    input: z.object({}),
    output: TelemetryForgetResultSchema,
    surfaces: {
      http: telemetryDoor('post', '/api/telemetry-forget', { personCopy: FORGET_PERSON_COPY }),
    },
    invoke: async (deps, _input, context) => {
      requireTelemetryFrontDoor(context);
      return forgetInstall(forgetDepsOf(deps, auditOf(deps)));
    },
  });

  return [status, forget] as const;
}
