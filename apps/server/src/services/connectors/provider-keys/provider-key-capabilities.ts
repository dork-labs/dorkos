/**
 * How DorkOS reaches apps, as the capability the mount serves on
 * `GET /api/connectors/providers` (connector-completion spec, DOR-4978): every
 * provider's setup status, and every way set up to reach apps. Saving and
 * removing a key stay hand routes (`routes/connector-providers.ts`).
 *
 * It answers the connector store's `503` first (`http.precheck:
 * 'connector-store'`), as the providers group's migration gate did, and is open
 * to every caller the session gate let in, as the hand route was: the statuses
 * carry no secret and no credential reference. No MCP surface.
 *
 * @module services/connectors/provider-keys/provider-key-capabilities
 */
import { z } from 'zod';
import { ConnectorProvidersResourceSchema } from '@dorkos/shared/connector-resource-schemas';

import {
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import type { ConnectorProviderBootstrapper } from '../bootstrap.js';
import { orUnknownFailure } from '../unknown-failure.js';

/** What the statuses read: the bootstrapper the providers group holds. */
interface ProviderKeyDeps {
  /** The provider lifecycle owner, which reports each provider's status. */
  readonly bootstrapper: Pick<ConnectorProviderBootstrapper, 'listStatuses' | 'appConnections'>;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The provider statuses on `/api/connectors/providers` (DOR-4978). */
    providerKeyDeps?: ProviderKeyDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
function providerKeyDepsOf(deps: CapabilityDeps): ProviderKeyDeps {
  if (!deps.providerKeyDeps) throw new Error('Provider statuses are unavailable.');
  return deps.providerKeyDeps;
}

/** `connectors.list_providers`: every provider's setup status and the ways to reach apps. */
const listProvidersCapability = defineCapability({
  id: 'connectors.list_providers',
  title: 'See how DorkOS reaches apps',
  description:
    'Each way DorkOS can reach apps: whether its key is saved and it registered, how it holds sign-ins, ' +
    'and the error when a saved key was refused. `appConnections` lists every way set up to ' +
    'reach apps and names the one new apps use. Never carries a secret.',
  tier: 'observe',
  area: null,
  areaNote: 'how this computer reaches apps; the statuses carry no secret',
  input: z.object({}),
  output: ConnectorProvidersResourceSchema,
  surfaces: {
    http: { method: 'get', path: '/api/connectors/providers', precheck: 'connector-store' },
  },
  invoke: async (deps) => {
    const { bootstrapper } = providerKeyDepsOf(deps);
    return orUnknownFailure('connectors.list_providers', async () => {
      const [providers, appConnections] = await Promise.all([
        bootstrapper.listStatuses(),
        bootstrapper.appConnections(),
      ]);
      return { providers, appConnections };
    });
  },
});

/** The provider statuses, served on `/api/connectors/providers` by the mount. */
export const providerKeyDomain: CapabilityDomain = {
  name: 'connectors',
  assertDeps: providerKeyDepsOf,
  capabilities: [listProvidersCapability],
};
