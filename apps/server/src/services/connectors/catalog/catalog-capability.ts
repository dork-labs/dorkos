/**
 * The app catalog the capability mount serves on `GET /api/connectors/catalog`: which apps DorkOS
 * can connect, a page at a time. It names no account, so anyone past the sign-in gate reads it, as
 * the logos beside it (`routes/connector-resources.ts`).
 *
 * Its own path answers `Vary: Origin, x-dorkos-catalog-auth-setup` and `Cache-Control: private,
 * no-store` (`http.answerHeaders`), since the page differs by whether the caller asked for the
 * sign-in setup details, read as the server-made fact `connectorSetupAsked`. It stops when the
 * client goes away (`context.signal`), and answers the connector store's `503` first.
 *
 * @module services/connectors/catalog/catalog-capability
 */
import { z } from 'zod';
import { ConnectorCatalogResourcePageSchema } from '@dorkos/shared/connector-resource-schemas';

import {
  defineCapability,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import { connectionOwnerDepsOf, connectionRefusal } from '../resources/owner-capabilities.js';

/** `connectors.list_catalog`: the apps DorkOS can connect, a page at a time. */
const listCatalogCapability = defineCapability({
  id: 'connectors.list_catalog',
  title: 'List the apps DorkOS can connect',
  description:
    'Returns one bounded account-free page. Hand-picked popular apps are always listed, even ' +
    'before any way to reach apps is set up; live services merge into them by service id. ' +
    'A Telegram or Slack chat is listed apart from signing in to an account there.',
  tier: 'observe',
  area: null,
  areaNote: 'which apps exist; it names no account',
  input: z
    .object({
      q: z.string().max(200).optional().describe('Only apps that match these words.'),
      cursor: z.string().min(1).max(500).optional().describe('Where the last page ended.'),
      limit: z.coerce.number().int().min(1).max(100).optional().describe('How many to return.'),
    })
    .strict(),
  output: ConnectorCatalogResourcePageSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/connectors/catalog',
      stability: 'stable',
      precheck: 'connector-store',
      callerFacts: ['connectorSetupAsked'],
      answerHeaders: {
        vary: ['Origin', 'x-dorkos-catalog-auth-setup'],
        cacheControl: 'private, no-store',
      },
    },
  },
  invoke: async (deps, { q, cursor, limit }, context) => {
    try {
      const asked = context.request?.callerFacts?.connectorSetupAsked;
      // No request behind the call (in-process): nothing says what this caller asked for.
      if (asked === undefined) throw new Error('The catalog is read over HTTP only.');
      return await connectionOwnerDepsOf(deps).query.catalog({
        includeAuthenticationSetup: asked,
        ...(q !== undefined && { query: q }),
        ...(cursor !== undefined && { cursor }),
        ...(limit !== undefined && { limit }),
        signal: context.signal ?? new AbortController().signal,
      });
    } catch (error) {
      return connectionRefusal(deps, 'connectors.list_catalog', error);
    }
  },
});

/** The app catalog, served on `/api/connectors/catalog` by the mount. */
export const connectionCatalogDomain: CapabilityDomain = {
  name: 'connectors',
  assertDeps: connectionOwnerDepsOf,
  capabilities: [listCatalogCapability],
};
