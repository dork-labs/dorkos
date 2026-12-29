/**
 * The answers the `/api/cloud` hand groups gave first, before any bar, kept
 * first for the account doors the capability mount serves
 * (`http.precheck`, `services/core/cloud/cloud-account-capabilities.ts`):
 *
 * - `hosted-spaces`: while spaces are off, every hosted-space write answers
 *   `spaces_disabled`, as `gateCloudCommunities` did.
 * - `official-space`: the same, except that a read of the official space's server answers
 *   when one is configured, and a `HEAD` never does ({@link officialSpaceRefusal}).
 * - `hub-account-link`: on a hub, whose account link belongs to DorkOS Cloud,
 *   a link write answers `hub_linked_by_cloud`.
 *
 * And the one the chat-from-the-web level answers first (`session-relay`, {@link
 * sessionRelayRefusal}): the `/api` 404, as its group's hand routes do.
 *
 * Each reads only process-wide state, and of the request at most its method, so the mount runs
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
import { officialSpaceRefusal, spacesOffProblem } from '../middleware/spaces-enabled.js';
import { sessionRelayRefusal } from './session-relay-precheck.js';

/** What a hub says to a link write: Cloud manages its account link. */
const HUB_LINKED_BY_CLOUD =
  'DorkOS Cloud manages this DorkOS. It can’t be linked or unlinked here.';

/**
 * The hub's refusal of a link write, or `undefined` on any other server.
 *
 * @returns The `409` problem on a hub.
 */
function hubAccountLinkRefusal(): Problem | undefined {
  return currentServerRole() === 'hub'
    ? problemBody('hub_linked_by_cloud', { detail: HUB_LINKED_BY_CLOUD })
    : undefined;
}

/** The `/api/cloud` prechecks, by name. */
const CLOUD_PRECHECKS = {
  'hosted-spaces': () => (spacesEnabled() ? undefined : spacesOffProblem()),
  'official-space': (method: string) => officialSpaceRefusal(method),
  'hub-account-link': hubAccountLinkRefusal,
} as const satisfies Partial<Record<HttpPrecheck, (method: string) => Problem | undefined>>;

/**
 * The check a declared precheck runs: the one the doors were handed, else the
 * server's own, else none.
 *
 * @param name - The capability's declared precheck.
 * @param ports - What the doors were handed.
 */
export function precheckOf(
  name: HttpPrecheck,
  ports: CapabilityDoorPorts | undefined
): ((method: string) => Problem | undefined) | undefined {
  const own: Partial<Record<HttpPrecheck, (method: string) => Problem | undefined>> = {
    ...CLOUD_PRECHECKS,
    'session-relay': () => sessionRelayRefusal(),
  };
  return ports?.prechecks?.[name] ?? own[name];
}
