/**
 * How DorkOS reaches apps, as capabilities the mount serves on
 * `/api/connectors/providers` (connector-completion spec, DOR-4978):
 *
 * | Capability                       | Path                                                    |
 * | -------------------------------- | ------------------------------------------------------- |
 * | `connectors.list_providers`      | `GET /api/connectors/providers`                         |
 * | `connectors.remove_provider_key` | `DELETE /api/connectors/providers/{provider}/credential` |
 *
 * Saving a key stays a hand route (`routes/connector-providers.ts`).
 *
 * Both answer the connector store's `503` first (`http.precheck:
 * 'connector-store'`), as the providers group's migration gate did. The list is
 * open to every caller the session gate let in, as the hand route was: the
 * statuses carry no secret and no credential reference. Removing a key is the
 * owner's alone (`http.callerBar: 'account-owner'`, DOR-2678): never an agent,
 * and with login on never another signed-in account. It answers at once, with no
 * confirmation, and never from the network. Neither has an MCP surface.
 *
 * @module services/connectors/provider-keys/provider-key-capabilities
 */
import { z } from 'zod';
import type { AccountOwnerCopy } from '@dorkos/shared/capabilities';
import { ConnectorProvidersResourceSchema } from '@dorkos/shared/connector-resource-schemas';
import { ConnectorProviderStatusSchema } from '@dorkos/shared/connector-provider';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import type { CredentialStore } from '../../core/credential-provider.js';
import { logger } from '../../../lib/logger.js';
import type { ConnectorProviderBootstrapper } from '../bootstrap.js';
import { orUnknownFailure } from '../unknown-failure.js';

/** What these doors read and write: what the providers group holds. */
interface ProviderKeyDeps {
  /** The provider lifecycle owner: names each key, reloads a provider, reports statuses. */
  readonly bootstrapper: Pick<
    ConnectorProviderBootstrapper,
    'listStatuses' | 'appConnections' | 'credentialNameFor' | 'reload'
  >;
  /** The encrypted write-only store the keys are kept in. */
  readonly credentialStore: Pick<CredentialStore, 'delete'>;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The provider statuses and key removal on `/api/connectors/providers` (DOR-4978). */
    providerKeyDeps?: ProviderKeyDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
function providerKeyDepsOf(deps: CapabilityDeps): ProviderKeyDeps {
  if (!deps.providerKeyDeps) throw new Error('The provider doors are unavailable.');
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
    http: {
      method: 'get',
      path: '/api/connectors/providers',
      stability: 'stable',
      precheck: 'connector-store',
    },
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

/** What the bar says to a caller who may not change keys, as the hand route worded it. */
const OWNER_ONLY = {
  personOnly: 'Only you can change the keys DorkOS uses to reach apps, in the app.',
  ownerOnly: 'Only the owner of this DorkOS can change the keys it uses.',
} as const satisfies AccountOwnerCopy;

/** The removal's own refusals: an unknown kind of key, and a failure with the `/api` chain's `500`. */
const SAYS = {
  PROVIDER_KEY_UNKNOWN: 'DorkOS doesn’t use a key of this kind. Nothing was removed.',
  PROVIDER_KEY_REMOVE_BROKE: 'DorkOS hit an error. It’s in the server log.',
} as const;

/** Refuse with one of {@link SAYS}. */
function refuse(code: keyof typeof SAYS): never {
  throw new CapabilityToolError({ code, error: SAYS[code] });
}

/** `connectors.remove_provider_key`: forget the key DorkOS reaches apps with. */
const removeProviderKeyCapability = defineCapability({
  id: 'connectors.remove_provider_key',
  title: 'Remove a key for reaching apps',
  description:
    'Removes the saved key for one way of reaching apps, stops using it, and answers with the ' +
    'fresh status. Removing a key that isn’t there answers the same. Only the owner of this ' +
    'DorkOS, in the DorkOS app.',
  tier: 'act',
  area: null,
  areaNote: 'the owner’s own keys; agents never change them',
  input: z.object({ provider: z.string().describe('The way to reach apps, like `composio`.') }),
  output: ConnectorProviderStatusSchema,
  httpErrors: {
    400: {
      description: '`invalid_request`: DorkOS doesn’t use a key of this kind.',
      says: {
        PROVIDER_KEY_UNKNOWN: { code: 'invalid_request', detail: SAYS.PROVIDER_KEY_UNKNOWN },
      },
    },
    500: {
      description: '`internal_error`: the key could not be removed, or its status not read.',
      says: {
        PROVIDER_KEY_REMOVE_BROKE: {
          code: 'internal_error',
          detail: SAYS.PROVIDER_KEY_REMOVE_BROKE,
        },
      },
    },
  },
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/connectors/providers/{provider}/credential',
      stability: 'stable',
      precheck: 'connector-store',
      audience: 'person',
      callerBar: 'account-owner',
      accountOwnerCopy: OWNER_ONLY,
    },
  },
  invoke: async (deps, { provider }) => {
    const { bootstrapper, credentialStore } = providerKeyDepsOf(deps);
    const credentialName = bootstrapper.credentialNameFor(provider);
    if (!credentialName) refuse('PROVIDER_KEY_UNKNOWN');
    try {
      // Idempotent: the store's delete is safe when the name is absent, and the
      // reload simply reports unconfigured, so a missing key still answers 200.
      await credentialStore.delete(credentialName);
      return await bootstrapper.reload(provider);
    } catch (err) {
      // Its name only: a provider's own words can hold what it was given.
      logger.error('[Connectors] Removing a provider key failed', {
        capability: 'connectors.remove_provider_key',
        error: err instanceof Error ? err.name : 'unknown',
      });
      refuse('PROVIDER_KEY_REMOVE_BROKE');
    }
  },
});

/** The provider statuses and key removal, served on `/api/connectors/providers` by the mount. */
export const providerKeyDomain: CapabilityDomain = {
  name: 'connectors',
  assertDeps: providerKeyDepsOf,
  capabilities: [listProvidersCapability, removeProviderKeyCapability],
};
