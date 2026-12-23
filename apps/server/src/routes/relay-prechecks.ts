/**
 * The Relay doors' prechecks (`http.precheck: 'relay'` and `'relay-connections'`,
 * DOR-4978): while Relay is off, or did not start, a Relay path the capability
 * mount serves answers the bare `/api` 404 first, on its REST path and on
 * `/invoke`, exactly as the path answered when its hand routes were simply not
 * mounted. The connection doors also need the chat-connection manager, as their
 * hand routes did.
 *
 * Read from the same fact `http/hono-api.ts` mounts `/api/relay` on (`deps.relay`,
 * handed over only when Relay is enabled and started), on every request.
 *
 * @module routes/relay-prechecks
 */
import { problemBody } from '@dorkos/http-kit';
import type { Problem } from '@dorkos/shared/problem';

import { API_NOT_FOUND_DETAIL } from '../http/problems/api-not-found.js';
import type { CapabilityDoorPorts } from './capability-dispatch.js';

/** The `/api` 404, as a path no route serves answers it (`http/unclaimed.ts`). */
function apiNotFound(): Problem {
  return problemBody('not_found', { detail: API_NOT_FOUND_DETAIL });
}

/** The fact the prechecks read: the Relay route deps, when Relay's routes are mounted. */
export interface RelayMountFact {
  /** Present only when Relay is enabled and started; with a manager when one started. */
  readonly relay?: { readonly adapterManager?: unknown };
}

/**
 * The doors' ports with the two Relay prechecks added beside whatever they held.
 *
 * @param ports - The ports boot handed over, if any.
 * @param fact - The app's route deps, read on every request.
 * @returns The ports the mount and `/invoke` run.
 */
export function withRelayPrechecks(
  ports: CapabilityDoorPorts | undefined,
  fact: RelayMountFact
): CapabilityDoorPorts {
  return {
    ...ports,
    prechecks: {
      ...ports?.prechecks,
      relay: () => (fact.relay ? undefined : apiNotFound()),
      'relay-connections': () => (fact.relay?.adapterManager ? undefined : apiNotFound()),
    },
  };
}
