/**
 * The answers the `/api/cloud` hand groups gave first, before any bar, kept
 * first for the account doors the capability mount serves
 * (`http.precheck`, `services/core/cloud/cloud-account-capabilities.ts`):
 *
 * - `hosted-spaces`: while spaces are off, every hosted-space write answers
 *   `spaces_disabled`, as `gateCloudCommunities` did.
 * - `hub-account-link`: on a hub, whose account link belongs to DorkOS Cloud,
 *   a link write answers `hub_linked_by_cloud`.
 *
 * Each reads only process-wide state, never the request, so the mount runs
 * them with no wiring ({@link precheckOf}): every composition of the app keeps
 * today's first answer. Boot wires only the connector store's check.
 *
 * @module routes/cloud-account-prechecks
 */
import { problemBody } from '@dorkos/http-kit';
import type { HttpPrecheck } from '@dorkos/shared/capabilities';
import type { CapabilityDoorPorts } from './capability-dispatch.js';
import type { Problem } from '@dorkos/shared/problem';

import { currentServerRole } from '../lib/server-role.js';
import { spacesEnabled } from '../services/communities/spaces-config.js';
import { SPACES_DISABLED_CODE, SPACES_DISABLED_DETAIL } from '../middleware/spaces-enabled.js';

/** What a hub says to a link write: Cloud manages its account link. */
export const HUB_LINKED_BY_CLOUD =
  'DorkOS Cloud manages this DorkOS. It can’t be linked or unlinked here.';

/**
 * The hub's refusal of a link write, or `undefined` on any other server.
 *
 * @returns The `409` problem on a hub.
 */
export function hubAccountLinkRefusal(): Problem | undefined {
  return currentServerRole() === 'hub'
    ? problemBody('hub_linked_by_cloud', { detail: HUB_LINKED_BY_CLOUD })
    : undefined;
}

/** The two `/api/cloud` prechecks, by name. */
export const CLOUD_PRECHECKS = {
  'hosted-spaces': () =>
    spacesEnabled()
      ? undefined
      : problemBody(SPACES_DISABLED_CODE, { detail: SPACES_DISABLED_DETAIL }),
  'hub-account-link': hubAccountLinkRefusal,
} as const satisfies Partial<Record<HttpPrecheck, () => Problem | undefined>>;

/**
 * The check a declared precheck runs: the one the doors were handed, else the
 * server's own (`CLOUD_PRECHECKS`), else none.
 *
 * @param name - The capability's declared precheck.
 * @param ports - What the doors were handed.
 */
export function precheckOf(
  name: HttpPrecheck,
  ports: CapabilityDoorPorts | undefined
): (() => Problem | undefined) | undefined {
  const own: Partial<Record<HttpPrecheck, () => Problem | undefined>> = CLOUD_PRECHECKS;
  return ports?.prechecks?.[name] ?? own[name];
}
